// Drive both installed CLI entry points against isolated, append-only native journals.
// Raw transcript, proxy payload, credential and filesystem canaries must not escape.
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process'),{DatabaseSync}=require('node:sqlite'),crypto=require('node:crypto');
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const iso=n=>new Date(Date.UTC(2026,1,1,12,0,n)).toISOString();
const work=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'native-private-'));
const json=o=>JSON.stringify(o)+'\n';
const secret='PRIVATE-CANARY-秘密';
try{
  for(const platform of ['codex','claude-code']){
    const codex=platform==='codex';
    const scripts=path.resolve(__dirname,'..',codex?'codex/.agents':'claude-code/.claude','skills/long-task-supervisor/scripts');
    const base=path.join(work,platform),run=path.join(base,'run'),archive=path.join(base,'archive'),projects=path.join(base,'projects');
    const project=path.join(projects,'test'),db=path.join(base,'state.sqlite'),usage=path.join(base,'proxy.jsonl');
    const folders=path.join(project,'exec-private','subagents','workflows','w');
    fs.mkdirSync(run,{recursive:true});fs.mkdirSync(folders,{recursive:true});
    const supervisorId='super-private',executorId='exec-private',worker='worker-private';
    const supervisorLog=path.join(project,supervisorId+'.jsonl'),executorLog=path.join(project,executorId+'.jsonl');
    const agent=path.join(folders,'agent-'+worker+'.jsonl');
    const binding={platform,workflowRevision:4,createdAt:iso(2),supervisorId,executorId,supervisorLog,executorLog};
    fs.writeFileSync(path.join(run,'binding.json'),json(binding));
    const history=path.join(run,'dispatch-history.jsonl');
    const dispatch=id=>json({at:iso(3),inFlight:[{id,handle:codex?'agent:/root/abc':'workflow:w:label'}],ready:[],blocked:[]});
    fs.writeFileSync(history,dispatch('PKG'));
    const tool='工具'+secret;
    const count=(n,i,j,c,r)=>json({type:'event_msg',timestamp:iso(n),payload:{type:'token_count',info:{
      total_token_usage:{input_tokens:i,output_tokens:j,cached_input_tokens:c,reasoning_output_tokens:r,total_tokens:i+j}}}});
    const turn=json({type:'turn_context',timestamp:iso(3),payload:{model:'gpt-5.6',turn_id:secret,prompt:secret}});
    const msg=(n,id,i=5)=>json({sessionId:executorId,timestamp:iso(n),type:'assistant',requestId:secret+id,
      message:{model:'claude-sonnet-4-5',id,content:[{text:secret}],usage:{input_tokens:i,cache_read_input_tokens:3,
        cache_creation_input_tokens:2,output_tokens:4,output_tokens_details:{thinking_tokens:1}}}});
    if(codex){
      const state=new DatabaseSync(db);
      state.exec('CREATE TABLE threads(id,rollout_path,created_at_ms,agent_path);CREATE TABLE thread_spawn_edges(parent_thread_id,child_thread_id)');
      for(const [id,file,t,alias] of [[supervisorId,supervisorLog,0,null],[executorId,executorLog,0,null],[worker,agent,3,'/root/abc']])
        state.prepare('INSERT INTO threads VALUES (?,?,?,?)').run(id,file,Date.parse(iso(t)),alias);
      state.prepare('INSERT INTO thread_spawn_edges VALUES (?,?)').run(executorId,worker);state.close();
      fs.writeFileSync(supervisorLog,count(1,20,6,10,1)+count(3,30,10,13,2));
      fs.writeFileSync(executorLog,count(1,20,6,10,1)+turn+count(3,30,10,13,2)+count(4,30,10,13,2)+
        json({timestamp:iso(4),type:'response_item',payload:{type:'function_call_output',id:secret,output:tool}}));
      fs.writeFileSync(agent,turn+count(4,10,4,3,1));
    }else{
      fs.writeFileSync(path.join(folders,'journal.jsonl'),json({type:'started',agentId:worker,label:'label'}));
      fs.writeFileSync(supervisorLog,msg(4,'a').replace(executorId,supervisorId));
      fs.writeFileSync(executorLog,json({type:'user',uuid:secret,timestamp:iso(3),message:{content:secret}})+msg(4,'b')+msg(5,'b')+
        json({type:'user',timestamp:iso(5),message:{content:[{type:'tool_result',tool_use_id:secret,content:tool}]}}));
      fs.writeFileSync(agent,msg(4,'c'));
    }
    const req=(id,t,i=10)=>json({conversationId:sha(worker).slice(0,32),requestId:id,requestBody:secret,timestamp:Date.parse(iso(t)),
      attempts:[{sendCount:2},{sendCount:1}],status:200,servedModel:secret,usage:{inputTokens:i,outputTokens:4,cachedInputTokens:3,reasoningOutputTokens:1}});
    const first=req('q',4);
    fs.writeFileSync(usage,first+first+req('foreign',4).replace(sha(worker).slice(0,32),'unrelated')+req('future',8)+req('late',6).slice(0,-1));
    function cli(command,until=8,ok=true){
      const out=spawnSync(process.execPath,[path.join(scripts,'telemetry.cjs'),command,'--run',run,'--archive',archive,'--db',db,
        '--projects',projects,'--usage',usage,'--until',iso(until)],{encoding:'utf8',timeout:20000});
      assert.equal(out.status,ok?0:1,out.stderr);
      for(const canary of [secret,worker,executorId,supervisorId,work])assert(!out.stdout.includes(canary),'private input in CLI output');
      return JSON.parse(out.stdout);
    }
    assert(cli('collect').issues.some(m=>m.startsWith('partial_line')));
    fs.appendFileSync(usage,'\n');
    cli('collect');
    assert.equal(cli('collect').added,0);
    const {collectUsage}=require(path.join(scripts,'telemetry-usage.cjs'));
    const opts={db,projects,usage:[usage],until:iso(8)};
    const firstRead=collectUsage(run,opts);
    assert.equal(collectUsage(run,{...opts,cache:firstRead.cache}).events.length,0,'out-of-order completion cannot cause replay at a fixed cutoff');
    const {events,conflicts}=cli('read');
    assert.deepEqual(conflicts,[]);
    const native=events.filter(e=>e.kind==='native_usage'),service=events.filter(e=>e.kind==='service_usage');
    assert.equal(native.length,3);
    assert.deepEqual(native.map(e=>e.role).sort(),['executor','supervisor','worker']);
    for(const e of native){assert.deepEqual([e.input,e.cached,e.output,e.reasoning,e.total],[10,3,4,1,14]);}
    assert.equal(native.find(e=>e.role==='worker').pkg,'PKG');
    assert.equal(native.find(e=>e.role==='executor').turn,sha(secret).slice(0,32));
    assert.equal(events.find(e=>e.kind==='tool_return').bytes,Buffer.byteLength(tool));
    assert.equal(service.length,2);assert(service.every(e=>e.retry&&e.sends===3&&e.total===14&&e.pkg==='PKG'));
    const v=cli('report').tasks[0];
    assert.equal(v.summary.usage.native.total,42);
    assert.equal(v.summary.sharedUsage.native.total,28);
    assert.equal(v.packages.find(p=>p.pkg==='PKG').summary.usage.service.total,28);
    assert.equal(cli('verify').ok,true);
    for(const file of fs.readdirSync(path.join(archive,'journal')).filter(f=>f.endsWith('.json'))){
      const data=fs.readFileSync(path.join(archive,'journal',file),'utf8');
      for(const canary of [secret,worker,executorId,supervisorId,work])assert(!data.includes(canary),'checkpoint contains raw data');
    }
    if(!codex){
      fs.appendFileSync(agent,msg(6,'d').replace('"output_tokens":4','"output_tokens":2').replace('"model":','"stop_reason":null,"model":'));
      const interim=cli('collect');
      assert(interim.issues.some(x=>x.startsWith('incomplete_message')));
      assert.equal(cli('read').events.filter(e=>e.kind==='native_usage').length,3);
    }
    fs.appendFileSync(agent,codex?count(7,20,8,6,2):msg(7,'d'));
    fs.appendFileSync(history,dispatch('OTHER'));
    cli('collect',10);
    const changed=cli('read',10);
    assert.equal(changed.events.filter(e=>e.kind==='service_usage').length,3,'cutoff must be recoverable');
    assert.equal(changed.events.filter(e=>e.kind==='native_usage').length,4);
    assert(changed.events.filter(e=>e.role==='worker').every(e=>!e.pkg),'multi-package receipts are shared only');
    fs.appendFileSync(usage,req('q',4,20)+req('inconsistent',9,1));
    cli('collect',10);
    const final=cli('read',10);
    assert.equal(final.conflicts.length,2,'conflicting provider receipt is quarantined, both originals kept');
    assert(final.events.some(e=>e.kind==='service_usage'&&e.total===null));
    const original=fs.readFileSync(agent,'utf8');
    fs.writeFileSync(agent,original.replace(codex?'gpt-5.6':'claude-sonnet-4-5',codex?'gpt-5.7':'claude-sonnet-4-6').replace(codex?'":10,':'":5,',codex?'":11,':'":6,'));
    assert(cli('verify',10,false).native.issues.length,'changed original must fail independent byte readback');
    if(codex){
      fs.writeFileSync(supervisorLog,count(3,20,3,10,1)+count(5,30,5,15,2));
      fs.writeFileSync(executorLog,count(1,30,7,3,1)+count(5,29,8,4,1));
      const missing=collectUsage(run,opts);
      assert(missing.issues.some(x=>x.startsWith('unknown_baseline')));
      assert(missing.issues.some(x=>x.startsWith('counter_inconsistent')));
      assert.deepEqual(missing.events.filter(e=>e.role==='supervisor').map(e=>e.total),[12]);
      assert(!missing.events.some(e=>e.role==='executor'));
    }else{
      fs.writeFileSync(executorLog,msg(5,'bad').replace('"cache_read_input_tokens":3,',''));
      const missing=collectUsage(run,opts);
      assert(missing.issues.some(x=>x.startsWith('usage_unknown')));
      assert(!missing.events.some(e=>e.role==='executor'),'missing cache counters cannot be treated as zero');
    }
    console.log(platform,'native, tool, service, privacy, duplicate, partial tail, cutoff, conflict, package, verify OK');
  }
}finally{fs.rmSync(work,{recursive:true,force:true});}
