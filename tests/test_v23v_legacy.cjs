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

// Independent check (verify_23, fix rounds): what the release-note row 51 says about legacy runs, run for real.
test('legacy run: registering, sending and the no-log-chat push work, status shows a recovered incident if one exists, but no legacy path ever records one',async t=>{
  const legacy={workflowRevision:undefined,workflowVersion:10};
  const f=await fixture(t,{binding:legacy});
  assert.equal(read(path.join(f.run,'binding.json')).workflowRevision,undefined,'a legacy binding');
  assert.deepEqual(issues.register(f.run,{errors:[f.error()]}).recorded,['error:watch-crash'],'a legacy run can register');
  const io=await deliver(f);
  assert.equal(io.sent.length,1,'and the watcher relay sends it');
  assert.ok(f.item('error','watch-crash').delivery.receivedAt,'and records the receipt');
  f.incidents([f.incident('watch-outage-a',{pendingAt:iso(f.base-29*MIN),closedAt:iso(f.base-20*MIN)})]);
  const status=f.cli('status',[]);
  assert.equal(status.status,0,status.stderr);
  const shown=JSON.parse(status.stdout).skillIssues;
  console.log('LEGACY-STATUS '+JSON.stringify(shown));
  assert.deepEqual(shown.unclassifiedIncidents.map(item=>item.id),['watch-outage-a'],'status of a legacy run shows a recovered incident placed by hand');
  fs.rmSync(path.join(f.run,'watch-incidents.json'));
  const wi=require(path.join(dir,'watch-incidents.cjs')),binding=read(path.join(f.run,'binding.json')),state=read(path.join(f.run,'daemon-state.json')),now=Date.now();
  wi.observe(f.run,{binding,state,kind:'watcher_dead',since:now-30*MIN},now,10*MIN);
  assert.equal(fs.existsSync(path.join(f.run,'watch-incidents.json')),false,'observe records nothing for a legacy run');
  const checked=await require(path.join(dir,'watch-health.cjs')).check(f.run);
  console.log('LEGACY-CHECK '+JSON.stringify(checked));
  assert.equal(fs.existsSync(path.join(f.run,'watch-incidents.json')),false,'the watch-health check run-watch makes records nothing for a legacy run either');
  wi.observe(f.run,{binding:{...binding,workflowRevision:4},state,kind:'watcher_dead',since:now-30*MIN},now,10*MIN);
  const events=read(path.join(f.run,'watch-incidents.json')).events;
  console.log('V4-OBSERVE '+JSON.stringify(events));
  assert.equal(events.length,1,'the same call for a V4 binding records the incident');assert.ok(events[0].pendingAt);
});

test('legacy run without skillIssueThread: one registration pushes Jay once',async t=>{
  const f=await fixture(t,{log:null,binding:{workflowRevision:undefined,workflowVersion:10}});
  issues.register(f.run,{errors:[f.error()]});
  await deliver(f);await deliver(f);
  await until(()=>pushes(f.bot).length===1,()=>JSON.stringify(f.bot.messages));
  await delay(300);
  assert.equal(pushes(f.bot).length,1,'once');
  console.log('LEGACY-PUSH '+JSON.stringify(pushes(f.bot)[0].text));
});


// Independent check (verify_23, fix rounds; V23-18, V23-21): a send is sent again only once provenLost proves its loss,
// and the push and status take the reason from that same check. With no rollout of the log conversation here, or a read
// of it that failed this round, no loss can be proven, so nothing is sent again and both say so. A later round that
// reads the chat clears the warning. The stand-in reports like the watcher's provenLost: no rollout here sets note.why,
// a failed read throws.
test('a refused send that no loss can be proven for is never resent, the push and status say why, and a round that reads the chat clears it',async t=>{
  const f=await fixture(t);
  issues.register(f.run,{errors:[f.error()]});
  const io={sent:[],noLog:true,readFail:null,failSend:'thread unavailable',
    send:async(thread,prompt)=>{if(io.failSend)throw Error(io.failSend);io.sent.push({thread,prompt});},
    confirmed:async(thread,id)=>{if(io.readFail)throw Error(io.readFail);return io.sent.some(item=>item.thread===thread&&item.prompt.split('\n')[0]==='LONG_TASK_DELIVERY:'+id);},
    lost:async(thread,id,at,note)=>{if(io.noLog){note.why='noLocalLog';return false;}if(io.readFail)throw Error(io.readFail);return false;}};
  for(let round=0;round<4;round++)await issues.relay(f.run,f.binding,io);
  await until(()=>pushes(f.bot).length===1,()=>JSON.stringify(f.bot.messages));
  const d=f.item('error','watch-crash').delivery;
  console.log('NO-RESEND attempts='+d.attempts+' sent='+io.sent.length+' sendError='+d.sendError);
  console.log('NO-RESEND-PUSH '+JSON.stringify(pushes(f.bot)[0].text));
  assert.equal(d.attempts,1,'tried once in four rounds');assert.equal(io.sent.length,0);
  assert.match(pushes(f.bot)[0].text,/原因：送不出去（thread unavailable），收件對話在本機找不到紀錄，背景監看證明不了沒送到，不會自動重送，請核對 notify\.json 的 skillIssueThread/);
  const next=()=>{const status=f.cli('status',[]);assert.equal(status.status,0,status.stderr);return JSON.parse(status.stdout).skillIssues.next;};
  const shown=next();
  console.log('NO-RESEND-STATUS '+JSON.stringify(shown));
  assert.match(shown,/1 筆送往的收件對話在本機找不到紀錄（thread unavailable），背景監看證明不了沒送到，不會自動重送，請核對 notify\.json 的 skillIssueThread/);
  // The chat has a rollout here, but the App answers thread not found to both the read and the send (V23-21).
  io.noLog=false;io.readFail='read_thread: thread not found';io.failSend='send_message_to_thread: thread not found';
  issues.register(f.run,{errors:[f.error({key:'dashboard-stale'})]});
  await issues.relay(f.run,f.binding,io);
  await until(()=>pushes(f.bot).length===2,()=>JSON.stringify(f.bot.messages));
  console.log('UNREADABLE-PUSH '+JSON.stringify(pushes(f.bot)[1].text));
  assert.match(pushes(f.bot)[1].text,/技能錯誤 dashboard-stale（第 1 版）[\s\S]*原因：送不出去（send_message_to_thread: thread not found），這一輪讀不到收件對話（read_thread: thread not found），讀得到之前背景監看證明不了沒送到，不會自動重送，請核對 notify\.json 的 skillIssueThread/);
  const unreadable=next();
  console.log('UNREADABLE-STATUS '+JSON.stringify(unreadable));
  assert.match(unreadable,/2 筆送往的收件對話在背景監看最近一輪讀不到（read_thread: thread not found），讀得到之前證明不了沒送到，不會自動重送，請核對 notify\.json 的 skillIssueThread/);
  assert.doesNotMatch(unreadable,/在本機找不到紀錄/,'the chat has a rollout here now');
  assert.equal(io.sent.length,0);assert.equal(f.item('error','watch-crash').delivery.attempts,1);
  // A later round reads the chat. Nothing is proven lost yet, so nothing is sent again, and the warning goes.
  io.readFail=null;io.failSend='App 工具請求失敗';
  issues.register(f.run,{errors:[f.error({key:'third-one'})]});
  await issues.relay(f.run,f.binding,io);
  await until(()=>pushes(f.bot).length===3,()=>JSON.stringify(f.bot.messages));
  assert.match(pushes(f.bot)[2].text,/技能錯誤 third-one（第 1 版）[\s\S]*原因：送不出去（App 工具請求失敗），背景監看每輪讀回核對，證實沒送到就重送/);
  const readable=next();
  console.log('READABLE-STATUS '+JSON.stringify(readable));
  assert.doesNotMatch(readable,/不會自動重送|最近一輪讀不到/,'a round that reads the chat clears the warning');
  assert.ok(!f.item('error','watch-crash').delivery.readError,'and the ledger no longer holds the old read error');
  assert.equal(io.sent.length,0,'nothing was proven lost, so nothing was sent again');
});


test('verify_23 extra: only the order of skillFiles changed, and an unknown field inside a recovery',async t=>{
  const f=await fixture(t);
  issues.register(f.run,{errors:[f.error({skillFiles:['native-watch.cjs','skill-issues.cjs']})]});
  const again=issues.register(f.run,{errors:[f.error({skillFiles:['skill-issues.cjs','native-watch.cjs']})]});
  console.log('SKILLFILES-ORDER '+JSON.stringify({updated:again.updated,unchanged:again.unchanged,revision:f.item('error','watch-crash').revision}));
  console.log('SKILLFILES-ORDER-HEAD '+issues.message(f.item('error','watch-crash')).split('\n')[0]);
  let refused='';try{issues.register(f.run,{recoveries:[{key:'k1',reason:'r',extra:1}]});}catch(error){refused=error.message;}
  console.log('RECOVERY-EXTRA '+refused);
  assert.match(refused,/extra/);
});


// Independent check (verify_23, fix rounds; V23-19): only a Codex V4 run's accept checks the receipts (guard.cjs), so a
// legacy run waiting for one is told what happens at its end, and a V4 run that its closing needs it.
test('a legacy run waiting for its receipt is told what happens at its end, and only a V4 run that the closing needs it',async t=>{
  const f=await fixture(t,{binding:{workflowRevision:undefined,workflowVersion:10}});
  issues.register(f.run,{errors:[f.error()]});
  const io=app();io.visible=false;await issues.relay(f.run,f.binding,io);
  const status=f.cli('status',[]);assert.equal(status.status,0,status.stderr);
  const next=JSON.parse(status.stdout).skillIssues.next;
  console.log('LEGACY-WAITING '+JSON.stringify(next));
  assert.doesNotMatch(next,/結案前要全部收到/);
  assert.match(next,/^1 筆登記等背景監看送達並讀回確認，舊案結案不核對回執，任務停止或結案時還沒收到的，背景監看結束前會用小秘書請 Jay 轉到該對話。/);
  assert.match(issues.status(f.run,{...f.binding,workflowRevision:4}).skillIssues.next,/^1 筆登記等背景監看送達並讀回確認，結案前要全部收到。/);
});

