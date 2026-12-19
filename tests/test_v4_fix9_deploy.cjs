'use strict';
// Ninth batch, fourth-round review r4_batch_deploy: findings 1 to 3, notes 4 and 5, and documentation mismatches 2 and
// 3. Each test pins why the behavior matters:
// - record and deploy-check count a smoke run by one rule, the run of the batch that started after its deploy ended. A
//   run that can never count is refused when it is recorded, with the step that leads to one that can, so no order of
//   recording, deploying, reading back and registering targets leaves a revision chain that can never deploy (finding 1);
// - a shell that reads its code from a registered deploy script through a pipe, a redirection or a substitution runs
//   that script, and a substitution runs its own command inside double quotes too, so the watcher gives such a deploy a
//   receipt. Text that only reads the script stays unseen, and legacy detection stays as v1.33.0 had it (finding 2);
// - a retest sealed from the current breakpoint and never handed back holds adoption until it is delivered or withdrawn,
//   as one sealed beside the current retest does, so a failure nobody handed back cannot vanish (finding 3);
// - a withdrawal lifts a hold on adoption, so a process with no caller identity cannot make one (note 4);
// - a case opened before V4 has no test batches, so test-batch.cjs refuses it and says what to do instead, and its test
//   start time is read as v1.33.0 read it (documentation mismatches 2 and 3).
// - a smoke run already recorded counts in both kinds of case. An older case answers any resend of it with the record,
//   as v1.33.0 did, and a V4 case refuses another run of the same batch and segment, naming when the recorded run started
//   and the way to a retest that counts (follow-up ruling on residual risks 1 and 2).
// - a test run with no LONG_TASK_HOME of its own locks its deploy target in the temp area, so a native test task never
//   writes the real machine folder under HOME. Test runs that share that temp area still take turns on a target, a failed
//   or unread deploy recovers as before, and a real run keeps its lock where it was. Such a run reads no machine limits
//   file either (tenth batch).
// - a smoke run answers for the deploy its target ran when the run started. Record writes that deploy into the run and
//   deploy-check counts the run for it, so a run recorded under a revision on the live candidate counts for the deploy
//   it tested, sending the same run again under another batch is refused with what it already counts for, and a deploy
//   of another chain that replaces the target later changes neither answer (fifth-round review r5_batch_deploy R5B-1).
// - a smoke run tests what its target ran from its start to its finish. A run of a batch that deployed counts only for
//   that batch's own deploy, and no run counts when another deploy attempt touched the target while it ran. A run that
//   ended before another chain replaced the target still counts, and the refused run's message leads to a redeploy and
//   a run that counts. A deploy another chain replaced before its run was recorded is no longer asked for, since no run
//   can test it, so neither the batch's redeploy nor a sealed batch's revision is stranded, and deploy-check lists it as
//   untested so it is never dropped unseen (fifth-round R5B-4 and its ruling).
// - a refusal's next step can be taken as written. A retest or an answer goes to the batch its chain is open at, the
//   only one a revision may continue or an answer may go to. A run another attempt crossed is told at once to redeploy, or that a sealed batch owes no
//   run, once the target settled on another deploy, and it is rerun on the target while the target still runs the
//   deploy or an attempt is unread. A sealed batch's refusal says whether a run already tested its deploy, and names
//   the batch its chain deploys next (A6 review findings 1, 3 and 4).
// Tests deploy only to folders under the test's temporary root and never write the project repository.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync,execFileSync}=require('node:child_process');
const test=require('node:test'),assert=require('node:assert/strict');
// The writers refuse a Codex subagent (rework.cjs mainlineOnly), and this test process may itself run inside one.
for(const key of ['CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID'])delete process.env[key];
const ROOT=path.resolve(__dirname,'..');
const PLATFORMS={codex:'codex/.agents/skills/long-task-supervisor/scripts','claude-code':'claude-code/.claude/skills/long-task-supervisor/scripts'};
const IDENTITY=['CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID','LONG_TASK_HOME'];
const save=(file,x)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof x==='string'?x:JSON.stringify(x));return file;};
const lines=file=>fs.existsSync(file)?fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)):[];
const wait=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
const GIT=['-c','user.name=fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','-c','init.defaultBranch=main'];
// Two commits of a sandbox repository: two candidates for the same target.
function sandboxRepo(dir,home){
  fs.mkdirSync(dir);
  const git=(...args)=>execFileSync('git',[...GIT,'-C',dir,...args],{encoding:'utf8',env:{PATH:process.env.PATH,HOME:home,GIT_CONFIG_NOSYSTEM:'1'},
    stdio:['ignore','pipe','pipe']}).trim();
  git('init','-q');
  return ['v1','v2','v3'].map(v=>{fs.writeFileSync(path.join(dir,'app.txt'),v+'\n');git('add','app.txt');git('commit','-q','-m',v);return git('rev-parse','HEAD');});
}

// ---- Deploys and smoke runs (finding 1) ----
// The registered entry of a local test target. It installs the artifact it is given, and its readback reports what the
// target holds. While a file named readback-down is in the target folder, the readback fails, so the deploy's outcome is
// unknown until deploy-reconcile reads it back. While a file named deploy-down is there, the deploy command fails before
// it claims the grant, so the target reads back that nothing started.
const ADAPTER=deployment=>`#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),crypto=require('node:crypto');
const x=JSON.parse(fs.readFileSync(0,'utf8')),phase=process.argv[2];
const out={target:x.target,environment:x.environment,challenge:x.challenge,ok:true};
if(phase==='build'){
  fs.copyFileSync(x.sourceArchive,x.artifact);
  out.commit=x.commit;
}else if(phase==='deploy'){
  if(fs.existsSync('deploy-down'))process.exit(4);
  require(${JSON.stringify(deployment)}).claim(x);
  fs.writeFileSync('installed',fs.readFileSync(x.artifact));
  fs.writeFileSync('installed.commit',x.commit);
  fs.writeFileSync('done-'+x.attemptId,'');
}else if(phase==='readback'){
  if(fs.existsSync('readback-down'))process.exit(3);
  out.attemptId=x.attemptId;
  if(!fs.existsSync('done-'+x.attemptId))out.status='not_started';
  else Object.assign(out,{status:'success',commit:fs.readFileSync('installed.commit','utf8'),
    artifactSha256:crypto.createHash('sha256').update(fs.readFileSync('installed')).digest('hex')});
}
console.log(JSON.stringify(out));
`;
// One segment S1 with two smoke scenarios, one delivery target T. register:false leaves the target unregistered until
// the test calls register(). machine runs the scripts as an executor that calls them on its own: no LONG_TASK_HOME,
// LONG_TASK_TEMP_ROOT or measurement folder, HOME inside the fixture, and machine.tmp as the system temp folder they see.
// machine.formal names another temp root, so the run is a real one.
function deployFixture(t,platform,{register=true,machine=null}={}){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(machine?.tmp||os.tmpdir(),'lt-fix9-deploy-'))),run=path.join(root,'run'),home=path.join(root,'home');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(run);fs.mkdirSync(home);
  const scripts=path.join(ROOT,PLATFORMS[platform]),repo=path.join(root,'repo'),[C1,C2,C3]=sandboxRepo(repo,home);
  const actor=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID',executorId='exec',supervisorId='sup';
  const env={...process.env,CODEX_THREAD_ID:'',CODEX_SESSION_ID:'',CLAUDE_SESSION_ID:'',LONG_TASK_HOME:home,LONG_TASK_TELEMETRY_DIR:path.join(root,'archive')};
  if(machine){
    for(const key of ['LONG_TASK_HOME','LONG_TASK_TEMP_ROOT','LONG_TASK_TELEMETRY_DIR'])delete env[key];
    Object.assign(env,{HOME:home,TMPDIR:machine.tmp},machine.formal?{LONG_TASK_TEMP_ROOT:path.join(machine.tmp,'elsewhere')}:{});
  }
  const target='T',environment='sandbox',lane='main',dir=path.join(root,'target'),adapter=path.join(dir,'entry.cjs'),authorization=path.join(root,'approved.json');
  save(path.join(run,'binding.json'),{platform,workflowVersion:11,workflowRevision:4,executorId,supervisorId,allowedRoots:[root],projectRoot:repo});
  save(path.join(run,'contract.json'),{goal:'smoke runs after deploys',criteria:[{id:'A'},{id:'A2'}]});
  save(path.join(run,'segments.json'),{segments:[{id:'S1',criteria:['A','A2'],dependsOn:[],
    smoke:{scenarios:['A','A2'].map(c=>({id:'q'+c,criteria:[c],dependsOn:[],endToEnd:true,maxMinutes:1})),handoffs:[]}}]});
  save(authorization,{target,environment,lane,timeoutMs:30000,commits:[C1,C2,C3],evidence:'local fixture'});
  fs.mkdirSync(dir);fs.writeFileSync(adapter,ADAPTER(path.join(scripts,'deployment.cjs')),{mode:0o700});
  const registerTarget=()=>require(path.join(scripts,'segment-tests.cjs')).writeDeploy(run,{commands:['bash ./release.sh'],minutes:1,repo,
    targets:[{target,environment,lane,adapter,authorization,dependencies:'pinned',parameters:'none',buildEnvironment:'sandbox'}]});
  if(register)registerTarget();
  let seq=0;
  const args=(script,op,data)=>[path.join(scripts,script+'.cjs'),op,run,save(path.join(root,'in',String(++seq)+'.json'),data)];
  const raw=(script,op,data,user=executorId)=>{
    const r=spawnSync(process.execPath,args(script,op,data),{env:{...env,[actor]:user},encoding:'utf8',timeout:60000});
    let out=null;try{out=JSON.parse(r.stdout);}catch{}
    return {code:r.status,out,err:(r.stderr||'').trim(),stdout:r.stdout};
  };
  // ok:false expects exit 1. A refused deploy-check still prints its row; any other refusal returns the error message.
  function call(script,op,data,{ok=true,user=executorId}={}){
    const r=raw(script,op,data,user);
    assert.equal(r.code,ok?0:1,[script,op,r.stdout,r.err].join(' '));
    return r.stdout.trim()?r.out:r.err;
  }
  const evidence=(batchId,id)=>path.join(root,'evidence',batchId+'-'+id+'.json');
  const cases=batchId=>['A','A2'].map(c=>({id:'q'+c,feature:'f'+c,criteria:[c],dependsOn:[],expected:'ok',evidence:evidence(batchId,'q'+c)}));
  const freeze=(batchId,commit,extra={})=>call('test-batch','freeze',{batchId,segment:'S1',target,environment,commit,cases:cases(batchId),...extra},{user:supervisorId});
  // A revision of the batch on another candidate, with the supervisor's receipt.
  const revise=(batchId,from,commit,impact)=>freeze(batchId,commit,{previousBatchId:from,impact,reason:'next candidate',
    receipt:save(path.join(root,batchId+'-decision.json'),{previousBatchId:from,batchId,commit,reason:'next candidate',impact})});
  function answer(batchId,commit,id){
    const file=save(evidence(batchId,id),{id,commit,batchId,outcome:'PASS'});
    return call('test-batch','result',{batchId,id,commit,environment,evidence:file,outcome:'PASS'});
  }
  // The run of the batch reports each question the batch settled, with the batch's own result and original.
  function record(batchId,commit,startedAt,options){
    const b=JSON.parse(fs.readFileSync(path.join(run,'test-batches.json'),'utf8')).batches.find(x=>x.batchId===batchId);
    return call('segment-tests','record',{segment:'S1',batchId,commit,startedAt,finishedAt:options?.finishedAt||new Date().toISOString(),
      scenarios:b.results.map(r=>({id:r.id,outcome:r.outcome,evidence:[r.proof.path]}))},options);
  }
  const build=(batchId,commit)=>call('segment-tests','build',{batchId,segment:'S1',target,commit});
  const check=(row,ok=true)=>call('segment-tests','deploy-check',{batchId:row.batchId,segment:'S1',target,commit:row.commit,buildId:row.buildId},{ok});
  const deploy=row=>call('segment-tests','deploy',{checkId:row.checkId});
  const events=()=>lines(path.join(run,'deployment-events.jsonl'));
  const runs=()=>lines(path.join(run,'smoke-runs.jsonl'));
  const installed=()=>fs.readFileSync(path.join(dir,'installed.commit'),'utf8');
  return {root,run,dir,home,C1,C2,C3,raw,call,freeze,revise,answer,record,build,check,deploy,events,runs,installed,register:registerTarget};
}

for(const platform of Object.keys(PLATFORMS)){
  // Finding 1, first order: the run was recorded before the batch deployed. deploy-check then asked for a run after the
  // deploy, and record kept answering with the earlier row, so the revision chain could never deploy again. Record now
  // refuses a run that is not on the deployed target, says to deploy first, and takes the run after the deploy.
  test(platform+' a smoke run recorded before its batch deployed is refused with the step to take, and the run after the deploy lets the revision deploy',t=>{
    const f=deployFixture(t,platform);
    f.freeze('B1',f.C1);
    f.answer('B1',f.C1,'qA');
    assert.equal(f.answer('B1',f.C1,'qA2').collected,true);
    const early=new Date().toISOString();
    assert.match(f.record('B1',f.C1,early,{ok:false}),
      /批次 B1 還沒有部署到目標 T，短測要測部署後的版本。先用 segment-tests\.cjs build、deploy-check、deploy 部署，讀回成功（deploy_success）後在目標上跑短測再登記/);
    assert.deepEqual(f.runs(),[],'a refused run is not recorded');
    wait(20);
    assert.equal(f.deploy(f.check(f.build('B1',f.C1))).kind,'deploy_success');
    // The same run started before the deploy ended. deploy-check would never count it, so record refuses it with the time.
    const ended=new Date(Date.parse(f.events().find(e=>e.kind==='deploy_return').at)).toISOString();
    assert.match(f.record('B1',f.C1,early,{ok:false}),
      new RegExp('早於批次 B1 部署到目標 T 結束的時間 '+ended.replace(/[.]/g,'\\.')+'，測的不是部署後的版本，不會算數。請在目標上重跑短測'));
    assert.equal(f.record('B1',f.C1,new Date().toISOString()).recorded,true,'the run after the deploy is recorded');
    f.revise('B2','B1',f.C2,['qA']);
    const permit=f.check(f.build('B2',f.C2));
    assert.equal(permit.ok,true,'the run record took is the run deploy-check counts: '+permit.problems);
    assert.deepEqual([f.deploy(permit).kind,f.installed()],['deploy_success',f.C2]);
  });
  // Finding 1, second order: the deploy's readback failed and the run was recorded before deploy-reconcile. Record now
  // refuses it and names the attempt to read back. Once read back, the same run, started after the deploy command came
  // back, is recorded and counts.
  test(platform+' a smoke run recorded before the deploy is read back is refused with the attempt to reconcile, and counts once read back',t=>{
    const f=deployFixture(t,platform);
    f.freeze('B1',f.C1);
    f.answer('B1',f.C1,'qA');
    f.answer('B1',f.C1,'qA2');
    const permit=f.check(f.build('B1',f.C1));
    fs.writeFileSync(path.join(f.dir,'readback-down'),'');
    f.raw('segment-tests','deploy',{checkId:permit.checkId});
    assert.equal(f.events().filter(e=>e.kind==='deploy_unknown').length,1,'the readback failed, so the outcome is unknown');
    const {attemptId}=f.events().find(e=>e.kind==='deploy_reserved');
    const startedAt=new Date().toISOString();
    assert.match(f.record('B1',f.C1,startedAt,{ok:false}),new RegExp('批次 B1 部署到目標 T 的嘗試 '+attemptId+
      ' 還沒有讀回結果，這場短測還不能算數。先用 segment-tests\\.cjs deploy-reconcile 只傳 \\{"attemptId":"'+attemptId+'"\\} 查目標，讀回成功（deploy_success）後再登記'));
    assert.deepEqual(f.runs(),[]);
    fs.rmSync(path.join(f.dir,'readback-down'));
    assert.equal(f.call('segment-tests','deploy-reconcile',{attemptId}).kind,'deploy_success');
    assert.equal(f.record('B1',f.C1,startedAt).recorded,true,'the run refused before the readback is recorded after it, as the refusal said');
    f.revise('B2','B1',f.C2,['qA']);
    const next=f.check(f.build('B2',f.C2));
    assert.equal(next.ok,true,String(next.problems));
  });
  // Finding 1, a third order: the run was recorded while the target was not registered, so no deploy was asked of it.
  // After the target is registered and the batch deploys, the run before the deploy answers for no deploy. The run after
  // it is recorded beside the earlier row, so the earlier row cannot stand in its way.
  test(platform+' a run recorded before the target was registered does not block recording the run after the deploy',t=>{
    const f=deployFixture(t,platform,{register:false});
    f.freeze('B1',f.C1);
    f.answer('B1',f.C1,'qA');
    f.answer('B1',f.C1,'qA2');
    assert.equal(f.record('B1',f.C1,new Date().toISOString()).recorded,true,'no target is registered, so the run is recorded as before');
    wait(20);
    f.register();
    assert.equal(f.deploy(f.check(f.build('B1',f.C1))).kind,'deploy_success');
    f.revise('B2','B1',f.C2,['qA']);
    const moved=f.build('B2',f.C2);
    assert.match(f.check(moved,false).problems.join(),/批次 B1 部署到目標 T 的版本 \S+，區段 S1 還沒登記短測/,'the run before the deploy answers for none');
    assert.equal(f.record('B1',f.C1,new Date().toISOString()).recorded,true,'the run after the deploy is recorded beside the earlier one');
    assert.equal(f.runs().length,2);
    assert.equal(f.check(moved).ok,true);
  });
  // A revision on the candidate already live never deploys, since deploy-check refuses to push the same artifact again.
  // Its run tests the candidate its target runs, so it counts from the end of the deploy that put that candidate there.
  // Asking it to deploy first would be a step deploy-check refuses.
  test(platform+' a revision on the live candidate records its run without deploying again',t=>{
    const f=deployFixture(t,platform);
    f.freeze('B1',f.C1);
    assert.equal(f.deploy(f.check(f.build('B1',f.C1))).kind,'deploy_success');
    f.answer('B1',f.C1,'qA');
    f.answer('B1',f.C1,'qA2');
    assert.equal(f.record('B1',f.C1,new Date().toISOString()).recorded,true);
    f.revise('B2','B1',f.C1,['qA']);
    assert.match(f.check(f.build('B2',f.C1),false).problems.join(),/本批或同一成品已在目標生效，不重複推版/,'the revision cannot push the live candidate again');
    f.answer('B2',f.C1,'qA');
    wait(20);
    assert.equal(f.record('B2',f.C1,new Date().toISOString()).recorded,true,'the run on the live candidate is recorded');
    // B2 was frozen after B1's deploy ended, so the freeze time already refuses an earlier run here. The deploy a batch
    // that never deployed answers for is read from the journal: the one that put its candidate on the target, while the
    // target still runs it, timed from that deploy's return. Once the target runs another candidate, none stands for it.
    const {deployed}=require(path.join(ROOT,PLATFORMS[platform],'deployment.cjs'));
    const at=s=>'2026-12-18T00:00:0'+s+'.000Z',b={batchId:'B9',target:'T',environment:'sandbox',commit:'c1'};
    const put=(batchId,segment,commit,s)=>[{kind:'deploy_return',attemptId:batchId,at:at(s)},
      {kind:'deploy_success',attemptId:batchId,batchId,segments:[segment],target:'T',environment:'sandbox',commit,at:at(s+1)}];
    const other=deployed(f.run,b,'S1',put('B5','S2','c1',1));
    assert.deepEqual([other.success,other.on?.batchId,other.since],[null,'B5',Date.parse(at(1))],'the deploy of the live candidate, timed from its return');
    assert.equal(deployed(f.run,b,'S1',[...put('B5','S2','c1',1),...put('B6','S2','c2',3)]).on,null,'the target moved to another candidate');
    assert.equal(deployed(f.run,b,'S1',put('B5','S2','c2',1)).on,null,'the target runs another candidate');
    const own=deployed(f.run,b,'S1',[...put('B5','S2','c1',1),...put('B9','S1','c1',5)]);
    assert.deepEqual([own.success?.batchId,own.on?.batchId,own.since],['B9','B9',Date.parse(at(5))],'the batch\'s own deploy answers for its run');
  });
  // A batch its revision sealed before it ever deployed answers for no deploy, so no run of it is asked for. Record says
  // so and names the batch whose run is. Following that message, the revision deploys and its run is recorded.
  test(platform+' a batch sealed before it ever deployed needs no run, and the revision it names deploys and records its run',t=>{
    const f=deployFixture(t,platform);
    f.freeze('B1',f.C1);
    f.answer('B1',f.C1,'qA');
    f.answer('B1',f.C1,'qA2');
    f.revise('B2','B1',f.C2,['qA']);
    assert.match(f.record('B1',f.C1,new Date().toISOString(),{ok:false}),
      /批次 B1 沒有部署到目標 T 過，已由 B2 接續封存，之後也不會再部署，這一場不是在部署後的目標上跑的，不用登記。請在 B2 部署成功後登記 B2 的短測/);
    assert.deepEqual(f.runs(),[],'the refused run is not recorded');
    f.answer('B2',f.C2,'qA');
    assert.equal(f.deploy(f.check(f.build('B2',f.C2))).kind,'deploy_success','B1 never deployed, so no run of it holds the revision back');
    wait(20);
    assert.equal(f.record('B2',f.C2,new Date().toISOString()).recorded,true,'the run the message names is recorded');
  });
  // Residual risk 2: a second real run of the same batch and segment was refused as a resend of "the same run". One run
  // per batch and segment answers for the batch's deploy, so the second run is still refused and kept for the supervisor.
  // The refusal now names when the recorded run started and the way to a retest that counts, and that way records.
  test(platform+' another run of the same batch and segment is refused with the start of the recorded run and the way to a retest, which records',t=>{
    const f=deployFixture(t,platform);
    f.freeze('B1',f.C1);
    f.answer('B1',f.C1,'qA');
    f.answer('B1',f.C1,'qA2');
    assert.equal(f.deploy(f.check(f.build('B1',f.C1))).kind,'deploy_success');
    wait(20);
    const first=new Date().toISOString(),recorded=f.record('B1',f.C1,first);
    assert.equal(recorded.recorded,true);
    // The same run sent again with another finish time is the same run, and the refusal says so.
    assert.match(f.record('B1',f.C1,first,{ok:false}),/同場短測重送結果衝突，已保留兩份，須核對原件/);
    wait(20);
    const second=new Date().toISOString(),said=f.record('B1',f.C1,second,{ok:false});
    assert.ok(!said.includes('同場'),'another run is not the same run: '+said);
    assert.match(said,new RegExp('批次 B1 的區段 S1 已登記開始於 '+first.replace(/[.]/g,'\\.')+' 的那一場短測，同一批每個區段只算一場，開始於 '+
      second.replace(/[.]/g,'\\.')+' 的這一場不登記，已存進 smoke-conflicts\\.jsonl 供監督核對原件'));
    assert.match(said,/要重測，請監督以修訂批次接續 B1（test-batch\.cjs freeze 附 previousBatchId、impact、reason 與 receipt），凍結後重跑短測，用新批次的 batchId 登記/);
    assert.deepEqual(f.runs().map(r=>r.id),[recorded.id],'the recorded run still answers alone for the deploy');
    assert.deepEqual(lines(path.join(f.run,'smoke-conflicts.jsonl')).map(c=>[c.id,c.input.startedAt]),[[recorded.id,first],[recorded.id,second]],
      'each refused copy is kept with the run it differs from');
    // The way the refusal gives: a revision batch on the same candidate, and a run after its freeze.
    f.revise('B2','B1',f.C1,['qA']);
    f.answer('B2',f.C1,'qA');
    wait(20);
    assert.equal(f.record('B2',f.C1,new Date().toISOString()).recorded,true,'the retest the refusal asks for is recorded');
  });
}

// ---- What the watcher counts as a deploy (finding 2) ----
// supervisor-clock.cjs keeps shellCommands to itself. The function uses nothing outside its own text, so the Codex
// splitter under test is that text evaluated alone. Claude Code exports the same function from activity-correlation.cjs.
function splitter(platform){
  const scripts=path.join(ROOT,PLATFORMS[platform]);
  if(platform==='claude-code')return require(path.join(scripts,'activity-correlation.cjs')).shellCommands;
  const source=fs.readFileSync(path.join(scripts,'supervisor-clock.cjs'),'utf8').match(/^function shellCommands\(command\)\{[\s\S]*?\n\}$/m)[0];
  return new Function(source+'\nreturn shellCommands;')();
}
// The five forms the review found unseen, then the same kind of handover written other ways: a shell reads its code from
// a registered deploy script through a pipe, a redirection, a here-string, a process substitution or a command
// substitution. A substitution runs its own command in double quotes too. Lines that only read, list or check the script,
// or hand its text to a command that runs no code, are no deploy.
test('a shell given the code of a registered deploy script runs it on both platforms, lines that only read it do not, and legacy stays as it was',()=>{
  const S='./09-deploy.local.sh';
  const reviewed=['cat '+S+' | bash','cat '+S+' | sh -s','bash < '+S,'sh -s < '+S,'bash -c "$(cat '+S+')"'];
  const hits=[...reviewed,'cat '+S+' | sudo bash','cat '+S+' |& bash','cat ./a.sh '+S+' | env -i bash','bash -c "cat '+S+' | bash"',"bash -c 'cat "+S+"' | sh",
    'bash <(cat '+S+')','bash <<< "$(cat '+S+')"','zsh -c "$(cat '+S+')"','bash -c `cat '+S+'`','bash 2>&1 < '+S,'bash - < '+S,'bash /dev/stdin < '+S,'sudo bash < '+S,
    'bash -c "$(< '+S+')"','sudo -u deploy bash -c "$(cat '+S+')"','out="$('+S+' --prod)"','echo "a $(date) b $('+S+') c"','x="$(cat '+S+' | bash)"',
    'diff <('+S+') expected.txt','cat <<< "$('+S+')"'];
  const readOnly=['bash -n '+S,'cat '+S,'shellcheck '+S,'chmod +x '+S,'ls -la '+S,'grep -n deploy '+S,'git diff '+S,'echo '+S,'test -x '+S,'sudo cat '+S,
    'env cat '+S,'nice cat '+S,'timeout 5 cat '+S,'command -v '+S,'python3 -m py_compile deploy_site.py','node --check scripts/deploy.mjs','bash -c "cat '+S+'"',
    'eval "echo '+S+'"','sed -n 1,5p '+S,'cp '+S+' /tmp/x.sh','bash '+S+' --dry-run','bash '+S+' --help','source venv/bin/activate','. ~/.zshrc',
    'eval "$(ssh-agent -s)"','git commit -m "fix 09-deploy.local.sh"','vim '+S,'wc -l '+S];
  const ignored=[...readOnly,'cat '+S+' | grep x','cat '+S+' | bash -n','cat '+S+' | sh --dry-run','head -n 5 '+S+' | less','cat '+S+' | tee copy.sh',
    'grep -n deploy < '+S,'wc -l < '+S,'echo x | bash','cat notes.md | bash','bash < notes.txt','echo "$(cat '+S+')"','echo "$(basename '+S+')"',
    'printf "%s" "$(cat '+S+' | grep x)"',
    "grep -n '\"$("+S+")\"' notes.md",'echo "\\$('+S+')"',"echo '$("+S+")'","cat <<< '$("+S+")'",'echo "<('+S+')"','echo "$(date)" '+S,
    'echo "use \\`'+S+'\\` here"','git commit -m "update $(date +%F)"'];
  for(const platform of Object.keys(PLATFORMS)){
    const api=require(path.join(ROOT,PLATFORMS[platform],'segment-tests.cjs')),split=splitter(platform);
    const v4=['bash ./release.sh',{adapters:['/srv/target/entry.cjs']}];
    for(const line of hits)assert.equal(api.deployHit([line],v4,split),'09-deploy.local.sh',platform+' '+line);
    assert.equal(api.deployHit(['python3 < deploy_site.py'],v4,split),'deploy_site.py',platform+' python reads its code from the script');
    for(const line of ignored)assert.equal(api.deployHit([line],v4,split),null,platform+' '+line);
    // A legacy run registers command strings only and matches the registered command itself, as v1.33.0 did.
    for(const line of reviewed)assert.equal(api.deployHit([line],[S],split),null,platform+' legacy '+line);
    assert.equal(api.deployHit([S+' staging'],[S],split),S,platform+' legacy direct run');
  }
});

// ---- Retests, withdrawals and older cases (finding 3, note 4, mismatches 2 and 3) ----
const KINDS=['normal','boundary','error','mutation'];
// One task: a project repository with two commits, the contract locked in the binding, and the binding. revision 4 is a
// V4 case, null a case opened before V4.
function formatsFixture(t,platform,{revision=4,criteria=['A','B'],segments=null}={}){
  const scripts=path.join(ROOT,PLATFORMS[platform]);
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lt-fix9-retest-'))),run=path.join(root,'run');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(run,'state','wp'),{recursive:true});
  const home=path.join(root,'home');fs.mkdirSync(home);
  const repo=path.join(root,'repo'),gitEnv={PATH:process.env.PATH,HOME:home};
  execFileSync('git',[...GIT,'init','-q',repo],{env:gitEnv});
  const git=(...args)=>execFileSync('git',[...GIT,'-C',repo,...args],{encoding:'utf8',env:gitEnv}).trim();
  const [C1]=['v1\n','v2\n'].map((body,i)=>{fs.writeFileSync(path.join(repo,'app.txt'),body);git('add','-A');git('commit','-q','-m','v'+(i+1));return git('rev-parse','HEAD');});
  const contract=save(path.join(run,'contract.json'),{goal:'retests in a local sandbox',criteria:criteria.map(id=>({id,requirement:id+' works',verify:'read back'}))});
  if(segments)save(path.join(run,'segments.json'),{segments});
  const binding={platform,workflowVersion:11,...(revision===null?{}:{workflowRevision:revision}),executorId:'exec',supervisorId:'sup',
    allowedRoots:[root],projectRoot:repo,executorLog:save(path.join(run,'executor.jsonl'),''),dispatchAudit:{enabled:true},
    contractSha256:require('node:crypto').createHash('sha256').update(fs.readFileSync(contract)).digest('hex')};
  save(path.join(run,'binding.json'),binding);
  const actor=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
  const env={...process.env,HOME:home,TMPDIR:root,CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude'),
    LONG_TASK_TELEMETRY_DIR:path.join(root,'telemetry'),PYTHONDONTWRITEBYTECODE:'1'};
  for(const key of IDENTITY)delete env[key];
  let seq=0;
  const input=data=>save(path.join(root,'in',String(++seq).padStart(3,'0')+'.json'),data);
  // An entry point run as the bound supervisor (sup), the mainline (exec), or with no identity at all (null).
  const cli=(script,args,who='exec')=>{
    const r=spawnSync(process.execPath,[path.join(scripts,script+'.cjs'),...args],{env:who===null?env:{...env,[actor]:who},encoding:'utf8',timeout:60000});
    let out=null;try{out=JSON.parse(r.stdout);}catch{}
    return {code:r.status,out,err:(r.stderr||'').trim(),stdout:r.stdout};
  };
  const batch=(op,data,who=['freeze','exception'].includes(op)?'sup':'exec')=>cli('test-batch',[op,run,input(data)],who);
  const ok=(r,label)=>{assert.equal(r.code,0,label+': '+r.err);return r.out;};
  const refused=(r,pattern,label)=>{assert.equal(r.code,1,label+' should be refused: '+r.stdout);assert.match(r.err,pattern,label);return r.err;};
  const at=(...parts)=>path.join(root,...parts);
  return {root,run,C1,actor,input,cli,batch,ok,refused,at,api:name=>require(path.join(scripts,name+'.cjs'))};
}
// Package P's four questions: normal and boundary answer A, error and mutation answer B. The first round fails error.
// Two retests are sealed from that breakpoint: X goes out and is not handed back, Y passes and is collected, so Y is the
// current retest. The supervisor withdraws X, and B counts.
function retests(t,platform){
  const f=formatsFixture(t,platform),verify=f.api('verify-run');
  const P={id:'P',attemptId:'att-P',handle:'agent:tester-P',commit:f.C1,deliveryRole:'test',acceptanceIds:['A','B'],
    instructions:{stops:[{kind:'human_checkpoint',when:'permission missing'}]}};
  const catalog=KINDS.map((kind,i)=>({id:kind,kind,input:i,target:'export',forbidden:'publish',acceptanceIds:[i<2?'A':'B'],dependsOn:[],
    steps:[{operation:'size',expected:'2',next:'end',compare:'exact'}]}));
  const seal=(cases,extra={})=>verify.freeze(f.run,P,{author:P.handle,blind:true,commit:f.C1,cases,...extra});
  // The tester's result, with the original written when each question was observed and the file the run produced.
  const result=(sealed,cases,failed=[])=>{
    const r={planId:sealed.id,before:f.C1,after:f.C1,ran:cases.length,results:cases.map(c=>{
      const tag=sealed.id.slice(0,8)+'-'+c.id,bad=failed.includes(c.id);
      return {id:c.id,inputSource:'real',target:c.target,calls:1,evidence:f.at('originals',tag+'.json'),effects:[],
        sources:[save(f.at('runs',tag+'.log'),'export size '+(bad?3:2))],steps:[{operation:'size',observed:bad?'3':'2',next:'end'}],
        ...(bad?{defect:'D-'+c.id}:{})};})};
    for(const v of r.results){const {evidence,...rest}=v;save(evidence,{...rest,planId:r.planId,commit:r.before});}
    return r;
  };
  const freezeBatch=(batchId,evidenceOf,revision)=>f.ok(f.batch('freeze',{batchId,segment:'main',target:'app',environment:'lab',commit:f.C1,
    cases:catalog.map(c=>({id:c.id,feature:'export '+c.id,expected:'2',criteria:c.acceptanceIds,dependsOn:[],evidence:evidenceOf(c.id)})),
    ...(revision?{previousBatchId:revision.from,reason:'retest the failure',impact:revision.impact,receipt:save(f.at('receipts',batchId+'.json'),
      {reason:'retest the failure',batchId,commit:f.C1,previousBatchId:revision.from,impact:revision.impact})}:{})}),'freeze '+batchId);
  const register=(batchId,v)=>f.ok(f.batch('result',{batchId,commit:f.C1,environment:'lab',id:v.id,evidence:v.evidence,outcome:v.defect?'FAIL':'PASS',
    ...(v.defect?{defect:v.defect,failureReview:{cause:'the export writes one byte too many',reproduce:'run the export again',checkedBy:'tester',impact:[v.id]}}:{})}),
    batchId+' '+v.id);
  const collect=r=>{r.startedAt=new Date().toISOString();P.testRun=verify.receive(f.run,P,r);return r;};
  const first=seal(catalog),r1=result(first,catalog,['error']);
  freezeBatch('B1',id=>r1.results.find(v=>v.id===id).evidence);
  for(const v of r1.results)register('B1',v);
  collect(r1);
  const retest=catalog.filter(c=>c.id==='error');
  const X=seal(retest,{resumeOf:first.id,impact:'rerun error (X)'}),Y=seal(retest,{resumeOf:first.id,impact:'rerun error (Y)'});
  const ry=result(Y,retest);
  freezeBatch('B2',id=>id==='error'?ry.results[0].evidence:f.at('b2',id+'.json'),{from:'B1',impact:['error']});
  register('B2',ry.results[0]);
  collect(ry);
  const withdraw=(data,who='sup')=>f.cli('verify-run',['withdraw',f.run,f.input(data)],who);
  f.ok(withdraw({planId:X.id,reason:'Y already reran error',impact:['error']}),'withdraw X');
  const explain=id=>verify.explain(f.run,P,{criterionId:id}),review=id=>verify.review(f.run,P,{criterionId:id});
  assert.equal(explain('B'),'','X withdrawn and Y passed, so B counts');
  return {...f,verify,P,retest,seal,result,freezeBatch,register,collect,Y,withdraw,explain,review};
}

for(const platform of Object.keys(PLATFORMS)){
  // Finding 3: review looked for retests sealed from the breakpoint of each level, never from the current breakpoint
  // itself. A retest Z sealed from Y, the current retest, ran, failed and was never handed back, and B counted anyway.
  // Z now holds B until it is delivered or withdrawn, and the refusal says which and how. Note 4: only the supervisor's
  // own chat withdraws it, and a process with no caller identity is refused without writing anything.
  test(platform+' a retest sealed from the current breakpoint and never handed back holds its criterion until the supervisor withdraws it',t=>{
    const g=retests(t,platform);
    const Z=g.seal(g.retest,{resumeOf:g.Y.id,impact:'rerun error again (Z)'});
    g.result(Z,g.retest,['error']);
    const Z12=Z.id.slice(0,12);
    assert.match(g.explain('B'),new RegExp('從目前斷點另封的補驗 '+Z12+'（題 error）還沒有結果，也沒有撤回：收件記下它的結果，或由監督用 verify-run\\.cjs withdraw 撤回並寫明理由'));
    assert.deepEqual(g.review('B').open,[{planId:Z.id,packageId:'P',cases:['error']}]);
    assert.equal(g.explain('A'),'','Z asks no question of A, so A still counts');
    const why='Y already passed error on this candidate';
    const variable=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
    g.refused(g.withdraw({planId:Z.id,reason:why,impact:['error']},null),
      new RegExp('撤回補驗只限原監督對話執行。這個程序沒有呼叫者身分（'+variable+' 未設定），請回原監督對話執行 verify-run\\.cjs withdraw'),'no caller identity');
    g.refused(g.withdraw({planId:Z.id,reason:why,impact:['error']},'exec'),/Only the original supervisor may update this run/,'the mainline');
    assert.notEqual(g.explain('B'),'','a refused withdrawal changes nothing');
    g.ok(g.withdraw({planId:Z.id,reason:why,impact:['error']}),'withdraw Z');
    assert.equal(g.explain('B'),'');
    assert.ok(g.review('B').history.some(h=>h.planId===Z.id&&h.withdrawn?.reason===why),'the withdrawal stays in the history');
  });
  // Finding 3, the other exit: Z holds B while it is out, and once handed back it becomes the current retest and its
  // failure holds B, so the failure counts either way.
  test(platform+' a failing retest sealed from the current breakpoint that is handed back becomes the current retest and holds its criterion',t=>{
    const g=retests(t,platform);
    const Z=g.seal(g.retest,{resumeOf:g.Y.id,impact:'rerun error again (Z)'}),rz=g.result(Z,g.retest,['error']);
    assert.match(g.explain('B'),new RegExp('從目前斷點另封的補驗 '+Z.id.slice(0,12)+'（題 error）還沒有結果'),'Z holds B while it is out');
    g.freezeBatch('B3',id=>id==='error'?rz.results[0].evidence:g.at('b3',id+'.json'),{from:'B2',impact:['error']});
    g.register('B3',rz.results[0]);
    g.collect(rz);
    assert.equal(g.P.testRun.planId,Z.id);
    assert.match(g.explain('B'),/error：缺陷 D-error/);
    assert.equal(g.review('B').open,undefined);
  });
  // Mismatch 2: test batches exist only from V4 on, and v1.33.0 had no such command. An older case is refused with what
  // to do instead, nothing is written, and the older way, segment-tests.cjs record without a batch, still records.
  test(platform+' an older case is refused by test-batch.cjs with what to do instead, and still records its smoke run as v1.33.0 did',t=>{
    const segments=[{id:'ENV',criteria:['A'],dependsOn:[],smoke:{scenarios:[{id:'q1',criteria:['A'],dependsOn:[],endToEnd:true,maxMinutes:1}],handoffs:[]}}];
    const f=formatsFixture(t,platform,{revision:null,criteria:['A'],segments});
    const said=/test-batch\.cjs 只用在新案（binding 的 workflowRevision 為 4）。這個任務不是新案，舊案不使用測試批次，短測照原本的方式用 segment-tests\.cjs record 登記，同版測試照原本的收件流程交回/;
    const evidence=save(f.at('e','q1.json'),{id:'q1',outcome:'PASS'});
    f.refused(f.batch('freeze',{batchId:'B1',segment:'ENV',target:'app',environment:'lab',commit:f.C1,
      cases:[{id:'q1',feature:'f',criteria:['A'],dependsOn:[],expected:'ok',evidence}]}),said,'freeze');
    f.refused(f.batch('result',{batchId:'B1',commit:f.C1,environment:'lab',id:'q1',evidence,outcome:'PASS'}),said,'result');
    f.refused(f.batch('status',{batchId:'B1'}),said,'status');
    assert.deepEqual(fs.readdirSync(f.run).filter(name=>name.startsWith('test-batches')),[],'nothing is written for an older case');
    const startedAt=new Date().toISOString();
    const r=f.ok(f.cli('segment-tests',['record',f.run,f.input({segment:'ENV',commit:f.C1,startedAt,finishedAt:new Date().toISOString(),
      scenarios:[{id:'q1',outcome:'PASS',evidence:[evidence]}]})]),'record without a batch');
    assert.deepEqual([r.recorded,r.chainComplete],[true,true]);
  });
  // Residual risk 1: an older case refused a resend of a recorded run that differed from it, and kept the copy as a
  // conflict. v1.33.0 answered the resend with the record and let the case go on, and only a safety fix may change an
  // older case. The first copy counts either way, so the resend gets the record's own results back and writes nothing:
  // no conflict file, and no failure counted from the copy.
  test(platform+' an older case answers a resend of a recorded smoke run that differs from it with the record, as v1.33.0 did',t=>{
    const segments=[{id:'ENV',criteria:['A'],dependsOn:[],smoke:{scenarios:[{id:'q1',criteria:['A'],dependsOn:[],endToEnd:true,maxMinutes:1}],handoffs:[]}}];
    const f=formatsFixture(t,platform,{revision:null,criteria:['A'],segments});
    const evidence=save(f.at('e','q1.json'),{id:'q1',outcome:'PASS'}),startedAt=new Date().toISOString();
    const send=(outcome,extra={})=>f.cli('segment-tests',['record',f.run,f.input({segment:'ENV',commit:f.C1,startedAt,finishedAt:new Date().toISOString(),
      scenarios:[{id:'q1',outcome,evidence:[evidence],...extra}]})]);
    const first=f.ok(send('PASS'),'record');
    assert.deepEqual([first.recorded,first.chainComplete],[true,true]);
    assert.deepEqual(f.ok(send('FAIL',{defect:'D1'}),'the same run sent again with a failure'),
      {recorded:false,duplicate:true,id:first.id,segment:'ENV',commit:f.C1,chainComplete:true,blocking:[]});
    assert.equal(fs.existsSync(path.join(f.run,'smoke-conflicts.jsonl')),false,'an older case keeps no conflict');
    assert.equal(lines(path.join(f.run,'smoke-runs.jsonl')).length,1);
    assert.deepEqual(lines(path.join(f.run,'acceptance-history.jsonl')).filter(row=>row.source==='smoke'),[],'the copy counts no failure');
  });
  // Mismatch 3: an older case read the test start time with Date.parse, so a local time without a zone was accepted.
  // Only V4 asks for the exact time with its zone. Both still refuse a time that is no time.
  test(platform+' an older case takes a start time without a zone as v1.33.0 did, and a V4 case asks for the zone',t=>{
    const local=d=>{const p=n=>String(n).padStart(2,'0');return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+'T'+p(d.getHours())+':'+p(d.getMinutes())+':'+p(d.getSeconds());};
    for(const revision of [null,4]){
      const f=formatsFixture(t,platform,{revision,criteria:['A']}),verify=f.api('verify-run');
      const pack={id:'P',attemptId:'att-P',handle:'agent:tester',commit:f.C1,deliveryRole:'test',acceptanceIds:['A']};
      const cases=KINDS.map((kind,i)=>({id:kind,kind,input:i,target:'export',forbidden:'publish',acceptanceIds:['A'],dependsOn:[],
        steps:[{operation:'size',expected:'2',next:'end',compare:'exact'}]}));
      const sealed=verify.freeze(f.run,pack,{author:pack.handle,blind:true,commit:f.C1,cases});
      wait(1100);
      const results=cases.map(c=>({id:c.id,inputSource:'real',target:'export',calls:1,evidence:f.at('originals',c.id+'.json'),effects:[],
        steps:[{operation:'size',observed:'2',actual:'2',next:'end'}]}));
      for(const v of results){const {evidence,...rest}=v;save(evidence,{...rest,planId:sealed.id,commit:f.C1});}
      const handed=startedAt=>({planId:sealed.id,before:f.C1,after:f.C1,ran:4,startedAt,results});
      assert.throws(()=>verify.receive(f.run,pack,handed('not a time')),/startedAt 請填實跑 ISO 時間及時區/,String(revision));
      if(revision===null)assert.equal(verify.receive(f.run,pack,handed(local(new Date()))).ran,4,'a local time without a zone is read as v1.33.0 read it');
      else assert.throws(()=>verify.receive(f.run,pack,handed(local(new Date()))),/startedAt 請填實跑 ISO 時間及時區/,'V4 asks for the zone');
    }
  });
}

// ---- Where a deploy target is locked (tenth batch) ----
// The executor of a native test task calls the deploy scripts with none of the harness's variables. Its run sits under
// the system temp folder, so it is a test run, and its target lock belonged to the temp area all along: v1.33.0 had no
// such lock, and the one V4 added was written to the real machine folder under HOME. Two test runs that share a temp
// area must still take turns on a target, since one deploy's unknown outcome is what the lock guards.
const LOCKS=tmp=>path.join(tmp,'long-task-supervisor-'+(process.getuid?.()??'local'),'deployment-targets');
function sharedTemp(t){
  const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lt-fix10-machine-')));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  return tmp;
}
function collected(f){f.freeze('B1',f.C1);f.answer('B1',f.C1,'qA');f.answer('B1',f.C1,'qA2');return f.build('B1',f.C1);}
for(const platform of Object.keys(PLATFORMS)){
  test(platform+' a test run with no LONG_TASK_HOME holds its target in the temp area, and another test run waits until it is read back',t=>{
    const tmp=sharedTemp(t),a=deployFixture(t,platform,{machine:{tmp}}),b=deployFixture(t,platform,{machine:{tmp}});
    const permitA=a.check(collected(a)),permitB=b.check(collected(b));
    fs.writeFileSync(path.join(a.dir,'readback-down'),'');
    a.raw('segment-tests','deploy',{checkId:permitA.checkId});
    assert.equal(a.events().filter(e=>e.kind==='deploy_unknown').length,1,'the readback failed, so the target stays held');
    assert.equal(fs.existsSync(path.join(a.home,'.config')),false,'the hold is not written under HOME');
    assert.equal(fs.readdirSync(LOCKS(tmp)).filter(n=>n.endsWith('.json')).length,1,'the hold is kept in the temp area');
    const refused=b.raw('segment-tests','deploy',{checkId:permitB.checkId});
    assert.equal(refused.code,1,refused.stdout);
    assert.match(refused.err,/部署目標已有未核對的嘗試，先由原執行線查目標/,'another test run may not deploy over an unknown outcome');
    fs.rmSync(path.join(a.dir,'readback-down'));
    const {attemptId}=a.events().find(e=>e.kind==='deploy_reserved');
    assert.equal(a.call('segment-tests','deploy-reconcile',{attemptId}).kind,'deploy_success');
    assert.equal(b.deploy(permitB).kind,'deploy_success','once read back, the waiting permit deploys');
    for(const f of [a,b])assert.equal(fs.existsSync(path.join(f.home,'.config')),false,'nothing is written under HOME');
  });
  test(platform+' a test run with no LONG_TASK_HOME retries a deploy that did not start, and writes nothing under HOME',t=>{
    const tmp=sharedTemp(t),f=deployFixture(t,platform,{machine:{tmp}}),built=collected(f);
    fs.writeFileSync(path.join(f.dir,'deploy-down'),'');
    f.raw('segment-tests','deploy',{checkId:f.check(built).checkId});
    assert.equal(f.events().filter(e=>e.kind==='deploy_not_started').length,1,'the target read back that nothing started');
    assert.equal(fs.existsSync(path.join(f.home,'.config')),false,'the lock is not written under HOME');
    fs.rmSync(path.join(f.dir,'deploy-down'));
    assert.deepEqual([f.deploy(f.check(built)).kind,f.installed()],['deploy_success',f.C1],'a new deploy-check deploys');
    assert.deepEqual(fs.readdirSync(LOCKS(tmp)).filter(n=>n.endsWith('.json')),[],'no hold is left behind');
    assert.equal(fs.existsSync(path.join(f.home,'.config')),false,'nothing is written under HOME');
  });
  test(platform+' a run outside the temp boundary keeps its target lock in the machine folder',t=>{
    const tmp=sharedTemp(t),f=deployFixture(t,platform,{machine:{tmp,formal:true}});
    assert.equal(f.deploy(f.check(collected(f))).kind,'deploy_success');
    assert.equal(fs.existsSync(path.join(f.home,'.config','long-task-supervisor','deployment-targets')),true,'the lock folder of a real run');
    assert.equal(fs.existsSync(LOCKS(path.join(tmp,'elsewhere'))),false,'a real run does not lock in the temp area');
  });
}
// machine.cjs says a test run with no LONG_TASK_HOME of its own never reads the machine files. It read capacity.json and
// threw the value away. Now it does not read it, and a run outside the temp boundary still takes the machine limit.
test('a test run with no LONG_TASK_HOME of its own reads no machine limits file, and a real run still does',t=>{
  const tmp=sharedTemp(t),home=path.join(tmp,'home'),run=path.join(tmp,'run');
  const file=save(path.join(home,'.config','long-task-supervisor','capacity.json'),{totalAgents:1,stagger:{batch:1,seconds:30}});
  fs.mkdirSync(run);
  const saved=['HOME','LONG_TASK_HOME','LONG_TASK_TEMP_ROOT'].map(key=>[key,process.env[key]]),read=fs.readFileSync,seen=[];
  fs.readFileSync=function(file,...rest){seen.push(String(file));return read.call(this,file,...rest);};
  try{
    process.env.HOME=home;delete process.env.LONG_TASK_HOME;delete process.env.LONG_TASK_TEMP_ROOT;
    for(const platform of Object.keys(PLATFORMS)){
      const machine=require(path.join(ROOT,PLATFORMS[platform],'machine.cjs'));
      seen.length=0;
      assert.deepEqual([machine.dispatchLimit({executorId:'x'},run,5),machine.staggerWait(run)],[{limit:5},0]);
      machine.recordStart(run);
      assert.deepEqual(seen.filter(p=>p===file),[],platform+' a test run never reads the machine file');
      assert.equal(fs.existsSync(path.join(run,'dispatch-starts.json')),false);
      process.env.LONG_TASK_TEMP_ROOT=path.join(tmp,'elsewhere');
      try{assert.equal(machine.dispatchLimit({executorId:'x'},run,5).limit,1,platform+' a real run takes the machine limit');}
      finally{delete process.env.LONG_TASK_TEMP_ROOT;}
      assert.ok(seen.includes(file),platform+' a real run reads the machine file');
    }
  }finally{
    fs.readFileSync=read;
    for(const [key,value] of saved)if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
});

// ---- Which deploy a smoke run answers for (fifth-round review r5_batch_deploy R5B-1) ----
// A revision on the live candidate never deploys, so its run tests the deploy that put the candidate on the target.
// Record counted such a run for the revision while deploy-check looked for a run under the batch that deployed, so the
// chain asked again for a run it had, and sending that run under the other batch hit the same run's id and ended in a
// conflict with no way on. The answer is now taken once, at record, from what the target ran when the run started, and
// written into the run, so both ends agree, and a later deploy that replaces the target cannot change it. The other
// chain here is another feature set on the same target, a second segment whose batches never overlap these.
function otherChain(f){
  save(path.join(f.run,'contract.json'),{goal:'smoke runs after deploys',criteria:[{id:'A'},{id:'A2'},{id:'B'}]});
  const {segments}=JSON.parse(fs.readFileSync(path.join(f.run,'segments.json'),'utf8'));
  save(path.join(f.run,'segments.json'),{segments:[...segments,{id:'S2',criteria:['B'],dependsOn:[],
    smoke:{scenarios:[{id:'qB',criteria:['B'],dependsOn:[],endToEnd:true,maxMinutes:1}],handoffs:[]}}]});
  // X1 puts C3 on the target once B2 has its answers, as a chain that shares the target may, and collects its own answer.
  return ()=>{
    f.call('test-batch','freeze',{batchId:'X1',segment:'S2',target:'T',environment:'sandbox',commit:f.C3,
      cases:[{id:'qB',feature:'fB',criteria:['B'],dependsOn:[],expected:'ok',evidence:path.join(f.root,'evidence','X1-qB.json')}]},{user:'sup'});
    const built=f.call('segment-tests','build',{batchId:'X1',segment:'S2',target:'T',commit:f.C3});
    const permit=f.call('segment-tests','deploy-check',{batchId:'X1',segment:'S2',target:'T',commit:f.C3,buildId:built.buildId});
    assert.deepEqual([f.deploy(permit).kind,f.installed()],['deploy_success',f.C3],'the other chain replaces the target');
    f.answer('X1',f.C3,'qB');
  };
}
// B1 deploys C1 and B2 revises it on C1, so B2's run tests B1's deploy.
function liveRevision(f){
  f.freeze('B1',f.C1);
  assert.equal(f.deploy(f.check(f.build('B1',f.C1))).kind,'deploy_success');
  f.answer('B1',f.C1,'qA');
  f.answer('B1',f.C1,'qA2');
  f.revise('B2','B1',f.C1,['qA']);
  f.answer('B2',f.C1,'qA');
  wait(20);
}
for(const platform of Object.keys(PLATFORMS)){
  test(platform+' a run recorded under a revision on the live candidate counts for the deploy it tested, and sending it again under that batch says so',t=>{
    const f=deployFixture(t,platform);
    liveRevision(f);
    const started=new Date().toISOString(),recorded=f.record('B2',f.C1,started);
    assert.equal(recorded.recorded,true);
    assert.deepEqual(f.runs().map(r=>[r.batchId,r.deployBatchId]),[['B2','B1']],'the run stays under the batch it was sent for and names the deploy it tested');
    f.revise('B3','B2',f.C2,['qA']);
    const permit=f.check(f.build('B3',f.C2));
    assert.deepEqual(permit.problems,[],'the run under B2 stands for B1\'s deploy, so the next candidate is not held for it');
    // Before the fix deploy-check asked for this run under B1, and sending it so ended in a conflict with no next step.
    const again=f.record('B1',f.C1,started,{ok:false});
    assert.match(again,/^同場短測重送結果衝突，已保留兩份，須核對原件。開始於 \S+ 的這一場已登記在批次 B2 名下，算在批次 B1 的部署，同一場只登記一次，改填別的批次也不會再登記。/);
    assert.match(again,/要重測，請監督以修訂批次接續 B3（test-batch\.cjs freeze 附 previousBatchId、impact、reason 與 receipt），凍結後重跑短測，用新批次的 batchId 登記/,'B3 already continued B2, so the retest continues B3');
    assert.deepEqual(f.runs().map(r=>r.id),[recorded.id],'the run is recorded once');
    assert.deepEqual([f.deploy(permit).kind,f.installed()],['deploy_success',f.C2]);
  });
  test(platform+' a deploy of another chain that replaces the target leaves a recorded run counting for the deploy it tested',t=>{
    const f=deployFixture(t,platform),replace=otherChain(f);
    liveRevision(f);
    assert.equal(f.record('B2',f.C1,new Date().toISOString()).recorded,true);
    replace();
    f.revise('B3','B2',f.C2,['qA']);
    assert.deepEqual([f.deploy(f.check(f.build('B3',f.C2))).kind,f.installed()],['deploy_success',f.C2],
      'B1\'s deploy keeps the run that tested it after the target moved on, so the chain deploys its next candidate');
  });
  test(platform+' a run that started before another chain replaced the target is recorded after it for the deploy it tested, and a run after it is refused',t=>{
    const f=deployFixture(t,platform),replace=otherChain(f);
    liveRevision(f);
    const during=new Date().toISOString();
    wait(20);
    const done=new Date().toISOString();
    replace();
    wait(20);
    assert.match(f.record('B2',f.C1,new Date().toISOString(),{ok:false}),
      /批次 B2 還沒有部署到目標 T，短測要測部署後的版本。先用 segment-tests\.cjs build、deploy-check、deploy 部署/,'a run after the replacement tested C3, so it never counts');
    assert.equal(f.record('B2',f.C1,during,{finishedAt:done}).recorded,true,'the run that ran while the target ran C1 is still recorded once the target moved on');
    assert.deepEqual(f.runs().map(r=>[r.batchId,r.deployBatchId]),[['B2','B1']]);
    f.revise('B3','B2',f.C2,['qA']);
    assert.deepEqual([f.deploy(f.check(f.build('B3',f.C2))).kind,f.installed()],['deploy_success',f.C2]);
    // The deploy a never-deployed batch's run answers for, judged at the run's start: the one that had ended by then,
    // or, when none of this candidate had, the live one, whose end the refusal names as the time to rerun after.
    const {deployed}=require(path.join(ROOT,PLATFORMS[platform],'deployment.cjs'));
    const at=s=>Date.parse('2026-12-18T00:00:0'+s+'.000Z'),b={batchId:'B9',target:'T',environment:'sandbox',commit:'c1'};
    const put=(batchId,commit,s)=>[{kind:'deploy_return',attemptId:batchId,at:new Date(at(s)).toISOString()},
      {kind:'deploy_success',attemptId:batchId,batchId,segments:['S2'],target:'T',environment:'sandbox',commit,at:new Date(at(s+1)).toISOString()}];
    const moved=[...put('B5','c1',1),...put('B6','c2',3)];
    assert.deepEqual([deployed(f.run,b,'S1',moved,at(2)).on?.batchId,deployed(f.run,b,'S1',moved,at(3)).on,deployed(f.run,b,'S1',moved).on],['B5',null,null]);
    const late=deployed(f.run,b,'S1',[...put('B6','c2',1),...put('B5','c1',3)],at(2));
    assert.deepEqual([late.on?.batchId,late.since],['B5',at(3)],'a run that started before the live deploy ended is judged against it');
  });
}


// ---- A run tests what its target ran from start to finish (fifth-round R5B-4) ----
// A batch that deployed counted any run that started after its deploy ended, even one that ran after another chain had
// replaced the target, or across that replacement, so a run of another candidate passed for this batch's. A run now
// tests the target's last deploy that ended before it started, with no other deploy attempt on the target until it
// finished. The replacement here is another feature set on the same target (otherChain), as in R5B-1.
function deployedBatch(f){
  f.freeze('B1',f.C1);
  assert.equal(f.deploy(f.check(f.build('B1',f.C1))).kind,'deploy_success');
  f.answer('B1',f.C1,'qA');
  f.answer('B1',f.C1,'qA2');
  wait(20);
}
for(const platform of Object.keys(PLATFORMS)){
  test(platform+' a run of a batch that deployed, started after another chain replaced the target, is refused, and the redeploy it names leads to a run that counts',t=>{
    const f=deployFixture(t,platform),replace=otherChain(f);
    deployedBatch(f);
    replace();
    wait(20);
    assert.match(f.record('B1',f.C1,new Date().toISOString(),{ok:false}),new RegExp('^這場短測開始時，目標 T 跑的是批次 X1 部署的版本 '+f.C3.slice(0,12)+
      '，不是批次 B1 部署到目標 T 的部署，測的不是本批的版本，不會算數。請照正常部署流程（segment-tests\\.cjs build、deploy-check、deploy）重新部署批次 B1，'+
      '讀回成功（deploy_success）後在目標上重跑短測再登記'));
    assert.deepEqual(f.runs(),[],'the run of C3 is not recorded as B1\'s');
    // The step the refusal names: deploy B1 again the normal way and run on the target. No run can test B1's first deploy
    // any more, so the check does not ask for one and lists that deploy as one no smoke run tested.
    const again=f.check(f.build('B1',f.C1));
    assert.match(again.untestedDeploys.join(),new RegExp('^批次 B1 部署到目標 T 的版本 '+f.C1.slice(0,12)+'（嘗試 \\S+），區段 S1 還沒登記短測，'+
      '目標就換成批次 X1 部署的版本 '+f.C3.slice(0,12)+'（嘗試 \\S+，\\S+ 讀回成功），這次部署從沒被短測測到'));
    assert.deepEqual([f.deploy(again).kind,f.installed()],['deploy_success',f.C1],'B1 deploys again');
    wait(20);
    assert.equal(f.record('B1',f.C1,new Date().toISOString()).recorded,true,'the run after the redeploy is recorded');
    f.revise('B2','B1',f.C2,['qA']);
    const next=f.check(f.build('B2',f.C2));
    assert.equal(next.untestedDeploys,undefined,'the run after the redeploy stands for each deploy of B1');
    assert.deepEqual([f.deploy(next).kind,f.installed()],['deploy_success',f.C2],'and the chain deploys its next candidate');
  });
  // A6 review finding 3: the first refusal said to rerun on the target, though the target already ran X1's deploy, so
  // the rerun was refused again with the redeploy. Once the attempts have read back and the target runs another deploy,
  // the first refusal gives the redeploy, and taking it leads to a run that counts.
  test(platform+' a run during which another chain replaced the target is refused with the redeploy at once, which leads to a run that counts',t=>{
    const f=deployFixture(t,platform),replace=otherChain(f);
    deployedBatch(f);
    const started=new Date().toISOString();
    replace();
    const said=f.record('B1',f.C1,started,{ok:false});
    assert.match(said,new RegExp('^這場短測開始於 '+started.replace(/[.]/g,'\\.')+'、結束於 \\S+，這段期間目標 T 有其他部署嘗試（批次 X1 的 \\S+），'+
      '目標現在跑的是批次 X1 部署的版本 '+f.C3.slice(0,12)+'，已不是這一場開始時跑的版本，這一場不會算數。請照正常部署流程（segment-tests\\.cjs build、deploy-check、deploy）'+
      '重新部署批次 B1，讀回成功（deploy_success）後在目標上重跑短測再登記。換版前已跑完的那一場，照實際的開始與結束時間登記仍然算數$'));
    assert.deepEqual(f.runs(),[]);
    assert.deepEqual([f.deploy(f.check(f.build('B1',f.C1))).kind,f.installed()],['deploy_success',f.C1],'the redeploy the refusal names');
    wait(20);
    assert.equal(f.record('B1',f.C1,new Date().toISOString()).recorded,true,'the run after the redeploy counts');
    assert.deepEqual(f.runs().map(r=>[r.batchId,r.deployBatchId]),[['B1','B1']]);
  });
  // While the target still runs the deploy the run started on, here after another attempt that never started, a rerun
  // on the target tests it, so the refusal still says to rerun there, and the rerun counts.
  test(platform+' a run during which another attempt on the target did not start is refused with a rerun on the target, which counts',t=>{
    const f=deployFixture(t,platform);
    otherChain(f);
    deployedBatch(f);
    f.call('test-batch','freeze',{batchId:'X1',segment:'S2',target:'T',environment:'sandbox',commit:f.C3,
      cases:[{id:'qB',feature:'fB',criteria:['B'],dependsOn:[],expected:'ok',evidence:path.join(f.root,'evidence','X1-qB.json')}]},{user:'sup'});
    const built=f.call('segment-tests','build',{batchId:'X1',segment:'S2',target:'T',commit:f.C3});
    const permit=f.call('segment-tests','deploy-check',{batchId:'X1',segment:'S2',target:'T',commit:f.C3,buildId:built.buildId});
    const started=new Date().toISOString();
    fs.writeFileSync(path.join(f.dir,'deploy-down'),'');
    f.raw('segment-tests','deploy',{checkId:permit.checkId});
    fs.rmSync(path.join(f.dir,'deploy-down'));
    assert.deepEqual([f.events().filter(e=>e.kind==='deploy_not_started').length,f.installed()],[1,f.C1],'X1 never started, so the target still runs C1');
    const said=f.record('B1',f.C1,started,{ok:false});
    assert.match(said,new RegExp('^這場短測開始於 '+started.replace(/[.]/g,'\\.')+'、結束於 \\S+，這段期間目標 T 有其他部署嘗試（批次 X1 的 \\S+），'+
      '測的不一定是同一個版本，不會算數。請等目標上的部署都讀回結果後，在目標上重跑短測，登記起訖之間沒有其他部署嘗試的那一場$'));
    wait(20);
    assert.equal(f.record('B1',f.C1,new Date().toISOString()).recorded,true,'the rerun on the target counts');
    assert.deepEqual(f.runs().map(r=>[r.batchId,r.deployBatchId]),[['B1','B1']]);
  });
  test(platform+' a run that ended before another chain replaced the target and is recorded after it still counts',t=>{
    const f=deployFixture(t,platform),replace=otherChain(f);
    deployedBatch(f);
    const started=new Date().toISOString();
    wait(20);
    const finished=new Date().toISOString();
    replace();
    assert.equal(f.record('B1',f.C1,started,{finishedAt:finished}).recorded,true);
    assert.deepEqual(f.runs().map(r=>[r.batchId,r.deployBatchId]),[['B1','B1']]);
    f.revise('B2','B1',f.C2,['qA']);
    assert.deepEqual([f.deploy(f.check(f.build('B2',f.C2))).kind,f.installed()],['deploy_success',f.C2]);
  });
  // The ruling's sealed case: B1 deployed and collected, the supervisor froze the next candidate before B1's run was
  // recorded, which sealed B1, and another feature set took the target. B1 can deploy no more and no run after the
  // replacement tests its deploy, so that run is refused as one B1 does not owe, and the revision deploys with B1's
  // deploy listed as untested.
  test(platform+' a sealed batch whose deploy another chain replaced owes no run, and its revision deploys with that deploy listed as untested',t=>{
    const f=deployFixture(t,platform),replace=otherChain(f);
    deployedBatch(f);
    f.revise('B2','B1',f.C2,['qA']);
    replace();
    wait(20);
    assert.match(f.record('B1',f.C1,new Date().toISOString(),{ok:false}),new RegExp('不會算數。批次 B1 已由 B2 接續封存，不會再部署，這一場不用登記。'+
      '目標換成別的版本、部署也都讀回結果後，B2 部署前不會要求這次部署的短測'));
    assert.deepEqual(f.runs(),[]);
    const check=f.check(f.build('B2',f.C2));
    assert.match(check.untestedDeploys.join(),new RegExp('^批次 B1 部署到目標 T 的版本 '+f.C1.slice(0,12)+'（嘗試 \\S+），區段 S1 還沒登記短測，'+
      '目標就換成批次 X1 部署的版本 '+f.C3.slice(0,12)+'（嘗試 \\S+，\\S+ 讀回成功），這次部署從沒被短測測到'),'the deploy no run tested is named, never dropped');
    assert.deepEqual([f.deploy(check).kind,f.installed()],['deploy_success',f.C2],'the revision is not stranded');
  });
  // A6 review finding 3, sealed: the first refusal said to rerun on the target, and the rerun was then told B1 owes no
  // run. The first refusal now says so, and the revision deploys with B1's deploy listed as untested, as it says.
  test(platform+' a sealed batch\'s run during which another chain replaced the target is told at once that it owes no run',t=>{
    const f=deployFixture(t,platform),replace=otherChain(f);
    deployedBatch(f);
    f.revise('B2','B1',f.C2,['qA']);
    const started=new Date().toISOString();
    replace();
    assert.match(f.record('B1',f.C1,started,{ok:false}),new RegExp('^這場短測開始於 '+started.replace(/[.]/g,'\\.')+'、結束於 \\S+，這段期間目標 T 有其他部署嘗試（批次 X1 的 \\S+），'+
      '目標現在跑的是批次 X1 部署的版本 '+f.C3.slice(0,12)+'，已不是這一場開始時跑的版本，這一場不會算數。批次 B1 已由 B2 接續封存，不會再部署，這一場不用登記。'+
      '目標換成別的版本、部署也都讀回結果後，B2 部署前不會要求這次部署的短測，部署前檢查會把它列在 untestedDeploys，標明從沒被短測測到。'));
    const check=f.check(f.build('B2',f.C2));
    assert.match(check.untestedDeploys.join(),/^批次 B1 部署到目標 T 的版本 \S+（嘗試 \S+），區段 S1 還沒登記短測，目標就換成批次 X1 部署的版本/,'listed, as the refusal said');
    assert.deepEqual([f.deploy(check).kind,f.installed()],['deploy_success',f.C2]);
  });
  // A6 review finding 4: a sealed batch's refusal said its deploy would be listed as untested, though a run recorded
  // under its revision had tested it. The refusal now says which run tested it, and the chain is neither asked for a
  // run of that deploy nor shown it as untested.
  test(platform+' a sealed batch whose deploy a run under its revision tested is told so, and the chain never lists that deploy',t=>{
    const f=deployFixture(t,platform);
    liveRevision(f);
    const started=new Date().toISOString();
    assert.equal(f.record('B2',f.C1,started).recorded,true);
    f.revise('B3','B2',f.C2,['qA']);
    assert.deepEqual([f.deploy(f.check(f.build('B3',f.C2))).kind,f.installed()],['deploy_success',f.C2]);
    wait(20);
    const said=f.record('B1',f.C1,new Date().toISOString(),{ok:false});
    assert.match(said,new RegExp('不會算數。批次 B1 已由 B2 接續封存，不會再部署，這一場不用登記。批次 B1 的部署已由開始於 '+started.replace(/[.]/g,'\\.')+
      ' 的那一場短測測到（登記在批次 B2 名下），部署前檢查已算它測過，不會再要求短測，也不會列在 untestedDeploys$'));
    assert.ok(!said.includes('會把它列在'),said);
    f.answer('B3',f.C2,'qA');
    assert.equal(f.record('B3',f.C2,new Date().toISOString()).recorded,true);
    f.revise('B4','B3',f.C3,['qA']);
    const next=f.check(f.build('B4',f.C3));
    assert.deepEqual([next.problems,next.untestedDeploys],[[],undefined],'the deploy the run tested is neither asked for nor listed');
    assert.deepEqual([f.deploy(next).kind,f.installed()],['deploy_success',f.C3]);
  });
  // A6 review finding 1: both refusals of a second copy said to continue B2, which B3 had already continued, and a
  // freeze from B2 is refused. They now name the batch the chain is open at, and that freeze is taken.
  test(platform+' a resent or second run of a batch its chain has moved past names the open batch to continue, and that freeze is taken',t=>{
    const f=deployFixture(t,platform);
    liveRevision(f);
    const started=new Date().toISOString();
    assert.equal(f.record('B2',f.C1,started).recorded,true);
    f.revise('B3','B2',f.C2,['qA']);
    const retest=/要重測，請監督以修訂批次接續 B3（test-batch\.cjs freeze 附 previousBatchId、impact、reason 與 receipt），凍結後重跑短測，用新批次的 batchId 登記$/;
    assert.match(f.record('B1',f.C1,started,{ok:false}),retest,'the same run resent under B1');
    wait(20);
    const second=f.record('B2',f.C1,new Date().toISOString(),{ok:false});
    assert.match(second,/^批次 B2 的區段 S1 已登記開始於 /);
    assert.match(second,retest,'another run of B2');
    assert.equal(f.revise('B4','B3',f.C2,['qA']).batchId,'B4','the retest the refusals name, a revision of B3 on its candidate, is frozen');
  });
  // Same class as finding 1: a refusal for a batch two revisions back named its own successor as the batch to deploy,
  // though that successor was sealed too. It now names the batch the chain deploys next, which deploys and records.
  test(platform+' a refusal for a sealed batch names the batch its chain deploys next, which deploys and records its run',t=>{
    const f=deployFixture(t,platform),replace=otherChain(f);
    deployedBatch(f);
    f.revise('B2','B1',f.C2,['qA']);
    f.revise('B3','B2',f.C2,['qA']);
    replace();
    wait(20);
    assert.match(f.record('B1',f.C1,new Date().toISOString(),{ok:false}),/批次 B1 已由 B2 接續封存，不會再部署，這一場不用登記。目標換成別的版本、部署也都讀回結果後，B3 部署前不會要求這次部署的短測/);
    assert.match(f.record('B2',f.C2,new Date().toISOString(),{ok:false}),
      /批次 B2 沒有部署到目標 T 過，已由 B3 接續封存，之後也不會再部署，這一場不是在部署後的目標上跑的，不用登記。請在 B3 部署成功後登記 B3 的短測$/);
    const check=f.check(f.build('B3',f.C2));
    assert.match(check.untestedDeploys.join(),/^批次 B1 部署到目標 T 的版本 /);
    assert.deepEqual([f.deploy(check).kind,f.installed()],['deploy_success',f.C2],'B3 deploys, as the refusal said');
    f.answer('B3',f.C2,'qA');
    wait(20);
    assert.equal(f.record('B3',f.C2,new Date().toISOString()).recorded,true,'and its run is recorded');
  });
  // Same class in test-batch.cjs: an answer for a batch two revisions back was refused with that batch's successor as the
  // place to answer, though the successor was sealed too, so the answer was refused once more. Both scripts now take the
  // batch the chain is open at from test-batch.cjs openBatch, and the batch the refusal names takes the answer.
  test(platform+' an answer for a batch two revisions back names the batch in progress, which takes it',t=>{
    const f=deployFixture(t,platform);
    f.freeze('B1',f.C1);
    f.answer('B1',f.C1,'qA');
    f.revise('B2','B1',f.C1,['qA']);
    f.revise('B3','B2',f.C1,['qA']);
    const file=save(path.join(f.root,'evidence','B1-qA2.json'),{id:'qA2',commit:f.C1,batchId:'B1',outcome:'PASS'});
    assert.match(f.call('test-batch','result',{batchId:'B1',id:'qA2',commit:f.C1,environment:'sandbox',evidence:file,outcome:'PASS'},{ok:false}),
      /批次 B1 已由 B2 接續並封存，未完成的題目已轉入進行中的批次 B3：請在 B3 登記$/);
    assert.equal(f.answer('B3',f.C1,'qA2').batchId,'B3','the batch the refusal names takes the answer');
  });
}
