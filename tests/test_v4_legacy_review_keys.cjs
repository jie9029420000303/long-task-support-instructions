'use strict';
// R9B-1. A run v1.33.0 opened keeps the identity of its reviews after the update. A review's key is the hash of its kind,
// criterion, cases and episode (dispatch-audit issueKey). A9 added the latest outside cause to the acceptance_supervisor
// episode of every run, so a review v1.33.0 had already sent was another review after the update: Codex dropped the
// supervisor's ruling as obsolete and sent the review again, Claude Code applied the ruling and asked again next round.
// GDB and V9 are such runs. The runs are opened with v1.33.0's own scripts, read from the repository history, and the
// current scripts take over. Each test says why the behaviour matters to a run.
const {test,after}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,spawnSync,execFileSync}=require('node:child_process');
const repo=path.resolve(__dirname,'..');
for(const key of ['CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID','LONG_TASK_HOME'])delete process.env[key];
const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'legacy-review-keys-')));
after(()=>fs.rmSync(base,{recursive:true,force:true}));
Object.assign(process.env,{LONG_TASK_REGISTER:'0',LONG_TASK_NOTIFY_DISABLE:'1',LONG_TASK_DISPATCH_HOLD_MS:'0',
  LONG_TASK_HOME:path.join(base,'lt-home'),LONG_TASK_TELEMETRY_DIR:path.join(base,'metrics')});
const save=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value,null,2)+'\n');return file;};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const SUP='supervisor-1',ids={main:'exec-main',WEB:'exec-WEB',OPS:'exec-OPS'},V133='4cc97b7';
const scripts=(tree,sub)=>path.join(tree,sub,'skills/long-task-supervisor/scripts');
// v1.33.0's scripts from the repository history (git archive only reads it), or from the v1.33.0 tree LT_V133_TREE names
// when the checkout has no history (a frozen candidate copy). Without either the tests say so and skip.
let old=null;
function v133(){
  if(old!==null)return old;
  if(process.env.LT_V133_TREE)return old=process.env.LT_V133_TREE;
  const dir=path.join(base,'v1.33.0');fs.mkdirSync(dir);
  try{
    const tar=execFileSync('git',['-C',repo,'archive',V133,'codex/.agents/skills/long-task-supervisor/scripts','claude-code/.claude/skills/long-task-supervisor/scripts'],{maxBuffer:1<<28,stdio:['ignore','pipe','ignore']});
    execFileSync('tar',['-x','-C',dir],{input:tar});
    return old=dir;
  }catch{return old='';}
}
const NO_V133='v1.33.0 ('+V133+') is not in this checkout\'s history; set LT_V133_TREE to a v1.33.0 tree to run this test';
// A v1.33.0 task with main, WEB and OPS: no workflowRevision, each lane's snapshot lists every criterion.
function legacyTask(t,platform){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(base,platform+'-'))),task=path.join(home,'run');
  const runs={main:task,WEB:path.join(task,'lanes','WEB'),OPS:path.join(task,'lanes','OPS')};
  const proof=save(path.join(task,'proof.json'),{measured:'observed'});
  const contract={goal:'legacy review keys',authorization:'isolated fixture',sources:[{path:proof,sha256:sha(proof)}],
    criteria:['A','B'].map(id=>({id,requirement:'requirement '+id,source:proof,verify:'check',verificationPlan:{checkAt:'criterion'}}))};
  save(path.join(task,'lanes.json'),{limit:3,confirmations:[],lanes:['WEB','OPS'].map(id=>({id,run:runs[id],executorId:ids[id],executorDesktopId:'desk-'+id}))});
  save(path.join(task,'segments.json'),{segments:[{id:'WEB',lane:'WEB',criteria:['A'],dependsOn:[]},{id:'OPS',lane:'OPS',criteria:['B'],dependsOn:[]}]});
  for(const [lane,run] of Object.entries(runs)){
    const c=save(path.join(run,'contract.json'),contract),executorLog=path.join(run,'log.jsonl');
    if(!fs.existsSync(executorLog))fs.writeFileSync(executorLog,'');
    save(path.join(run,'binding.json'),{platform,executorId:ids[lane],executorDesktopId:'desk-'+lane,supervisorId:SUP,workflowVersion:11,
      allowedRoots:[task],projectRoot:task,contractSha256:sha(c),executorLog,createdAt:new Date().toISOString(),callerTurnId:'turn-1',loginSites:[],
      dispatchAudit:{enabled:true,snapshot:'dispatch.json'},...(lane==='main'?{}:{lane:{task,id:lane}})});
    save(path.join(run,'daemon-state.json'),{phase:'watching',seen:[],pending:null});
  }
  const env=actor=>({PATH:process.env.PATH,TMPDIR:home,HOME:home,CODEX_HOME:home,CLAUDE_CONFIG_DIR:home,LONG_TASK_HOME:path.join(home,'lt-home'),
    LONG_TASK_TELEMETRY_DIR:path.join(home,'metrics'),LONG_TASK_REGISTER:'0',LONG_TASK_NOTIFY_DISABLE:'1',LANG:'en_US.UTF-8',
    ...(actor?platform==='codex'?{CODEX_THREAD_ID:actor,CODEX_SESSION_ID:actor}:{CLAUDE_SESSION_ID:actor}:{})});
  const call=(dir,script,args,actor)=>spawnSync(process.execPath,[path.join(dir,script+'.cjs'),...args],{cwd:task,encoding:'utf8',timeout:30000,env:env(actor)});
  return {home,task,runs,proof,env,call};
}
// One watcher round in the order native-watch and claude-watch call the dispatch audit.
function watchRound(dir,platform,run){
  const mod=n=>require(path.join(dir,n+'.cjs')),audit=mod('dispatch-audit');
  const b=read(path.join(run,'binding.json')),s=read(path.join(run,'daemon-state.json'));
  if(s.pending)return null;
  const result=audit.inspect(run,b,s);
  const routed=mod('dispatch-route').split(s.dispatchRoute||={},audit.hold(s,result.newIssues),result.issues,s.executorTurnEndedAt,{canTell:platform==='codex'});
  const event=audit.eventFor({...result,newIssues:routed.wake});
  if(event){audit.markAnnounced(s,event);s.pending=event;s.phase='awaiting_decision';
    if(platform==='codex'){(s.messages||=[]).push({target:SUP,key:'review-'+event.id,at:new Date().toISOString()});
      s.supervisorWake={[event.id]:{deliveredAt:Date.now(),assistantMarker:null,activityMarker:null,wakeSentAt:null}};}}
  save(path.join(run,'daemon-state.json'),s);
  return event;
}
// v1.33.0 writes the snapshots and two outside causes in a row on A (rework supervisorTrigger), as dispatch collect
// writes them, and sends main's review before the update.
function openWithV133(f,platform,sub){
  const dir=scripts(v133(),sub);
  for(const lane of ['main','WEB','OPS']){
    const r=f.call(dir,'dispatch',['write',f.runs[lane],save(path.join(f.runs[lane],'in-'+crypto.randomUUID()+'.json'),{schemaVersion:1,executorId:ids[lane],
      planningRevision:'plan',activity:'working',capacity:{verified:0,evidence:[f.proof]},packages:{ready:[],inFlight:[],returned:[],blocked:[],completed:[],recurringRework:[]},
      acceptance:{revision:'same',items:['A','B'].map(id=>({id,status:'PENDING',evidence:[f.proof]}))}})],ids[lane]);
    assert.equal(r.status,0,r.stderr);
  }
  for(const [lane,id] of [['WEB','WP-WEB-1'],['OPS','WP-OPS-1']]){
    const rows=require(path.join(dir,'rework.cjs')).verdictRows(f.runs[lane],read(path.join(f.runs[lane],'binding.json')),{id,verdict:{kind:'external',reason:'external '+id},before:{acceptanceIds:['A']}});
    for(const row of rows)fs.appendFileSync(path.join(f.task,'acceptance-history.jsonl'),JSON.stringify(row)+'\n');
  }
  const event=watchRound(dir,platform,f.task);
  assert.ok(event?.issues.some(i=>i.kind==='acceptance_supervisor'&&i.affected[0]==='A'),'v1.33.0 sent the review on A before the update');
  // The update keeps it the same review: the current audit finds every key of the pending event (stillCurrent).
  const now=require(path.join(scripts(repo,sub),'dispatch-audit.cjs')),state=read(path.join(f.task,'daemon-state.json'));
  assert.equal(now.stillCurrent(f.task,read(path.join(f.task,'binding.json')),JSON.parse(JSON.stringify(state)),state.pending).current,true,'the review is still current after the update');
  return event;
}
const later=(kinds,event)=>!event||!event.issues.some(i=>kinds.includes(i.kind));

test('codex: a review v1.33.0 sent before the update is applied by native-watch and not sent again',async t=>{
  if(!v133()){t.skip(NO_V133);return;}
  // A review waiting for the supervisor when GDB or V9 updates. A9 dropped the ruling as obsolete, the executor never got
  // the reply and the supervisor was asked the same thing again.
  const sub='codex/.agents',now=scripts(repo,sub),f=legacyTask(t,'codex'),event=openWithV133(f,'codex',sub);
  const draft=save(path.join(f.task,'draft-decision-'+event.id+'.json'),{eventId:event.id,disposition:'reply',reply:'R9B-REPLY 排除外因後重派 A',
    laneClose:{status:'working',todo:['整合線排除 A 的外因後重派'],handoffs:[],evidence:[f.proof]}});
  const d=f.call(now,'supervise',['decision',f.task,draft],SUP);assert.equal(d.status,0,d.stderr);
  const mock=save(path.join(f.home,'mock.json'),{executorId:ids.main,supervisorId:SUP,noTurn:true}),sent=path.join(f.home,'sent.json');
  const child=spawn(process.execPath,[path.join(now,'native-watch.cjs'),f.task],{cwd:f.task,stdio:['ignore','pipe','pipe'],
    env:{...f.env(),CODEX_APP_TOOLS_SERVER_PATH:path.join(repo,'tests','mock-codex-app-server.cjs'),MOCK_CODEX_FIXTURE:mock,MOCK_CODEX_SENT:sent,
      CODEX_SUPERVISOR_DECISION_POLL_MS:'100',CODEX_WATCH_IDLE_SLEEP_MS:'150',LONG_TASK_DISPATCH_HOLD_MS:'0'}});
  let log='';for(const s of [child.stdout,child.stderr])s.on('data',c=>log+=c);
  t.after(()=>{if(child.exitCode===null&&!child.signalCode)child.kill('SIGKILL');});
  const state=()=>{try{return read(path.join(f.task,'daemon-state.json'));}catch{return {};}};
  const end=Date.now()+20000;
  while(Date.now()<end&&!(state().resolved?.[event.id]&&!state().inflight))await new Promise(r=>setTimeout(r,100));
  // A9 sent the review again within the next rounds; give the watcher those rounds.
  await new Promise(r=>setTimeout(r,1500));
  child.kill('SIGTERM');await new Promise(r=>{if(child.exitCode!==null||child.signalCode)r();else child.on('exit',r);});
  const s=state(),resolved=s.resolved?.[event.id];
  assert.ok(resolved,'the watcher took up the ruling\n'+log.slice(-600));
  assert.ok(!resolved.obsolete,'the ruling is applied, not dropped as obsolete');
  assert.ok(fs.existsSync(sent)&&fs.readFileSync(sent,'utf8').includes('R9B-REPLY'),'the executor gets the reply');
  assert.ok(later(['acceptance_supervisor'],s.pending),'the watcher does not send the same review again');
  assert.ok(later(['acceptance_supervisor'],watchRound(now,'codex',f.task)),'nor does a later round');
});

test('claude-code: a review v1.33.0 sent before the update is applied once and not asked again',t=>{
  if(!v133()){t.skip(NO_V133);return;}
  // Claude Code applies the ruling in supervise.cjs decision. A9 then took the same review for a new one next round and
  // asked the supervisor again.
  const sub='claude-code/.claude',now=scripts(repo,sub),f=legacyTask(t,'claude-code'),event=openWithV133(f,'claude-code',sub);
  const draft=save(path.join(f.task,'decision-'+event.id+'.json'),{eventId:event.id,disposition:'reply',reply:'R9B-REPLY 排除外因後重派 A',
    laneClose:{status:'working',todo:['整合線排除 A 的外因後重派'],handoffs:[],evidence:[f.proof]},
    delivery:{marker:'LONG_TASK_DELIVERY:'+event.id,status:'queued',messageId:'msg-'+event.id}});
  const d=f.call(now,'supervise',['decision',f.task,draft],SUP);assert.equal(d.status,0,d.stderr);
  assert.equal(read(path.join(f.task,'daemon-state.json')).pending,null,'the ruling is applied at once');
  assert.ok(later(['acceptance_supervisor'],watchRound(now,'claude-code',f.task)),'the next round does not ask again');
});

test('a run v1.33.0 opened keeps v1.33.0\'s review episode, a V4 run keeps the outside cause in it',t=>{
  if(!v133()){t.skip(NO_V133);return;}
  // The outside cause belongs to the identity only in V4, where a cause that moves to another lane is a new review
  // (test_v4_lane_alerts). In a v1.33.0 run it would only make every review sent before the update another review.
  const sub='codex/.agents',f=legacyTask(t,'codex');openWithV133(f,'codex',sub);
  const shared=run=>require(path.join(scripts(repo,sub),'acceptance-audit.cjs')).shared(run).find(i=>i.kind==='acceptance_supervisor');
  const before=require(path.join(scripts(v133(),sub),'acceptance-audit.cjs')).issues(f.task,read(path.join(f.task,'dispatch.json')).acceptance,read(path.join(f.task,'dispatch.json')).packages).find(i=>i.kind==='acceptance_supervisor');
  assert.deepEqual(shared(f.task).episode,before.episode,'the same five values as v1.33.0');
  const file=path.join(f.task,'binding.json');save(file,{...read(file),workflowRevision:4});
  assert.equal(shared(f.task).episode.length,6,'a V4 run adds the latest outside cause');
  assert.deepEqual(shared(f.task).episode.slice(0,5),before.episode);
});
