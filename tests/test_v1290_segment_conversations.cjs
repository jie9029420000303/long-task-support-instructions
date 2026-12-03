// v1.29.0 one segment per conversation (Jay 2026-12-03 1A, 2A, 3A, and「在整個監督任務完成前不要封存」).
// The first version of lanes gave a lane several segments, and WebRPA's lane b with three of them compacted 16 times in 15
// hours, as often as the single mainline before. Each test pins why the behaviour matters:
// - a segment's conversation ends when the segment has passed, so its seat frees for the next segment, which starts clean;
// - the ended conversation is only stopped, never archived, so the supervisor can still read it;
// - the supervisor is told which segments can open now (their dependencies passed and a seat is free);
// - a lane opened for several segments before v1.29.0 is not stopped by this rule;
// - a criterion of a passed segment that fails again reopens that conversation for the ruling.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const ROOT=path.resolve(__dirname,'..');
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const criteria=['A1','B1','C1','D1'];

for(const [platform,dir] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.join(ROOT,dir,'skills/long-task-supervisor/scripts');
  const lanes=require(path.join(scripts,'lanes.cjs'));
  const fixture=t=>{
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v1290-segments-'))),run=path.join(root,'run');
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    fs.mkdirSync(run);
    save(path.join(run,'contract.json'),{goal:'g',criteria:criteria.map(id=>({id}))});
    save(path.join(run,'binding.json'),{platform,executorId:'exec-main',supervisorId:'sup',allowedRoots:[root]});
    save(path.join(run,'daemon-state.json'),{phase:'watching'});
    save(path.join(run,'deploy.json'),{deploy:null,at:new Date().toISOString()});
    save(path.join(run,'segments.json'),{schemaVersion:1,segments:[{id:'S1',criteria:['A1'],dependsOn:[],lane:'main'},{id:'S2',criteria:['B1'],dependsOn:['S1']},
      {id:'S3',criteria:['C1'],dependsOn:['S1']},{id:'S4',criteria:['D1'],dependsOn:['S2']}]});
    lanes.confirm(run,{limit:2,quote:'同時兩個',at:'2026-12-03T10:00:00+08:00'});
    return run;
  };
  const passed=(run,ids)=>save(path.join(run,'dispatch.json'),{acceptance:{revision:'r',items:criteria.map(id=>({id,status:ids.includes(id)?'PASS':'PENDING',evidence:['x']}))}});
  const executor=id=>({executorId:'exec-'+id,binding:()=>({}),state:{phase:'watching'}});

  test(platform+': a passed segment frees its seat and keeps its conversation; the next segment opens in a new one',t=>{
    const run=fixture(t);
    assert.deepEqual(lanes.readySegments(run),{segments:[],free:1},'S2 and S3 wait for S1');
    passed(run,['A1']);
    assert.deepEqual(lanes.readySegments(run),{segments:['S2','S3'],free:1});
    const s2=lanes.add(run,{id:'S2'},criteria,executor('s2'));
    assert.deepEqual(lanes.readySegments(run),{segments:['S3'],free:0},'one seat besides the integrating lane');
    assert.throws(()=>lanes.add(run,{id:'S3'},criteria,executor('s3')),/在做/);
    assert.equal(lanes.finish(s2.run),false,'not passed yet');
    passed(run,['A1','B1']);
    assert.equal(lanes.finish(s2.run),true);
    assert.match(fs.readFileSync(path.join(s2.run,'STOP'),'utf8'),/segment passed: S2/);
    assert.ok(fs.existsSync(path.join(s2.run,'binding.json')),'the conversation and its records stay');
    assert.deepEqual(lanes.readySegments(run),{segments:['S3','S4'],free:1});
    assert.ok(lanes.add(run,{id:'S4'},criteria,executor('s4')),'the freed seat takes the next segment');
  });

  test(platform+': a lane opened for several segments before v1.29.0 is not stopped, and a failed passed segment reopens',t=>{
    const run=fixture(t);
    passed(run,['A1']);
    const s3=lanes.add(run,{id:'S3'},criteria,executor('s3'));
    passed(run,['A1','C1']);
    lanes.finish(s3.run);
    lanes.reopen(s3.run);
    assert.ok(!fs.existsSync(path.join(s3.run,'STOP')),'a ruling that fails it again lets its watcher run');
    fs.writeFileSync(path.join(s3.run,'STOP'),'task stopped by Jay\n');
    lanes.reopen(s3.run);
    assert.ok(fs.existsSync(path.join(s3.run,'STOP')),'a stop of the whole task is not undone');
    const legacy=path.join(run,'lanes','b');fs.mkdirSync(legacy,{recursive:true});
    save(path.join(legacy,'binding.json'),{executorId:'exec-b',lane:{id:'b',task:run,integratorId:'exec-main',environment:null}});
    assert.equal(lanes.finish(legacy),false);
  });

  test(platform+': the dispatch audit of main tells the supervisor which segments can open',t=>{
    const run=fixture(t);
    passed(run,['A1']);
    const audit=require(path.join(scripts,'dispatch-audit.cjs'));
    const snapshot={activity:'working',capacity:{verified:4},packages:{ready:[],inFlight:[],blocked:[],returned:[],completed:[]}};
    const found=audit.derive(snapshot,{contractSha256:null},run).find(item=>item.kind==='segment_ready');
    assert.deepEqual(found.affected,['S2','S3']);
    assert.equal(found.detail.freeConversations,1);
    assert.equal(audit.derive(snapshot,{lane:{id:'S2',task:run}},run).some(item=>item.kind==='segment_ready'),false,'only main is told');
  });
}
