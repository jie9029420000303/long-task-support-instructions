'use strict';
// #047 expert model routing over a case's whole life (fix batch 5 for review r3_models_review F1, F2, F3, F5). Why each
// behaviour matters to a run:
// - the case ruling stays in force past the watcher's 7-day state archive. GDB and V9 run for weeks, and on day 8 the
//   archive moved the ruling out, so experts silently fell back to the caller and correctly dispatched ones were flagged;
// - an expert is judged as of its start, under the contract version on its ticket. An amendment, an obsolete mark or a
//   newer ruling after it started must not turn a correct dispatch into a reminder, while a ticket used after a newer
//   ruling is stale whichever version that ruling names;
// - after an amendment the lapsed ruling is named, so whoever opens an expert knows the supervisor has to rule again;
// - a failed expert check never takes the ordinary subagent reminder with it, and its reason is told once;
// - Claude Code's ordinary subagent reminder stays v1.33.0's, by model alone; only routed experts read the effort back.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process'),{createHash}=require('node:crypto');
const ROOT=path.resolve(__dirname,'..');
const DIRS={codex:path.join(ROOT,'codex/.agents/skills/long-task-supervisor/scripts'),'claude-code':path.join(ROOT,'claude-code/.claude/skills/long-task-supervisor/scripts')};
const sha=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const fileSha=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const DAY=86400000,iso=ms=>new Date(ms).toISOString();
for(const key of ['CODEX_THREAD_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID'])delete process.env[key];
// v1.33.0's Claude Code reminder for two Opus subagents, word for word.
const V1330_CLAUDE_TWO_OPUS='子代理模型提醒：最近 2 個子代理高於技能預設（Sonnet／Medium，介面 Sonnet／Low）：claude-opus-5-5 ×2。不是品質錯誤後升檔的，下次派工改回預設；每次派工都明確寫出模型（工具支援時連同推理強度），不要省略讓它沿用主線。';

function fixture(t,platform){
  const codex=platform==='codex',dir=DIRS[platform],now=Date.now(),day=new Date(now);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'lt-expert-life-'));
  const run=path.join(root,'run'),executorLog=path.join(root,'exec.jsonl');
  const sessions=path.join(root,'sessions',String(day.getFullYear()),String(day.getMonth()+1).padStart(2,'0'),String(day.getDate()).padStart(2,'0'));
  fs.mkdirSync(run);fs.mkdirSync(sessions,{recursive:true});fs.mkdirSync(path.join(root,'exec/subagents'),{recursive:true});
  const write=(name,value)=>fs.writeFileSync(path.join(run,name),JSON.stringify(value));
  const readJ=name=>JSON.parse(fs.readFileSync(path.join(run,name),'utf8'));
  const lines=(file,rows)=>fs.writeFileSync(file,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  const opus=(codex?'anthropic/':'')+'claude-opus-5-5',sonnet=(codex?'anthropic/':'')+'claude-sonnet-5-5';
  write('contract.json',{criteria:[{id:'C1',requirement:'r',verify:'v'}]});
  const version=fileSha(path.join(run,'contract.json'));
  const binding={workflowVersion:11,workflowRevision:4,platform,executorId:'exec',supervisorId:'sup',executorLog,createdAt:iso(now),
    expertDesk:{id:'case',authorization:'isolated'},contractSha256:version,allowedRoots:[root]};
  write('binding.json',binding);write('daemon-state.json',{phase:'watching'});
  write('catalog.json',{models:[opus,sonnet].map(id=>({id,efforts:['high','medium']}))});
  write('request.json',{callerId:'exec',questionId:'Q1',deskId:'case'});
  if(codex)lines(path.join(sessions,'rollout-exec.jsonl'),[{timestamp:iso(now),type:'session_meta',payload:{id:'exec'}},{timestamp:iso(now),type:'turn_context',payload:{model:opus,effort:'high'}}]);
  else lines(executorLog,[{timestamp:iso(now),type:'assistant',message:{model:opus},effort:'high'}]);
  const env={...process.env,HOME:root,CODEX_THREAD_ID:'exec',CLAUDE_SESSION_ID:'exec',CODEX_HOME:root,OPENCODEX_HOME:root,OPENCODEX_MODEL_CATALOG:path.join(run,'catalog.json')};
  const cli=(op,arg)=>{
    const p=spawnSync(process.execPath,[path.join(dir,'expert-route.cjs'),op,run,arg],{env,encoding:'utf8',timeout:15000});
    let out=null;try{out=JSON.parse(p.stdout);}catch{}
    return {status:p.status,out,err:(p.stderr||'').trim()};
  };
  const prepare=()=>{const p=cli('prepare',path.join(run,'request.json'));assert.equal(p.status,0,p.err);return p.out;};
  const receipt=ticket=>JSON.parse(fs.readFileSync(path.join(run,'expert-'+ticket+'.json'),'utf8'));
  // A subagent whose opening prompt carries an expert marker (or none), with every record stamped at the given time.
  const agent=(id,marker,model,effort,at=Date.now())=>{
    const first=marker?marker+'\nQ1':'一般工作包 WP-1',stamp=iso(at);
    if(codex)lines(path.join(sessions,'rollout-'+id+'.jsonl'),[{timestamp:stamp,type:'session_meta',payload:{id,thread_source:'subagent',parent_thread_id:'exec',session_id:'exec'}},
      {timestamp:stamp,type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'Message Type: NEW_TASK\nSender: /root\nPayload:\n'+first}]}},
      {timestamp:stamp,type:'turn_context',payload:{model,...(effort?{effort}:{})}}]);
    else lines(path.join(root,'exec/subagents/agent-'+id+'.jsonl'),[{timestamp:stamp,type:'user',message:{content:first}},{timestamp:stamp,type:'assistant',message:{model},...(effort?{effort}:{})}]);
  };
  // A supervisor reply that carries an expert model ruling, processed by the watcher at the given time.
  const ruling=(id,model,effort,at,{bound=version,inherit=false}={})=>{
    const decision={disposition:'reply',eventId:id,expertModel:{deskId:'case',version:bound,...(inherit?{inherit:true}:{model,effort}),reason:'本案裁決'}};
    return [id,{event:{id,at:iso(at)},decision,resolvedAt:iso(at),decisionSha256:sha(decision)}];
  };
  const publish=(...items)=>write('daemon-state.json',{phase:'watching',resolved:Object.fromEntries(items)});
  // A source-backed amendment, recorded as contract-state.cjs records it (journal plus binding hash).
  const amend=()=>{
    const source=path.join(root,'user-source.txt');fs.writeFileSync(source,'Jay：新增條文 C2');
    const row={id:'A1',contractSha256:version,previousSha256:version,changes:[{action:'add',id:'C2',requirement:'r2',verify:'v2'}],
      authority:{role:'user',quote:'新增條文 C2',locator:'test#1',at:iso(Date.now()),source:{path:source,sha256:fileSha(source)}}};
    fs.writeFileSync(path.join(run,'contract-amendments.jsonl'),JSON.stringify(row)+'\n');
    const next=fileSha(path.join(run,'contract-amendments.jsonl'));write('binding.json',{...binding,contractStateSha256:next});return next;
  };
  const wake=require(path.join(dir,'execution-wake.cjs')),pace=require(path.join(dir,'pace.cjs'));
  const reminder=(reported=[],b=readJ('binding.json'))=>wake.modelReminder(pace.agentRuns(b),{run,binding:b,reported,mainModel:opus});
  const previous=process.env.CODEX_HOME;process.env.CODEX_HOME=root;
  t.after(()=>{if(previous===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=previous;fs.rmSync(root,{recursive:true,force:true});});
  return {run,binding,version,opus,sonnet,write,readJ,cli,prepare,receipt,verify:ticket=>cli('verify',ticket),agent,ruling,publish,amend,reminder};
}

test('#047: both platforms ship the same expert-route, state-archive and execution-wake',()=>{
  for(const name of ['expert-route.cjs','state-archive.cjs','execution-wake.cjs'])
    assert.deepEqual(fs.readFileSync(path.join(DIRS.codex,name)),fs.readFileSync(path.join(DIRS['claude-code'],name)),name);
});

for(const platform of Object.keys(DIRS)){
  test(platform+' #047 F1: the case ruling in force outlives the 7-day state archive, and a replaced one leaves seven days later',t=>{
    const f=fixture(t,platform),now=Date.now(),archive=require(path.join(DIRS[platform],'state-archive.cjs'));
    const trim=(at=now)=>{const state=f.readJ('daemon-state.json'),moved=archive.trim(f.run,state,at);f.write('daemon-state.json',state);return moved;};
    const kept=()=>Object.keys(f.readJ('daemon-state.json').resolved).sort();
    // Ruled on day 0 and never replaced; an ordinary decision of day 22 next to it.
    f.publish(f.ruling('r0',f.sonnet,'medium',now-30*DAY),['old',{event:{id:'old',at:iso(now-8*DAY)},decision:{disposition:'observe'},resolvedAt:iso(now-8*DAY)}]);
    const before=f.prepare();assert.equal(before.basis,'decision');
    f.agent('e1',before.marker,f.sonnet,'medium');
    assert.equal(trim(),1,'only the ordinary decision older than seven days leaves');
    assert.deepEqual(kept(),['r0']);
    const after=f.prepare();
    assert.deepEqual([after.basis,after.model,after.effort],['decision',f.sonnet,'medium'],'experts opened on day 30 still follow the case ruling');
    assert.equal(f.verify(before.ticket).out.status,'matched','an expert dispatched before the archive pass stays matched');
    assert.equal(f.reminder(),null,'and is not reminded');
    // Replaced two days ago: experts that started under it are still judged against it, so it stays for seven days.
    f.publish(f.ruling('r0',f.sonnet,'medium',now-30*DAY),f.ruling('r1',f.opus,'high',now-2*DAY));
    assert.equal(trim(),0);assert.deepEqual(kept(),['r0','r1']);
    assert.equal(trim(now+6*DAY),1,'replaced more than seven days ago: archived');assert.deepEqual(kept(),['r1']);
    // Bounded: a ruling every three days for a month leaves those of the last seven days and the one in force before them.
    f.publish(...Array.from({length:11},(_,i)=>f.ruling('s'+String(i).padStart(2,'0'),f.sonnet,'medium',now-(30-3*i)*DAY)));
    assert.equal(trim(),7);assert.deepEqual(kept(),['s07','s08','s09','s10']);
    // Two rulings at the same time both stay, so the conflict keeps being told instead of resolved by archive order.
    f.publish(f.ruling('t1',f.sonnet,'medium',now-8*DAY),f.ruling('t2',f.opus,'high',now-8*DAY));
    assert.equal(trim(),0);
    const conflict=f.cli('prepare',path.join(f.run,'request.json'));
    assert.equal(conflict.status,1);assert.match(conflict.err,/兩筆專家選模裁決時間相同（t\d、t\d）.*請監督重發一筆裁決/);
  });

  test(platform+' #047 F2: an expert keeps its verdict after a later obsolete mark or amendment, and new experts are told the ruling lapsed',t=>{
    const f=fixture(t,platform),R1=f.ruling('r1',f.sonnet,'medium',Date.now()-60000);
    f.publish(R1);
    const ticket=f.prepare();f.agent('c',ticket.marker,f.sonnet,'medium');
    assert.equal(f.verify(ticket.ticket).out.status,'matched');
    assert.equal(ticket.note,undefined,'no note while the case ruling applies');
    // Marked obsolete after the expert started: its receipt shows the ruling was in force when it was prepared.
    f.publish([R1[0],{...R1[1],obsolete:true}]);
    assert.equal(f.verify(ticket.ticket).out.status,'matched');assert.equal(f.reminder(),null);
    f.publish(R1);
    // Amended after the expert started: dispatch side and watcher keep the verdict of its start.
    const v1=f.amend();
    assert.equal(f.verify(ticket.ticket).out.status,'matched');assert.equal(f.reminder(),null);
    // The ruling lapsed with the amendment (model-routing.md): a new expert follows the caller and the output says why.
    const lapsed=f.prepare();
    assert.deepEqual([lapsed.basis,lapsed.model,lapsed.version],['caller',f.opus,v1]);
    assert.ok(lapsed.note.includes(f.sonnet+'／medium')&&/修約後已失效.*需要監督依目前的契約重發專家選模裁決/.test(lapsed.note),lapsed.note);
    // The supervisor rules again under the current contract: the case model returns and the note goes away.
    f.publish(R1,f.ruling('r2',f.sonnet,'high',Date.now(),{bound:v1}));
    const again=f.prepare();
    assert.deepEqual([again.basis,again.model,again.effort,again.note],['decision',f.sonnet,'high',undefined]);
    assert.equal(f.verify(ticket.ticket).out.status,'matched','a ruling after its start does not touch an expert already working');
    // A supervisor that restored the caller, or a case with no ruling at all, has nothing to restore.
    f.publish(R1,f.ruling('r3',null,null,Date.now(),{bound:v1,inherit:true}));
    assert.equal(f.prepare().note,undefined);
    f.publish();
    assert.equal(f.prepare().note,undefined);
  });

  test(platform+' #047 F2: a ticket used after a newer ruling is stale, whichever contract version the ruling names',t=>{
    const f=fixture(t,platform),t0=Date.now()-120000;
    f.publish(f.ruling('r1',f.sonnet,'medium',t0));
    const first=f.prepare(),at=f.receipt(first.ticket).at;
    // The supervisor ruled again between the ticket and the expert's start: the ticket no longer says what is in force.
    f.publish(f.ruling('r1',f.sonnet,'medium',t0),f.ruling('r2',f.opus,'high',at+10));
    f.agent('late',first.marker,f.sonnet,'medium',at+20);
    assert.equal(f.verify(first.ticket).out.status,'invalid');
    // Two tickets under the old contract, then an amendment and a ruling under the new one.
    const early=f.prepare(),late=f.prepare(),cut=Math.max(f.receipt(early.ticket).at,f.receipt(late.ticket).at)+10;
    f.agent('early2',early.marker,f.opus,'high',f.receipt(early.ticket).at+1);
    const v1=f.amend();
    f.publish(f.ruling('r1',f.sonnet,'medium',t0),f.ruling('r2',f.opus,'high',at+10),f.ruling('r3',f.sonnet,'medium',cut,{bound:v1}));
    f.agent('late2',late.marker,f.opus,'high',cut+10);
    assert.equal(f.verify(early.ticket).out.status,'matched','started before the new ruling: judged under its own version');
    assert.equal(f.verify(late.ticket).out.status,'invalid','started after a ruling under the newer version: stale');
  });

  test(platform+' #047 F5: a failed expert check never takes the ordinary subagent reminder with it',t=>{
    const f=fixture(t,platform),at=Date.now()-30000,R1=f.ruling('r1',f.sonnet,'medium',at-1000);
    f.publish(R1);
    const ticket=f.prepare();f.agent('ex',ticket.marker,f.opus,'high');f.agent('reg',null,f.opus,'high');
    f.publish(R1,f.ruling('x1',f.sonnet,'medium',at),f.ruling('x2',f.opus,'high',at));
    const first=f.reminder();
    assert.ok(first.ids.includes('reg'),'the ordinary Opus subagent is still named');
    assert.ok(!first.ids.includes('ex'),'an expert left unchecked is not judged by the ordinary rule, so it is checked once the conflict is gone');
    assert.match(first.text,/專家選模核對沒有完成，原因：本案有兩筆專家選模裁決時間相同（x\d、x\d）/);
    assert.match(first.text,/專家 ex 是否照本案裁決或呼叫方設定派出還沒核對/);
    assert.match(first.text,/子代理模型提醒：最近 1 個子代理/);
    assert.equal(f.reminder(first.ids),null,'the same failure is told once');
    const cli=f.verify(ticket.ticket);
    assert.equal(cli.status,1);assert.match(cli.err,/時間相同/,'the dispatching side sees the same reason');
    // The conflict is resolved: the expert is checked and its wrong model reported.
    f.publish(R1);
    const checked=f.reminder(first.ids);
    assert.deepEqual(checked.ids,['ex']);assert.match(checked.text,/專家 Q1（ex）應用 .*medium，實際 .*high/);
    // A hand-edited ruling without a contract version is no ruling, as before: it is skipped instead of breaking the check.
    const [bad,item]=f.ruling('nov',f.opus,'high',Date.now());delete item.decision.expertModel.version;
    f.publish(R1,[bad,item]);
    assert.equal(f.verify(ticket.ticket).out?.status,'mismatch');
    f.publish(R1);
    // Another cause, an unreadable watcher state: the ordinary reminder still goes out.
    f.agent('reg2',null,f.opus,'high');
    fs.writeFileSync(path.join(f.run,'daemon-state.json'),'{broken');
    const broken=f.reminder([...first.ids,...checked.ids]);
    assert.ok(broken.ids.includes('reg2'));assert.match(broken.text,/專家選模核對沒有完成，原因：/);
    // A run before workflowRevision 4 has no expert check, so nothing can fail there.
    const old={...f.binding};delete old.workflowRevision;
    assert.doesNotMatch(f.reminder([],old).text,/專家選模/);
  });
}

test('claude-code #047 F3: ordinary subagent reminders stay v1.33.0\'s, by model alone, while experts still read their effort',t=>{
  const f=fixture(t,'claude-code');
  f.agent('g1',null,f.opus,'high');f.agent('g2',null,f.sonnet,'medium');f.agent('g3',null,f.sonnet,'xhigh');f.agent('g4',null,f.sonnet,'high');f.agent('g5',null,f.opus,'xhigh');
  const old={...f.binding};delete old.workflowRevision;
  for(const b of [f.binding,old]){
    const found=f.reminder([],b);
    assert.deepEqual([...found.ids].sort(),['g1','g5'],'Sonnet at High or xhigh is not named on Claude Code, as in v1.33.0');
    assert.equal(found.text,V1330_CLAUDE_TWO_OPUS);
  }
  f.publish(f.ruling('r1',f.sonnet,'medium',Date.now()-60000));
  const ticket=f.prepare();f.agent('ex',ticket.marker,f.sonnet,'high');
  const verdict=f.verify(ticket.ticket).out;
  assert.deepEqual([verdict.status,verdict.actual.effort],['mismatch','high'],'a routed expert is still read back with its effort');
});

test('codex #047 F3: the Codex ordinary reminder keeps judging effort',t=>{
  const f=fixture(t,'codex');
  f.agent('g1',null,f.opus,'high');f.agent('g2',null,f.sonnet,'medium');f.agent('g4',null,f.sonnet,'high');
  const found=f.reminder();
  assert.deepEqual([...found.ids].sort(),['g1','g4']);
  assert.match(found.text,/anthropic\/claude-sonnet-5-5／high ×1/);
});

