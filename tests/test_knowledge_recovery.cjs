'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {execFileSync} = require('node:child_process');

const roots = ['codex/.agents', 'claude-code/.claude'].map(platform =>
  path.resolve(__dirname, '..', platform, 'skills', 'long-task-supervisor', 'scripts'));
const at = minute => new Date(Date.UTC(2026, 11, 4, 3, minute)).toISOString();
const criterionId = 'A';
const verdict = minute => ({kind: 'verdict', criterionId, outcome: 'FAIL', source: 'supervisor', eventId: 'v' + minute, at: at(minute)});

function fixture(t, platform) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'knowledge-test-'));
  t.after(() => fs.rmSync(home, {recursive: true, force: true}));
  const run = path.join(home, 'run'), qa = path.join(home, 'qa');
  fs.mkdirSync(run);
  fs.mkdirSync(qa);
  const json = (file, value) => fs.writeFileSync(path.join(run, file), JSON.stringify(value));
  json('binding.json', {projectRoot: home, platform, executorId: 'executor', supervisorId: 'supervisor'});
  const history = rows => fs.writeFileSync(path.join(run, 'acceptance-history.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  const snapshot = status => json('dispatch.json', {acceptance: {items: [{id: criterionId, status}]}});
  const ruling = (minute, {final, obsolete, resolvedAt} = {}) => {
    const id = 'p' + minute;
    const event = {id, kind: 'submission', at: at(minute), revision: 'rev-' + minute};
    const decision = final ? {eventId: id, disposition: 'accept', results: [{id: criterionId, status: 'PASS'}]}
      : {eventId: id, disposition: 'reply', packageRulings: [{accepted: [criterionId]}]};
    json('daemon-state.json', {phase: final ? 'accepted' : 'watching', resolved: {[id]: {event, decision, decisionSha256: 'checked', obsolete, resolvedAt}}});
  };
  const env = {...process.env, LONG_TASK_QA_ROOT: qa};
  delete env.CODEX_THREAD_ID;
  delete env.CODEX_SESSION_ID;
  delete env.CLAUDE_SESSION_ID;
  const as = role => ({...env, [platform === 'codex' ? 'CODEX_THREAD_ID' : 'CLAUDE_SESSION_ID']: role});
  return {home, run, qa, history, snapshot, ruling, as, json};
}

for (const [index, scripts] of roots.entries()) test('knowledge recovery tracks formal failures and requires a real supervisor pass on platform ' + index, t => {
  const tool = require(path.join(scripts, 'knowledge-recovery.cjs'));
  const route = require(path.join(scripts, 'dispatch-route.cjs'));
  const f = fixture(t, index === 0 ? 'codex' : 'claude');
  const one = verdict(1), two = verdict(2);
  f.snapshot('PASS');
  f.history([one, {...one, at: at(2)}, {kind:'external', criterionId, at:at(2)}, {kind:'attempt', criterionId, outcome:'FAIL', at:at(2)}]);
  assert.deepEqual(tool.status(f.run), [], 'replays, outside causes and raw trials are not extra official failures');
  f.history([one, two, {kind: 'adopt', criterionId, at: at(3)}, {kind: 'reset', criterionId, at: at(4)}]);
  assert.equal(tool.status(f.run)[0].status, 'tracked', 'an executor PASS and adoption cannot launch recovery');
  f.ruling(1);
  assert.equal(tool.status(f.run)[0].status, 'tracked', 'old approval cannot supersede a later failure');
  f.ruling(5, {obsolete: true});
  assert.equal(tool.status(f.run)[0].status, 'tracked');
  f.ruling(5);
  const [ready] = tool.status(f.run);
  assert.deepEqual(ready.pending, ['memory', 'github', 'skill', 'expert']);
  const [issue] = tool.issues(f.run);
  assert.match(route.message(route.split({}, [issue], [issue], 0).tell), /knowledge-recovery/);
  f.snapshot('PENDING');
  assert.equal(tool.status(f.run)[0].status, 'tracked');
  f.ruling(6, {final: true});
  assert.equal(tool.status(f.run)[0].key, ready.key, 'the same failures have one case even at final acceptance');
  const note = path.join(f.home, 'memory.md'), retro = path.join(f.run, 'retro.md'), qaFile = path.join(f.qa, 'expert.md');
  fs.writeFileSync(note, 'Project memory evidence\n');
  fs.writeFileSync(retro, 'Closing review evidence\n');
  fs.writeFileSync(qaFile, '- 知識庫寫回：待採用\n');
  const record = (role, destination, evidence) => {
    f.json('input.json', {key: ready.key, destination, evidence, result: 'recorded'});
    return JSON.parse(execFileSync(process.execPath, [path.join(scripts, 'knowledge-recovery.cjs'), 'record', f.run, path.join(f.run, 'input.json')], {env:f.as(role), stdio:['ignore','pipe','pipe']}));
  };
  assert.throws(() => record('supervisor', 'memory', note), /整合線主線/);
  assert.throws(() => record('executor', 'skill', retro), /Only the original supervisor/);
  assert.throws(() => record('executor', 'expert', qaFile), /可核對/);
  assert.throws(() => record('executor', 'github', 'https://example.com/a/b/pull/12'), /可核對/);
  const first = record('executor', 'memory', note);
  assert.deepEqual(record('executor', 'memory', note), first, 'retries return the same persisted receipt');
  record('executor', 'github', 'https://github.com/example/project/pull/12');
  fs.writeFileSync(qaFile, '- 知識庫寫回：2026-12-04 新增 AI-20261204-01\n');
  record('executor', 'expert', qaFile);
  assert.deepEqual(tool.issues(f.run), [], 'only the end-of-project review remains, so do not keep waking the executor');
  record('supervisor', 'skill', retro);
  assert.equal(tool.status(f.run)[0].status, 'complete');
  const state = JSON.parse(fs.readFileSync(path.join(f.run, 'daemon-state.json'), 'utf8'));
  assert.equal(tool.closing(f.run, state).knowledgeRecovery[0].status, 'complete');
  const ledger = path.join(f.run, 'knowledge-recovery.json'), saved = fs.readFileSync(ledger);
  fs.writeFileSync(ledger, '{');
  assert.deepEqual(tool.issues(f.run), [], 'unreadable recovery receipts do not block the dispatch audit');
  assert.ok(tool.closing(f.run, state).knowledgeRecoveryError);
  fs.writeFileSync(ledger, saved);
  f.history([one, two, verdict(7)]);
  assert.equal(tool.status(f.run)[0].status, 'tracked', 'a subsequent failure invalidates the old approval');
  f.ruling(8, {final:true});
  const revised = tool.status(f.run)[0];
  assert.notEqual(revised.key, ready.key);
  assert.equal(revised.pending.length, 4, 'older receipts cannot close a later recovery');
});

for (const [index, scripts] of roots.entries()) test('a verified supervisor decision, not its earlier submission, releases four receipts on platform ' + index, t => {
  const f = fixture(t, index === 0 ? 'codex' : 'claude');
  const tool = require(path.join(scripts, 'knowledge-recovery.cjs'));
  f.history([verdict(1), verdict(3)]);
  f.snapshot('PASS');
  f.ruling(2, {resolvedAt: at(4)});
  assert.deepEqual(tool.status(f.run)[0].pending, ['memory','github','skill','expert']);
  f.history([verdict(1), verdict(3), verdict(5)]);
  assert.equal(tool.status(f.run)[0].status, 'tracked');
});
