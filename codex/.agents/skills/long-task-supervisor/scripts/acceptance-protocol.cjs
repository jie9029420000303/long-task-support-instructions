// Bind verification timing to the locked text, and the final human choice to one tested release.
'use strict';
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const {read, hash, need}=require('./guard.cjs');
const lanes=require('./lanes.cjs'), contracts=require('./contract-state.cjs');
const review=()=>require('./submission-review.cjs');
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fileIn=(run,name)=>path.join(lanes.taskRun(run),name);
const validTiming=value=>['criterion','eachSubmission','final'].includes(value);
function write(file,value){
  const tmp=file+'.'+crypto.randomUUID()+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
  try{fs.renameSync(tmp,file);}finally{fs.rmSync(tmp,{force:true});}
}
// A supervisor records the locked clause's meaning once. An unchanged clause survives unrelated amendments.
function inventory(run,binding,contract,input){
  contracts.supervisorOnly(binding);
  need(Array.isArray(input.criteria)&&input.criteria.length,'列出要盤點的條文與原文');
  return lanes.withTaskLock(lanes.taskRun(run),'verification-plan.lock',()=>{
    const file=fileIn(run,'verification-timing.json'),rows=fs.existsSync(file)?read(file):{};
    const ids=new Set();
    for(const row of input.criteria){
      const c=contract.criteria.find(c=>c.id===row.id);
      need(c&&!ids.has(c.id)&&validTiming(row.checkAt),'驗證時機須對應不重複的有效條文');
      ids.add(c.id);
      need(typeof row.sourceQuote==='string'&&row.sourceQuote.trim()&&[c.requirement,c.verify].some(s=>typeof s==='string'&&s.includes(row.sourceQuote)),'驗證時機須逐字引用該條驗收或核對原文：'+c.id);
      const timing=c.verificationPlan?.checkAt, key=review().criterionFingerprint(contract,c.id);
      need(!timing||timing===row.checkAt,'盤點不能改變有效契約已指定的時機：'+c.id);
      need(rows[c.id]?.fingerprint!==key||rows[c.id].checkAt===row.checkAt,'已鎖定此條驗證時機；變更須依既有契約修訂流程');
      rows[c.id]={fingerprint:key,checkAt:row.checkAt,sourceQuote:row.sourceQuote};
    }
    write(file,rows);return {recorded:[...ids]};
  });
}
function atStage(run,binding,contract,stage){
  const file=run&&fileIn(run,'verification-timing.json'),rows=file&&fs.existsSync(file)?read(file):{};
  const missing=[],required=[];
  for(const c of contract.criteria){
    const row=rows[c.id];
    const timing=c.verificationPlan?.checkAt||
      (row?.fingerprint===review().criterionFingerprint(contract,c.id)?row.checkAt:null);
    if(timing===stage)required.push(c);
    if(!timing&&run)missing.push(c.id);
  }
  need(!missing.length,'監督先依有效契約執行 supervise.cjs verification-plan，逐條填 criterion、eachSubmission 或 final：'+missing.join('、'));
  return required;
}
function artifact(binding,file,label){
  need(typeof file==='string'&&path.isAbsolute(file)&&fs.existsSync(file),label+'不存在');
  const row={path:file,sha256:hash(file)};
  review().proof(binding,row,label);return row;
}
function checkExternal(binding,receipt,script,result,versions){
  // The supervisor reads the original (including signed paper or an image); the program binds the
  // evidence, its exact passage and its tested version. A model cannot turn its own summary into a receipt.
  need(receipt&&typeof receipt.review==='string'&&receipt.review.trim()&&receipt.outcome==='passed',
    '監督須核對真人原件，逐項說明誰確認、哪一版實測、以及原意是否同意通過');
  need(typeof receipt.source==='string'&&receipt.source.trim(),'真人確認來源缺漏');
  const source=artifact(binding,receipt.source,'真人確認原件');
  const transcript=receipt.transcript?artifact(binding,receipt.transcript,'原件可核對的轉錄'):source;
  need(source.path!==script.path&&transcript.path!==script.path,'驗收腳本不能充作真人回執');
  const raw=fs.readFileSync(transcript.path,'utf8'),body=contracts.sourceText(transcript.path),tested=fs.readFileSync(result.path,'utf8');
  // Who signed, where and which version are found in the original as it is written (a message number in a JSON original
  // is no string value) or as the words it holds (a name a JSON writer escaped).
  const located=value=>raw.includes(value)||body.includes(value);
  for(const [label,value] of Object.entries({author:receipt.author,locator:receipt.locator}))
    need(typeof value==='string'&&value.trim()&&located(value),'真人回執的 '+label+' 須在原件或其隨附轉錄中可定位');
  // The quote is someone's words in a saved original, held to the same rule as every such quote (contract-state
  // findInSource): a signed "我不同意通過" never yields "同意通過". What it means stays the supervisor's review.
  const found=typeof receipt.quote==='string'?contracts.findInSource(transcript.path,receipt.quote,{loose:false}):'absent';
  need(found!=='absent','真人回執的 quote 須在原件或其隨附轉錄中逐字找得到，中間的空白與換行要和原件相同，頭尾的空白不計');
  need(found!=='cut','真人回執的 quote 在原件裡頭或尾落在字中間，可能把原意截反。請引用到標點、空白處或整句');
  need(versions.some(located) ||
    (typeof receipt.resultLocator==='string'&&receipt.resultLocator.trim()&&located(receipt.resultLocator)&&
     tested.includes(receipt.resultLocator)&&versions.some(v=>tested.includes(v))),
    '原件須能核對實測候選，或能循結果單號追到記有候選的實測結果');
  return {...receipt,source,transcript};
}
function prepare(run,binding,contract,input){
  contracts.supervisorOnly(binding);
  const event=read(path.join(run,'daemon-state.json')).pending;
  need(event?.kind==='submission'&&event.revision===input.revision,'真人驗收必須綁定目前待裁決的候選版');
  need(path.isAbsolute(event.manifest)&&'sha256:'+hash(event.manifest)===event.revision,'送審候選已變');
  const script=artifact(binding,input.script,'真人驗收腳本'),result=artifact(binding,input.result,'真人驗收結果');
  need(fs.realpathSync(script.path)!==fs.realpathSync(result.path),'真人驗收腳本與實測結果須各自保存');
  const session=input.session||binding.supervisorId;
  need(typeof session==='string'&&/^[a-zA-Z0-9_-]+$/.test(session),'須指定由真人操作的驗收或監督對話');
  const body={revision:event.revision,contractVersion:review().version(contract,binding),session,script,result};
  const manifest=read(event.manifest);
  const versions=[event.revision,manifest.source?.commit,manifest.source?.revision].filter(v=>typeof v==='string'&&v.trim());
  if(input.external){
    body.external=checkExternal(binding,input.external,script,result,versions);
  }
  if(input.steps===undefined){
    let resultFile;try{resultFile=read(result.path);}catch{throw Error('請在 steps 列出實測原件中每個情境的預期及實際結果');}
    need(resultFile?.candidate===event.revision&&resultFile.scriptSha256===script.sha256&&
      Array.isArray(resultFile.steps)&&resultFile.steps.length&&resultFile.steps.every(s=>
        typeof s.expected==='string'&&s.expected.trim()&&typeof s.actual==='string'&&s.actual.trim()&&s.status==='PASS'),
      '真人結果 JSON 應連結候選 revision 與 scriptSha256，每個實際情境列 expected、actual 與 PASS');
  }else{
    // Native Markdown/PDF result forms are supported. The model maps each tested step to its original.
    need(Array.isArray(input.steps)&&input.steps.length&&input.steps.every(s=>typeof s.expected==='string'&&s.expected.trim()&&
      typeof s.actual==='string'&&s.actual.trim()&&s.status==='PASS'),'逐項列出實際結果與通過判斷');
    body.steps=input.steps;
  }
  const key=digest(body),dir=fileIn(run,'human-qa'),file=path.join(dir,key+'.json');
  return lanes.withTaskLock(lanes.taskRun(run),'human-qa.lock',()=>{
    fs.mkdirSync(dir,{recursive:true});
    const ticket=fs.existsSync(file)?read(file):{...body,id:key,openedAt:new Date().toISOString(),choice:'確認通過 '+key.slice(0,32)};
    if(!fs.existsSync(file))write(file,ticket);
    if(ticket.external)return {id:ticket.id,revision:ticket.revision,author:ticket.external.author,locator:ticket.external.locator};
    return {id:ticket.id,session:ticket.session,revision:ticket.revision,choice:ticket.choice,
      prompt:'核對本版測試結果後，若你同意通過，請在指定驗收對話回覆「'+ticket.choice+'」。有任何問題，請直接回報。'};
  });
}
function humanFiles(binding,id){
  if(binding.platform==='codex')return require('./pace.cjs').sessionFiles(id);
  if(id===binding.supervisorId&&binding.supervisorLog)return [binding.supervisorLog];
  const root=path.join(process.env.CLAUDE_CONFIG_DIR||path.join(require('node:os').homedir(),'.claude'),'projects');
  if(!fs.existsSync(root))return [];
  return fs.readdirSync(root,{withFileTypes:true}).filter(e=>e.isDirectory()).map(e=>path.join(root,e.name,id+'.jsonl')).filter(p=>fs.existsSync(p));
}
// Scan backwards, bounded memory even for long Codex rollouts. Each line comes with its byte position in the file, so a
// proof can point back to the whole message. A line longer than a block (Codex compaction records reach 98 MB) is kept
// as its blocks and joined once: copying the unfinished line again for every block made one such record cost about
// 30 seconds, and a whole rollout many minutes.
function *recentLines(file){
  const fd=fs.openSync(file,'r'),buf=Buffer.alloc(65536);let offset=fs.fstatSync(fd).size,carry=[];
  try{
    while(offset>0){
      const n=Math.min(buf.length,offset);offset-=n;fs.readSync(fd,buf,0,n,offset);
      let end=n,idx;
      while(end>0&&(idx=buf.lastIndexOf(10,end-1))>=0){
        if(idx+1<end||carry.length)yield [Buffer.concat([buf.subarray(idx+1,end),...carry.reverse()]).toString('utf8'),offset+idx+1];
        carry=[];end=idx;
      }
      if(end>0)carry.push(Buffer.from(buf.subarray(0,end)));
    }
    if(carry.length)yield [Buffer.concat(carry.reverse()).toString('utf8'),0];
  }finally{fs.closeSync(fd);}
}
// A role alone is not provenance. Meta, replayed, compacted or relayed records repeat history or carry system or another
// agent's text, marked on the Codex row, payload or completion item, or on the Claude Code row.
const relayed=x=>Boolean(x&&(x.isMeta||x.isReplay||x.isSidechain||x.isCompactSummary||x.is_replay||x.is_meta||
  x.origin?.kind&&x.origin.kind!=='human'||x.source&&x.source!=='user'&&x.source!=='human'));
// Claude Code 2.1.334 counts these rows as words nobody typed: virtual, untyped, rewritten, woken, connector-sent or
// harness-written rows (rowSource harness: "[Request interrupted by user]"), and turns a program or notice started
// (turnOrigin sdk, scheduled, task_notification, auto_continuation, host_synthetic, peer, system).
const untyped=row=>Boolean(row.isVirtual||row.textNotTyped||row.wakeupSource!==undefined||row.fromConnector||row.verifiedSlackHumanTurn||
  row.promptRewritten&&!row.rewrittenAsKept||row.rowSource==='harness'||row.turnOrigin&&row.turnOrigin!=='human');
// Claude Code adds its own <system-reminder> segments to a row, mostly before or after the typed text, and may put one
// inside it. Like its own reading of the person's words, every such segment is dropped wherever it sits, leaving no
// break of its own: a reminder neither hides the reply (36 of Jay's rows lead with one), nor speaks for him from inside
// his text, nor splits "我不同意" so that "同意" seems to start where he broke his words.
function typed(text){
  return String(text).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g,'').trim();
}
// Modern Codex stores one input twice, with different IDs and timestamps: a retained message whose content items name
// their provenance, and a completion event the client stamps with its client_id. blocks: the text blocks a record
// carries; for a retained message only those it attributes to the person. Claude Code keeps what the person types while
// it is still working as a queued prompt attachment (313 of Jay's, 2.1.205 to 2.1.347, every one origin human); another
// chat's message comes the same way marked peer, and one without an origin may be the program's own (ci-monitor-event).
function nativeInput(row,session,codex){
  if(relayed(row))return;
  if(!codex){
    const queued=row.type==='attachment'&&row.attachment?.type==='queued_command'?row.attachment:null;
    if(row.sessionId!==session||untyped(row)||(queued?queued.commandMode!=='prompt'||queued.origin?.kind!=='human'||relayed(queued):
      require('./guard.cjs').inputSource(row)!=='human'))return;
    const content=queued?queued.prompt:row.message.content;
    const blocks=typeof content==='string'?[content]:Array.isArray(content)?content.filter(b=>b?.type==='text').map(b=>b.text):[];
    return {words:blocks.map(typed).filter(Boolean).join('\n')};
  }
  const p=row.payload;
  if(!p||p.thread_id&&p.thread_id!==session||relayed(p))return;
  if(row.type==='event_msg'&&p.type==='user_message')return {words:p.message,legacy:true,turn:p.turn_id};
  if(row.type==='event_msg'&&p.type==='item_completed'&&p.item?.type==='UserMessage'&&!relayed(p.item)&&
    p.thread_id===session&&p.turn_id&&p.item.client_id&&Array.isArray(p.item.content)){
    const blocks=p.item.content.filter(b=>b.type==='text').map(b=>b.text);
    return {turn:p.turn_id,words:blocks.join('\n'),blocks};
  }
  const meta=p.internal_chat_message_metadata_passthrough,id=row.metadata?.retained_source?.id;
  if(row.type!=='response_item'||p.type!=='message'||p.role!=='user'||!meta?.turn_id||!Array.isArray(p.content)||
    id&&(id.turn_id!==meta.turn_id||id.role!=='user'||id.message_id!==p.id))return;
  const blocks=p.content.filter((b,i)=>b.type==='input_text'&&meta.content_item_metadata?.[i]?.provenance?.type==='user').map(b=>b.text);
  return {turn:meta.turn_id,blocks,original:true};
}
// Program-written text a platform still files as the person's: delegation and subagent notices, relayed agent messages,
// long-task events, the reply a question form assembles around the chosen answer, a scheduled task's prompt.
const PROGRAM=/^\s*(?:<codex_delegation>|<subagent_notification>|<system-reminder>|Message Type:|LONG_TASK_|<send_user_message_question_reply>|<scheduled-task\s)/u;
function humanMessage(binding,session,quote,{since,until=Date.now()+1000,exact=false,current=false}){
  quote=String(quote).trim(); // spaces around a quote never count (contract-state quoted)
  const needle=JSON.stringify(quote).slice(1,-1),codex=binding.platform==='codex';
  const sha=text=>crypto.createHash('sha256').update(text).digest('hex');
  for(const file of humanFiles(binding,session).reverse()){
    if(!fs.existsSync(file))continue;
    // legacy: matching old-format rows since the last turn start. turns: per Codex turn, the blocks each retained message
    // gives the person, and the completions whose words match.
    const legacy=[],turns=new Map(),turn=id=>turns.get(id)||turns.set(id,{retained:[],completed:[]}).get(id);
    for(const [line,offset] of recentLines(file)){
      // A line is skipped unread only when it cannot hold the quote. A Claude Code reminder inside his words is dropped
      // before they are compared (typed), so here too, or his whole sentence around it would never be read.
      const seen=!codex&&line.includes('<system-reminder>')?typed(line):line;
      if(!seen.includes(needle)&&!(codex&&line.includes('"task_started"'))&&!(current&&!codex&&line.includes('"assistant"')))continue;
      let row;try{row=JSON.parse(line);}catch{continue;}
      if(current&&!codex&&row.type==='assistant'&&!row.isSidechain&&(row.message?.stop_reason==='end_turn'||row.isApiErrorMessage))return null;
      if(codex&&row.type==='event_msg'&&row.payload?.type==='task_started'){
        const p=row.payload,origin=p.turn_attribution,seen=turns.get(p.turn_id);
        if(!p.thread_id||p.thread_id===session){
          // An old-format row names no source: only a turn the person started himself vouches for it.
          if(!origin||origin.turn_trigger==='composer'&&!origin.initiating_agent_path&&origin.turn_id===p.turn_id)
            for(const item of legacy)if(!item.turn||item.turn===p.turn_id)return item.proof;
          // The message decides, not how its turn began: what Jay types while the supervisor works lands in the running
          // turn, whether the watcher, a goal or he started it. A completion carries the client's ID but names no source,
          // so a retained message of the same turn must give each of its text blocks to the person. The copies the
          // platform makes itself (a fork's inherited history, a guardian review, realtime or exec input) have no
          // completion with a client ID. Either record may stand for the time; the two are written moments apart.
          if(seen&&(!origin||origin.turn_id===p.turn_id))for(const done of seen.completed){
            const kept=seen.retained.find(r=>done.blocks.every(block=>r.blocks.includes(block))&&(r.proof||done.proof));
            if(kept)return {...(kept.proof||done.proof),turnId:p.turn_id,messageSha256:done.messageSha256};
          }
        }
        if(current)return null;
        legacy.length=0;turns.delete(p.turn_id);continue;
      }
      const input=nativeInput(row,session,codex),at=Date.parse(row.timestamp);
      if(!input)continue;
      const proof=Number.isFinite(at)&&at>=since&&at<=until?{kind:'native',session,at:new Date(at).toISOString(),source:file,offset,sha256:sha(line)}:null;
      if(input.original){turn(input.turn).retained.push({blocks:input.blocks,proof});continue;}
      const words=input.words;
      // The quote must be cut where his text breaks (contract-state quoted), the same rule as for a saved original.
      if(typeof words!=='string'||PROGRAM.test(words)||!contracts.quoted(words,quote,exact))continue;
      // messageSha256: the whole message the quote was taken from, as compared here; offset finds its line.
      if(!codex){if(proof)return {...proof,messageSha256:sha(words)};continue;}
      if(input.legacy){if(proof)legacy.push({turn:input.turn,proof:{...proof,...(input.turn?{turnId:input.turn}:{}),messageSha256:sha(words)}});continue;}
      turn(input.turn).completed.push({blocks:input.blocks,proof,messageSha256:sha(words)});
    }
    if(current)return null;
    for(const item of legacy)if(!item.turn)return item.proof;
  }
  return null;
}
function confirmed(binding,ticket){
  return Boolean(humanMessage(binding,ticket.session,ticket.choice,{since:Date.parse(ticket.openedAt),exact:true}));
}
// The supervisor decides what the person's answer means. The program ties the quote and time to
// that person's actual message in this supervisor chat, or to a registered source from this case.
function openingConfirmation(binding,statement,since=0){
  const at=contracts.exactTime(statement.at),quote=statement.quote.trim();
  need(at!==null&&contracts.notLater(at),'開案引文須有原訊息時間及時區');
  const precision=/:\d{2}:\d{2}\./.test(statement.at)?1:/:\d{2}:\d{2}/.test(statement.at)?1000:60000;
  const from=Math.max(since,at),until=Math.min(Date.now()+1000,at+precision-1);
  if(!statement.external){
    const original=humanMessage(binding,binding.supervisorId,quote,{since:from,until});
    need(original,'未在本案監督對話讀到相符的真人原話與時間；外部答覆請引用本案原件。引文的頭尾要落在原話的標點、空白處或整句');
    return original;
  }
  const e=statement.external;
  const source=(binding.sources||[]).find(ref=>ref.path===e.source);
  need(source&&typeof e.review==='string'&&e.review.trim(),'開案外部引文須是本案登記的來源原件，並由監督核對回答人及其原意');
  review().proof(binding,source,'開案真人確認原件');
  const transcript=e.transcript?artifact(binding,e.transcript,'開案真人確認原件的逐字轉錄'):source;
  // As for a receipt (checkExternal): who, where and when as written or as its words, the quote as every quote from a
  // saved original stands (contract-state findInSource).
  const raw=fs.readFileSync(transcript.path,'utf8'),body=contracts.sourceText(transcript.path);
  const stamp=e.timestamp||statement.at,actualTime=Date.parse(stamp),found=contracts.findInSource(transcript.path,quote,{loose:false});
  need(Number.isFinite(actualTime)&&actualTime>=from&&actualTime<=until&&
    [e.author,e.locator,stamp].every(v=>typeof v==='string'&&v.trim()&&(raw.includes(v)||body.includes(v)))&&found!=='absent',
    '外部開案確認須能在原件／轉錄定位作者、位置、原話及研究後的實際時間');
  need(found!=='cut','外部開案確認的原話在原件裡頭或尾落在字中間，可能把原意截反。請引用到標點、空白處或整句');
  return {kind:'external',at:new Date(actualTime).toISOString(),source,transcript,author:e.author,locator:e.locator,review:e.review};
}
function assertHuman(run,binding,contract,decision){
  const id=decision.humanQA?.id;
  need(run&&typeof id==='string'&&/^[a-f0-9]{64}$/.test(id),'結案缺少真人驗收回執；使用 supervise.cjs human-qa');
  const file=path.join(fileIn(run,'human-qa'),id+'.json');
  need(fs.existsSync(file),'未登記此真人驗收');
  const t=read(file);
  const {id:storedId,openedAt,choice,...body}=t;
  need(digest(body)===storedId,'真人驗收回執已變動');
  need(t.id===id&&t.revision===decision.revision&&t.contractVersion===review().version(contract,binding),'真人驗收回執的候選版或有效契約已變');
  review().proof(binding,t.script,'真人驗收腳本');review().proof(binding,t.result,'真人驗收結果');
  if(t.external){
    review().proof(binding,t.external.source,'真人確認原件');review().proof(binding,t.external.transcript,'真人確認可核對轉錄');return;
  }
  need(t.choice==='確認通過 '+id.slice(0,32)&&Number.isFinite(Date.parse(t.openedAt)),'真人驗收回覆識別已變動');
  need(confirmed(binding,t),'尚未在指定對話讀到真人對這份候選與結果的確認');
}
module.exports={inventory,atStage,prepare,assertHuman,humanMessage,openingConfirmation,typed};
