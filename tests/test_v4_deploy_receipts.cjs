'use strict';
// Deployment receipts (V4 group 21, #066) and same-version testing, third-round review r3_batch_deploy findings 2, 3, 6
// and 8. Each test pins why the behavior matters:
// - a target keeps the candidate a batch still collecting results tests on it, so every answer of that batch describes
//   the version the target really ran (finding 2);
// - one preflight starts one deploy whichever LONG_TASK_HOME each process uses, so one permit never writes a target
//   twice (finding 3);
// - a changed or lost artifact is never deployed, and the same build conditions build again with a record of the build
//   it replaces, so recovery needs no hand editing and leaves a receipt (finding 6);
// - source and dot run a registered deploy script as bash does, so the watcher counts that deploy (finding 8);
// - every deploy of a batch's revision chain, on any target, has its smoke run recorded before the next deploy, so a
//   failure seen on a target the chain left is still counted (ruling on remaining risk 7);
// - a launcher with options in front of a registered deploy script still runs it, so the watcher counts that deploy,
//   while legacy detection stays as v1.33.0 had it (ruling on remaining risk 1).
// - a deploy another chain replaced before its run was recorded no longer holds the chain, since no run can test it,
//   and deploy-check lists it as untested. While an attempt on its target has no readback, what the target runs is
//   not known, so its run is still asked for (fifth-round R5B-4 ruling).
// Tests deploy only to a folder under the test's temporary root and never write the project repository.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync,spawn,execFileSync}=require('node:child_process');
const {once}=require('node:events');
const test=require('node:test'),assert=require('node:assert/strict');
// The writers refuse a Codex subagent (rework.cjs mainlineOnly), and this test process may itself run inside one.
delete process.env.CODEX_THREAD_ID;delete process.env.CODEX_SESSION_ID;
const ROOT=path.resolve(__dirname,'..');
const PLATFORMS={codex:'codex/.agents/skills/long-task-supervisor/scripts','claude-code':'claude-code/.claude/skills/long-task-supervisor/scripts'};
const save=(file,x)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(x));return file;};
const lines=file=>fs.existsSync(file)?fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)):[];
const SEGMENTS={S1:['A','A2'],S2:['B']};
// Two commits of a sandbox repository: two different candidates for the same target.
function sandboxRepo(dir,home){
  fs.mkdirSync(dir);
  const git=(...args)=>execFileSync('git',['-c','user.name=fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','-C',dir,...args],
    {encoding:'utf8',env:{PATH:process.env.PATH,HOME:home,GIT_CONFIG_NOSYSTEM:'1'},stdio:['ignore','pipe','pipe']}).trim();
  git('init','-q');
  return ['v1','v2'].map(v=>{fs.writeFileSync(path.join(dir,'app.txt'),v+'\n');git('add','app.txt');git('commit','-q','-m',v);return git('rev-parse','HEAD');});
}
// The registered entry of a local test target. It installs the artifact it is given, and its readback reports the commit
// and the artifact the target actually holds. A file named slow-preflight in the target folder slows the preflight.
// A file named readback-down makes the readback fail, so the deploy's outcome is unknown until deploy-reconcile reads it.
const ADAPTER=deployment=>`#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),crypto=require('node:crypto');
const x=JSON.parse(fs.readFileSync(0,'utf8')),phase=process.argv[2];
const out={target:x.target,environment:x.environment,challenge:x.challenge,ok:true};
if(phase==='build'){
  fs.copyFileSync(x.sourceArchive,x.artifact);
  out.commit=x.commit;
}else if(phase==='preflight'){
  if(fs.existsSync('slow-preflight'))Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1500);
}else if(phase==='deploy'){
  require(${JSON.stringify(deployment)}).claim(x);
  fs.appendFileSync('writes',x.attemptId+'\\n');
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
// targets names the delivery targets, each with its own folder, entry and authorization. The first is the default.
function fixture(t,platform,{targets=['T']}={}){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lt-deploy-receipts-'))),run=path.join(root,'run'),home=path.join(root,'home');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(run);fs.mkdirSync(home);
  const scripts=path.join(ROOT,PLATFORMS[platform]),repo=path.join(root,'repo'),[C1,C2]=sandboxRepo(repo,home);
  const actor=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID',executorId='exec',supervisorId='sup';
  const env={...process.env,CODEX_THREAD_ID:'',CODEX_SESSION_ID:'',CLAUDE_SESSION_ID:'',LONG_TASK_HOME:home,LONG_TASK_TELEMETRY_DIR:path.join(root,'archive')};
  const target=targets[0],environment='sandbox',lane='main';
  const places=Object.fromEntries(targets.map((name,i)=>{
    const dir=path.join(root,i?'target-'+name:'target');
    return [name,{dir,adapter:path.join(dir,'entry.cjs'),authorization:path.join(root,i?'approved-'+name+'.json':'approved.json')}];
  })),{dir}=places[target];
  save(path.join(run,'binding.json'),{platform,workflowVersion:11,workflowRevision:4,executorId,supervisorId,allowedRoots:[root],projectRoot:repo});
  save(path.join(run,'contract.json'),{goal:'deployment receipts',criteria:Object.values(SEGMENTS).flat().map(id=>({id}))});
  save(path.join(run,'segments.json'),{segments:Object.entries(SEGMENTS).map(([id,criteria])=>({id,criteria,dependsOn:[],
    smoke:{scenarios:criteria.map(c=>({id:'q'+c,criteria:[c],dependsOn:[],endToEnd:true,maxMinutes:1})),handoffs:[]}}))});
  for(const [name,place] of Object.entries(places)){
    save(place.authorization,{target:name,environment,lane,timeoutMs:30000,commits:[C1,C2],evidence:'local fixture'});
    fs.mkdirSync(place.dir);fs.writeFileSync(place.adapter,ADAPTER(path.join(scripts,'deployment.cjs')),{mode:0o700});
  }
  require(path.join(scripts,'segment-tests.cjs')).writeDeploy(run,{commands:['bash ./release.sh'],minutes:1,repo,
    targets:Object.entries(places).map(([name,place])=>({target:name,environment,lane,adapter:place.adapter,authorization:place.authorization,
      dependencies:'pinned',parameters:'none',buildEnvironment:'sandbox'}))});
  let seq=0;
  const args=(script,op,data)=>[path.join(scripts,script+'.cjs'),op,run,save(path.join(root,'in',String(++seq)+'.json'),data)];
  // ok:false expects exit 1. A refused deploy-check still prints its row; any other refusal returns the error message.
  function call(script,op,data,{ok=true,user=executorId}={}){
    const r=spawnSync(process.execPath,args(script,op,data),{env:{...env,[actor]:user},encoding:'utf8',timeout:60000});
    assert.equal(r.status,ok?0:1,[script,op,r.stdout,r.stderr,r.error].join(' '));
    return r.stdout.trim()?JSON.parse(r.stdout):r.stderr.trim();
  }
  const evidence=(batchId,id)=>path.join(root,'evidence',batchId+'-'+id+'.json');
  const freeze=(batchId,segment,commit,extra={})=>call('test-batch','freeze',{batchId,segment,target,environment,commit,
    cases:SEGMENTS[segment].map(c=>({id:'q'+c,feature:'f'+c,criteria:[c],dependsOn:[],expected:'ok',evidence:evidence(batchId,'q'+c)})),...extra},{user:supervisorId});
  // write:false sends a second, different report on the evidence already filed for the question.
  function answer(batchId,commit,id,outcome='PASS',defect,{ok=true,write=true}={}){
    const file=evidence(batchId,id);
    if(write)save(file,{id,commit,batchId,outcome,...(defect?{defect}:{})});
    return call('test-batch','result',{batchId,id,commit,environment,evidence:file,outcome,...(defect?{defect}:{})},{ok});
  }
  // The run of one batch reports each question the batch settled, with the batch's own result and original, as record
  // requires. A question the batch never settled is left out, and record marks it carried once a revision sealed the batch.
  function record(batchId,segment,commit,startedAt,finishedAt=new Date().toISOString()){
    const b=JSON.parse(fs.readFileSync(path.join(run,'test-batches.json'),'utf8')).batches.find(x=>x.batchId===batchId);
    return call('segment-tests','record',{segment,batchId,commit,startedAt,finishedAt,
      scenarios:b.results.filter(r=>!b.conflicts.some(c=>c.id===r.id)).map(r=>({id:r.id,outcome:r.outcome==='BLOCKED'?'SKIPPED':r.outcome,
        ...(r.defect?{defect:r.defect}:{}),...(r.blockedBy?{blockedBy:r.blockedBy}:{}),evidence:[r.proof.path]}))});
  }
  const build=(batchId,segment,commit,where=target)=>call('segment-tests','build',{batchId,segment,target:where,commit});
  const check=(row,ok=true)=>call('segment-tests','deploy-check',{batchId:row.batchId,segment:row.segment,target:row.target,commit:row.commit,buildId:row.buildId},{ok});
  const deploy=(row,ok=true)=>call('segment-tests','deploy',{checkId:row.checkId},{ok});
  const events=()=>lines(path.join(run,'deployment-events.jsonl'));
  const installed=(where=target)=>fs.readFileSync(path.join(places[where].dir,'installed.commit'),'utf8');
  return {root,run,dir,env,actor,args,C1,C2,call,freeze,answer,record,build,check,deploy,events,installed};
}
// supervisor-clock.cjs keeps shellCommands to itself. The function uses nothing outside its own text, so the Codex
// splitter under test is that text evaluated alone. Claude Code exports the same function from activity-correlation.cjs.
function splitter(platform){
  const scripts=path.join(ROOT,PLATFORMS[platform]);
  if(platform==='claude-code')return require(path.join(scripts,'activity-correlation.cjs')).shellCommands;
  const source=fs.readFileSync(path.join(scripts,'supervisor-clock.cjs'),'utf8').match(/^function shellCommands\(command\)\{[\s\S]*?\n\}$/m)[0];
  return new Function(source+'\nreturn shellCommands;')();
}
test('both platforms ship the same deployment code',()=>{
  for(const name of ['deployment.cjs','segment-tests.cjs','test-batch.cjs'])
    assert.equal(fs.readFileSync(path.join(ROOT,PLATFORMS.codex,name),'utf8'),fs.readFileSync(path.join(ROOT,PLATFORMS['claude-code'],name),'utf8'),name);
});
for(const platform of Object.keys(PLATFORMS)){
  // Finding 2: another segment's batch on the same target froze, built and deployed a new candidate while the first batch
  // was still collecting, and the first batch's later answers were recorded as results of a version the target no longer
  // ran. The target now keeps the candidate until every batch testing it there is collected or sealed by a revision.
  test(platform+' a target keeps the candidate a batch still tests on it until that batch is collected',t=>{
    const f=fixture(t,platform);
    f.freeze('B1','S1',f.C1);
    assert.equal(f.deploy(f.check(f.build('B1','S1',f.C1))).kind,'deploy_success');
    assert.equal(f.answer('B1',f.C1,'qA','FAIL','D1').collected,false);
    f.freeze('B2','S2',f.C2);
    const other=f.build('B2','S2',f.C2);
    const held=f.check(other,false),why=held.problems.join();
    assert.equal(held.ok,false);
    assert.match(why,/批次 B1（尚未登記 qA2）還在這個版本上測/,'the refusal names the batch and the question still open');
    assert.match(why,/test-batch\.cjs result/,'and says how to finish it');
    assert.equal(f.installed(),f.C1);
    // The open question is answered on the version the target really runs. A failure does not hold the target once collected.
    assert.equal(f.answer('B1',f.C1,'qA2').collected,true);
    const permit=f.check(other);
    assert.equal(permit.ok,true);
    // A second, different report on a filed question reopens the batch. The deploy re-checks and refuses the old permit.
    assert.match(f.answer('B1',f.C1,'qA2','FAIL','D2',{ok:false,write:false}),/衝突/);
    assert.match(f.deploy(permit,false),/批次 B1（1 筆結果衝突待補驗）/);
    // The supervisor's retest batch on the same candidate seals B1 and now holds the target in its place.
    const receipt=save(path.join(f.root,'B1r-decision.json'),{previousBatchId:'B1',batchId:'B1r',commit:f.C1,reason:'retest the conflicting report',impact:['qA2']});
    f.freeze('B1r','S1',f.C1,{previousBatchId:'B1',impact:['qA2'],reason:'retest the conflicting report',receipt});
    assert.match(f.check(other,false).problems.join(),/批次 B1r（尚未登記 qA、qA2）/);
    f.answer('B1r',f.C1,'qA','FAIL','D1');
    assert.equal(f.answer('B1r',f.C1,'qA2').collected,true);
    const moved=f.deploy(f.check(other));
    assert.deepEqual([moved.kind,moved.batchId,f.installed()],['deploy_success','B2',f.C2]);
    assert.equal(fs.readFileSync(path.join(f.dir,'writes'),'utf8').split('\n').filter(Boolean).length,2,'one write per deployed candidate');
  });
  // Finding 3: the permit and the journal belong to the task, while the target lock lives under LONG_TASK_HOME. Two
  // processes with different homes both passed the early one-use check, and each reserved, claimed and wrote the target.
  test(platform+' one preflight starts one deploy even when two processes use different LONG_TASK_HOME',async t=>{
    const f=fixture(t,platform);
    f.freeze('B1','S1',f.C1);
    const {checkId}=f.check(f.build('B1','S1',f.C1));
    fs.writeFileSync(path.join(f.dir,'slow-preflight'),'');
    const home2=path.join(f.root,'home2');fs.mkdirSync(home2);
    const results=await Promise.all([{},{LONG_TASK_HOME:home2}].map(async extra=>{
      const child=spawn(process.execPath,f.args('segment-tests','deploy',{checkId}),{env:{...f.env,[f.actor]:'exec',...extra}});
      let out='',err='';child.stdout.on('data',d=>out+=d);child.stderr.on('data',d=>err+=d);
      const [code]=await once(child,'close');
      return {code,out,err};
    }));
    assert.deepEqual(results.map(r=>r.code).sort(),[0,1],JSON.stringify(results));
    assert.match(results.find(r=>r.code===1).err,/一次預檢只可啟動一次/);
    assert.equal(JSON.parse(results.find(r=>r.code===0).out).kind,'deploy_success');
    const own=f.events().filter(e=>e.checkId===checkId);
    assert.deepEqual(['deploy_reserved','deploy_attempt','deploy_success'].map(kind=>own.filter(e=>e.kind===kind).length),[1,1,1]);
    assert.equal(fs.readFileSync(path.join(f.dir,'writes'),'utf8').split('\n').filter(Boolean).length,1,'the target was written once');
    // The refused process reserved nothing, so neither home keeps a target lock that would block the next deploy.
    for(const home of [f.env.LONG_TASK_HOME,home2]){
      const locks=path.join(home,'deployment-targets');
      assert.deepEqual(fs.existsSync(locks)?fs.readdirSync(locks).filter(name=>name.endsWith('.json')):[],[]);
    }
  });
  // Finding 6: after its artifact was changed the same build conditions could only fail on the hash, and after it was
  // removed build crashed with ENOENT. A damaged artifact is now refused in words and replaced by a recorded rebuild.
  test(platform+' a changed or lost artifact is never deployed, and the same build conditions build again with a record',t=>{
    const f=fixture(t,platform);
    f.freeze('B1','S1',f.C1);
    const artifact=row=>path.join(f.run,'builds',row.buildId);
    const first=f.build('B1','S1',f.C1);
    assert.equal(first.kind,'build');
    fs.chmodSync(artifact(first),0o600);fs.appendFileSync(artifact(first),'changed');
    const changed=f.check(first,false).problems.join();
    assert.match(changed,/雜湊/);
    assert.match(changed,/重新執行 build/,'the refusal says how to recover');
    const second=f.build('B1','S1',f.C1);
    assert.equal(second.kind,'build','a changed artifact is not reused');
    assert.notEqual(second.buildId,first.buildId);
    assert.equal(second.replaces,first.buildId);
    assert.match(second.replacedBecause,/雜湊/);
    assert.match(f.check(first,false).problems.join(),/雜湊/,'the changed artifact stays refused after the rebuild');
    fs.rmSync(artifact(second));
    const lost=f.check(second,false).problems.join();
    assert.match(lost,/遺失/);
    assert.doesNotMatch(lost,/ENOENT/);
    const third=f.build('B1','S1',f.C1);
    assert.deepEqual([third.kind,third.replaces],['build',second.buildId]);
    assert.match(third.replacedBecause,/遺失/);
    assert.equal(f.build('B1','S1',f.C1).kind,'build_reused','an intact artifact is still reused');
    const done=f.deploy(f.check(third));
    assert.deepEqual([done.kind,done.buildId],['deploy_success',third.buildId]);
    // Each rebuild's start and receipt name the build it replaces and why.
    for(const kind of ['build_started','build'])
      assert.deepEqual(f.events().filter(e=>e.kind===kind).map(e=>e.replaces??null),[null,first.buildId,second.buildId],kind);
  });
  // Ruling on remaining risk 7: a revision may move to another delivery target, and deploy-check asked only for the
  // last deploy on the target being deployed, and none when that deploy had the same commit. The run of the deploy on
  // the target the chain left was never asked for, so the failures it saw went uncounted. Every deploy of the chain, on
  // any target and of any commit, now needs its run first. The sealed batch records it from the results it already
  // has, so the old target need not run again.
  test(platform+' a revision moving to another target records the run of the deploy it left before deploying',t=>{
    const f=fixture(t,platform,{targets:['T1','T2']});
    f.freeze('B1','S1',f.C1,{target:'T1'});
    assert.equal(f.deploy(f.check(f.build('B1','S1',f.C1,'T1'))).kind,'deploy_success');
    const startedAt=new Date().toISOString();
    f.answer('B1',f.C1,'qA','FAIL','D1');
    assert.equal(f.answer('B1',f.C1,'qA2').collected,true);
    // The same candidate moves to T2. Nothing measured on T1 says anything about T2, so every question runs again there.
    const receipt=save(path.join(f.root,'B2-decision.json'),{previousBatchId:'B1',batchId:'B2',commit:f.C1,reason:'deliver to T2',impact:[]});
    const b2=f.freeze('B2','S1',f.C1,{target:'T2',previousBatchId:'B1',impact:[],reason:'deliver to T2',receipt});
    assert.deepEqual([...b2.pending].sort(),['qA','qA2']);
    const moved=f.build('B2','S1',f.C1,'T2');
    const why=f.check(moved,false).problems.join();
    assert.match(why,/批次 B1 部署到目標 T1 的版本 \S+，區段 S1 還沒登記短測/,'the refusal names the batch, the target it left and the segment');
    assert.match(why,/batchId 填 B1/,'and says how to record it');
    const r=f.record('B1','S1',f.C1,startedAt);
    assert.deepEqual([r.recorded,r.failedCriteria],[true,['A']]);
    assert.ok(lines(path.join(f.run,'acceptance-history.jsonl')).some(h=>h.criterionId==='A'&&h.outcome==='FAIL'&&h.source==='smoke'),
      'the failure seen on T1 counts against its criterion');
    const done=f.deploy(f.check(moved));
    assert.deepEqual([done.kind,done.batchId,done.target,f.installed('T2'),f.installed('T1')],['deploy_success','B2','T2',f.C1,f.C1]);
  });
  // A batch tests one commit on one target and records one run per segment, so that run stands for each of its deploys.
  // When another segment's batch took the target and this batch deployed again, asking for a run after each deploy would
  // strand the chain: record keeps one run per batch and segment, so the second run could never be recorded.
  test(platform+' one recorded run stands for every deploy of its batch, so a redeployed batch does not strand its revision',t=>{
    const f=fixture(t,platform,{targets:['T','T2']});
    f.freeze('B1','S1',f.C1);
    const once=f.build('B1','S1',f.C1);
    f.deploy(f.check(once));
    const startedAt=new Date().toISOString();
    f.answer('B1',f.C1,'qA');
    assert.equal(f.answer('B1',f.C1,'qA2').collected,true);
    const finishedAt=new Date().toISOString();
    // Another segment's batch takes the target once B1 is collected, and B1 then deploys its candidate there again.
    f.freeze('B9','S2',f.C2);
    f.deploy(f.check(f.build('B9','S2',f.C2)));
    assert.equal(f.answer('B9',f.C2,'qB').collected,true);
    // T no longer runs B1's deploy and no run after this point could test it, so deploying B1 again is not held for
    // that run, and the check lists the deploy as one no smoke run has tested so far.
    assert.match(f.check(once).untestedDeploys.join(),/^批次 B1 部署到目標 T 的版本 \S+（嘗試 \S+），區段 S1 還沒登記短測，目標就換成批次 B9 部署的版本/);
    // The run that ran while T still ran B1's deploy, recorded after the replacement, counts for that deploy.
    f.record('B1','S1',f.C1,startedAt,finishedAt);
    const again=f.check(once);
    assert.equal(again.untestedDeploys,undefined,'the run recorded since tested that deploy');
    assert.equal(f.deploy(again).batchId,'B1');
    assert.equal(f.installed(),f.C1);
    // T still runs B1's candidate, and B9's candidate is already open on T, so the revision delivers to T2.
    const receipt=save(path.join(f.root,'B2-decision.json'),{previousBatchId:'B1',batchId:'B2',commit:f.C1,reason:'deliver to T2',impact:[]});
    f.freeze('B2','S1',f.C1,{target:'T2',previousBatchId:'B1',impact:[],reason:'deliver to T2',receipt});
    assert.equal(f.check(f.build('B2','S1',f.C1,'T2')).ok,true,'the run recorded after the first deploy of B1 also stands for its second deploy');
  });
  // The ruling's first condition on R5B-4: while an attempt on a target has no readback, what the target runs is not
  // known. B1's deploy may be back on T1, so it is not taken as replaced and its run is still asked for, with the attempt
  // to read back. Once read back, T1 runs B1's candidate again, and the run after that deploy lets the chain move on.
  test(platform+' while an attempt on the target a deploy left has no readback, its run is still asked for, and once read back the chain moves on',t=>{
    const f=fixture(t,platform,{targets:['T1','T2']});
    f.freeze('B1','S1',f.C1,{target:'T1'});
    const once=f.build('B1','S1',f.C1,'T1');
    f.deploy(f.check(once));
    f.answer('B1',f.C1,'qA');
    assert.equal(f.answer('B1',f.C1,'qA2').collected,true);
    f.freeze('B9','S2',f.C2,{target:'T1'});
    f.deploy(f.check(f.build('B9','S2',f.C2,'T1')));
    assert.equal(f.answer('B9',f.C2,'qB').collected,true);
    // B1 deploys its candidate on T1 again, and that readback fails.
    const permit=f.check(once);
    fs.writeFileSync(path.join(f.dir,'readback-down'),'');
    spawnSync(process.execPath,f.args('segment-tests','deploy',{checkId:permit.checkId}),{env:{...f.env,[f.actor]:'exec'},encoding:'utf8',timeout:60000});
    assert.equal(f.events().filter(e=>e.kind==='deploy_unknown').length,1,'the outcome is unknown');
    const {attemptId}=f.events().findLast(e=>e.kind==='deploy_reserved');
    const receipt=save(path.join(f.root,'B2-decision.json'),{previousBatchId:'B1',batchId:'B2',commit:f.C1,reason:'deliver to T2',impact:[]});
    f.freeze('B2','S1',f.C1,{target:'T2',previousBatchId:'B1',impact:[],reason:'deliver to T2',receipt});
    const moved=f.build('B2','S1',f.C1,'T2');
    const held=f.check(moved,false);
    assert.match(held.problems.join(),new RegExp('批次 B1 部署到目標 T1 的版本 \\S+，區段 S1 還沒登記短測.*目標上還有沒讀回結果的部署嘗試（批次 B1 的 '+attemptId+
      '），目標現在跑哪個版本還不確定，先用 segment-tests\\.cjs deploy-reconcile'),'an unknown outcome is never taken as a replacement');
    assert.equal(held.untestedDeploys,undefined);
    fs.rmSync(path.join(f.dir,'readback-down'));
    f.call('segment-tests','deploy-reconcile',{attemptId});
    assert.ok(f.events().some(e=>e.kind==='deploy_success'&&e.attemptId===attemptId),'read back, T1 runs B1\'s candidate again');
    f.record('B1','S1',f.C1,new Date().toISOString());
    assert.deepEqual([f.deploy(f.check(moved)).kind,f.installed('T2')],['deploy_success',f.C1]);
  });
}
// Finding 8: env, sudo, bash -c and zsh were recognized, but source and dot, the shell's own ways to run a script, were not.
test('source and dot run a registered deploy script on both platforms, and legacy detection stays as it was',()=>{
  for(const platform of Object.keys(PLATFORMS)){
    const api=require(path.join(ROOT,PLATFORMS[platform],'segment-tests.cjs')),split=splitter(platform);
    const v4=['bash ./release.sh',{adapters:['/srv/target/entry.cjs']}];
    for(const line of ['source ./09-deploy.local.sh','. ./09-deploy.local.sh','source ops/09-deploy.local.sh staging','cd ops && . ./09-deploy.local.sh',
      'source "./local tools/09-deploy.local.sh"'])
      assert.equal(api.deployHit([line],v4,split),'09-deploy.local.sh',platform+' '+line);
    for(const line of ['source ./09-deploy.local.sh --dry-run','. ./09-deploy.local.sh --dry-run','cat ./09-deploy.local.sh','source venv/bin/activate',
      'source deploy.env','. ~/.zshrc'])
      assert.equal(api.deployHit([line],v4,split),null,platform+' '+line);
    // A legacy run registers only command strings and keeps v1.33.0 detection, which matches the registered command itself.
    assert.equal(api.deployHit(['source ./09-deploy.local.sh'],['./09-deploy.local.sh'],split),null,platform);
    assert.equal(api.deployHit(['./09-deploy.local.sh staging'],['./09-deploy.local.sh'],split),'./09-deploy.local.sh',platform);
  }
});
// Ruling on remaining risk 1: a registered deploy script run behind a launcher with options (nice -n, sudo -u, env -i,
// stdbuf -oL and others), through eval, dash or ksh, or with interpreter options such as node --require went unseen,
// because the shared split drops launcher words only when no option follows them. The V4 watcher reads launchers and
// their options by rule. A line that only reads, lists or checks a script stays unseen, npm, make and yarn stay not
// intercepted (references/deployment.md), and legacy detection stays as v1.33.0 had it.
test('launchers with options, eval, dash and ksh run a registered deploy script on both platforms, and legacy stays as it was',()=>{
  const script='09-deploy.local.sh';
  const hits=[['nice -n 10 ./'+script],['nice -10 ./'+script],['setsid -f ./'+script],['caffeinate -dimsu ./'+script],['caffeinate -t 3600 ./'+script],
    ['stdbuf -oL ./'+script],['stdbuf -o L -e L ./'+script],['doas -u deploy ./'+script],['sudo -u deploy ./'+script],['sudo -E bash '+script],
    ['sudo -iu deploy ./'+script],['sudo --user=deploy -H -- ./'+script],['env -i bash '+script],['env -i PATH=/usr/bin bash '+script],['/usr/bin/env -u HOME ./'+script],
    ['builtin source ./'+script],['command -p ./'+script],['eval ./'+script],['eval "./'+script+'"'],['eval "./'+script+' --prod"'],['bash -c "eval ./'+script+'"'],
    ['dash '+script],['ksh '+script],
    ['dash -c "./'+script+'"'],['ksh -c "./'+script+' --prod"'],['bash -l -c "./'+script+' --prod"'],['bash -o pipefail ./'+script],['exec -a deploy ./'+script],
    ['timeout -s KILL 600 ./'+script],['sudo -u deploy timeout 600 nice -n 10 ./'+script],['bash -c \'sudo -u deploy ./'+script+' --prod\''],
    ['node --require ./env.cjs scripts/deploy.mjs','deploy.mjs'],['node -r dotenv/config scripts/deploy.mjs','deploy.mjs'],['node --env-file .env scripts/deploy.mjs','deploy.mjs'],
    ['python3 -W ignore deploy_site.py','deploy_site.py'],['sudo -u deploy /srv/target/entry.cjs deploy','entry.cjs']];
  const ignored=['sudo -u deploy ./'+script+' --dry-run','cat ./'+script,'bash -c \'cat ./'+script+'\'','eval "cat ./'+script+'"','source venv/bin/activate','source deploy.env','. ~/.zshrc',
    'npm run deploy','make deploy','yarn deploy','node --run deploy','command -v ./'+script,'node -e "require(\'./deploy.js\')"','bash -n ./'+script,'sudo -l','echo time ./'+script];
  for(const platform of Object.keys(PLATFORMS)){
    const api=require(path.join(ROOT,PLATFORMS[platform],'segment-tests.cjs')),split=splitter(platform);
    const v4=['bash ./release.sh',{adapters:['/srv/target/entry.cjs']}];
    for(const [line,base=script] of hits)assert.equal(api.deployHit([line],v4,split),base,platform+' '+line);
    for(const line of ignored)assert.equal(api.deployHit([line],v4,split),null,platform+' '+line);
    // A registered command still matches once its launchers are read.
    for(const line of ['sudo -u deploy bash ./release.sh','nice -n 5 bash ./release.sh staging'])assert.equal(api.deployHit([line],v4,split),'bash ./release.sh',platform+' '+line);
    // Legacy matches the registered command after the shared split only, as v1.33.0 did.
    assert.equal(api.deployHit(['sudo ./'+script],['./'+script],split),'./'+script,platform);
    for(const line of ['sudo -u deploy ./'+script,'nice -n 10 ./'+script])assert.equal(api.deployHit([line],['./'+script],split),null,platform+' legacy '+line);
  }
});
