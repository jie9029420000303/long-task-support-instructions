// Isolated CLI replay. Synthetic native log envelopes test the two parsers,
// never count these fixtures as a live platform acceptance run.
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawnSync,execFile}=require('node:child_process'),crypto=require('node:crypto'),os=require('node:os');
const hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const write=(file,value)=>fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));
const read=f=>JSON.parse(fs.readFileSync(f));
const time=()=>new Date().toISOString();
const runAsync=require('node:util').promisify(execFile);
for(const [platform,dir] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',dir,'skills/long-task-supervisor/scripts');
  const dispatcher=path.join(scripts,'dispatch.cjs'),actions=require(path.join(scripts,'segment-actions.cjs'));
  const identity=id=>platform==='codex'?{CODEX_THREAD_ID:id,CODEX_SESSION_ID:id}:{CLAUDE_SESSION_ID:id};
  function fixture(t,cap=2){
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'actions-'))),wp=path.join(root,'wp');
    // Telemetry refuses an archive inside the task folder (telemetry.cjs), so it lives in its own folder beside it.
    const tele=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'actions-tele-')));
    const f=name=>path.join(root,name);
    t.after(()=>{fs.rmSync(root,{recursive:true,force:true});fs.rmSync(tele,{recursive:true,force:true});});
    fs.mkdirSync(wp);fs.mkdirSync(f('work'));
    const env={...process.env,CODEX_HOME:root,CLAUDE_CONFIG_DIR:root,HOME:root,LONG_TASK_HOME:root,LONG_TASK_TELEMETRY_DIR:tele};
    delete env.CODEX_THREAD_ID;delete env.CODEX_SESSION_ID;delete env.CLAUDE_SESSION_ID;
    const versionFile=f('work/input');
    write(versionFile,'version for isolated preparation');
    const sha256=hash(versionFile),commit='sha256:'+sha256;
    const binding={executorId:crypto.randomUUID(),platform,workflowVersion:11,workflowRevision:4,createdAt:time(),allowedRoots:[root],dispatchAudit:{enabled:true},executorLog:f('main.jsonl')};
    Object.assign(env,identity(binding.executorId));
    write(f('contract.json'),{criteria:[{id:'ART-1'},{id:'WEB-1'},{id:'OPS-1'}]});
    binding.contractSha256=hash(f('contract.json'));write(f('binding.json'),binding);
    write(f('base.json'),{capacity:{verified:cap,evidence:[versionFile]}});
    const spec={rules:'fixture',inputFormat:'text',forbidden:'writes',exceptions:'report',stops:[],protectSensitive:true};
    const status={purpose:'work',environment:'local',versionFile};
    const upstream=id=>({id,criteria:[id+'-1'],actions:[{id:'develop',kind:'develop',criteria:[id+'-1'],requires:[],authorization:'isolated'}]});
    const art={id:'ART',criteria:['ART-1'],actions:[]};
    const table=[upstream('WEB'),upstream('OPS'),art];
    function add(n,resource='無',requires=[],segment=art){
      const id='WP-WEB-'+n;
      const action={id:'op'+n,criteria:[segment.criteria[0]],kind:'develop',authorization:'isolated',commit,requires,
        scope:{inputs:[{path:versionFile,sha256}],outputs:[f(id+'.out')],environment:'local',workspace:f('work'),editable:[],exclusiveResources:resource==='無'?[]:[resource]}};
      segment.actions.push(action);actions.fields(segment);actions.validate(table);write(f('segments.json'),{segments:table});
      write(path.join(wp,id+'.md'),['[工作包] id='+id+'；依賴：無','[狀態] '+JSON.stringify({list:'ready',...status}),
        '[區段] '+segment.id,'[區段動作] '+action.id,'[驗收條目] '+segment.criteria[0],'[工作區]','path: '+f('work'),'worktree: temp','base: '+commit,
        '[可修改範圍] 無','[共用資源] '+resource,'[驗證規格] '+JSON.stringify(spec),''].join('\n'));
      return id;
    }
    function raw(...args){return spawnSync(process.execPath,[dispatcher,args[0],root,...args.slice(1)],{env,encoding:'utf8',timeout:20000});}
    function cli(...args){
      const r=raw(...args);assert.equal(r.status,0,args[0]+' '+r.stderr);return JSON.parse(r.stdout);
    }
    const init=()=>cli('from-wp',root,'--base',f('base.json'));
    const reserve=id=>cli('reserve',root,id,JSON.stringify(status)).attemptId;
    const launch=(id,attempt)=>cli('launch',root,id,attempt);
    const reject=(pattern,...args)=>{const r=raw(...args);assert.equal(r.status,1,r.stdout);assert.match(r.stderr,pattern);};
    return {root,wp,f,binding,env,add,status,init,cli,reserve,launch,reject,table,versionFile,tele};
  }
  test(platform+' #064 independent WEB 68 and 69 can reserve, 70 and same worker switch require real upstream receipts',t=>{
    const {add,init,root,cli,status,reserve,reject}=fixture(t);
    const a=add(68),b=add(69),c=add(70,'無',['WEB/develop','OPS/develop']);
    const initial=init().reconciliation;
    assert.deepEqual(initial.eligible,[a,b]);assert.match(initial.blocked[0].reason,/WEB\/develop/);
    const snapshot=n=>({packages:{inFlight:[{id:b,handle:'agent:same',segment:'ART',segmentAction:'op'+n,acceptanceIds:['ART-1']}]}});
    assert.throws(()=>actions.dispatchCheck(root,snapshot(70),snapshot(69)),/WEB\/develop/);
    reject(/WEB\/develop/,'reserve',root,c,JSON.stringify(status));
    reject(/預留/,'mark',root,b,JSON.stringify({...status,list:'inFlight',handle:'agent:early'}));
    reserve(a);reserve(b);
    const plan=cli('reconcile');assert.equal(plan.capacity.free,0);assert.equal(plan.capacity.reserved,2);
    assert.deepEqual(plan.eligible,[]);reject(/已預留/,'reserve',root,a,JSON.stringify(status));
  });
  test(platform+' a single transaction owns the resource even when two processes race',async t=>{
    const {root,env,add,init,status,f,binding,table}=fixture(t);
    // Each line reserves work of a segment it owns: ART stays with main, WEB is registered to lane WEB.
    table[0].lane='WEB';
    const ids=[add(68,'瀏覽器:one'),add(69,'browser:one',[],table[0])];
    const lane=f('lanes/WEB'),cfg={...binding,executorId:crypto.randomUUID(),lane:{id:'WEB',task:root}};
    fs.mkdirSync(path.join(lane,'wp'),{recursive:true});
    write(f('lanes.json'),{limit:2,lanes:[{id:'WEB',run:lane,executorId:cfg.executorId}]});
    write(path.join(lane,'binding.json'),cfg);fs.copyFileSync(f('contract.json'),path.join(lane,'contract.json'));
    fs.renameSync(f('wp/'+ids[1]+'.md'),path.join(lane,'wp',ids[1]+'.md'));
    init();
    await runAsync(process.execPath,[dispatcher,'from-wp',lane,lane,'--base',f('base.json')],{env:{...env,...identity(cfg.executorId)},timeout:20000});
    const results=await Promise.allSettled([root,lane].map((dir,i)=>runAsync(process.execPath,[dispatcher,'reserve',dir,dir,ids[i],JSON.stringify(status)],{env:{...env,...identity(i?cfg.executorId:binding.executorId)},timeout:20000})));
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1,JSON.stringify(results));
    assert.match(results.find(r=>r.status==='rejected').reason.stderr,/browser:one/);
    assert.equal(read(f('action-reservations.json')).length,1);
  });
  test(platform+' missing or renamed scope and changing capacity cannot be disguised as a heartbeat',t=>{
    const {root,add,init,reserve,f,table,reject,status,launch}=fixture(t);
    const id=add(69);init();
    const attempt=reserve(id);
    table[2].actions[0].authorization='changed after reserve';
    write(f('segments.json'),{segments:table});
    reject(/授權/,'launch',root,id,attempt);
    const snapshot=uses=>({packages:{inFlight:[{id,handle:'agent:same',segment:'ART',segmentAction:'op69',acceptanceIds:['ART-1'],
      workspace:{path:f('work'),base:table[2].actions[0].commit},environment:'local',uses}]}});
    assert.throws(()=>actions.dispatchCheck(root,snapshot([{key:'db:x',units:1}]),snapshot([])),/資源不一致/);
    write(f('segments.json'),{segments:[]});
    assert.throws(()=>actions.dispatchCheck(root,snapshot([])),/核准動作|授權動作/);
  });
  test(platform+' a pause and input drift prevent a launch, and no timeout releases an uncertain start',t=>{
    const {root,f,add,init,reserve,launch,reject,cli,versionFile,status}=fixture(t,1);
    const a=add(68),b=add(69);init();const attempt=reserve(a);
    reject(/席位/,'reserve',root,b,JSON.stringify(status));
    write(f('PAUSED.json'),{});reject(/暫停|前置/,'launch',root,a,attempt);
    fs.unlinkSync(f('PAUSED.json'));write(versionFile,'new version');reject(/缺件|版本/,'launch',root,a,attempt);
    cli('cancel-reservation',a,attempt);write(versionFile,'version for isolated preparation');
    const next=reserve(b);launch(b,next);
    reject(/不可重派/,'launch',root,b,next);reject(/失聯/,'cancel-reservation',b,next);
    assert.equal(cli('reconcile').capacity.free,0);
  });
  test(platform+' missing registration reconciles the actual turn before collection; a late unrelated receipt cannot adopt it',t=>{
    const {root,f,env,binding,add,init,reserve,launch,cli,reject,status,tele}=fixture(t);
    const id=add(69);init();const attempt=reserve(id),{proofCommand}=launch(id,attempt);
    const codex=platform==='codex',d=new Date(),agent=crypto.randomUUID(),turn=crypto.randomUUID();
    const dir=codex?path.join(root,'sessions',String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')):path.join(root,binding.executorId,'subagents');
    fs.mkdirSync(dir,{recursive:true});
    const transcript=path.join(dir,(codex?'rollout-':'agent-')+agent+'.jsonl');
    const event=(type,data)=>fs.appendFileSync(transcript,JSON.stringify({timestamp:time(),type,...(codex?{payload:data}:{uuid:turn,message:data})})+'\n');
    if(codex){
      event('session_meta',{thread_source:'subagent',session_id:binding.executorId,id:agent});
      event('event_msg',{type:'task_started',turn_id:turn});event('turn_context',{model:'isolated'});
      event('response_item',{type:'function_call',name:'exec_command',call_id:'c',arguments:proofCommand});
    }else{
      event('user',{content:'fixture '+id});
      event('assistant',{model:'isolated',content:[{type:'tool_use',name:'Bash',id:'c',input:{command:proofCommand}}]});
    }
    const proof=spawnSync(process.execPath,[path.join(scripts,'action-proof.cjs'),root,attempt],{env,cwd:f('work'),encoding:'utf8',timeout:10000});
    assert.equal(proof.status,0,proof.stderr);
    const state={list:'inFlight',handle:'agent:'+agent,attemptId:attempt,...status};
    reject(/首次活動/,'mark',root,id,JSON.stringify(state));
    if(codex)event('response_item',{type:'function_call_output',call_id:'c',output:proof.stdout});
    else event('user',{content:[{type:'tool_result',tool_use_id:'c',content:proof.stdout}]});
    const report=cli('reconcile');
    assert.equal(report.reservations[0].observed.turnId,turn);
    assert.equal(report.reservations[0].observed.verified,true);
    reject(/首次活動/,'mark',root,id,JSON.stringify({...state,handle:'agent:other'}));
    cli('mark',root,id,JSON.stringify(state));cli('from-wp',root);
    assert.equal(read(f('dispatch.json')).packages.inFlight[0].activeTurnId,turn);
    const out=f(id+'.out');write(out,'reviewed inventory');
    const result={status:{list:'returned',evidence:[out],resultEvidence:[out]},verdict:{kind:'adopt'},findings:[],acceptance:[]};
    write(f('result.json'),{...result,attemptId:'late'});reject(/遲到交件[\s\S]*attemptId "late"[\s\S]*這份交件不採用/,'collect',root,id,f('result.json'));
    write(f('result.json'),{...result,attemptId:attempt});cli('collect',root,id,f('result.json'));
    assert.equal(cli('reconcile').capacity.free,2);
    assert.ok(read(f('action-reservations.json'))[0].collectedAt);
    // The collected attempt stays with the package into completed, also when mark leaves the field out.
    // Sent back for rework, the same package cannot reuse that attempt to skip a new dispatch.
    cli('mark',root,id,JSON.stringify({list:'completed',acceptanceIds:['ART-1'],evidence:[out]}));
    cli('mark',root,id,JSON.stringify({list:'ready',...status}));
    reject(/原派工及收件回執/,'mark',root,id,JSON.stringify({list:'completed',handle:'agent:'+agent,attemptId:attempt,acceptanceIds:['ART-1'],evidence:[out]}));
    // Every write above was measured: a failed collection leaves telemetry-retry.jsonl and an empty archive, which this
    // fixture hid while its archive sat inside the task folder.
    assert.equal(fs.existsSync(f('telemetry-retry.jsonl')),false,fs.existsSync(f('telemetry-retry.jsonl'))?fs.readFileSync(f('telemetry-retry.jsonl'),'utf8'):'');
    assert.ok(fs.readdirSync(tele,{recursive:true}).length,'the telemetry archive stays empty');
  });
  test(platform+' #064 action work enters returned or completed only through its own collected attempt, whatever the handle',t=>{
    const {f,add,init,reject}=fixture(t);
    const id=add(69);init();
    const snapshot=read(f('dispatch.json')),[item]=snapshot.packages.ready;
    const moved=(list,row)=>{const s=structuredClone(snapshot);s.packages.ready=[];s.packages[list]=[row];write(f('moved.json'),s);return f('moved.json');};
    for(const handle of ['main','resource:lab'])reject(/主線或資源代號/,'write',moved('completed',{...item,handle}));
    reject(/主線或資源代號/,'write',moved('returned',{...item,handle:'main',integrated:false,resultEvidence:[item.evidence[0]]}));
    // Dropping the action fields, or a new package for the same criterion, still works for the action table.
    reject(/主線或資源代號/,'write',moved('completed',{id,handle:'main',acceptanceIds:['ART-1'],evidence:item.evidence}));
    const other=structuredClone(snapshot);other.packages.completed=[{id:'WP-NEW',handle:'main',acceptanceIds:['ART-1'],evidence:item.evidence}];
    write(f('other.json'),other);reject(/主線或資源代號/,'write',f('other.json'));
    reject(/原派工及收件回執/,'write',moved('completed',{...item,handle:'agent:x'}));
    reject(/原派工及收件回執/,'write',moved('completed',item));
    assert.deepEqual(read(f('dispatch.json')).packages.ready.map(i=>i.id),[id]);
  });
  test(platform+' a legacy run keeps writing its own completions directly',t=>{
    const {f,add,init,cli,binding}=fixture(t);
    delete binding.workflowRevision;write(f('binding.json'),binding);
    const id=add(69);init();
    const snapshot=read(f('dispatch.json')),[item]=snapshot.packages.ready;
    snapshot.packages.ready=[];snapshot.packages.completed=[{...item,handle:'main'}];write(f('moved.json'),snapshot);
    cli('write',f('moved.json'));
    assert.equal(read(f('dispatch.json')).packages.completed[0].id,id);
  });
  test(platform+' a legacy run collects a result without attemptId though its own STATUS carried one, as v1.33.0 does',t=>{
    // Checks that refuse a step a legacy contract allows apply to new tasks only. v1.33.0 has no attempts, so a legacy
    // executor that wrote an attemptId field into its own STATUS still has its result collected (r6 R6P-3).
    const {f,root,add,init,cli,binding,status}=fixture(t);
    delete binding.workflowRevision;write(f('binding.json'),binding);
    const id=add(70);init();
    cli('mark',root,id,JSON.stringify({...status,list:'inFlight',handle:'agent:'+crypto.randomUUID(),attemptId:'legacy-x'}));
    const out=f(id+'.out');write(out,'delivered');
    write(f('result.json'),{status:{list:'returned',evidence:[out],resultEvidence:[out]},verdict:{kind:'adopt'},findings:[],acceptance:[]});
    cli('collect',root,id,f('result.json'));
    assert.deepEqual(read(f('dispatch.json')).packages.returned.map(i=>i.id),[id]);
  });
  test(platform+' #066 a segment without actions waits as one action for its dependsOn segment, in dispatch, scheduling and deploy alike',t=>{
    const {root,f,binding}=fixture(t),lanes=require(path.join(scripts,'lanes.cjs'));
    write(f('segments.json'),{segments:[{id:'WEB',criteria:['WEB-1'],dependsOn:[]},{id:'OPS',criteria:['OPS-1'],dependsOn:['WEB']},{id:'ART',criteria:['ART-1'],dependsOn:[]}]});
    const item={id:'p',handle:'main',segment:'OPS',acceptanceIds:['OPS-1']},dispatch=()=>actions.checkItem(item,actions.view(root),binding);
    const reasons=kind=>actions.blockers(root,'OPS',kind).map(b=>b.reason);
    assert.deepEqual(reasons('sharedTest'),[['WEB']]);assert.deepEqual(reasons('accept'),[['WEB']]);
    assert.throws(dispatch,/區段前置：WEB/);
    assert.deepEqual(lanes.readySegments(root).blocked,[{segment:'OPS',missing:['WEB']}]);
    write(f('dispatch.json'),{acceptance:{items:[{id:'WEB-1',status:'EXCLUDED'}]}});
    assert.deepEqual(reasons('sharedTest'),[]);assert.doesNotThrow(dispatch);
    // A legacy run keeps checking such a segment at dispatch only.
    fs.unlinkSync(f('dispatch.json'));delete binding.workflowRevision;write(f('binding.json'),binding);
    assert.deepEqual(reasons('sharedTest'),[]);assert.throws(dispatch,/區段前置：WEB/);
  });
}
