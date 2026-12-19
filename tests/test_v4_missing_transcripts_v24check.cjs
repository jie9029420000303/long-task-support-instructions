// Independent check of group 24 (R8M-1), written by the adversarial reviewer on 2026-12-19. Each case is what Jay's
// approved flow chart asks for: a conversation whose transcript the program cannot find from the start holds cleanup
// with exit 1 and names the conversation, where the program looked and the HOME reminder; finding it again lets cleanup
// go on; only the supervisor records one that never had a transcript; a registration in another measurement archive
// never lets cleanup through; old tasks are untouched. Isolated temp folders only, no real archive or home.
// Taken into the worktree with the fixes of 2026-12-19 (V24-4). A transcript gone after its usage was collected now has
// its record refused, so that case expects the refusal and both codes still holding (V24-1).
// The step to record a conversation as never having a transcript is named only when one listed can be recorded, so the
// several and log_name cases expect it left out, each naming its own step instead (V24-11).
'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process'),{DatabaseSync}=require('node:sqlite');
const ROOTS={codex:'codex/.agents/skills/long-task-supervisor/scripts','claude-code':'claude-code/.claude/skills/long-task-supervisor/scripts'};
const scripts=platform=>path.resolve(__dirname,'..',ROOTS[platform]);
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const code=id=>sha(id).slice(0,32);
const line=o=>JSON.stringify(o)+'\n';
const HOUR=3600000;
const CLEAR=['CODEX_HOME','CLAUDE_CONFIG_DIR','LT_CODEX_STATE_DB','LT_USAGE_LOG','LONG_TASK_TELEMETRY_DIR','LONG_TASK_HOME','LONG_TASK_TEMP_ROOT',
  'NODE_TEST_CONTEXT','CODEX_THREAD_ID','CLAUDE_SESSION_ID','CODEX_SESSION_ID','CODEX_TURN_ID'];
const HOME_HINT=['HOME 或量測設定（CODEX_HOME、CLAUDE_CONFIG_DIR、LT_CODEX_STATE_DB','和採集時不同就找不到，改用採集時的設定再核對'];
const SUP='sup-v24',EXEC='exec-v24',TOOL='tool-v24',LANE='lane-exec-v24',REASON='這個對話在另一台電腦執行，本機沒有紀錄檔';
const says=(text,parts)=>{for(const p of parts)assert.ok(String(text).includes(p),'missing '+JSON.stringify(p)+' in: '+text);};
const lacks=(text,parts)=>{for(const p of parts)assert.ok(!String(text).includes(p),'unexpected '+JSON.stringify(p)+' in: '+text);};

function fixture(t,platform,extra={}){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v24check-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const home=path.join(dir,'home'),run=path.join(dir,'run'),archive=path.join(dir,'archive'),created=Date.now()-HOUR;
  const at=n=>new Date(created+n*60000).toISOString();
  const sessions=path.join(home,'.codex','sessions'),db=path.join(home,'.codex','state_5.sqlite'),projects=path.join(home,'.claude','projects');
  fs.mkdirSync(run,{recursive:true});fs.mkdirSync(home,{recursive:true});
  const contract={criteria:[{id:'A',requirement:'A',verify:'A'}]};
  fs.writeFileSync(path.join(run,'contract.json'),JSON.stringify(contract));
  const base={workflowVersion:11,workflowRevision:4,platform,createdAt:at(0),projectRoot:'/project',supervisorId:SUP,executorId:EXEC,
    contractSha256:sha(JSON.stringify(contract)),...extra};
  const bind=more=>fs.writeFileSync(path.join(run,'binding.json'),line({...base,...more}));
  bind({});
  // archive: false runs without --archive, so the environment decides where the measurements go.
  function cli(args,{caller,env={},archive:where=archive}={}){
    const e={...process.env};for(const k of CLEAR)delete e[k];
    const who=caller?{[platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID']:caller}:{};
    const out=spawnSync(process.execPath,[path.join(scripts(platform),'telemetry.cjs'),...args,...(where?['--archive',where]:[])],
      {encoding:'utf8',timeout:60000,env:{...e,HOME:home,LONG_TASK_NOTIFY_DISABLE:'1',...who,...env}});
    return {status:out.status,stderr:out.stderr,stdout:out.stdout,json:()=>JSON.parse(out.stdout)};
  }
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
    fs.writeFileSync(file,line({sessionId:id,type:'assistant',timestamp:at(n),requestId:'q-'+id+n,message:{id:'m-'+id+n,model:'claude-opus-5-5',
      stop_reason:'end_turn',content:[],usage:{input_tokens:100,cache_read_input_tokens:0,cache_creation_input_tokens:0,output_tokens:20}}}));
    return file;
  }
  function index(ids,edges=[]){
    fs.mkdirSync(path.dirname(db),{recursive:true});
    fs.rmSync(db,{force:true});
    const s=new DatabaseSync(db);
    s.exec('CREATE TABLE threads(id,rollout_path,created_at_ms,agent_path);CREATE TABLE thread_spawn_edges(parent_thread_id,child_thread_id)');
    for(const id of ids)s.prepare('INSERT INTO threads VALUES (?,?,?,?)').run(id,path.join(sessions,id+'.jsonl'),created+1000,null);
    for(const [p,c] of edges)s.prepare('INSERT INTO thread_spawn_edges VALUES (?,?)').run(p,c);
    s.close();
  }
  // Both platforms: the conversation's transcript where the collector finds it.
  const found=ids=>{for(const id of ids)transcript(id,2);if(platform==='codex')index(ids);};
  const verify=(o={})=>cli(['verify','--run',run,'--before-cleanup'],o);
  const absent=(thread,reason,o={})=>cli(['absent','--run',run,'--thread',thread,'--reason',reason],{caller:SUP,...o});
  const report=(o={})=>{const out=cli(['report','--run',run],o);assert.equal(out.status,0,out.stderr);return out.json().tasks[0];};
  return {dir,home,run,archive,db,projects,sessions,cli,transcript,index,found,bind,verify,absent,report};
}

// The six ways the program knows a conversation yet cannot find its transcript, as the implementation report lists them.
// Each holds cleanup with exit 1, names the conversation by id and code, where the program looked and the HOME reminder.
const SIX=[
  ['codex','index_unavailable',f=>{f.transcript(SUP,2);f.transcript(EXEC,4);},
    f=>['程式要從 Codex 狀態資料庫 '+f.db+' 查紀錄檔位置，這個資料庫讀不到，這個對話開的子代理也因此列不出來'],f=>f.index([SUP,EXEC]),2],
  ['codex','not_indexed',f=>{f.transcript(SUP,2);f.transcript(EXEC,4);f.index([SUP]);},
    f=>['程式在 Codex 狀態資料庫 '+f.db+' 查紀錄檔位置，資料庫裡沒有這個對話的紀錄檔位置'],f=>f.index([SUP,EXEC]),1],
  ['claude-code','not_found',f=>{f.transcript(SUP,2);},
    f=>['程式找過 '+path.join(f.projects,'*',EXEC+'.jsonl')+'，沒有這個檔'],f=>f.transcript(EXEC,4),1],
  ['claude-code','several',f=>{f.transcript(SUP,2);f.transcript(EXEC,4,'p');f.transcript(EXEC,5,'q');},
    f=>['程式找到 2 份同名紀錄檔（'+path.join(f.projects,'p',EXEC+'.jsonl')+'、'+path.join(f.projects,'q',EXEC+'.jsonl')+'）'],
    f=>fs.rmSync(path.join(f.projects,'q',EXEC+'.jsonl')),1],
  ['claude-code','log_name',f=>{f.transcript(SUP,2);const p=f.transcript(EXEC,4);const o=path.join(path.dirname(p),'renamed.jsonl');fs.renameSync(p,o);f.bind({executorLog:o});},
    f=>['binding 指定的紀錄檔 '+path.join(f.projects,'p','renamed.jsonl')+' 檔名和對話識別不符'],
    f=>{fs.renameSync(path.join(f.projects,'p','renamed.jsonl'),path.join(f.projects,'p',EXEC+'.jsonl'));f.bind({executorLog:path.join(f.projects,'p',EXEC+'.jsonl')});},1],
];
for(const [platform,why,setup,where,fix,count] of SIX){
  test(platform+' '+why+': cleanup is held with exit 1, the conversation, where the program looked and the HOME reminder, and passes once found',t=>{
    const f=fixture(t,platform);
    setup(f);
    const held=f.verify();
    assert.equal(held.status,1,held.stdout);
    says(held.stderr,['量測來源或重算未核實，保留原工作目錄','找不到紀錄檔的對話 '+count+' 個（transcript_missing），這些對話的用量沒有收進量測',
      'main 線的執行對話（對話 '+EXEC+'，對話代碼 '+code(EXEC)+'），',...where(f),...HOME_HINT,'處理後再執行 verify --before-cleanup']);
    // Two files by its name or a binding path show the program can find a transcript, so no record step is named (V24-11).
    (['several','log_name'].includes(why)?lacks:says)(held.stderr,['確定這個對話本來就沒有紀錄檔時','node telemetry.cjs absent --run RUN --thread 對話識別 --reason 原因']);
    const listed=f.report().missingTranscripts;
    assert.ok(listed.some(m=>m.thread===code(EXEC)&&m.why===why&&m.registered===null),JSON.stringify(listed));
    // Nothing of the path or the conversation's own id is kept with the report.
    lacks(JSON.stringify(listed),[EXEC,f.home]);
    fix(f);
    const passed=f.verify();
    assert.equal(passed.status,0,passed.stderr);
    assert.deepEqual(f.report().missingTranscripts,[]);
  });
}
test('claude-code bad_id: an id unfit for a file name holds cleanup without a lookup, with the HOME reminder, and a registration lets it pass',t=>{
  const f=fixture(t,'claude-code',{executorId:'exec.v24'});
  f.transcript(SUP,2);
  const held=f.verify();
  assert.equal(held.status,1);
  says(held.stderr,['main 線的執行對話（對話 exec.v24，對話代碼 '+code('exec.v24')+'），對話識別含有不能當檔名的字元，程式沒有去找',...HOME_HINT]);
  assert.equal(f.absent('exec.v24',REASON).status,0);
  assert.equal(f.verify().status,0);
});

for(const platform of Object.keys(ROOTS)){
  test(platform+': only the supervisor or its tool session records, a process with no caller or another platform\'s caller is refused',t=>{
    const f=fixture(t,platform,{toolSessionId:TOOL});
    f.found([SUP,TOOL]);
    // A second lane whose executor is known, so its id is a real caller of this task.
    fs.mkdirSync(path.join(f.run,'lanes','b'),{recursive:true});
    fs.writeFileSync(path.join(f.run,'lanes','b','binding.json'),line({executorId:LANE}));
    for(const [who,env] of [[null,{}],[EXEC,{}],[LANE,{}],[null,{[platform==='codex'?'CLAUDE_SESSION_ID':'CODEX_THREAD_ID']:SUP}]]){
      const out=f.cli(['absent','--run',f.run,'--thread',EXEC,'--reason',REASON],{caller:who,env});
      assert.equal(out.status,1,JSON.stringify([who,env]));
      says(out.stderr,['找不到紀錄檔的對話只限監督對話登記']);
    }
    assert.equal(f.cli(['read','--run',f.run]).json().events.filter(e=>e.kind==='transcript_absent').length,0);
    const tool=f.absent(EXEC,REASON,{caller:TOOL});
    assert.equal(tool.status,0,tool.stderr);
    // The second lane's executor still has no transcript, so cleanup stays held for it alone.
    const held=f.verify();
    assert.equal(held.status,1);
    says(held.stderr,['b 線的執行對話（對話 '+LANE+'，對話代碼 '+code(LANE)+'）']);
    lacks(held.stderr,['main 線的執行對話']);
  });

  test(platform+': an old task is untouched, and a registration names only new tasks',t=>{
    const f=fixture(t,platform,{workflowRevision:3});
    f.transcript(SUP,2);
    const out=f.absent(EXEC,REASON);
    assert.equal(out.status,1);
    says(out.stderr,['登記找不到紀錄檔的對話只適用新版任務']);
    const check=f.verify();
    assert.equal(check.status,0,check.stderr);
    assert.deepEqual(check.json(),{skipped:true});
    assert.equal(fs.existsSync(f.archive),false);
  });

  test(platform+': a registration kept in another measurement archive never lets cleanup through',t=>{
    const f=fixture(t,platform);
    f.found([SUP]);
    const other=path.join(f.dir,'other-archive');
    // --archive A for the registration, --archive B for the check.
    assert.equal(f.absent(EXEC,REASON,{archive:other}).status,0);
    const held=f.verify();
    assert.equal(held.status,1);
    says(held.stderr,['找不到紀錄檔的對話 1 個（transcript_missing）']);
    assert.equal(f.verify({archive:other}).status,0);
    // LONG_TASK_TELEMETRY_DIR names the same place as --archive.
    assert.equal(f.verify({archive:false,env:{LONG_TASK_TELEMETRY_DIR:other}}).status,0);
    // A run outside the temp root takes LONG_TASK_HOME/telemetry/v4. Each home is its own archive.
    const tempRoot=path.join(f.dir,'temp-root');fs.mkdirSync(tempRoot);
    const h1=path.join(f.dir,'lth-1'),h2=path.join(f.dir,'lth-2');
    const real=h=>({archive:false,env:{LONG_TASK_TEMP_ROOT:tempRoot,LONG_TASK_HOME:h}});
    assert.equal(f.absent(EXEC,REASON,real(h1)).status,0);
    assert.ok(fs.existsSync(path.join(h1,'telemetry','v4','telemetry-v4.sqlite')));
    const elsewhere=f.verify(real(h2));
    assert.equal(elsewhere.status,1);
    says(elsewhere.stderr,['找不到紀錄檔的對話 1 個（transcript_missing）']);
    assert.equal(f.verify(real(h1)).status,0);
    // The other archives never saw the LONG_TASK_HOME registration.
    assert.equal(f.verify().status,1);
  });

  test(platform+': a transcript collected before and then gone stays held, and a record that it never had one is refused',t=>{
    const f=fixture(t,platform);
    f.found([SUP,EXEC]);
    assert.equal(f.verify().status,0);
    // Gone from where it was found: Codex drops the database row, Claude Code the file.
    if(platform==='codex')f.index([SUP]);else fs.rmSync(path.join(f.projects,'p',EXEC+'.jsonl'));
    const held=f.verify();
    assert.equal(held.status,1);
    says(held.stderr,['找不到原件','source_missing','找不到紀錄檔的對話 1 個（transcript_missing）']);
    // Usage already taken from it shows it had a transcript. Until 2026-12-19 the record was kept, only source_missing held.
    const refused=f.absent(EXEC,REASON);
    assert.equal(refused.status,1);
    says(refused.stderr,['量測紀錄已收過對話 '+EXEC+' 的用量','不能登記成本來就沒有紀錄檔','先找回原件']);
    assert.equal(f.cli(['read','--run',f.run]).json().events.filter(e=>e.kind==='transcript_absent').length,0);
    const still=f.verify();
    assert.equal(still.status,1);
    says(still.stderr,['source_missing','找不到紀錄檔的對話 1 個（transcript_missing）']);
  });

  test(platform+': every task-wide, version, version window and weekly total of native and tool usage says how many conversations it lacks',t=>{
    const reporting=require(path.join(scripts(platform),'telemetry-report.cjs'));
    const task='a'.repeat(64),t0=Date.parse('2026-12-10T00:00:00Z');
    const ev=(kind,min,extra)=>({kind,id:kind+min,task,platform,at:new Date(t0+min*60000).toISOString(),...extra});
    const use={thread:'c'.repeat(32),role:'executor',lane:'main',input:10,output:2,total:12};
    const data={events:[ev('opened',0,{version:'v1'}),ev('native_usage',1,{version:'v1',...use}),ev('version',2,{version:'v2',previous:'v1'}),
      ev('native_usage',3,{version:'v2',...use}),ev('tool_return',4,{version:'v2',thread:use.thread,bytes:5}),ev('service_usage',5,{version:'v2',...use})],
      conflicts:[],issues:[],missing:{[task]:[{thread:'b'.repeat(32),role:'worker',lane:'main',why:'not_indexed'}]}};
    const view=reporting.report(data,{until:new Date(t0+10*60000).toISOString(),rollingDays:'7'}).tasks[0];
    assert.equal(view.versionWindows.length,2);
    const all=[view.summary,...view.versions.map(v=>v.summary),...view.versionWindows.map(w=>w.summary),view.weekly.previous.summary,view.weekly.current.summary];
    for(const s of all){
      assert.equal(s.usage.native.missing.transcripts,1);
      assert.equal(s.usage.tool.missing.transcripts,1);
      assert.equal(s.usage.service.missing.transcripts,undefined);
    }
    assert.equal(view.summary.usage.native.total,24);
    // Without a missing conversation no total carries the mark.
    const clean=reporting.report({...data,missing:{}},{until:new Date(t0+10*60000).toISOString()}).tasks[0];
    assert.equal(clean.summary.usage.native.missing.transcripts,undefined);
    assert.deepEqual(clean.missingTranscripts,[]);
  });

  test(platform+': the monitoring center drops the mark while the archive cannot be read and shows it again once it can',t=>{
    const f=fixture(t,platform);
    f.found([SUP]);
    assert.equal(f.cli(['collect','--run',f.run]).status,0);
    const KEYS=['LONG_TASK_TELEMETRY_DIR','LONG_TASK_HOME','HOME','NODE_TEST_CONTEXT'];
    const withEnv=body=>{
      const saved=Object.fromEntries(KEYS.map(k=>[k,process.env[k]]));
      try{delete process.env.NODE_TEST_CONTEXT;delete process.env.LONG_TASK_HOME;process.env.LONG_TASK_TELEMETRY_DIR=f.archive;process.env.HOME=f.home;return body();}
      finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
    };
    const center=require(path.join(scripts(platform),'dashboard-center.cjs')).center([f.run]);
    const shot=()=>withEnv(()=>center.snapshot());
    const first=Object.values(shot().updated)[0];
    assert.deepEqual(first.transcripts,{missing:1,registered:0});
    const index=path.join(f.archive,'telemetry-v4.sqlite'),saved=index+'.saved';
    fs.renameSync(index,saved);fs.writeFileSync(index,'not a database');
    const broken=shot();
    assert.ok(broken.warnings.includes('用量來源暫時無法核實'),JSON.stringify(broken.warnings));
    assert.equal(Object.values(broken.updated)[0].transcripts,null);
    fs.rmSync(index);fs.renameSync(saved,index);
    const back=Object.values(shot().updated)[0];
    assert.deepEqual(back.transcripts,{missing:1,registered:0});
  });
}

for(const platform of Object.keys(ROOTS)){
  test(platform+': a registration of a conversation found again does not count for another one still missing',t=>{
    const f=fixture(t,platform);
    // Neither transcript is found at first. The executor is registered, then found again while the supervisor stays missing.
    if(platform==='codex'){f.transcript(SUP,2);f.transcript(EXEC,4);f.index([]);}
    assert.equal(f.verify().status,1);
    assert.equal(f.absent(EXEC,REASON).status,0);
    if(platform==='codex')f.index([EXEC]);else f.transcript(EXEC,4);
    const held=f.verify();
    assert.equal(held.status,1);
    says(held.stderr,['監督對話（對話 '+SUP]);
    assert.deepEqual(f.report().missingTranscripts.map(m=>[m.thread,m.registered]),[[code(SUP),null]]);
    const KEYS=['LONG_TASK_TELEMETRY_DIR','LONG_TASK_HOME','HOME','NODE_TEST_CONTEXT'];
    const saved=Object.fromEntries(KEYS.map(k=>[k,process.env[k]]));
    try{
      delete process.env.NODE_TEST_CONTEXT;delete process.env.LONG_TASK_HOME;process.env.LONG_TASK_TELEMETRY_DIR=f.archive;process.env.HOME=f.home;
      const shown=Object.values(require(path.join(scripts(platform),'dashboard-center.cjs')).center([f.run]).snapshot().updated)[0];
      assert.deepEqual(shown.transcripts,{missing:1,registered:0});
    }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
  });

  test(platform+': the archive keeps neither the conversation\'s own id nor where the program looked',t=>{
    const f=fixture(t,platform);
    f.found([SUP]);
    const held=f.verify();
    assert.equal(held.status,1);
    says(held.stderr,[EXEC]);
    assert.equal(f.absent(EXEC,REASON).status,0);
    const kept=fs.readdirSync(f.archive,{recursive:true}).map(n=>path.join(f.archive,n)).filter(n=>fs.statSync(n).isFile()&&!n.endsWith('.sqlite'))
      .map(n=>fs.readFileSync(n,'utf8')).join('\n');
    assert.ok(kept.includes(code(EXEC)));
    lacks(kept,['"'+EXEC+'"',f.home,f.db,f.projects]);
  });
}

test('the fixture helper refuses to write outside the temp directory and leaves nothing behind',()=>{
  const bound=require('./fixtures/bound-transcripts.cjs');
  const outside=path.join(os.homedir(),'v24check-guard-'+process.pid);
  assert.ok(!fs.realpathSync(os.homedir()).startsWith(fs.realpathSync(os.tmpdir())+path.sep),'this check needs a HOME outside the temp directory');
  assert.throws(()=>bound('codex',{HOME:os.homedir(),LT_CODEX_STATE_DB:path.join(outside,'state_5.sqlite')},['a']),/fixture transcripts stay under the temp directory/);
  assert.throws(()=>bound('claude-code',{HOME:os.homedir(),CLAUDE_CONFIG_DIR:outside},['a']),/fixture transcripts stay under the temp directory/);
  assert.equal(fs.existsSync(outside),false);
});


