'use strict';
// Offline contracts. Drive the same files and processes the two skill adapters use.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync,spawn}=require('node:child_process'),crypto=require('node:crypto');
const env={...process.env};
for(const k of ['CODEX_THREAD_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID'])delete env[k];
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const save=(file,x)=>{fs.writeFileSync(file,JSON.stringify(x));return file;};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const scripts=['codex/.agents','claude-code/.claude'].map(s=>path.resolve(__dirname,'..',s,'skills/long-task-supervisor/scripts'));
function fixture(t,script,{samples=false}={}){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'batch-'))),at=f=>path.join(root,f);
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const ids=['version','access','ready','independent'];
  const cases=ids.map((id,i)=>({id,criteria:[i===3?'B':'A'],feature:i===3?'side':'flow',dependsOn:i===1||i===2?[ids[i-1]]:[],expected:'ok',evidence:at(id+'.json')}));
  const platform=script.includes('.agents')?'codex':'claude-code';
  const actor=op=>({...env,LONG_TASK_TELEMETRY_DIR:at('archive'),[platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID']:['freeze','exception'].includes(op)?'sup':'exec'});
  save(at('binding.json'),{platform,supervisorId:'sup',executorId:'exec',workflowRevision:4,allowedRoots:[root]});
  save(at('contract.json'),{criteria:['A','B','C'].map(id=>({id}))});
  fs.mkdirSync(at('samples'));
  const handoffs=samples?[{id:'token',checker:'check-token',samples:at('samples')}]:[];
  save(at('segments.json'),{segments:[{id:'ENV',criteria:['A','B'],smoke:{scenarios:cases.map(c=>({...c,endToEnd:c.id==='ready',maxMinutes:1})),handoffs}},{id:'OTHER',criteria:['C']}]});
  const plan={segment:'ENV',target:'local',batchId:'round1',commit:'abc',environment:'stage',cases};
  if(samples){
    const file=save(at('samples/token.json'),{ok:true});
    const s={from:'version',to:'access',sourceRun:'earlier',handoff:'token',purpose:'read',format:'json',reason:'isolate input'};
    const receipt=save(at('checker.json'),{...s,commit:'abc',environment:'stage',checker:'check-token',exit:0,redacted:true,isolated:true,sideEffects:false,sha256:sha(fs.readFileSync(file))});
    plan.samples=[{...s,file,receipt}];
  }
  const api=require(path.join(script,'test-batch.cjs'));
  const args=(op,x)=>[path.join(script,op==='record'?'segment-tests.cjs':'test-batch.cjs'),op,root,save(at(crypto.randomUUID()+'.json'),x)];
  function cli(op,x,error){
    const r=spawnSync(process.execPath,args(op,x),{env:actor(op),timeout:10000,encoding:'utf8'});
    if(error){assert.equal(r.status,1,r.stdout);assert.match(r.stderr,error);return;}
    assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
  }
  function answer(i,outcome='PASS',extra={},b=plan){
    const c=b.cases[i],r={batchId:b.batchId,id:c.id,commit:b.commit,environment:b.environment,evidence:c.evidence,outcome,...extra};
    save(c.evidence,{id:r.id,commit:r.commit,outcome});
    return r;
  }
  const adopt=(...defects)=>save(at('dispatch.json'),{packages:{completed:[{id:'repair',defects,commit:'def',collectedAt:new Date().toISOString()}]}});
  const revise=()=>({...plan,batchId:'round2',commit:'def',previousBatchId:'round1',impact:['version'],reason:'repair version',receipt:save(at('review.json'),{batchId:'round2',previousBatchId:'round1',commit:'def',impact:['version'],reason:'repair version'}),samples:[],cases:cases.map(c=>({...c,evidence:at(c.id+'-v2.json')}))});
  const guard=(action,x={})=>api.guard(root,action,{segment:'ENV',criteria:['A'],commit:'abc',...x});
  const state=()=>read(at('test-batches.json')).batches;
  return {root,actor,at,args,api,plan,cli,answer,adopt,revise,guard,state};
}
test('the batch adapter is identical on the two platforms',()=>assert.deepEqual(...scripts.map(d=>fs.readFileSync(path.join(d,'test-batch.cjs')))));
for(const side of scripts){
  const suite=side.includes('.agents')?'Codex':'Claude Code';
  test(suite+' / V9 version → sample access → ready never proves a real chain, a different branch stays usable',t=>{
    const {plan,cli,answer,guard,adopt,revise,state,at}=fixture(t,side,{samples:true});
    const sample=plan.samples[0],receipt=read(sample.receipt);
    save(sample.receipt,{...receipt,commit:'old'});
    cli('freeze',plan,/樣本過期/);
    save(sample.receipt,receipt);
    cli('freeze',{...plan,cases:plan.cases.slice(0,3)},/條文缺題/);
    cli('freeze',{...plan,cases:plan.cases.filter(c=>c.id!=='ready')},/短測漏題/);
    const startedAt=cli('freeze',plan).at;
    const fail=answer(0,'FAIL',{defect:'broken'});
    cli('result',fail);
    assert.throws(()=>guard('fix',{defects:['broken']}),/收齊/);
    assert.throws(()=>guard('candidate',{commit:'def'}),/收齊/);
    cli('result',answer(1,'SKIPPED',{blockedBy:'version',reason:'missing',next:'retry'}),/適用樣本/);
    const input={id:'version',fromSample:true,sourceRun:'earlier',sha256:receipt.sha256};
    cli('result',answer(1,'PASS',{inputs:[input]}),/隔離/);
    const local=cli('result',answer(1,'PASS',{inputs:[input],isolated:true,sideEffects:false}));
    const forward={inputs:[{id:'access',sha256:local.sha256}],isolated:true,sideEffects:false};
    const downstream=cli('result',answer(2,'PASS',forward));
    assert.equal(downstream.real,false);
    assert.deepEqual(downstream.sampleSources,[receipt.sha256]);
    const all=cli('result',answer(3));
    assert.equal(all.collected,true);
    assert.deepEqual(all.retry,['version','access','ready']);
    guard('accept',{criteria:['B']});
    assert.throws(()=>guard('accept'),/補驗/);
    save(at('samples/current.json'),{isolated:true});
    const record={segment:'ENV',commit:'abc',batchId:'round1',startedAt,finishedAt:new Date().toISOString(),samples:[at('samples')],
      scenarios:plan.cases.map((c,i)=>({id:c.id,outcome:i?'PASS':'FAIL',evidence:[c.evidence],...(!i?{defect:'broken'}:i===1?{fromSample:true}:{})}))};
    assert.equal(cli('record',record).chainComplete,false);
    assert.equal(cli('record',record).duplicate,true);
    assert.equal(fs.readFileSync(at('acceptance-history.jsonl'),'utf8').trim().split('\n').length,1);
    guard('fix',{defects:['broken']});
    const next=revise();
    cli('freeze',next,/修正/);
    adopt('broken');
    cli('freeze',{...next,cases:next.cases.slice(1)},/跨題輸入|漏題/);
    assert.deepEqual(cli('freeze',next).pending,['version','access','ready']);
    const real=cli('result',answer(0,'PASS',{},next));
    const login=cli('result',answer(1,'PASS',{inputs:[{id:'version',sha256:real.sha256}]},next));
    const ready=cli('result',answer(2,'PASS',{inputs:[{id:'access',sha256:login.sha256}]},next));
    assert.equal(ready.chainComplete,true);
    assert.equal(state()[1].results.find(r=>r.id==='independent').reusedFrom,'round1');
    guard('accept',{commit:'def'});
    assert.throws(()=>guard('accept'),/同版/);
  });
  test(suite+' / only a real obstruction permits a narrow repair, remaining work survives',t=>{
    const {plan,cli,answer,guard,at,revise,adopt}=fixture(t,side);
    cli('freeze',plan);
    const e={batchId:'round1',exceptionId:'unlock',owner:'agent',scope:['version','access'],kind:'blocking',defect:'D',next:'retry',reason:'input missing',receipt:save(at('decision'),{scope:'D'}),commit:'abc'};
    cli('result',answer(0,'FAIL',{defect:'D'}));
    save(e.receipt,e);cli('exception',e,/未能接測/);
    cli('result',answer(1,'SKIPPED',{reason:'no input',next:'verify',blockedBy:'version'}));
    cli('exception',e);
    guard('fix',{defects:['D']});
    assert.throws(()=>guard('fix',{defects:['D','other']}),/已核實/);
    assert.throws(()=>guard('edit'),/未通過/);
    adopt('D');
    const next=revise();
    cli('freeze',next,/收齊/);
    assert.equal(cli('freeze',{...next,defects:['D']}).pending.length,4);
  });
  test(suite+' / safety evidence only suspends its actual scope, it cannot grant a general repair',t=>{
    const {plan,cli,answer,guard,at}=fixture(t,side);
    cli('freeze',plan);
    const stop={batchId:'round1',exceptionId:'stop',owner:'agent',scope:['access'],kind:'safety_stop',next:'retry',reason:'shared DB',receipt:save(at('decision'),{scope:'access'}),commit:'abc'};
    save(stop.receipt,{...stop,kind:'ordinary'});cli('exception',{...stop,kind:'ordinary'},/僅限/);save(stop.receipt,stop);
    cli('exception',stop);
    cli('result',answer(0,'FAIL',{defect:'D'}));
    const exception={exceptionId:'stop',reason:'unsafe',next:'resume'};
    cli('result',answer(1,'BLOCKED',exception));
    cli('result',answer(3,'BLOCKED',exception),/未經核准/);
    assert.throws(()=>guard('fix',{defects:['D']}),/收齊/);
  });
  test(suite+' / concurrent retries, missing originals and conflicting answers',async t=>{
    const {plan,actor,cli,answer,args,state,at,guard}=fixture(t,side);
    cli('freeze',plan);
    cli('result',{id:'version',batchId:'round1',commit:'abc',environment:'stage',outcome:'PASS',evidence:at('version.json')},/缺少可讀/);
    const first=answer(0);
    const output=await Promise.all([first,first,answer(3)].map(x=>new Promise((resolve,reject)=>{
      const child=spawn(process.execPath,args('result',x),{env:actor('result'),timeout:10000});let stdout='',stderr='';
      child.stdout.on('data',s=>stdout+=s);child.stderr.on('data',s=>stderr+=s);
      child.on('exit',code=>code?reject(Error(stderr)):resolve(JSON.parse(stdout)));
    })));
    assert.equal(output.filter(r=>r.duplicate).length,1);
    assert.equal(state()[0].results.length,2);
    cli('result',{...first,outcome:'FAIL',defect:'different'},/衝突/);
    assert.equal(state()[0].conflicts.length,1);
    assert.throws(()=>guard('accept'),/衝突/);
    fs.writeFileSync(first.evidence,'changed');
    assert.throws(()=>guard('accept'),/變動/);
  });
}
