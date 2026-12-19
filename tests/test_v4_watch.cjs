// Isolated real watcher processes, with transport fixtures only. No App, profile, account, push or launchd access.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync,spawn,spawnSync}=require('node:child_process');
const save=(file,data)=>fs.writeFileSync(file,JSON.stringify(data)+'\n');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const iso=t=>new Date(t).toISOString();
async function until(fn,errors=()=>'',ms=15000){
  const end=Date.now()+ms;
  while(Date.now()<end){try{if(fn())return;}catch{}await new Promise(resolve=>setTimeout(resolve,50));}
  throw Error('Timed out '+fn+' '+errors());
}
for(const desktop of [false,true]){
  const platform=desktop?'claude-code':'codex';
  const dir=path.resolve(__dirname,'..',desktop?'claude-code/.claude':'codex/.agents','skills/long-task-supervisor/scripts');
  const api=name=>require(path.join(dir,name+'.cjs'));
  const waitTool=path.resolve(dir,'../..',desktop?'long-task-orchestrator':'goal-orchestrator','scripts/resource-ledger.py');
  const script=path.join(dir,desktop?'claude-watch.cjs':'native-watch.cjs');
  function setup(t){
    const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'v4-watch-')),run=path.join(root,'run'),state=path.join(run,'daemon-state.json');
    fs.mkdirSync(run);
    const source=path.join(root,'qa.txt');fs.writeFileSync(source,'Read the watcher.\n');
    const executorId=crypto.randomUUID(),supervisorId=crypto.randomUUID();
    const executorLog=path.join(root,executorId+'.jsonl'),supervisorLog=path.join(root,supervisorId+'.jsonl');
    save(supervisorLog,{type:'user',sessionId:supervisorId,cwd:root,entrypoint:'claude-desktop'});
    save(executorLog,{type:'user',sessionId:executorId,cwd:root,entrypoint:'claude-desktop',message:{content:[{type:'text',text:'isolated'}]}});
    const contract=path.join(run,'contract.json'),prompt=path.join(run,'executor-prompt.txt');fs.writeFileSync(prompt,'isolated');
    save(contract,{goal:'Read the watcher',authorization:'Isolated local test',criteria:[{id:'A1',requirement:'Read the watcher',source:'qa.txt:1',verify:'Read'}],sources:[{path:source,sha256:sha(source)}]});
    const binding={platform,workflowRevision:4,workflowVersion:11,supervisorId,executorId,executorLog,supervisorLog,executorDesktopId:'local_'+executorId,
      callerTurnId:crypto.randomUUID(),contractSha256:sha(contract),promptSha256:sha(prompt),createdAt:iso(Date.now()),projectRoot:root,allowedRoots:[root],loginSites:[]};
    save(path.join(run,'binding.json'),binding);
    save(state,{phase:'starting',seen:[],pending:null,inflight:null,cursor:null,messages:[],starts:0,reads:0,executorOffset:fs.statSync(executorLog).size});
    const env={PATH:process.env.PATH,TMPDIR:os.tmpdir(),HOME:root,LONG_TASK_TELEMETRY_DIR:path.join(root,'metrics'),CODEX_SUPERVISOR_DECISION_POLL_MS:'100',OPENCODEX_OCX_BIN:path.join(root,'no-ocx'),LONG_TASK_HOME:path.join(root,'isolated'),LONG_TASK_NOTIFY_DISABLE:'1',CODEX_WATCH_IDLE_SLEEP_MS:'150',
      CLAUDE_SESSION_ID:supervisorId,CLAUDE_CONFIG_DIR:root,CLAUDE_WATCH_SETTLE_MS:'100',CODEX_HOME:root,CODEX_APP_TOOLS_SERVER_PATH:path.join(__dirname,'mock-codex-app-server.cjs'),
      MOCK_CODEX_FIXTURE:path.join(root,'mock.json'),MOCK_CODEX_SENT:path.join(root,'sent.json')};
    save(env.MOCK_CODEX_FIXTURE,{executorId,supervisorId,noTurn:true});
    let output='',children=[];
    const launch=(entry=script,args=[run],extra={})=>{
      const child=spawn(process.execPath,[entry,...args],{env:{...env,...extra},stdio:['ignore','pipe','pipe']});
      children.push(child);for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>output+=chunk);
      return child;
    };
    t.after(async()=>{
      for(const child of children)if(child.exitCode===null&&!child.signalCode)child.kill('SIGTERM');
      await until(()=>children.every(child=>child.exitCode!==null||child.signalCode),()=>output);
      fs.rmSync(root,{recursive:true,force:true});
    });
    return {root,run,state,binding,env,launch,output:()=>output};
  }
  test(platform+' #009 a repair cannot silence an unchecked smoke commit',t=>{
    const {run,binding}=setup(t),checks=api('segment-tests'),snapshot={packages:{inFlight:[{id:'WP-BASE-07',segment:'BASE'}]}};
    save(path.join(run,checks.DEPLOY),{deploy:{deferred:[]}});
    save(path.join(run,checks.RUNS),{lane:'main',segment:'BASE',commit:'6965b01c',id:'SMOKE-1',blocking:[]});
    for(const [commit,ok,expected] of [['6965b01d',true,1],['6965b01c',false,1],['6965b01c',true,0]]){
      save(path.join(run,checks.CHECKS),{commit,ok,segment:'BASE',lane:'main'});
      assert.equal(checks.auditIssues(run,binding,snapshot).filter(x=>x.kind==='smoke_ungated').length,expected);
    }
  });
  test(platform+' #053 #054 overlap counts once; silence and active output preserve both overdue tiers',t=>{
    const {binding,root}=setup(t),now=Date.now(),from=now-240000;
    const clock=api(desktop?'guard':'supervisor-clock'),pace=api('pace');
    const sleeps=[{from:iso(from+60000),to:iso(from+180000)},{from:iso(from-60000),to:iso(from+90000)},null];
    assert.equal(pace.sleptWithin(sleeps,from,now),180000);
    assert.equal(clock.awakeSince(desktop?sleeps:{sleeps},from,now),60000);
    assert.equal(clock.awakeSince(desktop?[]:{},from,now),240000);
    assert.deepEqual([1.49,1.5,3,1.5,1.5].map(ratio=>clock.overdueTier({ratio})),[null,1.5,3,1.5,1.5]);
    const id=crypto.randomUUID(),day=new Date(now),folder=desktop?path.join(root,binding.executorId,'subagents'):
      path.join(root,'sessions',String(day.getFullYear()),String(day.getMonth()+1).padStart(2,'0'),String(day.getDate()).padStart(2,'0'));
    fs.mkdirSync(folder,{recursive:true});
    const file=path.join(folder,'agent-'+id+'.jsonl');
    if(!desktop)save(file,{type:'session_meta',payload:{id,parent_thread_id:binding.executorId,thread_source:'subagent'}});
    for(const [id,delta,result] of [['a',1,false],['b',2,false],['a',3,true],['b',4,true]]){
      const row=desktop?{type:result?'user':'assistant',message:{id,usage:{output_tokens:50},content:[result?{type:'tool_result',tool_use_id:id}:{type:'tool_use',id}]}}:
        {type:'response_item',payload:{type:result?'function_call_output':'function_call',call_id:id}};
      fs.appendFileSync(file,JSON.stringify({...row,timestamp:iso(from+delta*1000)})+'\n');
    }
    if(!desktop)fs.appendFileSync(file,JSON.stringify({type:'event_msg',payload:{type:'token_count',info:{total_token_usage:{output_tokens:100}}}})+'\n');
    const before=process.env.CODEX_HOME;process.env.CODEX_HOME=root;
    try{
      const item=pace.inFlight(binding,{packages:{inFlight:[{id:'slow',handle:'agent:'+id,baseline:{startedAt:iso(from),minutes:1,toolMinutes:3}}]}},now).packages[0];
      assert.equal(item.observedToolMs,3000);assert.equal(item.estimatedToolMinutes,3);assert.equal(item.outputTokens,100);assert.equal(clock.overdueTier(item),3);
    }finally{if(before)process.env.CODEX_HOME=before;else delete process.env.CODEX_HOME;}
  });
  test(platform+' #032 a failed heartbeat preserves the last record and the only live watcher',async t=>{
    const {run,root,launch,output}=setup(t),fault=path.join(root,'fault'),inject=path.join(root,'fault.cjs');
    const target=path.join(run,desktop?'daemon-state.json':'runtime-state.json');
    fs.writeFileSync(inject,`const fs=require('node:fs'),rename=fs.renameSync;
      fs.renameSync=function(tmp,file){
        if(file===${JSON.stringify(target)}&&fs.existsSync(${JSON.stringify(fault)}))throw Object.assign(Error('ENOSPC test heartbeat'),{code:'ENOSPC'});
        return rename(tmp,file);
      };`);
    const entry=desktop?script:path.join(dir,'run-watch.cjs');
    const start=()=>launch(entry,[run],{NODE_OPTIONS:'--require='+inject,LONG_TASK_HEARTBEAT_MS:'150'});
    const first=start();
    await until(()=>fs.existsSync(path.join(run,'native-ready.json'))&&read(target).phase,output);
    const owner=()=>read(path.join(run,'watcher.lock')).pid;
    const pid=owner();fs.writeFileSync(fault,'armed');
    fs.appendFileSync(path.join(root,'touch'),'wake');
    await until(()=>output().includes('ENOSPC test heartbeat'),output);
    const preserved=fs.readFileSync(target,'utf8');
    const second=start();await until(()=>second.exitCode!==null,output);
    assert.equal(owner(),pid);assert.equal(fs.readFileSync(target,'utf8'),preserved);
    assert.equal(first.exitCode,null);
    fs.unlinkSync(fault);fs.appendFileSync(path.join(root,'touch'),'wake');
    await until(()=>read(target).heartbeatFault?.code==='ENOSPC',output);
    assert.equal(owner(),pid);if(!desktop)assert.equal(read(target).launches.length,1);
  });
  test(platform+' #056 ledger start binds one actual child and timeout is never completion success',async t=>{
    const {root,env,output}=setup(t),ledger=path.join(root,'resources.json');
    execFileSync('python3',[waitTool,'start','--ledger',ledger,'--wp','main','--','python3',waitTool,'wait','--timeout','1s','--interval','1s','--','false'],{env,timeout:10000});
    const resource=()=>read(ledger).resources[0];
    await until(()=>resource()?.stopped_at,output);
    assert.equal(resource().wait.timeoutSeconds,1);assert.equal(resource().wait.result,'timeout');
    assert.equal(Date.parse(resource().wait.deadline)-Date.parse(resource().wait.startedAt),1000);
  });
  test(platform+' #055 independent guard retains an outage across push, all-down, pause and lost receipt',async t=>{
    const {run,env,binding,launch,output,state}=setup(t);
    const lost=path.join(run,'lanes','WEB'),file=path.join(lost,'watch-incidents.json');
    fs.mkdirSync(path.join(lost,'notifications'),{recursive:true});
    save(path.join(run,'lanes.json'),{limit:2,lanes:[{id:'WEB',run:lost,executorId:'other'}]});
    save(path.join(lost,'binding.json'),{...binding,lane:{id:'WEB',task:run},executorId:'other'});
    const pid=Number(execFileSync(process.execPath,['-e','console.log(process.pid)'],{encoding:'utf8'})),at=Date.now()-12*60000;
    save(path.join(lost,'daemon-state.json'),{phase:'watching',pid,updatedAt:iso(at),appHealth:{lastOkAt:iso(at)}});
    save(path.join(lost,'runtime-state.json'),{pid,heartbeatAt:iso(at-3600000)});
    save(path.join(lost,'notifications','outage-'+at+'.json'),{ok:true,at:iso(at+11*60000)});
    const guard=(...args)=>JSON.parse(execFileSync(process.execPath,[path.join(dir,'watch-guard.cjs'),...args],{env,encoding:'utf8'}));
    guard('register',lost);guard('check');guard('check');
    const event=()=>read(file).events[0];assert.equal(read(file).events.length,1);assert.ok(event().pendingAt);assert.ok(!event().receivedAt);
    const pause=path.join(run,'PAUSED.json');save(pause,{});
    assert.equal(api('watch-incidents').claim(run,binding),undefined);
    fs.unlinkSync(pause);
    const gate=path.join(run,'gate');
    save(env.MOCK_CODEX_FIXTURE,{executorId:binding.executorId,supervisorId:binding.supervisorId,noTurn:true,receiptGate:gate});
    launch();await until(()=>event().attemptedAt,output);assert.ok(!event().receivedAt);
    if(desktop){
      await until(()=>output().includes('LONG_TASK_WAKE'),output);assert.equal(read(state).pending.id,event().id);
      const argv=[path.join(dir,'supervise.cjs'),'context',run,event().id];
      assert.notEqual(spawnSync(process.execPath,argv,{env:{...env,CLAUDE_SESSION_ID:'wrong'}}).status,0);
      assert.ok(!event().receivedAt);execFileSync(process.execPath,argv,{env});
      execFileSync(process.execPath,[path.join(dir,'telemetry.cjs'),'collect','--run',run],{env,timeout:15000});
    }else{
      await until(()=>event().acceptedAt,output);
      await new Promise(resolve=>setTimeout(resolve,500));
      assert.equal(read(env.MOCK_CODEX_SENT).filter(x=>x.includes(event().id)).length,1);
      fs.writeFileSync(gate,'ok');
    }
    await until(()=>event().receivedAt,output);
    assert.ok(!event().closedAt);assert.equal(event().owner.run,run);
  });
  test(platform+' #056 a 180 minute check has one deadline, 120 + 60, and can finish early',async t=>{
    const {run,root,env,binding,state,launch,output}=setup(t);
    const ledger=path.join(root,'wait.json'),gate=path.join(root,'ready');
    const args=[waitTool,'wait','--receipt',ledger,'--timeout','180m','--interval','1s','--','test','-f',gate];
    const waiting=spawn('python3',args,{env,stdio:'ignore'});
    t.after(()=>waiting.kill('SIGTERM'));
    await until(()=>read(ledger).resources[0].wait,output);
    assert.equal(spawnSync('python3',args,{env,timeout:3000}).status,2);
    const row=read(ledger).resources[0],event={kind:'waiting',nextAction:'Read result',waitMinutes:180,waitFor:[{ledger,id:row.id}]};
    const reports=api('wait-report'),wake=api('execution-wake'),inspect=()=>wake.inspect(binding,{event},null);
    const plan=reports.plan(binding,event,inspect()),wait={event,report:plan};
    assert.equal(plan.waitMinutes,120);assert.equal(reports.advance(run,wait,inspect(),plan.until),true);
    assert.equal(wait.report.waitMinutes,60);assert.equal(wait.report.until,Date.parse(row.wait.deadline));
    assert.equal(reports.plan(binding,event,inspect(),plan.until+60000).until,wait.report.until);
    assert.equal(reports.advance(run,wait,inspect(),wait.report.until),true);assert.equal(wait.diagnose,true);
    if(desktop){
      const input=path.join(root,'input.json');save(input,event);
      const register=JSON.parse(execFileSync(process.execPath,[path.join(dir,'execution-watch.cjs'),'register',run,input],
        {env:{...env,CLAUDE_SESSION_ID:binding.executorId},encoding:'utf8'}));
      assert.equal(register.event.waitMinutes,120);
      fs.appendFileSync(binding.executorLog,JSON.stringify({type:'assistant',uuid:crypto.randomUUID(),message:{id:crypto.randomUUID(),
        content:[{type:'text',text:'LONG_TASK_EVENT '+JSON.stringify(register.event)}],stop_reason:'end_turn'}})+'\n');
    }else save(env.MOCK_CODEX_FIXTURE,{executorId:binding.executorId,supervisorId:binding.supervisorId,final:'LONG_TASK_EVENT '+JSON.stringify(event)});
    launch();await until(()=>read(state).pending,output);
    const pending=read(state).pending;
    assert.equal(pending.kind,'waiting',JSON.stringify(pending));assert.equal(pending.waitMinutes,120);assert.equal(pending.resourceWait.deadline,row.wait.deadline);
    if(desktop)launch(path.join(dir,'execution-watch.cjs'),['watch',run],{CLAUDE_SESSION_ID:binding.executorId});
    fs.writeFileSync(gate,'done');await until(()=>waiting.exitCode===0,output);
    assert.equal(inspect().ready.length,1);
    await until(()=>desktop?output().includes('LONG_TASK_EXECUTION_RESUME:'):read(env.MOCK_CODEX_SENT).some(x=>x.includes('執行層續接')),output);
    assert.equal(read(ledger).resources[0].wait.deadline,row.wait.deadline);
  });
}
