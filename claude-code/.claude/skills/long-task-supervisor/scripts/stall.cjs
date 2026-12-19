#!/usr/bin/env node
// The whole task is stalled when nothing on the executor's side has moved for 10 minutes (the executor, its subagents and
// the test processes it runs), it is not waiting on an outside result, no work package is ready, and the pending ledger
// holds questions for Jay. Then the watcher tells Veda's background thread once, with every open question and a link to
// the supervisor chat; Jay answers there (Jay 2026-11-29「我最怕的事情就是它整個停住，沒有繼續推進，所以它只有整個停住了
// 才要通知我」, day and night alike). 11/29 22:12 workspace E stopped on an approval gate and Jay found it at 23:19: the
// question waited for Veda's 07:00 summary because question pushes are off. The same stall is told once; a question added
// while it lasts is told again with the whole list. When the executor's side moves, the next stall counts afresh.
// R5L-5 (Jay 2026-12-19, flowchart V5 group 22): a cross-lane row its lane's clock has woken the supervisor about twice
// (instructions.cjs spent) is a cause too. Any open row used to hold the notice as work still to move, so a row the
// supervisor did not handle after both wakes (as when its account usage runs out) left the lane and the whole task
// waiting with nobody told. Such a row, still waiting for its lane's receipt a full stall time after its second wake,
// stops counting as movement; every other open row still holds the notice. The notice repeats what the program
// recorded, the lane, the row, its last wake and the supervisor chat; what to do with the row stays the supervisor's.
// Group 25 (Jay 2026-12-19, flowchart V7): a watcher may name the events its supervisor leaves unanswered (unanswered
// below; native-watch.cjs passes it, claude-watch.cjs does not yet). Such an event stops counting as movement like a late
// row, and so does the queue behind it, since both wait on the same supervisor. The notice names the event, when it
// began to wait and why; what to do with it stays the supervisor's. Behind a late row or such an event no blocked
// package holds the notice, whatever it waits on (Jay 2026-12-19, option C): it has no work to do now, and the row or
// the event does not move by itself.
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {executorBusy}=require('./guard.cjs');
const questions=require('./pending-decisions.cjs');
const notify=require('./notify.cjs');
const STALL_MS=()=>Number(process.env.LONG_TASK_STALL_MS)||10*60000;
const RETRY_MS=()=>Number(process.env.LONG_TASK_STALL_RETRY_MS)||10*60000;
const LOG='stall-notices.jsonl';
const clip=(value,size)=>{const flat=String(value??'').replace(/\s+/g,' ').trim();return flat.length>size?flat.slice(0,size-1)+'…':flat;};
const clock=ms=>new Date(ms).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
const quietSince=state=>Math.max(state.lastExecutorActivityAt||0,state.lastSubagentActivityAt||0,state.lastProcessActivityAt||0);
// Veda's background thread (global rule 2026-11-27: every notice to Veda goes there), kept in notify.json beside the bot
// settings, never in a run or this repository. A test run under the temp directory reads it only from its own config.
function vedaThread(run){
  if(notify.temporary(run)&&!process.env.LONG_TASK_NOTIFY_CONFIG)return null;
  try{return JSON.parse(fs.readFileSync(notify.configFile(),'utf8')).stallNotifyThread||null;}catch{return null;}
}
// The stall as it stands, or null when anything can still move.
function readRecord(dir,name){try{return JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));}catch{return null;}}
function check(run,binding,state,{now=Date.now(),paused=false,unanswered=null}={}){
  const lanes=require('./lanes.cjs'),sched=require('./lane-schedule.cjs'),instructions=require('./instructions.cjs'),coord=require('./lane-coordination.cjs');
  if(paused||binding.lane||sched.holds(run))return null;
  let open;try{open=questions.load(run).items.filter(item=>item.status==='open');}catch{return null;}
  const all=lanes.all(run),rows=all.length>1?coord.open(run):[];
  // A row past its second wake gets the stall time the executor's side gets before it counts as stopped (R5L-5).
  const late=rows.filter(row=>instructions.spent(row)&&now-Date.parse(row.overdue.at)>=STALL_MS());
  if(!open.length&&!late.length&&!unanswered)return null;
  // Every lane as its watcher saved it, but a lane that stopped on its own.
  const seen=all.filter(lane=>lane.id==='main'||!fs.existsSync(path.join(lane.run,'STOP'))||lane.seat?.requests?.length)
    .map(lane=>({lane,local:lane.id==='main'?state:readRecord(lane.run,'daemon-state.json'),bind:lane.id==='main'?binding:readRecord(lane.run,'binding.json')}));
  const waits=!unanswered?[]:seen.flatMap(({lane,local})=>{
    const wait=local?.pending&&unanswered({event:local.pending,local,lane,states:seen.map(item=>item.local),now});
    return wait?[{key:lane.id+'/'+local.pending.id,lane:lane.id,event:local.pending.id,since:wait.since,why:wait.why,at:wait.at||null,reminded:wait.reminded===true}]:[];
  });
  if(!open.length&&!late.length&&!waits.length)return null;
  const held=late.length>0||waits.length>0;
  if(all.length>1){
    const ready=lanes.readySegments(run);
    // A V4 segment the supervisor still has to scope is progress to come only until its reminder is told (dispatch-audit).
    // Every other open cross-lane row still has a lane or the supervisor to act on it, unless the one to act next is held.
    // A row the supervisor itself acts on (coord.forSupervisor) is held once the watcher names any event unruled: the task
    // has one supervisor (lanes.cjs), and a named event means its chat showed nothing new or its models are all out. Any
    // other row is held once its handling lane (its owner, whose clock wakes the supervisor about it) holds a named event:
    // that lane's later wakes queue behind the event, as its eventQueue does below.
    if((ready.free>0&&ready.segments.length)||require('./dispatch-audit.cjs').untoldSegmentReviews(run,binding,state,ready).length||
      rows.some(row=>!late.includes(row)&&!(coord.forSupervisor(row)?waits.length:waits.some(wait=>wait.lane===row.owner))))return null;
  }
  let since=0;const stuck=[];
  for(const {lane,local,bind} of seen){
    const unruled=waits.some(wait=>wait.lane===lane.id);
    if(!local||!bind||local.pending&&!unruled||local.inflight||local.eventQueue?.length&&!unruled||['accepted','stopped','error'].includes(local.phase)||executorBusy(local)||lane.seat?.state==='reserved'||lane.seat?.requests?.length)return null;
    const stamp=quietSince(local);
    if(!stamp||now-stamp<STALL_MS())return null;
    since=Math.max(since,stamp);
    const snapshot=readRecord(lane.run,bind.dispatchAudit?.snapshot||'dispatch.json');
    if(!snapshot)return null;
    const packages=snapshot.packages||{};
    if(packages.ready?.length||packages.inFlight?.length||packages.returned?.some(i=>!i.integrated))return null;
    const handoff=require('./lane-delivery.cjs').pending(lane.run);
    if(handoff.actionable.length||handoff.waiting.length)return null;
    const blocked=packages.blocked||[];
    // Behind a late row or an unanswered event, a lane with nothing blocked has nothing left to move either.
    if(!blocked.length&&local.checkedWait?.kind!=='user_approval'&&!held)return null;
    if(sched.activeWorker(bind))return null;
    for(const item of blocked){
      const reason=item.waitFor||item.blockedReason||'';
      const linked=open.some(q=>q.key===item.pendingKey||item.pendingKeys?.includes(q.key));
      // Without a late row or an unanswered event, an outside result can still move a package by itself, and so can
      // anything not waiting on Jay. Behind one, no package holds the notice.
      if(!linked&&local.checkedWait?.kind!=='user_approval'&&!held&&(!/(Jay|使用者|人工核准|真人)/i.test(reason)||item.kind==='external'))return null;
      stuck.push((lane.id==='main'?'':lane.id+'／')+item.id+(reason?'：'+clip(reason,120):''));
    }
  }
  return {since,open,stuck,crossLane:late.map(row=>({key:row.key,what:instructions.describe(row).what,at:Date.parse(row.overdue.at)})),...(waits.length?{waits}:{})};
}
// What a notice tells: each open question, each late cross-lane row and each unanswered event.
const keys=found=>[...found.open.map(item=>item.key),...(found.crossLane||[]).map(row=>'cross-lane:'+row.key),...(found.waits||[]).map(wait=>'unanswered:'+wait.key)];
// Whether this stall still has to be told: a new stall, a question, a late row or an unanswered event not yet told, or a
// failed notice due again.
function due(state,found,now=Date.now()){
  const record=state.stallNotice;
  if(!record||record.since!==found.since)return true;
  const told=new Set(record.told||[]);
  if(!keys(found).some(key=>!told.has(key)))return false;
  return record.ok!==false||now-(record.at||0)>=RETRY_MS();
}
// A stall that holds questions keeps its notice word for word; late rows and unanswered events add their own lines
// (R5L-5, group 25). The stuck work stays on one line split by 「；」 either way, as it always was: the bot push folds
// every line break (toJay), and Jay has to tell the items apart there too.
function text(found,{title,supervisorId,platform='codex'}){
  const name='『'+(title||'監督對話')+'』',asked=found.open.length>0,late=found.crossLane||[],waits=found.waits||[];
  const where=platform==='codex'?'codex://threads/'+supervisorId:'Claude Code 監督對話（session '+supervisorId+'）';
  // Only what the program recorded: two wakes of the supervisor, and no receipt from the lane yet.
  const twice='跨線待辦已逾時叫醒監督兩次，接手線仍未登記收到';
  // Likewise for an event: sent to the supervisor, and no ruling on it.
  const unruled='事件送給監督後沒有裁決',causes=[...(late.length?[twice]:[]),...(waits.length?[unruled]:[])];
  const blocks=found.open.map((item,index)=>[(index+1)+'. '+clip(item.ask,600),'建議：'+clip(item.recommend,300),'原因／影響：'+clip(item.why,300),
    ...(item.options?.length?['選項：'+item.options.map(option=>clip(option,120)).join('／')]:[])].join('\n'));
  const rows=late.map((row,index)=>(index+1)+'. '+clip(row.what,300)+'\n最後一次逾時：'+clock(row.at));
  const events=waits.map((wait,index)=>(index+1)+'. '+(wait.lane==='main'?'':wait.lane+' 線的')+'事件 '+wait.event+'\n從 '+clock(wait.since)+' 開始等監督裁決\n原因：'+
    (wait.why==='no_model'?'監督的模型全部不能用，背景程式正在等可用的模型':'監督沒有回應。'+(wait.reminded?'叫醒與補訊都已送出':'事件已送達')+'，從 '+clock(wait.at)+' 起沒有看到監督有新的動作，也沒有收到裁決'));
  return [(asked?'【開發任務停住，等 Jay 回答】':late.length?'【開發任務停住，跨線待辦逾時沒人處理】':'【開發任務停住，監督沒有裁決】')+name,
    '監督對話：'+where,
    '從 '+clock(found.since)+' 起停住：執行端與子代理都沒有可以繼續做的工作，'+(asked?'剩下的都在等 Jay 回答'+causes.map(cause=>'，也有'+cause).join(''):'剩下的'+causes.join('，也有'))+'。',
    '卡住的工作：'+(found.stuck.length?found.stuck.slice(0,8).join('；')+(found.stuck.length>8?'；另有 '+(found.stuck.length-8)+' 項':''):'（派工快照沒有列出）'),
    ...(asked?['未決題 '+found.open.length+' 題：',...blocks]:[]),
    ...(late.length?['逾時兩次沒人處理的跨線待辦 '+late.length+' 項：',...rows]:[]),
    ...(waits.length?['沒有裁決的事件 '+waits.length+' 項：',...events]:[]),
    ...(asked?['Jay 點上面的連結，直接在監督對話回答，例如「1 照建議、2 選 B」。']:[]),
    ...(late.length||waits.length?[(late.length&&waits.length?'跨線待辦與事件':late.length?'跨線待辦':'事件')+'怎麼處理由監督決定，Jay 可以到上面的監督對話查看。']:[])].join('\n\n');
}
// sendToThread is the Codex watcher's send_message_to_thread; Claude Code has no way into a Codex chat and pushes
// through Jay's bot, saying so. A notice Veda's thread did not take goes to the bot the same way.
// The channel to Jay (global rule: notices for Veda go to her background thread): Codex sends there; when that fails, or
// on Claude Code, which cannot reach a Codex chat, the 小秘書 push takes it. A stalled task and a live test about to start
// (segment-tests.cjs, v1.29.0) use the same channel.
async function toJay(run,body,{sendToThread=null,key}){
  const veda=sendToThread?vedaThread(run):null;
  let outcome=null;
  if(veda){
    try{await sendToThread(veda,body);outcome={ok:true,channel:'veda'};}
    catch(error){outcome={ok:false,channel:'veda',error:clip(error.message,200)};}
  }
  if(!outcome?.ok){
    const why=sendToThread?(veda?'送不到 Veda 背景執行序（'+outcome.error+'）':'notify.json 沒有設定 Veda 背景執行序（stallNotifyThread）'):'Claude Code 沒有送 Codex 對話的通道';
    const pushed=await notify.sendOnce(run,key,clip('（'+why+'，改用小秘書推播）\n'+body,3800));
    outcome={ok:pushed.ok===true,channel:'telegram',error:pushed.ok?null:(pushed.error||'push failed'),...(outcome?.error?{vedaError:outcome.error}:{})};
  }
  return outcome;
}
async function tell(run,state,found,{title,supervisorId,platform,sendToThread=null,now=Date.now()}){
  // The push key names what is told, so the same stall holding other questions or rows is pushed again even at the same
  // count (notify.sendOnce skips a key it has seen and reports the old push).
  const told=keys(found),named=crypto.createHash('sha256').update(JSON.stringify([...told].sort())).digest('hex').slice(0,16);
  const outcome=await toJay(run,text(found,{title,supervisorId,platform}),{sendToThread,key:'stall-'+found.since+'-'+named+'-'+(state.stallNotice?.attempts||0)});
  const same=state.stallNotice?.since===found.since;
  state.stallNotice={since:found.since,at:now,ok:outcome.ok,channel:outcome.channel,error:outcome.error||null,
    told:outcome.ok?[...new Set([...(same?state.stallNotice.told||[]:[]),...told])]:(same?state.stallNotice.told||[]:[]),
    attempts:outcome.ok?0:((same?state.stallNotice.attempts:0)||0)+1};
  fs.appendFileSync(path.join(run,LOG),JSON.stringify({at:new Date(now).toISOString(),since:new Date(found.since).toISOString(),
    keys:found.open.map(item=>item.key),...(found.crossLane?.length?{crossLane:found.crossLane.map(row=>row.key)}:{}),
    ...(found.waits?.length?{waits:found.waits.map(wait=>({key:wait.key,why:wait.why}))}:{}),stuck:found.stuck.length,...outcome})+'\n');
  return outcome;
}
module.exports={LOG,STALL_MS,check,due,text,tell,toJay,vedaThread,quietSince};
