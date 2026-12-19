// One record the measurement cannot read must not stop the rest of the task's measurement. Until 2026-12-17 a
// reservation row without its item, or one complete line that was not JSON, made every collection of the task fail,
// so no source was measured again until someone repaired the file. Such a record is now skipped and reported, the
// rest is collected, and cleanup waits until the source is checked. A deliberate integrity check still stops the pass.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const boundTranscripts=require('./fixtures/bound-transcripts.cjs');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const at=n=>new Date(Date.now()-60000+n*1000).toISOString();
const unreadable=x=>x.startsWith('malformed:');
for(const [platform,folder] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',folder,'skills/long-task-supervisor/scripts');
  function fixture(t){
    const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v4-unreadable-'))),run=path.join(base,'run'),archive=path.join(base,'archive');
    t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
    fs.mkdirSync(run);
    const file=name=>path.join(run,name),save=(name,x)=>fs.writeFileSync(file(name),JSON.stringify(x));
    const contract={criteria:[{id:'A',requirement:'A',verify:'A'}]};save('contract.json',contract);
    save('binding.json',{workflowVersion:11,workflowRevision:4,platform,executorId:'exec',supervisorId:'sup',allowedRoots:[base],projectRoot:'/缺欄位案',
      createdAt:at(0),contractSha256:sha(JSON.stringify(contract))});
    const env={...process.env,LONG_TASK_TELEMETRY_DIR:archive,HOME:base,CODEX_HOME:base,CLAUDE_CONFIG_DIR:base,LT_CODEX_STATE_DB:path.join(base,'state_5.sqlite')};
    for(const key of ['LONG_TASK_HOME','LT_USAGE_LOG','CODEX_THREAD_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID'])delete env[key];
    boundTranscripts(platform,env,['sup','exec']);
    function cli(cmd,args=[],ok=true){
      const r=spawnSync(process.execPath,[path.join(scripts,'telemetry.cjs'),cmd,'--run',run,...args],{env,encoding:'utf8',timeout:20000});
      assert.equal(r.status,ok?0:1,[cmd,r.stderr,r.stdout].join(' '));
      return ok?JSON.parse(r.stdout):r.stderr;
    }
    return {run,file,save,cli};
  }

  test(platform+': a reservation row without its item is reported and the other rows are still measured',t=>{
    const {run,save,cli}=fixture(t);
    const good={run,executorId:'exec',attemptId:'t1',id:'P1',item:{id:'P1',acceptanceIds:['A']},readyAt:at(2),reservedAt:at(3),launchedAt:at(4)};
    const bad={run,executorId:'exec',attemptId:'t2',id:'P2',readyAt:at(2),reservedAt:at(3)};
    save('action-reservations.json',[bad,good]);
    const measured=()=>cli('read').events.filter(e=>e.pkg).map(e=>e.kind+':'+e.pkg).sort();
    assert.deepEqual(cli('collect').issues.filter(unreadable),['malformed:action-reservations.json']);
    assert.deepEqual(measured(),['launched:P1','ready:P1','reserved:P1'],'the readable row after the bad one is measured');
    assert.deepEqual(cli('collect').issues.filter(unreadable),['malformed:action-reservations.json'],'an unchanged source keeps the report');
    assert.match(cli('verify',['--before-cleanup'],false),/量測來源 action-reservations\.json 有紀錄缺少必要欄位或不是有效的 JSON/);
    save('action-reservations.json',[{...bad,item:{id:'P2',acceptanceIds:['A']}},good]);
    assert.deepEqual(cli('collect').issues.filter(unreadable),[]);
    assert.deepEqual(measured(),['launched:P1','ready:P1','ready:P2','reserved:P1','reserved:P2'],'the repaired row is measured once');
    assert.equal(cli('verify',['--before-cleanup']).ok,true);
  });

  // A broken journal line is named with its line number, and the message's repair passes: rewriting just that line as
  // the complete record it was meant to be. Until 2026-12-18 every repair was refused as a truncated or changed
  // source, so cleanup stayed blocked for good (r4_measure 1). A collected line still may not change.
  test(platform+': a complete line that is not JSON is reported with its line number, and fixing just that line passes the cleanup check',t=>{
    const {file,cli}=fixture(t),journal=file('dispatch-history.jsonl');
    const row=n=>JSON.stringify({at:at(n),capacity:n,ready:[],inFlight:[],blocked:[]})+'\n';
    const [two,three,four,five]=[2,3,4,5].map(row),broken='{"at":"'+at(3)+'",broken\n';
    fs.writeFileSync(journal,two+broken+four);
    const capacities=()=>cli('read').events.filter(e=>e.kind==='dispatch').map(e=>e.capacity);
    assert.deepEqual(cli('collect').issues.filter(unreadable),['malformed:dispatch-history.jsonl']);
    assert.deepEqual(capacities(),[2,4]);
    fs.appendFileSync(journal,five);
    assert.deepEqual(cli('collect').issues.filter(unreadable),['malformed:dispatch-history.jsonl'],'the report stays when later lines arrive');
    assert.deepEqual(capacities(),[2,4,5]);
    assert.match(cli('verify',['--before-cleanup'],false),/量測來源 dispatch-history\.jsonl 第 2 行不是完整的紀錄.*只改這幾行/);
    const text=fs.readFileSync(journal,'utf8');
    fs.writeFileSync(journal,text.replace(four,four.replace('"capacity":4','"capacity":44')));
    assert.match(cli('collect',[],false),/歷史原件摘要改變/,'a collected line may not change');
    fs.writeFileSync(journal,text);
    fs.writeFileSync(journal,text.replace(broken,three));
    assert.deepEqual(cli('collect').issues.filter(unreadable),[]);
    assert.deepEqual(capacities().sort((a,b)=>a-b),[2,3,4,5],'the repaired line is measured once and no other line twice');
    assert.equal(cli('read').events.filter(e=>e.kind==='source_repaired').length,1,'the repair is on record');
    assert.equal(cli('verify',['--before-cleanup']).ok,true);
  });

  test(platform+': a deliberate check still stops the whole pass',t=>{
    const {file,cli}=fixture(t);
    fs.writeFileSync(file('deployment-events.jsonl'),JSON.stringify({kind:'deploy_teleport',at:at(2)})+'\n');
    assert.match(cli('collect',[],false),/未識別部署事件/);
  });
}
