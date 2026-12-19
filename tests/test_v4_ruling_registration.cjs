'use strict';
// F7 (third-round review, group 18). A V4 per-package ruling answers the registration that candidate.cjs --review writes
// in the same command as the submission (acceptance-audit.cjs checkSubmission requires --review on V4), and only submit
// writes the submitted version on a package. Before this, an executor could write an unregistered revision into received
// packages with dispatch.cjs write; the supervisor's per-package adoption of it then skipped the original, amendment and
// real-test checks, all of which read the registration, and collect applied it. Older runs never required --review, so
// an unregistered submission stays their normal v1.33.0 path.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const repo=path.resolve(__dirname,'..');
const version=execFileSync('git',['-C',repo,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
const sha=file=>digest(fs.readFileSync(file));
const save=(file,value)=>{fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));return file;};
const rejected=(f,re)=>assert.throws(f,e=>{assert.match(String(e.stderr),re);return true;});
const UNREGISTERED=/這一版沒有工作包登記，無法逐包裁決或套用：請執行端用 candidate\.cjs 重送/;
const WRITER=/送件版本只能由 candidate\.cjs 送審寫入/;
// A committed and delivered per-package ruling, in the form each platform's package-review.cjs delivered() reads, so
// only the registration decides whether it may be applied.
function deliver(run,binding,event,packageRulings){
  const decision={eventId:event.id,disposition:'reply',reply:'per-package ruling',packageRulings};
  const eventText=JSON.stringify(event);
  save(path.join(run,'review-event-'+event.id+'.json'),eventText);
  const bytes=JSON.stringify({contractSha256:binding.contractSha256,eventSha256:digest(eventText),decision}),snapshotSha256=digest(bytes);
  const snapshotName='decision-snapshot-'+event.id+'-'+snapshotSha256+'.json';
  save(path.join(run,snapshotName),bytes);
  save(path.join(run,'committed-decision-'+event.id+'.json'),{version:1,eventId:event.id,snapshotSha256,snapshotName});
  save(path.join(run,'receipt-answer-'+event.id+'.json'),{key:'answer-'+event.id,target:binding.executorId,confirmed:true,promptSha256:digest(decision.reply)});
  save(path.join(run,'daemon-state.json'),{phase:'watching',resolved:{[event.id]:{event,decision:{...decision,delivery:{marker:'LONG_TASK_DELIVERY:'+event.id}},decisionSha256:'recorded'}}});
}
// What candidate.cjs --review leaves for a revision: the archived registration of its manifest.
function register(run,revision,manifest,packageCriteria){
  fs.mkdirSync(path.join(run,'submitted-candidates'),{recursive:true});
  save(path.join(run,'submitted-candidates',revision.slice(7)+'.json'),
    {manifest,criteria:[...new Set(Object.values(packageCriteria).flat())],packageCriteria,submittedAt:new Date().toISOString()});
}
for(const [platform,location] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.join(repo,location,'skills/long-task-supervisor/scripts');
  const load=name=>require(path.join(scripts,name+'.cjs'));
  // A run whose packages carry submission WP1@revision, the way dispatch.json looked after F7's write, with the ruling
  // on it committed and delivered.
  function rulingFixture(t){
    const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ruling-registration-'))),run=path.join(temp,'run');
    t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
    fs.mkdirSync(run);
    const source=save(path.join(temp,'source.md'),'requirements');
    const criteria=['A','B'].map(id=>({id,requirement:'requirement '+id,source:'source.md',verify:'check '+id}));
    const contract=save(path.join(run,'contract.json'),{goal:'g',authorization:'isolated fixture',criteria,sources:[{path:source,sha256:sha(source)}]});
    const binding={platform,executorId:'exec',supervisorId:'sup',workflowVersion:11,workflowRevision:4,allowedRoots:[temp],contractSha256:sha(contract),
      executorLog:save(path.join(temp,'exec.jsonl'),''),dispatchAudit:{enabled:true}};
    save(path.join(run,'binding.json'),binding);
    const proof=save(path.join(temp,'proof.json'),{observed:1});
    const manifest=save(path.join(temp,'manifest.json'),{files:[{path:proof,sha256:sha(proof)}],
      review:{criteria:['A','B'],packageCriteria:{WP1:['A','B']},intent:{A:'pass',B:'pass'},evidence:{A:[proof],B:[proof]}}});
    const revision='sha256:'+sha(manifest),event={id:'ev-f7',kind:'submission',revision,manifest};
    const item={id:'WP1',acceptanceIds:['A','B'],submission:{revision,manifest,criteria:['A','B']}};
    save(path.join(run,'dispatch.json'),{packages:{ready:[],inFlight:[],returned:[item],blocked:[],completed:[],recurringRework:[]},
      acceptance:{items:criteria.map(c=>({id:c.id,status:'PENDING'}))}});
    deliver(run,binding,event,[{id:'WP1',accepted:['A','B'],failed:[],remaining:[]}]);
    const legacy={...binding};delete legacy.workflowRevision;
    return {run,binding,legacy,event,item,revision,manifest,register:()=>register(run,revision,manifest,{WP1:['A','B']}),proof,temp};
  }
  // A V4 run driven through dispatch.cjs as its executor, with one work package A on this repository.
  function cliFixture(t){
    const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'submission-writer-'))),run=path.join(temp,'run');fs.mkdirSync(run);
    t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
    const file=name=>path.join(run,name),state=file('state'),put=(name,value)=>save(file(name),value);
    fs.mkdirSync(file('state/wp'),{recursive:true});
    put('contract.json',{criteria:[{id:'a',requirement:'check',verify:'run',verificationPlan:{checkAt:'criterion',evidenceOnly:true}}]});
    const binding={platform,executorLog:put('executor.jsonl',''),workflowVersion:11,workflowRevision:4,executorId:'e',supervisorId:'s',projectRoot:repo,allowedRoots:[run,repo],
      contractSha256:sha(file('contract.json')),dispatchAudit:{enabled:true}};
    put('binding.json',binding);
    const base=put('base.json',{capacity:{verified:2,evidence:['platform:list_agents']}});
    const env={...process.env,HOME:run,CODEX_HOME:file('codex'),CLAUDE_CONFIG_DIR:file('claude'),LONG_TASK_HOME:run,LONG_TASK_TELEMETRY_DIR:path.join(temp,'archive')};
    delete env.CODEX_THREAD_ID;delete env.CODEX_SESSION_ID;delete env.CLAUDE_SESSION_ID;
    env[platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID']=binding.executorId;
    const cli=(cmd,...args)=>JSON.parse(execFileSync(process.execPath,[path.join(scripts,'dispatch.cjs'),cmd,...args],{encoding:'utf8',stdio:'pipe',timeout:15000,env}));
    const spec={rules:'steps',inputFormat:'json',forbidden:'writes',exceptions:'none',stops:[],protectSensitive:true,dedicated:true};
    const writeWp=status=>put('state/wp/A.md',['[工作包] id=A；依賴：無','[狀態] '+JSON.stringify(status),'[工作區]','path: '+repo,'worktree: test','base: '+version,
      '[可修改範圍] 無','[共用資源] 無','[驗證規格] '+JSON.stringify(spec)].join('\n'));
    const statusOf=()=>JSON.parse(fs.readFileSync(file('state/wp/A.md'),'utf8').match(/^\[狀態\] (.*)$/m)[1]);
    const snapshot=()=>JSON.parse(fs.readFileSync(file('dispatch.json'),'utf8'));
    const pkg=()=>Object.values(snapshot().packages).flat().find(i=>i.id==='A');
    writeWp({list:'ready'});
    cli('from-wp',run,state,'--base',base);
    // What an earlier candidate.cjs submit leaves: the package in its list with the version and its time, in the
    // work-package file and in the snapshot.
    const seed=(list,fields)=>{
      writeWp({list,...fields});
      const value=snapshot(),item={...value.packages.ready.find(i=>i.id==='A'),...fields};
      value.packages.ready=value.packages.ready.filter(i=>i.id!=='A');value.packages[list].push(item);
      put('dispatch.json',value);
      cli('from-wp',run,state,'--base',base);
    };
    return {run,state,base,file,put,binding,cli,writeWp,statusOf,snapshot,pkg,seed};
  }
  const close={status:'working',todo:['wait for the resend'],handoffs:[],evidence:['ruling record']};
  const reply=(rulings,disposition='reply')=>({disposition,reply:'per-package ruling',laneClose:close,...(rulings?{packageRulings:rulings}:{})});
  const basis=id=>({id,requirement:'requirement '+id,expected:'1',actual:'0',evidence:['proof.json#'+id]});

  test(platform+' F7: a V4 per-package ruling on an unregistered revision is refused before it is recorded, with the resend instruction',t=>{
    const f=rulingFixture(t),rework=load('rework');
    // Adoption is what F7 reached: every originals, amendment and real-test check reads the registration, so without
    // one nothing would be checked.
    assert.throws(()=>rework.scope(f.run,f.binding,f.event,reply([{id:'WP1',accepted:['A','B'],remaining:[]}])),UNREGISTERED);
    // A reject or a remaining-only ruling answers the same missing registration: line 222's rule already refuses
    // per-criterion rejects with no registered package, and the supervisor observes until the resend.
    assert.throws(()=>rework.scope(f.run,f.binding,f.event,reply([{id:'WP1',accepted:['A'],failed:['B'],failureBasis:[basis('B')],remaining:[]}],'reject')),UNREGISTERED);
    assert.throws(()=>rework.scope(f.run,f.binding,f.event,reply([{id:'WP1',accepted:[],remaining:['A','B']}])),UNREGISTERED);
    // Messages about the ruling's own shape are unchanged and still come first.
    assert.throws(()=>rework.scope(f.run,f.binding,f.event,reply([{id:'WP1',accepted:['A'],remaining:[]}])),/逐條分到/);
    assert.throws(()=>rework.scope(f.run,f.binding,f.event,reply([])),/一一對應/);
    // A reply that rules on no package stays possible on a revision no package carries.
    const other={...f.event,revision:'sha256:'+'1'.repeat(64)};
    assert.doesNotThrow(()=>rework.scope(f.run,f.binding,other,reply(null)));
    // Older runs keep the v1.33.0 path, where the snapshot's submission is the scope of the ruling.
    assert.doesNotThrow(()=>rework.scope(f.run,f.legacy,f.event,reply([{id:'WP1',accepted:['A','B'],remaining:[]}])));
    assert.equal(rework.rulingRegistration(f.legacy,null),null);
    const manifest={review:{}};
    assert.equal(rework.rulingRegistration(f.binding,manifest),manifest);
  });

  test(platform+' F7: collect applies a delivered V4 ruling only to a registered submission, by the same rule as the decision',t=>{
    const f=rulingFixture(t),review=load('package-review');
    const result=()=>({state:{...f.item,list:'returned',integrated:true},updates:[],ruling:{eventId:f.event.id,revision:f.revision}});
    const before={...f.item,list:'returned',integrated:true};
    // A ruling committed before this check existed, or past any other gap, still cannot mark the packages adopted.
    let r=result();
    assert.throws(()=>review.apply(f.run,f.binding,'WP1',before,r),UNREGISTERED);
    assert.ok(r.state.submission,'the refused ruling leaves the submission waiting');
    // Older runs apply it as before.
    r=result();review.apply(f.run,f.legacy,'WP1',before,r);
    assert.equal(r.state.submission,undefined);assert.equal(r.state.appliedRulings.length,1);
    // Once candidate.cjs has registered the revision, the same delivered ruling applies.
    f.register();
    r=result();review.apply(f.run,f.binding,'WP1',before,r);
    assert.equal(r.state.submission,undefined);assert.deepEqual(r.state.appliedRulings[0].accepted,['A','B']);
  });

  test(platform+' F7: on V4 only submit writes the submitted version and only a ruling collect clears it',t=>{
    const f=rulingFixture(t),wp=load('work-package');
    const pkg=extra=>({id:'P',acceptanceIds:['A'],submission:{revision:f.revision,manifest:f.manifest,criteria:['A']},submittedAt:'2026-12-17T01:00:00.000Z',...extra});
    const snap=item=>({packages:{ready:[],inFlight:[],returned:item?[item]:[],blocked:[],completed:[],recurringRework:[]}});
    const previous=snap(pkg());
    const changed=pkg({submission:{revision:'sha256:'+'2'.repeat(64),manifest:f.manifest,criteria:['A']}});
    assert.doesNotThrow(()=>wp.preflight(f.run,f.binding,snap(pkg()),previous));
    assert.throws(()=>wp.preflight(f.run,f.binding,snap(changed),previous),WRITER);
    assert.throws(()=>wp.preflight(f.run,f.binding,snap(pkg({submittedAt:'2026-12-17T02:00:00.000Z'})),previous),/submittedAt/);
    const {submission,...cleared}=pkg();
    assert.throws(()=>wp.preflight(f.run,f.binding,snap(cleared),previous),WRITER);
    assert.throws(()=>wp.preflight(f.run,f.binding,snap(pkg()),snap(null)),WRITER,'a new package cannot arrive already submitted');
    // Collecting a delivery without a ruling is not a submission either.
    assert.throws(()=>wp.preflight(f.run,f.binding,snap(changed),previous,['P']),WRITER);
    // submit, and collect applying a ruling, are the writers dispatch.cjs names.
    assert.doesNotThrow(()=>wp.preflight(f.run,f.binding,snap(changed),previous,[],['P']));
    assert.doesNotThrow(()=>wp.preflight(f.run,f.binding,snap(cleared),previous,['P'],['P']));
    // Older runs keep writing it as before.
    assert.doesNotThrow(()=>wp.preflight(f.run,f.legacy,snap(changed),previous));
  });

  test(platform+' F7: V4 dispatch write, from-wp and mark keep the submitted version; mark no longer drops its time',t=>{
    const f=cliFixture(t),{run,state,base,cli}=f;
    const proof=f.put('proof.json',{observed:1});
    const manifest=f.put('manifest.json',{files:[{path:proof,sha256:sha(proof)}]}),other=f.put('manifest-2.json',{files:[{path:proof,sha256:sha(proof)}],note:'not registered'});
    const submission={revision:'sha256:'+sha(manifest),manifest,criteria:['a']},submittedAt='2026-12-17T01:00:00.000Z';
    f.seed('ready',{submission,submittedAt});
    // mark carries both fields from the snapshot: the time says when this version was submitted, and the decision
    // timing and telemetry read it while the version waits.
    cli('mark',run,state,'A','{"list":"ready"}');
    assert.deepEqual(f.pkg().submission,submission);assert.equal(f.pkg().submittedAt,submittedAt);
    assert.deepEqual(f.statusOf().submission,submission);assert.equal(f.statusOf().submittedAt,submittedAt);
    const changed={...submission,revision:'sha256:'+sha(other),manifest:other};
    rejected(()=>cli('mark',run,state,'A',JSON.stringify({list:'ready',submission:changed})),/submission/);
    const unchanged=sha(f.file('dispatch.json'));
    const attempt=edit=>{const value=f.snapshot(),item=value.packages.ready.find(i=>i.id==='A');edit(item);
      return ()=>cli('write',run,f.put('write-'+crypto.randomUUID()+'.json',value));};
    rejected(attempt(item=>{item.submission=changed;}),WRITER);
    rejected(attempt(item=>{item.submittedAt='2026-12-17T03:00:00.000Z';}),WRITER);
    rejected(attempt(item=>{delete item.submission;}),WRITER);
    assert.equal(sha(f.file('dispatch.json')),unchanged,'a refused write leaves the snapshot as it was');
    f.writeWp({list:'ready',submission:changed,submittedAt});
    rejected(()=>cli('from-wp',run,state,'--base',base),WRITER);
    assert.equal(sha(f.file('dispatch.json')),unchanged);
  });

  test(platform+' F7: V4 dispatch.cjs collect applies a delivered ruling only after candidate.cjs registered the revision',t=>{
    const f=cliFixture(t),{run,state,cli}=f;
    // A received package waiting for a ruling on the version an earlier submit wrote, as F7's three packages were.
    const proof=f.put('proof.json',{observed:1});
    const manifest=f.put('manifest.json',{files:[{path:proof,sha256:sha(proof)}],
      review:{criteria:['a'],packageCriteria:{A:['a']},intent:{a:'pass'},evidence:{a:[proof]}}});
    const revision='sha256:'+sha(manifest),submission={revision,manifest,criteria:['a']},submittedAt='2026-12-17T01:00:00.000Z';
    f.seed('returned',{integrated:true,resultEvidence:[proof],submission,submittedAt});
    const event={id:'ev-a',kind:'submission',revision,manifest};
    deliver(run,f.binding,event,[{id:'A',accepted:['a'],failed:[],remaining:[]}]);
    const input=f.put('collect-ruling.json',{status:{list:'returned',integrated:true,resultEvidence:[proof]},ruling:{eventId:event.id,revision}});
    const unchanged=sha(f.file('dispatch.json'));
    rejected(()=>cli('collect',run,state,'A',input),UNREGISTERED);
    assert.equal(sha(f.file('dispatch.json')),unchanged,'the refused ruling leaves the snapshot as it was');
    assert.deepEqual(f.statusOf().submission,submission);
    // Once candidate.cjs has registered the revision the same delivered ruling applies, and this collect is what clears
    // the submitted version and its time.
    register(run,revision,manifest,{A:['a']});
    cli('collect',run,state,'A',input);
    const item=f.pkg();
    assert.equal(item.submission,undefined);assert.equal(item.submittedAt,undefined);
    assert.deepEqual(item.appliedRulings.map(r=>[r.eventId,r.revision,r.accepted]),[[event.id,revision,['a']]]);
    assert.equal(f.statusOf().submission,undefined);
  });
}
