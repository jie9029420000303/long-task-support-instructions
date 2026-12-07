// Run the shared-account portion of a watcher tick under one host-wide lock.
// The explicit per-account quota readers do not need to resume the routing slot.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createRequire } from 'node:module';

const [packageRoot, file, interval, run, parentPid] = process.argv.slice(2);
const require = createRequire(import.meta.url);
const quota = require('./shared-account-quota.cjs');
const { createOAuthFileLock, credentialGeneration, getAccountSet } =
  await import(packageRoot + '/src/oauth/store.ts');
const { probeAnthropicUsageQuota } = await import(packageRoot + '/src/providers/claude-cli-usage.ts');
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
    return {paused:row?.paused===true,revision:row?.pauseRevision,threshold:quota.setLine(row)};
  }
  const config=loadConfig();
  return {paused:isCodexAccountPaused(config,account.id),revision:config.codexAccountPauseState?.[account.id]?.revision,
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
async function probe(account:Slot) {
  if (account.provider === 'anthropic') {
    const find = () => getAccountSet('anthropic')?.accounts.find((row: any) => row.id === account.id);
    const before = find();
    if (!eligible() || !before?.paused || before.pauseDetails) return {quota:null};
    if (before.needsReauth) return {quota:null, failure:'reauth_required'};
    // OpenCodex's Anthropic refresh entry points deliberately refuse paused
    // credentials. Preserve the hold and diagnose the expiry without using a raw refresh token.
    if (before.credential.expires <= Date.now() + 60_000) return {quota:null, failure:'credential_expiring'};
    const generation = credentialGeneration(before.credential);
    const result = await probeAnthropicUsageQuota(before.credential.access);
    const after = find();
    if (!after?.paused || after.needsReauth || after.pauseDetails ||
        after.pauseRevision !== before.pauseRevision || credentialGeneration(after.credential) !== generation) return {quota:null};
    return {quota:result.quota};
  }
  if (account.provider === 'openai' && account.id !== '__main__' && eligible()) {
    const { fetchPoolAccountQuota } = await import(packageRoot + '/src/codex/auth-api/pool-quota-probe.ts');
    const before = loadConfig();
    const token = before.codexAccountPauseState?.[account.id];
    if (!isCodexAccountPaused(before, account.id) || token?.details) return {quota:null};
    const {isCodexAccountGenerationLive} = await import(packageRoot + '/src/codex/account-store.ts');
    const result = await fetchPoolAccountQuota(account.id, true, undefined, undefined, false, undefined, undefined, true);
    const after = loadConfig();
    if (!isCodexAccountPaused(after, account.id) ||
        after.codexAccountPauseState?.[account.id]?.revision !== token?.revision || result.needsReauth ||
        result.freshCredentialGeneration === undefined || !isCodexAccountGenerationLive(account.id, result.freshCredentialGeneration)) return {quota:null};
    return {quota:result.freshQuota ?? null};
  }
  return {quota:null};
}

mkdirSync(dirname(file), {recursive:true, mode:0o700});
const requestedAt=Date.now();
const guard=await createOAuthFileLock({path:file+'.lock', staleAfterMs:310_000, waitTimeoutMs:1000}).acquire()
  .catch((error:Error)=>{
    if(!error.message.startsWith('Timed out after '))throw error;
    return null; // Another watcher owns this reading. A permission or storage error must still surface.
  });
try {
  if (!guard || !eligible()) {
    console.log(JSON.stringify({skipped:true,retry:!guard}));
  } else {
    const result = await quota.sharedCycle(file, Number(interval), probe, eligible, pauseRevision, requestedAt, {inventory, pauseState});
    console.log(JSON.stringify(result));
  }
} finally {
  guard?.release();
}
