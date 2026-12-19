'use strict';
// R8-B1 (/root 2026-12-18). When a round's candidate changes, test-batch.cjs checks that every defect of the round has an
// adopted fix inside the new candidate. Why the behavior matters, case by case.
// - A task that registered no deploy still has a task repo, its project root, and freeze and collect already resolve
//   commits there. The candidate check read only deploy.json's deploy.repo, so in such a task every new candidate not
//   written exactly as a fix's commit was refused as lacking the fix, even a commit built on top of it. The mainline could
//   neither move to the fixed version nor freeze the revision that retests it, and the round stalled.
// - A descendant of the fix written in full or in 4 characters, a candidate that holds the fixes of two packages, and a
//   revision frozen through the freeze entry are taken. A candidate without the fix is still refused, so only a version
//   that holds the fix gets through. A task whose deploy registration names the repo checks the same way.
// - A project root that is a folder inside a repository is the same task repo for freeze as for collect and the
//   registration entries (acceptance-audit.cjs commitRepo). Freeze used to take a repo only when the folder held .git
//   itself, so it kept an abbreviation as written there and refused a revision written as a full commit.
// Every repository is a sandbox under the test's temporary root. Nothing deploys and the project repository is not written.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync,execFileSync}=require('node:child_process');
const test=require('node:test'),assert=require('node:assert/strict');
for(const key of ['CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID'])delete process.env[key];
const ROOT=path.resolve(__dirname,'..');
const PLATFORMS={codex:'codex/.agents/skills/long-task-supervisor/scripts','claude-code':'claude-code/.claude/skills/long-task-supervisor/scripts'};
const save=(file,x)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof x==='string'?x:JSON.stringify(x));return file;};
const GIT=['-c','user.name=fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','-c','init.defaultBranch=main'];
// One segment S1 with smoke questions qA and qA2 on a sandbox repository with commits C1 and C2. deploy:true registers
// the repository in deploy.json with one target, as a task that deploys does. sub:true makes the project root the app
// folder inside the repository.
function fixture(t,platform,{deploy=false,sub=false}={}){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lt-candidate-repo-'))),run=path.join(root,'run'),home=path.join(root,'home');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(run);fs.mkdirSync(home);
  const scripts=path.join(ROOT,PLATFORMS[platform]),repo=path.join(root,'repo');
  const git=(...args)=>execFileSync('git',[...GIT,'-C',repo,...args],{encoding:'utf8',env:{PATH:process.env.PATH,HOME:home,GIT_CONFIG_NOSYSTEM:'1'}}).trim();
  fs.mkdirSync(path.join(repo,'app'),{recursive:true});git('init','-q');
  const commits=[];
  for(const v of ['v1','v2']){fs.writeFileSync(path.join(repo,'app','app.txt'),v+'\n');git('add','app/app.txt');git('commit','-q','-m',v);commits.push(git('rev-parse','HEAD'));}
  const [C1,C2]=commits,target='T',environment='sandbox',actor=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
  const env={...process.env,CODEX_THREAD_ID:'',CODEX_SESSION_ID:'',CLAUDE_SESSION_ID:'',LONG_TASK_HOME:home,LONG_TASK_TELEMETRY_DIR:path.join(root,'archive')};
  save(path.join(run,'binding.json'),{platform,workflowVersion:11,workflowRevision:4,executorId:'exec',supervisorId:'sup',allowedRoots:[root],
    projectRoot:sub?path.join(repo,'app'):repo});
  save(path.join(run,'contract.json'),{goal:'a new candidate holds the adopted fixes',criteria:[{id:'A'},{id:'A2'}]});
  save(path.join(run,'segments.json'),{segments:[{id:'S1',criteria:['A','A2'],dependsOn:[],
    smoke:{scenarios:['A','A2'].map(c=>({id:'q'+c,criteria:[c],dependsOn:[],endToEnd:true,maxMinutes:1})),handoffs:[]}}]});
  if(deploy){
    const adapter=save(path.join(root,'target','entry.sh'),'#!/bin/sh\nexit 1\n');fs.chmodSync(adapter,0o700);
    const authorization=save(path.join(root,'approved.json'),{target,environment,lane:'main',timeoutMs:30000,commits,evidence:'local fixture'});
    require(path.join(scripts,'segment-tests.cjs')).writeDeploy(run,{commands:['bash ./release.sh'],minutes:1,repo,
      targets:[{target,environment,lane:'main',adapter,authorization,dependencies:'pinned',parameters:'none',buildEnvironment:'sandbox'}]});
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
  const cases=batchId=>['A','A2'].map(c=>({id:'q'+c,feature:'f'+c,criteria:[c],dependsOn:[],expected:'ok',evidence:evidence(batchId,'q'+c)}));
  const freeze=(batchId,commit,extra={},options={})=>call('test-batch','freeze',{batchId,segment:'S1',target,environment,commit,cases:cases(batchId),...extra},
    {user:'sup',...options});
  // A revision of B1 to commit, frozen through the freeze entry with the supervisor's receipt.
  function revise(batchId,commit,impact,options){
    const revision={previousBatchId:'B1',impact,reason:'retest the fixed questions'};
    return freeze(batchId,commit,{...revision,receipt:save(path.join(root,batchId+'-decision.json'),{...revision,batchId,commit})},options);
  }
  // A question's original and its registration, with the same commit, outcome and defect.
  function result(batchId,id,commit,outcome,defect){
    const file=save(evidence(batchId,id),{id,batchId,commit,outcome,...(defect?{defect}:{})});
    return call('test-batch','result',{batchId,id,environment,evidence:file,commit,outcome,...(defect?{defect}:{})});
  }
  // Fix packages the mainline collected, as dispatch.cjs records them.
  const adopt=fixes=>save(path.join(run,'dispatch.json'),{packages:{completed:fixes.map(x=>({...x,collectedAt:new Date().toISOString(),segment:'S1'}))}});
  const on=(parent,message)=>git('commit-tree',parent+'^{tree}','-p',parent,'-m',message),short=commit=>git('rev-parse','--short=4',commit);
  const api=require(path.join(scripts,'test-batch.cjs'));
  const swap=(criteria,commit)=>api.guard(run,'candidate',{segment:'S1',criteria,commit});
  const file=path.join(run,'test-batches.json'),batches=()=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).batches:[];
  return {root,run,repo,C1,C2,call,freeze,revise,result,adopt,on,short,swap,batches};
}

for(const platform of Object.keys(PLATFORMS)){
  for(const deploy of [false,true]){
    const label=deploy?'with the deploy repo registered':'with no deploy registered and a Git project root';
    test(platform+' R8-B1 '+label+', a candidate built on the adopted fix is taken in full, in 4 characters and as a revision, and one without it is refused',t=>{
      const f=fixture(t,platform,{deploy});
      f.freeze('B1',f.C1);
      f.result('B1','qA',f.C1,'FAIL','D1');
      assert.equal(f.result('B1','qA2',f.C1,'PASS').collected,true);
      f.adopt([{id:'FX',defects:['D1'],commit:f.C2,acceptanceIds:['A']}]);
      const C3=f.on(f.C2,'on top of the fix'),C4=f.on(f.C1,'without the fix');
      assert.ok(f.short(C3).length<=6,f.short(C3));
      assert.equal(typeof f.swap(['A'],f.C2),'string','the fix commit itself');
      assert.equal(typeof f.swap(['A'],C3),'string','a full commit built on the fix holds it');
      assert.equal(typeof f.swap(['A'],f.short(C3)),'string','the same commit in 4 characters, resolved in the task repo');
      for(const commit of [C4,f.short(C4)])assert.throws(()=>f.swap(['A'],commit),/候選未包含本輪已採用的修正：D1/,'a candidate without the fix is still refused');
      assert.match(f.revise('B3',C4,['qA'],{ok:false}),/候選未包含本輪已採用的修正：D1/,'freeze refuses a revision to a candidate without the fix');
      assert.deepEqual(f.batches().map(b=>b.batchId),['B1'],'a refused revision records nothing');
      assert.equal(f.revise('B2',C3,['qA']).commit,C3,'the revision to the fixed candidate is frozen through the freeze entry');
    });
  }
  test(platform+' R8-B1 with no deploy registered, a candidate that holds the fixes of two packages is taken, and one holding only the first is refused',t=>{
    const f=fixture(t,platform);
    f.freeze('B1',f.C1);
    f.result('B1','qA',f.C1,'FAIL','D1');
    assert.equal(f.result('B1','qA2',f.C1,'FAIL','D2').collected,true);
    const F2=f.on(f.C2,'fix D2 on top of fix D1');
    f.adopt([{id:'FX1',defects:['D1'],commit:f.C2,acceptanceIds:['A']},{id:'FX2',defects:['D2'],commit:F2,acceptanceIds:['A2']}]);
    assert.equal(typeof f.swap(['A','A2'],F2),'string','both fixes are inside F2');
    assert.throws(()=>f.swap(['A','A2'],f.C2),/候選未包含本輪已採用的修正：D2/,'the first fix alone lacks D2');
    assert.equal(f.revise('B2',F2,['qA','qA2']).commit,F2,'the revision to the candidate with both fixes is frozen');
  });
  test(platform+' R8-B1 a project root inside a repository resolves at freeze like at collect, so an abbreviation is stored in full and a revision is taken',t=>{
    const f=fixture(t,platform,{sub:true});
    assert.equal(f.freeze('B1',f.C1.slice(0,7)).commit,f.C1,'the freeze reply gives the full commit to copy');
    assert.equal(f.batches()[0].commit,f.C1,'the batch stores the full commit');
    f.result('B1','qA',f.C1,'FAIL','D1');
    assert.equal(f.result('B1','qA2',f.C1,'PASS').collected,true);
    f.adopt([{id:'FX',defects:['D1'],commit:f.C2,acceptanceIds:['A']}]);
    const C3=f.on(f.C2,'on top of the fix');
    assert.equal(f.revise('B2',C3,['qA']).commit,C3,'a revision written as a full commit is resolved in the repository the folder is in');
  });
}
