'use strict';
// R9L-2 (/root 2026-12-19). A commit checked in a repo the caller names, lane-delivery.cjs open's repo or candidate.cjs
// --source, has to come from the task repo's Git repository. That is the registered deploy repo, or the repo the project
// root is in when no deploy is registered, and any other worktree of it counts. Why the behavior matters.
// - The refusal is the one place that tells the sender which repo to use. It read "送審：候選提交要來自任務登記的部署 repo"
//   on every entry, so a lane delivery was told it was a submission, and a task with no deploy registered was sent to
//   find a deploy registration it does not have. It now names the deploy repo or the project root's repo by its real path.
// - A folder outside Git stopped on git's own error, which names no repo. It gets the same refusal.
// - Another worktree of the same repository is still taken, so the refusal does not stop a legitimate checkout.
// - R9L-3 (/root 2026-12-19). Lane delivery asked only the named folder whether it is in Git, so a folder outside Git
//   with a hex version skipped the rule and the version was kept as text. That text never matches the full commit the
//   task repo's checks resolve, so the batch stalled later at collect or submission. Where the rule covers the task, a
//   deploy registered (new or legacy) or a new task with the task repo in Git, it now gets the same refusal at once. A
//   version that is no hex, a legacy task with no deploy and a task repo outside Git keep the text, as in A9.
// Every repository is a sandbox under the test's temporary root. Nothing deploys and the project repository is not written.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync,execFileSync}=require('node:child_process');
const test=require('node:test'),assert=require('node:assert/strict');
for(const key of ['CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID'])delete process.env[key];
const ROOT=path.resolve(__dirname,'..');
const PLATFORMS={codex:'codex/.agents/skills/long-task-supervisor/scripts','claude-code':'claude-code/.claude/skills/long-task-supervisor/scripts'};
const save=(file,x)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof x==='string'?x:JSON.stringify(x));return file;};
const GIT=['-c','user.name=fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','-c','init.defaultBranch=main'];
const WORKTREES='，或同一個 Git 庫的其他工作樹';
// A new task whose project root is the app folder of a sandbox repository, with another repository, a plain folder and a
// second worktree of the task repository beside it, all inside the allowed root. deploy registers the task repository.
// legacy writes the binding without workflowRevision 4, and gitless makes the project root a folder outside Git.
function fixture(t,platform,{deploy=false,legacy=false,gitless=false}={}){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lt-same-repo-'))),run=path.join(root,'run'),home=path.join(root,'home');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(run);fs.mkdirSync(home);
  const scripts=path.join(ROOT,PLATFORMS[platform]);
  const git=(dir,...args)=>execFileSync('git',[...GIT,'-C',dir,...args],{encoding:'utf8',env:{PATH:process.env.PATH,HOME:home,GIT_CONFIG_NOSYSTEM:'1'}}).trim();
  const make=(dir,file)=>{fs.mkdirSync(path.join(dir,path.dirname(file)),{recursive:true});git(dir,'init','-q');
    fs.writeFileSync(path.join(dir,file),file+'\n');git(dir,'add',file);git(dir,'commit','-q','-m',file);return git(dir,'rev-parse','HEAD');};
  const repo=path.join(root,'repo'),app=path.join(repo,'app'),other=path.join(root,'other'),plain=path.join(root,'plain'),tree=path.join(root,'tree');
  const C=make(repo,'app/app.txt'),O=make(other,'other.txt');
  fs.mkdirSync(plain);git(repo,'worktree','add','-q','-b','section',tree);
  const site=path.join(root,'site');fs.mkdirSync(site);
  const contract=save(path.join(run,'contract.json'),{goal:'a candidate comes from the task repository',criteria:[{id:'A'}]});
  save(path.join(run,'binding.json'),{platform,workflowVersion:11,...(legacy?{}:{workflowRevision:4}),executorId:'exec',supervisorId:'sup',allowedRoots:[root],
    projectRoot:gitless?site:app,contractSha256:require('node:crypto').createHash('sha256').update(fs.readFileSync(contract)).digest('hex')});
  save(path.join(run,'segments.json'),{segments:[{id:'S1',criteria:['A'],dependsOn:[],
    smoke:{scenarios:[{id:'qA',criteria:['A'],dependsOn:[],endToEnd:true,maxMinutes:1}],handoffs:[]}}]});
  if(deploy)save(path.join(run,'deploy.json'),{deploy:{repo}});
  const actor=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
  const env={...process.env,CODEX_THREAD_ID:'',CODEX_SESSION_ID:'',CLAUDE_SESSION_ID:'',LONG_TASK_HOME:home,LONG_TASK_TELEMETRY_DIR:path.join(root,'archive'),[actor]:'exec'};
  let seq=0;
  // Returns the exit code with the reply or the refusal.
  const call=args=>{const r=spawnSync(process.execPath,args,{env,encoding:'utf8',timeout:60000});
    let out=null;try{out=JSON.parse(r.stdout);}catch{}
    return {code:r.status,out,err:(r.stderr||'').trim()};};
  // The lane delivery entry, from the lane's executor.
  const open=(dir,commit)=>call([path.join(scripts,'lane-delivery.cjs'),'open',run,
    save(path.join(root,'in',String(++seq)+'.json'),{segment:'S1',criteria:['A'],branch:'b'+seq,commit,repo:dir})]);
  // The submission entry. The repo is checked before any manifest is written.
  const submit=(dir,commit)=>call([path.join(scripts,'candidate.cjs'),run,path.join(root,'state'),'WP-1',path.join(root,'manifest'+(++seq)+'.json'),
    '--source',dir,commit,save(path.join(root,'evidence.md'),'evidence\n')]);
  return {repo,other,plain,tree,C,O,open,submit,short:(dir,commit)=>git(dir,'rev-parse','--short=4',commit)};
}

for(const platform of Object.keys(PLATFORMS)){
  test(platform+' R9L-2 with a deploy registered, a commit from another repository is refused with the deploy repo to use',t=>{
    const f=fixture(t,platform,{deploy:true});
    const want='候選提交要來自任務登記的部署 repo '+f.repo+WORKTREES;
    for(const [entry,r] of [['lane delivery',f.open(f.other,f.O)],['submission',f.submit(f.other,f.O)]]){
      assert.equal(r.code,1,entry+' takes no commit from another repository');
      assert.ok(r.err.includes(want),entry+' names the deploy repo by its real path and allows its worktrees: '+r.err);
      assert.doesNotMatch(r.err,/送審/,entry+' carries no submission prefix, since lane delivery reads the same refusal');
    }
  });
  test(platform+' R9L-2 with no deploy registered, a commit from another repository or a folder outside Git is refused with the project root\'s repo to use',t=>{
    const f=fixture(t,platform);
    const want='候選提交要來自 binding 的 projectRoot 所在的 repo '+f.repo+WORKTREES;
    for(const [entry,r] of [['lane delivery',f.open(f.other,f.O)],['submission',f.submit(f.other,f.O)],['submission from a folder outside Git',f.submit(f.plain,f.C)]]){
      assert.equal(r.code,1,entry+' is refused');
      assert.ok(r.err.includes(want),entry+' names the repo the project root is in by its real path: '+r.err);
      assert.doesNotMatch(r.err,/部署|送審/,entry+' sends no one to a deploy registration the task does not have');
    }
  });
  test(platform+' R9L-2 another worktree of the task repository is taken, with or without a deploy registered',t=>{
    for(const deploy of [false,true]){
      const f=fixture(t,platform,{deploy});
      const r=f.open(f.tree,f.short(f.tree,f.C));
      assert.equal(r.code,0,(deploy?'deploy registered':'no deploy')+', a worktree of the task repository is the same Git repository: '+r.err);
      assert.equal(r.out.commit,f.C,'the commit is resolved in that worktree and stored in full');
    }
  });
  test(platform+' R9L-3 a named folder outside Git with a hex version is refused where the same-repo rule covers the task',t=>{
    const cases=[[{},'候選提交要來自 binding 的 projectRoot 所在的 repo '],[{deploy:true},'候選提交要來自任務登記的部署 repo '],
      [{deploy:true,legacy:true},'候選提交要來自任務登記的部署 repo ']];
    for(const [options,lead] of cases){
      const f=fixture(t,platform,options),r=f.open(f.plain,f.C.slice(0,7));
      assert.equal(r.code,1,JSON.stringify(options)+' takes no hex version from a folder outside Git, since it cannot match the task repo later: '+r.err);
      assert.ok(r.err.includes(lead+f.repo+WORKTREES),JSON.stringify(options)+' names the repo to use, as for another repository: '+r.err);
    }
  });
  test(platform+' R9L-3 a version that is no hex, a legacy task with no deploy and a task repo outside Git keep the text',t=>{
    const hash='sha256:'+'a'.repeat(64);
    const cases=[[{},hash,'a version file hash is no commit'],[{legacy:true},null,'a legacy task with no deploy keeps v1.33.0'],
      [{gitless:true},null,'a task repo outside Git has no commit to resolve']];
    for(const [options,given,why] of cases){
      const f=fixture(t,platform,options),value=given||f.C.slice(0,7),r=f.open(f.plain,value);
      assert.equal(r.code,0,why+': '+r.err);
      assert.equal(r.out.commit,value,why+', so the version is kept as written');
      assert.equal(r.out.repo,f.plain,why+', and the named folder stays the batch repo');
    }
  });
}
