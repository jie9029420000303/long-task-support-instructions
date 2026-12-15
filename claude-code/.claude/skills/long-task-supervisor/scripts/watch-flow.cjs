'use strict';
// Delivery is durable: do not drop accumulated observations on a restart, failed
// send or obsolete review. Acknowledgement is the corresponding saved ruling.
const fs=require('node:fs'),path=require('node:path');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
function defer(state,event){
  if(event.kind!=='progress_review'||!event.reasons?.length||
    event.reasons.some(k=>!['wait_changed','no_event_hour'].includes(k)))return false;
  if(event.needsSupervisor||event.authorization||event.pendingDecision||event.permission||event.protocolError||event.autoContinueRepeat||event.allBlocked||event.instructionOverdue||
    event.parallelTestReview||event.idleWithWork||state.eventQueue?.length||
    Object.keys(event.unconfirmedDeliveries||{}).length||
    ['overdue','baselineMissing','processStalled','executorBlocked','failedCommands','resourceUnderused'].some(k=>event[k]?.length))return false;
  if(event.reasons.includes('wait_changed')){
    const w=state.waitReleased;
    if(!w||w.kind==='user_approval'||!w.reasons?.includes('condition_changed')||
      w.reasons.some(r=>!['condition_changed','executor_activity'].includes(r))||!w.sources?.length)return false;
    // Only positively identifiable unfinished work can wait for a later review.
    try{
      const rows=w.sources.flatMap(file=>{const x=read(file);return Array.isArray(x)?x:Array.isArray(x?.items)?x.items:[x];});
      if(!rows.every(r=>typeof r?.status==='string')||!rows.some(r=>/^(pending|running|in_progress|waiting|queued|在途|待處理|執行中)$/i.test(r.status)))return false;
    }catch{return false;}
  }
  const queue=state.deferredReviews||=[];
  if(!queue.some(r=>r.id===event.id))queue.push({...event,...(event.reasons.includes('wait_changed')?{release:state.waitReleased}:{})});
  state.lastProgressReviewAt=Date.now();
  return true;
}
// Do not mutate an event. Both bridges sign it before the supervisor sees it.
function bundle(state){
  const q=state.deferredReviews;
  if(!q?.length)return;
  const ack=state.resolved?.[state.deferredOwner];
  if(ack?.decision){
    const ids=new Set(state.bundledIds||[]);
    ack.deferredReviews=q.filter(r=>ids.has(r.id));
    state.deferredReviews=q.filter(r=>!ids.has(r.id));
    delete state.deferredOwner;delete state.bundledIds;
  }
  if(state.pending&&state.deferredReviews.length){
    state.deferredOwner=state.pending.id;state.bundledIds=state.deferredReviews.map(x=>x.id);
  }
}
function context(state){
  return state.deferredReviews?.length?{deferredReviews:state.deferredReviews.map(r=>({id:r.id,reasons:r.reasons,release:r.release,noEventHour:r.noEventHour,at:r.at}))}:{};
}
function validateClose(c){
  if(!c||!['working','waiting','closed'].includes(c.status)||!Array.isArray(c.todo)||!Array.isArray(c.handoffs)||
    !c.handoffs.every(h=>h?.item&&h.to&&h.receipt)||!c.evidence)throw Error('裁決須附 laneClose 狀態、證據、待辦與移交去向及回執');
}
function closed(run,binding,state,event){
  if(event.kind!=='progress'||event.needsSupervisor||event.newAssignment||event.protocolError||event.autoContinueRepeat||
    state.eventQueue?.length||state.pending||state.checkedWait||state.progressWait||!state.resolved)return false;
  const last=Object.values(state.resolved).reverse().find(r=>r.decision);
  const c=last?.decision.laneClose;
  if(c?.status!=='closed'||last.decision.disposition==='reject'||c.todo?.length)return false;
  try{
    validateClose(c);
    const file=path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json'),s=read(file);
    if(!s.packages||!Number.isFinite(Date.parse(s.updatedAt))||!s.acceptance?.items?.length||!Number.isFinite(Date.parse(last.resolvedAt))||
      Date.parse(s.updatedAt)>Date.parse(last.resolvedAt))return false;
    if(['ready','inFlight','blocked'].some(k=>s.packages[k]?.length)||s.packages.returned?.some(p=>!p.integrated))return false;
    const relevant=binding.lane?(require('./segments.cjs').read(run)||[]).filter(x=>x.lane===binding.lane.id).flatMap(x=>x.criteria):s.acceptance.items.map(x=>x.id);
    const checked=require('./acceptance-audit.cjs').effectiveItems(run,s);
    if(!relevant.length||!relevant.every(id=>['PASS','EXCLUDED'].includes(checked.find(x=>x.id===id)?.status)||
      c.handoffs.some(h=>h.criterionId===id&&h.to!==binding.lane?.id)))return false;
    return true;
  }catch{return false;}
}
module.exports={defer,bundle,context,validateClose,closed};
