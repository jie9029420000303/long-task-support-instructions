'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path'), crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');

for(const [platform,adapter] of [['codex','codex/.agents'],['claude','claude-code/.claude']]){
  test(platform+' only adopts GLM after separate, revision-matched independent verification', t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'glm-collect-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const run=path.join(root,'run'), wp=path.join(root,'wp'), evidence=path.join(root,'verification.log');
    fs.mkdirSync(run);
    fs.mkdirSync(wp);
    fs.writeFileSync(evidence,'Executed the acceptance cases against the pinned revision.\n');
    const write=(dir,name,data)=>{const file=path.join(dir,name);fs.writeFileSync(file,JSON.stringify(data));return file;};
    const contract=write(run,'contract.json',{goal:'Verify GLM delivery',authorization:'Isolated test',
      criteria:[{id:'A1',requirement:'Expected behavior',verify:'Independent test',source:'verification.log:1'}],
      sources:[{path:evidence,sha256:crypto.createHash('sha256').update(fs.readFileSync(evidence)).digest('hex')}]});
    write(run,'binding.json',{platform,supervisorId:'supervisor-qa',executorId:'executor-qa',executorLog:path.join(root,'executor.jsonl'),projectRoot:root,allowedRoots:[root],
      contractSha256:crypto.createHash('sha256').update(fs.readFileSync(contract)).digest('hex'),dispatchAudit:{enabled:true}});
    const script=path.resolve(__dirname,'../',adapter,'skills/long-task-supervisor/scripts/dispatch.cjs');
    const cli=(...args)=>spawnSync(process.execPath,[script,args[0],run,root,...args.slice(1)],{
      encoding:'utf8',env:{...process.env,CODEX_THREAD_ID:'executor-qa',CODEX_SESSION_ID:'executor-qa',CLAUDE_SESSION_ID:'executor-qa'}});
    const ok=(...args)=>{const result=cli(...args);assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);};
    const pack=(id,state,criterion='')=>{const file=path.join(wp,id+'.md');
      fs.writeFileSync(file,'[工作包] id='+id+'\n[狀態] '+JSON.stringify(state)+'\n[驗收條目] '+criterion+'\n');return file;};
    const file=pack('FIX',{list:'inFlight',handle:'agent:original',model:'openrouter/z-ai-glm-5.3-flash'},'A1');
    const base=write(root,'base.json',{capacity:{verified:3,evidence:['platform']},
      acceptance:{revision:'initial',items:[{id:'A1',status:'PENDING',evidence:[evidence]}]}});
    ok('from-wp','--base',base);
    const revision='1'.repeat(40);
    const collect=(reviewer)=>cli('collect','FIX',write(root,'delivery.json',{
      status:{list:'returned',integrated:true,resultEvidence:[evidence],independentAcceptancePackage:reviewer},
      verdict:{kind:'adopt'},commit:revision}));
    const before=fs.readFileSync(file,'utf8');
    assert.match(collect().stderr,/須有另一位驗收者/);
    assert.match(cli('mark','FIX',JSON.stringify({list:'completed',evidence:[evidence]})).stderr,/須有另一位驗收者/);
    assert.equal(fs.readFileSync(file,'utf8'),before,'a rejected adoption leaves the assignment available for review');

    const independentReview={package:'FIX',revision,status:'PASS',criteria:['A1'],evidence};
    for(const [id,handle,report] of [
      ['WRONG','agent:reader1',{...independentReview,revision:'2'.repeat(40)}],
      ['SELF','original',independentReview],
      ['FAILED','agent:reader2',{...independentReview,status:'FAIL'}],
      ['PARTIAL','agent:reader3',{...independentReview,criteria:[]}],
      ['VERIFIED','agent:reader4',independentReview],
    ]){
      // This run is an older one. Like v1.33.0 it does not track the bare handle "original" (r4 L1), so SELF registers,
      // and the independence check at adoption is what keeps the original worker from accepting its own delivery.
      pack(id,{list:'inFlight',handle});
      ok('from-wp');
      ok('collect',id,write(root,'review.json',{verdict:{kind:'adopt'},
        status:{list:'completed',evidence:[evidence],independentReview:report}}));
      if(id!=='VERIFIED')assert.match(collect(id).stderr,/須有另一位驗收者/);
    }
    const accepted=collect('VERIFIED');
    assert.equal(accepted.status,0,accepted.stderr);
    ok('mark','FIX',JSON.stringify({list:'completed',evidence:[evidence]}));
    const snapshot=JSON.parse(fs.readFileSync(path.join(run,'dispatch.json')));
    assert.deepEqual(snapshot.packages.completed.find(item=>item.id==='FIX').glmAcceptance,
      {revision,reviewerPackage:'VERIFIED',evidence});
  });
}
