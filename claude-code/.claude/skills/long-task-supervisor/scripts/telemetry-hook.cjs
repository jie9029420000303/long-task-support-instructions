'use strict';
// Call after durable writes. A collector failure must never make the caller retry
// a committed dispatch, verdict or deployment. Keep the review start recoverable.
const fs=require('node:fs'),path=require('node:path');
const entry=()=>path.basename(process.argv[1]||'');
// Append whole lines to a journal that a program reads back. A writer stopped mid-line leaves an unfinished last line,
// and the next record appended straight onto it made one line that was not JSON, which kept the cleanup check blocked
// with nothing the person could do (2026-12-18). Every record now starts on a line of its own, so the next record stays
// readable and the torn rest becomes a line of its own, which the readers report with its line number.
function append(file,text,options){
  let torn=false;
  try{
    const fd=fs.openSync(file,'r');
    try{const size=fs.fstatSync(fd).size,last=Buffer.alloc(1);torn=size>0&&fs.readSync(fd,last,0,1,size-1)===1&&last[0]!==10;}
    finally{fs.closeSync(fd);}
  }catch(error){if(error.code!=='ENOENT')throw error;}
  fs.appendFileSync(file,(torn?'\n':'')+text,options);
}
function retry(run,code){
  try{append(path.join(run,'telemetry-retry.jsonl'),JSON.stringify({at:new Date().toISOString(),code,entry:entry()})+'\n',{mode:0o600});}catch{}
}
function capture(run,options={},binding){
  if(!run||!path.isAbsolute(run))return;
  const file=path.join(run,'binding.json');
  if(!binding){
    if(!fs.existsSync(file))return;
    // An unreadable binding cannot tell whether this run is measured at all (workflowRevision 4), and a run before V4
    // must get no new file. The retry note goes to the measurement archive, outside every task folder.
    try{binding=JSON.parse(fs.readFileSync(file));}
    catch{
      try{
        const dir=require('./telemetry.cjs').archive({},run);
        fs.mkdirSync(dir,{recursive:true,mode:0o700});
        append(path.join(dir,'telemetry-retry.jsonl'),JSON.stringify({at:new Date().toISOString(),code:'binding',entry:entry(),
          task:require('./telemetry-store.cjs').sha(fs.realpathSync(run))})+'\n',{mode:0o600});
      }catch{}
      console.error('binding.json 讀不到，無法判斷這個任務要不要量測，這次不量測，原執行結果已保留。修好 binding.json 後，若是 workflowRevision 4 的任務，執行 node '+
        path.join(__dirname,'telemetry.cjs')+' collect --run '+run+' 補收，舊案不用處理。');
      return;
    }
  }
  try{
    if(binding?.workflowRevision!==4)return;
    record(run);
    if(options.reviewEventId)append(path.join(run,'review-starts.jsonl'),JSON.stringify({eventId:options.reviewEventId,at:new Date().toISOString()})+'\n',{mode:0o600});
    const result=require('./telemetry.cjs').collect(run,options);
    if(result?.conflicts?.length||Number(result?.conflicts)>0)console.error('量測紀錄有衝突，保留來源並執行 telemetry.cjs verify 核對。');
    return result;
  }catch(error){
    retry(run,error.code||'collection');
    console.error('量測未完成，保留原執行結果。用 telemetry.cjs collect 補收，勿重做剛才的操作。');
  }
}
let last;
function checkpoint(run,binding,state){
  if(binding?.workflowRevision!==4)return;
  const key=JSON.stringify([state.phase,state.pending?.id,state.eventQueue?.map(e=>e.id),Object.keys(state.resolved||{}).at(-1),state.instruction?.eventId]);
  if(last!==key&&capture(run,{},binding))last=key;
}
// Why each package that cannot start now waits, taken from the plan that gates reserve (waitKind). The plan lists every
// blocked package of a workflowRevision 4 run with the kind recorded on it (dispatch.md, for example external or user),
// and a ready package that lacks an action receipt or holds a reservation with its own reason, so that one is no idle seat.
function history(value,review,overrides){
  const blocked=review.blocked||[];
  return {eligible:review.eligible,free:review.capacity.free,
    blockedKinds:Object.fromEntries(blocked.map(b=>[b.id,b.waitKind])),
    blockedReasons:Object.fromEntries(blocked.map(b=>[b.id,b.reason])),
    verdicts:overrides.flatMap(p=>p.verdict?[p.verdict]:[])};
}
// The dispatch-history line. dispatch.cjs save() writes one with every snapshot, and record() writes one whenever what
// could start changes without a snapshot write. Runs before V4 keep their exact fields.
function line(run,binding,value,overrides,at,extra){
  const ids=list=>(list||[]).map(item=>item.id);
  // writer: which conversation wrote it (2026-11-22 a subagent's writes read as the mainline's in its own audit).
  const {thread,session}=require('./rework.cjs').caller();
  const stats=binding.workflowRevision===4?history(value,require('./dispatch-audit.cjs').planReview(value,binding,run),overrides):{};
  return {at,writer:{thread,session},...extra,...stats,planningRevision:value.planningRevision,activity:value.activity,
    capacity:value.capacity?.verified,ready:ids(value.packages.ready),inFlight:(value.packages.inFlight||[]).map(item=>({id:item.id,handle:item.handle})),blocked:ids(value.packages.blocked),
    openCriteria:require('./acceptance-audit.cjs').effectiveItems(run,value).filter(item=>!['PASS','EXCLUDED'].includes(item.status)).map(item=>item.id)};
}
// The plan on the last line, or null when that line is unfinished or unreadable. The new line then always goes in, on a
// line of its own (append), so a torn tail never stops the record.
function tail(file){
  const fd=fs.openSync(file,'r');
  try{
    const size=fs.fstatSync(fd).size;
    for(let n=Math.min(size,65536);n;n=Math.min(size,n*4)){
      const bytes=Buffer.alloc(n);fs.readSync(fd,bytes,0,n,size-n);
      if(bytes[n-1]!==10)return null;
      const start=n>1?bytes.lastIndexOf(10,n-2):-1;
      if(start>=0||n===size){const text=bytes.subarray(start+1,n-1).toString().trim();try{return text?JSON.parse(text):null;}catch{return null;}}
    }
    return null;
  }finally{fs.closeSync(fd);}
}
const comparable=row=>{if(!row)return null;const {at,writer,entry,verdicts,...rest}=row;return JSON.stringify(rest);};
// Seats, reservations and prerequisites also change without a snapshot write, for example by reserve, launch, cancel or
// release, an action receipt or another lane's claim. Before each collection, add a line to every lane whose plan differs
// from its last line. at is read before the state, so a change landing in between shows a moment early and never as
// stale state after its own reservation event. A lane without a snapshot history gets no line.
function record(run){
  try{
    for(const lane of require('./lanes.cjs').all(run)){
      try{
        const at=new Date().toISOString(),file=path.join(lane.run,'dispatch-history.jsonl');
        const binding=JSON.parse(fs.readFileSync(path.join(lane.run,'binding.json')));
        if(binding.workflowRevision!==4||!fs.existsSync(file))continue;
        const next=line(lane.run,binding,require('./dispatch-audit.cjs').readSnapshot(lane.run,binding),[],at,{entry:entry()});
        if(comparable(tail(file))!==comparable(next))append(file,JSON.stringify(next)+'\n');
      }catch(error){retry(lane.run,error.code||'dispatch_history');}
    }
  }catch(error){retry(run,error.code||'dispatch_history');}
}
module.exports={capture,checkpoint,line,append};
