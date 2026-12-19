'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const lanes = require('./lanes.cjs');
const rework = require('./rework.cjs');
const contract = require('./contract-state.cjs');
const {inside} = require('./guard.cjs');

const FILE = 'knowledge-recovery.json';
const DESTINATIONS = ['memory', 'github', 'skill', 'expert'];
const THRESHOLD = 2;

function read(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

function failureKey(row) {
  if (row.eventId) return (row.source || '') + ':' + row.eventId;
  if (row.attemptId) return 'attempt:' + row.attemptId;
  return JSON.stringify([row.source, row.packageId, row.handle, row.scenario, row.reason, row.at]);
}

function approvals(task, state) {
  const result = new Map();
  for (const lane of lanes.all(task)) {
    const current = lane.id === lanes.MAIN && state ? state : read(path.join(lane.run, 'daemon-state.json'), {});
    for (const resolved of Object.values(current.resolved || {})) {
      const {event, decision} = resolved;
      if (resolved.obsolete || !resolved.decisionSha256 || event?.kind !== 'submission' || decision?.eventId !== event.id) continue;
      const final = decision.disposition === 'accept' && current.phase === 'accepted' && lane.id === lanes.MAIN;
      // A case may be submitted before the second failure is recorded and accepted afterwards.
      // Archived runs predate resolvedAt, so retain their conservative submission-time fallback.
      const at = contract.exactTime((final && current.acceptedAt) || resolved.resolvedAt || event.at);
      if (at === null) continue;
      const partial = ['reply', 'reject'].includes(decision.disposition);
      const ids = final ? (decision.results || []).filter(row => row.status === 'PASS').map(row => row.id)
        : partial ? (decision.packageRulings || []).flatMap(row => row.accepted || []) : [];
      for (const id of ids) {
        if (!result.has(id) || result.get(id).at <= at) {
          result.set(id, {id: event.id, revision: event.revision, at, final});
        }
      }
    }
  }
  return result;
}

function status(run, {snapshot, state} = {}) {
  const task = lanes.taskRun(run);
  const failures = new Map();
  for (const row of rework.rows(task)) {
    if (row.kind !== 'verdict' || row.outcome !== 'FAIL' || !row.criterionId) continue;
    if (!failures.has(row.criterionId)) failures.set(row.criterionId, new Map());
    const events = failures.get(row.criterionId), id = failureKey(row);
    if (!events.has(id)) events.set(id, row);
  }
  const tracked = [...failures].filter(([, items]) => items.size >= THRESHOLD);
  if (!tracked.length) return [];
  const binding = read(path.join(task, 'binding.json'), {});
  snapshot ??= read(path.join(task, binding.dispatchAudit?.snapshot || 'dispatch.json'), {});
  // A criterion counts as passed as on the dashboard (acceptance-audit counted): in a V4 run only by an applied ruling.
  const current = new Map((require('./acceptance-audit.cjs').counted(task, binding, snapshot).acceptance?.items || []).map(row => [row.id, row.status]));
  const accepted = approvals(task, state);
  const ledger = read(path.join(task, FILE), {});
  return tracked.flatMap(([criterionId, items]) => {
    const approval = accepted.get(criterionId);
    if ((current.size && !current.has(criterionId) && !approval?.final) || current.get(criterionId) === 'EXCLUDED') return [];
    const times = [...items.values()].map(row => contract.exactTime(row.at));
    const ready = approval && (approval.final || current.get(criterionId) === 'PASS') &&
      times.every(at => at !== null && at < approval.at);
    // The same failure evidence and repeat approvals yield the same case. A new failure requires fresh receipts.
    const key = createHash('sha256').update(JSON.stringify([criterionId, [...items.keys()].sort()])).digest('hex').slice(0, 24);
    const receipts = ready ? ledger[key] || {} : {};
    const pending = ready ? DESTINATIONS.filter(destination => !receipts[destination]) : [];
    const failureEvidence = [...items.values()].map(({at, source, packageId, eventId, attemptId}) =>
      ({at, source, packageId, eventId, attemptId}));
    return [{criterionId, failures: items.size, failureEvidence, key, status: !ready ? 'tracked' : pending.length ? 'ready' : 'complete',
      ...(ready ? {approval, pending, receipts} : {})}];
  });
}

const nonempty = value => typeof value === 'string' && value.trim().length > 0;
function need(ok, message) { if (!ok) throw Error(message); }
function fileIn(file, root) {
  if (!path.isAbsolute(file || '') || !root) return false;
  try {
    return fs.statSync(file).isFile() && inside(fs.realpathSync(file), fs.realpathSync(root));
  } catch { return false; }
}

function record(run, input) {
  const task = lanes.taskRun(run);
  const binding = read(path.join(task, 'binding.json'), {});
  const {key, destination, result, evidence, reason} = input || {};
  need(DESTINATIONS.includes(destination), 'destination 要寫 memory、github、skill 或 expert');
  rework.mainlineOnly('登記知識回收');
  if (destination === 'skill') contract.supervisorOnly(binding);
  else {
    const {thread} = rework.caller();
    need(!thread || thread === binding.executorId, '請由整合線主線登記這個成果');
  }
  need(['recorded', 'not_applicable'].includes(result), 'result 要寫 recorded 或 not_applicable');
  if (result === 'not_applicable') {
    need(['github', 'expert'].includes(destination) && nonempty(reason),
      '只有沒有專案 GitHub、或沒有可跨專案寫回的技術發現時可以寫 not_applicable，並說明原因');
  } else {
    const valid = {
      memory: () => fileIn(evidence, binding.projectRoot),
      github: () => /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull\/\d+|commit\/[a-f0-9]{40})\/?$/i.test(evidence || ''),
      skill: () => fileIn(evidence, task),
      expert: () => fileIn(evidence, binding.expertDesk?.root||rework.QA_ROOT()) &&
        /^-?[ \t]*知識庫寫回[：:][ \t]*\d{4}-\d{2}-\d{2}[^\r\n]*\b[A-Z]{2,10}-\d{8}-\d{2,}\b/m.test(fs.readFileSync(evidence, 'utf8'))
    };
    need(valid[destination](), '附上這個去處可核對的檔案、GitHub PR／提交，或已回填寫回結果的專家問答紀錄');
  }
  return lanes.withTaskLock(task, 'knowledge-recovery.lock', () => {
    const item = status(task).find(row => row.key === key && row.status !== 'tracked');
    need(item, '此筆回收尚未通過正式驗收、已失效，或找不到該 key');
    const file = path.join(task, FILE), ledger = read(file, {});
    const receipts = ledger[key] ||= {};
    const value = result === 'recorded' ? {result, evidence} : {result, reason: reason.trim()};
    if (receipts[destination]) {
      const {at, ...previous} = receipts[destination];
      need(JSON.stringify(previous) === JSON.stringify(value), '已有不同回執，請先交監督核對');
      return receipts[destination];
    }
    receipts[destination] = {...value, at: new Date().toISOString()};
    const temp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(ledger, null, 2) + '\n');
    fs.renameSync(temp, file);
    return receipts[destination];
  });
}

function issues(run, state, snapshot) {
  if (lanes.laneOf(run)) return [];
  return view(run, {state, snapshot}).recovery.filter(item => item.pending?.some(destination => destination !== 'skill'))
    .map(item => ({kind: 'knowledge_recovery', affected: [item.criterionId], detail: {key: item.key}}));
}

function view(run, context) {
  try { return {recovery: status(run, context)}; }
  catch (error) { return {recovery: [], recoveryError: error.message}; }
}

function closing(run, state) {
  if (state.phase !== 'accepted' || lanes.laneOf(run)) return {};
  const {recovery, recoveryError} = view(run, {state});
  if (recoveryError) return {knowledgeRecoveryError: recoveryError};
  return {knowledgeRecovery: recovery.map(({criterionId, key, status, pending}) =>
    ({criterionId, key, status, ...(pending ? {pending} : {})}))};
}

module.exports = {status, record, issues, view, closing};

if (require.main === module) {
  const [command, run, file] = process.argv.slice(2);
  try {
    need(path.isAbsolute(run || '') && (command === 'status' || command === 'record' && path.isAbsolute(file || '')),
      'Usage: knowledge-recovery.cjs status ABSOLUTE_RUN | record ABSOLUTE_RUN ABSOLUTE_INPUT_JSON');
    console.log(JSON.stringify(command === 'status' ? status(run) : record(run, read(file)), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
