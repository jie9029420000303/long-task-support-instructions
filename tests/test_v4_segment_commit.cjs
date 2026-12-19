'use strict';
// R6I-13 (A6 ruling, 2026-12-18). A version a person writes into a record the system keeps for them was stored as
// written, and later checks compared it letter by letter. A 12-character abbreviation and the full commit then read as
// two versions, so the package that did the approved work was refused as another version. In a new task the action
// version of a segment plan is now resolved to its full commit where the plan is registered, at init and by the
// segments command alike, through the one shared resolver (acceptance-audit entryCommit). A version the executor reports
// is evidence and is still compared exactly, and its refusal shows both values and the version to copy. An older task
// keeps v1.33.0, so its plan stores the version exactly as written.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const crypto=require('node:crypto'),{spawnSync,execFileSync}=require('node:child_process');
const ROOT=path.resolve(__dirname,'..');
const PLATFORMS=[['codex','codex/.agents'],['claude-code','claude-code/.claude']];
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const save=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value,null,2)+'\n');return file;};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const clean={...process.env};
// NODE_TEST_CONTEXT stays: init then treats a run under the temporary folder as a test and lets the opening research go.
for(const key of ['CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID','LONG_TASK_HOME'])delete clean[key];
const git=(cwd,...args)=>execFileSync('git',['-c','commit.gpgsign=false','-c','init.defaultBranch=main',...args],{cwd,encoding:'utf8',
  env:{...clean,GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@t',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@t'}}).trim();
// The task repository with two commits, the version the plan approves and another one.
function repo(dir){
  fs.mkdirSync(dir,{recursive:true});git(dir,'init','-q');
  return [1,2].map(n=>{fs.writeFileSync(path.join(dir,'a.txt'),'version '+n+'\n');git(dir,'add','.');git(dir,'commit','-qm','v'+n);return git(dir,'rev-parse','HEAD');});
}
// One task opened through supervise.cjs init. v4 opens a new task (a criterion with mainPath), otherwise an older one.
function task(t,platform,prefix,v4){
  const top=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'segment-commit-')));
  t.after(()=>fs.rmSync(top,{recursive:true,force:true}));
  const scripts=path.join(ROOT,prefix,'skills/long-task-supervisor/scripts'),R=path.join(top,'repo'),[A,B]=repo(R);
  const run=path.join(top,'run'),source=save(path.join(top,'source.md'),'Criterion\n');
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID();
  const contract={goal:'Keep the approved version',authorization:'Isolated QA',sources:[{path:source,sha256:sha(source)}],
    criteria:[{id:'A1',requirement:'Do the approved work',source:'source.md:1',verify:'Read the plan',...(v4?{mainPath:true}:{})}]};
  const env={...clean,HOME:top,CODEX_HOME:path.join(top,'codex-home'),CLAUDE_CONFIG_DIR:path.join(top,'claude-config'),LONG_TASK_HOME:path.join(top,'lt-home')};
  const input={loginSites:[],deploy:null,production:[],projectRoot:R,allowedRoots:[R,top],supervisorId,executorId,contract};
  if(platform==='codex')Object.assign(env,{CODEX_THREAD_ID:supervisorId,CODEX_TURN_ID:'turn-1'});
  else{
    const project=path.join(env.CLAUDE_CONFIG_DIR,'projects','qa'),marker='LONG_TASK_BIND:'+crypto.randomUUID();
    save(path.join(project,supervisorId+'.jsonl'),JSON.stringify({type:'user',sessionId:supervisorId,cwd:top,entrypoint:'claude-desktop'})+'\n');
    save(path.join(project,executorId+'.jsonl'),JSON.stringify({type:'user',sessionId:executorId,cwd:top,entrypoint:'claude-desktop',message:{content:[{type:'text',text:marker}]}})+'\n');
    env.CLAUDE_SESSION_ID=supervisorId;
    Object.assign(input,{dispatchAudit:false,supervisorDesktopId:'local_'+crypto.randomUUID(),executorDesktopId:'local_'+crypto.randomUUID(),executorMarker:marker,executorPrompt:marker+' test'});
  }
  const cli=(command,value)=>spawnSync(process.execPath,[path.join(scripts,'supervise.cjs'),command,run,save(path.join(top,command+'-'+crypto.randomUUID()+'.json'),value)],{env,encoding:'utf8',timeout:30000});
  const init=segments=>spawnSync(process.execPath,[path.join(scripts,'supervise.cjs'),'init',run,save(path.join(top,'init.json'),{...input,segments})],{env,encoding:'utf8',timeout:30000});
  const stored=()=>read(path.join(run,'segments.json')).segments;
  // What the plan stored before R6I-13: the table as segments.cjs validates it, with each version as written.
  const asWritten=segments=>require(path.join(scripts,'segments.cjs')).validate(segments,['A1']);
  return {top,run,R,A,B,init,cli,stored,asWritten,scripts};
}
const plan=commit=>[{id:'S1',criteria:['A1'],actions:[{id:'dev',kind:'develop',criteria:['A1'],requires:[],authorization:'isolated QA',commit}]}];
const ok=r=>assert.equal(r.status,0,r.stderr);

for(const [platform,prefix] of PLATFORMS){
  test(platform+' new task: a short action version is stored as its full commit, at init and by the segments command',t=>{
    // Later checks compare the plan with package commits that are registered as full commits, so the plan has to hold
    // the full commit too, or the package doing the approved work reads as another version.
    const f=task(t,platform,prefix,true);
    ok(f.init(plan(f.A.slice(0,12))));
    assert.equal(read(path.join(f.run,'binding.json')).workflowRevision,4);
    assert.equal(f.stored()[0].actions[0].commit,f.A,'init stores the full commit');
    ok(f.cli('segments',{segments:plan(f.B.slice(0,7))}));
    assert.equal(f.stored()[0].actions[0].commit,f.B,'the segments command stores the full commit');
    // A version file's sha256 names no Git commit and stays as written.
    const version='sha256:'+'a'.repeat(64);
    ok(f.cli('segments',{segments:plan(version)}));
    assert.equal(f.stored()[0].actions[0].commit,version);
  });
  test(platform+' new task: a version the task repository does not have is refused where it is registered',t=>{
    // Stored as written, it would block every package of the action later with no hint that the version itself is wrong.
    const f=task(t,platform,prefix,true);
    ok(f.init(plan(f.A)));
    const before=fs.readFileSync(path.join(f.run,'segments.json'),'utf8');
    const r=f.cli('segments',{segments:plan('deadbeefdead')});
    assert.notEqual(r.status,0);
    assert.match(r.stderr,/deadbeefdead/);
    assert.match(r.stderr,/找不到|沒有這個提交/);
    assert.equal(fs.readFileSync(path.join(f.run,'segments.json'),'utf8'),before,'the refused plan is not written');
  });
  test(platform+' older task: the plan stores each version exactly as written, at init and by the segments command (v1.33.0)',t=>{
    const f=task(t,platform,prefix,false);
    const first=plan(f.A.slice(0,12)),second=plan(f.B.slice(0,7)),unknown=plan('deadbeefdead');
    ok(f.init(first));
    assert.equal(read(path.join(f.run,'binding.json')).workflowRevision,undefined);
    assert.deepEqual(f.stored(),f.asWritten(first));
    ok(f.cli('segments',{segments:second}));
    assert.deepEqual(f.stored(),f.asWritten(second));
    ok(f.cli('segments',{segments:unknown}));
    assert.deepEqual(f.stored(),f.asWritten(unknown));
  });
  test(platform+' new task: a deploy candidate on the approved commit is not held by a shorter spelling of it, another candidate is held with both values',t=>{
    // A deploy passes its candidate as a full commit. A plan that kept the abbreviation held that same commit as
    // "not approved", so a shared test could not run on the version the supervisor approved.
    const f=task(t,platform,prefix,true);
    ok(f.init([{id:'S1',criteria:['A1'],actions:[{id:'device',kind:'sharedTest',criteria:['A1'],requires:[],authorization:'isolated QA',commit:f.A.slice(0,12)}]}]));
    const seg=require(path.join(f.scripts,'segments.cjs'));
    assert.deepEqual(seg.actionBlockers(f.run,'S1','sharedTest',['A1'],f.A),[],'the approved commit is not held');
    const held=seg.actionBlockers(f.run,'S1','sharedTest',['A1'],f.B).flatMap(row=>row.reason).join('\n');
    for(const part of ['未核定候選 '+f.B,'核定的版本是 '+f.A,'commit 照抄 '+f.A])assert.ok(held.includes(part),'the hold names '+part+': '+held);
  });
  for(const v4 of [true,false])test(platform+(v4?' new':' older')+' task: a reported version that differs from the action version is refused with both values and the one to copy',t=>{
    // The executor's reported version is evidence, compared exactly as before. The refusal used to say only that the
    // versions differ, so the executor could not tell what to write.
    const f=task(t,platform,prefix,v4);
    ok(f.init(plan(f.A.slice(0,12))));
    const approved=f.stored()[0].actions[0].commit,reported=v4?f.A.slice(0,12):f.A;
    const output=save(path.join(f.top,'out.txt'),'fake output\n');
    const r=f.cli('segment-action',{action:'S1/dev',commit:reported,evidence:[output]});
    assert.notEqual(r.status,0);
    assert.match(r.stderr,/實際版本不符動作指定版本/);
    assert.ok(r.stderr.includes('核定的版本是 '+approved),'names the approved version');
    assert.ok(r.stderr.includes('這次登記的 commit 是 '+reported),'names the reported version');
    assert.ok(r.stderr.includes('commit 照抄 '+approved),'names the version to copy');
    assert.equal(fs.existsSync(path.join(f.run,'segment-action-receipts.json')),false,'nothing is recorded');
  });
  test(platform+' new task: a package registered with another spelling of the approved version passes the action check, another version is refused with both values',t=>{
    // The plan (segments.cjs) and the package (dispatch.cjs from-wp) are registered through their own entries, and both
    // store the full commit, so the exact comparison in checkItem meets one spelling on both sides. Before, a package
    // based on the approved commit but written with another abbreviation was blocked as another version.
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'segment-wp-'))),tele=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'segment-wp-tele-')));
    t.after(()=>{fs.rmSync(root,{recursive:true,force:true});fs.rmSync(tele,{recursive:true,force:true});});
    const scripts=path.join(ROOT,prefix,'skills/long-task-supervisor/scripts'),f=name=>path.join(root,name);
    const R=f('repo'),[A,B]=repo(R);fs.mkdirSync(f('wp'));fs.mkdirSync(f('work'));
    const versionFile=save(f('work/input'),'fake input\n'),executorId=crypto.randomUUID();
    const binding={executorId,platform,workflowVersion:11,workflowRevision:4,createdAt:new Date().toISOString(),projectRoot:R,allowedRoots:[root,R],dispatchAudit:{enabled:true},executorLog:f('main.jsonl')};
    save(f('contract.json'),{criteria:[{id:'A1'}]});binding.contractSha256=sha(f('contract.json'));save(f('binding.json'),binding);
    save(f('deploy.json'),{deploy:null,at:new Date().toISOString(),inProgress:[]});
    save(f('base.json'),{capacity:{verified:2,evidence:[versionFile]}});
    const env={...clean,CODEX_HOME:root,CLAUDE_CONFIG_DIR:root,HOME:root,LONG_TASK_HOME:root,LONG_TASK_TELEMETRY_DIR:tele,
      ...(platform==='codex'?{CODEX_THREAD_ID:executorId,CODEX_SESSION_ID:executorId}:{CLAUDE_SESSION_ID:executorId})};
    const action={id:'dev',kind:'develop',criteria:['A1'],requires:[],authorization:'isolated QA',commit:A.slice(0,12),
      scope:{inputs:[{path:versionFile,sha256:sha(versionFile)}],outputs:[f('out.txt')],environment:'local',workspace:f('work'),editable:[],exclusiveResources:[]}};
    require(path.join(scripts,'segments.cjs')).write(root,{segments:[{id:'S1',criteria:['A1'],actions:[action]}]},['A1']);
    assert.equal(read(f('segments.json')).segments[0].actions[0].commit,A,'the plan holds the full commit');
    const spec={rules:'fixture',inputFormat:'text',forbidden:'writes',exceptions:'report',stops:[],protectSensitive:true};
    const wp=(id,base)=>save(f('wp/'+id+'.md'),['[工作包] id='+id+'；依賴：無','[狀態] '+JSON.stringify({list:'ready',purpose:'work',environment:'local',versionFile}),
      '[區段] S1','[區段動作] dev','[驗收條目] A1','[工作區]','path: '+f('work'),'worktree: temp','base: '+base,'[可修改範圍] 無','[共用資源] 無','[驗證規格] '+JSON.stringify(spec),''].join('\n'));
    wp('WP-SAME',A.slice(0,7));wp('WP-OTHER',B.slice(0,9));
    const r=spawnSync(process.execPath,[path.join(scripts,'dispatch.cjs'),'from-wp',root,root,'--base',f('base.json')],{env,encoding:'utf8',timeout:30000});
    ok(r);
    const {reconciliation}=JSON.parse(r.stdout);
    assert.deepEqual(reconciliation.eligible,['WP-SAME'],'the package on the approved commit is not blocked as another version');
    const other=reconciliation.blocked.find(row=>row.id==='WP-OTHER')?.reason||'';
    for(const part of ['核定的版本是 '+A,'工作包的 workspace.base 是 '+B,'workspace.base 照抄 '+A])assert.ok(other.includes(part),'the refusal names '+part+': '+other);
  });
}
