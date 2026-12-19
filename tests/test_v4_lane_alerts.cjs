'use strict';
// V4 third-round review (r3_handoff_watch, 2026-12-17), findings 1 and 2 and notes 3 and 5. Each test pins why the
// behaviour matters to a run.
// - A V4 segment past its prerequisites, with no lane and no scoped action, has nobody to open it. v1.33.0 told the
//   supervisor (segment_ready), and the V4 candidate told nobody, so the segment idled unseen. #052 has the program list
//   such a segment and the supervisor check early development and authorization. The watcher tells the supervisor once
//   per segment and reason, with what to do.
// - That reminder is progress to come only until it is told. A task where everything left waits on Jay still reaches
//   him, since Jay asked on 2026-11-29 to hear when a task has stopped as a whole, and a supervisor with a segment to
//   scope does not page him.
// - Runs without workflowRevision 4 keep v1.33.0's lane writes and rulings (/root 2026-12-17). The candidate refused a
//   lane snapshot listing the whole task and a lane with no segment of its own, and withdrew an adopted criterion after a
//   candidate change, which would stop runs like GDB and V9 on update.
// - A Claude watcher state saying watching or starting with no pid has no process to wait for. v1.33.0 reported the
//   watch stopped, and the candidate called it unknown and stayed silent.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const repo=path.resolve(__dirname,'..');
for(const key of ['CODEX_THREAD_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID','LONG_TASK_HOME'])delete process.env[key];
const save=(file,value)=>{fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');return file;};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const MIN=60000;
// Every key a test changes is listed here once, so one restore puts the whole environment back.
const ENV_KEYS=['CODEX_HOME','CLAUDE_CONFIG_DIR','LONG_TASK_HOME','LONG_TASK_NOTIFY_DISABLE','LONG_TASK_NOTIFY_CONFIG','LONG_TASK_TELEGRAM_TOKEN',
  'LONG_TASK_TELEGRAM_API','LONG_TASK_NOTIFY_RETRY_MS'];
function isolate(t,values){
  const old=Object.fromEntries(ENV_KEYS.map(key=>[key,process.env[key]]));
  t.after(()=>{for(const [key,value] of Object.entries(old))if(value===undefined)delete process.env[key];else process.env[key]=value;});
  for(const key of ENV_KEYS)delete process.env[key];
  Object.assign(process.env,{LONG_TASK_NOTIFY_DISABLE:'1',...values});
}
function tempHome(t,prefix){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),prefix))),root=path.join(home,'run');fs.mkdirSync(root);
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  isolate(t,{CODEX_HOME:home,CLAUDE_CONFIG_DIR:home,LONG_TASK_HOME:path.join(home,'state')});
  return {home,root};
}
// A stand-in for api.telegram.org that records each sendMessage.
async function telegram(t){
  const messages=[];
  const server=http.createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
    messages.push(JSON.parse(body||'{}'));res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,result:{}}));});});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return {messages,url:'http://127.0.0.1:'+server.address().port};
}
const question=(key,ask)=>({key,kind:'gate',ask,recommend:'A 照計畫',why:'核准關卡是 Jay 在契約自設的',options:['A 照計畫','B 先暫停'],
  status:'open',raisedAt:new Date(0).toISOString(),updatedAt:new Date(0).toISOString(),presentedAt:null,answer:null,withdrawn:null,history:[]});
const reminders=result=>result.newIssues.filter(item=>item.kind==='segment_ready').map(({affected,detail})=>({affected,detail}));
const emptyPackages=()=>({ready:[],inFlight:[],returned:[],blocked:[],completed:[],recurringRework:[]});

for(const [platform,location] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.join(repo,location,'skills/long-task-supervisor/scripts');
  const load=name=>require(path.join(scripts,name+'.cjs'));
  // An executor saving its snapshot with dispatch.cjs write under the conversation's own identity, which also keeps the
  // acceptance history the watcher's checks read.
  function dispatchWrite(home,dir,value){
    const executorId=read(path.join(dir,'binding.json')).executorId,input=save(path.join(dir,'in-'+crypto.randomUUID()+'.json'),value);
    const identity=platform==='codex'?{CODEX_THREAD_ID:executorId,CODEX_SESSION_ID:executorId}:{CLAUDE_SESSION_ID:executorId};
    const result=spawnSync(process.execPath,[path.join(scripts,'dispatch.cjs'),'write',dir,input],{timeout:15000,encoding:'utf8',cwd:dir,
      env:{...identity,HOME:home,PATH:process.env.PATH,TMPDIR:os.tmpdir(),LONG_TASK_TELEMETRY_DIR:path.join(home,'telemetry'),LONG_TASK_HOME:path.join(home,'state'),
        CODEX_HOME:home,CLAUDE_CONFIG_DIR:home,LONG_TASK_REGISTER:'0',LONG_TASK_NOTIFY_DISABLE:'1'}});
    return result.status===0?'ok':result.stderr.trim().split('\n').pop();
  }
  const HOST={id:'HOST',lane:'HOST',criteria:['HOST'],dependsOn:[]},READ={id:'READ',lane:'READ',criteria:['READ'],dependsOn:[]};
  const DOC={id:'DOC',criteria:['DOC'],dependsOn:[]},SCM={id:'SCM',criteria:['SCM'],dependsOn:['HOST']};
  // A task with lanes HOST and READ, the segments given and the dispatch audit on. A limit of 4 leaves one conversation free.
  function laneTask(t,{rev4=true,limit=4,table=[HOST,READ,DOC]}={}){
    const {home,root}=tempHome(t,'v4-lane-alerts-');
    const ids=table.flatMap(s=>s.criteria),evidence=save(path.join(root,'proof.json'),{measured:'observed'});
    const input=path.join(root,'doc-input.txt');fs.writeFileSync(input,'DOC input\n');
    const contract=save(path.join(root,'contract.json'),{goal:'segment reminders',authorization:'isolated fixture',
      criteria:ids.map(id=>({id,requirement:'requirement '+id,source:evidence,verify:'check',verificationPlan:{checkAt:'criterion'}})),sources:[{path:evidence,sha256:sha(evidence)}]});
    const log=path.join(root,'log.jsonl');fs.writeFileSync(log,'');
    const binding={platform,executorId:'integration',supervisorId:'boss',workflowVersion:11,...(rev4?{workflowRevision:4}:{}),allowedRoots:[root],projectRoot:root,
      contractSha256:sha(contract),executorLog:log,dispatchAudit:{enabled:true}};
    const snapshot=(executorId,packages={})=>({schemaVersion:1,executorId,planningRevision:'plan',activity:'waiting',capacity:{verified:3,evidence:[evidence]},
      packages:{...emptyPackages(),...packages}});
    save(path.join(root,'binding.json'),binding);
    save(path.join(root,'daemon-state.json'),{phase:'watching'});
    const lanes=['HOST','READ'].map(id=>({id,run:path.join(root,'lanes',id),executorId:'exec-'+id}));
    for(const lane of lanes){
      fs.mkdirSync(lane.run,{recursive:true});fs.copyFileSync(contract,path.join(lane.run,'contract.json'));
      save(path.join(lane.run,'binding.json'),{...binding,executorId:lane.executorId,lane:{task:root,id:lane.id}});
      save(path.join(lane.run,'daemon-state.json'),{phase:'watching'});
      save(path.join(lane.run,'dispatch.json'),snapshot(lane.executorId));
    }
    save(path.join(root,'lanes.json'),{limit,lanes,confirmations:[]});
    const segments=next=>save(path.join(root,'segments.json'),{schemaVersion:1,segments:load('segments').validate({segments:next},ids)});
    segments(table);
    const acceptance={revision:'same',items:ids.map(id=>({id,status:'PENDING',evidence:[evidence]}))};
    const writeMain=packages=>assert.equal(dispatchWrite(home,root,{...snapshot('integration',packages),acceptance}),'ok');
    writeMain({});
    // A supervisor-approved action on DOC with its exact input, workspace and outputs (action-reservations.md).
    const action=(id,kind)=>({id,kind,authorization:'監督核定（測試）',criteria:['DOC'],requires:[],commit:'a'.repeat(40),
      scope:{environment:'local',workspace:path.join(root,'work'),inputs:[{path:input,sha256:sha(input)}],outputs:[path.join(root,'work',id+'.txt')],editable:[],exclusiveResources:[]}});
    const scope=actions=>segments(table.map(s=>s.id==='DOC'?{...s,actions}:s));
    return {root,binding,lanes,evidence,snapshot,writeMain,action,scope,now:Date.now()};
  }
  // Everything left waits on Jay when there is an open question, every conversation has been quiet for 20 minutes, each
  // snapshot holds only a package blocked on Jay and the supervisor has no decision pending.
  function stalled(f){
    save(path.join(f.root,'pending-decisions.json'),{schema:1,items:[question('gate-1','小實驗結果可以進正式實作嗎？')]});
    const blocked=id=>({id,kind:'user_approval',blockedReason:'等 Jay 核准小實驗結果',evidence:[f.evidence],exclusiveResources:[]});
    f.writeMain({blocked:[blocked('WP-MAIN')]});
    for(const lane of f.lanes){
      save(path.join(lane.run,'dispatch.json'),f.snapshot(lane.executorId,{blocked:[blocked('WP-'+lane.id)]}));
      save(path.join(lane.run,'daemon-state.json'),{phase:'watching',pending:null,inflight:null,lastExecutorActivityAt:f.now-20*MIN});
    }
    return {phase:'watching',pending:null,inflight:null,lastExecutorActivityAt:f.now-20*MIN};
  }
  // The watcher tells the supervisor, as native-watch and claude-watch do with eventFor and then markAnnounced, and the
  // supervisor rules.
  const tellSupervisor=(f,state)=>{const audit=load('dispatch-audit'),event=audit.eventFor(audit.inspect(f.root,f.binding,state));if(event)audit.markAnnounced(state,event);return event;};
  // The stall notice goes out through the channel each platform uses, which is Veda's background thread on Codex and
  // Jay's bot on Claude Code.
  async function tellJay(t,f,state,found){
    const bot=await telegram(t),config=save(path.join(f.root,'notify.json'),{telegram:{keychainService:'qa.telegram',keychainAccount:'qa',chatId:'4242'},stallNotifyThread:'veda-background'});
    Object.assign(process.env,{LONG_TASK_NOTIFY_CONFIG:config,LONG_TASK_TELEGRAM_TOKEN:'123:qa-token',LONG_TASK_TELEGRAM_API:bot.url,LONG_TASK_NOTIFY_RETRY_MS:'10'});
    delete process.env.LONG_TASK_NOTIFY_DISABLE;
    const sent=[],sendToThread=platform==='codex'?async(threadId,prompt)=>{sent.push({threadId,prompt});}:null;
    const outcome=await load('stall').tell(f.root,state,found,{title:'監督',supervisorId:'boss',platform:platform==='codex'?'codex':'claude',sendToThread,now:f.now});
    assert.equal(outcome.ok,true);
    if(platform!=='codex'){assert.equal(bot.messages.length,1);return bot.messages[0].text;}
    assert.deepEqual(sent.map(item=>item.threadId),['veda-background']);
    return sent[0].prompt;
  }

  test(platform+' a V4 segment past its prerequisites with no lane and no scoped action wakes the supervisor once, with the reason and what to do',t=>{
    const f=laneTask(t,{table:[HOST,READ,DOC,SCM]}),audit=load('dispatch-audit'),state={};
    const first=audit.inspect(f.root,f.binding,state),told=reminders(first);
    assert.deepEqual(told.map(item=>item.affected),[['DOC']],'DOC has nothing before it; SCM waits for HOST and is nobody\'s to open yet');
    assert.equal(told[0].detail.reason,'尚未拆包或未核定動作範圍');
    assert.match(told[0].detail.next,/supervise\.cjs segments/,'the supervisor is told how to scope the segment');
    assert.match(told[0].detail.next,/先由監督核定/);
    assert.equal(told[0].detail.freeConversations,undefined,'the free seat count moves with other lanes and would retell an unchanged segment');
    audit.markAnnounced(state,audit.eventFor(first));
    assert.deepEqual(reminders(audit.inspect(f.root,f.binding,state)),[],'told once while nothing changed');
    load('acceptance-audit').adjudicate(f.root,{kind:'submission',id:'event-host',revision:'receipt'},{packageRulings:[{id:'wp-host',accepted:['HOST']}]});
    assert.deepEqual(reminders(audit.inspect(f.root,f.binding,state)).map(item=>[item.affected,item.detail.reason]),[[['SCM'],'尚未拆包或未核定動作範圍']],
      'the supervisor\'s adoption of HOST is SCM\'s real prerequisite; DOC, unchanged, is not told again');
  });

  test(platform+' a run without workflowRevision 4 keeps v1.33.0\'s reminder, startable segments with the free seat count only',t=>{
    const f=laneTask(t,{rev4:false,table:[HOST,READ,DOC,SCM]}),audit=load('dispatch-audit'),state={};
    const first=audit.inspect(f.root,f.binding,state);
    assert.deepEqual(reminders(first),[{affected:['DOC'],detail:{freeConversations:1}}]);
    audit.markAnnounced(state,audit.eventFor(first));
    load('acceptance-audit').adjudicate(f.root,{kind:'submission',id:'event-host',revision:'receipt'},{packageRulings:[{id:'wp-host',accepted:['HOST']}]});
    assert.deepEqual(reminders(audit.inspect(f.root,f.binding,state)),[{affected:['DOC','SCM'],detail:{freeConversations:1}}],
      'kept for old runs too: the task\'s adoption of HOST counts as SCM\'s prerequisite');
  });

  test(platform+' the reminder goes out with every conversation seat taken, and not while Jay has paused the task',t=>{
    const f=laneTask(t,{limit:3}),audit=load('dispatch-audit');
    assert.equal(load('lanes').readySegments(f.root).free,0);
    assert.deepEqual(reminders(audit.inspect(f.root,f.binding,{})).map(item=>item.affected),[['DOC']],
      'scoping needs no seat, and seats open only for segments that can start: waiting for a seat would leave DOC unassigned');
    save(path.join(f.root,'PAUSED.json'),{quote:'先暫停',at:new Date().toISOString()});
    assert.deepEqual(reminders(audit.inspect(f.root,f.binding,{})),[],'a task Jay paused wakes nobody');
  });

  test(platform+' a new reason is a new reminder, and a scoped development action turns it into a segment a conversation can open',t=>{
    const f=laneTask(t),audit=load('dispatch-audit'),state={};
    assert.ok(tellSupervisor(f,state));
    f.scope([f.action('accept-doc','accept')]);
    const accept=audit.inspect(f.root,f.binding,state),told=reminders(accept);
    assert.deepEqual(told.map(item=>[item.affected,item.detail.reason]),[[['DOC'],'待核對主責線與可先做的動作']],'only the formal adoption is scoped: a different question for the supervisor');
    assert.match(told[0].detail.next,/正式採認由監督依交件裁決/);
    audit.markAnnounced(state,audit.eventFor(accept));
    f.scope([f.action('accept-doc','accept'),f.action('build-doc','develop')]);
    assert.deepEqual(reminders(audit.inspect(f.root,f.binding,state)),[{affected:['DOC'],detail:{freeConversations:1}}],
      'a scoped development action is what lets a conversation open the segment');
  });

  test(platform+' a segment waiting for the supervisor holds the whole-task stall notice only until its reminder is told',async t=>{
    const f=laneTask(t),state=stalled(f),stall=load('stall');
    assert.equal(stall.check(f.root,f.binding,state,{now:f.now}),null,'the supervisor still has DOC to scope or authorize: Jay is not paged');
    assert.ok(tellSupervisor(f,state));
    const found=stall.check(f.root,f.binding,state,{now:f.now});
    assert.ok(found,'told and unchanged: a supervisor who decided DOC waits for Jay leaves a task that has stopped, and Jay must hear it');
    assert.deepEqual(found.open.map(item=>item.key),['gate-1']);
    assert.deepEqual(found.stuck.sort(),['HOST／WP-HOST：等 Jay 核准小實驗結果','READ／WP-READ：等 Jay 核准小實驗結果','WP-MAIN：等 Jay 核准小實驗結果']);
    assert.equal(stall.due(state,found,f.now),true);
    assert.match(await tellJay(t,f,state,found),/【開發任務停住，等 Jay 回答】[\s\S]*小實驗結果可以進正式實作嗎？/);
  });

  test(platform+' a changed segment holds the stall notice again until told, and a scoped action with a free seat holds it as before',t=>{
    const f=laneTask(t),state=stalled(f),stall=load('stall'),check=()=>stall.check(f.root,f.binding,state,{now:f.now});
    assert.ok(tellSupervisor(f,state));
    assert.ok(check(),'told and unchanged');
    f.scope([f.action('accept-doc','accept')]);
    assert.equal(check(),null,'only the formal adoption is scoped now: the supervisor has not heard this reason');
    assert.ok(tellSupervisor(f,state));
    assert.ok(check(),'told again and unchanged');
    f.scope([f.action('accept-doc','accept'),f.action('build-doc','develop')]);
    assert.equal(check(),null,'a conversation can open DOC');
  });

  test(platform+' with no segment left to open or review, the whole-task stall reaches Jay as before',async t=>{
    const f=laneTask(t,{table:[HOST,READ,{...DOC,lane:'HOST'}]}),state=stalled(f),stall=load('stall');
    assert.deepEqual(load('lanes').readySegments(f.root).review,[]);
    const found=stall.check(f.root,f.binding,state,{now:f.now});
    assert.ok(found);
    assert.equal(stall.due(state,found,f.now),true);
    assert.match(await tellJay(t,f,state,found),/【開發任務停住，等 Jay 回答】/);
  });

  // r3_oldcase's task has criteria A and B, and each conversation writes through dispatch.cjs write. With git, criterion
  // A reads src/a.txt in a repository whose second commit changes it.
  function writes(t,{rev4,lanes:withLanes,table,git=false}){
    const {home,root}=tempHome(t,'v4-lane-old-');
    const evidence=save(path.join(root,'proof.json'),{measured:'observed'}),commits=[],source=path.join(root,'repo');
    if(git){
      fs.mkdirSync(path.join(source,'src'),{recursive:true});
      const run=(...args)=>execFileSync('git',['-C',source,...args],{encoding:'utf8',env:{PATH:process.env.PATH,HOME:home,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',
        GIT_AUTHOR_NAME:'qa',GIT_AUTHOR_EMAIL:'qa@example.invalid',GIT_COMMITTER_NAME:'qa',GIT_COMMITTER_EMAIL:'qa@example.invalid'}}).trim();
      run('init','-q');
      for(const body of ['one\n','two\n']){fs.writeFileSync(path.join(source,'src/a.txt'),body);run('add','.');run('commit','-q','-m',body.trim());commits.push(run('rev-parse','HEAD'));}
    }
    const contract={goal:'old case',authorization:'isolated fixture',sources:[{path:evidence,sha256:sha(evidence)}],criteria:['A','B'].map(id=>({id,requirement:'requirement '+id,source:evidence,verify:'check',
      verificationPlan:{checkAt:'criterion',...(git&&id==='A'?{sharedPaths:['src/a.txt']}:{})}}))};
    const web=path.join(root,'lanes','WEB'),ops=path.join(root,'lanes','OPS');
    const runs=[{id:'main',run:root},...(withLanes?[{id:'WEB',run:web},{id:'OPS',run:ops}]:[])];
    if(withLanes){save(path.join(root,'lanes.json'),{lanes:runs.slice(1)});
      save(path.join(root,'segments.json'),{segments:table||[{id:'WEB',lane:'WEB',criteria:['A'],dependsOn:[]},{id:'OPS',lane:'OPS',criteria:['B'],dependsOn:[]}]});}
    for(const {run,id} of runs){
      fs.mkdirSync(run,{recursive:true});const file=save(path.join(run,'contract.json'),contract),log=path.join(run,'log.jsonl');fs.writeFileSync(log,'');
      save(path.join(run,'binding.json'),{platform,executorId:id,supervisorId:'supervisor',workflowVersion:11,...(rev4?{workflowRevision:4}:{}),allowedRoots:[root],projectRoot:root,
        contractSha256:sha(file),executorLog:log,dispatchAudit:{enabled:true},...(run===root?{}:{lane:{task:root,id}})});
    }
    const item=(id,status='PENDING')=>({id,status,evidence:[evidence]});
    const write=(dir,items,revision='same',change)=>dispatchWrite(home,dir,{schemaVersion:1,executorId:read(path.join(dir,'binding.json')).executorId,planningRevision:'plan',
      activity:'working',capacity:{verified:0,evidence:[evidence]},packages:emptyPackages(),acceptance:{revision,items,...(change?{change}:{})}});
    const history=()=>{const file=path.join(root,'acceptance-history.jsonl');return fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').map(line=>JSON.parse(line)):[];};
    const acc=load('acceptance-audit');
    const issues=dir=>acc.issues(dir,read(path.join(dir,'dispatch.json')).acceptance).map(item=>item.kind+':'+item.affected.join(','));
    const effective=()=>acc.effectiveItems(root,read(path.join(root,'dispatch.json'))).map(i=>i.id+'='+i.status);
    return {root,web,ops,source,commits,item,write,history,issues,effective,acc};
  }

  test(platform+' without workflowRevision 4 a lane snapshot may list another lane\'s passed criterion as in v1.33.0, and a V4 run refuses it',t=>{
    for(const rev4 of [false,true]){
      const f=writes(t,{rev4,lanes:true});
      assert.equal(f.write(f.root,[f.item('A'),f.item('B')]),'ok');
      assert.equal(f.write(f.web,[f.item('A','PASS'),f.item('B')]),'ok');
      const ops=f.write(f.ops,[f.item('A','PASS'),f.item('B')]);
      if(rev4)assert.match(ops,/A 並非本線主責，不能改寫實測/);
      else assert.equal(ops,'ok','older lanes list the whole task; refusing that would stop them on the update');
    }
  });

  test(platform+' without workflowRevision 4 a lane with no segment of its own still writes as in v1.33.0, and a V4 run asks for its segment first',t=>{
    for(const rev4 of [false,true]){
      const f=writes(t,{rev4,lanes:true,table:[{id:'WEB',lane:'WEB',criteria:['A'],dependsOn:[]},{id:'B',criteria:['B'],dependsOn:[]}]});
      assert.equal(f.write(f.root,[f.item('A'),f.item('B')]),'ok');
      const ops=f.write(f.ops,[f.item('A'),f.item('B','PASS')]);
      if(rev4)assert.match(ops,/分線尚未登記主責條文：OPS/);
      else assert.equal(ops,'ok','an older segment table without this lane was valid under its contract');
    }
  });

  test(platform+' without workflowRevision 4 a candidate change keeps the adopted criterion and sends no withdrawal as in v1.33.0, and a V4 run retests it',t=>{
    // listed says whether the executor's own checklist shows A passed. When it does not, the supervisor adopted A from
    // a submission alone.
    for(const rev4 of [false,true])for(const [git,listed] of [[false,true],[true,true],[false,false]]){
      const f=writes(t,{rev4,lanes:false,git}),a=f.item('A',listed?'PASS':'PENDING');
      const why=(rev4?'V4':'older run')+(git?', change found by git':', change declared')+(listed?'':', adopted from a submission only');
      assert.equal(f.write(f.root,[a,f.item('B')]),'ok');
      f.acc.adjudicate(f.root,{kind:'submission',id:'event',revision:'receipt'},{packageRulings:[{id:'wp',accepted:['A']}]});
      const change={id:'diff',fromRevision:'same',toRevision:'changed',affectedCaseIds:[],requiredRegressionCaseIds:[],impactEvidence:['diff'],policyEvidence:['contract'],
        ...(git?{repo:f.source,fromCommit:f.commits[0],toCommit:f.commits[1]}:{notGit:'isolated fixture',affectedCriterionIds:['A']})};
      assert.equal(f.write(f.root,[a,f.item('B')],'changed',change),'ok');
      assert.deepEqual(f.history().filter(row=>row.kind==='withdrawal').map(row=>row.criterionId),rev4&&git?['A']:[],why);
      if(rev4){
        assert.deepEqual(f.effective(),['A=PENDING','B=PENDING'],why+': a V4 adoption the change touched is retested');
        assert.deepEqual(f.issues(f.root),['acceptance_withdrawn:A'],why);
      }else{
        assert.deepEqual(f.effective(),[listed?'A=PASS':'A=PENDING','B=PENDING'],why+': the statuses v1.33.0 gives');
        assert.deepEqual(f.issues(f.root),[],why+': its contract had no withdrawal reminder on a candidate change');
      }
    }
  });

  test(platform+' lanes taking turns to write no longer withdraw each other\'s passes, in older runs too (kept from V4)',t=>{
    const f=writes(t,{rev4:false,lanes:true});
    assert.equal(f.write(f.root,[f.item('A'),f.item('B')]),'ok');
    for(let i=0;i<3;i++){assert.equal(f.write(f.web,[f.item('A','PASS'),f.item('B')]),'ok');assert.equal(f.write(f.ops,[f.item('A'),f.item('B')]),'ok');}
    assert.deepEqual(f.history().filter(row=>row.kind==='withdrawal'),[]);
    assert.deepEqual(f.issues(f.root),[],'v1.33.0 woke the supervisor with acceptance_withdrawn here though nothing was withdrawn');
  });

  test(platform+' a Claude watcher state saying watching or starting without a pid counts as stopped, and Jay hears it after 10 minutes as in v1.33.0',async t=>{
    const {home}=tempHome(t,'v4-lane-health-');
    const bot=await telegram(t),config=save(path.join(home,'notify.json'),{telegram:{keychainService:'qa.telegram',keychainAccount:'qa',chatId:'4242'}});
    Object.assign(process.env,{LONG_TASK_NOTIFY_CONFIG:config,LONG_TASK_TELEGRAM_TOKEN:'123:qa-token',LONG_TASK_TELEGRAM_API:bot.url,LONG_TASK_NOTIFY_RETRY_MS:'10'});
    delete process.env.LONG_TASK_NOTIFY_DISABLE;
    for(const name of ['notify.cjs','watch-health.cjs','watch-incidents.cjs'])delete require.cache[path.join(scripts,name)];
    const health=load('watch-health');
    for(const phase of ['watching','starting']){
      const run=path.join(home,phase);fs.mkdirSync(run);
      save(path.join(run,'binding.json'),{platform:'claude-code',supervisorId:'s',executorId:'e'});
      save(path.join(run,'daemon-state.json'),{phase,updatedAt:new Date(Date.now()-15*MIN).toISOString()});
      assert.equal(health.outageOf(run).kind,'watcher_dead','no pid: no process to wait for');
      assert.equal((await health.check(run)).outage,'watcher_dead');
    }
    assert.equal(bot.messages.length,2,'one push per run');
    assert.match(bot.messages[0].text,/請打開 Claude 的監督對話/);
  });

  test(platform+' a pid that cannot be checked stays unknown, and a Codex run without its parent record is unchanged',t=>{
    const {home}=tempHome(t,'v4-lane-health-'),health=load('watch-health'),claude=path.join(home,'claude'),codex=path.join(home,'codex');
    fs.mkdirSync(claude);fs.mkdirSync(codex);
    save(path.join(claude,'binding.json'),{platform:'claude-code',supervisorId:'s',executorId:'e'});
    // pid 1 belongs to the system, so signalling it is refused (EPERM), which says nothing about the watcher.
    save(path.join(claude,'daemon-state.json'),{phase:'watching',pid:1,updatedAt:new Date(Date.now()-15*MIN).toISOString()});
    assert.equal(health.outageOf(claude).kind,undefined);
    save(path.join(codex,'binding.json'),{platform:'codex',supervisorId:'s',executorId:'e'});
    save(path.join(codex,'daemon-state.json'),{phase:'watching',updatedAt:new Date(Date.now()-15*MIN).toISOString()});
    const outage=health.outageOf(codex);
    assert.equal(outage.kind,undefined);assert.equal(outage.processUnknown,true);
  });
}
