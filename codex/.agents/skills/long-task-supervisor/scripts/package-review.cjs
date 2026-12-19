// Keep each answer tied to its assignment and each ruling tied to the submitted revision.
const fs = require('node:fs');
const path = require('node:path');
const {need, hash, read} = require('./guard.cjs');
const scope = require('./submission-review.cjs');
const text = value => typeof value === 'string' && Boolean(value.trim());
const strings = values => Array.isArray(values) && values.every(text) && new Set(values).size === values.length;
const fileExists = file => text(file) && path.isAbsolute(file) && fs.statSync(file,{throwIfNoEntry:false})?.isFile();

function checkAnswers(item, list) {
  if (!item.questions) return;
  need(strings(item.questions) && item.questions.length, item.id+' needs distinct assigned questions');
  if (!['completed','returned'].includes(list)) return;
  const answers=item.answers;
  need(Array.isArray(answers) && answers.length===item.questions.length, item.id+' needs one answer per original question');
  for (const question of item.questions) {
    const rows=answers.filter(row=>row?.question===question);
    need(rows.length===1 && text(rows[0].finding), 'Missing or duplicate answer: '+question);
    const row=rows[0];
    need(Array.isArray(row.evidence) && row.evidence.length && row.evidence.every(fileExists), 'Each answer needs an existing evidence file: '+question);
    need(row.gap===undefined || typeof row.gap==='boolean', 'gap must be boolean');
    need(!row.gap || (list==='returned' && !item.integrated), 'Unresolved question cannot be integrated: '+question);
  }
}

function entries(snapshot) {
  return Object.entries(snapshot?.packages||{}).flatMap(([list,items])=>items.map(item=>({list,item})));
}
function validateSnapshot(value, previous, run, binding) {
  const before=new Map(entries(previous).map(({item})=>[item.id,item]));
  for(const {item,list} of entries(value)){
    const old=before.get(item.id);
    if(old?.components)need(Array.isArray(item.components) && item.components.length,'Deployment components missing: '+item.id);
    if(item.components && ['ready','inFlight'].includes(list))need(item.deployment && item.components.every(name=>item.deployment.some(row=>row.component===name)), 'Deployment target missing: '+item.id);
    if(item.deployment)need(Array.isArray(item.deployment) && item.deployment.length &&
      item.deployment.every(row=>row && ['component','runtime','identity','dependencies','configuration','verify'].every(key=>text(row[key])) && fileExists(row.source)),
      'Deployment needs the component, runtime, identity, dependencies, configuration, target verification and a source file: '+item.id);
    if(old?.questions) need(JSON.stringify(old.questions)===JSON.stringify(item.questions), 'Original assigned questions changed: '+item.id);
    if(item.deliveryIds!==undefined)need(strings(item.deliveryIds)&&item.deliveryIds.every(id=>item.acceptanceIds?.includes(id)),item.id+'：主責條文 deliveryIds 必須列在驗收條目內');
    checkAnswers(item,list);
    before.delete(item.id);
    const newRulings=(item.appliedRulings||[]).filter(row=>!old?.appliedRulings?.some(r=>r.eventId===row.eventId));
    for(const row of newRulings){
      const verified=delivered(run,binding,item.id,row);
      const current=old?.submission?.revision===row.revision&&old.submission.manifest===verified.event.manifest;
      const older=scope.registered(run,verified.event)?.review.packageCriteria?.[item.id];
      need((current||older?.length&&row.historical===true) &&
        ['accepted','failed','remaining'].every(k=>JSON.stringify(row[k]||[])===JSON.stringify(verified.row[k]||[])),'Unverified or superseded package ruling: '+item.id);
      if(current)need(!open(row) || list!=='completed','Partial acceptance cannot close the package');
    }
    if(item.submission && JSON.stringify(old?.submission)!==JSON.stringify(item.submission)){
      const {revision,manifest}=item.submission;
      need(fileExists(manifest) && 'sha256:'+hash(manifest)===revision,'Submission must match its immutable manifest');
    }
    need(!item.submission || list!=='completed', 'A package awaiting a ruling cannot close');
    if(old?.submission && !item.submission) need(item.appliedRulings?.some(r=>r.revision===old.submission.revision),'Resolve the submitted revision before clearing it');
    for(const prior of old?.appliedRulings||[]) need(item.appliedRulings?.some(r=>JSON.stringify(r)===JSON.stringify(prior)), 'Applied ruling disappeared: '+item.id);
  }
  for(const item of before.values())need(!item.submission && !item.answers?.some(r=>r.gap),'Resolve open evidence or submission before removing '+item.id);
}
// A ruling with failed or remaining criteria leaves the package open.
const open=row=>Boolean(row.remaining.length||(row.failed||[]).length);
function delivered(run,binding,id,{eventId,revision}){
  let event,rows;
  if(require('./guard.cjs').packageReview){
    const commit=require('./decision-commit.cjs'),entry=commit.readSnapshot(run,eventId);
    need(entry && entry.contractSha256===binding.contractSha256, 'No committed ruling for this contract');
    event=read(path.join(run,'review-event-'+eventId+'.json'));
    const digest=value=>require('node:crypto').createHash('sha256').update(value).digest('hex');
    const mismatch='Ruling delivery or revision mismatch：',report='不要重送答覆或另交裁決，把這段訊息回報監督，由監督讀回送達紀錄對帳。';
    need(entry.eventSha256===digest(JSON.stringify(event)) && event.revision===revision, mismatch+'這次 collect 帶的 ruling 和監督裁決的那次送審對不上。'+
      '照監督答覆附的 ruling（eventId、revision）原樣填入結果檔再執行，原樣填入仍被擋時把這段訊息回報監督，不要自行改寫裁決。');
    // The receipt keeps the hash of the reply the watcher sent: the one it validated (decision-commit sentDecision).
    const receiptFile=path.join(run,'receipt-answer-'+eventId+'.json'),stateFile=path.join(run,'daemon-state.json');
    const receipt=fs.existsSync(receiptFile)?read(receiptFile):null,state=fs.existsSync(stateFile)?read(stateFile):{};
    const wait='稍候再用同一份結果檔重跑 collect。一直被擋時回報監督，由監督執行 status 確認背景監看還在執行，停了就照 status 回傳的 '+
      'watch.restartCommand 重啟，它會用已提交的裁決完成套用。';
    need(receipt?.confirmed===true, mismatch+'監看還沒確認這筆答覆已送達（'+path.basename(receiptFile)+' 不存在或尚未確認）。'+wait);
    need(receipt.key==='answer-'+eventId && receipt.target===binding.executorId, mismatch+'送達紀錄不是這個執行對話收到的這筆答覆。'+report);
    const sent=commit.sentDecision(entry,state),same=typeof sent?.reply==='string' && receipt.promptSha256===digest(sent.reply);
    need(same || state.pending?.id!==eventId, mismatch+'答覆已送達，監看還在套用這筆裁決，處理紀錄還沒寫完。'+wait);
    need(same, mismatch+'送達紀錄裡的答覆和監督提交的裁決對不上。'+report);
    rows=entry.decision.packageRulings;
  }else{
    const state=read(path.join(run,'daemon-state.json')),entry=state.resolved?.[eventId];
    need(entry?.event?.revision===revision && entry.decision?.eventId===eventId && entry.decisionSha256 &&
      entry.decision.delivery?.marker==='LONG_TASK_DELIVERY:'+eventId && !state.unconfirmedDeliveries?.[eventId],
      '尚無本版已實收的監督裁決');
    event=entry.event;
    rows=entry.decision.packageRulings;
  }
  const row=Array.isArray(rows) && rows.find(r=>r.id===id);
  need(row && strings(row.accepted) && strings(row.remaining) && strings(row.failed||[]) && new Set([...row.accepted,...row.remaining,...(row.failed||[])]).size===
    row.accepted.length+row.remaining.length+(row.failed||[]).length, '監督這筆裁決沒有 '+id+' 的逐包裁決：照裁決回覆的內容另起工作或重新送審，不要用 collect 套用這筆裁決');
  return {row,event};
}
function apply(run,binding,id,before,result){
  const {eventId,revision}=result.ruling;
  const {row,event}=delivered(run,binding,id,result.ruling);
  // Replaying an acknowledged delivery must not roll back a later stage or reapply acceptance updates.
  if(before.appliedRulings?.some(r=>r.eventId===eventId && r.revision===revision)){
    const snapshot=read(path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json'));
    const committed=entries(snapshot).find(entry=>entry.item.id===id)?.item;
    result.state=before;result.replayed=true;
    if(committed?.appliedRulings?.some(r=>r.eventId===eventId))result.updates=[];
    else need(committed?.submission?.revision===revision && !result.updates.some(u=>u.status==='PASS'&&!row.accepted.includes(u.id)),'Cannot replay updates on a different submission');
    return;
  }
  // The same question rework.scope asks before a ruling: a V4 ruling applies only to a registered submission.
  const recorded=require('./rework.cjs').rulingRegistration(binding,scope.registered(run,event));
  if(recorded)need(row.accepted.every(criterion=>recorded.review.intent?.[criterion]==='pass'),
    '部分送證或失敗項不能採認，請補足後重新送審');
  if(before.submission?.revision!==revision || before.submission.manifest!==event.manifest){
    need(recorded?.review.packageCriteria?.[id],'Ruling is for a different package submission');
    result.state={...before,appliedRulings:[...(before.appliedRulings||[]),{eventId,revision,accepted:row.accepted,
      ...(row.failed?.length?{failed:row.failed}:{}),remaining:row.remaining,historical:true}]};
    result.updates=[];result.replayed=true;
    return;
  }
  if(recorded&&['completed','archived'].includes(result.state.list)){
    const snap=read(path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json'));
    const pkg=entries(snap).find(({item})=>item.id===id)?.item;
    const passed=new Set(require('./acceptance-audit.cjs').effectiveItems(run,snap).filter(i=>i.status==='PASS').map(i=>i.id));
    for(const criterion of row.accepted)passed.add(criterion);
    need((pkg?.acceptanceIds||[]).every(criterion=>passed.has(criterion)),'分批採認只能結束已通過條文，原包仍有其餘條文要處理');
  }
  need(!open(row) || !['completed','archived'].includes(result.state.list), 'Partial acceptance cannot close the package');
  need(!result.updates.some(update=>update.status==='PASS' && !row.accepted.includes(update.id)), 'Only accepted criteria can pass');
  delete result.state.submission;
  result.state.appliedRulings=[...(before.appliedRulings||[]),{eventId,revision,accepted:row.accepted,...(row.failed?.length?{failed:row.failed}:{}),remaining:row.remaining}];
}
module.exports={checkAnswers,validateSnapshot,apply,entries};
