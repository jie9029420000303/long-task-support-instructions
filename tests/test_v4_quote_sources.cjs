// Quotes read from a saved original and from the supervisor chat (V4 #001, SPEC line 53, r4_intake_formats findings 1,
// 2, 4 and 5). A quote stands for someone's words only where his text breaks, so "我不同意這個修約" never yields
// "同意這個修約". The rule is only as good as the text it reads.
// - A JSON snapshot stores a line break as a backslash and an n. Read as bytes, a whole line Jay wrote looked cut after
//   the letter n, and every entry that takes a saved original (a pending answer, an amendment, add-root, an opening
//   branch settled by a source) refused it, though v1.33.0 took it.
// - v1.33.0 also took a quote copied from the file as stored, escapes and all, and an old case keeps what v1.33.0 took.
//   The file as written is read only when a quote is nowhere in the decoded words. In both a cut is judged by the
//   character each escape stands for. Python writes every Chinese character as an escape, so a sentence copied that way
//   up to its "\u3002" stands, and copying escapes never makes a cut stand (r5_intake_legacy finding 1).
// - A byte order mark before a JSON snapshot kept it from parsing. Read as plain text, a copied escape's backslash looked
//   like a break, so "同意這個修約" cut out of "我不同意這個修約" was taken (r5_intake_legacy finding 2).
// - A human acceptance receipt quoted its signer with no cut check, so "我不同意通過" could be filed as "同意通過".
// - Claude Code's reminders dropped from inside Jay's words left a line break he never wrote, so "同意" seemed to start
//   his sentence.
// - A space after a quote, which is not his words, refused a new case's answer with a message that never said so.
// These tests pin the words each check reads, the same for every entry, and refusals that say how to quote.
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const CUT=/請引用到標點、空白處或整句/,STALE=/壓縮後重現/,ABSENT=/存檔原文裡找不到這段引文/,NEW_CASE=/待決答覆須核實本回合的真人原話/;
const review=[{id:'private',result:'match',reason:'授權不含公開發布'}];
// Jay's reply as a relay saved it: one word, then on its own line the answer quoted here.
const REPLY='好\n改成只限本機登入，其餘不變。',LINE='改成只限本機登入，其餘不變。';
// Text as a JSON writer stores it. stored escapes the line break, escapes writes every character past ASCII as Python
// does by default, and ascii writes a whole value that way.
const stored=text=>JSON.stringify(text).slice(1,-1);
const escapes=text=>text.replace(/[\u0080-\uffff]/g,ch=>'\\u'+ch.charCodeAt(0).toString(16).padStart(4,'0'));
const ascii=value=>escapes(JSON.stringify(value,null,2));
for(const [platform,prefix] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',prefix,'skills/long-task-supervisor/scripts');
  // One open task: revision 4 is a new case, null an old one as v1.33.0 opened it.
  function fixture(t,{revision=4}={}){
    const top=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'quote-sources-'))),run=path.join(top,'run');
    fs.mkdirSync(run);t.after(()=>fs.rmSync(top,{recursive:true,force:true}));
    const file=name=>path.join(run,name),get=name=>JSON.parse(fs.readFileSync(file(name)));
    const put=(name,value)=>{fs.writeFileSync(file(name),typeof value==='string'?value:JSON.stringify(value));return file(name);};
    const supervisorId=crypto.randomUUID(),now=new Date().toISOString();
    const env={...process.env,CODEX_HOME:run,CLAUDE_CONFIG_DIR:run,CODEX_THREAD_ID:supervisorId,CLAUDE_SESSION_ID:supervisorId};
    const input=put('input.md','核對完成，同意。');
    const contract={goal:'本機驗收',authorization:'本機作業',criteria:[{id:'A',mainPath:true,requirement:'可登入',verify:'讀回帳號',source:'input.md'}],
      principles:[{id:'private',quote:'不公開',scope:['A']}],sources:[{path:input,sha256:hash(input)}]};
    const contractSha256=hash(put('contract.json',contract)),log=file('sessions/2026/12/18/rollout-'+supervisorId+'.jsonl');
    fs.mkdirSync(path.dirname(log),{recursive:true});fs.writeFileSync(log,JSON.stringify({type:'session_meta',payload:{id:supervisorId}})+'\n');
    const binding={platform,workflowVersion:11,...(revision?{workflowRevision:revision}:{}),supervisorId,supervisorLog:log,
      executorId:crypto.randomUUID(),executorLog:put('executor.jsonl',''),projectRoot:run,allowedRoots:[run],contractSha256,createdAt:now};
    put('binding.json',binding);
    put('daemon-state.json',{phase:'idle',seen:[],messages:[],resolved:{}});
    put('pending-decisions.json',{schema:1,items:['terms','scope'].map(key=>({key,kind:'acceptance',ask:'是否同意',criteria:['A'],status:'open'}))});
    const row=value=>fs.appendFileSync(log,JSON.stringify({timestamp:now,...value})+'\n');
    // The supervisor chat as each platform keeps it: turn begins a turn, say is what Jay types in it.
    let turns=0,n=0;
    const chat=platform==='codex'?{
      turn(){const turn_id='t'+(++turns);row({type:'event_msg',payload:{type:'task_started',thread_id:supervisorId,turn_id,
        turn_attribution:{turn_id,turn_trigger:'composer',initiating_agent_path:null,parent_turn_id:null,root_turn_id:turn_id}}});},
      say(text){const turn_id='t'+turns,id='msg_'+(++n);
        row({type:'response_item',payload:{type:'message',id,role:'user',content:[{type:'input_text',text}],
          internal_chat_message_metadata_passthrough:{turn_id,content_item_kinds:['user.text'],content_item_metadata:[{provenance:{type:'user'}}]}},
          metadata:{retained_source:{id:{message_id:id,turn_id,role:'user'},complete:true},client_authored:false,user_input_order:n,history_sequence:n}});
        row({type:'event_msg',payload:{type:'item_completed',thread_id:supervisorId,turn_id,item:{type:'UserMessage',id:'item_'+n,content:[{type:'text',text}],client_id:'client-'+n}}});},
    }:{
      turn(){if(turns++)row({type:'assistant',sessionId:supervisorId,isSidechain:false,message:{role:'assistant',stop_reason:'end_turn',content:[{type:'text',text:'好'}]}});},
      say(text){row({type:'user',sessionId:supervisorId,isSidechain:false,userType:'external',origin:{kind:'human'},message:{role:'user',content:text}});},
    };
    function invoke(cmd,args){return spawnSync(process.execPath,[path.join(scripts,'supervise.cjs'),cmd,run,...args],{env,encoding:'utf8',timeout:20000});}
    const ok=(cmd,args)=>{const r=invoke(cmd,args);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);};
    const refused=(cmd,args,why,not)=>{const r=invoke(cmd,args);assert.notEqual(r.status,0,cmd+' '+args.join(' '));assert.match(r.stderr,why);if(not)assert.doesNotMatch(r.stderr,not);};
    // A snapshot of someone's words saved in the case, and the source a quote from it names.
    const saved=(name,text)=>{const f=put(name,text);return {path:f,sha256:hash(f)};};
    const answer=(key,quote,source)=>[put('answer-'+(++n)+'.json',{answer:[{key,quote,...(source?{source}:{}),principleReview:review}]})];
    const request=(id,quote,source)=>({id,contractSha256,principleReview:review,authority:{role:'user',quote,locator:'Veda 轉來的 Jay 回覆',at:now,source},
      changes:[{action:'authorization',id,scope:'登入方式',instruction:'只限本機登入',replaces:'原本的登入方式'}]});
    const amend=(id,quote,source)=>[put('amend-'+(++n)+'.json',request(id,quote,source))];
    const status=key=>get('pending-decisions.json').items.find(item=>item.key===key);
    return {top,run,file,put,binding,now,env,contractSha256,chat,ok,refused,saved,answer,request,amend,status};
  }
  test(platform+' a pending answer and an amendment take a whole line Jay wrote from a JSON snapshot, in a new case and an old one',t=>{
    for(const revision of [4,null]){
      const f=fixture(t,{revision});
      // The relay's record: the line break before the quoted line is stored as a backslash and an n.
      const src=f.saved('jay-reply.json',JSON.stringify({from:'Jay（Veda 轉來）',at:'2026-12-17T21:00:00+08:00',text:REPLY},null,2)+'\n');
      f.ok('pending',f.answer('terms',LINE,src));
      assert.equal(f.status('terms').answer.quote,LINE);
      f.ok('amend',f.amend('AUTH-JSON',LINE,src));
      // Decoding moves no break of his: "同意這個修約" is still cut out of "我不同意這個修約".
      const no=f.saved('jay-no.json',JSON.stringify({text:'我不同意這個修約。\n'+LINE}));
      f.refused('pending',f.answer('scope','同意這個修約。',no),CUT);
      f.refused('amend',f.amend('AUTH-CUT','同意這個修約。',no),CUT);
      assert.equal(f.status('scope').status,'open');
    }
  });
  // The file as written is read only when a quote is nowhere in his decoded words, and there each escape is judged as the
  // character it stands for. So copying escapes keeps what v1.33.0 took and never makes a cut stand. Python writes every
  // Chinese character as an escape, and his first sentence copied that way up to its "\u3002" stands, as does his next
  // line copied from just after the "\n". "同意這個修約。" copied out of "我不同意這個修約。" stays cut. A cut found in his
  // words is never saved by the same text standing elsewhere in the file as written, here a key named "同意這個修約".
  test(platform+' a quote copied with JSON escapes stands where his text breaks and stays cut inside his words, in a new case and an old one',t=>{
    for(const revision of [4,null]){
      const f=fixture(t,{revision});
      f.ok('pending',f.answer('terms',stored(REPLY),f.saved('jay-reply.json',JSON.stringify({text:REPLY}))));
      assert.equal(f.status('terms').answer.quote,stored(REPLY));
      const words='我不同意這個修約。\n'+LINE,python=f.saved('jay-python.json',ascii({from:'Jay',text:words}));
      // Nowhere in the file, decoded or as written: the refusal says either form may be quoted, escapes included.
      f.refused('pending',f.answer('scope','改成只限遠端登入',python),/JSON 檔可照解開後的文字引用，也可照檔案原樣引用/);
      f.refused('pending',f.answer('scope',escapes('同意這個修約。'),python),CUT);
      f.refused('amend',f.amend('AUTH-CUT',escapes('同意這個修約。'),python),CUT);
      f.ok('amend',f.amend('AUTH-COPIED',escapes(stored(words)),python));
      f.ok('amend',f.amend('AUTH-SENTENCE',escapes('我不同意這個修約。'),python));
      f.ok('amend',f.amend('AUTH-LINE',escapes(LINE),python));
      const keyed=f.saved('jay-keyed.json',JSON.stringify({'同意這個修約':'見下',text:'我不同意這個修約。'}));
      assert.ok(fs.readFileSync(keyed.path,'utf8').includes('"同意這個修約"'),'the same words stand as a key in the file as written');
      f.refused('pending',f.answer('scope','同意這個修約',keyed),CUT);
      f.refused('amend',f.amend('AUTH-KEY','同意這個修約',keyed),CUT);
      assert.equal(f.status('scope').status,'open');
    }
  });
  test(platform+' add-root and an opening branch settled by a source take a whole line Jay wrote from a JSON file',t=>{
    const f=fixture(t);
    const src=f.saved('jay-reply.json',JSON.stringify({from:'Jay',text:REPLY},null,2));
    const plain=fs.mkdtempSync(path.join(f.top,'plain-'));
    assert.equal(f.ok('add-root',[f.put('add-root.json',{path:plain,purpose:'放匯出檔',quote:LINE,source:src})]).registered,true);
    const pythonReply=f.saved('jay-python.json',ascii({from:'Jay',text:REPLY}));
    assert.equal(f.ok('add-root',[f.put('add-root-python.json',{path:fs.mkdtempSync(path.join(f.top,'plain-')),purpose:'放匯出檔',quote:escapes(LINE),source:pythonReply})]).registered,true);
    // The opening interview, as init runs it: the business purpose settled by a line of a JSON requirements file.
    const doc=f.put('需求原文.json',JSON.stringify({title:'需求',body:'第一段：只給內部使用。\n商業目的是讓客服回覆更快'},null,2));
    const opening=(quote,source=doc)=>require(path.join(scripts,'rework.cjs')).openingIntake(f.run,{branches:[
      {id:'business',question:'商業目的？',answer:'客服回覆更快',settledBy:'source',source,quote},
      {id:'need',question:'功能需求？',answer:'只給內部使用',settledBy:'source',source:doc,quote:'只給內部使用。'},
      {id:'lanes',question:'幾條線？',answer:'1',settledBy:'jay',quote:'一條就好',at:f.now}],lanes:1,confirmed:{quote:'對',at:f.now}},{binding:null});
    assert.equal(opening('商業目的是讓客服回覆更快').branches[0].quote,'商業目的是讓客服回覆更快');
    assert.throws(()=>opening('目的是讓客服回覆更快'),CUT);
    // Copied as the file stores it, as v1.33.0 took it. Copied in escapes, "目的是…" stays cut out of "商業目的是…".
    const copied=stored('只給內部使用。\n商業目的是讓客服回覆更快');
    assert.equal(opening(copied).branches[0].quote,copied);
    const python=f.put('需求原文-python.json',ascii({title:'需求',body:'第一段：只給內部使用。\n商業目的是讓客服回覆更快'}));
    assert.throws(()=>opening(escapes('目的是讓客服回覆更快'),python),CUT);
    // His line copied in escapes from just after the "\n" starts where his line does.
    assert.equal(opening(escapes('商業目的是讓客服回覆更快'),python).branches[0].quote,escapes('商業目的是讓客服回覆更快'));
  });
  test(platform+' a JSON snapshot a writer escaped, or a JSON Lines record, reads as the same words',t=>{
    const f=fixture(t,{revision:null});
    f.ok('pending',f.answer('terms',LINE,f.saved('jay-ascii.json',ascii({from:'Jay',text:REPLY}))));
    const lines=f.saved('chat.jsonl',[{from:'Jay',text:'好'},{from:'Jay',text:LINE}].map(value=>JSON.stringify(value)).join('\n')+'\n');
    f.ok('pending',f.answer('scope',LINE,lines));
    f.refused('amend',f.amend('AUTH-CUT','只限本機登入，其餘不變。',lines),CUT);
    // Each record escaped as Python writes it: a sentence copied in escapes stands after the full stop before it.
    const pythonLines=f.saved('chat-python.jsonl',[{from:'Jay',text:'好。我不同意這個修約。'},{from:'Jay',text:LINE}].map(value=>escapes(JSON.stringify(value))).join('\n')+'\n');
    f.ok('amend',f.amend('AUTH-PY-SENTENCE',escapes('我不同意這個修約。'),pythonLines));
    f.refused('amend',f.amend('AUTH-PY-CUT',escapes('同意這個修約。'),pythonLines),CUT);
  });
  // Some writers start a JSON file with a byte order mark. It is none of his words. Read with it, the file did not parse
  // and was matched as plain text, where the backslash before "\u540c\u610f" (同意) copied out of
  // "\u6211\u4e0d\u540c\u610f" (我不同意) read as a break, so a pending answer, an amendment and add-root took words that
  // reverse what he wrote, and his decoded words were nowhere. JSON that does not parse is matched as written by the
  // same rule, each escape judged as the character it stands for.
  test(platform+' a JSON snapshot that starts with a byte order mark, or does not parse, keeps every cut in his words, in a new case and an old one',t=>{
    for(const revision of [4,null]){
      const f=fixture(t,{revision}),words='我不同意這個修約。\n'+LINE;
      const marked=f.saved('jay-bom.json','\ufeff'+ascii({from:'Jay',text:words})+'\n');
      const broken=f.saved('jay-broken.json',ascii({from:'Jay',text:words}).replace(/\n}$/,',\n}'));
      assert.throws(()=>JSON.parse(fs.readFileSync(broken.path,'utf8')),'a trailing comma: no JSON parser reads it');
      for(const [n,src] of [marked,broken].entries()){
        f.refused('pending',f.answer('scope',escapes('同意這個修約。'),src),CUT);
        f.refused('amend',f.amend('AUTH-CUT',escapes('同意這個修約。'),src),CUT);
        const plain=fs.mkdtempSync(path.join(f.top,'plain-'));
        f.refused('add-root',[f.put('add-root-'+n+'.json',{path:plain,purpose:'放匯出檔',quote:escapes('同意這個修約。'),source:src})],CUT);
        f.ok('amend',f.amend('AUTH-SENTENCE-'+n,escapes('我不同意這個修約。'),src));
      }
      // Without the mark the file parses: the cut in his decoded words is refused as cut, his whole line is taken.
      f.refused('pending',f.answer('scope','同意這個修約。',marked),CUT);
      f.ok('pending',f.answer('scope',LINE,marked));
      assert.equal(f.status('scope').answer.quote,LINE);
    }
  });
  // v1.33.0 compared a quote with the file's bytes, so a supervisor may quote a JSON snapshot as stored, escape included,
  // and an amendment v1.33.0 recorded that way replays on every read of the effective contract. An old case keeps what
  // v1.33.0 took: refusing the row would lock the run out of its contract. The cut is checked only when words are first
  // recorded, so a row cut inside the escape replays while the same words are refused as new. A quote that starts with
  // the escape starts at his line break and is taken.
  test(platform+' a quote copied from a JSON snapshot as stored is taken as v1.33.0 took it, recorded or new',t=>{
    const f=fixture(t,{revision:null});
    const src=f.saved('jay-reply.json',JSON.stringify({text:REPLY})),copied='好\\n改成只限本機登入',insideEscape='n改成只限本機登入';
    assert.ok(fs.readFileSync(src.path,'utf8').includes(copied),'the backslash and n as the file holds them');
    const journal=f.put('contract-amendments.jsonl',JSON.stringify({...f.request('OLD',insideEscape,src),previousSha256:f.contractSha256})+'\n');
    f.put('binding.json',{...f.binding,contractStateSha256:hash(journal)});
    assert.deepEqual(f.ok('effective-contract',[]).authorizationUpdates.map(update=>update.id),['OLD']);
    f.refused('amend',f.amend('NEW-CUT',insideEscape,src),CUT);
    f.ok('amend',f.amend('NEW-RAW',copied,src));
    f.ok('amend',f.amend('NEW-LINE','\\n改成只限本機登入',src));
    f.ok('amend',f.amend('NEW',LINE,src));
    assert.deepEqual(f.ok('effective-contract',[]).authorizationUpdates.map(update=>update.id),['OLD','NEW-RAW','NEW-LINE','NEW']);
  });
  // A human acceptance receipt waiting on one submitted candidate, its signed original kept as plain text, as JSON
  // written as UTF-8, or as JSON escaped as Python writes it. A JSON message number is no string value.
  const SIGNED='舊版 abc0000 我不同意通過。\n候選 abc1234def 實測可登入，我同意通過。',RECEIPT_CUT=/真人回執的 quote 在原件裡頭或尾落在字中間/;
  function signed(t,kind,caseRevision=4){
    const f=fixture(t,{revision:caseRevision});
    const manifest=f.put('manifest.json',{source:{commit:'abc1234def'}}),revision='sha256:'+hash(manifest);
    f.put('daemon-state.json',{phase:'watching',seen:[],messages:[],resolved:{},pending:{id:'ev1',kind:'submission',revision,manifest}});
    const script=f.put('qa-script.md','真人驗收腳本'),result=f.put('qa-result.md','實測結果 abc1234def'),record={id:17,from:'王小明',text:SIGNED};
    const paper=kind==='text'?f.put('signed.txt','簽核人：王小明\n位置：第 2 頁\n'+SIGNED+'\n'):
      f.put('signed.json',kind==='utf8'?JSON.stringify(record,null,2):(kind==='bom'?'\ufeff':'')+ascii(record));
    const receipt=quote=>[f.put('qa-'+crypto.randomUUID()+'.json',{revision,script,result,steps:[{expected:'可登入',actual:'可登入',status:'PASS'}],
      external:{review:'監督讀過簽核原件：舊版不同意，候選 abc1234def 同意通過',outcome:'passed',source:paper,author:'王小明',
        locator:kind==='text'?'第 2 頁':'"id": 17',quote}})];
    return {...f,receipt};
  }
  // A signer's quote on a human acceptance receipt is held to the rule Jay's are: it stands only where the signer's words
  // break, and the supervisor still judges what it means. Who signed and where may be written as the file holds them.
  test(platform+' a receipt quote stands only where the signer\'s words break, so "我不同意通過" never files as "同意通過"',t=>{
    for(const kind of ['text','ascii']){
      const f=signed(t,kind);
      f.refused('human-qa',f.receipt('同意通過'),RECEIPT_CUT);
      assert.equal(f.ok('human-qa',f.receipt('我同意通過。')).author,'王小明',kind);
    }
  });
  // Copied from the original as stored, escapes and all, as v1.33.0 took it, the quote is read in the file as written and
  // stands where the signer's text breaks, each escape judged as the character it stands for. "我同意通過。" copied in
  // escapes stands after the comma before it, and "同意通過" copied out of "我不同意通過" stays cut. A byte order mark
  // before the file is none of the signer's words. The receipt is read the same way in a new case and an old one.
  test(platform+' a receipt quote copied with JSON escapes stands where the signer\'s text breaks and stays cut inside his words, in a new case and an old one',t=>{
    for(const caseRevision of [4,null]){
      const utf8=signed(t,'utf8',caseRevision);
      assert.equal(utf8.ok('human-qa',utf8.receipt(stored(SIGNED))).author,'王小明');
      const python=signed(t,'ascii',caseRevision);
      python.refused('human-qa',python.receipt(escapes('同意通過。')),RECEIPT_CUT);
      assert.equal(python.ok('human-qa',python.receipt(escapes(stored(SIGNED)))).author,'王小明');
      const sentence=signed(t,'ascii',caseRevision);
      assert.equal(sentence.ok('human-qa',sentence.receipt(escapes('我同意通過。'))).author,'王小明');
      const marked=signed(t,'bom',caseRevision);
      marked.refused('human-qa',marked.receipt(escapes('同意通過。')),RECEIPT_CUT);
      assert.equal(marked.ok('human-qa',marked.receipt('我同意通過。')).author,'王小明');
    }
  });
  // The same check confirms an opening answer and, in a new case or an old one, Jay's approval of the build ledger
  // (task-policy), so it is run for both.
  test(platform+' an opening answer kept in a registered JSON record is read as its words, its message number as written',t=>{
    for(const revision of [4,null]){
      const f=fixture(t,{revision}),words='我不同意這個修約。\n改成只限本機登入。',protocol=require(path.join(scripts,'acceptance-protocol.cjs'));
      const external=(record,quote)=>protocol.openingConfirmation({...f.binding,sources:[{path:record,sha256:hash(record)}]},
        {at:f.now,quote,external:{source:record,author:'Jay',locator:'"id": 3',review:'Jay 不同意原修約，改成只限本機登入'}});
      const python=f.put('line.json',ascii({id:3,from:'Jay',at:f.now,text:words}));
      assert.throws(()=>external(python,'同意這個修約。'),CUT);
      assert.equal(external(python,'改成只限本機登入。').kind,'external');
      assert.equal(external(python,escapes('改成只限本機登入。')).kind,'external');
      // Copied as stored, as v1.33.0 took it: whole, it stands. In escapes, "同意這個修約" stays cut.
      assert.throws(()=>external(python,escapes('同意這個修約。')),CUT);
      const utf8=f.put('line-utf8.json',JSON.stringify({id:3,from:'Jay',at:f.now,text:words},null,2));
      assert.equal(external(utf8,stored(words)).kind,'external');
    }
  });
  // Spaces around a quote are not his words and never decide. Inside a new case's quote they count as written and the
  // refusal says so. An old case's check of this turn's words ignores them, as v1.33.0 did.
  test(platform+' spaces around a quote never decide, and a new case\'s refusal says spaces inside it must match',t=>{
    const fresh=fixture(t);
    fresh.chat.turn();fresh.chat.say('同意改成只限本機登入。');
    fresh.ok('pending',fresh.answer('terms','同意改成只限本機登入。 '));
    assert.equal(fresh.status('terms').answer.quote,'同意改成只限本機登入。');
    fresh.refused('pending',fresh.answer('scope','同意改成 只限本機登入。'),/中間的空白與換行要和原話相同/);
    fresh.ok('pending',fresh.answer('scope',' '+LINE+' ',fresh.saved('jay-reply.md',REPLY+'\n')));
    assert.equal(fresh.status('scope').answer.quote,LINE);
    const old=fixture(t,{revision:null});
    old.chat.turn();old.chat.say('同意改成只限本機登入。');
    old.ok('pending',old.answer('terms','同意改成 只限本機登入。'));
  });
  // Claude Code may put its own <system-reminder> inside what Jay typed. It is dropped wherever it sits and leaves no
  // break, so "我不…同意這個修約" reads "我不同意這個修約" and "同意這個修約" stays cut out of it, in a new case and an old.
  if(platform==='claude-code')test('claude-code drops a reminder inside Jay\'s words without leaving a break, in a new case and an old one',t=>{
    const fresh=fixture(t);
    fresh.chat.turn();fresh.chat.say('我不<system-reminder>背景提醒</system-reminder>同意這個修約。');
    fresh.refused('pending',fresh.answer('terms','同意這個修約。'),NEW_CASE);
    fresh.ok('pending',fresh.answer('terms','我不同意這個修約。'));
    const old=fixture(t,{revision:null});
    old.chat.turn();old.chat.say('我不<system-reminder>背景提醒</system-reminder>同意這個修約。');
    old.refused('pending',old.answer('terms','同意這個修約。'),CUT,STALE);
    old.ok('pending',old.answer('terms','我不同意這個修約。'));
    // A resume the same way: "先不要…恢復" never resumes.
    old.chat.turn();old.chat.say('先暫停整個任務');old.ok('pause',['先暫停整個任務']);
    old.chat.turn();old.chat.say('先不要<system-reminder>背景提醒</system-reminder>恢復，等我看完報告。');
    old.refused('resume',['恢復'],CUT,STALE);
    assert.ok(fs.existsSync(old.file('PAUSED.json')),'the task stays paused');
    // The reminder is Claude Code's text, never his: not even a pause is taken from it.
    old.refused('pause',['背景提醒'],STALE);
  });
}
