'use strict';
// Group 23's independent verification (2026-12-19), kept as tests: behaviour of the skill's error log that
// test_v4_skill_issues.cjs does not pin. Each of the first ones caught one of the checker's seven deliberate breakages
// of skill-issues.cjs that the group's own tests let through (who may register, the lock, evidence through a link, the
// key format, a test run kept from the user's notify.json, markers that tell tasks apart, a changed log conversation).
// The pins for evidence order and time zones and for a failing read-back follow the second round of fixes. Isolated
// like test_v4_skill_issues.cjs.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {dir,issues,save,read,sha,iso,MIN,delay,pushes,fixture,app}=require('./fixtures/v23v-fixture.cjs');
const listing=root=>{const out=[];const walk=d=>{for(const name of fs.readdirSync(d).sort()){const file=path.join(d,name);out.push(path.relative(root,file));if(fs.statSync(file).isDirectory())walk(file);}};walk(root);return out;};

test('pin: field checks the group 23 tests do not cover, and a refusal through the command writes nothing in the run',async t=>{
  const f=await fixture(t);
  const before=listing(f.run);
  const refuse=(input,pattern)=>{const done=f.register(input);assert.notEqual(done.status,0,JSON.stringify(input));assert.match(done.stderr,pattern);assert.deepEqual(listing(f.run),before,'nothing written');};
  refuse({errors:[f.error({stalledMinutes:'20'})]},/卡住多久（stalledMinutes）寫 0 以上的分鐘數/);
  refuse({errors:[f.error({stalledMinutes:-1})]},/寫 0 以上的分鐘數/);
  refuse({errors:[f.error({skillFiles:'native-watch.cjs'})]},/寫成文字陣列/);
  refuse({errors:[f.error({symptom:'   '})]},/缺少：現象（symptom）/);
  refuse({errors:[f.error({occurredAt:'2026-12-19 09:00'})]},/含時區的 ISO 時間/);
  refuse({errors:[f.error({fixedAt:'2026-12-19T09:25:00'})]},/含時區的 ISO 時間/);
  refuse({errors:[f.error({evidence:{path:f.evidence,sha256:sha(f.evidence)}})]},/寫成陣列/);
  refuse({errors:[f.error({key:'錯誤一'})]},/key 只用英數字/);
  // Evidence through a link inside the root that reaches a file outside, and a folder.
  const outside=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'lt23v-out-'));t.after(()=>fs.rmSync(outside,{recursive:true,force:true}));
  const secret=save(path.join(outside,'secret.txt'),'x\n'),link=path.join(f.root,'link.txt');fs.symlinkSync(secret,link);
  const before2=listing(f.run);
  assert.throws(()=>issues.register(f.run,{errors:[f.error({evidence:[{path:link,sha256:sha(secret)}]})]}),/不存在或不在本案允許的根目錄內/);
  assert.throws(()=>issues.register(f.run,{errors:[f.error({evidence:[{path:f.root,sha256:'0'.repeat(64)}]})]}),/不存在或不在本案允許的根目錄內/);
  assert.deepEqual(listing(f.run),before2);
});

test('pin: the supervisor\'s or the executor\'s subagents are refused; a caller without a thread id is let through as supervisorOnly does',async t=>{
  const f=await fixture(t);
  const sub=f.register({errors:[f.error()]},crypto.randomUUID(),{CODEX_SESSION_ID:f.supervisorId});
  assert.notEqual(sub.status,0);assert.match(sub.stderr,/子代理不能登記技能錯誤/);
  const execSub=f.register({errors:[f.error()]},crypto.randomUUID(),{CODEX_SESSION_ID:f.executorId});
  assert.notEqual(execSub.status,0);
  assert.equal(fs.existsSync(path.join(f.run,'skill-issues.json')),false);
  const nobody=f.register({errors:[f.error()]},undefined);
  t.diagnostic('no CODEX_THREAD_ID: status '+nobody.status+' '+(nobody.stdout||nobody.stderr).slice(0,120));
  assert.equal(nobody.status,0,'existing supervisorOnly lets a caller without a thread id through');
});

test('pin: parallel registrations from separate processes all land, under the lock',async t=>{
  const f=await fixture(t);
  const N=8,inputs=[...Array(N).keys()].map(i=>save(path.join(f.root,'p'+i+'.json'),{errors:[f.error({key:'parallel-'+i})]}));
  const env={...process.env,CODEX_THREAD_ID:f.supervisorId};delete env.NODE_TEST_CONTEXT;
  const runs=inputs.map(file=>new Promise(resolve=>{const child=spawn(process.execPath,[path.join(dir,'supervise.cjs'),'skill-issue',f.run,file],{env});
    let err='';child.stderr.on('data',c=>err+=c);child.on('exit',code=>resolve({code,err}));}));
  const results=await Promise.all(runs);
  assert.deepEqual(results.map(r=>r.code),Array(N).fill(0),results.map(r=>r.err).join('\n'));
  assert.deepEqual(f.ledger().items.map(item=>item.key).sort(),[...Array(N).keys()].map(i=>'parallel-'+i).sort());
});

test('pin: a lane\'s run path registers into the task, and only the task\'s run is named',async t=>{
  const f=await fixture(t);
  const laneRun=path.join(f.root,'lane-web');fs.mkdirSync(laneRun);
  save(path.join(laneRun,'binding.json'),{...f.binding,lane:{id:'WEB',task:f.run}});
  issues.register(laneRun,{errors:[f.error()]});
  assert.equal(fs.existsSync(path.join(laneRun,'skill-issues.json')),false);
  assert.equal(f.item('error','watch-crash').attached.run,f.run);
  assert.equal(await issues.relay(laneRun,{...f.binding,lane:{id:'WEB',task:f.run}},app()),null,'a lane does not send');
});

test('pin: the same problem written with its evidence or skill files in another order or its time in another zone is the same registration',async t=>{
  const f=await fixture(t),io=app();
  const second=save(path.join(f.root,'second.txt'),'b\n');
  const both=[{path:f.evidence,sha256:sha(f.evidence)},{path:second,sha256:sha(second)}],files=['native-watch.cjs','skill-issues.cjs'];
  issues.register(f.run,{errors:[f.error({evidence:both,skillFiles:files})]});
  await issues.relay(f.run,f.binding,io);
  const swapped=issues.register(f.run,{errors:[f.error({evidence:[...both].reverse(),skillFiles:[...files].reverse()})]});
  const zone=new Date(Date.parse(f.error().occurredAt)+8*3600000).toISOString().replace('Z','+08:00');
  const rezoned=issues.register(f.run,{errors:[f.error({evidence:[...both].reverse(),skillFiles:[...files].reverse(),occurredAt:zone})]});
  t.diagnostic('swapped: '+JSON.stringify(swapped)+' rezoned: '+JSON.stringify(rezoned)+' revision '+f.item('error','watch-crash').revision);
  assert.deepEqual(swapped.unchanged,['error:watch-crash']);assert.deepEqual(rezoned.unchanged,['error:watch-crash']);
  assert.equal(f.item('error','watch-crash').revision,1);
  assert.deepEqual(f.item('error','watch-crash').fields.skillFiles,files,'the ledger keeps what the supervisor wrote');
  await issues.relay(f.run,f.binding,io);
  assert.equal(io.sent.length,1,'the log conversation hears of it once');
  // A real change written with the other order and zone is the next revision, and its message names only that field.
  const changed=issues.register(f.run,{errors:[f.error({evidence:[...both].reverse(),skillFiles:[...files].reverse(),occurredAt:zone,fix:'改成證明遺失才重送，並讀回確認'})]});
  assert.deepEqual(changed.updated,['error:watch-crash']);
  assert.match(issues.message(f.item('error','watch-crash')).split('\n')[0],/，這版改了排除方式$/);
  assert.deepEqual(f.item('error','watch-crash').fields.skillFiles,[...files].reverse(),'the new revision keeps its order as written');
});

test('pin: a run under the temp folder never takes the log conversation from the user-level notify.json',async t=>{
  const f=await fixture(t);
  const {setEnv}=require('./fixtures/v23v-fixture.cjs');
  save(path.join(f.env.LONG_TASK_HOME,'notify.json'),{skillIssueThread:'user-level-log-thread'});
  const restore=setEnv({LONG_TASK_NOTIFY_CONFIG:undefined});
  try{
    assert.equal(issues.target(f.run),null,'a test run reads a config only when it names one');
    issues.register(f.run,{errors:[f.error()]});
    const io=app();await issues.relay(f.run,f.binding,io);
    assert.equal(io.sent.length,0,'nothing is sent from a test run to the user-level log conversation');
  }finally{restore();}
});

test('pin: two tasks registering the same key and content get different delivery markers',async t=>{
  const f=await fixture(t);
  const other=path.join(f.root,'run-b');fs.cpSync(f.run,other,{recursive:true});
  issues.register(f.run,{errors:[f.error()]});issues.register(other,{errors:[f.error()]});
  const idOf=run=>read(path.join(run,'skill-issues.json')).items[0].delivery.id;
  assert.notEqual(idOf(f.run),idOf(other),'the log conversation tells them apart');
});

test('pin: a registration sent but not yet read back goes to the new log conversation once notify.json names another',async t=>{
  const f=await fixture(t),io=app();
  issues.register(f.run,{errors:[f.error()]});
  io.visible=false;await issues.relay(f.run,f.binding,io);
  assert.deepEqual(io.sent.map(item=>item.thread),[f.log]);
  f.configure({skillIssueThread:'log-moved'});io.visible=true;
  await issues.relay(f.run,f.binding,io);
  assert.deepEqual(io.sent.map(item=>item.thread),[f.log,'log-moved'],'sent to the conversation now named, without waiting for proof of loss at the old one');
  assert.ok(f.item('error','watch-crash').delivery.receivedAt);
});

test('pin: brief and context carry the reminder to judge a recovered watch incident, as status does',async t=>{
  const f=await fixture(t);
  f.incidents([f.incident('watch-outage-a',{pendingAt:iso(f.base-29*MIN),closedAt:iso(f.base-20*MIN)})]);
  const brief=f.cli('brief',[]);
  assert.equal(brief.status,0,brief.stderr);
  const b=JSON.parse(brief.stdout);
  const found=value=>JSON.stringify(value).includes('"unclassifiedIncidents":[{"id":"watch-outage-a"');
  t.diagnostic('brief keys with skillIssues: '+Object.entries(b).filter(([,v])=>found(v)).map(([k])=>k).join(','));
  assert.ok(found(b),'brief: '+brief.stdout.slice(0,300));
  save(path.join(f.run,'daemon-state.json'),{...read(path.join(f.run,'daemon-state.json')),phase:'awaiting_decision',pending:{id:'ev1',kind:'question',text:'q',at:iso(Date.now())}});
  const context=f.cli('context',['ev1']);
  assert.equal(context.status,0,context.stderr);
  const c=JSON.parse(context.stdout);
  t.diagnostic('context keys with skillIssues: '+Object.entries(c).filter(([,v])=>found(v)).map(([k])=>k).join(','));
  assert.ok(found(c.brief)||found(c.watch),'context');
});

test('pin: a read-back that keeps failing is written once, and status shows it and says nothing will be resent while the log conversation cannot be read',async t=>{
  const f=await fixture(t);
  issues.register(f.run,{errors:[f.error()]});
  const io={sent:[],send:async(thread,prompt)=>{io.sent.push(prompt);},confirmed:async()=>{throw Error('read_thread: thread not found');},lost:async()=>false};
  await issues.relay(f.run,f.binding,io);
  const file=path.join(f.run,'skill-issues.json'),first=f.item('error','watch-crash').delivery,written=fs.statSync(file).mtimeMs;
  await delay(20);await issues.relay(f.run,f.binding,io);
  // Each write to the run folder wakes the watcher waiting there for a decision.
  assert.equal(fs.statSync(file).mtimeMs,written,'the same read error is not written again');
  assert.match(first.readError,/thread not found/);
  const shown=issues.status(f.run,f.binding).skillIssues;
  t.diagnostic(JSON.stringify(shown.undelivered[0])+' next='+shown.next);
  assert.match(shown.undelivered[0].readError,/thread not found/);assert.equal(shown.undelivered[0].readErrorAt,first.readErrorAt);
  assert.match(shown.next,/1 筆送往的收件對話在背景監看最近一輪讀不到（read_thread: thread not found），讀得到之前證明不了沒送到，不會自動重送，請核對 notify\.json 的 skillIssueThread/);
  assert.equal(io.sent.length,1,'a chat that cannot be read cannot prove a loss, so nothing is sent again');
  assert.deepEqual(pushes(f.bot),[],'a send the App took is not reported to Jay as undelivered');
});
