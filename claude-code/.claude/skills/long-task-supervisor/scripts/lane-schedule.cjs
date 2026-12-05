'use strict';
// Seat state belongs to the task, separate from STOP (which controls the watcher) and PAUSED (a human decision).
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const lanes=require('./lanes.cjs');
const text=v=>typeof v==='string'&&!!v.trim();
const read=(p,def)=>fs.existsSync(p)?JSON.parse(fs.readFileSync(p,'utf8')):def;
const check=(ok,msg)=>{if(!ok)throw Error(msg);};
const taskFile=(run,name)=>path.join(lanes.taskRun(run),name);
const holds=run=>['STOP','PAUSED.json'].some(n=>fs.existsSync(taskFile(run,n)));
const now=()=>new Date().toISOString();
const own=(run,id)=> (require('./segments.cjs').read(run)||[]).filter(s=>(s.lane||'main')===id);
const delivery=run=>require('./lane-delivery.cjs').pending(run);
function save(file,value){const tmp=file+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n');fs.renameSync(tmp,file);}
const seat=lane=>lane.seat?.state||'active';
function freshSegments(run,table,state){
  return table.filter(s=>!s.lane&&!state.done.has(s.id)&&
    (s.actions?s.actions.some(a=>!state.achieved(s.id+'/'+a.id)&&!state.missing(s,a).length):s.dependsOn.every(id=>state.done.has(id)))).map(s=>s.id);
}
function activeWorker(binding){
  if(!binding.executorLog)return false;
  const result=require('./activity-correlation.cjs').localRuns(binding);
  return result.available?result.runs.some(a=>!a.done):result.error!=='ENOENT'||!fs.existsSync(binding.executorLog);
}
function facts(lane,state){
  const binding=read(path.join(lane.run,'binding.json'),{}),daemon=read(path.join(lane.run,'daemon-state.json'),{});
  const snap=read(path.join(lane.run,binding.dispatchAudit?.snapshot||'dispatch.json'),null);
  const p=snap?.packages||{},assigned=own(lane.run,lane.id).filter(s=>!state.done.has(s.id));
  const actionable=[...(p.ready||[]),...(p.inFlight||[]),...(p.returned||[]).filter(i=>!i.integrated)].map(i=>i.id);
  const heldWork=delivery(lane.run);actionable.push(...heldWork.actionable.map(i=>i.id||i.segment));
  const coord=require('./lane-coordination.cjs').pending(lane.run,lane.id);
  actionable.push(...coord.map(i=>i.key));
  const waits=[...(p.blocked||[]).map(i=>({segment:i.segment||(assigned.length===1?assigned[0].id:null),item:i.id,reason:i.waitFor||i.blockedReason})),
    ...heldWork.waiting.map(i=>({segment:i.segment,item:i.id||i.segment,reason:i.reason||i.state||'等待交接補證'}))];
  const actions=assigned.flatMap(s=>(s.actions||[]).filter(a=>!state.achieved(s.id+'/'+a.id)&&!state.missing(s,a).length).map(a=>s.id+'/'+a.id));
  // A recorded external wait still permits yielding. Other live tool work, undelivered results or a stale watcher do not.
  const busy=Object.values(daemon.openTools||{}).some(t=>t&&!t.poll&&!t.background)||daemon.pending||daemon.inflight||daemon.eventQueue?.length;
  const waiting=!!snap&&snap.activity==='waiting'&&!['error','stopped','accepted'].includes(daemon.phase)&&!busy&&!actionable.length&&assigned.length>0&&
    assigned.every(s=>waits.some(w=>w.segment===s.id&&text(w.reason))||
      (s.actions?.length&&s.actions.every(a=>state.achieved(s.id+'/'+a.id)||state.missing(s,a).length)));
  return {actionable,actions,waits,waiting,busy,assigned:assigned.map(s=>s.id)};
}
function txn(run,fn){
  const task=lanes.taskRun(run);
  return lanes.withTaskLock(task,'lane-schedule.lock',()=>{
    const registry=lanes.registry(task),before=JSON.stringify(registry);
    const result=fn(registry,task);
    if(JSON.stringify(registry)!==before)save(path.join(task,'lanes.json'),registry);
    return result;
  });
}
function available(run,registry){
  return Math.max(0,registry.limit-1-registry.lanes.filter(l=>seat(l)==='reserved'||seat(l)!=='yielded'&&!fs.existsSync(path.join(l.run,'STOP'))).length);
}
function reconcile(run){
  if(holds(run)||!lanes.registry(run).lanes.length)return [];
  const grants=txn(run,(reg,task)=>{
    if(holds(task))return [];
    const table=require('./segments.cjs').read(task)||[],state=require('./segment-actions.cjs').view(task,table);
    const fresh=freshSegments(task,table,state);
    const active=reg.lanes.filter(l=>{
      const stop=path.join(l.run,'STOP');
      return !fs.existsSync(stop)||l.seat?.requests?.length&&fs.readFileSync(stop,'utf8').includes('segment passed:');
    });
    const details=new Map();
    const detail=l=>{if(!details.has(l.id))details.set(l.id,facts(l,state));return details.get(l.id);};
    const runnable=l=>{
      const f=detail(l);
      return l.seat?.requests?.length||f.actionable.length||f.actions.some(id=>!l.seat?.actionsAtYield?.includes(id));
    };
    const waiting=active.filter(l=>seat(l)==='yielded'&&runnable(l)).sort((a,b)=>a.seat.at.localeCompare(b.seat.at));
    if(!available(task,reg)&&(waiting.length||fresh.length)){
      const idle=active.filter(l=>seat(l)==='active'&&detail(l).waiting&&!detail(l).actions.length&&!activeWorker(read(path.join(l.run,'binding.json'),{})));
      for(const l of idle.slice(0,waiting.length+fresh.length)){
        const f=detail(l);
        l.seat={state:'yielded',at:now(),waits:f.waits,segments:f.assigned,actionsAtYield:f.actions,requests:[]};
      }
    }
    for(const l of waiting.slice(0,available(task,reg))){
      l.seat={...l.seat,state:'reserved',receipt:crypto.randomUUID(),reservedAt:now()};
    }
    return active.filter(l=>seat(l)==='reserved').map(l=>({id:l.id,executorId:l.executorId,executorDesktopId:l.executorDesktopId||null,
      receipt:l.seat.receipt,waits:l.seat.waits,requests:l.seat.requests,run:l.run}));
  });
  for(const l of grants)if(!holds(run))lanes.reopen(l.run);
  return grants;
}
function messages(run,grants){
  const all=lanes.all(run),coord=require('./lane-coordination.cjs');
  return [...grants.map(l=>({...l,key:'seat-'+l.receipt,prompt:'已替原線 '+l.id+' 保留席位。請在原對話執行 supervise.cjs lane-seat <本線RUN> <JSON檔>，內容 '+JSON.stringify({action:'ack',receipt:l.receipt})+' 確認接手，再處理原待辦。'+JSON.stringify(l.requests)})),
    ...coord.open(run).filter(i=>i.state==='needsOwner'||i.state==='needsSupervisor'||all.some(l=>l.id===i.owner&&seat(l)==='active'&&!fs.existsSync(path.join(l.run,'STOP')))).map(i=>{
      const supervisor=['needsOwner','needsSupervisor'].includes(i.state);
      const l=supervisor?all[0]:all.find(l=>l.id===i.owner);
      const binding=read(path.join(l.run,'binding.json'),{});
      return {id:supervisor?'supervisor':l.id,run:l.run,executorId:supervisor?binding.supervisorId:l.executorId,
        executorDesktopId:supervisor?binding.supervisorDesktopId:l.executorDesktopId,key:'cross-'+i.key+'-'+i.state+'-'+(i.owner||'')+'-'+i.updates.length+'-'+i.evidence.length,
        prompt:'跨線待辦 '+i.key+'，'+(i.state==='needsOwner'?'依原契約指定唯一主責線':i.state==='needsSupervisor'?'請從目的、安全、效率及授權判讀，技術決定先問全案專家':i.state==='integrate'?'整合線用實際候選與原輸入重驗':'主責線讀整合候選與原輸入，判斷可直接修正或需研究')+'。讀 '+filePath(run)+'，條文 '+i.criterionId+'，候選 '+i.commit};
    })];
}
const filePath=run=>taskFile(run,'cross-lane-work.json');
function command(run,input){
  const b=read(path.join(run,'binding.json'),{}),caller=b.platform==='codex'?process.env.CODEX_THREAD_ID:process.env.CLAUDE_SESSION_ID;
  if(input.action==='ack'){
    return txn(run,reg=>{
      const l=reg.lanes.find(l=>l.run===run);
      check(l&&(!caller||caller===l.executorId),'只有原區段對話能確認已接手');
      check(text(input.receipt)&&l.seat?.receipt===input.receipt&&['reserved','active'].includes(seat(l)),'接手回執不符');
      if(seat(l)==='reserved')l.seat={...l.seat,state:'active',acceptedAt:now(),acceptedRequests:l.seat.requests,requests:[]};
      return l.seat;
    });
  }
  check(input.action==='status','lane-seat 支援 status 或 ack');
  return {paused:holds(run),lanes:lanes.all(run).map(l=>({id:l.id,...(l.seat||{state:'active'}),stopped:fs.existsSync(path.join(l.run,'STOP'))}))};
}
// A ruling that comes after a seat was yielded or the segment ended becomes durable work of its original conversation.
// It can wake only after a vacancy was reserved. Normal active conversations can receive the existing delivery immediately.
function rework(run,key,prompt){
  return txn(run,(reg,task)=>{
    const l=reg.lanes.find(l=>l.run===run);
    if(!l)return false;
    const stop=path.join(run,'STOP');
    const ended=fs.existsSync(stop)&&fs.readFileSync(stop,'utf8').includes('segment passed:');
    if(!ended&&seat(l)==='active'&&!holds(task))return false;
    if(!l.seat||l.seat.state==='active')l.seat={state:'yielded',at:now(),waits:[],actionsAtYield:[],requests:[]};
    if(l.seat.acceptedRequests?.some(i=>i.key===key))return true;
    if(!(l.seat.requests||=[]).some(i=>i.key===key))l.seat.requests.push({key,prompt});
    return true;
  });
}
function pausedLane(run){
  const lane=lanes.laneOf(run);
  return !!lane&&seat(lanes.registry(lane.task).lanes.find(l=>l.id===lane.id)||{})==='yielded';
}
module.exports={activeWorker,messages,own,holds,facts,available,seat,freshSegments,reconcile,command,rework,pausedLane};
