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
// Stop line (Q68 A, decision 27). Only an account whose own threshold is set in OpenCodex has one; the pool-wide
// threshold stays a routing preference. Only a shared account (label 「共用」) is paused at its line. The ledger names the
// accounts this program paused, so only those are ever resumed: an account Jay paused stays paused. If Jay resumes a
// stopped account himself, it is left in use until its weekly reset.
// Every reading judges a stopped account again by what OpenCodex holds now (Jay 2026-11-26「讓背景程式每次讀額度時
// 用最新門檻重新判斷已暫停的帳號，門檻調高到已用量以上就自動恢復」): once its weekly use is under the current line, it has
// no line any more, or it is no longer marked shared, it is resumed and the record dropped.
// An account whose weekly use cannot be read is neither paused nor resumed. Both runs share one ledger.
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
    if(entry?.state==='paused'){
      if(now>=entry.resetAt&&!requireFresh){actions.push({type:account.paused?'resume':'forget',id:account.id,provider,label});continue;}
      // Jay resumed it himself (a minute after the pause, so a reading taken at the pause is not mistaken for that).
      if(!account.paused&&now-entry.pausedAt>=60000){
        if(now<entry.resetAt)actions.push({type:'released',id:account.id,provider,label,until:entry.resetAt});
        else actions.push({type:'forget',id:account.id,provider,label});
      }
      else if(account.paused&&(!shared(account)||weekly!==null&&(line===null||weekly<line)))
        actions.push({type:'resume',id:account.id,provider,label,line,weekly});
      else if(requireFresh&&account.paused&&weekly===null&&shared(account))
        actions.push({type:'recheck',id:account.id,provider,label,error:'暫停帳戶未取得有效週額度，維持暫停'});
      continue;
    }
    if(entry?.state==='released'){if(now<entry.until)continue;actions.push({type:'forget',id:account.id,provider,label});}
    if(account.paused||line===null||weekly===null||weekly<line)continue;
    actions.push({type:'pause',id:account.id,provider,label,line,weekly,resetAt});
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
    }else if(action.type==='released')ledger.accounts[key]={state:'released',provider:action.provider,label:action.label,until:action.until,at:now};
    else delete ledger.accounts[key];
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
async function sharedCycle(file,interval,probe,active,revision=()=>undefined,requestedAt=Infinity){
  if(!active())return {skipped:true};
  const ledger=loadStops(file,{strict:true}),now=Date.now();
  if(ledger.lastCycleAt>=requestedAt||interval&&now-(ledger.lastCycleAt||0)<interval)return {skipped:true};
  const reading=await read(),actions=[];
  const persist=()=>saveStops(file,ledger);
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
  for(const data of new Set([reading.anthropic,reading.openai])){
    if(!data||data.error||!active())continue;
    const observed=new Map();
    for(const account of data.accounts||[]){
      if(!active())break;
      const key=accountKey(account,ledger);
      const seen=setLine(account), tracked=ledger.thresholds[key], entry=ledger.accounts[key];
      if(tracked&&(seen===tracked.applied||seen===tracked.pending)){
        account.autoSwitchThresholdOverride=tracked.base;
      }else if(tracked){
        delete ledger.thresholds[key];
        persist();
      }
      // OpenCodex creates a new revision when an operator takes over a pause. An entry
      // from the older pause no longer authorizes us to probe or resume this slot.
      if(entry?.state==='paused'&&account.paused&&entry.revision!==undefined&&entry.revision!==revision(account)){
        delete ledger.accounts[key];
        persist();
      }
      if(!shared(account)){
        if(ledger.thresholds[key]&&seen!==tracked.base){
          const restored=await setEffective(account,seen,tracked.base,tracked.base);
          if(restored.error)actions.push({type:'threshold',label:account.label,error:restored.error});
        }
        if(entry?.state==='managed'){delete ledger.accounts[key];persist();}
        continue;
      }
      if(entry?.state==='released'&&now<entry.until)continue;
      if(setLine(account)===null&&entry?.state!=='paused')continue;
      observed.set(account.id,seen);
      if(account.paused&&ledger.accounts[key]?.state==='paused'){
        // A cached 'quota' from an ordinary roster is not a fresh observation of a paused slot.
        account.quota=null;
        try{account.quota=await probe(account);}catch{/* missing evidence keeps the pause */}
      }
    }
    const adjust=async account=>{
      const base=setLine(account),at=Date.now(),line=stopLine(account,at),q=account.quota||{};
      if(!observed.has(account.id)||!fresh(q.weeklyPercent,millis(q.weeklyResetAt),at)||(line!==null&&q.weeklyPercent>=line))
        return {error:'沒有可放回輪換的有效週額度'};
      if(line===null)return {ok:true};
      // The proxy accepts integer preferences. Compare the exact decimal cutoff ourselves.
      return await setEffective(account,observed.get(account.id),base,Math.ceil(line));
    };
    actions.push(...await applyStops(data,ledger,Date.now(),{requireFresh:true,active,persist,revision,
      resume:async(account,action)=>{
        const threshold=shared(account)?await adjust(account):{ok:true};
        if(threshold.error||!active())return threshold.error?threshold:{error:'長任務已暫停或結束'};
        const expected=ledger.accounts[accountKey(account,ledger)]?.revision;
        if(expected!==undefined&&revision(account)!==expected)return {error:'暫停狀態已由其他操作變更'};
        return await ocx(['account','resume',action.provider,action.id,'--if-healthy']);
      }
    }));
    for(const account of data.accounts||[]){
      if(!active())break;
      const key=accountKey(account,ledger);
      if(!observed.has(account.id)||ledger.accounts[key]?.state==='released'||
         actions.some(a=>a.id===account.id&&a.provider===account.provider&&a.type==='resume'&&!a.error))continue;
      const tracked=ledger.thresholds[key],base=setLine(account);
      if(account.paused){
        if(tracked&&ledger.accounts[key]?.state==='paused'&&base!==null){
          const rollback=await setEffective(account,observed.get(account.id),base,base);
          if(rollback.error)actions.push({type:'threshold',label:account.label,error:rollback.error});
        }
        continue;
      }
      const q=account.quota||{},at=Date.now();
      if((tracked||ledger.accounts[key]?.state==='managed')&&!fresh(q.weeklyPercent,millis(q.weeklyResetAt),at)){
        const result=await ocx(['account','pause',account.provider,account.id]);
        if(!result.error){
          account.paused=true;
          ledger.accounts[key]={state:'paused',provider:account.provider,label:account.label,pausedAt:at,
            line:base,resetAt:millis(q.weeklyResetAt)||null,revision:revision(account)};
          persist();
        }
        actions.push({type:'pause',id:account.id,label:account.label,error:result.error||'放寬中的帳戶額度讀取失敗，已暫停'});
        continue;
      }
      if(setLine(account)!==null&&fresh(q.weeklyPercent,millis(q.weeklyResetAt),at)&&q.weeklyPercent<stopLine(account,at)){
        const update=await adjust(account);
        if(update.error)actions.push({type:'threshold',label:account.label,error:update.error});
      }
    }
  }
  const retry=Boolean(reading.anthropic?.error||reading.openai?.error||actions.some(a=>a.error));
  if(active()&&!retry){ledger.lastCycleAt=Date.now();persist();}
  return {reading,ledger,actions,retry};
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
  const [anthropic,openai]=await Promise.all(['anthropic','openai'].map(list));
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
  read,temporary,activeRun,runSharedCycle,sharedCycle,READ_EVERY_MS,RETRY_MS};
