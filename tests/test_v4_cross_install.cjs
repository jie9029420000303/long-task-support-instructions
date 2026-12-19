// The scripts that read transcripts are the same file on both platforms, so either installation may collect a Claude
// Code task, for example when the cleanup check runs from the other platform. They read who wrote a Claude Code user
// row through guard.cjs inputSource, which until 2026-12-17 only the Claude Code guard had. The Codex installation then
// threw on the first user row: the transcript's usage was dropped as unreadable and the person's acceptance time was
// lost. Both installations must read a Claude Code task the same way.
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const iso=n=>new Date(Date.UTC(2026,1,1,12,0,n)).toISOString();
const json=o=>JSON.stringify(o)+'\n';
const installs=[['codex','codex/.agents'],['claude-code','claude-code/.claude']].map(([name,folder])=>
  [name,path.resolve(__dirname,'..',folder,'skills/long-task-supervisor/scripts')]);

test('both guards read who wrote a Claude Code user row the same way',()=>{
  const [codex,claude]=installs.map(([,dir])=>require(path.join(dir,'guard.cjs')));
  const rows=[
    [{type:'user',message:{content:'請繼續'}},'human'],
    [{type:'user',message:{content:[{type:'text',text:'看一下'}]}},'human'],
    [{type:'user',origin:{kind:'peer'},message:{content:'轉來的訊息'}},'peer'],
    [{type:'user',turnOrigin:'scheduled',message:{content:'排程'}},'scheduled'],
    [{type:'user',message:{content:[{type:'tool_result',tool_use_id:'t',content:'out'}]}},null],
    [{type:'user',origin:{kind:'task-notification'},message:{content:'通知'}},null],
    [{type:'user',isMeta:true,message:{content:'meta'}},null],
    [{type:'user',isCompactSummary:true,message:{content:'摘要'}},null],
    [{type:'user',isSidechain:true,message:{content:'子代理'}},null],
    [{type:'assistant',message:{content:'回覆'}},null]];
  for(const [row,expected] of rows){
    assert.equal(claude.inputSource(row),expected,JSON.stringify(row));
    assert.equal(codex.inputSource?.(row),expected,'Codex guard '+JSON.stringify(row));
  }
  assert.equal(codex.replayed?.({isVisibleInTranscriptOnly:true}),true);
});

// A Claude Code task: one executor turn with a usage receipt and a tool return, and the person's acceptance typed in
// the supervisor chat after the acceptance ticket opened.
function claudeTask(t){
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v4-cross-install-'))),run=path.join(base,'run');
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const project=path.join(base,'projects','task');
  fs.mkdirSync(project,{recursive:true});fs.mkdirSync(path.join(run,'human-qa'),{recursive:true});
  const supervisorId='sup-'+crypto.randomUUID(),executorId='exec-'+crypto.randomUUID();
  const supervisorLog=path.join(project,supervisorId+'.jsonl'),executorLog=path.join(project,executorId+'.jsonl');
  const contract={criteria:[{id:'A',requirement:'A',verify:'A'}]};
  fs.writeFileSync(path.join(run,'contract.json'),JSON.stringify(contract));
  fs.writeFileSync(path.join(run,'binding.json'),JSON.stringify({platform:'claude-code',workflowRevision:4,workflowVersion:11,createdAt:iso(1),
    supervisorId,executorId,supervisorLog,executorLog,allowedRoots:[base],projectRoot:'/跨平台案',contractSha256:sha(JSON.stringify(contract))}));
  fs.writeFileSync(executorLog,json({type:'user',sessionId:executorId,uuid:'turn-1',timestamp:iso(2),message:{content:'開始'}})+
    json({type:'assistant',sessionId:executorId,timestamp:iso(3),requestId:'request-1',message:{model:'claude-sonnet-4-5',id:'message-1',
      content:[{type:'text',text:'ok'}],usage:{input_tokens:5,cache_read_input_tokens:3,cache_creation_input_tokens:2,output_tokens:4}}})+
    json({type:'user',sessionId:executorId,timestamp:iso(4),message:{content:[{type:'tool_result',tool_use_id:'tool-1',content:'結果'}]}}));
  fs.writeFileSync(supervisorLog,json({type:'user',sessionId:supervisorId,uuid:'turn-2',timestamp:iso(6),message:{content:'通過'}}));
  const ticket='a'.repeat(64);
  fs.writeFileSync(path.join(run,'human-qa',ticket+'.json'),JSON.stringify({openedAt:iso(5),session:supervisorId,choice:'通過'}));
  fs.writeFileSync(path.join(run,'daemon-state.json'),JSON.stringify({phase:'watching',resolved:{ev1:{event:{id:'ev1',kind:'submission',at:iso(5)},
    decision:{disposition:'accept',humanQA:{id:ticket}},resolvedAt:iso(7),decisionSha256:sha('decision')}}}));
  return {base,run};
}
for(const [name,scripts] of installs)test(name+' installation collects a Claude Code task: usage turn, tool return and acceptance time',t=>{
  const {base,run}=claudeTask(t);
  const env={...process.env,LONG_TASK_TELEMETRY_DIR:path.join(base,'archive'),HOME:base,CODEX_HOME:base,CLAUDE_CONFIG_DIR:base};
  for(const key of ['LONG_TASK_HOME','LT_USAGE_LOG','CODEX_THREAD_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID'])delete env[key];
  const cli=command=>{
    const r=spawnSync(process.execPath,[path.join(scripts,'telemetry.cjs'),command,'--run',run,'--until',iso(9)],{env,encoding:'utf8',timeout:20000});
    assert.equal(r.status,0,r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.deepEqual(cli('collect').issues.filter(x=>/^(unreadable|malformed):/.test(x)),[]);
  const events=cli('read').events;
  assert.deepEqual(events.filter(e=>e.kind==='native_usage').map(e=>[e.role,e.turn,e.input,e.output]),
    [['executor',sha('turn-1').slice(0,32),10,4]],'the usage belongs to the turn the user row started');
  assert.equal(events.filter(e=>e.kind==='tool_return').length,1);
  assert.deepEqual(events.filter(e=>e.kind==='human_completed').map(e=>e.at),[iso(6)],'the time the person typed the acceptance');
});
