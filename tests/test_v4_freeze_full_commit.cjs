'use strict';
// Sixth-round R6I-6: a test batch stores its candidate as the full commit. Each test pins why the behavior matters:
// - a supervisor may write the candidate as an abbreviation. Adoption, deploy binding, a revision's version change and a
//   fix package compare the batch's commit with a full commit the program resolved elsewhere, so a batch that kept the
//   abbreviation was refused only there, long after it was frozen. Freeze resolves it in the task repo and stores the
//   full commit, so the batch deploys and is adopted, and a revision that writes the same commit another way is the same
//   version, whose results carry forward;
// - an abbreviation that names several commits, or a commit the task repo lacks, is refused when the batch is frozen,
//   with the commits to copy, so the mistake surfaces where it was made and nothing is recorded;
// - a version that is no Git commit, in a task with no Git repo, is stored exactly as written (SPEC line 61);
// - a commit written after the freeze, by hand or by a checker, copies the full commit the batch stored. Where one written
//   another way is refused (a sample receipt, an exception, an unavailable original, a smoke run, a build), the refusal
//   names the commit to copy, so the next step is clear where the mistake is made (R6I-8, R6I-11);
// - a received run whose plan a frozen batch holds is refused at intake unless before, after and every original copy that
//   commit. Taken in another spelling it could never serve the repair check, which compares the commit as written, and
//   nothing showed it until then (R6I-12). Without a batch a run keeps any spelling of the dispatched commit (R6I-4).
// - copying the full commit from the freeze reply and sending the same freeze again is a natural step. It is the same
//   batch, a duplicate that changes nothing. Read as a revision it asked for another batch on the same commit, and
//   freezing that one would have sealed this batch (A7-B1). Another commit or other content is still refused.
// Tests deploy only to folders under the test's temporary root and never write the project repository.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync,execFileSync}=require('node:child_process');
const test=require('node:test'),assert=require('node:assert/strict');
for(const key of ['CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID'])delete process.env[key];
const ROOT=path.resolve(__dirname,'..');
const PLATFORMS={codex:'codex/.agents/skills/long-task-supervisor/scripts','claude-code':'claude-code/.claude/skills/long-task-supervisor/scripts'};
const save=(file,x)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof x==='string'?x:JSON.stringify(x));return file;};
const pattern=s=>s.replace(/[.*+?^$()|[\]{}\\]/g,'\\$&');
const GIT=['-c','user.name=fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','-c','init.defaultBranch=main'];
// The deploy entry of a local test target, as in test_v4_fix9_deploy.cjs. Build copies the source archive, deploy claims
// the grant and installs the artifact, and readback reports what the target holds.
const ADAPTER=deployment=>['#!/usr/bin/env node',"'use strict';","const fs=require('node:fs'),crypto=require('node:crypto');",
  "const x=JSON.parse(fs.readFileSync(0,'utf8')),phase=process.argv[2];",
  'const out={target:x.target,environment:x.environment,challenge:x.challenge,ok:true};',
  "if(phase==='build'){",
  '  fs.copyFileSync(x.sourceArchive,x.artifact);',
  '  out.commit=x.commit;',
  "}else if(phase==='deploy'){",
  '  require('+JSON.stringify(deployment)+').claim(x);',
  "  fs.writeFileSync('installed',fs.readFileSync(x.artifact));",
  "  fs.writeFileSync('installed.commit',x.commit);",
  "  fs.writeFileSync('done-'+x.attemptId,'');",
  "}else if(phase==='readback'){",
  '  out.attemptId=x.attemptId;',
  "  if(!fs.existsSync('done-'+x.attemptId))out.status='not_started';",
  "  else Object.assign(out,{status:'success',commit:fs.readFileSync('installed.commit','utf8'),",
  "    artifactSha256:crypto.createHash('sha256').update(fs.readFileSync('installed')).digest('hex')});",
  '}',
  'console.log(JSON.stringify(out));',''].join('\n');
// One segment S1 with two smoke scenarios and one delivery target T on a sandbox repository with commits C1 and C2.
// withRepo:false leaves the task with no Git repo and no deploy registration.
function fixture(t,platform,{withRepo=true,handoff=false}={}){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lt-freeze-commit-'))),run=path.join(root,'run'),home=path.join(root,'home');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(run);fs.mkdirSync(home);
  const scripts=path.join(ROOT,PLATFORMS[platform]),repo=path.join(root,'repo');
  const git=(args,input)=>execFileSync('git',[...GIT,'-C',repo,...args],{encoding:'utf8',input,
    env:{PATH:process.env.PATH,HOME:home,GIT_CONFIG_NOSYSTEM:'1'},stdio:['pipe','pipe','pipe']}).trim();
  const commits=[];
  if(withRepo){
    fs.mkdirSync(repo);git(['init','-q']);
    for(const v of ['v1','v2']){fs.writeFileSync(path.join(repo,'app.txt'),v+'\n');git(['add','app.txt']);git(['commit','-q','-m',v]);commits.push(git(['rev-parse','HEAD']));}
  }
  const [C1,C2]=commits;
  const target='T',environment='sandbox',lane='main',dir=path.join(root,'target'),actor=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
  // handoff:true registers a handoff from qA to qA2 whose samples folder holds one sample, and qA2 depends on qA.
  const samples=path.join(root,'samples');
  if(handoff)save(path.join(samples,'token.json'),{ok:true});
  const env={...process.env,CODEX_THREAD_ID:'',CODEX_SESSION_ID:'',CLAUDE_SESSION_ID:'',LONG_TASK_HOME:home,LONG_TASK_TELEMETRY_DIR:path.join(root,'archive')};
  save(path.join(run,'binding.json'),{platform,workflowVersion:11,workflowRevision:4,executorId:'exec',supervisorId:'sup',allowedRoots:[root],
    ...(withRepo?{projectRoot:repo}:{})});
  save(path.join(run,'contract.json'),{goal:'a batch stores its full commit',criteria:[{id:'A'},{id:'A2'}]});
  save(path.join(run,'segments.json'),{segments:[{id:'S1',criteria:['A','A2'],dependsOn:[],
    smoke:{scenarios:['A','A2'].map(c=>({id:'q'+c,criteria:[c],dependsOn:[],endToEnd:true,maxMinutes:1})),
      handoffs:handoff?[{id:'token',checker:'check-token',samples}]:[]}}]});
  if(withRepo){
    const adapter=path.join(dir,'entry.cjs'),authorization=save(path.join(root,'approved.json'),{target,environment,lane,timeoutMs:30000,commits,evidence:'local fixture'});
    fs.mkdirSync(dir);fs.writeFileSync(adapter,ADAPTER(path.join(scripts,'deployment.cjs')),{mode:0o700});
    require(path.join(scripts,'segment-tests.cjs')).writeDeploy(run,{commands:['bash ./release.sh'],minutes:1,repo,
      targets:[{target,environment,lane,adapter,authorization,dependencies:'pinned',parameters:'none',buildEnvironment:'sandbox'}]});
  }
  let seq=0;
  // ok:false expects exit 1 and returns the refusal.
  function call(script,op,data,{ok=true,user='exec'}={}){
    const r=spawnSync(process.execPath,[path.join(scripts,script+'.cjs'),op,run,save(path.join(root,'in',String(++seq)+'.json'),data)],
      {env:{...env,[actor]:user},encoding:'utf8',timeout:60000});
    assert.equal(r.status,ok?0:1,[script,op,r.stdout,r.stderr].join(' '));
    return r.stdout.trim()?JSON.parse(r.stdout):r.stderr.trim();
  }
  const evidence=(batchId,id)=>path.join(root,'evidence',batchId+'-'+id+'.json');
  const cases=batchId=>['A','A2'].map(c=>({id:'q'+c,feature:'f'+c,criteria:[c],dependsOn:handoff&&c==='A2'?['qA']:[],expected:'ok',evidence:evidence(batchId,'q'+c)}));
  const freeze=(batchId,commit,extra={},options={})=>call('test-batch','freeze',{batchId,segment:'S1',target,environment,commit,cases:cases(batchId),...extra},
    {user:'sup',...options});
  function answer(batchId,commit,id,options){
    const file=save(evidence(batchId,id),{id,commit,batchId,outcome:'PASS'});
    return call('test-batch','result',{batchId,id,commit,environment,evidence:file,outcome:'PASS'},options);
  }
  const build=(batchId,commit)=>call('segment-tests','build',{batchId,segment:'S1',target,commit});
  const check=row=>call('segment-tests','deploy-check',{batchId:row.batchId,segment:'S1',target,commit:row.commit,buildId:row.buildId});
  const deploy=row=>call('segment-tests','deploy',{checkId:row.checkId});
  const installed=()=>fs.readFileSync(path.join(dir,'installed.commit'),'utf8');
  const file=path.join(run,'test-batches.json'),batches=()=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).batches:[];
  // Commits on a side branch, made the same way every time, so the same two of them begin with the same four characters.
  function sharedPrefix(){
    let stream='';
    for(let i=0;i<1500;i++)stream+='commit refs/heads/many\ncommitter fixture <fixture@example.invalid> 1700000000 +0000\ndata '+Buffer.byteLength('c'+i)+'\nc'+i+'\n';
    git(['fast-import','--quiet'],stream);
    const groups=new Map();
    for(const sha of git(['rev-list','refs/heads/many']).split('\n'))groups.set(sha.slice(0,4),[...(groups.get(sha.slice(0,4))||[]),sha]);
    return [...groups.values()].find(list=>list.length>1);
  }
  // The handoff sample from qA to qA2, with the checker's receipt naming commit.
  function sample(commit){
    const s={from:'qA',to:'qA2',handoff:'token',sourceRun:'earlier',purpose:'read',format:'json',reason:'isolate input'},file=path.join(samples,'token.json');
    const receipt=save(path.join(root,'check-'+commit.length+'.json'),{...s,commit,environment,checker:'check-token',exit:0,redacted:true,isolated:true,sideEffects:false,
      sha256:require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex')});
    return {...s,file,receipt};
  }
  // The original saying the registered samples do not fit qA2, naming commit.
  const unavailable=commit=>save(path.join(root,'unavailable-'+commit.length+'.json'),{from:'qA',to:'qA2',commit,applicable:false,
    reason:'the sample has another format',samplesHash:require(path.join(scripts,'segment-tests.cjs')).samplesHash([samples])});
  // A question's original and its registration, with the same commit, outcome and defect.
  function result(batchId,id,fields,options){
    const file=save(evidence(batchId,id),{id,batchId,commit:fields.commit,outcome:fields.outcome,...(fields.defect?{defect:fields.defect}:{})});
    return call('test-batch','result',{batchId,id,environment,evidence:file,...fields},options);
  }
  // The supervisor's exception for qA2, with a receipt that repeats it.
  function exception(batchId,commit,options){
    const x={batchId,commit,exceptionId:'e-'+commit.length,kind:'external',scope:['qA2'],reason:'the vendor is down',owner:'S1',next:'run qA2 when it is back'};
    return call('test-batch','exception',{...x,receipt:save(path.join(root,'exception-'+commit.length+'.json'),x)},{user:'sup',...options});
  }
  return {root,run,repo,C1,C2,api:require(path.join(scripts,'test-batch.cjs')),call,freeze,answer,build,check,deploy,installed,batches,sharedPrefix,
    sample,unavailable,result,exception};
}

for(const platform of Object.keys(PLATFORMS)){
  test(platform+' a candidate frozen as a 7-character abbreviation is stored as the full commit, so the batch deploys and is adopted',t=>{
    const f=fixture(t,platform);
    const frozen=f.freeze('B1',f.C1.slice(0,7));
    assert.equal(frozen.commit,f.C1,'the freeze reply gives the full commit to copy');
    assert.equal(f.batches()[0].commit,f.C1,'the batch stores the full commit');
    // lane-delivery.cjs hands the guard the full commit it resolved. It is the batch's own version, so it is no change of
    // candidate that has to wait for the round to be collected.
    assert.equal(typeof f.api.guard(f.run,'candidate',{segment:'S1',criteria:['A'],commit:f.C1}),'string');
    f.answer('B1',frozen.commit,'qA');
    assert.equal(f.answer('B1',frozen.commit,'qA2').collected,true);
    // deployment.cjs binds a build to the batch with the full commit the target's authorization lists.
    const permit=f.check(f.build('B1',f.C1));
    assert.equal(permit.ok,true,String(permit.problems));
    assert.deepEqual([f.deploy(permit).kind,f.installed()],['deploy_success',f.C1]);
    // submission-review.cjs asks for adoption with the full commit the submission recorded.
    assert.equal(typeof f.api.guard(f.run,'accept',{criteria:['A','A2'],commit:f.C1}),'string');
  });
  // R7P-1 follow-up (/root 2026-12-18 22:44). When the candidate changes, every defect of the round needs an adopted fix
  // inside the new candidate. test-batch.cjs asked git about that only for spellings of 7 to 64 characters, so a new
  // candidate written in 4 to 6 characters was refused as lacking the fix it holds. Both commits are now resolved in the
  // task repo by the shared resolver first, and a candidate that lacks the fix is refused as before.
  test(platform+' R7P-1 a new candidate written in 4 characters that holds the adopted fix is taken, and one that lacks it is refused',t=>{
    const f=fixture(t,platform);
    f.freeze('B1',f.C1);
    f.result('B1','qA',{commit:f.C1,outcome:'FAIL',defect:'D1'});
    f.answer('B1',f.C1,'qA2');
    save(path.join(f.run,'dispatch.json'),{packages:{completed:[{id:'FX',defects:['D1'],commit:f.C2,collectedAt:new Date().toISOString(),acceptanceIds:['A'],segment:'S1'}]}});
    const git=(...args)=>execFileSync('git',[...GIT,'-C',f.repo,...args],{encoding:'utf8'}).trim();
    const C3=git('commit-tree',f.C1+'^{tree}','-p',f.C1,'-m','without the fix'),short=commit=>git('rev-parse','--short=4',commit);
    assert.ok(short(f.C2).length<=6,short(f.C2));
    assert.equal(typeof f.api.guard(f.run,'candidate',{segment:'S1',criteria:['A'],commit:short(f.C2)}),'string','the fix is inside the commit those characters name');
    assert.throws(()=>f.api.guard(f.run,'candidate',{segment:'S1',criteria:['A'],commit:short(C3)}),/候選未包含本輪已採用的修正：D1/);
  });
  test(platform+' a candidate frozen as a 12-character abbreviation is stored in full, and a revision writing the same commit in 7 characters is the same version',t=>{
    const f=fixture(t,platform);
    assert.equal(f.freeze('B1',f.C1.slice(0,12)).commit,f.C1);
    f.answer('B1',f.C1,'qA');
    const revision={previousBatchId:'B1',impact:[],reason:'retest qA2 on the same candidate'};
    const receipt=commit=>save(path.join(f.root,'B2-decision-'+commit.length+'.json'),{...revision,batchId:'B2',commit});
    // The revision receipt is written before the freeze, so it carries the full commit. Written as the abbreviation, the
    // refusal names the full commit to copy.
    assert.match(f.freeze('B2',f.C1.slice(0,7),{...revision,receipt:receipt(f.C1.slice(0,7))},{ok:false}),new RegExp('commit 應為 '+f.C1));
    // qA2 has no result yet. The two spellings used to read as a change of candidate before the round was collected, and
    // the revision was refused. They name one commit, so the PASS of qA carries forward and only qA2 runs again.
    const next=f.freeze('B2',f.C1.slice(0,7),{...revision,receipt:receipt(f.C1)});
    assert.equal(next.commit,f.C1);
    assert.deepEqual(next.pending,['qA2']);
    assert.equal(f.batches().find(b=>b.batchId==='B2').results.find(r=>r.id==='qA')?.reusedFrom,'B1');
  });
  test(platform+' an abbreviation naming several commits, or a commit the task repo lacks, is refused at freeze with what to copy',t=>{
    const f=fixture(t,platform);
    const shared=f.sharedPrefix(),prefix=shared[0].slice(0,4);
    const refusal=f.freeze('B1',prefix,{},{ok:false});
    assert.match(refusal,new RegExp('批次 B1 的 commit 寫 "'+prefix+'"，這個縮寫在任務 repo '+pattern(f.repo)+' 對到 \\d+ 個提交'));
    for(const sha of shared)assert.ok(refusal.includes(sha),'the refusal lists '+sha+' in full, to copy');
    assert.match(refusal,/照抄要測的那一個完整提交，或改寫成只對到它的較長縮寫/);
    assert.match(f.freeze('B1','0123abc',{},{ok:false}),
      new RegExp('批次 B1 的 commit 寫 "0123abc"，任務 repo '+pattern(f.repo)+' 裡沒有這個提交。先確認候選已提交到這個 repo，再照抄它的完整提交'));
    assert.deepEqual(f.batches(),[],'a refused freeze records nothing');
    assert.equal(f.freeze('B1',shared[1]).commit,shared[1],'the full commit copied from the refusal is taken');
  });
  test(platform+' a version that is no Git commit is stored exactly as written',t=>{
    const f=fixture(t,platform,{withRepo:false});
    assert.equal(f.freeze('B1','rev-a').commit,'rev-a');
    assert.equal(f.batches()[0].commit,'rev-a');
    assert.deepEqual(f.answer('B1','rev-a','qA').pending,['qA2'],'a result with the same text is taken');
    assert.match(f.answer('B1','REV-A','qA2',{ok:false}),/commit 應為 "rev-a"，收到 "REV-A"/);
  });
  test(platform+' a build naming the batch commit in 7 characters is refused with the full commit to copy, and the full one builds',t=>{
    const f=fixture(t,platform),short=f.C1.slice(0,7);
    f.freeze('B1',short);
    assert.match(f.call('segment-tests','build',{batchId:'B1',segment:'S1',target:'T',commit:short},{ok:false}),
      new RegExp('須綁定區段、同版批次及授權的完整提交。批次 B1 存下的提交是 '+f.C1+'，建置的若是這一版，commit 照抄 '+f.C1));
    assert.equal(f.check(f.build('B1',f.C1)).ok,true,'the full commit copied from the refusal builds and passes the deploy check');
  });
}
// A blind test run of four questions on a sandbox repository, whose commit the batch stores in full. The originals carry
// the batch's commit, so before is written in full, and after is written in 12 characters as git log shows it. The run
// is returned for the test to send to intake. batch:false freezes no batch and registers no answers.
function receivedRun(t,platform,{batch=true}={}){
  const run=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lt-freeze-verify-'))),at=n=>path.join(run,n),scripts=path.join(ROOT,PLATFORMS[platform]);
  t.after(()=>fs.rmSync(run,{recursive:true,force:true}));
  const git=(...a)=>execFileSync('git',[...GIT,'-C',run,...a],{encoding:'utf8',env:{PATH:process.env.PATH,HOME:run,GIT_CONFIG_NOSYSTEM:'1'},stdio:['ignore','pipe','pipe']}).trim();
  git('init','-q');fs.writeFileSync(at('a.txt'),'1\n');git('add','a.txt');git('commit','-qm','c1');
  const C1=git('rev-parse','HEAD'),sha=x=>require('node:crypto').createHash('sha256').update(x).digest('hex');
  const contract={criteria:['A','B'].map(id=>({id,requirement:id,verify:'read',verificationPlan:{checkAt:'criterion'}}))};
  save(at('binding.json'),{platform,workflowRevision:4,workflowVersion:11,allowedRoots:[run],supervisorId:'s',executorId:'e',projectRoot:run,
    contractSha256:sha(fs.readFileSync(save(at('contract.json'),contract)))});
  const pack={id:'original',attemptId:'first',handle:'agent:unit-test',commit:C1,deliveryRole:'test',acceptanceIds:['A','B'],
    instructions:{stops:[{kind:'human_checkpoint',when:'permission missing'}]}};
  save(at('dispatch.json'),{packages:{inFlight:[pack],returned:[],completed:[],ready:[],blocked:[]}});
  const cases=['normal','boundary','error','mutation'].map((kind,i)=>({id:kind,kind,input:i,target:'export',forbidden:'publish',
    acceptanceIds:[i<2?'A':'B'],dependsOn:[],steps:[{operation:'size',expected:'2',next:'end',compare:i?'exact':'number'}]}));
  const env={...process.env};delete env.LONG_TASK_HOME;delete env.NODE_TEST_CONTEXT;
  function cli(entry,...args){
    const actor=entry==='test-batch'&&args[0]==='freeze'?'s':'e';
    const p=spawnSync(process.execPath,[path.join(scripts,entry+'.cjs'),...args],{encoding:'utf8',timeout:30000,
      env:{...env,...(platform==='codex'?{CODEX_THREAD_ID:actor,CODEX_SESSION_ID:actor}:{CLAUDE_SESSION_ID:actor})}});
    assert.equal(p.status,0,p.stderr);
    return JSON.parse(p.stdout);
  }
  const s=cli('verify-run',run,pack.id,save(at('questions.json'),{commit:C1,author:pack.handle,blind:true,cases}));
  const r={planId:s.id,before:C1,after:C1.slice(0,12),startedAt:s.at,ran:cases.length,
    results:cases.map(c=>({id:c.id,inputSource:'real',target:c.target,calls:1,evidence:at(c.id+'.json'),effects:[],
      sources:[save(at(c.id+'.log'),'export size '+(c.kind==='normal'?'2.00':'2'))],
      steps:[{operation:'size',observed:c.kind==='normal'?'2.00':'2',next:'end'}]}))};
  r.results[2].defect='defect';
  const batchId=r.planId,environment='lab';
  const frozen=batch&&cli('test-batch','freeze',run,save(at('freeze.json'),{batchId,segment:'main',target:'app',environment,commit:C1.slice(0,12),
    cases:cases.map(c=>({id:c.id,feature:c.target,expected:c.steps[0].expected,criteria:c.acceptanceIds,dependsOn:c.dependsOn,evidence:at(c.id+'.json')}))}));
  r.startedAt=new Date().toISOString();
  for(const v of batch?r.results:[]){
    const {evidence,...rest}=v;
    save(evidence,{...rest,planId:r.planId,commit:r.before});
    cli('test-batch','result',run,save(at('result.json'),{batchId,commit:frozen.commit,environment,id:v.id,evidence,outcome:v.defect?'FAIL':'PASS',
      ...(v.defect?{defect:v.defect,failureReview:{checkedBy:'reviewer',cause:'wrong export',reproduce:'run export',impact:[v.id]}}:{})}));
  }
  const verify=require(path.join(scripts,'verify-run.cjs'));
  return {verify,run,C1,batchId,pack,r,at,stored:path.join(run,'test-plans',sha(JSON.stringify(r.planId))+'.json.result')};
}
for(const platform of Object.keys(PLATFORMS)){
  test(platform+' a sample receipt, an exception and a smoke run that name the batch commit another way are refused with the commit to copy, and copying it is taken',t=>{
    const f=fixture(t,platform,{handoff:true}),short=f.C1.slice(0,7);
    // The checker's receipt is written before the freeze, here from git log.
    assert.match(f.freeze('B1',short,{samples:[f.sample(short)]},{ok:false}),
      new RegExp('樣本過期、來源或檢查回執不符：qA2，檢查回執的 commit 應為本批存下的 "'+f.C1+'"，收到 "'+short+'"'));
    assert.equal(f.freeze('B1',short,{samples:[f.sample(f.C1)]}).commit,f.C1,'a receipt naming the full commit is taken');
    assert.match(f.exception('B1',short,{ok:false}),
      new RegExp('監督須附例外識別、版本、範圍、理由、接續責任人與下一步，commit 應為本批存下的 "'+f.C1+'"，收到 "'+short+'"'));
    assert.deepEqual(f.exception('B1',f.C1).pending,['qA','qA2'],'the exception naming the full commit is registered');
    // The smoke run after B1 is deployed, written with the commit git log shows.
    const g=fixture(t,platform),brief=g.C1.slice(0,7);
    g.freeze('B1',brief);
    assert.equal(g.deploy(g.check(g.build('B1',g.C1))).kind,'deploy_success');
    const startedAt=new Date().toISOString();
    g.answer('B1',g.C1,'qA');g.answer('B1',g.C1,'qA2');
    const answers=g.batches()[0].results;
    const record=(commit,ok)=>g.call('segment-tests','record',{segment:'S1',batchId:'B1',commit,startedAt,finishedAt:new Date().toISOString(),
      scenarios:answers.map(r=>({id:r.id,outcome:r.outcome,evidence:[r.proof.path]}))},{ok});
    assert.match(record(brief,false),new RegExp('找不到區段 S1 在版本 '+brief+' 的測試批次 B1：短測須先由監督凍結同版測試批次，batchId 填那一批。批次 B1 存下的版本是 '+
      g.C1+'，這場測的若是這一版，commit 照抄 '+g.C1));
    assert.equal(record(g.C1,true).recorded,true,'the run copying the full commit from the refusal is recorded');
  });
  test(platform+' an unavailable original that names the batch commit in 7 characters is refused with the commit to copy, and the full one is taken',t=>{
    const f=fixture(t,platform,{handoff:true}),short=f.C1.slice(0,7);
    f.freeze('B1',short);
    f.result('B1','qA',{commit:f.C1,outcome:'FAIL',defect:'D1'});
    const skip=commit=>({commit:f.C1,outcome:'SKIPPED',blockedBy:'qA',reason:'qA gave no input',next:'run qA2 after the fix',unavailable:f.unavailable(commit)});
    assert.match(f.result('B1','qA2',skip(short),{ok:false}),
      new RegExp('跳過須核對已登記樣本不適用的原因、範圍與摘要，unavailable 原件的 commit 應為本批存下的 "'+f.C1+'"，收到 "'+short+'"'));
    assert.deepEqual(f.result('B1','qA2',skip(f.C1)).pending,[]);
  });
  test(platform+' a run whose plan a frozen batch holds is refused at intake when before or after names the batch commit another way, and the copied run serves the repair',t=>{
    const {verify,run,C1,batchId,pack,r,stored}=receivedRun(t,platform);
    const lead='收件 original：題本 '+batchId.slice(0,12)+' 屬於測試批次 '+batchId+'，testRun 的 before、after 與每題原件的 commit 都要照抄批次存下的完整提交 '+C1+'，';
    assert.throws(()=>verify.receive(run,pack,r),new RegExp(lead+'after 寫的是 "'+C1.slice(0,12)+'"。改寫成這個提交後重新交回，這份結果沒有記錄'));
    assert.equal(fs.existsSync(stored),false,'nothing is recorded, so the corrected run can still be received');
    assert.throws(()=>verify.receive(run,pack,{...r,before:C1.slice(0,7),after:C1.slice(0,7)}),
      new RegExp(lead+'before 寫的是 "'+C1.slice(0,7)+'"、after 寫的是 "'+C1.slice(0,7)+'"'));
    assert.equal(verify.receive(run,pack,{...r,after:C1}).after,C1);
    // Taken in 12 characters, the run could never serve this check, which compares the commit as written.
    assert.doesNotThrow(()=>verify.beforeRepair(run,{acceptanceIds:['B'],defects:['defect']}));
  });
  test(platform+' an original naming the batch commit another way is refused at intake with the full commit it must carry',t=>{
    const {verify,run,C1,pack,r,at,stored}=receivedRun(t,platform);
    const original=at('error.json');
    fs.writeFileSync(original,JSON.stringify({...JSON.parse(fs.readFileSync(original,'utf8')),commit:C1.slice(0,7)}));
    assert.throws(()=>verify.receive(run,pack,{...r,after:C1}),
      new RegExp('error：原件與題號、版本、觀察、缺陷或副作用不符。原件 '+pattern(original)+' 和交回的結果不同：commit（原件 "'+C1.slice(0,7)+'"，交回 "'+C1+'"）'));
    assert.equal(fs.existsSync(stored),false);
  });
  test(platform+' without a test batch a V4 run keeps any spelling of the dispatched commit, and with one the same run copies the full commit',t=>{
    const blocked=x=>({planId:x.r.planId,before:x.C1.slice(0,7),after:x.C1.slice(0,12),ran:0,
      results:x.r.results.map(v=>({id:v.id,blocked:'human_checkpoint',reason:'permission missing',breakpoint:'before '+v.id}))});
    const free=receivedRun(t,platform,{batch:false}),kept=free.verify.receive(free.run,free.pack,blocked(free));
    assert.deepEqual([kept.before,kept.after],[free.C1.slice(0,7),free.C1.slice(0,12)]);
    const held=receivedRun(t,platform);
    assert.throws(()=>held.verify.receive(held.run,held.pack,blocked(held)),/都要照抄批次存下的完整提交/);
  });
  test(platform+' the same freeze resent with the full commit from the freeze reply, or a full freeze resent in 12 characters, is a duplicate that leaves the batch as it was',t=>{
    const f=fixture(t,platform);
    const frozen=f.freeze('B1',f.C1.slice(0,7)),stored=JSON.stringify(f.batches());
    const again=f.freeze('B1',frozen.commit);
    assert.deepEqual([again.duplicate,again.commit],[true,f.C1],'the full commit copied from the reply names the frozen batch');
    assert.equal(f.freeze('B1',f.C1.slice(0,7)).duplicate,true,'the freeze as first written stays a duplicate');
    assert.equal(JSON.stringify(f.batches()),stored,'nothing was frozen again and the batch is unchanged');
    const g=fixture(t,platform);
    g.freeze('B1',g.C1);
    const kept=JSON.stringify(g.batches());
    assert.equal(g.freeze('B1',g.C1.slice(0,12)).duplicate,true,'a 12-character abbreviation of the stored commit names the same batch');
    assert.equal(JSON.stringify(g.batches()),kept);
  });
  test(platform+' a resend of a frozen batch naming another commit or other cases is still refused as a revision',t=>{
    const f=fixture(t,platform);
    f.freeze('B1',f.C1.slice(0,7));
    const stored=JSON.stringify(f.batches());
    for(const commit of [f.C2,f.C2.slice(0,7)])assert.equal(f.freeze('B1',commit,{},{ok:false}),'批次已凍結，修訂須另編批次');
    const cases=['A','A2'].map(c=>({id:'q'+c,feature:'f'+c,criteria:[c],dependsOn:[],expected:c==='A2'?'another answer':'ok',
      evidence:path.join(f.root,'evidence','B1-q'+c+'.json')}));
    assert.equal(f.freeze('B1',f.C1,{cases},{ok:false}),'批次已凍結，修訂須另編批次','the same commit with other cases is a revision');
    assert.equal(JSON.stringify(f.batches()),stored);
  });
}

