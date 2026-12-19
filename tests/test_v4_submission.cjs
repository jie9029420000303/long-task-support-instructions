'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const write=(p,o)=>{fs.writeFileSync(p,JSON.stringify(o));return p;};
const read=p=>JSON.parse(fs.readFileSync(p));
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const git=(...args)=>execFileSync('git',args,{encoding:'utf8',cwd:__dirname}).trim();
function fixture(t,scripts){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lane-progress-'))),root=path.join(home,'run');
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  fs.mkdirSync(root);
  const web=path.join(root,'lanes','WEB'),ops=path.join(root,'lanes','OPS');
  const evidence=write(path.join(root,'proof.json'),{measured:'observed'}),criteria=['A','B'].map(id=>({id,requirement:'requirement '+id,source:evidence,verify:'check',verificationPlan:{checkAt:'criterion'}}));
  const contract={goal:'lane isolation',authorization:'isolated fixture',criteria,sources:[{path:evidence,sha256:sha(evidence)}]};
  const item=(id,status='PENDING')=>({id,status,evidence:[evidence]});
  const lanes=[{id:'WEB',run:web},{id:'OPS',run:ops}];
  write(path.join(root,'lanes.json'),{lanes});
  write(path.join(root,'segments.json'),{segments:lanes.map(({id},n)=>({id,lane:id,criteria:[criteria[n].id],dependsOn:[]}))});
  write(path.join(root,'deploy.json'),{deploy:null});
  for(const {run,id} of [{id:'main',run:root},...lanes]){
    fs.mkdirSync(run,{recursive:true});
    const c=write(path.join(run,'contract.json'),contract);
    const executorLog=path.join(run,'log.jsonl');fs.writeFileSync(executorLog,'');
    write(path.join(run,'binding.json'),{platform:scripts.includes('claude-code')?'claude-code':'codex',executorId:id,supervisorId:'supervisor',
      workflowVersion:11,workflowRevision:4,allowedRoots:[root],projectRoot:root,contractSha256:sha(c),executorLog,dispatchAudit:{enabled:true},
      ...(run===root?{}:{lane:{task:root,id}})});
  }
  function call(script,...args){
    const {platform,executorId}=read(path.join(args[script==='dispatch'?1:0],'binding.json'));
    const identity=platform==='codex'?{CODEX_THREAD_ID:executorId,CODEX_SESSION_ID:executorId}:{CLAUDE_SESSION_ID:executorId};
    return spawnSync(process.execPath,[path.join(scripts,script+'.cjs'),...args],{timeout:10000,encoding:'utf8',cwd:root,
      env:{...identity,HOME:home,PATH:process.env.PATH,TMPDIR:os.tmpdir(),CODEX_HOME:home,CLAUDE_CONFIG_DIR:home,LONG_TASK_REGISTER:'0'}});
  }
  function update(run,items,expect=true){
    const data={schemaVersion:1,executorId:read(path.join(run,'binding.json')).executorId,planningRevision:'plan',activity:'working',
      capacity:{verified:0,evidence:[evidence]},packages:{ready:[],inFlight:[],returned:[],blocked:[],completed:[],recurringRework:[]},
      acceptance:{revision:'same',items}};
    const res=call('dispatch','write',run,write(path.join(run,'input.json'),data));
    if(expect)assert.doesNotMatch(res.stderr,/量測未完成/);
    assert.equal(res.status===0,expect,res.stderr);return res;
  }
  const snapshot=run=>read(path.join(run,'dispatch.json'));
  const binding=run=>read(path.join(run,'binding.json'));
  return {root,web,ops,item,evidence,update,call,binding,snapshot,contract};
}
for(const platform of ['codex/.agents','claude-code/.claude']){
  const s=path.resolve(__dirname,'..',platform,'skills/long-task-supervisor/scripts');
  const audit=require(path.join(s,'acceptance-audit.cjs')),watch=require(path.join(s,'dispatch-audit.cjs')),rework=require(path.join(s,'rework.cjs'));
  test(platform+' a lane supplies its own criteria, while omitted owners, duplicate and borrowed passes fail',t=>{
    const {root,web,ops,item,update,snapshot,call}=fixture(t,s);
    update(web,[item('A','PASS')]);update(ops,[item('B')]);
    assert.equal(snapshot(web).acceptance.items.find(i=>i.id==='B').status,'PENDING');
    update(web,[],false);update(web,[item('A'),item('A')],false);update(web,[item('A'),item('B','PASS')],false);
    update(root,[item('A')],false);
    for(let i=0;i<17;i++){update(web,[item('A','PASS')]);update(ops,[item('B')]);}
    const generation=run=>JSON.parse(call('dispatch','summary',run).stdout).items.find(i=>i.id==='A').passGeneration;
    assert.equal(generation(web),1);assert.equal(generation(ops),0);
    const issues=run=>audit.issues(run,snapshot(run).acceptance).filter(i=>i.kind==='acceptance_withdrawn');
    assert.deepEqual(issues(ops),[]);
    update(web,[item('A','FAIL')]);assert.equal(issues(web).length,1);
    update(web,[item('A','PASS')]);assert.deepEqual(issues(web),[]);
    update(web,[item('A','FAIL')]);assert.equal(generation(web),2);assert.equal(issues(web)[0].episode,2);
  });
  test(platform+' delivery reminders follow the owner, not another lane referencing the same criterion',t=>{
    const {root,web,item}=fixture(t,s);
    const row={id:'x',collectedAt:new Date(Date.now()-3600000).toISOString(),acceptanceIds:['A']};
    const snap={acceptance:{items:[item('A')]},packages:{completed:[row]}};
    assert.deepEqual(audit.submissionDue(root,snap),[]);assert.deepEqual(audit.submissionDue(web,snap),['A']);
    row.deliveryIds=[];assert.deepEqual(audit.submissionDue(web,snap),[]);
  });
  test(platform+' registration mistakes do not mask or extend a real external streak, which raises one shared review',t=>{
    const {root,web,ops,item,binding,update}=fixture(t,s);
    const history=path.join(root,'acceptance-history.jsonl');
    for(const run of [root,web,ops])update(run,[item('A'),item('B')]);
    function deliver(id,kind,reason){
      const result=rework.verdictRows(web,binding(web),{id,verdict:{kind,reason},before:{acceptanceIds:['A']}});
      for(const row of result)fs.appendFileSync(history,JSON.stringify(row)+'\n');
    }
    deliver('one','external','no permission');deliver('two','registration','wrong role');deliver('three','waiting','no environment');
    assert.throws(()=>deliver('bad','registration',''),/reason/);
    assert.equal(rework.status(root)[0].externalInRow,1);
    deliver('four','external','machine offline');
    const states=new Map([root,web,ops].map(r=>[r,{}]));
    const inspect=run=>watch.inspect(run,binding(run),states.get(run));
    const reviews=()=>[root,web,ops].flatMap(run=>inspect(run).newIssues.filter(i=>i.kind==='acceptance_supervisor'));
    const all=reviews();assert.equal(all.length,1);assert.ok(all[0].detail.lanes.some(l=>l.id==='WEB'));
    watch.markAnnounced(states.get(root),watch.eventFor(inspect(root)));
    states.set(root,structuredClone(states.get(root)));assert.equal(reviews().length,0);
    deliver('adopted','adopt','ok');
    deliver('five','external','no permission');deliver('six','external','machine offline');
    assert.equal(reviews().length,1);
  });
  test(platform+' failure evidence must be a nonempty text array; mismatched requirements stay distinct',()=>{
    const contract={criteria:[{id:'FLOW-02T',requirement:'match'}]};
    const row={id:'FLOW-02T',requirement:'match',expected:'yes',actual:'no'};
    const check=evidence=>audit.validateFailureBasis(contract,[row.id],[{...row,evidence}],'P');
    for(const bad of ['item',[],[null]])assert.throws(()=>check(bad),/FLOW-02T.*failureBasis.evidence.*陣列/);
    check(['item']);row.requirement='invalid';assert.throws(()=>check(['item']),/現行契約/);
  });
  test(platform+' formal adoption is shared but not a local test, and affected changes invalidate it for all lanes',t=>{
    const {root,web,ops,item,update,snapshot,call}=fixture(t,s);
    update(web,[item('A','PASS')]);update(ops,[item('B')]);update(root,[item('A'),item('B')]);
    assert.equal(audit.effectiveItems(web,snapshot(web)).find(x=>x.id==='A').status,'PENDING','self-test cannot fulfill a formal dependency');
    assert.deepEqual(audit.issues(web,snapshot(web).acceptance),[]);
    const event={kind:'submission',id:'event',revision:'receipt'},ruling={packageRulings:[{id:'wp',accepted:['A']}]};
    audit.adjudicate(root,event,ruling);audit.adjudicate(root,event,ruling);
    const checked=JSON.parse(call('dispatch','summary',ops).stdout);
    assert.equal(checked.items.find(i=>i.id==='A').status,'PENDING');
    assert.deepEqual(checked.taskAcceptance.map(x=>[x.criterionId,x.lane,x.packageId]),[['A','main','wp']]);
    update(ops,[item('B')]);
    const last=file=>JSON.parse(fs.readFileSync(file,'utf8').trim().split('\n').at(-1));
    assert.deepEqual(last(path.join(ops,'dispatch-history.jsonl')).openCriteria,['B']);
    const input=snapshot(root);
    input.acceptance.revision='changed';
    input.acceptance.change={id:'diff',notGit:'isolated fixture',fromRevision:'same',toRevision:'changed',
      affectedCriterionIds:['A'],affectedCaseIds:[],requiredRegressionCaseIds:[],impactEvidence:['diff'],policyEvidence:['contract']};
    const res=call('dispatch','write',root,write(path.join(root,'changed.json'),input));
    assert.equal(res.status,0,res.stderr);
    assert.equal(audit.effectiveItems(web,snapshot(web)).find(x=>x.id==='A').status,'PENDING');
    assert.equal(JSON.parse(call('dispatch','summary',ops).stdout).taskAcceptance.length,0);
    assert.deepEqual(audit.issues(root,snapshot(root).acceptance).map(i=>i.kind),['acceptance_withdrawn']);
    assert.deepEqual(audit.issues(ops,snapshot(ops).acceptance),[]);
  });
  test(platform+' evidence-only partial submission names tested cases, missing coverage and its responsible lane',t=>{
    const {root,web,evidence,call}=fixture(t,s);
    const wp=path.join(root,'wp');fs.mkdirSync(wp);
    fs.writeFileSync(path.join(wp,'WP.md'),['[工作包] id=WP','[區段] WEB','[驗收條目] A','[共用資源] 無','[可修改範圍] 無',
      '[工作區]','path: '+root,'worktree: partial','base: same',
      '[驗證規格] '+JSON.stringify({rules:'check',inputFormat:'json',forbidden:'write',exceptions:'none',stops:[],protectSensitive:true,dedicated:true}),
      '[狀態] '+JSON.stringify({list:'inFlight',handle:'main'})].join('\n'));
    const base=write(path.join(root,'base.json'),{capacity:{verified:1,evidence:[evidence]}});
    const result=call('dispatch','from-wp',web,root,'--base',base);
    assert.equal(result.status,0,result.stderr);
    const receipt=write(path.join(root,'receipt.json'),{status:{list:'completed',handle:'main',acceptanceIds:['A'],evidence:[evidence]},
      verdict:{kind:'adopt'},commit:'same',findings:[]});
    const collected=call('dispatch','collect',web,root,'WP',receipt);assert.equal(collected.status,0,collected.stderr);
    const input={packageCriteria:{WP:['A']},evidenceOnly:true,intent:{A:'remaining'},evidence:{A:[evidence]}};
    const submit=()=>call('candidate',web,root,'WP',path.join(root,'manifest.json'),'--not-git','same','--review',write(path.join(root,'scope.json'),input),evidence);
    assert.match(submit().stderr,/部分|partial/);
    input.partial={A:{verified:['login'],gap:'missing logout',owner:'OPS'}};
    assert.match(submit().stderr,/責任線/);
    input.partial.A.owner='WEB';
    const accepted=submit();assert.equal(accepted.status,0,accepted.stderr);
    assert.equal(submit().stdout,accepted.stdout);
    const event=JSON.parse(accepted.stdout.slice('LONG_TASK_EVENT '.length));
    assert.deepEqual(read(event.manifest).review.partial,input.partial);
    assert.throws(()=>rework.scope(web,read(path.join(web,'binding.json')),event,{disposition:'reply',
       packageRulings:[{id:'WP',accepted:['A'],remaining:[]}]}),/待補/);
  });
  test(platform+' source commits resolve in the registered repository only and do not grant access via symlinks',t=>{
    const {root,binding}=fixture(t,s),repo=git('rev-parse','--show-toplevel'),sha=git('rev-parse','HEAD');
    const b={...binding(root),projectRoot:repo,allowedRoots:[repo,root]};
    assert.equal(audit.resolveCommit(root,b,repo,sha.slice(0,9)),sha);
    const main=git('worktree','list','--porcelain').split('\n')[0].slice(9);
    if(main!==repo){
      const r=audit.resolveSource(root,{...b,projectRoot:main,allowedRoots:[main,root]},repo,sha);
      assert.deepEqual(r,{repo:main,commit:sha,worktree:repo});
    }
    const link=path.join(root,'shortcut');fs.symlinkSync(repo,link);
    assert.throws(()=>audit.resolveCommit(root,binding(root),link,sha),/授權|允許/);
    assert.throws(()=>audit.resolveCommit(root,b,repo,'HEAD'),/提交/);
  });
}
