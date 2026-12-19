// Journals are appended a line at a time, so a reader can meet a last line that is
// still being written. Both readers take the complete lines now and leave the tail for
// the next pass, as their comments always said. The measurement keeps collecting every
// other source and reports the tail, and cleanup waits for it. The monitoring center
// keeps the task on screen, marked as writing. Until 2026-12-17 one torn line stopped
// the whole task's measurement, even for a finished dispatch.json change, and the task
// vanished from the monitoring center.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const boundTranscripts=require('./fixtures/bound-transcripts.cjs');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const at=n=>new Date(Date.now()-60000+n*1000).toISOString();
const partial=x=>x.startsWith('partial_line:');
for(const [platform,folder] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',folder,'skills/long-task-supervisor/scripts');
  function fixture(t){
    const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v4-partial-lines-'))),run=path.join(base,'run'),archive=path.join(base,'archive');
    t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
    fs.mkdirSync(run);
    const file=name=>path.join(run,name),save=(name,x)=>fs.writeFileSync(file(name),JSON.stringify(x));
    const contract={criteria:[{id:'A',requirement:'A',verify:'A'}]};save('contract.json',contract);
    save('binding.json',{workflowVersion:11,workflowRevision:4,platform,executorId:'exec',supervisorId:'sup',allowedRoots:[base],projectRoot:'/寫入中案',
      createdAt:at(0),contractSha256:sha(JSON.stringify(contract))});
    const env={...process.env,LONG_TASK_TELEMETRY_DIR:archive,HOME:base,CODEX_HOME:base,CLAUDE_CONFIG_DIR:base,LT_CODEX_STATE_DB:path.join(base,'state_5.sqlite')};
    for(const key of ['LONG_TASK_HOME','LT_USAGE_LOG','CODEX_THREAD_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID'])delete env[key];
    boundTranscripts(platform,env,['sup','exec']);
    function cli(cmd,args=[],ok=true){
      const r=spawnSync(process.execPath,[path.join(scripts,'telemetry.cjs'),cmd,'--run',run,...args],{env,encoding:'utf8',timeout:20000});
      assert.equal(r.status,ok?0:1,[cmd,r.stderr,r.stdout].join(' '));
      return ok?JSON.parse(r.stdout):r.stderr;
    }
    return {run,archive,file,save,cli};
  }

  test(platform+': an unfinished last line waits while complete lines and other sources keep being collected',t=>{
    const {file,save,cli}=fixture(t),journal=file('dispatch-history.jsonl');
    const row={at:at(2),capacity:3,ready:[],inFlight:[],blocked:[]},second=JSON.stringify({...row,at:at(3),capacity:4});
    fs.writeFileSync(journal,JSON.stringify(row)+'\n'+second.slice(0,20));
    const capacities=()=>cli('read').events.filter(e=>e.kind==='dispatch').map(e=>e.capacity);
    assert.deepEqual(cli('collect').issues.filter(partial),['partial_line:dispatch-history.jsonl']);
    assert.deepEqual(capacities(),[3],'the complete first line is collected now');
    save('dispatch.json',{updatedAt:at(4),packages:{ready:[{id:'P',acceptanceIds:['A']}]}});
    assert.deepEqual(cli('collect').issues.filter(partial),['partial_line:dispatch-history.jsonl'],'an unchanged tail is still reported');
    assert.equal(cli('read').events.filter(e=>e.kind==='package').length,1,'a finished snapshot written meanwhile is collected at once');
    assert.match(cli('verify',['--before-cleanup'],false),/dispatch-history\.jsonl 最後一行尚未寫完，等寫入完成/);
    fs.appendFileSync(journal,second.slice(20)+'\n');
    const done=cli('collect');
    assert.equal(done.added,1);assert.deepEqual(done.issues.filter(partial),[]);
    assert.deepEqual(capacities(),[3,4],'the finished line is collected exactly once');
    assert.equal(cli('verify',['--before-cleanup']).ok,true);
  });

  test(platform+': the monitoring center keeps a task with an unfinished journal line on screen, marked as writing',t=>{
    const {run,archive,file}=fixture(t),journal=file('dispatch-history.jsonl');
    fs.writeFileSync(file('dispatch.json'),JSON.stringify({updatedAt:at(1),packages:{inFlight:[{id:'P1',acceptanceIds:['A'],startedAt:at(1)}]}}));
    const line=JSON.stringify({at:at(1),inFlight:[{id:'P1'}],ready:[],blocked:[]});
    fs.writeFileSync(journal,line+'\n'+line.slice(0,12));
    const saved=process.env.LONG_TASK_TELEMETRY_DIR;
    process.env.LONG_TASK_TELEMETRY_DIR=archive;
    try{
      const monitor=require(path.join(scripts,'dashboard-center.cjs')).center([run]);
      const writing=view=>view.warnings.filter(w=>w.includes('來源寫入中'));
      let view=monitor.snapshot();
      const [key]=Object.keys(view.versions);
      assert.equal(view.updated[key].desc[0],'來源寫入中');
      assert.equal(writing(view).length,1);
      assert.match(writing(view)[0],/dispatch-history\.jsonl 最後一行尚未寫完/);
      assert(!view.warnings.some(w=>w.includes('待核實')),'the task is not reported as missing');
      view=monitor.snapshot(view.versions);
      assert.deepEqual(Object.keys(view.versions),[key],'the next refresh still shows the task');
      assert.equal(writing(view).length,1,'and still says why it waits');
      fs.appendFileSync(journal,line.slice(12)+'\n');
      view=monitor.snapshot(view.versions);
      assert.equal(view.updated[key].desc[0],'有在途登記');
      assert.deepEqual(view.warnings,[]);
    }finally{if(saved===undefined)delete process.env.LONG_TASK_TELEMETRY_DIR;else process.env.LONG_TASK_TELEMETRY_DIR=saved;}
  });
}
