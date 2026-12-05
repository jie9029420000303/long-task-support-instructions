// Repeatable, redacted projections of original rulings and test reports; no customer records or credentials.
// Set BOTH V7_REPLAY_JULIE and V7_REPLAY_WEBRPA to the respective historical project roots to authenticate
// the originals before replay; V7_REPLAY_WEBRPA_GIT also checks the two actual Git objects.
// Every generated event, simulated delivery and work package lives in a temporary run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawn,spawnSync,execFileSync} = require('node:child_process');
const {once} = require('node:events');
const {julie, webrpa} = require('./fixtures/v132-project-cases.json');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const save = (file, value) => {fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n'); return file;};
const text = file => fs.readFileSync(file, 'utf8');
const projectRoots = [process.env.V7_REPLAY_JULIE, process.env.V7_REPLAY_WEBRPA];
// In the private replay load the full, locked wording (including amendments) and the exact
// supervisor-prepared timing input. Public CI preserves all 205 clause IDs and stage assignments
// but uses generic wording, so no private contract texts are shipped in the repository.
function timingInventory(project,scripts,examples) {
  const timing=project.timing;
  const expected=Object.entries(timing.stages).flatMap(([checkAt,ids])=>ids.map(id=>({id,checkAt})));
  if(!projectRoots.some(Boolean)) {
    const criteria=expected.map(({id})=>({id,requirement:examples[id]||'Portable replay clause '+id,verify:'Verify the evidence for '+id}));
    const plan=expected.map((row,index)=>({...row,sourceQuote:criteria[index].verify}));
    return {criteria,plan};
  }
  assert.ok(projectRoots.every(Boolean));
  const isJulie=project===julie;
  const root=projectRoots[isJulie?0:1];
  const directory=isJulie?'.codex/long-task-supervisor/20261202-julie-v170':'scratchpad/學習模式_開發監督_20261201/run-20261201';
  const run=path.join(root,directory);
  const planFile=isJulie?path.join(root,'.codex/long-task/2026-12-02-julie-v170/results/Julie驗證時機_原監督登記_20261205.json'):
    path.join(run,'WebRPA學習模式_V7驗證時機盤點_20261205_V1.json');
  assert.equal(hash(planFile),timing.planSha256);
  assert.equal(hash(path.join(run,'contract.json')),timing.contractSha256);
  const contract=require(path.join(scripts,'contract-state.cjs')).effective(run,read(path.join(run,'binding.json')));
  assert.equal(contract.contractStateSha256,timing.stateSha256);
  const plan=read(planFile).criteria;
  assert.deepEqual(plan.map(({id,checkAt})=>({id,checkAt})).sort((a,b)=>a.id.localeCompare(b.id)),
    expected.sort((a,b)=>a.id.localeCompare(b.id)));
  assert.equal(plan.length,contract.criteria.length);
  const criteria=contract.criteria.map(({id,requirement,verify})=>({id,requirement,verify}));
  for(const {id,sourceQuote} of plan){
    const row=criteria.find(item=>item.id===id);
    assert.ok(row && [row.requirement,row.verify].some(value=>value.includes(sourceQuote)),id+' timing was quoted from the effective contract');
  }
  return {criteria,plan};
}
if (projectRoots.some(Boolean)) {
  test('authenticate archived Julie decisions and WebRPA lane/machine evidence before using their projections', () => {
    assert.ok(projectRoots.every(Boolean), 'set both historical project roots');
    const jr = path.join(projectRoots[0], '.codex/long-task-supervisor/20261202-julie-v170');
    const jstate = path.join(projectRoots[0], '.codex/long-task/2026-12-02-julie-v170');
    const wr = path.join(projectRoots[1], 'scratchpad/學習模式_開發監督_20261201/run-20261201');
    const wstate = path.join(projectRoots[1], '.codex/long-task/2026-12-01-learning-mode');
    for (const record of [julie.partial, julie.failure]) {
      const pointer = read(path.join(jr, 'committed-decision-' + record.eventId + '.json'));
      const file = path.join(jr, pointer.snapshotName);
      assert.equal(pointer.snapshotSha256, record.snapshotSha256);
      assert.equal(hash(file), record.snapshotSha256);
      const decision = read(file).decision;
      assert.ok(decision.reply.includes(record.commit));
      if (record === julie.partial) assert.deepEqual(decision.packageRulings, record.packageRulings);
      else {
        assert.deepEqual(decision.packageRulings, [{id:record.package, accepted:[], failed:[record.criterion], remaining:[]}]);
        assert.ok(decision.reply.includes('25 筆只有 5 筆') && decision.reply.includes('至少 90%'));
        assert.equal(hash(path.join(jstate, 'results/WP-S45RETEST-v2.md')), record.reportSha256);
      }
    }
    for(const row of julie.seg3a){
      const marker=read(path.join(jr,'committed-decision-'+row.eventId+'.json'));
      const decisionFile=path.join(jr,marker.snapshotName);
      assert.equal(hash(decisionFile),row.snapshotSha256);
      const decision=read(decisionFile).decision;
      assert.ok(decision.reply.includes(row.commit));
      const pkg=decision.packageRulings.find(item=>item.id==='WP-SEG3ASUB');
      assert.deepEqual(pkg.accepted,row.accepted);
      assert.deepEqual(pkg.remaining,row.remaining);
    }
    const handoffs = text(path.join(wr,'lane-handoffs.jsonl')).trim().split('\n').map(JSON.parse);
    assert.ok(handoffs.some(row => row.lane === webrpa.lane && row.segment === webrpa.segment &&
      row.branch === webrpa.branch && webrpa.sourceCommit.startsWith(row.commit)));
    for (const kind of ['test','review']) {
      const row=webrpa.pairedReview[kind];
      const original=path.join(wstate+'-lane-c','evidence',row.package,'report.md');
      assert.equal(hash(original),row.reportSha256);
      assert.ok(text(original).includes(webrpa.pairedReview.commit.slice(0,7)));
      if(kind==='test') assert.match(text(original),/T-04 期望 FAILED，實際 SUCCEEDED/);
      else assert.match(text(original),/沒有擋功能的缺陷（0 項）/);
    }
    const pack = path.join(wstate+'-lane-c', 'wp', webrpa.sharedOnly.package+'.md');
    assert.equal(hash(pack), webrpa.sharedOnly.workPackageSha256);
    assert.match(text(pack), /^\[驗收條目\] D7$/m);
    assert.match(text(pack), /win-2/);
    const smoke = path.join(wstate,'evidence/WP-S2-SMOKE-C18/report.md');
    assert.equal(hash(smoke), webrpa.smoke.reportSha256);
    assert.match(text(smoke), /250509c/);
    assert.match(text(smoke), /win-2 未碰/);
    assert.match(text(smoke), /N7 五欄全等/);
    const fieldProof=path.join(path.dirname(smoke),'n7-c18smoke.json');
    assert.equal(hash(fieldProof),webrpa.smoke.rawSha256);
    assert.equal(Object.keys(read(fieldProof).fields).length,webrpa.smoke.matchingFields);
    const integrated = path.join(wstate,'evidence/WP-INTEG-C18TEST/report.md');
    assert.equal(hash(integrated), webrpa.integration.reportSha256);
    assert.match(text(integrated), /b37c725（c18） \| 0 過 4 敗/);
    assert.match(text(integrated), /428b62e \| 4 過 0 敗/);
  });
}

const platforms = [
  ['codex','codex/.agents'],
  ['claude-code','claude-code/.claude']
];

function isolated(t, platform, directory, criteria, segment, project) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v7-project-replay-')));
  t.after(() => fs.rmSync(root, {recursive:true,force:true}));
  const run = path.join(root, 'run');
  const wp = path.join(root, 'wp');
  const scripts = path.resolve(__dirname, '..', directory, 'skills/long-task-supervisor/scripts');
  fs.mkdirSync(run); fs.mkdirSync(wp);
  const history=timingInventory(project,scripts,criteria);
  const source = save(path.join(root,'contract-source.json'), history.criteria);
  const contract = {goal:'Replay the case in isolation',authorization:'Local isolated records only',
    sources:[{path:source,sha256:hash(source)}],
    criteria:history.criteria.map(row=>({...row,source:'contract-source:'+row.id}))};
  const contractFile = save(path.join(run,'contract.json'), contract);
  const executorId = crypto.randomUUID(), supervisorId = crypto.randomUUID();
  const binding = {platform,supervisorId,executorId,executorDesktopId:'local_'+executorId,
    projectRoot:root,allowedRoots:[root],contractSha256:hash(contractFile),executorLog:path.join(root,'executor.jsonl'),
    dispatchAudit:{enabled:true,snapshot:'dispatch.json'}};
  fs.writeFileSync(binding.executorLog,'');
  save(path.join(run,'binding.json'), binding);
  save(path.join(run,'daemon-state.json'), {phase:'watching',seen:[],messages:[],pending:null,inflight:null});
  save(path.join(run,'deploy.json'), {deploy:null,at:new Date().toISOString()});
  save(path.join(run,'segments.json'), {schemaVersion:1,segments:[{id:segment,criteria:Object.keys(criteria),dependsOn:[]}]});
  const base = save(path.join(root,'base.json'),{capacity:{verified:4,evidence:['isolated replay']}});
  const env = {HOME:root, PATH:process.env.PATH, TMPDIR:os.tmpdir(), CODEX_HOME:root, CLAUDE_CONFIG_DIR:root,
    LONG_TASK_REGISTER:'0',LANG:'en_US.UTF-8'};
  const callerVar=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
  const call = (script,...args) => {
    let caller;
    if(script==='supervise.cjs')caller=supervisorId;
    if(script==='lane-delivery.cjs')caller=read(path.join(args[1],'binding.json')).executorId;
    return spawnSync(process.execPath,[path.join(scripts, script),...args],{
      cwd:root,env:caller?{...env,[callerVar]:caller}:env,encoding:'utf8',timeout:10000
    });
  };
  const success = result => {
    assert.equal(result.error,undefined);
    assert.equal(result.status,0,result.stderr || result.stdout);
    return result.stdout.trim();
  };
  const plan=save(path.join(root,'supervisor-timing-inventory.json'),{criteria:history.plan});
  success(call('supervise.cjs','verification-plan',run,plan));
  const recorded=read(path.join(run,'verification-timing.json'));
  assert.equal(Object.keys(recorded).length,history.plan.length);
  for(const row of history.plan) {
    assert.equal(recorded[row.id].checkAt,row.checkAt);
    assert.equal(recorded[row.id].sourceQuote,row.sourceQuote);
  }
  function writePackage(id, ids) {
    fs.writeFileSync(path.join(wp,id+'.md'),[
      '[工作包] id='+id+'；類型=B 實作','[驗收條目] '+ids.join(' '),'[區段] '+segment,
      '[狀態] '+JSON.stringify({list:'returned',handle:'agent:'+id,integrated:true,resultEvidence:[source]})
    ].join('\n')+'\n');
  }
  return {root,run,wp,base,binding,source,contract,call,success,writePackage,scripts,env};
}

function pending(f, event) {
  const state = path.join(f.run, 'daemon-state.json');
  save(state,{...read(state),pending:event});
  require(path.join(f.scripts,'review-context.cjs')).persist(f.run,event);
}
function submit(f, eventId, commit, review, files) {
  const input = save(path.join(f.root,'review-'+eventId+'.json'),review);
  const manifest = path.join(f.root,'manifest-'+eventId+'.json');
  const output = f.success(f.call('candidate.cjs',f.run,f.root,Object.keys(review.packageCriteria).join(','),
    manifest,'--not-git',commit,'--review',input,...files));
  const sent = JSON.parse(output.slice('LONG_TASK_EVENT '.length));
  const event = {...sent,id:eventId};
  pending(f,event);
  f.success(f.call('supervise.cjs','context',f.run,event.id));
  return event;
}
function ruling(f, event, packageRulings, reply, reject) {
  const marker = 'LONG_TASK_DELIVERY:'+event.id;
  const file = save(path.join(f.run,'draft-decision-'+event.id+'.json'), {
    eventId:event.id, disposition:reject?'reject':'reply',revision:event.revision,reply,packageRulings,
    instruction:{what:reply,doneWhen:'Evidence and ruling recorded',deadlineMinutes:5},
    delivery:{marker,status:'queued',messageId:'isolated-'+event.id}
  });
  return {file,run:()=>f.call('supervise.cjs','decision',f.run,file)};
}

for (const [platform, directory] of platforms) {
  test(platform+' / Julie: partial review followed by an evidenced failure; a transport retry cannot start a second research round',t=>{
    const threshold = julie.failure.thresholdPercent;
    const requirement = 'At least '+threshold+' percent of found entries have valid citations';
    const f = isolated(t,platform,directory,{'S4-10':'Review runs to completion','S4-5':requirement,'S4-2':'Require evidence before acceptance'},'SEG4B',julie);
    const rows = julie.partial.packageRulings;
    const coverage = Object.fromEntries(rows.map(row=>[row.id,[...row.accepted,...row.remaining]]));
    for(const [id,criteria] of Object.entries(coverage)) f.writePackage(id,criteria);
    // Only the actually supported row is sent. The other historical rows have no valid evidence yet.
    const accepted = rows.find(row=>row.accepted.length);
    const partialProof = save(path.join(f.root,'partial-evidence.json'),julie.partial);
    f.success(f.call('dispatch.cjs','from-wp',f.run,f.root,'--base',f.base));
    const partial = submit(f,julie.partial.eventId,julie.partial.commit,{
      packageCriteria:{[accepted.id]:accepted.accepted},intent:{'S4-10':'pass'},
      evidence:{'S4-10':[partialProof]},evidenceOnly:true
    },[partialProof]);
    const outside = ruling(f,partial,[{...accepted,accepted:['S4-10','S4-5']}],'Incorrectly accept an unsent row',false);
    assert.notEqual(outside.run().status,0,'another historical criterion cannot pass on this submission');
    f.success(ruling(f,partial,[accepted],'Evidence supports this one criterion',false).run());
    const journal = path.join(f.run,'acceptance-history.jsonl');
    const failures=()=>fs.existsSync(journal)?text(journal).trim().split('\n').filter(Boolean).map(JSON.parse)
      .filter(row=>row.kind==='verdict' && row.outcome==='FAIL' && row.criterionId===julie.failure.criterion):[];
    assert.equal(failures().length,0);
    const id = julie.failure.criterion;
    // The original failure used one package. Add a second package sharing the SAME report as an explicit
    // adversarial variation. Both correct rulings describe one failed criterion / one event.
    const packages = [julie.failure.package,'WP-REPLAY-SHARED-EVIDENCE'];
    packages.forEach(pkg=>f.writePackage(pkg,[id]));
    f.success(f.call('dispatch.cjs','from-wp',f.run,f.root,'--base',f.base));
    const evidence = save(path.join(f.root,'found-citation-count.json'),julie.failure);
    const failure = submit(f,julie.failure.eventId,julie.failure.commit,{
      packageCriteria:Object.fromEntries(packages.map(pkg=>[pkg,[id]])),intent:{[id]:'fail'},
      evidence:{[id]:[evidence]},evidenceOnly:true
    },[evidence]);
    const actual = julie.failure.accepted+'/'+julie.failure.found;
    const basis = {id,requirement:f.contract.criteria.find(row=>row.id===id).requirement,expected:'at least '+threshold+'%',actual,evidence:[evidence]};
    const decision = ruling(f,failure,packages.map(pkg=>({id:pkg,accepted:[],remaining:[],failed:[id],failureBasis:[basis]})),
      'The attached original records '+actual+' accepted, under '+threshold+'%.',true);
    f.success(decision.run());
    assert.equal(failures().length,1,'one measured failure even when two packages refer to it');
    f.success(decision.run());
    assert.equal(failures().length,1,'process restart and redelivery cannot create another failure');
  });
}

// Replay the same document-only evidence trail without turning a prior PASS into a requirement
// to rerun everything. The transport callback and package IDs below are isolated replay inputs.
for(const [platform,directory] of platforms){
  test(platform+' / Julie SEG3A: three actual rulings preserve the first PASS and collect only newly supported evidence',t=>{
    const f=isolated(t,platform,directory,{'S3-1':'Results include file and line references','S3-2':'Specification entry checks the submitted document'},'SEG3A',julie);
    const proof=save(path.join(f.root,'first-evidence.json'),julie.seg3a[0]);
    const records=[];
    for(const [index,row] of julie.seg3a.entries()){
      const ids=index===0?['S3-1','S3-2']:index===1?['S3-1']:['S3-2'];
      const packageId='WP-SEG3ASUB-'+index;
      f.writePackage(packageId,ids);
      f.success(f.call('dispatch.cjs','from-wp',f.run,f.root,'--base',f.base));
      const newProof=save(path.join(f.root,'v'+index+'-evidence.json'),row);
      const input={packageCriteria:{[packageId]:ids},intent:Object.fromEntries(ids.map(id=>[id,row.accepted.includes(id)?'pass':'remaining'])),
        evidence:Object.fromEntries(ids.map(id=>[id,id==='S3-1'?[proof]:[newProof]]))};
      const event=submit(f,row.eventId,row.commit,input,[...new Set(Object.values(input.evidence).flat())]);
      const scoped=[{id:packageId,accepted:ids.filter(id=>row.accepted.includes(id)),remaining:ids.filter(id=>row.remaining.includes(id))}];
      f.success(ruling(f,event,scoped,'Judge the submitted evidence for the bound version only',false).run());
      records.push(read(event.manifest));
    }
    assert.deepEqual(records[0].review.criteria,['S3-1','S3-2']);
    assert.deepEqual(records[1].review.evidence['S3-1'],records[0].review.evidence['S3-1']);
    assert.deepEqual(records[2].review.criteria,['S3-2']);
    assert.equal(fs.existsSync(path.join(f.run,'acceptance-history.jsonl')),false,'remaining evidence did not count as a quality failure');
  });
}

// Run the actual platform watcher. Only the desktop transport is replaced in the temp run.
async function deliverViaWatcher(f,laneRun,binding,shared,recipient=f.binding) {
  const supervisorLog=path.join(f.root,'supervisor.jsonl');
  fs.writeFileSync(supervisorLog,'');
  const prompt=path.join(laneRun,'executor-prompt.txt');
  fs.writeFileSync(prompt,'Isolated replay of shared machine handoff.');
  Object.assign(binding,{promptSha256:hash(prompt),callerTurnId:'replay-turn',createdAt:new Date().toISOString(),supervisorLog});
  save(path.join(laneRun,'binding.json'),binding);
  save(path.join(laneRun,'daemon-state.json'),{phase:'starting',cursor:null,seen:[],messages:[],pending:null,
    inflight:null,reads:0,starts:0,executorOffset:0,supervisorOffset:0,lastProgressReviewAt:Date.now()});
  const final='Shared machine check requested.\nLONG_TASK_EVENT '+JSON.stringify(shared.event);
  if(binding.platform==='claude-code'){
    const uid=crypto.randomUUID();
    fs.appendFileSync(binding.executorLog,[
      {type:'assistant',uuid:uid,timestamp:new Date().toISOString(),message:{id:uid,stop_reason:'end_turn',content:[{type:'text',text:final}]}},
      {type:'user',message:{content:'next turn'}}
    ].map(JSON.stringify).join('\n')+'\n');
    const wake=f.success(f.call('claude-watch.cjs',laneRun));
    const event=JSON.parse(wake.split('\n').find(line=>line.startsWith('LONG_TASK_WAKE ')).slice('LONG_TASK_WAKE '.length));
    assert.equal(event.kind,'lane_ready');
    const context=JSON.parse(f.success(f.call('supervise.cjs','context',laneRun,event.id)));
    assert.equal(context.laneRoute.executorDesktopId,recipient.executorDesktopId);
    assert.ok(context.laneRoute.message.includes(shared.id));
    const file=path.join(laneRun,'desktop-ruling.json');
    const decision={eventId:event.id,disposition:'observe',reason:'Forwarded the single test to the designated integrating line'};
    save(file,decision);
    assert.match(f.call('supervise.cjs','decision',laneRun,file).stderr,/laneDelivery/,'the supervisor must forward Claude desktop events');
    save(file,{...decision,laneDelivery:{status:'delivered',messageId:'isolated-'+event.id}});
    f.success(f.call('supervise.cjs','decision',laneRun,file));
  }else{
    const fixture=save(path.join(f.root,'mock-desktop.json'),{supervisorId:binding.supervisorId,executorId:binding.executorId,final});
    const sent=path.join(f.root,'outbox.json');
    const env={...f.env,CODEX_APP_TOOLS_SERVER_PATH:path.join(__dirname,'mock-codex-app-server.cjs'),MOCK_CODEX_FIXTURE:fixture,
      MOCK_CODEX_SENT:sent,CODEX_WATCH_IDLE_SLEEP_MS:'10',LONG_TASK_RECEIPT_RETRY_MS:'100'};
    const child=spawn(process.execPath,[path.join(f.scripts,'native-watch.cjs'),laneRun],{cwd:f.root,env,stdio:['ignore','pipe','pipe']});
    let error='';child.stderr.on('data',x=>{error+=x;});child.stdout.resume();
    const exited=once(child,'exit');
    try{
      const key=shared.event.resultId?'lane-result-'+shared.id+'-'+shared.event.resultId:'lane-ready-'+shared.id;
      const receipt=path.join(laneRun,'receipt-'+key+'.json');
      const deadline=Date.now()+10000;
      while(!fs.existsSync(receipt) && child.exitCode===null && Date.now()<deadline) await new Promise(r=>setTimeout(r,30));
      assert.ok(fs.existsSync(receipt),'expected real watcher receipt: '+error+' / '+text(path.join(laneRun,'daemon-state.json')).slice(-1200));
      const delivered=read(receipt);
      const sends=read(sent+'.args.json').filter(row=>row.prompt.includes(shared.id));
      assert.equal(sends.length,1);
      assert.equal(sends[0].threadId,recipient.executorId);
      assert.equal(delivered.target,recipient.executorId);
      assert.equal(delivered.confirmed,true);
    }finally{
      if(child.exitCode===null)child.kill('SIGTERM');
      const force=setTimeout(()=>child.kill('SIGKILL'),2000);
      try{await exited;}finally{clearTimeout(force);}
    }
  }
}

for (const [platform, directory] of platforms) {
  test(platform+' / WebRPA: a win-1 smoke or a late older review cannot sign off the win-2 interruption check; failed local tests stay with the section',async t=>{
    const {lane,segment,sourceCommit,sharedOnly,smoke,pairedReview} = webrpa;
    const id = sharedOnly.criterion;
    const f = isolated(t,platform,directory,{[id]:'After an interrupted write, read back the external outcome before retry'},segment,webrpa);
    const laneRun = path.join(f.run,'lanes',lane);
    fs.mkdirSync(laneRun,{recursive:true});
    const executor = crypto.randomUUID();
    const binding = {...f.binding,executorId:executor,executorDesktopId:'local_'+executor,
      lane:{id:lane,task:f.run,integratorId:f.binding.executorId,environment:null}};
    save(path.join(laneRun,'binding.json'),binding);
    fs.copyFileSync(path.join(f.run,'contract.json'),path.join(laneRun,'contract.json'));
    save(path.join(f.run,'segments.json'),{schemaVersion:1,segments:[{id:segment,lane,criteria:[id],dependsOn:[]}]});
    save(path.join(f.run,'lanes.json'),{limit:2,confirmations:[],lanes:[{id:lane,run:laneRun,executorId:executor}]});
    const invoke=(where,action,args)=>f.call('lane-delivery.cjs',action,where,save(path.join(f.root,'delivery-input.json'),args));
    const apply=(where,action,args)=>JSON.parse(f.success(invoke(where,action,args)));
    const state=()=>JSON.parse(f.success(f.call('lane-delivery.cjs','status',f.run)));
    const open=commit=>apply(laneRun,'open',{segment,commit,branch:webrpa.branch,criteria:[id]});
    const local=open(pairedReview.commit);
    const report=(kind)=>{
      const record=pairedReview[kind];
      const raw=save(path.join(f.root,kind+'-evidence.json'),record);
      const agent='agent:'+record.package;
      const file=save(path.join(f.root,kind+'-report.json'),{packageId:record.package,agent,commit:pairedReview.commit,
        criteria:[id],blocked:kind==='test'?[id]:[],evidence:[raw]});
      fs.writeFileSync(path.join(f.wp,record.package+'.md'),[
        '[工作包] id='+record.package+'；類型=B 實作','[驗收條目] '+id,'[區段] '+segment,
        '[狀態] '+JSON.stringify({list:'returned',integrated:true,handle:agent,deliveryRole:kind,
          commit:pairedReview.commit,evidence:[file],resultEvidence:[file]})
      ].join('\n')+'\n');
      f.success(f.call('dispatch.cjs','from-wp',laneRun,f.root,'--base',f.base));
      return {id:local.id,kind,file};
    };
    const review=report('review');
    apply(laneRun,'report',review);
    assert.notEqual(invoke(laneRun,'ready',{id:local.id,decision:'deliver'}).status,0,'an actual independent review did not discharge functional testing');
    apply(laneRun,'report',report('test'));
    assert.notEqual(invoke(laneRun,'ready',{id:local.id,decision:'deliver'}).status,0,'two reports do not constitute approval when one reports a blocker');
    const batch=open(sourceCommit);
    assert.notEqual(batch.id,local.id);
    const shared=apply(laneRun,'shared',{id:batch.id,criterion:id,environment:sharedOnly.environment,
      reason:'This check needs the second machine to lose network after submitting a write.',
      expectedEvidence:'Target readback before retrying an interrupted write'});
    await deliverViaWatcher(f,laneRun,binding,shared);
    apply(f.run,'take',{id:shared.id});
    assert.equal(state().batches[batch.id].takenAt,undefined,'the original section still owns the entire batch');
    const originalSmoke=save(path.join(f.root,'target-readback.json'),smoke);
    const wrongTarget=invoke(f.run,'result',{id:shared.id,outcome:'tested',environment:smoke.environment,
      testedCommit:smoke.commit,evidence:[originalSmoke],behavior:'Smoke on win-1',dependencies:'Deployed version on win-1'});
    assert.notEqual(wrongTarget.status,0,'a genuine run on a different device provides no evidence for D7 on win-2');
    const blocked=apply(f.run,'result',{id:shared.id,outcome:'blocked',environment:sharedOnly.environment,
      missing:'Original smoke did not touch win-2',resumeWhen:'win-2 becomes available for the interrupted-write case'});
    assert.ok(blocked.resultId);
    const stale=apply(laneRun,'report',review);
    assert.equal(stale.commit,pairedReview.commit);
    assert.match(invoke(laneRun,'ready',{id:batch.id,decision:'deliver'}).stderr,/缺少|等待|未|不足/);
    assert.equal(state().batches[batch.id].takenAt,undefined);
    assert.equal(fs.existsSync(path.join(f.run,'acceptance-history.jsonl')),false,'waiting for a machine does not count as a formal product failure');
  });
}

// Reconstruct the proposed V7 ownership and report sequence around one genuinely successful historical
// check. The original smoke failed overall. Only win-1 N7 was green; the handoff and independent
// local receipts here exercise V7, and do not imply these historical agents issued such receipts.
for (const [platform, directory] of platforms) {
  test(platform+' / WebRPA N7: successful section delivery across a merge needs targeted evidence before supervisor receipt',async t=>{
    const {smoke}=webrpa, id=smoke.criterion, segment='REPLAY-SMOKE', lane='b';
    const f=isolated(t,platform,directory,{[id]:'All five observed output fields match on win-1'},segment,webrpa);
    const repo=path.join(f.root,'source'),laneRun=path.join(f.run,'lanes',lane);
    fs.mkdirSync(repo);
    fs.mkdirSync(laneRun,{recursive:true});
    const git=(where,...args)=>execFileSync('git',['-C',where,...args],{encoding:'utf8',env:f.env,stdio:['ignore','pipe','pipe']}).trim();
    git(repo,'init','-q');
    let sectionCommit,testedCommit;
    if(process.env.V7_REPLAY_WEBRPA_GIT){
      // Read the private project's immutable objects. Any index, refs and working copies stay in the sandbox.
      const objects=git(process.env.V7_REPLAY_WEBRPA_GIT,'rev-parse','--path-format=absolute','--git-path','objects');
      fs.writeFileSync(path.join(repo,'.git','objects','info','alternates'),objects+'\n');
      sectionCommit=git(repo,'rev-parse','--verify',smoke.sourceParent+'^{commit}');
      testedCommit=git(repo,'rev-parse','--verify',smoke.commit+'^{commit}');
      assert.equal(git(repo,'rev-parse',testedCommit+'^2'),sectionCommit,'the actual tested merge contains this exact section parent');
    }else{
      // Portable control in a public checkout without the private project's Git objects.
      const commit=message=>{git(repo,'-c','user.name=Replay','-c','user.email=replay@example.invalid','-c','commit.gpgSign=false','commit','--allow-empty','-qm',message);return git(repo,'rev-parse','HEAD');};
      sectionCommit=commit('Section source');
      testedCommit=commit('Integrated candidate');
    }
    const agent=crypto.randomUUID();
    const binding={...f.binding,executorId:agent,executorDesktopId:'local_'+agent,
      lane:{id:lane,task:f.run,integratorId:f.binding.executorId,environment:null}};
    save(path.join(laneRun,'binding.json'),binding);
    fs.copyFileSync(path.join(f.run,'contract.json'),path.join(laneRun,'contract.json'));
    save(path.join(f.run,'segments.json'),{schemaVersion:1,segments:[{id:segment,lane,criteria:[id],dependsOn:[]}]});
    save(path.join(f.run,'lanes.json'),{limit:2,confirmations:[],lanes:[{id:lane,run:laneRun,executorId:agent,executorDesktopId:binding.executorDesktopId}]});
    const apply=(where,action,args)=>JSON.parse(f.success(f.call('lane-delivery.cjs',action,where,
      save(path.join(f.root,'lane-command.json'),args))));
    const batch=apply(laneRun,'open',{segment,commit:sectionCommit,repo,branch:'section-n7',criteria:[id]});
    for(const role of ['test','review']){
      const pkg='WP-N7-'+role.toUpperCase(), handle='agent:'+pkg;
      const proof=save(path.join(f.root,pkg+'-local.json'),{scope:'Local control for the reconstructed handoff',role,sectionCommit});
      const file=save(path.join(f.root,pkg+'-report.json'),{packageId:pkg,agent:handle,commit:sectionCommit,criteria:[id],blocked:[],evidence:[proof]});
      fs.writeFileSync(path.join(f.wp,pkg+'.md'),[
        '[工作包] id='+pkg+'；類型=B 實作','[區段] '+segment,'[驗收條目] '+id,
        '[狀態] '+JSON.stringify({list:'returned',handle,integrated:true,deliveryRole:role,commit:sectionCommit,evidence:[file],resultEvidence:[file]})
      ].join('\n')+'\n');
      f.success(f.call('dispatch.cjs','from-wp',laneRun,f.root,'--base',f.base));
      apply(laneRun,'report',{id:batch.id,kind:role,file});
    }
    const result=save(path.join(f.root,'n7-fields-proof.json'),{environment:smoke.environment,matchingFields:smoke.matchingFields,
      originalSha256:smoke.rawSha256,originalTestedCommit:smoke.commit,criterion:id});
    const shared=apply(laneRun,'shared',{id:batch.id,criterion:id,environment:smoke.environment,
      reason:'The win-1 agent supplies the actual result fields',expectedEvidence:'Five observed output fields from win-1'});
    apply(f.run,'take',{id:shared.id});
    const response=apply(f.run,'result',{id:shared.id,outcome:'tested',environment:smoke.environment,testedCommit,
      evidence:[result],behavior:'Five observed fields matched',dependencies:'The win-1 environment and N7 comparison only'});
    assert.ok(response.resultId);
    await deliverViaWatcher(f,f.run,f.binding,response,binding);
    assert.match(f.call('lane-delivery.cjs','ready',laneRun,save(path.join(f.root,'before-ack.json'),{id:batch.id,decision:'deliver'})).stderr,/確認適用/);
    apply(laneRun,'ack',{id:shared.id,resultId:response.resultId,usable:true,applicability:'Same N7 fields and win-1 evidence on the tested merge'});
    const ready=apply(laneRun,'ready',{id:batch.id,decision:'deliver'});
    assert.equal(ready.event.commit,sectionCommit);
    apply(f.run,'take',{id:batch.id});
    const pkg='WP-N7-INTEGRATED';
    f.writePackage(pkg,[id]);
    f.success(f.call('dispatch.cjs','from-wp',f.run,f.root,'--base',f.base));
    const review={packageCriteria:{[pkg]:[id]},intent:{[id]:'pass'},evidence:{[id]:[result]}};
    const manifest=path.join(f.root,'integrated-manifest.json'), input=path.join(f.root,'integrated-review.json');
    // Read actual C18 artifacts only inside this test's private directory. Public CI uses
    // visibly identified hash projections. These files go to the supervisor for review;
    // their presence never declares all six checks passed.
    const artifacts={};
    for(const [role,original] of Object.entries(webrpa.stageProofs)){
      const copy=path.join(f.root,'check-'+role+'.txt');
      if(projectRoots[1]){
        const source=path.join(projectRoots[1],'.codex/long-task/2026-12-01-learning-mode/evidence',original.file);
        assert.equal(hash(source),original.sha256);
        fs.copyFileSync(source,copy);
      }else{save(copy,{original:original.file,sha256:original.sha256});}
      artifacts[role]=copy;
    }
    const candidate=()=>f.call('candidate.cjs',f.run,f.root,pkg,manifest,'--source',repo,testedCommit,'--review',input,result,...Object.values(artifacts));
    review.checks={A1:[artifacts.report],A2:[artifacts.network],A3:[artifacts.target],A5:[artifacts.report], 'ENV-USE':[artifacts.recovery,artifacts.target]};
    save(input,review);
    assert.match(candidate().stderr,/A4.*eachSubmission/,'even one missing per-submission check blocks the positive N7 path');
    review.checks.A4=[artifacts.timeline,artifacts.report];
    assert.deepEqual(Object.keys(review.checks).sort(),[...webrpa.timing.stages.eachSubmission].sort());
    save(input,review);
    assert.match(candidate().stderr,/整合|不同版本/,'a cross-version candidate cannot borrow the local test without an integration record');
    review.integration={[id]:{sectionCommit,testedCommit,impact:'Only the N7 field comparison on win-1 is covered by the integrated run',evidence:[result]}};
    save(input,review);
    const event=JSON.parse(f.success(candidate()).slice('LONG_TASK_EVENT '.length));
    assert.equal(read(manifest).source.commit,testedCommit);
    assert.deepEqual(read(manifest).review.integration,review.integration);
    event.id=crypto.randomUUID();
    pending(f,event);
    f.success(f.call('supervise.cjs','context',f.run,event.id));
    const delivery=JSON.parse(f.success(f.call('lane-delivery.cjs','status',f.run)));
    const receipt=delivery.batches[batch.id].received[id];
    assert.equal(receipt.source,testedCommit);
    assert.deepEqual(receipt.criteria,[id]);
    assert.equal(receipt.sender,'main');
    f.success(f.call('supervise.cjs','context',f.run,event.id));
    assert.equal(Object.keys(JSON.parse(f.success(f.call('lane-delivery.cjs','status',f.run))).received).length,1);
  });
}
