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
// which pauses the watcher owns. Being unpaused does not grant a weekly exemption.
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
function loadStops(file,{strict=false}={}){
  try{
    const value=JSON.parse(fs.readFileSync(file,'utf8'));
    if(value?.accounts&&typeof value.accounts==='object'&&!Array.isArray(value.accounts))return value;
    if(strict)throw new Error('共用帳戶暫停紀錄格式錯誤');
  }catch(error){if(strict&&error.code!=='ENOENT')throw error;}
  return {accounts:{}};
}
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
    if(entry?.state==='paused'&&account.paused){
      if(!shared(account)||weekly!==null&&(line===null||weekly<line))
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
function executeJson(bin,args,timeout){
  return new Promise((resolve,reject)=>execFile(bin,args,{encoding:'utf8',timeout,maxBuffer:4*1024*1024},(error,out)=>{
    if(error){reject(new Error(error.killed?'OpenCodex 額度檢查逾時':'OpenCodex 額度指令未完成'));return;}
    try{resolve(JSON.parse(out));}catch{reject(new Error('OpenCodex 額度指令沒有回傳有效資料'));}
  }));
}
async function runSharedCycle(run,interval=0){
  if(!activeRun(run))return {skipped:true};
  const bin=process.env.OPENCODEX_OCX_BIN||'ocx';
  const location=path.isAbsolute(bin)?bin:await new Promise((resolve,reject)=>execFile('/usr/bin/which',[bin],{encoding:'utf8',timeout:2000},
    (error,out)=>error?reject(new Error('找不到 OpenCodex 指令')):resolve(out.trim())));
  const packageRoot=path.resolve(fs.realpathSync(location),'../..');
  const packagedBun=path.join(packageRoot,'node_modules','bun','bin','bun.exe');
  return executeJson(fs.existsSync(packagedBun)?packagedBun:'bun',
    [path.join(__dirname,'shared-quota-bridge.ts'),packageRoot,stopsFile(run),String(interval),run,String(process.pid)],240000);
}
async function sharedCycle(file,interval,probe,active,revision=()=>undefined,requestedAt=Infinity,
  {inventory=()=>read(),pauseState}={}){
  if(!active())return {skipped:true};
  const ledger=loadStops(file,{strict:true}),now=Date.now();
  const cadence=ledger.lastCycleRetry?Math.min(interval,RETRY_MS):interval;
  if(ledger.lastCycleAt>=requestedAt||cadence&&now-(ledger.lastCycleAt||0)<cadence)
    return {skipped:true,retry:Boolean(ledger.lastCycleRetry)};
  const actions=[],persist=()=>saveStops(file,ledger);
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
      const snapshot=pauseState?.(account)??{paused:account.paused,revision:revision(account),threshold:setLine(account)};
      const owned=entry?.state==='paused'&&(entry.revision===undefined||entry.revision===snapshot.revision);
      const managed=shared(account)&&snapshot.threshold!==null;
      if(snapshot.paused&&(!owned||snapshot.details)){
        if(entry){delete ledger.accounts[key];persist();}
        continue;
      }
      if(!managed&&!owned){
        if(entry){delete ledger.accounts[key];persist();}
        continue;
      }
      if(snapshot.paused){
        const current=pauseState?.(account)??snapshot;
        if(!current.paused||current.revision!==snapshot.revision||current.details)continue;
        const result=await ocx(['account','resume',provider,id]);
        const after=pauseState?.(account);
        if(result.error||after?.paused){
          actions.push({type:'resume',id,provider,label,error:result.error||'OpenCodex 恢復未生效'});
          if(!after||after.paused)continue;
        }else actions.push({type:'resume',id,provider,label});
      }
      if(!managed){
        delete ledger.accounts[key];persist();
        if(row)row.paused=false;
        continue;
      }
      // OpenCodex can now renew the account and supply a fresh account-bound
      // reading. Complete the decision even if the run stops while awaiting it.
      account.paused=false;
      const opened=pauseState?.(account)??{...snapshot,paused:false};
      let checked;
      try{if(!opened.paused&&active())checked=await probe(account);}catch{/* treat as unavailable */}
      const current=pauseState?.(account)??opened;
      const threshold=current.threshold,q=checked?.quota??null,at=Date.now(),resetAt=millis(q?.weeklyResetAt);
      if(current.paused||current.revision!==opened.revision){
        if(entry){delete ledger.accounts[key];persist();}
        if(row){row.paused=current.paused;row.quota=null;row.autoSwitchThresholdOverride=threshold;}
        continue;
      }
      const valid=active()&&fresh(q?.weeklyPercent,resetAt,at);
      const line=stopLine({...account,quota:q,autoSwitchThresholdOverride:threshold},at);
      const weeklyUsed=valid?q.weeklyPercent:null;
      const stop=threshold!==null&&(!valid||weeklyUsed>=line);
      const result=stop?await ocx(['account','pause',provider,id]):{};
      const final=pauseState?.(account);
      const paused=final?.paused??(stop&&!result.error);
      if(stop){
        const error=result.error||(!paused?'OpenCodex 暫停未生效':undefined);
        actions.push({type:'pause',id,provider,label,line,weekly:weeklyUsed,error});
      }
      if(row){row.quota=valid?q:null;row.paused=paused;row.autoSwitchThresholdOverride=threshold;}
      if(threshold===null){
        delete ledger.accounts[key];
      }else{
        ledger.accounts[key]={state:paused?'paused':'managed',provider,label,line,weeklyUsed,
          resetAt:valid?resetAt:entry?.resetAt,readAt:at,
          ...(paused?{pausedAt:at,revision:final?.revision??revision(account)}:{})};
        if(!valid){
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
  return {reading,ledger,actions,retry};
}
function pausedAccounts(ledger){
  return Object.values(ledger.accounts).filter(entry=>entry.state==='paused')
    .map(({label,line,resetAt,weeklyUsed,readAt,failure,previous})=>
      failure?{label,line,failure,previous}:{label,line,resetAt,weeklyUsed,readAt});
}
function describePause(entry){
  const {label,line,weeklyUsed,failure,previous}=entry;
  const reasons={
    credential_refresh_failed:'恢復後未能續期或取得有效憑證',
    reauth_required:'OpenCodex 標示憑證需要重新登入',
    usage_unavailable:'這輪未取得有效週額度',
  };
  const old=previous?.at?new Date(previous.at).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'時間未記錄';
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
// reserve does not apply (the same rule notify.cjs uses for phone pushes).
function temporary(run){
  const real=file=>{try{return fs.realpathSync(file);}catch{return require('node:path').resolve(file);}};
  const tmp=real(process.env.LONG_TASK_TEMP_ROOT||require('node:os').tmpdir()),at=real(run);
  return at===tmp||at.startsWith(tmp+require('node:path').sep);
}
module.exports={fresh,millis,setLine,stopLine,shared,planStops,applyStops,stopsFile,loadStops,saveStops,stoppedIds,
  pausedAccounts,describePause,read,temporary,activeRun,runSharedCycle,sharedCycle,READ_EVERY_MS,RETRY_MS};
