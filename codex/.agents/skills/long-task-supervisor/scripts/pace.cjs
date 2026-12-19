#!/usr/bin/env node
// AI-speed baselines: how long a work package should take, from the model's measured output tokens per
// second in this run, not from human development experience. The executor writes the baseline into its
// dispatch snapshot; the supervisor recomputes it with the same formula and compares.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
// Used only until this run has three finished subagents of the model. Measured on 2026-10-08 from the Codex
// subagent rollouts on Jay's Mac with this file's own parser (May–Oct 2026, finished, at least a minute of turn
// time): median output tokens per second of turn time and median output tokens, n = 60, 31 and 11.
const DEFAULTS={'gpt-5.6-sol':{tokensPerSecond:34.9,outputTokens:19817},'gpt-5.6-terra':{tokensPerSecond:42.2,outputTokens:14627},
  'gpt-6.1-sol':{tokensPerSecond:25.7,outputTokens:9554},
  // Nov 20: single-model, completed subagents with at least 60 seconds of turn time.
  // 117 Sol and 43 Sonnet workers from the Nov 19–20 WebRPA and accounting cohort.
  'gpt-6.2-sol':{tokensPerSecond:32.8,outputTokens:16068},
  'anthropic/claude-sonnet-5-5':{tokensPerSecond:66.5,outputTokens:79927}};
// Keep the explicitly labelled historical estimate when neither a run nor the table measures this model.
const FALLBACK=DEFAULTS['gpt-6.1-sol'];
const MIN_SAMPLES=3;
const median=values=>{const sorted=[...values].sort((a,b)=>a-b),mid=sorted.length>>1;return sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;};
const round=value=>Math.round(value*10)/10;
function sessionsRoot(){return path.join(process.env.CODEX_HOME||path.join(os.homedir(),'.codex'),'sessions');}
// Archiving a conversation moves its rollout to archived_sessions/, one flat folder, and a follow-up sent to an
// archived subagent keeps writing there (2026-11-17: /root/adv_efficiency was archived, answered at 23:15, and its
// only rollout stayed in archived_sessions). Since v1.7.0 archives finished subagents, every lookup reads both
// places. Compressed .jsonl.zst files there are old archives and are not read.
function archivedRoot(){return path.join(path.dirname(sessionsRoot()),'archived_sessions');}
function archivedFiles(keep){
  const root=archivedRoot();let names=[];try{names=fs.readdirSync(root);}catch{}
  return names.filter(name=>name.endsWith('.jsonl')&&keep(name)).map(name=>path.join(root,name));
}
// A thread's rollout is sessions/YYYY/MM/DD/rollout-<time>-<thread id>.jsonl. After compaction the same thread
// continues in rollout-<time>-<thread id>_<segment id>.jsonl (2026-10-11: the equity re-review supervisor moved
// to such a file and receipt reconciliation stopped finding it). session_meta.payload.id names the thread.
function sessionFiles(threadId){
  const root=sessionsRoot(),list=dir=>{try{return fs.readdirSync(dir).filter(name=>/^\d+$/.test(name));}catch{return [];}};
  const files=[];
  const add=file=>{try{const meta=JSON.parse(firstLine(file));if(meta.type==='session_meta'&&meta.payload?.id===threadId)files.push(file);}catch{}};
  for(const year of list(root))for(const month of list(path.join(root,year)))for(const day of list(path.join(root,year,month))){
    const dir=path.join(root,year,month,day);let names=[];try{names=fs.readdirSync(dir);}catch{}
    for(const name of names)if(name.endsWith('.jsonl')&&name.includes(threadId))add(path.join(dir,name));
  }
  for(const file of archivedFiles(name=>name.includes(threadId)))add(file);
  // Oldest segment first: the file with the latest start holds the thread's current turns.
  return files.sort((a,b)=>path.basename(a).localeCompare(path.basename(b)));
}
function sessionFile(threadId){return sessionFiles(threadId).at(-1)||null;}
// Delivery receipt across every segment of the thread. files:0 means no local rollout exists for that thread.
function markerIn(threadId,marker){
  const files=sessionFiles(threadId);
  if(!files.length)return {files:0,found:false};
  try{require('node:child_process').execFileSync('rg',['--quiet','--fixed-strings',marker,...files],{timeout:10000});return {files:files.length,found:true};}
  catch{return {files:files.length,found:false};}
}
function firstLine(file){
  const fd=fs.openSync(file,'r');
  try{const buffer=Buffer.alloc(256*1024),size=fs.readSync(fd,buffer,0,buffer.length,0),end=buffer.subarray(0,size).indexOf(10);
    return buffer.subarray(0,end<0?size:end).toString('utf8');}finally{fs.closeSync(fd);}
}
// A Codex subagent rollout starts with session_meta naming its agent path and the root thread it serves; a
// subagent turn runs from task_started to task_complete, and token_count carries the running output total.
// Turns are summed because a subagent waits between messages, and that wait is not output time.
// Building, pushing or moving an image is deployment work, which stays with the mainline (Jay 2026-11-28 3A: workspace E
// built images 42 times since 11/14, 20 of them in subagents, one in research c69).
// Only what really runs counts, read as the shell reads it (the same reading as production writes below): matching the
// words of a whole call took a subagent's perl -pi -e 's/docker build/…/' on its report, and reports naming docker build
// as a step not run, for image builds (2026-12-02 學習模式 lane b, 16 times on one key).
const IMAGE_BUILD=/^docker\s+(?:buildx\s+)?build\b|^docker\s+compose\b.*\sbuild\b|^docker\s+(?:image\s+)?(?:push|save|load)\b/;
function imageCommand(payload){
  if(!['custom_tool_call','function_call'].includes(payload?.type))return null;
  for(const command of commandsOf(payload)){const hit=imageBuildIn(command,0);if(hit)return hit.replace(/\s+/g,' ').trim().slice(0,160);}
  return null;
}
// The first simple command of a script that builds, pushes or moves an image. A shell's -c string or fed script and
// what ssh runs on its host are scripts of their own; quoted text and other programs' arguments are data.
function imageBuildIn(script,depth){
  if(depth>4)return null;
  const {text,bodies}=hereDocuments(script);
  for(const item of simpleCommands(text)){
    const words=wordsOf(item.raw.replace(/<<\u0001\d+\u0001/g,'')),at=programAt(words),program=path.basename(words[at]||'');
    const fed=[...item.raw.matchAll(/<<\u0001(\d+)\u0001/g)].map(match=>bodies[match[1]]);
    const line=[program,...words.slice(at+1)].join(' ');
    if(IMAGE_BUILD.test(line))return line;
    let inner=[];
    if(SHELLS.has(program)){const flag=words.findIndex((word,position)=>position>at&&/^-[a-z]*c[a-z]*$/.test(word));inner=flag>0&&words[flag+1]!==undefined?[words[flag+1]]:fed;}
    else if(program==='ssh'){const hostAt=sshHostAt(words,at);if(hostAt>=0)inner=[words.slice(hostAt+1).join(' '),...fed];}
    for(const inside of inner){const hit=imageBuildIn(inside,depth+1);if(hit)return hit;}
  }
  return null;
}
const unquote=text=>text.replace(/\\(.)/g,(match,char)=>({n:'\n',t:'\t',r:'\r'})[char]??char);
// Commands a tool call will run: exec_command calls inside a code-mode exec script, or a direct call's arguments. In a
// script, ${NAME} is filled in from a plain string constant of the same script (const HOST="ops-accounting").
const constantsOf=input=>new Map([...input.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=\s*(["'\x60])((?:\\.|(?!\2)[^\\$])*)\2/g)].map(match=>[match[1],unquote(match[3])]));
function commandsOf(payload){
  if(payload.type==='custom_tool_call'&&typeof payload.input==='string'){
    const constants=constantsOf(payload.input);
    return [...payload.input.matchAll(/\bcmd\s*:\s*(["'\x60])((?:\\.|(?!\1)[^\\])*)\1/g)]
      .map(match=>unquote(match[2]).replace(/\$\{(\w+)\}/g,(text,name)=>constants.get(name)??text));
  }
  if(payload.type==='function_call'&&['exec_command','shell'].includes(payload.name)){
    try{const args=JSON.parse(payload.arguments||'{}'),value=args.cmd??args.command;return [Array.isArray(value)?value.at(-1):value].filter(item=>typeof item==='string');}catch{}
  }
  return [];
}
// The directory a call runs in: exec_command's workdir, written out or as a string constant of the script.
function workdirOf(payload){
  if(payload.type==='custom_tool_call'&&typeof payload.input==='string'){
    const match=/\bworkdir\s*:\s*(?:(["'\x60])((?:\\.|(?!\1)[^\\$])*)\1|(\w+))/.exec(payload.input);
    if(!match)return null;
    return match[3]?constantsOf(payload.input).get(match[3])??null:unquote(match[2]);
  }
  if(payload.type==='function_call'){try{const value=JSON.parse(payload.arguments||'{}').workdir;return typeof value==='string'?value:null;}catch{}}
  return null;
}
// A database write or a change of its structure (Jay 2026-11-30 item 7 A) that is sent to a production host (Jay
// 2026-12-01 第 1 題甲: only what really runs there counts; writing a script, searching and reading do not). Matching
// the words of a whole call took data for commands: on 12/01 workspace E's subagents were stopped twice, once for a
// safety check's test list ("psql -c 'DELETE FROM t'" as quoted strings) and once for a scanner script that named the
// hosts, and the first woke the supervisor. So each command runs through the shell's own reading: quoted text is one
// word, a here-document belongs to the program it feeds, and a program that only prints, reads or searches text never
// writes. A command reaches production by ssh to a registered host (what runs there is read again the same way), by a
// host given to the program (-h, --host, -H, a connection URL or host=), or after an assignment or export of such a
// connection earlier on the same command line. The write must be in what that command runs or is fed.
const DB_WRITE=/\b(?:insert\s+into|update\s+[\w."\x60]+\s+set|delete\s+from|alter\s+table|drop\s+(?:table|schema|database|index|view)|create\s+(?:unique\s+)?(?:table|schema|database|index)|truncate\s|grant\s|revoke\s|db:migrate|\bmigrate(?=[\s:"'\\]|$)|db\s+push)/i;
const TEXT_ONLY=new Set(['grep','egrep','fgrep','rg','ag','ack','cat','head','tail','less','more','nl','wc','jq','yq','awk','sed','find','ls','echo','printf','diff','sort','uniq','cut','tr','tee']);
const WRAPPERS=new Set(['sudo','env','nohup','time','command','exec','nice','do','then','else','if','while','until','!','{']);
const SHELLS=new Set(['bash','sh','zsh','dash']);
const SSH_VALUE_OPTIONS=new Set([...'BbcDEeFIiJLlmOoPpQRSWw']);
const snippet=(text,index)=>text.slice(Math.max(0,index-60),index+160).replace(/\s+/g,' ').trim();
// Calls with a database-write word, in their own text or in a script or SQL file they run (scriptFiles), keep their
// commands and those files; whether one of them reaches production is decided against the run's hosts
// (productionWrite), which the watcher reads at that time. cwd is the thread's directory, for calls that name none.
function writeCommand(payload,cwd){
  if(!['custom_tool_call','function_call'].includes(payload?.type))return null;
  const all=commandsOf(payload),workdir=workdirOf(payload)?.replace(/^~(?=\/|$)/,os.homedir());
  const base=workdir&&path.isAbsolute(workdir)?workdir:workdir&&cwd?path.resolve(cwd,workdir):cwd||null;
  const files=scriptFiles(all,base),names=Object.keys(files);
  const commands=names.length?all:all.filter(command=>DB_WRITE.test(command));
  if(!commands.length)return null;
  const written=commands.find(command=>DB_WRITE.test(command));
  const command=written?snippet(written,DB_WRITE.exec(written).index):names[0]+'：'+snippet(files[names[0]],DB_WRITE.exec(files[names[0]]).index);
  return {command,commands:commands.map(command=>command.slice(0,4000)),...(names.length?{files}:{})};
}
// Script and SQL files a call runs or feeds to a program, read when the call is recorded (Jay 2026-12-01「正式機寫入的
// 已知限制…要修」): psql -h <production> -f x.sql, DATABASE_URL=<production> node migrate.js, ssh <production> 'bash -s' <
// deploy.sh and cat x.sql | psql -h <production> keep no write word in their own text. A word naming a local file is
// read from the call's directory, after any cd on the same line; a file copied to a host with scp or rsync in the same
// call is also known by its path there, so ssh <production> psql -f /tmp/x.sql finds it. Other files on a remote host
// cannot be read and are not judged. Only files holding a write word are kept, cut to 20000 characters around the first.
const FILE_LIMIT=1<<20,FILE_KEEP=20000,fileCache=new Map();
const fileKey=word=>word.replace(/^\d*</,'').replace(/^--?[A-Za-z][\w-]*=/,'');
function writeFile(file){
  let stat;try{stat=fs.statSync(file);}catch{return null;}
  if(!stat.isFile()||stat.size>FILE_LIMIT)return null;
  const key=file+'|'+stat.mtimeMs+'|'+stat.size;
  if(!fileCache.has(key)){
    let kept=null;
    try{
      const text=fs.readFileSync(file,'utf8'),found=DB_WRITE.exec(text);
      if(found){const start=Math.max(0,Math.min(found.index-FILE_KEEP/2,text.length-FILE_KEEP));kept=text.slice(start,start+FILE_KEEP);}
    }catch{}
    if(fileCache.size>2000)fileCache.clear();
    fileCache.set(key,kept);
  }
  return fileCache.get(key);
}
function scriptFiles(commands,base){
  const files={};
  const localPath=(dir,word)=>{
    if(!word||/[$*?\x60]/.test(word))return null;
    const expanded=word.replace(/^~(?=\/|$)/,os.homedir());
    return path.isAbsolute(expanded)?expanded:dir?path.resolve(dir,expanded):null;
  };
  const visit=(script,dir,remote,depth)=>{
    if(depth>4)return;
    const {text,bodies}=hereDocuments(script);
    for(const item of simpleCommands(text)){
      const words=wordsOf(item.raw.replace(/<<\u0001\d+\u0001/g,'')),at=programAt(words),program=path.basename(words[at]||'');
      const fed=[...item.raw.matchAll(/<<\u0001(\d+)\u0001/g)].map(match=>bodies[match[1]]);
      if(SHELLS.has(program)){
        const flag=words.findIndex((word,position)=>position>at&&/^-[a-z]*c[a-z]*$/.test(word));
        for(const inner of flag>0&&words[flag+1]!==undefined?[words[flag+1]]:fed)visit(inner,dir,remote,depth+1);
      }
      if(program==='ssh'){
        const hostAt=sshHostAt(words,at);
        if(hostAt>=0)for(const inner of [words.slice(hostAt+1).join(' '),...fed])visit(inner,null,true,depth+1);
      }
      if(remote)continue;
      if(program==='cd'){dir=localPath(dir,words[at+1]||'~')||dir;continue;}
      if(program==='scp'||program==='rsync'){
        const args=words.slice(at+1).filter(word=>!word.startsWith('-')),target=/^[^\/:]+:(.*)$/.exec(args.at(-1)||'');
        if(target)for(const source of args.slice(0,-1)){
          const kept=writeFile(localPath(dir,source)||'');
          if(kept)files[!target[1]||target[1].endsWith('/')?target[1]+path.basename(source):target[1]]=kept;
        }
        continue;
      }
      if(TEXT_ONLY.has(program)&&item.sep!=='|')continue;
      // What ssh itself reads locally is only its input; the words after the host run on the host.
      const named=program==='ssh'?words.flatMap((word,index)=>word==='<'?[words[index+1]||'']:/^\d*<[^<]/.test(word)?[word]:[]):words.slice(at);
      for(const word of named){
        const name=fileKey(word),file=localPath(dir,name),kept=file&&!Object.hasOwn(files,name)&&writeFile(file);
        if(kept)files[name]=kept;
      }
    }
  };
  for(const command of commands)visit(command,base,false,0);
  return files;
}
// The first write in what a command runs or is fed, shown with the file it is in.
function firstWrite(parts){
  for(const part of parts){
    const found=DB_WRITE.exec(part.text);
    if(found)return part.file?part.file+'：'+snippet(part.text,found.index):snippet((part.lead||'')+part.text,(part.lead||'').length+found.index);
  }
  return null;
}
// Here-document bodies are cut out and kept by number, so a body is read only with the program it feeds.
function hereDocuments(script){
  const bodies=[];
  const text=script.replace(/(?<![<\w])<<(?!<)-?[ \t]*(['"]?)(\w+)\1([^\n]*)\n([\s\S]*?)(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/g,
    (match,quote,tag,rest,body)=>{bodies.push(body);return '<<\u0001'+(bodies.length-1)+'\u0001'+rest;});
  return {text,bodies};
}
// Simple commands of a line, split where the shell splits them outside quotes; sep is what follows each one.
function simpleCommands(text){
  const list=[];let current='',quote=null;
  const flush=sep=>{if(current.trim())list.push({raw:current,sep});else if(list.length)list.at(-1).sep=sep;current='';};
  for(let index=0;index<text.length;index++){
    const char=text[index];
    if(quote){current+=char;if(char==='\\'&&quote==='"'&&index+1<text.length)current+=text[++index];else if(char===quote)quote=null;continue;}
    if(char==='\\'&&index+1<text.length){current+=char+text[++index];continue;}
    if(char==="'"||char==='"'){quote=char;current+=char;continue;}
    if((char==='|'||char==='&')&&text[index+1]===char){flush(char+char);index++;continue;}
    if(char==='$'&&text[index+1]==='('){flush('(');index++;continue;}
    if(';&|()\n\x60'.includes(char)){flush(char);continue;}
    current+=char;
  }
  flush('');
  return list;
}
function wordsOf(raw){
  const list=[];let current='',quote=null,quoted=false;
  for(let index=0;index<raw.length;index++){
    const char=raw[index];
    if(quote){if(char===quote)quote=null;else if(char==='\\'&&quote==='"'&&index+1<raw.length)current+=raw[++index];else current+=char;continue;}
    if(char==="'"||char==='"'){quote=char;quoted=true;continue;}
    if(char==='\\'&&index+1<raw.length){current+=raw[++index];continue;}
    if(/\s/.test(char)){if(current||quoted)list.push(current);current='';quoted=false;continue;}
    current+=char;
  }
  if(current||quoted)list.push(current);
  return list;
}
// Where the program of a simple command is, after variable assignments and wrappers such as sudo or timeout 30.
function programAt(words){
  let index=0;
  while(index<words.length){
    const word=words[index];
    if(/^[A-Za-z_]\w*=/.test(word)||WRAPPERS.has(word)||(index>0&&WRAPPERS.has(words[index-1])&&word.startsWith('-'))){index++;continue;}
    if(word==='timeout'){index++;while(words[index]?.startsWith('-'))index++;index++;continue;}
    break;
  }
  return index;
}
// The production host a word list connects to: a connection URL or host= anywhere, or the value of -h, --host or -H.
// A web address is a page, not a connection: on 12/01 a readback script's https://<production>/login assignment made
// every later line count as sent to production, its deny-list test strings included.
function connectionOf(words,named){
  for(const [index,word] of words.entries()){
    const values=[...word.matchAll(/(?<![\w+.-])(?!https?:\/\/)[a-z][\w+.-]*:\/\/(?:[^@\/\s'"]*@)?\[?([^:\/\s?#'"\]]+)/gi),...word.matchAll(/\bhost=([^\s'";]+)/gi)].map(match=>match[1]);
    const option=/^(?:-h|-H|--host|--hostname)$/.test(word)?words[index+1]:/^--host(?:name)?=(.+)$/.exec(word)?.[1]??/^-[hH](\S+)$/.exec(word)?.[1];
    if(option)values.push(...[...option.matchAll(/:\/\/(?:[^@\/\s]*@)?([^:\/\s]+)/g)].map(match=>match[1]),option);
    const host=values.map(named).find(Boolean);
    if(host)return host;
  }
  return null;
}
function sshHostAt(words,from){
  for(let index=from+1;index<words.length;index++){
    const word=words[index];
    if(word==='--')return index+1<words.length?index+1:-1;
    if(word.startsWith('-')&&word.length>1){if(word.length===2&&SSH_VALUE_OPTIONS.has(word[1]))index++;continue;}
    return index;
  }
  return -1;
}
// One shell script: production is the host it already runs on (inside ssh) or null. files holds the script and SQL
// files the call runs or is fed (scriptFiles), by the word that names them.
function scanScript(script,named,production,depth,files={}){
  if(depth>4)return null;
  const {text,bodies}=hereDocuments(script),commands=simpleCommands(text);
  const fedOf=raw=>raw.replace(/<<\u0001(\d+)\u0001/g,(match,number)=>'\n'+bodies[number]+'\n');
  const wordList=raw=>wordsOf(raw.replace(/<<\u0001\d+\u0001/g,''));
  const filesOf=words=>words.map(fileKey).filter(name=>Object.hasOwn(files,name)).map(name=>({file:name,text:files[name]}));
  let connected=production;
  for(const [index,item] of commands.entries()){
    const words=wordList(item.raw),at=programAt(words),program=path.basename(words[at]||'');
    const fed=[...item.raw.matchAll(/<<\u0001(\d+)\u0001/g)].map(match=>bodies[match[1]]);
    const piped=[],pipedFiles=[];
    for(let before=index;before>0&&commands[before-1].sep==='|';before--){
      piped.unshift(fedOf(commands[before-1].raw));pipedFiles.unshift(...filesOf(wordList(commands[before-1].raw)));
    }
    if(SHELLS.has(program)){
      // bash -n only reads a script for its syntax.
      const options=[];for(let next=at+1;next<words.length&&words[next].startsWith('-');next++)options.push(words[next]);
      if(options.some(option=>/^-[a-z]*n[a-z]*$/.test(option)))continue;
      const flag=words.findIndex((word,position)=>position>at&&/^-[a-z]*c[a-z]*$/.test(word));
      const inner=flag>0&&words[flag+1]!==undefined?[words[flag+1]]:[...fed,...filesOf(words.slice(at+1)).map(part=>part.text)];
      for(const script of inner){const hit=scanScript(script,named,connected||connectionOf(words,named),depth+1,files);if(hit)return hit;}
      continue;
    }
    if(program==='ssh'){
      const hostAt=sshHostAt(words,at),host=hostAt>=0?named(words[hostAt]):null;
      if(!host)continue;
      const remote=words.slice(hostAt+1).join(' ');
      if(!remote.trim()){
        for(const script of [...fed,...filesOf(words).map(part=>part.text)]){const hit=scanScript(script,named,host,depth+1,files);if(hit)return hit;}
        continue;
      }
      const hit=scanScript(remote,named,host,depth+1,files);if(hit)return hit;
      const first=wordsOf(remote);
      if(TEXT_ONLY.has(path.basename(first[programAt(first)]||'')))continue;
      const written=firstWrite([{lead:remote+' <<< ',text:[...piped,...fed].join('\n')},...pipedFiles]);
      if(written)return {host,command:written};
      continue;
    }
    if(TEXT_ONLY.has(program))continue;
    const reached=connected||connectionOf(words,named);
    if(at>=words.length||program==='export'){if(reached)connected=reached;continue;}
    if(!reached)continue;
    const written=firstWrite([{text:[...piped,fedOf(item.raw)].join('\n')},...pipedFiles,...filesOf(words.slice(at))]);
    if(written)return {host:reached,command:written};
  }
  return null;
}
// The first command of a call that writes on one of the run's production hosts (supervise.cjs production): {host,command}.
// A host is matched as a whole name, with any user@ and :port taken off. Writes recorded before v1.25.0 kept no commands
// and are not judged again; files are the script and SQL files the call ran (writeCommand).
function productionWrite(commands,hosts,files){
  if(!Array.isArray(commands)||!hosts?.length)return null;
  const named=value=>{const name=String(value||'').replace(/^[^@\/]*@/,'').replace(/:\d+$/,'').toLowerCase();return hosts.find(host=>host.toLowerCase()===name)||null;};
  for(const command of commands){const hit=scanScript(String(command),named,null,0,files||{});if(hit)return hit;}
  return null;
}
const parsed=new Map();
function agentRun(file,meta){
  let item=parsed.get(file);
  if(!item)parsed.set(file,item={offset:0,model:null,effort:null,startedAt:null,lastAt:null,turnAt:null,activeMs:0,outputTokens:0,done:false,builds:[],writes:[]});
  const size=fs.statSync(file).size;
  if(size>item.offset){
    const fd=fs.openSync(file,'r'),buffer=Buffer.alloc(size-item.offset);
    try{fs.readSync(fd,buffer,0,buffer.length,item.offset);}finally{fs.closeSync(fd);}
    const complete=buffer.lastIndexOf(10);
    if(complete>=0){
      item.offset+=complete+1;
      for(const line of buffer.subarray(0,complete).toString('utf8').split('\n')){
        let row;try{row=JSON.parse(line);}catch{continue;}
        const at=Date.parse(row.timestamp),payload=row.payload||{};
        if(Number.isFinite(at)){item.startedAt??=at;item.lastAt=at;}
        if(row.type==='response_item'&&/^(function|custom_tool)_call(_output)?$/.test(payload.type))
          toolTime(item,payload.call_id,at,payload.type.endsWith('_output'));
        const image=Number.isFinite(at)&&imageCommand(payload);
        if(image&&item.builds.length<50)item.builds.push({at:new Date(at).toISOString(),turnId:item.turnId||null,command:image});
        const write=Number.isFinite(at)&&writeCommand(payload,item.cwd);
        if(write){item.writes.push({at:new Date(at).toISOString(),turnId:item.turnId||null,...write});if(item.writes.length>50)item.writes.shift();}
        // The brief a subagent opens with: a user message, or a Codex multi-agent message delivered to it, whose brief
        // can sit in a later part than its header (action-observation.cjs textOf).
        if(!item.expertTicket&&((payload.type==='message'&&payload.role==='user')||payload.type==='user_message'||row.type==='response_item'&&payload.type==='agent_message'))
          item.expertTicket=require('./expert-route.cjs').marker(require('./action-observation.cjs').textOf(payload.content??payload.message));
        if(row.type==='turn_context'){item.cwd=payload.cwd||item.cwd;item.model=payload.model||item.model;item.effort=payload.effort||item.effort;}
        else if(payload.type==='task_started'){item.turnAt=at;item.turnStartedAt=at;item.turnId=payload.turn_id||null;item.done=false;item.completedAt=null;item.completedTurnId=null;}
        else if(payload.type==='task_complete'||payload.type==='turn_aborted'){if(item.turnAt)item.activeMs+=at-item.turnAt;item.turnAt=null;item.done=payload.type==='task_complete'&&!payload.error;item.completedAt=at;item.completedTurnId=payload.turn_id||item.turnId||null;}
        else if(payload.type==='token_count'&&payload.info?.total_token_usage)item.outputTokens=payload.info.total_token_usage.output_tokens||0;
      }
    }
  }
  const activeMs=item.activeMs+(item.turnAt&&item.lastAt?item.lastAt-item.turnAt:0);
  return {id:meta.id,...(item.expertTicket?{expertTicket:item.expertTicket,parentId:meta.parent_thread_id}:{}),path:meta.agent_path||null,model:item.model,effort:item.effort,startedAt:item.startedAt,lastAt:item.lastAt,active:Boolean(item.turnAt),turnStartedAt:item.turnStartedAt,turnId:item.turnId,sourceFile:file,tools:item.tools,calls:item.calls,outputTokens:item.outputTokens,done:item.done,
    completedAt:item.completedAt||null,completedTurnId:item.completedTurnId||null,finished:Boolean(item.completedAt),seconds:activeMs/1000,builds:item.builds.slice(),writes:item.writes.slice()};
}
// Rollouts live in sessions/YYYY/MM/DD by local start date; subagents of this executor start after binding.
const metas=new Map();
function rollouts(binding,now=Date.now()){
  const files=[],from=new Date((Date.parse(binding.createdAt)||now)-24*3600*1000);from.setHours(0,0,0,0);
  const first='rollout-'+[from.getFullYear(),String(from.getMonth()+1).padStart(2,'0'),String(from.getDate()).padStart(2,'0')].join('-');
  for(const day=new Date(from);day.getTime()<=now;day.setDate(day.getDate()+1)){
    const dir=path.join(sessionsRoot(),String(day.getFullYear()),String(day.getMonth()+1).padStart(2,'0'),String(day.getDate()).padStart(2,'0'));
    try{for(const name of fs.readdirSync(dir))if(name.endsWith('.jsonl'))files.push(path.join(dir,name));}catch{}
  }
  // Archived rollouts keep their local start time in the name, so the same window applies.
  return files.concat(archivedFiles(name=>name.slice(0,first.length)>=first));
}
// Older or isolated installations may lack the App index. Read only matching session headers, never work output.
function workerPaths(binding, ids){
  const found=new Map();
  for(const file of rollouts(binding)){
    const id=path.basename(file).match(/-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})(?:_[a-f0-9-]+)?\.jsonl$/i)?.[1];
    if(!ids.has(id)||found.has(id))continue;
    try{
      const row=JSON.parse(firstLine(file)),meta=row.payload;
      if(row.type==='session_meta'&&meta.id===id&&meta.thread_source==='subagent'&&
         [meta.parent_thread_id,meta.session_id].includes(binding.executorId)&&meta.agent_path?.startsWith('/root/'))
        found.set(id,meta.agent_path);
    }catch{}
  }
  return found;
}
function agentRuns(binding){
  const runs=new Map();
  for(const file of rollouts(binding)){
    let meta=metas.get(file);
    if(meta===undefined){try{const row=JSON.parse(firstLine(file));meta=row.type==='session_meta'?row.payload:null;}catch{meta=null;}metas.set(file,meta);}
    if(meta?.thread_source!=='subagent'||![meta.session_id,meta.parent_thread_id].includes(binding.executorId))continue;
    // A rollout read just before archiving can still be cached under its old path; the file written last wins.
    try{const run=agentRun(file,meta),seen=runs.get(run.id);if(!seen||(run.lastAt||0)>=(seen.lastAt||0))runs.set(run.id,run);}catch{}
  }
  return [...runs.values()];
}
// A finished run shorter than a minute is a launch failure or a one-line answer, not a speed sample.
function speed(runs){
  const models={};
  for(const run of runs.filter(item=>item.done&&item.model&&item.seconds>=60&&item.outputTokens>0))(models[run.model]||=[]).push(run);
  const result={};
  for(const [model,items] of Object.entries(models))if(items.length>=MIN_SAMPLES)
    result[model]={tokensPerSecond:round(median(items.map(item=>item.outputTokens/item.seconds))),outputTokens:Math.round(median(items.map(item=>item.outputTokens))),samples:items.length,source:'this run'};
  return result;
}
function rate(model,measured){
  if(measured[model])return measured[model];
  const known=DEFAULTS[model]||FALLBACK;
  return {...known,samples:0,source:DEFAULTS[model]?'default for '+model:'default (gpt-6.1-sol) for unmeasured '+(model||'model')};
}
function baseline({model,estimatedOutputTokens,toolMinutes=0},measured){
  const known=rate(model,measured);
  const tokens=Number.isFinite(estimatedOutputTokens)&&estimatedOutputTokens>0?estimatedOutputTokens:known.outputTokens;
  const minutes=round(tokens/known.tokensPerSecond/60+(Number(toolMinutes)||0));
  return {model:model||null,estimatedOutputTokens:tokens,tokensPerSecond:known.tokensPerSecond,toolMinutes:Number(toolMinutes)||0,minutes,
    basis:`${tokens} output tokens ÷ ${known.tokensPerSecond} tokens/s (${known.source}, ${known.samples} samples)`+(toolMinutes?` + ${toolMinutes} min measured tool time`:'')};
}
// A Codex subagent is named by its agent path (/root/name) or its thread ID; anything else is a process package.
function agentRef(handle){
  const value=/^agent:(.+)$/.exec(handle||'')?.[1]||handle||'';
  return value.startsWith('/root/')||/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(value)?value:null;
}
// The executor's own main-line package (handle "main", e.g. real-event checks in the one platform browser) is not a
// test process: its work is the executor's own tool calls. Its activity is the later of its evidence files and the
// executor's last real work in its own rollout (polling excluded), and it never counts as a stalled process; a main
// line that really stops is the idle-with-work check's job. 2026-10-16 GDB: main kept driving the browser while its
// evidence list lagged, and 6 process_stalled wakes in 7 hours read only evidence file mtimes.
const mainLine=handle=>handle==='main';
// A process package (tests, product runs) shows activity through its evidence files, such as its log.
function evidenceActivity(item){
  let latest=0;
  for(const file of item.evidence||[])try{if(path.isAbsolute(file))latest=Math.max(latest,fs.statSync(file).mtimeMs);}catch{}
  return latest||null;
}
// A process package started through the task's resource ledger (resources/<id>.log beside resources.json) can
// be checked for life: a drill waiting on a lease writes nothing for half an hour but is not stalled.
function processAlive(item){
  const id=/^resource:(.+)$/.exec(item.handle||'')?.[1];
  if(!id)return null;
  for(const file of item.evidence||[]){
    if(!path.isAbsolute(file)||path.basename(path.dirname(file))!=='resources')continue;
    try{
      const entry=(JSON.parse(fs.readFileSync(path.join(path.dirname(path.dirname(file)),'resources.json'),'utf8')).resources||[]).find(value=>value.id===id);
      if(!entry?.pgid)continue;
      try{process.kill(-entry.pgid,0);return true;}catch(error){return error.code==='EPERM';}
    }catch{}
  }
  return null;
}
// Minutes the machine slept inside a window: a closed lid stops every package, so it is not lateness.
// Sleep can be observed by both the monotonic clock and the kernel. Count only their union.
// Tool latency is also wall time, so concurrent calls are counted once. A missing result is not a zero.
function covered(intervals,from,to){
  let cursor=from,total=0;
  for(const [start,end] of intervals.filter(([a,b])=>b>a).sort(([a],[b])=>a-b)){
    const right=Math.min(to,end);
    total+=Math.max(0,right-Math.max(start,cursor));
    cursor=Math.max(cursor,right);
  }
  return total;
}
function sleptWithin(sleeps,from,to){
  return covered((sleeps||[]).map(item=>[Date.parse(item?.from),Date.parse(item?.to)]),from,to);
}
function toolTime(item,id,at,result){
  if(!id||!Number.isFinite(at))return;
  const calls=item.calls??=new Map();
  if(!result){if(!calls.has(id))calls.set(id,at);return;}
  if(calls.has(id)&&at>=calls.get(id)){
    (item.tools??=[]).push([calls.get(id),at]);calls.delete(id);
  }
}
function timing(run,declared,startedAt,now){
  const intervals=run?.tools?.filter(([a,b])=>startedAt&&b>=startedAt&&a<=now);
  return {estimatedOutputTokens:declared?.estimatedOutputTokens??null,estimatedToolMinutes:declared?.toolMinutes??null,
    observedToolMs:intervals?.length?covered(intervals,startedAt,now):null,unresolvedTools:run?.calls?.size??null};
}
// In-flight packages against their baselines. An agent package is recomputed from its own rollout; a process
// package can only carry the executor's measured baseline. Elapsed time excludes machine sleep, and an agent
// whose rollout already completed its turn is finished (the snapshot is stale), not overdue.
function inFlight(binding,snapshot,now=Date.now(),sleeps=[],mainWorkAt=null){
  const runs=agentRuns(binding),measured=speed(runs),latest=new Map();
  for(const run of runs)for(const key of [run.id,run.path])if(key&&(!latest.has(key)||latest.get(key).startedAt<run.startedAt))latest.set(key,run);
  const packages=(snapshot?.packages?.inFlight||[]).map(item=>{
    const ref=agentRef(item.handle),main=!ref&&mainLine(item.handle),run=ref?latest.get(ref):null,declared=item.baseline||null;
    const startedAt=Date.parse(declared?.startedAt)||run?.startedAt||null;
    const own=run?baseline({model:run.model||declared?.model,estimatedOutputTokens:declared?.estimatedOutputTokens,toolMinutes:declared?.toolMinutes},measured):null;
    const minutes=declared?.minutes||own?.minutes||null,process=!ref&&!main;
    const activity=main?Math.max(evidenceActivity(item)||0,Number(mainWorkAt)||0)||null:process?evidenceActivity(item):run?.lastAt;
    const finished=Boolean(run?.done),alive=process?processAlive(item):null;
    const slept=startedAt?sleptWithin(sleeps,startedAt,now):0;
    const elapsed=startedAt?round((now-startedAt-slept)/60000):null;
    const mismatch=Boolean(declared?.minutes&&own?.minutes&&Math.abs(declared.minutes-own.minutes)/own.minutes>0.5);
    return {id:item.id,handle:item.handle,startedAt:startedAt?new Date(startedAt).toISOString():null,elapsedMinutes:elapsed,
      baselineMinutes:minutes,ratio:minutes&&elapsed!==null&&!finished?round(elapsed/minutes):null,executorBaselineMinutes:declared?.minutes??null,
      supervisorBaselineMinutes:own?.minutes??null,mismatch,outputTokens:run?.outputTokens??null,...timing(run,declared,startedAt,now),
      lastActivityAt:activity?new Date(activity).toISOString():null,process,main,alive,finished,sleptMinutes:round(slept/60000),baselineMissing:!minutes&&!finished};
  });
  // A live process counts as activity even while it writes nothing; so does the main line's own work.
  const processActivityAt=Math.max(0,...packages.filter(item=>(item.process||item.main)&&(item.lastActivityAt||item.alive)).map(item=>item.alive?now:Date.parse(item.lastActivityAt)))||null;
  const subagentActivityAt=Math.max(0,...runs.map(run=>run.lastAt||0))||null;
  return {speed:measured,packages,processActivityAt,subagentActivityAt};
}
// Real test resources (a host's diagnosis slots, test identities) the snapshot declares: capacity.resources
// [{key,slots}] and per-package uses [{key,units}]. Free slots while work that could start now needs the same resource
// mean the run could go faster (2026-10-07: the GDB host ran 2 of its 4 diagnosis slots while tests waited).
// waiting lists only that work: a ready package the dispatch audit would call eligible (independent, safe, every
// dependency completed, no exclusive resource held in flight) or one blocked only by a resource conflict, whose units
// fit the free slots of every resource it uses. Work with open dependencies or needing more slots than are free is not
// underuse (2026-10-14/15 IA: 19 resource wakes, 15 ended in observe, mostly for exactly those two reasons).
function resourceUse(snapshot){
  const declared=snapshot?.capacity?.resources;
  if(!Array.isArray(declared))return [];
  const {resourceKey,conflictWith}=require('./work-package.cjs');
  const packages=snapshot.packages||{},uses=(item,key)=>(item.uses||[]).filter(use=>use&&resourceKey(use.key)===resourceKey(key));
  const units=(item,key)=>uses(item,key).reduce((total,use)=>total+(Number(use.units)||1),0);
  const resources=declared.filter(item=>item&&item.key&&Number(item.slots)>0).map(({key,slots})=>{
    const used=(packages.inFlight||[]).reduce((sum,item)=>sum+units(item,key),0);
    return {key,slots:Number(slots),used,free:Number(slots)-used};
  });
  const completed=new Set((packages.completed||[]).map(item=>item.id));
  const startable=item=>(item.dependencies||[]).every(id=>completed.has(id))&&!conflictWith(item,packages.inFlight||[],resources);
  const candidates=[...(packages.ready||[]).filter(item=>item.independent&&item.safe),...(packages.blocked||[]).filter(item=>item.kind==='resource_conflict')].filter(startable);
  return resources.map(item=>({...item,waiting:candidates.filter(candidate=>uses(candidate,item.key).length).map(candidate=>candidate.id)}));
}
// A release ends this occurrence. Do not forget it on a transient missing snapshot.
function resourceNotices(snapshot,announced,once){
  if(!snapshot?.packages)return [];
  const keys=new Set(),{resourceKey}=require('./work-package.cjs');
  const due=resourceUse(snapshot).filter(item=>{
    if(!(item.free>0&&item.waiting.length))return false;
    const key='resource:'+JSON.stringify([resourceKey(item.key),[...item.waiting].sort()]);
    keys.add(key);
    return once(key);
  });
  for(const key of Object.keys(announced))if(key.startsWith('resource:')&&!keys.has(key))delete announced[key];
  return due;
}
module.exports={IMAGE_BUILD,imageCommand,commandsOf,writeCommand,productionWrite,DEFAULTS,sessionsRoot,sessionFile,sessionFiles,markerIn,agentRuns,workerPaths,speed,rate,baseline,inFlight,sleptWithin,resourceUse,resourceNotices};
if(require.main===module){
  const [command,runArg,...rest]=process.argv.slice(2);
  try{
    if(!['status','estimate'].includes(command)||!path.isAbsolute(runArg||''))throw Error('Usage: pace.cjs status ABSOLUTE_RUN | pace.cjs estimate ABSOLUTE_RUN --model MODEL [--tokens N] [--tool-minutes M]');
    const run=path.resolve(runArg),binding=JSON.parse(fs.readFileSync(path.join(run,'binding.json'),'utf8'));
    const option=name=>{const index=rest.indexOf('--'+name);return index>=0?rest[index+1]:undefined;};
    if(command==='estimate'){
      const value=baseline({model:option('model'),estimatedOutputTokens:Number(option('tokens')),toolMinutes:Number(option('tool-minutes')||0)},speed(agentRuns(binding)));
      console.log(JSON.stringify({...value,startedAt:new Date().toISOString()}));
    }else{
      let snapshot=null,state={};try{snapshot=JSON.parse(fs.readFileSync(path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json'),'utf8'));}catch{}
      try{state=JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json'),'utf8'))||{};}catch{}
      console.log(JSON.stringify(inFlight(binding,snapshot,Date.now(),state.sleeps||[],state.lastExecutorWorkAt)));
    }
  }catch(error){console.error(error.message);process.exitCode=1;}
}
