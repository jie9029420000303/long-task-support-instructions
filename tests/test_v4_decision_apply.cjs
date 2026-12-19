'use strict';
// r4_e2e E2E-1, 1A, 2A and E2E-3 (fourth-round review, batch 9), with the shipped supervise.cjs and a real native-watch.cjs
// process on transport fixtures only (mock-codex-app-server.cjs). No App, account or live install is touched.
// E2E-1: a V4 ruling counts once the watcher hands its answer to the executor. supervise decision used to write the
// adoption when the decision was submitted. When the watcher then refused that decision (a file its laneClose cites was
// gone, N11), the adoption stayed: the dashboard and brief counted both criteria as passed, and the corrected ruling could
// not replace it, because adjudicate keeps the first row per event and criterion.
// 2A: once the answer is out, the record that refuses a second submission also makes the ruling the executor's. A restart
// used to check the cited files again and refuse the decision, and nothing could submit another, so the event never
// closed. The watcher checks the files before the send only, and keeps what they held with the ruling.
// R5-CD-1 and R5-CD-2 (round five, r5_collect_decision): collect read the raw reply where the watcher had sent the
// validated one, and an older run's closing page kept saying the watch was running.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process');
const repo=path.resolve(__dirname,'..');
const scriptsOf=platform=>path.join(repo,platform==='codex'?'codex/.agents':'claude-code/.claude','skills/long-task-supervisor/scripts');
const scripts=scriptsOf('codex');
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
const sha=file=>digest(fs.readFileSync(file));
const save=(file,value)=>{fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value,null,2)+'\n');return file;};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
async function until(fn,errors=()=>'',ms=20000){
  const end=Date.now()+ms;
  while(Date.now()<end){try{if(fn())return;}catch{}await new Promise(resolve=>setTimeout(resolve,50));}
  throw Error('Timed out '+fn+'\n'+errors());
}
// A V4 run whose executor submitted package WP1 for criteria A and B, registered as candidate.cjs --review registers it,
// with the review already delivered to the supervisor. The executor's snapshot claims both passed, as a submission does.
function fixture(t,{older=false}={}){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v4-decision-apply-'))),run=path.join(root,'run');
  fs.mkdirSync(run);
  const children=[];let output='';
  t.after(async()=>{
    for(const child of children)if(child.exitCode===null&&!child.signalCode)child.kill('SIGTERM');
    await until(()=>children.every(child=>child.exitCode!==null||child.signalCode),()=>output);
    fs.rmSync(root,{recursive:true,force:true});
  });
  const source=save(path.join(root,'source.md'),'A: the report counts every row.\nB: the report names its source.\n');
  const criteria=['A','B'].map(id=>({id,requirement:'requirement '+id,source:'source.md',verify:'check '+id,verificationPlan:{checkAt:'criterion',evidenceOnly:true}}));
  const contract=save(path.join(run,'contract.json'),{goal:'g',authorization:'isolated fixture',criteria,sources:[{path:source,sha256:sha(source)}]});
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID();
  const binding={platform:'codex',workflowVersion:11,workflowRevision:4,supervisorId,executorId,executorDesktopId:'local_'+executorId,callerTurnId:crypto.randomUUID(),
    contractSha256:sha(contract),createdAt:new Date().toISOString(),projectRoot:root,allowedRoots:[root],loginSites:[],
    executorLog:save(path.join(root,'executor.jsonl'),''),dispatchAudit:{enabled:true,snapshot:'dispatch.json'}};
  // A run opened before V4 (v1.33.0) has workflowVersion 11 without workflowRevision.
  if(older)delete binding.workflowRevision;
  save(path.join(run,'binding.json'),binding);
  const proof=save(path.join(root,'proof.json'),{observed:1});
  const manifest=save(path.join(root,'manifest.json'),{files:[{path:proof,sha256:sha(proof)}],
    review:{criteria:['A','B'],packageCriteria:{WP1:['A','B']},intent:{A:'pass',B:'pass'},evidence:{A:[proof],B:[proof]},contractStateSha256:binding.contractSha256}});
  const at=new Date().toISOString(),revision='sha256:'+sha(manifest),event={id:'ev1',kind:'submission',revision,manifest,at};
  fs.mkdirSync(path.join(run,'submitted-candidates'));
  save(path.join(run,'submitted-candidates',revision.slice(7)+'.json'),{manifest,criteria:['A','B'],packageCriteria:{WP1:['A','B']},submittedAt:at});
  save(path.join(run,'dispatch.json'),{updatedAt:at,capacity:{verified:2,evidence:['isolated fixture']},
    packages:{ready:[],inFlight:[],returned:[{id:'WP1',acceptanceIds:['A','B'],integrated:true,submission:{revision,manifest,criteria:['A','B']},submittedAt:at}],
      blocked:[],completed:[],recurringRework:[]},
    acceptance:{revision:'r1',items:['A','B'].map(id=>({id,status:'PASS',evidence:[proof]}))}});
  save(path.join(run,'segments.json'),{schemaVersion:1,segments:[{id:'S1',criteria:['A','B'],dependsOn:[]}]});
  save(path.join(run,'daemon-state.json'),{phase:'awaiting_decision',seen:[],pending:event,inflight:null,eventQueue:[],cursor:null,starts:0,reads:0,
    messages:[{target:supervisorId,key:'review-ev1',at}],supervisorWake:{ev1:{deliveredAt:Date.now(),assistantMarker:null,activityMarker:null,wakeSentAt:null}}});
  const env={PATH:process.env.PATH,TMPDIR:os.tmpdir(),HOME:root,CODEX_HOME:root,CLAUDE_CONFIG_DIR:root,LONG_TASK_HOME:path.join(root,'home'),
    LONG_TASK_TELEMETRY_DIR:path.join(root,'metrics'),LONG_TASK_REGISTER:'0',LONG_TASK_NOTIFY_DISABLE:'1',OPENCODEX_OCX_BIN:path.join(root,'no-ocx'),LANG:'en_US.UTF-8'};
  const supervise=(...args)=>spawnSync(process.execPath,[path.join(scripts,'supervise.cjs'),...args],
    {cwd:root,encoding:'utf8',timeout:20000,env:{...env,CODEX_THREAD_ID:supervisorId}});
  const ok=result=>{assert.equal(result.status,0,result.stderr||result.stdout);return JSON.parse(result.stdout);};
  const mock=path.join(root,'mock.json'),sent=path.join(root,'sent.json'),gate=path.join(root,'readback-gate');
  save(mock,{executorId,supervisorId,noTurn:true});
  const launch=(extra={})=>{
    const child=spawn(process.execPath,[path.join(scripts,'native-watch.cjs'),run],{cwd:root,stdio:['ignore','pipe','pipe'],env:{...env,
      CODEX_APP_TOOLS_SERVER_PATH:path.join(__dirname,'mock-codex-app-server.cjs'),MOCK_CODEX_FIXTURE:mock,MOCK_CODEX_SENT:sent,
      CODEX_SUPERVISOR_DECISION_POLL_MS:'100',CODEX_WATCH_IDLE_SLEEP_MS:'150',...extra}});
    children.push(child);for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>output+=chunk);
    return child;
  };
  const daemon=()=>read(path.join(run,'daemon-state.json'));
  const history=path.join(run,'acceptance-history.jsonl');
  const rows=()=>(fs.existsSync(history)?fs.readFileSync(history,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)):[])
    .filter(row=>row.eventId==='ev1'&&['adjudicated','verdict'].includes(row.kind)).map(row=>row.kind+' '+row.criterionId+' '+(row.status||row.outcome)).sort();
  const effective=()=>Object.fromEntries(require(path.join(scripts,'acceptance-audit.cjs')).effectiveItems(run,read(path.join(run,'dispatch.json'))).map(item=>[item.id,item.status]));
  const passed=()=>ok(supervise('brief',run)).segments[0].passed;
  const dashboard=()=>fs.readFileSync(path.join(run,'監督儀表板.md'),'utf8');
  const debug=()=>output+'\n'+fs.readFileSync(path.join(run,'daemon-state.json'),'utf8');
  // supervise context records what the supervisor received, which supervise decision requires before a ruling.
  const draft=ok(supervise('context',run,'ev1')).decisionPath;
  const decide=decision=>supervise('decision',run,save(draft,{eventId:'ev1',revision,disposition:'reply',...decision}));
  return {root,run,binding,proof,mock,sent,gate,ok,launch,daemon,rows,effective,passed,dashboard,debug,decide};
}
const laneClose=evidence=>({status:'working',todo:['wait for the next segment'],evidence,handoffs:[]});
const adoptBoth=evidence=>({reply:'A and B are adopted from the cited proof.',laneClose:laneClose(evidence),packageRulings:[{id:'WP1',accepted:['A','B'],failed:[],remaining:[]}]});

test('codex E2E-1: a V4 decision the watcher refuses leaves no adoption, and the corrected ruling is the one that counts',async t=>{
  const f=fixture(t),cited=save(path.join(f.root,'cited.json'),{cited:true});
  f.ok(f.decide(adoptBoth(cited)));
  // Submitted is not applied: nothing counts before the watcher hands the answer over.
  assert.deepEqual(f.rows(),[]);
  assert.deepEqual(f.effective(),{A:'PENDING',B:'PENDING'});
  assert.deepEqual(f.passed(),[]);
  // The cited file is gone before the watcher applies the decision, so the watcher refuses it (N11).
  fs.rmSync(cited);
  f.launch();
  await until(()=>f.daemon().decisionErrors?.ev1,f.debug);
  assert.match(f.daemon().decisionErrors.ev1.message,/laneClose\.evidence/);
  assert.deepEqual(f.rows(),[],'a refused decision leaves no adoption');
  assert.match(f.dashboard(),/通過 0，未通過 2/);
  // The corrected ruling fails A with its basis and adopts B. It replaces the refused one as a whole.
  const basis={id:'A',requirement:'requirement A',expected:'every row counted',actual:'the cited count is gone and was not observed again',evidence:[f.proof+'#observed'],owner:'main'};
  f.ok(f.decide({reply:'B is adopted. A goes back for a new count.',laneClose:laneClose(f.proof),
    packageRulings:[{id:'WP1',accepted:['B'],failed:['A'],remaining:[],failureBasis:[basis]}]}));
  await until(()=>f.daemon().resolved?.ev1,f.debug);
  assert.deepEqual(f.rows(),['adjudicated A FAIL','adjudicated B PASS','verdict A FAIL']);
  assert.deepEqual(f.effective(),{A:'PENDING',B:'PASS'});
  assert.deepEqual(f.passed(),['B']);
  // The watcher's last write, when it ends, counts what was applied.
  fs.writeFileSync(path.join(f.run,'STOP'),'stop\n');
  await until(()=>f.daemon().endedAt,f.debug);
  assert.match(f.dashboard(),/背景監看：已停止/);
  assert.match(f.dashboard(),/通過 1，未通過 1/);
});

for(const mode of ['in flight','recorded'])test('codex 2A: once the answer is '+mode+', a restart finishes the ruling although a cited file is gone',async t=>{
  const f=fixture(t),cited=save(path.join(f.root,'cited.json'),{cited:true}),checked=sha(cited);
  // The executor's chat shows the answer only once the gate exists, so the first watcher stops between the send and its read-back.
  save(f.mock,{executorId:f.binding.executorId,supervisorId:f.binding.supervisorId,noTurn:true,receiptGate:f.gate});
  f.ok(f.decide(adoptBoth(cited)));
  const first=f.launch({LONG_TASK_RECEIPT_RETRY_MS:'60000'});
  await until(()=>f.daemon().inflight?.phase==='sent-awaiting-readback',f.debug);
  first.kill('SIGKILL');
  await until(()=>first.exitCode!==null||first.signalCode,f.debug);
  const answers=()=>read(f.sent).filter(text=>text.startsWith('LONG_TASK_DELIVERY:answer-ev1')).length;
  assert.equal(answers(),1);
  // The record of that send refuses any other decision on the event, so this ruling is the only one it can still get.
  const replaced=f.decide(adoptBoth(f.proof));
  assert.notEqual(replaced.status,0);
  // The refusal says what to do next: restart the watch, which applies the submitted ruling.
  assert.match(replaced.stderr,/Delivery already in flight; reconcile first\. 這個事件的答覆已交給執行端，裁決不能再改。背景監看停了的話，照 status 回傳的 watch\.restartCommand 重啟，它會用已提交的裁決完成套用。/);
  fs.rmSync(cited);
  if(mode==='recorded'){
    // The read-back confirmed the answer and the watcher stopped before applying it: the state markSent leaves.
    const state=f.daemon();
    state.messages.push({target:f.binding.executorId,key:'answer-ev1',at:new Date().toISOString()});state.inflight=null;
    save(path.join(f.run,'daemon-state.json'),state);
  }
  fs.writeFileSync(f.gate,'shown');
  f.launch();
  await until(()=>f.daemon().resolved?.ev1,f.debug);
  const state=f.daemon();
  assert.equal(state.decisionErrors?.ev1,undefined);
  // What the cited file held when the watcher checked it, before the send, stays with the ruling.
  assert.deepEqual(state.resolved.ev1.verifiedEvidence,[{path:cited,sha256:checked}]);
  assert.equal(state.verifiedEvidence?.ev1,undefined);
  assert.deepEqual(f.rows(),['adjudicated A PASS','adjudicated B PASS']);
  assert.deepEqual(f.effective(),{A:'PASS',B:'PASS'});
  assert.equal(answers(),1,'the answer is never sent twice');
});

// A ruling's answer goes out as the watcher validated it: each sentence with a time or threshold that rests on the
// supervisor's own proposal gets 「監督提議、未經 Jay 決定：」 before it (task-policy sourced). A restart compared the in-flight answer with
// the raw submitted reply, so such an answer always stopped at needs_reconcile, in an older run as in a V4 one.
for(const older of [false,true])test('codex restart: a sent answer carrying a supervisor proposal is confirmed and applied after a restart ('+(older?'older run':'V4')+')',async t=>{
  const f=fixture(t,{older});
  save(f.mock,{executorId:f.binding.executorId,supervisorId:f.binding.supervisorId,noTurn:true,receiptGate:f.gate});
  const sentence='今天 18:00 前補上 B 的來源說明。';
  f.ok(f.decide({...adoptBoth(f.proof),reply:'A and B are adopted from the cited proof.\n'+sentence,bases:[{kind:'proposal',sentence}]}));
  const first=f.launch({LONG_TASK_RECEIPT_RETRY_MS:'60000'});
  await until(()=>f.daemon().inflight?.phase==='sent-awaiting-readback',f.debug);
  const flight=f.daemon().inflight;
  first.kill('SIGKILL');
  await until(()=>first.exitCode!==null||first.signalCode,f.debug);
  const answers=()=>read(f.sent).filter(text=>text.startsWith('LONG_TASK_DELIVERY:answer-ev1'));
  assert.equal(answers().length,1);
  assert.ok(answers()[0].includes('監督提議、未經 Jay 決定：'+sentence),'the executor got the proposal marked as such');
  fs.writeFileSync(f.gate,'shown');
  const second=f.launch();
  await until(()=>f.daemon().resolved?.ev1||f.daemon().phase==='needs_reconcile',f.debug);
  assert.notEqual(f.daemon().phase,'needs_reconcile',f.debug());
  assert.ok(f.daemon().resolved.ev1.decision.reply.includes('監督提議、未經 Jay 決定：'+sentence));
  assert.equal(answers().length,1,'the answer is never sent twice');
  // An answer that waited behind a busy executor is confirmed after its event is resolved (settleQueued). A restart
  // during that read-back checks it against the event's resolved record, which holds the reply as it was sent.
  second.kill('SIGKILL');
  await until(()=>second.exitCode!==null||second.signalCode,f.debug);
  const state=f.daemon();
  state.messages=state.messages.filter(item=>item.key!=='answer-ev1');state.inflight={...flight,busySince:null,phase:'queued-target-idle'};
  save(path.join(f.run,'daemon-state.json'),state);
  f.launch();
  await until(()=>f.daemon().messages.some(item=>item.key==='answer-ev1')||f.daemon().phase==='needs_reconcile',f.debug);
  assert.notEqual(f.daemon().phase,'needs_reconcile',f.debug());
  assert.equal(answers().length,1,'confirmed by reading it back, never sent again');
});

// A supervisor refused a second submission did not learn what to do instead: in V4 the ruling it already submitted is
// the executor's and the watcher applies it once running (2A), and an older run is reconciled by reading the delivery
// back. The refusal keeps its English start and names that next step, for every state of the answer.
test('codex: a second submission after the answer is out names the next step, in a V4 run and an older one',t=>{
  const run=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v4-decision-refusal-')));
  t.after(()=>fs.rmSync(run,{recursive:true,force:true}));
  const commit=require(path.join(scripts,'decision-commit.cjs')),event={id:'ev1',kind:'question',text:'q',at:new Date().toISOString()};
  const next=[[{workflowVersion:11,workflowRevision:4},'這個事件的答覆已交給執行端，裁決不能再改。背景監看停了的話，照 status 回傳的 watch.restartCommand 重啟，它會用已提交的裁決完成套用。'],
    [{workflowVersion:11},'這個事件的答覆已經送出，請照原本的對帳做法讀回核對送達紀錄，不要重送或另交一份裁決。']];
  for(const [binding,sentence] of next)for(const [record,state] of [['in flight',{inflight:{key:'answer-ev1'}}],['recorded',{messages:[{key:'answer-ev1'}]}],['queued',{queuedDeliveries:{'answer-ev1':{}}}]]){
    save(path.join(run,'daemon-state.json'),{phase:'awaiting_decision',pending:event,...state});
    assert.throws(()=>commit.submit(run,binding,{},event,null,{eventId:'ev1',disposition:'reply',reply:'again'},Buffer.from('{}')),
      {message:'Delivery already '+record+'; reconcile first. '+sentence});
    assert.equal(fs.existsSync(commit.file(run,'ev1')),false,'nothing is submitted');
  }
});

for(const platform of ['codex','claude-code'])test(platform+' 1A: the dashboard and brief count a V4 criterion by an applied ruling only, an older run by its snapshot',t=>{
  const run=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v4-decision-count-')));
  t.after(()=>fs.rmSync(run,{recursive:true,force:true}));
  const v4={workflowVersion:11,workflowRevision:4};
  save(path.join(run,'binding.json'),v4);
  const {counted}=require(path.join(scriptsOf(platform),'acceptance-audit.cjs'));
  const snapshot={acceptance:{revision:'r1',items:[{id:'A',status:'PASS'},{id:'B',status:'FAIL'}]}};
  // No ruling applied yet: the executor's own PASS waits for one.
  assert.deepEqual(counted(run,v4,snapshot).acceptance.items.map(item=>item.status),['PENDING','FAIL']);
  assert.equal(snapshot.acceptance.items[0].status,'PASS','the snapshot itself is left as it is');
  for(const older of [{workflowVersion:11},{}])assert.equal(counted(run,older,snapshot),snapshot);
});

// r5 R5-CD-2: an older run gets the same closing page. It only drops a reminder that no longer holds.
test('codex E2E-3: a closing page says the watch has ended and drops the instruction it no longer follows, in a V4 run and an older one',()=>{
  const {render}=require(path.join(scripts,'dashboard.cjs'));
  const state={phase:'accepted',acceptedAt:new Date().toISOString(),instruction:{what:'wait for the next segment',sentAt:Date.now(),deadlineMs:60000}};
  const page=(binding,extra)=>render({binding,state:{...state,...extra},snapshot:null,paced:{packages:[]},alive:false});
  for(const binding of [{workflowVersion:11,workflowRevision:4},{workflowVersion:11},{}]){
    const closed=page(binding),label=JSON.stringify(binding);
    assert.match(closed,/背景監看：已停止（狀態 accepted）/,label);
    assert.match(closed,/結案：.*驗收通過，任務已結案；背景監看隨之結束，本頁停在結案時的內容，之後不再更新。/,label);
    assert.doesNotMatch(closed,/等執行端回應的指示/,label);
    // Before acceptance the instruction is still followed and shown.
    assert.match(page(binding,{phase:'watching'}),/等執行端回應的指示：wait for the next segment/,label);
    assert.doesNotMatch(page(binding,{phase:'watching'}),/結案：/,label);
  }
});

// r5 R5-CD-1: collect checks that the executor got the ruling it applies by comparing the delivery receipt with the
// reply. The receipt keeps the hash of the reply the watcher sent, with 「監督提議、未經 Jay 決定：」 before each proposal,
// and collect compared it with the raw submitted reply, so every package of such a ruling was refused with an English
// mismatch and no next step, in an older run as in a V4 one, and the task could not close. collect now reads the reply
// the watcher sent (decision-commit sentDecision, the rule of the restart check above). The ruling is submitted with the
// shipped supervise decision and sent by a real watcher. Its collect step is package-review apply, called directly: this
// fixture has no work-package file for dispatch.cjs collect, whose full path the round-five reproduction runs.
for(const older of [false,true])test('codex R5-CD-1: a ruling whose reply carries a supervisor proposal applies with collect ('+(older?'older run':'V4')+')',async t=>{
  const f=fixture(t,{older});
  const sentence='今天 18:00 前補上 B 的來源說明。';
  f.ok(f.decide({...adoptBoth(f.proof),reply:'A and B are adopted from the cited proof.\n'+sentence,bases:[{kind:'proposal',sentence}]}));
  const review=require(path.join(scripts,'package-review.cjs'));
  const item=read(path.join(f.run,'dispatch.json')).packages.returned[0],before={...item,list:'returned'};
  const collect=()=>{const result={state:{...before,list:'completed',resultEvidence:[f.proof]},updates:[],ruling:{eventId:'ev1',revision:item.submission.revision}};
    review.apply(f.run,f.binding,'WP1',before,result);return result;};
  const refused=pattern=>assert.throws(collect,error=>error.message.startsWith('Ruling delivery or revision mismatch：')&&pattern.test(error.message));
  // Before the answer is out there is no delivery to apply: wait and run it again.
  refused(/監看還沒確認這筆答覆已送達（receipt-answer-ev1\.json 不存在或尚未確認）。稍候再用同一份結果檔重跑 collect。/);
  const watcher=f.launch();
  await until(()=>f.daemon().resolved?.ev1,f.debug);
  // r5 R5-CD-2: the watcher's last write as it ends says it has stopped, in an older run too.
  await until(()=>/背景監看：運作中/.test(f.dashboard()),f.debug);
  fs.writeFileSync(path.join(f.run,'STOP'),'stop\n');
  await until(()=>watcher.exitCode!==null||watcher.signalCode,f.debug);
  assert.match(f.dashboard(),/背景監看：已停止/);
  // The states below are written while no watcher runs.
  const resolved=f.daemon(),receiptFile=path.join(f.run,'receipt-answer-ev1.json'),receipt=read(receiptFile);
  assert.ok(resolved.resolved.ev1.decision.reply.includes('監督提議、未經 Jay 決定：'+sentence),'the executor got the proposal marked as such');
  assert.equal(receipt.promptSha256,digest(resolved.resolved.ev1.decision.reply),'the receipt holds the reply that was sent');
  // Between the send and the event's resolved record the watcher is still applying the ruling: collect waits for it.
  save(path.join(f.run,'daemon-state.json'),{...resolved,pending:resolved.resolved.ev1.event,resolved:{}});
  refused(/答覆已送達，監看還在套用這筆裁決，處理紀錄還沒寫完。稍候再用同一份結果檔重跑 collect。.*watch\.restartCommand 重啟/);
  save(path.join(f.run,'daemon-state.json'),resolved);
  // A receipt for another reply is still refused, and the refusal says not to resend.
  save(receiptFile,{...receipt,promptSha256:digest('another reply')});
  refused(/送達紀錄裡的答覆和監督提交的裁決對不上。不要重送答覆或另交裁決/);
  save(receiptFile,receipt);
  const applied=collect();
  assert.deepEqual(applied.state.appliedRulings.map(row=>[row.eventId,row.accepted]),[['ev1',['A','B']]]);
  assert.equal(applied.state.submission,undefined);
});
