// The measurement report reads repeated failures (#059) and test-batch conflicts once,
// and the monitoring center shows that reading. A round is one failure receipt: a test
// batch with failed questions, or a FAIL verdict. A smoke verdict repeats its frozen
// batch and is not counted again. A pass ends the consecutive count, an expert step
// does not, and the defect history says whether a failure repeats, recurs or differs.
// A conflict is settled by the first later batch in its chain that retested the
// question itself, and a conflicted question is neither missing nor failed.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path');
const stamp=n=>new Date(Date.UTC(2026,11,10)+n*1000).toISOString();
for(const [platform,dir] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const {report}=require(path.resolve(__dirname,'..',dir,'skills/long-task-supervisor/scripts','telemetry-report.cjs'));
  function harness(){
    const events=[],conflicts=[];
    const add=(n,kind,extra={})=>{const e={kind,at:stamp(n),id:String(events.length),task:'task',platform,version:'v',...extra};events.push(e);return e;};
    const read=()=>report({events,conflicts},{until:stamp(1000)});
    return {events,conflicts,add,read};
  }

  test(platform+': rounds, causes and streaks of repeated failures come from failure receipts only',()=>{
    const {add,read}=harness();
    const fail=(n,batch,question,criterion,defect)=>add(n,'result',{batch,candidate:'c'+batch,question,acceptanceIds:[criterion],outcome:'FAIL',real:true,defect});
    add(1,'question',{batch:'R',question:'a',acceptanceIds:['A']});add(1,'question',{batch:'R',question:'b',acceptanceIds:['B']});
    fail(2,'R','a','A','d1');fail(2,'R','b','B','d2');
    add(3,'verdict',{acceptanceIds:['A'],outcome:'FAIL',origin:'smoke',candidate:'cR'});
    add(4,'verdict',{lane:'dev',pkg:'P1',acceptanceIds:['A'],outcome:'FAIL',origin:'supervisor',eventId:'e1',candidate:'c2'});
    add(4,'collection',{lane:'dev',pkg:'P1',acceptanceIds:['A'],outcome:'fail'});
    add(5,'expert',{acceptanceIds:['A'],action:'decide'});
    add(6,'accepted',{lane:'dev',pkg:'P1',acceptanceIds:['A']});
    fail(7,'R2','a','A','d1');
    add(7,'result',{batch:'R2',candidate:'cR2',question:'b',acceptanceIds:['B'],outcome:'FAIL',reusedFrom:'R',defect:'d2'});
    fail(8,'R3','a','A','d1');fail(9,'R4','a','A','d3');
    const rework=read().tasks[0].rework;
    assert.equal(rework.rounds,5,'batch R, verdict e1 and batches R2 to R4; the smoke verdict and the failed collection repeat a counted receipt');
    const A=rework.criteria.find(c=>c.id==='A'),B=rework.criteria.find(c=>c.id==='B');
    assert.deepEqual(A.history.map(h=>h.kind==='failure'?h.cause:h.kind),['first','unlinked','expert','pass','recurrence','repeat','different']);
    assert.deepEqual([A.count,A.streak],[5,3]);
    assert.deepEqual(A.history[0].affects,['A','B'],'one batch round lists every criterion it failed');
    assert.deepEqual([B.count,B.streak],[1,1],'a carried-over failure is not a new round');
    assert(!JSON.stringify(rework).includes('d1'),'defects are compared, never shown');
  });

  test(platform+': a conflict is settled by the first later batch in its chain that retested the question, and is neither missing nor failed',()=>{
    const {add,read,conflicts}=harness();
    const q=(batch,question,previousBatchId)=>add(1,'question',{batch,candidate:'c',question,acceptanceIds:['A'],...(previousBatchId?{previousBatchId}:{})});
    for(const [batch,prev] of [['R'],['R2','R'],['R3','R2']])for(const question of ['a','b'])q(batch,question,prev);
    add(2,'result',{batch:'R',candidate:'c',question:'a',outcome:'PASS',real:true});
    add(3,'result',{batch:'R2',candidate:'c',question:'a',outcome:'PASS',reusedFrom:'R'});
    add(3,'result',{batch:'R2',candidate:'c',question:'b',outcome:'PASS',reusedFrom:'R'});
    add(4,'result',{batch:'R3',candidate:'c',question:'b',outcome:'FAIL',real:true,defect:'d'});
    const row=(batch,question,n)=>({kind:'result',batch,candidate:'c',question,outcome:n?'PASS':'FAIL',at:stamp(2),id:'x-'+batch+question,
      task:'task',platform,version:'v',digest:String(n)});
    conflicts.push(row('R','b',0),row('R','b',1),row('R3','a',0),row('R3','a',1),{kind:'dispatch',at:stamp(2),id:'y',task:'task',platform,digest:'z'});
    const view=read();
    assert.deepEqual(view.conflicts.map(c=>[c.kind,c.batch??null,c.question??null,c.resolvedBy]),[['result','R','b','R3'],['result','R','b','R3'],
      ['result','R3','a',null],['result','R3','a',null],['dispatch',null,null,null]],'R2 only carried b over; R3 retested it');
    const batch=id=>view.tasks[0].batches.find(b=>b.batch===id);
    assert.deepEqual([batch('R').missing,batch('R').failed,batch('R').conflicts],[[],[],[{question:'b',resolvedBy:'R3'}]]);
    assert.deepEqual([batch('R3').failed,batch('R3').conflicts],[['b'],[{question:'a',resolvedBy:null}]]);
  });
}
