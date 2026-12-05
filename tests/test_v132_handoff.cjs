const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path'), crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const write=(p,x)=>{fs.writeFileSync(p,JSON.stringify(x));return p;};
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const commit='abcdef0123456789012345678901234567890123',next='b'.repeat(40);
for(const side of ['codex/.agents','claude-code/.claude']){
  const scripts=path.resolve(__dirname,'..',side,'skills/long-task-supervisor/scripts');
  const D=require(path.join(scripts,'lane-delivery.cjs')),lanes=require(path.join(scripts,'lanes.cjs'));
  function fixture(t){
    const actor=side.startsWith('codex')?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID',original=process.env[actor];
    process.env[actor]='supervisor';t.after(()=>{if(original===undefined)delete process.env[actor];else process.env[actor]=original;});
    const task=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'handoff-v7-')));t.after(()=>fs.rmSync(task,{recursive:true,force:true}));
    const run=path.join(task,'lanes','b');fs.mkdirSync(run,{recursive:true});
    const contract={goal:'V7',criteria:['A','B'].map(id=>({id,requirement:'req '+id,verify:'verify'}))};
    write(path.join(task,'contract.json'),contract);write(path.join(run,'contract.json'),contract);
    const binding={executorLog:path.join(task,'fixture.jsonl'),executorId:'integration',supervisorId:'supervisor',contractSha256:hash(path.join(task,'contract.json')),allowedRoots:[task],platform:side.startsWith('codex')?'codex':'claude-code'};
    write(path.join(task,'binding.json'),binding);
    const lane={id:'b',task,integratorId:'integration',environment:null};
    write(path.join(run,'binding.json'),{...binding,executorId:'section',lane});
    write(path.join(task,'segments.json'),{segments:[{id:'S',lane:'b',criteria:['A','B'],dependsOn:[]}]});
    write(path.join(task,'lanes.json'),{limit:2,lanes:[{id:'b',run,executorId:'section'}]});
    const snapshot={packages:{returned:[],completed:[]}};
    const reset=()=>write(path.join(run,'dispatch.json'),snapshot);reset();
    const raw=write(path.join(task,'evidence.json'),{outcome:'actual'});
    const runCmd=(r,action,data)=>JSON.parse(execFileSync(process.execPath,[path.join(scripts,'lane-delivery.cjs'),action,r,write(path.join(task,'input.json'),data)],{encoding:'utf8',env:{...process.env,CODEX_THREAD_ID:JSON.parse(fs.readFileSync(path.join(r,'binding.json'))).executorId,CLAUDE_SESSION_ID:JSON.parse(fs.readFileSync(path.join(r,'binding.json'))).executorId,CODEX_HOME:task,CLAUDE_CONFIG_DIR:task}}));
    const open=(criteria=['A','B'],revision=commit)=>runCmd(run,'open',{segment:'S',branch:'section',commit:revision,criteria});
    const report=(b,kind,opts={})=>{
      const id=kind+'-'+(opts.suffix||'x'),agent=opts.agent||kind;
      const file=write(path.join(task,id+'.json'),{agent,packageId:id,commit:b.commit,criteria:b.criteria,evidence:[raw],blocked:opts.blocked||[]});
      snapshot.packages.returned.push({id,handle:'agent:'+agent,deliveryRole:kind,segment:'S',commit:b.commit,acceptanceIds:b.criteria,evidence:[file]});reset();
      return runCmd(run,'report',{id:b.id,kind,file});
    };
    return {task,run,reset,binding:{...binding,executorId:'section',lane},snapshot,runCmd,open,report,raw};
  }
  test(side+' only the section can authorize a scoped delivery after both independent receipts; supervisor intake closes each actual criterion',t=>{
    const f=fixture(t),b=f.open();f.report(b,'test');
    assert.throws(()=>D.apply(f.run,'ready',{id:b.id,decision:'deliver'}),/缺少.*review/);
    assert.equal(lanes.route(f.run,f.binding,{kind:'lane_ready',segment:'S',branch:'section',commit,id:'old-marker'}).target,'section');
    const partial={files:[{path:f.raw,sha256:hash(f.raw)}],source:{commit},review:{segment:'S',criteria:['A','B'],evidenceOnly:true,intent:{A:'pass',B:'fail'},evidence:{A:[f.raw],B:[f.raw]}}};
    const partFile=write(path.join(f.task,'partial.json'),partial),part={id:'partial',kind:'submission',manifest:partFile,revision:'sha256:'+hash(partFile)};
    D.receiveSubmission(f.run,part);
    assert.equal(D.pending(f.run).actionable.length,2,'evidence delivery does not consume code/tests/review');
    assert.equal(D.receivedSince(f.run,'B',0),false,'a narrow evidence receipt cannot complete a code delivery instruction');
    f.report(b,'review');
    const ready=f.runCmd(f.run,'ready',{id:b.id,decision:'deliver'});assert.equal(lanes.route(f.run,f.binding,{...ready.event,id:'tx'}).target,'integration');
    const full={files:partial.files,source:{commit},review:{criteria:['A'],intent:{A:'pass'}}};
    assert.throws(()=>D.assertSubmission(f.task,full),/接手/);
    const taken=f.runCmd(f.task,'take',{id:b.id});assert.equal(f.runCmd(f.task,'take',{id:b.id}).takenAt,taken.takenAt);
    D.assertSubmission(f.task,full);const manifest=write(path.join(f.task,'full.json'),full),event={kind:'submission',id:'supervisor-saw-A',manifest,revision:'sha256:'+hash(manifest)};
    assert.deepEqual(D.receiveSubmission(f.task,event),D.receiveSubmission(f.task,event));
    assert.deepEqual(D.pending(f.task).actionable.map(x=>x.criteria),[['B']]);
  });
  test(side+' shared-only testing stays with section, records actual version and needs owner acknowledgement; a late result leaves new candidate untouched',t=>{
    const f=fixture(t),b=f.open(['A']);f.report(b,'test');f.report(b,'review');
    const q=f.runCmd(f.run,'shared',{id:b.id,criterion:'A',environment:'win-2',reason:'requires device',expectedEvidence:'readback'});
    f.runCmd(f.task,'take',{id:q.id});
    assert.throws(()=>D.apply(f.run,'ready',{id:b.id,decision:'deliver'}),/代測|共用/);
    const r=f.runCmd(f.task,'result',{id:q.id,environment:'win-2',outcome:'tested',testedCommit:next,behavior:'device',dependencies:'deployed fixture',evidence:[f.raw]});
    assert.equal(r.results[r.resultId].testedCommit,next);
    assert.throws(()=>D.apply(f.run,'ready',{id:b.id,decision:'deliver'}),/共用/);
    f.runCmd(f.run,'ack',{id:q.id,resultId:r.resultId,usable:true,applicability:'device ran for this criterion'});
    assert.ok(f.runCmd(f.run,'ready',{id:b.id,decision:'deliver'}).readyAt);
    const newer=f.open(['A'],next);
    f.runCmd(f.task,'result',{id:q.id,environment:'win-2',outcome:'blocked',missing:'lost device',resumeWhen:'device returns'});
    assert.equal(D.apply(f.run,'status',{}).current[JSON.stringify(['S','A'])],newer.id);
    assert.throws(()=>D.apply(f.run,'ready',{id:newer.id,decision:'deliver'}),/缺少/);
  });
  test(side+' only the supervisor can create an actual receipt and a registered event must be received before a ruling',t=>{
    const f=fixture(t);
    const review={criteria:['A'],packageCriteria:{P:['A']},segment:'S',evidenceOnly:true,intent:{A:'fail'},evidence:{A:[f.raw]}};
    const file=write(path.join(f.task,'negative.json'),{files:[{path:f.raw,sha256:hash(f.raw)}],source:{commit},review});
    const event={id:'must-read',kind:'submission',manifest:file,revision:'sha256:'+hash(file),criteria:['A'],segment:'S'};
    require(path.join(scripts,'submission-review.cjs')).record(f.run,event,review,{});
    assert.throws(()=>D.requireReceived(f.run,event),/先由監督/);
    const actor=side.startsWith('codex')?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
    process.env[actor]='section';
    assert.throws(()=>D.receiveSubmission(f.run,event),/supervisor/);
    process.env[actor]='supervisor';D.receiveSubmission(f.run,event);D.requireReceived(f.run,event);
  });
  test(side+' shrinking a batch cannot drop a pending shared-only test, and late evidence does not retire a newer candidate',t=>{
    const f=fixture(t),initial=f.open();
    f.runCmd(f.run,'shared',{id:initial.id,criterion:'A',environment:'device',reason:'dedicated device',expectedEvidence:'device log'});
    const small=f.open(['A']);f.report(small,'test');f.report(small,'review');
    assert.throws(()=>D.apply(f.run,'ready',{id:small.id,decision:'deliver'}),/共用/);
    const newer=f.open(['A'],next),m=write(path.join(f.task,'late.json'),{files:[{path:f.raw,sha256:hash(f.raw)}],source:{commit},review:{criteria:['A'],segment:'S',evidenceOnly:true,intent:{A:'fail'},evidence:{A:[f.raw]}}});
    const event={id:'late',kind:'submission',revision:'sha256:'+hash(m),manifest:m};
    assert.equal(D.receiveSubmission(f.run,event).source,commit);
    assert.equal(D.receivedSince(f.run,'A',0),false);
    assert.ok(D.pending(f.run).actionable.some(r=>r.id===newer.id));
  });
  test(side+' the actually registered Git repository resolves an abbreviated commit under a non-Git project root',t=>{
    const f=fixture(t),repo=path.join(f.task,'code');fs.mkdirSync(repo);
    const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
    git('init','-q');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-qm','fixture');
    const full=git('rev-parse','HEAD');
    write(path.join(f.task,'deploy.json'),{deploy:{repo}});const b=f.open(['A'],full.slice(0,7));
    assert.equal(b.commit,full);assert.equal(b.repo,repo);
    f.report(b,'test');f.report(b,'review');assert.ok(f.runCmd(f.run,'ready',{id:b.id,decision:'deliver'}).readyAt);
    assert.throws(()=>D.apply(f.run,'open',{segment:'S',branch:'section',commit:'9999999',criteria:['A']}),/無法由指定 repo/);
  });
  test(side+' a normal Git implementation package cannot circumvent both reports by omitting --source',t=>{
    const f=fixture(t),dir=path.join(f.task,'section-state'),wp=path.join(dir,'wp');fs.mkdirSync(wp,{recursive:true});
    const git=(...args)=>execFileSync('git',['-C',f.task,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
    git('init','-q');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-qm','fixture');
    const source=path.join(f.task,'contract-source.txt');fs.writeFileSync(source,'criterion A');
    const contract={goal:'test normal code candidate',authorization:'local tests',sources:[{path:source,sha256:hash(source)}],criteria:[{id:'A',requirement:'deliver implementation',source:'source:A',verify:'fixture',verificationPlan:{checkAt:'criterion'}}]};
    const c=write(path.join(f.task,'contract.json'),contract);const bound=JSON.parse(fs.readFileSync(path.join(f.task,'binding.json')));
    write(path.join(f.task,'binding.json'),{...bound,projectRoot:f.task,contractSha256:hash(c),dispatchAudit:{enabled:true,snapshot:'dispatch.json',acceptance:true}});
    write(path.join(f.task,'segments.json'),{segments:[{id:'S',criteria:['A'],dependsOn:[]}]});
    const p=path.join(wp,'WP-CODE.md');
    fs.writeFileSync(p,'[工作包] id=WP-CODE；類型=B 實作\n[驗收條目] A\n[區段] S\n[狀態] '+JSON.stringify({list:'returned',integrated:true,handle:'agent:dev',resultEvidence:[source]})+'\n');
    const base=write(path.join(dir,'base.json'),{capacity:{verified:2,evidence:['fixture']},acceptance:{revision:'baseline',items:[{id:'A',status:'PENDING',evidence:['source:A']}]}});
    const call=(script,...args)=>require('node:child_process').spawnSync(process.execPath,[path.join(scripts,script),...args],{encoding:'utf8',env:{HOME:f.task,PATH:process.env.PATH,CODEX_HOME:f.task,CLAUDE_CONFIG_DIR:f.task,LONG_TASK_REGISTER:'0'}});
    const prep=call('dispatch.cjs','from-wp',f.task,dir,'--base',base);assert.equal(prep.status,0,prep.stderr);
    for(const opts of [[],['--source',f.task,git('rev-parse','HEAD')]]){
      const out=call('candidate.cjs',f.task,dir,'WP-CODE',path.join(dir,'candidate.json'),...opts,source);
      assert.notEqual(out.status,0);assert.match(out.stderr,/收齊本版測試及審碼/);assert.doesNotMatch(out.stdout,/LONG_TASK_EVENT/);
    }
    // A real document package may cite a Git commit for provenance; it still goes through normal supervisor intake.
    fs.writeFileSync(p,'[工作包] id=WP-CODE；類型=文件\n[可修改範圍]\n- guide.md\n[驗收條目] A\n[區段] S\n[狀態] '+JSON.stringify({list:'returned',integrated:true,handle:'agent:writer',resultEvidence:[source]})+'\n');
    const docs=call('dispatch.cjs','from-wp',f.task,dir,'--base',base);assert.equal(docs.status,0,docs.stderr);
    const submitted=call('candidate.cjs',f.task,dir,'WP-CODE',path.join(dir,'docs.json'),'--source',f.task,git('rev-parse','HEAD'),source);
    assert.equal(submitted.status,0,submitted.stderr);assert.match(submitted.stdout,/LONG_TASK_EVENT/);
  });
  test(side+' independent review cannot be a code author; known blocker survives reopening a subset of the same commit',t=>{
    const f=fixture(t),b=f.open();
    f.snapshot.packages.completed.push({id:'impl',segment:'S',handle:'agent:owner',acceptanceIds:['B'],commit});f.reset();
    const f1=write(path.join(f.task,'self.json'),{agent:'owner',packageId:'code-review',commit,criteria:['A','B'],blocked:[],evidence:[f.raw]});
    f.snapshot.packages.returned.push({id:'code-review',deliveryRole:'review',segment:'S',commit,handle:'agent:owner',acceptanceIds:['A','B'],evidence:[f1]});f.reset();
    assert.throws(()=>D.apply(f.run,'report',{id:b.id,kind:'review',file:f1}),/實作子代理/);
    f.report(b,'test',{blocked:['B']});f.report(b,'review');
    const small=f.open(['B']);f.report(small,'test',{suffix:'patch'});f.report(small,'review',{suffix:'patch'});
    assert.throws(()=>D.apply(f.run,'ready',{id:small.id,decision:'deliver'}),/阻擋項/);
  });
}
