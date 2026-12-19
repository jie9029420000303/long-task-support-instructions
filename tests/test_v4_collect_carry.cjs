'use strict';
// r4 E2E-2 and 19-2 (fourth-round review). dispatch.cjs collect replaces a package's [狀態] with the result file's
// status, and what the package had before survived only through lists each path kept for itself. A collect applying a
// supervisor ruling kept none of the receipt records, so the documented ruling result file (status and ruling) was
// refused until the executor copied adoptedEvidence and testRun back from the snapshot by hand. A received package kept
// no environment, version file or resource units, so a package collected into blocked failed its authorized action's
// check on every later plan: its wait was reported as an action mismatch instead of its own reason, and measurement
// counted it that way. Older runs accepted an acceptance item carrying the read-only adopted field (r4 L4), which A4
// refused for every run. A fix package's ruling (r5 A5-D1) was refused unless the result file named the commit again,
// though the receipt that adopted the fix had already checked and registered it. Isolated CLI replay with synthetic
// native logs, never a live platform run. A ruling that named the fix's commit as an abbreviation of the same commit
// was refused as another commit (r6 R6-CD-2).
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawnSync,execFileSync}=require('node:child_process'),crypto=require('node:crypto'),os=require('node:os');
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
const hash=file=>digest(fs.readFileSync(file));
const write=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));return file;};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const time=()=>new Date().toISOString();
const pick=(item,keys)=>Object.fromEntries(keys.map(k=>[k,item[k]]));
for(const [platform,dir] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',dir,'skills/long-task-supervisor/scripts');
  const codex=platform==='codex';
  // A V4 run with one package, WP-68, whose authorized action names the workspace, version, environment and the one
  // slot of a shared test environment it uses (action-reservations.md).
  function fixture(t,options={}){
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'collect-carry-')));
    const tele=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'collect-carry-tele-')));
    t.after(()=>{fs.rmSync(root,{recursive:true,force:true});fs.rmSync(tele,{recursive:true,force:true});});
    const f=(...n)=>path.join(root,...n);
    fs.mkdirSync(f('wp'));fs.mkdirSync(f('work'));
    const env={...process.env,CODEX_HOME:root,CLAUDE_CONFIG_DIR:root,HOME:root,LONG_TASK_HOME:root,LONG_TASK_TELEMETRY_DIR:tele};
    for(const k of ['CODEX_THREAD_ID','CODEX_SESSION_ID','CODEX_TURN_ID','CLAUDE_SESSION_ID'])delete env[k];
    const versionFile=write(f('work','input'),'version for isolated preparation'),sha256=hash(versionFile),commit='sha256:'+sha256;
    const binding={executorId:crypto.randomUUID(),supervisorId:crypto.randomUUID(),platform,workflowVersion:11,workflowRevision:4,createdAt:time(),
      allowedRoots:[root],dispatchAudit:{enabled:true},executorLog:f('main.jsonl')};
    // With repo set, the task repo holds two real commits, so a ruling can name the delivered one in another spelling.
    const commits=[];
    if(options.repo){
      const repo=f('repo'),who={GIT_AUTHOR_NAME:'fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'};
      const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',env:{...env,...who}}).trim();
      fs.mkdirSync(repo);git('init','-q');
      for(const name of ['one','two']){write(path.join(repo,name),name);git('add',name);git('commit','-q','-m',name);commits.push(git('rev-parse','HEAD'));}
      binding.projectRoot=repo;
    }
    Object.assign(env,codex?{CODEX_THREAD_ID:binding.executorId,CODEX_SESSION_ID:binding.executorId}:{CLAUDE_SESSION_ID:binding.executorId});
    const source=write(f('spec-source.txt'),'isolated fixture source');
    write(f('contract.json'),{criteria:[{id:'ART-1',requirement:'fixture ART-1',source,verify:'read original'}]});
    binding.contractSha256=hash(f('contract.json'));write(f('binding.json'),binding);
    write(f('base.json'),{capacity:{verified:2,evidence:[versionFile],resources:[{key:'test_environment:qa',slots:1}]},
      acceptance:{revision:commit,items:[{id:'ART-1',status:'PENDING',evidence:[source]}]}});
    const uses=[{key:'test_environment:qa',units:1}];
    const scope={inputs:[{path:versionFile,sha256}],outputs:[f('WP-68.out')],environment:'local',workspace:f('work'),editable:[],exclusiveResources:[],uses};
    write(f('segments.json'),{schemaVersion:1,updatedAt:time(),segments:require(path.join(scripts,'segments.cjs')).validate({segments:[
      {id:'ART',criteria:['ART-1'],actions:[{id:'op68',kind:'develop',criteria:['ART-1'],requires:[],authorization:'isolated',commit,scope}]}]},['ART-1'])});
    const spec={rules:'fixture',inputFormat:'text',forbidden:'writes',exceptions:'report',stops:[],protectSensitive:true};
    // What the mainline writes in the status at dispatch: purpose, environment, version file and the units it uses.
    const status={purpose:'work',environment:'local',versionFile,uses};
    const wpFile=f('wp','WP-68.md'),extra=[];
    const writeWp=state=>write(wpFile,['[工作包] id=WP-68；依賴：無','[狀態] '+JSON.stringify(state),'[區段] ART','[區段動作] op68','[驗收條目] ART-1',...extra,
      '[工作區]','path: '+f('work'),'worktree: temp','base: '+commit,'[可修改範圍] 無','[共用資源] 無','[驗證規格] '+JSON.stringify(spec),''].join('\n'));
    writeWp({list:'ready',...status});
    const node=(script,args,cwd=root)=>spawnSync(process.execPath,[path.join(scripts,script),...args],{env,cwd,encoding:'utf8',timeout:30000});
    const stateful=new Set(['from-wp','reserve','launch','mark','collect']);
    const raw=(cmd,...args)=>node('dispatch.cjs',[cmd,root,...(stateful.has(cmd)?[root]:[]),...args]);
    const cli=(cmd,...args)=>{const r=raw(cmd,...args);assert.equal(r.status,0,cmd+' '+r.stderr);return JSON.parse(r.stdout);};
    const reject=(pattern,cmd,...args)=>{const r=raw(cmd,...args);assert.equal(r.status,1,cmd+' should be refused: '+r.stdout);assert.match(r.stderr,pattern);};
    const statusOf=()=>JSON.parse(fs.readFileSync(wpFile,'utf8').match(/^\[狀態\] (.*)$/m)[1]);
    const snapshot=()=>read(f('dispatch.json'));
    const pkg=()=>Object.values(snapshot().packages).flat().find(i=>i.id==='WP-68');
    const listOf=()=>Object.entries(snapshot().packages).find(([,items])=>items.some(i=>i.id==='WP-68'))?.[0];
    cli('from-wp','--base',f('base.json'));
    // Reserve, launch and a native subagent log whose first tool call runs the proof command, then mark it in flight.
    function start(){
      const attemptId=cli('reserve','WP-68',JSON.stringify(status)).attemptId,launched=cli('launch','WP-68',attemptId);
      const id=crypto.randomUUID(),turn=crypto.randomUUID(),call='c-'+turn,d=new Date();
      const folder=codex?f('sessions',String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')):f(binding.executorId,'subagents');
      const log=path.join(folder,(codex?'rollout-':'agent-')+id+'.jsonl');fs.mkdirSync(folder,{recursive:true});
      const ev=(type,data)=>fs.appendFileSync(log,JSON.stringify({timestamp:time(),type,...(codex?{payload:data}:{uuid:turn,message:data})})+'\n');
      if(codex){ev('session_meta',{thread_source:'subagent',session_id:binding.executorId,id});ev('event_msg',{type:'task_started',turn_id:turn});
        ev('turn_context',{model:'isolated'});ev('event_msg',{type:'user_message',message:'工作包 WP-68 第一步執行讀回指令'});
        ev('response_item',{type:'function_call',name:'exec_command',call_id:call,arguments:launched.proofCommand});}
      else{ev('user',{content:'工作包 WP-68 第一步執行讀回指令'});ev('assistant',{model:'isolated',content:[{type:'tool_use',name:'Bash',id:call,input:{command:launched.proofCommand}}]});}
      const proof=node('action-proof.cjs',[root,attemptId],f('work'));assert.equal(proof.status,0,proof.stderr);
      if(codex)ev('response_item',{type:'function_call_output',call_id:call,output:proof.stdout});
      else ev('user',{content:[{type:'tool_result',tool_use_id:call,content:proof.stdout}]});
      cli('mark','WP-68',JSON.stringify({...status,list:'inFlight',handle:'agent:'+id,attemptId}));
      return {attemptId,handle:'agent:'+id};
    }
    // Fields earlier steps leave on the package (candidate.cjs's submitted version, a test run), written into the
    // work-package file and the snapshot alike.
    function seed(fields){
      const list=listOf(),value=snapshot(),items=value.packages[list],at=items.findIndex(i=>i.id==='WP-68');
      writeWp({...statusOf(),...fields});items[at]={...items[at],...fields};
      write(f('dispatch.json'),value);
      cli('from-wp');
    }
    // The [缺陷] line that makes WP-68 a fix package, written once it is in flight. A fix dispatched with it first needs
    // a same-version test batch (test-batch.cjs guard), which the receipt and ruling steps do not read.
    const defect=name=>{extra.push('[缺陷] '+name);writeWp(statusOf());};
    return {root,f,binding,status,cli,raw,reject,statusOf,snapshot,pkg,listOf,start,seed,defect,commits};
  }
  // A committed and delivered per-package ruling, in the form each platform's package-review.cjs delivered() reads.
  function deliver(run,binding,event,packageRulings){
    const decision={eventId:event.id,disposition:'reply',reply:'per-package ruling',packageRulings};
    const eventText=JSON.stringify(event);
    write(path.join(run,'review-event-'+event.id+'.json'),eventText);
    const bytes=JSON.stringify({contractSha256:binding.contractSha256,eventSha256:digest(eventText),decision}),snapshotSha256=digest(bytes);
    const snapshotName='decision-snapshot-'+event.id+'-'+snapshotSha256+'.json';
    write(path.join(run,snapshotName),bytes);
    write(path.join(run,'committed-decision-'+event.id+'.json'),{version:1,eventId:event.id,snapshotSha256,snapshotName});
    write(path.join(run,'receipt-answer-'+event.id+'.json'),{key:'answer-'+event.id,target:binding.executorId,confirmed:true,promptSha256:digest(decision.reply)});
    write(path.join(run,'daemon-state.json'),{phase:'watching',resolved:{[event.id]:{event,decision:{...decision,delivery:{marker:'LONG_TASK_DELIVERY:'+event.id}},decisionSha256:'recorded'}}});
  }
  // What a ruling leaves alone: collect's receipt records and what the dispatch assigned.
  const KEPT=['adoptedEvidence','testRun','testHistory','handle','attemptId','purpose','environment','versionFile','uses','batchId','failureProofs'];
  // The commit a fix package's agent delivered, as its receipt names it.
  const DELIVERED='6a5ed309d5566dc9b3c3a9cf419353ddc93be06b';
  // WP-68 dispatched, delivered and adopted, then submitted, with the supervisor's acceptance of ART-1 delivered and
  // the version registered by candidate.cjs, so only the collect applying the ruling is left. With fix set, WP-68 fixes
  // defect D-68 and its receipt registers the delivered commit.
  function ruled(t,fix,options={}){
    const x=fixture(t,options),{attemptId}=x.start();
    const proof=write(x.f('WP-68.out'),'delivered WP-68'),other=write(x.f('other.out'),'another delivery');
    const adopt={attemptId,status:{list:'returned',evidence:[proof],resultEvidence:[proof]},verdict:{kind:'adopt'},findings:[],acceptance:[]};
    if(fix){
      x.defect('D-68');
      x.reject(/結果檔要寫 "commit":"交件的提交"/,'collect','WP-68',write(x.f('result-adopt-bare.json'),adopt));
      adopt.commit=options.repo?x.commits[0]:DELIVERED;
    }
    x.cli('collect','WP-68',write(x.f('result-adopt.json'),adopt));
    const manifest=write(x.f('manifest.json'),{files:[{path:proof,sha256:hash(proof)}],
      review:{criteria:['ART-1'],packageCriteria:{'WP-68':['ART-1']},intent:{'ART-1':'pass'},evidence:{'ART-1':[proof]}}});
    const revision='sha256:'+hash(manifest),event={id:'ev-68',kind:'submission',revision,manifest};
    const submitted={submission:{revision,manifest,criteria:['ART-1']},submittedAt:'2026-12-17T01:00:00.000Z'};
    // The dispatch fields are written again here so this case reads the ruling path alone.
    x.seed({...x.status,integrated:true,...submitted,testRun:{planId:'plan-2',ran:1,results:[{id:'normal',outcome:'PASS'}]},
      testHistory:[{planId:'plan-1',ran:0,results:[]}],batchId:'batch-a',
      failureProofs:[{batchId:'batch-a',id:'q1',sha256:hash(proof),cause:'c',reproduce:'r',checkedBy:'main',impact:['q1']}]});
    const prior=pick(x.pkg(),KEPT);
    assert.ok(prior.adoptedEvidence?.length&&prior.handle&&prior.attemptId,'collect adopted the delivery from the dispatched agent');
    deliver(x.root,x.binding,event,[{id:'WP-68',accepted:['ART-1'],failed:[],remaining:[]}]);
    write(x.f('submitted-candidates',revision.slice(7)+'.json'),{manifest,criteria:['ART-1'],packageCriteria:{'WP-68':['ART-1']},submittedAt:submitted.submittedAt});
    const ruling={eventId:event.id,revision};
    return {...x,proof,other,prior,submitted,input:(status,top={})=>write(x.f('ruling-'+crypto.randomUUID()+'.json'),{status,ruling,...top})};
  }

  test(platform+' E2E-2: a ruling result file with status and ruling only keeps the package records and what it was assigned',t=>{
    // The documented ruling step (goal-orchestrator execution.md) puts ruling:{eventId,revision} into the collect file.
    // Its refusal used to ask for adoptedEvidence and testRun copied back: a step the executor cannot know of, and
    // records a later resubmission and the deployment checks read (adoptedEvidence, failureProofs) were otherwise lost.
    const x=ruled(t);
    x.cli('collect','WP-68',x.input({list:'completed',resultEvidence:[x.proof]}));
    assert.equal(x.listOf(),'completed');assert.equal(x.statusOf().list,'completed');
    for(const [where,item] of [['snapshot',x.pkg()],['[狀態]',x.statusOf()]]){
      assert.deepEqual(pick(item,KEPT),x.prior,where);
      // Applying the ruling is what clears the submitted version and its time.
      assert.equal(item.submission,undefined,where);assert.equal(item.submittedAt,undefined,where);
      assert.deepEqual(item.appliedRulings.map(r=>[r.eventId,r.accepted]),[['ev-68',['ART-1']]],where);
    }
  });

  test(platform+' E2E-2: a ruling still cannot rewrite a receipt record, and the copy the old refusal asked for still applies',t=>{
    // Carrying the records back must not turn the ruling into a way to swap the adopted delivery after the fact.
    const x=ruled(t),before=fs.readFileSync(x.f('dispatch.json'),'utf8');
    x.reject(/不能改寫原收件紀錄 adoptedEvidence/,'collect','WP-68',
      x.input({list:'completed',resultEvidence:[x.proof],adoptedEvidence:[{path:x.other,sha256:hash(x.other)}]}));
    assert.equal(fs.readFileSync(x.f('dispatch.json'),'utf8'),before,'a refused collect leaves the snapshot as it was');
    assert.deepEqual(x.statusOf().submission,x.submitted.submission);
    // An executor that learned the old workaround (the records and the submitted version copied back) still gets through.
    x.cli('collect','WP-68',x.input({list:'completed',resultEvidence:[x.proof],...pick(x.pkg(),['adoptedEvidence','testRun','testHistory']),...x.submitted}));
    assert.deepEqual(pick(x.pkg(),KEPT),x.prior);
    assert.equal(x.pkg().submission,undefined);assert.equal(x.pkg().submittedAt,undefined);
  });

  test(platform+' A5-D1: applying a ruling keeps the commit the fix package\'s receipt registered, with no commit in the ruling file',t=>{
    // execution.md and dispatch.cjs describe the ruling result file as status and ruling. The receipt that adopted the
    // fix already refused a result without the delivered commit and registered it. deploy-check looks for that commit
    // inside the deployed commit (segment-tests.cjs fixPackages), so it has to survive the ruling without being retyped.
    const x=ruled(t,true);
    assert.equal(x.pkg().commit,DELIVERED,'the receipt registered the delivered commit');
    x.cli('collect','WP-68',x.input({list:'completed',resultEvidence:[x.proof]}));
    assert.equal(x.listOf(),'completed');
    for(const [where,item] of [['snapshot',x.pkg()],['[狀態]',x.statusOf()]]){
      assert.equal(item.commit,DELIVERED,where);
      assert.deepEqual(pick(item,KEPT),x.prior,where);
      assert.deepEqual(item.appliedRulings.map(r=>[r.eventId,r.accepted]),[['ev-68',['ART-1']]],where);
    }
    assert.deepEqual(require(path.join(scripts,'segment-tests.cjs')).fixPackages(x.root).map(item=>[item.id,item.defects,item.commit]),
      [['WP-68',['D-68'],DELIVERED]],'deploy-check still finds the fix and the commit its receipt adopted');
  });

  test(platform+' A5-D1: a ruling cannot replace the registered commit of a fix package, and naming the same one still works',t=>{
    // The ruling applies the supervisor's acceptance of the submitted version. A different commit written there would
    // send deploy-check looking for a commit no receipt adopted, so it is refused wherever the result file puts it.
    const x=ruled(t,true),before=fs.readFileSync(x.f('dispatch.json'),'utf8'),swapped='0123456789abcdef0123456789abcdef01234567';
    x.reject(/沿用收件採用時登記的提交 6a5ed309/,'collect','WP-68',x.input({list:'completed',resultEvidence:[x.proof]},{commit:swapped}));
    x.reject(/沿用收件採用時登記的提交 6a5ed309/,'collect','WP-68',x.input({list:'completed',resultEvidence:[x.proof],commit:swapped}));
    assert.equal(fs.readFileSync(x.f('dispatch.json'),'utf8'),before,'a refused collect leaves the snapshot as it was');
    assert.equal(x.statusOf().commit,DELIVERED);
    // An executor that learned the earlier rule (A5's supervisor had the commit added) still gets through.
    x.cli('collect','WP-68',x.input({list:'completed',resultEvidence:[x.proof]},{commit:DELIVERED}));
    assert.equal(x.pkg().commit,DELIVERED);assert.equal(x.statusOf().commit,DELIVERED);assert.equal(x.listOf(),'completed');
  });

  test(platform+' R6-CD-2: a ruling may name the fix package\'s commit in any spelling the task repo resolves to it, and another commit is still refused',t=>{
    // Test and review packages took a shorter spelling of the dispatched commit, while a ruling on an adopted fix package
    // compared the commits as text and refused the same commit written as an abbreviation. One comparison now serves
    // both. The package then keeps the full commit, the one deploy-check looks for inside the deployed commit.
    const x=ruled(t,true,{repo:true}),[delivered,another]=x.commits;
    assert.equal(x.pkg().commit,delivered,'the receipt registered the full delivered commit');
    const before=fs.readFileSync(x.f('dispatch.json'),'utf8');
    const refused=new RegExp('沿用收件採用時登記的提交 '+delivered+'，結果檔寫的 '+another+' 是另一個提交.*結果檔不寫 commit，或照抄 '+delivered);
    x.reject(refused,'collect','WP-68',x.input({list:'completed',resultEvidence:[x.proof]},{commit:another}));
    x.reject(refused,'collect','WP-68',x.input({list:'completed',resultEvidence:[x.proof],commit:another}));
    assert.equal(fs.readFileSync(x.f('dispatch.json'),'utf8'),before,'a refused collect leaves the snapshot as it was');
    const short=delivered.slice(0,12);
    x.cli('collect','WP-68',x.input({list:'completed',resultEvidence:[x.proof],commit:short},{commit:short}));
    assert.equal(x.listOf(),'completed');
    for(const [where,item] of [['snapshot',x.pkg()],['[狀態]',x.statusOf()]])assert.equal(item.commit,delivered,where);
    assert.deepEqual(require(path.join(scripts,'segment-tests.cjs')).fixPackages(x.root).map(item=>[item.id,item.commit]),[['WP-68',delivered]]);
  });

  test(platform+' A5-D1: a fix package without an adopted receipt still names its commit when the ruling is applied',t=>{
    // Only a receipt adopting the agent's delivery (it writes adoptedEvidence) checked the delivered commit. Without that
    // record the commit on the package may still be the one written at dispatch, so the ruling file names it as before.
    const x=ruled(t,true);
    x.seed({adoptedEvidence:undefined});
    assert.equal(x.pkg().adoptedEvidence,undefined);
    const before=fs.readFileSync(x.f('dispatch.json'),'utf8');
    x.reject(/修正包（\[缺陷\] D-68）採用時，結果檔要寫 "commit":"交件的提交"/,'collect','WP-68',x.input({list:'completed',resultEvidence:[x.proof]}));
    assert.equal(fs.readFileSync(x.f('dispatch.json'),'utf8'),before);
    x.cli('collect','WP-68',x.input({list:'completed',resultEvidence:[x.proof]},{commit:DELIVERED}));
    assert.equal(x.pkg().commit,DELIVERED);assert.equal(x.listOf(),'completed');
  });

  test(platform+' 19-2: a package collected into blocked keeps the environment, version file and units its action was checked against',t=>{
    // The reviewer's must-check one: WP-68 waits for an outside interface. Its own reason has to reach the plan, the
    // supervisor and measurement. With the dispatch fields dropped, every plan reported an action mismatch instead.
    const x=fixture(t),{attemptId,handle}=x.start();
    const out=write(x.f('WP-68-partial.out'),'partial delivery');
    x.cli('collect','WP-68',write(x.f('result-blocked.json'),{attemptId,status:{list:'blocked',kind:'external',waitFor:'等外部介面定版',evidence:[out],resultEvidence:[out]},
      verdict:{kind:'external',reason:'等外部介面定版'},findings:[],acceptance:[]}));
    assert.equal(x.listOf(),'blocked');assert.equal(x.statusOf().list,'blocked');
    for(const [where,item] of [['snapshot',x.pkg()],['[狀態]',x.statusOf()]])
      assert.deepEqual(pick(item,['handle','attemptId','purpose','environment','versionFile','uses']),{handle,attemptId,...x.status},where);
    const blocked=x.cli('reconcile').blocked.find(b=>b.id==='WP-68');
    assert.ok(blocked,'the blocked package is listed with its wait');
    assert.equal(blocked.waitKind,'external');
    assert.doesNotMatch(JSON.stringify(blocked),/不一致/,'its own wait, not an action mismatch');
  });

  test(platform+' L4: an older run keeps v1.33.0 accepting the read-only adopted field; a V4 run still refuses it',t=>{
    // effectiveItems adds adopted when reading, and a mainline that copies the read result back into the snapshot met
    // a refusal v1.33.0 never gave. On V4 the field stays refused: only the supervisor's ruling writes an adoption.
    const audit=require(path.join(scripts,'acceptance-audit.cjs'));
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'collect-carry-l4-')));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const contract={criteria:[{id:'a',requirement:'r',verify:'v'}]};
    const progress=adopted=>({revision:'r1',items:[{id:'a',status:'PENDING',evidence:['note'],adopted}]});
    const run=(name,binding)=>{const folder=path.join(root,name);write(path.join(folder,'binding.json'),binding);return folder;};
    const legacy=run('legacy',{platform,workflowVersion:11}),v4=run('v4',{platform,workflowVersion:11,workflowRevision:4});
    for(const value of [null,{eventId:'ev',status:'PASS'}]){
      assert.doesNotThrow(()=>audit.validate(progress(value),contract,legacy));
      assert.throws(()=>audit.validate(progress(value),contract,v4),/採認結果由監督裁決產生/);
    }
  });
}

