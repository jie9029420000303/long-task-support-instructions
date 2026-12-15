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
const append=(run,name,list)=>{if(list.length)fs.appendFileSync(lanes.taskFile(run,name),list.map(row=>JSON.stringify(row)).join('\n')+'\n');};
const laneId=run=>lanes.laneOf(run)?.id||lanes.MAIN;
const sha256=value=>crypto.createHash('sha256').update(value).digest('hex');
// A short and a full commit ID name the same commit.
const sameCommit=(a,b)=>text(a)&&text(b)&&Math.min(a.length,b.length)>=7&&(a.startsWith(b)||b.startsWith(a));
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
function validateDeploy(input){
  if(input===null)return null;
  need(input&&Array.isArray(input.commands)&&input.commands.length&&input.commands.every(text),'deploy.commands 列主線部署時下的指令（指令開頭即可，不含引號）。每通過一次部署前檢查只放行一次部署，一次部署要打好幾個指令時，只登記真正啟動部署的那一個。沒有部署驗證的任務 deploy 寫 null');
  need(Number.isFinite(input.minutes)&&input.minutes>0,'deploy.minutes 寫一次部署大約幾分鐘');
  let repo=false;try{execFileSync('git',['-C',input.repo,'rev-parse','--git-dir'],{stdio:'ignore'});repo=path.isAbsolute(input.repo);}catch{}
  need(repo,'deploy.repo 寫部署的提交所在 git repo 的絕對路徑');
  need(input.deferred===undefined||Array.isArray(input.deferred)&&input.deferred.every(item=>text(item?.defect)&&text(item?.reason)),
    'deploy.deferred 列監督決定延後修的擋鏈缺陷：[{"defect":"缺陷代號","reason":"為什麼可以先部署"}]');
  return {commands:[...new Set(input.commands.map(command=>command.replace(/\s+/g,' ').trim()))],minutes:input.minutes,repo:path.resolve(input.repo),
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
  const deploy=validateDeploy(input),task=lanes.taskRun(run);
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
  require('./rework.cjs').mainlineOnly('登記短測');
  const segment=table(run).find(item=>item.id===input?.segment);
  need(segment?.smoke,'segment 寫區段表裡有 smoke 的區段：'+JSON.stringify(input?.segment));
  need(text(input.commit),'commit 寫這場短測跑的版本（部署的提交）');
  const {exactTime,notLater}=require('./contract-state.cjs'),startedAt=exactTime(input.startedAt),finishedAt=exactTime(input.finishedAt);
  need(startedAt!==null&&notLater(finishedAt)&&finishedAt>=startedAt,'startedAt、finishedAt 寫這場實際的起訖時間（含日期、時間與時區，不晚於現在）');
  const stopped=input.stopped??null;
  need(!stopped||Object.hasOwn(STOPS,stopped.reason)&&Array.isArray(stopped.evidence)&&stopped.evidence.length&&stopped.evidence.every(text),
    'stopped 只接受三種理由：'+Object.entries(STOPS).map(([key,label])=>key+'（'+label+'）').join('、')+'，並附 evidence');
  const graph=new Map(segment.smoke.scenarios.map(item=>[item.id,item])),results=new Map();
  need(Array.isArray(input.scenarios),'scenarios 要列這一段每一條情境的結果');
  for(const item of input.scenarios){
    need(item&&graph.has(item.id)&&!results.has(item.id),'scenarios 每條情境只寫一次，只寫這一段的情境：'+JSON.stringify(item?.id));
    need(['PASS','FAIL','SKIPPED'].includes(item.outcome),'情境 '+item.id+' 的 outcome 寫 PASS、FAIL 或 SKIPPED');
    results.set(item.id,item);
  }
  const missing=[...graph.keys()].filter(id=>!results.has(id));
  need(!missing.length,'這些情境沒有寫結果：'+missing.join('、')+'（沒跑的寫 SKIPPED，blockedBy 寫擋住它的失敗情境）');
  const ancestors=id=>{const seen=new Set(),walk=key=>{for(const dep of graph.get(key).dependsOn)if(!seen.has(dep)){seen.add(dep);walk(dep);}};walk(id);return seen;};
  for(const item of results.values()){
    const where='情境 '+item.id;
    if(item.outcome==='FAIL')need(text(item.defect),where+' 失敗要寫 defect（缺陷代號）');
    if(item.outcome==='SKIPPED'){
      if(item.blockedBy!==undefined||!stopped)need(results.get(item.blockedBy)?.outcome==='FAIL'&&ancestors(item.id).has(item.blockedBy),
        where+' 跳過要寫 blockedBy：擋住它的失敗情境，而且要是它直接或間接依賴的情境；只有整場停下（stopped）才可以不寫');
      continue;
    }
    need(Array.isArray(item.evidence)&&item.evidence.length&&item.evidence.every(text),where+' 要附 evidence');
    const unmet=graph.get(item.id).dependsOn.filter(dep=>results.get(dep).outcome!=='PASS');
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
  // The chain went through when every end-to-end scenario passed on its own, not from samples.
  const chainComplete=segment.smoke.scenarios.filter(item=>item.endToEnd).every(item=>results.get(item.id).outcome==='PASS'&&results.get(item.id).fromSample!==true);
  // A failure blocks the chain when another scenario depends on it.
  const blocking=failed.filter(item=>segment.smoke.scenarios.some(other=>other.dependsOn.includes(item.id))).map(item=>({scenario:item.id,defect:item.defect.trim()}));
  const id='smoke-'+sha256(JSON.stringify([segment.id,input.commit.trim(),input.startedAt])).slice(0,16),at=new Date(now).toISOString();
  const prior=rows(run,RUNS).find(row=>row.id===id);
  if(prior)return {recorded:false,duplicate:true,id,segment:prior.segment,commit:prior.commit,chainComplete:prior.chainComplete,blocking:prior.blocking};
  const counted=new Map();
  for(const item of failed)for(const criterionId of graph.get(item.id).criteria)if(!counted.has(criterionId))counted.set(criterionId,item);
  // Failures go in first; a retry after a crash finds them by smokeId and does not count them twice.
  const already=new Set(require('./rework.cjs').rows(run).filter(row=>row.smokeId===id).map(row=>row.criterionId));
  append(run,'acceptance-history.jsonl',[...counted].filter(([criterionId])=>!already.has(criterionId)).map(([criterionId,item])=>({kind:'verdict',criterionId,outcome:'FAIL',source:'smoke',
    smokeId:id,scenario:item.id,defect:item.defect.trim(),reason:'短測 '+segment.id+' 情境 '+item.id+' 失敗（缺陷 '+item.defect.trim()+'）',at})));
  append(run,RUNS,[{id,segment:segment.id,lane:laneId(run),commit:input.commit.trim(),startedAt:input.startedAt,finishedAt:input.finishedAt,
    scenarios:list.map(item=>({id:item.id,outcome:item.outcome,...(item.defect?{defect:item.defect.trim()}:{}),...(item.blockedBy?{blockedBy:item.blockedBy}:{}),
      ...(item.fromSample===true?{fromSample:true}:{}),evidence:item.evidence||[]})),
    ...(stopped?{stopped:{reason:stopped.reason,evidence:stopped.evidence}}:{}),samples:samples.map(dir=>path.resolve(dir)),chainComplete,blocking,at}]);
  const rework=require('./rework.cjs').status(run).filter(item=>counted.has(item.criterionId));
  return {recorded:true,id,segment:segment.id,commit:input.commit.trim(),chainComplete,blocking,failedCriteria:[...counted.keys()],
    rework:rework.map(item=>({criterionId:item.criterionId,failures:item.failures,held:item.held,next:item.next}))};
}
// Adopted fix packages of every lane: [缺陷] names the defects, collect recorded the delivered commit and when.
function fixPackages(run){
  return lanes.all(run).flatMap(lane=>{
    const binding=readJson(path.join(lane.run,'binding.json'),{}),snapshot=readJson(path.join(lane.run,binding.dispatchAudit?.snapshot||'dispatch.json'),{});
    return ['returned','completed'].flatMap(list=>snapshot.packages?.[list]||[]).filter(item=>item.defects?.length&&text(item.commit))
      .map(item=>({id:item.id,defects:item.defects,commit:item.commit,collectedAt:item.collectedAt||null}));
  });
}
function ancestor(repo,older,newer){try{execFileSync('git',['-C',repo,'merge-base','--is-ancestor',older,newer],{stdio:'ignore'});return true;}catch{return false;}}
// Before a deploy (Jay 2026-12-03 7A'): the last deployed version of this segment has its smoke run recorded; the commit
// passed the contract test on the samples saved now (none saved yet, none needed); and every defect that blocked the
// chain in the latest run has an adopted fix inside this commit, or the supervisor deferred it in deploy.json.
function deployCheck(run,input,now=Date.now()){
  require('./rework.cjs').mainlineOnly('登記部署前檢查');
  const registered=readDeploy(run),deploy=registered?.deploy;
  need(deploy,'這個任務沒有登記部署指令（監督用 supervise.cjs deploy 登記）');
  const segment=table(run).find(item=>item.id===input?.segment),asWas=(registered.inProgress||[]).includes(segment?.id);
  need(segment?.smoke||asWas,'segment 寫區段表裡有 smoke 的區段：'+JSON.stringify(input?.segment)+'（區段表裡這段還沒有 smoke 時，請監督用 supervise.cjs segments 補短測依賴圖）');
  need(text(input.commit),'commit 寫這次要部署的提交');
  const commit=input.commit.trim(),runs=rows(run,RUNS).filter(row=>row.segment===segment.id);
  const ids=input.criteria||segment.criteria;
  need(Array.isArray(ids)&&ids.length&&ids.every(id=>segment.criteria.includes(id)),'部署範圍須列本段有效條文');
  const problems=require('./segment-actions.cjs').blockers(run,segment.id,'sharedTest',ids).map(i=>'共用實測前置尚缺 '+i.reason.join('、'));
  // A segment in progress before its run registered deploys has no smoke graph to check against: the check only lets
  // this one deploy through (Jay 2026-12-04 3A).
  if(!segment.smoke){
    const row={at:new Date(now).toISOString(),segment:segment.id,lane:laneId(run),commit,ok:!problems.length,problems,inProgress:true};
    append(run,CHECKS,[row]);
    return row;
  }
  // Only a permit actually consumed by an observed deployment requires smoke.
  const permits=rows(run,CHECKS).filter(row=>row.ok);
  const last=lanes.all(run).flatMap(lane=>[...pairDeploys(permits.filter(x=>x.lane===lane.id),
    readJson(path.join(lane.run,'daemon-state.json'),{})?.deploys||[])])
    .filter(([,row])=>row?.segment===segment.id).sort(([a],[b])=>Date.parse(a.at)-Date.parse(b.at)).at(-1)?.[1];
  if(last&&!sameCommit(last.commit,commit)&&!runs.some(row=>sameCommit(row.commit,last.commit)))problems.push('上一次部署的版本 '+last.commit+' 還沒登記短測：先用 segment-tests.cjs record 登記那一場的結果');
  const saved=segment.smoke.handoffs.map(item=>item.samples).filter(dir=>files(dir).length);
  if(saved.length){
    const summary=path.isAbsolute(input.contractTest||'')?readJson(input.contractTest,null):null;
    if(!summary)problems.push('這一段有存下的交接物樣本，contractTest 要寫契約測試摘要的絕對路徑（test-run.py --kind contract 產生的 .summary.json）');
    else if(summary.kind!=='contract'||summary.exit!==0)problems.push('契約測試沒有通過，或不是用 --kind contract 跑的：'+input.contractTest);
    else if(!sameCommit(summary.commit,commit)||summary.dirty)problems.push('契約測試跑的是 '+summary.commit+(summary.dirty?'（有未提交的改動）':'')+'，不是這次要部署的 '+commit);
    else if(summary.samplesHash!==samplesHash(saved))problems.push('契約測試用的樣本和目前存下的不一致（'+saved.join('、')+'）：樣本更新後要重跑契約測試');
  }
  const deferred=new Set(deploy.deferred.map(item=>item.defect)),fixes=fixPackages(run);
  for(const block of (runs.at(-1)?.blocking||[]).filter(item=>!deferred.has(item.defect))){
    const adopted=fixes.filter(item=>item.defects.includes(block.defect));
    if(!adopted.length)problems.push('擋鏈缺陷 '+block.defect+'（情境 '+block.scenario+'）還沒有已採用的修正包：修正包寫 [缺陷] '+block.defect+'，收件時結果檔寫 commit');
    else if(!adopted.some(item=>ancestor(deploy.repo,item.commit,commit)))
      problems.push('擋鏈缺陷 '+block.defect+' 的修正（'+adopted.map(item=>item.id+' '+item.commit).join('、')+'）不在這次部署的提交 '+commit+' 裡');
  }
  const row={at:new Date(now).toISOString(),segment:segment.id,lane:laneId(run),commit,ok:!problems.length,problems,...(input.contractTest?{contractTest:input.contractTest}:{})};
  append(run,CHECKS,[row]);
  return row;
}
// The registered deploy command a shell command line runs, judged on each command the shell runs (the platform's
// shellCommands): text that only mentions it, quoted or as another command's argument, is not a deploy.
function deployCommands(run){return readDeploy(run)?.deploy?.commands||[];}
function deployHit(parts,commands){
  for(const part of parts){
    const line=part.replace(/\s+/g,' ').trim(),hit=commands.find(command=>line===command||line.startsWith(command+' '));
    if(hit)return hit;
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
  const lane=laneId(run),used=pairDeploys(rows(run,CHECKS).filter(row=>row.ok&&row.lane===lane),deploys);
  return deploys.filter(item=>!used.get(item));
}
// Deploys per segment for the dashboard, from every lane's watcher: a deploy belongs to the segment of the passing check
// it used up. Shown only, with no limit.
function deployStats(run){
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
      if(!checks.some(check=>check.segment===row.segment&&sameCommit(check.commit,row.commit)))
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
    fs.appendFileSync(path.join(run,LIVE_LOG),JSON.stringify({at:new Date(now).toISOString(),test:liveKey(item),...outcome})+'\n');
  }
  return due.length;
}
module.exports={DEPLOY,RUNS,CHECKS,LIVE,STOPS,DUE_MS,LIVE_NOTICE_MS,acyclic,validateSegment,validateTable,validateDeploy,readDeploy,requireSmoke,writeDeploy,
  secretHits,samplesHash,record,fixPackages,deployCheck,deployCommands,deployHit,uncheckedDeploys,deployStats,auditIssues,scheduleLiveTest,liveTestsDue,liveTestNotices};
if(require.main===module){
  const [command,runArg,inputArg]=process.argv.slice(2);
  try{
    need(['record','deploy-check'].includes(command)&&path.isAbsolute(runArg||'')&&path.isAbsolute(inputArg||''),'Usage: segment-tests.cjs record|deploy-check ABSOLUTE_RUN ABSOLUTE_INPUT_JSON');
    const input=JSON.parse(fs.readFileSync(inputArg,'utf8')),result=command==='record'?record(runArg,input):deployCheck(runArg,input);
    console.log(JSON.stringify(result));
    if(command==='deploy-check'&&!result.ok)process.exitCode=1;
  }catch(error){console.error(error.message);process.exitCode=1;}
}
