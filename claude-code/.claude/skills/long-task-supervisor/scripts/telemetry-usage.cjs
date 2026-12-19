// Read-only native and proxy receipts. Cursor and events are committed together by telemetry.
// The only source locators persisted are a file key, byte range and SHA-256 (including LF).
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const key=s=>typeof s==='string'&&s?sha(s).slice(0,32):null;
const canonical=x=>require('./telemetry-facts.cjs').id(x);
// One name per model, so native, service and tool usage of one model share a report row. A route can put "provider/"
// in front (Codex through OpenCodex logs anthropic/claude-opus-5-5 where the proxy log has claude-opus-5-5), so the
// model is the part after the last slash. A recognized name stays readable, anything else is hashed. The report groups
// by modelName too, which also joins rows collected before 2026-12-18 that kept the prefix (r5_measure 應修 1).
const modelName=s=>typeof s==='string'?s.slice(s.lastIndexOf('/')+1):s;
const model=s=>{const name=modelName(s);return /^(?:gpt-\d|o\d|claude-|gemini-|deepseek-|qwen\d|glm-)[\w.-]{0,64}$/i.test(name)?name:key(name);};
const stamp=t=>typeof t==='string'&&/(?:Z|[+-]\d\d:\d\d)$/.test(t)?Date.parse(t):NaN;
const valid=n=>Number.isSafeInteger(n)&&n>=0;
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const dirs=dir=>fs.existsSync(dir)?fs.readdirSync(dir,{withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>path.join(dir,d.name)):[];
const counts=(input,output,cached,reasoning,cacheWrite)=>({input,output,cached:cached??null,reasoning:reasoning??null,cacheWrite:cacheWrite??null});
function consistent(u,total){
  return valid(u.input)&&valid(u.output)&&valid(u.input+u.output)&&(total==null||total===u.input+u.output)&&
    [u.cached,u.cacheWrite,u.reasoning].every(n=>n===null||valid(n))&&u.cached<=u.input&&u.cacheWrite<=u.input&&u.reasoning<=u.output;
}
function bytes(fd,pos,len){
  const b=Buffer.alloc(len);
  if(fs.readSync(fd,b,0,len,pos)!==len)throw Error('short_read');
  return b;
}
// Never consume an incomplete line. The bounded prefix also avoids following a growing file forever.
function scan(file,prior,visit,issue){
  const fd=fs.openSync(file,'r');
  try{
    const {ino,dev,size,mtimeMs}=fs.fstatSync(fd),identity=key(dev+':'+ino);
    const tail=n=>sha(bytes(fd,Math.max(0,n-4096),Math.min(n,4096)));
    const same=prior&&prior.identity===identity&&prior.size<=size&&(prior.size!==size||prior.mtimeMs===mtimeMs)&&tail(prior.offset)===prior.tail;
    let offset=same?prior.offset:0,ctx=same?{...prior.ctx}:{},pending=[],stop;
    for(let pos=offset;pos<size;){
      const chunk=bytes(fd,pos,Math.min(size-pos,262144));pos+=chunk.length;
      let at=0,end;
      while((end=chunk.indexOf(10,at))!==-1){
        const part=chunk.subarray(at,end+1),line=pending.length?Buffer.concat([...pending,part]):part;
        pending=[];at=end+1;
        // A blank line holds no record. append() leaves one when two writers end the same torn tail (r5_measure 備註 1).
        if(!blank(line)&&visit(line,offset,ctx,same?prior:null)===false)stop??={offset,ctx:{...ctx}};
        offset+=line.length;
      }
      if(at<chunk.length)pending.push(chunk.subarray(at));
    }
    if(pending.length)issue('partial_line');
    const cursor=stop||{offset,ctx};
    return {identity,size,mtimeMs,...cursor,...(stop?{through:offset}:{}),tail:tail(cursor.offset),failures:same?{...prior.failures}:{}};
  }finally{fs.closeSync(fd);}
}
function blank(line){
  for(const b of line)if(![9,10,13,32].includes(b))return false;
  return true;
}
function claudeSessions(root,owners,issue){
  const projects=()=>dirs(root);
  // A conversation without exactly one transcript keeps why and where the lookup went (inventory unlocated).
  for(const [id,owner] of [...owners]){
    if(!/^[\w-]+$/.test(id)){issue('session_id');owner.unlocated={why:'bad_id',looked:[]};continue;}
    const files=owner.log?[owner.log]:projects().map(dir=>path.join(dir,id+'.jsonl')).filter(fs.existsSync);
    if(files.length!==1||path.basename(files[0])!==id+'.jsonl'){
      issue('session_unresolved:'+key(id));
      owner.unlocated=owner.log?{why:'log_name',looked:files}:files.length?{why:'several',looked:files}:{why:'not_found',looked:[path.join(root,'*',id+'.jsonl')]};
      continue;
    }
    owner.files=files;
    const agents=path.join(path.dirname(files[0]),id,'subagents');
    for(const dir of [agents,...dirs(path.join(agents,'workflows'))]){
      if(!fs.existsSync(dir))continue;
      const labels=new Map(),journal=path.join(dir,'journal.jsonl');
      if(dir!==agents&&fs.existsSync(journal))scan(journal,null,line=>{
        try{const r=JSON.parse(line);if(r.type==='started'&&r.agentId&&r.label)labels.set(r.agentId,'workflow:'+path.basename(dir)+':'+r.label);}
        catch{issue('journal_parse');}
      },issue);
      for(const item of fs.readdirSync(dir,{withFileTypes:true})){
        const agent=item.isFile()&&/^agent-(.+)\.jsonl$/.exec(item.name)?.[1];
        if(!agent)continue;
        if(owners.has(agent)){issue('ambiguous_agent:'+key(agent));continue;}
        owners.set(agent,{role:'worker',lane:owner.lane,files:[path.join(dir,item.name)],session:id,alias:labels.get(agent)});
      }
    }
  }
}
function codexSessions(file,owners,issue){
  let db;
  try{
    db=new(require('node:sqlite').DatabaseSync)(file,{readOnly:true});
    db.exec('BEGIN');
    const thread=db.prepare('select rollout_path,created_at_ms,agent_path from threads where id=?');
    const children=db.prepare('select child_thread_id id from thread_spawn_edges where parent_thread_id=?');
    // Iteration also visits appended descendants. Bound executors retain their own role.
    for(const [id,owner] of owners){
      const meta=thread.get(id);
      if(meta?.rollout_path){
        owner.created=meta.created_at_ms;owner.alias=meta.agent_path;
        owner.files=[meta.rollout_path];
        if(path.basename(meta.rollout_path).includes(id+'_')||!fs.existsSync(meta.rollout_path)){
          const segments=require('./pace.cjs').sessionFiles(id);
          if(segments.length)owner.files=segments;
        }
      }else owner.unlocated={why:'not_indexed',looked:[file]};
      for(const child of children.all(id))if(!owners.has(child.id))owners.set(child.id,{role:'worker',lane:owner.lane});
    }
  }catch{
    issue('codex_index_unavailable');
    // Nothing could be looked up from here on, and the subagents these conversations opened cannot be listed.
    for(const owner of owners.values())if(!owner.files&&!owner.unlocated)owner.unlocated={why:'index_unavailable',looked:[file]};
  }
  finally{db?.close();}
}
function inventory(run,options,issue){
  const binding=read(path.join(run,'binding.json')),platform=binding.platform,owners=new Map(),sources=new Map(),links=[],unlocated=[];
  const add=(id,role,lane,log)=>{if(typeof id==='string'&&id)owners.set(id,{role,lane,log});else issue('missing_'+role);};
  add(binding.supervisorId,'supervisor',null,binding.supervisorLog);
  if(binding.toolSessionId&&binding.toolSessionId!==binding.supervisorId)add(binding.toolSessionId,'supervisor',null);
  const packages=new Map(),actions=path.join(run,'action-reservations.json');
  const reservations=fs.existsSync(actions)?read(actions):[];
  for(const dir of [run,...dirs(path.join(run,'lanes'))]){
    if(!fs.existsSync(path.join(dir,'binding.json')))continue;
    const lane=dir===run?'main':canonical(path.basename(dir)),b=dir===run?binding:read(path.join(dir,'binding.json'));
    add(b.executorId,'executor',lane,b.executorLog);
    const handles=new Map();packages.set(lane,handles);
    function link(handle,pkg){
      if(typeof handle!=='string'||typeof pkg!=='string'||!pkg)return;
      const h=handle.replace(/^agent:/,'');
      if(!handles.has(h))handles.set(h,new Set());
      handles.get(h).add(canonical(pkg));
    }
    for(const r of reservations)if(r.run===dir&&r.registeredAt&&r.observed?.verified===true)link(r.observed.agentId,r.id);
    const snapshot=path.join(dir,b.dispatchAudit?.snapshot||'dispatch.json'),history=path.join(dir,'dispatch-history.jsonl');
    try{
      const d=fs.existsSync(snapshot)?read(snapshot):{};
      for(const [worker,pkg] of Object.entries(d.workerOwners||{}))link(worker,pkg);
      for(const p of d.packages?.inFlight||[])link(p.handle,p.id);
      if(fs.existsSync(history))scan(history,null,line=>{
        try{for(const p of JSON.parse(line).inFlight||[])link(p.handle,p.id);}catch{issue('history_parse');}
      },issue);
    }catch{issue('dispatch_unavailable');}
  }
  const index=platform==='codex'?options.db||process.env.LT_CODEX_STATE_DB||path.join(process.env.CODEX_HOME||path.join(os.homedir(),'.codex'),'state_5.sqlite'):
    platform==='claude-code'?options.projects||path.join(process.env.CLAUDE_CONFIG_DIR||path.join(os.homedir(),'.claude'),'projects'):null;
  if(platform==='codex')codexSessions(index,owners,issue);
  else if(platform==='claude-code')claudeSessions(index,owners,issue);
  else issue('unknown_platform');
  const aliases=new Map(),threads=new Map();
  for(const [id,o] of owners){
    o.thread=key(id);threads.set(o.thread,o);
    if(o.alias){const k=JSON.stringify([o.lane,o.alias]);aliases.set(k,(aliases.get(k)||0)+1);}
    if(!o.files?.length)issue('missing_transcript:'+o.thread);
    // A conversation the program knows of but whose transcript it could not find from the start. Its usage is in no
    // total, and only verifyUsage's refusal or the supervisor's record that it never had one lets cleanup go on (SPEC 74).
    if(!o.files?.length&&o.unlocated)unlocated.push({id,thread:o.thread,role:o.role,lane:o.lane??null,...o.unlocated});
    for(const file of o.files||[]){
      const name=platform+':'+key(o.thread+':'+path.basename(file));
      sources.set(name,{file,id,o});
    }
  }
  for(const [id,o] of owners)if(o.role==='worker'){
    const handles=packages.get(o.lane);
    const unique=aliases.get(JSON.stringify([o.lane,o.alias]))===1;
    const ids=new Set([...(handles?.get(id)||[]),...(unique&&handles?.get(o.alias)||[])]);
    if(ids.size===1)links.push({thread:o.thread,lane:o.lane,pkg:[...ids][0]});
    else if(ids.size)issue('ambiguous_package:'+o.thread);
  }
  const fallback=path.join(os.homedir(),'.opencodex','usage.jsonl');
  const files=options.usage?.length?options.usage:process.env.LT_USAGE_LOG?[process.env.LT_USAGE_LOG]:
    platform==='codex'&&[...owners.values()].some(o=>o.files)&&fs.existsSync(fallback)?[fallback]:[];
  if(!files.length)issue('no_service_source');
  for(const file of files)sources.set('service:'+key(path.resolve(file)),{file});
  return {binding,platform,sources,threads,links,unlocated,where:[index,...(files.length||platform!=='codex'?files:[fallback])].filter(Boolean)};
}
// Codex snapshots are cumulative, including cached input and reasoning output. Deltas
// require a prior receipt or evidence that the thread was created during the run.
function codex(row,ctx,o,time,start,emit,issue,digest){
  const p=row.payload||{};
  if(row.type==='turn_context'){ctx.turn=key(p.turn_id)||ctx.turn;ctx.model=model(p.model);return;}
  if(row.type==='response_item'&&['function_call_output','custom_tool_call_output'].includes(p.type)){
    emit.tool(p.id||p.call_id,p.output,p.call_id);return;
  }
  if(row.type!=='event_msg')return;
  if(p.type==='task_started'){ctx.turn=key(p.turn_id);ctx.model=null;return;}
  if(p.type==='task_complete'||p.type==='turn_aborted'){ctx.turn=null;return;}
  const u=p.type==='token_count'&&p.info?.total_token_usage;
  if(!u)return; // rate-limit notifications also use token_count
  const next=counts(u.input_tokens,u.output_tokens,u.cached_input_tokens,u.reasoning_output_tokens,u.cache_write_input_tokens);
  if(!valid(u.total_tokens)||!consistent(next,u.total_tokens)||ctx.at>time){
    issue('counter_inconsistent');ctx.invalid=true;return;
  }
  const before=ctx.sum||(o.created>=start&&o.created<=time?counts(0,0,0,0,0):null);
  if(!before&&time>=start)issue('unknown_baseline');
  const diff=before&&Object.fromEntries(Object.entries(next).map(([k,n])=>[k,n===null||before[k]===null?null:n-before[k]]));
  if(diff&&!consistent(diff)){issue('counter_inconsistent');ctx.invalid=true;return;}
  if(diff&&!ctx.invalid&&time>=start&&(diff.input||diff.output)){
    emit.usage(o.thread+':'+time+':'+ctx.at,diff,{before,after:next,previousDigest:ctx.digest??null,previousSource:ctx.source??null});
    ctx.seen=true;
  }
  ctx.at=time;ctx.sum=next;ctx.digest=digest;ctx.source=emit.source;
}
function claude(row,ctx,time,start,emit,issue){
  if(row.isCompactSummary||row.isVisibleInTranscriptOnly)return;
  const m=row.message||{};
  if(row.type==='user'){
    if(require('./guard.cjs').inputSource({...row,isSidechain:false}))ctx.turn=key(row.uuid);
    if(Array.isArray(m.content))for(const b of m.content)if(b?.type==='tool_result')emit.tool(b.tool_use_id,b.content);
    return;
  }
  if(row.type!=='assistant'||row.isApiErrorMessage||m.model==='<synthetic>')return;
  const id=key(m.id)||key(row.requestId);
  if(!id){issue('missing_message_id');return;}
  // Older streaming logs persisted a provisional output count on an unfinished
  // block. It is neither a second request nor evidence of a completed response.
  if(m.stop_reason===null){
    if(time>=start&&ctx.lastId!==id&&!(ctx.pending||[]).includes(id))ctx.pending=[...(ctx.pending||[]),id];
    return;
  }
  if(ctx.pending)ctx.pending=ctx.pending.filter(k=>k!==id);
  const u=m.usage||{},read=u.cache_read_input_tokens,write=u.cache_creation_input_tokens;
  ctx.model=model(m.model);
  // One full usage receipt appears on each content block of the same assistant message.
  const sum=counts([u.input_tokens,read,write].every(valid)?u.input_tokens+read+write:null,u.output_tokens,read,u.output_tokens_details?.thinking_tokens,write);
  const sig=key(JSON.stringify([sum,ctx.model]));
  if(ctx.lastId===id&&ctx.sig===sig)return;
  ctx.lastId=id;ctx.sig=sig;
  if(time<start)return;
  if(!consistent(sum,u.total_tokens)){issue('usage_unknown');return;}
  emit.usage(id,sum,{uncached:u.input_tokens,request:key(row.requestId)});
  ctx.seen=true;
}
function service(row,emit,issue){
  const u=row.usage||{},attempts=Array.isArray(row.attempts)?row.attempts:null;
  if(!key(row.requestId)){issue('missing_request_id');return;}
  const sum=counts(u.inputTokens,u.outputTokens,u.cacheReadInputTokens??u.cachedInputTokens,u.reasoningOutputTokens,u.cacheCreationInputTokens);
  const extra={status:valid(row.status)?row.status:null,attempts:attempts?.length??null,
    retry:attempts?.length?attempts.length>1:typeof row.retry==='boolean'?row.retry:null,
    sends:attempts?.length&&attempts.every(a=>valid(a?.sendCount))?attempts.reduce((s,a)=>s+a.sendCount,0):null};
  if(extra.sends>1||row.retry===true)extra.retry=true;
  // Per-attempt token counts may be echoed by the final request. Only the request is billed here.
  if(!consistent(sum,u.totalTokens)||!consistent(sum,row.totalTokens)){
    issue('usage_unknown');emit.usage(row.requestId,null,extra);return;
  }
  emit.usage(row.requestId,sum,extra);
}
function collectUsage(run,options={}){
  const events=[],issues=[],issue=s=>issues.push(s);
  const {binding,platform,sources,threads,links,unlocated}=inventory(run,options,issue);
  // Kept with the task's state without the path or the conversation's own id, so the report can name what is missing.
  const missing=unlocated.map(({thread,role,lane,why})=>({thread,role,lane,why}));
  const start=stamp(binding.createdAt),pause=path.join(run,'PAUSED.json');
  const end=Math.min(options.until==null?Date.now():typeof options.until==='number'?options.until:stamp(options.until),
    fs.existsSync(pause)?stamp(read(pause).at):Infinity);
  if(!(start<end))return {events,issues:[...issues,'usage_window_invalid'],cache:options.cache||{},links,missing};
  const prev=options.cache?.start===start&&options.cache.high<end?options.cache:{},files={};
  const cache={start,high:prev.high??start,files},segments=new Map(),ids=new Set();
  for(const [name,{file,id,o}] of sources){
    const proxy=!o,err=msg=>issue(msg+':'+name);
    let prior=prev.files?.[name];
    if(proxy&&!options.usage?.length&&options.background!==true){if(prior)files[name]=prior;continue;}
    try{
      // Registration may arrive after the provider receipt. Never advance the
      // service cursor past an owner that was not indexed on the prior pass.
      if(proxy&&prior){
        const known=new Set(prior.owners);
        if([...threads.values()].some(t=>!known.has(t.thread)&&(!t.created||t.created<=prior.high)))prior=null;
      }
      const failures={},report=msg=>{failures[msg]=(failures[msg]||0)+1;};
      let high=prior?.high??start;
      const cursor=scan(file,prior,(line,offset,ctx,old)=>{
        // Restrict parsing of the global journal to this run's receipts.
        if(proxy){
          const head=line.subarray(0,1024).toString('utf8');
          const t=/"timestamp"\s*:\s*(\d{13})[,}]/.exec(head);
          if(t&&Number(t[1])<start)return;
        }
        let row;
        try{row=JSON.parse(line);if(!row||typeof row!=='object')throw Error();}
        catch{report('parse');return;}
        if(proxy&&valid(row.timestamp)&&row.timestamp<end)high=Math.max(high,row.timestamp);
        const owner=proxy?threads.get(row.conversationId)||threads.get(key(row.conversationId)):o;
        if(!owner)return;
        if(!proxy&&platform==='codex'){
          if(!ctx.sum&&segments.has(owner.thread))Object.assign(ctx,segments.get(owner.thread));
          if(row.type==='session_meta'&&row.payload?.id&&row.payload.id!==id)ctx.foreign=true;
          if(ctx.foreign){if(!ctx.reported){report('foreign_thread');ctx.reported=true;}return;}
        }else if(!proxy&&((row.sessionId&&row.sessionId!==(o.session||id))||(row.agentId&&row.agentId!==id)))return;
        const t=proxy&&valid(row.timestamp)?row.timestamp:stamp(row.timestamp);
        if(!Number.isFinite(t)||!Number.isFinite(new Date(t).getTime())){
          if(proxy||['assistant','event_msg','response_item'].includes(row.type))report('missing_timestamp');
          return;
        }
        if(t>=end)return false;
        // Provider journals are appended by completion time. A later line can
        // belong to an earlier request, already collected before the cutoff.
        if(proxy&&offset<old?.through&&t<old.cutoff)return;
        high=Math.max(t,high);
        if(proxy&&t<start)return;
        const source=name+':'+offset+':'+line.length;
        const put=(kind,uid,extra)=>{
          if(t<start)return;
          const id=sha(JSON.stringify([kind,proxy?null:owner.thread,uid]));
          const e={kind,id,at:new Date(t).toISOString(),lane:owner.lane,pkg:null,role:owner.role,thread:owner.thread,
            turn:proxy?key(row.turnId):ctx.turn??null,model:proxy?model(row.servedModel||row.model):ctx.model??null,
            stage:null,retry:null,...counts(null,null),total:null,bytes:null,source,digest:sha(line),...extra};
          const sig=sha(JSON.stringify({...e,source:null,digest:null}));
          if(!ids.has(sig)){events.push(e);ids.add(sig);}
        };
        const emit={source,usage:(uid,sum,extra)=>put(proxy?'service_usage':'native_usage',uid,
          {...sum,total:sum?sum.input+sum.output:null,...extra}),tool:(uid,content,call=uid)=>{
            if(!key(uid)||content==null){report('tool_unknown');return;}
            const data=typeof content==='string'?content:JSON.stringify(content);
            put('tool_return',uid,{call:key(call),bytes:Buffer.byteLength(data),contentDigest:sha(data)});
          }};
        if(proxy)service(row,emit,report);
        else if(platform==='codex')codex(row,ctx,o,t,start,emit,report,row.payload?.type==='token_count'?sha(line):null);
        else claude(row,ctx,t,start,emit,report);
      },err);
      if(cursor.through)cursor.cutoff=end;
      if(cursor.ctx.pending?.length)err('incomplete_message:'+cursor.ctx.pending.length);
      if(proxy)cursor.owners=[...threads.keys()].sort();
      cache.high=Math.max(cache.high,high);cursor.high=high;
      for(const [reason,n] of Object.entries(failures))cursor.failures[reason]=(cursor.failures[reason]||0)+n;
      for(const [reason,n] of Object.entries(cursor.failures))for(let i=0;i<n;i++)err(reason);
      files[name]=cursor;
      if(!proxy){
        segments.set(o.thread,cursor.ctx);
        if(cursor.ctx.seen)o.seen=true;
      }
    }catch(error){
      // A listed source whose file is not there was not found this pass, the same as one no index lists, with the same
      // missing_transcript. It keeps its read position below, and the cleanup check reports it as source_missing with the
      // HOME reminder. Other failures stay unreadable (r5_measure A7 備註 2).
      if(error?.code!=='ENOENT')err('unreadable');else if(o)issue('missing_transcript:'+o.thread);
      if(prior)files[name]=prior;
    }
  }
  // A source this pass did not find, as with another HOME or other measurement settings, keeps its read position. Found
  // again, scan() reads on or reads again by the identity and length it kept. Dropping the position made the next pass
  // read every transcript again from the start (r5_measure A6 應修 1).
  for(const [name,cursor] of Object.entries(prev.files||{}))if(!Object.hasOwn(files,name))files[name]=cursor;
  for(const o of threads.values())if(!o.seen)issue('no_window_usage:'+o.thread);
  return {events,issues,cache,links,missing};
}
// Which reasons for not finding a transcript the supervisor may record as a conversation that never had one (telemetry.cjs
// absent). Two files carrying its name (several) or a transcript file its binding names (log_name) show the program can
// find one, so neither can be recorded, and a record made earlier under another reason is no longer accepted once the
// lookup gives one of them. The record, the check before cleanup, the report and the monitoring center ask this one rule
// (V24-1, V24-11, group 24).
const recordable=why=>['index_unavailable','not_indexed','not_found','bad_id'].includes(why);
// Each original a usage record names, read back. holds(record) is ok when every original it names still holds the bytes
// it was read from, mismatch when one of them is readable and holds other bytes, and unknown when one is missing or
// unreadable or the record names none (telemetry.cjs settleRestored).
// A conversation whose transcript the program could not find from the start has no original to open. Until 2026-12-19
// this check dropped what the lookup found, so such a conversation counted as zero and cleanup went on (group 24, R8M-1).
// It now holds cleanup as transcript_missing until the transcript is found again or the supervisor records that the
// conversation never had one (telemetry.cjs absent). A record is one of the events given here.
function verifyUsage(run,options={},events=[]){
  const {sources,unlocated,where}=inventory(run,options,()=>{}),groups=new Map(),issues=[],state=new Map();
  const pairs=e=>[[e.source,e.digest],...(e.previousSource?[[e.previousSource,e.previousDigest]]:[])];
  let verified=0;
  // Every listed original is opened, also one no record names yet, so one gone before its first record still holds cleanup.
  for(const name of sources.keys())groups.set(name,{records:new Map(),named:0});
  for(const e of events){
    if(!['native_usage','service_usage','tool_return'].includes(e.kind))continue;
    for(const [source,digest] of pairs(e)){
      const match=/^((?:codex|claude-code|service):[a-f0-9]{32}):(\d+):(\d+)$/.exec(source);
      if(!match||!sources.has(match[1])){issues.push('source_missing:'+(match?.[1]??source));continue;}
      const group=groups.get(match[1]);
      group.named++;group.records.set(source+':'+digest,[+match[2],+match[3],digest]);
    }
  }
  for(const [name,{records,named}] of groups){
    let fd;
    try{
      fd=fs.openSync(sources.get(name).file,'r');
      const size=fs.fstatSync(fd).size;
      for(const [at,[pos,len,digest]] of records){
        const ok=valid(pos+len)&&len>0&&pos+len<=size&&sha(bytes(fd,pos,len))===digest;
        state.set(at,ok?'ok':'mismatch');
        if(ok)verified++;else issues.push('digest_mismatch:'+name+':'+pos);
      }
    }catch(error){
      // What the open met decides, whatever listed the file. One that is not there was not found, the same as one no index
      // lists, once for each record naming it. Codex lists the path its state database keeps, so a moved transcript read as
      // unreadable, without the HOME reminder (r5_measure A7 備註 2).
      if(error?.code==='ENOENT')issues.push(...Array(Math.max(named,1)).fill('source_missing:'+name));
      else issues.push('source_unreadable:'+name);
    }finally{if(fd!==undefined)fs.closeSync(fd);}
  }
  const holds=e=>{
    const found=pairs(e).map(([source,digest])=>state.get(source+':'+digest));
    return found.every(s=>s==='ok')?'ok':found.includes(undefined)?'unknown':'mismatch';
  };
  const absent=new Set(events.filter(e=>e.kind==='transcript_absent').map(e=>e.thread));
  // A record counts while the lookup still gives a reason that can be recorded (recordable, V24-11).
  const accepted=u=>absent.has(u.thread)&&recordable(u.why);
  for(const u of unlocated)if(!accepted(u))issues.push('transcript_missing:'+u.thread);
  // refusal() words the refusal from this same lookup, so the count it gives and the conversations it names agree (V24-10).
  return {verified,issues,holds,missing:unlocated.map(({thread,role,lane,why})=>({thread,role,lane,why,registered:accepted({thread,why})})),
    refusal:()=>unverified(where,unlocated,issues)};
}
// The native part of a refusal before cleanup. Each code once, with its count and one example, then where this check
// looked for the originals. That place follows HOME and the measurement settings, so a check run with other settings
// than the collection finds none. Giving every event its own copy of the code buried this (r5_measure 備註 6).
// A conversation without a transcript is named one by one instead, with where the program looked and why it found none.
// It reads the lookup verifyUsage made. Looking again added 0.6 s to a Claude Code check with 1,500 project folders in the
// group 24 review, and a transcript appearing in between left a conversation counted but not named (V24-10).
// The step to record a conversation as never having a transcript is named only when one listed can be recorded (V24-11).
const UNVERIFIED={source_missing:'找不到原件',digest_mismatch:'原件內容和收下時不同',source_unreadable:'原件讀不到'};
const SETTINGS='HOME 或量測設定（CODEX_HOME、CLAUDE_CONFIG_DIR、LT_CODEX_STATE_DB、LT_USAGE_LOG、--db、--projects、--usage）和採集時不同就找不到，改用採集時的設定再核對，'+
  '量測留存區（--archive、LONG_TASK_TELEMETRY_DIR、LONG_TASK_HOME）也要和採集與登記時相同';
const WHO=u=>u.role==='supervisor'?'監督對話':u.role==='executor'?u.lane+' 線的執行對話':u.lane?u.lane+' 線的子代理':'監督開的子代理';
const LOOKED={index_unavailable:u=>'程式要從 Codex 狀態資料庫 '+u.looked[0]+' 查紀錄檔位置，這個資料庫讀不到，這個對話開的子代理也因此列不出來',
  not_indexed:u=>'程式在 Codex 狀態資料庫 '+u.looked[0]+' 查紀錄檔位置，資料庫裡沒有這個對話的紀錄檔位置',
  not_found:u=>'程式找過 '+u.looked[0]+'，沒有這個檔',
  several:u=>'程式找到 '+u.looked.length+' 份同名紀錄檔（'+u.looked.join('、')+'），無法判斷是哪一份，移走不屬於這個對話的那份',
  log_name:u=>'binding 指定的紀錄檔 '+u.looked[0]+' 檔名和對話識別不符，改正 binding 記的紀錄路徑',
  bad_id:()=>'對話識別含有不能當檔名的字元，程式沒有去找'};
function unverified(where,unlocated,issues){
  const codes=new Map(),lost=new Set();
  for(const issue of issues){
    const code=issue.split(':')[0];
    if(code==='transcript_missing'){lost.add(issue.slice(code.length+1));continue;}
    codes.set(code,{count:(codes.get(code)?.count||0)+1,example:codes.get(code)?.example??issue.slice(code.length+1)});
  }
  const gone=unlocated.filter(u=>lost.has(u.thread));
  return [codes.size?'原生用量原件未核實，'+[...codes].map(([code,{count,example}])=>(UNVERIFIED[code]||code)+' '+count+' 筆（'+code+'，例如 '+example+'）').join('、')+
    '。這次核對在 '+where.join('、')+' 找原件'+(codes.has('source_missing')?'，'+SETTINGS:''):null,
    lost.size?'找不到紀錄檔的對話 '+lost.size+' 個（transcript_missing），這些對話的用量沒有收進量測。'+
      gone.map(u=>WHO(u)+'（對話 '+u.id+'，對話代碼 '+u.thread+'），'+LOOKED[u.why](u)+'。').join('')+(codes.has('source_missing')?'':SETTINGS+'。')+
      '找回紀錄檔後，下次核對會重新採集'+(gone.some(u=>recordable(u.why))?'。確定這個對話本來就沒有紀錄檔時，由監督用 node telemetry.cjs absent --run RUN --thread 對話識別 --reason 原因 登記':''):null].filter(Boolean).join('。');
}
module.exports={collectUsage,verifyUsage,modelName,recordable};
