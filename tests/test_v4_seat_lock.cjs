'use strict';
// Isolated CLI runs with dispatch.cjs reserve, never a live platform run. The machine total in capacity.json
// (machine.cjs totalAgents) is what every supervised run on this Mac may have out together. Jay set it after
// 2026-11-14, when a 16GB machine crashed with 42 swap files while three long tasks dispatched subagents on their own and
// each knew only its own. A reservation counts the seats the other runs hold and then writes its own row. Done by two
// runs at once, both counted the same last seat and a total of 4 held 5 (r9 R9P-1). Reserve now takes the machine's
// seat lock, <LONG_TASK_HOME>/capacity.lock, from counting to writing. A live process of another run holds that lock
// here, and the reservation has to wait for it and then succeed. Without a total no lock is taken and nothing waits.
// Counting another run's seats reads two of its files, the reservations and the snapshot. Its mark moves a seat from the
// first to the second, so a mark landing between the two reads must count that seat twice and never lose it, or the
// total is exceeded again (r9 R9P-2). Within one run, dispatch-write.lock must go before workspaces.lock: removed after
// it, a reservation queued on workspaces.lock found the lock of a writer that had finished and stopped with "recovery is
// required" (r9 R9P-3, under load). A writer that dies holding it must still leave it for that recovery.
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawn,spawnSync}=require('node:child_process'),crypto=require('node:crypto'),os=require('node:os');
const PLATFORMS=[['codex','codex/.agents'],['claude-code','claude-code/.claude']];
const hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const write=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));return file;};
const time=()=>new Date().toISOString();
const temp=(t,prefix)=>{const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),prefix)));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;};
const exec=(args,env,cwd)=>new Promise(resolve=>{const child=spawn(process.execPath,args,{env,cwd});let out='',err='';
  child.stdout.on('data',d=>out+=d);child.stderr.on('data',d=>err+=d);child.on('close',code=>resolve({code,out,err,at:Date.now()}));});
// One V4 run with three independent ready packages and its own limit of 3, registered on the machine the way
// watch-guard lists supervised runs (<LONG_TASK_HOME>/runs). reserve(id) runs dispatch.cjs reserve, the mainline's entry.
async function supervisedRun(t,scripts,platform,home){
  const root=temp(t,'seat-run-'),f=(...n)=>path.join(root,...n);
  fs.mkdirSync(f('wp'));fs.mkdirSync(f('work'));
  const versionFile=write(f('work','input'),'version for isolated preparation'),sha256=hash(versionFile),commit='sha256:'+sha256;
  const source=write(f('spec-source.txt'),'isolated fixture source');
  write(f('contract.json'),{goal:'isolated fixture',authorization:'isolated sandbox only',sources:[{path:source,sha256:hash(source)}],
    principles:[{id:'private',quote:'不公開',scope:['ART-1']}],criteria:[{id:'ART-1',requirement:'fixture ART-1',source,verify:'read original'}]});
  const binding={executorId:crypto.randomUUID(),supervisorId:crypto.randomUUID(),platform,workflowVersion:11,workflowRevision:4,createdAt:time(),
    allowedRoots:[root],projectRoot:root,dispatchAudit:{enabled:true},executorLog:f('main.jsonl'),contractSha256:hash(f('contract.json'))};
  write(f('binding.json'),binding);write(f('daemon-state.json'),{phase:'watching'});
  write(f('base.json'),{capacity:{verified:3,evidence:[versionFile]}});
  const ids=['WP-68','WP-69','WP-70'];
  const scope=out=>({inputs:[{path:versionFile,sha256}],outputs:[f(out)],environment:'local',workspace:f('work'),editable:[],exclusiveResources:[]});
  write(f('segments.json'),{schemaVersion:1,updatedAt:time(),segments:require(path.join(scripts,'segments.cjs')).validate({segments:[{id:'ART',criteria:['ART-1'],
    actions:ids.map(id=>({id:'op'+id.slice(3),kind:'develop',criteria:['ART-1'],requires:[],authorization:'isolated',commit,scope:scope(id+'.out')}))}]},['ART-1'])});
  const spec={rules:'fixture',inputFormat:'text',forbidden:'writes',exceptions:'report',stops:[],protectSensitive:true};
  const status={purpose:'work',environment:'local',versionFile};
  for(const id of ids)write(f('wp',id+'.md'),['[工作包] id='+id+'；依賴：無','[狀態] '+JSON.stringify({list:'ready',...status}),'[區段] ART',
    '[區段動作] op'+id.slice(3),'[驗收條目] ART-1','[工作區]','path: '+f('work'),'worktree: temp','base: '+commit,'[可修改範圍] 無','[共用資源] 無',
    '[驗證規格] '+JSON.stringify(spec),''].join('\n'));
  write(path.join(home,'runs',crypto.createHash('sha256').update(root).digest('hex').slice(0,16)+'.json'),{run:root,registeredAt:time()});
  const env={...process.env,CODEX_HOME:root,CLAUDE_CONFIG_DIR:root,HOME:root,LONG_TASK_HOME:home,LONG_TASK_TELEMETRY_DIR:f('tele')};
  for(const k of ['CODEX_THREAD_ID','CODEX_SESSION_ID','CODEX_TURN_ID','CLAUDE_SESSION_ID','NODE_TEST_CONTEXT'])delete env[k];
  Object.assign(env,platform==='codex'?{CODEX_THREAD_ID:binding.executorId,CODEX_SESSION_ID:binding.executorId}:{CLAUDE_SESSION_ID:binding.executorId});
  const dispatch=path.join(scripts,'dispatch.cjs');
  const made=await exec([dispatch,'from-wp',root,root,'--base',f('base.json')],env,root);
  assert.equal(made.code,0,'from-wp '+made.err);
  return {root,f,env,binding,status,scripts,dispatch,reserve:id=>exec([dispatch,'reserve',root,root,id,JSON.stringify(status)],env,root).then(r=>({id,...r}))};
}
// Launches a reservation and lets a fixture agent read the permit back as the first tool call of its turn, in synthetic
// native log envelopes as in test_v4_action_reservations.cjs. Returns the STATUS mark registers the agent with.
function startAgent(x,platform,id,attemptId){
  const launched=spawnSync(process.execPath,[x.dispatch,'launch',x.root,x.root,id,attemptId],{env:x.env,cwd:x.root,encoding:'utf8'});
  assert.equal(launched.status,0,launched.stderr);
  const {proofCommand}=JSON.parse(launched.stdout),codex=platform==='codex',d=new Date(),agent=crypto.randomUUID(),turn=crypto.randomUUID();
  const dir=codex?x.f('sessions',String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')):x.f(x.binding.executorId,'subagents');
  fs.mkdirSync(dir,{recursive:true});
  const transcript=path.join(dir,(codex?'rollout-':'agent-')+agent+'.jsonl');
  const event=(type,data)=>fs.appendFileSync(transcript,JSON.stringify({timestamp:time(),type,...(codex?{payload:data}:{uuid:turn,message:data})})+'\n');
  if(codex){
    event('session_meta',{thread_source:'subagent',session_id:x.binding.executorId,id:agent});
    event('event_msg',{type:'task_started',turn_id:turn});event('turn_context',{model:'isolated'});
    event('response_item',{type:'function_call',name:'exec_command',call_id:'c',arguments:proofCommand});
  }else{
    event('user',{content:'fixture '+id});
    event('assistant',{model:'isolated',content:[{type:'tool_use',name:'Bash',id:'c',input:{command:proofCommand}}]});
  }
  const proof=spawnSync(process.execPath,[path.join(x.scripts,'action-proof.cjs'),x.root,attemptId],{env:x.env,cwd:x.f('work'),encoding:'utf8',timeout:10000});
  assert.equal(proof.status,0,proof.stderr);
  if(codex)event('response_item',{type:'function_call_output',call_id:'c',output:proof.stdout});
  else event('user',{content:[{type:'tool_result',tool_use_id:'c',content:proof.stdout}]});
  return {list:'inFlight',handle:'agent:'+agent,attemptId,...x.status};
}
// Preloaded into run E's reservation. Right after E has read the first of run F's two seat files while counting the
// other runs (machine.cjs otherRuns), F registers its agent with dispatch.cjs mark, then E reads the second file.
const BETWEEN=["const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');",
  "const spec=JSON.parse(fs.readFileSync(process.env.SEAT_BETWEEN,'utf8')),read=fs.readFileSync;let done=false;Error.stackTraceLimit=50;",
  "fs.readFileSync=function(file,...rest){",
  "  const out=read.call(fs,file,...rest);",
  "  if(!done&&typeof file==='string'&&spec.files.includes(path.resolve(file))&&new Error().stack.includes('otherRuns')){",
  "    done=true;const r=spawnSync(process.execPath,spec.mark,{env:spec.env,cwd:spec.cwd,encoding:'utf8'});",
  "    fs.writeFileSync(spec.log,JSON.stringify({first:path.basename(file),code:r.status,err:r.stderr}));",
  "  }",
  "  return out;",
  "};"].join('\n');
// Preloaded into a dispatch command, it notes the two locks of one run as they are removed, in order.
const UNLINKS=["const fs=require('node:fs'),path=require('node:path'),unlink=fs.unlinkSync;",
  "fs.unlinkSync=function(file,...rest){",
  "  const out=unlink.call(fs,file,...rest);",
  "  if(/(dispatch-write|workspaces)\\.lock$/.test(String(file)))fs.appendFileSync(process.env.SEAT_UNLINKS,path.basename(String(file))+'\\n');",
  "  return out;",
  "};"].join('\n');
// Preloaded into a dispatch command, it dies the moment it holds dispatch-write.lock.
const DIES=["const fs=require('node:fs'),write=fs.writeFileSync;",
  "fs.writeFileSync=function(file,...rest){",
  "  const out=write.call(fs,file,...rest);",
  "  if(String(file).endsWith('dispatch-write.lock'))process.kill(process.pid,'SIGKILL');",
  "  return out;",
  "};"].join('\n');

// Holds the machine's seat lock the way another run's reserve holds it. Once told to go it lets go after holdMs, or as
// soon as the test tells it to stop.
const HOLD=["const [,lib,home,marks,holdMs]=process.argv,lanes=require(lib),fs=require('node:fs');",
  "const sleep=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);",
  "lanes.withTaskLock(home,'capacity.lock',()=>{",
  "  fs.writeFileSync(marks+'.held','');",
  "  while(!fs.existsSync(marks+'.go'))sleep(10);",
  "  for(const until=Date.now()+Number(holdMs);Date.now()<until&&!fs.existsSync(marks+'.stop');)sleep(10);",
  "  fs.writeFileSync(marks+'.released',String(Date.now()));",
  "});"].join('\n');
async function heldWhile(t,scripts,platform,capacity,holdMs){
  const home=temp(t,'seat-home-');if(capacity)write(path.join(home,'capacity.json'),capacity);
  const x=await supervisedRun(t,scripts,platform,home),marks=path.join(home,'holder');
  const holder=spawn(process.execPath,['-e',HOLD,path.join(scripts,'lanes.cjs'),home,marks,String(holdMs)],{stdio:'ignore'});
  const ended=new Promise(resolve=>holder.on('exit',resolve));
  for(const until=Date.now()+10000;!fs.existsSync(marks+'.held');await new Promise(r=>setTimeout(r,10)))assert.ok(Date.now()<until,'the holder never took the lock');
  fs.writeFileSync(marks+'.go','');
  const done=await x.reserve('WP-68'),heldThrough=!fs.existsSync(marks+'.released');
  // Without a total the reservation is done while the lock is still held, and only then is the holder told to let go.
  // With a total it keeps the lock its full time, so a reservation that did not wait ends well before the release.
  if(!capacity)fs.writeFileSync(marks+'.stop','');
  assert.equal(await ended,0,'the holder ended cleanly');
  return {done,heldThrough,released:Number(fs.readFileSync(marks+'.released','utf8'))};
}
for(const [platform,dir] of PLATFORMS){
  const scripts=path.resolve(__dirname,'..',dir,'skills/long-task-supervisor/scripts');
  test(platform+' with a machine total, a reservation waits for the seat lock another run holds and then reserves',async t=>{
    const {done,released}=await heldWhile(t,scripts,platform,{totalAgents:4},1500);
    assert.equal(done.code,0,done.err);
    assert.ok(done.at>=released,'reserve ended '+(released-done.at)+' ms before the other run let go of the seat lock');
    assert.ok(Date.parse(JSON.parse(done.out).reservedAt)>=released,'the reservation was written while another run held the seat lock');
  });
  test(platform+' without a machine total, a reservation takes no machine lock and does not wait',async t=>{
    // The other run holds the lock until this reservation is done. Taking the lock would wait 15 seconds and fail.
    const {done,heldThrough}=await heldWhile(t,scripts,platform,null,20000);
    assert.equal(done.code,0,done.err);
    assert.ok(heldThrough,'reserve waited for a lock it has no use for without a machine total');
  });
  test(platform+' another run registering its agent between the two reads of its seats is counted, never lost',async t=>{
    const home=temp(t,'seat-home-');write(path.join(home,'capacity.json'),{totalAgents:2});
    const E=await supervisedRun(t,scripts,platform,home),F=await supervisedRun(t,scripts,platform,home);
    const f68=await F.reserve('WP-68');assert.equal(f68.code,0,f68.err);
    const state=startAgent(F,platform,'WP-68',JSON.parse(f68.out).attemptId);
    // E and F hold one seat each, the whole total of 2.
    const e68=await E.reserve('WP-68');assert.equal(e68.code,0,e68.err);
    const log=path.join(home,'between.log'),spec=write(path.join(home,'between.json'),{log,cwd:F.root,env:F.env,
      files:[F.f('dispatch.json'),F.f('action-reservations.json')],mark:[F.dispatch,'mark',F.root,F.root,'WP-68',JSON.stringify(state)]});
    const e69=await exec(['--require',write(path.join(home,'between.cjs'),BETWEEN),E.dispatch,'reserve',E.root,E.root,'WP-69',JSON.stringify(E.status)],
      {...E.env,SEAT_BETWEEN:spec},E.root);
    const between=JSON.parse(fs.readFileSync(log,'utf8'));
    assert.equal(between.code,0,'run F registered its agent while run E was counting: '+between.err);
    assert.ok(JSON.parse(fs.readFileSync(F.f('dispatch.json'))).packages.inFlight.some(i=>i.id==='WP-68'),'F holds WP-68 in flight now');
    assert.notEqual(e69.code,0,'E took a third seat under a total of 2: F\'s seat was in neither file it read ('+between.first+' first)');
    assert.match(e69.err,/沒有可用的子代理席位/);
  });
  test(platform+' a dispatch writer lets go of dispatch-write.lock before workspaces.lock',async t=>{
    const home=temp(t,'seat-home-'),x=await supervisedRun(t,scripts,platform,home);
    const hook=write(path.join(home,'unlinks.cjs'),UNLINKS),log=path.join(home,'unlinks.log');
    for(const args of [['from-wp',x.root,x.root,'--base',x.f('base.json')],['reserve',x.root,x.root,'WP-68',JSON.stringify(x.status)]]){
      write(log,'');
      const r=await exec(['--require',hook,x.dispatch,...args],{...x.env,SEAT_UNLINKS:log},x.root);
      assert.equal(r.code,0,args[0]+' '+r.err);
      assert.deepEqual(fs.readFileSync(log,'utf8').split('\n').filter(Boolean),['dispatch-write.lock','workspaces.lock'],args[0]);
    }
  });
  test(platform+' a writer that dies holding dispatch-write.lock still leaves it for recovery',async t=>{
    const home=temp(t,'seat-home-'),x=await supervisedRun(t,scripts,platform,home);
    const died=await exec(['--require',write(path.join(home,'dies.cjs'),DIES),x.dispatch,'reserve',x.root,x.root,'WP-68',JSON.stringify(x.status)],x.env,x.root);
    assert.equal(died.code,null,'the writer was killed inside: '+died.err);
    const next=await x.reserve('WP-69');
    assert.equal(next.code,1);assert.match(next.err,/recovery is required/);
    assert.ok(fs.existsSync(x.f('dispatch-write.lock')),'the lock stays until the mainline checks what the dead writer left');
  });
}

