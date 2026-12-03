const test=require('node:test');
const assert=require('node:assert/strict');
// These tests exercise the dispatch review itself; the 3-minute re-check before it (v1.5.0) has its own test.
process.env.LONG_TASK_DISPATCH_HOLD_MS='0';
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const scripts=path.resolve(__dirname,'../codex/.agents/skills/long-task-supervisor/scripts');
const audit=require(path.join(scripts,'dispatch-audit.cjs'));
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value));
const empty=()=>({ready:[],inFlight:[],blocked:[],returned:[],completed:[],recurringRework:[]});
const snap=()=>({schemaVersion:1,executorId:'executor',planningRevision:'v1',activity:'integrating',capacity:{verified:3,evidence:['platform']},packages:empty(),updatedAt:'2026-01-01T00:00:00Z'});
const ready=(id,dependencies=[],exclusiveResources=[])=>({id,independent:true,safe:true,dependencies,exclusiveResources,evidence:['plan']});
const flight=(id,handle,exclusiveResources=[])=>({id,handle,exclusiveResources,evidence:['plan']});
function setup(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'reconcile-')),run=path.join(root,'run'),wp=path.join(root,'wp');fs.mkdirSync(run);fs.mkdirSync(wp);return {root,run,wp,binding:{executorId:'executor',allowedRoots:[root],createdAt:new Date(Date.now()-3600000).toISOString(),dispatchAudit:{enabled:true}}};}
function rollout(root,id,agentPath,active=true){const d=new Date(),dir=path.join(root,'sessions',String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0'));fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,'rollout-'+id+'.jsonl');const rows=[{type:'session_meta',payload:{id,thread_source:'subagent',parent_thread_id:'executor',agent_path:agentPath}},{timestamp:new Date().toISOString(),type:'event_msg',payload:{type:'task_started'}}];if(!active)rows.push({timestamp:new Date().toISOString(),type:'event_msg',payload:{type:'task_complete'}});fs.writeFileSync(file,rows.map(JSON.stringify).join('\n')+'\n');return file;}
test('integration still finds eligible work, counting only child seats while preserving real blocks',()=>{
 const s=snap(),claim={key:'browser:shared',kind:'browser'};s.packages.inFlight=[flight('MAIN','main',[claim]),flight('PROC','resource:tests'),flight('AGENT','/root/a')];s.packages.ready=[ready('CAN'),ready('DEPENDENT',['unfinished']),ready('BUSY',[],[claim])];
 const issue=audit.derive(s).find(x=>x.kind==='ready_capacity');assert.deepEqual(issue.affected,['CAN']);assert.equal(issue.detail.freeCapacity,2);s.packages.ready.shift();assert.equal(audit.derive(s).some(x=>x.kind==='ready_capacity'),false);
});
test('only grounded work package discrepancies are leads, and a write lock suppresses them',()=>{
 const f=setup();try{const s=snap(),anchor=path.join(f.wp,'ANCHOR.md');fs.writeFileSync(anchor,'[狀態] {"list":"inFlight","handle":"main"}\n');fs.writeFileSync(path.join(f.wp,'EXTRA.md'),'[狀態] {"list":"ready"}\n');s.packages.ready=[{...ready('ANCHOR'),evidence:[anchor]}];
 assert.deepEqual(audit.crossCheck(f.run,f.binding,s,{},[]).map(x=>[x.id,x.snapshotList,x.wpList]).sort(),[['ANCHOR','ready','inFlight'],['EXTRA',null,'ready']]);
 fs.writeFileSync(path.join(f.run,'dispatch-write.lock'),'');assert.deepEqual(audit.crossCheck(f.run,f.binding,s,{},[]),[]);fs.unlinkSync(path.join(f.run,'dispatch-write.lock'));
 s.packages.ready[0].evidence=['unverifiable'];assert.deepEqual(audit.crossCheck(f.run,f.binding,s,{},[]),[]);
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('only current unlisted direct active agents are leads, including after segment compaction',()=>{
 const f=setup();try{const s=snap(),now=Date.now(),a=(id,p,active,lastAt=now)=>({id,path:p,active,lastAt,sourceFile:id});s.packages.inFlight=[flight('MAIN','main'),flight('A','/root/known')];
 const agents=[a('1','/root/known',true),a('2','/root/finished',false),a('3','/root/child/nested',true),a('4','/root/missing',true),a('5','/root/compact',true,now-100),a('5','/root/compact',false,now)];
 assert.deepEqual(audit.crossCheck(f.run,f.binding,s,{},agents).map(x=>x.id),['/root/missing']);assert.deepEqual(audit.crossCheck(f.run,f.binding,s,{},[]),[]);
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('inspect produces one review per ongoing lead, then resolves and can reappear',()=>{
 const f=setup(),old=process.env.CODEX_HOME;process.env.CODEX_HOME=f.root;try{const s=snap();save(path.join(f.run,'dispatch.json'),s);const file=rollout(f.root,'agent-one','/root/missing');const state={};let r=audit.inspect(f.run,f.binding,state);assert.deepEqual(r.issues.map(x=>x.kind),['untracked_agent']);const event=audit.eventFor(r);assert.equal(event.kind,'dispatch_review');audit.markAnnounced(state,event);
 fs.appendFileSync(file,JSON.stringify({timestamp:new Date(Date.now()+1000).toISOString(),type:'event_msg',payload:{type:'progress'}})+'\n');r=audit.inspect(f.run,f.binding,state);assert.equal(r.newIssues.length,0);assert.equal(audit.eventFor(r),null);
 fs.appendFileSync(file,JSON.stringify({timestamp:new Date(Date.now()+2000).toISOString(),type:'event_msg',payload:{type:'task_complete'}})+'\n');r=audit.inspect(f.run,f.binding,state);assert.equal(r.resolved.length,1);assert.equal(r.issues.length,0);
 fs.appendFileSync(file,JSON.stringify({timestamp:new Date(Date.now()+3000).toISOString(),type:'event_msg',payload:{type:'task_started'}})+'\n');r=audit.inspect(f.run,f.binding,state);assert.equal(r.newIssues.length,1);assert.notEqual(r.newIssues[0].occurrence,event.issues[0].occurrence);
 }finally{if(old===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=old;fs.rmSync(f.root,{recursive:true,force:true});}
});
test('brief exposes executor activity after an empty snapshot as a lead',()=>{
 const f=setup();try{const source=path.join(f.root,'source');fs.writeFileSync(source,'criterion\n');const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
 const contract={goal:'audit dispatch',authorization:'isolated test',criteria:[{id:'A1',requirement:'audit',source:'source:1',verify:'inspect'}],sources:[{path:source,sha256:sha(source)}]};save(path.join(f.run,'contract.json'),contract);
 Object.assign(f.binding,{platform:'codex',projectRoot:f.root,supervisorId:'supervisor',contractSha256:sha(path.join(f.run,'contract.json'))});save(path.join(f.run,'binding.json'),f.binding);save(path.join(f.run,'daemon-state.json'),{phase:'watching',messages:[],lastExecutorWorkAt:Date.now()});save(path.join(f.run,'dispatch.json'),snap());
 const d=new Date(),dir=path.join(f.root,'sessions',String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0'));fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'rollout-executor.jsonl'),JSON.stringify({type:'session_meta',payload:{id:'executor'}})+'\n');
 const result=JSON.parse(execFileSync(process.execPath,[path.join(scripts,'supervise.cjs'),'brief',f.run],{env:{...process.env,CODEX_HOME:f.root},encoding:'utf8'}));assert.deepEqual(result.dispatchCrossChecks.map(x=>x.kind),['executor_activity_after_empty_snapshot']);
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
// Jay 2026-11-26 decisions 31 and 35: a package header saying the mainline holds a technical package was only a lead.
// The watcher now reads what the mainline actually did (native-watch selfWorkNotice) and, when it works with its own
// hands again in the same turn after the note, the supervisor gets one self_work review until it is ruled.
test('a package the mainline holds is no lead by itself; a repeated self-work in one turn is one dispatch review until it is ruled',()=>{
 const f=setup(),old=process.env.CODEX_HOME;process.env.CODEX_HOME=f.root;try{const s=snap();s.activity='working';const file=path.join(f.wp,'BUILD.md');s.packages.inFlight=[{...flight('BUILD','main'),evidence:[file]}];
 fs.writeFileSync(file,'[工作包] id=BUILD；類型=B 技術實作\n[狀態] {"list":"inFlight","handle":"main"}\n[可修改範圍]\nsrc/**\n[共用資源]\n無\n');
 assert.deepEqual(audit.crossCheck(f.run,f.binding,s,{},[]),[]);
 save(path.join(f.run,'dispatch.json'),s);
 const state={selfWorkEscalated:{key:'self-work-t1',turnId:'t1',hits:[{at:new Date().toISOString(),action:'改程式 src/app.js'}],at:new Date().toISOString()}};
 let r=audit.inspect(f.run,f.binding,state);
 const found=r.issues.find(x=>x.kind==='self_work');assert.deepEqual([found.affected,found.detail.turnId],[['executor'],'t1']);
 const event=audit.eventFor(r);assert.equal(event.kind,'dispatch_review');audit.markAnnounced(state,event);
 assert.equal(audit.inspect(f.run,f.binding,state).newIssues.length,0,'announced once');
 delete state.selfWorkEscalated;r=audit.inspect(f.run,f.binding,state);assert.equal(r.resolved.length,1);
 }finally{if(old===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=old;fs.rmSync(f.root,{recursive:true,force:true});}
});
test('unrecorded executor activity triggers a deduplicated review without exposing command text',()=>{
 const f=setup(),old=process.env.CODEX_HOME;process.env.CODEX_HOME=f.root;try{const s=snap();save(path.join(f.run,'dispatch.json'),s);const d=new Date(),dir=path.join(f.root,'sessions',String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0'));fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'rollout-executor.jsonl'),JSON.stringify({type:'session_meta',payload:{id:'executor'}})+'\n'+JSON.stringify({type:'response_item',payload:{type:'function_call',name:'exec_command',arguments:'PRIVATE-COMMAND'}})+'\n');
 const state={lastExecutorWorkAt:Date.now()};let r=audit.inspect(f.run,f.binding,state);assert.deepEqual(r.issues.map(x=>x.kind),['unrecorded_activity_review']);assert.equal(JSON.stringify(r).includes('PRIVATE-COMMAND'),false);audit.markAnnounced(state,audit.eventFor(r));state.lastExecutorWorkAt+=1000;r=audit.inspect(f.run,f.binding,state);assert.equal(r.newIssues.length,0);s.activity='planning';save(path.join(f.run,'dispatch.json'),s);r=audit.inspect(f.run,f.binding,state);assert.equal(r.resolved.length,1);
 }finally{if(old===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=old;fs.rmSync(f.root,{recursive:true,force:true});}
});
test('bound directory reveals an unlisted package without an evidence anchor, including waiting with another agent',()=>{
 const f=setup();try{const s=snap();s.activity='waiting';s.workPackageDirectory=f.wp;s.packages.inFlight=[flight('OTHER','/root/other')];const file=path.join(f.wp,'MISSED.md');fs.writeFileSync(file,'[工作包]\nid=MISSED\n類型:B 技術\n[狀態] {"list":"ready"}\n');save(path.join(f.run,'dispatch.json'),s);const r=audit.inspect(f.run,f.binding,{});assert.equal(r.issues.find(x=>x.kind==='snapshot_mismatch')?.affected[0],'MISSED');assert.equal(r.coverage.workPackages,'available');
 const outside=fs.mkdtempSync(path.join(os.tmpdir(),'outside-wp-'));try{const link=path.join(f.root,'wp-link');fs.symlinkSync(outside,link);s.workPackageDirectory=link;save(path.join(f.run,'dispatch.json'),s);assert.equal(audit.inspect(f.run,f.binding,{}).coverage.workPackages,'unknown');}finally{fs.rmSync(outside,{recursive:true,force:true});}
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('unavailable WP source keeps an announced lead unknown until restored and then resolved',()=>{
 const f=setup(),old=process.env.CODEX_HOME;process.env.CODEX_HOME=f.root;try{const s=snap();s.workPackageDirectory=f.wp;const file=path.join(f.wp,'MISSED.md'),hidden=path.join(f.root,'holding');fs.writeFileSync(file,'[狀態] {"list":"ready"}\n');save(path.join(f.run,'dispatch.json'),s);const state={};let r=audit.inspect(f.run,f.binding,state),event=audit.eventFor(r);assert.equal(event.issues[0].kind,'snapshot_mismatch');audit.markAnnounced(state,event);fs.renameSync(file,hidden);
 r=audit.inspect(f.run,f.binding,state);assert.deepEqual(r.unknown,event.dispatchIssueKeys);assert.equal(r.newIssues.length,0);assert.equal(r.resolved.length,0);assert.equal(audit.stillCurrent(f.run,f.binding,state,event).current,null);
 fs.renameSync(hidden,file);r=audit.inspect(f.run,f.binding,state);assert.equal(r.unknown.length,0);assert.equal(audit.stillCurrent(f.run,f.binding,state,event).current,true);s.packages.ready=[{...ready('MISSED'),evidence:[file]}];save(path.join(f.run,'dispatch.json'),s);r=audit.inspect(f.run,f.binding,state);assert.equal(r.resolved.length,1);assert.equal(audit.stillCurrent(f.run,f.binding,state,event).current,false);
 }finally{if(old===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=old;fs.rmSync(f.root,{recursive:true,force:true});}
});
test('unavailable agent source keeps an announced lead unknown until restored and then resolved',()=>{
 const f=setup(),old=process.env.CODEX_HOME;process.env.CODEX_HOME=f.root;try{const s=snap();save(path.join(f.run,'dispatch.json'),s);const file=rollout(f.root,'agent-one','/root/missing'),hidden=path.join(f.root,'holding');const state={};let r=audit.inspect(f.run,f.binding,state),event=audit.eventFor(r);audit.markAnnounced(state,event);fs.renameSync(file,hidden);r=audit.inspect(f.run,f.binding,state);assert.deepEqual(r.unknown,event.dispatchIssueKeys);assert.equal(r.newIssues.length,0);assert.equal(r.resolved.length,0);assert.equal(audit.stillCurrent(f.run,f.binding,state,event).current,null);
 fs.renameSync(hidden,file);r=audit.inspect(f.run,f.binding,state);assert.equal(r.unknown.length,0);assert.equal(audit.stillCurrent(f.run,f.binding,state,event).current,true);fs.appendFileSync(file,JSON.stringify({timestamp:new Date().toISOString(),type:'event_msg',payload:{type:'task_complete'}})+'\n');r=audit.inspect(f.run,f.binding,state);assert.equal(r.resolved.length,1);assert.equal(audit.stillCurrent(f.run,f.binding,state,event).current,false);
 }finally{if(old===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=old;fs.rmSync(f.root,{recursive:true,force:true});}
});
test('from-wp binds its real directory and rejects a symlink outside allowed roots',()=>{
 const f=setup(),external=fs.mkdtempSync(path.join(os.tmpdir(),'outside-wp-'));try{const base=path.join(f.root,'base.json');save(base,{capacity:{verified:3,evidence:['platform']}});save(path.join(f.run,'binding.json'),f.binding);execFileSync(process.execPath,[path.join(scripts,'dispatch.cjs'),'from-wp',f.run,f.root,'--base',base]);const s=JSON.parse(fs.readFileSync(path.join(f.run,'dispatch.json')));assert.equal(s.workPackageDirectory,fs.realpathSync(f.wp));
 const linkState=path.join(f.root,'linked');fs.mkdirSync(linkState);fs.symlinkSync(external,path.join(linkState,'wp'));assert.throws(()=>execFileSync(process.execPath,[path.join(scripts,'dispatch.cjs'),'from-wp',f.run,linkState],{stdio:'pipe'}));assert.equal(JSON.parse(fs.readFileSync(path.join(f.run,'dispatch.json'))).workPackageDirectory,s.workPackageDirectory);
 }finally{fs.rmSync(external,{recursive:true,force:true});fs.rmSync(f.root,{recursive:true,force:true});}
});
for(const mode of ['question','submission'])test('deferred dispatch keeps receiving '+mode+' and rechecks after source recovery',async()=>{
 const {spawn}=require('node:child_process');const f=setup();let child;try{
 const source=path.join(f.root,'source');fs.writeFileSync(source,'criterion\n');const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');const contract={goal:'audit dispatch',authorization:'isolated test',criteria:[{id:'A1',requirement:'audit',source:'source:1',verify:'inspect'}],sources:[{path:source,sha256:sha(source)}]};save(path.join(f.run,'contract.json'),contract);Object.assign(f.binding,{platform:'codex',projectRoot:f.root,supervisorId:'supervisor',callerTurnId:'supervisor-turn',contractSha256:sha(path.join(f.run,'contract.json'))});save(path.join(f.run,'binding.json'),f.binding);save(path.join(f.run,'daemon-state.json'),{phase:'starting',cursor:null,seen:[],messages:[],pending:null,inflight:null,reads:0,starts:0,lastRealEventAt:Date.now(),lastExecutorActivityAt:Date.now(),lastProgressReviewAt:Date.now(),
  // The mainline was already told about MISSED once and finished a turn without fixing it (dispatch-route.cjs, v1.29.0),
  // so this time the problem reaches the supervisor, which is the review these tests follow.
  dispatchRoute:{['snapshot_mismatch\u0000MISSED']:{toldAt:Date.now()-60000}},executorTurnEndedAt:Date.now()});
 const s=snap(),file=path.join(f.wp,'MISSED.md'),hidden=path.join(f.root,'holding');s.activity='waiting';s.workPackageDirectory=f.wp;fs.writeFileSync(file,'[狀態] {"list":"ready"}\n');save(path.join(f.run,'dispatch.json'),s);const mock=path.join(f.root,'mock.json'),sent=path.join(f.root,'sent.json'),gate=path.join(f.root,'gate');const payload=mode==='question'?{kind:'question',technical:false}:{kind:'submission',revision:'sha256:'+'a'.repeat(64),manifest:'/synthetic/manifest.json'};save(mock,{supervisorId:'supervisor',executorId:'executor',noTurnUntil:gate,final:'Synthetic event\nLONG_TASK_EVENT '+JSON.stringify(payload)});
 const env={...process.env,CODEX_HOME:f.root,CODEX_APP_TOOLS_SERVER_PATH:path.resolve(__dirname,'mock-codex-app-server.cjs'),MOCK_CODEX_FIXTURE:mock,MOCK_CODEX_SENT:sent,CODEX_SUPERVISOR_DECISION_POLL_MS:'200',CODEX_WATCH_IDLE_SLEEP_MS:'100'};const read=()=>JSON.parse(fs.readFileSync(path.join(f.run,'daemon-state.json')));const until=async(fn,label)=>{const end=Date.now()+10000;while(Date.now()<end){if(fn())return;await new Promise(r=>setTimeout(r,40));}throw Error('watcher timeout: '+label+' state='+JSON.stringify({pending:read().pending?.kind,deferred:Object.keys(read().deferredDispatch||{}),resolved:Object.keys(read().resolved||{}),error:read().error}));};
 const decide=(event,value)=>{const draft=path.join(f.run,'draft-decision-'+event.id+'.json');save(draft,{eventId:event.id,...value});execFileSync(process.execPath,[path.join(scripts,'supervise.cjs'),'decision',f.run,draft],{env,stdio:'pipe'});};
 child=spawn(process.execPath,[path.join(scripts,'native-watch.cjs'),f.run],{env,stdio:'ignore'});await until(()=>read().pending?.kind==='dispatch_review','initial dispatch');const original=read().pending;fs.renameSync(file,hidden);decide(original,{disposition:'reply',reply:'Stale dispatch advice'});await until(()=>read().deferredDispatch?.[original.id],'deferred');assert.equal(read().pending,null);await new Promise(r=>setTimeout(r,600));assert.equal(read().deferredDispatch[original.id].event.id,original.id);assert.equal(JSON.parse(fs.readFileSync(sent)).some(x=>x.includes('Stale dispatch advice')),false);
 fs.writeFileSync(gate,'go');if(mode==='question')fs.renameSync(hidden,file);await until(()=>read().pending?.kind===mode,'executor event');const next=read().pending;assert.equal(next.kind,mode);decide(next,{disposition:'observe',reason:'Synthetic event handled'});await until(()=>read().resolved?.[next.id],'executor handled');assert.ok(read().deferredDispatch[original.id]||read().pending?.previousEventId===original.id);
 if(mode==='submission'){fs.writeFileSync(hidden,'[狀態] {"list":"completed"}\n');s.packages.completed=[{id:'MISSED',acceptanceIds:[],evidence:[file]}];save(path.join(f.run,'dispatch.json'),s);fs.renameSync(hidden,file);}
 if(mode==='question'){
  await until(()=>read().pending?.previousEventId===original.id,'fresh review');assert.equal(read().pending.kind,'dispatch_review');assert.equal(read().resolved[original.id].deferredTo,read().pending.id);assert.equal(JSON.parse(fs.readFileSync(sent)).some(x=>x.includes('Stale dispatch advice')),false);
 }else{
  await until(()=>read().resolved?.[original.id]?.obsolete===true,'resolved after recovery');assert.equal(read().pending?.previousEventId,undefined);assert.equal(JSON.parse(fs.readFileSync(sent)).some(x=>x.includes('Stale dispatch advice')),false);
 }
 }finally{if(child&&child.exitCode===null){child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));}fs.rmSync(f.root,{recursive:true,force:true});}
});

for(const mode of ['question'])test('paused run defers renewed dispatch until resume, while preserving executor events',async()=>{
 const {spawn}=require('node:child_process');const f=setup();let child;try{
 const source=path.join(f.root,'source');fs.writeFileSync(source,'criterion\n');const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');const contract={goal:'audit dispatch',authorization:'isolated test',criteria:[{id:'A1',requirement:'audit',source:'source:1',verify:'inspect'}],sources:[{path:source,sha256:sha(source)}]};save(path.join(f.run,'contract.json'),contract);Object.assign(f.binding,{platform:'codex',projectRoot:f.root,supervisorId:'supervisor',callerTurnId:'supervisor-turn',contractSha256:sha(path.join(f.run,'contract.json'))});save(path.join(f.run,'binding.json'),f.binding);save(path.join(f.run,'daemon-state.json'),{phase:'starting',cursor:null,seen:[],messages:[],pending:null,inflight:null,reads:0,starts:0,lastRealEventAt:Date.now(),lastExecutorActivityAt:Date.now(),lastProgressReviewAt:Date.now(),
  // The mainline was already told about MISSED once and finished a turn without fixing it (dispatch-route.cjs, v1.29.0),
  // so this time the problem reaches the supervisor, which is the review these tests follow.
  dispatchRoute:{['snapshot_mismatch\u0000MISSED']:{toldAt:Date.now()-60000}},executorTurnEndedAt:Date.now()});
 const s=snap(),file=path.join(f.wp,'MISSED.md'),hidden=path.join(f.root,'holding');s.activity='waiting';s.workPackageDirectory=f.wp;fs.writeFileSync(file,'[狀態] {"list":"ready"}\n');save(path.join(f.run,'dispatch.json'),s);const mock=path.join(f.root,'mock.json'),sent=path.join(f.root,'sent.json'),gate=path.join(f.root,'gate');const payload=mode==='question'?{kind:'question',technical:false}:{kind:'submission',revision:'sha256:'+'a'.repeat(64),manifest:'/synthetic/manifest.json'};save(mock,{supervisorId:'supervisor',executorId:'executor',noTurnUntil:gate,final:'Synthetic event\nLONG_TASK_EVENT '+JSON.stringify(payload)});
 const env={...process.env,CODEX_HOME:f.root,CODEX_APP_TOOLS_SERVER_PATH:path.resolve(__dirname,'mock-codex-app-server.cjs'),MOCK_CODEX_FIXTURE:mock,MOCK_CODEX_SENT:sent,CODEX_SUPERVISOR_DECISION_POLL_MS:'200',CODEX_WATCH_IDLE_SLEEP_MS:'100'};const read=()=>JSON.parse(fs.readFileSync(path.join(f.run,'daemon-state.json')));const until=async(fn,label)=>{const end=Date.now()+10000;while(Date.now()<end){if(fn())return;await new Promise(r=>setTimeout(r,40));}throw Error('watcher timeout: '+label+' state='+JSON.stringify({pending:read().pending?.kind,deferred:Object.keys(read().deferredDispatch||{}),resolved:Object.keys(read().resolved||{}),error:read().error}));};
 const decide=(event,value)=>{const draft=path.join(f.run,'draft-decision-'+event.id+'.json');save(draft,{eventId:event.id,...value});execFileSync(process.execPath,[path.join(scripts,'supervise.cjs'),'decision',f.run,draft],{env,stdio:'pipe'});};
 child=spawn(process.execPath,[path.join(scripts,'native-watch.cjs'),f.run],{env,stdio:'ignore'});await until(()=>read().pending?.kind==='dispatch_review','initial dispatch');const original=read().pending;fs.renameSync(file,hidden);decide(original,{disposition:'reply',reply:'Stale dispatch advice'});await until(()=>read().deferredDispatch?.[original.id],'deferred');assert.equal(read().pending,null);await new Promise(r=>setTimeout(r,600));assert.equal(read().deferredDispatch[original.id].event.id,original.id);assert.equal(JSON.parse(fs.readFileSync(sent)).some(x=>x.includes('Stale dispatch advice')),false);
 fs.writeFileSync(gate,'go');await until(()=>read().pending?.kind===mode,'executor event');const next=read().pending;assert.equal(next.kind,mode);decide(next,{disposition:'observe',reason:'Synthetic event handled'});await until(()=>read().resolved?.[next.id],'executor handled');assert.ok(read().deferredDispatch[original.id]);
 if(mode==='question')fs.writeFileSync(path.join(f.run,'PAUSED.json'),'{}');
 if(mode==='submission'){s.packages.ready=[{...ready('MISSED'),evidence:[file]}];save(path.join(f.run,'dispatch.json'),s);}fs.renameSync(hidden,file);
 if(mode==='question'){
  await new Promise(r=>setTimeout(r,1000));assert.equal(read().pending,null,'paused supervisor must not be woken');fs.unlinkSync(path.join(f.run,'PAUSED.json'));
  await until(()=>read().pending?.previousEventId===original.id,'fresh review');assert.equal(read().pending.kind,'dispatch_review');assert.equal(read().resolved[original.id].deferredTo,read().pending.id);assert.equal(JSON.parse(fs.readFileSync(sent)).some(x=>x.includes('Stale dispatch advice')),false);
 }else{
  await until(()=>read().resolved?.[original.id]?.obsolete===true,'resolved after recovery');assert.equal(read().pending?.previousEventId,undefined);assert.equal(JSON.parse(fs.readFileSync(sent)).some(x=>x.includes('Stale dispatch advice')),false);
 }
 }finally{if(child&&child.exitCode===null){child.kill('SIGTERM');await new Promise(resolve=>child.once('exit',resolve));}fs.rmSync(f.root,{recursive:true,force:true});}
});
test('in-flight handle differences and completed or archived work are grounded mismatch leads',()=>{
 const f=setup(),old=process.env.CODEX_HOME;process.env.CODEX_HOME=f.root;try{const s=snap(),file=path.join(f.wp,'A.md');s.workPackageDirectory=f.wp;s.packages.inFlight=[{...flight('A','main'),evidence:[file]}];const write=(list,handle)=>fs.writeFileSync(file,'[工作包] id=A；類型=B 技術\n[狀態] '+JSON.stringify({list,...(handle?{handle}:{})})+'\n');write('inFlight','main');save(path.join(f.run,'dispatch.json'),s);const state={};let r=audit.inspect(f.run,f.binding,state);
 write('inFlight','/root/a');r=audit.inspect(f.run,f.binding,state);let m=r.issues.find(x=>x.kind==='snapshot_mismatch');assert.equal(m.detail.wpHandle,'/root/a');assert.equal(m.detail.snapshotHandle,'main');
 s.packages.inFlight=[];s.packages.ready=[{...ready('A'),evidence:[file]}];save(path.join(f.run,'dispatch.json'),s);for(const list of ['completed','archived']){write(list);r=audit.inspect(f.run,f.binding,state);m=r.issues.find(x=>x.kind==='snapshot_mismatch');assert.equal(m.detail.wpList,list);assert.equal(m.detail.snapshotList,'ready');}
 }finally{if(old===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=old;fs.rmSync(f.root,{recursive:true,force:true});}
});
test('a corrupt snapshot makes every prior dispatch event unknown until recovery',()=>{
 const f=setup(),old=process.env.CODEX_HOME;process.env.CODEX_HOME=f.root;try{const s=snap();s.packages.ready=[ready('A')];const file=path.join(f.run,'dispatch.json');save(file,s);const state={};let r=audit.inspect(f.run,f.binding,state),event=audit.eventFor(r);assert.equal(event.issues[0].kind,'ready_capacity');audit.markAnnounced(state,event);fs.writeFileSync(file,'invalid json');r=audit.inspect(f.run,f.binding,state);assert.ok(r.unknown.includes(event.dispatchIssueKeys[0]));assert.equal(r.resolved.length,0);assert.equal(audit.stillCurrent(f.run,f.binding,state,event).current,null);
 save(file,s);assert.equal(audit.stillCurrent(f.run,f.binding,state,event).current,true);s.packages.ready=[];save(file,s);assert.equal(audit.stillCurrent(f.run,f.binding,state,event).current,false);
 }finally{if(old===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=old;fs.rmSync(f.root,{recursive:true,force:true});}
});
test('writer and audit agree on the package id when its filename is different',()=>{
 const f=setup(),old=process.env.CODEX_HOME;process.env.CODEX_HOME=f.root;try{const file=path.join(f.wp,'alias.md'),base=path.join(f.root,'base.json');fs.writeFileSync(file,'[工作包] id=B；類型=B 技術\n[狀態] {"list":"inFlight","handle":"main"}\n');save(base,{capacity:{verified:3,evidence:['platform']}});save(path.join(f.run,'binding.json'),f.binding);execFileSync(process.execPath,[path.join(scripts,'dispatch.cjs'),'from-wp',f.run,f.root,'--base',base]);const r=audit.inspect(f.run,f.binding,{});assert.equal(r.snapshot.packages.inFlight[0].id,'B');assert.equal(r.issues.some(x=>x.kind==='snapshot_mismatch'),false);
 }finally{if(old===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=old;fs.rmSync(f.root,{recursive:true,force:true});}
});
test('both platforms keep invalid snapshot content out of review events',()=>{
 const f=setup(),old=process.env.CODEX_HOME;process.env.CODEX_HOME=f.root;try{const file=path.join(f.run,'dispatch.json'),secret='synthetic-private-marker-8g7f6e5d';fs.writeFileSync(file,'{"bad":"'+secret+'", broken');for(const location of [scripts,path.resolve(__dirname,'../claude-code/.claude/skills/long-task-supervisor/scripts')]){const helper=require(path.join(location,'dispatch-audit.cjs')),r=helper.inspect(f.run,f.binding,{}),event=helper.eventFor(r),item=event.issues.find(x=>x.kind==='snapshot_invalid');assert.ok(item);assert.equal(JSON.stringify(event).includes(secret),false);assert.equal(item.detail.source,file);assert.equal(item.detail.sha256,crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'));assert.ok(fs.readFileSync(file,'utf8').includes(secret),'original source remains available for authorized investigation');}
 }finally{if(old===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=old;fs.rmSync(f.root,{recursive:true,force:true});}
});


// Jay 2026-11-28 3A: a subagent that builds an image again in the same turn after the watcher's note is one dispatch
// review (native-watch subagentBuildNotice), until it is ruled.
test('a subagent image build repeated after the note is one dispatch review until it is ruled',()=>{
 const f=setup(),old=process.env.CODEX_HOME;process.env.CODEX_HOME=f.root;try{const s=snap();save(path.join(f.run,'dispatch.json'),s);
 const state={subagentBuildEscalated:{key:'subagent-image-a1',agent:'/root/builder',turnId:'t1',builds:[{at:new Date().toISOString(),command:'docker buildx build -t bpm-app:1 .'}],at:new Date().toISOString()}};
 let r=audit.inspect(f.run,f.binding,state);
 const found=r.issues.find(x=>x.kind==='subagent_build');assert.deepEqual([found.affected,found.detail.turnId],[['/root/builder'],'t1']);
 const event=audit.eventFor(r);assert.equal(event.kind,'dispatch_review');audit.markAnnounced(state,event);
 assert.equal(audit.inspect(f.run,f.binding,state).newIssues.length,0,'announced once');
 delete state.subagentBuildEscalated;r=audit.inspect(f.run,f.binding,state);assert.equal(r.resolved.length,1);
 }finally{if(old===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=old;fs.rmSync(f.root,{recursive:true,force:true});}
});
// Jay 2026-11-30 item 7 A: a database write on a production host again in the same turn after the watcher's note is one
// dispatch review (native-watch productionWriteNotice), until it is ruled.
test('a production database write repeated after the note is one dispatch review until it is ruled',()=>{
 const f=setup(),old=process.env.CODEX_HOME;process.env.CODEX_HOME=f.root;try{const s=snap();save(path.join(f.run,'dispatch.json'),s);
 const state={productionWriteEscalated:{key:'production-write-a1',agent:'主線',turnId:'t1',commands:[{at:new Date().toISOString(),command:'ssh ops-accounting psql -c "delete from vouchers"'}],at:new Date().toISOString()}};
 let r=audit.inspect(f.run,f.binding,state);
 const found=r.issues.find(x=>x.kind==='production_write');assert.deepEqual([found.affected,found.detail.turnId],[['主線'],'t1']);
 const event=audit.eventFor(r);assert.equal(event.kind,'dispatch_review');audit.markAnnounced(state,event);
 assert.equal(audit.inspect(f.run,f.binding,state).newIssues.length,0,'announced once');
 delete state.productionWriteEscalated;r=audit.inspect(f.run,f.binding,state);assert.equal(r.resolved.length,1);
 }finally{if(old===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=old;fs.rmSync(f.root,{recursive:true,force:true});}
});
