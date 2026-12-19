'use strict';
// A5-08a-M. A step sealed with compare number is checked against a number the tester reads off what the run produced.
// When the tester read 7 rows but wrote the count in words, such as "七筆", the intake cannot compare it and refuses the
// collection. The refusal used to say only that a product defect should be recorded, so a tester who did read the value
// logged a defect that does not exist and a fix lane went after it. The refusal now names the question and the step and
// gives both ways on. A value that was read is written as a number, and a defect is recorded only when no value came
// out. The judgment itself is unchanged. Every case runs through dispatch.cjs collect, the entry the mainline uses, on
// both platforms. The second test follows the refusal to the end, through the retest batch an original already
// registered with test-batch.cjs needs. Isolated CLI runs with synthetic native logs, never a live platform run.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const GIT=['-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false','-c','init.defaultBranch=main'];
const IDENTITY=['CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID','LONG_TASK_HOME'];
const KINDS=['normal','boundary','error','mutation'];
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const save=(file,x)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,typeof x==='string'?x:JSON.stringify(x));return file;};
const time=()=>new Date().toISOString();
const BOTH_WAYS=/normal 第 1 步的比較方式是數字（number），observed 寫的 "七筆" 不是數字，無法和預期 7 比對，收件退回。有量到數值，就照實測原件把 observed 改填數字，例如讀到七筆就填 7.*沒有量到數值，例如沒有匯出檔，才在 defect 記錄產品缺陷/;

// A V4 task whose test package T is in flight with a tester agent, dispatched the way the mainline does it (reserve,
// launch, the agent's read-back, mark). The tester seals its plan and the supervisor freezes batch B1, one original path
// per question. normal counts the exported rows (compare number, expected 7), the other three read a status (exact).
function fixture(t,platform){
  const codex=platform==='codex';
  const scripts=path.resolve(__dirname,'..',codex?'codex/.agents':'claude-code/.claude','skills/long-task-supervisor/scripts');
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lt-number-'))),run=path.join(root,'run'),state=path.join(run,'state');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const at=(...parts)=>path.join(root,...parts),home=at('home');
  fs.mkdirSync(home,{recursive:true});
  const repo=at('repo'),gitEnv={PATH:process.env.PATH,HOME:home};
  execFileSync('git',[...GIT,'init','-q',repo],{env:gitEnv});
  fs.writeFileSync(path.join(repo,'export.js'),'module.exports=rows=>rows.length;\n');
  execFileSync('git',[...GIT,'-C',repo,'add','-A'],{env:gitEnv});
  execFileSync('git',[...GIT,'-C',repo,'commit','-q','-m','v1'],{env:gitEnv});
  const commit=execFileSync('git',[...GIT,'-C',repo,'rev-parse','HEAD'],{encoding:'utf8',env:gitEnv}).trim();
  const contract=save(path.join(run,'contract.json'),{goal:'export rows in a local sandbox',
    criteria:[{id:'a',requirement:'the export writes every row',verify:'count the exported rows',verificationPlan:{checkAt:'criterion'}}]});
  const binding={platform,workflowVersion:11,workflowRevision:4,executorId:crypto.randomUUID(),supervisorId:crypto.randomUUID(),createdAt:time(),
    allowedRoots:[root],projectRoot:repo,executorLog:save(path.join(run,'executor.jsonl'),''),dispatchAudit:{enabled:true},contractSha256:sha(contract)};
  save(path.join(run,'binding.json'),binding);
  const env={...process.env,HOME:home,TMPDIR:root,CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude'),
    LONG_TASK_TELEMETRY_DIR:at('telemetry'),PYTHONDONTWRITEBYTECODE:'1'};
  for(const key of IDENTITY)delete env[key];
  const as=who=>codex?{CODEX_THREAD_ID:who,CODEX_SESSION_ID:who}:{CLAUDE_SESSION_ID:who};
  let seq=0;
  const input=data=>save(at('in',String(++seq).padStart(3,'0')+'.json'),data);
  // An entry point run as the bound mainline or supervisor, the way the skill adapters run it.
  const cli=(script,args,who=binding.executorId,cwd=root)=>{
    const r=spawnSync(process.execPath,[path.join(scripts,script+'.cjs'),...args],{env:{...env,...as(who)},cwd,encoding:'utf8',timeout:60000});
    let out=null;try{out=JSON.parse(r.stdout);}catch{}
    return {code:r.status,out,stdout:r.stdout,err:(r.stderr||'').trim()};
  };
  const ok=(r,label)=>{assert.equal(r.code,0,label+': '+r.err);return r.out;};
  // The supervisor's segment table authorizes the read-only test action, as a V4 package needs before it is dispatched.
  save(path.join(run,'segments.json'),{schemaVersion:1,updatedAt:time(),segments:require(path.join(scripts,'segments.cjs')).validate({segments:[{id:'S',criteria:['a'],
    actions:[{id:'check',kind:'develop',authorization:'isolated test',commit,requires:[],criteria:['a'],
      scope:{inputs:[{path:contract,sha256:sha(contract)}],outputs:[at('report.json')],environment:'lab',workspace:repo,editable:[],exclusiveResources:[]}}]}]},['a'])});
  const spec={rules:'count the exported rows',inputFormat:'json',forbidden:'writes',exceptions:'none',stops:[],protectSensitive:true,dedicated:true};
  const status={purpose:'test',environment:'lab',commit};
  save(path.join(state,'wp','T.md'),['[工作包] id=T；依賴：無','[狀態] '+JSON.stringify({list:'ready',...status}),
    '[區段] S','[區段動作] check','[驗收條目] a',
    '[工作區]','path: '+repo,'worktree: test','base: '+commit,'[可修改範圍] 無','[共用資源] 無','[驗證規格] '+JSON.stringify(spec)].join('\n')+'\n');
  const dispatch=(command,...args)=>cli('dispatch',[command,run,state,...args]);
  ok(dispatch('from-wp','--base',save(at('base.json'),{capacity:{verified:2,evidence:[contract]}})),'from-wp');
  // Reserve, launch, a native subagent log whose first tool call runs the read-back command, then mark it in flight.
  const attemptId=ok(dispatch('reserve','T',JSON.stringify(status)),'reserve').attemptId;
  const launched=ok(dispatch('launch','T',attemptId),'launch');
  const agent=crypto.randomUUID(),turn=crypto.randomUUID(),call='c-'+turn,d=new Date();
  const folder=codex?path.join(home,'.codex','sessions',String(d.getFullYear()),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')):
    path.join(run,binding.executorId,'subagents');
  const log=path.join(folder,(codex?'rollout-':'agent-')+agent+'.jsonl');
  fs.mkdirSync(folder,{recursive:true});
  const ev=(type,data)=>fs.appendFileSync(log,JSON.stringify({timestamp:time(),type,...(codex?{payload:data}:{uuid:turn,message:data})})+'\n');
  if(codex){
    ev('session_meta',{thread_source:'subagent',session_id:binding.executorId,id:agent});ev('event_msg',{type:'task_started',turn_id:turn});
    ev('turn_context',{model:'isolated'});ev('event_msg',{type:'user_message',message:'工作包 T 第一步執行讀回指令'});
    ev('response_item',{type:'function_call',name:'exec_command',call_id:call,arguments:launched.proofCommand});
  }else{
    ev('user',{content:'工作包 T 第一步執行讀回指令'});
    ev('assistant',{model:'isolated',content:[{type:'tool_use',name:'Bash',id:call,input:{command:launched.proofCommand}}]});
  }
  const proof=cli('action-proof',[run,attemptId],binding.executorId,repo);
  assert.equal(proof.code,0,'action-proof: '+proof.err);
  if(codex)ev('response_item',{type:'function_call_output',call_id:call,output:proof.stdout});
  else ev('user',{content:[{type:'tool_result',tool_use_id:call,content:proof.stdout}]});
  const handle='agent:'+agent;
  ok(dispatch('mark','T',JSON.stringify({...status,list:'inFlight',handle,attemptId})),'mark');
  const cases=KINDS.map((kind,i)=>({id:kind,kind,input:i,target:'export',forbidden:'publish',acceptanceIds:['a'],dependsOn:[],
    steps:[i?{operation:'read the export status',expected:'ok',compare:'exact',next:'end'}:{operation:'count the exported rows',expected:7,compare:'number',next:'end'}]}));
  const planId=ok(cli('verify-run',[run,'T',input({author:handle,blind:true,commit,cases})]),'seal').id;
  const frozen=batchId=>cases.map(c=>({id:c.id,feature:'export',expected:String(c.steps[0].expected),criteria:['a'],dependsOn:[],
    evidence:at('originals',batchId,c.id+'.json')}));
  ok(cli('test-batch',['freeze',run,input({batchId:'B1',segment:'S',target:'export',environment:'lab',commit,cases:frozen('B1')})],binding.supervisorId),'freeze B1');
  // The tester runs one question. The export log is the file the run itself wrote (sources), and the original is the
  // result written when it was observed. The mainline registers it in the batch at once, as evidence-review.md says.
  function observe(batchId,id,observed,defect){
    const c=cases.find(q=>q.id===id),log=save(at('logs',batchId,id+'.log'),id==='normal'?'export rows: '+observed:'status ok');
    const v={id,inputSource:'real',target:'export',calls:1,effects:[],sources:[log],steps:[{operation:c.steps[0].operation,observed,next:'end'}],...(defect?{defect}:{})};
    const evidence=save(at('originals',batchId,id+'.json'),{...v,planId,commit});
    ok(cli('test-batch',['result',run,input({batchId,commit,environment:'lab',id,evidence,outcome:defect?'FAIL':'PASS',
      ...(defect?{defect,failureReview:{checkedBy:'reviewer',cause:'the export wrote no file',reproduce:'run the export again',impact:[id]}}:{})})]),'register '+batchId+'/'+id);
    return {...v,evidence};
  }
  const collect=(results,startedAt)=>{
    const testRun={planId,before:commit,after:commit,startedAt,ran:results.length,results},report=save(at('report.json'),testRun);
    return dispatch('collect','T',input({attemptId,status:{list:'returned',evidence:[report],resultEvidence:[report]},findings:[],acceptance:[],
      verdict:{kind:'adopt'},commit,testRun}));
  };
  const snapshot=()=>JSON.parse(fs.readFileSync(path.join(run,'dispatch.json'),'utf8')).packages;
  return {run,commit,planId,at,cli,ok,input,frozen,observe,collect,snapshot,binding};
}
const rest=f=>KINDS.slice(1).map(id=>f.observe('B1',id,'ok'));

for(const platform of ['codex','claude-code']){
  test(platform+' / a count written in words is refused, naming the question and the step with both ways on',t=>{
    const f=fixture(t,platform),startedAt=time();
    const results=[f.observe('B1','normal','七筆'),...rest(f)];
    const words=f.collect(results,startedAt);
    assert.equal(words.code,1,'the judgment is unchanged: a value the intake cannot compare is not collected');
    assert.match(words.err,BOTH_WAYS);
    assert.match(words.err,/已用 test-batch\.cjs result 登記原件時，已登記的原件保留不動，請監督另開補驗批次/,'the registered original stays, so the way on goes through a retest batch');
    assert.deepEqual(f.snapshot().inFlight.map(p=>p.id),['T'],'nothing was collected');
    // Every other mismatch keeps its refusal. A number that differs is a failure the tester records as a defect, and so
    // is a forbidden side effect however the count was written, so writing a number would not be enough there.
    const {evidence,...normal}=results[0];
    for(const [name,v] of [['six',{...normal,steps:[{...normal.steps[0],observed:'6'}]}],['effect',{...normal,effects:['publish']}]]){
      const other=f.collect([{...v,evidence:save(f.at('scratch',name+'.json'),{...v,planId:f.planId,commit:f.commit})},...results.slice(1)],startedAt);
      assert.equal(other.code,1,name);
      assert.match(other.err,/normal：記錄產品缺陷後繼續其他題目/,name);
      assert.doesNotMatch(other.err,/有量到數值/,name);
    }
  });

  test(platform+' / following the refusal, the count written as a number is collected through a retest batch',t=>{
    const f=fixture(t,platform);
    const first=[f.observe('B1','normal','七筆'),...rest(f)];
    assert.match(f.collect(first,time()).err,BOTH_WAYS);
    // The tester did read 7 rows. B1 keeps the original it registered. The supervisor opens retest batch B2 for normal,
    // the tester writes the number at B2's path, and the other three questions carry over from B1.
    const why={reason:'normal 第 1 步改填數字',impact:['normal']};
    const receipt=save(f.at('receipts','B2.json'),{commit:f.commit,previousBatchId:'B1',batchId:'B2',...why});
    f.ok(f.cli('test-batch',['freeze',f.run,f.input({batchId:'B2',segment:'S',target:'export',environment:'lab',commit:f.commit,
      cases:f.frozen('B2'),previousBatchId:'B1',...why,receipt})],f.binding.supervisorId),'freeze B2');
    const startedAt=time(),number=f.observe('B2','normal',7);
    f.ok(f.collect([number,...first.slice(1)],startedAt),'collect the number');
    const run=f.snapshot().returned.find(p=>p.id==='T')?.testRun;
    assert.ok(run,'the package was collected');
    assert.deepEqual(run.defects,[],'no product defect was recorded for a value that was read');
    assert.equal(run.originals.find(o=>o.id==='normal').path,number.evidence);
  });

  test(platform+' / when no count came out, the recorded product defect is collected and listed',t=>{
    const f=fixture(t,platform),startedAt=time();
    const results=[f.observe('B1','normal','沒有匯出檔','D-no-export'),...rest(f)];
    f.ok(f.collect(results,startedAt),'collect the defect');
    const run=f.snapshot().returned.find(p=>p.id==='T')?.testRun;
    assert.ok(run,'the package was collected');
    assert.deepEqual(run.defects,[{id:'normal',defect:'D-no-export',step:1}]);
  });
}
