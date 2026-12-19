'use strict';
// r6 R6I-5: an old case rules on a submission whose packageCriteria lists a test package. The package keeps the commit
// as written at dispatch (from-wp), often 7 characters, while candidate.cjs stores the full commit it resolved. Why it
// matters: the review compared the two as text, so a passed test of the submitted commit was refused as "缺當版測試或真實
// 串接原件" and the supervisor was sent to look for a test that already existed (v1.33.0 refused it too). A test of
// another commit must still never count for the submitted one.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const crypto=require('node:crypto'),{spawnSync,execFileSync}=require('node:child_process');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const esc=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const GIT=['-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false'];
const INSTR={rules:'r',inputFormat:'json',exceptions:'none',forbidden:'no writes',stops:[{kind:'blocked',when:'resource busy'}],protectSensitive:true,dedicated:true};
// Every step goes through the real entries: dispatch.cjs from-wp, verify-run.cjs sealing the plan, dispatch.cjs collect,
// candidate.cjs with --source and --review, supervise.cjs context and supervise.cjs decision.
function rule(t,scripts,platform,{registeredOf,submittedOf}){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'submission-commit-'))),file=n=>path.join(dir,n),run=file('run');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const git=(...a)=>execFileSync('git',[...GIT,'-C',dir,...a],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
  git('init','-q');
  const [C1,C2]=[1,2].map(n=>{fs.writeFileSync(file('a.txt'),n+'\n');git('add','a.txt');git('commit','-qm','c'+n);return git('rev-parse','HEAD');});
  const save=(n,v)=>{fs.mkdirSync(path.dirname(n),{recursive:true});fs.writeFileSync(n,typeof v==='string'?v:JSON.stringify(v));return n;};
  fs.mkdirSync(run);fs.mkdirSync(file('state/wp'),{recursive:true});
  const raw=save(file('evidence/result.json'),{ok:true});
  save(path.join(run,'contract.json'),{goal:'g',authorization:'isolated',sources:[{path:raw,sha256:sha(raw)}],
    criteria:[{id:'a',requirement:'run',verify:'compare',source:raw,verificationPlan:{checkAt:'criterion'}}]});
  save(path.join(run,'binding.json'),{platform:platform==='codex'?'codex':'claude',workflowVersion:11,projectRoot:dir,allowedRoots:[dir],executorId:'exec',
    supervisorId:'sup',executorLog:save(file('executor.jsonl'),''),contractSha256:sha(path.join(run,'contract.json')),dispatchAudit:{enabled:true}});
  save(path.join(run,'daemon-state.json'),{phase:'watching',seen:[],messages:[],pending:null});
  save(path.join(run,'deploy.json'),{deploy:null});
  const env={HOME:dir,CODEX_HOME:dir,CLAUDE_CONFIG_DIR:dir,PATH:process.env.PATH,LONG_TASK_REGISTER:'0',LONG_TASK_DISPATCH_HOLD_MS:'0',
    LONG_TASK_TELEMETRY_DIR:file('tele'),TMPDIR:os.tmpdir()};
  const call=(script,...args)=>spawnSync(process.execPath,[path.join(scripts,script),...args],{encoding:'utf8',cwd:dir,timeout:60000,env});
  const success=(r,step)=>{assert.equal(r.status,0,step+': '+r.stderr);return r.stdout.trim();};
  const registered=registeredOf(C1,C2),w=file('w-R');fs.mkdirSync(w);
  fs.writeFileSync(file('state/wp/I.md'),['[工作包] id=I；類型=B 實作','[驗收條目] a','[狀態] '+JSON.stringify({list:'returned',handle:'agent:I',integrated:true,resultEvidence:[raw]})].join('\n'));
  fs.writeFileSync(file('state/wp/R.md'),['[工作包] id=R；依賴：無','[驗收條目] a','[狀態] '+JSON.stringify({list:'inFlight',model:'claude-sonnet',handle:'agent:R',deliveryRole:'test',commit:registered}),
    '[工作區]','path: '+w+'（唯讀）','base: '+registered,'worktree: wt-R','[可修改範圍]','無','[共用資源] 無','[驗證規格] '+JSON.stringify(INSTR)].join('\n'));
  const base=save(file('base.json'),{capacity:{verified:3,evidence:['platform:list_agents']}});
  success(call('dispatch.cjs','from-wp',run,file('state'),'--base',base,'--revision','p1'),'from-wp');
  const cases=['normal','boundary','error','mutation'].map((kind,i)=>({id:String(i),input:{n:i},kind,target:'f',steps:[{operation:'run',expected:'ok',next:'end'}],
    forbidden:'store',...(i===2?{reject:'invalid'}:{})}));
  const {id,at}=JSON.parse(success(call('verify-run.cjs',run,'R',save(file('plan.json'),{cases,author:'agent:R',blind:true})),'seal'));
  const testRun={planId:id,startedAt:at,before:registered,after:registered,ran:4,
    results:cases.map(c=>({id:c.id,calls:1,target:'f',inputSource:'real',steps:[{operation:'run',actual:'ok',next:'end'}],effects:[],evidence:'receipt',rejectedBecause:c.reject}))};
  success(call('dispatch.cjs','collect',run,file('state'),'R',save(file('rR.json'),{status:{list:'returned',evidence:[raw],resultEvidence:[raw]},findings:[],
    verdict:{kind:'adopt'},testRun}),'--base',base,'--revision','p1'),'collect');
  const review={packageCriteria:{I:['a'],R:['a']},intent:{a:'pass'},evidence:{a:[raw]},evidenceOnly:true};
  const out=success(call('candidate.cjs',run,file('state'),'I,R',file('manifest.json'),'--source',dir,submittedOf(C1,C2),'--review',save(file('review.json'),review),raw),'candidate');
  const event={...JSON.parse(out.slice(out.indexOf('{'))),id:'submission-1'};
  const manifest=JSON.parse(fs.readFileSync(file('manifest.json'),'utf8'));
  save(path.join(run,'daemon-state.json'),{phase:'watching',seen:[],messages:[],pending:event});
  success(call('supervise.cjs','context',run,event.id),'context');
  const reply='Accepted against the test run.';
  const decision={eventId:event.id,revision:event.revision,disposition:'reply',reply,packageRulings:['I','R'].map(id=>({id,accepted:['a'],failed:[],remaining:[]})),
    instruction:{what:reply,doneWhen:'Saved result'},delivery:{marker:'LONG_TASK_DELIVERY:'+event.id,status:'queued',messageId:'test-receipt'},
    laneClose:{status:'working',todo:['next criterion'],handoffs:[],evidence:[raw]}};
  return {C1,C2,registered,manifest,ruled:call('supervise.cjs','decision',run,save(path.join(run,'draft-decision-'+event.id+'.json'),decision))};
}
for(const [platform,dir] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',dir,'skills/long-task-supervisor/scripts');
  test(platform+' / R6I-5 old case: a test package registered in 7 characters counts for the full submitted commit',t=>{
    const x=rule(t,scripts,platform,{registeredOf:c=>c.slice(0,7),submittedOf:c=>c.slice(0,7)});
    assert.equal(x.manifest.source.commit,x.C1);
    assert.equal(x.ruled.status,0,x.ruled.stderr);
  });
  test(platform+' / R6I-5 old case: the same spelling on both sides still counts',t=>{
    const x=rule(t,scripts,platform,{registeredOf:c=>c,submittedOf:c=>c});
    assert.equal(x.ruled.status,0,x.ruled.stderr);
  });
  test(platform+' / R6I-5 old case: a test of another commit never counts for the submitted one',t=>{
    const x=rule(t,scripts,platform,{registeredOf:(c1,c2)=>c2.slice(0,7),submittedOf:c=>c.slice(0,7)});
    assert.notEqual(x.ruled.status,0);
    assert.match(x.ruled.stderr,/a：缺當版測試或真實串接原件，先列待補/);
    // R6I-10: the refusal names the test package, the commit it was registered with and the submitted commit.
    assert.match(x.ruled.stderr,new RegExp('測試包 R 的 commit 寫的 '+x.registered+' 是另一個提交 '+x.C2+'。送審提交是 '+x.C1+'，要對這個版本重新派測'));
  });
}
// r6 R6I-7: a criterion that requires real integration, with no test package in the submission, is proven by the
// integrationProof receipt the sender writes. Its commit was compared to the full submitted commit as text, so a
// receipt for the submitted commit written in 7 characters was ignored and the criterion refused (v1.33.0 as well).
function ruleIntegration(t,scripts,platform,receiptOf,{ambiguous=false}={}){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'submission-proof-'))),file=n=>path.join(dir,n),run=file('run');
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const git=(...a)=>execFileSync('git',[...GIT,'-C',dir,...a],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
  git('init','-q');
  const [C1,C2]=[1,2].map(n=>{fs.writeFileSync(file('a.txt'),n+'\n');git('add','a.txt');git('commit','-qm','c'+n);return git('rev-parse','HEAD');});
  // For an abbreviation that names more than one commit, two more commits whose first four characters are the same.
  let P1=null,P2=null;
  if(ambiguous){
    const tree=git('rev-parse','HEAD^{tree}'),seen=new Map();
    for(let i=0;i<20000&&!P1;i++){const c=git('commit-tree',tree,'-p',C2,'-m','probe '+i),key=c.slice(0,4);if(seen.has(key))[P1,P2]=[seen.get(key),c];else seen.set(key,c);}
    git('update-ref','refs/heads/p1',P1);git('update-ref','refs/heads/p2',P2);
  }
  const save=(n,v)=>{fs.mkdirSync(path.dirname(n),{recursive:true});fs.writeFileSync(n,typeof v==='string'?v:JSON.stringify(v));return n;};
  fs.mkdirSync(run);fs.mkdirSync(file('state/wp'),{recursive:true});
  const raw=save(file('evidence/result.json'),{ok:true}),proofFile=save(file('evidence/integration.json'),{upstream:'lane B export',effects:'import wrote 2 rows'});
  save(path.join(run,'contract.json'),{goal:'g',authorization:'isolated',sources:[{path:raw,sha256:sha(raw)}],
    criteria:[{id:'a',requirement:'run',verify:'compare',source:raw,verificationPlan:{checkAt:'criterion',requiresIntegration:true}}]});
  save(path.join(run,'binding.json'),{platform:platform==='codex'?'codex':'claude',workflowVersion:11,projectRoot:dir,allowedRoots:[dir],executorId:'exec',
    supervisorId:'sup',executorLog:save(file('executor.jsonl'),''),contractSha256:sha(path.join(run,'contract.json')),dispatchAudit:{enabled:true}});
  save(path.join(run,'daemon-state.json'),{phase:'watching',seen:[],messages:[],pending:null});
  save(path.join(run,'deploy.json'),{deploy:null});
  const env={HOME:dir,CODEX_HOME:dir,CLAUDE_CONFIG_DIR:dir,PATH:process.env.PATH,LONG_TASK_REGISTER:'0',LONG_TASK_DISPATCH_HOLD_MS:'0',
    LONG_TASK_TELEMETRY_DIR:file('tele'),TMPDIR:os.tmpdir()};
  const call=(script,...args)=>spawnSync(process.execPath,[path.join(scripts,script),...args],{encoding:'utf8',cwd:dir,timeout:60000,env});
  const success=(r,step)=>{assert.equal(r.status,0,step+': '+r.stderr);return r.stdout.trim();};
  fs.writeFileSync(file('state/wp/I.md'),['[工作包] id=I；類型=B 實作','[驗收條目] a','[狀態] '+JSON.stringify({list:'returned',handle:'agent:I',integrated:true,resultEvidence:[raw]})].join('\n'));
  success(call('dispatch.cjs','from-wp',run,file('state'),'--base',save(file('base.json'),{capacity:{verified:3,evidence:['platform:list_agents']}}),'--revision','p1'),'from-wp');
  const review={packageCriteria:{I:['a']},intent:{a:'pass'},evidence:{a:[raw,proofFile]},evidenceOnly:true,
    integrationProof:{a:{commit:receiptOf(C1,C2,P1),inputSource:'real',upstream:'lane B export',effects:'import wrote 2 rows',file:proofFile}}};
  const out=success(call('candidate.cjs',run,file('state'),'I',file('manifest.json'),'--source',dir,C1.slice(0,7),'--review',save(file('review.json'),review),raw,proofFile),'candidate');
  const event={...JSON.parse(out.slice(out.indexOf('{'))),id:'submission-1'};
  const manifest=JSON.parse(fs.readFileSync(file('manifest.json'),'utf8'));
  save(path.join(run,'daemon-state.json'),{phase:'watching',seen:[],messages:[],pending:event});
  success(call('supervise.cjs','context',run,event.id),'context');
  const reply='Accepted against the integration receipt.';
  const decision={eventId:event.id,revision:event.revision,disposition:'reply',reply,packageRulings:[{id:'I',accepted:['a'],failed:[],remaining:[]}],
    instruction:{what:reply,doneWhen:'Saved result'},delivery:{marker:'LONG_TASK_DELIVERY:'+event.id,status:'queued',messageId:'test-receipt'},
    laneClose:{status:'working',todo:['next criterion'],handoffs:[],evidence:[raw]}};
  return {C1,C2,P1,P2,proofFile,manifest,ruled:call('supervise.cjs','decision',run,save(path.join(run,'draft-decision-'+event.id+'.json'),decision))};
}
for(const [platform,dir] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',dir,'skills/long-task-supervisor/scripts');
  test(platform+' / R6I-7 old case: an integration receipt in 7 characters proves the full submitted commit',t=>{
    const x=ruleIntegration(t,scripts,platform,c=>c.slice(0,7));
    assert.equal(x.manifest.source.commit,x.C1);assert.equal(x.manifest.review.integrationProof.a.commit,x.C1.slice(0,7));
    assert.equal(x.ruled.status,0,x.ruled.stderr);
  });
  test(platform+' / R6I-7 old case: a receipt with the full commit still proves it',t=>{
    assert.equal(ruleIntegration(t,scripts,platform,c=>c).ruled.status,0);
  });
  test(platform+' / R6I-7 old case: a receipt for another commit never proves the submitted one',t=>{
    const x=ruleIntegration(t,scripts,platform,(c1,c2)=>c2.slice(0,7));
    assert.notEqual(x.ruled.status,0);
    assert.match(x.ruled.stderr,/a：缺當版測試或真實串接原件，先列待補/);
    // R6I-10: the refusal names the receipt, the commit it wrote and the submitted commit to copy.
    assert.match(x.ruled.stderr,new RegExp('串接回執 '+esc(x.proofFile)+' 的 commit 寫的 '+x.C2.slice(0,7)+' 是另一個提交 '+x.C2+'。送審提交是 '+x.C1+
      '，回執證明的若是這個版本，commit 照抄 '+x.C1));
  });
  // r6 R6I-10: a receipt whose commit cannot name the submitted one is still refused, and the refusal says which receipt,
  // why, and the submitted commit to copy. Before, each of these read only "缺當版測試或真實串接原件", which sent the
  // supervisor to look for a missing test or original while the receipt only needed the submitted commit copied.
  for(const [name,receiptOf,reason,options] of [
    ['a commit missing from the task repo',()=>'deadbee',()=>'寫的 deadbee 在任務 repo .+ 找不到'],
    ['an abbreviation that names more than one commit',(c1,c2,p1)=>p1.slice(0,4),x=>'寫的 '+x.P1.slice(0,4)+' 在任務 repo .+ 對到不只一個提交（[^）]*）',{ambiguous:true}],
    ['a version that is no SHA',()=>'v2-release',()=>'寫的 "v2-release" 不是提交的 SHA 寫法']]){
    test(platform+' / R6I-10 old case: a receipt with '+name+' is refused with the reason and the submitted commit to copy',t=>{
      const x=ruleIntegration(t,scripts,platform,receiptOf,options);
      assert.notEqual(x.ruled.status,0);
      assert.match(x.ruled.stderr,new RegExp('a：缺當版測試或真實串接原件，先列待補。串接回執 '+esc(x.proofFile)+' 的 commit '+reason(x)+'。送審提交是 '+x.C1+
        '，回執證明的若是這個版本，commit 照抄 '+x.C1));
      if(options?.ambiguous)for(const sha of [x.P1,x.P2])assert.ok(x.ruled.stderr.includes(sha.slice(0,12)),'names '+sha.slice(0,12));
    });
  }
}
