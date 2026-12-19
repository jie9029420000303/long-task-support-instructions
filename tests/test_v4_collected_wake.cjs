// 收線後或工作已收回時再叫醒執行主線，會讓它在驗收後又去收件、整合或續派。
// A7-N2 (Codex native suite-5, 2026-12-18): the executor collected SUM and DIFF itself at 21:51 (Taipei), so the watcher,
// which never sent them, held no receipt for them. After the supervisor closed the lane (22:01:53) the watcher recorded
// the executor's closing turn (V4 S4-3) and 0.5 s later still sent "執行層續接" asking it to collect, integrate or
// re-dispatch SUM and DIFF. A completion no later than its package's collectedAt is no longer news (execution-wake
// inspect), and once the lane is closed a result that is news is only recorded (native-watch resumeExecution with
// watch-flow laneClosed). Work the executor has not collected still gets its continuation.
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const crypto=require('node:crypto'),{spawn}=require('node:child_process');
const CODEX=path.resolve(__dirname,'../codex/.agents/skills/long-task-supervisor/scripts');
const CLAUDE=path.resolve(__dirname,'../claude-code/.claude/skills/long-task-supervisor/scripts');
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const iso=t=>new Date(t).toISOString();
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,ms=8000){const end=Date.now()+ms;while(Date.now()<end){if(check())return;await delay(25);}throw Error('Timed out waiting for watcher state');}
// Wait for a state without failing on time, so the assertions after it name what is missing.
async function settle(check,ms=8000){const end=Date.now()+ms;while(Date.now()<end&&!check())await delay(25);}

for(const [name,dir] of [['codex',CODEX],['claude-code',CLAUDE]])
test(name+': a completion the executor collected itself is not news, one that finished after the collect still is',()=>{
  const wake=require(path.join(dir,'execution-wake.cjs'));
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'collected-wake-'));
  try{
    // suite-5's own times: SUM's subagent finished 15 s before the executor collected it.
    const t=Date.parse('2026-12-18T13:51:31.581Z'),ledger=path.join(root,'resources.json');
    save(ledger,{resources:[{id:'r-old',kind:'process',wp:'TEST',start:iso(t-120000),stopped_at:iso(t-60000)},
      {id:'r-new',kind:'process',wp:'TEST2',start:iso(t-120000),stopped_at:iso(t+60000)}]});
    const collected={integrated:true,collectedAt:iso(t)};
    const snapshot={executorId:'executor-qa',packages:{inFlight:[{id:'WP',handle:'agent:/root/pkg_wp'}],returned:[
      {id:'SUM',handle:'agent:/root/pkg_sum',...collected},{id:'LATE',handle:'agent:/root/pkg_late',...collected},
      {id:'TEST',handle:'resource:r-old',evidence:[ledger],...collected},{id:'TEST2',handle:'resource:r-new',evidence:[ledger],...collected}]}};
    const agent=(id,at)=>({id:'a-'+id,path:'/root/pkg_'+id,startedAt:t-300000,done:true,finished:true,completedAt:at});
    const agents=[agent('sum',t-14860),agent('late',t+60000),agent('wp',t-60000)];
    const binding={executorId:'executor-qa',allowedRoots:[root]};
    const result=wake.inspect(binding,null,snapshot,agents,{});
    assert.deepEqual(result.ready.map(s=>s.packageId).sort(),['LATE','TEST2','WP'],
      'collected before it finished, or never collected, is news; collected after it finished is not');
    assert.deepEqual(wake.facts(result).finished.filter(s=>s.delivered).map(s=>s.packageId).sort(),['SUM','TEST'],
      'the supervisor still sees the collected ones as finished and already with the executor');
    const receipts=Object.fromEntries(result.ready.map(s=>[s.key,{deliveryKey:'continue-x'}]));
    assert.deepEqual(wake.inspect(binding,null,snapshot,agents,receipts).ready,[],'a delivery receipt still counts as before');
    const uncollected={...snapshot,packages:{...snapshot.packages,returned:snapshot.packages.returned.map(({collectedAt,...item})=>item)}};
    assert.deepEqual(wake.inspect(binding,null,uncollected,agents,{}).ready.map(s=>s.packageId).sort(),['LATE','SUM','TEST','TEST2','WP'],
      'without a collect time nothing changes');
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

// The run a close ruling leaves (as in test_v4_closed_lane_final): the ruling resolved after the last dispatch change,
// no todo, every package finished and integrated, every criterion PASS. Agents are this executor's subagent rollouts.
function setup({closed,inFlight=[],returned=[],agents=[]}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'codex-collected-wake-')),run=path.join(root,'run'),home=path.join(root,'codex-home');
  fs.mkdirSync(run);
  const now=Date.now(),day=new Date(now);
  const sessions=path.join(home,'sessions',String(day.getFullYear()),String(day.getMonth()+1).padStart(2,'0'),String(day.getDate()).padStart(2,'0'));
  fs.mkdirSync(sessions,{recursive:true});
  for(const item of agents){
    const id=crypto.randomUUID(),file=path.join(sessions,'rollout-'+iso(now).slice(0,10)+'T00-00-00-'+id+'.jsonl');
    const row=(at,type,payload)=>fs.appendFileSync(file,JSON.stringify({timestamp:iso(at),type,payload})+'\n');
    row(item.startedAt,'session_meta',{id,parent_thread_id:'executor-qa',thread_source:'subagent',agent_path:item.path});
    row(item.startedAt,'event_msg',{type:'task_started',turn_id:'turn-'+id});
    row(item.completedAt,'event_msg',{type:'task_complete',turn_id:'turn-'+id,last_agent_message:'done'});
  }
  const source=path.join(root,'source.txt');fs.writeFileSync(source,'criterion\n');
  save(path.join(run,'contract.json'),{goal:'Close a lane',authorization:'Isolated test with cross-thread messages',
    criteria:[{id:'A1',requirement:'Close the lane',source:'source.txt:1',verify:'Inspect watcher state'}],sources:[{path:source,sha256:sha(source)}]});
  save(path.join(run,'binding.json'),{platform:'codex',projectRoot:root,allowedRoots:[root,run],supervisorId:'supervisor-qa',executorId:'executor-qa',
    callerTurnId:'supervisor-turn',contractSha256:sha(path.join(run,'contract.json')),dispatchAudit:{enabled:false},createdAt:iso(now-3600000)});
  save(path.join(run,'dispatch.json'),{executorId:'executor-qa',updatedAt:iso(now-60000),packages:{ready:[],inFlight,blocked:[],
    completed:[{id:'FIX'}],returned},acceptance:{revision:'A',items:[{id:'A1',status:'PASS'}]}});
  const resolved=closed?{close:{event:{id:'close',kind:'submission'},resolvedAt:iso(now),
    decision:{eventId:'close',disposition:'reply',reply:'A1 採認，收尾。',laneClose:{status:'closed',todo:[],handoffs:[],evidence:'讀過收尾紀錄'}}}}:undefined;
  save(path.join(run,'daemon-state.json'),{phase:'starting',cursor:null,seen:[],messages:[],pending:null,inflight:null,reads:0,starts:0,...(resolved?{resolved}:{})});
  const fixture=path.join(root,'mock.json'),sent=path.join(root,'sent.json');
  // The executor's closing turn ends without an event, as told after the close (suite-5 22:01:55).
  save(fixture,{supervisorId:'supervisor-qa',executorId:'executor-qa',finals:['收尾完成。']});
  const child=spawn(process.execPath,[path.join(CODEX,'native-watch.cjs'),run],{env:{...process.env,CODEX_HOME:home,OPENCODEX_HOME:path.join(home,'proxy'),
    CODEX_APP_TOOLS_SERVER_PATH:path.join(__dirname,'mock-codex-app-server.cjs'),MOCK_CODEX_FIXTURE:fixture,MOCK_CODEX_SENT:sent,
    CODEX_WATCH_IDLE_SLEEP_MS:'25',CODEX_SUPERVISOR_DECISION_POLL_MS:'25',CODEX_WAIT_MINUTE_MS:'60000'},stdio:['ignore','pipe','pipe']});
  let stderr='';child.stderr.on('data',chunk=>stderr+=chunk.toString());
  return {root,run,sent,child,stderr:()=>stderr};
}
async function stop(f){f.child.kill('SIGTERM');await new Promise(resolve=>f.child.exitCode!==null||f.child.signalCode?resolve():f.child.once('exit',resolve));fs.rmSync(f.root,{recursive:true,force:true});}
const calls=f=>fs.existsSync(f.sent+'.args.json')?read(f.sent+'.args.json'):[];
const continuations=f=>calls(f).filter(call=>String(call.prompt).includes('執行層續接'));
// Only whole lines count, as when the product reads row files (pace.cjs agentRun stops at the last newline): the watcher
// appends each row with its newline, so a file just created or a row still being written is not there yet.
const log=f=>{
  const file=path.join(f.run,'auto-continue.jsonl'),text=fs.existsSync(file)?fs.readFileSync(file,'utf8'):'';
  return text.slice(0,text.lastIndexOf('\n')+1).split('\n').filter(Boolean).map(line=>JSON.parse(line));
};
const receipts=f=>Object.values(read(path.join(f.run,'daemon-state.json')).executionWakeReceipts||{});
// The executor's closing turn is handled (recorded in a closed lane, a fixed reply in an open one). A continuation the
// watcher would send comes within a few idle passes of 25 ms, so a 1 s wait after it shows one that should not be there.
const closingTurnHandled=f=>log(f).some(row=>row.kind==='unmarked_final');
// suite-5: the subagent finished 15 s before the executor's own collect, which wrote collectedAt and integrated.
function collectedPackage(id,now=Date.now()){
  return {pkg:{id,handle:'agent:/root/pkg_'+id.toLowerCase(),integrated:true,collectedAt:iso(now-11*60000)},
    agent:{path:'/root/pkg_'+id.toLowerCase(),startedAt:now-20*60000,completedAt:now-11*60000-15000}};
}

test('codex: suite-5, after the lane closed, subagent results the executor collected itself wake nobody',async()=>{
  const sum=collectedPackage('SUM'),diff=collectedPackage('DIFF');
  const f=setup({closed:true,returned:[sum.pkg,diff.pkg],agents:[sum.agent,diff.agent]});
  try{
    await until(()=>closingTurnHandled(f));
    await delay(1000);
    assert.deepEqual(calls(f),[],'no continuation to the executor and no wake for the supervisor');
    assert.deepEqual(log(f).map(row=>[row.kind,row.sentTo,row.laneClosed]),[['unmarked_final','none',true]],
      'only the closing turn is recorded: the collected results are not news, so there is nothing to hold back');
    assert.deepEqual(receipts(f),[]);
  }finally{await stop(f);}
  assert.doesNotMatch(f.stderr(),/Error:|Delivery uncertain|protocol_error/);
});

test('codex: before the lane closes, a package the executor already collected gets no continuation either',async()=>{
  const sum=collectedPackage('SUM');
  const f=setup({closed:false,returned:[sum.pkg],agents:[sum.agent]});
  try{
    // The closing turn of an open lane still gets its fixed reply (auto-continue), as before.
    await until(()=>closingTurnHandled(f)&&calls(f).length>=1);
    await delay(1000);
    assert.deepEqual(continuations(f),[],'the collected result is not sent back as news');
    assert.deepEqual(log(f).map(row=>[row.kind,row.sentTo]),[['unmarked_final','executor']]);
  }finally{await stop(f);}
  assert.doesNotMatch(f.stderr(),/Error:|Delivery uncertain|protocol_error/);
});

test('codex: a finished subagent the executor has not collected still gets its continuation',async()=>{
  const now=Date.now();
  const f=setup({closed:false,inFlight:[{id:'WP',handle:'agent:/root/pkg_wp'}],agents:[{path:'/root/pkg_wp',startedAt:now-20*60000,completedAt:now-60000}]});
  try{
    // The mock records the message as it is sent; the watcher writes the receipt only after reading the delivery back.
    await settle(()=>continuations(f).length===1&&receipts(f).length===1);
    assert.equal(continuations(f).length,1);
    assert.deepEqual(receipts(f).map(row=>[row.packageId,String(row.deliveryKey).startsWith('continue-execution-')]),[['WP',true]]);
  }finally{await stop(f);}
  assert.doesNotMatch(f.stderr(),/Error:|Delivery uncertain|protocol_error/);
});

test('codex: after the lane closed, a result that is news is recorded once and not sent',async()=>{
  // LATE finished after the executor's collect, so it is news; the lane is closed, so it is only recorded.
  const now=Date.now();
  const f=setup({closed:true,returned:[{id:'LATE',handle:'agent:/root/pkg_late',integrated:true,collectedAt:iso(now-11*60000)}],
    agents:[{path:'/root/pkg_late',startedAt:now-20*60000,completedAt:now-5*60000}]});
  try{
    // The record's receipt is saved after its row; a continuation that should not go out shows up as a message instead.
    await settle(()=>closingTurnHandled(f)&&(receipts(f).length>0||calls(f).length>0));
    await delay(1000);
    assert.deepEqual(calls(f),[],'no continuation to the executor and no wake for the supervisor');
    assert.deepEqual(log(f).map(row=>[row.kind,row.sentTo,row.laneClosed]).sort(),[['execution_continue','none',true],['unmarked_final','none',true]],
      'one row for the held-back continuation, and the idle loop does not add one on every pass');
    assert.deepEqual(receipts(f).map(row=>[row.packageId,row.deliveryKey,row.laneClosed]),[['LATE',null,true]]);
  }finally{await stop(f);}
  assert.doesNotMatch(f.stderr(),/Error:|Delivery uncertain|protocol_error/);
});

test('watch-flow: laneClosed() is the state half of closed(), so the existing callers keep their answers',()=>{
  const flow=require(path.join(CODEX,'watch-flow.cjs'));
  assert.equal(fs.readFileSync(path.join(CODEX,'watch-flow.cjs'),'utf8'),fs.readFileSync(path.join(CLAUDE,'watch-flow.cjs'),'utf8'));
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'lane-closed-')),run=path.join(root,'run');fs.mkdirSync(run);
  try{
    const now=Date.now(),binding={dispatchAudit:{enabled:false}};
    save(path.join(run,'dispatch.json'),{updatedAt:iso(now-60000),packages:{ready:[],inFlight:[],blocked:[],completed:[{id:'FIX'}],returned:[]},
      acceptance:{revision:'A',items:[{id:'A1',status:'PASS'}]}});
    const state={resolved:{close:{event:{id:'close'},resolvedAt:iso(now),decision:{eventId:'close',disposition:'reply',reply:'收尾。',
      laneClose:{status:'closed',todo:[],handoffs:[],evidence:'讀過收尾紀錄'}}}}};
    assert.equal(flow.laneClosed(run,binding,state),true);
    assert.equal(flow.closed(run,binding,state,{kind:'progress'}),true);
    assert.equal(flow.closed(run,binding,state,{kind:'unmarked_final'}),true);
    assert.equal(flow.closed(run,binding,state,{kind:'waiting'}),false,'the event half still decides for event callers');
    assert.equal(flow.closed(run,binding,state,{kind:'progress',needsSupervisor:true}),false);
    for(const extra of [{pending:{id:'x'}},{progressWait:{event:{id:'w'}}},{eventQueue:[{id:'q'}]},{checkedWait:{id:'c'}}]){
      assert.equal(flow.laneClosed(run,binding,{...state,...extra}),false);
      assert.equal(flow.closed(run,binding,{...state,...extra},{kind:'progress'}),false);
    }
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

