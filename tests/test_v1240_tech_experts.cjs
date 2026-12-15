// v1.24.0 (Jay 2026-11-30, 技術專家架構 D25-D38). Each test pins why the behaviour matters to the run:
// - research asks the technical experts first, so its registration takes the experts' records as its evidence; the
//   research subagent did not search itself and was refused before. A record counts only when it is in the experts'
//   folder, was written for this failure, holds its answer and reached the research subagent (no borrowed records);
// - research without confidence asks again, two more rounds at most, then the criterion waits for the supervisor;
// - the 5th failure and the 2nd outside cause in a row wait for the supervisor, who registers a decision only with its
//   own whole-case consultation of the experts; workspace E's I23 failed nine times and the supervisor never decided
//   its technical route before Jay ruled on the 6th;
// - two outside causes in a row after a supervisor decision go to Jay (第 22 題 A), whose ruling starts only that count.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {researchTranscript,countercheckFixture}=require('./fixtures/research-transcript.cjs');
const CODEX=path.resolve(__dirname,'../codex/.agents/skills/long-task-supervisor/scripts');
const CLAUDE=path.resolve(__dirname,'../claude-code/.claude/skills/long-task-supervisor/scripts');
delete process.env.CODEX_THREAD_ID;delete process.env.CODEX_SESSION_ID;delete process.env.CLAUDE_SESSION_ID;
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const URL_A='https://github.com/example/ocr/issues/42',URL_B='https://docs.example.org/tiles#batch';
function setEnv(values){
  const old=Object.fromEntries(Object.keys(values).map(key=>[key,process.env[key]]));
  for(const [key,value] of Object.entries(values))if(value===undefined)delete process.env[key];else process.env[key]=value;
  return ()=>{for(const [key,value] of Object.entries(old))if(value===undefined)delete process.env[key];else process.env[key]=value;};
}
function fixture(t,platform,scripts,{failures=2}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'v1240-'));
  const qa=path.join(root,'技術專家','問答紀錄','2026-11');fs.mkdirSync(qa,{recursive:true});
  const restore=setEnv({LONG_TASK_QA_ROOT:path.dirname(qa)});
  t.after(()=>{restore();fs.rmSync(root,{recursive:true,force:true});});
  const p=name=>path.join(root,name);
  fs.writeFileSync(p('source'),'Isolated contract');fs.writeFileSync(p('executor-prompt.txt'),'Isolated executor');
  save(p('contract.json'),{goal:'fixture',authorization:'test only',sources:[{path:p('source'),sha256:sha(p('source'))}],
    criteria:[{id:'C1',requirement:'tiles finish in time',source:'source:1',verify:'timed run'}]});
  save(p('binding.json'),{platform,supervisorId:'supervisor-chat',executorId:'executor-chat',projectRoot:root,allowedRoots:[root],
    contractSha256:sha(p('contract.json')),promptSha256:sha(p('executor-prompt.txt')),dispatchAudit:{enabled:true,snapshot:'dispatch.json'}});
  save(p('dispatch.json'),{schemaVersion:1,executorId:'executor-chat',packages:{ready:[{id:'P9'}],inFlight:[],returned:[],blocked:[],completed:[],recurringRework:[]}});
  save(p('daemon-state.json'),{phase:'watching',pending:null,inflight:null});
  const failedAt=Date.now()-5000;
  const fail=(id,offset=0)=>fs.appendFileSync(p('acceptance-history.jsonl'),JSON.stringify({kind:'verdict',criterionId:'C1',outcome:'FAIL',source:'executor',packageId:id,reason:'too slow',at:new Date(failedAt+offset).toISOString()})+'\n');
  for(let n=1;n<=failures;n++)fail('P'+n,n);
  const record=(name,text)=>{const file=path.join(qa,name);fs.writeFileSync(file,text);return file;};
  const answer=(...urls)=>'# 2026-11-30 AI應用技術 讀單\n\n- 呼叫方：工區E，研究子代理，執行面\n\n## 提問包原文\n\n問題\n\n## 回答全文\n\nGitHub 現成做法：沒找到，搜尋詞 fixture，差距在本案設定。\n結論：分批讀\n'+urls.map((url,i)=>(i+1)+'.〔已查證・B〕（'+url+'，查證 2026-11-30）').join('\n')+'\n';
  const base={criterionId:'C1',directCauses:['P1 too slow','P2 too slow'],commonCause:'tiles run one by one',excluded:'machine load excluded',
    environment:'Mac Studio, local run',software:'node 22, ocr 3.1',workPackage:'P9',confidence:'high',sources:[{url:URL_A},{url:URL_B}],
    candidates:[{approach:'batch tiles',conditions:'ocr 3.1 or later',risks:'more memory',sources:[URL_A,URL_B]}],selected:'batch tiles',selectionReason:'fits the version in use'};
  const register=value=>{save(p('research.json'),value);
    return spawnSync(process.execPath,[path.join(scripts,'rework.cjs'),'research',root,p('research.json')],{encoding:'utf8',timeout:15000,env:{...process.env}});};
  const history=()=>fs.readFileSync(p('acceptance-history.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  const binding=()=>JSON.parse(fs.readFileSync(p('binding.json'),'utf8'));
  return {root,p,qa,base,register,history,record,answer,fail,binding};
}
for(const [platform,scripts] of [['codex',CODEX],['claude',CLAUDE]]){
  const rework=require(path.join(scripts,'rework.cjs'));
  const as=chat=>fn=>{const restore=setEnv({CODEX_THREAD_ID:chat,CODEX_SESSION_ID:chat,CLAUDE_SESSION_ID:chat});try{return fn();}finally{restore();}};
  const asSupervisor=as('supervisor-chat'),asExecutor=as('executor-chat');
  const status=f=>rework.status(f.root).find(row=>row.criterionId==='C1');

  test(platform+': research that asked the experts registers with their records and needs no search of its own',t=>{
    const f=fixture(t,platform,scripts);
    const file=f.record('2026-11-30_AI應用技術_讀單分批.md',f.answer(URL_A,URL_B));
    const counter=countercheckFixture(t,f.root,path.dirname(f.qa));
    const researchAgent=researchTranscript({t,root:f.root,scripts,steps:[{text:'專家回答：分批讀。問答紀錄：'+file+' '+counter.countercheck.record}]});
    assert.match(f.register({...f.base,researchAgent,qaRecords:[file]}).stderr,/countercheck/);
    const r=f.register({...f.base,...counter,researchAgent,qaRecords:[file,...counter.qaRecords]});
    assert.equal(r.status,0,r.stderr);
    const row=f.history().find(item=>item.kind==='reset');
    assert.deepEqual(row.sources.map(item=>item.qaRecord),[file,file],'each source is traced to the record that names it');
    assert.deepEqual([row.confidence,row.innerRounds,row.searches.length],[undefined,0,0]);
    assert.match(JSON.parse(r.stdout).next,/驗證小實驗/);
  });

  test(platform+': a record that is outside the experts folder, still being answered, never reached the research or misses a source is refused',t=>{
    const f=fixture(t,platform,scripts);
    const good=f.record('2026-11-30_AI應用技術_讀單分批.md',f.answer(URL_A,URL_B));
    const busy=f.record('2026-11-30_infra_讀單.md','# x\n\n## 回答全文\n\n作答中\n');
    const outside=path.join(f.root,'問答紀錄外.md');fs.writeFileSync(outside,f.answer(URL_A,URL_B));
    const partial=f.record('2026-11-30_程式語言與框架_讀單.md',f.answer(URL_A));
    const researchAgent=researchTranscript({t,root:f.root,scripts,steps:[{text:'紀錄：'+busy+' '+outside+' '+partial}]});
    let r=f.register({...f.base,researchAgent,qaRecords:[good]});
    assert.equal(r.status,1);assert.match(r.stderr,/沒有出現在研究子代理/,'a record the research never received is borrowed');
    r=f.register({...f.base,researchAgent,qaRecords:[busy]});
    assert.equal(r.status,1);assert.match(r.stderr,/作答中/);
    r=f.register({...f.base,researchAgent,qaRecords:[outside]});
    assert.equal(r.status,1);assert.match(r.stderr,/底下/);
    r=f.register({...f.base,researchAgent,qaRecords:[partial]});
    assert.equal(r.status,1);assert.match(r.stderr,/沒有出現在問答紀錄裡/);assert.match(r.stderr,/docs\.example\.org/);
    const old=Date.now()/1000-3600;fs.utimesSync(partial,old,old);
    r=f.register({...f.base,researchAgent,qaRecords:[partial],sources:[{url:URL_A}],candidates:[{...f.base.candidates[0],sources:[URL_A]}]});
    assert.equal(r.status,1);assert.match(r.stderr,/早於/,'a record written before this failure answers an earlier question');
  });

  test(platform+': a confirming experiment that failed sends the same failure back to the experts once more',t=>{
    const f=fixture(t,platform,scripts);
    const file=f.record('2026-11-30_AI應用技術_讀單分批.md',f.answer(URL_A,URL_B));
    const counter=countercheckFixture(t,f.root,path.dirname(f.qa));
    const researchAgent=researchTranscript({t,root:f.root,scripts,steps:[{text:'問答紀錄：'+file+' '+counter.countercheck.record}]});
    assert.equal(f.register({...f.base,...counter,researchAgent,qaRecords:[file,...counter.qaRecords]}).status,0);
    let r=f.register({...f.base,researchAgent,qaRecords:[file]});
    assert.equal(r.status,1);assert.match(r.stderr,/這次已登記過/);
    const second=f.record('2026-11-30_AI應用技術_讀單分批_2.md',f.answer(URL_A,URL_B));
    const next=countercheckFixture(t,f.root,path.dirname(f.qa));
    const again=researchTranscript({t,root:f.root,scripts,agent:'research_c1_again',steps:[{text:'再問，問答紀錄：'+second+' '+next.countercheck.record}],startAt:Date.now()+3000});
    const actual='分批後記憶體超過 8 GB';
    const retry={...f.base,...next,researchAgent:again,qaRecords:[second,...next.qaRecords],directCauses:[],innerRounds:1,experimentFailure:actual};
    r=f.register(retry);
    assert.equal(r.status,1,'a model diagnosis alone cannot turn a successful study into a new round');
    assert.match(r.stderr,/rework\.cjs experiment.*原件/);
    const study=f.history().find(row=>row.kind==='reset'),handle='/root/batch-trial',commit='a'.repeat(40);
    const dispatch=JSON.parse(fs.readFileSync(f.p('dispatch.json')));
    const worker=dispatch.packages.ready.shift();
    dispatch.packages.inFlight.push({...worker,handle,commit,researchStep:'experiment'});save(f.p('dispatch.json'),dispatch);
    fs.writeFileSync(f.p('observed.log'),actual);
    save(f.p('receipt.json'),{criterionId:'C1',issueId:study.issueId,workPackage:worker.id,handle,commit,
      ranAt:new Date().toISOString(),outcome:'fail',expected:'8 GB or less',actual,evidence:f.p('observed.log'),sha256:sha(f.p('observed.log'))});
    save(f.p('experiment.json'),{receipt:f.p('receipt.json')});
    const receipt=spawnSync(process.execPath,[path.join(scripts,'rework.cjs'),'experiment',f.root,f.p('experiment.json')],{encoding:'utf8',timeout:15000});
    assert.equal(receipt.status,0,receipt.stderr);
    dispatch.packages.inFlight=[];dispatch.packages.ready.push({id:'P9-retry'});save(f.p('dispatch.json'),dispatch);
    r=f.register({...retry,workPackage:'P9-retry'});
    assert.equal(r.status,0,r.stderr);
    const rows=f.history().filter(item=>item.kind==='reset');
    assert.deepEqual(rows.map(item=>item.failureCount),[2,2]);assert.match(rows[1].experimentFailure,/記憶體/);
  });

  test(platform+': the 5th failure waits for the supervisor, whose decision needs its own whole-case consultation',t=>{
    const f=fixture(t,platform,scripts,{failures:5});
    fs.appendFileSync(f.p('acceptance-history.jsonl'),[2,4].map(n=>JSON.stringify({kind:'reset',criterionId:'C1',mode:'research',cycle:n/2,directCauses:['c'],commonCause:'u',solution:'s',confidence:'high',at:new Date(Date.now()-4000+n).toISOString()})).join('\n')+'\n');
    // The studies were registered after their failures: rebuild the order the history would have.
    const rows=f.history(),failures=rows.filter(r=>r.kind==='verdict'),studies=rows.filter(r=>r.kind==='reset');
    fs.writeFileSync(f.p('acceptance-history.jsonl'),[failures[0],failures[1],studies[0],failures[2],failures[3],studies[1],failures[4]].map(r=>JSON.stringify(r)).join('\n')+'\n');
    assert.equal(status(f).waitsForSupervisor,'fifth');assert.equal(status(f).held,true);assert.match(status(f).next,/等監督/);
    assert.deepEqual(rework.held(rework.rows(f.root),['C1']),['C1'],'the dispatch tool holds the criterion');
    const execution=f.record('2026-11-30_系統整合_讀單.md',f.answer(URL_A));
    const overview=f.record('2026-11-30_系統整合_讀單路線.md',f.answer(URL_A).replace('研究子代理，執行面','監督，全案面'));
    const decision={criterionId:'C1',decision:'改成整頁讀、程式先驗格式',confidence:'high',qaRecords:[overview]};
    assert.throws(()=>asExecutor(()=>rework.decide(f.root,f.binding(),{...decision})),/只能由監督登記/,'the executor cannot decide in the supervisor\'s place');
    assert.throws(()=>asSupervisor(()=>rework.decide(f.root,f.binding(),{...decision,qaRecords:[]})),/qaRecords/);
    assert.throws(()=>asSupervisor(()=>rework.decide(f.root,f.binding(),{...decision,qaRecords:[execution]})),/全案面/);
    delete decision.confidence; // whole-case evidence, not a confidence label, permits the supervisor's decision
    const out=asSupervisor(()=>rework.decide(f.root,f.binding(),decision));
    assert.equal(out.trigger,'fifth');assert.match(out.next,/監督已決定/);
    assert.equal(status(f).held,false);
    assert.throws(()=>asSupervisor(()=>rework.decide(f.root,f.binding(),decision)),/目前不在等監督/,'one decision per wait');
  });

  test(platform+': outside causes in a row go to the supervisor, after its decision to Jay, and his ruling restarts only that count',t=>{
    const f=fixture(t,platform,scripts,{failures:1});
    const binding=f.binding(),collect=(id,kind,reason='Staging offline')=>{
      const rows=rework.verdictRows(f.root,binding,{id,verdict:{kind,reason},before:{acceptanceIds:['C1']}});
      if(rows.length)fs.appendFileSync(f.p('acceptance-history.jsonl'),rows.map(r=>JSON.stringify(r)).join('\n')+'\n');return rows;};
    collect('P2','external');collect('P3','adopt');collect('P4','external','token expired');
    assert.equal(status(f).waitsForSupervisor,null,'an adoption in between starts the row again');
    assert.equal(status(f).failures,1,'outside causes are not failures');
    assert.deepEqual(collect('P4','external','token expired'),[],'collecting the same delivery twice counts once');
    collect('P5','external','token expired again');
    assert.equal(status(f).waitsForSupervisor,'external');assert.match(status(f).next,/連續 2 次判非子代理責任，等監督/);
    const overview=f.record('2026-11-30_infra_權杖.md',f.answer(URL_A).replace('研究子代理，執行面','監督，全案面'));
    asSupervisor(()=>rework.decide(f.root,binding,{criterionId:'C1',decision:'改用長效權杖',confidence:'low',qaRecords:[overview]}));
    assert.equal(status(f).held,false);
    collect('P6','external','Staging offline');
    assert.equal(status(f).held,false);
    collect('P7','external','Staging offline again');
    assert.equal(status(f).waitsForJay,true,'after a supervisor decision the 2nd outside cause in a row goes to Jay');
    const [alert]=rework.alerts(f.root,binding);
    assert.equal(alert.trigger,'external');assert.match(alert.key,/-x$/);
    const resumed=rework.resume(f.root,binding,{criterionId:'C1',ruling:'先修好 Staging 再派',pendingKey:alert.key});
    assert.deepEqual([resumed.trigger,status(f).failures,status(f).held,status(f).decisions],['external',1,false,0],'the failure count goes on');
    collect('P8','external');collect('P9','external','again');
    assert.equal(status(f).waitsForSupervisor,'external','after Jay\'s ruling the next pair goes to the supervisor again');
  });
}

