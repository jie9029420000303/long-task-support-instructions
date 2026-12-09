// v1.33 candidate (Jay 2026-12-09 1A 2A 3A; tech-experts D54). Each test pins why the behaviour matters:
// - every expert web check also searches GitHub, so an expert record without the「GitHub 現成做法」part was never searched;
//   the part, not a find, is required, so a topic with nothing on GitHub never blocks (1A);
// - research can no longer hand the mainline a project to copy whose license nobody knew (2A);
// - research without an applicable expert writes the same GitHub part itself, read in its own transcript (3A).
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {researchTranscript,countercheckFixture}=require('./fixtures/research-transcript.cjs');
const ROOT=path.resolve(__dirname,'..');
const PLATFORMS=[['codex',path.join(ROOT,'codex/.agents/skills/long-task-supervisor/scripts')],
  ['claude',path.join(ROOT,'claude-code/.claude/skills/long-task-supervisor/scripts')]];
delete process.env.CODEX_THREAD_ID;delete process.env.CODEX_SESSION_ID;delete process.env.CLAUDE_SESSION_ID;
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const GH='https://github.com/example/tiles',DOC='https://docs.example.org/tiles';
const FOUND='GitHub 現成做法：\n- example/tiles（MIT，v2.1，2026-12-01）：對我們借設計\n';
const NOTHING='GitHub 現成做法：\n- 沒找到：搜尋「tile batch reader」，現有專案都不讀本機輸入\n';
const domainRecord=(dir,answer,ask='要不要上網：要')=>{
  const file=path.join(dir,'2026-12-09_系統整合_'+crypto.randomUUID()+'.md');
  fs.writeFileSync(file,'# 系統整合\n\n## 提問包原文\n\n'+ask+'\n\n## 回答全文\n\n'+answer+'\n');return file;
};
function qaRoot(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v133-qa-')),prior=process.env.LONG_TASK_QA_ROOT;
  process.env.LONG_TASK_QA_ROOT=dir;
  t.after(()=>{if(prior===undefined)delete process.env.LONG_TASK_QA_ROOT;else process.env.LONG_TASK_QA_ROOT=prior;fs.rmSync(dir,{recursive:true,force:true});});
  return dir;
}
function failedCriterion(t,platform,scripts){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'v133-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const p=name=>path.join(root,name);
  fs.writeFileSync(p('source'),'Isolated contract');fs.writeFileSync(p('executor-prompt.txt'),'Isolated executor');
  save(p('contract.json'),{goal:'fixture',authorization:'test only',sources:[{path:p('source'),sha256:sha(p('source'))}],
    criteria:[{id:'C1',requirement:'tiles finish in time',source:'source:1',verify:'timed run'}]});
  save(p('binding.json'),{platform,supervisorId:'supervisor-chat',executorId:'executor-chat',projectRoot:root,allowedRoots:[root],
    contractSha256:sha(p('contract.json')),promptSha256:sha(p('executor-prompt.txt')),dispatchAudit:{enabled:true,snapshot:'dispatch.json'}});
  save(p('dispatch.json'),{schemaVersion:1,executorId:'executor-chat',packages:{ready:[{id:'P3'}],inFlight:[],returned:[],blocked:[],completed:[],recurringRework:[]}});
  const failedAt=Date.now()-5000;
  for(const [index,id] of ['P1','P2'].entries())
    fs.appendFileSync(p('acceptance-history.jsonl'),JSON.stringify({kind:'verdict',criterionId:'C1',outcome:'FAIL',source:'executor',packageId:id,reason:'too slow',at:new Date(failedAt+index).toISOString()})+'\n');
  const base={criterionId:'C1',directCauses:['P1 too slow','P2 too slow'],commonCause:'tiles run one by one',excluded:'machine load excluded',
    environment:'Mac Studio, local run',software:'node 22, ocr 3.1',workPackage:'P3',confidence:'high',sources:[{url:GH},{url:DOC}],
    candidates:[{approach:'batch tiles',conditions:'ocr 3.1 or later',risks:'more memory',sources:[GH,DOC]}],selected:'batch tiles',selectionReason:'fits the version in use'};
  const register=value=>{save(p('research.json'),value);
    return spawnSync(process.execPath,[path.join(scripts,'rework.cjs'),'research',root,p('research.json')],{encoding:'utf8',timeout:15000});};
  const reset=()=>fs.readFileSync(p('acceptance-history.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line)).find(row=>row.kind==='reset');
  return {root,base,register,reset};
}
const searchedSteps=[{search:'tile batch reader github'},{text:'Result: '+GH+' MIT'},{text:'Opened '+DOC}];

for(const [platform,scripts] of PLATFORMS){
  const rework=require(path.join(scripts,'rework.cjs'));
  test(platform+': an expert record after 12/9 17:00 without the GitHub part is sent back to the same expert; "nothing found" passes',t=>{
    const dir=qaRoot(t);
    const missing=domainRecord(dir,'結論：分批讀');
    assert.throws(()=>rework.qaRecords([missing],0),/沒有「GitHub 現成做法」段[\s\S]*補寫這段/);
    assert.equal(rework.qaRecords([domainRecord(dir,'結論：分批讀\n'+NOTHING)],0).length,1,'nothing found on GitHub still counts');
    assert.equal(rework.qaRecords([domainRecord(dir,'結論：分批讀\n'+FOUND)],0).length,1);
  });
  test(platform+': a record asked not to go online, the counter-expert record and a record from before the rule are not checked',t=>{
    const dir=qaRoot(t);
    assert.equal(rework.qaRecords([domainRecord(dir,'結論：分批讀','要不要上網：不要')],0).length,1);
    const counter=path.join(dir,'2026-12-09_腦殘專家_'+crypto.randomUUID()+'.md');
    fs.writeFileSync(counter,'# 腦殘專家\n\n## 提問包原文\n\n領域：腦殘專家，協答\n\n## 回答全文\n\n版本已核對。\n');
    assert.equal(rework.qaRecords([counter],0).length,1);
    const old=domainRecord(dir,'結論：分批讀'),before=new Date('2026-12-09T08:59:00Z');
    fs.utimesSync(old,before,before);
    const stat=fs.statSync(old),created=stat.birthtimeMs>0?stat.birthtimeMs:stat.mtimeMs;
    assert.ok(created<Date.parse('2026-12-09T17:00:00+08:00'),'the fixture record is dated before the rule');
    assert.equal(rework.qaRecords([old],0).length,1);
  });
  test(platform+': a candidate may copy code only from a GitHub project with a known license; unknown licenses lend design only',t=>{
    const reg=reuse=>{
      const f=failedCriterion(t,platform,scripts),counter=countercheckFixture(t,f.root),expert=domainRecord(path.dirname(counter.countercheck.record),'結論：分批讀\n'+FOUND);
      const researchAgent=researchTranscript({t,root:f.root,scripts,steps:[...searchedSteps,{text:[expert,...counter.qaRecords].join(' ')}]});
      const out=f.register({...f.base,...counter,qaRecords:[...counter.qaRecords,expert],researchAgent,candidates:[{...f.base.candidates[0],reuse}]});
      return {out,f};
    };
    const item={url:GH,ref:'v2.1.0',license:'NOASSERTION',updatedAt:'2026-12-01',use:'direct'};
    let r=reg([item]).out;
    assert.equal(r.status,1);assert.match(r.stderr,/授權不明只能標 design/);
    r=reg([{...item,use:'design'}]);
    assert.equal(r.out.status,0,r.out.stderr);
    assert.deepEqual(r.f.reset().candidates[0].reuse,[{...item,use:'design'}],'the reuse record stays with the registered research');
    r=reg([{...item,license:'MIT'}]).out;
    assert.equal(r.status,0,r.stderr);
    r=reg([{...item,license:'MIT',updatedAt:''}]).out;
    assert.equal(r.status,1);assert.match(r.stderr,/reuse 每項要有/);
    r=reg([{...item,license:'MIT',url:'https://github.com/elsewhere/x'}]).out;
    assert.equal(r.status,1);assert.match(r.stderr,/reuse 每項要有/);
    assert.equal(reg(undefined).out.status,0,'a candidate built on no GitHub project needs no reuse');
  });
  test(platform+': research with no applicable expert writes the GitHub part itself, found items read after its own search',t=>{
    const attempt=github=>{
      const f=failedCriterion(t,platform,scripts),counter=countercheckFixture(t,f.root);
      const researchAgent=researchTranscript({t,root:f.root,scripts,steps:[...searchedSteps,{text:counter.qaRecords.join(' ')}]});
      return {f,out:f.register({...f.base,...counter,researchAgent,noApplicableDomain:'a vendor format no domain covers',...(github?{github}:{})})};
    };
    let r=attempt().out;
    assert.equal(r.status,1);assert.match(r.stderr,/github:\{queries,found,gap\}/);
    r=attempt({queries:['tile batch reader'],found:[]}).out;
    assert.equal(r.status,1,'nothing found needs the gap');
    r=attempt({queries:['tile batch reader'],found:[],gap:'existing readers skip local input'});
    assert.equal(r.out.status,0,r.out.stderr);
    assert.deepEqual(r.f.reset().github,{queries:['tile batch reader'],found:[],gap:'existing readers skip local input'});
    const found={url:GH,ref:'v2.1.0',license:'MIT',updatedAt:'2026-12-01',use:'design'};
    assert.equal(attempt({queries:['tile batch reader'],found:[found]}).out.status,0);
    r=attempt({queries:['tile batch reader'],found:[{...found,url:'https://github.com/never/seen'}]}).out;
    assert.equal(r.status,1);assert.match(r.stderr,/github\.found 每項/);
  });
  test(platform+': opening research with no applicable expert needs the same GitHub part',t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'v133-open-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    save(path.join(root,'binding.json'),{executorId:'supervisor-chat',platform,createdAt:new Date(Date.now()-3600000).toISOString()});
    const counter=countercheckFixture(t,root);
    const agent=researchTranscript({t,root,scripts,agent:'open_research',steps:[{search:'ocr tile batch github'},{text:'Found https://github.com/example/ocr MIT'},{text:counter.qaRecords.join(' ')}]});
    const conversation=JSON.parse(fs.readFileSync(path.join(root,'binding.json'),'utf8'));
    const input={documented:true,researchAgent:agent,environment:'Staging Docker, Node 22',noApplicableDomain:'a vendor format no domain covers',
      components:[{name:'tile batcher',choice:'adopt',reason:'matches measured input',references:['https://github.com/example/ocr']}],
      assessment:'verified',reviewedAt:new Date(Date.now()+6000).toISOString(),
      references:[{url:'https://github.com/example/ocr',license:'MIT',maintenance:'release 2026-10',fit:'reuse the batcher'}],...counter};
    const prior=process.env.LONG_TASK_TEMP_ROOT;process.env.LONG_TASK_TEMP_ROOT=path.join(root,'elsewhere');
    t.after(()=>{if(prior===undefined)delete process.env.LONG_TASK_TEMP_ROOT;else process.env.LONG_TASK_TEMP_ROOT=prior;});
    const run=path.join(root,'runs','run');
    assert.throws(()=>rework.openingResearch(run,conversation,input),/github:\{queries,found,gap\}/);
    const record=rework.openingResearch(run,conversation,{...input,github:{queries:['ocr tile batch'],found:[{url:'https://github.com/example/ocr',ref:'v1.0',license:'MIT',updatedAt:'2026-10-01',use:'direct'}]}});
    assert.equal(record.github.found.length,1);
  });
}

