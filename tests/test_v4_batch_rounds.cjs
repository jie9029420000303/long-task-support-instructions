'use strict';
// Two rounds that both deploy, driven through the CLI entry points the two skill adapters use, in a local sandbox only.
// A version that reached its target must have its smoke run recorded before another candidate replaces it (deploy-check),
// and freezing the retest batch seals the batch that version was tested in. Before this file, nothing ran both steps in
// one task, and the deployed version's run could not be recorded once its batch was sealed: the next candidate could
// never deploy (r3_batch_deploy finding 1). The same rounds keep every original in its own batch (findings 4 and 5) and
// let a revision move to another delivery target (finding 7).
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const repoRoot=path.resolve(__dirname,'..');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const save=(file,x)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof x==='string'?x:JSON.stringify(x));return file;};
const lines=file=>fs.existsSync(file)?fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)):[];
// One segment: v feeds a; w and i stand alone. i is the only question of criterion B.
const IDS=['v','a','w','i'],DEPS={v:[],a:['v'],w:[],i:[]},CRITERION={v:'A',a:'A',w:'A',i:'B'};
const GIT=['-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false','-c','init.defaultBranch=main'];
const ADAPTER=deployment=>String.raw`#!/usr/bin/env node
'use strict';
// Local test target: installs the built archive in this folder and reads back what is installed.
const fs=require('node:fs'),crypto=require('node:crypto');
const x=JSON.parse(fs.readFileSync(0,'utf8')),phase=process.argv[2];
const out={challenge:x.challenge,target:x.target,environment:x.environment,ok:true};
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
if(phase==='build'){fs.copyFileSync(x.sourceArchive,x.artifact);out.commit=x.commit;}
else if(phase==='deploy'){
  require(${JSON.stringify(deployment)}).claim(x);
  fs.writeFileSync('installed.tar',fs.readFileSync(x.artifact));fs.writeFileSync('installed.commit',x.commit);fs.writeFileSync('installed.attempt',x.attemptId);
}else if(phase==='readback'){
  out.status=fs.existsSync('installed.attempt')&&fs.readFileSync('installed.attempt','utf8')===x.attemptId?'success':'not_started';
  out.attemptId=x.attemptId;
  if(out.status==='success')Object.assign(out,{commit:fs.readFileSync('installed.commit','utf8'),artifactSha256:sha('installed.tar')});
}
console.log(JSON.stringify(out));
`;
function fixture(t,platform,{deploy=false}={}){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lt-batch-rounds-'))),run=path.join(root,'run'),home=path.join(root,'home');
  fs.mkdirSync(run);fs.mkdirSync(home);
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const scripts=path.join(repoRoot,platform==='codex'?'codex/.agents':'claude-code/.claude','skills/long-task-supervisor/scripts');
  const actor=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
  const env={...process.env,LONG_TASK_HOME:home,LONG_TASK_TELEMETRY_DIR:path.join(root,'archive')};
  for(const key of ['CODEX_THREAD_ID','CODEX_SESSION_ID','CODEX_TURN_ID','CLAUDE_SESSION_ID'])delete env[key];
  const repo=path.join(root,'repo'),gitEnv={PATH:process.env.PATH,HOME:home};
  execFileSync('git',[...GIT,'init','-q',repo],{env:gitEnv});
  const git=(...args)=>execFileSync('git',[...GIT,'-C',repo,...args],{encoding:'utf8',env:gitEnv}).trim();
  const [C1,C2]=['v1 bug-D1\n','v2 fixed-D1\n'].map((body,i)=>{fs.writeFileSync(path.join(repo,'app.txt'),body);git('add','-A');git('commit','-q','-m','v'+(i+1));return git('rev-parse','HEAD');});
  save(path.join(run,'binding.json'),{platform,workflowVersion:11,workflowRevision:4,executorId:'exec',supervisorId:'sup',allowedRoots:[root],projectRoot:repo});
  save(path.join(run,'contract.json'),{goal:'two rounds in a local sandbox',criteria:['A','B','C'].map(id=>({id,requirement:id+' works'}))});
  save(path.join(run,'segments.json'),{segments:[
    {id:'ENV',criteria:['A','B'],dependsOn:[],smoke:{scenarios:IDS.map(id=>({id,criteria:[CRITERION[id]],dependsOn:DEPS[id],endToEnd:id!=='v',maxMinutes:1})),handoffs:[]}},
    {id:'OTHER',criteria:['C'],dependsOn:[],smoke:{scenarios:[{id:'o',criteria:['C'],dependsOn:[],endToEnd:true,maxMinutes:1}],handoffs:[]}}]});
  const target=path.join(root,'target');
  if(deploy){
    const adapter=save(path.join(target,'entry.cjs'),ADAPTER(path.join(scripts,'deployment.cjs')));fs.chmodSync(adapter,0o700);
    const authorization=save(path.join(root,'auth-T.json'),{target:'T',environment:'sandbox',lane:'main',timeoutMs:20000,commits:[C1,C2],evidence:'local sandbox only'});
    require(path.join(scripts,'segment-tests.cjs')).writeDeploy(run,{commands:['bash ./release.sh'],minutes:1,repo,
      targets:[{target:'T',environment:'sandbox',lane:'main',adapter,authorization,dependencies:'none',parameters:'tar',buildEnvironment:'node'}]});
  }
  let seq=0;
  function cli(script,op,data,who=['freeze','exception'].includes(op)?'sup':'exec'){
    const input=save(path.join(root,'in',String(++seq).padStart(3,'0')+'.json'),data);
    const r=spawnSync(process.execPath,[path.join(scripts,script+'.cjs'),op,run,input],{env:{...env,[actor]:who},encoding:'utf8',timeout:60000});
    let out=null;try{out=JSON.parse(r.stdout);}catch{}
    return {code:r.status,out,err:(r.stderr||'').trim()};
  }
  const ok=(r,label)=>{assert.equal(r.code,0,label+': '+r.err+JSON.stringify(r.out?.problems||''));return r.out;};
  const refused=(r,pattern,label)=>{
    assert.equal(r.code,1,label+' should be refused: '+JSON.stringify(r.out));
    assert.match(r.err||(r.out?.problems||[]).join(' '),pattern,label);
  };
  const evidence=(batchId,id)=>path.join(root,'evidence',batchId+'-'+id+'.json');
  const cases=(batchId,where=id=>evidence(batchId,id))=>IDS.map(id=>({id,feature:id==='i'?'report':'login',criteria:[CRITERION[id]],dependsOn:DEPS[id],expected:'ok',evidence:where(id)}));
  const freeze=(batchId,commit,extra={},who)=>cli('test-batch','freeze',{batchId,segment:'ENV',target:'T',environment:'sandbox',commit,cases:cases(batchId),...extra},who);
  const revision=(batchId,previousBatchId,commit,impact,extra={})=>{
    const reason=extra.reason||'retest after repair';
    const receipt=save(path.join(root,'rev-'+batchId+'.json'),{previousBatchId,batchId,commit,impact,reason});
    return freeze(batchId,commit,{previousBatchId,impact,reason,receipt,...extra});
  };
  const answer=(batchId,commit,id,outcome,extra={})=>{
    const file=evidence(batchId,id);
    save(file,{id,commit,batchId,outcome,...(extra.defect?{defect:extra.defect}:{}),observedAt:new Date().toISOString()});
    return cli('test-batch','result',{batchId,id,commit,environment:'sandbox',evidence:file,outcome,...extra});
  };
  const failV={defect:'D1',failureReview:{cause:'login reads the wrong field',reproduce:'rerun v',checkedBy:'exec',impact:['v','a']}};
  const skipA={blockedBy:'v',reason:'login output missing and no sample registered',next:'retest after D1 is fixed'};
  const adopt=commit=>save(path.join(run,'dispatch.json'),{packages:{completed:[{id:'FIX-D1',segment:'ENV',defects:['D1'],commit,collectedAt:new Date().toISOString(),acceptanceIds:['A']}]}});
  const batches=()=>JSON.parse(fs.readFileSync(path.join(run,'test-batches.json'),'utf8')).batches;
  const batch=id=>batches().find(b=>b.batchId===id);
  // The run reports each listed question with the batch's own result and original.
  const record=(batchId,commit,startedAt,ids)=>cli('segment-tests','record',{segment:'ENV',batchId,commit,startedAt,finishedAt:new Date().toISOString(),
    scenarios:ids.map(id=>{const r=batch(batchId).results.find(x=>x.id===id);
      return {id,outcome:r?.outcome==='BLOCKED'?'SKIPPED':r?.outcome||'PASS',...(r?.defect?{defect:r.defect}:{}),...(r?.blockedBy?{blockedBy:r.blockedBy}:{}),evidence:[r?r.proof.path:evidence(batchId,id)]};})});
  const build=(batchId,commit)=>ok(cli('segment-tests','build',{batchId,segment:'ENV',target:'T',commit}),'build '+batchId);
  const check=(batchId,commit,buildId)=>cli('segment-tests','deploy-check',{batchId,segment:'ENV',target:'T',commit,buildId});
  const installed=()=>fs.readFileSync(path.join(target,'installed.commit'),'utf8');
  const ship=(batchId,commit)=>{
    const permit=ok(check(batchId,commit,build(batchId,commit).buildId),'deploy-check '+batchId);
    assert.equal(ok(cli('segment-tests','deploy',{checkId:permit.checkId}),'deploy '+batchId).kind,'deploy_success');
    assert.equal(installed(),commit,'the target reads back the deployed commit');
  };
  const smokeRuns=()=>lines(path.join(run,'smoke-runs.jsonl'));
  const events=()=>lines(path.join(run,'deployment-events.jsonl'));
  const api=name=>require(path.join(scripts,name+'.cjs'));
  return {root,run,C1,C2,cli,ok,refused,evidence,cases,freeze,revision,answer,failV,skipA,adopt,batches,batch,record,build,check,ship,installed,smokeRuns,events,api};
}
for(const platform of ['codex','claude-code']){
  // Necessary early repairs are allowed (test-batch.md), and a deployed version still owes its smoke run. Both rules
  // must join up: otherwise the repaired candidate can never reach the target, and the question still being tested when
  // the repair started must neither be reported as run nor block the record.
  test(platform+' / an early repair: the deployed version records its run on the sealed batch, the open question moves on, and the repair deploys and reads back',t=>{
    const f=fixture(t,platform,{deploy:true}),{C1,C2,ok,refused}=f;
    ok(f.freeze('B1',C1),'freeze B1');
    f.ship('B1',C1);
    const startedAt=new Date().toISOString();
    ok(f.answer('B1',C1,'v','FAIL',f.failV),'v fails with D1');
    ok(f.answer('B1',C1,'a','SKIPPED',f.skipA),'a has no input');
    ok(f.answer('B1',C1,'i','PASS'),'i passes');
    const e={batchId:'B1',commit:C1,exceptionId:'unblock-D1',kind:'blocking',defect:'D1',scope:['v','a'],reason:'a cannot run without login output',owner:'ENV',next:'fix D1, retest v and a'};
    const receipt=save(path.join(f.root,'ruling-D1.json'),e);
    // The mainline hears who grants an exception and what to hand over, in words that match what it tried to do.
    refused(f.cli('test-batch','exception',{...e,receipt},'exec'),/例外要由監督登記.*失敗原件、受影響題號、理由與下一步交給監督/,'mainline exception');
    ok(f.cli('test-batch','exception',{...e,receipt}),'supervisor rules D1 blocking');
    f.adopt(C2);
    const b2=ok(f.revision('B2','B1',C2,['v','a'],{reason:'unblock D1',defects:['D1']}),'freeze B2 for the early repair');
    assert.deepEqual([...b2.pending].sort(),['a','v','w'],'v and a retest, the open w moves on, the unaffected i keeps its real pass');
    assert.equal(f.batch('B1').successor,'B2');
    const b=f.build('B2',C2);
    // deploy-check still requires the deployed version's run: a version that touched the target stays on record.
    refused(f.check('B2',C2,b.buildId),/還沒登記短測/,'deploy before the C1 run is recorded');
    refused(f.answer('B1',C1,'w','PASS'),/批次 B1 已由 B2 接續並封存.*請在 B2 登記/,'answer on the sealed batch');
    refused(f.record('B1',C1,startedAt,['v','a','i','w']),/情境 w 在批次 B1 沒有定案的結果.*已轉入 B2/,'a question nobody ran in B1 cannot be reported');
    // The sealed batch's originals are still checked byte for byte.
    const original=fs.readFileSync(f.evidence('B1','v'));
    fs.writeFileSync(f.evidence('B1','v'),'rewritten later');
    refused(f.record('B1',C1,startedAt,['v','a','i']),/原件有變動/,'record with a changed original');
    fs.writeFileSync(f.evidence('B1','v'),original);
    const r=ok(f.record('B1',C1,startedAt,['v','a','i']),'record the C1 run on sealed B1');
    assert.deepEqual([r.carried,r.carriedTo,r.chainComplete],[['w'],'B2',false]);
    assert.deepEqual(r.blocking,[{scenario:'v',defect:'D1'}]);
    const row=f.smokeRuns().at(-1),w=row.scenarios.find(s=>s.id==='w');
    assert.equal(row.batchId,'B1');
    assert.deepEqual(w,{id:'w',outcome:'SKIPPED',carriedTo:'B2',real:false,evidence:[]},'the record says where w went and never counts it as run');
    assert.equal(row.scenarios.find(s=>s.id==='i').real,true);
    assert.ok(lines(path.join(f.run,'acceptance-history.jsonl')).some(h=>h.criterionId==='A'&&h.outcome==='FAIL'&&h.scenario==='v'),'the smoke failure still counts against its criterion');
    const permit=ok(f.check('B2',C2,b.buildId),'deploy-check after the C1 run is recorded');
    assert.equal(ok(f.cli('segment-tests','deploy',{checkId:permit.checkId}),'deploy C2').kind,'deploy_success');
    assert.equal(f.installed(),C2);
    const last=f.events().findLast(x=>x.kind==='deploy_success');
    assert.deepEqual([last.commit,last.batchId],[C2,'B2']);
    const startedAgain=new Date().toISOString();
    const v=ok(f.answer('B2',C2,'v','PASS'),'v passes on C2');
    ok(f.answer('B2',C2,'a','PASS',{inputs:[{id:'v',sha256:v.sha256}]}),'a passes on the real v output');
    const done=ok(f.answer('B2',C2,'w','PASS'),'w answered in B2');
    assert.deepEqual([done.collected,done.chainComplete],[true,true]);
    assert.equal(ok(f.record('B2',C2,startedAgain,['v','a','w','i']),'record the C2 run').chainComplete,true);
    f.api('test-batch').guard(f.run,'accept',{criteria:['A','B'],commit:C2});
    f.api('deployment').guardDelivery(f.run,{segment:'ENV',commit:C2,criteria:['A','B']});
  });
  // The ordinary order with the supervisor first: the round is collected, and the retest batch is frozen before the
  // mainline records the deployed version's run. That order must not strand the next candidate either.
  test(platform+' / the supervisor freezes the retest first: the deployed round still records its run and the next candidate deploys',t=>{
    const f=fixture(t,platform,{deploy:true}),{C1,C2,ok,refused}=f;
    ok(f.freeze('B1',C1),'freeze B1');
    f.ship('B1',C1);
    const startedAt=new Date().toISOString();
    ok(f.answer('B1',C1,'v','FAIL',f.failV),'v fails');
    ok(f.answer('B1',C1,'a','SKIPPED',f.skipA),'a has no input');
    ok(f.answer('B1',C1,'w','PASS'),'w passes');
    assert.equal(ok(f.answer('B1',C1,'i','PASS'),'i passes').collected,true);
    f.adopt(C2);
    assert.deepEqual([...ok(f.revision('B2','B1',C2,['v','a']),'freeze B2 first').pending].sort(),['a','v']);
    const b=f.build('B2',C2);
    refused(f.check('B2',C2,b.buildId),/還沒登記短測/,'deploy before the C1 run is recorded');
    const r=ok(f.record('B1',C1,startedAt,['v','a','w','i']),'record the C1 run on sealed B1');
    assert.equal(r.carried,undefined,'a collected round moves nothing on');
    assert.ok(f.smokeRuns().at(-1).scenarios.every(s=>!s.carriedTo));
    const permit=ok(f.check('B2',C2,b.buildId),'deploy-check after the record');
    assert.equal(ok(f.cli('segment-tests','deploy',{checkId:permit.checkId}),'deploy C2').kind,'deploy_success');
    assert.equal(f.installed(),C2);
  });
  // An original stands for one question of one batch. A retest written over a recorded failure would erase it, and a
  // batch answering with another batch's file would claim a run it never made. Sealed batches count, and so does the
  // same file under another spelling of its folder.
  test(platform+' / an original belongs to one batch: a retest cannot take over a recorded failure, and no other batch can answer with it',t=>{
    const f=fixture(t,platform),{C1,C2,ok,refused}=f;
    ok(f.freeze('B1',C1),'freeze B1');
    ok(f.answer('B1',C1,'v','FAIL',f.failV),'v fails');
    ok(f.answer('B1',C1,'a','SKIPPED',f.skipA),'a has no input');
    ok(f.answer('B1',C1,'w','PASS'),'w passes');
    ok(f.answer('B1',C1,'i','PASS'),'i passes');
    const failed=sha(f.evidence('B1','v'));
    f.adopt(C2);
    refused(f.revision('B2','B1',C2,['v','a'],{cases:f.cases('B2',id=>f.evidence('B1',id))}),/題 v 的原件位置 .* 已由批次 B1 題 v 使用/,'retest on the original paths');
    assert.equal(sha(f.evidence('B1','v')),failed,'the recorded failure is untouched');
    assert.equal(f.batches().length,1);
    refused(f.revision('B2','B1',C2,['v','a'],{cases:f.cases('B2').map(c=>c.id==='i'?{...c,evidence:f.evidence('B2','v')}:c)}),/已由批次 B2 題 v 使用/,'two questions of one batch sharing a file');
    // With paths of its own, a revision still needs its own receipt. A request reusing old paths now stops at the paths
    // first, so this is where the receipt check stays exercised.
    const unrelated=save(path.join(f.root,'rev-other.json'),{previousBatchId:'B1',batchId:'B9',commit:C2,impact:['v','a'],reason:'retest after repair'});
    refused(f.freeze('B2',C2,{previousBatchId:'B1',impact:['v','a'],reason:'retest after repair',receipt:unrelated}),/改版回執須核對批次、候選與影響題目/,'a receipt written for another revision');
    ok(f.revision('B2','B1',C2,['v','a']),'the retest with its own paths');
    const other=(batchId,file,extra={})=>f.cli('test-batch','freeze',{batchId,segment:'OTHER',target:'T2',environment:'sandbox',commit:C1,
      cases:[{id:'o',feature:'other',criteria:['C'],dependsOn:[],expected:'ok',evidence:file}],...extra});
    refused(other('X',f.evidence('B1','i')),/已由批次 B1 題 i 使用/,'another segment on a sealed batch original');
    fs.mkdirSync(path.join(f.root,'real'));fs.symlinkSync(path.join(f.root,'real'),path.join(f.root,'alias'));
    ok(other('X',path.join(f.root,'alias','o.json')),'a path not written yet');
    const receipt=save(path.join(f.root,'rev-X2.json'),{previousBatchId:'X',batchId:'X2',commit:C1,impact:[],reason:'rerun'});
    refused(other('X2',path.join(f.root,'real','o.json'),{previousBatchId:'X',impact:[],reason:'rerun',receipt}),/已由批次 X 題 o 使用/,'the same file through the real folder name');
  });
  // test-batch.md splits batches by delivery target. A revision may move a segment to another target, and nothing
  // measured on the old target says anything about the new one, so every question runs again. A second open batch for
  // the same feature set stays refused, and its refusal names the way forward. A question answered two ways stays
  // unsettled in the sealed round.
  test(platform+' / a revision moves to another target and retests everything, and the sealed round still records its run',t=>{
    const f=fixture(t,platform),{C1,ok,refused}=f;
    refused(f.freeze('B1',C1,{},'exec'),/測試批次要由監督凍結/,'mainline freeze');
    const frozen=ok(f.freeze('B1',C1),'freeze B1');
    const v=ok(f.answer('B1',C1,'v','PASS'),'v passes');
    ok(f.answer('B1',C1,'a','PASS',{inputs:[{id:'v',sha256:v.sha256}]}),'a passes');
    ok(f.answer('B1',C1,'w','PASS'),'w passes');
    ok(f.answer('B1',C1,'i','PASS'),'i passes');
    refused(f.cli('test-batch','result',{batchId:'B1',id:'w',commit:C1,environment:'sandbox',evidence:f.evidence('B1','w'),outcome:'FAIL',defect:'D9'}),/衝突/,'w answered a second way');
    refused(f.freeze('B2',C1,{target:'T2'}),/以修訂凍結，previousBatchId 填 B1.*換交付目標時全部題目重測/,'a parallel batch for another target');
    const moved=ok(f.revision('B3','B1',C1,[],{target:'T2',reason:'deliver to T2'}),'a revision to T2');
    assert.deepEqual([...moved.pending].sort(),['a','i','v','w']);
    assert.deepEqual([f.batch('B3').results.length,f.batch('B1').successor],[0,'B3']);
    // The sealed round's run is history: a later contract wording no longer blocks recording it.
    const contract=path.join(f.run,'contract.json');
    save(contract,{...JSON.parse(fs.readFileSync(contract,'utf8')),criteria:['A','B','C'].map(id=>({id,requirement:id+' works, reworded'}))});
    refused(f.record('B1',C1,frozen.at,['v','a','i','w']),/情境 w .*已轉入 B3/,'the question answered two ways');
    const r=ok(f.record('B1',C1,frozen.at,['v','a','i']),'record the T run on sealed B1');
    assert.deepEqual([r.carried,r.carriedTo,r.chainComplete],[['w'],'B3',false]);
  });
}
