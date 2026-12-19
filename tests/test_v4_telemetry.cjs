// Drive the real freeze, result and collection CLI, using only isolated task data.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync,spawn}=require('node:child_process');
const boundTranscripts=require('./fixtures/bound-transcripts.cjs');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const stamp=i=>new Date(Date.now()-60000+i*1000).toISOString();
const save=(file,x)=>fs.writeFileSync(file,JSON.stringify(x));
const add=(file,x)=>fs.appendFileSync(file,JSON.stringify(x)+'\n');
const dir=p=>path.resolve(__dirname,'..',p,'skills/long-task-supervisor/scripts');
for(const [platform,folder] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const script=path.join(dir(folder),'telemetry.cjs');
  function fixture(t){
    const root=fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(),'v4-telemetry-'))),run=path.join(root,'run'),archive=path.join(root,'archive');
    const file=n=>path.join(run,n);
    fs.mkdirSync(run);t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const contract={criteria:[{id:'A'}]};save(file('contract.json'),contract);
    const binding={workflowVersion:11,workflowRevision:4,platform,executorId:'fixture-exec',supervisorId:'fixture-sup',
      allowedRoots:[root],createdAt:stamp(0),contractSha256:sha(JSON.stringify(contract))};
    save(file('binding.json'),binding);
    const env={...process.env,LONG_TASK_TELEMETRY_DIR:archive,CLAUDE_CONFIG_DIR:root,CODEX_HOME:root,HOME:root,LT_CODEX_STATE_DB:path.join(root,'state_5.sqlite')};
    for(const key of ['LT_USAGE_LOG','CODEX_THREAD_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID'])delete env[key];
    boundTranscripts(platform,env,[binding.supervisorId,binding.executorId]);
    function cli(cmd,args=[],ok=true){
      const result=spawnSync(process.execPath,[script,cmd,'--run',run,...args],{encoding:'utf8',env,timeout:20000});
      assert.equal(result.status,ok?0:1,[cmd,result.stderr,result.stdout].join(' '));
      return ok?JSON.parse(result.stdout):result.stderr;
    }
    function batch(cmd,value,ok=true){
      save(file('args.json'),value);
      env[platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID']=cmd==='freeze'?binding.supervisorId:binding.executorId;
      const r=spawnSync(process.execPath,[path.join(dir(folder),'test-batch.cjs'),cmd,run,file('args.json')],{env,encoding:'utf8',timeout:20000});
      assert.equal(r.status,ok?0:1,r.stderr);
      assert(!fs.existsSync(file('telemetry-retry.jsonl')),r.stderr);
    }
    return {root,run,archive,file,binding,env,cli,batch};
  }
  test(platform+' V4 event hook acquires a real batch, quarantines contradictory receipts and never copies evidence text',t=>{
    const {archive,cli,batch,file,root}=fixture(t);
    const entry={batchId:'R',commit:'abc',environment:'isolated'},evidence=file('proof.log');
    const secret='sk-never-persist-secret';
    batch('freeze',{...entry,segment:'main',target:'offline',cases:[{id:'a',feature:'smoke',expected:secret,evidence,criteria:['A'],dependsOn:[]}]});
    const first=cli('read');
    assert.equal(first.events.filter(e=>e.kind==='question').length,1);
    save(evidence,{...entry,id:'a',outcome:'FAIL',defect:'D1',actual:secret});
    const result={...entry,id:'a',outcome:'FAIL',defect:'D1',evidence};
    batch('result',result);
    const delta=cli('read',['--after',String(first.cursor)]);
    assert.deepEqual(delta.events.filter(e=>e.kind!=='version').map(e=>e.outcome),['FAIL']);
    assert.equal(cli('collect').added,0);
    assert.equal(cli('verify',['--before-cleanup']).ok,true);
    const report=cli('report',['--rolling-days','7']);
    assert.deepEqual(report.tasks[0].batches[0].failed,['a']);
    assert.equal(report.tasks[0].summary.usage.native.total,null);
    batch('result',{...result,outcome:'PASS',defect:undefined},false);
    const conflict=cli('read',['--after',String(delta.cursor)]);
    assert.equal(conflict.conflicts.length,2);
    assert.equal(conflict.events.filter(e=>e.kind==='result').length,0);
    assert.match(cli('verify',['--before-cleanup'],false),/保留原工作目錄/);
    for(const name of fs.readdirSync(path.join(archive,'journal')).filter(p=>p.endsWith('.json'))){
      const data=fs.readFileSync(path.join(archive,'journal',name),'utf8');
      assert(!data.includes(secret)&&!data.includes(root));
    }
  });
  test(platform+' stage receipts have distinct starts, deduplicate context and preserve shared decisions',t=>{
    const {file,cli,run}=fixture(t);
    const item={id:'job',acceptanceIds:['A'],segment:'dev',segmentAction:'prepare',commit:'abc',difficulty:'low',environment:'local'};
    const lane=file('lanes/dev');
    fs.mkdirSync(lane,{recursive:true});save(path.join(lane,'binding.json'),{lane:{id:'dev',task:run}});
    save(file('lanes.json'),{lanes:[{id:'dev',run:lane}]});
    const row={run:lane,id:item.id,attemptId:'try',item,readyAt:stamp(1),reservedAt:stamp(2),launchedAt:stamp(3)};
    save(file('action-reservations.json'),[row]);cli('collect');
    row.observed={createdAt:stamp(4),startedAt:stamp(5),turnId:'private-turn',agentId:'private-worker'};
    row.registeredAt=stamp(6);row.collectedAt=stamp(7);
    save(file('action-reservations.json'),[row]);
    add(path.join(lane,'dispatch-history.jsonl'),{at:stamp(7),ready:[],inFlight:[],blocked:[],eligible:[],free:2,verdicts:[{pkg:'job',kind:'adopt',at:stamp(7)}]});
    const eventId='review',revision='abc';
    for(const n of [9,10])add(path.join(lane,'review-starts.jsonl'),{at:stamp(n),eventId});
    const proof=file('audit.log');fs.writeFileSync(proof,'test');
    const decision={eventId,disposition:'reply',packageRulings:[{id:'job',accepted:['A']}],qualityFindings:[
      {kind:'false_block',pkg:'job',criterionId:'A',evidence:{path:proof,sha256:sha('test')}}]};
    save(path.join(lane,'daemon-state.json'),{resolved:{[eventId]:{event:{kind:'submission',at:stamp(8),id:eventId,revision},decision,resolvedAt:stamp(11)}}});
    add(file('acceptance-history.jsonl'),{kind:'adjudicated',at:stamp(12),eventId,packageIds:['job','job2'],lane:'dev',status:'PASS',revision,criterionId:'A'});
    const data=cli('verify',['--before-cleanup']);
    assert.equal(data.summary.counts.accepted,2);assert.equal(data.summary.counts.false_block,1);
    const events=cli('read').events.filter(e=>e.lane==='dev');
    assert.equal(events.filter(e=>e.kind==='review_started').length,1);
    assert.equal(events.find(e=>e.kind==='started').turn,sha('private-turn').slice(0,32));
    assert.equal(events.find(e=>e.kind==='collection').outcome,'adopt');
    assert.equal(events.find(e=>e.kind==='decision').eventId,eventId);
    assert.equal(events.find(e=>e.kind==='proof'),undefined);
    assert.equal(cli('collect').added,0);
  });
  test(platform+' rollback, sealed journal replay, concurrent duplicate collection and rebuild after index loss',async t=>{
    const {archive,cli,run,file,env}=fixture(t);
    const attempt={eventId:'a',at:stamp(2),attemptId:'one',kind:'deploy_attempt',artifactSha256:sha('artifact')};
    const target=file('deployment-events.jsonl');
    add(target,attempt);
    const crash=spawnSync(process.execPath,['-e',`
      const fs=require('node:fs'),link=fs.linkSync;
      fs.linkSync=(a,b)=>{link(a,b);process.exit(81);};
      require(process.argv[1]).collect(process.argv[2]);
    `,script,run],{env,timeout:10000});
    assert.equal(crash.status,81,String(crash.stderr));
    const response=cli('collect');
    assert.equal(response.added,0);
    const success=JSON.stringify({...attempt,eventId:'b',kind:'deploy_success',at:stamp(4)});
    fs.appendFileSync(target,success);
    // A writer interrupted mid-line must not stop measurement of the whole task. The
    // unfinished tail is reported and waits, and cleanup stays blocked until it ends.
    assert.deepEqual(cli('collect').issues.filter(x=>x.startsWith('partial_line:')),['partial_line:deployment-events.jsonl']);
    assert.equal(cli('read').events.some(e=>e.kind==='deploy_success'),false);
    assert.match(cli('verify',['--before-cleanup'],false),/deployment-events\.jsonl 最後一行尚未寫完/);
    fs.appendFileSync(target,'\n');
    const results=await Promise.all([0,1,2].map(()=>new Promise((resolve,reject)=>{
      const child=spawn(process.execPath,[script,'collect','--run',run],{env,timeout:20000});
      let output='',err='';
      child.stdout.on('data',x=>output+=x);child.stderr.on('data',x=>err+=x);
      child.on('error',reject);
      child.on('close',code=>code?reject(Error(err)):resolve(JSON.parse(output)));
    })));
    assert.equal(results.reduce((n,x)=>n+x.added,0),1);
    const before=cli('verify',['--before-cleanup']);
    assert.equal(before.summary.counts.deploy_attempt,1);assert.equal(before.summary.counts.deploy_success,1);
    fs.writeFileSync(path.join(archive,'telemetry-v4.sqlite'),'deliberate test corruption');
    cli('read',[],false);
    const restored=cli('rebuild');
    assert.deepEqual(restored.summary,before.summary);
    assert.deepEqual(cli('verify').summary,before.summary);
    const raw=fs.readFileSync(target,'utf8');
    fs.writeFileSync(target,raw.replace('one','two'));
    assert.match(cli('verify',['--before-cleanup'],false),/歷史原件摘要改變/);
    const first=path.join(archive,'journal','0000000000000001.json');
    fs.appendFileSync(first,'!');
    cli('rebuild',[],false);
    assert.equal(cli('read').events.filter(e=>e.kind==='deploy_attempt').length,1);
  });
  test(platform+' a longer replacement must never register as an append, even across an old line boundary',t=>{
    const {file,cli}=fixture(t);
    const journal=file('dispatch-history.jsonl'),row={at:stamp(2),capacity:3,ready:[],inFlight:[],blocked:[]};
    add(journal,row);cli('collect');
    fs.writeFileSync(journal,JSON.stringify({...row,capacity:555})+'\n');
    assert.match(cli('verify',['--before-cleanup'],false),/歷史原件摘要改變/);
    assert.match(cli('collect',[],false),/歷史原件摘要改變/);
    assert.deepEqual(cli('read').events.filter(e=>e.kind==='dispatch').map(e=>e.capacity),[3]);
    fs.writeFileSync(journal,JSON.stringify(row)+'\n');add(journal,{...row,at:stamp(5),capacity:4});
    assert.equal(cli('collect').added,1);
    assert.equal(cli('verify',['--before-cleanup']).ok,true);
  });
  test(platform+' old runs remain read-only and archive cannot live inside a working directory',t=>{
    const {file,archive,binding,cli,run}=fixture(t);
    save(file('binding.json'),{...binding,workflowRevision:undefined});
    assert.equal(cli('collect').skipped,true);
    assert(!fs.existsSync(archive));
    save(file('binding.json'),binding);
    fs.symlinkSync(run,file('linked'));
    assert.match(cli('collect',['--archive',file('linked/output')],false),/任務目錄以外/);
  });
}
