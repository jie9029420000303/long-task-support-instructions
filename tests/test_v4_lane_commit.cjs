'use strict';
// R6I-13: the commit a lane registers on a cross-lane record (a handoff, a minimal reproduction, a fix) is stored as the
// full commit in a new task (acceptance-audit entryCommit), so the lane notice shows one spelling and later steps and
// receipts copy it. A step or receipt that does not match is refused exactly as before, and the refusal now says whether
// the receiving lane, the files, the criterion or the version changed, with both values and the commit to copy.
// Every case runs through the real entry, supervise.cjs cross-lane, on both platforms.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const read=p=>JSON.parse(fs.readFileSync(p));
const write=(p,x)=>{fs.writeFileSync(p,typeof x==='string'?x:JSON.stringify(x));return p;};
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const empty=()=>({inFlight:[],blocked:[],completed:[],ready:[],returned:[]});
for(const side of ['codex/.agents','claude-code/.claude']){
  const scripts=path.resolve(__dirname,'..',side,'skills/long-task-supervisor/scripts'),codex=side.startsWith('codex');
  const schedule=require(path.join(scripts,'lane-schedule.cjs'));
  function fixture(t,{legacy=false}={}){
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v4-lane-commit-')));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const file=(name,data)=>write(path.join(root,name),data);
    const repo=path.join(root,'repo');fs.mkdirSync(repo);
    const git=(...args)=>execFileSync('git',['-C',repo,'-c','user.name=t','-c','user.email=t@example.com',...args],{encoding:'utf8'}).trim();
    git('init','-q');
    const commits=['candidate','fix','merged'].map(m=>{git('commit','-q','--allow-empty','-m',m);return git('rev-parse','HEAD');});
    const source=file('requirements','Local delivery');
    const table=['HOST','READ','DOC'].map(id=>({id,criteria:[id],dependsOn:[],...(['HOST','READ'].includes(id)?{lane:id}:{})}));
    const contract=file('contract.json',{goal:'Deliver verified inputs',authorization:'local only',sources:[{path:source,sha256:sha(source)}],
      criteria:table.map(({id})=>({id,requirement:'verify '+id,source,verify:'read exact file'}))});
    const binding={executorId:'integration',executorLog:file('executor.jsonl',{}),platform:codex?'codex':'claude-code',projectRoot:repo,supervisorId:'boss',
      supervisorDesktopId:'desktop-boss',allowedRoots:[root],contractSha256:sha(contract),...(legacy?{}:{workflowRevision:4,workflowVersion:11})};
    file('binding.json',binding);file('segments.json',{segments:table});
    const snapshot={activity:'waiting',packages:empty(),capacity:{verified:3}};
    file('dispatch.json',snapshot);file('daemon-state.json',{phase:'watching'});
    const lines=table.filter(s=>s.lane).map(({id})=>{
      const run=path.join(root,'lanes',id),executorId='executor-'+id;
      fs.mkdirSync(run,{recursive:true});fs.copyFileSync(contract,path.join(run,'contract.json'));
      write(path.join(run,'binding.json'),{...binding,executorId,lane:{id,task:root,integratorId:binding.executorId}});
      write(path.join(run,'daemon-state.json'),{phase:'watching'});write(path.join(run,'dispatch.json'),snapshot);
      return {run,id,executorId,executorDesktopId:'desktop-'+id};
    });
    file('lanes.json',{limit:3,lanes:lines,confirmations:[]});
    function call(run,args,err,actor=read(path.join(run,'binding.json')).executorId){
      const result=spawnSync(process.execPath,[path.join(scripts,'supervise.cjs'),'cross-lane',run,file('request.json',args)],{
        cwd:root,encoding:'utf8',timeout:15000,env:{HOME:root,PATH:process.env.PATH,TMPDIR:os.tmpdir(),CODEX_HOME:root,CLAUDE_CONFIG_DIR:root,CODEX_THREAD_ID:actor,CLAUDE_SESSION_ID:actor}});
      if(err){assert.notEqual(result.status,0,'unexpected success: '+result.stdout);assert.match(result.stderr,err);return result.stderr;}
      assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);
    }
    return {root,file,commits,call,host:lines[0].run,reader:lines[1].run};
  }
  const handoff=(file,commit,criterionId='HOST',name='api')=>({operation:'handoff',owner:'READ',criterionId,commit,evidence:[file(name,name+' body')],reason:'Verify interface'});

  test(side+' R6I-13 a handoff registered with an abbreviation is stored, shown and checked as the full commit',t=>{
    // The receiving lane copies the commit its notice shows. Kept as the 12 characters typed, the same handoff sent again
    // with the full commit became a second record, and a step copying one spelling was refused against the other.
    const {file,commits:[candidate],call,root,reader}=fixture(t);
    const row=call(root,handoff(file,candidate.slice(0,12)));
    assert.equal(row.commit,candidate);
    assert.equal(call(root,handoff(file,candidate)).key,row.key,'the same handoff in the full spelling is the same record');
    assert.ok(schedule.messages(root,[]).find(m=>m.id==='READ').prompt.includes('候選 '+candidate));
    const step=(operation,commit)=>({operation,key:row.key,commit,evidence:[file(operation+commit.length,operation)]});
    const refused=call(reader,step('receive',candidate.slice(0,12)),/版本不符/);
    assert.ok(refused.includes('交接紀錄的 commit 是 '+candidate)&&refused.includes('這次寫的是 '+candidate.slice(0,12))&&refused.includes('照抄 '+candidate),refused);
    assert.ok(!/原件已變|收件線/.test(refused),'only the version changed, so only the version is named: '+refused);
    assert.equal(call(reader,step('receive',candidate)).state,'received');
  });

  test(side+' R6I-13 an abbreviation the task repo does not have is refused when the handoff is registered',t=>{
    // Stored as typed, a mistyped commit surfaced only later, as a version mismatch no lane could settle by copying it.
    const {file,call,root}=fixture(t);
    const refused=call(root,handoff(file,'deadbeef'),/找不到/);
    assert.match(refused,/跨線交接：commit 寫的 deadbeef/);assert.match(refused,/照抄它的完整提交重新登記/);
  });

  test(side+' R6I-13 an old task keeps the commit as written, as v1.33.0 did',t=>{
    // The resolution applies to new tasks only; an old task's record and the steps that copy it stay as they were.
    const {file,commits:[candidate],call,root,reader}=fixture(t,{legacy:true});
    const short=candidate.slice(0,7),row=call(root,handoff(file,short));
    assert.equal(row.commit,short);
    assert.equal(call(reader,{operation:'receive',key:row.key,commit:short,evidence:[file('receive','receive')]}).state,'received');
  });

  test(side+' R6I-13 a refused handoff step names what changed: the files, the receiving lane, the version',t=>{
    // Each has its own next step: changed files go back to the supervisor for a new handoff with replaces, a lane gone
    // needs another lane, a spelling is fixed by copying the stored commit. One sentence naming all four left the lane guessing.
    const {file,commits:[candidate],call,root,reader}=fixture(t);
    const row=call(root,handoff(file,candidate));
    file('api','changed body');
    const changed=call(reader,{operation:'receive',key:row.key,commit:candidate,evidence:[file('r1','r1')]},/原件已變/);
    assert.ok(changed.includes(path.join(root,'api'))&&changed.includes('replaces: '+row.key)&&!changed.includes('版本不符'),changed);
    assert.match(call(reader,{operation:'receive',key:row.key,commit:candidate.slice(0,10),evidence:[file('r2','r2')]},/原件已變/),/版本不符/);
    const second=call(root,handoff(file,candidate,'DOC','doc'));
    const reg=read(path.join(root,'lanes.json'));write(path.join(root,'lanes.json'),{...reg,lanes:reg.lanes.filter(l=>l.id!=='READ')});
    const gone=call(reader,{operation:'receive',key:second.key,commit:candidate,evidence:[file('r3','r3')]},/收件線 READ 已不在/);
    assert.ok(!gone.includes('版本不符')&&!gone.includes('原件已變'),gone);
  });

  test(side+' R6I-13 a cross-lane failure keeps its candidate and fix as full commits, and a refused receipt says what to copy',t=>{
    // The regression receipt copies the fix commit from the record. Kept as typed, the record and the receipt held two
    // spellings of one fix, the same failure reported twice became two items, and the refusal named neither value.
    const {file,commits:[candidate,fix,merged],call,root,host}=fixture(t);
    const report={operation:'report',criterionId:'HOST',commit:candidate.slice(0,10),premise:'shared fixtures',input:'A',expected:'4/4',actual:'0/4',
      mergeDiff:'fixtures',affected:['HOST'],evidence:[file('failed','0/4')]};
    const row=call(root,report);
    assert.equal(row.commit,candidate);assert.equal(row.owner,'HOST');
    assert.equal(call(root,{...report,commit:candidate,evidence:[file('failed2','0/4 again')]}).key,row.key,'the same failure in the full spelling is the same item');
    assert.equal(call(host,{operation:'fix',key:row.key,commit:fix.slice(0,9),reason:'fix fixtures',evidence:[file('fix','changed fixtures')]}).fixCommit,fix);
    const close=(name,commit,changes={})=>{
      const raw=file('raw-'+name,'A 4/4 '+name),receipt=file('receipt-'+name,{input:'A',expected:'4/4',outcome:'PASS',commit:merged,fixCommit:fix,criterionId:'HOST',
        environment:'real-test',affected:['HOST'],evidence:[raw],...changes});
      return {operation:'close',key:row.key,input:'A',commit,mergeDiff:'merged fix',reason:'integrated run',evidence:[raw],regression:receipt};
    };
    const old=call(root,close('old',candidate),/原失敗候選/);
    assert.ok(old.includes('原失敗候選 '+candidate)&&old.includes('修正提交是 '+fix),old);
    const typed=call(root,close('typed',merged,{fixCommit:fix.slice(0,9)}),/修正提交不符/);
    assert.ok(typed.includes('回執的 fixCommit 是 '+fix.slice(0,9))&&typed.includes('照抄 '+fix),typed);
    const other=call(root,close('other',merged,{commit:merged.slice(0,12)}),/版本不符/);
    assert.ok(other.includes('回執的 commit 是 '+merged.slice(0,12))&&other.includes('這次 close 寫的是 '+merged)&&!other.includes('修正提交不符'),other);
    assert.equal(call(root,close('good',merged)).state,'closed');
  });
  // A failure reported on the candidate and fixed on another commit, for the close steps below.
  function failure(fx,inputs=['A']){
    const {file,commits:[candidate,fix,merged],call,root,host}=fx;
    let row;for(const input of inputs)row=call(root,{operation:'report',criterionId:'HOST',commit:candidate,premise:'shared fixtures',input,expected:'4/4',actual:'0/4',
      mergeDiff:'fixtures',affected:['HOST'],evidence:[file('failed-'+input,input+' 0/4')]});
    call(host,{operation:'fix',key:row.key,commit:fix,reason:'fix fixtures',evidence:[file('fix','changed fixtures')]});
    const close=(name,input,commit,changes={})=>{
      const raw=file('raw-'+name,input+' 4/4 '+name),receipt=file('receipt-'+name,{input,expected:'4/4',outcome:'PASS',commit:merged,fixCommit:fix,criterionId:'HOST',
        environment:'real-test',affected:['HOST'],evidence:[raw],...changes});
      return {operation:'close',key:row.key,input,commit,mergeDiff:'merged fix',reason:'integrated run',evidence:[raw],regression:receipt};
    };
    return {row,close,candidate,merged};
  }

  test(side+' R6I-13 closing on an abbreviation of the failing candidate is refused like the full commit',t=>{
    // The check exists so a pass on the commit that failed is never taken as the fix verified. Compared as text, the same
    // candidate written short with a receipt to match passed as another commit and closed the item.
    const fx=fixture(t),{close,candidate}=failure(fx),short=candidate.slice(0,12);
    const refused=fx.call(fx.root,close('short','A',short,{commit:short}),/原失敗候選/);
    assert.ok(refused.includes('這次寫的 commit '+short)&&refused.includes('原失敗候選 '+candidate),refused);
  });

  test(side+' R6I-13 cases closed on one commit in two spellings close the item; another commit still leaves it open',t=>{
    // Each case's receipt may spell the integrated commit its own way. Compared as text, the item stayed waiting for the
    // integration lane with no message, though every case had passed on that commit.
    const fx=fixture(t),{close,merged}=failure(fx,['A','B']),short=merged.slice(0,12);
    assert.equal(fx.call(fx.root,close('a','A',merged)).state,'integrate');
    assert.equal(fx.call(fx.root,close('b','B',short,{input:'B',commit:short})).state,'closed');
    const other=fixture(t),open=failure(other,['A','B']),fix=other.commits[1];
    assert.equal(other.call(other.root,open.close('a','A',open.merged)).state,'integrate');
    assert.equal(other.call(other.root,open.close('b','B',fix,{input:'B',commit:fix})).state,'integrate','a case passed on another commit keeps the item open');
  });
}
