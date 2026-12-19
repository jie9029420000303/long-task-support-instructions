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

for(const root of roots)test(root.split('/')[0]+' shared-quota cycle checks manual pauses before resuming and applies both staged release examples', async()=>{
  const policy=require(path.resolve(__dirname,'..',root,'shared-account-quota.cjs'));
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lt-shared-quota-'));
  const ledger=path.join(dir,'stops.json'),roster=path.join(dir,'roster.json'),bin=path.join(dir,'ocx');
  const old=Object.fromEntries(['LONG_TASK_CLAUDE_QUOTA_FILE','OPENCODEX_OCX_BIN'].map(k=>[k,process.env[k]]));
  const reset=Date.now()+3*day;
  const paused={shared:{state:'paused',label:'共用帳戶',resetAt:reset,pausedAt:Date.now()-360000}};
  const fixture={accounts:[
    {id:'shared',provider:'anthropic',label:'共用帳戶',paused:true,autoSwitchThresholdOverride:70,quota:{weeklyPercent:1,weeklyResetAt:reset}},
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
if(verb==='pause'){
  if(args[0]!==row.id)process.exit(5);
  row.paused=true;
  fs.writeFileSync(file,JSON.stringify(state));
}else if(verb==='resume'){
  if(args[0]!==row.id||args.includes('--if-healthy')||!row.paused)process.exit(6);
  row.paused=false;
  fs.writeFileSync(file,JSON.stringify(state));
}else process.exit(7);
`,{mode:0o700});
    process.env.LONG_TASK_CLAUDE_QUOTA_FILE=roster;
    process.env.OPENCODEX_OCX_BIN=bin;
    let calls=0, manual=0, value=input(82);
    const probe=async account=>{
      if(account.id==='manual'){manual++;return {quota:input(55,Date.now()+6*day)};}
      assert.equal(row().paused,account.paused,'the account must not change before its fresh read');
      calls++;
      return {quota:value};
    };
    await policy.sharedCycle(ledger,0,probe,()=>false);
    assert.equal(calls,0);
    let cycle=await policy.sharedCycle(ledger,0,probe,()=>true,()=>'watcher-pause');
    assert.deepEqual(cycle.actions.map(a=>a.type),[]);
    assert.equal(row().paused,true);
    assert.equal(cycle.ledger.accounts.shared.line,80);
    assert.equal(cycle.ledger.accounts.shared.weeklyUsed,82);

    const edited=read(roster);
    edited.accounts[0].autoSwitchThresholdOverride=90;
    save(roster,edited);
    value=input(83,Date.now()+2*day);
    cycle=await policy.sharedCycle(ledger,0,probe,()=>true,()=>'watcher-pause');
    assert.deepEqual(cycle.actions.map(a=>a.type),['resume']);
    assert.equal(cycle.ledger.accounts.shared.line,96.67);
    assert.equal(row().paused,false);
    assert.equal(row().autoSwitchThresholdOverride,90);
    await policy.sharedCycle(ledger,policy.READ_EVERY_MS,probe,()=>true,()=>'watcher-pause');
    assert.equal(calls,2);

    value=null;
    cycle=await policy.sharedCycle(ledger,0,probe,()=>true,()=>'watcher-pause');
    assert.equal(row().paused,true,'a failed refresh leaves the account paused');
    assert.equal(cycle.retry,true);
    assert.match(policy.describePause(policy.pausedAccounts(cycle.ledger)[0]),/未取得有效週額度.*上次週用量 83%.*僅供參考/);

    value=input(100,Date.now()+day);
    cycle=await policy.sharedCycle(ledger,0,probe,()=>true,()=>'watcher-pause');
    assert.equal(row().paused,true);
    assert.equal(cycle.ledger.accounts.shared.line,100,'the final 24 hours releases the remaining third');
    value=input(90,Date.now()+6*day);
    cycle=await policy.sharedCycle(ledger,0,probe,()=>true,()=>'watcher-pause');
    assert.equal(row().paused,true,'the new week uses the manual line again');
    assert.equal(cycle.ledger.accounts.shared.line,90);

    const count=calls;
    await policy.sharedCycle(ledger,0,probe,()=>true,()=> 'operator-pause');
    assert.equal(calls,count+1);
    assert.equal(calls,manual);
    assert.equal(row().paused,true);
    assert.equal(read(ledger).accounts.shared.revision,'operator-pause');
    assert.equal(read(roster).accounts[1].paused,true);
    // A crash after the CLI changed the account must not strand it on restart.
    value=input(1,Date.now()+6*day);
    await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(row().paused,false);
    const rename=fs.renameSync;
    try{
      fs.renameSync=(from,to)=>{if(to===ledger)throw Object.assign(Error('ENOSPC'),{code:'ENOSPC'});return rename(from,to);};
      value=input(95,Date.now()+6*day);
      await assert.rejects(policy.sharedCycle(ledger,0,probe,()=>true),/ENOSPC/);
    }finally{fs.renameSync=rename;}
    assert.equal(row().paused,true);
    assert.equal(read(ledger).accounts.shared.state,'managed');
    for(const bad of [input(1,Date.now()-1),input(90,Date.now()+6*day),input(95,Date.now()+6*day),null]){
      value=bad;
      const before=calls;
      await policy.sharedCycle(ledger,0,probe,()=>true);
      assert.equal(calls,before+1);
      assert.equal(row().paused,true);
    }
    let active=true;
    const stopped=await policy.sharedCycle(ledger,0,async()=>{active=false;return {quota:input(1)};},()=>active);
    assert.equal(stopped.skipped,true);
    assert.equal(row().paused,true);
    value=input(1,Date.now()+6*day);
    const withoutLine=read(roster);
    withoutLine.accounts[0].autoSwitchThresholdOverride=null;
    save(roster,withoutLine);
    const missing=await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(missing.ledger.accounts.shared.failure,'threshold_unavailable');
    assert.equal(row().paused,true);
    withoutLine.accounts[0].autoSwitchThresholdOverride=55;
    save(roster,withoutLine);
    await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(row().paused,false);

  }finally{
    for(const [key,value] of Object.entries(old))if(value===undefined)delete process.env[key];else process.env[key]=value;
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

for(const root of roots)test(root.split('/')[0]+' same id from another provider gets its own threshold check',()=>{
  const policy=require(path.resolve(__dirname,'..',root,'shared-account-quota.cjs'));
  const now=Date.now(),weeklyResetAt=now+5*day;
  const ledger={accounts:{shared:{state:'paused',provider:'anthropic',resetAt:weeklyResetAt,pausedAt:now-day}}};
  const account={id:'shared',provider:'anthropic',label:'共用',autoSwitchThresholdOverride:70,paused:true,
    quota:{weeklyPercent:10,weeklyResetAt}};
  const other={...account,provider:'openai'};
  assert.deepEqual(policy.planStops({accounts:[other,account]},ledger,now,{requireFresh:true}).map(a=>[a.type,a.provider]),
    [['resume','openai'],['resume','anthropic']],'manual and watcher pauses both recover independently');
});

for(const provider of ['anthropic','openai'])test(provider+' installed OpenCodex readers check 82% and 83% before resuming on both watcher bridges', {
  skip:!process.env.TEST_OPENCODEX_PACKAGE,
},async()=>{
  const actualPackage=process.env.TEST_OPENCODEX_PACKAGE;
  const bun=path.join(actualPackage,'node_modules/bun/bin/bun.exe');
  const bridges=roots.map(root=>path.resolve(__dirname,'..',root,'shared-quota-bridge.ts'));
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lt-shared-opencodex-'));
  const run=path.join(dir,'run'), ledger=path.join(dir,'stops.json'), roster=path.join(dir,'roster.json');
  const preload=path.join(dir,'preload.ts'), cli=path.join(dir,'bin','ocx');
  const wrapper=path.join(dir,'node_modules/bun/bin/bun.exe');
  const lists=path.join(dir,'refresh.log');
  const reset=Date.now()+3*day-3600000;
  const put=(file,data)=>fs.writeFileSync(file,JSON.stringify(data),{mode:0o600});
  try{
    fs.mkdirSync(run);
    fs.mkdirSync(path.dirname(cli));
    fs.mkdirSync(path.dirname(wrapper),{recursive:true});
    fs.symlinkSync(path.join(actualPackage,'src'),path.join(dir,'src'),'dir');
    fs.writeFileSync(wrapper,'#!/bin/sh\nexec "'+bun+'" --preload "'+preload+'" "$@"\n',{mode:0o700});
    const slot={id:'shared',provider,label:'共用帳戶',paused:true,autoSwitchThresholdOverride:70,quota:null};
    put(roster,{accounts:[slot]});
    // Start with a manual pause and no ledger.
    if(provider==='anthropic')put(path.join(dir,'auth.json'),{anthropic:{activeAccountId:'shared',accounts:[{
      ...slot,alias:slot.label,addedAt:Date.now(),credential:{access:'fixture-token',refresh:'fixture-refresh',expires:Date.now()+day},
    }]}});
    put(path.join(dir,'config.json'),{codexAccounts:provider==='openai'?[{id:'shared',isMain:false,alias:slot.label,email:'fixture@example.invalid'}]:[],
      pausedCodexAccountIds:provider==='openai'?['shared']:[],codexAccountAutoSwitchThresholds:{shared:70}});
    put(path.join(dir,'codex-accounts.json'),{shared:{generation:1,credential:{accessToken:'fixture-token',
      refreshToken:'fixture-refresh',expiresAt:Date.now()+day,chatgptAccountId:'fixture-upstream'}}});
    // Use the provider's production decoder and production account selector. The network stub
    // asserts what the selector sees during the provider request, before it returns quota.
    fs.writeFileSync(preload,`
import assert from 'node:assert/strict';
import {appendFileSync} from 'node:fs';
const base=process.env.TEST_OPENCODEX_PACKAGE;
const { getAccountSet }=await import(base+'/src/oauth/store.ts');
const { getEligibleAnthropicAccounts, resolveAnthropicAccountForSession }=await import(base+'/src/oauth/anthropic-routing.ts');
const {loadConfig}=await import(base+'/src/config.ts');
const {getEligiblePoolAccounts}=await import(base+'/src/codex/routing/selection.ts');
globalThis.fetch=async(url,init)=>{
  await Bun.sleep(80);
  const used=Number(process.env.TEST_QUOTA_RESPONSE);
  const reset=Number(process.env.TEST_QUOTA_RESET);
  if(String(url)==='https://api.anthropic.com/v1/oauth/token'){
    assert.equal(getAccountSet('anthropic').accounts[0].paused,undefined);
    appendFileSync(process.env.TEST_QUOTA_PROBE_LOG,'refresh\\n');
    return Response.json({access_token:'fixture-renewed',refresh_token:'fixture-rotated',expires_in:3600});
  }
  const fail=process.env.TEST_QUOTA_RESPONSE==='fail';
  const paused=JSON.parse((await import('node:fs')).readFileSync(process.env.TEST_QUOTA_ROSTER)).accounts[0].paused;
  if(process.env.TEST_QUOTA_PROVIDER==='openai'){
    assert.equal(String(url),'https://chatgpt.com/backend-api/wham/usage');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer fixture-token');
    assert.equal((loadConfig().pausedCodexAccountIds||[]).includes('shared'),paused);
    assert.equal(getEligiblePoolAccounts(loadConfig(),'__main__').includes('shared'),!paused);
    appendFileSync(process.env.TEST_QUOTA_PROBE_LOG,'openai\\n');
    if(fail)return Response.json({error:'usage unavailable'},{status:503});
    return Response.json({plan_type:'pro',rate_limit:{allowed:true,limit_reached:false,
      primary_window:{used_percent:1,limit_window_seconds:18000,reset_at:Math.floor(Date.now()/1000+3600)},
      secondary_window:{used_percent:used,limit_window_seconds:604800,reset_at:Math.floor(reset/1000)}}});
  }
  assert.equal(String(url),'https://api.anthropic.com/api/oauth/usage');
  assert.match(new Headers(init.headers).get('authorization'),/^Bearer fixture-(token|renewed)$/);
  assert.equal(Boolean(getAccountSet('anthropic').accounts[0].paused),paused);
  assert.equal(getEligibleAnthropicAccounts().includes('shared'),!paused);
  appendFileSync(process.env.TEST_QUOTA_PROBE_LOG,'anthropic\\n');
  if(fail)return Response.json({error:'usage unavailable'},{status:503});
  return Response.json({seven_day:{utilization:used,resets_at:new Date(reset).toISOString()}});
};
`);
    const probeLog=path.join(dir,'probes.log');
    fs.writeFileSync(cli,`#!${bun}
import assert from 'node:assert/strict';
import fs from 'node:fs';
const base=process.env.TEST_OPENCODEX_PACKAGE;
const { loadConfig, saveConfig }=await import(base+'/src/config.ts');
const { setCodexAccountPaused }=await import(base+'/src/codex/account-pause.ts');
const { setAccountPaused }=await import(base+'/src/oauth/store.ts');
const [,,kind,verb,provider]=process.argv;
const file=process.env.TEST_QUOTA_ROSTER;
const state=JSON.parse(fs.readFileSync(file));
const slot=state.accounts[0];
if(kind==='agent'&&verb==='status')console.log(JSON.stringify({plaintextV2AgentMessages:true}));
else if(kind==='account'&&verb==='list'){
  assert.deepEqual(process.argv.slice(5),['--quota','--refresh','--json']);
  fs.appendFileSync(process.env.TEST_QUOTA_LISTS,provider+'\\n');
  const accounts=provider===process.env.TEST_QUOTA_PROVIDER?[slot]:[];
  if(provider==='openai')accounts.push({id:'__main__',provider,plan:'prolite',label:'prolite',paused:false,
    quota:{weeklyPercent:99,weeklyResetAt:Math.floor(${reset+day}/1000)}});
  console.log(JSON.stringify({accounts}));
}else if(kind==='account'&&(verb==='pause'||verb==='resume')){
  if(verb==='resume')assert.ok(!process.argv.includes('--if-healthy'));
  slot.paused=verb==='pause';
  if(provider==='anthropic')assert.notEqual((await setAccountPaused(provider,slot.id,slot.paused)).status,'not-found');
  else {
    const config=loadConfig();setCodexAccountPaused(config,slot.id,slot.paused);saveConfig(config);
  }
  fs.writeFileSync(file,JSON.stringify(state));
}else process.exit(2);
`,{mode:0o700});
    const env={...process.env,OPENCODEX_HOME:dir,LONG_TASK_TEMP_ROOT:path.join(dir,'unrelated-temp'),
      OPENCODEX_OCX_BIN:cli,LONG_TASK_ACCOUNT_STOPS_FILE:ledger,TEST_QUOTA_ROSTER:roster,TEST_QUOTA_PROVIDER:provider,
      TEST_QUOTA_PROBE_LOG:probeLog,TEST_QUOTA_LISTS:lists};
    delete env.LONG_TASK_CLAUDE_QUOTA_FILE;
    const runBridge=async(bridge,usage,interval=0,resetAt=reset)=>{
      const result=await execFile(bun,['--preload',preload,bridge,actualPackage,ledger,String(interval),run,String(process.pid)],{
        env:{...env,TEST_QUOTA_RESPONSE:String(usage),TEST_QUOTA_RESET:String(resetAt)},encoding:'utf8',timeout:20000,
      });
      return JSON.parse(result.stdout);
    };
    const paused=()=>JSON.parse(fs.readFileSync(roster)).accounts[0].paused;
    const selector=path.join(dir,'selector.ts');
    fs.writeFileSync(selector,`
const base=process.env.TEST_OPENCODEX_PACKAGE;
const {getEligibleAnthropicAccounts}=await import(base+'/src/oauth/anthropic-routing.ts');
const {getEligiblePoolAccounts}=await import(base+'/src/codex/routing/selection.ts');
const {loadConfig}=await import(base+'/src/config.ts');
console.log(JSON.stringify((process.env.TEST_QUOTA_PROVIDER==='anthropic'?
  getEligibleAnthropicAccounts():getEligiblePoolAccounts(loadConfig(),'__main__')).includes('shared')));
`);
    const inRotation=async()=>JSON.parse((await execFile(bun,[selector],{env,encoding:'utf8',timeout:5000})).stdout);
    fs.writeFileSync(path.join(run,'PAUSED.json'),'{}');
    assert.deepEqual(await runBridge(bridges[1],82),{skipped:true,retry:false});
    assert.equal(fs.existsSync(lists),false);
    assert.equal(await inRotation(),false);
    fs.unlinkSync(path.join(run,'PAUSED.json'));
    const cycles=await Promise.all(bridges.map(bridge=>runBridge(bridge,82,1800000)));
    assert.equal(cycles.filter(cycle=>cycle.skipped).length,1);
    const first=cycles.find(cycle=>!cycle.skipped);
    assert.deepEqual(first.actions.map(a=>a.type),[]);
    assert.equal(first.ledger.accounts.shared.line,80);
    assert.equal(first.ledger.accounts.shared.weeklyUsed,82);
    assert.equal(paused(),true);
    assert.equal(await inRotation(),false);
    assert.equal(fs.readFileSync(probeLog,'utf8').trim(),provider);

    const editThreshold=path.join(dir,'set-manual-threshold.ts');
    fs.writeFileSync(editThreshold,`
import assert from 'node:assert/strict';
import fs from 'node:fs';
const base=process.env.TEST_OPENCODEX_PACKAGE;
const threshold=Number(process.argv[2]);
if(process.env.TEST_QUOTA_PROVIDER==='anthropic'){
  const {setAnthropicAccountThreshold}=await import(base+'/src/oauth/store.ts');
  assert.equal(await setAnthropicAccountThreshold('shared',threshold),true);
}else{
  const {loadConfig,saveConfig}=await import(base+'/src/config.ts');
  const {setCodexAccountAutoSwitchThresholdOverride}=await import(base+'/src/codex/account-auto-switch.ts');
  const config=loadConfig();
  setCodexAccountAutoSwitchThresholdOverride(config,'shared',threshold);
  saveConfig(config);
}
const file=process.env.TEST_QUOTA_ROSTER;
const state=JSON.parse(fs.readFileSync(file));
state.accounts[0].autoSwitchThresholdOverride=threshold;
fs.writeFileSync(file,JSON.stringify(state));
`);
    const setManual=threshold=>execFile(bun,[editThreshold,String(threshold)],{env,encoding:'utf8',timeout:5000});
    // Run both of Jay's scenarios on each platform, using the real bridge and selector.
    const nextReset=Date.now()+2*day-3600000;
    for(const bridge of bridges){
      await setManual(70);
      const high=await runBridge(bridge,82);
      assert.equal(high.ledger.accounts.shared.line,80);
      assert.equal(await inRotation(),false);
      await setManual(90);
      const low=await runBridge(bridge,83,0,nextReset);
      assert.deepEqual(low.actions.map(a=>a.type),['resume']);
      assert.equal(low.actions[0].error,undefined);
      assert.equal(low.ledger.accounts.shared.line,96.67);
      assert.equal(low.ledger.accounts.shared.weeklyUsed,83);
      assert.equal(low.reading[provider].accounts[0].autoSwitchThresholdOverride,90);
      assert.equal(await inRotation(),true);
    }
    // Exercise the same CJS->Bun path used by each watcher, not just the TS CLI.
    const entry=async(index,usage)=>{
      const cmd=index===0?
        "const s={};require('./claude-quota.cjs').refresh(s,Date.now(),process.argv[1],{force:true}).then(()=>console.log(JSON.stringify(s.claudeQuota)))":
        "require('./shared-account-quota.cjs').runSharedCycle(process.argv[1]).then(c=>console.log(JSON.stringify(c)))";
      const p=await execFile(process.execPath,['-e',cmd,run],{cwd:path.dirname(bridges[index]),timeout:30000,
        env:{...env,TEST_QUOTA_RESPONSE:String(usage),TEST_QUOTA_RESET:String(nextReset)}});
      return JSON.parse(p.stdout);
    };
    const reached=await entry(0,100);
    assert.equal(reached.stopActions[0].type,'pause');
    assert.equal(await inRotation(),false);
    const release=await entry(1,1);
    assert.equal(release.actions[0].type,'resume');
    assert.equal(release.actions[0].error,undefined);
    assert.equal(await inRotation(),true);
    const unavailable=await runBridge(bridges[1],'fail',0,nextReset);
    assert.equal(unavailable.retry,true);
    assert.equal(await inRotation(),false);
    if(provider==='anthropic'){
      const auth=path.join(dir,'auth.json');
      const expired=JSON.parse(fs.readFileSync(auth));
      expired.anthropic.accounts[0].credential.expires=Date.now()-60000;
      put(auth,expired);
      const expiredResult=await runBridge(bridges[0],83,0,nextReset);
      assert.equal(expiredResult.ledger.accounts.shared.failure,'credential_expired');
      assert.equal(await inRotation(),false);
      assert.doesNotMatch(fs.readFileSync(probeLog,'utf8'),/refresh/);
      expired.anthropic.accounts[0].credential.expires=Date.now()+day;
      put(auth,expired);
      const renewed=await runBridge(bridges[0],83,0,nextReset);
      assert.equal(renewed.ledger.accounts.shared.line,96.67);
      assert.equal(await inRotation(),true);

    }
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
