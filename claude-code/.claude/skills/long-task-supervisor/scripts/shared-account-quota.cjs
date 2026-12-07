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
// A shared account spends its week out (Jay 2026-12-02「停用線應該要跟重置日做彈性移動 ... 剩下三天還很多，就應該要釋放」,
// 「應該是依照初始的上限定義幅度，最終就是要花完」): from three days before its weekly reset its line rises evenly from the
// line Jay set to 100 at the reset. The line is the only place the pause, the resume and the ladder read, so a paused
// account resumes on the reading after its rising line passes its use. Jay's own accounts keep the line he set.
const RELEASE_MS=3*24*3600*1000;
function stopLine(account,now){
  const line=setLine(account),left=millis(account?.quota?.weeklyResetAt)-now;
  if(line===null||!shared(account)||!(left>0&&left<RELEASE_MS))return line;
  return Math.round((line+(100-line)*(1-left/RELEASE_MS))*10)/10;
}
const shared=account=>/共用/.test(String(account?.label||''));
// A setting on a shared account is the long-task stop line. The ledger records
// which pauses the watcher owns. Being unpaused does not grant a weekly exemption.
function stopsFile(run){
  if(process.env.LONG_TASK_ACCOUNT_STOPS_FILE)return process.env.LONG_TASK_ACCOUNT_STOPS_FILE;
  if(!process.env.LONG_TASK_HOME&&run&&temporary(run))return path.join(run,'claude-account-stops.json');
  return path.join(require('./notify.cjs').home(),'claude-account-stops.json');
}
// OpenCodex owns the effective setting. Keep the user setting separate when displaying or
// recalculating the ladder, even if this read could not obtain the shared management lock.
// The two providers can use the same id. Keep existing keys when they have one owner,
// and use a provider-qualified key for a second owner; neither may inherit the other's pause.
function accountKey(account,ledger){
  const id=account.id, qualified=account.provider+':'+id;
  if(Object.hasOwn(ledger.accounts,qualified)||Object.hasOwn(ledger.thresholds||{},qualified))return qualified;
  const owner=ledger.accounts[id]?.provider||ledger.thresholds?.[id]?.provider;
  return owner&&owner!==account.provider?qualified:id;
}
function originalLine(account,ledger){
  const seen=setLine(account),tracked=ledger.thresholds?.[accountKey(account,ledger)];
  return tracked&&(seen===tracked.applied||seen===tracked.pending)?tracked.base:seen;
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
        if(requireFresh&&shared(account)&&setLine(account)!==null)ledger.accounts[key]={state:'managed',provider:action.provider,label:action.label};
        else delete ledger.accounts[key];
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
  ledger.thresholds??={};
  async function setEffective(account,observed,base,desired){
    if(desired===observed)return {ok:true};
    if(!active())return {error:'長任務已暫停或結束'};
    const id=account.id,key=accountKey(account,ledger);
    try{
      const bin=process.env.OPENCODEX_OCX_BIN||'ocx';
      const status=await executeJson(bin,['account','auto-switch',account.provider,'status','--account',id,'--json'],30000);
      if(status.autoSwitchThresholdOverride!==observed)throw new Error('帳戶門檻已由其他操作變更，本輪略過');
      if(!active())throw new Error('長任務已暫停或結束');
      // Only claim a pending write after confirming the existing value; persist before
      // dispatch so a killed watcher can recognize its own override on the next cycle.
      ledger.thresholds[key]={provider:account.provider,base,applied:observed,pending:desired};
      persist();
      const reply=await executeJson(bin,[
        'account','auto-switch',account.provider,'threshold',String(desired),'--account',id,'--json'],30000);
      if(reply.autoSwitchThresholdOverride!==desired)throw new Error('OpenCodex 門檻讀回不符');
      if(desired===base)delete ledger.thresholds[key];
      else ledger.thresholds[key]={provider:account.provider,base,applied:desired};
      persist();
      return {ok:true};
    }catch(error){return {error:error.message};}
  }
  // Read roster and pause identity locally first. A quota refresh is allowed
  // only after the accounts governed by the shared stop line are out of rotation.
  const roster=await inventory(),held=new Map(),pauseFailed=new Set();
  const checked=new Set();
  const identity=account=>account.provider+':'+account.id;
  async function hold(account,base,entry){
    if(!active())return false;
    const key=accountKey(account,ledger);
    const result=await ocx(['account','pause',account.provider,account.id]);
    const after=pauseState?.(account);
    if(result.error||after&&!after.paused){
      pauseFailed.add(account.provider);
      actions.push({type:'pause',id:account.id,provider:account.provider,label:account.label,error:result.error||'OpenCodex 暫停未生效'});
      return false;
    }
    account.paused=true;
    ledger.accounts[key]={state:'paused',provider:account.provider,label:account.label,pausedAt:Date.now(),
      line:base,resetAt:entry?.resetAt??null,weeklyUsed:entry?.weeklyUsed,readAt:entry?.readAt,
      revision:after?.revision??revision(account)};
    persist();
    return true;
  }
  for(const data of new Set([roster.anthropic,roster.openai])){
    for(const account of data?.accounts||[]){
      if(!active())return {skipped:true};
      const key=accountKey(account,ledger),seen=setLine(account),base=originalLine(account,ledger);
      const entry=ledger.accounts[key],tracked=ledger.thresholds[key];
      if(tracked&&seen!==tracked.applied&&seen!==tracked.pending){delete ledger.thresholds[key];persist();}
      account.autoSwitchThresholdOverride=base;
      const initial=pauseState?.(account);
      if(initial)account.paused=initial.paused;
      let owned=entry?.state==='paused'&&account.paused&&
        (entry.revision===undefined||entry.revision===revision(account));
      if(entry?.state==='released'||entry?.state==='paused'&&account.paused&&!owned||
         !shared(account)&&entry?.state==='managed'){
        delete ledger.accounts[key];persist();
      }
      const managed=shared(account)&&base!==null;
      if(!managed){
        if(ledger.thresholds[key]&&seen!==base){
          const result=await setEffective(account,seen,base,base);
          if(result.error)actions.push({type:'threshold',label:account.label,error:result.error});
        }
        if(owned)held.set(identity(account),{account,seen,managed:false});
        continue;
      }
      if(!account.paused)owned=await hold(account,base,entry);
      if(owned)held.set(identity(account),{account,seen,managed:true});
    }
  }
  const reading=await read(pauseFailed);
  // Use only the account-bound probe for controlled slots, never a roster cache
  // or the fact that the previous pause was lifted. A new manual pause cannot be resumed.
  for(const data of new Set([reading.anthropic,reading.openai])){
    if(!data||data.error||!active())continue;
    const refreshed=new Map((data.accounts||[]).map(account=>[identity(account),account]));
    for(const [id,record] of held){
      const row=refreshed.get(id);
      if(!row)continue;
      checked.add(id);
      const {account,seen,managed}=record, key=accountKey(account,ledger),entry=ledger.accounts[key];
      if(!active())break;
      if(entry?.revision!==undefined&&entry.revision!==revision(account)){
        delete ledger.accounts[key];persist();continue;
      }
      // Keep display data fresh, but restore the original threshold for the comparison.
      row.autoSwitchThresholdOverride=setLine(account);row.paused=account.paused;
      if(managed){
        const cached=row.quota;
        let checkedQuota;
        try{checkedQuota=await probe(account);}catch{/* the account stays paused without a fresh result */}
        row.quota=checkedQuota?.quota??null;
        const current=pauseState?.(account);
        if(current&&!current.paused){
          row.quota=null;
          row.paused=await hold(account,setLine(account),entry);
          if(row.paused)ledger.accounts[key].failure='usage_unavailable';
          actions.push({type:'recheck',id:account.id,provider:account.provider,label:account.label,error:'查額度期間帳戶離開暫停，須重新取得有效讀值'});
          continue;
        }
        if(current&&entry?.revision!==undefined&&current.revision!==entry.revision){
          delete ledger.accounts[key];
          persist();
          continue;
        }
        const q=row.quota||{},at=Date.now(),resetAt=millis(q.weeklyResetAt);
        if(fresh(q.weeklyPercent,resetAt,at)){
          Object.assign(entry,{weeklyUsed:q.weeklyPercent,line:stopLine(row,at),resetAt,readAt:at});
          delete entry.failure;
          delete entry.previous;
        }else{
          entry.failure=checkedQuota?.failure??'usage_unavailable';
          const cachedAt=millis(cached?.updatedAt);
          if(Number.isFinite(entry.weeklyUsed)&&(!Number.isFinite(cached?.weeklyPercent)||(entry.readAt||0)>(cachedAt||0)))
            entry.previous={weeklyUsed:entry.weeklyUsed,at:entry.readAt};
          else if(Number.isFinite(cached?.weeklyPercent))
            entry.previous={weeklyUsed:cached.weeklyPercent,at:cachedAt};
        }
        persist();
      }
      let effective=seen;
      const result=await applyStops({accounts:[row]},ledger,Date.now(),{requireFresh:true,active,persist,revision,
        resume:async(current,action)=>{
          if(managed){
            const base=setLine(current), line=stopLine(current,Date.now());
            if(current.quota.weeklyPercent>=line)return {error:'有效停用線有變動，留在輪換池外'};
            const desired=Math.ceil(line);
            const threshold=await setEffective(current,effective,base,desired);
            if(threshold.error)return threshold;
            effective=desired;
          }
          if(!active())return {error:'長任務已暫停或結束'};
          if(entry?.revision!==undefined&&revision(current)!==entry.revision)return {error:'暫停狀態已由其他操作變更'};
          return ocx(['account','resume',action.provider,action.id,'--if-healthy']);
        },
      });
      actions.push(...result);
      if(row.paused&&managed&&ledger.thresholds[key]){
        const base=setLine(account);
        const rollback=await setEffective(account,effective,base,base);
        if(rollback.error)actions.push({type:'threshold',label:account.label,error:rollback.error});
      }
    }
  }
  for(const [id,{account}] of held){
    if(checked.has(id))continue;
    const entry=ledger.accounts[accountKey(account,ledger)];
    if(entry){
      entry.failure='usage_unavailable';
      if(Number.isFinite(entry.weeklyUsed))entry.previous={weeklyUsed:entry.weeklyUsed,at:entry.readAt};
    }
    actions.push({type:'recheck',id:account.id,provider:account.provider,
      label:account.label,error:'刷新額度時沒有取得帳戶，維持暫停'});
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
    credential_expiring:'憑證已到期或即將到期，OpenCodex 目前無法在暫停中續期',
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
const EXCLUDED_READING={error:'共用帳戶尚未確認暫停'};
async function read(excluded=new Set()){
  const file=process.env.LONG_TASK_CLAUDE_QUOTA_FILE;
  if(file){
    let data;try{data=JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){data={error:String(error.message||error)};}
    if(!excluded.size)return {anthropic:data,openai:data};
    return {anthropic:excluded.has('anthropic')?EXCLUDED_READING:data,openai:excluded.has('openai')?EXCLUDED_READING:data};
  }
  const refresh=provider=>excluded.has(provider)?EXCLUDED_READING:list(provider);
  const [anthropic,openai]=await Promise.all([refresh('anthropic'),refresh('openai')]);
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
module.exports={fresh,millis,setLine,stopLine,originalLine,shared,planStops,applyStops,stopsFile,loadStops,saveStops,stoppedIds,
  pausedAccounts,describePause,read,temporary,activeRun,runSharedCycle,sharedCycle,READ_EVERY_MS,RETRY_MS};
