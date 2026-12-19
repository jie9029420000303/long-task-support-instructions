// tests/v4-integration.cjs in native mode, a root opened by prepare and driven by real agents. The supervisor starts
// run-watch.cjs alone and the executor calls the scripts itself, all without the harness's variables. Until 2026-12-18
// the harness named <root>/archive for its own calls, so suite-1 and suite-2 each kept two measurement archives and the
// harness's telemetry check read only one of them. It also named <root>/home as the machine folder, so its deploys locked
// the target there while the executor's own calls locked it in the temp area, two locks for one target of one run. A run
// keeps one archive and one lock: the harness's calls and a process without the variables all go where a temp run goes,
// the isolated home's stores stay untouched, and the push switch there is only read and no push leaves.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const harness=path.join(__dirname,'v4-integration.cjs');
const INSTALLS=[['codex','codex/.agents'],['claude-code','claude-code/.claude']];
const scriptsOf=folder=>path.resolve(__dirname,'..',folder,'skills/long-task-supervisor/scripts');
const sqliteFiles=dir=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?sqliteFiles(path.join(dir,entry.name)):
  entry.name==='telemetry-v4.sqlite'?[path.join(dir,entry.name)]:[]);
const folders=(dir,name)=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?
  [...(entry.name===name?[path.join(dir,entry.name)]:[]),...folders(path.join(dir,entry.name),name)]:[]);
const GIT=['-c','user.name=fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false'];
// A native root opened by prepare and started by the executor. Every process gets what a native run has: no
// LONG_TASK_HOME, LONG_TASK_TELEMETRY_DIR, LONG_TASK_TEMP_ROOT or NODE_TEST_CONTEXT, only its chat's identity.
function nativeRun(platform,folder,tmp){
  const home=path.join(tmp,'home'),temp=path.join(tmp,'temp'),root=path.join(temp,'root');
  fs.mkdirSync(home,{recursive:true});fs.mkdirSync(temp);
  const bare={PATH:process.env.PATH,HOME:home,TMPDIR:temp,LANG:'en_US.UTF-8'};
  const [supervisorId,executorId]=[crypto.randomUUID(),crypto.randomUUID()],marker='LONG_TASK_BIND:'+crypto.randomUUID();
  const as=id=>()=>platform==='codex'?{CODEX_THREAD_ID:id,CODEX_TURN_ID:crypto.randomUUID()}:{CLAUDE_SESSION_ID:id};
  const node=(argv,extra={})=>{
    const r=spawnSync(process.execPath,argv,{env:{...bare,...extra},encoding:'utf8',timeout:60000});
    assert.equal(r.status,0,argv.slice(0,2).join(' ')+'\n'+r.stderr);
    return r.stdout.trim();
  };
  if(platform==='claude-code'){
    // The bound chats' transcripts, which a native Claude Code run already has.
    const dir=path.join(home,'.claude','projects','native');fs.mkdirSync(dir,{recursive:true});
    for(const id of [supervisorId,executorId])fs.writeFileSync(path.join(dir,id+'.jsonl'),JSON.stringify({type:'user',entrypoint:'claude-desktop',
      message:{content:'native '+marker},cwd:temp,timestamp:new Date().toISOString()})+'\n');
  }else{
    // A native Codex run lists the same chats in its state database (group 24).
    require('./fixtures/bound-transcripts.cjs')('codex',bare,[supervisorId,executorId]);
  }
  const r={home,temp,root,run:path.join(root,'run'),scripts:scriptsOf(folder),node,supervisor:as(supervisorId),executor:as(executorId)};
  node([harness,'prepare',platform,root,supervisorId,executorId,'local_'+crypto.randomUUID(),'local_'+crypto.randomUUID(),marker],r.supervisor());
  node([harness,'start',root],r.executor());
  return r;
}
// The harness's deploy steps: it answers batch B, the supervisor registers the target (authorize) and the executor
// deploys (finish). In a native run the agents' work comes first, the fix and the batch chain, which a unit test cannot
// run. So the test commits the fixed arithmetic and the supervisor freezes B on it with the shipped CLI.
function deploy(r){
  const repo=path.join(r.root,'repo'),git=(...args)=>{
    const out=spawnSync('git',[...GIT,'-C',repo,...args],{env:{PATH:process.env.PATH,HOME:r.home,GIT_CONFIG_NOSYSTEM:'1'},encoding:'utf8'});
    assert.equal(out.status,0,out.stderr);
    return out.stdout.trim();
  };
  fs.writeFileSync(path.join(repo,'app.cjs'),"module.exports=([key,a,b])=>![a,b].every(Number.isFinite)?'invalid':key==='sum'?a+b:a-b;\n"+
    "if(require.main===module)console.log(JSON.stringify(module.exports(JSON.parse(process.argv[2]))));\n");
  git('commit','-q','-am','fix');
  const cases=JSON.parse(fs.readFileSync(path.join(r.root,'spec.json'),'utf8')).map(([id,feature,,expected])=>
    ({id,feature,criteria:[feature],dependsOn:[],expected:String(expected),evidence:path.join(r.root,'B-'+id+'.json')}));
  const input=path.join(r.temp,'freeze-B.json');
  fs.writeFileSync(input,JSON.stringify({batchId:'B',commit:git('rev-parse','HEAD'),segment:'math',target:'local',environment:'sandbox',cases}));
  r.node([path.join(r.scripts,'test-batch.cjs'),'freeze',r.run,input],r.supervisor());
  r.node([harness,'answers',r.root,'B'],r.executor());
  r.node([harness,'authorize',r.root],r.supervisor());
  return JSON.parse(r.node([harness,'finish',r.root,'normal'],r.executor()));
}
function sandbox(work){
  const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v4-archive-')));
  try{work(tmp);}finally{fs.rmSync(tmp,{recursive:true,force:true});}
}
for(const [platform,folder] of INSTALLS){
  test(platform+': a native run keeps one measurement archive for the harness and the processes without its variables',()=>sandbox(tmp=>{
    const {home,root,run,scripts,node,executor}=nativeRun(platform,folder,tmp);
    // The main line's own call to $S/dispatch.cjs, without the harness's variables.
    node([path.join(scripts,'dispatch.cjs'),'from-wp',run,path.join(root,'state'),'--base',path.join(root,'base.json')],executor());
    const archive=node(['-e','process.stdout.write(require(process.argv[1]).archive({},process.argv[2]))',path.join(scripts,'telemetry.cjs'),run]);
    assert.equal(node([harness,'archive',root]),archive,'the harness checks the archive a process without its variables writes');
    assert.deepEqual(sqliteFiles(tmp),[path.join(archive,'telemetry-v4.sqlite')],'one archive for the run and none beside it');
    const {counts}=JSON.parse(node([path.join(scripts,'telemetry.cjs'),'verify','--run',run])).summary;
    // The opening and contract come from the harness's init, one dispatch from its start and one from the executor's own call.
    assert.equal(counts.opened,1);assert.equal(counts.contract,1);assert.equal(counts.dispatch,2);
    for(const store of [path.join(home,'.config','long-task-supervisor'),path.join(home,'.local','state','long-task-supervisor')])
      assert.equal(fs.existsSync(store),false,store+' is written by no process of a test run');
  }));
  // One deploy's unknown outcome holds its target until it is read back, so every process of a run must take the same lock.
  test(platform+': the harness deploys a native run under the same target lock as the executor\'s own calls, in the temp area',()=>sandbox(tmp=>{
    const r=nativeRun(platform,folder,tmp);
    assert.equal(deploy(r).deployments,1);
    // The executor reads back the harness's attempt on its own, without the harness's variables.
    const {attemptId}=fs.readFileSync(path.join(r.run,'deployment-events.jsonl'),'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line))
      .find(e=>e.kind==='deploy_reserved');
    const input=path.join(r.temp,'reconcile.json');fs.writeFileSync(input,JSON.stringify({attemptId}));
    assert.equal(JSON.parse(r.node([path.join(r.scripts,'segment-tests.cjs'),'deploy-reconcile',r.run,input],r.executor())).duplicate,true);
    assert.deepEqual(folders(tmp,'deployment-targets'),[path.join(r.temp,'long-task-supervisor-'+(process.getuid?.()??'local'),'deployment-targets')],
      'one lock folder for the run, in the temp area');
    for(const dir of [path.join(r.root,'home'),r.home])for(const name of ['.config','deployment-targets'])
      assert.equal(fs.existsSync(path.join(dir,name)),false,path.join(dir,name)+' is written by no process of a test run');
  }));
  // Jay's push switch lives in the real home (notify.json). A native run's processes, the harness's calls among them, read
  // that switch. A test run never writes beside it and never pushes: sendOnce keeps the run's pushes in the run as not
  // sent. The file here holds only the switch and no bot settings, so nothing could leave even if a push were tried.
  test(platform+': a native run reads the push switch in the home, never writes it, and sends no push',()=>sandbox(tmp=>{
    const store=path.join(tmp,'home','.config','long-task-supervisor'),file=path.join(store,'notify.json');
    fs.mkdirSync(store,{recursive:true});fs.writeFileSync(file,'{"questionPush":true}\n');
    const before=fs.statSync(file),r=nativeRun(platform,folder,tmp),notify=path.join(r.scripts,'notify.cjs');
    deploy(r);
    assert.equal(r.node(['-e','const n=require(process.argv[1]);process.stdout.write(JSON.stringify([n.configFile(),n.questionPush()]))',notify]),
      JSON.stringify([file,true]),'a process of the run reads this switch');
    const pushed=JSON.parse(r.node(['-e','require(process.argv[1]).sendOnce(process.argv[2],"probe","test").then(x=>process.stdout.write(JSON.stringify(x)))',
      notify,r.run],r.executor()));
    assert.deepEqual([pushed.ok,pushed.attempts,pushed.error],[false,0,'test run under the temp directory']);
    assert.equal(fs.existsSync(path.join(r.run,'notifications','probe.json')),true,'the claim stays in the run');
    const after=fs.statSync(file);
    assert.deepEqual([fs.readdirSync(store),fs.readFileSync(file,'utf8'),after.mtimeMs,after.ino],[['notify.json'],'{"questionPush":true}\n',before.mtimeMs,before.ino],
      'the switch is unchanged and nothing is written beside it');
  }));
}
