// v1.27.0 (Jay 2026-12-02「停用線應該要跟重置日做彈性移動 ... 剩下三天還很多，就應該要釋放」,「我說的 就是共用帳號的
// 停用線」,「應該是依照初始的上限定義幅度，最終就是要花完」). What each test pins: a shared account's line rises evenly
// from the line Jay set to 100 over the three days before its weekly reset, so its week is spent out; Jay's own accounts
// keep the line he set; the rising line resumes a paused shared account and lifts the ladder's available share, since
// the pause, the resume and the ladder all read the same line; the dashboard says the line is being released.
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const scripts=process.env.CODEX_SUPERVISOR_SCRIPTS||path.resolve(__dirname,'../codex/.agents/skills/long-task-supervisor/scripts');
const quota=require(path.join(scripts,'claude-quota.cjs'));
const HOUR=3600000,DAY=24*HOUR;
function reading(now,{left,used=60,label='共用帳戶',paused=false,line=55}){
  return {accounts:[{provider:'anthropic',id:'shared',label,plan:'max_20x',paused,autoSwitchThresholdOverride:line,
    quota:{weeklyPercent:used,weeklyResetAt:now+left}}]};
}
const lineOf=(now,options)=>quota.evaluate(reading(now,options),now).accounts[0].line;

test('a shared account keeps its line until three days before the reset, then releases a third at each boundary',()=>{
  const now=Date.now();
  assert.equal(lineOf(now,{left:4*DAY}),55,'four days out the line Jay set holds');
  assert.equal(lineOf(now,{left:3*DAY}),70,'the release starts at three days');
  assert.equal(lineOf(now,{left:3*DAY,line:90}),93.33,'a manual edit at the boundary is the new baseline');
  assert.equal(lineOf(now,{left:2*DAY,line:90}),96.67);
  assert.equal(lineOf(now,{left:4*DAY,line:90}),90,'the next weekly window keeps the operator setting');
  assert.equal(lineOf(now,{left:2*DAY}),85,'48 hours releases two thirds of the 45-point reserve');
  assert.equal(lineOf(now,{left:DAY}),100);
  assert.equal(lineOf(now,{left:HOUR}),100,'just before the reset nearly all of it');
  assert.equal(lineOf(now,{left:-HOUR}),55,'a reading of a week already over is not released');
});

test('Jay\'s own account keeps the line he set up to the reset',()=>{
  const now=Date.now();
  assert.equal(lineOf(now,{left:DAY,label:'jay@xplorx.co',line:95}),95);
});

test('the rising line lifts the available share and resumes a paused shared account; before the release it stays paused',()=>{
  const now=Date.now();
  const before=quota.evaluate(reading(now,{left:4*DAY,used:60}),now),during=quota.evaluate(reading(now,{left:DAY,used:60}),now);
  assert.equal(before.available,0,'60% used is past the 55% line');
  assert.equal(during.available,Math.round((100-60)/100*1000)/10);
  const ledger=at=>({accounts:{shared:{state:'paused',label:'共用帳戶',line:55,pausedAt:now-DAY,resetAt:at}}});
  assert.deepEqual(quota.planStops(reading(now,{left:4*DAY,paused:true}),ledger(now+4*DAY),now),[]);
  assert.deepEqual(quota.planStops(reading(now,{left:DAY,paused:true}),ledger(now+DAY),now).map(a=>[a.type,a.line]),[['resume',100]]);
  assert.deepEqual(quota.planStops(reading(now,{left:DAY,used:100}),{accounts:{}},now).map(a=>[a.type,a.line]),[['pause',100]],'past even the rising line it is paused');
});

test('the dashboard names the shared account whose line is being released',()=>{
  const now=Date.now(),result=quota.evaluate(reading(now,{left:DAY,used:10}),now);
  const text=quota.describe({...result,stops:[],stopActions:[]});
  assert.match(text,/共用帳戶 是共用帳號，.*重置前 72／48／24 小時分段放寬停用線，從 55% 逐步放到 100%，目前 100%/);
});
