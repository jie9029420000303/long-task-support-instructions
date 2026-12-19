// What the monitoring center says about a task must match the task files and the
// measurement report, and tell the reader what to do next.
// - A registered task folder that is gone reads as gone, with the command that clears
//   the registration. Nothing is removed on its own: the folder may be on a drive that
//   is not mounted right now.
// - A usage receipt without usable numbers counts as missing, never as zero, and its
//   package is not shown as fully measured.
// - A task whose criteria all passed formally, with nothing in flight or blocked, reads
//   as complete instead of "to be verified". A package delivered back but never merged
//   does not hold it open: the integration rehearsal ends with five such packages.
// - Repeated returns are the measurement report's own reading, so both show one number.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const at=n=>new Date(Date.now()-3600000+n*1000).toISOString();
const KEYS=['LONG_TASK_TELEMETRY_DIR','LONG_TASK_HOME','LONG_TASK_TEMP_ROOT','NODE_TEST_CONTEXT','HOME'];
function withEnv(values,body){
  const saved=Object.fromEntries(KEYS.map(k=>[k,process.env[k]]));
  try{
    for(const k of KEYS){if(values[k]==null)delete process.env[k];else process.env[k]=values[k];}
    return body();
  }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
}
for(const [platform,folder] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',folder,'skills/long-task-supervisor/scripts');
  const dashboard=require(path.join(scripts,'dashboard-center.cjs')),telemetry=require(path.join(scripts,'telemetry.cjs'));
  const {criterionFingerprint}=require(path.join(scripts,'submission-review.cjs'));
  function sandbox(t){
    // raw keeps the spelling mkdtemp returned (/tmp/… or /var/folders/… on a Mac); registrations store the real path.
    const raw=fs.mkdtempSync(path.join(os.tmpdir(),'dashboard-states-')),base=fs.realpathSync(raw);
    t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
    const named=path.join(base,'named'),home=path.join(base,'home'),user=path.join(base,'user');
    for(const d of [home,user])fs.mkdirSync(d);
    const env={LONG_TASK_TELEMETRY_DIR:named,LONG_TASK_HOME:home,HOME:user};
    function run(name,packages={inFlight:[{id:'P1',acceptanceIds:['A'],startedAt:at(0)}]}){
      const root=path.join(base,name);fs.mkdirSync(root);
      const contract={criteria:[{id:'A',requirement:'A',verify:'A'}]};
      fs.writeFileSync(path.join(root,'contract.json'),JSON.stringify(contract));
      fs.writeFileSync(path.join(root,'binding.json'),JSON.stringify({workflowVersion:11,workflowRevision:4,platform,createdAt:at(0),projectRoot:'/'+name,
        allowedRoots:[base],executorId:'exec',supervisorId:'sup',contractSha256:sha(fs.readFileSync(path.join(root,'contract.json')))}));
      fs.writeFileSync(path.join(root,'dispatch.json'),JSON.stringify({updatedAt:at(0),packages}));
      return {root,contract,file:n=>path.join(root,n)};
    }
    const registration=root=>path.join(named,'dashboard-runs',sha(root)+'.json');
    return {raw,base,named,home,user,env,run,registration};
  }

  test(platform+': a registered folder that is gone reads as gone and stays registered until unregister is run',t=>{
    const s=sandbox(t);
    withEnv(s.env,()=>{
      const gone=s.run('gone-task').root,kept=s.run('kept-task').root;
      dashboard.register(gone);dashboard.register(kept);
      fs.rmSync(gone,{recursive:true,force:true});
      const code=sha(gone).slice(0,6),view=dashboard.center().snapshot();
      assert.deepEqual(Object.values(view.updated).map(p=>p.title),['kept-task']);
      assert.equal(view.warnings.length,1);
      assert.match(view.warnings[0],new RegExp('任務 '+code+' 的任務目錄已不存在.*不會再有新進度。確認不再需要後，執行 node .*dashboard\\.cjs unregister '+code+' 清除這筆登記'));
      assert(fs.existsSync(s.registration(gone)),'the monitor never removes a registration by itself');
      // The deleted folder is named in the spelling the user saw (for example /tmp/… for /private/tmp/…).
      const removed=dashboard.unregister(path.join(s.raw,'gone-task'));
      assert.deepEqual(removed.removed.map(r=>[r.code,r.root,r.note]),[[code,gone,undefined]]);
      assert.deepEqual(dashboard.center().snapshot().warnings,[]);
      assert.throws(()=>dashboard.unregister(code),/找不到符合「.*」的監控中心登記/);
      assert.throws(()=>dashboard.unregister(' '),/請指定監控中心警示裡的任務代碼或任務目錄路徑/);
      const live=dashboard.unregister(sha(kept).slice(0,8));
      assert.match(live.removed[0].note,/任務目錄仍存在，監督下次更新儀表板時會再登記/);
      for(const tail of ['0','1'])fs.writeFileSync(path.join(s.named,'dashboard-runs','abcde'+tail.repeat(59)+'.json'),JSON.stringify({root:'/x'+tail}));
      assert.throws(()=>dashboard.unregister('abcde'),/任務代碼 abcde 對到 2 筆登記/);
    });
    assert.deepEqual(fs.readdirSync(s.home),[]);assert.deepEqual(fs.readdirSync(s.user),[]);
  });

  test(platform+': dashboard.cjs unregister clears the registration a copied test registration left behind',t=>{
    const s=sandbox(t),root=path.join(s.raw,'contract-v4-OuN4cp'),real=path.join(s.base,'contract-v4-OuN4cp');
    fs.mkdirSync(path.join(s.named,'dashboard-runs'),{recursive:true});
    fs.writeFileSync(s.registration(real),JSON.stringify({root:real}));
    const env={...process.env,...s.env};delete env.NODE_TEST_CONTEXT;
    const cli=arg=>spawnSync(process.execPath,[path.join(scripts,'dashboard.cjs'),'unregister',arg],{env,encoding:'utf8',timeout:20000});
    const warning=withEnv(s.env,()=>dashboard.center().snapshot().warnings[0]);
    assert.match(warning,/的任務目錄已不存在/);
    const done=cli(root);
    assert.equal(done.status,0,done.stderr);
    assert.deepEqual(JSON.parse(done.stdout).removed.map(r=>r.root),[real]);
    const again=cli(root);
    assert.equal(again.status,1);assert.match(again.stderr,/找不到符合/);
  });

  test(platform+': a usage receipt without usable numbers counts as missing, never as zero',()=>{
    const jobs=[{lane:'L',id:'A'},{lane:'L',id:'B'}];
    const e=(id,pkg,extra)=>({kind:'native_usage',id,lane:'L',pkg,role:'worker',thread:'t'+pkg,...extra});
    const out=dashboard.usage(jobs,[e('1','A',{input:10,output:5,total:15}),e('2','A',{input:null,output:3}),e('3','B',{input:4,output:1,cached:9}),
      e('4',null,{input:2,output:2,total:4}),e('5',null,{input:2,output:2,total:5})]);
    assert.equal(out.totals.native_usage,19,'only usable receipts are added');
    assert.deepEqual([out.gaps,out.commonGaps],[{native_usage:3,service_usage:0},{native_usage:1,service_usage:0}]);
    assert.deepEqual([jobs[0].status,jobs[0].gaps],['partial',{native_usage:1,service_usage:0}],'a package with a skipped receipt is not fully measured');
    assert.deepEqual([jobs[1].status,jobs[1].actual,jobs[1].gaps],['missing',undefined,{native_usage:1,service_usage:0}]);
  });

  test(platform+': every criterion formally passed and nothing in flight or blocked reads as complete',t=>{
    const s=sandbox(t);
    withEnv(s.env,()=>{
      const task=s.run('done-task',{completed:[{id:'P1',acceptanceIds:['A']}]});
      const view=()=>Object.values(dashboard.center([task.root]).snapshot().updated)[0];
      assert.equal(view().desc[0],'待核實','no formal ruling yet');
      fs.writeFileSync(task.file('acceptance-history.jsonl'),JSON.stringify({kind:'adjudicated',criterionId:'A',status:'PASS',eventId:'E1',at:at(5),
        fingerprint:criterionFingerprint(task.contract,'A')})+'\n');
      const done=view();
      assert.deepEqual([done.desc[0],done.lanes[0].state,done.states.A],['已完成','已完成','PASS']);
      fs.writeFileSync(task.file('dispatch.json'),JSON.stringify({updatedAt:at(6),packages:{completed:[{id:'P1',acceptanceIds:['A']}],
        returned:[{id:'P3',acceptanceIds:['A'],integrated:false}]}}));
      assert.equal(view().desc[0],'已完成','the formal ruling decides, a delivered package never merged does not reopen the task');
      fs.writeFileSync(task.file('dispatch.json'),JSON.stringify({updatedAt:at(6),packages:{completed:[{id:'P1',acceptanceIds:['A']}],
        inFlight:[{id:'P4',acceptanceIds:['A'],startedAt:at(6)}]}}));
      assert.equal(view().desc[0],'有在途登記','a package in flight keeps the task open');
      fs.writeFileSync(task.file('dispatch.json'),JSON.stringify({updatedAt:at(6),packages:{completed:[{id:'P1',acceptanceIds:['A']}],
        blocked:[{id:'P2',acceptanceIds:['A'],kind:'external'}]}}));
      assert.equal(view().desc[0],'等待接續','a blocked package keeps the task open');
    });
  });

  test(platform+': repeated returns on screen are the measurement report reading, including failed test batches',t=>{
    const s=sandbox(t),task=s.run('rework-task');
    fs.writeFileSync(task.file('test-batches.json'),JSON.stringify({batches:[{batchId:'R',commit:'c1',environment:'isolated',target:'offline',at:at(1),
      cases:[{id:'a',criteria:['A'],dependsOn:[],feature:'f',expected:'1'}],results:[{id:'a',outcome:'FAIL',defect:'D1',real:true,at:at(2)}],conflicts:[],exceptions:[]}]}));
    fs.writeFileSync(task.file('acceptance-history.jsonl'),JSON.stringify({kind:'verdict',outcome:'FAIL',source:'supervisor',criterionId:'A',
      packageId:'P1',eventId:'e1',revision:'c2',at:at(3)})+'\n');
    const env={...process.env,...s.env,CODEX_HOME:s.user,CLAUDE_CONFIG_DIR:s.user,LT_CODEX_STATE_DB:path.join(s.base,'missing.sqlite')};
    for(const key of ['NODE_TEST_CONTEXT','LT_USAGE_LOG','CODEX_THREAD_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID'])delete env[key];
    const collected=spawnSync(process.execPath,[path.join(scripts,'telemetry.cjs'),'collect','--run',task.root],{env,encoding:'utf8',timeout:20000});
    assert.equal(collected.status,0,collected.stderr);
    withEnv(s.env,()=>{
      const reading=telemetry.report(task.root).tasks[0].rework;
      assert.equal(reading.rounds,2,'the failed batch and the supervisor verdict');
      const p=Object.values(dashboard.center([task.root]).snapshot().updated)[0];
      assert.equal(p.review.rounds,reading.rounds);
      const issue=p.issues.find(i=>i.title==='條文 A 退回紀錄');
      assert.deepEqual([issue.badge,issue.tone],['累計 2 次','danger']);
      assert.match(issue.log[0][1],/批次 R · 測試批次未過 · 首次記錄缺陷/);
    });
  });
}
