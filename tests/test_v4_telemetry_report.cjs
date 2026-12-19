// Isolated retained facts only. Never touch the user's journal or change a task.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const stamp=n=>new Date(Date.UTC(2026,11,10)+n*1000).toISOString();
const day=86400;
for(const [platform,dir] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const root=path.resolve(__dirname,'..',dir,'skills/long-task-supervisor/scripts');
  const {report,feedback}=require(path.join(root,'telemetry-report.cjs')),store=require(path.join(root,'telemetry-store.cjs'));
  const run=(name,fn)=>test(platform+' '+name,t=>{
    const archive=fs.mkdtempSync(path.join(os.tmpdir(),'report-v4-'));
    t.after(()=>fs.rmSync(archive,{force:true,recursive:true}));
    const task='task',events=[];
    const add=(n,kind,pkg,extra={})=>events.push({kind,at:stamp(n),id:String(events.length),task,platform,
      version:n<0?'a':'b',contract:'A',...(pkg?{lane:'dev',pkg,attempt:'job'}:{}),...extra});
    const read=(n=day*7)=>report({events},{until:stamp(n),rollingDays:7}).tasks[0];
    fn({archive,task,events,add,read});
  });
  run('elapsed time is a union, excludes pauses and clips at weekly and version boundaries',({read,add})=>{
    add(-50,'opened');add(-30,'started','A');add(-20,'started','B');add(-10,'paused');add(-3,'resumed');
    add(0,'version');add(10,'collected','A');add(20,'collected','B');add(30,'human_completed');
    const v=read();
    assert.equal(v.fullDurationMs,80000);
    assert.equal(v.summary.elapsedMs,43000);
    assert.equal(v.summary.startedToCollectionOverlapMs,23000);
    assert.equal(v.summary.observedActivityOverlapMs,null);
    assert.equal(v.summary.stages.paused.durationMs,7000);
    assert.deepEqual(v.versions.map(x=>x.summary.elapsedMs),[23000,20000]);
    assert.equal(v.weekly.previous.summary.elapsedMs,23000);
    assert.equal(v.weekly.current.summary.elapsedMs,20000);
    assert.equal(v.packages[0].summary.elapsedMs,33000);
    assert.equal(v.packages[0].adoption.formalAt,null);
    assert.throws(()=>report({events:[]},{rollingDays:5}),/rolling-days/);
  });
  run('native, tool, service and unknown remain separate and a retry is not charged twice',({events,add,read,archive,task})=>{
    add(-day*7-1,'native_usage',null,{total:1,input:1,output:0});
    add(-day*7,'native_usage',null,{total:3,input:2,output:1,role:'executor'});
    add(0,'native_usage',null,{total:5,input:5,output:0,role:'supervisor'});
    add(1,'started','A');
    add(2,'native_usage','A',{role:'worker',model:'sonnet',total:21,cached:7,reasoning:1,input:18,output:3});
    add(3,'tool_return','A',{bytes:80});
    add(4,'service_usage','A',{retry:true,total:30,input:29,output:1});
    add(5,'service_usage','A',{total:null});
    add(6,'collected','A');add(day*7,'native_usage',null,{total:999,input:999,output:0});
    const v=read(),s=v.summary;
    assert.equal(v.weekly.previous.summary.usage.native.total,3);
    assert.equal(v.weekly.current.summary.usage.native.total,26);
    assert.equal(s.usage.native.total,30);
    assert.equal(s.usage.service.total,30);
    assert.equal(s.usage.service.missing.total,1);
    assert.equal(s.retry.true.service.total,30);
    assert.equal(s.sharedUsage.native.total,9);
    assert.equal(s.roles.supervisor.native.total,5);
    assert.equal(s.models.sonnet.tool.bytes,null);
    assert.equal(s.usage.tool.bytes,80);
    assert.equal(v.packages[0].summary.stages.execution.usage.native.total,21);
    const write=()=>store.write(archive,task,()=>({events,checkpoint:{}}));
    write();assert.equal(write().added,0);
    events.push({...events[4],total:39,input:36});assert.equal(write().conflicts,1);
    const retained=store.read(archive,task),rebuilt=store.verify(archive,task).replayed;
    const opts={until:stamp(day*7),rollingDays:7},projection=report(retained,opts);
    assert.deepEqual(projection,report(rebuilt,opts));
    assert.equal(projection.conflicts.length,2);
    assert.equal(projection.tasks[0].summary.usage.native.total,9);
  });
  run('eligibility, capacity, unknown and external waits are distinct; creation cannot prove work',({add,read})=>{
    add(0,'dispatch',null,{lane:'dev',ready:['A'],eligible:['A'],free:1});
    add(5,'dispatch',null,{lane:'dev',ready:['A'],eligible:['A'],free:0});
    add(8,'dispatch',null,{lane:'dev',ready:['A']});
    add(9,'package','A',{state:'blocked',blockKind:'external'});
    add(11,'package','A',{state:'inFlight'});
    add(12,'created','A');add(13,'registered','A');
    const stages=read().summary.stages;
    assert.equal(stages.idle.durationMs,5000);assert.equal(stages.resource.durationMs,3000);
    assert.equal(stages.unknownWait.durationMs,1000);assert.equal(stages.external.durationMs,2000);
    assert.equal(stages.execution.durationMs,null);
  });
  run('feedback freezes actual same-category observations and keeps review, rework and final acceptance separate',({add,read,events})=>{
    const context={category:'test',environment:'host',difficulty:'L',acceptanceIds:['p']};
    add(1,'package','A',context);add(2,'collection','A',{outcome:'fail'});add(3,'verdict','A',{outcome:'FAIL'});
    add(4,'launched','A');add(5,'started','A');add(6,'native_usage','A',{total:19});
    add(7,'collected','A');add(8,'collection','A',{outcome:'adopt'});
    const event={eventId:'r'};
    add(9,'pending',null,event);add(10,'review_started',null,event);add(12,'decision',null,event);
    add(12,'ruling','A',{...event,accepted:['p']});add(13,'accepted',null,{...event,acceptanceIds:['p']});
    const input={lane:'dev',pkg:'B',category:'test',adopted:true,baseline:[{lane:'dev',pkg:'A'}],
      reason:'審查及退件成本',change:'拆成兩個可獨立送驗的功能'};
    const save=x=>feedback({events},{...input,...x},{until:stamp(20)});
    assert.throws(()=>save({category:'dev'}));assert.throws(()=>save({change:'token=example'}));
    assert.throws(()=>save({baseline:[...input.baseline,...input.baseline]}));
    add(14,'split_feedback',null,save({raw:'never copy'}));
    const before=read(),prior=before.feedback[0].baseline[0];
    assert.equal(before.feedback[0].status,'unfinished');
    // Rework is the redo itself, from the package's next start after its FAIL verdict to its collection, measured the
    // same way as a fix package that carries the failed test's defects (r4_measure note 1). The wait before the redo and
    // the adoption after it are not rework, so the redo from 5 to 7 counts and the old reading from 2 to 8 does not.
    assert.equal(prior.reworkUsage.native.total,19);assert.equal(prior.review.durationMs,2000);
    assert.equal(prior.waitMs.reviewWait,1000);assert.equal(prior.reworkMs,2000);
    assert.equal(prior.adoption.returns,1);assert.equal(prior.dispatchToAcceptanceMs,9000);
    assert.equal(before.summary.firstAdopted,0);assert.equal(before.summary.lastAdopted,1);
    assert.equal(before.summary.formalPackages,1);assert.ok(!JSON.stringify(before).includes('never copy'));
    add(15,'package','B',context);add(18,'collection','B',{outcome:'adopt'});add(19,'accepted','B',{acceptanceIds:['p']});
    const after=read();
    assert.equal(after.feedback[0].status,'review_quality');
    assert.equal(after.feedback[0].verifiedSavings,null);assert.deepEqual(after.feedback[0].baseline[0],prior);
    assert.throws(()=>save({}),/開工前/);
  });
  run('sample chains and missing questions do not pass; preflight is never a release',({add,read})=>{
    const q={batch:'first',candidate:'c1',question:'Q'};
    add(1,'question',null,q);add(1,'question',null,{...q,question:'Q2'});
    add(2,'result',null,{...q,real:false,sampleSources:['s'],outcome:'PASS'});
    add(3,'exception',null,{...q,reason:'blocking'});
    const q2={batch:'second',candidate:'c2',question:'Q',previousBatchId:'first'};
    add(4,'question',null,q2);add(5,'result',null,{...q2,real:true,outcome:'PASS'});
    for(let i=0;i<9;i++)add(i,'deploy_check');
    for(const [i,h] of ['a','a','a','b','c'].entries()){
      add(10+i,'deploy_attempt',null,{artifact:h,attempt:i});add(11+i,'deploy_failure',null,{attempt:i});
    }
    const v=read();
    assert.deepEqual(v.batches[0].missing,['Q2']);assert.deepEqual(v.batches[0].pendingReal,['Q']);
    assert.deepEqual(v.batches[1].retested,['Q']);assert.equal(v.summary.quality.earlyFixExceptions,1);
    assert.equal(v.summary.distinctArtifacts,3);assert.equal(v.summary.repeatAttempts,2);
    assert.equal(v.summary.counts.deploy_check,9);assert.equal(v.summary.counts.deploy_failure,5);
    assert.equal(v.summary.counts.deploy_success,undefined);assert.equal(v.summary.quality.false_pass,null);
  });
  run('partial decisions do not close a package, and the current week cannot rewrite a previous first attempt',({add,read})=>{
    add(-100,'collection','A',{outcome:'fail',acceptanceIds:['p','q']});
    add(1,'collection','A',{outcome:'adopt'});add(2,'pending',null,{eventId:'e'});
    add(3,'ruling','A',{eventId:'e',accepted:['p'],remaining:['q']});
    add(3,'accepted',null,{eventId:'e',acceptanceIds:['p']});
    assert.equal(read().packages[0].adoption.formalAt,null);
    assert.equal(read().weekly.current.summary.adoptionSamples,0);
    add(5,'ruling','A',{eventId:'h',accepted:['q']});add(6,'accepted',null,{eventId:'h',acceptanceIds:['q']});
    assert.equal(read().packages[0].adoption.formalAt,stamp(6));
    add(7,'submitted','A',{candidate:'new',acceptanceIds:['q']});
    add(8,'accepted','A',{candidate:'old',acceptanceIds:['q']});
    add(9,'accepted','B',{candidate:'new',acceptanceIds:['q']});
    assert.equal(read().packages[0].adoption.formalAt,null);
    assert.equal(read().packages[1].adoption.formalAt,null);
    add(10,'accepted','A',{candidate:'new',acceptanceIds:['q']});
    assert.equal(read().packages[0].adoption.formalAt,stamp(10));
  });
  run('late usage stays mixed across version changes, actual early fixes are distinct from exceptions',({add,read})=>{
    add(-20,'opened');add(-10,'native_usage',null,{version:'b',total:22});
    add(0,'version');add(1,'native_usage',null,{total:11});
    add(2,'version',null,{version:'a'});add(3,'native_usage',null,{version:'a',total:5});
    const base={version:'a',batch:'fix',candidate:'rev'};
    add(4,'question',null,{...base,question:'one'});add(4,'question',null,{...base,question:'two'});
    add(5,'result',null,{...base,question:'one',outcome:'FAIL',defect:'D'});
    add(6,'exception',null,{...base,reason:'blocking',defect:'D'});
    assert.equal(read().summary.quality.earlyFixes,null);
    add(7,'started','A',{...base,defects:['D']});
    add(8,'native_usage','A',{version:'a',total:4});add(9,'collected','A',{...base,defects:['D']});
    const v=read();
    assert.deepEqual(v.versionWindows.map(x=>x.summary.usage.native.total),[null,11,9]);
    assert.equal(v.versions.find(x=>x.version==='mixed').summary.usage.native.total,22);
    assert.equal(v.summary.usage.native.total,42);
    assert.equal(v.summary.reworkUsage.native.total,4);
    assert.equal(v.summary.quality.earlyFixes,1);
    assert.equal(v.batches[0].fixes[0].early,true);
  });
  run('late collection and unrelated worker turns cannot inflate observed activity overlap',({add,read})=>{
    add(0,'started','A',{thread:'a',turn:'a1'});add(2,'started','B',{thread:'b',turn:'b1'});
    add(4,'tool_return','A',{role:'worker',thread:'a',turn:'a1',bytes:100});
    add(9,'native_usage','B',{role:'worker',thread:'b',turn:'b1',total:7});
    add(10,'native_usage','A',{role:'worker',thread:'a',turn:'a2',total:2});
    add(15,'collected','A');add(20,'collected','B');
    const v=read();
    assert.equal(v.summary.startedToCollectionOverlapMs,13000);
    assert.equal(v.summary.observedActivityOverlapMs,2000);
  });
  run('CLI collect, weekly report, feedback, retry, next observation and verify use an isolated archive',({archive})=>{
    const {execFileSync}=require('node:child_process');
    const run=fs.realpathSync(fs.mkdtempSync(path.join(archive,'isolated-'))),file=name=>path.join(run,name);
    const write=(name,body)=>fs.writeFileSync(file(name),JSON.stringify(body)+'\n');
    const cli=(command,...args)=>JSON.parse(execFileSync(process.execPath,[path.join(root,'telemetry.cjs'),command,
      '--run',run,'--archive',path.join(archive,'history'),'--db',file('absent.sqlite'),'--projects',file('empty'),
      '--usage',file('empty.jsonl'),...args],{encoding:'utf8',timeout:20000,stdio:'pipe',env:{...process.env,HOME:archive}}));
    fs.mkdirSync(file('empty'));fs.writeFileSync(file('empty.jsonl'),'');
    const at=n=>new Date(Date.now()-n*1000).toISOString();
    write('binding.json',{platform,workflowRevision:4,projectRoot:run,allowedRoots:[run],createdAt:at(300),contractStateSha256:'a'.repeat(64)});
    const pack=id=>({id,category:'dev',difficulty:'L',environment:'host'});
    write('dispatch.json',{updatedAt:at(10),packages:{returned:[pack('one')]}});
    write('dispatch-history.jsonl',{at:at(10),verdicts:[{pkg:'one',kind:'adopt'}]});
    assert.ok(cli('collect').added);
    const weekly=()=>cli('report','--rolling-days','7').tasks[0];
    const initial=weekly();
    assert.equal(initial.weekly.current.summary.firstAdopted,1);
    assert.match(initial.versions[0].version,/^[a-f0-9]{64}$/);
    write('feedback.json',{lane:'main',pkg:'two',category:'dev',adopted:false,baseline:[{lane:'main',pkg:'one'}],
      reason:'首輪採用，保留拆法',change:'維持原案'});
    const post=()=>cli('feedback','--file',file('feedback.json'));
    assert.equal(post().added,1);assert.equal(post().added,0);
    assert.equal(weekly().feedback[0].observed,null);
    write('dispatch.json',{updatedAt:at(0),packages:{returned:[pack('one'),pack('two')]}});
    fs.appendFileSync(file('dispatch-history.jsonl'),JSON.stringify({at:at(0),verdicts:[{pkg:'two',kind:'fail'}]})+'\n');
    cli('collect');
    const final=weekly();
    assert.equal(final.feedback[0].observed.adoption.first,'fail');
    assert.equal(final.feedback[0].baseline[0].adoption.first,'adopt');
    assert.equal(final.feedback[0].status,'unfinished');
    assert.ok(cli('verify').ok);
  });
}
