'use strict';
// A6 監控中心 M1、N4、N5. Each lane's ruling on a shared review (R5L-1) is a card in the monitoring center until that lane
// confirms it. The card has to say what happened and who acts next, in the words of the card states, because the reader
// acts on it: A6 showed the raw operation names receive and take, gave every card the same generic next step, and kept a
// row its lane never confirmed in the same yellow after the lane's own clock had woken the supervisor once or twice.
// The rulings, receipts and the lane's clock all run through the official entry points: the lane fixture of
// test_v4_lane_dispositions.cjs (its helpers, everything before its tests, are loaded as they are, so both files drive
// the same code) and the monitoring center's own snapshot.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'test_v4_lane_dispositions.cjs'),'utf8');
const prefix=source.slice(0,source.indexOf("for(const platform of ['codex','claude-code']){"));
const {fixture,sharedFact,perLane,tick,waited,earlierRow,save,read,SUP}=new Function('require','__dirname','module','exports',
  prefix+'\nreturn {fixture,sharedFact,perLane,tick,waited,earlierRow,save,read,SUP};')(require,__dirname,module,exports);

// main assigned, WEB acknowledge and OPS reverify on criterion A, applied by the watcher; the center reads a sandboxed home.
async function ruled(t,platform){
  const f=fixture(t,platform),event=sharedFact(f);
  f.ok(f.decide('main',perLane).result);await f.apply(event,{settle:p=>p.filter(x=>x.includes('分線處置')).length>=3});
  const keys=['LONG_TASK_REGISTER','LONG_TASK_HOME','LONG_TASK_TELEMETRY_DIR'],saved=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  Object.assign(process.env,{LONG_TASK_REGISTER:'0',LONG_TASK_HOME:path.join(f.home,'lt-home'),LONG_TASK_TELEMETRY_DIR:path.join(f.home,'metrics')});
  t.after(()=>{for(const [k,v] of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;});
  const cards=()=>Object.fromEntries(Object.values(f.mod('dashboard-center').center([f.task]).snapshot().updated).flatMap(p=>p.issues)
    .filter(i=>i.title==='分線處置 條文 A').map(i=>[i.code,i]));
  return {f,cards,ops:f.rows().find(r=>r.lane==='OPS')};
}

for(const platform of ['codex','claude-code']){
  test(platform+': a lane ruling card names each recorded step in the card words and says who acts next in its state',async t=>{
    const {f,cards,ops}=await ruled(t,platform);
    let c=cards();
    // N5: who acts next follows the row's state and action (lane-coordination next, in fixed words without commands).
    assert.equal(c.WEB.next,'WEB 線的執行者在自己的對話登記確認收到，登記後這筆就結案。');
    assert.equal(c.main.next,'main 線的執行者在自己的對話登記確認收到。');
    assert.equal(c.OPS.next,'OPS 線的執行者在自己的對話登記確認收到。');
    // N4: each step the lane records reads in the words of the card states, never the raw operation name.
    f.ok(f.receipt('OPS',{key:ops.key,operation:'receive'}));
    c=cards();
    assert.deepEqual([c.OPS.badge,c.OPS.tone],['已收到未開工','wait']);
    assert.deepEqual(c.OPS.log.map(e=>e[1]),['監督分派','接手線確認收到']);
    assert.equal(c.OPS.next,'OPS 線的執行者開工時在自己的對話登記開工。');
    f.ok(f.receipt('OPS',{key:ops.key,operation:'take'}));
    c=cards();
    assert.deepEqual(c.OPS.log.map(e=>e[1]),['監督分派','接手線確認收到','接手線登記開工']);
    assert.equal(c.OPS.next,'OPS 線的執行者做完時在自己的對話登記完成，附本案範圍內的原件與補驗的版本、結果。');
    assert.doesNotMatch(JSON.stringify(Object.values(c).map(i=>[i.badge,i.log,i.next])),/receive|take|complete/,'no raw operation names on screen');
    // N5: a row made stale by a change of the responsible lane waits for the supervisor, who registers it again.
    const segments=path.join(f.task,'segments.json'),s=read(segments);
    s.segments.find(x=>x.id==='WEB').criteria=[];s.segments.find(x=>x.id==='OPS').criteria=['A','B'];save(segments,s);
    c=cards();
    assert.deepEqual([c.OPS.badge,c.OPS.tone],['失效待監督重評','danger']);
    assert.equal(c.OPS.next,'由監督依新條文重新登記處置，接手線不必登記。');
  });

  test(platform+': a lane that misses its deadline turns its card red with who handles it, until the lane confirms',async t=>{
    // M1: the lane's own clock wakes the supervisor at the deadline and writes overdue on the row (lane-coordination woke).
    const {f,cards,ops}=await ruled(t,platform);
    waited(f,'OPS',31);
    assert.equal((await tick(platform,f,'OPS'))?.misses,1);
    let c=cards();
    assert.deepEqual([c.OPS.badge,c.OPS.tone],['第一次逾時 · 監督改道','danger'],'the first wake asks the supervisor to reroute');
    assert.equal(c.OPS.next,'監督改道，例如交子代理、拆小或換做法。OPS 線的執行者在自己的對話登記確認收到。');
    assert.deepEqual(c.OPS.log.map(e=>e[1]),['監督分派','第一次逾時，叫醒監督改道']);
    assert.deepEqual([c.main.badge,c.main.tone],['待接手線確認收到','wait'],'a row still within its deadline stays as it was');
    earlierRow(f,ops.key,31);
    assert.equal((await tick(platform,f,'OPS'))?.misses,2);
    c=cards();
    assert.deepEqual([c.OPS.badge,c.OPS.tone],['第二次逾時 · 監督自己接手','danger'],'the second wake has the supervisor take it over');
    // The supervisor itself tells nobody; the stall notice tells Jay of a row left so once the whole task stops (group 22).
    // The card used to say nobody is told, the opposite of what Jay then receives for the same row.
    assert.equal(c.OPS.next,'監督自己接手處理。第二次叫醒後再過 10 分鐘仍沒確認收到，而且整個任務停住時，背景監看會通知使用者。OPS 線的執行者在自己的對話登記確認收到。');
    // Once OPS receives, the card reads by its state again; the kept overdue stays in the history only.
    f.ok(f.receipt('OPS',{key:ops.key,operation:'receive'}));
    assert.equal(f.rows().find(r=>r.key===ops.key).overdue?.misses,2,'the lane clock keeps the field after the receipt');
    c=cards();
    assert.deepEqual([c.OPS.badge,c.OPS.tone],['已收到未開工','wait']);
    assert.deepEqual(c.OPS.log.map(e=>e[1]),['監督分派','第二次逾時，叫醒監督自己接手','接手線確認收到']);
  });

  test(platform+': a card for a row another lane takes names the lane it was given to in the words of its notice',async t=>{
    // A7-L3. The reassigned row's notice and its label say 「給 OPS 線的交辦，由 main 線接手」 (lane-coordination, R7L-2). A7's
    // card said 「代 OPS 線」, so the supervisor read one fact in two wordings across the card, the close check and the wake.
    const {f,ops}=await ruled(t,platform),lc=f.mod('lane-coordination');
    const moved=f.receipt('main',{operation:'dispose',eventId:ops.eventId,reason:'OPS 一直沒回',laneDispositions:[{lane:'OPS',action:'assign',assignee:'main',instruction:'整合線補驗 A'}]},SUP);
    f.ok(f.receipt('main',{...JSON.parse(moved.stderr.match(/內容 (\{.*\})/)[1]),reason:'OPS 兩次逾時沒有回應',instruction:'整合線補驗 A'},SUP));
    const list=Object.values(f.mod('dashboard-center').center([f.task]).snapshot().updated).flatMap(p=>p.issues).filter(i=>i.title==='分線處置 條文 A');
    const rows=f.rows().filter(r=>r.disposition&&r.state!=='closed'&&!r.replacedAt),taken=rows.find(r=>r.owner!==r.lane);
    assert.deepEqual([taken.lane,taken.owner],['OPS','main']);
    assert.deepEqual(list.map(i=>i.short).sort(),rows.map(r=>lc.ACTIONS[r.action]+(r===taken?' · 給 OPS 線的交辦，由 main 線接手':'')+' · 事件 '+r.eventId).sort(),
      'the taken row reads as its notice does, and a row its own lane handles reads as before');
    assert.ok(lc.notice(taken,f.task).includes('給 OPS 線的交辦，由 main 線接手'),'the same words as the notice main received');
  });
}
