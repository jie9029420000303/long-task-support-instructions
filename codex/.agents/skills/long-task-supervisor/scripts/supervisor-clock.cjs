// The supervisor's own clock, in tiers (Jay 2026-10-07): code first confirms the work is moving and within its
// AI-speed baselines; only a problem wakes the model to analyse and push. Every 30 minutes the check is
// recorded in clock.jsonl even when nothing is wrong, so the clock can be audited without a model turn.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const pace=require('./pace.cjs');
const {docBudgetStage,trackDocTime}=require('./dispatch-audit.cjs');
const {PROGRESS_REVIEW_MS,REVIEW_INTERVAL_MS,OVERDUE_TIERS,OVERDUE_NEAR,REPEAT_FAILURES,BLOCKED_MS,NO_EVENT_REVIEW_MS,IDLE_WORK_MS,AUTOMATION_CHECK_MS,UNPLANNED_MS,PLATFORM_ERROR_MS,executorBusy}=require('./guard.cjs');
const automations=require('./automations.cjs');
const login=require('./login-check.cjs');
const parallelTest=require('./parallel-test.cjs');
const segmentTests=require('./segment-tests.cjs');
const now=()=>new Date().toISOString();
// The executor's own rollout holds its tool calls and command results; the App tools only show messages.
function executorLog(state,binding){
  // A compacted executor continues in a newer segment; switch to it instead of reading the closed file forever.
  const file=pace.sessionFile(binding.executorId);
  if(file&&file!==state.executorLog){state.executorLog=file;state.executorOffset=0;}
  if(!file&&state.executorLog&&fs.existsSync(state.executorLog))return state.executorLog;
  return file;
}
// Commands a tool call will run (pace.cjs): also read there for database writes.
const {commandsOf}=pace;
// Polling a running job or waiting on a tool is not work: a main line that only polls one background job is idle.
function pollOnly(payload){
  if(payload.type==='function_call'){
    if(['wait','wait_agent'].includes(payload.name))return true;
    if(payload.name==='write_stdin'){try{return !JSON.parse(payload.arguments||'{}').chars;}catch{return false;}}
    return false;
  }
  const input=typeof payload.input==='string'?payload.input:'';
  return payload.type==='custom_tool_call'&&/write_stdin|custom_wait/.test(input)&&!/exec_command|apply_patch|chars\s*:\s*["'`][^"'`]/.test(input);
}
// Count failing commands the executor repeats; three identical failures mean it is retrying instead of changing
// approach. Calls still open count from any time (a turn's end closes them); failures count from the binding on.
// What a call works on, for telling a new blocked item from another refusal of the same one: the first program and
// its subcommand (cd/export prefixes skipped), or the tool name when the call runs no shell command.
function workItem(payload){
  return commandsOf(payload).length?'指令操作':'工具操作';
}
const commandKey=command=>'sha256:'+crypto.createHash('sha256').update(command).digest('hex');
// The mainline plans, dispatches, judges deliveries and submits: Git merges and commits, deployments and the dispatch
// tools are its own. Editing code or configuration (a merge conflict included), running any test and sleeping to wait
// belong to subagents (Jay 2026-11-26 decision 31, with no allowance). Each such call of the mainline's own rollout is
// noted with the files or the command it names; status, work package, evidence and document files are not code.
// What the shell runs is judged, command word first: quoted text, here-document bodies and another command's arguments
// are data (2026-11-26 工區 E: ps aux | grep -E 'buildx|vitest|playwright' was taken for a test run). A shell's -c
// string is a command line of its own and is read as one.
const TEST_COMMAND=/^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|npx\s+(?:jest|vitest|playwright\s+test|mocha)\b|pytest\b|python3?\s+-m\s+(?:pytest|unittest)\b|node\s+--test\b|(?:go|cargo|dotnet|swift|mix)\s+test\b|(?:jest|vitest|mocha|phpunit|rspec)\b|playwright\s+test\b|make\s+(?:test|check)\b|(?:mvn|gradle|\.\/gradlew)\b.*\btest\b|(?:python3?\s+)?\S*test-run\.py\b)/;
const EDIT_COMMAND=/^(?:sed\s+(?:-[a-zA-Z]*\s+)*-i|perl\s+-[a-zA-Z]*i|git\s+apply\b|git\s+checkout\s+--(?:ours|theirs)\b|git\s+mergetool\b)/;
function shellCommands(command){
  const text=String(command)
    .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\s|$)/g,'')
    .replace(/\b(?:ba|z)?sh\s+-[a-z]*c\s+(?:'([^']*)'|"((?:\\.|[^"\\])*)")/g,(match,single,double)=>';'+(single??double)+';')
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g,"''");
  return text.split(/\$\(|[;&|()\x60{}\n]|\b(?:do|then|else)\b/)
    .map(part=>part.trim().replace(/^(?:\w+=\S*\s+|(?:env|time|nohup|exec|sudo|command)\s+|timeout\s+\S+\s+)*/,'')).filter(Boolean);
}
// A wait the mainline sets itself: a command that is a sleep (after any cd), or a loop that sleeps between polls. A
// deployment script's own waiting is not in the command line and is not counted.
function commandKind(command){
  const parts=shellCommands(command);
  if(parts.some(part=>TEST_COMMAND.test(part)))return 'test';
  const first=parts.find(part=>!/^cd\b/.test(part))||'';
  if(parts.some(part=>/^sleep\s+\d/.test(part))&&(/^sleep\b/.test(first)||parts.some(part=>/^(?:while|until)\b/.test(part))))return 'sleep';
  return parts.some(part=>EDIT_COMMAND.test(part))?'edit':null;
}
// Nested exec calls build paths at runtime. Only FileChange has the resolved
// destination; an unresolved expression is a lead, never an absolute suffix.
// A collect result is the dispatch tool's data even outside the run directory. Only a whole added document in the
// collect format counts (work-package.cjs collectResult); an update hunk shows no whole document.
function patchFiles(text,observed){
  const source=String(text||''),markers=[...source.matchAll(/\*\*\* (Update|Add|Delete) File: ([^\n\\]+?)\s*(?=\\n|\n|$)/g)];
  return markers.map((match,at)=>{
    const dynamic=/\$\{|["'\x60]\s*\+/.test(match[2]);
    if(dynamic&&(observed||/\.jsonl?$/i.test(match[2])))return {unresolved:true};
    const file=dynamic?match[2].replace(/^.*["'\x60}]/,'').trim():match[2].trim();
    if(match[1]!=='Add')return file;
    const body=source.slice(match.index+match[0].length,markers[at+1]?.index??source.length).replace(/\\(["n])/g,(all,c)=>c==='n'?'\n':'"');
    const lines=body.split('\n').slice(1),end=lines.findIndex(line=>line.startsWith('*** '));
    const added=lines.slice(0,end<0?lines.length:end);
    while(added.length&&!added.at(-1))added.pop();
    return added.every(line=>line.startsWith('+'))&&require('./work-package.cjs').collectResult(file,added.map(line=>line.slice(1)).join('\n'))?'':file;
  }).filter(Boolean);
}
function selfWorkOf(payload){
  const out=[];
  const input=payload.type==='custom_tool_call'?String(payload.input||''):payload.type==='function_call'?String(payload.arguments||''):'';
  if(payload.name==='apply_patch'||/apply_patch\s*\(/.test(input))for(const file of patchFiles(input,payload.call_id)){
    if(file.unresolved)out.push({kind:'unresolved',item:'檔案路徑待核實',callId:payload.call_id});
    else out.push({kind:'edit',item:file});
  }
  for(const command of commandsOf(payload)){
    const kind=commandKind(command);
    if(kind)out.push({kind,item:command.replace(/\s+/g,' ').trim().slice(0,160),...(kind==='edit'&&require('./work-package.cjs').bookkeeping(command.trim())?{bookkeeping:true}:{})});
  }
  if(payload.type==='function_call'&&/sleep/i.test(payload.name||''))out.push({kind:'sleep',item:payload.name});
  else if(payload.type==='custom_tool_call'&&/\bsleep\s*\(|clock__sleep|setTimeout\s*\(\s*\w+\s*,\s*[1-9]\d{4,}/.test(input)&&!commandsOf(payload).length)out.push({kind:'sleep',item:payload.name||'sleep'});
  return out;
}
// Files that are not code or configuration: documents, status and work package files, evidence and anything under the
// run directory or a work package folder.
const NOT_CODE=/\.(?:md|markdown|txt|log|png|jpe?g|gif|webp|pdf|csv)$/i;
function selfWorkHits(work,run,workPackageDirectory){
  return (work?.hits||[]).filter(hit=>hit.kind!=='unresolved'&&(hit.kind!=='edit'||!(
    hit.bookkeeping||require('./work-package.cjs').bookkeeping(hit.item,run,workPackageDirectory)||
    NOT_CODE.test(hit.item)&&!/^(?:sed|perl|git)\s/.test(hit.item))));
}
function changedFiles(work,payload,at,cwd){
  const item=payload.item;
  if(!work||payload.type!=='item_completed'||item?.type!=='FileChange'||item.status!=='completed'||
     !item.changes||payload.turn_id&&payload.turn_id!==work.turnId)return;
  const files=Object.entries(item.changes);
  // exec tool ids may differ from the FileChange id. Keep every changed file
  // in this turn and only settle as many pending expressions as were resolved.
  for(const [raw,change] of files){
    const file=path.isAbsolute(raw)?raw:cwd?path.resolve(cwd,raw):null;
    if(!file){(work.unresolved||=[]).push({at,id:item.id});continue;}
    const direct=work.hits.findIndex(h=>h.kind==='edit'&&h.item===file&&!h.receipt);
    if(direct>=0)work.hits.splice(direct,1);
    else work.unresolved?.shift();
    if(require('./work-package.cjs').collectResult(file,change?.content))continue;
    for(const target of [file,change?.move_path].filter(Boolean)){
      if(!work.hits.some(h=>h.receipt===item.id&&h.item===target))
        work.hits.push({kind:'edit',item:target,receipt:item.id,at});
    }
  }
}
function selfWorkPrompt(hits){
  const name={edit:'改程式或設定',test:'跑測試',sleep:'自己等待'};
  const lines=hits.slice(0,6).map(hit=>'- '+name[hit.kind]+'：'+hit.item);
  return 'LONG_TASK_SELF_WORK：背景程式看到本回合主線自己動手：\n'+lines.join('\n')+'\n'+
    '主線只做 Git 合併與提交、部署、派工、收件判定、狀態與送驗。改程式或設定（含解 Git 衝突）、跑測試都派子代理；等子代理用 wait_agent，等外部結果用有逾時的背景監看。'+
    '這一則不叫醒監督；本回合再自己動手，背景程式會請監督處理。';
}
function safeRejection(item){
  const source=item.source?{path:item.source.path,callId:item.source.callId,outputSha256:item.source.outputSha256}:null;
  return {callId:item.callId,at:item.at,item:'工具操作',...(source?{source}:{})};
}
function migrateFailedCommands(state){
  const failed=state.failedCommands||{},converted={};
  for(const [key,value] of Object.entries(failed)){
    const safe=/^sha256:[a-f0-9]{64}$/.test(key)?key:commandKey(key);
    const existing=converted[safe];
    converted[safe]=existing?{...existing,count:Math.max(existing.count||0,value.count||0),lastAt:existing.lastAt>value.lastAt?existing.lastAt:value.lastAt}:value;
  }
  state.failedCommands=converted;
}
function trackTools(state,row,boundAt=0,sourceFile=null,sourceOffset=null){
  const payload=row.payload||{},at=row.timestamp||now();
  // The clue stores only a source locator and command hash, never the command or output itself.
  parallelTest.track(state,row,commandsOf(payload),sourceFile?{path:sourceFile,offset:sourceOffset}:null,boundAt);
  // Keep only the envelope addressed to this executor; payloads belong to the originating backend.
  if(row.type==='event_msg' && payload.type==='task_started'){state.workerMailTurn={id:payload.turn_id,senders:{}};if(Date.parse(at)>=boundAt)state.selfWork={turnId:payload.turn_id||at,hits:[]};}
  if(row.type==='response_item' && payload.type==='agent_message' && payload.recipient==='/root' &&
     /^\/root\/[\w.-]+$/.test(payload.author) && typeof payload.id==='string' && state.workerMailTurn){
    state.workerMailTurn.senders[payload.author]={id:payload.id,at:Date.parse(at)};
  }
  if(row.type==='event_msg' && payload.type==='task_complete' && state.workerMailTurn && state.workerMailTurn.id===payload.turn_id &&
     require('./worker-handoff.cjs').isUnreadable(payload.error))state.workerMailTurn.unreadable=true;
  if(row.type==='event_msg'&&Date.parse(at)>=boundAt)changedFiles(state.selfWork,payload,at,state.executorCwd);
  // A permission mode is context, not evidence that any operation was rejected.
  if(row.type==='turn_context'&&payload.cwd)state.executorCwd=payload.cwd;
  const applied=row.type==='turn_context'?payload:row.type==='event_msg'&&payload.type==='thread_settings_applied'?payload.thread_settings||{}:null;
  if(applied&&(applied.approval_policy||applied.model))state.executorSettings={approvalPolicy:applied.approval_policy||state.executorSettings?.approvalPolicy||null,
    reviewer:applied.approvals_reviewer||state.executorSettings?.reviewer||null,model:applied.model||state.executorSettings?.model||null,
    effort:applied.effort||state.executorSettings?.effort||null,sandbox:applied.sandbox_policy?.type||state.executorSettings?.sandbox||null,at,
    ...(applied.turn_id||state.executorSettings?.turnId?{turnId:applied.turn_id||state.executorSettings.turnId}:{})};
  if(row.type==='response_item'&&['custom_tool_call_output','function_call_output'].includes(payload.type)){
    const output=typeof payload.output==='string'?payload.output:JSON.stringify(payload.output||'');
    // A real refusal carries the reviewer's reason or the denial notice; output that merely quotes the phrase
    // (2026-10-11 GDB: cat of the skill notes, git log) does not.
    const refused=/Auto-review denied/i.test(output)||/rejected due to unacceptable risk/i.test(output)&&/Reason:/.test(output);
    if(refused&&!(state.reviewRejections||[]).some(item=>item.callId===payload.call_id)){
      // Keep the original in the executor transcript; the event carries a locator and digest, not potentially secret output.
      const outputSha256=require('node:crypto').createHash('sha256').update(output).digest('hex');
      (state.reviewRejections||=[]).push({callId:payload.call_id,at,item:state.callItems?.[payload.call_id]||'unknown',
        ...(sourceFile?{source:{path:sourceFile,callId:payload.call_id,outputSha256}}:{})});
      if(state.reviewRejections.length>10)state.reviewRejections.splice(0,state.reviewRejections.length-10);
      state.rejectionCount=(state.rejectionCount||0)+1;
    }
  }
  if(row.type==='response_item'&&['custom_tool_call','function_call','message','reasoning'].includes(payload.type)&&!pollOnly(payload)){
    const workAt=Date.parse(at);if(Number.isFinite(workAt))state.lastExecutorWorkAt=Math.max(state.lastExecutorWorkAt||0,workAt);
    // Work in the executor's own rollout after a platform error ends it: a model switch, a queued message or a
    // background notice resumed it, so nobody is woken. Only these rows count; unpausing resets lastExecutorWorkAt.
    if(state.platformError&&workAt>state.platformError.since){state.platformErrorHandledSince=state.platformError.since;state.platformError=null;}
  }
  if(row.type==='response_item'&&['custom_tool_call','function_call'].includes(payload.type)){
    if(state.selfWork&&Date.parse(at)>=boundAt)for(const hit of selfWorkOf(payload)){
      if(hit.kind==='unresolved')(state.selfWork.unresolved||=[]).push({callId:hit.callId,at});
      else if(state.selfWork.hits.length<20)state.selfWork.hits.push({...hit,at});
    }
    // The mainline's own image builds, counted per segment on the dashboard (Jay 2026-11-28 3A).
    if(Date.parse(at)>=boundAt&&pace.imageCommand(payload)){const builds=state.imageBuilds||=[];builds.push({at,by:'executor'});if(builds.length>300)builds.splice(0,builds.length-300);}
    // The mainline's database writes, matched against the production hosts by the watcher (native-watch productionWriteNotice).
    const write=Date.parse(at)>=boundAt&&pace.writeCommand(payload,state.executorCwd);
    if(write){const writes=state.dbWrites||=[];writes.push({at,turnId:state.selfWork?.turnId||null,...write});if(writes.length>20)writes.splice(0,writes.length-20);}
    // The mainline's deploys, by the commands registered in deploy.json, each command the shell runs judged on its own
    // (segment-tests.cjs deployHit; native-watch deployNotice; the dashboard counts them per segment).
    const deployed=Date.parse(at)>=boundAt&&state.deployCommands?.length?segmentTests.deployHit(commandsOf(payload),state.deployCommands,shellCommands):null;
    if(deployed){const list=state.deploys||=[];list.push({at,callId:payload.call_id,turnId:state.selfWork?.turnId||null,command:deployed});if(list.length>300)list.splice(0,list.length-300);}
    const items=state.callItems||={};items[payload.call_id]=workItem(payload);
    const keys=Object.keys(items);if(keys.length>50)for(const key of keys.slice(0,keys.length-50))delete items[key];
    const commands=commandsOf(payload).map(item=>item.replace(/\s+/g,' ').trim().slice(0,300)).filter(Boolean);
    if(commands.length)(state.openTools||={})[payload.call_id]={source:{path:sourceFile,offset:sourceOffset,callId:payload.call_id},at,poll:pollOnly(payload)};
  }else if(row.type==='response_item'&&['custom_tool_call_output','function_call_output'].includes(payload.type)){
    delete state.openTools?.[payload.call_id];
    const deploy=state.deploys?.find(item=>item.callId===payload.call_id&&!item.finishedAt);if(deploy)deploy.finishedAt=at;
  }
  else if(row.type==='event_msg'&&['task_complete','turn_aborted'].includes(payload.type)){
    state.openTools={};
    // A turn the platform ended: task_complete carries error {message, codex_error_info}, and the App reports the thread
    // as systemError with the turn failed, which is not a completed turn the watcher reads as an event.
    const error=payload.type==='task_complete'&&payload.error,since=Date.parse(at);
    if(error&&since>=boundAt&&since>(state.platformErrorHandledSince||0)){
      const info=error.codex_error_info,detail=info&&typeof info==='object'?Object.values(info)[0]:null;
      state.platformError={who:'executor',since,kind:typeof info==='string'?info:info?Object.keys(info)[0]:'unknown',
        status:detail?.http_status_code??null,text:String(error.message||'').slice(0,300)};
    }
  }
  else if(row.type==='event_msg'&&payload.type==='item_completed'&&payload.item?.type==='CommandExecution'){
    const item=payload.item,command=(Array.isArray(item.command)?item.command.at(-1):String(item.command||'')).replace(/\s+/g,' ').trim().slice(0,300);
    // A command that ran while a call was open means that call is not frozen behind a prompt.
    for(const open of Object.values(state.openTools||{}))open.ran=true;
    if(Date.parse(at)>=boundAt && command){
      const key=commandKey(command);
      if(item.status==='failed'||Number.isInteger(item.exit_code)&&item.exit_code!==0){const value=((state.failedCommands||={})[key]||={count:0});value.count++;value.lastAt=at;value.source={path:sourceFile,offset:sourceOffset,at};}
      else if(item.exit_code===0)delete state.failedCommands?.[key];
    }
  }
}
function sourceReadError(state,file,error){
  parallelTest.markSourceUncertain(state,file);
  const source=file||null,code=/^[A-Z][A-Z0-9_]{0,31}$/.test(error?.code||'')?error.code:'UNKNOWN';
  if(state.executorSourceReadError?.source!==source||state.executorSourceReadError?.code!==code){
    const issue={at:now(),source,code};state.executorSourceReadError=issue;
    if(!state.history)state.history=[];
    if(Array.isArray(state.history))state.history.push({executorSourceReadError:{...issue}});
  }
  return {readable:false,reason:'unreadable'};
}
const READ_CHUNK=8*1024*1024;
function readExecutor(state,binding){
  const previous=state.executorLog,previousOffset=state.executorOffset;
  const restore=()=>{if(previous===undefined)delete state.executorLog;else state.executorLog=previous;
    if(previousOffset===undefined)delete state.executorOffset;else state.executorOffset=previousOffset;};
  let file;try{file=executorLog(state,binding);}catch(error){restore();return sourceReadError(state,previous,error);}
  if(!file){parallelTest.markSourceUncertain(state,previous);return {readable:false,reason:'missing'};}
  const switched=Boolean(previous&&previous!==file);
  let size;try{size=fs.statSync(file).size;}catch(error){restore();return sourceReadError(state,previous||file,error);}
  const truncated=size<(state.executorOffset||0);
  if(switched||truncated){delete state.workerMailTurn;delete state.quotaTurnModel;}
  if(switched||truncated)parallelTest.markSourceUncertain(state,switched?previous:file);
  if(truncated)state.executorOffset=0;
  if(size===state.executorOffset){
    let probe;try{probe=fs.openSync(file,'r');}catch(error){restore();return sourceReadError(state,previous||file,error);}
    finally{if(probe!==undefined)try{fs.closeSync(probe);}catch{}}
    delete state.executorSourceReadError;return {readable:!switched&&!truncated,reason:switched?'segment_changed':truncated?'truncated':null};
  }
  // Read in chunks and handle each complete line as it arrives: everything since the offset as one string crashed the
  // watcher once a long executor rollout passed 512MB (2026-11-21 03:03 WebRPA: a new run bound at offset 0 to a
  // 1.11GB rollout, "Cannot create a string longer than 0x1fffffe8 characters"). The offset moves only past handled
  // lines; a read failing after some were handled keeps them, so they are not tracked twice on the next poll.
  const boundAt=Date.parse(binding.createdAt)||0;
  let fd,pos=state.executorOffset,lineStart=pos,rest=[],handled=false,invalid=false;
  const keep=()=>{if(!handled)restore();};
  try{
    fd=fs.openSync(file,'r');
    while(pos<size){
      const chunk=Buffer.alloc(Math.min(READ_CHUNK,size-pos)),n=fs.readSync(fd,chunk,0,chunk.length,pos);
      if(n!==chunk.length){keep();parallelTest.markSourceUncertain(state,previous||file);return {readable:false,reason:'truncated'};}
      pos+=n;
      const last=chunk.lastIndexOf(10);
      if(last<0){rest.push(chunk);continue;}
      const body=Buffer.concat([...rest,chunk.subarray(0,last)]);rest=last+1<chunk.length?[chunk.subarray(last+1)]:[];
      for(let i=0;;){
        const j=body.indexOf(10,i),end=j<0?body.length:j,line=body.subarray(i,end).toString('utf8');
        if(line.trim())try{trackTools(state,JSON.parse(line),boundAt,file,lineStart);}catch{invalid=true;}
        lineStart+=end-i+1;if(j<0)break;i=j+1;
      }
      handled=true;state.executorOffset=lineStart;
    }
  }
  catch(error){keep();return sourceReadError(state,previous||file,error);}
  finally{if(fd!==undefined)try{fs.closeSync(fd);}catch{}}
  if(!handled)return {readable:false,reason:'incomplete'};
  const partial=rest.length>0;
  if(invalid)parallelTest.markSourceUncertain(state,file);
  delete state.executorSourceReadError;
  return {readable:!switched&&!truncated&&!partial&&!invalid,
    reason:switched?'segment_changed':truncated?'truncated':partial?'incomplete':invalid?'invalid_record':null};
}
function commandsAt(source){
  if(!source?.path||!Number.isInteger(source.offset))return [];
  try{
    const fd=fs.openSync(source.path,'r');let pos=source.offset,parts=[];
    try{for(;;){const buffer=Buffer.alloc(65536),n=fs.readSync(fd,buffer,0,buffer.length,pos);if(!n)break;const end=buffer.subarray(0,n).indexOf(10);parts.push(buffer.subarray(0,end<0?n:end));if(end>=0)break;pos+=n;}}
    finally{fs.closeSync(fd);}
    const row=JSON.parse(Buffer.concat(parts).toString('utf8'));if(row.payload?.call_id!==source.callId)return [];
    return commandsOf(row.payload).map(item=>item.replace(/\s+/g,' ').trim().slice(0,300)).filter(Boolean);
  }catch{return [];}
}
// A command with no result after 5 minutes, none of whose commands ran or is running, never started: on the GDB
// run it sat behind a permission prompt for 93 minutes. Only the user can clear that, so it is told at once.
function blockedTools(state){
  const old=Object.entries(state.openTools||{}).filter(([,item])=>!item.ran&&Date.now()-Date.parse(item.at)>=BLOCKED_MS);
  if(!old.length)return [];
  let processes='';try{processes=execFileSync('ps',['-axo','command'],{encoding:'utf8',maxBuffer:32*1024*1024});}catch{return [];}
  const piece=command=>command.split(/[^\x20-\x7e]|['"\\]/).map(value=>value.trim()).sort((a,b)=>b.length-a.length)[0]||'';
  return old.filter(([,item])=>{const commands=item.commands||commandsAt(item.source);return commands.length&&commands.every(command=>piece(command).length>=12&&!processes.includes(piece(command)));})
    .map(([id,item])=>({id,summary:'指令操作尚未開始',source:item.source||{path:state.executorLog||null,callId:id},since:item.at}));
}
// The machine's monotonic clock stops while it sleeps; the wall clock does not. A gap between them is sleep.
let lastTick=null;
function noteSleep(state,from,to){
  if(to-from<60000)return;
  const sleeps=state.sleeps||=[];
  if(sleeps.some(item=>Date.parse(item.from)<=from+1000&&Date.parse(item.to)>=to-1000))return;
  sleeps.push({from:new Date(from).toISOString(),to:new Date(to).toISOString()});
  if(sleeps.length>50)sleeps.splice(0,sleeps.length-50);
}
function tickSleep(state){
  const wall=Date.now(),mono=Number(process.hrtime.bigint()/1000000n);
  if(lastTick){const gap=(wall-lastTick.wall)-(mono-lastTick.mono);if(gap>=60000)noteSleep(state,wall-gap,wall);}
  lastTick={wall,mono};
}
// The kernel remembers the last sleep, which covers a sleep while no watcher was running. Only the part after the
// run was bound is this run's downtime: last night's closed lid must not wake the supervisor of a fresh run.
function kernelSleep(state,binding){
  try{
    const [slept,woke]=[...execFileSync('sysctl',['-n','kern.sleeptime','kern.waketime'],{encoding:'utf8'}).matchAll(/\bsec = (\d+)/g)].map(match=>Number(match[1])*1000);
    const bound=Date.parse(binding.createdAt)||0;
    if(slept&&woke&&woke>slept&&woke>bound)noteSleep(state,Math.max(slept,bound),woke);
  }catch{}
}
function snapshotOf(run,binding){try{return JSON.parse(fs.readFileSync(path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json'),'utf8'));}catch{return null;}}
function paceNow(run,binding,state,snapshot=snapshotOf(run,binding)){return pace.inFlight(binding,snapshot,Date.now(),state.sleeps,state.lastExecutorWorkAt);}
// Rule A (Jay 2026-10-13): the highest overdue tier, 1.5x or 3x, a package has reached, or null. Whether it still
// produces does not matter; a finished package has no ratio and never counts.
function overdueTier(item){return [...OVERDUE_TIERS].reverse().find(tier=>item.ratio>=tier)??null;}
// Sleep does not count toward the hour without an event, as it does not count toward a package's elapsed time.
function awakeSince(state,from,nowMs=Date.now()){
  return nowMs-from-require('./pace.cjs').sleptWithin(state.sleeps,from,nowMs);
}
let lastClockAt=0;
// force: the executor's turn just ended, so a failed turn is read now instead of up to a minute later.
function check(run,binding,state,force=false){
  if(!force&&Date.now()-lastClockAt<60000)return null;
  lastClockAt=Date.now();
  migrateFailedCommands(state);
  readExecutor(state,binding);
  // A watcher restarted on an existing run starts reading at its saved offset; take the current mode from the tail once.
  if(!state.executorSettings){const found=require('./model-fallback.cjs').settingsOf(binding.executorId);if(found)state.executorSettings=found;}
  const snapshot=snapshotOf(run,binding),paced=paceNow(run,binding,state,snapshot),announced=state.clockAnnounced||={};
  if(paced.processActivityAt)state.lastProcessActivityAt=Math.max(state.lastProcessActivityAt||0,paced.processActivityAt);
  if(paced.subagentActivityAt)state.lastSubagentActivityAt=Math.max(state.lastSubagentActivityAt||0,paced.subagentActivityAt);
  const once=key=>announced[key]?false:(announced[key]=now(),true);
  // Rule A (Jay 2026-10-13): each baseline wakes the supervisor once at 1.5x and once more at 3x, whether or not the
  // package still produces, to judge whether it runs, is stuck, can go faster or grew in scope.
  // A tier wakes again only for a baseline that ends later than every one it woke on (startedAt + tier x the executor's
  // minutes): a re-estimate for grown scope or a new phase (GDB C13-RELOGIN-EXEC ran a second phase on the first
  // phase's 17.5 minutes). A smaller or merely recomputed baseline does not (2026-10-15 IA: WP-FIX2A-PROD woke at 3x on
  // 26 minutes, was rewritten to 19.5 and woke at 3x again 4 minutes later). Keys keep their v0.26 form, so the wakes
  // a live run already had still count after the upgrade.
  const tierEnd=(startedAt,minutes,tier)=>Date.parse(startedAt)+tier*(Number(minutes)||0)*60000;
  const tierDue=(item,tier)=>{
    const prefix='overdue:'+item.id+'@',end=tierEnd(item.startedAt,item.executorBaselineMinutes,tier);
    return !Object.keys(announced).some(key=>{const match=key.startsWith(prefix)&&/^([^@/]*)\/([^/x]*)x([\d.]+)$/.exec(key.slice(prefix.length));
      return Boolean(match)&&Number(match[3])===tier&&tierEnd(match[1],match[2],tier)>=end;});
  };
  const tierOnce=(item,tier)=>tierDue(item,tier)&&once('overdue:'+item.id+'@'+item.startedAt+'/'+item.executorBaselineMinutes+'x'+tier);
  const overdue=paced.packages.filter(item=>{const tier=overdueTier(item);return Boolean(tier)&&!require('./review-followup.cjs').covered(state,snapshot,item,Date.now())&&tierOnce(item,tier);});
  // One analysis for the batch (Jay 2026-10-15, D3): an overdue wake also brings the other in-flight packages already at
  // 1.2x and records their 1.5x tier as announced; their 3x still wakes on its own.
  const nearOverdue=overdue.length?paced.packages.filter(item=>!overdue.includes(item)&&item.ratio>=OVERDUE_NEAR&&item.ratio<OVERDUE_TIERS[0]&&tierOnce(item,OVERDUE_TIERS[0])):[];
  const baselineMissing=paced.packages.filter(item=>item.baselineMissing&&once('baseline:'+item.id));
  const quietProcess=item=>item.process&&item.alive!==true&&item.lastActivityAt&&Date.now()-Date.parse(item.lastActivityAt)>=PROGRESS_REVIEW_MS;
  const processStalled=paced.packages.filter(item=>quietProcess(item)&&once('process:'+item.id+'@'+item.lastActivityAt));
  const stuck=blockedTools(state),blocked=stuck.filter(item=>once('blocked:'+item.id));
  // Once per resource and set of packages that could start on it now: a package starting or ending elsewhere no longer
  // re-wakes (2026-10-14/15 IA: the old key held the used count, 19 wakes and 15 observed).
  const resources=pace.resourceNotices(snapshot,announced,once);
  const repeated=Object.entries(state.failedCommands||{}).filter(([,item])=>item.count>=REPEAT_FAILURES&&!item.announced);
  for(const [,item] of repeated)item.announced=now();
  // A checked wait on Jay's approval already says what is missing: asking again every hour only spends turns.
  const waitingUser=state.checkedWait?.kind==='user_approval';
  // The idle and hourly reviews stay quiet only while that wait names why every open criterion depends on a pending
  // item (Jay 2026-11-13: work unrelated to his answer goes on); see checked-wait.cjs silencesIdle. A criterion counts
  // as on the dashboard (acceptance-audit counted): in a V4 run an executor's own PASS is still open.
  const idleSilenced=waitingUser&&require('./checked-wait.cjs').silencesIdle(state.checkedWait,require('./acceptance-audit.cjs').counted(run,binding,snapshot),
    new Set(require('./pending-decisions.cjs').view(run,state).open.map(item=>item.key)));
  // A recognizable long-test call is a single lead for cross-checking, not proof that work can be parallelized.
  // It is independent of readyPackages and does not change the existing busy/idle suppression rules.
  const testLeads=parallelTest.leads(state,once);
  const testFingerprint=testLeads.length?parallelTest.fingerprint(snapshot,parallelTest.observedAgents(binding,state)):null;
  // The hour restarts when the supervisor's ruling on an executor event is applied: the executor waited for it.
  const lastEvent=Math.max(state.lastRealEventAt||0,state.lastDecisionAt||0)||Date.parse(binding.createdAt)||Date.now(),quietEvent=awakeSince(state,lastEvent)>=NO_EVENT_REVIEW_MS;
  const noEventHour=quietEvent&&!idleSilenced&&once('no_event_hour:'+lastEvent);
  // A background job running alone is still idle capacity: only the executor's own turns and its subagents count.
  const idleSince=Math.max(state.lastExecutorActivityAt||0,state.lastExecutorWorkAt||0,state.lastSubagentActivityAt||0,state.lastDecisionAt||0)||Date.parse(binding.createdAt)||Date.now();
  const openCriteria=require('./acceptance-audit.cjs').effectiveItems(run,snapshot).filter(item=>['FAIL','PENDING','INCONCLUSIVE'].includes(item.status)).map(item=>item.id);
  const readyPackages=(snapshot?.packages?.ready||[]).map(item=>item.id);
  const idle=awakeSince(state,idleSince)>=IDLE_WORK_MS&&Boolean(openCriteria.length||readyPackages.length)&&!idleSilenced&&!executorBusy(state);
  const idleWork=idle&&once('idle:'+idleSince)?{idleMinutes:Math.round(awakeSince(state,idleSince)/60000),openCriteria,readyPackages}:null;
  // An open criterion no live package names (acceptanceIds) for 30 minutes while the executor is idle: the supervisor
  // names the packages to dispatch (Jay 2026-10-11; 30 minutes and idle only, 2026-10-29). Kept in the clock so
  // dispatch-audit stays shared with Claude.
  const live=['ready','inFlight','blocked','returned'].flatMap(key=>snapshot?.packages?.[key]||[]);
  const covered=new Set(live.flatMap(item=>Array.isArray(item.acceptanceIds)?item.acceptanceIds:[]));
  const uncovered=snapshot?openCriteria.filter(id=>!covered.has(id)).sort():[];
  const plan=state.unplanned||={};
  for(const id of Object.keys(plan))if(!uncovered.includes(id))delete plan[id];
  for(const id of uncovered)plan[id]??=Date.now();
  const longUncovered=uncovered.filter(id=>awakeSince(state,plan[id])>=UNPLANNED_MS);
  let unplanned=null;
  if(longUncovered.length&&idle&&once('unplanned:'+longUncovered.join(','))){
    const seats=Number(snapshot?.capacity?.verified)||0,inFlight=require('./dispatch-audit.cjs').agentSeatCount(snapshot?.packages?.inFlight||[]);
    unplanned={criteria:longUncovered,freeCapacity:Math.max(0,seats-inFlight),minutes:Math.round(Math.min(...longUncovered.map(id=>awakeSince(state,plan[id])))/60000)};
  }
  // Every remaining package blocked, none ready or in flight, while the executor is idle (Jay 2026-11-10: 「不要因為等待
  // 我就停下來動作」; WEB 11/09 22:52 idled 12 minutes with 14 packages blocked, most only later in the plan). Every event
  // review shows the set in brief.allBlocked; the clock wakes the supervisor once per set, and only when no ruling on an
  // executor event came while the set stood, as when the executor waits inside a turn. Waiting on Jay's approval does
  // not silence it: that is the wait it is for.
  const blockedSet=require('./dispatch-audit.cjs').allBlocked(snapshot,run,binding);
  let allBlocked=null;
  if(blockedSet){
    const key='all_blocked:'+crypto.createHash('sha256').update(blockedSet.packages.map(item=>item.id+'='+item.kind).sort().join('\n')).digest('hex').slice(0,16);
    if(state.allBlocked?.key!==key)state.allBlocked={key,since:Date.now()};
    if((state.lastDecisionAt||0)>=state.allBlocked.since)once(key);
    else if(!executorBusy(state)&&awakeSince(state,Math.max(state.allBlocked.since,idleSince))>=IDLE_WORK_MS&&once(key))
      allBlocked={...blockedSet,minutes:Math.round(awakeSince(state,state.allBlocked.since)/60000)};
  }else delete state.allBlocked;
  // A supervisor instruction not acted on by its deadline: its done actions not all met (instructions.cjs), or without
  // them no real event and no snapshot update since it was sent.
  // Action closes it even while Jay's approval is awaited; only the overdue notice waits (2026-10-11 A: an instruction
  // acted on at 23:17 stayed open behind an approval wait and would have fired as overdue the moment Jay switched).
  const instructionOverdue=require('./instructions.cjs').overdue(run,binding,state,snapshot,t=>awakeSince(state,t),waitingUser);
  // A candidate refusal, not the approval mode, wakes the supervisor. Only the same call is deduplicated: a quoted
  // example must not suppress a later actual refusal of the same command before the supervisor checks either one.
  const settings=state.executorSettings,autoReview=Boolean(settings?.approvalPolicy&&settings.approvalPolicy!=='never');
  const rejections=(state.reviewRejections||[]).filter(item=>once('rejected:'+item.callId)).map(safeRejection);
  let permission=null,permissionChanged=null;
  if(rejections.length){
    permission={approvalPolicy:settings?.approvalPolicy||null,reviewer:settings?.reviewer||null,since:settings?.at||null,newRejections:rejections,title:state.threadTitles?.executor||null};
    state.permissionWarned=true;
  }else if(!autoReview&&settings&&state.permissionWarned){state.permissionWarned=false;permissionChanged={approvalPolicy:settings.approvalPolicy,at:settings.at};}
  let automationFound=[];
  if(Date.now()-(state.lastAutomationCheckAt||0)>=AUTOMATION_CHECK_MS){
    state.lastAutomationCheckAt=Date.now();
    automationFound=automations.aimedAt([binding.supervisorId,binding.executorId]).filter(item=>once('automation:'+item.id+'@'+item.updatedAt));
  }
  const loggedOut=login.due(state,run)||[];
  // A turn the platform ended (Jay 2026-10-14) stays open until the executor's own rows show work after it
  // (trackTools). It wakes the supervisor once with the error text, to resume the executor or tell Jay what to do: at
  // once (Jay 2026-11-08: every stop except a named next step goes to the supervisor), except that a rate limit keeps
  // 2 minutes for the model switch to resume it, since a shared limit would refuse the supervisor's turn too.
  // While Jay's approval is the checked wait, another failing turn behind it is not news.
  const failed=state.platformError,rateLimit=failed&&(/usage_limit|rate_limit/i.test(failed.kind||'')||failed.status===429||/rate.?limit/i.test(failed.text||''));
  const platformError=failed&&!waitingUser&&awakeSince(state,failed.since)>=(rateLimit?PLATFORM_ERROR_MS:0)&&once('platform_error:'+failed.since)?{...failed,since:new Date(failed.since).toISOString()}:null;
  // Document time budget (Jay 2026-10-15: document work takes at most 1.5x the development time): one wake at half to see
  // whether round trips eat the time, one when spent to put the status and options to Jay. A new budget re-arms both.
  // Only time spent writing documents counts (Jay 2026-10-29), not the wall clock since the budget started.
  const budget=snapshot?.docBudget,usedMs=trackDocTime(state,snapshot,Math.max(state.lastExecutorWorkAt||0,state.lastSubagentActivityAt||0));
  const budgetStage=budget&&!waitingUser?docBudgetStage(budget,usedMs):null;
  const docBudget=budgetStage&&once('doc_budget:'+budget.startedAt+'/'+budget.minutes+':'+budgetStage)?{stage:budgetStage,startedAt:budget.startedAt,
    devMinutes:budget.devMinutes,budgetMinutes:budget.minutes,usedMinutes:Math.round(usedMs/60000),basis:budget.basis,estimate:budget.estimate||null}:null;
  const reasons=[...(blocked.length?['executor_blocked']:[]),...(overdue.length?['overdue']:[]),...(baselineMissing.length?['baseline_missing']:[]),
    ...(processStalled.length?['process_stalled']:[]),...(repeated.length?['repeat']:[]),...(resources.length?['resource_underused']:[]),...(noEventHour?['no_event_hour']:[]),
    ...(idleWork?['idle_with_work']:[]),...(unplanned?['unplanned_criteria']:[]),...(allBlocked?['all_blocked']:[]),...(instructionOverdue?['instruction_overdue']:[]),...(permission?['permission_review']:[]),
    ...(permissionChanged?['permission_changed']:[]),...(automationFound.length?['automation_found']:[]),...(loggedOut.length?['login_expired']:[]),...(platformError?['platform_error']:[]),
    ...(docBudget?['doc_budget']:[]),...(testLeads.length?['parallel_test_review']:[])];
  if(Date.now()-(state.lastHealthAt||0)>=REVIEW_INTERVAL_MS){
    state.lastHealthAt=Date.now();
    const iso=value=>value?new Date(value).toISOString():null;
    fs.appendFileSync(path.join(run,'clock.jsonl'),JSON.stringify({at:now(),executorAt:iso(state.lastExecutorActivityAt),subagentAt:iso(state.lastSubagentActivityAt),
      processAt:iso(state.lastProcessActivityAt),packages:paced.packages.map(({id,elapsedMinutes,baselineMinutes,ratio,lastActivityAt,finished,alive,outputTokens,estimatedOutputTokens,estimatedToolMinutes,observedToolMs,unresolvedTools})=>({id,elapsedMinutes,baselineMinutes,ratio,lastActivityAt,finished,alive,outputTokens,estimatedOutputTokens,estimatedToolMinutes,observedToolMs,unresolvedTools})),
      problems:reasons,open:[...paced.packages.filter(item=>overdueTier(item)).map(item=>'overdue:'+item.id),...paced.packages.filter(item=>item.baselineMissing).map(item=>'baseline_missing:'+item.id),
        ...paced.packages.filter(quietProcess).map(item=>'process_stalled:'+item.id),...paced.packages.filter(item=>item.finished).map(item=>'snapshot_stale:'+item.id),
        ...stuck.map(item=>'executor_blocked:'+item.id),...(quietEvent?['no_event_hour']:[]),...(idle?['idle_with_work']:[]),...(state.platformError?['platform_error']:[])]})+'\n');
  }
  if(!reasons.length)return null;
  return {reasons,pace:paced,overdue:overdue.map(item=>item.id),nearOverdue:nearOverdue.map(item=>item.id),baselineMissing:baselineMissing.map(item=>item.id),processStalled:processStalled.map(item=>item.id),
    failedCommands:repeated.map(([commandHash,item])=>({commandHash,count:item.count,lastAt:item.lastAt,source:item.source||{path:state.executorLog||null,at:item.lastAt}})),executorBlocked:blocked,resourceUnderused:resources,
    ...(noEventHour?{noEventHour:{lastRealEventAt:new Date(lastEvent).toISOString(),awakeMinutes:Math.round(awakeSince(state,lastEvent)/60000)}}:{}),
    ...(idleWork?{idleWithWork:idleWork}:{}),...(unplanned?{unplannedCriteria:unplanned}:{}),...(allBlocked?{allBlocked}:{}),...(instructionOverdue?{instructionOverdue}:{}),...(permission?{permission}:{}),
    ...(permissionChanged?{permissionChanged}:{}),...(automationFound.length?{automations:automationFound}:{}),...(loggedOut.length?{loggedOut}:{}),...(platformError?{platformError}:{}),
    ...(docBudget?{docBudget}:{}),...(testLeads.length?{parallelTestReview:{tests:testLeads,fingerprint:testFingerprint}}:{})};
}
module.exports={overdueTier,check,tickSleep,kernelSleep,paceNow,snapshotOf,executorLog,readExecutor,commandsOf,pollOnly,awakeSince,safeRejection,selfWorkOf,selfWorkHits,selfWorkPrompt};
