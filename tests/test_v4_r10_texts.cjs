'use strict';
// R10 wording (A10 review). These messages tell a person what happened and what to do next, so a wrong word sends them
// the wrong way. A stopped task must not read as a paused one, an alert must not print an empty waiting list, and a
// refused repo must name the repo to use. The decisions themselves stay as A10 made them, keys included.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const read=p=>JSON.parse(fs.readFileSync(p));
const write=(p,x)=>{fs.writeFileSync(p,JSON.stringify(x));return p;};
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const empty=()=>({inFlight:[],blocked:[],completed:[],ready:[],returned:[]});
for(const side of ['codex/.agents','claude-code/.claude']){
  const scripts=path.resolve(__dirname,'..',side,'skills/long-task-supervisor/scripts'),codex=side.startsWith('codex');
  const schedule=require(path.join(scripts,'lane-schedule.cjs')),audit=require(path.join(scripts,'acceptance-audit.cjs'));
  // The lane fixture of test_v4_lane_receipts.cjs: a new task with two lanes, HOST and READ.
  function fixture(t){
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v4-r10-')));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const file=(name,data)=>write(path.join(root,name),data);
    const source=file('requirements','Local delivery');
    const table=['HOST','READ'].map(id=>({id,criteria:[id],dependsOn:[],lane:id}));
    const contract=file('contract.json',{goal:'Deliver verified inputs',authorization:'local only',sources:[{path:source,sha256:sha(source)}],
      criteria:table.map(({id})=>({id,requirement:'verify '+id,source,verify:'read exact file'}))});
    const binding={executorId:'integration',executorLog:file('executor.jsonl',{}),platform:codex?'codex':'claude-code',projectRoot:root,supervisorId:'boss',supervisorDesktopId:'desktop-boss',
      allowedRoots:[root],contractSha256:sha(contract),workflowRevision:4,workflowVersion:11};
    file('binding.json',binding);file('segments.json',{segments:table});
    const snapshot={activity:'waiting',packages:empty(),capacity:{verified:3}};
    file('dispatch.json',snapshot);file('daemon-state.json',{phase:'watching'});
    const lines=table.map(({id})=>{
      const run=path.join(root,'lanes',id),executorId='executor-'+id;
      fs.mkdirSync(run,{recursive:true});fs.copyFileSync(contract,path.join(run,'contract.json'));
      write(path.join(run,'binding.json'),{...binding,executorId,lane:{id,task:root,integratorId:binding.executorId}});
      write(path.join(run,'daemon-state.json'),{phase:'watching'});
      write(path.join(run,'dispatch.json'),snapshot);
      return {run,id,executorId,executorDesktopId:'desktop-'+id};
    });
    const reg={limit:3,lanes:lines,confirmations:[]};file('lanes.json',reg);
    function call(run,command,args,actor=read(path.join(run,'binding.json')).executorId){
      const delivery=command.startsWith('d:');
      return spawnSync(process.execPath,[path.join(scripts,delivery?'lane-delivery.cjs':'supervise.cjs'),delivery?command.slice(2):command,run,file('request.json',args)],{
        cwd:root,encoding:'utf8',timeout:10000,env:{HOME:root,PATH:process.env.PATH,TMPDIR:os.tmpdir(),CODEX_HOME:root,CLAUDE_CONFIG_DIR:root,CODEX_THREAD_ID:actor,CLAUDE_SESSION_ID:actor}});
    }
    return {root,file,reg,call,host:lines[0].run};
  }
  const gitIn=(home,cwd,...args)=>{const r=spawnSync('git',args,{cwd,encoding:'utf8',env:{PATH:process.env.PATH,HOME:home,GIT_CONFIG_NOSYSTEM:'1'}});assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
  const repoWithCommit=(home,dir)=>{
    fs.mkdirSync(dir,{recursive:true});gitIn(home,dir,'init','-q');fs.writeFileSync(path.join(dir,'f'),dir);
    gitIn(home,dir,'add','f');gitIn(home,dir,'-c','user.name=t','-c','user.email=t@example.com','commit','-qm','c');
    return gitIn(home,dir,'rev-parse','HEAD');
  };

  // R10I-1. holds() is true for STOP as well as PAUSED.json. A stopped task that answers "paused" sends the lane to look
  // for a pause to resume, so the refusal names both and says confirming waits for the task to resume.
  test(side+' R10I-1 a stopped task refuses a seat takeover and says the task is stopped',t=>{
    const {root,file,reg,call,host}=fixture(t),at=new Date().toISOString();
    reg.lanes[0].seat={state:'reserved',at,receipt:'r-stop',reservedAt:at,requests:[]};file('lanes.json',reg);
    fs.writeFileSync(path.join(root,'STOP'),'stopped by test');
    const refused=call(host,'lane-seat',{action:'ack',receipt:'r-stop'});
    assert.notEqual(refused.status,0);
    assert.match(refused.stderr,/停止/,'the refusal must name a stop, the task is not paused');
    assert.match(refused.stderr,/恢復後才能確認接手/,'and say what comes next');
    fs.unlinkSync(path.join(root,'STOP'));
    const taken=call(host,'lane-seat',{action:'ack',receipt:'r-stop'});
    assert.equal(taken.status,0,taken.stderr);
    assert.equal(JSON.parse(taken.stdout).state,'active','the same receipt is confirmed once the stop is gone');
  });

  // R10I-2. A reserved seat whose watcher stopped, with nothing waiting, printed "待接手 。". The supervisor reads an
  // empty list as missing data. The alert drops that part, and its key is A10's, so an alert A10 already sent is not
  // sent again.
  test(side+' R10I-2 a seat alert with nothing waiting prints no waiting list and keeps the A10 key',t=>{
    const {root,file,reg,host}=fixture(t),at='2026-12-19T00:00:00.000Z',reason='已預留席位但原監看無法接手';
    const a10Key=waiting=>'seat-conflict-'+crypto.createHash('sha256').update(JSON.stringify(['HOST',at,reason,waiting])).digest('hex');
    reg.lanes[0].seat={state:'reserved',at,receipt:'r-1',reservedAt:at,requests:[]};file('lanes.json',reg);
    write(path.join(host,'daemon-state.json'),{phase:'stopped'});
    const [alert,...rest]=schedule.messages(root,[]).filter(m=>m.key.startsWith('seat-conflict-'));
    assert.equal(rest.length,0);
    assert.equal(alert.prompt,'HOST'+reason+'。核對原對話、交件與席位後調度，不重派。');
    assert.doesNotMatch(alert.prompt,/待接手/);
    assert.equal(alert.key,a10Key([]),'same key as A10, so the alert is not repeated after the update');
    reg.lanes[0].seat.requests=[{key:'k1',prompt:'p'}];file('lanes.json',reg);
    const [listed]=schedule.messages(root,[]).filter(m=>m.key.startsWith('seat-conflict-'));
    assert.equal(listed.prompt,'HOST'+reason+'，待接手 k1。核對原對話、交件與席位後調度，不重派。','a list that has entries prints as before');
    assert.equal(listed.key,a10Key(['k1']));
  });

  // R10-N1. SPEC line 61 says the refusal names the repo to use. A candidate repo outside the allowed roots, or a link
  // out of them, was refused without one, so the lane could not tell which repo to name. Both now name the registered
  // deploy repo by its real path, as the same-repo refusal does. A task with neither keeps its old words.
  test(side+' R10-N1 a repo outside the roots or linked out of them is refused with the deploy repo to use',t=>{
    const {root,file,call,host}=fixture(t);
    const outside=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v4-r10-out-')));
    t.after(()=>fs.rmSync(outside,{recursive:true,force:true}));
    const deploy=path.join(root,'deploy-repo');repoWithCommit(root,deploy);
    file('deploy.json',{deploy:{repo:deploy}});
    const candidate=path.join(outside,'other'),commit=repoWithCommit(root,candidate);
    const open={segment:'HOST',branch:'HOST',commit,criteria:['HOST'],repo:candidate};
    const refused=call(host,'d:open',open);
    assert.notEqual(refused.status,0);
    assert.match(refused.stderr,/候選 repo 不在任務允許範圍/);
    assert.ok(refused.stderr.includes('任務登記的部署 repo '+fs.realpathSync(deploy)),'names the deploy repo by its real path: '+refused.stderr);
    fs.symlinkSync(candidate,path.join(root,'linked'));
    const linked=call(host,'d:open',{...open,repo:path.join(root,'linked')});
    assert.notEqual(linked.status,0);
    assert.match(linked.stderr,/候選 repo 連結超出任務允許範圍/);
    assert.ok(linked.stderr.includes('任務登記的部署 repo '+fs.realpathSync(deploy)),'a link out of the roots names it too: '+linked.stderr);
    const plain=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v4-r10-old-')));
    t.after(()=>fs.rmSync(plain,{recursive:true,force:true}));
    assert.throws(()=>audit.resolveSource(plain,{allowedRoots:[plain],projectRoot:plain},candidate,commit),
      {message:'候選 repo 不在任務允許範圍，請用已授權同庫核對提交'},'with no deploy repo and no V4 task repo the words stay as they were');
  });
}
