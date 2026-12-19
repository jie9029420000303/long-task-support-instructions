'use strict';
// Lanes (Jay 2026-12-02 1A, 2B, 3A, 4A;「長任務監督如果要多段同時開工 應該要每一段開一個執行主線對話」). One supervised
// task can run several executor mainlines at once. Before, a run bound one executor, so every segment open at the same
// time went into one context: WebRPA's mainline compacted 23 times in about 22 hours. The run folder is the integrating
// lane (id main), whose mainline merges, deploys and submits. Every other lane is one segment in a conversation of its own
// (Jay 2026-12-03 1A, 2A: the first version gave a lane several segments, and WebRPA's lane b with three of them compacted
// 16 times in 15 hours, as often as the single mainline before). Its id is the segment's, it ends when the segment has
// passed, and the next segment gets a new conversation. A lane is a folder RUN/lanes/<id> that the watcher, the dispatch
// audit and the supervisor's commands treat as a run of its own,
// with its own watcher state, deliveries, dispatch snapshot and model routes. What belongs to the task stays one copy in
// the run folder and every lane reads and writes it there (taskFile). A run without lanes is the single lane main.
const fs=require('node:fs');
const path=require('node:path');
const MAIN='main',REGISTRY='lanes.json',ID=/^[A-Za-z0-9][A-Za-z0-9_-]*$/;
// The task's own records. The contract itself never changes after init and each lane keeps a copy for its hash check.
const TASK_FILES=new Set([REGISTRY,'lane-handoffs.jsonl','contract-amendments.jsonl','amend-request.json','amend-results','contract-update.lock',
  'source-relocations.json','pending-decisions.json','pending-decisions.lock','segments.json','efficiency.json','production.json','intake.json',
  'prior-art.json','acceptance-history.jsonl','formal-cases.json','formal-receipts','login-status.json','pause-history.jsonl',
  'deploy.json','smoke-runs.jsonl','deploy-checks.jsonl','live-tests.json']);
// Switches that stop or pause the whole task are written into every lane, so each watcher reads them where it always did.
const SWITCHES=['STOP','PAUSED.json'];
const need=(ok,message)=>{if(!ok)throw Error(message);};
const read=(file,fallback)=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return fallback;}};
function save(file,value){const temp=file+'.'+process.pid+'.tmp';fs.writeFileSync(temp,JSON.stringify(value,null,2)+'\n');fs.renameSync(temp,file);}
function laneOf(run){return read(path.join(run,'binding.json'),{})?.lane||null;}
function taskRun(run){return laneOf(run)?.task||run;}
function taskFile(run,name){return path.join(TASK_FILES.has(name)?taskRun(run):run,name);}
// The amendment journal is one per task (TASK_FILES), so the hash it was last checked against is kept once, in the run
// folder's binding.json, and read from there on every check. Lanes copied it when they were opened and the next amendment
// stopped every other lane (WebRPA 2026-12-02); a watcher's binding held in memory goes stale the same way.
function contractState(run){return read(path.join(taskRun(run),'binding.json'),{})?.contractStateSha256||null;}
function registry(task){return read(path.join(task,REGISTRY),null)||{limit:1,confirmations:[],lanes:[]};}
// A segment has passed when every criterion of it is PASS or EXCLUDED in the task's acceptance, the integrating lane's
// snapshot (where the dashboard counts it too). A table about to be written is checked against the same snapshot.
function passedSegments(run,table=require('./segments.cjs').read(run)){
  const task=taskRun(run),main=read(path.join(task,'binding.json'),{}),segments=require('./segments.cjs');
  const items=require('./acceptance-audit.cjs').effectiveItems(task,read(path.join(task,main.dispatchAudit?.snapshot||'dispatch.json'),{}));
  return new Set((segments.progress(table,items)||[]).filter(item=>item.passed.length===item.criteria.length).map(item=>item.id));
}
// A lane whose segment has passed ends: its watcher stops and its seat frees. The conversation stays, not archived, so the
// supervisor can read it until the task ends (Jay 2026-12-03). A lane opened for several segments before that has no
// segment of its id and goes on as it was.
const FINISHED='segment passed';
function finish(run){
  const lane=laneOf(run);
  if(!lane)return false;
  const table=require('./segments.cjs').read(run)||[],assigned=table.filter(s=>s.lane===lane.id),passed=passedSegments(run,table);
  if(!assigned.length)return false;
  const legacy=assigned.length>1&&assigned.some(s=>s.id!==lane.id);
  const task=taskRun(run),main=read(path.join(task,'binding.json'),{});
  const items=require('./acceptance-audit.cjs').effectiveItems(task,read(path.join(task,main.dispatchAudit?.snapshot||'dispatch.json'),{}));
  const accepted=new Set(items.filter(i=>['PASS','EXCLUDED'].includes(i.status)).map(i=>i.id));
  if(!assigned.every(s=>passed.has(s.id)||legacy&&s.criteria.every(id=>accepted.has(id)||require('./lane-delivery.cjs').transferred(run,s.id,id))))return false;
  const reservation=registry(task).lanes.find(l=>l.id===lane.id)?.seat;
  if(reservation?.state==='reserved'||reservation?.requests?.length||require('./action-reservations.cjs').pending(run).length)return false;
  const pending=require('./lane-delivery.cjs').pending(run);
  if(pending.actionable.length||pending.waiting.length||require('./lane-coordination.cjs').open(run).some(i=>i.owner===lane.id))return false;
  const binding=read(path.join(run,'binding.json'),{}),packages=read(path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json'),{})?.packages||{};
  if(packages.ready?.length||packages.inFlight?.length||packages.returned?.some(p=>!p.integrated))return false;
  if(binding.workflowVersion===11&&!require('./watch-flow.cjs').closed(run,binding,read(path.join(run,'daemon-state.json'),{}),{kind:'progress'}))return false;
  fs.writeFileSync(path.join(run,'STOP'),new Date().toISOString()+' '+FINISHED+': '+lane.id+'\n');
  return true;
}
// A criterion of a passed segment failed again: its conversation takes the ruling, so its watcher may run again.
function reopen(laneRun){
  try{if(fs.readFileSync(path.join(laneRun,'STOP'),'utf8').includes(FINISHED))fs.unlinkSync(path.join(laneRun,'STOP'));}catch{}
}
// Lanes still working: the seats Jay confirmed count only these.
function open(task){return registry(task).lanes.filter(l=>l.seat?.state!=='yielded'&&!fs.existsSync(path.join(l.run,'STOP')));}
function readySegments(run){
  const task=taskRun(run),value=registry(task),schedule=require('./lane-schedule.cjs');
  const free=schedule.available(task,value),table=require('./segments.cjs').read(run)||[];
  if(!table.length||schedule.holds(task))return {segments:[],free};
  const state=require('./segment-actions.cjs').view(task,table);
  const starts=schedule.starts(task,table,state);
  return read(path.join(task,'binding.json'),{}).workflowRevision===4?{...starts,free}:{segments:starts.segments,free};
}
// Every lane of the task with its folder and executor, main first.
function all(run){
  const task=taskRun(run),main=read(path.join(task,'binding.json'),{});
  return [{id:MAIN,run:task,executorId:main.executorId,...(main.executorDesktopId?{executorDesktopId:main.executorDesktopId}:{}),environment:null},...registry(task).lanes];
}
// Writers of a shared read-modify-write record wait for each other. A lock appears with its writer already named: the pid
// is written to a file of the writer's own, which is linked to the lock's name, and the link fails while another writer
// holds it (decision-commit publishes the same way). The lock used to be created empty and written next, so a writer ended
// between the two left a lock naming nobody, and every writer waited a minute for it (r6 R6L-10, under the full suite).
// A lock whose writer has ended is taken over at once: a watcher ended by a signal inside its locked section leaves the
// file behind (r6 R6L-9). A lock naming nobody can only be one an older version left, and is taken over at once too.
const held=new Set();
function withTaskLock(run,name,work){
  const file=taskFile(run,name),until=Date.now()+15000,sleeper=new Int32Array(new SharedArrayBuffer(4));
  if(held.has(file))return work();
  const mine=file+'.'+process.pid+'.tmp';
  fs.writeFileSync(mine,JSON.stringify({pid:process.pid,at:Date.now()})+'\n');
  try{
    for(;;){
      try{fs.linkSync(mine,file);break;}
      catch(error){
        if(error.code!=='EEXIST')throw error;
        let owner=null;try{owner=JSON.parse(fs.readFileSync(file,'utf8'));}catch(e){if(e.code==='ENOENT')continue;}
        let alive=Boolean(owner?.pid);if(alive)try{process.kill(owner.pid,0);}catch(e){alive=e.code!=='ESRCH';}
        if(!alive){try{fs.unlinkSync(file);}catch{}continue;}
        need(Date.now()<until,'Another writer holds '+file+'（pid '+owner.pid+' 還在執行）。下一步：稍候用同一個指令重跑，持有的程序一直不結束時先查它是否卡住。');
        Atomics.wait(sleeper,0,0,50);
      }
    }
  }finally{try{fs.unlinkSync(mine);}catch{}}
  held.add(file);
  try{return work();}finally{held.delete(file);try{fs.unlinkSync(file);}catch{}}
}
// binding.json of the task and of every lane is read, changed and written under one lock, the task's contract-update.lock
// that amendments already hold to write it. A new lane, add-root and attach-dispatch used other locks or none, so a copy
// read before another writer's change was written back over it (r4_intake_formats 3, a root registered while a lane
// opened was missing from that lane).
const BINDING_LOCK='contract-update.lock';
function updateBinding(run,change){
  return withTaskLock(taskRun(run),BINDING_LOCK,()=>{
    const file=path.join(run,'binding.json'),value=JSON.parse(fs.readFileSync(file,'utf8')),result=change(value);
    save(file,value);
    return result;
  });
}
// How many lanes Jay confirmed (Jay 2026-12-02 2A): at the opening interview, or later for a running task (4A).
function confirm(run,input){return withTaskLock(taskRun(run),'lane-schedule.lock',()=>confirmLocked(run,input));}
function confirmLocked(run,input){
  const task=taskRun(run),value=registry(task);
  need(Number.isInteger(input?.limit)&&input.limit>=1,'limit 寫 Jay 確認的並行線數（含整合線，至少 1）');
  need(typeof input.quote==='string'&&input.quote.trim()&&!Number.isNaN(Date.parse(input.at||'')),'寫 Jay 確認線數的原話（quote）與時間（at）');
  need(input.limit>=open(task).length+1,'已經有 '+(open(task).length+1)+' 條線在做，線數不能低於它');
  value.limit=input.limit;value.confirmations.push({limit:input.limit,quote:input.quote.trim(),at:input.at});
  save(path.join(task,REGISTRY),value);
  return value;
}
// A new lane: one segment in a new conversation, its folder looking like a run bound to the new executor. The segment
// table names it as the segment's lane. The platform's supervise.cjs checks the executor conversation and passes what its
// watcher needs: the executor's binding fields (given the lane folder), the watcher's first state and the files it checks
// there. environment names the ENV- criterion of the test environment this lane has to itself (Jay 2026-12-02 2B);
// without one the lane hands its work to main.
function add(run,input,criterionIds,executor){return withTaskLock(taskRun(run),'lane-schedule.lock',()=>addLocked(run,input,criterionIds,executor));}
function addLocked(run,input,criterionIds,executor){
  const task=taskRun(run),value=registry(task),main=read(path.join(task,'binding.json'),null),segments=require('./segments.cjs'),table=segments.read(run)||[];
  need(main&&!main.lane,'Add lanes from the task run');
  const segment=table.find(item=>item.id===input?.id);
  need(segment&&!segment.lane&&!value.lanes.some(lane=>lane.id===input.id),'id 寫區段表裡還沒有對話的區段 ID（一個區段一個對話）：'+JSON.stringify(input?.id));
  const others=[main.executorId,main.supervisorId,...value.lanes.map(lane=>lane.executorId)];
  need(typeof executor.executorId==='string'&&executor.executorId&&!others.includes(executor.executorId),'executorId 要是這條線自己的執行對話，不能跟其他線或監督相同');
  need(open(task).length+2<=value.limit,'Jay 確認的線數是 '+value.limit+'，已經有 '+(open(task).length+1)+' 條在做；等區段通過空出位置，或先用 supervise.cjs lanes 記下 Jay 確認的新線數');
  need(input.environment===undefined||input.environment===null||(/^ENV-/.test(input.environment)&&criterionIds.includes(input.environment)),'environment 寫契約環境表裡這條線專用測試環境的條文 ID（ENV- 開頭）');
  if(main.workflowRevision===4)need(!require('./lane-schedule.cjs').holds(task),'暫停或停止中不得開線');
  if(segment.actions||segment.dependsOn?.length||main.workflowRevision===4){
    const state=require('./segment-actions.cjs').view(task,table);
    need(require('./lane-schedule.cjs').freshSegments(task,[segment],state).length,'區段尚無具備前置的已授權開工項');
  }
  const dir=path.join(task,'lanes',input.id);
  need(!fs.existsSync(dir),'Lane folder exists: '+dir);
  fs.mkdirSync(dir,{recursive:true});
  for(const name of ['contract.json','login-sites.json','格式摘要.md',...SWITCHES])if(fs.existsSync(path.join(task,name)))fs.copyFileSync(path.join(task,name),path.join(dir,name));
  for(const [name,content] of Object.entries(executor.files||{}))fs.writeFileSync(path.join(dir,name),content);
  const environment=input.environment||null,fields=executor.binding(dir);
  save(path.join(dir,'daemon-state.json'),executor.state);
  const lane={id:input.id,run:dir,executorId:executor.executorId,...(fields.executorDesktopId?{executorDesktopId:fields.executorDesktopId}:{}),environment,addedAt:new Date().toISOString()};
  // The lane copies the task's binding as it is under the binding lock and joins the registry before the lock is let go.
  // An add-root that ran before leaves its root in the copy, and one that runs after finds this lane among those to write.
  // The task's amendment hash stays in the run folder only (contractState).
  withTaskLock(task,BINDING_LOCK,()=>{
    const {contractStateSha256:taskOnly,...shared}=JSON.parse(fs.readFileSync(path.join(task,'binding.json'),'utf8'));
    save(path.join(dir,'binding.json'),{...shared,...fields,executorId:executor.executorId,allowedRoots:shared.allowedRoots.concat(dir),createdAt:new Date().toISOString(),
      lane:{id:input.id,task,integratorId:main.executorId,environment}});
    value.lanes.push(lane);save(path.join(task,REGISTRY),value);
  });
  segments.write(run,table.map(item=>item.id===input.id?{...item,lane:input.id}:item),criterionIds);
  return lane;
}
// Stop, pause and resume reach every lane.
function setSwitch(run,name,content){for(const lane of all(run))fs.writeFileSync(path.join(lane.run,name),content);}
function clearSwitch(run,name){for(const lane of all(run))try{fs.unlinkSync(path.join(lane.run,name));}catch{}}
// The conversations a lane's watcher may send to: its own executor and the supervisor, the integrating mainline from a
// lane, and every lane's mainline from main, which sends a ruling back to the lane that owns the failed criteria.
function targets(run,binding){
  return [binding.executorId,binding.supervisorId,...(binding.lane?[binding.lane.integratorId]:all(run).map(lane=>lane.executorId))].filter(Boolean);
}
// What the watcher does with an event of a lane before the supervisor sees it. A lane without its own test environment
// does not deploy or submit: it hands its branch to main, which merges, deploys and submits (2B). Returns null when the
// event goes on as before.
function route(run,binding,event){
  const lane=binding.lane;
  if(event.kind==='lane_ready'){
    if(!lane&&event.deliveryId&&event.resultId){
      let result;
      try{result=require('./lane-delivery.cjs').route(run,event);}catch(err){return {target:binding.executorId,key:'lane-result-invalid-'+event.id,prompt:err.message};}
      const owner=all(run).find(line=>line.id===result.lane),target=owner?.executorId;
      // Record first. A yielded owner gets the same result through its seat, never a parallel wake.
      const schedule=require('./lane-schedule.cjs');
      if(owner&&(binding.workflowRevision===4||schedule.holds(run)||schedule.seat(owner)!=='active'||fs.existsSync(path.join(owner.run,'STOP'))))
        return {deferred:true,key:'lane-result-'+result.id+'-'+result.resultId};
      if(!target)return {target:binding.executorId,key:'lane-result-owner-'+event.id,prompt:'代測原線資料缺漏，讀原線的交接紀錄'};
      return {target,key:'lane-result-'+result.id+'-'+result.resultId,prompt:'LONG_TASK_LANE_RESULT：區段提交 '+result.commit+' 的條文 '+result.criterion+' 有代測回執。以 lane-delivery.cjs status 查看實跑版與原件，核對實跑行為、設定及依賴，再於原線 ack（id '+result.id+'、resultId '+result.resultId+'、applicability）。只在組合後發生或來源未明的問題由整合線定位。'};
    }
    if(!lane)return {target:binding.executorId,key:'lane-main-'+event.id,
      prompt:'LONG_TASK_LANE：你是整合線，不送 lane_ready。合併各線交來的分支後，照區段送驗。'};
    const delivery=require('./lane-delivery.cjs');
    let item;
    try{item=delivery.route(run,event);}catch(err){return {target:binding.executorId,key:'lane-invalid-'+event.id,prompt:'LONG_TASK_LANE：'+err.message};}
    if(lane.environment&&item.type==='delivery')return {target:binding.executorId,key:'lane-own-'+item.id,
      prompt:'LONG_TASK_LANE：這條線有專用環境；照既有授權與部署檢查自行送驗。'};
    const prompt=item.type==='shared'?'只接指定共用環境測項，原區段仍持有程式。照既有授權與部署檢查組代測版本，測完用 result 記錄來源及實跑版、原件，通知原線。':
      '接手本批條文的送驗待辦，合併後做跨段與受影響的測試，依有效條文分批送審。';
    return {target:lane.integratorId,key:'lane-ready-'+item.id,handoff:item,
      prompt:'LONG_TASK_LANE_READY：'+item.lane+' / '+item.segment+'，分支 '+item.branch+'，提交 '+item.commit+'，條文 '+item.criteria.join('、')+
        '。先由整合線執行 lane-delivery.cjs take 整合線RUN JSON（{"id":"'+item.id+'"}）確認接手。'+prompt};
  }
  if(event.kind==='submission'&&lane&&!lane.environment){
    if(event.manifest){
      try{
        const manifest=JSON.parse(fs.readFileSync(event.manifest,'utf8'));
        if(manifest.review?.evidenceOnly===true){require('./lane-delivery.cjs').assertSubmission(run,manifest,event.criteria);return null;}
      }catch(err){return {target:binding.executorId,key:'lane-evidence-'+event.id,prompt:'LONG_TASK_LANE：'+err.message};}
    }
    return {target:binding.executorId,key:'lane-submit-'+event.id,prompt:'LONG_TASK_LANE：請用 lane-delivery.cjs ready 產生 lane_ready，由整合線接手正式送驗；已有確證的失敗或未受影響的合格原件可單送 evidenceOnly。'};
  }
  return null;
}
// After a ruling, the lanes that own criteria it failed (逐包裁決的 failed), so they get the ruling too.
function reworkTargets(run,binding,decision){
  if(binding.lane)return [];
  const segments=read(taskFile(run,'segments.json'),{})?.segments||[],lanes=all(run),owner=new Map();
  for(const segment of segments)for(const id of segment.criteria||[])owner.set(id,segment.lane||MAIN);
  const failed=(decision?.packageRulings||[]).flatMap(ruling=>ruling.failed||[]),byLane=new Map();
  for(const id of failed){const laneId=owner.get(id);if(laneId&&laneId!==MAIN)byLane.set(laneId,[...(byLane.get(laneId)||[]),id]);}
  return [...byLane].map(([id,criteria])=>({id,criteria,...(({executorId,run:dir})=>({executorId,run:dir}))(lanes.find(lane=>lane.id===id)||{})})).filter(lane=>lane.executorId);
}
// Each lane with its watcher's phase and last read, for the dashboard of main.
function overview(run){return all(run).map(lane=>{const state=read(path.join(lane.run,'daemon-state.json'),{});return {...lane,phase:state.phase||null,lastReadAt:state.lastReadAt||null};});}
module.exports={MAIN,TASK_FILES,overview,SWITCHES,laneOf,taskRun,taskFile,contractState,registry,all,withTaskLock,BINDING_LOCK,updateBinding,confirm,add,setSwitch,clearSwitch,targets,route,reworkTargets,
  passedSegments,finish,reopen,open,readySegments};
