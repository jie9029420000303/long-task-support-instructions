// A checked wait suppresses redundant model reviews, never event consumption.
const fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path');
const sha=file=>fs.existsSync(file)?crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'):null;
function validateWait(config,wait){
  const need=(ok,message)=>{if(!ok)throw Error(message);};
  need(wait&&['user_approval','external_result'].includes(wait.kind),'Checked wait needs user_approval or external_result kind');
  need(Array.isArray(wait.conditions),'Checked wait needs explicit conditions');
  for(const item of wait.conditions){
    need(item&&path.isAbsolute(item.path)&&config.allowedRoots?.some(root=>{const rel=path.relative(root,item.path);return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));}),'Wait condition outside allowed roots');
    need((item.sha256===null||/^[a-f0-9]{64}$/.test(item.sha256))&&sha(item.path)===item.sha256,'Wait condition missing or changed');
  }
  if(wait.resumeAt!==undefined)need(Number.isFinite(Date.parse(wait.resumeAt))&&Date.parse(wait.resumeAt)>Date.now(),'Wait resumeAt must be a future, source-backed deadline');
  need(wait.kind==='user_approval'||wait.conditions.length||wait.resumeAt,'External wait needs an observable result or deadline');
  if(wait.upstream!==undefined)need(wait.kind==='external_result'&&Array.isArray(wait.upstream)&&wait.upstream.length&&
    wait.upstream.every(id=>typeof id==='string'&&/^[a-zA-Z0-9_-]+$/.test(id)),'upstream 請列上游執行線 ID');
  if(wait.dependsOn!==undefined){
    need(wait.kind==='user_approval'&&Array.isArray(wait.dependsOn),'dependsOn belongs to a user_approval wait and must be a list');
    for(const item of wait.dependsOn)need(item&&[item.id,item.pendingKey,item.reason].every(value=>typeof value==='string'&&value.trim()),
      'Each dependsOn entry needs id, pendingKey and reason（每條未通過條文寫明依賴哪個待決 key 與原因）');
  }
  return wait;
}
// Jay 2026-11-13: 「等我回覆期間，跟這沒關係的工作應該要求執行主線繼續做，而不是整個停下來等我」. A WebRPA 11/07-11/12 stood
// still 7.2 hours behind questions for Jay. An approval wait silences the idle and hourly reviews only when nothing is
// ready and every open criterion is named in dependsOn against a pending item that is still open; otherwise those
// reviews fire as usual. A run without an acceptance table cannot be compared and keeps the earlier behaviour.
// The caller passes the acceptance as counted (acceptance-audit counted): in a V4 run an executor's own PASS stays open.
function silencesIdle(wait,snapshot,openKeys){
  if(wait?.kind!=='user_approval')return false;
  if(!snapshot?.acceptance)return true;
  if((snapshot.packages?.ready||[]).length)return false;
  const named=new Map((wait.dependsOn||[]).map(item=>[item.id,item.pendingKey]));
  return (snapshot.acceptance.items||[]).filter(item=>['FAIL','PENDING','INCONCLUSIVE'].includes(item.status)).every(item=>named.has(item.id)&&openKeys.has(named.get(item.id)));
}
function remember(state,decision,binding){
  if(!decision.wait)return;
  delete state.waitReleased;
  state.checkedWait={...decision.wait,eventId:decision.eventId,executorMarker:state.lastExecutorActivityMarker,
    supervisorMarker:state.pendingSupervisorInputMarker===undefined?state.lastSupervisorInputMarker:state.pendingSupervisorInputMarker,executorAt:state.lastExecutorActivityAt};
  if(binding.supervisorLog)state.checkedWait.supervisorOffset=state.pendingSupervisorOffset??fs.statSync(binding.supervisorLog).size;
}
// A wait ends when its condition file changes, its deadline comes, Jay writes in the supervisor chat or the executor
// moves. The first three are what the supervisor was waiting for and it reviews them at once (wait_changed). The
// executor moving on its own is work: 2026-11-17 zone E reviews 112 and 114 and A WebRPA 16-18 each woke the supervisor
// the moment the executor started on the instruction it had just been given, and the only decision the format accepted
// was a made-up external wait. Such an end is recorded (state.waitReleased, wait-releases.jsonl) and not reviewed; the
// silence, overdue and idle clocks run on as they do without a wait, and results, questions and blocks still arrive
// as the executor's own events.
function release(state,wait,reasons,now){
  const review=!reasons.every(reason=>reason==='executor_activity');
  delete state.checkedWait;
  state.waitReleased={...(wait.upstreamConflict?{upstream:wait.upstreamConflict}:{}),sources:(wait.conditions||[]).map(c=>c.path),eventId:wait.eventId||null,kind:wait.kind,reasons,at:now,review};
  if(review)state.lastProgressReviewAt=0;
}
// Inspect only the declared chain. A changed heartbeat, a running test or a reminder is not a new result.
function upstream(run,ids){
  const lanes=require('./lanes.cjs'),schedule=require('./lane-schedule.cjs');
  const all=lanes.all(run),state=require('./segment-actions.cjs').view(run),rows=[];
  const queue=[...new Set(ids||[])],visited=new Set();
  for(const id of queue){
    if(visited.has(id))continue;
    visited.add(id);
    const lane=all.find(l=>l.id===id);
    if(!lane){rows.push({id,unknown:true});continue;}
    const info=schedule.facts(lane,state),p=path.join(lane.run,'daemon-state.json');
    const named=fs.existsSync(p)?JSON.parse(fs.readFileSync(p)).checkedWait?.upstream||[]:[];
    const next=[...new Set([...named,...info.waits.map(w=>w.upstream).filter(Boolean)])];
    rows.push({id,seat:schedule.seat(lane),upstream:next,...info});
    queue.push(...next);
  }
  return rows;
}
function unchanged(state,now=Date.now(),run){
  const wait=state.checkedWait;if(!wait)return false;
  const reasons=[];
  if(wait.executorMarker!==state.lastExecutorActivityMarker||wait.executorAt!==state.lastExecutorActivityAt)reasons.push('executor_activity');
  if((wait.supervisorMarker||null)!==(state.lastSupervisorInputMarker||null))reasons.push('user_input');
  if(wait.resumeAt&&now>=Date.parse(wait.resumeAt))reasons.push('resume_at');
  try{if(wait.conditions.some(item=>sha(item.path)!==item.sha256))reasons.push('condition_changed');}catch{reasons.push('condition_changed');}
  if(run&&wait.upstream&&!require('./lane-schedule.cjs').holds(run)){
    const chain=upstream(run,wait.upstream);
    const unresolved=chain.filter(i=>i.unknown||i.seat==='yielded'&&(i.returned.length||i.delivered.length)||
      ['error','needs_reconcile','stopped'].includes(i.phase)&&(i.actionable.length||i.delivered.length));
    const key=JSON.stringify(unresolved.map(i=>[i.id,i.unknown,i.returned,i.delivered,i.actionable]));
    if(unresolved.length&&state.lastUpstreamConflict!==key){
      state.lastUpstreamConflict=key;wait.upstreamConflict=unresolved;reasons.push('upstream_unclaimed');
    }else if(!unresolved.length)delete state.lastUpstreamConflict;
  }
  if(!reasons.length)return true;
  release(state,wait,reasons,now);
  return false;
}
// One line per ended wait, kept in the run so an end that woke nobody can still be audited.
function logRelease(run,state){
  const found=state.waitReleased;if(!found||found.logged)return;
  try{fs.appendFileSync(path.join(run,'wait-releases.jsonl'),JSON.stringify({...found,at:new Date(found.at).toISOString()})+'\n');}catch{}
  found.logged=true;
}
function supervisorInput(state,binding){
  const wait=state.checkedWait;if(!wait||!binding.supervisorLog)return;
  const end=fs.statSync(binding.supervisorLog).size,start=wait.supervisorOffset;
  if(end<start){release(state,wait,['supervisor_log_reset'],Date.now());return;}
  if(end===start)return;
  const fd=fs.openSync(binding.supervisorLog,'r'),buffer=Buffer.alloc(end-start);
  try{fs.readSync(fd,buffer,0,buffer.length,start);}finally{fs.closeSync(fd);}
  const complete=buffer.lastIndexOf(10);if(complete<0)return;
  wait.supervisorOffset=start+complete+1;
  const human=buffer.subarray(0,complete).toString('utf8').split('\n').some(line=>{
    try{const row=JSON.parse(line),content=row.message?.content;return row.type==='user'&&!row.isSidechain&&!row.origin&&
      (typeof content==='string'||Array.isArray(content)&&content.some(block=>block.type==='text'));}catch{return false;}
  });
  if(human)release(state,wait,['user_input'],Date.now());
}
function observeSupervisorInput(state,detail){
  const turn=detail.turns?.[0];
  const human=turn?.items?.filter(item=>item.type==='userMessage'&&!JSON.stringify(item).includes('LONG_TASK_DELIVERY:')).at(-1);
  if(!human)return;
  const marker=human.id||turn.id;
  // Jay counts as online for 10 minutes after he types in the supervisor chat (Jay 2026-10-11).
  if(marker!==state.lastSupervisorInputMarker)state.lastUserInputAt=Number(turn.startedAt)>0?Number(turn.startedAt)*1000:Date.now();
  state.lastSupervisorInputMarker=marker;
}
module.exports={upstream,validateWait,silencesIdle,remember,unchanged,logRelease,supervisorInput,observeSupervisorInput};
