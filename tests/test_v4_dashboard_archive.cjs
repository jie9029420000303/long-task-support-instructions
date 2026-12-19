// The monitor registers and reads each task where telemetry.cjs archive({},run)
// keeps that task's measurements: a named LONG_TASK_TELEMETRY_DIR, a rehearsal's
// temporary archive, the test archive, or the permanent default for a real task.
// No test may reach the real default area, and reading never creates anything.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const at='2026-12-17T01:00:00.000Z';
const KEYS=['LONG_TASK_TELEMETRY_DIR','LONG_TASK_HOME','LONG_TASK_TEMP_ROOT','NODE_TEST_CONTEXT','HOME'];
function withEnv(values,body){
  const saved=Object.fromEntries(KEYS.map(k=>[k,process.env[k]]));
  try{
    for(const k of KEYS){if(values[k]==null)delete process.env[k];else process.env[k]=values[k];}
    return body();
  }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
}
const files=dir=>fs.existsSync(dir)?fs.readdirSync(dir,{recursive:true}).filter(f=>fs.statSync(path.join(dir,f)).isFile()):[];
for(const [platform,folder] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',folder,'skills/long-task-supervisor/scripts');
  const dashboard=require(path.join(scripts,'dashboard-center.cjs')),telemetry=require(path.join(scripts,'telemetry.cjs'));
  function sandbox(t){
    const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'dashboard-archive-')));
    t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
    const home=path.join(base,'home'),user=path.join(base,'user'),temp=path.join(base,'temp');
    for(const d of [home,user,temp])fs.mkdirSync(d);
    // Default locations point at empty sentinels for the whole test.
    const env={LONG_TASK_HOME:home,HOME:user,LONG_TASK_TEMP_ROOT:temp};
    function run(parent,name){
      const root=path.join(parent,name);fs.mkdirSync(root,{recursive:true});
      const contract={criteria:[{id:'A',requirement:'A',verify:'A'}]};
      fs.writeFileSync(path.join(root,'contract.json'),JSON.stringify(contract));
      fs.writeFileSync(path.join(root,'binding.json'),JSON.stringify({workflowRevision:4,platform,createdAt:at,projectRoot:'/'+name,
        contractSha256:sha(fs.readFileSync(path.join(root,'contract.json')))}));
      fs.writeFileSync(path.join(root,'dispatch.json'),JSON.stringify({packages:{inFlight:[{id:'P1',acceptanceIds:['A'],startedAt:at}]}}));
      return fs.realpathSync(root);
    }
    return {base,home,user,temp,env,run};
  }
  const registration=(dir,root)=>path.join(dir,'dashboard-runs',sha(root)+'.json');

  test(platform+': a named archive holds the registration, and the center finds it there',t=>{
    const s=sandbox(t),named=path.join(s.base,'named'),root=s.run(s.base,'named-task');
    withEnv({...s.env,LONG_TASK_TELEMETRY_DIR:named},()=>{
      assert.equal(telemetry.archive({},root),named);
      dashboard.register(root);
      assert.deepEqual(JSON.parse(fs.readFileSync(registration(named,root))),{root});
      const view=dashboard.center().snapshot();
      assert.equal(Object.keys(view.updated).length,1);
      assert.equal(Object.values(view.updated)[0].title,'named-task');
    });
    assert.deepEqual(files(s.home),[]);assert.deepEqual(files(s.user),[]);
  });

  test(platform+': a rehearsal under the temporary root stays in its own temporary archive',t=>{
    const s=sandbox(t),root=s.run(s.temp,'rehearsal');
    withEnv(s.env,()=>{
      const dir=telemetry.archive({},root);
      assert(dir.startsWith(s.temp+path.sep)||dir.startsWith(path.dirname(s.temp)+path.sep),dir);
      assert(dir.includes(path.sep+'temporary'+path.sep),dir);
      dashboard.register(root);
      assert(fs.existsSync(registration(dir,root)));
    });
    assert.deepEqual(files(s.home),[]);assert.deepEqual(files(s.user),[]);
  });

  test(platform+': a node:test process keeps registrations in the test archive',t=>{
    const s=sandbox(t),root=s.run(s.base,'under-test');
    withEnv({...s.env,NODE_TEST_CONTEXT:'child-v8'},()=>{
      const dir=telemetry.archive({},root);
      assert(dir.includes(path.sep+'tests'+path.sep),dir);
      dashboard.register(root);
      assert(fs.existsSync(registration(dir,root)));
    });
    assert.deepEqual(files(s.home),[]);assert.deepEqual(files(s.user),[]);
  });

  test(platform+': a real task registers in the permanent archive, here a sentinel home',t=>{
    const s=sandbox(t),root=s.run(s.base,'real-task');
    withEnv(s.env,()=>{
      const dir=telemetry.archive({},root);
      assert.equal(dir,path.join(s.home,'telemetry','v4'));
      dashboard.register(root);
      assert.deepEqual(files(s.home),[path.join('telemetry','v4','dashboard-runs',sha(root)+'.json')]);
      const view=dashboard.center().snapshot();
      assert.equal(Object.values(view.updated)[0]?.title,'real-task');
    });
    assert.deepEqual(files(s.user),[]);
  });

  test(platform+': reading never creates an archive or a registration',t=>{
    const s=sandbox(t),named=path.join(s.base,'never-created'),real=s.run(s.base,'read-only'),rehearsal=s.run(s.temp,'read-only');
    const before=[real,rehearsal].map(r=>files(r).map(f=>[f,sha(fs.readFileSync(path.join(r,f)))]));
    withEnv({...s.env,LONG_TASK_TELEMETRY_DIR:named},()=>{
      const view=dashboard.center([real,rehearsal]).snapshot();
      assert.equal(Object.keys(view.updated).length,2);
    });
    withEnv(s.env,()=>{
      const view=dashboard.center([real,rehearsal]).snapshot();
      assert.equal(Object.keys(view.updated).length,2);
      assert.deepEqual(view.warnings,[]);
    });
    assert(!fs.existsSync(named));
    assert.deepEqual(files(s.home),[]);assert.deepEqual(files(s.user),[]);
    assert.deepEqual(fs.readdirSync(s.temp),['read-only'],'no temporary archive appears beside the rehearsal');
    assert.deepEqual([real,rehearsal].map(r=>files(r).map(f=>[f,sha(fs.readFileSync(path.join(r,f)))])),before);
  });
}
