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
const statuses=['working','waiting','closed'],handoffKeys=['item','to','receipt'];
const closeFormat='laneClose {status ('+statuses.join('/')+'),todo:[],handoffs:[{'+handoffKeys.join(',')+',criterionId}],evidence}。closed 須清空待辦，每筆移交附去向和回執，回執填回執檔的絕對路徑或送訊的訊息識別。';
// A value holds something: a non-blank string, a non-empty array of such values or a non-empty object.
const present=v=>typeof v==='string'?Boolean(v.trim()):Array.isArray(v)?v.length>0&&v.every(present):v&&typeof v==='object'&&Object.keys(v).length>0;
const kind=v=>v===undefined?'未填':v===null?'null':Array.isArray(v)?(v.length?'陣列':'空陣列'):typeof v==='string'?(v.trim()?'字串':'空白字串'):
  typeof v==='object'?(Object.keys(v).length?'物件':'空物件'):typeof v;
function draft(run,id,platform){
  if(typeof id!=='string'||!/^[a-zA-Z0-9_-]+$/.test(id))throw Error('Invalid event id');
  return path.resolve(run,(platform==='codex'?'draft-decision-':'decision-')+id+'.json');
}
function guide(run,event,platform){
  const decisionPath=draft(run,event.id,platform),submission=event.kind==='submission';
  const dispositions=event.kind==='progress_review'?['reply','observe']:['reply','observe','needs_user','reject',...(submission?['accept']:[])];
  // A shared review of several lanes names the lanes each criterion's ruling must cover (V4, R5L-1).
  let binding={};try{binding=read(path.join(run,'binding.json'));}catch{}
  const shared=binding.workflowVersion===11&&binding.workflowRevision===4?require('./lane-coordination.cjs').required(run,event):[];
  const decisionGuide='本事件草稿 '+decisionPath+'。填 eventId、disposition ('+dispositions.join('/')+') 和 '+closeFormat+
    (submission?'分段採認用 reply，附 reply 及 packageRulings [{id,accepted,failed,remaining}]。全案完成才用 accept，附同版全部條文 results 與真人驗收 humanQA。':'')+
    (shared.length?require('./lane-coordination.cjs').instructions(shared):'');
  return {decisionPath,decisionGuide,dispositions};
}
function checkDraft(run,event,platform,file){
  const expected=draft(run,event.id,platform);
  if(file!==expected||!fs.existsSync(file)||!fs.lstatSync(file).isFile())
    throw Error('Use the new isolated draft path from context. 請核對本事件原件後寫入 '+expected);
}
// Every format gap of a laneClose in one message, then the work a closed lane still lists (V4 N10). [] when none.
// A decision and a lane's close read the same answer.
function closeProblems(c){
  if(!c||typeof c!=='object'||Array.isArray(c))return ['裁決須附 '+closeFormat+' 這次要補：laneClose 須為物件，收到 '+kind(c)];
  const gaps=[];
  if(!statuses.includes(c.status))gaps.push('status 填 '+statuses.join('、')+' 其中一個，收到 '+(typeof c.status==='string'?JSON.stringify(c.status):kind(c.status)));
  if(!Array.isArray(c.todo))gaps.push('todo 須為陣列，沒有待辦填 []，收到 '+kind(c.todo));
  if(!Array.isArray(c.handoffs))gaps.push('handoffs 須為陣列，沒有移交填 []，收到 '+kind(c.handoffs));
  else c.handoffs.forEach((h,i)=>{
    const lack=handoffKeys.filter(k=>!present(h?.[k]));
    if(lack.length)gaps.push('第 '+(i+1)+' 筆移交缺 '+lack.join('、'));
  });
  if(!present(c.evidence))gaps.push('evidence 要填結案依據，收到 '+kind(c.evidence));
  return [...(gaps.length?['裁決須附 '+closeFormat+' 這次要補：'+gaps.join('，')]:[]),
    ...(c.status==='closed'&&Array.isArray(c.todo)&&c.todo.length?['尚有執行線待辦，不能結案。'+closeFormat]:[])];
}
function validateClose(c){
  const problems=closeProblems(c);
  if(problems.length)throw Error(problems.join(' '));
}
const strings=v=>typeof v==='string'?[v.trim()]:Array.isArray(v)?v.flatMap(strings):v&&typeof v==='object'?Object.values(v).flatMap(strings):[];
// What a V4 laneClose points at (V4 N11), checked when the decision is made. An evidence string that starts with / is a
// file and must exist. Other evidence is a note. A receipt that starts with / is a receipt file and must exist. Any other
// receipt is the identifier of the message that carried the handoff and has no spaces. Each handoff names the criterion
// it moves, which a lane's close reads. [] when all hold.
function closeContent(c){
  if(!c||typeof c!=='object'||Array.isArray(c))return [];
  const problems=[];
  const missing=strings(c.evidence).filter(v=>v.startsWith('/')&&!fs.existsSync(v));
  if(missing.length)problems.push('laneClose.evidence 的 '+missing.join('、')+' 不存在：以 / 開頭的 evidence 當作檔案路徑核對，請改成存在的原件路徑，說明文字不要以 / 開頭');
  (Array.isArray(c.handoffs)?c.handoffs:[]).forEach((h,i)=>{
    const where='laneClose 第 '+(i+1)+' 筆移交';
    if(!h||typeof h!=='object')return;
    if(typeof h.receipt==='string'&&h.receipt.trim()){
      const receipt=h.receipt.trim();
      if(receipt.startsWith('/')){if(!fs.existsSync(receipt))problems.push(where+'的回執檔 '+receipt+' 不存在：回執檔填存在的絕對路徑，送訊的移交填送訊回報的訊息識別');}
      else if(/\s/.test(receipt))problems.push(where+'的 receipt「'+receipt+'」不是回執檔路徑，也不像訊息識別：回執檔填 / 開頭的絕對路徑，送訊的移交填送訊回報的訊息識別（不含空白）');
    }else if(h.receipt!==undefined&&present(h.receipt))problems.push(where+'的 receipt 要填字串：回執檔的絕對路徑，或送訊回報的訊息識別，收到 '+kind(h.receipt));
    if(!(typeof h.criterionId==='string'&&h.criterionId.trim()))problems.push(where+'缺 criterionId：填這筆移交承接的驗收條文 ID');
  });
  return problems;
}
// The files closeContent checks, with what each held when the watcher checked them last, just before it sent the answer:
// a sha256, or null for a folder. After the send nothing checks them again, so this record is what the ruling stood on.
function closeHashes(c){
  if(!c||typeof c!=='object'||Array.isArray(c))return [];
  const receipts=(Array.isArray(c.handoffs)?c.handoffs:[]).flatMap(h=>typeof h?.receipt==='string'?[h.receipt.trim()]:[]);
  return [...new Set([...strings(c.evidence),...receipts].filter(v=>v.startsWith('/')))].map(file=>{
    let sha256=null;
    try{if(fs.statSync(file).isFile())sha256=require('./guard.cjs').hash(file);}catch{}
    return {path:file,sha256};
  });
}
function unfinished(packages){return !packages||['ready','inFlight','blocked'].some(k=>packages[k]?.length)||packages.returned?.some(p=>!p.integrated);}
// A progress report or a turn that ends with no event (unmarked_final, V4 S4-3) after the supervisor closed the lane
// with nothing left in the program's own records: the watcher only records it.
function closed(run,binding,state,event){
  if(!['progress','unmarked_final'].includes(event.kind)||event.needsSupervisor||event.newAssignment||event.protocolError||event.autoContinueRepeat)return false;
  return laneClosed(run,binding,state);
}
// The lane half of closed(), also used where no executor event is involved: a finished result after the lane closed
// is only recorded, never sent to the executor (A7-N2).
function laneClosed(run,binding,state){
  if(state.eventQueue?.length||state.pending||state.checkedWait||state.progressWait||!state.resolved)return false;
  const last=Object.values(state.resolved).reverse().find(r=>r.decision);
  const c=last?.decision.laneClose;
  if(c?.status!=='closed'||last.decision.disposition==='reject'||c.todo?.length)return false;
  try{
    validateClose(c);
    const file=path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json'),s=read(file);
    if(!s.packages||!Number.isFinite(Date.parse(s.updatedAt))||!s.acceptance?.items?.length||!Number.isFinite(Date.parse(last.resolvedAt))||
      Date.parse(s.updatedAt)>Date.parse(last.resolvedAt))return false;
    if(unfinished(s.packages))return false;
    const relevant=binding.lane?(require('./segments.cjs').read(run)||[]).filter(x=>x.lane===binding.lane.id).flatMap(x=>x.criteria):s.acceptance.items.map(x=>x.id);
    const checked=require('./acceptance-audit.cjs').effectiveItems(run,s);
    if(!relevant.length||!relevant.every(id=>['PASS','EXCLUDED'].includes(checked.find(x=>x.id===id)?.status)||
      c.handoffs.some(h=>h.criterionId===id&&h.to!==binding.lane?.id)))return false;
    return true;
  }catch{return false;}
}
module.exports={unfinished,draft,guide,checkDraft,defer,bundle,context,validateClose,closeProblems,closeContent,closeHashes,closed,laneClosed};
