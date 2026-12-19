#!/usr/bin/env node
const fs = require('node:fs');
const contractState = require('./contract-state.cjs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { hash, read, need, validateContract, validateDecision } = require('./guard.cjs');
const { stillCurrent } = require('./dispatch-audit.cjs');
const pace = require('./pace.cjs');
const pending = require('./pending-decisions.cjs');
const login = require('./login-check.cjs');
const segments = require('./segments.cjs');
const segmentTests = require('./segment-tests.cjs');
const efficiency = require('./efficiency.cjs');
const lanes = require('./lanes.cjs');
const [command, runArg, other] = process.argv.slice(2);
const run = runArg && path.resolve(runArg);
const now = () => new Date().toISOString();
function write(file, value) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(file + '.tmp', file);
}
function load() {
  need(run && fs.existsSync(path.join(run, 'binding.json')), 'Run not initialized');
  const binding = read(path.join(run, 'binding.json'));
  if(command==='amend')contractState.recover(run,binding,read(other));
  const contractFile = path.join(run, 'contract.json');
  need(hash(contractFile) === binding.contractSha256, 'Locked contract changed');
  return { binding, contract: validateContract(contractState.effective(run,binding), {run, binding}) };
}
function currentTurn(threadId) {
  if (process.env.CODEX_TURN_ID) return process.env.CODEX_TURN_ID;
  const file = pace.sessionFile(threadId);
  need(file, 'Cannot find the supervisor session log for ' + threadId + ' under CODEX_HOME/sessions, including compacted segments');
  const starts = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(row => row && row.type === 'event_msg' && row.payload.type === 'task_started');
  need(starts.length > 0, 'Cannot identify current supervisor turn');
  return starts[starts.length - 1].payload.turn_id;
}
function init() {
  need(run && other && path.isAbsolute(run) && path.isAbsolute(other), 'Use absolute run and input paths');
  need(!fs.existsSync(run), 'Run already exists; resume the existing monitor');
  const input = read(other);
  need(path.isAbsolute(input.projectRoot) && fs.existsSync(input.projectRoot), 'Missing project root');
  need(typeof input.executorId === 'string' && input.executorId && typeof input.supervisorId === 'string' && input.supervisorId, 'Bind exact conversations');
  need(input.executorId !== input.supervisorId, 'Executor and supervisor must be different conversations');
  need(!input.executorCursor || typeof input.executorCursor === 'string', 'Invalid executor cursor');
  need(!input.executorCursor || (typeof input.executorBaselineTurnId === 'string' && input.executorBaselineTurnId), 'Existing executor needs its latest turn ID as baseline');
  if (process.env.CODEX_THREAD_ID) need(process.env.CODEX_THREAD_ID === input.supervisorId, 'Run must be initialized from its supervisor conversation');
  need(Array.isArray(input.allowedRoots) && input.allowedRoots.includes(input.projectRoot) && input.allowedRoots.every(root => path.isAbsolute(root) && fs.existsSync(root)), 'Invalid allowed roots');
  // The same task continued from another run keeps that run's contract, every registered user grant and Jay's open
  // questions; every check runs before the run directory exists, so a refusal leaves nothing half made.
  const { contract, inherited } = contractState.startContract(input);
  validateContract(contract, inherited ? { run: inherited.run, binding: inherited.binding } : {});
  // The supervisor's segment table may come with the contract (Jay 2026-11-25); it is checked before the run exists.
  const criterionIds = (inherited ? contractState.effective(inherited.run, inherited.binding) : contract).criteria.map(item => item.id);
  const checkedSegments = input.segments === undefined ? null : segments.validate(input.segments, criterionIds, new Set(Object.keys(input.efficiency?.criteria || {})));
  // Efficiency expectations of the real-run criteria, written at opening like the segment table (Jay 2026-11-27).
  if (input.efficiency !== undefined) efficiency.validate(input.efficiency?.criteria, new Set(criterionIds));
  // Every login the task uses was checked before Jay was asked anything (start step 1); the same list goes into the
  // run here, so the hourly check never starts empty (the 2026-10-13 v117 run had no login list at all).
  need(Array.isArray(input.loginSites), 'loginSites is required: the login list checked at start step 1 with login-check.cjs, or [] when the task uses no login');
  login.validate(input.loginSites);
  // The production hosts come from the environment table written at the opening (Jay 2026-12-01: registering them was
  // only asked in the skill text, so a run could start with the production-write notice off). [] says the task has no
  // production environment; a run continued from another keeps that run's list unless a new one is given.
  const carriedHosts = Boolean(inherited?.files.includes('production.json'));
  need(input.production !== undefined || carriedHosts, 'production is required: the production hosts of the environment table, as the aliases and addresses commands use, or [] when this task has no production environment');
  const hosts = input.production === undefined ? null : Array.isArray(input.production) ? [...new Set(input.production.map(host => String(host).trim()))] : [' '];
  need(!hosts || hosts.every(host => /^[\w.:@-]+$/.test(host)), 'production lists hosts, one alias or address each without spaces');
  // How the task deploys (segment-tests.cjs, v1.29.0), from the environment table like the production hosts: null says it
  // has no deploy to verify; a run continued from another keeps that run's entry unless a new one is given.
  need(input.deploy !== undefined || Boolean(inherited?.files.includes('deploy.json')), 'deploy is required: {"commands":[the deploy commands the mainline types],"minutes":about how long one deploy takes,"repo":"the git repo of the deployed commits"}, or null when this task has no deploy to verify');
  // The supervisor's opening research of outside references and the environment (Jay 2026-11-28), from its own subagent.
  const expertDesk=require('./consultation.cjs').desk(input.expertDesk||inherited?.binding?.expertDesk,'codex');
  const priorArt = require('./rework.cjs').openingResearch(run, { expertDesk,executorId: input.supervisorId, platform: 'codex',
    createdAt: new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString() }, input.priorArt, { inherited: Boolean(inherited) });
  // The opening interview's decision tree (Jay 2026-12-02 11A): every branch settled, the two roots by Jay, and his confirmation.
  const intake = require('./rework.cjs').openingIntake(run, input.intake, { inherited: Boolean(inherited), priorArt,
    binding: {expertDesk, platform: 'codex', supervisorId: input.supervisorId, allowedRoots: input.allowedRoots, sources: contract.sources} });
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
  const fourth=input.fourthExecutorModel && require('./model-fallback.cjs').availableFourth(input.fourthExecutorModel);
  if(input.fourthExecutorModel)need(fourth,'The fourth executor model and effort must be in the current Codex catalog');
  const modelPolicy=require('./model-fallback.cjs').modelPolicy(input.modelPolicy!==undefined || input.modelFallback!==undefined ? input : inherited?.binding||{});
  fs.mkdirSync(path.dirname(run), { recursive: true });
  fs.mkdirSync(run, { recursive: false });
  if (inherited) for (const name of inherited.files) fs.copyFileSync(path.join(inherited.run, name), path.join(run, name));
  else write(path.join(run, 'contract.json'), input.contract);
  login.write(run, input.loginSites);
  if (hosts) write(path.join(run, 'production.json'), {hosts, at:now()});
  if (deploy !== undefined) write(path.join(run, 'deploy.json'), {deploy, at:now(), inProgress:[]});
  if (priorArt) write(path.join(run, 'prior-art.json'), priorArt);
  if (intake) write(path.join(run, 'intake.json'), intake);
  // The number of lanes Jay settled in the interview (Jay 2026-12-02 2A); a run without it has the single lane main.
  const laneBranch = intake?.branches.find(branch => branch.id === 'lanes');
  if (intake) lanes.confirm(run, {limit:intake.lanes, quote:laneBranch.quote, at:laneBranch.at || intake.confirmed.at});
  if (input.segments !== undefined) segments.write(run, input.segments, criterionIds, {workflowRevision, projectRoot:input.projectRoot, allowedRoots:input.allowedRoots.concat(run)});
  if (input.efficiency !== undefined) efficiency.write(run, {allowedRoots:input.allowedRoots}, input.efficiency, new Set(criterionIds));
  // One page of formats and commands to reread after compaction instead of the whole skill (Jay 2026-10-29).
  fs.copyFileSync(path.join(__dirname, '..', 'references', 'formats.md'), path.join(run, '格式摘要.md'));
  const binding = {
    workflowVersion,workflowRevision,expertDesk,
    ...(fourth?{fourthExecutorModel:fourth}:{}),
    modelPolicy, platform: 'codex', projectRoot: input.projectRoot, allowedRoots: input.allowedRoots.concat(run),
    executorId: input.executorId, supervisorId: input.supervisorId,
    callerTurnId: currentTurn(input.supervisorId),
    contractSha256: hash(path.join(run, 'contract.json')), dispatchAudit:{enabled:input.dispatchAudit!==false,snapshot:'dispatch.json',acceptance:true}, createdAt: now(),
    ...(inherited ? { contractStateSha256: inherited.contractStateSha256 || undefined, inheritedFrom: { ...inherited.summary, contractStateSha256: inherited.contractStateSha256, at: now() } } : {})
  };
  write(path.join(run, 'binding.json'), binding);
  write(path.join(run, 'daemon-state.json'), {
    phase: 'starting', cursor: input.executorCursor || null, seen: input.executorBaselineTurnId ? [input.executorBaselineTurnId] : [], messages: [], pending: null,
    inflight: null, reads: 0, starts: 0
  });
  return { run, executorId: binding.executorId, supervisorId: binding.supervisorId, ...opening,criteria:contract.criteria.length,logins: input.loginSites.length, production: hosts || read(path.join(run, 'production.json')).hosts, ...(inherited ? { inherited: inherited.summary } : {}) };
}
function status() {
  const { binding } = load();
  const state = read(path.join(run, 'daemon-state.json'));
  const readyPath = path.join(run, 'native-ready.json');
  const ready = fs.existsSync(readyPath) ? read(readyPath) : null;
  const probe = require('./process-probe.cjs').probe;
  const alive = ready && ready.pid === state.pid ? probe(ready.pid) : null;
  // A PID probe is not an App read; unknown means do not claim active or automatically restart.
  const runtimePath = path.join(run, 'runtime-state.json'), runtime = fs.existsSync(runtimePath) ? read(runtimePath) : null;
  const parentAlive = runtime ? probe(runtime.pid) : null;
  // The App ended the parent but the watcher, in its own process group, still runs (v1.2.1): the start command takes
  // it over without a second watcher. Paths are quoted: a run directory may hold spaces or parentheses.
  const orphaned = alive === true && parentAlive === false;
  const suspended=binding.workflowRevision===4&&(require('./watch-incidents.cjs').paused(run)||['accepted','stopped'].includes(state.phase));
  const quote = text => "'" + String(text).replace(/'/g, "'\\''") + "'";
  const startCommand = quote('/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node') + ' ' + quote(path.join(__dirname, 'run-watch.cjs')) + ' ' + quote(run);
  const outage = fs.existsSync(path.join(run, 'watch-health.json')) ? read(path.join(run, 'watch-health.json')).open || null : null;
  const health = state.appHealth || {};
  const response=state.pending&&state.supervisorWake?.[state.pending.id];
  return {
    run, executorId: binding.executorId, supervisorId: binding.supervisorId,
    ...require('./watch-incidents.cjs').outstanding(run,binding),
    // Every lane of the task (Jay 2026-12-02): run status on a lane's folder for that lane's watcher.
    lane: binding.lane?.id || lanes.MAIN, lanes: lanes.all(run).map(({id, run: dir, executorId, environment}) => ({id, run: dir, executorId, environment})),
    // The system clock, for every time written this turn (2026-11-10): copy it, never estimate or convert by hand.
    nowTaipei: require('./execution-wake.cjs').taipei(),
    phase: state.phase, active: ['watching', 'awaiting_decision', 'needs_user'].includes(state.phase) ? alive : false,
    readVerified: Boolean(ready && ready.readVerified && ready.executorId === binding.executorId), readVerifiedAt:ready?.at || null,
    reads: state.reads, messages: state.messages.length, acceptedAt: state.acceptedAt || null,
    ...require('./knowledge-recovery.cjs').closing(run,state),
    // Skill-error registrations not yet received by the error-log chat, and recovered watch incidents not yet judged
    // whether the skill caused them (Jay 2026-12-19, skill-issues.cjs).
    ...require('./skill-issues.cjs').status(run,binding),
    // An amendment waits for both to be empty (contract-state safePoint).
    pending: state.pending?.id || null, inflight: state.inflight ? { key: state.inflight.key, phase: state.inflight.phase || null } : null,
    pendingDecision:state.pending?{eventId:state.pending.id,since:state.pending.at||null,
      finishedWithoutDecision:Boolean(response?.completionRecovery&&!fs.existsSync(require('./decision-commit.cjs').file(run,state.pending.id))),
      reminderSentAt:response?.completionWakeSentAt?new Date(response.completionWakeSentAt).toISOString():null}:null,
    error: state.error || null,
    // The latest question push that did not reach Jay's phone (Jay 2026-11-09): say so first in the next reply to him.
    questionPush: pending.pushProblem(run),
    // Work roots registered after init by add-root, each with its folder, repository, purpose, route and the words or source behind it.
    ...require('./acceptance-audit.cjs').addedRoots(run),
    watch: { parentAlive, orphaned, heartbeatAt: runtime?.heartbeatAt || null, lastReadAt: state.lastReadAt || null,
      appHealth: health.failingSince ? { failingSince: health.failingSince, kind: health.kind || null, lastError: health.lastError || null } : null,
      outage, restartCommand: suspended || parentAlive !== false || alive !== false ? null : startCommand, remountCommand: !suspended && orphaned ? startCommand : null }
  };
}
// The fixed steps of an event turn in two calls instead of four (Jay 2026-11-12; A WebRPA's supervisor made 1,407 such
// calls in five days, each carrying its whole context): context reports whether the watch runs, so a turn the watch
// itself woke need not run the start command first, and a committed decision returns the turn-end status.
function watchNow() {
  let s;
  // A status that cannot be read is reported, not fatal: the supervisor then runs the start command and status itself.
  try { s = status(); } catch (error) { return { unavailable: error.message }; }
  return { ...(s.watchIncidents?{watchIncidents:s.watchIncidents}:{}),nowTaipei: s.nowTaipei, phase: s.phase, active: s.active, pendingDecision: s.pendingDecision, questionPush: s.questionPush, error: s.error,
    ...(s.knowledgeRecovery ? {knowledgeRecovery:s.knowledgeRecovery} : {}),
    ...(s.knowledgeRecoveryError ? {knowledgeRecoveryError:s.knowledgeRecoveryError} : {}),
    ...(s.skillIssues ? {skillIssues:s.skillIssues} : {}),
    ...(s.skillIssuesError ? {skillIssuesError:s.skillIssuesError} : {}),
    watch: { parentAlive: s.watch.parentAlive, orphaned: s.watch.orphaned, outage: s.watch.outage, restartCommand: s.watch.restartCommand, remountCommand: s.watch.remountCommand } };
}
function snapshotOf(binding) {try {return read(path.join(run, binding.dispatchAudit?.snapshot || 'dispatch.json'));} catch {return null;}}
// The last assistant texts of the executor, read from its rollout's tail. Tool output fills a Codex rollout
// (the 2026-10-08 executor: 5.6 MB, its last message 667 KB from the end), so the window grows until it has them.
function executorTail(file, count = 3) {
  if (!file) return [];
  const size = fs.statSync(file).size;
  let texts = [];
  for (let length = 262144; ; length *= 4) {
    length = Math.min(size, length);
    const buffer = Buffer.alloc(length), fd = fs.openSync(file, 'r');
    try {fs.readSync(fd, buffer, 0, length, size - length);} finally {fs.closeSync(fd);}
    texts = [];
    for (const line of buffer.toString('utf8').split('\n')) {
      try {const row = JSON.parse(line), item = row.payload; if (row.type !== 'response_item' || item?.type !== 'message' || item.role !== 'assistant') continue;
        const text = (item.content || []).filter(block => block.type === 'output_text').map(block => block.text).join('\n').trim();
        if (text) texts.push({at: row.timestamp, text: text.slice(-600)});} catch {}
    }
    if (texts.length >= count || length === size || length >= 16777216) return texts.slice(-count);
  }
}
// Everything one review needs, in one call: the event, whether the watcher runs, pace against baselines, the
// executor's latest words and the dispatch picture, instead of probing file by file.
function brief() {
  const {binding} = load(), state = read(path.join(run, 'daemon-state.json')), snapshot = snapshotOf(binding);
  const paced = pace.inFlight(binding, snapshot, Date.now(), state.sleeps, state.lastExecutorWorkAt), iso = value => value ? new Date(value).toISOString() : null;
  const resolved = Object.entries(state.resolved || {}).slice(-3).map(([id, item]) => ({id, kind:item.event?.kind, reasons:item.event?.reasons,
    disposition:item.obsolete ? 'obsolete' : item.closedWithAcceptance ? 'closed_with_acceptance' : item.decision?.disposition, at:item.event?.at}));
  const checkCoverage = {};
  const observedAgents=require('./parallel-test.cjs').observedAgents(binding,state);
  const latestAgents=new Map();
  for(const item of observedAgents||[]){const id=item.path||item.id;if(id&&(!latestAgents.has(id)||(item.lastAt||0)>(latestAgents.get(id).lastAt||0)))latestAgents.set(id,item);}
  const crossChecks = snapshot ? require('./dispatch-audit.cjs').crossCheck(run,binding,snapshot,state,observedAgents||[],checkCoverage) : [];
    // The system clock, for every time written this turn (2026-11-10): copy it, never estimate or convert by hand.
  return {now:{utc:new Date().toISOString(), taipei:require('./execution-wake.cjs').taipei()},
    ...require('./watch-flow.cjs').context(state),...(state.pending?require('./watch-flow.cjs').guide(run,state.pending,'codex'):{}),status:status(), pending:require('./review-context.cjs').summary(state.pending), pace:paced, sleeps:(state.sleeps || []).slice(-5),
    // Jay is online for 10 minutes after typing in this chat: one of the two times to ask the whole pending ledger.
    user:{online:Boolean(state.lastUserInputAt && Date.now() - state.lastUserInputAt < require('./guard.cjs').ONLINE_MS), lastInputAt:iso(state.lastUserInputAt)},
    threads:state.threadTitles || null, paused:fs.existsSync(path.join(run, 'PAUSED.json')) ? read(path.join(run, 'PAUSED.json')) : null,
    executorPermission:permissionOf(state.executorSettings), reviewRejections:(state.reviewRejections || []).slice(-3).map(require('./supervisor-clock.cjs').safeRejection),
    instruction:state.instruction || null, modelSwitch:state.modelSwitch || null,
    rateLimits:Object.fromEntries(Object.entries(state.rateLimits || {}).filter(([, item]) => item.until > Date.now()).map(([key, item]) => [key, {until:iso(item.until), basis:item.basis}])),
    // The model order the watcher applies (Jay 2026-11-21): read it here, never switch a model by hand.
    claudeQuota:state.claudeQuota ? {step:require('./claude-quota.cjs').step(state), available:state.claudeQuota.available ?? null, summary:require('./claude-quota.cjs').describe(state.claudeQuota), readAt:iso(state.claudeQuota.at)} : null,
    openaiQuota:state.claudeQuota?.openai ? {subscriptionHeld:state.claudeQuota.openai.held, summary:require('./claude-quota.cjs').describeOpenAI(state.claudeQuota)} : null,
    apiMonth:state.apiMonth?.until > Date.now() ? {until:iso(state.apiMonth.until), basis:state.apiMonth.basis} : null,
    heldFinalReviews:(state.heldFinalReviews || []).map(item => ({id:item.event?.id || null, model:item.model || null, at:item.at || null})),
    // An executor turn the platform ended and the executor has not left yet (Jay 2026-10-14): later wakes see it too.
    platformError:state.platformError ? {...state.platformError, since:iso(state.platformError.since)} : null,
    dashboard:path.join(run, require('./dashboard.cjs').FILE),
    executor:{lastActivityAt:iso(state.lastExecutorActivityAt), lastSubagentActivityAt:iso(Math.max(state.lastSubagentActivityAt || 0, paced.subagentActivityAt || 0)),
      sourceReadError:state.executorSourceReadError||null,
      lastProcessActivityAt:iso(state.lastProcessActivityAt), tail:executorTail(state.executorLog || pace.sessionFile(binding.executorId))},
    dispatch:snapshot ? {activity:snapshot.activity, planningRevision:snapshot.planningRevision, ready:(snapshot.packages?.ready || []).map(item => item.id),
      inFlight:(snapshot.packages?.inFlight || []).map(item => item.id), blocked:(snapshot.packages?.blocked || []).map(item => ({id:item.id, kind:item.kind}))} : null,
    // Every remaining package blocked with none ready or in flight (2026-11-10): check each reason before accepting a wait.
    allBlocked:snapshot ? require('./dispatch-audit.cjs').allBlocked(snapshot,run,binding) : null,
    // Each segment and the criteria passed so far (Jay 2026-11-25): a submission names its segment and criteria.
    // A V4 run counts only applied rulings, as its dashboard does (acceptance-audit.cjs counted).
    segments:segments.progress(segments.read(run), require('./acceptance-audit.cjs').counted(run, binding, snapshot)?.acceptance?.items),
    dispatchReconciliation:snapshot?require('./dispatch-audit.cjs').planReview(snapshot,binding,run):null,
    // Executor events waiting behind the pending one, oldest first; native-watch hands them over one by one.
    eventQueue:(state.eventQueue || []).map(({id, kind, at}) => ({id, kind, at})),
    dispatchCrossChecks:crossChecks,
    dispatchSourceCoverage:{workPackages:checkCoverage.workPackages || 'unknown'},
    // Rollouts may be missing or unreadable: observed active turns are evidence, an empty list is not proof of zero agents.
    agentActivity:{coverage:observedAgents?'partial':'unknown',observedActive:[...latestAgents.values()].filter(item=>item.active).map(item=>({
      id:item.path||item.id,lastAt:iso(item.lastAt),source:item.sourceFile||null}))},
    deferredDispatch:Object.values(state.deferredDispatch || {}).map(item=>require('./review-context.cjs').summary(item.event)),
    // A decision file for the pending event that failed its checks: the watcher kept it unapplied and keeps watching.
    decisionError:(state.pending && state.decisionErrors?.[state.pending.id]) || null,
    // Every decision waiting on Jay, in full, so compaction loses none and a new question is matched against it first.
    pendingDecisions:pending.view(run, state),
    questionPush:pending.pushProblem(run),
    recentDecisions:resolved};
}
// The executor's actual permission, checked once at the start (Jay 2026-11-09: 「平台維持完全存取」). Anything short of
// full access is put to Jay once as his own action; the run goes on either way.
function permissionOf(settings) {
  if (!settings) return null;
  const fullAccess = require('./model-fallback.cjs').fullAccess(settings);
  return {...settings, fullAccess, ...(fullAccess === false ? {ask:'執行對話不是完全存取（核准 ' + settings.approvalPolicy + '、沙盒 ' + (settings.sandbox || '未讀到') +
    '）：開工時登記一項 user_action 待決，請 Jay 在 App 把執行對話切成完全存取；只問一次，他沒切也照常進行。'} : {})};
}
function context() {
  const {binding,contract}=load(),state=read(path.join(run,'daemon-state.json'));
  require('./decision-commit.cjs').assertNoLegacyWatcher(run);
  const event=state.pending;
  need(event && event.id===other,'No matching pending event; do not replay an old review');
  const review=require('./review-context.cjs'),saved=review.persist(run,event);
  if(event.kind==='submission')require('./lane-delivery.cjs').receiveSubmission(run,event);
  const operational=['progress_review','dispatch_review','continue'].includes(event.kind);
  const guide=require('./watch-flow.cjs').guide(run,event,'codex');
  return {eventId:event.id,...guide,stopped:fs.existsSync(path.join(run,'STOP')),watch:watchNow(),event:saved,
    brief:brief(),...(!operational?{detail:event}:{}),
    authorization:operational ? {command:"supervise.cjs authorization RUN",contractSha256:binding.contractSha256,contractStateSha256:contract.contractStateSha256||null} : review.authorization(contract,binding),
    ...(event.kind==='submission'?{contract}:{}),
    // Questions and blocks queued behind a submission close with its acceptance: read them in full and list them for Jay.
    ...(event.kind==='submission'&&state.eventQueue?.length?{queued:state.eventQueue}:{}),
    instructions:guide.decisionGuide+'\n'+fs.readFileSync(path.join(__dirname,'../references/event-review.md'),'utf8')};
}

function decision() {
  const { binding, contract } = load();
  const state = read(path.join(run, 'daemon-state.json'));
  if(state.pending)require('./watch-flow.cjs').checkDraft(run,state.pending,'codex',other);
  else need(other && path.isAbsolute(other), 'Use absolute decision path');
  const bytes = fs.readFileSync(other);
  const input = JSON.parse(bytes);
  const resolved = state.resolved?.[input.eventId];
  const event = state.pending?.id === input.eventId ? state.pending : resolved?.event;
  need(event, 'No matching pending or processed event');
  if (resolved) need(hash(other) === resolved.decisionSha256, 'Processed decision changed');
  if (resolved && input.disposition === 'accept') return {eventId:event.id,disposition:'accept',valid:true,processed:true,queued:0,status:watchNow()};
  // A decision processed before v0.25.1 may carry pendingApprovals; it stays valid as recorded.
  const { pendingApprovals: _legacy, ...current } = input;
  const proposed = validateDecision(binding, contract, event, resolved ? current : input, resolved ? [] : state.eventQueue,run);
  if (resolved) return { eventId: proposed.eventId, disposition: proposed.disposition, valid: true, processed: true, queued: 0, status: watchNow() };
  const rework=require('./rework.cjs');
  require('./lane-delivery.cjs').requireReceived(run,event);
  rework.scope(run,binding,event,proposed);
  require('./review-followup.cjs').validateUnblock(run,binding,event,proposed);
  const commit = require('./decision-commit.cjs'), submitted = commit.submit(run,binding,contract,event,state,input,bytes);
  // A V4 ruling is written by the watcher once it hands the answer over (decision-commit recordsOnApply).
  if (!commit.recordsOnApply(binding)) rework.recordRuling(run,event,proposed);
  return { eventId: proposed.eventId, disposition: proposed.disposition, valid: true, processed: false, queued:(state.eventQueue || []).length, ...submitted, status: watchNow() };
}
function stop() {
  const {binding} = load();
  freshQuote(binding, 'Stop');
  // Stopping the task stops every lane; stopping a lane's folder stops that lane only.
  if (binding.lane) fs.writeFileSync(path.join(run, 'STOP'), now() + '\n');
  else lanes.setSwitch(run, 'STOP', now() + '\n');
  return { run, stopRequested: true, quote: other };
}
// A pause or stop must come from words that reached the supervisor in this turn: typed by Jay, or forwarded to it
// by another chat. Codex compaction replays older user messages verbatim with no time and drops forwarded ones;
// on 2026-10-12 04:01 A's supervisor acted on Jay's 10/11 15:12 pause, lifted at 18:15, and stopped work for 5 hours.
// An answer, a resume or more lanes lets work go on or grows it, so its quote must also be cut where Jay's words break
// (contract-state findQuote): "先不要恢復" never yields "恢復". Wrongly taking a pause costs less than blocking one,
// so a pause or stop only has to be this turn's.
const WHOLE_QUOTE = new Set(['Answer', 'Resume', 'Lanes']);
function freshQuote(binding, action, quote = other) {
  need(typeof quote === 'string' && quote.trim(), action + ' needs Jay\'s exact words');
  if(action==='Answer'&&binding.workflowRevision===4){
    const proof=require('./acceptance-protocol.cjs').humanMessage(binding,binding.supervisorId,quote,{since:0,current:true});
    need(proof,'待決答覆須核實本回合的真人原話，另有原件請附 source。引文頭或尾落在字中間也會被拒，可能把原意截反。請引用到標點、空白處或整句。引文中間的空白與換行要和原話相同，頭尾的空白不計');
    return proof;
  }
  const files = pace.sessionFiles(binding.supervisorId);
  if (!files.length) return; // no local transcript to check against
  const file = files.at(-1), size = fs.statSync(file).size, length = Math.min(size, 32 * 1024 * 1024);
  const buffer = Buffer.alloc(length), fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buffer, 0, length, size - length); } finally { fs.closeSync(fd); }
  const lines = buffer.toString('utf8').split('\n');
  const start = lines.findLastIndex(line => line.includes('"task_started"'));
  // The words as sent: a user message's text blocks or a forwarded tool output's text, so JSON escapes and keys play
  // no part in where a quote starts or ends.
  const words = value => typeof value === 'string' ? value : Array.isArray(value) ?
    value.map(item => typeof item === 'string' ? item : item?.text ?? '').join('\n') : JSON.stringify(value ?? '');
  const found = start < 0 ? [] : lines.slice(start).map(line => {
    if (!line.includes('"response_item"')) return 'absent';
    try {
      const payload = JSON.parse(line).payload || {};
      const user = payload.type === 'message' && payload.role === 'user';
      const forwarded = ['function_call_output', 'custom_tool_call_output'].includes(payload.type);
      return user || forwarded ? contractState.findQuote(words(payload.content ?? payload.output ?? ''), quote) : 'absent';
    } catch { return 'absent'; }
  });
  need(found.some(result => result !== 'absent'), action + ' quote did not reach the supervisor in this turn; it may be an old message replayed after ' +
    'compaction. Check the decision ledger and pause-history.jsonl before acting（這句不是本回合收到的話，可能是壓縮後重現的舊訊息；先查決策帳與暫停紀錄）');
  need(!WHOLE_QUOTE.has(action) || found.includes(''), action + ' quote is cut inside the words received this turn' +
    '（本回合原話裡有這句，但引文頭或尾落在字中間，可能把原意截反。請引用到標點、空白處或整句）');
}
// Jay's pause: the watcher keeps delivering real executor events but wakes no model for clocks or dispatch checks.
// The production environment's hosts, as the aliases and addresses commands use (Jay 2026-11-30 item 7 A). The case's
// environment table is text, so the watcher learns them here: init registers them from that table at the opening
// (production), and this command again when the table changes. Each call replaces the whole list.
function production() {
  const {binding} = load();
  contractState.supervisorOnly(binding);
  const hosts = [...new Set(process.argv.slice(4).map(host => host.trim()).filter(Boolean))];
  need(hosts.length, 'Name the production hosts: supervise.cjs production RUN <alias or address>...');
  need(hosts.every(host => /^[\w.:@-]+$/.test(host)), 'A host is one alias or address without spaces');
  write(lanes.taskFile(run, 'production.json'), {hosts, at:now()});
  return { run, production:hosts };
}
// How the task deploys (segment-tests.cjs, v1.29.0): registered at init, and again here when the environment table
// changes, the supervisor defers a blocking defect, or a legacy entry needs its in-progress segments restored.
function deployTable() {
  const {binding} = load();
  contractState.supervisorOnly(binding);
  return { run, ...segmentTests.writeDeploy(run, read(other)) };
}
// A slot for a live test Jay takes part in himself, with his words (segment-tests.cjs, Jay 2026-12-03 4A).
function liveTest() {
  const {binding} = load();
  contractState.supervisorOnly(binding);
  return { run, booked: segmentTests.scheduleLiveTest(run, read(other)) };
}
function pause() {
  const {binding} = load();
  freshQuote(binding, 'Pause');
  lanes.setSwitch(run, 'PAUSED.json', JSON.stringify({quote:other, at:now()}, null, 2) + '\n');
  return { run, paused:true };
}
function resume() {
  const {binding}=load(),file=path.join(run,'PAUSED.json');
  if (!fs.existsSync(file)) return {run, paused:false};
  contractState.supervisorOnly(binding);freshQuote(binding,'Resume',other);
  const task=lanes.taskRun(run);
  // A resume stopped between these two writes left PAUSED.json beside the written record, and the next resume wrote a
  // second record of the same pause, which the measurement keeps as a conflict (r4_measure note 6). A pause already
  // recorded is not recorded again, so resuming again finishes the first resume by clearing the switch.
  const paused=read(file),journal=lanes.taskFile(run,'pause-history.jsonl');
  const recorded=fs.existsSync(journal)&&fs.readFileSync(journal,'utf8').split('\n').some(line=>{try{return JSON.parse(line).at===paused.at;}catch{return false;}});
  if(!recorded)require('./telemetry-hook.cjs').append(journal,JSON.stringify({...paused,resumedAt:now(),resumeQuote:other})+'\n');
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
  need(other && path.isAbsolute(other), 'Use absolute lanes input path');
  const {binding} = load(), input = read(other);
  contractState.supervisorOnly(binding);
  freshQuote(binding, 'Lanes', input.quote);
  return lanes.confirm(run, input);
}
// A new lane bound to its own executor conversation; its watcher is started like any run's, on the lane folder.
function laneAdd() {
  need(other && path.isAbsolute(other), 'Use absolute lane input path');
  const {binding} = load(), input = read(other);
  contractState.supervisorOnly(binding);
  need(!input.executorCursor || typeof input.executorCursor === 'string', 'Invalid executor cursor');
  need(!input.executorCursor || (typeof input.executorBaselineTurnId === 'string' && input.executorBaselineTurnId), 'Existing executor needs its latest turn ID as baseline');
  const lane = lanes.add(run, input, contractState.effective(run, binding).criteria.map(item => item.id), {executorId:input.executorId, binding:() => ({}),
    state:{phase:'starting', cursor:input.executorCursor || null, seen:input.executorBaselineTurnId ? [input.executorBaselineTurnId] : [], messages:[], pending:null,
      inflight:null, reads:0, starts:0}});
  return {...lane, next:'在本對話用 run-watch.cjs 啟動 ' + lane.run + ' 的背景監看。這個對話只做區段 ' + lane.id + '（區段表已記下），區段通過後背景監看自己停，對話保留到任務結束'};
}
// The dashboard's 待你決定 follows the ledger at once, also after acceptance when no watcher rewrites the page.
function refreshDashboard(binding) {
  try {
    const state = read(path.join(run, 'daemon-state.json')), snapshot = snapshotOf(binding);
    require('./dashboard.cjs').write(run, {binding, state, snapshot, paced:pace.inFlight(binding, snapshot, Date.now(), state.sleeps, state.lastExecutorWorkAt),
      alive:status().active, paused:fs.existsSync(path.join(run, 'PAUSED.json'))});
  } catch {}
}
// Decisions waiting on Jay: raise, reopen, withdraw or answer items in the run ledger. An answer is Jay's words received
// this turn (the pause rule), a saved snapshot of them, or a recorded amendment, never the supervisor's own reading.
function pendingChange() {
  need(other && path.isAbsolute(other), 'Use absolute pending change path');
  const {binding} = load();
  const result = pending.apply(run, read(other), {binding, checkQuote:quote => freshQuote(binding, 'Answer', quote)});
  refreshDashboard(binding);
  return result;
}
// The skill's error log (Jay 2026-12-19): skill errors, revision suggestions, watch incidents judged not to be a skill
// problem and the closing statement, checked and kept by skill-issues.cjs and delivered by the watcher.
function skillIssue() {
  need(other && path.isAbsolute(other), 'Use absolute skill-issue input path');
  const {binding} = load();
  return Promise.resolve(require('./skill-issues.cjs').register(run, read(other))).then(result => {refreshDashboard(binding); return result;});
}
// A running watcher records the authorization itself (2026-11-09: WEB's supervisor stopped the watcher to record one at
// 23:14, hit its usage limit six seconds later, and the run stayed unwatched until 01:01). Without a live watcher the
// amendment is recorded here as before. An authorization that answers pending items closes them with its amendmentId.
async function amend() {
  const {binding} = load(), input = read(other);
  contractState.supervisorOnly(binding);
  const request = path.join(run, 'amend-request.json');
  let owner = null; try { owner = read(path.join(run, 'watcher.lock')); } catch {}
  if (!owner || require('./process-probe.cjs').probe(owner.pid) !== true) {
    const result = pending.amend(run, binding, input);
    // A request left by a watcher that ended is this same authorization once it is recorded here.
    try { if (read(request).input?.id === input.id) fs.rmSync(request, {force:true}); } catch {}
    refreshDashboard(binding);
    return result;
  }
  const id = require('node:crypto').randomBytes(8).toString('hex');
  try { fs.writeFileSync(request, JSON.stringify({id, input, caller:process.env.CODEX_THREAD_ID || null, requesterPid:process.pid, at:now()}, null, 2) + '\n', {flag:'wx'}); }
  catch (error) {
    need(error.code !== 'EEXIST', 'The watcher has not recorded the previous authorization yet (' + request + '); wait for LONG_TASK_AMEND_RECORDED or LONG_TASK_AMEND_FAILED in this chat, then run amend again');
    throw error;
  }
  const results = path.join(run, 'amend-results'), resultFile = path.join(results, id + '.json');
  const state = read(path.join(run, 'daemon-state.json'));
  // The watcher records only at a safe point; an event waiting for this supervisor's ruling or a delivery in hand first.
  if (!state.pending && !state.inflight) {
    const end = Date.now() + (Number(process.env.LONG_TASK_AMEND_WAIT_MS) || 90000);
    while (Date.now() < end && !fs.existsSync(resultFile)) await new Promise(resolve => setTimeout(resolve, 250));
  }
  // Leaving without a result: the watcher reports it in this chat. Checked once more after the mark, so none is lost.
  if (!fs.existsSync(resultFile)) { fs.mkdirSync(results, {recursive:true}); fs.writeFileSync(path.join(results, id + '.requester-left'), JSON.stringify({id, at:now()}) + '\n'); }
  if (fs.existsSync(resultFile)) {
    const saved = read(resultFile);
    refreshDashboard(read(path.join(run, 'binding.json')));
    need(saved.ok, saved.error);
    return {...saved.result, recordedBy:'watcher', requestId:id};
  }
  return {queued:true, requestId:id, request, waitingFor:state.pending ? 'event ' + state.pending.id : state.inflight ? 'delivery ' + state.inflight.key : 'watcher',
    next:'背景監看會在安全點登記，完成後在本對話送 LONG_TASK_AMEND_RECORDED（失敗送 LONG_TASK_AMEND_FAILED）；不要停監看、不要重跑 amend。'};
}
// After a reply listed every open item: stamp them, only when the keys are exactly all open ones.
function shown() {
  const {binding} = load();
  const result = pending.shown(run, process.argv.slice(4), {binding});
  refreshDashboard(binding);
  // Jay hears about the batch on his phone too (Jay 2026-10-29), one push per batch.
  const titles = read(path.join(run, 'daemon-state.json')).threadTitles || {};
  return pending.pushShown(run, result, titles.supervisor);
}
function attachDispatch() {
  load();
  // Changed on the binding as it is on disk, under the lock every writer of it holds (lanes.updateBinding).
  lanes.updateBinding(run,binding=>{binding.dispatchAudit={snapshot:'dispatch.json',attachedAt:now(),...binding.dispatchAudit,enabled:true};});
  fs.writeFileSync(path.join(run,'DISPATCH_AUDIT'),now()+'\n');
  return {run,dispatchAudit:true,snapshot:path.join(run,'dispatch.json')};
}
function relocateSources() {
  need(other && path.isAbsolute(other), 'Use absolute source relocation input path');
  need(run && fs.existsSync(path.join(run, 'binding.json')), 'Run not initialized');
  const binding = read(path.join(run, 'binding.json'));
  const contractFile = path.join(run, 'contract.json');
  need(hash(contractFile) === binding.contractSha256, 'Locked contract changed');
  const contract = contractState.effective(run, binding), input = read(other);
  need(input?.schema === 1 && Array.isArray(input.entries) && input.entries.length > 0, 'Invalid source relocation input');
  const locked = new Map(contract.sources.map(source => [source.path, source]));
  const seen = new Set();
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
  write(path.join(run, 'source-relocations.json'), manifest);
  validateContract(contract, {run, binding});
  return {run, relocated:manifest.entries.length, manifest:path.join(run, 'source-relocations.json')};
}
// A work root added after init (V4 #013). acceptance-audit registerRoot checks the caller, the folder, its repository
// and Jay's words, then writes the record and every lane's allowed roots.
function addRoot() {
  need(other && path.isAbsolute(other), 'Use absolute add-root input path');
  return require('./acceptance-audit.cjs').registerRoot(run, load().binding, read(other));
}
// The supervisor writes each real-run criterion's efficiency expectation (Jay 2026-11-27 decision 46); raising or
// removing one needs Jay's words (efficiency.cjs).
function efficiencyTable() {
  const {binding} = load(), state = read(path.join(run, 'daemon-state.json'));
  contractState.supervisorOnly(binding);
  need(!fs.existsSync(path.join(run, 'STOP')) && !['accepted', 'stopped'].includes(state.phase), 'Stopped or accepted run cannot be changed');
  return efficiency.write(run, binding, read(other), new Set(contractState.effective(run, binding).criteria.map(item => item.id)));
}
// The supervisor writes or adjusts the segment table; the mainline proposes changes by question (Jay 2026-11-25 3A).
function segmentTable() {
  const {binding} = load(), state = read(path.join(run, 'daemon-state.json'));
  contractState.supervisorOnly(binding);
  need(!fs.existsSync(path.join(run, 'STOP')) && !['accepted', 'stopped'].includes(state.phase), 'Stopped or accepted run cannot be changed');
  const written = segments.write(run, read(other), contractState.effective(run, binding).criteria.map(item => item.id));
  return {recorded:true, file:path.join(run, segments.FILE), segments:written.map(item => ({id:item.id, criteria:item.criteria.length, dependsOn:item.dependsOn}))};
}
function dispatchPreflight() {
  const {binding}=load(),state=read(path.join(run,'daemon-state.json'));
  need(state.pending?.id===other&&state.pending.kind==='dispatch_review','No matching pending dispatch review');
  const copy=JSON.parse(JSON.stringify(state)),result=stillCurrent(run,binding,copy,state.pending);
  return {eventId:other,current:result.current,snapshot:path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json')};
}
try {
  const result = command === 'lane-seat' ? (load(),require('./lane-schedule.cjs').command(run,read(other)))
    : command === 'verification-plan' || command === 'human-qa' ? (()=>{
      const {binding,contract}=load();
      return require('./acceptance-protocol.cjs')[command==='human-qa'?'prepare':'inventory'](run,binding,contract,read(other));
    })()
    : command === 'segment-action' ? (load(),require('./segment-actions.cjs').record(run,read(other)))
    : command === 'cross-lane' ? (load(),require('./lane-coordination.cjs').update(run,read(other)))
    : command === 'attach-acceptance' ? contractState.attachAcceptance(run,load().binding,read(other))
    : command === 'amend' ? amend()
    : command === 'effective-contract' ? contractState.effective(run,load().binding)
    : command === 'init' ? init()
    : command === 'status' ? status()
    : command === 'brief' ? brief()
    : command === 'context' ? context()
    : command === 'authorization' ? (()=>{const {binding,contract}=load();return require('./review-context.cjs').authorization(contract,binding);})()
    : command === 'decision' ? decision()
    : command === 'pending' ? pendingChange()
    : command === 'skill-issue' ? skillIssue()
    : command === 'ask' ? (load(), pending.ask(run))
    : command === 'shown' ? shown()
    : command === 'relocate-sources' ? relocateSources()
    : command === 'add-root' ? addRoot()
    : command === 'attach-dispatch' ? attachDispatch()
    : command === 'segments' ? segmentTable()
    : command === 'efficiency' ? efficiencyTable()
    : command === 'dispatch-preflight' ? dispatchPreflight()
    : command === 'stop' ? stop()
    : command === 'pause' ? pause()
    : command === 'production' ? production()
    : command === 'deploy' ? deployTable()
    : command === 'live-test' ? liveTest()
    : command === 'resume' ? resume()
    : command === 'lanes' ? laneLimit()
    : command === 'lane' ? laneAdd()
    : (() => { throw Error('Commands: init RUN INPUT, lanes RUN FILE, lane RUN FILE, production RUN HOST..., deploy RUN FILE, live-test RUN FILE, status RUN, brief RUN, context RUN EVENT_ID, authorization RUN, decision RUN FILE, pending RUN FILE, skill-issue RUN FILE, ask RUN, shown RUN KEY..., relocate-sources RUN FILE, add-root RUN FILE, attach-dispatch RUN, segments RUN FILE, efficiency RUN FILE, dispatch-preflight RUN EVENT_ID, pause RUN QUOTE, resume RUN [QUOTE], stop RUN'); })();
  Promise.resolve(result).then(value => {
    if(!['status','brief','effective-contract','authorization','dispatch-preflight','decision-preflight','progress-preflight'].includes(command))require('./telemetry-hook.cjs').capture(run,command==='context'&&!value?.queued?{reviewEventId:value.eventId}:{});
    console.log(JSON.stringify(value));
  }, error => { console.error(error.message); process.exitCode = 1; });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
