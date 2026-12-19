'use strict';
// Reservations and ordinary dispatch writers share workspaces.lock. A launch
// permit is consumed before returning it, never on a later registration. A
// missing native reply retains the seat and claims until reconciled: by the
// original agent's own proof, or by the mainline's checked ruling (resolve).
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const lanes=require('./lanes.cjs'),wp=require('./work-package.cjs'),actions=require('./segment-actions.cjs');
const {heldTurns}=require('./action-observation.cjs');
// kind: why a start waits, kept with the message for dispatch planning and its measurement.
const need=(ok,msg,kind)=>{if(!ok)throw Object.assign(Error(msg),kind&&{kind});};
const now=()=>new Date().toISOString();
const file=run=>path.join(lanes.taskRun(run),'action-reservations.json');
const rulingsFile=run=>path.join(lanes.taskRun(run),'action-start-resolutions.json');
const load=run=>run&&fs.existsSync(file(run))?JSON.parse(fs.readFileSync(file(run))):[];
const rulings=run=>run&&fs.existsSync(rulingsFile(run))?JSON.parse(fs.readFileSync(rulingsFile(run))):[];
const local=(run,r)=>r.run===path.resolve(run);
const open=r=>!r.collectedAt&&!r.cancelledAt;
const pending=run=>load(run).filter(r=>local(run,r)&&open(r));
// V4 only. A legacy run keeps v1.33.0's direct mark and collect, also after a reserve was tried on it.
const managed=(run,binding)=>binding?.workflowRevision===4;
const worker=item=>item.handle!=='main'&&!String(item.handle).startsWith('resource:');
const matches=(handle,obs)=>[obs.agentId,obs.path,obs.workflow].includes(handle.replace(/^agent:/,''));
const read=f=>JSON.parse(fs.readFileSync(f));
const bindingOf=run=>read(path.join(run,'binding.json'));
const locked=(run,fn)=>lanes.withTaskLock(lanes.taskRun(run),'workspaces.lock',fn);
const digest=s=>crypto.createHash('sha256').update(s).digest('hex');
// A package file as the mainline wrote it. The program rewrites only its [狀態] line (mark, collect, from-wp), and a
// reservation keeps the status it was made with in its own row.
const packageDigest=file=>digest(fs.readFileSync(file,'utf8').replace(/^\[狀態\].*(?:\r?\n|$)/m,''));
const join=(list,sep)=>[...new Set(list.filter(Boolean))].join(sep);
const named=list=>list.slice(0,3).map(i=>i.reason+'（代理 '+i.agentId+'，回合 '+i.turnId+'）').join('；')+(list.length>3?' 等 '+list.length+' 筆':'');
// A reservation stands on the contract, executor, package file and approved action it was made under. When one of them
// changes before its agent is registered, the permit can no longer be read back or registered. The mainline withdraws
// it (cancel-reservation, also after launch) and reserves again under the new state.
const STALE='預留後核定內容已變';
// Registration refuses the agent that read the permit back on its own account (one package per agent, its first role,
// the author of a fix, a model below Sonnet). That permit can never be registered either and is withdrawn the same way.
const REFUSED='讀回的代理不能登記';
// The workspace was read back and the platform's receipt for it has not shown in the native logs.
const WAITING='已讀回工作區，等待平台回執';
// How work goes on once such a permit is withdrawn.
const AGAIN={
  [STALE]:'要續做就照新狀態重新 reserve 與 launch，工作包檔改過先跑 from-wp。已讀回開工的原代理續做時 reserve 的 STATUS 填原 handle，請它在新回合的第一個工具呼叫跑新的讀回指令，再 mark。不續做就請已開工的代理停止，產出不採用',
  [REFUSED]:'這個代理的產出不採用，請它停止。要續做就重新 reserve 與 launch，改派登記規則允許的代理，通常是新的子代理，請它在新回合的第一個工具呼叫跑新的讀回指令，再 mark'
};
// Once the executor has changed, the original agent's native log stays under the old mainline, where the new one cannot
// verify it. Going on with that agent leads nowhere, so the way on names only a new agent of the new mainline, also
// when something else changed too (r5 R5P-3, r6 R6P-4).
const EXECUTOR='執行主線已換';
const MOVED='執行主線換了，原代理的原生紀錄在舊主線底下，新主線核對不到，原代理的產出不採用，請它停止。要續做就由新主線照新狀態重新 reserve 與 launch，工作包檔改過先跑 from-wp，改派新主線派出的新代理，請它在新回合的第一個工具呼叫跑新的讀回指令，再 mark';
const again=bar=>bar.changed?.includes(EXECUTOR)?MOVED:AGAIN[bar.reason];
// What the mainline does next for each reconciliation reason, so a held start names its command.
const NEXT={
  '已預留，尚未領取啟動許可':'要派就 launch；不派就 cancel-reservation 撤回預留',
  '同一許可有多個執行者，暫停交付':'核對哪個代理的工具結果有這次讀回的回執，用 resolve-start executor 指定它（已登記時就是登記的代理），其他代理的這些回合隨之列為已核；它們之後的新回合仍會再讀',
  '已開工，待接回原代理並登記':'用原 attemptId 和這個代理的 handle 補做 mark',
  '代理已讀回，但讀回不是該回合第一個工具呼叫':'核對它就是派出的代理，用 resolve-start executor 接回後補做 mark',
  [WAITING]:'等平台把工具結果寫進原生紀錄再查 reconcile，不要重派或撤回。回執始終沒出現時（例如執行主線換了，原代理的原生紀錄在舊主線底下，或原生紀錄讀不到），查證讀回的代理是否已停止或無法接回。確認後用 resolve-start abandoned 寫明查證經過與證據，席位與工作包隨即釋放，這次 attemptId 作廢，之後帶它的交件一律不收，再改派新代理',
  '代理已開工，讀回尚未成功':'請同一個代理在新回合的第一個工具呼叫重跑讀回指令；代理已停止時先用 resolve-start not-executor 記下，再用 not-started 釋放',
  '啟動結果未知，保留原名額':'查平台有沒有建立代理：有就請它在新回合的第一個工具呼叫重跑讀回指令；確認沒有建立就用 resolve-start not-started 釋放名額與工作包',
  '平台已開工，查無本次啟動許可':'逐一核對列出的代理在做什麼：工具結果有某次讀回回執的原執行者用 resolve-start executor 接回；其餘不是本包的執行者（只提到本包，或已停止且產出不採用），用 resolve-start not-executor 記下',
  '原代理在讀回前已有活動':'核對讀回前那些回合做了什麼，確認是同一個原執行者就用 resolve-start executor 接回',
  '已收回或作廢的啟動許可仍有活動':'這些回合的產出不採用，用 resolve-start not-executor 記下；還要做就重新 reserve（原代理續做時 STATUS 填原 handle）',
  [STALE]:'用 cancel-reservation 撤回這次預留或許可，席位與工作包隨即釋放。'+AGAIN[STALE]+'。變更只有工作包檔而且是誤改時，改回原檔後原許可照常可用',
  [REFUSED]:'用 cancel-reservation 撤回這次許可，席位與工作包隨即釋放，這次 attemptId 作廢。'+AGAIN[REFUSED]
};
// What the mainline does next about a permit in reconciliation. Every refusal that names a barred permit reads the same
// way on, which names only a new agent of the new mainline once the executor has changed.
const ahead=(reason,changed)=>reason===STALE&&changed?.includes(EXECUTOR)?'用 cancel-reservation 撤回這次預留或許可，席位與工作包隨即釋放。'+MOVED:NEXT[reason];
function save(run,rows,out=file(run)){
  const temp=out+'.'+process.pid+'.tmp';
  fs.writeFileSync(temp,JSON.stringify(rows)+'\n',{mode:0o600,flush:true});
  fs.renameSync(temp,out);
}
function schedule(run){
  const lane=lanes.all(run).find(l=>path.resolve(l.run)===path.resolve(run));
  need(lane&&(!lane.seat||lane.seat.state==='active'),'執行線尚未接回席位','resource_lane');
  need(!require('./lane-schedule.cjs').holds(run)&&!['STOP','PAUSED.json'].some(n=>fs.existsSync(path.join(run,n))),'任務已暫停或停止，不得啟動','paused');
}
// An action belongs to the line owning its segment (segments.json lane, main when none). A line cannot take another
// line's work by copying its package file into its own folder.
function owned(run,item,table=require('./segments.cjs').read(run)||[]){
  const here=lanes.laneOf(run)?.id||lanes.MAIN;
  const other=table.find(s=>(s.id===item.segment||s.criteria.some(c=>(item.acceptanceIds||[]).includes(c)))&&(s.lane||lanes.MAIN)!==here);
  if(other)throw Object.assign(Error(item.id+' 屬於區段 '+other.id+'，由執行線 '+(other.lane||lanes.MAIN)+' 主責，本線不能預留。請交主責線派工，或由監督改分工'),
    {kind:'authorization',owner:other.lane||lanes.MAIN,segment:other.id});
}
function fingerprint(item){
  const keys=['id','segment','segmentAction','acceptanceIds','actionBasis','workspace','versionFile','commit','environment','authorization','editable','readable','outputPaths',
    'exclusiveResources','uses','instructions','dependencies','scarceMachine','target','purpose','deliveryRole','testKind','caseIds','caseMap','suite','defects','deployment','researchStep','failureProofs','batchId'];
  return digest(JSON.stringify(keys.map(k=>item[k])));
}
// What changed since the reservation, read from the row's own run.
function changed(row){
  const list=[],wpFile=row.item.evidence?.[0];
  if(row.contract!==lanes.contractState(row.run))list.push('契約已修訂');
  if(row.executorId!==bindingOf(row.run).executorId)list.push(EXECUTOR);
  if(!wpFile||!fs.existsSync(wpFile)||packageDigest(wpFile)!==row.source)list.push('工作包檔已改');
  const fresh={...row.item};
  try{actions.dispatchCheck(row.run,{packages:{inFlight:[fresh]}});if(fingerprint(fresh)!==fingerprint(row.item))list.push('核定動作已改');}
  catch(error){list.push('核定動作已改：'+error.message);}
  return list;
}
// Whether registration refuses this agent on its own account, by the checks mark runs on it: a model below Sonnet, and
// worker-ownership.cjs (one package per agent, its first role, the author of a fix) on a copy of the snapshot with the
// package in flight under the agent. Every name the agent goes by is tried; one that registers leaves the way open.
function refusal(run,snapshot,row,obs){
  if(wp.lowModel(obs.model))return '實際模型 '+obs.model+' 低於 Sonnet';
  let reason='';
  for(const name of [obs.agentId,obs.path,obs.workflow].filter(Boolean)){
    const next=structuredClone(snapshot);
    for(const key of Object.keys(next.packages))next.packages[key]=next.packages[key].filter(i=>i.id!==row.id);
    next.packages.inFlight.push({...row.item,handle:'agent:'+name,attemptId:row.attemptId});
    try{require('./worker-ownership.cjs').check(run,next,snapshot);return '';}catch(error){reason||=error.message;}
  }
  return reason;
}
// Why a permit not registered yet can never be: what it was approved under changed, or registration refuses the agent
// that read it back. Either way the mainline withdraws it (cancel-reservation, also after launch) and dispatches again.
// Without the native logs and the snapshot only the changes are read.
function barred(run,snapshot,row,native){
  const moved=changed(row);
  if(moved.length)return {reason:STALE,changed:moved,note:row.id+' '+STALE+'（'+moved.join('、')+'）。'+ahead(STALE,moved)};
  const list=native?.matches.get(row.attemptId)||[],obs=list.length===1&&list[0].verified?list[0]:null;
  const why=obs&&snapshot&&refusal(run,snapshot,row,obs);
  return why?{reason:REFUSED,refused:{agentId:obs.agentId,reason:why},
    note:row.id+' '+REFUSED+'（代理 '+(obs.path||obs.agentId)+' 登記會被拒「'+why+'」）。'+NEXT[REFUSED]}:null;
}
function version(run,binding,item){
  schedule(run);
  need(item.environment?.trim()&&item.workspace?.path&&item.workspace?.base,'派出前要列明環境、工作區與版本');
  return require('./action-proof.cjs').version(binding,item,item.workspace.path);
}
function packages(snapshot){return Object.values(snapshot?.packages||{}).flat();}
function observe(run,binding,snapshot,rows,agents,list=rulings(run)){
  const ids=new Set(packages(snapshot).map(i=>i.id));
  return require('./action-observation.cjs').inspect(rows.filter(r=>local(run,r)),agents||require('./pace.cjs').agentRuns(binding),ids,list.filter(d=>local(run,d)));
}
function tracked(run,rows,id,attempt){
  const row=rows.find(r=>local(run,r)&&r.id===id&&r.attemptId===attempt&&open(r));
  need(row,'查無此工作包的有效預留，請先 reserve 或查原派工回執');
  return row;
}
function prepare(run,command,id,raw){
  if(command==='launch'){
    const row=tracked(run,load(run),id,raw);
    need(!row.launchedAt,'已領過啟動許可，請 reconcile 查原代理，不可重派');
    return row.status;
  }
  const value=JSON.parse(raw),attemptId=crypto.randomUUID();
  need(!value.handle||worker(value),'預留限子代理工作');
  return {...value,list:'inFlight',attemptId,handle:value.handle||'reservation:'+attemptId};
}
function available(run,binding,snapshot,item,rows){
  const pending=rows.filter(r=>open(r)&&r.attemptId!==item.attemptId&&!r.registeredAt);
  const held=pending.map(r=>r.item),active=snapshot.packages.inFlight;
  const conflict=wp.conflictWith(item,[...held,...active.filter(i=>i.id!==item.id),...wp.otherLanes(run).others],snapshot.capacity.resources);
  need(!conflict,item.id+' 資源已占用 '+conflict);
  const cap=snapshot.capacity.throttle?.limit??snapshot.capacity.verified;
  const free=require('./machine.cjs').dispatchLimit(binding,run,cap).limit-active.filter(worker).length-pending.filter(r=>local(run,r)).length;
  need(free>=0,'沒有可用的子代理席位，等待在途或預留工作收回');
}
// The machine's seat lock, capacity.lock beside capacity.json (machine.cjs says why and in which order). Only a run
// under a machine total takes it.
function seatLock(run,work){
  const machine=require('./machine.cjs'),total=machine.config(run).totalAgents;
  if(!Number.isInteger(total)||total<1)return work();
  return lanes.withTaskLock(path.dirname(machine.configFile()),'capacity.lock',work);
}
function reserve(run,binding,snapshot,previous,id,status,command){
  const item=snapshot.packages.inFlight.find(i=>i.id===id),rows=load(run);
  need(item&&previous?.workPackageDirectory===snapshot.workPackageDirectory,'先以 from-wp 登記工作包和名額');
  need(!snapshot.packages.inFlight.some(i=>i.id!==item.id&&!previous.packages.inFlight.some(w=>w.id===i.id&&w.handle===i.handle&&w.attemptId===i.attemptId)),
    '另有未登記的在途變更，先核對原代理');
  schedule(run);
  const ready=previous.packages.ready.find(i=>i.id===id);
  need(ready?.safe&&ready.independent&&require('./lane-schedule.cjs').packageReady(run,item,previous),'工作包非就緒或仍缺前置，先核實原件和依賴');
  for(const key of ['segment','segmentAction','acceptanceIds','dependencies','workspace','editable','exclusiveResources','uses'])
    need(JSON.stringify(ready[key])===JSON.stringify(item[key]),'預留與既有工作包不一致 '+key+'，請先核實並更新工作包');
  owned(run,item);
  const native=observe(run,binding,previous,rows);
  const taken=rows.find(r=>open(r)&&r.attemptId!==item.attemptId&&(r.id===id||
    item.actionBasis?.some(a=>a.scoped&&r.item.actionBasis?.some(b=>a.key===b.key))));
  const note=taken&&local(run,taken)&&!taken.registeredAt&&barred(run,previous,taken,native)?.note;
  need(!taken,'動作或工作包已預留（'+taken?.id+'，attemptId '+taken?.attemptId+'）'+(note?'。'+note:'，請查 reconcile 找原執行者'+
    (taken?.launchedAt?'；確認領了許可卻沒有代理開工，才用 resolve-start not-started 釋放':'；不派就 cancel-reservation 撤回')));
  need(!wp.otherLanes(run).others.some(i=>i.id===id),'已有其他執行線在做同一包');
  const held=heldTurns(native.issues,id);
  need(!held.length,'已發現未對帳的啟動，禁止重派：'+named(held)+'。查 reconcile 的 next，依證據用 resolve-start 裁決');
  const checked=()=>{available(run,binding,snapshot,item,rows);version(run,binding,item);
    return {contract:lanes.contractState(run),source:packageDigest(item.evidence[0])};};
  // A reservation adds a seat. From counting the free seats to writing its row it holds the machine's seat lock when a
  // machine total is set (seatLock), after this run's workspaces.lock. Launch adds no seat.
  if(command==='reserve')return seatLock(run,()=>{
    const {contract,source}=checked();
    const row={run,executorId:binding.executorId,id,attemptId:item.attemptId,item,status,contract,source,
      readyAt:previous.updatedAt,reservedAt:now()};
    rows.push(row);save(run,rows);
    return {id,attemptId:item.attemptId,reservedAt:row.reservedAt};
  });
  const {contract,source}=checked();
  const row=tracked(run,rows,id,item.attemptId);
  need(!row.launchedAt&&row.executorId===binding.executorId&&row.source===source&&row.contract===contract&&fingerprint(row.item)===fingerprint(item),
    '派工範圍、授權或版本已變，撤回未啟動預留再核對');
  row.launchedAt=now();save(run,rows);
  const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
  return {id,attemptId:row.attemptId,launchedAt:row.launchedAt,workspace:item.workspace.path,
    proofCommand:['node',quote(path.join(__dirname,'action-proof.cjs')),quote(run),row.attemptId].join(' ')};
}
function proof(run,attemptId,cwd){
  return locked(run,()=>{
    const rows=load(run),row=rows.find(r=>local(run,r)&&r.attemptId===attemptId);
    need(!row?.cancelledAt,'這次啟動許可已撤回或作廢，不要開工，回報主線');
    need(row&&open(row)&&row.launchedAt&&!row.registeredAt,'缺啟動許可或已執行，請先查對帳結果');
    // After a change the permit is withdrawn and reserved again; it is never read back under the new state.
    const moved=changed(row);
    need(!moved.length,'授權或工作包已變（'+moved.join('、')+'），停止工作，回報主線');
    need(!row.proof,'缺啟動許可或已執行，請先查對帳結果');
    const binding=bindingOf(run),item=row.item;
    need(fs.realpathSync(item.workspace.path)===fs.realpathSync(cwd),'須在預留的工作區執行');
    const actual=version(run,binding,item);
    row.proof={at:now(),workspace:fs.realpathSync(cwd),version:actual,receipt:crypto.randomBytes(24).toString('hex')};
    save(run,rows);return row.proof;
  });
}
function cancel(run,binding,id,attemptId){
  const rows=load(run),row=tracked(run,rows,id,attemptId);
  need(!row.registeredAt,'已登記在途，照收件流程 collect');
  // A launched permit is withdrawn only once it can never be registered: what it was approved under changed, or
  // registration refuses the agent that read it back. An agent out of touch is no such case. Work goes on only under a
  // new reservation. Only that judgement reads the snapshot: a reservation never launched is withdrawn without it.
  const snapshot=row.launchedAt&&require('./dispatch-audit.cjs').readSnapshot(run,binding,true);
  const bar=row.launchedAt?barred(run,snapshot,row,observe(run,binding,snapshot,rows)):null;
  need(!row.launchedAt||bar,'已領啟動許可，失聯不等於未啟動。先查 reconcile；確認平台沒有建立任何代理，再用 resolve-start not-started 釋放');
  row.cancelledAt=now();if(bar)Object.assign(row,{withdrawn:bar.changed||[REFUSED]},bar.refused?{refused:bar.refused}:{});save(run,rows);
  return {id,attemptId,cancelledAt:row.cancelledAt,...(bar?{...(bar.changed?{changed:bar.changed}:{refused:bar.refused}),
    next:'席位與工作包已釋放，這次 attemptId 作廢。'+again(bar)}:{})};
}
// The mainline settles what the native logs alone cannot (execution design §2 step 4: release only a start confirmed
// not to have happened, otherwise keep it), with its reason and evidence, after the program reads the same logs:
// not-started   a launched permit no agent took: no turn carries it, nothing names the package since the launch and
//               the workspace was never read back. The seat and package are released and the attempt is void.
// executor      the agent whose proof result holds the receipt executes the permit. Other agents linked to it and
//               this agent's unlinked turns on the package are settled.
// not-executor  this agent does not execute the package (a mention, a quote, or a stopped start whose output is not
//               adopted). Its pending turns on the package are settled.
// abandoned     the workspace was read back and the platform's receipt never showed: the agent that read it stopped or
//               cannot be reached (after an executor change, its log stays under the old mainline). Whether it stopped
//               is the mainline's finding. The program takes it only in that state, with reason and evidence, then
//               releases the seat and package and voids the attempt, so nothing carrying it is registered or collected.
// A ruling covers the turns it lists; later turns are read again.
function resolve(run,binding,snapshot,id,raw){
  need(managed(run,binding),'舊案（未啟用 workflowRevision 4）不用啟動許可，不需裁決');
  let input;try{input=JSON.parse(raw);}catch{input=null;}
  need(input&&typeof input==='object','DECISION_JSON 要是一個 JSON 物件，例如 {"decision":"not-started","attemptId":"…","reason":"…","evidence":["…"]}');
  const {decision,attemptId,agent:ref,reason,evidence}=input;
  need(['not-started','executor','not-executor','abandoned'].includes(decision),'decision 填 not-started（領了許可但確認沒有代理開工）、executor（確認原執行者）、not-executor（確認這個代理不是本包的執行者）或 abandoned（工作區已讀回、平台回執始終沒出現，查證後確認讀回的代理已停止或無法接回）');
  need(typeof reason==='string'&&reason.trim(),'reason 寫查證經過與結論');
  need(Array.isArray(evidence)&&evidence.length&&evidence.every(e=>typeof e==='string'&&e.trim()),'evidence 列查證依據：原件絕對路徑或文字說明');
  const cited=evidence.map(e=>{
    if(!path.isAbsolute(e))return {note:e.trim()};
    need(fs.statSync(e,{throwIfNoEntry:false})?.isFile(),'evidence 原件不存在：'+e);
    return {path:fs.realpathSync(e),sha256:digest(fs.readFileSync(e))};
  });
  need(packages(snapshot).some(i=>i.id===id),'快照沒有工作包 '+id);
  const rows=load(run),list=rulings(run),agents=require('./pace.cjs').agentRuns(binding);
  const native=observe(run,binding,snapshot,rows,agents,list);
  const ruling={run:path.resolve(run),id,decision,reason:reason.trim(),evidence:cited,at:now(),checked:{agents:agents.length}};
  const pick=()=>{
    need(typeof attemptId==='string'&&attemptId,'attemptId 填這次啟動許可的識別');
    const r=rows.find(x=>local(run,x)&&x.id===id&&x.attemptId===attemptId);
    need(r&&open(r),'查無本包這次仍有效的嘗試，請查 reconcile');
    need(r.launchedAt,'尚未領啟動許可，不派就用 cancel-reservation 撤回預留');
    return r;
  };
  const who=()=>{
    need(typeof ref==='string'&&ref.trim(),'agent 填代理的 handle（代理 ID、路徑或 workflow 標記）');
    const key=ref.replace(/^agent:/,''),found=agents.filter(a=>[a.id,a.path,a.workflow&&'workflow:'+a.workflow+':'+a.label].includes(key));
    need(found.length===1,'原生紀錄查無這個代理：'+ref);
    return found[0];
  };
  const linked=r=>native.links.get(r.attemptId)||[],holders=r=>native.holders.get(r.attemptId)||[];
  const turns=list=>{const seen=new Set();return list.filter(t=>!seen.has(t.agentId+' '+t.turnId)&&seen.add(t.agentId+' '+t.turnId));};
  let next;
  if(decision==='not-started'){
    const r=pick();
    need(!r.registeredAt,'已登記在途，照收件流程 collect');
    const note=r.proof&&barred(run,snapshot,r,native)?.note;
    need(!r.proof,'工作區已經讀回，表示有代理拿這張許可開工，不能當成未啟動'+(note?'。'+note:'；查 reconcile 找出原代理，用 executor 接回'));
    const carried=native.carriers.get(r.attemptId)||[];
    need(!carried.length,'原生紀錄有回合帶著這次 attemptId：'+carried.map(t=>'代理 '+t.agentId+' 回合 '+t.turnId).join('；')+
      '。是原代理就請它在新回合的第一個工具呼叫重跑讀回指令；確認它沒有開工且已停止，先用 not-executor 記下再釋放');
    const since=heldTurns(native.issues,id).filter(i=>Date.parse(i.startedAt)>=Date.parse(r.launchedAt));
    need(!since.length,'領許可後有代理提到本包：'+named(since)+'。先核對並用 executor 或 not-executor 處理');
    Object.assign(ruling,{attemptId:r.attemptId,turns:[]});
    r.cancelledAt=ruling.at;
    next='名額與工作包已釋放，這次 attemptId 作廢；要派就重新 reserve';
  }else if(decision==='executor'){
    const r=pick(),agent=who();
    need(r.proof,'工作區尚未讀回，請原代理在新回合的第一個工具呼叫重跑讀回指令；確認沒有代理開工才用 not-started');
    const holder=holders(r).find(h=>h.agentId===agent.id);
    need(holder,'這個代理的工具結果裡沒有這次讀回的回執，不能認定為原執行者');
    need(!r.registeredAt||r.observed?.agentId===agent.id,'已登記的執行者是另一個代理 '+r.observed?.agentId+'，不能改認');
    const others=linked(r).filter(l=>l.agentId!==agent.id).flatMap(l=>l.turns.map(turnId=>({agentId:l.agentId,turnId})));
    const own=heldTurns(native.issues,id).filter(i=>i.agentId===agent.id&&i.turnId!==holder.turnId).map(i=>({agentId:i.agentId,turnId:i.turnId}));
    const note=!r.registeredAt&&barred(run,snapshot,r,native)?.note;
    need(others.length||own.length||!linked(r).some(l=>l.agentId===agent.id&&l.verified),
      r.registeredAt?'已登記且沒有待核的回合，不需裁決':note?'已核實唯一執行者，不需裁決。'+note:'已核實唯一執行者，直接用原 attemptId 和這個代理的 handle 做 mark');
    Object.assign(ruling,{attemptId:r.attemptId,agentId:agent.id,turnId:holder.turnId,turns:turns([...others,...own])});
    next=r.registeredAt?'照常收件':note||'用原 attemptId 和這個代理的 handle 補做 mark';
  }else if(decision==='abandoned'){
    const r=pick(),state=standing(r,native,snapshot);
    need(!r.registeredAt,'已登記在途，照收件流程 collect');
    need(state.reason===WAITING,'這次許可目前是「'+state.reason+'」，abandoned 只用在「'+WAITING+'」。'+state.next);
    Object.assign(ruling,{attemptId:r.attemptId,turns:[]});
    r.cancelledAt=ruling.at;
    next='席位與工作包已釋放，這次 attemptId 作廢，之後帶它的交件一律不收，讀回的代理產出不採用。要續做就重新 reserve 與 launch，改派新代理（執行主線換了就派新主線的新代理），請它在新回合的第一個工具呼叫跑新的讀回指令，再 mark';
  }else{
    const agent=who(),live=rows.filter(r=>local(run,r)&&r.id===id&&open(r));
    const mine=live.find(r=>holders(r).some(h=>h.agentId===agent.id)),note=mine&&!mine.registeredAt&&barred(run,snapshot,mine,native)?.note;
    need(!mine,'這個代理的工具結果裡有本包讀回回執，是原執行者'+(note?'。'+note:'；用 executor 確認，或照收件流程處理'));
    const pendingTurns=turns([...live.flatMap(r=>linked(r).filter(l=>l.agentId===agent.id).flatMap(l=>l.turns.map(turnId=>({agentId:agent.id,turnId})))),
      ...heldTurns(native.issues,id).filter(i=>i.agentId===agent.id).map(i=>({agentId:i.agentId,turnId:i.turnId}))]);
    need(pendingTurns.length,'這個代理在本包沒有待核的回合');
    Object.assign(ruling,{agentId:agent.id,turns:pendingTurns});
    next='再查 reconcile；這個代理之後的新回合仍會讀取';
  }
  list.push(ruling);save(run,list,rulingsFile(run));
  if(decision==='not-started'||decision==='abandoned')save(run,rows);
  return {id,decision,...(ruling.attemptId?{attemptId:ruling.attemptId}:{}),...(ruling.agentId?{agentId:ruling.agentId}:{}),settledTurns:ruling.turns.length,at:ruling.at,next};
}
function validate(run,binding,snapshot,previous,command){
  if(!managed(run,binding))return;
  const rows=load(run),changes=[],current=snapshot.packages.inFlight,prior=previous?.packages?.inFlight||[];
  let native;
  const inspect=()=>native??=observe(run,binding,snapshot,rows);
  const held=id=>heldTurns(inspect().issues,id);
  const seen=new Set();
  for(const item of packages(snapshot)){
    need(!seen.has(item.id),'工作包只能有一個狀態 '+item.id);seen.add(item.id);
  }
  for(const item of current){
    const old=prior.find(i=>i.id===item.id);
    if(old&&old.handle===item.handle){
      item.activeTurnId??=old.activeTurnId;
      need(fingerprint(old)===fingerprint(item)&&old.attemptId===item.attemptId&&item.activeTurnId===old.activeTurnId,
        item.id+' 同人換動作或回合要先收件再預留');
      continue;
    }
    if(!worker(item)){
      need(!rows.some(r=>local(run,r)&&r.id===item.id&&open(r)),'本包預留尚未收回');
      need(!item.actionBasis?.some(a=>a.scoped)&&!item.attemptId&&!item.purpose,'子代理動作不可改用主線或資源代號');
      const clash=wp.conflictWith(item,rows.filter(open).map(r=>r.item),snapshot.capacity.resources);
      need(!clash,'資源已預留 '+clash);
      continue;
    }
    const row=tracked(run,rows,item.id,item.attemptId),note=!row.registeredAt&&barred(run,null,row,null)?.note;
    need(!note,'這次許可不能登記在途。'+note);
    need(row.launchedAt&&!row.registeredAt&&fingerprint(row.item)===fingerprint(item),'未領啟動許可或動作、權限、資源與預留不符');
    const matchesFor=inspect().matches.get(row.attemptId)||[],obs=matchesFor[0];
    const state=standing(row,inspect());
    need(matchesFor.length===1&&obs.verified&&matches(item.handle,obs)&&
      (row.status.handle.startsWith('reservation:')||matches(row.status.handle,obs))&&(!item.activeTurnId||item.activeTurnId===obs.turnId),
      '尚未核實唯一的代理、回合與首次活動，保留預留。對帳結果：'+state.reason+(obs?.verified&&matchesFor.length===1?'，核實的代理是 '+(obs.path||obs.agentId):'')+'；'+state.next);
    const refused=wp.lowModel(obs.model)&&barred(run,previous||snapshot,row,inspect());
    need(!refused,'這次許可不能登記在途。'+(refused&&refused.note));
    item.activeTurnId=obs.turnId;
    changes.push({row,observed:obs});
  }
  for(const old of prior.filter(i=>i.attemptId&&!current.some(c=>c.attemptId===i.attemptId))){
    need(command==='collect','工作必須經 collect 收回原執行者');
    const row=tracked(run,rows,old.id,old.attemptId);
    need(row.registeredAt&&row.observed,'待核啟動尚不能交付');
    const returned=packages(snapshot).find(i=>i.id===old.id);
    need(returned?.attemptId===old.attemptId,'未核實本次收件：收回的 attemptId 與派工不同');
    const other=held(old.id);
    need(!other.length,'另有未授權回合，暫停收件 '+old.id+'：'+named(other)+'。查 reconcile 的 next，依證據用 resolve-start 裁決');
    changes.push({row,collect:true,adopted:returned.adoptedEvidence});
  }
  // V4: a package for a segment action (named, or implied by its segment or criteria), with a purpose
  // (work, test, review, fix) or with an attempt is subagent work. It enters returned/completed only by
  // collecting its attempt and keeps that attempt there. main and resource: hold work outside the action table.
  const finals=new Set([...snapshot.packages.completed,...snapshot.packages.returned]);
  const kept=new Set([...(previous?.packages?.completed||[]),...(previous?.packages?.returned||[])]);
  let table;
  const assigned=i=>i.segmentAction!==undefined||i.purpose!==undefined||i.attemptId!==undefined||i.actionBasis?.some(a=>a.scoped)||
    actions.actionSegments(i,table??=require('./segments.cjs').read(run)||[]).length>0;
  const same=(a,b)=>JSON.stringify(Array.isArray(a)?[...a].sort():a??null)===JSON.stringify(Array.isArray(b)?[...b].sort():b??null);
  for(const item of new Set([...finals,...packages(snapshot).filter(i=>i.submission)])){
    const old=packages(previous).find(i=>i.id===item.id);
    // An unchanged package that just entered returned/completed is still a delivery.
    if(old&&!(finals.has(item)&&!kept.has(old))&&JSON.stringify(old)===JSON.stringify(item))continue;
    const other=held(item.id);
    need(!other.length,'未對帳開工，限制交件 '+item.id+'：'+named(other)+'。查 reconcile 的 next，依證據用 resolve-start 裁決');
    const row=rows.find(r=>local(run,r)&&r.id===item.id&&open(r));
    need(!row||row.registeredAt,'啟動未核實，限制交件 '+item.id);
    const source=prior.find(i=>i.id===item.id);
    if(finals.has(item)&&(assigned(item)||old&&assigned(old))){
      need(worker(item),'子代理工作不可改以主線或資源代號交件 '+item.id);
      // Leaving inFlight was checked above as the collect of the source attempt. A move between returned
      // and completed keeps the collected attempt, also where mark left the field out.
      const attempt=source?source.attemptId:kept.has(old)?old.attemptId??item.attemptId:undefined;
      need((item.attemptId??attempt)===attempt&&(source?attempt:kept.has(old)&&
        rows.some(r=>local(run,r)&&r.id===item.id&&r.registeredAt&&r.collectedAt&&(!attempt||r.attemptId===attempt))),'交件缺原派工及收件回執 '+item.id);
      // What was dispatched and collected stays its segment, action and criteria; changing them is a new assignment.
      const sent=rows.findLast(r=>local(run,r)&&r.id===item.id&&r.registeredAt&&(!attempt||r.attemptId===attempt));
      const moved=sent&&['segment','segmentAction','acceptanceIds'].filter(k=>!same(item[k],sent.item[k]));
      need(!moved?.length,item.id+' 收件後不能改 '+moved?.join('、')+'（派工時 '+moved?.map(k=>k+'='+JSON.stringify(sent.item[k])).join('，')+
        '）。要改就把工作包退回 ready，重核分工後重新 reserve，取得新的 attemptId');
    }else if(worker(item)&&!source&&!old?.submission)
      need(rows.some(r=>local(run,r)&&r.id===item.id&&r.collectedAt),'交件缺原派工及收件回執 '+item.id);
  }
  return ()=>{
    for(const {row,collect,observed,adopted} of changes){
      if(collect){row.collectedAt=now();row.adopted=adopted;}
      else {row.observed=observed;row.registeredAt=now();}
    }
    if(changes.length)save(run,rows);
  };
}
function requireDelivery(task,input,basis,evidence){
  const row=load(task).find(r=>r.attemptId===input.attemptId&&r.item.actionBasis?.some(a=>a.key===input.action&&a.basis===basis));
  need(row?.collectedAt&&row.observed&&row.adopted?.length,'正式登記需要本動作已採用的 attemptId');
  need(row.item.outputPaths.every(p=>row.adopted.some(a=>a.path===fs.realpathSync(p)&&evidence.some(e=>e.path===a.path&&e.hash===a.sha256))),
    '原件與採用時不同，請重新核對');
}
module.exports={pending,managed,prepare,reserve,cancel,proof,resolve,validate,requireDelivery};
// Where a pending attempt stands, read from the native logs, and what the mainline does next. With the snapshot it also
// reads whether registration would refuse the agent that read the permit back.
function standing(r,native,snapshot){
  const list=native.matches.get(r.attemptId)||[],observed=list.length===1?list[0]:null,holder=(native.holders.get(r.attemptId)||[])[0];
  const bar=barred(r.run,snapshot,r,native);
  const reason=list.length>1?'同一許可有多個執行者，暫停交付':bar?bar.reason:!r.launchedAt?'已預留，尚未領取啟動許可':observed?.verified?'已開工，待接回原代理並登記':
    holder?'代理已讀回，但讀回不是該回合第一個工具呼叫':r.proof?WAITING:observed?'代理已開工，讀回尚未成功':'啟動結果未知，保留原名額';
  return {reason,...(bar?.changed?{changed:bar.changed}:{}),...(bar?.refused?{refused:bar.refused}:{}),observed,...(holder&&!observed?{agentId:holder.agentId,turnId:holder.turnId}:{}),
    next:ahead(reason,bar?.changed)};
}
// Join observed activity to pending attempts even when the mainline died
// between spawning the native agent and writing the in-flight snapshot.
function reconciliation(run,binding,snapshot,agents){
  if(!run||!managed(run,binding))return [];
  const rows=load(run),native=observe(run,binding,snapshot,rows,agents);
  return native.issues.map(i=>({...i,next:NEXT[i.reason]})).concat(rows.filter(r=>local(run,r)&&open(r)&&!r.registeredAt)
    .map(r=>({id:r.id,attemptId:r.attemptId,...standing(r,native,snapshot)})));
}
// Packages each candidate unlocks, transitively: those waiting on its package (dependencies), its action or criteria
// (action requires) or its segment (hard prerequisites, or dependsOn of a segment without actions).
function unlocks(p,table){
  const criteria=new Set(table.flatMap(s=>s.criteria)),all=[...p.ready,...p.blocked];
  const segmentsOf=i=>table.filter(s=>s.id===i.segment||s.criteria.some(c=>(i.acceptanceIds||[]).includes(c)));
  const actionsOf=i=>segmentsOf(i).flatMap(s=>(s.actions||[]).filter(a=>a.kind!=='accept'&&(i.segmentAction?a.id===i.segmentAction:a.criteria.some(c=>(i.acceptanceIds||[]).includes(c)))).map(a=>[s,a]));
  const info=new Map(all.map(i=>[i.id,{
    gives:new Set(['package:'+i.id,...(i.acceptanceIds||[]).map(c=>'criterion:'+c),...actionsOf(i).map(([s,a])=>'action:'+s.id+'/'+a.id),...segmentsOf(i).map(s=>'segment:'+s.id)]),
    waits:[...(i.dependencies||[]).map(d=>'package:'+d),...actionsOf(i).flatMap(([s,a])=>[...a.requires.map(x=>criteria.has(x)?'criterion:'+x:'action:'+x),...(s.hardDependsOn||[]).map(h=>'segment:'+h)]),
      ...segmentsOf(i).filter(s=>!s.actions).flatMap(s=>[...(s.dependsOn||[]),...(s.hardDependsOn||[])].map(h=>'segment:'+h))]}]));
  return id=>{
    const found=new Set([id]);
    for(const parent of found){const gives=info.get(parent)?.gives||new Set(['package:'+parent]);
      for(const [child,{waits}] of info)if(!found.has(child)&&waits.some(w=>gives.has(w)))found.add(child);}
    return found.size;
  };
}
function plan(run,binding,snapshot,others){
  const p=snapshot.packages,rev4=managed(run,binding),held=rev4?load(run).filter(r=>open(r)&&!r.registeredAt):[];
  const reserved=held.filter(r=>local(run,r)).length;
  const active=[...p.inFlight,...others,...held.map(r=>r.item)];
  const eligible=[],blocked=[];
  const native=run&&rev4?reconciliation(run,binding,snapshot):[];
  const state=run?actions.view(run):null;
  const all=Object.values(p).flat(),line=s=>'執行線 '+(s.lane||lanes.MAIN);
  const by=(s,test)=>[line(s),...all.filter(test).map(i=>p.inFlight.includes(i)?i.id+'（'+i.handle+'）':i.id)].join('、');
  // Execution design §2 step 2: what is missing, who supplies it, at which version and the event that releases it.
  const supplier=m=>{
    const pair=state.byKey.get(m),seg=state.table.find(s=>s.id===m),home=state.table.find(s=>s.criteria.includes(m));
    if(pair)return {what:m,provider:by(pair.s,i=>i.segment===pair.s.id&&i.segmentAction===pair.a.id),...(pair.a.commit?{version:pair.a.commit}:{}),
      release:m+' 的原件以 supervise.cjs segment-action 登記'};
    if(home)return {what:'條文 '+m,provider:by(home,i=>i.acceptanceIds?.includes(m)),release:'條文 '+m+' 經監督逐條裁決通過'};
    if(seg)return {what:'區段 '+m,provider:line(seg),release:'區段 '+m+' 的條文全部通過或排除'};
    return {what:m,provider:'監督',release:'監督核對動作輸入的路徑與版本，更新區段動作表'};
  };
  const supplies=(error,missing)=>error.kind==='paused'?[{what:'任務暫停或停止',provider:'Jay 或監督',release:'任務恢復（supervise.cjs resume）'}]:
    error.kind==='resource_lane'?[{what:'執行線席位',provider:'監督',release:'執行線接回席位（supervise.cjs lane-seat）'}]:
    error.owner?[{what:'區段 '+error.segment+' 的主責',provider:'執行線 '+error.owner,release:'由執行線 '+error.owner+' 派工，或監督改分工'}]:
    error.kind==='dependency'?missing.map(supplier):error.kind==='authorization'?[{what:'核定的區段動作與 scope',provider:'監督',release:'監督用 supervise.cjs segments 核定動作與 scope'}]:
    [{what:'工作包與核定動作一致',provider:binding?.executorId,release:'主線把工作包的動作、版本與範圍對齊核定動作'}];
  for(const item of [...p.ready,...(rev4?p.blocked:[])]){
    const candidate={...item},missing=[];
    const attempt=native.find(r=>r.id===item.id);
    // waitKind sorts the wait for measurement. needs lists each missing piece with its supplier and release.
    // actionCheck: what the action check found on a blocked package, kept beside the reason the package gives itself.
    const issue=(reason,waitKind,needs=[],actionCheck)=>blocked.push({id:item.id,waitKind,reason,...(needs.length?{needs}:{}),...(actionCheck?{actionCheck}:{}),
      owner:item.owner||join(needs.map(n=>n.provider),'、')||binding?.executorId,version:item.commit||item.workspace?.base,evidence:item.evidence,
      release:item.release||item.waitFor||join(needs.map(n=>n.release),'；')||'主責線核對缺件、權限與原回執後重算'});
    if(attempt){issue(attempt.reason,attempt.attemptId?'reserved':'unreconciled',[{what:attempt.reason,provider:binding?.executorId,release:attempt.next}]);continue;}
    let check;
    if(run){
      const probe={...state,missing:(...args)=>{const list=state.missing(...args);missing.push(...list);return list;}};
      try{if(rev4){schedule(run);owned(run,item,state.table);}actions.checkItem(candidate,probe,binding);}
      catch(error){check={reason:error.message,waitKind:error.kind||'action',needs:rev4?supplies(error,missing):[]};
        if(p.ready.includes(item)){issue(check.reason,check.waitKind,check.needs);continue;}}
    }
    if(!p.ready.includes(item)||!item.safe||!item.independent){issue(item.blockedReason||item.kind||'待核定獨立性與授權',p.ready.includes(item)?'authorization':item.kind||'unknown',[],check);continue;}
    const waiting=item.dependencies.filter(id=>!p.completed.some(c=>c.id===id));
    if(waiting.length){issue('等待已核實前置 '+item.dependencies.join('、'),'dependency',waiting.map(id=>{const live=p.inFlight.find(i=>i.id===id);
      return {what:'工作包 '+id,provider:live?id+'（'+live.handle+'）':binding?.executorId,release:'前置工作包 '+id+' 收件並完成'};}));continue;}
    const conflict=wp.conflictWith(candidate,active,snapshot.capacity.resources);
    if(conflict){const holding=active.filter(o=>wp.conflictWith(candidate,[o],snapshot.capacity.resources)).map(o=>o.id+'（'+o.handle+'）');
      issue('等待釋放 '+conflict,'resource',[{what:conflict,provider:holding.join('、')||binding?.executorId,release:'持有的工作包收件或撤回預留'}]);continue;}
    eligible.push(item.id);
  }
  if(rev4){const count=unlocks(p,state?.table||[]);eligible.sort((a,b)=>count(b)-count(a));}
  return {eligible,reserved,...(rev4?{blocked,reservations:native}:{})};
}
module.exports.plan=plan;
module.exports.reconciliation=reconciliation;
