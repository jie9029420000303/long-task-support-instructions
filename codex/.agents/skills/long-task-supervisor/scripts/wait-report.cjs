// A resource owns its deadline. A waiting event owns only a check-in; checking never calls the resource.
'use strict';
const fs=require('node:fs'),path=require('node:path');
const MAX=120*60000;
function plan(binding,event,inspection,now=Date.now()){
  if(binding.workflowRevision!==4||event.kind!=='waiting'||!(event.waitMinutes>0))return null;
  const refs=event.waitFor||[];
  const timed=inspection.sources.filter(s=>s.kind==='resource'&&s.wait&&
    (refs.length===0||refs.some(ref=>ref?.ledger===s.path&&ref.id===s.id)));
  const check=timed.filter(s=>!s.ready).sort((a,b)=>Date.parse(a.wait.deadline)-Date.parse(b.wait.deadline))[0]||timed[0];
  if(!check)return null;
  const {startedAt,deadline,checkId,timeoutSeconds}=check.wait;
  const from=Date.parse(startedAt),to=Date.parse(deadline);
  if(!/^[0-9a-f]{32}$/.test(checkId)||!(to>from)||!(timeoutSeconds>0)||Math.abs(to-from-timeoutSeconds*1000)>1)return null;
  // Anchor even a delayed or repeated declaration to the original grid, never now + another full timeout.
  const span=Math.min(MAX,event.waitMinutes*60000);
  const index=Math.max(0,Math.floor((Math.min(now,to-1)-from)/span));
  const until=Math.min(to,from+(index+1)*span);
  return {checkId,startedAt,deadline,identity:check.identity,span,until,index,waitMinutes:Math.ceil((until-from-index*span)/60000)};
}
function register(binding,event,inspection,now=Date.now()){
  const report=plan(binding,event,inspection,now);
  if(report){
    event.waitMinutes=report.waitMinutes;
    event.resourceWait=report;
  }
  return report;
}
// Existing completion inspection drives check-ins on both platforms. Persist the observation once, even if two
// watchers inspect it. A missing source or a substituted deadline must not look like success.
function advance(run,wait,inspection,now=Date.now()){
  const previous=wait?.report||wait?.event?.resourceWait;
  if(!previous||now<previous.until||inspection.blocked)return false;
  const source=inspection.sources.find(s=>s.identity===previous.identity);
  if(source?.ready)return false;
  const deadline=Date.parse(previous.deadline);
  const valid=source?.wait?.checkId===previous.checkId&&source.wait.deadline===previous.deadline&&source.wait.startedAt===previous.startedAt;
  const next=valid&&now<deadline?plan({workflowRevision:4},{kind:'waiting',waitMinutes:previous.span/60000}, {sources:[source]},now):null;
  const entry={at:new Date(now).toISOString(),checkId:previous.checkId,resourceDeadline:previous.deadline,
    checkedThrough:new Date(previous.until).toISOString(),status:next?'running':valid?'deadline':'source_changed',
    nextCheck:next?new Date(next.until).toISOString():null,waitMinutes:next?.waitMinutes??null};
  const file=path.join(run,'wait-report-'+previous.checkId+'-'+previous.until+'.json');
  try{fs.writeFileSync(file,JSON.stringify(entry)+'\n',{flag:'wx',mode:0o600});}
  catch(error){if(error.code!=='EEXIST')throw error;}
  if(next){wait.report=next;wait.deadline=next.until;}
  else wait.diagnose=true;
  return true;
}
module.exports={plan,register,advance};
