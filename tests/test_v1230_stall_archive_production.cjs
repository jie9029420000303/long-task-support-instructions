// v1.23.0 (Jay 2026-11-29 and 2026-11-30, items 1-10). Each test pins why the behaviour matters to the run:
// - the whole task stalled on Jay is told to Veda's background thread once, day or night: on 11/29 22:12 workspace E
//   stopped on an approval gate and Jay found it himself at 23:19, because questions waited for Veda's 07:00 summary;
// - daemon-state.json keeps seven days: workspace E's reached 11.5 MB, 52% older than seven days, rewritten whole into
//   the Google Drive folder on every save;
// - finished subagents are archived by the watcher: workspace E's mainline opened 1,019 and archived 383, and every one
//   that used a tool kept a Second Brain and a computer-use process until it was archived;
// - a database write on a production host gets a note to the mainline, and a second in the same turn wakes the supervisor;
// - OpenRouter's used-up key credit (403 "Key limit exceeded", 2026-11-30) skips every open-source route until the reset;
// - a delegated design names its cost, the alternatives and how sure its technical claims are, and a version is locked
//   only with a measured time within its expectation (V54 was kept as is on 11/25 before its speed was measured).
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const ROOT=path.resolve(__dirname,'..');
const PLATFORMS={codex:path.join(ROOT,'codex/.agents/skills/long-task-supervisor/scripts'),claude:path.join(ROOT,'claude-code/.claude/skills/long-task-supervisor/scripts')};
const codex=PLATFORMS.codex;
delete process.env.CODEX_THREAD_ID;delete process.env.CODEX_SESSION_ID;delete process.env.CLAUDE_SESSION_ID;
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const peek=file=>{try{return read(file);}catch{return null;}};
const line=(file,value)=>fs.appendFileSync(file,JSON.stringify(value)+'\n');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const iso=ms=>new Date(ms).toISOString();
const MIN=60000,DAY=86400000;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,ms=15000){const end=Date.now()+ms;while(Date.now()<end){if(check())return;await delay(50);}throw Error('Timed out');}
function setEnv(values){
  const old=Object.fromEntries(Object.keys(values).map(key=>[key,process.env[key]]));
  for(const [key,value] of Object.entries(values))if(value===undefined)delete process.env[key];else process.env[key]=value;
  return ()=>{for(const [key,value] of Object.entries(old))if(value===undefined)delete process.env[key];else process.env[key]=value;};
}
// A stand-in for api.telegram.org: records each sendMessage and fails the first N when asked.
async function telegram({fail=0}={}){
  const messages=[];let failures=fail;
  const server=http.createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
    const ok=failures--<=0;messages.push({ok,...JSON.parse(body||'{}')});
    res.writeHead(ok?200:502,{'content-type':'application/json'});res.end(JSON.stringify(ok?{ok:true,result:{}}:{ok:false,description:'bad gateway'}));});});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {messages,url:'http://127.0.0.1:'+server.address().port,failNext:count=>{failures=count;},close:()=>new Promise(resolve=>server.close(resolve))};
}
const question=(key,ask)=>({key,kind:'gate',ask,recommend:'A 進正式實作',why:'核准關卡是你在契約自設的',options:['A 進正式實作','B 再做三張'],
  status:'open',raisedAt:iso(0),updatedAt:iso(0),presentedAt:null,answer:null,withdrawn:null,history:[]});
function stallRun(t,platform){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'v1230-stall-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const run=path.join(root,'run');fs.mkdirSync(run);
  save(path.join(run,'dispatch.json'),{packages:{ready:[],blocked:[{id:'WP-C1',blockedReason:'等 Jay 核准小實驗結果'}],inFlight:[]}});
  save(path.join(run,'pending-decisions.json'),{schema:1,items:[question('gate-c1','新讀法三張小實驗結果，可以進正式實作嗎？')]});
  const config=path.join(root,'notify.json');
  return {root,run,config,binding:{platform,supervisorId:'supervisor-e',executorId:'executor-e',dispatchAudit:{enabled:true,snapshot:'dispatch.json'}}};
}
function notifyEnv(f,api,extra={}){
  save(f.config,{telegram:{keychainService:'qa.telegram',keychainAccount:'qa',chatId:'4242'},...extra});
  return setEnv({LONG_TASK_HOME:path.join(f.root,'home'),LONG_TASK_NOTIFY_CONFIG:f.config,LONG_TASK_TELEGRAM_TOKEN:'123:qa-token',LONG_TASK_TELEGRAM_API:api,LONG_TASK_NOTIFY_RETRY_MS:'10',LONG_TASK_NOTIFY_DISABLE:undefined});
}

test('both platforms ship the same stall and state archive modules',()=>{
  for(const name of ['stall.cjs','state-archive.cjs','notify.cjs','pending-decisions.cjs','contract-state.cjs'])
    assert.deepEqual(fs.readFileSync(path.join(PLATFORMS.codex,name)),fs.readFileSync(path.join(PLATFORMS.claude,name)),name);
});

for(const [platform,scripts] of Object.entries(PLATFORMS)){
  const stall=require(path.join(scripts,'stall.cjs'));
  test(platform+': a stall is found only when nothing has moved for 10 minutes, nothing is ready and questions wait on Jay',t=>{
    const f=stallRun(t,platform),now=Date.parse('2026-11-29T14:30:00Z');
    const quiet={phase:'watching',pending:null,inflight:null,lastExecutorActivityAt:now-11*MIN,lastSubagentActivityAt:now-12*MIN};
    const found=stall.check(f.run,f.binding,quiet,{now});
    assert.equal(found.since,now-11*MIN,'the stall starts at the last activity on the executor\'s side');
    assert.deepEqual(found.open.map(item=>item.key),['gate-c1']);
    assert.deepEqual(found.stuck,['WP-C1：等 Jay 核准小實驗結果']);
    const moving=[
      ['9 minutes quiet',{...quiet,lastExecutorActivityAt:now-9*MIN}],
      ['a subagent still working',{...quiet,lastSubagentActivityAt:now-2*MIN}],
      ['a test process still running',{...quiet,lastProcessActivityAt:now-MIN}],
      ['the executor inside a tool call',{...quiet,openTools:{call:{name:'exec_command'}}}],
      ['an event waiting for the supervisor',{...quiet,pending:{id:'e1'}}],
      ['an accepted run',{...quiet,phase:'accepted'}]];
    for(const [why,state] of moving)assert.equal(stall.check(f.run,f.binding,state,{now}),null,why);
    assert.equal(stall.check(f.run,f.binding,quiet,{now,paused:true}),null,'Jay paused the run himself');
    save(path.join(f.run,'dispatch.json'),{packages:{ready:[{id:'WP-C2'}],blocked:[{id:'WP-C1'}],inFlight:[]}});
    assert.equal(stall.check(f.run,f.binding,quiet,{now}),null,'a ready package can still be dispatched');
    save(path.join(f.run,'dispatch.json'),{packages:{ready:[],blocked:[{id:'WP-C1'}],inFlight:[]}});
    save(path.join(f.run,'pending-decisions.json'),{schema:1,items:[{...question('gate-c1','x'),status:'delegated'}]});
    assert.equal(stall.check(f.run,f.binding,quiet,{now}),null,'nothing waits on Jay');
  });

  test(platform+': one notice per stall with every open question, again only for a new question or a new stall',async t=>{
    const f=stallRun(t,platform),now=Date.parse('2026-11-29T14:30:00Z'),bot=await telegram();
    const restore=notifyEnv(f,bot.url,{stallNotifyThread:'veda-background'});
    t.after(async()=>{restore();await bot.close();});
    const sent=[],sendToThread=platform==='codex'?async(threadId,prompt)=>{sent.push({threadId,prompt});}:null;
    const state={phase:'watching',pending:null,inflight:null,lastExecutorActivityAt:now-11*MIN};
    const tell=(found,at)=>stall.tell(f.run,state,found,{title:'監督ＩＥ區',supervisorId:'supervisor-e',platform,sendToThread,now:at});
    const first=stall.check(f.run,f.binding,state,{now});
    assert.equal(stall.due(state,first,now),true);
    const outcome=await tell(first,now);
    assert.equal(outcome.ok,true);
    const bodies=()=>platform==='codex'?sent.map(item=>item.prompt):bot.messages.map(item=>item.text);
    if(platform==='codex'){assert.deepEqual(sent.map(item=>item.threadId),['veda-background']);assert.equal(bot.messages.length,0,'Veda took it; the bot stays quiet');}
    else{assert.equal(outcome.channel,'telegram');assert.match(bodies()[0],/Claude Code 沒有送 Codex 對話的通道/);}
    for(const part of ['【開發任務停住，等 Jay 回答】『監督ＩＥ區』',platform==='codex'?'codex://threads/supervisor-e':'Claude Code 監督對話（session supervisor-e）',
      '卡住的工作：WP-C1：等 Jay 核准小實驗結果','未決題 1 題','新讀法三張小實驗結果，可以進正式實作嗎？','建議：A 進正式實作','選項：A 進正式實作／B 再做三張'])
      assert.ok(bodies()[0].includes(part),part);
    assert.equal(stall.due(state,stall.check(f.run,f.binding,state,{now:now+30*MIN}),now+30*MIN),false,'the same stall is told once');
    const ledger=read(path.join(f.run,'pending-decisions.json'));ledger.items.push(question('mail-cap','寄信上限要多少？'));save(path.join(f.run,'pending-decisions.json'),ledger);
    const more=stall.check(f.run,f.binding,state,{now:now+31*MIN});
    assert.equal(stall.due(state,more,now+31*MIN),true,'a question added while it lasts is told');
    await tell(more,now+31*MIN);
    assert.equal(bodies().length,2);
    assert.ok(bodies()[1].includes('未決題 2 題')&&bodies()[1].includes('新讀法三張')&&bodies()[1].includes('寄信上限要多少？'),'the whole list again');
    assert.equal(stall.due(state,more,now+40*MIN),false);
    state.lastExecutorActivityAt=now+45*MIN;
    const next=stall.check(f.run,f.binding,state,{now:now+56*MIN});
    assert.equal(stall.due(state,next,now+56*MIN),true,'after the executor moved, the next stall counts afresh');
    assert.equal(fs.readFileSync(path.join(f.run,stall.LOG),'utf8').trim().split('\n').length,2);
  });

  test(platform+': a notice that reaches nobody is retried after 10 minutes, through Jay\'s bot when Veda\'s thread refuses',async t=>{
    const f=stallRun(t,platform),now=Date.parse('2026-11-29T14:30:00Z'),bot=await telegram({fail:100});
    const restore=notifyEnv(f,bot.url,{stallNotifyThread:'veda-background'});
    t.after(async()=>{restore();await bot.close();});
    const sendToThread=platform==='codex'?async()=>{throw Error('thread not found');}:null;
    const state={phase:'watching',pending:null,inflight:null,lastExecutorActivityAt:now-11*MIN};
    const found=stall.check(f.run,f.binding,state,{now});
    const failed=await stall.tell(f.run,state,found,{title:'監督ＩＥ區',supervisorId:'supervisor-e',platform,sendToThread,now});
    assert.equal(failed.ok,false);
    assert.equal(stall.due(state,found,now+5*MIN),false,'not again within 10 minutes');
    assert.equal(stall.due(state,found,now+11*MIN),true,'due again after 10 minutes');
    bot.failNext(0);
    const second=await stall.tell(f.run,state,found,{title:'監督ＩＥ區',supervisorId:'supervisor-e',platform,sendToThread,now:now+11*MIN});
    assert.deepEqual([second.ok,second.channel],[true,'telegram']);
    if(platform==='codex')assert.match(bot.messages.at(-1).text,/送不到 Veda 背景執行序（thread not found），改用小秘書推播/);
    assert.equal(stall.due(state,found,now+30*MIN),false,'told once it got through');
  });

  const archive=require(path.join(scripts,'state-archive.cjs'));
  test(platform+': entries older than seven days leave the watcher state for an archive, except what is still in use',t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'v1230-archive-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const now=Date.parse('2026-11-30T06:00:00Z');
    const state={pending:{id:'e-pending'},
      resolved:{old:{event:{at:iso(now-8*DAY)},decision:{action:'continue'}},recent:{event:{at:iso(now-DAY)}},
        asked:{event:{at:iso(now-8*DAY)},decision:{pendingApprovals:['寄信上限']}},'e-pending':{event:{at:iso(now-8*DAY)}},undated:{event:{}}},
      supervisorWake:{w1:{deliveredAt:iso(now-9*DAY)},w2:{wakeSentAt:now-MIN}}};
    assert.equal(archive.due(state,now),true,'the first pass runs at the watcher\'s start');
    assert.equal(archive.trim(root,state,now),2);
    assert.deepEqual(Object.keys(state.resolved).sort(),['asked','e-pending','recent','undated']);
    assert.deepEqual(Object.keys(state.supervisorWake),['w2']);
    const rows=fs.readFileSync(path.join(root,archive.FILE),'utf8').trim().split('\n').map(row=>JSON.parse(row));
    assert.deepEqual(rows.map(row=>[row.field,row.id]),[['resolved','old'],['supervisorWake','w1']]);
    assert.deepEqual(rows[0].value.decision,{action:'continue'},'the archive keeps the whole entry');
    assert.equal(archive.due(state,now+30*MIN),false,'once an hour');
    assert.equal(archive.due(state,now+61*MIN),true);
    assert.equal(archive.trim(root,state,now+61*MIN),0);
    assert.equal(fs.readFileSync(path.join(root,archive.FILE),'utf8').trim().split('\n').length,2,'nothing archived twice');
  });
}

// A copy of the App's local state with only what subagent-archive reads (tests/test_v170_subagent_archive.cjs app()).
function app(agents,now){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'v1230-app-')),file=path.join(root,'state_5.sqlite'),db=new DatabaseSync(file);
  db.exec('create table threads (id text primary key, rollout_path text, archived integer default 0, agent_path text, agent_nickname text); create table thread_spawn_edges (parent_thread_id text not null, child_thread_id text not null primary key, status text not null)');
  const thread=db.prepare('insert into threads values (?,?,?,?,?)'),edge=db.prepare("insert into thread_spawn_edges values (?,?,'open')");
  for(const agent of agents){
    const rollout=path.join(root,agent.id+'.jsonl');
    fs.writeFileSync(rollout,[{type:'session_meta',payload:{id:agent.id}},...agent.turns.map(type=>({type:'event_msg',payload:{type}}))].map(row=>JSON.stringify(row)).join('\n')+'\n');
    const written=(now-agent.quietMinutes*MIN)/1000;fs.utimesSync(rollout,written,written);
    thread.run(agent.id,rollout,agent.archived?1:0,'/root/'+agent.id,null);
    edge.run(agent.parent||'executor-e',agent.id);
  }
  db.close();
  return {root,file};
}
test('the watcher archives only subagents whose turn ended and whose rollout has been quiet for 10 minutes',t=>{
  const subagentArchive=require(path.join(codex,'subagent-archive.cjs')),now=Date.now();
  const done=['task_started','task_complete'],working=['task_started'];
  const state=app([
    {id:'finished',turns:done,quietMinutes:15},
    {id:'just-finished',turns:done,quietMinutes:2},
    {id:'long-turn',turns:working,quietMinutes:30},
    {id:'archived',turns:done,quietMinutes:30,archived:true},
    {id:'owner',turns:done,quietMinutes:30},{id:'helper',parent:'owner',turns:working,quietMinutes:1},
    {id:'other',parent:'another-executor',turns:done,quietMinutes:30}],now);
  t.after(()=>fs.rmSync(state.root,{recursive:true,force:true}));
  assert.deepEqual(subagentArchive.idle('executor-e',{db:state.file,idleMs:10*MIN,now}).map(row=>row.threadId),['finished'],
    'a rollout written within 10 minutes may get a follow-up; a turn still open, an archived one, one whose own subagent works and another executor\'s are left');
  assert.deepEqual(subagentArchive.idle('executor-e',{db:path.join(state.root,'missing.sqlite'),now}),[],'no App state, nothing to archive');
});

test('a database write is told from a read, and a production host is matched as a whole name',()=>{
  const pace=require(path.join(codex,'pace.cjs'));
  const shell=cmd=>({type:'function_call',name:'exec_command',arguments:JSON.stringify({cmd})});
  for(const cmd of ['ssh ops-accounting "psql -c \'update vouchers set status=1\'"','psql -c "INSERT INTO ledger VALUES (1)"','npx prisma db push','python manage.py migrate','npx knex migrate:latest','ssh ops-accounting "cd app && npm run db:migrate"','psql -c "ALTER TABLE a ADD b int"'])
    assert.ok(pace.writeCommand(shell(cmd)),cmd);
  for(const cmd of ['psql -c "select * from vouchers"','grep -n "update" src/app.ts','git log --grep migrate-notes'])
    assert.equal(pace.writeCommand(shell(cmd)),null,cmd);
  assert.equal(pace.writeCommand({type:'message',content:'insert into x values (1)'}),null,'words in a message are not a command');
  const hosts=['ops-accounting','157.230.33.83','ops-accounting-db'],hit=cmd=>pace.productionWrite([cmd],hosts)?.host??null;
  assert.equal(hit('ssh ops-accounting "psql -c \'delete from t\'"'),'ops-accounting');
  assert.equal(hit('psql -h 157.230.33.83 -c "update t set a=1"'),'157.230.33.83');
  for(const cmd of ['ssh old-ops-accounting "psql -c \'delete from t\'"','psql -h 1157.230.33.83 -c "delete from t"','ssh ops-staging "psql -c \'delete from t\'"','ssh ops-accounting-staging "psql -c \'delete from t\'"','psql -h 157.230.33.831 -c "delete from t"','psql -h 167.71.215.254 -c "delete from t"'])
    assert.equal(hit(cmd),null,cmd);
});
test('only a write that really runs on a production host counts: a script, a search or a read does not (Jay 2026-12-01 第 1 題甲)',()=>{
  const pace=require(path.join(codex,'pace.cjs'));
  const hosts=['ops-accounting','157.230.33.83','ops-accounting-db'],hit=cmd=>pace.productionWrite([cmd],hosts)?.host??null;
  // Sent to production: over ssh (as arguments, a here-document script or SQL fed to the remote program), to a program
  // given the host, or after the connection was set on the same command line.
  for(const [cmd,host] of [
    ['ssh -p 22 deploy@ops-accounting \'docker exec db psql -U app -c "DELETE FROM t"\'','ops-accounting'],
    ['ssh ops-accounting <<\'EOF\'\ncd app\npsql -c "drop table x"\nEOF','ops-accounting'],
    ['ssh ops-accounting psql <<SQL\nINSERT INTO t VALUES (1);\nSQL','ops-accounting'],
    ['echo "DELETE FROM t" | psql -h 157.230.33.83','157.230.33.83'],
    ['DATABASE_URL=postgres://u:p@ops-accounting-db:25060/x npx prisma db push','ops-accounting-db'],
    ['export DATABASE_URL="postgresql://u@ops-accounting-db/x"; npm run db:migrate','ops-accounting-db'],
    ['docker -H ssh://ops-accounting exec db psql -c "truncate t"','ops-accounting'],
    ['sudo -u postgres psql "host=ops-accounting-db dbname=x" -c "update a set b=1"','ops-accounting-db'],
    ['bash -c "ssh ops-accounting \'psql -c \\"delete from t\\"\'"','ops-accounting']])
    assert.equal(hit(cmd),host,cmd);
  // 12/01 workspace E: a safety check's test list and a scanner script were both taken for writes; searches, reads,
  // a read-only query and a local container that shares the database's name are not writes on production either.
  for(const cmd of [
    'for c in "git pull" "psql -c \'DELETE FROM t\'" "ssh ops-accounting true"; do if is_safe "$c"; then bad=1; fi; done',
    'cat > /tmp/scan.py <<\'PY\'\nimport os\nos.system("ssh ops-accounting psql -c \'DELETE FROM t\'")\nPY',
    'rg -n "DROP TABLE" logs/ops-accounting.log',
    'grep -rn "ssh ops-accounting psql -c \'DELETE FROM t\'" .',
    'ssh ops-accounting "grep -n \'DROP TABLE\' /var/log/app.log"',
    'ssh ops-accounting "psql -c \'select count(*) from t\'"',
    'sed -n 1,60p src/lib/db/testing.ts; grep -n "CREATE DATABASE" src/lib/db/testing.ts',
    'echo "psql -h ops-accounting-db -c \'DELETE FROM t\'"',
    'docker exec ops-accounting-db psql -U ops -d postgres -c "drop database if exists r2e_fresh"',
    'psql -h localhost -c "DELETE FROM t"'])
    assert.equal(hit(cmd),null,cmd);
  // A code-mode script fills ${NAME} from its own string constants; writes recorded before v1.25.0 kept no commands.
  const call={type:'custom_tool_call',name:'exec',input:'const HOST="ops-accounting";\nawait tools.exec_command({cmd:`ssh ${HOST} psql -c "delete from t"`});'};
  assert.equal(pace.productionWrite(pace.writeCommand(call).commands,hosts).host,'ops-accounting');
  assert.equal(pace.productionWrite(undefined,hosts),null);
});

test('a script or SQL file run on production is read when the call is recorded (Jay 2026-12-01「正式機寫入的已知限制…要修」)',t=>{
  const pace=require(path.join(codex,'pace.cjs'));
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'codex-v1251-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.mkdirSync(path.join(dir,'sub'));
  fs.writeFileSync(path.join(dir,'fix.sql'),'-- one voucher\nDELETE FROM vouchers WHERE id=3;\n');
  fs.writeFileSync(path.join(dir,'read.sql'),'select * from vouchers;\n');
  fs.writeFileSync(path.join(dir,'migrate.js'),"await db.query('UPDATE vouchers SET status=1')\n");
  fs.writeFileSync(path.join(dir,'deploy.sh'),'cd app\npsql -c "DROP TABLE x"\n');
  fs.writeFileSync(path.join(dir,'sub','seed.sql'),'INSERT INTO t VALUES (1);\n');
  const hosts=['ops-accounting','ops-accounting-db'];
  const shell=(cmd,workdir)=>({type:'function_call',name:'exec_command',arguments:JSON.stringify(workdir?{cmd,workdir}:{cmd})});
  const judge=(payload,cwd)=>{const write=pace.writeCommand(payload,cwd);return write&&pace.productionWrite(write.commands,hosts,write.files)?.host||null;};
  // The command line has no write word; the file it runs or feeds on production has one. A file copied with scp in the
  // same call is known by its path on the host.
  for(const [cmd,host] of [
    ['psql -h ops-accounting-db -f fix.sql','ops-accounting-db'],
    ['psql -h ops-accounting-db --file=fix.sql','ops-accounting-db'],
    ['DATABASE_URL=postgres://u@ops-accounting-db/x node migrate.js','ops-accounting-db'],
    ['DATABASE_URL=postgres://u@ops-accounting-db/x bash deploy.sh','ops-accounting-db'],
    ["ssh ops-accounting 'bash -s' < deploy.sh",'ops-accounting'],
    ['cat fix.sql | psql -h ops-accounting-db','ops-accounting-db'],
    ['cd sub && psql -h ops-accounting-db -f seed.sql','ops-accounting-db'],
    ['scp fix.sql ops-accounting:/tmp/ && ssh ops-accounting psql -f /tmp/fix.sql','ops-accounting'],
    ['scp deploy.sh ops-accounting:run.sh; ssh ops-accounting bash run.sh','ops-accounting']])
    assert.equal(judge(shell(cmd,dir)),host,cmd);
  // Not on production, a file without a write, a file only on the host, an upload, a read, or a local run.
  for(const cmd of ['psql -h localhost -f fix.sql','psql -h ops-accounting-db -f read.sql','ssh ops-accounting psql -f fix.sql',
    'scp fix.sql ops-accounting:/tmp/','ssh ops-accounting "cat > /tmp/fix.sql" < fix.sql','cat fix.sql','sed -n 1,5p fix.sql','bash deploy.sh',
    'ssh ops-accounting bash -n deploy.sh','DATABASE_URL=postgres://u@ops-accounting-db/x bash -n deploy.sh'])
    assert.equal(judge(shell(cmd,dir)),null,cmd);
  // 12/01 workspace E: a readback script set a web address on production and listed writes it refuses to send.
  fs.writeFileSync(path.join(dir,'readback.sh'),'LOGIN_URL="https://ops-accounting/login"\nfor c in "git pull" "psql -c \'DELETE FROM t\'"; do deny "$c"; done\n');
  assert.equal(judge(shell('bash readback.sh',dir)),null,'a web address is not a database connection');
  assert.equal(judge(shell('bash -n readback.sh',dir)),null,'a syntax check runs nothing');
  // The directory is the call's workdir, a string constant of a code-mode script, or else the thread's.
  assert.equal(judge(shell('psql -h ops-accounting-db -f fix.sql'),dir),'ops-accounting-db');
  assert.equal(judge(shell('psql -h ops-accounting-db -f fix.sql')),null,'no directory known, a relative file is not read');
  const call={type:'custom_tool_call',name:'exec',input:'const wt='+JSON.stringify(dir)+';\nawait tools.exec_command({cmd:"psql -h ops-accounting-db -f fix.sql",workdir:wt});'};
  assert.equal(judge(call),'ops-accounting-db');
  assert.match(pace.productionWrite(pace.writeCommand(call).commands,hosts,pace.writeCommand(call).files).command,/^fix\.sql：.*DELETE FROM vouchers/,'the note names the file');
});

function watcherFixture(){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'codex-v1230-')));
  const home=path.join(root,'codex-home'),source=path.join(root,'source.txt');fs.writeFileSync(source,'Keep the work moving\n');
  const contract={goal:'Finish',authorization:'Isolated QA',criteria:[{id:'A1',requirement:'Keep work moving',source:'source.txt:1',verify:'Replay'}],sources:[{path:source,sha256:sha(source)}]};
  const run=path.join(root,'run');fs.mkdirSync(run);save(path.join(run,'contract.json'),contract);
  const binding={platform:'codex',projectRoot:root,allowedRoots:[root,run],supervisorId:'supervisor-qa',executorId:'executor-qa',callerTurnId:'supervisor-turn',
    contractSha256:sha(path.join(run,'contract.json')),createdAt:iso(Date.now()-60000),modelPolicy:'automatic'};
  save(path.join(run,'binding.json'),binding);
  save(path.join(run,'daemon-state.json'),{phase:'starting',cursor:null,seen:[],messages:[],pending:null,inflight:null,reads:0,starts:0,
    lastExecutorActivityAt:Date.now(),lastProgressReviewAt:Date.now()});
  save(path.join(run,'production.json'),{hosts:['ops-accounting','157.230.33.83'],at:iso(Date.now())});
  const day=new Date(),dir=path.join(home,'sessions',String(day.getFullYear()),String(day.getMonth()+1).padStart(2,'0'),String(day.getDate()).padStart(2,'0'));
  fs.mkdirSync(dir,{recursive:true});
  const log=id=>path.join(dir,'rollout-t-'+id+'.jsonl');
  for(const id of ['executor-qa','supervisor-qa']){
    line(log(id),{timestamp:binding.createdAt,type:'session_meta',payload:{id}});
    line(log(id),{timestamp:binding.createdAt,type:'turn_context',payload:{turn_id:id+'-turn',model:'anthropic/claude-opus-5-5',effort:'xhigh',approval_policy:'never'}});
  }
  const sent=path.join(root,'sent.json'),mockFile=path.join(root,'mock.json'),usage=path.join(root,'usage.jsonl');
  fs.writeFileSync(usage,JSON.stringify({conversationId:'unrelated',status:200})+'\n');
  save(mockFile,{supervisorId:binding.supervisorId,executorId:binding.executorId,noTurn:true});
  const env={...process.env,CODEX_HOME:home,CODEX_APP_TOOLS_SERVER_PATH:path.join(__dirname,'mock-codex-app-server.cjs'),MOCK_CODEX_FIXTURE:mockFile,MOCK_CODEX_SENT:sent,
    OPENCODEX_MODEL_CATALOG:path.join(__dirname,'fixtures/model-routing-catalog.json'),OPENCODEX_USAGE_FILE:usage,OPENCODEX_QUOTA_FILE:path.join(root,'quota-cache.json'),
    OPENCODEX_HOME:path.join(root,'opencodex'),CHROME_RELAY_BIN:path.join(root,'no-relay'),CODEX_WATCH_IDLE_SLEEP_MS:'200',CODEX_SUPERVISOR_DECISION_POLL_MS:'100',
    LONG_TASK_HOME:path.join(root,'long-task-home')};
  delete env.CODEX_THREAD_ID;delete env.CODEX_TURN_ID;
  let child;
  return {root,run,log,statePath:path.join(run,'daemon-state.json'),
    start(){child=spawn(process.execPath,[path.join(codex,'native-watch.cjs'),run],{env,stdio:['ignore','pipe','pipe']});},
    calls(){const file=sent+'.args.json';return fs.existsSync(file)?read(file):[];},
    async stop(){if(child?.exitCode===null){child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));}fs.rmSync(root,{recursive:true,force:true});}};
}
test('a write on a production host gets one note to the mainline; another in that turn is kept for the supervisor',async()=>{
  const f=watcherFixture(),executorLog=f.log('executor-qa');
  const shell=cmd=>line(executorLog,{timestamp:iso(Date.now()),type:'response_item',payload:{type:'function_call',name:'exec_command',call_id:crypto.randomUUID(),arguments:JSON.stringify({cmd})}});
  const notes=()=>f.calls().filter(call=>/LONG_TASK_PRODUCTION_WRITE/.test(call.prompt));
  try{
    f.start();
    await until(()=>peek(f.statePath)?.reads>0);
    line(executorLog,{timestamp:iso(Date.now()),type:'event_msg',payload:{type:'task_started',turn_id:'turn-1'}});
    shell('ssh ops-staging "psql -c \'update vouchers set status=1\'"');
    shell('ssh ops-accounting "psql -c \'select count(*) from vouchers\'"');
    await delay(1200);
    assert.equal(notes().length,0,'a write on the test environment and a read on production are the intended work');
    shell('ssh ops-accounting "psql -c \'update vouchers set status=1\'"');
    await until(()=>notes().length>0);
    assert.deepEqual(notes().map(call=>call.threadId),['executor-qa'],'the note goes to the mainline, the supervisor is not woken');
    assert.match(notes()[0].prompt,/ops-accounting/);assert.match(notes()[0].prompt,/測試環境模擬/);
    await delay(300);
    shell('ssh ops-accounting "psql -c \'delete from vouchers where id=1\'"');
    await until(()=>peek(f.statePath)?.productionWriteEscalated);
    const escalated=read(f.statePath).productionWriteEscalated;
    assert.equal(escalated.turnId,'turn-1');assert.match(escalated.commands[0].command,/delete from vouchers/);
    assert.equal(notes().length,1,'no second note: the supervisor takes it from here');
  }finally{await f.stop();}
});

test('OpenRouter\'s used-up key credit skips every open-source route until its reset, and credit back ends the wait',()=>{
  const quota=require(path.join(codex,'claude-quota.cjs')),fallback=require(path.join(codex,'model-fallback.cjs'));
  const now=Date.parse('2026-11-30T05:00:00Z'),reset=Date.parse('2026-12-01T00:00:00Z');
  const credit=quota.creditOf({data:{limit:100,limit_remaining:0,usage:100.12,effective_budget:{resets_at:'2026-12-01T00:00:00Z'}}});
  assert.deepEqual([credit.exhausted,credit.remaining,credit.resetsAt],[true,0,reset]);
  const state={rateLimits:{}},deepseek='openrouter/deepseek-deepseek-v4.1-flash-1017';
  assert.equal(fallback.applyOpenRouterCredit(state,credit,now),true);
  assert.deepEqual([state.rateLimits[fallback.OPENROUTER_ACCOUNT].until,state.rateLimits[fallback.OPENROUTER_ACCOUNT].cooldown],[reset,'credit']);
  assert.equal(fallback.limited(state,deepseek,now,'subagent'),true,'no subagent is sent to a route that will be refused');
  assert.equal(fallback.applyOpenRouterCredit(state,credit,now+MIN),false,'the same reading changes nothing');
  assert.equal(fallback.applyOpenRouterCredit(state,quota.creditOf({data:{limit:200,limit_remaining:99.9,effective_budget:{resets_at:'2026-12-01T00:00:00Z'}}}),now+2*MIN),true);
  assert.equal(state.rateLimits[fallback.OPENROUTER_ACCOUNT],undefined,'Jay raised the limit: the routes serve again before the reset');
  // A refusal the watcher recorded from usage stays until its own time: credit only lifts its own wait.
  state.rateLimits[fallback.OPENROUTER_ACCOUNT]={since:now,until:now+5*60*MIN,model:fallback.OPENROUTER_ACCOUNT,basis:fallback.OPENROUTER_BASIS};
  assert.equal(fallback.applyOpenRouterCredit(state,{remaining:50,exhausted:false},now),false);
  assert.ok(state.rateLimits[fallback.OPENROUTER_ACCOUNT]);
  assert.equal(fallback.keyLimit({status:403,upstreamError:'Key limit exceeded (monthly limit). Manage it using https://openrouter.ai/settings/keys'}),true);
  assert.equal(fallback.keyLimit({status:403,upstreamError:'Forbidden: region not supported'}),false,'another 403 is not a quota refusal');
});
test('the key credit is read with the quota from a fixture, and never from the real key in a quota test',async t=>{
  const quota=require(path.join(codex,'claude-quota.cjs'));
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'v1230-credit-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=path.join(root,'key.json');save(file,{data:{limit:100,limit_remaining:12.5,effective_budget:{resets_at:'2026-12-01T00:00:00Z'}}});
  let restore=setEnv({LONG_TASK_OPENROUTER_KEY_FILE:file,LONG_TASK_CLAUDE_QUOTA_FILE:undefined});
  try{assert.deepEqual(await quota.openrouterCredit(),{remaining:12.5,limit:100,resetsAt:Date.parse('2026-12-01T00:00:00Z'),exhausted:false});}finally{restore();}
  restore=setEnv({LONG_TASK_OPENROUTER_KEY_FILE:undefined,LONG_TASK_CLAUDE_QUOTA_FILE:path.join(root,'quota.json')});
  try{assert.equal(await quota.openrouterCredit(),null);}finally{restore();}
});

for(const [platform,scripts] of Object.entries(PLATFORMS)){
  const pending=require(path.join(scripts,'pending-decisions.cjs')),{append}=require(path.join(scripts,'contract-state.cjs'));
  function decisionRun(t){
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'v1230-design-')),run=path.join(root,'run');fs.mkdirSync(run);
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const source=path.join(root,'jay.md');fs.writeFileSync(source,'Jay 2026-11-30: 讀單程式原樣保留 V54 版本\n');
    save(path.join(run,'contract.json'),{goal:'Finish',authorization:'Supervise',criteria:[{id:'I23',requirement:'reads',source:'spec',verify:'run'}],sources:[{path:source,sha256:sha(source)}]});
    const binding={platform,supervisorId:'supervisor-chat',executorId:'executor-chat',allowedRoots:[root],contractSha256:sha(path.join(run,'contract.json'))};
    save(path.join(run,'binding.json'),binding);save(path.join(run,'daemon-state.json'),{phase:'idle',pending:null,inflight:null});
    return {root,run,source,binding};
  }
  const impact={resources:'Staging 一台，GPU 不用',efficiency:'每張多 40 秒',alternatives:['整頁一次讀'],borrowed:{from:'V54 讀單流程',purposeDifference:'V54 為逐格比對，這次要整頁辨識'}};
  const claims=[{claim:'Claude 視覺一次最多 20 張圖',basis:'verified',source:'https://docs.anthropic.com/vision'},{claim:'切格會讓欄位對不齊',basis:'inferred'}];
  test(platform+': a delegated design names its cost, the alternatives and how sure each technical claim is',t=>{
    const f=decisionRun(t),change=value=>pending.apply(f.run,value,{binding:f.binding,at:'2026-11-30T05:00:00Z'});
    // A design decision is technical: it carries first principles and the supervisor's own expert record (Jay 2026-12-02).
    const qa=path.join(f.root,'qa','2026-11');fs.mkdirSync(qa,{recursive:true});const record=path.join(qa,'tile-read.md');
    fs.writeFileSync(record,'# 問答紀錄\n呼叫方與角度：監督，全案面\n問題：tile-read 讀單要切格還是整頁\n## 回答全文\nGitHub 現成做法：沒找到，搜尋詞 fixture，差距在本案設定。\n切格讀\n');
    const old=process.env.LONG_TASK_QA_ROOT;process.env.LONG_TASK_QA_ROOT=path.join(f.root,'qa');
    t.after(()=>{if(old===undefined)delete process.env.LONG_TASK_QA_ROOT;else process.env.LONG_TASK_QA_ROOT=old;});
    const firstPrinciples={origin:'讀單時整頁送給模型',whyWrong:'整頁時欄位對不齊',fixLayer:'送模型前的切圖',bypass:false};
    const decision=extra=>({key:'tile-read',kind:'design',ask:'讀單要切格還是整頁？',choice:'切格讀',basis:'實測欄位對齊較好',revert:'跟監督說改整頁讀',
      technical:true,firstPrinciples,qaRecords:[record],...extra});
    assert.throws(()=>change({delegate:[decision({claims})]}),/impact\.resources/);
    assert.throws(()=>change({delegate:[decision({impact:{...impact,alternatives:[]},claims})]}),/alternatives/);
    assert.throws(()=>change({delegate:[decision({impact:{...impact,borrowed:{from:'V54'}},claims})]}),/borrowed/);
    assert.throws(()=>change({delegate:[decision({impact})]}),/claims 是陣列/);
    assert.throws(()=>change({delegate:[decision({impact,claims:[{claim:'x',basis:'verified'}]})]}),/要附 source/);
    const out=change({delegate:[decision({impact,claims})]});
    const item=out.delegated.find(row=>row.key==='tile-read')||pending.load(f.run).items.find(row=>row.key==='tile-read');
    const saved=item.delegated||item;
    assert.deepEqual(saved.impact.borrowed,impact.borrowed);
    assert.deepEqual(saved.claims.map(claim=>claim.basis),['verified','inferred']);
    // A small reversible choice is a routine one: the four fields and its kind (Jay 2026-12-01 第 2 題甲).
    assert.throws(()=>change({delegate:[{key:'timeout',ask:'逾時幾分鐘？',choice:'10 分鐘',basis:'選擇原則',revert:'改回 30 分鐘',technical:false}]}),/代決要寫 kind/);
    change({delegate:[{key:'timeout',kind:'routine',ask:'逾時幾分鐘？',choice:'10 分鐘',basis:'選擇原則',revert:'改回 30 分鐘',technical:false}]});
  });
  test(platform+': a version is locked only with its measured time within the expectation',t=>{
    const f=decisionRun(t),change=value=>pending.apply(f.run,value,{binding:f.binding,at:'2026-11-30T05:00:00Z'});
    // Keeping V54 follows Jay's 11/25 words, so it is not the supervisor's technical choice.
    const decision=extra=>({key:'keep-v54',kind:'routine',technical:false,ask:'讀單程式要不要原樣保留 V54 版本？',choice:'原樣保留 V54',basis:'Jay 11/25',revert:'跟監督說解除保留',impact,claims,...extra});
    assert.throws(()=>change({delegate:[decision()]}),/lock\.efficiency/);
    assert.throws(()=>change({delegate:[decision({lock:{version:'V54',efficiency:{measuredMinutes:120.1,expectedMinutes:22.2,source:'efficiency.jsonl'}}})]}),/超過效率預期/);
    change({delegate:[decision({lock:{version:'V54',efficiency:{measuredMinutes:14,expectedMinutes:22.2,source:'efficiency.jsonl#PDS26020017'}}})]});
    const row=extra=>({id:'LOCK-'+crypto.randomUUID().slice(0,8),contractSha256:f.binding.contractSha256,
      authority:{role:'user',quote:'讀單程式原樣保留 V54 版本',at:'2026-11-30T04:00:00+08:00',locator:'Jay in supervisor chat',source:{path:f.source,sha256:sha(f.source)}},
      changes:[{action:'authorization',id:'keep-v54',scope:'讀單程式',instruction:'原樣保留 V54 版本',...extra}]});
    assert.throws(()=>append(f.run,f.binding,row()),/lock\.efficiency/,'an authorization that locks a version needs the measurement too');
    append(f.run,f.binding,row({lock:{version:'V54',efficiency:{measuredMinutes:14,expectedMinutes:22.2,source:'efficiency.jsonl'}}}));
    append(f.run,f.binding,{...row(),changes:[{action:'authorization',id:'push',scope:'release branch',instruction:'Push whenever tests pass'}]});
  });
}

