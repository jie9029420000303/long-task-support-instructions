// Jay's words for an old case's answer, a resume and more lanes (supervise.cjs freshQuote, 2026-12-17 ruling). These let
// work go on or grow it, so the quote must have reached the supervisor this turn and also be cut where his words break:
// "先不要恢復" cut to "恢復", or "我不同意這個修約" cut to "同意這個修約", would act against what he said. A pause or a stop
// only has to be this turn's, because wrongly taking a pause costs less than blocking one. Who may send the words is
// unchanged: his own input and forwarded messages count, an earlier turn's do not. A new case's answer keeps its own
// check (acceptance-protocol humanMessage).
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const CUT=/請引用到標點、空白處或整句/,STALE=/壓縮後重現/;
const review=[{id:'private',result:'match',reason:'授權不含公開發布'}];
for(const [platform,prefix] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',prefix,'skills/long-task-supervisor/scripts');
  function fixture(t,{revision=null}={}){
    const run=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fresh-quote-')));
    t.after(()=>fs.rmSync(run,{recursive:true,force:true}));
    const file=name=>path.join(run,name),get=name=>JSON.parse(fs.readFileSync(file(name)));
    const put=(name,value)=>{fs.writeFileSync(file(name),JSON.stringify(value));return file(name);};
    const supervisorId=crypto.randomUUID(),now=new Date().toISOString();
    const env={...process.env,CODEX_HOME:run,CLAUDE_CONFIG_DIR:run,CODEX_THREAD_ID:supervisorId,CLAUDE_SESSION_ID:supervisorId};
    const source=file('input.md');fs.writeFileSync(source,'核對完成，同意。');
    const contract={goal:'本機驗收',authorization:'本機作業',criteria:[{id:'A',mainPath:true,requirement:'可登入',verify:'讀回帳號',source:'input.md'}],
      principles:[{id:'private',quote:'不公開',scope:['A']}],sources:[{path:source,sha256:hash(source)}]};
    const contractSha256=hash(put('contract.json',contract)),log=file('sessions/2026/12/16/rollout-'+supervisorId+'.jsonl');
    fs.mkdirSync(path.dirname(log),{recursive:true});fs.writeFileSync(log,JSON.stringify({type:'session_meta',payload:{id:supervisorId}})+'\n');
    put('binding.json',{platform,workflowVersion:11,...(revision?{workflowRevision:revision}:{}),supervisorId,supervisorLog:log,
      executorId:crypto.randomUUID(),executorLog:file('executor.jsonl'),projectRoot:run,allowedRoots:[run],contractSha256,createdAt:now});
    fs.writeFileSync(file('executor.jsonl'),'');
    put('daemon-state.json',{phase:'idle',seen:[],messages:[],resolved:{}});
    put('pending-decisions.json',{schema:1,items:['terms','scope'].map(key=>({key,kind:'acceptance',ask:'是否同意',criteria:['A'],status:'open'}))});
    const row=value=>fs.appendFileSync(log,JSON.stringify({timestamp:now,...value})+'\n');
    // The supervisor chat as each platform keeps it. turn: a new turn begins. say: Jay types in this chat. forward:
    // another chat's message reaches the supervisor (a Codex tool output, a Claude Code peer row).
    let turns=0,n=0;
    const chat=platform==='codex'?{
      turn(){const turn_id='t'+(++turns);row({type:'event_msg',payload:{type:'task_started',thread_id:supervisorId,turn_id,
        turn_attribution:{turn_id,turn_trigger:'composer',initiating_agent_path:null,parent_turn_id:null,root_turn_id:turn_id}}});},
      say(text){const turn_id='t'+turns,id='msg_'+(++n);
        row({type:'response_item',payload:{type:'message',id,role:'user',content:[{type:'input_text',text}],
          internal_chat_message_metadata_passthrough:{turn_id,content_item_kinds:['user.text'],content_item_metadata:[{provenance:{type:'user'}}]}},
          metadata:{retained_source:{id:{message_id:id,turn_id,role:'user'},complete:true},client_authored:false,user_input_order:n,history_sequence:n}});
        row({type:'event_msg',payload:{type:'item_completed',thread_id:supervisorId,turn_id,item:{type:'UserMessage',id:'item_'+n,content:[{type:'text',text}],client_id:'client-'+n}}});},
      forward(text){row({type:'response_item',payload:{type:'custom_tool_call_output',call_id:'call_'+(++n),output:[{type:'input_text',text:'Message Type: MESSAGE\nPayload:\n'+text}]}});},
    }:{
      turn(){if(turns++)row({type:'assistant',sessionId:supervisorId,isSidechain:false,message:{role:'assistant',stop_reason:'end_turn',content:[{type:'text',text:'好'}]}});},
      say(text){row({type:'user',sessionId:supervisorId,isSidechain:false,userType:'external',origin:{kind:'human'},message:{role:'user',content:text}});},
      forward(text){row({type:'user',sessionId:supervisorId,isSidechain:false,isMeta:true,origin:{kind:'peer',from:'x'},
        message:{role:'user',content:'<cross-session-message from="x">\n'+text+'\n</cross-session-message>'}});},
    };
    function invoke(cmd,args){return spawnSync(process.execPath,[path.join(scripts,'supervise.cjs'),cmd,run,...args],{env,encoding:'utf8',timeout:20000});}
    const ok=(cmd,args)=>{const r=invoke(cmd,args);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);};
    const refused=(cmd,args,why,not)=>{const r=invoke(cmd,args);assert.notEqual(r.status,0,cmd+' '+args.join(' '));assert.match(r.stderr,why);if(not)assert.doesNotMatch(r.stderr,not);};
    const answer=(key,quote)=>[put('answer-'+(++n)+'.json',{answer:[{key,quote,principleReview:review}]})];
    const lanes=(limit,quote)=>[put('lanes-'+(++n)+'.json',{limit,quote,at:now})];
    return {file,get,chat,ok,refused,answer,lanes};
  }
  test(platform+' an old case\'s answer stands only where Jay\'s words break, so "我不同意" never becomes "同意"',t=>{
    const {get,chat,ok,refused,answer}=fixture(t);
    chat.turn();chat.say('我不同意這個修約。改成只限本機登入，其餘不變。');
    // The words reached the supervisor this turn, so the refusal says how to quote, not that they are old.
    refused('pending',answer('terms','同意這個修約'),CUT,STALE);
    assert.equal(get('pending-decisions.json').items[0].status,'open');
    ok('pending',answer('terms','我不同意這個修約。'));
    ok('pending',answer('scope','改成只限本機登入'));
    assert.deepEqual(get('pending-decisions.json').items.map(item=>[item.status,item.answer.quote]),
      [['answered','我不同意這個修約。'],['answered','改成只限本機登入']]);
  });
  test(platform+' a resume and more lanes need the quote cut where Jay\'s words break, so "先不要恢復" never resumes',t=>{
    const {file,chat,ok,refused,lanes}=fixture(t);
    chat.turn();chat.say('先暫停整個任務');ok('pause',['先暫停整個任務']);
    chat.turn();chat.say('先不要恢復，等我看完報告。');
    refused('resume',['恢復'],CUT,STALE);
    assert.ok(fs.existsSync(file('PAUSED.json')),'the task stays paused');
    // A line break is a break in his words. Read from the stored JSON it would follow the letter n of an escape.
    chat.say('看完了。\n恢復工作');
    assert.equal(ok('resume',['恢復工作']).resumed,true);
    chat.turn();chat.say('不要加到 3 條，先維持 2 條。');
    refused('lanes',lanes(3,'加到 3 條'),CUT,STALE);
    // Spaces and line breaks are not counted, as before: "先維持2條" is found in "先維持 2 條".
    assert.equal(ok('lanes',lanes(2,'先維持2條')).limit,2);
  });
  test(platform+' a pause or a stop needs only words of this turn, even cut inside them',t=>{
    const {file,chat,ok}=fixture(t);
    chat.turn();chat.say('我沒說要暫停全部工作吧');
    assert.equal(ok('pause',['暫停全部工作']).paused,true);
    chat.say('你們先停止監督嗎');
    assert.equal(ok('stop',['停止監督']).stopRequested,true);
    assert.ok(fs.existsSync(file('STOP')));
  });
  test(platform+' forwarded words count for a pause and an old case\'s answer, the answer only where they break',t=>{
    const {get,chat,ok,refused,answer}=fixture(t);
    chat.turn();chat.forward('Jay 透過 Veda 回覆：我不同意這個修約。改成只限本機登入。');
    refused('pending',answer('terms','同意這個修約'),CUT,STALE);
    ok('pending',answer('terms','改成只限本機登入'));
    assert.equal(get('pending-decisions.json').items[0].answer.quote,'改成只限本機登入');
    chat.forward('Jay 透過 Veda 說：先暫停整個任務');
    assert.equal(ok('pause',['暫停整個任務']).paused,true);
  });
  test(platform+' words of an earlier turn are refused as before, for a pause and an old case\'s answer',t=>{
    const {get,chat,refused,answer}=fixture(t);
    chat.turn();chat.say('先暫停整個任務');chat.say('我同意這個修約。');
    chat.turn();chat.say('看一下進度');
    refused('pause',['先暫停整個任務'],STALE);
    refused('pending',answer('terms','我同意這個修約。'),STALE);
    assert.equal(get('pending-decisions.json').items[0].status,'open');
  });
  test(platform+' a new case\'s answer keeps its own check and the place of the whole message',t=>{
    const {get,chat,ok,refused,answer}=fixture(t,{revision:4});
    chat.turn();chat.say('我不同意這個修約。改成只限本機登入，其餘不變。');
    refused('pending',answer('terms','同意這個修約'),/待決答覆須核實本回合的真人原話/);
    ok('pending',answer('terms','改成只限本機登入'));
    const {answer:recorded}=get('pending-decisions.json').items[0];
    assert.equal(recorded.quote,'改成只限本機登入');
    assert.ok(Number.isInteger(recorded.original?.offset)&&/^[a-f0-9]{64}$/.test(recorded.original.messageSha256));
  });
}

