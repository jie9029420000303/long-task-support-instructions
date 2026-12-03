// Diagnostic progress only: the locked contract and independent acceptance still decide release.
const fs=require('node:fs');
const path=require('node:path');
const statuses=['PASS','FAIL','BLOCKED','PENDING','INCONCLUSIVE'];
const text=value=>typeof value==='string'&&value.trim();
const need=(value,message)=>{if(!value)throw Error(message);};
function evidence(value,label){need(Array.isArray(value)&&value.length&&value.every(text),label+' needs evidence references');}
function validate(progress,contract){
  need(progress&&text(progress.revision),'acceptance.revision is required');
  need(Array.isArray(progress.items),'acceptance.items must be an array');
  const excluded=new Set((contract.excluded||[]).map(item=>item.id));
  const expected=new Set([...contract.criteria.map(item=>item.id),...excluded]),seen=new Set();
  for(const item of progress.items){
    need(expected.has(item.id)&&!seen.has(item.id),'acceptance items must use unique contract criterion IDs');seen.add(item.id);
    need(excluded.has(item.id)?item.status==='EXCLUDED':statuses.includes(item.status),item.id+' has invalid acceptance status');evidence(item.evidence,item.id);
    if(item.lastAttempt){
      const a=item.lastAttempt;need(text(a.id)&&text(a.caseId)&&text(a.revision)&&text(a.reason),item.id+' attempt needs id, stable caseId, revision and reason');
      need(['PASS','FAIL','BLOCKED','INCONCLUSIVE'].includes(a.outcome),item.id+' has invalid attempt outcome');
      evidence(a.evidence,item.id+' attempt');
      const {exactTime,notLater}=require('./contract-state.cjs'),started=exactTime(a.startedAt),finished=exactTime(a.finishedAt);
      need(started!==null&&notLater(finished)&&finished>=started,item.id+' attempt needs actual start/end timestamps with date, time and zone, not later than now');
    }
  }
  need(seen.size===expected.size,'acceptance.items must cover every locked criterion');
  if(progress.change){
    const c=progress.change;need(text(c.id)&&text(c.fromRevision)&&c.toRevision===progress.revision,'change needs id, source and current revision');
    for(const key of ['affectedCaseIds','requiredRegressionCaseIds'])need(Array.isArray(c[key])&&c[key].every(text),'change '+key+' must list stable case IDs');
    evidence(c.impactEvidence,'change impact');evidence(c.policyEvidence,'change policy');
  }
  return progress;
}
function history(run,required=false){
  const file=require('./lanes.cjs').taskFile(run,'acceptance-history.jsonl');
  if(!fs.existsSync(file)){need(!required,'Acceptance history is missing; reconcile the saved snapshot and restore the journal before continuing');return [];}
  const rows=fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
  need(!required||rows.length,'Acceptance history is empty; restore the journal before continuing');
  return rows;
}
function attemptRecord(item){
  const a=item.lastAttempt;
  return {kind:'attempt',criterionId:item.id,id:a.id,caseId:a.caseId,revision:a.revision,outcome:a.outcome,reason:a.reason,evidence:a.evidence,startedAt:a.startedAt,finishedAt:a.finishedAt};
}
function checkHistory(rows,progress){
  if(!progress)return;
  for(const item of progress.items){
    need(rows.some(row=>row.kind==='status'&&row.criterionId===item.id&&row.revision===progress.revision&&row.status===item.status),'Acceptance history does not cover saved status: '+item.id);
    if(item.lastAttempt)need(rows.some(row=>JSON.stringify(row)===JSON.stringify(attemptRecord(item))),'Acceptance history does not cover saved attempt: '+item.id+'/'+item.lastAttempt.id);
  }
  if(progress.change)need(rows.some(row=>JSON.stringify(row)===JSON.stringify({kind:'change',...progress.change})),'Acceptance history does not cover saved change: '+progress.change.id);
}
function checkCurrentPasses(rows,progress){
  const changes=rows.filter(row=>row.kind==='change');
  for(const item of progress.items){
    const a=item.lastAttempt;if(item.status!=='PASS'||!a||a.outcome!=='PASS'||a.revision===progress.revision)continue;
    let valid=new Set([changes[0]?.fromRevision||progress.revision]);
    for(const change of changes){if([...change.affectedCaseIds,...change.requiredRegressionCaseIds].includes(a.caseId))valid=new Set([change.toRevision]);else valid.add(change.toRevision);}
    need(valid.has(a.revision),'Invalidated attempt cannot establish current PASS: '+item.id+'/'+a.id);
  }
}
// A candidate change names its two commits (v1.29.0), and the program finds the criteria it touched: git diff gives the
// changed files, and a criterion's packages in every lane give the files its work may change ([可修改範圍]). Every case
// of a touched criterion that has run is listed in affectedCaseIds or requiredRegressionCaseIds; the mainline may list
// more, for shared files no package names, never fewer. Before, the mapping was only checked for being written, and
// whether B1's and B12's earlier evidence still held was never settled (WebRPA 2026-12-03).
const covers=(pattern,file,repo)=>{
  const target=path.isAbsolute(pattern)?path.join(repo,file):file;
  if(pattern.endsWith('/**'))return target.startsWith(pattern.slice(0,-2));
  if(pattern.endsWith('/*'))return path.dirname(target)===pattern.slice(0,-2);
  return target===pattern||target.startsWith(pattern.replace(/\/+$/,'')+'/');
};
function changeImpact(run,change,rows,packages){
  if(text(change.notGit))return;
  need(path.isAbsolute(change.repo||'')&&text(change.fromCommit)&&text(change.toCommit),'change 要寫 repo（git repo 絕對路徑）、fromCommit、toCommit；不是 git 管理的專案寫 notGit 與原因');
  let changed;
  try{changed=require('node:child_process').execFileSync('git',['-C',change.repo,'diff','--name-only',change.fromCommit,change.toCommit],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).split('\n').filter(Boolean);}
  catch{throw Error('change 的 repo 裡比對不出 '+change.fromCommit+'..'+change.toCommit+'：寫兩個版本實際的提交');}
  const lanes=require('./lanes.cjs'),others=lanes.all(run).filter(lane=>path.resolve(lane.run)!==path.resolve(run)).flatMap(lane=>{
    try{const binding=JSON.parse(fs.readFileSync(path.join(lane.run,'binding.json'),'utf8'));return Object.values(JSON.parse(fs.readFileSync(path.join(lane.run,binding.dispatchAudit?.snapshot||'dispatch.json'),'utf8')).packages||{}).flat();}catch{return [];}});
  const touched=new Set();
  for(const item of [...Object.values(packages||{}).flat(),...others])
    if(item?.editable?.some(pattern=>changed.some(file=>covers(pattern,file,change.repo))))for(const id of item.acceptanceIds||[])touched.add(id);
  const listed=new Set([...change.affectedCaseIds,...change.requiredRegressionCaseIds]);
  const missing=[...new Set(rows.filter(row=>row.kind==='attempt'&&touched.has(row.criterionId)).map(row=>row.caseId))].filter(caseId=>!listed.has(caseId));
  need(!missing.length,'這次換版改到條文 '+[...touched].join('、')+' 的檔案，這些跑過的案例要列進 affectedCaseIds 或 requiredRegressionCaseIds：'+missing.join('、'));
}
function record(run,progress,snapshotFile=path.join(run,'dispatch.json'),packages=null){
  const previous=fs.existsSync(snapshotFile)?JSON.parse(fs.readFileSync(snapshotFile,'utf8')).acceptance:null;
  if(!progress){need(!previous,'Acceptance progress cannot be removed from the saved snapshot');return;}
  const rows=history(run,!!previous),attempts=new Map(),states=new Map(),latest=new Map(),add=[],changes=new Map(rows.filter(r=>r.kind==='change').map(r=>[r.id,r]));
  checkHistory(rows,previous);
  if(previous&&previous.revision!==progress.revision)need(progress.change?.fromRevision===previous.revision,'Candidate changed: provide the actual impact and required regression mapping');
  if(progress.change){const row={kind:'change',...progress.change},prior=changes.get(row.id);need(!prior||JSON.stringify(prior)===JSON.stringify(row),'Recorded change is immutable: '+row.id);
    if(!prior){changeImpact(run,progress.change,rows,packages);add.push(row);}}
  // Several execution conversations share one history but each saves its own candidate revision (v1.29.0): compare a
  // status with the last one written for the same criterion and revision, so lanes taking turns do not rewrite every row.
  for(const row of rows){if(row.kind==='attempt')attempts.set(row.criterionId+'\0'+row.id,row);else if(row.kind==='status'){states.set(row.criterionId+'\0'+row.revision,row);latest.set(row.criterionId,row);}}
  for(const item of progress.items){
    if(item.lastAttempt){
      const row=attemptRecord(item),key=item.id+'\0'+row.id,prior=attempts.get(key);
      need(!prior||JSON.stringify(prior)===JSON.stringify(row),'Recorded attempt is immutable: '+item.id+'/'+row.id);
      if(!prior)add.push(row);
    }
    if(states.get(item.id+'\0'+progress.revision)?.status!==item.status)add.push({kind:'status',criterionId:item.id,status:item.status,revision:progress.revision,evidence:item.evidence});
  }
  // Efficiency expectations (efficiency.cjs, Jay 2026-11-27): a run over its limit counts as a failure of its criterion,
  // and a criterion with an expectation turns PASS only when every case has a run that passed within its limit.
  const efficiency=require('./efficiency.cjs'),criteria=efficiency.expectations(run);
  for(const row of add.filter(r=>r.kind==='attempt')){const verdict=efficiency.judge(criteria,row,[...rows,...add]);if(verdict)add.push(verdict);}
  for(const row of add.filter(r=>r.kind==='status'&&r.status==='PASS'&&latest.get(r.criterionId)?.status!=='PASS')){
    const problems=efficiency.blockers(criteria,[...rows,...add],row.criterionId);
    need(!problems.length,row.criterionId+' 還不能記 PASS：'+problems.join('；'));
  }
  checkCurrentPasses([...rows,...add],progress);
  // Persist each completed result before replacing the current snapshot; retry is idempotent.
  if(add.length)fs.appendFileSync(require('./lanes.cjs').taskFile(run,'acceptance-history.jsonl'),add.map(row=>JSON.stringify(row)).join('\n')+'\n');
}
function summarize(run,progress,details=false){
  if(!progress)return null;
  const rows=history(run,true),byId=new Map(progress.items.map(item=>[item.id,{id:item.id,status:item.status,evidence:item.evidence,wasPass:false,passGeneration:0,cases:{}}])),knownRevisions=new Set(),validRevisions=new Map();
  checkHistory(rows,progress);
  checkCurrentPasses(rows,progress);
  for(const row of rows){
    if(row.kind==='change'){
      knownRevisions.add(row.fromRevision);knownRevisions.add(row.toRevision);
      for(const revisions of validRevisions.values())revisions.add(row.toRevision);
      const affected=new Set([...row.affectedCaseIds,...row.requiredRegressionCaseIds]);
      for(const caseId of affected)validRevisions.set(caseId,new Set([row.toRevision]));
      for(const item of byId.values())for(const trial of Object.values(item.cases))if(affected.has(trial.caseId))trial.consecutivePasses=0;
      continue;
    }
    const item=byId.get(row.criterionId);if(!item)continue;
    if(!knownRevisions.size)knownRevisions.add(row.revision);
    if(row.kind==='status'){if(row.status==='PASS'){item.wasPass=true;item.passGeneration++;}continue;}
    if(row.kind!=='attempt')continue;
    const trial=item.cases[row.caseId]||={caseId:row.caseId,attempts:0,passAttempts:0,consecutivePasses:0,staleAttempts:0,lastPassId:null,unresolvedAttempts:[],durations:[]};
    trial.attempts++;trial.durations.push((Date.parse(row.finishedAt)-Date.parse(row.startedAt))/1000);
    if(row.outcome==='PASS')trial.passAttempts++;
    if(!(validRevisions.get(row.caseId)||knownRevisions).has(row.revision)){trial.staleAttempts++;continue;}
    if(row.outcome==='PASS'){trial.consecutivePasses++;trial.lastPassId=row.id;trial.unresolvedAttempts=[];}
    else{trial.consecutivePasses=0;trial.unresolvedAttempts.push({id:row.id,revision:row.revision,outcome:row.outcome,reason:row.reason,evidence:row.evidence});}
  }
  const items=[...byId.values()].map(item=>{
    const cases=Object.values(item.cases).map(trial=>{
      const durations=trial.durations.sort((a,b)=>a-b),n=durations.length;
      const medianSeconds=n?(durations[Math.floor((n-1)/2)]+durations[Math.floor(n/2)])/2:null;
      return {...trial,durations:undefined,unresolvedAttempts:details?trial.unresolvedAttempts:undefined,unresolvedCount:trial.unresolvedAttempts.length,latestUnresolved:trial.unresolvedAttempts.at(-1)||null,medianSeconds};
    });
    return {...item,cases};
  });
  return {revision:progress.revision,items};
}
// A criterion ready to submit and not submitted (v1.29.0): open in this snapshot, every package that covers it delivered,
// the last one collected 30 minutes ago or more, and nothing submitted since (a package's submission, or from a lane a
// lane_ready for its segment). WebRPA submitted 6 times in 2.5 days and S2A never. A package collected before v1.29.0 has
// no collection time and is not judged.
function submissionDue(run,snapshot,now=Date.now()){
  if(!snapshot?.acceptance)return [];
  const {DUE_MS}=require('./segment-tests.cjs'),packages=Object.entries(snapshot.packages||{}).flatMap(([list,items])=>(items||[]).map(item=>({list,item})));
  const owner=new Map((require('./segments.cjs').read(run)||[]).flatMap(segment=>segment.criteria.map(id=>[id,segment.id])));
  let handoffs=[];try{handoffs=fs.readFileSync(require('./lanes.cjs').taskFile(run,'lane-handoffs.jsonl'),'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));}catch{}
  return snapshot.acceptance.items.filter(criterion=>{
    if(['PASS','EXCLUDED'].includes(criterion.status))return false;
    const covering=packages.filter(({item})=>(item.acceptanceIds||[]).includes(criterion.id)),collected=covering.map(({item})=>Date.parse(item.collectedAt));
    if(!covering.length||covering.some(({list})=>!['returned','completed'].includes(list))||!collected.every(Number.isFinite))return false;
    const last=Math.max(...collected);
    return now-last>=DUE_MS&&!covering.some(({item})=>Date.parse(item.submittedAt)>=last)&&!handoffs.some(row=>row.segment===owner.get(criterion.id)&&Date.parse(row.at)>=last);
  }).map(criterion=>criterion.id);
}
function issues(run,progress){
  const summary=summarize(run,progress,true);if(!summary)return [];
  const result=[];
  // A criterion held for research (rework.cjs: its 2nd, 4th and 6th unsuccessful delivery, Jay 2026-11-26) shows once
  // per research point; the count goes on after the study, so the failure count tells the points apart. A criterion
  // waiting for Jay's ruling wakes the supervisor through the watcher's rework decision instead.
  // A criterion waiting for the supervisor (rework.cjs supervisorTrigger: the 5th failure, research without confidence
  // after two more rounds, two outside causes in a row; Jay 2026-11-30) wakes it to ask the experts and decide.
  for (const row of require('./rework.cjs').status(run).filter(row=>row.waitsForSupervisor)) {
    result.push({kind:'acceptance_supervisor', affected:[row.criterionId], episode:[row.criterionId, row.rulings, row.failures, row.waitsForSupervisor, row.decisions],
      detail:{finding:require('./rework.cjs').TRIGGERS[row.waitsForSupervisor]+'，工具已擋下這條的派工與送審，等監督決定。從最初需求的角度照 tech-experts 的「開專家的方法」問專家（附最初需求文件與商業目的、功能需求、相關契約條文、環境表、已試過的方案與失敗證據、執行那一輪的問答紀錄），自己判信心：有信心或信心不足就用 rework.cjs decide 登記決定；沒有信心就登記待決題交 Jay。',
        criterionId:row.criterionId, trigger:row.waitsForSupervisor, failures:row.current}});
  }
  for (const row of require('./rework.cjs').status(run).filter(row=>row.held&&!row.waitsForJay&&!row.waitsForSupervisor)) {
    result.push({kind:'acceptance_rework', affected:[row.criterionId], episode:[row.criterionId, row.rulings, row.failures],
      detail:{finding:'同一驗收條文累計第 '+row.failures+' 次不合格，工具已擋下這條的下一次派工與送審。核對執行主線已派研究子代理（或登記不需研究的理由）；做法由執行端決定。',
        criterionId:row.criterionId, failures:row.current}});
  }
  for(const item of summary.items){
    if(item.wasPass&&item.status!=='PASS')result.push({kind:'acceptance_withdrawn',affected:[item.id],episode:item.passGeneration,detail:{finding:'先前通過證據已撤回；核對變更影響與必要重測',evidence:item.evidence}});
  }
  return result;
}
module.exports={validate,record,summarize,issues,submissionDue};
