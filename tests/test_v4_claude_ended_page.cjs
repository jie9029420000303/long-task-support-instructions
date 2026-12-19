'use strict';
// UI-N12 (A6 monitoring center N8 and N9, Claude Code side). Jay opens 監督儀表板.md after a run has ended, and nothing
// rewrites it after that. A stopped or accepted page that still says 運作中, keeps 「N 分鐘前」 frozen at its last write, or
// lists an instruction deadline with no note reads as a watch that is still counting. dashboard.cjs writes an ended page
// with clock times only and marks a listed deadline as no longer tracked. Codex shows that page because native-watch.cjs
// writes the page once more as its watcher ends. The Claude Code watcher returned on STOP and on an accepted run without
// writing the page, and the final acceptance is applied by supervise.cjs decision after the watcher that raised the
// submission has exited, so a Claude Code page kept the last page of a running watch.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const crypto=require('node:crypto'),{spawn,execFileSync}=require('node:child_process');
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const line=(file,value)=>fs.appendFileSync(file,JSON.stringify(value)+'\n');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,ms=15000){const end=Date.now()+ms;while(Date.now()<end){if(check())return;await delay(25);}throw Error('Timed out waiting for watcher state');}
const exited=child=>new Promise(resolve=>child.exitCode!==null||child.signalCode?resolve():child.once('exit',resolve));
const SCRIPTS=path.resolve(__dirname,'../claude-code/.claude/skills/long-task-supervisor/scripts');
const PAGE='監督儀表板.md';
// An instruction sent 10 minutes ago with an hour to answer, after the executor's last progress, so it is neither acted
// on nor due and the watcher keeps watching.
const instruction=at=>({what:'Check the fake job',sentAt:at-10*60000,deadlineMs:60*60000,misses:0});
const ENDED_DEADLINE=/（期限 [^）]*，監看已停止，期限不再追蹤）/;

function setup(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'claude-ended-page-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const project=path.join(root,'config','projects','qa');fs.mkdirSync(project,{recursive:true});
  const source=path.join(root,'source.md');fs.writeFileSync(source,'Criterion\n');
  const candidate=path.join(root,'candidate.txt');fs.writeFileSync(candidate,'fake candidate\n');
  const manifest=path.join(root,'candidate.json');save(manifest,{files:[{path:candidate,sha256:sha(candidate)}]});
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID(),marker='LONG_TASK_BIND:'+crypto.randomUUID();
  const executorLog=path.join(project,executorId+'.jsonl'),supervisorLog=path.join(project,supervisorId+'.jsonl');
  line(supervisorLog,{type:'user',sessionId:supervisorId,cwd:root,entrypoint:'claude-desktop'});
  line(executorLog,{type:'user',sessionId:executorId,cwd:root,entrypoint:'claude-desktop',message:{content:[{type:'text',text:marker}]}});
  const run=path.join(root,'run'),input=path.join(root,'input.json');
  save(input,{dispatchAudit:false,loginSites:[],deploy:null,projectRoot:root,allowedRoots:[root],supervisorId,
    supervisorDesktopId:'local_'+crypto.randomUUID(),executorId,executorDesktopId:'local_'+crypto.randomUUID(),
    executorMarker:marker,executorPrompt:marker+' test',contract:{goal:'End a run',authorization:'Isolated QA',
      criteria:[{id:'A1',requirement:'End the run',source:'source.md:1',verify:'Read the page'}],sources:[{path:source,sha256:sha(source)}]}});
  const env={...process.env,CLAUDE_CONFIG_DIR:path.join(root,'config'),CLAUDE_SESSION_ID:supervisorId,CLAUDE_WATCH_SETTLE_MS:'100'};
  const supervise=(...args)=>execFileSync(process.execPath,[path.join(SCRIPTS,'supervise.cjs'),...args],{env,encoding:'utf8'});
  supervise('init',run,input);
  // A watch with something to count, the executor's last progress 20 minutes ago and the instruction above. Under the
  // one-hour no-event review and the 15-minute progress review, so nothing wakes the supervisor on its own.
  const statePath=path.join(run,'daemon-state.json'),state=read(statePath),at=Date.now();
  Object.assign(state,{lastRealEventAt:at-20*60000,lastExecutorActivityAt:at,lastExecutorWorkAt:at,lastProgressReviewAt:at,instruction:instruction(at)});
  save(statePath,state);
  const watch=(extra={})=>spawn(process.execPath,[path.join(SCRIPTS,'claude-watch.cjs'),run],{env:{...env,...extra},stdio:['ignore','pipe','pipe']});
  const page=()=>fs.existsSync(path.join(run,PAGE))?fs.readFileSync(path.join(run,PAGE),'utf8'):'';
  return {root,run,statePath,executorLog,supervisorLog,supervisorId,candidate,manifest,supervise,watch,page};
}
// What Jay saw while the watch ran, the text a page nobody rewrites would keep.
const running=page=>/背景監看：運作中（狀態 watching）/.test(page)&&/分鐘前）/.test(page)&&/（期限 [^），]*）/.test(page);
function assertEnded(page,phase){
  assert.match(page,new RegExp('背景監看：已停止（狀態 '+phase+'）'),'the page says the watch has stopped');
  assert.doesNotMatch(page,/分鐘前/,'an ended page shows clock times only, since a relative time would stay frozen');
  assert.match(page,ENDED_DEADLINE,'a listed instruction says its deadline is no longer tracked');
}
// An accepted run waits on nothing, so its page closes with the closing line and no longer lists the instruction, as on
// Codex (A7-UI-2). A STOP page keeps the instruction with its deadline marked as no longer tracked (assertEnded).
function assertAccepted(page){
  assert.match(page,/背景監看：已停止（狀態 accepted）/,'the page says the watch has stopped');
  assert.doesNotMatch(page,/分鐘前/,'an ended page shows clock times only, since a relative time would stay frozen');
  assert.match(page,/^- 結案：\d{2}\/\d{2} \d{2}:\d{2} 驗收通過，任務已結案；背景監看隨之結束，本頁停在結案時的內容，之後不再更新。$/m,'the closing line');
  assert.doesNotMatch(page,/等執行端回應的指示/,'a closed task waits on no instruction');
}

test('claude-code: STOP during a running watch leaves a stopped page',async t=>{
  const f=setup(t),child=f.watch();
  try{
    await until(()=>running(f.page()));
    fs.writeFileSync(path.join(f.run,'STOP'),new Date().toISOString()+'\n');
    await exited(child);
  }finally{child.kill('SIGTERM');}
  assert.equal(read(f.statePath).phase,'stopped');
  assertEnded(f.page(),'stopped');
});

test('claude-code: a stop whose state write fails still leaves a stopped page and releases the lock',async t=>{
  // A full disk as the watch ends. The page write must not keep this watcher's lock, which the next watcher checks.
  const f=setup(t),fault=path.join(f.root,'fault'),inject=path.join(f.root,'fault.cjs');
  fs.writeFileSync(inject,"const fs=require('node:fs'),rename=fs.renameSync;\n"+
    'fs.renameSync=function(tmp,file){if(file==='+JSON.stringify(f.statePath)+'&&fs.existsSync('+JSON.stringify(fault)+'))'+
    "throw Object.assign(Error('ENOSPC test state'),{code:'ENOSPC'});return rename(tmp,file);};\n");
  const child=f.watch({NODE_OPTIONS:'--require='+inject});
  try{
    await until(()=>running(f.page()));
    fs.writeFileSync(fault,'armed');
    fs.writeFileSync(path.join(f.run,'STOP'),new Date().toISOString()+'\n');
    await exited(child);
  }finally{child.kill('SIGTERM');}
  assert.equal(fs.existsSync(path.join(f.run,'watcher.lock')),false,'the lock is released');
  assertEnded(f.page(),'stopped');
});

test('claude-code: a watcher started after STOP leaves a stopped page',async t=>{
  // STOP written while no watcher runs (the supervisor re-arms one after its ruling). The page Jay sees is the one that
  // watcher leaves.
  const f=setup(t);let child=f.watch();
  try{await until(()=>running(f.page()));}finally{child.kill('SIGTERM');await exited(child);}
  fs.writeFileSync(path.join(f.run,'STOP'),new Date().toISOString()+'\n');
  child=f.watch();
  try{await exited(child);}finally{child.kill('SIGTERM');}
  assert.equal(read(f.statePath).phase,'stopped');
  assertEnded(f.page(),'stopped');
});

test('claude-code: the final acceptance leaves an accepted page, and a re-armed watcher keeps it',async t=>{
  const f=setup(t);let child=f.watch();
  const revision='sha256:'+sha(f.manifest);
  try{
    await until(()=>running(f.page()));
    line(f.executorLog,{type:'assistant',uuid:crypto.randomUUID(),timestamp:new Date().toISOString(),message:{id:'final-submission',
      stop_reason:'end_turn',content:[{type:'text',text:'Done.\nLONG_TASK_EVENT '+JSON.stringify({kind:'submission',revision,manifest:f.manifest})}]}});
    await until(()=>read(f.statePath).pending?.kind==='submission');
    await exited(child);
  }finally{child.kill('SIGTERM');}
  // The watcher that raised the submission has exited and left the page of a running watch.
  assert.match(f.page(),/背景監看：運作中/);
  assert.match(f.page(),/分鐘前）/);
  // An instruction still listed when the final ruling lands. An accepted ruling does not replace it.
  const state=read(f.statePath);state.instruction=instruction(Date.now());save(f.statePath,state);
  const eventId=state.pending.id,marker='LONG_TASK_DELIVERY:'+eventId;
  line(f.executorLog,{type:'user',origin:{kind:'agent'},message:{content:[{type:'text',text:marker+'\nAccepted'}]}});
  const decision=path.join(f.root,'decision.json');
  // The run's verification timing, which this accepting ruling requires.
  const plan=path.join(f.root,'plan.json');save(plan,{criteria:[{id:'A1',checkAt:'criterion',sourceQuote:'End the run'}]});
  f.supervise('verification-plan',f.run,plan);
  // The human acceptance receipt a closing ruling requires, confirmed by Jay's own message in the supervisor transcript.
  const script=path.join(f.root,'QA.md'),result=path.join(f.root,'result.json'),args=path.join(f.root,'human-qa.json');
  fs.writeFileSync(script,'Open the fake candidate and read it.\n');
  save(result,{candidate:revision,scriptSha256:sha(script),steps:[{expected:'fake candidate',actual:'fake candidate',status:'PASS'}]});
  save(args,{revision,script,result});
  const prepared=JSON.parse(f.supervise('human-qa',f.run,args));
  line(f.supervisorLog,{type:'user',origin:{kind:'human'},sessionId:f.supervisorId,timestamp:new Date().toISOString(),message:{content:prepared.choice}});
  save(decision,{eventId,disposition:'accept',revision,results:[{id:'A1',status:'PASS',method:'Opened the candidate',expected:'fake candidate',
    actual:'fake candidate',evidence:[{path:f.candidate,sha256:sha(f.candidate)}]}],humanQA:{id:prepared.id},delivery:{marker,status:'delivered',messageId:'m1'}});
  assert.equal(JSON.parse(f.supervise('decision',f.run,decision)).processed,true);
  assert.equal(read(f.statePath).phase,'accepted');
  assertAccepted(f.page());
  // The supervisor may re-arm the watcher after this ruling as after any other. That watcher returns at once on an
  // accepted run and writes the same ended page over whatever the page held.
  fs.writeFileSync(path.join(f.run,PAGE),'# 監督儀表板\n\n- 背景監看：運作中（狀態 watching）\n- 執行對話最後一次交回進度：12/18 08:00（5 分鐘前）\n');
  child=f.watch();
  try{await exited(child);}finally{child.kill('SIGTERM');}
  assert.equal(read(f.statePath).phase,'accepted');
  assertAccepted(f.page());
});

