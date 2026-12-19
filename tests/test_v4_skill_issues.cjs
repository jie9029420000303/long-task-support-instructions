'use strict';
// The skill's error log (Jay 2026-12-19:「未來監督技能執行過程中，有發生技能錯誤或程式缺陷阻滯，排除後要到這對話紀錄。作為日後更新
// 長任務監督技能的依據」), Codex only for now (Jay 2026-12-19:「先以codex版本符合設計為主，Claude code版本先不改，登記差異」).
// What this pins, as the flow chart Jay confirmed states it: a registration without its fix time is refused, a complete
// one is recorded with the installed version, the same problem sent again stays one entry, a receipt is written only
// once the marker is read back, a send that does not get through reaches Jay once and is tried again every round (and
// Jay hears once more if the run is stopped or accepted first, since no round is left), a recovered watch incident is
// put to the supervisor until judged, and a V4 run cannot close with a registration
// undelivered, an incident unjudged, no closing statement or a knowledge-recovery case neither suggested nor judged a
// pure project problem (Jay's 2026-12-19 choice that the closing review's suggestions use the same entry; the main
// line's 2026-12-19 ruling that project problems stay out of the log conversation). Isolated: temp runs, a stand-in
// Telegram and the mock App server. No real conversation, phone, account or user config is reached.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),http=require('node:http');
const {spawn,spawnSync,execFileSync}=require('node:child_process');
const dir=path.resolve(__dirname,'..','codex/.agents/skills/long-task-supervisor/scripts');
const issues=require(path.join(dir,'skill-issues.cjs'));
const save=(file,data)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof data==='string'?data:JSON.stringify(data)+'\n');return file;};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const iso=t=>new Date(t).toISOString();
const MIN=60000;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,what=()=>'',ms=20000){
  const end=Date.now()+ms;
  while(Date.now()<end){try{if(await check())return;}catch{}await delay(50);}
  throw Error('Timed out: '+check+'\n'+what());
}
function setEnv(values){
  const old=Object.fromEntries(Object.keys(values).map(key=>[key,process.env[key]]));
  for(const [key,value] of Object.entries(values))if(value===undefined)delete process.env[key];else process.env[key]=value;
  return ()=>{for(const [key,value] of Object.entries(old))if(value===undefined)delete process.env[key];else process.env[key]=value;};
}
// A stand-in for api.telegram.org that records each sendMessage.
async function telegram(){
  const messages=[];
  const server=http.createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
    messages.push(JSON.parse(body||'{}'));res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,result:{}}));});});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {messages,url:'http://127.0.0.1:'+server.address().port,close:()=>new Promise(resolve=>server.close(resolve))};
}
const pushes=bot=>bot.messages.filter(item=>String(item.text).startsWith('【長任務技能錯誤登記送不到】'));
// One open Codex V4 run under the temp directory, its own notify.json naming the log conversation (or none) and a
// Telegram stand-in, with this process acting as the supervisor chat.
async function fixture(t,{log='log-'+crypto.randomUUID(),binding:extra={}}={}){
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'lt23-skill-issues-')),run=path.join(root,'run'),base=Date.now();
  fs.mkdirSync(run);
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID();
  const source=save(path.join(root,'qa.txt'),'Read the watcher.\n'),prompt=save(path.join(run,'executor-prompt.txt'),'isolated');
  const executorLog=save(path.join(root,executorId+'.jsonl'),{type:'user',sessionId:executorId,cwd:root,message:{content:[{type:'text',text:'isolated'}]}});
  const supervisorLog=save(path.join(root,supervisorId+'.jsonl'),{type:'user',sessionId:supervisorId,cwd:root});
  const contract=save(path.join(run,'contract.json'),{goal:'把技能錯誤送到紀錄對話',authorization:'Isolated local test',sources:[{path:source,sha256:sha(source)}],
    criteria:[{id:'A',requirement:'Read the watcher',source:'qa.txt:1',verify:'Read',verificationPlan:{checkAt:'criterion'}}]});
  const binding={platform:'codex',workflowRevision:4,workflowVersion:11,supervisorId,executorId,executorLog,supervisorLog,createdAt:iso(base),
    projectRoot:root,allowedRoots:[root],contractSha256:sha(contract),promptSha256:sha(prompt),callerTurnId:crypto.randomUUID(),
    executorDesktopId:'local_'+executorId,loginSites:[],...extra};
  for(const [key,value] of Object.entries(binding))if(value===undefined)delete binding[key];
  save(path.join(run,'binding.json'),binding);
  save(path.join(run,'daemon-state.json'),{phase:'watching',seen:[],pending:null,inflight:null,cursor:null,messages:[],starts:0,reads:0,
    executorOffset:fs.statSync(executorLog).size,threadTitles:{executor:'技能錯誤登記測試任務',supervisor:'技能錯誤登記測試監督'}});
  const evidence=save(path.join(root,'watch-log.txt'),'native-watch restarted every 50 seconds\n'),retro=save(path.join(run,'結案檢討.md'),'改版建議\n');
  const bot=await telegram(),config=path.join(root,'notify.json');
  const configure=more=>save(config,{telegram:{keychainService:'qa.telegram',keychainAccount:'qa',chatId:'4242'},...more});
  configure(log?{skillIssueThread:log}:{});
  const env={LONG_TASK_HOME:path.join(root,'home'),LONG_TASK_NOTIFY_CONFIG:config,LONG_TASK_TELEGRAM_TOKEN:'123:qa-token',LONG_TASK_TELEGRAM_API:bot.url,
    LONG_TASK_NOTIFY_RETRY_MS:'10',LONG_TASK_TELEMETRY_DIR:path.join(root,'metrics'),CODEX_HOME:path.join(root,'codex-home')};
  const restore=setEnv({...env,LONG_TASK_NOTIFY_DISABLE:undefined,CODEX_THREAD_ID:supervisorId,CODEX_SESSION_ID:undefined,CLAUDE_SESSION_ID:undefined});
  const children=[];
  t.after(async()=>{
    for(const child of children)if(child.exitCode===null&&!child.signalCode)child.kill('SIGTERM');
    await until(()=>children.every(child=>child.exitCode!==null||child.signalCode));
    restore();await bot.close();fs.rmSync(root,{recursive:true,force:true});
  });
  const error=(more={})=>({key:'watch-crash',occurredAt:iso(base-40*MIN),symptom:'背景監看每 50 秒重啟一次',stalledMinutes:20,skillFiles:['native-watch.cjs'],
    impact:'執行對話的提問 25 分鐘沒送到監督',rootCause:'送達不明時沒有讀回就重送',fix:'改成證明遺失才重送',fixedAt:iso(base-10*MIN),
    evidence:[{path:evidence,sha256:sha(evidence)}],...more});
  const incident=(id,more)=>({id,executorId,supervisorId,detectedAt:iso(base-30*MIN),since:iso(base-31*MIN),kind:'watcher_dead',...more});
  const incidents=list=>save(path.join(run,'watch-incidents.json'),{events:list});
  const ledger=()=>read(path.join(run,'skill-issues.json'));
  const item=(type,key)=>ledger().items.find(row=>row.type===type&&row.key===key);
  // A child process of the supervisor chat, or of another chat when who names it.
  const cli=(command,args,who=supervisorId)=>{
    const env={...process.env,CODEX_THREAD_ID:who};delete env.NODE_TEST_CONTEXT;
    return spawnSync(process.execPath,[path.join(dir,'supervise.cjs'),command,run,...args],{env,encoding:'utf8',timeout:30000});
  };
  const register=(input,who)=>cli('skill-issue',[save(path.join(root,'input-'+crypto.randomUUID()+'.json'),input)],who);
  return {root,run,base,binding,bot,config,configure,env,evidence,retro,error,incident,incidents,ledger,item,log,supervisorId,executorId,children,cli,register};
}
// What native-watch passes to relay, without the App: sends, read-backs and proof of loss the test controls.
function app(){
  const io={sent:[],visible:true,gone:false,fail:null,
    send:async(thread,prompt)=>{if(io.fail){const message=io.fail;io.fail=null;throw Error(message);}io.sent.push({thread,prompt});},
    confirmed:async(thread,id)=>io.visible&&io.sent.some(item=>item.thread===thread&&item.prompt.split('\n')[0]==='LONG_TASK_DELIVERY:'+id),
    lost:async()=>io.gone};
  return io;
}
const deliver=async f=>{const io=app();await issues.relay(f.run,f.binding,io);return io;};

test('a skill error without its fix time is refused, and the refusal names the missing field',async t=>{
  const f=await fixture(t);
  const {fixedAt,...noFixTime}=f.error();
  assert.throws(()=>issues.register(f.run,{errors:[noFixTime]}),/技能錯誤 watch-crash 缺少：排除時間（fixedAt）/);
  const {fix,...neither}=noFixTime;
  assert.throws(()=>issues.register(f.run,{errors:[neither]}),/缺少：排除方式（fix）、排除時間（fixedAt）/,'every missing field at once');
  assert.equal(fs.existsSync(path.join(f.run,'skill-issues.json')),false,'a refused registration writes nothing');
  assert.throws(()=>issues.register(f.run,{errors:[f.error({fixedAt:iso(f.base-50*MIN)})]}),/排除時間早於發生時間/);
  assert.throws(()=>issues.register(f.run,{errors:[f.error({fixedAt:iso(Date.now()+60*MIN)})]}),/時間不能晚於現在/);
  assert.throws(()=>issues.register(f.run,{errors:[f.error({stalledMinutes:90})]}),/卡住 90 分鐘，超過發生到排除的 30 分鐘/);
  assert.throws(()=>issues.register(f.run,{errors:[f.error({evidence:[{path:f.evidence,sha256:'0'.repeat(64)}]})]}),/雜湊不符/);
  const outside=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'lt23-outside-'));t.after(()=>fs.rmSync(outside,{recursive:true,force:true}));
  const copied=save(path.join(outside,'rollout.jsonl'),'{}\n');
  assert.throws(()=>issues.register(f.run,{errors:[f.error({evidence:[{path:copied,sha256:sha(copied)}]})]}),/不在本案允許的根目錄內，對話紀錄等原生檔先複製一份到 run 目錄/);
  assert.throws(()=>issues.register(f.run,{errors:[f.error()],note:'x'}),/不認得 note/);
  assert.throws(()=>issues.register(f.run,{}),/沒有要登記的內容/);
  assert.equal(fs.existsSync(path.join(f.run,'skill-issues.json')),false);
});

test('a complete registration is recorded with the installed version, task, supervisor link, run and time, and the same problem sent again stays one entry',async t=>{
  const f=await fixture(t);
  const first=issues.register(f.run,{errors:[f.error()]});
  assert.deepEqual(first.recorded,['error:watch-crash']);assert.equal(first.deliverTo,f.log);assert.match(first.next,/讀回看到才記回執/);
  const entry=f.item('error','watch-crash');
  assert.equal(entry.revision,1);
  assert.match(entry.attached.version.fingerprint,/^[a-f0-9]{64}$/);
  assert.equal(entry.attached.version.fingerprint,require(path.join(dir,'telemetry.cjs')).installed('codex'),'the fingerprint telemetry records as the task\'s version');
  assert.equal(entry.attached.version.location,path.resolve(dir,'..'));
  assert.equal(entry.attached.task,'技能錯誤登記測試任務');assert.equal(entry.attached.goal,'把技能錯誤送到紀錄對話');
  assert.equal(entry.attached.supervisor,'codex://threads/'+f.supervisorId);
  assert.equal(entry.attached.run,f.run);
  assert.ok(Math.abs(Date.parse(entry.attached.registeredAt)-Date.now())<MIN);
  assert.deepEqual(issues.register(f.run,{errors:[f.error()]}).unchanged,['error:watch-crash']);
  assert.equal(f.ledger().items.length,1,'the same problem sent again is one entry');
  assert.deepEqual(issues.register(f.run,{errors:[f.error({fix:'改成證明遺失才重送，並在送出前記下送出時間'})]}).updated,['error:watch-crash']);
  const second=f.item('error','watch-crash');
  assert.equal(f.ledger().items.length,1);assert.equal(second.revision,2);
  assert.deepEqual(second.history.map(row=>[row.revision,row.fields.fix]),[[1,'改成證明遺失才重送']],'the earlier revision stays in its history');
  assert.notEqual(second.delivery.id,entry.delivery.id,'a new revision is delivered again under its own marker');
  const text=issues.message(second);
  for(const part of ['【長任務技能錯誤登記】技能錯誤，第 2 版。取代 '+entry.attached.registeredAt+' 登記的第 1 版，這版改了排除方式','任務名稱：技能錯誤登記測試任務',
    '監督對話：技能錯誤登記測試監督（codex://threads/'+f.supervisorId+'）','run 路徑：'+f.run,'實裝檔指紋 '+entry.attached.version.fingerprint,'登記 key：watch-crash',
    '發生時間：'+f.error().occurredAt,'現象：背景監看每 50 秒重啟一次','卡住多久：20 分鐘','相關技能檔或指令：native-watch.cjs','影響：執行對話的提問 25 分鐘沒送到監督',
    '根因：送達不明時沒有讀回就重送','排除方式：改成證明遺失才重送，並在送出前記下送出時間','排除時間：'+f.error().fixedAt,'- '+f.evidence+'（SHA-256 '+sha(f.evidence)+'）'])
    assert.ok(text.includes(part),part+'\n'+text);
});

test('only the supervisor chat registers, through supervise.cjs skill-issue',async t=>{
  const f=await fixture(t);
  const refused=f.register({errors:[f.error()]},f.executorId);
  assert.notEqual(refused.status,0);assert.match(refused.stderr,/Only the original supervisor/);
  assert.equal(fs.existsSync(path.join(f.run,'skill-issues.json')),false);
  assert.match(f.cli('skill-issue',['input.json']).stderr,/Use absolute skill-issue input path/);
  const done=f.register({errors:[f.error()]});
  assert.equal(done.status,0,done.stderr);
  assert.deepEqual(JSON.parse(done.stdout).recorded,['error:watch-crash']);
  assert.match(fs.readFileSync(path.join(f.run,require(path.join(dir,'dashboard.cjs')).FILE),'utf8'),/## 技能錯誤登記（共 1 筆，已送達 0 筆）\n\n- 技能錯誤 watch-crash（第 1 版）：背景監看每 50 秒重啟一次，還沒送達/);
});

test('the watcher\'s relay writes a receipt only once the marker is read back, and resends only a proven loss',async t=>{
  const f=await fixture(t),io=app();
  issues.register(f.run,{errors:[f.error()]});
  const delivery=()=>f.item('error','watch-crash').delivery;
  assert.equal(await issues.relay(f.run,{...f.binding,lane:{id:'WEB',task:f.run}},io),null,'only the integrating lane sends');
  io.visible=false;
  await issues.relay(f.run,f.binding,io);
  assert.equal(io.sent.length,1);assert.equal(io.sent[0].thread,f.log);
  assert.equal(io.sent[0].prompt.split('\n')[0],'LONG_TASK_DELIVERY:'+delivery().id);
  assert.ok(delivery().attemptedAt&&delivery().acceptedAt);assert.equal(delivery().receivedAt,undefined,'a send is not a receipt');
  await issues.relay(f.run,f.binding,io);
  assert.equal(io.sent.length,1,'a send without a receipt is not repeated blindly');
  io.gone=true;
  await issues.relay(f.run,f.binding,io);
  assert.equal(io.sent.length,2,'a proven loss is sent again');
  assert.equal(delivery().attempts,2);assert.equal(delivery().lostAt.length,1);assert.equal(delivery().attemptedAt<delivery().lastAttemptAt,true);
  io.gone=false;io.visible=true;
  await issues.relay(f.run,f.binding,io);
  assert.ok(delivery().receivedAt);assert.equal(io.sent.length,2);
  assert.equal(await issues.relay(f.run,f.binding,io),null,'nothing is left to send');
  assert.deepEqual(issues.status(f.run,f.binding),{});
  assert.equal(pushes(f.bot).length,1,'Jay heard once that it had to be sent again');
  assert.match(pushes(f.bot)[0].text,/已證實沒送到，背景監看重送/);
});

test('with no log conversation set Jay hears once with the reason, and every round tries again until it is set and read back',async t=>{
  const f=await fixture(t,{log:null}),io=app();
  const result=issues.register(f.run,{errors:[f.error()]});
  assert.equal(result.deliverTo,null);assert.match(result.next,/沒有設定 skillIssueThread/);
  await issues.relay(f.run,f.binding,io);await issues.relay(f.run,f.binding,io);
  assert.equal(io.sent.length,0);
  assert.equal(pushes(f.bot).length,1,'one push for the registration, not one per round');
  assert.match(pushes(f.bot)[0].text,/技能錯誤 watch-crash（第 1 版）：背景監看每 50 秒重啟一次。原因：notify\.json 沒有設定長技能執行錯誤紀錄對話（skillIssueThread）/);
  const waiting=issues.status(f.run,f.binding).skillIssues;
  assert.equal(waiting.undelivered[0].key,'watch-crash');assert.ok(waiting.undelivered[0].toldAt);assert.equal(waiting.undelivered[0].told.ok,true);
  assert.match(waiting.next,/沒有設定 skillIssueThread/);
  f.configure({skillIssueThread:'log-set-later'});
  await issues.relay(f.run,f.binding,io);
  assert.deepEqual(io.sent.map(item=>item.thread),['log-set-later']);
  assert.ok(f.item('error','watch-crash').delivery.receivedAt);
  assert.equal(pushes(f.bot).length,1);
});

test('a send that fails reaches Jay once with the reason and is sent again once its loss is proven',async t=>{
  const f=await fixture(t),io=app();
  // The stand-in lost reports no reason, as the watcher's provenLost does for a log conversation it can read, so a loss can be proven and the push says so.
  issues.register(f.run,{errors:[f.error()]});
  const delivery=()=>f.item('error','watch-crash').delivery;
  io.fail='App 工具請求失敗';
  await issues.relay(f.run,f.binding,io);
  assert.equal(io.sent.length,0);assert.match(delivery().sendError,/App 工具請求失敗/);assert.ok(delivery().attemptedAt);
  assert.equal(pushes(f.bot).length,1);assert.match(pushes(f.bot)[0].text,/原因：送不出去（App 工具請求失敗），背景監看每輪讀回核對，證實沒送到就重送/);
  await issues.relay(f.run,f.binding,io);
  assert.equal(io.sent.length,0,'whether a failed call reached the chat is unknown until its loss is proven');
  io.gone=true;
  await issues.relay(f.run,f.binding,io);
  assert.equal(io.sent.length,1);assert.ok(delivery().receivedAt);assert.equal(delivery().sendError,null);
  assert.equal(pushes(f.bot).length,1,'still one push for this revision');
});

test('a registration made after the run ended is pushed to Jay at once, since no watcher is left to deliver it',async t=>{
  const f=await fixture(t);
  fs.writeFileSync(path.join(f.run,'STOP'),'');
  const pending=issues.register(f.run,{errors:[f.error()]});
  assert.ok(pending instanceof Promise);
  assert.match((await pending).next,/任務已結束，背景監看已停/);
  assert.equal(pushes(f.bot).length,1);assert.match(pushes(f.bot)[0].text,/任務已結束，背景監看不會再送，請把內容轉到該對話/);
  assert.deepEqual(issues.register(f.run,{errors:[f.error()]}).unchanged,['error:watch-crash']);
  assert.equal(pushes(f.bot).length,1);
  assert.match(issues.status(f.run,f.binding).skillIssues.next,/任務已結束，背景監看已停，1 筆登記沒送到長技能執行錯誤紀錄對話，已用小秘書請 Jay 把內容轉到該對話。/);
  // Without Telegram settings the push cannot go out, and neither the result nor status claims it did.
  save(f.config,{skillIssueThread:f.log});
  assert.match((await issues.register(f.run,{errors:[f.error({key:'dashboard-stale'})]})).next,/小秘書推播也沒送出（not_configured: /);
  assert.match(issues.status(f.run,f.binding).skillIssues.next,/2 筆登記沒送到長技能執行錯誤紀錄對話，1 筆還沒用小秘書請 Jay 轉到該對話，回覆 Jay 時一併說明。/);
});

test('a registration still unread when the run is stopped reaches Jay once, and status says whether he was told',async t=>{
  const f=await fixture(t),io=app();
  issues.register(f.run,{errors:[f.error()]});
  io.visible=false;await issues.relay(f.run,f.binding,io);
  assert.equal(pushes(f.bot).length,0,'a send waiting for its read-back is not yet a failure');
  assert.equal(await issues.watchEnded(f.run,f.binding),null,'a watcher that exits while the run goes on is started again and its next round reads back');
  assert.equal(pushes(f.bot).length,0);
  fs.writeFileSync(path.join(f.run,'STOP'),'');
  assert.match(issues.status(f.run,f.binding).skillIssues.next,/1 筆登記沒送到長技能執行錯誤紀錄對話，1 筆還沒用小秘書請 Jay 轉到該對話/);
  assert.equal(await issues.watchEnded(f.run,{...f.binding,lane:{id:'WEB',task:f.run}}),null,'the integrating lane\'s watcher tells');
  await issues.watchEnded(f.run,f.binding);await issues.watchEnded(f.run,f.binding);
  assert.equal(pushes(f.bot).length,1);
  assert.match(pushes(f.bot)[0].text,/任務已結束，背景監看不會再送，請把內容轉到該對話。[\s\S]*原因：任務已停止，背景監看不會再送/);
  assert.match(issues.status(f.run,f.binding).skillIssues.next,/已用小秘書請 Jay 把內容轉到該對話。/);
});

// The first push told Jay the watcher sends it once the log conversation is set. A run that ends first leaves no round,
// so he hears once more.
// An older run is accepted without the closing check, so a registration can still be unread when it closes.
test('Jay, told a registration would be sent again, hears once more when the run closes first, and is asked to forward it',async t=>{
  const f=await fixture(t,{log:null,binding:{workflowRevision:undefined}}),io=app();
  issues.register(f.run,{errors:[f.error()]});
  await issues.relay(f.run,f.binding,io);
  assert.equal(pushes(f.bot).length,1);assert.match(pushes(f.bot)[0].text,/讀回確認收到才算送達。[\s\S]*（skillIssueThread），設定後背景監看下一輪就送/);
  assert.equal(await issues.watchEnded(f.run,f.binding),null,'while the run goes on, the next watcher sends it');
  save(path.join(f.run,'daemon-state.json'),{...read(path.join(f.run,'daemon-state.json')),phase:'accepted'});
  assert.match(issues.status(f.run,f.binding).skillIssues.next,/1 筆登記沒送到長技能執行錯誤紀錄對話，1 筆還沒用小秘書請 Jay 轉到該對話/,
    'being told it would be sent again is not being asked to forward it');
  await issues.watchEnded(f.run,f.binding);await issues.watchEnded(f.run,f.binding);
  assert.equal(pushes(f.bot).length,2,'one more push for the revision, not one per exit');
  assert.match(pushes(f.bot)[1].text,/任務已結束，背景監看不會再送，請把內容轉到該對話。[\s\S]*技能錯誤 watch-crash（第 1 版）[\s\S]*原因：任務已結案，背景監看不會再送/);
  assert.match(issues.status(f.run,f.binding).skillIssues.next,/已用小秘書請 Jay 把內容轉到該對話。/);
});

test('a recovered watch incident is put to the supervisor until it is judged a skill problem or not',async t=>{
  const f=await fixture(t);
  f.incidents([f.incident('watch-outage-a',{pendingAt:iso(f.base-29*MIN),closedAt:iso(f.base-20*MIN)}),
    f.incident('watch-outage-b',{pendingAt:iso(f.base-5*MIN)}),
    f.incident('watch-outage-c',{pendingAt:iso(f.base-28*MIN),closedAt:iso(f.base-27*MIN),ended:true}),
    f.incident('watch-outage-d',{pendingAt:iso(f.base-28*MIN),closedAt:iso(f.base-27*MIN),supervisorId:'another-supervisor'})]);
  const shown=issues.status(f.run,f.binding).skillIssues;
  assert.deepEqual(shown.unclassifiedIncidents.map(item=>item.id),['watch-outage-a'],'still open, closed by the run ending, or another supervisor\'s are not asked');
  assert.match(shown.next,/背景監看事故 watch-outage-a 已恢復，請判斷是不是技能問題/);
  const status=f.cli('status',[]);
  assert.equal(status.status,0,status.stderr);
  assert.deepEqual(JSON.parse(status.stdout).skillIssues.unclassifiedIncidents.map(item=>item.id),['watch-outage-a'],'status shows it to the supervisor');
  assert.throws(()=>issues.register(f.run,{incidents:[{id:'watch-outage-x',reason:'App 更新'}]}),/背景監看事故 watch-outage-x 不是本任務的/);
  assert.throws(()=>issues.register(f.run,{errors:[f.error({incidents:['watch-outage-x']})]}),/連到的背景監看事故不是本任務的：watch-outage-x/);
  assert.deepEqual(issues.register(f.run,{incidents:[{id:'watch-outage-a',reason:'App 更新後重啟，不是技能問題'}]}).classified,['watch-outage-a']);
  assert.deepEqual(issues.status(f.run,f.binding),{},'a judged incident is no longer asked');
  issues.register(f.run,{errors:[f.error({incidents:['watch-outage-a']})]});
  const ledger=f.ledger();
  assert.equal(ledger.incidents['watch-outage-a'],undefined);
  assert.deepEqual(ledger.incidentHistory.map(row=>[row.id,row.replacedBy]),[['watch-outage-a','error:watch-crash']],'the earlier judgement stays in the history');
  assert.match(issues.message(f.item('error','watch-crash')),/關聯的背景監看事故：\n- watch-outage-a（main，watcher_dead/);
  assert.throws(()=>issues.register(f.run,{incidents:[{id:'watch-outage-a',reason:'改判'}]}),/已連到技能錯誤 watch-crash/);
});

test('a V4 run cannot close without its closing statement, every receipt and every recovered incident judged',async t=>{
  const f=await fixture(t),decision={results:[{id:'A',status:'PASS'}]};
  assert.throws(()=>issues.closingCheck(f.run,f.binding,decision),/還不能結案，技能錯誤登記缺 1 項。1\. 還沒登記結案聲明/);
  assert.throws(()=>issues.register(f.run,{closing:{stalled:true,keys:[]}}),/這次沒有登記技能錯誤，結案聲明的 stalled 要寫 false/);
  assert.equal(issues.register(f.run,{closing:{stalled:false,keys:[]}}).closing,'recorded');
  assert.equal(issues.closingCheck(f.run,f.binding,decision),true);
  issues.register(f.run,{errors:[f.error()]});
  f.incidents([f.incident('watch-outage-a',{pendingAt:iso(f.base-29*MIN),closedAt:iso(f.base-20*MIN)})]);
  let refusal;
  try{issues.closingCheck(f.run,f.binding,decision);}catch(error){refusal=error.message;}
  assert.match(refusal,/^還不能結案，技能錯誤登記缺 3 項。/);
  assert.match(refusal,/之後技能錯誤登記有變動，現在的 key 是 watch-crash，請重新登記 closing/);
  assert.match(refusal,/這些登記還沒有回執 技能錯誤 watch-crash（第 1 版）/);
  assert.match(refusal,/恢復過的背景監看事故還沒歸類 watch-outage-a/);
  assert.throws(()=>issues.register(f.run,{closing:{stalled:true,keys:[]}}),/結案聲明的 keys 要正好是這次登記的全部技能錯誤 watch-crash/);
  assert.equal(issues.register(f.run,{closing:{stalled:true,keys:['watch-crash']},incidents:[{id:'watch-outage-a',reason:'App 更新後重啟'}]}).closing,'recorded');
  assert.throws(()=>issues.closingCheck(f.run,f.binding,decision),/缺 1 項。1\. 這些登記還沒有回執/);
  await deliver(f);
  assert.equal(issues.closingCheck(f.run,f.binding,decision),true);
  assert.match(issues.page(f.run,f.binding).join('\n'),/結案聲明：這次有技能錯誤卡住，登記 key watch-crash/);
});

test('every knowledge-recovery case this closing adopts, or already sent to the skill, needs its revision suggestion delivered first',async t=>{
  const f=await fixture(t);
  const verdict=n=>({kind:'verdict',criterionId:'A',outcome:'FAIL',source:'supervisor',eventId:'v'+n,at:iso(f.base-(50-n)*MIN)});
  fs.writeFileSync(path.join(f.run,'acceptance-history.jsonl'),[verdict(1),verdict(2)].map(row=>JSON.stringify(row)).join('\n')+'\n');
  save(path.join(f.run,'dispatch.json'),{acceptance:{items:[{id:'A',status:'PENDING'}]}});
  const [tracked]=require(path.join(dir,'knowledge-recovery.cjs')).status(f.run);
  assert.equal(tracked.status,'tracked');
  issues.register(f.run,{closing:{stalled:false,keys:[]}});
  assert.equal(issues.closingCheck(f.run,f.binding,{results:[{id:'A',status:'DEFERRED'}]}),true,'a case this closing does not adopt waits');
  assert.throws(()=>issues.closingCheck(f.run,f.binding,{results:[{id:'A',status:'PASS'}]}),
    new RegExp('知識回收還沒歸類 '+tracked.key+'，是技能問題就用 suggestions 登記改版建議（結案後背景監看停止就送不出去）'));
  const suggestion=(more={})=>({key:tracked.key,criterionId:'A',suggestion:'同一條文兩次不合格時，派工前先附最小重現步驟',review:f.retro,
    evidence:[{path:f.retro,sha256:sha(f.retro)}],...more});
  assert.throws(()=>issues.register(f.run,{suggestions:[suggestion({key:'not-a-case'})]}),/不是本任務的知識回收項目/);
  assert.throws(()=>issues.register(f.run,{suggestions:[suggestion({criterionId:'B'})]}),/條文（criterionId）要寫 A/);
  assert.throws(()=>issues.register(f.run,{suggestions:[suggestion({review:f.evidence})]}),/結案檢討路徑（review）寫 run 目錄內已存在的檔案絕對路徑/);
  const {suggestion:text,...blank}=suggestion();
  assert.throws(()=>issues.register(f.run,{suggestions:[blank]}),/缺少：改版建議內容（suggestion）/);
  // A misspelt field is refused, not dropped (independent check V23-6).
  assert.throws(()=>issues.register(f.run,{suggestions:[suggestion({reviewPath:f.retro})]}),new RegExp('改版建議 '+tracked.key+' 只收 key、criterionId、evidence、suggestion、review，不認得 reviewPath'));
  assert.deepEqual(issues.register(f.run,{suggestions:[suggestion()]}).recorded,['suggestion:'+tracked.key]);
  assert.match(issues.message(f.item('suggestion',tracked.key)),new RegExp('【長任務技能錯誤登記】改版建議，第 1 版[\\s\\S]*知識回收 key：'+tracked.key+'\\n條文：A\\n改版建議：同一條文兩次不合格時'));
  assert.throws(()=>issues.closingCheck(f.run,f.binding,{results:[{id:'A',status:'PASS'}]}),/這些登記還沒有回執 改版建議/);
  await deliver(f);
  assert.equal(issues.closingCheck(f.run,f.binding,{results:[{id:'A',status:'PASS'}]}),true);
  // A case whose skill receipt is already recorded (knowledge-recovery.cjs record) needs its suggestion too.
  save(path.join(f.run,'knowledge-recovery.json'),{'earlier-case':{skill:{result:'recorded',evidence:f.retro,at:iso(f.base)}}});
  assert.throws(()=>issues.closingCheck(f.run,f.binding,{results:[{id:'A',status:'PASS'}]}),/知識回收還沒歸類 earlier-case，/);
  issues.register(f.run,{suggestions:[suggestion({key:'earlier-case',criterionId:'Z'})]});
  await deliver(f);
  assert.equal(issues.closingCheck(f.run,f.binding,{results:[{id:'A',status:'PASS'}]}),true);
});

// The log conversation takes only the skill's own problems (main-line ruling 2026-12-19). A case the closing review
// files as a pure project problem is judged like a watch incident, reason kept here and nothing sent, and the run
// still cannot close while any case due is neither suggested nor judged.
test('a knowledge-recovery case judged a pure project problem keeps its reason, is never sent, and lets the run close',async t=>{
  const f=await fixture(t),pass={results:[{id:'A',status:'PASS'}]};
  const verdict=n=>({kind:'verdict',criterionId:'A',outcome:'FAIL',source:'supervisor',eventId:'v'+n,at:iso(f.base-(50-n)*MIN)});
  fs.writeFileSync(path.join(f.run,'acceptance-history.jsonl'),[verdict(1),verdict(2)].map(row=>JSON.stringify(row)).join('\n')+'\n');
  save(path.join(f.run,'dispatch.json'),{acceptance:{items:[{id:'A',status:'PENDING'}]}});
  const [due]=require(path.join(dir,'knowledge-recovery.cjs')).status(f.run);
  issues.register(f.run,{closing:{stalled:false,keys:[]}});
  let refusal;
  try{issues.closingCheck(f.run,f.binding,pass);}catch(error){refusal=error.message;}
  assert.match(refusal,new RegExp('缺 1 項。1\\. 知識回收還沒歸類 '+due.key+'，是技能問題就用 suggestions 登記改版建議'),'neither registered: the run cannot close');
  assert.match(refusal,/純專案技術問題就在 recoveries 記理由/);
  assert.throws(()=>issues.register(f.run,{recoveries:[{key:due.key}]}),/不是技能問題的知識回收每筆寫 \{"key":"知識回收 key","reason":"為什麼不是技能問題"\}/);
  assert.throws(()=>issues.register(f.run,{recoveries:[{key:'not-a-case',reason:'x'}]}),/知識回收 not-a-case 不是本任務的知識回收項目/);
  assert.throws(()=>issues.register(f.run,{recoveries:[{key:due.key,reason:'x',note:'y'}]}),new RegExp('知識回收 '+due.key+' 只收 key、reason，不認得 note'));
  const reason='純專案技術問題，測試資料的時區寫錯，派工、測試與驗收流程都沒有問題';
  assert.deepEqual(issues.register(f.run,{recoveries:[{key:due.key,reason}]}).recoveries,[due.key]);
  assert.equal(f.ledger().recoveries[due.key].reason,reason);
  assert.deepEqual(issues.register(f.run,{recoveries:[{key:due.key,reason}]}).unchanged,['recovery:'+due.key],'the same judgement sent again stays one');
  assert.equal(issues.closingCheck(f.run,f.binding,pass),true,'judged with its reason: the run can close');
  // Never sent, though this run names a log conversation: nothing waits for the watcher, nothing reaches Jay's phone.
  assert.equal(f.ledger().items.length,0);
  const io=await deliver(f);
  assert.deepEqual(io.sent,[]);
  assert.equal(pushes(f.bot).length,0);
  assert.deepEqual(issues.status(f.run,f.binding),{});
  // Judged the other way later: the suggestion replaces the judgement, which stays in the history, and a case whose
  // suggestion was registered cannot then be judged a project problem.
  const suggestion={key:due.key,criterionId:'A',suggestion:'同一條文兩次不合格時，派工前先附最小重現步驟',review:f.retro,evidence:[{path:f.retro,sha256:sha(f.retro)}]};
  issues.register(f.run,{suggestions:[suggestion]});
  assert.equal(f.ledger().recoveries[due.key],undefined);
  assert.equal(f.ledger().recoveryHistory.at(-1).replacedBy,'suggestion:'+due.key);
  assert.throws(()=>issues.register(f.run,{recoveries:[{key:due.key,reason}]}),/已登記改版建議，要改判就登記那筆改版建議的新版，寫明撤回與理由/);
  assert.throws(()=>issues.closingCheck(f.run,f.binding,pass),/這些登記還沒有回執 改版建議/);
});

test('guard.cjs refuses a Codex V4 acceptance until the skill-error checks pass; an older run closes as before',async t=>{
  // workflowRevision 4 alone turns the check on. The rest of the decision is the original flow's, as test_v4_add_root closes it.
  const f=await fixture(t,{binding:{workflowVersion:undefined,allowedRoots:undefined}});
  const binding={...f.binding,allowedRoots:[f.root,f.run]};save(path.join(f.run,'binding.json'),binding);
  const day=new Date(),parts=[day.getFullYear(),day.getMonth()+1,day.getDate()].map(n=>String(n).padStart(2,'0'));
  const home=path.join(f.root,'supervisor-home'),log=save(path.join(home,'sessions',...parts,'rollout-t-'+f.supervisorId+'.jsonl'),
    [{type:'session_meta',payload:{id:f.supervisorId}},{type:'turn_context',payload:{turn_id:'review-turn',model:'anthropic/claude-opus-5-5',effort:'high'}}]
      .map(row=>JSON.stringify({timestamp:iso(Date.now()-MIN),...row})).join('\n')+'\n');
  const source=path.join(f.root,'qa.txt'),candidate=save(path.join(f.root,'candidate.txt'),'alpha\nbeta\n'),proof=save(path.join(f.root,'readback.txt'),'alpha\nbeta\n');
  const manifest=save(path.join(f.root,'manifest.json'),{files:[{path:candidate,sha256:sha(candidate)}]}),revision='sha256:'+sha(manifest);
  const env={...process.env,CODEX_HOME:home};delete env.NODE_TEST_CONTEXT;delete env.CODEX_THREAD_ID;
  const restore=setEnv({CODEX_HOME:home});t.after(restore);
  const event={id:'executor-turn-1',kind:'submission',revision,manifest};
  // The submission the watcher made pending, as human QA binds to it.
  save(path.join(f.run,'daemon-state.json'),{...read(path.join(f.run,'daemon-state.json')),phase:'awaiting_decision',pending:event});
  const humanQA=require('./fixtures/human-final.cjs')({scripts:dir,run:f.run,env,log,revision,script:source,result:candidate,expected:'alpha LF beta LF',actual:'alpha\nbeta\n'});
  const decision={eventId:event.id,disposition:'accept',revision,humanQA,
    results:[{id:'A',status:'PASS',method:'Read the bytes back',expected:'alpha LF beta LF',actual:'alpha LF beta LF',evidence:[{path:proof,sha256:sha(proof)}]}]};
  const guard=require(path.join(dir,'guard.cjs')),contract=require(path.join(dir,'contract-state.cjs')).effective(f.run,binding);
  const older={...binding};delete older.workflowRevision;
  assert.equal(guard.validateDecision(older,contract,event,decision,[],f.run).disposition,'accept','an older run never asked for it');
  assert.throws(()=>guard.validateDecision(binding,contract,event,decision,[],f.run),/還不能結案，技能錯誤登記缺 1 項。1\. 還沒登記結案聲明/);
  issues.register(f.run,{closing:{stalled:false,keys:[]}});
  assert.equal(guard.validateDecision(binding,contract,event,decision,[],f.run).disposition,'accept');
});

// The real watcher with the mock App server: what it sends, where, and when it counts a receipt.
function watch(f,mock={}){
  const fixture=save(path.join(f.root,'mock.json'),{executorId:f.executorId,supervisorId:f.supervisorId,noTurn:true,...mock}),sent=path.join(f.root,'sent.json');
  const env={PATH:process.env.PATH,TMPDIR:os.tmpdir(),HOME:f.root,LANG:process.env.LANG||'en_US.UTF-8',...f.env,CODEX_HOME:f.root,
    OPENCODEX_OCX_BIN:path.join(f.root,'no-ocx'),CODEX_WATCH_IDLE_SLEEP_MS:'150',CODEX_SUPERVISOR_DECISION_POLL_MS:'100',LONG_TASK_LOST_IDLE_MS:'1',
    CODEX_APP_TOOLS_SERVER_PATH:path.join(__dirname,'mock-codex-app-server.cjs'),MOCK_CODEX_FIXTURE:fixture,MOCK_CODEX_SENT:sent};
  let output='';
  const child=spawn(process.execPath,[path.join(dir,'native-watch.cjs'),f.run],{env,stdio:['ignore','pipe','pipe']});
  f.children.push(child);for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>output+=chunk);
  const calls=()=>{try{return read(sent+'.args.json');}catch{return [];}};
  const reads=()=>{try{return read(path.join(f.run,'daemon-state.json')).reads||0;}catch{return 0;}};
  return {calls,reads,output:()=>output};
}

test('the watcher: with no log conversation set Jay hears once, and once it is set each revision is sent there and read back',async t=>{
  const f=await fixture(t,{log:null}),LOG='log-'+crypto.randomUUID();
  const register=input=>{const done=f.register(input);assert.equal(done.status,0,done.stderr);};
  register({errors:[f.error()]});
  const w=watch(f);
  await until(()=>pushes(f.bot).length===1,w.output);
  assert.match(pushes(f.bot)[0].text,/notify\.json 沒有設定長技能執行錯誤紀錄對話（skillIssueThread）/);
  const after=w.reads();await until(()=>w.reads()>=after+3,w.output);
  assert.equal(pushes(f.bot).length,1,'later rounds do not push it again');
  assert.equal(w.calls().filter(call=>call.prompt.includes('LONG_TASK_DELIVERY:skill-issue-')).length,0);
  f.configure({skillIssueThread:LOG});
  await until(()=>f.item('error','watch-crash').delivery.receivedAt,w.output);
  const first=f.item('error','watch-crash'),[sent]=w.calls().filter(call=>call.threadId===LOG);
  assert.equal(sent.prompt.split('\n')[0],'LONG_TASK_DELIVERY:'+first.delivery.id);
  for(const part of ['【長任務技能錯誤登記】技能錯誤，第 1 版','任務名稱：技能錯誤登記測試任務','codex://threads/'+f.supervisorId,'run 路徑：'+f.run,
    '實裝檔指紋 '+first.attached.version.fingerprint,'排除方式：改成證明遺失才重送','- '+f.evidence+'（SHA-256 '])assert.ok(sent.prompt.includes(part),part);
  register({errors:[f.error({fix:'改成證明遺失才重送，並在送出前記下送出時間'})]});
  await until(()=>f.item('error','watch-crash').revision===2&&f.item('error','watch-crash').delivery.receivedAt,w.output);
  const toLog=w.calls().filter(call=>call.threadId===LOG);
  assert.equal(toLog.length,2,'each revision is sent once');
  assert.match(toLog[1].prompt,/技能錯誤，第 2 版。取代 \S+ 登記的第 1 版，這版改了排除方式/);
  assert.equal(pushes(f.bot).length,1);
  assert.equal(read(path.join(f.run,'daemon-state.json')).skillIssueRelayError,undefined,w.output());
});

test('the watcher: a send that fails reaches Jay once, and the registration is sent again once its loss is proven',async t=>{
  const f=await fixture(t);
  // The log conversation has a rollout on this Mac and stays idle, so a send it never took in can be proven lost.
  const day=new Date(),parts=[day.getFullYear(),day.getMonth()+1,day.getDate()].map(n=>String(n).padStart(2,'0'));
  save(path.join(f.root,'sessions',...parts,'rollout-2026-12-19T00-00-00-'+f.log+'.jsonl'),JSON.stringify({type:'session_meta',payload:{id:f.log}})+'\n');
  const failures=save(path.join(f.root,'send-errors'),'1');
  issues.register(f.run,{errors:[f.error()]});
  const w=watch(f,{sendErrorFile:failures,sendErrorThread:f.log});
  await until(()=>f.item('error','watch-crash').delivery.receivedAt,w.output);
  const delivery=f.item('error','watch-crash').delivery;
  assert.equal(fs.readFileSync(failures,'utf8'),'0','the first send failed');
  assert.equal(delivery.attempts,2);assert.equal(delivery.lostAt.length,1);assert.equal(delivery.sendError,null);
  assert.equal(w.calls().filter(call=>call.threadId===f.log).length,1,'only the second send reached the log conversation');
  assert.equal(pushes(f.bot).length,1);
  assert.match(pushes(f.bot)[0].text,/原因：送不出去（send_message_to_thread: .*MCP error -32000: Codex app tool request failed[^\n]*），背景監看每輪讀回核對，證實沒送到就重送/);
});

test('the watcher: a registration still unread when the run is stopped reaches Jay once as the watcher ends',async t=>{
  const f=await fixture(t),gate=path.join(f.root,'receipt-gate');
  issues.register(f.run,{errors:[f.error()]});
  const w=watch(f,{receiptGate:gate});
  await until(()=>f.item('error','watch-crash').delivery.acceptedAt,w.output);
  const after=w.reads();await until(()=>w.reads()>=after+2,w.output);
  assert.equal(pushes(f.bot).length,0,'a send waiting for its read-back is not yet a failure');
  assert.equal(w.calls().filter(call=>call.threadId===f.log).length,1,'nor is it sent again without proof of loss');
  fs.writeFileSync(path.join(f.run,'STOP'),'');
  await until(()=>f.children.every(child=>child.exitCode!==null||child.signalCode),w.output);
  assert.equal(pushes(f.bot).length,1);assert.match(pushes(f.bot)[0].text,/原因：任務已停止，背景監看不會再送/);
  assert.equal(f.item('error','watch-crash').delivery.receivedAt,undefined);
});

// An older run closes without the closing check. Its watcher ends with the acceptance, by the same exit as here, where
// the watcher starts on the accepted run and ends at once.
test('the watcher: a registration still unread when the run is accepted reaches Jay once as the watcher ends',async t=>{
  const f=await fixture(t,{binding:{workflowRevision:undefined}});
  issues.register(f.run,{errors:[f.error()]});
  save(path.join(f.run,'daemon-state.json'),{...read(path.join(f.run,'daemon-state.json')),phase:'accepted'});
  const w=watch(f);
  await until(()=>f.children.every(child=>child.exitCode!==null||child.signalCode),w.output);
  assert.equal(pushes(f.bot).length,1,w.output());
  assert.match(pushes(f.bot)[0].text,/任務已結束，背景監看不會再送，請把內容轉到該對話。[\s\S]*原因：任務已結案，背景監看不會再送/);
  assert.equal(w.calls().filter(call=>call.threadId===f.log).length,0,'an accepted run sends nothing more');
  assert.match(issues.status(f.run,f.binding).skillIssues.next,/已用小秘書請 Jay 把內容轉到該對話。/);
});

