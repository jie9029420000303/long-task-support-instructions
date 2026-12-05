'use strict';
// An authorized development action can start before a separate real-device check or acceptance dependency.
// A legacy dependsOn still blocks the whole segment until the supervisor supplies the finer action plan.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const lanes=require('./lanes.cjs');
const need=(ok,msg)=>{if(!ok)throw Error(msg);};
const text=v=>typeof v==='string'&&v.trim().length>0;
const keyOf=(segment,action)=>segment+'/'+action;
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const file=run=>path.join(lanes.taskRun(run),'segment-action-receipts.json');
const read=run=>fs.existsSync(file(run))?JSON.parse(fs.readFileSync(file(run),'utf8')):{};
function fields(segment){
  if(segment.actions===undefined&&segment.hardDependsOn===undefined)return {};
  need(Array.isArray(segment.actions)&&segment.actions.length,'actions 要列出已授權的可執行動作');
  const ids=new Set();
  for(const action of segment.actions){
    need(action&&typeof action.id==='string'&&/^[a-zA-Z0-9_-]+$/.test(action.id)&&!ids.has(action.id),'動作 ID 要唯一');ids.add(action.id);
    need(['develop','sharedTest','accept'].includes(action.kind)&&text(action.authorization),'動作須有類型與權限依據');
    need(Array.isArray(action.criteria)&&action.criteria.length&&action.criteria.every(id=>segment.criteria.includes(id)),'動作要列出本段條文');
    need(Array.isArray(action.requires)&&action.requires.every(text),'requires 要列條文或 區段/動作；無前置寫 []');
    need(action.commit===undefined||text(action.commit),'有指定版本時 commit 必須有效');
  }
  need(segment.hardDependsOn===undefined||Array.isArray(segment.hardDependsOn)&&segment.hardDependsOn.every(text),'硬前置要列區段');
  return {actions:segment.actions.map(a=>({id:a.id,kind:a.kind,criteria:[...a.criteria],requires:[...a.requires],authorization:a.authorization,...(a.commit?{commit:a.commit}:{})})),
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
function view(run,table=require('./segments.cjs').read(run)||[]){
  const task=lanes.taskRun(run),binding=JSON.parse(fs.readFileSync(path.join(task,'binding.json'),'utf8'));
  const snapshot=path.join(task,binding.dispatchAudit?.snapshot||'dispatch.json');
  const items=fs.existsSync(snapshot)?JSON.parse(fs.readFileSync(snapshot)).acceptance?.items||[]:[];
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
    const ok=record.basis===basis(s,a)&&(s.hardDependsOn||[]).every(id=>done.has(id))&&
      a.requires.every(id=>passed.has(id)||achieved(id,chain))&&record.evidence.every(e=>{try{return hash(fs.readFileSync(e.path))===e.hash;}catch{return false;}});
    chain.delete(key);verified.set(key,ok);return ok;
  }
  const missing=(s,a)=>[...(s.actions?s.hardDependsOn||[]:s.dependsOn||[]).filter(id=>!done.has(id)),...a.requires.filter(id=>!passed.has(id)&&!achieved(id))];
  return {done,passed,basis,achieved,missing,byKey};
}
function blockers(run,segmentId,kind,ids){
  const table=require('./segments.cjs').read(run)||[],s=table.find(item=>item.id===segmentId);
  if(!s?.actions)return [];
  const state=view(run,table);
  const targets=ids?.length?ids:s.criteria;
  const matching=s.actions.filter(a=>a.kind===kind&&a.criteria.some(c=>targets.includes(c)));
  const blocked=matching.map(a=>({id:a.id,criteria:a.criteria.filter(c=>targets.includes(c)),reason:state.missing(s,a)})).filter(x=>x.reason.length);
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
    need(!a.commit||input.commit===a.commit,'實際版本不符動作指定版本');
    need(a.kind!=='accept'||a.criteria.every(c=>state.passed.has(c)),'正式採認要先有已通過的逐條裁決');
    need(Array.isArray(input.evidence)&&input.evidence.length,'附可讀的實跑原件');
    const evidence=input.evidence.map(p=>{
      need(typeof p==='string'&&path.isAbsolute(p),'原件須使用絕對路徑');const real=fs.realpathSync(p);
      need((binding.allowedRoots||[]).some(root=>{const rel=path.relative(fs.realpathSync(root),real);return rel!== '..'&&!rel.startsWith('../')&&!path.isAbsolute(rel);}), '原件不在允許路徑內');
      return {path:real,hash:hash(fs.readFileSync(real))};
    });
    const records=read(run),result={basis:state.basis(s,a),commit:input.commit||null,evidence};
    if(JSON.stringify(records[input.action])!==JSON.stringify(result)){
      records[input.action]=result;const tmp=file(run)+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,JSON.stringify(records,null,2)+'\n');fs.renameSync(tmp,file(run));
    }
    return result;
  });
}
function dispatchCheck(run,snapshot,previous){
  const old=new Map((previous?.packages?.inFlight||[]).map(i=>[i.id,i]));
  const starts=(snapshot.packages?.inFlight||[]).filter(i=>old.get(i.id)?.handle!==i.handle||!old.has(i.id));
  if(!starts.length)return;
  const table=require('./segments.cjs').read(run)||[];
  for(const item of starts){
    const ids=item.acceptanceIds||[];
    const matching=table.filter(s=>s.actions&&(s.id===item.segment||s.criteria.some(c=>ids.includes(c))));
    for(const s of matching){
      const explicit=item.segmentAction,actions=s.actions.filter(a=>explicit?a.id===explicit:
        a.kind===(item.scarceMachine?'sharedTest':'develop')&&a.criteria.some(c=>ids.includes(c)));
      need(actions.length===1,'工作包 '+item.id+' 要以 [區段動作] 指定唯一授權動作');
      const a=actions[0];
      need(a.criteria.some(c=>ids.includes(c))&&(!item.scarceMachine||a.kind==='sharedTest'),'派工超出已授權動作或實機範圍');
      const state=view(run,table),missing=state.missing(s,a);
      need(!missing.length,'工作包 '+item.id+' 尚缺動作前置：'+missing.join('、'));
    }
  }
}
module.exports={fields,validate,view,blockers,record,dispatchCheck};
