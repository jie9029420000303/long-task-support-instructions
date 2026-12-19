'use strict';
// Group 23's independent verification (2026-12-19), kept as regression tests: each test states what Jay's spec for the
// skill's error log asks. Every one failed on the 12:47 snapshot and passes since the second round of fixes. Isolated
// like test_v4_skill_issues.cjs: temp runs, a stand-in Telegram and the mock App (with its optional missingThreads and
// MOCK_CODEX_CALLS). Nothing real is reached.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {dir,issues,save,read,iso,MIN,delay,until,pushes,fixture,app,watch}=require('./fixtures/v23v-fixture.cjs');

test('V23 finding: an unknown field inside an error, a suggestion, an incident or the closing statement is refused, not dropped',async t=>{
  // Each case on a fresh run, so one accepted input cannot change how the next is judged. Suggestions need a
  // knowledge-recovery case and are left to reading the code (checkSuggestion returns only its known fields).
  const cases=[
    // incident (singular) for incidents: the link to the recovered incident would silently disappear.
    ['errors[].incident',f=>({errors:[{...f.error(),incident:['watch-outage-a']}]})],
    ['incidents[].note',()=>({incidents:[{id:'watch-outage-a',reason:'App 更新',note:'x'}]})],
    ['closing.stalledMinutes',()=>({closing:{stalled:false,keys:[],stalledMinutes:0}})],
  ];
  const dropped=[];
  for(const [name,input] of cases){
    const f=await fixture(t);
    f.incidents([f.incident('watch-outage-a',{pendingAt:iso(f.base-29*MIN),closedAt:iso(f.base-20*MIN)})]);
    const file=path.join(f.run,'skill-issues.json');
    let outcome;try{issues.register(f.run,input(f));outcome='accepted, ledger written: '+fs.existsSync(file);}catch(error){outcome='refused: '+error.message;}
    t.diagnostic(name+' -> '+outcome);
    if(!/^refused: .*不認得/.test(outcome))dropped.push(name);
  }
  assert.deepEqual(dropped,[],'unknown inner fields accepted and dropped: '+dropped.join(', '));
});

test('V23 finding: a refusal names the missing fields of every error in the input, not only the first',async t=>{
  const f=await fixture(t);
  const {fixedAt,...first}=f.error(),{fix,...second}=f.error({key:'dashboard-stale'});
  let message='';try{issues.register(f.run,{errors:[first,second]});}catch(error){message=error.message;}
  assert.match(message,/watch-crash 缺少：排除時間（fixedAt）/);
  assert.match(message,/dashboard-stale 缺少：排除方式（fix）/,'the second error is named in the same refusal: '+message);
});

test('V23 finding: a resend that is read back in the same round does not push Jay that it was not delivered',async t=>{
  const f=await fixture(t);
  issues.register(f.run,{errors:[f.error()]});
  // The first send is never read back and is proven lost; the resend is read back at once.
  const io={sent:[],send:async(thread,prompt)=>{io.sent.push(prompt);},confirmed:async()=>io.sent.length>=2,lost:async()=>true};
  await issues.relay(f.run,f.binding,io);
  await issues.relay(f.run,f.binding,io);
  assert.equal(io.sent.length,2);
  assert.ok(f.item('error','watch-crash').delivery.receivedAt,'the resend was received');
  assert.deepEqual(pushes(f.bot).map(item=>item.text),[],'Jay is told it did not get through although it just did');
});

test('V23 finding: a send whose call failed but whose message is read back does not push Jay that it could not be sent',async t=>{
  const f=await fixture(t);
  issues.register(f.run,{errors:[f.error()]});
  // A timeout after the App took the message in: the call fails, the read-back finds the marker.
  const io={sent:[],send:async(thread,prompt)=>{io.sent.push(prompt);throw Error('send_message_to_thread timed out after 20000ms');},
    confirmed:async()=>io.sent.length>=1,lost:async()=>false};
  await issues.relay(f.run,f.binding,io);
  assert.ok(f.item('error','watch-crash').delivery.receivedAt,'it was read back');
  assert.deepEqual(pushes(f.bot).map(item=>item.text),[],'Jay is told it could not be sent although it was received');
});

test('V23 finding: one registration whose resend also fails is counted once in Jay\'s push',async t=>{
  const f=await fixture(t);
  issues.register(f.run,{errors:[f.error()]});
  const io={sent:[],send:async(thread,prompt)=>{if(io.sent.length)throw Error('App 工具請求失敗');io.sent.push(prompt);},confirmed:async()=>false,lost:async()=>true};
  await issues.relay(f.run,f.binding,io);
  await issues.relay(f.run,f.binding,io);
  assert.equal(pushes(f.bot).length,1);
  assert.match(pushes(f.bot)[0].text,/有 1 筆登記還沒送到/,pushes(f.bot)[0].text);
});

test('V23 finding: while the run goes on, status says so when the push to Jay did not go out',async t=>{
  const f=await fixture(t,{log:null});
  save(f.config,{});   // neither the log conversation nor the Telegram settings
  issues.register(f.run,{errors:[f.error()]});
  await issues.relay(f.run,f.binding,app());
  const shown=issues.status(f.run,f.binding).skillIssues;
  assert.equal(shown.undelivered[0].told.ok,false,'the field records the failed push');
  assert.match(shown.next,/推播.{0,12}沒送出|沒有送出|推播失敗/,'the sentence the supervisor reads: '+shown.next);
});

test('V23 finding: a version that cannot be read says why instead of undefined',async t=>{
  const f=await fixture(t,{binding:{platform:'claude-code'}});
  issues.register(f.run,{errors:[f.error()]});
  const text=issues.message(f.item('error','watch-crash'));
  assert.doesNotMatch(text,/undefined/,text.split('\n').find(line=>line.startsWith('登記時已安裝的技能版本'))||text);
});

// The watcher reads and sends to the log conversation with the same rpc it uses for the executor. A failed call there
// marks the App as failing (appFailing), and only a successful read of the executor clears it (appOk). While the
// supervisor reviews an event the watcher does not read the executor, so the mark stays and watch-health reports the
// executor unreadable: a V4 incident, and in a real run a push to Jay, about a watch that works.
test('V23 finding: a log conversation the App cannot reach does not make the watch report the executor unreadable',async t=>{
  const f=await fixture(t,{log:'log-missing-'+crypto.randomUUID()});
  issues.register(f.run,{errors:[f.error()]});
  save(path.join(f.run,'daemon-state.json'),{...read(path.join(f.run,'daemon-state.json')),phase:'awaiting_decision',
    pending:{id:'ev1',kind:'question',text:'q',at:iso(Date.now())}});
  const w=watch(f,{missingThreads:[f.log]});
  await until(()=>f.item('error','watch-crash').delivery.sendError,w.output);
  await until(()=>w.calls().filter(call=>call.name==='read_thread'&&call.threadId===f.log).length>=2,w.output);
  const health=w.daemon().appHealth||{};
  const executorReads=w.calls().filter(call=>call.name==='read_thread'&&call.threadId===f.executorId).length;
  // What watch-health would see now, with its threshold shortened for the test.
  const old=process.env.LONG_TASK_OUTAGE_MS;process.env.LONG_TASK_OUTAGE_MS='1';
  let outage;try{await delay(20);outage=require(path.join(dir,'watch-health.cjs')).outageOf(f.run);}finally{if(old===undefined)delete process.env.LONG_TASK_OUTAGE_MS;else process.env.LONG_TASK_OUTAGE_MS=old;}
  t.diagnostic('appHealth='+JSON.stringify(health)+' executorReads='+executorReads+' outage.kind='+outage?.kind+' detail='+outage?.detail);
  assert.equal(health.failingSince,undefined,'the log conversation failing is not the App failing to read the executor: '+JSON.stringify(health));
  assert.notEqual(outage?.kind,'read_failing','watch-health would report the executor unreadable: '+outage?.detail);
});

// The same, end to end: while the supervisor reviewed, the mark stayed, watch-health opened an outage, a V4 incident
// was put to the supervisor and Jay got 「開發任務中止」 for a watch that read the executor fine. Since the fix the
// watcher keeps trying the log conversation during the review and none of that follows.
test('V23 finding: while the supervisor reviews an event, a failing log conversation leads to no outage push to Jay and no watch incident',async t=>{
  const f=await fixture(t,{log:'log-missing-'+crypto.randomUUID()});
  issues.register(f.run,{errors:[f.error()]});
  save(path.join(f.run,'daemon-state.json'),{...read(path.join(f.run,'daemon-state.json')),phase:'awaiting_decision',
    pending:{id:'ev1',kind:'question',text:'q',at:iso(Date.now())}});
  const w=watch(f,{missingThreads:[f.log]});
  await until(()=>f.item('error','watch-crash').delivery.sendError,w.output);
  const logCalls=()=>w.calls().filter(call=>call.threadId===f.log).length,before=logCalls();
  await delay(2500);
  t.diagnostic('after 2.5 s: failingSince '+w.daemon().appHealth?.failingSince+', log-thread calls '+before+' -> '+logCalls());
  assert.ok(logCalls()>before,'the watcher kept reading the log conversation while the supervisor reviewed');
  assert.equal(w.daemon().appHealth?.failingSince,undefined,'the log conversation failing is not the App failing to read the executor');
  const old=process.env.LONG_TASK_OUTAGE_MS;process.env.LONG_TASK_OUTAGE_MS='1000';
  let result;try{result=await require(path.join(dir,'watch-health.cjs')).check(f.run);}finally{if(old===undefined)delete process.env.LONG_TASK_OUTAGE_MS;else process.env.LONG_TASK_OUTAGE_MS=old;}
  const outagePushes=f.bot.messages.filter(item=>String(item.text).startsWith('【開發任務中止'));
  const file=path.join(f.run,'watch-incidents.json'),events=fs.existsSync(file)?read(file).events:[];
  t.diagnostic('check='+JSON.stringify(result)+' pushes='+JSON.stringify(outagePushes.map(item=>item.text))+' incidents='+JSON.stringify(events.map(({id,kind,pendingAt,detail})=>({id,kind,pendingAt,detail}))));
  assert.equal(outagePushes.length,0,'Jay is not told the watch cannot read the executor');
  assert.equal(events.filter(event=>event.pendingAt).length,0,'no incident is put to the supervisor');
});
