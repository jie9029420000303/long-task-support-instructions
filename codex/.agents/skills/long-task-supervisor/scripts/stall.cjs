#!/usr/bin/env node
// The whole task is stalled when nothing on the executor's side has moved for 10 minutes (the executor, its subagents and
// the test processes it runs), it is not waiting on an outside result, no work package is ready, and the pending ledger
// holds questions for Jay. Then the watcher tells Veda's background thread once, with every open question and a link to
// the supervisor chat; Jay answers there (Jay 2026-11-29「我最怕的事情就是它整個停住，沒有繼續推進，所以它只有整個停住了
// 才要通知我」, day and night alike). 11/29 22:12 workspace E stopped on an approval gate and Jay found it at 23:19: the
// question waited for Veda's 07:00 summary because question pushes are off. The same stall is told once; a question added
// while it lasts is told again with the whole list. When the executor's side moves, the next stall counts afresh.
'use strict';
const fs=require('node:fs'),path=require('node:path');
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
function check(run,binding,state,{now=Date.now(),paused=false}={}){
  const lanes=require('./lanes.cjs'),sched=require('./lane-schedule.cjs');
  if(paused||binding.lane||sched.holds(run))return null;
  let open;try{open=questions.load(run).items.filter(item=>item.status==='open');}catch{return null;}
  if(!open.length)return null;
  const all=lanes.all(run);
  if(all.length>1){
    const ready=lanes.readySegments(run);
    if((ready.free>0&&ready.segments.length)||require('./lane-coordination.cjs').open(run).length)return null;
  }
  let since=0;const stuck=[];
  for(const lane of all){
    if(lane.id!=='main'&&fs.existsSync(path.join(lane.run,'STOP'))&&!lane.seat?.requests?.length)continue;
    const local=lane.id==='main'?state:readRecord(lane.run,'daemon-state.json');
    const bind=lane.id==='main'?binding:readRecord(lane.run,'binding.json');
    if(!local||!bind||local.pending||local.inflight||local.eventQueue?.length||['accepted','stopped','error'].includes(local.phase)||executorBusy(local)||lane.seat?.state==='reserved'||lane.seat?.requests?.length)return null;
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
    if(!blocked.length&&local.checkedWait?.kind!=='user_approval')return null;
    if(sched.activeWorker(bind))return null;
    for(const item of blocked){
      const reason=item.waitFor||item.blockedReason||'';
      const linked=open.some(q=>q.key===item.pendingKey||item.pendingKeys?.includes(q.key));
      if(!linked&&local.checkedWait?.kind!=='user_approval'&&(!/(Jay|使用者|人工核准|真人)/i.test(reason)||item.kind==='external'))return null;
      stuck.push((lane.id==='main'?'':lane.id+'／')+item.id+(reason?'：'+clip(reason,120):''));
    }
  }
  return {since,open,stuck};
}
// Whether this stall still has to be told: a new stall, a question not yet told, or a failed notice due again.
function due(state,found,now=Date.now()){
  const record=state.stallNotice;
  if(!record||record.since!==found.since)return true;
  const told=new Set(record.told||[]);
  if(!found.open.some(item=>!told.has(item.key)))return false;
  return record.ok!==false||now-(record.at||0)>=RETRY_MS();
}
function text(found,{title,supervisorId,platform='codex'}){
  const name='『'+(title||'監督對話')+'』';
  const where=platform==='codex'?'codex://threads/'+supervisorId:'Claude Code 監督對話（session '+supervisorId+'）';
  const blocks=found.open.map((item,index)=>[(index+1)+'. '+clip(item.ask,600),'建議：'+clip(item.recommend,300),'原因／影響：'+clip(item.why,300),
    ...(item.options?.length?['選項：'+item.options.map(option=>clip(option,120)).join('／')]:[])].join('\n'));
  return ['【開發任務停住，等 Jay 回答】'+name,
    '監督對話：'+where,
    '從 '+clock(found.since)+' 起停住：執行端與子代理都沒有可以繼續做的工作，剩下的都在等 Jay 回答。',
    '卡住的工作：'+(found.stuck.length?found.stuck.slice(0,8).join('；')+(found.stuck.length>8?'；另有 '+(found.stuck.length-8)+' 項':''):'（派工快照沒有列出）'),
    '未決題 '+found.open.length+' 題：',...blocks,
    'Jay 點上面的連結，直接在監督對話回答，例如「1 照建議、2 選 B」。'].join('\n\n');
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
  const outcome=await toJay(run,text(found,{title,supervisorId,platform}),{sendToThread,key:'stall-'+found.since+'-'+found.open.length+'-'+(state.stallNotice?.attempts||0)});
  const same=state.stallNotice?.since===found.since;
  state.stallNotice={since:found.since,at:now,ok:outcome.ok,channel:outcome.channel,error:outcome.error||null,
    told:outcome.ok?[...new Set([...(same?state.stallNotice.told||[]:[]),...found.open.map(item=>item.key)])]:(same?state.stallNotice.told||[]:[]),
    attempts:outcome.ok?0:((same?state.stallNotice.attempts:0)||0)+1};
  fs.appendFileSync(path.join(run,LOG),JSON.stringify({at:new Date(now).toISOString(),since:new Date(found.since).toISOString(),
    keys:found.open.map(item=>item.key),stuck:found.stuck.length,...outcome})+'\n');
  return outcome;
}
module.exports={LOG,check,due,text,tell,toJay,vedaThread,quietSince};
