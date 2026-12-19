// V7 C/E/G/J: all writes go through a new CLI process. A different lane or a restart sees
// the original evidence and issue; registering early research never invents a quality failure.
const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {researchTranscript, domainConsultation} = require('./fixtures/research-transcript.cjs');
const platforms = [
  ['codex', 'codex/.agents/skills/long-task-supervisor'],
  ['claude', 'claude-code/.claude/skills/long-task-supervisor'],
];
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
function fixture(t, platform, scripts) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'v132-research-')));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const contract = {criteria:[{id:'C1',requirement:'可核對原件'},{id:'C2',requirement:'不影響已採認的其他項目'}]};
  save(path.join(root,'contract.json'), contract);
  const binding = {
    platform, supervisorId:'supervisor', executorId:'executor', projectRoot:root, allowedRoots:[root],
    contractSha256:crypto.createHash('sha256').update(JSON.stringify(contract)).digest('hex'),
  };
  const lane = path.join(root,'lanes','b');
  for (const location of [root,lane]) {
    fs.mkdirSync(location,{recursive:true});
    save(path.join(location,'contract.json'),contract);
    save(path.join(location,'binding.json'), location===root?binding:{...binding,executorId:'b-executor',lane:{id:'b',task:root}});
    save(path.join(location,'dispatch.json'), {packages:{ready:[{id:'redo'}],inFlight:[],returned:[],blocked:[],completed:[]}});
  }
  const evidence=path.join(root,'actual.log');
  fs.writeFileSync(evidence,'local candidate succeeds; integrated candidate loses the registered selector');
  const input={criterionId:'C1',issueId:'lost-selector',commit:'123abba',reproduction:'run the same selector in the integrated candidate',
    expected:'selected field is returned',actual:'no field',evidence};
  const run=(command,value,location=root)=>{
    const file=path.join(location,'input.json');save(file,value);
    const env={...process.env};
    delete env.CODEX_THREAD_ID; delete env.CODEX_SESSION_ID; delete env.CLAUDE_SESSION_ID;
    const out=spawnSync(process.execPath,[path.join(scripts,'rework.cjs'),command,location,file],{encoding:'utf8',env,timeout:10000});
    return {status:out.status,err:out.stderr,result:out.status===0?JSON.parse(out.stdout):null};
  };
  const ok=(command,value,location=root)=>{const out=run(command,value,location);assert.equal(out.status,0,out.err);return out.result;};
  const brief=()=>{
    const consult=domainConsultation(t,root);
    const agent=researchTranscript({t,root,scripts,steps:[{search:'selector ownership'},{text:'https://example.org/selector'},{text:consult.qaRecords.join(' ')}]});
    return {...consult,criterionId:'C1',issueId:'lost-selector',researchAgent:agent,commonCause:'still unverified',
      directCauses:[],excluded:'same candidate confirmed',environment:'isolated runner',software:'runner 2',sources:[{url:'https://example.org/selector'}]};
  };
  return {root,lane,evidence,input,ok,run,brief};
}
for(const [platform, directory] of platforms){
  const scripts=path.resolve(__dirname,'..',directory,'scripts');
  test(platform+' V7: early research is shared, keeps concurrent evidence and escalates when nothing can be tested',t=>{
    const f=fixture(t,platform,scripts);
    assert.notEqual(f.run('research-open',{...f.input,evidence:'/no/such/file'}).status,0);
    assert.equal(f.ok('research-open',f.input).reused,false);
    assert.equal(f.ok('research-open',f.input,f.lane).newEvidence,false);
    const additional=path.join(f.root,'other.log');
    fs.writeFileSync(additional,'same failure on a second input');
    const shared=f.ok('research-open',{...f.input,criterionId:'C2',evidence:additional},f.lane);
    assert.equal(shared.registered,'C1');assert.equal(shared.newEvidence,true);
    let status=f.ok('status',{},f.lane);
    assert.equal(status.find(row=>row.criterionId==='C1').failures,0);
    const report={...f.brief(),confidence:'low',exhausted:{whyNoExperiment:'environment cannot reproduce the supplier device',whyNoEvidence:'the vendor supplied its final trace'}};
    const answer=f.ok('research',report);
    assert.equal(answer.waitsForSupervisor,'no_confidence');
    assert.equal(f.ok('research',report).replayed,true);
    status=f.ok('status',{},f.lane);
    assert.equal(status.find(row=>row.criterionId==='C1').held,true);
    assert.equal(status.find(row=>row.criterionId==='C1').totalFailures,0);
    assert.equal(status.some(row=>row.criterionId==='C2'&&row.held),false);
  });
  test(platform+' V7: a tested early solution can cover the later formal research gate only with applicability and proof',t=>{
    const f=fixture(t,platform,scripts);
    f.ok('research-open',f.input);
    const report={...f.brief(),confidence:'high',candidates:[{approach:'fix selector',
      conditions:'same selector path',risks:'selector may be regenerated',sources:['https://example.org/selector']}],
      selected:'fix selector',selectionReason:'verified against candidate',workPackage:'redo'};
    f.ok('research',report);
    const journal=path.join(f.root,'acceptance-history.jsonl');
    for(const n of [1,2])fs.appendFileSync(journal,JSON.stringify({kind:'verdict',criterionId:'C1',outcome:'FAIL',packageId:'p'+n,at:new Date().toISOString()})+'\n');
    assert.equal(f.ok('status',{})[0].held,true);
    const link={...f.input,workPackage:'redo',directCauses:['old version first case','old version second case']};
    assert.notEqual(f.run('research-reuse',link).status,0);
    link.applicability='same selector, candidate and executed device path as the original counterexample';
    f.ok('research-reuse',link,f.lane);
    assert.equal(f.ok('research-reuse',link).replayed,true);
    const state=f.ok('status',{})[0];assert.equal(state.totalFailures,2);assert.equal(state.held,false);
  });
}
for(const [platform, directory] of platforms){
  test(platform+' V7: init locks only after technical research, component decisions and Jay’s later confirmation',t=>{
    const scripts=path.resolve(__dirname,'..',directory,'scripts');
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v132-intake-')));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const ids={supervisorId:crypto.randomUUID(),executorId:crypto.randomUUID()};
    const project=path.join(root,'claude','projects','fixture');
    fs.mkdirSync(project,{recursive:true});
    const marker='LONG_TASK_BIND:'+crypto.randomUUID(),supervisorLog=path.join(project,ids.supervisorId+'.jsonl');
    const log=(id,content)=>JSON.stringify({type:'user',cwd:root,sessionId:id,entrypoint:'claude-desktop',message:{content:[{type:'text',text:content}]}})+'\n';
    fs.writeFileSync(supervisorLog,log(ids.supervisorId,'open'));
    fs.writeFileSync(path.join(project,ids.executorId+'.jsonl'),log(ids.executorId,marker));
    save(path.join(root,'binding.json'),{executorId:ids.supervisorId,platform,executorLog:supervisorLog});
    const consult=domainConsultation(t,root),url='https://example.org/integration';
    const agent=researchTranscript({t,root,scripts,startAt:Date.now()-4000,steps:[{search:'existing integration approaches'},{text:url},{text:consult.qaRecords.join(' ')}]});
    const now=new Date().toISOString(),source=path.join(root,'need.md'),f=path.join(root,'input.json'),run=path.join(root,'new');
    fs.writeFileSync(source,'Deliver a reliable entry point.');
    for(const file of consult.qaRecords)fs.appendFileSync(file,'\nopening-Q\n');
    const cfg={...ids,expertDesk:{id:'desk',root:path.dirname(consult.qaRecords[0]),authorization:'isolated research'},executorMarker:marker,executorPrompt:marker+' QA',supervisorDesktopId:'local_'+crypto.randomUUID(),executorDesktopId:'local_'+crypto.randomUUID(),
      projectRoot:root,allowedRoots:[root],production:[],deploy:null,loginSites:[],
      contract:{goal:'usable interface',authorization:'isolated',sources:[{path:source,sha256:crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex')}],
        criteria:[{id:'C1',mainPath:true,requirement:'usable interface',source:'need.md',verify:'local test'}]},
      intake:{branches:['business','need','lanes'].map(id=>({id,question:id,answer:'confirmed',settledBy:'jay',quote:'yes',at:now})),lanes:1,confirmed:{quote:'confirmed after research',at:now}},
      priorArt:{...consult,consultation:{mode:'full',questionId:'opening-Q',deskId:'desk',assistance:'counterexample',recommendation:'先用同一輸入實測目前的整合候選'},documented:true,researchAgent:agent,environment:'test runner 2, isolated',
        assessment:'existing library meets the purpose, workload and boundaries',reviewedAt:now,
        references:[{url,license:'MIT',maintenance:'maintained upstream; users verified',fit:'supports the interface'}],
        components:[{name:'adapter',choice:'build',references:[url],reason:'regulated device',gap:'library lacks the device protocol'}]}};
    const env={...process.env,CLAUDE_CONFIG_DIR:path.join(root,'claude'),CLAUDE_SESSION_ID:ids.supervisorId,CODEX_THREAD_ID:ids.supervisorId,CODEX_TURN_ID:'test-turn',LONG_TASK_TEMP_ROOT:path.join(root,'not-test')};
    const invoke=()=>{save(f,cfg);return spawnSync(process.execPath,[path.join(scripts,'supervise.cjs'),'init',run,f],{env,encoding:'utf8',timeout:15000});};
    cfg.intake.confirmed.at=new Date(Date.now()-10000).toISOString();
    assert.match(invoke().stderr,/再由 Jay 確認/);
    assert.equal(fs.existsSync(run),false);
    cfg.intake.confirmed.at=now;const [role]=cfg.priorArt.qaRecords.splice(1);
    assert.match(invoke().stderr,/領域專家/);
    cfg.priorArt.qaRecords.push(cfg.priorArt.countercheck.record);
    assert.match(invoke().stderr,/領域專家/);
    cfg.priorArt.qaRecords.pop();cfg.priorArt.qaRecords.push(role);
    const gap=cfg.priorArt.components[0].gap;delete cfg.priorArt.components[0].gap;
    assert.match(invoke().stderr,/自建元件要寫 gap/);
    cfg.priorArt.components[0].gap=gap;
    const codexLog=path.join(root,'sessions','2026','12','05','rollout-2026-12-05T00-00-00-'+ids.supervisorId+'.jsonl');
    fs.mkdirSync(path.dirname(codexLog),{recursive:true});
    fs.writeFileSync(codexLog,JSON.stringify({type:'session_meta',payload:{id:ids.supervisorId}})+'\n');
    const say=(quote,at,role='human')=>{
      if(platform==='codex'){
        const row=role==='human'?{type:'event_msg',payload:{type:'user_message',message:quote}}:{type:'response_item',payload:{type:'message',role:'assistant',content:[{text:quote}]}};
        fs.appendFileSync(codexLog,JSON.stringify({...row,timestamp:at})+'\n');
      }else fs.appendFileSync(supervisorLog,JSON.stringify({type:'user',sessionId:ids.supervisorId,entrypoint:'claude-desktop',origin:{kind:role},message:{content:quote},timestamp:at})+'\n');
    };
    assert.match(invoke().stderr,/本案監督對話/,'an invented quote and its stated time cannot lock a contract');
    say(cfg.intake.confirmed.quote,new Date(Date.parse(now)-10000).toISOString());
    say(cfg.intake.confirmed.quote,now,'peer');say('yes',now);
    assert.match(invoke().stderr,/本案監督對話/,'an older real confirmation or a recent assistant/peer cannot stand in for a post-research human message');
    const elsewhere=path.join(root,'other-case.md');
    const external={source:elsewhere,author:'案例負責人',locator:'工單甲',review:'監督讀原件，確認是本案、人與研究後的答覆'};
    fs.writeFileSync(elsewhere,[external.author,external.locator,now,cfg.intake.confirmed.quote].join(' '));
    cfg.intake.confirmed.external=external;assert.match(invoke().stderr,/本案登記/,'another case’s document cannot authorize this case');
    delete cfg.intake.confirmed.external;
    const humanWords='核對研究結果了，可以依這一版開始。';
    cfg.intake.confirmed.quote=humanWords;say(humanWords,now);
    const success=invoke();assert.equal(success.status,0,success.stderr);
    assert.equal(JSON.parse(fs.readFileSync(path.join(run,'intake.json'))).confirmed.proof.kind,'native');
    // An external authority must be traceable to an original registered by this case.
    cfg.intake.confirmed.external=external;
    fs.writeFileSync(elsewhere,[external.author,external.locator,now,humanWords].join(' '));
    cfg.contract.sources.push({path:elsewhere,sha256:crypto.createHash('sha256').update(fs.readFileSync(elsewhere)).digest('hex')});
    save(f,cfg);
    const otherRun=path.join(root,'external-run');
    const ext=spawnSync(process.execPath,[path.join(scripts,'supervise.cjs'),'init',otherRun,f],{env,encoding:'utf8',timeout:15000});
    assert.equal(ext.status,0,ext.stderr);assert.equal(JSON.parse(fs.readFileSync(path.join(otherRun,'intake.json'))).confirmed.proof.kind,'external');
    const recorded=JSON.parse(fs.readFileSync(path.join(run,'prior-art.json'),'utf8'));
    assert.equal(recorded.components[0].gap,gap);
    assert.equal(recorded.qaRecords.length,2);
    assert.equal(recorded.assessment,cfg.priorArt.assessment);
    const carry={...cfg,inheritFrom:run};
    delete carry.contract;delete carry.priorArt;delete carry.intake;
    const nextRun=path.join(root,'continued');
    const migrate=(dest,input)=>{save(f,input);return spawnSync(process.execPath,[path.join(scripts,'supervise.cjs'),'init',dest,f],{env,encoding:'utf8',timeout:15000});};
    assert.notEqual(migrate(nextRun,{...carry,contract:cfg.contract}).status,0,'a new contract cannot borrow another task’s research');
    assert.equal(fs.existsSync(nextRun),false);
    const next=migrate(nextRun,carry);assert.equal(next.status,0,next.stderr);
    for(const dir of [run,nextRun]){
      const b=JSON.parse(fs.readFileSync(path.join(dir,'binding.json')));
      assert.equal(b.workflowVersion,11);assert.equal(b.workflowRevision,4);
    }
    const prior=JSON.parse(fs.readFileSync(path.join(nextRun,'binding.json')));
    delete prior.workflowRevision;save(path.join(nextRun,'binding.json'),prior);
    const old=path.join(root,'existing');
    const oldResult=migrate(old,{...carry,inheritFrom:nextRun,workflowRevision:4});
    assert.equal(oldResult.status,0,oldResult.stderr);
    assert.equal(JSON.parse(fs.readFileSync(path.join(old,'binding.json'))).workflowRevision,undefined);
    for(const file of ['contract.json','intake.json','prior-art.json'])
      assert.deepEqual(fs.readFileSync(path.join(nextRun,file)),fs.readFileSync(path.join(run,file)),'same task inherits the original '+file+' without another interview');
    fs.appendFileSync(source,' changed after locking');
    const refused=path.join(root,'invalid-continuation');
    assert.match(migrate(refused,carry).stderr,/cannot inherit|source missing or changed/i);
    assert.equal(fs.existsSync(refused),false);
  });
}
for(const [platform, directory] of platforms){
  test(platform+' V7: three actual failed experiments use one shared issue then escalate without another round',t=>{
    const scripts=path.resolve(__dirname,'..',directory,'scripts');
    const f=fixture(t,platform,scripts);
    f.ok('research-open',f.input);
    const snapshot=path.join(f.root,'dispatch.json'),dispatch=JSON.parse(fs.readFileSync(snapshot));
    dispatch.packages.ready=[];dispatch.packages.inFlight=[{id:'redo',researchStep:'experiment',handle:'agent:runner',commit:'abc1234'}];
    save(snapshot,dispatch);
    for(let round=0;round<=2;round++){
      const study={...f.brief(),confidence:'high',candidates:[{approach:'preserve selector',conditions:'same input',risks:'stale mapping',sources:['https://example.org/selector']}],
        selected:'preserve selector',selectionReason:'environment and input compatible',workPackage:'redo'};
      const recorded=f.ok('research',study);assert.equal(recorded.innerRounds,round);
      const receipt=path.join(f.root,'trial-'+round+'.json');
      const observation=path.join(f.root,'observed-'+round+'.log');fs.writeFileSync(observation,'trial '+round+': selector absent');
      const value={criterionId:'C1',issueId:f.input.issueId,workPackage:'redo',handle:'agent:runner',commit:'previous',
        ranAt:new Date().toISOString(),outcome:'fail',expected:'selector present',actual:'selector absent '+round,
        evidence:observation,sha256:crypto.createHash('sha256').update(fs.readFileSync(observation)).digest('hex')};
      save(receipt,value);assert.match(f.run('experiment',{receipt}).err,/commit/);
      value.commit='abc1234';save(receipt,value);
      const received=f.ok('experiment',{receipt});
      assert.equal(received.waitsForSupervisor,round===2?'no_confidence':null);
      assert.equal(f.ok('experiment',{receipt}).replayed,true);
      assert.notEqual(f.run('research-open',{...f.input,issueId:'renamed-to-reset-round-count'}).status,0);
      assert.notEqual(f.run('research-reuse',{...f.input,workPackage:'redo',directCauses:[],applicability:'same case'}).status,0);
      assert.equal(f.ok('status',{},f.lane)[0].totalFailures,0);
    }
    const end=f.ok('status',{},f.lane)[0];
    assert.equal(end.waitsForSupervisor,'no_confidence');
    assert.equal(end.held,true);
  });
}
