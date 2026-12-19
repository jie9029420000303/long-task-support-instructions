'use strict';
// add-root (V4 #013, r3 F5). binding.allowedRoots used to be written only at init, so an open task had no way to take on
// another work folder: the supervisor had to stop the task, or a worker reached outside the roots with no record. These
// tests pin the entry point added for it. A folder in a linked worktree of the authorized repository is the same
// repository, so the supervisor registers it with its use. Another repository or a folder outside Git widens what the
// task may touch and needs Jay's own words, tied to his message or to a saved original the same way amendments and
// pending answers are. Links, a borrowed .git, other callers and a closed task are refused, and the watchers already
// running take a new root on their next pass.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const crypto=require('node:crypto'),{spawn,spawnSync,execFileSync}=require('node:child_process');
const ROOT=path.resolve(__dirname,'..');
const PLATFORMS=[['codex','codex/.agents'],['claude-code','claude-code/.claude']];
const scriptsOf=prefix=>path.join(ROOT,prefix,'skills/long-task-supervisor/scripts');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const save=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value,null,2)+'\n');return file;};
const clean={...process.env};
for(const key of ['CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID','LONG_TASK_HOME'])delete clean[key];
const git=(cwd,...args)=>execFileSync('git',['-c','commit.gpgsign=false','-c','init.defaultBranch=main',...args],{cwd,encoding:'utf8',
  env:{...clean,GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@t',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@t'}}).trim();
function repo(dir){fs.mkdirSync(dir,{recursive:true});git(dir,'init','-q');fs.writeFileSync(path.join(dir,'a.txt'),dir);git(dir,'add','.');git(dir,'commit','-qm','a');return dir;}
const temp=(t,prefix)=>{const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),prefix)));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(check,what,ms=15000){const end=Date.now()+ms;while(Date.now()<end){if(check())return;await delay(60);}throw Error('Timed out: '+what);}
// One open task. The authorized repository R is the project root. Outside the roots sit two linked worktrees of R,
// another repository, a folder whose .git file names R's Git directory, a link to a worktree and plain folders.
function task(t,platform,prefix){
  const top=temp(t,'add-root-'),scripts=scriptsOf(prefix),outside=path.join(top,'outside'),run=path.join(top,'run'),at=name=>path.join(outside,name);
  fs.mkdirSync(outside);fs.mkdirSync(run);
  const R=repo(path.join(top,'repo'));
  git(R,'worktree','add','-q',at('wt'));git(R,'worktree','add','-q',at('wt2'));fs.mkdirSync(at('wt2/sub'));
  repo(at('other'));
  fs.mkdirSync(at('fake'));fs.writeFileSync(at('fake/.git'),'gitdir: '+path.join(R,'.git')+'\n');
  fs.symlinkSync(at('wt'),at('link'));
  for(const name of ['plain','plain2'])fs.mkdirSync(at(name));
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID(),source=save(path.join(run,'input.md'),'本機驗收');
  save(path.join(run,'contract.json'),{goal:'本機驗收',authorization:'本機作業',criteria:[{id:'A',mainPath:true,requirement:'可登入',verify:'讀回帳號',source:'input.md'}],
    principles:[{id:'private',quote:'不公開',scope:['A']}],sources:[{path:source,sha256:sha(source)}]});
  const log=platform==='codex'?path.join(run,'sessions/2026/12/16/rollout-2026-12-16T00-00-00-'+supervisorId+'.jsonl'):path.join(run,'supervisor.jsonl');
  save(log,platform==='codex'?JSON.stringify({type:'session_meta',payload:{id:supervisorId}})+'\n':'');
  const binding={platform,workflowVersion:11,workflowRevision:4,supervisorId,supervisorLog:log,executorId,executorLog:save(path.join(run,'executor.jsonl'),''),
    projectRoot:R,allowedRoots:[R,run],contractSha256:sha(path.join(run,'contract.json')),createdAt:new Date().toISOString()};
  save(path.join(run,'binding.json'),binding);
  save(path.join(run,'daemon-state.json'),{phase:'watching',seen:[],messages:[],resolved:{}});
  const env={...clean,CODEX_HOME:run,CLAUDE_CONFIG_DIR:run},caller=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
  function cli(command,args,who){
    const p=spawnSync(process.execPath,[path.join(scripts,'supervise.cjs'),command,run,...args],{encoding:'utf8',timeout:30000,env:{...env,...(who?{[caller]:who}:{})}});
    return p.status===0?JSON.parse(p.stdout):{error:(p.stderr||'').trim()||'exit '+p.status};
  }
  const addRoot=(input,who=supervisorId)=>cli('add-root',[save(path.join(top,'input-'+crypto.randomUUID()+'.json'),input)],who);
  const say=row=>fs.appendFileSync(log,JSON.stringify({timestamp:new Date().toISOString(),...row})+'\n');
  // Jay types words into the supervisor chat in the turn now running, recorded as each platform records them.
  function jay(words){
    if(platform!=='codex')return say({type:'user',sessionId:supervisorId,message:{role:'user',content:words}});
    const turn='turn-'+crypto.randomUUID();
    say({type:'event_msg',payload:{type:'task_started',turn_id:turn,turn_attribution:{turn_id:turn,turn_trigger:'composer'}}});
    say({type:'response_item',payload:{type:'message',id:'msg_'+crypto.randomUUID(),role:'user',content:[{type:'input_text',text:words}],
      internal_chat_message_metadata_passthrough:{turn_id:turn,content_item_metadata:[{provenance:{type:'user'}}]}}});
    say({type:'event_msg',payload:{type:'item_completed',thread_id:supervisorId,turn_id:turn,item:{type:'UserMessage',client_id:'client',content:[{type:'text',text:words}]}}});
  }
  // The supervisor's turn with those words is over: on Codex a new turn starts, on Claude Code the reply ends the turn.
  function turnEnds(){
    if(platform!=='codex')return say({type:'assistant',sessionId:supervisorId,message:{role:'assistant',content:[{type:'text',text:'好'}],stop_reason:'end_turn'}});
    const turn='turn-'+crypto.randomUUID();
    say({type:'event_msg',payload:{type:'task_started',turn_id:turn,turn_attribution:{turn_id:turn,turn_trigger:'composer'}}});
  }
  const records=()=>{const file=path.join(run,'allowed-roots.jsonl');return fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').map(line=>JSON.parse(line)):[];};
  return {top,run,R,at,binding,supervisorId,executorId,cli,addRoot,jay,turnEnds,records,roots:()=>read(path.join(run,'binding.json')).allowedRoots};
}
for(const [platform,prefix] of PLATFORMS){
  test(platform+' / a linked worktree of the authorized repository is registered by the supervisor with its use, on every lane, and shown in status',t=>{
    // The same repository needs no new grant from Jay, but an open task had no way at all to take on a second worktree.
    const f=task(t,platform,prefix),wt=f.at('wt');
    const lane=path.join(f.run,'lanes','B');
    save(path.join(lane,'binding.json'),{...f.binding,executorId:'lane-b',allowedRoots:[...f.binding.allowedRoots,lane],lane:{id:'B',task:f.run,integratorId:f.executorId,environment:null}});
    save(path.join(f.run,'lanes.json'),{limit:2,confirmations:[],lanes:[{id:'B',run:lane,executorId:'lane-b',environment:null}]});
    const added=f.addRoot({path:wt,purpose:'在獨立 worktree 修匯出'});
    assert.equal(added.registered,true,added.error);
    assert.deepEqual([added.route,added.repo,added.realPath,added.lanes],['same-repo',f.R,wt,['main','B']]);
    assert.match(added.note,/監督判定既有授權涵蓋/);
    assert.deepEqual(f.roots(),[f.R,f.run,wt]);
    assert.deepEqual(read(path.join(lane,'binding.json')).allowedRoots,[f.R,f.run,lane,wt]);
    const [row]=f.records();
    assert.deepEqual([row.path,row.realPath,row.repo,row.purpose,row.route,row.by],[wt,wt,f.R,'在獨立 worktree 修匯出','same-repo',f.supervisorId]);
    assert(Number.isFinite(Date.parse(row.at)));
    const status=f.cli('status',[]);
    assert.deepEqual((status.addedRoots||[]).map(r=>[r.path,r.purpose,r.route]),[[wt,'在獨立 worktree 修匯出','same-repo']],status.error);
    // A folder inside another listed worktree belongs to the same repository too.
    const sub=f.addRoot({path:f.at('wt2/sub'),purpose:'放實測輸出'});
    assert.deepEqual([sub.route,sub.repo,sub.realPath],['same-repo',f.R,f.at('wt2/sub')],sub.error);
    // Registered once is enough: there is nothing left to add.
    assert.match(f.addRoot({path:wt,purpose:'再登記一次'}).error,/已在任務允許範圍內，不必登記/);
  });
  test(platform+' / another repository or a folder outside Git needs Jay\'s own words, from this turn or a saved original',t=>{
    // Such a folder widens what the task may touch. The supervisor's judgment alone cannot grant it, and words that are
    // not Jay's, or his words from a turn that has ended, must not stand for a new grant.
    const f=task(t,platform,prefix),other=f.at('other'),purpose='讀 other repo 的匯出格式',quote='other 那個 repo 可以讀';
    assert.match(f.addRoot({path:other,purpose}).error,/要附使用者本人原話 quote/);
    assert.match(f.addRoot({path:other,purpose,quote}).error,/quote 不是使用者本回合傳給監督的原話/);
    const words=save(path.join(f.run,'jay.md'),'Jay 12/16：other 那個 repo 可以讀，只看匯出格式。');
    assert.match(f.addRoot({path:other,purpose,quote,source:{path:words,sha256:'0'.repeat(64)}}).error,/User source missing, outside allowed roots or changed/);
    const viaSource=f.addRoot({path:other,purpose,quote,source:{path:words,sha256:sha(words)}});
    assert.deepEqual([viaSource.route,viaSource.repo,viaSource.authority?.source],['user',other,{path:words,sha256:sha(words)}],viaSource.error);
    // Jay's message in this supervisor turn, read from the platform's own record of the chat.
    f.jay('plain 資料夾可以拿來放匯出檔。');
    const viaChat=f.addRoot({path:f.at('plain'),purpose:'放匯出檔',quote:'plain 資料夾可以拿來放匯出檔。'});
    assert.deepEqual([viaChat.route,viaChat.repo,viaChat.authority?.proof?.kind,viaChat.authority?.proof?.session],['user',null,'native',f.supervisorId],viaChat.error);
    // The same kind of words from a turn that is over do not grant another folder.
    f.jay('plain2 也可以用。');f.turnEnds();
    assert.match(f.addRoot({path:f.at('plain2'),purpose:'備用',quote:'plain2 也可以用。'}).error,/quote 不是使用者本回合傳給監督的原話/);
    assert.deepEqual(f.records().map(r=>[r.realPath,r.route]),[[other,'user'],[f.at('plain'),'user']]);
    assert.deepEqual(f.roots(),[f.R,f.run,other,f.at('plain')]);
  });
  test(platform+' / a link, a borrowed .git, another caller, a missing use, a wrong path and a closed task are refused',t=>{
    // Each would record a root nobody checked. A link names one folder and opens another. A .git file pointing at the
    // authorized repository borrows its history without being one of its worktrees, so even Jay's words do not make it
    // one. Only the supervisor's own chat speaks for the task, a root with no stated use cannot be reviewed, and a
    // stopped or accepted task takes no new roots.
    const f=task(t,platform,prefix),wt=f.at('wt'),purpose='修匯出';
    const linked=f.addRoot({path:f.at('link'),purpose}).error||'';
    assert.ok(linked.includes('路徑經過符號連結，實際位置是 '+wt),linked);
    const words=save(path.join(f.run,'jay.md'),'Jay：fake 可以用');
    assert.match(f.addRoot({path:f.at('fake'),purpose,quote:'fake 可以用',source:{path:words,sha256:sha(words)}}).error,/\.git 借用另一個 Git 庫/);
    assert.match(f.addRoot({path:wt,purpose},null).error,/只限監督對話執行/);
    assert.match(f.addRoot({path:wt,purpose},f.executorId).error,/只限監督對話執行/);
    assert.match(f.addRoot({path:wt}).error,/請寫明用途 purpose/);
    for(const where of ['outside/wt',f.at('missing'),path.join(f.R,'a.txt')])assert.match(f.addRoot({path:where,purpose}).error,/path 要寫已存在資料夾的絕對路徑/,where);
    fs.mkdirSync(path.join(f.R,'docs'));
    assert.match(f.addRoot({path:path.join(f.R,'docs'),purpose}).error,/已在任務允許範圍內，不必登記/);
    fs.writeFileSync(path.join(f.run,'STOP'),'stop\n');
    assert.match(f.addRoot({path:wt,purpose}).error,/任務已停止或已驗收/);
    fs.unlinkSync(path.join(f.run,'STOP'));
    save(path.join(f.run,'daemon-state.json'),{phase:'accepted',seen:[],messages:[],resolved:{}});
    assert.match(f.addRoot({path:wt,purpose}).error,/任務已停止或已驗收/);
    assert.deepEqual([f.roots(),f.records()],[[f.R,f.run],[]]);
  });
}
// The watchers read the binding once when they start. A root added while they run is read back on their next pass;
// without that, a ruling or a work package in the new root is refused until someone restarts the watcher.
// One cleanup per watcher test: stop the watcher and wait for it to exit, then remove the folders. A watcher still
// writing while its folder is removed leaves the removal half done and keeps the test process alive.
function watcherScratch(t,...prefixes){
  const dirs=prefixes.map(prefix=>fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),prefix)))),watcher={child:null};
  t.after(async()=>{
    const child=watcher.child,running=()=>child&&child.exitCode===null&&child.signalCode===null;
    if(running()){
      const exited=new Promise(resolve=>child.once('exit',resolve));
      child.kill('SIGTERM');await Promise.race([exited,delay(3000)]);
      if(running()){child.kill('SIGKILL');await exited;}
    }
    for(const dir of dirs)fs.rmSync(dir,{recursive:true,force:true});
  });
  return {dirs,watcher};
}
function supervisorHome(root,supervisorId){
  const now=new Date(),day=[now.getFullYear(),now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0'));
  const home=path.join(root,'codex-home'),at=new Date(Date.now()-60000).toISOString();
  const log=save(path.join(home,'sessions',...day,'rollout-t-'+supervisorId+'.jsonl'),[{type:'session_meta',payload:{id:supervisorId}},
    {type:'turn_context',payload:{turn_id:'review-turn',model:'anthropic/claude-opus-5-5',effort:'high'}}].map(row=>JSON.stringify({timestamp:at,...row})).join('\n')+'\n');
  return {env:{...clean,CODEX_HOME:home},log};
}
test('codex / a running watcher accepts evidence from a root added after it started, with no restart',async t=>{
  const scripts=scriptsOf('codex/.agents'),{dirs:[root,added],watcher}=watcherScratch(t,'add-root-watch-','add-root-new-'),run=path.join(root,'run');
  const source=save(path.join(root,'source.txt'),'Required output: alpha LF beta LF\n'),candidate=save(path.join(root,'candidate.txt'),'alpha\nbeta\n');
  const manifest=save(path.join(root,'manifest.json'),{files:[{path:candidate,sha256:sha(candidate)}]});
  save(path.join(run,'contract.json'),{goal:'Produce exact two-line file',authorization:'Isolated QA',sources:[{path:source,sha256:sha(source)}],
    criteria:[{id:'A1',requirement:'Exact two-line file',source:'source.txt:1',verify:'Read bytes',verificationPlan:{checkAt:'criterion'}}]});
  const supervisorId='supervisor-qa',executorId='executor-qa';
  save(path.join(run,'binding.json'),{platform:'codex',projectRoot:root,allowedRoots:[root,run],supervisorId,executorId,callerTurnId:'supervisor-turn',
    contractSha256:sha(path.join(run,'contract.json')),createdAt:new Date().toISOString()});
  const stateFile=save(path.join(run,'daemon-state.json'),{phase:'starting',cursor:null,seen:[],messages:[],pending:null,inflight:null,reads:0,starts:0});
  const fixture=save(path.join(root,'mock.json'),{supervisorId,executorId,final:'QA result submitted.\nLONG_TASK_EVENT '+JSON.stringify({kind:'submission',revision:'sha256:'+sha(manifest),manifest})});
  const {env,log}=supervisorHome(root,supervisorId);
  const child=watcher.child=spawn(process.execPath,[path.join(scripts,'native-watch.cjs'),run],{env:{...env,CODEX_APP_TOOLS_SERVER_PATH:path.join(__dirname,'mock-codex-app-server.cjs'),
    MOCK_CODEX_FIXTURE:fixture,MOCK_CODEX_SENT:path.join(root,'sent.json'),CODEX_SUPERVISOR_DECISION_POLL_MS:'100'},stdio:['ignore','pipe','pipe']});
  let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);
  await until(()=>read(stateFile).pending?.kind==='submission','the submission is pending');
  const proof=save(path.join(added,'readback.txt'),'alpha\nbeta\n'),words=save(path.join(root,'jay.md'),'Jay：實測讀回放在新資料夾可以');
  const input=save(path.join(root,'add-root.json'),{path:added,purpose:'放實測讀回證據',quote:'實測讀回放在新資料夾可以',source:{path:words,sha256:sha(words)}});
  const registered=spawnSync(process.execPath,[path.join(scripts,'supervise.cjs'),'add-root',run,input],{encoding:'utf8',env:{...env,CODEX_THREAD_ID:supervisorId}});
  assert.equal(registered.status,0,registered.stderr);
  const revision=read(stateFile).pending.revision;
  const humanQA=require('./fixtures/human-final.cjs')({scripts,run,env,log,revision,script:source,result:candidate,expected:'alpha LF beta LF',actual:'alpha\nbeta\n'});
  const draft=save(path.join(run,'draft-decision-executor-turn-1.json'),{eventId:'executor-turn-1',disposition:'accept',revision,humanQA,
    results:[{id:'A1',status:'PASS',method:'Read the bytes back',expected:'alpha LF beta LF',actual:'alpha LF beta LF',evidence:[{path:proof,sha256:sha(proof)}]}]});
  execFileSync(process.execPath,[path.join(scripts,'supervise.cjs'),'decision',run,draft],{encoding:'utf8',env});
  await until(()=>{const s=read(stateFile);return s.phase==='accepted'||s.decisionErrors?.['executor-turn-1'];},'the ruling is applied or refused');
  assert.equal(read(stateFile).phase,'accepted',JSON.stringify(read(stateFile).decisionErrors)+stderr);
});
test('claude-code / a running watcher reads work packages in a root added after it started, with no restart',async t=>{
  const scripts=scriptsOf('claude-code/.claude'),{dirs:[root,added],watcher}=watcherScratch(t,'add-root-claude-','add-root-new-'),run=path.join(root,'run');
  const source=save(path.join(root,'source'),'criterion\n');
  save(path.join(run,'contract.json'),{goal:'route',authorization:'isolated test',criteria:[{id:'A1',requirement:'r',source:'source:1',verify:'inspect'}],sources:[{path:source,sha256:sha(source)}]});
  const executorId=crypto.randomUUID(),supervisorId=crypto.randomUUID(),log=save(path.join(root,'executor.jsonl'),''),prompt=save(path.join(run,'executor-prompt.txt'),'prompt');
  save(path.join(run,'binding.json'),{platform:'claude-code',projectRoot:root,allowedRoots:[root,run],executorId,supervisorId,contractSha256:sha(path.join(run,'contract.json')),
    dispatchAudit:{enabled:true,snapshot:'dispatch.json'},executorDesktopId:'local_'+crypto.randomUUID(),executorLog:log,promptSha256:sha(prompt),createdAt:new Date().toISOString()});
  const stateFile=save(path.join(run,'daemon-state.json'),{phase:'idle',executorOffset:0,turnText:[],seen:[],pending:null,reads:0});
  const snapshot=dir=>({schemaVersion:1,executorId,planningRevision:'plan-1',activity:'working',capacity:{verified:2,evidence:['platform:list_agents']},updatedAt:new Date().toISOString(),
    workPackageDirectory:dir,packages:{ready:[],inFlight:[],returned:[],blocked:[],completed:[],recurringRework:[]}});
  const child=watcher.child=spawn(process.execPath,[path.join(scripts,'claude-watch.cjs'),run],{env:{...clean,LONG_TASK_DISPATCH_HOLD_MS:'0',LONG_TASK_NOTICE_DIR:path.join(root,'notices')},stdio:['ignore','pipe','pipe']});
  let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);
  await until(()=>read(stateFile).phase==='watching','watching');
  fs.mkdirSync(path.join(root,'wp'));
  const first=Date.now();save(path.join(run,'dispatch.json'),snapshot(path.join(root,'wp')));
  await until(()=>Date.parse(read(stateFile).dispatchAudit?.lastCheckedAt)>first,'the first dispatch check');
  assert.equal(read(stateFile).pending,null,JSON.stringify(read(stateFile).pending));
  const words=save(path.join(root,'jay.md'),'Jay：工作包可以放在新資料夾');
  const input=save(path.join(root,'add-root.json'),{path:added,purpose:'放這條線的工作包',quote:'工作包可以放在新資料夾',source:{path:words,sha256:sha(words)}});
  const registered=spawnSync(process.execPath,[path.join(scripts,'supervise.cjs'),'add-root',run,input],{encoding:'utf8',env:{...clean,CLAUDE_SESSION_ID:supervisorId}});
  assert.equal(registered.status,0,registered.stderr);
  save(path.join(added,'wp','MISSED.md'),'[工作包] id=MISSED\n[狀態] {"list":"ready"}\n');
  save(path.join(run,'dispatch.json'),snapshot(path.join(added,'wp')));
  await until(()=>read(stateFile).pending?.kind==='dispatch_review','a dispatch review');
  const issues=read(stateFile).pending.issues;
  assert.deepEqual(issues.map(item=>item.kind),['wp_mismatch'],JSON.stringify(issues)+stderr);
  assert.equal(issues[0].detail.source,path.join(added,'wp','MISSED.md'));
});
// r4_intake_formats 3. Every writer of a binding reads, changes and writes it under one lock (lanes.updateBinding).
// Opening a lane, add-root, attach-dispatch and attach-acceptance used to write a copy read under another lock or under
// none, so a root add-root registered in between went missing from the new lane or was written over. Evidence there was
// then refused, and add-root could not put the root back because it answered that the root was already in range. A
// registration that stopped part way left the same gap. The tests below run add-root inside each of those writers, or
// stop a registration part way and run add-root again as its message says.
const HOOK='const [states,supervise,command,run,input,file]=process.argv.slice(1),contracts=require(states),{spawnSync}=require("child_process"),effective=contracts.effective;let once=false;'+
  'contracts.effective=(...args)=>{if(!once){once=true;const p=spawnSync(process.execPath,[supervise,"add-root",run,input],{encoding:"utf8",env:process.env});process.stderr.write("ADDROOT "+p.status+"\\n");}return effective(...args);};'+
  'process.argv=[process.execPath,supervise,command,run,...(file?[file]:[])];require(supervise);';
// The task above with a segment B a lane can open for, a dispatch snapshot, and an evidence check like submission review's.
function laneTask(t,platform,prefix,modern){
  const f=task(t,platform,prefix),file=path.join(f.run,'binding.json'),binding=read(file);
  if(!modern){delete binding.workflowRevision;save(file,binding);}
  save(path.join(f.run,'deploy.json'),{deploy:null,at:new Date().toISOString(),inProgress:[]});
  save(path.join(f.run,'lanes.json'),{limit:2,confirmations:[{limit:2,quote:'開兩條',at:'2026-12-17T10:00:00+08:00'}],lanes:[]});
  // A workflowRevision 4 run opens a lane only for a segment with an action whose scope the supervisor settled.
  const input=path.join(f.R,'a.txt'),scope={workspace:f.R,environment:'local',inputs:[{path:input,sha256:sha(input)}],outputs:[path.join(f.R,'out.json')],editable:[],exclusiveResources:[]};
  save(path.join(f.run,'segments.json'),{schemaVersion:1,segments:[{id:'B',criteria:['A'],dependsOn:[],
    ...(modern?{actions:[{id:'dev',kind:'develop',authorization:'契約授權本段開發',criteria:['A'],requires:[],commit:git(f.R,'rev-parse','HEAD'),scope}],hardDependsOn:[]}:{})}]});
  save(path.join(f.run,'dispatch.json'),{schemaVersion:1,executorId:f.executorId,planningRevision:'plan-1',activity:'waiting',capacity:{verified:0,evidence:['saved executor snapshot']},
    packages:{ready:[],inFlight:[],returned:[],blocked:[],completed:[],recurringRework:[]}});
  const proof=(bindingFile,dir)=>{const evidence=save(path.join(dir,'evidence-'+crypto.randomUUID()+'.json'),'{"ok":true}\n');
    return require(path.join(scriptsOf(prefix),'submission-review.cjs')).proof(read(bindingFile),{path:evidence,sha256:sha(evidence)},'原件');};
  return {...f,proof};
}
for(const [platform,prefix] of PLATFORMS)for(const modern of [false,true]){
  const kind=platform+(modern?' / workflowRevision 4':' / older run');
  test(kind+' / a lane opened while add-root registers a root gets that root, and its evidence there is accepted',t=>{
    // The lane copied the task's roots as read before add-root wrote them, so the lane missed the root for good.
    const f=laneTask(t,platform,prefix,modern),wt=f.at('wt'),lanes=require(path.join(scriptsOf(prefix),'lanes.cjs'));
    let during=null;
    const lane=lanes.add(f.run,{id:'B'},['A'],{executorId:'exec-lane-b',state:{phase:'starting'},
      binding:()=>{during=f.addRoot({path:wt,purpose:'在獨立 worktree 修匯出'});return {};}});
    assert.deepEqual([during.registered,during.lanes],[true,['main']],during.error);
    const laneBinding=path.join(lane.run,'binding.json');
    assert.ok(read(laneBinding).allowedRoots.includes(wt),JSON.stringify(read(laneBinding).allowedRoots));
    assert.doesNotThrow(()=>f.proof(laneBinding,wt));
    assert.match(f.addRoot({path:wt,purpose:'再登記一次'}).error,/已在任務允許範圍內，不必登記/);
  });
  test(kind+' / attach-dispatch and attach-acceptance keep a root add-root wrote after they read the binding',t=>{
    // Both wrote back the whole binding they had read before add-root ran, and the new root was gone from the task.
    const f=laneTask(t,platform,prefix,modern),scripts=scriptsOf(prefix),caller=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
    const progress=save(path.join(f.top,'progress.json'),{revision:'r1',items:[{id:'A',status:'PENDING',evidence:['尚待獨立驗收']}]});
    for(const [command,root,file] of [['attach-dispatch',f.at('wt'),''],['attach-acceptance',f.at('wt2'),progress]]){
      const input=save(path.join(f.top,command+'.json'),{path:root,purpose:'在獨立 worktree 修匯出'});
      const p=spawnSync(process.execPath,['-e',HOOK,path.join(scripts,'contract-state.cjs'),path.join(scripts,'supervise.cjs'),command,f.run,input,file],
        {encoding:'utf8',env:{...clean,CODEX_HOME:f.run,CLAUDE_CONFIG_DIR:f.run,[caller]:f.supervisorId}});
      assert.equal(p.status,0,p.stderr);
      assert.match(p.stderr,/ADDROOT 0/,command);
      assert.ok(f.roots().includes(root),command+' '+JSON.stringify(f.roots()));
      assert.doesNotThrow(()=>f.proof(path.join(f.run,'binding.json'),root),command);
    }
    const audit=read(path.join(f.run,'binding.json')).dispatchAudit;
    assert.deepEqual([audit.enabled,audit.acceptance],[true,true]);
  });
}
for(const [platform,prefix] of PLATFORMS){
  test(platform+' / a registration stopped part way writes nothing, or running add-root again as its message says completes it',t=>{
    // The record and the task's binding were written before every lane's binding was read. A lane that could not be
    // read or written stopped the loop, and add-root run again answered that the root was already in range while the
    // lane still did not have it.
    const f=task(t,platform,prefix),lane=path.join(f.run,'lanes','B'),laneFile=path.join(lane,'binding.json'),main=path.join(f.run,'binding.json');
    const laneBinding={...f.binding,executorId:'lane-b',allowedRoots:[...f.binding.allowedRoots,lane],lane:{id:'B',task:f.run,integratorId:f.executorId,environment:null}};
    save(laneFile,laneBinding);
    save(path.join(f.run,'lanes.json'),{limit:2,confirmations:[],lanes:[{id:'B',run:lane,executorId:'lane-b',environment:null}]});
    // A lane binding that cannot be read stops the registration before anything is written.
    save(laneFile,'{"allowedRoots":[');
    assert.match(f.addRoot({path:f.at('wt'),purpose:'修匯出'}).error||'',/B 線的設定檔 .* 讀不到或內容不完整.*這次沒有寫入任何檔案/);
    assert.deepEqual([f.roots(),f.records()],[[f.R,f.run],[]]);
    save(laneFile,laneBinding);
    assert.deepEqual(f.addRoot({path:f.at('wt'),purpose:'修匯出'}).lanes,['main','B']);
    // A lane that cannot be written after the record and the task's binding were. Running add-root again with the same
    // input, as the message says, writes the root to the lane still without it.
    const input=save(path.join(f.top,'wt2.json'),{path:f.at('wt2'),purpose:'放實測輸出'});
    fs.chmodSync(lane,0o555);
    let stopped;
    try{stopped=f.cli('add-root',[input],f.supervisorId).error||'';}finally{fs.chmodSync(lane,0o755);}
    assert.match(stopped,/已登記，寫入 B 線的設定時失敗.*已寫入 main。排除原因後用同一份輸入重跑 add-root/);
    assert.deepEqual([f.roots().includes(f.at('wt2')),read(laneFile).allowedRoots.includes(f.at('wt2'))],[true,false]);
    const again=f.cli('add-root',[input],f.supervisorId);
    assert.deepEqual([again.registered,again.completed,again.root,again.lanes],[false,true,f.at('wt2'),['B']],again.error);
    assert.ok(read(laneFile).allowedRoots.includes(f.at('wt2')));
    assert.match(f.cli('add-root',[input],f.supervisorId).error,/已在任務允許範圍內，不必登記/);
    // Stopped right after the record, before any binding was written. The record alone grants the root on the next run.
    git(f.R,'worktree','add','-q',f.at('wt3'));
    const before=[read(main),read(laneFile)],third=save(path.join(f.top,'wt3.json'),{path:f.at('wt3'),purpose:'第三個 worktree'});
    assert.equal(f.cli('add-root',[third],f.supervisorId).registered,true);
    save(main,before[0]);save(laneFile,before[1]);
    const completed=f.cli('add-root',[third],f.supervisorId);
    assert.deepEqual([completed.completed,completed.root,completed.lanes],[true,f.at('wt3'),['main','B']],completed.error);
    assert.deepEqual(f.records().map(row=>row.realPath),[f.at('wt'),f.at('wt2'),f.at('wt3')]);
    assert.deepEqual((f.cli('status',[]).addedRoots||[]).map(row=>row.realPath),[f.at('wt'),f.at('wt2'),f.at('wt3')]);
  });
}
