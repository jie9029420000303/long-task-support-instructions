// A5 second batch, measurement (r5_measure 應修 1 and notes 1, 2, 5, 6). Isolated fixtures only. Everything goes
// through the telemetry.cjs entry point both installations ship, except the shared-account ledger. Its real path is the
// watcher's OpenCodex bridge, which needs the OpenCodex runtime, so that test drives the round the bridge runs.
'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process'),{DatabaseSync}=require('node:sqlite');
const ROOTS={codex:'codex/.agents/skills/long-task-supervisor/scripts','claude-code':'claude-code/.claude/skills/long-task-supervisor/scripts'};
const PLATFORMS=Object.keys(ROOTS);
const scripts=platform=>path.resolve(__dirname,'..',ROOTS[platform]);
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const line=o=>JSON.stringify(o)+'\n';
const HOUR=3600000;
const says=(text,parts)=>{for(const part of parts)assert.ok(String(text).includes(part),'missing '+JSON.stringify(part)+' in: '+text);};
// Settings that move where the collector looks for native logs. Each call names its own HOME and archive.
const MOVES=['CODEX_HOME','CLAUDE_CONFIG_DIR','LT_CODEX_STATE_DB','LT_USAGE_LOG','LONG_TASK_TELEMETRY_DIR','LONG_TASK_HOME','NODE_TEST_CONTEXT'];
function telemetry(platform,args,env){
  const base={...process.env};for(const name of MOVES)delete base[name];
  const out=spawnSync(process.execPath,[path.join(scripts(platform),'telemetry.cjs'),...args],{encoding:'utf8',timeout:60000,env:{...base,...env}});
  const stderr=out.stderr.split('\n').filter(l=>l&&!/ExperimentalWarning|trace-warnings/.test(l)).join('\n');
  return {status:out.status,stderr,json:()=>JSON.parse(out.stdout)};
}
function scratch(t){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'measure-a5-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
// A V4 run whose native logs sit where the collector looks under HOME by default: Codex's thread index and the
// OpenCodex proxy log, or Claude Code's projects folder. The native log names the model with the route prefix
// Codex writes through OpenCodex (anthropic/claude-opus-5-5), the proxy log without it, as in /root's suite-3.
function nativeRun(dir,platform){
  const home=path.join(dir,'home'),run=path.join(dir,'run'),created=Date.now()-HOUR,at=n=>new Date(created+n*60000).toISOString();
  fs.mkdirSync(run,{recursive:true});
  fs.writeFileSync(path.join(run,'binding.json'),line({workflowVersion:11,workflowRevision:4,platform,createdAt:at(0),projectRoot:'/project',
    supervisorId:'sup-a5',executorId:'exec-a5'}));
  const proxy=path.join(home,'.opencodex','usage.jsonl');
  fs.mkdirSync(path.dirname(proxy),{recursive:true});
  const request=(id,n)=>line({conversationId:sha('exec-a5').slice(0,32),requestId:id,timestamp:created+n*60000,status:200,
    servedModel:'claude-opus-5-5',usage:{inputTokens:100,outputTokens:20}});
  // A blank line between two receipts, as two writers ending one torn tail leave it (note 1).
  fs.writeFileSync(proxy,request('r1',5)+'\n'+request('r2',7));
  if(platform==='codex'){
    const logs=path.join(home,'.codex','sessions');
    fs.mkdirSync(logs,{recursive:true});
    const db=new DatabaseSync(path.join(home,'.codex','state_5.sqlite'));
    db.exec('CREATE TABLE threads(id,rollout_path,created_at_ms,agent_path);CREATE TABLE thread_spawn_edges(parent_thread_id,child_thread_id)');
    for(const id of ['sup-a5','exec-a5'])db.prepare('INSERT INTO threads VALUES (?,?,?,?)').run(id,path.join(logs,id+'.jsonl'),created+1000,null);
    db.close();
    const count=(n,i,o)=>line({type:'event_msg',timestamp:at(n),payload:{type:'token_count',info:{total_token_usage:{
      input_tokens:i,output_tokens:o,cached_input_tokens:0,reasoning_output_tokens:0,total_tokens:i+o}}}});
    const turn=n=>line({type:'turn_context',timestamp:at(n),payload:{model:'anthropic/claude-opus-5-5',turn_id:'t'+n}});
    fs.writeFileSync(path.join(logs,'sup-a5.jsonl'),turn(2)+count(3,50,10));
    fs.writeFileSync(path.join(logs,'exec-a5.jsonl'),turn(4)+count(5,100,20)+
      line({type:'response_item',timestamp:at(6),payload:{type:'function_call_output',call_id:'c1',output:'done'}})+count(7,250,40));
  }else{
    const project=path.join(home,'.claude','projects','p');
    fs.mkdirSync(project,{recursive:true});
    const reply=(session,n,id)=>line({sessionId:session,type:'assistant',timestamp:at(n),requestId:'q-'+id,message:{id,
      model:'anthropic/claude-opus-5-5',stop_reason:'end_turn',content:[],usage:{input_tokens:100,cache_read_input_tokens:0,
      cache_creation_input_tokens:0,output_tokens:20}}});
    fs.writeFileSync(path.join(project,'sup-a5.jsonl'),reply('sup-a5',3,'m1'));
    fs.writeFileSync(path.join(project,'exec-a5.jsonl'),reply('exec-a5',5,'m2')+
      line({type:'user',timestamp:at(6),message:{content:[{type:'tool_result',tool_use_id:'c1',content:'done'}]}}));
  }
  // The dispatch journal with the same kind of blank line.
  const snapshot=n=>line({at:at(n),ready:[],blocked:[],inFlight:[],eligible:[],free:1});
  fs.writeFileSync(path.join(run,'dispatch-history.jsonl'),snapshot(1)+'\n'+snapshot(2));
  // Claude Code has no default proxy log, a person points it at one.
  return {home,run,archive:path.join(dir,'archive'),env:{HOME:home,...(platform==='codex'?{}:{LT_USAGE_LOG:proxy})}};
}

for(const platform of PLATFORMS){
  test(platform+': one model is one report row, whether the native log, the proxy log or a tool return recorded it',t=>{
    // A route prefix on the native side split every model into two rows, each missing a ledger. Adding the rows up
    // counted the model about twice, which is what keeping native and service usage apart is meant to prevent.
    const r=nativeRun(scratch(t),platform);
    const collected=telemetry(platform,['collect','--run',r.run,'--archive',r.archive],r.env);
    assert.equal(collected.status,0,collected.stderr);
    // The collector keeps the one name, so the retained facts agree with the report.
    const usage=telemetry(platform,['read','--run',r.run,'--archive',r.archive],r.env).json().events.filter(e=>/usage|tool_return/.test(e.kind));
    assert.deepEqual([...new Set(usage.map(e=>e.model))],['claude-opus-5-5']);
    const out=telemetry(platform,['report','--run',r.run,'--archive',r.archive,'--rolling-days','7'],r.env);
    assert.equal(out.status,0,out.stderr);
    const task=out.json().tasks[0];
    for(const models of [task.summary.models,task.weekly.current.summary.models]){
      assert.deepEqual(Object.keys(models),['claude-opus-5-5']);
      const m=models['claude-opus-5-5'];
      assert.ok(m.native.records>0&&m.tool.records===1&&m.service.records===2,JSON.stringify(m));
      assert.equal(m.service.total,240);
    }
  });

  test(platform+': rows collected before the fix with the prefix still join their model in the report',t=>{
    // Measurements already retained, such as /root's suite-3, keep the prefixed name. The report groups by the same
    // name the collector now writes, so they join without any change to the retained originals. A hashed name stays.
    const dir=scratch(t),archive=path.join(dir,'archive'),task='a5-retained',at=new Date(Date.now()-HOUR).toISOString();
    const store=require(path.join(scripts(platform),'telemetry-store.cjs')),hashed=sha('private-model').slice(0,32);
    const row=(id,kind,model,extra)=>({id,kind,task,at,platform,version:'v',contract:'c',lane:'main',pkg:null,role:'executor',model,...extra});
    store.write(archive,task,()=>({checkpoint:{},events:[
      row('n1','native_usage','anthropic/claude-opus-5-5',{input:100,output:20,total:120}),
      row('s1','service_usage','claude-opus-5-5',{input:100,output:20,total:120}),
      row('t1','tool_return','anthropic/claude-opus-5-5',{bytes:4}),
      row('n2','native_usage',hashed,{input:1,output:1,total:2})]}));
    const out=telemetry(platform,['report','--archive',archive,'--task',task],{HOME:dir});
    assert.equal(out.status,0,out.stderr);
    const models=out.json().tasks[0].summary.models;
    assert.deepEqual(Object.keys(models).sort(),[hashed,'claude-opus-5-5'].sort());
    assert.deepEqual(['native','service','tool'].map(k=>models['claude-opus-5-5'][k].records),[1,1,1]);
  });

  test(platform+': a blank line in an append-only journal is no unreadable record and does not hold cleanup',t=>{
    // append() can leave a blank line when two writers end one torn tail. The facts reader skipped it, the usage
    // reader reported history_parse for the dispatch journal and parse for a proxy log, and parse held cleanup.
    const r=nativeRun(scratch(t),platform);
    const collected=telemetry(platform,['collect','--run',r.run,'--archive',r.archive],r.env);
    assert.equal(collected.status,0,collected.stderr);
    const issues=collected.json().issues||[];
    assert.ok(!issues.some(i=>i==='history_parse'||i.startsWith('parse:')),JSON.stringify(issues));
    const report=telemetry(platform,['report','--run',r.run,'--archive',r.archive],r.env).json();
    assert.ok(!JSON.stringify(report.issues).includes('parse'),JSON.stringify(report.issues));
    const verified=telemetry(platform,['verify','--run',r.run,'--archive',r.archive,'--before-cleanup'],r.env);
    assert.equal(verified.status,0,verified.stderr);
  });

  test(platform+': a cleanup check run with another HOME names the code once, how many, and where it looked',t=>{
    // With a HOME other than the collection's, every usage record missed its original and the refusal repeated
    // source_missing once per record (530 times, 8,010 characters on suite-3) without saying where it had looked.
    const dir=scratch(t),r=nativeRun(dir,platform),other=path.join(dir,'other-home');
    fs.mkdirSync(other);
    assert.equal(telemetry(platform,['collect','--run',r.run,'--archive',r.archive],r.env).status,0);
    const events=telemetry(platform,['read','--run',r.run,'--archive',r.archive],r.env).json().events;
    const lost=events.filter(e=>platform==='codex'?['native_usage','service_usage','tool_return'].includes(e.kind):['native_usage','tool_return'].includes(e.kind))
      .reduce((n,e)=>n+1+(e.previousSource?1:0),0);
    assert.ok(lost>=3);
    const refused=telemetry(platform,['verify','--run',r.run,'--archive',r.archive,'--before-cleanup'],{...r.env,HOME:other});
    assert.equal(refused.status,1);
    assert.equal(refused.stderr.match(/source_missing/g)?.length,1,refused.stderr);
    says(refused.stderr,['找不到原件 '+lost+' 筆（source_missing，例如 '+platform+':',
      platform==='codex'?path.join(other,'.codex','state_5.sqlite'):path.join(other,'.claude','projects'),
      'HOME 或量測設定','和採集時不同就找不到','處理後再執行 verify --before-cleanup']);
    // The refusal itself stands. Run again with the collection's HOME as the message says, and cleanup may go on.
    const again=telemetry(platform,['verify','--run',r.run,'--archive',r.archive,'--before-cleanup'],r.env);
    assert.equal(again.status,0,again.stderr);
    assert.equal(again.json().ok,true);
  });

  test(platform+': a refused repair says whether collected lines are gone or changed, and which lines',t=>{
    // Deleting a torn fragment as told shortens the file. When another collected line was edited too, the size alone
    // made the refusal say lines were deleted, so the person looked for missing lines that were never missing.
    const dir=scratch(t),run=path.join(dir,'run'),archive=path.join(dir,'archive'),base=Date.now()-HOUR;
    fs.mkdirSync(run);
    fs.writeFileSync(path.join(run,'binding.json'),line({workflowVersion:11,workflowRevision:4,platform,createdAt:new Date(base).toISOString(),
      projectRoot:'/project',supervisorId:'sup',executorId:'exec'}));
    const L=n=>line({at:new Date(base+n*1000).toISOString(),ready:[],blocked:[],inFlight:[{id:'P1'}],eligible:[],free:1,capacity:n});
    const torn='{"at":"'+new Date(base+3000).toISOString()+'","ready":[';
    const hist=path.join(run,'dispatch-history.jsonl'),collect=()=>telemetry(platform,['collect','--run',run,'--archive',archive],{HOME:dir});
    fs.writeFileSync(hist,L(1)+L(2));
    assert.equal(collect().status,0);
    fs.appendFileSync(hist,torn+L(4)+L(5));
    const listed=collect();
    assert.equal(listed.status,0,listed.stderr);
    assert.ok(listed.json().issues.includes('malformed:dispatch-history.jsonl'));
    // Line 3 repaired as told, and line 1, already collected, edited as well.
    fs.writeFileSync(hist,L(1).replace('"free":1','"free":0')+L(2)+L(4)+L(5));
    const refused=collect();
    assert.equal(refused.status,1);
    says(refused.stderr,['量測歷史原件摘要改變 dispatch-history.jsonl','已收進量測的第 1～2 行裡有行被改動或調換順序','只有量測列出的不完整行（第 3 行）可以刪改']);
    assert.ok(!refused.stderr.includes('截斷'),refused.stderr);
    // The way out the message gives. Line 1 goes back as collected, the repair of line 3 stays.
    fs.writeFileSync(hist,L(1)+L(2)+L(4)+L(5));
    assert.equal(collect().status,0);
    const events=telemetry(platform,['read','--run',run,'--archive',archive],{HOME:dir}).json().events;
    assert.deepEqual(events.filter(e=>e.kind==='dispatch').map(e=>e.capacity).sort((a,b)=>a-b),[1,2,4,5]);
    assert.ok(events.some(e=>e.kind==='source_repaired'));
    // Without listed lines nothing collected may change. A shorter line is an edit, a line that is gone is a cut.
    const kept=fs.readFileSync(hist,'utf8');
    fs.writeFileSync(hist,kept.replace(',"free":1',''));
    const shorter=collect();
    assert.equal(shorter.status,1);
    says(shorter.stderr,['已收進量測的第 1～4 行裡有行被改動或調換順序']);
    assert.ok(!shorter.stderr.includes('截斷'),shorter.stderr);
    fs.writeFileSync(hist,L(1)+L(4)+L(5));
    const cut=collect();
    assert.equal(cut.status,1);
    says(cut.stderr,['量測原始事件遭截斷 dispatch-history.jsonl，已收進量測的第 1～4 行裡有行被刪掉']);
    fs.writeFileSync(hist,kept);
    assert.equal(collect().status,0);
  });

  test(platform+': a ledger time written as text is named in full with the format it needs',async t=>{
    // The value was cut at 24 characters, so an ISO time lost its end and the sentence called it not a time. The
    // person could not tell the ledger wants milliseconds since 1970. The rest of the ledger is still used.
    const dir=scratch(t),policy=require(path.join(scripts(platform),'shared-account-quota.cjs'));
    const saved={file:process.env.LONG_TASK_CLAUDE_QUOTA_FILE,ocx:process.env.OPENCODEX_OCX_BIN};
    t.after(()=>{for(const [name,value] of [['LONG_TASK_CLAUDE_QUOTA_FILE',saved.file],['OPENCODEX_OCX_BIN',saved.ocx]])
      if(value===undefined)delete process.env[name];else process.env[name]=value;});
    process.env.LONG_TASK_CLAUDE_QUOTA_FILE=path.join(dir,'reading.json');process.env.OPENCODEX_OCX_BIN=path.join(dir,'no-ocx');
    fs.writeFileSync(process.env.LONG_TASK_CLAUDE_QUOTA_FILE,JSON.stringify({accounts:[]}));
    const ledger=path.join(dir,'stops.json'),pausedAt=new Date(Date.now()-60000).toISOString();
    // The round a watcher runs over one shared account below its line, with the watcher's hooks.
    const account={id:'a',provider:'anthropic',label:'共用 a',paused:false,autoSwitchThresholdOverride:70};
    const round=()=>policy.sharedCycle(ledger,0,async()=>({quota:{weeklyPercent:10,weeklyResetAt:Date.now()+6*86400000}}),()=>true,()=>0,Infinity,
      {inventory:()=>({anthropic:{accounts:[account]},openai:{accounts:[]}}),pauseState:()=>({shared:true,paused:false,revision:0,threshold:70}),
        inRotation:async()=>true});
    fs.writeFileSync(ledger,JSON.stringify({accounts:{a:{state:'paused',provider:'anthropic',pausedAt},b:{state:'Paused'}}}));
    const error=await round().then(()=>null,e=>e);
    assert.ok(error,'a damaged row is reported');
    says(error.message,['a 這一列的 pausedAt 要寫成毫秒數字（Date.now() 的格式），現在是 '+JSON.stringify(pausedAt),'另有 1 處也不對',
      '查完 1 個共用帳號']);
    const other=policy.readStops(ledger).problem.error.message;
    assert.ok(!other.includes('不是時間'),other);
    fs.writeFileSync(ledger,JSON.stringify({accounts:{b:{state:'Paused'}}}));
    says(policy.readStops(ledger).problem.error.message,['b 這一列的 state 要是 paused、managed、released 其中之一，現在是 "Paused"']);
    // The way out. With the time in milliseconds and a state the ledger knows, the next round reads the file cleanly.
    fs.writeFileSync(ledger,JSON.stringify({accounts:{a:{state:'paused',provider:'anthropic',pausedAt:Date.parse(pausedAt)}}}));
    assert.equal(policy.readStops(ledger).problem,undefined);
    const clean=await round();
    assert.ok(!clean.skipped&&Array.isArray(clean.actions));
  });
}

