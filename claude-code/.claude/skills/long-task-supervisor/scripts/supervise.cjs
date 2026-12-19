#!/usr/bin/env node
const fs = require('node:fs');
const crypto = require('node:crypto');
const contractState = require('./contract-state.cjs');
const checkedWait = require('./checked-wait.cjs');
const path = require('node:path');
const { hash, read, need, validateContract, validateDecision, PROGRESS_REVIEW_MS, ONLINE_MS, INSTRUCTION_DEADLINE_MS, quietReview, deliveryRecorded,
  deliveredText, inputSource, replayed, subagentActivityAt } = require('./guard.cjs');
const { holdAlive } = require('./claude-hold.cjs');
const review = require('./review-context.cjs');
const { releaseAnnounced, stillCurrent } = require('./dispatch-audit.cjs');
const pace = require('./pace.cjs');
const pending = require('./pending-decisions.cjs');
const login = require('./login-check.cjs');
const segments = require('./segments.cjs');
const segmentTests = require('./segment-tests.cjs');
const efficiency = require('./efficiency.cjs');
const lanes = require('./lanes.cjs');
const { queued: handoffQueue } = require('./handoff-lib.cjs');
const [command, runArgument, inputArgument] = process.argv.slice(2);
const run = runArgument && path.resolve(runArgument);
const now = () => new Date().toISOString();
function save(file, value) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(file + '.tmp', file);
}
function transcript(id) {
  const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, '.claude'), 'projects');
  const found = [];
  for (const project of fs.readdirSync(root, {withFileTypes:true})) {
    if (!project.isDirectory()) continue;
    const file = path.join(root, project.name, id + '.jsonl');
    if (fs.existsSync(file)) found.push(file);
  }
  need(found.length === 1, 'Cannot identify one exact Claude Code session transcript for ' + id);
  return found[0];
}
function sessionCwd(file, fallback) {
  const fd=fs.openSync(file,'r'), buffer=Buffer.alloc(65536);
  try {
    const count=fs.readSync(fd,buffer,0,buffer.length,0);
    for (const line of buffer.subarray(0,count).toString('utf8').split('\n')) {
      try {const row=JSON.parse(line);if (row.cwd && fs.existsSync(row.cwd)) return row.cwd;} catch {}
    }
  } finally {fs.closeSync(fd);}
  return fallback;
}
const desktopLog=file=>fs.readFileSync(file,'utf8').split('\n').some(line=>{
  try{const row=JSON.parse(line);return row.type==='user'&&row.entrypoint==='claude-desktop';}catch{return false;}
});
// Auto mode may run tools in a temporary session; only then find the visible chat that refers to it. Any chat can
// quote the ID by reading run files (2026-10-13 the GDB executor read a decision file naming its supervisor), so a
// desktop tool session is already the supervisor and the executor is never a candidate.
function visibleSupervisor(toolSessionId, projectRoot, executorId) {
  const toolLog=transcript(toolSessionId);
  if (desktopLog(toolLog)) return {id:toolSessionId,log:toolLog,toolSessionId};
  const projects=path.join(process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME,'.claude'),'projects');
  const born=fs.statSync(toolLog).birthtimeMs;
  const matches=[];
  for (const project of fs.readdirSync(projects,{withFileTypes:true})) {
    if (!project.isDirectory()) continue;
    for (const entry of fs.readdirSync(path.join(projects,project.name),{withFileTypes:true})) {
      if (!entry.isFile() || !/^[a-f0-9-]{36}\.jsonl$/.test(entry.name)) continue;
      const file=path.join(projects,project.name,entry.name);
      if (file===toolLog || entry.name===executorId+'.jsonl' || fs.statSync(file).mtimeMs<born) continue;
      const found=fs.readFileSync(file,'utf8').includes(toolSessionId);
      if (found) {
        const cwd=sessionCwd(file,projectRoot);
        const relative=path.relative(cwd,projectRoot);
        if (relative==='' || (relative!=='..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative))) matches.push(file);
      }
    }
  }
  need(matches.length<=1,'Multiple visible Claude sessions refer to the tool session; choose the exact conversation');
  const log=matches[0] || toolLog;
  return {id:path.basename(log,'.jsonl'),log,toolSessionId};
}
function load() {
  need(run && fs.existsSync(path.join(run, 'binding.json')), 'Run not initialized');
  const binding = read(path.join(run, 'binding.json'));
  if(command==='amend')contractState.recover(run,binding,read(inputArgument));
  const contractFile = path.join(run, 'contract.json');
  need(hash(contractFile) === binding.contractSha256, 'Locked contract changed');
  return {binding, contract:validateContract(contractState.effective(run,binding), {run, binding})};
}
function init() {
  need(run && inputArgument && path.isAbsolute(runArgument) && path.isAbsolute(inputArgument), 'Use absolute run and input paths');
  need(!fs.existsSync(run), 'Run already exists; resume it');
  const input = read(inputArgument);
  need(path.isAbsolute(input.projectRoot) && fs.existsSync(input.projectRoot), 'Missing project root');
  need(typeof input.supervisorId === 'string' && /^[a-f0-9-]{36}$/.test(input.supervisorId), 'Missing supervisor session ID');
  if (process.env.CLAUDE_SESSION_ID) need(process.env.CLAUDE_SESSION_ID === input.supervisorId, 'Must initialize in the supervisor session');
  need(typeof input.executorPrompt === 'string' && input.executorPrompt.trim(), 'Missing executor prompt');
  need(typeof input.executorId === 'string' && /^[a-f0-9-]{36}$/.test(input.executorId), 'A visible desktop executor session is required');
  need(typeof input.executorDesktopId === 'string' && /^local_[a-f0-9-]{36}$/.test(input.executorDesktopId), 'Missing desktop executor ID');
  need(typeof input.supervisorDesktopId === 'string' && /^local_[a-f0-9-]{36}$/.test(input.supervisorDesktopId), 'Missing desktop supervisor ID');
  need(input.supervisorDesktopId!==input.executorDesktopId,'Supervisor and executor desktop chats must differ');
  need(typeof input.executorMarker === 'string' && /^LONG_TASK_BIND:[a-f0-9-]{36}$/.test(input.executorMarker), 'Missing unique executor marker');
  need(input.executorPrompt.includes(input.executorMarker), 'Executor prompt must contain its bind marker');
  need(Array.isArray(input.allowedRoots) && input.allowedRoots.includes(input.projectRoot) && input.allowedRoots.every(root => path.isAbsolute(root) && fs.existsSync(root)), 'Invalid allowed roots');
  // Every login the task uses was checked before Jay was asked anything (start step 1); the same list goes into the
  // run here, so the hourly check never starts empty (the 2026-10-13 v117 run had no login list at all).
  need(Array.isArray(input.loginSites), 'loginSites is required: the login list checked at start step 1 with login-check.cjs, or [] when the task uses no login');
  login.validate(input.loginSites);
  // A new task brings its own contract; the same task continued from another run (another platform, supervisor or
  // executor chat) takes that run's locked contract, amendment journal and pending ledger byte for byte (inheritFrom).
  const {contract, inherited} = contractState.startContract(input);
  validateContract(contract, inherited ? {run:inherited.run, binding:inherited.binding} : {});
  // The supervisor's segment table may come with the contract (Jay 2026-11-25); it is checked before the run exists.
  const criterionIds = (inherited ? contractState.effective(inherited.run, inherited.binding) : contract).criteria.map(item => item.id);
  const checkedSegments = input.segments === undefined ? null : segments.validate(input.segments, criterionIds, new Set(Object.keys(input.efficiency?.criteria || {})));
  // Efficiency expectations of the real-run criteria, written at opening like the segment table (Jay 2026-11-27).
  if (input.efficiency !== undefined) efficiency.validate(input.efficiency?.criteria, new Set(criterionIds));
  // How the task deploys (segment-tests.cjs, v1.29.0), from the environment table like the production hosts: null says it
  // has no deploy to verify; a run continued from another keeps that run's entry unless a new one is given.
  need(input.deploy !== undefined || Boolean(inherited?.files.includes('deploy.json')), 'deploy is required: {"commands":[the deploy commands the mainline types],"minutes":about how long one deploy takes,"repo":"the git repo of the deployed commits"}, or null when this task has no deploy to verify');
  const visible = visibleSupervisor(input.supervisorId,input.projectRoot,input.executorId);
  const supervisorLog = visible.log;
  need(desktopLog(supervisorLog),'Supervisor is not a Claude Desktop conversation');
  // The supervisor's opening research of outside references and the environment (Jay 2026-11-28), from its own subagent.
  const expertDesk=require('./consultation.cjs').desk(input.expertDesk||inherited?.binding?.expertDesk,'claude-code');
  const priorArt = require('./rework.cjs').openingResearch(run, { expertDesk,executorId: path.basename(supervisorLog, '.jsonl'), executorLog: supervisorLog, platform: 'claude' },
    input.priorArt, { inherited: Boolean(inherited) });
  // The opening interview's decision tree (Jay 2026-12-02 11A): every branch settled, the two roots by Jay, and his confirmation.
  const intake = require('./rework.cjs').openingIntake(run, input.intake, { inherited: Boolean(inherited), priorArt,
    binding: {expertDesk, platform: 'claude', supervisorId: visible.id, supervisorLog, allowedRoots: input.allowedRoots, sources: contract.sources} });
  // A continued task keeps its consent and original schema. All new formal
  // openings carry the research and interview checked above.
  const workflowVersion=inherited?inherited.binding.workflowVersion:(intake&&priorArt||contract.criteria.some(c=>c.mainPath!==undefined)?11:undefined);
  const workflowRevision=inherited?inherited.binding.workflowRevision:workflowVersion===11?4:undefined;
  const deploy = input.deploy === undefined ? undefined : segmentTests.validateDeploy(input.deploy,workflowRevision===4);
  if (checkedSegments && deploy) segmentTests.requireSmoke(null, checkedSegments, deploy);
  const policy=require('./task-policy.cjs');
  if(workflowVersion===11){
    policy.lock(contract);
    if(!inherited&&input.priorArt&&!input.priorArt.noApplicableDomain)need(expertDesk,'先綁定已授權的本案專家紀錄 expertDesk');
  }
  const opening=workflowVersion===11?{clauses:policy.clauses(contract),principles:contract.principles||[],backlog:policy.backlog(input.projectRoot)}:{};
  const executorId = input.executorId;
  need(executorId !== visible.id && /^[a-f0-9-]{36}$/.test(executorId), 'Invalid executor session ID');
  const existingLog = transcript(executorId);
  const executorBytes=fs.readFileSync(existingLog);
  let markerOffset=-1,position=0;
  for(const line of executorBytes.toString('utf8').split('\n')){
    try {const row=JSON.parse(line);if(row.type==='user' && row.entrypoint==='claude-desktop' &&
      JSON.stringify(row.message?.content||'').includes(input.executorMarker)) markerOffset=position+Buffer.byteLength(line)+1;} catch {}
    position+=Buffer.byteLength(line)+1;
  }
  need(markerOffset>=0,'Executor prompt was not sent from Claude Desktop');
  fs.mkdirSync(path.dirname(run), {recursive:true});
  fs.mkdirSync(run);
  if (inherited) for (const name of inherited.files) fs.copyFileSync(path.join(inherited.run, name), path.join(run, name));
  else save(path.join(run, 'contract.json'), contract);
  login.write(run, input.loginSites);
  if (deploy !== undefined) save(path.join(run, 'deploy.json'), {deploy, at:new Date().toISOString(), inProgress:[]});
  if (priorArt) save(path.join(run, 'prior-art.json'), priorArt);
  if (intake) save(path.join(run, 'intake.json'), intake);
  // The number of lanes Jay settled in the interview (Jay 2026-12-02 2A); a run without it has the single lane main.
  const laneBranch = intake?.branches.find(branch => branch.id === 'lanes');
  if (intake) lanes.confirm(run, {limit:intake.lanes, quote:laneBranch.quote, at:laneBranch.at || intake.confirmed.at});
  if (input.segments !== undefined) segments.write(run, input.segments, criterionIds, {workflowRevision, projectRoot:input.projectRoot, allowedRoots:input.allowedRoots.concat(run)});
  if (input.efficiency !== undefined) efficiency.write(run, {allowedRoots:input.allowedRoots}, input.efficiency, new Set(criterionIds));
  // One page of formats and commands to reread after compaction instead of the whole skill (Jay 2026-10-29).
  fs.copyFileSync(path.join(__dirname, '..', 'references', 'formats.md'), path.join(run, '格式摘要.md'));
  fs.writeFileSync(path.join(run, 'executor-prompt.txt'),
    input.executorPrompt.replaceAll(input.supervisorId,visible.id).replaceAll('{{SUPERVISOR_ID}}',visible.id));
  save(path.join(run, 'binding.json'), {
    workflowVersion,workflowRevision,expertDesk,
    platform:'claude-code', projectRoot:input.projectRoot, allowedRoots:input.allowedRoots.concat(run),
    supervisorId:visible.id, supervisorDesktopId:input.supervisorDesktopId, toolSessionId:visible.toolSessionId,
    executorId, executorDesktopId:input.executorDesktopId,
    executorMarker:input.executorMarker, executorLog:existingLog, supervisorLog,
    contractSha256:hash(path.join(run,'contract.json')), promptSha256:hash(path.join(run,'executor-prompt.txt')),
    ...(inherited ? {contractStateSha256:inherited.contractStateSha256 || undefined,
      inheritedFrom:{...inherited.summary, contractStateSha256:inherited.contractStateSha256, at:now()}} : {}),
    dispatchAudit:{enabled:input.dispatchAudit!==false,snapshot:'dispatch.json',acceptance:true},
    createdAt:now()
  });
  save(path.join(run, 'daemon-state.json'), {phase:'idle',executorOffset:markerOffset,turnText:[],seen:[],pending:null,reads:0,
    lastExecutorActivityAt:Date.now()});
  return {run,supervisorId:visible.id,toolSessionId:visible.toolSessionId,executorId,executorDesktopId:input.executorDesktopId,...opening,criteria:contract.criteria.length,logins:input.loginSites.length,...(inherited ? {inherited:inherited.summary} : {})};
}
function status() {
  const {binding} = load();
  const state = read(path.join(run,'daemon-state.json'));
  const readyFile = path.join(run,'native-ready.json');
  const ready = fs.existsSync(readyFile) ? read(readyFile) : null;
  let alive = false;
  if (ready && ready.pid === state.pid) {try {process.kill(ready.pid,0);alive=true;} catch {}}
  // Watching means the supervisor can be woken: the watcher reads, and the hold keeps the chat loaded when it hands off.
  const hold = holdAlive(run);
    // The system clock, for every time written this turn (2026-11-10): copy it, never estimate or convert by hand.
  return {run,supervisorId:binding.supervisorId,executorId:binding.executorId,
    ...require('./watch-incidents.cjs').outstanding(run,binding),
    // Every lane of the task (Jay 2026-12-02): run status on a lane's folder for that lane's watcher.
    lane:binding.lane?.id || lanes.MAIN, lanes:lanes.all(run).map(({id, run:dir, executorId, executorDesktopId, environment}) => ({id, run:dir, executorId, executorDesktopId, environment})),
    nowTaipei:require('./execution-wake.cjs').taipei(),
    phase:state.phase,active:alive && ready?.readVerified === true && state.phase==='watching' && hold,hold,
    readVerified:ready?.readVerified === true,reads:state.reads,acceptedAt:state.acceptedAt || null,error:state.error || null,
    ...require('./knowledge-recovery.cjs').closing(run,state),
    unconfirmedDeliveries:Object.keys(state.unconfirmedDeliveries||{}), queued:handoffQueue(run).length,
    // The latest question push that did not reach Jay's phone (Jay 2026-11-09): say so first in the next reply to him.
    questionPush:pending.pushProblem(run),
    // Work roots registered after init by add-root, each with its folder, repository, purpose, route and the words or source behind it.
    ...require('./acceptance-audit.cjs').addedRoots(run)};
}
function snapshotOf(binding) {try {return read(path.join(run, binding.dispatchAudit?.snapshot || 'dispatch.json'));} catch {return null;}}
function parallelPreflight(binding,state,event){
  if(!(event?.reasons||[]).includes('parallel_test_review'))return null;
  return require('./parallel-test-review.cjs').recheck(binding,state,null,event,null);
}
// The last assistant texts of the executor, read from the transcript's tail only.
function executorTail(file, count = 3) {
  const size = fs.statSync(file).size, length = Math.min(size, 262144), buffer = Buffer.alloc(length), fd = fs.openSync(file, 'r');
  try {fs.readSync(fd, buffer, 0, length, size - length);} finally {fs.closeSync(fd);}
  const texts = [];
  for (const line of buffer.toString('utf8').split('\n')) {
    try {const row = JSON.parse(line); if (row.type !== 'assistant' || row.isSidechain || row.isApiErrorMessage) continue;
      const text = (row.message?.content || []).filter(block => block.type === 'text').map(block => block.text).join('\n').trim();
      if (text) texts.push({at: row.timestamp, text: text.slice(-600)});} catch {}
  }
  return texts.slice(-count);
}
// Executor handoffs waiting behind the pending event, oldest first, with their event bodies.
function executorQueue() {
  return handoffQueue(run).map(item => {let event = null; try {event = read(item.eventFile);} catch {}
    return {id:item.id, kind:event?.kind || null, at:item.at || null, eventHash:item.eventHash || null, file:item.file, event};});
}
// Everything one wake needs, in one call: the event, whether the watcher runs, pace against baselines, the
// executor's latest words and the dispatch picture. A wake that reads this instead of probing file by file
// re-reads its long conversation context fewer times (Jay 2026-10-07: about 3M cached tokens per check).
// The supervisor writes each real-run criterion's efficiency expectation (Jay 2026-11-27 decision 46); raising or
// removing one needs Jay's words (efficiency.cjs).
function efficiencyTable() {
  const {binding} = load(), state = read(path.join(run, 'daemon-state.json'));
  contractState.supervisorOnly(binding);
  need(!fs.existsSync(path.join(run, 'STOP')) && !['accepted', 'stopped'].includes(state.phase), 'Stopped or accepted run cannot be changed');
  return efficiency.write(run, binding, read(inputArgument), new Set(contractState.effective(run, binding).criteria.map(item => item.id)));
}
// The supervisor writes or adjusts the segment table; the mainline proposes changes by question (Jay 2026-11-25 3A).
function segmentTable() {
  const {binding} = load(), state = read(path.join(run, 'daemon-state.json'));
  contractState.supervisorOnly(binding);
  need(!fs.existsSync(path.join(run, 'STOP')) && !['accepted', 'stopped'].includes(state.phase), 'Stopped or accepted run cannot be changed');
  const written = segments.write(run, read(inputArgument), contractState.effective(run, binding).criteria.map(item => item.id));
  return {recorded:true, file:path.join(run, segments.FILE), segments:written.map(item => ({id:item.id, criteria:item.criteria.length, dependsOn:item.dependsOn}))};
}
// How the task deploys (segment-tests.cjs, v1.29.0): registered at init, and again here when the environment table
// changes, the supervisor defers a blocking defect, or a legacy entry needs its in-progress segments restored.
function deployTable() {
  const {binding} = load();
  contractState.supervisorOnly(binding);
  return { run, ...segmentTests.writeDeploy(run, read(inputArgument)) };
}
// A slot for a live test Jay takes part in himself, with his words (segment-tests.cjs, Jay 2026-12-03 4A).
function liveTest() {
  const {binding} = load();
  contractState.supervisorOnly(binding);
  return { run, booked: segmentTests.scheduleLiveTest(run, read(inputArgument)) };
}
function brief() {
  const {binding} = load(), state = read(path.join(run, 'daemon-state.json')), snapshot = snapshotOf(binding);
  const agentSource = require('./activity-correlation.cjs').localRuns(binding);
  // A transcript without an end marker is a lead, not proof that the agent is running; an unreadable source is unknown.
  const agentActivity = agentSource.available ? {available:true, coverage:'unknown', source:'executor subagent transcripts',
    agents:agentSource.runs.map(item => ({
      id:item.id, ...(item.workflow ? {workflow:item.workflow, label:item.label || null} : {}),
      status:item.done ? 'end_recorded' : 'no_end_recorded', startedAt:item.startedAt || null, lastAt:item.lastAt || null}))}
    : {available:false, status:'unknown', reason:agentSource.error || 'READ_ERROR'};
  const iso = value => value ? new Date(value).toISOString() : null;
  const resolved = Object.entries(state.resolved || {}).slice(-3).map(([id, item]) => ({id, kind:item.event?.kind, reasons:item.event?.reasons,
    disposition:item.obsolete ? 'obsolete' : item.closedWithAcceptance ? 'closed_with_acceptance' : item.decision?.disposition, at:item.event?.at}));
  const pausedFile = path.join(run, 'PAUSED.json');
    // The system clock, for every time written this turn (2026-11-10): copy it, never estimate or convert by hand.
  return {now:{utc:new Date().toISOString(), taipei:require('./execution-wake.cjs').taipei()},
    ...require('./watch-flow.cjs').context(state),...(state.pending?require('./watch-flow.cjs').guide(run,state.pending,'claude-code'):{}),status:status(), pending:review.summary(state.pending,binding), pace:pace.inFlight(binding, snapshot, Date.now(), state.sleeps, state.lastExecutorWorkAt),
    sleeps:(state.sleeps || []).slice(-5),
    // Jay is online for 10 minutes after typing in the supervisor chat: then ask every open ledger item at once.
    user:{online:Boolean(state.lastUserInputAt && Date.now() - state.lastUserInputAt < ONLINE_MS), lastInputAt:iso(state.lastUserInputAt)},
    paused:fs.existsSync(pausedFile) ? read(pausedFile) : null, reviewRejections:(state.reviewRejections || []).slice(-3).map(item=>require('./clock-safety.cjs').rejection(item,binding)),
    instruction:state.instruction || null, rateLimit:state.rateLimit ? {...require('./clock-safety.cjs').platformError(state.rateLimit,binding), since:iso(state.rateLimit.since), until:iso(state.rateLimit.until)} : null,
    platformError:state.platformError ? {...require('./clock-safety.cjs').platformError(state.platformError,binding), since:iso(state.platformError.since)} : null,
    automations:(state.automations || []).slice(-3), dashboard:path.join(run, require('./dashboard.cjs').FILE),
    executor:{lastActivityAt:iso(state.lastExecutorActivityAt), lastSubagentActivityAt:iso(Math.max(state.lastSubagentActivityAt || 0, subagentActivityAt(binding))),
      lastProcessActivityAt:iso(state.lastProcessActivityAt), lastWorkAt:iso(state.lastExecutorWorkAt), lastRealEventAt:iso(state.lastRealEventAt),
      settings:permissionOf(state.executorSettings), executorDesktopId:binding.executorDesktopId, tail:executorTail(binding.executorLog)},
    // Subagents above the skill default not yet named to the executor: add this after the push line of the next reply.
    subagentModelReminder:modelReminderOf(binding),
    agentActivity,
    dispatch:snapshot ? {activity:snapshot.activity, planningRevision:snapshot.planningRevision, ready:(snapshot.packages?.ready || []).map(item => item.id),
      inFlight:(snapshot.packages?.inFlight || []).map(item => item.id), blocked:(snapshot.packages?.blocked || []).map(item => ({id:item.id, kind:item.kind}))} : null,
    // Every remaining package blocked with none ready or in flight (2026-11-10): check each reason before accepting a wait.
    allBlocked:snapshot ? require('./dispatch-audit.cjs').allBlocked(snapshot,run,binding) : null,
    // Each segment and the criteria passed so far (Jay 2026-11-25): a submission names its segment and criteria.
    // A V4 run counts only applied rulings, as its dashboard does (acceptance-audit.cjs counted).
    segments:segments.progress(segments.read(run), require('./acceptance-audit.cjs').counted(run, binding, snapshot)?.acceptance?.items),
    eventQueue:executorQueue().map(({id, kind, at}) => ({id, kind, at})),
    // The whole pending-decision ledger on every wake, so compaction never loses what waits on Jay.
    pendingDecisions:pending.view(run, state), questionPush:pending.pushProblem(run), recentDecisions:resolved, unconfirmedDeliveries:state.unconfirmedDeliveries || {}};
}
// The executor's actual permission, checked once at the start (Jay 2026-11-09: 「平台維持完全存取」). Anything short of
// bypass permissions is put to Jay once as his own action; the run goes on either way.
function permissionOf(settings) {
  if (!settings) return null;
  const fullAccess = settings.permissionMode ? settings.permissionMode === 'bypassPermissions' : null;
  return {...settings, fullAccess, ...(fullAccess === false ? {ask:'執行對話權限是 ' + settings.permissionMode +
    '，不是略過權限：開工時登記一項 user_action 待決，請 Jay 把執行對話切成略過權限；只問一次，他沒切也照常進行。'} : {})};
}
function modelReminderOf(binding) {
  let reported = [];
  try {reported = read(path.join(run, 'model-reminders.json')).reported || [];} catch {}
  try {return require('./execution-wake.cjs').modelReminder(require('./pace.cjs').agentRuns(binding), {run,binding,mainModel:'claude', reported})?.text || null;} catch {return null;}
}
// After starting the watcher in the background, wait briefly until it reports a verified read.
function waitActive(seconds) {
  const end = Date.now() + seconds * 1000;
  let value = status();
  while (!value.active && Date.now() < end) {Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250); value = status();}
  return value;
}
// One call per wake: the pending event, brief, authorization sources and the single-event rules. A submission also
// carries the effective contract; progress and dispatch checks point to the authorization command instead.
function context() {
  const {binding,contract} = load(), state = read(path.join(run,'daemon-state.json')), event = state.pending;
  const node = process.execPath, script = path.join(__dirname,'supervise.cjs');
  if (!(event && event.id === inputArgument)) {
    // A handoff that arrived while another event was pending waits in the queue and comes after that one.
    const position = handoffQueue(run).findIndex(item => item.id === inputArgument) + 1;
    need(position > 0, 'No matching pending event; do not replay an old review');
    return {eventId:inputArgument, queued:true, position, current:event ? {id:event.id, kind:event.kind} : null,
      next:event ? 'Handle the current event first (context RUN ' + event.id + '); after its decision re-arm the watcher and this event arrives in order.'
        : 'No event is pending: if status shows no live watcher, re-arm it (watchArgv) and it promotes this event at once; never start a second watcher.',
      watchArgv:[node,path.join(__dirname,'claude-watch.cjs'),run]};
  }
  if(event.kind==='watch_outage')require('./watch-incidents.cjs').update(run,binding,event.id,{receivedAt:now()});
  const saved = review.persistSafe(run, event, binding), operational = ['progress_review','dispatch_review','continue'].includes(event.kind);
  // Reviewing a submission, the supervisor reads what the executor queued behind it: a newer submission is reviewed
  // first, and questions or blocks close with an acceptance and go on Jay's closing list.
  const queue = event.kind === 'submission' ? executorQueue().map(({id, kind, at, event:body}) => ({id, kind, at, text:body?.text ?? null})) : [];
  // Lanes (Jay 2026-12-02 2B): a lane's finished segment goes to the integrating mainline, and a lane without its own test
  // environment is told to hand over instead of submitting. The watcher cannot send, so the supervisor sends this message.
  const step = lanes.route(run, binding, event);
  if(event.kind==='submission'&&!step)require('./lane-delivery.cjs').receiveSubmission(run,event);
  const laneRoute = !step ? null : step.deferred ? {record:'代測結果已留原線，待排程確認接手。寫 observe，勿提前喚醒。'} : step.target === binding.executorId
    ? {reply:step.prompt, record:'寫 disposition reply，reply 照抄這段，照一般 reply 預檢、送給這條線並記 delivery'}
    : {executorDesktopId:lanes.all(run).find(lane => lane.executorId === step.target)?.executorDesktopId, message:'LONG_TASK_DELIVERY:' + event.id + '\n' + step.prompt,
      record:'用桌面送訊工具把 message 送到 executorDesktopId（整合線），再寫 disposition observe，回報的 status 與 messageId 寫在 laneDelivery'};
  const guide=require('./watch-flow.cjs').guide(run,event,'claude-code');
  return {eventId:event.id,...guide, stopped:fs.existsSync(path.join(run,'STOP')), event:saved, brief:brief(), ...(!operational ? {detail:event} : {}),
    ...(laneRoute ? {laneRoute} : {}),
    authorization:operational ? {command:'supervise.cjs authorization RUN', contractSha256:binding.contractSha256, contractStateSha256:contract.contractStateSha256 || null} : review.authorization(contract,binding),
    ...(event.kind === 'submission' ? {contract, ...(queue.length ? {queue} : {})} : {}),
    ...(event.kind === 'progress_review' ? {preflightArgv:[node,script,'progress-preflight',run,event.id]} : {}),
    ...(event.kind === 'dispatch_review' ? {preflightArgv:event.preflightArgv || [node,script,'dispatch-preflight',run,event.id]} : {}),
    instructions:guide.decisionGuide+'\n'+fs.readFileSync(path.join(__dirname,'../references/event-review.md'),'utf8'),
    watchArgv:[node,path.join(__dirname,'claude-watch.cjs'),run], holdArgv:[node,path.join(__dirname,'claude-hold.cjs'),run]};
}
// Read-only check before the supervisor calls the native desktop messaging tool. It cannot control that tool.
function decisionPreflight() {
  const expectedEvent = process.argv[5], expectedContract = process.argv[6], expectedState = process.argv[7];
  need(/^[a-f0-9]{64}$/.test(expectedEvent || ''), 'Expected event hash is required');
  need(/^[a-f0-9]{64}$/.test(expectedContract || ''), 'Expected locked contract hash is required');
  need(expectedState === '-' || /^[a-f0-9]{64}$/.test(expectedState || ''), 'Expected effective contract hash or - is required');
  need(!fs.existsSync(path.join(run, 'STOP')) && !fs.existsSync(path.join(run, 'PAUSED.json')), 'Run was stopped or paused');
  const {binding, contract} = load();
  need(binding.contractSha256 === expectedContract && (contract.contractStateSha256 || '-') === expectedState,
    'Contract or authorization state changed; refresh context');
  const state = read(path.join(run, 'daemon-state.json'));
  need(!['stopped', 'accepted'].includes(state.phase), 'Run was stopped or accepted');
  if(binding.workflowRevision===4&&state.pending)require('./watch-flow.cjs').checkDraft(run,state.pending,'claude-code',inputArgument);
  else need(inputArgument && path.isAbsolute(inputArgument), 'Use absolute decision draft path');
  const input = read(inputArgument), event = state.pending;
  need(event && event.id === input.eventId && !state.resolved?.[input.eventId], 'Pending event changed');
  const eventSha256 = crypto.createHash('sha256').update(JSON.stringify(require('./clock-safety.cjs').event(event,binding)) + '\n', 'utf8').digest('hex');
  need(eventSha256 === expectedEvent, 'Pending event content changed; refresh context');
  need(['reply','reject'].includes(input.disposition), 'Preflight is only for reply or reject');
  need(!Object.prototype.hasOwnProperty.call(input, 'delivery'), 'Draft must not contain a delivery receipt');
  require('./lane-delivery.cjs').requireReceived(run,event);
  const value = validateDecision(binding, contract, event, input, run);
  require('./rework.cjs').scope(run,binding,event,value);
  if (event.kind === 'progress_review') need(state.progressReviewPreflight === event.id, 'Run progress-preflight first');
  const parallel=event.kind==='progress_review'?parallelPreflight(binding,state,event):null;
  need(!(parallel?.status==='cleared'&&(event.reasons||[]).every(reason=>reason==='parallel_test_review')),
    'The long-test lead is no longer current; run progress-preflight again');
  if (event.kind === 'dispatch_review') {const current=stillCurrent(run, binding, state, event).current;
    need(current===true,current===null?'Dispatch sources unavailable; retain the event and retry after sources recover':'Dispatch event is no longer current');}
  const message = 'LONG_TASK_DELIVERY:' + event.id + '\n' + value.reply;
  return {eventId:event.id, eventSha256, disposition:value.disposition, contractSha256:binding.contractSha256,
    contractStateSha256:contract.contractStateSha256 || null, decisionSha256:hash(inputArgument),
    messageSha256:crypto.createHash('sha256').update(message, 'utf8').digest('hex'),...(parallel?{parallelTestReview:parallel}:{})};
}
function decision() {
  const {binding,contract} = load();
  const state = read(path.join(run,'daemon-state.json'));
  if(binding.workflowRevision===4&&state.pending)require('./watch-flow.cjs').checkDraft(run,state.pending,'claude-code',inputArgument);
  else need(inputArgument && path.isAbsolute(inputArgument), 'Use absolute decision path');
  const input=read(inputArgument),resolved=state.resolved?.[input.eventId];
  const event=state.pending?.id===input.eventId?state.pending:resolved?.event;
  need(event,'No matching pending or processed event');
  if (resolved) need(hash(inputArgument)===resolved.decisionSha256,'Processed decision changed');
  if (resolved && input.disposition === 'accept') return {eventId:event.id,disposition:'accept',valid:true,processed:true};
  // A decision processed before v0.25.1 may carry pendingApprovals; it stays valid as recorded.
  const {pendingApprovals:_legacy, ...current} = input;
  const value=validateDecision(binding,contract,event,resolved ? current : input,run);
  if (resolved) return {eventId:value.eventId,disposition:value.disposition,valid:true,processed:true};
  const rework=require('./rework.cjs');
  require('./lane-delivery.cjs').requireReceived(run,event);
  rework.scope(run,binding,event,value);
  if (event.kind==='progress_review') need(state.progressReviewPreflight===event.id,'Progress review requires current preflight before delivery');
  const queue = value.disposition==='accept' ? executorQueue() : [];
  const newer = queue.filter(item => item.kind==='submission').map(item => item.id);
  need(!newer.length, 'A newer submission is queued (' + newer.join(', ') + '): record this event as observe, reason "superseded by queued submission <id>", then review that submission');
  // A lane's finished segment was sent to the integrating mainline by the supervisor (context laneRoute).
  const laneStep = lanes.route(run, binding, event), handedOver = event.kind==='lane_ready' && !laneStep.deferred && laneStep.target!==binding.executorId;
  if (handedOver) need(value.disposition==='observe' && ['delivered','queued'].includes(input.laneDelivery?.status) && typeof input.laneDelivery.messageId==='string' && input.laneDelivery.messageId,
    'lane_ready：照 context 的 laneRoute 把 message 送給整合線，再寫 observe，送訊回報的 status 與 messageId 寫在 laneDelivery');
  if (value.disposition==='needs_user') return {eventId:value.eventId,disposition:value.disposition,valid:true,processed:false};
  if (value.disposition==='observe' && fs.existsSync(path.join(run,'STOP'))) {
    state.phase='stopped';save(path.join(run,'daemon-state.json'),state);
    return {eventId:value.eventId,disposition:value.disposition,valid:true,processed:false,reason:'Run was stopped before observe could be processed'};
  }
  if (!['accept','observe'].includes(value.disposition)) {
    const marker='LONG_TASK_DELIVERY:'+event.id;
    need(input.delivery?.marker===marker && ['delivered','queued'].includes(input.delivery.status) &&
      typeof input.delivery.messageId==='string' && input.delivery.messageId, 'Missing desktop message receipt');
    const requires=event.kind==='progress_review'?[marker,value.progressCheck.guidance]:[marker];
    // The desktop host holds a message for a busy executor until its turn ends, so a queued receipt cannot
    // be in the transcript yet. Record it as unconfirmed; the watcher confirms it when the row lands.
    if (!deliveryRecorded(binding.executorLog,requires)) {
      need(input.delivery.status==='queued',event.kind==='progress_review'?'Progress guidance not recorded in executor transcript':'Desktop delivery not recorded in executor transcript');
      (state.unconfirmedDeliveries ||= {})[event.id]={requires,messageId:input.delivery.messageId,queuedAt:now()};
    }
  }
  // Every instruction is tracked against a deadline; the clock wakes the supervisor if nothing acts on it.
  if (['reply','reject'].includes(value.disposition)) {
    const given = value.instruction;
    state.instruction = {eventId:event.id, what:given?.what || value.reply.replace(/\s+/g,' ').slice(0,200), doneWhen:given?.doneWhen || null,
      sentAt:Date.now(), deadlineMs:(given?.deadlineMinutes || INSTRUCTION_DEADLINE_MS / 60000) * 60000, misses:0, ...(given?.done?{done:given.done}:{})};
  }
  checkedWait.remember(state,value,binding);
  (state.resolved ||= {})[event.id]={event,decision:input,decisionSha256:hash(inputArgument),resolvedAt:now()};
  state.seen.push(event.id);state.pending=null;
  if (event.kind==='progress_review') {state.progressReviewPreflight=null;state.lastProgressReviewAt=Date.now();state.failedCommands={};}
  // A ruled review of a deploy run without a check ends it; another one needs another note and another repeat.
  if (event.kind==='dispatch_review'&&state.deployUncheckedEscalated&&event.dispatchIssueKeys?.includes(state.deployUncheckedEscalated.key)) delete state.deployUncheckedEscalated;
  // An executor whose turn ended on an event waits for this ruling (Jay 2026-10-15): its silence, idle and quiet-hour
  // clocks restart when the ruling is applied, not at its submission (GDB 05:07 and 08:10: a 21- and a 27-minute review
  // each ended in a silence check of an executor that had been waiting for the verdict). Clock reviews do not stop it.
  if (!['progress_review','dispatch_review'].includes(event.kind) && value.disposition!=='accept') state.lastDecisionAt=Date.now();
  require('./watch-flow.cjs').bundle(state);
  state.phase=value.disposition==='accept'?'accepted':'idle';
  if (state.phase==='accepted'){require('./task-policy.cjs').archive(binding,contract,value);state.acceptedAt=now();}
  // Questions and blocks queued behind an accepted submission close with it; the supervisor lists them for Jay.
  for (const item of queue) {
    state.resolved[item.id]={event:item.event || {id:item.id, kind:item.kind}, closedWithAcceptance:event.id};
    state.seen.push(item.id);
    if (item.eventHash) (state.handoffEvents ||= {})[item.id]=item.eventHash;
  }
  save(path.join(run,'daemon-state.json'),state);
  for (const item of queue) fs.rmSync(item.file, {force:true});
  rework.recordRuling(run,event,value);
  // V4: each lane's ruling on a shared review becomes that lane's own cross-lane row (R5L-1). The next dispatch check lists
  // each lane's notice as lane_delivery_due, and the row stays open until that lane's own receipt.
  const dispositions=binding.workflowVersion===11&&binding.workflowRevision===4?require('./lane-coordination.cjs').dispose(run,event,value):[];
  // The task is accepted: every other lane stops with it.
  if (state.phase==='accepted') for (const lane of lanes.all(run)) if (lane.run!==run) fs.writeFileSync(path.join(lane.run,'STOP'),now()+'\n');
  // The watcher ended at the wake that raised this ruling, so the page is written once more as the run closes (UI-N12, as
  // native-watch does on Codex): clock times only, and a listed instruction's deadline is no longer tracked.
  if (state.phase==='accepted') try {
    const snapshot=snapshotOf(binding);
    require('./dashboard.cjs').write(run,{binding,state,snapshot,paced:pace.inFlight(binding,snapshot,Date.now(),state.sleeps,state.lastExecutorWorkAt),
      alive:false,hold:holdAlive(run),paused:fs.existsSync(path.join(run,'PAUSED.json'))});
  } catch (error) {state.dashboardError={message:error.message,at:now()};save(path.join(run,'daemon-state.json'),state);}
  if (handedOver && laneStep.handoff) require('./telemetry-hook.cjs').append(lanes.taskFile(run,'lane-handoffs.jsonl'),JSON.stringify({at:now(),eventId:event.id,...laneStep.handoff,messageId:input.laneDelivery.messageId})+'\n');
  // A failed criterion of a segment another lane works on goes back to that lane with the ruling (Jay 2026-12-02).
  const laneRework = lanes.reworkTargets(run,binding,value).flatMap(lane=>{
    const message='LONG_TASK_LANE_REWORK：監督對 '+event.id+' 的判定裡，'+lane.criteria.join('、')+' 屬於你這條線（'+lane.id+'）。請依判定處理。\n'+value.reply;
    if(require('./lane-schedule.cjs').rework(lane.run,event.id,message))return [];
    return [{...lane,executorDesktopId:lanes.all(run).find(item=>item.id===lane.id)?.executorDesktopId,message}];
  });
  return {eventId:value.eventId,disposition:value.disposition,valid:true,processed:true,
    ...require('./knowledge-recovery.cjs').closing(run,state),
    ...(queue.length ? {closedWithAcceptance:queue.map(({id, kind}) => ({id, kind}))} : {}),
    ...(laneRework.length ? {laneRework, next:'用桌面送訊工具把每筆 laneRework 的 message 送到它的 executorDesktopId'} : {}),
    ...(dispositions.length ? {laneDispositions:dispositions.map(({key,lane,owner,action,state})=>({key,lane,owner,action,state})),
      next:'逐線處置已記在跨線待辦。下一次派工檢查會把每條線的通知列成 lane_delivery_due，照它的 target 與 prompt 用桌面送訊工具送出；各線在自己的對話登記回執'} : {})};
}
// A pause or stop must come from words that reached the supervisor in this turn: typed by Jay (origin human) or
// forwarded by another desktop chat (origin peer). A compaction summary replays older messages with no time; on
// 2026-10-12 a Codex supervisor acted on a pause lifted the day before and stopped work for 5 hours.
// An answer, a resume or more lanes lets work go on or grows it, so its quote must also be cut where Jay's words break
// (contract-state findQuote): "先不要恢復" never yields "恢復". Wrongly taking a pause costs less than blocking one,
// so a pause or stop only has to be this turn's.
const WHOLE_QUOTE = new Set(['Answer', 'Resume', 'Lanes']);
function freshQuote(binding, action, quote = inputArgument) {
  need(typeof quote === 'string' && quote.trim(), action + " needs Jay's exact words");
  if(action==='Answer'&&binding.workflowRevision===4){
    const proof=require('./acceptance-protocol.cjs').humanMessage(binding,binding.supervisorId,quote,{since:0,current:true});
    need(proof,'待決答覆須核實本回合的真人原話，另有原件請附 source。引文頭或尾落在字中間也會被拒，可能把原意截反。請引用到標點、空白處或整句。引文中間的空白與換行要和原話相同，頭尾的空白不計');
    return proof;
  }
  const file = binding.supervisorLog;
  if (!file || !fs.existsSync(file)) return;
  const size = fs.statSync(file).size, length = Math.min(size, 32 * 1024 * 1024), buffer = Buffer.alloc(length), fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buffer, 0, length, size - length); } finally { fs.closeSync(fd); }
  const rows = buffer.toString('utf8').split('\n').map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
  const start = rows.findLastIndex(row => row.type === 'assistant' && !row.isSidechain && (row.message?.stop_reason === 'end_turn' || row.isApiErrorMessage));
  // Claude Code's own reminders inside a row are dropped as for a new case (acceptance-protocol typed), leaving no break
  // of their own, so they neither count as Jay's words nor split his.
  const typed = require('./acceptance-protocol.cjs').typed;
  const found = rows.slice(start + 1).filter(row => !replayed(row) && (['human','peer'].includes(inputSource(row)) || row.type === 'attachment'))
    .map(row => contractState.findQuote(typed(deliveredText(row)), quote));
  need(found.some(result => result !== 'absent'), action + ' quote did not reach the supervisor in this turn; it may be an old message replayed after ' +
    'compaction. Check the decision ledger and pause-history.jsonl before acting（這句不是本回合收到的話，可能是壓縮後重現的舊訊息；先查決策帳與暫停紀錄）');
  need(!WHOLE_QUOTE.has(action) || found.includes(''), action + ' quote is cut inside the words received this turn' +
    '（本回合原話裡有這句，但引文頭或尾落在字中間，可能把原意截反。請引用到標點、空白處或整句）');
}
// Stopping the task stops every lane; stopping a lane's folder stops that lane only.
function stop() {
  const {binding}=load();freshQuote(binding,'Stop');
  if (binding.lane) fs.writeFileSync(path.join(run,'STOP'),now()+'\n');
  else lanes.setSwitch(run,'STOP',now()+'\n');
  return {run,stopRequested:true,quote:inputArgument};
}
// Jay's pause: the watcher keeps delivering real executor events but wakes no model for clocks or dispatch checks.
function pause() {
  const {binding} = load();
  freshQuote(binding, 'Pause');
  lanes.setSwitch(run, 'PAUSED.json', JSON.stringify({quote:inputArgument, at:now()}, null, 2) + '\n');
  return {run, paused:true};
}
function resume() {
  const {binding}=load(),file=path.join(run,'PAUSED.json');
  if (!fs.existsSync(file)) return {run, paused:false};
  contractState.supervisorOnly(binding);freshQuote(binding,'Resume',inputArgument);
  const task=lanes.taskRun(run);
  // A resume stopped between these two writes left PAUSED.json beside the written record, and the next resume wrote a
  // second record of the same pause, which the measurement keeps as a conflict (r4_measure note 6). A pause already
  // recorded is not recorded again, so resuming again finishes the first resume by clearing the switch.
  const paused=read(file),journal=lanes.taskFile(run,'pause-history.jsonl');
  const recorded=fs.existsSync(journal)&&fs.readFileSync(journal,'utf8').split('\n').some(line=>{try{return JSON.parse(line).at===paused.at;}catch{return false;}});
  if(!recorded)require('./telemetry-hook.cjs').append(journal,JSON.stringify({...paused,resumedAt:now(),resumeQuote:inputArgument})+'\n');
  lanes.clearSwitch(run,'PAUSED.json');
  const reservations=require('./lane-schedule.cjs').reconcile(task);
  const watchers=lanes.all(task).map(l=>{
    const health=require('./watch-health.cjs').outageOf(l.run);
    return {id:l.id,phase:health.state?.phase,health:health.ended?'ended':health.kind||(health.processUnknown?'unknown':'observed'),detail:health.detail||null};
  });
  return {run,paused:fs.existsSync(path.join(task,'PAUSED.json')),resumed:true,watchers,reserved:reservations.map(l=>l.id)};
}
// Lanes (Jay 2026-12-02 4A): a running task gets more lanes only after Jay confirmed the number this turn.
function laneLimit() {
  need(inputArgument && path.isAbsolute(inputArgument), 'Use absolute lanes input path');
  const {binding} = load(), input = read(inputArgument);
  contractState.supervisorOnly(binding);
  freshQuote(binding, 'Lanes', input.quote);
  return lanes.confirm(run, input);
}
// A new lane bound to its own desktop executor chat, which got its prompt with a unique bind marker, as at init.
function laneAdd() {
  need(inputArgument && path.isAbsolute(inputArgument), 'Use absolute lane input path');
  const {binding} = load(), input = read(inputArgument);
  contractState.supervisorOnly(binding);
  need(typeof input.executorId === 'string' && /^[a-f0-9-]{36}$/.test(input.executorId), 'A visible desktop executor session is required');
  need(typeof input.executorDesktopId === 'string' && /^local_[a-f0-9-]{36}$/.test(input.executorDesktopId) &&
    ![binding.executorDesktopId, binding.supervisorDesktopId, ...lanes.all(run).map(lane => lane.executorDesktopId)].includes(input.executorDesktopId), 'executorDesktopId 要是這條線自己的桌面執行對話');
  need(typeof input.executorMarker === 'string' && /^LONG_TASK_BIND:[a-f0-9-]{36}$/.test(input.executorMarker), 'Missing unique executor marker');
  need(typeof input.executorPrompt === 'string' && input.executorPrompt.includes(input.executorMarker), 'Executor prompt must contain its bind marker');
  const executorLog = transcript(input.executorId);
  let markerOffset = -1, position = 0;
  for (const line of fs.readFileSync(executorLog, 'utf8').split('\n')) {
    try {const row = JSON.parse(line); if (row.type === 'user' && row.entrypoint === 'claude-desktop' &&
      JSON.stringify(row.message?.content || '').includes(input.executorMarker)) markerOffset = position + Buffer.byteLength(line) + 1;} catch {}
    position += Buffer.byteLength(line) + 1;
  }
  need(markerOffset >= 0, 'Executor prompt was not sent from Claude Desktop');
  const lane = lanes.add(run, input, contractState.effective(run, binding).criteria.map(item => item.id), {executorId:input.executorId,
    files:{'executor-prompt.txt':input.executorPrompt},
    binding:dir => ({executorDesktopId:input.executorDesktopId, executorMarker:input.executorMarker, executorLog,
      promptSha256:hash(path.join(dir, 'executor-prompt.txt'))}),
    state:{phase:'idle', executorOffset:markerOffset, turnText:[], seen:[], pending:null, reads:0, lastExecutorActivityAt:Date.now()}});
  return {...lane, next:'在本對話的 App 背景 Bash 用 claude-watch.cjs 啟動 ' + lane.run + ' 的背景監看。這個對話只做區段 ' + lane.id + '（區段表已記下），區段通過後背景監看自己停，對話保留到任務結束'};
}
// Decisions waiting on Jay (runtime 待決帳): raise, reopen, withdraw or answer items in the run's ledger. An answer is
// Jay's words received this turn (the pause rule), kept in a saved snapshot, or an amendment already recorded.
function pendingChange() {
  need(inputArgument && path.isAbsolute(inputArgument), 'Use absolute pending change path');
  const {binding} = load();
  return pending.apply(run, read(inputArgument), {binding, checkQuote:quote => freshQuote(binding, 'Answer', quote)});
}
// A locked source archived to a new place: only an exact hash match at an allowed path is registered.
function relocateSources() {
  need(inputArgument && path.isAbsolute(inputArgument), 'Use absolute source relocation input path');
  need(run && fs.existsSync(path.join(run, 'binding.json')), 'Run not initialized');
  const binding = read(path.join(run, 'binding.json'));
  need(hash(path.join(run, 'contract.json')) === binding.contractSha256, 'Locked contract changed');
  const contract = contractState.effective(run, binding), input = read(inputArgument);
  need(input?.schema === 1 && Array.isArray(input.entries) && input.entries.length > 0, 'Invalid source relocation input');
  const locked = new Map(contract.sources.map(source => [source.path, source])), seen = new Set();
  for (const entry of input.entries) {
    const source = locked.get(entry?.originalPath);
    need(source && !seen.has(entry.originalPath), 'Relocation must identify one locked source exactly');
    need(entry.sha256 === source.sha256 && path.isAbsolute(entry.relocatedPath) && entry.relocatedPath !== entry.originalPath,
      'Relocation must preserve the locked source hash at another absolute path');
    const real = contractState.within(entry.relocatedPath, binding.allowedRoots);
    need(real && hash(real) === source.sha256, 'Relocated source missing, outside allowed roots or changed');
    seen.add(entry.originalPath);
  }
  const manifest = {schema:1, contractSha256:binding.contractSha256, entries:input.entries, registeredAt:now()};
  save(path.join(run, 'source-relocations.json'), manifest);
  validateContract(contract, {run, binding});
  return {run, relocated:manifest.entries.length, manifest:path.join(run, 'source-relocations.json')};
}
// A work root added after init (V4 #013). acceptance-audit registerRoot checks the caller, the folder, its repository
// and Jay's words, then writes the record and every lane's allowed roots.
function addRoot() {
  need(inputArgument && path.isAbsolute(inputArgument), 'Use absolute add-root input path');
  return require('./acceptance-audit.cjs').registerRoot(run, load().binding, read(inputArgument));
}
// The binding is changed as it is on disk, under the lock every writer of it holds (lanes.updateBinding).
function attachDispatch(){load();lanes.updateBinding(run,binding=>{binding.dispatchAudit={snapshot:'dispatch.json',attachedAt:now(),...binding.dispatchAudit,enabled:true};});fs.writeFileSync(path.join(run,'DISPATCH_AUDIT'),now()+'\n');return {run,dispatchAudit:true,snapshot:path.join(run,'dispatch.json')};}
function dispatchPreflight(){
  const {binding}=load(),state=read(path.join(run,'daemon-state.json'));
  need(state.pending?.id===inputArgument&&state.pending.kind==='dispatch_review','No matching pending dispatch review');
  const result=stillCurrent(run,binding,state,state.pending);
  if(result.current===false){releaseAnnounced(state,state.pending);(state.resolved||={})[state.pending.id]={event:state.pending,obsolete:true};state.seen.push(state.pending.id);state.pending=null;state.phase='watching';}
  else if(result.current===null){(state.deferredDispatchEvents||={})[state.pending.id]=state.pending;state.pending=null;state.phase='watching';}
  save(path.join(run,'daemon-state.json'),state);
  return {eventId:inputArgument,current:result.current,...(result.current===null?{deferred:true,reason:'Source unavailable; event saved for automatic recheck while other events continue.'}:{}),snapshot:path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json')};
}
function progressPreflight(){const {binding}=load(),state=read(path.join(run,'daemon-state.json'));need(state.pending?.id===inputArgument&&state.pending.kind==='progress_review','No matching pending progress review');const processAt=pace.inFlight(binding,snapshotOf(binding),Date.now(),state.sleeps).processActivityAt||0;
  // Only silence and a changed wait end with new activity; overdue, like the other clock reasons, asks about the
  // baseline and scope of a package that is still busy (rule A, Jay 2026-10-13).
  const parallel=parallelPreflight(binding,state,state.pending),onlyParallel=(state.pending.reasons||[]).every(reason=>reason==='parallel_test_review');
  const current=!fs.existsSync(path.join(run,'STOP'))&&!(onlyParallel&&parallel?.status==='cleared')&&(!quietReview(state.pending)||fs.statSync(binding.executorLog).size===state.executorOffset&&Date.now()-Math.max(state.lastExecutorActivityAt,subagentActivityAt(binding),processAt,state.lastProgressReviewAt||0,state.lastDecisionAt||0)>=PROGRESS_REVIEW_MS);if(current)state.progressReviewPreflight=state.pending.id;else{(state.resolved||={})[state.pending.id]={event:state.pending,obsolete:true};state.seen.push(state.pending.id);state.pending=null;state.progressReviewPreflight=null;state.phase='watching';}save(path.join(run,'daemon-state.json'),state);return {eventId:inputArgument,current,...(parallel?{parallelTestReview:parallel}:{})};}
(async()=>{
  try {
    const value=command === 'lane-seat' ? (load(),require('./lane-schedule.cjs').command(run,read(inputArgument)))
    : command === 'verification-plan' || command === 'human-qa' ? (()=>{
      const {binding,contract}=load();
      return require('./acceptance-protocol.cjs')[command==='human-qa'?'prepare':'inventory'](run,binding,contract,read(inputArgument));
    })()
    : command === 'segment-action' ? (load(),require('./segment-actions.cjs').record(run,read(inputArgument)))
    : command === 'cross-lane' ? (load(),require('./lane-coordination.cjs').update(run,read(inputArgument)))
    : command==='attach-acceptance'?contractState.attachAcceptance(run,load().binding,read(inputArgument))
      :command==='amend'?pending.amend(run,load().binding,read(inputArgument))
      :command==='effective-contract'?contractState.effective(run,load().binding)
      :command==='init'?init():command==='status'?(inputArgument==='--wait-active'?waitActive(Number(process.argv[5])||10):status())
      :command==='brief'?brief():command==='context'?context()
      :command==='authorization'?(()=>{const {binding,contract}=load();return review.authorization(contract,binding);})()
      :command==='pause'?pause():command==='resume'?resume():command==='relocate-sources'?relocateSources():command==='add-root'?addRoot()
      :command==='decision-preflight'?decisionPreflight():command==='decision'?decision():command==='stop'?stop()
      :command==='pending'?pendingChange():command==='ask'?(load(),pending.ask(run))
      // Jay hears about the batch on his phone too (Jay 2026-10-29), one push per batch.
      :command==='shown'?await pending.pushShown(run,pending.shown(run,process.argv.slice(4),{binding:load().binding}),'Claude 的監督對話')
      :command==='segments'?segmentTable():command==='efficiency'?efficiencyTable():command==='attach-dispatch'?attachDispatch():command==='dispatch-preflight'?dispatchPreflight()
      :command==='progress-preflight'?progressPreflight()
      :command==='lanes'?laneLimit():command==='lane'?laneAdd()
      :command==='deploy'?deployTable():command==='live-test'?liveTest()
      :(()=>{throw Error('Commands: init RUN INPUT, lanes RUN FILE, lane RUN FILE, deploy RUN FILE, live-test RUN FILE, status RUN [--wait-active SECONDS], brief RUN, context RUN EVENT_ID, authorization RUN, decision-preflight RUN FILE EVENT_HASH CONTRACT_HASH STATE_HASH_OR_DASH, decision RUN FILE, pending RUN CHANGE.json, ask RUN, shown RUN KEY..., amend RUN FILE, effective-contract RUN, attach-acceptance RUN FILE, relocate-sources RUN FILE, add-root RUN FILE, segments RUN FILE, efficiency RUN FILE, attach-dispatch RUN, dispatch-preflight RUN EVENT_ID, progress-preflight RUN EVENT_ID, pause RUN QUOTE, resume RUN [QUOTE], stop RUN QUOTE; start the desktop watcher in App background Bash');})();
    if(!['status','brief','effective-contract','authorization','dispatch-preflight','decision-preflight','progress-preflight'].includes(command))require('./telemetry-hook.cjs').capture(run,command==='context'&&!value?.queued?{reviewEventId:value.eventId}:{});
    console.log(JSON.stringify(value));
  } catch(error) {console.error(error.message);process.exitCode=1;}
})();
