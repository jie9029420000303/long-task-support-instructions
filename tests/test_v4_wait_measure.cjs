// Wait measurement from the entries that change seats and prerequisites (third-round review r3_parallel, block 4 and note 4).
// Isolated CLI replay and retained-fact projections. Synthetic native log envelopes stand in for subagents and never
// count as a live platform run.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process'),crypto=require('node:crypto'),os=require('node:os');
const boundTranscripts=require('./fixtures/bound-transcripts.cjs');
const hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const write=(file,value)=>{fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));return file;};
const read=f=>JSON.parse(fs.readFileSync(f));
const lines=f=>fs.readFileSync(f,'utf8').trim().split('\n').map(l=>JSON.parse(l));
const time=()=>new Date().toISOString();
const stamp=n=>new Date(Date.UTC(2026,11,10)+n*1000).toISOString();
for(const [platform,dir] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',dir,'skills/long-task-supervisor/scripts');
  const {report}=require(path.join(scripts,'telemetry-report.cjs'));
  const identity=id=>platform==='codex'?{CODEX_THREAD_ID:id,CODEX_SESSION_ID:id}:{CLAUDE_SESSION_ID:id};
  // Without these splits a seat held by a reservation read as an idle seat, a package waiting for an action receipt
  // read as an unknown or seat wait, and dispatchWait began at the last snapshot before reserve.
  test(platform+' a reservation holds its seat, a missing prerequisite stays external on a full machine, and dispatchWait starts when a package could first start',()=>{
    const events=[];
    const add=(n,kind,pkg,extra={})=>events.push({kind,at:stamp(n),id:String(events.length),task:'task',platform,version:'v',contract:'A',lane:'dev',...(pkg?{pkg}:{}),...extra});
    const line=(n,fields)=>add(n,'dispatch',null,{inFlight:[],blocked:[],...fields});
    line(0,{ready:['A','B','C'],eligible:['A','B'],free:1,blockedKinds:{C:'dependency'}});
    add(2,'reserved','A',{attempt:'a1'});
    line(2,{ready:['A','B','C'],eligible:['B'],free:0,blockedKinds:{A:'reserved',C:'dependency'}});
    add(3,'launched','A',{attempt:'a1'});add(4,'started','A',{attempt:'a1'});
    line(4,{ready:['B','C'],inFlight:['A'],eligible:['B'],free:0,blockedKinds:{C:'dependency'}});
    // readyAt is the last snapshot before a reservation, here written while C still lacked its prerequisite.
    add(4,'ready','C',{attempt:'c1'});
    line(6,{ready:['B','C'],inFlight:['A'],eligible:['B','C'],free:0});
    add(7,'collected','A',{attempt:'a1'});
    line(7,{ready:['B','C'],eligible:['B','C'],free:1});
    add(9,'reserved','B',{attempt:'b1'});
    line(9,{ready:['B','C'],eligible:['C'],free:0,blockedKinds:{B:'reserved'}});
    add(10,'cancelled','B',{attempt:'b1'});
    line(10,{ready:['B','C'],eligible:['B','C'],free:1});
    add(11,'reserved','C',{attempt:'c1'});add(11,'launched','C',{attempt:'c1'});
    line(11,{ready:['B','C'],eligible:['B'],free:0,blockedKinds:{C:'reserved'}});
    // The mainline takes B itself, so B leaves the lists without a permit.
    line(12,{ready:['C'],inFlight:['B'],eligible:[],free:0,blockedKinds:{C:'reserved'}});
    const task=report({events},{until:stamp(13)}).tasks[0];
    const stages=pkg=>Object.fromEntries(Object.entries(task.packages.find(p=>p.pkg===pkg).summary.stages)
      .filter(([,v])=>v.durationMs!=null).map(([k,v])=>[k,v.durationMs]));
    assert.deepEqual(stages('A'),{dispatchWait:3000,launchWait:1000,execution:3000,idle:2000});
    assert.deepEqual(stages('B'),{dispatchWait:12000,resource:6000,idle:5000});
    assert.deepEqual(stages('C'),{dispatchWait:5000,launchWait:2000,external:6000,resource:2000,idle:3000});
    // Each interval names the event that opened it.
    const opened=(pkg,stage)=>task.intervals.filter(s=>s.pkg===pkg&&s.stage===stage).map(s=>events[s.source].at);
    assert.ok(task.intervals.every(s=>events[s.source]?.id===s.source));
    assert.deepEqual(opened('C','external'),[stamp(0)]);
    assert.deepEqual(opened('B','resource'),[stamp(2),stamp(11)]);
    assert.deepEqual(opened('C','dispatchWait'),[stamp(6)]);
  });
  function fixture(t,cap){
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'wait-measure-'))),f=(...n)=>path.join(root,...n);
    t.after(()=>{fs.rmSync(root,{recursive:true,force:true});fs.rmSync(root+'-archive',{recursive:true,force:true});});
    fs.mkdirSync(f('wp'));fs.mkdirSync(f('work'));
    // The archive must sit outside the task folder.
    const env={...process.env,CODEX_HOME:root,CLAUDE_CONFIG_DIR:root,HOME:root,LONG_TASK_HOME:root,LONG_TASK_TELEMETRY_DIR:root+'-archive'};
    for(const key of ['CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID'])delete env[key];
    const versionFile=write(f('work','input'),'version for isolated preparation'),sha256=hash(versionFile),commit='sha256:'+sha256;
    // The executor's log is named the way Claude Code names a transcript, so the measurement finds it (group 24).
    const executorId=crypto.randomUUID();
    const binding={executorId,supervisorId:crypto.randomUUID(),platform,workflowVersion:11,workflowRevision:4,createdAt:time(),
      allowedRoots:[root],projectRoot:root,dispatchAudit:{enabled:true},executorLog:f(executorId+'.jsonl'),expertDesk:{id:'desk',authorization:'allow'}};
    const source=write(f('spec-source.txt'),'isolated fixture source');
    write(f('contract.json'),{goal:'isolated wait fixture',authorization:'isolated sandbox only',sources:[{path:source,sha256:hash(source)}],
      criteria:[{id:'ART-1',requirement:'fixture ART-1',source,verify:'read original'}]});
    binding.contractSha256=hash(f('contract.json'));write(f('binding.json'),binding);
    write(f('daemon-state.json'),{phase:'watching'});
    write(f(executorId+'.jsonl'),JSON.stringify({type:'assistant',timestamp:time(),message:{model:'claude-opus-4-6'}})+'\n');
    boundTranscripts(platform,env,[binding.supervisorId,executorId]);
    write(f('base.json'),{capacity:{verified:cap,evidence:[versionFile]},acceptance:{revision:commit,items:[{id:'ART-1',status:'PENDING',evidence:[source]}]}});
    const status={purpose:'work',environment:'local',versionFile};
    const action=(n,requires=[])=>({id:'op'+n,kind:'develop',criteria:['ART-1'],requires,authorization:'isolated',commit,
      scope:{inputs:[{path:versionFile,sha256}],outputs:[f('WP-'+n+'.out')],environment:'local',workspace:f('work'),editable:[],exclusiveResources:[]}});
    // WP-70 needs the registered receipt of 69's action before it can start.
    const segments=require(path.join(scripts,'segments.cjs')).validate({segments:[{id:'ART',criteria:['ART-1'],actions:[action(68),action(69),action(70,['ART/op69'])]}]},['ART-1']);
    write(f('segments.json'),{schemaVersion:1,updatedAt:time(),segments});
    const spec={rules:'fixture',inputFormat:'text',forbidden:'writes',exceptions:'report',stops:[],protectSensitive:true};
    for(const n of [68,69,70])write(f('wp','WP-'+n+'.md'),['[工作包] id=WP-'+n+'；依賴：無','[狀態] '+JSON.stringify({list:'ready',...status}),
      '[區段] ART','[區段動作] op'+n,'[驗收條目] ART-1','[工作區]','path: '+f('work'),'worktree: temp','base: '+commit,
      '[可修改範圍] 無','[共用資源] 無','[驗證規格] '+JSON.stringify(spec),''].join('\n'));
    const exec=(script,args)=>spawnSync(process.execPath,[path.join(scripts,script),...args],{env:{...env,...identity(binding.executorId)},cwd:root,encoding:'utf8',timeout:30000});
    function dispatch(command,...args){
      const r=exec('dispatch.cjs',[command,root,...(['from-wp','reserve','launch','mark','collect'].includes(command)?[root]:[]),...args]);
      assert.equal(r.status,0,command+' '+r.stderr);
      return JSON.parse(r.stdout);
    }
    // A subagent whose first call reads back the permit, as both platform logs record it.
    function agent(id,attempt,proofCommand){
      const codex=platform==='codex',d=new Date(),agentId=crypto.randomUUID(),turn=crypto.randomUUID();
      const folder=codex?f('sessions',String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')):f(binding.executorId,'subagents');
      fs.mkdirSync(folder,{recursive:true});
      const file=path.join(folder,(codex?'rollout-':'agent-')+agentId+'.jsonl');
      const event=(type,data)=>fs.appendFileSync(file,JSON.stringify({timestamp:time(),type,...(codex?{payload:data}:{uuid:turn,message:data})})+'\n');
      if(codex){
        event('session_meta',{thread_source:'subagent',session_id:binding.executorId,id:agentId});
        event('event_msg',{type:'task_started',turn_id:turn});event('turn_context',{model:'isolated'});
        event('event_msg',{type:'user_message',message:'工作包 '+id});
        event('response_item',{type:'function_call',name:'exec_command',call_id:'c-'+turn,arguments:proofCommand});
      }else{
        event('user',{content:'工作包 '+id});
        event('assistant',{model:'isolated',content:[{type:'tool_use',name:'Bash',id:'c-'+turn,input:{command:proofCommand}}]});
      }
      const proof=spawnSync(process.execPath,[path.join(scripts,'action-proof.cjs'),root,attempt],{env,cwd:f('work'),encoding:'utf8',timeout:10000});
      assert.equal(proof.status,0,proof.stderr);
      if(codex)event('response_item',{type:'function_call_output',call_id:'c-'+turn,output:proof.stdout});
      else event('user',{content:[{type:'tool_result',tool_use_id:'c-'+turn,content:proof.stdout}]});
      return agentId;
    }
    function start(id){
      const attempt=dispatch('reserve',id,JSON.stringify(status)).attemptId;
      const agentId=agent(id,attempt,dispatch('launch',id,attempt).proofCommand);
      dispatch('mark',id,JSON.stringify({...status,list:'inFlight',handle:'agent:'+agentId,attemptId:attempt}));
      return attempt;
    }
    function collect(id,attempt){
      const out=write(f(id+'.out'),'delivered '+id);
      dispatch('collect',id,write(f('r-'+id+'.json'),{attemptId:attempt,status:{list:'returned',evidence:[out],resultEvidence:[out]},verdict:{kind:'adopt'},findings:[],acceptance:[]}));
    }
    return {root,f,binding,status,commit,exec,dispatch,start,collect,history:()=>lines(f('dispatch-history.jsonl'))};
  }
  // Each fact is written where it happens. Reserve, a registered action receipt and a cancellation each leave the
  // plan they changed, so the report times every wait from the event that started it.
  test(platform+' reserve, an action receipt and a cancellation each leave the plan they changed, and the report times waits from them',t=>{
    const x=fixture(t,1);
    x.dispatch('from-wp','--base',x.f('base.json'));
    const [first]=x.history();
    const a68=x.start('WP-68');
    // The only seat is held by a reservation that has not launched. 69 waits for that seat, 70 for 69's receipt.
    const held=x.history()[1];
    assert.equal(held.entry,'dispatch.cjs');assert.equal(held.free,0);assert.deepEqual(held.eligible,['WP-69']);
    assert.equal(held.blockedKinds['WP-68'],'reserved');assert.equal(held.blockedKinds['WP-70'],'dependency');
    assert.match(held.blockedReasons['WP-70'],/ART\/op69/);
    x.collect('WP-68',a68);
    const a69=x.start('WP-69');x.collect('WP-69',a69);
    const receipt=write(x.f('rc69.json'),{action:'ART/op69',attemptId:a69,commit:x.commit,evidence:[x.f('WP-69.out')]});
    const registration=x.exec('supervise.cjs',['segment-action',x.root,receipt]);
    assert.equal(registration.status,0,registration.stderr);
    const registered=x.history().at(-1);
    assert.equal(registered.entry,'supervise.cjs');assert.equal(registered.free,1);assert.deepEqual(registered.eligible,['WP-70']);
    assert.equal(registered.blockedKinds['WP-70'],undefined);
    const a70=x.dispatch('reserve','WP-70',JSON.stringify(x.status)).attemptId;
    x.dispatch('cancel-reservation','WP-70',a70);
    const released=x.history().at(-1);
    assert.equal(released.entry,'dispatch.cjs');assert.equal(released.free,1);assert.deepEqual(released.eligible,['WP-70']);
    // A line never carries the placeholder handle of an unregistered reservation.
    assert.ok(x.history().every(l=>l.inFlight.every(i=>!String(i.handle).startsWith('reservation:'))));
    const telemetry=command=>{const r=x.exec('telemetry.cjs',[command,'--run',x.root]);assert.equal(r.status,0,command+' '+r.stderr);return JSON.parse(r.stdout);};
    assert.equal(telemetry('verify').ok,true);
    const events=new Map(telemetry('read').events.map(e=>[e.id,e])),task=telemetry('report').tasks[0];
    const rows=read(x.f('action-reservations.json')),row=id=>rows.find(r=>r.id===id);
    // Parts cut at a version boundary are joined back into one wait.
    const spans=(pkg,stage)=>task.intervals.filter(s=>s.pkg===pkg&&s.stage===stage).sort((a,b)=>Date.parse(a.from)-Date.parse(b.from))
      .reduce((out,s)=>{const last=out.at(-1);if(last?.until===s.from)last.until=s.until;else out.push({...s});return out;},[]);
    const ms=list=>list.reduce((n,s)=>n+Date.parse(s.until)-Date.parse(s.from),0);
    assert.ok(task.intervals.every(s=>events.has(s.source)),'every interval names the event that opened it');
    assert.equal(spans('WP-68','idle')[0].until,row('WP-68').reservedAt);
    // 69 waited for the seat from 68's reservation, before 68's permit and start.
    assert.equal(spans('WP-69','resource')[0].from,held.at);
    assert.ok(Date.parse(held.at)<Date.parse(row('WP-68').launchedAt));
    // 70 waited for 69's receipt as an external wait, also while the only seat was taken, until the registration line.
    assert.equal(ms(spans('WP-70','external')),Date.parse(registered.at)-Date.parse(first.at));
    assert.deepEqual([...spans('WP-70','resource'),...spans('WP-70','unknownWait')],[]);
    const idle=spans('WP-70','idle');
    assert.equal(idle[0].from,registered.at);assert.equal(events.get(idle[0].source).at,registered.at);
    // dispatchWait runs from the first line on which a package could start.
    const wait69=spans('WP-69','dispatchWait'),wait70=spans('WP-70','dispatchWait');
    assert.equal(wait69[0].from,first.at);assert.equal(wait69[0].until,row('WP-69').launchedAt);
    assert.equal(wait70[0].from,registered.at);assert.equal(wait70[0].until,row('WP-70').cancelledAt);
    assert.equal(wait70[1].from,released.at);assert.equal(wait70[1].open,true);
  });
  // The hook runs after the durable write. A torn last line left by an interrupted writer must not swallow the next
  // record or stop the measurement. Every record starts on a line of its own, the torn rest is reported with its line
  // number, and deleting just that line lets the cleanup check pass (r4_measure 1). Until 2026-12-18 the hook skipped
  // its line, and the next snapshot write merged with the torn rest into one line that no repair could clear.
  test(platform+' a torn last line never swallows the next record, and deleting just that line passes the cleanup check',t=>{
    const x=fixture(t,1),file=x.f('dispatch-history.jsonl');
    x.dispatch('from-wp','--base',x.f('base.json'));
    const before=fs.readFileSync(file,'utf8'),unfinished=before.trim().split('\n')[0].slice(0,40),torn=before.split('\n').length;
    fs.appendFileSync(file,unfinished);
    const attempt=x.dispatch('reserve','WP-68',JSON.stringify(x.status)).attemptId;
    assert.ok(read(x.f('action-reservations.json')).some(r=>r.attemptId===attempt&&r.reservedAt));
    const after=fs.readFileSync(file,'utf8').slice(before.length).split('\n');
    assert.equal(after[0],unfinished,'the torn rest stays as it was, on a line of its own');
    const added=JSON.parse(after.at(-2));
    assert.equal(added.entry,'dispatch.cjs');assert.equal(added.blockedKinds['WP-68'],'reserved');
    assert.ok(!fs.existsSync(x.f('telemetry-retry.jsonl')),'the hook wrote its line, so nothing is left to fill in');
    const cleanup=()=>x.exec('telemetry.cjs',['verify','--run',x.root,'--before-cleanup']);
    const refused=cleanup();
    assert.equal(refused.status,1);
    assert.match(refused.stderr,new RegExp('dispatch-history\\.jsonl 第 '+torn+' 行不是完整的紀錄'));
    // Do what the message says: delete just that line.
    const rows=fs.readFileSync(file,'utf8').split('\n');rows.splice(torn-1,1);fs.writeFileSync(file,rows.join('\n'));
    const passed=cleanup();
    assert.equal(passed.status,0,passed.stderr);
    x.dispatch('launch','WP-68',attempt);
    const last=x.history().at(-1);
    assert.equal(last.entry,'dispatch.cjs');assert.equal(last.free,0);assert.equal(last.blockedKinds['WP-68'],'reserved');
  });
  test(platform+' a run before V4 keeps its dispatch-history line and gets no measurement lines',t=>{
    const x=fixture(t,2);
    delete x.binding.workflowRevision;write(x.f('binding.json'),x.binding);
    x.dispatch('from-wp','--base',x.f('base.json'));x.dispatch('from-wp');
    const rows=x.history(),legacy=['at','writer','planningRevision','activity','capacity','ready','inFlight','blocked','openCriteria'];
    assert.equal(rows.length,2);
    for(const row of rows)assert.deepEqual(Object.keys(row),legacy.filter(k=>k in row));
  });
  // /root ruled on 2026-12-18 that the line end fix holds for runs before V4 as well. v1.33.0 appended the next snapshot
  // line straight onto a torn rest, so the two made one line that no reader could parse, and deleting that line lost the
  // new snapshot with it. The next line now starts a line of its own, the torn rest keeps its line, and the run still
  // gets no measurement file.
  test(platform+' a run before V4 starts its next dispatch-history line on a line of its own after an interrupted write',t=>{
    const x=fixture(t,2),file=x.f('dispatch-history.jsonl');
    delete x.binding.workflowRevision;write(x.f('binding.json'),x.binding);
    x.dispatch('from-wp','--base',x.f('base.json'));
    const before=fs.readFileSync(file,'utf8'),unfinished=before.slice(0,40),folder=fs.readdirSync(x.root).sort();
    fs.appendFileSync(file,unfinished);
    x.dispatch('from-wp');
    const after=fs.readFileSync(file,'utf8').slice(before.length).split('\n');
    assert.equal(after[0],unfinished,'the torn rest stays as it was, on a line of its own');
    const legacy=['at','writer','planningRevision','activity','capacity','ready','inFlight','blocked','openCriteria'],added=JSON.parse(after[1]);
    assert.deepEqual(Object.keys(added),legacy.filter(k=>k in added),'the new line is the snapshot line v1.33.0 writes');
    assert.deepEqual(after.slice(2),[''],'one line for the one snapshot');
    assert.deepEqual(fs.readdirSync(x.root).sort(),folder,'no measurement file appears');
    // Deleting the torn line, the one line a reader stops at, leaves both snapshot lines readable.
    fs.writeFileSync(file,before+after.slice(1).join('\n'));
    assert.equal(x.history().length,2);
  });
  // r4_parallel 19-2 part 3. A package blocked for its own reason keeps that reason in the measurement line while its
  // action check fails as well. Until 2026-12-18 the check's kind replaced it, so a wait for Jay read as a missing
  // prerequisite and the report put the wait in the wrong class.
  test(platform+' a package blocked for its own reason keeps it in the measurement line while its action check also fails',t=>{
    const x=fixture(t,1),wp=x.f('wp','WP-70.md');
    // WP-70 waits for Jay and also lacks the registered receipt of 69's action.
    fs.writeFileSync(wp,fs.readFileSync(wp,'utf8').replace(/^\[狀態\] .*$/m,()=>'[狀態] '+JSON.stringify({list:'blocked',kind:'user',...x.status,
      evidence:[x.f('spec-source.txt')]})));
    x.dispatch('from-wp','--base',x.f('base.json'));
    const [line]=x.history();
    assert.equal(line.blockedKinds['WP-70'],'user');
    const r=x.exec('telemetry.cjs',['report','--run',x.root]);
    assert.equal(r.status,0,r.stderr);
    const task=JSON.parse(r.stdout).tasks[0];
    assert.deepEqual(task.intervals.filter(s=>s.pkg==='WP-70').map(s=>s.stage),['external']);
  });
}
