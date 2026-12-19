// Isolated CLI replay with synthetic native logs (a Codex rollout, a Claude Code subagent transcript). It tests how
// actual starts are matched to launch permits and how the mainline settles what the logs alone cannot, never a live
// platform run.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process'),crypto=require('node:crypto'),os=require('node:os');
const hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const write=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));return file;};
const read=f=>JSON.parse(fs.readFileSync(f));
const time=()=>new Date().toISOString();
for(const [platform,dir] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',dir,'skills/long-task-supervisor/scripts');
  const codex=platform==='codex';
  const identity=id=>codex?{CODEX_THREAD_ID:id,CODEX_SESSION_ID:id}:{CLAUDE_SESSION_ID:id};
  function fixture(t,{legacy=false,lane=null}={}){
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'starts-')));
    const tele=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'starts-tele-')));
    t.after(()=>{fs.rmSync(root,{recursive:true,force:true});fs.rmSync(tele,{recursive:true,force:true});});
    const f=(...n)=>path.join(root,...n);
    fs.mkdirSync(f('wp'));fs.mkdirSync(f('work'));
    const env={...process.env,CODEX_HOME:root,CLAUDE_CONFIG_DIR:root,HOME:root,LONG_TASK_HOME:root,LONG_TASK_TELEMETRY_DIR:tele};
    for(const k of ['CODEX_THREAD_ID','CODEX_SESSION_ID','CODEX_TURN_ID','CLAUDE_SESSION_ID'])delete env[k];
    const versionFile=write(f('work','input'),'version for isolated preparation'),sha256=hash(versionFile),commit='sha256:'+sha256;
    const binding={executorId:crypto.randomUUID(),platform,workflowVersion:11,...(legacy?{}:{workflowRevision:4}),createdAt:time(),
      allowedRoots:[root],dispatchAudit:{enabled:true},executorLog:f('main.jsonl')};
    Object.assign(env,identity(binding.executorId));
    const criteria=['WEB-1','OPS-1','ART-1','ART-2'];
    write(f('contract.json'),{criteria:criteria.map(id=>({id}))});
    binding.contractSha256=hash(f('contract.json'));write(f('binding.json'),binding);
    write(f('base.json'),{capacity:{verified:2,evidence:[versionFile]}});
    const scope=out=>({inputs:[{path:versionFile,sha256}],outputs:[f(out)],environment:'local',workspace:f('work'),editable:[],exclusiveResources:[]});
    const act=(id,ids,requires,out)=>({id,kind:'develop',criteria:ids,requires,authorization:'isolated',commit,scope:scope(out)});
    const table=[{id:'WEB',criteria:['WEB-1'],...(lane?{lane}:{}),actions:[act('develop',['WEB-1'],[],'WP-WEB.out')]},{id:'OPS',criteria:['OPS-1'],actions:[act('develop',['OPS-1'],[],'WP-OPS.out')]},
      {id:'ART',criteria:['ART-1','ART-2'],actions:[act('op68',['ART-1'],[],'WP-68.out'),act('op69',['ART-1'],[],'WP-69.out'),act('op70',['ART-1'],['WEB/develop','OPS/develop'],'WP-70.out')]}];
    write(f('segments.json'),{schemaVersion:1,updatedAt:time(),segments:require(path.join(scripts,'segments.cjs')).validate({segments:table},criteria)});
    const spec={rules:'fixture',inputFormat:'text',forbidden:'writes',exceptions:'report',stops:[],protectSensitive:true};
    const status={purpose:'work',environment:'local',versionFile};
    const pkg=(id,segment,action,ids,folder=f('wp'))=>write(path.join(folder,id+'.md'),['[工作包] id='+id+'；依賴：無','[狀態] '+JSON.stringify({list:'ready',...status}),
      '[區段] '+segment,'[區段動作] '+action,'[驗收條目] '+ids.join('、'),'[工作區]','path: '+f('work'),'worktree: temp','base: '+commit,
      '[可修改範圍] 無','[共用資源] 無','[驗證規格] '+JSON.stringify(spec),''].join('\n'));
    pkg('WP-WEB','WEB','develop',['WEB-1']);pkg('WP-OPS','OPS','develop',['OPS-1']);
    for(const n of [68,69,70])pkg('WP-'+n,'ART','op'+n,['ART-1']);
    const node=(script,args,extra={},cwd=root)=>spawnSync(process.execPath,[path.join(scripts,script),...args],{env:{...env,...extra},cwd,encoding:'utf8',timeout:30000});
    const stateful=new Set(['from-wp','reserve','launch','mark','collect']);
    const raw=(cmd,...args)=>node('dispatch.cjs',[cmd,root,...(stateful.has(cmd)?[root]:[]),...args]);
    const cli=(cmd,...args)=>{const r=raw(cmd,...args);assert.equal(r.status,0,cmd+' '+r.stderr);return JSON.parse(r.stdout);};
    const reject=(pattern,cmd,...args)=>{const r=raw(cmd,...args);assert.equal(r.status,1,cmd+' should be refused: '+r.stdout);assert.match(r.stderr,pattern);return r.stderr;};
    const decide=(id,body)=>cli('resolve-start',id,JSON.stringify({reason:'主線核對原生紀錄與平台回覆',evidence:['平台代理清單'],...body}));
    const refuse=(pattern,id,body)=>reject(pattern,'resolve-start',id,JSON.stringify({reason:'主線核對原生紀錄與平台回覆',evidence:['平台代理清單'],...body}));
    const prove=(attempt,cwd=f('work'))=>{const r=node('action-proof.cjs',[root,attempt],{},cwd);return {code:r.status,stdout:r.stdout,stderr:r.stderr};};
    // A native subagent log. Each turn opens with a message; its tool calls and results follow in order.
    function agent(id=crypto.randomUUID()){
      const d=new Date(),folder=codex?f('sessions',String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')):f(binding.executorId,'subagents');
      const file=path.join(folder,(codex?'rollout-':'agent-')+id+'.jsonl');
      fs.mkdirSync(folder,{recursive:true});
      const ev=(type,data,turn)=>fs.appendFileSync(file,JSON.stringify({timestamp:time(),type,...(codex?{payload:data}:{uuid:turn,message:data})})+'\n');
      if(codex)ev('session_meta',{thread_source:'subagent',session_id:binding.executorId,id});
      const self={id,handle:'agent:'+id,
        turn(text){const t=crypto.randomUUID();
          if(codex){ev('event_msg',{type:'task_started',turn_id:t},t);ev('turn_context',{model:'isolated'},t);ev('event_msg',{type:'user_message',message:text},t);}
          else ev('user',{content:text},t);
          return t;},
        call(t,command){const c='c-'+crypto.randomUUID();
          if(codex)ev('response_item',{type:'function_call',name:'exec_command',call_id:c,arguments:command},t);
          else ev('assistant',{model:'isolated',content:[{type:'tool_use',name:'Bash',id:c,input:{command}}]},t);
          return c;},
        result(t,c,output){if(codex)ev('response_item',{type:'function_call_output',call_id:c,output},t);
          else ev('user',{content:[{type:'tool_result',tool_use_id:c,content:output}]},t);},
        // A turn whose first tool call runs the proof command; its result is written as the platform would.
        proof(text,launched,cwd){const t=self.turn(text),c=self.call(t,launched.proofCommand),r=prove(launched.attemptId,cwd);self.result(t,c,r.stdout||r.stderr);return {turn:t,...r};},
        work(text){const t=self.turn(text);self.call(t,'ls');return t;}};
      return self;
    }
    const init=()=>cli('from-wp','--base',f('base.json'));
    const reserve=id=>cli('reserve',id,JSON.stringify(status)).attemptId;
    const launch=(id,attemptId)=>cli('launch',id,attemptId);
    const markIn=(id,attemptId,a)=>cli('mark',id,JSON.stringify({...status,list:'inFlight',handle:a.handle,attemptId}));
    const result=(id,attemptId,state={list:'returned'},verdict={kind:'adopt'})=>{const out=write(f(id+'.out'),'delivered '+id);
      return write(f('result-'+crypto.randomUUID()+'.json'),{attemptId,status:{...state,evidence:[out],resultEvidence:[out]},verdict,findings:[],acceptance:[]});};
    function start(id){
      const attemptId=reserve(id),launched=launch(id,attemptId),a=agent(),p=a.proof('工作包 '+id+' 第一步執行讀回指令',launched);
      assert.equal(p.code,0,p.stderr);markIn(id,attemptId,a);
      return {attemptId,launched,agent:a,turn:p.turn};
    }
    const listed=()=>cli('reconcile').reservations;
    const held=id=>listed().filter(r=>r.id===id&&!r.attemptId);
    return {root,f,binding,env,status,node,raw,cli,reject,decide,refuse,prove,agent,init,reserve,launch,markIn,result,start,listed,held,pkg,identity};
  }

  test(platform+' #064 follow-ups and format returns from the registered executor that name its package do not hold its delivery',t=>{
    // The mainline routinely asks the same subagent for a missing section or returns its report for format, and the
    // package ID is the natural first words. Read as an unauthorized start, the package could never be collected again.
    const x=fixture(t);x.init();
    const {attemptId,agent}=x.start('WP-69');
    agent.work('工作包 WP-69 的報告缺第 3 節，請補上後再交');
    assert.deepEqual(x.held('WP-69'),[]);
    x.cli('collect','WP-69',x.result('WP-69',attemptId,{list:'inFlight'},{kind:'format',reportId:'R1',missing:['第3節']}));
    agent.work('工作包 WP-69 格式退補：補第3節');
    assert.deepEqual(x.held('WP-69'),[]);
    x.cli('collect','WP-69',x.result('WP-69',attemptId));
    assert.equal(x.cli('reconcile').capacity.free,2);
  });

  test(platform+' #064 the same agent rerunning the proof in a new turn, after a failed read-back or a pause, is still the one executor',t=>{
    // The original agent reruns the proof when the first run fails (a wrong folder, a pause); every rerun opens a new
    // turn. Counting each turn as another executor left the permit stuck with "several executors" and no way out.
    const x=fixture(t);x.init();
    const attemptId=x.reserve('WP-69'),launched=x.launch('WP-69',attemptId),a=x.agent();
    assert.notEqual(a.proof('工作包 WP-69 第一步執行讀回指令',launched,x.root).code,0);
    const good=a.proof('請在指定工作區重跑讀回指令',launched);assert.equal(good.code,0,good.stderr);
    assert.equal(x.listed().find(r=>r.attemptId===attemptId).reason,'已開工，待接回原代理並登記');
    x.markIn('WP-69',attemptId,a);
    assert.equal(read(x.f('dispatch.json')).packages.inFlight.find(i=>i.id==='WP-69').activeTurnId,good.turn);
    const second=x.reserve('WP-68'),again=x.launch('WP-68',second),b=x.agent();
    write(x.f('PAUSED.json'),{at:time()});
    const paused=b.proof('工作包 WP-68 第一步執行讀回指令',again);
    assert.notEqual(paused.code,0);assert.match(paused.stderr,/暫停/);
    fs.unlinkSync(x.f('PAUSED.json'));
    assert.equal(b.proof('已恢復，請重跑讀回指令',again).code,0);
    x.markIn('WP-68',second,b);
  });

  test(platform+' #064 two agents on one permit hold delivery until the mainline names the agent holding the receipt',t=>{
    // Two agents on one permit would deliver the same work twice. Only the agent whose tool result holds the receipt can
    // be named, so the program never adopts an agent that did not take the permit, and later turns are read again.
    const x=fixture(t);x.init();
    const attemptId=x.reserve('WP-69'),launched=x.launch('WP-69',attemptId),a1=x.agent(),a2=x.agent();
    assert.equal(a1.proof('工作包 WP-69',launched).code,0);
    assert.notEqual(a2.proof('工作包 WP-69',launched).code,0);
    x.reject(/首次活動[\s\S]*同一許可有多個執行者/,'mark','WP-69',JSON.stringify({...x.status,list:'inFlight',handle:a1.handle,attemptId}));
    x.refuse(/讀回回執/,'WP-69',{decision:'not-executor',agent:a1.handle});
    x.refuse(/沒有這次讀回的回執/,'WP-69',{decision:'executor',attemptId,agent:a2.handle});
    assert.equal(x.decide('WP-69',{decision:'executor',attemptId,agent:a1.handle}).settledTurns,1);
    x.markIn('WP-69',attemptId,a1);
    assert.notEqual(a2.proof('工作包 WP-69 再試一次',launched).code,0);
    x.reject(/另有未授權回合[\s\S]*同一許可有多個執行者/,'collect','WP-69',x.result('WP-69',attemptId));
    x.decide('WP-69',{decision:'not-executor',agent:a2.handle,reason:'a2 讀回被拒後已停止，產出不採用'});
    x.cli('collect','WP-69',x.result('WP-69',attemptId));
  });

  test(platform+' #064 a launched permit no agent took is released only after the logs show nothing took it, and its attempt stays void',t=>{
    // Platforms do fail to create agents (agent limits, tool errors). Without a release the seat and the package were
    // lost for good; releasing on a guess could put a second agent on the same work, so the logs are checked first.
    const x=fixture(t);x.init();
    const attemptId=x.reserve('WP-69'),launched=x.launch('WP-69',attemptId);
    x.reject(/失聯[\s\S]*resolve-start not-started/,'cancel-reservation','WP-69',attemptId);
    const plan=x.cli('reconcile'),row=plan.reservations.find(r=>r.attemptId===attemptId);
    assert.equal(row.reason,'啟動結果未知，保留原名額');assert.match(row.next,/not-started/);
    const blocked=plan.blocked.find(b=>b.id==='WP-69');
    assert.equal(blocked.waitKind,'reserved');assert.match(blocked.release,/not-started/);
    assert.equal(plan.capacity.free,1);
    x.refuse(/evidence/,'WP-69',{decision:'not-started',attemptId,evidence:[]});
    const proof=write(x.f('spawn-error.txt'),'spawn_agent failed: agent limit reached');
    assert.match(x.decide('WP-69',{decision:'not-started',attemptId,reason:'平台回報代理數上限，沒有建立代理',evidence:[proof]}).next,/重新 reserve/);
    assert.equal(x.cli('reconcile').capacity.free,2);
    const ruling=read(x.f('action-start-resolutions.json')).at(-1);
    assert.deepEqual([ruling.decision,ruling.attemptId,ruling.evidence[0].sha256],['not-started',attemptId,hash(proof)]);
    const next=x.reserve('WP-69'),relaunched=x.launch('WP-69',next),a=x.agent();
    assert.equal(a.proof('工作包 WP-69 第一步執行讀回指令',relaunched).code,0);
    x.markIn('WP-69',next,a);
    const late=x.agent(),voided=late.proof('工作包 WP-69 第一步執行讀回指令',launched);
    assert.notEqual(voided.code,0);assert.match(voided.stderr,/作廢/);
    assert.deepEqual(x.held('WP-69').map(i=>[i.agents,i.reason]),[[[late.id],'已收回或作廢的啟動許可仍有活動']]);
    x.reject(/另有未授權回合/,'collect','WP-69',x.result('WP-69',next));
    x.decide('WP-69',{decision:'not-executor',agent:late.handle,reason:'作廢後才出現的代理，已停止，產出不採用'});
    x.cli('collect','WP-69',x.result('WP-69',next));
  });

  test(platform+' #064 not-started is refused while anything shows the permit was taken',t=>{
    // A read-back, a turn carrying the attempt, or an agent naming the package after the launch are the signs that work
    // started. Releasing then would hand the same work to a second agent.
    const x=fixture(t);x.init();
    const taken=x.reserve('WP-69'),takenLaunch=x.launch('WP-69',taken),a=x.agent();
    const t1=a.turn('工作包 WP-69 第一步執行讀回指令'),c1=a.call(t1,takenLaunch.proofCommand);
    assert.equal(x.prove(taken).code,0);
    x.refuse(/已經讀回/,'WP-69',{decision:'not-started',attemptId:taken});
    a.result(t1,c1,'');
    const carried=x.reserve('WP-68'),carriedLaunch=x.launch('WP-68',carried),b=x.agent();
    write(x.f('PAUSED.json'),{at:time()});
    assert.notEqual(b.proof('工作包 WP-68 第一步執行讀回指令',carriedLaunch).code,0);
    fs.unlinkSync(x.f('PAUSED.json'));
    x.refuse(/帶著這次 attemptId/,'WP-68',{decision:'not-started',attemptId:carried});
    x.decide('WP-68',{decision:'not-executor',agent:b.handle,reason:'讀回在暫停時被擋，代理已停止'});
    x.decide('WP-68',{decision:'not-started',attemptId:carried,reason:'唯一的代理已停止，沒有開工'});
    const named=x.reserve('WP-68');x.launch('WP-68',named);
    x.agent().work('請先看一下 WP-68 的範圍');
    x.refuse(/提到本包/,'WP-68',{decision:'not-started',attemptId:named});
  });

  test(platform+' #064 a proof that was not the first call of its turn can be confirmed as the executor',t=>{
    // An agent sometimes runs another command before the proof. Its receipt still shows it took the permit, so the
    // mainline links it on that evidence instead of losing the package.
    const x=fixture(t);x.init();
    const attemptId=x.reserve('WP-69'),launched=x.launch('WP-69',attemptId),a=x.agent();
    const turn=a.turn('工作包 WP-69 開工');a.call(turn,'ls');
    const c=a.call(turn,launched.proofCommand),r=x.prove(attemptId);a.result(turn,c,r.stdout);
    assert.equal(x.listed().find(e=>e.attemptId===attemptId).reason,'代理已讀回，但讀回不是該回合第一個工具呼叫');
    x.reject(/首次活動/,'mark','WP-69',JSON.stringify({...x.status,list:'inFlight',handle:a.handle,attemptId}));
    x.decide('WP-69',{decision:'executor',attemptId,agent:a.handle});
    x.markIn('WP-69',attemptId,a);
    assert.equal(read(x.f('dispatch.json')).packages.inFlight.find(i=>i.id==='WP-69').activeTurnId,turn);
  });

  test(platform+' #064 a brief naming two packages holds both until the mainline settles them',t=>{
    // One brief often names several packages, and an agent started outside the skill may work on each of them.
    const x=fixture(t);x.init();
    const outside=x.agent();outside.work('請處理 WP-69 與 WP-68 的唯讀盤點');
    for(const id of ['WP-69','WP-68'])assert.deepEqual(x.held(id).map(i=>[i.agents,i.reason]),[[[outside.id],'平台已開工，查無本次啟動許可']]);
    x.reject(/未對帳的啟動/,'reserve','WP-69',JSON.stringify(x.status));
    x.reject(/未對帳的啟動/,'reserve','WP-68',JSON.stringify(x.status));
    x.reserve('WP-WEB');
    for(const id of ['WP-69','WP-68'])x.decide(id,{decision:'not-executor',agent:outside.handle,reason:'只做唯讀盤點，產出不採用'});
    x.reserve('WP-69');
  });

  test(platform+' #064 a linked executor naming another package holds neither package, and still takes only its own',t=>{
    // Real briefs and follow-ups name sibling packages; WEB 68 to 70 named each other on 2026-12-17. The permit link
    // decides which package an agent works on, so the mention holds nothing: a sibling dispatched after it has no
    // executor of its own yet, and holding it made every parallel dispatch wait for a manual ruling. The risk the old
    // hold covered, the executor taking up the other package, is met by one agent taking one package: it cannot be
    // reserved for the sibling, so it is never registered or collected for it either.
    const x=fixture(t);x.init();
    const {attemptId,agent}=x.start('WP-69');
    agent.work('工作包 WP-69 補件時參考 WP-68 的格式');
    assert.deepEqual(x.listed().filter(r=>!r.attemptId),[]);
    x.reject(/Use a new subagent for WP-68/,'reserve','WP-68',JSON.stringify({...x.status,handle:agent.handle}));
    x.cli('collect','WP-69',x.result('WP-69',attemptId));
    const sibling=x.start('WP-68');
    x.cli('collect','WP-68',x.result('WP-68',sibling.attemptId));
  });

  test(platform+' #064 a lane cannot reserve work of a segment another line owns, and the owner still can',t=>{
    // A copied package file must not let a lane take the owner's work and workspace; before, the owner's own reservation
    // was then refused.
    const x=fixture(t,{lane:'WEB'});
    const L=x.f('lanes','WEB'),executorId=crypto.randomUUID();
    fs.mkdirSync(path.join(L,'wp'),{recursive:true});
    write(x.f('lanes.json'),{limit:2,lanes:[{id:'WEB',run:L,executorId}]});
    write(path.join(L,'binding.json'),{...x.binding,executorId,lane:{id:'WEB',task:x.root}});
    fs.copyFileSync(x.f('contract.json'),path.join(L,'contract.json'));
    fs.renameSync(x.f('wp','WP-WEB.md'),path.join(L,'wp','WP-WEB.md'));
    const lane=(cmd,...args)=>x.node('dispatch.cjs',[cmd,L,...(['from-wp','reserve'].includes(cmd)?[L]:[]),...args],x.identity(executorId));
    x.init();
    assert.equal(lane('from-wp','--base',x.f('base.json')).status,0);
    fs.copyFileSync(x.f('wp','WP-69.md'),path.join(L,'wp','WP-69.md'));
    assert.equal(lane('from-wp').status,0);
    const taken=lane('reserve','WP-69',JSON.stringify(x.status));
    assert.equal(taken.status,1);assert.match(taken.stderr,/區段 ART，由執行線 main 主責/);
    const plan=JSON.parse(lane('reconcile').stdout);
    assert.equal(plan.blocked.find(b=>b.id==='WP-69').waitKind,'authorization');assert.ok(!plan.eligible.includes('WP-69'));
    x.reserve('WP-69');
    assert.equal(lane('reserve','WP-WEB',JSON.stringify(x.status)).status,0);
  });

  test(platform+' #064 after collection the segment, action and criteria stay as dispatched',t=>{
    // Evidence collected for one criterion must not be filed under another criterion or segment; a changed assignment is
    // a new dispatch with its own attempt.
    const x=fixture(t);x.init();
    const {attemptId}=x.start('WP-69');
    x.cli('collect','WP-69',x.result('WP-69',attemptId));
    const out=x.f('WP-69.out');
    x.reject(/收件後不能改 acceptanceIds/,'mark','WP-69',JSON.stringify({list:'completed',attemptId,acceptanceIds:['ART-1','ART-2']}));
    x.reject(/收件後不能改 segment/,'mark','WP-69',JSON.stringify({list:'completed',attemptId,segment:'WEB'}));
    x.reject(/收件後不能改 acceptanceIds/,'mark','WP-69',JSON.stringify({list:'returned',attemptId,acceptanceIds:['ART-2'],integrated:false,resultEvidence:[out]}));
    x.cli('mark','WP-69',JSON.stringify({list:'completed',attemptId,acceptanceIds:['ART-1'],evidence:[out]}));
    assert.deepEqual(read(x.f('dispatch.json')).packages.completed.find(i=>i.id==='WP-69').acceptanceIds,['ART-1']);
  });

  test(platform+' #064 dispatch order puts first the packages whose actions unlock others, and a blocked package names its suppliers',t=>{
    // With few seats, starting work that unlocks nothing first lengthens the whole run. A blocked package lists what is
    // missing, who supplies it, which version and what releases it (execution design §2 step 2).
    const x=fixture(t);
    const plan=x.init().reconciliation;
    assert.deepEqual(plan.eligible,['WP-OPS','WP-WEB','WP-68','WP-69']);
    const blocked=plan.blocked.find(b=>b.id==='WP-70');
    assert.equal(blocked.waitKind,'dependency');
    assert.deepEqual(blocked.needs.map(n=>n.what),['WEB/develop','OPS/develop']);
    assert.match(blocked.needs[0].provider,/執行線 main、WP-WEB/);
    assert.equal(blocked.needs[0].version,read(x.f('segments.json')).segments[0].actions[0].commit);
    assert.match(blocked.release,/segment-action/);assert.match(blocked.owner,/WP-OPS/);
  });

  test(platform+' #064 a legacy run refuses permits and keeps v1.33.0 direct registration',t=>{
    // Legacy runs (GDB, V9) resume under the new skill. One reserve must not switch them to part of the V4 rules.
    const x=fixture(t,{legacy:true});x.init();
    for(const [cmd,...args] of [['reserve','WP-69',JSON.stringify(x.status)],['launch','WP-69','x'],['cancel-reservation','WP-69','x'],['resolve-start','WP-69','{}']])
      x.reject(/舊案（未啟用 workflowRevision 4）/,cmd,...args);
    assert.equal(fs.existsSync(x.f('action-reservations.json')),false);
    x.cli('mark','WP-69',JSON.stringify({list:'inFlight',handle:'agent:z',purpose:'work',environment:'local'}));
    // A reservation file left by an earlier build, which still accepted reserve on legacy runs, does not switch the run.
    write(x.f('action-reservations.json'),[{run:x.root,executorId:x.binding.executorId,id:'WP-68',attemptId:crypto.randomUUID(),item:{id:'WP-68'},reservedAt:time()}]);
    x.cli('mark','WP-68',JSON.stringify({list:'inFlight',handle:'agent:y',purpose:'work',environment:'local'}));
  });

  test(platform+' #064 resume-observed is not a V4 path',t=>{
    // It would put a package back in flight without a permit, and the next collect would fail. Codex names the
    // commands to use; Claude Code never offered it.
    const x=fixture(t);x.init();
    const r=x.node('dispatch.cjs',['resume-observed',x.root,x.root,crypto.randomUUID(),crypto.randomUUID()]);
    assert.equal(r.status,1);
    assert.match(r.stderr,codex?/V4 案件不用 resume-observed[\s\S]*reserve[\s\S]*resolve-start/:/Usage/);
  });
}
