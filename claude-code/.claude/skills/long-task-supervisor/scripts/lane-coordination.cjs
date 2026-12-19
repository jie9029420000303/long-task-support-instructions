'use strict';
// One technical question per effective criterion/candidate/premise, even when several lanes observe the same failure.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const lanes=require('./lanes.cjs');
const text=v=>typeof v==='string'&&v.trim().length>0;
const check=(ok,msg)=>{if(!ok)throw Error(msg);};
const file=run=>path.join(lanes.taskRun(run),'cross-lane-work.json');
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
function relevant(run){
  const task=lanes.taskRun(run),binding=JSON.parse(fs.readFileSync(path.join(task,'binding.json'),'utf8'));
  const c=binding.contractSha256?require('./contract-state.cjs').effective(task,binding):
    JSON.parse(fs.readFileSync(path.join(task,'contract.json'),'utf8'));
  return id=>{
    const rule=c.criteria.find(i=>i.id===id);
    return rule?hash(JSON.stringify([rule,c.authorizationUpdates?.filter(i=>i.id===id)||[]])):null;
  };
}
// V4 (R5L-1): a fact several lanes share reaches the supervisor once, from main (acceptance-audit issues), yet each lane
// keeps its own instruction, handler and receipt. The supervisor rules per lane in decision.laneDispositions. The rows
// live in this file, so the existing delivery (lane-schedule messages), seat wake-up (lane-schedule facts), lane finish
// (lanes.finish), stall and closing (task-policy confirm) checks see them. v1.33.0 carried this in one event per lane.
const SHARED=['acceptance_supervisor','acceptance_rework'],ACTIONS={acknowledge:'知悉',assign:'交辦',reverify:'補驗'};
const ENTRY=['criterionId','lane','action','instruction','assignee'];
const FORMAT='laneDispositions 每條相關線寫一筆 {criterionId, lane, action, instruction, assignee}：action 寫 acknowledge（知悉）、assign（交辦）或 reverify（補驗），交辦與補驗要寫 instruction，assignee 只在責任不明時填接手的線，預設是該線自己';
const handler=(all,v)=>all.find(l=>l.id===v||text(l.executorId)&&l.executorId===v);
// The lane answering for a criterion now: its segment's lane, or main once main took the segment's delivery over. A
// criterion gone from the contract has no live delivery to take over (lane-delivery refuses to read one).
function responsible(run,id){
  const segment=(require('./segments.cjs').read(run)||[]).find(s=>s.criteria.includes(id));
  let moved=false;
  try{moved=Boolean(segment)&&require('./lane-delivery.cjs').transferred(run,segment.id,id);}catch{}
  return segment&&!moved?segment.lane||'main':'main';
}
// The lanes each shared criterion of a review must cover (acceptance-audit laneDetail). [] for any other event and for a
// task with one lane, where the reply itself reaches the only executor. They are counted now by the same rule (R6L-4):
// the review's own list was taken when it was raised, and a lane that became responsible later was never required.
function required(run,event){
  if(event?.kind!=='dispatch_review'||lanes.all(run).length<2)return [];
  const audit=require('./acceptance-audit.cjs'),now=audit.shared(run),detail=audit.laneDetail(run),out=new Map();
  for(const i of event.issues||[])if(SHARED.includes(i.kind)&&text(i.affected?.[0])&&!out.has(i.affected[0])){
    const item=now.find(x=>x.kind===i.kind&&x.affected[0]===i.affected[0]);
    out.set(i.affected[0],{criterionId:i.affected[0],issueKey:i.key,lanes:item?detail(item).relevantLanes:i.detail?.relevantLanes||(i.detail?.lanes||[]).map(l=>l.id)});
  }
  return [...out.values()];
}
// The row standing for one lane of one review: the ruling's own row, or the row that replaced it.
function standing(rows,eventId,criterionId,lane){
  let row=rows[hash(JSON.stringify(['dispose',eventId,criterionId,lane]))];
  while(row?.replacedBy&&rows[row.replacedBy])row=rows[row.replacedBy];
  return row||null;
}
const brief=need=>need.map(n=>'條文 '+n.criterionId+' 的相關線 '+n.lanes.join('、')).join('；');
// The decision guide of a shared review (watch-flow guide).
const instructions=need=>'這件是多線共用審查，reply 或 reject 要附 '+FORMAT+'。'+brief(need)+'。程式逐線送達，各線自己登記回執，一條線確認不會結掉別線。';
// Every gap of decision.laneDispositions, named together with the decision's other gaps (task-policy decision).
// covered: lanes that already have a standing row, when the supervisor adds the rest to an answered review (dispose).
function gaps(run,event,d,covered=new Set()){
  const need=required(run,event),list=d.laneDispositions,out=[];
  if(!need.length||!['reply','reject'].includes(d.disposition)){
    if(list!==undefined)out.push(need.length?'laneDispositions 要配 reply 或 reject 才會逐線送達；這次不分派就拿掉 laneDispositions 改用 observe':
      'laneDispositions 只用在多線任務的 acceptance_supervisor 或 acceptance_rework 審查，這件請拿掉');
    return out;
  }
  if(!Array.isArray(list)||!list.length)return [FORMAT+'。'+brief(need)];
  const ids=need.map(n=>n.criterionId),all=lanes.all(run),seen=new Set();
  list.forEach((e,i)=>{
    const at='laneDispositions 第 '+(i+1)+' 筆',id=e?.criterionId===undefined&&ids.length===1?ids[0]:e?.criterionId;
    out.push(...entryGaps(e,at,all));
    if(!e||typeof e!=='object'||Array.isArray(e))return;
    if(!ids.includes(id))out.push(at+'的 criterionId 要寫這件審查的條文 '+ids.join('、'));
    if(!all.some(l=>l.id===e.lane))out.push(at+'的 lane 要寫既有的線 '+all.map(l=>l.id).join('、'));
    if(seen.has(JSON.stringify([id,e.lane])))out.push(at+'重複：條文 '+id+' 的 '+e.lane+' 已有一筆');
    seen.add(JSON.stringify([id,e.lane]));
  });
  for(const n of need){
    const missing=n.lanes.filter(lane=>!seen.has(JSON.stringify([n.criterionId,lane]))&&!covered.has(JSON.stringify([n.criterionId,lane])));
    if(missing.length)out.push('laneDispositions 缺條文 '+n.criterionId+' 的 '+missing.join('、')+'：每條相關線各寫一筆知悉、交辦或補驗');
  }
  return out;
}
// The content of one ruling for one lane: what to do, the instruction and who takes it.
function entryGaps(e,at,all){
  if(!e||typeof e!=='object'||Array.isArray(e))return [at+'要寫成物件。'+FORMAT];
  const out=[],extra=Object.keys(e).filter(k=>!ENTRY.includes(k));
  if(extra.length)out.push(at+'有未定義的欄位 '+extra.join('、')+'，只能用 '+ENTRY.join('、'));
  if(!ACTIONS[e.action])out.push(at+'的 action 要寫 acknowledge、assign 或 reverify');
  else if(e.action!=='acknowledge'&&!text(e.instruction))out.push(at+'是'+ACTIONS[e.action]+'，要在 instruction 寫給該線的指令');
  if(e.instruction!==undefined&&!text(e.instruction))out.push(at+'的 instruction 要寫文字，知悉不寫就沿用原指令');
  if(e.assignee!==undefined&&!handler(all,e.assignee))out.push(at+'的 assignee 要寫既有的線或該線執行者 '+all.map(l=>l.id).join('、'));
  return out;
}
// Writes the rows of an applied decision: one per lane and criterion, keyed by the event, so a restart writes nothing new.
// A later event's ruling for the same lane and criterion takes over an open row; the old row stays with supersededBy.
function dispose(run,event,d){
  const need=required(run,event);
  if(!need.length||!Array.isArray(d.laneDispositions))return [];
  const task=lanes.taskRun(run);
  return lanes.withTaskLock(task,'lane-schedule.lock',()=>{
    const rows=read(task),made=make(rows,task,event,d,need);
    save(task,rows);
    return made;
  });
}
// The rows of one ruling, under the caller's lock: an applied decision (dispose) or a ruling the supervisor adds to a
// review answered without one (update dispose with eventId). Each row keeps the lanes its review had to cover (release).
function make(rows,task,event,d,need){
  const all=lanes.all(task),basis=relevant(task);
  return d.laneDispositions.map(e=>{
    const id=e.criterionId??need[0].criterionId,n=need.find(n=>n.criterionId===id),key=hash(JSON.stringify(['dispose',event.id,id,e.lane]));
    const owner=(handler(all,e.assignee??e.lane)||{id:e.lane}).id,instruction=text(e.instruction)?e.instruction:d.reply,now=standing(rows,event.id,id,e.lane);
    // A restart writes the same ruling again and gets the standing row back. A different ruling for a lane that already has
    // one is refused with the way to reassign it (R6L-8): returning the old row reported a change that was never made.
    const same=row=>row&&row.action===e.action&&row.owner===owner&&row.instruction===instruction;
    if(now&&(same(rows[key])||same(now)))return now;
    if(now)check(false,'條文 '+id+' 給 '+e.lane+' 線的分線處置已有一筆（'+label(now)+'），這次的內容不同。'+(now.state==='closed'?'這筆已結案，新的指令在下一件審查裁決':
      '改派執行 supervise.cjs cross-lane '+task+' <JSON 檔>，內容 {"operation":"dispose","replaces":"'+now.key+'","reason":"改派理由","action":"'+e.action+'","instruction":"給該線的指令","assignee":"'+owner+'"}'));
    for(const old of Object.values(rows))if(old.disposition&&old.state!=='closed'&&old.criterionId===id&&old.lane===e.lane){old.state='closed';old.supersededBy=key;}
    return rows[key]=create(key,{eventId:event.id,issueKey:n?.issueKey||null,relevantLanes:n?.lanes||[],criterionId:id,lane:e.lane},owner,e.action,instruction,basis,task);
  });
}
// The review main's watcher told a shared fact in: waiting for its ruling, queued, or answered (resolved).
function review(task,match){
  let s={};try{s=JSON.parse(fs.readFileSync(path.join(task,'daemon-state.json'),'utf8'));}catch{}
  for(const event of [s.pending,...(s.eventQueue||[])])if(event&&match(event))return {event,pending:true};
  const done=Object.values(s.resolved||{}).map(v=>v?.event).find(e=>e&&match(e));
  return done?{event:done,pending:false}:null;
}
// Lifting a shared hold (rework.cjs decide or waive) waits for a ruling of every relevant lane on the review that told the
// fact (R5L-2): observing that review and then deciding would release every lane with no lane but main told anything.
// The executor's research and research-reuse end the same review (R5L-4); its refusal says what to ask the supervisor.
// Older runs and one-lane tasks lift as before.
function release(run,binding,criterionId,kind,by='supervisor'){
  if(binding.workflowVersion!==11||binding.workflowRevision!==4||lanes.all(run).length<2)return;
  const item=require('./acceptance-audit.cjs').shared(run).find(i=>i.kind===kind&&i.affected[0]===criterionId);
  if(!item)return;
  const task=lanes.taskRun(run),key=require('./dispatch-audit.cjs').issueKey(item);
  const rows=Object.values(read(task)).filter(r=>r.disposition&&r.issueKey===key);
  // Required lanes are counted now (R6L-4): a lane that became responsible after the review needs its own ruling.
  const owner=responsible(task,criterionId),need=require('./acceptance-audit.cjs').laneDetail(task)(item).relevantLanes;
  const missing=need.filter(lane=>!rows.some(r=>r.lane===lane)),stale=rows.filter(r=>r.state==='needsSupervisor');
  if(rows.length&&!missing.length&&!stale.length)return;
  const found=review(task,e=>(e.issues||[]).some(i=>i.key===key)),cmd='執行 supervise.cjs cross-lane '+task+' <JSON 檔>，內容 ';
  // Codex applies a submitted ruling in main's watcher, and the review waits until then (R6L-3): the step is to wait.
  let submitted=null;if(found?.pending)try{submitted=require('./decision-commit.cjs').readSnapshot(task,found.event.id)?.decision||null;}catch{}
  if(submitted&&['reply','reject'].includes(submitted.disposition)&&Array.isArray(submitted.laneDispositions))
    throw Error('條文 '+criterionId+' 這一輪的共用審查 '+found.event.id+' 的裁決已提交，監看套用中，各線的分線處置還沒寫入。下一步：稍候用同一個指令重跑。');
  const each=missing.map(lane=>({lane,action:'acknowledge、assign 或 reverify',instruction:'給該線的指令'})),named=missing.map(l=>l===owner?l+'（目前的主責線）':l).join('、');
  const add=missing.length&&found&&(!found.pending||submitted)?(submitted?'等監看套用已提交的裁決後':'')+cmd+JSON.stringify({operation:'dispose',eventId:found.event.id,reason:'監督的處置說明',laneDispositions:each}):null;
  const step=[...stale.map(r=>cmd+'{"operation":"dispose","replaces":"'+r.key+'","action":"acknowledge、assign 或 reverify","instruction":"給該線的指令"}'),...(add?[add]:[])].join('，並')||
    (!found?'等整合線監看送出條文 '+criterionId+' 的共用審查，用 reply 或 reject 回覆並附 laneDispositions':
    '用 reply 或 reject 回覆 '+found.event.id+' 並附 laneDispositions '+JSON.stringify(each)+'，裁決套用後各線會收到自己的分線處置');
  throw Error('條文 '+criterionId+' 這一輪的共用審查'+(found?' '+found.event.id+' ':'')+(stale.length?'有失效的分線處置還沒重評（'+stale.map(r=>r.lane).join('、')+'）'+(missing.length?'，也還沒有 '+named+' 的分線處置':''):
    '還沒有逐線處置'+(rows.length&&missing.length?'，缺 '+named:''))+(by==='executor'?'，登記研究會結束這件共用審查，各線會在不知道該做什麼的情況下進入下一步。下一步：用 question 事件請監督先逐線裁決，監督要'+step+'。各線的分線處置登記後再執行這個指令。':
    '，解除擋派會讓各線在不知道該做什麼的情況下放行。下一步：'+step+'，之後再執行這個指令。'));
}
function create(key,origin,owner,action,instruction,basis,task){
  return {key,disposition:true,...origin,owner,action,instruction,basis:basis(origin.criterionId),responsible:responsible(task,origin.criterionId),
    evidence:[],updates:[],createdAt:new Date().toISOString(),state:'assigned'};
}
// What the handler of a disposition row does next, in the words of the lane notice and of every refusal.
function next(row,run){
  const line=lanes.all(run).find(l=>l.id===row.owner),cmd=(op,more='')=>'在 '+row.owner+' 線對話執行 supervise.cjs cross-lane '+(line?.run||row.owner+' 線的 RUN')+' <JSON 檔>，內容 {"key":"'+row.key+'","operation":"'+op+'"'+more+'}';
  if(row.supersededBy)return '這筆已由新事件的處置 '+row.supersededBy+' 取代，改處理那一筆';
  if(row.replacedBy)return '這筆已由監督重評為 '+row.replacedBy+'，改處理那一筆';
  if(row.state==='closed')return '這筆已結案，不必再登記';
  if(row.state==='needsSupervisor')return '這筆因'+(row.obsoleteReason||'條文或主責線改變')+'失效，等監督重評，接手線不必登記';
  if(row.state==='assigned')return cmd('receive')+(row.action==='acknowledge'?'，登記後這筆就結案':'，表示已收到');
  if(row.state==='received')return '開工時'+cmd('take');
  return '做完'+cmd('complete',',"evidence":["本案範圍內原件的絕對路徑"]'+(row.action==='reverify'?',"commit":"補驗的版本","outcome":"PASS 或 FAIL"':''));
}
// The lane notice of a disposition row (lane-schedule messages), or the supervisor's once the row became obsolete.
function notice(row,run){
  const what='監督對 '+row.eventId+' 的共同事實，條文 '+row.criterionId+'，給 '+row.lane+' 線的'+ACTIONS[row.action];
  if(row.state==='needsSupervisor'){
    // A change of responsible lane makes the new one relevant (R6L-4): it needs its own row besides the ruling again.
    const owner=responsible(run,row.criterionId),lacks=owner!==row.lane&&!standing(read(run),row.eventId,row.criterionId,owner);
    return '分線處置失效：'+what+'（接手 '+row.owner+'）因'+row.obsoleteReason+'失效，請重評。下一步執行 supervise.cjs cross-lane '+
      lanes.taskRun(run)+' <JSON 檔>，內容 {"operation":"dispose","replaces":"'+row.key+'","action":"acknowledge、assign 或 reverify","instruction":"給該線的指令","assignee":"接手的線，預設 '+row.lane+'"}'+
      (lacks?'。目前的主責線 '+owner+' 還沒有這件審查的分線處置，另執行同一個指令，內容 '+JSON.stringify({operation:'dispose',eventId:row.eventId,reason:'監督的處置說明',laneDispositions:[{lane:owner,action:'acknowledge、assign 或 reverify',instruction:'給該線的指令'}]}):'');
  }
  return '分線處置（'+ACTIONS[row.action]+'）：'+what+(row.owner!==row.lane?'，由 '+row.owner+' 線接手':'')+'。指令：'+row.instruction+'\n下一步：'+next(row,run)+'。只登記本線這一筆，不代別線確認。';
}
// One line per open row, for refusals that wait on them (task-policy confirm).
const STATES={assigned:'待接手線確認收到',received:'已收到未開工',taken:'已開工未完成',needsSupervisor:'失效待監督重評',needsOwner:'待指定主責線',integrate:'待整合線複驗',closed:'已結案'};
// A row another lane takes (assignee, or a reassignment through replaces) says whose it was in its notice's words (R7L-2),
// so two open rows of one lane on one criterion read differently in the close check, the run page and the overdue wake.
const label=row=>row.disposition?row.owner+' 線'+ACTIONS[row.action]+'條文 '+row.criterionId+'（'+
  (row.owner!==row.lane?'給 '+row.lane+' 線的'+ACTIONS[row.action]+'，由 '+row.owner+' 線接手，':'')+STATES[row.state]+'）':
  (row.owner||'待指定主責')+' 線'+(row.handoff?'交接':'跨線問題')+'條文 '+row.criterionId+'（'+(STATES[row.state]||row.state)+'）';
function read(run){
  if(!fs.existsSync(file(run)))return {};
  const rows=JSON.parse(fs.readFileSync(file(run),'utf8')),basis=relevant(run);
  for(const row of Object.values(rows)){
    if(row.disposition){
      if(row.state==='closed')continue;
      let why=row.basis!==basis(row.criterionId)?'條文或授權已變':null;
      if(!why){const now=responsible(run,row.criterionId);if(now!==row.responsible)why='主責線由 '+row.responsible+' 改為 '+now;}
      if(why){row.state='needsSupervisor';row.obsolete=true;row.obsoleteReason=why;}
      continue;
    }
    if(row.handoff){
      if(row.replacedBy)continue;
      // The reason stays on the row (R6I-13), so a refused step names the criterion or the files that changed.
      const moved=[...row.evidence,...row.updates.flatMap(i=>i.evidence)].filter(e=>{
        try{return hash(fs.readFileSync(e.path))!==e.sha256;}catch{return true;}
      }).map(e=>e.path);
      const why=[row.basis!==basis(row.criterionId)&&'條文 '+row.criterionId+' 的內容或授權已變',moved.length&&'原件已變（'+[...new Set(moved)].join('、')+'）'].filter(Boolean).join('，');
      if(why){row.state='needsSupervisor';row.obsolete=true;row.obsoleteReason=why;}
      continue;
    }
    for(const c of row.cases){
      c.obsolete=c.basis!==basis(c.criterionId);
      if(c.regression&&[c.regression,...(c.regression.raw||[])].some(e=>{
        try{return hash(fs.readFileSync(e.path))!==e.sha256;}catch{return true;}
      }))delete c.regression;
    }
    if(row.state==='closed'&&row.cases.some(c=>!c.superseded&&(c.obsolete||!c.regression))){
      row.owner='main';row.state='integrate';
    }
  }
  return rows;
}
const pending=(run,lane)=>Object.values(read(run)).filter(row=>row.owner===lane&&(row.handoff||row.disposition?!['needsSupervisor','closed'].includes(row.state):['assigned','integrate'].includes(row.state)));
const open=run=>Object.values(read(run)).filter(row=>row.state!=='closed');
// The rows only the supervisor acts on next: an obsolete row to rule again, a handoff between two lanes to pass on, an
// escalated issue, an issue with no responsible lane yet. The lane notices send them to the supervisor (lane-schedule.cjs)
// and the whole-task stall check reads them as the supervisor's (stall.cjs).
const forSupervisor=row=>['needsOwner','needsSupervisor'].includes(row.state);
function save(task,rows){
  const out=JSON.stringify(rows,null,2)+'\n',p=file(task);
  if(!fs.existsSync(p)||fs.readFileSync(p,'utf8')!==out){const tmp=p+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,out);fs.renameSync(tmp,p);}
}
// The lane's clock (instructions.cjs) writes each overdue wake of a row waiting for the lane's receipt on the row itself:
// overdue.misses (1 or 2) and overdue.at (the last wake), so the run page and the monitoring center can tell which row ran
// out of time, and the whole-task stall check (stall.cjs, R5L-5) can tell Jay of a row left waiting after the second.
// Only that field is written, on the stored row.
function woke(run,key,item){
  const task=lanes.taskRun(run);
  lanes.withTaskLock(task,'lane-schedule.lock',()=>{
    const rows=fs.existsSync(file(task))?JSON.parse(fs.readFileSync(file(task),'utf8')):{};
    if(rows[key]){rows[key].overdue={misses:item.misses,at:new Date(item.wokeAt).toISOString()};save(task,rows);}
  });
}
function update(run,input){
  const b=JSON.parse(fs.readFileSync(path.join(run,'binding.json'),'utf8')),task=lanes.taskRun(run);
  // R6I-13: the commit a lane registers on a cross-lane record (a handoff, a minimal reproduction, a fix) is kept as the
  // full commit in a revision-4 task, resolved once by acceptance-audit entryCommit. The lane notice shows it, and later
  // steps and receipts copy it exactly. An old task keeps what was written.
  if(['handoff','report','fix'].includes(input?.operation)&&text(input.commit))
    input={...input,commit:require('./acceptance-audit.cjs').entryCommit(run,b,input.commit,{id:'跨線'+{handoff:'交接',report:'待辦',fix:'修正'}[input.operation],field:'commit'})};
  const roots=b.allowedRoots.map(r=>fs.realpathSync(r));
  function proof(paths){
    check(Array.isArray(paths)&&paths.length,'跨線處理須附可讀原件路徑');
    return paths.map(p=>{
      check(text(p)&&path.isAbsolute(p),'原件須為絕對路徑');
      const f=fs.realpathSync(p);check(roots.some(r=>{const v=path.relative(r,f);return v!=='..'&&!v.startsWith('../')&&!path.isAbsolute(v);}), '證據不在本案範圍');
      return {path:f,sha256:hash(fs.readFileSync(f))};
    });
  }
  const caller=b.platform==='codex'?process.env.CODEX_THREAD_ID:process.env.CLAUDE_SESSION_ID;
  const supervisor=()=>require('./contract-state.cjs').supervisorOnly(b);
  const authority=lane=>{const owner=lanes.all(run).find(l=>l.id===lane);check(owner&&(!caller||caller===owner.executorId||caller===b.supervisorId||caller===b.toolSessionId),'須由目前主責線處理');};
  return lanes.withTaskLock(task,'lane-schedule.lock',()=>{
    const rows=read(task),table=require('./segments.cjs').read(task)||[];
    if(input.operation==='handoff'){
      const sender=b.lane?.id||'main',owner=lanes.all(task).find(l=>l.id===input.owner);
      check(owner&&owner.id!==sender&&text(input.commit)&&text(input.reason),'交接需指定既有收件線、版本與用途');
      check(caller&&[b.executorId,b.supervisorId,b.toolSessionId].includes(caller),'由原線或監督交接');
      const basis=relevant(task)(input.criterionId),evidence=proof(input.evidence);
      check(basis&&table.some(s=>s.criteria.includes(input.criterionId)),'無效條文');
      const key=hash(JSON.stringify(['handoff',sender,owner.id,basis,input.criterionId,input.commit,evidence.map(i=>i.sha256).sort()]));
      const relay=sender!=='main'&&owner.id!=='main';
      if(!rows[key])rows[key]={key,handoff:true,sender,owner:owner.id,commit:input.commit,criterionId:input.criterionId,
        basis,reason:input.reason,evidence,updates:[],createdAt:new Date().toISOString(),state:relay?'needsSupervisor':'assigned'};
      else check(rows[key].reason===input.reason,'同一交件的指令不同，保留原件並請監督核對');
      if(input.replaces){
        check([b.supervisorId,b.toolSessionId].includes(caller),'交件失效後的換件須監督核定');
        const old=rows[input.replaces];
        check(old?.handoff&&old.obsolete&&old.key!==key&&old.sender===sender&&old.owner===owner.id&&
          old.criterionId===input.criterionId&&!rows[key].obsolete,'新舊交件的來源、目的線及條文須對應');
        check(!old.replacedBy||old.replacedBy===key,'已有指定替代件');
        old.replacedBy=key;old.state='closed';old.replacedByActor=caller;
      }
      input={...input,key};
    }else if(input.operation==='dispose'){
      // The supervisor rules the lanes of a review answered without a ruling (eventId, so release can lift the hold), or
      // rules an obsolete row again (replaces); the old record stays either way.
      check(caller&&[b.supervisorId,b.toolSessionId].includes(caller),'分線處置由監督登記或重評');supervisor();
      if(input.replaces===undefined){
        const found=review(task,e=>e.id===input.eventId),need=found?required(task,found.event):[];
        check(need.length,'eventId 要寫整合線送出的多線共用審查（acceptance_supervisor 或 acceptance_rework），查無 '+input.eventId);
        check(!found.pending,'這件還在等裁決，直接用 reply 或 reject 回覆並附 laneDispositions');
        check(text(input.reason),'reason 寫監督的處置說明，知悉沒寫指令時各線讀到的就是這段');
        const covered=new Set(need.flatMap(n=>n.lanes.filter(lane=>standing(rows,found.event.id,n.criterionId,lane)).map(lane=>JSON.stringify([n.criterionId,lane]))));
        const problems=gaps(task,found.event,{disposition:'reply',laneDispositions:input.laneDispositions},covered);
        check(!problems.length,problems.join('；'));
        const made=make(rows,task,found.event,{reply:input.reason,laneDispositions:input.laneDispositions},need);
        save(task,rows);
        return made;
      }
      // replaces rules an obsolete row again, or reassigns a row still open (R6L-8: a lane that never answers could not be
      // handed to anyone else). A reassignment names its reason; the old row keeps who reassigned it, why and when.
      const old=rows[input.replaces],all=lanes.all(task),stale=old?.disposition&&old.obsolete&&old.state==='needsSupervisor';
      const reassign=old?.disposition&&!old.obsolete&&['assigned','received','taken'].includes(old.state);
      check(stale||reassign,'replaces 要寫已失效、等監督重評的分線處置列，或還沒結案、要改派的分線處置列；'+(old?.disposition?next(old,task):'查無這筆分線處置'));
      check(!reassign||text(input.reason),'改派還沒失效的分線處置要寫 reason（改派理由），程式記下改派者、理由與時間');
      const {operation:_op,replaces:_old,reason:_why,...entry}=input,problems=entryGaps(entry,'重評',all);
      check(!problems.length,problems.join('；')+'。'+FORMAT.replace('每條相關線寫一筆 {criterionId, lane, ','重評時寫 {"operation":"dispose", "replaces", '));
      const key=hash(JSON.stringify(['dispose',old.eventId,old.criterionId,old.lane,old.key]));
      rows[key]=create(key,{eventId:old.eventId,issueKey:old.issueKey,relevantLanes:old.relevantLanes||[],criterionId:old.criterionId,lane:old.lane,replaces:old.key},
        (handler(all,input.assignee??old.lane)||{id:old.lane}).id,input.action,text(input.instruction)?input.instruction:old.instruction,relevant(task),task);
      old.replacedBy=key;old.state='closed';old.replacedByActor=caller;old.replacedAt=rows[key].createdAt;
      if(text(input.reason))old.replacedReason=input.reason.trim();
      input={...input,key};
    }else if(rows[input.key]?.disposition){
      // Only the handler's own executor, in its own run, confirms its row: one lane's reading never closes another's.
      const row=rows[input.key],op=input.operation,line=lanes.all(task).find(l=>l.id===row.owner);
      check(caller&&line&&caller===line.executorId&&line.run===run,'這筆分線處置只由 '+row.owner+' 線的執行者在自己的 RUN 登記，別線或監督不能代為確認。'+next(row,task));
      const steps=row.action==='acknowledge'?{receive:['assigned','closed']}:{receive:['assigned','received'],take:['received','taken'],complete:['taken','closed']};
      if(row.updates.some(i=>i.operation===op))return row;
      check(steps[op]&&steps[op][0]===row.state,'分線處置依序登記 '+Object.keys(steps).join('、')+'。'+next(row,task));
      if(op==='take')check(!require('./lane-schedule.cjs').holds(task)&&(!line.seat||line.seat.state==='active')&&!fs.existsSync(path.join(run,'STOP')),
        '暫停或未取得席位不得開工，恢復或取得席位後再登記 take');
      const record={operation:op,actor:caller,at:new Date().toISOString(),...(text(input.note)?{note:input.note}:{})};
      if(op==='complete'){
        record.evidence=proof(input.evidence);
        if(row.action==='reverify'){
          check(text(input.commit)&&['PASS','FAIL'].includes(input.outcome),'補驗完成要寫實測的 commit 與 outcome（PASS 或 FAIL）');
          Object.assign(record,{commit:input.commit,outcome:input.outcome});
        }
      }
      row.updates.push(record);row.state=steps[op][1];
    }else if(rows[input.key]?.handoff){
      const row=rows[input.key],op=input.operation;
      const line=lanes.all(task).find(l=>l.id===row.owner);
      // Same judgement as before; the refusal names which of the receiving lane, the files, the criterion or the
      // version changed, and the next step for each (R6I-13).
      const drift=[!line&&'收件線 '+row.owner+' 已不在本案的線清單，請監督核對後交接給現有的線',
        row.obsolete&&(row.replacedBy?'這筆交件已由 '+row.replacedBy+' 取代，改用新交件的 key 登記':
          (row.obsoleteReason||'原件或條文已變')+'，請監督核對，確實要換件時由監督重新交接並附 replaces: '+row.key),
        row.commit!==input.commit&&'版本不符，交接紀錄的 commit 是 '+row.commit+'，這次寫的是 '+(text(input.commit)?input.commit:'（未填）')+
          '。交回的是同一個提交時 commit 照抄 '+row.commit+'，要交接的確實是另一個版本時由原線重新交接'].filter(Boolean);
      check(!drift.length,'跨線交接 '+row.key+' 核對不符：'+drift.join('；'));
      if(op==='relay'){check(caller&&[b.supervisorId,b.toolSessionId].includes(caller),'跨線須由監督轉交');supervisor();}
      else check(caller===line.executorId&&line.run===run,'僅限原收件線回覆');
      const evidence=proof(input.evidence),prior=row.updates.find(i=>i.operation===op);
      if(prior){
        check(JSON.stringify(prior.evidence)===JSON.stringify(evidence),'同一步回執不同，保留原紀錄');
        return row;
      }
      const transition={relay:['needsSupervisor','assigned'],receive:['assigned','received'],take:['received','taken'],complete:['taken','closed']}[op];
      check(transition&&transition[0]===row.state,'依序登記監督轉交、實收、接手與完成');
      if(op==='take'||op==='relay')check(!require('./lane-schedule.cjs').holds(task)&&
        (op==='relay'||(!line.seat||line.seat.state==='active')&&!fs.existsSync(path.join(run,'STOP'))),'暫停或未取得席位不得啟動');
      check(!evidence.some(e=>[...row.evidence,...row.updates.flatMap(i=>i.evidence)].some(v=>v.sha256===e.sha256)),'回執須附此步獨立原件');
      row.updates.push({operation:op,actor:caller,at:new Date().toISOString(),evidence});
      row.state=transition[1];
    }else if(input.operation==='report'){
      for(const k of ['criterionId','commit','premise','input','expected','actual','mergeDiff'])check(text(input[k]),'最小重現須寫 '+k);
      check(Array.isArray(input.affected)&&input.affected.length,'列出牽涉的區段');
      const changed=input.affected.map(id=>{const s=table.find(s=>s.id===id);check(s,'查無受影響區段 '+id);return s;});
      check(table.some(s=>s.criteria.includes(input.criterionId)),'無效條文');
      const basis=relevant(task)(input.criterionId);check(basis,'跨線待辦所指條文已失效');
      const signature=hash(JSON.stringify([input.commit,input.premise.trim()]));
      let row=rows[signature];
      const evidence=proof(input.evidence);
      if(!row)row=rows[signature]={key:signature,criterionId:input.criterionId,commit:input.commit,premise:input.premise.trim(),
        input:input.input,expected:input.expected,actual:input.actual,mergeDiff:input.mergeDiff,affected:[],evidence:[],cases:[],updates:[],state:'assigned',owner:null};
      const key=hash(JSON.stringify([input.criterionId,input.input,input.expected,basis]));
      let entry=row.cases.find(c=>c.key===key);
      if(!entry){
        for(const c of row.cases)if(c.obsolete&&c.criterionId===input.criterionId&&c.input===input.input)c.superseded=key;
        row.cases.push(entry={key,criterionId:input.criterionId,basis,obsolete:false,input:input.input,expected:input.expected,observations:[],affected:[],evidence:[]});
        if(row.state==='closed'){row.state='assigned';row.owner=null;row.supervisorAssigned=false;}
      }
      // A failed outcome belongs to the original bytes, regardless of attachment name or reporting lane.
      const hashes=evidence.map(e=>e.sha256);
      for(const item of entry.observations)item.evidenceHashes??=entry.evidence.map(e=>e.sha256);
      const priorResults=entry.observations.filter(item=>item.actual===input.actual);
      const newFailure=!priorResults.length||hashes.some(h=>!priorResults.some(item=>item.evidenceHashes.includes(h)));
      let observation=priorResults.find(item=>item.mergeDiff===input.mergeDiff);
      if(!observation)entry.observations.push(observation={actual:input.actual,mergeDiff:input.mergeDiff,evidenceHashes:[]});
      observation.evidenceHashes=[...new Set([...observation.evidenceHashes,...hashes])];
      if(entry.regression&&(newFailure||input.affected.some(id=>!entry.regression.affected.includes(id)))){
        (entry.priorRegressions??=[]).push(entry.regression);
        delete entry.regression;
        if(row.state==='closed'){row.owner='main';row.state='integrate';}
      }
      entry.affected=[...new Set([...entry.affected,...input.affected])];
      row.affected=[...new Set([...row.affected,...input.affected])];
      for(const list of [entry.evidence,row.evidence])for(const e of evidence)if(!list.some(old=>old.sha256===e.sha256&&old.path===e.path))list.push(e);
      if(!row.supervisorAssigned&&['assigned','needsOwner'].includes(row.state)){
        const responsible=input.interface?table.filter(s=>s.interfaces?.includes(input.interface)):row.affected.map(id=>table.find(s=>s.id===id));
        const owners=new Set(responsible.map(s=>s.lane||'main'));
        row.owner=owners.size===1?[...owners][0]:null;
        row.state=row.owner?'assigned':'needsOwner';
      }
      input={...input,key:signature};
    }else{
      const row=rows[input.key];check(row,'查無跨線待辦');
      if(input.operation==='assign'){
        supervisor();check(lanes.all(task).some(l=>l.id===input.owner),'指定一條已開線主責');
        row.owner=input.owner;row.state='assigned';row.supervisorAssigned=true;
      }else{
        const evidence=proof(input.evidence);check(text(input.reason),'說明新證據解了哪個待辦');
        const k=hash(JSON.stringify([input.operation,input.commit,input.input||null,input.caseKey||null,input.regression?proof([input.regression])[0].sha256:null,evidence.map(e=>e.sha256)]));
        const prior=row.updates.find(u=>u.key===k);
        if(prior){authority(prior.actor||row.owner);return row;}
        const actor=row.owner;authority(actor);
        if(input.operation==='fix'){
          check(row.state==='assigned'&&text(input.commit),'主責區段要交修正的提交');
          row.owner='main';row.state='integrate';row.fixCommit=input.commit;
        }else if(input.operation==='close'){
          const candidates=row.cases.filter(c=>!c.superseded&&!c.obsolete&&(input.caseKey?c.key===input.caseKey:c.input===input.input));
          check(candidates.length===1,'請指定原輸入，若同輸入有不同預期需指定 caseKey');
          const c=candidates[0];
          check(row.state==='integrate'&&actor==='main'&&text(input.commit)&&input.input===c.input&&text(input.mergeDiff),'要有整合線用原輸入驗證實際整合版與合併差異');
          // Whether this is the original failing candidate, and whether the fix is that same commit, are asked of the task
          // repo (sameCommit): compared as text, an abbreviation of the failing candidate passed as another commit (R6I-13).
          const same=(x,y)=>require('./acceptance-audit.cjs').sameCommit(run,b,x,y);
          check(!same(input.commit,row.commit)||same(row.fixCommit,row.commit),'修正提交已變，不能以原失敗候選宣稱複驗通過。這次寫的 commit '+input.commit+
            ' 就是跨線待辦登記的原失敗候選 '+row.commit+'，修正提交是 '+row.fixCommit+'。請在含修正提交的實際整合版用原輸入重跑，commit 寫那個整合版');
          const record=proof([input.regression])[0],receipt=JSON.parse(fs.readFileSync(record.path,'utf8'));
          const retired=(c.priorRegressions||[]).flatMap(reg=>[reg,...reg.raw||[]]);
          const previous=new Set([...row.evidence,...row.updates.filter(u=>u.operation!=='close').flatMap(u=>u.evidence),...retired].map(e=>e.sha256));
          // Same judgement as before, one line per item that does not match, with both values and what to copy (R6I-13).
          const shown=v=>text(v)?v:'（未填）',wrong=[previous.has(record.sha256)&&'回執 '+record.path+' 是先前用過的原件，要附這次實跑的新回執',
            receipt.outcome!=='PASS'&&'outcome 是 '+shown(receipt.outcome)+'，要是 PASS',
            receipt.commit!==input.commit&&'版本不符，回執的 commit 是 '+shown(receipt.commit)+'，這次 close 寫的是 '+input.commit+'，兩處要同一種寫法，回執記的是這次實跑的整合版時 close 的 commit 照抄 '+shown(receipt.commit),
            receipt.fixCommit!==row.fixCommit&&'修正提交不符，回執的 fixCommit 是 '+shown(receipt.fixCommit)+'，跨線待辦登記的是 '+row.fixCommit+'，回執的 fixCommit 照抄 '+row.fixCommit,
            ...['input','expected','criterionId'].map(k=>receipt[k]!==c[k]&&'條文或原輸入不符，回執的 '+k+' 是 '+shown(receipt[k])+'，原案例是 '+c[k]),
            !text(receipt.environment)&&'回執要寫 environment',
            !(Array.isArray(receipt.affected)&&c.affected.every(id=>receipt.affected.includes(id)))&&'回執的 affected 要涵蓋 '+c.affected.join('、')].filter(Boolean);
          check(!wrong.length,'回歸回執須為本次實跑、已通過、涵蓋修正提交與影響範圍：'+wrong.join('；'));
          const raw=proof(receipt.evidence);
          check(raw.every(e=>!previous.has(e.sha256)&&e.sha256!==record.sha256)&&raw.every(e=>evidence.some(item=>e.path===item.path&&e.sha256===item.sha256)),
            '須附新的回歸實測原件；原失敗、修正附件或回執本身不能當本次通過原件');
          // Every case closes on the same commit, however each receipt spelled it; another commit still leaves it open.
          c.regression={...record,raw,outcome:receipt.outcome,commit:receipt.commit,fixCommit:receipt.fixCommit,environment:receipt.environment,affected:receipt.affected};row.state=row.cases.every(c=>c.superseded||!c.obsolete&&same(c.regression?.commit,input.commit))?'closed':'integrate';
        }
        else if(input.operation==='escalate'){
          check(['purpose','safety','efficiency','authority','research'].includes(input.impact)&&text(input.authority),'列出影響的目的、安全、效率、授權或研究升級依據');
          row.state='needsSupervisor';row.owner=null;
        }else throw Error('未知跨線操作');
        row.updates.push({key:k,operation:input.operation,actor,commit:input.commit,evidence,reason:input.reason,impact:input.impact,authority:input.authority});
      }
    }
    save(task,rows);
    return rows[input.key];
  });
}
module.exports={pending,open,forSupervisor,update,woke,required,gaps,dispose,release,notice,label,responsible,instructions,ACTIONS,STATES};
