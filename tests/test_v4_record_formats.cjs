'use strict';
// Third review, second part: r3_intake F6~F8 and N10~N14, r3_resources S2-1, and follow-ups 10 and 11 on quotes.
// The supervisor and the mainline hand the programs JSON records: a test batch, a result, an exception, a sealed plan, a
// package result, a decision and its lane close. Before these fixes a misspelt field passed unread, a failure review
// without its cause counted as checked, the documented exception and retest were refused, a decision with three gaps was
// refused three times, a lane close could point at files that were not there, an original planned outside the task was
// refused only when its result came in, several refusals did not say which field was wrong, and a failing retest left
// undelivered beside a passing one could vanish. Each test drives the entry the skill adapters use, on both platforms,
// and checks that the refusal says what to change. Cases opened before V4 keep the v1.33.0 behaviour.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const repoRoot=path.resolve(__dirname,'..');
const GIT=['-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false','-c','init.defaultBranch=main'];
const IDENTITY=['CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID','LONG_TASK_HOME'];
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const save=(file,x)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof x==='string'?x:JSON.stringify(x));return file;};
const KINDS=['normal','boundary','error','mutation'];
// The three questions of test-batch.md: version feeds access, access feeds ready.
const QUESTIONS=[['version','版本','ENV-2',[]],['access','登入','ENV-3',['version']],['ready','啟動','ENV-1',['access']]];
const ENV={id:'ENV',criteria:['ENV-1','ENV-2','ENV-3'],dependsOn:[]};
const REVIEW={cause:'版本讀回錯誤',reproduce:'依原題重讀版本',checkedBy:'主線',impact:['version','access','ready']};

// One task: a project repository with two commits, the contract (locked in the binding, as every run is), the segment
// table and the binding. revision 4 is a V4 case, null a case opened before V4.
function fixture(t,scripts,platform,{revision=4,criteria=ENV.criteria,segments=[ENV],plans=null}={}){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lt-formats-'))),run=path.join(root,'run'),state=path.join(run,'state');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(state,'wp'),{recursive:true});
  const home=path.join(root,'home');fs.mkdirSync(home);
  const repo=path.join(root,'repo'),gitEnv={PATH:process.env.PATH,HOME:home};
  execFileSync('git',[...GIT,'init','-q',repo],{env:gitEnv});
  const git=(...args)=>execFileSync('git',[...GIT,'-C',repo,...args],{encoding:'utf8',env:gitEnv}).trim();
  const [C1,C2]=['v1 reads the wrong version\n','v2 reads the version\n'].map((body,i)=>{
    fs.writeFileSync(path.join(repo,'app.txt'),body);git('add','-A');git('commit','-q','-m','v'+(i+1));return git('rev-parse','HEAD');});
  const contract=save(path.join(run,'contract.json'),{goal:'record formats in a local sandbox',
    criteria:criteria.map(id=>({id,requirement:id+' works',verify:'read back',...(plans?{verificationPlan:plans}:{})}))});
  if(segments)save(path.join(run,'segments.json'),{segments});
  const binding={platform,workflowVersion:11,...(revision===null?{}:{workflowRevision:revision}),executorId:'exec',supervisorId:'sup',
    allowedRoots:[root],projectRoot:repo,executorLog:save(path.join(run,'executor.jsonl'),''),dispatchAudit:{enabled:true},
    contractSha256:sha(contract)};
  save(path.join(run,'binding.json'),binding);
  const actor=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
  const env={...process.env,HOME:home,TMPDIR:root,CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude'),
    LONG_TASK_TELEMETRY_DIR:path.join(root,'telemetry'),PYTHONDONTWRITEBYTECODE:'1'};
  for(const key of IDENTITY)delete env[key];
  let seq=0;
  const input=data=>save(path.join(root,'in',String(++seq).padStart(3,'0')+'.json'),data);
  // An entry point run as the bound supervisor (sup) or mainline (exec), the way the skill adapters run it.
  const cli=(script,args,who='exec')=>{
    const r=spawnSync(process.execPath,[path.join(scripts,script+'.cjs'),...args],{env:{...env,[actor]:who},encoding:'utf8',timeout:60000});
    let out=null;try{out=JSON.parse(r.stdout);}catch{}
    return {code:r.status,out,err:(r.stderr||'').trim(),stdout:r.stdout};
  };
  const batch=(op,data,who=['freeze','exception'].includes(op)?'sup':'exec')=>cli('test-batch',[op,run,input(data)],who);
  const ok=(r,label)=>{assert.equal(r.code,0,label+': '+r.err);return r.out;};
  const refused=(r,pattern,label)=>{assert.equal(r.code,1,label+' should be refused: '+r.stdout);assert.match(r.err,pattern,label);return r.err;};
  const at=(...parts)=>path.join(root,...parts);
  const api=name=>require(path.join(scripts,name+'.cjs'));
  const batches=()=>JSON.parse(fs.readFileSync(path.join(run,'test-batches.json'),'utf8')).batches;
  return {root,run,state,repo,C1,C2,binding,actor,env,input,cli,batch,ok,refused,at,api,batches};
}
// A batch of the three questions, each original planned under e/<batch>/.
const casesOf=(f,batchId)=>QUESTIONS.map(([id,feature,criterion,dependsOn])=>({id,feature,criteria:[criterion],dependsOn,expected:'ok',evidence:f.at('e',batchId,id+'.json')}));
const freezeOf=(f,batchId,commit,extra={})=>({batchId,segment:'ENV',target:'internal',environment:'staging',commit,cases:casesOf(f,batchId),...extra});
// The original a test tool writes when it observes a question, and the registration that points at it.
function observe(f,batchId,commit,id,outcome,extra={}){
  const evidence=save(f.at('e',batchId,id+'.json'),{id,commit,outcome,...(extra.defect?{defect:extra.defect}:{}),observed:'read back '+id});
  return {batchId,commit,environment:'staging',id,evidence,outcome,...extra};
}
// A work package file the mainline writes for a package it handles itself.
function wpFile(f,id,status,tags=[]){
  const workspace=f.at('ws',id);fs.mkdirSync(workspace,{recursive:true});
  return save(path.join(f.state,'wp',id+'.md'),['[工作包] id='+id+'；依賴：無','[狀態] '+JSON.stringify(status),...tags,
    '[工作區]','path: '+workspace,'worktree: w-'+id,'base: '+f.C1,'[可修改範圍]','無','[共用資源]','無',''].join('\n'));
}
const baseFile=(f,ids)=>save(path.join(f.run,'base.json'),{capacity:{verified:3,evidence:['test']},
  acceptance:{revision:f.C1,items:ids.map(id=>({id,status:'PENDING',evidence:['contract:'+id]}))}});

for(const [platform,prefix] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.join(repoRoot,prefix,'skills/long-task-supervisor/scripts');
  const setup=(t,options)=>fixture(t,scripts,platform,options);

  test(platform+' / test batch: each undefined field, each missing part of a failure review and each field that differs from the freeze is named with what to write',t=>{
    const f=setup(t),{C1,batch,ok,refused}=f;
    // F6: a misspelt optional field used to be dropped. previousBatch turned a revision into a new batch, dependOn made a
    // question independent. The refusal names the field and the fields the format defines.
    refused(batch('freeze',freezeOf(f,'b1',C1,{previousBatch:'b0'})),/批次有未定義的欄位 previousBatch。允許的欄位：.*previousBatchId/,'previousBatch');
    const typo=freezeOf(f,'b1',C1);typo.cases[1].dependOn=typo.cases[1].dependsOn;delete typo.cases[1].dependsOn;
    refused(batch('freeze',typo),/第 2 題 access 有未定義的欄位 dependOn。允許的欄位：.*dependsOn/,'dependOn');
    // N14: a freeze names the dependency the batch does not have and the fields it lacks.
    const unknown=freezeOf(f,'b1',C1);unknown.cases[1].dependsOn=['nosuch'];
    refused(batch('freeze',unknown),/access 的 dependsOn 有本批沒有的題號 "nosuch"（本批題號：version、access、ready）/,'dependsOn nosuch');
    const bare=freezeOf(f,'b1',C1);delete bare.target;delete bare.environment;
    refused(batch('freeze',bare),/缺批次、候選、交付目標、環境、區段或必測清單：target、environment 要填/,'no target or environment');
    // N13: an original planned outside the task could never be registered, so the freeze refuses it at once.
    const outside=freezeOf(f,'b1',C1);outside.cases[0].evidence='/etc/version.json';
    refused(batch('freeze',outside),/題 version 的原件位置 \/etc\/version\.json 超出任務授權範圍，之後登記結果會被拒收/,'evidence outside the task');
    // A path in a refusal is shown whole, because the fix is to write it right: a long one keeps its file name.
    const relative=freezeOf(f,'b1',C1);relative.cases[0].evidence='e/'+'a-long-folder-name/'.repeat(5)+'version.json';
    refused(batch('freeze',relative),new RegExp('version 的 evidence 收到 "'+relative.cases[0].evidence+'"'),'a long relative path');
    ok(batch('freeze',freezeOf(f,'b1',C1)),'freeze b1');
    // F6 on a result: a misspelt failureReview left the failure unchecked.
    refused(batch('result',observe(f,'b1',C1,'version','FAIL',{defect:'D1',failurReview:REVIEW})),/結果登記有未定義的欄位 failurReview。允許的欄位：.*failureReview/,'failurReview');
    refused(batch('result',observe(f,'b1',C1,'version','FAIL',{defect:'D1',failureReview:{...REVIEW,owner:'ENV'}})),
      /failureReview 有未定義的欄位 owner。允許的欄位：cause、reproduce、checkedBy、impact/,'failureReview.owner');
    // F7: a failure review counts only with its cause, how to reproduce it, who checked it and the questions it touches.
    const fail=failureReview=>batch('result',observe(f,'b1',C1,'version','FAIL',{defect:'D1',failureReview}));
    refused(fail({...REVIEW,cause:' '}),/題 version 的 failureReview：缺 cause（根因），都要填非空文字/,'no cause');
    refused(fail({impact:['version']}),/缺 cause（根因）、reproduce（重現方式）、checkedBy（核實者），都要填非空文字/,'three parts missing');
    refused(fail({...REVIEW,impact:['access']}),/impact 要含失敗題 version/,'impact without the failed question');
    refused(fail({...REVIEW,impact:[]}),/impact 須為受影響題號的非空陣列，收到 空陣列/,'empty impact');
    refused(fail({...REVIEW,impact:['version','nosuch']}),/impact 有本批沒有的題號 "nosuch"，本批題號：version、access、ready/,'unknown impact');
    refused(fail('checked by the mainline'),/題 version 的 failureReview 須為物件 \{cause,reproduce,checkedBy,impact\}，收到 字串/,'review as text');
    // N14: a registration that differs from its original or from the freeze names the field and the value expected.
    const good=observe(f,'b1',C1,'version','FAIL',{defect:'D1',failureReview:REVIEW});
    const {outcome,...noOutcome}=good;
    refused(batch('result',noOutcome),/原件與候選、環境、題號或結果不符：version，outcome 原件寫 "FAIL"，登記寫 （未填）/,'outcome missing');
    refused(batch('result',{...good,outcome:'fail'}),/outcome 原件寫 "FAIL"，登記寫 "fail"，outcome 只能填 PASS、FAIL、SKIPPED、BLOCKED/,'lower case');
    refused(batch('result',{...good,evidence:[good.evidence]}),/題號、候選、環境或原件位置與凍結內容不符：evidence 應為 ".*version\.json"，收到 \[/,'evidence as a list');
    refused(batch('result',{...good,commit:'rev-z'}),new RegExp('commit 應為 "'+C1+'"，收到 "rev-z"'),'another commit');
    refused(batch('result',observe(f,'b1',C1,'version','pass')),/outcome 只能填 PASS、FAIL、SKIPPED、BLOCKED，收到 "pass"/,'lower case in both');
    refused(batch('result',observe(f,'b1',C1,'version','FAIL')),/只有實際缺陷計入失敗，須附缺陷編號：FAIL 要填 defect，收到 （未填）/,'FAIL without defect');
    ok(batch('result',observe(f,'b1',C1,'version','FAIL',{defect:'D1',failureReview:REVIEW})),'version fails with its review');
    refused(batch('result',observe(f,'b1',C1,'access','SKIPPED',{blockedBy:'version'})),
      /未跑項須附原因與接續方式：SKIPPED 要填 reason 與 next，收到 reason （未填）、next （未填）/,'no reason');
    const skip={reason:'沒有版本輸入',next:'修正後補跑'};
    refused(batch('result',observe(f,'b1',C1,'access','SKIPPED',{blockedBy:'ready',...skip})),/blockedBy 填本題相依而沒過的前題（相依：version），收到 "ready"/,'blockedBy');
    ok(batch('result',observe(f,'b1',C1,'access','SKIPPED',{blockedBy:'version',...skip})),'access skipped');
    refused(batch('result',observe(f,'b1',C1,'ready','PASS')),/須核對所有使用的輸入來源：inputs 要為每個相依題列一筆（相依：access），收到 0 筆/,'no inputs');
    refused(batch('exception',{batchId:'b1',commit:C1,exceptionId:'x',kind:'external',scope:['ready'],reason:'r',owner:'ENV',next:'n',receipt:f.at('r.json'),note:'n'}),
      /例外登記有未定義的欄位 note。允許的欄位：.*receipt/,'exception note');
    // N14: an acceptance sent for another version says so (submission-review runs this gate), where it used to list the
    // questions still to retest as if they were the reason.
    assert.throws(()=>f.api('test-batch').guard(f.run,'accept',{criteria:['ENV-2'],commit:'rev-z'}),
      new RegExp('採認須同版真實通過：送驗版本 "rev-z" 和測試批次 b1 的候選 '+C1+' 不同。送驗的版本要和批次候選相同'));
  });

  test(platform+' / test batch: a skipped question beside registered samples names the unavailable record it needs',t=>{
    const f=setup(t,{segments:null}),{C1,batch,ok,refused}=f;
    const sample=save(f.at('samples','token.json'),{token:'redacted'});
    save(path.join(f.run,'segments.json'),{segments:[{...ENV,smoke:{scenarios:QUESTIONS.map(([id,,criterion,dependsOn])=>({id,criteria:[criterion],dependsOn,endToEnd:id==='ready',maxMinutes:1})),
      handoffs:[{id:'token',checker:'check-token',samples:path.dirname(sample)}]}}]});
    ok(batch('freeze',freezeOf(f,'b1',C1)),'freeze b1');
    ok(batch('result',observe(f,'b1',C1,'version','FAIL',{defect:'D1',failureReview:REVIEW})),'version fails');
    // Before, this refusal read "缺少可讀原件：undefined".
    refused(batch('result',observe(f,'b1',C1,'access','SKIPPED',{blockedBy:'version',reason:'沒有版本輸入',next:'修正後補跑'})),
      /題 access 登記 SKIPPED，但已登記的交接樣本目錄有內容：填 unavailable，指向核對樣本不適用的原件/,'unavailable missing');
  });

  test(platform+' / test-batch.md: the documented exception and its receipt, the repair and the documented retest are taken as written',t=>{
    const f=setup(t),{C1,C2,batch,cli,ok,refused,at}=f;
    const doc=fs.readFileSync(path.join(scripts,'..','references','test-batch.md'),'utf8');
    const blocks=[...doc.matchAll(/\x60\x60\x60json\n([\s\S]*?)\n\x60\x60\x60/g)].map(m=>m[1]);
    // The examples with this run's folder for /work and its two commits for rev-a and rev-b.
    const example=(label,match)=>{const found=blocks.filter(match);assert.equal(found.length,1,label+' appears once in test-batch.md');
      return JSON.parse(found[0].split('/work/').join(at('work')+'/').split('rev-a').join(C1).split('rev-b').join(C2));};
    const frozen=example('freeze',b=>b.includes('"batchId":"env-a","segment":"ENV"'));
    delete frozen.samples; // a sample needs a registered checker; the section on samples is tested elsewhere
    ok(batch('freeze',frozen),'env-a freezes as documented');
    const original=r=>save(r.evidence,{id:r.id,commit:r.commit,outcome:r.outcome,...(r.defect?{defect:r.defect}:{}),observed:'documented run'});
    const version=example('version FAIL',b=>b.includes('"id":"version","outcome":"FAIL"'));original(version);
    ok(batch('result',version),'version FAIL as documented');
    const access=example('access SKIPPED',b=>b.includes('"id":"access","outcome":"SKIPPED"'));original(access);
    ok(batch('result',access),'access SKIPPED as documented');
    // F8: the exception, and the receipt the supervisor writes for it, both as documented. A receipt that differs is
    // refused field by field with the value to copy.
    const ruling=example('exception',b=>b.includes('"exceptionId":"unblock1"')&&b.includes('"receipt"'));
    const receipt=example('exception receipt',b=>b.includes('"exceptionId":"unblock1"')&&!b.includes('"receipt"'));
    save(ruling.receipt,{...receipt,owner:'QA'});
    refused(batch('exception',ruling),/例外回執與本次裁決、範圍或責任不符。.*不符：owner 應為 "ENV"，回執寫 "QA"/,'a receipt naming another owner');
    save(ruling.receipt,receipt);
    ok(batch('exception',ruling),'the documented exception and receipt');
    const ready={batchId:'env-a',commit:C1,environment:'staging',id:'ready',outcome:'SKIPPED',blockedBy:'access',reason:'上游無輸出且無適用樣本',
      next:'修正版本讀回後補跑',evidence:frozen.cases.find(c=>c.id==='ready').evidence};
    original(ready);ok(batch('result',ready),'ready cannot run either');
    // The repair package for D1 goes through the dispatch entry: dispatched with its defect and batch, then collected
    // with the commit it delivered, as test-batch.md asks before a retest. The mainline repairs it itself, so [缺陷]
    // marks it as a repair (a purpose is for subagent actions).
    const status={list:'inFlight',handle:'main',batchId:'env-a',acceptanceIds:['ENV-2']};
    wpFile(f,'FIX-D1',status,['[驗收條目] ENV-2','[缺陷] D1']);
    ok(cli('dispatch',['from-wp',f.run,f.state,'--base',baseFile(f,ENV.criteria)]),'the repair is dispatched');
    const report=save(at('work','fix-report.txt'),'D1 fixed');
    ok(cli('dispatch',['collect',f.run,f.state,'FIX-D1',f.input({status:{...status,list:'completed',evidence:[report]},commit:C2,verdict:{kind:'adopt'},findings:[]})]),
      'the repair is collected with its commit');
    // F8: the retest with the documented fields and receipt.
    const fields=example('retest fields',b=>b.includes('"previousBatchId":"env-a"')&&b.includes('"receipt"'));
    const impactReceipt=example('retest receipt',b=>b.includes('"previousBatchId":"env-a"')&&b.includes('"commit"'));
    const retest={...frozen,batchId:'env-b',commit:C2,cases:frozen.cases.map(c=>({...c,evidence:c.evidence.replace(at('work','a'),at('work','b'))})),...fields};
    const {impact,...noImpact}=impactReceipt;save(fields.receipt,noImpact);
    refused(batch('freeze',retest),/改版回執須核對批次、候選與影響題目。.*impact 應為 \["version","access","ready"\]，回執寫 （未填）/,'a receipt without impact');
    save(fields.receipt,impactReceipt);
    const b=ok(batch('freeze',retest),'the documented retest freezes');
    assert.deepEqual(b.pending,['version','access','ready']);
    assert.equal(f.batches().find(x=>x.batchId==='env-a').successor,'env-b');
  });

  test(platform+' / failure review: a repair proves the failure with all four parts before it is dispatched, and the retest reads the same proof',t=>{
    const f=setup(t),{C1,C2,batch,cli,ok,refused,at}=f;
    ok(batch('freeze',freezeOf(f,'b1',C1)),'freeze b1');
    const version=observe(f,'b1',C1,'version','FAIL',{defect:'D1'});
    ok(batch('result',version),'version fails, its review left to the repair');
    for(const [id,blockedBy] of [['access','version'],['ready','access']])
      ok(batch('result',observe(f,'b1',C1,id,'SKIPPED',{blockedBy,reason:'沒有上游輸出',next:'D1 修正後補跑'})),id+' skipped');
    const proof=extra=>({batchId:'b1',id:'version',sha256:sha(version.evidence),cause:'讀錯欄位',checkedBy:'獨立測試者',impact:['version','access','ready'],...extra});
    wpFile(f,'FIX-D1',{list:'inFlight',handle:'main',batchId:'b1',acceptanceIds:['ENV-2'],failureProofs:[proof()]},['[驗收條目] ENV-2','[缺陷] D1']);
    refused(cli('dispatch',['from-wp',f.run,f.state,'--base',baseFile(f,ENV.criteria)]),
      /version：先核實失敗原件。修正包 FIX-D1 的 failureProofs：缺 reproduce（重現方式），都要填非空文字。證據不足先獨立重現並保留原件/,'a proof without reproduce');
    assert.equal(fs.existsSync(path.join(f.run,'dispatch.json')),false,'nothing is dispatched');
    // A collected repair whose proof lacks a part stops the retest freeze, naming the part.
    const adopted=failureProofs=>save(path.join(f.run,'dispatch.json'),{packages:{inFlight:[],ready:[],blocked:[],returned:[],
      completed:[{id:'FIX-D1',defects:['D1'],commit:C2,collectedAt:new Date().toISOString(),acceptanceIds:['ENV-2'],batchId:'b1',failureProofs}]}});
    adopted([proof()]);
    const retest=freezeOf(f,'b2',C2,{previousBatchId:'b1',impact:['version'],reason:'D1 修正後重驗',
      receipt:save(at('receipts','b2.json'),{previousBatchId:'b1',batchId:'b2',commit:C2,reason:'D1 修正後重驗',impact:['version']})});
    refused(batch('freeze',retest),/補驗前先補齊失敗核實：修正包 FIX-D1 的 failureProofs（題 version）：缺 reproduce（重現方式）/,'a retest after a partial proof');
    adopted([proof({reproduce:'依原題重讀版本'})]);
    assert.deepEqual(ok(batch('freeze',retest),'a retest after a complete proof').pending,['version','access','ready']);
  });

  test(platform+' / sealed plan: a misspelt field and a source outside the task are refused at sealing, an original that differs names the field, and a case before V4 seals as before',t=>{
    for(const revision of [4,null]){
      const f=setup(t,{revision,criteria:['A'],segments:null}),verify=f.api('verify-run');
      const pack={id:'P',attemptId:'att-P',handle:'agent:tester',commit:f.C1,deliveryRole:'test',acceptanceIds:['A']};
      const cases=KINDS.map((kind,i)=>({id:kind,kind,input:i,target:'export',forbidden:'publish',acceptanceIds:['A'],dependsOn:[],
        steps:[{operation:'size',expected:'2',next:'end',compare:'exact'}]}));
      const plan=first=>({author:'agent:tester',blind:true,commit:f.C1,cases:[{...cases[0],...first},...cases.slice(1)]});
      const typo=plan({source:[save(f.at('runs','normal.log'),'size 2')]}),outside=plan({sources:['/etc/hosts']});
      if(revision===null){
        for(const p of [typo,outside])assert.ok(verify.freeze(f.run,pack,p).id,'a case before V4 seals as v1.33.0 did');
        assert.throws(()=>verify.withdraw(f.run,{planId:'x',reason:'r',impact:['normal']}),/撤回補驗題本只用在新案/);
        continue;
      }
      // F6: sources spelt source was dropped, and the question sealed without the file its run must produce.
      assert.throws(()=>verify.freeze(f.run,pack,typo),/第 1 題 normal 有未定義的欄位 source。允許的欄位：.*sources/);
      assert.throws(()=>verify.draft(typo),/第 1 題 normal 有未定義的欄位 source/);
      // N13: a source outside the task is refused when sealed, by the rule the intake uses later.
      assert.throws(()=>verify.freeze(f.run,pack,outside),/normal：sources 的 "\/etc\/hosts" 不是任務授權範圍內的絕對路徑，收件時會被拒收/);
      const sealed=verify.freeze(f.run,pack,plan({}));
      // N14: an original that differs from the handed result names each field with both values.
      const results=cases.map(c=>({id:c.id,inputSource:'real',target:'export',calls:1,evidence:f.at('originals',c.id+'.json'),effects:[],
        steps:[{operation:'size',observed:'2',next:'end'}]}));
      for(const v of results){const {evidence,...rest}=v;save(evidence,{...rest,planId:sealed.id,commit:f.C1});}
      delete results[0].calls;
      assert.throws(()=>verify.receive(f.run,pack,{planId:sealed.id,before:f.C1,after:f.C1,ran:4,startedAt:new Date().toISOString(),results}),
        /normal：原件與題號、版本、觀察、缺陷或副作用不符。原件 .*normal\.json 和交回的結果不同：calls（原件 1，交回 （未填））/);
    }
  });

  test(platform+' / collect: a misspelt field in a V4 result file is named, a package the mainline did itself needs no verdict, and a submission answered with three gaps hears all three',t=>{
    for(const revision of [4,null]){
      const f=setup(t,{revision,criteria:['a'],segments:null,plans:{checkAt:'criterion',evidenceOnly:true}});
      const list=revision===4?'completed':'returned',proof=save(f.at('evidence.txt'),'observed');
      for(const id of ['P','M'])wpFile(f,id,{list:'inFlight',handle:'main',acceptanceIds:['a']});
      f.ok(f.cli('dispatch',['from-wp',f.run,f.state,'--base',baseFile(f,['a'])]),'from-wp');
      const status={list,handle:'main',acceptanceIds:['a'],evidence:[proof],...(list==='returned'?{resultEvidence:[proof]}:{})};
      const collect=(id,data)=>f.cli('dispatch',['collect',f.run,f.state,id,f.input(data)]);
      // N12: the mainline's own package is collected without a verdict or findings, as the references say.
      f.ok(collect('M',{status,commit:f.C1}),'a main package without verdict or findings');
      const result={status,commit:f.C1,verdict:{kind:'adopt'},findings:[]};
      if(revision===null){f.ok(collect('P',{...result,verdit:{kind:'adopt'}}),'a case before V4 still takes the extra field');continue;}
      // F6: the field the format does not define is named with the fields it does define, and nothing is written.
      f.refused(collect('P',{...result,verdit:{kind:'adopt'}}),/收件檔有未定義的欄位 verdit。允許的欄位：attemptId、status、verdict、findings、acceptance、commit、testRun、ruling/,'verdit');
      f.ok(collect('P',result),'the same result without it');
      // N10: a submission answered without a reply, a lane close or one ruling per package hears all three at once.
      const sent=f.cli('candidate',[f.run,f.state,'P',f.at('m1.json'),'--source',f.repo,f.C1,'--review',
        save(f.at('m1.review.json'),{evidenceOnly:true,intent:{a:'pass'},evidence:{a:[proof]}}),proof]);
      assert.equal(sent.code,0,sent.err);
      const line=sent.stdout.trim().split('\n').find(row=>row.startsWith('LONG_TASK_EVENT '));
      const event={...JSON.parse(line.slice('LONG_TASK_EVENT '.length)),id:'evt-sub'};
      assert.throws(()=>f.api('task-policy').decision(f.binding,{},event,{eventId:'evt-sub',disposition:'reply'},f.run),e=>{
        assert.match(e.message,/^裁決有 3 處要補，請一次補齊再送：1\. 裁決須附 laneClose /);
        assert.match(e.message,/Missing specific reply：reply 與 reject 要附給執行端看的具體回覆 reply/);
        assert.match(e.message,/逐包裁決要和這次送審登記的工作包一一對應。這一版登記在：P；裁決附了：（沒附）/);
        return true;});
      // The supervisor's decision entry (supervise.cjs decision) hands the run on, so it hears the same three gaps.
      const guard=f.api('guard'),answer={eventId:'evt-sub',disposition:'reply'};
      assert.throws(()=>platform==='codex'?guard.validateDecision(f.binding,{},event,answer,[],f.run):guard.validateDecision(f.binding,{},event,answer,f.run),
        /裁決有 3 處要補，請一次補齊再送：.*逐包裁決要和這次送審登記的工作包一一對應/);
    }
  });

  test(platform+' / decision: every gap is named at once, a misspelt field is named, and a V4 lane close points only at files that exist',t=>{
    const f=setup(t,{segments:null}),policy=f.api('task-policy'),guard=f.api('guard');
    const v4=f.binding,old={...f.binding};delete old.workflowRevision;
    const event={id:'e1',kind:'progress'},contract={criteria:[{id:'ENV-1'}]};
    const note=save(f.at('close','checked.txt'),'lane checked'),receipt=save(f.at('close','handoff.json'),{to:'lane B'});
    const laneClose=(handoff={},extra={})=>({status:'working',todo:['wire the export'],handoffs:[{item:'export',to:'lane B',receipt,criterionId:'ENV-1',...handoff}],
      evidence:[note,'read the lane log'],...extra});
    const decision=(extra={})=>({eventId:'e1',disposition:'observe',reason:'the lane is still working',laneClose:laneClose(),...extra});
    const decide=(cfg,d)=>policy.decision(cfg,contract,event,d,f.run);
    decide(v4,decision());decide(old,decision());
    // F6: principleReview belongs to an amendment or a pending answer. On a decision it was dropped without a word.
    assert.throws(()=>decide(v4,decision({principleReview:[]})),/Error: 裁決有未定義的欄位 principleReview。允許的欄位：eventId、disposition、reply/);
    decide(old,decision({principleReview:[]}));
    // The supervisor's decision entry (supervise.cjs decision, and decision-preflight on Claude Code) reads the same check.
    const validate=d=>platform==='codex'?guard.validateDecision(v4,contract,event,d,[],f.run):guard.validateDecision(v4,contract,event,d,f.run);
    assert.throws(()=>validate(decision({laneClosed:true})),/裁決有未定義的欄位 laneClosed/);
    // N10: three gaps in one refusal, and a ruling written as an object says which type it needs.
    assert.throws(()=>decide(v4,{eventId:'e1',disposition:'reply',packageRulings:{id:'P'}}),e=>{
      assert.match(e.message,/^裁決有 3 處要補，請一次補齊再送：1\. 裁決須附 laneClose .*這次要補：laneClose 須為物件，收到 未填 2\. packageRulings 須為陣列 \[\{id,accepted,failed,remaining\}\]，每個送審工作包一筆，收到 物件 3\. Missing specific reply/);
      assert.doesNotMatch(e.message,/is not iterable/);return true;});
    assert.throws(()=>decide(old,decision({disposition:'reply',reply:'continue',packageRulings:{id:'P'}})),
      e=>{assert.equal(e.message,'packageRulings 須為陣列 [{id,accepted,failed,remaining}]，每個送審工作包一筆，收到 物件');return true;});
    // Every sentence with a time or threshold and no source is named, not only the first.
    assert.throws(()=>decide(v4,decision({disposition:'reply',reply:'明天 10:00 前交件。另外最多 3 次重試。'})),/時間或門檻須逐句附來源：明天 10:00 前交件。 另外最多 3 次重試。/);
    // Every gap of a lane close is named in one line.
    assert.throws(()=>decide(old,decision({laneClose:{status:'done',todo:'x',handoffs:[{item:'export'}],evidence:''}})),e=>{
      assert.match(e.message,/這次要補：status 填 working、waiting、closed 其中一個，收到 "done"，todo 須為陣列，沒有待辦填 \[\]，收到 字串，第 1 筆移交缺 to、receipt，evidence 要填結案依據，收到 空白字串$/);
      assert.doesNotMatch(e.message,/缺 criterionId/);return true;});
    // N11: in a V4 case the files a lane close names must exist, a receipt is a file or a message identifier, and each
    // handoff names its criterion. A case before V4 keeps v1.33.0, which reads only that each part is filled.
    const gaps=[
      [laneClose({},{evidence:[f.at('close','missing.txt')]}),/laneClose\.evidence 的 .*missing\.txt 不存在：以 \/ 開頭的 evidence 當作檔案路徑核對/],
      [laneClose({receipt:f.at('close','missing.json')}),/laneClose 第 1 筆移交的回執檔 .*missing\.json 不存在/],
      [laneClose({receipt:'sent to lane B'}),/laneClose 第 1 筆移交的 receipt「sent to lane B」不是回執檔路徑，也不像訊息識別/],
      [laneClose({receipt:{file:receipt}}),/laneClose 第 1 筆移交的 receipt 要填字串：回執檔的絕對路徑，或送訊回報的訊息識別，收到 物件/],
      [laneClose({criterionId:undefined}),/laneClose 第 1 筆移交缺 criterionId：填這筆移交承接的驗收條文 ID/]];
    for(const [close,pattern] of gaps){
      assert.throws(()=>decide(v4,decision({laneClose:close})),pattern);
      decide(old,decision({laneClose:close}));
    }
    decide(v4,decision({laneClose:laneClose({receipt:'msg_0193a7'})}));
  });

  // Package P's four questions: normal and boundary answer A, error and mutation answer B. The first round fails error.
  // Two retests are sealed from that breakpoint: X goes out and is not handed back, Y passes and is collected.
  function retests(t){
    const f=setup(t,{criteria:['A','B'],segments:null}),verify=f.api('verify-run');
    const P={id:'P',attemptId:'att-P',handle:'agent:tester-P',commit:f.C1,deliveryRole:'test',acceptanceIds:['A','B'],
      instructions:{stops:[{kind:'human_checkpoint',when:'permission missing'}]}};
    const catalog=KINDS.map((kind,i)=>({id:kind,kind,input:i,target:'export',forbidden:'publish',acceptanceIds:[i<2?'A':'B'],dependsOn:[],
      steps:[{operation:'size',expected:'2',next:'end',compare:'exact'}]}));
    const seal=(cases,extra={})=>verify.freeze(f.run,P,{author:P.handle,blind:true,commit:f.C1,cases,...extra});
    // The tester's result, with the original written when each question was observed and the file the run produced.
    const result=(sealed,cases,failed=[])=>{
      const r={planId:sealed.id,before:f.C1,after:f.C1,ran:cases.length,results:cases.map(c=>{
        const tag=sealed.id.slice(0,8)+'-'+c.id,bad=failed.includes(c.id);
        return {id:c.id,inputSource:'real',target:c.target,calls:1,evidence:f.at('originals',tag+'.json'),effects:[],
          sources:[save(f.at('runs',tag+'.log'),'export size '+(bad?3:2))],steps:[{operation:'size',observed:bad?'3':'2',next:'end'}],
          ...(bad?{defect:'D-'+c.id}:{})};})};
      for(const v of r.results){const {evidence,...rest}=v;save(evidence,{...rest,planId:r.planId,commit:r.before});}
      return r;
    };
    const freezeBatch=(batchId,evidenceOf,revision)=>f.batch('freeze',{batchId,segment:'main',target:'app',environment:'lab',commit:f.C1,
      cases:catalog.map(c=>({id:c.id,feature:'export '+c.id,expected:'2',criteria:c.acceptanceIds,dependsOn:[],evidence:evidenceOf(c.id)})),
      ...(revision?{previousBatchId:revision.from,reason:'retest the failure',impact:revision.impact,receipt:save(f.at('receipts',batchId+'.json'),
        {reason:'retest the failure',batchId,commit:f.C1,previousBatchId:revision.from,impact:revision.impact})}:{})});
    const register=(batchId,v)=>f.ok(f.batch('result',{batchId,commit:f.C1,environment:'lab',id:v.id,evidence:v.evidence,outcome:v.defect?'FAIL':'PASS',
      ...(v.defect?{defect:v.defect,failureReview:{cause:'the export writes one byte too many',reproduce:'run the export again',checkedBy:'tester',impact:[v.id]}}:{})}),
      batchId+' '+v.id);
    const collect=r=>{r.startedAt=new Date().toISOString();P.testRun=verify.receive(f.run,P,r);return r;};
    const first=seal(catalog),r1=result(first,catalog,['error']);
    f.ok(freezeBatch('B1',id=>r1.results.find(v=>v.id===id).evidence),'freeze B1');
    for(const v of r1.results)register('B1',v);
    collect(r1);
    const retest=catalog.filter(c=>c.id==='error');
    const X=seal(retest,{resumeOf:first.id,impact:'rerun error (X)'}),Y=seal(retest,{resumeOf:first.id,impact:'rerun error (Y)'});
    const ry=result(Y,retest);
    f.ok(freezeBatch('B2',id=>id==='error'?ry.results[0].evidence:f.at('b2',id+'.json'),{from:'B1',impact:['error']}),'freeze B2');
    register('B2',ry.results[0]);
    collect(ry);
    // X handed in late: recorded beside Y, never replacing it.
    const late=failed=>{const rx=result(X,retest,failed);rx.startedAt=new Date().toISOString();return ()=>verify.receive(f.run,P,rx);};
    const withdraw=(data,who='sup')=>f.cli('verify-run',['withdraw',f.run,f.input(data)],who);
    const explain=id=>verify.explain(f.run,P,{criterionId:id}),review=id=>verify.review(f.run,P,{criterionId:id});
    return {...f,verify,P,first,X,Y,ry,late,withdraw,explain,review};
  }

  test(platform+' / retests: a retest sealed from the same breakpoint and never handed back keeps its criterion open until the supervisor withdraws it with a reason',t=>{
    const g=retests(t),X12=g.X.id.slice(0,12);
    // Y alone does not prove B: X was sealed for the same question and may hold a failure nobody handed over.
    assert.equal(g.explain('A'),'','A has no question in X');
    assert.equal(g.verify.eligible(g.run,g.P,{criterionId:'B'}),false);
    assert.match(g.explain('B'),new RegExp('同一斷點另封的補驗 '+X12+'（題 error）還沒有結果，也沒有撤回：收件記下它的結果，或由監督用 verify-run\\.cjs withdraw 撤回並寫明理由'));
    assert.deepEqual(g.review('B').open,[{planId:g.X.id,packageId:'P',cases:['error']}]);
    // The intake gate says why when B is reported as passed (work-package receive, which dispatch collect runs).
    assert.throws(()=>g.api('work-package').receive(g.run,g.binding,g.P,{input:{verdict:{kind:'adopt'},findings:[],testRun:g.ry},
      updates:[{id:'B',status:'PASS'}],state:{list:'returned'}}),new RegExp('B：未驗或待真實串接不得採認：同一斷點另封的補驗 '+X12));
    // Only the supervisor withdraws, with a reason and the questions of that plan it leaves unanswered.
    const why='Y already reran error on the same version';
    g.refused(g.withdraw({planId:g.X.id,reason:why,impact:['error']},'exec'),/Only the original supervisor may update this run/,'the mainline');
    g.refused(g.withdraw({planId:g.X.id,reason:why,impact:['normal']}),/impact 列這份題本裡受影響的題號陣列，不重複，可用的題號：error/,'impact outside X');
    g.refused(g.withdraw({planId:g.X.id,impact:['error']}),/撤回要寫 reason/,'no reason');
    g.refused(g.withdraw({planId:g.X.id,reason:why,impact:['error'],note:'n'}),/撤回輸入有未定義的欄位 note。允許的欄位：planId、reason、impact/,'extra field');
    g.refused(g.withdraw({planId:g.first.id,reason:why,impact:['error']}),/只能撤回補驗題本/,'the first round');
    g.refused(g.withdraw({planId:g.Y.id,reason:why,impact:['error']}),/這份補驗已有結果，不能撤回/,'Y has its result');
    const record=g.ok(g.withdraw({planId:g.X.id,reason:why,impact:['error']}),'withdraw X');
    assert.deepEqual([record.resumeOf,record.reason,record.impact],[g.first.id,why,['error']]);
    assert.equal(g.explain('B'),'');
    assert.ok(g.review('B').history.some(h=>h.planId===g.X.id&&h.sibling&&h.withdrawn?.reason===why),'the withdrawal stays in the history');
    assert.equal(g.ok(g.withdraw({planId:g.X.id,reason:why,impact:['error']}),'the same withdrawal').duplicate,true);
    g.refused(g.withdraw({planId:g.X.id,reason:'another reason',impact:['error']}),/這份補驗已撤回，這次的理由或影響題號不同/,'another reason');
    // A failure handed in after the withdrawal is still recorded and still stops the pass.
    assert.throws(g.late(['error']),new RegExp('已把同一斷點另封的補驗 '+X12+' 的結果記入歷程，未過或未驗：error（缺陷 D-error）'));
    assert.equal(g.verify.eligible(g.run,g.P,{criterionId:'B'}),false);
    assert.match(g.explain('B'),new RegExp('error：同一斷點另封的補驗 '+X12+' 記了缺陷 D-error'));
  });

  test(platform+' / retests: a failing retest handed in late beside a passing one is kept in the history and keeps its question open',t=>{
    const g=retests(t),X12=g.X.id.slice(0,12);
    assert.throws(g.late(['error']),new RegExp('已把同一斷點另封的補驗 '+X12+' 的結果記入歷程，未過或未驗：error（缺陷 D-error）。這份結果不取代目前的補驗 '+g.Y.id.slice(0,12)));
    const plan=path.join(g.run,'test-plans',crypto.createHash('sha256').update(JSON.stringify(g.X.id)).digest('hex')+'.json');
    assert.ok(fs.existsSync(plan+'.result'),'the late result is kept beside its plan');
    const r=g.review('B');
    assert.equal(r.eligible,false);
    assert.ok(r.history.some(h=>h.planId===g.X.id&&h.sibling&&h.problem?.defect==='D-error'));
    assert.deepEqual(r.cases.find(c=>c.id==='error').conflict,{planId:g.X.id,defect:'D-error'});
    assert.equal(g.explain('A'),'');
    assert.equal(g.P.testRun.planId,g.Y.id,'the package test run stays Y');
  });

  test(platform+' / retests: a passing retest handed in late is recorded and does not hold the criterion back',t=>{
    const g=retests(t);
    assert.throws(g.late([]),/的結果記入歷程，未過或未驗：無/);
    assert.equal(g.explain('B'),'');
    assert.ok(g.review('B').history.some(h=>h.planId===g.X.id&&h.sibling&&!h.problem));
  });

  test(platform+' / follow-up 10: an opening branch settled by a source document quotes it where its words break',t=>{
    const f=setup(t,{segments:null}),rework=f.api('rework');
    const source=save(f.at('需求.md'),'# 需求\n我不同意這個修約，\n先維持原案。\n並行線數：2 條。\n'),at=new Date().toISOString();
    const intake=quote=>({lanes:2,confirmed:{quote:'理解一致',at},branches:[
      {id:'business',question:'商業目的',answer:'維持原案',settledBy:'source',source,quote},
      {id:'need',question:'功能需求目的',answer:'先維持原案',settledBy:'jay',quote:'先維持原案',at},
      {id:'lanes',question:'並行線數',answer:'2',settledBy:'jay',quote:'兩條',at}]});
    // "同意這個修約" drops the 不 that makes Jay's sentence a no.
    assert.throws(()=>rework.openingIntake(f.run,intake('同意這個修約')),/分支 business 的 quote 頭或尾落在字中間，可能把原意截反。請引用到標點、空白處或整句：.*需求\.md/);
    assert.throws(()=>rework.openingIntake(f.run,intake('我同意這個修約')),/分支 business 的 quote 不在來源文件裡：.*需求\.md/);
    // Spaces and line breaks are still ignored on both sides, and a quote cut at punctuation or a line break stands.
    for(const quote of ['我不同意這個修約','我不同意這個修約，先維持原案。','並行線數： 2 條','，先維持原案'])
      assert.equal(rework.openingIntake(f.run,intake(quote)).branches[0].quote,quote.trim(),quote);
  });

  test(platform+' / follow-up 11: a pending answer quoted from inside a run of Jay\'s words is refused with how to quote it',t=>{
    const run=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lt-formats-answer-')));
    t.after(()=>fs.rmSync(run,{recursive:true,force:true}));
    const file=name=>path.join(run,name),put=(name,value)=>save(file(name),value),read=name=>JSON.parse(fs.readFileSync(file(name),'utf8'));
    const supervisorId=crypto.randomUUID(),now=new Date().toISOString();
    const env={...process.env,CODEX_HOME:run,CLAUDE_CONFIG_DIR:run,CODEX_THREAD_ID:supervisorId,CLAUDE_SESSION_ID:supervisorId};
    for(const key of ['CODEX_TURN_ID','CODEX_SESSION_ID','LONG_TASK_HOME'])delete env[key];
    const source=put('input.md','核對完成，同意。');
    const contract={goal:'本機驗收',authorization:'本機作業',criteria:[{id:'A',mainPath:true,requirement:'可登入',verify:'讀回帳號',source:'input.md'}],
      principles:[{id:'private',quote:'不公開',scope:['A']}],sources:[{path:source,sha256:sha(source)}]};
    const contractSha256=sha(put('contract.json',contract)),log=file('sessions/2026/12/16/rollout-'+supervisorId+'.jsonl');
    save(log,JSON.stringify({type:'session_meta',payload:{id:supervisorId}})+'\n');
    put('binding.json',{platform,workflowVersion:11,workflowRevision:4,supervisorId,supervisorLog:log,executorId:crypto.randomUUID(),
      executorLog:put('executor.jsonl',''),projectRoot:run,allowedRoots:[run],contractSha256,createdAt:now});
    put('daemon-state.json',{phase:'idle',seen:[],messages:[],resolved:{}});
    put('pending-decisions.json',{schema:1,items:[{key:'terms',kind:'acceptance',ask:'是否同意',criteria:['A'],status:'open'}]});
    const say=row=>fs.appendFileSync(log,JSON.stringify({timestamp:now,...row})+'\n');
    const whole='我看過測試結果了。我不同意這個修約，先維持原案。';
    if(platform==='codex'){
      say({type:'event_msg',payload:{type:'task_started',thread_id:supervisorId,turn_id:'answer',
        turn_attribution:{turn_id:'answer',turn_trigger:'goal',initiating_agent_path:null,parent_turn_id:null,root_turn_id:'answer'}}});
      say({type:'response_item',payload:{type:'message',id:'msg_1',role:'user',content:[{type:'input_text',text:whole}],
        internal_chat_message_metadata_passthrough:{turn_id:'answer',content_item_kinds:['user.text'],content_item_metadata:[{provenance:{type:'user'}}]}},
        metadata:{retained_source:{id:{message_id:'msg_1',turn_id:'answer',role:'user'},complete:true},client_authored:false,user_input_order:1,history_sequence:1}});
      say({type:'event_msg',payload:{type:'item_completed',thread_id:supervisorId,turn_id:'answer',
        item:{type:'UserMessage',id:'item_1',content:[{type:'text',text:whole}],client_id:'client-1'}}});
    }else{
      const row=r=>say({sessionId:supervisorId,isSidechain:false,userType:'external',...r});
      row({type:'user',origin:{kind:'human'},message:{role:'user',content:'請處理事件'}});
      row({type:'assistant',message:{role:'assistant',content:[{type:'tool_use',id:'t',name:'Bash',input:{command:'ls'}}],stop_reason:'tool_use'}});
      row({type:'attachment',attachment:{type:'queued_command',source_uuid:'s',timestamp:now,commandMode:'prompt',humanTurn:true,origin:{kind:'human'},prompt:whole}});
    }
    const answer=quote=>spawnSync(process.execPath,[path.join(scripts,'supervise.cjs'),'pending',run,put('answer.json',{answer:[{key:'terms',quote,
      principleReview:[{id:'private',result:'match',reason:'授權不含公開發布'}]}]})],{env,encoding:'utf8',timeout:20000});
    // The refusal says how to quote, as contract-state says for saved words, so the supervisor fixes the quote at once.
    const cut=answer('同意這個修約');
    assert.notEqual(cut.status,0);
    assert.match(cut.stderr,/待決答覆須核實本回合的真人原話，另有原件請附 source。引文頭或尾落在字中間也會被拒，可能把原意截反。請引用到標點、空白處或整句/);
    assert.equal(read('pending-decisions.json').items[0].status,'open');
    const kept=answer('我不同意這個修約');
    assert.equal(kept.status,0,kept.stderr);
    assert.equal(read('pending-decisions.json').items[0].status,'answered');
  });
}
