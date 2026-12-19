// #048 shared accounts (V4 第 16 組): a shared-account ledger that cannot be locked, read or written must not stop the
// round. Every watcher on this computer shares one ledger (~/.config/long-task-supervisor/claude-account-stops.json)
// and its lock. Before this fix a ledger that would not take a write ended the round after its first account and a
// damaged one ended it before any: shared accounts over Jay's stop line went on serving other people, a manual pause
// below the line was never lifted, and the supervisor heard only a generic 「OpenCodex 額度指令未完成」 after 30
// minutes on Codex and nothing on Claude Code. Fake accounts, a fake ocx and a fake OpenCodex package only.
// The fourth review then wrote rows no version writes: one null row threw on every read, and a last round dated three
// days ahead made every later round count as done. Such a row or time is a damaged file too, named in the sentence.
'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
const DAY=86400000;
const ROOTS={codex:'codex/.agents/skills/long-task-supervisor/scripts','claude-code':'claude-code/.claude/skills/long-task-supervisor/scripts'};
const PLATFORMS=Object.keys(ROOTS);
const api=(platform,name)=>require(path.resolve(__dirname,'..',ROOTS[platform],name));
const q=used=>({weeklyPercent:used,weeklyResetAt:Date.now()+6*DAY});
const ENV=['LONG_TASK_CLAUDE_QUOTA_FILE','OPENCODEX_OCX_BIN','LONG_TASK_ACCOUNT_STOPS_FILE','LONG_TASK_TEMP_ROOT','OPENCODEX_HOME','CODEX_HOME',
  'FAKE_OCX_STATE','FAKE_OCX_LOG','FAKE_LOCK_DIR','FAKE_LOCK_FAIL'];
// One temporary folder per test; the environment is put back afterwards.
function isolate(t){
  const saved=Object.fromEntries(ENV.map(key=>[key,process.env[key]]));
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'v4-shared-ledger-'));
  t.after(()=>{
    for(const [key,value] of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;
    fs.rmSync(root,{recursive:true,force:true});
  });
  return root;
}
const rejected=promise=>promise.then(value=>{throw new Error('the round should reject: '+JSON.stringify(value).slice(0,200));},error=>error);
const says=(text,parts)=>{for(const part of parts)assert.ok(String(text).includes(part),'missing '+JSON.stringify(part)+' in: '+text);};
// The shape OpenCodex's createOAuthFileLock rejects with when the lock file cannot be created.
const lockError=()=>Object.assign(new Error('Could not create OAuth file lock',{cause:Object.assign(new Error('EACCES: permission denied'),{code:'EACCES'})}),
  {code:'OAUTH_FILE_LOCK_UNAVAILABLE'});

// sharedCycle with the watcher's hooks over a fake OpenCodex: accounts in a JSON file, a fake ocx that pauses and
// resumes them there.
function world(root,accounts){
  const dir=fs.mkdtempSync(path.join(root,'world-'));
  const file=path.join(dir,'accounts.json'),reading=path.join(dir,'reading.json'),log=path.join(dir,'ocx.log'),ocx=path.join(dir,'ocx');
  const save=rows=>fs.writeFileSync(file,JSON.stringify(rows));
  save(accounts.map(account=>({revision:0,...account})));
  fs.writeFileSync(reading,JSON.stringify({accounts:[]}));
  fs.writeFileSync(ocx,'#!'+process.execPath+'\n'+
    "const fs=require('node:fs');const [kind,verb,provider,id]=process.argv.slice(2);const file="+JSON.stringify(file)+";\n"+
    "fs.appendFileSync("+JSON.stringify(log)+",verb+':'+id+'\\n');\n"+
    "const rows=JSON.parse(fs.readFileSync(file,'utf8')),row=rows.find(r=>r.id===id&&r.provider===provider);\n"+
    "if(kind!=='account'||!row||!['pause','resume'].includes(verb))process.exit(7);\n"+
    "row.paused=verb==='pause';row.revision++;fs.writeFileSync(file,JSON.stringify(rows));\n",{mode:0o755});
  process.env.LONG_TASK_CLAUDE_QUOTA_FILE=reading;process.env.OPENCODEX_OCX_BIN=ocx;
  const rows=()=>JSON.parse(fs.readFileSync(file,'utf8'));
  const find=account=>rows().find(row=>row.id===account.id&&row.provider===account.provider);
  let probed=[];
  return {ledger:path.join(dir,'stops.json'),
    paused:id=>rows().find(row=>row.id===id).paused,
    set:(id,change)=>save(rows().map(row=>row.id===id?{...row,...change}:row)),
    probed:()=>[...probed].sort(),
    ocx:()=>fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n').filter(Boolean):[],
    clear(){probed=[];fs.rmSync(log,{force:true});},
    cycle(policy,options={}){
      const pauseState=account=>{const row=find(account);
        return row&&{shared:policy.shared(row),paused:row.paused===true,revision:row.revision,threshold:policy.setLine({autoSwitchThresholdOverride:row.threshold})};};
      const inventory=()=>{const all=rows(),pick=provider=>({accounts:all.filter(row=>row.provider===provider)
        .map(row=>({id:row.id,provider,label:row.label,paused:row.paused,autoSwitchThresholdOverride:row.threshold}))});
        return {anthropic:pick('anthropic'),openai:pick('openai')};};
      const probe=async account=>{probed.push(account.id);return {quota:find(account).quota};};
      return policy.sharedCycle(this.ledger,options.interval??0,probe,()=>true,account=>pauseState(account)?.revision,options.requestedAt??Infinity,
        {inventory,pauseState,inRotation:async account=>find(account)?.paused===false,lockError:options.lockError});
    }};
}

for(const platform of PLATFORMS)test(platform+': a ledger that will not take a write still checks every shared account in every round',async t=>{
  // The reviewer's D1/D2: with the ledger unwritable the round stopped after its first account, so the accounts at
  // 95% and 99% kept serving other people past Jay's 70% line round after round.
  const policy=api(platform,'shared-account-quota.cjs'),w=world(isolate(t),[
    {id:'below',provider:'anthropic',label:'共用 below',paused:true,threshold:70,quota:q(50)},
    {id:'over',provider:'anthropic',label:'共用 over',paused:false,threshold:70,quota:q(95)},
    {id:'own',provider:'anthropic',label:'Jay 自己',paused:true,threshold:70,quota:q(10)},
    {id:'top',provider:'openai',label:'共用 top',paused:false,threshold:70,quota:q(99)}]);
  const rename=fs.renameSync;
  fs.renameSync=(from,to)=>{if(to===w.ledger)throw Object.assign(new Error('EACCES: permission denied, rename'),{code:'EACCES'});return rename(from,to);};
  t.after(()=>{fs.renameSync=rename;});
  for(const round of [1,2]){
    w.clear();
    const error=await rejected(w.cycle(policy));
    assert.deepEqual(w.probed(),['below','over','top'],'round '+round+' checks every shared account and never Jay\'s own');
    assert.ok(error.cycle,'the finished round travels with the error, so the watcher still records it');
    assert.equal(error.cycle.retry,false,'a ledger problem alone does not start the 2-minute re-read of every account');
    assert.equal(error.cycle.actions.find(action=>action.type==='ledger')?.error,error.message);
    says(error.message,[w.ledger,'寫不進去','EACCES','查完 3 個共用帳號','請檢查']);
    if(round===1){
      assert.deepEqual(w.ocx(),['resume:below','pause:over','pause:top']);
      assert.ok(error.cycle.actions.some(action=>action.type==='resume'&&action.id==='below'&&!action.error),'the resume below the line was read back');
    }else assert.deepEqual(w.ocx(),[],'round 2 finds every account where its reading puts it');
  }
  assert.deepEqual(['below','over','top','own'].map(id=>w.paused(id)),[false,true,true,true]);
  assert.equal(fs.existsSync(w.ledger),false);
});

for(const platform of PLATFORMS)test(platform+': a damaged ledger is kept as it is while the round still pauses the account over its line',async t=>{
  // The reviewer's E1: a ledger that is not a JSON object with accounts ended the round before any account was read,
  // so the account over its line stayed in use.
  const policy=api(platform,'shared-account-quota.cjs');
  const w=world(isolate(t),[{id:'over',provider:'anthropic',label:'共用 over',paused:false,threshold:70,quota:q(96)}]);
  for(const bytes of ['','{"accounts":[]}','null','{"accounts":{"over":']){
    w.set('over',{paused:false});w.clear();fs.writeFileSync(w.ledger,bytes);
    const error=await rejected(w.cycle(policy));
    assert.deepEqual(w.probed(),['over']);
    assert.equal(w.paused('over'),true,'paused over its line with the ledger '+JSON.stringify(bytes));
    assert.equal(fs.readFileSync(w.ledger,'utf8'),bytes,'the damaged file stays for someone to look at');
    says(error.message,[w.ledger,'格式損壞','原檔保留','查完 1 個共用帳號','請移走或修好這個檔']);
    assert.equal(error.cycle.ledger.accounts.over?.state,'paused','the round itself still knows what it did');
  }
  // The sentence promises that a removed file is rebuilt: the next round writes a fresh ledger holding the pause.
  fs.rmSync(w.ledger);
  const cycle=await w.cycle(policy);
  assert.ok(!cycle.actions.some(action=>action.type==='ledger'));
  assert.equal(JSON.parse(fs.readFileSync(w.ledger,'utf8')).accounts.over.state,'paused');
});

for(const platform of PLATFORMS)test(platform+': a ledger that cannot be read is left alone and every shared account is still checked',async t=>{
  const policy=api(platform,'shared-account-quota.cjs'),w=world(isolate(t),[
    {id:'below',provider:'anthropic',label:'共用 below',paused:true,threshold:70,quota:q(30)},
    {id:'over',provider:'openai',label:'共用 over',paused:false,threshold:70,quota:q(80)}]);
  fs.mkdirSync(w.ledger); // a folder where the file should be: reading it fails the same way on every round
  const error=await rejected(w.cycle(policy));
  assert.deepEqual(w.probed(),['below','over']);
  assert.deepEqual([w.paused('below'),w.paused('over')],[false,true],'below its line it resumed, over it paused');
  assert.deepEqual(fs.readdirSync(w.ledger),[],'nothing was written in its place');
  says(error.message,[w.ledger,'讀不到','EISDIR','原檔沒有動','查完 2 個共用帳號']);
});

for(const platform of PLATFORMS)test(platform+': without the shared lock the round still runs and writes nothing to the shared ledger',async t=>{
  // The bridge rethrew a lock it could not create (permission, storage), so no account was checked at all. Another
  // watcher may hold the lock, so a round without it must not write the shared file.
  const policy=api(platform,'shared-account-quota.cjs');
  const w=world(isolate(t),[{id:'over',provider:'anthropic',label:'共用 over',paused:false,threshold:70,quota:q(90)}]);
  const before=JSON.stringify({accounts:{over:{state:'managed',provider:'anthropic',label:'共用 over',line:70,weeklyUsed:40,readAt:1}},lastCycleAt:1,lastCycleRetry:false});
  fs.writeFileSync(w.ledger,before);
  const error=await rejected(w.cycle(policy,{lockError:lockError()}));
  assert.equal(w.paused('over'),true);
  assert.equal(fs.readFileSync(w.ledger,'utf8'),before);
  says(error.message,[w.ledger+'.lock','互斥鎖','EACCES','不寫紀錄','查完 1 個共用帳號']);
});

for(const platform of PLATFORMS)test(platform+': a row no version writes is named in one sentence, the file is kept, and every shared account is still checked',async t=>{
  // R4MQ-2: one null row (an account gone from OpenCodex, the ledger edited by hand) threw a TypeError on every read. On
  // Codex the watcher ended with an error and the next one died the same way 30 minutes later. On Claude Code the
  // dashboard showed the raw error and lost the list of paused accounts.
  const policy=api(platform,'shared-account-quota.cjs'),now=Date.now(),w=world(isolate(t),[
    {id:'below',provider:'anthropic',label:'共用 below',paused:true,threshold:70,quota:q(30)},
    {id:'over',provider:'anthropic',label:'共用 over',paused:false,threshold:70,quota:q(95)},
    {id:'keep',provider:'anthropic',label:'共用 keep',paused:true,threshold:70,quota:q(91)},
    {id:'own',provider:'anthropic',label:'Jay 自己',paused:false,threshold:70,quota:q(99)}]);
  const keep={state:'paused',provider:'anthropic',label:'共用 keep',line:70,weeklyUsed:91,readAt:now-3600000,pausedAt:now-3600000,resetAt:now+5*DAY};
  const bytes=JSON.stringify({accounts:{ghost:null,
    over:{state:'managed',provider:'anthropic',label:'共用 over',line:70,weeklyUsed:40,readAt:now+3*DAY},
    odd:{state:'Paused',provider:'anthropic'},keep},lastCycleAt:now-3600000,lastCycleRetry:false});
  fs.writeFileSync(w.ledger,bytes);
  const error=await rejected(w.cycle(policy));
  assert.deepEqual(w.probed(),['below','keep','over'],'every shared account is read and Jay\'s own is not');
  assert.deepEqual(w.ocx(),['resume:below','pause:over']);
  assert.deepEqual(['below','over','keep','own'].map(id=>w.paused(id)),[false,true,true,false]);
  assert.equal(fs.readFileSync(w.ledger,'utf8'),bytes,'the file stays as it was for someone to look at');
  says(error.message,['共用帳號暫停紀錄 '+w.ledger+' 格式損壞（ghost 這一列是 null，要是物件，另有 2 處也不對）','原檔保留，沒有覆寫',
    '查完 3 個共用帳號','請移走或修好這個檔']);
  // The sound row still counts: the paused list and the stopped accounts come from what the round kept.
  const {ledger}=error.cycle;
  assert.ok(!('ghost' in ledger.accounts)&&!('odd' in ledger.accounts));
  assert.deepEqual(policy.pausedAccounts(ledger).map(entry=>entry.label).sort(),['共用 keep','共用 over']);
  assert.deepEqual([...policy.stoppedIds(ledger)].sort(),['anthropic:keep','anthropic:over']);
  // Doing what the sentence says: with the rows fixed by hand the next round writes the shared ledger again.
  fs.writeFileSync(w.ledger,JSON.stringify({accounts:{keep},lastCycleAt:now-3600000,lastCycleRetry:false}));
  w.clear();
  const cycle=await w.cycle(policy);
  assert.ok(!cycle.actions.some(action=>action.type==='ledger'));
  const written=JSON.parse(fs.readFileSync(w.ledger,'utf8'));
  assert.ok(written.lastCycleAt>now&&written.accounts.over.state==='paused');
});

for(const platform of PLATFORMS)test(platform+': a last round recorded later than now never makes the next rounds skip',async t=>{
  // R4MQ-3: the ledger said the last round ran three days from now (a hand edit, or a clock that ran ahead and was set
  // back). Every round counted as already done, so the account over Jay's line kept serving and nobody heard of it.
  const policy=api(platform,'shared-account-quota.cjs'),w=world(isolate(t),[
    {id:'below',provider:'anthropic',label:'共用 below',paused:true,threshold:70,quota:q(30)},
    {id:'over',provider:'anthropic',label:'共用 over',paused:false,threshold:70,quota:q(95)}]);
  const bytes=JSON.stringify({accounts:{},lastCycleAt:Date.now()+3*DAY,lastCycleRetry:false});
  fs.writeFileSync(w.ledger,bytes);
  // The bridge passes the time it asked for the round, and Claude Code also passes the 30-minute spacing.
  const ask=()=>w.cycle(policy,{interval:policy.READ_EVERY_MS,requestedAt:Date.now()});
  for(const round of [1,2]){
    w.clear();
    const error=await rejected(ask());
    assert.deepEqual(w.probed(),['below','over'],'round '+round+' reads every shared account');
    assert.deepEqual(w.ocx(),round===1?['resume:below','pause:over']:[]);
    says(error.message,[w.ledger+' 格式損壞（上次複查時間 lastCycleAt 是','晚於現在','查完 2 個共用帳號','請移走或修好這個檔']);
    assert.equal(fs.readFileSync(w.ledger,'utf8'),bytes);
  }
  // Once that time is behind (the clock passed it, or the file was fixed) rounds are spaced 30 minutes apart again.
  fs.writeFileSync(w.ledger,JSON.stringify({accounts:{},lastCycleAt:Date.now()-policy.READ_EVERY_MS-1000,lastCycleRetry:false}));
  const cycle=await ask();
  assert.ok(!cycle.skipped&&!cycle.actions.some(action=>action.type==='ledger'));
  assert.deepEqual(await ask(),{skipped:true,retry:false},'the round just written spaces the next one');
});

for(const platform of PLATFORMS)test(platform+': every row an earlier version writes still counts as sound, so the shared ledger keeps being written',async t=>{
  // Every watcher on this computer shares the ledger, including ones still on v1.33.0 or older. Taking their rows for
  // damage would stop every write on the machine and report a damaged file in every round.
  const policy=api(platform,'shared-account-quota.cjs'),now=Date.now();
  const w=world(isolate(t),[{id:'x',provider:'anthropic',label:'共用 x',paused:true,threshold:50,quota:q(60)}]);
  const stored={accounts:{
    x:{state:'paused',label:'共用 x',line:50,weeklyUsed:60,pausedAt:now-DAY,resetAt:now+DAY}, // written before provider was kept
    y:{state:'released',label:'共用 y',until:now+3*DAY,at:now-DAY}, // released until its reset
    'openai:z':{state:'managed',provider:'openai',label:'共用 z',line:70,weeklyUsed:null,readAt:now-60000,resetAt:now+DAY,
      failure:'usage_unavailable',previous:{weeklyUsed:20}}, // a cached reading without its time
    w:{state:'paused',provider:'anthropic',label:'共用 w',line:70,weeklyUsed:80,pausedAt:now-1,resetAt:now+DAY,revision:3,
      failure:'credential_expired',previous:{weeklyUsed:75,at:now-2*DAY}}},
  lastCycleAt:now-DAY,lastCycleRetry:true,thresholds:{x:50}};
  fs.writeFileSync(w.ledger,JSON.stringify(stored));
  const read=policy.readStops(w.ledger);
  assert.equal(read.problem,undefined);
  assert.deepEqual(read.ledger,stored);
  const cycle=await w.cycle(policy);
  assert.ok(!cycle.actions.some(action=>action.type==='ledger'));
  const written=JSON.parse(fs.readFileSync(w.ledger,'utf8'));
  assert.ok(written.lastCycleAt>now,'the round wrote the shared ledger');
  assert.deepEqual(Object.keys(written.accounts).sort(),['openai:z','w','x','y']);
});

test('claude-code: the supervisor dashboard shows an unfinished round, a failed pause and a ledger problem in the quota block',()=>{
  // The dashboard is all a Claude Code supervisor has here: it listed the paused accounts and nothing else.
  const dashboard=api('claude-code','dashboard.cjs');
  const base={binding:{executorId:'exec',supervisorId:'sup'},snapshot:null,paced:{packages:[]},alive:true,hold:true,paused:false};
  const lines=sharedQuota=>dashboard.render({...base,state:{phase:'watching',sharedQuota}}).split('\n').filter(line=>line.includes('共用帳號額度複查'));
  const at=Date.parse('2026-12-17T10:30:00Z'),ledger='共用帳號暫停紀錄 /x/claude-account-stops.json 寫不進去（EACCES），這一輪的紀錄沒有存完整';
  assert.deepEqual(lines({at,error:'共用帳號複查沒有跑完：找不到 bun'}),['- 12/17 18:30 共用帳號額度複查：共用帳號複查沒有跑完：找不到 bun。背景監看會再試']);
  assert.deepEqual(lines({at,stops:[],actions:[
    {type:'pause',id:'s6',provider:'anthropic',label:'共用F',error:'OpenCodex 暫停未生效'},
    {type:'recheck',id:'s7',provider:'anthropic',label:'共用G',error:'未取得有效週額度，要求維持暫停'},
    {type:'ledger',label:'共用帳號暫停紀錄',error:ledger}]}),['- 12/17 18:30 共用帳號額度複查：共用F 暫停失敗：OpenCodex 暫停未生效。'+ledger]);
  assert.deepEqual(lines({at,stops:[],actions:[{type:'resume',id:'s1',provider:'anthropic',label:'共用A'}]}),[],'a clean round adds nothing');
  assert.deepEqual(lines(undefined),[]);
});

test('codex: the quota summary carries a ledger problem as written next to the failed pauses',()=>{
  const quota=api('codex','claude-quota.cjs'),ledger='共用帳號暫停紀錄 /x 格式損壞（缺少 accounts 物件），原檔保留，沒有覆寫';
  const summary=quota.describe({at:Date.now(),available:40,step:1,accounts:[],stops:[],stopActions:[
    {type:'pause',label:'共用F',error:'OpenCodex 暫停未生效'},{type:'recheck',label:'共用G',error:'未取得有效週額度'},
    {type:'ledger',label:'共用帳號暫停紀錄',error:ledger}]});
  says(summary,['；共用F 暫停失敗：OpenCodex 暫停未生效；'+ledger]);
  assert.ok(!summary.includes('未取得有效週額度'),'a recheck is not a failure');
});

// The real watcher path: runSharedCycle starts shared-quota-bridge.ts with the runtime packaged inside OpenCodex. The
// package here is fake (stub modules and a fake ocx); its runtime is Bun when TEST_BUN names one, otherwise this Node
// with the TypeScript types stripped.
const RUNTIME=process.env.TEST_BUN?[process.env.TEST_BUN]:
  spawnSync(process.execPath,['--experimental-strip-types','--no-warnings','-e','0']).status===0?[process.execPath,'--experimental-strip-types','--no-warnings']:null;
const NO_RUNTIME=RUNTIME?false:'needs Bun (TEST_BUN) or a Node that strips TypeScript types';
const quote=arg=>"'"+String(arg).replace(/'/g,"'\\''")+"'";
const STATE="const rows=()=>JSON.parse(readFileSync(process.env.FAKE_OCX_STATE as string,'utf8')).anthropic;\n"+
  "const quotaOf=(id:string)=>{const row=rows().find((r:any)=>r.id===id);return {weeklyPercent:row.weekly,weeklyResetAt:row.resetAt,updatedAt:Date.now()};};\n";
const STUBS={
  'src/oauth/store.ts':"import {readFileSync,openSync,closeSync,unlinkSync} from 'node:fs';\nimport {join,basename} from 'node:path';\n"+STATE+
    "export function getAccountSet(provider:string){return provider==='anthropic'?{accounts:rows()}:null;}\n"+
    "export function createOAuthFileLock(options:{path:string}){return {async acquire(){\n"+
    "  if(process.env.FAKE_LOCK_FAIL)throw Object.assign(new Error('Could not create OAuth file lock',{cause:Object.assign(new Error('EACCES: permission denied'),{code:'EACCES'})}),{code:'OAUTH_FILE_LOCK_UNAVAILABLE'});\n"+
    "  const lock=process.env.FAKE_LOCK_DIR?join(process.env.FAKE_LOCK_DIR,basename(options.path)):options.path;\n"+
    "  closeSync(openSync(lock,'wx'));\n"+
    "  return {ownerId:'test',release(){try{unlinkSync(lock);}catch{}}};\n"+
    "}};}\n",
  'src/providers/quota/anthropic-account-quota.ts':"import {readFileSync} from 'node:fs';\n"+STATE+
    "export async function fetchAnthropicAccountQuota(_provider:string,id:string){return {quota:quotaOf(id),isCurrent:()=>true};}\n",
  'src/providers/claude-cli-usage.ts':"import {readFileSync} from 'node:fs';\n"+STATE+
    "export async function probeAnthropicUsageQuota(token:string){return {quota:quotaOf(token)};}\n",
  'src/oauth/account-resume-health.ts':"export async function checkOAuthResumeHealth(provider:string,id:string,options:any){\n"+
    "  const read=await options.readUsage(provider,id);return read?.quota?{ok:true}:{ok:false,reason:'usage_unavailable'};}\n",
  'src/oauth/anthropic-routing.ts':"import {readFileSync} from 'node:fs';\n"+STATE+
    "export function getEligibleAnthropicAccounts(){return rows().filter((r:any)=>!r.paused).map((r:any)=>r.id);}\n",
  'src/config.ts':"export function loadConfig(){return {codexAccounts:[]};}\n",
  'src/codex/account-pause.ts':"export function isCodexAccountPaused(){return false;}\n",
  'src/codex/account-auto-switch.ts':"export function getCodexAccountAutoSwitchThresholdOverride(){return null;}\n",
};
const OCX="const fs=require('node:fs');\n"+
  "const [kind,verb,provider,id]=process.argv.slice(2),file=process.env.FAKE_OCX_STATE,state=JSON.parse(fs.readFileSync(file,'utf8'));\n"+
  "fs.appendFileSync(process.env.FAKE_OCX_LOG,process.argv.slice(2).join(' ')+'\\n');\n"+
  "if(kind==='agent'){console.log(JSON.stringify({v2:{plaintextAgentMessagesEnabled:true}}));process.exit(0);}\n"+
  "if(kind==='account'&&verb==='list'){const rows=provider==='anthropic'?state.anthropic:[];\n"+
  "  console.log(JSON.stringify({accounts:rows.map(r=>({id:r.id,provider,label:r.alias,plan:'max_20x',paused:r.paused,autoSwitchThresholdOverride:r.autoSwitchThresholdOverride,\n"+
  "    quota:{weeklyPercent:r.weekly,weeklyResetAt:r.resetAt,updatedAt:Date.now()}}))}));process.exit(0);}\n"+
  "const row=kind==='account'&&['pause','resume'].includes(verb)&&state.anthropic.find(r=>r.id===id);\n"+
  "if(!row)process.exit(7);\n"+
  "row.paused=verb==='pause';row.pauseRevision++;fs.writeFileSync(file,JSON.stringify(state));\n";
function fakeOpenCodex(root,{config=true}={}){
  const dir=fs.mkdtempSync(path.join(root,'opencodex-')),pkg=path.join(dir,'package');
  const put=(rel,body,mode=0o644)=>{const file=path.join(pkg,rel);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,body,{mode});};
  put('bin/ocx','#!'+process.execPath+'\n'+OCX,0o755);
  put('node_modules/bun/bin/bun.exe','#!/bin/sh\nexec '+RUNTIME.map(quote).join(' ')+' "$@"\n',0o755);
  for(const [rel,body] of Object.entries(STUBS))if(config||rel!=='src/config.ts')put(rel,body);
  const state=path.join(dir,'accounts.json'),run=path.join(dir,'run'),ledgerDir=path.join(dir,'ledger'),reset=Date.now()+6*DAY;
  fs.writeFileSync(state,JSON.stringify({anthropic:[
    {id:'below',alias:'共用 below',paused:true,pauseRevision:1,autoSwitchThresholdOverride:70,weekly:40,resetAt:reset},
    {id:'over',alias:'共用 over',paused:false,pauseRevision:0,autoSwitchThresholdOverride:70,weekly:95,resetAt:reset},
    {id:'own',alias:'Jay 自己',paused:false,pauseRevision:0,autoSwitchThresholdOverride:70,weekly:10,resetAt:reset}]}));
  for(const folder of [run,ledgerDir,'locks','unrelated','opencodex-home','codex-home'])fs.mkdirSync(path.resolve(dir,folder));
  fs.writeFileSync(path.join(run,'daemon-state.json'),JSON.stringify({phase:'watching'}));
  delete process.env.LONG_TASK_CLAUDE_QUOTA_FILE;delete process.env.FAKE_LOCK_FAIL;
  Object.assign(process.env,{OPENCODEX_OCX_BIN:path.join(pkg,'bin','ocx'),FAKE_OCX_STATE:state,FAKE_OCX_LOG:path.join(dir,'ocx.log'),
    FAKE_LOCK_DIR:path.join(dir,'locks'),LONG_TASK_ACCOUNT_STOPS_FILE:path.join(ledgerDir,'claude-account-stops.json'),
    // A run under the temp folder counts as a test and never starts the bridge; this run stands in for a real one.
    LONG_TASK_TEMP_ROOT:path.join(dir,'unrelated'),OPENCODEX_HOME:path.join(dir,'opencodex-home'),CODEX_HOME:path.join(dir,'codex-home')});
  return {run,ledgerDir,ledger:process.env.LONG_TASK_ACCOUNT_STOPS_FILE,
    paused:()=>Object.fromEntries(JSON.parse(fs.readFileSync(state,'utf8')).anthropic.map(row=>[row.id,row.paused]))};
}
const OLD_LEDGER=JSON.stringify({accounts:{over:{state:'managed',provider:'anthropic',label:'共用 over',line:70,weeklyUsed:40,readAt:1}},lastCycleAt:1,lastCycleRetry:false});

test('codex: through the real watcher path a round whose ledger will not take a write still finishes, and the quota summary says why',
  {skip:NO_RUNTIME||(process.getuid?.()===0&&'a read-only folder does not stop root')},async t=>{
  const quota=api('codex','claude-quota.cjs'),f=fakeOpenCodex(isolate(t)),state={},t0=Date.now();
  fs.writeFileSync(f.ledger,OLD_LEDGER);
  fs.chmodSync(f.ledgerDir,0o500); // the lock lives elsewhere (FAKE_LOCK_DIR): only the ledger write fails
  try{await quota.refresh(state,t0,f.run,{force:true});}finally{fs.chmodSync(f.ledgerDir,0o700);}
  const reading=state.claudeQuota;
  assert.equal(reading.readError,undefined,'the round finished: no read failure and no 30-minute alert');
  assert.ok(Number.isFinite(reading.available),'the quota reading counts');
  says(quota.describe(reading),['共用帳號暫停紀錄 '+f.ledger+' 寫不進去（EACCES）','查完 2 個共用帳號','共用 over 是共用帳號']);
  assert.ok(reading.nextReadAt-t0>quota.RETRY_MS,'the next reading keeps the regular schedule');
  assert.deepEqual(f.paused(),{below:false,over:true,own:false});
  assert.equal(fs.readFileSync(f.ledger,'utf8'),OLD_LEDGER);
});

test('codex: a bridge that cannot start tells the supervisor the actual cause after 30 minutes',{skip:NO_RUNTIME},async t=>{
  const quota=api('codex','claude-quota.cjs'),f=fakeOpenCodex(isolate(t),{config:false}),state={},t0=Date.now();
  await quota.refresh(state,t0,f.run,{force:true});
  const message=state.claudeQuota.readError?.message||'';
  assert.ok(message.startsWith('共用帳號複查沒有跑完：')&&message.includes('src/config.ts'),message);
  assert.equal(quota.unreadableAlert(state.claudeQuota,t0+31*60000)?.message,message,'not the generic 「OpenCodex 額度指令未完成」');
  assert.deepEqual(f.paused(),{below:true,over:false,own:false},'a round that never ran changed nothing');
});

for(const platform of PLATFORMS)test(platform+': through the real watcher path a lock that cannot be made or a damaged ledger still ends in a finished round',
  {skip:NO_RUNTIME},async t=>{
  const policy=api(platform,'shared-account-quota.cjs'),root=isolate(t);
  {
    const f=fakeOpenCodex(root);
    fs.writeFileSync(f.ledger,OLD_LEDGER);process.env.FAKE_LOCK_FAIL='1';
    const cycle=await policy.runSharedCycle(f.run);
    const told=policy.actionProblems(cycle.actions).join('\n');
    says(told,['共用帳號暫停紀錄的互斥鎖 '+f.ledger+'.lock 建不起來（EACCES）','查完 2 個共用帳號']);
    assert.equal(cycle.retry,false);
    assert.deepEqual(f.paused(),{below:false,over:true,own:false});
    assert.equal(fs.readFileSync(f.ledger,'utf8'),OLD_LEDGER);
    if(platform==='claude-code'){
      // The record claude-watch.cjs keeps after each round, shown on the supervisor dashboard.
      const sharedQuota={at:Date.now(),actions:cycle.actions,stops:policy.pausedAccounts(cycle.ledger)};
      const page=api(platform,'dashboard.cjs').render({binding:{executorId:'exec',supervisorId:'sup'},snapshot:null,paced:{packages:[]},alive:true,hold:true,paused:false,state:{phase:'watching',sharedQuota}});
      says(page,['共用帳號額度複查：共用帳號暫停紀錄的互斥鎖 '+f.ledger+'.lock 建不起來','共用 over 是共用帳號']);
    }
  }
  {
    const f=fakeOpenCodex(root),bytes='{"accounts":[]}';
    fs.writeFileSync(f.ledger,bytes);
    const cycle=await policy.runSharedCycle(f.run);
    says(policy.actionProblems(cycle.actions).join('\n'),['共用帳號暫停紀錄 '+f.ledger+' 格式損壞','原檔保留']);
    assert.deepEqual(f.paused(),{below:false,over:true,own:false});
    assert.equal(fs.readFileSync(f.ledger,'utf8'),bytes);
  }
});

test('claude-code: a bridge that cannot start reaches the supervisor dashboard with its cause',{skip:NO_RUNTIME},async t=>{
  const policy=api('claude-code','shared-account-quota.cjs'),f=fakeOpenCodex(isolate(t),{config:false});
  const error=await rejected(policy.runSharedCycle(f.run));
  assert.ok(error.message.startsWith('共用帳號複查沒有跑完：')&&error.message.includes('src/config.ts'),error.message);
  const page=api('claude-code','dashboard.cjs').render({binding:{executorId:'exec',supervisorId:'sup'},snapshot:null,paced:{packages:[]},alive:true,hold:true,paused:false,
    state:{phase:'watching',sharedQuota:{at:Date.now(),error:error.message}}}); // claude-watch.cjs keeps a failed round this way
  says(page,['共用帳號額度複查：'+error.message+'。背景監看會再試']);
});

// The two rows the fourth review wrote: a null row, and a last round three days ahead.
const BAD_ROWS=()=>[[{accounts:{ghost:null}},'ghost 這一列是 null'],
  [{accounts:{},lastCycleAt:Date.now()+3*DAY,lastCycleRetry:false},'上次複查時間 lastCycleAt 是']];

test('codex: through the real watcher path a null row or a last round later than now no longer stops the quota reading',{skip:NO_RUNTIME},async t=>{
  // native-watch.cjs reads the quota without a try, so the TypeError from one null row ended the watcher, and the watcher
  // that took over died the same way 30 minutes later. A last round three days ahead skipped every round in silence.
  const quota=api('codex','claude-quota.cjs'),root=isolate(t);
  for(const [stored,why] of BAD_ROWS()){
    const f=fakeOpenCodex(root),state={},t0=Date.now(),bytes=JSON.stringify(stored);
    fs.writeFileSync(f.ledger,bytes);
    await quota.refresh(state,t0,f.run,{force:true});
    const reading=state.claudeQuota;
    assert.equal(reading.readError,undefined);
    assert.ok(Number.isFinite(reading.available),'the quota reading counts');
    says(quota.describe(reading),['共用帳號暫停紀錄 '+f.ledger+' 格式損壞（'+why,'查完 2 個共用帳號','共用 over 是共用帳號']);
    assert.ok(reading.nextReadAt-t0>quota.RETRY_MS,'a damaged ledger alone keeps the regular schedule');
    assert.deepEqual(f.paused(),{below:false,over:true,own:false});
    assert.equal(fs.readFileSync(f.ledger,'utf8'),bytes);
  }
  // When the round cannot start the watcher lists the pauses from the file itself, and a null row there threw as well.
  const f=fakeOpenCodex(root,{config:false}),state={};
  fs.writeFileSync(f.ledger,JSON.stringify({accounts:{ghost:null}}));
  await quota.refresh(state,Date.now(),f.run,{force:true});
  assert.ok(state.claudeQuota.readError?.message.startsWith('共用帳號複查沒有跑完：'),state.claudeQuota.readError?.message);
});

for(const platform of PLATFORMS)test(platform+': through the real watcher path a null row or a last round later than now still ends in a finished round',
  {skip:NO_RUNTIME},async t=>{
  const policy=api(platform,'shared-account-quota.cjs'),root=isolate(t);
  for(const [stored,why] of BAD_ROWS()){
    const f=fakeOpenCodex(root),bytes=JSON.stringify(stored);
    fs.writeFileSync(f.ledger,bytes);
    // Claude Code asks with the 30-minute spacing and Codex without it.
    const cycle=await policy.runSharedCycle(f.run,platform==='claude-code'?policy.READ_EVERY_MS:0);
    assert.ok(!cycle.skipped,'the round ran');
    says(policy.actionProblems(cycle.actions).join('\n'),['共用帳號暫停紀錄 '+f.ledger+' 格式損壞（'+why,'查完 2 個共用帳號']);
    assert.deepEqual(f.paused(),{below:false,over:true,own:false});
    assert.equal(fs.readFileSync(f.ledger,'utf8'),bytes);
    if(platform==='claude-code'){
      // The record claude-watch.cjs keeps after each round, shown on the supervisor dashboard.
      const sharedQuota={at:Date.now(),actions:cycle.actions,stops:policy.pausedAccounts(cycle.ledger)};
      const page=api(platform,'dashboard.cjs').render({binding:{executorId:'exec',supervisorId:'sup'},snapshot:null,paced:{packages:[]},alive:true,hold:true,paused:false,state:{phase:'watching',sharedQuota}});
      says(page,['共用 over 是共用帳號','共用帳號額度複查：共用帳號暫停紀錄 '+f.ledger+' 格式損壞（'+why]);
    }
  }
});
