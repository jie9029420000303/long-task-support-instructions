'use strict';
// R6I-13 rule 1 and rule 2. A person registers a test or review package's commit and workspace base by hand, often as an
// abbreviation, and the later records copy it: the sealed plan, the frozen batch, the test run, the receipt. Those
// copies are compared with the registration as written, so one commit written two ways split a package from its own
// evidence. Package A registered in 12 characters and package B in full could not share A's sealed plan, refused as
// another version. A new task now resolves the abbreviation where it is registered and stores the full commit, so every
// copy meets one spelling. An abbreviation that names several commits or none is refused there and then, with what to
// write instead. A legacy task registers as v1.33.0 did, and its refusal for a commit that differs from the workspace base
// now names both values and the one to copy. Every case runs dispatch.cjs, verify-run.cjs and test-batch.cjs, the
// entries the mainline, the tester and the supervisor use, on both platforms, with synthetic native logs in isolation.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const GIT=['-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false','-c','init.defaultBranch=main'];
const IDENTITY=['CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID','LONG_TASK_HOME'];
const KINDS=['normal','boundary','error','mutation'];
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const save=(file,x)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof x==='string'?x:JSON.stringify(x));return file;};
const time=()=>new Date().toISOString();
// One task repo for every case: C1 is the commit under test, and P1 and P2 share their first four characters.
const TOP=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lt-commit-entry-')));
test.after(()=>fs.rmSync(TOP,{recursive:true,force:true}));
const TEMPLATE=path.join(TOP,'template'),gitEnv={PATH:process.env.PATH,HOME:TOP};
const git=(dir,...args)=>execFileSync('git',[...GIT,'-C',dir,...args],{encoding:'utf8',env:gitEnv,stdio:['ignore','pipe','ignore']}).trim();
fs.mkdirSync(TEMPLATE);git(TEMPLATE,'init','-q');
fs.writeFileSync(path.join(TEMPLATE,'export.js'),'module.exports=rows=>rows.length;\n');git(TEMPLATE,'add','-A');git(TEMPLATE,'commit','-qm','v1');
const C1=git(TEMPLATE,'rev-parse','HEAD'),TREE=git(TEMPLATE,'rev-parse','HEAD^{tree}'),seen=new Map();
let P1=null,P2=null;
for(let i=0;i<20000&&!P1;i++){const c=git(TEMPLATE,'commit-tree',TREE,'-p',C1,'-m','probe '+i),key=c.slice(0,4);if(seen.has(key))[P1,P2]=[seen.get(key),c];else seen.set(key,c);}
git(TEMPLATE,'update-ref','refs/heads/p1',P1);git(TEMPLATE,'update-ref','refs/heads/p2',P2);
// The shortest spelling of C1 the repo resolves, 4 characters unless a probe commit happens to share them.
const short=n=>git(TEMPLATE,'rev-parse','--short='+n,C1),S4=short(4);
// The parallel-dispatch gate of the platform, run on the package files as the mainline runs it.
const gate=(platform,...files)=>{
  const executor=platform==='codex'?'codex/.agents/skills/goal-orchestrator':'claude-code/.claude/skills/long-task-orchestrator';
  const r=spawnSync('python3',[path.resolve(__dirname,'..',executor,'scripts/scope-overlap.py'),...files],
    {encoding:'utf8',timeout:30000,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
  return {code:r.status,said:(r.stdout||'')+(r.stderr||'')};
};

function fixture(t,platform,legacy=false){
  const codex=platform==='codex';
  const scripts=path.resolve(__dirname,'..',codex?'codex/.agents':'claude-code/.claude','skills/long-task-supervisor/scripts');
  const root=fs.realpathSync(fs.mkdtempSync(path.join(TOP,platform+'-'))),run=path.join(root,'run'),state=path.join(run,'state');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const at=(...parts)=>path.join(root,...parts),home=at('home'),repo=at('repo');
  fs.mkdirSync(home,{recursive:true});execFileSync('cp',['-R',TEMPLATE,repo]);
  const contract=save(path.join(run,'contract.json'),{goal:'export rows in a local sandbox',
    criteria:[{id:'a',requirement:'the export writes every row',verify:'count the exported rows',verificationPlan:{checkAt:'criterion'}}]});
  const binding={platform,workflowVersion:11,...(legacy?{}:{workflowRevision:4}),executorId:crypto.randomUUID(),supervisorId:crypto.randomUUID(),createdAt:time(),
    allowedRoots:[root],projectRoot:repo,executorLog:save(path.join(run,'executor.jsonl'),''),dispatchAudit:{enabled:true},contractSha256:sha(contract)};
  save(path.join(run,'binding.json'),binding);
  const env={...process.env,HOME:home,TMPDIR:root,CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude'),
    LONG_TASK_TELEMETRY_DIR:at('telemetry'),PYTHONDONTWRITEBYTECODE:'1'};
  for(const key of IDENTITY)delete env[key];
  const as=who=>codex?{CODEX_THREAD_ID:who,CODEX_SESSION_ID:who}:{CLAUDE_SESSION_ID:who};
  let seq=0;
  const input=data=>save(at('in',String(++seq).padStart(3,'0')+'.json'),data);
  const cli=(script,args,who=binding.executorId,cwd=root)=>{
    const r=spawnSync(process.execPath,[path.join(scripts,script+'.cjs'),...args],{env:{...env,...as(who)},cwd,encoding:'utf8',timeout:60000});
    let out=null;try{out=JSON.parse(r.stdout);}catch{}
    return {code:r.status,out,stdout:r.stdout,err:(r.stderr||'').trim()};
  };
  const ok=(r,label)=>{assert.equal(r.code,0,label+': '+r.err);return r.out;};
  if(!legacy)save(path.join(run,'segments.json'),{schemaVersion:1,updatedAt:time(),segments:require(path.join(scripts,'segments.cjs')).validate({segments:[{id:'S',criteria:['a'],
    actions:['A','B','F'].map(id=>({id:'check-'+id,kind:'develop',authorization:'isolated test',commit:C1,requires:[],criteria:['a'],
      scope:{inputs:[{path:contract,sha256:sha(contract)}],outputs:[at('report-'+id+'.json')],environment:'lab',workspace:repo,editable:[],exclusiveResources:[]}}))}]},['a'])});
  const spec={rules:'count the exported rows',inputFormat:'json',forbidden:'writes',exceptions:'none',stops:[],protectSensitive:true,dedicated:true};
  const wpFile=id=>path.join(state,'wp',id+'.md');
  // The mainline writes the package file by hand, with the commit and base as the person typed them.
  const writePackage=(id,status,base,extra=[],where=repo)=>save(wpFile(id),['[工作包] id='+id+'；依賴：無','[狀態] '+JSON.stringify(status),...extra,
    ...(legacy?[]:['[區段] S','[區段動作] check-'+id]),'[驗收條目] a',
    '[工作區]','path: '+where,'worktree: test-'+id,'base: '+base,'[可修改範圍] 無','[共用資源] 無','[驗證規格] '+JSON.stringify(spec)].join('\n')+'\n');
  const dispatch=(command,...args)=>cli('dispatch',[command,run,state,...args]);
  const fromWp=()=>dispatch('from-wp','--base',save(at('base.json'),{capacity:{verified:2,evidence:[contract]}}));
  const snapshot=()=>JSON.parse(fs.readFileSync(path.join(run,'dispatch.json'),'utf8')).packages;
  // Reserve, launch, a native subagent log whose first tool call runs the read-back command, then mark it in flight.
  function launch(id,status){
    const attemptId=ok(dispatch('reserve',id,JSON.stringify(status)),'reserve '+id).attemptId;
    const launched=ok(dispatch('launch',id,attemptId),'launch '+id);
    const agent=crypto.randomUUID(),turn=crypto.randomUUID(),call='c-'+turn,d=new Date();
    const folder=codex?path.join(home,'.codex','sessions',String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')):
      path.join(run,binding.executorId,'subagents');
    const log=path.join(folder,(codex?'rollout-':'agent-')+agent+'.jsonl');
    fs.mkdirSync(folder,{recursive:true});
    const ev=(type,data)=>fs.appendFileSync(log,JSON.stringify({timestamp:time(),type,...(codex?{payload:data}:{uuid:turn,message:data})})+'\n');
    if(codex){
      ev('session_meta',{thread_source:'subagent',session_id:binding.executorId,id:agent});ev('event_msg',{type:'task_started',turn_id:turn});
      ev('turn_context',{model:'isolated'});ev('event_msg',{type:'user_message',message:'工作包 '+id+' 第一步執行讀回指令'});
      ev('response_item',{type:'function_call',name:'exec_command',call_id:call,arguments:launched.proofCommand});
    }else{
      ev('user',{content:'工作包 '+id+' 第一步執行讀回指令'});
      ev('assistant',{model:'isolated',content:[{type:'tool_use',name:'Bash',id:call,input:{command:launched.proofCommand}}]});
    }
    const proof=cli('action-proof',[run,attemptId],binding.executorId,repo);
    assert.equal(proof.code,0,'action-proof '+id+': '+proof.err);
    if(codex)ev('response_item',{type:'function_call_output',call_id:call,output:proof.stdout});
    else ev('user',{content:[{type:'tool_result',tool_use_id:call,content:proof.stdout}]});
    const handle='agent:'+agent;
    ok(dispatch('mark',id,JSON.stringify({...status,list:'inFlight',handle,attemptId})),'mark '+id);
    return {handle,attemptId};
  }
  return {run,root,at,cli,ok,input,dispatch,fromWp,snapshot,launch,writePackage,wpFile,binding};
}
const cases=KINDS.map((kind,i)=>({id:kind,kind,input:i,target:'export',forbidden:'publish',acceptanceIds:['a'],dependsOn:[],
  steps:[{operation:'read the export status',expected:'ok',compare:'exact',next:'end'}]}));

for(const platform of ['codex','claude-code']){
  test(platform+' / a package registered in 12 characters stores the full commit, and a package registered in full resumes its sealed plan',t=>{
    const f=fixture(t,platform),short=C1.slice(0,12),status={purpose:'test',environment:'lab',commit:short};
    f.writePackage('A',{list:'ready',...status},short);
    f.ok(f.fromWp(),'from-wp A');
    const ready=f.snapshot().ready.find(p=>p.id==='A');
    assert.equal(ready.commit,C1,'the snapshot stores the full commit the abbreviation names');
    assert.equal(ready.workspace.base,C1,'the workspace base is stored in full, the version the read-back compares with HEAD');
    const md=fs.readFileSync(f.wpFile('A'),'utf8');
    assert.match(md,new RegExp('^\\[狀態\\] .*"commit":"'+C1+'"','m'),'the [狀態] line collect compares with the snapshot carries the full commit');
    assert.match(md,new RegExp('^base: '+short+'$','m'),'the [工作區] text stays as the person wrote it');
    // Reserve, launch and mark take the same 12 characters. Before, the read-back compared HEAD with the 12 characters
    // and refused the dispatch as another version.
    const A=f.launch('A',status);
    assert.equal(f.snapshot().inFlight.find(p=>p.id==='A').commit,C1);
    // The tester copies the commit the dispatch stored. The 12 characters are refused with the full commit to copy.
    const shortPlan=f.cli('verify-run',[f.run,'A',f.input({author:A.handle,blind:true,commit:short,cases})]);
    assert.equal(shortPlan.code,1);assert.match(shortPlan.err,new RegExp('派工的受驗版是 "'+C1+'"'));
    const planId=f.ok(f.cli('verify-run',[f.run,'A',f.input({author:A.handle,blind:true,commit:C1,cases})]),'seal A').id;
    const originals=batch=>cases.map(c=>({id:c.id,feature:'export',expected:'ok',criteria:['a'],dependsOn:[],evidence:f.at('originals',batch,c.id+'.json')}));
    f.ok(f.cli('test-batch',['freeze',f.run,f.input({batchId:'B1',segment:'S',target:'export',environment:'lab',commit:C1,cases:originals('B1')})],f.binding.supervisorId),'freeze B1');
    const results=cases.map(c=>{
      const v={id:c.id,inputSource:'real',target:'export',calls:1,effects:[],sources:[save(f.at('logs',c.id+'.log'),'status ok')],steps:[{operation:c.steps[0].operation,observed:'ok',next:'end'}]};
      const evidence=save(f.at('originals','B1',c.id+'.json'),{...v,planId,commit:C1});
      f.ok(f.cli('test-batch',['result',f.run,f.input({batchId:'B1',commit:C1,environment:'lab',id:c.id,evidence,outcome:'PASS'})]),'register '+c.id);
      return {...v,evidence};
    });
    const report=save(f.at('report-A.json'),{planId,before:C1,after:C1,startedAt:time(),ran:4,results});
    f.ok(f.dispatch('collect','A',f.input({attemptId:A.attemptId,status:{list:'returned',evidence:[report],resultEvidence:[report]},findings:[],acceptance:[],
      verdict:{kind:'adopt'},commit:C1,testRun:JSON.parse(fs.readFileSync(report,'utf8'))})),'collect A');
    // Package B is registered with the full commit and resumes A's plan after a review finding.
    f.writePackage('B',{list:'ready',purpose:'test',environment:'lab',commit:C1},C1);
    f.ok(f.fromWp(),'from-wp B');
    const B=f.launch('B',{purpose:'test',environment:'lab',commit:C1});
    const resumed=f.cli('verify-run',[f.run,'B',f.input({author:B.handle,blind:true,commit:C1,resumeOf:planId,impact:'retest after a review finding',cases})]);
    assert.equal(resumed.code,0,'one commit written two ways is one version: '+resumed.err);
  });

  test(platform+' / an abbreviation naming several commits or none is refused at registration with what to write',t=>{
    const f=fixture(t,platform);
    f.writePackage('A',{list:'ready',purpose:'test',environment:'lab',commit:C1},P1.slice(0,4));
    const several=f.fromWp();
    assert.equal(several.code,1);
    assert.match(several.err,new RegExp('A：\\[工作區\\] base 寫的 '+P1.slice(0,4)+' 在任務 repo .* 對到 2 個提交（.*'+P1.slice(0,12)+'.*）。請改寫成只對到要登記那個提交的較長縮寫，或照抄它的完整提交'));
    f.writePackage('A',{list:'ready',purpose:'test',environment:'lab',commit:'deadbeef'},C1);
    const none=f.fromWp();
    assert.equal(none.code,1);
    assert.match(none.err,/A：\[狀態\] commit 寫的 deadbeef 在任務 repo .* 找不到。請先確認這個提交已在任務 repo，再照抄它的完整提交重新登記/);
    assert.equal(fs.existsSync(path.join(f.run,'dispatch.json')),false,'nothing was registered');
    // A full commit and a version that is no Git commit are stored as written. The write entry resolves the same way.
    f.writePackage('A',{list:'ready',purpose:'test',environment:'lab',commit:C1},C1);
    f.ok(f.fromWp(),'from-wp in full');
    const snapshot=JSON.parse(fs.readFileSync(path.join(f.run,'dispatch.json'),'utf8'));
    const item=snapshot.packages.ready.find(p=>p.id==='A');item.commit=C1.slice(0,9);item.workspace.base=C1.slice(0,9);
    f.ok(f.cli('dispatch',['write',f.run,f.input(snapshot)]),'write');
    const written=f.snapshot().ready.find(p=>p.id==='A');
    assert.deepEqual([written.commit,written.workspace.base],[C1,C1],'the write entry stores the full commit too');
  });

  test(platform+' / a legacy task registers as v1.33.0 did, and the refusal names both values and the one to copy',t=>{
    const f=fixture(t,platform,true),short=C1.slice(0,7),status={list:'inFlight',model:'claude-sonnet',handle:'agent:R',deliveryRole:'test'};
    f.writePackage('R',{...status,commit:short},C1);
    const refused=f.fromWp();
    assert.equal(refused.code,1,'the judgment is unchanged');
    assert.match(refused.err,new RegExp('R：受驗 commit 必須等於工作區 base。\\[狀態\\] 的 commit 寫的是 "'+short+'"，\\[工作區\\] 的 base 寫的是 "'+C1+'"。受驗的就是工作區這個版本時，commit 照抄 '+C1));
    f.writePackage('R',{...status,commit:short},short);
    f.ok(f.fromWp(),'both written in 7 characters');
    const stored=f.snapshot().inFlight.find(p=>p.id==='R');
    assert.deepEqual([stored.commit,stored.workspace.base],[short,short],'a legacy task stores the commit as written');
  });

  // R7P-1. Registration takes a workspace base of 4 to 39 hex characters and resolves it in the task repo, while the
  // parallel-dispatch gate kept a rule of its own, 7 to 64. A package registered, reserved, launched and read back on a
  // 4-character base was then refused at the gate as no commit, though registration had just resolved that very spelling.
  // The gate now reads the rule acceptance-audit.cjs reads, 4 to 64 hex characters.
  test(platform+' / R7P-1 a new task\'s 4-character base passes registration, the read-back and the parallel-dispatch gate alike',t=>{
    const f=fixture(t,platform),status={purpose:'test',environment:'lab',commit:S4};
    assert.ok(S4.length>=4&&S4.length<=6,S4);
    f.writePackage('A',{list:'ready',...status},S4);
    f.writePackage('B',{list:'ready',purpose:'test',environment:'lab',commit:C1},C1);
    f.ok(f.fromWp(),'from-wp');
    assert.equal(f.snapshot().ready.find(p=>p.id==='A').workspace.base,C1,'registration resolves the abbreviation to the full commit');
    const passed=gate(platform,f.wpFile('A'),f.wpFile('B'));
    assert.equal(passed.code,0,'the gate takes the spelling registration took: '+passed.said);
    f.launch('A',status);
  });

  test(platform+' / R7P-1 a base under 4 characters or not hex is still refused at the gate, and what the refusal asks for passes',t=>{
    const f=fixture(t,platform);
    f.writePackage('B',{list:'ready',purpose:'test',environment:'lab',commit:C1},C1);
    for(const base of [C1.slice(0,3),'main']){
      f.writePackage('A',{list:'ready',purpose:'test',environment:'lab',commit:C1},base);
      const refused=gate(platform,f.wpFile('A'),f.wpFile('B'));
      assert.equal(refused.code,2,base+': '+refused.said);
      assert.match(refused.said,new RegExp('\\[工作區\\] base 要寫這個工作區的版本，Git 工作區寫提交（4～64 碼十六進位，完整提交或至少 4 碼的縮寫都可以），'+
        '非 Git 工作區寫 sha256: 加版本檔的 64 碼小寫十六進位雜湊，目前寫的是 '+base));
    }
    f.writePackage('A',{list:'ready',purpose:'test',environment:'lab',commit:C1},S4);
    assert.equal(gate(platform,f.wpFile('A'),f.wpFile('B')).code,0,'a commit of 4 characters or more, as the refusal asks, passes');
  });

  // A legacy task registers the base as written, as v1.33.0 did, and the gate now takes 4 to 6 characters there too. The
  // later checks that read it, collect's commit match and the test run's before and after, go through
  // acceptance-audit.cjs, which resolves every spelling of 4 to 64 hex characters in the task repo.
  test(platform+' / R7P-1 a legacy task\'s base of 4 to 6 characters passes the gate, and the commit checks read it as the same commit',t=>{
    const f=fixture(t,platform,true),bases=[short(4),short(5),short(6)];
    ['A','B','F'].forEach((id,i)=>f.writePackage(id,{list:'ready'},bases[i]));
    f.ok(f.fromWp(),'from-wp');
    assert.deepEqual(['A','B','F'].map(id=>f.snapshot().ready.find(p=>p.id===id).workspace.base),bases,'a legacy task stores the base as written');
    const passed=gate(platform,...['A','B','F'].map(f.wpFile));
    assert.equal(passed.code,0,'the gate takes the legacy spelling: '+passed.said);
    const audit=require(path.resolve(__dirname,'..',platform==='codex'?'codex/.agents':'claude-code/.claude','skills/long-task-supervisor/scripts/acceptance-audit.cjs'));
    for(const base of bases){
      assert.equal(audit.matchCommit(f.run,f.binding,{id:'A',registered:base,submitted:C1}),C1,base);
      assert.equal(audit.sameCommit(f.run,f.binding,base,C1),true,base);
    }
  });

  // R7P-1 follow-up (/root 2026-12-18 22:44). A workspace outside Git names its version as sha256: and the 64 lowercase
  // hex characters of its version file, the spelling action-proof.cjs reads back. The gate took only hex, so such a
  // package passed registration and the read-back but was refused at the parallel-dispatch gate as no commit. The
  // refusal now says what each kind of workspace writes, and a hash in capitals, too short or without its 64 characters
  // is still refused.
  test(platform+' / R7P-1 a workspace outside Git passes the gate with sha256: and its version file hash, and the refusal names both spellings',t=>{
    const f=fixture(t,platform),hash='sha256:'+sha(path.join(f.run,'contract.json'));
    f.writePackage('B',{list:'ready',purpose:'test',environment:'lab',commit:C1},C1);
    f.writePackage('A',{list:'ready',purpose:'test',environment:'lab',commit:C1},hash);
    const passed=gate(platform,f.wpFile('A'),f.wpFile('B'));
    assert.equal(passed.code,0,'the gate takes the version the read-back takes: '+passed.said);
    for(const base of ['sha256:'+hash.slice(7).toUpperCase(),hash.slice(0,-1),'sha256:'+C1]){
      f.writePackage('A',{list:'ready',purpose:'test',environment:'lab',commit:C1},base);
      const refused=gate(platform,f.wpFile('A'),f.wpFile('B'));
      assert.equal(refused.code,2,base+': '+refused.said);
      assert.match(refused.said,new RegExp('Git 工作區寫提交（4～64 碼十六進位，完整提交或至少 4 碼的縮寫都可以），非 Git 工作區寫 sha256: 加版本檔的 64 碼小寫十六進位雜湊，目前寫的是 '+base));
    }
  });

  // R7P-1 follow-up. candidate.cjs --source kept a rule of its own, 7 to 64 lowercase characters, ahead of the shared
  // resolver, so a submission written in 4 to 6 characters got the usage text though the resolver takes it. The resolver
  // now checks the spelling alone. 4 characters that name one commit reach the submission checks as the full commit, and
  // 4 characters that name two commits are refused with what to write instead.
  test(platform+' / R7P-1 a submission whose --source commit is written in 4 characters is resolved by the shared resolver',t=>{
    const f=fixture(t,platform,true),short=C1.slice(0,12),raw=save(f.at('evidence','result.json'),{ok:true});
    save(f.wpFile('I'),['[工作包] id=I；類型=B 實作','[驗收條目] a','[狀態] '+JSON.stringify({list:'returned',handle:'agent:I',integrated:true,resultEvidence:[raw]})].join('\n')+'\n');
    f.ok(f.dispatch('from-wp','--base',save(f.at('acc.json'),{capacity:{verified:2,evidence:[raw]},acceptance:{revision:short,items:[{id:'a',status:'PASS',evidence:[raw]}]}})),'from-wp');
    save(path.join(f.run,'daemon-state.json'),{phase:'watching',seen:[],messages:[],pending:null});
    save(path.join(f.run,'deploy.json'),{deploy:null});
    const review=save(f.at('review.json'),{packageCriteria:{I:['a']},intent:{a:'pass'},evidence:{a:[raw]},evidenceOnly:true});
    const submit=(commit,n)=>f.cli('candidate',[f.run,path.join(f.run,'state'),'I',f.at('manifest'+n+'.json'),'--source',f.at('repo'),commit,'--review',review,raw]);
    const resolved=submit(S4,1);
    assert.equal(resolved.code,1,resolved.stdout);
    assert.match(resolved.err,new RegExp('候選清單的版本是 '+C1+'，acceptance.revision 寫的是 "'+short+'"'),'the 4 characters reach the submission check as the full commit');
    const several=submit(P1.slice(0,4),2);
    assert.equal(several.code,1,several.stdout);
    assert.match(several.err,new RegExp('候選提交 '+P1.slice(0,4)+' 無法由指定 repo 核對，這個縮寫在 .* 對到 \\d+ 個提交（.*），請改寫較長的縮寫或完整提交'));
  });

  // R7P-1 follow-up. Adopting an older original for a newer version diffs the two versions and refuses when a file the
  // criterion depends on changed. The diff ran only for a newer version of 7 to 64 lowercase characters, so the same
  // version written in 4 to 6 characters skipped it and was adopted on the old evidence alone. Every spelling the shared
  // rule takes is now resolved and diffed, which makes this safety check stricter. The 12-character spelling shows the
  // check as it was.
  test(platform+' / R7P-1 an older original adopted for a newer version written in 4 characters still meets the check for related code changes',t=>{
    const f=fixture(t,platform),repo=f.at('repo'),contract=path.join(f.run,'contract.json');
    fs.writeFileSync(path.join(repo,'export.js'),'module.exports=rows=>rows.length+1;\n');git(repo,'commit','-qam','v2');
    const X=git(repo,'rev-parse','HEAD'),x4=git(repo,'rev-parse','--short=4',X);
    assert.ok(x4.length>=4&&x4.length<=6,x4);
    const audit=require(path.resolve(__dirname,'..',platform==='codex'?'codex/.agents':'claude-code/.claude','skills/long-task-supervisor/scripts/acceptance-audit.cjs'));
    const decide=current=>()=>audit.checkDecisionVersion(f.run,f.binding,
      {acceptance:{revision:current,change:{toRevision:current,affectedCriterionIds:[],affectedCaseIds:[],requiredRegressionCaseIds:[]}},
        packages:{completed:[{id:'A',acceptanceIds:['a'],editable:['export.js']}]}},
      {source:{repo,commit:C1}},['a'],
      {evidenceReuse:{a:{from:C1,to:current,reason:'the export is untouched',evidence:[{path:contract,sha256:sha(contract)}]}}},
      {revision:'sha256:'+'0'.repeat(64)});
    for(const current of [x4,X.slice(0,12)])assert.throws(decide(current),/a：兩個版本間有已知相關程式差異，補新版證據/,current);
  });

  // R7P-1 follow-up. segment-tests.cjs called a smoke run and a deploy check one commit by a text prefix of at least 7
  // characters, so a smoke run written in 4 to 6 characters was raised as a run on a version that never passed the
  // deploy check. With the task repo both spellings are now resolved there by the comparison the other commit checks
  // share. 4 characters naming two commits are still another version, and a task whose repo is no Git checkout keeps the
  // 7-character text rule, so no unresolved short prefix is ever taken.
  test(platform+' / R7P-1 a smoke run written in 4 characters matches its deploy check through the task repo, and without one the 7-character rule stays',t=>{
    const f=fixture(t,platform),tests=require(path.resolve(__dirname,'..',platform==='codex'?'codex/.agents':'claude-code/.claude','skills/long-task-supervisor/scripts/segment-tests.cjs'));
    const lines=(name,rows)=>save(path.join(f.run,name),rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
    const ungated=(repo,check,smoke)=>{
      save(path.join(f.run,'deploy.json'),{deploy:{repo,deferred:[]}});
      lines('deploy-checks.jsonl',[{at:time(),segment:'S',lane:'main',commit:check,ok:true}]);
      lines('smoke-runs.jsonl',[{id:'r1',segment:'S',lane:'main',commit:smoke,blocking:[]}]);
      return tests.auditIssues(f.run,f.binding,{}).some(issue=>issue.kind==='smoke_ungated');
    };
    const repo=f.at('repo'),plain=f.at('plain');fs.mkdirSync(plain);
    assert.equal(ungated(repo,C1,S4),false,'4 characters naming the checked commit are that commit');
    assert.equal(ungated(repo,P1,P1.slice(0,4)),true,'4 characters naming two commits are not the checked one');
    assert.equal(ungated(plain,C1,C1.slice(0,7)),false,'without a Git repo a 7-character prefix still counts');
    assert.equal(ungated(plain,C1,S4),true,'without a Git repo 4 characters are not resolved, so they do not count');
  });

  // R7P-1 follow-up (/root 2026-12-18, new and legacy tasks alike, as commit comparison is). lane-delivery.cjs resolved a
  // candidate's commit in the repo only for 7 to 64 characters and kept a shorter one as text, so a legacy lane delivery
  // opened on 4 characters stored them, and a later step copying the full commit was refused as another version. Every
  // spelling the shared rule takes is now resolved, and 4 characters naming two commits are refused with what to write.
  test(platform+' / R7P-1 a legacy lane delivery opened on 4 characters stores the full commit, and 4 characters naming two commits are refused',t=>{
    const f=fixture(t,platform,true);
    const open=(commit,branch)=>f.cli('lane-delivery',['open',f.run,f.input({segment:'main',criteria:['a'],branch,commit})]);
    assert.equal(f.ok(open(S4,'b4'),'open').commit,C1,'4 characters naming one commit are stored as that commit');
    const several=open(P1.slice(0,4),'bp');
    assert.equal(several.code,1,several.stdout);
    assert.match(several.err,/對到 \d+ 個提交.*請改寫較長的縮寫或完整提交/);
  });

  // A fix package's delivered commit is what test-batch.cjs candidate() looks for in the candidate when no deployment is
  // registered, as written. Collect stored the result file's spelling, so a fix delivered as 12 characters read as a fix
  // missing from a candidate that holds it. Only a ruling stored the full commit before.
  test(platform+' / a fix package collected with an abbreviated commit stores the full commit and leaves the result file as written',t=>{
    const f=fixture(t,platform),status={purpose:'fix',environment:'lab'};
    // A fix package is dispatched for a defect the frozen batch verified, once its runnable questions are in.
    f.ok(f.cli('test-batch',['freeze',f.run,f.input({batchId:'B1',segment:'S',target:'export',environment:'lab',commit:C1,
      cases:cases.map(c=>({id:c.id,feature:'export',expected:'ok',criteria:['a'],dependsOn:[],evidence:f.at('originals','B1',c.id+'.json')}))})],f.binding.supervisorId),'freeze B1');
    for(const c of cases){
      const fail=c.id==='normal',evidence=save(f.at('originals','B1',c.id+'.json'),{id:c.id,observed:fail?'missing':'ok',commit:C1,environment:'lab',
        outcome:fail?'FAIL':'PASS',...(fail?{defect:'D1'}:{})});
      f.ok(f.cli('test-batch',['result',f.run,f.input({batchId:'B1',commit:C1,environment:'lab',id:c.id,evidence,outcome:fail?'FAIL':'PASS',
        ...(fail?{defect:'D1',failureReview:{checkedBy:'reviewer',cause:'the export skips a row',reproduce:'run the export again',impact:[c.id]}}:{})})]),'register '+c.id);
    }
    f.writePackage('F',{list:'ready',...status},C1,['[缺陷] D1']);
    f.ok(f.fromWp(),'from-wp F');
    const F=f.launch('F',status);
    const report=save(f.at('report-F.json'),{fixed:'export writes every row'});
    const result=commit=>f.input({attemptId:F.attemptId,status:{list:'returned',evidence:[report],resultEvidence:[report]},findings:[],acceptance:[],verdict:{kind:'adopt'},commit});
    const several=f.dispatch('collect','F',result(P1.slice(0,4)));
    assert.equal(several.code,1,'an abbreviation naming two commits is refused at collect');
    // R6I-17. The agent fixes the result file and collects again, so the refusal ends with that step. A registration's
    // closing words would send it to register a package it never registers.
    assert.match(several.err,new RegExp('收件 F：結果檔的 commit 寫的 '+P1.slice(0,4)+' 在任務 repo .* 對到 2 個提交（.*）。請改寫成只對到要登記那個提交的較長縮寫，或照抄它的完整提交，改結果檔的 commit 後重新 collect'));
    assert.doesNotMatch(several.err,/重新登記/);
    // A7-T2. A commit the task repo does not hold keeps the closing step, then says what to write for another repository.
    const absent=f.dispatch('collect','F',result('deadbeef'));
    assert.equal(absent.code,1);
    // The first stderr line is the refusal. A runtime warning may follow it on later lines.
    assert.match(absent.err.split('\n')[0],/收件 F：結果檔的 commit 寫的 deadbeef 在任務 repo .* 找不到。請先確認這個提交已在任務 repo，再照抄它的完整提交，改結果檔的 commit 後重新 collect。工作區在別的 repo 時，結果檔的 commit 改寫那個 repo 的 40 碼完整提交，這個值會照原樣存下，不拿到任務 repo 核對$/);
    const file=result(C1.slice(0,12)),written=fs.readFileSync(file,'utf8');
    f.ok(f.dispatch('collect','F',file),'collect F');
    assert.equal(f.snapshot().returned.find(p=>p.id==='F').commit,C1,'the package stores the full commit the fix delivered');
    assert.match(fs.readFileSync(f.wpFile('F'),'utf8'),new RegExp('^\\[狀態\\] .*"commit":"'+C1+'"','m'));
    assert.equal(fs.readFileSync(file,'utf8'),written,'the result file stays as the agent wrote it');
  });

  // A7-T2. A package whose workspace is another Git repository writes that repository's commit, which the task repo
  // cannot resolve. Why it matters: the refusal sent the agent to look in the task repo for a commit that was never there.
  // It now also says to write the other repository's 40-character commit, which is stored as written without a lookup.
  test(platform+' / a workspace in another repository is told to write that repository\'s full commit, which is stored as written',t=>{
    const f=fixture(t,platform),other=f.at('other');
    fs.mkdirSync(other);git(other,'init','-q');fs.writeFileSync(path.join(other,'notes.txt'),'another repository\n');
    git(other,'add','-A');git(other,'commit','-qm','other');
    const O=git(other,'rev-parse','HEAD');
    // The supervisor's segment table names the other repository's commit for the action this package carries out.
    const tableFile=path.join(f.run,'segments.json'),table=JSON.parse(fs.readFileSync(tableFile,'utf8'));
    const check=table.segments[0].actions.find(a=>a.id==='check-A');
    table.segments[0].actions.push({...check,id:'check-O',commit:O,scope:{...check.scope,workspace:other,outputs:[f.at('report-O.json')]}});
    save(tableFile,table);
    const status={list:'ready',purpose:'test',environment:'lab',commit:O};
    f.writePackage('O',status,O.slice(0,12),[],other);
    const refused=f.fromWp();
    assert.equal(refused.code,1,'the judgment is unchanged');
    assert.match(refused.err.split('\n')[0],new RegExp('O：\\[工作區\\] base 寫的 '+O.slice(0,12)+' 在任務 repo .* 找不到。請先確認這個提交已在任務 repo，再照抄它的完整提交重新登記。'+
      '工作區在別的 repo 時，\\[工作區\\] base 改寫那個 repo 的 40 碼完整提交，這個值會照原樣存下，不拿到任務 repo 核對$'));
    f.writePackage('O',status,O,[],other);
    f.ok(f.fromWp(),'from-wp with the full commit');
    const stored=f.snapshot().ready.find(p=>p.id==='O');
    assert.deepEqual([stored.workspace.base,stored.commit],[O,O],'the full commit of the other repository is stored as written');
  });

  // R6I-17. The submission refusal tells the executor to copy the full commit into acceptance.revision. A progress file
  // saved first in 12 characters and then in full names one version, so a new task asks for no change record, impact
  // mapping or retest. Before, the rewrite read as a new candidate and the save was refused as a change, a false change
  // the refusal itself led to. A legacy task compares the text and still asks for the change record, as v1.33.0 did.
  for(const legacy of [false,true])test(platform+' / '+(legacy?'a legacy task still reads acceptance.revision rewritten in full as a change, as v1.33.0 did':
    'a new task reads acceptance.revision rewritten from 12 characters to the full commit as the same version'),t=>{
    const f=fixture(t,platform,legacy),short=C1.slice(0,12),contract=path.join(f.run,'contract.json'),now=time();
    f.writePackage('A',{list:'ready',purpose:'test',environment:'lab',commit:C1},C1);
    const progress=revision=>({revision,items:[{id:'a',status:'PASS',evidence:[contract],lastAttempt:{id:'t1',caseId:'normal',revision:short,
      reason:'count the exported rows',outcome:'PASS',evidence:[contract],startedAt:now,finishedAt:now}}]});
    const saveAs=(revision,n)=>f.dispatch('from-wp','--base',save(f.at('acc'+n+'.json'),{capacity:{verified:2,evidence:[contract]},acceptance:progress(revision)}));
    f.ok(saveAs(short,1),'first save in 12 characters');
    const rewritten=saveAs(C1,2);
    if(legacy){
      assert.equal(rewritten.code,1,'v1.33.0 compares the text');
      assert.match(rewritten.err,/Candidate changed: provide the actual impact and required regression mapping/);
      return;
    }
    assert.equal(rewritten.code,0,'one commit written two ways is one version: '+rewritten.err);
    const rows=fs.readFileSync(path.join(f.run,'acceptance-history.jsonl'),'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
    assert.equal(rows.some(row=>row.kind==='change'),false,'no change record is asked for');
    assert.deepEqual(rows.filter(row=>row.kind==='attempt').map(row=>row.revision),[short],'the attempt row keeps the 12 characters it was written with');
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.run,'dispatch.json'),'utf8')).acceptance.revision,C1,'the progress keeps the full commit as written');
    f.ok(f.dispatch('summary'),'the summary reads rows in both spellings as one version');
  });

  // R6I-17. A change record may name the version it leaves in full while the earlier save and test wrote 12 characters.
  // The chain of versions is read with the same comparison, so a PASS the change does not touch stays current. Before,
  // the chain compared the text and called that PASS invalidated for its spelling alone.
  test(platform+' / a change whose fromRevision is written in full keeps a PASS tested under the 12-character spelling',t=>{
    const f=fixture(t,platform),short=C1.slice(0,12),contract=path.join(f.run,'contract.json'),now=time();
    f.writePackage('A',{list:'ready',purpose:'test',environment:'lab',commit:C1},C1);
    const item={id:'a',status:'PASS',evidence:[contract],lastAttempt:{id:'t1',caseId:'normal',revision:short,reason:'count the exported rows',
      outcome:'PASS',evidence:[contract],startedAt:now,finishedAt:now}};
    const saveAs=(acceptance,n)=>f.dispatch('from-wp','--base',save(f.at('acc'+n+'.json'),{capacity:{verified:2,evidence:[contract]},acceptance}));
    f.ok(saveAs({revision:short,items:[item]},1),'first save in 12 characters');
    const change={id:'ch1',fromRevision:C1,toRevision:P1,repo:f.at('repo'),fromCommit:C1,toCommit:P1,affectedCaseIds:[],requiredRegressionCaseIds:[],
      impactEvidence:[contract],policyEvidence:[contract]};
    const moved=saveAs({revision:P1,change,items:[item]},2);
    assert.equal(moved.code,0,'the change leaves the version the 12 characters name: '+moved.err);
    f.ok(f.dispatch('summary'),'the summary reads the chain the same way');
  });

  // R6I-13 rule 2. Submission still compares the candidate's commit with acceptance.revision as text. The refusal names
  // both values and the one to copy, so an executor who wrote 12 characters copies the full commit. Before, it said only
  // that the two must agree, with no value to copy.
  test(platform+' / a submission whose acceptance.revision is written in 12 characters is refused with the full commit to copy',t=>{
    const f=fixture(t,platform,true),short=C1.slice(0,12),raw=save(f.at('evidence','result.json'),{ok:true});
    save(f.wpFile('I'),['[工作包] id=I；類型=B 實作','[驗收條目] a','[狀態] '+JSON.stringify({list:'returned',handle:'agent:I',integrated:true,resultEvidence:[raw]})].join('\n')+'\n');
    f.ok(f.dispatch('from-wp','--base',save(f.at('acc.json'),{capacity:{verified:2,evidence:[raw]},acceptance:{revision:short,items:[{id:'a',status:'PASS',evidence:[raw]}]}})),'from-wp');
    save(path.join(f.run,'daemon-state.json'),{phase:'watching',seen:[],messages:[],pending:null});
    save(path.join(f.run,'deploy.json'),{deploy:null});
    const review=save(f.at('review.json'),{packageCriteria:{I:['a']},intent:{a:'pass'},evidence:{a:[raw]},evidenceOnly:true});
    const refused=f.cli('candidate',[f.run,path.join(f.run,'state'),'I',f.at('manifest.json'),'--source',f.at('repo'),C1,'--review',review,raw]);
    assert.equal(refused.code,1,'the check is unchanged');
    assert.match(refused.err,new RegExp('送審：候選清單的版本要和 acceptance.revision 一致。候選清單的版本是 '+C1+'，acceptance.revision 寫的是 "'+short+
      '"。送審的就是這個候選時，acceptance.revision 照抄 '+C1+'。acceptance.revision 記的是另一個版本時'));
  });
}

