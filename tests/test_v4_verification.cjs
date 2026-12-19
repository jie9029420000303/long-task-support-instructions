'use strict';
// Launch the two installed entry layouts with the same isolated inputs. Test data and
// supervisor identity live only in each test process and its temporary run directory.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process'),crypto=require('node:crypto');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const env={...process.env};
for(const k of ['CODEX_THREAD_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID'])delete env[k];
const read=f=>JSON.parse(fs.readFileSync(f));
for(const [platform,dir] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',dir,'skills/long-task-supervisor/scripts');
  const load=file=>require(path.join(scripts,file+'.cjs'));
  const verify=load('verify-run'),submission=load('submission-review'),work=load('work-package'),formal=load('formal-case');
  const runTest=(name,fn)=>test(platform+' / '+name,t=>{
    const run=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'verify4-'))),at=name=>path.join(run,name);
    t.after(()=>fs.rmSync(run,{recursive:true,force:true}));
    function save(name,data){fs.writeFileSync(at(name),JSON.stringify(data));return at(name);}
    const contract={criteria:['A','B'].map(id=>({id,requirement:id,verify:'read',verificationPlan:{checkAt:'criterion'}}))};
    const binding={platform,workflowRevision:4,workflowVersion:11,allowedRoots:[run],supervisorId:'s',executorId:'e',projectRoot:run,
      contractSha256:sha(fs.readFileSync(save('contract.json',contract)))};
    save('binding.json',binding);
    const pack={id:'original',attemptId:'first',handle:'agent:unit-test',commit:'abc',deliveryRole:'test',acceptanceIds:['A','B'],
      instructions:{stops:[{kind:'human_checkpoint',when:'permission missing'}]}};
    const snap={packages:{inFlight:[pack],returned:[],completed:[],ready:[],blocked:[]}};
    const sealSnapshot=()=>save('dispatch.json',snap);
    sealSnapshot();
    const cases=['normal','boundary','error','mutation'].map((kind,i)=>({id:kind,kind,input:i,target:'export',forbidden:'publish',
      acceptanceIds:[i<2?'A':'B'],dependsOn:[],steps:[{operation:'size',expected:'2',next:'end',compare:i?'exact':'number'}]}));
    const plan={commit:pack.commit,author:pack.handle,blind:true,cases};
    function cli(entry,...args){
      const actor=entry==='test-batch'&&args[0]==='freeze'?binding.supervisorId:binding.executorId;
      const context=platform==='codex'?{CODEX_THREAD_ID:actor,CODEX_SESSION_ID:actor}:{CLAUDE_SESSION_ID:actor};
      const p=spawnSync(process.execPath,[path.join(scripts,entry+'.cjs'),...args],{encoding:'utf8',env:{...env,...context},timeout:30000});
      if(p.status!==0)throw Error(p.stderr||String(p.error));
      return JSON.parse(p.stdout);
    }
    const freeze=x=>cli('verify-run',run,pack.id,save('questions.json',x||plan));
    const batch=(op,x)=>cli('test-batch',op,run,save('request.json',x));
    // Each result also names a file the run itself wrote (sources): the result JSON alone is the tester's own words.
    const build=(s,questions=cases)=>({planId:s.id,before:pack.commit,after:pack.commit,startedAt:s.at,ran:questions.length,
      results:questions.map(c=>({id:c.id,inputSource:'real',target:c.target,calls:1,evidence:at(c.id+s.id+'.json'),effects:[],
        sources:[save(c.id+s.id+'.log','export size '+(c.kind==='normal'?'2.00':'2'))],
        steps:[{operation:'size',observed:c.kind==='normal'?'2.00':'2',next:'end'}]}))});
    const raw=(r,v)=>{const {evidence,...rest}=v;save(path.basename(evidence),{...rest,planId:r.planId,commit:r.before});};
    function execute(r,previous){
      const batchId=r.planId,commit=r.before,environment='lab';
      // A question carried from the previous batch still gets a location of its own: an original belongs to one batch.
      const frozen=cases.map(c=>({id:c.id,feature:c.target,expected:c.steps[0].expected,criteria:c.acceptanceIds,dependsOn:c.dependsOn,
        evidence:r.results.find(v=>v.id===c.id)?.evidence||at(c.id+r.planId+'.json')}));
      batch('freeze',{batchId,segment:'main',target:'app',environment,commit,cases:frozen,...(previous?{previousBatchId:previous.planId,
        receipt:save('impact.json',{reason:'repair',batchId,commit,previousBatchId:previous.planId,impact:r.results.map(v=>v.id)}),reason:'repair',impact:r.results.map(v=>v.id)}:{})});
      r.startedAt=new Date().toISOString();
      for(const v of r.results){
        raw(r,v);
        batch('result',{batchId,commit,environment,id:v.id,evidence:v.evidence,outcome:v.defect?'FAIL':'PASS',
          ...(v.defect?{defect:v.defect,failureReview:{checkedBy:'reviewer',cause:'wrong export',reproduce:'run export',impact:[v.id]}}:{})});
      }
    }
    fn({at,save,run,binding,contract,pack,plan,cases,snap,sealSnapshot,cli,freeze,batch,build,raw,execute});
  });
  runTest('#026/034/037 diagnose times, field types, wrapper conflicts and preserve the first result',({run,pack,freeze,build,execute})=>{
    const s=freeze(),r=build(s),receive=x=>verify.receive(run,pack,x);
    assert.throws(()=>receive({...r,startedAt:'2026-01-01T10:00'}),/時區/);
    assert.throws(()=>receive({...r,startedAt:'2021-01-01T00:00:00Z'}),/早於/);
    assert.throws(()=>receive({...r,startedAt:'2099-01-01T00:00:00Z'}),/晚於/);
    assert.throws(()=>receive({...r,results:r.results.map(v=>({...v,evidence:[]}))}),/normal evidence.*string.*array/);
    assert.throws(()=>receive({measured:r,before:'other'}),/內外不一致/);
    assert.throws(()=>receive({measured:r,results:[]}),/內外不一致/);
    execute(r);const accepted=receive({measured:r,ran:4});
    assert.deepEqual(receive(accepted),accepted);
    assert.throws(()=>receive({...r,startedAt:s.at}),/不得改寫/);
  });
  runTest('#019/024/031 drafts and zero runs never earn credit, authorization resumes the same tests',({run,save,binding,pack,plan,cases,cli,freeze,build,execute})=>{
    assert.equal(cli('verify-run','draft',save('draft.json',{cases})).id,undefined);
    assert.throws(()=>freeze({...plan,commit:'wrong'}),/commit/);
    assert.throws(()=>freeze({...plan,author:'agent:other'}),/測試代理/);
    const s=freeze(),r={planId:s.id,before:pack.commit,after:pack.commit,ran:0,
      results:cases.map(c=>({id:c.id,blocked:'human_checkpoint',reason:'await authority',breakpoint:'before export'}))};
    const receipt={updates:[],state:{list:'blocked',kind:'human_checkpoint'},input:{testRun:r,findings:[],verdict:{kind:'waiting',reason:'permission'}}};
    work.receive(run,binding,pack,receipt);
    pack.testRun=receipt.state.testRun;
    assert.equal(verify.eligible(run,pack),false);
    const resume={...plan,resumeOf:s.id,impact:'permission acquired'};
    assert.throws(()=>verify.freeze(run,{...pack,id:'new'},resume),/換包/);
    assert.throws(()=>verify.freeze(run,pack,{...resume,cases:cases.slice(0,3)}),/斷點/);
    const next=verify.freeze(run,pack,resume),real=build(next);
    execute(real);pack.testRun=verify.receive(run,pack,real);
    assert.equal(verify.eligible(run,pack),true);
    assert.throws(()=>verify.receive(run,pack,r),/遲到/);
  });
  runTest('#036 observed bytes and defects outrank copied expectations, at intake and at review',({run,binding,contract,pack,snap,sealSnapshot,plan,cases,freeze,build,raw,execute})=>{
    const r=build(freeze()),v=r.results[0],receive=()=>verify.receive(run,pack,r);
    assert.throws(receive,/原件/);
    v.steps[0].actual='2';v.steps[0].observed='no file';raw(r,v);
    assert.throws(receive,/actual/);
    delete v.steps[0].actual;raw(r,v);
    assert.throws(receive,/產品缺陷/);
    v.steps[0].observed='2';v.defect='N5';
    execute(r);pack.testRun=receive();
    assert.equal(pack.testRun.defects[0].defect,'N5');
    assert.equal(verify.eligible(run,pack,{criterionId:'A'}),false);
    snap.packages.inFlight=[];snap.packages.completed=[pack];sealSnapshot();
    const file=r.results[3].evidence;
    const files=[{path:file,sha256:sha(fs.readFileSync(file))}],review=submission.build(run,binding,snap.packages,[pack.id],files,{packageCriteria:{original:['B']}});
    const submit=()=>submission.checkManifest(run,binding,{source:{commit:pack.commit},files,review},review);
    submit();assert.equal(review.testIndex[0].cases.length,2);
    fs.appendFileSync(r.results[2].evidence,' ');
    assert.equal(verify.eligible(run,pack,{criterionId:'B'}),false);
    assert.throws(submit,/原件/);
  });
  // r3 F4 (V9 ENV-31 N5): the result JSON is the tester's own text. When the sealed questions named no attachment, a
  // tester could copy the expectation into observed and delete the export, and intake and review both passed it.
  runTest('#036 a result naming no original the run produced is received as pending and never counts as a pass',({run,binding,pack,snap,sealSnapshot,freeze,build,execute})=>{
    const r=build(freeze()),[normal,boundary]=r.results;
    normal.steps[0].observed='2';delete normal.sources;
    execute(r);
    // An original the result names but that is gone still refuses the whole intake.
    const exported=boundary.sources[0],body=fs.readFileSync(exported);fs.unlinkSync(exported);
    assert.throws(()=>verify.receive(run,pack,r),/boundary：evidence 缺少授權範圍內的原件/);
    fs.writeFileSync(exported,body);
    pack.testRun=verify.receive(run,pack,r);
    assert.deepEqual(pack.testRun.pending.map(({id,kind})=>({id,kind})),[{id:'normal',kind:'source'}]);
    assert.equal(verify.eligible(run,pack,{criterionId:'A'}),false);
    assert.equal(verify.eligible(run,pack,{criterionId:'B'}),true);
    snap.packages.inFlight=[];snap.packages.completed=[pack];sealSnapshot();
    const file=r.results[3].evidence,files=[{path:file,sha256:sha(fs.readFileSync(file))}];
    const submit=criteria=>{
      const review=submission.build(run,binding,snap.packages,[pack.id],files,{packageCriteria:{original:criteria}});
      submission.checkManifest(run,binding,{source:{commit:pack.commit},files,review},review);
      return review;
    };
    assert.throws(()=>submit(['A']),/A：缺當版測試/);
    assert.equal(submit(['B']).testIndex[0].cases.every(c=>c.eligible),true);
  });
  // When the sealed questions name the files a run must produce, only those files count. The floor added for F4 must
  // not loosen this: another file, a deleted file or changed bytes after intake still fail.
  runTest('#036 sealed attachments still bind the run: another, a deleted or a changed original never passes',({run,pack,plan,cases,freeze,build,execute})=>{
    const exported=id=>path.join(run,id+'.export');
    const r=build(freeze({...plan,cases:cases.map(c=>({...c,sources:[exported(c.id)]}))}));
    for(const v of r.results){v.sources=[exported(v.id)];fs.writeFileSync(v.sources[0],'export '+v.id);}
    execute(r);
    r.results[0].sources=[exported('boundary')];
    assert.throws(()=>verify.receive(run,pack,r),/normal：實測來源未對到封題原件/);
    r.results[0].sources=[exported('normal')];
    pack.testRun=verify.receive(run,pack,r);
    assert.equal(verify.eligible(run,pack),true);
    fs.writeFileSync(exported('error'),'export rorre');
    assert.throws(()=>verify.review(run,pack,{criterionId:'B'}),/error：原件有變動/);
    fs.unlinkSync(exported('normal'));
    assert.equal(verify.eligible(run,pack,{criterionId:'A'}),false);
  });
  // r3 N6: projects mostly sit in a cloud-synced folder, where sync or a copy rewrites file times. Size and hash decide
  // whether an original changed. A moved time is a note for the reviewer and never fails a case on its own.
  runTest('#036 an original whose time moved but whose bytes did not still counts, with a note',({run,binding,pack,snap,sealSnapshot,freeze,build,execute})=>{
    const r=build(freeze());execute(r);pack.testRun=verify.receive(run,pack,r);
    const {evidence,sources:[log]}=r.results[2],later=ms=>new Date(Date.now()+ms);
    for(const file of [evidence,log])fs.utimesSync(file,later(60000),later(60000));
    const review=verify.review(run,pack,{criterionId:'B'});
    assert.equal(review.eligible,true);
    assert.deepEqual(review.notes.map(n=>[n.id,n.files.map(f=>f.path)]),[['error',[evidence,log]]]);
    snap.packages.inFlight=[];snap.packages.completed=[pack];sealSnapshot();
    const files=[{path:evidence,sha256:sha(fs.readFileSync(evidence))}];
    const submitted=submission.build(run,binding,snap.packages,[pack.id],files,{packageCriteria:{original:['B']}});
    const submit=()=>submission.checkManifest(run,binding,{source:{commit:pack.commit},files,review:submitted},submitted);
    submit();
    fs.utimesSync(log,later(120000),later(120000));
    submit();
    fs.writeFileSync(log,fs.readFileSync(log,'utf8').replace('2','3'));
    assert.equal(verify.eligible(run,pack,{criterionId:'B'}),false);
    assert.throws(submit,/原件/);
  });
  runTest('#036 an older run keeps its intake: no original is required per result',({run,binding,save,pack,freeze,build})=>{
    save('binding.json',{...binding,workflowRevision:undefined});
    const r=build(freeze());
    for(const v of r.results){delete v.sources;v.steps[0].actual='2';}
    pack.testRun=verify.receive(run,pack,r);
    assert.deepEqual(pack.testRun.pending,[]);
    assert.equal(verify.eligible(run,pack),true);
  });
  runTest('#020/040 subset retry follows the sealed parent, rejects changed questions and shared failures',({run,pack,plan,cases,freeze,build,execute})=>{
    const first=freeze(),r=build(first);r.results[2].defect='defect';
    execute(r);pack.testRun=verify.receive(run,pack,r);
    assert.equal(verify.eligible(run,pack),false);
    assert.equal(verify.eligible(run,pack,{criterionId:'A'}),true);
    assert.equal(verify.eligible(run,pack,{criterionId:'B'}),false);
    const repair={acceptanceIds:['B'],defects:['defect']};
    verify.beforeRepair(run,repair);
    assert.throws(()=>verify.beforeRepair(run,{...repair,acceptanceIds:['A']}),/條文/);
    const retry={...plan,resumeOf:first.id,impact:'recheck error only',cases:[cases[2]]};
    assert.throws(()=>verify.freeze(run,pack,{...retry,cases:[{...cases[2],target:'other'}]}),/共用前置/);
    const second=verify.freeze(run,pack,retry),r2=build(second,retry.cases);
    execute(r2,r);pack.testRun=verify.receive(run,pack,r2);
    const review=verify.review(run,pack);
    assert.equal(review.eligible,true);assert.equal(review.cases.length,4);assert.equal(review.history.length,5);
    assert.equal(review.history.filter(row=>row.problem).length,1);
  });
  runTest('#019 delayed formal receipt stays with its original attempt',({run,at,save,pack,snap,sealSnapshot,cli})=>{
    Object.assign(pack,{testKind:'formal',caseIds:['normal']});
    snap.acceptance={revision:'abc',items:['A','B'].map(id=>({id,status:'PENDING',evidence:['isolated']}))};
    load('acceptance-audit').record(run,snap.acceptance,at('dispatch.json'));
    sealSnapshot();
    const request={id:'attempt',caseId:'normal',workPackage:pack.id,criterionId:'A',revision:'abc',purpose:'formal'};
    cli('formal-case','reserve',run,save('request.json',request),at('permit.json'));
    const permit=read(at('permit.json')),now=new Date().toISOString();
    save('receipt.json',{...permit,result:{case:permit.receiptCase,status:'PASS',start:now,stop:now}});
    pack.attemptId='different';sealSnapshot();
    assert.throws(()=>cli('formal-case','finish',run,at('permit.json'),at('receipt.json')),/遲到/);
    assert(!read(at('formal-cases.json')).permits[0].finished);
  });
  runTest('#038 partial evidence requires proof, a named gap and the responsible lane',({run,binding,contract,pack,snap,save})=>{
    const file=save('partial.json',{kind:'source'}),files=[{path:file,sha256:sha(fs.readFileSync(file))}];
    const input={packageCriteria:{[pack.id]:['A']},evidenceOnly:true,intent:{A:'remaining'},evidence:{A:[file]}};
    const submit=()=>{
      const review=submission.build(run,binding,snap.packages,[pack.id],files,input);
      submission.checkManifest(run,binding,{files,review},review);
    };
    assert.throws(submit,/partial/);
    input.partial={A:{verified:['normal'],gap:'boundary',owner:'test lane'}};
    submit();
    input.intent.A='pass';assert.throws(submit,/remaining/);
  });
  runTest('#019 same owner cannot switch roles or move to the next package',({run,pack,snap})=>{
    formal.dispatchCheck(run,snap,null);
    const check=p=>formal.dispatchCheck(run,{packages:{inFlight:[p]}},snap);
    check(pack);
    assert.throws(()=>check({...pack,deliveryRole:'work'}),/原角色/);
    assert.throws(()=>check({...pack,commit:'different'}),/原版/);
    assert.throws(()=>check({...pack,caseIds:['new']}),/原題/);
    assert.throws(()=>check({...pack,id:'next'}),/new subagent/);
  });
  runTest('#019 the same blind tester may rerun some of its questions, and new questions need another tester',({run,pack,snap})=>{
    Object.assign(pack,{caseIds:['normal','boundary']});
    formal.dispatchCheck(run,snap,null);
    const next=(previous,caseIds)=>{const value={packages:{inFlight:[{...pack,caseIds}],returned:[],completed:[],ready:[],blocked:[]}};
      formal.dispatchCheck(run,value,previous);return value;};
    const rerun=next(snap,['boundary']);
    next(rerun,['normal','boundary']);
    assert.throws(()=>next(rerun,['boundary','new']),/原題/);
    assert.throws(()=>next(snap,['other']),/原題/);
  });
  // In a V4 run one worker may be written with or without agent:, or as a workflow label. The ownership and role checks
  // used to know only agent:, a UUID or /root/ and skipped every other spelling, so the author of a change could return as
  // its own blind tester, or someone else could finish the author's fix, only because the handle was written another way.
  const step=(run,previous,...inFlight)=>{
    const value={packages:{inFlight,returned:[],completed:[],ready:[],blocked:[]}};
    formal.dispatchCheck(run,value,previous);
    return value;
  };
  runTest('#F5 every spelling of one worker meets the same role and author checks',({run,pack})=>{
    const impl={id:'impl',attemptId:'w1',commit:'abc',acceptanceIds:['A']};
    for(const [author,tester] of [['agent:impl-7f3a','impl-7f3a'],['impl-7f3a','agent:impl-7f3a'],['workflow:run1:FIX','workflow:run1:FIX'],
      ['agent:/root/impl','/root/impl']]){
      const first=step(run,null,{...impl,handle:author});
      assert.throws(()=>step(run,first,{...pack,id:'blind',handle:tester}),/原角色/,author+' / '+tester);
    }
    const fix=step(run,null,{...impl,handle:'author-1'});
    assert.throws(()=>step(run,fix,{...impl,handle:'author-2',defects:['D1']}),/原作者/);
    step(run,fix,{...impl,handle:'author-1',defects:['D1']});
    // The mainline, a resource process and an unlaunched reservation are no subagent and stay outside the check.
    step(run,fix,{...impl,id:'own',handle:'main'},{...impl,id:'tool',handle:'resource:runner'},{...impl,id:'held',attemptId:'r9',handle:'reservation:r9'});
    // A handle that names no worker is refused with the forms to use, never waved through.
    for(const handle of ['agent:','  ',undefined])assert.throws(()=>step(run,fix,{...impl,id:'new',handle}),/認不出/,JSON.stringify(handle));
  });
  // A task opened under v1.33.0 may name its agents by type or task name, and v1.33.0 let two packages share such text.
  // Holding every spelling to one worker per package is a V4 rule and no safety fix (r4 L1), so after the upgrade an
  // older run must still accept what it accepted before, while agent:<id>, a thread UUID and an App path stay one worker
  // per package as they always were. The same handles in a V4 run all name one worker.
  runTest('#L1 an older run reads handles as v1.33.0 did, while a V4 run holds every spelling to one package',({run,binding,save})=>{
    for(const [label,handle,shared] of [['free text','worker-A',true],['agent type','Explore',true],['task name','technical_poc',true],
      ['workflow label','workflow:wr1:P1',true],['agent:<id>','agent:retry-7',false],['thread UUID','0f8fad5b-d9cb-469f-a165-70867728950e',false],
      ['App path','/root/poc',false]]){
      const two=(first,extra={})=>step(run,first,{id:'P1',handle,...extra},{id:'P2',handle,...extra});
      save('binding.json',{...binding,workflowRevision:undefined});
      const older=step(run,null,{id:'P1',handle});
      if(shared)two(older);else assert.throws(()=>two(older),/new subagent/,'older run, '+label);
      save('binding.json',binding);
      const v4={attemptId:'w1',commit:'abc',acceptanceIds:['A']};
      assert.throws(()=>two(step(run,null,{id:'P1',handle,...v4}),v4),/new subagent/,'V4 run, '+label);
    }
    // v1.33.0 skipped an agent: prefix with no ID, so an older run still lets two packages carry it. A V4 run refuses
    // that handle because it names no worker (#F5).
    save('binding.json',{...binding,workflowRevision:undefined});
    step(run,step(run,null,{id:'P1',handle:'agent:'}),{id:'P1',handle:'agent:'},{id:'P2',handle:'agent:'});
    save('binding.json',binding);
  });
}
