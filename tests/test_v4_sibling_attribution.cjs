'use strict';
// Synthetic native logs only: no real conversation record or project data is read or copied. Direct inspect() calls and
// isolated CLI replays stand in for subagents and never count as a live platform run.
// Why it matters: in parallel development the mainline names sibling packages in briefs and follow-ups, whatever the
// documents ask. On 2026-12-17 the WEB 68 to 70 briefs each named the agent's own package file and the sibling working
// beside it, and the replay listed five unregistered starts for three packages. Read as starts, such mentions held the
// sibling, a finished prerequisite whose output path a brief cites, and a package whose agent was asked a question after
// collection (fourth-round review r4_parallel 19-5, 19-6, 19-8), so normal work stopped for a manual ruling every time.
// The permit link decides what an agent works on. Only an agent linked to no permit is judged by the packages it names,
// and each package is listed once, with every such agent.
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process'),crypto=require('node:crypto'),os=require('node:os');
const hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const write=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));return file;};
// Log times strictly increase, so which turn came first never rests on two writes in one millisecond.
let last=0;
const time=()=>new Date(last=Math.max(Date.now(),last+1)).toISOString();
const REASON='平台已開工，查無本次啟動許可',ids=['WP-WEB-68','WP-WEB-69','WP-WEB-70'];
const name=id=>id.toLowerCase().replaceAll('-','_');
// A brief in the structure the mainline used on 2026-12-17: the agent's own package and its package file, and for 68 and
// 70 the sibling working beside it.
const brief=(id,folder)=>'你是長任務開發子代理 /root/'+name(id)+'，工作包 '+id+'（ART 開發）。工作包檔 '+path.join(folder,id+'.md')+'。'+
  ({'WP-WEB-68':'另一子代理 WP-WEB-70 同時在別的分支把 WEB 整合候選合併進 ART，你只在自己的分支改。',
    'WP-WEB-70':'另一子代理 WP-WEB-68 同時在別的分支改 ART 後端，你不要改功能。'}[id]||'')+'第一步執行讀回指令。';
// A native subagent log as each platform files it. A Codex multi-agent message keeps only its header in the text part
// and the message itself in an encrypted_content part; a Claude Code subagent turn opens with a user prompt.
function nativeAgent(platform,folder,agentName,session){
  const codex=platform==='codex',id=crypto.randomUUID(),file=path.join(folder,(codex?'rollout-':'agent-')+id+'.jsonl');
  fs.mkdirSync(folder,{recursive:true});
  const ev=(type,data,turn)=>fs.appendFileSync(file,JSON.stringify({timestamp:time(),type,...(codex?{payload:data}:{uuid:turn,message:data})})+'\n');
  if(codex)ev('session_meta',{thread_source:'subagent',session_id:session,id,agent_path:'/root/'+agentName});
  let kind='NEW_TASK';
  const self={id,handle:'agent:'+id,sourceFile:file,
    turn(text){
      const t=crypto.randomUUID();
      if(codex){
        ev('event_msg',{type:'task_started',turn_id:t},t);ev('turn_context',{model:'isolated'},t);
        ev('response_item',{type:'agent_message',author:'/root',recipient:'/root/'+agentName,content:[
          {type:'input_text',text:'Message Type: '+kind+'\nTask name: /root/'+agentName+'\nSender: /root\nPayload:\n\n'},
          {type:'encrypted_content',encrypted_content:text}]},t);
      }else ev('user',{content:text},t);
      kind='MESSAGE';
      return t;
    },
    call(t,command){
      const c='c-'+crypto.randomUUID();
      if(codex)ev('response_item',{type:'function_call',name:'exec_command',call_id:c,arguments:command},t);
      else ev('assistant',{model:'isolated',content:[{type:'tool_use',name:'Bash',id:c,input:{command}}]},t);
      return c;
    },
    result(t,c,output){
      if(codex)ev('response_item',{type:'function_call_output',call_id:c,output},t);
      else ev('user',{content:[{type:'tool_result',tool_use_id:c,content:output}]},t);
    },
    // A turn that opens with a message and runs one command.
    work(text,command='ls'){const t=self.turn(text),c=self.call(t,command);self.result(t,c,'ok');return t;}};
  return self;
}
for(const [platform,dir] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',dir,'skills/long-task-supervisor/scripts');
  const {inspect}=require(path.join(scripts,'action-observation.cjs'));
  const temp=t=>{const d=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'siblings-')));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;};
  const rows=issues=>issues.map(i=>[i.id,i.reason,i.agents,i.turns.map(turn=>turn.turnId)]);
  const proofCall=(run,attemptId)=>"node '/skills/long-task-supervisor/scripts/action-proof.cjs' '"+run+"' "+attemptId;

  test(platform+' three subagents with no permit whose briefs name each other are listed once per package, with every agent that named it',t=>{
    // The replay listed 68, 70, 69, 70, 68: one row per agent and package, so a package two briefs named showed up twice
    // and the mainline saw five starts for three packages. Each package needs one check, of every agent on it.
    const work=temp(t),folder=path.join(work,'work-WEB','state','wp');
    const [a68,a69,a70]=ids.map(id=>{const a=nativeAgent(platform,work,name(id),'exec');a.opening=a.work(brief(id,folder));return a;});
    assert.deepEqual(rows(inspect([],[a68,a69,a70],new Set(ids)).issues),[
      ['WP-WEB-68',REASON,[a68.id,a70.id],[a68.opening,a70.opening]],
      ['WP-WEB-69',REASON,[a69.id],[a69.opening]],
      ['WP-WEB-70',REASON,[a68.id,a70.id],[a68.opening,a70.opening]]]);
  });

  test(platform+' an agent naming its own package before its read-back stays for the mainline, while the sibling it names does not',t=>{
    // The permit covers the work from the read-back on, so earlier turns on the package are checked by the mainline. The
    // sibling named in the same message is no start of it: one agent takes one package.
    const work=temp(t),attemptId=crypto.randomUUID(),receipt=crypto.randomBytes(24).toString('hex');
    const launchedAt=time(),a=nativeAgent(platform,work,'wp_web_68','exec');
    const early=a.work(brief('WP-WEB-68',path.join(work,'wp')));
    const read=a.turn('請在新回合的第一個工具呼叫執行讀回指令'),c=a.call(read,proofCall(work,attemptId));a.result(read,c,'讀回完成，回執 '+receipt);
    const seen=inspect([{id:'WP-WEB-68',attemptId,launchedAt,proof:{receipt}}],[a],new Set(ids));
    assert.deepEqual(seen.links.get(attemptId),[{agentId:a.id,turns:[read],verified:true}]);
    assert.deepEqual(rows(seen.issues),[['WP-WEB-68','原代理在讀回前已有活動',[a.id],[early]]]);
  });

  test(platform+' a permit withdrawn after its read-back keeps the turns before it; a use after it, or of a permit voided before launch, is held',t=>{
    // A read-back permit is withdrawn when the approved work changes. Its executor's turns before that were work under a
    // valid permit and must not turn suspect afterwards; using the permit after the withdrawal, or a permit voided before
    // anyone launched it, authorizes nothing.
    const work=temp(t),attemptId=crypto.randomUUID(),voided=crypto.randomUUID(),receipt=crypto.randomBytes(24).toString('hex');
    const launchedAt=time(),a=nativeAgent(platform,work,'wp_web_69','exec');
    const read=a.turn('工作包 WP-WEB-69 第一步執行讀回指令'),c=a.call(read,proofCall(work,attemptId));a.result(read,c,'讀回完成，回執 '+receipt);
    a.work('工作包 WP-WEB-69 補第 2 節');
    const cancelledAt=time();
    const late=a.turn('工作包 WP-WEB-69 重跑讀回指令'),again=a.call(late,proofCall(work,attemptId));a.result(late,again,'許可已作廢');
    const b=nativeAgent(platform,work,'wp_web_70','exec'),stale=b.work('工作包 WP-WEB-70 第一步執行讀回指令',proofCall(work,voided));
    const records=[{id:'WP-WEB-69',attemptId,launchedAt,proof:{receipt},cancelledAt},{id:'WP-WEB-70',attemptId:voided,cancelledAt:launchedAt}];
    const seen=inspect(records,[a,b],new Set(ids));
    assert.deepEqual(seen.links.get(attemptId),[{agentId:a.id,turns:[read],verified:true}]);
    assert.deepEqual(rows(seen.issues),[['WP-WEB-69','已收回或作廢的啟動許可仍有活動',[a.id],[late]],
      ['WP-WEB-70','已收回或作廢的啟動許可仍有活動',[b.id],[stale]]]);
  });

  // An isolated run: one segment with three independent actions (70 may need 69's action receipt), three seats.
  function fixture(t,{op70requires=[]}={}){
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'siblings-run-'))),f=(...n)=>path.join(root,...n);
    t.after(()=>{fs.rmSync(root,{recursive:true,force:true});fs.rmSync(root+'-tele',{recursive:true,force:true});});
    fs.mkdirSync(f('wp'));fs.mkdirSync(f('work'));
    const env={...process.env,CODEX_HOME:root,CLAUDE_CONFIG_DIR:root,HOME:root,LONG_TASK_HOME:root,LONG_TASK_TELEMETRY_DIR:root+'-tele'};
    for(const key of ['CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID'])delete env[key];
    const versionFile=write(f('work','input'),'version for isolated preparation'),sha256=hash(versionFile),commit='sha256:'+sha256;
    const binding={executorId:crypto.randomUUID(),supervisorId:crypto.randomUUID(),platform,workflowVersion:11,workflowRevision:4,createdAt:time(),
      allowedRoots:[root],projectRoot:root,dispatchAudit:{enabled:true},executorLog:f('main.jsonl'),expertDesk:{id:'desk',authorization:'allow'}};
    const source=write(f('spec-source.txt'),'isolated fixture source');
    write(f('contract.json'),{goal:'isolated sibling fixture',authorization:'isolated sandbox only',sources:[{path:source,sha256:hash(source)}],
      criteria:[{id:'ART-1',requirement:'fixture ART-1',source,verify:'read original'}]});
    binding.contractSha256=hash(f('contract.json'));write(f('binding.json'),binding);
    write(f('daemon-state.json'),{phase:'watching'});
    write(f('main.jsonl'),JSON.stringify({type:'assistant',timestamp:time(),message:{model:'claude-opus-4-6'}})+'\n');
    write(f('base.json'),{capacity:{verified:3,evidence:[versionFile]},acceptance:{revision:commit,items:[{id:'ART-1',status:'PENDING',evidence:[source]}]}});
    const status={purpose:'work',environment:'local',versionFile};
    const action=(n,requires=[])=>({id:'op'+n,kind:'develop',criteria:['ART-1'],requires,authorization:'isolated',commit,
      scope:{inputs:[{path:versionFile,sha256}],outputs:[f('WP-WEB-'+n+'.out')],environment:'local',workspace:f('work'),editable:[],exclusiveResources:[]}});
    const segments=require(path.join(scripts,'segments.cjs')).validate({segments:[{id:'ART',criteria:['ART-1'],
      actions:[action(68),action(69),action(70,op70requires)]}]},['ART-1']);
    write(f('segments.json'),{schemaVersion:1,updatedAt:time(),segments});
    const spec={rules:'fixture',inputFormat:'text',forbidden:'writes',exceptions:'report',stops:[],protectSensitive:true};
    for(const id of ids)write(f('wp',id+'.md'),['[工作包] id='+id+'；依賴：無','[狀態] '+JSON.stringify({list:'ready',...status}),
      '[區段] ART','[區段動作] op'+id.slice(-2),'[驗收條目] ART-1','[工作區]','path: '+f('work'),'worktree: temp','base: '+commit,
      '[可修改範圍] 無','[共用資源] 無','[驗證規格] '+JSON.stringify(spec),''].join('\n'));
    const identity=platform==='codex'?{CODEX_THREAD_ID:binding.executorId,CODEX_SESSION_ID:binding.executorId}:{CLAUDE_SESSION_ID:binding.executorId};
    const exec=(script,args)=>spawnSync(process.execPath,[path.join(scripts,script),...args],{env:{...env,...identity},cwd:root,encoding:'utf8',timeout:30000});
    const raw=(cmd,...args)=>exec('dispatch.cjs',[cmd,root,...(['from-wp','reserve','launch','mark','collect'].includes(cmd)?[root]:[]),...args]);
    const cli=(cmd,...args)=>{const r=raw(cmd,...args);assert.equal(r.status,0,cmd+' '+r.stderr);return JSON.parse(r.stdout);};
    const d=new Date(),folder=platform==='codex'?f('sessions',String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0'))
      :f(binding.executorId,'subagents');
    const x={f,status,cli,
      reject(pattern,cmd,...args){const r=raw(cmd,...args);assert.equal(r.status,1,cmd+' should be refused: '+r.stdout);assert.match(r.stderr,pattern);return r.stderr;},
      init:()=>cli('from-wp','--base',f('base.json')),
      brief:id=>brief(id,f('wp')),
      agent:id=>nativeAgent(platform,folder,name(id),binding.executorId),
      reserve:id=>cli('reserve',id,JSON.stringify(status)).attemptId,
      launch:(id,attemptId)=>cli('launch',id,attemptId),
      // A turn whose first tool call runs the proof command, its result written as the platform would.
      proof(a,text,launched){
        const t=a.turn(text),c=a.call(t,launched.proofCommand);
        const r=spawnSync(process.execPath,[path.join(scripts,'action-proof.cjs'),root,launched.attemptId],{env,cwd:f('work'),encoding:'utf8',timeout:30000});
        a.result(t,c,r.stdout||r.stderr);assert.equal(r.status,0,r.stderr);
        return t;
      },
      markIn:(id,attemptId,a)=>cli('mark',id,JSON.stringify({...status,list:'inFlight',handle:a.handle,attemptId})),
      result(id,attemptId){const out=write(f(id+'.out'),'delivered '+id);
        return write(f('result-'+crypto.randomUUID()+'.json'),{attemptId,status:{list:'returned',evidence:[out],resultEvidence:[out]},verdict:{kind:'adopt'},findings:[],acceptance:[]});},
      collect:(id,attemptId)=>cli('collect',id,x.result(id,attemptId)),
      complete:(id,attemptId,a)=>cli('mark',id,JSON.stringify({...status,list:'completed',attemptId,handle:a.handle})),
      segmentAction(action,attemptId,out){
        const r=exec('supervise.cjs',['segment-action',root,write(f('receipt-'+crypto.randomUUID()+'.json'),{action,attemptId,commit,evidence:[out]})]);
        assert.equal(r.status,0,r.stderr);
      },
      decide:(id,body)=>cli('resolve-start',id,JSON.stringify({reason:'主線核對原生紀錄與平台回覆',evidence:['平台代理清單'],...body})),
      listed:()=>cli('reconcile').reservations};
    x.held=id=>x.listed().filter(r=>r.id===id&&!r.attemptId);
    // reserve, launch, a new agent whose opening turn runs the read-back first, and mark.
    x.start=(id,text=x.brief(id))=>{
      const attemptId=x.reserve(id),launched=x.launch(id,attemptId),agent=x.agent(id),turn=x.proof(agent,text,launched);
      x.markIn(id,attemptId,agent);
      return {attemptId,agent,turn};
    };
    return x;
  }

  test(platform+' 68 and 70 hold permits and their briefs name each other: neither is held, reserved together or one after the other',t=>{
    // Two packages developed side by side name each other. Holding the sibling refused the second reservation when they
    // went out one after the other, and the deliveries when they went out together, each time until a manual ruling.
    const together=fixture(t);together.init();
    const a68=together.reserve('WP-WEB-68'),a70=together.reserve('WP-WEB-70');
    const l68=together.launch('WP-WEB-68',a68),l70=together.launch('WP-WEB-70',a70);
    const A=together.agent('WP-WEB-68'),C=together.agent('WP-WEB-70');
    together.proof(A,together.brief('WP-WEB-68'),l68);together.proof(C,together.brief('WP-WEB-70'),l70);
    together.markIn('WP-WEB-68',a68,A);together.markIn('WP-WEB-70',a70,C);
    assert.deepEqual(together.listed(),[]);
    together.collect('WP-WEB-68',a68);together.collect('WP-WEB-70',a70);
    together.complete('WP-WEB-68',a68,A);together.complete('WP-WEB-70',a70,C);
    const apart=fixture(t);apart.init();
    const first=apart.start('WP-WEB-68');
    assert.deepEqual(apart.listed(),[]);
    const second=apart.start('WP-WEB-70');
    apart.collect('WP-WEB-70',second.attemptId);apart.collect('WP-WEB-68',first.attemptId);
    apart.complete('WP-WEB-70',second.attemptId,second.agent);apart.complete('WP-WEB-68',first.attemptId,first.agent);
    assert.deepEqual(apart.listed(),[]);
  });

  test(platform+' r4 19-5: a brief citing the output path of a finished prerequisite does not hold the prerequisite',t=>{
    // A downstream brief names the upstream result it builds on, and the path carries the upstream package ID. Read as a
    // start, the finished WP-WEB-69 could not move from returned to completed.
    const x=fixture(t,{op70requires:['ART/op69']});x.init();
    const up=x.start('WP-WEB-69');
    x.collect('WP-WEB-69',up.attemptId);
    x.segmentAction('ART/op69',up.attemptId,x.f('WP-WEB-69.out'));
    x.start('WP-WEB-70','工作包 WP-WEB-70。前置結果原件 '+x.f('WP-WEB-69.out')+'。第一步執行讀回指令。');
    assert.deepEqual(x.held('WP-WEB-69'),[]);
    x.complete('WP-WEB-69',up.attemptId,up.agent);
    x.reserve('WP-WEB-68');
  });

  test(platform+' r4 19-6: a question to the original agent after collection does not hold its own package',t=>{
    // After collection the mainline still asks the same agent where its output is, naming the package. That agent is the
    // package's executor; reading the question as a new start stopped the move to completed until a manual ruling.
    const x=fixture(t,{op70requires:['ART/op69']});x.init();
    const up=x.start('WP-WEB-69');
    x.collect('WP-WEB-69',up.attemptId);
    up.agent.work('WP-WEB-69 的輸出檔是 '+x.f('WP-WEB-69.out')+' 嗎？只要回答路徑，不用再改任何東西。','ls '+x.f('WP-WEB-69.out'));
    assert.deepEqual(x.held('WP-WEB-69'),[]);
    x.complete('WP-WEB-69',up.attemptId,up.agent);
    x.segmentAction('ART/op69',up.attemptId,x.f('WP-WEB-69.out'));
    assert.ok(x.cli('reconcile').eligible.includes('WP-WEB-70'));
  });

  test(platform+' r4 19-8: a brief naming a sibling in flight does not hold the sibling\'s collection',t=>{
    // Briefs warn about the sibling working beside them ("do not touch the files WP-WEB-70 is changing"). Holding the
    // sibling for that warning stopped its collection until a manual ruling.
    const x=fixture(t);x.init();
    const sibling=x.start('WP-WEB-70','工作包 WP-WEB-70。第一步執行讀回指令。');
    const own=x.start('WP-WEB-68','工作包 WP-WEB-68。注意 WP-WEB-70 正在改介面，不要動同一批檔案。第一步執行讀回指令。');
    assert.deepEqual(x.listed(),[]);
    x.collect('WP-WEB-70',sibling.attemptId);x.collect('WP-WEB-68',own.attemptId);
  });

  test(platform+' agents with no permit are listed once per package with every agent, and a package frees once all of them are settled',t=>{
    // An agent started outside the skill may work on every package its brief names, so each of them waits for the
    // mainline before it is reserved; one listing per package names every agent the mainline has to check.
    const x=fixture(t);x.init();
    const [A,B,C]=ids.map(id=>{const a=x.agent(id);a.work(x.brief(id));return a;});
    const listed=x.listed();
    assert.equal(listed.length,3);
    assert.deepEqual(Object.fromEntries(listed.map(r=>[r.id,[r.reason,[...r.agents].sort()]])),
      {'WP-WEB-68':[REASON,[A.id,C.id].sort()],'WP-WEB-69':[REASON,[B.id]],'WP-WEB-70':[REASON,[A.id,C.id].sort()]});
    x.decide('WP-WEB-68',{decision:'not-executor',agent:A.handle,reason:'只讀了交辦，沒有動 68 的檔案'});
    const refused=x.reject(/未對帳的啟動/,'reserve','WP-WEB-68',JSON.stringify(x.status));
    assert.ok(refused.includes(C.id)&&!refused.includes(A.id),refused);
    x.decide('WP-WEB-68',{decision:'not-executor',agent:C.handle,reason:'只讀了交辦，沒有動 68 的檔案'});
    x.reserve('WP-WEB-68');
  });

  test(platform+' an agent working on its own package before its read-back holds that delivery until the mainline links those turns',t=>{
    // Turns before the read-back are not covered by the permit, so the mainline confirms they were the same executor
    // before the package is collected; the sibling the same message names stays free.
    const x=fixture(t);x.init();
    const attemptId=x.reserve('WP-WEB-69'),launched=x.launch('WP-WEB-69',attemptId),B=x.agent('WP-WEB-69');
    const early=B.work('工作包 WP-WEB-69 先看範圍，WP-WEB-70 正在改的檔案不要動');
    x.proof(B,'請在新回合的第一個工具呼叫執行讀回指令',launched);
    x.markIn('WP-WEB-69',attemptId,B);
    assert.deepEqual(x.listed().map(r=>[r.id,r.reason,r.agents,r.turns.map(turn=>turn.turnId)]),[['WP-WEB-69','原代理在讀回前已有活動',[B.id],[early]]]);
    x.reject(/另有未授權回合[\s\S]*原代理在讀回前已有活動/,'collect','WP-WEB-69',x.result('WP-WEB-69',attemptId));
    x.decide('WP-WEB-69',{decision:'executor',attemptId,agent:B.handle});
    x.collect('WP-WEB-69',attemptId);
  });
}
