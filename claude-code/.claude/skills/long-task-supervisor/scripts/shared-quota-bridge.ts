// Run the shared-account portion of a watcher tick under one host-wide lock.
// The explicit per-account quota readers run while a paused slot is still out of rotation.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createRequire } from 'node:module';

// Whatever stops the bridge, the watcher reads why from the last line it prints.
const fail = (error:any) => {
  const message = String(error?.message ?? error).split('\n')[0].slice(0, 200), code = error?.cause?.code ?? error?.code;
  console.log(JSON.stringify({error: code && !message.includes(code) ? message + '（' + code + '）' : message}));
  process.exit(1);
};
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
const [packageRoot, file, interval, run, parentPid] = process.argv.slice(2);
const require = createRequire(import.meta.url);
const quota = require('./shared-account-quota.cjs');
const { createOAuthFileLock, getAccountSet } =
  await import(packageRoot + '/src/oauth/store.ts');
const { fetchAnthropicAccountQuota } = await import(packageRoot + '/src/providers/quota/anthropic-account-quota.ts');
const eligible = () => {
  if (process.ppid !== Number(parentPid)) return false;
  return quota.activeRun(run);
};

type Slot = {provider:string; id:string};
const {loadConfig} = await import(packageRoot + '/src/config.ts');
const {isCodexAccountPaused} = await import(packageRoot + '/src/codex/account-pause.ts');
const {getCodexAccountAutoSwitchThresholdOverride} = await import(packageRoot + '/src/codex/account-auto-switch.ts');
function pauseState(account:Slot) {
  if(account.provider==='anthropic'){
    const row=getAccountSet('anthropic')?.accounts.find((entry:any)=>entry.id===account.id);
    return {shared:quota.shared({label:row?.alias??row?.email}),paused:row?.paused===true,revision:row?.pauseRevision,threshold:quota.setLine(row),details:row?.pauseDetails};
  }
  const config=loadConfig();
  const row=config.codexAccounts?.find((r:any)=>r.id===account.id);
  return {shared:quota.shared({label:row?.alias??row?.plan??row?.email}),paused:isCodexAccountPaused(config,account.id),revision:config.codexAccountPauseState?.[account.id]?.revision,details:config.codexAccountPauseState?.[account.id]?.details,
    threshold:quota.setLine({autoSwitchThresholdOverride:getCodexAccountAutoSwitchThresholdOverride(config,account.id)})};
}
const pauseRevision=(account:Slot)=>pauseState(account).revision;
function inventory() {
  const config=loadConfig();
  return {
    anthropic:{accounts:(getAccountSet('anthropic')?.accounts||[]).map((row:any)=>({
      id:row.id,provider:'anthropic',label:row.alias??row.email,paused:row.paused===true,
      autoSwitchThresholdOverride:row.autoSwitchThresholdOverride,
    }))},
    openai:{accounts:(config.codexAccounts||[]).filter((row:any)=>!row.isMain).map((row:any)=>({
      id:row.id,provider:'openai',label:row.alias??row.plan??row.email,paused:isCodexAccountPaused(config,row.id),
      autoSwitchThresholdOverride:getCodexAccountAutoSwitchThresholdOverride(config,row.id),
    }))},
  };
}
async function inRotation(account:Slot) {
  if(account.provider==='anthropic'){
    const {getEligibleAnthropicAccounts}=await import(packageRoot+'/src/oauth/anthropic-routing.ts');
    return getEligibleAnthropicAccounts().includes(account.id);
  }
  const {getEligiblePoolAccounts}=await import(packageRoot+'/src/codex/routing/selection.ts');
  return getEligiblePoolAccounts(loadConfig(),'__main__').includes(account.id);
}
async function probe(account:Slot & {paused:boolean}) {
  // Use the provider's paused-account health checks for generation and
  // permanent-refusal fencing. Health alone says nothing about weekly headroom.
  if(account.paused){
    let measured=null, verdict;
    if(account.provider==='anthropic'){
      const {checkOAuthResumeHealth}=await import(packageRoot+'/src/oauth/account-resume-health.ts');
      const {probeAnthropicUsageQuota}=await import(packageRoot+'/src/providers/claude-cli-usage.ts');
      verdict=await checkOAuthResumeHealth('anthropic',account.id,{readUsage:async (_provider:string,token:string)=>{
        const read=await probeAnthropicUsageQuota(token);
        measured=read.quota;
        return read;
      }});
    }else{
      const {checkCodexResumeHealth}=await import(packageRoot+'/src/codex/account-resume-health.ts');
      const {fetchPoolAccountQuota}=await import(packageRoot+'/src/codex/auth-api/pool-quota-probe.ts');
      verdict=await checkCodexResumeHealth(loadConfig(),account.id,async (id:string,plan?:string)=>{
        const read=await fetchPoolAccountQuota(id,true,plan,undefined,false,undefined,undefined,true);
        measured=read.freshQuota;
        return read;
      });
    }
    return verdict?.ok?{quota:measured}:{quota:null,failure:verdict?.reason==='needs_reauth'?'reauth_required':verdict?.reason};
  }
  if (account.provider === 'anthropic') {
    const startedAt=Date.now();
    const read=await fetchAnthropicAccountQuota('anthropic',account.id,true,loadConfig(),true);
    if(!read.unavailable&&read.quota&&read.quota.updatedAt>=startedAt&&read.isCurrent?.()!==false)
      return {quota:read.quota};
    const row=getAccountSet('anthropic')?.accounts.find((entry:any)=>entry.id===account.id);
    return {quota:null, failure:row?.needsReauth?'reauth_required':
      read.quotaFailure==='account_unavailable'?'credential_refresh_failed':undefined};
  }
  if (account.provider === 'openai' && account.id !== '__main__' && eligible()) {
    const { fetchPoolAccountQuota } = await import(packageRoot + '/src/codex/auth-api/pool-quota-probe.ts');
    if (pauseState(account).paused) return {quota:null};
    const {isCodexAccountGenerationLive} = await import(packageRoot + '/src/codex/account-store.ts');
    const result = await fetchPoolAccountQuota(account.id, true, undefined, undefined, false, undefined, undefined, true);
    if (result.needsReauth) return {quota:null, failure:'reauth_required'};
    if (pauseState(account).paused || result.freshCredentialGeneration === undefined ||
        !isCodexAccountGenerationLive(account.id, result.freshCredentialGeneration)) return {quota:null};
    return {quota:result.freshQuota ?? null};
  }
  return {quota:null};
}

// A lock that cannot be made (permission, storage) does not stop the round (#048): it runs without the lock, writes
// nothing and reports the problem. A lock another watcher holds means that watcher owns this reading.
let lockError:any;
try { mkdirSync(dirname(file), {recursive:true, mode:0o700}); } catch (error) { lockError = error; }
const requestedAt=Date.now();
const guard=lockError ? null : await createOAuthFileLock({path:file+'.lock', staleAfterMs:310_000, waitTimeoutMs:1000}).acquire()
  .catch((error:Error)=>{
    if(!error.message.startsWith('Timed out after '))lockError=error;
    return null;
  });
try {
  if ((!guard && !lockError) || !eligible()) {
    console.log(JSON.stringify({skipped:true,retry:!guard && !lockError}));
  } else {
    const result = await quota.sharedCycle(file, Number(interval), probe, eligible, pauseRevision, requestedAt, {inventory, pauseState, inRotation, lockError})
      .catch((error:any)=>{ if (error?.cycle) return error.cycle; throw error; }); // a ledger problem still returns the round
    console.log(JSON.stringify(result));
  }
} finally {
  guard?.release();
}
