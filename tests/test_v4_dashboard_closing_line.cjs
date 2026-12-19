'use strict';
// A7-UI-2. Jay opens 監督儀表板.md of a finished run on either platform. An accepted task waits on nothing, so Codex closes
// the page with a line saying it was accepted and the page no longer updates, and stops listing the instruction the
// executor was asked to answer. Claude Code's render() had no such branch: after the final ruling it listed the instruction
// (deadline no longer tracked) and no closing line, so a closed task read as still waiting on the executor. Both platforms
// now render the same ended state into the same lines. A STOP page keeps the instruction, marked as no longer tracked.
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const render=platform=>require(path.resolve(__dirname,'..',platform==='codex'?'codex/.agents':'claude-code/.claude','skills/long-task-supervisor/scripts/dashboard.cjs')).render;
const at=Date.parse('2026-12-18T14:04:00Z');
const state=phase=>({phase,...(phase==='accepted'?{acceptedAt:new Date(at).toISOString()}:{}),lastRealEventAt:at-20*60000,
  instruction:{what:'Check the fake job',sentAt:at-10*60000,deadlineMs:60*60000,misses:0}});
const ending=(platform,phase)=>render(platform)({binding:{},state:state(phase),snapshot:null,paced:{packages:[]},alive:false,now:at+5*60000})
  .split('\n').filter(line=>/^- (結案|等執行端回應的指示)：/.test(line));

test('an accepted run closes with the same line on both platforms and no longer lists the instruction',()=>{
  const [codex,claude]=['codex','claude-code'].map(platform=>ending(platform,'accepted'));
  assert.deepEqual(codex,['- 結案：12/18 22:04 驗收通過，任務已結案；背景監看隨之結束，本頁停在結案時的內容，之後不再更新。']);
  assert.deepEqual(claude,codex);
});

test('a stopped run keeps the instruction with its deadline marked as no longer tracked, the same on both platforms',()=>{
  const [codex,claude]=['codex','claude-code'].map(platform=>ending(platform,'stopped'));
  assert.deepEqual(codex,['- 等執行端回應的指示：Check the fake job（期限 12/18 22:54，監看已停止，期限不再追蹤）']);
  assert.deepEqual(claude,codex);
});
