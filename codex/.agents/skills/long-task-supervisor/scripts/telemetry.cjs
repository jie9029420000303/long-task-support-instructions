#!/usr/bin/env node
// V4 only. All workflow files and native logs are read-only. Replaying a
// collection never dispatches work or accepts a submission.
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const store=require('./telemetry-store.cjs'),{encode,sha,need}=store;
const {collectFacts,iso}=require('./telemetry-facts.cjs');
const usage=require('./telemetry-usage.cjs');
const reporting=require('./telemetry-report.cjs');
const readJSON=file=>JSON.parse(fs.readFileSync(file));
function archive(o={},run){
  const named=o.archive||process.env.LONG_TASK_TELEMETRY_DIR;
  if(named)return path.resolve(named);
  // A rehearsal uses the same isolation boundary as notifications. Never mix
  // temporary runs, node:test subprocesses and the permanent report series.
  const temporary=run&&require('./notify.cjs').temporary(run);
  if(temporary||process.env.NODE_TEST_CONTEXT){
    const tmp=path.resolve(process.env.LONG_TASK_TEMP_ROOT||os.tmpdir());
    const base=run&&fs.existsSync(tmp)&&rootOf(run)===fs.realpathSync(tmp)?path.dirname(tmp):tmp;
    return path.join(base,'long-task-supervisor-'+(process.getuid?.()??'local'),process.env.NODE_TEST_CONTEXT?'tests':'temporary',run?sha(rootOf(run)):'index');
  }
  // The permanent archive sits under the one machine root that notifications, the
  // watch registry and the launchd guard use. The guard writes that root into its
  // schedule file, so a scheduled process and a conversation share one archive.
  return path.resolve(require('./notify.cjs').home(),'telemetry','v4');
}
const rootOf=run=>fs.existsSync(run)?fs.realpathSync(require('./lanes.cjs').taskRun(path.resolve(run))):path.resolve(run);
function location(run,options){
  const root=rootOf(run),binding=readJSON(path.join(root,'binding.json'));
  if(binding.workflowRevision!==4)return null;
  const dir=archive(options,root);
  let parent=dir;
  while(!fs.existsSync(parent))parent=path.dirname(parent);
  const destination=path.resolve(fs.realpathSync(parent),path.relative(parent,dir));
  need(!require('./guard.cjs').inside(destination,root),'量測留存必須在任務目錄以外');
  return {root,dir,binding,task:sha(root)};
}
// Fingerprint the actual installed files, including both skills. Commit labels
// alone do not distinguish a local change or a partially updated installation.
// Only files this skill installs count. Claude Code's agents and workflows folders are shared with the person's other
// agents, and the skill installs only its lt-* agents and long-task-* workflows there (README, execution.md), so other
// files in them are no new version (r4_measure 3). A task's version is its own platform's installation. The other
// platform's installation, for example running a cleanup check, has no fingerprint of it (null) and keeps the version
// last seen, so taking turns never reads as a release. An installation belongs to the task's platform when it holds
// that platform's watcher, the same names watch-incidents.cjs uses. The orchestrator folder may be missing, as in
// tests/v4-integration.cjs offline, which installs the supervisor alone.
const fileCache=new Map();
function installed(platform){
  const home=path.resolve(__dirname,'../..'),claude=platform==='claude-code';
  if(!fs.existsSync(path.join(__dirname,claude?'claude-watch.cjs':'native-watch.cjs')))return null;
  const dirs=['long-task-supervisor',claude?'long-task-orchestrator':'goal-orchestrator'];
  if(claude)dirs.push('../agents','../workflows');
  const ours=new Map([['../agents',/^lt-/],['../workflows',/^long-task-/]]);
  const files=[];
  function walk(name){
    const file=path.resolve(home,name);
    const s=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
    if(!s)return;
    if(s.isDirectory()){
      for(const child of fs.readdirSync(file).sort())if(!['__pycache__','.DS_Store'].includes(child)&&(ours.get(name)?.test(child)??true))walk(name+'/'+child);
    }else if(s.isFile()){
      const stamp=[s.ino,s.size,s.ctimeNs,s.mtimeNs].join(':');
      if(fileCache.get(file)?.stamp!==stamp)fileCache.set(file,{stamp,hash:sha(fs.readFileSync(file))});
      files.push([name,fileCache.get(file).hash,Number(s.mode&0o111n)]);
    }
  }
  dirs.forEach(walk);
  need(files.length,'找不到技能實裝檔');
  return sha(encode(files));
}
function collect(run,options={}){
  const context=location(run,options);
  if(!context)return {skipped:true};
  const {root,dir,binding,task}=context,platform=binding.platform,current=installed(platform);
  const contract=binding.contractStateSha256||binding.contractSha256||null;
  return store.write(dir,task,checkpoint=>{
    const events=[],problems=[],version=current??checkpoint.version??null;
    function emit(kind,at,uid,fields,source,digest){
      const identity=source==='deployment-events.jsonl'?['deployment',uid]:
        ['accepted','rejected'].includes(kind)?['adjudication',uid]:[kind,fields.lane,uid];
      const id=sha(encode([task,...identity]));
      events.push({...fields,kind,at:iso(at),id,task,platform,version,contract,source,digest});
    }
    if(current&&checkpoint.version&&current!==checkpoint.version){
      emit('version',Date.now(),[checkpoint.version,version,checkpoint.change],{previous:checkpoint.version},'installed',version);
      checkpoint.change=(checkpoint.change||0)+1;
    }
    if(current)checkpoint.version=current;
    collectFacts(root,binding,checkpoint,emit,problems,options.full);
    const native=usage.collectUsage(root,{...options,archive:dir,task,cache:checkpoint.cache});
    for(const {id,kind,at,source,digest,...fields} of native.events)emit(kind,at,id,fields,source,digest);
    checkpoint.cache=native.cache;
    checkpoint.links=native.links;
    // Conversations whose transcript could not be found from the start, without paths or their own ids, so the report
    // names them and marks its totals incomplete. Found again, the next pass leaves them out (telemetry-usage.cjs inventory).
    if(native.missing.length)checkpoint.missing=native.missing;else delete checkpoint.missing;
    checkpoint.issues=[...new Set([...problems,...native.issues])].sort();
    return {events,checkpoint};
  });
}
function read(run,options={}){
  return store.read(archive(options,run),run?sha(rootOf(run)):options.task,options);
}
function report(run,options={}){
  return reporting.report(read(run,options),options);
}
// What still keeps a working directory, in plain words, with the next step. A journal names its unreadable lines
// (telemetry-facts.cjs scan), and fixing exactly those lines is a repair the next collection accepts.
function reason(issue,sources={}){
  const [code,...rest]=issue.split(':'),name=rest.join(':'),bad=(sources[name]?.bad||[]).map(b=>b.line);
  return ({partial_line:name+' 最後一行尚未寫完，等寫入完成。寫入它的指令已經結束（例如被中斷）時，刪掉這段沒寫完的尾行，其他行不要動',
    source_missing:'量測來源 '+name+' 已不在任務目錄，找回原件',
    malformed:bad.length?'量測來源 '+name+' 第 '+bad.join('、')+' 行不是完整的紀錄（缺少必要欄位、寫入中斷的半行，或和下一筆接成同一行），這幾行沒有收進量測。'+
      '只改這幾行，中斷的半行刪掉，同一行裡接在後面的完整紀錄留下來自成一行，或把整行改成完整正確的紀錄。其他行不要動，也不要調換順序':
      '量測來源 '+name+' 有紀錄缺少必要欄位或不是有效的 JSON，這些紀錄沒有收進量測。核對該檔原件，把那筆紀錄補齊或改回有效的 JSON',
    quality_evidence:'品質判定事件 '+name+' 的證據原件無法核對',unreadable:'用量來源 '+name+' 無法讀取',parse:'用量來源 '+name+' 有無法解析的紀錄'})[code]||issue;
}
// A conflict whose original again holds the version collected first, and no longer holds any later one, was restored.
// Verify records that with the time and each version it checked, and store.view then keeps the first version and sets
// the others aside, retained. Only usage records name the bytes they were read from, so only they settle. An original
// rewritten to a later version stays blocked, so a rewrite never replaces what was collected first, and so does one that
// holds several versions or that this check cannot find. Until 2026-12-18 restoring the original never cleared the
// conflict (r5_measure A6 備註 3).
function settleRestored(run,options){
  const {root,dir,task,binding}=location(run,options),open=new Map(),found=[];
  for(const row of store.read(dir,task).conflicts)open.set(row.id,[...(open.get(row.id)||[]),row]);
  if(!open.size)return;
  const {holds}=usage.verifyUsage(root,options,[...open.values()].flat());
  for(const [id,rows] of open){
    const checked=rows.map(row=>({version:store.signature(row),source:row.source,digest:row.digest,
      ...(row.previousSource?{previousSource:row.previousSource,previousDigest:row.previousDigest}:{}),holds:holds(row)}));
    if(checked[0].holds==='ok'&&checked.slice(1).every(c=>c.holds==='mismatch'))found.push({id,kind:rows[0].kind,checked});
  }
  if(!found.length)return;
  store.write(dir,task,checkpoint=>{
    const at=new Date().toISOString(),contract=binding.contractStateSha256||binding.contractSha256||null;
    return {checkpoint,events:found.map(({id,kind,checked})=>({kind:'conflict_settled',id:sha(encode([task,'conflict_settled',id,at])),
      at,task,platform:binding.platform,version:checkpoint.version??null,contract,source:'verify',digest:sha(encode(checked)),
      settles:id,record:kind,kept:checked[0].version,versions:checked.map(c=>c.version).sort(),checked}))};
  });
}
function verify(run,options={}){
  if(run){
    const result=collect(run,{...options,background:true,full:true});
    if(result.skipped)return result;
    settleRestored(run,options);
  }
  const dir=archive(options,run),task=run?sha(rootOf(run)):options.task;
  const verified=store.verify(dir,task);
  const fromIndex=store.read(dir,task);
  need(encode(verified.summary)===encode(store.summary(fromIndex)),'量測重算不符');
  const until=options.until||new Date().toISOString();
  const current=reporting.report(fromIndex,{...options,until});
  const reportDigest=sha(encode(reporting.report(verified.replayed,{...options,until})));
  need(reportDigest===sha(encode(current)),'量測原件與索引重算報告不符');
  const {events,issues,cursor}=fromIndex;
  const native=run?usage.verifyUsage(rootOf(run),options,[...events,...fromIndex.conflicts]):null;
  const blocked=issues.filter(x=>/^(source_missing|quality_evidence|partial_line|malformed|unreadable|parse):/.test(x.issue));
  // Both originals of a conflict stay quarantined. One that a later batch retested
  // (telemetry-report.cjs settle) no longer keeps the working directory.
  const conflicts=[...new Map(current.conflicts.map(({id,kind,batch,question,resolvedBy})=>[id,{id,kind,batch,question,resolvedBy}])).values()];
  const open=conflicts.filter(c=>!c.resolvedBy);
  const ok=!!events.length&&!open.length&&!blocked.length&&!native?.issues.length;
  if(options.beforeCleanup&&!(run&&ok))throw Error(['量測來源或重算未核實，保留原工作目錄',...(events.length?[]:['尚無量測紀錄']),
    ...open.map(c=>c.batch&&c.question?'批次 '+c.batch+' 題 '+c.question+' 有兩份不同結果，另開批次只補驗這題':'量測紀錄 '+c.kind+' 同一識別有兩份不同內容，兩份都已保留，核對來源原件'),
    ...blocked.map(x=>reason(x.issue,verified.checkpoint?.sources)),...(native?.issues.length?[native.refusal()]:[]),'處理後再執行 verify --before-cleanup'].join('。'));
  return {ok,cursor,summary:verified.summary,reportDigest,head:verified.hash,
    sources:verified.checkpoint?Object.keys(verified.checkpoint.sources):undefined,native,issues,conflicts};
}
function feedback(run,input,options={}){
  need(!options.until&&!options.after,'拆包回饋須查全案時間');
  const ctx=location(run,options);
  need(ctx,'拆包回饋只適用新版任務');
  collect(run,options);
  const {dir,task,binding}=ctx;
  return store.write(dir,task,checkpoint=>{
    const data=store.read(dir,task),digest=sha(encode(input));
    if(data.events.some(e=>e.kind==='split_feedback'&&e.digest===digest))return {events:[],checkpoint};
    const e=reporting.feedback(data,input,{...options,task});
    const id=sha(encode([task,e.kind,e.lane,e.pkg]));
    return {checkpoint,events:[{...e,id,task,at:new Date().toISOString(),platform:binding.platform,version:checkpoint.version,
      contract:binding.contractStateSha256||binding.contractSha256,source:'feedback',digest}]};
  });
}
// A conversation whose transcript the program could not find from the start holds cleanup (telemetry-usage.cjs
// verifyUsage) until the transcript is found again, or until the supervisor records here that the conversation never had
// one and why. The program checks that the supervisor is the caller, that the conversation is on the current list and that
// a de-identified reason is given. One record per conversation stays in the measurement archive, outside the task folder.
// The report still names the conversation with its reason and marks its totals incomplete (Jay 2026-12-19, group 24).
// What the program holds can show that the conversation did have a transcript, two files carrying its name, a transcript
// file its binding names, or usage already taken from it. The record is refused then, with the step that lets the next
// collection read the transcript. Until 2026-12-19 such a record let cleanup go on with that usage left out (V24-1).
// Which reasons can be recorded is one rule (telemetry-usage.cjs recordable). The check before cleanup applies it to a
// record made earlier too, so a record made before two files or a binding path turned up no longer lets cleanup go on (V24-11).
function absent(run,options={}){
  const ctx=location(run,options);
  need(ctx,'登記找不到紀錄檔的對話只適用新版任務');
  const {dir,task,binding}=ctx;
  const caller=binding.platform==='codex'?process.env.CODEX_THREAD_ID:process.env.CLAUDE_SESSION_ID;
  need(caller&&[binding.supervisorId,binding.toolSessionId].includes(caller),'找不到紀錄檔的對話只限監督對話登記');
  const thread=typeof options.thread==='string'?options.thread.trim():'';
  need(thread&&typeof options.reason==='string'&&options.reason.trim(),'請用 --thread 寫清理前核對列出的對話或對話代碼，用 --reason 寫這個對話為什麼本來就沒有紀錄檔');
  const reason=reporting.safe(options.reason,'--reason 只寫白話原因，不放網址、絕對路徑、帳號或密鑰');
  collect(run,options);
  let registered;
  const result=store.write(dir,task,checkpoint=>{
    const list=checkpoint.missing||[],entry=list.find(m=>m.thread===thread||m.thread===sha(thread).slice(0,32));
    need(entry,'對話 '+thread+' 不在找不到紀錄檔的清單上，'+(list.length?'清單上的對話代碼是 '+list.map(m=>m.thread).join('、'):'清單目前是空的')+
      '。只有程式從頭就找不到紀錄檔的對話可以登記，核對時的 HOME 與量測設定要和採集時相同');
    const found={several:' 在 projects 目錄有不只一份同名紀錄檔，程式找得到檔案，不能登記成本來就沒有紀錄檔。移走不屬於這個對話的那份',
      log_name:' 的紀錄檔由 binding 指定，只是檔名和對話識別不符，程式找得到檔案位置，不能登記成本來就沒有紀錄檔。改正 binding 記的紀錄路徑'};
    need(usage.recordable(entry.why),'對話 '+thread+found[entry.why]+'，下次核對會重新採集');
    const {events,conflicts}=store.read(dir,task);
    need(![...events,...conflicts].some(e=>['native_usage','tool_return'].includes(e.kind)&&e.thread===entry.thread),
      '量測紀錄已收過對話 '+thread+' 的用量，這個對話有過紀錄檔，不能登記成本來就沒有紀錄檔。先找回原件，讓程式用採集時的設定找得到這個對話的紀錄檔，下次核對會重新採集');
    const prior=events.find(e=>e.kind==='transcript_absent'&&e.thread===entry.thread);
    if(prior){
      need(prior.reason===reason,'這個對話已在 '+prior.at+' 登記過，原因是「'+prior.reason+'」，同一個對話只記一筆');
      registered=prior;
      return {checkpoint,events:[]};
    }
    registered={kind:'transcript_absent',id:sha(encode([task,'transcript_absent',entry.thread])),task,at:new Date().toISOString(),
      platform:binding.platform,version:checkpoint.version??null,contract:binding.contractStateSha256||binding.contractSha256||null,
      source:'absent',digest:sha(encode([entry.thread,reason])),...entry,reason};
    return {checkpoint,events:[registered]};
  });
  const {thread:id,role,lane,why,at}=registered;
  return {...result,registered:{thread:id,role,lane,why,reason:registered.reason,at}};
}
function rebuild(options={}){return store.rebuild(archive(options,options.run));}
// installed: the version a skill-error registration names (skill-issues.cjs, Codex only until Claude Code aligns).
module.exports={archive,collect,verify,read,report,rebuild,feedback,installed};
if(require.main===module){
  try{
    const [command,...args]=process.argv.slice(2);
    const {values:v}=require('node:util').parseArgs({args,options:{
      ...Object.fromEntries(['run','archive','file','db','projects','until','task','after','rolling-days','thread','reason'].map(k=>[k,{type:'string'}])),
      usage:{type:'string',multiple:true},'before-cleanup':{type:'boolean'}}});
    const o={...v,background:true,beforeCleanup:v['before-cleanup'],rollingDays:v['rolling-days'],after:Number(v.after||0)};
    need(!v.after||command==='read','只有 read 接受 --after');
    need(!v.task||!v.run,'限用 --task 或 --run 其中一個');
    need(!o.beforeCleanup||command==='verify'&&v.run,'清理前須執行 verify --run DIR --before-cleanup');
    need(!['collect','feedback','absent'].includes(command)||v.run,'請指定 --run DIR');
    need(['collect','verify','read','report','rebuild','feedback','absent'].includes(command),'請指定 collect、verify、read、report、rebuild、feedback 或 absent');
    const result=command==='rebuild'?rebuild(o):command==='feedback'?feedback(v.run,readJSON(v.file),o):command==='absent'?absent(v.run,o):module.exports[command](v.run,o);
    console.log(JSON.stringify(result));
    if(command==='verify'&&result.ok===false)process.exitCode=1;
  }catch(e){console.error(e.message);process.exitCode=1;}
}
