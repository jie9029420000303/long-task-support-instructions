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
  const body=fs.readFileSync(transcript.path,'utf8'),tested=fs.readFileSync(result.path,'utf8');
  for(const [label,value] of Object.entries({author:receipt.author,locator:receipt.locator,quote:receipt.quote}))
    need(typeof value==='string'&&value.trim()&&body.includes(value),'真人回執的 '+label+' 須在原件或其隨附轉錄中可定位');
  need(versions.some(v=>body.includes(v)) ||
    (typeof receipt.resultLocator==='string'&&receipt.resultLocator.trim()&&body.includes(receipt.resultLocator)&&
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
// Scan backwards, bounded memory even for long Codex rollouts. Only a native user event is a human reply.
function *recentLines(file){
  const fd=fs.openSync(file,'r'),buf=Buffer.alloc(65536);let offset=fs.fstatSync(fd).size,carry=Buffer.alloc(0);
  try{
    while(offset>0){
      const n=Math.min(buf.length,offset);offset-=n;fs.readSync(fd,buf,0,n,offset);
      const part=Buffer.concat([buf.subarray(0,n),carry]);let end=part.length,idx;
      while(end>0&&(idx=part.lastIndexOf(10,end-1))>=0){if(idx+1<end)yield part.toString('utf8',idx+1,end);end=idx;}
      carry=part.subarray(0,end);
    }
    if(carry.length)yield carry.toString('utf8');
  }finally{fs.closeSync(fd);}
}
function humanMessage(binding,session,quote,{since,until=Date.now()+1000,exact=false}){
  const needle=JSON.stringify(quote).slice(1,-1);
  for(const file of humanFiles(binding,session).reverse()){
    if(!fs.existsSync(file))continue;
    for(const line of recentLines(file)){
      if(!line.includes(needle))continue;
      let row;try{row=JSON.parse(line);}catch{continue;}
      const at=Date.parse(row.timestamp);
      if(!Number.isFinite(at)||at<since||at>until)continue;
      let words;
      if(binding.platform==='codex'){
        if(row.type!=='event_msg'||row.payload?.type!=='user_message')continue;
        words=row.payload.message;
        if(typeof words!=='string'||/^\s*(?:<codex_delegation>|<subagent_notification>|Message Type: (?:MESSAGE|NEW_TASK))/u.test(words))continue;
      }else{
        if(row.sessionId!==session||require('./guard.cjs').inputSource(row)!=='human')continue;
        const content=row.message.content;
        words=typeof content==='string'?content:content.filter(block=>block.type==='text').map(block=>block.text).join('\n');
      }
      if(exact?words.trim()===quote:words.includes(quote))
        return {kind:'native',session,at:new Date(at).toISOString(),source:file,sha256:crypto.createHash('sha256').update(line).digest('hex')};
    }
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
    need(original,'未在本案監督對話讀到相符的真人原話與時間；外部答覆請引用本案原件');
    return original;
  }
  const e=statement.external;
  const source=(binding.sources||[]).find(ref=>ref.path===e.source);
  need(source&&typeof e.review==='string'&&e.review.trim(),'開案外部引文須是本案登記的來源原件，並由監督核對回答人及其原意');
  review().proof(binding,source,'開案真人確認原件');
  const transcript=e.transcript?artifact(binding,e.transcript,'開案真人確認原件的逐字轉錄'):source;
  const body=fs.readFileSync(transcript.path,'utf8');
  const stamp=e.timestamp||statement.at,actualTime=Date.parse(stamp);
  need(Number.isFinite(actualTime)&&actualTime>=from&&actualTime<=until&&
    [e.author,e.locator,quote,stamp].every(v=>typeof v==='string'&&v.trim()&&body.includes(v)),
    '外部開案確認須能在原件／轉錄定位作者、位置、原話及研究後的實際時間');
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
module.exports={inventory,atStage,prepare,assertHuman,openingConfirmation};
