const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process');
const scripts=path.resolve(__dirname,'../claude-code/.claude/skills/long-task-supervisor/scripts');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const line=(file,value)=>fs.appendFileSync(file,JSON.stringify(value)+'\n');
async function until(check,ms=6000){const end=Date.now()+ms;while(Date.now()<end){if(check())return;await new Promise(resolve=>setTimeout(resolve,50));}throw Error('Timed out waiting for desktop watcher');}

test('legacy detached runner cannot start a hidden CLI mainline',()=>{
  assert.throws(()=>execFileSync(process.execPath,[path.join(scripts,'run-watch.cjs')],{stdio:'pipe'}),/Command failed/);
});

test('stopped legacy run exits cleanly before desktop binding validation',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'claude-stopped-watch-'));
  try{
    fs.writeFileSync(path.join(root,'binding.json'),JSON.stringify({platform:'claude-code'}));
    fs.writeFileSync(path.join(root,'daemon-state.json'),JSON.stringify({phase:'error',executorOffset:0}));
    fs.writeFileSync(path.join(root,'STOP'),'stopped\n');
    execFileSync(process.execPath,[path.join(scripts,'claude-watch.cjs'),root],{stdio:'pipe'});
    const state=JSON.parse(fs.readFileSync(path.join(root,'daemon-state.json'),'utf8'));
    assert.equal(state.phase,'stopped');
    assert.equal(fs.existsSync(path.join(root,'watcher.lock')),false);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('desktop watcher ignores a thinking-only end_turn and wakes on the real event',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'claude-desktop-watch-'));
  const project=path.join(root,'claude-config','projects','qa');fs.mkdirSync(project,{recursive:true});
  const source=path.join(root,'source.md');fs.writeFileSync(source,'QA criterion\n');
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID(),marker='LONG_TASK_BIND:'+crypto.randomUUID();
  const supervisorLog=path.join(project,supervisorId+'.jsonl'),executorLog=path.join(project,executorId+'.jsonl');
  line(supervisorLog,{type:'user',sessionId:supervisorId,cwd:root,entrypoint:'claude-desktop'});
  line(executorLog,{type:'user',sessionId:executorId,cwd:root,entrypoint:'claude-desktop',message:{content:[{type:'text',text:marker+' test'}]}});
  const input=path.join(root,'input.json'),run=path.join(root,'run');
  fs.writeFileSync(input,JSON.stringify({dispatchAudit:false,loginSites:[],deploy:null,projectRoot:root,allowedRoots:[root],supervisorId,
    supervisorDesktopId:'local_'+crypto.randomUUID(),executorId,executorDesktopId:'local_'+crypto.randomUUID(),
    executorMarker:marker,executorPrompt:marker+' test',contract:{goal:'Test desktop event',authorization:'Isolated QA',
      criteria:[{id:'A1',requirement:'Valid event',source:'source.md:1',verify:'Read transcript'}],sources:[{path:source,sha256:sha(source)}]}}));
  const env={...process.env,CLAUDE_WATCH_SETTLE_MS:'600',CLAUDE_CONFIG_DIR:path.join(root,'claude-config'),CLAUDE_SESSION_ID:supervisorId};
  execFileSync(process.execPath,[path.join(scripts,'supervise.cjs'),'init',run,input],{env});
  const child=spawn(process.execPath,[path.join(scripts,'claude-watch.cjs'),run],{env,stdio:['ignore','pipe','pipe']});
  let output='',errors='';child.stdout.on('data',chunk=>output+=chunk);child.stderr.on('data',chunk=>errors+=chunk);
  try{
    await until(()=>fs.existsSync(path.join(run,'native-ready.json')));
    const messageId='msg-'+crypto.randomUUID();
    line(executorLog,{type:'assistant',uuid:crypto.randomUUID(),message:{id:messageId,content:[{type:'thinking',thinking:'',signature:'x'}],stop_reason:'end_turn'}});
    await new Promise(resolve=>setTimeout(resolve,250));
    assert.equal(JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json'))).pending,null);
    line(executorLog,{type:'assistant',uuid:crypto.randomUUID(),message:{id:messageId,
      content:[{type:'text',text:'Still working.\nLONG_TASK_EVENT {"kind":"progress","nextAction":"Run QA"}'}],stop_reason:'end_turn'}});
    await until(()=>JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json'))).pending?.kind==='progress');
    await until(()=>/LONG_TASK_WAKE/.test(output)||child.exitCode!==null);
    const state=JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json')));
    assert.equal(state.pending.nextAction,'Run QA');
    assert.match(output,/LONG_TASK_WAKE/);
    assert.equal(errors,'');
  }finally{child.kill('SIGTERM');fs.rmSync(root,{recursive:true,force:true});}
});

test('earlier turn text cannot make a thinking row swallow the real final question',async()=>{
  // Trimmed rows 241-243 of a real Goal II desktop transcript: both final blocks have one message.id.
  const rows=fs.readFileSync(path.join(__dirname,'fixtures/claude-final-three-rows.jsonl'),'utf8').trim().split('\n');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'claude-final-boundary-'));
  const project=path.join(root,'claude-config','projects','qa');fs.mkdirSync(project,{recursive:true});
  const source=path.join(root,'source.md');fs.writeFileSync(source,'Criterion\n');
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID(),marker='LONG_TASK_BIND:'+crypto.randomUUID();
  const executorLog=path.join(project,executorId+'.jsonl');
  line(path.join(project,supervisorId+'.jsonl'),{type:'user',sessionId:supervisorId,cwd:root,entrypoint:'claude-desktop'});
  line(executorLog,{type:'user',sessionId:executorId,cwd:root,entrypoint:'claude-desktop',
    message:{content:[{type:'text',text:marker+' test'}]}});
  const input=path.join(root,'input.json'),run=path.join(root,'run');
  fs.writeFileSync(input,JSON.stringify({dispatchAudit:false,loginSites:[],deploy:null,projectRoot:root,allowedRoots:[root],supervisorId,
    supervisorDesktopId:'local_'+crypto.randomUUID(),executorId,executorDesktopId:'local_'+crypto.randomUUID(),
    executorMarker:marker,executorPrompt:marker+' test',contract:{goal:'Catch final question',authorization:'Isolated QA',
      criteria:[{id:'A1',requirement:'Final question must reach supervisor',source:'source.md:1',verify:'Replay transcript'}],
      sources:[{path:source,sha256:sha(source)}]}}));
  const env={...process.env,CLAUDE_WATCH_SETTLE_MS:'600',CLAUDE_CONFIG_DIR:path.join(root,'claude-config'),CLAUDE_SESSION_ID:supervisorId};
  execFileSync(process.execPath,[path.join(scripts,'supervise.cjs'),'init',run,input],{env});
  const child=spawn(process.execPath,[path.join(scripts,'claude-watch.cjs'),run],{env,stdio:['ignore','pipe','pipe']});
  let errors='';child.stderr.on('data',chunk=>errors+=chunk);
  try{
    await until(()=>fs.existsSync(path.join(run,'native-ready.json')));
    // A previous assistant message in the same turn supplies text before the final thinking block.
    line(executorLog,{type:'assistant',uuid:crypto.randomUUID(),message:{id:'msg_earlier_tool',
      stop_reason:'tool_use',content:[{type:'text',text:'Previous progress before tools'}]}});
    fs.appendFileSync(executorLog,rows[0]+'\n');
    await new Promise(resolve=>setTimeout(resolve,200));
    assert.equal(JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json'))).pending,null);
    fs.appendFileSync(executorLog,rows[1]+'\n');
    const finalOffset=fs.statSync(executorLog).size;
    fs.appendFileSync(executorLog,rows[2]+'\n');
    line(executorLog,{type:'assistant',uuid:crypto.randomUUID(),message:{id:'msg_next',
      stop_reason:'tool_use',content:[{type:'text',text:'Next message'}]}});
    await until(()=>JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json'))).pending?.id==='42079699-079a-4eea-8d3b-22c1b96aaf73');
    const state=JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json')));
    assert.equal(state.pending.kind,'question');
    assert.equal(state.pending.text.includes('Previous progress before tools'),false);
    assert.equal(state.executorOffset,finalOffset);
    assert.equal(errors,'');
  }finally{child.kill('SIGTERM');fs.rmSync(root,{recursive:true,force:true});}
});

test('replayed unregistered progress reaches the supervisor at once instead of waiting out its declared minutes',async()=>{
  // A desktop supervisor can reconnect after a missed background wake. An unregistered progress has no direct path back to
  // a Claude executor, so it goes to the supervisor at once, whatever its waitMinutes (Jay 2026-11-08).
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'claude-replayed-wait-'));
  const project=path.join(root,'claude-config','projects','qa');fs.mkdirSync(project,{recursive:true});
  const source=path.join(root,'source.md');fs.writeFileSync(source,'Criterion\n');
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID(),marker='LONG_TASK_BIND:'+crypto.randomUUID();
  const executorLog=path.join(project,executorId+'.jsonl');
  line(path.join(project,supervisorId+'.jsonl'),{type:'user',sessionId:supervisorId,cwd:root,entrypoint:'claude-desktop'});
  line(executorLog,{type:'user',sessionId:executorId,cwd:root,entrypoint:'claude-desktop',
    message:{content:[{type:'text',text:marker+' test'}]}});
  const input=path.join(root,'input.json'),run=path.join(root,'run');
  fs.writeFileSync(input,JSON.stringify({dispatchAudit:false,loginSites:[],deploy:null,projectRoot:root,allowedRoots:[root],supervisorId,
    supervisorDesktopId:'local_'+crypto.randomUUID(),executorId,executorDesktopId:'local_'+crypto.randomUUID(),
    executorMarker:marker,executorPrompt:marker+' test',contract:{goal:'Keep wait deadlines',authorization:'Isolated QA',
      criteria:[{id:'A1',requirement:'Replay does not postpone a wake',source:'source.md:1',verify:'Replay old progress'}],
      sources:[{path:source,sha256:sha(source)}]}}));
  const env={...process.env,CLAUDE_WATCH_SETTLE_MS:'150',CLAUDE_CONFIG_DIR:path.join(root,'claude-config'),CLAUDE_SESSION_ID:supervisorId};
  execFileSync(process.execPath,[path.join(scripts,'supervise.cjs'),'init',run,input],{env});
  const writtenAt=new Date(Date.now()-120000).toISOString(),id=crypto.randomUUID();
  line(executorLog,{type:'assistant',uuid:id,timestamp:writtenAt,message:{id:'msg_old_progress',
    stop_reason:'end_turn',content:[{type:'text',text:'Background work still running.\n'+
      'LONG_TASK_EVENT {"kind":"progress","nextAction":"Check the job","waitMinutes":60}'}]}});
  const child=spawn(process.execPath,[path.join(scripts,'claude-watch.cjs'),run],{env,stdio:['ignore','pipe','pipe']});
  let errors='';child.stderr.on('data',chunk=>errors+=chunk);
  try{
    await until(()=>JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json'))).pending?.kind==='progress');
    const state=JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json')));
    assert.equal(state.pending.id,id);
    assert.equal(state.pending.nextAction,'Check the job');
    assert.ok(!state.progressWait,'no silent wait is registered for an unregistered progress');
    assert.equal(errors,'');
  }finally{child.kill('SIGTERM');fs.rmSync(root,{recursive:true,force:true});}
});

test('real split-turn rows produce one event per reply and delivery works without rg',async()=>{
  // Structural rows from Gateway executor transcript lines 241-242 and 294-295; private text is redacted.
  const rows=fs.readFileSync(path.join(__dirname,'fixtures/claude-split-end-turn.jsonl'),'utf8').trim().split('\n');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'claude-real-split-'));
  const project=path.join(root,'claude-config','projects','qa'),emptyBin=path.join(root,'empty-bin');
  fs.mkdirSync(project,{recursive:true});fs.mkdirSync(emptyBin);
  const source=path.join(root,'source.md');fs.writeFileSync(source,'Criterion\n');
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID(),marker='LONG_TASK_BIND:'+crypto.randomUUID();
  const executorLog=path.join(project,executorId+'.jsonl');
  line(path.join(project,supervisorId+'.jsonl'),{type:'user',sessionId:supervisorId,cwd:root,entrypoint:'claude-desktop'});
  line(executorLog,{type:'user',sessionId:executorId,cwd:root,entrypoint:'claude-desktop',
    message:{content:[{type:'text',text:marker+' test'}]}});
  const input=path.join(root,'input.json'),run=path.join(root,'run');
  fs.writeFileSync(input,JSON.stringify({dispatchAudit:false,loginSites:[],deploy:null,projectRoot:root,allowedRoots:[root],supervisorId,
    supervisorDesktopId:'local_'+crypto.randomUUID(),executorId,executorDesktopId:'local_'+crypto.randomUUID(),
    executorMarker:marker,executorPrompt:marker+' test',contract:{goal:'Check real split rows',authorization:'Isolated QA',
      criteria:[{id:'A1',requirement:'One event per reply',source:'source.md:1',verify:'Replay transcript'}],
      sources:[{path:source,sha256:sha(source)}]}}));
  const env={...process.env,PATH:emptyBin,CLAUDE_WATCH_SETTLE_MS:'150',CLAUDE_CONFIG_DIR:path.join(root,'claude-config'),CLAUDE_SESSION_ID:supervisorId};
  const script=path.join(scripts,'supervise.cjs');
  execFileSync(process.execPath,[script,'init',run,input],{env});
  const start=()=>spawn(process.execPath,[path.join(scripts,'claude-watch.cjs'),run],{env,stdio:['ignore','pipe','pipe']});
  let child;
  try{
    child=start();
    await until(()=>fs.existsSync(path.join(run,'native-ready.json')));
    fs.appendFileSync(executorLog,rows.slice(0,2).join('\n')+'\n');
    await until(()=>JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json'))).pending?.id==='42079699-079a-4eea-8d3b-22c1b96aaf73');
    await until(()=>!fs.existsSync(path.join(run,'watcher.lock')));
    let state=JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json')));
    assert.equal(state.pending.kind,'question');
    assert.equal(state.seen.includes('c041fcdd-a2d6-48aa-a5db-2839b16203e7'),false);
    const eventId=state.pending.id,deliveryMarker='LONG_TASK_DELIVERY:'+eventId;
    line(executorLog,{type:'user',origin:{kind:'agent'},message:{content:[{type:'text',text:deliveryMarker+'\nContinue'}]}});
    const decisionFile=path.join(root,'decision.json');
    fs.writeFileSync(decisionFile,JSON.stringify({eventId,disposition:'reply',reply:'Continue',
      delivery:{marker:deliveryMarker,status:'delivered',messageId:'desktop-message-1'}}));
    const decided=JSON.parse(execFileSync(process.execPath,[script,'decision',run,decisionFile],{env,encoding:'utf8'}));
    assert.equal(decided.processed,true);
    child=start();
    await until(()=>JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json'))).phase==='watching');
    fs.appendFileSync(executorLog,rows.slice(2).join('\n')+'\n');
    await until(()=>JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json'))).pending?.id==='5ad8c754-fc83-4ee7-ad8c-94a0950745d7');
    state=JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json')));
    assert.deepEqual(state.seen,[eventId]);
    assert.equal(state.pending.kind,'question');
  }finally{child?.kill('SIGTERM');fs.rmSync(root,{recursive:true,force:true});}
});

test('a waiting reply with a merge approval block wakes the supervisor immediately',async()=>{
  // Redacted structure of the Rillet executor reply that was silently treated as background waiting.
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'rillet-waiting-block-'));
  const project=path.join(root,'claude-config','projects','qa');fs.mkdirSync(project,{recursive:true});
  const source=path.join(root,'source.md');fs.writeFileSync(source,'Criterion\n');
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID(),marker='LONG_TASK_BIND:'+crypto.randomUUID();
  const executorLog=path.join(project,executorId+'.jsonl');
  line(path.join(project,supervisorId+'.jsonl'),{type:'user',sessionId:supervisorId,cwd:root,entrypoint:'claude-desktop'});
  line(executorLog,{type:'user',sessionId:executorId,cwd:root,entrypoint:'claude-desktop',message:{content:[{type:'text',text:marker}]}});
  const run=path.join(root,'run'),input=path.join(root,'input.json');
  fs.writeFileSync(input,JSON.stringify({dispatchAudit:false,loginSites:[],deploy:null,projectRoot:root,allowedRoots:[root],supervisorId,
    supervisorDesktopId:'local_'+crypto.randomUUID(),executorId,executorDesktopId:'local_'+crypto.randomUUID(),executorMarker:marker,
    executorPrompt:marker+' test',contract:{goal:'Catch actionable waiting reply',authorization:'Isolated QA',
      criteria:[{id:'A1',requirement:'Review blocked merge',source:'source.md:1',verify:'Replay transcript'}],
      sources:[{path:source,sha256:sha(source)}]}}));
  const env={...process.env,CLAUDE_WATCH_SETTLE_MS:'150',CLAUDE_CONFIG_DIR:path.join(root,'claude-config'),CLAUDE_SESSION_ID:supervisorId};
  execFileSync(process.execPath,[path.join(scripts,'supervise.cjs'),'init',run,input],{env});
  const child=spawn(process.execPath,[path.join(scripts,'claude-watch.cjs'),run],{env,stdio:['ignore','pipe','pipe']});
  try{
    await until(()=>fs.existsSync(path.join(run,'native-ready.json')));
    const id=crypto.randomUUID(),messageId='msg-rillet-block';
    line(executorLog,{type:'assistant',uuid:crypto.randomUUID(),message:{id:messageId,
      content:[{type:'thinking',thinking:'[redacted]'}],stop_reason:'end_turn'}});
    line(executorLog,{type:'assistant',uuid:id,message:{id:messageId,stop_reason:'end_turn',content:[{type:'text',text:
      '需要 Jay 決定的阻塞（最急）：PR #26 合併 develop 被自動化權限審查擋下。背景子代理仍在跑。\n'+
      'LONG_TASK_EVENT {"kind":"waiting","nextAction":"等 WP-W1 回報；同時等 Jay 對 P-3 合併發版的授權"}'}]}});
    await until(()=>JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json'))).pending?.id===id);
    const state=JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json')));
    assert.equal(state.pending.kind,'blocked');
    assert.match(state.pending.text,/權限審查擋下/);
  }finally{child.kill('SIGTERM');fs.rmSync(root,{recursive:true,force:true});}
});

test('Claude observe clears a known approval block without delivery and the next question is watched',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'claude-observe-'));
  const project=path.join(root,'claude-config','projects','qa');fs.mkdirSync(project,{recursive:true});
  const source=path.join(root,'source.md');fs.writeFileSync(source,'Criterion\n');
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID(),marker='LONG_TASK_BIND:'+crypto.randomUUID();
  const executorLog=path.join(project,executorId+'.jsonl');
  line(path.join(project,supervisorId+'.jsonl'),{type:'user',sessionId:supervisorId,cwd:root,entrypoint:'claude-desktop'});
  line(executorLog,{type:'user',sessionId:executorId,cwd:root,entrypoint:'claude-desktop',message:{content:[{type:'text',text:marker}]}});
  const run=path.join(root,'run'),input=path.join(root,'input.json');
  fs.writeFileSync(input,JSON.stringify({dispatchAudit:false,loginSites:[],deploy:null,projectRoot:root,allowedRoots:[root],supervisorId,supervisorDesktopId:'local_'+crypto.randomUUID(),executorId,executorDesktopId:'local_'+crypto.randomUUID(),executorMarker:marker,executorPrompt:marker+' test',contract:{goal:'Observe known approval',authorization:'Isolated QA',criteria:[{id:'A1',requirement:'Watch next event',source:'source.md:1',verify:'Replay transcript'}],sources:[{path:source,sha256:sha(source)}]}}));
  const env={...process.env,CLAUDE_WATCH_SETTLE_MS:'120',CLAUDE_CONFIG_DIR:path.join(root,'claude-config'),CLAUDE_SESSION_ID:supervisorId};
  const script=path.join(scripts,'supervise.cjs');execFileSync(process.execPath,[script,'init',run,input],{env});
  const first=crypto.randomUUID();
  line(executorLog,{type:'assistant',uuid:first,timestamp:new Date().toISOString(),message:{id:'msg-block',stop_reason:'end_turn',content:[{type:'text',text:'PR #26 still needs Jay approval.\nLONG_TASK_EVENT {"kind":"blocked"}'}]}});
  let child=spawn(process.execPath,[path.join(scripts,'claude-watch.cjs'),run],{env,stdio:['ignore','pipe','pipe']});
  try {
    await until(()=>JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json'))).pending?.id===first);
    await until(()=>!fs.existsSync(path.join(run,'watcher.lock')));
    const ledgerChange=path.join(root,'ledger.json');
    fs.writeFileSync(ledgerChange,JSON.stringify({raise:[{key:'merge-pr-26',kind:'user_action',ask:'Merge PR #26 into develop',recommend:'Wait for approval',why:'The fixture requires a human decision',technical:false}]}));
    execFileSync(process.execPath,[script,'pending',run,ledgerChange],{env,stdio:'pipe'});
    const decision=path.join(root,'observe.json');
    fs.writeFileSync(decision,JSON.stringify({eventId:first,disposition:'observe',reason:'Approval is already pending and no executor response is needed.'}));
    const result=JSON.parse(execFileSync(process.execPath,[script,'decision',run,decision],{env,encoding:'utf8'}));
    assert.equal(result.processed,true);
    let state=JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json')));
    assert.equal(state.pending,null);assert.equal(state.phase,'idle');
    assert.equal(JSON.parse(fs.readFileSync(path.join(run,'pending-decisions.json'))).items[0].status,'open');
    assert.equal(state.resolved[first].decision.disposition,'observe');
    assert.equal(fs.readFileSync(executorLog,'utf8').includes('LONG_TASK_DELIVERY:'+first),false);
    child=spawn(process.execPath,[path.join(scripts,'claude-watch.cjs'),run],{env,stdio:['ignore','pipe','pipe']});
    await until(()=>JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json'))).phase==='watching');
    const second=crypto.randomUUID();
    line(executorLog,{type:'assistant',uuid:second,timestamp:new Date().toISOString(),message:{id:'msg-question',stop_reason:'end_turn',content:[{type:'text',text:'A new independent question.\nLONG_TASK_EVENT {"kind":"question"}'}]}});
    await until(()=>JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json'))).pending?.id===second);
    state=JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json')));assert.equal(state.pending.kind,'question');
  } finally {child?.kill('SIGTERM');fs.rmSync(root,{recursive:true,force:true});}
});

test('Claude observe honors an existing STOP without consuming the pending event',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'claude-observe-stop-'));
  const project=path.join(root,'claude-config','projects','qa');fs.mkdirSync(project,{recursive:true});
  const source=path.join(root,'source.md');fs.writeFileSync(source,'Criterion\n');
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID(),marker='LONG_TASK_BIND:'+crypto.randomUUID();
  const executorLog=path.join(project,executorId+'.jsonl');
  line(path.join(project,supervisorId+'.jsonl'),{type:'user',sessionId:supervisorId,cwd:root,entrypoint:'claude-desktop'});
  line(executorLog,{type:'user',sessionId:executorId,cwd:root,entrypoint:'claude-desktop',message:{content:[{type:'text',text:marker}]}});
  const run=path.join(root,'run'),input=path.join(root,'input.json');
  fs.writeFileSync(input,JSON.stringify({dispatchAudit:false,loginSites:[],deploy:null,projectRoot:root,allowedRoots:[root],supervisorId,supervisorDesktopId:'local_'+crypto.randomUUID(),executorId,executorDesktopId:'local_'+crypto.randomUUID(),executorMarker:marker,executorPrompt:marker+' test',contract:{goal:'Keep STOP authoritative',authorization:'Isolated QA',criteria:[{id:'A1',requirement:'Do not consume pending after STOP',source:'source.md:1',verify:'Read state'}],sources:[{path:source,sha256:sha(source)}]}}));
  const env={...process.env,CLAUDE_WATCH_SETTLE_MS:'120',CLAUDE_CONFIG_DIR:path.join(root,'claude-config'),CLAUDE_SESSION_ID:supervisorId};
  const script=path.join(scripts,'supervise.cjs');execFileSync(process.execPath,[script,'init',run,input],{env});
  const eventId=crypto.randomUUID();
  line(executorLog,{type:'assistant',uuid:eventId,timestamp:new Date().toISOString(),message:{id:'msg-block',stop_reason:'end_turn',content:[{type:'text',text:'PR #26 still needs Jay approval.\nLONG_TASK_EVENT {"kind":"blocked"}'}]}});
  const child=spawn(process.execPath,[path.join(scripts,'claude-watch.cjs'),run],{env,stdio:['ignore','pipe','pipe']});
  try {
    await until(()=>JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json'))).pending?.id===eventId);
    await until(()=>!fs.existsSync(path.join(run,'watcher.lock')));
    const before=JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json')));
    fs.writeFileSync(path.join(run,'STOP'),'stop\n');
    const decision=path.join(root,'observe.json');
    fs.writeFileSync(decision,JSON.stringify({eventId,disposition:'observe',reason:'Record the known approval while honoring STOP.'}));
    const result=JSON.parse(execFileSync(process.execPath,[script,'decision',run,decision],{env,encoding:'utf8'}));
    assert.equal(result.processed,false);assert.match(result.reason,/stopped/i);
    const state=JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json')));
    assert.equal(state.phase,'stopped');assert.deepEqual(state.pending,before.pending);
    assert.deepEqual(state.seen,before.seen);assert.equal(state.resolved?.[eventId],undefined);
  } finally {child.kill('SIGTERM');fs.rmSync(root,{recursive:true,force:true});}
});

function boundRun(prefix,{dispatchAudit=false}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),prefix));
  const project=path.join(root,'claude-config','projects','qa');fs.mkdirSync(project,{recursive:true});
  const source=path.join(root,'source.md');fs.writeFileSync(source,'Criterion\n');
  const supervisorId=crypto.randomUUID(),executorId=crypto.randomUUID(),marker='LONG_TASK_BIND:'+crypto.randomUUID();
  const executorLog=path.join(project,executorId+'.jsonl');
  line(path.join(project,supervisorId+'.jsonl'),{type:'user',sessionId:supervisorId,cwd:root,entrypoint:'claude-desktop'});
  line(executorLog,{type:'user',sessionId:executorId,cwd:root,entrypoint:'claude-desktop',message:{content:[{type:'text',text:marker}]}});
  const run=path.join(root,'run'),input=path.join(root,'input.json');
  fs.writeFileSync(input,JSON.stringify({dispatchAudit,loginSites:[],deploy:null,projectRoot:root,allowedRoots:[root],supervisorId,supervisorDesktopId:'local_'+crypto.randomUUID(),executorId,executorDesktopId:'local_'+crypto.randomUUID(),executorMarker:marker,executorPrompt:marker+' test',contract:{goal:'Root-cause regression',authorization:'Isolated QA',criteria:[{id:'A1',requirement:'Watch events',source:'source.md:1',verify:'Replay transcript'}],sources:[{path:source,sha256:sha(source)}]}}));
  const env={...process.env,CLAUDE_WATCH_SETTLE_MS:'120',CLAUDE_CONFIG_DIR:path.join(root,'claude-config'),CLAUDE_SESSION_ID:supervisorId};
  execFileSync(process.execPath,[path.join(scripts,'supervise.cjs'),'init',run,input],{env});
  const state=()=>JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json')));
  const watch=()=>spawn(process.execPath,[path.join(scripts,'claude-watch.cjs'),run],{env,stdio:['ignore','pipe','pipe']});
  const supervise=(...args)=>execFileSync(process.execPath,[path.join(scripts,'supervise.cjs'),...args],{env,encoding:'utf8',stdio:'pipe'});
  return {root,run,env,executorLog,state,watch,supervise};
}

test('a queued reply to a busy executor does not freeze the run and is confirmed when the held message lands',async()=>{
  // The desktop host holds a message for a busy executor until its turn ends (desktop docs). Requiring the
  // transcript row at decision time left the pending event stuck and blocked every later executor event.
  const f=boundRun('claude-queued-delivery-');
  const first=crypto.randomUUID();
  line(f.executorLog,{type:'assistant',uuid:first,timestamp:new Date().toISOString(),message:{id:'msg-q1',stop_reason:'end_turn',content:[{type:'text',text:'Which value should I write?\nLONG_TASK_EVENT {"kind":"question"}'}]}});
  let child=f.watch();
  try{
    await until(()=>f.state().pending?.id===first);
    await until(()=>!fs.existsSync(path.join(f.run,'watcher.lock')));
    const marker='LONG_TASK_DELIVERY:'+first;
    const claimed=path.join(f.root,'delivered.json');
    fs.writeFileSync(claimed,JSON.stringify({eventId:first,disposition:'reply',reply:'Use BLUE.',delivery:{marker,status:'delivered',messageId:'msg-delivered'}}));
    assert.throws(()=>f.supervise('decision',f.run,claimed),/Command failed/,'a delivered claim still needs the transcript row');
    const queued=path.join(f.root,'queued.json');
    fs.writeFileSync(queued,JSON.stringify({eventId:first,disposition:'reply',reply:'Use BLUE.',delivery:{marker,status:'queued',messageId:'msg-queued'}}));
    assert.equal(JSON.parse(f.supervise('decision',f.run,queued)).processed,true);
    assert.equal(f.state().pending,null);
    assert.deepEqual(JSON.parse(f.supervise('status',f.run)).unconfirmedDeliveries,[first],'queued is not yet read');
    child=f.watch();
    await until(()=>f.state().phase==='watching');
    line(f.executorLog,{type:'attachment',uuid:crypto.randomUUID(),attachment:{type:'queued_command',prompt:'<cross-session-message from="local_x">\n'+marker+'\nUse BLUE.\n</cross-session-message>'}});
    await until(()=>f.state().confirmedDeliveries?.[first]);
    assert.deepEqual(JSON.parse(f.supervise('status',f.run)).unconfirmedDeliveries,[]);
    const second=crypto.randomUUID();
    line(f.executorLog,{type:'assistant',uuid:second,timestamp:new Date().toISOString(),message:{id:'msg-s1',stop_reason:'end_turn',content:[{type:'text',text:'A later question.\nLONG_TASK_EVENT {"kind":"question"}'}]}});
    await until(()=>f.state().pending?.id===second);
  }finally{child.kill('SIGTERM');fs.rmSync(f.root,{recursive:true,force:true});}
});

test('an executor reply already in the transcript reaches the supervisor before a missing-snapshot audit',async()=>{
  // Auditing first made every new run wake on snapshot_missing while a real blocked reply waited a full cycle.
  const f=boundRun('claude-reply-first-',{dispatchAudit:true});
  const blocked=crypto.randomUUID();
  line(f.executorLog,{type:'assistant',uuid:blocked,timestamp:new Date().toISOString(),message:{id:'msg-b1',stop_reason:'end_turn',content:[{type:'text',text:'I need authorization first.\nLONG_TASK_EVENT {"kind":"blocked"}'}]}});
  const child=f.watch();
  try{
    await until(()=>f.state().pending);
    assert.equal(f.state().pending.id,blocked);
    assert.equal(f.state().pending.kind,'blocked');
  }finally{child.kill('SIGTERM');fs.rmSync(f.root,{recursive:true,force:true});}
});
