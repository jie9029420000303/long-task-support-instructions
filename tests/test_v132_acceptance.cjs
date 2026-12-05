// Exercise the platform commands with an isolated run, including an event whose optional transport
// annotations have been removed. Julie's S4-5 / S4-10 are real independent criteria (raw-file replay
// and the redacted historical projection are in test_v132_project_replay.cjs).
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {julie}=require('./fixtures/v132-project-cases.json');
const save=(file,value)=>{fs.writeFileSync(file,JSON.stringify(value));return file;};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const platforms=['codex/.agents','claude-code/.claude'];
function fixture(t,platform){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v7-ruling-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const run=path.join(dir,'run'),scripts=path.resolve(__dirname,'..',platform,'skills/long-task-supervisor/scripts');
  fs.mkdirSync(run);fs.mkdirSync(path.join(dir,'wp'));
  const file=name=>path.join(dir,name),rfile=name=>path.join(run,name);
  const raw=save(file('citation.json'),julie.failure);
  const ids=['S4-5','S4-10','INPUT'];
  const contract={goal:'Acceptance scope replay',authorization:'Isolated records only',sources:[{path:raw,sha256:sha(raw)}],
    criteria:ids.map(id=>({id,requirement:id==='S4-5'?'At least 90% of citations supported':id+' operates',verify:'Read trial originals',source:raw,verificationPlan:{checkAt:'criterion'}}))};
  save(rfile('contract.json'),contract);
  const binding={platform:platform.startsWith('codex')?'codex':'claude',projectRoot:dir,allowedRoots:[dir],executorId:'exec',
    supervisorId:'sup',executorLog:file('executor.jsonl'),contractSha256:sha(rfile('contract.json')),dispatchAudit:{enabled:true}};
  fs.writeFileSync(binding.executorLog,'');
  save(rfile('binding.json'),binding);
  save(rfile('daemon-state.json'),{phase:'watching',seen:[],messages:[],pending:null});
  save(rfile('deploy.json'),{deploy:null});
  save(rfile('segments.json'),{segments:[{id:'SEG4',criteria:ids.slice(0,2),dependsOn:[],actions:[{id:'check',kind:'accept',criteria:['S4-5'],requires:['INPUT'],authorization:'test scope'}]},
    {id:'PRE',criteria:['INPUT'],dependsOn:[]}]});
  const pkg='WP-Citations';
  fs.writeFileSync(file('wp/'+pkg+'.md'),['[工作包] id='+pkg+'；類型=B 實作','[區段] SEG4','[驗收條目] S4-5 S4-10','[狀態] '+JSON.stringify({list:'returned',handle:'agent:one',integrated:true,resultEvidence:[raw]})].join('\n'));
  function call(script,...args){return spawnSync(process.execPath,[path.join(scripts,script),...args],{encoding:'utf8',cwd:dir,timeout:10000,
    env:{HOME:dir,CODEX_HOME:dir,CLAUDE_CONFIG_DIR:dir,PATH:process.env.PATH,LONG_TASK_REGISTER:'0'}});}
  const success=r=>{assert.equal(r.status,0,r.stderr||r.stdout);return r.stdout.trim();};
  success(call('dispatch.cjs','from-wp',run,dir,'--base',save(file('base.json'),{capacity:{verified:2,evidence:[raw]}})));
  function submit(name,version,ids,extra={}){
    const review={packageCriteria:{[pkg]:ids},intent:Object.fromEntries(ids.map(id=>[id,'pass'])),evidence:Object.fromEntries(ids.map(id=>[id,[raw]])),evidenceOnly:true,...extra};
    const result=call('candidate.cjs',run,dir,pkg,file(name+'.json'),'--not-git',version,'--review',save(file(name+'-input.json'),review),raw);
    return {...JSON.parse(success(result).slice('LONG_TASK_EVENT '.length)),id:name};
  }
  function ruling(event,row,extra={}){
    save(rfile('daemon-state.json'),{phase:'watching',seen:[],messages:[],pending:event});
    success(call('supervise.cjs','context',run,event.id));
    const marker='LONG_TASK_DELIVERY:'+event.id,reply='Keep each criterion bound to its original evidence.';
    const response={eventId:event.id,revision:event.revision,disposition:'reply',reply,packageRulings:[{id:pkg,accepted:[],failed:[],remaining:[],...row}],
      instruction:{what:reply,doneWhen:'Saved result'},delivery:{marker,status:'queued',messageId:'test-receipt'},...extra};
    return call('supervise.cjs','decision',run,save(rfile('draft-decision-'+event.id+'.json'),response));
  }
  return {dir,run,file,rfile,scripts,pkg,raw,submit,ruling,call,success,binding,contract};
}
for(const platform of platforms){
  test(platform+': removing the segment label cannot clear the acceptance dependency; an unrelated Julie criterion can pass',t=>{
    const f=fixture(t,platform),event=f.submit('scope','r1',['S4-5','S4-10']);
    delete event.segment;delete event.criteria;
    const invalid=f.ruling(event,{accepted:['S4-5','S4-10']});
    assert.notEqual(invalid.status,0);assert.match(invalid.stderr,/前置未完成/);
    f.success(f.ruling(event,{accepted:['S4-10'],remaining:['S4-5']}));
    assert.ok(!fs.existsSync(f.rfile('acceptance-history.jsonl')),'a missing prerequisite is not a product failure');
  });
  test(platform+': an older report cannot adopt a changed criterion; transport retries return the original receipt after later work',t=>{
    const f=fixture(t,platform);
    const event=f.submit('old','r1',['S4-10']);
    const latest=f.submit('new','r2',['S4-10']);
    const snapshot=read(f.rfile('dispatch.json'));
    snapshot.acceptance={revision:'r2',change:{toRevision:'r2',fromRevision:'r1',notGit:'fixture',affectedCriterionIds:['S4-10'],affectedCaseIds:[],requiredRegressionCaseIds:[]}};
    save(f.rfile('dispatch.json'),snapshot);
    assert.match(f.ruling(event,{accepted:['S4-10']}).stderr,/受換版影響/);
    const retry=f.submit('old','r1',['S4-10']);
    assert.equal(retry.revision,event.revision);
    const pkg=Object.values(read(f.rfile('dispatch.json')).packages).flat().find(p=>p.id===f.pkg);
    assert.equal(pkg.submission.revision,latest.revision);
  });
  test(platform+': missing evidence for one criterion cannot scrap its independently ready neighbour',t=>{
    const f=fixture(t,platform),missing=f.file('awaiting-integration.json');
    const input={packageCriteria:{[f.pkg]:['S4-5','S4-10']},intent:{'S4-5':'pass','S4-10':'pass'},
      evidence:{'S4-5':[missing],'S4-10':[f.raw]},evidenceOnly:true};
    const invocation=f.call('candidate.cjs',f.run,f.dir,f.pkg,f.file('partial.json'),'--not-git','r0',
      '--review',save(f.file('partial-input.json'),input),missing,f.raw);
    const event={...JSON.parse(f.success(invocation).slice('LONG_TASK_EVENT '.length)),id:'partial'};
    assert.deepEqual(event.criteria,['S4-10']);
    assert.deepEqual(read(event.manifest).review.deferred,{'S4-5':[missing]});
    const pkg=Object.values(read(f.rfile('dispatch.json')).packages).flat().find(p=>p.id===f.pkg);
    assert.deepEqual(pkg.acceptanceIds,['S4-5','S4-10']);
    assert.deepEqual(pkg.submission.criteria,['S4-10']);
    f.success(f.ruling(event,{accepted:['S4-10']}));
  });
  for(const change of ['INPUT','S4-10']){
    test(platform+': signed candidate is compared to the actual amended criterion '+change,t=>{
      const f=fixture(t,platform),event=f.submit('pre-amend','r1',['S4-10']);
      const quote='Use the newly approved output for '+change;
      const source=f.file('requirement.txt');fs.writeFileSync(source,quote);
      const row={id:'REPLACE-1',contractSha256:f.binding.contractSha256,
        authority:{role:'user',at:'2026-12-04T00:00:00Z',locator:'isolated supervisor reply',quote,source:{path:source,sha256:sha(source)}},
        changes:[{action:'replace',id:change,requirement:quote,verify:'Observe the new output'}]};
      f.success(f.call('supervise.cjs','amend',f.run,save(f.file('amend.json'),row)));
      const answer=f.ruling(event,{accepted:['S4-10']});
      if(change==='INPUT')f.success(answer);
      else {
        assert.notEqual(answer.status,0);
        assert.match(answer.stderr,/有效條文已變/);
        f.success(f.ruling(event,{remaining:['S4-10']}));
      }
    });
  }
  test(platform+': the candidate command preserves both supplied revisions and the evidence for the integration comparison',t=>{
    const f=fixture(t,platform);
    const integration={'S4-10':{sectionCommit:'aa11aa1',testedCommit:'bb22bb2',impact:'No change to the observed output',evidence:[f.raw]}};
    const event=f.submit('comparison','bb22bb2',['S4-10'],{integration});
    assert.deepEqual(read(event.manifest).review.integration,integration);
  });
}
