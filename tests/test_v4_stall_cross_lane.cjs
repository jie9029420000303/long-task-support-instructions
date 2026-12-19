'use strict';
// R5L-5 (Jay 2026-12-19, flowchart V5 group 22). A lane that never confirms a cross-lane row (its ruling on a shared
// review, or a handoff) has its own clock wake the supervisor about it twice, and then nobody. The whole-task stall
// notice told Jay only of questions waiting on him, and any open row counted as work still to move, so a row the
// supervisor did not handle after both wakes (as when its account usage runs out) left the lane and the whole task
// waiting with nobody told. Each test says why the behaviour matters to a run:
// - a task stopped behind such a row tells Jay once, on each platform's channel (Codex: Veda's background thread,
//   Claude Code: Jay's bot), naming the lane, the row, its last wake and the supervisor chat, so he can look at once;
// - a row the supervisor handled (reassigned, or received by its lane) and a task with anything still to move page
//   nobody: a notice there would be a false alarm, and Jay would learn to ignore the real one;
// - behind such a row, a blocked package holds nothing, whether it waits on an outside result, a clause's time or
//   anything else (Jay 2026-12-19, option C): it has no work to do now and the row does not move by itself, so an
//   outside result due in days would have kept Jay from hearing of the row; a stall on Jay's questions alone still
//   counts such a package as able to move;
// - the same stall is told once, and another row overdue twice in it is told again: the bot skips a push whose key it
//   has seen and the key counted only the questions, so the second row would never have reached his phone;
// - a stall on Jay's questions reads word for word as before;
// - on the bot, which folds the notice into one line, every stuck package and late row still stands apart; the notice
//   says only what the program recorded (two wakes, no receipt from the lane yet), and the second wake tells the
//   supervisor that the program, not it, tells Jay of a row left so.
// The rulings, receipts and lane clocks run through the official entry points: the lane fixture of
// test_v4_lane_dispositions.cjs (its helpers, everything before its tests, are loaded as they are). Every notice goes to
// a stand-in: a recorded sendToThread for Veda's thread and a local server for the bot.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http');
const source=fs.readFileSync(path.join(__dirname,'test_v4_lane_dispositions.cjs'),'utf8');
const prefix=source.slice(0,source.indexOf("for(const platform of ['codex','claude-code']){"));
const {fixture,sharedFact,tick,waited,earlierRow,save,read,SUP,ids}=new Function('require','__dirname','module','exports',
  prefix+'\nreturn {fixture,sharedFact,tick,waited,earlierRow,save,read,SUP,ids};')(require,__dirname,module,exports);
const repo=path.resolve(__dirname,'..'),MIN=60000;
const scripts=platform=>path.join(repo,platform==='codex'?'codex/.agents':'claude-code/.claude','skills/long-task-supervisor/scripts');
// Taipei wall time, as Jay reads it in the notice.
const clock=ms=>new Date(ms).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
const row=(f,key)=>read(path.join(f.task,'cross-lane-work.json'))[key];
// The bot gets the notice as one line (stall.cjs toJay clips it), Veda's thread gets it as written: parts are compared
// with their spacing folded, and the Codex notice is checked for its lines on its own.
const flat=value=>String(value).replace(/\s+/g,' ').trim(),has=(body,part)=>flat(body).includes(flat(part));
const question=(key,ask)=>({key,kind:'gate',ask,recommend:'A 進正式實作',why:'核准關卡是你在契約自設的',options:['A 進正式實作','B 再做三張'],
  status:'open',raisedAt:new Date(0).toISOString(),updatedAt:new Date(0).toISOString(),presentedAt:null,answer:null,withdrawn:null,history:[]});

// A stand-in for api.telegram.org that records each push.
async function telegram(t){
  const messages=[];
  const server=http.createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
    messages.push(JSON.parse(body||'{}'));res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,result:{}}));});});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return {messages,url:'http://127.0.0.1:'+server.address().port};
}
// The user-level settings of one test point at stand-ins only: Veda's background thread and Jay's bot.
async function channels(t,home){
  const bot=await telegram(t),config=save(path.join(home,'notify.json'),{telegram:{keychainService:'qa.telegram',keychainAccount:'qa',chatId:'4242'},stallNotifyThread:'veda-background'});
  const values={LONG_TASK_NOTIFY_CONFIG:config,LONG_TASK_TELEGRAM_TOKEN:'123:qa-token',LONG_TASK_TELEGRAM_API:bot.url,LONG_TASK_NOTIFY_RETRY_MS:'10',LONG_TASK_NOTIFY_DISABLE:undefined};
  const old=Object.fromEntries(Object.keys(values).map(key=>[key,process.env[key]]));
  for(const [key,value] of Object.entries(values))if(value===undefined)delete process.env[key];else process.env[key]=value;
  t.after(()=>{for(const [key,value] of Object.entries(old))if(value===undefined)delete process.env[key];else process.env[key]=value;});
  return {bot,veda:[]};
}
// One round of the integrating watcher's stall notice, called as each platform's watcher calls it: native-watch with
// its send_message_to_thread (here recorded, or refusing with vedaFails as when Veda's thread is unreachable), claude-watch
// without one. The notice outcome, or null when nothing is due.
function watcher(platform,stall,run,binding,ch,{vedaFails=false}={}){
  const sendToThread=platform==='codex'?async(threadId,prompt)=>{if(vedaFails)throw Error('qa: thread unavailable');ch.veda.push({threadId,prompt});}:null;
  const options=platform==='codex'?{title:'監督 QA',supervisorId:SUP,platform:'codex',sendToThread}:{title:'Claude 的監督對話',supervisorId:SUP,platform:'claude'};
  const bodies=()=>platform==='codex'?ch.veda.map(item=>item.prompt):ch.bot.messages.map(item=>item.text);
  return {bodies,options,notice:async(state,now=Date.now())=>{
    const found=stall.check(run,binding,state,{now});
    if(!found||!stall.due(state,found,now))return null;
    return stall.tell(run,state,found,{...options,now});
  }};
}

// The ruling of a shared review on A: main and WEB acknowledge, OPS re-verifies in its own environment.
const ruling={reply:'整合線與 WEB 知悉。OPS 在自己的環境補驗 A。',disposition:'reply',
  laneDispositions:[{lane:'WEB',action:'acknowledge'},{lane:'main',action:'acknowledge'},{lane:'OPS',action:'reverify',instruction:'在 OPS 環境補驗 A 並附實測原件'}]};
// The lane's own clock wakes the supervisor about the row at its deadline, and again a full deadline later; the second
// wake is the last (instructions.cjs).
async function wake(platform,f,lane,key,misses){
  if(misses===1)waited(f,lane,31);else earlierRow(f,key,31);
  const notice=await tick(platform,f,lane);
  assert.equal(notice?.misses,misses);assert.equal(row(f,key).overdue.misses,misses);
  return notice;
}
// main and WEB confirm theirs; OPS never does, and its clock wakes the supervisor about it (twice unless told otherwise).
// The last wake comes back as the supervisor got it.
async function stalled(t,platform,{wakes=2}={}){
  const f=fixture(t,platform),event=sharedFact(f);
  f.ok(f.decide('main',ruling).result);await f.apply(event,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=3});
  const mine=lane=>f.rows().find(r=>r.lane===lane);
  for(const lane of ['WEB','main'])f.ok(f.receipt(lane,{key:mine(lane).key,operation:'receive'}));
  const ops=mine('OPS');let last=null;
  for(let n=1;n<=wakes;n++)last=await wake(platform,f,'OPS',ops.key,n);
  return {f,ops,stall:f.mod('stall'),last};
}
// Every lane quiet since at, as its watcher saved it: no event waiting for the supervisor or being delivered, no executor
// in a tool call. On Claude Code this is also the supervisor ruling its second wake and leaving the row as it was. main's
// state is the integrating watcher's own, kept between rounds as that watcher keeps it.
function quiet(f,at,main=f.state(f.task)){
  for(const [lane,run] of Object.entries(f.runs)){
    const s=lane==='main'?main:f.state(run);
    Object.assign(s,{phase:'watching',pending:null,inflight:null,eventQueue:[],openTools:{},checkedWait:null,
      lastExecutorActivityAt:at,lastSubagentActivityAt:0,lastProcessActivityAt:0});
    save(path.join(run,'daemon-state.json'),s);
  }
  return main;
}
// One change to a lane's saved state (main's is the watcher's own object) or dispatch snapshot, and its undo.
function patchState(f,lane,main,fields){
  if(lane==='main'){const old=Object.fromEntries(Object.keys(fields).map(key=>[key,main[key]]));Object.assign(main,fields);return ()=>Object.assign(main,old);}
  const file=path.join(f.runs[lane],'daemon-state.json'),before=fs.readFileSync(file);save(file,{...read(file),...fields});return ()=>fs.writeFileSync(file,before);
}
function patchPackages(f,lane,packages){
  const file=path.join(f.runs[lane],'dispatch.json'),before=fs.readFileSync(file),snapshot=read(file);
  save(file,{...snapshot,packages:{...snapshot.packages,...packages}});return ()=>fs.writeFileSync(file,before);
}

for(const platform of ['codex','claude-code']){
  test(platform+': a task stopped behind a row its lane never confirmed after two wakes tells Jay once, with the lane, the row, its last wake and the supervisor chat',async t=>{
    const {f,ops,stall,last}=await stalled(t,platform),T0=Date.now()-20*MIN,state=quiet(f,T0),binding=f.binding(f.task);
    // The second wake tells the supervisor that the program, not it, tells Jay of a row left so once the task stops: no
    // second notice from the supervisor, and no belief that Jay never hears of it.
    assert.match(last.handling,/不通知使用者/);
    assert.match(last.handling,/再過 10 分鐘仍在等接手線登記收到，而且整個任務停住時，背景程式會通知 Jay/);
    const ch=await channels(t,f.home),w=watcher(platform,stall,f.task,binding,ch);
    assert.equal(stall.check(f.task,binding,state),null,'right after the second wake the supervisor still has the stall time to handle the row');
    earlierRow(f,ops.key,11);
    const found=stall.check(f.task,binding,state),at=Date.parse(row(f,ops.key).overdue.at);
    assert.ok(found,'the whole task stopped behind a row nobody handled: Jay has to hear it, or the task waits for good');
    assert.equal(found.since,T0,'the stall starts at the last activity on the executor side');
    assert.deepEqual(found.open,[]);
    assert.deepEqual(found.crossLane.map(item=>[item.key,item.at]),[[ops.key,at]],'the last wake as the row records it');
    assert.equal(found.crossLane[0].what,'OPS 線補驗條文 A（待接手線確認收到）：在 OPS 環境補驗 A 並附實測原件','the row in the words of the supervisor\'s overdue wake');
    const outcome=await w.notice(state);
    assert.equal(outcome?.ok,true);
    if(platform==='codex'){assert.deepEqual(ch.veda.map(item=>item.threadId),['veda-background']);assert.equal(ch.bot.messages.length,0,'Veda took it; the bot stays quiet');}
    else{assert.equal(outcome.channel,'telegram');assert.equal(ch.bot.messages.length,1);assert.match(w.bodies()[0],/^（Claude Code 沒有送 Codex 對話的通道，改用小秘書推播）\s/);}
    const body=w.bodies()[0];
    for(const part of [(platform==='codex'?'【開發任務停住，跨線待辦逾時沒人處理】『監督 QA』':'【開發任務停住，跨線待辦逾時沒人處理】『Claude 的監督對話』'),
      platform==='codex'?'監督對話：codex://threads/'+SUP:'監督對話：Claude Code 監督對話（session '+SUP+'）',
      '從 '+clock(T0)+' 起停住：執行端與子代理都沒有可以繼續做的工作，剩下的跨線待辦已逾時叫醒監督兩次，接手線仍未登記收到。',
      '卡住的工作：（派工快照沒有列出）','逾時兩次沒人處理的跨線待辦 1 項：',
      '1. OPS 線補驗條文 A（待接手線確認收到）：在 OPS 環境補驗 A 並附實測原件\n最後一次逾時：'+clock(at),
      '跨線待辦怎麼處理由監督決定，Jay 可以到上面的監督對話查看。'])assert.ok(has(body,part),part+'\n---\n'+body);
    if(platform==='codex')assert.ok(body.includes('\n\n逾時兩次沒人處理的跨線待辦 1 項：\n\n1. OPS 線補驗條文 A（待接手線確認收到）：在 OPS 環境補驗 A 並附實測原件\n最後一次逾時：'+clock(at)+'\n\n'),body);
    assert.doesNotMatch(body,/；|;/,'plain sentences without semicolons');
    assert.ok(!body.includes(ops.key),'no internal key');
    assert.doesNotMatch(body,/等 Jay 回答|未決題/,'it asks Jay nothing that is not there');
    const log=fs.readFileSync(path.join(f.task,stall.LOG),'utf8').trim().split('\n').map(line=>JSON.parse(line));
    assert.deepEqual(log.map(item=>[item.keys,item.crossLane,item.ok]),[[[],[ops.key],true]],'each notice is on the run\'s record with the row it told');
    assert.equal(await w.notice(state),null,'the same stall is told once');
    assert.equal(await w.notice(state,Date.now()+30*MIN),null,'however long it lasts');
    assert.equal(w.bodies().length,1);
    // The executor's side moved and stopped again behind the same row: a new stall counts afresh, as with questions.
    quiet(f,Date.now()-12*MIN,state);
    assert.equal((await w.notice(state))?.ok,true);assert.equal(w.bodies().length,2);
  });

  test(platform+': the supervisor\'s handling ends it: a reassigned row pages nobody until it too is woken about twice, and a row its lane received pages nobody',async t=>{
    const {f,ops,stall}=await stalled(t,platform);earlierRow(f,ops.key,11);
    const T0=Date.now()-20*MIN,state=quiet(f,T0),binding=f.binding(f.task),ch=await channels(t,f.home),w=watcher(platform,stall,f.task,binding,ch);
    assert.equal((await w.notice(state))?.ok,true);
    // R6L-8's reassignment, the supervisor's own handling of a lane that never answers.
    const made=f.ok(f.receipt('main',{operation:'dispose',replaces:ops.key,reason:'OPS 兩次逾時沒有回應',action:'reverify',instruction:'在 WEB 環境補驗 A 並附實測原件',assignee:'WEB'},SUP));
    assert.deepEqual([row(f,ops.key).state,made.owner,made.state],['closed','WEB','assigned']);
    assert.equal(stall.check(f.task,binding,state),null,'handled: the new row has a lane to act on it and a deadline of its own');
    await wake(platform,f,'WEB',made.key,1);
    assert.equal(stall.check(f.task,binding,quiet(f,T0,state)),null,'one wake is the supervisor\'s to reroute');
    await wake(platform,f,'WEB',made.key,2);earlierRow(f,made.key,11);
    quiet(f,T0,state);
    const again=stall.check(f.task,binding,state);
    assert.equal(again?.since,state.stallNotice.since,'nothing moved on the executor side: the same stall');
    assert.deepEqual(again.crossLane.map(item=>item.key),[made.key],'the old row is closed; only the reassigned one is late');
    assert.equal((await w.notice(state))?.ok,true,'another row overdue twice in the same stall is told');
    assert.equal(w.bodies().length,2,'and reaches Jay: the bot skipped it as the same push when the key counted only the questions');
    assert.ok(has(w.bodies()[1],'1. WEB 線補驗條文 A（給 OPS 線的補驗，由 WEB 線接手，待接手線確認收到）：在 WEB 環境補驗 A 並附實測原件\n最後一次逾時：'+clock(Date.parse(row(f,made.key).overdue.at))),w.bodies()[1]);
    assert.equal(await w.notice(state),null,'told once');
    f.ok(f.receipt('WEB',{key:made.key,operation:'receive'}));
    assert.equal(stall.check(f.task,binding,state),null,'WEB received it: its lane acts on it now');
    assert.equal(w.bodies().length,2);
  });

  test(platform+': a task with anything still to move pages nobody, and a package waiting on another lane is listed as stuck',async t=>{
    const {f,ops,stall}=await stalled(t,platform),binding=f.binding(f.task);
    // Claude Code's watcher holds the second wake as the supervisor's event until it is ruled; the clock has stopped for it.
    if(platform==='claude-code'){
      assert.ok(f.state(f.runs.OPS).pending?.instructionOverdue,'the second wake waits for the supervisor');
      const held=f.state(f.task);Object.assign(held,{lastExecutorActivityAt:Date.now()-20*MIN,pending:null,inflight:null,eventQueue:[],openTools:{}});
      earlierRow(f,ops.key,11);assert.equal(stall.check(f.task,binding,held),null,'an event waiting for the supervisor is work to come');
    }else earlierRow(f,ops.key,11);
    const state=quiet(f,Date.now()-20*MIN),check=(options={})=>stall.check(f.task,binding,state,{now:Date.now(),...options});
    assert.ok(check(),'stopped: every case below changes one thing of it');
    const cases=[
      ['OPS\'s second wake still waiting for the supervisor\'s ruling',()=>patchState(f,'OPS',state,{pending:{id:'progress-wake-2',kind:'progress_review',reasons:['instruction_overdue']}})],
      ['a message being delivered in WEB',()=>patchState(f,'WEB',state,{inflight:{key:'cross-delivery'}})],
      ['WEB\'s executor inside a tool call',()=>patchState(f,'WEB',state,{openTools:{call:{name:'exec_command'}}})],
      ['main\'s executor moved 5 minutes ago',()=>patchState(f,'main',state,{lastExecutorActivityAt:Date.now()-5*MIN})],
      ['an OPS subagent wrote 3 minutes ago',()=>patchState(f,'OPS',state,{lastSubagentActivityAt:Date.now()-3*MIN})],
      ['main waits on a checked outside result',()=>patchState(f,'main',state,{checkedWait:{kind:'external_result'}})],
      ['a ready package in WEB',()=>patchPackages(f,'WEB',{ready:[{id:'WP-W2'}]})],
      ['a package in flight in OPS',()=>patchPackages(f,'OPS',{inFlight:[{id:'WP-O2'}]})],
      ['a returned package main has not integrated',()=>patchPackages(f,'main',{returned:[{id:'WP-M2',integrated:false}]})],
      ['Jay paused the task',()=>{const file=save(path.join(f.task,'PAUSED.json'),{quote:'先暫停',at:new Date().toISOString()});return ()=>fs.rmSync(file);}]];
    for(const [why,change] of cases){
      const undo=change();
      try{assert.equal(check(),null,why);}finally{undo();}
      assert.ok(check(),'stopped again once undone: '+why);
    }
    assert.equal(check({paused:true}),null,'the watcher\'s own pause');
    // Behind the late row a package waiting on an outside result or on a clause's time holds nothing (option C); it is
    // listed as stuck. Before, an outside result kept the notice back until it came, which could be days.
    for(const [kind,reason] of [['external','等廠商回傳測試帳號'],['time','條文要求部署後觀察 24 小時']]){
      const undo=patchPackages(f,'WEB',{blocked:[{id:'WP-W3',kind,blockedReason:reason}]});
      const found=check();undo();
      assert.deepEqual(found?.stuck,['WEB／WP-W3：'+reason],kind+' does not hold the notice behind a late row');
    }
    // A package that waits on the late row is stuck behind it, and Jay sees what it holds up.
    const undo=patchPackages(f,'WEB',{blocked:[{id:'WP-W4',kind:'dependency',blockedReason:'等 OPS 補驗 A 的結果'}]});
    const found=check();undo();
    assert.deepEqual(found?.stuck,['WEB／WP-W4：等 OPS 補驗 A 的結果']);
    assert.ok(stall.text(found,{title:'監督 QA',supervisorId:SUP,platform:platform==='codex'?'codex':'claude'}).includes('卡住的工作：WEB／WP-W4：等 OPS 補驗 A 的結果\n\n逾時兩次沒人處理的跨線待辦 1 項：'));
    f.ok(f.receipt('OPS',{key:ops.key,operation:'receive'}));
    assert.equal(check(),null,'OPS received its row: its lane acts on it now');
  });

  test(platform+': another row overdue twice in the same stall is told again with every late row; one not yet overdue twice holds the notice',async t=>{
    const {f,ops,stall}=await stalled(t,platform);earlierRow(f,ops.key,11);
    const T0=Date.now()-20*MIN,state=quiet(f,T0),binding=f.binding(f.task),ch=await channels(t,f.home),w=watcher(platform,stall,f.task,binding,ch);
    assert.equal((await w.notice(state))?.ok,true);
    // main hands B's candidate to OPS (R6L-6); OPS's clock times the handoff as its own row.
    const evidence=save(path.join(f.task,'handoff-proof.json'),{built:'candidate B'});
    const handoff=f.ok(f.receipt('main',{operation:'handoff',owner:'OPS',criterionId:'B',commit:'abc1234',reason:'OPS 驗 B 的整合候選',evidence:[evidence]},ids.main));
    assert.equal(stall.check(f.task,binding,state),null,'a row OPS has not been woken about twice can still move');
    await wake(platform,f,'OPS',handoff.key,1);
    assert.equal(stall.check(f.task,binding,quiet(f,T0,state)),null);
    await wake(platform,f,'OPS',handoff.key,2);earlierRow(f,handoff.key,11);
    const found=stall.check(f.task,binding,quiet(f,T0,state));
    assert.deepEqual(found?.crossLane.map(item=>item.key).sort(),[ops.key,handoff.key].sort());
    assert.equal(found.since,T0,'the same stall');
    assert.equal(stall.due(state,found),true,'a row not told yet');
    assert.equal((await w.notice(state))?.ok,true);
    const body=w.bodies()[1];
    assert.equal(w.bodies().length,2,'it reaches Jay on the bot too');
    assert.ok(has(body,'逾時兩次沒人處理的跨線待辦 2 項：'),body);
    assert.ok(has(body,'OPS 線補驗條文 A（待接手線確認收到）：在 OPS 環境補驗 A 並附實測原件'),'every late row again, as a question added to a stall brings the whole list');
    assert.ok(has(body,'OPS 線交接條文 B（待接手線確認收到）：OPS 驗 B 的整合候選\n最後一次逾時：'+clock(Date.parse(row(f,handoff.key).overdue.at))),body);
    assert.doesNotMatch(body,/；|;/);
    assert.equal(await w.notice(state),null,'told once');
  });

  test(platform+': a stall on Jay\'s questions reads word for word as before; with a late row too, the questions lead and the row follows',async t=>{
    const stall=require(path.join(scripts(platform),'stall.cjs')),since=Date.parse('2026-12-19T02:00:00Z');
    const q=question('gate-1','新讀法三張小實驗結果，可以進正式實作嗎？'),many=Array.from({length:10},(_,i)=>'WP-'+(i+1)+'：等 Jay 核准');
    const block='1. 新讀法三張小實驗結果，可以進正式實作嗎？\n建議：A 進正式實作\n原因／影響：核准關卡是你在契約自設的\n選項：A 進正式實作／B 再做三張';
    const before=(where,stuck)=>['【開發任務停住，等 Jay 回答】『監督 QA』','監督對話：'+where,'從 '+clock(since)+' 起停住：執行端與子代理都沒有可以繼續做的工作，剩下的都在等 Jay 回答。',
      '卡住的工作：'+stuck,'未決題 1 題：',block,'Jay 點上面的連結，直接在監督對話回答，例如「1 照建議、2 選 B」。'].join('\n\n');
    const eight=many.slice(0,8).join('；')+'；另有 2 項';
    assert.equal(stall.text({since,open:[q],stuck:many,crossLane:[]},{title:'監督 QA',supervisorId:'sup-1',platform:'codex'}),before('codex://threads/sup-1',eight));
    assert.equal(stall.text({since,open:[q],stuck:many},{title:'監督 QA',supervisorId:'sup-1',platform:'codex'}),before('codex://threads/sup-1',eight),'a caller without the new field');
    assert.equal(stall.text({since,open:[q],stuck:[],crossLane:[]},{title:'監督 QA',supervisorId:'sup-1',platform:'claude'}),before('Claude Code 監督對話（session sup-1）','（派工快照沒有列出）'));
    // In a lane task: a row woken once still holds the notice as before; overdue twice, it joins the questions.
    const {f,ops}=await stalled(t,platform,{wakes:1}),binding=f.binding(f.task),lane=f.mod('stall');
    save(path.join(f.task,'pending-decisions.json'),{schema:1,items:[q]});
    const state=quiet(f,Date.now()-20*MIN);
    assert.equal(lane.check(f.task,binding,state),null,'OPS\'s row can still move: the supervisor reroutes it after the first wake');
    await wake(platform,f,'OPS',ops.key,2);earlierRow(f,ops.key,11);quiet(f,state.lastExecutorActivityAt,state);
    const found=lane.check(f.task,binding,state);
    assert.deepEqual([found?.open.map(item=>item.key),found?.crossLane.map(item=>item.key)],[['gate-1'],[ops.key]]);
    const ch=await channels(t,f.home),w=watcher(platform,lane,f.task,binding,ch);
    assert.equal((await w.notice(state))?.ok,true);
    const body=flat(w.bodies()[0]),order=['【開發任務停住，等 Jay 回答】','剩下的都在等 Jay 回答，也有跨線待辦已逾時叫醒監督兩次，接手線仍未登記收到。','未決題 1 題：',block,
      '逾時兩次沒人處理的跨線待辦 1 項：','1. OPS 線補驗條文 A（待接手線確認收到）','Jay 點上面的連結，直接在監督對話回答','跨線待辦怎麼處理由監督決定'].map(part=>body.indexOf(flat(part)));
    assert.ok(order.every((at,i)=>at>=0&&(!i||at>order[i-1])),body);
    assert.equal(await w.notice(state),null,'told once');
  });

  test(platform+': on Jay\'s bot the notice comes as one line, yet every stuck package and late row stands apart, and it says only what the program recorded',async t=>{
    // Claude Code always pushes through the bot, and Codex does when Veda's thread refuses. The push folds every line break
    // (toJay), so stuck packages written one per line ran together and Jay could not tell where one ended. The program
    // records two wakes and no receipt from the lane, not that the supervisor did nothing: it may have ruled both wakes.
    const {f,ops,stall}=await stalled(t,platform);earlierRow(f,ops.key,11);
    const state=quiet(f,Date.now()-20*MIN),binding=f.binding(f.task),ch=await channels(t,f.home),w=watcher(platform,stall,f.task,binding,ch,{vedaFails:true});
    const undo=[patchPackages(f,'main',{blocked:[{id:'WP-M4',kind:'dependency',blockedReason:'等 OPS 補驗 A 的結果'}]}),
      patchPackages(f,'WEB',{blocked:[{id:'WP-W4',kind:'dependency',blockedReason:'等 OPS 補驗 A 的結果'}]})];
    try{assert.equal((await w.notice(state))?.ok,true);}finally{for(const u of undo)u();}
    assert.deepEqual([ch.bot.messages.length,ch.veda.length],[1,0],'the bot took it');
    const pushed=ch.bot.messages[0].text;
    assert.ok(!pushed.includes('\n'),'one line on the phone');
    assert.ok(pushed.includes('卡住的工作：WP-M4：等 OPS 補驗 A 的結果；WEB／WP-W4：等 OPS 補驗 A 的結果 逾時兩次沒人處理的跨線待辦 1 項： 1. OPS 線補驗條文 A（待接手線確認收到）'),pushed);
    assert.ok(pushed.includes('剩下的跨線待辦已逾時叫醒監督兩次，接手線仍未登記收到。'),pushed);
    assert.doesNotMatch(pushed,/沒有處理/,'nothing the program did not record');
  });

  test(platform+': on Jay\'s bot, a question answered and another raised in the same stall is pushed, though the count stays the same',async t=>{
    // The bot skipped a push whose key it had seen and the key counted the questions, so the new question was recorded
    // as told and never reached Jay. The key now names what is told.
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'stall-push-'))),run=path.join(root,'run');fs.mkdirSync(run);
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    save(path.join(run,'dispatch.json'),{packages:{ready:[],blocked:[{id:'WP-C1',blockedReason:'等 Jay 核准小實驗結果'}],inFlight:[]}});
    const ledger=path.join(run,'pending-decisions.json');save(ledger,{schema:1,items:[question('gate-1','新讀法三張小實驗結果，可以進正式實作嗎？')]});
    const stall=require(path.join(scripts(platform),'stall.cjs')),binding={platform:platform==='codex'?'codex':'claude-code',supervisorId:SUP,executorId:'executor-e',dispatchAudit:{enabled:true,snapshot:'dispatch.json'}};
    const ch=await channels(t,root),now=Date.now(),state={phase:'watching',pending:null,inflight:null,lastExecutorActivityAt:now-11*MIN};
    const w=watcher('claude-code',stall,run,binding,ch);
    assert.equal((await w.notice(state,now))?.ok,true);
    const items=read(ledger).items;items[0].status='answered';items.push(question('mail-cap','寄信上限要多少？'));save(ledger,{schema:1,items});
    assert.equal((await w.notice(state,now+30*MIN))?.ok,true);
    assert.equal(ch.bot.messages.length,2,'the new question reached the phone');
    assert.ok(has(ch.bot.messages[1].text,'未決題 1 題：\n\n1. 寄信上限要多少？'),ch.bot.messages[1].text);
    assert.equal(await w.notice(state,now+40*MIN),null,'and only once');
  });

  test(platform+': with only Jay\'s questions, a package waiting on an outside result or a clause\'s time can still move and holds the notice as before',async t=>{
    // Option C changed the reading behind a late row only. A stall on questions alone keeps it: the outside result or the
    // clause's time moves the package by itself, and only work waiting on Jay is stuck.
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'stall-only-questions-'))),run=path.join(root,'run');fs.mkdirSync(run);
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    save(path.join(run,'pending-decisions.json'),{schema:1,items:[question('gate-1','新讀法三張小實驗結果，可以進正式實作嗎？')]});
    const stall=require(path.join(scripts(platform),'stall.cjs')),binding={platform:platform==='codex'?'codex':'claude-code',supervisorId:SUP,executorId:'executor-e'};
    const now=Date.now(),state={phase:'watching',pending:null,inflight:null,lastExecutorActivityAt:now-11*MIN};
    const blocked=items=>save(path.join(run,'dispatch.json'),{packages:{ready:[],inFlight:[],returned:[],blocked:items}});
    for(const [kind,reason] of [['external','等廠商回傳測試帳號'],['time','條文要求部署後觀察 24 小時']]){
      blocked([{id:'WP-1',kind,blockedReason:reason}]);
      assert.equal(stall.check(run,binding,state,{now}),null,kind+' can still move by itself');
    }
    blocked([{id:'WP-C1',blockedReason:'等 Jay 核准小實驗結果'}]);
    assert.deepEqual(stall.check(run,binding,state,{now})?.stuck,['WP-C1：等 Jay 核准小實驗結果'],'work waiting on Jay is stuck');
  });
}

