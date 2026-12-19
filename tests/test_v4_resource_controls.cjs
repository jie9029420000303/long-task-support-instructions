const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const json=v=>JSON.stringify(v)+'\n';
const work=t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lt-resources-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  for(const dir of ['run','state/wp','state/evidence','shared','other'])fs.mkdirSync(path.join(root,dir),{recursive:true});
  fs.writeFileSync(root+'/log.jsonl','');
  fs.writeFileSync(root+'/state/state.md','## 工作包\n');
  fs.symlinkSync(root+'/state/evidence',root+'/alias');
  return root;
};
const binding={workflowVersion:11,workflowRevision:4,executorId:'worker',supervisorId:'supervisor',dispatchAudit:{enabled:true,snapshot:'dispatch.json'}};
for(const [platform,base,executor] of [['codex','codex/.agents','goal-orchestrator'],['claude-code','claude-code/.claude','long-task-orchestrator']]){
  const scripts=path.resolve(__dirname,'../'+base+'/skills/long-task-supervisor/scripts');
  const wp=require(scripts+'/work-package.cjs'),audit=require(scripts+'/dispatch-audit.cjs');
  const scope=path.resolve(scripts,'../../'+executor+'/scripts/scope-overlap.py');
  const claims=key=>[{key,kind:'browser'}];
  // The standalone gate reads a package as a work-package .md file; the ready report reads it from dispatch.json.
  const gate=(root,a,b)=>{
    const file=(name,p)=>{
      const target=root+'/state/wp/'+name+'.md';
      fs.writeFileSync(target,'[工作區]\npath: '+p.workspace.path+'\nworktree: '+p.workspace.worktree+'\nbase: a0b1c2d\n[可修改範圍]\n'+
        ((p.editable||[]).join('\n')||'無')+'\n[共用資源]\n'+((p.exclusiveResources||[]).map(c=>c.key).join('\n')||'無')+'\n');
      return target;
    };
    const result=spawnSync('python3',[scope,file('a',a),file('b',b)],{timeout:15000,encoding:'utf8'});
    return result.status;
  };
  const readyGroups=(list,cfg={workflowRevision:4})=>audit.derive({schemaVersion:1,executorId:'x',planningRevision:'a',activity:'working',
    capacity:{verified:9,evidence:['test']},packages:{ready:list,inFlight:[],returned:[],blocked:[],completed:[],recurringRework:[]}},cfg)
    .find(x=>x.kind==='ready_capacity').detail.exclusiveConflictGroups;
  test(platform+' #005 readers writing separate evidence, aliases and actual workspace writes',t=>{
    const root=work(t),folder=root+'/state/evidence';
    const row=target=>({workspace:{path:root+'/shared',worktree:'same',base:'a0b1c2d'},editable:[target]});
    const a=row(folder+'/a/result.json'),b=row(folder+'/b/result.json');
    assert.equal(wp.conflict(a,b),null);
    fs.mkdirSync(root+'/other/sidecar/wp',{recursive:true});
    fs.writeFileSync(root+'/other/sidecar/state.md','## 工作包');
    assert.equal(wp.bookkeeping(root+'/other/evidence/collect.json',null,root+'/other/sidecar/wp'),true);
    assert.equal(wp.bookkeeping(root+'/other/evidence/collect.json',null,root+'/state/wp'),false);
    assert.equal(wp.bookkeeping(root+'/other/evidence/code.js',null,root+'/other/sidecar/wp'),false);
    for(const target of ['src/file.ts',root+'/alias/a',folder+'/a/result.json','../shared/app.py'])
      assert.ok(wp.conflict(a,row(target)),target);
    assert.ok(wp.conflict(a,{...b,readable:[root+'/alias/a/result.json']}));
    const sameOutput={...row('無'),outputPaths:[root+'/alias/a/result.json']};
    assert.ok(wp.conflict(a,sameOutput));
    assert.ok(wp.conflict(sameOutput,sameOutput));
    assert.equal(wp.conflict(sameOutput,b),null);
    assert.ok(wp.conflict(a,{...b,exclusiveResources:[{kind:'worktree',key:'工作區:same'}]}));
    const make=(name,target,resource='無')=>{
      const file=root+'/state/wp/'+name+'.md';
      fs.writeFileSync(file,'[工作區]\npath: '+root+'/shared\nworktree: same\nbase: a0b1c2d\n[可修改範圍]\n'+target+'\n[共用資源]\n'+resource+'\n');
      return file;
    };
    const gate=(target,x,y)=>spawnSync('python3',[scope,make('a',a.editable[0],x),make('b',target,y)],{timeout:15000,encoding:'utf8'}).status;
    assert.equal(gate(b.editable[0]),0);
    assert.equal(gate(root+'/alias/a'),1);
    assert.equal(gate('app.py'),1);
    assert.equal(gate('無','browser:qa','瀏覽器:qa'),1);
    assert.equal(gate('無','browser:qa','瀏覽器:qa2'),0);
    assert.equal(gate('無','依賴：a'),2);
  });
  test(platform+' #005 an exclusive worktree covers its subfolders, links to it and readers inside it',t=>{
    const root=work(t),claimed=root+'/shared';
    fs.mkdirSync(claimed+'/sub');fs.mkdirSync(root+'/shared2');fs.symlinkSync(claimed,root+'/link');
    const owner={workspace:{path:claimed,worktree:'owner',base:'a0b1c2d'},editable:[],exclusiveResources:[{key:'工作區:'+root+'/link',kind:'worktree'}]};
    const other=(dir,extra={})=>({workspace:{path:dir,worktree:path.basename(dir),base:'a0b1c2d'},editable:[],...extra});
    for(const dir of [claimed,claimed+'/sub',root+'/link/sub'])assert.equal(wp.conflict(owner,other(dir)),'worktree:'+claimed,dir);
    assert.ok(wp.conflict(other(root+'/other',{readable:[root+'/link/sub/data.json']}),owner),'a reader of a file inside the claim');
    assert.ok(wp.conflict(owner,other(root+'/other',{exclusiveResources:[{key:'worktree:'+claimed+'/sub',kind:'worktree'}]})),'a narrower claim inside it');
    for(const dir of [root+'/other',root+'/shared2'])assert.equal(wp.conflict(owner,other(dir)),null,dir);
    assert.equal(wp.conflictWith(other(claimed+'/sub'),[owner]),'worktree:'+claimed);
  });
  // The standalone gate (scope-overlap.py) and the ready-package groups must judge an exclusive worktree the way
  // work-package.conflict does; each used to compare the claim as a plain string and missed subfolders and links.
  test(platform+' #005 the standalone gate and the ready-package groups judge an exclusive worktree like work-package',t=>{
    const root=work(t),claimed=root+'/shared';
    fs.mkdirSync(claimed+'/sub');fs.mkdirSync(root+'/shared2');fs.mkdirSync(root+'/owner');fs.symlinkSync(claimed,root+'/link');
    // The owner works elsewhere, so only its claim on the linked folder can make another package collide.
    const owner={workspace:{path:root+'/owner',worktree:'owner',base:'a0b1c2d'},editable:[],exclusiveResources:[{key:'工作區:'+root+'/link',kind:'worktree'}]};
    const other=(dir,extra={})=>({workspace:{path:dir,worktree:'b',base:'a0b1c2d'},editable:[],exclusiveResources:[],...extra});
    const file=(name,p)=>{
      const target=root+'/state/wp/'+name+'.md';
      fs.writeFileSync(target,'[工作區]\npath: '+p.workspace.path+'\nworktree: '+p.workspace.worktree+'\nbase: a0b1c2d\n[可修改範圍]\n'+
        (p.editable.join('\n')||'無')+'\n[共用資源]\n'+(p.exclusiveResources.map(c=>c.key).join('\n')||'無')+'\n');
      return target;
    };
    const claim=key=>({exclusiveResources:[{key,kind:'worktree'}]});
    for(const [b,expected] of [[other(claimed),1],[other(claimed+'/sub'),1],[other(root+'/link/sub'),1],[other(root),1],
      [other(root+'/other',{editable:[claimed+'/sub/x.py']}),1],[other(root+'/other',claim('工作區:'+claimed+'/sub')),1],
      [other(root+'/other',claim('工作區:'+root)),1],[other(root+'/shared2'),0],[other(root+'/other'),0]]){
      const gate=spawnSync('python3',[scope,file('owner',owner),file('b',b)],{timeout:15000,encoding:'utf8'});
      const label=b.workspace.path+' '+JSON.stringify(b.editable)+' '+JSON.stringify(b.exclusiveResources);
      assert.equal(gate.status,expected,label+'\n'+gate.stdout);
      assert.equal(Boolean(wp.conflict(owner,b)),Boolean(expected),'work-package: '+label);
    }
    const ready=(id,key)=>({id,independent:true,safe:true,dependencies:[],exclusiveResources:[{key,kind:'worktree'}],evidence:['plan:'+id]});
    const groups=list=>audit.derive({schemaVersion:1,executorId:'x',planningRevision:'a',activity:'working',capacity:{verified:9,evidence:['test']},
      packages:{ready:list,inFlight:[],returned:[],blocked:[],completed:[],recurringRework:[]}},{workflowRevision:4})
      .find(x=>x.kind==='ready_capacity').detail.exclusiveConflictGroups;
    assert.deepEqual(groups([ready('A','工作區:'+root+'/link'),ready('B','worktree:'+claimed+'/sub'),ready('C','worktree:'+root+'/shared2')]),
      [{resource:'worktree:'+claimed,packages:['A','B']}],'a link to the claim and a subfolder of it share one group');
    assert.deepEqual(groups([ready('B','worktree:'+claimed+'/x'),ready('C','worktree:'+claimed+'/y'),ready('A','worktree:'+claimed)]),
      [{resource:'worktree:'+claimed,packages:['A','B','C']}],'the outer claim names the group');
    assert.deepEqual(groups([ready('B','worktree:'+claimed+'/x'),ready('C','worktree:'+claimed+'/y')]),[],'sibling folders do not overlap');
  });
  test(platform+' #008 one wait per browser instance until release, including restart',t=>{
    const root=work(t),run=root+'/run',state={},cfg={...binding,executorLog:root+'/log.jsonl',allowedRoots:[root],platform};
    fs.writeFileSync(run+'/binding.json',json(cfg));
    const scan=key=>{
      const packages={ready:[],completed:[],returned:[],inFlight:[],blocked:key?[{id:'H10R',kind:'resource_conflict',exclusiveResources:claims(key),evidence:['owner']}]:[]};
      fs.writeFileSync(run+'/dispatch.json',json({schemaVersion:1,executorId:cfg.executorId,activity:'waiting',planningRevision:'a',capacity:{verified:1,evidence:['test']},packages}));
      const result=audit.inspect(run,cfg,state);
      assert.ok(!result.issues.find(x=>x.kind==='snapshot_invalid'),JSON.stringify(result.issues));
      const notices=result.newIssues.filter(x=>x.kind==='resource_conflict');
      audit.markAnnounced(state,{dispatchIssueKeys:notices.map(x=>x.key)});
      Object.assign(state,JSON.parse(json(state)));
      return notices;
    };
    const first=scan('瀏覽器:Q1');assert.equal(first.length,1);
    assert.equal(scan('browser:Q1').length,0);
    assert.equal(scan('browser:Q2').length,1);
    scan(null);
    assert.notEqual(scan('browser:Q1')[0].occurrence,first[0].occurrence);
    assert.ok(wp.conflict({exclusiveResources:claims('瀏覽器:Q1')},{exclusiveResources:claims('browser:Q1')}));
  });
  test(platform+' #018 capacities are counted in aggregate, including mixed exclusive and shared reservations',()=>{
    const resources=[{key:'host:qa',slots:2}];
    const item=key=>({uses:[{key,units:1}]});
    const a=item('主機:qa'),b=item('host:qa');
    assert.equal(wp.conflictWith(a,[b],resources),null);
    assert.equal(wp.conflictWith(a,[a,b],resources),'test_environment:qa');
    assert.equal(wp.conflictWith(a,[{exclusiveResources:[{key:'env:qa',kind:'test_environment'}]}],resources),'test_environment:qa');
    assert.throws(()=>wp.validateResources({capacity:{resources},packages:{ready:[{...a,exclusiveResources:[{key:'host:qa',kind:'test_environment'}]}],blocked:[],inFlight:[]}}),/獨占/);
    // A package asking for more units than the resource has can never run. Registration names the field and both
    // numbers, so the mainline is not left waiting on a "resource in use" that no release will ever free.
    assert.throws(()=>wp.validateResources({capacity:{resources},packages:{ready:[{id:'Q',uses:[{key:'主機:qa',units:3}]}],blocked:[],inFlight:[]}}),
      /Q uses test_environment:qa 的 units 3 大於 capacity.resources 的 slots 2/);
    const pace=require(scripts+'/pace.cjs'),announced={};
    const snapshot={capacity:{resources},packages:{inFlight:[a],ready:[{...b,independent:true,safe:true,id:'Q'}]}};
    const scan=()=>pace.resourceNotices(snapshot,announced,key=>announced[key]?false:(announced[key]=true));
    assert.equal(scan()[0].used,1);
    resources[0].key='主機:qa';
    assert.deepEqual(scan(),[]);
    snapshot.packages.inFlight.push(item('host:qa'));
    assert.deepEqual(scan(),[]);
    snapshot.packages.inFlight.pop();
    assert.equal(scan().length,1);
  });
  test(platform+' #018 dispatch reads separate dependency, exclusive and capacity fields before writing',t=>{
    const root=work(t),run=root+'/run',cfg={...binding,executorLog:root+'/log.jsonl',platform,allowedRoots:[root]};
    fs.writeFileSync(run+'/binding.json',json(cfg));
    fs.writeFileSync(root+'/base.json',json({capacity:{verified:2,evidence:['machine'],resources:[{key:'host:qa',slots:2}]}}));
    const env={...process.env,CODEX_THREAD_ID:cfg.executorId,CODEX_SESSION_ID:cfg.executorId,CLAUDE_SESSION_ID:cfg.executorId,HOME:root,CODEX_HOME:root,CLAUDE_CONFIG_DIR:root,LONG_TASK_HOME:root};
    const apply=(decl,uses=[])=>{
      fs.writeFileSync(root+'/state/wp/a.md','[工作包] id=a；依賴：b\n[狀態] '+json({list:'ready',uses})+'[共用資源]\n'+decl+'\n');
      return spawnSync(process.execPath,[scripts+'/dispatch.cjs','from-wp',run,root+'/state','--base',root+'/base.json'],{env,encoding:'utf8',timeout:30000});
    };
    assert.match(apply('主機:qa\n依賴：b、c').stderr,/依賴/);
    assert.match(apply('主機:qa',[{key:'env:qa',units:1}]).stderr,/獨占/);
    assert.match(apply('無',[{key:'env:missing',units:1}]).stderr,/capacity.resources/);
    assert.match(apply('無',[{key:'主機:qa',units:3}]).stderr,/units 3 大於 capacity.resources 的 slots 2/);
    assert.equal(fs.existsSync(run+'/dispatch.json'),false);
    const good=apply('瀏覽器:QA',[{key:'主機:qa',units:1}]);
    assert.equal(good.status,0,good.stderr);
    const [pack]=JSON.parse(fs.readFileSync(run+'/dispatch.json')).packages.ready;
    assert.deepEqual(pack.dependencies,['b']);assert.deepEqual(pack.exclusiveResources,claims('browser:QA'));
  });
  // On a case-insensitive disk (the macOS default) Repo and repo are one folder. work-package kept the caller's spelling
  // while scope-overlap.py lowercased every path, so the two gates disagreed, and a claim or a write spelled in another
  // case missed the package it had to stop. Every check now reaches one verdict; on a case-sensitive disk the shared
  // rule can only add a conflict, never hide one.
  test(platform+' #F2 one folder or worktree name spelled in another case is one resource in every check',t=>{
    const root=work(t);
    for(const dir of ['Repo/sub','ev/Out','owner'])fs.mkdirSync(root+'/'+dir,{recursive:true});
    const pack=(dir,{editable=[],claims=[],name='b'}={})=>({workspace:{path:dir,worktree:name,base:'a0b1c2d'},editable,
      exclusiveResources:claims.map(key=>({key,kind:'worktree'}))});
    const owner=extra=>pack(root+'/owner',{name:'a',...extra});
    for(const [label,a,b] of [
      ['a claim and a reader inside it',owner({claims:['工作區:'+root+'/Repo']}),pack(root+'/repo/sub')],
      ['two claims',owner({claims:['工作區:'+root+'/Repo']}),pack(root+'/other',{claims:['worktree:'+root+'/repo']})],
      ['a claimed worktree name',owner({claims:['工作區:Same']}),pack(root+'/other',{name:'same'})],
      ['one file outside both workspaces',owner({editable:[root+'/ev/Out/x.json']}),pack(root+'/other',{editable:[root+'/ev/out/x.json']})],
      ['a folder not created yet',owner({editable:[root+'/New/a.txt']}),pack(root+'/other',{editable:[root+'/new/a.txt']})]]){
      assert.ok(wp.conflict(a,b)&&wp.conflict(b,a),'work-package: '+label);
      assert.equal(gate(root,a,b),1,'scope-overlap: '+label);
    }
    const ready=(id,key)=>({id,independent:true,safe:true,dependencies:[],exclusiveResources:[{key,kind:'worktree'}],evidence:['plan:'+id]});
    assert.deepEqual(readyGroups([ready('A','工作區:'+root+'/Repo'),ready('B','worktree:'+root+'/repo/sub')]).map(g=>g.packages),[['A','B']]);
    // The mainline's edit of a run file spelled in another case is bookkeeping wherever the disk treats it as that file.
    assert.equal(wp.bookkeeping(root+'/RUN/state.json',root+'/run',null),fs.existsSync(root+'/RUN'));
  });
  // The ready report lists the packages the dispatch gate keeps apart, so the supervisor never plans a batch that
  // reserve or mark then refuses. It used to group explicit exclusive claims only, and reported two writers of one
  // workspace, a reader inside an exclusive workspace and packages chained through one table as free to run together.
  test(platform+' #F3 ready packages share a group whenever the dispatch gate keeps them apart',t=>{
    const root=work(t);
    for(const dir of ['repo','iso1','iso2','iso3'])fs.mkdirSync(root+'/'+dir);
    const ready=(id,dir,{editable=[],claims=[]}={})=>({id,independent:true,safe:true,dependencies:[],evidence:['plan:'+id],
      workspace:{path:root+'/'+dir,worktree:dir,base:'a0b1c2d'},editable,exclusiveResources:claims.map(key=>({key,kind:'worktree'}))});
    for(const [label,list,expected] of [
      ['two writers of one file in one workspace',[ready('A','repo',{editable:['src/x.ts']}),ready('B','repo',{editable:['src/x.ts']})],
        [{resource:'worktree:'+root+'/repo',packages:['A','B']}]],
      ['a reader inside an exclusive workspace',[ready('A','repo',{claims:['工作區:'+root+'/repo']}),ready('B','repo')],
        [{resource:'worktree:'+root+'/repo',packages:['A','B']}]],
      ['three packages chained through two tables',[ready('A','iso1',{editable:['表:orders']}),ready('B','iso2',{editable:['表:orders','表:payments']}),
        ready('C','iso3',{editable:['表:payments']})],[{resource:'database:orders',packages:['A','B','C']}]],
      ['isolated worktrees editing their own copy',[ready('A','iso1',{editable:['src/x.ts']}),ready('B','iso2',{editable:['src/x.ts']})],[]]]){
      // Neighbours in a group are pairs the dispatch gate itself refuses; A and C of the chain meet only through B.
      for(const [i,a] of list.entries())if(list[i+1])
        assert.equal(Boolean(wp.conflict(a,list[i+1])),expected.length>0,label+' '+a.id+'/'+list[i+1].id);
      if(list.length===3)assert.equal(wp.conflict(list[0],list[2]),null,'A and C meet only through B');
      assert.deepEqual(readyGroups(list),expected,label);
      assert.deepEqual(readyGroups(list,{}),expected,'an older run without workflowRevision: '+label);
    }
  });
  // A table, data set or account named in [可修改範圍] is one resource in every workspace: two isolated worktrees that
  // both migrate 表:orders still meet in the database. work-package read the tag as a file inside each worktree and let
  // them run together while scope-overlap.py stopped them; a package editing only a table also wrote no workspace file.
  test(platform+' #F4 a table, data set or account in the editable scope is one resource across workspaces',t=>{
    const root=work(t);
    for(const dir of ['iso1','iso2','repo'])fs.mkdirSync(root+'/'+dir);
    const pack=(dir,editable,name=dir)=>({workspace:{path:root+'/'+dir,worktree:name,base:'a0b1c2d'},editable,exclusiveResources:[]});
    for(const [left,right,expected] of [[['表:orders'],['表:orders'],'database:orders'],[['資料：fixtures-v2'],['資料：fixtures-v2'],'database:fixtures-v2'],
      [['帳號:qa-admin'],['帳號:qa-admin'],'account:qa-admin'],[['表:orders'],['表:payments'],null]]){
      const a=pack('iso1',left),b=pack('iso2',right);
      assert.equal(wp.conflict(a,b),expected,left+' / '+right);
      assert.equal(gate(root,a,b),expected?1:0,'scope-overlap '+left+' / '+right);
    }
    const table=pack('repo',['表:orders'],'w'),reader=pack('repo',[],'w');
    assert.equal(wp.conflict(table,reader),null,'a table edit shares the workspace with a reader');
    assert.equal(gate(root,table,reader),0);
    assert.ok(wp.conflict(table,pack('repo',['src/a.ts'],'w')),'a workspace writer still excludes it');
  });
  // One kind has a Chinese and an English name, and SPEC counts them as one kind. The tags in [可修改範圍] skipped the alias
  // table that [共用資源] uses, so a package migrating 表:orders and another migrating table:orders ran together on one
  // table (r4 R4MQ-1). Both gates now read every kind name through that one table, and different tables still run together.
  test(platform+' #R4MQ-1 the Chinese and English names of a table, data set or account are one resource in both gates',t=>{
    const root=work(t);
    for(const dir of ['iso1','iso2'])fs.mkdirSync(root+'/'+dir);
    const pack=(dir,editable)=>({workspace:{path:root+'/'+dir,worktree:dir,base:'a0b1c2d'},editable,exclusiveResources:[]});
    for(const [left,right,expected] of [['表:orders','table:orders','database:orders'],['帳號:ceo','account:ceo','account:ceo'],
      ['資料：fixtures','data:fixtures','database:fixtures'],['TABLE:orders','表:orders','database:orders'],['表:orders','table:users',null]]){
      const a=pack('iso1',[left]),b=pack('iso2',[right]);
      assert.equal(wp.conflict(a,b),expected,left+' / '+right);
      assert.equal(wp.conflict(b,a),expected,right+' / '+left);
      assert.equal(gate(root,a,b),expected?1:0,'scope-overlap '+left+' / '+right);
    }
    // A claim in [共用資源] reads the same table, so one name means one resource wherever it is written.
    assert.deepEqual(wp.resourceClaims(['表:orders','table:orders','data:orders']),[{key:'database:orders',kind:'database'}]);
    // The ready report names the group with the key the dispatch gate refuses the pair with.
    const ready=(id,dir,editable)=>({id,independent:true,safe:true,dependencies:[],evidence:['plan:'+id],...pack(dir,editable)});
    assert.deepEqual(readyGroups([ready('A','iso1',['表:orders']),ready('B','iso2',['table:orders'])]),[{resource:'database:orders',packages:['A','B']}]);
  });
  // One resource takes one key in every section (/root ruling on r4 R4MQ-1). A package migrating 表:orders and another
  // holding DB:orders exclusively still ran together, because both gates compared the tables of [可修改範圍] only with
  // other tables. Such a table is a write declaration now and meets any claim or write of the same resource, in older and
  // V4 runs alike. A shared slot (uses) stays on the capacity rules and meets only an exclusive claim.
  test(platform+' #R4MQ-1 a table edit meets an exclusive claim of the same resource whichever section names it',t=>{
    const root=work(t);
    for(const dir of ['iso1','iso2'])fs.mkdirSync(root+'/'+dir);
    const pack=(dir,editable,claims=[])=>({workspace:{path:root+'/'+dir,worktree:dir,base:'a0b1c2d'},editable,
      exclusiveResources:claims.map(key=>({key,kind:'other'}))});
    for(const [edit,claim,expected] of [['表:orders','DB:orders','database:orders'],['data:fixtures','資料庫:fixtures','database:fixtures'],
      ['帳號:ceo','account:ceo','account:ceo'],['table:orders','資料:orders','database:orders'],
      ['表:orders','DB:payments',null],['帳號:orders','DB:orders',null],['帳號:ceo','瀏覽器:ceo',null]]){
      const a=pack('iso1',[edit]),b=pack('iso2',[],[claim]);
      assert.equal(wp.conflict(a,b),expected,edit+' / '+claim);
      assert.equal(wp.conflict(b,a),expected,claim+' / '+edit);
      assert.equal(gate(root,a,b),expected?1:0,'scope-overlap '+edit+' / '+claim);
      assert.equal(gate(root,b,a),expected?1:0,'scope-overlap '+claim+' / '+edit);
    }
    const ready=(id,dir,editable,claims)=>({id,independent:true,safe:true,dependencies:[],evidence:['plan:'+id],...pack(dir,editable,claims)});
    const list=[ready('A','iso1',['表:orders']),ready('B','iso2',[],['DB:orders'])];
    for(const cfg of [{workflowRevision:4},{}])
      assert.deepEqual(readyGroups(list,cfg),[{resource:'database:orders',packages:['A','B']}],JSON.stringify(cfg));
    const slot={...pack('iso2',[]),uses:[{key:'database:orders',units:1}]};
    assert.equal(wp.conflict(pack('iso1',['表:orders']),slot),null,'a table edit leaves a shared slot to the capacity rules');
    assert.equal(wp.conflict(pack('iso1',[],['DB:orders']),slot),'database:orders','an exclusive claim still excludes the slot');
  });
  // An English kind name inside a longer word was read as a resource, so a package writing docs/metadata:x and another
  // editing data:x were kept apart although they share nothing. An English name now needs a start of its own. A Chinese
  // name still reads after any text, so 資料表:orders stays the table orders and nothing is missed.
  test(platform+' #R4MQ-1 an English kind name inside a longer word names no table or data set',t=>{
    const root=work(t);
    for(const dir of ['iso1','iso2'])fs.mkdirSync(root+'/'+dir);
    const pack=(dir,editable)=>({workspace:{path:root+'/'+dir,worktree:dir,base:'a0b1c2d'},editable,exclusiveResources:[]});
    for(const [left,right,expected] of [['docs/metadata:x','data:x',null],['mytable:orders','表:orders',null],
      ['資料表:orders','table:orders','database:orders'],['seed data:fixtures','data:fixtures','database:fixtures']]){
      const a=pack('iso1',[left]),b=pack('iso2',[right]);
      assert.equal(wp.conflict(a,b),expected,left+' / '+right);
      assert.equal(wp.conflict(b,a),expected,right+' / '+left);
      assert.equal(gate(root,a,b),expected?1:0,'scope-overlap '+left+' / '+right);
    }
  });
  // A name in [可修改範圍] ran only over letters, digits, _, - and ., so 帳號:qa@corp.com was read as the account qa. It
  // missed another package's claim of qa@corp.com, held qa@a.com and qa@b.com as one account, and 表: orders with a space
  // after the colon named nothing (r5 R5P-2, R5P-4). Accounts are mostly written as email addresses, so the cross-check
  // failed on the commonest writing. A name now runs to the next space, list separator, bracket, quote or full stop, as
  // a claim does, and both gates give one answer in both orders. Such an item stays a resource and writes no file.
  test(platform+' #R5P-2 a name keeps its @, + and /, may follow a space, and two accounts never meet as one',t=>{
    const root=work(t);
    for(const dir of ['iso1','iso2','repo'])fs.mkdirSync(root+'/'+dir);
    const pack=(dir,editable,claims=[],name=dir)=>({workspace:{path:root+'/'+dir,worktree:name,base:'a0b1c2d'},editable,
      exclusiveResources:claims.map(key=>({key,kind:'other'}))});
    for(const [edit,other,expected] of [
      [['帳號:qa@corp.com'],{claims:['帳號:qa@corp.com']},'account:qa@corp.com'],
      [['account:qa@corp.com'],{claims:['帳號:qa@corp.com']},'account:qa@corp.com'],
      [['帳號:qa@corp.com'],{editable:['account:qa@corp.com']},'account:qa@corp.com'],
      [['表:app/orders'],{claims:['DB:app/orders']},'database:app/orders'],
      [['帳號:ops+qa'],{claims:['帳號:ops+qa']},'account:ops+qa'],
      [['表: orders'],{editable:['table:orders']},'database:orders'],
      [['表：\u3000orders'],{claims:['DB:orders']},'database:orders'],
      [['改「表:orders」的欄位'],{claims:['DB:orders']},'database:orders'],
      [['帳號:qa@corp.com。'],{claims:['帳號:qa@corp.com']},'account:qa@corp.com'],
      [['表:orders|payments'],{claims:['DB:payments']},'database:payments'],
      [['帳號:qa@a.com'],{editable:['帳號:qa@b.com']},null],
      [['帳號:qa@a.com'],{claims:['帳號:qa@b.com']},null],
      [['帳號:qa@corp.com'],{claims:['帳號:qa']},null],
      [['表:app/orders'],{claims:['DB:app/payments']},null]]){
      const a=pack('iso1',edit),b=pack('iso2',other.editable||[],other.claims||[]),label=edit+' / '+JSON.stringify(other);
      assert.equal(wp.conflict(a,b),expected,label);
      assert.equal(wp.conflict(b,a),expected,'reverse '+label);
      assert.equal(gate(root,a,b),expected?1:0,'scope-overlap '+label);
      assert.equal(gate(root,b,a),expected?1:0,'scope-overlap reverse '+label);
    }
    // The ready report groups one account under its whole name and keeps two accounts apart.
    const ready=(id,dir,editable,claims=[])=>({id,independent:true,safe:true,dependencies:[],evidence:['plan:'+id],...pack(dir,editable,claims)});
    assert.deepEqual(readyGroups([ready('A','iso1',['帳號:qa@corp.com']),ready('B','iso2',[],['帳號:qa@corp.com'])]),
      [{resource:'account:qa@corp.com',packages:['A','B']}]);
    assert.deepEqual(readyGroups([ready('A','iso1',['帳號:qa@a.com']),ready('B','iso2',['帳號:qa@b.com'])]),[]);
    // A package that only edits an account or a table writes no file, so a reader of its workspace runs beside it.
    for(const edit of ['帳號:qa@corp.com','表: orders','表:app/orders']){
      const writer=pack('repo',[edit],[],'w'),reader=pack('repo',[],[],'w');
      assert.equal(wp.conflict(writer,reader),null,edit);
      assert.equal(gate(root,writer,reader),0,'scope-overlap '+edit);
    }
  });
  // Written as an English sentence, an item ended in a full stop that stayed on the name, so "Rotate the password of
  // account:qa@corp.com." missed another package's claim of account:qa@corp.com and both could hold one exclusive account
  // at once (r6 R6P-2). A single full stop at the very end of a name now closes the sentence, in either section and in
  // both gates. A full stop inside a name, as in a domain, stays part of it, so a shorter name is still another resource.
  test(platform+' #R6P-2 a full stop that closes an English sentence is no part of the name',t=>{
    const root=work(t);
    for(const dir of ['iso1','iso2'])fs.mkdirSync(root+'/'+dir);
    const pack=(dir,editable,claims=[])=>({workspace:{path:root+'/'+dir,worktree:dir,base:'a0b1c2d'},editable,
      exclusiveResources:claims.map(key=>({key,kind:'other'}))});
    for(const [edit,other,expected] of [
      [['Rotate the password of account:qa@corp.com.'],{claims:['account:qa@corp.com']},'account:qa@corp.com'],
      [['帳號:qa@corp.com.'],{editable:['帳號:qa@corp.com']},'account:qa@corp.com'],
      [['Rebuild table:orders. Then reindex it.'],{claims:['DB:orders']},'database:orders'],
      [['帳號:qa@corp.com'],{claims:['帳號:qa@corp.com.']},'account:qa@corp.com'],
      [['表:orders|payments.'],{claims:['DB:payments']},'database:payments'],
      [['帳號:qa@corp.com'],{claims:['帳號:qa@corp']},null],
      [['表:app.orders'],{claims:['DB:app']},null],
      [['帳號:qa@corp.com.'],{claims:['帳號:qa@corp.co']},null]]){
      const a=pack('iso1',edit),b=pack('iso2',other.editable||[],other.claims||[]),label=edit+' / '+JSON.stringify(other);
      assert.equal(wp.conflict(a,b),expected,label);
      assert.equal(wp.conflict(b,a),expected,'reverse '+label);
      assert.equal(gate(root,a,b),expected?1:0,'scope-overlap '+label);
      assert.equal(gate(root,b,a),expected?1:0,'scope-overlap reverse '+label);
    }
    // The item is still a resource only, so a reader of the same workspace runs beside it.
    const writer=pack('iso1',['帳號:qa@corp.com.']),reader=pack('iso1',[]);
    assert.equal(wp.conflict(writer,reader),null);
    assert.equal(gate(root,writer,reader),0);
  });
  // src/**/*.ts used to resolve to a literal folder named "**" that no reader ever matched, so a package reading src/x.ts
  // from another workspace ran beside the writer. A pattern now covers the folder before its first wildcard, which can
  // only add a conflict. [id] stays a literal folder name, as route-based projects use it.
  test(platform+' #F8 a wildcard inside an editable path covers the folder before it',t=>{
    const root=work(t);
    for(const dir of ['repo','reader','iso1','iso2'])fs.mkdirSync(root+'/'+dir);
    const edit=editable=>({workspace:{path:root+'/repo',worktree:'repo',base:'a0b1c2d'},editable,exclusiveResources:[]});
    const read=file=>({workspace:{path:root+'/reader',worktree:'reader',base:'a0b1c2d'},editable:[],readable:[root+'/repo/'+file],exclusiveResources:[]});
    for(const [pattern,file,hit] of [['src/**/*.ts','src/x.ts',true],['src/**/*.ts','src/deep/y.ts',true],['src/**/*.ts','docs/a.md',false],
      ['src/*/index.?s','src/a/index.js',true],['app/[id]/page.tsx','app/[id]/page.tsx',true],['app/[id]/page.tsx','app/other.tsx',false]]){
      assert.equal(Boolean(wp.conflict(edit([pattern]),read(file))),hit,pattern+' / '+file);
      assert.equal(Boolean(wp.conflict(read(file),edit([pattern]))),hit,'reverse '+pattern+' / '+file);
    }
    const outside=(dir,file)=>({workspace:{path:root+'/'+dir,worktree:dir,base:'a0b1c2d'},editable:[root+'/shared/'+file],exclusiveResources:[]});
    for(const [file,hit] of [['data/x.json',true],['../docs/a.md',false]]){
      const a=outside('iso1','**/*.json'),b=outside('iso2',file);
      assert.equal(Boolean(wp.conflict(a,b)),hit,file);
      assert.equal(gate(root,a,b),hit?1:0,'scope-overlap '+file);
    }
  });
  // Mainline ruling: the stricter resource match (kind aliases, real paths, read and write scope, exclusive coverage)
  // applies to new and older runs alike. After an upgrade two packages already in flight may collide under it. Every
  // dispatch write then stops until the mainline takes one back, and the background audit wakes the supervisor once.
  test(platform+' #F1 two in-flight packages colliding after an upgrade stop writes until one is collected',t=>{
    const root=work(t),run=root+'/run',cfg={...binding,executorLog:root+'/log.jsonl',platform,allowedRoots:[root]};
    delete cfg.workflowRevision;
    fs.writeFileSync(run+'/binding.json',json(cfg));
    fs.writeFileSync(root+'/base.json',json({capacity:{verified:4,evidence:['machine']}}));
    const env={...process.env,CODEX_THREAD_ID:cfg.executorId,CODEX_SESSION_ID:cfg.executorId,CLAUDE_SESSION_ID:cfg.executorId,HOME:root,CODEX_HOME:root,CLAUDE_CONFIG_DIR:root,LONG_TASK_HOME:root};
    const cli=(...args)=>spawnSync(process.execPath,[scripts+'/dispatch.cjs',...args],{env,encoding:'utf8',timeout:30000});
    const pack=(id,claim)=>fs.writeFileSync(root+'/state/wp/'+id+'.md','[工作包] id='+id+'；依賴：無\n[狀態] '+json({list:'inFlight',handle:'main'})+'[共用資源]\n'+claim+'\n');
    pack('P1','瀏覽器:Q1');pack('P2','browser:Q2');pack('P4','無');
    const first=cli('from-wp',run,root+'/state','--base',root+'/base.json');
    assert.equal(first.status,0,first.stderr);
    // The state an older version left behind: P2 took the same browser under its other kind name.
    pack('P2','browser:Q1');
    const snapshot=JSON.parse(fs.readFileSync(run+'/dispatch.json'));
    snapshot.packages.inFlight.find(p=>p.id==='P2').exclusiveResources=claims('browser:Q1');
    fs.writeFileSync(run+'/dispatch.json',json(snapshot));
    fs.writeFileSync(root+'/other/receipt.txt','done');
    const collect=id=>cli('collect',run,root+'/state',id,(fs.writeFileSync(root+'/other/'+id+'.json',json({status:{list:'returned',resultEvidence:[root+'/other/receipt.txt']},
      verdict:{kind:'adopt',reason:'done'},findings:[]})),root+'/other/'+id+'.json'));
    assert.match(collect('P4').stderr,/resource_conflict P2 \/ P1 browser:Q1/);
    const state={},notices=()=>{
      const found=audit.inspect(run,cfg,state).newIssues.filter(x=>x.kind==='resource_conflict');
      audit.markAnnounced(state,{dispatchIssueKeys:found.map(x=>x.key)});
      Object.assign(state,JSON.parse(json(state)));
      return found;
    };
    assert.equal(notices().length,1);
    assert.equal(notices().length,0,'the supervisor is woken once for the pair');
    const back=collect('P1');assert.equal(back.status,0,back.stderr);
    const next=collect('P4');assert.equal(next.status,0,next.stderr);
  });
}
test('Codex #006 real FileChange replaces an unresolved path; a mixed source edit remains visible',t=>{
  const root=work(t),clock=require('../codex/.agents/skills/long-task-supervisor/scripts/supervisor-clock.cjs');
  const state={executorLog:root+'/log.jsonl',executorOffset:0},cfg={...binding,executorLog:root+'/log.jsonl',executorId:'resource-test-no-session'};
  const emit=(type,payload)=>fs.appendFileSync(state.executorLog,json({timestamp:new Date().toISOString(),type,payload}));
  emit('event_msg',{type:'task_started',turn_id:'T'});
  emit('response_item',{type:'custom_tool_call',name:'exec',call_id:'call',input:'await tools.apply_patch(\x60*** Add File: $'+'{D}/collect.json\n+{}\n*** End Patch\x60)'});
  clock.readExecutor(state,cfg);
  assert.equal(state.selfWork.unresolved.length,1);
  const hits=()=>clock.selfWorkHits(state.selfWork,root+'/run',root+'/state/wp');
  assert.deepEqual(hits(),[]);
  const code=root+'/state/evidence/src/code.js';
  const event={type:'item_completed',turn_id:'T',item:{type:'FileChange',id:'native',status:'completed',changes:{
    [root+'/state/evidence/整合線準備/collect.json']:{type:'add',content:'{}'},[code]:{type:'add',content:'f()'},
    [root+'/other/collect.json']:{type:'add',content:'{}'}}}};
  emit('event_msg',event);emit('event_msg',event);clock.readExecutor(state,cfg);
  assert.equal(state.selfWork.unresolved.length,0);
  assert.deepEqual(hits().map(h=>h.item),[code,root+'/other/collect.json']);
});
test('Claude #006 native tool_result reconciles the registered file and a real source edit by call id',t=>{
  const root=work(t),state={selfWork:{turn:'T',hits:[]}};
  const observer=require('../claude-code/.claude/skills/long-task-supervisor/scripts/activity-correlation.cjs');
  const send=(type,block,toolUseResult)=>observer.observeSelfWork(state,{type,message:{content:[block]},toolUseResult},root+'/run',root+'/state/wp');
  for(const id of ['record','code','fail'])send('assistant',{type:'tool_use',name:'Write',id,input:{file_path:'collect.json',content:'{}'}});
  send('user',{type:'tool_result',tool_use_id:'record'},{filePath:root+'/state/evidence/actual.json'});
  send('user',{type:'tool_result',tool_use_id:'code'},{filePath:root+'/other/evidence/main.js'});
  send('user',{type:'tool_result',tool_use_id:'fail',is_error:true});
  assert.deepEqual(state.selfWork.hits.map(h=>h.callId),['code']);
});
// A configuration whose fields happen to read "verdict" or "status" is still configuration (intake 006-config-verdict).
const receiptOf=root=>JSON.stringify({attemptId:'a1',status:{list:'returned',resultEvidence:[root+'/other/result.log']},
  verdict:{kind:'adopt',reason:'ok'},findings:[],acceptance:[]},null,2);
const NOT_RECEIPTS=['{"rules":{"verdict":{"allow":true}},"private":false}','{"verdict":{"kind":"adopt"}}',
  '{"status":{"list":"returned"},"verdict":{"kind":"adopt"},"private":false}','{"status":{"list":"shipped"}}','{"status":{"list":"returned"},"acceptance":{}}'];
test('Codex #006 only a whole collect document is dispatch data, by patch text and by the native FileChange',t=>{
  const root=work(t),clock=require('../codex/.agents/skills/long-task-supervisor/scripts/supervisor-clock.cjs');
  const receipt=receiptOf(root),config=root+'/other/config.json',collect=root+'/other/collect.json';
  const add=(file,body)=>({type:'custom_tool_call',name:'apply_patch',input:'*** Begin Patch\n*** Add File: '+file+'\n'+body.split('\n').map(x=>'+'+x).join('\n')+'\n*** End Patch'});
  const edited=payload=>clock.selfWorkHits({hits:clock.selfWorkOf(payload)},root+'/run',root+'/state/wp').map(h=>h.item);
  assert.deepEqual(edited(add(collect,receipt)),[]);
  for(const body of NOT_RECEIPTS)assert.deepEqual(edited(add(config,body)),[config],body);
  const update={type:'custom_tool_call',name:'apply_patch',input:'*** Begin Patch\n*** Update File: '+collect+'\n@@\n-  "verdict": {"kind": "fail"}\n+  "verdict": {"kind": "adopt"}\n*** End Patch'};
  assert.deepEqual(edited(update),[collect],'an update hunk shows no whole document');
  const state={executorLog:root+'/log.jsonl',executorOffset:0},cfg={...binding,executorLog:root+'/log.jsonl',executorId:'resource-test-no-session'};
  const emit=(type,payload)=>fs.appendFileSync(state.executorLog,json({timestamp:new Date().toISOString(),type,payload}));
  emit('event_msg',{type:'task_started',turn_id:'T'});
  emit('event_msg',{type:'item_completed',turn_id:'T',item:{type:'FileChange',id:'native',status:'completed',changes:{
    [collect]:{type:'add',content:receipt},[config]:{type:'add',content:NOT_RECEIPTS[0]}}}});
  clock.readExecutor(state,cfg);
  assert.deepEqual(clock.selfWorkHits(state.selfWork,root+'/run',root+'/state/wp').map(h=>h.item),[config]);
});
test('Claude #006 only a whole collect document is dispatch data, at the call and at the native tool result',t=>{
  const root=work(t),observer=require('../claude-code/.claude/skills/long-task-supervisor/scripts/activity-correlation.cjs');
  const receipt=receiptOf(root),config=root+'/other/config.json',collect=root+'/other/collect.json';
  const call=(name,input)=>observer.selfWorkOf({type:'tool_use',name,input},root+'/run',root+'/state/wp');
  assert.equal(call('Write',{file_path:collect,content:receipt}),null);
  for(const body of NOT_RECEIPTS)assert.deepEqual(call('Write',{file_path:config,content:body}),{kind:'edit',item:config},body);
  assert.deepEqual(call('Edit',{file_path:collect,old_string:'"fail"',new_string:'"verdict": {"kind": "adopt"}'}),{kind:'edit',item:collect},
    'an edit fragment shows no whole document');
  const state={selfWork:{turn:'T',hits:[]}};
  const send=(type,block,toolUseResult)=>observer.observeSelfWork(state,{type,message:{content:[block]},toolUseResult},root+'/run',root+'/state/wp');
  for(const id of ['receipt','config'])send('assistant',{type:'tool_use',name:'Write',id,input:{file_path:'out.json',content:'{}'}});
  send('user',{type:'tool_result',tool_use_id:'receipt'},{filePath:collect,content:receipt});
  send('user',{type:'tool_result',tool_use_id:'config'},{filePath:config,content:NOT_RECEIPTS[0]});
  assert.deepEqual(state.selfWork.hits.map(h=>h.callId),['config']);
});
