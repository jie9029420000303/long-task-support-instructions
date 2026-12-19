// When one question gets two different results, test-batch.cjs keeps both copies and
// asks for a separate batch that retests only that question. The measurement follows
// the same rule. Both originals stay, the question is shown as a conflict and never as
// missing or as a product failure, and the retest settles it, so verify
// --before-cleanup names only the conflicts nobody has retested yet. Until 2026-12-17 a
// retested conflict kept the working directory forever, no command could settle it,
// and the report listed the question as failed or missing.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const boundTranscripts=require('./fixtures/bound-transcripts.cjs');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const save=(file,x)=>{fs.writeFileSync(file,JSON.stringify(x));return file;};
for(const [platform,folder] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',folder,'skills/long-task-supervisor/scripts');
  test(platform+': a retested conflict is settled by its follow-up batch, both originals stay and only open conflicts keep the working directory',t=>{
    const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v4-conflict-retest-'))),run=path.join(base,'run');
    t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
    fs.mkdirSync(run);
    const file=name=>path.join(run,name);
    const contract={criteria:[{id:'A'},{id:'B'}]};save(file('contract.json'),contract);
    save(file('binding.json'),{workflowVersion:11,workflowRevision:4,platform,executorId:'exec',supervisorId:'sup',allowedRoots:[base],
      createdAt:new Date(Date.now()-60000).toISOString(),contractSha256:sha(JSON.stringify(contract))});
    const env={...process.env,LONG_TASK_TELEMETRY_DIR:path.join(base,'archive'),HOME:base,CODEX_HOME:base,CLAUDE_CONFIG_DIR:base,
      LT_CODEX_STATE_DB:path.join(base,'state_5.sqlite')};
    for(const key of ['LONG_TASK_HOME','LT_USAGE_LOG','CODEX_THREAD_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID'])delete env[key];
    boundTranscripts(platform,env,['sup','exec']);
    const actor=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
    const node=(script,args,who)=>spawnSync(process.execPath,[path.join(scripts,script),...args],
      {env:{...env,...(who?{[actor]:who}:{})},encoding:'utf8',timeout:30000});
    let n=0;
    function batch(cmd,value,ok=true){
      const r=node('test-batch.cjs',[cmd,run,save(file('args-'+(n++)+'.json'),value)],cmd==='freeze'?'sup':'exec');
      assert.equal(r.status,ok?0:1,r.stderr);
      assert(!fs.existsSync(file('telemetry-retry.jsonl')),r.stderr);
      return r;
    }
    function telemetry(cmd,args=[],ok=true){
      const r=node('telemetry.cjs',[cmd,'--run',run,...args]);
      assert.equal(r.status,ok?0:1,[cmd,r.stderr,r.stdout].join(' '));
      return ok?JSON.parse(r.stdout):r.stderr;
    }
    const entry=b=>({batchId:b,commit:'abc',environment:'isolated'});
    const proof=(b,id,outcome,extra={})=>save(file(b+'-'+id+'.log'),{...entry(b),id,outcome,...extra});
    function freeze(b,previous,impact){
      const reason='retest '+impact;
      const revision=previous?{previousBatchId:previous,impact,reason,
        receipt:save(file(b+'-receipt.json'),{previousBatchId:previous,batchId:b,reason,impact,commit:'abc'})}:{};
      batch('freeze',{...entry(b),segment:'main',target:'offline',...revision,cases:[
        {id:'a',feature:'f',expected:'1',evidence:file(b+'-a.log'),criteria:['A'],dependsOn:[]},
        {id:'b',feature:'g',expected:'2',evidence:file(b+'-b.log'),criteria:['B'],dependsOn:[]}]});
    }
    const answer=(b,id,outcome,ok=true,extra={})=>batch('result',{...entry(b),id,outcome,...extra,evidence:file(b+'-'+id+'.log')},ok);
    const batches=()=>telemetry('report').tasks[0].batches;
    proof('R','a','FAIL',{defect:'D1'});proof('R','b','PASS');freeze('R');
    answer('R','a','FAIL',true,{defect:'D1'});answer('R','b','PASS');
    proof('R2','a','PASS');proof('R2','b','PASS');freeze('R2','R',['a']);
    answer('R2','a','PASS');
    answer('R2','b','PASS',false); // b was carried over from R, so a second answer is a conflict
    assert.match(telemetry('verify',['--before-cleanup'],false),/批次 R2 題 b 有兩份不同結果，另開批次只補驗這題/);
    let r2=batches().find(x=>x.batch==='R2');
    assert.deepEqual(r2.conflicts,[{question:'b',resolvedBy:null}]);
    assert.deepEqual([r2.missing,r2.failed],[[],[]],'a conflict is neither missing nor failed');
    proof('R3','a','PASS');proof('R3','b','PASS');freeze('R3','R2',['b']);
    answer('R3','b','PASS');
    const verified=telemetry('verify',['--before-cleanup']);
    assert.equal(verified.ok,true);
    assert.deepEqual(verified.conflicts.map(c=>[c.batch,c.question,c.resolvedBy]),[['R2','b','R3']]);
    const report=telemetry('report');
    assert(report.conflicts.length===2&&report.conflicts.every(c=>c.batch==='R2'&&c.question==='b'&&c.resolvedBy==='R3'));
    r2=report.tasks[0].batches.find(x=>x.batch==='R2');
    assert.deepEqual(r2.conflicts,[{question:'b',resolvedBy:'R3'}]);
    assert.deepEqual(report.tasks[0].batches.find(x=>x.batch==='R').failed,['a'],'the real failure in R stays a failure');
    const kept=JSON.parse(fs.readFileSync(file('test-batches.json'))).batches.find(x=>x.batchId==='R2');
    assert.deepEqual(kept.results.filter(x=>x.id==='b').map(x=>x.reusedFrom),['R'],'the carried-over original is kept');
    assert.deepEqual(kept.conflicts.map(x=>[x.id,x.outcome]),[['b','PASS']],'the conflicting original is kept');
  });
}
