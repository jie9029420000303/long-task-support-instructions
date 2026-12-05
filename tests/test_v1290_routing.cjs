// v1.29.0 routing of dispatch checks, instructions closed by their actions, and protocol errors with their reason
// (Jay 2026-12-03 3A and 7A'). WebRPA's three lanes woke the supervisor 173 times for dispatch checks and 110 ended
// with it only recording; an instruction to submit B12 first was closed by unrelated activity while B12 was never
// submitted; a protocol_error told the supervisor nothing about what broke. Each test pins why the behaviour matters:
// - a problem the mainline fixes itself goes to the mainline first; still there after its next turn, or back after it
//   cleared, it reaches the supervisor, and a kind outside the table reaches the supervisor at once;
// - Claude Code cannot write into the mainline's chat: a busy mainline gets the note on its next own tool call, once,
//   and an idle one cannot be told, so the supervisor is woken at once;
// - an instruction with done closes only when its actions happened after it was sent, never on activity alone;
// - a protocol_error names the field, its rule and what was written, on both platforms.
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process');
const ROOT=path.resolve(__dirname,'..');
const codex=path.join(ROOT,'codex/.agents/skills/long-task-supervisor/scripts'),claude=path.join(ROOT,'claude-code/.claude/skills/long-task-supervisor/scripts');
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const line=(file,value)=>fs.appendFileSync(file,JSON.stringify(value)+'\n');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const iso=minutesAgo=>new Date(Date.now()-minutesAgo*60000).toISOString();
async function until(check,ms=12000){const end=Date.now()+ms;while(Date.now()<end){if(check())return;await new Promise(resolve=>setTimeout(resolve,50));}throw Error('Timed out');}
const route=require(path.join(codex,'dispatch-route.cjs'));
const instructions=require(path.join(codex,'instructions.cjs'));
const fixtureWatchers=new WeakMap();
function tempRoot(t,prefix){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),prefix)));
  t.after(async()=>{
    const child=fixtureWatchers.get(t);
    if(child && child.exitCode===null && child.signalCode===null){
      child.kill('SIGTERM');
      try{await until(()=>child.exitCode!==null || child.signalCode!==null,3000);}
      catch{child.kill('SIGKILL');await until(()=>child.exitCode!==null || child.signalCode!==null,3000);}
    }
    fs.rmSync(root,{recursive:true,force:true});
  });
  return root;
}

test('a problem the mainline can fix goes to it first; still there after its next turn, or back after it cleared, the supervisor hears of it',()=>{
  const issue=(kind,affected)=>({kind,affected,key:kind+':'+affected.join(',')});
  const ready=issue('ready_capacity',['B2']),conflict=issue('resource_conflict',['B3']),memory={};
  let result=route.split(memory,[ready,conflict],[ready,conflict],0,{now:1000});
  assert.deepEqual([result.tell,result.wake],[[ready],[conflict]],'a kind outside the table wakes the supervisor at once');
  result=route.split(memory,[ready],[ready],500,{now:2000});
  assert.deepEqual([result.tell,result.wake],[[],[]],'held while the mainline has not finished a turn since it was told');
  result=route.split(memory,[ready],[ready],3000,{now:4000});
  assert.deepEqual([result.tell,result.wake],[[],[ready]],'still there after its turn');
  result=route.split(memory,[ready],[ready],3000,{now:5000});
  assert.deepEqual(result.tell,[ready],'after the supervisor the count starts again');
  route.split(memory,[],[],3000,{now:6000});
  result=route.split(memory,[ready],[ready],3000,{now:7000});
  assert.deepEqual(result.wake,[ready],'back after it cleared');
  const forgotten={};
  route.split(forgotten,[ready],[ready],0,{now:0});route.split(forgotten,[],[],0,{now:1});route.split(forgotten,[],[],0,{now:2+24*3600*1000});
  assert.deepEqual(forgotten,{},'a problem cleared for a day is forgotten');
  assert.deepEqual(route.split({},[ready],[ready],0,{canTell:false}).wake,[ready],'a mainline that cannot be told now: the supervisor at once');
  const message=route.message([ready,issue('submission_due',['A1','A2'])]);
  assert.match(message,/^LONG_TASK_DISPATCH_CHECK/);assert.match(message,/B2/);assert.match(message,/A1、A2/);
  const kinds=file=>(fs.readFileSync(path.join(file,'dispatch-audit.cjs'),'utf8').match(/const kinds=\[([\s\S]*?)\];/)[1].match(/'([a-z_]+)'/g)||[]).map(item=>item.slice(1,-1));
  const known=new Set([...kinds(codex),...kinds(claude)]);
  assert.deepEqual(Object.keys(route.ROUTES).filter(kind=>!known.has(kind)),[],'every routed kind is one the audit raises');
});

test('an instruction with done closes only when its actions happened after it was sent',t=>{
  const root=tempRoot(t,'v1290-done-'),run=path.join(root,'run');fs.mkdirSync(run);
  assert.throws(()=>instructions.validate([]),/至少/);
  assert.throws(()=>instructions.validate([{note:'看一下'}]),/只能是/);
  assert.throws(()=>instructions.validate([{package:'P1',list:'done'}]),/清單/);
  assert.throws(()=>instructions.validate([{file:'relative.md'}]),/絕對路徑/);
  const guard=require(path.join(codex,'guard.cjs')),event={id:'e1',kind:'question'};
  const decision=done=>({eventId:'e1',disposition:'reply',reply:'先送 B12',instruction:{what:'送 B12',doneWhen:'B12 送驗',done}});
  assert.throws(()=>guard.validateDecision({},{criteria:[]},event,decision([{note:'x'}])),/只能是/,'a malformed done is refused when the decision is written');
  const sentAt=Date.now()-60000,state={lastRealEventAt:Date.now()};
  const submitted={sentAt,done:[{submitted:['A1']}]};
  const snapshot=submittedAt=>({updatedAt:new Date().toISOString(),packages:{returned:[{id:'P1',acceptanceIds:['A1'],...(submittedAt?{submittedAt}:{})}]}});
  assert.equal(instructions.acted(run,submitted,state,snapshot(null)),false,'activity and a snapshot update alone no longer close it (WebRPA 2026-12-03 12:22)');
  assert.equal(instructions.acted(run,submitted,state,snapshot(iso(5))),false,'submitted before the instruction');
  assert.equal(instructions.acted(run,submitted,state,snapshot(new Date().toISOString())),false,'package submission alone does not prove supervisor receipt');
  save(path.join(run,'segments.json'),{schemaVersion:1,segments:[{id:'S1',criteria:['A1'],dependsOn:[]}]});
  fs.writeFileSync(path.join(run,'lane-handoffs.jsonl'),JSON.stringify({segment:'S1',at:new Date().toISOString()})+'\n');
  assert.equal(instructions.met(run,submitted,snapshot(null)),false,'a historic transport receipt does not transfer all criteria to the supervisor');
  assert.equal(instructions.met(run,{sentAt,done:[{package:'P1',list:'returned'}]},snapshot(null)),true);
  assert.equal(instructions.met(run,{sentAt,done:[{package:'P1',list:'completed'}]},snapshot(null)),false);
  const file=path.join(root,'report.md');fs.writeFileSync(file,'x');fs.utimesSync(file,new Date(sentAt-60000),new Date(sentAt-60000));
  assert.equal(instructions.met(run,{sentAt,done:[{file}]},snapshot(null)),false,'a file written before the instruction');
  fs.writeFileSync(file,'y');
  assert.equal(instructions.met(run,{sentAt,done:[{file}]},snapshot(null)),true);
  assert.equal(instructions.met(run,{sentAt,done:[{smoke:'S1'}]},snapshot(null)),false);
  fs.writeFileSync(path.join(run,'smoke-runs.jsonl'),JSON.stringify({segment:'S1',at:new Date().toISOString()})+'\n');
  assert.equal(instructions.met(run,{sentAt,done:[{smoke:'S1'},{file}]},snapshot(null)),true,'every action has to be met');
  assert.equal(instructions.acted(run,{sentAt},state,{}),true,'an instruction without done closes on activity as before');
});

test('Claude Code: a queued watcher note reaches the mainline on its next own tool call, once, and never a subagent call',t=>{
  const root=tempRoot(t,'v1290-notice-'),old=process.env.LONG_TASK_NOTICE_DIR;
  process.env.LONG_TASK_NOTICE_DIR=path.join(root,'notices');
  t.after(()=>{if(old===undefined)delete process.env.LONG_TASK_NOTICE_DIR;else process.env.LONG_TASK_NOTICE_DIR=old;});
  const correlation=require(path.join(claude,'activity-correlation.cjs')),transcript=path.join(root,'executor.jsonl');fs.writeFileSync(transcript,'');
  correlation.queueNotice(transcript,'LONG_TASK_DISPATCH_CHECK：派 B2');
  const call={hook_event_name:'PreToolUse',transcript_path:transcript,tool_name:'Bash',tool_input:{command:'ls'},tool_use_id:'tu1'};
  assert.equal(correlation.hook({...call,agent_id:'sub-1'}),null,'a subagent call is not the mainline');
  assert.match(correlation.hook(call).hookSpecificOutput.additionalContext,/派 B2/);
  assert.equal(correlation.hook({...call,tool_use_id:'tu2'}),null,'told once');
});

function claudeDispatchFixture(t){
  const root=tempRoot(t,'v1290-claude-route-'),run=path.join(root,'run');fs.mkdirSync(run);
  const source=path.join(root,'source');fs.writeFileSync(source,'criterion\n');
  save(path.join(run,'contract.json'),{goal:'route',authorization:'isolated test',criteria:[{id:'A1',requirement:'r',source:'source:1',verify:'inspect'}],sources:[{path:source,sha256:sha(source)}]});
  const executorId=crypto.randomUUID(),log=path.join(root,'executor.jsonl'),prompt=path.join(run,'executor-prompt.txt');fs.writeFileSync(log,'');fs.writeFileSync(prompt,'prompt');
  save(path.join(run,'binding.json'),{platform:'claude-code',projectRoot:root,allowedRoots:[root,run],executorId,supervisorId:crypto.randomUUID(),contractSha256:sha(path.join(run,'contract.json')),
    dispatchAudit:{enabled:true,snapshot:'dispatch.json'},executorDesktopId:'local_'+crypto.randomUUID(),executorLog:log,promptSha256:sha(prompt),createdAt:new Date().toISOString()});
  save(path.join(run,'daemon-state.json'),{phase:'idle',executorOffset:0,turnText:[],seen:[],pending:null,reads:0});
  const wp=path.join(root,'wp');fs.mkdirSync(wp);
  const ready={schemaVersion:1,executorId,planningRevision:'plan-1',activity:'working',capacity:{verified:2,evidence:['platform:list_agents']},updatedAt:new Date().toISOString(),workPackageDirectory:wp,
    packages:{ready:[{id:'B2',independent:true,safe:true,dependencies:[],exclusiveResources:[],evidence:['plan:B2']}],inFlight:[],returned:[],blocked:[],completed:[],recurringRework:[]}};
  const notices=path.join(root,'notices'),env={...process.env,LONG_TASK_DISPATCH_HOLD_MS:'0',LONG_TASK_NOTICE_DIR:notices};
  const child=spawn(process.execPath,[path.join(claude,'claude-watch.cjs'),run],{env,stdio:['ignore','pipe','pipe']});
  fixtureWatchers.set(t,child);
  const state=()=>read(path.join(run,'daemon-state.json'));
  const queued=()=>fs.existsSync(notices)?fs.readdirSync(notices).filter(name=>name.endsWith('.json')).flatMap(name=>read(path.join(notices,name)).notices.map(item=>item.text)):[];
  return {run,log,ready,state,queued};
}
test('Claude Code: a busy mainline gets the dispatch note queued for its next tool call, and the supervisor is not woken',async t=>{
  const f=claudeDispatchFixture(t);
  await until(()=>f.state().phase==='watching');
  line(f.log,{type:'assistant',uuid:crypto.randomUUID(),timestamp:new Date().toISOString(),message:{id:'m1',content:[{type:'tool_use',id:'tu1',name:'Bash',input:{command:'npm test'}}]}});
  await until(()=>f.state().lastExecutorActivityAt>f.state().executorTurnEndedAt);
  save(path.join(f.run,'dispatch.json'),f.ready);
  await until(()=>f.queued().length>0);
  assert.match(f.queued()[0],/LONG_TASK_DISPATCH_CHECK[\s\S]*B2/);
  await new Promise(resolve=>setTimeout(resolve,500));
  assert.equal(f.state().pending,null);
});
test('Claude Code: an idle mainline cannot be told, so the supervisor is woken at once',async t=>{
  const f=claudeDispatchFixture(t);
  await until(()=>f.state().phase==='watching');
  save(path.join(f.run,'dispatch.json'),f.ready);
  await until(()=>f.state().pending?.kind==='dispatch_review');
  assert.deepEqual(f.state().pending.issues.map(item=>item.kind),['ready_capacity']);
  assert.deepEqual(f.queued(),[]);
});

test('Codex: a protocol_error names the field, its rule and what was written',async t=>{
  const root=tempRoot(t,'v1290-protocol-codex-'),run=path.join(root,'run');fs.mkdirSync(run);
  const source=path.join(root,'source.txt');fs.writeFileSync(source,'criterion\n');
  save(path.join(run,'contract.json'),{goal:'g',authorization:'isolated test',criteria:[{id:'A1',requirement:'r',source:'source.txt:1',verify:'inspect'}],sources:[{path:source,sha256:sha(source)}]});
  save(path.join(run,'binding.json'),{platform:'codex',supervisorId:'supervisor-qa',executorId:'executor-qa',projectRoot:root,allowedRoots:[root],callerTurnId:'supervisor-turn',contractSha256:sha(path.join(run,'contract.json')),createdAt:new Date().toISOString()});
  save(path.join(run,'daemon-state.json'),{phase:'starting',cursor:null,seen:[],messages:[],pending:null,inflight:null,reads:0,starts:0});
  const mock=path.join(root,'mock.json');
  save(mock,{supervisorId:'supervisor-qa',executorId:'executor-qa',final:'Ready for review.\nLONG_TASK_EVENT {"kind":"submission","revision":"sha256:abc","manifest":"/tmp/manifest.json"}'});
  const child=spawn(process.execPath,[path.join(codex,'native-watch.cjs'),run],{env:{...process.env,CODEX_HOME:path.join(root,'home'),CODEX_APP_TOOLS_SERVER_PATH:path.join(__dirname,'mock-codex-app-server.cjs'),
    MOCK_CODEX_FIXTURE:mock,MOCK_CODEX_SENT:path.join(root,'sent.json'),CODEX_SUPERVISOR_DECISION_POLL_MS:'20'},stdio:['ignore','pipe','pipe']});
  fixtureWatchers.set(t,child);
  await until(()=>read(path.join(run,'daemon-state.json')).pending?.kind==='protocol_error');
  assert.match(read(path.join(run,'daemon-state.json')).pending.protocolReason,/^revision：規定是 sha256: 加 64 位小寫十六進位，這次寫 "sha256:abc"$/);
});

test('Claude Code: a protocol_error names the field, its rule and what was written',async t=>{
  const root=tempRoot(t,'v1290-protocol-claude-'),project=path.join(root,'claude-config','projects','qa');fs.mkdirSync(project,{recursive:true});
  const source=path.join(root,'source.md');fs.writeFileSync(source,'QA criterion\n');
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID(),marker='LONG_TASK_BIND:'+crypto.randomUUID();
  const executorLog=path.join(project,executorId+'.jsonl');
  line(path.join(project,supervisorId+'.jsonl'),{type:'user',sessionId:supervisorId,cwd:root,entrypoint:'claude-desktop'});
  line(executorLog,{type:'user',sessionId:executorId,cwd:root,entrypoint:'claude-desktop',message:{content:[{type:'text',text:marker+' test'}]}});
  const input=path.join(root,'input.json'),run=path.join(root,'run');
  save(input,{dispatchAudit:false,loginSites:[],deploy:null,projectRoot:root,allowedRoots:[root],supervisorId,supervisorDesktopId:'local_'+crypto.randomUUID(),executorId,
    executorDesktopId:'local_'+crypto.randomUUID(),executorMarker:marker,executorPrompt:marker+' test',contract:{goal:'Protocol reason',authorization:'Isolated QA',
      criteria:[{id:'A1',requirement:'Valid event',source:'source.md:1',verify:'Read transcript'}],sources:[{path:source,sha256:sha(source)}]}});
  const env={...process.env,CLAUDE_WATCH_SETTLE_MS:'300',CLAUDE_CONFIG_DIR:path.join(root,'claude-config'),CLAUDE_SESSION_ID:supervisorId};
  execFileSync(process.execPath,[path.join(claude,'supervise.cjs'),'init',run,input],{env});
  const child=spawn(process.execPath,[path.join(claude,'claude-watch.cjs'),run],{env,stdio:['ignore','pipe','pipe']});
  fixtureWatchers.set(t,child);
  await until(()=>fs.existsSync(path.join(run,'native-ready.json')));
  line(executorLog,{type:'assistant',uuid:crypto.randomUUID(),message:{id:'msg-'+crypto.randomUUID(),content:[{type:'text',text:'Still working.\nLONG_TASK_EVENT {"kind":"progress"}'}],stop_reason:'end_turn'}});
  await until(()=>read(path.join(run,'daemon-state.json')).pending?.kind==='protocol_error');
  assert.equal(read(path.join(run,'daemon-state.json')).pending.protocolReason,'nextAction：規定寫明下一步，這次寫 （沒寫）');
});

