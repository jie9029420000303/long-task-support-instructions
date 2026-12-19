'use strict';
// R6I-13 rule 2 in deployment.cjs. The build receipt, the readback and the restore receipt are originals the registered
// adapter writes. They are kept as written and compared exactly with the full commit the program registered, so a
// receipt that writes the commit another way is still refused. Each test pins why the words of that refusal matter:
// - a build receipt with an abbreviated commit is refused at build, before anything reaches the target. The refusal used
//   to say only that the version did not match, so the adapter author could not tell that only the spelling was wrong.
//   It now names what the receipt wrote, the registered commit and the full commit to copy, and the copied receipt builds;
// - a readback with an abbreviated commit proves neither outcome, so the attempt stays unknown and the target stays held.
//   The unknown result used to say only that there was no readback for the attempt. It now names both values and the
//   full commit to copy, and once the readback copies it deploy-reconcile settles the same attempt with no second deploy;
// - a restore receipt naming the version the target went back to in another spelling is unknown the same way. It names
//   the commit of the target's last successful deploy to copy, and the copied receipt records the failure and the restore.
// - with no successful deploy on record there is no commit to copy. A restore receipt whose restoredCommit is no full
//   commit is unknown the same way. The refusal says restoredCommit must hold the full commit the target went back to,
//   or restoredState "empty" when the target went back to empty, and an adapter that follows either one is settled.
// deployment.cjs runs only in V4 tasks (its identity check needs workflowRevision 4), and v1.33.0 has no deploy step, so
// there is no old-task behavior to keep here. Tests deploy only to folders under the test's temporary root.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync,execFileSync}=require('node:child_process');
const test=require('node:test'),assert=require('node:assert/strict');
for(const key of ['CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID'])delete process.env[key];
const ROOT=path.resolve(__dirname,'..');
const PLATFORMS={codex:'codex/.agents/skills/long-task-supervisor/scripts','claude-code':'claude-code/.claude/skills/long-task-supervisor/scripts'};
const save=(file,x)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof x==='string'?x:JSON.stringify(x));return file;};
const lines=file=>fs.existsSync(file)?fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)):[];
const GIT=['-c','user.name=fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','-c','init.defaultBranch=main'];
// The deploy entry of a local test target. mode.json beside it sets what its receipts write, so a test changes a receipt
// without changing the registered entry: build reports mode.build as its commit, readback reports mode.readback, and
// with mode.restore a deploy leaves the earlier install in place and its readback says the target was restored to
// mode.restored, or to what the target holds. On an empty target it reports mode.restoredState and no commit.
const ADAPTER=deployment=>['#!/usr/bin/env node',"'use strict';","const fs=require('node:fs'),crypto=require('node:crypto');",
  "const x=JSON.parse(fs.readFileSync(0,'utf8')),phase=process.argv[2];",
  "const mode=fs.existsSync('mode.json')?JSON.parse(fs.readFileSync('mode.json','utf8')):{};",
  "const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');",
  'const out={target:x.target,environment:x.environment,challenge:x.challenge,ok:true};',
  "if(phase==='build'){",
  '  fs.copyFileSync(x.sourceArchive,x.artifact);',
  '  out.commit=mode.build??x.commit;',
  "}else if(phase==='deploy'){",
  '  require('+JSON.stringify(deployment)+').claim(x);',
  "  const attempt={commit:x.commit,artifactSha256:sha(x.artifact),status:mode.restore?'restored':'success'};",
  "  if(!mode.restore){fs.writeFileSync('installed',fs.readFileSync(x.artifact));fs.writeFileSync('installed.commit',x.commit);}",
  "  fs.writeFileSync('attempt-'+x.attemptId+'.json',JSON.stringify(attempt));",
  "}else if(phase==='readback'){",
  '  out.attemptId=x.attemptId;',
  "  const file='attempt-'+x.attemptId+'.json';",
  "  if(!fs.existsSync(file))out.status='not_started';",
  '  else{',
  "    const a=JSON.parse(fs.readFileSync(file,'utf8'));",
  '    Object.assign(out,{status:a.status,commit:mode.readback??a.commit,artifactSha256:a.artifactSha256});',
  "    if(a.status==='restored')Object.assign(out,fs.existsSync('installed')?{restoredCommit:mode.restored??fs.readFileSync('installed.commit','utf8'),",
  "      restoredArtifactSha256:sha('installed')}:{restoredState:mode.restoredState});",
  '  }',
  '}',
  'console.log(JSON.stringify(out));',''].join('\n');
// One segment S1 with two smoke scenarios and one delivery target T on a sandbox repository with commits C1 and C2.
function fixture(t,platform){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lt-receipt-commit-'))),run=path.join(root,'run'),home=path.join(root,'home');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(run);fs.mkdirSync(home);
  const scripts=path.join(ROOT,PLATFORMS[platform]),repo=path.join(root,'repo');
  const git=args=>execFileSync('git',[...GIT,'-C',repo,...args],{encoding:'utf8',
    env:{PATH:process.env.PATH,HOME:home,GIT_CONFIG_NOSYSTEM:'1'},stdio:['ignore','pipe','pipe']}).trim();
  const commits=[];
  fs.mkdirSync(repo);git(['init','-q']);
  for(const v of ['v1','v2']){fs.writeFileSync(path.join(repo,'app.txt'),v+'\n');git(['add','app.txt']);git(['commit','-q','-m',v]);commits.push(git(['rev-parse','HEAD']));}
  const [C1,C2]=commits;
  const target='T',environment='sandbox',lane='main',dir=path.join(root,'target'),actor=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
  const env={...process.env,CODEX_THREAD_ID:'',CODEX_SESSION_ID:'',CLAUDE_SESSION_ID:'',LONG_TASK_HOME:home,LONG_TASK_TELEMETRY_DIR:path.join(root,'archive')};
  save(path.join(run,'binding.json'),{platform,workflowVersion:11,workflowRevision:4,executorId:'exec',supervisorId:'sup',allowedRoots:[root],projectRoot:repo});
  save(path.join(run,'contract.json'),{goal:'receipts copy the full commit',criteria:[{id:'A'},{id:'A2'}]});
  save(path.join(run,'segments.json'),{segments:[{id:'S1',criteria:['A','A2'],dependsOn:[],
    smoke:{scenarios:['A','A2'].map(c=>({id:'q'+c,criteria:[c],dependsOn:[],endToEnd:true,maxMinutes:1})),handoffs:[]}}]});
  const adapter=path.join(dir,'entry.cjs'),authorization=save(path.join(root,'approved.json'),{target,environment,lane,timeoutMs:30000,commits,evidence:'local fixture'});
  fs.mkdirSync(dir);fs.writeFileSync(adapter,ADAPTER(path.join(scripts,'deployment.cjs')),{mode:0o700});
  require(path.join(scripts,'segment-tests.cjs')).writeDeploy(run,{commands:['bash ./release.sh'],minutes:1,repo,
    targets:[{target,environment,lane,adapter,authorization,dependencies:'pinned',parameters:'none',buildEnvironment:'sandbox'}]});
  let seq=0;
  // ok:false expects exit 1 and returns the printed result, or the refusal when nothing was printed.
  function call(script,op,data,{ok=true,user='exec'}={}){
    const r=spawnSync(process.execPath,[path.join(scripts,script+'.cjs'),op,run,save(path.join(root,'in',String(++seq)+'.json'),data)],
      {env:{...env,[actor]:user},encoding:'utf8',timeout:60000});
    assert.equal(r.status,ok?0:1,[script,op,r.stdout,r.stderr].join(' '));
    return r.stdout.trim()?JSON.parse(r.stdout):r.stderr.trim();
  }
  const evidence=(batchId,id)=>path.join(root,'evidence',batchId+'-'+id+'.json');
  const cases=batchId=>['A','A2'].map(c=>({id:'q'+c,feature:'f'+c,criteria:[c],dependsOn:[],expected:'ok',evidence:evidence(batchId,'q'+c)}));
  const freeze=(batchId,commit,extra={})=>call('test-batch','freeze',{batchId,segment:'S1',target,environment,commit,cases:cases(batchId),...extra},{user:'sup'});
  const revise=(batchId,from,commit,impact)=>freeze(batchId,commit,{previousBatchId:from,impact,reason:'next candidate',
    receipt:save(path.join(root,batchId+'-decision.json'),{previousBatchId:from,batchId,commit,reason:'next candidate',impact})});
  function answer(batchId,commit,id){
    const file=save(evidence(batchId,id),{id,commit,batchId,outcome:'PASS'});
    return call('test-batch','result',{batchId,id,commit,environment,evidence:file,outcome:'PASS'});
  }
  const batches=()=>JSON.parse(fs.readFileSync(path.join(run,'test-batches.json'),'utf8')).batches;
  // The run of the batch reports each question the batch settled, with the batch's own result and original.
  function record(batchId,commit,startedAt){
    const b=batches().find(x=>x.batchId===batchId);
    return call('segment-tests','record',{segment:'S1',batchId,commit,startedAt,finishedAt:new Date().toISOString(),
      scenarios:b.results.map(r=>({id:r.id,outcome:r.outcome,evidence:[r.proof.path]}))});
  }
  const build=(batchId,commit)=>call('segment-tests','build',{batchId,segment:'S1',target,commit});
  const check=row=>call('segment-tests','deploy-check',{batchId:row.batchId,segment:'S1',target,commit:row.commit,buildId:row.buildId});
  const deploy=row=>call('segment-tests','deploy',{checkId:row.checkId});
  const mode=x=>save(path.join(dir,'mode.json'),x);
  const installed=()=>fs.readFileSync(path.join(dir,'installed.commit'),'utf8');
  const events=()=>lines(path.join(run,'deployment-events.jsonl'));
  return {C1,C2,dir,call,freeze,revise,answer,record,build,check,deploy,mode,installed,events};
}

for(const platform of Object.keys(PLATFORMS)){
  test(platform+' a build receipt writing the commit in 7 characters is refused with both values and the full commit to copy, and the copied receipt builds',t=>{
    const f=fixture(t,platform),short=f.C1.slice(0,7);
    f.freeze('B1',f.C1);
    f.mode({build:short});
    assert.equal(f.call('segment-tests','build',{batchId:'B1',segment:'S1',target:'T',commit:f.C1},{ok:false}),
      '實際建置版本不符。建置回執的 commit 寫 "'+short+'"，登記的提交是 '+f.C1+'，建置的若是這一版，建置回執的 commit 照抄完整提交 '+f.C1);
    // The decision is the one it was: the receipt is refused and leaves a failed build, never a build to deploy.
    assert.deepEqual(f.events().map(e=>e.kind),['build_started','build_failed']);
    f.mode({});
    const permit=f.check(f.build('B1',f.C1));
    assert.equal(permit.ok,true,'the receipt that copies the full commit builds and passes the deploy check: '+permit.problems);
    assert.deepEqual([f.deploy(permit).kind,f.installed()],['deploy_success',f.C1]);
  });
  test(platform+' a readback writing the commit in 7 characters stays unknown with both values and the full commit to copy, and the copied readback settles the attempt',t=>{
    const f=fixture(t,platform),short=f.C1.slice(0,7);
    f.freeze('B1',f.C1);
    const permit=f.check(f.build('B1',f.C1));
    f.mode({readback:short});
    const unknown=f.call('segment-tests','deploy',{checkId:permit.checkId},{ok:false});
    assert.equal(unknown.kind,'deploy_unknown','a readback naming the commit another way proves neither outcome, so the target stays held');
    const words='尚無本次目標讀回。讀回的 commit 寫 "'+short+'"，這次部署的提交是 '+f.C1+'，從目標讀出的若是這一版，讀回的 commit 照抄完整提交 '+f.C1;
    assert.deepEqual(unknown.problems,[words]);
    // Read back again unchanged, it is still unknown: only the words changed.
    assert.deepEqual(f.call('segment-tests','deploy-reconcile',{attemptId:unknown.attemptId},{ok:false}).problems,[words]);
    f.mode({});
    assert.equal(f.call('segment-tests','deploy-reconcile',{attemptId:unknown.attemptId}).kind,'deploy_success',
      'the readback that copies the full commit settles the same attempt, with no second deploy');
    assert.equal(f.events().filter(e=>e.kind==='deploy_attempt').length,1);
  });
  test(platform+' a restore receipt writing the restored commit in 7 characters stays unknown with the commit of the last successful deploy to copy, and the copied receipt records the restore',t=>{
    const f=fixture(t,platform),short=f.C1.slice(0,7);
    f.freeze('B1',f.C1);
    f.answer('B1',f.C1,'qA');
    f.answer('B1',f.C1,'qA2');
    assert.equal(f.deploy(f.check(f.build('B1',f.C1))).kind,'deploy_success');
    assert.equal(f.record('B1',f.C1,new Date().toISOString()).recorded,true);
    f.revise('B2','B1',f.C2,['qA']);
    const permit=f.check(f.build('B2',f.C2));
    assert.equal(permit.ok,true,String(permit.problems));
    // The deploy of C2 fails and the target goes back to C1, which the restore receipt writes in 7 characters.
    f.mode({restore:true,restored:short});
    const unknown=f.call('segment-tests','deploy',{checkId:permit.checkId},{ok:false});
    assert.equal(unknown.kind,'deploy_unknown','a restore it cannot match proves neither outcome, so the target stays held');
    assert.deepEqual(unknown.problems,['缺復原版本的讀回。還原回執的 restoredCommit 寫 "'+short+'"，這個目標上一次部署成功的提交是 '+f.C1+
      '，還原到的若是這一版，restoredCommit 照抄完整提交 '+f.C1]);
    f.mode({restore:true});
    assert.equal(f.call('segment-tests','deploy-reconcile',{attemptId:unknown.attemptId},{ok:false}).kind,'deploy_failure',
      'the receipt that copies the full commit settles the attempt as a failure');
    assert.deepEqual(f.events().filter(e=>e.kind==='deploy_restored').map(e=>e.restoredCommit),[f.C1]);
    assert.equal(f.installed(),f.C1,'the target still runs C1');
  });
  test(platform+' with no successful deploy on record, a restore receipt writing the restored commit in 7 characters stays unknown and says restoredCommit must hold the full commit, and the full one records the restore',t=>{
    const f=fixture(t,platform),short=f.C1.slice(0,7);
    // The target ran C1 before the task, installed by hand, so no deploy of the task stands for it and no commit on record
    // can be named to copy.
    fs.writeFileSync(path.join(f.dir,'installed'),'C1 installed by hand\n');
    fs.writeFileSync(path.join(f.dir,'installed.commit'),f.C1);
    f.freeze('B1',f.C2);
    const permit=f.check(f.build('B1',f.C2));
    assert.equal(permit.ok,true,String(permit.problems));
    // The deploy of C2 fails and the target goes back to C1, which the restore receipt writes in 7 characters.
    f.mode({restore:true,restored:short});
    const unknown=f.call('segment-tests','deploy',{checkId:permit.checkId},{ok:false});
    assert.equal(unknown.kind,'deploy_unknown','a restore that names no full commit proves neither outcome, so the target stays held');
    assert.deepEqual(unknown.problems,['缺復原版本的讀回。還原回執的 restoredCommit 寫 "'+short+
      '"，restoredCommit 要寫目標實際還原到的完整提交。目標原先沒有版本、確認已回到空目標時，改填 restoredState:"empty"']);
    f.mode({restore:true});
    assert.equal(f.call('segment-tests','deploy-reconcile',{attemptId:unknown.attemptId},{ok:false}).kind,'deploy_failure',
      'the receipt naming the full commit the target went back to settles the attempt as a failure');
    assert.deepEqual(f.events().filter(e=>e.kind==='deploy_restored').map(e=>e.restoredCommit),[f.C1]);
    assert.equal(f.installed(),f.C1,'the target still runs C1');
  });
  test(platform+' with no successful deploy on record, a restore receipt for a target back to empty that names neither commit nor state stays unknown, and restoredState "empty" as the refusal says records the restore',t=>{
    const f=fixture(t,platform);
    // The target held nothing before the task. The deploy of C1 fails and the target is empty again, but the restore
    // receipt names neither a commit nor the empty state.
    f.freeze('B1',f.C1);
    const permit=f.check(f.build('B1',f.C1));
    assert.equal(permit.ok,true,String(permit.problems));
    f.mode({restore:true});
    const unknown=f.call('segment-tests','deploy',{checkId:permit.checkId},{ok:false});
    assert.equal(unknown.kind,'deploy_unknown','a restore that names no version proves neither outcome, so the target stays held');
    assert.deepEqual(unknown.problems,['缺復原版本的讀回。還原回執的 restoredCommit 寫 （未填），restoredCommit 要寫目標實際還原到的完整提交。'+
      '目標原先沒有版本、確認已回到空目標時，改填 restoredState:"empty"']);
    f.mode({restore:true,restoredState:'empty'});
    assert.equal(f.call('segment-tests','deploy-reconcile',{attemptId:unknown.attemptId},{ok:false}).kind,'deploy_failure',
      'the receipt that writes restoredState "empty" as the refusal says settles the attempt as a failure');
    assert.deepEqual(f.events().filter(e=>e.kind==='deploy_restored').map(e=>e.restoredState),['empty']);
    assert.equal(fs.existsSync(path.join(f.dir,'installed')),false,'the target is still empty');
  });
}
