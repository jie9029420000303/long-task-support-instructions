'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const repo=path.resolve(__dirname,'..');
const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8'}).trim();
const version=git('rev-parse','HEAD');
for(const [platform,location] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.join(repo,location,'skills/long-task-supervisor/scripts');
  const load=name=>require(path.join(scripts,name+'.cjs'));
  const scenario=(title,fn)=>test(platform+' '+title,t=>{
    const temp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'dispatch-v4-'))),run=path.join(temp,'run');fs.mkdirSync(run);
    t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
    const file=name=>path.join(run,name),state=file('state');
    const save=(name,obj)=>{fs.writeFileSync(file(name),typeof obj==='string'?obj:JSON.stringify(obj));return file(name);};
    fs.mkdirSync(file('state/wp'),{recursive:true});
    save('contract.json',{criteria:[{id:'a',requirement:'check',verify:'run',verificationPlan:{checkAt:'criterion',evidenceOnly:true}}]});
    const binding={platform,executorLog:save('executor.jsonl',''),workflowVersion:11,workflowRevision:4,executorId:'e',supervisorId:'s',projectRoot:repo,allowedRoots:[run,repo],
      contractSha256:crypto.createHash('sha256').update(fs.readFileSync(file('contract.json'))).digest('hex'),dispatchAudit:{enabled:true}};
    save('binding.json',binding);
    const base=save('base.json',{capacity:{verified:2,evidence:['platform:list_agents']}});
    const env={...process.env,HOME:run,CODEX_HOME:file('codex'),CLAUDE_CONFIG_DIR:file('claude'),LONG_TASK_HOME:run,LONG_TASK_TELEMETRY_DIR:path.join(temp,'archive')};
    delete env.CODEX_THREAD_ID;delete env.CODEX_SESSION_ID;delete env.CLAUDE_SESSION_ID;
    const identity=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
    env[identity]=binding.executorId;
    const cli=(cmd,...args)=>JSON.parse(execFileSync(process.execPath,[path.join(scripts,'dispatch.cjs'),cmd,...args],{encoding:'utf8',stdio:'pipe',timeout:15000,env}));
    const from=()=>cli('from-wp',run,state,'--base',base),snapshot=()=>JSON.parse(fs.readFileSync(file('dispatch.json')));
    const spec={rules:'steps',inputFormat:'json',forbidden:'writes',exceptions:'none',stops:[],protectSensitive:true,dedicated:true};
    const write=(id,body=JSON.stringify(spec),status={list:'ready'},edit='無')=>save('state/wp/'+id+'.md',[
      '[工作包] id='+id+'；依賴：無',...(status?['[狀態] '+JSON.stringify(status)]:[]),'[工作區]','path: '+repo,'worktree: test','base: '+version,
      '[可修改範圍] '+edit,'[共用資源] 無','[驗證規格] '+body].join('\n'));
    const reserve=(s)=>cli('reserve',run,state,'A',JSON.stringify({environment:'isolated',...s}));
    const rejected=(f,re)=>assert.throws(f,e=>{assert.match(String(e.stderr),re);return true;});
    fn({env,run,state,file,save,binding,base,cli,from,snapshot,spec,write,reserve,rejected});
  });
  scenario('#064 only the bound executor can create a snapshot or release a reservation',({run,env,write,save,from,file,cli,rejected})=>{
    write('A');
    const id=platform==='codex'?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
    const path=save('action-reservations.json',[{run,id:'A',executorId:env[id],attemptId:'r'}]);
    const cancel=()=>cli('cancel-reservation',run,'A','r');
    for(const owner of ['outsider',null]){
      if(owner)env[id]=owner;else delete env[id];
      rejected(from,/原主線/);rejected(cancel,/原主線/);
      assert.ok(!fs.existsSync(file('dispatch.json')));
      assert.ok(!JSON.parse(fs.readFileSync(path))[0].cancelledAt);
    }
    env[id]='e';assert.ok(cancel().cancelledAt);from();
  });
  scenario('#010/025 initialize multiple new records together, never recreate missing history',({cli,run,state,save,file,write,from,snapshot,rejected})=>{
    rejected(()=>cli('reconcile',run),/from-wp/);
    write('A',undefined,null);write('B',undefined,null);
    assert.equal(from().initialized.length,2);
    assert.deepEqual(snapshot().packages.blocked.map(x=>x.kind),['uninitialized','uninitialized']);
    cli('mark',run,state,'A','{"list":"ready"}');
    assert.deepEqual(snapshot().packages.ready.map(x=>x.id),['A']);
    write('A',undefined,null);write('B',undefined,null);
    rejected(from,/A\.md.*B\.md/);
    fs.renameSync(file('dispatch.json'),file('old.json'));
    rejected(from,/遺失/);
    save('dispatch.json','{"private":"do-not-return",');
    rejected(()=>cli('summary',run),/損毀/);
    assert.match(fs.readFileSync(file('dispatch.json'),'utf8'),/do-not-return/);
  });
  scenario('#003/004/012/022/041 generated dispatch and intake fields match precise diagnostics',({cli,spec,write,from,reserve,rejected,snapshot,file,save,binding})=>{
    const template=cli('template','test');
    assert.deepEqual(Object.keys(template.instructions).sort(),Object.keys(spec).sort());
    assert.equal(template.collect.verdict.kind,null);
    assert.deepEqual(template.collect.findings,[]);
    assert.equal(template.status.deliveryRole,'test');
    assert.equal(cli('template','review').status.deliveryRole,'review');
    const segment={id:'S',criteria:['a'],actions:[{id:'check',kind:'develop',authorization:'isolated test',commit:version,requires:[],criteria:['a'],
      scope:{inputs:[{path:file('contract.json'),sha256:binding.contractSha256}],outputs:[file('report')],environment:'isolated',workspace:repo,editable:[],exclusiveResources:[]}}]};
    load('segment-actions').fields(segment);save('segments.json',{segments:[segment]});
    function scoped(...args){
      const path=write(...args);
      segment.actions[0].scope.editable=args[3]?[args[3]]:[];
      save('segments.json',{segments:[segment]});
      fs.appendFileSync(path,'\n[區段] S\n[區段動作] check\n[驗收條目] a\n');
    }
    for(const [body,err] of [[' ',/空白/],['{bad',/語法/],['{}\n[驗證規格] {}',/重複/]]){
      scoped('A',body);rejected(from,err);
    }
    const test={purpose:'test',commit:version};
    for(const [mutations,err] of [[{rules:['must']},/rules.*陣列/],[{rules:''},/rules.*空白/],[{rules:undefined},/rules.*缺欄位/],
      [{protectSensitive:false},/protectSensitive/],[{dedicated:undefined},/dedicated/]]){
      scoped('A','\n'+JSON.stringify({...spec,...mutations},null,2));from();rejected(()=>reserve(test),err);
    }
    scoped('A',JSON.stringify(spec),undefined,'out');from();rejected(()=>reserve(test),/唯讀/);
    // Editing a table changes shared data even though no workspace file moves, so such a test package is no blind reader.
    scoped('A',JSON.stringify(spec),undefined,'表:orders');from();rejected(()=>reserve(test),/唯讀/);
    scoped('A','\n'+JSON.stringify(spec,null,2));from();
    rejected(()=>reserve({}),/purpose/);
    rejected(()=>reserve({purpose:'review'}),/commit/);
    rejected(()=>reserve({...test,deliveryRole:'review'}),/deliveryRole/);
    rejected(()=>reserve({...test,commit:'other'}),/base|指定版本/);
    rejected(()=>reserve({purpose:'fix',commit:version}),/批次/);
    assert.ok(reserve(test).attemptId);
    assert.equal(snapshot().packages.inFlight.length,0);
  });
  scenario('#016 completed intake can be submitted once with its original version, scope and evidence',({env,run,state,save,file,snapshot,write,from,cli,rejected})=>{
    const proof=save('evidence.txt','observed'),manifest=file('candidate.json');
    write('A',undefined,{list:'inFlight',handle:'main',acceptanceIds:['a']});from();
    cli('collect',run,state,'A',save('result.json',{status:{list:'completed',handle:'main',acceptanceIds:['a'],evidence:[proof]},
      commit:version,verdict:{kind:'adopt'},findings:[]}));
    const review=save('review.json',{intent:{a:'pass'},evidenceOnly:true,evidence:{a:[proof]}});
    const submit=()=>execFileSync(process.execPath,[path.join(scripts,'candidate.cjs'),run,state,'A',manifest,'--source',repo,version,'--review',review,proof],
      {encoding:'utf8',stdio:'pipe',timeout:15000,env});
    save('evidence.txt','modified');rejected(submit,/原採用交件/);
    assert.equal(snapshot().packages.completed.length,1);
    save('evidence.txt','observed');
    const event=submit();assert.equal(submit(),event);
    const [item]=snapshot().packages.returned;
    assert.equal(item.integrated,true);assert.equal(item.submission.manifest,manifest);
    // A later submission that repeats criterion a still has to cite the delivery collect adopted. An added note keeps
    // that original and goes through as a new version. An adopted file changed afterwards used to go through as well:
    // only the first submission of a completed package was compared, so the reviewer could pass evidence nobody collected.
    const resend=(name,...extra)=>execFileSync(process.execPath,[path.join(scripts,'candidate.cjs'),run,state,'A',file(name),'--source',repo,version,
      '--review',review,proof,...extra],{encoding:'utf8',stdio:'pipe',timeout:15000,env});
    resend('candidate2.json',save('notes.txt','context'));
    assert.notEqual(snapshot().packages.returned[0].submission.revision,item.submission.revision);
    save('evidence.txt','modified');
    rejected(()=>resend('candidate3.json'),/重新派工收件|原件或版本/);
    assert.equal(snapshot().packages.returned[0].submission.manifest,file('candidate2.json'));
  });
  scenario('#024 a zero-case wait preserves the sealed questions and cannot adopt results',({run,binding,spec})=>{
    const verify=load('verify-run'),wp=load('work-package');
    const p={id:'test',handle:'agent:T',deliveryRole:'test',purpose:'test',commit:version,acceptanceIds:['a'],
      instructions:{...spec,stops:[{kind:'human_checkpoint',when:'authorization missing'}]}};
    const cases=['normal','boundary','error','mutation'].map(kind=>({id:kind,kind,input:{},target:'read',forbidden:'write',
      steps:[{operation:'read',expected:'ok',next:'stop',compare:'exact'}]}));
    const plan={cases,author:p.handle,commit:p.commit,blind:true},sealed=verify.freeze(run,p,plan);
    const result={updates:[],state:{list:'blocked',kind:'human_checkpoint'},input:{verdict:{kind:'waiting',reason:'authorization missing'},findings:[],
      testRun:{planId:sealed.id,before:p.commit,after:p.commit,ran:0,results:cases.map(c=>({id:c.id,blocked:'human_checkpoint',reason:'authorization missing',breakpoint:'read'}))}}};
    assert.throws(()=>wp.receive(run,binding,p,{...result,updates:[{status:'PASS',id:'a'}]}),/不得採認/);
    wp.receive(run,binding,p,result);
    assert.equal(result.state.testRun.ran,0);
    assert.equal(verify.eligible(run,{...p,...result.state},{criterionId:'a'}),false);
    assert.ok(verify.freeze(run,{...p,...result.state},{...plan,resumeOf:sealed.id,impact:'permissions restored'}).id);
  });
  scenario('#023 returned.resultEvidence must be a non-empty list of strings',({write,from,rejected})=>{
    for(const value of [undefined,'bad',[],[null]]){
      write('A',undefined,{list:'returned',resultEvidence:value});
      rejected(from,/returned\.resultEvidence.*非空字串陣列/);
    }
  });
  scenario('#039 uniquely resolve a short Git ID at collect, rejecting the wrong candidate',({binding,run,state,save,write,from,cli,rejected,snapshot})=>{
    delete binding.workflowRevision;save('binding.json',binding);
    write('A',undefined,{list:'inFlight',handle:'agent:r',deliveryRole:'review',commit:version});
    from();
    const collect=commit=>cli('collect',run,state,'A',save('result.json',{status:{list:'returned',resultEvidence:['report']},
      verdict:{kind:'adopt'},findings:[],commit}));
    // A refusal names the commit to copy and what to do when the delivery is another version, instead of the two
    // lengths it used to print (r6 R6I-1).
    rejected(()=>collect('0000000'),new RegExp('結果檔寫的 0000000 在任務 repo .+ 找不到。交回的若是登記的提交，結果檔的 commit 照抄 '+version));
    rejected(()=>collect('f'.repeat(40)),new RegExp('結果檔寫的 '+'f'.repeat(40)+' 在任務 repo .+ 找不到.*要重新派工或重新收件'));
    collect(git('rev-parse','--short=10','HEAD'));
    assert.equal(snapshot().packages.returned[0].commit,version);
  });
  scenario('#041 withdrawal and reconciliation preserve evidence without charging an external failure',({run,state,cli,write,save,binding,from,rejected})=>{
    write('A');write('B');from();
    for(const id of ['A','B']){
      const change=s=>cli('mark',run,state,id,JSON.stringify(s));
      rejected(()=>change({list:'archived'}),/reason/);
      change({list:'archived',reason:'entered wrong role'});
    }
    const wp=load('work-package'),rw=load('rework');
    const p={handle:'agent:r',id:'C',acceptanceIds:['a']},verdict={kind:'registration',reason:'wrong version registered'};
    const result={input:{verdict},state:{list:'returned'},updates:[]};
    assert.throws(()=>wp.receive(run,binding,p,result),/resultEvidence/);
    result.state.resultEvidence=[save('receipt.txt','observed')];
    wp.receive(run,binding,p,result);
    assert.equal(result.state.registration.handle,p.handle);
    assert.equal(rw.verdictRows(run,binding,{id:p.id,before:p,verdict})[0].kind,'registration');
    assert.equal(rw.verdictRows(run,binding,{id:p.id,before:p,verdict:{...verdict,kind:'external'}})[0].kind,'external');
  });
}

