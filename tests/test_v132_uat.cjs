// A final review must be able to tell an authenticated human choice from a historical pause, and
// preserve the actual timing of checks in contracts signed before timing metadata existed.
'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const root=path.join(__dirname,'..');
const put=(f,x)=>fs.writeFileSync(f,JSON.stringify(x));
const hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
for(const [platform,rel] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
 for(const mode of ['native','archived external']){
  test(platform+' '+mode+' UAT: legacy timing, corroborated human consent and exact candidate at formal acceptance',t=>{
    const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v7-human-'))),run=path.join(dir,'run');
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));fs.mkdirSync(run);
    const sup=crypto.randomUUID(),exec=crypto.randomUUID(),now=()=>new Date().toISOString(),turn='test-turn';
    const env={...process.env,HOME:dir,CODEX_HOME:path.join(dir,'cx'),CLAUDE_CONFIG_DIR:path.join(dir,'cl'),CODEX_THREAD_ID:sup,CODEX_TURN_ID:turn,CLAUDE_SESSION_ID:sup};
    const logs=platform==='codex'?path.join(env.CODEX_HOME,'sessions','2026','12','05'):path.join(env.CLAUDE_CONFIG_DIR,'projects','qa');
    fs.mkdirSync(logs,{recursive:true});
    const log=path.join(logs,platform==='codex'?'rollout-2026-'+sup+'.jsonl':sup+'.jsonl');
    const append=x=>fs.appendFileSync(log,JSON.stringify({timestamp:now(),...x})+'\n');
    fs.writeFileSync(log,'');
    if(platform==='codex'){
      append({type:'session_meta',payload:{id:sup}});append({type:'turn_context',payload:{turn_id:turn,model:'gpt-6.1-sol'}});
    }
    const script=path.join(dir,'QA.md'),evidence=path.join(dir,'run.txt'),manifest=path.join(dir,'candidate.json'),result=path.join(dir,'result.json');
    fs.writeFileSync(script,'Walk user through the signed-in purchase. Observe the actual total and the exceptions.');fs.writeFileSync(evidence,'actual cross-segment test output for release-candidate-1234567');
    const original={id:'TEST',requirement:'全套自動測試在最終版本同一份程式全過：0 失敗、0 錯誤',verify:'測試輸出與版本雜湊比對',source:'Julie contract'};
    const original2={id:'A1',requirement:'不造假、秘密不外流',verify:'環境：全程（所有送驗）。查核：監督在每次送驗抽查證據、日誌與網路紀錄',source:'WebRPA contract'};
    const contract={goal:'Release',authorization:'Org user acceptance authority',criteria:[original,original2],sources:[{path:script,sha256:hash(script)}]};
    put(path.join(run,'contract.json'),contract);
    const binding={platform,supervisorId:sup,executorId:exec,supervisorLog:log,executorLog:path.join(dir,'executor.jsonl'),projectRoot:dir,allowedRoots:[dir,run],
      dispatchAudit:{acceptance:true,customRouting:'keep-this'},contractSha256:hash(path.join(run,'contract.json'))};
    fs.writeFileSync(binding.executorLog,'');put(path.join(run,'binding.json'),binding);
    const ref={path:evidence,sha256:hash(evidence)},source={revision:'release-candidate-1234567'};
    const manifestObject={files:[ref],source,review:{checks:{A1:[evidence]}}};
    put(manifest,manifestObject);
    const ev={id:'uat-1',kind:'submission',manifest,revision:'sha256:'+hash(manifest)};
    const state={phase:'awaiting_decision',pending:ev,seen:[],resolved:{},eventQueue:[]};
    const reset=()=>put(path.join(run,'daemon-state.json'),state);reset();
    const args=path.join(dir,'args.json'),draft=path.join(run,'draft-decision-'+ev.id+'.json');
    const decision={eventId:ev.id,disposition:'accept',revision:ev.revision,results:contract.criteria.map(c=>({id:c.id,status:'PASS',expected:'pass',actual:'pass',method:'read evidence',evidence:[ref]})),humanQA:{confirmed:true,confirmation:'先暫停',script:{path:script,sha256:hash(script)},result:ref}};
    const cli=(cmd,data,whichRun=run)=>{
      const file=cmd==='decision'?path.join(whichRun,path.basename(draft)):args;put(file,data);
      return spawnSync(process.execPath,[path.join(root,rel,'skills/long-task-supervisor/scripts/supervise.cjs'),cmd,whichRun,file],{env,encoding:'utf8'});
    };
    // Pre-V7 manifests were not guaranteed to have review metadata. Reattaching dispatch twice
    // must preserve the settings and cannot turn an unverified final decision into a valid one.
    const pendingVersion=()=>{put(manifest,manifestObject);ev.revision=decision.revision='sha256:'+hash(manifest);reset();};
    const checks=manifestObject.review;delete manifestObject.review;pendingVersion();
    let a;
    for(let n=0;n<2;n++){
      a=cli('attach-dispatch',{});assert.equal(a.status,0,a.stderr);
      const audit=JSON.parse(fs.readFileSync(path.join(run,'binding.json'))).dispatchAudit;
      assert.equal(audit.acceptance,true);assert.equal(audit.customRouting,'keep-this');
      a=cli('decision',decision);assert.notEqual(a.status,0);assert.match(a.stderr,/verification-plan/);
    }
    // Some real bindings already lost the acceptance property in an older release.
    delete binding.dispatchAudit.acceptance;put(path.join(run,'binding.json'),binding);
    a=cli('attach-dispatch',{});assert.equal(a.status,0,a.stderr);
    a=cli('decision',decision);assert.notEqual(a.status,0);assert.match(a.stderr,/verification-plan/);
    // A legacy case containing only ordinary criteria has no per-submission/final artifacts to fail.
    // The fake UAT alone still blocks accept with no review manifest and no acceptance flag.
    const ordinaryRun=path.join(dir,'legacy-run');fs.cpSync(run,ordinaryRun,{recursive:true});
    const ordinaryContract={...contract,criteria:contract.criteria.map(c=>({...c,verificationPlan:{checkAt:'criterion'}}))};
    put(path.join(ordinaryRun,'contract.json'),ordinaryContract);
    put(path.join(ordinaryRun,'binding.json'),{...binding,contractSha256:hash(path.join(ordinaryRun,'contract.json'))});
    a=cli('decision',decision,ordinaryRun);assert.notEqual(a.status,0);assert.match(a.stderr,/真人驗收回執/);
    manifestObject.review=checks;pendingVersion();
    const inputs={criteria:[{id:'A1',checkAt:'eachSubmission',sourceQuote:original2.verify},{id:'TEST',checkAt:'final',sourceQuote:original.requirement}]};
    a=cli('verification-plan',inputs);assert.equal(a.status,0,a.stderr);const bytes=fs.readFileSync(path.join(run,'verification-timing.json'));assert.equal(cli('verification-plan',inputs).status,0);
    assert.deepEqual(fs.readFileSync(path.join(run,'verification-timing.json')),bytes);
    a=cli('decision',decision);assert.notEqual(a.status,0);assert.match(a.stderr,/TEST.*final/);
    manifestObject.review.checks.TEST=[evidence];put(manifest,manifestObject);ev.revision=decision.revision='sha256:'+hash(manifest);reset();
    a=cli('decision',decision);assert.notEqual(a.status,0);assert.match(a.stderr,/驗收回執/);
    put(result,{candidate:ev.revision,scriptSha256:hash(script),steps:[{expected:'cart ready',actual:'cart ready',status:'PASS'}]});
    const setup={revision:ev.revision,script,result};
    if(mode==='archived external'){
      const raw=path.join(dir,'acceptance.eml');
      const ticketRef='CASE-48921',author='QA reviewer <tester@example.test>',quote='I verified the actual cart in our workspace and accept this release.';
      fs.writeFileSync(raw,'From: '+author+'\nMessage-ID: '+ticketRef+'\n\n'+source.revision+'\n'+quote);
      const external={source:raw,author,locator:ticketRef,quote,review:'Checked the sender, original Message-ID, customer scenario and released version.',outcome:'passed'};
      a=cli('human-qa',{...setup,external:{...external,quote:'先暫停'}});assert.notEqual(a.status,0);
      const saved=fs.readFileSync(result);
      put(result,{confirmed:true,confirmation:'先暫停'});a=cli('human-qa',{...setup,external});assert.notEqual(a.status,0);assert.match(a.stderr,/實際情境/);fs.writeFileSync(result,saved);
      a=cli('human-qa',{...setup,external});assert.equal(a.status,0,a.stderr);
      decision.humanQA={id:JSON.parse(a.stdout).id};
      fs.appendFileSync(raw,'changed');a=cli('decision',decision);assert.notEqual(a.status,0);assert.match(a.stderr,/雜湊/);fs.truncateSync(raw,fs.statSync(raw).size-7);
    }else{
      a=cli('human-qa',setup);assert.equal(a.status,0,a.stderr);
      const prepared=JSON.parse(a.stdout);decision.humanQA={id:prepared.id};
      const role=(human,value)=>platform==='codex'?(human?{type:'event_msg',payload:{type:'user_message',message:value}}:{type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text:value}]}}):{type:'user',origin:{kind:human?'human':'peer'},sessionId:sup,message:{content:value}};
      append(role(false,prepared.choice));append(role(true,'先暫停'));a=cli('decision',decision);assert.notEqual(a.status,0);assert.match(a.stderr,/尚未.*真人/);
      const receipt=path.join(run,'human-qa',prepared.id+'.json'),issued=JSON.parse(fs.readFileSync(receipt));
      put(receipt,{...issued,choice:'先暫停'});a=cli('decision',decision);assert.notEqual(a.status,0);assert.match(a.stderr,/識別已變動/);
      put(receipt,issued);append(role(true,prepared.choice));
    }
    a=cli('decision',decision);assert.equal(a.status,0,a.stderr);assert.equal(JSON.parse(a.stdout).valid,true);
  });
 }
}
