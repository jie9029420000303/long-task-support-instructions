// v1.26.0 item 9, the opening interview (Jay 2026-12-02 9A, 10A, 11A). Each test pins why the behaviour matters:
// - the two roots, the business purpose and the functional need, are Jay's: only his words in a source or his answer
//   settle them, so neither a supervisor ruling nor an expert record can stand in for them (「那基準到底是什麼？」);
// - a run opens only when every branch says how it was settled and Jay confirmed the shared understanding, because a
//   requirement written but never thought through reached Julie v1.7.0 and blocked its own spec;
// - a quote said to come from a source must be in that source, so the tree cannot invent Jay's words;
// - a continued run keeps the first run's tree and a test run under the temp folder may leave it out.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const ROOT=path.resolve(__dirname,'..');
const CODEX=path.join(ROOT,'codex/.agents/skills/long-task-supervisor/scripts');
const CLAUDE=path.join(ROOT,'claude-code/.claude/skills/long-task-supervisor/scripts');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function withEnv(values,fn){
  const old=Object.fromEntries(Object.keys(values).map(key=>[key,process.env[key]]));
  for(const [key,value] of Object.entries(values))if(value===undefined)delete process.env[key];else process.env[key]=value;
  try{return fn();}finally{for(const [key,value] of Object.entries(old))if(value===undefined)delete process.env[key];else process.env[key]=value;}
}
function fixture(t){
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v1260-intake-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const qa=path.join(root,'qa');fs.mkdirSync(qa);
  const source=path.join(root,'需求文件.md');
  fs.writeFileSync(source,'# 需求\n\n商業目的：讓業務在拜訪前\n五分鐘內查到客戶的歷史交易。\n');
  const record=path.join(qa,'2026-12-02 系統整合 同步方式.md');
  fs.writeFileSync(record,'# 2026-12-02 系統整合 同步方式\n\n## 回答全文\n\nGitHub 現成做法：沒找到，搜尋詞 fixture，差距在本案設定。\n用每日增量同步。\n');
  const env={LONG_TASK_QA_ROOT:qa,LONG_TASK_TEMP_ROOT:path.join(root,'elsewhere')};
  const tree=()=>({branches:[
    {id:'business',question:'為什麼要做',answer:'業務拜訪前五分鐘內查到客戶歷史交易',settledBy:'source',source,quote:'讓業務在拜訪前 五分鐘內查到客戶的歷史交易'},
    {id:'need',question:'要做出什麼功能',answer:'用客戶名稱查最近一年交易',settledBy:'jay',quote:'查最近一年就夠',at:'2026-12-02T09:00:00+08:00',dependsOn:['business']},
    {id:'sync',question:'資料怎麼同步',answer:'每日增量同步',settledBy:'expert',qaRecords:[record],dependsOn:['need']},
    {id:'layout',question:'結果頁欄位順序',answer:'日期、金額、品項',settledBy:'supervisor',basis:'契約目標：查得快',revert:'改欄位順序設定',technical:false,dependsOn:['need']},
    {id:'lanes',question:'同時開幾條執行主線',answer:'2 條',settledBy:'jay',quote:'開兩條',at:'2026-12-02T09:20:00+08:00',dependsOn:['need']}],
    lanes:2,confirmed:{quote:'對，就是這樣',at:'2026-12-02T09:30:00+08:00'}});
  return {root,source,record,env,tree,run:path.join(root,'runs','run')};
}
const branch=(input,id)=>input.branches.find(item=>item.id===id);

for(const [platform,scripts] of [['codex',CODEX],['claude',CLAUDE]]){
  const {openingIntake}=require(path.join(scripts,'rework.cjs'));
  test(platform+': a new run needs the opening tree; a continued run and a test run may leave it out',t=>{
    const f=fixture(t);
    withEnv(f.env,()=>{
      assert.throws(()=>openingIntake(f.run,undefined),/intake is required/);
      assert.equal(openingIntake(f.run,undefined,{inherited:true}),null);
    });
    assert.equal(openingIntake(path.join(os.tmpdir(),'x','run'),undefined),null);
  });
  test(platform+': the business purpose and the functional need are settled only by Jay',t=>{
    const f=fixture(t);
    withEnv(f.env,()=>{
      for(const id of ['business','need']){
        const byExpert=f.tree();Object.assign(branch(byExpert,id),{settledBy:'expert',qaRecords:[f.record]});
        assert.throws(()=>openingIntake(f.run,byExpert),/是樹根/,id+' by an expert');
        const bySupervisor=f.tree();Object.assign(branch(bySupervisor,id),{settledBy:'supervisor',basis:'推論',revert:'改回',technical:false});
        assert.throws(()=>openingIntake(f.run,bySupervisor),/是樹根/,id+' by the supervisor');
        const missing=f.tree();missing.branches=missing.branches.filter(item=>item.id!==id).map(item=>({...item,dependsOn:(item.dependsOn||[]).filter(dep=>dep!==id)}));
        assert.throws(()=>openingIntake(f.run,missing),/樹根/,id+' left out');
      }
    });
  });
  test(platform+': an unsettled branch, a missing confirmation, a broken dependency or an invented quote stops the opening',t=>{
    const f=fixture(t);
    withEnv(f.env,()=>{
      const unsettled=f.tree();delete branch(unsettled,'layout').settledBy;
      assert.throws(()=>openingIntake(f.run,unsettled),/還沒定/);
      const unconfirmed=f.tree();delete unconfirmed.confirmed;
      assert.throws(()=>openingIntake(f.run,unconfirmed),/confirmed/);
      const cycle=f.tree();branch(cycle,'need').dependsOn=['sync'];
      assert.throws(()=>openingIntake(f.run,cycle),/循環/);
      const dangling=f.tree();branch(dangling,'sync').dependsOn=['nowhere'];
      assert.throws(()=>openingIntake(f.run,dangling),/不存在/);
      const twice=f.tree();twice.branches.push({...branch(twice,'layout')});
      assert.throws(()=>openingIntake(f.run,twice),/唯一/);
      const invented=f.tree();branch(invented,'business').quote='讓老闆每天看報表';
      assert.throws(()=>openingIntake(f.run,invented),/不在來源文件/);
      const technical=f.tree();branch(technical,'layout').technical=true;
      assert.throws(()=>openingIntake(f.run,technical),/先問專家/,'a technical ruling asks the experts first');
    });
  });
  test(platform+': a settled tree that Jay confirmed is kept with how each branch was settled',t=>{
    const f=fixture(t);
    const out=withEnv(f.env,()=>openingIntake(f.run,f.tree()));
    assert.deepEqual(out.branches.map(item=>[item.id,item.settledBy]),[['business','source'],['need','jay'],['sync','expert'],['layout','supervisor'],['lanes','jay']]);
    assert.equal(branch(out,'business').source,f.source);
    assert.deepEqual(branch(out,'sync').qaRecords,[f.record]);
    assert.equal(out.confirmed.quote,'對，就是這樣');
  });
  test(platform+': a continued run carries the opening tree over',()=>{
    const text=fs.readFileSync(path.join(scripts,'contract-state.cjs'),'utf8');
    assert.match(text.match(/const CARRIED=\[[^\]]*\]/)[0],/'intake\.json'/);
  });
}

test('codex: init writes the confirmed tree, and an unconfirmed one leaves no run behind',t=>{
  const f=fixture(t),run=path.join(f.root,'run'),input=path.join(f.root,'input.json');
  const contract={goal:'客戶交易查詢',authorization:'isolated QA',
    criteria:[{id:'A1',requirement:'查得到',source:'需求文件.md:3',verify:'查一位客戶'}],sources:[{path:f.source,sha256:sha(f.source)}]};
  const value={loginSites:[],deploy:null,projectRoot:f.root,allowedRoots:[f.root],supervisorId:'supervisor-thread',executorId:'executor-thread',contract,production:[]};
  const transcript=path.join(f.root,'sessions','2026','12','02','rollout-2026-12-02T12-00-00-supervisor-thread.jsonl');
  fs.mkdirSync(path.dirname(transcript),{recursive:true});
  const statements=[...f.tree().branches.filter(row=>row.settledBy==='jay'),f.tree().confirmed];
  fs.writeFileSync(transcript,[{type:'session_meta',payload:{id:'supervisor-thread'}},...statements.map(item=>({type:'event_msg',timestamp:item.at,payload:{type:'user_message',message:item.quote}}))].map(row=>JSON.stringify(row)).join('\n')+'\n');
  const env={...process.env,CODEX_HOME:f.root,CODEX_THREAD_ID:'supervisor-thread',CODEX_TURN_ID:'supervisor-turn',LONG_TASK_QA_ROOT:f.env.LONG_TASK_QA_ROOT};
  const script=path.join(CODEX,'supervise.cjs');
  const unconfirmed=f.tree();delete unconfirmed.confirmed;
  fs.writeFileSync(input,JSON.stringify({...value,intake:unconfirmed}));
  assert.throws(()=>execFileSync(process.execPath,[script,'init',run,input],{env,stdio:'pipe'}),error=>/confirmed/.test(error.stderr));
  assert.equal(fs.existsSync(run),false);
  fs.writeFileSync(input,JSON.stringify({...value,intake:f.tree()}));
  execFileSync(process.execPath,[script,'init',run,input],{env,stdio:'pipe'});
  const saved=JSON.parse(fs.readFileSync(path.join(run,'intake.json'),'utf8'));
  assert.deepEqual(saved.branches.map(item=>item.id),['business','need','sync','layout','lanes']);
  // The number of lanes Jay confirmed is what the supervisor may open (v1.28.0).
  assert.equal(JSON.parse(fs.readFileSync(path.join(run,'lanes.json'),'utf8')).limit,2);
});
