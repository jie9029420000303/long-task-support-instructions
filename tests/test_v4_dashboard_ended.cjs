'use strict';
// A6 監控中心 M2、N6、N8、N9. A task that has ended must read as ended wherever Jay looks, because a closed or stopped
// task never updates again: whatever it says last stays on screen.
// - The monitoring center reads how a task ended the way the task's own page does (dashboard.cjs ended, from the
//   watcher's daemon-state.json), and an older task's criteria the way its page counts them (acceptance-audit counted).
//   A6 read only the V4 adoption ledger, which older tasks never write, so an older task closed by its final ruling
//   stayed yellow 待核實 with its leftover packages as next work, and every stopped task read 監看狀態待核實.
// - A V4 task still counts only the rulings applied in its ledger, closed or not.
// - A page that stopped updating keeps the clock time and drops 「N 分鐘前」, which would stay frozen at its last write,
//   and an instruction it still lists says its deadline is no longer followed.
// - The same status word has the same colour on a problem card and on a project card.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const iso=min=>new Date(Date.now()-min*60000).toISOString();
const KEYS=['LONG_TASK_TELEMETRY_DIR','LONG_TASK_HOME','LONG_TASK_TEMP_ROOT','NODE_TEST_CONTEXT','HOME'];
function withEnv(values,body){
  const saved=Object.fromEntries(KEYS.map(k=>[k,process.env[k]]));
  try{
    for(const k of KEYS){if(values[k]==null)delete process.env[k];else process.env[k]=values[k];}
    return body();
  }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
}
for(const [platform,folder] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',folder,'skills/long-task-supervisor/scripts');
  const center=require(path.join(scripts,'dashboard-center.cjs')),page=require(path.join(scripts,'dashboard.cjs'));
  const {criterionFingerprint}=require(path.join(scripts,'submission-review.cjs'));
  function sandbox(t){
    const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'dashboard-ended-')));
    t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
    for(const d of ['home','user'])fs.mkdirSync(path.join(base,d));
    const env={LONG_TASK_TELEMETRY_DIR:path.join(base,'named'),LONG_TASK_HOME:path.join(base,'home'),HOME:path.join(base,'user')};
    // binding is what tells an older task from a V4 one: no workflowVersion, or workflowVersion 11 without revision 4.
    function task(name,{binding={},criteria=['A'],dispatch=null,state=null,history=null}){
      const root=path.join(base,name),w=(n,v)=>fs.writeFileSync(path.join(root,n),typeof v==='string'?v:JSON.stringify(v));
      fs.mkdirSync(root);
      const contract={criteria:criteria.map(id=>({id,requirement:id,verify:id}))};
      w('contract.json',contract);
      w('binding.json',{platform,createdAt:iso(120),projectRoot:'/'+name,allowedRoots:[base],executorId:'exec',supervisorId:'sup',
        contractSha256:sha(fs.readFileSync(path.join(root,'contract.json'))),...binding});
      if(dispatch)w('dispatch.json',{updatedAt:iso(30),...dispatch});
      if(state)w('daemon-state.json',state);
      if(history)w('acceptance-history.jsonl',history.map(r=>JSON.stringify({...r,fingerprint:criterionFingerprint(contract,r.criterionId)})).join('\n')+'\n');
      return root;
    }
    const view=root=>withEnv(env,()=>Object.values(center.center([root]).snapshot().updated)[0]);
    return {task,view};
  }
  // The final ruling a watcher applies before it writes phase accepted (guard.cjs lets an accept through only with every criterion ruled).
  const accepted=results=>({phase:'accepted',acceptedAt:iso(5),lastRealEventAt:Date.now()-6*60000,resolved:{'executor-turn-1':{
    event:{id:'executor-turn-1',kind:'submission'},decision:{eventId:'executor-turn-1',disposition:'accept',results},resolvedAt:iso(5)}}});

  test(platform+': an older task closed by its final ruling reads as closed, with no next work and nothing to verify',t=>{
    const s=sandbox(t);
    const root=s.task('old-closed',{criteria:['A1','A2'],state:accepted([{id:'A1',status:'PASS'},{id:'A2',status:'PASS'}]),
      dispatch:{packages:{ready:[{id:'WP-R',acceptanceIds:['A1']}],blocked:[{id:'WP-B',acceptanceIds:['A2'],dependencies:['WP-R']}],inFlight:[],returned:[],completed:[]}}});
    const p=s.view(root);
    assert.deepEqual(p.desc.slice(0,2),['已結案','任務已結案，背景監看隨之結束']);
    assert.equal(p.ended,'accepted','the page script leaves the leftover packages out of 接下來 by this field');
    assert.deepEqual({...p.states},{A1:'PASS',A2:'PASS'},'each criterion as the applied final ruling decided');
    assert.deepEqual([0,2,3].map(i=>p.scores.A1[i]),[100,'全案結案裁決 executor-turn-1 通過本條','任務已結案，不需再處理']);
    assert.equal(p.historyKnown,true);
    assert.deepEqual([p.lanes[0].state,p.lanes[0].watch,p.lanes[0].parent],['已結案','已結案，監看已結束',''],'nothing about the ended watch is left to verify');
    assert.ok(!p.issues.some(i=>i.title==='工作包等待接續'),'a closed task waits on nothing');
  });

  test(platform+': a closed task lists none of its leftover packages under 接下來的工作, while an open one lists them',t=>{
    // dashboard.js picks 接下來的工作 with its future(): the shipped line, applied to what the monitoring center sends.
    const line=fs.readFileSync(path.join(scripts,'dashboard.js'),'utf8').split('\n').find(l=>l.startsWith('const future='));
    assert.ok(line,'dashboard.js defines future() on one line');
    const upcoming=p=>p.jobs.map(x=>({...x,k:'task'})).filter(new Function('data',line+'\nreturn future;')({task:p})).map(x=>x.id).sort();
    const s=sandbox(t),dispatch={packages:{ready:[{id:'WP-R',acceptanceIds:['A1']}],blocked:[{id:'WP-B',acceptanceIds:['A2'],dependencies:['WP-R']}],
      inFlight:[],returned:[],completed:[]}};
    const open=s.view(s.task('old-open',{criteria:['A1','A2'],state:{phase:'watching'},dispatch}));
    const closed=s.view(s.task('old-closed',{criteria:['A1','A2'],state:accepted([{id:'A1',status:'PASS'},{id:'A2',status:'PASS'}]),dispatch}));
    assert.deepEqual(upcoming(open),['WP-B','WP-R'],'an open task shows its ready and blocked packages as coming up');
    assert.deepEqual(closed.jobs.map(x=>x.id).sort(),['WP-B','WP-R'],'a closed task still counts its leftover packages');
    assert.deepEqual(upcoming(closed),[],'a closed task has no next work');
  });

  test(platform+': an older task stopped with STOP reads as stopped, and as complete when every criterion passed',t=>{
    const s=sandbox(t),stopped={phase:'stopped',stoppedAt:iso(3)};
    const open=s.task('old-stop',{binding:{workflowVersion:11},criteria:['A','B'],state:stopped,
      dispatch:{packages:{inFlight:[{id:'P1',acceptanceIds:['B'],startedAt:iso(60)}]},acceptance:{revision:'r1',items:[{id:'A',status:'PASS'},{id:'B',status:'PENDING'}]}}});
    let p=s.view(open);
    assert.deepEqual(p.desc.slice(0,2),['監看已停止','背景監看已停止']);
    assert.deepEqual({...p.states},{A:'PASS',B:'待驗'},'an older task counts what its own page counts');
    assert.equal(p.scores.A[2],'派工快照記為通過');
    assert.deepEqual([p.lanes[0].watch,p.lanes[0].parent],['監看已停止','']);
    const done=s.task('old-stop-done',{binding:{workflowVersion:11},criteria:['A','B'],state:stopped,
      dispatch:{packages:{completed:[]},acceptance:{revision:'r1',items:[{id:'A',status:'PASS'},{id:'B',status:'PASS'}]}}});
    p=s.view(done);
    assert.deepEqual(p.desc.slice(0,2),['已完成','背景監看已停止'],'the formal record decides complete (dashboard-center 291-292)');
    assert.equal(p.lanes[0].watch,'監看已停止');
  });

  test(platform+': a V4 task still counts only the rulings applied in its ledger, also once closed',t=>{
    const s=sandbox(t);
    const root=s.task('v4-closed',{binding:{workflowVersion:11,workflowRevision:4},criteria:['A','B'],state:accepted([{id:'A',status:'PASS'},{id:'B',status:'PASS'}]),
      dispatch:{packages:{completed:[]},acceptance:{revision:'r1',items:[{id:'A',status:'PASS'},{id:'B',status:'PASS'}]}},
      history:[{kind:'adjudicated',criterionId:'A',status:'PASS',eventId:'E1',at:iso(10)}]});
    const p=s.view(root);
    assert.deepEqual({...p.states},{A:'PASS',B:'待驗'},'neither the local PASS rows nor the final table count in a V4 task');
    assert.equal(p.scores.A[2],'有效監督裁決 E1');
    assert.equal(p.desc[0],'已結案');
  });

  test(platform+': a package wait shows the lane status word in the colour the project card gives it',t=>{
    const s=sandbox(t);
    const root=s.task('waiting',{binding:{workflowVersion:11,workflowRevision:4},criteria:['A','B'],
      dispatch:{packages:{inFlight:[{id:'P1',acceptanceIds:['A'],startedAt:iso(60)}],blocked:[{id:'P2',acceptanceIds:['B'],dependencies:['P1']}]}}});
    const p=s.view(root),wait=p.issues.find(i=>i.title==='工作包等待接續');
    assert.deepEqual([wait.badge,wait.tone],['有在途登記','status'],'dashboard.js colours a status badge with statusPill, as on the project card');
    assert.equal(p.desc[0],'有在途登記');
    assert.deepEqual([p.lanes[0].watch,p.lanes[0].parent],['監看狀態待核實','父程序狀態待核實'],'a running task without watch records still asks for them');
  });

  test(platform+': a page that stopped updating keeps clock times only and says a listed deadline is no longer followed',()=>{
    const now=Date.parse('2026-12-18T09:00:00Z'),instruction={what:'A and B are adopted from the cited proof.',sentAt:now-60*60000,deadlineMs:30*60000};
    const base={binding:{executorId:'exec',supervisorId:'sup'},snapshot:null,paced:{packages:[]},paused:false,now};
    const running=page.render({...base,alive:true,state:{phase:'watching',lastRealEventAt:now-180*60000,instruction}});
    assert.match(running,/- 執行對話最後一次交回進度：12\/18 14:00（180 分鐘前）\n/);
    assert.match(running,/（期限 12\/18 16:30）/);
    assert.doesNotMatch(running,/期限不再追蹤/);
    const stopped=page.render({...base,alive:false,state:{phase:'stopped',stoppedAt:new Date(now-60000).toISOString(),lastRealEventAt:now-180*60000,instruction}});
    assert.match(stopped,/- 執行對話最後一次交回進度：12\/18 14:00\n/);
    assert.doesNotMatch(stopped,/分鐘前/);
    assert.match(stopped,/- 等執行端回應的指示：A and B are adopted from the cited proof\.（期限 12\/18 16:30，監看已停止，期限不再追蹤）/);
    const closed=page.render({...base,alive:false,state:{phase:'accepted',acceptedAt:new Date(now-60000).toISOString(),lastRealEventAt:now-180*60000,instruction}});
    assert.match(closed,/- 執行對話最後一次交回進度：12\/18 14:00\n/);
    assert.doesNotMatch(closed,/分鐘前/);
    // An accepted task waits on nothing: both platforms close the page with the closing line and drop the instruction
    // (R5-CD-2 on Codex, A7-UI-2 on Claude Code). Only a STOP page keeps it, marked as no longer followed.
    assert.match(closed,/- 結案：12\/18 16:59 驗收通過，任務已結案/);
    assert.doesNotMatch(closed,/等執行端回應的指示/,'an accepted task waits on no instruction');
    assert.deepEqual(['accepted','stopped','watching',undefined].map(phase=>page.ended(phase&&{phase})),['accepted','stopped',null,null]);
  });
}
