#!/usr/bin/env node
'use strict';
// Offline CLI integration, or staged operation by real agents. Offline transcripts are fixtures,
// never passed off as native activity. All product state changes go through the shipped CLIs.
const fs=require('node:fs'), path=require('node:path'), os=require('node:os'), crypto=require('node:crypto');
const assert=require('node:assert/strict'),{spawnSync,spawn}=require('node:child_process');
const now=()=>new Date().toISOString();
const write=(file,data)=>{fs.writeFileSync(file,typeof data==='string'?data:JSON.stringify(data,null,2)+'\n',{flag:'wx'});return file;};
const read=file=>JSON.parse(fs.readFileSync(file));
const digest=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const log=(file,data)=>fs.appendFileSync(file,JSON.stringify(data)+'\n');
const uuid=()=>crypto.randomUUID();
const [op,...args]=process.argv.slice(2);
const offline=op==='offline';
const fresh=offline||op==='prepare';
const root=fresh?args[1]:args[0];
const f=(...names)=>path.join(root,...names);
if(!root||!path.isAbsolute(root))throw Error('Use a fresh absolute root in the test temp directory.');
if(fresh){
  const tmp=fs.realpathSync(os.tmpdir()),parent=fs.realpathSync(path.dirname(root));
  assert.ok(parent===tmp||parent.startsWith(tmp+path.sep),'test root must be in temp');
  fs.mkdirSync(root);
  const [platform,,supervisorId,executorId,supervisorDesktopId,executorDesktopId,executorMarker]=args;
  assert.ok(['codex','claude-code'].includes(platform));
  if(!offline)assert.ok(supervisorId&&executorId,'prepare PLATFORM ROOT SUPERVISOR EXECUTOR [SUP_DESKTOP EXEC_DESKTOP MARKER]');
  const sourceScripts=process.env.V4_SCRIPTS||path.resolve(__dirname,'..',platform==='codex'?'codex/.agents':'claude-code/.claude','skills/long-task-supervisor/scripts');
  const scripts=offline?f('installed','long-task-supervisor','scripts'):sourceScripts;
  if(offline)fs.cpSync(path.dirname(sourceScripts),path.dirname(scripts),{recursive:true,errorOnExist:true,force:false});
  const hashes=Object.fromEntries(fs.readdirSync(scripts).sort().filter(name=>name.endsWith('.cjs')).map(name=>[name,digest(path.join(scripts,name))]));
  write(f('script-hashes.json'),hashes);
  write(f('test.json'),{platform,offline,supervisorId:supervisorId||uuid(),executorId:executorId||uuid(),
    supervisorDesktopId:supervisorDesktopId||'local_'+uuid(),executorDesktopId:executorDesktopId||'local_'+uuid(),
    executorMarker:executorMarker||'LONG_TASK_BIND:'+uuid(),scripts});
}
const cfg=read(f('test.json'));
const {platform,scripts,executorId,supervisorId}=cfg;
// Offline runs keep their measurements beside the fixture (<root>/archive) and their machine folder in <root>/home. In a
// native run the supervisor starts run-watch.cjs alone and the executor calls the scripts itself, all without the
// harness's variables. The run sits under the temp directory, so their measurements go where telemetry.cjs archive puts
// a temp run, and their deploy target lock (deployment.cjs mutex) goes to the temp area beside it (machine.cjs
// temporary). The harness's own calls set neither variable and follow the same rule, so the run keeps one archive and
// one lock (2026-12-18: suite-1 and suite-2 each had two archives and the harness read one, and with LONG_TASK_HOME the
// harness's deploys locked <root>/home while the executor's own calls locked the temp area).
const run=f('run'),state=f('state'),repo=f('repo'),env={...process.env,...(cfg.offline?{LONG_TASK_HOME:f('home'),LONG_TASK_TELEMETRY_DIR:f('archive')}:{})};
const codex=platform==='codex';
for(const key of Object.keys(env))if(key.startsWith('GIT_'))delete env[key];
if(cfg.offline){
  Object.assign(env,{HOME:f('home'),CODEX_HOME:f('home','.codex'),CLAUDE_CONFIG_DIR:f('home','.claude'),CODEX_TURN_ID:uuid()});
  delete env.CODEX_THREAD_ID;delete env.CODEX_SESSION_ID;delete env.CLAUDE_SESSION_ID;
}
const runCmd=(file,argv,opts={})=>{
  const started=now();
  const r=spawnSync(file,argv,{cwd:root,encoding:'utf8',env,timeout:30000,...opts});
  log(f('commands.jsonl'),{started,finished:now(),file,argv,code:r.status,err:r.error?.message,stdout:r.stdout,stderr:r.stderr});
  if(opts.expectFailure){assert.ok(r.status!==null&&r.status!==0,'unexpected success: '+argv.join(' '));assert.match(r.stderr+r.stdout,opts.expectFailure);return r.stdout.trim();}
  if(r.error||r.status!==0)throw Error([file,...argv,r.error||'',r.stderr,r.stdout].join(' '));
  return r.stdout.trim();
};
// The archive the harness's calls write, as the shipped telemetry.cjs computes it in the same environment. A process
// without the harness's variables gets the same one for a temp run (tests/test_v4_integration_archive.cjs).
const archiveOf=()=>runCmd(process.execPath,['-e','process.stdout.write(require(process.argv[1]).archive({},process.argv[2]))',
  path.join(scripts,'telemetry.cjs'),path.join(fs.realpathSync(root),'run')]);
function cli(name,argv,supervisor=false,expectFailure){
  const id=supervisor?supervisorId:executorId;
  const e={...env};
  if(cfg.offline)Object.assign(e,codex?{CODEX_THREAD_ID:id,CODEX_SESSION_ID:id}:{CLAUDE_SESSION_ID:id});
  if(name==='supervise'&&argv[0]==='init'){
    // The node:test opening exception is only for sandbox runs without the live intake interview.
    // Both variables also choose the archive, so a native run names the one its other processes use.
    if(!cfg.offline)e.LONG_TASK_TELEMETRY_DIR=archiveOf();
    e.NODE_TEST_CONTEXT='child-v8';e.LONG_TASK_TEMP_ROOT=root;
  }
  const out=runCmd(process.execPath,[path.join(scripts,name+'.cjs'),...argv],{env:e,expectFailure});
  if(out&&(!expectFailure||out.startsWith('{')))return JSON.parse(out);
}
const dispatch=(command,...argv)=>cli('dispatch',[command,run,state,...argv]);
const git=(...args)=>runCmd('git',['-C',repo,...args]);
const head=()=>git('rev-parse','HEAD');
const items=[
  ['positive','sum', [10,4],14],['negative','difference',[1,4],-3],
  ['zero','sum',[0,0],0],['invalid','sum',[1,null],'invalid']
];
const criteria=['sum','difference'];
const second=()=>fs.existsSync(f('plan.json'))?read(f('plan.json')).cases.map(c=>[c.id,c.target,c.input,c.steps[0].expected]):[];
const cases=(batchId)=>[...items,...(batchId==='B'?second():[])].map(([id,feature,input,expected])=>({id,feature,criteria:[feature],dependsOn:[],expected:String(expected),evidence:f(batchId+'-'+id+'.json')}));
const segment='math',environment='sandbox',target='local';
const wpIds=['SUM','DIFF','FIX'];
const checkIds=['TEST','REVIEW'];
const workdir=id=>checkIds.includes(id)?f(id.toLowerCase()):repo;
const inFlight=id=>read(f('run','dispatch.json')).packages.inFlight.find(row=>row.id===id);
const extra=id=>checkIds.includes(id)?{commit:head(),deliveryRole:id.toLowerCase()}:{};
const idsFor=id=>(id==='FIX'||checkIds.includes(id))?criteria:[id==='SUM'?'sum':'difference'];
const purpose=id=>checkIds.includes(id)?id.toLowerCase():id==='FIX'?'fix':'work';
const output=id=>f(id+'-report.json');
const source=f('spec.json');
const auth='Only exercise the disposable offline arithmetic CLI and this sandbox target.';
function version(code){
  // fast-import builds the tiny fixture history without touching the checkout running this test.
  const base=fs.existsSync(f('repo','app.cjs'))?head():null;
  const bytes=Buffer.byteLength(code);
  const data=['commit refs/heads/fixture','committer Test <test@example.invalid> '+Math.floor(Date.now()/1000)+' +0000','data 7','fixture',
    ...(base?['from '+base]:[]),'M 100644 inline app.cjs','data '+bytes,code,'','done',''].join('\n');
  runCmd('git',['-C',repo,'fast-import','--quiet'],{input:data});
  git('read-tree','HEAD');git('checkout-index','--force','--all');
  return head();
}
function packageFile(id,base){
  const spec={dedicated:id==='TEST',protectSensitive:true,rules:auth,inputFormat:'JSON arithmetic inputs',exceptions:'invalid input returns invalid',forbidden:'No network, no other workspaces',stops:[{kind:'out_of_scope',when:'outside the disposable project'}]};
  const content=['[工作包] id='+id+'；依賴：無','[狀態] '+JSON.stringify({list:'ready',purpose:purpose(id),environment,...extra(id)}),
    '[區段] '+segment,'[區段動作] '+id,'[驗收條目] '+idsFor(id).join('、'),...(id==='FIX'?['[缺陷] D-positive、D-negative']:[]),
    '[工作區]','path: '+workdir(id),'worktree: '+(checkIds.includes(id)?id:'fixture'),'base: '+base,'[可修改範圍]',id==='FIX'?'app.cjs':'無',
    '[共用資源] 無','[驗證規格] '+JSON.stringify(spec)].join('\n');
  write(f('state','wp',id+'.md'),content+'\n');
}
function prepare(){
  fs.mkdirSync(repo);fs.mkdirSync(f('state','wp'),{recursive:true});
  git('init','-q','-b','fixture');
  const first=version("module.exports=([key,a,b])=>![a,b].every(Number.isFinite)?'invalid':key==='sum'?a-b:b-a;\nif(require.main===module)console.log(JSON.stringify(module.exports(JSON.parse(process.argv[2]))));\n");
  write(source,items);
  const contract={goal:'Correct arithmetic command results in the local sandbox.',authorization:auth,
    sources:[{path:source,sha256:digest(source)}],criteria:criteria.map(id=>({id,mainPath:true,requirement:'Correct '+id+' including zero and invalid input',source,verify:'Execute the CLI and compare JSON against spec.json.'}))};
  const actions=wpIds.map(id=>({id,kind:'develop',authorization:auth,criteria:idsFor(id),requires:[],commit:first,
    scope:{workspace:repo,inputs:contract.sources,outputs:[output(id)],editable:id==='FIX'?['app.cjs']:[],exclusiveResources:[],environment}}));
  const segments=[{id:segment,criteria,actions,smoke:{scenarios:cases('A').map(({id,criteria})=>({id,criteria,maxMinutes:1,endToEnd:true}))}}];
  if(cfg.offline&&!codex){
    const dir=f('home','.claude','projects','offline');
    fs.mkdirSync(dir,{recursive:true});
    for(const id of [supervisorId,executorId])log(path.join(dir,id+'.jsonl'),{type:'user',entrypoint:'claude-desktop',message:{content:'offline fixture '+cfg.executorMarker},cwd:repo,timestamp:now()});
  }
  // The bound chats' transcripts as a native Codex run lists them in its state database (group 24).
  if(cfg.offline&&codex)require('./fixtures/bound-transcripts.cjs')('codex',env,[supervisorId,executorId]);
  const input=write(f('start.json'),{supervisorId,executorId,supervisorDesktopId:cfg.supervisorDesktopId,executorDesktopId:cfg.executorDesktopId,
    executorPrompt:process.env.V4_EXECUTOR_PROMPT_FILE?fs.readFileSync(process.env.V4_EXECUTOR_PROMPT_FILE,'utf8'):'Offline integration test '+cfg.executorMarker,executorMarker:cfg.executorMarker,projectRoot:repo,allowedRoots:[repo,root],loginSites:[],production:[],deploy:null,contract,segments});
  cli('supervise',['init',run,input],true);
  assert.equal(read(f('run','binding.json')).workflowRevision,4);
  return {root,run,first,offline:cfg.offline};
}
function start(){
  const first=head();
  const base=write(f('base.json'),{capacity:{verified:2,evidence:[source]},acceptance:{revision:first,items:criteria.map(id=>({id,status:'PENDING',evidence:[source]}))}});
  for(const id of wpIds.slice(0,2))packageFile(id,first);
  dispatch('from-wp','--base',base);
  return {root,run,first,ids:wpIds.slice(0,2),offline:cfg.offline};
}
function launch(id){
  const status={purpose:purpose(id),environment,...extra(id)};
  const reserve=dispatch('reserve',id,JSON.stringify(status));
  const result=dispatch('launch',id,reserve.attemptId);
  const instructions={id,workspace:workdir(id),attemptId:reserve.attemptId,proofCommand:result.proofCommand,
    workCommand:[process.execPath,__filename,'work',root,id].map(s=>"'"+s.replaceAll("'","'\\''")+"'").join(' ')};
  write(f(id+'-launch.json'),instructions);
  return instructions;
}
function mark(id,handle){
  const {attemptId}=read(f(id+'-launch.json'));
  return dispatch('mark',id,JSON.stringify({list:'inFlight',handle,attemptId,purpose:purpose(id),environment,...extra(id)}));
}
function collect(id){
  const result=read(output(id));
  const input={attemptId:read(f(id+'-launch.json')).attemptId,status:{list:'returned',evidence:[output(id)],resultEvidence:[output(id)]},findings:[],acceptance:[],verdict:{kind:'adopt'},...(id==='FIX'||checkIds.includes(id)?{commit:result.commit}:{}),...(id==='TEST'?{testRun:result.testRun}:{})};
  return dispatch('collect',id,write(f(id+'-collect.json'),input));
}
// The executor integrates a returned package through the shipped entry: dispatch.cjs mark with the package's own [狀態]
// and integrated:true. mark replaces the whole status line, so every recorded field is carried over. Suite-4 never did
// this for SUM and DIFF, so the watcher could not count the closed lane as closed (V4 S4-3). Native runs only.
function integrate(id){
  const line=fs.readFileSync(path.join(state,'wp',id+'.md'),'utf8').split('\n').find(row=>row.startsWith('[狀態] '));
  const status=JSON.parse(line.slice('[狀態] '.length));
  assert.equal(status.list,'returned',id+' has not been returned');
  return dispatch('mark',id,JSON.stringify({...status,integrated:true}));
}
// save: keep the CLI's raw output as the case's attachment (V4 #036: each result carries a file the run produced).
function execute(app,row,save){
  const [id,feature,input,expected]=row;
  const stdout=runCmd(process.execPath,[app,JSON.stringify([feature,...input])]),observed=JSON.parse(stdout);
  if(save)write(save,stdout);
  return {id,feature,input,expected,observed,outcome:expected===observed?'PASS':'FAIL'};
}
// Compare both operators over every ordered pair of signed 12-bit inputs.
// Rendezvous outside the measured region. Expiration fails the test and never
// fabricates a second worker, a start timestamp, or an overlap.
async function pairedWork(id){
  const peer=id==='SUM'?'DIFF':'SUM';
  const readyAt=now();
  write(f(id+'-ready.json'),{readyAt,pid:process.pid});
  const arrived=()=>fs.existsSync(f(peer+'-ready.json'));
  if(!arrived())await new Promise((resolve,reject)=>{
    const done=()=>{clearTimeout(timer);watcher.close();};
    const check=()=>{if(arrived()){done();resolve();}};
    const watcher=fs.watch(root,check);
    const timer=setTimeout(()=>{done();reject(Error('Partner has not arrived: '+peer));},Number(process.env.V4_PAIR_TIMEOUT_MS||120000));
    check();
  });
  const startedAt=now(),fn=require(f('repo','app.cjs')),feature=idsFor(id)[0],commit=head();
  assert.equal(typeof fn,'function');
  const hasher=crypto.createHash('sha256'),limit=2**11,line=Buffer.alloc(limit*4);
  let failures=0,calls=0;
  for(let a=-limit;a<limit;a++){
    for(let b=-limit;b<limit;b++){
      const result=fn([feature,a,b]);
      if(feature==='sum'?result-a!==b:a-result!==b)failures++;
      line.writeInt16LE(result,(b+limit)*2);
      calls++;
    }
    hasher.update(line);
  }
  const inventory=items.filter(row=>idsFor(id).includes(row[1])).map(row=>execute(f('repo','app.cjs'),row));
  const finishedAt=now();
  assert.equal(commit,head());assert.equal(calls,(limit*2)**2);
  return write(output(id),{readyAt,startedAt,finishedAt,commit,inventory,calls,failures,sha256:hasher.digest('hex')});
}
async function work(id){
  if(checkIds.includes(id))return verify(id);
  assert.ok(wpIds.includes(id));
  const startedAt=now();
  if(id==='FIX'){
    const failures=['positive','negative'].map(name=>read(f('A-'+name+'.json')));
    assert.ok(failures.every(row=>row.outcome==='FAIL'&&row.commit===head()));
    const fixed=fs.readFileSync(f('repo','app.cjs'),'utf8').replace('a-b:b-a','a+b:a-b');
    const commit=version(fixed);
    const regression=items.map(row=>execute(f('repo','app.cjs'),row));
    assert.ok(regression.every(row=>row.outcome==='PASS'));
    return write(output(id),{startedAt,finishedAt:now(),commit,failures,regression});
  }
  return pairedWork(id);
}
// The recorded calls below are local child processes. The serialization is a fixture for each
// parser and is never installed in a real session store or counted as native usage.
function offlineProof(id){
  assert.ok(cfg.offline);
  const {attemptId,proofCommand}=launch(id);
  const agent=uuid(),turn=uuid(),call=uuid(),date=new Date();
  const dir=codex?f('home','.codex','sessions',String(date.getFullYear()),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')):
    f('home','.claude','projects','offline',executorId,'subagents');
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,(codex?'rollout-'+now().replaceAll(':','-')+'-':'agent-')+agent+'.jsonl');
  const emit=(type,payload)=>log(file,{timestamp:now(),type,fixture:true,...(codex?{payload}:{uuid:uuid(),message:payload})});
  if(codex){
    emit('session_meta',{id:agent,thread_source:'subagent',session_id:executorId,agent_path:'/root/'+id});
    emit('event_msg',{type:'task_started',turn_id:turn});
    emit('turn_context',{cwd:repo,model:'fixture'});
    emit('response_item',{type:'function_call',name:'exec_command',call_id:call,arguments:JSON.stringify({cmd:proofCommand})});
  }else{
    emit('user',{content:'offline exercise '+id});
    emit('assistant',{model:'fixture',content:[{type:'tool_use',name:'Bash',id:call,input:{command:proofCommand}}]});
  }
  const receipt=runCmd(process.execPath,[path.join(scripts,'action-proof.cjs'),run,attemptId],{cwd:workdir(id)});
  if(codex)emit('response_item',{type:'function_call_output',call_id:call,output:receipt});
  else emit('user',{content:[{type:'tool_result',tool_use_id:call,content:receipt}]});
  mark(id,'agent:'+agent);
  return ()=>codex?emit('event_msg',{type:'task_complete',turn_id:turn}):emit('assistant',{model:'fixture',stop_reason:'end_turn',content:[]});
}
async function offlineWork(ids){
  const workers=ids.map(id=>({id,end:offlineProof(id)}));
  await Promise.all(workers.map(({id,end})=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[__filename,'work',root,id],{cwd:repo,env,stdio:['ignore','ignore','inherit'],timeout:30000});
    child.on('error',reject);
    child.on('close',code=>{if(code!==0)return reject(Error('worker '+id+' failed '+code));end();resolve();});
  })));
  for(const id of ids)collect(id);
  if(ids.length>1)overlap(ids);
}
function overlap(ids=['SUM','DIFF']){
    const records=ids.map(id=>read(output(id)));
    const overlapMs=Math.min(...records.map(r=>Date.parse(r.finishedAt)))-Math.max(...records.map(r=>Date.parse(r.startedAt)));
    assert.ok(overlapMs>0,'local process execution must overlap');
    return write(f('overlap.json'),{ids,overlapMs,records});
}
const jsonCmd=(name,command,data,supervisor=false,deny)=>cli(name,[command,run,write(f(command+'-'+uuid()+'.json'),data)],supervisor,deny);
const batch=(op,data,deny)=>jsonCmd('test-batch',op,data,op==='freeze'||op==='exception',deny);
function freeze(batchId){
  const input={batchId,commit:head(),segment,target,environment,cases:cases(batchId)};
  if(batchId==='B')Object.assign(input,{previousBatchId:'A',impact:items.map(row=>row[0]),reason:'Both arithmetic operators share app.cjs',receipt:output('FIX')});
  if(batchId==='A')batch('freeze',{...input,cases:input.cases.slice(1)},/漏題|缺題/);
  return batch('freeze',input);
}
function answers(batchId){
  const commit=head(),spec=cases(batchId);
  let result;
  for(const [i,row] of items.entries()){
    const {id,evidence}=spec[i],startedAt=now();
    const actual=execute(f('repo','app.cjs'),row);
    const outcome=actual.outcome;
    write(evidence,{commit,batchId,...actual,startedAt,finishedAt:now()});
    const input={batchId,id,commit,environment,evidence,outcome};
    if(outcome==='FAIL'){
      const impact=items.filter(r=>r[1]===row[1]).map(r=>r[0]);
      input.defect='D-'+id;
      input.failureReview={cause:id==='positive'?'Sum subtracts second operand':'Difference reverses operands',
        reproduce:'node app.cjs '+JSON.stringify([row[1],...row[2]]),impact,checkedBy:executorId};
    }
    result=batch('result',input);
    if(i===0)assert.equal(batch('result',input).duplicate,true);
    assert.equal(result.pending.length,spec.length-i-1);
  }
  if(batchId==='B'&&second().length){
    for(const v of read(output('TEST')).testRun.results){
      result=batch('result',{batchId,id:v.id,commit,environment,evidence:v.evidence,outcome:v.defect?'FAIL':'PASS',defect:v.defect});
    }
  }
  assert.equal(result.collected,true);
  assert.equal(result.chainComplete,batchId==='B');
  assert.deepEqual(result.defects,batchId==='A'?['D-positive','D-negative']:[]);
  if(batchId==='A'){
    packageFile('FIX',commit);
    dispatch('from-wp');
  }
  return result;
}
function timing(){
  return jsonCmd('supervise','verification-plan',{criteria:read(f('run','contract.json')).criteria.map(c=>({id:c.id,checkAt:'criterion',sourceQuote:c.verify}))},true);
}
function deploySetup(){
  timing();
  const adapter=f('adapter.cjs'),lane='main';
  fs.copyFileSync(path.join(__dirname,'fixtures','v4-local-target.cjs'),adapter,fs.constants.COPYFILE_EXCL);
  fs.chmodSync(adapter,0o700);
  const authorization=write(f('authorization.json'),{target,environment,lane,timeoutMs:30000,commits:[head()],evidence:auth});
  const spec={commands:[adapter+' deploy'],repo,minutes:1,targets:[{target,environment,lane,authorization,adapter,
    dependencies:'node:stdlib',parameters:'release',buildEnvironment:process.version}]};
  return jsonCmd('supervise','deploy',spec,true);
}
function deploy(mode){
  assert.ok(['normal','retry','disconnect'].includes(mode));
  const cmd=(op,data,deny)=>jsonCmd('segment-tests',op,data,false,deny);
  const commit=head(),input={batchId:'B',segment,commit,target};
  const build=cmd('build',input);
  assert.equal(build.kind,'build');
  const repeat=cmd('build',input);
  assert.equal(repeat.kind,'build_reused');assert.equal(build.buildId,repeat.buildId);
  const preflight=()=>cmd('deploy-check',{...input,buildId:build.buildId});
  const first=preflight();
  const deployed=f('target.cjs');
  if(mode==='retry')write(deployed,'// Existing file blocks first copy\n');
  if(mode==='disconnect')write(f('offline.flag'),'simulate readback connection loss');
  let receipt=cmd('deploy',{checkId:first.checkId},mode==='retry'?/deploy_failure/:mode==='disconnect'?/deploy_unknown/:undefined);
  if(mode==='retry'){
    assert.equal(receipt.kind,'deploy_failure');
    cmd('deploy',{checkId:first.checkId},/一次預檢/);
    fs.renameSync(deployed,f('prior.cjs'));
    const second=preflight();
    assert.notEqual(first.checkId,second.checkId);
    const retry=cmd('deploy',{checkId:second.checkId});
    assert.notEqual(retry.attemptId,receipt.attemptId);
    receipt=retry;
  }
  if(mode==='disconnect'){
    assert.equal(receipt.kind,'deploy_unknown');
    cmd('deploy-check',{...input,buildId:build.buildId},/尚未讀回|部署中斷/);
    fs.renameSync(f('offline.flag'),f('reconnected.flag'));
    receipt=cmd('deploy-reconcile',{attemptId:receipt.attemptId});
  }
  assert.equal(receipt.kind,'deploy_success');
  assert.equal(digest(deployed),build.artifactSha256);
  assert.equal(receipt.commit,commit);
  cmd('deploy-check',{...input,buildId:build.buildId},/不重複推版/);
  const calls=fs.readFileSync(f('target.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  const count=op=>calls.filter(r=>r.op===op).length;
  assert.equal(count('build'),1);
  assert.equal(count('deploy'),mode==='retry'?2:1);
  assert.equal(count('readback'),mode==='normal'?1:2);
  const startedAt=now(),results=items.map(row=>execute(deployed,row)),finishedAt=now();
  assert.ok(results.every(r=>r.outcome==='PASS'));
  const deployedEvidence=write(f('deployed.json'),{mode,commit,receipt,startedAt,finishedAt,results,calls});
  const smoke=cmd('record',{segment,batchId:'B',commit,startedAt,finishedAt,scenarios:results.map(r=>({id:r.id,outcome:r.outcome,evidence:[f('B-'+r.id+'.json'),deployedEvidence]}))});
  assert.ok(smoke.chainComplete);
  return {mode,buildId:build.buildId,commit,deployments:count('deploy'),readbacks:count('readback'),deployedEvidence};
}
const lane=(command,input)=>jsonCmd('lane-delivery',command,input);
function scope(){
  const commit=head(),segments=read(f('start.json')).segments;
  for(const id of ['TEST','REVIEW']){
    const workspace=workdir(id);
    runCmd('git',['clone','--quiet','--no-local',repo,workspace]);
    assert.equal(runCmd('git',['-C',workspace,'rev-parse','HEAD']),commit);
    segments[0].actions.push({id,kind:'develop',authorization:auth,criteria,requires:[],commit,scope:{workspace,
      inputs:[{path:source,sha256:digest(source)}],outputs:[output(id)],editable:[],exclusiveResources:[],environment}});
  }
  return jsonCmd('supervise','segments',segments,true);
}
function checks(){
  const commit=head(),delivery=lane('open',{segment,criteria,commit,branch:'fixture',repo});
  write(f('delivery.json'),delivery);
  for(const id of ['TEST','REVIEW'])packageFile(id,commit);
  return dispatch('from-wp');
}
function plan(){
  const author=inFlight('TEST').handle;
  if(cfg.offline)write(f('blind.json'),[
    {id:'add',kind:'normal',feature:'sum',input:[2,4],expected:6},
    {id:'bound',kind:'boundary',feature:'difference',input:[-2048,2047],expected:-4095},
    {id:'null',kind:'error',feature:'sum',input:[null,4],expected:'invalid'},
    {id:'swap',kind:'mutation',feature:'difference',input:[4,1],expected:3}
  ]);
  const plan={author,blind:true,commit:head(),cases:read(f('blind.json')).map(({id,feature,kind,input,expected})=>({
    id,kind,acceptanceIds:[feature],input,target:feature,forbidden:'persist inputs',dependsOn:[],
    steps:[{operation:'call arithmetic CLI',expected:String(expected),compare:'exact',next:'inspect JSON'}]}))};
  const sealed=cli('verify-run',[run,'TEST',write(f('plan.json'),plan)]);
  write(f('sealed.json'),sealed);
  return sealed;
}
function verify(id){
  const cwd=workdir(id),commit=runCmd('git',['-C',cwd,'rev-parse','HEAD']),startedAt=now();
  const report={agent:inFlight(id).handle,packageId:id,criteria,blocked:[],commit,startedAt};
  if(id==='TEST'){
    const {id:planId}=read(f('sealed.json'));
    assert.equal(read(f('run','test-batches.json')).batches.at(-1).batchId,'B');
    const results=read(f('plan.json')).cases.map(c=>{
      const stdout=f('B-'+c.id+'.stdout');
      const row=execute(path.join(cwd,'app.cjs'),[c.id,c.target,c.input,c.steps[0].expected],stdout);
      const observation={id:c.id,target:c.target,inputSource:'real',steps:[{operation:c.steps[0].operation,
        observed:String(row.observed),next:c.steps[0].next}],effects:[],calls:1,sources:[stdout]};
      if(String(row.observed)!==c.steps[0].expected)observation.defect='D-'+c.id;
      const evidence=write(f('B-'+c.id+'.json'),{...observation,planId,commit});
      return {...observation,evidence};
    });
    const after=runCmd('git',['-C',cwd,'rev-parse','HEAD']);
    assert.equal(commit,after);
    report.testRun={planId,before:commit,after,startedAt,ran:results.length,results};
    report.evidence=results.map(r=>r.evidence);
  }else{
    const diff=runCmd('git',['-C',cwd,'diff','HEAD^','HEAD']);
    runCmd(process.execPath,['--check',path.join(cwd,'app.cjs')]);
    assert.match(diff,/a\+b:a-b/);
    assert.equal(runCmd('git',['-C',cwd,'diff','--name-only','HEAD^','HEAD']),'app.cjs');
    if(cfg.offline)write(f('review.txt'),'Offline diff checks only. Syntax is valid, app.cjs alone changed, both operators have the required order.\n'+diff);
    assert.ok(fs.readFileSync(f('review.txt'),'utf8').trim());
    report.evidence=[f('review.txt')];
  }
  return write(output(id),{...report,finishedAt:now()});
}
function handoff(){
  const {id}=read(f('delivery.json'));
  for(const kind of ['test','review'])lane('report',{id,kind,file:output(kind.toUpperCase())});
  lane('ready',{id,decision:'deliver'});
  const receipt=lane('take',{id});
  assert.ok(receipt.takenAt);
  return {id,takenAt:receipt.takenAt};
}
function submit(){
  const revision=head(),fromRevision=read(f('base.json')).acceptance.revision;
  const {startedAt,finishedAt}=read(f('deployed.json'));
  const paths=[output('FIX'),output('TEST'),output('REVIEW'),f('deployed.json'),f('review.txt'),...cases('B').map(c=>c.evidence)];
  const change={id:'arithmetic-fix',fromRevision,toRevision:revision,repo,fromCommit:fromRevision,toCommit:revision,
    affectedCaseIds:items.map(row=>row[0]),requiredRegressionCaseIds:criteria,affectedCriterionIds:criteria,
    impactEvidence:[output('FIX')],policyEvidence:[source]};
  const acceptance={revision,change,items:criteria.map(id=>({id,status:'PASS',evidence:paths,lastAttempt:{
    id:'deployed-'+id,caseId:id,revision,reason:'Deployed CLI output agrees with the locked arithmetic examples',
    outcome:'PASS',startedAt,finishedAt,evidence:[f('deployed.json')]}}))};
  dispatch('from-wp','--base',write(f('revision-'+uuid()+'.json'),{acceptance}));
  const packageIds=['FIX','TEST','REVIEW'];
  const review={packageCriteria:Object.fromEntries(packageIds.map(id=>[id,criteria])),
    intent:Object.fromEntries(criteria.map(id=>[id,'pass'])),evidence:Object.fromEntries(criteria.map(id=>[id,paths]))};
  const event=runCmd(process.execPath,[path.join(scripts,'candidate.cjs'),run,state,packageIds.join(','),f('candidate.json'),'--source',repo,
    revision,'--review',write(f('review-'+uuid()+'.json'),review),...paths],{env:cfg.offline?{...env,...(codex?{CODEX_THREAD_ID:executorId,CODEX_SESSION_ID:executorId}:{CLAUDE_SESSION_ID:executorId})}:env});
  assert.match(event,/^LONG_TASK_EVENT /);
  write(f('event.txt'),event);
  return event;
}
function telemetry(){
  const collect=cli('telemetry',['collect','--run',run]);
  const verified=cli('telemetry',['verify','--run',run]);
  const report=cli('telemetry',['report','--run',run,'--rolling-days','7']);
  const {counts}=verified.summary;
  assert.equal(collect.conflicts,0);assert.equal(verified.ok,true);assert.equal(report.rollingDays,7);
  assert.equal(counts.build,1);assert.equal(counts.deploy_success,1);
  assert.equal(counts.collected,5);
  const archive=archiveOf(),evidence=write(f('telemetry-'+uuid()+'.json'),{archive,collect,verified,report});
  return {archive,evidence,counts,issues:collect.issues};
}
function adopted(){
  const revision=JSON.parse(fs.readFileSync(f('event.txt'),'utf8').slice('LONG_TASK_EVENT '.length)).revision;
  const records=fs.readFileSync(f('run','acceptance-history.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
    .filter(row=>row.kind==='adjudicated'&&row.revision===revision);
  assert.deepEqual(records.filter(row=>row.status==='PASS').map(row=>row.criterionId).sort(),[...criteria].sort());
  return records;
}
// Drive the shipped watcher, supervisor context and decision writers. This exercises
// offline adapters only. No live app, human, account, or external sender is involved.
async function offlineReview(){
  assert.equal(cfg.offline,true);
  const submission=fs.readFileSync(f('event.txt'),'utf8');
  const binding=read(f('run','binding.json'));
  const watchEnv={HOME:env.HOME,PATH:env.PATH,TMPDIR:env.TMPDIR,CODEX_HOME:env.CODEX_HOME,
    CLAUDE_CONFIG_DIR:env.CLAUDE_CONFIG_DIR,LONG_TASK_HOME:env.LONG_TASK_HOME,LONG_TASK_REGISTER:'0',
    LONG_TASK_TELEMETRY_DIR:env.LONG_TASK_TELEMETRY_DIR};
  if(codex)Object.assign(watchEnv,{CODEX_THREAD_ID:supervisorId,CODEX_SESSION_ID:supervisorId,
    CODEX_APP_TOOLS_SERVER_PATH:path.join(__dirname,'mock-codex-app-server.cjs'),
    MOCK_CODEX_FIXTURE:write(f('offline-launch.json'),{supervisorId,executorId,final:submission}),
    MOCK_CODEX_SENT:f('offline-messages.json'),CODEX_SUPERVISOR_DECISION_POLL_MS:'200'});
  else {
    Object.assign(watchEnv,{CLAUDE_WATCH_SETTLE_MS:'200',CLAUDE_SESSION_ID:supervisorId});
    log(binding.executorLog,{type:'assistant',uuid:uuid(),timestamp:now(),message:{id:uuid(),
      content:[{type:'text',text:submission}],stop_reason:'end_turn'}});
  }
  const out=fs.openSync(f('watch.log'),'a');
  const child=spawn(process.execPath,[path.join(scripts,codex?'native-watch.cjs':'claude-watch.cjs'),run],
    {env:watchEnv,stdio:['ignore',out,out],cwd:root,timeout:45000});
  fs.closeSync(out);
  const daemon=()=>read(f('run','daemon-state.json'));
  const waitFor=async fn=>{
    const until=Date.now()+20000;
    while(Date.now()<until){
      if(fn())return;
      if(child.exitCode!==null&&codex)break;
      await new Promise(resolve=>setTimeout(resolve,80));
    }
    throw Error('Watcher did not confirm '+fn+'; inspect '+f('watch.log')+' and '+f('run','daemon-state.json'));
  };
  // What the watcher still owes once the ruling is applied, named while missing. Codex keeps watching: with no event
  // pending its clock writes the first clock.jsonl row. The Claude Code watcher wrote its clock row on start and ended by
  // itself after its wake, and the decision command applied the ruling. Stopped about 80 ms after resolved, the Codex
  // watcher of review rounds 1-4 wrote no clock.jsonl. This harness collected all five results after their subagents
  // finished, so the executor already has them and no continue-execution goes back (A7-N2, suite-5). Review rounds 1-4
  // and the first version of this check took that message as owed.
  const clockRows=()=>{try{return fs.readFileSync(f('run','clock.jsonl'),'utf8').split('\n').filter(Boolean).length;}catch{return 0;}};
  const continuations=()=>{try{return read(f('offline-messages.json')).filter(text=>text.startsWith('LONG_TASK_DELIVERY:continue-')).map(text=>text.split('\n')[0].slice('LONG_TASK_DELIVERY:'.length));}catch{return [];}};
  const owed=id=>{
    const missing=clockRows()?[]:['a clock.jsonl row'];
    if(!codex){
      if(child.exitCode===null&&child.signalCode===null)missing.push('the watcher ending by itself after its wake');
      else if(child.exitCode!==0)missing.push('a clean watcher exit, got code '+child.exitCode+' signal '+child.signalCode);
      if(!fs.readFileSync(f('watch.log'),'utf8').includes('LONG_TASK_WAKE {"id":'+JSON.stringify(id)))missing.push('the wake for '+id+' in watch.log');
    }
    return missing;
  };
  const exited=new Promise(resolve=>child.once('exit',resolve));
  try{
    await waitFor(()=>daemon().pending?.kind==='submission');
    const {id,revision}=daemon().pending;
    const ctx=cli('supervise',['context',run,id],true);
    const manifest=read(f('candidate.json'));
    assert.equal('sha256:'+digest(f('candidate.json')),revision);
    for(const row of manifest.files)assert.equal(row.sha256,digest(row.path));
    for(const [i,actual] of read(f('deployed.json')).results.entries())assert.equal(actual.observed,read(source)[i][3]);
    const decision={eventId:id,revision,disposition:'reply',reply:'Arithmetic results checked. Preserve the sandbox evidence.',
      laneClose:{status:'working',todo:['Verify recorded decisions'],evidence:f('deployed.json'),handoffs:[]},
      packageRulings:['FIX','TEST','REVIEW'].map(id=>({id,accepted:criteria,failed:[],remaining:[]}))};
    const draft=write(ctx.decisionPath,decision);
    if(!codex){
      cli('supervise',['decision-preflight',run,draft,ctx.event.sha256,ctx.authorization.contractSha256,ctx.authorization.contractStateSha256||'-'],true);
      const marker='LONG_TASK_DELIVERY:'+id,messageId=uuid();
      log(binding.executorLog,{type:'user',entrypoint:'claude-desktop',uuid:messageId,timestamp:now(),message:{content:marker+'\n'+decision.reply}});
      fs.writeFileSync(draft,JSON.stringify({...decision,delivery:{marker,messageId,status:'delivered'}}));
    }
    cli('supervise',['decision',run,draft],true);
    await waitFor(()=>daemon().resolved?.[id]);
    const resolvedAt=Date.now();
    // A watcher that has ended changes nothing more, so what is missing then stays missing.
    while(owed(id).length&&Date.now()<resolvedAt+20000&&child.exitCode===null&&child.signalCode===null)await new Promise(resolve=>setTimeout(resolve,80));
    const missing=owed(id);
    if(missing.length)throw Error('Watcher did not finish after the ruling (waited '+(Date.now()-resolvedAt)+' ms of 20000'+(child.exitCode===null&&child.signalCode===null?'':', the watcher had ended')+
      '). Missing: '+missing.join('; ')+'. Inspect '+f('watch.log')+' and '+f('run','daemon-state.json'));
    const waitedMs=Date.now()-resolvedAt;
    // A continuation for results the executor already collected went out in the watcher's first pass after the ruling
    // (review rounds 1-4); one more second gives that pass time before the check below.
    if(codex)await new Promise(resolve=>setTimeout(resolve,1000));
    if(codex){child.kill('SIGTERM');await exited;}
    const watcher=codex?{waitedMs,clockRows:clockRows(),continuations:continuations(),
      receipts:Object.keys(daemon().executionWakeReceipts||{}).length}
      :{waitedMs,clockRows:clockRows(),exit:{code:child.exitCode,signal:child.signalCode},wake:id};
    if(codex)assert.deepEqual(watcher.continuations,[],'results the executor collected itself do not go back to it as news (A7-N2)');
    return {adopted:adopted(),watcher};
  }finally{
    if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');
  }
}
async function stage(){
  if(offline){
    prepare();const initial=start();
    await offlineWork(['SUM','DIFF']);
    freeze('A');const before=answers('A');
    await offlineWork(['FIX']);
    scope();checks();
    const endTest=offlineProof('TEST'),endReview=offlineProof('REVIEW');
    plan();freeze('B');
    verify('TEST');endTest();verify('REVIEW');endReview();
    const after=answers('B');
    collect('TEST');collect('REVIEW');handoff();
    deploySetup();
    return {initial,before,after,deployment:deploy(process.env.V4_TEST_CASE||'normal'),submission:submit(),offlineReview:await offlineReview(),telemetry:telemetry()};
  }
  if(fresh)return prepare();
  if(op==='start')return start();
  if(op==='scope')return scope();
  if(op==='checks')return checks();
  if(op==='plan')return plan();
  if(op==='handoff')return handoff();
  if(op==='offline-review')return offlineReview();
  if(op==='adopted')return adopted();
  if(op==='telemetry')return telemetry();
  if(op==='archive')return archiveOf();
  if(op==='submit')return submit();
  if(op==='timing')return timing();
  if(op==='authorize')return deploySetup();
  if(op==='finish')return deploy(args[1]||'normal');
  if(op==='overlap')return overlap();
  if(op==='launch')return launch(args[1]);
  if(op==='mark')return mark(args[1],args[2]);
  if(op==='work')return work(args[1]);
  if(op==='collect')return collect(args[1]);
  if(op==='integrate')return integrate(args[1]);
  if(op==='freeze')return freeze(args[1]);
  if(op==='answers')return answers(args[1]);
  throw Error('Unknown integration step '+op);
}
stage().then(result=>console.log(typeof result==='string'?result:JSON.stringify(result,null,2))).catch(e=>{console.error(root,e.stack);process.exitCode=1;});
