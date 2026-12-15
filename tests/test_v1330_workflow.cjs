// Deterministic, temporary inputs only. Do not read any live project or replay a transcript.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
function setup(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v11-')));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  const file=name=>path.join(root,name);
  const save=(name,val)=>{fs.writeFileSync(file(name),JSON.stringify(val));return file(name);};
  const config={workflowVersion:11,projectRoot:root,allowedRoots:[root],executorId:'e',dispatchAudit:{enabled:true}};
  const contract={criteria:[{id:'a',mainPath:true,requirement:'run. 運行。回傳！',verify:'compare'},{id:'b',mainPath:false,protectedBy:[],requirement:'secondary',verify:'read'}]};
  config.contractSha256=crypto.createHash('sha256').update(fs.readFileSync(save('contract.json',contract))).digest('hex');
  save('binding.json',config);
  const pack={id:'w',deliveryRole:'test',model:'claude-sonnet',handle:'agent:x',commit:'a2c3d4e',editable:[],dependencies:[],workspace:{path:root,base:'a2c3d4e',worktree:'one'},
    instructions:{rules:'r',inputFormat:'json',exceptions:'none',forbidden:'no writes',stops:[{kind:'blocked',when:'resource busy'}],protectSensitive:true,dedicated:true}};
  const snap={updatedAt:new Date().toISOString(),packages:{inFlight:[],ready:[],completed:[],returned:[],blocked:[]},acceptance:{revision:'A',items:[{id:'a',status:'PASS'},{id:'b',status:'PENDING'}]}};
  return {root,file,save,config,contract,pack,snap};
}
for(const [platform,base] of [['Codex','codex/.agents'],['Claude','claude-code/.claude']]){
 const load=file=>require('../'+base+'/skills/long-task-supervisor/scripts/'+file+'.cjs');
 const wp=load('work-package'),verify=load('verify-run'),policy=load('task-policy'),watch=load('watch-flow'),consult=load('consultation'),audit=load('acceptance-audit'),review=load('submission-review');
 const check=(name,fn)=>test(platform+' '+name,t=>fn(setup(t)));
 check('the candidate dispatch entry sees WP files before writing status and cannot count a format fix',({root,save,file,pack,config})=>{
   const script=path.resolve(__dirname,'../'+base+'/skills/long-task-supervisor/scripts/dispatch.cjs');
   config.platform=platform==='Codex'?'codex':'claude-code';config.supervisorId='s';save('binding.json',config);
   fs.mkdirSync(file('state/wp'),{recursive:true});
   const {execFileSync}=require('node:child_process');
   const dispatch=(cmd,...argv)=>execFileSync(process.execPath,[script,cmd,root,file('state'),...argv],{stdio:'pipe',encoding:'utf8'});
   const input=save('base.json',{capacity:{verified:3,evidence:['platform:list_agents']}});
   function write(id,list,edits){
     const state={list,model:pack.model,...(list==='inFlight'?{handle:'agent:'+id}:{})};
     const text=['[工作包] id='+id+'；依賴：無','[狀態] '+JSON.stringify(state),'[工作區]','path: '+root+'（同區）','base: '+pack.commit,'worktree: case','[可修改範圍]',edits,'[共用資源] 無','[驗證規格] '+JSON.stringify(pack.instructions)].join('\n');
     fs.writeFileSync(file('state/wp/'+id+'.md'),text);
   }
   write('A','inFlight','無');write('B','ready','src/a.js');
   const args=['--base',input,'--revision','p1'];
   dispatch('from-wp',...args);
   assert.throws(()=>dispatch('mark','B',JSON.stringify({list:'inFlight',handle:'agent:B',model:pack.model}),...args),e=>/resource_conflict/.test(e.stderr));
   assert.match(fs.readFileSync(file('state/wp/B.md'),'utf8'),/ready/);
   const result=save('result.json',{status:{list:'returned',evidence:[input]},verdict:{kind:'format',reportId:'f1',missing:['findings']}});
   dispatch('collect','A',result,...args);
   const snapshot=JSON.parse(fs.readFileSync(file('dispatch.json')));
   assert.equal(snapshot.packages.inFlight[0].formatReturns.length,1);
   assert.ok(!fs.existsSync(file('acceptance-history.jsonl')));
 });
 check('proposal prefix survives validation without changing a signed draft',({config,contract})=>{
   const decision={eventId:'e',disposition:'reply',reply:'明天處理。',bases:[{kind:'proposal',sentence:'明天處理。'}],laneClose:{status:'working',todo:['fix'],evidence:'review',handoffs:[]}};
   const result=load('guard').validateDecision(config,contract,{kind:'question',id:'e'},decision);
   assert.match(result.reply,/未經 Jay/);assert.equal(decision.reply,'明天處理。');
 });
 check('a withdrawal only reaches the lane with a covering package',({root,save,snap})=>{
   save('lanes.json',{lanes:[{id:'s',run:root+'/s'}]});
   const rows=[{kind:'status',criterionId:'b',revision:'old',status:'PASS'},...snap.acceptance.items.map(i=>({kind:'status',criterionId:i.id,status:i.status,revision:'A'}))];
   fs.writeFileSync(root+'/acceptance-history.jsonl',rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
   assert.equal(audit.issues(root,snap.acceptance,snap.packages).length,0);
   snap.packages.completed.push({id:'p',acceptanceIds:['b']});
   assert.equal(audit.issues(root,snap.acceptance,snap.packages)[0].kind,'acceptance_withdrawn');
 });
 check('readonly readers coexist but aliases, later writes and non-dedicated workspaces are caught',({root,file,config,pack,snap})=>{
   fs.symlinkSync(root,file('alias'));
   const other={...pack,id:'v',handle:'agent:y',deliveryRole:'review',workspace:wp.fromText('path: '+file('alias')+'（唯讀）\nworktree: alias (reader)\nbase: a2c3d4e')};
   snap.packages.inFlight=[pack,other];wp.preflight(root,config,snap);
   other.editable=['src/**'];assert.throws(()=>wp.preflight(root,config,snap),/resource_conflict/);
   snap.packages.inFlight.pop();snap.packages.completed.push(other);
   assert.throws(()=>wp.preflight(root,config,snap),/測試與實作/);
   assert.throws(()=>wp.preflight(root,config,{packages:{...snap.packages,inFlight:[]}},snap),/collect/);
 });
 check('a prohibited route, missing sensitive-output instruction and a product-error stop are rejected',({config,root,snap,pack})=>{
   snap.packages.inFlight=[pack];const run=()=>wp.preflight(root,config,snap);
   pack.model='anthropic/claude-haiku-4-5';assert.throws(run,/Sonnet/);
   pack.model='claude-sonnet';pack.instructions.protectSensitive=false;assert.throws(run,/敏感/);
   pack.instructions.protectSensitive=true;pack.instructions.stops.push({kind:'failed',when:'any error'});assert.throws(run,/停止/);
   const cmd="sed -i '' 's/a/b/g' .codex/long-task/x/result.json";
   assert.ok(wp.bookkeeping(cmd));assert.ok(!wp.bookkeeping(cmd+' src/app.js'));
   assert.ok(wp.bookkeeping('.claude/long-task/y/state.json'));assert.ok(!wp.bookkeeping('src/state.json'));
 });
 check('signed work plan separates failed, blocked, wrong target, generated data and current integration',({pack,root})=>{
   const cases=['normal','boundary','error','mutation'].map((kind,i)=>({id:String(i),input:{n:i},kind,target:'f',steps:[{operation:'run',expected:'ok',next:'end'}],forbidden:'store',...(i===2?{reject:'invalid'}:{}),requiresIntegration:i===3}));
   const plan={cases,author:pack.handle,blind:true};
   assert.throws(()=>verify.freeze(root,pack,{...plan,blind:false}));
   const {id,at}=verify.freeze(root,pack,plan);
   const results=cases.map(c=>({id:c.id,calls:1,target:'f',inputSource:'real',steps:[{operation:'run',actual:'ok',next:'end'}],effects:[],evidence:'receipt',rejectedBecause:c.reject}));
   const receipt={planId:id,startedAt:at,before:pack.commit,after:pack.commit,results,ran:4};
   assert.throws(()=>verify.receive(root,pack,{...receipt,after:'different'}),/版本/);
   assert.throws(()=>verify.receive(root,pack,{...receipt,ran:1}),/實跑/);
   const failed=structuredClone(receipt);
   Object.assign(failed.results[0],{defect:'wrong output',failed:true});
   failed.results[1]={id:'1',blocked:'blocked',reason:'resource busy',breakpoint:'read'};failed.ran=3;
   failed.results[2].rejectedBecause='unrelated';failed.results[3].inputSource='generated';
   const first=verify.receive(root,pack,failed);assert.equal(first.defects.length,1);assert.equal(first.pending.length,3);
   assert.ok(!verify.eligible(root,{...pack,testRun:first}));
   assert.throws(()=>verify.receive(root,pack,receipt),/不得改寫/);
   const next=verify.freeze(root,pack,{...plan,resumeOf:id,impact:'fixed upstream and boundary'});
   const testRun=verify.receive(root,pack,{...receipt,planId:next.id,startedAt:next.at});
   assert.ok(verify.eligible(root,{...pack,testRun}));
 });
 check('a fresh package can resume the same scope without losing a failed case or rerunning unrelated ones',({pack,root})=>{
   pack.acceptanceIds=['a'];
   const cases=['normal','boundary','error','mutation'].map(kind=>({id:kind,input:0,kind,target:'execute',steps:[{operation:'read',expected:'ok',next:'end'}],forbidden:'write'}));
   const plan={author:pack.handle,blind:true,cases},first=verify.freeze(root,pack,plan);
   const results=cases.map(c=>({id:c.id,inputSource:'real',target:c.target,calls:1,steps:[{operation:'read',actual:'ok',next:'end'}],evidence:'log',effects:[]}));
   results[0].calls=0;
   verify.receive(root,pack,{planId:first.id,startedAt:first.at,before:pack.commit,after:pack.commit,ran:4,results});
   const next={...pack,id:'retest',commit:'a2c3d5e'},retry={...plan,resumeOf:first.id,impact:'corrected target',cases:cases.slice(0,1)};
   assert.throws(()=>verify.freeze(root,{...next,acceptanceIds:['b']},retry),/影響範圍/);
   assert.throws(()=>verify.freeze(root,pack,{...retry,cases:cases.slice(1)}),/斷點/);
   assert.ok(verify.freeze(root,next,retry).id);
 });
 check('an integration attachment cannot certify an unexercised target or a previous commit',({pack,root,contract,config,save,snap})=>{
   pack.acceptanceIds=['a'];contract.criteria[0].verificationPlan={requiresIntegration:true};
   const cases=['normal','boundary','error','mutation'].map(kind=>({id:kind,input:0,kind,target:'execute',steps:[{operation:'read',expected:'ok',next:'end'}],forbidden:'write',requiresIntegration:true}));
   const plan={author:pack.handle,blind:true,cases},frozen=verify.freeze(root,pack,plan);
   const results=cases.map(c=>({id:c.id,inputSource:'generated',target:c.target,calls:1,steps:[{operation:'read',actual:'ok',next:'end'}],evidence:'log',effects:[]}));
   const manifest={source:{commit:pack.commit},files:[{path:'file'}],review:{packageCriteria:{w:['a']},evidence:{a:['file']},integrationProof:{a:{commit:pack.commit,inputSource:'real',upstream:'a',effects:'ok',file:'file'}}}};
   const submit=()=>review.realTests(root,config,contract,manifest,['a']);
   const record=sealed=>{pack.testRun=verify.receive(root,pack,{planId:sealed.id,startedAt:sealed.at,before:pack.commit,after:pack.commit,ran:4,results:structuredClone(results)});snap.packages.completed=[pack];save('dispatch.json',snap);};
   results[0].calls=0;record(frozen);
   assert.throws(submit,/未驗|缺當版/);
   results[0].calls=1;record(verify.freeze(root,pack,{...plan,resumeOf:frozen.id,impact:'fixed target'}));
   submit();
   for(const r of results)r.inputSource='real';
   record(verify.freeze(root,pack,{...plan,resumeOf:frozen.id,impact:'live'}));delete manifest.review.integrationProof;submit();
   manifest.source.commit='a2c3d5e';assert.throws(submit,/缺當版/);
 });
 check('a format fix stays with the author and cannot increment quality or hide an unresolved finding',({pack,root,config})=>{
   delete pack.deliveryRole;
   const result={input:{verdict:{kind:'format',missing:['section5'],reportId:'r'}},updates:[],state:{}};
   wp.receive(root,config,pack,result);assert.equal(result.state.list,'inFlight');
   wp.receive(root,config,result.state,result);assert.equal(result.state.formatReturns.length,1);
   const receipt={input:{verdict:{kind:'adopt'},findings:[{observation:'still running'}]},state:{},updates:[]};
   assert.throws(()=>wp.receive(root,config,pack,receipt),/主線補/);
   Object.assign(receipt.input.findings[0],{action:'supervisor',reason:'shared environment'});
   wp.receive(root,config,pack,receipt);assert.equal(receipt.state.findings[0].action,'supervisor');
 });
 check('single consultation never requires triage or integration, full consultation needs independent checks',()=>{
   const input={consultation:{mode:'single',domain:'adapter',questionId:'Q',method:'compare',counterexample:'negative',deskId:'case'}};
   const domain={body:'Q adapter result'},counter={body:'Q',counter:true},binding={expertDesk:{id:'case'}};
   consult.validate(input,[domain],'single',binding);
   assert.throws(()=>consult.validate(input,[domain,counter],'single',binding));
   input.consultation.mode='full';input.decision='result';assert.throws(()=>consult.validate(input,[domain],'full',binding));
   Object.assign(input.consultation,{recommendation:'result',assistance:'compare'});consult.validate(input,[domain,counter],'full',binding);
   assert.throws(()=>consult.validate(input,[domain,counter],'full',{expertDesk:{id:'other'}}));
 });
 check('only actual gh search commands count, including a search with zero matches',()=>{
   const row=cmd=>platform==='Codex'?{payload:{type:'function_call',call_id:'x',name:'exec_command',arguments:JSON.stringify({cmd})}}:{type:'assistant',message:{content:[{id:'x',type:'tool_use',name:'Bash',input:{command:cmd}}]}};
   for(const cmd of ['gh search repos abc','gh api search/repositories?q=test','gh api -X GET /search/code -f q=abc'])assert.equal(consult.gh(row(cmd)).call,'x');
   for(const cmd of ['echo "gh search code abc"','gh api repos/org/name','gh repo view abc'])assert.equal(consult.gh(row(cmd)),null);
 });
 check('retained hourly and wait events ride the next mandatory wake, immutable payload and restart safe',({save})=>{
   const state={},source=save('worker',{status:'running'}),hour={id:'h',kind:'progress_review',reasons:['no_event_hour']};
   assert.ok(watch.defer(state,hour));assert.ok(!watch.defer(state,{...hour,reasons:['no_event_hour','overdue']}));
   for(const kind of ['question','dispatch_review','submission','lane_ready','blocked'])assert.ok(!watch.defer(state,{...hour,kind}));
   state.waitReleased={reasons:['condition_changed'],sources:[source]};
   const wait={id:'w',kind:'progress_review',reasons:['wait_changed']};
   assert.ok(watch.defer(state,wait));save('worker',{status:'completed'});assert.ok(!watch.defer(state,wait));
   const resumed=structuredClone(state),next=Object.freeze({id:'q',kind:'question'});resumed.pending=next;
   watch.bundle(resumed);assert.equal(watch.context(resumed).deferredReviews.length,2);
   resumed.resolved={q:{event:next,decision:{disposition:'reply'}}};resumed.pending=null;watch.bundle(resumed);
   assert.equal(resumed.deferredReviews.length,0);assert.equal(resumed.resolved.q.deferredReviews.length,2);
 });
 check('empty dispatch does not mean closed, outstanding cleanup and later assignments resume, handoffs survive',({save,config,root,snap})=>{
   save('dispatch.json',snap);
   const laneClose={status:'closed',todo:['cleanup','record','transfer'],evidence:'r',handoffs:Array.from({length:8},(_,i)=>({item:'handoff'+i,to:'B',receipt:'r'+i,criterionId:i===0?'b':String(i)}))};
   const state={resolved:{q:{decision:{laneClose,disposition:'observe'},resolvedAt:new Date().toISOString()}}};
   const closed=extra=>watch.closed(root,config,state,{kind:'progress',...extra});
   assert.ok(!closed());laneClose.todo=[];assert.ok(closed());assert.equal(laneClose.handoffs.length,8);
   assert.ok(!closed({needsSupervisor:true}));assert.ok(!closed({newAssignment:true}));
   laneClose.todo=['create watcher'];assert.ok(!closed());laneClose.todo=[];
   snap.packages.ready.push({id:'next'});save('dispatch.json',snap);assert.ok(!closed());
 });
 check('judgments are visible to the responsible lane without rewriting local evidence',({root,file,snap,save,config,contract})=>{
   const other=file('lane');fs.mkdirSync(other);save('lanes.json',{lanes:[{id:'s',run:other}]});
   save('lane/binding.json',{...config,lane:{id:'s',task:root}});fs.copyFileSync(file('contract.json'),file('lane/contract.json'));
   snap.packages.completed.push({id:'p',collectedAt:new Date(Date.now()-3600000).toISOString(),acceptanceIds:['b']});
   save('dispatch.json',snap);save('lane/dispatch.json',snap);
   assert.deepEqual(audit.submissionDue(other,snap),['b']);
   const event={id:'q',kind:'submission',revision:'A'},d={packageRulings:[{id:'p',accepted:['b']}]};
   audit.adjudicate(root,event,d);audit.adjudicate(root,event,d);
   assert.deepEqual(audit.submissionDue(other,snap),[]);
   const mirror=JSON.parse(fs.readFileSync(file('lane/dispatch.json')));
   assert.equal(mirror.acceptance.items[1].status,'PENDING');assert.equal(mirror.taskAcceptance.length,1);
   audit.adjudicate(root,{...event,id:'r'},{packageRulings:[{id:'p',failed:['b']}]});
   assert.deepEqual(audit.submissionDue(other,snap),['b']);
 });
 check('sentences index the original, terms and changed premises trace to their source',({config,contract})=>{
   contract.principles=[{id:'J',quote:'原話',scope:['b']}];contract.criteria[1].premise='offline';policy.lock(contract);
   const [a]=policy.clauses(contract);assert.equal(a.sentences.map(x=>x.quote).join(''),a.requirement);
   assert.throws(()=>policy.compare(contract,{},['b']),/通則/);
   const entry={changedPremises:['offline'],principleReview:[{id:'J',result:'match',reason:'confirmed'}]};
   assert.throws(()=>policy.compare(contract,entry,['b']),/重審/);
   const sentence='明天送件。';assert.throws(()=>policy.sourced(sentence,{},contract),/來源/);
   const bases={bases:[{sentence,kind:'proposal'}]},once=policy.sourced(sentence,bases,contract);
   assert.equal(policy.sourced(once,bases,contract),once);assert.match(once,/未經 Jay/);
   assert.throws(()=>policy.decision(config,contract,{},{}),/laneClose/);
 });
 check('backlog cannot waive a core, protected or required test, and cannot close before approval',({contract,config,root})=>{
   const row={id:'b',status:'DEFERRED',evidence:['r'],backlog:{progress:'draft',why:'cosmetic',impact:'spacing',workaround:'zoom',revisit:'feedback',action:'next'}};
   const d={results:[{id:'a',status:'PASS'},row],revision:'V'};
   assert.throws(()=>policy.confirm(config,contract,d,root),/預覽/);assert.deepEqual(policy.backlog(root),[]);
   const c=contract.criteria[1];c.mainPath=true;assert.throws(()=>policy.account(config,contract,d));c.mainPath=false;
   for(const risk of ['safety','law','production','commitment']){c.protectedBy=[risk];assert.throws(()=>policy.account(config,contract,d));}
   c.protectedBy=[];c.verificationPlan={requiresIntegration:true};assert.throws(()=>policy.account(config,contract,d));
   c.verificationPlan={};assert.equal(policy.account(config,contract,d).items[0].requirement,'secondary');
 });
 check('backlog approval binds original message, proposed version and evidence, then reappears at the next opening',({save,root,config,contract})=>{
   const row={id:'b',status:'DEFERRED',evidence:['proof'],backlog:{progress:'draft',why:'cosmetic',impact:'spacing',workaround:'zoom',revisit:'feedback',action:'next'}};
   const d={eventId:'e',disposition:'accept',results:[{id:'a',status:'PASS'},row],revision:'V'};
   const book=policy.account(config,contract,d),now=new Date().toISOString(),quote='同意這份帳，確認結案';
   save('backlog-review.json',{id:book.id,proposedAt:now,eventId:'e'});
   const source=save('approval.json',{who:'Jay',at:now,text:quote,locator:'q1'});
   contract.sources=[{path:source,sha256:crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex')}];
   d.backlogApproval={bookId:book.id,confirmed:true,at:now,quote,review:'reviewed',external:{source,author:'Jay',review:'confirmed by user',locator:'q1'}};
   policy.confirm(config,contract,d,root);
   assert.throws(()=>policy.confirm(config,contract,{...d,revision:'changed'},root));
   assert.throws(()=>policy.confirm(config,contract,{...d,backlogApproval:{...d.backlogApproval,quote:'yes'}},root));
   assert.deepEqual(policy.backlog(root),[]);
   policy.archive(config,contract,d);policy.archive(config,contract,d);
   assert.equal(policy.backlog(root).length,1);
 });
 check('nonblocking citation warnings, missing file returned, repeated approach reminds without a new strike',({save})=>{
   const file=save('one.txt','original');
   assert.equal(review.citationNotes({a:[{file,section:'unknown'},{file,callId:'orig'}]},[file],['a']).a.length,2);
   assert.throws(()=>review.citationNotes({a:[{file}]},[],['a']),/補引用檔/);
   const rw=load('rework'),f={kind:'verdict',criterionId:'a',outcome:'FAIL',direction:{approach:'A',result:'X',closedBecause:'no effect'}};
   const t=rw.tally([f,f,{kind:'direction',criterionId:'a',attempt:1,direction:f.direction}]).get('a');
   assert.ok(rw.directions(t).changeRequired);assert.equal(t.failures.length,2);
 });
}
