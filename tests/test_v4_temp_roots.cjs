// Test runs must never reach the real watch registry, the machine seat files, the
// notification sender, the permanent measurement archive or the monitoring-center
// registry. Every one of them asks notify.cjs temporary() where the temporary area is.
// It compares real paths: /tmp and /private/tmp, /var/folders and /private/var/folders,
// and a run folder that was already deleted are all recognised, and a set
// LONG_TASK_TEMP_ROOT replaces the defaults. Until 2026-12-17 a rehearsal under /tmp,
// or a deleted run spelled /var/folders, counted as a real task: its measurements and
// registration went to the permanent area and the watch guard could alert Jay about it.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const KEYS=['TMPDIR','LONG_TASK_TEMP_ROOT','LONG_TASK_HOME','LONG_TASK_TELEMETRY_DIR','LONG_TASK_REGISTER','NODE_TEST_CONTEXT','HOME'];
function withEnv(values,body){
  const saved=Object.fromEntries(KEYS.map(k=>[k,process.env[k]]));
  try{
    for(const k of KEYS){if(values[k]==null)delete process.env[k];else process.env[k]=values[k];}
    return body();
  }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
}
const files=dir=>fs.existsSync(dir)?fs.readdirSync(dir,{recursive:true}).filter(f=>fs.statSync(path.join(dir,f)).isFile()):[];
// The per-user system temp folder macOS hands out (/var/folders/…/T), whatever TMPDIR says here.
const userTemp=process.platform==='darwin'?execFileSync('getconf',['DARWIN_USER_TEMP_DIR'],{encoding:'utf8'}).trim().replace(/\/$/,''):null;
// A path that is temporary in no environment, wherever this repository is checked out.
const nowhere=path.join(path.parse(os.tmpdir()).root,'lt-not-a-test-run');
const posix={skip:process.platform==='win32'&&'no /tmp on Windows'};
for(const [platform,folder] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',folder,'skills/long-task-supervisor/scripts');
  const mod=name=>require(path.join(scripts,name));
  const notify=mod('notify.cjs'),machine=mod('machine.cjs'),guard=mod('watch-guard.cjs');
  const telemetry=mod('telemetry.cjs'),dashboard=mod('dashboard-center.cjs');
  // A run under /tmp itself, while this process's system temp folder points elsewhere,
  // as on a Mac where TMPDIR is /var/folders/…/T.
  function sandbox(t){
    const tmp=fs.mkdtempSync('/tmp/lt-temp-roots-'),elsewhere=fs.mkdtempSync(path.join(os.tmpdir(),'lt-temp-elsewhere-'));
    const home=path.join(elsewhere,'home');fs.mkdirSync(home);
    t.after(()=>{for(const dir of [tmp,elsewhere])fs.rmSync(dir,{recursive:true,force:true});});
    return {tmp,elsewhere,home};
  }

  test(platform+': a run under /tmp is temporary in both spellings and after deletion, wherever TMPDIR points',posix,t=>{
    const s=sandbox(t),real=fs.realpathSync(s.tmp);
    withEnv({TMPDIR:s.elsewhere,HOME:s.home},()=>{
      for(const p of [s.tmp,real,path.join(s.tmp,'run'),path.join(real,'run'),path.join(s.tmp,'not-yet','run')])
        assert.equal(notify.temporary(p),true,p);
      fs.rmSync(s.tmp,{recursive:true,force:true});
      for(const p of [path.join(s.tmp,'run'),path.join(real,'run')])assert.equal(notify.temporary(p),true,'deleted '+p);
      assert.equal(notify.temporary(nowhere),false);
    });
  });

  test(platform+': the system temp folder matches in its /var and /private/var spellings, also once a run is gone',
    {skip:!userTemp&&'macOS only'},()=>{
      const real=fs.realpathSync(userTemp),gone='contract-v4-gone-'+crypto.randomUUID();
      for(const tmpdir of [userTemp,real])withEnv({TMPDIR:tmpdir},()=>{
        for(const p of [userTemp,real,path.join(userTemp,gone,'run'),path.join(real,gone,'run')])
          assert.equal(notify.temporary(p),true,tmpdir+' '+p);
        assert.equal(notify.temporary(nowhere),false);
      });
    });

  test(platform+': a set LONG_TASK_TEMP_ROOT is the only temporary area, in any spelling',posix,t=>{
    const s=sandbox(t),only=path.join(s.elsewhere,'only-root'),link=path.join(s.elsewhere,'root-link');
    fs.mkdirSync(only);fs.symlinkSync(only,link);
    for(const value of [only,link])withEnv({TMPDIR:s.elsewhere,LONG_TASK_TEMP_ROOT:value},()=>{
      for(const p of [path.join(only,'run'),path.join(link,'run'),path.join(link,'gone','run')])assert.equal(notify.temporary(p),true,value+' '+p);
      for(const p of [path.join(s.tmp,'run'),path.join(s.elsewhere,'beside','run'),...(userTemp?[path.join(userTemp,'x')]:[])])
        assert.equal(notify.temporary(p),false,value+' '+p);
    });
  });

  test(platform+': machine seats and the watch registry skip a /tmp rehearsal unless the test names its own LONG_TASK_HOME',posix,t=>{
    const s=sandbox(t),run=path.join(s.tmp,'run');fs.mkdirSync(run);
    withEnv({TMPDIR:s.elsewhere,HOME:s.home},()=>{
      assert.equal(machine.temporary(run),true);
      assert.equal(guard.register(run),null);
    });
    assert.deepEqual(files(s.home),[],'nothing reached the registry under HOME');
    const own=path.join(s.elsewhere,'own-home');
    withEnv({TMPDIR:s.elsewhere,HOME:s.home,LONG_TASK_HOME:own},()=>{
      assert.equal(machine.temporary(run),false,'a test with its own LONG_TASK_HOME exercises the real path');
      assert.equal(path.dirname(guard.register(run)),path.join(own,'runs'));
    });
    assert.deepEqual(files(s.home),[]);
  });

  test(platform+': a /tmp rehearsal keeps its measurements and monitoring registration out of the permanent area',posix,t=>{
    const s=sandbox(t),run=path.join(s.tmp,'run');fs.mkdirSync(run);
    fs.writeFileSync(path.join(run,'binding.json'),JSON.stringify({workflowRevision:4,platform}));
    withEnv({TMPDIR:s.elsewhere,HOME:s.home},()=>{
      const dir=telemetry.archive({},run);
      assert(dir.includes(path.sep+'temporary'+path.sep),dir);
      dashboard.register(run);
      assert(fs.existsSync(path.join(dir,'dashboard-runs',sha(fs.realpathSync(run))+'.json')));
    });
    assert.deepEqual(files(s.home),[],'the permanent area under HOME stays empty');
  });
}
