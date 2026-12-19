// V4 S4-3 (Codex native suite-4, 2026-12-18): the supervisor closed the lane (laneClose closed, empty todo) and the executor,
// as told, ended its turn without an event. The Codex watcher still read that turn as "ended with no event", resumed the
// executor once (auto-continue.jsonl 08:59:35) and, when the executor again sent nothing, woke the supervisor (08:59:42).
// The Claude Code watcher sends such a turn straight to the supervisor. Once the program itself sees the lane closed
// (watch-flow closed(): the close ruling, no todo, every package finished, every criterion PASS), that turn is the
// expected end and is only recorded. While the program still sees unfinished work, such as a returned package that
// was never integrated (suite-4's own state), the old handling stays, so a model's "closed" cannot hide open work.
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const crypto=require('node:crypto'),{spawn,execFileSync}=require('node:child_process');
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const line=(file,value)=>fs.appendFileSync(file,JSON.stringify(value)+'\n');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,ms=8000){const end=Date.now()+ms;while(Date.now()<end){if(check())return;await delay(25);}throw Error('Timed out waiting for watcher state');}
// The state a supervisor's close ruling leaves: the ruling resolved after the last dispatch change, no todo, every
// criterion PASS. integrated false keeps one returned package open, as SUM and DIFF were in suite-4.
function closeLane(run,integrated){
  const now=Date.now(),iso=t=>new Date(t).toISOString();
  save(path.join(run,'dispatch.json'),{updatedAt:iso(now-60000),packages:{ready:[],inFlight:[],blocked:[],completed:[{id:'FIX'}],
    returned:[{id:'SUM',integrated}]},acceptance:{revision:'A',items:[{id:'A1',status:'PASS'}]}});
  return {close:{event:{id:'close',kind:'submission'},resolvedAt:iso(now),
    decision:{eventId:'close',disposition:'reply',reply:'A1 採認，收尾。',laneClose:{status:'closed',todo:[],handoffs:[],evidence:'讀過收尾紀錄'}}}};
}
const CODEX=path.resolve(__dirname,'../codex/.agents/skills/long-task-supervisor/scripts');
function codexSetup(finals,integrated){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'codex-closed-final-')),run=path.join(root,'run');fs.mkdirSync(run);
  const source=path.join(root,'source.txt');fs.writeFileSync(source,'criterion\n');
  save(path.join(run,'contract.json'),{goal:'Close a lane',authorization:'Isolated test with cross-thread messages',
    criteria:[{id:'A1',requirement:'Close the lane',source:'source.txt:1',verify:'Inspect watcher state'}],sources:[{path:source,sha256:sha(source)}]});
  save(path.join(run,'binding.json'),{platform:'codex',projectRoot:root,allowedRoots:[root,run],supervisorId:'supervisor-qa',executorId:'executor-qa',
    callerTurnId:'supervisor-turn',contractSha256:sha(path.join(run,'contract.json')),dispatchAudit:{enabled:false},createdAt:new Date().toISOString()});
  save(path.join(run,'daemon-state.json'),{phase:'starting',cursor:null,seen:[],messages:[],pending:null,inflight:null,reads:0,starts:0,resolved:closeLane(run,integrated)});
  const fixture=path.join(root,'mock.json'),sent=path.join(root,'sent.json'),gate=path.join(root,'second-turn');
  save(fixture,{supervisorId:'supervisor-qa',executorId:'executor-qa',finals,secondTurnGate:gate});
  const child=spawn(process.execPath,[path.join(CODEX,'native-watch.cjs'),run],{env:{...process.env,
    CODEX_APP_TOOLS_SERVER_PATH:path.join(__dirname,'mock-codex-app-server.cjs'),MOCK_CODEX_FIXTURE:fixture,MOCK_CODEX_SENT:sent,
    CODEX_WATCH_IDLE_SLEEP_MS:'25',CODEX_SUPERVISOR_DECISION_POLL_MS:'25',CODEX_WAIT_MINUTE_MS:'60000'},stdio:['ignore','pipe','pipe']});
  let stderr='';child.stderr.on('data',chunk=>stderr+=chunk.toString());
  return {root,run,sent,gate,child,stderr:()=>stderr};
}
async function codexStop(f){f.child.kill('SIGTERM');await new Promise(resolve=>f.child.once('exit',resolve));fs.rmSync(f.root,{recursive:true,force:true});}
const calls=f=>fs.existsSync(f.sent+'.args.json')?read(f.sent+'.args.json'):[];
// Only whole lines count, as when the product reads row files (pace.cjs agentRun stops at the last newline): the watcher
// appends each row with its newline, so a file just created or a row still being written is not there yet.
const log=f=>{
  const file=path.join(f.run,'auto-continue.jsonl'),text=fs.existsSync(file)?fs.readFileSync(file,'utf8'):'';
  return text.slice(0,text.lastIndexOf('\n')+1).split('\n').filter(Boolean).map(line=>JSON.parse(line));
};

test('codex: after the lane closed with every package finished, two turns without an event wake nobody',async()=>{
  // suite-4 08:59:35 and 08:59:42: one resume to the executor, then the supervisor. Both are only recorded now.
  const f=codexSetup(['收尾完成。','收尾完成。'],true);
  try{
    await until(()=>log(f).length===1);
    fs.writeFileSync(f.gate,'');
    await until(()=>log(f).length===2);
    await delay(200);
    assert.deepEqual(calls(f),[],'neither the executor nor the supervisor gets a message');
    assert.deepEqual(log(f).map(row=>[row.kind,row.sentTo,row.laneClosed]),[['unmarked_final','none',true],['unmarked_final','none',true]]);
    const state=read(path.join(f.run,'daemon-state.json'));
    assert.equal(state.pending,null);
    assert.deepEqual(state.eventQueue||[],[]);
    assert.ok(state.seen.includes('executor-turn-1')&&state.seen.includes('executor-turn-2'),'each turn is recorded as seen');
  }finally{await codexStop(f);}
  assert.doesNotMatch(f.stderr(),/Error:|Delivery uncertain|protocol_error/);
});

test('codex: while a returned package is not integrated, the same turn still resumes the executor',async()=>{
  // suite-4's own state: SUM and DIFF returned but never integrated, so the lane is not closed by the program's records.
  const f=codexSetup(['收尾完成。'],false);
  try{
    await until(()=>calls(f).length===1&&log(f).length===1);
    assert.equal(calls(f)[0].threadId,'executor-qa');
    assert.deepEqual(log(f).map(row=>[row.kind,row.sentTo]),[['unmarked_final','executor']]);
  }finally{await codexStop(f);}
  assert.doesNotMatch(f.stderr(),/Error:|Delivery uncertain|protocol_error/);
});

const CLAUDE=path.resolve(__dirname,'../claude-code/.claude/skills/long-task-supervisor/scripts');
function claudeSetup(integrated){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'claude-closed-final-'));
  const project=path.join(root,'config','projects','qa');fs.mkdirSync(project,{recursive:true});
  const source=path.join(root,'source.md');fs.writeFileSync(source,'Close criterion\n');
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID(),marker='LONG_TASK_BIND:'+crypto.randomUUID();
  const executorLog=path.join(project,executorId+'.jsonl');
  line(path.join(project,supervisorId+'.jsonl'),{type:'user',sessionId:supervisorId,cwd:root,entrypoint:'claude-desktop'});
  line(executorLog,{type:'user',sessionId:executorId,cwd:root,entrypoint:'claude-desktop',message:{content:[{type:'text',text:marker}]}});
  const run=path.join(root,'run'),input=path.join(root,'input.json');
  save(input,{dispatchAudit:false,loginSites:[],deploy:null,projectRoot:root,allowedRoots:[root],supervisorId,
    supervisorDesktopId:'local_'+crypto.randomUUID(),executorId,executorDesktopId:'local_'+crypto.randomUUID(),
    executorMarker:marker,executorPrompt:marker+' test',contract:{goal:'Close a lane',authorization:'Isolated QA',
      criteria:[{id:'A1',requirement:'Close the lane',source:'source.md:1',verify:'Replay activity'}],sources:[{path:source,sha256:sha(source)}]}});
  const env={...process.env,CLAUDE_CONFIG_DIR:path.join(root,'config'),CLAUDE_SESSION_ID:supervisorId,CLAUDE_WATCH_SETTLE_MS:'100'};
  execFileSync(process.execPath,[path.join(CLAUDE,'supervise.cjs'),'init',run,input],{env});
  const statePath=path.join(run,'daemon-state.json'),state=read(statePath);
  state.lastExecutorActivityAt=Date.now();state.resolved=closeLane(run,integrated);save(statePath,state);
  // The executor ends its turn as told after the close: a final reply with no LONG_TASK_EVENT line.
  line(executorLog,{type:'assistant',uuid:crypto.randomUUID(),timestamp:new Date().toISOString(),
    message:{id:'closing-final',stop_reason:'end_turn',content:[{type:'text',text:'收尾完成。'}]}});
  const child=spawn(process.execPath,[path.join(CLAUDE,'claude-watch.cjs'),run],{env,stdio:['ignore','pipe','pipe']});
  return {root,run,statePath,child};
}
async function claudeStop(f){f.child.kill('SIGTERM');await new Promise(resolve=>f.child.exitCode!==null||f.child.signalCode?resolve():f.child.once('exit',resolve));fs.rmSync(f.root,{recursive:true,force:true});}

test('claude-code: after the lane closed with every package finished, a turn without an event does not wake the supervisor',async()=>{
  const f=claudeSetup(true);
  try{
    await until(()=>read(f.statePath).lastClosedProgress);
    await delay(200);
    const state=read(f.statePath);
    assert.equal(state.pending,null,'the supervisor is not woken');
    assert.notEqual(state.phase,'awaiting_decision');
    assert.ok(state.seen.includes(state.lastClosedProgress),'the turn is recorded as seen');
  }finally{await claudeStop(f);}
});

test('claude-code: while a returned package is not integrated, the same turn still reaches the supervisor',async()=>{
  const f=claudeSetup(false);
  try{
    await until(()=>read(f.statePath).pending?.kind==='unmarked_final');
    assert.equal(read(f.statePath).lastClosedProgress,undefined);
  }finally{await claudeStop(f);}
});

