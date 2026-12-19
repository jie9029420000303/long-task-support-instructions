// An explicit, atomic submission of the exact decision and the event/contract it was reviewed against.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const fallback = require('./model-fallback.cjs');
const { need } = require('./guard.cjs');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const eventHash = event => digest(JSON.stringify(event));
function file(run, id) {
  need(typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id), 'Invalid event id');
  return path.join(run, 'committed-decision-' + id + '.json');
}
function draft(run, id) { return require('./watch-flow.cjs').draft(run,id,'codex'); }
// V4 (workflowVersion 11, revision 4): a ruling's adoption is written when the watcher hands its answer to the executor,
// so a decision the watcher refuses leaves none behind and a corrected one can still be written (r4_e2e E2E-1). Older
// runs keep v1.33.0, which writes it when the decision is submitted.
const recordsOnApply = binding => binding?.workflowVersion === 11 && binding?.workflowRevision === 4;
// The record of an event's answer: in flight, sent, or queued behind a busy executor; null before the send. It refuses a
// second submission, and once it exists the ruling is the executor's: the watcher finishes applying the submitted
// decision without checking its files again, since nothing could submit a corrected one.
function answerRecord(state, id) {
  const key = 'answer-' + id;
  if (state.inflight?.key === key) return 'in flight';
  if ((state.messages || []).some(item => item.key === key)) return 'recorded';
  return state.queuedDeliveries?.[key] ? 'queued' : null;
}
// The decision whose reply went out for a committed entry. The watcher sends the reply it validated, with
// 「監督提議、未經 Jay 決定：」 before each proposal (task-policy sourced), and keeps that decision in the event's resolved
// record of this commit; before that record exists the committed decision is all there is. The watcher's restart check
// of an answer in flight and collect's delivery check read it here (r5 R5-CD-1: collect compared the raw reply).
function sentDecision(entry, state) {
  const done = entry && state?.resolved?.[entry.eventId];
  return done && done.decisionSha256 === entry.decisionSha256 ? done.decision : entry?.decision;
}
// An acceptance by an interim open-source supervisor, kept for a high-tier review.
function held(run, id) {
  need(typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id), 'Invalid event id');
  return path.join(run, 'held-acceptance-' + id + '.json');
}
function live(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw Error('Cannot verify watcher process: ' + error.message);
  }
}
function assertNoLegacyWatcher(run) {
  for (const name of ['watcher.lock', 'runtime-state.json']) {
    const target = path.join(run, name);
    if (!fs.existsSync(target)) continue;
    let info;
    try { info = JSON.parse(fs.readFileSync(target, 'utf8')); }
    catch { throw Error('Cannot verify watcher version; stop and reconcile it before migration: ' + target); }
    need(Number.isInteger(info.pid) && info.pid > 0, 'Cannot verify watcher PID; stop and reconcile it before migration: ' + target);
    if (live(info.pid)) need(info.decisionProtocol === 'explicit-decision-v1',
      'Legacy watcher or parent is still running; stop it and reconcile legacy drafts and receipts before using new submission: ' + target);
  }
}
function submit(run, binding, contract, event, state, decision, bytes) {
  assertNoLegacyWatcher(run);
  const target = file(run, event.id);
  const lock = target + '.lock';
  let lockFd;
  try { lockFd = fs.openSync(lock, 'wx'); } catch (error) {
    if (error.code === 'EEXIST') throw Error('Another submission is in progress or its lock needs reconciliation: ' + lock);
    throw error;
  }
  try {
  fs.writeFileSync(lockFd, JSON.stringify({pid:process.pid,at:new Date().toISOString()}));
  // Reload under the lock so concurrent submissions cannot act on an old needs_user or rejection state.
  state = JSON.parse(fs.readFileSync(path.join(run, 'daemon-state.json'), 'utf8'));
  need(!fs.existsSync(path.join(run, 'STOP')), 'Run stopped');
  need(state.pending?.id === event.id && eventHash(state.pending) === eventHash(event), 'Pending event changed during submission');
  const delivery = answerRecord(state, event.id);
  // The refusal names the next step: a V4 watcher applies the decision already submitted (answerRecord), an older run is
  // reconciled by reading the delivery back as before (references/runtime.md). Neither sends or submits again.
  need(!delivery, 'Delivery already ' + delivery + '; reconcile first. ' + (recordsOnApply(binding)
    ? '這個事件的答覆已交給執行端，裁決不能再改。背景監看停了的話，照 status 回傳的 watch.restartCommand 重啟，它會用已提交的裁決完成套用。'
    : '這個事件的答覆已經送出，請照原本的對帳做法讀回核對送達紀錄，不要重送或另交一份裁決。'));
  let reviewer;
  if(decision.disposition==='accept'){
    const actual=fallback.settingsOf(binding.supervisorId);
    if(process.env.CODEX_THREAD_ID)need(process.env.CODEX_THREAD_ID===binding.supervisorId,'Only the bound supervisor can accept');
    need(actual?.turnId,'Final acceptance needs a readable turn of the bound supervisor');
    if(process.env.CODEX_TURN_ID)need(process.env.CODEX_TURN_ID===actual.turnId,'Final reviewer turn changed');
    // An interim open-source supervisor reviews a candidate as usual; only its acceptance waits. The watcher keeps the
    // candidate and sends it again once Sol, Astra, Opus or Fable runs the supervisor (Jay 2026-11-21).
    if(!fallback.finalReviewer(actual.model)){
      const marker={version:1,eventId:event.id,eventSha256:eventHash(event),decisionSha256:digest(bytes),model:actual.model||null,turnId:actual.turnId,at:new Date().toISOString()};
      const temp=held(run,event.id)+'.'+process.pid+'.tmp';
      fs.writeFileSync(temp,JSON.stringify(marker,null,2)+'\n');fs.renameSync(temp,held(run,event.id));
      return {submitted:false,held:true,model:actual.model||null,
        note:'暫代監督的結案已保留；背景程式會在高階監督恢復後送同一候選複驗。本回合可以結束，其他事件照常處理。'};
    }
    need(fs.statSync(draft(run,event.id)).mtimeMs+1>=Date.parse(actual.at),'Review the original candidate and write a fresh acceptance draft in this high-tier turn');
    reviewer={threadId:binding.supervisorId,turnId:actual.turnId,model:actual.model};
  }
  const entry = {...(reviewer?{reviewer}:{}),version:1, eventId:event.id, eventSha256:eventHash(event), contractSha256:binding.contractSha256,
    contractStateSha256:contract.contractStateSha256 || null, decisionSha256:digest(bytes), decisionRaw:bytes.toString('utf8'), decision};
  const serialized = JSON.stringify(entry, null, 2) + '\n';
  const snapshotSha256 = digest(serialized);
  const snapshotName = 'decision-snapshot-' + event.id + '-' + snapshotSha256 + '.json';
  const snapshot = path.join(run, snapshotName);
  const pointer = JSON.stringify({version:1,eventId:event.id,snapshotName,snapshotSha256}) + '\n';
  const temporary = path.join(run, '.decision-submit-' + process.pid + '-' + crypto.randomBytes(12).toString('hex'));
  const snapshotTemp = temporary + '-snapshot';
  try {
    if (fs.existsSync(target)) {
      const existingPointer = fs.readFileSync(target, 'utf8');
      let oldPointer;
      try { oldPointer = JSON.parse(existingPointer); } catch {}
      const pointerIdentifiesSnapshot = oldPointer?.version === 1 && oldPointer.eventId === event.id &&
        /^[a-f0-9]{64}$/.test(oldPointer.snapshotSha256) &&
        oldPointer.snapshotName === 'decision-snapshot-' + event.id + '-' + oldPointer.snapshotSha256 + '.json';
      let old;
      if (pointerIdentifiesSnapshot) {
        try { old = readSnapshot(run,event.id); }
        catch (error) { throw Error('Submitted snapshot missing or damaged; preserve the pointer and snapshot and manually reconcile before proceeding: ' + error.message); }
      }
      if (existingPointer === pointer) return {submitted:true, duplicate:true, decisionSha256:entry.decisionSha256};
      const rejected = state.decisionErrors?.[event.id]?.sha256 === digest(existingPointer);
      const waiting = state.phase === 'needs_user' && old?.decision?.disposition === 'needs_user' &&
        state.waitingDecisionSha256 === old.decisionSha256;
      need(waiting || rejected, 'Decision already submitted; reconcile before changing');
    }
    // Save each reviewed version permanently before publishing the pointer. The watcher only reads the pointer.
    fs.writeFileSync(snapshotTemp, serialized, {flag:'wx'});
    try { fs.linkSync(snapshotTemp, snapshot); }
    catch (error) {
      if (error.code !== 'EEXIST' || digest(fs.readFileSync(snapshot)) !== snapshotSha256) throw error;
    }
    fs.writeFileSync(temporary, pointer, {flag:'wx'});
    if (fs.existsSync(target)) fs.renameSync(temporary, target);
    else fs.linkSync(temporary, target);
    return {submitted:true, duplicate:false, decisionSha256:entry.decisionSha256};
  } finally { for (const name of [temporary,snapshotTemp]) try { fs.unlinkSync(name); } catch {} }
  } finally {
    try { fs.closeSync(lockFd); } catch {}
    try { fs.unlinkSync(lock); } catch {}
  }
}
function readSnapshot(run, id) {
  const target = file(run,id);
  if (!fs.existsSync(target)) return null;
  const pointer = JSON.parse(fs.readFileSync(target,'utf8'));
  need(pointer.version === 1 && pointer.eventId === id && /^[a-f0-9]{64}$/.test(pointer.snapshotSha256) &&
    pointer.snapshotName === 'decision-snapshot-' + id + '-' + pointer.snapshotSha256 + '.json', 'Invalid submission pointer');
  const bytes = fs.readFileSync(path.join(run,pointer.snapshotName));
  need(digest(bytes) === pointer.snapshotSha256, 'Submitted snapshot changed');
  return JSON.parse(bytes);
}
function load(run, binding, contract, event) {
  const entry = readSnapshot(run,event.id);
  if (!entry) return null;
  need(entry.version === 1 && entry.eventId === event.id && entry.eventSha256 === eventHash(event), 'Submitted event changed');
  need(entry.contractSha256 === binding.contractSha256 && entry.contractStateSha256 === (contract.contractStateSha256 || null), 'Submitted authorization or contract changed');
  need(typeof entry.decisionRaw === 'string' && digest(Buffer.from(entry.decisionRaw, 'utf8')) === entry.decisionSha256 &&
    JSON.stringify(JSON.parse(entry.decisionRaw)) === JSON.stringify(entry.decision) && entry.decision?.eventId === event.id, 'Invalid submitted decision');
  // A snapshot written before v1.12.0 has no reviewer and stays valid as recorded.
  if(entry.decision.disposition==='accept' && entry.reviewer!==undefined)need(entry.reviewer?.threadId===binding.supervisorId && entry.reviewer?.turnId && fallback.finalReviewer(entry.reviewer.model),
    'Pending final acceptance needs a verified high-tier supervisor review');
  return entry;
}
module.exports = {file, draft, held, eventHash, readSnapshot, assertNoLegacyWatcher, submit, load, recordsOnApply, answerRecord, sentDecision};
