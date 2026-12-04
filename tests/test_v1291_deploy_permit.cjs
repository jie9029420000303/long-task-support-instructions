// v1.29.1 deploy permits, live-test notice, whole-file secret scan and runs opened before v1.29.0 (Jay 2026-12-04 1A, 2A,
// 3A, 4A). v1.29.0 counted a deploy as checked when a passing deploy-check came in the hour before it, so one check let
// the mainline deploy again and again for an hour, the way WebRPA deployed after every fix. Each test pins why it matters:
// - one passing check lets one deploy through, checks no deploy used up do not add up, and a deploy is counted under the
//   segment of the check it used up;
// - a run opened before v1.29.0 registers how it deploys before its next segment table; what was in progress then goes
//   on without a smoke graph and its check only lets the deploy through, while the other segments not passed need one;
// - a sample file is scanned whole, so a token past the first 5MB is still refused;
// - Jay hears of a live test 30 minutes before its slot.
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
// The writers refuse a Codex subagent (rework.cjs mainlineOnly), and this test process may itself run inside one.
delete process.env.CODEX_THREAD_ID;delete process.env.CODEX_SESSION_ID;
const ROOT=path.resolve(__dirname,'..');
const codex=path.join(ROOT,'codex/.agents/skills/long-task-supervisor/scripts'),claude=path.join(ROOT,'claude-code/.claude/skills/long-task-supervisor/scripts');
const save=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const iso=minutesAgo=>new Date(Date.now()-minutesAgo*60000).toISOString();
const tests=require(path.join(codex,'segment-tests.cjs'));
const segments=require(path.join(codex,'segments.cjs'));
const check=(segment,minutesAgo,lane='main')=>({at:iso(minutesAgo),segment,lane,commit:'abc1234',ok:true,problems:[]});
const smoke={scenarios:[{id:'flow',maxMinutes:5,criteria:[],endToEnd:true}]};

function root(t,prefix){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),prefix)));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function repoAt(dir){
  fs.mkdirSync(dir);execFileSync('git',['-C',dir,'init','-q']);
  return dir;
}

test('both platforms ship the same deploy permit code',()=>{
  for(const name of ['segment-tests.cjs','segments.cjs'])
    assert.equal(fs.readFileSync(path.join(codex,name),'utf8'),fs.readFileSync(path.join(claude,name),'utf8'),name);
  for(const watcher of [path.join(codex,'native-watch.cjs'),path.join(claude,'claude-watch.cjs')])
    assert.match(fs.readFileSync(watcher,'utf8'),/uncheckedDeploys\(run,state\.deploys\)\.filter/,'the watcher pairs its whole deploy history, so a deploy before a restart still uses up its check');
});

test('two checks in a row let one deploy through, and each deploy counts under the segment of the check it used up',t=>{
  const dir=root(t,'v1291-permit-'),run=path.join(dir,'run');
  save(path.join(run,'binding.json'),{platform:'codex',executorId:'exec',supervisorId:'sup',allowedRoots:[dir]});
  fs.writeFileSync(path.join(run,'deploy-checks.jsonl'),[check('S1',50),check('S1',45),check('S2',20),check('S2',19,'b'),{...check('S2',10),ok:false}].map(row=>JSON.stringify(row)).join('\n')+'\n');
  const deploys=[{at:iso(40),command:'./deploy.sh',finishedAt:iso(36)},{at:iso(30),command:'./deploy.sh'},{at:iso(15),command:'./deploy.sh',finishedAt:iso(13)},{at:iso(5),command:'./deploy.sh'}];
  assert.deepEqual(tests.uncheckedDeploys(run,deploys),[deploys[1],deploys[3]],
    'the second S1 check did not add a second permit, another lane\'s check is not this one\'s, and a failed check grants nothing');
  save(path.join(run,'daemon-state.json'),{deploys});
  assert.deepEqual(tests.deployStats(run),{S1:{count:1,minutes:4},unmatched:{count:2,minutes:0},S2:{count:1,minutes:2}});
});

test('a run opened before v1.29.0 registers its deploys before its next segment table, and what is in progress then goes on as it was',t=>{
  const dir=root(t,'v1291-legacy-'),run=path.join(dir,'run'),laneB=path.join(run,'lanes','b'),repo=repoAt(path.join(dir,'repo'));
  const criteria=['A1','B1','C1','D1'];
  save(path.join(run,'contract.json'),{goal:'g',criteria:criteria.map(id=>({id}))});
  save(path.join(run,'binding.json'),{platform:'codex',executorId:'exec-main',supervisorId:'sup',allowedRoots:[dir],dispatchAudit:{enabled:true,snapshot:'dispatch.json'}});
  save(path.join(laneB,'binding.json'),{executorId:'exec-b',lane:{id:'b',task:run,integratorId:'exec-main',environment:null}});
  save(path.join(run,'lanes.json'),{limit:3,confirmations:[],lanes:[{id:'b',run:laneB,executorId:'exec-b',environment:null}]});
  // S1 has a package in flight, S2 is lane b's, S3 had packages delivered and waits, S4 passed.
  save(path.join(run,'dispatch.json'),{packages:{inFlight:[{id:'P1',segment:'S1'}],completed:[{id:'P3',segment:'S3'},{id:'P4',segment:'S4'}]},
    acceptance:{items:[{id:'D1',status:'PASS'}]}});
  const table=[{id:'S1',criteria:['A1']},{id:'S2',criteria:['B1'],lane:'b'},{id:'S3',criteria:['C1']},{id:'S4',criteria:['D1']}];
  save(path.join(run,'segments.json'),{schemaVersion:1,segments:table.map(item=>({dependsOn:[],...item}))});
  assert.throws(()=>segments.write(run,{segments:table},criteria),/還沒登記部署方式/,'the next table waits for the registration');
  const registered=tests.writeDeploy(run,{commands:['./deploy.sh'],minutes:5,repo});
  assert.deepEqual([registered.inProgress,registered.smokeMissing],[['S1','S2'],['S3']],'the registration says which segments still need a smoke graph');
  assert.deepEqual(read(path.join(run,'deploy.json')).inProgress,['S1','S2']);
  const passed=tests.deployCheck(run,{segment:'S1',commit:'abc1234'});
  assert.deepEqual([passed.ok,passed.inProgress],[true,true],'a segment in progress has no smoke graph to check: its check only lets the deploy through');
  assert.deepEqual(tests.uncheckedDeploys(run,[{at:new Date(Date.now()+1000).toISOString(),command:'./deploy.sh'}]),[]);
  assert.throws(()=>tests.deployCheck(run,{segment:'S3',commit:'abc1234'}),/supervise\.cjs segments 補短測依賴圖/);
  assert.throws(()=>segments.write(run,{segments:table},criteria),/S3/);
  segments.write(run,{segments:table.map(item=>item.id==='S3'?{...item,smoke:{scenarios:[{...smoke.scenarios[0],criteria:['C1']}]}}:item)},criteria);
  save(path.join(run,'dispatch.json'),{packages:{completed:[{id:'P1',segment:'S1'}]},acceptance:{items:[{id:'D1',status:'PASS'}]}});
  assert.deepEqual(tests.writeDeploy(run,{commands:['./deploy.sh'],minutes:8,repo}).inProgress,['S1','S2'],'a later registration keeps what was in progress at the first');
});

test('legacy deploy settings recover only owned work proven open at the first registration on both platforms',t=>{
  for(const platform of [codex,claude]){
    const scripts=require(path.join(platform,'segment-tests.cjs'));
    const dir=root(t,'deploy-migration-'),run=path.join(dir,'run'),repo=repoAt(path.join(dir,'repo'));
    const all=['before','at','after','cross','ready','undated','passed','thenPassed','inFlight','newAttempt'];
    const segment=id=>({id,criteria:[id+'-criterion'],dependsOn:[]});
    const pkg=(id,extra)=>({id:'wp-'+id,segment:id,...extra});
    const settings={commands:['./deploy.sh'],minutes:5,repo,deferred:[]};
    const cutoff=iso(20),file=path.join(run,'deploy.json');
    save(path.join(run,'binding.json'),{executorId:'exec',supervisorId:'sup'});
    save(path.join(run,'segments.json'),{segments:all.map(segment)});
    save(path.join(run,'dispatch.json'),{
      packages:{
        returned:[pkg('before',{collectedAt:iso(30),acceptanceIds:['cross-criterion']})],
        completed:[pkg('at',{collectedAt:cutoff}),pkg('after',{collectedAt:iso(19)}),
          pkg('passed',{collectedAt:iso(30)}),pkg('thenPassed',{collectedAt:iso(30)}),pkg('undated',{at:iso(30)})],
        ready:[pkg('ready',{})],
        inFlight:[pkg('inFlight',{handle:'original'}),pkg('newAttempt',{handle:'retry'})],
      },
      acceptance:{items:all.map(id=>({id:id+'-criterion',status:id==='passed'?'PASS':'PENDING'}))},
    });
    const statuses=all.filter(id=>id!=='thenPassed').map(id=>id+'-criterion');
    fs.writeFileSync(path.join(run,'dispatch-history.jsonl'),[
      {at:cutoff,openCriteria:statuses,inFlight:[{id:'wp-inFlight',handle:'original'},{id:'wp-newAttempt',handle:'old-attempt'}]},
      {at:iso(19),openCriteria:all.map(id=>id+'-criterion'),inFlight:[{id:'wp-newAttempt',handle:'retry'}]},
    ].map(row=>JSON.stringify(row)).join('\n')+'\n');
    save(file,{deploy:settings,at:cutoff});
    const old=fs.readFileSync(file,'utf8');
    assert.throws(()=>scripts.writeDeploy(run,{...settings,minutes:6}),/短測依賴圖/);
    assert.equal(fs.readFileSync(file,'utf8'),old,'failure leaves the legacy file byte for byte');
    const restored=scripts.writeDeploy(run,settings);
    assert.deepEqual(restored.inProgress,['before','at','inFlight']);
    assert.deepEqual(restored.smokeMissing,['after','cross','ready','undated','thenPassed','newAttempt']);
    assert.equal(read(file).at,cutoff);
    assert.deepEqual(scripts.writeDeploy(run,settings),restored,'re-registering the same settings is idempotent');
    assert.throws(()=>scripts.deployCheck(run,{segment:'after',commit:'abc1234'}),/補短測依賴圖/);
    assert.equal(scripts.deployCheck(run,{segment:'before',commit:'abc1234'}).inProgress,true);
    save(file,{deploy:settings,at:cutoff,inProgress:[]});
    assert.deepEqual(scripts.writeDeploy(run,settings).inProgress,[],'an explicit empty list is already settled');
    save(file,{deploy:settings,at:'unknown'});
    assert.deepEqual(scripts.writeDeploy(run,settings).inProgress,[],'a missing cutoff cannot be replaced by current activity');
    assert.deepEqual(read(file).inProgress,[],'even an empty recovery is saved');
  }
});

test('a sample file is scanned whole for secrets, and Jay hears of a live test 30 minutes before its slot',t=>{
  const dir=root(t,'v1291-scan-'),samples=path.join(dir,'samples'),run=path.join(dir,'run');
  fs.mkdirSync(samples);
  fs.writeFileSync(path.join(samples,'recording.har'),'x'.repeat(6*1024*1024)+' AKIA'+'ABCDEFGHIJKLMNOP\n');
  assert.deepEqual(tests.secretHits(samples),[{file:'recording.har',kind:'AWS 金鑰'}],'a token past the first 5MB of a browser recording');
  save(path.join(run,'binding.json'),{platform:'codex',executorId:'exec',supervisorId:'sup',allowedRoots:[dir]});
  save(path.join(run,'live-tests.json'),{tests:[{segment:'S1',id:'soon',at:iso(-25),minutes:10,what:'a',quote:'q'},{segment:'S1',id:'later',at:iso(-35),minutes:10,what:'b',quote:'q'}]});
  assert.deepEqual(tests.liveTestsDue(run).map(item=>item.id),['soon']);
});
