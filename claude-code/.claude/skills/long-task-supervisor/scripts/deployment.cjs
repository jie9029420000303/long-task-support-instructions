'use strict';
// A preflight is not a deploy. Only the registered adapter, at the last step
// before touching its target, consumes the one-use grant. Shell observations
// are for reconciliation, never proof of execution or success.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),os=require('node:os');
const {execFileSync,spawnSync}=require('node:child_process');
const lanes=require('./lanes.cjs');
const need=(ok,msg)=>{if(!ok)throw Error(msg);};
const text=x=>typeof x==='string'&&x.trim().length>0;
const uuid=crypto.randomUUID,now=()=>new Date().toISOString();
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const digest=x=>require('./test-batch.cjs').digest(x);
const full=x=>text(x)&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(x);
// How a refusal shows what an adapter reported, written the same way as in test-batch.cjs and verify-run.cjs.
const brief=x=>{const s=x===undefined?'（未填）':String(JSON.stringify(x));return typeof x!=='string'&&s.length>80?s.slice(0,77)+'…':s;};
const tests=()=>require('./segment-tests.cjs');
const binding=run=>read(path.join(run,'binding.json'));
const task=run=>fs.realpathSync(lanes.taskRun(run));
const enabled=run=>fs.existsSync(path.join(lanes.taskRun(run),'binding.json'))&&binding(lanes.taskRun(run)).workflowRevision===4;
const EVENTS='deployment-events.jsonl';
function journal(run,name=EVENTS){
  const file=path.join(task(run),name);
  if(!fs.existsSync(file))return [];
  return fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
}
function event(run,kind,row){
  const entry={...row,kind,eventId:uuid(),at:now()};
  require('./telemetry-hook.cjs').append(path.join(task(run),EVENTS),JSON.stringify(entry)+'\n',{flush:true,mode:0o600});
  return entry;
}
function receipt(file){
  need(path.isAbsolute(file||'')&&fs.lstatSync(file).isFile()&&fs.statSync(file).size>0,'須提供非空的原件絕對路徑');
  const fd=fs.openSync(file,'r'),chunk=Buffer.alloc(1024*1024),h=crypto.createHash('sha256');
  try{for(let n;(n=fs.readSync(fd,chunk))>0;)h.update(chunk.subarray(0,n));}finally{fs.closeSync(fd);}
  return h.digest('hex');
}
// The supervisor registers the target, authorized commits and exact executable.
// A changed file requires a new registration, including before reusing a build.
function targets(input){
  need(Array.isArray(input)&&input.length,'部署須先登記 targets、環境、執行線、授權原件及實際部署入口');
  const seen=new Set();
  return input.map(({target,environment,lane,authorization,adapter,dependencies,parameters,buildEnvironment})=>{
    need([target,environment,lane,authorization,adapter,dependencies,parameters,buildEnvironment].every(text)&&
      target===target.trim()&&!seen.has(target),'部署目標須唯一，填環境、執行線、授權、入口、相依版本、參數及建置環境');
    seen.add(target);
    const authorizationSha256=receipt(authorization),adapterSha256=receipt(adapter),a=read(authorization);
    fs.accessSync(adapter,fs.constants.X_OK);
    need(a.target===target&&a.environment===environment&&a.lane===lane&&text(a.evidence)&&
      Array.isArray(a.commits)&&a.commits.length&&a.commits.every(full),'授權原件須列同一目標、環境、執行線、完整提交與授權依據');
    need(Number.isSafeInteger(a.timeoutMs)&&a.timeoutMs>0,'授權原件須指定單次指令逾時 timeoutMs，部署失聯須查目標');
    return {target,environment,lane,authorization,adapter,dependencies,parameters,buildEnvironment,authorizationSha256,adapterSha256,timeoutMs:a.timeoutMs};
  });
}
function identity(run,role='executor'){
  const b=binding(run),cfg=binding(task(run)),lane=b.lane?.id||lanes.MAIN;
  const entry=lanes.all(run).find(x=>x.id===lane);
  const caller=cfg.platform==='codex'?process.env.CODEX_THREAD_ID:process.env.CLAUDE_SESSION_ID;
  require('./rework.cjs').mainlineOnly('執行部署作業');
  need(enabled(run)&&entry&&fs.realpathSync(entry.run)===fs.realpathSync(run)&&text(caller),'請在已綁定的執行對話核對部署');
  if(role==='supervisor')need([cfg.supervisorId,cfg.toolSessionId].includes(caller),'未核對的外部指令須由監督判讀');
  else need(caller===entry.executorId&&caller===b.executorId&&entry.seat?.state!=='yielded','部署者與登記執行線不符或已讓席');
  return {lane,executorId:caller};
}
function active(run){
  for(const dir of new Set([run,task(run)])){
    const file=path.join(dir,'daemon-state.json');
    need(!lanes.SWITCHES.some(name=>fs.existsSync(path.join(dir,name)))&&
      !(fs.existsSync(file)&&['accepted','stopped','paused'].includes(read(file).phase)),'任務暫停或已停止');
  }
}
function context(run,x){
  const {segment,commit,target,batchId}=x;
  const {lane,executorId}=identity(run),d=tests().readDeploy(run)?.deploy;
  active(run);
  const t=d?.targets?.find(t=>t.target===target);
  need(t&&t.lane===lane&&digest(targets([t])[0])===digest(t),'部署目標、執行線、授權或實際入口與登記不符');
  const {environment,adapterSha256,authorizationSha256,dependencies,parameters,buildEnvironment}=t;
  const bound=text(segment)&&text(batchId)&&full(commit)&&read(t.authorization).commits.includes(commit);
  // The batch batchId names, when the build wrote its commit another way: the refusal names the commit the batch stored.
  const named=bound?null:require('./test-batch.cjs').relevant(run,{batchId}).find(v=>v.batchId===batchId&&v.commit!==commit);
  need(bound,'須綁定區段、同版批次及授權的完整提交'+(named?'。批次 '+named.batchId+' 存下的提交是 '+named.commit+'，建置的若是這一版，commit 照抄 '+named.commit:''));
  need(!x.environment||x.environment===environment,'部署環境不符');
  const git=(...args)=>execFileSync('git',['-C',d.repo,...args],{encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:t.timeoutMs}).trim();
  need(git('rev-parse','--verify',commit+'^{commit}')===commit,'候選非已提交版本');
  const batch=require('./test-batch.cjs');
  const b=batch.relevant(run,{batchId}).find(v=>v.batchId===batchId);
  need(b?.segments.includes(segment)&&b.environment===environment&&b.target===target&&b.commit===commit,'部署須對到已凍結的區段、批次、環境、目標與版本');
  const batchSha256=batch.guard(run,'candidate',{batchId,segment,commit,target,criteria:b.criteria});
  const buildKey=digest({commit,dependencies,parameters,buildEnvironment,adapterSha256});
  const base={segment,segments:b.segments,commit,target,environment,lane,executorId,batchId,batchSha256,buildKey,authorizationSha256,adapterSha256,
    registration:digest([d,lanes.contractState(run)])};
  return {t,base,repo:d.repo};
}
function invoke(t,phase,data,challenge=uuid()){
  need(receipt(t.adapter)===t.adapterSha256,'實際部署入口已變更');
  const child=spawnSync(t.adapter,[phase],{input:JSON.stringify({...data,challenge}),encoding:'utf8',
    stdio:['pipe','pipe','ignore'],cwd:path.dirname(t.adapter),timeout:t.timeoutMs,killSignal:'SIGKILL'});
  need(child.status===0&&!child.error,'部署入口未正常返回 '+phase);
  let result;try{result=JSON.parse(child.stdout);}catch{}
  need(result?.challenge===challenge,'部署入口缺本次回執 '+phase);
  if(phase!=='build')need(result.target===data.target&&result.environment===data.environment,'實際目標或環境不符');
  need(result.ok===true,'部署入口未確認 '+phase);
  return result;
}
const artifact=(run,id)=>path.join(task(run),'builds',id);
// A recorded build is used only while its artifact still holds the bytes that were built. A lost or changed artifact
// is reported in words, never as a file system error, so the caller knows to build again.
function artifactProblem(run,row){
  const file=artifact(run,row.buildId);
  if(!fs.lstatSync(file,{throwIfNoEntry:false}))return '建置成品 '+row.buildId+' 已遺失';
  try{if(receipt(file)===row.artifactSha256)return null;}catch{}
  return '建置成品 '+row.buildId+' 的雜湊與建置回執不符，成品已被改動';
}
function verifyBuild(run,key,id){
  const row=journal(run).find(r=>r.kind==='build'&&r.buildKey===key&&r.buildId===id);
  need(row,'建置回執或成品雜湊不符');
  const problem=artifactProblem(run,row);
  need(!problem,problem+'，不會沿用。請重新執行 build（相同建置條件會另建一份新成品並留下紀錄），再用新的 buildId 重新 deploy-check');
  return row.artifactSha256;
}
function build(run,x){
  const first=context(run,x);
  return lanes.withTaskLock(task(run),'build-'+first.base.buildKey+'.lock',()=>{
    const {t,base,repo}=context(run,x);
    need(base.buildKey===first.base.buildKey,'建置條件已改變');
    // Deploy-check holds every segment of the batch to these prerequisites, so a build it would refuse is neither made nor reused.
    const missing=base.segments.flatMap(s=>tests().prerequisites(run,s,undefined,base.commit).map(p=>'區段 '+s+' '+p));
    need(!missing.length,missing.join('。'));
    // The latest build of these conditions is reused while its artifact is intact. A lost or changed artifact is never
    // reused: the same conditions build again, and the new build's events name the build it replaces and why.
    const prior=journal(run).findLast(r=>r.kind==='build'&&r.buildKey===base.buildKey),problem=prior&&artifactProblem(run,prior);
    if(prior&&!problem)return event(run,'build_reused',{...base,buildId:prior.buildId,artifactSha256:prior.artifactSha256,ok:true});
    const replaces=prior?{replaces:prior.buildId,replacedBecause:problem}:{};
    const buildId=uuid(),file=artifact(run,buildId);
    fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
    const dir=fs.mkdtempSync(file+'-source-'),archive=path.join(dir,'source.tar');
    try{
      // Never give the builder the mutable worktree as its source.
      execFileSync('git',['-C',repo,'archive','--format=tar','--output='+archive,base.commit],{timeout:t.timeoutMs});
      need(digest(base)===digest(context(run,x).base),'建置前授權或批次已有異動');
      event(run,'build_started',{...base,buildId,...replaces});
      const r=invoke(t,'build',{...base,buildId,sourceArchive:archive,artifact:file,
        dependencies:t.dependencies,parameters:t.parameters,buildEnvironment:t.buildEnvironment});
      // The build receipt is kept as the adapter wrote it. Another spelling of the commit is refused with the value to copy.
      need(r.commit===base.commit,'實際建置版本不符。建置回執的 commit 寫 '+brief(r.commit)+'，登記的提交是 '+base.commit+
        '，建置的若是這一版，建置回執的 commit 照抄完整提交 '+base.commit);
      const artifactSha256=receipt(file);
      fs.chmodSync(file,0o400);
      return event(run,'build',{...base,buildId,artifactSha256,ok:true,...replaces});
    }catch(e){event(run,'build_failed',{...base,buildId,ok:false});throw e;}
    finally{fs.rmSync(dir,{recursive:true,force:true});}
  });
}
// Never time-pair an observed script with an unused check. Keep an explicit
// disposition and its source for external commands that could bypass the CLI.
const observation=(lane,{at,callId,command})=>digest([lane,at,callId,command]);
// The watchers retain a rolling window. Preserve unresolved observations even
// when they eventually leave that window. Only the command digest is retained.
function observe(run,deploys){
  const lane=lanes.laneOf(run)?.id||lanes.MAIN;
  const events=journal(run),seen=new Set(events.map(r=>r.observation));
  const pending=new Set(external(run,events).map(o=>o.observation));
  return deploys.filter(d=>{
    const id=observation(lane,d);
    if(seen.has(id))return pending.has(id);
    event(run,'external_observed',{observation:id,lane,callId:d.callId,observedAt:d.at});
    seen.add(id);pending.add(id);
    return true;
  });
}
function external(run,events=journal(run)){
  const reviewed=new Set(events.filter(r=>r.kind==='external_review'&&receipt(r.evidence)===r.sha256).map(r=>r.observation));
  const pending=new Map(events.filter(r=>r.kind==='external_observed').map(r=>[r.observation,r]));
  for(const l of lanes.all(run)){
    const file=path.join(l.run,'daemon-state.json');
    for(const d of fs.existsSync(file)?read(file).deploys||[]:[]){
      const id=observation(l.id,d);
      pending.set(id,{lane:l.id,at:d.at,callId:d.callId,observation:id});
    }
  }
  return [...pending.values()].filter(o=>!reviewed.has(o.observation));
}
function review(run,x){
  const {executorId}=identity(run,'supervisor');
  need(external(run).some(o=>o.observation===x.observation)&&text(x.reason)&&['no_execution','resolved'].includes(x.outcome),'監督須指定待核指令、判斷與原因');
  const p=require('./test-batch.cjs').proof(run,x.evidence);
  return event(run,'external_review',{executorId,observation:x.observation,outcome:x.outcome,reason:x.reason,evidence:p.path,sha256:p.sha256,ok:true});
}
function finished(events,id){
  return events.find(e=>e.attemptId===id&&['deploy_failure','deploy_success','deploy_not_started'].includes(e.kind));
}
// No file means deploys were never registered. Any other read error, or a file
// without its deploy entry, stays fatal so damage cannot pass for "no deploy".
function registration(run){
  const file=path.join(task(run),tests().DEPLOY);
  let x;
  try{x=read(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
  need(x&&Object.hasOwn(x,'deploy'),'無法讀取部署登記：'+file);
  return x;
}
// The targets deploys go through: the registered ones, or without the registration file the ones the journal already
// names, so losing the file cannot waive a same-version readback or a smoke run after a deploy.
function controlled(run,events=journal(run),file=registration(run)){
  return file?file.deploy?.targets||[]:events.filter(e=>text(e.target));
}
// The deploy a smoke run of a batch's segment answers for. A run tests what its target ran when it started (from): the
// target's last deploy_success whose target write had ended by then (tested). It counts for the batch's own deploy, or
// for a batch that never deployed, such as a revision on the candidate already live, for a deploy of its candidate, and
// only when no other deploy attempt on the target, failed or unsettled too, overlaps the run (crossed, to its finish).
// So a deploy that replaced the target before or during the run never passes for the batch's (r5 R5B-4). on is that
// deploy or, when the target came to run one only after the run started, the live one, whose end the refusal names as
// the time to rerun after. With no run given it is what the target runs now, crossed is then an attempt on the target
// not settled yet, so what the target runs is not known, and replaced is the deploy that took the target after the
// batch's last one once the target no longer runs it (segment-tests.cjs unrecordedDeploys). since is when a deploy's
// target write ended: the attempt's deploy_return, written when the deploy command came back, or the readback time if
// the process died before. open is an attempt of the batch not settled yet. Record judges a run by it and writes on's
// batch into the run (deployBatchId), and deploy-check counts the run for that deploy, so both give one answer (r4
// finding 1, R5B-1).
function deployed(run,b,segment,events=journal(run),from=Infinity,to=from){
  const mine=e=>e.batchId===b.batchId&&(e.segments||[e.segment]).includes(segment);
  const success=events.find(e=>e.kind==='deploy_success'&&mine(e))||null;
  const end=e=>Date.parse((events.find(r=>r.kind==='deploy_return'&&r.attemptId===e.attemptId)||e).at);
  const here=e=>e.target===b.target&&e.environment===b.environment,shipped=e=>e?.kind==='deploy_success'&&here(e);
  const counts=e=>shipped(e)&&(success?mine(e):e.commit===b.commit),tested=events.findLast(e=>shipped(e)&&end(e)<=from)||null;
  const on=[tested,events.findLast(shipped)].find(counts)||null,ref=on||success,last=events.findLastIndex(e=>e.kind==='deploy_success'&&mine(e));
  const crossed=events.find(e=>e.kind==='deploy_reserved'&&here(e)&&e.attemptId!==on?.attemptId&&Date.parse(e.at)<=to&&
    !(Date.parse(finished(events,e.attemptId)?.at)<from))||null;
  return {success,tested,on,crossed,replaced:!on&&last>=0&&events.slice(last+1).find(shipped)||null,since:ref?end(ref):null,
    open:events.find(e=>e.kind==='deploy_reserved'&&mine(e)&&!finished(events,e.attemptId))||null};
}
function guardDelivery(run,{segment,commit,target,criteria}={}){
  if(!enabled(run))return;
  const file=registration(run),registered=file?.deploy;
  const events=journal(run),unknown=external(run,events);
  need(!unknown.length,'外部部署指令尚未核對：'+unknown.map(o=>o.observation).join('、'));
  if(!registered&&!events.length)return;
  const batches=commit?require('./test-batch.cjs').relevant(run,{segment,criteria}):[];
  const on=controlled(run,events,file),required=batches.filter(b=>on.some(t=>t.target===b.target&&t.environment===b.environment));
  const scope=events.filter(e=>target?e.target===target:required.length?required.some(b=>b.target===e.target):!segment||e.segment===segment);
  need(!scope.some(e=>e.kind==='deploy_reserved'&&!finished(events,e.attemptId)),'部署中斷或尚未讀回，先用 deploy-reconcile 查目標');
  for(const batch of required){
    const latest=scope.findLast(e=>e.target===batch.target&&['deploy_success','deploy_failure'].includes(e.kind));
    need(latest?.kind==='deploy_success'&&latest.commit===commit&&latest.environment===batch.environment,'這次送審的候選尚無同版部署成功的讀回');
  }
}
// An integrating batch may cover several segments. Passing the ID of the
// easiest segment or a subset of clauses cannot remove another prerequisite.
// The deploys no smoke run tested that the segments list (untestedDeploys) come back for the check's result, without
// blocking it or becoming a condition of the permit.
function inspectBatch(run,base,x){
  return base.segments.flatMap(segment=>{
    const contractTest=x.contractTests?.[segment]??x.contractTest;
    const inspected=tests().inspectDeploy(run,{...base,segment,contractTest});
    need(inspected.ok,inspected.problems.join('、'));
    return inspected.untestedDeploys||[];
  });
}
// Same-version testing: a batch still collecting results tests the candidate live on its target, so the target keeps
// that candidate until the batch is collected. A revision the supervisor freezes with previousBatchId seals the batch
// and takes over its testing, so a sealed batch no longer holds the target.
function holdLive(run,base,live){
  if(!live||live.commit===base.commit)return;
  const batch=require('./test-batch.cjs');
  const busy=batch.load(run).batches.filter(b=>!b.successor&&b.target===live.target&&b.environment===live.environment&&b.commit===live.commit)
    .map(b=>batch.status(b)).filter(s=>!s.collected);
  const why=s=>[s.pending.length&&'尚未登記 '+s.pending.join('、'),s.conflicts&&s.conflicts+' 筆結果衝突待補驗'].filter(Boolean).join('，');
  need(!busy.length,'目標 '+live.target+' 目前跑的是候選 '+live.commit.slice(0,12)+'，批次 '+busy.map(s=>s.batchId+'（'+why(s)+'）').join('、')+
    '還在這個版本上測，收齊前不能換成本批的候選 '+base.commit.slice(0,12)+'。請先把未登記的題目測完並用 test-batch.cjs result 登記，'+
    '跑不了的依規定登記 SKIPPED 或 BLOCKED。結果衝突、決定改版或提前解阻時，由監督用 previousBatchId 凍結修訂批次。完成後重新 deploy-check');
}
function checkData(run,x,checkId){
  const {t,base}=context(run,x),{buildId}=x;
  const artifactSha256=verifyBuild(run,base.buildKey,buildId);
  guardDelivery(run,{target:base.target});
  const last=journal(run).findLast(e=>e.target===base.target&&e.kind==='deploy_success');
  need(!last||last.batchId!==base.batchId&&last.artifactSha256!==artifactSha256,'本批或同一成品已在目標生效，不重複推版');
  holdLive(run,base,last);
  const untested=inspectBatch(run,base,x);
  return {t,untested,row:{...base,buildId,artifactSha256,checkId,...(x.contractTest?{contractTest:x.contractTest}:{}),
    ...(x.contractTests?{contractTests:x.contractTests}:{})}};
}
function preflight(run,x){
  identity(run);
  const checkId=uuid(),lane=lanes.laneOf(run)?.id||lanes.MAIN;
  let result;
  try{
    const {t,row,untested}=checkData(run,x,checkId);
    const proof=invoke(t,'preflight',{...row,artifact:artifact(run,row.buildId)});
    need(digest(row)===digest(checkData(run,x,checkId).row),'檢查期間授權、批次或目標變更');
    result={...row,preflightSha256:digest(proof),ok:true,problems:[],...(untested.length?{untestedDeploys:untested}:{})};
  }catch(e){result={checkId,lane,segment:x.segment,commit:x.commit,target:x.target,batchId:x.batchId,buildId:x.buildId,ok:false,problems:[e.message]};}
  result.at=now();
  require('./telemetry-hook.cjs').append(path.join(task(run),tests().CHECKS),JSON.stringify(result)+'\n',{mode:0o600,flush:true});
  return result;
}
function permit(run,id){
  const rows=journal(run,tests().CHECKS),r=rows.find(x=>x.checkId===id);
  need(text(id)&&r?.ok&&r===rows.findLast(x=>x.target===r.target&&x.lane===r.lane),'預檢不存在、已失效或已被下一次檢查取代');
  return r;
}
// One lock folder per machine root. A test run under the temp boundary with no LONG_TASK_HOME of its own (machine.cjs
// temporary) locks its target in the temp area where telemetry.cjs keeps such a run's measurements. It never writes the
// real machine folder, and test runs that share that temp area still exclude each other on a target.
function mutex(run,target,work){
  const home=require('./machine.cjs').temporary(task(run))
    ?path.join(path.resolve(process.env.LONG_TASK_TEMP_ROOT||os.tmpdir()),'long-task-supervisor-'+(process.getuid?.()??'local'),'deployment-targets')
    :path.join(require('./notify.cjs').home(),'deployment-targets');
  fs.mkdirSync(home,{recursive:true,mode:0o700});
  const key=hash(target);
  return lanes.withTaskLock(home,key+'.lock',()=>work(path.join(home,key+'.json')));
}
function hasClaim(run,id){return journal(run).some(r=>r.kind==='deploy_attempt'&&r.attemptId===id);}
// Called in the adapter before any write. The challenge never goes in the
// journal. A delegated script may carry it once, but may not change the input.
function claim(input){
  const {run,attemptId,checkId}=input;
  return lanes.withTaskLock(task(run),'deploy-claim.lock',()=>{
    const events=journal(run),e=events.find(r=>r.attemptId===attemptId&&r.kind==='deploy_reserved');
    need(e&&e.grant===digest(input)&&!hasClaim(run,attemptId)&&!finished(events,attemptId),'部署授權無效、過期或已用過');
    const p=permit(run,checkId);
    need(!events.some(r=>r.attemptId===attemptId&&r.kind==='deploy_return')&&!external(run,events).length,'部署入口已結束或有待核對的外部指令');
    need(digest(context(run,p).base)===e.contextSha256&&verifyBuild(run,p.buildKey,p.buildId)===p.artifactSha256,'實際入口的授權、候選、批次或成品已變');
    inspectBatch(run,p,p);
    holdLive(run,p,events.findLast(r=>r.target===p.target&&r.kind==='deploy_success'));
    const {challenge,run:dir,artifact,...row}=input;
    return event(run,'deploy_attempt',row);
  });
}
// Even an exit code of zero is only a transport result. Ask the target for the
// attempt and independently read commit and artifact. Never send expected bytes.
// Only ok:true with this target, environment, attempt, commit and artifact
// settles the attempt. Any other readback proves neither outcome. It stays
// unknown with its reason and keeps the target reserved, because a failure
// receipt would release the target for a retry.
function reconcileLocked(run,entry,file){
  const {kind,eventId,at,grant,contextSha256,...row}=entry;
  const {attemptId,target,environment,adapterSha256}=row;
  const prior=finished(journal(run),attemptId);
  if(prior){
    if(fs.existsSync(file)&&read(file).attemptId===attemptId)fs.unlinkSync(file);
    return {...prior,duplicate:true};
  }
  if(!fs.existsSync(file)&&!hasClaim(run,attemptId)){
    // Crash between durable reservation and target lock. No adapter has been
    // launched at that point, and a late claim will see this terminal receipt.
    return event(run,'deploy_not_started',{...row,ok:false});
  }
  need(fs.existsSync(file)&&read(file).attemptId===attemptId,'目標占用紀錄不符，不得重推');
  const t=tests().readDeploy(run)?.deploy?.targets?.find(t=>t.target===target&&t.environment===environment);
  need(t&&t.adapterSha256===adapterSha256,'讀回入口或目標已改，需監督核對');
  let r;
  try{
    r=invoke(t,'readback',{target,environment,attemptId});
    if(!hasClaim(run,attemptId)&&r.attemptId===attemptId&&r.status==='not_started'){
      const result=event(run,'deploy_not_started',{...row,ok:false,readbackSha256:digest(r)});
      fs.unlinkSync(file);
      return result;
    }
    // Readbacks are kept as the adapter wrote them. A commit written another way is named with the full commit to copy.
    need(hasClaim(run,attemptId)&&r.attemptId===attemptId&&r.commit===row.commit&&r.artifactSha256===row.artifactSha256&&
      ['success','failure','restored'].includes(r.status),'尚無本次目標讀回'+(r.commit===row.commit?'':'。讀回的 commit 寫 '+
      brief(r.commit)+'，這次部署的提交是 '+row.commit+'，從目標讀出的若是這一版，讀回的 commit 照抄完整提交 '+row.commit));
    if(r.status==='restored'){
      const before=journal(run).findLast(e=>e.kind==='deploy_success'&&e.target===target),wrote='。還原回執的 restoredCommit 寫 '+brief(r.restoredCommit)+'，';
      // With no successful deploy on record there is no commit to copy, so the refusal says what restoredCommit must hold,
      // and that a target back to empty writes restoredState "empty" instead.
      need(before?r.restoredCommit===before.commit&&r.restoredArtifactSha256===before.artifactSha256:
        r.restoredState==='empty'||full(r.restoredCommit)&&/^[0-9a-f]{64}$/.test(r.restoredArtifactSha256),'缺復原版本的讀回'+
        (before?r.restoredCommit===before.commit?'':wrote+'這個目標上一次部署成功的提交是 '+before.commit+'，還原到的若是這一版，restoredCommit 照抄完整提交 '+before.commit:
        full(r.restoredCommit)?'':wrote+'restoredCommit 要寫目標實際還原到的完整提交。目標原先沒有版本、確認已回到空目標時，改填 restoredState:"empty"'));
    }
  }catch(e){
    return event(run,'deploy_unknown',{...row,ok:false,problems:[e.message]});
  }
  const result=event(run,r.status==='success'?'deploy_success':'deploy_failure',{...row,ok:r.status==='success',
    readbackSha256:digest(r),status:r.status});
  if(r.status==='restored')event(run,'deploy_restored',{...row,readbackSha256:result.readbackSha256,
    restoredState:r.restoredState,restoredCommit:r.restoredCommit,restoredArtifactSha256:r.restoredArtifactSha256});
  fs.unlinkSync(file);
  return result;
}
function reconcile(run,x){
  const {lane}=identity(run);
  need(Object.keys(x).length===1&&text(x.attemptId),'只提供 attemptId，結果由目標讀回');
  const entry=journal(run).find(r=>r.attemptId===x.attemptId&&r.kind==='deploy_reserved');
  need(entry&&entry.lane===lane,'找不到本執行線的部署嘗試');
  return mutex(run,entry.target,file=>reconcileLocked(run,entry,file));
}
function execute(run,x){
  identity(run);
  need(Object.keys(x).length===1&&text(x.checkId),'只提供 checkId，目標、候選與套件依預檢固定');
  return mutex(run,permit(run,x.checkId).target,file=>{
    need(!fs.existsSync(file),'部署目標已有未核對的嘗試，先由原執行線查目標');
    const p=permit(run,x.checkId),{checkId,preflightSha256,at,ok,problems,untestedDeploys,...fields}=p;
    const unused=()=>need(!journal(run).some(e=>e.checkId===checkId),'一次預檢只可啟動一次，重試請重新檢查');
    unused();
    const {t,row}=checkData(run,p,checkId);
    need(digest({...fields,checkId})===digest(row),'部署條件與原預檢不符');
    const attemptId=uuid(),challenge=uuid();
    const data={...row,attemptId,run:fs.realpathSync(run),artifact:artifact(run,row.buildId)};
    invoke(t,'preflight',data);
    // The permit and the journal belong to the task, but the target mutex lives in the machine folder. The last re-check
    // and the reservation are one step under the task lock claim takes, so a second process, whatever its LONG_TASK_HOME,
    // finds the permit used before it can reserve a second attempt.
    const entry=lanes.withTaskLock(task(run),'deploy-claim.lock',()=>{
      unused();
      const current=checkData(run,permit(run,checkId),checkId);
      need(digest(current.row)===digest(row),'執行前部署條件改變');
      return event(run,'deploy_reserved',{...row,attemptId,grant:digest({...data,challenge}),contextSha256:digest(context(run,p).base)});
    });
    fs.writeFileSync(file,JSON.stringify({attemptId,task:task(run)}),{flag:'wx',mode:0o600,flush:true});
    let returned=true;
    try{invoke(t,'deploy',data,challenge);}catch{returned=false;}
    event(run,'deploy_return',{...row,attemptId,returned});
    // If the endpoint did not consume the grant we cannot infer a clean
    // failure from its exit status. Keep the target reserved for investigation.
    return reconcileLocked(run,entry,file);
  });
}
function stats(run){
  const events=journal(run),out=Object.create(null);
  const get=id=>out[id]||={count:0,minutes:0,builds:0,checks:0,successes:0,failures:0,restored:0,unknown:0};
  for(const r of journal(run,tests().CHECKS))if(r.segment)get(r.segment).checks++;
  for(const r of events){
    if(!r.segment)continue;
    const s=get(r.segment);
    if(r.kind==='build')s.builds++;
    if(r.kind==='deploy_attempt'){
      s.count++;
      const final=finished(events,r.attemptId);
      if(final)s.minutes+=Math.max(0,Date.parse(final.at)-Date.parse(r.at))/60000;
      else s.unknown++;
    }
    if(r.kind==='deploy_success')s.successes++;
    if(r.kind==='deploy_failure')s.failures++;
    if(r.kind==='deploy_restored')s.restored++;
  }
  for(const s of Object.values(out))s.minutes=Math.round(s.minutes);
  return {...out};
}
module.exports={enabled,identity,active,targets,journal,build,preflight,execute,claim,reconcile,review,observe,external,controlled,deployed,guardDelivery,stats};
