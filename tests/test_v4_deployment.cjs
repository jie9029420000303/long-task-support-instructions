'use strict';
// Exercise the real process boundary, archive, package digest, grant and readback.
// Tests never invoke project commands, use remote hosts or write the git repository.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync,spawn,execFileSync}=require('node:child_process');
const {once}=require('node:events');
const test=require('node:test'),assert=require('node:assert/strict');
const repo=path.resolve(__dirname,'..'),commit=execFileSync('git',['-C',repo,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
const save=(file,x)=>fs.writeFileSync(file,JSON.stringify(x));
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
function fixture(t,platform){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lt-deployment-'))),run=path.join(root,'run');
  fs.mkdirSync(run);
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const scripts=path.join(repo,platform==='codex'?'codex/.agents':'claude-code/.claude','skills/long-task-supervisor/scripts');
  const api=require(path.join(scripts,'segment-tests.cjs')),endpoint=require(path.join(scripts,'deployment.cjs'));
  const env={...process.env,CODEX_THREAD_ID:'',CODEX_SESSION_ID:'',CLAUDE_SESSION_ID:'',LONG_TASK_HOME:root,LONG_TASK_TELEMETRY_DIR:path.join(root,'archive')};
  const actor=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
  const executorId='integration',supervisorId='owner';
  env[actor]=executorId;
  const target='sandbox',environment='isolated',lane='main',segment='S',batchId='base',x={target,segment,batchId,commit};
  save(path.join(run,'binding.json'),{platform,workflowVersion:11,workflowRevision:4,executorId,supervisorId,allowedRoots:[root]});
  save(path.join(run,'contract.json'),{goal:'verify readback',criteria:[{id:'A'}]});
  save(path.join(run,'segments.json'),{segments:[{id:segment,criteria:['A'],dependsOn:[],smoke:{
    scenarios:[{id:'flow',criteria:['A'],dependsOn:[],endToEnd:true,maxMinutes:1}],handoffs:[]}}]});
  const adapter=path.join(root,'verified-entry.cjs'),authorization=path.join(root,'approved.json');
  const settings={commands:['ssh host ./deploy.sh'],minutes:1,repo,targets:[{target,environment,lane,adapter,authorization,
    dependencies:'pinned',parameters:'debug',buildEnvironment:'sandbox'}]};
  const auth={target,environment,lane,timeoutMs:30000,commits:[commit],evidence:'local fixture'};
  save(authorization,auth);
  fs.writeFileSync(adapter,`#!/usr/bin/env node
const fs=require('node:fs'),crypto=require('node:crypto');
const x=JSON.parse(fs.readFileSync(0,'utf8')),phase=process.argv[2];
const {target,environment,challenge,commit,attemptId,artifactSha256}=x;
const mode=fs.existsSync('mode')?fs.readFileSync('mode','utf8'):'success';
const out={target,environment,challenge,ok:true};
if(phase==='build'){
  fs.appendFileSync('builds','1');
  fs.copyFileSync(x.sourceArchive,x.artifact);
  out.commit=commit;
}else if(phase==='preflight'){
  out.ok=mode!=='bad-permissions';
}else if(phase==='deploy'){
  const entry=require(${JSON.stringify(path.join(scripts,'deployment.cjs'))});
  if(mode==='no-start'){
    fs.writeFileSync('status',JSON.stringify({attemptId,status:'not_started'}));
    process.exit(3);
  }
  entry.claim(x);
  fs.writeFileSync('prior-input',JSON.stringify(x));
  fs.appendFileSync('writes','1');
  const bytes=fs.readFileSync(x.artifact);
  if(crypto.createHash('sha256').update(bytes).digest('hex')!==artifactSha256)process.exit(4);
  if(mode==='delay')Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,300);
  const status=['failure','restored'].includes(mode)?mode:'success';
  if(status==='success')fs.writeFileSync('installed',bytes);
  fs.writeFileSync('status',JSON.stringify({attemptId,commit,artifactSha256,target,environment,status,restoredState:fs.existsSync('installed')?'installed':'empty'}));
  if(mode==='disconnect'||status!=='success')process.exit(5);
}else if(phase==='readback'){
  if(mode==='disconnect')process.exit(6);
  if(x.commit||x.artifactSha256)process.exit(7);
  Object.assign(out,JSON.parse(fs.readFileSync('status','utf8')));
  if(out.status==='success')out.artifactSha256=crypto.createHash('sha256').update(fs.readFileSync('installed')).digest('hex');
  // A test may override fields of the actual readback, or drop them with null.
  if(fs.existsSync('readback'))for(const [k,v] of Object.entries(JSON.parse(fs.readFileSync('readback','utf8'))))if(v===null)delete out[k];else out[k]=v;
}
console.log(JSON.stringify(out));`,{mode:0o700});
  api.writeDeploy(run,settings);
  let seq=0;
  const args=(op,data)=>{
    const file=path.join(root,String(++seq)+'.json');save(file,data);
    return [path.join(scripts,op==='freeze'?'test-batch.cjs':'segment-tests.cjs'),op,run,file];
  };
  function call(op,data,ok=true,user=op==='freeze'||op==='deploy-review'?supervisorId:executorId){
    const r=spawnSync(process.execPath,args(op,data),{env:{...env,[actor]:user},encoding:'utf8',timeout:30000});
    assert.equal(r.status,ok?0:1,[op,r.stdout,r.stderr,r.error].join(' '));
    return r.stdout?JSON.parse(r.stdout):r.stderr;
  }
  const freeze=()=>call('freeze',{...x,environment,cases:[{id:'flow',feature:'smoke',criteria:['A'],dependsOn:[],expected:'pass',evidence:path.join(root,'flow.log')}]});
  const mode=name=>fs.writeFileSync(path.join(root,'mode'),name);
  const check=(row,ok=true)=>call('deploy-check',{...x,buildId:row.buildId},ok);
  const deploy=(row,ok=true)=>call('deploy',{checkId:row.checkId},ok);
  return {run,root,api,endpoint,env,args,adapter,auth,authorization,settings,x,call,freeze,mode,check,deploy};
}
for(const platform of ['codex','claude-code']){
  test(platform+' fixed input builds once, both old permit replay and substituted evidence are rejected',t=>{
    const f=fixture(t,platform),{x,call,check,deploy,mode,root,run}=f;
    assert.match(call('build',x,false),/批次/);
    f.freeze();
    assert.match(call('build',x,false,'wrong'),/執行線/);
    const build=call('build',x);
    assert.equal(call('build',x).buildId,build.buildId);
    assert.equal(fs.readFileSync(path.join(root,'builds'),'utf8'),'1');
    mode('bad-permissions');
    assert.equal(check(build,false).ok,false);
    mode('success');
    const old=check(build),p=check(build);
    assert.match(deploy(old,false),/取代/);
    assert.match(call('deploy',{checkId:p.checkId,target:'other'},false),/checkId/);
    save(path.join(run,'PAUSED.json'),{});
    assert.match(deploy(p,false),/暫停/);
    fs.unlinkSync(path.join(run,'PAUSED.json'));
    save(f.authorization,{...f.auth,commits:['0'.repeat(40)]});
    assert.match(deploy(p,false),/授權/);
    save(f.authorization,f.auth);
    const source=fs.readFileSync(f.adapter);
    fs.appendFileSync(f.adapter,'\n// changed');
    assert.match(deploy(p,false),/入口/);
    fs.writeFileSync(f.adapter,source);
    const artifact=path.join(run,'builds',build.buildId);
    const bytes=fs.readFileSync(artifact);
    fs.chmodSync(artifact,0o600);fs.appendFileSync(artifact,'corrupt');
    assert.match(deploy(p,false),/雜湊/);
    fs.writeFileSync(artifact,bytes);
    assert.equal(deploy(p).kind,'deploy_success');
    assert.match(deploy(p,false),/一次/);
    assert.equal(check(build,false).ok,false);
    assert.equal(fs.readFileSync(path.join(root,'writes'),'utf8'),'1');
    assert.equal(f.api.deployStats(run).S.successes,1);
    assert.throws(()=>f.endpoint.claim(read(path.join(root,'prior-input'))),/已用過/);
    assert.deepEqual(fs.readFileSync(path.join(root,'installed')),bytes);
  });
  test(platform+' failure, restoration and disconnected success reconcile to three attempts, one package',t=>{
    const f=fixture(t,platform),{x,call,check,deploy,mode,root,run}=f;
    f.freeze();
    const build=call('build',x);
    mode('failure');const p=check(build),failure=deploy(p,false);
    assert.equal(failure.kind,'deploy_failure');
    assert.match(deploy(p,false),/一次/);
    mode('restored');assert.equal(deploy(check(build),false).status,'restored');
    mode('disconnect');const {kind,attemptId}=deploy(check(build),false);
    assert.equal(kind,'deploy_unknown');
    assert.throws(()=>f.endpoint.guardDelivery(run,x),/讀回/);
    assert.equal(check(build,false).ok,false);
    mode('success');
    const file=path.join(root,'status'),actual=read(file);
    save(file,{...actual,attemptId:failure.attemptId});
    assert.equal(call('deploy-reconcile',{attemptId},false).kind,'deploy_unknown');
    save(file,actual);
    assert.equal(call('deploy-reconcile',{attemptId}).kind,'deploy_success');
    assert.equal(call('deploy-reconcile',{attemptId}).duplicate,true);
    f.endpoint.guardDelivery(run,x);
    const s=f.api.deployStats(run).S;
    assert.deepEqual([s.count,s.checks,s.builds,s.failures,s.restored,s.successes,s.unknown],[3,4,1,2,1,1,0]);
    assert.equal(fs.readFileSync(path.join(root,'writes'),'utf8'),'111');
  });
  test(platform+' interruption before the target starts has a receipt but no deployment',t=>{
    const f=fixture(t,platform);
    f.freeze();
    const build=f.call('build',f.x);
    assert.throws(()=>f.endpoint.guardDelivery(f.run,f.x),/尚無同版/);
    f.mode('no-start');
    const p=f.check(build),row=f.deploy(p,false);
    assert.equal(row.kind,'deploy_not_started');
    assert.equal(f.api.deployStats(f.run).S.count,0);
    assert.match(f.deploy(p,false),/一次/);
    f.mode('success');
    assert.equal(f.deploy(f.check(build)).kind,'deploy_success');
  });
  test(platform+' observed wrapper cannot borrow a permit or count as a deployment',t=>{
    const f=fixture(t,platform),{run,x,api,endpoint,call}=f;
    f.freeze();
    const p=f.check(call('build',x));
    const commands=api.deployCommands(run);
    assert.equal(api.deployHit(['bash /tmp/09-deploy.local.sh'],commands),'09-deploy.local.sh');
    const shell=require('../claude-code/.claude/skills/long-task-supervisor/scripts/activity-correlation.cjs').shellCommands;
    assert.equal(api.deployHit(['bash "${dir}/local tools/09-deploy.local.sh"'],commands,shell),'09-deploy.local.sh');
    assert.equal(api.deployHit(['echo "${dir}/09-deploy.local.sh"','cat ${dir}/09-deploy.log','echo ${dir}/deploy-check-in.json','ssh host ./deploy.sh --dry-run'],commands,shell),null);
    assert.equal(api.deployHit(['echo 09-deploy.local.sh','bash ./deploy.sh --dry-run'],commands),null);
    const hits=[{at:new Date().toISOString(),callId:'shell',command:'09-deploy.local.sh'}];
    save(path.join(run,'daemon-state.json'),{deploys:hits});
    assert.equal(api.uncheckedDeploys(run,hits).length,1);
    save(path.join(run,'daemon-state.json'),{deploys:[]});
    assert.match(f.deploy(p,false),/未核對/);
    assert.equal(api.deployStats(run).S.count,0);
    const evidence=path.join(f.root,'observation.log');
    fs.writeFileSync(evidence,'read only');
    call('deploy-review',{observation:endpoint.external(run)[0].observation,outcome:'no_execution',evidence,reason:'only inspected'});
    assert.equal(api.uncheckedDeploys(run,hits).length,0);
    assert.equal(f.deploy(p).kind,'deploy_success');
  });
  test(platform+' two workers racing for the same target cannot both change it',async t=>{
    const f=fixture(t,platform);
    f.freeze();
    const {checkId}=f.check(f.call('build',f.x));
    f.mode('delay');
    const jobs=[0,1].map(async()=>{const child=spawn(process.execPath,f.args('deploy',{checkId}),{env:f.env,timeout:30000});
      return (await once(child,'exit'))[0];});
    assert.deepEqual((await Promise.all(jobs)).sort(),[0,1]);
    assert.equal(fs.readFileSync(path.join(f.root,'writes'),'utf8'),'1');
    assert.equal(f.api.deployStats(f.run).S.count,1);
  });
  // Independent finding: the adapter said ok:false next to status success and the
  // attempt was recorded as live. An unconfirmed readback proves neither outcome,
  // so the target stays reserved until a confirmed readback settles the attempt.
  test(platform+' a readback without ok:true, or with a field missing or different, stays pending and never counts as success',t=>{
    const f=fixture(t,platform),{x,call,check,deploy,root,run}=f;
    const override=v=>save(path.join(root,'readback'),v);
    f.freeze();
    const build=call('build',x);
    override({ok:false});
    const pending=deploy(check(build),false),{attemptId}=pending;
    assert.equal(pending.kind,'deploy_unknown');
    assert.match(pending.problems.join(' '),/未確認 readback/);
    assert.throws(()=>f.endpoint.guardDelivery(run,x),/讀回/);
    assert.equal(check(build,false).ok,false);
    for(const v of [{ok:null},{ok:'true'},{ok:false,status:'failure'},{target:'other'},{environment:'other'},{attemptId:null},
      {commit:null},{commit:'0'.repeat(40)},{artifactSha256:null},{artifactSha256:'0'.repeat(64)},{status:null},{challenge:'replayed'}]){
      override(v);
      const r=call('deploy-reconcile',{attemptId},false);
      assert.equal(r.kind,'deploy_unknown',JSON.stringify(v));
      assert.ok(r.problems.length,JSON.stringify(v));
    }
    fs.unlinkSync(path.join(root,'readback'));
    const done=call('deploy-reconcile',{attemptId});
    assert.equal(done.kind,'deploy_success');
    assert.equal(done.artifactSha256,build.artifactSha256);
    f.endpoint.guardDelivery(run,x);
    const s=f.api.deployStats(run).S;
    assert.deepEqual([s.count,s.successes,s.failures,s.unknown],[1,1,0,0]);
    assert.equal(fs.readFileSync(path.join(root,'writes'),'utf8'),'1');
  });
  // A new case may reach acceptance before any deploy registration. A registration
  // lost after deploy events must not waive the readback for the journal's targets.
  test(platform+' a missing registration counts as none, and the journal keeps a lost one from waiving the readback',t=>{
    const f=fixture(t,platform),{x,call,check,deploy,root,run}=f;
    const file=path.join(run,'deploy.json'),moved=path.join(root,'moved.json');
    const guard=()=>f.endpoint.guardDelivery(run,x);
    const without=fn=>{fs.renameSync(file,moved);try{return fn();}finally{fs.renameSync(moved,file);}};
    without(guard);
    f.freeze();
    const build=call('build',x);
    without(()=>assert.throws(guard,/尚無同版/));
    save(path.join(root,'readback'),{ok:false});
    const {attemptId}=deploy(check(build),false);
    without(()=>assert.throws(guard,/讀回/));
    fs.unlinkSync(path.join(root,'readback'));
    assert.equal(call('deploy-reconcile',{attemptId}).kind,'deploy_success');
    without(guard);
    const registration=fs.readFileSync(file);
    for(const damaged of ['{','{}','null']){
      fs.writeFileSync(file,damaged);
      assert.throws(guard,damaged==='{'?SyntaxError:/部署登記/);
    }
    fs.writeFileSync(file,registration);
    guard();
  });
  // Build and deploy-check read the same segment prerequisites (segment-actions blockers). A segment without
  // actions waits for the segment it depends on. A shared test approved on another commit does not cover this one.
  test(platform+' build and deploy-check wait for the depended segment and for actions approved on this candidate',t=>{
    const f=fixture(t,platform),{x,call,check,run}=f;
    const segment=(id,criterion,dependsOn)=>({id,criteria:[criterion],dependsOn,smoke:{scenarios:[{id:'flow-'+id,criteria:[criterion],dependsOn:[],endToEnd:true,maxMinutes:1}],handoffs:[]}});
    const table=[{...read(path.join(run,'segments.json')).segments[0]},segment('BASE','B',[])],tables=()=>save(path.join(run,'segments.json'),{segments:table});
    save(path.join(run,'contract.json'),{goal:'verify readback',criteria:[{id:'A'},{id:'B'}]});tables();
    f.freeze();
    const build=call('build',x);
    table[0].dependsOn=['BASE'];tables();
    assert.match(call('build',x,false),/區段 S 共用實測前置尚缺 BASE/);
    assert.match(check(build,false).problems.join(),/共用實測前置尚缺 BASE/);
    save(path.join(run,'dispatch.json'),{acceptance:{items:[{id:'B',status:'EXCLUDED'}]}});
    assert.equal(call('build',x).kind,'build_reused');assert.equal(check(build).ok,true);
    table[0].actions=[{id:'device',kind:'sharedTest',criteria:['A'],requires:[],authorization:'fixture',commit:'f'.repeat(40)}];tables();
    assert.match(call('build',x,false),/動作 device 未核定候選/);
    assert.match(check(build,false).problems.join(),/動作 device 未核定候選/);
    table[0].actions[0].commit=commit;tables();
    assert.equal(check(build).ok,true);
    // A shared test already registered on its own commit is done. A later candidate needs no new pin for it.
    table[0].actions[0].commit='f'.repeat(40);tables();
    const scripts=path.join(repo,platform==='codex'?'codex/.agents':'claude-code/.claude','skills/long-task-supervisor/scripts');
    const state=require(path.join(scripts,'segment-actions.cjs')).view(run),{s,a}=state.byKey.get('S/device'),proof=path.join(f.root,'device.json');
    fs.writeFileSync(proof,'{}');
    save(path.join(run,'segment-action-receipts.json'),{'S/device':{basis:state.basis(s,a),commit:a.commit,evidence:[{path:proof,hash:require('node:crypto').createHash('sha256').update('{}').digest('hex')}]}});
    assert.equal(call('build',x).kind,'build_reused');assert.equal(check(build).ok,true);
  });
}
