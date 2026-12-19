// Shared account quota protection. Both watcher entry points use the same policy and ledger.
const fs=require('node:fs');
const path=require('node:path');
const {execFile}=require('node:child_process');
const READ_EVERY_MS=30*60_000, RETRY_MS=2*60_000;
function fresh(value,reset,now){return Number.isFinite(value)&&value>=0&&value<=100&&Number.isFinite(reset)&&reset>now;}
// OpenCodex reports OpenAI resets in seconds and Anthropic resets in milliseconds.
const millis=at=>Number.isFinite(at)&&at<1e12?at*1000:at;
function setLine(account){
  const line=account?.autoSwitchThresholdOverride;
  return Number.isFinite(line)&&line>0&&line<=100?line:null;
}
// Release one third of the reserved share at 72 hours, another at 48,
// and the rest at 24. Read the current manual setting on every check.
const DAY_MS=24*3600*1000;
function stopLine(account,now){
  const line=setLine(account),left=millis(account?.quota?.weeklyResetAt)-now;
  if(line===null||!shared(account)||!(left>0&&left<=3*DAY_MS))return line;
  const stage=4-Math.ceil(left/DAY_MS);
  return Math.round((line+(100-line)*stage/3)*100)/100;
}
const shared=account=>/共用/.test(String(account?.label||''));
// A setting on a shared account is the long-task stop line. The ledger records
// observations, never permission to omit an account. Being unpaused does not grant a weekly exemption.
function stopsFile(run){
  if(process.env.LONG_TASK_ACCOUNT_STOPS_FILE)return process.env.LONG_TASK_ACCOUNT_STOPS_FILE;
  if(!process.env.LONG_TASK_HOME&&run&&temporary(run))return path.join(run,'claude-account-stops.json');
  return path.join(require('./notify.cjs').home(),'claude-account-stops.json');
}
// An account ID can occur in both providers. Neither may inherit the other's pause.
function accountKey(account,ledger){
  const id=account.id, qualified=account.provider+':'+id;
  if(Object.hasOwn(ledger.accounts,qualified))return qualified;
  const owner=ledger.accounts[id]?.provider;
  return owner&&owner!==account.provider?qualified:id;
}
// Every row any version writes is an object with one of these states, its provider if any, and times taken from the
// clock as it was written. resetAt and until are reset times and lie ahead by design.
const STATES=['paused','managed','released'],PROVIDERS=['anthropic','openai'];
const taipei=at=>new Date(at).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false});
// A value as written. Only a long one is cut, and the cut is marked, so a time string keeps its end (r5_measure 備註 5).
const shown=value=>{const text=String(JSON.stringify(value));return text.length>40?text.slice(0,40)+'…':text;};
// Each problem says what the field has to hold before the value found, which a long key or value may push to the end.
function timeProblem(name,at,now){
  if(at===undefined||at===null||Number.isFinite(at)&&at<=now)return undefined;
  return name+(Number.isFinite(at)?' 是 '+taipei(at)+'，晚於現在':' 要寫成毫秒數字（Date.now() 的格式），現在是 '+shown(at));
}
function rowProblem(entry,now){
  if(!entry||typeof entry!=='object'||Array.isArray(entry))return '是 '+shown(entry)+'，要是物件';
  if(!STATES.includes(entry.state))return (entry.state===undefined?'沒有 state，':'的 state ')+'要是 '+STATES.join('、')+' 其中之一'+
    (entry.state===undefined?'':'，現在是 '+shown(entry.state));
  if(entry.provider!==undefined&&!PROVIDERS.includes(entry.provider))return '的 provider 要是 '+PROVIDERS.join(' 或 ')+'，現在是 '+shown(entry.provider);
  const late=[['pausedAt',entry.pausedAt],['readAt',entry.readAt],['at',entry.at],['previous.at',entry.previous?.at]]
    .map(([name,at])=>timeProblem(name,at,now)).find(Boolean);
  return late&&'的 '+late;
}
// Every watcher on this computer shares the ledger. A missing file is an empty ledger. A file that cannot be read or
// holds no accounts object comes back as a problem with an empty ledger in its place. A row no version writes (not an
// object, an unknown state or provider, a time later than now) or a last round later than now makes the file damaged
// too: that part is left out and the sound rows are used. Either way the round still checks every shared account
// (#048), no round is skipped on a time that has not come, and the file stays as it is for someone to look at.
function readStops(file,now=Date.now()){
  const empty={accounts:{}};
  let text,value;
  try{text=fs.readFileSync(file,'utf8');}
  catch(error){return error.code==='ENOENT'?{ledger:empty}:{ledger:empty,problem:{kind:'unreadable',file,error}};}
  try{value=JSON.parse(text);}catch(error){return {ledger:empty,problem:{kind:'corrupt',file,error}};}
  if(!value?.accounts||typeof value.accounts!=='object'||Array.isArray(value.accounts))
    return {ledger:empty,problem:{kind:'corrupt',file,error:new Error('缺少 accounts 物件')}};
  const found=[];
  for(const [key,entry] of Object.entries(value.accounts)){
    const why=rowProblem(entry,now);
    if(why){found.push(key+' 這一列'+why);delete value.accounts[key];}
  }
  const cycleAt=timeProblem('lastCycleAt',value.lastCycleAt,now);
  if(cycleAt){found.push('上次複查時間 '+cycleAt);delete value.lastCycleAt;}
  if(!found.length)return {ledger:value};
  const error=new Error(found[0]+(found.length>1?'，另有 '+(found.length-1)+' 處也不對':''));
  return {ledger:value,problem:{kind:'corrupt',file,error}};
}
function loadStops(file){return readStops(file).ledger;}
function saveStops(file,value){
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const temp=file+'.'+process.pid+'.tmp';
  fs.writeFileSync(temp,JSON.stringify(value,null,2)+'\n',{mode:0o600});
  fs.renameSync(temp,file);
}
// Pure: what to do with each account of one provider given this reading and the ledger.
function planStops(data,ledger,now=Date.now(),{requireFresh=false}={}){
  const actions=[];
  for(const account of (Array.isArray(data?.accounts)?data.accounts:[])){
    if(!account||!['anthropic','openai'].includes(account.provider)||!account.id)continue;
    const entry=ledger.accounts[accountKey(account,ledger)], q=account.quota||{}, label=account.label||account.id, provider=account.provider;
    const line=shared(account)?stopLine(account,now):null, resetAt=millis(q.weeklyResetAt);
    const weekly=fresh(q.weeklyPercent,resetAt,now)?q.weeklyPercent:null;
    if(account.paused&&shared(account)){
      if(weekly!==null&&line!==null&&weekly<line)
        actions.push({type:'resume',id:account.id,provider,label,line,weekly});
      else if(requireFresh&&weekly===null)
        actions.push({type:'recheck',id:account.id,provider,label,error:'暫停帳戶未取得有效週額度，維持暫停'});
      continue;
    }
    if(!account.paused&&line!==null&&(weekly!==null?weekly>=line:requireFresh)){
      actions.push({type:'pause',id:account.id,provider,label,line,weekly,resetAt});
    }else if(entry?.state==='released'||entry?.state==='paused'){
      actions.push({type:'forget',id:account.id,provider,label});
    }
  }
  return actions;
}
// A test names the quota file; it changes OpenCodex only through a stand-in command it also names.
function ocx(args){
  if(process.env.LONG_TASK_CLAUDE_QUOTA_FILE&&!process.env.OPENCODEX_OCX_BIN)return Promise.resolve({error:'測試沒有指定 OpenCodex 指令'});
  const bin=process.env.OPENCODEX_OCX_BIN||'ocx';
  return new Promise(resolve=>execFile(bin,args,{encoding:'utf8',timeout:30000},error=>
    resolve(error?{error:String(error.message||error).split('\n')[0].slice(0,200)}:{ok:true})));
}
async function applyStops(data,ledger,now=Date.now(),{requireFresh=false,active=()=>true,persist=()=>{},resume,revision=()=>undefined}={}){
  const done=[];
  for(const action of planStops(data,ledger,now,{requireFresh})){
    if(!active())break;
    if(action.error){done.push(action);continue;}
    const account=data.accounts.find(a=>a.id===action.id&&a.provider===action.provider);
    const key=accountKey(account,ledger);
    if(action.type==='pause'||action.type==='resume'){
      const result=action.type==='resume'&&resume
        ? await resume(account,action)
        : await ocx(['account',action.type,action.provider,action.id,...(requireFresh&&action.type==='resume'?['--if-healthy']:[])]);
      if(result.error){done.push({...action,error:result.error});continue;}
      if(action.type==='pause'){
        ledger.accounts[key]={state:'paused',provider:action.provider,label:action.label,line:action.line,weeklyUsed:action.weekly,pausedAt:now,resetAt:action.resetAt,revision:revision(account)};
        account.paused=true;
      }else{
        if(requireFresh&&shared(account)&&setLine(account)!==null){
          ledger.accounts[key]={state:'managed',provider:action.provider,label:action.label,
            line:action.line,weeklyUsed:action.weekly,readAt:now,resetAt:millis(account.quota?.weeklyResetAt)};
        }else delete ledger.accounts[key];
        account.paused=false;
      }
    }else delete ledger.accounts[key];
    persist();
    done.push(action);
  }
  return done;
}
// Only an active watcher can start a cycle. Tests use their existing isolated quota fixture.
function activeRun(run){
  if(!run||temporary(run)||['STOP','PAUSED.json'].some(marker=>fs.existsSync(path.join(run,marker))))return false;
  try{
    const state=JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json'),'utf8'));
    if(['accepted','stopped','paused'].includes(state.phase))return false;
  }catch(error){if(error.code!=='ENOENT')return false;}
  return fs.existsSync(run);
}
// The bridge prints one JSON line, {"error":…} when it fails. Whatever stopped it, the supervisor reads why.
function executeJson(bin,args,timeout){
  return new Promise((resolve,reject)=>execFile(bin,args,{encoding:'utf8',timeout,maxBuffer:4*1024*1024},(error,out,err)=>{
    let value;try{value=JSON.parse(String(out||'').trim().split('\n').pop());}catch{/* explained below */}
    if(!error&&value&&typeof value==='object'&&!value.error){resolve(value);return;}
    const why=error?.killed?'OpenCodex 額度檢查逾時（超過 '+Math.round(timeout/60000)+' 分鐘）':error?.code==='ENOENT'?'找不到 '+bin:
      value?.error||String(err||'').split('\n').map(line=>line.trim()).find(line=>/error/i.test(line))?.slice(0,200)||
      (error?'OpenCodex 額度指令未完成':'OpenCodex 額度指令沒有回傳有效資料');
    reject(new Error('共用帳號複查沒有跑完：'+why));
  }));
}
async function runSharedCycle(run,interval=0){
  if(!activeRun(run))return {skipped:true};
  const bin=process.env.OPENCODEX_OCX_BIN||'ocx';
  const location=path.isAbsolute(bin)?bin:await new Promise(resolve=>execFile('/usr/bin/which',[bin],{encoding:'utf8',timeout:2000},
    (error,out)=>resolve(error?'':out.trim())));
  let found='';try{found=fs.realpathSync(location);}catch{/* not installed */}
  if(!found)throw new Error('共用帳號複查沒有跑完：找不到 OpenCodex 指令 '+bin);
  const packageRoot=path.resolve(found,'../..');
  const packagedBun=path.join(packageRoot,'node_modules','bun','bin','bun.exe');
  return executeJson(fs.existsSync(packagedBun)?packagedBun:'bun',
    [path.join(__dirname,'shared-quota-bridge.ts'),packageRoot,stopsFile(run),String(interval),run,String(process.pid)],240000);
}
// One sentence for the supervisor: which file, what went wrong, that the round still ran, and what to do about it.
const LEDGER_TROUBLE={
  lock:['的互斥鎖','建不起來','這一輪沒有上鎖，也不寫紀錄','請檢查這個資料夾的權限與磁碟空間'],
  unreadable:['','讀不到','原檔沒有動','請檢查這個檔的權限'],
  corrupt:['','格式損壞','原檔保留，沒有覆寫','請移走或修好這個檔，移走後下一輪會重建紀錄'],
  write:['','寫不進去','這一輪的紀錄沒有存完整','請檢查這個檔所在資料夾的權限與磁碟空間，下一輪會再寫'],
};
function ledgerText({kind,file,error},count){
  const [of,what,kept,todo]=LEDGER_TROUBLE[kind];
  const code=[error?.cause?.code,error?.code].find(value=>/^E[A-Z]+$/.test(String(value)));
  const why=code||String(error?.message||error).split('\n')[0].slice(0,120);
  return '共用帳號暫停紀錄'+of+' '+file+' '+what+'（'+why+'），'+kept+'。已照這一輪讀到的額度查完 '+count+' 個共用帳號並照常暫停或恢復。'+todo;
}
// What the supervisor must hear from one round: a ledger problem as written, and each pause or resume that failed.
function actionProblems(actions){
  return (Array.isArray(actions)?actions:[]).filter(action=>action?.error&&action.type!=='recheck')
    .map(action=>action.type==='ledger'?action.error:action.label+(action.type==='pause'?' 暫停':' 恢復')+'失敗：'+action.error);
}
async function sharedCycle(file,interval,probe,active,revision=()=>undefined,requestedAt=Infinity,
  {inventory=()=>read(),pauseState,inRotation,lockError}={}){
  if(!active())return {skipped:true};
  const now=Date.now(),stored=readStops(file,now),ledger=stored.ledger;
  const cadence=ledger.lastCycleRetry?Math.min(interval,RETRY_MS):interval;
  if(ledger.lastCycleAt>=requestedAt||cadence&&now-(ledger.lastCycleAt||0)<cadence)
    return {skipped:true,retry:Boolean(ledger.lastCycleRetry)};
  // A ledger that cannot be locked, read or written does not stop the round (#048): every shared account is still
  // checked and paused or resumed on this round's reading. Nothing is written over a damaged file, and after a failed
  // write the rest of the round writes nothing. The round then rejects with its result attached as cycle.
  const problems=[lockError&&{kind:'lock',file:file+'.lock',error:lockError},stored.problem].filter(Boolean);
  const actions=[],persist=()=>{
    if(problems.length)return;
    try{saveStops(file,ledger);}catch(error){problems.push({kind:'write',file,error});}
  };
  let sharedCount=0;
  // Older versions wrote the temporary value into OpenCodex. It may now be
  // a deliberate manual setting. Only the live setting has authority.
  delete ledger.thresholds;
  const roster=await inventory();
  const reading=await read();
  for(const data of new Set([roster.anthropic,roster.openai])){
    for(const account of data?.accounts||[]){
      if(!active())return {skipped:true};
      const {id,provider,label}=account,key=accountKey(account,ledger),entry=ledger.accounts[key];
      const row=reading[provider]?.accounts?.find(other=>other.id===id&&other.provider===provider);
      const cached=row?.quota;
      if(!shared(account)){
        if(entry){delete ledger.accounts[key];persist();}
        continue;
      }
      sharedCount++;
      // The ledger can lag a successful pause or be missing altogether. Always
      // probe the live slot, and never clear a pause to obtain a reading.
      const status=async()=>{
        if(pauseState)return pauseState(account);
        const slot=(await inventory())[provider]?.accounts?.find(a=>a.id===id&&a.provider===provider);
        return slot&&{paused:!!slot.paused,revision:revision(slot),threshold:setLine(slot),shared:shared(slot)};
      };
      const before=await status();
      let checked;
      try{if(before&&active())checked=await probe({...account,paused:before.paused});}catch{/* unavailable */}
      const current=await status();
      if(!active())return {skipped:true};
      if(!before||!current||current.shared===false||current.paused!==before.paused||current.revision!==before.revision){
        if(row){row.paused=current?.paused??true;row.quota=null;}
        actions.push({type:'recheck',id,provider,label,error:'查詢期間帳號變更，下一輪重查'});
        continue;
      }
      const threshold=current.threshold,q=checked?.quota,at=Date.now(),resetAt=millis(q?.weeklyResetAt);
      const valid=fresh(q?.weeklyPercent,resetAt,at);
      const line=stopLine({...account,quota:q,autoSwitchThresholdOverride:threshold},at);
      const weeklyUsed=valid?q.weeklyPercent:null;
      const stop=line===null?current.paused:!valid||weeklyUsed>=line;
      let final=current;
      if(stop!==current.paused){
        const type=stop?'pause':'resume';
        const result=await ocx(['account',type,provider,id]);
        final=await status();
        const effective=final?.paused===stop&&(stop||!inRotation||await inRotation(account));
        const error=result.error||(!effective?'OpenCodex '+(stop?'暫停':'恢復輪換')+'未生效':undefined);
        actions.push({type,id,provider,label,line,weekly:weeklyUsed,error});
      }
      const paused=final?.paused??current.paused;
      if(row){row.quota=valid?q:null;row.paused=paused;row.autoSwitchThresholdOverride=threshold;}
      if(threshold===null&&!paused){
        delete ledger.accounts[key];
      }else{
        ledger.accounts[key]={state:paused?'paused':'managed',provider,label,line,weeklyUsed,
          resetAt:valid?resetAt:entry?.resetAt,readAt:at,
          ...(paused?{pausedAt:at,revision:final?.revision??revision(account)}:{})};
        if(valid&&line===null){
          ledger.accounts[key].failure='threshold_unavailable';
          actions.push({type:'recheck',id,provider,label,weekly:weeklyUsed,error:'缺有效停用線，保留暫停'});
        }else if(!valid){
          const last=Number.isFinite(entry?.weeklyUsed)?{weeklyUsed:entry.weeklyUsed,at:entry.readAt}:entry?.previous;
          const cachedAt=millis(cached?.updatedAt);
          const previous=Number.isFinite(cached?.weeklyPercent)&&(cachedAt||0)>=(last?.at||0)
            ?{weeklyUsed:cached.weeklyPercent,at:cachedAt}:last;
          Object.assign(ledger.accounts[key],{failure:checked?.failure??'usage_unavailable',previous});
          actions.push({type:'recheck',id,provider,label,error:'未取得有效週額度，要求維持暫停'});
        }
      }
      persist();
    }
  }
  const retry=Boolean(reading.anthropic?.error||reading.openai?.error||actions.some(a=>a.error));
  if(active()){
    ledger.lastCycleAt=Date.now();
    ledger.lastCycleRetry=retry;
    persist();
  }
  if(!problems.length)return {reading,ledger,actions,retry};
  const error=problems.map(problem=>ledgerText(problem,sharedCount)).join('。');
  actions.push({type:'ledger',label:'共用帳號暫停紀錄',file,error});
  throw Object.assign(new Error(error),{cycle:{reading,ledger,actions,retry}});
}
function pausedAccounts(ledger){
  return Object.values(ledger.accounts).filter(entry=>entry.state==='paused')
    .map(({label,line,resetAt,weeklyUsed,readAt,failure,previous})=>
      failure?{label,line,failure,previous}:{label,line,resetAt,weeklyUsed,readAt});
}
function describePause(entry){
  const {label,line,weeklyUsed,failure,previous}=entry;
  const reasons={
    threshold_unavailable:'本輪沒有有效停用線',
    credential_refresh_failed:'未能取得有效憑證',
    credential_expired:'憑證已到期，暫停中無法續期',
    pause_not_remote_clearable:'帳戶另有權限或組織限制',
    reauth_required:'OpenCodex 標示憑證需要重新登入',
    usage_unavailable:'這輪未取得有效週額度',
  };
  const old=previous?.at?taipei(previous.at):'時間未記錄';
  const cached=Number.isFinite(previous?.weeklyUsed)?'，上次週用量 '+previous.weeklyUsed+'%（'+old+'，僅供參考）':'';
  const limit=Number.isFinite(line)?'，週用量停用線 '+line+'%':'';
  if(failure)return label+' 是共用帳號，'+(reasons[failure]||reasons.usage_unavailable)+cached+'，維持暫停';
  const cause=Number.isFinite(weeklyUsed)&&weeklyUsed>=line?'，本輪週用量 '+weeklyUsed+'% 已達停用線':'';
  return label+' 是共用帳號'+limit+cause+'，目前暫停，下一次額度讀取時重判';
}
function stoppedIds(ledger){
  const stopped=new Set();
  for(const [key,entry] of Object.entries(ledger.accounts)){
    if(entry.state==='paused')stopped.add(entry.provider&&!key.startsWith(entry.provider+':')?entry.provider+':'+key:key);
  }
  return stopped;
}
// A test or an isolated run names a JSON file holding every provider's accounts; otherwise ask the OpenCodex command
// line once per provider. Every read refreshes the subscription quota before it is counted (Jay 2026-11-25「只要是月訂閱類
// 的帳號，不分平台，一率都是先點選重新整理額度後再計算」); the API keys have no quota to read.
async function read(){
  const file=process.env.LONG_TASK_CLAUDE_QUOTA_FILE;
  if(file){
    let data;try{data=JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){data={error:String(error.message||error)};}
    return {anthropic:data,openai:data};
  }
  const [anthropic,openai]=await Promise.all([list('anthropic'),list('openai')]);
  return {anthropic,openai};
}
function list(provider){
  const bin=process.env.OPENCODEX_OCX_BIN||'ocx';
  return new Promise(resolve=>execFile(bin,['account','list',provider,'--quota','--refresh','--json'],
    {encoding:'utf8',timeout:30000,maxBuffer:4*1024*1024},(error,stdout)=>{
      if(error)return resolve({error:String(error.message||error).split('\n')[0].slice(0,200)});
      try{resolve(JSON.parse(stdout));}catch(caught){resolve({error:'unreadable ocx output: '+String(caught.message).slice(0,120)});}
    }));
}
// A run under the system temp directory is a test: without a named file it never asks the real OpenCodex and the
// reserve does not apply. notify.cjs holds the rule it uses for phone pushes.
function temporary(run){return require('./notify.cjs').temporary(run);}
module.exports={fresh,millis,setLine,stopLine,shared,planStops,applyStops,stopsFile,readStops,loadStops,saveStops,stoppedIds,
  pausedAccounts,describePause,actionProblems,read,temporary,activeRun,runSharedCycle,sharedCycle,READ_EVERY_MS,RETRY_MS};
