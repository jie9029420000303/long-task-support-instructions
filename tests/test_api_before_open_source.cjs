'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const scripts = process.env.CODEX_SUPERVISOR_SCRIPTS ||
  path.resolve(__dirname, '../codex/.agents/skills/long-task-supervisor/scripts');
const fallback = require(path.join(scripts, 'model-fallback.cjs'));
const route = require(path.join(scripts, 'model-route.cjs'));
const catalog = require(path.join(scripts, 'model-catalog.cjs'));
const openrouter = require(path.join(scripts, 'openrouter-route.cjs'));
const [glm, muse] = openrouter.choices;
const retired = 'openrouter/deepseek-deepseek-v4.1-flash-1017';
const opus = 'anthropic/claude-opus-5-5';
const sonnet = 'anthropic/claude-sonnet-5-5';
const apiOpus = 'anthropic-apikey/claude-opus-5-5';
const apiSonnet = 'anthropic-apikey/claude-sonnet-5-5';
const sol = 'gpt-6.2-sol';
const terra = 'gpt-6.1-terra';
const apiSol = 'openai-apikey/gpt-6.2-sol';
const apiTerra = 'openai-apikey/gpt-6.1-terra';

function fixture(t) {
  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'api-before-open-source-'));
  const catalogPath = path.join(run, 'catalog.json');
  const configPath = path.join(run, 'config.json');
  const saved = {OPENCODEX_HOME: process.env.OPENCODEX_HOME, OPENCODEX_MODEL_CATALOG: process.env.OPENCODEX_MODEL_CATALOG};
  process.env.OPENCODEX_HOME = run;
  process.env.OPENCODEX_MODEL_CATALOG = catalogPath;
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(run, {recursive: true, force: true});
  });

  const models = [opus, sonnet, apiOpus, apiSonnet, sol, terra, apiSol, apiTerra, retired, muse.model, glm.model];
  fs.writeFileSync(catalogPath, JSON.stringify({models: models.map(id => ({id, efforts: ['low', 'medium', 'high', 'xhigh', 'max']}))}));
  const configure = (providers = {}) => fs.writeFileSync(configPath, JSON.stringify({
    providers: {
      openrouter: {
        modelOpenRouterRouting: Object.fromEntries([glm, muse].map(({raw, provider}) => [raw, {only: [provider], allowFallbacks: false}])),
        modelPinnedReasoningEfforts: Object.fromEntries([glm, muse].map(({raw}) => [raw, 'max'])),
      },
      ...providers,
    }
  }));
  configure();

  const now = Date.now();
  const state = {claudeQuota: {at: now, available: 12, step: 4, openai: {held: false, accounts: []}, plaintext: {enabled: true}}, rateLimits: {}};
  const first = role => fallback.ladderOf(state, now).roles[role].first;
  const dispatch = (input = {}) => {
    fallback.publish(run, state, now);
    return route.resolve({
      supervisorModel: opus, executorModel: opus,
      roles: ['general'], fallback: path.join(run, 'model-fallback.json'),
      catalogs: {subagent: catalog.installed(), executor: catalog.installed()}, ...input,
    }).roles;
  };
  return {state, now, first, dispatch, configure};
}

test('V5 agrees across the published ladder and dispatch at all nine tiers', t => {
  const {state, first, dispatch, now} = fixture(t);
  const expected = [
    [sonnet, opus, opus],
    [terra, opus, opus],
    [terra, opus, opus],
    [muse.model, apiOpus, opus],
    [muse.model, sol, opus],
    [muse.model, apiSol, apiOpus],
    [muse.model, terra, apiOpus],
    [muse.model, apiTerra, apiOpus],
    [muse.model, apiOpus, apiOpus],
  ];

  for (const [step, models] of expected.entries()) {
    state.claudeQuota.step = step;
    assert.deepEqual(['subagent', 'supervisor', 'executor'].map(first), models, 'published tier ' + step);
    const {general, ui, executor} = dispatch({roles: ['general', 'ui', 'executor']});
    assert.deepEqual([general.model, ui.model, executor.model], [models[0], models[0], models[2]], 'dispatch tier ' + step);
  }

  assert.equal(fallback.next(sonnet, 'subagent', state, now), muse.model);
  assert.equal(dispatch({roles: ['executor']}).executor.basis, 'claude-api-before-openai');
});

test('monthly and balance refusals narrow the API choices without changing ordinary worker routing', t => {
  const {state, first, dispatch, now} = fixture(t);
  state.claudeQuota.step = 8;
  state.claudeQuota.openai.held = true;
  assert.deepEqual(['subagent', 'supervisor', 'executor'].map(first), [muse.model, apiOpus, apiOpus]);

  state.apiMonth = {until: now + 10000, basis: 'monthly quota'};
  assert.deepEqual(['subagent', 'supervisor', 'executor'].map(first), [muse.model, apiSol, apiTerra]);
  assert.equal(dispatch({roles: ['executor']}).executor.model, apiTerra);

  state.rateLimits['executor|openai-apikey/'] = {until: now + 10000};
  state.rateLimits['supervisor|openai-apikey/'] = {until: now + 10000};
  assert.deepEqual(['subagent', 'supervisor', 'executor'].map(first), [muse.model, glm.model, glm.model]);
  assert.equal(dispatch({roles: ['executor']}).executor.model, glm.model);
  assert.equal(fallback.ladderOf(state, now + 10001).roles.executor.first, apiOpus);
});

test('mainline priority observes the probe exclusions and workers wait without eligible routes', t => {
  const {state, now, configure, dispatch} = fixture(t);
  const order = [...fallback.chainFor('executor'), glm.model, muse.model];
  state.claudeQuota.step = 6;
  assert.equal(fallback.preferredRoute(order, 'executor', state, now, model => model === apiOpus), sol);
  state.claudeQuota.step = 8;
  const blocked = new Set([terra, apiTerra, glm.model, muse.model, apiOpus]);
  assert.equal(fallback.preferredRoute(order, 'executor', state, now, model => blocked.has(model)), apiSol);

  configure({openrouter: {disabled: true}});
  state.claudeQuota.openai.held = true;
  state.rateLimits['executor|anthropic/'] = {until: now + 10000};
  assert.equal(fallback.ladderOf(state, now).roles.subagent.first, null);
  assert.equal(dispatch().general.status, 'unavailable');
});

test('research keeps the executor model and thinking, including API, and waits when the route is refused', t => {
  const {state, dispatch, now} = fixture(t);
  const input = {research: true, failures: 2, executorModel: apiOpus, executorEffort: 'high'};
  const research = dispatch(input).general;
  assert.deepEqual([research.model, research.effort, research.basis], [apiOpus, 'high', 'executor-equivalent']);
  assert.equal(dispatch({...input, executorModel: undefined}).general.status, 'unavailable');
  assert.equal(dispatch({...input, executorEffort: undefined}).general.status, 'unavailable');
  const open = dispatch({...input, executorModel: glm.model, executorEffort: undefined}).general;
  assert.deepEqual([open.model, open.effort], [glm.model, 'max']);
  state.apiMonth = {until: now + 10000, basis: 'monthly quota'};
  assert.equal(dispatch(input).general.status, 'unavailable');
  const restored = dispatch({...input, executorModel: sol}).general;
  assert.deepEqual([restored.model, restored.effort], [sol, 'high']);
});

test('worker compatibility and the explicitly ordered open-source rework remain enforced', t => {
  const {state, dispatch} = fixture(t);
  const retry = dispatch({failures: 2, previousModel: retired, previousEffort: 'max'}).general;
  assert.deepEqual([retry.model, retry.basis], [muse.model, 'open-source-next']);
  assert.equal(dispatch({failures: 2, previousModel: muse.model, previousEffort: 'max'}).general.model, glm.model);
  for (const failures of [1, 3]) {
    const next = dispatch({failures, previousModel: retired, previousEffort: 'max'}).general;
    assert.notEqual(next.model, retired);
    assert.equal(next.reuse, undefined);
  }
  for (const failures of [4, 5]) {
    assert.equal(dispatch({failures, executorModel: retired}).general.status, 'unavailable');
  }
  assert.equal(dispatch({overrides: {general: {model: retired}}}).general.status, 'unavailable');
  assert.equal(dispatch({roles: ['executor'], overrides: {executor: {model: retired}}}).executor.status, 'unavailable');
  assert.equal(dispatch({research: true, failures: 2, executorModel: retired, executorEffort: 'max'}).general.status, 'unavailable');
  assert.deepEqual(fallback.openRoutes('executor', {model: retired}).map(route => route.model), [glm.model, muse.model]);

  state.claudeQuota.plaintext.enabled = false;
  assert.equal(dispatch({executorModel: sol}).general.model, terra);
});

test('GLM backs up Muse only when its OpenRouter route is eligible', t => {
  const {state, first, dispatch, now, configure} = fixture(t);
  state.claudeQuota.step = 8;
  assert.equal(dispatch().general.model, muse.model);
  state.rateLimits['executor|'+muse.model] = {until: now + 60000};
  assert.equal(first('subagent'), glm.model);
  assert.equal(dispatch().general.model, glm.model);
  configure({openrouter: {
    modelOpenRouterRouting: {[glm.raw]: {only: ['unapproved'], allowFallbacks: false}},
    modelPinnedReasoningEfforts: {[glm.raw]: 'max'},
  }});
  state.claudeQuota.openai.held = true;
  state.rateLimits['executor|anthropic/'] = {until: now + 60000};
  assert.equal(dispatch().general.status, 'unavailable');
});
