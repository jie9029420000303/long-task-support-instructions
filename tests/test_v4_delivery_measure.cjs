// Section deliveries and shared tests are part of the time from dispatch to acceptance
// (#050, #051, #062). lane-delivery.cjs and action-proof.cjs collect the measurement as
// soon as their receipt is durable, like every other V4 entry point, and the handoff
// waits come from the receipts' own timestamps. Until 2026-12-17 open, report, ready
// and take wrote nothing, lane-delivery.json was no measurement source, and an action
// proof waited for the next dispatch mark. A collection failure only leaves a retry
// record; the delivery itself must never change because of it.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const write=(p,x)=>{fs.writeFileSync(p,typeof x==='string'?x:JSON.stringify(x));return p;};
const empty=()=>({inFlight:[],blocked:[],completed:[],ready:[],returned:[]});
const handoff=k=>/^(delivery|shared)_/.test(k);
for(const [platform,folder] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',folder,'skills/long-task-supervisor/scripts');
  const telemetry=require(path.join(scripts,'telemetry.cjs')),{report}=require(path.join(scripts,'telemetry-report.cjs'));
  // A task with one section line HOST, as test_v4_lane_receipts.cjs builds it.
  function fixture(t,archiveName='archive'){
    const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v4-delivery-measure-'))),root=path.join(base,'task');
    t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
    fs.mkdirSync(root);fs.mkdirSync(path.join(base,'home'));
    const file=(name,data)=>write(path.join(root,name),data),archive=path.join(base,archiveName),commit='a'.repeat(40);
    const source=file('requirements','Local delivery');
    const contract=file('contract.json',{goal:'Deliver verified inputs',authorization:'local only',sources:[{path:source,sha256:sha(source)}],
      criteria:[{id:'HOST',requirement:'verify HOST',source,verify:'read exact file'}]});
    const binding={executorId:'integration',executorLog:file('executor.jsonl',''),platform,projectRoot:root,supervisorId:'boss',
      supervisorDesktopId:'desktop-boss',allowedRoots:[root],contractSha256:sha(contract),workflowRevision:4,workflowVersion:11,
      createdAt:new Date(Date.now()-60000).toISOString()};
    file('binding.json',binding);file('segments.json',{segments:[{id:'HOST',criteria:['HOST'],dependsOn:[],lane:'HOST'}]});
    const snapshot={activity:'waiting',packages:empty(),capacity:{verified:3}};
    file('dispatch.json',snapshot);file('daemon-state.json',{phase:'watching'});
    const host=path.join(root,'lanes','HOST');fs.mkdirSync(host,{recursive:true});fs.copyFileSync(contract,path.join(host,'contract.json'));
    write(path.join(host,'binding.json'),{...binding,executorId:'executor-HOST',lane:{id:'HOST',task:root,integratorId:'integration'}});
    write(path.join(host,'daemon-state.json'),{phase:'watching'});write(path.join(host,'dispatch.json'),snapshot);
    file('lanes.json',{limit:3,lanes:[{run:host,id:'HOST',executorId:'executor-HOST',executorDesktopId:'desktop-HOST'}],confirmations:[]});
    const home=path.join(base,'home');
    const env=actor=>({HOME:home,PATH:process.env.PATH,TMPDIR:os.tmpdir(),CODEX_HOME:home,CLAUDE_CONFIG_DIR:home,
      CODEX_THREAD_ID:actor,CLAUDE_SESSION_ID:actor,LONG_TASK_TELEMETRY_DIR:archive,LT_CODEX_STATE_DB:path.join(base,'missing.sqlite')});
    let n=0;
    function call(run,action,args){
      const actor=JSON.parse(fs.readFileSync(path.join(run,'binding.json'))).executorId;
      const r=spawnSync(process.execPath,[path.join(scripts,'lane-delivery.cjs'),action,run,write(path.join(base,'request-'+(n++)+'.json'),args)],
        {cwd:root,encoding:'utf8',timeout:20000,env:env(actor)});
      assert.equal(r.status,0,r.stderr);
      return {...JSON.parse(r.stdout),stderr:r.stderr};
    }
    const events=()=>telemetry.read(root,{archive}).events;
    // Collection reads native usage too, so it runs as a child with the isolated environment.
    function collect(){
      const r=spawnSync(process.execPath,[path.join(scripts,'telemetry.cjs'),'collect','--run',root],{encoding:'utf8',timeout:20000,env:env('')});
      assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
    }
    return {base,root,host,file,commit,archive,env,call,events,collect,kinds:()=>events().map(e=>e.kind).filter(handoff)};
  }

  test(platform+': each delivery step is measured as soon as it is written and the shared test waits are timed',t=>{
    const f=fixture(t);
    const b=f.call(f.host,'open',{segment:'HOST',branch:'HOST',commit:f.commit,criteria:['HOST']});
    assert.deepEqual(f.kinds(),['delivery_opened'],'no other collector ran in between');
    const q=f.call(f.host,'shared',{id:b.id,criterion:'HOST',environment:'device',expectedEvidence:'readback',reason:'shared device'});
    f.call(f.root,'take',{id:q.id});
    assert.deepEqual(f.kinds(),['delivery_opened','shared_requested','shared_taken']);
    const result=f.call(f.root,'result',{id:q.id,environment:'device',outcome:'tested',testedCommit:f.commit,behavior:'reads back',
      dependencies:'local',evidence:[f.file('readback','ok')]});
    f.call(f.host,'ack',{id:q.id,resultId:result.resultId,usable:true,applicability:'supports HOST'});
    assert.deepEqual(f.kinds(),['delivery_opened','shared_requested','shared_taken','shared_result','shared_ack']);
    const waits=telemetry.report(f.root,{archive:f.archive}).tasks[0].intervals.filter(s=>s.stage==='handoffWait');
    assert.equal(waits.length,2,'the wait for the take and the wait for the acknowledgement');
    assert(waits.every(s=>!s.open&&Date.parse(s.from)<=Date.parse(s.until)));
    assert(!fs.existsSync(path.join(f.host,'telemetry-retry.jsonl'))&&!fs.existsSync(path.join(f.root,'telemetry-retry.jsonl')));
  });

  test(platform+': a collection failure leaves a retry record and the delivery result unchanged',t=>{
    const f=fixture(t,'blocked/archive');
    write(path.join(f.base,'blocked'),'a file where the archive folder should be');
    const b=f.call(f.host,'open',{segment:'HOST',branch:'HOST',commit:f.commit,criteria:['HOST']});
    assert.match(b.stderr,/量測未完成，保留原執行結果/);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.root,'lane-delivery.json'))).batches[b.id].criteria,['HOST']);
    const retry=fs.readFileSync(path.join(f.host,'telemetry-retry.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
    assert.deepEqual(retry.map(r=>r.entry),['lane-delivery.cjs']);
  });

  test(platform+': action-proof brings the measurement up to date when it exits, even when it refuses to start',t=>{
    const f=fixture(t),at=n=>new Date(Date.now()-50000+n*1000).toISOString();
    f.file('action-reservations.json',[{run:f.root,id:'P1',attemptId:'try',executorId:'integration',
      item:{id:'P1',acceptanceIds:['HOST'],segment:'HOST',workspace:{path:f.root,base:'b'.repeat(40)}},readyAt:at(1),reservedAt:at(2),launchedAt:at(3)}]);
    const r=spawnSync(process.execPath,[path.join(scripts,'action-proof.cjs'),f.root,'try'],{cwd:f.base,encoding:'utf8',timeout:20000,env:f.env('worker')});
    assert.equal(r.status,1,'the proof is refused outside the reserved workspace');
    assert.deepEqual(f.events().filter(e=>e.pkg==='P1').map(e=>e.kind),['ready','reserved','launched']);
  });

  test(platform+': delivery receipts become events once, and a section without its own environment waits for the take',t=>{
    const f=fixture(t),at=n=>new Date(Date.now()-50000+n*1000).toISOString();
    const batch={id:'d1',segment:'HOST',lane:'HOST',environment:null,commit:f.commit,criteria:['HOST'],contract:{},received:{},at:at(0),
      reports:{t:{kind:'test',criteria:['HOST'],at:at(1)},old:{kind:'review',criteria:['HOST']}},readyAt:at(2),takenAt:at(12)};
    f.file('lane-delivery.json',{batches:{d1:batch},tests:{},current:{},received:{}});
    f.collect();
    assert.equal(f.collect().added,0);
    const kinds=f.events().filter(e=>handoff(e.kind)).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
    assert.deepEqual(kinds.map(e=>e.kind),['delivery_opened','delivery_report','delivery_ready','delivery_taken'],'a receipt without a time is skipped');
    assert.equal(kinds.find(e=>e.kind==='delivery_report').category,'test');
    assert.equal(kinds.find(e=>e.kind==='delivery_ready').handoff,true);
    assert.equal(telemetry.report(f.root,{archive:f.archive}).tasks[0].summary.stages.handoffWait.durationMs,10000);
  });

  test(platform+': a newer candidate ends the old wait, an own environment does not wait, shared tests wait for take and acknowledgement',()=>{
    const events=[],stamp=n=>new Date(Date.UTC(2026,11,10)+n*1000).toISOString();
    const add=(n,kind,extra={})=>events.push({kind,at:stamp(n),id:String(events.length),task:'task',platform,version:'v',
      lane:'L',segment:'S',acceptanceIds:['A'],...extra});
    add(0,'delivery_opened',{delivery:'d1'});add(10,'delivery_ready',{delivery:'d1',handoff:true});add(25,'delivery_taken',{delivery:'d1'});
    add(30,'delivery_opened',{delivery:'d2'});add(40,'delivery_ready',{delivery:'d2',handoff:true});
    add(50,'delivery_opened',{delivery:'d3'});add(55,'delivery_ready',{delivery:'d3',handoff:false});
    add(60,'shared_requested',{delivery:'d3',test:'t1'});add(64,'shared_taken',{delivery:'d3',test:'t1'});
    add(70,'shared_result',{delivery:'d3',test:'t1',result:'r1'});add(77,'shared_ack',{delivery:'d3',test:'t1',result:'r1'});
    const view=report({events},{until:stamp(100)}).tasks[0];
    assert.deepEqual(view.intervals.filter(s=>s.stage==='handoffWait').map(s=>(Date.parse(s.until)-Date.parse(s.from))/1000),[15,10,4,7]);
    assert.equal(view.summary.stages.handoffWait.durationMs,36000);
  });
}
