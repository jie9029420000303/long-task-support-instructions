'use strict';
// Synthetic native rollouts only; no real conversation record or project data is read or copied.
// Why it matters: a subagent that starts work with no start permit must be listed by action-observation.cjs inspect(),
// or the reconciliation of parallel development misses it and a package is worked twice or never accounted for. On
// 2026-12-17 WEB 68 to 70 ran in parallel with no permit. Their briefs came in the Codex multi-agent shape, which keeps
// only a header in the text part and the brief itself in an encrypted_content part, so a reader of fixed fields saw no
// package and listed none of the three. The same opening carries an expert's ticket (expert-route.cjs), whose model check
// is skipped for an expert nobody recognizes.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const os=require('node:os'),crypto=require('node:crypto');
const ids=['WP-WEB-68','WP-WEB-69','WP-WEB-70'],REASON='平台已開工，查無本次啟動許可';
const stamp=n=>new Date(Date.UTC(2026,11,17,2,45,n)).toISOString();
const agentName=id=>id.toLowerCase().replaceAll('-','_');
const header=id=>'Message Type: NEW_TASK\nTask name: /root/'+agentName(id)+'\nSender: /root\nPayload:\n\n';
const brief=id=>'你是子代理 /root/'+agentName(id)+'，工作包 '+id+'（頁面整理）。完成後回報。';
const delivered=(id,parts)=>[{type:'response_item',payload:{type:'agent_message',author:'/root',recipient:'/root/'+agentName(id),content:parts}}];
// The multi-agent opening: a header text part, then the brief in an encrypted_content part.
const split=(id,body=brief(id))=>delivered(id,[{type:'input_text',text:header(id)},{type:'encrypted_content',encrypted_content:body}]);
// Real ciphertext is base64: URL-safe, as in a Fernet token, or standard. Package names can sit inside its tokens only.
const noise=(seed,encoding)=>crypto.createHash('sha512').update(seed).digest(encoding);
const urlSafe='gAAAAAB'+noise('a','base64url')+'aWP-WEB-68'+noise('b','base64url')+'XpackageIdWP-WEB-69'+noise('c','base64url');
const standard=noise('d','base64')+noise('e','base64');
const temp=t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lt-opening-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;};
function codexRollout(dir,id,opening){
  const name=agentName(id)+'-'+crypto.randomUUID(),file=path.join(dir,'rollout-'+name+'.jsonl');
  const rows=[{type:'session_meta',payload:{id:name,agent_path:'/root/'+agentName(id),thread_source:'subagent'}},
    {type:'event_msg',payload:{type:'task_started',turn_id:'turn-'+name}},...opening,
    {type:'response_item',payload:{type:'function_call',call_id:'call-'+name,name:'exec_command',arguments:JSON.stringify({cmd:'ls'})}},
    {type:'response_item',payload:{type:'function_call_output',call_id:'call-'+name,output:'ok'}},
    {type:'event_msg',payload:{type:'task_complete',turn_id:'turn-'+name}}];
  fs.writeFileSync(file,rows.map((row,i)=>JSON.stringify({timestamp:stamp(i),...row})).join('\n')+'\n');
  return {id:name,sourceFile:file};
}
function claudeRollout(dir,id,content){
  const name=agentName(id)+'-'+crypto.randomUUID(),file=path.join(dir,'agent-'+name+'.jsonl');
  const rows=[{type:'user',uuid:'u-'+name,message:{role:'user',content}},
    {type:'assistant',uuid:'a-'+name,message:{role:'assistant',content:[{type:'tool_use',id:'toolu-'+name,name:'Bash',input:{command:'ls'}}]}},
    {type:'user',uuid:'r-'+name,message:{role:'user',content:[{type:'tool_result',tool_use_id:'toolu-'+name,content:'ok'}]}}];
  fs.writeFileSync(file,rows.map((row,i)=>JSON.stringify({timestamp:stamp(i),...row})).join('\n')+'\n');
  return {id:name,sourceFile:file};
}
for(const [platform,dir] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',dir,'skills/long-task-supervisor/scripts');
  const {inspect,textOf}=require(path.join(scripts,'action-observation.cjs'));
  const unlisted=agents=>inspect([],agents,new Set(ids)).issues.flatMap(i=>i.turns.map(turn=>[turn.agentId,i.id,i.reason]));
  test(platform+': three subagents whose briefs sit only in encrypted_content and that started with no permit are all listed',t=>{
    const work=temp(t),agents=ids.map(id=>codexRollout(work,id,split(id)));
    assert.deepEqual(unlisted(agents),agents.map((a,k)=>[a.id,ids[k],REASON]));
    // Read as written: no JSON escapes and no type tags in between.
    assert.equal(textOf(split(ids[0])[0].payload.content),header(ids[0])+'\n'+brief(ids[0]));
  });
  test(platform+': a brief in the text part, in both parts, or in an old user_message event is listed once per subagent',t=>{
    const work=temp(t),[a,b,c]=ids;
    const agents=[codexRollout(work,a,delivered(a,[{type:'input_text',text:header(a)+brief(a)}])),
      codexRollout(work,b,delivered(b,[{type:'input_text',text:header(b)+brief(b)},{type:'encrypted_content',encrypted_content:brief(b)}])),
      codexRollout(work,c,[{type:'event_msg',payload:{type:'user_message',message:brief(c)}}])];
    assert.deepEqual(unlisted(agents),agents.map((x,k)=>[x.id,ids[k],REASON]));
  });
  test(platform+': ciphertext names no package, while a readable brief beside it still does',t=>{
    const work=temp(t),[a,b,c]=ids;
    const agents=[codexRollout(work,a,split(a,urlSafe)),codexRollout(work,b,split(b,standard)),
      codexRollout(work,b,delivered(b,[{type:'input_text',text:header(b)},{type:'encrypted_content',data:urlSafe}])),codexRollout(work,c,split(c))];
    assert.deepEqual(unlisted(agents),[[agents[3].id,c,REASON]]);
  });
  test(platform+': one brief naming two packages records both; a WP token at a line start counts, one inside a longer token does not',t=>{
    const work=temp(t),[a,b,c]=ids;
    const both=codexRollout(work,a,split(a,'你是子代理 /root/'+agentName(a)+'，工作包 '+a+' 與 '+b+' 一起做。'));
    const line=codexRollout(work,c,split(c,'派工內容：\n'+c+' 先做。\n舊編號 OLD'+b+' 不做。'));
    assert.deepEqual(unlisted([both,line]),[[both.id,a,REASON],[both.id,b,REASON],[line.id,c,REASON]]);
  });
  test(platform+': a Claude Code opening prompt, as text blocks or a plain string, is still read',t=>{
    const work=temp(t),[a,b]=ids;
    const agents=[claudeRollout(work,a,[{type:'text',text:brief(a)}]),claudeRollout(work,b,brief(b))];
    assert.deepEqual(unlisted(agents),agents.map((x,k)=>[x.id,ids[k],REASON]));
  });
}
test('codex: an expert opened by a multi-agent message keeps its ticket; a quoted or self-written marker is no ticket',t=>{
  const root=temp(t),now=new Date(),before=process.env.CODEX_HOME;
  const day=path.join(root,'sessions',String(now.getFullYear()),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0'));
  fs.mkdirSync(day,{recursive:true});
  process.env.CODEX_HOME=root;
  t.after(()=>{if(before===undefined)delete process.env.CODEX_HOME;else process.env.CODEX_HOME=before;});
  const ticket=noise('ticket','hex').slice(0,64),marker='LONG_TASK_EXPERT '+ticket;
  const at=()=>new Date().toISOString();
  const agent=(name,...rows)=>fs.writeFileSync(path.join(day,'rollout-'+name+'.jsonl'),[{type:'session_meta',payload:{id:name,thread_source:'subagent',parent_thread_id:'exec',session_id:'exec',agent_path:'/root/'+name}},
    {type:'event_msg',payload:{type:'task_started',turn_id:'turn-'+name}},...rows,{type:'turn_context',payload:{model:'gpt-6.1-sol',effort:'high'}}].map(row=>JSON.stringify({timestamp:at(),...row})).join('\n')+'\n');
  const parts=(name,body)=>[{type:'input_text',text:'Message Type: NEW_TASK\nTask name: /root/'+name+'\nSender: /root\nPayload:\n\n'},{type:'encrypted_content',encrypted_content:body}];
  agent('split',{type:'response_item',payload:{type:'agent_message',author:'/root',recipient:'/root/split',content:parts('split',marker+'\nQ1')}});
  agent('single',{type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'Message Type: NEW_TASK\nSender: /root\nPayload:\n'+marker+'\nQ1'}]}});
  agent('quoted',{type:'response_item',payload:{type:'agent_message',author:'/root',recipient:'/root/quoted',content:parts('quoted','請照 '+marker+' 的格式回報')}});
  agent('own',{type:'event_msg',payload:{type:'agent_message',message:marker}});
  const pace=require(path.resolve(__dirname,'..','codex/.agents/skills/long-task-supervisor/scripts/pace.cjs'));
  const tickets=Object.fromEntries(pace.agentRuns({executorId:'exec',createdAt:now.toISOString()}).map(run=>[run.id,run.expertTicket||null]));
  assert.deepEqual(tickets,{split:ticket,single:ticket,quoted:null,own:null});
});

