// Every long-task record on one computer hangs off one root: notify.cjs home(), which is LONG_TASK_HOME or
// ~/.config/long-task-supervisor. Notifications, machine limits, the watch registry and the measurement archive
// (with the monitoring centre's registrations inside it) all live there. The launchd guard writes that root into
// its schedule file, so a process the schedule starts has LONG_TASK_HOME set while a process started in a
// conversation does not. Both must reach the same archive. The archive used to fall back to
// ~/.local/state/long-task-supervisor when LONG_TASK_HOME was unset: one task's measurements split into two
// archives, each report counted only part of the work, and a monitor started in a conversation could not see a
// task the schedule had registered.
// Every case uses a sentinel HOME and a task outside the temporary root, so the real default path is exercised
// without touching this computer's own folders.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const KEYS=['LONG_TASK_TELEMETRY_DIR','LONG_TASK_HOME','LONG_TASK_TEMP_ROOT','LONG_TASK_REGISTER','NODE_TEST_CONTEXT','HOME'];
function withEnv(values,body){
  const saved=Object.fromEntries(KEYS.map(k=>[k,process.env[k]]));
  try{
    for(const k of KEYS){if(values[k]==null)delete process.env[k];else process.env[k]=values[k];}
    return body();
  }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
}
const files=dir=>fs.existsSync(dir)?fs.readdirSync(dir,{recursive:true}).filter(f=>fs.statSync(path.join(dir,f)).isFile()).sort():[];
const archives=dir=>files(dir).filter(f=>path.basename(f)==='telemetry-v4.sqlite');
// Child processes start clean: no conversation identity and no long-task variable from the caller leaks in.
const clean=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(LONG_TASK_|CODEX_|CLAUDE_|LT_)|^NODE_TEST_CONTEXT$/.test(k)));
for(const [platform,folder] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',folder,'skills/long-task-supervisor/scripts');
  const telemetry=require(path.join(scripts,'telemetry.cjs')),notify=require(path.join(scripts,'notify.cjs'));
  const guard=require(path.join(scripts,'watch-guard.cjs')),machine=require(path.join(scripts,'machine.cjs'));
  const dashboard=require(path.join(scripts,'dashboard-center.cjs'));
  function sandbox(t){
    const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'telemetry-home-')));
    t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
    const user=path.join(base,'user'),temp=path.join(base,'temp'),run=path.join(base,'task');
    for(const d of [user,temp,run])fs.mkdirSync(d);
    const at=new Date(Date.now()-60000).toISOString(),contract={criteria:[{id:'A',requirement:'A',verify:'A'}]};
    fs.writeFileSync(path.join(run,'contract.json'),JSON.stringify(contract));
    fs.writeFileSync(path.join(run,'binding.json'),JSON.stringify({workflowVersion:11,workflowRevision:4,platform,executorId:'exec',supervisorId:'sup',
      allowedRoots:[base],createdAt:at,contractSha256:sha(JSON.stringify(contract))}));
    fs.writeFileSync(path.join(run,'dispatch.json'),JSON.stringify({packages:{inFlight:[{id:'P1',acceptanceIds:['A'],startedAt:at}]}}));
    // LONG_TASK_TEMP_ROOT points elsewhere, so this task counts as a real one and reaches the permanent default.
    const env={HOME:user,LONG_TASK_TEMP_ROOT:temp};
    // The real command line, the way the guard's schedule or a conversation runs it.
    function cli(command,extra={}){
      const r=spawnSync(process.execPath,[path.join(scripts,'telemetry.cjs'),command,'--run',run],{encoding:'utf8',timeout:30000,
        env:{...clean,...env,CODEX_HOME:path.join(user,'.codex'),CLAUDE_CONFIG_DIR:path.join(user,'.claude'),LT_CODEX_STATE_DB:path.join(base,'missing.sqlite'),...extra}});
      assert.equal(r.status,0,r.stderr);
      return JSON.parse(r.stdout);
    }
    return {base,user,run,env,cli,defaults:path.join(user,'.config','long-task-supervisor')};
  }

  test(platform+': with no variable set, a real task keeps its measurements in ~/.config/long-task-supervisor/telemetry/v4',t=>{
    const s=sandbox(t);
    withEnv(s.env,()=>{
      assert.equal(notify.home(),s.defaults);
      assert.equal(telemetry.archive({},s.run),path.join(s.defaults,'telemetry','v4'));
    });
    assert(s.cli('collect').added>0);
    assert.deepEqual(archives(s.user),[path.join('.config','long-task-supervisor','telemetry','v4','telemetry-v4.sqlite')]);
    assert(!fs.existsSync(path.join(s.user,'.local')),'nothing may appear under ~/.local/state');
  });

  test(platform+': with LONG_TASK_HOME set, measurements, notifications, machine limits, the watch registry and the monitor share that root',t=>{
    const s=sandbox(t),home=path.join(s.base,'machine-root');
    withEnv({...s.env,LONG_TASK_HOME:home},()=>{
      assert.equal(notify.home(),home);
      assert.equal(notify.configFile(),path.join(home,'notify.json'));
      assert.equal(machine.configFile(),path.join(home,'capacity.json'));
      assert.equal(telemetry.archive({},s.run),path.join(home,'telemetry','v4'));
      assert.equal(path.dirname(guard.register(s.run)),path.join(home,'runs'));
      dashboard.register(s.run);
    });
    s.cli('collect',{LONG_TASK_HOME:home});
    const tree=files(home);
    assert.equal(tree.filter(f=>f.startsWith('runs'+path.sep)).length,1,tree.join(', '));
    assert(tree.includes(path.join('telemetry','v4','telemetry-v4.sqlite')),tree.join(', '));
    assert(tree.includes(path.join('telemetry','v4','dashboard-runs',sha(s.run)+'.json')),tree.join(', '));
    assert.deepEqual(files(s.user),[],'the default root under HOME stays untouched');
  });

  test(platform+': LONG_TASK_TELEMETRY_DIR names the archive, with or without LONG_TASK_HOME',t=>{
    const s=sandbox(t),named=path.join(s.base,'named'),home=path.join(s.base,'machine-root');
    for(const extra of [{},{LONG_TASK_HOME:home}]){
      withEnv({...s.env,...extra,LONG_TASK_TELEMETRY_DIR:named},()=>assert.equal(telemetry.archive({},s.run),named));
      s.cli('collect',{...extra,LONG_TASK_TELEMETRY_DIR:named});
    }
    assert.deepEqual(archives(s.base),[path.join('named','telemetry-v4.sqlite')]);
    assert.deepEqual(files(s.user),[]);
  });

  test(platform+': a process started by the guard schedule and one started in a conversation share one archive and one monitor',t=>{
    const s=sandbox(t);
    // watch-guard.cjs install() writes notify.home(), evaluated without LONG_TASK_HOME, into the schedule file.
    const scheduled=withEnv(s.env,()=>notify.home());
    assert.equal(scheduled,s.defaults);
    assert(s.cli('collect',{LONG_TASK_HOME:scheduled}).added>0);
    withEnv({...s.env,LONG_TASK_HOME:scheduled},()=>dashboard.register(s.run));
    withEnv(s.env,()=>{
      const view=dashboard.center().snapshot();
      assert.deepEqual(view.warnings,[]);
      assert.deepEqual(Object.values(view.updated).map(v=>v.title),['task'],'a monitor opened in a conversation lists the task the schedule registered');
    });
    // A new source line, collected by the conversation, lands beside what the schedule collected.
    fs.appendFileSync(path.join(s.run,'contract-amendments.jsonl'),JSON.stringify({at:new Date().toISOString(),id:'amend-1'})+'\n');
    s.cli('collect');
    const ids=extra=>s.cli('read',extra).events.map(e=>e.kind+':'+e.id).sort();
    const conversation=ids({});
    assert(conversation.some(x=>x.startsWith('opened:'))&&conversation.some(x=>x.startsWith('amendment:')),conversation.join(', '));
    assert.deepEqual(ids({LONG_TASK_HOME:scheduled}),conversation,'both processes read the same measurements');
    assert.deepEqual(archives(s.user),[path.join('.config','long-task-supervisor','telemetry','v4','telemetry-v4.sqlite')]);
  });
}
