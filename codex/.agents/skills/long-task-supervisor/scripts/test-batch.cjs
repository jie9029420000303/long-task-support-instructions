#!/usr/bin/env node
'use strict';
// One task-wide transaction per answer, shared by the testing, repair and delivery paths.
// Freeze the work, not just a count. An answer's real inputs name exact earlier outputs.
// Safety rulings, conflicting reports and superseded rounds remain readable after a restart.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const lanes=require('./lanes.cjs'),contract=require('./contract-state.cjs'),segments=require('./segments.cjs');
const need=(ok,message)=>{if(!ok)throw Error(message);};
const text=x=>typeof x==='string'&&x.trim().length>0;
const now=()=>new Date().toISOString();
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const canonical=x=>JSON.stringify(x,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const digest=x=>hash(canonical(x));
const binding=run=>read(path.join(lanes.taskRun(run),'binding.json'));
// A batch, a sealed plan and a test package may name one commit in different spellings. Each is resolved in the task
// repo, through the match collect uses (r6 R6I-4).
const sameCommit=(run,a,b)=>a===b||require('./acceptance-audit.cjs').sameCommit(run,binding(run),a,b);
const location=run=>path.join(lanes.taskRun(run),'test-batches.json');
const load=run=>fs.existsSync(location(run))?read(location(run)):{batches:[]};
const active=state=>state.batches.filter(b=>!b.successor);
// The batch a chain is open at: from a batch, its successors followed to the one not sealed yet. It is the only one
// freeze takes as previousBatchId, the only one that takes answers and the only one that deploys again, so a refusal
// that names where to go next names it, here and in segment-tests.cjs (A6 review finding 1).
function openBatch(batches,batchId){
  for(const seen=new Set([batchId]);;){
    const next=batches.find(b=>b.batchId===batchId)?.successor;
    if(!next||seen.has(next))return batchId;
    seen.add(batchId=next);
  }
}
const overlap=(a,b)=>a.some(id=>b.includes(id));
const unique=rows=>[...new Set(rows)];
const index=rows=>new Map(rows.map(row=>[row.id,row]));
// What a refusal shows of a value: its JSON, or that it was left out; and the kind of a value of the wrong type. Text is
// shown whole, because a refusal may ask to copy it (a frozen path, a reason). Only a long list or object is cut short.
const brief=x=>{const s=x===undefined?'（未填）':String(JSON.stringify(x));return typeof x!=='string'&&s.length>80?s.slice(0,77)+'…':s;};
const kind=x=>Array.isArray(x)?(x.length?'陣列':'空陣列'):x===null?'null':x===undefined?'未填':typeof x==='string'?(x.trim()?'字串':'空白字串'):typeof x==='object'?'物件':typeof x;
// The fields each input may carry (V4 F6). A misspelt optional field, such as failureReview or unavailable, would
// otherwise be dropped without a word.
const FIELDS={
  freeze:['batchId','segment','segments','target','environment','commit','cases','samples','previousBatchId','impact','reason','receipt','defects'],
  case:['id','feature','criteria','dependsOn','expected','evidence','realOnly'],
  sample:['from','to','handoff','sourceRun','file','receipt','purpose','format','reason'],
  result:['batchId','id','commit','environment','evidence','outcome','defect','failureReview','inputs','output','isolated','sideEffects',
    'blockedBy','reason','next','unavailable','exceptionId','target','fromSample','inputSource'],
  failureReview:['cause','reproduce','checkedBy','impact'],
  input:['id','sha256','fromSample','sourceRun'],
  exception:['batchId','commit','exceptionId','kind','defect','scope','reason','owner','next','receipt']};
function undefinedFields(op,x){
  const wp=require('./work-package.cjs'),list=(v,label,fields)=>Array.isArray(v)?v.map((row,i)=>wp.unknownFields(label(row,i),row,fields)):[];
  const found=op==='freeze'?[wp.unknownFields('批次',x,FIELDS.freeze),...list(x?.cases,(c,i)=>'第 '+(i+1)+' 題'+(text(c?.id)?' '+c.id+' ':''),FIELDS.case),
    ...list(x?.samples,(s,i)=>'第 '+(i+1)+' 個樣本',FIELDS.sample)]:
    op==='result'?[wp.unknownFields('結果登記',x,FIELDS.result),wp.unknownFields('failureReview ',x?.failureReview,FIELDS.failureReview),
      ...list(x?.inputs,(s,i)=>'inputs 第 '+(i+1)+' 筆',FIELDS.input)]:
    op==='exception'?[wp.unknownFields('例外登記',x,FIELDS.exception)]:[];
  return found.filter(Boolean).join('。');
}
// Where a file is, or will be: another spelling of the same folder (a symlink, /tmp and /private/tmp) is the same place.
function place(file){
  let dir=path.resolve(file);const rest=[];
  while(!fs.existsSync(dir)&&path.dirname(dir)!==dir){rest.unshift(path.basename(dir));dir=path.dirname(dir);}
  return path.join(fs.realpathSync(dir),...rest);
}
// Each original belongs to one question of one batch for the whole task, sealed batches included. A retest written over
// a recorded failure, or one batch answering with another batch's run, would leave a result with no file of its own.
const originals=state=>new Map(state.batches.flatMap(b=>b.cases.map(c=>[place(c.evidence),'批次 '+b.batchId+' 題 '+c.id])));
// Inside the task's roots, judged where a file is or will be. No roots recorded means no limit. The same answer for a
// file being registered and for a location planned at freeze, so a planned original that could never be registered is
// refused when the batch is frozen (V4 N13).
function allowed(run,file){
  const roots=binding(run).allowedRoots||[];
  return !roots.length||roots.some(root=>fs.existsSync(root)&&require('./guard.cjs').inside(place(file),fs.realpathSync(root)));
}
// A failure review says what caused the failure, how to reproduce it, who checked it and which questions it touches
// (V4 F7). One check serves a FAIL result, the retest freeze that reads it and a repair package's failureProofs.
// id: the failed question the review must name. '' when the review is complete.
function failureReview(f,b,id,label){
  if(!f||typeof f!=='object'||Array.isArray(f))return label+' 須為物件 {cause,reproduce,checkedBy,impact}，收到 '+kind(f);
  const names={cause:'根因',reproduce:'重現方式',checkedBy:'核實者'},problems=[];
  const lack=Object.keys(names).filter(k=>!text(f[k]));
  if(lack.length)problems.push('缺 '+lack.map(k=>k+'（'+names[k]+'）').join('、')+'，都要填非空文字');
  if(!Array.isArray(f.impact)||!f.impact.length)problems.push('impact 須為受影響題號的非空陣列，收到 '+kind(f.impact));
  else{
    if(id&&!f.impact.includes(id))problems.push('impact 要含失敗題 '+id);
    const unknown=f.impact.filter(q=>!b.cases.some(c=>c.id===q));
    if(unknown.length)problems.push('impact 有本批沒有的題號 '+unknown.map(brief).join('、')+'，本批題號：'+b.cases.map(c=>c.id).join('、'));
  }
  return problems.length?label+'：'+problems.join('，'):'';
}
function save(run,state){
  const file=location(run),tmp=file+'.'+crypto.randomUUID()+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(state)+'\n',{flag:'wx',mode:0o600,flush:true});
  fs.renameSync(tmp,file);
}
function lock(run,work){return lanes.withTaskLock(lanes.taskRun(run),'test-batches.lock',work);}
function proof(run,file){
  need(text(file)&&path.isAbsolute(file)&&fs.statSync(file,{throwIfNoEntry:false})?.isFile(),'缺少可讀原件：'+file);
  need(allowed(run,file),'原件超出任務授權範圍：'+file);
  const actual=fs.realpathSync(file);
  const bytes=fs.readFileSync(actual);
  need(bytes.length&&bytes.toString('utf8').trim(),'原件空白：'+file);
  return {path:file,sha256:hash(bytes)};
}
function check(run,ref){need(proof(run,ref.path).sha256===ref.sha256,'原件有變動：'+ref.path);}
function sources(run,ids){
  const cfg=binding(run),task=lanes.taskRun(run);
  const current=cfg.contractSha256?contract.effective(task,cfg):read(path.join(task,'contract.json'));
  const table=segments.read(task)||[{id:'main',criteria:current.criteria.map(c=>c.id)}];
  const scope=ids.map(id=>{const segment=table.find(s=>s.id===id);need(segment,'查無區段：'+id);return segment;});
  const criteria=unique(scope.flatMap(s=>s.criteria)),terms=criteria.map(id=>{
    const term=current.criteria.find(c=>c.id===id);need(term,'條文已失效：'+id);return term;
  });
  return {scope,criteria,version:digest([terms,scope.map(s=>s.smoke)])};
}
// Read the actual sealed questions across lanes. A caller cannot shorten a plan by
// declaring fewer cases when starting the batch.
function plans(run,commit,criteria){
  const found=[];
  for(const lane of lanes.all(run)){
    const dir=path.join(lane.run,'test-plans');
    if(!fs.existsSync(dir))continue;
    for(const name of fs.readdirSync(dir).filter(n=>n.endsWith('.json'))){
      const row=read(path.join(dir,name));
      if(!overlap(row.acceptanceIds||[],criteria)||!sameCommit(run,commit,row.commit))continue;
      const id=hash(JSON.stringify(row));
      need(name===hash(JSON.stringify(id))+'.json','原題本有變動：'+name);
      found.push({id,packageId:row.packageId,cases:row.plan.cases,criteria:row.acceptanceIds});
    }
  }
  return found;
}
function validateCoverage(run,b,scope,claimed){
  const cases=index(b.cases);
  need(cases.size===b.cases.length&&cases.size,'缺題或重複題號');
  for(const c of b.cases){
    const gaps=[...['id','feature','expected'].filter(k=>!text(c[k])).map(k=>k+' 要填'),...(Array.isArray(c.criteria)&&c.criteria.length?
      c.criteria.filter(id=>!b.criteria.includes(id)).map(id=>'criteria 的 '+brief(id)+' 不在本批區段的條文（'+b.criteria.join('、')+'）'):['criteria 要列這題的條文 ID'])];
    need(!gaps.length,'每題須有題號、功能、預期與有效條文：'+c.id+'，'+gaps.join('，'));
    need(path.isAbsolute(c.evidence||''),'每題預先指定原件位置（絕對路徑）：'+c.id+' 的 evidence 收到 '+brief(c.evidence));
    need(allowed(run,c.evidence),'題 '+c.id+' 的原件位置 '+c.evidence+' 超出任務授權範圍，之後登記結果會被拒收：改用授權範圍內的路徑');
    const where=place(c.evidence);
    need(!claimed.has(where),'題 '+c.id+' 的原件位置 '+c.evidence+' 已由'+claimed.get(where)+' 使用：每題原件在整個任務只屬於一個批次的一題，補驗或其他批次請改用新的原件路徑，原本的原件保留不動');
    claimed.set(where,'批次 '+b.batchId+' 題 '+c.id);
    need(Array.isArray(c.dependsOn),'跨題輸入缺來源或重複：'+c.id+' 的 dependsOn 須為題號陣列，沒有相依填 []，收到 '+kind(c.dependsOn));
    const unknown=c.dependsOn.filter(id=>!cases.has(id)),twice=unique(c.dependsOn.filter((id,i)=>c.dependsOn.indexOf(id)!==i));
    need(!unknown.length&&!twice.length,'跨題輸入缺來源或重複：'+c.id+(unknown.length?' 的 dependsOn 有本批沒有的題號 '+unknown.map(brief).join('、')+
      '（本批題號：'+[...cases.keys()].join('、')+'）':'')+(twice.length?' 的 dependsOn 重複列了 '+twice.map(brief).join('、'):''));
  }
  require('./segment-tests.cjs').acyclic(b.cases,'相依路徑形成循環：');
  const missing=b.criteria.filter(id=>!b.cases.some(c=>c.criteria.includes(id)));
  need(!missing.length,'條文缺題：'+missing.join('、'));
  for(const s of scope)for(const q of s.smoke?.scenarios||[]){
    const c=cases.get(q.id);
    need(c&&q.criteria.every(id=>c.criteria.includes(id))&&(q.dependsOn||[]).every(id=>c.dependsOn.includes(id)),'短測漏題、條文或相依路徑：'+q.id);
  }
  b.plans=plans(run,b.commit,b.criteria);
  for(const p of b.plans)for(const q of p.cases){
    const c=cases.get(q.id);
    need(c&&(q.acceptanceIds||p.criteria).every(id=>c.criteria.includes(id))&&(q.dependsOn||[]).every(id=>c.dependsOn.includes(id)),'已封存題本缺題或相依路徑：'+p.packageId+'/'+q.id);
  }
}
function sample(run,b,scope,s){
  const c=b.cases.find(t=>t.id===s.to);
  const h=scope.flatMap(seg=>seg.smoke?.handoffs||[]).find(i=>i.id===s.handoff);
  need(c?.dependsOn.includes(s.from)&&!c.realOnly&&h&&text(s.purpose)&&text(s.format)&&text(s.sourceRun)&&text(s.reason),'樣本須對到已登記交接物、來源執行、適用題、用途、格式與核准理由');
  const file=proof(run,s.file),receipt=proof(run,s.receipt),r=read(receipt.path);
  need(require('./guard.cjs').inside(fs.realpathSync(file.path),fs.realpathSync(h.samples))&&!require('./segment-tests.cjs').secretHits(h.samples).length,'樣本未登記或含敏感內容');
  need(r.commit===b.commit&&r.environment===b.environment&&r.checker===h.checker&&r.exit===0&&r.redacted===true&&r.isolated===true&&r.sideEffects===false&&
    r.sha256===file.sha256&&['sourceRun','from','to','purpose','format','handoff'].every(key=>r[key]===s[key]),'樣本過期、來源或檢查回執不符：'+s.to+
    (r.commit===b.commit?'':'，檢查回執的 commit 應為本批存下的 '+brief(b.commit)+'，收到 '+brief(r.commit)));
  return {...s,file,receipt};
}
function status(b){
  const byId=index(b.results),pending=b.cases.filter(c=>!byId.has(c.id)).map(c=>c.id);
  const retry=b.cases.filter(c=>!byId.get(c.id)?.real).map(c=>c.id);
  const failures=b.results.filter(r=>r.outcome==='FAIL');
  const features=unique(b.cases.map(c=>c.feature)).map(feature=>({feature,pending:b.cases.filter(c=>c.feature===feature&&pending.includes(c.id)).map(c=>c.id)}));
  return {batchId:b.batchId,commit:b.commit,at:b.at,features,pending,retry,defects:unique(failures.map(r=>r.defect)),
    collected:!pending.length&&!b.conflicts.length,chainComplete:!retry.length&&!b.conflicts.length,conflicts:b.conflicts.length,successor:b.successor};
}
function verifyEvidence(run,b){
  // A sealed batch is history its successor has already scoped again: only its original files are checked.
  if(!b.successor){
    need(sources(run,b.segments).version===b.version,'有效契約或短測圖已變，須重新固定影響範圍');
    need(digest(plans(run,b.commit,b.criteria))===digest(b.plans),'同版題本有異動，須重核覆蓋範圍');
  }
  for(const r of b.results){check(run,r.proof);if(r.output)check(run,r.output);if(r.unavailable)check(run,r.unavailable);}
  for(const s of b.samples){check(run,s.file);check(run,s.receipt);}
  for(const e of b.exceptions)check(run,e.proof);
  if(b.revision)check(run,b.revision);
}
// The supervisor freezes a batch and grants an exception; the mainline answers. A refusal says what to hand over.
const SUPERVISOR={freeze:'測試批次要由監督凍結：執行主線把封存的題本、候選版本與交付目標交給監督',
  exception:'例外要由監督登記：執行主線把失敗原件、受影響題號、理由與下一步交給監督'};
function authorize(run,op){
  const deploy=require('./deployment.cjs');
  deploy.active(run);
  if(Object.hasOwn(SUPERVISOR,op))try{contract.supervisorOnly(binding(run));}catch{throw Error(SUPERVISOR[op]+'，由監督在原監督對話執行 test-batch.cjs '+op);}
  if(deploy.enabled(run))deploy.identity(run,op==='result'?'executor':'supervisor');
}
// The candidate a batch stores: the full commit when the task has a Git repo (r6 R6I-6). Freeze resolves what it is given
// in the task repo, through the resolver collect uses, so a full SHA or an abbreviation that names one commit is stored as
// that commit. Before, freeze only checked an abbreviation and stored it as written, while adoption, deploy binding, a
// revision's version change, a fix package, a sample receipt and an exception compare the batch's commit as text with a
// full one, so the batch was refused only there. Without a Git repo the version is no Git commit and is kept as written.
// The repo is the task repo every commit check reads (acceptance-audit.cjs commitRepo, which takes deploy.json's deploy.repo
// or else the project root, when it is inside a Git checkout), so a project root that is a folder inside a repo resolves
// here as it does at collect (R8-B1, /root 2026-12-18). Before, freeze took a repo only when it held a .git entry itself.
function frozenCommit(run,x){
  const repo=require('./acceptance-audit.cjs').commitRepo(run,binding(run));
  if(!repo){
    need(!x.previousBatchId||!/^[a-f0-9]{40,64}$/i.test(x.commit),'切換 Git 版本須先登記可核對來源');
    return x.commit;
  }
  try{return require('./acceptance-audit.cjs').resolveCommit(run,binding(run),repo,x.commit);}catch(e){
    throw Error('批次 '+x.batchId+' 的 commit 寫 '+brief(x.commit)+'，'+(e.reason==='ambiguous'?'這個縮寫在任務 repo '+repo+' 對到 '+e.candidates.length+
      ' 個提交（'+e.candidates.join('、')+'）。照抄要測的那一個完整提交，或改寫成只對到它的較長縮寫':e.reason==='missing'?'任務 repo '+repo+
      ' 裡沒有這個提交。先確認候選已提交到這個 repo，再照抄它的完整提交':'無法在任務 repo '+repo+' 核對（'+e.message+'）。改寫成這個 repo 裡候選的完整提交'));
  }
}
function freeze(run,state,x){
  // A batch is the content it was frozen with, its commit as stored. The fingerprint and the resend check take the commit
  // freeze resolved, so the same freeze written another way, as when the full commit is copied from the freeze reply, is
  // the same batch. Taken as written, it read as a revision and asked for another batch that sealed this one.
  const old=state.batches.find(b=>b.batchId===x.batchId);
  if(old){need(old.fingerprint===digest({...x,commit:frozenCommit(run,x)}),'批次已凍結，修訂須另編批次');return {...status(old),duplicate:true};}
  const ids=x.segments||[x.segment];
  const lack=[['batchId',text(x.batchId)],['commit',text(x.commit)],['target',text(x.target)],['environment',text(x.environment)],
    [x.segments?'segments':'segment',Array.isArray(ids)&&ids.length&&ids.every(text)],['cases',Array.isArray(x.cases)]].filter(([,ok])=>!ok).map(([k])=>k);
  need(!lack.length,'缺批次、候選、交付目標、環境、區段或必測清單：'+lack.join('、')+' 要填');
  const {scope,criteria,version}=sources(run,ids);
  const commit=frozenCommit(run,x);
  const b={...x,commit,segments:ids,criteria,version,at:now(),fingerprint:digest({...x,commit}),results:[],conflicts:[],exceptions:[],successor:null,revision:null};
  validateCoverage(run,b,scope,originals(state));
  b.samples=(x.samples||[]).map(s=>sample(run,b,scope,s));
  const related=active(state).filter(old=>overlap(old.criteria,criteria)||(old.target===b.target&&old.commit===b.commit));
  if(related.length||x.previousBatchId){
    const prev=related[0];
    // One open batch per feature set, so a failure is retested instead of left behind. A revision may change the
    // candidate, the delivery target or both; it keeps every segment and question.
    need(related.length<=1,'這批的條文或交付目標同時和進行中的批次 '+related.map(o=>o.batchId).join('、')+' 重疊，一次修訂只能接續一個批次：先由修訂把它們接成一批，再凍結這一批');
    need(prev,'previousBatchId 寫的 '+x.previousBatchId+' 不是進行中、而且和這批條文或交付目標重疊的批次（查無此批，或已由下一批接續封存）：改填目前進行中的那一批，沒有重疊的批次就不要填 previousBatchId');
    need(prev.batchId===x.previousBatchId,'這批的條文或交付目標和進行中的批次 '+prev.batchId+' 重疊，同一批功能不可另開批次跳過未完成或失敗的題目：要補驗、換候選或換交付目標，請以修訂凍結，previousBatchId 填 '+prev.batchId+'，並附 impact、reason、receipt（換交付目標時全部題目重測）');
    need(prev.segments.every(id=>ids.includes(id)),'修訂須保留原批次 '+prev.batchId+' 的全部區段：'+prev.segments.join('、'));
    need(text(x.reason)&&Array.isArray(x.impact)&&text(x.receipt),'修訂須附 reason（為何重驗）、impact（受影響題號陣列）與 receipt（改版回執的絕對路徑）');
    b.revision=proof(run,x.receipt);
    const decision=read(b.revision.path);
    // The supervisor's receipt for a revision repeats what it links, or lists the regression it ran (V4 F8). A refusal
    // names each field to copy and each impacted question without a PASS.
    const copied=[['previousBatchId',prev.batchId],['batchId',b.batchId],['reason',x.reason],['impact',x.impact]].filter(([k,want])=>canonical(decision?.[k])!==canonical(want));
    const untested=Array.isArray(decision?.regression)?x.impact.filter(id=>!decision.regression.some(r=>r?.id===id&&r.outcome==='PASS')):x.impact;
    const linked=!copied.length,tested=Array.isArray(decision?.regression)&&x.impact.length&&!untested.length;
    need(decision?.commit===b.commit&&(linked||tested),'改版回執須核對批次、候選與影響題目。回執 '+x.receipt+' 要寫 commit（本批候選 '+b.commit+
      '），並照抄 previousBatchId、batchId、reason、impact，或改附 regression 逐題列影響題號的 PASS。'+
      [...(decision?.commit===b.commit?[]:['commit 應為 '+b.commit+'，回執寫 '+brief(decision?.commit)]),
        ...(linked||tested?[]:[...copied.map(([k,want])=>k+' 應為 '+brief(want)+'，回執寫 '+brief(decision?.[k])),
          Array.isArray(decision?.regression)?'regression 缺 PASS 的題號：'+(untested.join('、')||'（impact 是空的）'):'regression 未附'])].join('，'));
    need(prev.commit===b.commit||x.impact.length,'改版須列出實際影響，不可直接沿用全套舊結果');
    const next=index(b.cases);
    for(const q of prev.cases){
      const c=next.get(q.id);
      need(c&&q.criteria.every(id=>c.criteria.includes(id))&&q.dependsOn.every(id=>c.dependsOn.includes(id))&&q.feature===c.feature&&q.expected===c.expected,'修訂不可刪改原題、預期或相依路徑：'+q.id);
    }
    need(x.impact.every(id=>next.has(id)),'修訂影響含未知題號');
    if(b.commit!==prev.commit){
      for(const r of prev.results)check(run,r.proof);
      for(const e of prev.exceptions)check(run,e.proof);
      candidate(run,prev,b);
    }
    // The failure reviews decide what is run again, so each is checked as at registration (V4 F7).
    const reviews=[],gaps=[];
    const take=(f,id,label)=>{const gap=failureReview(f,prev,id,label);if(gap)gaps.push(gap);else reviews.push(f);};
    for(const r of prev.results.filter(r=>r.outcome==='FAIL'&&r.failureReview))take(r.failureReview,r.id,'題 '+r.id+' 的 failureReview');
    for(const f of require('./segment-tests.cjs').fixPackages(run))if(overlap(f.defects,status(prev).defects))
      for(const a of (Array.isArray(f.failureProofs)?f.failureProofs:[]).filter(a=>a?.batchId===prev.batchId))take(a,a.id,'修正包 '+f.id+' 的 failureProofs（題 '+a.id+'）');
    need(!gaps.length,'補驗前先補齊失敗核實：'+gaps.join('。'));
    const redo=new Set([...status(prev).retry,...x.impact,...prev.conflicts.map(r=>r.id),...reviews.flatMap(r=>r.impact)]);
    // A result from another environment, contract or delivery target says nothing about this one: all run again.
    if(b.environment!==prev.environment||b.version!==prev.version||b.target!==prev.target)for(const c of b.cases)redo.add(c.id);
    for(const c of b.cases)if(!prev.cases.some(q=>q.id===c.id&&digest(q.dependsOn)===digest(c.dependsOn)))redo.add(c.id);
    // Across versions a retry cannot use a prior commit's upstream output.
    if(b.commit!==prev.commit)for(const id of redo)for(const key of next.get(id)?.dependsOn||[])redo.add(key);
    // Only demonstrably unaffected successes may carry forward. New paths need real inputs.
    let last=-1;
    while(last!==redo.size){
      last=redo.size;
      for(const c of b.cases)if(c.dependsOn.some(id=>redo.has(id)))redo.add(c.id);
    }
    for(const r of prev.results)if(!redo.has(r.id)){
      check(run,r.proof);if(r.output)check(run,r.output);
      b.results.push({...r,reusedFrom:prev.batchId});
    }
    prev.successor=b.batchId;
  }
  state.batches.push(b);
  return status(b);
}
function exception(run,b,x){
  need(text(x.reason)&&text(x.owner)&&text(x.next)&&text(x.exceptionId)&&x.commit===b.commit&&Array.isArray(x.scope)&&x.scope.length&&x.scope.every(id=>index(b.cases).has(id)),'監督須附例外識別、版本、範圍、理由、接續責任人與下一步'+
    (x.commit===b.commit?'':'，commit 應為本批存下的 '+brief(b.commit)+'，收到 '+brief(x.commit)));
  const p=proof(run,x.receipt),prior=b.exceptions.find(e=>e.exceptionId===x.exceptionId);
  if(prior){need(prior.fingerprint===digest(x)&&prior.proof.sha256===p.sha256,'例外裁決衝突');return {duplicate:true};}
  const decision=read(p.path);
  // The supervisor's receipt repeats the exception it grants, field by field (V4 F8). A refusal names each field that
  // differs, with the value this exception carries.
  const differ=['batchId','commit','kind','exceptionId','reason','scope','owner','next','defect'].filter(k=>canonical(decision?.[k])!==canonical(x[k]));
  need(!differ.length,'例外回執與本次裁決、範圍或責任不符。回執 '+x.receipt+' 要照抄這次例外的 batchId、commit、kind、exceptionId、reason、scope、owner、next、defect，不符：'+
    differ.map(k=>k+' 應為 '+brief(x[k])+'，回執寫 '+brief(decision?.[k])).join('，'));
  if(['blocking','production_damage'].includes(x.kind)){
    const cause=b.results.find(r=>r.outcome==='FAIL'&&r.defect===x.defect);
    need(cause&&x.scope.includes(cause.id),'提前修正限本批失敗且在核准範圍內的缺陷');
    if(x.kind==='blocking')need(b.results.some(r=>r.outcome==='SKIPPED'&&r.blockedBy===cause.id&&x.scope.includes(r.id)),'提前解阻須有未能接測的相依題原件');
  }else need(Object.hasOwn(require('./segment-tests.cjs').STOPS,x.kind)||x.kind==='external','僅限實際解阻、正在損害正式資料、外部受阻或安全停測');
  b.exceptions.push({...x,proof:p,fingerprint:digest(x),at:now()});
  return status(b);
}
function answer(run,b,x){
  const c=index(b.cases).get(x.id),done=index(b.results);
  // Each refusal names the field and the value frozen for it (V4 N14).
  need(c,'題號、候選、環境或原件位置與凍結內容不符：題號 '+brief(x.id)+' 不在批次 '+b.batchId+'，本批題號：'+b.cases.map(q=>q.id).join('、'));
  const frozen=[['commit',b.commit],['environment',b.environment],['evidence',c.evidence]].filter(([k,want])=>x[k]!==want);
  need(!frozen.length,'題號、候選、環境或原件位置與凍結內容不符：'+frozen.map(([k,want])=>k+' 應為 '+brief(want)+'，收到 '+brief(x[k])).join('，'));
  const p=proof(run,x.evidence),r={...x,proof:p,fingerprint:digest(x),at:now(),sampleSources:[]};
  const prior=done.get(c.id);
  if(prior){
    if(prior.fingerprint===r.fingerprint&&prior.proof.sha256===p.sha256)return {...status(b),duplicate:true};
    if(!b.conflicts.some(d=>d.fingerprint===r.fingerprint&&d.proof.sha256===p.sha256))b.conflicts.push(r);
    return {conflict:true};
  }
  const raw=read(p.path);
  const sealed=b.plans.find(plan=>plan.id===raw?.planId)?.cases.find(q=>q.id===x.id);
  const target=sealed?.target||b.target;
  const declared=[...(raw?.target===undefined||raw.target===target?[]:['原件的 target 是 '+brief(raw.target)+'，應為 '+brief(target)]),
    ...(x.target===undefined||x.target===target?[]:['登記的 target 是 '+brief(x.target)+'，應為 '+brief(target)]),
    ...(raw?.inputs===undefined||digest(raw.inputs)===digest(x.inputs||[])?[]:['inputs 原件寫 '+brief(raw.inputs)+'，登記寫 '+brief(x.inputs)]),
    ...['fromSample','sideEffects','isolated','output','blockedBy','exceptionId'].filter(k=>raw?.[k]!==undefined&&raw[k]!==x[k]).map(k=>k+' 原件寫 '+brief(raw[k])+'，登記寫 '+brief(x[k]))];
  need(!declared.length,'原件與申報目標、樣本、輸入或副作用不符：'+declared.join('，'));
  const listed=b.plans.some(plan=>plan.id===raw?.planId&&plan.cases.some(q=>q.id===x.id));
  const recorded=[...(raw?.id===c.id?[]:['id 原件寫 '+brief(raw?.id)+'，應為 '+brief(c.id)]),
    ...(raw?.commit===b.commit?[]:['commit 原件寫 '+brief(raw?.commit)+'，應為 '+brief(b.commit)]),
    ...(!raw?.batchId||raw.batchId===b.batchId?[]:['batchId 原件寫 '+brief(raw.batchId)+'，應為 '+brief(b.batchId)]),
    ...(!raw?.environment||raw.environment===b.environment?[]:['environment 原件寫 '+brief(raw.environment)+'，應為 '+brief(b.environment)]),
    ...(raw?.outcome===x.outcome||!raw?.outcome&&listed?[]:[raw?.outcome?'outcome 原件寫 '+brief(raw.outcome)+'，登記寫 '+brief(x.outcome)+'，outcome 只能填 PASS、FAIL、SKIPPED、BLOCKED，照原件填':
      'outcome 原件沒寫，也不是本批已封題本的這一題，請在原件寫 outcome']),
    ...(!raw?.defect||raw.defect===x.defect?[]:['defect 原件寫 '+brief(raw.defect)+'，登記寫 '+brief(x.defect)])];
  need(!recorded.length,'原件與候選、環境、題號或結果不符：'+x.id+'，'+recorded.join('，'));
  if(x.output)r.output=proof(run,x.output);
  if(x.failureReview){const gap=failureReview(x.failureReview,b,x.outcome==='FAIL'?x.id:null,'題 '+x.id+' 的 failureReview');need(!gap,gap);}
  need(['PASS','FAIL','SKIPPED','BLOCKED'].includes(x.outcome),'結果須區分通過、缺陷、缺輸入與外部受阻：outcome 只能填 PASS、FAIL、SKIPPED、BLOCKED，收到 '+brief(x.outcome));
  const skipped=['SKIPPED','BLOCKED'].includes(x.outcome);
  need(x.outcome==='FAIL'?text(x.defect):!x.defect,'只有實際缺陷計入失敗，須附缺陷編號：'+(x.outcome==='FAIL'?'FAIL 要填 defect，收到 ':x.outcome+' 不填 defect，收到 ')+brief(x.defect));
  if(skipped){
    need(text(x.reason)&&text(x.next),'未跑項須附原因與接續方式：'+x.outcome+' 要填 reason 與 next，收到 reason '+brief(x.reason)+'、next '+brief(x.next));
    if(x.outcome==='SKIPPED'){
      need(c.dependsOn.includes(x.blockedBy)&&['FAIL','BLOCKED','SKIPPED'].includes(done.get(x.blockedBy)?.outcome),
        '跳過無據：須指出實際未能提供輸入的前題。blockedBy 填本題相依而沒過的前題（相依：'+(c.dependsOn.join('、')||'無')+'），收到 '+brief(x.blockedBy));
      need(!b.samples.some(s=>s.from===x.blockedBy&&s.to===x.id),'已有適用樣本，必須接測');
      const dirs=sources(run,b.segments).scope.flatMap(s=>s.smoke?.handoffs||[]).map(h=>h.samples)
        .filter(d=>fs.existsSync(d)&&fs.readdirSync(d).length);
      if(dirs.length&&!c.realOnly){
        need(text(x.unavailable),'題 '+c.id+' 登記 SKIPPED，但已登記的交接樣本目錄有內容：填 unavailable，指向核對樣本不適用的原件（內含 from、to、commit、applicable:false、reason、samplesHash），或改用適用的樣本接測');
        const refusal=proof(run,x.unavailable),record=read(refusal.path);
        need(record.from===x.blockedBy&&record.to===c.id&&record.commit===b.commit&&record.applicable===false&&text(record.reason)&&
          record.samplesHash===require('./segment-tests.cjs').samplesHash(dirs),'跳過須核對已登記樣本不適用的原因、範圍與摘要'+
          (record.commit===b.commit?'':'，unavailable 原件的 commit 應為本批存下的 '+brief(b.commit)+'，收到 '+brief(record.commit)));
        r.unavailable=refusal;
      }
    }else{
      const ruling=b.exceptions.find(e=>e.exceptionId===x.exceptionId&&e.scope.includes(c.id));
      need(ruling&&(ruling.kind==='external'||Object.hasOwn(require('./segment-tests.cjs').STOPS,ruling.kind)),'停測範圍未經核准');
    }
  }else{
    const inputs=x.inputs||[];
    need(Array.isArray(inputs)&&inputs.length===c.dependsOn.length,'須核對所有使用的輸入來源：inputs 要為每個相依題列一筆（相依：'+(c.dependsOn.join('、')||'無')+'），收到 '+
      (Array.isArray(inputs)?inputs.length+' 筆':kind(inputs)));
    for(const id of c.dependsOn){
      const input=inputs.find(i=>i.id===id),before=done.get(id);
      need(before&&input,'欠缺前題結果或來源：'+id);
      if(input.fromSample===true){
        const sample=b.samples.find(s=>s.from===id&&s.to===c.id&&s.file.sha256===input.sha256&&s.sourceRun===input.sourceRun);
        need(sample&&before.outcome!=='PASS','沒有適用的樣本回執，或已有真實輸出可用');
        r.sampleSources.push(sample.file.sha256);
      }else{
        need(before.outcome==='PASS'&&(before.output||before.proof).sha256===input.sha256,'輸入未通過或來源與前題不符：'+id);
        r.sampleSources.push(...before.sampleSources);
      }
    }
    r.sampleSources=unique(r.sampleSources);
    need(!r.sampleSources.length||!c.realOnly&&x.isolated===true&&x.sideEffects===false,'樣本路徑只可隔離測試，不得觸發外部副作用');
    need((!x.fromSample&&!raw.fromSample&&[x.inputSource,raw.inputSource].every(v=>v===undefined||v==='real'))||r.sampleSources.length,'未核實樣本來源');
    if(r.sampleSources.length)need(!raw.effects?.length,'樣本路徑有外部副作用');
  }
  r.real=x.outcome==='PASS'&&!r.sampleSources.length;
  b.results.push(r);
  return {...status(b),real:r.real,sampleSources:r.sampleSources,sha256:(r.output||r.proof).sha256};
}
// Every defect must have a collected repair in the candidate. The supervisor can let
// a precisely identified blocking repair go first; a stop by itself grants no repair.
function candidate(run,b,x){
  const s=status(b),tests=require('./segment-tests.cjs');
  need(!s.conflicts,'同場結果衝突，須補驗');
  if(b.commit===x.commit)return;
  const defects=s.collected?s.defects:x.defects;
  need(s.collected||defects?.length&&defects.every(id=>early(b,id)),'本輪尚未收齊，不能提前更換候選：'+s.pending.join('、'));
  // The task repo is the one freeze and collect read (acceptance-audit.cjs commitRepo), so a task with no deploy
  // registered checks a fix against its project root (R8-B1, /root 2026-12-18). Before, only deploy.json's deploy.repo was
  // read here, and without it every candidate not written exactly as a fix's commit was refused as lacking the fix.
  const fixes=tests.fixPackages(run),repo=require('./acceptance-audit.cjs').commitRepo(run,binding(run));
  for(const defect of defects){
    const adopted=fixes.some(f=>{
      if(f.batchId&&f.batchId!==b.batchId||f.segment&&!b.segments.includes(f.segment)||f.criteria?.length&&!overlap(f.criteria,b.criteria))return false;
      if(!f.defects.includes(defect)||!text(f.commit)||!text(x.commit)||!(Date.parse(f.collectedAt)>=Date.parse(b.at)))return false;
      if(f.commit===x.commit)return true;
      if(!repo)return false;
      // Both are resolved in the task repo by the shared resolver first (R7P-1, /root 2026-12-18), so 4 to 6 characters
      // naming one commit count and a spelling that names several commits or none does not.
      try{const full=v=>require('./acceptance-audit.cjs').resolveCommit(run,binding(run),repo,v);
        require('node:child_process').execFileSync('git',['-C',repo,'merge-base','--is-ancestor',full(f.commit),full(x.commit)],{stdio:'ignore'});return true;}catch{return false;}
    });
    need(adopted,'候選未包含本輪已採用的修正：'+defect);
  }
}
function early(b,defect){return b.exceptions.some(e=>['blocking','production_damage'].includes(e.kind)&&e.defect===defect);}
function relevant(run,x){
  const criteria=x.criteria||x.acceptanceIds||[];
  return active(load(run)).filter(b=>b.batchId===x.batchId||b.segments.includes(x.segment)||overlap(criteria,b.criteria)||overlap(x.defects||[],status(b).defects));
}
function guard(run,action,x){
  need(['edit','fix','candidate','accept'].includes(action),'未知批次動作');
  const list=relevant(run,x),criteria=x.criteria||x.acceptanceIds||[];
  if(!list.length&&!x.batchId&&(!fs.existsSync(path.join(lanes.taskRun(run),'binding.json'))||binding(run).workflowRevision!==4))return null;
  if(action==='edit'&&!list.length)return null;
  if(action==='candidate'&&!list.length&&!x.batchId&&!x.target)return null; // first version, before testing
  need(list.length&&(!x.batchId||list.some(b=>b.batchId===x.batchId)),'尚未固定同版必測批次，或批次已封存');
  if(action==='accept')need(criteria.every(id=>list.some(b=>b.criteria.includes(id))),'送驗條文未涵蓋在測試批次');
  for(const b of list){
    verifyEvidence(run,b);
    const s=status(b);
    need(!s.conflicts,'同場結果衝突，須補驗');
    if(action==='candidate'){
      need(!x.target||x.target===b.target,'交付目標不符');
      need(!x.batchId||x.batchId===b.batchId&&x.commit===b.commit,'建置與部署須綁定本版測試批次');
      candidate(run,b,x);
    }else if(action==='accept'){
      need(x.commit===b.commit,'採認須同版真實通過：送驗版本 '+brief(x.commit)+' 和測試批次 '+b.batchId+' 的候選 '+b.commit+' 不同。送驗的版本要和批次候選相同，'+
        '換了版本就由監督以修訂凍結新候選的批次（previousBatchId 填 '+b.batchId+'）並補驗受影響的題');
      const pending=b.cases.filter(c=>(!criteria.length||overlap(criteria,c.criteria))&&s.retry.includes(c.id));
      need(!pending.length,'採認須同版真實通過，待補驗：'+pending.map(c=>c.id).join('、'));
    }else if(action==='fix'){
      need(x.defects?.length&&x.defects.every(id=>s.defects.includes(id)&&(s.collected||early(b,id))),'修正須對到已核實缺陷並先收齊可跑題，待測：'+s.pending.join('、'));
    }else need(s.chainComplete,'測試尚有未通過項，修正包須指明缺陷並依批次處理');
  }
  return digest(list);
}
// The frozen batch holding a received run's plan at the package's version. Intake (verify-run.cjs receive) checks the
// run's commits against it before anything is recorded, and verify below checks the answers against it.
function batchOf(run,pack,planId){
  return relevant(run,pack).find(b=>b.plans.some(p=>p.id===planId&&p.packageId===pack.id)&&sameCommit(run,pack.commit,b.commit));
}
function verify(run,pack,r){
  const list=relevant(run,pack);
  if(!list.length&&binding(run).workflowRevision!==4)return;
  const b=batchOf(run,pack,r.planId);
  need(b,'須先凍結同版題本、功能與交接路徑');
  verifyEvidence(run,b);
  need(contract.exactTime(r.startedAt)>=Date.parse(b.at),'實跑早於測試批次凍結');
  need(!b.conflicts.length,'同場結果衝突，須補驗');
  for(const v of r.results){
    const result=index(b.results).get(v.id),defect=r.defects.find(d=>d.id===v.id),pending=r.pending.some(d=>d.id===v.id&&!['integration','source'].includes(d.kind));
    need(result&&(!v.evidence||result.evidence===v.evidence)&&(defect?result.outcome==='FAIL'&&result.defect===defect.defect:
      pending?['SKIPPED','BLOCKED'].includes(result.outcome):result.outcome==='PASS'&&(v.inputSource!=='generated'||!result.real)),'收件與逐題批次原件不符：'+v.id);
  }
}
function command(run,op,x){
  // Test batches exist only from V4 on. v1.33.0 had no such command, so refusing an older run takes nothing it could do.
  const file=path.join(lanes.taskRun(run),'binding.json');
  need(fs.existsSync(file)&&binding(run).workflowRevision===4,'test-batch.cjs 只用在新案（binding 的 workflowRevision 為 4）。這個任務不是新案，舊案不使用測試批次，'+
    '短測照原本的方式用 segment-tests.cjs record 登記，同版測試照原本的收件流程交回');
  return lock(run,()=>{
    const state=load(run),b=state.batches.find(b=>b.batchId===x.batchId);
    if(op==='status'){need(b,'查無測試批次');return status(b);}
    require('./rework.cjs').mainlineOnly('登記測試批次');
    authorize(run,op);
    // Fields nobody reads are refused before anything is recorded (V4 F6). Test batches exist only from V4 on.
    const extra=undefinedFields(op,x);
    need(!extra,extra);
    let out;
    if(op==='freeze')out=freeze(run,state,x);
    else{
      need(b,'查無測試批次 '+x.batchId+'：先由監督凍結這一批');
      const open=openBatch(state.batches,b.batchId);
      need(!b.successor,'批次 '+b.batchId+' 已由 '+b.successor+' 接續並封存，未完成的題目已轉入進行中的批次 '+open+'：請在 '+open+' 登記');
      verifyEvidence(run,b);
      need(op==='exception'||op==='result','未知批次指令');
      out=op==='exception'?exception(run,b,x):answer(run,b,x);
    }
    save(run,state);
    need(!out.conflict,'同題結果衝突，已保留兩份，須另批補驗');
    return out;
  });
}
module.exports={command,authorize,guard,verify,batchOf,lock,proof,digest,relevant,verifyEvidence,load,status,openBatch,failureReview,place,allowed};
if(require.main===module)process.once('exit',()=>{require('./telemetry-hook.cjs').capture(process.argv[3]);});
if(require.main===module)try{
  const [op,run,file]=process.argv.slice(2);
  need(path.isAbsolute(run||'')&&path.isAbsolute(file||''),'Usage: test-batch.cjs freeze|result|exception|status ABSOLUTE_RUN ABSOLUTE_INPUT_JSON');
  console.log(JSON.stringify(command(run,op,read(file))));
}catch(e){console.error(e.message);process.exitCode=1;}
