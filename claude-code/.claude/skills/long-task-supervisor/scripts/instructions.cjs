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
  const owner=new Map((require('./segments.cjs').read(run)||[]).flatMap(segment=>segment.criteria.map(id=>[id,segment.id])));
  const handoffs=jsonl(lanes.taskFile(run,'lane-handoffs.jsonl')).filter(row=>Date.parse(row.at)>=since);
  return instruction.done.every(action=>{
    if(action.submitted)return action.submitted.every(id=>entries.some(({item})=>(item.acceptanceIds||[]).includes(id)&&Date.parse(item.submittedAt)>=since)||
      handoffs.some(row=>row.segment===owner.get(id)));
    if(action.package)return entries.some(({list,item})=>item.id===action.package&&list===action.list);
    if(action.file){try{return fs.statSync(action.file).mtimeMs>=since;}catch{return false;}}
    return jsonl(lanes.taskFile(run,'smoke-runs.jsonl')).some(row=>row.segment===action.smoke&&Date.parse(row.at)>=since);
  });
}
// Closed: by its actions when it has them, otherwise by any real event or snapshot update after it was sent.
function acted(run,instruction,state,snapshot){
  return instruction.done?met(run,instruction,snapshot):(state.lastRealEventAt||0)>instruction.sentAt||Date.parse(snapshot?.updatedAt)>instruction.sentAt;
}
module.exports={validate,met,acted};
