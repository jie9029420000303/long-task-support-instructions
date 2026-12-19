// Preserve the locked contract; replay source-backed user amendments separately.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const need=(ok,message)=>{if(!ok)throw Error(message);};
const text=value=>typeof value==='string'&&value.trim();
// A time a model writes names its date, clock time and zone, and reads back as that instant (2026-11-10: Node's
// Date.parse took the perl locale warning 'LC_ALL = "C.UTF-8",' as 2001-07-31, and an OPS amendment recorded it as
// Jay's time). Returns epoch ms, or null for anything else, such as '11/10 08:48' or '05:5x'.
const EXACT_TIME=/^(\d{4})-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;
function exactTime(value){
  const match=typeof value==='string'&&EXACT_TIME.exec(value);
  const ms=match?Date.parse(value):NaN,year=match?Number(match[1]):0;
  return Number.isFinite(ms)&&year>=2020&&year<2100?ms:null;
}
// A time already past may be rounded up to the minute, so up to one minute after the clock still counts as now.
const notLater=ms=>ms!==null&&ms<=Date.now()+60000;
function inside(file,root){const rel=path.relative(root,file);return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));}
// The real path of a regular file inside the allowed roots, or null. A link is judged by the file it reaches: on
// 2026-12-17 a link inside the run to an answer kept outside it was accepted and the pending item recorded answered.
function within(file,roots){
  try{const real=fs.realpathSync(file);return fs.statSync(real).isFile()&&roots.some(root=>fs.existsSync(root)&&inside(real,fs.realpathSync(root)))?real:null;}
  catch{return null;}
}
const journal=run=>{const file=require('./lanes.cjs').taskFile(run,'contract-amendments.jsonl');return fs.existsSync(file)?fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)):[];};
// No live process may write the run while its contract state is changed or copied. self: the PID of a Codex watcher
// that records an amendment itself (2026-11-09); its own lock is not another writer, every other live owner still is.
function idle(run,names,self){
  for(const name of names){
    const file=path.join(run,name);if(!fs.existsSync(file))continue;
    const owner=read(file);if(self&&owner.pid===self)continue;
    let alive=false;try{process.kill(owner.pid,0);alive=true;}catch(error){alive=error.code!=='ESRCH';}
    need(!alive,'Run writer is active: '+name);
  }
}
// Run records that speak for Jay (amendments, the pending-decision ledger) are written only by the supervisor's own chat.
function supervisorOnly(binding){
  const caller=binding.platform==='codex'?process.env.CODEX_THREAD_ID:process.env.CLAUDE_SESSION_ID;
  if(caller)need([binding.supervisorId,binding.toolSessionId].includes(caller),'Only the original supervisor may update this run');
}
function safePoint(run,binding,{self}={}){
  const state=read(path.join(run,'daemon-state.json'));
  need(!fs.existsSync(path.join(run,'STOP'))&&!['accepted','stopped'].includes(state.phase),'Stopped or accepted run cannot be changed');
  need(!state.pending&&!state.inflight,'Finish the pending event and reconcile delivery before updating the run');
  idle(run,['watcher.lock','dispatch-write.lock'],self);
  supervisorOnly(binding);
}
// A quote stands for someone's words only when it is cut where the text breaks: at its start or end, or beside a space
// or a punctuation mark, Chinese or English. A cut inside a run of characters is refused, so "我不同意這個修約" never
// yields "同意這個修約", whether the words are read from the chat or from a saved original. What they mean stays the
// supervisor's reading. Spaces and line breaks around the quote never count. exact: the whole text, trimmed, is the quote.
const wordBreak=/[\s\p{P}\p{S}]/u;
// Whether text from at to end is cut where the text breaks.
function stands(text,at,end){
  const before=[...text.slice(Math.max(0,at-2),at)].at(-1),after=[...text.slice(end,end+2)][0];
  const first=[...text.slice(at,at+2)][0],last=[...text.slice(Math.max(at,end-2),end)].at(-1);
  return (!before||wordBreak.test(before)||wordBreak.test(first))&&(!after||wordBreak.test(after)||wordBreak.test(last));
}
function quoted(words,quote,exact){
  quote=String(quote).trim();
  if(exact)return words.trim()===quote;
  for(let at=words.indexOf(quote);at>=0&&quote;at=words.indexOf(quote,at+1))if(stands(words,at,at+quote.length))return true;
  return false;
}
// Where a quote stands in words: 'absent', 'cut', or '' when it stands (quoted). Spaces and line breaks around it never
// count. Inside it they count as written, except where loose: the older checks for a quote received this turn and for
// a source document's words ignored them on both sides. written: the words are a JSON file as written, each escape in
// them judged as the character it stands for (asWritten).
function findQuote(body,quote,{loose=true}={},written=null){
  const words=String(quote).trim(),places=[];
  if(words&&!loose)for(let at=body.indexOf(words);at>=0;at=body.indexOf(words,at+1))places.push([at,at+words.length]);
  if(words&&loose){
    const pattern=new RegExp([...words.replace(/\s+/g,'')].map(ch=>ch.replace(/[\\^$.*+?()[\]{}|/]/g,'\\$&')).join('\\s*'),'gu');
    for(let m=pattern.exec(body);m;pattern.lastIndex=m.index+1,m=pattern.exec(body))places.push([m.index,m.index+m[0].length]);
  }
  const stand=!written?(at,end)=>stands(body,at,end):(at,end)=>written.at[at]!==undefined&&written.at[end]!==undefined&&stands(written.text,written.at[at],written.at[end]);
  return !places.length?'absent':places.some(([at,end])=>stand(at,end))?'':'cut';
}
// A JSON file as written, each escape read as the one character it stands for: "\u3002" is 。, "\n" a line break and
// "\u540c" 同. text: those characters. at[i]: where offset i of the file falls in text, undefined inside an escape or a
// character, so a quote that starts or ends there is cut. Two escapes that write one character as a surrogate pair are
// that one character. A backslash that starts no escape is itself.
const ESCAPE=/\\(?:u([dD][89abAB][0-9a-fA-F]{2})\\u([dD][c-fC-F][0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|(["\\/bfnrt]))/y;
const ESCAPED={'"':'"','\\':'\\','/':'/',b:'\b',f:'\f',n:'\n',r:'\r',t:'\t'};
function asWritten(raw){
  let text='';const at=[];
  for(let i=0;i<raw.length;){
    at[i]=text.length;ESCAPE.lastIndex=i;
    const m=raw[i]==='\\'&&ESCAPE.exec(raw);
    const ch=!m?String.fromCodePoint(raw.codePointAt(i)):m[1]?String.fromCharCode(parseInt(m[1],16),parseInt(m[2],16)):m[3]?String.fromCharCode(parseInt(m[3],16)):ESCAPED[m[4]];
    text+=ch;i+=m?m[0].length:ch.length;
  }
  at[raw.length]=text.length;
  return {text,at};
}
// A saved original as read. A byte order mark some writers put first is none of his words, and a JSON file that starts
// with one does not parse: read as plain text, "\u540c\u610f" (同意) copied out of "\u6211\u4e0d\u540c\u610f" (我不同意)
// stood after the backslash and was taken (r5_intake_legacy finding 2).
const original=file=>fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'');
// The words a saved original holds. A JSON snapshot keeps them in its string values, a line break stored as a backslash
// and an n, other characters maybe escaped: read raw, the n before his next line looked like part of a word, and a
// whole line he wrote was refused as cut (r4_intake_formats finding 1). Each value is decoded onto its own line, so a
// quote is found and cut where his text breaks. A JSON Lines file is decoded line by line. JSON that does not parse
// holds no decoded words: it is read as written (findInSource). Any other file is read as written. body: the file as
// already read.
function sourceText(file,body=original(file)){
  if(!/\.jsonl?$/i.test(file))return body;
  const strings=value=>typeof value==='string'?[value]:value&&typeof value==='object'?Object.values(value).flatMap(strings):[];
  const decode=raw=>{try{return strings(JSON.parse(raw)).join('\n');}catch{return '';}};
  return /\.jsonl$/i.test(file)?body.split('\n').map(decode).join('\n'):decode(body);
}
// Where a quote stands in a saved original (findQuote). In a JSON file it is looked for in the words the file holds, and
// only when it is nowhere in them in the file as written, so a quote copied with its JSON escapes, as v1.33.0 took one,
// is still taken, new or recorded. Either way a cut is judged by the characters he wrote, each escape read as the one
// it stands for (asWritten): "\u6211\u4e0d\u540c\u610f\u9019\u500b\u4fee\u7d04\u3002" (我不同意這個修約。) stands at its
// full stop, a line copied from just after a "\n" starts where his line does, and "\u540c\u610f" (同意) copied out of
// "\u6211\u4e0d\u540c\u610f" (我不同意) is cut as 同意 is. A quote found cut in his words is never taken from the file as
// written, so a key reading "同意這個修約" cannot save one cut out of "我不同意這個修約". JSON that does not parse is
// read as written by the same rule.
function findInSource(file,quote,options){
  const raw=original(file);
  if(!/\.jsonl?$/i.test(file))return findQuote(raw,quote,options);
  const found=findQuote(sourceText(file,raw),quote,options);
  return found!=='absent'?found:findQuote(raw,quote,options,asWritten(raw));
}
// Jay's words count only from a saved snapshot inside the allowed roots whose hash still matches. The hash and the quote
// are read from the same real file that passed the root check, and the quote stands as written where his text breaks
// (findInSource). recorded: a journal row, or an interrupted write being finished, passed the checks of the version that
// wrote it. It replays as recorded, its source unchanged and still holding the quote. The cut is checked only when
// words are first recorded, as authority.at is in append.
function userSource(source,quote,allowedRoots,recorded=false){
  const real=source&&typeof source.path==='string'&&path.isAbsolute(source.path)&&within(source.path,allowedRoots);
  need(real&&sha(real)===source.sha256,'User source missing, outside allowed roots or changed');
  const found=findInSource(real,quote,{loose:false});
  need(found!=='absent','存檔原文裡找不到這段引文。請照原文逐字引用，中間的空白與換行要和原文相同，頭尾的空白不計。JSON 檔可照解開後的文字引用，也可照檔案原樣引用');
  need(recorded||found!=='cut','存檔原文裡的這段引文，頭或尾落在字中間，可能把原意截反。請引用到標點、空白處或整句');
}
function base(run,binding){const file=path.join(run,'contract.json');need(sha(file)===binding.contractSha256,'Locked contract changed');return read(file);}
// known: criterion IDs already in scope, including ones added by earlier amendments. recorded: as in userSource.
function validateRow(row,binding,contract,known=new Set(contract.criteria.map(item=>item.id)),recorded=false){
  need(row&&/^[A-Za-z0-9_-]+$/.test(row.id)&&row.contractSha256===binding.contractSha256,'Amendment needs unique ID and locked contract hash');
  const authority=row.authority;
  need(authority?.role==='user'&&text(authority.quote)&&text(authority.locator)&&Number.isFinite(Date.parse(authority.at)),'Amendment needs the human user quote, source locator and timestamp');
  userSource(authority.source,authority.quote,binding.allowedRoots,recorded);
  need(Array.isArray(row.changes)&&row.changes.length,'Amendment has no changes');
  const seen=new Set(),added=new Set();
  for(const change of row.changes){
    need(change&&['exclude','replace','restore','authorization','add'].includes(change.action)&&text(change.id)&&!seen.has(change.id),'Invalid or duplicate amendment change');seen.add(change.id);
    if(change.action==='authorization'){need(text(change.scope)&&text(change.instruction),'Authorization needs scope and instruction');continue;}
    // Jay may add a criterion (2026-10-11); it never rewrites the locked contract and must pass before acceptance.
    if(change.action==='add'){
      need(/^[A-Za-z0-9_-]+$/.test(change.id)&&!known.has(change.id),'Added criterion needs a new unique ID');
      for(const key of ['requirement','verify'])need(text(change[key]),'Added criterion needs '+key);
      added.add(change.id);continue;
    }
    need(known.has(change.id),'Amendment references an unknown criterion');
    if(change.action==='replace')for(const key of ['requirement','verify'])need(text(change[key]),'Replacement needs '+key);
  }
  return row;
}
// The pending answers, journal and owner hash share one commit point. A crash
// between renames must not expose an unbound grant, nor let a retry append it twice.
const task=run=>require('./lanes.cjs').taskRun(run);
const marker=run=>path.join(task(run),'contract-commit.json');
function settled(run){
  need(!fs.existsSync(marker(run)),'修約寫入中斷，請用相同輸入重送 amend，核對原件後接續');
}
const checksum=file=>fs.existsSync(file)?sha(file):null;
function publish(run,request){
  const dir=task(run),ticket=read(marker(run));
  need(ticket.request===digest(request),'修約尚未完成，請重送同一份 amend');
  const changes=[];
  for(const name of ['contract-amendments.jsonl','binding.json','pending-decisions.json']){
    const pair=ticket.files[name];if(!pair)continue;
    const file=path.join(dir,name),actual=checksum(file);
    if(actual===pair.next)continue;
    need(actual===pair.before&&sha(file+'.prepared')===pair.next,'修約寫入中斷後原件已變更，請核對 '+name);
    changes.push(file);
  }
  for(const file of changes)fs.renameSync(file+'.prepared',file);
  fs.unlinkSync(marker(run));
}
function commit(run,request,files){
  const ticket={request:digest(request),files:{}};
  for(const [name,bytes] of Object.entries(files)){
    const file=path.join(task(run),name);
    fs.writeFileSync(file+'.prepared',bytes,{mode:0o600});
    ticket.files[name]={before:checksum(file),next:sha(file+'.prepared')};
  }
  fs.writeFileSync(marker(run)+'.tmp',JSON.stringify(ticket),{mode:0o600});
  fs.renameSync(marker(run)+'.tmp',marker(run));
  publish(run,request);
}
function recover(run,binding,input,options={}){
  if(!fs.existsSync(marker(run)))return;
  const lanes=require('./lanes.cjs');
  lanes.withTaskLock(run,'pending-decisions.lock',()=>update(run,binding,()=>{
    if(!fs.existsSync(marker(run)))return;
    userSource(input.authority.source,input.authority.quote,binding.allowedRoots,true);
    publish(run,input);
  },options));
}
function effective(run,binding){
  settled(run);
  const contract=base(run,binding),file=require('./lanes.cjs').taskFile(run,'contract-amendments.jsonl');
  const expected=require('./lanes.cjs').contractState(run);
  if(!fs.existsSync(file)){need(!expected,'Amendment journal is missing');return contract;}
  need(!expected||sha(file)===expected,'Amendment journal changed; reconcile before continuing');
  const rows=journal(run);
  need(rows.length,'Amendment journal is empty');
  const criteria=new Map(contract.criteria.map(item=>[item.id,{...item}])),excluded=new Map(),authorizationUpdates=new Map(),ids=new Set();
  const added=new Map(),known=new Set(contract.criteria.map(item=>item.id));
  let prior=binding.contractSha256;
  for(const row of rows){
    validateRow(row,binding,contract,known,true);need(!ids.has(row.id)&&row.previousSha256===prior,'Amendment journal order or ID is invalid');ids.add(row.id);prior=digest(row);
    for(const change of row.changes){
      const original=contract.criteria.find(item=>item.id===change.id)||added.get(change.id);
      if(change.action==='authorization'){authorizationUpdates.set(change.id,{...change,authority:row.authority});continue;}
      if(change.action==='add'){
        const item={id:change.id,requirement:change.requirement,verify:change.verify,
        ...Object.fromEntries(['mainPath','protectedBy','premise','restriction','verificationPlan'].filter(k=>Object.hasOwn(change,k)).map(k=>[k,change[k]])),source:row.authority.locator,amendmentId:row.id,authority:row.authority,added:true};
        added.set(change.id,item);known.add(change.id);criteria.set(change.id,{...item});continue;
      }
      if(change.action==='exclude'){excluded.set(change.id,{...(criteria.get(change.id)||excluded.get(change.id)||original),amendmentId:row.id,authority:row.authority});criteria.delete(change.id);}
      else if(change.action==='restore'){criteria.set(change.id,{...original});excluded.delete(change.id);}
      else {criteria.set(change.id,{...original,requirement:change.requirement,verify:change.verify,
        ...Object.fromEntries(['mainPath','protectedBy','premise','restriction','verificationPlan'].filter(k=>Object.hasOwn(change,k)).map(k=>[k,change[k]])),source:row.authority.locator,amendmentId:row.id,authority:row.authority});excluded.delete(change.id);}
    }
  }
  need(criteria.size,'An empty effective scope cannot establish acceptance');
  return {...contract,criteria:[...criteria.values()],excluded:[...excluded.values()],authorizationUpdates:[...authorizationUpdates.values()],contractStateSha256:sha(file)};
}
// A new run that continues the same task (another platform, supervisor or executor chat) takes the old locked contract,
// its whole amendment journal and its pending-decision ledger byte for byte: every user grant keeps its quote, locator,
// time and source hash, the effective contract hash stays the same, and Jay's open questions stay open. 2026-10-13 the
// GDB move to Claude rebuilt a contract from the effective view instead and left Jay's grants behind (among them
// 「代我回答所有執行對話」); the new supervisor then sent Jay five decision cards in 7.5 hours.
const CARRIED=['contract.json','contract-amendments.jsonl','source-relocations.json','pending-decisions.json','segments.json','efficiency.json','production.json','prior-art.json','intake.json','deploy.json','verification-timing.json'];
function inherit(previous,allowedRoots){
  need(typeof previous==='string'&&path.isAbsolute(previous)&&fs.existsSync(path.join(previous,'binding.json')),'inheritFrom must be the absolute path of an existing run');
  need(Array.isArray(allowedRoots),'Invalid allowed roots');
  // runtime-state.json names the Codex run-watch parent, which would relaunch the old run's watcher after the copy.
  idle(previous,['watcher.lock','dispatch-write.lock','contract-update.lock','runtime-state.json']);
  const old=read(path.join(previous,'binding.json')),contract=base(previous,old),rows=journal(previous);
  const relocations=path.join(previous,'source-relocations.json');
  const moved=new Map((fs.existsSync(relocations)?read(relocations).entries||[]:[]).map(entry=>[entry.originalPath,entry.relocatedPath]));
  const intact=(file,hash)=>text(file)&&fs.existsSync(file)&&sha(file)===hash,allowed=file=>Boolean(within(file,allowedRoots));
  // Name every missing, changed or out-of-scope source at once, so one pass can fix them all.
  const problems=[];
  for(const source of contract.sources){
    const relocated=moved.get(source.path);
    if(!intact(source.path,source.sha256)&&!(relocated&&intact(relocated,source.sha256)&&allowed(relocated)))problems.push('locked source missing or changed: '+source.path);
  }
  for(const row of rows){
    const source=row.authority?.source||{};
    if(!intact(source.path,source.sha256))problems.push(row.id+' user source missing or changed: '+source.path);
    else if(!allowed(source.path))problems.push(row.id+' user source outside allowed roots: '+source.path);
  }
  need(!problems.length,'Cannot inherit '+previous+': '+problems.join('; '));
  const current=effective(previous,old);
  return {run:previous,binding:old,contract,files:CARRIED.filter(name=>fs.existsSync(path.join(previous,name))),contractStateSha256:current.contractStateSha256||null,
    summary:{from:previous,platform:old.platform,amendments:rows.map(row=>row.id),authorizationUpdates:(current.authorizationUpdates||[]).map(item=>item.id)}};
}
// init takes a new task's own contract, or inheritFrom for the same task continued from another run, never both. A
// contract rebuilt from effective-contract output is refused: its grants have no journal behind them and vanish from
// the effective view as soon as the new run records its first amendment.
function startContract(input){
  need(!input.inheritFrom!==!input.contract,'Give either a new contract or inheritFrom (the run this one continues)');
  if(input.inheritFrom){const inherited=inherit(input.inheritFrom,input.allowedRoots);return {contract:inherited.contract,inherited};}
  const rebuilt=typeof input.contract==='object'?['authorizationUpdates','excluded','contractStateSha256'].filter(key=>Object.hasOwn(input.contract,key)):[];
  need(!rebuilt.length,'Contract was rebuilt from effective-contract ('+rebuilt.join(', ')+'); continue the old run with inheritFrom so every user grant keeps its journal');
  return {contract:input.contract,inherited:null};
}
// Locking, freezing or keeping a version as is needs that version's measured run time, within the expectation (Jay
// 2026-11-30 item 8 ③): on 2026-11-25 workspace E kept V54 as is with no speed measurement, and both later speed fixes had
// to change the two locked programs. A new delegated decision or a new authorization that reads as a lock carries
// lock.efficiency; rows already recorded replay as they are.
const LOCK=/(?:鎖定|凍結|原樣保留|定版)[^，。；\n]{0,12}(?:版本|版號|V\d+)|V\d+[^，。；\n]{0,10}(?:鎖定|凍結|原樣保留)|\bfreeze\b|\block(?:ed)?\s+(?:the\s+)?version/i;
function locksVersion(...texts){return LOCK.test(texts.filter(value=>typeof value==='string').join('\n'));}
function lockOf(value,label){
  const measured=value?.efficiency;
  need(measured&&Number.isFinite(measured.measuredMinutes)&&Number.isFinite(measured.expectedMinutes)&&measured.expectedMinutes>0&&text(measured.source),
    label+': 鎖定、凍結或原樣保留版本要附 lock.efficiency：measuredMinutes（這個版本的實測分鐘）、expectedMinutes（效率預期分鐘）與 source（實測紀錄位置）');
  need(measured.measuredMinutes<=measured.expectedMinutes,label+': 這個版本實測 '+measured.measuredMinutes+' 分鐘，超過效率預期 '+measured.expectedMinutes+
    ' 分鐘，不能鎖定：先改善效率，或照驗收程序回報');
  return {version:text(value.version)?value.version.trim():null,efficiency:{measuredMinutes:measured.measuredMinutes,expectedMinutes:measured.expectedMinutes,source:measured.source.trim()}};
}
function append(run,binding,input,options={}){
  safePoint(run,binding,options);
  const contract=base(run,binding),file=require('./lanes.cjs').taskFile(run,'contract-amendments.jsonl');
  const current=effective(run,binding),rows=journal(run);
  const prior=rows.find(row=>row.id===input.id);
  if(prior){const {previousSha256,...saved}=prior;need(JSON.stringify(saved)===JSON.stringify(input),'Recorded amendment is immutable');return {recorded:true,alreadyRecorded:true};}
  if(binding.workflowVersion===11)require('./task-policy.cjs').amendment(current,input);
  validateRow(input,binding,contract,new Set([...current.criteria,...(current.excluded||[])].map(item=>item.id)));
  for(const change of input.changes)if(change.action==='authorization'&&(change.lock!=null||locksVersion(change.scope,change.instruction)))lockOf(change.lock,change.id);
  // A new row only: rows already in the journal replay as recorded (an OPS row of 2026-11-10 holds the warning text).
  need(notLater(exactTime(input.authority.at)),'authority.at must be the time of Jay\'s words with date, time and zone, not later than now (for example '+
    new Date().toISOString()+'); got '+JSON.stringify(input.authority.at));
  const row={...input,previousSha256:rows.length?digest(rows.at(-1)):binding.contractSha256};
  // Validate the proposed complete scope before committing its immutable journal entry.
  const allExcluded=new Set(effective(run,binding).excluded?.map(item=>item.id)||[]);
  for(const change of row.changes){if(change.action==='exclude')allExcluded.add(change.id);else if(['restore','replace'].includes(change.action))allExcluded.delete(change.id);}
  need(allExcluded.size<contract.criteria.length,'Cannot exclude every acceptance criterion');
  const bytes=(fs.existsSync(file)?fs.readFileSync(file,'utf8'):'')+JSON.stringify(row)+'\n';
  // Recorded once for the task, in the run folder's binding.json, whichever lane recorded it (lanes.contractState).
  const bindingFile=path.join(require('./lanes.cjs').taskRun(run),'binding.json'),owner=read(bindingFile);
  owner.contractStateSha256=crypto.createHash('sha256').update(bytes).digest('hex');
  commit(run,options.request||input,{'contract-amendments.jsonl':bytes,'binding.json':JSON.stringify(owner,null,2)+'\n',
    ...(options.ledger?{'pending-decisions.json':JSON.stringify(options.ledger,null,2)+'\n'}:{})});
  const result=effective(run,binding);
  return {recorded:true,contractStateSha256:result.contractStateSha256,active:result.criteria.map(item=>item.id),excluded:result.excluded.map(item=>item.id)};
}
function attachAcceptance(run,binding,progress){
  safePoint(run,binding);
  const {parse}=require('./dispatch-audit.cjs'),acceptance=require('./acceptance-audit.cjs');
  const file=path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json');
  const snapshot=parse(read(file),binding);
  acceptance.validate(progress,effective(run,binding),run);
  acceptance.record(run,progress,file);
  snapshot.acceptance=progress;
  fs.writeFileSync(file+'.tmp',JSON.stringify(snapshot,null,2)+'\n');fs.renameSync(file+'.tmp',file);
  // Changed on the binding as it is on disk under this lock (lanes.updateBinding), so a root add-root wrote after the caller read it stays.
  binding.dispatchAudit=require('./lanes.cjs').updateBinding(run,fresh=>fresh.dispatchAudit={...fresh.dispatchAudit,enabled:true,snapshot:fresh.dispatchAudit?.snapshot||'dispatch.json',acceptance:true,acceptanceAttachedAt:new Date().toISOString()});
  return {attached:true,revision:progress.revision,items:progress.items.length};
}
function update(run,binding,work,options={}){
  safePoint(run,binding,options);
  return require('./lanes.cjs').withTaskLock(run,'contract-update.lock',work);
}
module.exports={recover,settled,locksVersion,lockOf,effective,safePoint,supervisorOnly,quoted,findQuote,sourceText,findInSource,userSource,within,journal,inherit,startContract,exactTime,notLater,append:(run,binding,input,options)=>update(run,binding,()=>append(run,binding,input,options),options),
  attachAcceptance:(run,binding,input)=>update(run,binding,()=>attachAcceptance(run,binding,input))};
