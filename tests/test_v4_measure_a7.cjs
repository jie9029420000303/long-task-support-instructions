// A7 re-check, measurement (r5_measure A7 備註 2). Isolated fixtures only, and every step a person takes goes through the
// telemetry.cjs entry point both installations ship. Whether an original counts as missing or unreadable follows what
// opening the file met, whatever listed it.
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
const lacks=(text,parts)=>{for(const part of parts)assert.ok(!String(text).includes(part),'unexpected '+JSON.stringify(part)+' in: '+text);};
// Settings that move where the collector looks for native logs. Each call names its own HOME and archive.
const MOVES=['CODEX_HOME','CLAUDE_CONFIG_DIR','LT_CODEX_STATE_DB','LT_USAGE_LOG','LONG_TASK_TELEMETRY_DIR','LONG_TASK_HOME','NODE_TEST_CONTEXT'];
function telemetry(platform,args,env){
  const base={...process.env};for(const name of MOVES)delete base[name];
  const out=spawnSync(process.execPath,[path.join(scripts(platform),'telemetry.cjs'),...args],{encoding:'utf8',timeout:60000,env:{...base,...env}});
  const stderr=out.stderr.split('\n').filter(l=>l&&!/ExperimentalWarning|trace-warnings/.test(l)).join('\n');
  return {status:out.status,stderr,json:()=>JSON.parse(out.stdout)};
}
function scratch(t){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'measure-a7-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
// A V4 run whose native logs sit where the collector looks under HOME by default. The binding names the executor's
// transcript, which keeps it listed on Claude Code whether or not the file is there, as Codex's state database keeps it
// listed there. The executor's log holds usage and one tool return.
function nativeRun(dir,platform){
  const home=path.join(dir,'home'),run=path.join(dir,'run'),created=Date.now()-HOUR,at=n=>new Date(created+n*60000).toISOString();
  const logs=platform==='codex'?path.join(home,'.codex','sessions'):path.join(home,'.claude','projects','p'),exec=path.join(logs,'exec-a7.jsonl');
  fs.mkdirSync(run,{recursive:true});fs.mkdirSync(logs,{recursive:true});
  fs.writeFileSync(path.join(run,'binding.json'),line({workflowVersion:11,workflowRevision:4,platform,createdAt:at(0),projectRoot:'/project',
    supervisorId:'sup-a7',executorId:'exec-a7',executorLog:exec}));
  const proxy=path.join(home,'.opencodex','usage.jsonl');
  fs.mkdirSync(path.dirname(proxy),{recursive:true});
  fs.writeFileSync(proxy,line({conversationId:sha('exec-a7').slice(0,32),requestId:'r1',timestamp:created+5*60000,status:200,
    servedModel:'claude-opus-5-5',usage:{inputTokens:100,outputTokens:20}}));
  if(platform==='codex'){
    const db=new DatabaseSync(path.join(home,'.codex','state_5.sqlite'));
    db.exec('CREATE TABLE threads(id,rollout_path,created_at_ms,agent_path);CREATE TABLE thread_spawn_edges(parent_thread_id,child_thread_id)');
    for(const id of ['sup-a7','exec-a7'])db.prepare('INSERT INTO threads VALUES (?,?,?,?)').run(id,path.join(logs,id+'.jsonl'),created+1000,null);
    db.close();
    const count=(n,i,o)=>line({type:'event_msg',timestamp:at(n),payload:{type:'token_count',info:{total_token_usage:{
      input_tokens:i,output_tokens:o,cached_input_tokens:0,reasoning_output_tokens:0,total_tokens:i+o}}}});
    const turn=n=>line({type:'turn_context',timestamp:at(n),payload:{model:'claude-opus-5-5',turn_id:'t'+n}});
    fs.writeFileSync(path.join(logs,'sup-a7.jsonl'),turn(2)+count(3,50,10));
    fs.writeFileSync(exec,turn(4)+count(5,100,20)+
      line({type:'response_item',timestamp:at(6),payload:{type:'function_call_output',call_id:'c1',output:'done'}})+count(7,250,40));
  }else{
    const reply=(session,n,id)=>line({sessionId:session,type:'assistant',timestamp:at(n),requestId:'q-'+id,message:{id,
      model:'claude-opus-5-5',stop_reason:'end_turn',content:[],usage:{input_tokens:100,cache_read_input_tokens:0,
      cache_creation_input_tokens:0,output_tokens:20}}});
    fs.writeFileSync(path.join(logs,'sup-a7.jsonl'),reply('sup-a7',3,'m1'));
    fs.writeFileSync(exec,reply('exec-a7',5,'m2')+line({type:'user',timestamp:at(6),message:{content:[{type:'tool_result',tool_use_id:'c1',content:'done'}]}}));
  }
  // Claude Code has no default proxy log, a person points it at one.
  return {dir,home,run,exec,aside:path.join(dir,'aside.jsonl'),archive:path.join(dir,'archive'),
    env:{HOME:home,...(platform==='codex'?{}:{LT_USAGE_LOG:proxy})}};
}
const verify=(platform,r)=>telemetry(platform,['verify','--run',r.run,'--archive',r.archive,'--before-cleanup'],r.env);
const HOME_HINT=['HOME 或量測設定','和採集時不同就找不到'];

for(const platform of PLATFORMS){
  test(platform+': a transcript gone while still listed is not found, with the HOME reminder, and still holds cleanup',t=>{
    // Codex lists the transcript its state database names, so the cleanup check met a moved one as unreadable and said
    // 原件讀不到 with no HOME reminder, where Claude Code said 找不到原件. A transcript the binding names did the same on
    // Claude Code. The file not being there is what decides (r5_measure A7 備註 2).
    const r=nativeRun(scratch(t),platform);
    assert.equal(telemetry(platform,['collect','--run',r.run,'--archive',r.archive],r.env).status,0);
    const first=verify(platform,r);
    assert.equal(first.status,0,first.stderr);
    const events=telemetry(platform,['read','--run',r.run,'--archive',r.archive],r.env).json().events;
    // Counted as for an original no index lists, once for each record naming it, a previous line included.
    const lost=events.filter(e=>e.role==='executor'&&['native_usage','tool_return'].includes(e.kind)).reduce((n,e)=>n+1+(e.previousSource?1:0),0);
    assert.ok(lost>=2,String(lost));
    fs.renameSync(r.exec,r.aside);
    const refused=verify(platform,r);
    assert.equal(refused.status,1);
    says(refused.stderr,['找不到原件 '+lost+' 筆（source_missing，例如 '+platform+':',...HOME_HINT,'處理後再執行 verify --before-cleanup']);
    lacks(refused.stderr,['source_unreadable','原件讀不到','無法讀取']);
    // Moved back, it passes, read on from the position kept.
    fs.renameSync(r.aside,r.exec);
    const back=verify(platform,r);
    assert.equal(back.status,0,back.stderr);
  });

  test(platform+': a listed transcript gone before its first collection still holds cleanup, as not found',t=>{
    // The collector held cleanup here with 用量來源 … 無法讀取. A missing file is now left to the cleanup check, which opens
    // every listed original, also one no record names yet, so the refusal stands and says where it looked.
    const r=nativeRun(scratch(t),platform);
    fs.renameSync(r.exec,r.aside);
    const collected=telemetry(platform,['collect','--run',r.run,'--archive',r.archive],r.env);
    assert.equal(collected.status,0,collected.stderr);
    // Collection names it the way it names a transcript no index lists, and holds nothing by itself.
    const issues=collected.json().issues||[];
    assert.ok(!issues.some(i=>i.startsWith('unreadable:')),JSON.stringify(issues));
    assert.ok(issues.some(i=>i.startsWith('missing_transcript:')),JSON.stringify(issues));
    const refused=verify(platform,r);
    assert.equal(refused.status,1);
    says(refused.stderr,['找不到原件 1 筆（source_missing，例如 '+platform+':',...HOME_HINT]);
    lacks(refused.stderr,['source_unreadable','無法讀取']);
    fs.renameSync(r.aside,r.exec);
    const back=verify(platform,r);
    assert.equal(back.status,0,back.stderr);
  });

  test(platform+': a transcript that cannot be opened for another reason stays unreadable, without the HOME reminder, and holds cleanup',
    {skip:process.getuid?.()===0&&'root opens a file without permissions'},t=>{
    // Only a file that is not there is missing. One there but closed to this user is a different repair, and the HOME
    // reminder would send a person to the wrong settings.
    const r=nativeRun(scratch(t),platform);
    assert.equal(telemetry(platform,['collect','--run',r.run,'--archive',r.archive],r.env).status,0);
    fs.chmodSync(r.exec,0o000);
    t.after(()=>fs.existsSync(r.exec)&&fs.chmodSync(r.exec,0o644));
    const refused=verify(platform,r);
    assert.equal(refused.status,1);
    says(refused.stderr,['原件讀不到 1 筆（source_unreadable，例如 '+platform+':','用量來源 '+platform+':']);
    lacks(refused.stderr,['source_missing',...HOME_HINT]);
    fs.chmodSync(r.exec,0o644);
    const back=verify(platform,r);
    assert.equal(back.status,0,back.stderr);
  });
}

