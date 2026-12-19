'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process'),{createHash}=require('node:crypto');
const sha=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
for(const platform of ['codex','claude-code'])test(platform+' #047: expert CLI and watcher use the same case decision and native settings',()=>{
  const codex=platform==='codex',dir=path.resolve(__dirname,'..',codex?'codex/.agents':'claude-code/.claude','skills/long-task-supervisor/scripts');
  const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'lt-expert-'));
  const run=path.join(root,'run'),now=new Date(),stamp=()=>new Date().toISOString();
  const sessions=path.join(root,'sessions',String(now.getFullYear()),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0'));
  const write=(name,x)=>fs.writeFileSync(path.join(run,name),JSON.stringify(x));
  const logs=(file,...items)=>fs.writeFileSync(file,items.map(x=>JSON.stringify({timestamp:stamp(),...x})).join('\n')+'\n');
  const opus=(codex?'anthropic/':'')+'claude-opus-5-5',sonnet=(codex?'anthropic/':'')+'claude-sonnet-5-5';
  const executorLog=path.join(root,'exec.jsonl'),contract={criteria:[]},version=sha(contract);
  const binding={workflowVersion:11,workflowRevision:4,platform,executorId:'exec',supervisorId:'sup',executorLog,
    createdAt:stamp(),expertDesk:{id:'case',authorization:'isolated'},contractSha256:version};
  const env={...process.env,CODEX_THREAD_ID:'exec',CLAUDE_SESSION_ID:'exec',CODEX_HOME:root,OPENCODEX_HOME:root,OPENCODEX_MODEL_CATALOG:path.join(run,'catalog.json')};
  const cli=(op,id,expected=0)=>{
    const p=spawnSync(process.execPath,[path.join(dir,'expert-route.cjs'),op,run,id],{env,encoding:'utf8',timeout:8000});
    assert.equal(p.status,expected,p.stderr+' '+p.stdout);
    return p.stdout?JSON.parse(p.stdout):p.stderr;
  };
  const before=process.env.CODEX_HOME;
  process.env.CODEX_HOME=root;
  try{
    fs.mkdirSync(run);fs.mkdirSync(sessions,{recursive:true});fs.mkdirSync(path.join(root,'exec/subagents'),{recursive:true});
    write('contract.json',contract);write('binding.json',binding);write('daemon-state.json',{phase:'watching'});
    write('catalog.json',{models:[opus,sonnet].map(id=>({id,efforts:['high','medium']}))});
    const request={callerId:'exec',questionId:'Q1',deskId:'case',model:sonnet};
    write('request.json',request);
    const prepare=(status=0)=>cli('prepare',path.join(run,'request.json'),status);
    if(codex)logs(path.join(sessions,'rollout-exec.jsonl'),{type:'session_meta',payload:{id:'exec'}},{type:'turn_context',payload:{model:opus,effort:'high'}});
    else logs(executorLog,{type:'assistant',message:{model:opus},effort:'high'});
    const agent=(id,receipt,model,effort)=>{
      if(codex)logs(path.join(sessions,'rollout-'+id+'.jsonl'),{type:'session_meta',payload:{id,thread_source:'subagent',parent_thread_id:'exec',session_id:'exec'}},
        {type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'Message Type: NEW_TASK\nSender: /root\nPayload:\n'+receipt.marker+'\nQ1'}]}},
        {type:'turn_context',payload:{model,effort}});
      else logs(path.join(root,'exec/subagents/agent-'+id+'.jsonl'),{type:'user',message:{content:receipt.marker+'\nQ1'}},{type:'assistant',message:{model},effort});
    };
    const reminder=(reported=[])=>require(dir+'/execution-wake.cjs').modelReminder(require(dir+'/pace.cjs').agentRuns(binding),{run,binding,reported,mainModel:opus});
    const session=codex?'CODEX_THREAD_ID':'CLAUDE_SESSION_ID';
    delete env[session];
    assert.match(prepare(1),/呼叫者識別/);
    env[session]='outsider';
    assert.match(prepare(1),/呼叫者識別/);
    assert.equal(fs.readdirSync(run).some(x=>x.startsWith('expert-')),false);
    env[session]='exec';
    const initial=prepare();
    assert.equal(initial.model,opus);assert.equal(initial.basis,'caller');
    agent('a',initial,opus,'high');
    assert.equal(cli('verify',initial.ticket).status,'matched');assert.equal(reminder(),null);
    const decision={disposition:'reply',eventId:'r',expertModel:{deskId:'case',version,model:sonnet,effort:'medium',reason:'本案裁決'}};
    const publish=()=>write('daemon-state.json',{phase:'watching',resolved:{r:{event:{id:'r'},decision,resolvedAt:stamp(),decisionSha256:sha(decision)}}});
    publish();
    const chosen=prepare();assert.equal(chosen.model,sonnet);assert.equal(chosen.effort,'medium');
    agent('b',chosen,opus,'high');
    assert.equal(cli('verify',chosen.ticket,1).status,'mismatch');
    assert.deepEqual(reminder().ids,['b']);assert.equal(reminder(['b']),null);
    const correct=prepare();agent('c',correct,sonnet,'medium');assert.equal(cli('verify',correct.ticket).status,'matched');
    const unknown=prepare();agent('d',unknown,sonnet,undefined);assert.equal(cli('verify',unknown.ticket,1).status,'unverified');
    agent('regular',{marker:'expert'},opus,'high');assert.deepEqual(reminder(['b']).ids,['regular']);
    decision.expertModel.version='old';publish();assert.equal(prepare().model,opus);
    decision.expertModel.version=version;decision.expertModel.model='claude-haiku-5';publish();assert.match(prepare(1),/專家/);
    write('PAUSED.json',{});assert.match(prepare(1),/暫停/);
  }finally{if(before===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=before;fs.rmSync(root,{recursive:true,force:true});}
});
