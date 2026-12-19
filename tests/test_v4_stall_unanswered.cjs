'use strict';
// Group 25 (Jay 2026-12-19, option 庚A, flowchart V7). An event the Codex watcher delivered to the supervisor waits for a
// ruling. When the supervisor never rules, as when its account usage runs out, the event used to count as work still to
// come (stall.cjs), so the whole task could wait with nobody told for as long as the supervisor stayed silent. Now ten
// minutes without a new turn or item or a ruling from the supervisor, counted from the delivery or a later reminder, or
// every route of the supervisor out once a reminder is out, with the whole task stopped, tell Jay once on the stall
// notice's channel. Each test says why the behaviour matters to a run:
// - the notice names the event, when it began to wait, why (no response, or no model), and the supervisor chat, and it is
//   sent once for the same stall: Jay has to know where to look, and a repeated page would teach him to ignore it;
// - the ten minutes count from the delivery, the last reminder or the supervisor's last new turn or item, whichever is
//   latest: a supervisor adding work on the event is not "not responding", and a false alarm costs Jay's trust in the
//   real one. A turn that only shows as running adds nothing and is no move: a chat stuck that way, as on a hung call,
//   is one the notice is for, and counting it as a move kept Jay from ever hearing of it. A turn already running when
//   the event arrives gets no reminder, so ten minutes counted from a reminder alone never came for it;
// - an event a watcher from before group 25 hands over is judged only after this watcher reads the supervisor chat: the
//   stall check runs before that read, and the old record holds no moves, so an installed watcher restarted onto this
//   version would page Jay about a supervisor at work all along;
// - a task with work still to do, and a ruling already on file but not yet applied (the watcher clears the event only
//   after it hands the ruling on, finding five), page nobody;
// - a ruling ends it, and the Claude Code watcher, which does not pass the callback yet (待對齊Codex清單), and a stall on
//   Jay's questions read as before.
// The watcher is the real native-watch.cjs against tests/mock-codex-app-server.cjs. Veda's background thread is only a
// name the mock records, and the bot fallback goes to a local stand-in: nothing reaches a real chat or phone.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),http=require('node:http');
const {spawn,execFileSync}=require('node:child_process');
const scripts=path.resolve(__dirname,'../codex/.agents/skills/long-task-supervisor/scripts');
const stall=require(path.join(scripts,'stall.cjs'));
const save=(file,value)=>{fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');return file;};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,ms=30000){const end=Date.now()+ms;while(Date.now()<end){if(check())return;await delay(25);}throw Error('Timed out');}
async function stopChild(child){
  if(!child||child.exitCode!==null||child.signalCode!==null)return;
  let timer;const exited=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGTERM');
  try{await Promise.race([exited,new Promise((_,reject)=>{timer=setTimeout(()=>{child.kill('SIGKILL');reject(Error('watcher did not stop'));},3000);})]);}
  finally{clearTimeout(timer);}
}
// Taipei wall time, as Jay reads it in the notice.
const clock=ms=>new Date(ms).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
const MIN=60000,STALL=2500,EVENT='executor-turn-1',VEDA='veda-background',SUP='supervisor-qa';
const packages=(more={})=>({ready:[],inFlight:[],returned:[],blocked:[],completed:[],...more});

// A stand-in for api.telegram.org that records each push.
async function telegram(t){
  const messages=[];
  const server=http.createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
    messages.push(JSON.parse(body||'{}'));res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,result:{}}));});});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return {messages,url:'http://127.0.0.1:'+server.address().port};
}
// One Codex run whose executor raised an event and went quiet a minute ago, watched by the real watcher. routeWaiting is
// the record the watcher keeps while every route of the supervisor is out; gate lets the test say whether the
// supervisor's newest turn has ended (the file exists) or is running (it does not), and running starts it running.
async function watched(t,{work=packages(),routeWaiting=false,wakeMs=300,stallMs=STALL,gate=false,running=false}={}){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'stall-unanswered-'))),run=path.join(root,'run');fs.mkdirSync(run);
  const source=path.join(root,'source.txt');fs.writeFileSync(source,'Do isolated work only');
  save(path.join(run,'contract.json'),{goal:'Isolated review',authorization:'QA only',criteria:[{id:'A1',requirement:'QA',source:'source:1',verify:'read'}],sources:[{path:source,sha256:sha(source)}]});
  const now=Date.now();
  save(path.join(run,'binding.json'),{platform:'codex',supervisorId:SUP,executorId:'executor-qa',projectRoot:root,allowedRoots:[root],callerTurnId:'supervisor-turn',
    contractSha256:sha(path.join(run,'contract.json')),createdAt:new Date(now-MIN).toISOString()});
  save(path.join(run,'daemon-state.json'),{phase:'starting',cursor:null,seen:[],messages:[],pending:null,inflight:null,reads:0,starts:0,
    ...(routeWaiting?{routeWaiting:{[SUP]:{threadId:SUP,model:'gpt-6.2-sol',role:'supervisor',at:now,error:'等待可用順位',waitingOnly:true}}}:{})});
  save(path.join(run,'dispatch.json'),{schemaVersion:1,executorId:'executor-qa',packages:work});
  const bot=await telegram(t),config=save(path.join(root,'notify.json'),{telegram:{keychainService:'qa.telegram',keychainAccount:'qa',chatId:'4242'},stallNotifyThread:VEDA});
  const fixture=path.join(root,'mock.json'),sent=path.join(root,'sent.json'),ended=path.join(root,'supervisor-turn-ended'),commands=path.join(root,'supervisor-commands');
  save(fixture,{supervisorId:SUP,executorId:'executor-qa',final:'Need review.\nLONG_TASK_EVENT {"kind":"question","technical":false}',supervisorCommandsGate:commands,...(gate||running?{supervisorCompletedGate:ended}:{})});
  if(gate)fs.writeFileSync(ended,'ended');
  const env={...process.env,CODEX_HOME:path.join(root,'empty-home'),CODEX_APP_TOOLS_SERVER_PATH:path.join(__dirname,'mock-codex-app-server.cjs'),MOCK_CODEX_FIXTURE:fixture,MOCK_CODEX_SENT:sent,
    CODEX_SUPERVISOR_WAKE_MS:String(wakeMs),CODEX_SUPERVISOR_DECISION_POLL_MS:'20',LONG_TASK_STALL_MS:String(stallMs),
    LONG_TASK_NOTIFY_CONFIG:config,LONG_TASK_TELEGRAM_TOKEN:'123:qa-token',LONG_TASK_TELEGRAM_API:bot.url,LONG_TASK_NOTIFY_RETRY_MS:'10'};
  for(const key of ['LONG_TASK_NOTIFY_DISABLE','LONG_TASK_HOME','CODEX_THREAD_ID'])delete env[key];
  let stderr='',child;
  // The watcher can be stopped and started again on the same run, as an installed one is when a new version lands.
  const start=()=>{child=spawn(process.execPath,[path.join(scripts,'native-watch.cjs'),run],{env,stdio:['ignore','pipe','pipe']});child.stderr.on('data',chunk=>stderr+=chunk);};
  start();
  t.after(async()=>{await stopChild(child);fs.rmSync(root,{recursive:true,force:true});});
  const state=()=>read(path.join(run,'daemon-state.json'));
  return {run,ended,commands,bot,state,stderr:()=>stderr,start,stop:()=>stopChild(child),
    wake:()=>state().supervisorWake?.[EVENT]||{},
    // What reached Veda's background thread: the mock records every send_message_to_thread with its thread.
    notices:()=>{const file=sent+'.args.json';return (fs.existsSync(file)?read(file):[]).filter(call=>call.threadId===VEDA).map(call=>call.prompt);},
    // What reached the supervisor's chat: the review and any reminder.
    toSupervisor:()=>{const file=sent+'.args.json';return (fs.existsSync(file)?read(file):[]).filter(call=>call.threadId===SUP).map(call=>call.prompt);},
    // The watcher writes this record once the send has returned, so a test that reads it waits for both.
    // Only whole lines count, as when the product reads row files (pace.cjs agentRun stops at the last newline): the watcher
    // appends each row with its newline, so a file just created or a row still being written is not there yet.
    log:()=>{
      const file=path.join(run,stall.LOG),text=fs.existsSync(file)?fs.readFileSync(file,'utf8'):'';
      return text.slice(0,text.lastIndexOf('\n')+1).split('\n').filter(Boolean).map(line=>JSON.parse(line));
    },
    stuckPushes:()=>bot.messages.filter(item=>String(item.text).includes('開發任務停住'))};
}
// The supervisor's ruling, submitted as a supervisor submits it.
function rule(run){
  const draft=save(path.join(run,'draft-decision-'+EVENT+'.json'),{eventId:EVENT,disposition:'observe',reason:'Known question; it waits in the ledger and other work is unaffected.'});
  execFileSync(process.execPath,[path.join(scripts,'supervise.cjs'),'decision',run,draft],{encoding:'utf8'});
}

test('codex: a supervisor that leaves an event unruled after its wake and reminder, with the whole task stopped, has Jay told once: the event, when it began to wait, why, and the supervisor chat',async t=>{
  const w=await watched(t);
  await until(()=>w.wake().wakeSentAt);
  const wake=w.wake();
  assert.ok(wake.deliveredAt<=wake.wakeSentAt,'the review was delivered, then the reminder went out');
  assert.deepEqual(w.notices(),[],'right after the reminder the supervisor still has its ten minutes');
  await until(()=>w.notices().length===1&&w.log().length===1);
  const body=w.notices()[0],entry=w.log()[0];
  assert.ok(Date.parse(entry.at)-wake.wakeSentAt>=STALL,'the ten minutes count from the last reminder');
  assert.deepEqual([entry.ok,entry.channel,entry.waits],[true,'veda',[{key:'main/'+EVENT,why:'no_response'}]],'each notice is on the run\'s record with the event it told');
  assert.equal(body,['【開發任務停住，監督沒有裁決】『監督對話』','監督對話：codex://threads/'+SUP,
    '從 '+clock(entry.since?Date.parse(entry.since):0)+' 起停住：執行端與子代理都沒有可以繼續做的工作，剩下的事件送給監督後沒有裁決。','卡住的工作：（派工快照沒有列出）',
    '沒有裁決的事件 1 項：','1. 事件 '+EVENT+'\n從 '+clock(wake.deliveredAt)+' 開始等監督裁決\n原因：監督沒有回應。叫醒與補訊都已送出，從 '+clock(wake.wakeSentAt)+' 起沒有看到監督有新的動作，也沒有收到裁決',
    '事件怎麼處理由監督決定，Jay 可以到上面的監督對話查看。'].join('\n\n'));
  assert.doesNotMatch(body,/；|;/,'plain sentences without semicolons');
  assert.doesNotMatch(body,/等 Jay 回答|未決題/,'it asks Jay nothing that is not there');
  await delay(2*STALL);
  assert.equal(w.notices().length,1,'the same stall is told once, however long it lasts');
  // The supervisor rules at last: the event is resolved and is no longer counted.
  rule(w.run);
  await until(()=>w.state().resolved?.[EVENT]);
  assert.equal(w.state().pending,null);
  await delay(2*STALL);
  assert.equal(w.notices().length,1,'a ruled event pages nobody');
  assert.deepEqual(w.stuckPushes(),[],'Veda\'s thread took it; the bot stays quiet');
  assert.equal(w.stderr(),'');
});

test('codex: with every route of the supervisor out, the notice says the supervisor has no model; it comes once the wake and a reminder are out, without ten more minutes',async t=>{
  // The executor's side has been quiet a minute; the stall time here is 30 seconds, so a notice before the reminder's
  // thirty seconds are up comes from the model branch alone. The reminder is due 3 seconds after the delivery, and the
  // notice waits for it as Jay's wording has it (after the wake and the reminder): a model refusal the watcher is about
  // to answer with a switch is no reason to page him.
  const w=await watched(t,{routeWaiting:true,stallMs:30000,wakeMs:3000});
  await until(()=>w.wake().wakeSentAt);
  await until(()=>w.notices().length===1&&w.log().length===1,20000);
  const wake=w.wake(),entry=w.log()[0],body=w.notices()[0];
  assert.ok(w.state().routeWaiting?.[SUP],'the watcher itself kept the supervisor waiting for a model');
  assert.ok(Date.parse(entry.at)>=wake.wakeSentAt,'not before the reminder');
  assert.ok(Date.parse(entry.at)-wake.wakeSentAt<30000,'no ten-minute wait once no model is left');
  assert.deepEqual(entry.waits,[{key:'main/'+EVENT,why:'no_model'}]);
  assert.ok(body.includes('1. 事件 '+EVENT+'\n從 '+clock(wake.deliveredAt)+' 開始等監督裁決\n原因：監督的模型全部不能用，背景程式正在等可用的模型'),body);
  assert.ok(body.includes('監督對話：codex://threads/'+SUP),body);
  await delay(STALL);
  assert.equal(w.notices().length,1,'told once');
});

test('codex: after the reminder only a new turn or item is a move: a turn adding work is not reported, and a turn that only shows running is told ten minutes after its last new item',async t=>{
  // The supervisor's turn has ended when the review arrives, so the watcher sends the turn-end reminder at once. The
  // watcher reads the chat from the delivery on, and from the reminder on the turn shows running (the chat active, the
  // turn in progress).
  const started=async()=>{
    const w=await watched(t,{gate:true});
    await until(()=>w.wake().completionWakeSentAt);
    await until(()=>w.wake().seenMarker!==undefined);
    fs.rmSync(w.ended);
    return w;
  };
  // Stuck from the reminder on (a hung model call, a tool that never returns): it shows running and adds nothing. Read
  // as a move on every pass, it kept the notice back for good. Now the ten minutes run from the reminder.
  const stuck=await started();
  await until(()=>stuck.notices().length===1&&stuck.log().length===1);
  let wake=stuck.wake(),entry=stuck.log()[0];
  assert.equal(wake.seenWorkingAt,undefined,'showing running is no move');
  assert.ok(Date.parse(entry.at)-wake.completionWakeSentAt>=STALL,'ten minutes from the reminder');
  assert.deepEqual(entry.waits,[{key:'main/'+EVENT,why:'no_response'}]);
  assert.ok(stuck.notices()[0].includes('原因：監督沒有回應。叫醒與補訊都已送出，從 '+clock(wake.completionWakeSentAt)+' 起沒有看到監督有新的動作，也沒有收到裁決'),stuck.notices()[0]);
  // Running and adding items is at work: three commands land inside the ten minutes and hold the notice past the
  // reminder's ten minutes. Then the turn adds nothing more and is told ten minutes after its last new item.
  const working=await started(),sent=working.wake().completionWakeSentAt;
  await delay(Math.max(0,sent+0.4*STALL-Date.now()));
  fs.writeFileSync(working.commands,'commands');
  await until(()=>working.wake().seenWorkingAt);
  const moved=working.wake().seenWorkingAt;
  await delay(Math.max(0,sent+STALL+500-Date.now()));
  assert.deepEqual(working.notices(),[],'new items after the reminder: no notice at the reminder\'s ten minutes');
  await until(()=>working.notices().length===1&&working.log().length===1);
  wake=working.wake();entry=working.log()[0];
  assert.equal(wake.seenWorkingAt,moved,'the turn still running with nothing new is no further move');
  assert.ok(moved>sent,'the last move came after the reminder');
  assert.ok(Date.parse(entry.at)-moved>=STALL,'ten minutes from the last new item, not from the reminder');
  assert.deepEqual(entry.waits,[{key:'main/'+EVENT,why:'no_response'}]);
  assert.ok(working.notices()[0].includes('原因：監督沒有回應。叫醒與補訊都已送出，從 '+clock(moved)+' 起沒有看到監督有新的動作，也沒有收到裁決'),working.notices()[0]);
});

test('codex: a task with work still to do pages nobody about an unruled event; once the work is done, the notice goes out',async t=>{
  const w=await watched(t,{work:packages({ready:[{id:'WP-1'}]})});
  await until(()=>w.wake().wakeSentAt);
  await delay(2*STALL);
  assert.deepEqual(w.notices(),[],'a ready package is work the executor can still do');
  save(path.join(w.run,'dispatch.json'),{schemaVersion:1,executorId:'executor-qa',packages:packages()});
  await until(()=>w.notices().length===1);
  assert.ok(w.notices()[0].includes('1. 事件 '+EVENT),w.notices()[0]);
});

test('codex: a ruling on file that the watcher has not applied yet is the supervisor\'s answer and pages nobody',async t=>{
  // The watcher clears an event only after it hands the ruling on (finding five), so a ruling can sit on file with the
  // event still pending. Here the file stays unapplied (the watcher refuses it and asks the supervisor to fix it), which
  // holds that window open.
  const w=await watched(t);
  await until(()=>w.wake().wakeSentAt);
  fs.writeFileSync(path.join(w.run,'committed-decision-'+EVENT+'.json'),'{}\n');
  await until(()=>w.state().decisionErrors?.[EVENT]);
  await delay(2*STALL);
  assert.equal(w.state().pending?.id,EVENT,'the event still waits to be applied');
  assert.deepEqual(w.notices(),[],'no notice while a ruling waits on file');
});

test('codex: the stall check counts an event only as the watcher names it; the queue behind it waits on the same supervisor, and blocked packages hold nothing behind it',()=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'stall-unanswered-unit-'))),run=path.join(root,'run');fs.mkdirSync(run);
  try{
    const now=Date.now(),binding={platform:'codex',supervisorId:SUP,executorId:'executor-e'};
    const snapshot=blocked=>save(path.join(run,'dispatch.json'),{packages:packages({blocked})});snapshot([]);
    const state={phase:'awaiting_decision',pending:{id:'ev-1',kind:'question'},inflight:null,eventQueue:[{id:'ev-2',kind:'progress'}],lastExecutorActivityAt:now-11*MIN};
    const asked=[],unanswered=({event})=>{asked.push(event.id);return {since:now-15*MIN,why:'no_response',at:now-11*MIN,reminded:true};};
    // Claude Code's watcher does not pass the callback yet: there a pending event is still work to come, as before.
    assert.equal(stall.check(run,binding,state,{now}),null,'without the callback');
    assert.equal(stall.check(run,binding,state,{now,unanswered:()=>null}),null,'a supervisor the watcher does not name');
    const found=stall.check(run,binding,state,{now,unanswered});
    assert.deepEqual(asked,['ev-1'],'only the event the supervisor holds is asked about');
    assert.deepEqual(found?.waits,[{key:'main/ev-1',lane:'main',event:'ev-1',since:now-15*MIN,why:'no_response',at:now-11*MIN,reminded:true}],'the queued event behind it does not hold the notice');
    assert.equal(stall.text(found,{title:'監督 QA',supervisorId:SUP,platform:'codex'}),['【開發任務停住，監督沒有裁決】『監督 QA』','監督對話：codex://threads/'+SUP,
      '從 '+clock(now-11*MIN)+' 起停住：執行端與子代理都沒有可以繼續做的工作，剩下的事件送給監督後沒有裁決。','卡住的工作：（派工快照沒有列出）','沒有裁決的事件 1 項：',
      '1. 事件 ev-1\n從 '+clock(now-15*MIN)+' 開始等監督裁決\n原因：監督沒有回應。叫醒與補訊都已送出，從 '+clock(now-11*MIN)+' 起沒有看到監督有新的動作，也沒有收到裁決',
      '事件怎麼處理由監督決定，Jay 可以到上面的監督對話查看。'].join('\n\n'));
    // A turn running when the event arrived got no reminder (native-watch.cjs): the line says what went out, the
    // delivery alone, and claims no reminder that never did.
    const quiet=stall.check(run,binding,state,{now,unanswered:()=>({since:now-15*MIN,why:'no_response',at:now-15*MIN,reminded:false})});
    assert.ok(stall.text(quiet,{title:'監督 QA',supervisorId:SUP,platform:'codex'}).includes('1. 事件 ev-1\n從 '+clock(now-15*MIN)+' 開始等監督裁決\n原因：監督沒有回應。事件已送達，從 '+clock(now-15*MIN)+' 起沒有看到監督有新的動作，也沒有收到裁決'));
    // Behind an unruled event a package waiting on an outside result or a clause's time has no work now, and the event
    // does not move by itself (option C, extended from late rows): it is listed as stuck. A stall on Jay's questions
    // alone still counts such a package as able to move (test_v4_stall_cross_lane.cjs).
    for(const [kind,reason] of [['external','等廠商回傳測試帳號'],['time','條文要求部署後觀察 24 小時']]){
      snapshot([{id:'WP-1',kind,blockedReason:reason}]);
      assert.deepEqual(stall.check(run,binding,state,{now,unanswered})?.stuck,['WP-1：'+reason],kind);
    }
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('codex: a supervisor turn already running when the event arrives gets no reminder; stuck that way, it is told ten minutes after the delivery, and a new item in it moves the ten minutes',async t=>{
  // The chat is active and its turn in progress when the review arrives. By the wake design (2026-11-17) a running chat
  // gets no reminder, and a turn that never ends gets no turn-end reminder either. Counted from a reminder only, such a
  // stuck turn never reached Jay, though V7 group 25 names a stuck supervisor chat as one the notice is for.
  const reminders=w=>w.toSupervisor().filter(prompt=>prompt.includes('監督喚醒補訊')||prompt.includes('監督回合已結束'));
  const stuck=await watched(t,{running:true});
  await until(()=>stuck.wake().deliveredAt&&stuck.wake().seenMarker!==undefined);
  await until(()=>stuck.notices().length===1&&stuck.log().length===1);
  let wake=stuck.wake(),entry=stuck.log()[0],body=stuck.notices()[0];
  assert.equal(wake.workingBecause,'thread_active','the wake reminder held back for a running chat');
  assert.deepEqual([wake.wakeSentAt,wake.completionWakeSentAt,reminders(stuck)],[null,undefined,[]],'no reminder of either kind went out');
  assert.equal(wake.seenWorkingAt,undefined,'showing running is no move');
  assert.ok(Date.parse(entry.at)-wake.deliveredAt>=STALL,'ten minutes from the delivery');
  assert.deepEqual(entry.waits,[{key:'main/'+EVENT,why:'no_response'}]);
  assert.ok(body.includes('1. 事件 '+EVENT+'\n從 '+clock(wake.deliveredAt)+' 開始等監督裁決\n原因：監督沒有回應。事件已送達，從 '+clock(wake.deliveredAt)+' 起沒有看到監督有新的動作，也沒有收到裁決'),body);
  assert.doesNotMatch(body,/補訊/,'it claims no reminder that never went out');
  assert.ok(body.includes('監督對話：codex://threads/'+SUP),body);
  await delay(2*STALL);
  assert.equal(stuck.notices().length,1,'the same stall is told once');
  // The same running turn adding items is at work: three commands land inside the ten minutes and hold the notice past
  // the delivery's ten minutes. Then the turn adds nothing more and is told ten minutes after its last new item.
  const working=await watched(t,{running:true});
  await until(()=>working.wake().deliveredAt&&working.wake().seenMarker!==undefined);
  const delivered=working.wake().deliveredAt;
  await delay(Math.max(0,delivered+0.4*STALL-Date.now()));
  fs.writeFileSync(working.commands,'commands');
  await until(()=>working.wake().seenWorkingAt);
  const moved=working.wake().seenWorkingAt;
  await delay(Math.max(0,delivered+STALL+500-Date.now()));
  assert.deepEqual(working.notices(),[],'new items after the delivery: no notice at the delivery\'s ten minutes');
  await until(()=>working.notices().length===1&&working.log().length===1);
  wake=working.wake();entry=working.log()[0];
  assert.equal(wake.seenWorkingAt,moved,'the turn still running with nothing new is no further move');
  assert.ok(Date.parse(entry.at)-moved>=STALL,'ten minutes from the last new item, not from the delivery');
  assert.deepEqual([wake.wakeSentAt,wake.completionWakeSentAt,reminders(working)],[null,undefined,[]],'still no reminder');
  assert.ok(working.notices()[0].includes('原因：監督沒有回應。事件已送達，從 '+clock(moved)+' 起沒有看到監督有新的動作，也沒有收到裁決'),working.notices()[0]);
});

test('codex: an event a watcher from before group 25 hands over is judged only after this watcher reads the supervisor chat: a supervisor that moved since the delivery gets ten minutes from that read, one that did not is told once',async t=>{
  // A restart onto this version finds the review delivered long ago and no record of the supervisor's moves (no
  // seenMarker, no seenWorkingAt), and each pass runs the stall check before it reads the chat. Judged on that record
  // alone, a supervisor at work all along was told on as not responding the moment the installed watcher restarted.
  const handover=async moved=>{
    const w=await watched(t,{running:true});
    await until(()=>w.wake().deliveredAt&&w.wake().seenMarker!==undefined);
    await w.stop();
    // What a watcher from before group 25 leaves: the review delivered four stall times ago, no moves on record.
    const file=path.join(w.run,'daemon-state.json'),saved=read(file),wake=saved.supervisorWake[EVENT];
    delete wake.seenMarker;delete wake.seenWorkingAt;wake.deliveredAt-=4*STALL;save(file,saved);
    // The supervisor moved while that watcher was in charge: its newest turn gained three commands.
    if(moved)fs.writeFileSync(w.commands,'commands');
    const restarted=Date.now();w.start();
    return {w,restarted,deliveredAt:wake.deliveredAt};
  };
  const busy=await handover(true);
  await until(()=>busy.w.wake().seenMarker!==undefined);
  assert.deepEqual(busy.w.notices(),[],'nothing is told before this watcher has read the chat');
  let wake=busy.w.wake();
  assert.ok(wake.seenWorkingAt>=busy.restarted,'the move since the delivery counts at the first read');
  await until(()=>busy.w.notices().length===1&&busy.w.log().length===1);
  let entry=busy.w.log()[0];
  assert.ok(Date.parse(entry.at)-wake.seenWorkingAt>=STALL,'ten minutes from that read');
  assert.ok(busy.w.notices()[0].includes('原因：監督沒有回應。事件已送達，從 '+clock(wake.seenWorkingAt)+' 起沒有看到監督有新的動作，也沒有收到裁決'),busy.w.notices()[0]);
  // Nothing new since the delivery: once read, the time runs from the delivery as before, and the notice goes out then.
  const quiet=await handover(false);
  await until(()=>quiet.w.notices().length===1&&quiet.w.log().length===1);
  wake=quiet.w.wake();entry=quiet.w.log()[0];
  assert.notEqual(wake.seenMarker,undefined,'judged after the read');
  assert.deepEqual([wake.seenWorkingAt,wake.deliveredAt],[undefined,quiet.deliveredAt],'no move since the delivery');
  assert.ok(Date.parse(entry.at)-quiet.restarted<STALL,'no further ten minutes once the chat is read');
  assert.ok(quiet.w.notices()[0].includes('原因：監督沒有回應。事件已送達，從 '+clock(quiet.deliveredAt)+' 起沒有看到監督有新的動作，也沒有收到裁決'),quiet.w.notices()[0]);
  await delay(2*STALL);
  assert.equal(quiet.w.notices().length,1,'told once');
});
