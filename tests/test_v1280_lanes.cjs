// v1.28.0 lanes (Jay 2026-12-02 1A, 2A, 2B, 3A, 4A:「長任務監督如果要多段同時開工 應該要每一段開一個執行主線對話」).
// Each test pins why the behaviour matters:
// - one task keeps one contract, one ledger and one acceptance history, so whatever lane reads or writes them reaches the
//   run folder; otherwise two lanes would count the same failed criterion apart or ask Jay the same question twice;
// - a lane is opened only up to the number Jay confirmed, because every lane is one more mainline on the top model;
// - stop and pause reach every lane, because Jay stops the task, not one chat of it;
// - a lane without its own test environment hands its branch to the integrating mainline instead of deploying, so two
//   lanes never deploy over each other on one environment (2B);
// - a failed criterion goes back to the lane whose segment holds it, so the integrating mainline does not fix it;
// - a run without lanes behaves as before: it is the single lane main.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const ROOT=path.resolve(__dirname,'..');
const CODEX=path.join(ROOT,'codex/.agents/skills/long-task-supervisor/scripts');
const CLAUDE=path.join(ROOT,'claude-code/.claude/skills/long-task-supervisor/scripts');
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const json=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const EXECUTOR={codex:'exec-main',claude:'11111111-1111-1111-1111-111111111111'};
const LANE_EXECUTOR={codex:'exec-b',claude:'22222222-2222-2222-2222-222222222222'};
function fixture(t,platform){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v1280-lanes-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const run=path.join(root,'run');fs.mkdirSync(run);
  save(path.join(run,'contract.json'),{goal:'g',criteria:[{id:'A1'},{id:'B1'},{id:'ENV-B'}]});
  save(path.join(run,'binding.json'),{platform:platform==='codex'?'codex':'claude-code',executorId:EXECUTOR[platform],supervisorId:'sup',
    ...(platform==='claude'?{executorDesktopId:'local_main'}:{}),allowedRoots:[root]});
  save(path.join(run,'daemon-state.json'),{phase:'watching'});
  save(path.join(run,'deploy.json'),{deploy:null,at:new Date().toISOString()});
  // One segment per lane (v1.29.0): lanes b and c are the conversations of segments b and c; segment a stays with main.
  save(path.join(run,'segments.json'),{schemaVersion:1,segments:[{id:'a',criteria:['A1'],dependsOn:[],lane:'main'},{id:'b',criteria:['B1'],dependsOn:[]},{id:'c',criteria:['ENV-B'],dependsOn:[]}]});
  return {root,run};
}
const executorOf=platform=>({executorId:LANE_EXECUTOR[platform],binding:()=>platform==='claude'?{executorDesktopId:'local_b'}:{},state:{phase:'starting'}});

for(const [platform,scripts] of [['codex',CODEX],['claude',CLAUDE]]){
  const lanes=require(path.join(scripts,'lanes.cjs'));
  const segments=require(path.join(scripts,'segments.cjs'));
  const pending=require(path.join(scripts,'pending-decisions.cjs'));
  const criteria=['A1','B1','ENV-B'];
  const quote={quote:'開兩條',at:'2026-12-02T10:00:00+08:00'};

  test(platform+': a run without lanes is the single lane main and keeps its files in place',t=>{
    const {run}=fixture(t,platform);
    assert.deepEqual(lanes.all(run).map(lane=>lane.id),['main']);
    assert.equal(lanes.taskFile(run,'pending-decisions.json'),path.join(run,'pending-decisions.json'));
    assert.equal(lanes.route(run,json(path.join(run,'binding.json')),{id:'e1',kind:'submission',text:'x'}),null);
  });

  test(platform+': lanes open only up to the number Jay confirmed',t=>{
    const {run}=fixture(t,platform);
    assert.throws(()=>lanes.add(run,{id:'b'},criteria,executorOf(platform)),/Jay 確認的線數是 1/);
    assert.throws(()=>lanes.confirm(run,{limit:2}),/原話/);
    lanes.confirm(run,{limit:2,...quote});
    const lane=lanes.add(run,{id:'b'},criteria,executorOf(platform));
    assert.equal(lane.run,path.join(run,'lanes','b'));
    assert.throws(()=>lanes.add(run,{id:'c'},criteria,{...executorOf(platform),executorId:'other'}),/已經有 2 條/);
    assert.throws(()=>lanes.confirm(run,{limit:1,...quote}),/不能低於/);
    lanes.confirm(run,{limit:3,...quote});
    assert.throws(()=>lanes.add(run,{id:'c'},criteria,executorOf(platform)),/自己的執行對話/,'the same executor cannot be two lanes');
    assert.throws(()=>lanes.add(run,{id:'main'},criteria,{...executorOf(platform),executorId:'other'}),/區段 ID/);
    assert.throws(()=>lanes.add(run,{id:'z'},criteria,{...executorOf(platform),executorId:'other'}),/區段 ID/,'a lane is a segment of the table');
    assert.throws(()=>lanes.add(run,{id:'c',environment:'ENV-X'},criteria,{...executorOf(platform),executorId:'other'}),/ENV-/);
  });

  test(platform+': a lane folder is a run bound to its executor, and the task records stay one copy',t=>{
    const {run}=fixture(t,platform);
    lanes.confirm(run,{limit:2,...quote});
    fs.writeFileSync(path.join(run,'PAUSED.json'),'{}\n');
    const lane=lanes.add(run,{id:'b',environment:'ENV-B'},criteria,executorOf(platform));
    const binding=json(path.join(lane.run,'binding.json'));
    assert.equal(binding.executorId,LANE_EXECUTOR[platform]);
    assert.deepEqual(binding.lane,{id:'b',task:run,integratorId:EXECUTOR[platform],environment:'ENV-B'});
    assert.ok(binding.allowedRoots.includes(lane.run));
    assert.ok(fs.existsSync(path.join(lane.run,'contract.json'))&&fs.existsSync(path.join(lane.run,'PAUSED.json')),'a paused task opens a paused lane');
    if(platform==='claude')assert.equal(lanes.all(run)[1].executorDesktopId,'local_b');
    for(const name of ['pending-decisions.json','acceptance-history.jsonl','segments.json','contract-amendments.jsonl','efficiency.json'])
      assert.equal(lanes.taskFile(lane.run,name),path.join(run,name),name);
    assert.equal(lanes.taskFile(lane.run,'daemon-state.json'),path.join(lane.run,'daemon-state.json'));
    // The ledger written from a lane is the task's ledger.
    const ids={CODEX_THREAD_ID:process.env.CODEX_THREAD_ID,CLAUDE_SESSION_ID:process.env.CLAUDE_SESSION_ID};
    process.env.CODEX_THREAD_ID='sup';process.env.CLAUDE_SESSION_ID='sup';
    try{pending.apply(lane.run,{raise:[{key:'k1',kind:'user_action',ask:'Merge PR',recommend:'Wait',why:'Jay decides',technical:false}]},{binding,at:'2026-12-02T02:00:00Z'});}
    finally{for(const [key,value] of Object.entries(ids))if(value===undefined)delete process.env[key];else process.env[key]=value;}
    assert.ok(fs.existsSync(path.join(run,'pending-decisions.json'))&&!fs.existsSync(path.join(lane.run,'pending-decisions.json')));
    assert.equal(pending.load(run).items.length,pending.load(lane.run).items.length);
  });

  test(platform+': stop and pause reach every lane',t=>{
    const {run}=fixture(t,platform);
    lanes.confirm(run,{limit:2,...quote});
    const lane=lanes.add(run,{id:'b'},criteria,executorOf(platform));
    lanes.setSwitch(run,'PAUSED.json','{}\n');
    assert.ok(fs.existsSync(path.join(run,'PAUSED.json'))&&fs.existsSync(path.join(lane.run,'PAUSED.json')));
    lanes.clearSwitch(lane.run,'PAUSED.json');
    assert.ok(!fs.existsSync(path.join(run,'PAUSED.json'))&&!fs.existsSync(path.join(lane.run,'PAUSED.json')));
    lanes.setSwitch(lane.run,'STOP','x\n');
    assert.ok(fs.existsSync(path.join(run,'STOP'))&&fs.existsSync(path.join(lane.run,'STOP')));
  });

  test(platform+': a lane without its own environment hands its branch to the integrating mainline',t=>{
    const {run}=fixture(t,platform);
    lanes.confirm(run,{limit:3,...quote});
    const plain=lanes.add(run,{id:'b'},criteria,executorOf(platform));
    const own=lanes.add(run,{id:'c',environment:'ENV-B'},criteria,{...executorOf(platform),executorId:platform==='claude'?'33333333-3333-3333-3333-333333333333':'exec-c'});
    const ready={id:'e2',kind:'lane_ready',segment:'S2',branch:'lane/b',commit:'abc123',text:'done'};
    const step=lanes.route(plain.run,json(path.join(plain.run,'binding.json')),ready);
    assert.equal(step.target,LANE_EXECUTOR[platform],'a historic plain marker keeps the section in control until both reports are registered');
    assert.equal(step.handoff,undefined);
    assert.match(step.prompt,/lane-delivery/);
    const submitted=lanes.route(plain.run,json(path.join(plain.run,'binding.json')),{id:'e3',kind:'submission',text:'x'});
    assert.equal(submitted.target,LANE_EXECUTOR[platform]);
    assert.match(submitted.prompt,/lane_ready/);
    assert.equal(lanes.route(own.run,json(path.join(own.run,'binding.json')),{id:'e4',kind:'submission',text:'x'}),null,'a lane with its own environment submits itself');
    assert.equal(lanes.route(run,json(path.join(run,'binding.json')),ready).target,EXECUTOR[platform],'main is told it does not send lane_ready');
    assert.ok(lanes.targets(plain.run,json(path.join(plain.run,'binding.json'))).includes(EXECUTOR[platform]));
  });

  test(platform+': segments name existing lanes, and a failed criterion goes back to the lane that owns it',t=>{
    const {run}=fixture(t,platform);
    lanes.confirm(run,{limit:2,...quote});
    const lane=lanes.add(run,{id:'b'},criteria,executorOf(platform));
    assert.equal(segments.read(run).find(item=>item.id==='b').lane,'b','opening the conversation names it in the segment table');
    assert.throws(()=>lanes.add(run,{id:'b'},criteria,{...executorOf(platform),executorId:'other'}),/區段 ID/,'one conversation per segment');
    assert.throws(()=>segments.write(run,{segments:[{id:'S1',criteria:['A1']},{id:'S2',criteria:['B1','ENV-B'],lane:'z'}]},criteria),/不存在的線/);
    segments.write(lane.run,{segments:[{id:'a',criteria:['A1'],lane:'main'},{id:'b',criteria:['B1','ENV-B'],lane:'b'}]},criteria);
    assert.ok(fs.existsSync(path.join(run,'segments.json'))&&!fs.existsSync(path.join(lane.run,'segments.json')));
    const binding=json(path.join(run,'binding.json'));
    const back=lanes.reworkTargets(run,binding,{packageRulings:[{id:'P1',accepted:[],failed:['A1','B1'],remaining:[]}]});
    assert.deepEqual(back.map(item=>[item.id,item.criteria,item.executorId]),[['b',['B1'],LANE_EXECUTOR[platform]]]);
    assert.deepEqual(lanes.reworkTargets(lane.run,json(path.join(lane.run,'binding.json')),{packageRulings:[{id:'P1',accepted:[],failed:['B1'],remaining:[]}]}),[]);
  });

  test(platform+': writers of the shared ledger wait for each other and take over a dead writer\'s lock',t=>{
    const {run}=fixture(t,platform);
    const lock=lanes.taskFile(run,'pending-decisions.lock');
    const exited=require('node:child_process').spawnSync(process.execPath,['-e','process.exit(0)']);
    fs.writeFileSync(lock,JSON.stringify({pid:exited.pid,at:Date.now()-120000})+'\n');
    assert.equal(lanes.withTaskLock(run,'pending-decisions.lock',()=>lanes.withTaskLock(run,'pending-decisions.lock',()=>'inner')),'inner');
    assert.ok(!fs.existsSync(lock));
  });

  test(platform+': the opening interview settles the number of lanes with Jay',t=>{
    const {openingIntake}=require(path.join(scripts,'rework.cjs'));
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v1280-intake-')));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const tree={branches:[
      {id:'business',question:'q',answer:'a',settledBy:'jay',quote:'業務要快',at:'2026-12-02T09:00:00+08:00'},
      {id:'need',question:'q',answer:'a',settledBy:'jay',quote:'查交易',at:'2026-12-02T09:00:00+08:00'},
      {id:'lanes',question:'同時開幾條',answer:'2',settledBy:'jay',quote:'開兩條',at:'2026-12-02T09:10:00+08:00'}],
      lanes:2,confirmed:{quote:'對',at:'2026-12-02T09:30:00+08:00'}};
    const run=path.join(root,'runs','run');
    const prior=process.env.LONG_TASK_TEMP_ROOT;process.env.LONG_TASK_TEMP_ROOT=path.join(root,'elsewhere');
    try{
      assert.equal(openingIntake(run,tree).lanes,2);
      assert.throws(()=>openingIntake(run,{...tree,lanes:undefined}),/intake.lanes/);
      const bySupervisor={...tree,branches:tree.branches.map(item=>item.id==='lanes'?{...item,settledBy:'supervisor',basis:'b',revert:'r',technical:false}:item)};
      assert.throws(()=>openingIntake(run,bySupervisor),/intake.lanes/);
    }finally{if(prior===undefined)delete process.env.LONG_TASK_TEMP_ROOT;else process.env.LONG_TASK_TEMP_ROOT=prior;}
  });
}

test('claude: an executor hands a finished lane segment over with its branch and commit',()=>{
  const {validateEvent}=require(path.join(CLAUDE,'handoff-lib.cjs'));
  const id='44444444-4444-4444-4444-444444444444';
  assert.throws(()=>validateEvent({id,kind:'lane_ready',text:'done',segment:'S2'}),/branch and commit/);
  const event=validateEvent({id,kind:'lane_ready',text:'done',segment:'S2',branch:'lane/b',commit:'abc'});
  assert.equal(event.branch,'lane/b');
  assert.match(event.text,/"branch":"lane\/b"/);
});
