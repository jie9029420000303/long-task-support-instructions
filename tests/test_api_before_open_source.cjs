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
const [deepSeek, muse] = require(path.join(scripts, 'openrouter-route.cjs')).choices;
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

  const models = [opus, sonnet, apiOpus, apiSonnet, sol, terra, apiSol, apiTerra, deepSeek.model, muse.model];
  fs.writeFileSync(catalogPath, JSON.stringify({models: models.map(id => ({id, efforts: ['medium', 'high', 'xhigh', 'max']}))}));
  const configure = (providers = {}) => fs.writeFileSync(configPath, JSON.stringify({
    providers: {
      openrouter: {
        modelOpenRouterRouting: Object.fromEntries([deepSeek, muse].map(({raw, provider}) => [raw, {only: [provider], allowFallbacks: false}])),
        modelPinnedReasoningEfforts: Object.fromEntries([deepSeek, muse].map(({raw}) => [raw, 'max'])),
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

test('at the same quota tier an open-source worker is replaced by the first direct API, but a subscription supervisor stays', t => {
  const {state, first, dispatch, now} = fixture(t);
  assert.equal(first('subagent'), apiSonnet);
  assert.equal(first('supervisor'), sol, 'an ordinary non-open-source choice takes priority over an API before the floor');
  assert.equal(first('executor'), opus);
  assert.equal(fallback.next(sonnet, 'subagent', state, now), apiSonnet);
  assert.deepEqual(
    [dispatch().general.model, dispatch().general.basis],
    [apiSonnet, 'api-before-open-source']
  );
  assert.equal(dispatch({roles: ['executor']}).executor.model, opus);
});

test('API month blocks and billing blocks still apply when the ladder would pick open source', t => {
  const {state, first, dispatch, now} = fixture(t);
  state.apiMonth = {until: now + 10000, basis: 'monthly quota'};
  assert.equal(first('subagent'), apiTerra);
  assert.equal(dispatch().general.model, apiTerra);
  state.rateLimits['executor|openai-apikey/'] = {until: now + 10000};
  assert.equal(first('subagent'), deepSeek.model);
  assert.equal(dispatch().general.model, deepSeek.model);
  assert.equal(fallback.ladderOf(state, now + 10001).roles.subagent.first, apiSonnet);
});

test('when there are no ordinary candidates left, the watcher checks earlier APIs without retrying known failed routes', t => {
  const {state, now, configure, dispatch} = fixture(t);
  const order = [...fallback.chainFor('subagent'), deepSeek.model, muse.model];
  const blocked = new Set([deepSeek.model, muse.model, apiSonnet]);
  assert.equal(fallback.preferredRoute(order, 'subagent', state, now, model => blocked.has(model)), apiTerra);
  configure({'anthropic-apikey': {disabled: true}});
  assert.equal(dispatch().general.model, apiTerra);
});

test('worker compatibility and the explicitly ordered open-source rework remain enforced', t => {
  const {state, dispatch} = fixture(t);
  const retry = dispatch({failures: 2, previousModel: deepSeek.model, previousEffort: 'max'}).general;
  assert.deepEqual([retry.model, retry.basis], [muse.model, 'open-source-next']);
  state.claudeQuota.plaintext.enabled = false;
  assert.equal(dispatch({executorModel: sol}).general.model, terra);
});
