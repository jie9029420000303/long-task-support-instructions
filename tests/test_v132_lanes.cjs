// WebRPA's three existing conversations, action-level prerequisites, and durable reservations after interruption.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const historic=require('./fixtures/v132-webrpa-lanes.json');
const save=(f,v)=>fs.writeFileSync(f,JSON.stringify(v)+'\n');
const read=f=>JSON.parse(fs.readFileSync(f));
if(process.env.V7_REPLAY_WEBRPA){
  test('read-only authenticate the historical WebRPA b and c snapshots and the complete segment DAG',()=>{
    const root=path.join(process.env.V7_REPLAY_WEBRPA,'scratchpad/學習模式_開發監督_20261201/run-20261201');
    const digest=name=>crypto.createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex');
    assert.equal(digest('segments.json'),historic.segmentTableSha256);
    for(const copy of Object.values(historic.lanes)){
      assert.equal(digest(copy.file),copy.sha256);const actual=read(path.join(root,copy.file));
      assert.equal(actual.activity,copy.activity);
      for(const k of ['ready','inFlight','returned','blocked'])assert.deepEqual(actual.packages[k].map(i=>i.id),copy.packages[k].map(i=>i.id));
    }
  });
}
for(const [platform,base] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const dir=path.resolve(__dirname,'..',base,'skills/long-task-supervisor/scripts');
  const mod=n=>require(path.join(dir,n+'.cjs'));
  const {view,record,dispatchCheck}=mod('segment-actions'),lanes=mod('lanes'),sched=mod('lane-schedule'),seg=mod('segments');
  const actions=(kind,id,criteria,requires=[])=>({kind,id,criteria,requires,authorization:'開發／試驗僅限已登記環境'});
  const empty=()=>({ready:[],inFlight:[],blocked:[],returned:[],completed:[]});
  function fixture(t,table){
    const run=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lane-actions-v7-'))),binding={executorId:'ex-main',supervisorId:'sup',platform,allowedRoots:[run]};
    t.after(()=>fs.rmSync(run,{recursive:true,force:true}));save(path.join(run,'binding.json'),binding);save(path.join(run,'segments.json'),{segments:table});
    save(path.join(run,'contract.json'),{goal:'g',criteria:table.flatMap(s=>s.criteria.map(id=>({id})))});
    save(path.join(run,'deploy.json'),{deploy:null});save(path.join(run,'dispatch.json'),{activity:'waiting',acceptance:{items:[]},packages:empty()});
    save(path.join(run,'daemon-state.json'),{phase:'watching',lastExecutorActivityAt:1});
    const actor=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID',old=process.env[actor];delete process.env[actor];t.after(()=>{if(old===undefined)delete process.env[actor];else process.env[actor]=old;});
    return run;
  }
  function insert(run,id,snapshot){
    const dir=path.join(run,'lanes',id);fs.mkdirSync(dir,{recursive:true});
    save(path.join(dir,'binding.json'),{...read(path.join(run,'binding.json')),executorId:'ex-'+id,lane:{id,task:run}});
    save(path.join(dir,'dispatch.json'),snapshot);save(path.join(dir,'daemon-state.json'),{phase:'watching',lastExecutorActivityAt:1});
    return {id,run:dir,executorId:'ex-'+id};
  }
  test(platform+' WebRPA: an old waiting b has four in-flight items in two of its three segments; only c may yield',t=>{
    const next={id:'NEW',criteria:['NEW'],dependsOn:[]};
    const run=fixture(t,[...historic.segments,next]),[b,c]=['b','c'].map(id=>insert(run,id,historic.lanes[id]));
    save(path.join(run,'lanes.json'),{limit:3,confirmations:[],lanes:[b,c]});
    assert.equal(historic.lanes.b.packages.inFlight.length,4);assert.deepEqual(sched.own(run,'b').map(s=>s.id),['S3','S5','S6']);
    sched.reconcile(run);
    assert.equal(sched.pausedLane(b.run),false);assert.equal(sched.pausedLane(c.run),true);
    assert.deepEqual(lanes.registry(run).lanes[1].seat.waits.map(w=>w.item),['WP-S4C-WT-E4']);
    const n=lanes.add(run,{id:'NEW'},[...historic.segments,next].flatMap(s=>s.criteria),{executorId:'exec-new',binding:()=>({}),state:{}});
    const incoming=read(path.join(c.run,'dispatch.json'));incoming.packages.returned.push({id:'WT-E4交回',segment:'S4'});
    save(path.join(c.run,'dispatch.json'),incoming);assert.deepEqual(sched.reconcile(run),[]);
    fs.writeFileSync(path.join(n.run,'STOP'),'segment passed: NEW\n');
    save(path.join(run,'PAUSED.json'),{});assert.deepEqual(sched.reconcile(run),[]);fs.unlinkSync(path.join(run,'PAUSED.json'));
    const grant=sched.reconcile(run);assert.equal(grant[0].executorId,c.executorId);
    assert.equal(sched.reconcile(run)[0].receipt,grant[0].receipt,'restart preserves reserved seat');
    assert.equal(sched.messages(run,grant)[0].key,'seat-'+grant[0].receipt);
    sched.command(c.run,{action:'ack',receipt:grant[0].receipt});assert.deepEqual(sched.reconcile(run),[]);
    const main=read(path.join(run,'binding.json'));save(path.join(run,'pending-decisions.json'),{schema:1,items:[{key:'j',status:'open'}]});
    assert.equal(mod('stall').check(run,main,{phase:'watching',lastExecutorActivityAt:1},{now:7200000}),null);
  });
  test(platform+' reopening a stopped original conversation competes for the same seats as new conversations',t=>{
    const table=['A','B','C'].map(id=>({id,criteria:[id+'1'],dependsOn:[],lane:id}));const run=fixture(t,table);
    const [a,b,c]=table.map(s=>insert(run,s.id,{activity:'working',packages:empty()}));
    save(path.join(run,'lanes.json'),{limit:2,confirmations:[],lanes:[a,b,c]});
    for(const l of [a,b]){fs.writeFileSync(path.join(l.run,'STOP'),'segment passed: '+l.id);assert.ok(sched.rework(l.run,'reject-'+l.id,'請回原線修正')); }
    assert.deepEqual(sched.reconcile(run),[]);fs.writeFileSync(path.join(c.run,'STOP'),'segment passed: C');
    const [first]=sched.reconcile(run);assert.equal(sched.reconcile(run).length,1);
    assert.equal(fs.existsSync(path.join(first.run,'STOP')),false);assert.equal(sched.available(run,lanes.registry(run)),0);
    const other=[a,b].find(l=>l.id!==first.id);assert.equal(fs.existsSync(path.join(other.run,'STOP')),true);
  });
  test(platform+' action dependencies govern authorized starts, targeted deployment and acceptance separately',t=>{
    const table=[{id:'BASE',criteria:['B1'],dependsOn:[],lane:'main',actions:[actions('develop','start',['B1'])]},
      {id:'NEXT',criteria:['N1'],dependsOn:['BASE'],actions:[actions('develop','prep',['N1']),actions('sharedTest','device',['N1'],['BASE/start']),actions('accept','approve',['N1'],['NEXT/device'])]}];
    const run=fixture(t,table);seg.validate(table,['B1','N1']);
    assert.deepEqual(lanes.readySegments(run).segments,['NEXT']);
    assert.equal(seg.actionBlockers(run,'NEXT','sharedTest',['N1']).length,1);
    const entry={packages:{inFlight:[{id:'p',handle:'agent:r',segment:'NEXT',scarceMachine:true,segmentAction:'device',acceptanceIds:['N1']}]}};
    assert.throws(()=>dispatchCheck(run,entry,{}),/前置/);assert.doesNotThrow(()=>dispatchCheck(run,{packages:{inFlight:[{...entry.packages.inFlight[0],scarceMachine:false,segmentAction:'prep'}]}},{}));
    const evidence=path.join(run,'actual');fs.writeFileSync(evidence,'base 1');
    record(run,{action:'BASE/start',evidence:[evidence]});assert.doesNotThrow(()=>dispatchCheck(run,entry,{}));
    const result=path.join(run,'device');fs.writeFileSync(result,'device1');record(run,{action:'NEXT/device',evidence:[result]});
    assert.deepEqual(seg.actionBlockers(run,'NEXT','accept',['N1']),[]);fs.writeFileSync(evidence,'base 2');
    assert.equal(view(run).achieved('NEXT/device'),false);assert.equal(seg.actionBlockers(run,'NEXT','accept',['N1']).length,1);
    record(run,{action:'BASE/start',evidence:[evidence]});assert.equal(view(run).achieved('NEXT/device'),false);
    record(run,{action:'NEXT/device',evidence:[result]});assert.equal(view(run).achieved('NEXT/device'),true);
    const contract=read(path.join(run,'contract.json'));contract.criteria.push({id:'Other'});save(path.join(run,'contract.json'),contract);
    assert.equal(view(run).achieved('NEXT/device'),true);contract.criteria[0].requirement='changed';save(path.join(run,'contract.json'),contract);
    assert.equal(view(run).achieved('NEXT/device'),false);
    table[0].actions[0].requires=['NEXT/device'];assert.throws(()=>seg.validate(table,['B1','N1']),/循環/);
  });
  test(platform+' cross-lane command reopens only the input with fresh failure after a same-candidate environment fix',t=>{
    const run=fixture(t,[{id:'S',criteria:['C'],lane:'main',dependsOn:[]}]);
    const artifact=(name,bytes)=>{const f=path.join(run,name);fs.writeFileSync(f,bytes);return f;};
    const sha=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    const source=artifact('requirement','Each input yields four usable results.');
    const contractPath=path.join(run,'contract.json'),bindingPath=path.join(run,'binding.json');
    save(contractPath,{goal:'Four working results per input',authorization:'Read the test environment',sources:[{path:source,sha256:sha(source)}],
      criteria:[{id:'C',requirement:'Four working results',source,verify:'Run on each input'}]});
    save(bindingPath,{...read(bindingPath),projectRoot:run,contractSha256:sha(contractPath)});
    function cross(req,expectError){
      const payload=path.join(run,'request.json');save(payload,req);
      const result=require('node:child_process').spawnSync(process.execPath,[path.join(dir,'supervise.cjs'),'cross-lane',run,payload],{
        cwd:run,encoding:'utf8',timeout:10000,env:{HOME:run,PATH:process.env.PATH,CODEX_HOME:run,CLAUDE_CONFIG_DIR:run}});
      if(expectError){assert.notEqual(result.status,0);assert.match(result.stderr,expectError);return;}
      assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);
    }
    const commit='same-candidate',common={commit,affected:['S'],criterionId:'C',expected:'4/4',mergeDiff:'unchanged sources'};
    const failed=(input,actual,source)=>({...common,operation:'report',premise:'environment switch',input,actual,evidence:[source]});
    const a=failed('A','0/4',artifact('initial-A','A initial 0/4')),b=failed('B','0/4',artifact('initial-B','B initial 0/4'));
    const {key}=cross(a);cross(b);
    cross({operation:'fix',key,commit,reason:'Correct the test environment',evidence:[artifact('env','environment fixed')]});
    const passed=(input,runId,raw=artifact('raw-'+runId,input+' '+runId+' 4/4'))=>{
      const record={...common,input,outcome:'PASS',fixCommit:commit,environment:'isolated device',evidence:[raw]};
      return {...common,input,operation:'close',key,reason:'Tested original input',evidence:[raw],regression:artifact('reg-'+runId,JSON.stringify({...record,runId}))};
    };
    const passA=passed('A','run1'),passB=passed('B','run2');
    cross(passA);const completed=cross(passB),caseB=completed.cases.find(c=>c.input==='B');
    assert.equal(completed.state,'closed');
    assert.equal(cross({...a,evidence:[artifact('copied-old-failure','A initial 0/4')]}).state,'closed');
    const later=failed('A','1/4',artifact('later-A','A run3 1/4')),again=cross(later);
    assert.equal(again.state,'integrate');assert.equal(again.owner,'main');
    assert.equal(mod('lane-coordination').open(run).length,1);
    assert.equal(again.cases.find(c=>c.input==='A').regression,undefined);
    assert.deepEqual(again.cases.find(c=>c.input==='B').regression,caseB.regression);
    assert.equal(cross(later).cases.find(c=>c.input==='A').observations.length,2);
    assert.equal(cross(passA).state,'integrate','replaying the old success cannot close a newer failure');
    cross(passed('A','rewrapped-old-pass',passA.evidence[0]),/新的回歸/);
    const now=cross(passed('A','run4'));
    assert.equal(now.state,'closed');assert.deepEqual(now.cases.find(c=>c.input==='B').regression,caseB.regression);
    assert.equal(cross(later).state,'closed','exactly replaying the already resolved recurrence is harmless');
    const independent={...later,evidence:[artifact('run5','A run5 also 1/4')]};
    assert.equal(cross(independent).state,'integrate','same outcome with new observation still requires verification');
    assert.equal(cross(passed('A','run6')).state,'closed');
    assert.equal(cross({...independent,actual:'2/4'}).state,'integrate','a newly observed outcome for the same original must be checked');
    assert.equal(cross(passed('A','run7')).state,'closed');
    assert.equal(cross({...independent,actual:'2/4'}).state,'closed');
  });
  test(platform+' cross-line two different failing inputs retain one owner and each needs real integrated evidence',t=>{
    const table=[{id:'S1',criteria:['C1'],dependsOn:[],lane:'main'},{id:'S2',criteria:['C2'],dependsOn:[],lane:'b'}],run=fixture(t,table);
    const b=insert(run,'b',{activity:'waiting',packages:empty()});save(path.join(run,'lanes.json'),{limit:2,confirmations:[],lanes:[b]});
    const coord=mod('lane-coordination');const proof=(name,value)=>{const p=path.join(run,name);fs.writeFileSync(p,value);return p;};
    const failure=proof('failed','0/4'),fix=proof('fix','changed fixtures'),report={operation:'report',criterionId:'C2',commit:'bad12345',premise:'shared fixtures',input:'A',expected:'4/4',actual:'0/4',mergeDiff:'fixtures',affected:['S1','S2'],evidence:[failure]};
    const row=coord.update(run,report);assert.equal(row.state,'needsOwner');const key=row.key;
    assert.equal(coord.update(run,{...report,criterionId:'C1',input:'B'}).key,key);
    coord.update(run,{operation:'assign',key,owner:'b'});coord.update(b.run,{operation:'fix',key,commit:'fix12345',reason:'修正樣本路徑',evidence:[fix]});
    const reg=(input,outcome,raw)=>proof('receipt-'+input,JSON.stringify({input,expected:'4/4',outcome,commit:'merge123',fixCommit:'fix12345',criterionId:input==='B'?'C1':'C2',environment:'real-test',affected:['S1','S2'],evidence:[raw]}));
    const close=(input,raw,receipt)=>coord.update(run,{operation:'close',input,key,commit:'merge123',mergeDiff:'merged fixture fix',reason:'整合實測',evidence:[raw],regression:receipt});
    assert.throws(()=>close('A',failure,reg('A','PASS',failure)),/新的回歸/);
    const passA=proof('pass-A','A 4/4'),passB=proof('pass-B','B 4/4');assert.throws(()=>close('A',passA,reg('A','FAIL',passA)),/已通過/);
    assert.throws(()=>coord.update(run,{...report,operation:'close',input:'A',key,commit:report.commit,reason:'舊候選',evidence:[passA],regression:reg('A','PASS',passA)}),/原失敗候選/);
    assert.equal(close('A',passA,reg('A','PASS',passA)).state,'integrate');
    assert.equal(close('B',passB,reg('B','PASS',passB)).state,'closed');
    assert.equal(coord.open(run).length,0);
  });
}
