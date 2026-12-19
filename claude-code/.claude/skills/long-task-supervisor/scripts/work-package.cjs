// One overlap predicate for scheduling, writing and auditing. An explicit exclusive
// claim still excludes even readers. Worktree access is inferred from editable paths.
'use strict';
const fs=require('node:fs'),path=require('node:path'),lanes=require('./lanes.cjs');
const text=x=>typeof x==='string'&&x.trim();
const check=(ok,msg)=>{if(!ok)throw Error(msg);};
const negative=/^(?:無|唯讀|只讀|none|read.only|n\/a|-|不修改)$/i;
const clean=s=>s.replace(/(?:（[^（）]*）|\([^()]*\))\s*$/g,'').trim().replace(/^['"\x60]|['"\x60]$/g,'');
// realpathSync.native returns the spelling stored on disk (realpathSync keeps the caller's), so two spellings of one
// folder on a case-insensitive volume resolve to one path. A missing tail keeps the caller's spelling.
function canonical(file){
  let root=path.resolve(file),tail=[];
  while(!fs.existsSync(root)&&path.dirname(root)!==root){tail.unshift(path.basename(root));root=path.dirname(root);}
  return path.join(fs.realpathSync.native(root),...tail);
}
function fromText(body){
  const get=k=>clean(body.match(new RegExp('^\\s*(?:[-*]\\s*)?'+k+'\\s*[:：](.+)$','im'))?.[1]||'');
  return {path:get('path'),worktree:get('worktree'),base:get('base')};
}
// The one alias table for kinds, in [共用資源] claims and in the 表/資料/帳號 items of [可修改範圍] alike. scope-overlap.py
// keeps the same entries. A table or data set is a database resource, so 表:orders and table:orders name one resource.
const KINDS={worktree:'worktree','工作區':'worktree',browser:'browser','瀏覽器':'browser',account:'account','帳號':'account',database:'database',db:'database',
  '資料庫':'database','資料':'database',data:'database','表':'database',table:'database',host:'test_environment','主機':'test_environment',test_environment:'test_environment',env:'test_environment',environment:'test_environment','測試環境':'test_environment'};
// A kind name ignores case, as in scope-overlap.py, and known kinds take one name. An instance ID (including a port or case) stays intact.
// A single full stop at its very end closes a sentence (Rotate account:qa@corp.com.), so it is no part of the name, in
// [可修改範圍] and [共用資源] alike. A full stop inside a name, as in a domain, stays (r6 R6P-2).
function resourceKey(key){
  const m=key.trim().match(/^([^:：]+)[:：](.+)$/);
  if(!m)return key.trim();
  const kind=m[1].toLowerCase(),type=Object.hasOwn(KINDS,kind)?KINDS[kind]:kind,name=m[2].replace(/\.$/,'');
  return type+':'+(type==='worktree'&&path.isAbsolute(name)?canonical(name):name);
}
function resourceClaims(claims=[]){
  const map=new Map();
  for(const claim of claims){
    const key=resourceKey(typeof claim==='string'?claim:claim.key),prefix=key.split(':')[0];
    const kind=Object.hasOwn(KINDS,prefix)?KINDS[prefix]:claim.kind||'other';
    map.set(key,{key,kind});
  }
  return [...map.values()].sort((a,b)=>a.key.localeCompare(b.key));
}
function validateResources(snapshot){
  const capacity=snapshot.capacity.resources??[];
  const quantities=(rows,field,label)=>{
    const keys=new Map();
    check(Array.isArray(rows),label+' 需逐項列出 key 和 '+field);
    for(const row of rows){
      check(text(row?.key)&&Number.isSafeInteger(row[field])&&row[field]>0,label+' 的 key 必填，'+field+' 須為正整數');
      const key=resourceKey(row.key);
      check(!keys.has(key),label+' 重複宣告 '+key);
      keys.set(key,row[field]);
    }
    return keys;
  };
  const limits=quantities(capacity,'slots','capacity.resources');
  const p=snapshot.packages;
  for(const item of [...p.inFlight,...p.ready,...p.blocked]){
    const used=quantities(item.uses??[],'units',item.id+' uses');
    for(const [key,units] of used){
      check(limits.has(key),item.id+' uses 缺 capacity.resources 總名額：'+key);
      check(units<=limits.get(key),item.id+' uses '+key+' 的 units '+units+' 大於 capacity.resources 的 slots '+limits.get(key)+'，這包永遠派不出去；改小 units 或加大 slots');
    }
    for(const {key} of resourceClaims(item.exclusiveResources)){
      check(!/^(依賴|名額|容量|dependencies|capacity|uses)[:：]/i.test(key),item.id+'：依賴和容量不可寫在 [共用資源]');
      check(!used.has(key),item.id+'：'+key+' 不能同時宣告獨占和 uses 名額');
    }
  }
}
// [可修改範圍] names a table, data set or account as 表:<名>, 資料:<名> or 帳號:<名>, the form scope-overlap.py reads.
// It is one resource in every workspace and never a file path. Its kind goes through resourceKey like a claim, so the
// Chinese and English names of one kind meet. An English kind name right after an ASCII letter, digit or underscore is
// part of a longer word (docs/metadata:x), so it names nothing. A Chinese name may follow anything (資料表:orders).
// The name starts after the colon and any spaces, and ends at a space, a list separator, a bracket, a quote or a full
// stop. Those signs never belong to a table, data set or account name and every other sign does, so qa@corp.com,
// ops+qa and app/orders stay whole and take the key a [共用資源] claim of them takes (r5 R5P-2, R5P-4). A | between
// names lists several, as it does in a claim. resourceKey drops a full stop that closes an English sentence.
const TAG='(表|資料|帳號|(?<![A-Za-z0-9_])(?:table|data|account))[:：]\\s*([^\\s、，,;；。：（）()「」『』《》〈〉\\x60\'"]+)';
const edits=p=>(p.editable||[]).map(clean).filter(x=>x&&!negative.test(x));
const tags=p=>edits(p).flatMap(x=>[...x.matchAll(new RegExp(TAG,'giu'))]
  .flatMap(m=>m[2].split('|').filter(Boolean).map(name=>resourceKey(m[1]+':'+name))));
// A pattern covers the whole folder before its first wildcard segment (src/**/*.ts covers src/), so it may add a
// conflict but never miss one. Only * and ? count, because [id] is a real folder name in route-based projects.
const globRoot=x=>{
  const parts=x.split('/'),i=parts.findIndex(s=>/[*?]/.test(s));
  return i<0?x:parts.slice(0,i).join('/')||(x.startsWith('/')?'/':'.');
};
function access(p){
  const w=p.workspace;
  if(!w?.path||!path.isAbsolute(w.path))return null;
  const root=canonical(w.path),name=clean(w.worktree||'');
  const resolve=list=>list.map(x=>canonical(path.resolve(root,globRoot(x))));
  const writes=resolve(edits(p).filter(x=>!new RegExp('^'+TAG+'$','iu').test(x)));
  const reads=resolve(p.readable||[]),outputs=resolve(p.outputPaths||[]);
  return {root,name,writes,reads,tags:tags(p),targets:[...writes,...outputs]};
}
// Editing a table, data set or account is a write too, though it touches no workspace file.
const writer=w=>Boolean(w&&(w.writes.length||w.tags.length));
const under=(p,r)=>p===r||p.startsWith(r.endsWith(path.sep)?r:r+path.sep);
// Overlap ignores case and Unicode form, so one folder never splits in two on a case-insensitive disk, and on a
// case-sensitive disk the fold can only add a conflict. under() itself stays exact because it also grants access.
const fold=s=>s.normalize('NFC').toLowerCase();
const intersects=(a,b)=>under(fold(a),fold(b))||under(fold(b),fold(a));
const sameName=(x,y)=>fold(x)===fold(y);
// An exclusive worktree path covers everything inside it. resourceKey has already resolved links and aliases.
const claimedPath=key=>key.startsWith('worktree:')&&path.isAbsolute(key.slice(9))?key.slice(9):null;
const sameResource=(x,y)=>{
  if(x===y)return true;
  const a=claimedPath(x),b=claimedPath(y);
  if(a||b)return Boolean(a&&b&&intersects(a,b));
  return x.startsWith('worktree:')&&y.startsWith('worktree:')&&sameName(x.slice(9),y.slice(9));
};
// A table, data set or account in [可修改範圍] is a write declaration under the key a [共用資源] claim of it takes, so
// it meets another package's claim or write of that resource whichever section names either one. A shared slot (uses)
// still meets only an exclusive claim, as the capacity rules have it.
const declared=p=>resourceClaims([...(p.exclusiveResources||[]),...tags(p)]);
function conflict(a,b){
  const left=resourceClaims(a.exclusiveResources),right=resourceClaims(b.exclusiveResources);
  const claim=(list,other)=>list.find(x=>other.some(y=>sameResource(x.key,resourceKey(y.key))));
  const held=claim(left,[...right,...(b.uses||[])])||claim(right,a.uses||[])||claim(declared(a),declared(b));
  if(held)return held.key;
  const l=access(a),r=access(b);if(!l||!r)return null;
  // Explicit worktree claims exclude even a reader with no claim of its own, anywhere inside the claimed path.
  const locks=(list,w)=>list.find(x=>x.kind==='worktree'&&(sameName(x.key.slice(9),w.name)||
    Boolean(claimedPath(x.key))&&[w.root,...w.targets,...w.reads].some(p=>intersects(p,claimedPath(x.key)))));
  const lock=locks(left,r)||locks(right,l);if(lock)return lock.key;
  const touch=(x,y)=>x.targets.some(p=>intersects(p,y.root)||[...y.targets,...y.reads].some(q=>intersects(p,q)));
  const local=x=>x.targets.some(p=>intersects(p,x.root));
  if(touch(l,r)||touch(r,l)||(l.name&&sameName(l.name,r.name)&&!negative.test(l.name)&&(local(l)||local(r))))return 'worktree:'+l.root;
  return null;
}
function conflictWith(item,active,capacity=[]){
  for(const other of active){
    const key=conflict(item,other);if(key)return key;
  }
  for(const use of item.uses||[]){
    const key=resourceKey(use.key),limit=capacity.find(c=>resourceKey(c.key)===key);
    const used=active.flatMap(p=>p.uses||[]).reduce((n,u)=>n+(resourceKey(u.key)===key?u.units:0),0);
    if(!limit||used+use.units>limit.slots)return key;
  }
  return null;
}
const lowModel=model=>typeof model==='string'&&/(?:^|[-/_.\s])haiku(?:$|[-/_.:\s])/i.test(model);
const stops=['production_data','shared_environment','safety_stop','blocked','out_of_scope','human_checkpoint'];
const specs=['rules','inputFormat','exceptions','forbidden'];
const roles={test:'test',review:'review',work:null,fix:null};
const type=v=>v===undefined?'缺欄位':v===null?'null':Array.isArray(v)?'陣列':typeof v;
function assignRole(p,required){
  if(p.purpose===undefined&&!required)return;
  check(text(p.purpose)&&Object.hasOwn(roles,p.purpose),p.id+'：purpose 請選 '+Object.keys(roles).join(' / '));
  const role=roles[p.purpose];
  check(p.deliveryRole===undefined||p.deliveryRole===role,p.id+'：deliveryRole 與派工用途 purpose 不一致');
  if(role)p.deliveryRole=role;
}
function template(purpose){
  const status={list:'inFlight',handle:'',purpose};
  assignRole(status,true);
  const instructions={...Object.fromEntries(specs.map(k=>[k,''])),protectSensitive:true,stops:[]};
  const collect={attemptId:'',status:{list:'returned',resultEvidence:[],evidence:[]},verdict:{kind:null,reason:''},findings:[],acceptance:[]};
  if(status.deliveryRole||purpose==='fix')status.commit=collect.commit='';
  if(purpose==='test'){instructions.dedicated=true;collect.testRun=null;}
  return {status,instructions,collect};
}
// A collect result is the dispatch tool's data wherever it is written (Jay 2026-11-27 decision 41). Judge the whole
// written document the way dispatch.cjs collect reads it: one JSON object of collect fields only, whose status names a
// package list. A field name nested in a project or configuration file, or a partial edit, is no receipt.
const COLLECT_FIELDS=['attemptId','status','verdict','findings','acceptance','commit','testRun','ruling'];
const PACKAGE_LISTS=['ready','inFlight','returned','blocked','completed','archived'];
// A field the format does not define is refused by name, with the names it does define (V4 F6): a misspelt optional
// field would otherwise be skipped without a word. Only the object's own level is read. '' when every field is defined.
function unknownFields(where,value,allowed){
  if(!value||typeof value!=='object'||Array.isArray(value))return '';
  const extra=Object.keys(value).filter(k=>!allowed.includes(k));
  return extra.length?where+'有未定義的欄位 '+extra.join('、')+'。允許的欄位：'+allowed.join('、')+'。拼錯的請改成允許的名稱，用不到的請刪除後重送':'';
}
function collectResult(file,body){
  if(typeof file!=='string'||!/\.json$/i.test(file)||typeof body!=='string')return false;
  let doc;try{doc=JSON.parse(body);}catch{return false;}
  const object=v=>Boolean(v)&&typeof v==='object'&&!Array.isArray(v);
  return object(doc)&&Object.keys(doc).every(k=>COLLECT_FIELDS.includes(k))&&object(doc.status)&&
    PACKAGE_LISTS.includes(doc.status.list)&&(doc.acceptance===undefined||Array.isArray(doc.acceptance));
}
function validate(p){
  const w=access(p),spec=p.instructions;
  check(w&&text(p.workspace.worktree)&&text(p.workspace.base)&&Array.isArray(p.editable),p.id+'：工作區須有絕對 path、worktree、base 與可修改範圍（唯讀寫無）');
  check(spec&&typeof spec==='object'&&!Array.isArray(spec),p.id+'：[驗證規格] 須為 JSON 物件，實際 '+type(spec));
  for(const key of specs)check(text(spec[key]),p.id+'：[驗證規格].'+key+' 須非空字串，實際 '+(typeof spec[key]==='string'?'空白':type(spec[key])));
  check(spec.protectSensitive===true,p.id+'：[驗證規格].protectSensitive 必須為 true，須保護敏感輸出');
  check(Array.isArray(p.dependencies),p.id+'：dependencies 須為陣列');
  check(Array.isArray(spec.stops)&&spec.stops.every(s=>stops.includes(s?.kind)&&text(s.when)),p.id+'：[驗證規格].stops 須逐條列停止類別與情況，產品錯誤記缺陷後繼續');
  if(p.deliveryRole!==undefined){
    check(['test','review'].includes(p.deliveryRole),p.id+'：未知的 deliveryRole');
    check(text(p.commit),p.id+'：測試、審碼須指定受驗 commit');
    // R6I-13 rule 2: the refusal names both values and the one to copy. The check itself is unchanged.
    check(p.commit===p.workspace.base,p.id+'：受驗 commit 必須等於工作區 base。[狀態] 的 commit 寫的是 '+JSON.stringify(p.commit)+
      '，[工作區] 的 base 寫的是 '+JSON.stringify(p.workspace.base)+'。受驗的就是工作區這個版本時，commit 照抄 '+p.workspace.base+
      '。要驗的是另一個版本時，先把工作區換到那個版本，base 與 commit 寫同一個值');
  }
  if(p.deliveryRole==='test'){
    check(spec.dedicated===true,p.id+'：[驗證規格].dedicated 須為 true，測試使用專用工作區');
    check(!writer(w)&&!w.targets.some(target=>intersects(target,w.root)),p.id+'：測試包 editable 可修改範圍須為唯讀（無）');
  }
}
function otherLanes(run){
  const others=[],reserved=[];
  for(const lane of run?lanes.all(run):[]){
    if(path.resolve(lane.run)===path.resolve(run))continue;
    const cfg=path.join(lane.run,'binding.json');
    const name=fs.existsSync(cfg)?JSON.parse(fs.readFileSync(cfg)).dispatchAudit?.snapshot:null;
    const file=path.join(lane.run,name||'dispatch.json');
    if(fs.existsSync(file)){
      const pkgs=JSON.parse(fs.readFileSync(file)).packages||{};
      others.push(...(pkgs.inFlight||[]));reserved.push(...Object.values(pkgs).flat());
    }
  }
  return {others,reserved};
}
function preflight(run,binding,draft,previous,collecting=[],submitting=[]){
  const p=draft.packages,active=p.inFlight,strict=binding.workflowVersion===11;
  const {others,reserved}=otherLanes(run);
  if(binding.workflowRevision===4){
    const old=new Map(Object.values(previous?.packages||{}).flat().map(item=>[item.id,item]));
    for(const item of Object.values(p).flat()){
      const prior=old.get(item.id);
      // Only candidate.cjs submit writes the submitted version and only collect applying the ruling clears it, so every
      // per-package ruling answers a registered submission (rework.rulingRegistration).
      if(!submitting.includes(item.id))for(const key of ['submission','submittedAt'])
        check(require('node:util').isDeepStrictEqual(item[key],prior?.[key]),item.id+'：送件版本只能由 candidate.cjs 送審寫入，由 dispatch.cjs collect 套用監督裁決時清除；這次 '+key+' 與派工快照不同，請改用 candidate.cjs 送審或重送');
      if(collecting.includes(item.id)&&previous?.packages.inFlight.includes(prior))continue;
      for(const key of ['testRun','testHistory','adoptedEvidence','registration']){
        check(require('node:util').isDeepStrictEqual(item[key],prior?.[key]),item.id+'：須保留原收件紀錄 '+key);
      }
    }
  }
  for(const [i,a] of active.entries()){
    const operator=a.handle==='main'||String(a.handle).startsWith('resource:');
    const fresh=binding.workflowRevision===4&&!previous?.packages?.inFlight?.some(b=>b.id===a.id&&b.handle===a.handle&&b.attemptId===a.attemptId);
    // The model an agent registering a V4 attempt actually runs is judged by action-reservations.cjs, which names the
    // way out (cancel-reservation). Only Codex has filled that model in by now (worker-start.cjs), so it is left to that
    // check and both platforms answer alike (r6 R6P-1). A model the package names itself is still checked here.
    check(![a.model,fresh&&a.attemptId?null:a.baseline?.model].some(lowModel),a.id+'：低於 Sonnet，請交監督處理');
    if(strict&&!operator){
      assignRole(a,binding.workflowRevision===4);
      validate(a);
    }
    if(fresh){
      const fix=a.purpose==='fix'||a.defects?.length;
      if(fix||writer(access(a))){
        require('./test-batch.cjs').guard(run,fix?'fix':'edit',{...a,criteria:a.acceptanceIds});
        if(fix)require('./verify-run.cjs').beforeRepair(run,a);
      }
    }
    const prior=[...active.slice(0,i),...others],key=conflictWith(a,prior,draft.capacity?.resources);
    if(key)throw Error('resource_conflict '+a.id+' / '+prior.filter(b=>conflict(a,b)||(b.uses||[]).some(u=>resourceKey(u.key)===key)).map(b=>b.id).join(', ')+' '+key);
    if(a.deliveryRole==='test'&&a.workspace)for(const b of [...reserved,...p.ready,...p.completed,...p.returned,...p.blocked])
      if(b.workspace&&writer(access(b))&&conflict({...a,exclusiveResources:[]},b))throw Error('測試與實作工作區必須分開：'+a.id+' / '+b.id);
  }
  if(strict)for(const old of previous?.packages?.inFlight||[]){
    if(old.handle==='main'||String(old.handle).startsWith('resource:'))continue;
    const now=active.find(i=>i.id===old.id);
    if(!now||now.handle!==old.handle)check(collecting.includes(old.id),'須先 collect 收回原代理：'+old.id);
    else check(['workspace','editable','commit','deliveryRole','instructions','purpose','defects','batchId',...(binding.workflowRevision===4?['uses','exclusiveResources']:[])].every(k=>JSON.stringify(old[k])===JSON.stringify(now[k])),'在途工作包不可換版或變更工作區與條件：'+old.id);
  }
}
// What a V4 dispatch writes into [狀態] (reserve, launch and mark) and no tag line holds: who works on the package and
// for what, and the version, environment and resource units its authorized action is checked against. Collect replaces
// [狀態] with the result's status, so every V4 collect keeps these unless the result writes them (r4 19-2: a package
// collected into blocked lost its environment and failed its action check on every plan after).
const ASSIGNED=['handle','attemptId','model','purpose','deliveryRole','commit','environment','versionFile','authorization','uses',
  'researchStep','batchId','failureProofs','deliveryIds'];
function keepAssigned(state,p){
  for(const key of ASSIGNED)if(p[key]!==undefined&&state[key]===undefined)state[key]=p[key];
}
// Only the author fixes missing report fields. A missing disposition belongs to
// the mainline. Neither ever consumes a quality attempt.
function receive(run,binding,p,result){
  const data=result.input,kind=data.verdict?.kind;
  if(kind==='format'){
    const {missing,reportId}=data.verdict;
    check(text(reportId)&&Array.isArray(missing)&&missing.length&&missing.every(text),'格式退補要列回報編號與缺項');
    check(!result.updates.length&&!result.ruling,'格式退補不能改驗收');
    const prior=p.formatReturns||[];
    result.state={...p,list:'inFlight',formatReturns:prior.some(x=>x.reportId===reportId)?prior:[...prior,{reportId,missing,handle:p.handle,model:p.model||p.baseline?.model}]};
    delete result.state.id;delete result.state.evidence;
    return;
  }
  const v4=binding.workflowRevision===4;
  if(v4){
    for(const key of ['handle','attemptId','purpose','deliveryRole','testRun','testHistory']){
      check(result.state[key]===undefined||require('node:util').isDeepStrictEqual(result.state[key],p[key]),'收件不得改寫原 '+key);
      if(p[key]!==undefined)result.state[key]=p[key];
    }
    if(kind==='registration'){
      const refs=result.state.resultEvidence;
      check(result.state.list==='returned'&&!result.state.integrated&&!result.updates.length&&
        text(data.verdict.reason)&&Array.isArray(refs)&&refs.length&&refs.every(f=>text(f)&&path.isAbsolute(f)&&
          fs.statSync(f,{throwIfNoEntry:false})?.isFile()&&(binding.allowedRoots||[]).some(r=>under(fs.realpathSync(f),fs.realpathSync(r)))),
        '已派出的登記失誤須 collect 留存對帳原件 resultEvidence、reason，留在 returned 待判定');
      result.state.registration={reason:data.verdict.reason,handle:p.handle,attemptId:p.attemptId};
      return;
    }
    if(kind==='waiting')check(p.deliveryRole==='test'&&result.state.list==='blocked'&&result.state.kind==='human_checkpoint'&&
      !result.updates.length&&text(data.verdict.reason)&&require('./verify-run.cjs').unpack(data.testRun)?.ran===0,'等待授權須提交受阻題本、原因與斷點，零題不得採認');
  }
  if(p.formatReturns)result.state.formatReturns=p.formatReturns;
  // v1.33.0's fields, kept on every run. A V4 collect has already kept ASSIGNED (dispatch.cjs).
  for(const field of ['workspace','editable','deliveryRole','handle','model','commit','acceptanceIds','dependencies']){
    if(p[field]!==undefined&&result.state[field]===undefined)result.state[field]=p[field];
  }
  if(p.formatReturns?.length)check(result.state.handle===p.handle&&(!p.model||result.state.model===p.model),'格式只能由原人原模型補');
  if(p.instructions)result.state.instructions=p.instructions;
  if(p.deliveryRole==='test'&&(v4||kind!=='external')&&(binding.workflowVersion===11||data.testRun)){
    check(result.state.handle===p.handle&&p.commit===result.state.commit,'同版測試必須由原人交回受驗版本');
    const checked=require('./verify-run.cjs').receive(run,p,data.testRun);
    result.state.testRun=checked;
    if(p.testRun)result.state.testHistory=[...(p.testHistory||[]),p.testRun];
    if(v4){
      check(checked.ran||result.state.list==='blocked','零題須轉 blocked，保留授權缺口與接續斷點');
      for(const u of result.updates.filter(u=>u.status==='PASS')){
        // The refusal carries the reason the tests do not count yet, from the same check as the gate (V4 N14).
        const why=p.acceptanceIds?.includes(u.id)?require('./verify-run.cjs').explain(run,{...p,testRun:checked},{criterionId:u.id}):
          '這個條文不在測試包的 acceptanceIds（'+(p.acceptanceIds||[]).join('、')+'）';
        check(!why,u.id+'：未驗或待真實串接不得採認：'+why);
      }
    }else check(!(checked.pending.length||checked.defects.length)||!result.updates.some(u=>u.status==='PASS'),'未驗或待真實串接不得採認');
  }
  if(binding.workflowVersion!==11)return;
  check(Array.isArray(data.findings),'第⑤節待判定發現必填，沒有填 []，漏填請原人原模型補');
  for(const [i,f] of data.findings.entries()){
    check(text(f?.observation),'待判定發現缺原件內容，原人補');
    check(['defect','supervisor','dismissed'].includes(f.action)&&text(f.reason),'主線補第 '+(i+1)+' 項去向及理由');
  }
  result.state.findings=data.findings;
}
// Mixed edits remain visible. Match a task path, never just a filename.
function bookkeeping(item,run,wp){
  const target=file=>{
    if(!file)return false;
    const p=path.normalize(file);
    // A source file in an evidence or wp folder can still be code. Follow
    // symlinks so a JSON edit outside the registered roots stays visible too.
    if(!/\.(?:jsonl?|md|txt|log|csv)$/i.test(p))return false;
    const sidecar=/(?:^|\/)\.(?:claude|codex)\/long-task(?:-supervisor)?\/[^/]+\//;
    if(!path.isAbsolute(p))return sidecar.test(p);
    try{
      const real=canonical(p);
      if(sidecar.test(real))return true;
      if([run,wp].some(root=>root&&under(real,canonical(root))))return true;
      if(!wp)return false;
      const state=path.dirname(canonical(wp));
      if(!fs.existsSync(path.join(state,'state.md')))return false;
      const task=path.basename(state)==='sidecar'?path.dirname(state):state;
      return [state,task].some(base=>under(real,path.join(base,'evidence'))||under(real,path.join(base,'collect')))||path.dirname(real)===state;
    }catch{return false;}
  };
  if(!/^(?:sed|perl)\s/.test(item))return target(item);
  const tokens=item.match(/"[^"]*"|'[^']*'|\S+/g)||[];
  if(tokens.some(x=>!/^['"]/.test(x)&&/[;|&><]/.test(x)))return false;
  const expr=tokens.findIndex((x,i)=>i>0&&!x.startsWith('-')&&!["''",'""'].includes(x));
  return expr>0&&tokens.length>expr+1&&tokens.slice(expr+1).every(x=>target(x.replace(/^['"]|['"]$/g,'')));
}
module.exports={KINDS,resourceKey,resourceClaims,sameResource,conflictWith,validateResources,assignRole,template,collectResult,COLLECT_FIELDS,unknownFields,otherLanes,bookkeeping,fromText,conflict,lowModel,preflight,keepAssigned,receive,stops};
