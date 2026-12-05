const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {promisify}=require('node:util');
const execFile=promisify(require('node:child_process').execFile);

const roots=[
  'codex/.agents/skills/long-task-supervisor/scripts',
  'claude-code/.claude/skills/long-task-supervisor/scripts',
];
const day=86400000;

for(const root of roots)test(root.split('/')[0]+' shared-quota cycle keeps the probe out of rotation and restores only under the line', async()=>{
  const policy=require(path.resolve(__dirname,'..',root,'shared-account-quota.cjs'));
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lt-shared-quota-'));
  const ledger=path.join(dir,'stops.json'),roster=path.join(dir,'roster.json'),bin=path.join(dir,'ocx');
  const old=Object.fromEntries(['LONG_TASK_CLAUDE_QUOTA_FILE','OPENCODEX_OCX_BIN'].map(k=>[k,process.env[k]]));
  const reset=Date.now()+2*day;
  const paused={shared:{state:'paused',label:'共用帳戶',resetAt:reset,pausedAt:Date.now()-360000}};
  const fixture={accounts:[
    {id:'shared',provider:'anthropic',label:'共用帳戶',paused:true,autoSwitchThresholdOverride:55,quota:{weeklyPercent:1,weeklyResetAt:reset}},
    {id:'manual',provider:'anthropic',label:'另一個共用帳戶',paused:true,autoSwitchThresholdOverride:55,quota:null},
  ]};
  const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value));
  const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
  const row=()=>read(roster).accounts[0];
  const input=(used,resetAt=reset)=>({weeklyPercent:used,weeklyResetAt:resetAt});
  const setRosterQuota=quota=>{const state=read(roster);state.accounts[0].quota=quota;save(roster,state);};
  try{
    save(ledger,{accounts:paused});
    save(roster,fixture);
    fs.writeFileSync(bin,`#!/usr/bin/env node
const fs=require('node:fs');
const [,verb,provider,...args]=process.argv.slice(2);
const file=process.env.LONG_TASK_CLAUDE_QUOTA_FILE;
const state=JSON.parse(fs.readFileSync(file));
const row=state.accounts[0];
if(verb==='auto-switch'){
  if(args[0]==='threshold'){
    if(args[2]!=='--account'||args[3]!==row.id)process.exit(4);
    row.autoSwitchThresholdOverride=Number(args[1]);
    fs.writeFileSync(file,JSON.stringify(state));
  }
  console.log(JSON.stringify({autoSwitchThresholdOverride:row.autoSwitchThresholdOverride}));
}else if(verb==='pause'){
  if(args[0]!==row.id)process.exit(5);
  row.paused=true;
  fs.writeFileSync(file,JSON.stringify(state));
}else if(verb==='resume'){
  if(args[0]!==row.id||!args.includes('--if-healthy')||!row.paused||row.autoSwitchThresholdOverride<70)process.exit(6);
  row.paused=false;
  fs.writeFileSync(file,JSON.stringify(state));
}else process.exit(7);
`,{mode:0o700});
    process.env.LONG_TASK_CLAUDE_QUOTA_FILE=roster;
    process.env.OPENCODEX_OCX_BIN=bin;
    let calls=0, value=input(71);
    const probe=async account=>{
      assert.equal(account.id,'shared','the manually paused account must never be probed');
      assert.equal(row().paused,true,'the account must still be ineligible during the quota call');
      calls++;
      return value;
    };

    await policy.sharedCycle(ledger,0,probe,()=>false);
    assert.equal(calls,0);
    let cycle=await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(row().paused,true,'fresh over-limit data must win over cached under-limit data');
    assert.deepEqual(cycle.actions,[]);

    value=input(70);
    await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(row().paused,true,'exactly at the effective line it stays paused');

    value=null;
    cycle=await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(row().paused,true);
    assert.equal(cycle.retry,true);

    value=input(69);
    cycle=await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(cycle.actions[0].type,'resume');
    assert.equal(row().paused,false,'below-line account returns to rotation');
    assert.ok(row().autoSwitchThresholdOverride>=70);
    assert.equal(read(ledger).thresholds.shared.base,55);
    assert.equal(calls,4);
    await policy.sharedCycle(ledger,policy.READ_EVERY_MS,probe,()=>true);
    assert.equal(calls,4,'a second watcher does not repeat the completed check in the same interval');

    setRosterQuota(null);
    cycle=await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(row().paused,true,'failure after a managed release pauses it again');
    assert.equal(cycle.retry,true);

    // The next quota window must compare against Jay's original 55, rather than compounding the previous override.
    value=input(55,Date.now()+6*day);
    cycle=await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(row().paused,true,'at the new weekly line it remains excluded');
    assert.equal(row().autoSwitchThresholdOverride,55);
    assert.equal(read(roster).accounts[1].paused,true);

    // A fresh operator setting supersedes a previously applied release line.
    save(ledger,{accounts:paused,thresholds:{shared:{base:55,applied:70}}});
    const manuallyEdited=read(roster);
    manuallyEdited.accounts[0].autoSwitchThresholdOverride=80;
    save(roster,manuallyEdited);
    value=input(69);
    await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(read(ledger).thresholds.shared.base,80);
    assert.ok(row().autoSwitchThresholdOverride>=86);

    // Removing the shared label returns the effective setting to the owner's own line.
    const privateRoster=read(roster);
    privateRoster.accounts[0].label='個人';
    privateRoster.accounts[0].quota=null;
    save(roster,privateRoster);
    await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(row().autoSwitchThresholdOverride,80);
    assert.equal(row().paused,false);
    assert.equal(read(ledger).accounts.shared,undefined);
    assert.equal(read(ledger).thresholds.shared,undefined);

    // A later operator pause of the same slot must not be mistaken for ours.
    save(roster,fixture);
    save(ledger,{accounts:{shared:{...paused.shared,revision:'original'}}});
    const probeBefore=calls;
    await policy.sharedCycle(ledger,0,probe,()=>true,()=> 'operator-pause');
    assert.equal(row().paused,true);
    assert.equal(calls,probeBefore);
    assert.equal(read(ledger).accounts.shared,undefined);
  }finally{
    for(const [key,value] of Object.entries(old))if(value===undefined)delete process.env[key];else process.env[key]=value;
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

for(const root of roots)test(root.split('/')[0]+' same id from another provider and interrupted threshold writes keep their owners',()=>{
  const policy=require(path.resolve(__dirname,'..',root,'shared-account-quota.cjs'));
  const now=Date.now(),weeklyResetAt=now+5*day;
  const ledger={accounts:{shared:{state:'paused',provider:'anthropic',resetAt:weeklyResetAt,pausedAt:now-day}},
    thresholds:{shared:{provider:'anthropic',base:55,applied:55,pending:70}}};
  const account={id:'shared',provider:'anthropic',label:'共用',autoSwitchThresholdOverride:70,paused:true,
    quota:{weeklyPercent:10,weeklyResetAt}};
  const other={...account,provider:'openai'};
  assert.equal(policy.originalLine(account,ledger),55,'a crash after writing the proxy threshold still preserves its original');
  assert.equal(policy.originalLine(other,ledger),70,'another provider owns its own configured threshold');
  assert.deepEqual(policy.planStops({accounts:[other,account]},ledger,now,{requireFresh:true}).map(a=>[a.type,a.provider]),
    [['resume','anthropic']],'a manually paused OpenAI account must not inherit the Anthropic pause');
});

for(const provider of ['anthropic','openai'])test(provider+' installed OpenCodex selector excludes a slot while both watcher bridges read quota', {
  skip:!process.env.TEST_OPENCODEX_PACKAGE,
},async()=>{
  const actualPackage=process.env.TEST_OPENCODEX_PACKAGE;
  const bun=path.join(actualPackage,'node_modules/bun/bin/bun.exe');
  const bridges=roots.map(root=>path.resolve(__dirname,'..',root,'shared-quota-bridge.ts'));
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lt-shared-opencodex-'));
  const run=path.join(dir,'run'), ledger=path.join(dir,'stops.json'), roster=path.join(dir,'roster.json');
  const preload=path.join(dir,'preload.ts'), cli=path.join(dir,'ocx');
  const reset=Date.now()+2*day;
  const put=(file,data)=>fs.writeFileSync(file,JSON.stringify(data),{mode:0o600});
  try{
    fs.mkdirSync(run);
    const slot={id:'shared',provider,label:'共用帳戶',paused:true,autoSwitchThresholdOverride:55,quota:null};
    put(roster,{accounts:[slot]});
    put(ledger,{accounts:{shared:{state:'paused',label:slot.label,resetAt:reset,pausedAt:Date.now()-day}}});
    put(path.join(dir,'auth.json'),{anthropic:{activeAccountId:'shared',accounts:[{
      ...slot,alias:slot.label,addedAt:Date.now(),credential:{access:'fixture-token',refresh:'fixture-refresh',expires:Date.now()+day},
    }]}});
    put(path.join(dir,'config.json'),{codexAccounts:[{id:'shared',isMain:false,email:'fixture@example.invalid'}],
      pausedCodexAccountIds:['shared'],codexAccountPauseState:{shared:{revision:'fixture-pause'}}});
    put(path.join(dir,'codex-accounts.json'),{shared:{generation:1,credential:{accessToken:'fixture-token',
      refreshToken:'fixture-refresh',expiresAt:Date.now()+day,chatgptAccountId:'fixture-upstream'}}});
    // Use the provider's production decoder and production account selector. The network stub
    // asserts what the selector sees during the provider request, before it returns quota.
    fs.writeFileSync(preload,`
import assert from 'node:assert/strict';
const base=process.env.TEST_OPENCODEX_PACKAGE;
const { getAccountSet }=await import(base+'/src/oauth/store.ts');
const { getEligibleAnthropicAccounts, resolveAnthropicAccountForSession }=await import(base+'/src/oauth/anthropic-routing.ts');
const {loadConfig}=await import(base+'/src/config.ts');
const {getEligiblePoolAccounts}=await import(base+'/src/codex/routing/selection.ts');
globalThis.fetch=async(url,init)=>{
  await Bun.sleep(80);
  if(process.env.TEST_QUOTA_PROVIDER==='openai'){
    assert.equal(String(url),'https://chatgpt.com/backend-api/wham/usage');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer fixture-token');
    assert.equal(loadConfig().pausedCodexAccountIds.includes('shared'),true);
    assert.equal(getEligiblePoolAccounts(loadConfig(),'__main__').includes('shared'),false);
    return Response.json({plan_type:'pro',rate_limit:{allowed:true,limit_reached:false,
      primary_window:{used_percent:1,limit_window_seconds:18000,reset_at:Math.floor(Date.now()/1000+3600)},
      secondary_window:{used_percent:69,limit_window_seconds:604800,reset_at:Math.floor(${reset}/1000)}}});
  }
  assert.equal(String(url),'https://api.anthropic.com/api/oauth/usage');
  assert.equal(init.headers.Authorization,'Bearer fixture-token');
  assert.equal(getAccountSet('anthropic').accounts[0].paused,true);
  assert.equal(getEligibleAnthropicAccounts().includes('shared'),false);
  assert.equal(resolveAnthropicAccountForSession('test',loadConfig(),Date.now(),{accounts:['shared'],fallback:false}).accountId,null);
  return Response.json({seven_day:{utilization:69,resets_at:new Date(${reset}).toISOString()}});
};
`);
    fs.writeFileSync(cli,`#!/usr/bin/env node
const fs=require('node:fs');
const [,,kind,verb,provider]=process.argv;
const file=process.env.TEST_QUOTA_ROSTER;
const state=JSON.parse(fs.readFileSync(file));
const slot=state.accounts[0];
if(kind==='account'&&verb==='list')console.log(JSON.stringify(provider===process.env.TEST_QUOTA_PROVIDER?state:{accounts:[]}));
else if(kind==='account'&&verb==='auto-switch'){
  if(process.argv[5]==='threshold'){
    slot.autoSwitchThresholdOverride=Number(process.argv[6]);
    fs.writeFileSync(file,JSON.stringify(state));
  }
  console.log(JSON.stringify({autoSwitchThresholdOverride:slot.autoSwitchThresholdOverride}));
}else if(kind==='account'&&verb==='resume'&&process.argv.includes('--if-healthy')){
  slot.paused=false;
  fs.writeFileSync(file,JSON.stringify(state));
}else process.exit(2);
`,{mode:0o700});
    // Two different platform watchers reach the same ledger at the same time. Exactly one
    // may read and change the account. The other rechecks the journal inside the shared lock.
    const results=await Promise.all(bridges.map(bridge=>execFile(bun,
      ['--preload',preload,bridge,actualPackage,ledger,'1800000',run,String(process.pid)],{
        env:{...process.env,OPENCODEX_HOME:dir,LONG_TASK_TEMP_ROOT:path.join(dir,'unrelated-temp'),
          OPENCODEX_OCX_BIN:cli,TEST_QUOTA_ROSTER:roster,TEST_QUOTA_PROVIDER:provider},encoding:'utf8',timeout:15000,
    })));
    const cycles=results.map(result=>JSON.parse(result.stdout));
    assert.equal(cycles.filter(cycle=>cycle.skipped).length,1);
    assert.deepEqual(cycles.flatMap(cycle=>cycle.actions||[]).map(action=>action.type),['resume']);
    assert.equal(JSON.parse(fs.readFileSync(roster)).accounts[0].paused,false);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
