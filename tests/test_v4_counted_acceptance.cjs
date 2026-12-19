// Residual risk 5 of batch 9 (r4 A series). A V4 run counts a criterion as passed only by a ruling the watcher has
// applied (acceptance-audit effectiveItems), so an executor's own PASS stays open until the supervisor adopts it. The
// dashboard and the supervisor's brief already counted that way; three other readers still took the executor's PASS from
// the raw snapshot: the approval wait that keeps the idle and hourly reviews quiet (checked-wait silencesIdle, called by
// both clocks), the unblock check on a wait for Jay (review-followup validateUnblock) and knowledge recovery. A wait on
// Jay that named only the other open criteria then silenced the reviews while an unadopted criterion still needed work,
// the line standing still that Jay ruled out on 2026-11-13 (「等我回覆期間，跟這沒關係的工作應該要求執行主線繼續做，而不是整
// 個停下來等我」). All of them now read acceptance-audit counted. An older run keeps v1.33.0's raw snapshot.
'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process');
const ROOT=path.resolve(__dirname,'..');
const scriptsOf=platform=>path.join(ROOT,platform==='codex'?'codex/.agents':'claude-code/.claude','skills/long-task-supervisor/scripts');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,ms=8000){const end=Date.now()+ms;while(Date.now()<end){if(check())return;await sleep(40);}throw Error('Timed out: '+check);}
const V4={workflowVersion:11,workflowRevision:4};
function withEnv(values,fn){
  const old=Object.fromEntries(Object.keys(values).map(key=>[key,process.env[key]]));Object.assign(process.env,values);
  try{return fn();}finally{for(const [key,value] of Object.entries(old))if(value===undefined)delete process.env[key];else process.env[key]=value;}
}
// The executor marks A1 PASS itself; A2 still fails and waits on Jay at the office PC (pending item c14-onsite).
const acceptance={revision:'r1',items:[{id:'A1',status:'PASS',evidence:['wp/D1.md']},{id:'A2',status:'FAIL',evidence:['wp/C14.md']}]};
const ledger={schema:1,items:[{key:'c14-onsite',status:'open',kind:'user_action',ask:'到辦公室電腦按確認',recommend:'今天下午',why:'只有本人能按',options:[]}]};
const onJay={kind:'user_approval',conditions:[],dependsOn:[{id:'A2',pendingKey:'c14-onsite',reason:'needs the office PC'}]};
// The supervisor's ruling on a submission that accepted A1, written as the watcher applies it.
const adopt=(scripts,run)=>require(path.join(scripts,'acceptance-audit.cjs')).adjudicate(run,{id:'s1',kind:'submission',revision:'r1'},{packageRulings:[{id:'WP-D1',accepted:['A1']}]});

function codexRun(t,extra){
  const scripts=scriptsOf('codex');
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v4-counted-'))),home=path.join(root,'codex-home'),run=path.join(root,'run'),source=path.join(root,'source.txt');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(run);fs.mkdirSync(home);fs.writeFileSync(source,'Keep the work moving\n');
  save(path.join(run,'contract.json'),{goal:'Finish',authorization:'Isolated QA',criteria:[{id:'A1',requirement:'First',source:'source.txt:1',verify:'Replay'},{id:'A2',requirement:'Second',source:'source.txt:1',verify:'Replay'}],sources:[{path:source,sha256:sha(source)}]});
  const binding={platform:'codex',projectRoot:root,allowedRoots:[root,run],supervisorId:'supervisor-qa',executorId:'executor-qa',callerTurnId:'supervisor-turn',
    contractSha256:sha(path.join(run,'contract.json')),createdAt:new Date(Date.now()-180*60000).toISOString(),dispatchAudit:{enabled:true,snapshot:'dispatch.json'},...extra};
  save(path.join(run,'binding.json'),binding);
  save(path.join(run,'dispatch.json'),{schemaVersion:1,executorId:'executor-qa',planningRevision:'p1',activity:'waiting',capacity:{verified:4,evidence:['spawn_agent tool']},
    packages:{ready:[],inFlight:[],returned:[],blocked:[{id:'C14',kind:'user',exclusiveResources:[],evidence:['wp/C14.md'],acceptanceIds:['A2']}],completed:[],recurringRework:[]},acceptance});
  save(path.join(run,'pending-decisions.json'),ledger);
  const freshClock=()=>{for(const key of Object.keys(require.cache))if(key.endsWith('supervisor-clock.cjs'))delete require.cache[key];return require(path.join(scripts,'supervisor-clock.cjs'));};
  const quiet={lastRealEventAt:Date.now()-120*60000,lastExecutorActivityAt:Date.now()-120*60000,lastLoginCheckAt:Date.now(),lastAutomationCheckAt:Date.now(),lastHealthAt:Date.now()};
  return {scripts,run,binding,check:()=>withEnv({CODEX_HOME:home},()=>freshClock().check(run,binding,{...quiet,checkedWait:{...onJay}}))};
}

test('codex clock: while Jay is asked, a V4 criterion the executor marked PASS without a ruling still raises the idle and hourly reviews; an older run stays quiet as in v1.33.0',t=>{
  const fresh=codexRun(t,V4),event=fresh.check(),reasons=event?.reasons||[];
  assert.ok(reasons.includes('idle_with_work')&&reasons.includes('no_event_hour'),'A1 is not tied to Jay and nobody adopted it: '+reasons);
  assert.deepEqual(event.idleWithWork.openCriteria,['A1','A2']);
  // Once the supervisor's ruling on A1 is applied, only A2 is open and it waits on Jay: the same wait is quiet again.
  adopt(fresh.scripts,fresh.run);
  const adopted=fresh.check()?.reasons||[];
  assert.ok(!adopted.includes('idle_with_work')&&!adopted.includes('no_event_hour'),'after the ruling: '+adopted);
  const older=codexRun(t,{}).check()?.reasons||[];
  assert.ok(!older.includes('idle_with_work')&&!older.includes('no_event_hour'),'an older run reads the snapshot as v1.33.0 did: '+older);
});

test('codex unblock check: a V4 wait on Jay must name the criterion the executor marked PASS without a ruling; an older run keeps v1.33.0',t=>{
  const {validateUnblock}=require(path.join(scriptsOf('codex'),'review-followup.cjs'));
  const event={id:'e1',kind:'progress_review',reasons:['all_blocked']},decision={eventId:'e1',disposition:'observe',wait:onJay};
  const prepare=extra=>{const f=codexRun(t,extra);save(path.join(f.run,'daemon-state.json'),{phase:'awaiting_decision'});return f;};
  const fresh=prepare(V4);
  assert.throws(()=>validateUnblock(fresh.run,fresh.binding,event,decision),/每條受阻驗收對應的待決 key/,'A1 is still open and does not wait on Jay');
  adopt(fresh.scripts,fresh.run);
  assert.doesNotThrow(()=>validateUnblock(fresh.run,fresh.binding,event,decision),'after the ruling only A2 is open');
  const older=prepare({});
  assert.doesNotThrow(()=>validateUnblock(older.run,older.binding,event,decision));
});

for(const platform of ['codex','claude-code'])test(platform+' knowledge recovery: a V4 criterion whose adoption was withdrawn is not ready although the executor marks it PASS again; an older run keeps v1.33.0',t=>{
  const scripts=scriptsOf(platform),tool=require(path.join(scripts,'knowledge-recovery.cjs'));
  const at=minute=>new Date(Date.UTC(2026,11,4,3,minute)).toISOString();
  const prepare=extra=>{
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v4-counted-recovery-'))),run=path.join(root,'run'),source=path.join(root,'source.txt');
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    fs.mkdirSync(run);fs.writeFileSync(source,'Recover\n');
    save(path.join(run,'contract.json'),{goal:'Finish',authorization:'Isolated QA',criteria:[{id:'A1',requirement:'First',source:'source.txt:1',verify:'Replay'}],sources:[{path:source,sha256:sha(source)}]});
    save(path.join(run,'binding.json'),{projectRoot:root,allowedRoots:[root,run],platform,executorId:'executor',supervisorId:'supervisor',contractSha256:sha(path.join(run,'contract.json')),...extra});
    save(path.join(run,'dispatch.json'),{acceptance:{revision:'r2',items:[{id:'A1',status:'PASS'}]}});
    // Two formal failures, then a supervisor's submission ruling that accepted A1.
    fs.writeFileSync(path.join(run,'acceptance-history.jsonl'),[1,2].map(minute=>JSON.stringify({kind:'verdict',criterionId:'A1',outcome:'FAIL',source:'supervisor',eventId:'v'+minute,at:at(minute)})+'\n').join(''));
    const event={id:'p5',kind:'submission',at:at(5),revision:'r1'},decision={eventId:'p5',disposition:'reply',packageRulings:[{id:'WP-D1',accepted:['A1']}]};
    save(path.join(run,'daemon-state.json'),{phase:'watching',resolved:{p5:{event,decision,decisionSha256:'checked',resolvedAt:at(5)}}});
    require(path.join(scripts,'acceptance-audit.cjs')).adjudicate(run,event,decision);
    return run;
  };
  const fresh=prepare(V4);
  assert.equal(tool.status(fresh)[0].status,'ready','the applied ruling makes it ready for recovery');
  // A later run of the executor failed A1 and the adoption was withdrawn; the executor's PASS since then has no ruling.
  const withdraw=run=>fs.appendFileSync(path.join(run,'acceptance-history.jsonl'),JSON.stringify({kind:'withdrawal',criterionId:'A1',revision:'r2',lane:'main',eventId:'p5'})+'\n');
  withdraw(fresh);
  assert.equal(tool.status(fresh)[0].status,'tracked','a withdrawn adoption is not a formal pass');
  const older=prepare({});withdraw(older);
  assert.equal(tool.status(older)[0].status,'ready','an older run reads its snapshot as v1.33.0 did');
});

// The Claude watcher's own clock (claude-watch.cjs), with the real process and a fake sleep log.
function claudeRun(t,v4){
  const scripts=scriptsOf('claude-code');
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v4-counted-claude-')));
  const bin=path.join(root,'bin');fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin,'sysctl'),'#!/bin/sh\necho "{ sec = 1000000, usec = 0 } x"\necho "{ sec = 1000000, usec = 0 } x"\n',{mode:0o755});
  const project=path.join(root,'config','projects','qa');fs.mkdirSync(project,{recursive:true});
  const source=path.join(root,'source.md');fs.writeFileSync(source,'Counted criterion\n');
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID(),marker='LONG_TASK_BIND:'+crypto.randomUUID();
  const line=(file,value)=>fs.appendFileSync(file,JSON.stringify(value)+'\n');
  const supervisorLog=path.join(project,supervisorId+'.jsonl');
  line(supervisorLog,{type:'user',sessionId:supervisorId,cwd:root,entrypoint:'claude-desktop'});
  line(path.join(project,executorId+'.jsonl'),{type:'user',sessionId:executorId,cwd:root,entrypoint:'claude-desktop',message:{content:[{type:'text',text:marker}]}});
  const run=path.join(root,'run'),input=path.join(root,'input.json');
  save(input,{dispatchAudit:false,loginSites:[],deploy:null,projectRoot:root,allowedRoots:[root],supervisorId,
    supervisorDesktopId:'local_'+crypto.randomUUID(),executorId,executorDesktopId:'local_'+crypto.randomUUID(),
    executorMarker:marker,executorPrompt:marker+' test',contract:{goal:'Finish on AI time',authorization:'Isolated QA',
      criteria:[{id:'A1',requirement:'First',source:'source.md:1',verify:'Replay'},{id:'A2',requirement:'Second',source:'source.md:1',verify:'Replay'}],
      sources:[{path:source,sha256:sha(source)}]}});
  const env={...process.env,PATH:bin+path.delimiter+process.env.PATH,CLAUDE_CONFIG_DIR:path.join(root,'config'),CLAUDE_SESSION_ID:supervisorId,CLAUDE_WATCH_SETTLE_MS:'100',
    LONG_TASK_HOME:path.join(root,'isolated'),LONG_TASK_NOTIFY_DISABLE:'1'};
  execFileSync(process.execPath,[path.join(scripts,'supervise.cjs'),'init',run,input],{env});
  // The fixture's binding gains the V4 schema; init itself is not what this test is about.
  if(v4)save(path.join(run,'binding.json'),{...read(path.join(run,'binding.json')),...V4});
  save(path.join(run,'dispatch.json'),{packages:{ready:[],inFlight:[],blocked:[{id:'C14',kind:'user',acceptanceIds:['A2']}]},acceptance});
  save(path.join(run,'pending-decisions.json'),ledger);
  const statePath=path.join(run,'daemon-state.json'),state=read(statePath);
  state.lastRealEventAt=Date.now()-61*60000;state.lastProgressReviewAt=Date.now()-60000;
  // As checked-wait remember() records it after the supervisor's ruling.
  state.checkedWait={...onJay,eventId:'e0',executorMarker:state.lastExecutorActivityMarker,executorAt:state.lastExecutorActivityAt,supervisorOffset:fs.statSync(supervisorLog).size};
  save(statePath,state);
  const child=spawn(process.execPath,[path.join(scripts,'claude-watch.cjs'),run],{env,stdio:['ignore','pipe','pipe']});
  let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>output+=chunk);
  t.after(async()=>{if(child.exitCode===null&&!child.signalCode){const exited=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGTERM');await exited;}fs.rmSync(root,{recursive:true,force:true});});
  const reviews=()=>{const s=read(statePath);return [s.pending,...(s.deferredReviews||[])].filter(Boolean).flatMap(item=>item.reasons||[]);};
  return {run,statePath,reviews,alive:()=>child.exitCode===null&&!child.signalCode,output:()=>output};
}

test('claude watcher: while Jay is asked, a V4 criterion the executor marked PASS without a ruling still raises the hourly review; an older run stays quiet as in v1.33.0',async t=>{
  const fresh=claudeRun(t,true);
  await until(()=>fresh.reviews().includes('no_event_hour')).catch(error=>{throw Error(error.message+'\n'+fresh.output());});
  assert.ok(read(fresh.statePath).checkedWait,'the review comes while the wait on Jay still stands');
  const older=claudeRun(t,false);
  // The clock has run once it records the set of blocked packages (state.allBlocked).
  await until(()=>read(older.statePath).allBlocked).catch(error=>{throw Error(error.message+'\n'+older.output());});
  await sleep(300);
  assert.deepEqual(older.reviews(),[],'an older run reads the snapshot as v1.33.0 did');
  assert.ok(older.alive()&&read(older.statePath).checkedWait,'the watcher is still running and the wait still stands: '+older.output());
});

