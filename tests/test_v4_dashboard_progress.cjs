// The monitor's trial progress follows decision #049. A general criterion takes
// 0, 20, 40, 60, 70, 90 or 100, an evidence-only criterion 0, 20, 40 or 100,
// always the highest stage proven for the current version. An unknown stays
// unknown, and the trial never changes the formal state, which only an
// effective supervisor ruling sets.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const at='2026-12-17T01:00:00.000Z';
for(const [platform,folder] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',folder,'skills/long-task-supervisor/scripts');
  const {progress}=require(path.join(scripts,'dashboard-center.cjs'));
  const {criterionFingerprint}=require(path.join(scripts,'submission-review.cjs'));
  function fixture(t,criteria){
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'dashboard-progress-')));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const contract={criteria};
    fs.writeFileSync(path.join(root,'contract.json'),JSON.stringify(contract));
    fs.writeFileSync(path.join(root,'binding.json'),JSON.stringify({workflowRevision:4,platform,createdAt:at,contractSha256:sha(fs.readFileSync(path.join(root,'contract.json')))}));
    const segs=[{id:'S',lane:'L',title:'Seg',criteria:criteria.map(c=>c.id),dependsOn:[]}];
    const score=(delivery={},history=[],jobs=[])=>progress(root,contract,segs,delivery,history,jobs);
    const mapping=c=>sha(JSON.stringify(c));
    const ruling=(id,eventId='E1')=>({kind:'adjudicated',criterionId:id,status:'PASS',eventId,at,fingerprint:criterionFingerprint(contract,id)});
    return {root,contract,score,mapping,ruling};
  }
  const job=(id,cat,crit,extra={})=>({lane:'L',id,cat,crit,deps:[],kind:'待核實',...extra});
  const general={id:'A',requirement:'Ship A',verify:'Check A'};
  const evidence={id:'E',requirement:'Collect E',verify:'Read E',evidenceOnly:true};
  // A mapped candidate with independent test and review reports for version c1.
  function candidate(f,c,extra={},reports=true){
    const contract={[c.id]:f.mapping(c)};
    const report=(kind,agent)=>({kind,agent,commit:'c1',criteria:[c.id],contract,file:{sha256:'f'},evidence:['proof']});
    return {batches:{B1:{id:'B1',commit:'c1',at,contract,reports:reports?{t:report('test','tester'),r:report('review','reviewer')}:{},...extra}},
      current:{[JSON.stringify(['S',c.id])]:'B1'}};
  }
  const tested=(c,outcome='tested')=>({T1:{criterion:c.id,batch:'B1',at,takenAt:at,results:{k:{outcome,at,evidence:['run']}},acknowledged:{k:{usable:true}}}});

  test(platform+': general criterion walks every stage on current-version evidence only',t=>{
    const f=fixture(t,[general]),one=(...a)=>f.score(...a).scores.A[0];
    assert.equal(one(),null,'no package or candidate stays unknown');
    assert.equal(f.score().scores.A[2],'尚無工作包或候選對應本條，無法判定階段','an unknown stage says why it is not counted');
    assert.equal(one({},[],[job('P1','ready',['A']),job('P2','blocked',['A'])]),0);
    assert.equal(one({},[],[job('P1','inFlight',['A'],{startedAt:at})]),20);
    assert.equal(one({},[],[job('P1','completed',['A'],{commit:'c0',proof:true})]),20);
    const bare=candidate(f,general,{},false);
    assert.equal(one(bare),20,'a registered candidate alone is preparation');
    assert.equal(one(bare,[],[job('P1','completed',['A'],{commit:'c0',proof:true})]),20,'a package for an older commit proves nothing for c1');
    assert.equal(one(bare,[],[job('P1','completed',['A'],{commit:'c1',proof:true})]),40);
    assert.equal(one(candidate(f,general)),60);
    assert.equal(one(candidate(f,general,{readyAt:at})),70);
    assert.equal(one({...candidate(f,general),tests:{T1:{criterion:'A',batch:'B1',at,takenAt:at}}}),70,'a pending shared test still waits for integration');
    assert.equal(one({...candidate(f,general,{readyAt:at}),tests:tested(general)}),90);
    const done={...candidate(f,general,{readyAt:at}),tests:tested(general),received:{R:{criteria:['A'],at,eventId:'E1',batches:{A:'B1'}}}};
    const formal=f.score(done,[f.ruling('A')]);
    assert.equal(formal.scores.A[0],100);
    assert.equal(formal.states.A,'PASS');
  });

  test(platform+': evidence-only criterion never takes a review, integration or deployment stage',t=>{
    const f=fixture(t,[evidence]),one=(...a)=>f.score(...a).scores.E[0];
    assert.equal(one(),null);
    assert.equal(one({},[],[job('P1','blocked',['E'])]),0);
    assert.equal(one({},[],[job('P1','inFlight',['E'],{startedAt:at})]),20);
    // Reviewed reports, a ready segment and a passed shared test still leave it at 20.
    const reviewed={...candidate(f,evidence,{readyAt:at}),tests:tested(evidence)};
    assert.equal(one(reviewed),20);
    const receipt={received:{R:{criteria:['E'],at,evidenceOnly:true,source:'s1',revision:3,eventId:'E1'}}};
    assert.equal(one(receipt),40);
    const formal=f.score(receipt,[f.ruling('E')]);
    assert.equal(formal.scores.E[0],100);
    assert.equal(formal.scores.E[5],true,'the browser labels this stage as formal adoption');
    for(const n of [60,70,90])assert.notEqual(one(reviewed),n);
  });

  test(platform+': a candidate mapped to another criterion version stays unknown',t=>{
    const f=fixture(t,[general]);
    const stale=candidate(f,{...general,verify:'Older wording'});
    const p=f.score(stale,[],[job('P1','completed',['A'],{commit:'c1',proof:true})]);
    assert.equal(p.scores.A[0],null);
    assert.equal(p.scores.A[2],'當版候選對應的條文版本與現行契約不符');
  });

  test(platform+': formal state comes only from an effective ruling',t=>{
    const f=fixture(t,[general]);
    const high={...candidate(f,general,{readyAt:at}),tests:tested(general)};
    const trial=f.score(high);
    assert.equal(trial.scores.A[0],90);
    assert.equal(trial.states.A,'待驗','a trial at 90 is not a pass');
    // The ruling belongs to another candidate: the trial keeps its own stage, the formal pass stands.
    const elsewhere={...high,received:{R:{criteria:['A'],at,eventId:'E9',batches:{A:'B0'}}}};
    const mixed=f.score(elsewhere,[f.ruling('A','E1')]);
    assert.equal(mixed.states.A,'PASS');
    assert.notEqual(mixed.scores.A[0],100);
    // A failed shared test changes the trial evidence, never the formal state.
    const failed=f.score({...candidate(f,general,{readyAt:at}),tests:tested(general,'failed')},[],[job('P1','completed',['A'],{commit:'c1',proof:true})]);
    assert.equal(failed.scores.A[0],40);
    assert.equal(failed.states.A,'待驗');
    // A ruling recorded for a different wording of the criterion is not effective.
    const stale={...f.ruling('A'),fingerprint:'0'.repeat(64)};
    assert.equal(f.score({},[stale]).states.A,'待驗');
  });
}
