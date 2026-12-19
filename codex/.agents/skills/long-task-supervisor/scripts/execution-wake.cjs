// Read completion facts without a model. Notifications and periodic checks use the same durable receipt keys.
// This module never sends a message, declares PASS, runs a supplied command, or changes a resource.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function contained(root,file){const rel=path.relative(root,file);return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));}
function real(file){
  let current=path.resolve(file),suffix=[];
  while(!fs.existsSync(current)){const parent=path.dirname(current);if(parent===current)throw Error('No existing parent');suffix.unshift(path.basename(current));current=parent;}
  return path.join(fs.realpathSync(current),...suffix);
}
function allowed(binding,file){
  if(typeof file!=='string'||!path.isAbsolute(file))return false;
  try{return (binding.allowedRoots||[]).some(root=>contained(real(root),real(file)));}catch{return false;}
}
function inspect(binding,wait,snapshot,agents=[],receipts={}){
  if(snapshot?.executorId&&snapshot.executorId!==binding.executorId)return {sources:[],ready:[],issues:['Completion snapshot belongs to another executor'],observable:false,files:[],blocked:true};
  const sources=[],issues=[],seen=new Set(),live=snapshot?.packages||{};
  function resource(file,id,packageId,since){
    if(!allowed(binding,file)){issues.push('Resource ledger outside allowed roots');return;}
    try{
      const rows=JSON.parse(fs.readFileSync(file,'utf8')).resources;
      if(!Array.isArray(rows))throw Error('Invalid resource ledger');
      for(const row of rows){
        if(row.kind!=='process'||(id?row.id!==id:row.wp!==packageId))continue;
        const stopped=Date.parse(row.stopped_at),started=Date.parse(row.start||row.created_at);
        if(since&&Number.isFinite(stopped)&&stopped<since&&(!Number.isFinite(started)||started<since))continue;
        const identity=digest(['resource',real(file),row.id,row.start||row.created_at]);
        if(seen.has(identity))continue;seen.add(identity);
        sources.push({kind:'resource',path:file,id:row.id,packageId:packageId||row.wp||null,key:identity,identity,
          ...(binding.workflowRevision===4&&row.wait?{wait:row.wait}:{}),
          ready:Number.isFinite(stopped),finishedAt:Number.isFinite(stopped)?row.stopped_at:null});
      }
    }catch{issues.push('Resource completion not readable');}
  }
  function result(item,packageId=null){
    if(item?.ledger&&typeof item.id==='string'){resource(item.ledger,item.id,packageId,null);return;}
    if(!item||!allowed(binding,item.path)||(item.sha256!==null&&!/^[a-f0-9]{64}$/.test(item.sha256||''))){issues.push('Invalid result completion source');return;}
    try{
      const current=fs.existsSync(item.path)?crypto.createHash('sha256').update(fs.readFileSync(item.path)).digest('hex'):null;
      // Removal of an existing result is an unknown state, not completion.
      sources.push({kind:'result',path:item.path,packageId,key:digest(['result',real(item.path),current]),
        identity:digest(['result',real(item.path)]),ready:current!==null&&current!==item.sha256});
    }catch{issues.push('Result completion not readable');}
  }
  const explicit=wait?.event?.waitFor;
  if(explicit!==undefined&&!Array.isArray(explicit))issues.push('Invalid completion source list');
  for(const item of Array.isArray(explicit)?explicit:[])result(item);
  for(const item of [...(live.inFlight||[]),...(live.returned||[])]){
    const since=Date.parse(item.baseline?.startedAt)||null,ledgerRefs=[];
    function refs(value){
      if(!value||typeof value!=='object')return;
      if(typeof value.ledger==='string'&&typeof value.id==='string')ledgerRefs.push(value);
      for(const [key,child] of Object.entries(value)){
        if(typeof child==='string'&&/ResourceLedger$/.test(key))ledgerRefs.push({ledger:child});
        else if(child&&typeof child==='object'&&!['evidence','baselineHistory','candidateHistory'].includes(key))refs(child);
      }
    }
    refs(item);
    const resourceId=/^resource:(.+)$/.exec(item.handle||'')?.[1];
    for(const file of item.evidence||[]){
      if(typeof file!=='string'||!path.isAbsolute(file))continue;
      if(path.basename(file)==='resources.json')ledgerRefs.push({ledger:file,id:resourceId});
      else if(path.basename(path.dirname(file))==='resources')ledgerRefs.push({ledger:path.join(path.dirname(path.dirname(file)),'resources.json'),id:resourceId});
    }
    if(snapshot?.workPackageDirectory)ledgerRefs.push({ledger:path.join(path.dirname(snapshot.workPackageDirectory),'resources.json'),id:resourceId});
    for(const ref of ledgerRefs)if(fs.existsSync(ref.ledger))resource(ref.ledger,ref.id,item.id,since);
    const handle=(item.handle||'').replace(/^agent:/,'').replace(/^workflow:/,'');
    const matches=agents.filter(agent=>[agent.id,agent.path,agent.workflow&&agent.label?agent.workflow+':'+agent.label:null].filter(Boolean).includes(handle));
    const agent=matches.sort((a,b)=>(b.startedAt||0)-(a.startedAt||0))[0];
    if(agent){
      const key=digest(['agent',agent.id,agent.completedTurnId||agent.completionId||agent.completedAt||agent.lastAt]),identity=digest(['agent',agent.id,agent.startedAt]);
      if(!seen.has(identity)){seen.add(identity);sources.push({kind:'agent',id:agent.id,packageId:item.id,key,identity,
        path:agent.sourceFile||null,ready:Boolean(agent.done||agent.finished),finishedAt:(agent.done||agent.finished)&&(agent.completedAt||agent.lastAt)?new Date(agent.completedAt||agent.lastAt).toISOString():null});}
    }
  }
  // The executor's own collect already took what finished before it, as a receipt shows for what the watcher delivered;
  // a source that finished after the collect is still news (A7-N2, suite-5: two collected subagent results were sent
  // to the executor again after the lane closed). The source itself stays finished, so facts() still lists it.
  const collected=new Map([...(live.inFlight||[]),...(live.returned||[])].map(item=>[item.id,Date.parse(item.collectedAt)]));
  const ready=sources.filter(item=>item.ready&&!receipts[item.key]&&!(Date.parse(item.finishedAt)<=collected.get(item.packageId)));
  return {sources,ready,issues,observable:sources.length>0,files:[...new Set(sources.map(item=>item.path).filter(Boolean))]};
}
// Atomic ledger replacement may lose a file watch; watch its directory and keep the caller's periodic timeout.
async function waitChange(ms,readInspection,extraFiles=[]){
  return new Promise(resolve=>{
    const watchers=new Map();let ended=false;
    function done(reason){if(ended)return;ended=true;clearTimeout(timer);for(const watcher of watchers.values())watcher.close();resolve(reason);}
    function refresh(){
      if(ended)return;
      let inspection;try{inspection=readInspection();}catch{return;}
      if(inspection.ready.length){done('completion');return;}
      const files=[...inspection.files,...extraFiles];
      for(const file of files){
        const dir=path.dirname(file);if(watchers.has(dir)||!fs.existsSync(dir))continue;
        try{
          const watcher=fs.watch(dir,(_event,name)=>{
            if(!name||files.some(value=>path.dirname(value)===dir&&path.basename(value)===String(name)))refresh();
          });watcher.on('error',()=>{watcher.close();watchers.delete(dir);});watchers.set(dir,watcher);
        }catch{}
      }
    }
    const timer=setTimeout(()=>done('periodic'),Math.max(1,ms));refresh();
  });
}
function prompt(event,inspection){
  const facts=inspection.ready.map(item=>({kind:item.kind,packageId:item.packageId,id:item.id||null,path:item.path||null,finishedAt:item.finishedAt||null}));
  return `執行層續接 ${event.id}：${facts.length?'背景程式已偵測到工作結果，請核對原始結果後續做。':event.kind==='progress'?'依你已列明的下一步繼續執行。':'原等待檢查時間已到，請核對現況並補齊可觀察的完成來源。'}\n`+
    (facts.length?'完成來源：'+JSON.stringify(facts)+'\n':'')+
    `下一步：${event.nextAction}。沿用原契約、授權與有效證據；完成通知不代表成功或驗收通過。一般結果與可自行處理的失敗由執行主線收回、查核、修正並續派；需裁決、未授權動作、獨立驗收或無法自行恢復的阻塞才交監督。`;
}
// What the supervisor needs to judge a declared wait, read by code: which completion sources still run, which finished
// (and whether that result already went to the executor), and what could not be read. Locations only, never contents.
function facts(inspection){
  const fresh=new Set((inspection.ready||[]).map(source=>source.key)),sources=inspection.sources||[];
  const item=source=>({kind:source.kind,packageId:source.packageId||null,id:source.id||null,path:source.path||null,
    ...(source.finishedAt?{finishedAt:source.finishedAt}:{}),...(source.ready&&!fresh.has(source.key)?{delivered:true}:{})});
  return {observable:Boolean(inspection.observable),running:sources.filter(source=>!source.ready).map(item),
    finished:sources.filter(source=>source.ready).map(item),issues:inspection.issues||[],...(inspection.blocked?{blocked:true}:{})};
}
// Added to a progress continuation that declared a wait: progress never waits, so the executor learns the one form that does.
const PROGRESS_WAIT_NOTE='\nprogress 一律立即續接，不會等待 waitMinutes；回合一結束主線就停工。下一步及等待期間可並行的工作現在就做；只有剩下的工作全部都必須等背景結果時，才以 waiting 結束（附 waitMinutes 與可觀察的 waitFor），由監督確認。';
// Every message the supervisor side sends the executor ends with this push (Jay 2026-11-09: 「我希望監督或背景程序可以每次
// 傳送訊息都積極Push主線「積極派出子代理」全面加速」). It restates the dispatch rule and grants no new authority.
const EXECUTOR_PUSH='全面加速：除非本訊息要求暫停或停止，請依積極派工（可派即派、不留空席），把已就緒、彼此獨立、資源不衝突的工作立刻派子代理並行，用滿可用席位；主線專注整合、收回成果與裁決。授權、範圍與資源隔離規則照舊。';
// Clock times written for people come from the system clock, in Taipei time (Jay 2026-11-10: on 11/09 from 22:21 to
// 22:38 the OPS supervisor and executor wrote each other's guesses, from 22:5x up to 00:15, 97 minutes ahead). Every
// message the background program sends the executor carries the time it left, so the next time it writes starts there.
function taipei(ms=Date.now()){
  const part=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit'}).formatToParts(new Date(ms)).map(item=>[item.type,item.value]));
  return part.year+'-'+part.month+'-'+part.day+' '+part.hour+':'+part.minute+':'+part.second;
}
const sentLine=(ms=Date.now())=>'背景程式送出時間（台北）：'+taipei(ms);
// Subagents above the skill default get one reminder on the next message to the executor (Jay 2026-11-09: since
// 11/08 22:22 WEB ran 29 subagents on Opus xhigh, and 36 dispatches named no model, so they inherited the main line's).
// Claude route: Sonnet／Medium (interface Low); OpenAI route: Medium, Sol and Terra High (Jay 2026-11-26 and 11-28). A raised
// effort after a quality error is allowed, so this reminds and never blocks. Codex reads each subagent's effort; Claude
// Code reads it for routed experts only, so its ordinary reminder goes by model alone as in v1.33.0 (#047: the ordinary
// subagent order is unchanged). Runs older than 3 hours are left alone, so a restarted watcher does not report them again.
const EFFORTS=['none','minimal','low','medium','high','xhigh','max','ultra'],CLAUDE=/claude|opus|sonnet|haiku/i,SOL_TERRA=/gpt-[\d.]+-(?:sol|terra)$/i;
const defaultEffort=model=>SOL_TERRA.test(String(model||''))?'high':'medium';
function modelReminder(runs,{run,binding,mainModel=null,reported=[],now=Date.now(),windowMs=3*3600000}={}){
  const recent=runs.filter(a=>(a.startedAt||0)>=now-windowMs);
  // An expert check that cannot finish (case rulings unreadable or in conflict) must not take the ordinary reminder with
  // it. Its reason is told once; the experts it could not check stay out of the ordinary rule and are checked once it works.
  let experts=new Map(),failure=null;
  try{experts=require('./expert-route.cjs').audit(run,binding,recent);}
  catch(error){
    const ids=recent.filter(a=>a.expertTicket).map(a=>a.id),reason=String(error?.message||error).replace(/[。.]$/,'');
    if(ids.length)failure={ids,key:'expert-check:'+digest([reason,ids]),text:'專家選模核對沒有完成，原因：'+reason+'。專家 '+ids.join('、')+
      ' 是否照本案裁決或呼叫方設定派出還沒核對，一般子代理提醒照常送出。需要監督處理本案專家裁決，之後用 expert-route.cjs verify 重新核對這些專家。'};
  }
  const wrong=[...experts.values()].filter(r=>['mismatch','invalid'].includes(r.status)&&!reported.includes(r.id));
  const regular=ordinaryReminder(runs.filter(item=>!experts.has(item.id)&&!failure?.ids.includes(item.id)),{mainModel,reported,now,windowMs});
  const told=failure&&!reported.includes(failure.key)?[failure]:[];
  if(!wrong.length&&!told.length)return regular;
  const describe=x=>[x.model||'未知模型',x.effort||'推理待核'].join('／');
  const messages=wrong.map(r=>'專家 '+r.questionId+'（'+r.id+'）'+(r.status==='invalid'?'派工識別或版本不符':
    '應用 '+describe(r.expected)+'，實際 '+describe(r.actual))+'，請核對本案裁決及呼叫方設定。');
  return {ids:[...wrong.map(r=>r.id),...told.map(x=>x.key),...(regular?.ids||[])],text:[...messages,...told.map(x=>x.text),regular?.text].filter(Boolean).join('\n')};
}
function ordinaryReminder(runs,{mainModel,reported,now,windowMs}){
  const seen=new Set(reported),claude=CLAUDE.test(String(mainModel||''))||runs.some(item=>CLAUDE.test(String(item.model||'')));
  const above=runs.filter(item=>item.id&&!seen.has(item.id)&&(item.startedAt||0)>=now-windowMs&&
    (claude&&/opus/i.test(String(item.model||''))||EFFORTS.indexOf(item.effort)>EFFORTS.indexOf(defaultEffort(item.model))));
  if(!above.length)return null;
  const groups=new Map();
  for(const item of above){const label=(item.model||'未知模型')+(item.effort?'／'+item.effort:'');groups.set(label,(groups.get(label)||0)+1);}
  return {ids:above.map(item=>item.id),text:'子代理模型提醒：最近 '+above.length+' 個子代理高於技能預設（'+(claude?'Sonnet／Medium，介面 Sonnet／Low':'Medium，Sol 與 Terra 是 High')+'）：'+
    [...groups].map(([label,count])=>label+' ×'+count).join('、')+'。不是品質錯誤後升檔的，下次派工改回預設；每次派工都明確寫出模型（工具支援時連同推理強度），不要省略讓它沿用主線。'};
}
module.exports={allowed,inspect,waitChange,prompt,facts,modelReminder,taipei,sentLine,PROGRESS_WAIT_NOTE,EXECUTOR_PUSH};
