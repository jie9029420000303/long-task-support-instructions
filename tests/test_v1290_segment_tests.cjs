// v1.29.0 segment smoke tests, deploy checks and live tests (Jay 2026-12-03 1A-4A, 5A, 6A, 7A').
// WebRPA's learning mode deployed 16 candidates in 2.5 days and 15 failed in the real run without one failed-criterion
// record; a smoke test stopped at its first timeout, so one deploy showed 1 to 3 defects; when to deploy was the
// mainline's call. Each test pins why the behaviour matters:
// - a failed scenario counts against its criteria like a failed delivery, once, and the second one waits for research;
// - a scenario whose dependency failed still runs from saved samples, so one deploy shows every defect it can;
// - samples come from the registered folders, are fresh and carry no secrets;
// - a deploy passes its check only with the version deployed last smoke-tested, the contract test passed on this commit
//   and the current samples, and every chain-blocking defect fixed inside this commit or deferred by the supervisor;
// - test-run.py --kind contract and segment-tests.cjs hash the same sample set the same way;
// - an adopted fix package records its commit, so the check above can find the fix;
// - a candidate change names its commits, and the program, not the mainline, finds the criteria it touched;
// - a criterion whose packages are all back 30 minutes and not submitted is raised;
// - lanes saving different revisions do not rewrite the shared acceptance history.
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
// The writers refuse a Codex subagent (rework.cjs mainlineOnly), and this test process may itself run inside one.
delete process.env.CODEX_THREAD_ID;delete process.env.CODEX_SESSION_ID;
const ROOT=path.resolve(__dirname,'..');
const codex=path.join(ROOT,'codex/.agents/skills/long-task-supervisor/scripts'),claude=path.join(ROOT,'claude-code/.claude/skills/long-task-supervisor/scripts');
const testRun=path.join(ROOT,'codex/.agents/skills/goal-orchestrator/scripts/test-run.py');
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const jsonl=file=>fs.existsSync(file)?fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)):[];
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const git=(repo,...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
const iso=minutesAgo=>new Date(Date.now()-minutesAgo*60000).toISOString();
const tests=require(path.join(codex,'segment-tests.cjs'));
const segments=require(path.join(codex,'segments.cjs'));
const rework=require(path.join(codex,'rework.cjs'));
const acceptance=require(path.join(codex,'acceptance-audit.cjs'));
const history=run=>jsonl(path.join(run,'acceptance-history.jsonl'));

function commit(repo,file,body,message){
  fs.mkdirSync(path.dirname(path.join(repo,file)),{recursive:true});fs.writeFileSync(path.join(repo,file),body);
  git(repo,'add','-A');git(repo,'-c','user.email=qa@example.com','-c','user.name=QA','commit','-qm',message);
  return git(repo,'rev-parse','HEAD');
}
function fixture(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v1290-smoke-'))),run=path.join(root,'run'),repo=path.join(root,'repo'),samples=path.join(root,'samples','orders');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(run);fs.mkdirSync(repo);fs.mkdirSync(samples,{recursive:true});
  git(repo,'init','-q');
  const first=commit(repo,'src/app.js','v1\n','first');
  save(path.join(run,'contract.json'),{goal:'g',criteria:['A1','A2','B1'].map(id=>({id}))});
  save(path.join(run,'binding.json'),{platform:'codex',executorId:'exec',supervisorId:'sup',allowedRoots:[root],dispatchAudit:{enabled:true,snapshot:'dispatch.json'}});
  save(path.join(run,'deploy.json'),{deploy:null,at:new Date().toISOString()});
  segments.write(run,{segments:[
    {id:'S1',criteria:['A1','A2'],smoke:{scenarios:[{id:'login',maxMinutes:2,criteria:['A1']},{id:'order',dependsOn:['login'],maxMinutes:3,criteria:['A2'],endToEnd:true}],
      handoffs:[{id:'orders',checker:'node check-orders.cjs',samples}]}},
    {id:'S2',criteria:['B1'],dependsOn:['S1'],smoke:{scenarios:[{id:'report',maxMinutes:1,criteria:['B1'],endToEnd:true}]},
      liveTests:[{id:'scan',criteria:['B1'],minutes:10,what:'用手機掃描一張單據'}]}]},['A1','A2','B1']);
  return {root,run,repo,samples,first,commit:(file,body,message)=>commit(repo,file,body,message)};
}
// One smoke run of S1 that saved a fresh sample.
function smoke(f,commitId,scenarios,extra={}){
  fs.writeFileSync(path.join(f.samples,'order-'+crypto.randomUUID()+'.json'),'{"order":1}\n');
  return tests.record(f.run,{segment:'S1',commit:commitId,startedAt:iso(2),finishedAt:new Date().toISOString(),scenarios,samples:[f.samples],...extra});
}
function contractTest(f,label){
  const log=path.join(f.root,'contract-'+label+'.log');
  execFileSync('python3',[testRun,'--log',log,'--slot','none','--kind','contract','--samples',f.samples,'--','true'],
    {cwd:f.repo,env:{...process.env,LONG_TASK_HOME:path.join(f.root,'home')},stdio:'pipe'});
  return log+'.summary.json';
}
function adopt(f,id,defect,commitId,minutesAgo=0){
  const file=path.join(f.run,'dispatch.json'),value=fs.existsSync(file)?read(file):{packages:{completed:[]}};
  value.packages.completed.push({id,defects:[defect],commit:commitId,collectedAt:iso(minutesAgo),acceptanceIds:['A1'],evidence:['wp:'+id]});
  save(file,value);
}
const failLogin={id:'login',outcome:'FAIL',defect:'D-1',evidence:['log:login']};

test('both platforms ship the same segment tests and routing, and both test-run.py copies are the same',()=>{
  for(const name of ['segment-tests.cjs','instructions.cjs','dispatch-route.cjs','dispatch.cjs','acceptance-audit.cjs','segments.cjs'])
    assert.equal(fs.readFileSync(path.join(codex,name),'utf8'),fs.readFileSync(path.join(claude,name),'utf8'),name);
  assert.equal(fs.readFileSync(testRun,'utf8'),fs.readFileSync(path.join(ROOT,'claude-code/.claude/skills/long-task-orchestrator/scripts/test-run.py'),'utf8'));
});

test('a failed scenario counts once against each of its criteria, its dependant runs from samples, and a retry is not counted twice',t=>{
  const f=fixture(t);
  assert.throws(()=>smoke(f,f.first,[failLogin,{id:'order',outcome:'PASS',evidence:['log:order']}]),/fromSample/,'a scenario whose dependency failed cannot pass on a live dependency');
  assert.throws(()=>smoke(f,f.first,[failLogin,{id:'order',outcome:'SKIPPED'}]),/blockedBy/,'skipping names the failed scenario that blocked it');
  assert.throws(()=>smoke(f,f.first,[failLogin]),/order/,'every scenario gets a result');
  assert.equal(history(f.run).length,0,'a refused run records nothing');
  fs.writeFileSync(path.join(f.samples,'order-1.json'),'{"order":1}\n');
  const input={segment:'S1',commit:f.first,startedAt:iso(2),finishedAt:new Date().toISOString(),samples:[f.samples],
    scenarios:[failLogin,{id:'order',outcome:'PASS',fromSample:true,evidence:['log:order']}]};
  const result=tests.record(f.run,input);
  assert.deepEqual([result.recorded,result.chainComplete,result.blocking,result.failedCriteria],[true,false,[{scenario:'login',defect:'D-1'}],['A1']]);
  assert.deepEqual(history(f.run).map(row=>[row.kind,row.criterionId,row.source,row.defect]),[['verdict','A1','smoke','D-1']]);
  assert.equal(tests.record(f.run,input).duplicate,true);
  assert.equal(history(f.run).length,1,'the same run recorded again is not a second failure');
  assert.match(rework.status(f.run)[0].next,/派修正包/,'a failed scenario has no delivery to hand back: its defect gets a fix package');
  smoke(f,f.first,[{...failLogin,evidence:['log:again']},{id:'order',outcome:'SKIPPED',blockedBy:'login'}],{startedAt:iso(3)});
  assert.equal(rework.status(f.run)[0].held,true,'the second failure of A1 waits for research, as a delivery failing twice would');
});

test('samples come from the registered folders, are written by this run and carry no secrets',t=>{
  const f=fixture(t),pass=[{id:'login',outcome:'PASS',evidence:['log:1']},{id:'order',outcome:'PASS',evidence:['log:2']}];
  const base={segment:'S1',commit:f.first,startedAt:iso(2),finishedAt:new Date().toISOString(),scenarios:pass};
  assert.throws(()=>tests.record(f.run,base),/samples/,'a segment with a handoff saves samples when a scenario passed');
  const other=path.join(f.root,'elsewhere');fs.mkdirSync(other);fs.writeFileSync(path.join(other,'a.json'),'{}');
  assert.throws(()=>tests.record(f.run,{...base,samples:[other]}),/登記/);
  fs.writeFileSync(path.join(f.samples,'old.json'),'{}');fs.utimesSync(path.join(f.samples,'old.json'),new Date(Date.now()-3600000),new Date(Date.now()-3600000));
  assert.throws(()=>tests.record(f.run,{...base,samples:[f.samples]}),/這場開始後寫入/,'samples left from an earlier run are not this run\'s');
  fs.writeFileSync(path.join(f.samples,'conn.env'),'DATABASE_URL=postgres://app:hunter2@db.internal/orders\n');
  assert.throws(()=>tests.record(f.run,{...base,samples:[f.samples]}),/秘密格式[\s\S]*conn\.env/);
  fs.writeFileSync(path.join(f.samples,'conn.env'),'DATABASE_URL=postgres://app:****@db.internal/orders\n');
  assert.equal(tests.record(f.run,{...base,samples:[f.samples]}).chainComplete,true,'a masked password is not a secret');
});

test('once deploys are registered every segment not yet passed needs a smoke graph, and one handoff has one checker',t=>{
  const f=fixture(t);
  assert.throws(()=>tests.writeDeploy(f.run,{commands:['./deploy.sh'],minutes:5,repo:path.join(f.root,'not-a-repo')}),/repo/);
  tests.writeDeploy(f.run,{commands:['./deploy.sh'],minutes:5,repo:f.repo});
  assert.throws(()=>segments.write(f.run,{segments:[{id:'S1',criteria:['A1','A2','B1']}]},['A1','A2','B1']),/smoke/);
  const scenario=id=>({scenarios:[{id,maxMinutes:1,criteria:[id==='a'?'A1':'A2'],endToEnd:true}]});
  assert.throws(()=>segments.validate({segments:[
    {id:'S1',criteria:['A1'],smoke:{...scenario('a'),handoffs:[{id:'orders',checker:'node a.cjs',samples:f.samples}]}},
    {id:'S2',criteria:['A2','B1'],smoke:{...scenario('b'),handoffs:[{id:'orders',checker:'node b.cjs',samples:f.samples}]}}]},['A1','A2','B1']),/一種交接物只登記一支檢查程式/,
  'the same check written on both sides is how WebRPA defects such as D-18 and D-88 began');
});

test('test-run.py --kind contract and segment-tests.cjs hash the same sample set the same way',t=>{
  const f=fixture(t);
  fs.mkdirSync(path.join(f.samples,'子資料夾'));
  fs.writeFileSync(path.join(f.samples,'子資料夾','單據.json'),'{"a":1}');fs.writeFileSync(path.join(f.samples,'B.json'),'b');fs.writeFileSync(path.join(f.samples,'a.json'),'a');
  const summary=read(contractTest(f,'hash'));
  assert.deepEqual([summary.kind,summary.exit,summary.commit,summary.dirty],['contract',0,f.first,false]);
  assert.equal(summary.samplesHash,tests.samplesHash([f.samples]));
  fs.writeFileSync(path.join(f.repo,'src/app.js'),'uncommitted\n');
  assert.equal(read(contractTest(f,'dirty')).dirty,true,'a test run on uncommitted changes is not a test of the commit');
});

test('a deploy passes its check only with the last deploy smoke-tested, the contract test on this commit and samples, and every blocking defect fixed inside it',t=>{
  const f=fixture(t);
  tests.writeDeploy(f.run,{commands:['./deploy.sh staging'],minutes:5,repo:f.repo});
  assert.equal(tests.deployCheck(f.run,{segment:'S1',commit:f.first}).ok,true,'nothing deployed, no samples and nothing blocking yet');
  smoke(f,f.first,[failLogin,{id:'order',outcome:'PASS',fromSample:true,evidence:['log:order']}]);
  const fix=f.commit('src/app.js','v2\n','fix D-1');
  let check=tests.deployCheck(f.run,{segment:'S1',commit:fix});
  assert.equal(check.ok,false);
  assert.ok(check.problems.some(problem=>/contractTest/.test(problem)),'samples exist, so the contract test is required');
  assert.ok(check.problems.some(problem=>/D-1[\s\S]*還沒有已採用的修正包/.test(problem)),'one deploy after every fix is what this check stops');
  adopt(f,'FIX-1','D-1',fix);
  const fixSummary=contractTest(f,'fix');
  check=tests.deployCheck(f.run,{segment:'S1',commit:fix,contractTest:fixSummary});
  assert.deepEqual(check.problems,[]);
  const next=f.commit('src/app.js','v3\n','next');
  check=tests.deployCheck(f.run,{segment:'S1',commit:next,contractTest:fixSummary});
  assert.ok(!check.problems.some(p=>/還沒登記短測/.test(p)),'preflight alone is not a deployment');
  fs.writeFileSync(path.join(f.run,'daemon-state.json'),JSON.stringify({deploys:[{at:new Date(Date.now()+1).toISOString()}]}));
  check=tests.deployCheck(f.run,{segment:'S1',commit:next,contractTest:fixSummary});
  assert.ok(check.problems.some(problem=>problem.includes(fix)&&/還沒登記短測/.test(problem)),'the version deployed last is smoke-tested before the next deploy');
  assert.ok(check.problems.some(problem=>/不是這次要部署的/.test(problem)),'a contract test of another commit does not count');
  smoke(f,fix,[{id:'login',outcome:'PASS',evidence:['log']},{id:'order',outcome:'PASS',evidence:['log']}],{startedAt:iso(1)});
  const nextSummary=contractTest(f,'next');
  assert.equal(tests.deployCheck(f.run,{segment:'S1',commit:next,contractTest:nextSummary}).ok,true);
  fs.writeFileSync(path.join(f.samples,'late.json'),'{"order":3}\n');
  assert.ok(tests.deployCheck(f.run,{segment:'S1',commit:next,contractTest:nextSummary}).problems.some(problem=>/樣本和目前存下的不一致/.test(problem)),
    'samples saved after the contract test were never checked');
  assert.equal(jsonl(path.join(f.run,'deploy-checks.jsonl')).length,7,'every check is recorded, passed or not');
});

test('a blocking defect fixed on another branch does not count, and one the supervisor deferred needs no fix',t=>{
  const f=fixture(t);
  tests.writeDeploy(f.run,{commands:['./deploy.sh'],minutes:5,repo:f.repo});
  smoke(f,f.first,[failLogin,{id:'order',outcome:'SKIPPED',blockedBy:'login'}]);
  git(f.repo,'checkout','-qb','side');
  const side=f.commit('src/fix.js','fix\n','fix on a side branch');
  git(f.repo,'checkout','-q','-');
  const main=f.commit('src/app.js','v2\n','main work');
  adopt(f,'FIX-1','D-1',side);
  const summary=contractTest(f,'main');
  assert.ok(tests.deployCheck(f.run,{segment:'S1',commit:main,contractTest:summary}).problems.some(problem=>/不在這次部署的提交/.test(problem)));
  tests.writeDeploy(f.run,{commands:['./deploy.sh'],minutes:5,repo:f.repo,deferred:[{defect:'D-1',reason:'登入另案處理，先驗下單'}]});
  assert.equal(tests.deployCheck(f.run,{segment:'S1',commit:main,contractTest:summary}).ok,true);
});

test('only a command the shell runs is a deploy, and one passing check lets one deploy through',t=>{
  const f=fixture(t);
  assert.equal(tests.deployHit(['echo "./deploy.sh staging"'],['./deploy.sh staging']),null,'text that only mentions it');
  assert.equal(tests.deployHit(['grep -n ./deploy.sh notes.md'],['./deploy.sh']),null,'another command\'s argument');
  assert.equal(tests.deployHit(['cd app','./deploy.sh  staging --fast'],['./deploy.sh staging']),'./deploy.sh staging');
  fs.appendFileSync(path.join(f.run,'deploy-checks.jsonl'),JSON.stringify({at:iso(70),segment:'S1',lane:'main',commit:f.first,ok:true,problems:[]})+'\n');
  const first={at:iso(5),command:'./deploy.sh'},second={at:iso(2),command:'./deploy.sh'};
  assert.deepEqual(tests.uncheckedDeploys(f.run,[first]),[],'a check no deploy used up lets the next one through, however old');
  assert.deepEqual(tests.uncheckedDeploys(f.run,[first,second]),[second],'a second deploy on the same check, as WebRPA deployed after every fix');
  tests.writeDeploy(f.run,{commands:['./deploy.sh'],minutes:5,repo:f.repo});
  assert.equal(tests.deployCheck(f.run,{segment:'S1',commit:f.first}).ok,true);
  const third={at:new Date(Date.now()+1000).toISOString(),command:'./deploy.sh'};
  assert.deepEqual(tests.uncheckedDeploys(f.run,[first,second,third]),[second]);
});

test('an unchecked smoke version, fixes left undeployed 30 minutes and a started segment\'s unbooked live test are raised; Jay hears of a slot once',async t=>{
  const f=fixture(t),binding=read(path.join(f.run,'binding.json')),kinds=snapshot=>tests.auditIssues(f.run,binding,snapshot).map(item=>item.kind+':'+item.affected.join(','));
  tests.writeDeploy(f.run,{commands:['./deploy.sh'],minutes:5,repo:f.repo});
  smoke(f,f.first,[{id:'login',outcome:'PASS',evidence:['log']},{id:'order',outcome:'PASS',evidence:['log']}]);
  assert.deepEqual(kinds({}),['smoke_ungated:S1'],'a smoke run on a version that never passed deploy-check');
  assert.equal(tests.deployCheck(f.run,{segment:'S1',commit:f.first,contractTest:contractTest(f,'first')}).ok,true);
  assert.deepEqual(kinds({}),[]);
  // That check was 40 minutes ago, before the failure and its fix below.
  const checks=path.join(f.run,'deploy-checks.jsonl');
  fs.writeFileSync(checks,jsonl(checks).map(row=>JSON.stringify({...row,at:iso(40)})).join('\n')+'\n');
  smoke(f,f.first,[failLogin,{id:'order',outcome:'PASS',fromSample:true,evidence:['log']}],{startedAt:iso(1)});
  const fix=f.commit('src/app.js','v2\n','fix D-1');
  adopt(f,'FIX-1','D-1',fix,10);
  assert.deepEqual(kinds({}),[],'adopted 10 minutes ago');
  const value=read(path.join(f.run,'dispatch.json'));value.packages.completed[0].collectedAt=iso(31);save(path.join(f.run,'dispatch.json'),value);
  assert.deepEqual(kinds({}),['deploy_due:S1']);
  assert.equal(tests.deployCheck(f.run,{segment:'S1',commit:fix,contractTest:contractTest(f,'fix')}).ok,true);
  assert.deepEqual(kinds({}),[]);
  const started={packages:{inFlight:[{id:'P-S2',segment:'S2'}]}};
  assert.deepEqual(kinds(started),['live_test_unscheduled:S2/scan']);
  assert.deepEqual(tests.auditIssues(f.run,{...binding,lane:'b'},started),[],'only the integrating lane books live tests');
  assert.throws(()=>tests.scheduleLiveTest(f.run,{segment:'S2',id:'scan',at:iso(-10)}),/quote/);
  tests.scheduleLiveTest(f.run,{segment:'S2',id:'scan',at:iso(-10),quote:'等一下十分鐘後可以'});
  assert.deepEqual(kinds(started),[]);
  const config=path.join(f.root,'notify.json');save(config,{stallNotifyThread:'veda-thread'});
  const old=process.env.LONG_TASK_NOTIFY_CONFIG;process.env.LONG_TASK_NOTIFY_CONFIG=config;
  t.after(()=>{if(old===undefined)delete process.env.LONG_TASK_NOTIFY_CONFIG;else process.env.LONG_TASK_NOTIFY_CONFIG=old;});
  const sent=[],state={},sendToThread=async(thread,body)=>{sent.push([thread,body]);};
  assert.equal(await tests.liveTestNotices(f.run,state,{title:'監督 QA',supervisorId:'sup',platform:'codex',sendToThread}),1);
  assert.equal(await tests.liveTestNotices(f.run,state,{title:'監督 QA',supervisorId:'sup',platform:'codex',sendToThread}),0,'one slot is told once');
  assert.equal(sent.length,1);assert.equal(sent[0][0],'veda-thread');assert.match(sent[0][1],/用手機掃描一張單據[\s\S]*codex:\/\/threads\/sup/);
});

test('an adopted fix package records the commit it delivered, its defects and the files it may change',t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v1290-collect-'))),run=path.join(root,'run'),state=path.join(root,'state'),wp=path.join(state,'wp');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(run);fs.mkdirSync(wp,{recursive:true});
  const source=path.join(root,'source');fs.writeFileSync(source,'criterion\n');
  save(path.join(run,'contract.json'),{goal:'fix',authorization:'isolated test',criteria:[{id:'A1',requirement:'r',source:'source:1',verify:'inspect'}],sources:[{path:source,sha256:sha(source)}]});
  save(path.join(run,'binding.json'),{platform:'codex',projectRoot:root,allowedRoots:[root,run],executorId:'executor-qa',supervisorId:'supervisor-qa',contractSha256:sha(path.join(run,'contract.json')),dispatchAudit:{enabled:true,snapshot:'dispatch.json'}});
  fs.writeFileSync(path.join(wp,'FIX-1.md'),'[工作包] id=FIX-1；依賴：無\n[狀態] {"list":"inFlight","handle":"agent:fix","baseline":{"minutes":20,"startedAt":"'+iso(10)+'","basis":"pace"}}\n'+
    '[驗收條目] A1\n[缺陷] D-1\n[可修改範圍]\nsrc/app.js\n[共用資源]\n無\n');
  const base=path.join(root,'base.json');save(base,{capacity:{verified:3,evidence:['platform:list_agents']},acceptance:{revision:'r1',items:[{id:'A1',status:'PENDING',evidence:['plan']}]}});
  const env={...process.env};delete env.CODEX_THREAD_ID;delete env.CODEX_SESSION_ID;
  const dispatch=(...args)=>execFileSync(process.execPath,[path.join(codex,'dispatch.cjs'),...args],{stdio:'pipe',encoding:'utf8',env});
  dispatch('from-wp',run,state,'--base',base,'--revision','p1');
  const report=path.join(root,'report.md');fs.writeFileSync(report,'D-1 fixed\n');
  const result=path.join(root,'result.json');
  save(result,{verdict:{kind:'adopt'},status:{list:'completed',handle:'agent:fix',evidence:[report]},acceptance:[]});
  assert.throws(()=>dispatch('collect',run,state,'FIX-1',result),error=>/commit/.test(error.stderr),'without the commit, deploy-check cannot find the fix');
  save(result,{verdict:{kind:'adopt'},commit:'abc1234',status:{list:'completed',handle:'agent:fix',evidence:[report]},acceptance:[]});
  dispatch('collect',run,state,'FIX-1',result);
  const item=read(path.join(run,'dispatch.json')).packages.completed[0];
  assert.deepEqual([item.defects,item.commit,item.editable],[['D-1'],'abc1234',['src/app.js']]);
  assert.ok(Date.parse(item.collectedAt)>Date.now()-60000,'collection time starts the 30 minutes of submission_due and deploy_due');
  assert.deepEqual(tests.fixPackages(run).map(row=>[row.id,row.defects,row.commit]),[['FIX-1',['D-1'],'abc1234']]);
});

test('a candidate change names its commits, and every case of a criterion whose files changed must be rerun',t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v1290-impact-'))),run=path.join(root,'run'),repo=path.join(root,'repo');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(run);fs.mkdirSync(repo);git(repo,'init','-q');
  const from=commit(repo,'src/a.js','a1\n','first');commit(repo,'src/b.js','b1\n','b');
  const before=git(repo,'rev-parse','HEAD'),to=commit(repo,'src/a.js','a2\n','change a');
  const source=path.join(run,'source.txt');fs.writeFileSync(source,'fixture');
  save(path.join(run,'contract.json'),{goal:'impact',authorization:'test',criteria:['A1','A2'].map(id=>({id,requirement:'r',source:'source:1',verify:'inspect'})),sources:[{path:source,sha256:sha(source)}]});
  const prompt=path.join(run,'executor-prompt.txt');fs.writeFileSync(prompt,'isolated');
  save(path.join(run,'binding.json'),{platform:'claude-code',executorId:'executor',executorDesktopId:'local_'+crypto.randomUUID(),projectRoot:run,allowedRoots:[run],
    contractSha256:sha(path.join(run,'contract.json')),promptSha256:sha(prompt),dispatchAudit:{enabled:true,snapshot:'dispatch.json'}});
  const done=(id,criterion,file)=>({id,acceptanceIds:[criterion],editable:[file],evidence:['wp:'+id],resultEvidence:['result:'+id],integrated:true});
  const snapshot={schemaVersion:1,executorId:'executor',planningRevision:'plan-1',activity:'working',capacity:{verified:0,evidence:['platform']},
    packages:{ready:[],inFlight:[],returned:[],blocked:[],completed:[done('P-A','A1','src/a.js'),done('P-B','A2','src/b.js')],recurringRework:[]},
    acceptance:{revision:'r1',items:[{id:'A1',status:'PENDING',evidence:['plan']},{id:'A2',status:'PENDING',evidence:['plan']}]}};
  const input=path.join(run,'input.json');
  const write=()=>{save(input,snapshot);execFileSync(process.execPath,[path.join(codex,'dispatch.cjs'),'write',run,input],{stdio:'pipe'});};
  const attempt=(index,id,caseId)=>{snapshot.acceptance.items[index].lastAttempt={id,caseId,revision:snapshot.acceptance.revision,outcome:'PASS',reason:'ok',evidence:['r:'+id],startedAt:iso(5),finishedAt:iso(4)};write();};
  attempt(0,'t1','Q1');attempt(1,'t2','Q2');
  snapshot.acceptance.revision='r2';
  const change={id:'change-1',fromRevision:'r1',toRevision:'r2',affectedCaseIds:[],requiredRegressionCaseIds:[],impactEvidence:['diff'],policyEvidence:['contract']};
  snapshot.acceptance.change=change;
  assert.throws(write,error=>/fromCommit/.test(error.stderr),'the mapping is no longer only checked for being written');
  snapshot.acceptance.change={...change,repo,fromCommit:from,toCommit:'0000000'};
  assert.throws(write,error=>/比對不出/.test(error.stderr));
  snapshot.acceptance.change={...change,repo,fromCommit:before,toCommit:to};
  assert.throws(write,error=>/Q1/.test(error.stderr)&&!/Q2/.test(error.stderr),'src/a.js changed, so A1\'s case reruns and A2\'s does not have to');
  snapshot.acceptance.change={...change,repo,fromCommit:before,toCommit:to,affectedCaseIds:['Q1']};
  write();
  assert.equal(history(run).filter(row=>row.kind==='change').length,1);
});

test('lanes saving different candidate revisions do not rewrite the shared acceptance history',t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v1290-history-'))),run=path.join(root,'run');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(run);
  const progress=revision=>({revision,items:['A1','A2'].map(id=>({id,status:'PENDING',evidence:['plan']}))});
  const laneA=path.join(run,'lane-a.json'),laneB=path.join(run,'lane-b.json');
  for(let round=0;round<5;round++)for(const [file,revision] of [[laneA,'r1'],[laneB,'r2']]){acceptance.record(run,progress(revision),file);save(file,{acceptance:progress(revision)});}
  assert.equal(history(run).filter(row=>row.kind==='status').length,4,'one status row per criterion and revision (WebRPA: 32,635 rows where 303 were enough)');
});

test('a criterion whose packages are all back 30 minutes and not submitted is raised, and only then',t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v1290-due-'))),run=path.join(root,'run');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(run);
  const snap=(packages,status='PENDING')=>({acceptance:{revision:'r',items:[{id:'A1',status,evidence:['x']}]},packages});
  const back=extra=>({id:'P1',acceptanceIds:['A1'],collectedAt:iso(31),...extra});
  assert.deepEqual(acceptance.submissionDue(run,snap({returned:[back()]})),['A1']);
  assert.deepEqual(acceptance.submissionDue(run,snap({returned:[back({collectedAt:iso(10)})]})),[],'not 30 minutes yet');
  assert.deepEqual(acceptance.submissionDue(run,snap({returned:[back({submittedAt:iso(5)})]})),['A1'],'package registration alone is not supervisor receipt');
  assert.deepEqual(acceptance.submissionDue(run,snap({returned:[back()],inFlight:[{id:'P2',acceptanceIds:['A1']}]})),[],'another package still covers it');
  assert.deepEqual(acceptance.submissionDue(run,snap({returned:[back({collectedAt:undefined})]})),[],'collected before v1.29.0, with no time to judge');
  assert.deepEqual(acceptance.submissionDue(run,snap({returned:[back()]},'PASS')),[]);
  save(path.join(run,'segments.json'),{schemaVersion:1,segments:[{id:'S1',criteria:['A1'],dependsOn:[]}]});
  fs.writeFileSync(path.join(run,'lane-handoffs.jsonl'),JSON.stringify({segment:'S1',at:iso(5)})+'\n');
  assert.deepEqual(acceptance.submissionDue(run,snap({returned:[back()]})),['A1'],'a lane handoff is not supervisor receipt');
});

