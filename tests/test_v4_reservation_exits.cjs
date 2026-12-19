// Isolated CLI replay with synthetic native logs (a Codex rollout, a Claude Code subagent transcript), never a live
// platform run. It covers what r4_parallel found stuck or miscounted: a reservation whose approval changes between the
// read-back and the registration (19-1), the reason a blocked package gives (19-2), and the machine total across tasks
// (19-4).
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
  function fixture(t,{cap=2,home,states={}}={}){
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'exits-')));
    const tele=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'exits-tele-')));
    t.after(()=>{fs.rmSync(root,{recursive:true,force:true});fs.rmSync(tele,{recursive:true,force:true});});
    const f=(...n)=>path.join(root,...n);
    fs.mkdirSync(f('wp'));fs.mkdirSync(f('work'));
    const env={...process.env,CODEX_HOME:root,CLAUDE_CONFIG_DIR:root,HOME:root,LONG_TASK_HOME:home||root,LONG_TASK_TELEMETRY_DIR:tele};
    for(const k of ['CODEX_THREAD_ID','CODEX_SESSION_ID','CODEX_TURN_ID','CLAUDE_SESSION_ID'])delete env[k];
    const versionFile=write(f('work','input'),'version for isolated preparation'),sha256=hash(versionFile),commit='sha256:'+sha256;
    const criteria=['WEB-1','OPS-1','ART-1','ART-2'];
    // supervise.cjs amend checks the change against the contract's principles and the user's own words in its sources.
    const source=write(f('spec-source.txt'),'isolated fixture source'),words=write(f('jay-quote.md'),'核對完成，同意。');
    write(f('contract.json'),{goal:'isolated fixture',authorization:'isolated sandbox only',sources:[{path:source,sha256:hash(source)},{path:words,sha256:hash(words)}],
      principles:[{id:'private',quote:'不公開',scope:criteria}],criteria:criteria.map(id=>({id,requirement:'fixture '+id,source,verify:'read original'}))});
    const binding={executorId:crypto.randomUUID(),supervisorId:crypto.randomUUID(),platform,workflowVersion:11,workflowRevision:4,createdAt:time(),
      allowedRoots:[root],projectRoot:root,dispatchAudit:{enabled:true},executorLog:f('main.jsonl'),contractSha256:hash(f('contract.json'))};
    Object.assign(env,identity(binding.executorId));
    write(f('binding.json'),binding);write(f('daemon-state.json'),{phase:'watching'});
    write(f('base.json'),{capacity:{verified:cap,evidence:[versionFile]}});
    const scope=out=>({inputs:[{path:versionFile,sha256}],outputs:[f(out)],environment:'local',workspace:f('work'),editable:[],exclusiveResources:[]});
    const act=(id,ids,requires,out)=>({id,kind:'develop',criteria:ids,requires,authorization:'isolated',commit,scope:scope(out)});
    const table=[{id:'WEB',criteria:['WEB-1'],actions:[act('develop',['WEB-1'],[],'WP-WEB.out')]},{id:'OPS',criteria:['OPS-1'],actions:[act('develop',['OPS-1'],[],'WP-OPS.out')]},
      {id:'ART',criteria:['ART-1','ART-2'],actions:[act('op68',['ART-1'],[],'WP-68.out'),act('op69',['ART-1'],[],'WP-69.out'),act('op70',['ART-1'],['WEB/develop','OPS/develop'],'WP-70.out')]}];
    write(f('segments.json'),{schemaVersion:1,updatedAt:time(),segments:require(path.join(scripts,'segments.cjs')).validate({segments:table},criteria)});
    const spec={rules:'fixture',inputFormat:'text',forbidden:'writes',exceptions:'report',stops:[],protectSensitive:true};
    const status={purpose:'work',environment:'local',versionFile};
    const pkg=(id,segment,action,ids)=>write(f('wp',id+'.md'),['[工作包] id='+id+'；依賴：無','[狀態] '+JSON.stringify(states[id]||{list:'ready',...status}),
      '[區段] '+segment,'[區段動作] '+action,'[驗收條目] '+ids.join('、'),'[工作區]','path: '+f('work'),'worktree: temp','base: '+commit,
      '[可修改範圍] 無','[共用資源] 無','[驗證規格] '+JSON.stringify(spec),''].join('\n'));
    pkg('WP-WEB','WEB','develop',['WEB-1']);pkg('WP-OPS','OPS','develop',['OPS-1']);
    for(const n of [68,69,70])pkg('WP-'+n,'ART','op'+n,['ART-1']);
    const node=(script,args,extra={},cwd=root)=>spawnSync(process.execPath,[path.join(scripts,script),...args],{env:{...env,...extra},cwd,encoding:'utf8',timeout:30000});
    const stateful=new Set(['from-wp','reserve','launch','mark','collect']);
    const raw=(cmd,...args)=>node('dispatch.cjs',[cmd,root,...(stateful.has(cmd)?[root]:[]),...args]);
    const cli=(cmd,...args)=>{const r=raw(cmd,...args);assert.equal(r.status,0,cmd+' '+r.stderr);return JSON.parse(r.stdout);};
    const reject=(pattern,cmd,...args)=>{const r=raw(cmd,...args);assert.equal(r.status,1,cmd+' should be refused: '+r.stdout);assert.match(r.stderr,pattern);return r.stderr;};
    const refuse=(pattern,id,body)=>reject(pattern,'resolve-start',id,JSON.stringify({reason:'主線核對原生紀錄與平台回覆',evidence:['平台代理清單'],...body}));
    const prove=(attempt,cwd=f('work'))=>{const r=node('action-proof.cjs',[root,attempt],{},cwd);return {code:r.status,stdout:r.stdout,stderr:r.stderr};};
    // A native subagent log. Each turn opens with a message; its tool calls and results follow in order.
    function agent(id=crypto.randomUUID(),model='isolated'){
      const d=new Date(),folder=codex?f('sessions',String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')):f(binding.executorId,'subagents');
      const file=path.join(folder,(codex?'rollout-':'agent-')+id+'.jsonl');
      fs.mkdirSync(folder,{recursive:true});
      const ev=(type,data,turn)=>fs.appendFileSync(file,JSON.stringify({timestamp:time(),type,...(codex?{payload:data}:{uuid:turn,message:data})})+'\n');
      if(codex)ev('session_meta',{thread_source:'subagent',session_id:binding.executorId,id});
      const self={id,handle:'agent:'+id,
        turn(text){const t=crypto.randomUUID();
          if(codex){ev('event_msg',{type:'task_started',turn_id:t},t);ev('turn_context',{model},t);ev('event_msg',{type:'user_message',message:text},t);}
          else ev('user',{content:text},t);
          return t;},
        call(t,command){const c='c-'+crypto.randomUUID();
          if(codex)ev('response_item',{type:'function_call',name:'exec_command',call_id:c,arguments:command},t);
          else ev('assistant',{model,content:[{type:'tool_use',name:'Bash',id:c,input:{command}}]},t);
          return c;},
        result(t,c,output){if(codex)ev('response_item',{type:'function_call_output',call_id:c,output},t);
          else ev('user',{content:[{type:'tool_result',tool_use_id:c,content:output}]},t);},
        // A turn whose first tool call runs the proof command; its result is written as the platform would.
        proof(text,launched){const t=self.turn(text),c=self.call(t,launched.proofCommand),r=prove(launched.attemptId);self.result(t,c,r.stdout||r.stderr);return {turn:t,...r};}};
      return self;
    }
    // The formal amendment entry, run by the supervisor: one authorization change backed by the user's own words.
    function amend(id='auth-'+crypto.randomUUID().slice(0,8)){
      const input=write(f('amend-'+id+'.json'),{id,contractSha256:binding.contractSha256,
        authority:{role:'user',at:time(),locator:'line 1',quote:'核對完成，同意。',source:{path:words,sha256:hash(words)}},
        principleReview:[{id:'private',result:'match',reason:'隔離沙盒內，不公開'}],
        changes:[{action:'authorization',id,scope:'隔離測試',instruction:'只在隔離沙盒執行',replaces:'原授權'}]});
      const r=node('supervise.cjs',['amend',root,input],identity(binding.supervisorId));
      assert.equal(r.status,0,'amend '+r.stderr);
    }
    const init=()=>cli('from-wp','--base',f('base.json'));
    const reserve=(id,state=status)=>cli('reserve',id,JSON.stringify(state)).attemptId;
    const launch=(id,attemptId)=>cli('launch',id,attemptId);
    const markIn=(id,attemptId,a)=>cli('mark',id,JSON.stringify({...status,list:'inFlight',handle:a.handle,attemptId}));
    const result=(id,attemptId)=>{const out=write(f(id+'.out'),'delivered '+id);
      return write(f('result-'+crypto.randomUUID()+'.json'),{attemptId,status:{list:'returned',evidence:[out],resultEvidence:[out]},verdict:{kind:'adopt'},findings:[],acceptance:[]});};
    // Reserved, launched and read back by a new agent, not yet registered: the window r4_parallel 19-1 hit.
    function readBack(id){const attemptId=reserve(id),launched=launch(id,attemptId),a=agent(),p=a.proof('工作包 '+id+' 第一步執行讀回指令',launched);
      assert.equal(p.code,0,p.stderr);return {attemptId,launched,agent:a};}
    const listed=attemptId=>cli('reconcile').reservations.find(r=>r.attemptId===attemptId);
    return {root,f,binding,env,status,node,raw,cli,reject,refuse,agent,amend,init,reserve,launch,markIn,result,readBack,listed};
  }

  test(platform+' #064 an amendment after the read-back leaves a working way out: withdraw, reserve again for the same agent, read back anew, register',t=>{
    // The supervisor can amend the contract at any time, also while a subagent sits between its read-back and its
    // registration. That permit was approved under the old contract and can never be registered. Before, every exit
    // refused it, so the finished work could not be collected, the package could not be dispatched again, the seat
    // stayed taken and the closing check waited for good.
    const x=fixture(t);x.init();
    const {attemptId,launched,agent:a}=x.readBack('WP-69');
    x.amend();
    const row=x.listed(attemptId);
    assert.equal(row.reason,'預留後核定內容已變');assert.deepEqual(row.changed,['契約已修訂']);assert.match(row.next,/cancel-reservation/);
    // Every other exit names the one that works.
    x.reject(/這次許可不能登記在途[\s\S]*契約已修訂[\s\S]*cancel-reservation/,'mark','WP-69',JSON.stringify({...x.status,list:'inFlight',handle:a.handle,attemptId}));
    x.refuse(/不能當成未啟動[\s\S]*cancel-reservation/,'WP-69',{decision:'not-started',attemptId});
    x.refuse(/不需裁決[\s\S]*cancel-reservation/,'WP-69',{decision:'executor',attemptId,agent:a.handle});
    x.refuse(/原執行者[\s\S]*cancel-reservation/,'WP-69',{decision:'not-executor',agent:a.handle});
    x.reject(/動作或工作包已預留[\s\S]*cancel-reservation/,'reserve','WP-69',JSON.stringify(x.status));
    // The old permit is not read back again under the new contract: the agent is told to stop and report.
    const stale=a.proof('契約已修訂，請在新回合重跑讀回',launched);
    assert.notEqual(stale.code,0);assert.match(stale.stderr,/授權或工作包已變（契約已修訂）[\s\S]*停止工作/);
    const withdrawn=x.cli('cancel-reservation','WP-69',attemptId);
    assert.deepEqual(withdrawn.changed,['契約已修訂']);assert.match(withdrawn.next,/STATUS 填原 handle/);
    assert.deepEqual(read(x.f('action-reservations.json')).find(r=>r.attemptId===attemptId).withdrawn,['契約已修訂']);
    // Released at once: the closing check and a line's completion read the same pending list.
    assert.deepEqual(require(path.join(scripts,'action-reservations.cjs')).pending(x.root),[]);
    assert.equal(x.cli('reconcile').capacity.free,2);
    // The same agent continues under the new contract with a new permit and a new read-back as its turn's first call.
    const next=x.reserve('WP-69',{...x.status,handle:a.handle}),relaunched=x.launch('WP-69',next);
    assert.equal(a.proof('依修訂後的契約續做，第一步執行新的讀回指令',relaunched).code,0);
    x.markIn('WP-69',next,a);
    x.cli('collect','WP-69',x.result('WP-69',next));
    assert.equal(x.cli('reconcile').capacity.free,2);
  });

  test(platform+' #064 withdrawing a void permit frees its seat for other work and lets the package be archived',t=>{
    // With one seat a void permit stopped all further dispatch, and archiving its package was refused with advice
    // (collect, not-started) that could not work there.
    const x=fixture(t,{cap:1});x.init();
    const {attemptId}=x.readBack('WP-69');
    x.amend();
    x.reject(/席位/,'reserve','WP-68',JSON.stringify(x.status));
    x.reject(/WP-69 還有未收回的預留[\s\S]*reconcile/,'mark','WP-69',JSON.stringify({list:'archived',reason:'修約後不做'}));
    x.cli('cancel-reservation','WP-69',attemptId);
    x.cli('mark','WP-69',JSON.stringify({list:'archived',reason:'修約後不做，已請代理停止，產出不採用'}));
    x.reserve('WP-68');
  });

  test(platform+' #064 a launched permit stays held while nothing it was approved under changed, and a registered package is collected',t=>{
    // Losing touch with a launched agent does not show it never started: only a change that voids the permit lets the
    // mainline withdraw it. Once registered, an amendment does not stop collection (amend_after_mark).
    const x=fixture(t);x.init();
    const held=x.reserve('WP-68');x.launch('WP-68',held);
    x.reject(/失聯[\s\S]*resolve-start not-started/,'cancel-reservation','WP-68',held);
    const {attemptId,agent:a}=x.readBack('WP-69');
    x.markIn('WP-69',attemptId,a);
    x.amend();
    x.reject(/已登記在途/,'cancel-reservation','WP-69',attemptId);
    x.cli('collect','WP-69',x.result('WP-69',attemptId));
  });

  test(platform+' #064 a package file edited after the read-back: the original keeps the permit, a kept edit is withdrawn',t=>{
    // The agent started from the file it read back. Restoring that file keeps the permit as before; with the edit kept
    // the work is no longer what was approved, so the permit is withdrawn and the package reserved again.
    const x=fixture(t);x.init();
    const {attemptId,agent:a}=x.readBack('WP-69');
    const file=x.f('wp','WP-69.md'),original=fs.readFileSync(file,'utf8');
    fs.writeFileSync(file,original.replace('[可修改範圍] 無','[可修改範圍] '+x.f('work','extra.txt')));
    const row=x.listed(attemptId);
    assert.equal(row.reason,'預留後核定內容已變');assert.deepEqual(row.changed,['工作包檔已改']);assert.match(row.next,/改回原檔/);
    x.reject(/不一致|預留後核定內容已變/,'mark','WP-69',JSON.stringify({...x.status,list:'inFlight',handle:a.handle,attemptId}));
    fs.writeFileSync(file,original);
    assert.equal(x.listed(attemptId).reason,'已開工，待接回原代理並登記');
    // mark rewrites the [狀態] line itself before its last check; that line is the program's record, not an edit.
    x.markIn('WP-69',attemptId,a);
    const other=x.readBack('WP-68');
    fs.appendFileSync(x.f('wp','WP-68.md'),'補充：輸入改用另一份檔案\n');
    assert.deepEqual(x.cli('cancel-reservation','WP-68',other.attemptId).changed,['工作包檔已改']);
  });

  test(platform+' #064 a change to the approved action after the read-back is reported and the permit can be withdrawn',t=>{
    // The supervisor may narrow or replace an action (supervise.cjs segments) while its package is between read-back
    // and registration; the permit names the old approval and is withdrawn the same way.
    const x=fixture(t);x.init();
    const {attemptId,agent:a}=x.readBack('WP-69');
    const table=read(x.f('segments.json'));
    table.segments.find(s=>s.id==='ART').actions.find(c=>c.id==='op69').authorization='narrowed after the read-back';
    write(x.f('segments.json'),table);
    const row=x.listed(attemptId);
    assert.equal(row.reason,'預留後核定內容已變');assert.deepEqual(row.changed,['核定動作已改']);
    x.reject(/./,'mark','WP-69',JSON.stringify({...x.status,list:'inFlight',handle:a.handle,attemptId}));
    assert.deepEqual(x.cli('cancel-reservation','WP-69',attemptId).changed,['核定動作已改']);
  });

  test(platform+' #064 a blocked package keeps the reason it gives, and what the action check found goes with it',t=>{
    // Measurement, all_blocked and the supervisor read this plan. Replacing a wait on a person or another system with
    // the action check's error put that time under "unknown" and sent the supervisor a reason the package never gave
    // (r4_parallel 19-2). A ready package still reports what its check found.
    const blockedAs=(kind,extra)=>({list:'blocked',kind,purpose:'work',...extra});
    const x=fixture(t,{states:{
      'WP-70':blockedAs('external',{environment:'local',versionFile:undefined,waitFor:'等 WEB 新介面定版'}),
      'WP-68':blockedAs('user',{blockedReason:'等 Jay 決定介面文案'}),
      'WP-69':{list:'ready',purpose:'work'}}});
    const plan=x.init().reconciliation,entry=id=>plan.blocked.find(b=>b.id===id);
    const p70=entry('WP-70'),p68=entry('WP-68'),p69=entry('WP-69');
    assert.deepEqual([p70.waitKind,p70.reason,p70.release],['external','external','等 WEB 新介面定版']);
    assert.equal(p70.actionCheck.waitKind,'dependency');assert.deepEqual(p70.actionCheck.needs.map(n=>n.what),['WEB/develop','OPS/develop']);
    assert.deepEqual([p68.waitKind,p68.reason],['user','等 Jay 決定介面文案']);
    assert.match(p68.actionCheck.reason,/不一致/);assert.equal(p68.actionCheck.waitKind,'action');
    assert.equal(p69.waitKind,'action');assert.match(p69.reason,/不一致/);assert.equal(p69.actionCheck,undefined);
    // all_blocked hands the supervisor the same entries once nothing is ready or in flight.
    const all=fixture(t,{states:Object.fromEntries(['WP-WEB','WP-OPS','WP-68','WP-69','WP-70'].map(id=>[id,blockedAs(id==='WP-68'?'user':'external',{waitFor:'等 '+id+' 的外部結果'})]))});
    all.init();
    const audit=require(path.join(scripts,'dispatch-audit.cjs'));
    const packages=audit.allBlocked(read(all.f('dispatch.json')),all.root,all.binding).packages;
    assert.deepEqual(packages.map(p=>[p.id,p.kind,p.waitKind]).sort(),[['WP-68','user','user'],['WP-69','external','external'],['WP-70','external','external'],['WP-OPS','external','external'],['WP-WEB','external','external']]);
    assert.match(packages.find(p=>p.id==='WP-68').actionCheck.reason,/不一致/);
  });

  test(platform+' #064 the machine total counts subagents other tasks reserved and have not registered yet',t=>{
    // reserve and launch write no snapshot, so another task saw none of those agents and both filled the machine past
    // the total Jay set for it after the 2026-11-14 crash. A reservation untouched for six hours stops counting, like a
    // stale snapshot, so a dead run cannot hold the machine for good.
    const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'exits-home-')));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
    write(path.join(home,'capacity.json'),{totalAgents:3});
    const A=fixture(t,{home}),B=fixture(t,{home});
    for(const x of [A,B]){write(path.join(home,'runs',crypto.randomUUID()+'.json'),{run:x.root,registeredAt:time()});x.init();}
    const machine=()=>JSON.parse(A.node('machine.cjs',['status']).stdout);
    assert.deepEqual(Object.keys(machine()).sort(),['agentsInFlight','config','configFile','runs']);
    for(const id of ['WP-68','WP-69'])A.launch(id,A.reserve(id));
    const status=machine();
    assert.equal(status.agentsReserved,2);assert.equal(status.runs.find(r=>r.run===A.root).reserved,2);
    B.reserve('WP-68');
    B.reject(/席位/,'reserve','WP-69',JSON.stringify(B.status));
    const old=new Date(Date.now()-7*3600000).toISOString();
    write(A.f('action-reservations.json'),read(A.f('action-reservations.json')).map(r=>({...r,reservedAt:old,launchedAt:old})));
    const after=machine();
    assert.equal(after.runs.find(r=>r.run===A.root).reserved,undefined);assert.equal(after.agentsReserved,1);
    B.reserve('WP-69');
  });

  // The close check guard.cjs runs when the supervisor accepts the final submission (task-policy.cjs confirm).
  const closing=x=>{try{require(path.join(scripts,'task-policy.cjs')).confirm(read(x.f('binding.json')),read(x.f('contract.json')),{results:[]},x.root);return '';}
    catch(error){return error.message;}};

  test(platform+' #064 a permit read back by an agent that already owns another package is withdrawn, and nothing holds the close',t=>{
    // One agent does one package, so registration refuses an agent handed a second permit. Before, every exit led back
    // to that refused mark: the seat, the package and the closing check were held for good, and only editing the
    // package file on purpose got out (r5 R5P-1).
    const x=fixture(t);x.init();
    const first=x.readBack('WP-68');x.markIn('WP-68',first.attemptId,first.agent);
    x.cli('collect','WP-68',x.result('WP-68',first.attemptId));
    const attemptId=x.reserve('WP-69'),launched=x.launch('WP-69',attemptId);
    assert.equal(first.agent.proof('另外接工作包 WP-69，第一步執行讀回指令',launched).code,0);
    const row=x.listed(attemptId);
    assert.equal(row.reason,'讀回的代理不能登記');assert.equal(row.refused.agentId,first.agent.id);assert.match(row.refused.reason,/belongs to WP-68/);
    assert.match(row.next,/cancel-reservation[\s\S]*新的子代理[\s\S]*第一個工具呼叫跑新的讀回指令/);
    x.reject(/Use a new subagent/,'mark','WP-69',JSON.stringify({...x.status,list:'inFlight',handle:first.agent.handle,attemptId}));
    x.refuse(/不需裁決[\s\S]*讀回的代理不能登記[\s\S]*cancel-reservation/,'WP-69',{decision:'executor',attemptId,agent:first.agent.handle});
    x.refuse(/不能當成未啟動[\s\S]*讀回的代理不能登記/,'WP-69',{decision:'not-started',attemptId});
    assert.match(closing(x),/尚有派出動作未收回/);
    const out=x.cli('cancel-reservation','WP-69',attemptId);
    assert.equal(out.refused.agentId,first.agent.id);assert.match(out.next,/產出不採用[\s\S]*新的子代理/);
    assert.doesNotMatch(closing(x),/尚有派出動作未收回/);
    // A new agent takes the package under a new permit and it is collected.
    const again=x.readBack('WP-69');x.markIn('WP-69',again.attemptId,again.agent);
    x.cli('collect','WP-69',x.result('WP-69',again.attemptId));
  });

  test(platform+' #064 a permit read back by an agent below Sonnet has the same way out, and a registrable agent still keeps its permit',t=>{
    // The platform can start a subagent below Sonnet without any mistake by the mainline. Registration rightly refuses
    // it, and the permit must still be released. Losing touch with a registrable agent is no reason to withdraw.
    const x=fixture(t);x.init();
    const kept=x.readBack('WP-68');
    x.reject(/失聯不等於未啟動/,'cancel-reservation','WP-68',kept.attemptId);
    assert.equal(x.listed(kept.attemptId).reason,'已開工，待接回原代理並登記');
    const attemptId=x.reserve('WP-69'),launched=x.launch('WP-69',attemptId),low=x.agent(undefined,'claude-haiku-4-5');
    assert.equal(low.proof('工作包 WP-69 第一步執行讀回指令',launched).code,0);
    // The refusal is the message the mainline sees first, and on both platforms it names the way out. Codex alone has
    // read the agent's model from the native log by then, and its older message sent the case to the supervisor, who has
    // no command that releases the permit, so the platforms gave two different next steps (r6 R6P-1).
    x.reject(/這次許可不能登記在途。WP-69 讀回的代理不能登記（代理 [^）]+ 登記會被拒「實際模型 claude-haiku-4-5 低於 Sonnet」）。用 cancel-reservation 撤回這次許可/,
      'mark','WP-69',JSON.stringify({...x.status,list:'inFlight',handle:low.handle,attemptId}));
    const row=x.listed(attemptId);assert.equal(row.reason,'讀回的代理不能登記');assert.match(row.refused.reason,/claude-haiku-4-5 低於 Sonnet/);
    assert.deepEqual(x.cli('cancel-reservation','WP-69',attemptId).refused,row.refused);
    const again=x.readBack('WP-69');x.markIn('WP-69',again.attemptId,again.agent);
  });

  test(platform+' #064 after the executor changes, the way out sends the package to a new agent of the new mainline',t=>{
    // The original agent's native log stays under the old mainline, where the new one cannot verify it. Told to go on,
    // it would read back a second permit nobody can register (r5 R5P-3). There is no command for the change, so the
    // test rewrites binding.json and the snapshot together.
    const x=fixture(t);x.init();
    const {attemptId,agent:a}=x.readBack('WP-69');
    const executorId=crypto.randomUUID();
    for(const name of ['binding.json','dispatch.json'])write(x.f(name),{...read(x.f(name)),executorId});
    x.binding.executorId=executorId;Object.assign(x.env,identity(executorId));
    const row=x.listed(attemptId);
    // Only a new agent of the new mainline can go on, so neither the reconciliation nor the withdrawal first tells the
    // mainline to let the original agent continue. Doing so cost one more release through abandoned (r6 R6P-4).
    assert.deepEqual(row.changed,['執行主線已換']);assert.match(row.next,/執行主線換了[\s\S]*新主線派出的新代理/);
    assert.doesNotMatch(row.next,/原代理續做|填原 handle/);
    // The refusals that name the barred permit read the same way on as the reconciliation.
    for(const said of [x.reject(/這次許可不能登記在途[\s\S]*執行主線已換[\s\S]*cancel-reservation/,'mark','WP-69',JSON.stringify({...x.status,list:'inFlight',handle:a.handle,attemptId})),
      x.refuse(/不能當成未啟動[\s\S]*cancel-reservation/,'WP-69',{decision:'not-started',attemptId})]){
      assert.match(said,/新主線派出的新代理/);assert.doesNotMatch(said,/原代理續做|填原 handle/);
    }
    const out=x.cli('cancel-reservation','WP-69',attemptId);
    assert.match(out.next,/^席位與工作包已釋放，這次 attemptId 作廢。執行主線換了[\s\S]*新主線派出的新代理/);
    assert.doesNotMatch(out.next,/原代理續做|填原 handle/);
    const again=x.readBack('WP-69');x.markIn('WP-69',again.attemptId,again.agent);
  });

  // A turn whose first tool call runs the proof command while the platform has not written its result yet.
  const unanswered=(x,a,launched)=>{const turn=a.turn('工作包 WP-69 第一步執行讀回指令'),call=a.call(turn,launched.proofCommand);
    const r=x.node('action-proof.cjs',[x.root,launched.attemptId],{},x.f('work'));assert.equal(r.status,0,r.stderr);return {turn,call,stdout:r.stdout};};
  const abandon=(attemptId,extra={})=>JSON.stringify({decision:'abandoned',attemptId,reason:'平台代理清單查無這個代理，原生紀錄也沒有讀回的工具結果，確認它已停止',evidence:['平台代理清單'],...extra});

  test(platform+' #064 a read-back whose receipt never shows has a way out: the mainline rules the agent gone, the attempt is void and a new agent goes on',t=>{
    // After an executor change, an agent of the old mainline that reads back a new permit leaves its log where the new
    // mainline cannot read it. The permit waits for a receipt that never comes. Before, the waiting state only said
    // wait, and cancel, not-started, not-executor and executor all refused, so the seat, the package and the closing
    // check were held for good (r5 R5P-5).
    const x=fixture(t);x.init();
    const old=x.agent();
    const executorId=crypto.randomUUID();
    for(const name of ['binding.json','dispatch.json'])write(x.f(name),{...read(x.f(name)),executorId});
    x.binding.executorId=executorId;Object.assign(x.env,identity(executorId));
    const attemptId=x.reserve('WP-69'),launched=x.launch('WP-69',attemptId);
    assert.equal(old.proof('工作包 WP-69 第一步執行讀回指令',launched).code,0);
    const row=x.listed(attemptId);
    assert.equal(row.reason,'已讀回工作區，等待平台回執');assert.match(row.next,/resolve-start abandoned[\s\S]*改派新代理/);
    x.reject(/失聯不等於未啟動/,'cancel-reservation','WP-69',attemptId);
    x.refuse(/不能當成未啟動/,'WP-69',{decision:'not-started',attemptId});
    x.refuse(/原生紀錄查無這個代理/,'WP-69',{decision:'not-executor',agent:old.handle});
    assert.match(closing(x),/尚有派出動作未收回/);
    // The program checks the fields; whether the agent stopped is the mainline's finding.
    x.reject(/reason/,'resolve-start','WP-69',JSON.stringify({decision:'abandoned',attemptId}));
    const out=x.cli('resolve-start','WP-69',abandon(attemptId));
    assert.equal(out.attemptId,attemptId);assert.match(out.next,/作廢[\s\S]*交件一律不收[\s\S]*改派新代理/);
    assert.equal(read(x.f('action-start-resolutions.json')).at(-1).decision,'abandoned');
    assert.equal(x.listed(attemptId),undefined);
    assert.doesNotMatch(closing(x),/尚有派出動作未收回/);
    const again=x.readBack('WP-69');x.markIn('WP-69',again.attemptId,again.agent);
    x.cli('collect','WP-69',x.result('WP-69',again.attemptId));
  });

  test(platform+' #064 a voided read-back delivers nothing: its registration, a second read-back and its collect are refused, also after a new agent took the package',t=>{
    // Voiding rests on the mainline's word that the agent stopped. If it was only out of reach and hands in later,
    // nothing carrying that attempt may count: its output is not adopted and the package went to a new agent.
    const x=fixture(t);x.init();
    const attemptId=x.reserve('WP-69'),launched=x.launch('WP-69',attemptId),a=x.agent();
    unanswered(x,a,launched);
    assert.equal(x.listed(attemptId).reason,'已讀回工作區，等待平台回執');
    x.cli('resolve-start','WP-69',abandon(attemptId));
    const late=x.result('WP-69',attemptId);
    x.reject(/交件缺原派工及收件回執/,'collect','WP-69',late);
    x.reject(/查無此工作包的有效預留/,'mark','WP-69',JSON.stringify({...x.status,list:'inFlight',handle:a.handle,attemptId}));
    assert.match(x.node('action-proof.cjs',[x.root,attemptId],{},x.f('work')).stderr,/已撤回或作廢/);
    const again=x.readBack('WP-69');x.markIn('WP-69',again.attemptId,again.agent);
    x.reject(/遲到交件/,'collect','WP-69',late);
    x.cli('collect','WP-69',x.result('WP-69',again.attemptId));
    // Once the new agent's work is collected, the late result must not replace it under the new attempt, also when
    // it names no attempt at all: every result of a new task names the attempt it delivers.
    const snapshot=fs.readFileSync(x.f('dispatch.json'),'utf8');
    x.reject(/遲到交件/,'collect','WP-69',late);
    x.reject(/結果檔沒有寫 attemptId/,'collect','WP-69',x.result('WP-69'));
    assert.equal(fs.readFileSync(x.f('dispatch.json'),'utf8'),snapshot);
  });

  test(platform+' #064 when the platform receipt shows, the read-back goes on as before and abandoned is refused',t=>{
    // The new exit is only for a receipt that never shows. A receipt late by any time is still a working start, and
    // the mainline's word must not void it, nor a permit no agent has read back yet.
    const x=fixture(t);x.init();
    const attemptId=x.reserve('WP-69'),launched=x.launch('WP-69',attemptId),a=x.agent();
    x.refuse(/abandoned 只用在/,'WP-69',{decision:'abandoned',attemptId});
    const {turn,call,stdout}=unanswered(x,a,launched);
    assert.equal(x.listed(attemptId).reason,'已讀回工作區，等待平台回執');
    a.result(turn,call,stdout);
    assert.equal(x.listed(attemptId).reason,'已開工，待接回原代理並登記');
    x.refuse(/abandoned 只用在[\s\S]*補做 mark/,'WP-69',{decision:'abandoned',attemptId});
    x.markIn('WP-69',attemptId,a);
    x.cli('collect','WP-69',x.result('WP-69',attemptId));
  });

  test(platform+' #064 a refused result says what to do: one missing its attempt is told to name it and goes in, one naming another attempt is not adopted',t=>{
    // The two refusals ask for different steps. A result without the field usually comes from the attempt at work, so
    // its message asks for that attempt's id from its dispatch receipt, and once it is added the collect goes through.
    // A result naming a withdrawn, void or collected attempt is not adopted and the current attempt goes on. Neither
    // message prints the attempt the package holds now, since a stale result relabelled from it would replace the new
    // agent's work.
    const x=fixture(t);x.init();
    const attemptId=x.reserve('WP-69'),launched=x.launch('WP-69',attemptId);
    unanswered(x,x.agent(),launched);
    x.cli('resolve-start','WP-69',abandon(attemptId));
    const again=x.readBack('WP-69');x.markIn('WP-69',again.attemptId,again.agent);
    const current=new RegExp(again.attemptId),snapshot=fs.readFileSync(x.f('dispatch.json'),'utf8');
    const missing=x.reject(/WP-69 的結果檔沒有寫 attemptId。[\s\S]*見那次派工的回執[\s\S]*補上後重跑 collect[\s\S]*已撤回或作廢時，這份交件不會被採用/,
      'collect','WP-69',x.result('WP-69'));
    const stale=x.reject(new RegExp('遲到交件，WP-69 的結果檔寫的 attemptId "'+attemptId+'" 屬於已撤回、作廢或先前收過的那次派工，這份交件不採用，這包目前的派工照常進行'),
      'collect','WP-69',x.result('WP-69',attemptId));
    for(const message of [missing,stale])assert.doesNotMatch(message,current);
    assert.equal(fs.readFileSync(x.f('dispatch.json'),'utf8'),snapshot);
    // Following the first message with the id from the receipt of the attempt that did the work, the collect goes in.
    x.cli('collect','WP-69',x.result('WP-69',again.launched.attemptId));
    // Following the second, the stale result stays out and the collected work stays as it is.
    const collected=fs.readFileSync(x.f('dispatch.json'),'utf8');
    x.reject(/遲到交件[\s\S]*這份交件不採用/,'collect','WP-69',x.result('WP-69',attemptId));
    assert.equal(fs.readFileSync(x.f('dispatch.json'),'utf8'),collected);
  });
}
