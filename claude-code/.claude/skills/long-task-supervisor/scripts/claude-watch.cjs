#!/usr/bin/env node
// Watch one desktop executor until its next completed turn; App background Bash wakes the supervisor. claude-hold.cjs
// keeps the supervisor chat loaded at the moment this exits.
const fs=require('node:fs');
const checkedWait=require('./checked-wait.cjs');
const path=require('node:path');
const {hash,read,need,validateContract,PROGRESS_REVIEW_MS,REVIEW_INTERVAL_MS,REPEAT_FAILURES,BLOCKED_MS,IDLE_WORK_MS,
  NO_EVENT_REVIEW_MS,UNPLANNED_MS,PLATFORM_ERROR_MS,OVERDUE_TIERS,OVERDUE_NEAR,overdueTier,awakeSince,inputSource,deliveredText,subagentActivityAt,executorBusy}=require('./guard.cjs');
const {holdAlive}=require('./claude-hold.cjs');
const signals=require('./signals.cjs');
const login=require('./login-check.cjs');
const dashboard=require('./dashboard.cjs');
const {execFileSync}=require('node:child_process');
const pace=require('./pace.cjs');
const executionWake=require('./execution-wake.cjs');
const executionWatch=require('./execution-watch.cjs');
const questions=require('./pending-decisions.cjs');
const stall=require('./stall.cjs');
const segmentTests=require('./segment-tests.cjs');
const dispatchRoute=require('./dispatch-route.cjs');
const stateArchive=require('./state-archive.cjs');
const activityCorrelation=require('./activity-correlation.cjs');
const clockSafety=require('./clock-safety.cjs');
const parallelTestReview=require('./parallel-test-review.cjs');
const {inspect:inspectDispatch,eventFor:dispatchEvent,markAnnounced,hold:holdDispatch,docBudgetStage,trackDocTime,freeCapacity}=require('./dispatch-audit.cjs');
const deferredDispatch=require('./deferred-dispatch.cjs');
const {digest,promoteNext,ownerAlive}=require('./handoff-lib.cjs');
const run=path.resolve(process.argv[2]||'');
const binding=read(path.join(run,'binding.json'));
const statePath=path.join(run,'daemon-state.json');
const lockPath=path.join(run,'watcher.lock');
const readyPath=path.join(run,'native-ready.json');
const contractPath=path.join(run,'contract.json');
let state=read(statePath),ownsLock=false;
const watchStartedAt=Date.now();
const now=()=>new Date().toISOString();
const settleMs=Number(process.env.CLAUDE_WATCH_SETTLE_MS||15000);
function save(file,value){fs.writeFileSync(file+'.tmp',JSON.stringify(value,null,2)+'\n');fs.renameSync(file+'.tmp',file);}
function checkpoint(){require('./watch-flow.cjs').bundle(state);state.updatedAt=now();save(statePath,state);require('./telemetry-hook.cjs').checkpoint(run,binding,state);}
function stopped(){return fs.existsSync(path.join(run,'STOP'));}
// The background notification carries a locator, not the event body: the supervisor reads it with one context call.
function wake(event){
  require('./watch-flow.cjs').bundle(state);
  const {text,pace:_pace,...rest}=event;
  console.log('LONG_TASK_WAKE '+JSON.stringify({...rest,...require('./watch-flow.cjs').guide(run,event,'claude-code'),...require('./watch-flow.cjs').context(state),...(typeof text==='string'?{textChars:text.length}:{}),
    context:[process.execPath,path.join(__dirname,'supervise.cjs'),'context',run,event.id].map(value=>"'"+String(value).replaceAll("'","'\\''")+"'").join(' ')}));
}
// Waiting on the supervisor's own ruling is a question for the supervisor, whatever kind the executor marked it
// (2026-10-12 GDB: a ruling request sent as progress + waitMinutes 60).
function asksSupervisor(text){
  return /(?:等待?|待|需要?|請).{0,10}監督.{0,20}(?:裁決|裁定|決定|決策|核准|判定|回覆|指示)|(?:waiting for|awaiting|needs?|requires?).{0,30}supervisor/i.test(text||'');
}
// Executor handoffs wait in the run's queue in the order sent; the oldest becomes pending on this watcher's state, so
// what the last tick measured (a sleep, Jay's latest input) is saved with it.
function handoffRequest(){return Boolean(promoteNext(run,state));}
function logMentions(file,text){
  const needle=Buffer.from(text),chunk=Buffer.alloc(1<<20),fd=fs.openSync(file,'r');
  let carry=Buffer.alloc(0),position=0;
  try{for(;;){const count=fs.readSync(fd,chunk,0,chunk.length,position);if(!count)return false;
    const joined=Buffer.concat([carry,chunk.subarray(0,count)]);if(joined.indexOf(needle)!==-1)return true;
    carry=joined.subarray(Math.max(0,joined.length-needle.length));position+=count;}}
  finally{fs.closeSync(fd);}
}
function readNew(){
  const file=binding.executorLog;
  const end=fs.statSync(file).size;
  need(end>=state.executorOffset,'Executor transcript was truncated');
  if(end===state.executorOffset)return [];
  const fd=fs.openSync(file,'r'),chunk=Buffer.alloc(65536),rows=[];
  let position=state.executorOffset,carry=Buffer.alloc(0);
  try{
    while(position<end){
      const count=fs.readSync(fd,chunk,0,Math.min(chunk.length,end-position),position);
      if(!count)break;
      position+=count;
      const joined=Buffer.concat([carry,chunk.subarray(0,count)]);
      let start=0,newline;
      while((newline=joined.indexOf(10,start))!==-1){
        const lineEnd=position-joined.length+newline+1;
        const lineStart=position-joined.length+start;
        try{rows.push({row:JSON.parse(joined.subarray(start,newline).toString('utf8')),start:lineStart,end:lineEnd});}
        catch{rows.push({row:null,start:lineStart,end:lineEnd});}
        start=newline+1;
      }
      carry=joined.subarray(start);
    }
  }finally{fs.closeSync(fd);}
  state.reads++;
  return rows;
}
// Every check that turns an event into protocol_error records which field broke which rule and what was written
// (v1.29.0), so the supervisor sees the reason without rereading the executor's whole reply.
function protocolError(field,rule,value){
  const written=value===undefined?'（沒寫）':String(JSON.stringify(value)).slice(0,200);
  return {kind:'protocol_error',protocolReason:field+'：規定'+rule+'，這次寫 '+written};
}
function eventOf(text,id){
  const line=text.split('\n').map(value=>value.trim()).filter(value=>value.startsWith('LONG_TASK_EVENT ')).pop();
  let value={kind:'unmarked_final'};
  if(line){try{value=JSON.parse(line.slice('LONG_TASK_EVENT '.length));}catch{value=protocolError('LONG_TASK_EVENT','是同一行可解析的 JSON',line.slice('LONG_TASK_EVENT '.length));}}
  const kinds=['progress','question','blocked','waiting','submission','lane_ready'];
  if(line&&value?.kind!=='protocol_error'&&!kinds.includes(value?.kind))value=protocolError('kind','是 '+kinds.join('、')+' 其中之一',value?.kind);
  // A lane hands a finished segment to the integrating lane by its branch and commit (Jay 2026-12-02 2B).
  if(value.kind==='lane_ready'&&!['segment','branch','commit'].every(key=>typeof value[key]==='string'&&value[key].trim()))value=protocolError('segment、branch、commit','三項都要有內容',{segment:value.segment,branch:value.branch,commit:value.commit});
  if(['progress','waiting'].includes(value.kind)&&!(typeof value.nextAction==='string'&&value.nextAction.trim()))value=protocolError('nextAction','寫明下一步',value.nextAction);
  if(value.kind==='submission'&&!/^sha256:[a-f0-9]{64}$/.test(value.revision||''))value=protocolError('revision','是 sha256: 加 64 位小寫十六進位',value.revision);
  if(value.kind==='submission'&&typeof value.manifest!=='string')value=protocolError('manifest','是清單檔路徑',value.manifest);
  if(value.id!==undefined){
    // An explicit ID names a handoff: persisted, this final mirrors it; still queued, it arrives in its turn. Anything
    // else reaches the supervisor as a protocol error instead of stopping the watcher (2026-10-13 15:56Z IA).
    const known=typeof value.id==='string'&&/^[a-f0-9-]{36}$/.test(value.id);
    if(!known||!state.handoffEvents?.[value.id])
      value=known&&fs.existsSync(path.join(run,'handoff-request-'+value.id+'.json'))?{...value,kind:'queued_mirror'}:protocolError('id','是已交接事件的 UUID',value.id);
  }
  return {id:value.id||id,kind:value.kind,revision:value.revision||null,manifest:value.manifest||null,
    ...(value.protocolReason?{protocolReason:value.protocolReason}:{}),
    ...(value.kind==='submission'&&typeof value.segment==='string'?{segment:value.segment,criteria:Array.isArray(value.criteria)?value.criteria:[]}:{}),
    ...(value.kind==='lane_ready'?{segment:value.segment.trim(),branch:value.branch.trim(),commit:value.commit.trim(),...(value.deliveryId?{deliveryId:value.deliveryId}:{}),...(value.resultId?{resultId:value.resultId}:{})}:{}),
    nextAction:value.nextAction||null,waitMinutes:Number.isFinite(value.waitMinutes)?value.waitMinutes:null,
    ...(Array.isArray(value.waitFor)?{waitFor:value.waitFor}:{}),
    ...(uuidExecutionWatch(value.executionWatch)?{executionWatch:value.executionWatch}:{}),
    text,at:now()};
}
function uuidExecutionWatch(id){return typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id);}
function executionDelivery(event){
  if(!event.executionWatch)return null;
  try{
    const item=executionWatch.request(run,event.executionWatch,binding),p=executionWatch.paths(run,item.id);
    need(item.nextAction===event.nextAction,'Execution continuation does not match the declared next action');
    const status=fs.existsSync(p.state)?read(p.state):{},receipt=fs.existsSync(p.receipt)?read(p.receipt):null;
    const received=Boolean(receipt&&receipt.executorId===binding.executorId&&receipt.requestSha256===item.sha256);
    const lock=path.join(run,'execution-watcher.lock'),worker=fs.existsSync(lock)?read(lock):null;
    const alive=Boolean(worker&&worker.executorId===binding.executorId&&ownerAlive(worker.pid));
    // An inbox write is not a read receipt. Use the existing idle-work interval for a missing consumer.
    const unreceived=status.readyAt&&!received&&Date.now()-Date.parse(status.readyAt)>=IDLE_WORK_MS;
    return {registered:true,received,alive,recovery:Boolean(unreceived||!alive&&!status.readyAt)};
  }catch{return {registered:false,recovery:true};}
}
function waitingHasBlocker(text){
  // These phrases identify the observed permission block and explicit user-decision requests.
  // Keep the entire reply in the event so the supervisor decides, not this keyword check.
  const body=text.split('\n').filter(line=>!line.trim().startsWith('LONG_TASK_EVENT ')).join('\n');
  return /(?:權限.{0,16}(?:審查|拒絕|阻擋)|(?:審查|核准).{0,16}(?:拒絕|阻擋)|(?:merge|push|合併|發版).{0,40}(?:被擋|遭擋|阻塞|拒絕)|(?:需要|等待|等).{0,20}(?:Jay|使用者).{0,20}(?:決定|核准|授權)|(?:待決|需要授權|授權或處置))/i.test(body);
}
// Count failing commands the executor repeats; three identical failures mean it is retrying instead of changing approach.
// A success of the same command clears its count: only uninterrupted failures are a repeat.
function trackTools(row,offset,agentObservations){
  if(row.isSidechain)return;
  parallelTestReview.notification(state,row,agentObservations);
  if(!Array.isArray(row.message?.content))return;
  parallelTestReview.observeAgentStatus(state,row,agentObservations);
  for(const block of row.message.content){
    if(row.type==='assistant')parallelTestReview.observe(state,block,{file:binding.executorLog,offset,at:row.timestamp||now()});
    else if(row.type==='user')parallelTestReview.result(state,block,row);
    if(row.type==='assistant'&&block?.type==='tool_use'){
      const items=state.callItems||={};items[block.id]='sha256:'+clockSafety.digest(signals.workItem(block));
      const keys=Object.keys(items);if(keys.length>50)for(const key of keys.slice(0,keys.length-50))delete items[key];
    }
    if(row.type==='assistant'&&block?.type==='tool_use'&&typeof block.input?.command==='string')(state.openTools||={})[block.id]={commandHash:clockSafety.commandKey(block.input.command),source:{path:binding.executorLog,offset,callId:block.id},at:row.timestamp||now(),background:Boolean(block.input.run_in_background),poll:signals.pollOnly(block)};
    // The mainline's deploys, by the commands registered in deploy.json, each command the shell runs judged on its own
    // (segment-tests.cjs deployHit; deployNotice; the dashboard counts them per segment).
    if(row.type==='assistant'&&block?.type==='tool_use'&&block.name==='Bash'&&typeof block.input?.command==='string'&&state.deployCommands?.length){
      const hit=segmentTests.deployHit([block.input.command],state.deployCommands,activityCorrelation.shellCommands);
      if(hit){const list=state.deploys||=[];list.push({at:row.timestamp||now(),callId:block.id,turnId:state.selfWork?.turn||null,command:hit});if(list.length>300)list.splice(0,list.length-300);}
    }
    if(row.type==='user'&&block?.type==='tool_result'){const deploy=state.deploys?.find(item=>item.callId===block.tool_use_id&&!item.finishedAt);if(deploy)deploy.finishedAt=row.timestamp||now();}
    if(row.type==='user'&&block?.type==='tool_result'){
      // The auto-mode classifier's refusal: forwarded authorization does not satisfy it; only Jay switching the chat does.
      const reason=signals.refusalOf(block);
      if(reason&&!(state.reviewRejections||[]).some(item=>item.callId===block.tool_use_id)){
        (state.reviewRejections||=[]).push({callId:block.tool_use_id,at:row.timestamp||now(),item:'工具操作',itemKey:state.callItems?.[block.tool_use_id]||'sha256:'+clockSafety.digest(block.tool_use_id),reasonSha256:clockSafety.digest(reason),source:{path:binding.executorLog,offset,callId:block.tool_use_id,outputSha256:clockSafety.digest(typeof block.content==='string'?block.content:JSON.stringify(block.content||''))}});
        if(state.reviewRejections.length>10)state.reviewRejections.splice(0,state.reviewRejections.length-10);
        state.rejectionCount=(state.rejectionCount||0)+1;
      }
    }
    if(row.type==='user'&&block?.type==='tool_result'&&state.openTools?.[block.tool_use_id]!==undefined){
      const open=state.openTools[block.tool_use_id],key=open.commandHash;delete state.openTools[block.tool_use_id];
      if(!key)continue;
      if(block.is_error||/Exit code [1-9]/.test(JSON.stringify(block.content||'').slice(0,80))){const item=((state.failedCommands||={})[key]||={count:0});item.count++;item.lastAt=row.timestamp||now();item.source={path:binding.executorLog,offset,callId:block.tool_use_id};}
      else delete state.failedCommands?.[key];
    }
  }
}
// What each executor row says beyond its text: who sent a user turn and under which permission mode, the model and
// effort an assistant turn ran on, real work versus polling one background job, and a turn the platform ended.
function trackExecutor(row,offset){
  const source=inputSource(row),at=Date.parse(row.timestamp)||Date.now();
  if(source&&row.permissionMode)state.executorSettings={...state.executorSettings,permissionMode:row.permissionMode,at:row.timestamp||now()};
  if(source==='scheduled')noteAutomation('executor',row,at);
  const error=signals.platformErrorOf(row);
  if(error&&!row.isSidechain)notePlatformError({who:'executor',...error,source:{path:binding.executorLog,offset,...(row.uuid?{messageId:row.uuid}:{})}});
  if(row.type!=='assistant'||row.isSidechain||!row.message||row.isApiErrorMessage)return;
  if(row.message.model&&row.message.model!=='<synthetic>')state.executorSettings={...state.executorSettings,model:row.message.model,effort:row.effort||state.executorSettings?.effort||null};
  const content=Array.isArray(row.message.content)?row.message.content:[];
  if(content.some(block=>['text','thinking'].includes(block?.type)||block?.type==='tool_use'&&!signals.pollOnly(block)))state.lastExecutorWorkAt=Math.max(state.lastExecutorWorkAt||0,Math.min(at,Date.now()));
}
function noteAutomation(chat,row,at){
  const list=state.automations||=[],key=chat+':'+(row.uuid||at);
  if(list.some(item=>item.key===key))return;
  list.push({key,chat,at:new Date(at).toISOString(),text:deliveredText({...row,turnOrigin:null})?.slice(0,200)||null});
  if(list.length>20)list.splice(0,list.length-20);
}
// A turn the platform ended (Jay 2026-10-14). A rate limit that names its reset is a known wait: one at a time, a later
// refusal with a later reset replaces it, and the reset wakes the supervisor once. Any other error is kept until the
// executor resumes; 2 minutes without that wakes the supervisor once with the error text.
// Resumed means the executor's own rows show work after the error (row time, not the time this watcher read them).
// That also ends a known wait: on 2026-10-03 the executor worked again 4 to 23 minutes after each weekly notice that
// named a reset two days away. An unpause restarts the work clock, so it re-arms what is still open (rearmedAt).
const resumedSince=since=>(state.lastExecutorWorkAt||0)>since;
const handledUpTo=since=>{state.platformErrorHandledSince=Math.max(state.platformErrorHandledSince||0,since);};
function settlePlatformErrors(){
  for(const key of ['rateLimit','platformError']){
    const item=state[key];
    if(item&&resumedSince(Math.max(item.since,item.rearmedAt||0))){handledUpTo(item.since);state[key]=null;}
  }
}
function notePlatformError(error){
  // rateLimitHandledSince is the cursor's name in runs started before v0.25.1.
  if(error.since<=Math.max(state.platformErrorHandledSince||0,state.rateLimitHandledSince||0)||error.since<(Date.parse(binding.createdAt)||0))return;
  settlePlatformErrors();
  if(resumedSince(error.since)){handledUpTo(error.since);return;}
  if(!error.until){state.platformError=error;return;}
  const known=state.rateLimit;
  if(!known||error.until>known.until)state.rateLimit={...error,since:Math.min(error.since,known?.since||error.since),...(known?.rearmedAt?{rearmedAt:known.rearmedAt}:{})};
}
// Jay's latest words in the supervisor chat (online for 10 minutes after typing) and automations aimed at it.
function scanSupervisor(){
  if(!binding.supervisorLog)return;
  let end;try{end=fs.statSync(binding.supervisorLog).size;}catch{return;}
  let start=state.supervisorScanOffset;
  if(start===undefined||start>end)start=Math.max(0,end-262144);
  if(end===start){state.supervisorScanOffset=end;return;}
  const fd=fs.openSync(binding.supervisorLog,'r'),buffer=Buffer.alloc(end-start);
  try{fs.readSync(fd,buffer,0,buffer.length,start);}finally{fs.closeSync(fd);}
  const complete=buffer.lastIndexOf(10);if(complete<0)return;
  state.supervisorScanOffset=start+complete+1;
  for(const line of buffer.subarray(0,complete).toString('utf8').split('\n')){
    let row;try{row=JSON.parse(line);}catch{continue;}
    const source=inputSource(row),at=Date.parse(row.timestamp)||Date.now();
    if(row.type==='assistant'&&!row.isSidechain&&!row.isApiErrorMessage&&row.message?.model&&row.message.model!=='<synthetic>')
      state.supervisorModel=row.message.model;
    if(source==='human')state.lastUserInputAt=Math.max(state.lastUserInputAt||0,Math.min(at,Date.now()));
    if(source==='scheduled')noteAutomation('supervisor',row,at);
  }
}
function snapshotNow(){try{return read(path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json'));}catch{return null;}}
function paceNow(snapshot=snapshotNow()){return pace.inFlight(binding,snapshot,Date.now(),state.sleeps,state.lastExecutorWorkAt);}
// A foreground command that has no result after 5 minutes and no process running it never started: on the GDB
// run it sat behind a permission prompt for 93 minutes. Only the user can clear that, so it is told at once.
function blockedTools(){
  const old=Object.entries(state.openTools||{}).filter(([,item])=>typeof item==='object'&&!item.background&&Date.now()-Date.parse(item.at)>=BLOCKED_MS);
  if(!old.length)return [];
  let processes='';try{processes=execFileSync('ps',['-axo','command'],{encoding:'utf8',maxBuffer:32*1024*1024});}catch{return [];}
  return old.filter(([,item])=>{
    const command=clockSafety.commandAt(item.source,binding);if(!command)return false;
    const piece=command.split(/[^\x20-\x7e]|['"\\]/).map(value=>value.trim()).sort((a,b)=>b.length-a.length)[0]||'';
    return piece.length>=12&&!processes.includes(piece);
  }).map(([id,item])=>({id,summary:'指令操作尚未開始',source:item.source,since:item.at}));
}
// The machine's monotonic clock stops while it sleeps; the wall clock does not. A gap between them is sleep.
let lastTick=null;
function noteSleep(from,to){
  if(to-from<60000)return;
  const sleeps=state.sleeps||=[];
  if(sleeps.some(item=>Date.parse(item.from)<=from+1000&&Date.parse(item.to)>=to-1000))return;
  sleeps.push({from:new Date(from).toISOString(),to:new Date(to).toISOString()});
  if(sleeps.length>50)sleeps.splice(0,sleeps.length-50);
}
function tickSleep(){
  const wall=Date.now(),mono=Number(process.hrtime.bigint()/1000000n);
  if(lastTick){const gap=(wall-lastTick.wall)-(mono-lastTick.mono);if(gap>=60000)noteSleep(wall-gap,wall);}
  lastTick={wall,mono};
}
// The kernel remembers the last sleep, which covers a sleep while no watcher was running. Only the part after the
// run was bound is this run's downtime: last night's closed lid must not wake the supervisor of a fresh run.
function kernelSleep(){
  try{
    const [slept,woke]=[...execFileSync('sysctl',['-n','kern.sleeptime','kern.waketime'],{encoding:'utf8'}).matchAll(/\bsec = (\d+)/g)].map(match=>Number(match[1])*1000);
    const bound=Date.parse(binding.createdAt)||0;
    if(slept&&woke&&woke>slept&&woke>bound)noteSleep(Math.max(slept,bound),woke);
  }catch{}
}
// The supervisor's own clock, in tiers (Jay 2026-10-07): code first confirms the work is moving and within its
// AI-speed baselines; only a problem wakes the model to analyse and push. Every 30 minutes the check is
// recorded in clock.jsonl even when nothing is wrong, so the clock can be audited without a model turn.
let lastClockAt=0;
const paused=()=>fs.existsSync(path.join(run,'PAUSED.json'));
// A known external wait: the shared subscription limit stops the executor and the supervisor alike until its reset.
const rateLimited=()=>Boolean(state.rateLimit&&Date.now()<state.rateLimit.until);
function supervisorClock(){
  if(Date.now()-lastClockAt<60000)return null;
  lastClockAt=Date.now();
  const snapshot=snapshotNow(),paced=paceNow(snapshot),announced=state.clockAnnounced||={};
  if(paced.processActivityAt)state.lastProcessActivityAt=Math.max(state.lastProcessActivityAt||0,paced.processActivityAt);
  for(const item of paced.rateLimits||[])notePlatformError({who:'subagent '+item.id,...item.rateLimit});
  settlePlatformErrors();
  const once=key=>announced[key]?false:(announced[key]=now(),true);
  const awake=from=>awakeSince(state.sleeps,from);
  // A checked wait on Jay's approval already says what is missing, and a rate limit is a known wait: asking again only spends turns.
  const waitingUser=state.checkedWait?.kind==='user_approval',limited=rateLimited();
  // The idle and hourly reviews stay quiet only while that wait names why every open criterion depends on a pending
  // item (Jay 2026-11-13: work unrelated to his answer goes on); see checked-wait.cjs silencesIdle. A criterion counts
  // as on the dashboard (acceptance-audit counted): in a V4 run an executor's own PASS is still open.
  const idleSilenced=waitingUser&&checkedWait.silencesIdle(state.checkedWait,require('./acceptance-audit.cjs').counted(run,binding,snapshot),
    new Set(questions.view(run,state).open.map(item=>item.key)));
  // Rule A (Jay 2026-10-13): each baseline wakes the supervisor once at 1.5x and once more at 3x, whether or not the
  // package still produces, to judge whether it runs, is stuck, can go faster or grew in scope (GDB and IA: 12
  // packages past 1.5x, 3 analysed). A rate-limited supervisor cannot act, so the tier waits for the reset.
  // A tier wakes again only for a baseline that ends later than every one it woke on (startedAt + tier x the executor's
  // minutes): a re-estimate for grown scope or a new phase (GDB C13-RELOGIN-EXEC ran a second phase on the first
  // phase's 17.5 minutes). A smaller or merely recomputed baseline does not (2026-10-15 IA: WP-FIX2A-PROD woke at 3x on
  // 26 minutes, was rewritten to 19.5 and woke at 3x again 4 minutes later). Keys keep their v0.26 form, so the wakes
  // a live run already had still count after the upgrade.
  const tierEnd=(startedAt,minutes,tier)=>Date.parse(startedAt)+tier*(Number(minutes)||0)*60000;
  const tierDue=(item,tier)=>{
    const prefix='overdue:'+item.id+'@',end=tierEnd(item.startedAt,item.executorBaselineMinutes,tier);
    return !Object.keys(announced).some(key=>{const match=key.startsWith(prefix)&&/^([^@/]*)\/([^/x]*)x([\d.]+)$/.exec(key.slice(prefix.length));
      return Boolean(match)&&Number(match[3])===tier&&tierEnd(match[1],match[2],tier)>=end;});
  };
  const tierOnce=(item,tier)=>tierDue(item,tier)&&once('overdue:'+item.id+'@'+item.startedAt+'/'+item.executorBaselineMinutes+'x'+tier);
  const overdue=limited?[]:paced.packages.filter(item=>{const tier=overdueTier(item);return Boolean(tier)&&tierOnce(item,tier);});
  // One analysis for the batch (Jay 2026-10-15, D3): an overdue wake also brings the other in-flight packages already at
  // 1.2x and records their 1.5x tier as announced; their 3x still wakes on its own.
  const nearOverdue=overdue.length?paced.packages.filter(item=>!overdue.includes(item)&&item.ratio>=OVERDUE_NEAR&&item.ratio<OVERDUE_TIERS[0]&&tierOnce(item,OVERDUE_TIERS[0])):[];
  const baselineMissing=paced.packages.filter(item=>item.baselineMissing&&once('baseline:'+item.id));
  const quietProcess=item=>item.process&&item.alive!==true&&item.lastActivityAt&&Date.now()-Date.parse(item.lastActivityAt)>=PROGRESS_REVIEW_MS;
  const processStalled=paced.packages.filter(item=>quietProcess(item)&&once('process:'+item.id+'@'+item.lastActivityAt));
  const blocked=blockedTools().filter(item=>once('blocked:'+item.id));
  // Once per resource and set of packages that could start on it now: a package starting or ending elsewhere no longer
  // re-wakes (2026-10-14/15 IA: the old key held the used count, 19 wakes and 15 observed).
  const resources=pace.resourceNotices(snapshot,announced,once);
  let rateReset=null;
  // Every refusal row of a limit that reset is old news, so the cursor moves to the reset itself: a subagent's
  // transcript is read again on every tick.
  if(state.rateLimit&&!limited){const {rearmedAt:_rearmed,...limit}=state.rateLimit;rateReset={...limit,since:new Date(limit.since).toISOString(),until:new Date(limit.until).toISOString()};
    handledUpTo(limit.until);state.rateLimit=null;state.lastRealEventAt=Date.now();}
  // A platform error the executor has not left, while no rate limit runs and Jay's approval is not what the run waits
  // on: once per error, with the error text. It goes at once (Jay 2026-11-08: every stop except a named next step goes
  // to the supervisor); a rate limit that names no reset keeps 2 minutes, as a queued notice or model switch resumes it.
  const failed=state.platformError,rateLimitText=failed&&(failed.status===429||/usage.?limit|rate.?limit/i.test(String(failed.kind||'')+' '+String(failed.text||'')));
  const platformError=failed&&!limited&&!waitingUser&&awake(Math.max(failed.since,failed.rearmedAt||0))>=(rateLimitText?PLATFORM_ERROR_MS:0)&&once('platform_error:'+failed.since)?
    {who:failed.who,since:new Date(failed.since).toISOString(),kind:failed.kind,status:failed.status,text:failed.text,textSha256:failed.textSha256,source:failed.source}:null;
  // The hour counts from the executor's last event or the supervisor's ruling on one, whichever is later (lastDecisionAt).
  const lastEvent=Math.max(state.lastRealEventAt||0,state.lastDecisionAt||0)||Date.parse(binding.createdAt)||Date.now(),quietEvent=awake(lastEvent)>=NO_EVENT_REVIEW_MS;
  const noEventHour=quietEvent&&!idleSilenced&&!limited&&once('no_event_hour:'+lastEvent);
  // A background job running alone is still idle capacity: only the executor's own work and its subagents count;
  // a turn that only polls a job or sleeps is not work. Waiting for the supervisor's ruling is not idle (lastDecisionAt).
  const idleSince=Math.max(state.lastExecutorWorkAt||0,state.lastSubagentActivityAt||0,state.lastDecisionAt||0)||Date.parse(binding.createdAt)||Date.now();
  const openCriteria=require('./acceptance-audit.cjs').effectiveItems(run,snapshot).filter(item=>['FAIL','PENDING','INCONCLUSIVE'].includes(item.status)).map(item=>item.id);
  const readyPackages=(snapshot?.packages?.ready||[]).map(item=>item.id);
  const idle=awake(idleSince)>=IDLE_WORK_MS&&Boolean(openCriteria.length||readyPackages.length)&&!idleSilenced&&!limited&&!executorBusy(state);
  const idleWork=idle&&once('idle:'+idleSince)?{idleMinutes:Math.round(awake(idleSince)/60000),openCriteria,readyPackages}:null;
  // An open criterion no live package names (acceptanceIds) for 30 minutes while the executor is idle: the supervisor
  // names the packages to dispatch (Jay 2026-10-29: 30-minute grace, only when idle).
  const live=['ready','inFlight','blocked','returned'].flatMap(key=>snapshot?.packages?.[key]||[]);
  const covered=new Set(live.flatMap(item=>Array.isArray(item.acceptanceIds)?item.acceptanceIds:[]));
  const uncovered=snapshot?openCriteria.filter(id=>!covered.has(id)).sort():[];
  const plan=state.unplanned||={};
  for(const id of Object.keys(plan))if(!uncovered.includes(id))delete plan[id];
  for(const id of uncovered)plan[id]??=Date.now();
  const longUncovered=uncovered.filter(id=>awake(plan[id])>=UNPLANNED_MS);
  let unplanned=null;
  if(longUncovered.length&&idle&&once('unplanned:'+longUncovered.join(','))){
    unplanned={criteria:longUncovered,freeCapacity:freeCapacity(snapshot,binding,run),minutes:Math.round(Math.min(...longUncovered.map(id=>awake(plan[id])))/60000)};
  }
  // Every remaining package blocked, none ready or in flight, while the executor is idle (Jay 2026-11-10: 「不要因為等待
  // 我就停下來動作」; WEB 11/09 22:52 idled 12 minutes with 14 packages blocked, most only later in the plan). Every event
  // review shows the set in brief.allBlocked; the clock wakes the supervisor once per set, and only when no ruling on an
  // executor event came while the set stood, as when the executor waits inside a turn. Waiting on Jay's approval does
  // not silence it: that is the wait it is for.
  const blockedSet=require('./dispatch-audit.cjs').allBlocked(snapshot,run,binding);
  let allBlocked=null;
  if(blockedSet){
    const key='all_blocked:'+require('node:crypto').createHash('sha256').update(blockedSet.packages.map(item=>item.id+'='+item.kind).sort().join('\n')).digest('hex').slice(0,16);
    if(state.allBlocked?.key!==key)state.allBlocked={key,since:Date.now()};
    if((state.lastDecisionAt||0)>=state.allBlocked.since)once(key);
    else if(!limited&&!executorBusy(state)&&awake(Math.max(state.allBlocked.since,idleSince))>=IDLE_WORK_MS&&once(key))
      allBlocked={...blockedSet,minutes:Math.round(awake(state.allBlocked.since)/60000)};
  }else delete state.allBlocked;
  // A supervisor instruction not acted on by its deadline: its done actions not all met (instructions.cjs), or without
  // them no completed executor turn and no snapshot update since it
  // was sent. Action closes it even while Jay's approval is awaited; only the overdue notice waits.
  const instructionOverdue=require('./instructions.cjs').overdue(run,binding,state,snapshot,awake,waitingUser||limited);
  // Auto mode: tell the supervisor once while the executor runs under it, again only when a refusal blocks a work item
  // not refused before, and once more when Jay switches the chat to bypass permissions so blocked work resumes.
  const settings=state.executorSettings;
  const rejections=(state.reviewRejections||[]).filter(item=>once('rejected:'+item.callId)&&once('rejected-item:'+(item.itemKey||item.callId)));
  let permission=null,permissionChanged=null;
  if(rejections.length){
    permission={permissionMode:settings?.permissionMode||null,since:settings?.at||null,newRejections:rejections.map(item=>clockSafety.rejection(item,binding))};state.permissionWarned=true;
  }else if(settings?.permissionMode==='bypassPermissions'&&state.permissionWarned){state.permissionWarned=false;permissionChanged={permissionMode:settings.permissionMode,at:settings.at};}
  const automations=(state.automations||[]).filter(item=>once('automation:'+item.key));
  const loggedOut=paused()?[]:login.due(state,run)||[];
  // The selected supervisor model is the default for the executor. No fixed tier or guessed model for old runs.
  let executorModel=null;
  const desired=state.supervisorModel;
  if(desired&&settings?.model&&!binding.executorModelOverride&&
     (settings.model!==desired||['low','medium'].includes(settings.effort))&&once('model:'+settings.model+':'+settings.effort+'->'+desired))
    executorModel={model:settings.model,effort:settings.effort||null,want:{model:desired,effort:'high'},executorDesktopId:binding.executorDesktopId};
  const repeated=Object.entries(state.failedCommands||{}).filter(([,item])=>item.count>=REPEAT_FAILURES&&!item.announced);
  for(const [,item] of repeated)item.announced=now();
  // Document time budget (Jay 2026-10-15: document work takes at most 1.5x the development time): one wake at half to see
  // whether round trips eat the time, one when spent to put the status and options to Jay. A new budget re-arms both.
  // Only time spent writing documents counts (Jay 2026-10-29), not the wall clock since the budget started.
  const budget=snapshot?.docBudget,usedMs=trackDocTime(state,snapshot,Math.max(state.lastExecutorWorkAt||0,state.lastSubagentActivityAt||0));
  const budgetStage=budget&&!limited&&!waitingUser?docBudgetStage(budget,usedMs):null;
  const docBudget=budgetStage&&once('doc_budget:'+budget.startedAt+'/'+budget.minutes+':'+budgetStage)?{stage:budgetStage,startedAt:budget.startedAt,
    devMinutes:budget.devMinutes,budgetMinutes:budget.minutes,usedMinutes:Math.round(usedMs/60000),basis:budget.basis,estimate:budget.estimate||null}:null;
  const reasons=[...(blocked.length?['executor_blocked']:[]),...(overdue.length?['overdue']:[]),...(baselineMissing.length?['baseline_missing']:[]),
    ...(processStalled.length?['process_stalled']:[]),...(repeated.length?['repeat']:[]),...(resources.length?['resource_underused']:[]),...(idleWork?['idle_with_work']:[]),
    ...(noEventHour?['no_event_hour']:[]),...(unplanned?['unplanned_criteria']:[]),...(allBlocked?['all_blocked']:[]),...(instructionOverdue?['instruction_overdue']:[]),...(permission?['permission_review']:[]),
    ...(permissionChanged?['permission_changed']:[]),...(automations.length?['automation_found']:[]),...(loggedOut.length?['login_expired']:[]),...(rateReset?['rate_limit_reset']:[]),
    ...(platformError?['platform_error']:[]),...(executorModel?['executor_model']:[]),...(docBudget?['doc_budget']:[])];
  if(Date.now()-(state.lastHealthAt||0)>=REVIEW_INTERVAL_MS){
    state.lastHealthAt=Date.now();
    const iso=value=>value?new Date(value).toISOString():null;
    fs.appendFileSync(path.join(run,'clock.jsonl'),JSON.stringify({at:now(),executorAt:iso(state.lastExecutorActivityAt),executorWorkAt:iso(state.lastExecutorWorkAt),subagentAt:iso(state.lastSubagentActivityAt),
      processAt:iso(state.lastProcessActivityAt),packages:paced.packages.map(({id,elapsedMinutes,baselineMinutes,ratio,lastActivityAt,finished,alive,outputTokens,estimatedOutputTokens,estimatedToolMinutes,observedToolMs,unresolvedTools})=>({id,elapsedMinutes,baselineMinutes,ratio,lastActivityAt,finished,alive,outputTokens,estimatedOutputTokens,estimatedToolMinutes,observedToolMs,unresolvedTools})),
      problems:reasons,open:[...paced.packages.filter(item=>overdueTier(item)).map(item=>'overdue:'+item.id),...paced.packages.filter(item=>item.baselineMissing).map(item=>'baseline_missing:'+item.id),
        ...paced.packages.filter(quietProcess).map(item=>'process_stalled:'+item.id),...paced.packages.filter(item=>item.finished).map(item=>'snapshot_stale:'+item.id),
        ...blockedTools().map(item=>'executor_blocked:'+item.id),...(idle?['idle_with_work']:[]),...(quietEvent&&!limited?['no_event_hour']:[]),
        ...(limited?['rate_limited']:[]),...(state.platformError?['platform_error']:[])]})+'\n');
  }
  if(!reasons.length)return null;
  return {reasons,pace:paced,overdue:overdue.map(item=>item.id),nearOverdue:nearOverdue.map(item=>item.id),baselineMissing:baselineMissing.map(item=>item.id),processStalled:processStalled.map(item=>item.id),
    failedCommands:repeated.map(([commandHash,item])=>({commandHash,count:item.count,lastAt:item.lastAt,source:item.source||{path:binding.executorLog}})),executorBlocked:blocked,resourceUnderused:resources,idleWithWork:idleWork,
    ...(noEventHour?{noEventHour:{lastRealEventAt:new Date(lastEvent).toISOString(),awakeMinutes:Math.round(awake(lastEvent)/60000)}}:{}),
    ...(unplanned?{unplannedCriteria:unplanned}:{}),...(allBlocked?{allBlocked}:{}),...(instructionOverdue?{instructionOverdue}:{}),...(permission?{permission}:{}),...(permissionChanged?{permissionChanged}:{}),
    ...(automations.length?{automations}:{}),...(loggedOut.length?{loggedOut}:{}),...(rateReset?{rateLimit:rateReset}:{}),...(platformError?{platformError}:{}),...(executorModel?{executorModel}:{}),
    ...(docBudget?{docBudget}:{})};
}
let lastDashboardAt=0;
// alive false: the watcher is ending on a stopped or accepted run and writes the page once more, so the page shows clock
// times only and a listed instruction's deadline as no longer tracked (UI-N12, as native-watch does on Codex).
function writeDashboard(alive=true){
  if(alive&&Date.now()-lastDashboardAt<60000)return;
  lastDashboardAt=Date.now();
  try{const snapshot=snapshotNow();dashboard.write(run,{binding,state,snapshot,paced:paceNow(snapshot),alive,hold:holdAlive(run),paused:paused()});}
  catch(error){state.dashboardError={message:error.message,at:now()};}
}
// Jay's questions reach his phone once the supervisor has finished the event that raised them and remounted this
// watcher (Jay 2026-11-09, Codex parity). pending-decisions decides whether the list is new, retries a failed push
// every 10 minutes and keeps the failure where the dashboard and status show it.
let lastQuestionCheckAt=0;
async function pushQuestions(){
  if(Date.now()-lastQuestionCheckAt<60000||state.pending||paused())return;
  lastQuestionCheckAt=Date.now();
  try{
    const result=await questions.pushOpen(run,{title:'Claude 的監督對話'});
    if(!result.skipped||result.error)state.questionPush={ok:result.ok,key:result.key||null,error:result.error||null,at:now()};
  }catch(error){state.questionPush={ok:false,error:error.message,at:now()};}
  // A criterion that failed a sixth time and was studied becomes an open rework_decision that Veda's thrice-daily
  // summary lists until Jay rules (Jay 2026-11-26). This watcher has no Codex app connection to wake the supervisor,
  // so it registers the item itself.
  try{require('./rework.cjs').raiseAlerts(run,binding,{title:'Claude 的監督對話'});}
  catch(error){state.cycleAlert={ok:false,error:error.message,at:now()};}
}
// A deploy with no passing deploy-check of this conversation left for it (segment-tests.cjs, Jay 2026-12-03 7A'; one
// passing check lets one deploy through, 2026-12-04 1A):
// the first in a turn is queued for the mainline's next tool call (activity-correlation queueNotice); another in that
// same turn after the note wakes the supervisor through a dispatch review, as Codex's watcher does.
function deployNotice(){
  if(paused()||!state.deploys?.length)return;
  const since=state.deploysSince??=Date.now(),hits=segmentTests.uncheckedDeploys(run,state.deploys).filter(item=>Date.parse(item.at)>=since);
  if(!hits.length)return;
  const last=hits.at(-1),record=state.deployNotice;
  if(!record||record.turnId!==last.turnId){
    state.deployNotice={turnId:last.turnId,noticeAt:Date.now()};
    activityCorrelation.queueNotice(binding.executorLog,'LONG_TASK_DEPLOY_GATE：背景程式看到主線部署（'+last.command+'），這次部署之前沒有一筆還沒用掉的 segment-tests.cjs deploy-check 通過紀錄。每通過一次只放行一次部署，部署失敗要重跑也先重跑 deploy-check（同一個提交會直接通過）。\n'+
      '每次部署前先跑 deploy-check：上一版的短測要已登記、契約測試要過、擋鏈缺陷的修正要在這次的提交裡。這一則不叫醒監督；同一回合再部署一次，背景程式會請監督處理。');
    checkpoint();return;
  }
  const again=hits.filter(item=>item.turnId===record.turnId&&Date.parse(item.at)>record.noticeAt);
  if(again.length&&!record.escalated){
    record.escalated=true;
    state.deployUncheckedEscalated={key:'deploy-unchecked-'+clockSafety.digest(binding.executorId+'/'+record.turnId).slice(0,32),turnId:record.turnId,deploys:again.slice(0,5),at:now()};
    checkpoint();
  }
}
// The whole task stalled on Jay (stall.cjs, Jay 2026-11-29). This watcher cannot reach a Codex chat, so the notice goes
// to Jay's bot and says so.
async function stallNotice(){
  let found=null;try{found=stall.check(run,binding,state);}catch{return;}
  if(!found||!stall.due(state,found))return;
  await stall.tell(run,state,found,{title:'Claude 的監督對話',supervisorId:binding.supervisorId,platform:'claude'});
  checkpoint();
}
async function waitChange(){
  await new Promise(resolve=>{
    let watcher;
    const done=()=>{clearTimeout(timer);watcher?.close();resolve();};
    const timer=setTimeout(done,2000);
    try{watcher=fs.watch(path.dirname(binding.executorLog),done);watcher.on('error',done);}catch{}
  });
}
function lock(){
  need(!fs.existsSync(require('./lanes.cjs').taskFile(run,'contract-update.lock')),'Contract update is in progress');
  if(fs.existsSync(lockPath)){
    const old=read(lockPath);
    need(!ownerAlive(old.pid),'Another desktop watcher owns this run');
    fs.unlinkSync(lockPath);
  }
  fs.writeFileSync(lockPath,JSON.stringify({pid:process.pid,run,at:now()}),{flag:'wx'});ownsLock=true;
}
async function watch(){
  const incidents=require('./watch-incidents.cjs');
  if(binding.workflowRevision===4&&!stopped()&&incidents.paused(run))return;
  require('./lanes.cjs').withTaskLock(run,'watch-start.lock',lock);
  // The system guard (watch-guard.cjs, launchd) checks registered runs every 3 minutes and pushes Jay when a watch that
  // should run has been gone or failing for 10 minutes (Jay 2026-10-29).
  try{require('./watch-guard.cjs').register(run,{platform:'claude-code'});}catch{}
  state=read(statePath);
  if(stopped()){state.phase='stopped';checkpoint();return;}
  clockSafety.migrate(state,binding);
  if(state.pending||state.phase==='accepted')return;
  need(binding.platform==='claude-code'&&binding.executorDesktopId,'Desktop executor binding required');
  need(hash(contractPath)===binding.contractSha256,'Locked contract changed');
  validateContract(read(contractPath),{run,binding});
  need(hash(path.join(run,'executor-prompt.txt'))===binding.promptSha256,'Executor prompt changed');
  if(stopped()){state.phase='stopped';checkpoint();return;}
  // A watcher that starts cleanly has recovered; keep the error only while the phase is still 'error'.
  state.pid=process.pid;state.phase='watching';state.error=null;checkpoint();
  save(readyPath,{pid:process.pid,executorId:binding.executorId,executorDesktopId:binding.executorDesktopId,readVerified:true,at:now()});
  let lastGrowthAt=Date.now();
  state.lastExecutorActivityAt ||= Math.max(Date.parse(binding.createdAt)||0,fs.statSync(binding.executorLog).mtimeMs);
  state.lastExecutorWorkAt ||= state.lastExecutorActivityAt;
  // A watcher starting fresh takes the mainline as idle until it shows new work (the dispatch route tells only a busy one).
  state.executorTurnEndedAt ||= state.lastExecutorActivityAt;
  kernelSleep();
  // Whether the executor has been told this run: its transcript names the run path (the binding message).
  if(state.executorKnowsRun===undefined&&logMentions(binding.executorLog,run))state.executorKnowsRun=true;
  function finishFinal(){
    const final=state.message;
    state.message=null;
    // When the mainline last finished a turn: a routed dispatch problem still there after it wakes the supervisor.
    state.executorTurnEndedAt=Date.now();
    state.executorOffset=final.finalEnd;
    const event=eventOf(final.texts.join('\n'),final.finalId);
    state.lastRealEventAt=Date.now();
    // Not marked seen: the queued handoff it mirrors must still become pending when its turn comes.
    if(event.kind==='queued_mirror'){checkpoint();return false;}
    if(['waiting','progress'].includes(event.kind)&&asksSupervisor(event.text.split('\n').filter(line=>!line.trim().startsWith('LONG_TASK_EVENT ')).join('\n')))event.kind='question';
    const writtenAt=Date.parse(final.finalAt)||Date.now();
    const recorded=state.handoffEvents?.[event.id];
    // The persisted handoff is authoritative. Claude may summarize that event again in its visible
    // final reply; the explicit ID identifies the summary as a mirror, not a second event body.
    if(state.seen.includes(event.id)||recorded){state.seen.includes(event.id)||(state.seen.push(event.id));checkpoint();return false;}
    if(event.kind==='waiting'){
      if(waitingHasBlocker(event.text))event.kind='blocked';
      else{
        const report=binding.workflowRevision===4&&require('./wait-report.cjs').register(binding,event,executionWake.inspect(binding,{event},snapshotNow()));
        const minutes=event.waitMinutes;
        if(!(minutes>0&&minutes<=120))Object.assign(event,protocolError('waitMinutes','是大於 0、不超過 120 分鐘',minutes));
        // Every declared wait goes to the supervisor at once (Jay 2026-11-08: 主線寫明下一步就直接續做，其他所有停下一律
        // 立刻交監督). The wait stays registered: the executor's own watcher still resumes it when the result lands.
        else{state.progressWait={event,deadline:report?.until??writtenAt+minutes*60000};
          event.completion=executionWake.facts(executionWake.inspect(binding,state.progressWait,snapshotNow(),pace.agentRuns(binding)));}
      }
    }
    // After the lane closed (watch-flow closed()), a progress report or a turn that ends with no event is the expected
    // end. It is only recorded and does not wake the supervisor (V4 S4-3, the same judgment as native-watch on Codex).
    if(require('./watch-flow.cjs').closed(run,binding,state,event)){
      state.seen.push(event.id);state.lastClosedProgress=event.id;checkpoint();return false;
    }
    if(event.kind==='progress'){
      state.repeatedProgress=state.lastProgressAction===event.nextAction?(state.repeatedProgress||0)+1:1;
      state.lastProgressAction=event.nextAction;
      if(event.needsSupervisor||state.repeatedProgress>=2)event.kind='stalled';
      // A registered next step resumes through the executor's own watcher at once. An unregistered progress has no
      // direct path, so it reaches the supervisor like any other stop, with or without waitMinutes (Jay 2026-11-08).
      else if(event.executionWatch){state.progressWait={event,deadline:writtenAt};state.seen.push(event.id);checkpoint();return false;}
    }
    state.pendingSupervisorOffset=binding.supervisorLog?fs.statSync(binding.supervisorLog).size:null;state.pending=event;state.phase='awaiting_decision';checkpoint();
    wake(event);
    return true;
  }
  let sharedQuotaCheckAt=0;
  while(!stopped()){
    // add-root extends allowedRoots while this watcher runs. Read them back; an unreadable or partial file keeps the last.
    try{const roots=JSON.parse(fs.readFileSync(path.join(run,'binding.json'),'utf8')).allowedRoots;if(Array.isArray(roots))binding.allowedRoots=roots;}catch{}
    if(binding.workflowRevision===4&&!paused()&&process.env.CLAUDE_SESSION_ID===binding.supervisorId){
      let item;
      try{item=incidents.claim(run,binding);}catch(error){state.relayError={at:now(),message:error.message};}
      if(item){
        const event={id:item.id,kind:'watch_outage',at:now(),text:incidents.text(item),source:item.source};
        state.pending=event;state.phase='awaiting_decision';checkpoint();
        incidents.update(run,binding,item.id,{attemptedAt:event.at});
        wake(event);return;
      }
    }
    const laneSchedule=require('./lane-schedule.cjs');
    if(!binding.lane)laneSchedule.reconcile(run);
    if(binding.lane&&laneSchedule.pausedLane(run)){await waitChange();continue;}
    // A segment's conversation ends when the segment has passed (lanes.finish); the conversation itself stays.
    if(binding.lane&&require('./lanes.cjs').finish(run))continue;
    state.deployCommands=segmentTests.deployCommands(run);
    tickSleep();
    if(handoffRequest()){wake(state.pending);return;}
    let rows;
    for(let attempt=0;;attempt++){
      try{rows=readNew();(state.appHealth??={}).lastOkAt=now();break;}
      catch(error){
        if(!['EINTR','EAGAIN','ETIMEDOUT','ESTALE','ENOENT'].includes(error.code)||attempt>=3)throw error;
        await waitChange();
      }
    }
    let wpDirectory;
    if(rows.length){
      lastGrowthAt=Date.now();
      try{wpDirectory=JSON.parse(fs.readFileSync(path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json'))).workPackageDirectory;}catch{}
    }
    let finalized=false;const agentObservations={};
    for(const {row,start,end} of rows){
      const toolResult=row?.type==='user'&&Array.isArray(row.message?.content)&&
        row.message.content.some(block=>block?.type==='tool_result');
      if((row?.type==='assistant'&&!row.isSidechain)||toolResult){
        const recorded=Date.parse(row.timestamp);
        state.lastExecutorActivityAt=Math.max(state.lastExecutorActivityAt,Number.isFinite(recorded)?Math.min(recorded,Date.now()):Date.now());
      }
      const id=row?.type==='assistant'&&row.message&&!row.isSidechain?(row.message.id||row.uuid):null;
      if(state.message?.finalId && ((id&&id!==state.message.id)||row?.type==='user')){
        if(finishFinal())return;
        finalized=true;
        break;
      }
      state.executorOffset=end;
      if(!row)continue;
      const text=deliveredText(row);
      if(text&&text.includes(run))state.executorKnowsRun=true;
      for(const [id,item] of Object.entries(state.unconfirmedDeliveries||{})){
        if(text&&item.requires.every(value=>text.includes(value))){
          (state.confirmedDeliveries||={})[id]={messageId:item.messageId,queuedAt:item.queuedAt,confirmedAt:now(),row:row.uuid||row.type};
          delete state.unconfirmedDeliveries[id];
        }
      }
      if(state.executorKnowsRun)activityCorrelation.observeSelfWork(state,row,run,wpDirectory);
      trackTools(row,start,agentObservations);trackExecutor(row,start);
      // Platform error rows are control signals, not assistant message text to assemble and persist.
      if(row.type==='assistant'&&row.isApiErrorMessage)continue;
      if(row.type==='user'){state.message=null;continue;}
      if(!id||!row.uuid)continue;
      if(state.message?.id!==id){state.message={id,texts:[],finalId:null,finalEnd:null};
        if(state.progressWait)state.progressWait=null;}
      const own=(row.message.content||[]).filter(block=>block?.type==='text').map(block=>block.text);
      state.message.texts.push(...own);
      if(row.message.stop_reason==='end_turn'){
        state.message.finalId=row.uuid;
        state.message.finalAt=row.timestamp;
      }
      if(state.message.finalId)state.message.finalEnd=end;
    }
    // A failed poll checkpoint must not advance delivery. Retry it under this same lock.
    while(!stopped()){
      try{checkpoint();break;}
      catch(error){
        if(!['ENOSPC','EDQUOT','EIO'].includes(error.code))throw error;
        state.heartbeatFault={at:now(),code:error.code};
        console.error('Watcher state not persisted: '+error.message);
        await waitChange();
        if(read(lockPath).pid!==process.pid){ownsLock=false;throw Error('Watcher ownership changed');}
      }
    }
    if(stopped())break;
    if(finalized)continue;
    if(state.message?.finalId&&Date.now()-lastGrowthAt>=settleMs){
      if(finishFinal())return;
      continue;
    }
    // Executor replies come first: audit only once no completed reply is still settling.
    // Asking for the first snapshot before the binding message reached the executor only wakes the supervisor
    // for nothing (2026-10-07: the first event of the GDB run); the snapshot is due once the executor knows the run.
    // Jay's pause stops every model wake; a real executor event still reaches the supervisor.
    const isPaused=paused();
    if(!isPaused&&Date.now()>=sharedQuotaCheckAt&&!state.pending&&!finalized){
      const quota=require('./shared-account-quota.cjs');
      sharedQuotaCheckAt=Date.now()+quota.READ_EVERY_MS;
      try {
        const cycle=await quota.runSharedCycle(run,quota.READ_EVERY_MS);
        if(!cycle.skipped)state.sharedQuota={at:Date.now(),actions:cycle.actions,stops:quota.pausedAccounts(cycle.ledger)};
        if(cycle.retry)sharedQuotaCheckAt=Date.now()+quota.RETRY_MS;
      } catch(error){
        state.sharedQuota={at:Date.now(),error:error.message};
        sharedQuotaCheckAt=Date.now()+quota.RETRY_MS;
      }
      checkpoint();
    }
    // Unpausing restarts the work clock; a platform error or rate limit still open keeps its own clock from now on.
    if(state.pausedSeen&&!isPaused){const at=Date.now();settlePlatformErrors();for(const item of [state.rateLimit,state.platformError])if(item)item.rearmedAt=at;
      state.lastRealEventAt=at;state.lastExecutorWorkAt=at;state.lastProgressReviewAt=at;state.unplanned={};}
    state.pausedSeen=isPaused;
    writeDashboard();
    if(!isPaused&&!state.pending&&!state.message?.finalId){await pushQuestions();await stallNotice();deployNotice();
      // Jay hears of a live test 15 minutes before its slot, from the integrating lane only (segment-tests.cjs).
      if(!binding.lane&&await segmentTests.liveTestNotices(run,state,{title:'Claude 的監督對話',supervisorId:binding.supervisorId,platform:'claude'}))checkpoint();}
    if(stateArchive.due(state)&&stateArchive.trim(run,state))checkpoint();
    // An unavailable source must not block other events. Recheck deferred reviews on the normal watcher cycle.
    if(!isPaused&&!state.pending&&!state.message?.finalId){
      const event=deferredDispatch.recheck(run,binding,state);
      if(event){
        state.pendingSupervisorOffset=binding.supervisorLog?fs.statSync(binding.supervisorLog).size:null;
        state.pending=event;state.phase='awaiting_decision';checkpoint();wake(event);return;
      }
    }
    if(!isPaused&&!state.pending&&!state.message?.finalId){const audit=inspectDispatch(run,binding,state);
      if(!state.executorKnowsRun&&Date.now()-(Date.parse(binding.createdAt)||0)<PROGRESS_REVIEW_MS)audit.newIssues=audit.newIssues.filter(item=>item.kind!=='snapshot_missing');
      // Unfilled seats, an unlisted agent and a package-file mismatch are re-checked for 3 minutes before they wake the model.
      audit.newIssues=holdDispatch(state,audit.newIssues);
      // Kinds the mainline fixes itself go to it first (dispatch-route.cjs). This watcher cannot write into the mainline's
      // chat: a mainline in the middle of a turn gets the note on its next tool call (activity-correlation queueNotice);
      // an idle one cannot be told, so the supervisor is woken at once.
      const busy=(state.lastExecutorActivityAt||0)>(state.executorTurnEndedAt||0);
      const routed=dispatchRoute.split(state.dispatchRoute||={},audit.newIssues,audit.issues,state.executorTurnEndedAt,{canTell:busy});
      if(routed.tell.length)activityCorrelation.queueNotice(binding.executorLog,dispatchRoute.message(routed.tell));
      audit.newIssues=routed.wake;
      const auditEvent=dispatchEvent(audit);if(auditEvent){
      auditEvent.preflightArgv=[process.execPath,path.join(__dirname,'supervise.cjs'),'dispatch-preflight',run,auditEvent.id];
      markAnnounced(state,auditEvent);state.pendingSupervisorOffset=binding.supervisorLog?fs.statSync(binding.supervisorLog).size:null;state.pending=auditEvent;state.phase='awaiting_decision';checkpoint();
      wake(auditEvent);return;
    }}
    if(!isPaused&&state.progressWait){
      const wait=state.progressWait,delivery=executionDelivery(wait.event);
      const completion=executionWake.inspect(binding,wait,snapshotNow(),pace.agentRuns(binding));
      if(!wait.diagnose&&require('./wait-report.cjs').advance(run,wait,completion))checkpoint();
      const due=Date.now()>=wait.deadline;
      // Healthy routine completion is owned by the executor's native watcher, not by this supervisor Bash.
      // Only a missing/unread execution delivery (or an old unregistered wait) needs supervisor recovery.
      if(delivery?.recovery||!delivery&&(completion.ready.length||due)){
        const event={...wait.event,kind:'continue',deliveryRecovery:true,
          text:wait.event.text+'\n執行層的原生續接需要恢復：先核對 execution-waits 收件及原生背景程序，再由原生工具恢復執行主線；不要把一般完成事件都改交監督。',
          declaredAt:wait.event.at,dueAt:new Date(wait.deadline).toISOString(),at:now()};
        state.progressWait=null;state.pendingSupervisorOffset=binding.supervisorLog?fs.statSync(binding.supervisorLog).size:null;state.pending=event;state.phase='awaiting_decision';checkpoint();
        wake(event);return;
      }
    }
    const hadCheckedWait=Boolean(state.checkedWait);
    checkedWait.supervisorInput(state,binding);
    state.lastSubagentActivityAt=Math.max(state.lastSubagentActivityAt||0,subagentActivityAt(binding));
    scanSupervisor();
    // An executor's declared wait no longer silences the supervisor (Jay 2026-10-07): silence, an overdue or
    // unbaselined package, a stalled test process and repeated failures each start a check while work goes on.
    const held=checkedWait.unchanged(state,Date.now(),run);
    // A wait that ended on its condition, its deadline or Jay's input is reviewed now; one that ended only because the
    // executor went back to work leaves a line in the run and is not (checked-wait.cjs).
    if(hadCheckedWait&&!state.checkedWait)checkedWait.logRelease(run,state);
    const waitChanged=hadCheckedWait&&!state.checkedWait&&state.waitReleased?.review!==false;
    const clock=isPaused?null:supervisorClock();
    // A real, recognizable full-test call is one lead, even while the executor is busy. Do not reinterpret the
    // existing idle suppression: if the source or agent state is unavailable the supervisor must treat it as unknown.
    let capacitySnapshot=null,agentSource=null;
    if(state.parallelTestCandidates?.length){
      try{capacitySnapshot=require('./dispatch-audit.cjs').parse(snapshotNow(),binding);}catch{}
      agentSource=activityCorrelation.localRuns(binding);
    }
    const parallelTest=!isPaused&&!stopped()&&!rateLimited()?parallelTestReview.take(state,capacitySnapshot,agentSource,agentObservations,watchStartedAt):null;
    // Quiet means nothing moves at all: the executor, its subagents and the test processes it runs. A pause or a
    // running rate limit is a known stop, not silence, and neither is waiting for the supervisor's ruling on an executor
    // event (lastDecisionAt, set by supervise.cjs decision; absent in older state, it counts as 0).
    const silent=!held&&!isPaused&&!rateLimited()&&(waitChanged||!executorBusy(state)&&Date.now()-Math.max(state.lastExecutorActivityAt,state.lastSubagentActivityAt,state.lastProcessActivityAt||0,state.lastProgressReviewAt||0,state.lastDecisionAt||0)>=PROGRESS_REVIEW_MS);
    if(silent||clock||parallelTest){
      state.progressReviewSequence=(state.progressReviewSequence||0)+1;
      const reasons=[...(silent?[waitChanged?'wait_changed':'silence']:[]),...(clock?.reasons||[]),...(parallelTest?['parallel_test_review']:[])];
      const event={id:'progress-review-'+digest({executorId:binding.executorId,sequence:state.progressReviewSequence}).slice(0,24),
        kind:'progress_review',reasons,...(waitChanged&&silent?{executorWorking:executorBusy(state)||Date.now()-Math.max(state.lastExecutorActivityAt||0,state.lastSubagentActivityAt||0,state.lastProcessActivityAt||0)<PROGRESS_REVIEW_MS}:{}),lastExecutorActivityAt:new Date(state.lastExecutorActivityAt).toISOString(),
        lastSubagentActivityAt:state.lastSubagentActivityAt?new Date(state.lastSubagentActivityAt).toISOString():null,
        lastProcessActivityAt:state.lastProcessActivityAt?new Date(state.lastProcessActivityAt).toISOString():null,
        lastDecisionAt:state.lastDecisionAt?new Date(state.lastDecisionAt).toISOString():null,
        unconfirmedDeliveries:state.unconfirmedDeliveries||{},pace:clock?.pace||paceNow(),overdue:clock?.overdue||[],nearOverdue:clock?.nearOverdue||[],
        baselineMissing:clock?.baselineMissing||[],processStalled:clock?.processStalled||[],executorBlocked:clock?.executorBlocked||[],
        resourceUnderused:clock?.resourceUnderused||[],idleWithWork:clock?.idleWithWork||null,
        failedCommands:clock?.failedCommands||[],declaredWaitMinutes:state.progressWait?.event?.waitMinutes??null,
        ...(parallelTest?{parallelTestReview:parallelTest}:{}),
        ...Object.fromEntries(['noEventHour','unplannedCriteria','allBlocked','instructionOverdue','permission','permissionChanged','automations','loggedOut','rateLimit','platformError','executorModel','docBudget']
          .filter(key=>clock?.[key]).map(key=>[key,clock[key]])),at:now()};
      if(require('./watch-flow.cjs').defer(state,event)){checkpoint();await waitChange();continue;}
      state.pendingSupervisorOffset=binding.supervisorLog?fs.statSync(binding.supervisorLog).size:null;state.pending=event;state.phase='awaiting_decision';checkpoint();
      wake(event);
      return;
    }
    await waitChange();
  }
  state.phase='stopped';checkpoint();
}
(async()=>{
  try{await watch();}
  catch(error){
    if(ownsLock){
      if(stopped()){state.phase='stopped';checkpoint();return;}
      state.phase='error';state.error={message:error.message,at:now()};checkpoint();
    }
    console.error(error.stack||error);process.exitCode=1;
  }
  // A run that ends here, after STOP or already accepted when this watcher started, gets its page written once more (UI-N12).
  // A state write that fails here (a full disk) must not keep the lock below from being released.
  finally{if(ownsLock){if(dashboard.ended(state))try{writeDashboard(false);checkpoint();}catch{}try{if(read(lockPath).pid===process.pid)fs.unlinkSync(lockPath);}catch{}}}
})();
