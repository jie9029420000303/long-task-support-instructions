// The supervisor's own clock and AI-speed baselines (Jay 2026-10-07). In the GDB engine-direct run the supervisor
// checked progress 0 times in 6.4 hours: every executor event declared a human-style wait, any new executor step
// cleared the wait's deadline, and the silence check never fired while subagents were busy. A 72-minute package
// against a 13-minute median went unasked. These tests hold the replacement, in tiers: code confirms the work moves
// and stays within its token-speed baseline; only a real problem (overdue, no baseline, stalled process, repeated
// failure, total silence) wakes the model, because each model check re-reads about 3M cached tokens.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process');
const scripts=process.env.CLAUDE_SUPERVISOR_SCRIPTS||path.resolve(__dirname,'../claude-code/.claude/skills/long-task-supervisor/scripts');
const {validateDecision}=require(path.join(scripts,'guard.cjs'));
const pace=require(path.join(scripts,'pace.cjs'));
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const line=(file,value)=>fs.appendFileSync(file,JSON.stringify(value)+'\n');
const minutesAgo=minutes=>new Date(Date.now()-minutes*60000).toISOString();
async function until(check,ms=6000){const end=Date.now()+ms;while(Date.now()<end){if(check())return;await new Promise(resolve=>setTimeout(resolve,40));}throw Error('Timed out waiting for the supervisor clock');}
function fixture({lastReviewMinutesAgo=1,quietMinutes=1}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'claude-supervisor-clock-'));
  const project=path.join(root,'config','projects','qa');fs.mkdirSync(project,{recursive:true});
  const source=path.join(root,'source.md');fs.writeFileSync(source,'Clock criterion\n');
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID(),marker='LONG_TASK_BIND:'+crypto.randomUUID();
  const executorLog=path.join(project,executorId+'.jsonl');
  line(path.join(project,supervisorId+'.jsonl'),{type:'user',sessionId:supervisorId,cwd:root,entrypoint:'claude-desktop'});
  line(executorLog,{type:'user',sessionId:executorId,cwd:root,entrypoint:'claude-desktop',message:{content:[{type:'text',text:marker}]}});
  const run=path.join(root,'run'),input=path.join(root,'input.json');
  save(input,{dispatchAudit:false,loginSites:[],deploy:null,projectRoot:root,allowedRoots:[root],supervisorId,
    supervisorDesktopId:'local_'+crypto.randomUUID(),executorId,executorDesktopId:'local_'+crypto.randomUUID(),
    executorMarker:marker,executorPrompt:marker+' test',contract:{goal:'Finish on AI time',authorization:'Isolated QA',
      criteria:[{id:'A1',requirement:'Keep work moving',source:'source.md:1',verify:'Replay activity'}],
      sources:[{path:source,sha256:sha(source)}]}});
  const env={...process.env,CLAUDE_CONFIG_DIR:path.join(root,'config'),CLAUDE_SESSION_ID:supervisorId,CLAUDE_WATCH_SETTLE_MS:'100'};
  execFileSync(process.execPath,[path.join(scripts,'supervise.cjs'),'init',run,input],{env});
  const statePath=path.join(run,'daemon-state.json'),state=JSON.parse(fs.readFileSync(statePath));
  state.lastExecutorActivityAt=Date.now()-quietMinutes*60000;state.lastProgressReviewAt=Date.now()-lastReviewMinutesAgo*60000;save(statePath,state);
  const subagents=path.join(project,executorId,'subagents');fs.mkdirSync(subagents,{recursive:true});
  return {root,run,env,executorId,executorLog,statePath,subagents};
}
function command(f,name,...args){return JSON.parse(execFileSync(process.execPath,[path.join(scripts,'supervise.cjs'),name,f.run,...args],{env:f.env,encoding:'utf8',stdio:'pipe'}));}
function start(f){return spawn(process.execPath,[path.join(scripts,'claude-watch.cjs'),f.run],{env:f.env,stdio:['ignore','pipe','pipe']});}
const pending=f=>JSON.parse(fs.readFileSync(f.statePath)).pending;
// A subagent transcript: `minutes` long, `tokens` output tokens, finished or still running.
function agent(dir,id,{minutes,tokens,done=true,model='claude-sonnet-5-5',endedMinutesAgo=0}){
  const end=Date.now()-endedMinutesAgo*60000,start=end-minutes*60000;
  const rows=[{type:'user',timestamp:new Date(start).toISOString(),isSidechain:true,message:{content:'work package'}},
    {type:'assistant',timestamp:new Date(end).toISOString(),isSidechain:true,message:{id:'msg-'+id,model,stop_reason:done?'end_turn':'tool_use',usage:{output_tokens:tokens},content:[{type:'text',text:'report'}]}}];
  fs.writeFileSync(path.join(dir,'agent-'+id+'.jsonl'),rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
}

test('the baseline comes from this run\'s measured tokens per second, with defaults only before three samples',()=>{
  const runs=[{model:'m',done:true,seconds:600,outputTokens:60000},{model:'m',done:true,seconds:1200,outputTokens:60000},{model:'m',done:true,seconds:300,outputTokens:30000}];
  assert.deepEqual(pace.speed(runs.slice(0,2)),{},'two samples are not a measurement');
  const measured=pace.speed(runs);
  assert.equal(measured.m.tokensPerSecond,100);assert.equal(measured.m.outputTokens,60000);assert.equal(measured.m.samples,3);
  const value=pace.baseline({model:'m',estimatedOutputTokens:30000,toolMinutes:4},measured);
  assert.equal(value.minutes,9,'30000 tokens / 100 tok/s = 5 min, plus 4 measured tool minutes');
  const fallback=pace.baseline({model:'claude-sonnet-5-5'},{});
  assert.equal(fallback.tokensPerSecond,pace.DEFAULTS['claude-sonnet-5-5'].tokensPerSecond);
  assert.match(fallback.basis,/default/);
});

test('a 30-minute check with nothing wrong is recorded by code and does not wake the model',async()=>{
  // Jay 2026-10-07: first confirm in code that work is moving and within baseline; only a problem wakes the model.
  // Waking the model for every interval cost about 3M cached tokens per check in the GDB run.
  const f=fixture({lastReviewMinutesAgo:31,quietMinutes:0});
  agent(f.subagents,'onpace',{minutes:5,tokens:20000,done:false});
  save(path.join(f.run,'dispatch.json'),{packages:{inFlight:[{id:'WP-OK',handle:'agent:onpace',evidence:['wp/WP-OK.md'],
    baseline:{minutes:12,startedAt:minutesAgo(5),basis:'47118 tokens / 66.9 tok/s'}}]}});
  const child=start(f);
  try{
    await until(()=>fs.existsSync(path.join(f.run,'clock.jsonl')));
    await new Promise(resolve=>setTimeout(resolve,300));
    assert.equal(pending(f),null);
    const record=JSON.parse(fs.readFileSync(path.join(f.run,'clock.jsonl'),'utf8').trim().split('\n').pop());
    assert.deepEqual(record.problems,[]);assert.equal(record.packages[0].id,'WP-OK');
  }finally{child.kill('SIGTERM');fs.rmSync(f.root,{recursive:true,force:true});}
});

test('a running test process counts as activity, so a quiet chat is not silence',async()=>{
  // 13:10 in the GDB run: the executor waited while two product test lines ran, and the old check called it silent.
  const f=fixture({quietMinutes:16,lastReviewMinutesAgo:16}),log=path.join(f.root,'r20.log');fs.writeFileSync(log,'question 9 round 4\n');
  save(path.join(f.run,'dispatch.json'),{packages:{inFlight:[{id:'A2-line',handle:'resource:r20',evidence:[log],
    baseline:{minutes:185,startedAt:minutesAgo(60),basis:'10 questions x measured median'}}]}});
  const child=start(f);
  try{
    await until(()=>JSON.parse(fs.readFileSync(f.statePath)).phase==='watching');
    await new Promise(resolve=>setTimeout(resolve,500));
    assert.equal(pending(f),null);
  }finally{child.kill('SIGTERM');fs.rmSync(f.root,{recursive:true,force:true});}
});

test('a test process silent for 15 minutes wakes the supervisor',async()=>{
  const f=fixture(),log=path.join(f.root,'r21.log');fs.writeFileSync(log,'last line\n');
  const old=new Date(Date.now()-16*60000);fs.utimesSync(log,old,old);
  save(path.join(f.run,'dispatch.json'),{packages:{inFlight:[{id:'A2-line3',handle:'resource:r21',evidence:[log],
    baseline:{minutes:190,startedAt:minutesAgo(60),basis:'measured'}}]}});
  const child=start(f);
  try{
    await until(()=>pending(f)?.kind==='progress_review');
    assert.deepEqual(pending(f).reasons,['process_stalled']);assert.deepEqual(pending(f).processStalled,['A2-line3']);
  }finally{child.kill('SIGTERM');fs.rmSync(f.root,{recursive:true,force:true});}
});

test('an in-flight package without a baseline wakes the supervisor once',async()=>{
  const f=fixture(),log=path.join(f.root,'r30.log');fs.writeFileSync(log,'running\n');
  save(path.join(f.run,'dispatch.json'),{packages:{inFlight:[{id:'NO-BASE',handle:'resource:r30',evidence:[log]}]}});
  let child=start(f);
  try{
    await until(()=>pending(f)?.kind==='progress_review');
    const event=pending(f);
    assert.deepEqual(event.reasons,['baseline_missing']);assert.deepEqual(event.baselineMissing,['NO-BASE']);
    await until(()=>!fs.existsSync(path.join(f.run,'watcher.lock')));
    const decision=path.join(f.root,'nobase.json');
    save(decision,{eventId:event.id,disposition:'observe',reason:'Asked the executor to add a measured baseline.',progressCheck:{evidence:['dispatch.json'],finding:'No baseline.'}});
    assert.equal(command(f,'progress-preflight',event.id).current,true,'a clock problem stays current while work goes on');
    assert.equal(command(f,'decision',decision).processed,true);
    child=start(f);await until(()=>JSON.parse(fs.readFileSync(f.statePath)).phase==='watching');
    await new Promise(resolve=>setTimeout(resolve,400));
    assert.equal(pending(f),null,'the same missing baseline is not raised again');
  }finally{child.kill('SIGTERM');fs.rmSync(f.root,{recursive:true,force:true});}
});

test('one brief call gathers the event, pace, executor words and dispatch picture; status can wait for the watcher',async()=>{
  const f=fixture(),log=path.join(f.root,'r40.log');fs.writeFileSync(log,'running\n');
  line(f.executorLog,{type:'assistant',uuid:crypto.randomUUID(),timestamp:new Date().toISOString(),message:{id:'t1',stop_reason:'tool_use',content:[{type:'text',text:'Integrating B6 now.'}]}});
  save(path.join(f.run,'dispatch.json'),{activity:'working',packages:{ready:[],inFlight:[{id:'NB',handle:'resource:r40',evidence:[log]}],blocked:[{id:'C12',kind:'dependency'}]}});
  let child=start(f),hold;
  try{
    await until(()=>pending(f)?.kind==='progress_review');
    await until(()=>!fs.existsSync(path.join(f.run,'watcher.lock')));
    const brief=command(f,'brief');
    assert.equal(brief.pending.kind,'progress_review');assert.deepEqual(brief.pending.reasons,['baseline_missing']);
    assert.equal(brief.pace.packages[0].id,'NB');assert.equal(brief.executor.tail.at(-1).text,'Integrating B6 now.');
    assert.deepEqual(brief.dispatch.blocked,[{id:'C12',kind:'dependency'}]);
    const decision=path.join(f.root,'brief.json');
    save(decision,{eventId:brief.pending.id,disposition:'observe',reason:'Baseline requested.',progressCheck:{evidence:['brief'],finding:'No baseline.'}});
    assert.equal(command(f,'progress-preflight',brief.pending.id).current,true);
    assert.equal(command(f,'decision',decision).processed,true);
    child=start(f);
    await until(()=>JSON.parse(fs.readFileSync(f.statePath)).phase==='watching');
    const withoutHold=command(f,'status');assert.equal(withoutHold.active,false,'a watcher without the desktop hold is not fully active');
    hold=spawn(process.execPath,[path.join(scripts,'claude-hold.cjs'),f.run],{env:f.env,stdio:'ignore'});
    await until(()=>fs.existsSync(path.join(f.run,'hold.json')));
    const value=JSON.parse(execFileSync(process.execPath,[path.join(scripts,'supervise.cjs'),'status',f.run,'--wait-active','5'],{env:f.env,encoding:'utf8'}));
    assert.equal(value.hold,true);assert.equal(value.active,true);
  }finally{
    if(child?.exitCode===null&&child.signalCode===null){const exited=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGTERM');await exited;}
    if(hold?.exitCode===null&&hold.signalCode===null){const exited=new Promise(resolve=>hold.once('exit',resolve));hold.kill('SIGTERM');await exited;}
    fs.rmSync(f.root,{recursive:true,force:true});
  }
});

test('a quiet review still needs a verified wait to observe',()=>{
  const progressCheck={evidence:['transcript'],finding:'Nothing moved.'};
  for(const event of [{id:'q1',kind:'progress_review'},{id:'q2',kind:'progress_review',reasons:['silence']}])
    assert.throws(()=>validateDecision({},{criteria:[]},event,{eventId:event.id,disposition:'observe',reason:'Quiet',progressCheck}),/checked wait/);
});

test('ten quiet minutes inside the interval and baselines do not wake the supervisor',async()=>{
  const f=fixture({lastReviewMinutesAgo:10,quietMinutes:10});
  agent(f.subagents,'aaa',{minutes:5,tokens:20000,done:false});
  save(path.join(f.run,'dispatch.json'),{packages:{inFlight:[{id:'WP-1',handle:'agent:aaa',evidence:['wp/WP-1.md'],
    baseline:{minutes:12,startedAt:minutesAgo(5),basis:'47118 tokens / 66.9 tok/s'}}]}});
  const child=start(f);
  try{
    await until(()=>JSON.parse(fs.readFileSync(f.statePath)).phase==='watching');
    await new Promise(resolve=>setTimeout(resolve,400));
    assert.equal(pending(f),null);
  }finally{child.kill('SIGTERM');fs.rmSync(f.root,{recursive:true,force:true});}
});

// Jay 2026-10-11 narrowed this: past 1.5x alone is a diagnostic; the package must also have gone quiet for 15 minutes
// with no process still running it (test_claude_parity covers the producing case that is only recorded).
test('a package past 1.5x its baseline that went quiet is checked once and only once',async()=>{
  const f=fixture();
  agent(f.subagents,'slow',{minutes:19,tokens:30000,done:false,endedMinutesAgo:16});
  save(path.join(f.run,'dispatch.json'),{packages:{inFlight:[{id:'WP-SLOW',handle:'agent:slow',evidence:['wp/WP-SLOW.md'],
    baseline:{minutes:12,startedAt:minutesAgo(35),basis:'47118 tokens / 66.9 tok/s'}}]}});
  let child=start(f);
  try{
    await until(()=>pending(f)?.kind==='progress_review');
    const event=pending(f);
    assert.deepEqual(event.reasons,['overdue']);assert.deepEqual(event.overdue,['WP-SLOW']);
    const item=event.pace.packages.find(value=>value.id==='WP-SLOW');
    assert.equal(item.ratio>=1.5,true);assert.equal(item.outputTokens,30000);
    await until(()=>!fs.existsSync(path.join(f.run,'watcher.lock')));
    assert.equal(command(f,'progress-preflight',event.id).current,true);
    const decision=path.join(f.root,'overdue.json');
    save(decision,{eventId:event.id,disposition:'observe',reason:'Subagent still writing; output growing.',progressCheck:{evidence:['agent-slow.jsonl'],finding:'Behind baseline but producing.'}});
    assert.equal(command(f,'decision',decision).processed,true);
    child=start(f);await until(()=>JSON.parse(fs.readFileSync(f.statePath)).phase==='watching');
    await new Promise(resolve=>setTimeout(resolve,400));
    assert.equal(pending(f),null,'the same overdue package is not announced again; the interval keeps watching it');
  }finally{child.kill('SIGTERM');fs.rmSync(f.root,{recursive:true,force:true});}
});

test('three identical failing commands are surfaced as repeated work',async()=>{
  const f=fixture(),child=start(f);
  try{
    await until(()=>JSON.parse(fs.readFileSync(f.statePath)).phase==='watching');
    for(let i=0;i<3;i++){
      const id='toolu_'+i;
      line(f.executorLog,{type:'assistant',uuid:crypto.randomUUID(),timestamp:new Date().toISOString(),message:{id:'step-'+i,stop_reason:'tool_use',content:[{type:'tool_use',id,name:'Bash',input:{command:'python3 -m pytest tests/test_x.py'}}]}});
      line(f.executorLog,{type:'user',uuid:crypto.randomUUID(),timestamp:new Date().toISOString(),message:{content:[{type:'tool_result',tool_use_id:id,is_error:true,content:'Exit code 1\n1 failed'}]}});
    }
    // The clock checks once a minute; a fresh watcher checks at once.
    child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));
    const restarted=start(f);
    try{
      await until(()=>pending(f)?.kind==='progress_review');
      const event=pending(f);
      assert.deepEqual(event.reasons,['repeat']);
      const command='python3 -m pytest tests/test_x.py',key='sha256:'+crypto.createHash('sha256').update(command).digest('hex');
      assert.deepEqual(event.failedCommands.map(item=>[item.commandHash,item.count]),[[key,3]]);
      const source=event.failedCommands[0].source;assert.equal(source.path,f.executorLog);assert.ok(Number.isInteger(source.offset));
      const row=JSON.parse(fs.readFileSync(source.path).subarray(source.offset).toString().split('\n')[0]);assert.equal(row.message.content[0].tool_use_id,'toolu_2');
      assert.equal(JSON.stringify(event).includes(command),false);
    }finally{restarted.kill('SIGTERM');}
  }finally{child.kill('SIGTERM');fs.rmSync(f.root,{recursive:true,force:true});}
});

test('the same next action reported twice is treated as stalled',async()=>{
  const f=fixture();let child=start(f);
  const final=(text,id)=>line(f.executorLog,{type:'assistant',uuid:crypto.randomUUID(),timestamp:new Date().toISOString(),message:{id,stop_reason:'end_turn',content:[{type:'text',text}]}});
  try{
    await until(()=>JSON.parse(fs.readFileSync(f.statePath)).phase==='watching');
    final('Waiting.\nLONG_TASK_EVENT {"kind":"progress","nextAction":"Wait for both test lines","waitMinutes":20}','m1');
    line(f.executorLog,{type:'user',message:{content:'next turn'}});
    // An unregistered progress reaches the supervisor at once (Jay 2026-11-08); its observe ruling re-arms the watcher.
    await until(()=>pending(f)?.kind==='progress');
    if(child.exitCode===null&&child.signalCode===null)await new Promise(resolve=>child.once('exit',resolve));
    const draft=path.join(f.root,'decision-first.json');
    save(draft,{eventId:pending(f).id,disposition:'observe',reason:'The executor continues on its own.'});command(f,'decision',draft);
    child=start(f);await until(()=>JSON.parse(fs.readFileSync(f.statePath)).phase==='watching');
    final('Still waiting.\nLONG_TASK_EVENT {"kind":"progress","nextAction":"Wait for both test lines","waitMinutes":20}','m2');
    line(f.executorLog,{type:'user',message:{content:'next turn'}});
    await until(()=>pending(f)?.kind==='stalled');
  }finally{child.kill('SIGTERM');fs.rmSync(f.root,{recursive:true,force:true});}
});

test('the supervisor recomputes the executor baseline and flags a large mismatch',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'claude-pace-')),executorId='e1',log=path.join(root,executorId+'.jsonl');
  const dir=path.join(root,executorId,'subagents');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(log,'');
  try{
    for(const id of ['a','b','c'])agent(dir,id,{minutes:10,tokens:60000,endedMinutesAgo:30});
    agent(dir,'live',{minutes:4,tokens:9000,done:false});
    const snapshot={packages:{inFlight:[{id:'WP-L',handle:'agent:live',evidence:['wp'],baseline:{minutes:40,startedAt:minutesAgo(4),basis:'human guess'}}]}};
    const result=pace.inFlight({executorLog:log,executorId},snapshot);
    assert.equal(result.speed['claude-sonnet-5-5'].tokensPerSecond,100);
    const item=result.packages[0];
    assert.equal(item.supervisorBaselineMinutes,10);assert.equal(item.executorBaselineMinutes,40);assert.equal(item.mismatch,true);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

// 2026-10-07/08 GDB run findings: a command stuck behind a permission prompt for 93 minutes, two lid-closed sleeps
// (38 and 40 minutes), drills that wait silently by design, finished packages left in the snapshot, and a host
// running 2 of its 4 diagnosis slots while tests waited.
function toolRow(f,id,command,minutesAgoValue){
  line(f.executorLog,{type:'assistant',uuid:crypto.randomUUID(),timestamp:minutesAgo(minutesAgoValue),message:{id:'m-'+id,stop_reason:'tool_use',content:[{type:'tool_use',id,name:'Bash',input:{command}}]}});
}

test('a command with no result and no process for 5 minutes is reported as needing the user',async()=>{
  // A fresh marker per run: a fixed string can sit in another process's command line (an editor or shell that
  // happens to contain this file's text) and make the stuck command look like it is running.
  const stuck='bash archive_case_'+crypto.randomUUID().replace(/-/g,'')+'.sh uat3';
  const f=fixture();toolRow(f,'toolu_stuck',stuck,6);
  const child=start(f);
  try{
    await until(()=>pending(f)?.kind==='progress_review',15000);
    const event=pending(f);
    assert.deepEqual(event.reasons,['executor_blocked']);
    const blocked=event.executorBlocked[0];assert.equal(blocked.summary,'指令操作尚未開始');assert.equal(blocked.source.path,f.executorLog);assert.ok(Number.isInteger(blocked.source.offset));
    const row=JSON.parse(fs.readFileSync(blocked.source.path).subarray(blocked.source.offset).toString().split('\n')[0]);assert.equal(row.message.content[0].input.command,stuck);
    assert.equal(JSON.stringify(event).includes(stuck),false);
  }finally{child.kill('SIGTERM');fs.rmSync(f.root,{recursive:true,force:true});}
});

test('a long command that is really running is not reported as blocked',async()=>{
  const f=fixture();
  const marker='running_suite_'+crypto.randomUUID().replace(/-/g,'');
  const runner=spawn('/bin/sh',['-c','sleep 30; echo '+marker],{stdio:'ignore'});
  toolRow(f,'toolu_run','/bin/sh -c sleep 30; echo '+marker,6);
  const child=start(f);
  try{
    await until(()=>JSON.parse(fs.readFileSync(f.statePath)).phase==='watching');
    await new Promise(resolve=>setTimeout(resolve,500));
    assert.equal(pending(f),null);
  }finally{child.kill('SIGTERM');runner.kill('SIGTERM');fs.rmSync(f.root,{recursive:true,force:true});}
});

// Jay 2026-11-18: the supervisor attends to the task, not the machine. A sleep is still taken out of a package's
// minutes, so nothing is called overdue for time the lid was closed, but it no longer wakes the supervisor.
test('a machine sleep does not count against a package and wakes nobody',async()=>{
  const nap=(f)=>{agent(f.subagents,'napped',{minutes:19,tokens:30000,done:false});
    save(path.join(f.run,'dispatch.json'),{packages:{inFlight:[{id:'WP-NAP',handle:'agent:napped',evidence:['wp'],baseline:{minutes:12,startedAt:minutesAgo(19),basis:'measured'}}]}});};
  const f=fixture(),state=JSON.parse(fs.readFileSync(f.statePath));
  state.sleeps=[{from:minutesAgo(17),to:minutesAgo(9)}];save(f.statePath,state);nap(f);
  let child=start(f);
  try{
    await until(()=>fs.existsSync(path.join(f.run,'clock.jsonl')));
    await new Promise(resolve=>setTimeout(resolve,500));
    assert.equal(pending(f),null,'19 minutes minus 8 asleep is 11, inside the 12-minute baseline, and the sleep itself is no event');
  }finally{child.kill('SIGTERM');fs.rmSync(f.root,{recursive:true,force:true});}
  const awake=fixture();nap(awake);
  child=start(awake);
  try{
    await until(()=>pending(awake)?.kind==='progress_review');
    assert.deepEqual(pending(awake).reasons,['overdue'],'the same package without the sleep is 19 minutes against 12');
    assert.equal(pending(awake).machineSlept,undefined);
  }finally{child.kill('SIGTERM');fs.rmSync(awake.root,{recursive:true,force:true});}
});

// The kernel's last sleep covers a sleep while no watcher ran, but a fresh run must not inherit last night's
// closed lid: only the part after the run was bound is this run's downtime. A fake sysctl stands in for the kernel.
function fakeKernelSleep(f,fromMinutesAgo,toMinutesAgo){
  const bin=path.join(f.root,'bin');fs.mkdirSync(bin,{recursive:true});
  const sec=minutes=>Math.floor((Date.now()-minutes*60000)/1000);
  fs.writeFileSync(path.join(bin,'sysctl'),'#!/bin/sh\necho "{ sec = '+sec(fromMinutesAgo)+', usec = 0 } slept"\necho "{ sec = '+sec(toMinutesAgo)+', usec = 0 } woke"\n',{mode:0o755});
  f.env.PATH=bin+':'+process.env.PATH;
}
test('a sleep before the run was bound is not recorded; one after it is, and neither wakes the supervisor',async()=>{
  const before=fixture();fakeKernelSleep(before,90,80);
  let child=start(before);
  try{
    await until(()=>JSON.parse(fs.readFileSync(before.statePath)).phase==='watching');
    await new Promise(resolve=>setTimeout(resolve,500));
    assert.equal(pending(before),null);
    assert.deepEqual(JSON.parse(fs.readFileSync(before.statePath)).sleeps||[],[]);
  }finally{child.kill('SIGTERM');fs.rmSync(before.root,{recursive:true,force:true});}
  const after=fixture(),binding=JSON.parse(fs.readFileSync(path.join(after.run,'binding.json')));
  binding.createdAt=minutesAgo(60);save(path.join(after.run,'binding.json'),binding);fakeKernelSleep(after,30,20);
  child=start(after);
  try{
    await until(()=>(JSON.parse(fs.readFileSync(after.statePath)).sleeps||[]).length===1);
    await new Promise(resolve=>setTimeout(resolve,500));
    assert.equal(pending(after),null);
  }finally{child.kill('SIGTERM');fs.rmSync(after.root,{recursive:true,force:true});}
});

test('a test process that is alive is activity, not a stall, even while its log is quiet',async()=>{
  const f=fixture({quietMinutes:16,lastReviewMinutesAgo:16}),stateDir=path.join(f.root,'task'),logs=path.join(stateDir,'resources');
  fs.mkdirSync(logs,{recursive:true});const log=path.join(logs,'r9.log');fs.writeFileSync(log,'drill waiting on lease\n');
  const old=new Date(Date.now()-20*60000);fs.utimesSync(log,old,old);
  const drill=spawn('/bin/sh',['-c','sleep 30'],{stdio:'ignore',detached:true});
  save(path.join(stateDir,'resources.json'),{resources:[{id:'r9',pgid:drill.pid,kind:'process',log}]});
  save(path.join(f.run,'dispatch.json'),{packages:{inFlight:[{id:'C12-drill',handle:'resource:r9',evidence:[log],baseline:{minutes:85,startedAt:minutesAgo(30),basis:'drill design'}}]}});
  let child=start(f);
  try{
    await until(()=>JSON.parse(fs.readFileSync(f.statePath)).phase==='watching');
    await new Promise(resolve=>setTimeout(resolve,600));
    assert.equal(pending(f),null,'a live drill waiting on its lease is neither stalled nor silence');
    child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));
    process.kill(-drill.pid,'SIGTERM');await new Promise(resolve=>setTimeout(resolve,200));
    const state=JSON.parse(fs.readFileSync(f.statePath));state.lastProcessActivityAt=0;save(f.statePath,state);
    child=start(f);
    await until(()=>pending(f)?.kind==='progress_review');
    assert.ok(pending(f).reasons.includes('process_stalled'));
  }finally{child.kill('SIGTERM');try{process.kill(-drill.pid,'SIGTERM');}catch{}fs.rmSync(f.root,{recursive:true,force:true});}
});

test('a finished package left in the snapshot is not overdue and the record lists it as stale',async()=>{
  const f=fixture({lastReviewMinutesAgo:31});
  agent(f.subagents,'done1',{minutes:30,tokens:60000,done:true,endedMinutesAgo:1});
  save(path.join(f.run,'dispatch.json'),{packages:{inFlight:[{id:'WP-DONE',handle:'agent:done1',evidence:['wp'],baseline:{minutes:12,startedAt:minutesAgo(31),basis:'measured'}}]}});
  const child=start(f);
  try{
    await until(()=>fs.existsSync(path.join(f.run,'clock.jsonl')));
    await new Promise(resolve=>setTimeout(resolve,300));
    assert.equal(pending(f),null);
    const record=JSON.parse(fs.readFileSync(path.join(f.run,'clock.jsonl'),'utf8').trim().split('\n').pop());
    assert.deepEqual(record.open,['snapshot_stale:WP-DONE']);
  }finally{child.kill('SIGTERM');fs.rmSync(f.root,{recursive:true,force:true});}
});

test('free slots on a declared test resource while work waits on it are surfaced once',async()=>{
  const f=fixture(),log=path.join(f.root,'r1.log');fs.writeFileSync(log,'running\n');
  save(path.join(f.run,'dispatch.json'),{capacity:{verified:20,evidence:['x'],resources:[{key:'host:gateway',slots:4}]},packages:{
    inFlight:[{id:'line-a',handle:'resource:r1',evidence:[log],uses:[{key:'host:gateway',units:1}],baseline:{minutes:180,startedAt:minutesAgo(10),basis:'measured'}},
      {id:'line-b',handle:'resource:r1',evidence:[log],uses:[{key:'host:gateway',units:1}],baseline:{minutes:180,startedAt:minutesAgo(10),basis:'measured'}}],
    blocked:[{id:'C9',kind:'resource_conflict',uses:[{key:'host:gateway',units:2}]}]}});
  const child=start(f);
  try{
    await until(()=>pending(f)?.kind==='progress_review');
    assert.deepEqual(pending(f).reasons,['resource_underused']);
    assert.deepEqual(pending(f).resourceUnderused,[{key:'host:gateway',slots:4,used:2,free:2,waiting:['C9']}]);
  }finally{child.kill('SIGTERM');fs.rmSync(f.root,{recursive:true,force:true});}
});

// Document time budget (Jay 2026-10-15): the GDB v1.2.0 documents took more than 12 hours after 76 minutes of development,
// with 11 supervisor round trips nobody stopped to question. The clock wakes the supervisor once at half the budget and
// once when it is spent; under half it stays quiet.
// Since v0.34.0 only document-writing time counts (Jay 2026-10-29); the fixtures start from time already used.
const usedDoc=(f,startedAt,minutes)=>{const state=JSON.parse(fs.readFileSync(f.statePath));state.docTime={key:startedAt,ms:minutes*60000,at:Date.now()};save(f.statePath,state);};
test('a document budget past half wakes the supervisor once with the budget numbers',async()=>{
  const f=fixture();
  const started=minutesAgo(200);usedDoc(f,started,60);
  save(path.join(f.run,'dispatch.json'),{docBudget:{startedAt:started,devMinutes:76,minutes:114,basis:'開發 76 分鐘 × 1.5'},packages:{inFlight:[]}});
  const child=start(f);
  try{
    await until(()=>pending(f)?.kind==='progress_review');
    assert.deepEqual(pending(f).reasons,['doc_budget']);
    const budget=pending(f).docBudget;
    assert.equal(budget.stage,'half');assert.equal(budget.budgetMinutes,114);assert.equal(budget.devMinutes,76);assert.ok(budget.usedMinutes>=59);
  }finally{child.kill('SIGTERM');fs.rmSync(f.root,{recursive:true,force:true});}
});

test('a spent document budget wakes as spent, and one under half stays quiet',async()=>{
  const spent=fixture();
  const spentAt=minutesAgo(300);usedDoc(spent,spentAt,120);
  save(path.join(spent.run,'dispatch.json'),{docBudget:{startedAt:spentAt,devMinutes:76,minutes:114,basis:'開發 76 分鐘 × 1.5'},packages:{inFlight:[]}});
  const quiet=fixture();
  const quietAt=minutesAgo(300);usedDoc(quiet,quietAt,20);
  save(path.join(quiet.run,'dispatch.json'),{docBudget:{startedAt:quietAt,devMinutes:76,minutes:114,basis:'開發 76 分鐘 × 1.5'},packages:{inFlight:[]}});
  const children=[start(spent),start(quiet)];
  try{
    await until(()=>pending(spent)?.kind==='progress_review');
    assert.deepEqual(pending(spent).reasons,['doc_budget']);assert.equal(pending(spent).docBudget.stage,'spent');
    await until(()=>fs.existsSync(path.join(quiet.run,'clock.jsonl')));
    await new Promise(resolve=>setTimeout(resolve,300));
    assert.equal(pending(quiet),null);
  }finally{for(const child of children)child.kill('SIGTERM');for(const f of [spent,quiet])fs.rmSync(f.root,{recursive:true,force:true});}
});

test('a wait that expires is reported with its due time, not the time it was declared',async()=>{
  const f=fixture(),state=JSON.parse(fs.readFileSync(f.statePath));
  state.progressWait={event:{id:'w1',kind:'waiting',nextAction:'Wait for tests',waitMinutes:20,at:minutesAgo(21)},deadline:Date.now()-60000};save(f.statePath,state);
  const child=start(f);
  try{
    await until(()=>pending(f)?.kind==='continue');
    const event=pending(f);
    assert.equal(event.declaredAt,state.progressWait.event.at);
    assert.equal(Date.parse(event.dueAt),state.progressWait.deadline);
    assert.equal(Date.now()-Date.parse(event.at)<60000,true);
  }finally{child.kill('SIGTERM');fs.rmSync(f.root,{recursive:true,force:true});}
});

// v0.33.0 (2026-10-16 GDB): the main line's own package (handle "main") kept driving the interactive browser while its
// evidence list lagged. Reading only evidence file mtimes called it a stalled process 6 times in 7 hours, and 4 of those
// reviews sent the executor back to rewrite its records instead of testing. The executor's own work is main's activity.
test("a main-line package takes its activity from the executor's own work and is never a stalled process",()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'claude-main-line-')),executorId='e1',log=path.join(root,executorId+'.jsonl'),evidence=path.join(root,'checkpoint.json');
  fs.mkdirSync(path.join(root,executorId,'subagents'),{recursive:true});fs.writeFileSync(log,'');
  fs.writeFileSync(evidence,'{}');const old=Date.now()-40*60000;fs.utimesSync(evidence,old/1000,old/1000);
  try{
    const binding={executorLog:log,executorId};
    const snapshot={packages:{inFlight:[{id:'G3-main',handle:'main',evidence:[evidence],baseline:{minutes:8,startedAt:minutesAgo(50)}}]}};
    const workAt=Date.now()-60000,paced=pace.inFlight(binding,snapshot,Date.now(),[],workAt),item=paced.packages[0];
    assert.equal(item.process,false,'the main line is not a test process');assert.equal(item.main,true);
    assert.equal(Date.parse(item.lastActivityAt),workAt,'its latest real tool call, not the 40-minute-old checkpoint');
    assert.equal(paced.processActivityAt,workAt,'its work still keeps the run from counting as silent');
    const quiet=pace.inFlight(binding,snapshot,Date.now(),[]).packages[0];
    assert.ok(Math.abs(Date.parse(quiet.lastActivityAt)-old)<1000,'without executor work the evidence still counts');
    const tests=pace.inFlight(binding,{packages:{inFlight:[{id:'T',handle:'resource:r1',evidence:[evidence]}]}},Date.now(),[],workAt).packages[0];
    assert.equal(tests.process,true,'a test process still reads only its own evidence');assert.ok(Math.abs(Date.parse(tests.lastActivityAt)-old)<1000);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('a main line still working with a 20-minute-old checkpoint does not wake the supervisor as a stalled process',async()=>{
  const f=fixture(),evidence=path.join(f.root,'checkpoint.json');fs.writeFileSync(evidence,'{}');
  const old=new Date(Date.now()-20*60000);fs.utimesSync(evidence,old,old);
  save(path.join(f.run,'dispatch.json'),{packages:{inFlight:[{id:'G3-main-a11y',handle:'main',evidence:[evidence],
    baseline:{minutes:300,startedAt:minutesAgo(30),basis:'measured'}}]}});
  const child=start(f);
  try{
    await until(()=>JSON.parse(fs.readFileSync(f.statePath)).phase==='watching');
    await new Promise(resolve=>setTimeout(resolve,500));
    assert.equal(pending(f),null,'a main line still driving the browser is not stalled');
  }finally{child.kill('SIGTERM');fs.rmSync(f.root,{recursive:true,force:true});}
});
