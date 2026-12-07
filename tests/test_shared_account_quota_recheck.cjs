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
if(verb==='pause'){
  if(args[0]!==row.id)process.exit(5);
  row.paused=true;
  fs.writeFileSync(file,JSON.stringify(state));
}else if(verb==='resume'){
  if(args[0]!==row.id||!args.includes('--if-healthy')||!row.paused)process.exit(6);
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
      return {quota:value};
    };

    await policy.sharedCycle(ledger,0,probe,()=>false);
    assert.equal(calls,0);
    let cycle=await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(row().paused,true,'fresh over-limit data must win over cached under-limit data');
    assert.deepEqual(cycle.actions,[]);
    assert.match(policy.describePause(policy.pausedAccounts(cycle.ledger)[0]),/本輪週用量 71% 已達停用線/);

    value=input(70);
    await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(row().paused,true,'exactly at the effective line it stays paused');

    value=null;
    cycle=await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(row().paused,true);
    assert.equal(cycle.retry,true);
    assert.match(policy.describePause(policy.pausedAccounts(cycle.ledger)[0]),/未取得有效週額度.*上次週用量 70%.*僅供參考/);

    value=input(69);
    cycle=await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(cycle.actions[0].type,'resume');
    assert.equal(row().paused,false,'below-line account returns to rotation');
    assert.equal(row().autoSwitchThresholdOverride,55,'the live manual setting is untouched');
    assert.equal(read(ledger).accounts.shared.line,70);
    assert.equal(calls,4);
    await policy.sharedCycle(ledger,policy.READ_EVERY_MS,probe,()=>true);
    assert.equal(calls,4,'a second watcher does not repeat the completed check in the same interval');

    setRosterQuota(input(1));
    value=null;
    cycle=await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(row().paused,true,'failure after a managed release pauses it again');
    assert.equal(cycle.retry,true);

    // The next quota window must compare against Jay's original 55, rather than compounding the previous override.
    value=input(55,Date.now()+6*day);
    cycle=await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(row().paused,true,'at the new weekly line it remains excluded');
    assert.equal(row().autoSwitchThresholdOverride,55);
    assert.equal(read(roster).accounts[1].paused,true);

    // A user may deliberately set the same value as an old computed threshold.
    // The live setting wins even if a pre-upgrade ledger contains that number.
    save(ledger,{accounts:paused,thresholds:{shared:{provider:'anthropic',base:55,applied:70}}});
    const manuallyEdited=read(roster);
    manuallyEdited.accounts[0].autoSwitchThresholdOverride=70;
    save(roster,manuallyEdited);
    value=input(75);
    await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(row().paused,false,'75% is below the 80% line based on the new 70% manual setting');
    assert.equal(read(ledger).accounts.shared.line,80);
    assert.equal(row().autoSwitchThresholdOverride,70);
    assert.equal(read(ledger).thresholds,undefined);

    // Removing the shared label exits management and keeps the owner's setting.
    const privateRoster=read(roster);
    privateRoster.accounts[0].label='個人';
    privateRoster.accounts[0].quota=null;
    save(roster,privateRoster);
    await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(row().autoSwitchThresholdOverride,70);
    assert.equal(row().paused,false);
    assert.equal(read(ledger).accounts.shared,undefined);
    assert.equal(read(ledger).thresholds,undefined);

    // A later operator pause of the same slot must not be mistaken for ours.
    save(roster,fixture);
    save(ledger,{accounts:{shared:{...paused.shared,revision:'original'}}});
    const probeBefore=calls;
    await policy.sharedCycle(ledger,0,probe,()=>true,()=> 'operator-pause');
    assert.equal(row().paused,true);
    assert.equal(calls,probeBefore);
    assert.equal(read(ledger).accounts.shared,undefined);

    // A legacy exemption is not evidence that the watcher owns a later manual pause.
    save(ledger,{accounts:{shared:{state:'released',provider:'anthropic',until:reset}}});
    await policy.sharedCycle(ledger,0,probe,()=>true);
    assert.equal(read(ledger).accounts.shared,undefined);
    assert.equal(row().paused,true);
    assert.equal(calls,probeBefore);
  }finally{
    for(const [key,value] of Object.entries(old))if(value===undefined)delete process.env[key];else process.env[key]=value;
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

for(const root of roots)test(root.split('/')[0]+' same id from another provider does not inherit an owned pause',()=>{
  const policy=require(path.resolve(__dirname,'..',root,'shared-account-quota.cjs'));
  const now=Date.now(),weeklyResetAt=now+5*day;
  const ledger={accounts:{shared:{state:'paused',provider:'anthropic',resetAt:weeklyResetAt,pausedAt:now-day}}};
  const account={id:'shared',provider:'anthropic',label:'共用',autoSwitchThresholdOverride:70,paused:true,
    quota:{weeklyPercent:10,weeklyResetAt}};
  const other={...account,provider:'openai'};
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
  const preload=path.join(dir,'preload.ts'), cli=path.join(dir,'bin','ocx');
  const wrapper=path.join(dir,'node_modules/bun/bin/bun.exe');
  const lists=path.join(dir,'refresh.log');
  const reset=Date.now()+2*day;
  const put=(file,data)=>fs.writeFileSync(file,JSON.stringify(data),{mode:0o600});
  try{
    fs.mkdirSync(run);
    fs.mkdirSync(path.dirname(cli));
    fs.mkdirSync(path.dirname(wrapper),{recursive:true});
    fs.symlinkSync(path.join(actualPackage,'src'),path.join(dir,'src'),'dir');
    fs.writeFileSync(wrapper,'#!/bin/sh\nexec "'+bun+'" --preload "'+preload+'" "$@"\n',{mode:0o700});
    const slot={id:'shared',provider,label:'共用帳戶',paused:false,autoSwitchThresholdOverride:55,quota:null};
    put(roster,{accounts:[slot]});
    put(ledger,{accounts:{shared:{state:'released',label:slot.label,provider,until:reset,at:Date.now()-day}}});
    if(provider==='anthropic')put(path.join(dir,'auth.json'),{anthropic:{activeAccountId:'shared',accounts:[{
      ...slot,alias:slot.label,addedAt:Date.now(),credential:{access:'fixture-token',refresh:'fixture-refresh',expires:Date.now()+day},
    }]}});
    put(path.join(dir,'config.json'),{codexAccounts:provider==='openai'?[{id:'shared',isMain:false,alias:slot.label,email:'fixture@example.invalid'}]:[],
      codexAccountAutoSwitchThresholds:{shared:55}});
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
  const fail=process.env.TEST_QUOTA_RESPONSE==='fail';
  if(process.env.TEST_QUOTA_PROVIDER==='openai'){
    assert.equal(String(url),'https://chatgpt.com/backend-api/wham/usage');
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer fixture-token');
    assert.equal(loadConfig().pausedCodexAccountIds.includes('shared'),true);
    assert.equal(getEligiblePoolAccounts(loadConfig(),'__main__').includes('shared'),false);
    appendFileSync(process.env.TEST_QUOTA_PROBE_LOG,'openai\\n');
    if(fail)return Response.json({error:'usage unavailable'},{status:503});
    return Response.json({plan_type:'pro',rate_limit:{allowed:true,limit_reached:false,
      primary_window:{used_percent:1,limit_window_seconds:18000,reset_at:Math.floor(Date.now()/1000+3600)},
      secondary_window:{used_percent:used,limit_window_seconds:604800,reset_at:Math.floor(${reset}/1000)}}});
  }
  assert.equal(String(url),'https://api.anthropic.com/api/oauth/usage');
  assert.equal(init.headers.Authorization,'Bearer fixture-token');
  assert.equal(getAccountSet('anthropic').accounts[0].paused,true);
  assert.equal(getEligibleAnthropicAccounts().includes('shared'),false);
  assert.equal(resolveAnthropicAccountForSession('test',loadConfig(),Date.now(),{accounts:['shared'],fallback:false}).accountId,null);
  appendFileSync(process.env.TEST_QUOTA_PROBE_LOG,'anthropic\\n');
  if(fail)return Response.json({error:'usage unavailable'},{status:503});
  return Response.json({seven_day:{utilization:used,resets_at:new Date(${reset}).toISOString()}});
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
  if(verb==='resume')assert.ok(process.argv.includes('--if-healthy'));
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
    const runBridge=async(bridge,usage,interval=0)=>{
      const result=await execFile(bun,['--preload',preload,bridge,actualPackage,ledger,String(interval),run,String(process.pid)],{
        env:{...env,TEST_QUOTA_RESPONSE:String(usage)},encoding:'utf8',timeout:20000,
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
    // Legacy release records with a future reset must be re-paused. Both platforms
    // participate, but only one may read usage for the same round.
    fs.writeFileSync(path.join(run,'PAUSED.json'),'{}');
    assert.deepEqual(await runBridge(bridges[1],91),{skipped:true,retry:false});
    assert.equal(fs.existsSync(lists),false);
    assert.equal(await inRotation(),true);
    fs.unlinkSync(path.join(run,'PAUSED.json'));
    const cycles=await Promise.all(bridges.map(bridge=>runBridge(bridge,91,1800000)));
    assert.equal(cycles.filter(cycle=>cycle.skipped).length,1);
    assert.equal(paused(),true);
    assert.equal(JSON.parse(fs.readFileSync(ledger)).accounts.shared.state,'paused');
    assert.equal(fs.readFileSync(probeLog,'utf8').trim(),provider);
    assert.equal(await inRotation(),false);
    const unavailable=await runBridge(bridges[1],'fail');
    assert.equal(unavailable.retry,true);
    assert.equal(paused(),true,'failed direct read leaves the shared account out');
    assert.equal(await inRotation(),false);
    const codexQuota=path.resolve(__dirname,'..',roots[0],'claude-quota.cjs');
    const source=`
const quota=require(process.argv[1]), state={};
quota.refresh(state,Date.now(),process.argv[2]).then(()=>{
  console.log(JSON.stringify(state.claudeQuota));
}).catch(error=>{console.error(error);process.exitCode=1;});
`;
    const active=await execFile(process.execPath,['-e',source,codexQuota,run],{
      env:{...env,TEST_QUOTA_RESPONSE:'70'},encoding:'utf8',timeout:20000,
    });
    const dashboard=JSON.parse(active.stdout);
    assert.equal(dashboard.readError,undefined);
    assert.equal(dashboard.openai.held,true,'the private OpenAI subscription floor still gates long tasks');
    assert.equal(dashboard.openai.resetAt,Math.floor((reset+day)/1000)*1000);
    assert.deepEqual(fs.readFileSync(lists,'utf8').trim().split('\n').sort(),
      ['anthropic','openai','anthropic','openai','anthropic','openai'].sort());
    assert.equal(paused(),true,'at the line it stays out');
    assert.equal(await inRotation(),false);
    const low=await runBridge(bridges[1],69);
    assert.deepEqual(low.actions.map(action=>action.type),['resume']);
    assert.equal(paused(),false);
    assert.equal(await inRotation(),true,'OpenCodex can pick the safely released slot');
    assert.equal(low.ledger.accounts.shared.line,70);
    assert.equal(JSON.parse(fs.readFileSync(roster)).accounts[0].autoSwitchThresholdOverride,55);
    // A successful release is also rechecked, under the same exclusion, on the next cycle.
    await runBridge(bridges[0],91);
    assert.equal(paused(),true);
    assert.equal(await inRotation(),false);
    assert.ok(fs.readFileSync(probeLog,'utf8').trim().split('\n').length>=5);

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
    // The next manual value matches the previous computed value on purpose.
    // The bridge must use it as the new manual baseline and leave it in place.
    await setManual(low.ledger.accounts.shared.line);
    const sameValue=await runBridge(bridges[1],75);
    assert.equal(sameValue.ledger.accounts.shared.line,80);
    assert.equal(sameValue.reading[provider].accounts[0].autoSwitchThresholdOverride,70);
    assert.deepEqual(sameValue.actions.map(action=>action.type),['resume']);
    assert.equal(await inRotation(),true);

    if(provider==='anthropic'){
      await setManual(55);
      await runBridge(bridges[0],91);
      const auth=path.join(dir,'auth.json');
      const expired=JSON.parse(fs.readFileSync(auth));
      expired.anthropic.accounts[0].credential.expires=Date.now()-60000;
      put(auth,expired);
      const previous=JSON.parse(fs.readFileSync(roster));
      const oldAt=Date.parse('2026-12-06T18:37:19Z');
      previous.accounts[0].quota={weeklyPercent:1,weeklyResetAt:reset,updatedAt:oldAt};
      put(roster,previous);
      const saved=JSON.parse(fs.readFileSync(ledger));
      delete saved.accounts.shared.weeklyUsed;
      delete saved.accounts.shared.readAt;
      put(ledger,saved);
      const probeBefore=fs.readFileSync(probeLog,'utf8');
      for(const [index,bridge] of bridges.entries()){
        const result=await runBridge(bridge,1);
        const policy=require(path.resolve(__dirname,'..',roots[index],'shared-account-quota.cjs'));
        const stop=policy.pausedAccounts(result.ledger)[0];
        assert.equal(stop.failure,'credential_expiring');
        assert.deepEqual(stop.previous,{weeklyUsed:1,at:oldAt});
        assert.equal(stop.weeklyUsed,undefined,'an old quota is display-only');
        const scriptDir=path.resolve(__dirname,'..',roots[index]);
        const summary=index===0
          ? require(path.join(scriptDir,'claude-quota.cjs')).describe({step:0,available:null,stops:[stop]})
          : require(path.join(scriptDir,'dashboard.cjs')).render({state:{sharedQuota:{stops:[stop]}},paced:{packages:[]}});
        assert.match(summary,/無法在暫停中續期.*上次週用量 1%.*02:37:19.*僅供參考/);
        assert.doesNotMatch(summary,/已達停用線/);
        assert.equal(result.reading.anthropic.accounts[0].quota,null);
        assert.equal(result.retry,true);
        assert.equal(await inRotation(),false);
      }
      assert.equal(fs.readFileSync(probeLog,'utf8'),probeBefore);

      const guard=path.join(dir,'actual-auth-guard.ts');
      fs.writeFileSync(guard,`
import assert from 'node:assert/strict';
const base=process.env.TEST_OPENCODEX_PACKAGE;
const {getValidAccessTokenForAccount,OAuthAccountPausedError}=await import(base+'/src/oauth/index.ts');
const {checkOAuthResumeHealth}=await import(base+'/src/oauth/account-resume-health.ts');
const {getTokenForAccountQuotaProbe}=await import(base+'/src/providers/quota/account-cache.ts');
globalThis.fetch=async()=>{throw Error('No network operation should be attempted on this path');};
await assert.rejects(getValidAccessTokenForAccount('anthropic','shared'),OAuthAccountPausedError);
await assert.rejects(getTokenForAccountQuotaProbe('anthropic','shared'),/account is paused/);
assert.deepEqual(await checkOAuthResumeHealth('anthropic','shared'),{ok:false,reason:'credential_expired'});
`);
      await execFile(bun,[guard],{env,encoding:'utf8',timeout:15000});

      // Replay an external restoration with the stale watcher pause still on disk.
      // Updating a credential is simulated in this isolated store; changing the
      // pause and threshold uses OpenCodex's actual settings functions.
      const restored=JSON.parse(fs.readFileSync(auth));
      restored.anthropic.accounts[0].credential.expires=Date.now()+day;
      put(auth,restored);
      const operatorChange=path.join(dir,'manual-settings.ts');
      fs.writeFileSync(operatorChange,`
import assert from 'node:assert/strict';
import fs from 'node:fs';
const base=process.env.TEST_OPENCODEX_PACKAGE;
const {setAccountPaused,setAnthropicAccountThreshold}=await import(base+'/src/oauth/store.ts');
assert.equal(await setAnthropicAccountThreshold('shared',90),true);
assert.notEqual((await setAccountPaused('anthropic','shared',false)).status,'not-found');
const file=process.env.TEST_QUOTA_ROSTER;
const state=JSON.parse(fs.readFileSync(file));
Object.assign(state.accounts[0],{paused:false,autoSwitchThresholdOverride:90});
fs.writeFileSync(file,JSON.stringify(state));
`);
      const manualResume=()=>execFile(bun,[operatorChange],{env,encoding:'utf8',timeout:5000});
      const watcherPause=JSON.parse(fs.readFileSync(ledger)).accounts.shared;
      await manualResume();
      const operatorRevision=JSON.parse(fs.readFileSync(auth)).anthropic.accounts[0].pauseRevision;
      assert.notEqual(operatorRevision,watcherPause.revision);
      assert.equal(await inRotation(),true);
      const repaired=await runBridge(bridges[0],1);
      assert.deepEqual(repaired.actions.map(action=>action.type),['resume']);
      assert.equal(repaired.reading.anthropic.accounts[0].quota.weeklyPercent,1);
      assert.equal(repaired.ledger.accounts.shared.state,'managed');
      assert.ok(repaired.ledger.accounts.shared.line>90,'the latest manually set threshold becomes the baseline');
      assert.equal(JSON.parse(fs.readFileSync(auth)).anthropic.accounts[0].autoSwitchThresholdOverride,90);
      assert.equal(await inRotation(),true);
      assert.equal(repaired.retry,false);

      const heldAgain=await runBridge(bridges[0],97);
      assert.equal(heldAgain.ledger.accounts.shared.state,'paused');
      await manualResume();
      const above=await runBridge(bridges[1],97);
      assert.equal(above.ledger.accounts.shared.state,'paused');
      assert.equal(above.ledger.accounts.shared.weeklyUsed,97);
      assert.ok(above.ledger.accounts.shared.line<97 && above.ledger.accounts.shared.line>=90);
      assert.equal(await inRotation(),false,'a manual release does not override a new above-line reading');
    }

  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
