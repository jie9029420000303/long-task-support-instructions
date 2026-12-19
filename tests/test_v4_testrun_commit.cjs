'use strict';
// r6 R6I-4: a test run's before and after may name the dispatched commit in any spelling the task repo resolves to it.
// Why it matters: a tester copies the commit from wherever they read it, and git log --oneline shows 7 characters while
// a worktree shows 40. Refusing a correct run over the spelling sent the tester to redo work that had passed, and an
// old case (v1.33.0 as well) refused it at collect with a message that named no next step. A new case was refused three
// times over, at intake, where the batch is matched and where the batch finds its sealed plans. Another commit is still
// refused and the refusal says what to copy, so a run of another version never stands in for the dispatched one.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const crypto=require('node:crypto'),{spawnSync,execFileSync}=require('node:child_process');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const env={...process.env};
for(const k of ['CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID','LONG_TASK_HOME','NODE_TEST_CONTEXT'])delete env[k];
const GIT=['-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false'];
// Two commits in a fresh repository: the dispatched one and another one.
function repo(dir){
  const git=(...a)=>execFileSync('git',[...GIT,'-C',dir,...a],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
  git('init','-q');
  return [1,2].map(n=>{fs.writeFileSync(path.join(dir,'a.txt'),n+'\n');git('add','a.txt');git('commit','-qm','c'+n);return git('rev-parse','HEAD');});
}
const INSTR={rules:'r',inputFormat:'json',exceptions:'none',forbidden:'no writes',stops:[{kind:'blocked',when:'resource busy'}],protectSensitive:true,dedicated:true};
for(const [platform,dir] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',dir,'skills/long-task-supervisor/scripts');
  const verify=require(path.join(scripts,'verify-run.cjs'));
  // An old case (no workflowRevision) through the real entries: dispatch.cjs from-wp, verify-run.cjs sealing the plan and
  // dispatch.cjs collect. The package registers one spelling and the tester writes another into testRun.
  function legacy(t,registeredOf,writtenOf){
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'testrun-commit-'))),file=n=>path.join(root,n);
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const [C1,C2]=repo(root);
    const save=(n,v)=>{fs.mkdirSync(path.dirname(file(n)),{recursive:true});fs.writeFileSync(file(n),typeof v==='string'?v:JSON.stringify(v));return file(n);};
    const config={platform,supervisorId:'s',workflowVersion:11,projectRoot:root,allowedRoots:[root],executorId:'e',dispatchAudit:{enabled:true}};
    config.contractSha256=sha(fs.readFileSync(save('contract.json',{criteria:[{id:'a',mainPath:true,requirement:'run',verify:'compare'}]})));
    save('binding.json',config);fs.mkdirSync(file('state/wp'),{recursive:true});
    const input=save('base.json',{capacity:{verified:3,evidence:['platform:list_agents']}});
    const childEnv={...env,HOME:root,CODEX_HOME:root,CLAUDE_CONFIG_DIR:root,CODEX_THREAD_ID:'s',CLAUDE_SESSION_ID:'s',LONG_TASK_DISPATCH_HOLD_MS:'0',LONG_TASK_TELEMETRY_DIR:file('tele')};
    const node=(script,args)=>spawnSync(process.execPath,[path.join(scripts,script),...args],{env:childEnv,encoding:'utf8',timeout:60000});
    const dispatch=(cmd,...argv)=>node('dispatch.cjs',[cmd,root,file('state'),...argv,'--base',input,'--revision','p1']);
    const registered=registeredOf(C1),written=writtenOf(C1,C2),w=file('w-R');fs.mkdirSync(w);
    fs.writeFileSync(file('state/wp/R.md'),['[工作包] id=R；依賴：無','[狀態] '+JSON.stringify({list:'inFlight',model:'claude-sonnet',handle:'agent:R',deliveryRole:'test',commit:registered}),
      '[工作區]','path: '+w+'（唯讀）','base: '+registered,'worktree: wt-R','[可修改範圍]','無','[共用資源] 無','[驗證規格] '+JSON.stringify(INSTR)].join('\n'));
    const opened=dispatch('from-wp');
    assert.equal(opened.status,0,opened.stderr);
    const cases=['normal','boundary','error','mutation'].map((kind,i)=>({id:String(i),input:{n:i},kind,target:'f',steps:[{operation:'run',expected:'ok',next:'end'}],
      forbidden:'store',...(i===2?{reject:'invalid'}:{})}));
    const sealed=node('verify-run.cjs',[root,'R',save('plan.json',{cases,author:'agent:R',blind:true})]);
    assert.equal(sealed.status,0,sealed.stderr);
    const {id,at}=JSON.parse(sealed.stdout),evidence=save('ev.json','{"ok":true}');
    const testRun={planId:id,startedAt:at,before:written,after:written,ran:4,
      results:cases.map(c=>({id:c.id,calls:1,target:'f',inputSource:'real',steps:[{operation:'run',actual:'ok',next:'end'}],effects:[],evidence:'receipt',rejectedBecause:c.reject}))};
    const collected=dispatch('collect','R',save('rR.json',{status:{list:'completed',evidence:[evidence]},findings:[],verdict:{kind:'adopt'},testRun}));
    const stored=path.join(root,'test-plans',sha(JSON.stringify(id))+'.json.result');
    return {root,C1,C2,registered,written,collected,stored:fs.existsSync(stored)?JSON.parse(fs.readFileSync(stored,'utf8')):null};
  }
  for(const [name,registeredOf,writtenOf] of [
    ['registered 7 characters, testRun writes the full commit',c=>c.slice(0,7),c=>c],
    ['registered 7 characters, testRun writes the same 7',c=>c.slice(0,7),c=>c.slice(0,7)],
    ['registered the full commit, testRun writes 12 characters',c=>c,c=>c.slice(0,12)],
    ['registered the full commit, testRun writes it in full',c=>c,c=>c]]){
    test(platform+' / R6I-4 old case collect: '+name,t=>{
      const x=legacy(t,registeredOf,writtenOf);
      assert.equal(x.collected.status,0,x.collected.stderr);
      // The run keeps the tester's spelling, and review takes it against the package's registered commit.
      assert.equal(x.stored.before,x.written);assert.equal(x.stored.after,x.written);
      assert.equal(verify.review(x.root,{id:'R',commit:x.registered,testRun:x.stored}).eligible,true);
    });
  }
  test(platform+' / R6I-4 old case collect: another commit is refused and the refusal says what to copy',t=>{
    const x=legacy(t,c=>c.slice(0,7),(c,other)=>other);
    assert.notEqual(x.collected.status,0);
    assert.match(x.collected.stderr,new RegExp('testRun 的 before 寫的 '+x.C2+' 是另一個提交 '+x.C2+'.*testRun 的 before 與 after 照抄 '+x.C1));
    assert.equal(x.stored,null);
  });
  // A new case end to end. The package and its sealed plan name the commit in 12 characters, the supervisor freezes the
  // batch with the same 12 and the batch stores the full commit (r6 R6I-6). A result written with the supervisor's 12
  // characters is refused with the full commit to copy, so the tester copies the stored commit into results, originals
  // and testRun, as evidence-review.md asks. Intake matches the full before and after with the package's 12 characters,
  // the batch finds its sealed plans and the package across the two spellings, review passes, and the same run sent
  // again, plain or wrapped as {measured}, is taken unchanged.
  test(platform+' / R6I-4 new case: results copy the full commit the batch stored, and intake matches it with a package in 12 characters',t=>{
    const run=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'testrun-commit4-'))),at=n=>path.join(run,n);
    t.after(()=>fs.rmSync(run,{recursive:true,force:true}));
    const [C1,C2]=repo(run),short=C1.slice(0,12);
    const save=(n,data)=>{fs.writeFileSync(at(n),JSON.stringify(data));return at(n);};
    const contract={criteria:['A','B'].map(id=>({id,requirement:id,verify:'read',verificationPlan:{checkAt:'criterion'}}))};
    const binding={platform,workflowRevision:4,workflowVersion:11,allowedRoots:[run],supervisorId:'s',executorId:'e',projectRoot:run,
      contractSha256:sha(fs.readFileSync(save('contract.json',contract)))};
    save('binding.json',binding);
    const pack={id:'original',attemptId:'first',handle:'agent:unit-test',commit:short,deliveryRole:'test',acceptanceIds:['A','B'],
      instructions:{stops:[{kind:'human_checkpoint',when:'permission missing'}]}};
    save('dispatch.json',{packages:{inFlight:[pack],returned:[],completed:[],ready:[],blocked:[]}});
    const cases=['normal','boundary','error','mutation'].map((kind,i)=>({id:kind,kind,input:i,target:'export',forbidden:'publish',
      acceptanceIds:[i<2?'A':'B'],dependsOn:[],steps:[{operation:'size',expected:'2',next:'end',compare:i?'exact':'number'}]}));
    function cli(entry,...args){
      const actor=entry==='test-batch'&&args[0]==='freeze'?binding.supervisorId:binding.executorId;
      const context=platform==='codex'?{CODEX_THREAD_ID:actor,CODEX_SESSION_ID:actor}:{CLAUDE_SESSION_ID:actor};
      const p=spawnSync(process.execPath,[path.join(scripts,entry+'.cjs'),...args],{encoding:'utf8',env:{...env,...context},timeout:30000});
      if(p.status!==0)throw Error(p.stderr||String(p.error));
      return JSON.parse(p.stdout);
    }
    const s=cli('verify-run',run,pack.id,save('questions.json',{commit:short,author:pack.handle,blind:true,cases}));
    const r={planId:s.id,before:short,after:short,startedAt:s.at,ran:cases.length,
      results:cases.map(c=>({id:c.id,inputSource:'real',target:c.target,calls:1,evidence:at(c.id+s.id+'.json'),effects:[],
        sources:[save(c.id+s.id+'.log','export size '+(c.kind==='normal'?'2.00':'2'))],
        steps:[{operation:'size',observed:c.kind==='normal'?'2.00':'2',next:'end'}]}))};
    const batchId=r.planId,environment='lab';
    const stored=cli('test-batch','freeze',run,save('request.json',{batchId,segment:'main',target:'app',environment,commit:short,
      cases:cases.map(c=>({id:c.id,feature:c.target,expected:c.steps[0].expected,criteria:c.acceptanceIds,dependsOn:c.dependsOn,evidence:at(c.id+s.id+'.json')}))}));
    r.startedAt=new Date().toISOString();
    // The batch stores the full commit, so the run below is written in another spelling than the package.
    r.before=r.after=stored.commit;
    for(const v of r.results){
      const {evidence,...rest}=v;
      save(path.basename(evidence),{...rest,planId:r.planId,commit:r.before});
      const entry=commit=>save('request.json',{batchId,commit,environment,id:v.id,evidence,outcome:'PASS'});
      // Copying the 12 characters written at freeze is refused, and the refusal names the full commit to copy instead.
      if(v.id==='normal')assert.throws(()=>cli('test-batch','result',run,entry(short)),new RegExp('commit.*'+C1));
      cli('test-batch','result',run,entry(stored.commit));
    }
    // Another commit in the same length is refused at intake with what to copy, before anything is written.
    assert.throws(()=>verify.receive(run,pack,{...r,before:C2.slice(0,12),after:C2.slice(0,12)}),
      new RegExp('是另一個提交 '+C2+'.*testRun 的 before 與 after 照抄 '+C1));
    const accepted=verify.receive(run,pack,r);
    assert.equal(accepted.before,C1);assert.equal(accepted.after,C1);
    const review=verify.review(run,{...pack,testRun:accepted});
    assert.equal(review.eligible,true);assert.equal(review.cases.length,4);
    assert.deepEqual(verify.receive(run,pack,{measured:accepted}),accepted);
    assert.deepEqual(verify.receive(run,pack,accepted),accepted);
  });
}
