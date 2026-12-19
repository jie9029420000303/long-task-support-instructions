#!/usr/bin/env node
'use strict';
// Segment smoke tests, deploys and live tests (v1.29.0). WebRPA's learning mode deployed 16 candidates to its test host
// in 2.5 days, about 323 minutes, and 15 of them failed in the real run without one failed-criterion record (audit
// 2026-12-03). The smoke test was each project's own text ("stop when any step times out"), so one deploy showed 1 to 3
// defects; its results lived only in report files; nothing knew which failure blocked the chain; and when to deploy was
// the mainline's call, so it deployed after every fix. Jay 2026-12-03 (1A-4A, 5A, 6A, 7A'): the supervisor writes each
// segment's scenarios as a dependency graph; the mainline records every run here, which counts a failed scenario against
// its criteria (rework.cjs), keeps samples of what one segment hands the next, and checks a deploy before it runs. Live
// tests that need Jay himself get a slot when their segment starts.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {isDeepStrictEqual}=require('node:util');
const lanes=require('./lanes.cjs');
const deployment=require('./deployment.cjs');
const DEPLOY='deploy.json',RUNS='smoke-runs.jsonl',CHECKS='deploy-checks.jsonl',LIVE='live-tests.json',LIVE_LOG='live-test-notices.jsonl';
const ID=/^[A-Za-z0-9_-]+$/;
// The only reasons a smoke run may stop as a whole; anything else goes on past a failure on samples or dependencies.
const STOPS={production_data:'會動到正式資料',shared_environment:'會影響共用環境',safety_stop:'安全理由'};
// Blocking fixes adopted 30 minutes ago with no check since are flagged (Jay 2026-12-03); Jay hears of a live test 30
// minutes before its slot (Jay 2026-12-04 2A).
const DUE_MS=30*60000,LIVE_NOTICE_MS=30*60000;
const need=(ok,message)=>{if(!ok)throw Error(message);};
const text=value=>typeof value==='string'&&value.trim().length>0;
const readJson=(file,fallback)=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return fallback;}};
const save=(file,value)=>{fs.writeFileSync(file+'.'+process.pid+'.tmp',JSON.stringify(value,null,2)+'\n');fs.renameSync(file+'.'+process.pid+'.tmp',file);};
const rows=(run,name)=>{try{return fs.readFileSync(lanes.taskFile(run,name),'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));}catch{return [];}};
const append=(run,name,list)=>{if(list.length)require('./telemetry-hook.cjs').append(lanes.taskFile(run,name),list.map(row=>JSON.stringify(row)).join('\n')+'\n');};
const laneId=run=>lanes.laneOf(run)?.id||lanes.MAIN;
const sha256=value=>crypto.createHash('sha256').update(value).digest('hex');
// Whether two spellings name the same commit (R7P-1, /root 2026-12-18). With a task repo that is a Git checkout both are
// resolved there by acceptance-audit.cjs sameCommit, the comparison the other commit checks share, so 4 to 6 characters
// count when they name the commit and a prefix naming several commits does not. Without one the text rule stays as it
// was, a prefix of at least 7 characters. Two spellings that are no prefix of each other are told apart at once, so the
// background audit asks git nothing about them.
function sameCommit(run,a,b){
  if(!text(a)||!text(b))return false;
  const x=a.toLowerCase(),y=b.toLowerCase();
  if(!x.startsWith(y)&&!y.startsWith(x))return false;
  const audit=require('./acceptance-audit.cjs'),binding=readJson(path.join(run,'binding.json'),{});
  if(audit.commitRepo(run,binding))return audit.sameCommit(run,binding,a,b);
  return Math.min(a.length,b.length)>=7&&(a.startsWith(b)||b.startsWith(a));
}
const table=run=>require('./segments.cjs').read(run)||[];
function acyclic(items,message){
  const deps=new Map(items.map(item=>[item.id,item.dependsOn||[]])),done=new Set(),visiting=new Set();
  const visit=id=>{if(done.has(id))return;need(!visiting.has(id),message+id);visiting.add(id);deps.get(id).forEach(visit);visiting.delete(id);done.add(id);};
  items.forEach(item=>visit(item.id));
}
// A segment's smoke test: scenarios, each with the scenarios it depends on, the minutes it may take, the criteria it
// covers and whether it runs the flow end to end; and handoffs, what one segment passes the next, each with the one
// program that checks it and the folder of its samples. liveTests are the tests Jay takes part in himself.
function validateSegment(segment,efficient=new Set()){
  const where='區段 '+segment.id,own=new Set(segment.criteria),out={};
  const ownCriteria=(item,label)=>need(Array.isArray(item.criteria)&&item.criteria.length&&item.criteria.every(id=>own.has(id)),where+' '+label+' 的 criteria 要列這一段自己的條文');
  if(segment.smoke!==undefined){
    const smoke=segment.smoke,ids=new Set(),handoffIds=new Set();
    need(smoke&&Array.isArray(smoke.scenarios)&&smoke.scenarios.length,where+' 的 smoke.scenarios 至少列一條情境');
    for(const item of smoke.scenarios){
      need(item&&ID.test(item.id||'')&&!ids.has(item.id),where+' 的情境 ID 要唯一，只用英數字、底線或連字號：'+JSON.stringify(item?.id));ids.add(item.id);
      ownCriteria(item,'情境 '+item.id);
      need(item.dependsOn===undefined||Array.isArray(item.dependsOn),where+' 情境 '+item.id+' 的 dependsOn 要是陣列');
      need(Number.isFinite(item.maxMinutes)&&item.maxMinutes>0,where+' 情境 '+item.id+' 要寫 maxMinutes（這條情境最多跑幾分鐘）');
    }
    for(const item of smoke.scenarios)for(const dep of item.dependsOn||[])need(ids.has(dep)&&dep!==item.id,where+' 情境 '+item.id+' 依賴這一段沒有的情境：'+dep);
    acyclic(smoke.scenarios,where+' 的情境依賴形成循環：');
    need(smoke.scenarios.some(item=>item.endToEnd===true),where+' 至少要有一條 endToEnd:true 的情境，從頭到尾走完整條流程');
    const covered=new Set(smoke.scenarios.flatMap(item=>item.criteria)),slow=segment.criteria.filter(id=>efficient.has(id)&&!covered.has(id));
    need(!slow.length,where+' 有效率預期的條文沒有被任何情境涵蓋：'+slow.join('、'));
    need(smoke.handoffs===undefined||Array.isArray(smoke.handoffs),where+' 的 smoke.handoffs 要是陣列');
    for(const item of smoke.handoffs||[]){
      need(item&&ID.test(item.id||'')&&!handoffIds.has(item.id),where+' 的交接物 ID 要唯一：'+JSON.stringify(item?.id));handoffIds.add(item.id);
      need(text(item.checker),where+' 交接物 '+item.id+' 要寫 checker：檢查這種交接物的那一支程式，前後兩段共用');
      need(path.isAbsolute(item.samples||''),where+' 交接物 '+item.id+' 要寫 samples：存樣本的資料夾絕對路徑');
    }
    out.smoke={scenarios:smoke.scenarios.map(item=>({id:item.id,dependsOn:[...(item.dependsOn||[])],maxMinutes:item.maxMinutes,criteria:[...item.criteria],endToEnd:item.endToEnd===true})),
      handoffs:(smoke.handoffs||[]).map(item=>({id:item.id,checker:item.checker.trim(),samples:path.resolve(item.samples)}))};
  }
  if(segment.liveTests!==undefined){
    const ids=new Set();
    need(Array.isArray(segment.liveTests),where+' 的 liveTests 要是陣列');
    for(const item of segment.liveTests){
      need(item&&ID.test(item.id||'')&&!ids.has(item.id),where+' 的 liveTests ID 要唯一：'+JSON.stringify(item?.id));ids.add(item.id);
      ownCriteria(item,'即時測試 '+item.id);
      need(Number.isFinite(item.minutes)&&item.minutes>0&&text(item.what),where+' 即時測試 '+item.id+' 要寫 minutes（大約幾分鐘）與 what（要 Jay 當下做什麼）');
    }
    out.liveTests=segment.liveTests.map(item=>({id:item.id,criteria:[...item.criteria],minutes:item.minutes,what:item.what.trim()}));
  }
  return out;
}
// One kind of handoff has one checker for the whole task. A check written twice, once on each side, is how at least 14
// of WebRPA's defects began (D-18, D-39, D-63, D-65, D-88).
function validateTable(segments){
  const seen=new Map();
  for(const segment of segments)for(const item of segment.smoke?.handoffs||[]){
    const prior=seen.get(item.id);
    need(!prior||prior.checker===item.checker&&prior.samples===item.samples,'交接物 '+item.id+' 在區段 '+prior?.segment+' 與 '+segment.id+' 登記了不同的檢查程式或樣本資料夾；一種交接物只登記一支檢查程式、一個樣本資料夾');
    seen.set(item.id,{...item,segment:segment.id});
  }
}
// How the task deploys, registered like its production hosts: the commands the mainline types (their start is enough),
// one of them per deploy since one passing check lets one deploy through, about how long one takes and the repo its
// commits are in. null says the task has no deploy to verify.
function validateDeploy(input,controlled=false){
  if(input===null)return null;
  need(input&&Array.isArray(input.commands)&&input.commands.length&&input.commands.every(text),'deploy.commands 列主線部署時下的指令（指令開頭即可，不含引號）。每通過一次部署前檢查只放行一次部署，一次部署要打好幾個指令時，只登記真正啟動部署的那一個。沒有部署驗證的任務 deploy 寫 null');
  need(Number.isFinite(input.minutes)&&input.minutes>0,'deploy.minutes 寫一次部署大約幾分鐘');
  let repo=false;try{execFileSync('git',['-C',input.repo,'rev-parse','--git-dir'],{stdio:'ignore'});repo=path.isAbsolute(input.repo);}catch{}
  need(repo,'deploy.repo 寫部署的提交所在 git repo 的絕對路徑');
  need(input.deferred===undefined||Array.isArray(input.deferred)&&input.deferred.every(item=>text(item?.defect)&&text(item?.reason)),
    'deploy.deferred 列監督決定延後修的擋鏈缺陷：[{"defect":"缺陷代號","reason":"為什麼可以先部署"}]');
  return {commands:[...new Set(input.commands.map(command=>command.replace(/\s+/g,' ').trim()))],minutes:input.minutes,repo:path.resolve(input.repo),
    ...(controlled||input.targets?{targets:deployment.targets(input.targets)}:{}),
    deferred:(input.deferred||[]).map(item=>({defect:item.defect.trim(),reason:item.reason.trim()}))};
}
// {deploy, at, inProgress}, or null for a run that never registered one: a run opened before v1.29.0 registers before
// its next segment table (segments.cjs write, Jay 2026-12-04 3A).
function readDeploy(run){return run?readJson(lanes.taskFile(run,DEPLOY),null):null;}
// Once deploys are registered, every segment not yet passed has a smoke graph; without one a deploy has nothing to
// record or check. A run that does not exist yet has passed nothing. A segment in progress when its run, opened before
// v1.29.0, first registered deploys goes on as it was (Jay 2026-12-04 3A).
function missingSmoke(run,segments,deploy,inProgress=readDeploy(run)?.inProgress||[]){
  if(!deploy)return [];
  const passed=run?lanes.passedSegments(run,segments):new Set(),asWas=new Set(inProgress);
  return segments.filter(segment=>!segment.smoke&&!passed.has(segment.id)&&!asWas.has(segment.id)).map(segment=>segment.id);
}
function checkMissingSmoke(missing){
  need(!missing.length,'已登記部署，這些還沒通過的區段要寫 smoke（短測依賴圖）：'+missing.join('、'));
}
function requireSmoke(run,segments,deploy){
  checkMissingSmoke(missingSmoke(run,segments,deploy));
}
function dispatchPackages(run){
  const binding=readJson(path.join(run,'binding.json'),{});
  return readJson(path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json'),{})?.packages||{};
}
function dispatchAt(run,cutoff){
  const {exactTime}=require('./contract-state.cjs');
  let latest=null,latestAt=-Infinity;
  for(const row of rows(run,'dispatch-history.jsonl')){
    const at=exactTime(row?.at);
    if(at!==null&&at<=cutoff&&at>=latestAt){latest=row;latestAt=at;}
  }
  return latest;
}
// Use only a package's owning segment and a dated collect, or the same in-flight attempt present at the cutoff.
// Referencing another segment's criterion, or having only a ready package, says nothing about when that segment began.
function inProgressAt(run,segments,cutoff,recovering){
  const {exactTime}=require('./contract-state.cjs');
  if(cutoff===null||cutoff>Date.now())return [];
  const task=lanes.taskRun(run),passed=lanes.passedSegments(task,segments);
  const taskDispatch=recovering?dispatchAt(task,cutoff):null;
  const openCriteria=new Set(taskDispatch?.openCriteria||[]);
  const started=new Set();
  for(const lane of lanes.all(task)){
    const packages=dispatchPackages(lane.run);
    const historical=!recovering||lane.run===task?taskDispatch:dispatchAt(lane.run,cutoff);
    const flight=historical?.inFlight||[];
    for(const item of Object.values(packages).flat()){
      if(!item?.segment)continue;
      const collected=exactTime(item.collectedAt);
      if(collected!==null&&collected<=cutoff||
        recovering&&item.handle&&flight.some(at=>at.id===item.id&&at.handle===item.handle))started.add(item.segment);
    }
    if(!recovering)for(const item of packages.inFlight||[])if(item?.segment)started.add(item.segment);
  }
  const openLanes=new Set(lanes.open(task).filter(lane=>{
    if(!recovering)return true;
    const added=exactTime(lane.addedAt);
    return added!==null&&added<=cutoff;
  }).map(lane=>lane.id));
  return segments.filter(segment=>!passed.has(segment.id)&&(!recovering||segment.criteria.some(id=>openCriteria.has(id)))&&
    (started.has(segment.id)||openLanes.has(segment.lane)&&(!recovering||segment.id===segment.lane))).map(segment=>segment.id);
}
// First registration saves the list even when empty. A legacy record that omitted it may restore the list at its
// original cutoff. Re-registering exactly the same settings can repair metadata while future segments still need smoke.
function writeDeploy(run,input){
  const deploy=validateDeploy(input,deployment.enabled(run)),task=lanes.taskRun(run);
  return lanes.withTaskLock(task,'deploy-write.lock',()=>{
    const file=lanes.taskFile(task,DEPLOY),segments=table(task);
    let prior=null;
    try{prior=JSON.parse(fs.readFileSync(file,'utf8'));need(prior&&Object.hasOwn(prior,'deploy'),'無法讀取原部署登記：'+file);}
    catch(error){if(error.code!=='ENOENT')throw error;}
    const recovering=prior&&!Object.hasOwn(prior,'inProgress'),unchanged=prior&&isDeepStrictEqual(prior.deploy,deploy);
    const {exactTime}=require('./contract-state.cjs');
    let asWas=prior?.inProgress||[];
    if(!prior&&deploy)asWas=inProgressAt(task,segments,Date.now(),false);
    if(recovering&&prior.deploy)asWas=inProgressAt(task,segments,exactTime(prior.at),true);
    const smokeMissing=missingSmoke(task,segments,deploy,asWas);
    if(prior&&!unchanged)checkMissingSmoke(smokeMissing);
    if(!unchanged||recovering)save(file,{deploy,at:prior?prior.at:new Date().toISOString(),inProgress:asWas});
    return {deploy,inProgress:asWas,smokeMissing};
  });
}
function files(dir){
  const out=[],walk=folder=>{for(const entry of fs.readdirSync(folder,{withFileTypes:true})){const full=path.join(folder,entry.name);
    if(entry.isDirectory())walk(full);else if(entry.isFile())out.push(full);}};
  if(fs.existsSync(dir))walk(dir);
  return out;
}
// Common secret formats; a placeholder password (asterisks, x's, angle brackets, a shell variable, REDACTED) in a
// connection string is not one.
const SECRETS=[['私鑰',/-----BEGIN [A-Z ]*PRIVATE KEY-----/],['AWS 金鑰',/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['GitHub 權杖',/\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/],['Slack 權杖',/\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['Anthropic 金鑰',/\bsk-ant-[A-Za-z0-9_-]{20,}/],['OpenAI 金鑰',/\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/],
  ['JWT',/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['帶密碼的連線字串',/\b[a-z][a-z0-9+.-]*:\/\/[^\s:\/@'"]+:(?!\*+@|x+@|<[^>]*>@|\$\{[^}]*\}@|REDACTED@)[^\s@\/'"]+@/i],
  ['Telegram bot token',/\b\d{8,10}:[A-Za-z0-9_-]{35}\b/]];
function secretHits(dir){
  const hits=[];
  for(const file of files(dir)){
    // The whole file (Jay 2026-12-04 4A): a browser recording or a log can carry a token anywhere in it.
    const body=fs.readFileSync(file,'utf8'),found=SECRETS.find(([,pattern])=>pattern.test(body));
    if(found)hits.push({file:path.relative(dir,file),kind:found[0]});
  }
  return hits;
}
// The sample set a contract test ran on: every file of every folder, by path and content. test-run.py --kind contract
// computes the same value, sorting by UTF-8 bytes in both languages.
function samplesHash(dirs){
  const byBytes=(a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b));
  let body='';
  for(const root of [...new Set(dirs.map(dir=>fs.realpathSync(dir)))].sort(byBytes))
    for(const rel of files(root).map(file=>path.relative(root,file).split(path.sep).join('/')).sort(byBytes))
      body+=root+'\0'+rel+'\0'+sha256(fs.readFileSync(path.join(root,rel)))+'\n';
  return 'sha256:'+sha256(body);
}
// The mainline records each smoke run (Jay 2026-12-03 5A): every scenario PASS, FAIL with its defect, or SKIPPED with the
// failed scenario it depends on that kept it from running; a scenario whose dependency did not pass runs from saved
// samples. The run stops as a whole only for production data, a shared environment or safety, with evidence. Each
// criterion of a failed scenario counts once as an unsuccessful delivery (rework.cjs): the 2nd and 4th wait for research
// as a subagent's would. A run with a scenario passed and handoffs registered saves fresh samples without secrets (6A).
function record(run,input,now=Date.now()){
  return require('./test-batch.cjs').lock(run,()=>recordLocked(run,input,now));
}
function recordLocked(run,input,now){
  require('./rework.cjs').mainlineOnly('登記短測');
  const segment=table(run).find(item=>item.id===input?.segment);
  need(segment?.smoke,'segment 寫區段表裡有 smoke 的區段：'+JSON.stringify(input?.segment));
  need(text(input.commit),'commit 寫這場短測跑的版本（部署的提交）');
  const {exactTime,notLater}=require('./contract-state.cjs'),startedAt=exactTime(input.startedAt),finishedAt=exactTime(input.finishedAt);
  need(startedAt!==null&&notLater(finishedAt)&&finishedAt>=startedAt,'startedAt、finishedAt 寫這場實際的起訖時間（含日期、時間與時區，不晚於現在）');
  const batch=require('./test-batch.cjs'),cfg=readJson(path.join(lanes.taskRun(run),'binding.json'),{});
  // The batch the run tested, sealed or not: deploy-check asks for the deployed version's run even after a retest batch
  // has sealed that batch, for an early repair or because the supervisor froze the retest first.
  const batches=batch.load(run).batches,round=batches.find(b=>b.batchId===input.batchId&&b.commit===input.commit&&b.segments.includes(segment.id));
  // Test batches exist only in a V4 run (test-batch.cjs refuses an older one), so an older run records as v1.33.0 did.
  let shipped=null;
  if(cfg.workflowRevision===4){
    batch.authorize(run,'result');
    // The batch batchId names, when the run wrote its version another way: the refusal names the commit the batch stored.
    const named=round?null:batches.find(b=>b.batchId===input.batchId&&b.segments.includes(segment.id));
    need(round,'找不到區段 '+segment.id+' 在版本 '+input.commit+' 的測試批次'+(input.batchId?' '+input.batchId:'')+'：短測須先由監督凍結同版測試批次，batchId 填那一批'+
      (named?'。批次 '+named.batchId+' 存下的版本是 '+named.commit+'，這場測的若是這一版，commit 照抄 '+named.commit:''));
    need(startedAt>=Date.parse(round.at),'這場短測的開始時間早於批次 '+round.batchId+' 凍結的時間 '+round.at+'：只登記凍結之後實際跑的那一場');
    need(round.successor||!round.conflicts.length,'批次 '+round.batchId+' 有同題結果衝突：先由監督另開補驗批次解決衝突，再登記短測');
    batch.verifyEvidence(run,round);
    // On a target deploys go through, a run tests what the target ran from its start to its finish: the batch's own deploy,
    // or for a batch that never deployed, a deploy of its candidate. The run counts when it started after that deploy ended
    // and no other deploy attempt touched the target before it finished, and the record names that deploy's batch
    // (deployBatchId), the deploy deploy-check counts the run for (deployment.cjs deployed). A run that can never count is
    // refused here with the step that leads to one that can, so it never takes the batch's place (r4 finding 1, r5 R5B-1,
    // R5B-4). A batch whose deploy the target no longer runs deploys again and reruns. Once sealed it deploys no more, so
    // it owes no run, and deploy-check lists that deploy as one no smoke run tested (unrecordedDeploys) unless a run
    // recorded under any batch tested it. A run another attempt crossed is run again once the attempts have read back,
    // unless the target has settled on a deploy other than the one the run started on. A rerun would test that other
    // deploy, so the refusal gives at once the step above (A6 review finding 3).
    shipped=deployment.deployed(run,round,segment.id,undefined,startedAt,finishedAt);
    const on='批次 '+round.batchId+' 部署到目標 '+round.target,{tested,crossed}=shipped;
    const live=shipped.on&&crossed&&deployment.deployed(run,round,segment.id),moved=live&&!live.on&&!live.crossed;
    if(shipped.on&&!moved){
      need(startedAt>=shipped.since,'這場短測開始於 '+input.startedAt+'，早於'+(shipped.success?on:'目標 '+round.target+' 換成這個版本（批次 '+
        shipped.on.batchId+' 部署）')+' 結束的時間 '+new Date(shipped.since).toISOString()+
        '，測的不是部署後的版本，不會算數。請在目標上重跑短測，登記開始時間不早於這個時間的那一場');
      need(!crossed,'這場短測開始於 '+input.startedAt+'、結束於 '+input.finishedAt+'，這段期間目標 '+round.target+' 有其他部署嘗試（批次 '+crossed?.batchId+
        ' 的 '+crossed?.attemptId+'），測的不一定是同一個版本，不會算數。請等目標上的部署都讀回結果後，在目標上重跑短測，登記起訖之間沒有其他部署嘗試的那一場');
    }
    else if(moved||deployment.controlled(run).some(t=>t.target===round.target&&t.environment===round.environment)){
      need(!shipped.open,on+' 的嘗試 '+shipped.open?.attemptId+' 還沒有讀回結果，這場短測還不能算數。先用 segment-tests.cjs deploy-reconcile 只傳 {"attemptId":"'+shipped.open?.attemptId+
        '"} 查目標，讀回成功（deploy_success）後再登記。開始時間不早於部署指令結束的那一場都算數，部署程序中斷、沒有結束紀錄時以讀回成功的時間為準');
      // The run deploy-check counts for the batch's deploys, recorded under any batch (unrecordedDeploys), and the batch
      // a sealed batch's chain deploys next.
      const by=rows(run,RUNS).find(row=>row.segment===segment.id&&row.deployBatchId===round.batchId),head=batch.openBatch(batches,round.batchId);
      const version=d=>'批次 '+d.batchId+' 部署的版本 '+String(d.commit).slice(0,12);
      throw Error((moved?'這場短測開始於 '+input.startedAt+'、結束於 '+input.finishedAt+'，這段期間目標 '+round.target+' 有其他部署嘗試（批次 '+crossed.batchId+' 的 '+
        crossed.attemptId+'），目標現在跑的是'+version(live.tested)+'，已不是這一場開始時跑的版本，這一場不會算數。':
        shipped.success?'這場短測開始時，目標 '+round.target+' 跑的'+(tested?'是'+version(tested)+'，':'')+'不是'+on+' 的部署，測的不是本批的版本，不會算數。':'')+
        (shipped.success?round.successor?'批次 '+round.batchId+' 已由 '+round.successor+' 接續封存，不會再部署，這一場不用登記。'+(by?'批次 '+round.batchId+
        ' 的部署已由開始於 '+by.startedAt+' 的那一場短測測到（登記在批次 '+by.batchId+' 名下），部署前檢查已算它測過，不會再要求短測，也不會列在 untestedDeploys':
        '目標換成別的版本、部署也都讀回結果後，'+head+' 部署前不會要求這次部署的短測，部署前檢查會把它列在 untestedDeploys，標明從沒被短測測到。'+
        '換版前已跑完的那一場，照實際的開始與結束時間登記仍然算數'):
        '請照正常部署流程（segment-tests.cjs build、deploy-check、deploy）重新部署批次 '+round.batchId+'，讀回成功（deploy_success）後在目標上重跑短測再登記。'+
        '換版前已跑完的那一場，照實際的開始與結束時間登記仍然算數':
        round.successor?'批次 '+round.batchId+' 沒有部署到目標 '+round.target+' 過，已由 '+round.successor+' 接續封存，之後也不會再部署，這一場'+
        (moved?'':'不是在部署後的目標上跑的，')+'不用登記。請在 '+head+' 部署成功後登記 '+head+' 的短測':
        '批次 '+round.batchId+' 還沒有部署到目標 '+round.target+'，短測要測部署後的版本。先用 segment-tests.cjs build、deploy-check、deploy 部署，'+
        '讀回成功（deploy_success）後在目標上跑短測再登記'));
    }
  }
  const stopped=input.stopped??null;
  need(!stopped||Object.hasOwn(STOPS,stopped.reason)&&Array.isArray(stopped.evidence)&&stopped.evidence.length&&stopped.evidence.every(text),
    'stopped 只接受三種理由：'+Object.entries(STOPS).map(([key,label])=>key+'（'+label+'）').join('、')+'，並附 evidence');
  if(stopped){
    for(const file of stopped.evidence)batch.proof(run,file);
    if(round)need(round.exceptions.some(e=>e.exceptionId===stopped.exceptionId&&e.kind===stopped.reason&&stopped.evidence.includes(e.proof.path)),'整場停測須附相同監督裁決原件');
  }
  const graph=new Map(segment.smoke.scenarios.map(item=>[item.id,item])),results=new Map();
  // What a sealed batch never settled, unanswered or answered two ways, moved to its successor for a retest. The run lists
  // only settled scenarios; the record marks the rest as carried, so no guess fills the gap and no gap blocks the record.
  const carried=new Set(round?.successor?[...graph.keys()].filter(id=>!round.results.some(r=>r.id===id)||round.conflicts.some(r=>r.id===id)):[]);
  need(Array.isArray(input.scenarios),'scenarios 要列這一段每一條情境的結果');
  for(const item of input.scenarios){
    need(item&&graph.has(item.id)&&!results.has(item.id),'scenarios 每條情境只寫一次，只寫這一段的情境：'+JSON.stringify(item?.id));
    need(!carried.has(item.id),'情境 '+item.id+' 在批次 '+round?.batchId+' 沒有定案的結果（未作答或結果衝突），已轉入 '+round?.successor+' 重測：這場短測不要列它，紀錄會標明已轉入下一批');
    need(['PASS','FAIL','SKIPPED'].includes(item.outcome),'情境 '+item.id+' 的 outcome 寫 PASS、FAIL 或 SKIPPED');
    results.set(item.id,item);
  }
  const missing=[...graph.keys()].filter(id=>!results.has(id)&&!carried.has(id));
  need(!missing.length,'這些情境沒有寫結果：'+missing.join('、')+'（沒跑的寫 SKIPPED，blockedBy 寫擋住它的失敗情境）');
  const ancestors=id=>{const seen=new Set(),walk=key=>{for(const dep of graph.get(key).dependsOn)if(!seen.has(dep)){seen.add(dep);walk(dep);}};walk(id);return seen;};
  for(const item of results.values()){
    const where='情境 '+item.id;
    const result=round?.results.find(r=>r.id===item.id);
    if(round)need(result&&((result.outcome==='BLOCKED'&&item.outcome==='SKIPPED')||item.outcome===result.outcome)&&
      item.defect===result.defect&&item.blockedBy===result.blockedBy&&item.evidence?.includes(result.proof.path)&&
      (!item.fromSample||result.sampleSources.length),where+' 與逐題測試結果或原件不符');
    need(!item.commit||item.commit===input.commit,where+' 版本不一致');
    for(const file of item.evidence||[])if(round||path.isAbsolute(file))batch.proof(run,file);
    if(item.outcome==='FAIL')need(text(item.defect),where+' 失敗要寫 defect（缺陷代號）');
    if(item.outcome==='SKIPPED'){
      if(!round&&(item.blockedBy!==undefined||!stopped))need(results.get(item.blockedBy)?.outcome==='FAIL'&&ancestors(item.id).has(item.blockedBy),
        where+' 跳過要寫 blockedBy：擋住它的失敗情境，而且要是它直接或間接依賴的情境；只有整場停下（stopped）才可以不寫');
      // Legacy contracts may still have opaque log references. With actual files,
      // unclassified handoffs require review before the claimed dependency can be skipped.
      if(!round&&!stopped&&segment.smoke.handoffs.some(h=>files(h.samples).length)&&
        results.get(item.blockedBy).evidence?.some(file=>path.isAbsolute(file)))
        need(item.evidence?.length&&item.evidence.every(f=>path.isAbsolute(f))&&text(item.reason)&&text(item.next),'有交接樣本，跳過要附不適用的核對原件、原因與下一步');
      continue;
    }
    need(Array.isArray(item.evidence)&&item.evidence.length&&item.evidence.every(text),where+' 要附 evidence');
    // The batch checked each answer's inputs when it was given; a carried dependency is read from the batch.
    const unmet=graph.get(item.id).dependsOn.filter(dep=>(carried.has(dep)?round.results.find(r=>r.id===dep):results.get(dep))?.outcome!=='PASS');
    need(!unmet.length||item.fromSample===true,where+' 依賴的 '+unmet.join('、')+' 沒有通過，要從存下的樣本起跑並標 fromSample:true');
  }
  const samples=input.samples??[],registered=new Set(segment.smoke.handoffs.map(item=>item.samples));
  need(Array.isArray(samples)&&samples.every(dir=>path.isAbsolute(dir||'')),'samples 列這一場存下樣本的資料夾（絕對路徑）');
  need(!registered.size||![...results.values()].some(item=>item.outcome==='PASS')||samples.length,'這一段有交接物，有情境通過時要附這一場存下的樣本資料夾 samples');
  for(const dir of samples){
    need(registered.has(path.resolve(dir)),'樣本資料夾要是區段表登記的交接物樣本資料夾：'+dir);
    need(files(dir).some(file=>fs.statSync(file).mtimeMs>=startedAt),'樣本資料夾裡沒有這場開始後寫入的檔案：'+dir);
    const hits=secretHits(dir);
    need(!hits.length,'樣本裡有秘密格式，去敏後再登記：'+hits.slice(0,5).map(hit=>hit.file+'（'+hit.kind+'）').join('、'));
  }
  const list=[...results.values()],failed=list.filter(item=>item.outcome==='FAIL');
  // A downstream PASS cannot make an upstream sample a real input.
  const real=id=>round?!carried.has(id)&&round.results.find(r=>r.id===id)?.real:results.get(id).outcome==='PASS'&&!results.get(id).fromSample;
  const chainComplete=segment.smoke.scenarios.filter(item=>item.endToEnd).every(item=>real(item.id)&&[...ancestors(item.id)].every(real));
  // A failure blocks the chain when another scenario depends on it.
  const blocking=failed.filter(item=>segment.smoke.scenarios.some(other=>other.dependsOn.includes(item.id))).map(item=>({scenario:item.id,defect:item.defect.trim()}));
  const id='smoke-'+sha256(JSON.stringify([segment.id,input.commit.trim(),input.startedAt])).slice(0,16),at=new Date(now).toISOString();
  // One run per batch and segment answers for the batch's deploy. A run recorded before that deploy, while its target
  // was not yet registered, answers for none and does not take the place of the run after it.
  const prior=rows(run,RUNS).find(row=>row.id===id||round&&row.batchId===round.batchId&&row.segment===segment.id&&
    !(shipped?.on&&Date.parse(row.startedAt)<shipped.since));
  const fingerprint=batch.digest(input);
  // Either way the recorded run counts. A V4 run keeps a copy that differs from it for the supervisor and refuses the
  // copy, with the step to a retest that can count, a revision of the batch its chain is open at (A6 review finding 1).
  // An older run answers any copy with the record, as v1.33.0 did.
  if(prior&&cfg.workflowRevision===4&&prior.fingerprint!==fingerprint){
    const name=path.join(lanes.taskRun(run),'smoke-conflicts.jsonl');
    require('./telemetry-hook.cjs').append(name,JSON.stringify({id:prior.id,at,fingerprint,input})+'\n',{mode:0o600,flush:true});
    const retest='要重測，請監督以修訂批次接續 '+batch.openBatch(batches,prior.batchId)+'（test-batch.cjs freeze 附 previousBatchId、impact、reason 與 receipt），凍結後重跑短測，用新批次的 batchId 登記';
    throw Error(prior.id===id?'同場短測重送結果衝突，已保留兩份，須核對原件。開始於 '+prior.startedAt+' 的這一場已登記在批次 '+prior.batchId+' 名下'+
      (prior.deployBatchId?'，算在批次 '+prior.deployBatchId+' 的部署':'')+'，同一場只登記一次，改填別的批次也不會再登記。'+retest:
      '批次 '+round.batchId+' 的區段 '+segment.id+' 已登記開始於 '+prior.startedAt+
      ' 的那一場短測，同一批每個區段只算一場，開始於 '+input.startedAt+' 的這一場不登記，已存進 smoke-conflicts.jsonl 供監督核對原件。'+
      '同一版只是重跑一次不用再登記，各情境結果已和本批逐題結果一致。'+retest);
  }
  if(prior)return {recorded:false,duplicate:true,id,segment:prior.segment,commit:prior.commit,chainComplete:prior.chainComplete,blocking:prior.blocking};
  const counted=new Map();
  for(const item of failed)for(const criterionId of graph.get(item.id).criteria)if(!counted.has(criterionId))counted.set(criterionId,item);
  // Failures go in first; a retry after a crash finds them by smokeId and does not count them twice.
  const already=new Set(require('./rework.cjs').rows(run).filter(row=>row.smokeId===id).map(row=>row.criterionId));
  append(run,'acceptance-history.jsonl',[...counted].filter(([criterionId])=>!already.has(criterionId)).map(([criterionId,item])=>({kind:'verdict',criterionId,outcome:'FAIL',source:'smoke',
    smokeId:id,scenario:item.id,defect:item.defect.trim(),reason:'短測 '+segment.id+' 情境 '+item.id+' 失敗（缺陷 '+item.defect.trim()+'）',at})));
  append(run,RUNS,[{id,fingerprint,...(round?{batchId:round.batchId}:{}),...(shipped?.on?{deployBatchId:shipped.on.batchId}:{}),segment:segment.id,lane:laneId(run),commit:input.commit.trim(),startedAt:input.startedAt,finishedAt:input.finishedAt,
    scenarios:list.map(item=>({id:item.id,outcome:item.outcome,...(item.defect?{defect:item.defect.trim()}:{}),...(item.blockedBy?{blockedBy:item.blockedBy}:{}),
      ...(item.fromSample===true?{fromSample:true}:{}),real:real(item.id)&&[...ancestors(item.id)].every(real),evidence:item.evidence||[]}))
      .concat([...carried].map(id=>({id,outcome:'SKIPPED',carriedTo:round.successor,real:false,evidence:[]}))),
    ...(stopped?{stopped:{reason:stopped.reason,evidence:stopped.evidence}}:{}),samples:samples.map(dir=>path.resolve(dir)),chainComplete,blocking,at}]);
  const rework=require('./rework.cjs').status(run).filter(item=>counted.has(item.criterionId));
  return {recorded:true,id,segment:segment.id,commit:input.commit.trim(),chainComplete,blocking,failedCriteria:[...counted.keys()],
    ...(carried.size?{carried:[...carried],carriedTo:round.successor}:{}),
    rework:rework.map(item=>({criterionId:item.criterionId,failures:item.failures,held:item.held,next:item.next}))};
}
// Adopted fix packages of every lane: [缺陷] names the defects, collect recorded the delivered commit and when.
function fixPackages(run){
  return lanes.all(run).flatMap(lane=>{
    const binding=readJson(path.join(lane.run,'binding.json'),{}),snapshot=readJson(path.join(lane.run,binding.dispatchAudit?.snapshot||'dispatch.json'),{});
    return ['returned','completed'].flatMap(list=>snapshot.packages?.[list]||[]).filter(item=>item.defects?.length&&text(item.commit))
      .map(item=>({id:item.id,defects:item.defects,commit:item.commit,collectedAt:item.collectedAt||null,criteria:item.acceptanceIds,segment:item.segment,batchId:item.batchId,failureProofs:item.failureProofs}));
  });
}
function ancestor(repo,older,newer){try{execFileSync('git',['-C',repo,'merge-base','--is-ancestor',older,newer],{stdio:'ignore'});return true;}catch{return false;}}
// Before a deploy (Jay 2026-12-03 7A'): the last deployed version of this segment has its smoke run recorded; the commit
// passed the contract test on the samples saved now (none saved yet, none needed); and every defect that blocked the
// chain in the latest run has an adopted fix inside this commit, or the supervisor deferred it in deploy.json.
function deployCheck(run,input,now=Date.now()){
  if(deployment.enabled(run))return deployment.preflight(run,input);
  const row=inspectDeploy(run,input,now);
  append(run,CHECKS,[row]);
  return row;
}
// A deploy and the build it uses wait on the same segment prerequisites for this candidate (segment-actions blockers).
const prerequisites=(run,segment,ids,commit)=>require('./segment-actions.cjs').blockers(run,segment,'sharedTest',ids,commit).map(i=>'共用實測前置尚缺 '+i.reason.join('、'));
function inspectDeploy(run,input,now=Date.now()){
  require('./rework.cjs').mainlineOnly('登記部署前檢查');
  const registered=readDeploy(run),deploy=registered?.deploy;
  need(deploy,'這個任務沒有登記部署指令（監督用 supervise.cjs deploy 登記）');
  const segment=table(run).find(item=>item.id===input?.segment),asWas=(registered.inProgress||[]).includes(segment?.id);
  need(segment?.smoke||asWas,'segment 寫區段表裡有 smoke 的區段：'+JSON.stringify(input?.segment)+'（區段表裡這段還沒有 smoke 時，請監督用 supervise.cjs segments 補短測依賴圖）');
  need(text(input.commit),'commit 寫這次要部署的提交');
  const commit=input.commit.trim(),runs=(deployment.enabled(run)?deployment.journal(run,RUNS):rows(run,RUNS)).filter(row=>row.segment===segment.id);
  const ids=input.criteria||segment.criteria;
  need(Array.isArray(ids)&&ids.length&&ids.every(id=>segment.criteria.includes(id)),'部署範圍須列本段有效條文');
  const problems=prerequisites(run,segment.id,ids,commit);
  // A segment in progress before its run registered deploys has no smoke graph to check against: the check only lets
  // this one deploy through (Jay 2026-12-04 3A).
  if(!segment.smoke){
    const row={at:new Date(now).toISOString(),segment:segment.id,lane:laneId(run),commit,ok:!problems.length,problems,inProgress:true};
    return row;
  }
  const unrecorded=deployment.enabled(run)?unrecordedDeploys(run,input.batchId,segment.id,runs):null;
  if(unrecorded)problems.push(...unrecorded.problems);
  else{
    // Only a permit actually consumed by an observed deployment requires smoke.
    const permits=rows(run,CHECKS).filter(row=>row.ok);
    const last=lanes.all(run).flatMap(lane=>[...pairDeploys(permits.filter(x=>x.lane===lane.id),
      readJson(path.join(lane.run,'daemon-state.json'),{})?.deploys||[])])
      .filter(([,row])=>row?.segment===segment.id).sort(([a],[b])=>Date.parse(a.at)-Date.parse(b.at)).at(-1)?.[1];
    if(last&&!sameCommit(run,last.commit,commit)&&!runs.some(row=>sameCommit(run,row.commit,last.commit)))problems.push('上一次部署的版本 '+last.commit+' 還沒登記短測：先用 segment-tests.cjs record 登記那一場的結果');
  }
  const saved=segment.smoke.handoffs.map(item=>item.samples).filter(dir=>files(dir).length);
  if(saved.length){
    const summary=path.isAbsolute(input.contractTest||'')?readJson(input.contractTest,null):null;
    if(!summary)problems.push('這一段有存下的交接物樣本，contractTest 要寫契約測試摘要的絕對路徑（test-run.py --kind contract 產生的 .summary.json）');
    else if(summary.kind!=='contract'||summary.exit!==0)problems.push('契約測試沒有通過，或不是用 --kind contract 跑的：'+input.contractTest);
    else if(!sameCommit(run,summary.commit,commit)||summary.dirty)problems.push('契約測試跑的是 '+summary.commit+(summary.dirty?'（有未提交的改動）':'')+'，不是這次要部署的 '+commit);
    else if(summary.samplesHash!==samplesHash(saved))problems.push('契約測試用的樣本和目前存下的不一致（'+saved.join('、')+'）：樣本更新後要重跑契約測試');
  }
  const deferred=new Set(deploy.deferred.map(item=>item.defect)),fixes=fixPackages(run);
  for(const block of (runs.at(-1)?.blocking||[]).filter(item=>!deferred.has(item.defect))){
    const adopted=fixes.filter(item=>item.defects.includes(block.defect));
    if(!adopted.length)problems.push('擋鏈缺陷 '+block.defect+'（情境 '+block.scenario+'）還沒有已採用的修正包：修正包寫 [缺陷] '+block.defect+'，收件時結果檔寫 commit');
    else if(!adopted.some(item=>ancestor(deploy.repo,item.commit,commit)))
      problems.push('擋鏈缺陷 '+block.defect+' 的修正（'+adopted.map(item=>item.id+' '+item.commit).join('、')+'）不在這次部署的提交 '+commit+' 裡');
  }
  const row={at:new Date(now).toISOString(),segment:segment.id,lane:laneId(run),commit,ok:!problems.length,problems,...(input.contractTest?{contractTest:input.contractTest}:{}),
    ...(unrecorded?.untested.length?{untestedDeploys:unrecorded.untested}:{})};
  return row;
}
// A test batch and the revisions frozen after it with previousBatchId test one feature set, and a revision may change the
// candidate, the delivery target or both (test-batch.cjs freeze). Every version this chain deployed for the segment, on
// any target, has its smoke run recorded before the next deploy while its target still runs it, so a failure seen on a
// target the chain has left is still counted. A batch tests one commit on one target and records one run per segment, so
// the run that tested one of its deploys stands for each of them. Record writes into each run the deploy it answers for,
// judged from the run's start to its finish (deployBatchId), and a run counts here for that deploy: a run recorded under
// a later batch on the same candidate counts for the deploy it tested (deployment.cjs deployed, r5 R5B-1, R5B-4). Once a
// deploy outside the chain has replaced a deploy with no run recorded, no run can test it any more, since a run after the
// replacement tests the other deploy, so asking for one would strand the chain. It is listed instead (untested), without
// blocking, so the supervisor and the reports see a deploy no smoke run tested. While an attempt on its target is not
// settled, what the target runs is not known, so the run is still asked for, with the attempt to read back. An attempt
// of the batch being checked is that deploy itself, reserved when claim checks again (deploy-check refuses while an
// attempt on its target is unsettled), so it does not count.
function unrecordedDeploys(run,batchId,segmentId,runs){
  const batches=new Map(require('./test-batch.cjs').load(run).batches.map(b=>[b.batchId,b])),chain=new Set(),events=deployment.journal(run);
  for(let id=batchId;text(id)&&!chain.has(id);id=batches.get(id)?.previousBatchId)chain.add(id);
  const left=[...chain].filter(id=>batches.has(id)).map(id=>deployment.deployed(run,batches.get(id),segmentId,events)).filter(({success:d})=>d&&
    !runs.some(row=>row.deployBatchId===d.batchId)).sort((a,b)=>Date.parse(a.success.at)-Date.parse(b.success.at));
  const gone=x=>!x.on&&x.replaced&&(!x.crossed||x.crossed.batchId===batchId),version=d=>'批次 '+d.batchId+' 部署到目標 '+d.target+' 的版本 '+String(d.commit).slice(0,12);
  return {problems:left.filter(x=>!gone(x)).map(({success:d,since,crossed})=>version(d)+'，區段 '+segmentId+' 還沒登記短測。同一批功能以修訂接續的各批，'+
      '目標還在跑的每次部署都要先登記短測才能再部署，換了目標也一樣。請用 segment-tests.cjs record 登記那一場（batchId 填 '+d.batchId+'），已封存的批次只列已定案的情境，'+
      '其餘會記為已轉入下一批，不必回原目標重測。算數的是開始時間不早於部署結束（'+new Date(since).toISOString()+'），而且到結束時目標都沒有其他部署嘗試的那一場。'+
      (crossed?'目標上還有沒讀回結果的部署嘗試（批次 '+crossed.batchId+' 的 '+crossed.attemptId+'），目標現在跑哪個版本還不確定，先用 segment-tests.cjs deploy-reconcile 只傳 {"attemptId":"'+
      crossed.attemptId+'"} 查目標。':'')+'整場停測時依 stopped 的三種理由，附該批的監督裁決與證據登記'),
    untested:left.filter(gone).map(({success:d,replaced:by})=>version(d)+'（嘗試 '+events.findLast(e=>e.kind==='deploy_success'&&e.batchId===d.batchId).attemptId+
      '），區段 '+segmentId+' 還沒登記短測，目標就換成批次 '+by.batchId+' 部署的版本 '+String(by.commit).slice(0,12)+'（嘗試 '+by.attemptId+'，'+by.at+
      ' 讀回成功），這次部署從沒被短測測到。目標已不再跑這個版本，之後的部署前檢查不要求補登，只列出來讓監督核對')};
}
// The registered deploy command a shell command line runs, judged on each command the shell runs (the platform's
// shellCommands): text that only mentions it, quoted or as another command's argument, is not a deploy.
function deployCommands(run){
  const d=readDeploy(run)?.deploy;
  return d&&deployment.enabled(run)?[...d.commands,{adapters:(d.targets||[]).map(t=>t.adapter)}]:d?.commands||[];
}
// What a launcher runs, read by the V4 watcher only. Legacy detection and the shared shellCommands stay as v1.33.0 had
// them. A command launcher runs the rest of its line as a command. A script launcher runs the file its first operand
// names, and a shell given -c runs the rest of its line as a command line. With no file named, - or /dev/stdin, or a
// shell given -s, it runs the code on its standard input. Each entry lists the options that take a value and the options
// after which no file runs (a syntax check, a listing, code given inline). Any other option is a flag by the same rule,
// so a new flag needs no entry. timeout takes its duration before the command.
const LAUNCHERS=(()=>{
  const shell=['shell','o O rcfile init-file','n'],python=['script','W X','c'];
  const table={env:['command','u C P unset chdir'],nice:['command','n adjustment'],setsid:['command'],caffeinate:['command','t w'],
    stdbuf:['command','i o e input output error'],nohup:['command'],time:['command','o f output format'],exec:['command','a'],
    command:['command','','v V'],builtin:['command'],eval:['command'],timeout:['command','s k signal kill-after','',1],doas:['command','u a','C L'],
    sudo:['command','u g C D h p r t T U R user group close-from chdir host prompt role type command-timeout other-user chroot',
      'l v K V e list validate remove-timestamp version edit'],
    sh:shell,bash:shell,zsh:shell,dash:shell,ksh:shell,source:['script'],'.':['script'],python,python3:python,
    node:['script','r C require import loader experimental-loader conditions input-type title env-file','e p c eval print check test run']};
  const set=list=>new Set((list||'').split(' ').filter(Boolean));
  return new Map(Object.entries(table).map(([name,[runs,value,stop,skip=0]])=>[name,{runs,value:set(value),stop:set(stop),skip}]));
})();
// The shared split drops these words when no option follows them. The V4 watcher marks them first, so options stay.
const STRIPPED='env|time|nohup|exec|sudo|command|timeout';
const MARK=new RegExp('(^|[\\s;&|(){}`\'"])('+STRIPPED+')(?=\\s)','g'),MARKED=new RegExp('(^| )@('+STRIPPED+')(?= |$)','g');
// Redirections are not words of a command, wherever they stand. What comes in on standard input is kept: a file, a
// here-string, or @fedN for the commands whose output a pipe or a substitution hands over (deployHit).
function input(words){
  const rest=[];let from=null;
  for(let i=0;i<words.length;i++){
    const m=/^(\d*)(<<<|<<-?|<>|<|>>|>\||>)(.*)$/.exec(words[i]);
    if(!m){rest.push(words[i]);continue;}
    const target=m[3]||words[++i]||null;
    if(m[2][0]==='<'&&(!m[1]||m[1]==='0'))from=/^<<-?$/.test(m[2])?null:target;
  }
  return {rest,from};
}
// What one command runs through its launchers. Returns the registered command it matches at any step, or the word
// naming the file it runs with the launcher that runs it, or null when it runs none. A shell reads a -c line given in
// quotes again, split on spaces.
function launched(words,registered,paths){
  const opened=new Set(),stdin=input(words);
  for(let rest=stdin.rest;rest.length;){
    const hit=registered(rest.join(' ').replace(MARKED,'$1$2'));
    if(hit)return {hit};
    const via=rest[0].replace(MARKED,'$1$2'),spec=LAUNCHERS.get(path.basename(via));
    if(!spec)return {script:rest[0]};
    let i=1,line=spec.runs==='command',piped=false;
    for(;i<rest.length;i++){
      const word=rest[i];
      if(word==='--'){i++;break;}
      if(word==='-'||spec.runs==='command'&&/^[A-Za-z_]\w*=/.test(word))continue;
      if(!/^-./.test(word))break;
      const names=word.startsWith('--')?[word.slice(2).split('=')[0]]:[...word.slice(1)];
      for(const [k,name] of names.entries()){
        if(spec.stop.has(name))return null;
        if(spec.runs==='shell'&&name==='c')line=true;
        else if(spec.runs==='shell'&&name==='s')piped=true;
        else if(spec.value.has(name)){if(k===names.length-1&&!word.includes('='))i++;break;}
      }
    }
    rest=rest.slice(i+spec.skip);
    if(!line){
      const file=piped||!rest.length||rest[0]==='/dev/stdin'?stdin.from:rest[0];
      return file?{script:file,via}:null;
    }
    const quoted=spec.runs==='shell'&&/^@path(\d+)$/.exec(rest[0]||'');
    if(quoted&&paths[quoted[1]]!==undefined&&!opened.has(quoted[1])){opened.add(quoted[1]);rest=[...paths[quoted[1]].split(' '),...rest.slice(1)];}
  }
  return null;
}
// A pipe hands what the commands before it print to the standard input of the command after it, written there as a
// redirection from @fedN, the words of those commands. Quoted text is data, except the line a shell is given with -c.
function piped(line,feed){
  const inserts=[],outer=[];let from=0,stages=[],quote=null,code=null;
  for(let i=0;i<line.length;i++){
    const c=line[i];
    if(quote){if(c==='\\'&&quote==='"')i++;else if(c===quote)quote=null;continue;}
    if(code==='"'&&c==='\\'){i++;continue;}
    if(c===code){({from,stages,code}=outer.pop());continue;}
    if(c==='"'||c==="'"){
      if(/bash -c\s*$/.test(line.slice(0,i))){outer.push({from,stages,code});code=c;stages=[];from=i+1;}
      else quote=c;
      continue;
    }
    if(c==='|'&&line[i+1]!=='|'&&line[i-1]!=='|'&&line[i-1]!=='>'){
      stages.push(line.slice(from,i));
      if(line[i+1]==='&')i++;
      from=i+1;
      inserts.push([from,' < '+feed(stages.join(' '))+' ']);
    }else if(/[;&|\n(){}`]/.test(c)){stages=[];from=i+1;}
  }
  return inserts.reduceRight((text,[at,add])=>text.slice(0,at)+add+text.slice(at),line);
}
function deployHit(parts,commands,split){
  const watch=commands.find(c=>c.adapters);
  // Keep quoted executable paths as single words during shell parsing. The
  // ordinary parser intentionally erases strings, including the wrapper path.
  // A shell reads its code from a file, from its standard input or from a -c line. Where that code comes from the output
  // of other commands, their words are kept as @fedN and judged as the file would be (r4 finding 2).
  const paths=[],fed=[],feed=source=>'@fed'+(fed.push(source.split(/[\s'"`<>()$;|&{}]+/).filter(Boolean))-1);
  // A substitution runs its own command wherever it stands, in double quotes too, where the shared split reads text as
  // data. That command is judged as a command of its own, and where what it prints is code, the printed words as well.
  const commandsOf=command=>{
    const inner=[],ran=source=>(inner.push(source),feed(source));
    return [...split(piped(command
    .replace(/\$\{(\w+)\}/g,'$$$1')
    .replace(/(["'])([^"'\n;&|`<>]+?\.(?:(?:ba|z)?sh|[cm]?js|py))\1/g,(_,quote,file)=>'@path'+(paths.push(file)-1))
    // eval reads its words as a command line, as bash -c does. So does a shell given -c and a quoted line, whatever
    // the shell and its other options. Both are written as bash -c, which the shared split opens.
    .replace(/(^|[\s;&|(){}`])eval(?=\s)/g,'$1bash -c')
    .replace(/(^|[\s;&|(){}`/])(?:ba|z|da|k)?sh(?:\s+-[a-zA-Z]+)*\s+-[a-zA-Z]*c(?=\s+(?:['"]|\$\(|`))/g,'$1bash -c')
    // A command substitution that fills a -c line or a here-string is code read from what that command prints, and so
    // is a file read through process substitution. Text in single quotes after <<< is given as it is, so nothing in it
    // runs. Copying a descriptor says nothing of what runs, and &> is >.
    .replace(/((?<![\w.-])bash -c|<<<)\s*(?:(["'])(?:\$\(([^()]*)\)|`([^`]*)`)([^"']*)\2|\$\(([^()]*)\)|`([^`]*)`)/g,
      (_,how,quote,a,b,rest='',c,d)=>(how==='<<<'?'':'bash -s ')+'< '+(how==='<<<'&&quote==="'"?feed:ran)(a??b??c??d)+' '+rest)
    .replace(/((?<![\w.-])bash -c\s*)?('[^']*'|"((?:\\.|[^"\\])*)")|<\(([^()]*)\)/g,(all,code,quoted,body,source)=>{
      if(source!==undefined)return ran(source);
      const runs=code||body===undefined?[]:[...body.matchAll(/(?<!\\)(?:\$\(([^()]*)\)|`([^`]*)`)/g)];
      for(const m of runs)inner.push(m[1]??m[2]);
      return runs.length?"''":all;
    })
    .replace(/\d*[<>]&(?:\d+|-)/g,' ').replace(/&(>>?)/g,'$1'),feed)
    .replace(MARK,'$1@$2')),...inner.flatMap(commandsOf)];
  };
  if(split)parts=parts.flatMap(command=>watch?commandsOf(command):split(command));
  const registered=line=>commands.find(command=>typeof command==='string'&&(line===command||line.startsWith(command+' ')));
  for(const part of parts){
    const line=part.replace(/\s+/g,' ').trim();
    if(watch&&/(?:^| )(?:--dry-run|--check|--help|preflight|readback)(?: |$)/.test(line))continue;
    if(!watch){const hit=registered(line);if(hit)return hit;continue;}
    const found=launched(line.split(' '),registered,paths);
    if(found?.hit)return found.hit;
    if(!found)continue;
    // The file it runs, or each word of the commands whose output it runs, judged as a file run by that launcher.
    const given=/^@fed(\d+)$/.exec(found.script);
    for(const word of given&&fed[given[1]]||[found.script]){
      const script=word.replace(/^@path(\d+)$/,(_,i)=>paths[i]||word),base=path.basename(script);
      const hit=found.via&&(registered(found.via+' '+script)||registered(script));
      if(hit)return hit;
      if(watch.adapters.includes(script)||/(?:^|[-_.])deploy(?:[-_.]|$)/i.test(base)&&
        (!base.includes('.')||/\.(?:(?:ba|z)?sh|[cm]?js|py)$/i.test(base)))return base;
    }
  }
  return null;
}
// One passing check lets one deploy through (Jay 2026-12-04 1A): each deploy uses up the latest passing check of its
// conversation before it, and checks no deploy used up do not add up. The watcher sees the command, not the commit, so
// a deploy of another commit than the one checked is caught when its smoke run is recorded (smoke_ungated).
function pairDeploys(checks,deploys){
  const events=[...checks.map(check=>({at:Date.parse(check.at),check})),...deploys.map(deploy=>({at:Date.parse(deploy.at),deploy}))]
    .sort((a,b)=>a.at-b.at||Boolean(a.deploy)-Boolean(b.deploy));
  const used=new Map();let permit=null;
  for(const event of events){
    if(event.check){permit=event.check;continue;}
    used.set(event.deploy,permit);permit=null;
  }
  return used;
}
// Deploys this conversation ran without a passing check of its own left for them, out of its whole deploy history.
function uncheckedDeploys(run,deploys){
  if(deployment.enabled(run))return deployment.observe(run,deploys);
  const lane=laneId(run),used=pairDeploys(rows(run,CHECKS).filter(row=>row.ok&&row.lane===lane),deploys);
  return deploys.filter(item=>!used.get(item));
}
// Deploys per segment for the dashboard, from every lane's watcher: a deploy belongs to the segment of the passing check
// it used up. Shown only, with no limit.
function deployStats(run){
  if(deployment.enabled(run))return deployment.stats(run);
  const checks=rows(run,CHECKS).filter(row=>row.ok),out={};
  for(const lane of lanes.all(run)){
    const deploys=readJson(path.join(lane.run,'daemon-state.json'),{})?.deploys||[],used=pairDeploys(checks.filter(row=>row.lane===lane.id),deploys);
    for(const item of deploys){
      const entry=out[used.get(item)?.segment||'unmatched']||={count:0,minutes:0};
      entry.count++;if(item.finishedAt)entry.minutes+=Math.max(0,(Date.parse(item.finishedAt)-Date.parse(item.at))/60000);
    }
  }
  for(const entry of Object.values(out))entry.minutes=Math.round(entry.minutes);
  return out;
}
// What the dispatch audit raises from these records: a smoke run on a version that never passed deploy-check; blocking
// fixes all adopted 30 minutes ago with no passing check since (both to the conversation that recorded the run); and on
// the integrating lane a started segment whose live tests have no slot yet.
function auditIssues(run,binding,snapshot,now=Date.now()){
  const out=[],deploy=readDeploy(run)?.deploy;
  if(deploy){
    const lane=laneId(run),checks=rows(run,CHECKS).filter(row=>row.ok),fixes=fixPackages(run),deferred=new Set(deploy.deferred.map(item=>item.defect)),latest=new Map();
    for(const row of rows(run,RUNS))latest.set(row.segment,row);
    for(const row of [...latest.values()].filter(item=>item.lane===lane)){
      if(!checks.some(check=>check.segment===row.segment&&sameCommit(run,check.commit,row.commit)))
        out.push({kind:'smoke_ungated',affected:[row.segment],detail:{segment:row.segment,commit:row.commit,smokeId:row.id}});
      const open=row.blocking.filter(item=>!deferred.has(item.defect));
      const adoptedAt=open.map(item=>Math.min(...fixes.filter(fix=>fix.defects.includes(item.defect)).map(fix=>Date.parse(fix.collectedAt)).filter(Number.isFinite)));
      const readyAt=Math.max(...adoptedAt);
      if(open.length&&Number.isFinite(readyAt)&&now-readyAt>=DUE_MS&&!checks.some(check=>check.segment===row.segment&&Date.parse(check.at)>readyAt))
        out.push({kind:'deploy_due',affected:[row.segment],detail:{segment:row.segment,smokeId:row.id,defects:open.map(item=>item.defect),readySince:new Date(readyAt).toISOString()}});
    }
  }
  if(!binding?.lane){
    const booked=new Set((readJson(lanes.taskFile(run,LIVE),{})?.tests||[]).map(item=>item.segment+'/'+item.id));
    const started=new Set(Object.values(snapshot?.packages||{}).flat().map(item=>item?.segment).filter(Boolean));
    for(const segment of table(run).filter(item=>item.liveTests?.length&&(item.lane||started.has(item.id)))){
      const missing=segment.liveTests.filter(item=>!booked.has(segment.id+'/'+item.id));
      if(missing.length)out.push({kind:'live_test_unscheduled',affected:missing.map(item=>segment.id+'/'+item.id),detail:{segment:segment.id,tests:missing}});
    }
  }
  return out;
}
// The supervisor books a slot for a live test with Jay's words (Jay 2026-12-03 4A); booking the same test again replaces it.
function scheduleLiveTest(run,input,now=Date.now()){
  const segment=table(run).find(item=>item.id===input?.segment),test=segment?.liveTests?.find(item=>item.id===input.id);
  need(test,'segment 與 id 寫區段表 liveTests 裡的即時測試');
  const at=require('./contract-state.cjs').exactTime(input.at);
  need(at!==null&&at>now,'at 寫約好的開始時間（含日期、時間與時區，晚於現在）');
  need(text(input.quote),'quote 寫 Jay 約這個時段的原話');
  const file=lanes.taskFile(run,LIVE),value=readJson(file,{tests:[]});
  value.tests=value.tests.filter(item=>!(item.segment===segment.id&&item.id===test.id));
  const booked={segment:segment.id,id:test.id,at:new Date(at).toISOString(),minutes:test.minutes,what:test.what,quote:input.quote.trim(),recordedAt:new Date(now).toISOString()};
  value.tests.push(booked);save(file,value);
  return booked;
}
const liveKey=item=>item.segment+'/'+item.id+'@'+item.at;
// Slots starting within 30 minutes that Jay has not heard of; told holds the keys already sent.
function liveTestsDue(run,told=[],now=Date.now()){
  return (readJson(lanes.taskFile(run,LIVE),{})?.tests||[]).filter(item=>{const at=Date.parse(item.at);return at>now&&at-now<=LIVE_NOTICE_MS&&!told.includes(liveKey(item));});
}
// Each slot is told once, through the channel a stalled task uses (stall.toJay). Returns how many were told.
async function liveTestNotices(run,state,{title,supervisorId,platform,sendToThread=null,now=Date.now()}){
  const due=liveTestsDue(run,state.liveTestsTold||[],now);
  for(const item of due){
    const clock=new Date(item.at).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false});
    const body='長任務即時測試快開始了：'+(title||'監督對話')+'，區段 '+item.segment+' 的 '+item.id+'，'+clock+' 開始，大約 '+item.minutes+' 分鐘。\n要你當下做：'+item.what+
      '\n約定原話：'+item.quote+(platform==='codex'&&supervisorId?'\n監督對話：codex://threads/'+supervisorId:'');
    const outcome=await require('./stall.cjs').toJay(run,body,{sendToThread,key:'live-test-'+sha256(liveKey(item)).slice(0,16)});
    state.liveTestsTold=[...(state.liveTestsTold||[]),liveKey(item)].slice(-50);
    require('./telemetry-hook.cjs').append(path.join(run,LIVE_LOG),JSON.stringify({at:new Date(now).toISOString(),test:liveKey(item),...outcome})+'\n');
  }
  return due.length;
}
module.exports={DEPLOY,RUNS,CHECKS,LIVE,STOPS,DUE_MS,LIVE_NOTICE_MS,acyclic,validateSegment,validateTable,validateDeploy,readDeploy,requireSmoke,writeDeploy,
  secretHits,samplesHash,record,fixPackages,deployCheck,inspectDeploy,prerequisites,deployCommands,deployHit,uncheckedDeploys,deployStats,auditIssues,scheduleLiveTest,liveTestsDue,liveTestNotices};
if(require.main===module)process.once('exit',()=>{require('./telemetry-hook.cjs').capture(process.argv[3]);});
if(require.main===module){
  const [command,runArg,inputArg]=process.argv.slice(2);
  try{
    const commands={record,'deploy-check':deployCheck,build:deployment.build,deploy:deployment.execute,
      'deploy-reconcile':deployment.reconcile,'deploy-review':deployment.review};
    need(Object.hasOwn(commands,command)&&path.isAbsolute(runArg||'')&&path.isAbsolute(inputArg||''),'Usage: segment-tests.cjs '+Object.keys(commands).join('|')+' ABSOLUTE_RUN ABSOLUTE_INPUT_JSON');
    const input=JSON.parse(fs.readFileSync(inputArg,'utf8')),result=commands[command](runArg,input);
    console.log(JSON.stringify(result));
    if(result.ok===false)process.exitCode=1;
  }catch(error){console.error(error.message);process.exitCode=1;}
}
