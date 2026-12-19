'use strict';
// Only a sealed plan can receive evidence. The package carries the exact result head;
// follow its sealed parents, never a directory's latest file or a similarly named case.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const equal=require('node:util').isDeepStrictEqual;
const sameJSON=(a,b)=>equal(a,JSON.parse(JSON.stringify(b)));
const text=x=>typeof x==='string'&&x.trim(),need=(ok,m)=>{if(!ok)throw Error(m);};
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const digest=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const location=(run,id)=>path.join(run,'test-plans',digest(id)+'.json');
const config=run=>fs.existsSync(path.join(run,'binding.json'))?read(path.join(run,'binding.json')):{};
const modern=b=>b.workflowVersion===11&&b.workflowRevision===4;
const sameScope=(a,b)=>a.length===b.length&&a.every(id=>b.includes(id));
const scope=(c,row)=>c.acceptanceIds??(row.acceptanceIds.length===1?row.acceptanceIds:[]);
// The fields a sealed plan, a question and a step may carry (V4 F6): a misspelt optional field, such as sources, would
// otherwise be dropped without a word and the question sealed without it.
const PLAN_FIELDS=['author','blind','commit','cases','resumeOf','impact'];
const CASE_FIELDS=['id','input','kind','target','steps','forbidden','requiresIntegration','reject','acceptanceIds','dependsOn','sources'];
const STEP_FIELDS=['operation','expected','compare','next'];
// A value in a refusal: text whole, since it may be a path to copy, a long list or object cut short (test-batch brief).
const brief=x=>{const s=x===undefined?'（未填）':String(JSON.stringify(x));return typeof x!=='string'&&s.length>80?s.slice(0,77)+'…':s;};
// Inside the task's roots, judged where the file is or will be (test-batch place): a sealed source and a file received
// later are judged by one rule, so a source the intake would refuse is refused when it is sealed (V4 N13).
function inRoots(binding,file){
  const where=require('./test-batch.cjs').place(file);
  return (binding.allowedRoots||[]).some(root=>fs.existsSync(root)&&require('./guard.cjs').inside(where,fs.realpathSync(root)));
}
function sealed(run,id){
  const row=read(location(run,id));
  need(digest(row)===id,'題本雜湊不符：'+id);
  return row;
}
// Every undefined field of the plan, its questions and their steps, named at once before anything else is read.
function fields(plan){
  const wp=require('./work-package.cjs'),cases=Array.isArray(plan?.cases)?plan.cases:[];
  const extra=[wp.unknownFields('題本',plan,PLAN_FIELDS),...cases.flatMap((c,i)=>{
    const where='第 '+(i+1)+' 題'+(text(c?.id)?' '+c.id+' ':'');
    return [wp.unknownFields(where,c,CASE_FIELDS),...(Array.isArray(c?.steps)?c.steps.map((s,j)=>wp.unknownFields(where+'第 '+(j+1)+' 步',s,STEP_FIELDS)):[])];
  })].filter(Boolean);
  need(!extra.length,extra.join('。'));
}
function validate(plan,strict){
  if(strict)fields(plan);
  need(Array.isArray(plan.cases)&&plan.cases.length,'缺測題：cases 須為非空陣列，收到 '+(Array.isArray(plan.cases)?'空陣列':type(plan.cases)));
  const ids=new Set();
  for(const c of plan.cases){
    need(text(c.id)&&!ids.has(c.id)&&['normal','boundary','error','mutation'].includes(c.kind)&&c.input!==undefined&&text(c.target)&&
      text(c.forbidden)&&Array.isArray(c.steps)&&c.steps.length&&c.steps.every(s=>text(s.operation)&&
        (text(s.expected)||strict&&s.compare==='number'&&Number.isFinite(s.expected))&&text(s.next)),'測題須有唯一編號、類別、輸入、目標、禁止副作用、操作、預期及下一步');
    if(c.reject!==undefined)need(text(c.reject),'預期拒絕須明列理由');
    ids.add(c.id);
  }
  return ids;
}
// Drafts are checked in memory. They do not reserve a test author, commit or plan ID.
function draft(plan){return {draft:true,cases:[...validate(plan,true)]};}
function freeze(run,pack,plan){
  const binding=config(run),strict=modern(binding);
  if(strict)fields(plan);
  need(pack.deliveryRole==='test'&&pack.commit&&plan.blind===true&&plan.author===pack.handle,'由未看答案的測試代理先出題');
  const ids=validate(plan,strict),current=pack.acceptanceIds||[];
  const row={packageId:pack.id,acceptanceIds:current,commit:pack.commit,plan,at:new Date().toISOString()};
  let original;
  if(!plan.resumeOf){
    const lack=['normal','boundary','error','mutation'].filter(k=>!plan.cases.some(c=>c.kind===k));
    need(!lack.length,'首次出題須涵蓋正常、邊界、異常及隔離變異，缺 kind：'+lack.join('、'));
  }else {
    original=sealed(run,plan.resumeOf);
    const previous=original.acceptanceIds||[];
    need((previous.length?sameScope(previous,current):original.packageId===pack.id)&&text(plan.impact),'補驗須對到原題本與影響範圍');
    const prior=read(location(run,plan.resumeOf)+'.result');
    need(prior.planId===plan.resumeOf&&[...prior.pending,...prior.defects].every(item=>!item.id||ids.has(item.id)),'未驗與缺陷的斷點須保留原題號');
    if(strict){
      need(original.workflowRevision===4&&original.commit===pack.commit,'異版或舊題本不能直接沿用，請依影響證據重新封題');
      need((original.packageId===pack.id)===(original.plan.author===plan.author),'同包原測試者補驗，換包須另派獨立代理');
      need(plan.cases.every(c=>equal(c,original.catalog.find(q=>q.id===c.id))),'補驗須保留原題、步驟、條文及共用前置');
      row.parentDigest=digest(prior);
    }
  }
  if(strict){
    need(plan.commit===pack.commit,'正式封題需派工的測試者及同版 commit：題本 commit 是 '+brief(plan.commit)+'，派工的受驗版是 '+brief(pack.commit)+'，請改成受驗版');
    need(text(pack.handle)&&!['main','agent:main'].includes(pack.handle),'正式封題需派工的測試者及同版 commit：測試包的 handle 是 '+brief(pack.handle)+'，題本要由派出的測試代理封，主線不能自己封題');
    need(!pack.testRun||pack.testRun.planId===plan.resumeOf,'須由本包已收件的斷點補驗');
    for(const c of plan.cases)if(c.sources!==undefined){
      need(Array.isArray(c.sources),c.id+'：sources 須為原件絕對路徑的陣列，收到 '+type(c.sources));
      const outside=c.sources.filter(file=>!text(file)||!path.isAbsolute(file)||!inRoots(binding,file));
      need(!outside.length,c.id+'：sources 的 '+outside.map(brief).join('、')+' 不是任務授權範圍內的絕對路徑，收件時會被拒收，請改列授權範圍內的原件路徑');
    }
    if(pack.attemptId)row.attemptId=pack.attemptId;
    row.workflowRevision=4;
    row.catalog=original?.catalog||plan.cases;
    const all=new Set(row.catalog.map(c=>c.id));
    for(const c of row.catalog){
      const own=scope(c,row),deps=c.dependsOn??[];
      need(Array.isArray(own)&&own.length&&new Set(own).size===own.length&&own.every(id=>current.includes(id)),c.id+'：需明列有效條文 acceptanceIds');
      need(Array.isArray(deps)&&deps.every(id=>all.has(id))&&new Set(deps).size===deps.length,c.id+'：共用前置未對到題號');
      for(const s of c.steps)need(['exact','number','semantic'].includes(s.compare)&&
        (s.compare!=='number'||numeric(s.expected)),c.id+'：封題時需指定 compare 為 exact、number 或 semantic，數值須可重算');
    }
    need(current.every(id=>row.catalog.some(c=>scope(c,row).includes(id))),'題本未涵蓋全部承接條文');
    require('./segment-tests.cjs').acyclic(row.catalog,'測題前置循環：');
    if(binding.contractSha256){
      const contract=require('./contract-state.cjs').effective(run,binding);
      row.criteria=Object.fromEntries(current.map(id=>{
        const fingerprint=require('./submission-review.cjs').criterionFingerprint(contract,id);
        need(fingerprint,'契約無此條文：'+id);return [id,fingerprint];
      }));
      row.authorization=digest(contract.authorizationUpdates||[]);
    }
  }
  const id=digest(row),file=location(run,id);
  fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(row)+'\n',{flag:'wx'});
  return {id,at:row.at};
}
const numeric=x=>Number.isFinite(x)||!!text(x)&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(x.trim())&&Number.isFinite(Number(x));
const type=x=>Array.isArray(x)?'array':x===null?'null':typeof x;
function unpack(input){
  if(!input||!Object.hasOwn(input,'measured'))return input;
  const {measured,...outer}=input;
  need(type(measured)==='object'&&!Object.hasOwn(measured,'measured'),'measured 須為單層正式結果物件');
  for(const [k,v] of Object.entries(outer))need(Object.hasOwn(measured,k)&&equal(v,measured[k]),'measured 內外不一致：'+k);
  return measured;
}
function sourceInfo(binding,file,id){
  need(text(file)&&path.isAbsolute(file)&&fs.statSync(file,{throwIfNoEntry:false})?.isFile()&&inRoots(binding,file),
    id+'：evidence 缺少授權範圍內的原件');
  const stat=fs.statSync(file),body=fs.readFileSync(file);
  return {body,ref:{path:file,sha256:crypto.createHash('sha256').update(body).digest('hex'),size:body.length,mtimeMs:stat.mtimeMs}};
}
// The original is this question's result written when it was observed: the result without evidence, plus planId and
// commit. A refusal names each field that differs, with both values, so the tester knows what to rewrite (V4 N14).
function originalEvidence(binding,r,v){
  const {evidence,...observation}=v;
  const {body,ref}=sourceInfo(binding,evidence,v.id),expected={...observation,planId:r.planId,commit:r.before};
  let raw;try{raw=JSON.parse(body.toString('utf8'));}catch{raw=undefined;}
  const prefix=v.id+'：原件與題號、版本、觀察、缺陷或副作用不符。';
  need(type(raw)==='object',prefix+'原件 '+evidence+' 不是 JSON 物件，應寫這一題的結果，移除 evidence 並加上 planId 與 commit');
  const differ=[...new Set([...Object.keys(expected),...Object.keys(raw)])].filter(k=>Object.hasOwn(raw,k)!==Object.hasOwn(expected,k)||!equal(raw[k],expected[k]));
  need(equal(raw,expected),prefix+'原件 '+evidence+' 和交回的結果不同：'+differ.map(k=>k+'（原件 '+brief(raw[k])+'，交回 '+brief(expected[k])+'）').join('、')+
    '。原件在觀察當下寫出，內容是這一題的結果移除 evidence、加上 planId 與 commit');
  const sources=(v.sources||[]).map(file=>sourceInfo(binding,file,v.id).ref);
  return {id:v.id,...ref,sources};
}
// Bytes decide whether an original changed: size and hash are the conditions fixed at intake. Cloud sync and copies
// rewrite modification times, so a changed time is noted for the reviewer and never fails a case by itself.
const bytes=({mtimeMs,...ref})=>ref;
function recheck(binding,result,v,original){
  const now=originalEvidence(binding,result,v),files=o=>[o,...(o.sources||[])];
  need(original&&equal({...bytes(now),sources:now.sources.map(bytes)},{...bytes(original),sources:(original.sources||[]).map(bytes)}),v.id+'：原件有變動');
  const moved=files(now).flatMap((f,i)=>f.mtimeMs===files(original)[i].mtimeMs?[]:[{path:f.path,recordedMtimeMs:files(original)[i].mtimeMs,mtimeMs:f.mtimeMs}]);
  return moved.length?{id:v.id,planId:result.planId,note:'原件內容與大小相同，修改時間已變',files:moved}:null;
}
// A number step whose observed value is not a number was never compared (A5-08a-M). When that is all that fails the
// question, the refusal names the step and both ways on. A value the tester read is written as a number, and a product
// defect is recorded only when no value came out. Any other failure keeps the refusal that asks for the defect.
function unreadable(c,v,i){
  const s=c.steps[i],step=v.steps[i];
  if(s?.compare!=='number'||step?.operation!==s.operation||step.next!==s.next||numeric(step.observed)||v.steps.length!==c.steps.length||
    v.forbiddenEffect===true||v.failed===true||v.effects.includes(c.forbidden))return '';
  return c.id+' 第 '+(i+1)+' 步的比較方式是數字（number），observed 寫的 '+brief(step.observed)+' 不是數字，無法和預期 '+brief(s.expected)+' 比對，收件退回。'+
    '有量到數值，就照實測原件把 observed 改填數字，例如讀到七筆就填 7，這一題的原件 JSON 也要寫成同樣的結果。'+
    '沒有量到數值，例如沒有匯出檔，才在 defect 記錄產品缺陷，再繼續其他題目。'+
    '這一題已用 test-batch.cjs result 登記原件時，已登記的原件保留不動，請監督另開補驗批次，把改好的結果寫在新的原件路徑再登記。';
}
function measure(binding,row,r){
  const strict=modern(binding);
  need(Array.isArray(r.results)&&r.results.length===row.plan.cases.length,'列出每題結果，未跑的保留斷點');
  const pending=[],defects=[],originals=[],semantic=[];
  let ran=0;
  for(const c of row.plan.cases){
    const v=r.results.find(x=>x.id===c.id);
    need(v,'缺題或重複：'+c.id);
    if(v.blocked){
      need(row.stops?.some(s=>s.kind===v.blocked),'工作包未約定這個停止類別');
      need(require('./work-package.cjs').stops.includes(v.blocked)&&text(v.reason)&&text(v.breakpoint),'停止須附允許的類別、斷點及原因');
      need(!strict||!v.calls&&!v.steps?.length&&!v.defect&&!v.failed,c.id+'：已實跑或失敗不可改記未跑');
      pending.push({id:c.id,reason:v.reason});continue;
    }
    need(['real','generated'].includes(v.inputSource),c.id+' inputSource 須為 real 或 generated');
    for(const k of ['steps','evidence','effects']){
      const expected=k==='evidence'?'string':'array';
      need(type(v[k])===expected&&(k!=='evidence'||text(v[k])),c.id+' '+k+' 預期 '+expected+'，收到 '+type(v[k]));
    }
    if(strict){
      need(!c.sources||equal(c.sources,v.sources),c.id+'：實測來源未對到封題原件');
      originals.push(originalEvidence(binding,r,v));
      // The result JSON is written by the tester. Only a file the run itself produced shows what happened (V4 #036).
      if(!v.sources?.length)pending.push({id:c.id,kind:'source',reason:'缺實測原件 sources，待核'});
    }
    ran++;
    const reached=v.target===c.target&&Number.isInteger(v.calls)&&v.calls>0&&(!c.reject||c.reject===v.rejectedBecause);
    if(!reached||!v.steps.length){pending.push({id:c.id,reason:'未驗，修正測法'});continue;}
    const mismatch=c.steps.findIndex((s,i)=>{
      const step=v.steps[i];
      if(step?.operation!==s.operation||step.next!==s.next)return true;
      if(!strict)return step.actual!==s.expected;
      need(Object.hasOwn(step,'observed')&&(!Object.hasOwn(step,'actual')||equal(step.actual,step.observed)),c.id+' 第 '+(i+1)+' 步 actual 與原始 observed 不符或缺觀察');
      if(s.compare==='semantic'){semantic.push({id:c.id,step:i+1});return false;}
      return s.compare==='number'?!(numeric(step.observed)&&Number(step.observed)===Number(s.expected)):!equal(step.observed,s.expected);
    });
    if(mismatch>=0||v.steps.length!==c.steps.length||v.forbiddenEffect===true||v.failed===true||strict&&(v.defect||v.effects.includes(c.forbidden))){
      need(text(v.defect),strict&&mismatch>=0&&unreadable(c,v,mismatch)||c.id+'：記錄產品缺陷後繼續其他題目');
      defects.push({id:c.id,defect:v.defect,step:mismatch+1});
    }
    if(v.inputSource==='generated'&&(c.requiresIntegration||row.requiresIntegration))pending.push({id:c.id,kind:'integration',reason:'待當版真實串接'});
  }
  need(r.ran===ran,'實跑題數與逐題紀錄不符');
  if(!ran)pending.push({reason:'零題，未驗'});
  return {...r,pending,defects,...(strict?{originals,semantic}:{})};
}
// A retest sealed from the same breakpoint as a level of the chain that ends at head is a sibling of that level. Its
// result is kept beside the chain and never replaces it (V4 S2-1). Returns the level's plan ID, or null.
function siblingOf(run,head,row,id){
  if(!row.plan.resumeOf)return null;
  for(let at=head;at;){
    const level=sealed(run,at);
    if(at!==id&&level.plan.resumeOf===row.plan.resumeOf)return at;
    at=level.plan.resumeOf;
  }
  return null;
}
function receive(run,pack,input){
  const r=unpack(input),binding=config(run),strict=modern(binding);
  // before and after may name the dispatched commit in any spelling the task repo resolves to it, through the match
  // collect uses (r6 R6I-4). The run keeps the tester's spelling, the one its originals and a later recheck compare.
  need(text(r?.planId),'同版測試須附一致的派工、跑前、跑後版本');
  for(const key of ['before','after'])require('./acceptance-audit.cjs').matchCommit(run,binding,{id:pack.id,registered:pack.commit,submitted:r[key],
    lead:'同版測試須附一致的派工、跑前、跑後版本，派工登記的提交是',field:'testRun 的 '+key+' 寫的',copy:'testRun 的 before 與 after 照抄 '});
  // A V4 run whose plan a frozen test batch holds copies the full commit the batch stored into before, after and every
  // original, which repair and adoption compare as written (SPEC line 61, R6I-12). Refused here, before anything is recorded.
  const held=strict?require('./test-batch.cjs').batchOf(run,pack,r.planId):null,differ=held?['before','after'].filter(key=>r[key]!==held.commit):[];
  need(!differ.length,differ.length&&'收件 '+pack.id+'：題本 '+r.planId.slice(0,12)+' 屬於測試批次 '+held.batchId+'，testRun 的 before、after 與每題原件的 commit 都要照抄批次存下的完整提交 '+
    held.commit+'，'+differ.map(key=>key+' 寫的是 '+brief(r[key])).join('、')+'。改寫成這個提交後重新交回，這份結果沒有記錄');
  const row=sealed(run,r.planId);
  need(row.packageId===pack.id&&row.commit===pack.commit&&row.plan.author===pack.handle,'題本的工作包、版本或作者與派工不符');
  let sibling=null;
  if(strict){
    const late=pack.testRun&&![r.planId,row.plan.resumeOf].includes(pack.testRun.planId);
    // A retest from the same breakpoint, even one sealed in an earlier attempt, is still recorded when it comes late:
    // a failure nobody handed over must not vanish (#040). It never becomes the package's test run.
    if(late&&row.workflowRevision===4)sibling=siblingOf(run,pack.testRun.planId,row,r.planId);
    need(row.workflowRevision===4&&(sibling||row.attemptId===pack.attemptId)&&sameScope(row.acceptanceIds,pack.acceptanceIds||[])&&pack.deliveryRole==='test','缺當版封題或派工條文有變動');
    need(!late||sibling,'遲到的結果不屬於目前補驗');
  }
  if(!strict||r.ran!==0||r.startedAt!==undefined){
    // A V4 run gives the exact time with its zone. An older run reads it as v1.33.0 did, any date Date.parse reads.
    const start=strict?require('./contract-state.cjs').exactTime(r.startedAt):Date.parse(r.startedAt);
    need(Number.isFinite(start),'startedAt 請填實跑 ISO 時間及時區');
    need(start>=Date.parse(row.at),'startedAt 早於封題時間 '+row.at);
    need(start<=Date.now(),'startedAt 晚於收件時間，請核實時鐘及時區');
  }
  const measured=measure(binding,{...row,stops:pack.instructions?.stops,requiresIntegration:pack.instructions?.requiresIntegration},r);
  const file=location(run,r.planId)+'.result';
  if(fs.existsSync(file))need(sameJSON(read(file),measured),'首輪結果不得改寫，補驗另封題本');
  else {
    // The batch holds the current retest's answers. A sibling's result is recorded as it was observed: it can only stop
    // a pass, never make one.
    if(!sibling&&measured.ran&&strict)require('./test-batch.cjs').verify(run,pack,measured);
    fs.writeFileSync(file,JSON.stringify(measured)+'\n',{flag:'wx'});
  }
  if(sibling){
    const open=[...measured.defects.map(d=>(d.id||'')+'（缺陷 '+d.defect+'）'),...measured.pending.map(x=>(x.id||'')+'（'+x.reason+'）')];
    throw Error('已把同一斷點另封的補驗 '+r.planId.slice(0,12)+' 的結果記入歷程，未過或未驗：'+(open.join('、')||'無')+'。這份結果不取代目前的補驗 '+
      pack.testRun.planId.slice(0,12)+'，同一題兩份結果不一致時，從目前斷點另封補驗重跑那幾題');
  }
  return measured;
}
// Evidence is scoped to a criterion plus all its prerequisite cases. Ancestor results
// are digest-linked when the continuation is sealed. A missing link is never skipped.
function review(run,p,{criterionId,integrationProof=false,requiresIntegration=false}={}){
  const binding=config(run),t=p?.testRun,same=value=>require('./acceptance-audit.cjs').sameCommit(run,binding,p.commit,value);
  need(t?.planId&&same(t.before)&&same(t.after),'缺本版實測紀錄');
  const row=sealed(run,t.planId);
  need(row.packageId===p.id&&row.commit===p.commit&&sameJSON(read(location(run,t.planId)+'.result'),t),'題本或首輪原件與收件不符');
  if(!modern(binding))return {eligible:!!t.ran&&!t.defects?.length&&!t.pending?.some(item=>!integrationProof||item.kind!=='integration')};
  need(row.workflowRevision===4&&row.plan.author===p.handle&&p.deliveryRole==='test'&&sameScope(row.acceptanceIds,p.acceptanceIds||[]),'測試者、角色、條文或版次不符');
  const ids=criterionId?[criterionId]:row.acceptanceIds;
  need(ids.length&&ids.every(id=>row.acceptanceIds.includes(id)),'測題缺條文對應');
  const catalog=new Map(row.catalog.map(c=>[c.id,c])),required=new Set();
  function include(id){
    if(required.has(id))return;
    required.add(id);
    for(const dep of catalog.get(id).dependsOn||[])include(dep);
  }
  for(const c of row.catalog)if(scope(c,row).some(id=>ids.includes(id)))include(c.id);
  const contract=binding.contractSha256?require('./contract-state.cjs').effective(run,binding):null;
  const cases=[],history=[],seen=new Set(),notes=[],open=[];
  let current=row,result=t;
  while(current){
    need(!seen.has(result.planId)&&current.commit===p.commit&&equal(row.catalog,current.catalog)&&sameScope(current.acceptanceIds,row.acceptanceIds),'補驗鏈重複或跨版');
    seen.add(result.planId);
    const level=[];
    for(const v of result.results){
      if(!required.has(v.id))continue;
      const original=result.originals.find(o=>o.id===v.id);
      const problem=result.defects.find(o=>o.id===v.id)||result.pending.find(o=>o.id===v.id);
      history.push({planId:result.planId,packageId:current.packageId,id:v.id,original,problem});
      if(cases.some(c=>c.id===v.id))continue;
      const q=catalog.get(v.id),checkIds=scope(q,current);
      if(contract)need(current.authorization===digest(contract.authorizationUpdates||[])&&
        checkIds.every(id=>current.criteria?.[id]===require('./submission-review.cjs').criterionFingerprint(contract,id)),v.id+'：條文或授權已變，重新核對原件');
      const moved=!v.blocked&&recheck(binding,result,v,original);
      if(moved)notes.push(moved);
      const real=v.inputSource==='real';
      const needsReal=requiresIntegration||q.requiresIntegration||p.instructions?.requiresIntegration;
      const eligible=!!original&&(!problem||problem.kind==='integration'&&integrationProof)&&(!needsReal||real||integrationProof);
      cases.push({id:v.id,planId:result.planId,packageId:current.packageId,criteria:checkIds,original,problem,real,eligible,
        steps:q.steps.map((s,i)=>({compare:s.compare,expected:s.expected,observed:v.steps?.[i]?.observed}))});
      level.push(cases.at(-1));
    }
    if(current.plan.resumeOf)sealedFrom(run,current.plan.resumeOf,result.planId,current.commit,required,level,history,open);
    if(!current.plan.resumeOf)break;
    const parent=current.plan.resumeOf;
    result=read(location(run,parent)+'.result');
    need(result.planId===parent&&digest(result)===current.parentDigest,'補驗來源遭改寫');
    current=sealed(run,parent);
  }
  // The current breakpoint is a breakpoint too: a retest sealed from it and left undelivered holds the chain as well.
  sealedFrom(run,t.planId,null,row.commit,required,cases,history,open);
  const missing=[...required].filter(id=>!cases.some(c=>c.id===id));
  return {eligible:required.size>0&&!missing.length&&!open.length&&cases.every(c=>c.eligible),cases,history,
    ...(missing.length?{missing}:{}),...(open.length?{open}:{}),...(notes.length?{notes}:{})};
}
// Every retest sealed from a breakpoint of the chain, the one a level resumed from or the current one, needs its result
// or the supervisor's withdrawal before the chain earns a pass, so a failing retest left undelivered beside a passing
// one cannot vanish (V4 S2-1, #040, r4 finding 3). skip is the level's own plan. Such a retest's results join the
// history. A defect it found in a question answered in level is a contradiction that keeps the question open until a
// retest from the current breakpoint runs it again. Pending items are no contradiction.
function sealedFrom(run,from,skip,commit,required,level,history,open){
  const dir=path.join(run,'test-plans');
  for(const name of fs.readdirSync(dir).filter(n=>n.endsWith('.json')).sort()){
    const file=path.join(dir,name),row=read(file),planId=digest(row);
    need(location(run,planId)===file,'原題本有變動：'+name);
    if(planId===skip||row.workflowRevision!==4||row.commit!==commit||row.plan?.resumeOf!==from)continue;
    const asked=row.plan.cases.map(c=>c.id).filter(q=>required.has(q));
    if(!asked.length)continue;
    if(fs.existsSync(file+'.result')){
      const result=read(file+'.result');
      need(result.planId===planId,'補驗來源遭改寫：'+name);
      for(const v of result.results){
        if(!required.has(v.id))continue;
        const defect=result.defects.find(o=>o.id===v.id),problem=defect||result.pending.find(o=>o.id===v.id);
        history.push({planId,packageId:row.packageId,id:v.id,original:result.originals?.find(o=>o.id===v.id),problem,sibling:true});
        const here=level.find(c=>c.id===v.id);
        if(here&&defect)Object.assign(here,{eligible:false,conflict:{planId,defect:defect.defect}});
      }
    }else if(fs.existsSync(file+'.withdrawn')){
      const w=read(file+'.withdrawn');
      history.push({planId,packageId:row.packageId,withdrawn:{reason:w.reason,impact:w.impact,at:w.at},sibling:true});
    }else open.push({planId,packageId:row.packageId,cases:asked});
  }
}
// Why a package's tests do not count yet, question by question: a contradiction, a missing original, a defect, a
// pending check or real integration still to come, then questions with no result and retests still open. '' when the
// tests count. eligible() is its empty answer, so the gate and its message cannot disagree.
function explain(run,p,options={}){
  let r;try{r=review(run,p,options);}catch(error){return error.message||'核對失敗';}
  if(r.eligible)return '';
  if(!r.cases){
    const t=p.testRun,why=[...(t.defects||[]).map(d=>(d.id?d.id+'：':'')+'缺陷 '+d.defect),
      ...(t.pending||[]).filter(x=>!options.integrationProof||x.kind!=='integration').map(x=>(x.id?x.id+'：':'')+x.reason)];
    if(!t.ran)why.unshift('沒有實跑的題目');
    return why.join('。')||'核對未通過';
  }
  const named=x=>(sealed(run,x.planId).plan.resumeOf===p.testRun.planId?'從目前斷點另封的補驗 ':'同一斷點另封的補驗 ')+x.planId.slice(0,12);
  const why=r.cases.filter(c=>!c.eligible).map(c=>c.id+'：'+(c.conflict?named(c.conflict)+' 記了缺陷 '+c.conflict.defect+
    '，和這裡的結果矛盾，從目前斷點另封補驗重跑這題':!c.original?'缺可核對的原件':c.problem?.defect?'缺陷 '+c.problem.defect:
    c.problem&&c.problem.kind!=='integration'?c.problem.reason||'待核':'待當版真實串接'));
  if(r.missing?.length)why.push('沒有結果的題目：'+r.missing.join('、'));
  for(const o of r.open||[])why.push(named(o)+'（題 '+o.cases.join('、')+'）還沒有結果，也沒有撤回：'+
    '收件記下它的結果，或由監督用 verify-run.cjs withdraw 撤回並寫明理由');
  return why.join('。')||'沒有對到條文的題目';
}
function eligible(run,p,options){return !explain(run,p,options);}
// The supervisor withdraws a retest sealed from a breakpoint that will not be run, with the reason and the questions it
// leaves unanswered. The record stays beside the plan and in every later review's history (V4 S2-1).
function withdraw(run,x){
  const binding=config(run);
  need(modern(binding),'撤回補驗題本只用在新案（workflowRevision 4）');
  // A withdrawal lifts a hold on adoption, so it asks for the caller as the deploy entry does (deployment.cjs identity).
  // supervisorOnly lets a process with no identity through, as v1.33.0's writers did (r4 note 4).
  const variable=binding.platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
  need(text(process.env[variable]),'撤回補驗只限原監督對話執行。這個程序沒有呼叫者身分（'+variable+' 未設定），請回原監督對話執行 verify-run.cjs withdraw');
  require('./contract-state.cjs').supervisorOnly(binding);
  const extra=require('./work-package.cjs').unknownFields('撤回輸入',x,['planId','reason','impact']);
  need(!extra,extra);
  need(/^[a-f0-9]{64}$/.test(x?.planId||'')&&fs.existsSync(location(run,x.planId)),'planId 填要撤回的補驗題本 id（封題時回傳的 id）');
  const row=sealed(run,x.planId),file=location(run,x.planId),ids=row.plan.cases.map(c=>c.id);
  need(row.workflowRevision===4&&text(row.plan.resumeOf),'只能撤回補驗題本（有 resumeOf 的題本），首輪題本以收件結果為準');
  need(!fs.existsSync(file+'.result'),'這份補驗已有結果，不能撤回：結果留在歷程，矛盾的題從目前斷點另封補驗重跑');
  need(text(x.reason),'撤回要寫 reason，說明為什麼不跑這份補驗');
  need(Array.isArray(x.impact)&&x.impact.length&&x.impact.every(id=>ids.includes(id))&&new Set(x.impact).size===x.impact.length,
    'impact 列這份題本裡受影響的題號陣列，不重複，可用的題號：'+ids.join('、'));
  const record={planId:x.planId,resumeOf:row.plan.resumeOf,reason:x.reason.trim(),impact:x.impact,at:new Date().toISOString()};
  if(fs.existsSync(file+'.withdrawn')){
    const old=read(file+'.withdrawn');
    need(old.reason===record.reason&&equal(old.impact,record.impact),'這份補驗已撤回，這次的理由或影響題號不同。原紀錄：'+JSON.stringify({reason:old.reason,impact:old.impact}));
    return {...old,duplicate:true};
  }
  fs.writeFileSync(file+'.withdrawn',JSON.stringify(record)+'\n',{flag:'wx'});
  return record;
}
// The batch already owns the original bytes and the retry graph. Verify the attribution
// against that failure, including the sealed test result where a test worker produced it.
function beforeRepair(run,p){
  const batch=require('./test-batch.cjs'),lanes=require('./lanes.cjs').all(run);
  const found=new Set();
  for(const b of batch.relevant(run,p)){
    batch.verifyEvidence(run,b);
    for(const r of b.results.filter(r=>r.outcome==='FAIL'&&p.defects?.includes(r.defect))){
      const audit=r.failureReview||(Array.isArray(p.failureProofs)?p.failureProofs:[]).find(f=>f?.batchId===b.batchId&&f.id===r.id&&f.sha256===r.proof.sha256);
      const c=b.cases.find(c=>c.id===r.id);
      need(c.criteria.some(id=>p.acceptanceIds?.includes(id))&&(!p.batchId||p.batchId===b.batchId),r.id+'：修正未對到本批次與條文');
      // The same check as a FAIL result's failureReview at registration and the retest freeze (test-batch failureReview).
      need(audit,r.id+'：先核實失敗原件。這題沒有 failureReview，修正包的 failureProofs 也沒有 batchId '+b.batchId+'、id '+r.id+
        '、原件 sha256 '+r.proof.sha256+' 都對上的一筆。證據不足先獨立重現並保留原件');
      const problem=batch.failureReview(audit,b,r.id,r.failureReview?'題 '+r.id+' 的 failureReview':'修正包 '+(p.id||'')+' 的 failureProofs');
      need(!problem,r.id+'：先核實失敗原件。'+problem+'。證據不足先獨立重現並保留原件');
      const plans=b.plans.filter(plan=>plan.cases.some(q=>q.id===r.id));
      if(plans.length)need(plans.some(plan=>lanes.some(lane=>{
        const file=location(lane.run,plan.id)+'.result';
        if(!fs.existsSync(file))return false;
        const result=read(file);
        return result.planId===plan.id&&result.before===b.commit&&result.after===b.commit&&
          result.defects.some(d=>d.id===r.id&&d.defect===r.defect)&&result.originals?.some(o=>o.id===r.id&&o.path===r.evidence&&o.sha256===r.proof.sha256);
      })),r.id+'：先收件核實當版失敗題與原件');
      found.add(r.defect);
    }
  }
  need(found.size&&p.defects.every(d=>found.has(d)),'修正缺有效失敗證據');
}
module.exports={draft,freeze,receive,eligible,explain,review,withdraw,beforeRepair,unpack};
if(require.main===module)process.once('exit',()=>{require('./telemetry-hook.cjs').capture(process.argv[process.argv[2]==='withdraw'?3:2]);});
if(require.main===module)try{
  const [run,id,file]=process.argv.slice(2);
  if(run==='draft')console.log(JSON.stringify(draft(read(id))));
  else if(run==='withdraw'){
    need(path.isAbsolute(id||'')&&path.isAbsolute(file||''),'Usage: verify-run.cjs withdraw ABSOLUTE_RUN ABSOLUTE_INPUT_JSON（{planId,reason,impact}，只限監督）');
    console.log(JSON.stringify(withdraw(id,read(file))));
  }
  else {
    const binding=config(run),packages=read(path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json')).packages;
    const p=packages.inFlight.find(i=>i.id===id);
    need(p,'先登記在途測試包');console.log(JSON.stringify(freeze(run,p,read(file))));
  }
}catch(e){console.error(e.message);process.exitCode=1;}
