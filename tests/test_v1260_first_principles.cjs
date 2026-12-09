// v1.26.0 (Jay 2026-12-02「A」: the supervisor answers everything by first principles and puts every technical choice to
// the experts; the mainline asks the experts before it sends the supervisor a technical question). What each test pins:
// - a pending item or a delegation says whether it chooses between technical approaches, and a technical one cannot be
//   registered without where the problem starts, why the existing mechanism gives the wrong answer, the layer it fixes,
//   whether it goes around a mechanism, and the supervisor's own whole-case expert record for this very item
//   (Julie v1.7.0's jev-spec-entry recommended a path around the Jev check to Jay with no expert asked);
// - a question the mainline marks itself names whether it is technical and a technical one carries an expert record of
//   the last day; otherwise the watcher sends it back to the mainline without waking the supervisor, and the same gap
//   twice in a row reaches the supervisor (the failure loop never saw jev-spec-entry because nothing had failed).
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn}=require('node:child_process');
// Run as if from no chat, as the supervisor's own commands are checked against the calling chat.
delete process.env.CODEX_THREAD_ID;delete process.env.CODEX_SESSION_ID;delete process.env.CLAUDE_SESSION_ID;
const PLATFORMS={codex:path.resolve(__dirname,'../codex/.agents/skills/long-task-supervisor/scripts'),
  claude:path.resolve(__dirname,'../claude-code/.claude/skills/long-task-supervisor/scripts')};
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const peek=file=>{try{return read(file);}catch{return null;}};
const line=(file,value)=>fs.appendFileSync(file,JSON.stringify(value)+'\n');
const iso=ms=>new Date(ms).toISOString();
async function until(check,ms=15000){const end=Date.now()+ms;while(Date.now()<end){if(check())return;await new Promise(resolve=>setTimeout(resolve,50));}throw Error('Timed out');}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// An expert record as tech-experts writes it: the question package first, then the answer.
function qaRoot(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v1260-qa-'))),old=process.env.LONG_TASK_QA_ROOT;
  process.env.LONG_TASK_QA_ROOT=root;
  t.after(()=>{if(old===undefined)delete process.env.LONG_TASK_QA_ROOT;else process.env.LONG_TASK_QA_ROOT=old;fs.rmSync(root,{recursive:true,force:true});});
  const write=(name,body)=>{const dir=path.join(root,'2026-12');fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,name);fs.writeFileSync(file,body);return file;};
  return {root,write};
}
const firstPrinciples={origin:'規格檔送 Jev 入口時被當成同事的請求',whyWrong:'Jev 題庫沒有規格文件語境，改動句被判成寫入請求',fixLayer:'Jev 的放行規則',bypass:false};

for(const [platform,scripts] of Object.entries(PLATFORMS)){
  const pending=require(path.join(scripts,'pending-decisions.cjs'));
  function ledgerRun(t){
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v1260-pending-'))),run=path.join(root,'run');fs.mkdirSync(run);
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const source=path.join(root,'spec.md');fs.writeFileSync(source,'S3-2 規格檔要過 Jev 入口檢查\n');
    save(path.join(run,'contract.json'),{goal:'Finish',authorization:'Supervise',criteria:[{id:'S3-2',requirement:'spec through Jev',source:'spec',verify:'run'}],sources:[{path:source,sha256:sha(source)}]});
    const binding={platform,supervisorId:'supervisor-chat',executorId:'executor-chat',allowedRoots:[root],contractSha256:sha(path.join(run,'contract.json'))};
    save(path.join(run,'binding.json'),binding);save(path.join(run,'daemon-state.json'),{phase:'idle',pending:null,inflight:null});
    return value=>pending.apply(run,value,{binding,at:'2026-12-02T03:00:00Z'});
  }
  const jev=extra=>({key:'jev-spec-entry',kind:'acceptance',criteria:['S3-2'],ask:'規格改動句被 Jev 擋下怎麼辦？',recommend:'在 Jev 那一層定義規格語境的放行規則',
    why:'改驗收要你同意',options:['A 在 Jev 那一層定義放行規則','B 規格檔不過 Jev 入口'],...extra});

  test(platform+': a technical recommendation names its root cause and the supervisor\'s own expert record for this item',t=>{
    const qa=qaRoot(t),change=ledgerRun(t);
    const whole=qa.write('2026-12-02_系統整合_jev.md','# 2026-12-02 系統整合 測試題\n呼叫方與角度：監督，全案面\n問題：jev-spec-entry 規格改動句被擋\n## 回答全文\nGitHub 現成做法：沒找到，搜尋詞 fixture，差距在本案設定。\n在 Jev 那一層定義\n');
    const other=qa.write('2026-12-02_系統整合_other.md','# 2026-12-02 系統整合 測試題\n呼叫方與角度：監督，全案面\n問題：另一題\n## 回答全文\nGitHub 現成做法：沒找到，搜尋詞 fixture，差距在本案設定。\n無關\n');
    const pending=qa.write('2026-12-02_系統整合_wip.md','# 2026-12-02 系統整合 測試題\n呼叫方與角度：監督，全案面\n問題：jev-spec-entry\n## 回答全文\n\n作答中\n');
    const executorAngle=qa.write('2026-12-02_系統整合_exec.md','# 2026-12-02 系統整合 測試題\n呼叫方與角度：執行主線，執行面\n問題：jev-spec-entry\n## 回答全文\nGitHub 現成做法：沒找到，搜尋詞 fixture，差距在本案設定。\n照做\n');
    assert.throws(()=>change({raise:[jev()]}),/要寫 technical/,'every item says whether it is technical');
    assert.throws(()=>change({raise:[jev({technical:true})]}),/firstPrinciples/);
    assert.throws(()=>change({raise:[jev({technical:true,firstPrinciples:{...firstPrinciples,bypass:{mechanism:'Jev 入口檢查'}}})]}),/whyNotRoot/,'going around a mechanism says why the root layer cannot be fixed');
    assert.throws(()=>change({raise:[jev({technical:true,firstPrinciples})]}),/先以全案面問專家/,'no expert asked');
    assert.throws(()=>change({raise:[jev({technical:true,firstPrinciples,qaRecords:[other]})]}),/沒寫這題的代號/,'a record of another question');
    assert.throws(()=>change({raise:[jev({technical:true,firstPrinciples,qaRecords:[pending]})]}),/作答中/);
    assert.throws(()=>change({raise:[jev({technical:true,firstPrinciples,qaRecords:[executorAngle]})]}),/全案面/,'the supervisor asks on the whole case');
    const out=change({raise:[jev({technical:true,firstPrinciples,qaRecords:[whole]})]});
    assert.deepEqual(out.raised,['jev-spec-entry']);
  });

  test(platform+': a delegated design is always technical, and a routine decision says it is not',t=>{
    const qa=qaRoot(t),change=ledgerRun(t);
    const record=qa.write('2026-12-02_infra_timeout.md','# 2026-12-02 系統整合 測試題\n呼叫方與角度：監督，全案面\n問題：worker-timeout 逾時怎麼解\n## 回答全文\nGitHub 現成做法：沒找到，搜尋詞 fixture，差距在本案設定。\n拆成兩段\n');
    const design={key:'worker-timeout',kind:'design',ask:'評估工作逾時怎麼解？',choice:'拆成兩段',basis:'專家建議',revert:'改回單段',
      impact:{resources:'不增加',efficiency:'每件少 3 分',alternatives:['放大逾時'],borrowed:false},claims:[]};
    assert.throws(()=>change({delegate:[{...design,technical:false}]}),/design 是技術路線的選擇/);
    const out=change({delegate:[{...design,technical:true,firstPrinciples,qaRecords:[record]}]});
    assert.deepEqual(out.delegatedKeys,['worker-timeout']);
    assert.throws(()=>change({delegate:[{key:'retry',kind:'routine',ask:'重試幾次？',choice:'2 次',basis:'代決原則',revert:'改回 0'}]}),/要寫 technical/);
    assert.deepEqual(change({delegate:[{key:'retry',kind:'routine',ask:'重試幾次？',choice:'2 次',basis:'代決原則',revert:'改回 0',technical:false}]}).delegatedKeys,['retry']);
  });
}

test('a question the mainline marks itself is technical or not, and a technical one carries a recent expert record',t=>{
  const qa=qaRoot(t),{questionGate}=require(path.join(PLATFORMS.codex,'rework.cjs'));
  const record=qa.write('2026-12-02_AI應用技術_q.md','# 2026-12-02 系統整合 測試題\n呼叫方與角度：執行主線，執行面\n## 回答全文\nGitHub 現成做法：沒找到，搜尋詞 fixture，差距在本案設定。\n可行\n');
  assert.match(questionGate({}),/technical/);
  assert.equal(questionGate({technical:false}),null);
  assert.match(questionGate({technical:true}),/先問專家/);
  assert.equal(questionGate({technical:true,qaRecords:[record]}),null);
  assert.match(questionGate({technical:true,qaRecords:[record]},Date.now()+2*86400000),/早於/,'a record from days before is not this question\'s');
});

function fixture(final){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'codex-v1260-')));
  const home=path.join(root,'codex-home'),source=path.join(root,'source.txt');fs.writeFileSync(source,'Keep the work moving\n');
  const contract={goal:'Finish',authorization:'Isolated QA',criteria:[{id:'A1',requirement:'Keep work moving',source:'source.txt:1',verify:'Replay'}],sources:[{path:source,sha256:sha(source)}]};
  const run=path.join(root,'run');fs.mkdirSync(run);save(path.join(run,'contract.json'),contract);
  const binding={platform:'codex',projectRoot:root,allowedRoots:[root,run],supervisorId:'supervisor-qa',executorId:'executor-qa',callerTurnId:'supervisor-turn',
    contractSha256:sha(path.join(run,'contract.json')),createdAt:iso(Date.now()-60000),modelPolicy:'automatic'};
  save(path.join(run,'binding.json'),binding);
  save(path.join(run,'daemon-state.json'),{phase:'starting',cursor:null,seen:[],messages:[],pending:null,inflight:null,reads:0,starts:0,
    lastExecutorActivityAt:Date.now(),lastProgressReviewAt:Date.now()});
  const day=new Date(),dir=path.join(home,'sessions',String(day.getFullYear()),String(day.getMonth()+1).padStart(2,'0'),String(day.getDate()).padStart(2,'0'));
  fs.mkdirSync(dir,{recursive:true});
  for(const id of ['executor-qa','supervisor-qa']){
    const log=path.join(dir,'rollout-t-'+id+'.jsonl');
    line(log,{timestamp:binding.createdAt,type:'session_meta',payload:{id}});
    line(log,{timestamp:binding.createdAt,type:'turn_context',payload:{turn_id:id+'-turn',model:'anthropic/claude-opus-5-5',effort:'xhigh',approval_policy:'never'}});
  }
  const sent=path.join(root,'sent.json'),mockFile=path.join(root,'mock.json'),usage=path.join(root,'usage.jsonl');
  fs.writeFileSync(usage,JSON.stringify({conversationId:'unrelated',status:200})+'\n');
  save(mockFile,{supervisorId:binding.supervisorId,executorId:binding.executorId,final});
  const env={...process.env,CODEX_HOME:home,CODEX_APP_TOOLS_SERVER_PATH:path.join(__dirname,'mock-codex-app-server.cjs'),MOCK_CODEX_FIXTURE:mockFile,MOCK_CODEX_SENT:sent,
    OPENCODEX_MODEL_CATALOG:path.join(__dirname,'fixtures/model-routing-catalog.json'),OPENCODEX_USAGE_FILE:usage,OPENCODEX_QUOTA_FILE:path.join(root,'quota-cache.json'),
    OPENCODEX_HOME:path.join(root,'opencodex'),CHROME_RELAY_BIN:path.join(root,'no-relay'),CODEX_WATCH_IDLE_SLEEP_MS:'200',CODEX_SUPERVISOR_DECISION_POLL_MS:'100',
    LONG_TASK_HOME:path.join(root,'long-task-home')};
  delete env.CODEX_THREAD_ID;delete env.CODEX_TURN_ID;
  let child;
  return {run,statePath:path.join(run,'daemon-state.json'),
    start(){child=spawn(process.execPath,[path.join(PLATFORMS.codex,'native-watch.cjs'),run],{env,stdio:['ignore','pipe','pipe']});},
    calls(){const file=sent+'.args.json';return fs.existsSync(file)?read(file):[];},
    async stop(){if(child?.exitCode===null){child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));}fs.rmSync(root,{recursive:true,force:true});}};
}

test('a technical question without experts goes back to the mainline and the supervisor is not woken',async t=>{
  qaRoot(t);
  const f=fixture('規格改動句被 Jev 擋下，要不要讓規格檔不過 Jev？\nLONG_TASK_EVENT {"kind":"question","technical":true}');
  try{
    f.start();
    await until(()=>f.calls().some(call=>/LONG_TASK_QUESTION_GATE/.test(call.prompt||'')));
    const notes=f.calls().filter(call=>/LONG_TASK_QUESTION_GATE/.test(call.prompt||''));
    assert.deepEqual(notes.map(call=>call.threadId),['executor-qa']);
    assert.match(notes[0].prompt,/先問專家/);
    await delay(800);
    assert.equal(peek(f.statePath)?.pending,null,'the supervisor is not woken for it');
    assert.ok(!f.calls().some(call=>call.threadId==='supervisor-qa'&&call.model),'no supervisor review was started');
  }finally{await f.stop();}
});

test('a technical question with a recent expert record reaches the supervisor',async t=>{
  const qa=qaRoot(t),record=qa.write('2026-12-02_AI應用技術_jev.md','# 2026-12-02 系統整合 測試題\n呼叫方與角度：執行主線，執行面\n## 回答全文\nGitHub 現成做法：沒找到，搜尋詞 fixture，差距在本案設定。\n在 Jev 那一層定義\n');
  const f=fixture('Jev 放行規則要你選\nLONG_TASK_EVENT '+JSON.stringify({kind:'question',technical:true,qaRecords:[record]}));
  try{
    f.start();
    await until(()=>peek(f.statePath)?.pending?.kind==='question');
    assert.ok(!f.calls().some(call=>/LONG_TASK_QUESTION_GATE/.test(call.prompt||'')));
  }finally{await f.stop();}
});


// Claude Code has no watcher message to the mainline: the gate sits in handoff.cjs prepare, which the mainline runs to
// send a question, so the mainline reads what is missing at once and the supervisor is not woken.
function claudeRun(t){
  const {execFileSync}=require('node:child_process');
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'claude-v1260-'))),project=path.join(root,'config','projects','qa');fs.mkdirSync(project,{recursive:true});
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'source.md');fs.writeFileSync(source,'Criterion\n');
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID(),marker='LONG_TASK_BIND:'+crypto.randomUUID();
  line(path.join(project,supervisorId+'.jsonl'),{type:'user',sessionId:supervisorId,cwd:root,entrypoint:'claude-desktop'});
  line(path.join(project,executorId+'.jsonl'),{type:'user',sessionId:executorId,cwd:root,entrypoint:'claude-desktop',message:{content:[{type:'text',text:marker}]}});
  const run=path.join(root,'run'),input=path.join(root,'input.json');
  save(input,{dispatchAudit:false,loginSites:[],deploy:null,projectRoot:root,allowedRoots:[root],supervisorId,supervisorDesktopId:'local_'+crypto.randomUUID(),executorId,executorDesktopId:'local_'+crypto.randomUUID(),executorMarker:marker,executorPrompt:marker+' test',contract:{goal:'Ask well',authorization:'Isolated QA',criteria:[{id:'A1',requirement:'One event',source:'source.md:1',verify:'Read state'}],sources:[{path:source,sha256:sha(source)}]}});
  const env={...process.env,CLAUDE_CONFIG_DIR:path.join(root,'config'),CLAUDE_SESSION_ID:supervisorId,CLAUDE_HANDOFF_WAIT_MS:'200'};
  execFileSync(process.execPath,[path.join(PLATFORMS.claude,'supervise.cjs'),'init',run,input],{env});
  const prepare=fields=>{
    const id=crypto.randomUUID(),file=path.join(root,id+'.json');save(file,{id,kind:'question',text:'Jev 放行規則要你選',...fields});
    try{return {id,out:JSON.parse(execFileSync(process.execPath,[path.join(PLATFORMS.claude,'handoff.cjs'),'prepare',run,file],{env,encoding:'utf8',stdio:['ignore','pipe','pipe']}))};}
    catch(error){return {id,error:String(error.stderr)};}
  };
  return {run,prepare,state:()=>read(path.join(run,'daemon-state.json'))};
}

test('claude: a technical question without experts goes back to the mainline, and the same gap twice reaches the supervisor',t=>{
  qaRoot(t);
  const f=claudeRun(t);
  const first=f.prepare({technical:true});
  assert.match(first.error,/LONG_TASK_QUESTION_GATE：.*先問專家/);
  assert.equal(f.state().pending,null,'the supervisor is not woken for it');
  assert.ok(!fs.existsSync(path.join(f.run,'handoff-'+first.id+'.json')),'nothing is saved, so the mainline may resend the same id');
  const again=f.prepare({technical:true});
  assert.equal(again.out.ready,true);
  assert.match(f.state().pending.questionGate,/先問專家/,'the supervisor sees what was missing');
});

test('claude: a technical question with a recent expert record reaches the supervisor at once',t=>{
  const qa=qaRoot(t),record=qa.write('2026-12-02_AI應用技術_jev.md','# 2026-12-02 系統整合 測試題\n呼叫方與角度：執行主線，執行面\n## 回答全文\nGitHub 現成做法：沒找到，搜尋詞 fixture，差距在本案設定。\n在 Jev 那一層定義\n');
  const f=claudeRun(t);
  assert.match(f.prepare({}).error,/technical/);
  const sent=f.prepare({technical:true,qaRecords:[record]});
  assert.equal(sent.out.ready,true);
  assert.equal(f.state().pending.questionGate,undefined);
});

