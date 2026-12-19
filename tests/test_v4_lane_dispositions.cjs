'use strict';
// R5L-1 (round five, r5_lane_receipts). V4 merges a fact several lanes share (a criterion waiting for the supervisor or
// held for rework, #042) into one review that main sends, so one supervisor is not asked the same thing three times
// (GDB 12/16). A5 stopped there: the ruling had no lane field, it reached only main's executor, and one rework decide
// released every lane at once, so WEB and OPS never heard what to do. v1.33.0 still ruled each lane on its own copy.
// The supervisor now writes laneDispositions, one per relevant lane: acknowledge, assign or reverify, the instruction and
// who takes it. The program checks the coverage, writes one cross-lane row per lane, delivers each lane its own notice
// and keeps each row open until that lane's own executor confirms it. Each test says why the behaviour matters to a run.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process');
const {researchTranscript}=require('./fixtures/research-transcript.cjs');
const repo=path.resolve(__dirname,'..');
for(const key of ['CODEX_THREAD_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID','LONG_TASK_HOME'])delete process.env[key];
const save=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');return file;};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const SUP='supervisor-1',ids={main:'exec-main',WEB:'exec-WEB',OPS:'exec-OPS'};
async function until(fn,errors=()=>'',ms=20000){
  const end=Date.now()+ms;
  while(Date.now()<end){try{if(fn())return;}catch{}await new Promise(resolve=>setTimeout(resolve,50));}
  throw Error('Timed out '+fn+'\n'+errors());
}
// A V4 task with main, WEB and OPS. A belongs to WEB's segment and B to OPS's. revision null opens it as v1.33.0 did.
function fixture(t,platform,{revision=4}={}){
  const scripts=path.join(repo,platform==='codex'?'codex/.agents':'claude-code/.claude','skills/long-task-supervisor/scripts');
  const mod=name=>require(path.join(scripts,name+'.cjs'));
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lane-dispositions-'))),task=path.join(home,'run');
  const children=[];let output='';
  t.after(async()=>{
    for(const child of children)if(child.exitCode===null&&!child.signalCode)child.kill('SIGTERM');
    await until(()=>children.every(child=>child.exitCode!==null||child.signalCode),()=>output);
    fs.rmSync(home,{recursive:true,force:true});
  });
  const runs={main:task,WEB:path.join(task,'lanes','WEB'),OPS:path.join(task,'lanes','OPS')};
  const proof=save(path.join(task,'proof.json'),{measured:'observed'});
  const contract={goal:'lane dispositions',authorization:'isolated fixture',sources:[{path:proof,sha256:sha(proof)}],
    criteria:['A','B'].map(id=>({id,requirement:'requirement '+id,source:proof,verify:'check',verificationPlan:{checkAt:'criterion'}}))};
  save(path.join(task,'lanes.json'),{limit:3,confirmations:[],lanes:['WEB','OPS'].map(id=>({id,run:runs[id],executorId:ids[id],executorDesktopId:'desk-'+id}))});
  save(path.join(task,'segments.json'),{segments:[{id:'WEB',lane:'WEB',criteria:['A'],dependsOn:[]},{id:'OPS',lane:'OPS',criteria:['B'],dependsOn:[]}]});
  // Locking a changed contract again is how a criterion changes here; every lane binds the same bytes.
  function lock(value){
    for(const [lane,run] of Object.entries(runs)){
      const c=save(path.join(run,'contract.json'),value),executorLog=path.join(run,'log.jsonl');
      if(!fs.existsSync(executorLog))fs.writeFileSync(executorLog,'');
      save(path.join(run,'binding.json'),{platform:platform==='codex'?'codex':'claude-code',executorId:ids[lane],executorDesktopId:'desk-'+lane,supervisorId:SUP,
        workflowVersion:11,...(revision?{workflowRevision:revision}:{}),allowedRoots:[task],projectRoot:task,contractSha256:sha(c),executorLog,
        createdAt:new Date().toISOString(),callerTurnId:'turn-1',loginSites:[],dispatchAudit:{enabled:true,snapshot:'dispatch.json'},
        ...(lane==='main'?{}:{lane:{task,id:lane}})});
    }
  }
  lock(contract);
  for(const run of Object.values(runs))save(path.join(run,'daemon-state.json'),{phase:'watching',seen:[],pending:null});
  const env=actor=>({PATH:process.env.PATH,TMPDIR:os.tmpdir(),HOME:home,CODEX_HOME:home,CLAUDE_CONFIG_DIR:home,LONG_TASK_HOME:path.join(home,'lt-home'),
    LONG_TASK_TELEMETRY_DIR:path.join(home,'metrics'),LONG_TASK_REGISTER:'0',LONG_TASK_NOTIFY_DISABLE:'1',LANG:'en_US.UTF-8',
    ...(actor?platform==='codex'?{CODEX_THREAD_ID:actor,CODEX_SESSION_ID:actor}:{CLAUDE_SESSION_ID:actor}:{})});
  const call=(script,args,actor)=>spawnSync(process.execPath,[path.join(scripts,script+'.cjs'),...args],{cwd:task,encoding:'utf8',timeout:20000,env:env(actor)});
  const ok=result=>{assert.equal(result.status,0,result.stderr||result.stdout);return JSON.parse(result.stdout);};
  const binding=run=>read(path.join(run,'binding.json'));
  const state=run=>read(path.join(run,'daemon-state.json'));
  // Each lane writes only its own criteria; main lists the whole task.
  function snapshot(lane,items){
    const input=save(path.join(runs[lane],'in-'+crypto.randomUUID()+'.json'),{schemaVersion:1,executorId:ids[lane],planningRevision:'plan',activity:'working',
      capacity:{verified:0,evidence:[proof]},packages:{ready:[],inFlight:[],returned:[],blocked:[],completed:[],recurringRework:[]},
      acceptance:{revision:'same',items:items.map(id=>({id,status:'PENDING',evidence:[proof]}))}});
    ok(call('dispatch',['write',runs[lane],input],ids[lane]));
  }
  // Each V4 lane writes only its own criteria; before V4 every lane listed the whole contract.
  snapshot('main',['A','B']);snapshot('WEB',revision?['A']:['A','B']);snapshot('OPS',revision?['B']:['A','B']);
  // A delivery a lane collected and judged outside the subagent's responsibility, as dispatch collect records it.
  function verdict(lane,id,kind,criterion='A'){
    const rows=mod('rework').verdictRows(runs[lane],binding(runs[lane]),{id,verdict:{kind,reason:kind+' '+id},before:{acceptanceIds:[criterion]}});
    for(const row of rows)fs.appendFileSync(path.join(task,'acceptance-history.jsonl'),JSON.stringify(row)+'\n');
  }
  // One watcher round of a lane, in the order native-watch and claude-watch call the dispatch check.
  function watch(lane){
    const run=runs[lane],b=binding(run),s=state(run),audit=mod('dispatch-audit');
    if(s.pending)return null;
    const result=audit.inspect(run,b,s);
    const routed=mod('dispatch-route').split(s.dispatchRoute||={},audit.hold(s,result.newIssues),result.issues,s.executorTurnEndedAt,{canTell:platform==='codex'});
    const event=audit.eventFor({...result,newIssues:routed.wake});
    if(event){
      audit.markAnnounced(s,event);s.pending=event;s.phase='awaiting_decision';
      if(platform==='codex'){(s.messages||=[]).push({target:SUP,key:'review-'+event.id,at:new Date().toISOString()});
        s.supervisorWake={[event.id]:{deliveredAt:Date.now(),assistantMarker:null,activityMarker:null,wakeSentAt:null}};}
    }
    save(path.join(run,'daemon-state.json'),s);
    return event;
  }
  const shared=event=>event?.issues.filter(i=>['acceptance_supervisor','acceptance_rework'].includes(i.kind))||[];
  // The supervisor's ruling through supervise.cjs decision. Claude Code's supervisor sent the reply with the desktop tool first.
  function decide(lane,decision){
    const run=runs[lane],event=state(run).pending;
    const draft=path.join(run,(platform==='codex'?'draft-decision-':'decision-')+event.id+'.json');
    save(draft,{eventId:event.id,laneClose:{status:'working',todo:['整合線排除 A 的外因後重派'],handoffs:[],evidence:[proof]},
      ...(platform==='codex'||decision.disposition==='observe'?{}:{delivery:{marker:'LONG_TASK_DELIVERY:'+event.id,status:'queued',messageId:'msg-'+event.id}}),...decision});
    return {result:call('supervise',['decision',run,draft],SUP),draft,event};
  }
  // Codex applies a submitted ruling in the main watcher (native-watch.cjs), on a transport fixture only.
  const mock=save(path.join(home,'mock.json'),{executorId:ids.main,supervisorId:SUP,noTurn:true}),sent=path.join(home,'sent.json');
  const sends=()=>fs.existsSync(sent)?read(sent):[];
  async function apply(event,{settle=prompts=>true}={}){
    if(platform!=='codex')return;
    const child=spawn(process.execPath,[path.join(scripts,'native-watch.cjs'),task],{cwd:task,stdio:['ignore','pipe','pipe'],env:{...env(null),
      CODEX_APP_TOOLS_SERVER_PATH:path.join(__dirname,'mock-codex-app-server.cjs'),MOCK_CODEX_FIXTURE:mock,MOCK_CODEX_SENT:sent,
      CODEX_SUPERVISOR_DECISION_POLL_MS:'100',CODEX_WATCH_IDLE_SLEEP_MS:'150',LONG_TASK_DISPATCH_HOLD_MS:'0'}});
    children.push(child);for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>output+=chunk);
    const debug=()=>output+'\n'+JSON.stringify(state(task).decisionErrors||{})+'\n'+JSON.stringify(sends().map(p=>p.slice(0,80)));
    await until(()=>state(task).resolved?.[event.id]&&settle(sends())&&!state(task).inflight,debug);
    child.kill('SIGTERM');
    await until(()=>child.exitCode!==null||child.signalCode,debug);
  }
  const coord=()=>mod('lane-coordination');
  const rows=()=>Object.values(read(path.join(task,'cross-lane-work.json'))).filter(row=>row.disposition);
  // A lane's own receipt, from its own conversation (supervise.cjs cross-lane with that lane's identity).
  const receipt=(lane,input,actor=ids[lane])=>call('supervise',['cross-lane',runs[lane],save(path.join(home,'x-'+crypto.randomUUID()+'.json'),input)],actor);
  const notices=()=>mod('lane-schedule').messages(task,[]).filter(m=>m.key.startsWith('cross-'));
  const confirm=()=>{
    const b=binding(task);
    try{mod('task-policy').confirm(b,mod('contract-state').effective(task,b),{eventId:'close',disposition:'accept',results:[]},task);return null;}
    catch(error){return error.message;}
  };
  return {scripts,mod,home,task,runs,proof,contract,lock,call,ok,binding,state,snapshot,verdict,watch,shared,decide,apply,sends,coord,rows,receipt,notices,confirm,env};
}
// Two outside causes in a row on A, one from WEB and one from OPS, put A in front of the supervisor (rework.cjs external).
function sharedFact(f){
  f.verdict('WEB','WP-WEB-1','external');f.verdict('OPS','WP-OPS-1','external');
  const event=f.watch('main');
  assert.deepEqual(['WEB','OPS'].map(lane=>f.watch(lane)).map(e=>f.shared(e).length),[0,0],'only main sends the shared review');
  return event;
}
// R5L-4: quality failures of A from alternating lanes, as dispatch collect records them.
function failA(f,from,to){
  for(let i=from;i<=to;i++){
    const lane=i%2?'WEB':'OPS',failureBasis=[{id:'A',requirement:'requirement A',expected:'設定值正確',actual:'第 '+i+' 次設定值錯字',evidence:[f.proof]}];
    for(const row of f.mod('rework').verdictRows(f.runs[lane],f.binding(f.runs[lane]),{id:'WP-F'+i,verdict:{kind:'fail',reason:'設定值錯字 '+i,failureBasis},before:{acceptanceIds:['A']}}))
      fs.appendFileSync(path.join(f.task,'acceptance-history.jsonl'),JSON.stringify(row)+'\n');
  }
}
// The executor's study of A's 2nd failure, registered as test_v1215 registers a V4 second failure: one domain expert's
// record on the case's expert desk, read back by the research subagent, and a registered package for the trial.
function studyInput(t,f){
  const desk=path.join(f.home,'qa'),url='https://github.com/example/settings/issues/7';fs.mkdirSync(desk,{recursive:true});
  const answer=path.join(desk,'answer-'+crypto.randomUUID()+'.md');
  fs.writeFileSync(answer,'# 問答紀錄\n領域：設定管理\n## 提問包原文\nQ-A\n## 回答全文\nGitHub 現成做法：沒找到，搜尋詞 settings typo，差距為本案設定檔。\n'+url+'\n');
  save(path.join(f.task,'binding.json'),{...f.binding(f.task),expertDesk:{id:'desk',root:desk}});
  // The trial package goes through dispatch.cjs write, as the executor registers any package.
  const written=save(path.join(f.task,'in-'+crypto.randomUUID()+'.json'),{schemaVersion:1,executorId:ids.main,planningRevision:'plan',activity:'working',capacity:{verified:0,evidence:[f.proof]},
    packages:{ready:[{id:'WP-A-TRIAL',acceptanceIds:['A'],exclusiveResources:[],independent:true,safe:true,dependencies:[],evidence:[f.proof]}],inFlight:[],returned:[],blocked:[],completed:[],recurringRework:[]},acceptance:{revision:'same',items:['A','B'].map(id=>({id,status:'PENDING',evidence:[f.proof]}))}});
  f.ok(f.call('dispatch',['write',f.task,written],ids.main));
  const researchAgent=researchTranscript({t,root:f.task,scripts:f.scripts,steps:[{search:'settings typo check'},{text:url},{text:answer}]});
  return {criterionId:'A',directCauses:['第 1 次設定值錯字','第 2 次設定值錯字'],commonCause:'設定值沒有被檢查',environment:'isolated fixture',software:'node',
    researchAgent,qaRecords:[answer],sources:[{url}],candidates:[{approach:'檢查設定值',conditions:'同一設定檔',risks:'漏掉新欄位',sources:[url]}],
    selected:'檢查設定值',selectionReason:'兩次都是設定值錯字',workPackage:'WP-A-TRIAL',passCondition:'設定值檢查通過',
    consultation:{mode:'single',questionId:'Q-A',deskId:'desk',domain:'設定管理',counterexample:'舊設定檔',method:'跑設定檢查'}};
}
// rework.cjs research or research-reuse from main's executor; a Codex research subagent's rollout sits under CODEX_HOME.
const study=(f,command,input)=>spawnSync(process.execPath,[path.join(f.scripts,'rework.cjs'),command,f.task,save(path.join(f.home,'study-'+crypto.randomUUID()+'.json'),input)],
  {cwd:f.task,encoding:'utf8',timeout:20000,env:{...f.env(ids.main),CODEX_HOME:f.task}});
const studies=f=>fs.readFileSync(path.join(f.task,'acceptance-history.jsonl'),'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(r=>r.kind==='reset');

// R6L: one clock round of a lane's own watcher. Codex runs supervisor-clock as native-watch does every minute; Claude Code
// starts claude-watch for the round, and the health stamp its clock pass writes tells a round that raised nothing from one
// that never ran. Returns the instruction_overdue raised, or null.
async function tick(platform,f,lane,prep){
  const run=f.runs[lane],file=path.join(run,'daemon-state.json');
  if(platform==='codex'){
    const s=f.state(run);Object.assign(s,{lastRealEventAt:s.lastRealEventAt??Date.now()-5*60000,lastExecutorActivityAt:Date.now()-5*60000});prep?.(s);
    const out=f.mod('supervisor-clock').check(run,f.binding(run),s,true);save(file,s);
    return out?.instructionOverdue||null;
  }
  if(!f.binding(run).promptSha256){const prompt=path.join(run,'executor-prompt.txt');fs.writeFileSync(prompt,lane+' executor prompt');save(path.join(run,'binding.json'),{...f.binding(run),promptSha256:sha(prompt)});}
  for(let round=0;round<3;round++){
    const s=f.state(run);
    if(s.pending){s.seen.push(s.pending.id);Object.assign(s,{pending:null,phase:'watching'});}
    Object.assign(s,{executorOffset:s.executorOffset||0,turnText:s.turnText||[],reads:s.reads||0,lastRealEventAt:s.lastRealEventAt??Date.now()-5*60000,
      lastExecutorActivityAt:Date.now()-5*60000,lastHealthAt:0});
    if(!round)prep?.(s);save(file,s);
    let out='';const child=spawn(process.execPath,[path.join(f.scripts,'claude-watch.cjs'),run],{cwd:f.task,stdio:['ignore','pipe','pipe'],env:f.env(null)});
    for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>out+=chunk);
    try{await until(()=>{const n=f.state(run);return n.pending||n.lastHealthAt>0;},()=>out);}
    finally{if(child.exitCode===null&&!child.signalCode)child.kill('SIGTERM');await until(()=>child.exitCode!==null||child.signalCode,()=>out);}
    const after=f.state(run);
    if(after.pending?.instructionOverdue)return after.pending.instructionOverdue;
    if(!after.pending)return null;
  }
  return null;
}
// The rows a lane handles, made to have waited min minutes for it.
function waited(f,lane,min){
  const file=path.join(f.task,'cross-lane-work.json'),rows=read(file);
  for(const r of Object.values(rows))if((r.disposition||r.handoff)&&r.owner===lane&&r.state!=='closed')r.createdAt=new Date(Date.now()-min*60000).toISOString();
  save(file,rows);
}
// A reply's last wake, or a row's (overdue.at on the row), made min minutes earlier.
const earlier=(item,min)=>{item.wokeAt-=min*60000;};
function earlierRow(f,key,min){
  const file=path.join(f.task,'cross-lane-work.json'),rows=read(file);
  if(rows[key]?.overdue){rows[key].overdue.at=new Date(Date.parse(rows[key].overdue.at)-min*60000).toISOString();save(file,rows);}
}


const perLane={reply:'整合線排除 A 的外因後重派。WEB 只需知悉。OPS 在自己的環境補驗 A。',disposition:'reply',
  laneDispositions:[{lane:'WEB',action:'acknowledge'},{lane:'main',action:'assign',assignee:'exec-main',instruction:'排除共用帳號被鎖的外因後重派 A'},
    {lane:'OPS',action:'reverify',instruction:'在 OPS 環境補驗 A 並附實測原件'}]};

for(const platform of ['codex','claude-code']){
  test(platform+': three lanes ruled differently; WEB acknowledging closes only its own row, closing waits and the others are still told',async t=>{
    // V9 and GDB: one lane having read a shared fact was taken as everyone having handled it. A lane's receipt must close
    // its own row only, and the task must not close while another lane's instruction is still open.
    const f=fixture(t,platform),event=sharedFact(f);
    const issue=f.shared(event)[0];
    assert.equal(issue.kind,'acceptance_supervisor');
    assert.deepEqual(issue.detail.relevantLanes,['main','WEB','OPS'],'main, the responsible lane and both outside-cause lanes are relevant');
    assert.deepEqual(issue.detail.lanes.map(l=>[l.id,l.responsible,l.outside]),[['main',false,false],['WEB',true,true],['OPS',false,true]]);
    const guide=f.ok(f.call('supervise',['context',f.task,event.id],SUP));
    assert.match(JSON.stringify(guide),/laneDispositions[^"]*條文 A 的相關線 main、WEB、OPS/,'the decision guide names the lanes to rule');
    const {result}=f.decide('main',perLane);
    const out=f.ok(result);
    await f.apply(event,{settle:prompts=>['exec-WEB','exec-main','exec-OPS'].every(id=>prompts.some(p=>p.includes('分線處置')&&p.includes(id==='exec-WEB'?'給 WEB 線的知悉':id==='exec-main'?'給 main 線的交辦':'給 OPS 線的補驗')))});
    if(platform==='claude-code')assert.deepEqual(out.laneDispositions.map(r=>[r.lane,r.owner,r.action]),[['WEB','WEB','acknowledge'],['main','main','assign'],['OPS','OPS','reverify']]);
    const made=f.rows();
    assert.deepEqual(made.map(r=>[r.lane,r.owner,r.action,r.state]),[['WEB','WEB','acknowledge','assigned'],['main','main','assign','assigned'],['OPS','OPS','reverify','assigned']]);
    assert.equal(made.find(r=>r.lane==='OPS').instruction,'在 OPS 環境補驗 A 並附實測原件');
    assert.equal(made.find(r=>r.lane==='WEB').instruction,perLane.reply,'an acknowledgement without its own instruction carries the reply');
    // Each lane is told its own instruction and its own receipt step, addressed to its own executor.
    const told=f.notices();
    assert.deepEqual(told.map(m=>m.executorId).sort(),['exec-OPS','exec-WEB','exec-main']);
    for(const row of made){
      const m=told.find(m=>m.key.includes(row.key));
      assert.ok(m.prompt.includes(row.instruction)&&m.prompt.includes('"key":"'+row.key+'"')&&m.prompt.includes(f.runs[row.owner]),m.prompt);
    }
    if(platform==='codex'){
      // The main watcher delivered each lane its notice (native-watch main loop), to that lane's executor.
      const args=read(path.join(f.home,'sent.json.args.json'));
      for(const row of made)assert.ok(args.some(a=>a.threadId===ids[row.owner]&&a.prompt.includes('"key":"'+row.key+'"')),'notice to '+row.owner);
    }else{
      // Claude Code's supervisor sends the notices with the desktop tool, listed by the next dispatch check.
      const next=f.watch('main');
      const due=next.issues.filter(i=>i.kind==='lane_delivery_due');
      assert.deepEqual(due.map(i=>i.detail.target).sort(),['desk-OPS','desk-WEB','desk-main']);
    }
    const web=made.find(r=>r.lane==='WEB');
    f.ok(f.receipt('WEB',{key:web.key,operation:'receive'}));
    const open=f.coord().open(f.task).filter(r=>r.disposition);
    assert.deepEqual(open.map(r=>r.lane),['main','OPS'],'WEB reading it closes only WEB');
    assert.deepEqual(f.notices().map(m=>m.executorId).sort(),['exec-OPS','exec-main'],'the other lanes are still told');
    const refusal=f.confirm();
    assert.match(refusal,/仍有跨線待辦未結案：main 線交辦條文 A（待接手線確認收到）；OPS 線補驗條文 A（待接手線確認收到）/);
    assert.match(refusal,/登記完成/);
  });

  test(platform+': a ruling that leaves out a relevant lane is refused, naming the lane, with every other gap at once',t=>{
    // The lane most easily forgotten is the quiet one. Refusing at intake, by name, is the only point where no lane has
    // acted on a partial ruling yet.
    const f=fixture(t,platform);sharedFact(f);
    const missing=f.decide('main',{...perLane,laneDispositions:perLane.laneDispositions.filter(e=>e.lane!=='OPS')}).result;
    assert.notEqual(missing.status,0);
    assert.match(missing.stderr,/laneDispositions 缺條文 A 的 OPS：每條相關線各寫一筆知悉、交辦或補驗/);
    const several=f.decide('main',{...perLane,laneDispositions:[{lane:'WEB',action:'acknowledge'},{lane:'main',action:'assign'},{lane:'DB',action:'notify'}]}).result;
    assert.match(several.stderr,/裁決有 \d+ 處要補/);
    for(const gap of [/第 2 筆是交辦，要在 instruction 寫給該線的指令/,/第 3 筆的 action 要寫 acknowledge、assign 或 reverify/,/第 3 筆的 lane 要寫既有的線 main、WEB、OPS/,/缺條文 A 的 OPS/])
      assert.match(several.stderr,gap);
    const none=f.decide('main',{reply:perLane.reply,disposition:'reply'}).result;
    assert.match(none.stderr,/laneDispositions 每條相關線寫一筆.*條文 A 的相關線 main、WEB、OPS/);
    const observed=f.decide('main',{disposition:'observe',reason:'WEB 知悉',laneDispositions:[{lane:'WEB',action:'acknowledge'}]}).result;
    assert.match(observed.stderr,/laneDispositions 要配 reply 或 reject 才會逐線送達；這次不分派就拿掉 laneDispositions 改用 observe/);
    // The message's own way out works: an observe without dispositions is accepted and sends nothing.
    f.ok(f.decide('main',{disposition:'observe',reason:'等專家回覆再分派'}).result);
    assert.equal(fs.existsSync(path.join(f.task,'cross-lane-work.json')),false);
  });

  test(platform+': another lane, the supervisor or the right lane from a wrong run cannot confirm a lane\'s row',async t=>{
    // A lane that read the fact cannot take over for another lane: the row stays open until its own executor says so.
    const f=fixture(t,platform),event=sharedFact(f);
    f.ok(f.decide('main',perLane).result);await f.apply(event,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=3});
    const web=f.rows().find(r=>r.lane==='WEB');
    for(const [lane,actor] of [['main',ids.main],['WEB',ids.main],['WEB',SUP],['OPS',ids.WEB]]){
      const refused=f.receipt(lane,{key:web.key,operation:'receive'},actor);
      assert.notEqual(refused.status,0,lane+' as '+actor);
      assert.match(refused.stderr,/這筆分線處置只由 WEB 線的執行者在自己的 RUN 登記，別線或監督不能代為確認。在 WEB 線對話執行 supervise\.cjs cross-lane .*lanes\/WEB <JSON 檔>/);
    }
    assert.equal(f.rows().find(r=>r.lane==='WEB').state,'assigned');
    // The refusal's own next step works for the right lane.
    f.ok(f.receipt('WEB',{key:web.key,operation:'receive'}));
    assert.equal(f.rows().find(r=>r.lane==='WEB').state,'closed');
    // Order is kept: OPS cannot complete a reverify it has not received, and the message names the next step.
    const ops=f.rows().find(r=>r.lane==='OPS');
    const early=f.receipt('OPS',{key:ops.key,operation:'complete',evidence:[f.proof]});
    assert.match(early.stderr,/分線處置依序登記 receive、take、complete。在 OPS 線對話執行 .*"operation":"receive"/);
  });

  test(platform+': a restart writes and sends nothing again; a real recurrence opens new rows and keeps the old record',async t=>{
    // A resend makes a lane redo work it finished; a recurrence that reuses the old row leaves the new failure unhandled.
    const f=fixture(t,platform),event=sharedFact(f);
    const first=f.decide('main',perLane);f.ok(first.result);
    await f.apply(event,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=3});
    const file=path.join(f.task,'cross-lane-work.json'),bytes=fs.readFileSync(file,'utf8'),told=f.notices().map(m=>m.key).sort();
    if(platform==='codex'){
      const count=f.sends().length;
      // The watcher restarts on an applied ruling and runs its loop (its dispatch check stamps lastCheckedAt after the
      // lane notices step): it writes no new row and sends no notice twice.
      const before=f.state(f.task).dispatchAudit.lastCheckedAt;
      await f.apply(event,{settle:()=>f.state(f.task).dispatchAudit.lastCheckedAt!==before});
      assert.equal(f.sends().length,count,'nothing is sent again');
    }else{
      // supervise decision again on the processed ruling only confirms it.
      assert.equal(f.ok(f.call('supervise',['decision',f.task,first.draft],SUP)).processed,true);
      assert.equal(f.watch('main').issues.filter(i=>i.kind==='lane_delivery_due').length,3);
      assert.equal(f.watch('main'),null,'pending holds; announced notices are not listed again');
    }
    f.coord().dispose(f.task,event,{...perLane,laneDispositions:perLane.laneDispositions});
    assert.equal(fs.readFileSync(file,'utf8'),bytes,'applying the same ruling again changes nothing');
    assert.deepEqual(f.notices().map(m=>m.key).sort(),told);
    const web=f.rows().find(r=>r.lane==='WEB');f.ok(f.receipt('WEB',{key:web.key,operation:'receive'}));
    // A adopted, then two new outside causes in a row: the same criterion is a new fact with a new review.
    f.verdict('WEB','WP-WEB-2','adopt');f.verdict('WEB','WP-WEB-3','external');f.verdict('OPS','WP-OPS-3','external');
    const state=f.state(f.task);state.pending=null;save(path.join(f.task,'daemon-state.json'),state);
    const again=f.watch('main');
    assert.ok(f.shared(again).length,'the recurrence is reviewed again');
    assert.notEqual(f.shared(again)[0].key,f.shared(event)[0].key);
    f.ok(f.decide('main',{...perLane,laneDispositions:[{lane:'WEB',action:'reverify',instruction:'WEB 補驗 A'},{lane:'main',action:'acknowledge'},{lane:'OPS',action:'acknowledge'}]}).result);
    await f.apply(again,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=6});
    const all=f.rows();
    assert.equal(all.length,6,'three new rows beside the three old ones');
    const old=all.filter(r=>r.eventId===event.id),fresh=all.filter(r=>r.eventId===again.id);
    assert.deepEqual(old.map(r=>[r.lane,r.state,Boolean(r.supersededBy)]),[['WEB','closed',false],['main','closed',true],['OPS','closed',true]]);
    assert.equal(old.find(r=>r.lane==='WEB').updates[0].actor,ids.WEB,'the old receipt stays');
    assert.deepEqual(fresh.map(r=>[r.lane,r.action,r.state]),[['WEB','reverify','assigned'],['main','acknowledge','assigned'],['OPS','acknowledge','assigned']]);
    const superseded=f.receipt('OPS',{key:old.find(r=>r.lane==='OPS').key,operation:'receive'});
    assert.match(superseded.stderr,/這筆已由新事件的處置 [a-f0-9]{64} 取代，改處理那一筆/);
  });

  test(platform+': a changed responsible lane or criterion voids the open rows and sends them back to the supervisor',async t=>{
    // When responsibility moves, the old instruction may now sit with the wrong lane; the supervisor rules it again.
    const f=fixture(t,platform),event=sharedFact(f);
    f.ok(f.decide('main',perLane).result);await f.apply(event,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=3});
    const ops=f.rows().find(r=>r.lane==='OPS');
    save(path.join(f.task,'segments.json'),{segments:[{id:'WEB',lane:'OPS',criteria:['A'],dependsOn:[]},{id:'OPS',lane:'OPS',criteria:['B'],dependsOn:[]}]});
    const voided=f.coord().open(f.task).filter(r=>r.disposition);
    assert.deepEqual(voided.map(r=>[r.lane,r.state,r.obsoleteReason]),['WEB','main','OPS'].map(lane=>[lane,'needsSupervisor','主責線由 WEB 改為 OPS']));
    const told=f.notices();
    assert.ok(told.every(m=>m.executorId===SUP&&m.prompt.includes('"operation":"dispose"')),'only the supervisor is told, with the dispose step');
    const blocked=f.receipt('OPS',{key:ops.key,operation:'receive'});
    assert.match(blocked.stderr,/這筆因主責線由 WEB 改為 OPS失效，等監督重評，接手線不必登記/);
    // The supervisor's step from the notice: rule the lane again, replacing the void row.
    const redo=f.receipt('main',{operation:'dispose',replaces:ops.key,action:'assign',instruction:'A 改由 OPS 主責，請修正後送審'},SUP);
    const row=f.ok(redo);
    assert.deepEqual([row.lane,row.owner,row.action,row.state,row.replaces,row.responsible],['OPS','OPS','assign','assigned',ops.key,'OPS']);
    assert.equal(f.rows().find(r=>r.key===ops.key).replacedBy,row.key);
    assert.match(f.receipt('main',{operation:'dispose',replaces:ops.key,action:'acknowledge'},ids.main).stderr,/分線處置由監督登記或重評/);
    // A changed criterion voids the rows too, including the one just ruled again.
    const changed=structuredClone(f.contract);changed.criteria[0].requirement='requirement A, counted twice';f.lock(changed);
    assert.ok(f.coord().open(f.task).filter(r=>r.disposition).every(r=>r.state==='needsSupervisor'&&r.obsoleteReason==='條文或授權已變'));
  });

  test(platform+': open rows hold the lane\'s finish and the whole close, while the same check still raises other events',async t=>{
    // Holding the close is the last guard against a lost instruction, and it must not swallow any other event.
    const f=fixture(t,platform),event=sharedFact(f);
    f.ok(f.decide('main',perLane).result);await f.apply(event,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=3});
    // OPS's own segment B passes and its last ruling, after its last snapshot, closed it, so only its reverify row keeps
    // it from finishing (lanes.finish, watch-flow closed).
    f.mod('acceptance-audit').adjudicate(f.task,{kind:'submission',id:'evB',revision:'rB'},{packageRulings:[{id:'wpB',accepted:['B']}]});
    const snap=read(path.join(f.runs.OPS,'dispatch.json'));snap.updatedAt=new Date().toISOString();save(path.join(f.runs.OPS,'dispatch.json'),snap);
    const ops=f.state(f.runs.OPS);ops.pending=null;
    ops.resolved={old:{decision:{disposition:'reply',laneClose:{status:'closed',todo:[],handoffs:[],evidence:[f.proof]}},resolvedAt:new Date(Date.now()+1000).toISOString()}};
    save(path.join(f.runs.OPS,'daemon-state.json'),ops);
    const lanes=f.mod('lanes');
    assert.equal(lanes.finish(f.runs.OPS),false,'OPS has an open reverify');
    assert.match(f.confirm(),/OPS 線補驗條文 A/);
    // Other facts still reach the supervisor while the rows are open: B's own shared review goes out.
    f.verdict('OPS','WP-OPS-B1','external','B');f.verdict('main','INT-B1','external','B');
    const state=f.state(f.task);state.pending=null;save(path.join(f.task,'daemon-state.json'),state);
    const next=f.watch('main');
    assert.ok(next.issues.some(i=>i.kind==='acceptance_supervisor'&&i.affected[0]==='B'),'another shared fact is still raised');
    if(platform==='claude-code')assert.ok(next.issues.some(i=>i.kind==='lane_delivery_due'),'with the open rows\' notices in the same batch');
    const row=f.rows().find(r=>r.lane==='OPS'&&r.eventId===event.id);
    for(const step of [{operation:'receive'},{operation:'take'}])f.ok(f.receipt('OPS',{key:row.key,...step}));
    const missing=f.receipt('OPS',{key:row.key,operation:'complete',evidence:[f.proof]});
    assert.match(missing.stderr,/補驗完成要寫實測的 commit 與 outcome（PASS 或 FAIL）/);
    const measured=save(path.join(f.task,'ops-reverify.json'),{criterion:'A',outcome:'PASS'});
    f.ok(f.receipt('OPS',{key:row.key,operation:'complete',evidence:[measured],commit:'c0ffee',outcome:'PASS'}));
    assert.equal(lanes.finish(f.runs.OPS),true,'with its own row closed, OPS finishes');
    assert.doesNotMatch(f.confirm(),/OPS 線補驗/);
    assert.match(f.confirm(),/main 線交辦條文 A/);
  });

  test(platform+': the run page and the monitoring center show each lane\'s open ruling until that lane confirms it',async t=>{
    // A ruling only main can see is the A5 failure again: the pages list each lane's open ruling by lane, and the
    // monitoring center shows identifiers and fixed words only, never the instruction's free text.
    const f=fixture(t,platform),event=sharedFact(f);
    f.ok(f.decide('main',perLane).result);await f.apply(event,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=3});
    f.ok(f.receipt('WEB',{key:f.rows().find(r=>r.lane==='WEB').key,operation:'receive'}));
    const keys=['LONG_TASK_REGISTER','LONG_TASK_HOME','LONG_TASK_TELEMETRY_DIR'],saved=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
    Object.assign(process.env,{LONG_TASK_REGISTER:'0',LONG_TASK_HOME:path.join(f.home,'lt-home'),LONG_TASK_TELEMETRY_DIR:path.join(f.home,'metrics')});
    t.after(()=>{for(const [k,v] of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;});
    const page=run=>{
      const b=f.binding(run);
      f.mod('dashboard').write(run,{binding:b,state:f.state(run),snapshot:read(path.join(run,'dispatch.json')),paced:{packages:[]},alive:true,paused:false});
      return fs.readFileSync(path.join(run,'監督儀表板.md'),'utf8');
    };
    const main=page(f.task);
    assert.match(main,/## 分線處置未結（共 2 筆）\n\n- main 線交辦條文 A（待接手線確認收到）：排除共用帳號被鎖的外因後重派 A\n- OPS 線補驗條文 A（待接手線確認收到）：在 OPS 環境補驗 A 並附實測原件/);
    assert.doesNotMatch(main,/WEB 線知悉/,'a confirmed row leaves the page');
    const ops=page(f.runs.OPS);
    assert.match(ops,/## 分線處置未結（共 1 筆）\n\n- OPS 線補驗條文 A/);
    assert.doesNotMatch(page(f.runs.WEB),/分線處置未結/);
    const view=f.mod('dashboard-center').center([f.task]).snapshot();
    const shown=Object.values(view.updated).flatMap(p=>p.issues).filter(i=>i.title==='分線處置 條文 A');
    assert.deepEqual(shown.map(i=>[i.code,i.badge,i.short]),[['main','待接手線確認收到','交辦 · 事件 '+event.id],['OPS','待接手線確認收到','補驗 · 事件 '+event.id]]);
    assert.ok(!JSON.stringify(shown).includes('排除共用帳號'),'free text stays in the run');
  });

  test(platform+': a run opened before V4 accepts a ruling without the field and keeps one review per lane',t=>{
    // Live older runs (GDB, V9) must not stop on this update: they keep v1.33.0's review in every lane and its rulings.
    const f=fixture(t,platform,{revision:null});
    f.verdict('WEB','WP-WEB-1','external');f.verdict('OPS','WP-OPS-1','external');
    const events=Object.fromEntries(['main','WEB','OPS'].map(lane=>[lane,f.watch(lane)]));
    assert.deepEqual(Object.values(events).map(e=>f.shared(e).length),[1,1,1],'every lane raises its own review, as in v1.33.0');
    const {result}=f.decide('WEB',{disposition:'reply',reply:'WEB 排除外因後重派 A'});
    f.ok(result);
    assert.equal(fs.existsSync(path.join(f.task,'cross-lane-work.json')),false,'no lane rows for an older run');
    // R5L-2 does not reach older runs either: the supervisor's decide lifts without any lane row, as in v1.33.0.
    const input=save(path.join(f.home,'decide-A.json'),{criterionId:'A',decision:'WEB 排除外因後重派 A',ruling:'Jay 原話：先排除外因',qaRecords:[]});
    assert.equal(f.ok(f.call('rework',['decide',f.task,input],SUP)).decided,'A');
  });

  test(platform+': observing the shared review does not let decide lift it until every relevant lane is ruled',async t=>{
    // R5L-2: observe followed by rework.cjs decide lifted the hold for all three lanes with no lane row, so WEB and OPS
    // were released without hearing what to do. Every lift goes through decide (or waive), so the rows are checked
    // there, and the refusal's next step has to work as written.
    const f=fixture(t,platform),event=sharedFact(f);
    const input=save(path.join(f.home,'decide-A.json'),{criterionId:'A',decision:'整合線排除外因後重派 A',ruling:'Jay 原話：先排除共用帳號被鎖的外因',qaRecords:[]});
    const decided=()=>fs.readFileSync(path.join(f.task,'acceptance-history.jsonl'),'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(r=>r.kind==='decide');
    // The decision's own fields are checked first, so the lane step is the last one left when the message asks for it.
    assert.match(f.call('rework',['decide',f.task,save(path.join(f.home,'decide-empty.json'),{criterionId:'A',decision:''})],SUP).stderr,/decision 寫監督的決定/);
    const early=f.call('rework',['decide',f.task,input],SUP);
    assert.notEqual(early.status,0);
    assert.match(early.stderr,new RegExp('條文 A 這一輪的共用審查 '+event.id+' 還沒有逐線處置，解除擋派會讓各線在不知道該做什麼的情況下放行。下一步：用 reply 或 reject 回覆 '+event.id+' 並附 laneDispositions \\[\\{"lane":"main"'));
    f.ok(f.decide('main',{disposition:'observe',reason:'先看專家怎麼說'}).result);
    await f.apply(event);
    const refused=f.call('rework',['decide',f.task,input],SUP);
    assert.notEqual(refused.status,0);
    assert.match(refused.stderr,/還沒有逐線處置，解除擋派會讓各線在不知道該做什麼的情況下放行。下一步：執行 supervise\.cjs cross-lane /);
    const step=JSON.parse(refused.stderr.match(/內容 (\{.*\})，之後再執行這個指令/)[1]);
    assert.deepEqual([step.operation,step.eventId,step.laneDispositions.map(e=>e.lane)],['dispose',event.id,['main','WEB','OPS']]);
    assert.deepEqual(decided(),[],'nothing was lifted');
    // Only the supervisor rules lanes, and a ruling that leaves a lane out is refused by name, as at intake.
    const ruling={operation:'dispose',eventId:event.id,reason:'各線依分派處理 A',laneDispositions:perLane.laneDispositions};
    assert.match(f.receipt('main',ruling,ids.main).stderr,/分線處置由監督登記或重評/);
    assert.match(f.receipt('main',{...ruling,laneDispositions:perLane.laneDispositions.filter(e=>e.lane!=='OPS')},SUP).stderr,/缺條文 A 的 OPS/);
    // The step from the message: every lane gets its own row and notice, then decide lifts.
    const made=f.ok(f.receipt('main',ruling,SUP));
    assert.deepEqual(made.map(r=>[r.lane,r.action,r.state,r.eventId]),[['WEB','acknowledge','assigned',event.id],['main','assign','assigned',event.id],['OPS','reverify','assigned',event.id]]);
    assert.equal(made.find(r=>r.lane==='WEB').instruction,'各線依分派處理 A','an acknowledgement without its own instruction carries the reason');
    assert.deepEqual(f.notices().map(m=>m.executorId).sort(),['exec-OPS','exec-WEB','exec-main']);
    assert.equal(f.ok(f.call('rework',['decide',f.task,input],SUP)).decided,'A');
    assert.equal(decided().length,1);
  });

  test(platform+': a ruling with laneDispositions lets decide lift; rulings voided by a changed responsible lane wait for the supervisor first',async t=>{
    // The usual order (reply with laneDispositions, then decide) must not gain a step, and a lift must not rest on
    // rulings a change of responsibility already voided.
    const f=fixture(t,platform),event=sharedFact(f);
    f.ok(f.decide('main',perLane).result);await f.apply(event,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=3});
    const input=save(path.join(f.home,'decide-A.json'),{criterionId:'A',decision:'整合線排除外因後重派 A',ruling:'Jay 原話：先排除外因',qaRecords:[]});
    save(path.join(f.task,'segments.json'),{segments:[{id:'WEB',lane:'OPS',criteria:['A'],dependsOn:[]},{id:'OPS',lane:'OPS',criteria:['B'],dependsOn:[]}]});
    const stale=f.call('rework',['decide',f.task,input],SUP);
    assert.notEqual(stale.status,0);
    assert.match(stale.stderr,new RegExp('共用審查 '+event.id+' 有失效的分線處置還沒重評（WEB、main、OPS）'));
    const steps=[...stale.stderr.matchAll(/內容 (\{"operation":"dispose","replaces":"[a-f0-9]{64}"[^}]*\})/g)].map(m=>JSON.parse(m[1]));
    assert.equal(steps.length,3);
    for(const step of steps)f.ok(f.receipt('main',{...step,action:'acknowledge',instruction:'A 改由 OPS 主責，知悉'},SUP));
    assert.equal(f.ok(f.call('rework',['decide',f.task,input],SUP)).decided,'A');
  });

  test(platform+': waive, the supervisor\'s other lift of a shared hold, also waits for every relevant lane\'s ruling',async t=>{
    // R5L-2: at the 6th failure the supervisor's waive lifts the research hold for every lane, as decide lifts its own.
    const f=fixture(t,platform);
    for(let i=1;i<=6;i++){
      const lane=i%2?'WEB':'OPS',failureBasis=[{id:'A',requirement:'requirement A',expected:'設定值正確',actual:'第 '+i+' 次設定值錯字',evidence:[f.proof]}];
      for(const row of f.mod('rework').verdictRows(f.runs[lane],f.binding(f.runs[lane]),{id:'WP-F'+i,verdict:{kind:'fail',reason:'設定值錯字 '+i,failureBasis},before:{acceptanceIds:['A']}}))
        fs.appendFileSync(path.join(f.task,'acceptance-history.jsonl'),JSON.stringify(row)+'\n');
    }
    const event=f.watch('main'),issue=f.shared(event).find(i=>i.kind==='acceptance_rework');
    assert.ok(issue,JSON.stringify(event?.issues?.map(i=>i.kind)));
    const input=save(path.join(f.home,'waive-A.json'),{criterionId:'A',directCauses:[1,2,3,4,5,6].map(n=>'第 '+n+' 次設定值錯字'),reason:'只是設定值錯字，補做實測就能佐證'});
    const refused=f.call('rework',['waive',f.task,input],SUP);
    assert.notEqual(refused.status,0);
    assert.match(refused.stderr,new RegExp('條文 A 這一輪的共用審查 '+event.id+' 還沒有逐線處置'));
    f.ok(f.decide('main',{...perLane,reply:'整合線修正設定值後重派 A，各線依分派處理'}).result);
    await f.apply(event,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=3});
    assert.equal(f.ok(f.call('rework',['waive',f.task,input],SUP)).mode,'waived');
  });

  test(platform+': a lane that never confirms its ruling wakes the supervisor at the reply deadline, as its own review did in v1.33.0',async t=>{
    // R5L-3: v1.33.0 gave each lane its own review, and the reply became that lane's instruction with a 30-minute
    // deadline. V4 tells the lane once through its row; measured before this change, a lane that never answered was
    // never followed up, could not finish and kept the whole task from closing without anyone being told why.
    const f=fixture(t,platform),event=sharedFact(f);
    f.ok(f.decide('main',perLane).result);await f.apply(event,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=3});
    const file=path.join(f.task,'cross-lane-work.json'),ops=f.rows().find(r=>r.lane==='OPS'),web=f.rows().find(r=>r.lane==='WEB');
    const since=(lane,min)=>{const rows=read(file);for(const r of Object.values(rows))if(r.disposition&&r.owner===lane)r.createdAt=new Date(Date.now()-min*60000).toISOString();save(file,rows);};
    if(platform==='codex'){
      // The lane's own clock (supervisor-clock, run by the lane's native-watch), with the time moved on by the stamps.
      const clock=f.mod('supervisor-clock'),quiet=s=>Object.assign(s,{lastRealEventAt:Date.now()-5*60000,lastExecutorActivityAt:Date.now()-5*60000});
      const s=quiet(f.state(f.runs.OPS));since('OPS',10);
      assert.equal(clock.check(f.runs.OPS,f.binding(f.runs.OPS),s,true)?.instructionOverdue,undefined);
      since('OPS',31);
      const first=clock.check(f.runs.OPS,f.binding(f.runs.OPS),s,true);
      assert.ok(first.reasons.includes('instruction_overdue'));
      assert.equal(first.instructionOverdue.misses,1);assert.match(first.instructionOverdue.handling,/改道/);
      assert.match(first.instructionOverdue.what,/^OPS 線補驗條文 A（待接手線確認收到）：在 OPS 環境補驗 A/);
      assert.match(first.instructionOverdue.doneWhen,new RegExp('OPS 線在自己的對話用 supervise\\.cjs cross-lane 登記 receive（key '+ops.key+'）'));
      earlierRow(f,ops.key,31);
      const second=clock.check(f.runs.OPS,f.binding(f.runs.OPS),s,true);
      assert.equal(second.instructionOverdue.misses,2);assert.match(second.instructionOverdue.handling,/不通知使用者/);
      earlierRow(f,ops.key,31);
      assert.equal(clock.check(f.runs.OPS,f.binding(f.runs.OPS),s,true)?.instructionOverdue,undefined,'one deadline per row, as one per reply');
      // A lane that answers in time closes its instruction with its receipt, and nothing is raised.
      const w=quiet(f.state(f.runs.WEB));since('WEB',10);
      assert.equal(clock.check(f.runs.WEB,f.binding(f.runs.WEB),w,true)?.instructionOverdue,undefined);
      f.ok(f.receipt('WEB',{key:web.key,operation:'receive'}));since('WEB',31);
      assert.equal(clock.check(f.runs.WEB,f.binding(f.runs.WEB),w,true)?.instructionOverdue,undefined);
      assert.equal(f.rows().find(r=>r.key===web.key).overdue,undefined);
    }else{
      // The lane's own claude-watch raises it to the supervisor, the same way an overdue reply is raised. The fixture's
      // own watcher round left OPS a dispatch review; it is taken as answered before each start.
      const prompt=path.join(f.runs.OPS,'executor-prompt.txt');fs.writeFileSync(prompt,'OPS executor prompt');
      save(path.join(f.runs.OPS,'binding.json'),{...f.binding(f.runs.OPS),promptSha256:sha(prompt)});
      let out='',child=null,raised=null;
      t.after(()=>{if(child&&child.exitCode===null&&!child.signalCode)child.kill('SIGTERM');});
      for(let round=0;round<3&&!raised;round++){
        const s=f.state(f.runs.OPS);
        if(s.pending){s.seen.push(s.pending.id);Object.assign(s,{pending:null,phase:'watching'});}
        Object.assign(s,{executorOffset:s.executorOffset||0,turnText:s.turnText||[],reads:s.reads||0,lastRealEventAt:Date.now()-5*60000,lastExecutorActivityAt:Date.now()-5*60000});
        save(path.join(f.runs.OPS,'daemon-state.json'),s);
        since('OPS',31);
        child=spawn(process.execPath,[path.join(f.scripts,'claude-watch.cjs'),f.runs.OPS],{cwd:f.task,stdio:['ignore','pipe','pipe'],env:f.env(null)});
        for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>out+=chunk);
        await until(()=>f.state(f.runs.OPS).pending||child.exitCode!==null,()=>out);
        if(child.exitCode===null&&!child.signalCode)child.kill('SIGTERM');
        await until(()=>child.exitCode!==null||child.signalCode,()=>out);
        raised=f.state(f.runs.OPS).pending?.instructionOverdue?f.state(f.runs.OPS).pending:null;
      }
      assert.ok(raised,out);
      assert.equal(raised.instructionOverdue.misses,1);
      assert.match(raised.instructionOverdue.doneWhen,new RegExp('登記 receive（key '+ops.key+'）'));
    }
  });

  test(platform+': the executor\'s research ends the shared review only after every relevant lane is ruled, and says what to ask',async t=>{
    // R5L-4: registering research ends A's wait for study, the third way (after decide and waive) a shared hold is lifted
    // for every lane at once. Without the check WEB and OPS went back to A with no ruling of their own. The refusal goes to
    // the executor, who cannot rule lanes, so it says what to ask the supervisor, and the step works as written.
    const f=fixture(t,platform);failA(f,1,2);
    const event=f.watch('main');assert.ok(f.shared(event).some(i=>i.kind==='acceptance_rework'),JSON.stringify(event?.issues?.map(i=>i.kind)));
    const input=studyInput(t,f);
    const early=study(f,'research',input);
    assert.notEqual(early.status,0);
    assert.match(early.stderr,new RegExp('條文 A 這一輪的共用審查 '+event.id+' 還沒有逐線處置，登記研究會結束這件共用審查，各線會在不知道該做什麼的情況下進入下一步。下一步：用 question 事件請監督先逐線裁決，監督要用 reply 或 reject 回覆 '+event.id+' 並附 laneDispositions'));
    assert.deepEqual(studies(f),[],'nothing was registered');
    // The supervisor observed the review: the refusal now names the ruling for an answered review, which only it can add.
    f.ok(f.decide('main',{disposition:'observe',reason:'先等研究結果'}).result);await f.apply(event);
    const refused=study(f,'research',input);
    assert.notEqual(refused.status,0);
    const step=JSON.parse(refused.stderr.match(/監督要執行 supervise\.cjs cross-lane [^<]+ <JSON 檔>，內容 (\{.*\})。各線的分線處置登記後再執行這個指令/)[1]);
    // A quality failure involves main and WEB, which answers for A; OPS has no package on A and is not asked.
    assert.deepEqual([step.operation,step.eventId,step.laneDispositions.map(e=>e.lane)],['dispose',event.id,['main','WEB']]);
    const ruling={...step,reason:'各線依分派處理 A',laneDispositions:perLane.laneDispositions.filter(e=>e.lane!=='OPS')};
    assert.match(f.receipt('main',ruling,ids.main).stderr,/分線處置由監督登記或重評/);
    f.ok(f.receipt('main',ruling,SUP));
    assert.equal(f.ok(study(f,'research',input)).registered,'A');
    assert.equal(studies(f).length,1);
    assert.equal(f.mod('rework').status(f.task).find(r=>r.criterionId==='A').held,false,'the study lifted the hold once every lane was ruled');
  });

  test(platform+': reusing a study at the 6th failure needs this round\'s per-lane ruling, not the one from the 2nd',async t=>{
    // R5L-4: research-reuse is the executor's other way to end the wait for study. V4 allows it only from the 6th failure,
    // where A then waits for Jay; the lanes' rulings belong to one round's review, so the 2nd failure's do not count again.
    const f=fixture(t,platform);failA(f,1,2);
    const first=f.watch('main');
    f.ok(f.decide('main',perLane).result);await f.apply(first,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=3});
    const input=studyInput(t,f),studied=f.ok(study(f,'research',input));
    failA(f,3,6);
    const s=f.state(f.task);if(s.pending){s.seen.push(s.pending.id);Object.assign(s,{pending:null,phase:'watching'});save(path.join(f.task,'daemon-state.json'),s);}
    const event=f.watch('main');assert.ok(f.shared(event).some(i=>i.kind==='acceptance_rework'),JSON.stringify(event?.issues?.map(i=>i.kind)));
    const evidence=save(path.join(f.task,'reuse-proof.json'),{same:'設定檔與第 2 次相同'});
    const link={criterionId:'A',issueId:studied.issueId,workPackage:'WP-A-TRIAL',evidence,applicability:'同一設定檔、同一錯字類型，第 2 次的研究直接適用',
      directCauses:[3,4,5,6].map(n=>'第 '+n+' 次設定值錯字')};
    const refused=study(f,'research-reuse',link);
    assert.notEqual(refused.status,0);
    assert.match(refused.stderr,new RegExp('共用審查 '+event.id+' 還沒有逐線處置，登記研究會結束這件共用審查'));
    assert.match(refused.stderr,new RegExp('下一步：用 question 事件請監督先逐線裁決，監督要用 reply 或 reject 回覆 '+event.id+' 並附 laneDispositions'));
    assert.equal(studies(f).length,1,'nothing was registered');
    f.ok(f.decide('main',perLane).result);await f.apply(event,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=6});
    assert.equal(f.ok(study(f,'research-reuse',link)).registered,'A');
    assert.equal(f.ok(study(f,'research-reuse',link)).replayed,true,'a restart replays without asking again');
    assert.equal(f.mod('rework').status(f.task).find(r=>r.criterionId==='A').waitsForJay,true,'at the 6th failure the reused study hands A to Jay');
  });


  test(platform+': R6L-1/R6L-5 a row keeps its own deadline while another reply is the lane\'s instruction; the 2nd wake waits a full deadline; each wake is on the row',async t=>{
    // A6 took the row as OPS's instruction once; a reply to OPS's own event replaced it and the row was never timed again,
    // so a lane that never answered held the close with nobody told. The second wake also came on the next round when the
    // row was taken late, leaving no time for the reroute the first wake asked for. The monitoring center reads the rows,
    // so each wake is written on the row (M1), and main's own row is timed by main's clock like any lane's (ui_a6).
    const f=fixture(t,platform),event=sharedFact(f);
    f.ok(f.decide('main',perLane).result);await f.apply(event,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=3});
    const ops=f.rows().find(r=>r.lane==='OPS'),row=key=>f.rows().find(r=>r.key===key);
    waited(f,'OPS',10);assert.equal(await tick(platform,f,'OPS'),null,'inside the 30 minutes');
    // OPS's own review is answered meanwhile; OPS has not done what that reply asks, so the reply stays its instruction.
    const own={eventId:'dispatch-ops-own',what:'OPS 自己那件審查的回覆',doneWhen:null,sentAt:Date.now(),deadlineMs:1800000,misses:0,done:[{file:path.join(f.task,'ops-own-reply.json')}]};
    assert.equal(await tick(platform,f,'OPS',s=>{s.instruction=own;}),null);
    waited(f,'OPS',31);
    const first=await tick(platform,f,'OPS');
    assert.ok(first,'the row still wakes the supervisor at its deadline');
    assert.deepEqual([first.eventId,first.misses],[event.id,1]);assert.match(first.doneWhen,new RegExp('receive（key '+ops.key+'）'));
    assert.equal(f.state(f.runs.OPS).instruction?.eventId,'dispatch-ops-own','OPS\'s own reply is still its instruction');
    assert.equal(row(ops.key).overdue.misses,1,'the wake is on the row the monitoring center reads');
    assert.ok(Date.now()-Date.parse(row(ops.key).overdue.at)<60000);
    waited(f,'OPS',70);
    assert.equal(await tick(platform,f,'OPS'),null,'the second wake waits 30 minutes after the first, not 60 after the row');
    earlierRow(f,ops.key,31);
    const second=await tick(platform,f,'OPS');
    assert.equal(second?.misses,2);assert.match(second.handling,/第二次逾時/);assert.equal(row(ops.key).overdue.misses,2);
    earlierRow(f,ops.key,31);
    assert.equal(await tick(platform,f,'OPS'),null,'two wakes per ruling');
    // main's own row (ui_a6): main moved on, so its reply closed, and it never confirmed the row; main's clock wakes for it.
    const mine=f.rows().find(r=>r.lane==='main');waited(f,'main',65);
    const due=await tick(platform,f,'main',s=>{s.lastRealEventAt=Date.now();});
    assert.deepEqual([due?.eventId,due?.misses],[event.id,1],'main\'s own row is timed by main\'s clock');
    assert.match(due.doneWhen,new RegExp('^main 線在自己的對話用 supervise\\.cjs cross-lane 登記 receive（key '+mine.key+'）'));
    assert.equal(f.state(f.task).instruction,null);assert.equal(row(mine.key).overdue.misses,1);
  });

  test(platform+': R6L-2 main\'s reply and main\'s own row of the same ruling share one deadline: two wakes, not four',async t=>{
    // The reply became main's instruction as in v1.33.0 and main's row was timed again after it, so one ruling woke the
    // supervisor four times while main never moved.
    const f=fixture(t,platform),event=sharedFact(f);
    f.ok(f.decide('main',perLane).result);await f.apply(event,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=3});
    const main=f.rows().find(r=>r.lane==='main');
    const s0=f.state(f.task);assert.equal(s0.instruction?.eventId,event.id,'the reply is main\'s instruction, as in v1.33.0');
    // main has not done what the reply asks (its done is not met) and has not confirmed its row.
    Object.assign(s0.instruction,{sentAt:Date.now()-31*60000,done:[{file:path.join(f.task,'main-not-yet.json')}]});
    save(path.join(f.task,'daemon-state.json'),s0);waited(f,'main',31);
    const wakes=[await tick(platform,f,'main')];
    wakes.push(await tick(platform,f,'main',s=>{earlier(s.instruction,31);s.instruction.sentAt-=31*60000;}));
    for(let i=0;i<2;i++){waited(f,'main',61+30*i);earlierRow(f,main.key,31);wakes.push(await tick(platform,f,'main'));}
    assert.deepEqual(wakes.map(w=>w&&[w.eventId,w.misses]),[[event.id,1],[event.id,2],null,null]);
    assert.equal(f.rows().find(r=>r.key===main.key).overdue.misses,2,'the reply\'s wakes are on main\'s row too');
  });

  test(platform+': R6L-6 a handoff\'s overdue notice names the receipt fields its lane is asked for, in plain words',async t=>{
    // The supervisor relays doneWhen to a lane; with only the key, the receipt it asked for was refused.
    const f=fixture(t,platform),evidence=save(path.join(f.task,'handoff-proof.json'),{built:'candidate B'});
    const row=f.ok(f.receipt('main',{operation:'handoff',owner:'OPS',criterionId:'B',commit:'abc1234',reason:'OPS 驗 B 的整合候選',evidence:[evidence]},ids.main));
    waited(f,'OPS',31);
    const due=await tick(platform,f,'OPS');
    assert.ok(due);assert.match(due.what,/^OPS 線交接條文 B（待接手線確認收到）/);assert.doesNotMatch(due.what,/assigned/);
    const asked=JSON.parse(due.doneWhen.match(/內容 (\{.*\})$/)[1]);
    assert.deepEqual([asked.key,asked.operation,asked.commit],[row.key,'receive','abc1234']);
    const own=save(path.join(f.task,'ops-received.json'),{read:'candidate B'});
    assert.equal(f.ok(f.receipt('OPS',{...asked,evidence:[own]})).state,'received','the receipt as the notice asks is taken');
  });

  test(platform+': R6L-3 a ruling submitted but not applied yet tells decide to wait and rerun, and the same decide then lifts',async t=>{
    // Codex applies the ruling in main's watcher; until then decide asked the supervisor to send the ruling again, which
    // only came back as a duplicate. Claude Code writes the rows with the decision, so there is no wait.
    const f=fixture(t,platform),event=sharedFact(f);
    const input=save(path.join(f.home,'decide-A.json'),{criterionId:'A',decision:'整合線排除外因後重派 A',ruling:'Jay 原話：先排除外因',qaRecords:[]});
    f.ok(f.decide('main',perLane).result);
    if(platform==='codex'){
      const early=f.call('rework',['decide',f.task,input],SUP);
      assert.notEqual(early.status,0);
      assert.match(early.stderr,new RegExp('共用審查 '+event.id+' 的裁決已提交，監看套用中，各線的分線處置還沒寫入。下一步：稍候用同一個指令重跑。'));
      assert.doesNotMatch(early.stderr,/用 reply 或 reject 回覆/);
      await f.apply(event,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=3});
    }
    assert.equal(f.ok(f.call('rework',['decide',f.task,input],SUP)).decided,'A');
  });

  test(platform+': R6L-4 a lane that became responsible after the review needs its own ruling before decide lifts',async t=>{
    // The review listed main and WEB. A moved to OPS's segment; re-ruling the two voided rows let decide lift while OPS,
    // now answering for A, had no row and no notice. Required lanes are counted now by the same rule as the review.
    const f=fixture(t,platform);
    f.verdict('WEB','WP-WEB-1','external');f.verdict('main','WP-MAIN-1','external');
    const event=f.watch('main');
    assert.deepEqual(f.shared(event)[0].detail.relevantLanes,['main','WEB']);
    f.ok(f.decide('main',{...perLane,laneDispositions:perLane.laneDispositions.filter(e=>e.lane!=='OPS')}).result);
    await f.apply(event,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=2});
    save(path.join(f.task,'segments.json'),{segments:[{id:'WEB',lane:'OPS',criteria:['A'],dependsOn:[]},{id:'OPS',lane:'OPS',criteria:['B'],dependsOn:[]}]});
    const input=save(path.join(f.home,'decide-A.json'),{criterionId:'A',decision:'改由 OPS 主責後重派 A',ruling:'Jay 原話：先排除外因',qaRecords:[]});
    const refused=f.call('rework',['decide',f.task,input],SUP);
    assert.notEqual(refused.status,0);
    assert.match(refused.stderr,/有失效的分線處置還沒重評（WEB、main），也還沒有 OPS（目前的主責線） 的分線處置/);
    const steps=[...refused.stderr.matchAll(/內容 (\{.*?\})(?=，並|，之後)/g)].map(m=>JSON.parse(m[1]));
    assert.deepEqual(steps.map(s=>s.replaces?'replaces':s.laneDispositions.map(e=>e.lane).join()),['replaces','replaces','OPS']);
    assert.notEqual(f.call('rework',['decide',f.task,input],SUP).status,0);
    for(const step of steps.filter(s=>s.replaces))f.ok(f.receipt('main',{...step,action:'acknowledge',instruction:'A 改由 OPS 主責，知悉'},SUP));
    assert.match(f.call('rework',['decide',f.task,input],SUP).stderr,/還沒有逐線處置，缺 OPS（目前的主責線）/,'re-ruling the voided rows is not enough');
    const add=steps.find(s=>s.eventId);
    f.ok(f.receipt('main',{...add,reason:'A 改由 OPS 主責',laneDispositions:[{lane:'OPS',action:'assign',instruction:'OPS 接手 A，排除外因後重派'}]},SUP));
    assert.equal(f.ok(f.call('rework',['decide',f.task,input],SUP)).decided,'A');
    assert.deepEqual(f.rows().filter(r=>r.lane==='OPS').map(r=>[r.action,r.state]),[['assign','assigned']]);
    assert.ok(f.notices().some(m=>m.executorId==='exec-OPS'),'OPS is told');
  });

  test(platform+': R6L-8 a different ruling for a lane that has one is refused, and replaces with a reason reassigns it',async t=>{
    // A6 returned OPS's old row as success when the supervisor reassigned it, so the close still waited on a lane that
    // never answered and nobody was woken again.
    const f=fixture(t,platform),event=sharedFact(f);
    f.ok(f.decide('main',perLane).result);await f.apply(event,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=3});
    const ops=f.rows().find(r=>r.lane==='OPS');
    const again={operation:'dispose',eventId:event.id,reason:perLane.reply,laneDispositions:perLane.laneDispositions};
    assert.equal(f.ok(f.receipt('main',again,SUP)).find(r=>r.lane==='OPS').key,ops.key,'the same ruling again is a restart');
    const moved=f.receipt('main',{operation:'dispose',eventId:event.id,reason:'OPS 一直沒回',laneDispositions:[{lane:'OPS',action:'assign',assignee:'main',instruction:'整合線補驗 A'}]},SUP);
    assert.notEqual(moved.status,0);
    assert.match(moved.stderr,/條文 A 給 OPS 線的分線處置已有一筆（OPS 線補驗條文 A（待接手線確認收到）），這次的內容不同。改派執行 supervise\.cjs cross-lane /);
    const template=JSON.parse(moved.stderr.match(/內容 (\{.*\})/)[1]);
    assert.deepEqual([template.replaces,template.assignee],[ops.key,'main']);
    assert.equal(f.rows().find(r=>r.key===ops.key).state,'assigned','nothing changed');
    const {reason:_r,...unexplained}=template;
    assert.match(f.receipt('main',{...unexplained,instruction:'整合線補驗 A'},SUP).stderr,/改派還沒失效的分線處置要寫 reason/);
    const made=f.ok(f.receipt('main',{...template,reason:'OPS 兩次逾時沒有回應',instruction:'整合線補驗 A'},SUP));
    assert.deepEqual([made.lane,made.owner,made.action,made.state,made.replaces],['OPS','main','assign','assigned',ops.key]);
    const old=f.rows().find(r=>r.key===ops.key);
    assert.deepEqual([old.state,old.replacedBy,old.replacedByActor,old.replacedReason],['closed',made.key,SUP,'OPS 兩次逾時沒有回應']);
    assert.ok(Date.parse(old.replacedAt));
    assert.doesNotMatch(f.confirm()||'',/OPS 線補驗/,'the close no longer waits on OPS');
    // main confirms its own row; the reassigned row now waits for main, timed from the reassignment by main's clock.
    const mine=f.rows().find(r=>r.lane==='main');f.ok(f.receipt('main',{key:mine.key,operation:'receive'}));
    waited(f,'main',31);
    const due=await tick(platform,f,'main',s=>{s.lastRealEventAt=Date.now();});
    assert.equal(due?.misses,1);assert.match(due.what,/^main 線交辦條文 A/);
    assert.match(due.doneWhen,new RegExp('receive（key '+made.key+'）'),'main takes the reassigned row with its own deadline');
  });

  test(platform+': R7L-2 a row another lane takes names the lane it was given to, and every other row reads as before',async t=>{
    // When one criterion has two open rows for the same lane, the supervisor has to tell which one was reassigned from
    // another lane to know which lane to chase. A7 listed both as "main 線交辦條文 A（待接手線確認收到）" in the close check,
    // the run page and the overdue wake, although main's notice said the second one was OPS's, taken by main.
    const f=fixture(t,platform),event=sharedFact(f),lc=f.mod('lane-coordination');
    f.ok(f.decide('main',perLane).result);await f.apply(event,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=3});
    const moved=f.receipt('main',{operation:'dispose',eventId:event.id,reason:'OPS 一直沒回',laneDispositions:[{lane:'OPS',action:'assign',assignee:'main',instruction:'整合線補驗 A'}]},SUP);
    const made=f.ok(f.receipt('main',{...JSON.parse(moved.stderr.match(/內容 (\{.*\})/)[1]),reason:'OPS 兩次逾時沒有回應',instruction:'整合線補驗 A'},SUP));
    const mine=f.rows().find(r=>r.lane==='main'),two=state=>['main 線交辦條文 A（'+state+'）','main 線交辦條文 A（給 OPS 線的交辦，由 main 線接手，'+state+'）'];
    assert.ok(f.confirm().includes('仍有跨線待辦未結案：WEB 線知悉條文 A（待接手線確認收到）；'+two('待接手線確認收到').join('；')+'。'),f.confirm());
    const keys=['LONG_TASK_REGISTER','LONG_TASK_HOME','LONG_TASK_TELEMETRY_DIR'],saved=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
    Object.assign(process.env,{LONG_TASK_REGISTER:'0',LONG_TASK_HOME:path.join(f.home,'lt-home'),LONG_TASK_TELEMETRY_DIR:path.join(f.home,'metrics')});
    t.after(()=>{for(const [k,v] of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;});
    f.mod('dashboard').write(f.task,{binding:f.binding(f.task),state:f.state(f.task),snapshot:read(path.join(f.task,'dispatch.json')),paced:{packages:[]},alive:true,paused:false});
    const page=fs.readFileSync(path.join(f.task,'監督儀表板.md'),'utf8');
    assert.ok(page.includes('- '+two('待接手線確認收到')[0]+'：')&&page.includes('- '+two('待接手線確認收到')[1]+'：整合線補驗 A'),page);
    f.ok(f.receipt('main',{key:mine.key,operation:'receive'}));
    waited(f,'main',31);
    const due=await tick(platform,f,'main',s=>{s.lastRealEventAt=Date.now();});
    assert.ok(due?.what.startsWith(two('待接手線確認收到')[1]+'：整合線補驗 A'),due?.what);
    f.ok(f.receipt('main',{key:made.key,operation:'receive'}));
    assert.ok(f.confirm().includes('：WEB 線知悉條文 A（待接手線確認收到）；'+two('已收到未開工').join('；')+'。'),f.confirm());
    // A row its own lane handles, a handoff and a cross-lane issue read exactly as they did before, in every state.
    const before=row=>row.disposition?row.owner+' 線'+lc.ACTIONS[row.action]+'條文 '+row.criterionId+'（'+lc.STATES[row.state]+'）':
      (row.owner||'待指定主責')+' 線'+(row.handoff?'交接':'跨線問題')+'條文 '+row.criterionId+'（'+(lc.STATES[row.state]||row.state)+'）';
    for(const state of Object.keys(lc.STATES))for(const row of [...Object.keys(lc.ACTIONS).map(action=>({disposition:true,lane:'OPS',owner:'OPS',action,criterionId:'A',state})),
      {handoff:true,owner:'OPS',criterionId:'B',state},{owner:null,criterionId:'C',state}])assert.equal(lc.label(row),before(row));
  });


}
