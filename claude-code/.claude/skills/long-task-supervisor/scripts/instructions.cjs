'use strict';
// A supervisor instruction written as actions the program can check (v1.29.0). Before, any real event or snapshot update
// closed an instruction: at 12:22 on 2026-12-03 the WebRPA supervisor asked for B12 to be submitted first, no submission
// came, and the instruction had long been closed. With done, every action has to happen after the instruction was sent;
// at its deadline the clock's instruction_overdue applies as before. An instruction that cannot be put as these actions
// leaves done out and closes on activity as before.
//   {"submitted":["條文 ID",...]}   these criteria were submitted (a package's submission, or a lane_ready for their segment)
//   {"package":"工作包 ID","list":"returned"}   the package is in this list of the dispatch snapshot
//   {"file":"/絕對路徑"}   the file exists and was written after the instruction
//   {"smoke":"區段 ID"}   a smoke run of this segment was recorded (segment-tests.cjs record)
const fs=require('node:fs');
const path=require('node:path');
const LISTS=['ready','inFlight','returned','blocked','completed'];
const need=(ok,message)=>{if(!ok)throw Error(message);};
const text=value=>typeof value==='string'&&value.trim().length>0;
function validate(done){
  need(Array.isArray(done)&&done.length,'instruction.done 要列至少一個可核對的動作');
  for(const action of done){
    const keys=Object.keys(action||{}).sort().join(',');
    if(keys==='submitted')need(Array.isArray(action.submitted)&&action.submitted.length&&action.submitted.every(text),'done 的 submitted 要列條文 ID');
    else if(keys==='list,package')need(text(action.package)&&LISTS.includes(action.list),'done 的 package 要寫工作包 ID 與清單（'+LISTS.join('、')+'）');
    else if(keys==='file')need(path.isAbsolute(action.file||''),'done 的 file 要寫絕對路徑');
    else if(keys==='smoke')need(text(action.smoke),'done 的 smoke 要寫區段 ID');
    else need(false,'done 的動作只能是 {"submitted":[...]}、{"package":"...","list":"..."}、{"file":"..."}、{"smoke":"..."}：'+JSON.stringify(action));
  }
  return done;
}
const jsonl=file=>{try{return fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));}catch{return [];}};
// Whether every action happened after sentAt, read from the snapshot and the task's own records.
function met(run,instruction,snapshot){
  const lanes=require('./lanes.cjs'),since=instruction.sentAt,entries=Object.entries(snapshot?.packages||{}).flatMap(([list,items])=>(items||[]).map(item=>({list,item})));
  const received=require('./lane-delivery.cjs').receiptLookup(run);
  return instruction.done.every(action=>{
    if(action.submitted)return action.submitted.every(id=>received(id,since));
    if(action.package)return entries.some(({list,item})=>item.id===action.package&&list===action.list);
    if(action.file){try{return fs.statSync(action.file).mtimeMs>=since;}catch{return false;}}
    return jsonl(lanes.taskFile(run,'smoke-runs.jsonl')).some(row=>row.segment===action.smoke&&Date.parse(row.at)>=since);
  });
}
// V4 (R5L-3, R6L-1, R6L-2, R6L-5): a row in cross-lane-work.json waiting for this lane's receipt (its ruling on a shared
// review, or a handoff) has the reply's deadline. v1.33.0 sent every lane its own review and the reply became that lane's
// instruction (native-watch, supervise.cjs decision); V4 sends one review from main and each lane its row's notice once.
// The row's own state decides whether it is timed: a row is timed while it waits for the lane's receipt, whatever reply
// takes the lane's instruction meanwhile (A6 took a row once, and a later reply dropped it for good). Each wake is written
// on the row as overdue {misses, at}, where the run page and the monitoring center read the rows. The reply of the same
// event is the same ruling and shares the row's wakes. The second wake comes a full deadline after the first, so a
// reroute has time to work.
function describe(row){
  // A handoff's receipt carries the version and this step's new evidence, as the receiving lane's notice asks.
  const receive=row.handoff?'receive，內容 {"key":"'+row.key+'","operation":"receive","commit":"'+row.commit+'","evidence":["這一步新原件的絕對路徑"]}':'receive（key '+row.key+'）';
  return {eventId:row.eventId||null,what:(require('./lane-coordination.cjs').label(row)+'：'+(row.instruction||row.reason||'')).replace(/\s+/g,' ').slice(0,200),
    doneWhen:row.owner+' 線在自己的對話用 supervise.cjs cross-lane 登記 '+receive};
}
const HANDLING=['第一次逾時：監督改道，例如交子代理、拆小或換做法','第二次逾時：監督自行處理（改派子代理、拆小或接手判定），不通知使用者。跨線待辦在這次叫醒後再過 10 分鐘仍在等接手線登記收到，而且整個任務停住時，背景程式會通知 Jay'];
// A row is timed while it waits for its lane's receipt (above). R5L-5: one the clock has woken the supervisor about twice,
// the last wake (item.misses<2 below), wakes nobody again; the whole-task stall check (stall.cjs) tells Jay of it once
// the task has stopped behind it.
const timed=row=>Boolean(row.disposition||row.handoff)&&row.state==='assigned';
const spent=row=>timed(row)&&(row.overdue?.misses||0)>=2;
// One clock round of a lane's instruction deadlines (supervisor-clock.cjs, claude-watch.cjs): the overdue notice or null.
// since(t) is the awake time from t; paused holds the notice while Jay's approval or a usage limit is awaited. Older runs
// keep v1.33.0: one instruction, both wakes counted from its send.
function overdue(run,binding,state,snapshot,since,paused){
  const v4=binding.workflowVersion===11&&binding.workflowRevision===4,deadline=require('./guard.cjs').INSTRUCTION_DEADLINE_MS;
  const due=(item,start)=>v4&&item.misses?since(item.wokeAt)>=(item.deadlineMs||deadline):since(start)>=(item.deadlineMs||deadline)*((item.misses||0)+1);
  const wake=(item,start,about)=>{
    item.misses=(item.misses||0)+1;item.wokeAt=Date.now();
    return {eventId:about.eventId,what:about.what,doneWhen:about.doneWhen,minutes:Math.round(since(start)/60000),misses:item.misses,handling:HANDLING[item.misses>=2?1:0]};
  };
  let notice=null,sent=state.instruction;
  // An instruction that woke before its wake time was kept (a run upgraded from an earlier V4 build) counts from now.
  if(v4&&sent?.misses&&!Number.isFinite(sent.wokeAt))sent.wokeAt=Date.now();
  if(sent&&acted(run,sent,state,snapshot))state.instruction=sent=null;
  else if(sent&&!paused&&due(sent,sent.sentAt)){notice=wake(sent,sent.sentAt,sent);if(sent.misses>=2)state.instruction=null;}
  if(!v4)return notice;
  const coord=require('./lane-coordination.cjs'),lane=require('./lanes.cjs').laneOf(run)?.id||'main';
  for(const row of coord.pending(run,lane).filter(timed)){
    const item={misses:row.overdue?.misses||0,wokeAt:Date.parse(row.overdue?.at)},start=Date.parse(row.updates.at(-1)?.at||row.createdAt)||Date.now();
    if(sent?.eventId&&sent.eventId===row.eventId){
      if((sent.misses||0)>item.misses)coord.woke(run,row.key,Object.assign(item,{misses:sent.misses,wokeAt:sent.wokeAt}));
      if(state.instruction===sent)continue;
    }
    if(!notice&&!paused&&item.misses<2&&due(item,start)){notice=wake(item,start,describe(row));coord.woke(run,row.key,item);}
  }
  return notice;
}
// Closed: by its actions when it has them, otherwise by any real event or snapshot update after it was sent.
function acted(run,instruction,state,snapshot){
  return instruction.done?met(run,instruction,snapshot):(state.lastRealEventAt||0)>instruction.sentAt||Date.parse(snapshot?.updatedAt)>instruction.sentAt;
}
module.exports={validate,met,acted,overdue,describe,spent};
