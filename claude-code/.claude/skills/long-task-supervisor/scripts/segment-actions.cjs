'use strict';
// An authorized development action can start before a separate real-device check or acceptance dependency.
// A legacy dependsOn still blocks the whole segment until the supervisor supplies the finer action plan.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const lanes=require('./lanes.cjs');
// kind names why a package cannot start yet. Dispatch planning and its measurement read it with the message.
const need=(ok,msg,kind)=>{if(!ok)throw Object.assign(Error(msg),kind&&{kind});};
const text=v=>typeof v==='string'&&v.trim().length>0;
const keyOf=(segment,action)=>segment+'/'+action;
// A version as written, for a refusal that shows both sides (R6I-13 rule 2).
const shown=v=>typeof v==='string'&&v?v:(JSON.stringify(v)??'（未填）');
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const file=run=>path.join(lanes.taskRun(run),'segment-action-receipts.json');
const read=run=>fs.existsSync(file(run))?JSON.parse(fs.readFileSync(file(run),'utf8')):{};
// Inputs identify the exact bytes authorized for preparation. A dependency on a
// receipt remains a dependency even if the proposed branch already exists.
function inputsMissing(binding,action){
  return (action.scope?.inputs||[]).flatMap(({path:file,sha256})=>{
    try{
      const actual=fs.realpathSync(file);
      if(!(binding.allowedRoots||[]).some(r=>actual.startsWith(fs.realpathSync(r)+path.sep)))return [file+' 不在授權路徑'];
      if(hash(fs.readFileSync(actual))===sha256)return [];
    }catch{}
    return [file+' 缺件或版本不符 '+sha256];
  });
}
function fields(segment){
  if(segment.actions===undefined&&segment.hardDependsOn===undefined)return {};
  need(Array.isArray(segment.actions)&&segment.actions.length,'actions 要列出已授權的可執行動作');
  const ids=new Set();
  for(const action of segment.actions){
    need(action&&typeof action.id==='string'&&/^[a-zA-Z0-9_-]+$/.test(action.id)&&!ids.has(action.id),'動作 ID 要唯一');ids.add(action.id);
    need(['develop','sharedTest','accept'].includes(action.kind)&&text(action.authorization),'動作須有類型與權限依據');
    need(Array.isArray(action.criteria)&&action.criteria.length&&action.criteria.every(id=>segment.criteria.includes(id)),'動作要列出本段條文');
    need(Array.isArray(action.requires)&&action.requires.every(text),'requires 要列條文或 區段/動作；無前置寫 []');
    const spec=action.scope;
    if(spec!==undefined){
      need(text(action.commit)&&text(spec?.environment)&&path.isAbsolute(spec.workspace||''),'獨立動作須指定版本、環境與工作區絕對路徑');
      need(Array.isArray(spec.inputs)&&spec.inputs.length&&spec.inputs.every(x=>path.isAbsolute(x?.path||'')&&/^[0-9a-f]{64}$/.test(x.sha256)),'動作輸入要有絕對路徑與 SHA-256');
      need(Array.isArray(spec.outputs)&&spec.outputs.length&&spec.outputs.every(f=>text(f)&&path.isAbsolute(f)),'動作產出要列出可核實的原件絕對路徑');
      for(const k of ['editable','exclusiveResources'])need(Array.isArray(spec[k])&&spec[k].every(text),'動作須列出 '+k+'，無則 []');
    }
    need(action.commit===undefined||text(action.commit),'有指定版本時 commit 必須有效');
  }
  need(segment.hardDependsOn===undefined||Array.isArray(segment.hardDependsOn)&&segment.hardDependsOn.every(text),'硬前置要列區段');
  return {actions:segment.actions.map(a=>({id:a.id,kind:a.kind,criteria:[...a.criteria],requires:[...a.requires],authorization:a.authorization,...(a.commit?{commit:a.commit}:{}),...(a.scope?{scope:a.scope}:{})})),
    hardDependsOn:[...(segment.hardDependsOn||[])]};
}
function validate(table){
  const graph=new Map(),criteria=new Set(table.flatMap(s=>s.criteria)),segments=new Set(table.map(s=>s.id));
  for(const segment of table){
    const hard=segment.actions?segment.hardDependsOn||[]:segment.dependsOn||[];
    for(const id of hard)need(segments.has(id),'硬前置區段不存在：'+id);
    const deps=hard.map(id=>'segment:'+id);
    graph.set('segment:'+segment.id,segment.criteria.map(c=>'criterion:'+c));
    for(const c of segment.criteria)graph.set('criterion:'+c,[...deps,...(segment.actions||[]).filter(a=>a.kind==='accept'&&a.criteria.includes(c)).map(a=>keyOf(segment.id,a.id))]);
    for(const a of segment.actions||[])graph.set(keyOf(segment.id,a.id),[...deps,...a.requires.map(id=>criteria.has(id)?'criterion:'+id:id)]);
  }
  for(const [key,edges] of graph)for(const dep of edges)need(graph.has(dep),'動作 '+key+' 依賴不存在的條文或動作：'+dep);
  require('./segment-tests.cjs').acyclic([...graph].map(([id,dependsOn])=>({id,dependsOn})),'動作依賴形成循環：');
}
// R6I-13 rule 1: a new task's plan stores each action version as its full commit, resolved where the plan is registered
// (segments.cjs), so a package or a record compares against one spelling. entryCommit decides which values it resolves
// and keeps every other one as written, an older task's included (v1.33.0).
function pin(run,binding,table){
  const {entryCommit}=require('./acceptance-audit.cjs');
  for(const s of table)for(const a of s.actions||[])if(a.commit!==undefined)a.commit=entryCommit(run,binding,a.commit,{id:'區段動作 '+keyOf(s.id,a.id)});
  return table;
}
function view(run,table=require('./segments.cjs').read(run)||[]){
  const task=lanes.taskRun(run),config=path.join(task,'binding.json');
  const binding=table.length||fs.existsSync(config)?JSON.parse(fs.readFileSync(config,'utf8')):{};
  const snapshot=path.join(task,binding.dispatchAudit?.snapshot||'dispatch.json');
  const items=fs.existsSync(snapshot)?require('./acceptance-audit.cjs').effectiveItems(task,JSON.parse(fs.readFileSync(snapshot))):[];
  const passed=new Set(items.filter(i=>['PASS','EXCLUDED'].includes(i.status)).map(i=>i.id));
  const done=new Set(table.filter(s=>s.criteria.every(c=>passed.has(c))).map(s=>s.id));
  const records=read(run),byKey=new Map();
  for(const s of table)for(const a of s.actions||[])byKey.set(keyOf(s.id,a.id),{s,a});
  let contract;
  const effective=()=>{
    if(!contract)contract=binding.contractSha256?require('./contract-state.cjs').effective(task,binding):
      (fs.existsSync(path.join(task,'contract.json'))?JSON.parse(fs.readFileSync(path.join(task,'contract.json'))):{criteria:[]});
    return contract;
  };
  const passedRow=new Map(items.map(i=>[i.id,i]));
  const criterion=id=>{const c=effective();return [c.criteria.find(i=>i.id===id)||c.excluded?.find(i=>i.id===id)||null,
    c.authorizationUpdates?.find(i=>i.id===id)||null];};
  const basis=(s,a)=>{
    const hard=(s.hardDependsOn||[]).flatMap(id=>table.find(item=>item.id===id)?.criteria||[]);
    const prerequisite=id=>byKey.has(id)?[id,records[id]||null]:[id,criterion(id),passedRow.get(id)||null];
    return hash(JSON.stringify([a,a.criteria.map(criterion),[...a.requires,...hard].map(prerequisite)]));
  };
  const verified=new Map();
  function achieved(key,chain=new Set()){
    if(verified.has(key))return verified.get(key);
    const pair=byKey.get(key),record=records[key];
    if(!pair||!record||chain.has(key))return false;
    chain.add(key);
    const {s,a}=pair;
    const ok=record.basis===basis(s,a)&&!inputsMissing(binding,a).length&&(s.hardDependsOn||[]).every(id=>done.has(id))&&
      a.requires.every(id=>passed.has(id)||achieved(id,chain))&&record.evidence.every(e=>{try{return hash(fs.readFileSync(e.path))===e.hash;}catch{return false;}});
    chain.delete(key);verified.set(key,ok);return ok;
  }
  // Without an action a segment is one action over the whole segment: each segment it names in
  // dependsOn or hardDependsOn passes first. Dispatch, build, deploy and acceptance read this list.
  const missing=(s,a)=>!a?[...new Set([...(s.dependsOn||[]),...(s.hardDependsOn||[])])].filter(id=>!done.has(id)):
    [...(s.actions?s.hardDependsOn||[]:s.dependsOn||[]).filter(id=>!done.has(id)),...a.requires.filter(id=>!passed.has(id)&&!achieved(id)),...inputsMissing(binding,a)];
  return {done,passed,basis,achieved,missing,byKey,table,v4:binding.workflowRevision===4};
}
// Segments with authorized actions that a package works for, by its segment or its criteria.
const actionSegments=(item,table)=>table.filter(s=>s.actions?.length&&(s.id===item.segment||s.criteria.some(c=>(item.acceptanceIds||[]).includes(c))));
// What still blocks this kind of action on these criteria. A deploy passes its candidate, which a
// pending V4 action pinned to another commit does not cover (a non-Git sha256: version names no commit).
// An action already registered on its own commit is done and does not pin later candidates.
// A V4 segment without actions waits as one action for its segments. Legacy runs keep checking
// such a segment at dispatch only.
function blockers(run,segmentId,kind,ids,commit){
  const table=require('./segments.cjs').read(run)||[],s=table.find(item=>item.id===segmentId);
  if(!s)return [];
  const state=view(run,table);
  const targets=ids?.length?ids:s.criteria;
  if(!s.actions){
    const reason=state.v4?state.missing(s):[];
    return reason.length?[{id:s.id,criteria:targets,reason}]:[];
  }
  const matching=s.actions.filter(a=>a.kind===kind&&a.criteria.some(c=>targets.includes(c)));
  const version=a=>state.v4&&commit&&a.commit&&!a.commit.startsWith('sha256:')&&a.commit!==commit&&!state.achieved(keyOf(s.id,a.id))?
    ['動作 '+a.id+' 未核定候選 '+commit+'，核定的版本是 '+a.commit+'。候選若就是這一版，commit 照抄 '+a.commit+'，要測另一版先請監督改核定版本']:[];
  const blocked=matching.map(a=>({id:a.id,criteria:a.criteria.filter(c=>targets.includes(c)),reason:[...state.missing(s,a),...version(a)]})).filter(x=>x.reason.length);
  const hard=(s.hardDependsOn||[]).filter(id=>!state.done.has(id));
  if(hard.length&&!matching.length)blocked.push({id:s.id,criteria:targets,reason:hard});
  return blocked;
}
function record(run,input){
  const task=lanes.taskRun(run);
  return lanes.withTaskLock(task,'lane-schedule.lock',()=>{
    const state=view(run),pair=state.byKey.get(input.action);
    need(pair,'查無已授權的 區段/動作');
    const {s,a}=pair,binding=JSON.parse(fs.readFileSync(path.join(run,'binding.json'),'utf8'));
    const caller=binding.platform==='codex'?process.env.CODEX_THREAD_ID:process.env.CLAUDE_SESSION_ID;
    const owner=lanes.all(task).find(l=>l.id===(s.lane||'main'));
    need(!caller||caller===binding.supervisorId||caller===binding.toolSessionId||caller===owner?.executorId,'由主責線或監督登記動作原件');
    need(!state.missing(s,a).length,'動作仍在等前置：'+state.missing(s,a));
    need(!a.commit||input.commit===a.commit,'實際版本不符動作指定版本。動作 '+input.action+' 核定的版本是 '+a.commit+'，這次登記的 commit 是 '+shown(input.commit)+
      '。做的若是這一版，commit 照抄 '+a.commit+'，做的是另一版要先請監督改核定版本');
    need(a.kind!=='accept'||a.criteria.every(c=>state.passed.has(c)),'正式採認要先有已通過的逐條裁決');
    need(Array.isArray(input.evidence)&&input.evidence.length,'附可讀的實跑原件');
    const evidence=input.evidence.map(p=>{
      need(typeof p==='string'&&path.isAbsolute(p),'原件須使用絕對路徑');const real=fs.realpathSync(p);
      need((binding.allowedRoots||[]).some(root=>{const rel=path.relative(fs.realpathSync(root),real);return rel!== '..'&&!rel.startsWith('../')&&!path.isAbsolute(rel);}), '原件不在允許路徑內');
      return {path:real,hash:hash(fs.readFileSync(real))};
    });
    if(binding.workflowRevision===4&&a.kind!=='accept')need(a.scope,'登記前須由監督核定動作 scope');
    if(a.scope){
      need(a.scope.outputs.every(p=>evidence.some(e=>e.path===fs.realpathSync(p))),'動作缺少核定的交付原件');
      require('./action-reservations.cjs').requireDelivery(task,input,state.basis(s,a),evidence);
    }
    const records=read(run),result={basis:state.basis(s,a),commit:input.commit||null,evidence};
    if(JSON.stringify(records[input.action])!==JSON.stringify(result)){
      records[input.action]=result;const tmp=file(run)+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,JSON.stringify(records,null,2)+'\n');fs.renameSync(tmp,file(run));
    }
    return result;
  });
}
function checkItem(item,state,binding){
  const ids=item.acceptanceIds||[],matched=actionSegments(item,state.table);
  need(!item.segmentAction||matched.length,'查無授權動作 '+item.segmentAction);
  const checked=[];
  if(binding.workflowRevision===4&&item.handle!=='main'&&!item.handle?.startsWith('resource:'))
    need(matched.length&&ids.length&&ids.every(c=>matched.some(s=>s.criteria.includes(c))),item.id+' 缺核准動作與條文，先由監督核定區段動作表','authorization');
  for(const s of state.table)if(!s.actions&&(s.id===item.segment||s.criteria.some(c=>ids.includes(c)))){
    const missing=state.missing(s);
    need(!missing.length,'工作包 '+item.id+' 尚缺區段前置：'+missing.join('、'),'dependency');
  }
  for(const s of matched){
    const explicit=item.segmentAction,actions=s.actions.filter(a=>explicit?a.id===explicit:
      a.kind===(item.scarceMachine?'sharedTest':'develop')&&a.criteria.some(c=>ids.includes(c)));
    need(actions.length===1,'工作包 '+item.id+' 要以 [區段動作] 指定唯一授權動作');
    const a=actions[0],scope=a.scope;
    need(a.kind!=='accept'&&ids.some(c=>a.criteria.includes(c))&&ids.filter(c=>s.criteria.includes(c)).every(c=>a.criteria.includes(c))&&
      (!item.scarceMachine||a.kind==='sharedTest'),'派工超出已授權動作或實機範圍');
    const missing=state.missing(s,a);
    need(!missing.length,'工作包 '+item.id+' 尚缺動作前置：'+missing.join('、'),'dependency');
    const field=item.commit?'commit':'workspace.base',written=item.commit||item.workspace?.base;
    need(!a.commit||a.commit===written,'工作包 '+item.id+' 缺指定版本 '+a.commit+'。動作 '+keyOf(s.id,a.id)+' 核定的版本是 '+a.commit+'，工作包的 '+field+' 是 '+shown(written)+
      '。這個包做的若是這一版，'+field+' 照抄 '+a.commit+'，做的是另一版要先請監督改核定版本');
    need(scope||binding.workflowRevision!==4,'工作包 '+item.id+' 的動作缺 scope，請監督核定輸入、產出、環境與範圍','authorization');
    if(scope){
      const wp=require('./work-package.cjs');
      const uses=v=>(v||[]).map(x=>wp.resourceKey(x.key)+'='+x.units);
      item.readable=scope.inputs.map(i=>i.path);
      item.outputPaths=scope.outputs;
      const same=(a,b)=>JSON.stringify([...a].sort())===JSON.stringify([...b].sort());
      need(item.workspace?.base===a.commit,'工作包 '+item.id+' 的 workspace.base 是 '+shown(item.workspace?.base)+'，核定動作 '+keyOf(s.id,a.id)+' 的版本是 '+a.commit+
        '。這個包做的若是這一版，workspace.base 照抄 '+a.commit+'，做的是另一版要先請監督改核定版本');
      need(item.segment===s.id&&item.segmentAction===a.id&&item.workspace?.path===scope.workspace&&
        item.environment===scope.environment&&same(scope.editable,item.editable||[])&&same(wp.resourceClaims(scope.exclusiveResources).map(x=>x.key),wp.resourceClaims(item.exclusiveResources).map(x=>x.key))&&same(uses(scope.uses),uses(item.uses)),
        item.id+' 與核定動作的工作區、環境或資源不一致');
    }
    checked.push({key:keyOf(s.id,a.id),basis:state.basis(s,a),scoped:!!scope});
  }
  return checked;
}
function dispatchCheck(run,snapshot,previous){
  const old=new Map((previous?.packages?.inFlight||[]).map(i=>[i.id,i]));
  const active=snapshot.packages?.inFlight||[];
  if(!active.length)return;
  const binding=JSON.parse(fs.readFileSync(path.join(run,'binding.json')));
  const state=view(run);
  for(const item of active){
    const prior=old.get(item.id);
    const changed=['handle','attemptId','segment','segmentAction','acceptanceIds','workspace','editable','exclusiveResources','uses','versionFile','commit','environment','scarceMachine','authorization','dependencies','purpose']
      .some(k=>JSON.stringify(prior?.[k])!==JSON.stringify(item[k]));
    if(prior&&!changed){
      if(prior.actionBasis)item.actionBasis=prior.actionBasis;
      if(prior.readable)item.readable=prior.readable;
      if(prior.outputPaths)item.outputPaths=prior.outputPaths;
      continue;
    }
    const checked=checkItem(item,state,binding);
    if(checked.length)item.actionBasis=checked;
    else delete item.actionBasis;

  }
}
module.exports={fields,validate,pin,view,blockers,record,dispatchCheck,checkItem,actionSegments};
