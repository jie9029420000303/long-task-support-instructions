// Ninth-batch measurement fixes from the fourth-round review (r4_measure 1 to 3 and notes 1, 2, 4 and 6, and r4_parallel
// 19-3). Each test says what a person or the report got wrong before the fix and why that matters.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const boundTranscripts=require('./fixtures/bound-transcripts.cjs');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const at=n=>new Date(Date.now()-3600000+n*1000).toISOString();
const stamp=n=>new Date(Date.UTC(2026,11,10)+n*1000).toISOString();
const lines=file=>fs.readFileSync(file,'utf8').split('\n').filter(Boolean);
const INSTALLS=[['codex','codex/.agents'],['claude-code','claude-code/.claude']];
const scriptsOf=folder=>path.resolve(__dirname,'..',folder,'skills/long-task-supervisor/scripts');
function temp(t,name){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),name)));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
// A child process sees only this test's homes and archive, never the conversation that runs the tests.
function isolated(base,extra={}){
  const env={...process.env,HOME:base,CODEX_HOME:base,CLAUDE_CONFIG_DIR:base,LONG_TASK_TELEMETRY_DIR:path.join(base,'archive'),
    LT_CODEX_STATE_DB:path.join(base,'state_5.sqlite'),...extra};
  for(const key of ['LONG_TASK_HOME','LT_USAGE_LOG','CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID','NODE_TEST_CONTEXT'])
    if(!(key in extra))delete env[key];
  return env;
}
const node=(env,file,args)=>spawnSync(process.execPath,[file,...args],{env,encoding:'utf8',timeout:30000});
const KEYS=['LONG_TASK_TELEMETRY_DIR','LONG_TASK_HOME','LONG_TASK_TEMP_ROOT','NODE_TEST_CONTEXT','HOME'];
function withEnv(values,body){
  const saved=Object.fromEntries(KEYS.map(k=>[k,process.env[k]]));
  try{
    for(const k of KEYS){if(values[k]==null)delete process.env[k];else process.env[k]=values[k];}
    return body();
  }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
}
// A minimal task folder as supervise init leaves it. Revision 4 is measured, null is a task from before V4.
function task(dir,platform,revision=4){
  fs.mkdirSync(dir,{recursive:true});
  const contract={criteria:[{id:'A',requirement:'A',verify:'A'}]};
  fs.writeFileSync(path.join(dir,'contract.json'),JSON.stringify(contract));
  fs.writeFileSync(path.join(dir,'binding.json'),JSON.stringify({workflowVersion:revision===4?11:10,...(revision?{workflowRevision:revision}:{}),platform,
    executorId:'exec',supervisorId:'sup',allowedRoots:[path.dirname(dir)],projectRoot:'/'+path.basename(dir),createdAt:at(0),
    contractSha256:sha(JSON.stringify(contract))}));
  fs.writeFileSync(path.join(dir,'dispatch.json'),JSON.stringify({updatedAt:at(0),packages:{inFlight:[{id:'P1',acceptanceIds:['A'],startedAt:at(0)}]}}));
  return dir;
}
const row=n=>JSON.stringify({at:at(n),capacity:n,ready:[],inFlight:[],blocked:[]})+'\n';

for(const [platform,folder] of INSTALLS){
  const scripts=scriptsOf(folder);
  const hook=require(path.join(scripts,'telemetry-hook.cjs')),{report}=require(path.join(scripts,'telemetry-report.cjs'));
  const dashboard=require(path.join(scripts,'dashboard-center.cjs'));
  const telemetry=(env,command,run,args=[])=>node(env,path.join(scripts,'telemetry.cjs'),[command,'--run',run,...args]);

  // r4_measure 1. Every journal writer appends through this helper. A record appended straight onto a torn last line
  // made one line that was not JSON, and no repair of that line could pass the cleanup check.
  test(platform+': a record appended after a torn last line starts on a line of its own',t=>{
    const file=path.join(temp(t,'fix9-append-'),'journal.jsonl');
    hook.append(file,'{"n":1}\n');
    assert.equal(fs.readFileSync(file,'utf8'),'{"n":1}\n','a new journal gets the record as written');
    fs.appendFileSync(file,'{"n":');
    hook.append(file,'{"n":3}\n');
    assert.deepEqual(fs.readFileSync(file,'utf8').split('\n'),['{"n":1}','{"n":','{"n":3}',''],'the torn rest keeps a line of its own');
    hook.append(file,'{"n":4}\n');
    assert.ok(fs.readFileSync(file,'utf8').endsWith('\n{"n":3}\n{"n":4}\n'),'a complete last line gets no blank line');
  });

  // r4_measure 1 and the repairs tried in p1b. A journal written before the fix can hold the torn half of one record and
  // the whole next record on one line. The cleanup check names that line, and doing what it says (delete the half, keep
  // the record) passes with the record measured once and the repair on record. A line the measurement already counted
  // may not go missing, or the report would lose a fact without anyone noticing.
  test(platform+': a merged line is named by number, deleting its torn half passes, and deleting a counted line is refused',t=>{
    const base=temp(t,'fix9-merged-'),env=isolated(base),run=task(path.join(base,'run'),platform),journal=path.join(run,'dispatch-history.jsonl');
    boundTranscripts(platform,env,['sup','exec']);
    const ok=(command,args)=>{const r=telemetry(env,command,run,args);assert.equal(r.status,0,command+' '+r.stderr);return JSON.parse(r.stdout);};
    const refused=(command,args)=>{const r=telemetry(env,command,run,args);assert.equal(r.status,1,command+' '+r.stdout);return r.stderr;};
    const capacities=()=>ok('read').events.filter(e=>e.kind==='dispatch').map(e=>e.capacity).sort((a,b)=>a-b);
    // Rows are made once, because each row carries the time it was made.
    const [two,three,four,five]=[2,3,4,5].map(row),text=two+three.slice(0,30)+four+five;
    fs.writeFileSync(journal,text);
    assert.deepEqual(ok('collect').issues.filter(x=>x.startsWith('malformed:')),['malformed:dispatch-history.jsonl']);
    assert.deepEqual(capacities(),[2,5]);
    assert.match(refused('verify',['--before-cleanup']),
      /dispatch-history\.jsonl 第 2 行不是完整的紀錄.*只改這幾行，中斷的半行刪掉，同一行裡接在後面的完整紀錄留下來自成一行/);
    fs.writeFileSync(journal,text.slice(two.length));
    assert.match(refused('collect'),/遭截斷 dispatch-history\.jsonl，已收進量測的第 1 行被刪掉。把這些行還原後再重新採集/);
    fs.writeFileSync(journal,two+four+five);
    assert.deepEqual(ok('collect').issues.filter(x=>x.startsWith('malformed:')),[]);
    assert.deepEqual(capacities(),[2,4,5],'the kept record is measured once and no other line twice');
    assert.deepEqual(ok('read').events.filter(e=>e.kind==='source_repaired').map(e=>e.lines),[[2]],'the repair names the line it fixed');
    assert.equal(ok('verify',['--before-cleanup']).ok,true);
  });

  // r4_measure 2 and note 7. One line that was not JSON hid the whole task from the monitoring center, and the reader
  // could not tell which file or line to fix. The task now stays on screen and the warning names the file, the line and
  // the repair. A line rewritten in place is read again from the start, so the warning goes away once the line is fixed.
  test(platform+': the monitoring center keeps a task with a broken line on screen and names the file, the line and the fix',t=>{
    const base=temp(t,'fix9-center-'),root=task(path.join(base,'shown-task'),platform),history=path.join(root,'acceptance-history.jsonl');
    const verdict=n=>JSON.stringify({kind:'verdict',criterionId:'A',outcome:'FAIL',source:'executor',packageId:'P1',reason:'r'+n,at:at(n)})+'\n';
    const [one,two,three]=[1,2,3].map(verdict);
    fs.writeFileSync(history,one+two.slice(0,30)+three);
    withEnv({LONG_TASK_TELEMETRY_DIR:path.join(base,'archive'),HOME:base},()=>{
      const center=dashboard.center([root]),key='P'+sha(root).slice(0,12);
      let view=center.snapshot();
      assert.deepEqual(Object.keys(view.updated),[key],'one broken line no longer hides the task');
      assert.equal(view.warnings.length,1);
      assert.match(view.warnings[0],new RegExp('^任務 '+sha(root).slice(0,6)+' 的 acceptance-history\\.jsonl 第 2 行不是完整的紀錄，畫面略過這幾行，其餘照常顯示。只改這幾行'));
      assert.doesNotMatch(view.warnings[0],/待核實/,'the warning says what to do, never that the reader should wait');
      // Do what it says. The torn half becomes the record it was meant to be and the record after it keeps its own line.
      fs.writeFileSync(history,one+two+three);
      view=center.snapshot(view.versions);
      assert.deepEqual(view.warnings,[]);
      assert.ok(key in view.versions,'the task is still shown');
    });
  });

  // r4_measure 2. A registration that cannot be read said nothing about which task it was. The warning now gives its code
  // and file, and the unregister it suggests clears it, so the next dashboard update registers the task again.
  test(platform+': a broken registration names its code and file, and the unregister it suggests clears it',t=>{
    const base=temp(t,'fix9-registry-'),archive=path.join(base,'archive'),root=task(path.join(base,'listed-task'),platform);
    withEnv({LONG_TASK_TELEMETRY_DIR:archive,HOME:base},()=>{
      const file=path.join(archive,'dashboard-runs',sha(root)+'.json'),code=sha(root).slice(0,6);
      fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'{"root":"'+root.slice(0,12));
      const other=task(path.join(base,'other-task'),platform);dashboard.register(other);
      let view=dashboard.center().snapshot();
      assert.deepEqual(Object.keys(view.updated),['P'+sha(other).slice(0,12)],'a broken registration hides no other task');
      assert.equal(view.warnings.length,1);
      assert.ok(view.warnings[0].startsWith('監控中心登記 '+code+'（'+file+'）讀不到任務目錄，這筆登記的任務沒有顯示。'),view.warnings[0]);
      const [,command,given]=view.warnings[0].match(/執行 node (\S+) unregister (\w+) 清除這筆登記/);
      assert.equal(command,path.join(scripts,'dashboard.cjs'));assert.equal(given,code);
      const r=node(isolated(base,{LONG_TASK_TELEMETRY_DIR:archive}),command,['unregister',given]);
      assert.equal(r.status,0,r.stderr);
      assert.deepEqual(JSON.parse(r.stdout).removed.map(x=>x.code),[code]);
      assert.deepEqual(dashboard.center().snapshot().warnings,[]);
      // What the supervisor's dashboard update does for a workflowRevision 4 task.
      dashboard.register(root);
      view=dashboard.center().snapshot();
      assert.deepEqual(Object.keys(view.updated).sort(),['P'+sha(other).slice(0,12),'P'+sha(root).slice(0,12)].sort());
      assert.deepEqual(view.warnings,[]);
    });
  });

  // r4_parallel 19-3. dispatch.md lets a package be blocked for a prerequisite, an outside result, Jay himself, a busy
  // resource or a time condition, and a test package waits at a human checkpoint for authorization. Until 2026-12-18
  // user, time and human_checkpoint fell into the unknown wait, so the report could not say the wait lay outside.
  test(platform+': every blocked reason dispatch.md allows has a named class, and a reservation holds its seat',()=>{
    const kinds={U:'user',T:'time',H:'human_checkpoint',E:'external',D:'dependency',Z:'authorization',P:'paused',
      R:'resource_conflict',L:'resource_lane',S:'reserved',N:'unknown'};
    const events=[];
    const add=(n,extra)=>events.push({kind:'dispatch',at:stamp(n),id:'e'+events.length,task:'task',platform,version:'v',contract:'c',lane:'dev',
      ready:[],inFlight:[],eligible:[],free:1,...extra});
    add(0,{blocked:Object.keys(kinds),blockedKinds:kinds});
    add(5,{blocked:[]});
    const task=report({events},{until:stamp(6)}).tasks[0];
    const stages=pkg=>task.intervals.filter(s=>s.pkg===pkg).map(s=>[s.stage,s.source]);
    for(const pkg of ['U','T','H','E','D','Z','P'])assert.deepEqual(stages(pkg),[['external','e0']],pkg);
    for(const pkg of ['R','L'])assert.deepEqual(stages(pkg),[['resource','e0']],pkg);
    assert.deepEqual(stages('S'),[],'a reservation holds its seat, and its own events time it');
    assert.deepEqual(stages('N'),[['unknownWait','e0']],'a reason nobody recorded stays unknown');
  });

  // r4_measure note 1. Rounds and rework time read the same failure receipts. Before, a supervisor FAIL redone by the
  // same package showed one round with its time unknown, and a failed intake showed time with zero rounds. Rework is
  // the redo itself, from its start to its collection, the way a package carrying a failed test's defects was measured.
  test(platform+': a redo after any failure receipt counts one round and its time, from its start to its collection',()=>{
    function loop(failure,redo='P',extra={}){
      let n=0;const ev=(kind,s,f={})=>({id:'e'+(n++),task:'T',platform,kind,at:stamp(s),lane:'main',version:'v1',...f});
      const events=[ev('opened',0),ev('dispatch',10,{eligible:['P'],ready:['P'],blocked:[],free:1}),
        ev('reserved',20,{pkg:'P',attempt:'a1'}),ev('launched',25,{pkg:'P',attempt:'a1'}),ev('started',30,{pkg:'P',attempt:'a1',acceptanceIds:['A']}),
        ev('collected',100,{pkg:'P',attempt:'a1'}),...failure(ev),
        ev('reserved',300,{pkg:redo,attempt:'a2'}),ev('launched',305,{pkg:redo,attempt:'a2'}),ev('started',310,{pkg:redo,attempt:'a2',acceptanceIds:['A'],...extra}),
        ev('collected',900,{pkg:redo,attempt:'a2'}),ev('collection',910,{pkg:redo,outcome:'adopt',acceptanceIds:['A']})];
      const t=report({events,conflicts:[],issues:[]},{until:stamp(2000)}).tasks[0];
      return [t.rework.rounds,t.rework.durationMs,t.packages.find(p=>p.pkg===redo).summary.stages.rework.durationMs];
    }
    const adopted=ev=>ev('collection',110,{pkg:'P',outcome:'adopt',acceptanceIds:['A']});
    // The supervisor fails the delivery and its author redoes it in the same package.
    assert.deepEqual(loop(ev=>[adopted(ev),ev('verdict',200,{pkg:'P',outcome:'FAIL',origin:'supervisor',acceptanceIds:['A'],eventId:'r1'})]),[1,590000,590000]);
    // A failed test is fixed by another package that carries its defect.
    assert.deepEqual(loop(ev=>[adopted(ev),ev('question',150,{batch:'B1',question:'q1',acceptanceIds:['A']}),
      ev('result',200,{batch:'B1',question:'q1',outcome:'FAIL',acceptanceIds:['A'],defect:'d1',real:true})],'FIX',{defects:['d1']}),[1,590000,590000]);
    // A failed intake as collect writes it, the collection fail and its FAIL verdict row in acceptance-history.
    assert.deepEqual(loop(ev=>[ev('collection',110,{pkg:'P',outcome:'fail',acceptanceIds:['A']}),
      ev('verdict',110,{pkg:'P',outcome:'FAIL',origin:'executor',acceptanceIds:['A']})]),[1,590000,590000]);
    // A collection fail without a verdict row is no failure receipt (rework.cjs counts none), so neither number moves.
    assert.deepEqual(loop(ev=>[ev('collection',110,{pkg:'P',outcome:'fail',acceptanceIds:['A']})]),[0,null,null]);
  });

  // r4_measure note 2. When binding.json cannot be read the hook cannot tell a measured task from one before V4, and a
  // task from before V4 must not get any new file. The retry note goes to the measurement archive, and the message says
  // how to fill the measurement in once the binding reads again.
  test(platform+': an unreadable binding adds no file to the task folder and leaves the retry note in the archive',t=>{
    const base=temp(t,'fix9-binding-'),env=isolated(base),archive=env.LONG_TASK_TELEMETRY_DIR;
    for(const revision of [null,4]){
      const run=task(path.join(base,'run-'+revision),platform,revision),file=path.join(run,'binding.json'),good=fs.readFileSync(file,'utf8');
      fs.writeFileSync(file,good.slice(0,40));
      const before=fs.readdirSync(run).sort();
      const r=spawnSync(process.execPath,['-e','require(process.argv[1]).capture(process.argv[2])',path.join(scripts,'telemetry-hook.cjs'),run],
        {env,encoding:'utf8',timeout:20000});
      assert.equal(r.status,0,r.stderr);
      assert.match(r.stderr,new RegExp('binding\\.json 讀不到.*若是 workflowRevision 4 的任務，執行 node \\S+telemetry\\.cjs collect --run '+run+' 補收，舊案不用處理'));
      assert.deepEqual(fs.readdirSync(run).sort(),before,'the task folder gets no new file');
      const note=lines(path.join(archive,'telemetry-retry.jsonl')).map(l=>JSON.parse(l)).at(-1);
      assert.deepEqual([note.code,note.task],['binding',sha(run)]);
      fs.writeFileSync(file,good);
      const collect=telemetry(env,'collect',run);
      assert.equal(collect.status,0,collect.stderr);
      assert.equal(JSON.parse(collect.stdout).skipped===true,revision!==4,'only a workflowRevision 4 task has a measurement to fill in');
      assert.deepEqual(fs.readdirSync(run).sort(),before);
    }
  });

  // r4_measure note 4. The weekly report compares the last seven days with the seven before, and only 7 asks for it.
  // 0 or an empty value fell back to a plain report and 7.0 or 0x7 passed as seven, so a typo changed the report silently.
  test(platform+': --rolling-days takes 7 or nothing, and every other value is refused with the way to ask for each report',t=>{
    const events=[{kind:'opened',at:stamp(0),id:'o',task:'task',platform,version:'v',contract:'c',lane:'main'}];
    const why=/--rolling-days 收到 .+，週報固定比較近七天與前七天，只收 7。週報請用 --rolling-days 7，一般報告請省略這個參數$/;
    for(const value of [0,'0','','7.0','0x7',' 7','7 ','07','14','1','abc',-7,7.5])
      assert.throws(()=>report({events},{until:stamp(10),rollingDays:value}),why,JSON.stringify(value));
    for(const value of ['7',7])assert.equal(report({events},{until:stamp(10),rollingDays:value}).rollingDays,7);
    assert.equal(report({events},{until:stamp(10)}).rollingDays,null);
    const base=temp(t,'fix9-rolling-'),env=isolated(base),run=task(path.join(base,'run'),platform);
    assert.equal(telemetry(env,'collect',run).status,0);
    const refused=telemetry(env,'report',run,['--rolling-days','0']);
    assert.equal(refused.status,1);assert.match(refused.stderr.split('\n')[0],why);
    const weekly=telemetry(env,'report',run,['--rolling-days','7']);
    assert.equal(weekly.status,0,weekly.stderr);assert.equal(JSON.parse(weekly.stdout).rollingDays,7);
  });
  // r4_measure note 6. A resume stopped after it recorded the pause and before it removed PAUSED.json left both files.
  // Resuming again wrote a second record of the same pause with another resume time, which the measurement kept as a
  // conflict that blocked cleanup for good, and the report still read the task as paused. Resuming again now finishes
  // the first resume.
  function resumeAgain(t,revision){
    const base=temp(t,'fix9-resume-'),run=path.join(base,'run'),file=name=>path.join(run,name);
    const put=(name,value)=>fs.writeFileSync(file(name),JSON.stringify(value));
    const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID(),now=new Date().toISOString();
    // Each log is named the way its platform names a conversation's transcript, so the measurement finds it (group 24).
    const log=file('sessions/2026/12/18/'+(platform==='codex'?'rollout-':'')+supervisorId+'.jsonl');
    fs.mkdirSync(path.dirname(log),{recursive:true});
    // The contract and chat rows test_v4_fresh_quote_cut.cjs uses for a pause and a resume.
    fs.writeFileSync(file('input.md'),'核對完成，同意。');
    const contract={goal:'本機驗收',authorization:'本機作業',criteria:[{id:'A',mainPath:true,requirement:'可登入',verify:'讀回帳號',source:'input.md'}],
      principles:[{id:'private',quote:'不公開',scope:['A']}],sources:[{path:file('input.md'),sha256:sha(fs.readFileSync(file('input.md')))}]};
    put('contract.json',contract);
    fs.writeFileSync(log,JSON.stringify({type:'session_meta',payload:{id:supervisorId}})+'\n');
    put('binding.json',{platform,workflowVersion:revision===4?11:10,...(revision?{workflowRevision:revision}:{}),supervisorId,supervisorLog:log,executorId,
      executorLog:file(executorId+'.jsonl'),projectRoot:run,allowedRoots:[run],contractSha256:sha(JSON.stringify(contract)),createdAt:now});
    fs.writeFileSync(file(executorId+'.jsonl'),'');
    boundTranscripts(platform,isolated(base),[supervisorId,executorId]);
    put('daemon-state.json',{phase:'idle',seen:[],messages:[],resolved:{}});
    put('pending-decisions.json',{schema:1,items:[]});
    const say=value=>fs.appendFileSync(log,JSON.stringify({timestamp:now,...value})+'\n');
    let turns=0,n=0;
    const chat=platform==='codex'?{
      turn(){const turn_id='t'+(++turns);say({type:'event_msg',payload:{type:'task_started',thread_id:supervisorId,turn_id,
        turn_attribution:{turn_id,turn_trigger:'composer',initiating_agent_path:null,parent_turn_id:null,root_turn_id:turn_id}}});},
      say(text){const turn_id='t'+turns,id='msg_'+(++n);
        say({type:'response_item',payload:{type:'message',id,role:'user',content:[{type:'input_text',text}],
          internal_chat_message_metadata_passthrough:{turn_id,content_item_kinds:['user.text'],content_item_metadata:[{provenance:{type:'user'}}]}},
          metadata:{retained_source:{id:{message_id:id,turn_id,role:'user'},complete:true},client_authored:false,user_input_order:n,history_sequence:n}});
        say({type:'event_msg',payload:{type:'item_completed',thread_id:supervisorId,turn_id,item:{type:'UserMessage',id:'item_'+n,content:[{type:'text',text}],client_id:'client-'+n}}});},
    }:{
      turn(){if(turns++)say({type:'assistant',sessionId:supervisorId,isSidechain:false,message:{role:'assistant',stop_reason:'end_turn',content:[{type:'text',text:'好'}]}});},
      say(text){say({type:'user',sessionId:supervisorId,isSidechain:false,userType:'external',origin:{kind:'human'},message:{role:'user',content:text}});},
    };
    const env=isolated(base,{CODEX_HOME:run,CLAUDE_CONFIG_DIR:run,CODEX_THREAD_ID:supervisorId,CLAUDE_SESSION_ID:supervisorId});
    const supervise=(command,quote)=>{const r=node(env,path.join(scripts,'supervise.cjs'),[command,run,quote]);assert.equal(r.status,0,command+' '+r.stderr);return JSON.parse(r.stdout);};
    chat.turn();chat.say('先暫停整個任務');supervise('pause','先暫停整個任務');
    // The first resume stopped right after its record, which is written as resume writes it.
    const paused=JSON.parse(fs.readFileSync(file('PAUSED.json'),'utf8')),journal=file('pause-history.jsonl');
    fs.appendFileSync(journal,JSON.stringify({...paused,resumedAt:new Date().toISOString(),resumeQuote:'恢復工作'})+'\n');
    const first=fs.readFileSync(journal,'utf8'),folder=fs.readdirSync(run).sort();
    chat.turn();chat.say('恢復工作');
    assert.equal(supervise('resume','恢復工作').resumed,true);
    assert.ok(!fs.existsSync(file('PAUSED.json')),'the switch is cleared');
    assert.equal(fs.readFileSync(journal,'utf8'),first,'the pause keeps its one record');
    return {base,run,folder};
  }
  test(platform+': resuming again after an interrupted resume keeps one pause record, passes the cleanup check and reads as running',t=>{
    const {base,run}=resumeAgain(t,4),archive=isolated(base);
    const verify=node(archive,path.join(scripts,'telemetry.cjs'),['verify','--run',run,'--before-cleanup']);
    assert.equal(verify.status,0,verify.stderr);assert.deepEqual(JSON.parse(verify.stdout).conflicts,[]);
    const view=JSON.parse(node(archive,path.join(scripts,'telemetry.cjs'),['report','--run',run]).stdout).tasks[0];
    assert.equal(view.paused,false,'the report reads the task as running');
  });
  // /root ruled on 2026-12-18 that this fix holds for tasks from before V4 as well, where v1.33.0 wrote the second record
  // too. Such a task keeps one record of the pause the same way and is still not measured.
  test(platform+': a task from before V4 resumed again after an interrupted resume keeps one pause record and gets no measurement',t=>{
    const {base,run,folder}=resumeAgain(t,null);
    assert.deepEqual(fs.readdirSync(run).sort(),folder.filter(name=>name!=='PAUSED.json'),'only the switch is gone, and no measurement file appears');
    assert.ok(!fs.existsSync(path.join(base,'archive')),'nothing is measured');
    const verify=node(isolated(base),path.join(scripts,'telemetry.cjs'),['verify','--run',run,'--before-cleanup']);
    assert.equal(verify.status,0,verify.stderr);assert.equal(JSON.parse(verify.stdout).skipped,true);
  });
}

// r4_measure 3. The version fingerprint must change with this skill's own files only. It used to hash every file in
// Claude Code's shared agents and workflows folders, so the person's own agents made a new version, and the other
// platform's installation collecting the same task (a cleanup check, for example) made a version boundary each time the
// two took turns. Both made the report compare versions that never existed.
test('a fingerprint changes with the skill files only, and the other platform\'s installation never makes a version boundary',t=>{
  const base=temp(t,'fix9-installs-'),source=path.resolve(__dirname,'..');
  const copy=(from,to)=>fs.cpSync(path.join(source,from),path.join(base,to),{recursive:true});
  for(const name of ['long-task-supervisor','goal-orchestrator'])copy('codex/.agents/skills/'+name,'codex/.agents/skills/'+name);
  for(const name of ['skills/long-task-supervisor','skills/long-task-orchestrator','agents','workflows'])copy('claude-code/.claude/'+name,'claude/.claude/'+name);
  const installs={codex:path.join(base,'codex/.agents/skills/long-task-supervisor/scripts'),'claude-code':path.join(base,'claude/.claude/skills/long-task-supervisor/scripts')};
  const env=isolated(base);
  function tracker(platform,name){
    const run=task(path.join(base,name),platform),journal=path.join(run,'dispatch-history.jsonl');
    let n=0;
    // Each collection adds one dispatch line, so the line's event shows the version that collection recorded.
    return install=>{
      fs.appendFileSync(journal,row(++n));
      const cli=command=>{const r=node(env,path.join(installs[install],'telemetry.cjs'),[command,'--run',run]);assert.equal(r.status,0,command+' '+r.stderr);return JSON.parse(r.stdout);};
      cli('collect');
      const events=cli('read').events;
      return {versions:events.filter(e=>e.kind==='version').length,version:events.find(e=>e.kind==='dispatch'&&e.capacity===n).version??null};
    };
  }
  for(const [platform,other] of [['claude-code','codex'],['codex','claude-code']]){
    const collect=tracker(platform,'task-'+platform),own=collect(platform);
    assert.equal(own.versions,0);assert.match(own.version,/^[a-f0-9]{64}$/);
    if(platform==='claude-code'){
      fs.writeFileSync(path.join(base,'claude/.claude/agents/my-own-helper.md'),'# not part of the skill\n');
      fs.writeFileSync(path.join(base,'claude/.claude/workflows/my-flow.js'),'// not part of the skill\n');
      assert.deepEqual(collect(platform),{versions:0,version:own.version},'the person\'s own agents and workflows are no new version');
    }
    for(const install of [other,platform,other])
      assert.deepEqual(collect(install),{versions:0,version:own.version},install+' installation taking a turn makes no version boundary');
    // A change to the skill itself is a new version, seen once by both installations.
    fs.appendFileSync(platform==='claude-code'?path.join(base,'claude/.claude/agents/lt-researcher-high.md'):path.join(installs.codex,'..','SKILL.md'),'\n');
    const changed=collect(platform);
    assert.equal(changed.versions,1);assert.notEqual(changed.version,own.version);
    assert.deepEqual(collect(other),{versions:1,version:changed.version});
    // A task first collected by the other platform's installation has no version yet. Its own installation then sets one
    // without a boundary.
    const fresh=tracker(platform,'fresh-'+platform);
    assert.deepEqual(fresh(other),{versions:0,version:null});
    assert.deepEqual(fresh(platform),{versions:0,version:changed.version});
  }
  // tests/v4-integration.cjs offline installs the supervisor alone. Its tasks still get a version. A check for the
  // orchestrator folder briefly left every rehearsal event without one (2026-12-18).
  for(const [platform,folder] of INSTALLS){
    const solo=path.join(base,'solo-'+platform,'long-task-supervisor');
    fs.cpSync(path.join(source,folder,'skills/long-task-supervisor'),solo,{recursive:true});
    const run=task(path.join(base,'solo-task-'+platform),platform);
    fs.writeFileSync(path.join(run,'dispatch-history.jsonl'),row(1));
    const cli=command=>{const r=node(env,path.join(solo,'scripts','telemetry.cjs'),[command,'--run',run]);assert.equal(r.status,0,command+' '+r.stderr);return JSON.parse(r.stdout);};
    cli('collect');
    assert.match(cli('read').events.find(e=>e.kind==='dispatch').version??'',/^[a-f0-9]{64}$/,platform+' installed without its orchestrator');
  }
});
