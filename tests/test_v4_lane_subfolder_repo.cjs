'use strict';
// R8-B1b (/root 2026-12-19). Freeze, collect and the registration entries ask git whether the task repo is a Git checkout
// (acceptance-audit.cjs commitRepo), so a project root that is a folder inside a repository resolves commits and freeze
// stores the full commit there. lane-delivery.cjs asked only whether the folder held .git itself. Why the behavior matters.
// - A lane delivery written in 4 to 6 characters was kept as text in such a task, while the frozen batch holds the full
//   commit. The candidate guard compares the two as text, so the batch's own version read as a change of candidate and
//   the delivery was refused before the round was collected. Resolved in the same repository, it is the same candidate,
//   and a delivery on another commit is still refused.
// - A B package labelled implementation is a code candidate even when the sender omits --source, so it cannot skip the
//   section tests and review. In such a task the package read as no Git work and its submission went through without
//   them. A document package is still no code candidate.
// Every repository is a sandbox under the test's temporary root. Nothing deploys and the project repository is not written.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync,execFileSync}=require('node:child_process');
const test=require('node:test'),assert=require('node:assert/strict');
for(const key of ['CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID'])delete process.env[key];
const ROOT=path.resolve(__dirname,'..');
const PLATFORMS={codex:'codex/.agents/skills/long-task-supervisor/scripts','claude-code':'claude-code/.claude/skills/long-task-supervisor/scripts'};
const save=(file,x)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof x==='string'?x:JSON.stringify(x));return file;};
const GIT=['-c','user.name=fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','-c','init.defaultBranch=main'];
// A new task whose project root is the app folder inside a sandbox repository with commits C1 and C2, one segment S1
// with smoke questions qA and qA2.
function fixture(t,platform){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lt-lane-subfolder-'))),run=path.join(root,'run'),home=path.join(root,'home');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(run);fs.mkdirSync(home);
  const scripts=path.join(ROOT,PLATFORMS[platform]),repo=path.join(root,'repo'),app=path.join(repo,'app');
  const git=(...args)=>execFileSync('git',[...GIT,'-C',repo,...args],{encoding:'utf8',env:{PATH:process.env.PATH,HOME:home,GIT_CONFIG_NOSYSTEM:'1'}}).trim();
  fs.mkdirSync(app,{recursive:true});git('init','-q');
  const commits=[];
  for(const v of ['v1','v2']){fs.writeFileSync(path.join(app,'app.txt'),v+'\n');git('add','app/app.txt');git('commit','-q','-m',v);commits.push(git('rev-parse','HEAD'));}
  const [C1,C2]=commits,actor=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
  const env={...process.env,CODEX_THREAD_ID:'',CODEX_SESSION_ID:'',CLAUDE_SESSION_ID:'',LONG_TASK_HOME:home,LONG_TASK_TELEMETRY_DIR:path.join(root,'archive')};
  const contract=save(path.join(run,'contract.json'),{goal:'a lane delivers the frozen candidate',criteria:[{id:'A'},{id:'A2'}]});
  save(path.join(run,'binding.json'),{platform,workflowVersion:11,workflowRevision:4,executorId:'exec',supervisorId:'sup',allowedRoots:[root],projectRoot:app,
    contractSha256:require('node:crypto').createHash('sha256').update(fs.readFileSync(contract)).digest('hex')});
  save(path.join(run,'segments.json'),{segments:[{id:'S1',criteria:['A','A2'],dependsOn:[],
    smoke:{scenarios:['A','A2'].map(c=>({id:'q'+c,criteria:[c],dependsOn:[],endToEnd:true,maxMinutes:1})),handoffs:[]}}]});
  let seq=0;
  // Returns the exit code with the reply or the refusal.
  function call(script,op,data,user='exec'){
    const r=spawnSync(process.execPath,[path.join(scripts,script+'.cjs'),op,run,save(path.join(root,'in',String(++seq)+'.json'),data)],
      {env:{...env,[actor]:user},encoding:'utf8',timeout:60000});
    let out=null;try{out=JSON.parse(r.stdout);}catch{}
    return {code:r.status,out,err:(r.stderr||'').trim()};
  }
  const short=commit=>git('rev-parse','--short=4',commit);
  return {root,run,app,C1,C2,call,short,lane:require(path.join(scripts,'lane-delivery.cjs'))};
}

for(const platform of Object.keys(PLATFORMS)){
  test(platform+' R8-B1b with the project root inside a repository, a lane delivery in 4 characters is stored in full and is the frozen candidate',t=>{
    const f=fixture(t,platform);
    const frozen=f.call('test-batch','freeze',{batchId:'B1',segment:'S1',target:'T',environment:'sandbox',commit:f.C1.slice(0,7),
      cases:['A','A2'].map(c=>({id:'q'+c,feature:'f'+c,criteria:[c],dependsOn:[],expected:'ok',evidence:path.join(f.root,'evidence','q'+c+'.json')}))},'sup');
    assert.equal(frozen.code,0,frozen.err);
    assert.equal(frozen.out.commit,f.C1,'freeze stores the full commit');
    const s4=f.short(f.C1);
    assert.ok(s4.length>=4&&s4.length<=6,s4);
    const opened=f.call('lane-delivery','open',{segment:'S1',criteria:['A'],branch:'section',commit:s4});
    assert.equal(opened.code,0,'the batch candidate written in '+s4.length+' characters is no change of candidate: '+opened.err);
    assert.equal(opened.out.commit,f.C1,'the delivery stores the full commit');
    const other=f.call('lane-delivery','open',{segment:'S1',criteria:['A'],branch:'other',commit:f.short(f.C2)});
    assert.equal(other.code,1,'a delivery on another commit is still a change of candidate');
    assert.match(other.err,/本輪尚未收齊，不能提前更換候選/);
  });
  test(platform+' R8-B1b with the project root inside a repository, a B package labelled implementation is a code candidate without --source',t=>{
    const f=fixture(t,platform);
    const pack=(id,kind)=>({returned:[{id,acceptanceIds:['A'],evidence:[save(path.join(f.root,'wp',id+'.md'),'[工作包] id='+id+'；類型='+kind+'\n[驗收條目] A\n')]}]});
    assert.throws(()=>f.lane.assertSubmission(f.run,{files:[]},['A'],pack('WP-CODE','B 實作')),/條文 A 尚未固定候選、收齊本版測試及審碼並確認交付/,
      'an implementation package goes through the section tests and review');
    assert.deepEqual(f.lane.assertSubmission(f.run,{files:[]},['A'],pack('WP-DOC','文件')),{},'a document package is no code candidate');
  });
}
