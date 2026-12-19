// Acceptance tests for findings of the group 24 review (2026-12-19), written as todo by the reviewer and kept once fixed.
// V24-1: a record that a conversation never had a transcript is refused when the program knows it has one, either two
// files carry its name, the binding names a file for it, or usage was already collected from it, and the refusal says
// what to do. V24-2: the reason check refuses the usual ways a path or an invisible character slips into a reason.
// V24-8: a cleanup check that reads another measurement archive than the record names the archive settings.
// V24-11: a record made under one reason stops counting once the lookup says several or log_name (tests at the end).
// V24-12: the record step follows only the conversations still holding cleanup. V24-13: a character that does not show
// is refused by its Unicode category, while Chinese, emoji and full-width punctuation pass.
// Isolated temp folders only.
'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process'),{DatabaseSync}=require('node:sqlite');
const ROOTS={codex:'codex/.agents/skills/long-task-supervisor/scripts','claude-code':'claude-code/.claude/skills/long-task-supervisor/scripts'};
const scripts=platform=>path.resolve(__dirname,'..',ROOTS[platform]);
const sha=s=>crypto.createHash('sha256').update(s).digest('hex'),line=o=>JSON.stringify(o)+'\n';
const CLEAR=['CODEX_HOME','CLAUDE_CONFIG_DIR','LT_CODEX_STATE_DB','LT_USAGE_LOG','LONG_TASK_TELEMETRY_DIR','LONG_TASK_HOME','LONG_TASK_TEMP_ROOT','NODE_TEST_CONTEXT','CODEX_THREAD_ID','CLAUDE_SESSION_ID'];
const SUP='sup-v24',EXEC='exec-v24',REASON='這個對話本來就沒有紀錄檔';
function fixture(t,platform){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v24todo-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const home=path.join(dir,'home'),run=path.join(dir,'run'),archive=path.join(dir,'archive'),created=Date.now()-3600000,at=n=>new Date(created+n*60000).toISOString();
  const sessions=path.join(home,'.codex','sessions'),db=path.join(home,'.codex','state_5.sqlite'),projects=path.join(home,'.claude','projects');
  fs.mkdirSync(run,{recursive:true});fs.mkdirSync(home,{recursive:true});
  const contract={criteria:[{id:'A',requirement:'A',verify:'A'}]};fs.writeFileSync(path.join(run,'contract.json'),JSON.stringify(contract));
  fs.writeFileSync(path.join(run,'binding.json'),line({workflowVersion:11,workflowRevision:4,platform,createdAt:at(0),projectRoot:'/project',supervisorId:SUP,executorId:EXEC,contractSha256:sha(JSON.stringify(contract))}));
  const cli=(args,caller,where=archive)=>{const e={...process.env};for(const k of CLEAR)delete e[k];
    const r=spawnSync(process.execPath,[path.join(scripts(platform),'telemetry.cjs'),...args,'--archive',where],{encoding:'utf8',timeout:60000,
      env:{...e,HOME:home,LONG_TASK_NOTIFY_DISABLE:'1',...(caller?{[platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID']:caller}:{})}});
    return {status:r.status,stderr:r.stderr,stdout:r.stdout};};
  function transcript(id,n,folder='p'){
    if(platform==='codex'){fs.mkdirSync(sessions,{recursive:true});const f=path.join(sessions,id+'.jsonl');
      fs.writeFileSync(f,line({type:'turn_context',timestamp:at(n),payload:{model:'claude-opus-5-5',turn_id:'t'+n}})+line({type:'event_msg',timestamp:at(n+1),payload:{type:'token_count',info:{total_token_usage:{input_tokens:100,output_tokens:20,cached_input_tokens:0,reasoning_output_tokens:0,total_tokens:120}}}}));return f;}
    const f=path.join(projects,folder,id+'.jsonl');fs.mkdirSync(path.dirname(f),{recursive:true});
    fs.writeFileSync(f,line({sessionId:id,type:'assistant',timestamp:at(n),requestId:'q-'+id+n,message:{id:'m-'+id+n,model:'claude-opus-5-5',stop_reason:'end_turn',content:[],usage:{input_tokens:100,cache_read_input_tokens:0,cache_creation_input_tokens:0,output_tokens:20}}}));return f;
  }
  function index(ids){fs.mkdirSync(path.dirname(db),{recursive:true});fs.rmSync(db,{force:true});const s=new DatabaseSync(db);
    s.exec('CREATE TABLE threads(id,rollout_path,created_at_ms,agent_path);CREATE TABLE thread_spawn_edges(parent_thread_id,child_thread_id)');
    for(const id of ids)s.prepare('INSERT INTO threads VALUES (?,?,?,?)').run(id,path.join(sessions,id+'.jsonl'),created+1000,null);s.close();}
  return {run,projects,cli,transcript,index,archive,home};
}
test('claude-code: two transcripts carry the conversation\'s name, so it cannot be recorded as never having one',t=>{
  const f=fixture(t,'claude-code');
  f.transcript(SUP,2);f.transcript(EXEC,4,'p');f.transcript(EXEC,5,'q');
  assert.equal(f.cli(['verify','--run',f.run,'--before-cleanup']).status,1);
  const refused=f.cli(['absent','--run',f.run,'--thread',EXEC,'--reason',REASON],SUP);
  assert.equal(refused.status,1);
  assert.match(refused.stderr,/有不只一份同名紀錄檔，程式找得到檔案，不能登記成本來就沒有紀錄檔。移走不屬於這個對話的那份/);
  assert.equal(f.cli(['verify','--run',f.run,'--before-cleanup']).status,1);
});
test('claude-code: the binding names a transcript file for the conversation, so it cannot be recorded as never having one',t=>{
  const f=fixture(t,'claude-code');
  f.transcript(SUP,2);const named=f.transcript(EXEC,4,'p'),renamed=path.join(path.dirname(named),'renamed-exec.jsonl');
  fs.renameSync(named,renamed);
  const file=path.join(f.run,'binding.json');
  fs.writeFileSync(file,line({...JSON.parse(fs.readFileSync(file,'utf8')),executorLog:renamed}));
  const held=f.cli(['verify','--run',f.run,'--before-cleanup']);
  assert.equal(held.status,1);
  // The cleanup check already says the step, the same one the refused record gives.
  assert.match(held.stderr,/檔名和對話識別不符，改正 binding 記的紀錄路徑/);
  const refused=f.cli(['absent','--run',f.run,'--thread',EXEC,'--reason',REASON],SUP);
  assert.equal(refused.status,1);
  assert.match(refused.stderr,/紀錄檔由 binding 指定，只是檔名和對話識別不符，程式找得到檔案位置，不能登記成本來就沒有紀錄檔。改正 binding 記的紀錄路徑/);
  assert.equal(f.cli(['verify','--run',f.run,'--before-cleanup']).status,1);
});
for(const platform of Object.keys(ROOTS)){
  test(platform+': usage already collected from a conversation shows it had a transcript, so it cannot be recorded as never having one',t=>{
    const f=fixture(t,platform);
    f.transcript(SUP,2);f.transcript(EXEC,4);if(platform==='codex')f.index([SUP,EXEC]);
    assert.equal(f.cli(['verify','--run',f.run,'--before-cleanup']).status,0);
    if(platform==='codex')f.index([SUP]);else fs.rmSync(path.join(f.projects,'p',EXEC+'.jsonl'));
    const refused=f.cli(['absent','--run',f.run,'--thread',EXEC,'--reason',REASON],SUP);
    assert.equal(refused.status,1);
    assert.match(refused.stderr,/量測紀錄已收過對話 exec-v24 的用量，這個對話有過紀錄檔，不能登記成本來就沒有紀錄檔。先找回原件/);
  });
  // The record stays open to the lookups that never found a file: no index, no row in it, nothing in projects.
  test(platform+': a conversation the lookup never found can still be recorded, and a check in another archive names the archive settings',t=>{
    const f=fixture(t,platform);
    f.transcript(SUP,2);if(platform==='codex')f.index([SUP]);
    const other=path.join(path.dirname(f.run),'other-archive');
    assert.equal(f.cli(['absent','--run',f.run,'--thread',EXEC,'--reason',REASON],SUP,other).status,0);
    const held=f.cli(['verify','--run',f.run,'--before-cleanup']);
    assert.equal(held.status,1);
    assert.match(held.stderr,/量測留存區（--archive、LONG_TASK_TELEMETRY_DIR、LONG_TASK_HOME）也要和採集與登記時相同/);
    assert.equal(f.cli(['verify','--run',f.run,'--before-cleanup'],null,other).status,0);
  });
}
test('the reason check refuses a path right after Chinese text, a home-relative or Windows path and invisible characters',()=>{
  const {safe}=require(path.join(scripts('codex'),'telemetry-report.cjs'));
  for(const v of ['紀錄檔在/private/var/folders/x/a.jsonl','見（/Volumes/NAS/a.jsonl）','紀錄檔在 ~/.claude/projects/p/a.jsonl','紀錄檔在 C:\\Users\\jay\\a.jsonl',
    '在 /Us\u200bers/someone/x','第一行\u2028第二行','原因\u202e反向',
    // The rest of what the fix names, one each: a drive path with a forward slash, a full-width at sign and every range
    // of invisible format characters.
    '見 D:/logs/a.jsonl','~/a.jsonl','寄給 jay＠example.com','a\u007fb','第一行\u0085第二行','a\u200fb','a\u2060b','a\u2064b','\ufeff原因'])
    assert.throws(()=>safe(v,'refused'),/refused/,JSON.stringify(v));
  // V24-13: characters a list of single characters let through, a soft hyphen or a tag character inside /Users/ hiding
  // the path, a Mongolian vowel separator, a C1 control, a language tag and a paragraph separator.
  for(const v of ['在 /Us\u00aders/jay/x','軟\u00ad連字號','a\u180eb','a\u0080b','a\u009fb','在 /Us\u{E0020}ers/jay/x','a\u{E0001}b','第一行\u2029第二行'])
    assert.throws(()=>safe(v,'refused'),/refused/,JSON.stringify(v));
  // Plain reasons, dates included, still pass.
  // A relative path, a slash between words and the usual words of a split decision stay acceptable too.
  for(const v of ['這個對話在另一台電腦執行，本機沒有紀錄檔','在 2026/12/19 開的對話','見 scratchpad/查證/a.jsonl','見 ./scripts/x.cjs',
    '用量/成本/時間','兩平台（codex/claude-code）都沒有','token 用量正常','比例 3:2','lane-a','pkg.1'])assert.equal(safe(v,'refused'),v);
  // Chinese, emoji (a skin tone, a variation selector and a flag included) and full-width punctuation and space still pass.
  for(const v of ['沒有紀錄檔 😀👍','👍🏽 已確認','❤️ 已確認','🇹🇼 本機','原因：「沒有紀錄檔」，（見上方）！？～、。','本機\u3000沒有紀錄檔'])
    assert.equal(safe(v,'refused'),v);
});
// V24-11: which reasons can be recorded is one rule (telemetry-usage.cjs recordable). A record made while the lookup found
// nothing stops counting once two files carry the conversation's name or its binding names a file of another name, so
// cleanup holds again with the step to take, and the report and the monitoring center no longer count the record. The
// step to record a conversation is named only when a conversation listed can be recorded.
const STEP='確定這個對話本來就沒有紀錄檔時';
const listed=f=>{const out=f.cli(['report','--run',f.run]);assert.equal(out.status,0,out.stderr);return JSON.parse(out.stdout).tasks[0].missingTranscripts;};
function centerView(f,platform){
  const KEYS=['LONG_TASK_TELEMETRY_DIR','LONG_TASK_HOME','HOME','NODE_TEST_CONTEXT'],saved=Object.fromEntries(KEYS.map(k=>[k,process.env[k]]));
  try{
    delete process.env.NODE_TEST_CONTEXT;delete process.env.LONG_TASK_HOME;process.env.LONG_TASK_TELEMETRY_DIR=f.archive;process.env.HOME=f.home;
    return Object.values(require(path.join(scripts(platform),'dashboard-center.cjs')).center([f.run]).snapshot().updated)[0];
  }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
}
test('claude-code: a record made while nothing was found stops counting once two transcripts carry the name',t=>{
  const f=fixture(t,'claude-code');
  f.transcript(SUP,2);
  assert.equal(f.cli(['absent','--run',f.run,'--thread',EXEC,'--reason',REASON],SUP).status,0);
  // Recorded under not_found, the record still lets cleanup go on.
  assert.equal(f.cli(['verify','--run',f.run,'--before-cleanup']).status,0);
  assert.equal(listed(f)[0].registered.reason,REASON);
  f.transcript(EXEC,4,'p');f.transcript(EXEC,5,'q');
  const held=f.cli(['verify','--run',f.run,'--before-cleanup']);
  assert.equal(held.status,1);
  assert.match(held.stderr,/找不到紀錄檔的對話 1 個（transcript_missing）/);
  assert.match(held.stderr,/程式找到 2 份同名紀錄檔（[^）]*），無法判斷是哪一份，移走不屬於這個對話的那份/);
  assert.ok(!held.stderr.includes(STEP),held.stderr);
  // Without --before-cleanup the check prints what it found, the record listed as not counted.
  const shown=f.cli(['verify','--run',f.run]);
  assert.equal(shown.status,1);
  const native=JSON.parse(shown.stdout).native;
  assert.deepEqual(native.missing.map(m=>[m.why,m.registered]),[['several',false]]);
  assert.ok(native.issues.includes('transcript_missing:'+sha(EXEC).slice(0,32)),JSON.stringify(native.issues));
  // The record stays in the archive, yet the report and the monitoring center no longer count it.
  assert.deepEqual(listed(f).map(m=>[m.why,m.registered]),[['several',null]]);
  assert.deepEqual(centerView(f,'claude-code').transcripts,{missing:1,registered:0});
  fs.rmSync(path.join(f.projects,'q',EXEC+'.jsonl'));
  assert.equal(f.cli(['verify','--run',f.run,'--before-cleanup']).status,0);
  assert.deepEqual(listed(f),[]);
});
test('claude-code: a record made while nothing was found stops counting once the binding names a file of another name',t=>{
  const f=fixture(t,'claude-code');
  f.transcript(SUP,2);
  assert.equal(f.cli(['absent','--run',f.run,'--thread',EXEC,'--reason',REASON],SUP).status,0);
  assert.equal(f.cli(['verify','--run',f.run,'--before-cleanup']).status,0);
  const named=f.transcript(EXEC,4,'p'),renamed=path.join(path.dirname(named),'renamed-exec.jsonl');
  fs.renameSync(named,renamed);
  const file=path.join(f.run,'binding.json'),bind=more=>fs.writeFileSync(file,line({...JSON.parse(fs.readFileSync(file,'utf8')),...more}));
  bind({executorLog:renamed});
  const held=f.cli(['verify','--run',f.run,'--before-cleanup']);
  assert.equal(held.status,1);
  assert.match(held.stderr,/找不到紀錄檔的對話 1 個（transcript_missing）/);
  assert.match(held.stderr,/檔名和對話識別不符，改正 binding 記的紀錄路徑/);
  assert.ok(!held.stderr.includes(STEP),held.stderr);
  assert.deepEqual(listed(f).map(m=>[m.why,m.registered]),[['log_name',null]]);
  assert.deepEqual(centerView(f,'claude-code').transcripts,{missing:1,registered:0});
  fs.renameSync(renamed,named);bind({executorLog:named});
  assert.equal(f.cli(['verify','--run',f.run,'--before-cleanup']).status,0);
});
test('claude-code: the record step is named when one conversation listed can be recorded, next to one that cannot',t=>{
  const f=fixture(t,'claude-code');
  f.transcript(EXEC,4,'p');f.transcript(EXEC,5,'q');
  const held=f.cli(['verify','--run',f.run,'--before-cleanup']);
  assert.equal(held.status,1);
  assert.match(held.stderr,/找不到紀錄檔的對話 2 個（transcript_missing）/);
  assert.match(held.stderr,/監督對話（對話 sup-v24，[^）]*），程式找過 [^，]*，沒有這個檔/);
  assert.match(held.stderr,/移走不屬於這個對話的那份/);
  assert.match(held.stderr,/確定這個對話本來就沒有紀錄檔時，由監督用 node telemetry\.cjs absent/);
});
for(const platform of Object.keys(ROOTS)){
  test(platform+': one rule says which reasons can be recorded, and the report shows a record only under one of them',()=>{
    const {recordable}=require(path.join(scripts(platform),'telemetry-usage.cjs'));
    const WHY=['index_unavailable','not_indexed','not_found','bad_id','several','log_name'];
    assert.deepEqual(WHY.map(recordable),[true,true,true,true,false,false]);
    const reporting=require(path.join(scripts(platform),'telemetry-report.cjs'));
    const task='a'.repeat(64),thread='b'.repeat(32),t0=Date.parse('2026-12-10T00:00:00Z'),at=min=>new Date(t0+min*60000).toISOString();
    const view=why=>reporting.report({events:[{kind:'opened',id:'o',task,platform,at:at(0),version:'v1'},
      {kind:'transcript_absent',id:'r',task,platform,at:at(1),version:'v1',thread,role:'executor',lane:'main',why:'not_found',reason:REASON}],
      conflicts:[],issues:[],missing:{[task]:[{thread,role:'executor',lane:'main',why}]}},{until:at(10)}).tasks[0];
    for(const why of WHY){
      const v=view(why);
      assert.deepEqual(v.missingTranscripts,[{thread,role:'executor',lane:'main',why,
        registered:['several','log_name'].includes(why)?null:{reason:REASON,at:at(1)}}],why);
      // Counted or not, the record never fills the gap. The totals still say one conversation is missing.
      assert.equal(v.summary.usage.native.missing.transcripts,1,why);
    }
  });
}
// V24-12: the record step follows the conversations that still hold cleanup. One recorded and accepted holds nothing,
// so when the only other one has two files by its name, the step is left out. Judging by every conversation on the list
// named the step here, and a supervisor following it would be refused (group 24 fix-round recheck).
test('claude-code: the record step is left out when the only conversation that can be recorded is already recorded and accepted',t=>{
  const f=fixture(t,'claude-code');
  const EXEC2='exec2-v24',lane=path.join(f.run,'lanes','l1');
  fs.mkdirSync(lane,{recursive:true});fs.writeFileSync(path.join(lane,'binding.json'),line({executorId:EXEC2}));
  f.transcript(SUP,2);f.transcript(EXEC2,6,'p');f.transcript(EXEC2,7,'q');
  assert.equal(f.cli(['absent','--run',f.run,'--thread',EXEC,'--reason',REASON],SUP).status,0);
  const held=f.cli(['verify','--run',f.run,'--before-cleanup']);
  assert.equal(held.status,1);
  assert.match(held.stderr,/找不到紀錄檔的對話 1 個（transcript_missing）/);
  assert.match(held.stderr,/l1 線的執行對話（對話 exec2-v24，[^）]*），程式找到 2 份同名紀錄檔/);
  assert.match(held.stderr,/移走不屬於這個對話的那份/);
  // The main line's conversation is recorded and accepted, so it holds nothing and is not named.
  assert.ok(!held.stderr.includes('對話 '+EXEC+'，'),held.stderr);
  assert.ok(!held.stderr.includes(STEP),held.stderr);
});

