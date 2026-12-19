'use strict';
// The skill's own error log (Jay 2026-12-19:「未來監督技能執行過程中，有發生技能錯誤或程式缺陷阻滯，排除後要到這對話紀錄。
// 作為日後更新長任務監督技能的依據」). Until then the log conversation was named only in a supervisor's start prompt, so a
// run started without that line reported nothing. The same day Jay chose (己B) to send the closing review's revision
// suggestions, knowledge-recovery's skill destination, through this entry too, marked 改版建議.
// The supervisor judges whether something was a skill error and writes what happened. The program checks every field
// and evidence hash, attaches what the supervisor should not have to type (installed version, task, links, time), keeps
// one entry per key with its revisions, and the integrating lane's watcher (native-watch.cjs relaySkillIssues) delivers
// each revision with relayIncident's marker, read-back and proven-loss rules. A V4 run closes only with its closing
// statement, every registration received, every recovered watch incident classified and every knowledge-recovery case
// due either suggested or judged a pure project problem (guard.cjs accept).
// Codex only for now. Claude Code aligns later (Jay 2026-12-19 戊, its references/待對齊Codex清單.md).
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const lanes=require('./lanes.cjs'),contractState=require('./contract-state.cjs'),notify=require('./notify.cjs');
const FILE='skill-issues.json',LOCK='skill-issues.lock';
const KEY=/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const TYPE={error:'技能錯誤',suggestion:'改版建議'};
// Field names as a refusal or the delivered message says them.
const NAMES={key:'登記 key',occurredAt:'發生時間',symptom:'現象',stalledMinutes:'卡住多久（分鐘）',skillFiles:'相關技能檔或指令',impact:'影響',
  rootCause:'根因',fix:'排除方式',fixedAt:'排除時間',evidence:'證據',incidents:'關聯的背景監看事故',criterionId:'條文',suggestion:'改版建議內容',review:'結案檢討路徑'};
const REQUIRED={error:['key','occurredAt','symptom','stalledMinutes','skillFiles','impact','rootCause','fix','fixedAt','evidence'],
  suggestion:['key','criterionId','evidence','suggestion','review']};
const need=(ok,message)=>{if(!ok)throw Error(message);};
const nonEmpty=value=>typeof value==='string'&&value.trim().length>0;
const absent=value=>value===undefined||value===null||typeof value==='string'&&!value.trim()||Array.isArray(value)&&!value.length;
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
const clip=(value,length)=>{const s=String(value??'').replace(/\s+/g,' ').trim();return s.length>length?s.slice(0,length-1)+'…':s;};
const stamp=()=>new Date().toISOString();
const taipei=at=>require('./execution-wake.cjs').taipei(Date.parse(at));
const label=item=>TYPE[item.type]+' '+item.key+'（第 '+item.revision+' 版）';
const summaryOf=item=>clip(item.type==='error'?item.fields.symptom:item.fields.suggestion,60);
// What a failed send's line says when provenLost (native-watch.cjs) reports the log conversation has no rollout here.
const NO_LOG='收件對話在本機找不到紀錄，背景監看證明不了沒送到，不會自動重送，請核對 notify.json 的 skillIssueThread';
function readJson(file,empty){try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code==='ENOENT')return empty;throw error;}}
const ledgerFile=task=>path.join(task,FILE);
function load(task){
  const ledger=readJson(ledgerFile(task),null);
  if(!ledger)return {schema:1,items:[],incidents:{},incidentHistory:[],recoveries:{},recoveryHistory:[],closing:null,closingHistory:[]};
  need(Array.isArray(ledger.items),FILE+' 讀不到登記清單，先還原這個檔再登記');
  return {incidents:{},incidentHistory:[],recoveries:{},recoveryHistory:[],closing:null,closingHistory:[],...ledger};
}
function save(task,ledger){const file=ledgerFile(task),tmp=file+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,JSON.stringify(ledger,null,2)+'\n');fs.renameSync(tmp,file);}
function ended(task){
  if(fs.existsSync(path.join(task,'STOP')))return true;
  try{return ['accepted','stopped'].includes(readJson(path.join(task,'daemon-state.json'),{})?.phase);}catch{return false;}
}
// The conversation the log goes to, from Jay's notify.json like stallNotifyThread. A test run reads only its own config.
function target(run){
  if(notify.temporary(run)&&!process.env.LONG_TASK_NOTIFY_CONFIG)return null;
  try{const value=JSON.parse(fs.readFileSync(notify.configFile(),'utf8')).skillIssueThread;return nonEmpty(value)?value.trim():null;}catch{return null;}
}
// Every watch incident of the task's lanes raised for this supervisor (watch-incidents.cjs keeps one file per lane).
function incidents(task,binding){
  return lanes.all(task).flatMap(lane=>(readJson(path.join(lane.run,'watch-incidents.json'),{events:[]})?.events||[])
    .filter(item=>item.supervisorId===binding.supervisorId&&item.executorId===lane.executorId)
    .map(({id,kind,since,pendingAt,closedAt,ended:over})=>({id,lane:lane.id,kind:kind||null,since:since||null,pendingAt:pendingAt||null,closedAt:closedAt||null,ended:Boolean(over)})));
}
// Recovered: the supervisor was told (pendingAt) and the watch read again (closedAt). One closed because the run ended did not recover.
const recovered=list=>list.filter(item=>item.pendingAt&&item.closedAt&&!item.ended);
const links=ledger=>new Map(ledger.items.filter(item=>item.type==='error').flatMap(item=>(item.fields.incidents||[]).map(id=>[id,item.key])));
function unclassified(ledger,list){const linked=links(ledger);return recovered(list).filter(item=>!linked.has(item.id)&&!ledger.incidents[item.id]);}
const errorKeys=ledger=>ledger.items.filter(item=>item.type==='error').map(item=>item.key).sort();
function names(task,binding){
  let titles={},goal=null;
  try{titles=readJson(path.join(task,'daemon-state.json'),{})?.threadTitles||{};}catch{}
  try{goal=contractState.effective(task,binding).goal;}catch{}
  return {task:titles.executor||binding.executorTitle||path.basename(task),supervisor:titles.supervisor||binding.supervisorTitle||null,goal:goal?clip(goal,200):null};
}
// The skill files carry no version number. The installed files' fingerprint is what telemetry.cjs records as a task's version.
// installed() answers null when these files hold no watcher for the run's platform; the message then says so (V23-10).
function installedVersion(binding){
  const location=path.resolve(__dirname,'..'),platform=binding.platform||'codex';
  try{
    const fingerprint=require('./telemetry.cjs').installed(platform);
    return fingerprint?{fingerprint,location}:{fingerprint:null,location,error:'這份技能檔沒有 '+platform+' 平台的背景監看程式，量測程式算不出這個平台的實裝檔指紋'};
  }catch(error){return {fingerprint:null,location,error:clip(error.message,200)};}
}
function attachments(task,binding,at,ids){
  const n=names(task,binding),known=new Map(incidents(task,binding).map(item=>[item.id,item]));
  return {version:installedVersion(binding),task:n.task,goal:n.goal,supervisorTitle:n.supervisor,supervisor:'codex://threads/'+binding.supervisorId,run:task,
    registeredAt:at,registeredTaipei:taipei(at),...(ids?.length?{incidents:ids.map(id=>{const {pendingAt,ended:over,...shown}=known.get(id)||{id};return shown;})}:{})};
}
// A marker no other task or revision shares: the log conversation receives every task's registrations.
const deliveryId=(task,binding,type,key,revision)=>'skill-issue-'+digest(JSON.stringify([fs.realpathSync(task),binding.supervisorId,binding.createdAt||null,type,key,revision])).slice(0,24);

// The fields each entry takes. The missing and unknown fields of every entry are refused together, as unknown top-level
// keys are, so one refusal names all there is to fix and a typo (incident for incidents) cannot drop a link quietly
// (independent check V23-6, V23-7).
const FIELDS={error:[...REQUIRED.error,'incidents'],suggestion:REQUIRED.suggestion,incident:['id','reason'],recovery:['key','reason'],closing:['stalled','keys']};
const FORMAT={incident:'不是技能問題的背景監看事故每筆寫 {"id":"事故 id","reason":"為什麼不是技能問題"}',
  recovery:'不是技能問題的知識回收每筆寫 {"key":"知識回收 key","reason":"為什麼不是技能問題"}',closing:'結案聲明寫 {"stalled":true 或 false,"keys":[這次登記的技能錯誤 key]}'};
function shapeProblems(input){
  const problems=[],object=value=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
  const unknown=(item,type,label)=>{
    const extra=Object.keys(item).filter(name=>!FIELDS[type].includes(name));
    if(extra.length)problems.push(label+' 只收 '+FIELDS[type].join('、')+'，不認得 '+extra.join('、'));
  };
  for(const type of ['error','suggestion'])for(const item of input[type+'s']||[]){
    const label=TYPE[type]+' '+(nonEmpty(item?.key)?item.key:'（沒有 key）');
    if(!object(item)){problems.push(label+' 要寫成 JSON 物件');continue;}
    const lacking=REQUIRED[type].filter(name=>absent(item[name]));
    if(lacking.length)problems.push(label+' 缺少：'+lacking.map(name=>NAMES[name]+'（'+name+'）').join('、'));
    unknown(item,type,label);
  }
  for(const [type,list,id,name] of [['incident',input.incidents,'id','背景監看事故'],['recovery',input.recoveries,'key','知識回收']])
    for(const [index,item] of (list||[]).entries()){
      if(!object(item)){problems.push(FORMAT[type]);continue;}
      const label=name+' '+(nonEmpty(item[id])?item[id]:'第 '+(index+1)+' 筆'),lacking=[id,'reason'].filter(field=>!nonEmpty(item[field]));
      if(lacking.length)problems.push(FORMAT[type]+'，'+label+' 缺少 '+lacking.join('、'));
      unknown(item,type,label);
    }
  const c=input.closing;
  if(c!==undefined){
    if(!object(c)||typeof c.stalled!=='boolean'||!Array.isArray(c.keys)||!c.keys.every(nonEmpty))problems.push(FORMAT.closing);
    if(object(c))unknown(c,'closing','結案聲明');
  }
  return problems;
}
// Evidence as decisions cite it (guard.cjs): an absolute path inside the run's allowed roots and its current SHA-256.
function evidenceOf(list,roots,label){
  need(Array.isArray(list),label+' 的證據（evidence）寫成陣列');
  return list.map(item=>{
    need(item&&typeof item==='object'&&typeof item.path==='string'&&path.isAbsolute(item.path)&&/^[a-f0-9]{64}$/.test(item.sha256||''),
      label+' 的證據每筆寫 {"path":"絕對路徑","sha256":"64 碼小寫十六進位"}');
    const real=contractState.within(item.path,roots);
    need(real,label+' 的證據 '+item.path+' 不存在或不在本案允許的根目錄內，對話紀錄等原生檔先複製一份到 run 目錄');
    const actual=digest(fs.readFileSync(real));
    need(actual===item.sha256,label+' 的證據 '+item.path+' 雜湊不符，現在的 SHA-256 是 '+actual);
    return {path:item.path,sha256:item.sha256};
  });
}
function checkError(item,{binding,known}){
  const label='技能錯誤 '+item.key;
  need(typeof item.key==='string'&&KEY.test(item.key),label+' 的 key 只用英數字、底線或連字號，最長 64 字');
  const occurred=contractState.exactTime(item.occurredAt),fixed=contractState.exactTime(item.fixedAt);
  need(occurred!==null&&fixed!==null,label+' 的發生時間與排除時間寫含時區的 ISO 時間，例如 2026-12-19T10:44:00+08:00');
  need(contractState.notLater(occurred)&&contractState.notLater(fixed),label+' 的時間不能晚於現在');
  need(fixed>=occurred,label+' 的排除時間早於發生時間');
  for(const name of ['symptom','impact','rootCause','fix'])need(nonEmpty(item[name]),label+' 的'+NAMES[name]+'（'+name+'）要寫文字');
  need(typeof item.stalledMinutes==='number'&&Number.isFinite(item.stalledMinutes)&&item.stalledMinutes>=0,label+' 的卡住多久（stalledMinutes）寫 0 以上的分鐘數');
  need(item.stalledMinutes<=(fixed-occurred)/60000+1,label+' 卡住 '+item.stalledMinutes+' 分鐘，超過發生到排除的 '+Math.round((fixed-occurred)/60000)+' 分鐘');
  need(Array.isArray(item.skillFiles)&&item.skillFiles.every(nonEmpty),label+' 的相關技能檔或指令（skillFiles）寫成文字陣列');
  const ids=item.incidents??[];
  need(Array.isArray(ids)&&ids.every(nonEmpty)&&new Set(ids).size===ids.length,label+' 的 incidents 寫成不重複的背景監看事故 id 陣列');
  const unknown=ids.filter(id=>!known.has(id));
  need(!unknown.length,label+' 連到的背景監看事故不是本任務的：'+unknown.join('、'));
  return {key:item.key,occurredAt:item.occurredAt,symptom:item.symptom.trim(),stalledMinutes:item.stalledMinutes,skillFiles:item.skillFiles.map(value=>value.trim()),
    impact:item.impact.trim(),rootCause:item.rootCause.trim(),fix:item.fix.trim(),fixedAt:item.fixedAt,
    evidence:evidenceOf(item.evidence,binding.allowedRoots||[],label),...(ids.length?{incidents:[...ids].sort()}:{})};
}
function recoveryOf(task){
  return {items:require('./knowledge-recovery.cjs').status(task),receipts:readJson(path.join(task,'knowledge-recovery.json'),{})||{}};
}
// A revision suggestion belongs to one knowledge-recovery case, listed (tracked included) or already holding receipts.
function checkSuggestion(item,{task,binding,recovery}){
  const label='改版建議 '+item.key;
  need(typeof item.key==='string'&&KEY.test(item.key),label+' 的 key 寫知識回收的 key');
  const listed=recovery.items.find(row=>row.key===item.key);
  need(listed||recovery.receipts[item.key],label+' 的 key 不是本任務的知識回收項目，用 knowledge-recovery.cjs status RUN 查 key');
  need(nonEmpty(item.criterionId)&&(!listed||listed.criterionId===item.criterionId.trim()),label+' 的條文（criterionId）要寫 '+(listed?.criterionId||'這項回收的條文 ID'));
  need(nonEmpty(item.suggestion),label+' 的改版建議內容（suggestion）要寫文字');
  need(typeof item.review==='string'&&path.isAbsolute(item.review)&&contractState.within(item.review,[task]),
    label+' 的結案檢討路徑（review）寫 run 目錄內已存在的檔案絕對路徑');
  return {key:item.key,criterionId:item.criterionId.trim(),suggestion:item.suggestion.trim(),review:item.review,
    evidence:evidenceOf(item.evidence,binding.allowedRoots||[],label)};
}
// Content as compared: evidence or skill files in any order and a time written in another zone are the same
// registration (V23-14, V23-20). The ledger keeps what the supervisor wrote.
function comparable(fields){
  const out={...fields};
  for(const name of ['occurredAt','fixedAt']){const ms=contractState.exactTime(out[name]);if(ms!==null)out[name]=new Date(ms).toISOString();}
  if(Array.isArray(out.evidence))out.evidence=[...out.evidence].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:a.sha256<b.sha256?-1:a.sha256>b.sha256?1:0);
  if(Array.isArray(out.skillFiles))out.skillFiles=[...out.skillFiles].sort();
  return out;
}
function upsert(ledger,type,fields,{task,binding,at,result}){
  const old=ledger.items.find(item=>item.type===type&&item.key===fields.key),name=type+':'+fields.key;
  // The same problem sent again is one entry; changed content is its next revision, and the old one stays in its history.
  if(old&&JSON.stringify(comparable(old.fields))===JSON.stringify(comparable(fields))){result.unchanged.push(name);return null;}
  const revision=(old?.revision||0)+1,entry=old||{type,key:fields.key,registeredAt:at,history:[]};
  if(old)entry.history.push({revision:old.revision,fields:old.fields,attached:old.attached,delivery:old.delivery,replacedAt:at});
  Object.assign(entry,{revision,fields,attached:attachments(task,binding,at,fields.incidents),updatedAt:at,delivery:{id:deliveryId(task,binding,type,fields.key,revision)}});
  if(!old)ledger.items.push(entry);
  result[old?'updated':'recorded'].push(name);
  return entry;
}
// One change file from the supervisor's chat: errors and suggestions to send, incidents and knowledge-recovery cases
// judged not to be a skill problem, and the closing statement. Every check runs before anything is written.
function register(run,input,{now=stamp()}={}){
  const task=lanes.taskRun(path.resolve(run)),binding=readJson(path.join(task,'binding.json'),null);
  need(binding,'Run not initialized');
  require('./rework.cjs').mainlineOnly('登記技能錯誤');
  contractState.supervisorOnly(binding);
  need(input&&typeof input==='object'&&!Array.isArray(input),'輸入是一個 JSON 物件，列 errors、suggestions、incidents、recoveries 或 closing');
  const extra=Object.keys(input).filter(name=>!['errors','suggestions','incidents','recoveries','closing'].includes(name));
  need(!extra.length,'輸入只收 errors、suggestions、incidents、recoveries 與 closing，不認得 '+extra.join('、'));
  for(const name of ['errors','suggestions','incidents','recoveries'])need(input[name]===undefined||Array.isArray(input[name]),name+' 要寫成陣列');
  need(input.errors?.length||input.suggestions?.length||input.incidents?.length||input.recoveries?.length||input.closing!==undefined,'沒有要登記的內容');
  const problems=shapeProblems(input);
  need(!problems.length,problems.length===1?problems[0]:'拒收，輸入有 '+problems.length+' 處要改。'+problems.map((problem,index)=>(index+1)+'. '+problem+'。').join(''));
  const result=lanes.withTaskLock(task,LOCK,()=>{
    const ledger=load(task),result={file:ledgerFile(task),recorded:[],updated:[],unchanged:[],classified:[],recoveries:[],closing:null},fresh=[];
    const known=new Map(incidents(task,binding).map(item=>[item.id,item]));
    const errors=(input.errors||[]).map(item=>checkError(item,{binding,known}));
    const recovery=input.suggestions?.length||input.recoveries?.length?recoveryOf(task):null;
    const suggestions=(input.suggestions||[]).map(item=>checkSuggestion(item,{task,binding,recovery}));
    for(const [list,name] of [[errors,'技能錯誤'],[suggestions,'改版建議']]){
      const keys=list.map(item=>item.key);need(new Set(keys).size===keys.length,name+'的 key 在同一份輸入重複');
    }
    for(const fields of errors){
      const entry=upsert(ledger,'error',fields,{task,binding,at:now,result});
      if(!entry)continue;
      fresh.push(entry);
      // An incident judged not to be a skill problem and now tied to a skill error keeps that judgement in its history.
      for(const id of fields.incidents||[])if(ledger.incidents[id]){
        ledger.incidentHistory.push({id,...ledger.incidents[id],replacedAt:now,replacedBy:'error:'+fields.key});delete ledger.incidents[id];
      }
    }
    for(const fields of suggestions){
      const entry=upsert(ledger,'suggestion',fields,{task,binding,at:now,result});
      if(!entry)continue;
      fresh.push(entry);
      // A case judged a pure project problem and now given a suggestion keeps that judgement in its history.
      const old=ledger.recoveries[fields.key];
      if(old){ledger.recoveryHistory.push({key:fields.key,...old,replacedAt:now,replacedBy:'suggestion:'+fields.key});delete ledger.recoveries[fields.key];}
    }
    const judged=new Set();
    for(const item of input.incidents||[]){
      need(!judged.has(item.id),'背景監看事故 '+item.id+' 在同一份輸入重複');judged.add(item.id);
      need(known.has(item.id),'背景監看事故 '+item.id+' 不是本任務的');
      const linked=links(ledger);
      need(!linked.has(item.id),'背景監看事故 '+item.id+' 已連到技能錯誤 '+linked.get(item.id)+'，要改判先登記那筆技能錯誤的新版並拿掉這個事故');
      const old=ledger.incidents[item.id],reason=item.reason.trim();
      if(old?.reason===reason){result.unchanged.push('incident:'+item.id);continue;}
      if(old)ledger.incidentHistory.push({id:item.id,...old,replacedAt:now});
      ledger.incidents[item.id]={reason,at:now};result.classified.push(item.id);
    }
    // A knowledge-recovery case judged a pure project problem stays here with its reason and is never sent: the log
    // conversation takes only the skill's own problems (main-line ruling 2026-12-19, as incidents above).
    const projectOnly=new Set();
    for(const item of input.recoveries||[]){
      need(!projectOnly.has(item.key),'知識回收 '+item.key+' 在同一份輸入重複');projectOnly.add(item.key);
      need(recovery.items.some(row=>row.key===item.key)||recovery.receipts[item.key],'知識回收 '+item.key+' 不是本任務的知識回收項目，用 knowledge-recovery.cjs status RUN 查 key');
      need(!ledger.items.some(row=>row.type==='suggestion'&&row.key===item.key),'知識回收 '+item.key+' 已登記改版建議，要改判就登記那筆改版建議的新版，寫明撤回與理由');
      const old=ledger.recoveries[item.key],reason=item.reason.trim();
      if(old?.reason===reason){result.unchanged.push('recovery:'+item.key);continue;}
      if(old)ledger.recoveryHistory.push({key:item.key,...old,replacedAt:now});
      ledger.recoveries[item.key]={reason,at:now};result.recoveries.push(item.key);
    }
    if(input.closing!==undefined){
      const c=input.closing;
      const current=errorKeys(ledger),keys=[...new Set(c.keys)].sort();
      need(c.stalled===(current.length>0),current.length?'這次已登記技能錯誤 '+current.join('、')+'，結案聲明的 stalled 要寫 true':'這次沒有登記技能錯誤，結案聲明的 stalled 要寫 false');
      need(JSON.stringify(keys)===JSON.stringify(current),'結案聲明的 keys 要正好是這次登記的全部技能錯誤 '+(current.join('、')||'（沒有）'));
      if(ledger.closing?.stalled===c.stalled&&JSON.stringify(ledger.closing.keys)===JSON.stringify(keys))result.closing='unchanged';
      else{if(ledger.closing)ledger.closingHistory.push({...ledger.closing,replacedAt:now});ledger.closing={stalled:c.stalled,keys,at:now};result.closing='recorded';}
    }
    save(task,ledger);
    const thread=target(task);
    result.deliverTo=thread;
    if(fresh.length&&!ended(task))result.next=thread?'背景監看會送到長技能執行錯誤紀錄對話，讀回看到才記回執，用 status 的 skillIssues 看還沒送達的登記。':
      'notify.json 沒有設定 skillIssueThread，背景監看會用小秘書通知 Jay，設定後下一輪就送。';
    return {result,fresh};
  });
  // A finished run has no watcher left to deliver, so Jay hears of it once now.
  if(result.fresh.length&&ended(task))return tell(task,binding,result.fresh.map(item=>[item,'任務已結束，背景監看已停']),{ended:true}).then(pushed=>({...result.result,
    next:'任務已結束，背景監看已停，這次登記送不到長技能執行錯誤紀錄對話，'+(pushed?.ok?'已用小秘書請 Jay 把內容轉到該對話。':'小秘書推播也沒送出（'+clip(pushed?.error||'push failed',120)+'），回覆 Jay 時一併說明。')}));
  return result.result;
}
// Writes delivery fields only while the item is still the revision being sent: a newer revision starts its own delivery.
function update(task,item,fields){
  return lanes.withTaskLock(task,LOCK,()=>{
    const ledger=load(task),current=ledger.items.find(row=>row.type===item.type&&row.key===item.key);
    if(!current||current.delivery?.id!==item.delivery.id)return false;
    Object.assign(current.delivery,fields);save(task,ledger);Object.assign(item.delivery,fields);
    return true;
  });
}
function message(item){
  const f=item.fields,a=item.attached,previous=item.history.at(-1),current=comparable(f),before=previous?comparable(previous.fields):null;
  const changed=previous?Object.keys(NAMES).filter(name=>JSON.stringify(before[name])!==JSON.stringify(current[name])).map(name=>NAMES[name]):[];
  const lines=['【長任務技能錯誤登記】'+TYPE[item.type]+'，第 '+item.revision+' 版'+(previous?'。取代 '+previous.attached.registeredAt+' 登記的第 '+previous.revision+' 版，這版改了'+changed.join('、'):''),
    '任務名稱：'+a.task,...(a.goal?['契約目標：'+a.goal]:[]),
    '監督對話：'+(a.supervisorTitle?a.supervisorTitle+'（'+a.supervisor+'）':a.supervisor),
    'run 路徑：'+a.run,
    '登記時已安裝的技能版本：'+(a.version.fingerprint?'實裝檔指紋 '+a.version.fingerprint:'讀不到（'+a.version.error+'）')+'，安裝位置 '+a.version.location+'。技能檔沒有版本號，這是量測記錄任務版本用的同一個指紋',
    '登記時間：'+a.registeredAt+'（台北 '+a.registeredTaipei+'）'];
  if(item.type==='error')lines.push('登記 key：'+f.key,'發生時間：'+f.occurredAt,'現象：'+f.symptom,'卡住多久：'+f.stalledMinutes+' 分鐘',
    '相關技能檔或指令：'+f.skillFiles.join('、'),'影響：'+f.impact,'根因：'+f.rootCause,'排除方式：'+f.fix,'排除時間：'+f.fixedAt);
  else lines.push('知識回收 key：'+f.key,'條文：'+f.criterionId,'改版建議：'+f.suggestion,'結案檢討：'+f.review);
  lines.push('證據：',...f.evidence.map(proof=>'- '+proof.path+'（SHA-256 '+proof.sha256+'）'));
  if(a.incidents?.length)lines.push('關聯的背景監看事故：',...a.incidents.map(event=>'- '+event.id+(event.kind?'（'+[event.lane,event.kind,event.since&&event.since+' 起',event.closedAt&&event.closedAt+' 恢復'].filter(Boolean).join('，')+'）':'')));
  return lines.join('\n');
}
// Jay's phone hears once per registration revision that cannot be delivered, with the reason (Jay's spec 2026-12-19).
// Each line says why and what the watcher does next. When the run ends before the revision is read back, no round is
// left, so he hears once more and is asked to forward it (its own key, which sendOnce would otherwise take for the first push).
async function tell(task,binding,rows,{ended:over=false}={}){
  const fresh=rows.filter(([item])=>!item.delivery.toldAt||over&&!item.delivery.told?.ended);
  if(!fresh.length)return null;
  const body='【長任務技能錯誤登記送不到】『'+names(task,binding).task+'』有 '+fresh.length+' 筆登記還沒送到長技能執行錯誤紀錄對話。'+
    (over?'任務已結束，背景監看不會再送，請把內容轉到該對話。':'讀回確認收到才算送達。')+'完整內容在 '+ledgerFile(task)+'\n'+
    fresh.map(([item,why])=>'- '+label(item)+'：'+summaryOf(item)+'。原因：'+why).join('\n');
  const key='skill-issues-'+(over?'ended-':'')+digest(JSON.stringify(fresh.map(([item])=>item.delivery.id).sort())).slice(0,16);
  const pushed=await notify.sendOnce(task,key,body.length>3800?body.slice(0,3799)+'…':body);
  for(const [item] of fresh)update(task,item,{toldAt:stamp(),told:{ok:pushed.ok===true,error:pushed.ok?null:(pushed.error||'push failed'),key,ended:over}});
  return pushed;
}
// Called by the integrating lane's watcher every round with its own App calls (native-watch.cjs): send, confirmed (the
// marker in the target's rollout or its last turns) and lost (provenLost). The order is relayIncident's: the attempt is
// written before the send, a receipt only once the marker is read back, and a send without receipt is repeated only after
// its loss is proven. Each later proven loss is resent again, so the log does not stop after one retry.
// Jay hears only of what is still unread after the round's read-back, one line per registration with its last reason
// (V23-2, V23-3). Whether a send can be resent is what provenLost reports through lost this round: no rollout of the
// log conversation here, or a read of it that failed, means no loss can be proven (V23-18, V23-21). That round's
// result is kept in the ledger for status, written only when it changes, since every write to the run folder wakes the
// watcher waiting there for a decision (V23-1).
async function relay(run,binding,io){
  if(binding.lane)return null;
  const task=lanes.taskRun(path.resolve(run));
  if(!fs.existsSync(ledgerFile(task)))return null;
  const waiting=load(task).items.filter(item=>!item.delivery?.receivedAt);
  if(!waiting.length)return null;
  const thread=target(task),unread=new Map();
  for(const item of waiting){
    const id=item.delivery.id,change=fields=>update(task,item,fields);
    if(!thread){unread.set(item,'notify.json 沒有設定長技能執行錯誤紀錄對話（skillIssueThread），設定後背景監看下一輪就送');continue;}
    const round={readError:null,noLocalLog:false,asked:false};
    const confirmed=async()=>{try{return await io.confirmed(thread,id);}catch(error){round.readError??=clip(error.message,200);return false;}};
    const provable=async()=>{
      const note={};round.asked=true;
      try{return await io.lost(thread,id,item.delivery.lastAttemptAt,note);}catch(error){round.readError??=clip(error.message,200);return false;}
      finally{round.noLocalLog||=note.why==='noLocalLog';}
    };
    let done=false,failed=null;
    const same=Boolean(item.delivery.attemptedAt)&&item.delivery.target===thread;
    if(same&&await confirmed())done=true;
    else if(!same||await provable()){
      if(same){change({lostAt:[...(item.delivery.lostAt||[]),stamp()]});unread.set(item,'送出後讀回沒有看到，已證實沒送到，背景監看重送');}
      const at=stamp();
      if(!change({target:thread,attemptedAt:same?item.delivery.attemptedAt:at,lastAttemptAt:at,attempts:(item.delivery.attempts||0)+1})){unread.delete(item);continue;}
      try{await io.send(thread,'LONG_TASK_DELIVERY:'+id+'\n'+message(item));change({acceptedAt:stamp(),sendError:null});}
      catch(error){failed=error.message;change({sendError:clip(failed,200)});}
      done=await confirmed();
      if(!done&&!round.asked)await provable();
    }
    if(done){change({receivedAt:stamp()});unread.delete(item);continue;}
    const fields={};
    if((item.delivery.readError||null)!==round.readError)Object.assign(fields,{readError:round.readError,readErrorAt:round.readError&&stamp()});
    if(Boolean(item.delivery.noLocalLog)!==round.noLocalLog)fields.noLocalLog=round.noLocalLog||null;
    if(Object.keys(fields).length)change(fields);
    if(failed!==null)unread.set(item,'送不出去（'+clip(failed,120)+'），'+(round.noLocalLog?NO_LOG:round.readError?
      '這一輪讀不到收件對話（'+clip(round.readError,120)+'），讀得到之前背景監看證明不了沒送到，不會自動重送，請核對 notify.json 的 skillIssueThread':
      '背景監看每輪讀回核對，證實沒送到就重送'));
  }
  if(unread.size)await tell(task,binding,[...unread]);
  return {waiting:waiting.length};
}
// Called by the integrating lane's watcher as it exits (native-watch.cjs). A watcher that exits while the run goes on is
// started again and its next round sends. A run that was stopped or accepted gets no later round, so Jay hears once of
// each revision still unread and is asked to forward it.
async function watchEnded(run,binding){
  if(binding.lane)return null;
  const task=lanes.taskRun(path.resolve(run));
  if(!fs.existsSync(ledgerFile(task))||!ended(task))return null;
  const waiting=load(task).items.filter(item=>!item.delivery?.receivedAt);
  let phase=null;try{phase=readJson(path.join(task,'daemon-state.json'),{})?.phase;}catch{}
  const why=phase==='accepted'?'任務已結案，背景監看不會再送':'任務已停止，背景監看不會再送';
  return waiting.length?tell(task,binding,waiting.map(item=>[item,why]),{ended:true}):null;
}
// For status, brief and context: registrations not yet received and recovered incidents not yet judged, with what to do.
// Whether Jay was told is what the push recorded (told.ok), while the run goes on as after it ended (V23-4), and each
// registration shows why its send or read-back failed (V23-5). What the watcher's last round learned from provenLost
// (relay above) says when nothing will be resent (V23-18, V23-21), and only a run whose accept checks the receipts is
// told it needs them (V23-19).
function status(run,binding){
  try{
    const task=lanes.taskRun(path.resolve(run)),ledger=load(task);
    const open=unclassified(ledger,incidents(task,binding)),waiting=ledger.items.filter(item=>!item.delivery?.receivedAt);
    if(!open.length&&!waiting.length)return {};
    const next=[],thread=target(task);
    if(open.length)next.push('背景監看事故 '+open.map(item=>item.id).join('、')+' 已恢復，請判斷是不是技能問題。是就登記技能錯誤並在 incidents 連到事故 id，不是就在 incidents 寫 {"id","reason"} 記理由，都用 supervise.cjs skill-issue RUN INPUT.json。');
    if(waiting.length&&ended(task)){
      // After the run ended, Jay knows to forward a revision only once the push asking him to went out.
      const unforwarded=waiting.filter(item=>!(item.delivery?.told?.ok&&item.delivery.told.ended)).length;
      next.push('任務已結束，背景監看已停，'+waiting.length+' 筆登記沒送到長技能執行錯誤紀錄對話，'+
        (unforwarded?unforwarded+' 筆還沒用小秘書請 Jay 轉到該對話，回覆 Jay 時一併說明。':'已用小秘書請 Jay 把內容轉到該對話。'));
    }else if(waiting.length){
      const told=waiting.filter(item=>item.delivery?.toldAt),failed=told.filter(item=>!item.delivery.told?.ok).length;
      const sent=thread?waiting.filter(item=>item.delivery?.target===thread&&item.delivery.attemptedAt):[];
      const noLog=sent.filter(item=>item.delivery.noLocalLog),unreadable=sent.filter(item=>!item.delivery.noLocalLog&&item.delivery.readError);
      const why=noLog.map(item=>item.delivery.sendError||item.delivery.readError).find(Boolean);
      // guard.cjs accept runs closingCheck only for a Codex V4 run, so an older run closes without its receipts.
      const closes=binding.workflowRevision===4&&binding.platform==='codex';
      next.push(thread?waiting.length+' 筆登記等背景監看送達並讀回確認，'+(closes?'結案前要全部收到。':
        '舊案結案不核對回執，任務停止或結案時還沒收到的，背景監看結束前會用小秘書請 Jay 轉到該對話。'):
        'notify.json 沒有設定 skillIssueThread，'+waiting.length+' 筆登記送不出去，設定後背景監看下一輪就送。');
      if(noLog.length)next.push(noLog.length+' 筆送往的收件對話在本機找不到紀錄'+(why?'（'+clip(why,100)+'）':'')+
        '，背景監看證明不了沒送到，不會自動重送，請核對 notify.json 的 skillIssueThread，改成正確的對話後背景監看下一輪就送。');
      if(unreadable.length)next.push(unreadable.length+' 筆送往的收件對話在背景監看最近一輪讀不到（'+clip(unreadable[0].delivery.readError,100)+
        '），讀得到之前證明不了沒送到，不會自動重送，請核對 notify.json 的 skillIssueThread，改成正確的對話後背景監看下一輪就送。');
      if(failed)next.push(failed+' 筆用小秘書通知 Jay 的推播沒送出，回覆 Jay 時一併說明。');
      else if(told.length)next.push(told.length+' 筆已用小秘書通知 Jay。');
    }
    return {skillIssues:{file:ledgerFile(task),
      ...(waiting.length?{undelivered:waiting.map(item=>{const {target:to,attemptedAt,acceptedAt,sendError,readError,readErrorAt,noLocalLog,lostAt,toldAt,told}=item.delivery;
        return {type:item.type,key:item.key,revision:item.revision,target:to||null,attemptedAt:attemptedAt||null,acceptedAt:acceptedAt||null,
          ...(sendError?{sendError}:{}),...(readError?{readError,readErrorAt}:{}),...(noLocalLog?{noLocalLog}:{}),...(lostAt?{lostAt}:{}),...(toldAt?{toldAt,told}:{})};})}:{}),
      ...(open.length?{unclassifiedIncidents:open.map(({id,lane,kind,since,closedAt})=>({id,lane,kind,since,closedAt}))}:{}),next:next.join('')}};
  }catch(error){return {skillIssuesError:error.message};}
}
// The closing check of a V4 run (guard.cjs accept, Jay's spec 2026-12-19): the statement names whether a skill error held
// the task up and which keys, every registration was read back, every recovered watch incident is judged, and every
// knowledge-recovery case that has or gets a skill destination with this ruling has its suggestion registered or is
// judged a pure project problem with its reason. After acceptance the watcher ends, so a suggestion registered then
// could not be delivered.
function closingCheck(run,binding,decision){
  const task=lanes.taskRun(path.resolve(run)),ledger=load(task),problems=[],current=errorKeys(ledger);
  if(!ledger.closing)problems.push('還沒登記結案聲明。用 supervise.cjs skill-issue 登記 closing {"stalled":true 或 false,"keys":[…]}，寫明這次有沒有技能錯誤卡住');
  else if(ledger.closing.stalled!==(current.length>0)||JSON.stringify(ledger.closing.keys)!==JSON.stringify(current))
    problems.push('結案聲明是 '+ledger.closing.at+' 登記的，之後技能錯誤登記有變動，現在的 key 是 '+(current.join('、')||'（沒有）')+'，請重新登記 closing');
  const waiting=ledger.items.filter(item=>!item.delivery?.receivedAt);
  if(waiting.length)problems.push('這些登記還沒有回執 '+waiting.map(label).join('、')+'，背景監看送到長技能執行錯誤紀錄對話並讀回看到才算');
  const open=unclassified(ledger,incidents(task,binding));
  if(open.length)problems.push('恢復過的背景監看事故還沒歸類 '+open.map(item=>item.id).join('、')+'，是技能問題就登記技能錯誤並在 incidents 連到事故，不是就在 incidents 記理由');
  let recovery=null;
  try{recovery=recoveryOf(task);}catch(error){problems.push('知識回收紀錄讀不到（'+clip(error.message,160)+'），修好後才能核對改版建議');}
  if(recovery){
    const passed=new Set((decision?.results||[]).filter(row=>row?.status==='PASS').map(row=>row.id));
    const due=new Set([...recovery.items.filter(item=>item.status!=='tracked'||passed.has(item.criterionId)).map(item=>item.key),
      ...Object.entries(recovery.receipts).filter(([,receipts])=>receipts?.skill).map(([key])=>key)]);
    const lacking=[...due].filter(key=>!ledger.items.some(item=>item.type==='suggestion'&&item.key===key)&&!ledger.recoveries[key]);
    if(lacking.length)problems.push('知識回收還沒歸類 '+lacking.join('、')+'，是技能問題就用 suggestions 登記改版建議（結案後背景監看停止就送不出去），純專案技術問題就在 recoveries 記理由');
  }
  need(!problems.length,'還不能結案，技能錯誤登記缺 '+problems.length+' 項。'+problems.map((problem,index)=>(index+1)+'. '+problem+'。').join(''));
  return true;
}
// The dashboard section: each registration and its delivery, recovered incidents not yet judged, and the closing statement.
function page(run,binding){
  if(!binding?.supervisorId)return [];
  try{
    const task=lanes.taskRun(path.resolve(run)),ledger=load(task),open=unclassified(ledger,incidents(task,binding));
    if(!ledger.items.length&&!open.length&&!ledger.closing)return [];
    const received=ledger.items.filter(item=>item.delivery?.receivedAt).length;
    return ['## 技能錯誤登記（共 '+ledger.items.length+' 筆，已送達 '+received+' 筆）','',
      ...ledger.items.map(item=>'- '+label(item)+'：'+summaryOf(item)+'，'+(item.delivery?.receivedAt?taipei(item.delivery.receivedAt)+' 已送達':
        '還沒送達'+(item.delivery?.sendError?'（'+clip(item.delivery.sendError,60)+'）':''))),
      ...open.map(item=>'- 背景監看事故 '+item.id+' 已恢復，還沒判斷是不是技能問題'),
      ...(ledger.closing?['- 結案聲明：'+(ledger.closing.stalled?'這次有技能錯誤卡住，登記 key '+ledger.closing.keys.join('、'):'這次沒有技能錯誤卡住')+'（'+taipei(ledger.closing.at)+' 登記）']:[])];
  }catch(error){return ['## 技能錯誤登記','','登記帳讀不到（'+clip(error.message,100)+'），用 supervise.cjs status RUN 核對。'];}
}
module.exports={FILE,register,relay,watchEnded,status,closingCheck,page,target,message,incidents};
