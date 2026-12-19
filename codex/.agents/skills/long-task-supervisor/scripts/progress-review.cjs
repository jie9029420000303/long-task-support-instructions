const { PROGRESS_REVIEW_MS, executorBusy } = require('./guard.cjs');

function activityMarker(poll) {
  return JSON.stringify([
    poll.latestAssistantMessageId || null,
    poll.latestTurn?.id || null
  ]);
}
function supervisorPollFromThread(detail) {
  const turn = detail.turns?.[0];
  const visible = turn?.items?.filter(item => item.type === 'userMessage' || item.type === 'agentMessage').at(-1);
  return { latestTurn: turn || null, latestAssistantMessageId: visible?.id || null };
}
function observeActivity(state, poll, binding, nowMs = Date.now(), role = 'executor') {
  const label = role === 'supervisor' ? 'Supervisor' : 'Executor';
  const markerKey = `last${label}ActivityMarker`, atKey = `last${label}ActivityAt`;
  const marker = activityMarker(poll);
  if (state[markerKey] === undefined) {
    const turnAt = Number(poll.latestTurn?.completedAt || poll.latestTurn?.startedAt) * 1000;
    const boundAt = Date.parse(binding.createdAt);
    state[atKey] ||= Math.max(turnAt || 0, boundAt || 0) || nowMs;
  } else if (marker !== state[markerKey]) {
    state[atKey] = nowMs;
  }
  state[markerKey] = marker;
  return marker;
}
function due(state, nowMs = Date.now(), run) {
  const hadWait=Boolean(state.checkedWait);
  if(require('./checked-wait.cjs').unchanged(state,nowMs,run))return false;
  // A wait that ended on its condition, its deadline or Jay's input is reviewed now. One that ended only because the
  // executor went back to work is not: it falls through to the ordinary quiet check below, counted from that activity.
  if(hadWait&&state.waitReleased?.review!==false)return true;
  if(executorBusy(state))return false;
  // Quiet means nothing moves at all: both chats, the executor's subagents and the test processes it runs. Time the
  // executor spent waiting for the supervisor's ruling on its event is not quiet (lastDecisionAt, native-watch).
  return nowMs - Math.max(state.lastExecutorActivityAt || 0, state.lastSupervisorActivityAt || 0,
    state.lastSubagentActivityAt || 0, state.lastProcessActivityAt || 0, state.lastProgressReviewAt || 0, state.lastDecisionAt || 0) >= PROGRESS_REVIEW_MS;
}
// Whether anything on the executor's side moved inside the quiet window: a running command, a message, a subagent or a
// test process. A changed wait reviewed in that state may be observed without a new wait (guard.cjs).
function working(state, nowMs = Date.now()) {
  return executorBusy(state) || nowMs - Math.max(state.lastExecutorActivityAt || 0, state.lastSubagentActivityAt || 0, state.lastProcessActivityAt || 0) < PROGRESS_REVIEW_MS;
}
function eventFor(state, nowMs = Date.now(), details = {}) {
  state.progressReviewSequence = (state.progressReviewSequence || 0) + 1;
  const iso = value => value ? new Date(value).toISOString() : null;
  return { id: 'progress-review-' + state.progressReviewSequence, kind: 'progress_review', reasons: details.reasons || ['silence'],
    activityMarker: state.lastExecutorActivityMarker, lastExecutorActivityAt: iso(state.lastExecutorActivityAt),
    supervisorActivityMarker: state.lastSupervisorActivityMarker,
    lastSupervisorActivityAt: iso(state.lastSupervisorActivityAt),
    lastSubagentActivityAt: iso(state.lastSubagentActivityAt), lastProcessActivityAt: iso(state.lastProcessActivityAt),
    lastDecisionAt: iso(state.lastDecisionAt), ...((details.reasons || []).includes('wait_changed') ? { executorWorking: working(state, nowMs) } : {}),
    ...details, at: new Date(nowMs).toISOString() };
}
module.exports = { activityMarker, supervisorPollFromThread, observeActivity, due, working, eventFor };
