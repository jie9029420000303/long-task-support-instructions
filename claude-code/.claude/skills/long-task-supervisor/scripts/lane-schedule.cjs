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
const snapshot=(run,binding)=>read(path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json'),null);
const reservations=run=>require('./action-reservations.cjs').pending(run);
function packageReady(run,item,snap,state){
  if(!run)return true;
  const binding=read(path.join(run,'binding.json'),{}),p=snap?.packages||{};
  if(holds(run)||item.dependencies?.some(id=>!p.completed?.some(c=>c.id===id)))return false;
  const blocked=p.blocked?.some(i=>i.id===item.id);
  if(blocked&&!/^(dependency|依賴)(?:$|[：:\s])/i.test(item.kind||''))return false;
  const actions=require('./segment-actions.cjs');
  state??=actions.view(run);
  let proofs;
  try{proofs=actions.checkItem(item,state,binding);}catch{return false;}
  // Legacy text cannot establish whether a conditional stop is active. A supervisor's scoped action
  // identifies the applicable prerequisites. This suppresses the lead, never changes the package.
  if(blocked&&item.instructions?.stops?.some(i=>i.kind==='blocked')&&!proofs.some(i=>i.scoped))return false;
  return true;
}
function candidates(s,state,delegated=[]){
  return (s.actions||[]).filter(a=>!state.achieved(s.id+'/'+a.id)&&!state.missing(s,a).length&&
    !(a.kind==='sharedTest'&&a.criteria.every(c=>delegated.some(i=>i.testId&&i.criteria.includes(c)))));
}
// What the supervisor does with a segment past its prerequisites that no conversation can open yet (#052). The dispatch
// check tells it once per segment and reason (dispatch-audit segment_ready), and a scoped action makes the segment
// startable.
const REVIEW_NEXT={
  unscoped:'這段前置已完成、還沒有執行線，但沒有已核定範圍（scope）的開發或實測動作，程式不能替它開對話。請監督核對能否提早開發及授權。能提早做的話，照 action-reservations.md「先由監督核定」用 supervise.cjs segments 登記動作與 scope，有空位時會再送可開對話的 segment_ready。暫時不能做的話，在這次決策寫明原因和要等什麼。',
  acceptOnly:'這段前置已完成、還沒有執行線，已核定範圍的只有正式採認，程式不能替它開對話。請監督核對主責線與可先做的動作。還有開發或實測要先做的話，照 action-reservations.md「先由監督核定」用 supervise.cjs segments 補登這些動作的 scope。正式採認由監督依交件裁決，不派給子代理。暫時不能做的話，在這次決策寫明原因和要等什麼。'
};
function starts(run,table,state){
  const b=read(path.join(run,'binding.json'),{}),snap=snapshot(run,b),p=snap?.packages||{};
  const open=[],segments=[],review=[],blocked=[];
  const work=require('./work-package.cjs');
  const active=[...(p.inFlight||[]),...work.otherLanes(run).others,
    ...lanes.all(run).flatMap(l=>reservations(l.run).filter(r=>!r.registeredAt).map(r=>r.item))];
  for(const s of table){
    if(s.lane||state.done.has(s.id))continue;
    const missing=(s.actions?s.actions.flatMap(a=>state.missing(s,a)):state.missing(s));
    const actions=candidates(s,state).filter(a=>{
      if(!a.scope)return true;
      const {workspace,editable,exclusiveResources,inputs,uses}=a.scope;
      const conflict=work.conflictWith({workspace:{path:workspace},editable,exclusiveResources,uses,
        readable:inputs.map(i=>i.path)},active,snap?.capacity?.resources);
      if(conflict)missing.push('等待釋放 '+conflict);
      return !conflict;
    });
    if(s.actions?!actions.length:missing.length){blocked.push({segment:s.id,missing});continue;}
    const matches=i=>i.segment?i.segment===s.id:i.acceptanceIds?.some(id=>s.criteria.includes(id));
    const workItems=['ready','blocked','inFlight','returned'].flatMap(k=>(p[k]||[]).filter(matches));
    if(workItems.length){
      const eligible=actions.some(a=>a.scope&&a.kind!=='accept'&&!workItems.some(i=>i.segmentAction===a.id))||
        [...(p.ready||[]),...(p.blocked||[])].filter(matches).some(i=>
          i.independent&&i.safe&&packageReady(run,i,snap,state)&&!work.conflictWith(i,active,snap?.capacity?.resources));
      if(!eligible){
        blocked.push({segment:s.id,items:workItems.map(i=>({id:i.id,kind:i.kind,reason:i.waitFor||i.blockedReason||i.kind}))});
        continue;
      }
    }else if(b.workflowRevision===4&&!actions.some(a=>a.scope)){
      review.push({segment:s.id,reason:'尚未拆包或未核定動作範圍',next:REVIEW_NEXT.unscoped});continue;
    }
    open.push(s.id);
    if(workItems.length||b.workflowRevision!==4||actions.some(a=>a.scope&&a.kind!=='accept'))segments.push(s.id);
    else review.push({segment:s.id,reason:'待核對主責線與可先做的動作',next:REVIEW_NEXT.acceptOnly});
  }
  return {segments,open,review,blocked};
}
function freshSegments(run,table,state){return starts(run,table,state).segments;}
function activeWorker(binding){
  if(!binding.executorLog)return false;
  const result=require('./activity-correlation.cjs').localRuns(binding);
  return result.available?result.runs.some(a=>!a.done):result.error!=='ENOENT'||!fs.existsSync(binding.executorLog);
}
function facts(lane,state){
  const binding=read(path.join(lane.run,'binding.json'),{}),daemon=read(path.join(lane.run,'daemon-state.json'),{});
  const snap=snapshot(lane.run,binding);
  const p=snap?.packages||{},assigned=own(lane.run,lane.id).filter(s=>!state.done.has(s.id));
  const reserved=reservations(lane.run);
  const actionable=[...(p.ready||[]).filter(i=>packageReady(lane.run,i,snap,state)),...(p.returned||[]).filter(i=>!i.integrated)].map(i=>i.id);
  const heldWork=delivery(lane.run);actionable.push(...heldWork.actionable.map(i=>i.id||i.segment));
  const coord=require('./lane-coordination.cjs').pending(lane.run,lane.id);
  actionable.push(...coord.map(i=>i.key));
  // A live reservation prevents yielding, but a stale in-flight row alone is not a fresh completion.
  const wake=[...actionable];
  actionable.push(...reserved.map(i=>i.id),...(p.inFlight||[]).map(i=>i.id));
  const waits=[...(p.blocked||[]).map(i=>({segment:i.segment||(assigned.length===1?assigned[0].id:null),item:i.id,reason:i.waitFor||i.blockedReason||(i.kind==='external'?i.kind:null)})),
    ...heldWork.waiting.map(i=>({segment:i.segment,item:i.id||i.segment,...(i.upstream?{upstream:i.upstream}:{}),reason:i.reason||i.state||'等待交接補證'}))];
  const actions=assigned.flatMap(s=>candidates(s,state,heldWork.waiting)
    .filter(a=>!(p.blocked||[]).some(i=>i.segment===s.id&&i.segmentAction===a.id&&!packageReady(lane.run,i,snap,state)))
    .map(a=>s.id+'/'+a.id));
  // A recorded external wait still permits yielding. Other live tool work, undelivered results or a stale watcher do not.
  const busy=Object.values(daemon.openTools||{}).some(t=>t&&!t.poll&&!t.background)||daemon.pending||daemon.inflight||daemon.eventQueue?.length;
  const canYield=!!snap&&snap.activity==='waiting'&&!['error','stopped','accepted'].includes(daemon.phase)&&!busy&&!actionable.length&&assigned.length>0&&
    assigned.every(s=>waits.some(w=>w.segment===s.id&&text(w.reason))||
      (s.actions?.length&&s.actions.every(a=>state.achieved(s.id+'/'+a.id)||state.missing(s,a).length)));
  const results=heldWork.actionable.filter(i=>i.resultId);
  const returned=(p.returned||[]).filter(i=>!i.integrated).map(i=>i.id);
  const delivered=results.map(i=>i.resultId);
  const waitsToCheck=[daemon.progressWait];
  const receipts={...daemon.executionWakeReceipts,...read(path.join(lane.run,'execution-wake-receipts.json'),{})};
  const dir=path.join(lane.run,'execution-waits');
  if(seat(lane)==='yielded'&&fs.existsSync(dir)){
    const execution=require('./execution-watch.cjs');
    for(const file of fs.readdirSync(dir).filter(n=>/^[a-f0-9-]{36}\.json$/.test(n))){
      const id=file.slice(0,-5),paths=execution.paths(lane.run,id);
      if(fs.existsSync(paths.receipt))continue;
      const status=read(paths.state,{});
      if(status.fallbackAt||status.socketWrittenAt)continue;
      waitsToCheck.push({event:execution.request(lane.run,id,binding)});
    }
  }
  if((p.inFlight?.length||waitsToCheck.some(Boolean))&&((binding.platform==='codex'&&binding.createdAt)||binding.executorLog)){
    const runs=require('./pace.cjs').agentRuns(binding);
    for(const wait of waitsToCheck){
      const info=require('./execution-wake.cjs').inspect(binding,wait,snap,runs,receipts);
      for(const i of info.ready)if(!delivered.includes(i.key)){returned.push(i.packageId||i.id);delivered.push(i.key);}
    }
  }
  return {actionable,wake,actions,waits,waiting:canYield&&!delivered.length,busy,assigned:assigned.map(s=>s.id),results,returned,delivered,
    lastReadAt:daemon.lastReadAt||null,phase:daemon.phase||null,inFlight:(p.inFlight||[]).map(i=>i.id)};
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
  const grants=lanes.withTaskLock(lanes.taskRun(run),'workspaces.lock',()=>txn(run,(reg,task)=>{
    if(holds(task))return [];
    const table=require('./segments.cjs').read(task)||[],state=require('./segment-actions.cjs').view(task,table);
    const fresh=freshSegments(task,table,state);
    const active=reg.lanes.filter(l=>{
      const stop=path.join(l.run,'STOP');
      if(!fs.existsSync(stop))return true;
      if(!fs.readFileSync(stop,'utf8').includes('segment passed:'))return false;
      const due=require('./lane-coordination.cjs').pending(task,l.id).length||delivery(l.run).actionable.length;
      if(due&&seat(l)==='active')l.seat={state:'yielded',at:now(),waits:[],actionsAtYield:[],requests:[]};
      return due||l.seat?.requests?.length;
    });
    const details=new Map();
    const detail=l=>{if(!details.has(l.id))details.set(l.id,facts(l,state));return details.get(l.id);};
    const runnable=l=>{
      const f=detail(l);
      return l.seat?.requests?.length||f.wake.length||f.delivered.length||f.actions.some(id=>!l.seat?.actionsAtYield?.includes(id));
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
      const {results,returned,delivered,actionable}=detail(l);
      l.seat={...l.seat,state:'reserved',receipt:crypto.randomUUID(),reservedAt:now(),pending:{results,returned,delivered,actionable}};
    }
    return active.filter(l=>seat(l)==='reserved').map(l=>({id:l.id,executorId:l.executorId,executorDesktopId:l.executorDesktopId||null,
      receipt:l.seat.receipt,waits:l.seat.waits,requests:l.seat.requests,pending:l.seat.pending,run:l.run}));
  }));
  for(const l of grants)if(!holds(run))lanes.reopen(l.run);
  return grants;
}
function messages(run,grants){
  const all=lanes.all(run),coord=require('./lane-coordination.cjs');
  if(holds(run))return [];
  const binding=read(path.join(lanes.taskRun(run),'binding.json'),{}),alerts=[];
  for(const l of all.slice(1)){
    if(seat(l)==='active'||!l.seat)continue;
    const needsSeat=seat(l)==='yielded',daemon=read(path.join(l.run,'daemon-state.json'),{});
    if(!needsSeat&&!['stopped','error','needs_reconcile'].includes(daemon.phase))continue;
    const f=facts(l,require('./segment-actions.cjs').view(run));
    const waiting=[...new Set([...f.returned,...f.delivered,...f.wake,...f.actions,...(l.seat.requests||[]).map(i=>i.key)])].sort();
    if(!waiting.length&&needsSeat)continue;
    const reason=needsSeat?'仍未取得席位':'已預留席位但原監看無法接手';
    const key=crypto.createHash('sha256').update(JSON.stringify([l.id,l.seat.at,reason,waiting])).digest('hex');
    alerts.push({id:'supervisor',run:lanes.taskRun(run),executorId:binding.supervisorId,executorDesktopId:binding.supervisorDesktopId,
      key:'seat-conflict-'+key,prompt:l.id+reason+(waiting.length?'，待接手 '+waiting.join('、'):'')+'。核對原對話、交件與席位後調度，不重派。'});
  }
  const stillReserved=grants.filter(g=>all.some(l=>l.id===g.id&&seat(l)==='reserved'&&l.seat.receipt===g.receipt));
  return [...stillReserved.map(l=>({...l,key:'seat-'+l.receipt,prompt:'已替原線 '+l.id+' 保留席位。請在原對話執行 supervise.cjs lane-seat <本線RUN> <JSON檔>，內容 '+JSON.stringify({action:'ack',receipt:l.receipt})+' 確認接手，再處理原待辦。'+JSON.stringify({requests:l.requests,pending:l.pending})})),
    ...alerts,
    ...all.slice(1).filter(l=>binding.workflowRevision===4&&seat(l)==='active'&&!fs.existsSync(path.join(l.run,'STOP')))
      .flatMap(l=>delivery(l.run).actionable.filter(i=>i.resultId).map(i=>({...l,key:'lane-result-'+i.id+'-'+i.resultId,
        prompt:'LONG_TASK_LANE_RESULT：區段提交 '+i.commit+'，條文 '+i.criteria.join('、')+'。讀回 lane-delivery.cjs status 原件並在原線 ack（id '+i.id+'、resultId '+i.resultId+'、usable、applicability）。不得將接手當成通過。'}))),
    ...coord.open(run).filter(i=>!['received','taken'].includes(i.state)).filter(i=>coord.forSupervisor(i)||all.some(l=>l.id===i.owner&&seat(l)==='active'&&!fs.existsSync(path.join(l.run,'STOP')))).map(i=>{
      const supervisor=coord.forSupervisor(i);
      const l=supervisor?all[0]:all.find(l=>l.id===i.owner);
      const binding=read(path.join(l.run,'binding.json'),{});
      return {id:supervisor?'supervisor':l.id,run:l.run,executorId:supervisor?binding.supervisorId:l.executorId,
        executorDesktopId:supervisor?binding.supervisorDesktopId:l.executorDesktopId,key:'cross-'+i.key+'-'+i.state+'-'+(i.owner||'')+'-'+i.updates.length+'-'+i.evidence.length,
        // A lane's ruling on a shared review carries the supervisor's instruction and the exact receipt step (R5L-1).
        prompt:i.disposition?coord.notice(i,run):'跨線待辦 '+i.key+'，'+(i.handoff?(i.obsolete?'交件原件或條文已變，請監督核對':supervisor?'需由監督核對並轉交指定收件線（relay）':'讀取交件，於收件線依序登記 receive、take、complete 及原件'):i.state==='needsOwner'?'依原契約指定唯一主責線':i.state==='needsSupervisor'?'請從目的、安全、效率及授權判讀，技術決定先問全案專家':i.state==='integrate'?'整合線用實際候選與原輸入重驗':'主責線讀整合候選與原輸入，判斷可直接修正或需研究')+'。讀 '+filePath(run)+'，條文 '+i.criterionId+'，候選 '+i.commit};
    })];
}
const filePath=run=>taskFile(run,'cross-lane-work.json');
function command(run,input){
  const b=read(path.join(run,'binding.json'),{}),caller=b.platform==='codex'?process.env.CODEX_THREAD_ID:process.env.CLAUDE_SESSION_ID;
  if(input.action==='ack'){
    return txn(run,reg=>{
      const l=reg.lanes.find(l=>l.run===run);
      check(!holds(run),'任務已暫停或停止，恢復後才能確認接手');
      check(l&&(caller===l.executorId||!caller&&b.workflowRevision!==4),'只有原區段對話能確認已接手');
      check(text(input.receipt)&&l.seat?.receipt===input.receipt&&['reserved','active'].includes(seat(l)),'接手回執不符');
      if(seat(l)==='reserved')l.seat={...l.seat,state:'active',acceptedAt:now(),acceptedRequests:l.seat.requests,requests:[]};
      return l.seat;
    });
  }
  check(input.action==='status','lane-seat 支援 status 或 ack');
  const lines=lanes.all(run);
  return {paused:holds(run),work:require('./checked-wait.cjs').upstream(run,lines.map(l=>l.id)),starts:lanes.readySegments(run),lanes:lanes.all(run).map(l=>({id:l.id,...(l.seat||{state:'active'}),stopped:fs.existsSync(path.join(l.run,'STOP'))}))};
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
  return !!lane&&seat(lanes.registry(lane.task).lanes.find(l=>l.id===lane.id)||{})!=='active';
}
module.exports={packageReady,starts,activeWorker,messages,own,holds,facts,available,seat,freshSegments,reconcile,command,rework,pausedLane};
