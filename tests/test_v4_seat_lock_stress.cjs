'use strict';
// Stress replay of r9 R9P-1 with dispatch.cjs reserve, never a live platform run. The machine total in capacity.json
// (machine.cjs totalAgents) is what every supervised run on this Mac may have out together. Jay set it after
// 2026-11-14, when a 16GB machine crashed with 42 swap files while three long tasks dispatched subagents on their own and
// each knew only its own, so a total the runs exceed together protects nothing. Two runs share one LONG_TASK_HOME with a
// total of 4 and their own limit of 3. Each round both send their three reservations at once, and the machine must never
// hold more than 4. Before the seat lock a round sometimes held 5, more often with other work on the machine, so the
// rounds of both platforms run side by side. SEAT_STRESS_ROUNDS and SEAT_STRESS_LANES change the size of a run.
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process'),crypto=require('node:crypto'),os=require('node:os');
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
  return {root,reserve:id=>exec([dispatch,'reserve',root,root,id,JSON.stringify(status)],env,root).then(r=>({id,...r}))};
}

// 25 rounds in 3 lanes on each platform make 150 rounds in about 12 seconds. On A9, before the lock, 9 of them held 5
// (2026-12-19). Two lanes of 6 rounds held 5 in none.
const ROUNDS=Number(process.env.SEAT_STRESS_ROUNDS)||25,LANES=Number(process.env.SEAT_STRESS_LANES)||3;
test('two runs reserving at once never hold more seats than the machine total, on both platforms',async t=>{
  const rounds=[];
  await Promise.all(PLATFORMS.flatMap(([platform,dir])=>Array.from({length:LANES},async(_,lane)=>{
    const scripts=path.resolve(__dirname,'..',dir,'skills/long-task-supervisor/scripts');
    for(let round=1;round<=ROUNDS;round++){
      const home=temp(t,'seat-home-');write(path.join(home,'capacity.json'),{totalAgents:4});
      const [E,F]=await Promise.all([supervisedRun(t,scripts,platform,home),supervisedRun(t,scripts,platform,home)]);
      const res=await Promise.all(['WP-68','WP-69','WP-70'].flatMap(id=>[E.reserve(id),F.reserve(id)]));
      rounds.push({platform,lane,round,ok:res.filter(r=>r.code===0).length,refused:res.filter(r=>r.code!==0).map(r=>r.err.split('\n')[0])});
    }
  })));
  const over=rounds.filter(r=>r.ok>4);
  assert.deepEqual(over.map(r=>r.platform+' lane '+r.lane+' round '+r.round+' held '+r.ok),[],'the machine total of 4 was exceeded');
  // The lock must not cost a seat either. Every round fills the total exactly, and the two requests left over are
  // refused for want of a seat, never because the lock wait ran out or another check failed.
  for(const r of rounds){
    assert.equal(r.ok,4,r.platform+' lane '+r.lane+' round '+r.round+' '+r.refused.join(' | '));
    for(const message of r.refused)assert.match(message,/沒有可用的子代理席位/);
  }
  assert.equal(rounds.length,PLATFORMS.length*LANES*ROUNDS);
});

