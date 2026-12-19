'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const read=p=>JSON.parse(fs.readFileSync(p));
const write=(p,x)=>{fs.writeFileSync(p,JSON.stringify(x));return p;};
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const empty=()=>({inFlight:[],blocked:[],completed:[],ready:[],returned:[]});
for(const side of ['codex/.agents','claude-code/.claude']){
  const scripts=path.resolve(__dirname,'..',side,'skills/long-task-supervisor/scripts'),codex=side.startsWith('codex');
  const mod=n=>require(path.join(scripts,n+'.cjs'));
  const lanes=mod('lanes'),schedule=mod('lane-schedule'),coord=mod('lane-coordination'),wait=mod('checked-wait');
  function fixture(t){
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v4-lanes-')));
    const home=process.env.CODEX_HOME;
    process.env.CODEX_HOME=root;
    t.after(()=>{fs.rmSync(root,{recursive:true,force:true});if(home)process.env.CODEX_HOME=home;else delete process.env.CODEX_HOME;});
    const file=(name,data)=>write(path.join(root,name),data);
    const commit='a'.repeat(40),source=file('requirements','Local delivery');
    const table=['HOST','READ','DOC','SCM'].map(id=>({id,criteria:[id],dependsOn:[],...(['HOST','READ'].includes(id)?{lane:id}:{})}));
    const contract=file('contract.json',{goal:'Deliver verified inputs to downstream users',authorization:'local only',sources:[{path:source,sha256:sha(source)}],
      criteria:table.map(({id})=>({id,requirement:'verify '+id,source,verify:'read exact file'}))});
    const binding={executorId:'integration',executorLog:file('executor.jsonl',{}),platform:codex?'codex':'claude-code',projectRoot:root,supervisorId:'boss',supervisorDesktopId:'desktop-boss',
      allowedRoots:[root],contractSha256:sha(contract),workflowRevision:4,workflowVersion:11};
    file('binding.json',binding);file('segments.json',{segments:table});
    const snapshot={activity:'waiting',packages:empty(),capacity:{verified:3}};
    file('dispatch.json',snapshot);file('daemon-state.json',{phase:'watching'});
    const lines=table.filter(s=>s.lane).map(({id})=>{
      const run=path.join(root,'lanes',id),executorId='executor-'+id;
      fs.mkdirSync(run,{recursive:true});fs.copyFileSync(contract,path.join(run,'contract.json'));
      write(path.join(run,'binding.json'),{...binding,executorId,lane:{id,task:root,integratorId:binding.executorId}});
      write(path.join(run,'daemon-state.json'),{phase:'watching'});
      write(path.join(run,'dispatch.json'),snapshot);
      return {run,id,executorId,executorDesktopId:'desktop-'+id};
    });
    const reg={limit:3,lanes:lines,confirmations:[]};file('lanes.json',reg);
    function call(run,command,args,err,actor=read(path.join(run,'binding.json')).executorId){
      const delivery=command.startsWith('d:');
      const result=spawnSync(process.execPath,[path.join(scripts,delivery?'lane-delivery.cjs':'supervise.cjs'),delivery?command.slice(2):command,run,file('request.json',args)],{
        cwd:root,encoding:'utf8',timeout:10000,env:{HOME:root,PATH:process.env.PATH,TMPDIR:os.tmpdir(),CODEX_HOME:root,CLAUDE_CONFIG_DIR:root,CODEX_THREAD_ID:actor,CLAUDE_SESSION_ID:actor}});
      if(err){assert.notEqual(result.status,0);assert.match(result.stderr,err);return;}
      assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);
    }
    return {root,file,commit,call,reg,table,binding,snapshot,host:lines[0].run,reader:lines[1].run};
  }
  test(side+' #029 same bytes and destination have one owner, receipt and takeover are separate',t=>{
    const {root,file,commit,call,host,reader}=fixture(t);
    const send={operation:'handoff',owner:'READ',criterionId:'HOST',commit,evidence:[file('api','contract body')],reason:'Verify interface'};
    const {key}=call(root,'cross-lane',send);
    assert.equal(call(root,'cross-lane',send).key,key);
    assert.equal(schedule.messages(root,[]).filter(m=>m.id==='READ').length,1);
    const step=(operation,changes={})=>({operation,key,commit,evidence:[file(operation,operation)],...changes});
    call(reader,'cross-lane',step('take'),/依序/);
    call(host,'cross-lane',step('receive'),/原收件線/);
    call(reader,'cross-lane',step('receive',{commit:'stale'}),/版本/);
    assert.equal(call(reader,'cross-lane',step('receive')).state,'received');
    file('PAUSED.json',{});call(reader,'cross-lane',step('take'),/暫停/);fs.unlinkSync(path.join(root,'PAUSED.json'));
    assert.equal(call(reader,'cross-lane',step('take')).state,'taken');
    assert.equal(call(reader,'cross-lane',step('complete')).state,'closed');
    assert.equal(call(reader,'cross-lane',step('complete')).updates.length,3);
    assert.deepEqual(coord.open(root),[]);
    const relay=call(host,'cross-lane',send);
    assert.equal(relay.state,'needsSupervisor');
    assert.deepEqual(schedule.messages(root,[]).map(m=>m.id),['supervisor']);
    const permit=step('relay',{key:relay.key});
    call(host,'cross-lane',permit,/監督/);
    assert.equal(call(root,'cross-lane',permit,null,'boss').state,'assigned');
    file('api','changed');
    call(reader,'cross-lane',step('receive',{key:relay.key}),/原件/);
    const replace={...send,replaces:relay.key,commit:'replacement'};
    call(host,'cross-lane',replace,/監督/);
    const next=call(host,'cross-lane',replace,null,'boss');
    assert.ok(coord.open(root).some(r=>r.key===next.key));
    assert.ok(!coord.open(root).some(r=>r.key===relay.key));
  });
  test(side+' #015 #050 #051 full seats and delayed test results do not start a second executor',t=>{
    const {root,file,commit,call,host,table}=fixture(t);
    const s=table[0];
    s.actions=[{id:'shared',criteria:['HOST'],kind:'sharedTest',authorization:'local test',requires:[]}];
    const extra=table[2];
    extra.actions=[{id:'prep',criteria:['DOC'],kind:'develop',authorization:'local only',requires:[],commit,
      scope:{environment:'local',workspace:root,editable:[],exclusiveResources:[],inputs:[],outputs:[path.join(root,'result')]}}];
    file('segments.json',{segments:table});
    const b=call(host,'d:open',{segment:'HOST',branch:'HOST',commit,criteria:['HOST']});
    const q=call(host,'d:shared',{id:b.id,criterion:'HOST',environment:'device',expectedEvidence:'readback',reason:'shared device'});
    schedule.reconcile(root);assert.equal(schedule.pausedLane(host),false,'not yet taken');
    call(root,'d:take',{id:q.id});
    assert.deepEqual(schedule.reconcile(root),[]);assert.equal(schedule.pausedLane(host),true);
    const state={checkedWait:{kind:'external_result',conditions:[],upstream:['HOST']}};
    assert.equal(wait.unchanged(state,Date.now(),root),true);
    const held=lanes.registry(root);held.limit=2;file('lanes.json',held);
    const x={id:q.id,environment:'device',outcome:'failed',origin:'section',testedCommit:commit,
      behavior:'test assertion failed',dependencies:'local',evidence:[file('failure-log','actual error')]};
    file('PAUSED.json',{});
    call(root,'d:take',{id:q.id},/暫停/);
    const result=call(root,'d:result',x);
    assert.deepEqual(schedule.reconcile(root),[]);assert.deepEqual(schedule.messages(root,[]),[]);
    fs.unlinkSync(path.join(root,'PAUSED.json'));
    assert.equal(call(root,'d:result',x).resultId,result.resultId);
    assert.equal(lanes.route(root,read(path.join(root,'binding.json')),result.event).deferred,true);
    assert.equal(wait.unchanged(state,Date.now(),root),false);
    assert.deepEqual(state.waitReleased.upstream[0].delivered,[result.resultId]);
    assert.deepEqual(schedule.reconcile(root),[]);
    const alert=schedule.messages(root,[]);
    assert.deepEqual(alert.map(a=>a.id),['supervisor']);
    assert.deepEqual(schedule.messages(root,[]),alert);
    const status=call(root,'lane-seat',{action:'status'});
    assert.equal(status.work.find(l=>l.id==='HOST').results[0].commit,commit);
    held.limit=3;file('lanes.json',held);
    const [grant]=schedule.reconcile(root);
    assert.equal(schedule.reconcile(root)[0].receipt,grant.receipt);
    assert.equal(schedule.pausedLane(host),true,'notification is not a takeover');
    call(host,'lane-seat',{action:'ack',receipt:'stale'},/回執/);
    call(host,'lane-seat',{action:'ack',receipt:grant.receipt});
    assert.equal(schedule.pausedLane(host),false);
    assert.deepEqual(schedule.messages(root,[]).map(m=>m.key),['lane-result-'+q.id+'-'+result.resultId]);
    call(host,'d:ack',{id:q.id,resultId:result.resultId,usable:false,applicability:'needs correction'});
    assert.deepEqual(schedule.reconcile(root),[]);
  });
  test(side+' #050 native completion after yielding is correlated to the original run and turn',t=>{
    const {root,file,reg,host,snapshot,call}=fixture(t),at=new Date(),timestamp=at.toISOString();
    const day=[at.getFullYear(),String(at.getMonth()+1).padStart(2,'0'),String(at.getDate()).padStart(2,'0')].join('/');
    const lane=reg.lanes[0];lane.seat={state:'yielded',at:timestamp,requests:[]};reg.limit=2;file('lanes.json',reg);
    const cfg=path.join(host,'binding.json');
    write(cfg,{...read(cfg),createdAt:timestamp});
    snapshot.packages.inFlight=[{id:'H111',handle:'agent:worker'}];write(path.join(host,'dispatch.json'),snapshot);
    const logs=codex?path.join(root,'sessions',day):path.join(root,lane.executorId,'subagents');
    fs.mkdirSync(logs,{recursive:true});
    const raw=path.join(logs,codex?'rollout-worker.jsonl':'agent-worker.jsonl');
    const rows=codex?[{type:'session_meta',payload:{id:'worker',thread_source:'subagent',parent_thread_id:lane.executorId}},
      {type:'event_msg',payload:{type:'task_started',turn_id:'turn'}}]:[{type:'assistant',message:{id:'turn',stop_reason:'tool_use'}}];
    const append=row=>fs.appendFileSync(raw,JSON.stringify({...row,timestamp})+'\n');
    rows.forEach(append);
    const status=()=>call(root,'lane-seat',{action:'status'}).work.find(l=>l.id==='HOST');
    assert.deepEqual(status().returned,[]);
    append(codex?{type:'event_msg',payload:{type:'task_complete',turn_id:'turn'}}:{type:'assistant',message:{id:'turn',stop_reason:'end_turn'}});
    const work=status();
    assert.deepEqual(work.returned,['H111']);
    assert.equal(work.delivered.length,1);
    const daemon=path.join(host,'daemon-state.json');
    write(daemon,{...read(daemon),executionWakeReceipts:{[work.delivered[0]]:true}});
    assert.deepEqual(status().delivered,[],'do not re-notify completed turn');
    assert.deepEqual(schedule.messages(root,schedule.reconcile(root)),[],'stale in-flight package cannot wake the supervisor');
    write(daemon,{phase:'watching'});reg.limit=3;file('lanes.json',reg);
    const grants=schedule.reconcile(root);
    assert.deepEqual(grants[0].pending.returned,['H111']);
    assert.deepEqual(schedule.reconcile(root),grants,'restart must reuse grant and manifest');
  });
  if(!codex)test(side+' #050 executor-owned watcher waits for actual seat takeover',async t=>{
    const {root,file,reg,host,call}=fixture(t),line=reg.lanes[0],script=path.join(scripts,'execution-watch.cjs');
    const env={HOME:root,PATH:process.env.PATH,TMPDIR:os.tmpdir(),CLAUDE_CONFIG_DIR:root,CLAUDE_SESSION_ID:line.executorId};
    const input=file('wait.json',{kind:'waiting',nextAction:'Check test result',waitMinutes:10,waitFor:[{path:path.join(root,'late-result'),sha256:null}]});
    const register=spawnSync(process.execPath,[script,'register',host,input],{env,encoding:'utf8',timeout:10000});
    assert.equal(register.status,0,register.stderr);
    const id=JSON.parse(register.stdout).id;
    line.seat={state:'yielded',at:new Date().toISOString(),requests:[]};file('lanes.json',reg);
    file('late-result','done');
    const child=require('node:child_process').spawn(process.execPath,[script,'watch',host],{env,timeout:15000});
    let output='',errors='';
    child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>errors+=b);
    const closed=new Promise(resolve=>child.on('close',resolve));
    try{
      const start=Date.now();
      while(!fs.existsSync(path.join(host,'execution-watcher.lock'))&&child.exitCode===null&&Date.now()-start<5000)
        await new Promise(r=>setTimeout(r,20));
      assert.ok(fs.existsSync(path.join(host,'execution-watcher.lock')),errors||output);
      const [grant]=schedule.reconcile(root);
      assert.equal(grant.pending.delivered.length,1);
      assert.equal(output,'');
      assert.ok(!fs.existsSync(mod('execution-watch').paths(host,id).state));
      call(host,'lane-seat',{action:'ack',receipt:grant.receipt});
      assert.equal(await closed,0,errors);
      assert.match(output,new RegExp('LONG_TASK_EXECUTION_RESUME:'+id));
    }finally{if(child.exitCode===null)child.kill();await closed;}
  });
  test(side+' #045 #046 #052 action prerequisites, assignment and external blockers use the same table',t=>{
    const {root,file,table,binding,snapshot,commit}=fixture(t),doc=table[2],scm=table[3];
    const input=file('final','approved'),proof={path:input,sha256:sha(input)};
    const action={id:'dev',criteria:['DOC'],kind:'develop',commit,authorization:'local only',requires:[],
      scope:{inputs:[proof],outputs:[path.join(root,'delivery')],workspace:root,editable:[],exclusiveResources:[],environment:'local'}};
    doc.actions=[action];scm.dependsOn=['HOST'];file('segments.json',{segments:table});
    const p=snapshot.packages;
    const item={id:'DOC-04',kind:'dependency',dependencies:['DOC-03'],independent:true,safe:true,segment:'DOC',segmentAction:'dev',acceptanceIds:['DOC'],
      instructions:{stops:[{kind:'blocked',when:'FINAL 未定版'}]},workspace:{path:root,base:commit},environment:'local',editable:[],exclusiveResources:[]};
    p.blocked.push(item);p.completed.push({id:'DOC-03'});file('dispatch.json',snapshot);
    const check=()=>mod('dispatch-audit').planReview(snapshot,binding,root).dependenciesReady.map(i=>i.id);
    file('final','obsolete');
    assert.deepEqual(check(),[]);assert.deepEqual(lanes.readySegments(root).segments,[]);
    file('final','approved');
    assert.deepEqual(check(),['DOC-04']);
    assert.deepEqual(lanes.readySegments(root).segments,['DOC']);
    item.kind='external';file('dispatch.json',snapshot);
    assert.deepEqual(lanes.readySegments(root).segments,[]);
    doc.actions.push({...action,id:'independent',scope:{...action.scope,inputs:[]}});
    file('segments.json',{segments:table});
    assert.deepEqual(lanes.readySegments(root).segments,['DOC'],'unrelated scoped work can still start');
    doc.actions.pop();
    scm.actions=[{...action,criteria:['SCM']}];file('segments.json',{segments:table});
    assert.deepEqual(lanes.readySegments(root).segments,['SCM']);
    scm.lane='READ';file('segments.json',{segments:table});
    assert.deepEqual(lanes.readySegments(root).segments,[]);
  });
}
