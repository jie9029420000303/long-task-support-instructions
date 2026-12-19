// Group 24 (R8M-1), approved by Jay on 2026-12-19 for both platforms (丙B，兩平台一起改). A conversation whose transcript
// the program cannot find from the start holds cleanup, the same as an original that went missing. Cleanup goes on once
// the transcript is found and collected again, or once the supervisor records that the conversation never had one and
// why. The report and the monitoring center name what is missing and mark their totals incomplete. A transcript at a
// known place that is gone holds cleanup as before. Isolated fixtures only, each step through telemetry.cjs.
'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process'),{DatabaseSync}=require('node:sqlite');
const ROOTS={codex:'codex/.agents/skills/long-task-supervisor/scripts','claude-code':'claude-code/.claude/skills/long-task-supervisor/scripts'};
const scripts=platform=>path.resolve(__dirname,'..',ROOTS[platform]);
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
// The conversation code (對話代碼) the archive keeps instead of the conversation's id.
const code=id=>sha(id).slice(0,32);
const line=o=>JSON.stringify(o)+'\n';
const HOUR=3600000;
const says=(text,parts)=>{for(const part of parts)assert.ok(String(text).includes(part),'missing '+JSON.stringify(part)+' in: '+text);};
const lacks=(text,parts)=>{for(const part of parts)assert.ok(!String(text).includes(part),'unexpected '+JSON.stringify(part)+' in: '+text);};
// Settings that move where the collector looks, or who the caller is. Each call names its own.
const MOVES=['CODEX_HOME','CLAUDE_CONFIG_DIR','LT_CODEX_STATE_DB','LT_USAGE_LOG','LONG_TASK_TELEMETRY_DIR','LONG_TASK_HOME','NODE_TEST_CONTEXT',
  'CODEX_THREAD_ID','CLAUDE_SESSION_ID'];
const HOME_HINT=['HOME 或量測設定','和採集時不同就找不到'];
const SUP='sup-24',EXEC='exec-24',REASON='這個對話在另一台電腦執行，本機從來沒有它的紀錄檔';
const files=dir=>fs.readdirSync(dir,{recursive:true}).map(f=>path.join(dir,f)).filter(f=>fs.statSync(f).isFile());

function fixture(t,platform){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'missing-transcripts-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const home=path.join(dir,'home'),run=path.join(dir,'run'),archive=path.join(dir,'archive'),created=Date.now()-HOUR;
  const at=n=>new Date(created+n*60000).toISOString();
  const sessions=path.join(home,'.codex','sessions'),db=path.join(home,'.codex','state_5.sqlite'),projects=path.join(home,'.claude','projects');
  fs.mkdirSync(run,{recursive:true});
  const contract={criteria:[{id:'A',requirement:'A',verify:'A'}]};
  fs.writeFileSync(path.join(run,'contract.json'),JSON.stringify(contract));
  const binding={workflowVersion:11,workflowRevision:4,platform,createdAt:at(0),projectRoot:'/project',supervisorId:SUP,executorId:EXEC,
    contractSha256:sha(JSON.stringify(contract))};
  const bind=extra=>fs.writeFileSync(path.join(run,'binding.json'),line({...binding,...extra}));
  bind({});
  function cli(args,caller){
    const base={...process.env};for(const name of MOVES)delete base[name];
    const who=caller?{[platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID']:caller}:{};
    const out=spawnSync(process.execPath,[path.join(scripts(platform),'telemetry.cjs'),...args,'--archive',archive],
      {encoding:'utf8',timeout:60000,env:{...base,HOME:home,...who}});
    const stderr=out.stderr.split('\n').filter(l=>l&&!/ExperimentalWarning|trace-warnings/.test(l)).join('\n');
    return {status:out.status,stderr,json:()=>JSON.parse(out.stdout)};
  }
  // One usage receipt of 120 tokens, where this platform's collector looks for the conversation's transcript.
  function transcript(id,n,folder='p'){
    if(platform==='codex'){
      fs.mkdirSync(sessions,{recursive:true});
      const file=path.join(sessions,id+'.jsonl');
      fs.writeFileSync(file,line({type:'turn_context',timestamp:at(n),payload:{model:'claude-opus-5-5',turn_id:'t'+n}})+
        line({type:'event_msg',timestamp:at(n+1),payload:{type:'token_count',info:{total_token_usage:{input_tokens:100,output_tokens:20,
          cached_input_tokens:0,reasoning_output_tokens:0,total_tokens:120}}}}));
      return file;
    }
    const file=path.join(projects,folder,id+'.jsonl');
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,line({sessionId:id,type:'assistant',timestamp:at(n),requestId:'q-'+id,message:{id:'m-'+id,model:'claude-opus-5-5',
      stop_reason:'end_turn',content:[],usage:{input_tokens:100,cache_read_input_tokens:0,cache_creation_input_tokens:0,output_tokens:20}}}));
    return file;
  }
  // Codex finds a conversation's transcript through its state database, Claude Code under projects.
  function index(ids,edges=[]){
    fs.mkdirSync(path.dirname(db),{recursive:true});
    fs.rmSync(db,{force:true});
    const store=new DatabaseSync(db);
    store.exec('CREATE TABLE threads(id,rollout_path,created_at_ms,agent_path);CREATE TABLE thread_spawn_edges(parent_thread_id,child_thread_id)');
    for(const id of ids)store.prepare('INSERT INTO threads VALUES (?,?,?,?)').run(id,path.join(sessions,id+'.jsonl'),created+1000,null);
    for(const [parent,child] of edges)store.prepare('INSERT INTO thread_spawn_edges VALUES (?,?)').run(parent,child);
    store.close();
  }
  const verify=()=>cli(['verify','--run',run,'--before-cleanup']);
  const absent=(thread,reason,caller=SUP)=>cli(['absent','--run',run,...(thread==null?[]:['--thread',thread]),...(reason==null?[]:['--reason',reason])],caller);
  const report=(extra=[])=>{const out=cli(['report','--run',run,...extra]);assert.equal(out.status,0,out.stderr);return out.json().tasks[0];};
  return {dir,home,run,archive,db,projects,sessions,cli,transcript,index,bind,verify,absent,report};
}
// Where each platform looked for the executor's transcript when nothing told it where the file is.
const looked=(platform,f)=>platform==='codex'?'程式在 Codex 狀態資料庫 '+f.db+' 查紀錄檔位置，資料庫裡沒有這個對話的紀錄檔位置':
  '程式找過 '+path.join(f.projects,'*',EXEC+'.jsonl')+'，沒有這個檔';
const why=platform=>platform==='codex'?'not_indexed':'not_found';
// Only the supervisor's transcript is where the program looks.
function supervisorOnly(t,platform){
  const f=fixture(t,platform);
  f.transcript(SUP,2);
  if(platform==='codex')f.index([SUP]);
  return f;
}
const KEYS=['LONG_TASK_TELEMETRY_DIR','LONG_TASK_HOME','HOME','NODE_TEST_CONTEXT'];
function withEnv(values,body){
  const saved=Object.fromEntries(KEYS.map(k=>[k,process.env[k]]));
  try{
    for(const k of KEYS){if(values[k]==null)delete process.env[k];else process.env[k]=values[k];}
    return body();
  }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
}

for(const platform of Object.keys(ROOTS)){
  test(platform+': a conversation whose transcript cannot be found from the start holds cleanup, and passes once found and collected again',t=>{
    const f=supervisorOnly(t,platform);
    const collected=f.cli(['collect','--run',f.run]);
    assert.equal(collected.status,0,collected.stderr);
    assert.ok(collected.json().issues.includes('missing_transcript:'+code(EXEC)),JSON.stringify(collected.json().issues));
    // Until 2026-12-19 this exited 0 and counted the executor's conversation as zero.
    const refused=f.verify();
    assert.equal(refused.status,1);
    says(refused.stderr,['量測來源或重算未核實，保留原工作目錄','找不到紀錄檔的對話 1 個（transcript_missing），這些對話的用量沒有收進量測',
      'main 線的執行對話（對話 '+EXEC+'，對話代碼 '+code(EXEC)+'），'+looked(platform,f),...HOME_HINT,
      '由監督用 node telemetry.cjs absent --run RUN --thread 對話識別 --reason 原因 登記','處理後再執行 verify --before-cleanup']);
    lacks(refused.stderr,['監督對話（','source_missing','原生用量原件未核實']);
    // Before it is found, the report names the conversation and marks the totals incomplete.
    const before=f.report();
    assert.deepEqual(before.missingTranscripts,[{thread:code(EXEC),role:'executor',lane:'main',why:why(platform),registered:null}]);
    assert.equal(before.summary.usage.native.missing.transcripts,1);
    assert.equal(before.summary.usage.tool.missing.transcripts,1);
    assert.equal(before.summary.usage.native.total,120);
    // Found again: the next check collects it and cleanup goes on. The report no longer lists it.
    f.transcript(EXEC,4);
    if(platform==='codex')f.index([SUP,EXEC]);
    const passed=f.verify();
    assert.equal(passed.status,0,passed.stderr);
    assert.deepEqual(passed.json().native.missing,[]);
    const after=f.report();
    assert.deepEqual(after.missingTranscripts,[]);
    assert.equal(after.summary.usage.native.missing.transcripts,undefined);
    assert.equal(after.summary.usage.native.total,240);
  });

  test(platform+': the supervisor records that a conversation never had a transcript, cleanup goes on, and the report still names it',t=>{
    const f=supervisorOnly(t,platform);
    assert.equal(f.verify().status,1);
    // A registration needs both an identity and a reason in plain words.
    for(const [thread,reason] of [[EXEC,null],[null,REASON],[EXEC,'  ']]){
      const out=f.absent(thread,reason);
      assert.equal(out.status,1);
      says(out.stderr,['請用 --thread 寫清理前核對列出的對話或對話代碼，用 --reason 寫這個對話為什麼本來就沒有紀錄檔']);
    }
    for(const reason of ['紀錄在 /Users/someone/exec.jsonl','見 https://example.com/x','寄給 a@b.c 確認']){
      const out=f.absent(EXEC,reason);
      assert.equal(out.status,1);
      says(out.stderr,['--reason 只寫白話原因，不放網址、絕對路徑、帳號或密鑰']);
    }
    // Only the supervisor records it, and only for a conversation on the current list.
    const executor=f.absent(EXEC,REASON,EXEC);
    assert.equal(executor.status,1);
    says(executor.stderr,['找不到紀錄檔的對話只限監督對話登記']);
    const found=f.absent(SUP,REASON);
    assert.equal(found.status,1);
    says(found.stderr,['對話 '+SUP+' 不在找不到紀錄檔的清單上，清單上的對話代碼是 '+code(EXEC)]);
    assert.equal(f.cli(['read','--run',f.run]).json().events.filter(e=>e.kind==='transcript_absent').length,0);
    const first=f.absent(EXEC,REASON);
    assert.equal(first.status,0,first.stderr);
    const done=first.json();
    assert.equal(done.added,1);
    assert.deepEqual({...done.registered,at:undefined},{thread:code(EXEC),role:'executor',lane:'main',why:why(platform),reason:REASON,at:undefined});
    // The same record again, here by its conversation code, adds nothing. Another reason is refused.
    const again=f.absent(code(EXEC),REASON);
    assert.equal(again.status,0,again.stderr);
    assert.equal(again.json().added,0);
    const other=f.absent(EXEC,'另一個原因');
    assert.equal(other.status,1);
    says(other.stderr,['這個對話已在 '+done.registered.at+' 登記過，原因是「'+REASON+'」，同一個對話只記一筆']);
    const records=f.cli(['read','--run',f.run]).json().events.filter(e=>e.kind==='transcript_absent');
    assert.equal(records.length,1);
    // Registered, cleanup goes on, and the check says which conversation it let through.
    const passed=f.verify();
    assert.equal(passed.status,0,passed.stderr);
    assert.deepEqual(passed.json().native.missing,[{thread:code(EXEC),role:'executor',lane:'main',why:why(platform),registered:true}]);
    // The report still lists it with its reason, and every task-wide or weekly total says it lacks one conversation.
    const view=f.report(['--rolling-days','7']);
    assert.deepEqual(view.missingTranscripts,[{thread:code(EXEC),role:'executor',lane:'main',why:why(platform),
      registered:{reason:REASON,at:done.registered.at}}]);
    for(const s of [view.summary,view.weekly.current.summary,view.weekly.previous.summary,...view.versions.map(v=>v.summary)])
      for(const name of ['native','tool'])assert.equal(s.usage[name].missing.transcripts,1,name);
    assert.equal(view.summary.usage.native.total,120);
    assert.equal(view.summary.usage.service.missing.transcripts,undefined);
    // The record sits in the measurement archive, none of it in the task folder, and outlives the folder.
    for(const file of files(f.run))lacks(fs.readFileSync(file,'utf8'),[REASON]);
    assert.ok(files(f.archive).some(file=>file.endsWith('.json')&&fs.readFileSync(file,'utf8').includes(REASON)));
    fs.rmSync(f.run,{recursive:true});
    const kept=f.cli(['report','--task',records[0].task]);
    assert.equal(kept.status,0,kept.stderr);
    assert.deepEqual(kept.json().tasks[0].missingTranscripts.map(m=>[m.thread,m.registered?.reason]),[[code(EXEC),REASON]]);
  });

  test(platform+': a conversation still unregistered keeps holding cleanup, and the monitoring center marks its total incomplete until all are found',t=>{
    const f=fixture(t,platform);
    // Neither transcript is where the program looks. On Codex the state database itself is missing.
    const collected=f.cli(['collect','--run',f.run]);
    assert.equal(collected.status,0,collected.stderr);
    if(platform==='codex')assert.ok(collected.json().issues.includes('codex_index_unavailable'));
    assert.equal(f.absent(EXEC,REASON).status,0);
    const refused=f.verify();
    assert.equal(refused.status,1);
    says(refused.stderr,['找不到紀錄檔的對話 1 個（transcript_missing）','監督對話（對話 '+SUP+'，對話代碼 '+code(SUP)+'），',...HOME_HINT]);
    lacks(refused.stderr,['main 線的執行對話']);
    if(platform==='codex')says(refused.stderr,['程式要從 Codex 狀態資料庫 '+f.db+' 查紀錄檔位置，這個資料庫讀不到，這個對話開的子代理也因此列不出來']);
    const view=f.report();
    assert.deepEqual(view.missingTranscripts.map(m=>[m.role,m.registered?.reason??null]).sort(),[['executor',REASON],['supervisor',null]]);
    assert.equal(view.summary.usage.native.missing.transcripts,2);
    const center=require(path.join(scripts(platform),'dashboard-center.cjs')).center([f.run]);
    const shown=()=>withEnv({LONG_TASK_TELEMETRY_DIR:f.archive,HOME:f.home},()=>Object.values(center.snapshot().updated)[0]);
    assert.deepEqual(shown().transcripts,{missing:2,registered:1});
    // Both found: the next collection drops them and the same monitoring center shows the total as complete.
    f.transcript(SUP,2);f.transcript(EXEC,4);
    if(platform==='codex')f.index([SUP,EXEC]);
    assert.equal(f.verify().status,0);
    const later=shown();
    assert.equal(later.transcripts,null);
    assert.equal(later.totals.native_usage,240);
    assert.deepEqual(f.report().missingTranscripts,[]);
  });

  test(platform+': a transcript at a known place that is gone still holds cleanup as before, and cannot be registered away',t=>{
    const f=supervisorOnly(t,platform);
    // Codex: the database names the executor's transcript. Claude Code: the binding does. The file was never there.
    const file=platform==='codex'?path.join(f.sessions,EXEC+'.jsonl'):path.join(f.projects,'p',EXEC+'.jsonl');
    if(platform==='codex')f.index([SUP,EXEC]);else f.bind({executorLog:file});
    const refused=f.verify();
    assert.equal(refused.status,1);
    says(refused.stderr,['原生用量原件未核實，找不到原件 1 筆（source_missing，例如 '+platform+':',
      '找原件，'+HOME_HINT[0],HOME_HINT[1],'處理後再執行 verify --before-cleanup']);
    lacks(refused.stderr,['transcript_missing','找不到紀錄檔的對話','absent']);
    const registration=f.absent(EXEC,REASON);
    assert.equal(registration.status,1);
    says(registration.stderr,['不在找不到紀錄檔的清單上，清單目前是空的','只有程式從頭就找不到紀錄檔的對話可以登記']);
    assert.deepEqual(f.report().missingTranscripts,[]);
    f.transcript(EXEC,4);
    assert.equal(f.verify().status,0);
  });
}

test('codex: without the state database every conversation is named with the database it could not read, and a subagent it lists is named too',t=>{
  const f=fixture(t,'codex');
  f.transcript(SUP,2);f.transcript(EXEC,4);
  const refused=f.verify();
  assert.equal(refused.status,1);
  says(refused.stderr,['找不到紀錄檔的對話 2 個（transcript_missing）','監督對話（對話 '+SUP,'main 線的執行對話（對話 '+EXEC,
    '程式要從 Codex 狀態資料庫 '+f.db+' 查紀錄檔位置，這個資料庫讀不到',...HOME_HINT]);
  // The database back, with a subagent of the executor that it lists without a transcript location.
  f.index([SUP,EXEC],[[EXEC,'child-24']]);
  const child=f.verify();
  assert.equal(child.status,1);
  says(child.stderr,['找不到紀錄檔的對話 1 個','main 線的子代理（對話 child-24，對話代碼 '+code('child-24')+'），程式在 Codex 狀態資料庫 '+f.db]);
  assert.deepEqual(f.report().missingTranscripts,[{thread:code('child-24'),role:'worker',lane:'main',why:'not_indexed',registered:null}]);
  assert.equal(f.absent('child-24',REASON).status,0);
  assert.equal(f.verify().status,0);
});

test('claude-code: two transcripts by the conversation\'s name, a binding path with another name and an id unfit for a file name each hold cleanup',t=>{
  const f=supervisorOnly(t,'claude-code');
  f.transcript(EXEC,4,'p');
  const second=f.transcript(EXEC,6,'q');
  const several=f.verify();
  assert.equal(several.status,1);
  says(several.stderr,['找不到紀錄檔的對話 1 個','main 線的執行對話（對話 '+EXEC+'，對話代碼 '+code(EXEC)+'），程式找到 2 份同名紀錄檔（'+
    path.join(f.projects,'p',EXEC+'.jsonl')+'、'+second+'），無法判斷是哪一份，移走不屬於這個對話的那份']);
  assert.equal(f.report().missingTranscripts[0].why,'several');
  fs.rmSync(second);
  assert.equal(f.verify().status,0);
  // A binding that names a file of another name.
  const named=path.join(f.projects,'p','other.jsonl');
  fs.copyFileSync(path.join(f.projects,'p',EXEC+'.jsonl'),named);
  f.bind({executorLog:named});
  const renamed=f.verify();
  assert.equal(renamed.status,1);
  says(renamed.stderr,['binding 指定的紀錄檔 '+named+' 檔名和對話識別不符']);
  // An id with a character a file name cannot hold is never looked up. A fresh task, since records already collected for
  // another executor would hold cleanup as originals no longer listed.
  const g=supervisorOnly(t,'claude-code');
  g.bind({executorId:'exec/24'});
  const odd=g.verify();
  assert.equal(odd.status,1);
  says(odd.stderr,['main 線的執行對話（對話 exec/24，對話代碼 '+code('exec/24')+'），對話識別含有不能當檔名的字元，程式沒有去找']);
  assert.equal(g.absent('exec/24',REASON).status,0);
  const passed=g.verify();
  assert.equal(passed.status,0,passed.stderr);
});

