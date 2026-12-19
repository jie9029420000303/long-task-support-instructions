'use strict';
// Third review S2-2 (group 10, G10-1). A criterion the contract marks evidence-only can only be delivered as evidence.
// Once the supervisor actually receives that submission (supervise.cjs context calls receiveSubmission), the
// submission_due reminder must stop for it. Before 2026-12-17 receiptLookup skipped every evidence-only receipt, so the
// reminder kept firing after intake until the ruling. Sending alone is never receipt, a code criterion still waits for
// its tested and reviewed batch, and an unreadable contract keeps the reminder.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const LATER=31*60000; // past the 30-minute wait after the last collect
const EVIDENCE={checkAt:'criterion',evidenceOnly:true},CODE={checkAt:'criterion'};
for(const side of ['codex/.agents','claude-code/.claude']){
  const scripts=path.resolve(__dirname,'..',side,'skills/long-task-supervisor/scripts'),codex=side.startsWith('codex');
  const actor=codex?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
  const mod=name=>require(path.join(scripts,name+'.cjs'));
  // A run whose one package P covers every criterion, adopted with a commit and collected now. V4 lets a completed
  // package send its evidence in parts; an older run sends evidence from a returned package, as before.
  function fixture(t,plans,revision=4){
    const list=revision===4?'completed':'returned';
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v4-evidence-receipt-')));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const run=path.join(root,'run'),state=path.join(run,'state'),ids=Object.keys(plans);
    fs.mkdirSync(path.join(state,'wp'),{recursive:true});
    const file=name=>path.join(run,name);
    const save=(name,data)=>{fs.writeFileSync(file(name),typeof data==='string'?data:JSON.stringify(data));return file(name);};
    const repo=path.join(root,'repo');fs.mkdirSync(repo);
    const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',env:{...process.env,GIT_CONFIG_NOSYSTEM:'1',HOME:root}}).trim();
    git('init','-q');fs.writeFileSync(path.join(repo,'README.txt'),'x\n');git('add','.');
    git('-c','user.email=fixture@example.invalid','-c','user.name=fixture','commit','-qm','init');
    const commit=git('rev-parse','HEAD');
    save('contract.json',{criteria:ids.map(id=>({id,requirement:'check '+id,verify:'run',verificationPlan:plans[id]}))});
    save('binding.json',{platform:codex?'codex':'claude-code',executorLog:save('executor.jsonl',''),workflowVersion:11,executorId:'executor',
      supervisorId:'supervisor',projectRoot:repo,allowedRoots:[root],contractSha256:sha(file('contract.json')),dispatchAudit:{enabled:true},
      ...(revision?{workflowRevision:revision}:{})});
    const base=save('base.json',{capacity:{verified:3,evidence:['test']},acceptance:{revision:commit,items:ids.map(id=>({id,status:'PENDING',evidence:['contract:'+id]}))}});
    const ws=path.join(root,'ws');fs.mkdirSync(ws);
    fs.writeFileSync(path.join(state,'wp','P.md'),['[工作包] id=P；依賴：無','[狀態] '+JSON.stringify({list:'inFlight',handle:'main',acceptanceIds:ids}),
      '[工作區]','path: '+ws,'worktree: w','base: '+commit,'[可修改範圍]','無','[共用資源]','無',''].join('\n'));
    const home=path.join(root,'home');fs.mkdirSync(home);
    const env={...process.env,HOME:home,TMPDIR:root,CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude'),
      LONG_TASK_TELEMETRY_DIR:path.join(root,'telemetry'),PYTHONDONTWRITEBYTECODE:'1'};
    for(const key of ['CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID','LONG_TASK_HOME'])delete env[key];
    env[actor]='executor';if(codex)env.CODEX_SESSION_ID='executor';
    const node=(script,...args)=>{
      const p=spawnSync(process.execPath,[path.join(scripts,script),...args],{encoding:'utf8',env,timeout:30000});
      assert.equal(p.status,0,script+' '+args[0]+': '+p.stderr);return p.stdout;
    };
    node('dispatch.cjs','from-wp',run,state,'--base',base);
    const proof=save('evidence.txt','observed');
    node('dispatch.cjs','collect',run,state,'P',save('result.json',{status:{list,handle:'main',acceptanceIds:ids,evidence:[proof],
      ...(list==='returned'?{resultEvidence:[proof]}:{})},commit,verdict:{kind:'adopt'},findings:[]}));
    // The executor sends an evidence-only submission through candidate.cjs, the real entry point.
    const send=review=>{
      const out=node('candidate.cjs',run,state,'P',file('m1.json'),'--source',repo,commit,'--review',save('m1.review.json',{evidenceOnly:true,...review}),proof);
      const line=out.trim().split('\n').find(row=>row.startsWith('LONG_TASK_EVENT '));
      assert.ok(line,out);return {...JSON.parse(line.slice('LONG_TASK_EVENT '.length)),id:'evt-evidence'};
    };
    // The supervisor's own chat opening the submission, as supervise.cjs context does.
    const receive=event=>{
      const previous=process.env[actor];process.env[actor]='supervisor';
      try{return mod('lane-delivery').receiveSubmission(run,event);}
      finally{if(previous===undefined)delete process.env[actor];else process.env[actor]=previous;}
    };
    const snapshot=()=>JSON.parse(fs.readFileSync(file('dispatch.json')));
    const due=()=>mod('acceptance-audit').submissionDue(run,snapshot(),Date.now()+LATER);
    const instructed=id=>mod('instructions').met(run,{done:[{submitted:[id]}],sentAt:0},snapshot());
    return {run,file,proof,send,receive,due,instructed};
  }
  for(const [label,revision] of [['V4 case',4],['older case',null]]){
    test(side+' '+label+': an evidence-only criterion stops being due once the supervisor actually receives its evidence',t=>{
      const f=fixture(t,{a:EVIDENCE,b:EVIDENCE},revision);
      const event=f.send({packageCriteria:{P:['a']},intent:{a:'pass'},evidence:{a:[f.proof]}});
      assert.deepEqual(f.due(),['a','b'],'sending is not receipt');
      assert.equal(f.receive(event).evidenceOnly,true);
      assert.deepEqual(f.due(),['b'],'a was received; b was never sent');
      assert.equal(f.instructed('a'),true,'an instruction to submit a is met by the same receipt');
      assert.equal(f.instructed('b'),false);
    });
  }
  test(side+' a code criterion in the same evidence-only submission keeps waiting for its tested and reviewed delivery',t=>{
    const f=fixture(t,{a:CODE,b:EVIDENCE});
    f.receive(f.send({packageCriteria:{P:['a','b']},intent:{a:'fail',b:'pass'},evidence:{a:[f.proof],b:[f.proof]}}));
    assert.deepEqual(f.due(),['a'],'confirmed failure evidence does not deliver the code');
    assert.equal(f.instructed('a'),false);
  });
  test(side+' a contract that cannot be read keeps the reminder instead of silencing it',t=>{
    const f=fixture(t,{a:EVIDENCE,b:EVIDENCE});
    f.receive(f.send({packageCriteria:{P:['a']},intent:{a:'pass'},evidence:{a:[f.proof]}}));
    assert.deepEqual(f.due(),['b']);
    fs.appendFileSync(f.file('contract.json'),' ');
    assert.deepEqual(f.due(),['a','b']);
  });
}
