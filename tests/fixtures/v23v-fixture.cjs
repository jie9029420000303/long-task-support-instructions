'use strict';
// Shared set-up for the v23 verification tests: the same isolated Codex V4 run the group 23 tests build (temp run, a
// stand-in Telegram, its own notify.json, this process acting as the supervisor chat), exported so more cases can use it.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),http=require('node:http');
const {spawn,spawnSync}=require('node:child_process');
const dir=path.resolve(__dirname,'..','..','codex/.agents/skills/long-task-supervisor/scripts');
const issues=require(path.join(dir,'skill-issues.cjs'));
const save=(file,data)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof data==='string'?data:JSON.stringify(data)+'\n');return file;};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const iso=t=>new Date(t).toISOString();
const MIN=60000;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,what=()=>'',ms=20000){
  const end=Date.now()+ms;
  while(Date.now()<end){try{if(await check())return;}catch{}await delay(50);}
  throw Error('Timed out: '+check+'\n'+what());
}
function setEnv(values){
  const old=Object.fromEntries(Object.keys(values).map(key=>[key,process.env[key]]));
  for(const [key,value] of Object.entries(values))if(value===undefined)delete process.env[key];else process.env[key]=value;
  return ()=>{for(const [key,value] of Object.entries(old))if(value===undefined)delete process.env[key];else process.env[key]=value;};
}
async function telegram(){
  const messages=[];
  const server=http.createServer((req,res)=>{let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{
    messages.push(JSON.parse(body||'{}'));res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,result:{}}));});});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {messages,url:'http://127.0.0.1:'+server.address().port,close:()=>new Promise(resolve=>server.close(resolve))};
}
const pushes=bot=>bot.messages.filter(item=>String(item.text).startsWith('【長任務技能錯誤登記送不到】'));
async function fixture(t,{log='log-'+crypto.randomUUID(),binding:extra={}}={}){
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'lt23v-')),run=path.join(root,'run'),base=Date.now();
  fs.mkdirSync(run);
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID();
  const source=save(path.join(root,'qa.txt'),'Read the watcher.\n'),prompt=save(path.join(run,'executor-prompt.txt'),'isolated');
  const executorLog=save(path.join(root,executorId+'.jsonl'),{type:'user',sessionId:executorId,cwd:root,message:{content:[{type:'text',text:'isolated'}]}});
  const supervisorLog=save(path.join(root,supervisorId+'.jsonl'),{type:'user',sessionId:supervisorId,cwd:root});
  const contract=save(path.join(run,'contract.json'),{goal:'把技能錯誤送到紀錄對話',authorization:'Isolated local test',sources:[{path:source,sha256:sha(source)}],
    criteria:[{id:'A',requirement:'Read the watcher',source:'qa.txt:1',verify:'Read',verificationPlan:{checkAt:'criterion'}}]});
  const binding={platform:'codex',workflowRevision:4,workflowVersion:11,supervisorId,executorId,executorLog,supervisorLog,createdAt:iso(base),
    projectRoot:root,allowedRoots:[root],contractSha256:sha(contract),promptSha256:sha(prompt),callerTurnId:crypto.randomUUID(),
    executorDesktopId:'local_'+executorId,loginSites:[],...extra};
  for(const [key,value] of Object.entries(binding))if(value===undefined)delete binding[key];
  save(path.join(run,'binding.json'),binding);
  save(path.join(run,'daemon-state.json'),{phase:'watching',seen:[],pending:null,inflight:null,cursor:null,messages:[],starts:0,reads:0,
    executorOffset:fs.statSync(executorLog).size,threadTitles:{executor:'技能錯誤登記測試任務',supervisor:'技能錯誤登記測試監督'}});
  const evidence=save(path.join(root,'watch-log.txt'),'native-watch restarted every 50 seconds\n'),retro=save(path.join(run,'結案檢討.md'),'改版建議\n');
  const bot=await telegram(),config=path.join(root,'notify.json');
  const configure=more=>save(config,{telegram:{keychainService:'qa.telegram',keychainAccount:'qa',chatId:'4242'},...more});
  configure(log?{skillIssueThread:log}:{});
  const env={LONG_TASK_HOME:path.join(root,'home'),LONG_TASK_NOTIFY_CONFIG:config,LONG_TASK_TELEGRAM_TOKEN:'123:qa-token',LONG_TASK_TELEGRAM_API:bot.url,
    LONG_TASK_NOTIFY_RETRY_MS:'10',LONG_TASK_TELEMETRY_DIR:path.join(root,'metrics'),CODEX_HOME:path.join(root,'codex-home')};
  const restore=setEnv({...env,LONG_TASK_NOTIFY_DISABLE:undefined,CODEX_THREAD_ID:supervisorId,CODEX_SESSION_ID:undefined,CLAUDE_SESSION_ID:undefined});
  const children=[];
  t.after(async()=>{
    for(const child of children)if(child.exitCode===null&&!child.signalCode)child.kill('SIGTERM');
    await until(()=>children.every(child=>child.exitCode!==null||child.signalCode));
    restore();await bot.close();fs.rmSync(root,{recursive:true,force:true});
  });
  const error=(more={})=>({key:'watch-crash',occurredAt:iso(base-40*MIN),symptom:'背景監看每 50 秒重啟一次',stalledMinutes:20,skillFiles:['native-watch.cjs'],
    impact:'執行對話的提問 25 分鐘沒送到監督',rootCause:'送達不明時沒有讀回就重送',fix:'改成證明遺失才重送',fixedAt:iso(base-10*MIN),
    evidence:[{path:evidence,sha256:sha(evidence)}],...more});
  const incident=(id,more)=>({id,executorId,supervisorId,detectedAt:iso(base-30*MIN),since:iso(base-31*MIN),kind:'watcher_dead',...more});
  const incidents=list=>save(path.join(run,'watch-incidents.json'),{events:list});
  const ledger=()=>read(path.join(run,'skill-issues.json'));
  const item=(type,key)=>ledger().items.find(row=>row.type===type&&row.key===key);
  const cli=(command,args,who=supervisorId,more={})=>{
    const env={...process.env,CODEX_THREAD_ID:who,...more};delete env.NODE_TEST_CONTEXT;
    for(const [key,value] of Object.entries(more))if(value===undefined)delete env[key];
    return spawnSync(process.execPath,[path.join(dir,'supervise.cjs'),command,run,...args],{env,encoding:'utf8',timeout:30000});
  };
  const register=(input,who,more)=>cli('skill-issue',[save(path.join(root,'input-'+crypto.randomUUID()+'.json'),input)],who,more);
  return {root,run,base,binding,bot,config,configure,env,evidence,retro,error,incident,incidents,ledger,item,log,supervisorId,executorId,children,cli,register};
}
function app(){
  const io={sent:[],visible:true,gone:false,fail:null,
    send:async(thread,prompt)=>{if(io.fail){const message=io.fail;io.fail=null;throw Error(message);}io.sent.push({thread,prompt});},
    confirmed:async(thread,id)=>io.visible&&io.sent.some(item=>item.thread===thread&&item.prompt.split('\n')[0]==='LONG_TASK_DELIVERY:'+id),
    lost:async()=>io.gone};
  return io;
}
// The real watcher with the mock App server. calls: every tool call with its thread (MOCK_CODEX_CALLS).
function watch(f,mock={},more={}){
  const fixture=save(path.join(f.root,'mock.json'),{executorId:f.executorId,supervisorId:f.supervisorId,noTurn:true,...mock}),sent=path.join(f.root,'sent.json');
  const callsFile=path.join(f.root,'calls.jsonl');
  const env={PATH:process.env.PATH,TMPDIR:os.tmpdir(),HOME:f.root,LANG:process.env.LANG||'en_US.UTF-8',...f.env,CODEX_HOME:f.root,
    OPENCODEX_OCX_BIN:path.join(f.root,'no-ocx'),CODEX_WATCH_IDLE_SLEEP_MS:'150',CODEX_SUPERVISOR_DECISION_POLL_MS:'100',LONG_TASK_LOST_IDLE_MS:'1',
    CODEX_APP_TOOLS_SERVER_PATH:path.join(__dirname,'..','mock-codex-app-server.cjs'),MOCK_CODEX_FIXTURE:fixture,MOCK_CODEX_SENT:sent,MOCK_CODEX_CALLS:callsFile,...more};
  for(const [key,value] of Object.entries(env))if(value===undefined)delete env[key];
  let output='';
  const child=spawn(process.execPath,[path.join(dir,'native-watch.cjs'),f.run],{env,stdio:['ignore','pipe','pipe']});
  f.children.push(child);for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>output+=chunk);
  const calls=()=>{try{return fs.readFileSync(callsFile,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));}catch{return [];}};
  const daemon=()=>{try{return read(path.join(f.run,'daemon-state.json'));}catch{return {};}};
  return {child,calls,daemon,output:()=>output};
}
module.exports={dir,issues,save,read,sha,iso,MIN,delay,until,setEnv,telegram,pushes,fixture,app,watch};

