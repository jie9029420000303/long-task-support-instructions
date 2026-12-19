'use strict';
// V7 group 25 across lanes (Jay 2026-12-19). The integrating watcher (the main lane's native-watch.cjs) judges every
// lane's pending event from that lane's own record (the supervisorWake its watcher writes in daemon-state.json) and that
// lane's run directory, and stall.cjs decides from it whether the whole task has stopped. test_v4_stall_unanswered.cjs
// takes one lane; these take several, through the real Codex watcher where the path matters. Each test says why the
// behaviour matters to a run: a missed notice leaves a stopped task unseen, a false or repeated one teaches Jay to ignore
// them.
// - A lane's second wake its supervisor leaves unruled is told once with the late row, and a restarted watcher does not
//   send it again.
// - Another lane's event is not judged before that lane's watcher has read the supervisor chat, nor once a ruling sits
//   in that lane's run directory.
// - The first wake of a cross-lane row left unruled is told: the lane's clock does not wake the supervisor a second time
//   while the first waits, so the row never becomes late, and counting it as work still to move kept the stopped task
//   from ever reaching Jay (verify_5b finding 13).
// - A reassigned row counts by the lane that handles it, the one whose clock wakes the supervisor about it: that lane's
//   unruled wake is told, and an event left on the row's first lane does not release it.
// - A handoff row counts the same way, by the lane it is handed to.
// - A row only the supervisor acts on (an obsolete ruling to rule again, an escalated issue with no responsible lane)
//   does not hold the notice once the supervisor leaves any event unruled: the task has one supervisor, so nothing moves it.
//   The event may sit on any lane, not only on the integrating lane or on the lane that owns the row.
// The cases came from the verifier's adversarial files (V24-V30) and run on this worktree alone. The fixture comes from
// test_v4_lane_dispositions.cjs, as in test_v4_stall_cross_lane.cjs. Every outside channel is a stand-in.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {spawn}=require('node:child_process');
const source=fs.readFileSync(path.join(__dirname,'test_v4_lane_dispositions.cjs'),'utf8');
const prefix=source.slice(0,source.indexOf("for(const platform of ['codex','claude-code']){"));
const {fixture,sharedFact,tick,waited,earlierRow,save,read,SUP,until}=new Function('require','__dirname','module','exports',
  prefix+'\nreturn {fixture,sharedFact,tick,waited,earlierRow,save,read,SUP,until};')(require,__dirname,module,exports);
const MIN=60000;
const clock=ms=>new Date(ms).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
const row=(f,key)=>read(path.join(f.task,'cross-lane-work.json'))[key];
// Only whole lines count, as when the product reads row files (pace.cjs agentRun stops at the last newline): the watcher
// appends each row with its newline, so a file just created or a row still being written is not there yet.
const lines=file=>{
  if(!fs.existsSync(file))return [];
  const text=fs.readFileSync(file,'utf8');
  return text.slice(0,text.lastIndexOf('\n')+1).split('\n').filter(Boolean).map(line=>JSON.parse(line));
};

// A stand-in for api.telegram.org.
async function telegram(t){
  const messages=[];
  const server=http.createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
    messages.push(JSON.parse(body||'{}'));res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,result:{}}));});});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return {messages,url:'http://127.0.0.1:'+server.address().port};
}
// User-level settings pointing at stand-ins only.
async function channels(t,home){
  const bot=await telegram(t),config=save(path.join(home,'notify.json'),{telegram:{keychainService:'qa.telegram',keychainAccount:'qa',chatId:'4242'},stallNotifyThread:'veda-background'});
  const values={LONG_TASK_NOTIFY_CONFIG:config,LONG_TASK_TELEGRAM_TOKEN:'123:qa-token',LONG_TASK_TELEGRAM_API:bot.url,LONG_TASK_NOTIFY_RETRY_MS:'10',LONG_TASK_NOTIFY_DISABLE:undefined};
  const old=Object.fromEntries(Object.keys(values).map(key=>[key,process.env[key]]));
  for(const [key,value] of Object.entries(values))if(value===undefined)delete process.env[key];else process.env[key]=value;
  t.after(()=>{for(const [key,value] of Object.entries(old))if(value===undefined)delete process.env[key];else process.env[key]=value;});
  return {bot,config,values};
}
const RULING={reply:'整合線與 WEB 知悉。OPS 在自己的環境補驗 A。',disposition:'reply',
  laneDispositions:[{lane:'WEB',action:'acknowledge'},{lane:'main',action:'acknowledge'},{lane:'OPS',action:'reverify',instruction:'在 OPS 環境補驗 A 並附實測原件'}]};
// The lane's own clock wakes the supervisor (instructions.cjs overdue through supervisor-clock).
async function wake(platform,f,lane,key,misses){
  if(misses===1)waited(f,lane,31);else earlierRow(f,key,31);
  const notice=await tick(platform,f,lane);
  assert.equal(notice?.misses,misses);assert.equal(row(f,key).overdue.misses,misses);
  return notice;
}
// A shared review ruled per lane: WEB and main confirm theirs, OPS leaves its reverify row open through wakes wakes.
async function stalled(t,platform,{wakes=2}={}){
  const f=fixture(t,platform),event=sharedFact(f);
  f.ok(f.decide('main',RULING).result);await f.apply(event,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=RULING.laneDispositions.length});
  const mine=lane=>f.rows().find(r=>r.lane===lane&&r.state!=='closed');
  for(const lane of ['WEB','main'])f.ok(f.receipt(lane,{key:mine(lane).key,operation:'receive'}));
  const ops=mine('OPS');
  for(let n=1;n<=wakes;n++)await wake(platform,f,'OPS',ops.key,n);
  return {f,ops,stall:f.mod('stall')};
}
// Every lane quiet since at, nothing pending or queued.
function quiet(f,at,main=f.state(f.task),extra={}){
  for(const [lane,run] of Object.entries(f.runs)){
    const s=lane==='main'?main:f.state(run);
    Object.assign(s,{phase:'watching',pending:null,inflight:null,eventQueue:[],openTools:{},checkedWait:null,
      lastExecutorActivityAt:at,lastSubagentActivityAt:0,lastProcessActivityAt:0},lane==='main'?extra:{});
    save(path.join(run,'daemon-state.json'),s);
  }
  return main;
}
function patchState(f,lane,main,fields){
  if(lane==='main'){const old=Object.fromEntries(Object.keys(fields).map(key=>[key,main[key]]));Object.assign(main,fields);return ()=>Object.assign(main,old);}
  const file=path.join(f.runs[lane],'daemon-state.json'),before=fs.readFileSync(file);save(file,{...read(file),...fields});return ()=>fs.writeFileSync(file,before);
}
// The real watchers, started as a run starts them, with every outside channel a stand-in.
function e2eFixtureEnv(f,ch,extra={}){
  const env={...f.env(null),...ch.values,...extra};
  for(const [key,value] of Object.entries(env))if(value===undefined)delete env[key];
  delete env.LONG_TASK_NOTIFY_DISABLE;
  return env;
}
// The integrating watcher (main's native-watch.cjs) over a task whose OPS lane holds event, the wake its clock sent,
// with opsWake as the OPS watcher recorded its delivery, reminders and reads of the supervisor chat.
async function integratingWatcher(t,f,ops,opsWake,{event='progress-wake-2',misses=2,age=11}={}){
  earlierRow(f,ops.key,age);
  const now=Date.now();
  quiet(f,now-20*MIN,f.state(f.task),{lastProgressReviewAt:now,lastRealEventAt:now});
  patchState(f,'OPS',null,{pending:{id:event,kind:'progress_review',reasons:['instruction_overdue'],instructionOverdue:{misses}},
    phase:'awaiting_decision',supervisorWake:{[event]:opsWake}});
  const run=f.task,ch=await channels(t,f.home),mock=path.join(f.home,'mock.json'),sent=path.join(f.home,'sent-e2e.json');
  const env=e2eFixtureEnv(f,ch,{CODEX_APP_TOOLS_SERVER_PATH:path.join(__dirname,'mock-codex-app-server.cjs'),MOCK_CODEX_FIXTURE:mock,MOCK_CODEX_SENT:sent,
    CODEX_SUPERVISOR_DECISION_POLL_MS:'100',CODEX_WATCH_IDLE_SLEEP_MS:'150',LONG_TASK_DISPATCH_HOLD_MS:'0'});
  const calls=()=>fs.existsSync(sent+'.args.json')?read(sent+'.args.json'):[];
  const veda=()=>calls().filter(c=>c.threadId==='veda-background');
  const tools=()=>fs.existsSync(sent+'.tools')?fs.readFileSync(sent+'.tools','utf8').split('\n').filter(Boolean).length:0;
  async function once(done){
    let out='';const child=spawn(process.execPath,[path.join(f.scripts,'native-watch.cjs'),run],{cwd:run,stdio:['ignore','pipe','pipe'],env});
    for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>out+=chunk);
    try{await until(()=>done()||child.exitCode!==null,()=>out+'\n'+JSON.stringify(calls().map(c=>[c.threadId,String(c.prompt).slice(0,60)])),25000);}
    finally{if(child.exitCode===null&&!child.signalCode)child.kill('SIGTERM');await until(()=>child.exitCode!==null||child.signalCode,()=>out);}
    return out;
  }
  return {run,ch,veda,tools,once,now};
}

test('codex (real native-watch): a lane\'s second wake its supervisor leaves unruled is told once with the late row, from that lane\'s own record, and a restarted watcher does not send it again',async t=>{
  const {f,ops}=await stalled(t,'codex');
  const now=Date.now();
  // The OPS watcher delivered the second wake 15 minutes ago, sent the reminder 14 minutes ago, and has read the chat since.
  const w=await integratingWatcher(t,f,ops,{deliveredAt:now-15*MIN,wakeSentAt:now-14*MIN,assistantMarker:null,activityMarker:'["t",1,"m"]',seenMarker:'["t",1,"m"]'});
  const out1=await w.once(()=>w.veda().length>=1);
  assert.equal(w.veda().length,1,out1);
  const body=w.veda()[0].prompt;
  assert.ok(body.startsWith('【開發任務停住，跨線待辦逾時沒人處理】'),body);
  assert.ok(body.includes('剩下的跨線待辦已逾時叫醒監督兩次，接手線仍未登記收到，也有事件送給監督後沒有裁決。'),body);
  assert.ok(body.includes('1. OPS 線的事件 progress-wake-2\n從 '+clock(now-15*MIN)+' 開始等監督裁決\n原因：監督沒有回應。叫醒與補訊都已送出，從 '+clock(now-14*MIN)+' 起沒有看到監督有新的動作，也沒有收到裁決'),body);
  assert.ok(body.endsWith('跨線待辦與事件怎麼處理由監督決定，Jay 可以到上面的監督對話查看。'),body);
  assert.equal(w.ch.bot.messages.length,0,'Codex reaches Veda\'s background thread, not the bot');
  const s=f.state(w.run);
  assert.deepEqual([...s.stallNotice.told].sort(),['cross-lane:'+ops.key,'unanswered:OPS/progress-wake-2'].sort());
  assert.deepEqual(lines(path.join(w.run,'stall-notices.jsonl')).map(e=>e.waits),[[{key:'OPS/progress-wake-2',why:'no_response'}]]);
  const before=w.tools();
  const out2=await w.once(()=>w.tools()-before>=40);
  assert.equal(w.veda().length,1,'restart: not sent again\n'+out2);
});

test('codex (real native-watch): another lane\'s event is not told before that lane\'s watcher has read the supervisor chat, nor once a ruling sits in that lane\'s run directory',async t=>{
  for(const variant of ['unread','ruled']){
    const {f,ops}=await stalled(t,'codex');
    const now=Date.now();
    const wake={deliveredAt:now-15*MIN,wakeSentAt:now-14*MIN,assistantMarker:null,activityMarker:'["t",1,"m"]',...(variant==='ruled'?{seenMarker:'["t",1,"m"]'}:{})};
    if(variant==='ruled')save(path.join(f.runs.OPS,'committed-decision-progress-wake-2.json'),{eventId:'progress-wake-2'});
    const w=await integratingWatcher(t,f,ops,wake);
    const out=await w.once(()=>w.tools()>=60||w.veda().length>0);
    assert.equal(w.veda().length,0,variant+': nothing told\n'+out);
    assert.equal(lines(path.join(w.run,'stall-notices.jsonl')).length,0,variant);
  }
});

// The supervisor never rules the FIRST wake of a cross-lane row, so the lane's clock stops and the row never reaches its
// second wake. The row stays open at one wake, and stall.cjs check() used to read every open row that was not late as
// movement before it looked at any lane, so this stopped task never reached Jay.
test('codex: the first wake of a cross-lane row left unruled is told, since that row never reaches a second wake',async t=>{
  const {f,ops,stall}=await stalled(t,'codex',{wakes:1});
  const binding=f.binding(f.task),state=quiet(f,Date.now()-90*MIN);
  patchState(f,'OPS',state,{pending:{id:'progress-wake-1',kind:'progress_review',reasons:['instruction_overdue'],instructionOverdue:{misses:1}},phase:'awaiting_decision'});
  earlierRow(f,ops.key,120);
  assert.equal(row(f,ops.key).overdue.misses,1,'one wake, and no second while the first waits');
  const now=Date.now(),asked=[];
  const named=({event,lane})=>{asked.push(lane.id+'/'+event.id);return lane.id==='OPS'&&event.id==='progress-wake-1'?{since:now-100*MIN,why:'no_response',at:now-99*MIN,reminded:true}:null;};
  const found=stall.check(f.task,binding,state,{now,unanswered:named});
  assert.deepEqual(asked,['OPS/progress-wake-1'],'only the pending event is asked about');
  assert.deepEqual(found?.waits?.map(item=>[item.key,item.why]),[['OPS/progress-wake-1','no_response']],'the unruled first wake is told');
  assert.deepEqual(found.crossLane,[],'the row is not late: only the event is told');
  assert.equal(stall.check(f.task,binding,state,{now,unanswered:()=>null}),null,'a first wake the watcher does not name still holds the notice');
});

test('codex (real native-watch): the first wake of a cross-lane row its supervisor leaves unruled well over ten minutes reaches Jay once',async t=>{
  const {f,ops}=await stalled(t,'codex',{wakes:1});
  const now=Date.now();
  const w=await integratingWatcher(t,f,ops,{deliveredAt:now-100*MIN,wakeSentAt:now-99*MIN,assistantMarker:null,activityMarker:'["t",1,"m"]',seenMarker:'["t",1,"m"]'},
    {event:'progress-wake-1',misses:1,age:120});
  const out=await w.once(()=>w.tools()>=80||w.veda().length>0);
  assert.equal(w.veda().length,1,'Jay is told\n'+out);
  assert.ok(w.veda()[0].prompt.includes('1. OPS 線的事件 progress-wake-1\n從 '+clock(now-100*MIN)+' 開始等監督裁決'),w.veda()[0].prompt);
});

// A row the supervisor reassigns (R6L-8) keeps its first lane and is the new lane's to confirm, so the new lane's clock
// wakes the supervisor about it and that lane's later wakes queue behind an unruled one. Reading the row by its first lane
// would keep the stopped task from Jay, and would let an event left on the first lane release a row the new lane's clock
// still wakes the supervisor about.
test('codex: a reassigned row counts by the lane that handles it, so that lane\'s unruled wake is told and an event left on the row\'s first lane does not release it',async t=>{
  const {f,ops,stall}=await stalled(t,'codex',{wakes:0});
  f.ok(f.receipt('main',{operation:'dispose',replaces:ops.key,reason:'OPS 沒有回應',action:'reverify',instruction:'在 WEB 環境補驗 A',assignee:'WEB'},SUP));
  const moved=f.rows().find(r=>r.replaces===ops.key);
  assert.deepEqual([moved.lane,moved.owner,moved.state],['OPS','WEB','assigned'],'the reassigned row keeps lane OPS and is WEB\'s to confirm');
  await wake('codex',f,'WEB',moved.key,1);
  earlierRow(f,moved.key,120);
  const binding=f.binding(f.task),state=quiet(f,Date.now()-90*MIN),now=Date.now();
  const pending=id=>({pending:{id,kind:'progress_review',reasons:['instruction_overdue'],instructionOverdue:{misses:1}},phase:'awaiting_decision'});
  const name=(laneId,eventId)=>({event,lane})=>lane.id===laneId&&event.id===eventId?{since:now-100*MIN,why:'no_response',at:now-99*MIN,reminded:true}:null;
  const undo=patchState(f,'WEB',state,pending('progress-wake-1'));
  const found=stall.check(f.task,binding,state,{now,unanswered:name('WEB','progress-wake-1')});
  assert.deepEqual(found?.waits?.map(item=>item.key),['WEB/progress-wake-1'],'the handling lane\'s unruled wake is told');
  undo();
  patchState(f,'OPS',state,pending('other-1'));
  assert.equal(stall.check(f.task,binding,state,{now,unanswered:name('OPS','other-1')}),null,'WEB\'s clock still wakes the supervisor about the row: the task is not stopped behind OPS');
});

// The verifier's round 6 (V28, V29a-c), moved here in round 7.
const named=(now,laneId,eventId)=>({event,lane})=>lane.id===laneId&&event.id===eventId?{since:now-100*MIN,why:'no_response',at:now-99*MIN,reminded:true}:null;
const unruledEvent=id=>({pending:{id,kind:'progress_review',reasons:['instruction_overdue'],instructionOverdue:{misses:1}},phase:'awaiting_decision'});
function setRow(f,key,fields){const file=path.join(f.task,'cross-lane-work.json'),rows=read(file);rows[key]={...rows[key],...fields};save(file,rows);}

// A handoff row has sender and owner and no lane. The lane it is handed to confirms it and its clock wakes the supervisor
// about it: reading the row by row.lane would never release it, and by its sender would release it too early.
test('codex: a handoff row counts by the lane it is handed to, so that lane\'s unruled wake is told and an event left on the sending lane does not release it',async t=>{
  const {f,ops,stall}=await stalled(t,'codex',{wakes:0});
  setRow(f,ops.key,{state:'closed'});
  const evidence=save(path.join(f.task,'handoff-proof.json'),{built:'candidate B'});
  const handoff=f.ok(f.receipt('main',{operation:'handoff',owner:'WEB',criterionId:'B',commit:'abc1234',reason:'WEB 驗 B 的整合候選',evidence:[evidence]},SUP));
  const r=row(f,handoff.key);
  assert.deepEqual([r.handoff,r.lane,r.sender,r.owner,r.state],[true,undefined,'main','WEB','assigned'],'a handoff row has sender and owner and no lane');
  await wake('codex',f,'WEB',handoff.key,1);
  earlierRow(f,handoff.key,120);
  const binding=f.binding(f.task),state=quiet(f,Date.now()-90*MIN),now=Date.now();
  const undo=patchState(f,'WEB',state,unruledEvent('progress-wake-1'));
  const found=stall.check(f.task,binding,state,{now,unanswered:named(now,'WEB','progress-wake-1')});
  assert.deepEqual(found?.waits?.map(item=>item.key),['WEB/progress-wake-1'],'WEB holds the unruled wake about the handoff: told');
  undo();
  patchState(f,'main',state,unruledEvent('other-1'));
  assert.equal(stall.check(f.task,binding,state,{now,unanswered:named(now,'main','other-1')}),null,'an event left on the sending lane does not release a row WEB\'s clock still wakes the supervisor about');
});

// The same stopped task in the next three: every lane quiet for 90 minutes, an event on the integrating lane the
// supervisor leaves unruled. The task has one supervisor (lanes.cjs), so a row only it can move does not move either.
async function mainUnruled(t,opsRow){
  const {f,ops,stall}=await stalled(t,'codex',{wakes:0});
  opsRow(f,ops);
  const binding=f.binding(f.task),state=quiet(f,Date.now()-90*MIN),now=Date.now();
  patchState(f,'main',state,unruledEvent('main-review-1'));
  return stall.check(f.task,binding,state,{now,unanswered:named(now,'main','main-review-1')});
}
test('codex: with no open cross-lane row, an event the supervisor leaves unruled on the integrating lane is told (the case the next two build on)',async t=>{
  const found=await mainUnruled(t,(f,ops)=>setRow(f,ops.key,{state:'closed'}));
  assert.deepEqual(found?.waits?.map(item=>item.key),['main/main-review-1']);
});
test('codex: an obsolete ruling waiting for the supervisor to rule it again does not hold the notice once the supervisor leaves an event unruled, since only that supervisor can move it',async t=>{
  const found=await mainUnruled(t,(f,ops)=>setRow(f,ops.key,{state:'needsSupervisor',obsolete:true,obsoleteReason:'條文或主責線改變'}));
  assert.deepEqual(found?.waits?.map(item=>item.key),['main/main-review-1'],'the row waits on the supervisor that leaves main-review-1 unruled, and OPS has no clock wake about it');
});
test('codex: an escalated issue with no responsible lane does not hold the notice once the supervisor leaves an event unruled, since only that supervisor can move it',async t=>{
  const found=await mainUnruled(t,(f,ops)=>{setRow(f,ops.key,{state:'closed'});
    setRow(f,'verify-issue-1',{key:'verify-issue-1',criterionId:'A',state:'needsSupervisor',owner:null,input:'x',expected:'y',actual:'z',affected:[],evidence:[],cases:[],
      updates:[{key:'u1',operation:'escalate',impact:'purpose',authority:'驗收契約'}],createdAt:new Date().toISOString()});});
  assert.deepEqual(found?.waits?.map(item=>item.key),['main/main-review-1'],'an escalated row waits on the supervisor, and no lane holds it');
});
// The verifier's round 7 (V30): the unruled event sits on WEB, a lane that owns neither row. Reading the two rows by
// their owner (round 6) or by the integrating lane alone would still count them as work to move and keep the stopped task
// from Jay, though only the one supervisor can move either.
test('codex: rows only the supervisor moves do not hold the notice once an event on another lane (WEB) is named, since the task has one supervisor',async t=>{
  const {f,ops,stall}=await stalled(t,'codex',{wakes:0});
  setRow(f,ops.key,{state:'needsSupervisor',obsolete:true,obsoleteReason:'條文或主責線改變'});
  setRow(f,'verify-issue-1',{key:'verify-issue-1',criterionId:'A',state:'needsSupervisor',owner:null,input:'x',expected:'y',actual:'z',affected:[],evidence:[],cases:[],
    updates:[{key:'u1',operation:'escalate',impact:'purpose',authority:'驗收契約'}],createdAt:new Date().toISOString()});
  const binding=f.binding(f.task),state=quiet(f,Date.now()-90*MIN),now=Date.now();
  patchState(f,'WEB',state,unruledEvent('web-review-1'));
  const found=stall.check(f.task,binding,state,{now,unanswered:named(now,'WEB','web-review-1')});
  assert.deepEqual(found?.waits?.map(item=>item.key),['WEB/web-review-1'],'the obsolete ruling OPS owns and the escalated issue both wait on the one supervisor, which leaves web-review-1 unruled');
});
// Claude Code passes no unanswered (no group 25 there yet), so no event is ever named and nothing above may change for it:
// a row waiting for the supervisor still counts as work to move, as before round 7.
test('claude-code: with no event named, a row waiting for the supervisor still holds the notice of a late row, as before',async t=>{
  const {f,ops,stall}=await stalled(t,'claude-code');earlierRow(f,ops.key,11);
  const binding=f.binding(f.task),state=quiet(f,Date.now()-20*MIN);
  assert.deepEqual(stall.check(f.task,binding,state)?.crossLane?.map(item=>item.key),[ops.key],'the late row alone is told');
  setRow(f,'verify-issue-1',{key:'verify-issue-1',criterionId:'A',state:'needsSupervisor',owner:null,input:'x',expected:'y',actual:'z',affected:[],evidence:[],cases:[],
    updates:[{key:'u1',operation:'escalate',impact:'purpose',authority:'驗收契約'}],createdAt:new Date().toISOString()});
  assert.equal(stall.check(f.task,binding,state),null,'a row waiting for the supervisor holds it while no event is named');
});
