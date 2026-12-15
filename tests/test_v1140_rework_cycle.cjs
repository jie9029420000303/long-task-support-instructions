// v1.14.0 (Jay 2026-11-23/24, handoff V7 items 1, 5, 6 and 7). Each test pins why the behaviour matters to the run:
// - a criterion waits for research at its 2nd, 4th and 6th failure and for Jay's ruling after the 6th study, which
//   reaches him through Veda's summary (Jay 2026-11-26; workspace E's I04 failed ten times in 21 hours unstudied);
// - only the execution mainline writes dispatch state, and every write names its writer (2026-11-21..22 eight
//   subagents took themselves for the mainline after compaction and four wrote dispatch state);
// - a model-switch notice says what actually happened and sleep is not counted as silence (2026-11-23 ten notices
//   said 額度限速 with no quota refusal; a switch judged silent after 1,389 seconds asleep);
// - delegated decisions are not pushed but are listed in full in the closing report, and a question about changing
//   acceptance names the criterion it is stuck on.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const ROOT=path.resolve(__dirname,'..');
const CODEX=path.join(ROOT,'codex/.agents/skills/long-task-supervisor/scripts');
const CLAUDE=path.join(ROOT,'claude-code/.claude/skills/long-task-supervisor/scripts');
delete process.env.CODEX_THREAD_ID;delete process.env.CODEX_SESSION_ID;delete process.env.CLAUDE_SESSION_ID;
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function withEnv(values,fn){
  const old=Object.fromEntries(Object.keys(values).map(key=>[key,process.env[key]]));
  for(const [key,value] of Object.entries(values))if(value===undefined)delete process.env[key];else process.env[key]=value;
  try{return fn();}finally{for(const [key,value] of Object.entries(old))if(value===undefined)delete process.env[key];else process.env[key]=value;}
}
function fixture(t,platform='codex'){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'v1140-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const p=name=>path.join(root,name);
  fs.writeFileSync(p('source'),'Isolated contract');fs.writeFileSync(p('executor-prompt.txt'),'Isolated executor');
  save(p('contract.json'),{goal:'fixture',authorization:'test only',sources:[{path:p('source'),sha256:sha(p('source'))}],
    criteria:[{id:'C1',requirement:'report totals match',source:'source:1',verify:'read report'},{id:'C2',requirement:'second',source:'source:1',verify:'read'}]});
  save(p('binding.json'),{platform,supervisorId:'supervisor-chat',executorId:'executor-chat',projectRoot:root,allowedRoots:[root],
    contractSha256:sha(p('contract.json')),promptSha256:sha(p('executor-prompt.txt')),dispatchAudit:{enabled:true,snapshot:'dispatch.json'}});
  save(p('daemon-state.json'),{phase:'watching',pending:null,inflight:null});
  const journal=row=>fs.appendFileSync(p('acceptance-history.jsonl'),JSON.stringify(row)+'\n');
  const fail=(packageId,criterionId='C1')=>journal({kind:'verdict',criterionId,outcome:'FAIL',source:'executor',packageId,reason:'totals off',at:new Date().toISOString()});
  return {root,p,fail,journal,binding:read(p('binding.json'))};
}
const clean=env=>Object.fromEntries(Object.entries(env).filter(([,v])=>v!==undefined));
const run=(scripts,script,args,env={})=>spawnSync(process.execPath,[path.join(scripts,script),...args],{encoding:'utf8',timeout:15000,
  env:clean({...process.env,CODEX_THREAD_ID:undefined,CODEX_SESSION_ID:undefined,...env})});

test('both adapters ship the same rework module',()=>{
  // The count, the hold and the question to Jay must be one rule on both platforms.
  assert.equal(sha(path.join(CODEX,'rework.cjs')),sha(path.join(CLAUDE,'rework.cjs')),'the shipped rework modules must be byte-identical');
});

for(const [platform,scripts] of [['codex',CODEX],['claude',CLAUDE]]){
  const rework=require(path.join(scripts,'rework.cjs'));
  // A small fix (a typo, a setting) needs no research, but the mainline still says why and what caused each failure;
  // without that record the hold could be lifted by hand and would mean nothing. The count itself never resets
  // (Jay 2026-11-26 decision 33), so the next failure is the 3rd and goes back to the same subagent.
  test(platform+': waive lifts a held criterion only with a reason and one direct cause per failure, and keeps the count',t=>{
    const f=fixture(t,platform);
    const input=value=>{save(f.p('waive.json'),value);return run(scripts,'rework.cjs',['waive',f.root,f.p('waive.json')]);};
    f.fail('P1');
    let r=input({criterionId:'C1',directCauses:['typo'],reason:'typo fix'});
    assert.equal(r.status,1);assert.match(r.stderr,/只有等研究的驗收條文.*C1 目前 1 次/,'one failure is not held, so there is nothing to waive');
    assert.deepEqual(rework.held(rework.rows(f.root),['C1']),[]);
    f.fail('P1-retry');
    assert.deepEqual(rework.held(rework.rows(f.root),['C1','C2']),['C1']);
    r=input({criterionId:'C1',directCauses:['typo','typo'],reason:' '});assert.equal(r.status,1);assert.match(r.stderr,/reason/);
    r=input({criterionId:'C1',directCauses:['typo'],reason:'typo fix'});assert.equal(r.status,1);assert.match(r.stderr,/directCauses/);
    r=input({criterionId:'C1',directCauses:['wrong column','same typo'],reason:'a setting value, rerun proves it'});
    assert.equal(r.status,0,r.stderr);
    const out=JSON.parse(r.stdout);
    assert.deepEqual([out.registered,out.mode,out.cycle,out.failures,out.waitsForJay],['C1','waived',1,2,false]);
    assert.match(out.next,/升兩檔/,'after the 2nd failure and its study the redo goes to a new subagent two efforts up');
    assert.deepEqual(rework.held(rework.rows(f.root),['C1']),[],'the hold is lifted');
    const status=rework.status(f.root).find(s=>s.criterionId==='C1');
    assert.deepEqual([status.failures,status.studies,status.totalFailures],[2,1,2],'the count is not reset by the study');
  });

  // Jay 2026-11-26 decisions 33 and 34: failures 1, 3 and 5 go back to the subagent that delivered; 2 and 4 wait for a
  // study; the 6th waits for a study and then for Jay. Only then is one rework_decision raised, once, and his ruling
  // (resume) starts the count again. Raising it earlier would ask Jay about a criterion the cycle can still fix.
  test(platform+': a criterion waits for Jay only after its 6th failure is studied, and his ruling starts a new count',t=>{
    const f=fixture(t,platform);
    const study=n=>f.journal({kind:'reset',criterionId:'C1',mode:'research',cycle:n,directCauses:['cause '+n],commonCause:'upstream '+n,solution:'fix '+n,at:new Date().toISOString()});
    const asSupervisor=fn=>withEnv({CODEX_THREAD_ID:'supervisor-chat',CODEX_SESSION_ID:'supervisor-chat',CLAUDE_SESSION_ID:'supervisor-chat'},fn);
    const row=()=>rework.status(f.root).find(s=>s.criterionId==='C1');
    // Jay 2026-11-30 D33: the 5th waits for the supervisor, who asks the experts from the whole case and decides.
    const qa=fs.mkdtempSync(path.join(os.tmpdir(),'v1140-qa-')),qaBefore=process.env.LONG_TASK_QA_ROOT;process.env.LONG_TASK_QA_ROOT=qa;
    t.after(()=>{fs.rmSync(qa,{recursive:true,force:true});if(qaBefore===undefined)delete process.env.LONG_TASK_QA_ROOT;else process.env.LONG_TASK_QA_ROOT=qaBefore;});
    const expected=[[1,false,/交回剛交件的子代理/],[2,true,/第 2、4 次只問一位/],[3,false,/交回第 3 次/],[4,true,/第 2、4 次只問一位/],[5,true,/等監督/],[6,true,/研究子代理/]];
    for(const [n,heldNow,next] of expected){
      f.fail('P'+n);
      assert.equal(row().failures,n);assert.equal(row().held,heldNow,'failure '+n);assert.match(row().next,next,'failure '+n);
      if(n===2||n===4){study(n/2);assert.equal(row().held,false,'a study lifts the hold at '+n);
        assert.match(row().next,n===2?/升兩檔/:/執行主線當下的模型/);}
      if(n===5){const record=path.join(qa,'2026-11-30_系統整合_C1.md');
        fs.writeFileSync(record,'# C1\n\n- 呼叫方：會計監督，監督，全案面\n\n## 回答全文\n\nGitHub 現成做法：沒找到，搜尋詞 fixture，差距在本案設定。\n結論：改用新的報表格式\n');
        asSupervisor(()=>rework.decide(f.root,f.binding,{criterionId:'C1',decision:'改用新的報表格式',confidence:'high',qaRecords:[record]}));
        assert.equal(row().held,false,'the decision lifts the hold');assert.match(row().next,/監督已決定/);}
      assert.deepEqual(rework.alerts(f.root,f.binding),[],'no question to Jay before the 6th study');
    }
    study(3);
    assert.equal(row().held,true);assert.equal(row().waitsForJay,true);assert.match(row().next,/等 Jay 裁決/);
    const [alert]=rework.alerts(f.root,f.binding);
    assert.equal(alert.failures,6);assert.equal(alert.studies.length,3);assert.equal(alert.requirement,'report totals match');
    assert.deepEqual(alert.causes,['cause 1','cause 2','cause 3']);
    const raise=()=>asSupervisor(()=>rework.raiseAlerts(f.root,f.binding,{title:'會計'}));
    assert.deepEqual(raise(),[alert.key]);
    assert.deepEqual(raise(),[],'the same round is raised once');
    const items=read(f.p('pending-decisions.json')).items.filter(i=>i.kind==='rework_decision');
    assert.equal(items.length,1);assert.equal(items[0].status,'open');
    for(const part of ['情境：','現況：','C1','累計不合格 6 次','upstream 1','fix 3','任務：會計'])assert.ok(items[0].ask.includes(part),part);
    // Jay rules; his words are kept and the criterion starts again at the 1st failure.
    save(f.p('resume.json'),{criterionId:'C1',ruling:'改用新的報表格式再做',pendingKey:alert.key});
    const resumed=run(scripts,'rework.cjs',['resume',f.root,f.p('resume.json')]);
    assert.equal(resumed.status,0,resumed.stderr);
    assert.deepEqual([row().failures,row().held,row().rulings,row().totalFailures],[0,false,1,6]);
    assert.equal(run(scripts,'rework.cjs',['resume',f.root,f.p('resume.json')]).status,1,'a ruling is only taken while the criterion waits for Jay');
    f.fail('P7');
    assert.match(row().next,/交回剛交件的子代理/,'the next failure is the 1st of a new count');
  });

  // The dispatch tool is the stop, not a prompt line: a subagent's shell carries its own thread ID beside the top
  // session ID, and every write records which conversation made it.
  test(platform+': only the mainline writes dispatch state, and each write records its writer',t=>{
    const f=fixture(t,platform);
    const snapshot={schemaVersion:1,executorId:'executor-chat',planningRevision:'plan-1',activity:'working',capacity:{verified:1,evidence:['fixture']},
      packages:{ready:[],inFlight:[{id:'P1',handle:'main',exclusiveResources:[],evidence:['wp'],acceptanceIds:['C1']}],returned:[],blocked:[],completed:[]},
      acceptance:{revision:'r1',items:[{id:'C1',status:'PENDING',evidence:['source:1']},{id:'C2',status:'PENDING',evidence:['source:1']}]}};
    save(f.p('input.json'),snapshot);
    const sub=run(scripts,'dispatch.cjs',['write',f.root,f.p('input.json')],{CODEX_THREAD_ID:'sub-1',CODEX_SESSION_ID:'top-1'});
    assert.equal(sub.status,1);assert.match(sub.stderr,/子代理不能改派工狀態/);
    assert.equal(fs.existsSync(f.p('dispatch.json')),false,'nothing was written');
    const main=run(scripts,'dispatch.cjs',['write',f.root,f.p('input.json')],{CODEX_THREAD_ID:'top-1',CODEX_SESSION_ID:'top-1'});
    assert.equal(main.status,0,main.stderr);
    const rows=fs.readFileSync(f.p('dispatch-history.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(rows.at(-1).writer,{thread:'top-1',session:'top-1'});
    // Reading stays open to everyone.
    assert.equal(run(scripts,'dispatch.cjs',['summary',f.root],{CODEX_THREAD_ID:'sub-1',CODEX_SESSION_ID:'top-1'}).status,0);
    // Registering research lifts a hold, so it is the mainline's too.
    f.fail('P1');f.fail('P1b');save(f.p('waive.json'),{criterionId:'C1',directCauses:['a','b'],reason:'setting'});
    // Waiving research takes the supervisor's approval (Jay 2026-11-27 decision 49): neither a subagent nor the mainline
    // can register it, only the bound supervisor.
    const bySub=run(scripts,'rework.cjs',['waive',f.root,f.p('waive.json')],{CODEX_THREAD_ID:'sub-1',CODEX_SESSION_ID:'top-1',CLAUDE_SESSION_ID:'sub-1'});
    assert.equal(bySub.status,1);assert.match(bySub.stderr,/「不需研究」要監督核可/);
    const byMain=run(scripts,'rework.cjs',['waive',f.root,f.p('waive.json')],{CODEX_THREAD_ID:'top-1',CODEX_SESSION_ID:'top-1',CLAUDE_SESSION_ID:'top-1'});
    assert.equal(byMain.status,1);assert.match(byMain.stderr,/「不需研究」要監督核可/);
    const bySupervisor=run(scripts,'rework.cjs',['waive',f.root,f.p('waive.json')],{CODEX_THREAD_ID:'supervisor-chat',CODEX_SESSION_ID:'supervisor-chat',CLAUDE_SESSION_ID:'supervisor-chat'});
    assert.equal(bySupervisor.status,0,bySupervisor.stderr);
  });

  // A question about changing acceptance has to say which criterion it is stuck on (Jay 2026-11-24, 代決原則), so the
  // supervisor can check whether the criterion already answers it.
  test(platform+': a question to change acceptance names a current criterion or the goal',t=>{
    const f=fixture(t,platform),pending=require(path.join(scripts,'pending-decisions.cjs'));
    const q=extra=>({key:'acc',kind:'acceptance',ask:'C1 要放寬嗎？',recommend:'A 照原條文',why:'改驗收要你同意',technical:false,...extra});
    const apply=value=>withEnv({CODEX_THREAD_ID:'supervisor-chat',CODEX_SESSION_ID:'supervisor-chat',CLAUDE_SESSION_ID:'supervisor-chat'},()=>pending.apply(f.root,value,{binding:f.binding}));
    assert.throws(()=>apply({raise:[q({})]}),/criteria/);
    assert.throws(()=>apply({raise:[q({criteria:['Z9']})]}),/criteria/);
    apply({raise:[q({criteria:['C1','C1']})]});
    assert.deepEqual(read(f.p('pending-decisions.json')).items[0].criteria,['C1']);
    apply({raise:[q({key:'goal',ask:'目標要改成只做報表嗎？',criteria:['goal']})]});
    assert.deepEqual(read(f.p('pending-decisions.json')).items[1].criteria,['goal']);
  });

  // Delegations are not pushed (Jay 2026-11-24「只要留在他的專案裡面的結案報告」): the page shows the latest 20 while the
  // run works and every one once it is accepted, so nothing Jay did not see is lost.
  test(platform+': the closing report lists every delegated decision',()=>{
    const dashboard=require(path.join(scripts,'dashboard.cjs'));
    const delegated=Array.from({length:25},(_,i)=>({key:'d'+i,ask:'決定 '+i,choice:'選 '+i,basis:'依據',revert:'改回',at:new Date(Date.UTC(2026,10,24,0,i)).toISOString()}));
    // The Claude page names the ledger pendingDecisions; both get the same list.
    const page=phase=>dashboard.render({binding:{executorId:'e',supervisorId:'s'},state:{phase},snapshot:null,paced:{packages:[]},alive:true,paused:false,ledger:{open:[],delegated},pendingDecisions:{open:[],delegated}});
    const working=page('watching'),closing=page('accepted');
    assert.match(working,/## 監督已代決（25 項）/);assert.match(working,/最近 20 項/);
    assert.ok(working.includes('決定 19')&&!working.includes('決定 20 '),'20 rows while working');
    assert.match(closing,/## 結案報告：監督代決的全部事項（25 項）/);
    for(let i=0;i<25;i++)assert.ok(closing.includes('| 決定 '+i+' |'),'row '+i);
  });
}

test('codex: the switch notice names the real cause, and awake time leaves out the sleep',()=>{
  const fallback=require(path.join(CODEX,'model-fallback.cjs')),clock=require(path.join(CODEX,'supervisor-clock.cjs'));
  const reason=hit=>fallback.switchReason(hit,'gpt-6.2-sol');
  assert.match(reason({connectionReset:true,status:429}),/OpenCodex 連線中斷.*不是額度被拒/);
  assert.match(reason({failure:true,error:'stream closed'}),/連續出錯（stream closed）/);
  assert.equal(reason({status:402,model:'openrouter/meta-muse-ember'}),'OpenRouter 餘額不足：');
  assert.equal(reason({status:429,model:'openrouter/meta-muse-ember'}),'開源順位短暫限速：');
  assert.equal(reason({status:429,model:'anthropic/claude-opus-5-5'}),'額度限速：');
  assert.equal(reason(null),'前面的順位 gpt-6.2-sol 已可再用：');
  assert.equal(fallback.restoreReason({basis:fallback.OPENROUTER_BASIS}),'原模型的短暫限速已結束。');
  assert.equal(fallback.restoreReason({basis:'weekly'}),'額度已恢復。');
  // 2026-11-23 12:18: 24 minutes on the wall, 1,389 seconds asleep, under a minute awake.
  const from=Date.UTC(2026,10,23,4,18),now=from+24*60000;
  const state={sleeps:[{from:new Date(from+20000).toISOString(),to:new Date(from+20000+1389000).toISOString()}]};
  const awake=clock.awakeSince(state,from,now);
  assert.equal(awake,24*60000-1389000);assert.ok(awake<15*60000);
  // The watcher builds its notice from these functions, not a copy of its own.
  const watch=fs.readFileSync(path.join(CODEX,'native-watch.cjs'),'utf8');
  assert.ok(watch.includes('fallback.switchReason(hit,target)')&&watch.includes('fallback.restoreReason(')&&!/function switchReason/.test(watch));
  assert.ok(watch.includes('rework.alerts('));
});


