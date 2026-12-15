// Diagnostic progress only: the locked contract and independent acceptance still decide release.
const fs=require('node:fs');
const path=require('node:path');
const statuses=['PASS','FAIL','BLOCKED','PENDING','INCONCLUSIVE'];
const text=value=>typeof value==='string'&&value.trim();
const need=(value,message)=>{if(!value)throw Error(message);};
function evidence(value,label){need(Array.isArray(value)&&value.length&&value.every(text),label+' needs evidence references');}
function validateFailureBasis(contract, ids, bases, where) {
  need(Array.isArray(bases) && bases.length===ids.length && new Set(bases.map(row=>row?.id)).size===ids.length,
    where+'：每條未過條文都要在 failureBasis 附 {id, requirement, expected, actual, evidence}');
  for(const id of ids){
    const criterion=contract.criteria.find(item=>item.id===id), basis=bases.find(item=>item?.id===id);
    need(criterion && basis?.requirement===criterion.requirement,
      where+'：'+id+' 的 failureBasis.requirement 必須逐字對到現行契約的條文內容');
    need(text(basis.expected)&&text(basis.actual)&&basis.expected.trim()!==basis.actual.trim(),
      where+'：'+id+' 要寫明條文預期與實際量到或觀察到的差距');
    evidence(basis.evidence,where+' '+id);
  }
}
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
    if(c.affectedCriterionIds!==undefined)
      need(Array.isArray(c.affectedCriterionIds)&&c.affectedCriterionIds.every(id=>contract.criteria.some(item=>item.id===id)),
        'change.affectedCriterionIds must list effective contract criteria');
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
function git(repo,args){
  return require('node:child_process').execFileSync('git',['-C',repo,...args],
    {encoding:'utf8',stdio:['ignore','pipe','ignore']}).trimEnd();
}
function gitCommonDir(repo){
  return fs.realpathSync(path.resolve(repo,git(repo,['rev-parse','--git-common-dir'])));
}
function commit(repo,revision){
  if(!/^[a-f0-9]{7,64}$/.test(revision||''))return null;
  try{return git(repo,['rev-parse','--verify',revision+'^{commit}']);}catch{return null;}
}
function changeImpact(run,change,rows,packages,contract){
  if(text(change.notGit))return new Set();
  need(path.isAbsolute(change.repo||'')&&text(change.fromCommit)&&text(change.toCommit),'change 要寫 repo（git repo 絕對路徑）、fromCommit、toCommit；不是 git 管理的專案寫 notGit 與原因');
  const from=commit(change.repo,change.fromCommit),to=commit(change.repo,change.toCommit);
  need(from&&to,'change 的 repo 裡比對不出 '+change.fromCommit+'..'+change.toCommit+'：寫兩個版本實際的提交');
  const lanes=require('./lanes.cjs'),others=lanes.all(run).filter(lane=>path.resolve(lane.run)!==path.resolve(run)).flatMap(lane=>{
    const bindingFile=path.join(lane.run,'binding.json');
    if(!fs.existsSync(bindingFile))return [];
    const binding=JSON.parse(fs.readFileSync(bindingFile,'utf8')),snapshot=path.join(lane.run,binding.dispatchAudit?.snapshot||'dispatch.json');
    return fs.existsSync(snapshot)?Object.values(JSON.parse(fs.readFileSync(snapshot,'utf8')).packages||{}).flat():[];
  });
  const mappings=new Map(contract.criteria.map(item=>[item.id,[...(item.verificationPlan?.sharedPaths||[])]]));
  for(const item of [...Object.values(packages||{}).flat(),...others])
    for(const id of item.acceptanceIds||[])if(mappings.has(id))mappings.get(id).push(...(item.editable||[]));
  const diffCache=new Map();
  const changesFrom=base=>{
    if(!diffCache.has(base))diffCache.set(base,git(change.repo,['diff','--no-renames','--name-only','-z',base,to,'--']).split('\0').filter(Boolean));
    return diffCache.get(base);
  };
  const changed=changesFrom(from),touched=new Set(),cases=new Set(),passVersions=new Map();
  for(const row of rows){
    if(row.kind==='attempt'&&row.outcome==='PASS'||row.kind==='status'&&row.status==='PASS')
      passVersions.set(JSON.stringify([row.criterionId,row.caseId]),row.revision);
  }
  const versions=new Map();
  for(const row of rows){
    if(!mappings.has(row.criterionId)||!['attempt','status'].includes(row.kind))continue;
    const paths=mappings.get(row.criterionId);
    if(!paths.length)continue;
    // Legacy evidence can carry a real short Git SHA even when the dispatch snapshot still carries its initial label.
    const version=passVersions.get(JSON.stringify([row.criterionId,row.caseId]));
    if(version&&!versions.has(version))versions.set(version,commit(change.repo,version));
    const earlier=versions.get(version);
    if(!paths.some(pattern=>changed.some(file=>covers(pattern,file,change.repo))||
      (earlier&&changesFrom(earlier).some(file=>covers(pattern,file,change.repo)))))continue;
    touched.add(row.criterionId);
    if(row.kind==='attempt'&&row.revision!==change.toRevision)cases.add(row.caseId);
  }
  const listed=new Set([...change.affectedCaseIds,...change.requiredRegressionCaseIds]);
  const missing=[...cases].filter(id=>!listed.has(id));
  need(!missing.length,'這次換版改到條文 '+[...touched].join('、')+' 的檔案，這些跑過的案例要列進 affectedCaseIds 或 requiredRegressionCaseIds：'+missing.join('、'));
  return touched;
}
function checkSubmission(run,binding,snapshot,source,scope=null){
  const rows=history(run);
  if(!source&&!rows.some(row=>row.outcome==='PASS'||row.status==='PASS'))return;
  const contract=require('./contract-state.cjs').effective(run,binding);
  const evaluated=id=>!scope||scope.criteria.includes(id)&&scope.intent[id]==='pass';
  const active=new Set(contract.criteria.map(item=>item.id).filter(evaluated));
  const prior=rows.filter(row=>active.has(row.criterionId)&&(row.kind==='attempt'&&row.outcome==='PASS'||row.kind==='status'&&row.status==='PASS'));
  if(!source&&!prior.length)return;
  need(source&&typeof source==='object'&&!Array.isArray(source),'送審：已有 PASS，候選清單須綁定實際版本（--source <產品 Git 路徑> <提交>，非 Git 專案用 --not-git <本次版本>）');
  const progress=snapshot.acceptance, change=progress?.change;
  const {inside}=require('./guard.cjs');
  const deployFile=require('./lanes.cjs').taskFile(run,'deploy.json');
  const deploymentRepo=fs.existsSync(deployFile)?JSON.parse(fs.readFileSync(deployFile,'utf8')).deploy?.repo:null;
  if(source.repo){
    need(path.isAbsolute(source.repo)&&fs.existsSync(source.repo)&&(binding.allowedRoots||[]).some(root=>
      fs.existsSync(root)&&inside(fs.realpathSync(source.repo),fs.realpathSync(root))),
      '送審：產品 Git 路徑須在任務允許範圍內');
    need(commit(source.repo,source.commit)===source.commit,'送審：清單必須記錄實際的完整 Git 提交');
    if(deploymentRepo)need(gitCommonDir(source.repo)===gitCommonDir(deploymentRepo),'送審：候選提交要來自任務登記的部署 repo');
  }else{
    need(text(source.revision),'送審：非 Git 候選清單要寫明實際版本');
    for(const root of [deploymentRepo,binding.projectRoot,change?.repo].filter(Boolean)){
      let gitRoot;
      try{gitRoot=git(root,['rev-parse','--show-toplevel']);}catch{}
      need(!gitRoot,'送審：專案有 Git 提交，請使用 --source');
    }
  }
  if(!prior.length)return;
  need(progress?.revision===(source.commit||source.revision),'送審：候選清單的版本要和 acceptance.revision 一致');
  if(!prior.some(row=>row.revision!==progress.revision))return;
  need(progress?.revision===(source.commit||source.revision)&&change?.toRevision===progress.revision&&
    (source.repo ? !change.notGit&&path.isAbsolute(change.repo||'')&&gitCommonDir(change.repo)===gitCommonDir(source.repo)&&
      commit(source.repo,change.toCommit)===source.commit : text(change.notGit)),
    '送審：候選實際版本尚未綁定本輪的 acceptance.change 換版影響對照');
  checkHistory(rows,progress);
  const changeIndex=rows.findIndex(row=>row.kind==='change'&&row.id===change.id);
  const earlier=rows.slice(0,changeIndex);
  const touched=changeImpact(run,change,earlier,snapshot.packages,contract);
  const declared=new Set(change.affectedCriterionIds||[]);
  for(const id of declared)if(active.has(id))touched.add(id);
  const affected=new Set([...change.affectedCaseIds,...change.requiredRegressionCaseIds]);
  const fresh=rows.slice(changeIndex+1).filter(row=>row.kind==='attempt'&&row.outcome==='PASS'&&row.revision===progress.revision);
  const missing=new Set();
  for(const row of prior){
    if(row.kind==='attempt'&&row.revision!==progress.revision&&(affected.has(row.caseId)||declared.has(row.criterionId))&&
      !fresh.some(test=>test.criterionId===row.criterionId&&test.caseId===row.caseId))
      missing.add(row.criterionId+'/'+row.caseId);
  }
  for(const id of change.requiredRegressionCaseIds){
    if(scope){
      const owners=new Set(rows.filter(row=>row.kind==='attempt'&&row.caseId===id).map(row=>row.criterionId));
      if(owners.size&&![...owners].some(evaluated))continue;
    }
    if(!fresh.some(row=>row.caseId===id))missing.add(id);
  }
  for(const id of touched){
    const before=prior.filter(row=>row.criterionId===id&&row.revision!==progress.revision);
    if(before.some(row=>row.kind==='status')&&!before.some(row=>row.kind==='attempt')&&
      !fresh.some(row=>row.criterionId===id))missing.add(id+'（先前只有條文 PASS，補登本輪實測）');
  }
  need(!missing.size,'送審：這一版須先補驗受影響的舊 PASS：'+[...missing].join('、'));
}
// An older result may arrive after the released candidate changed. A change impacting this item
// cannot be accepted on the old result. For an unaffected item, retain the original version and
// require the supervisor's explicit comparison with the version that is being adopted.
function checkDecisionVersion(run,binding,snapshot,manifest,passed,decision,event){
  if(!passed.length||!snapshot)return;
  const change=snapshot.acceptance?.change, tested=manifest.source?.commit||manifest.source?.revision;
  const newer=entriesForDecision(run,snapshot,event,passed);
  const changedRevision=Boolean(change&&change.toRevision===snapshot.acceptance.revision&&tested!==change.toRevision);
  const contract=require('./contract-state.cjs').effective(run,binding);
  const historyRows=history(run);
  for(const id of passed){
    const current=newer.get(id)||(changedRevision?change.toRevision:null);
    if(!current||current===tested)continue;
    need(tested,id+'：舊版原件缺少實跑版本，不能採認到其他版本');
    const affectedCases=new Set([...(change?.affectedCaseIds||[]),...(change?.requiredRegressionCaseIds||[])]);
    const affected=changedRevision&&((change.affectedCriterionIds||[]).includes(id)||
      historyRows.some(r=>r.criterionId===id&&affectedCases.has(r.caseId)));
    need(!affected,id+'：此條受換版影響，先補新版實測再採認');
    if(manifest.source?.repo&&/^[a-f0-9]{7,64}$/.test(current)){
      const changed=git(manifest.source.repo,['diff','--no-renames','--name-only','-z',tested,current,'--']).split('\0').filter(Boolean);
      const patterns=[...(contract.criteria.find(item=>item.id===id)?.verificationPlan?.sharedPaths||[]),
        ...Object.values(snapshot.packages||{}).flat().filter(pkg=>pkg.acceptanceIds?.includes(id)).flatMap(pkg=>pkg.editable||[])];
      need(!patterns.some(pattern=>changed.some(file=>covers(pattern,file,manifest.source.repo))),id+'：兩個版本間有已知相關程式差異，補新版證據');
    }
    const reuse=decision.evidenceReuse?.[id];
    need(reuse?.from===tested&&reuse?.to===current&&text(reuse.reason)&&Array.isArray(reuse.evidence)&&reuse.evidence.length,
      id+'：舊版原件須註明 evidenceReuse 的 from、to、未受影響理由及比對原件');
    for(const proof of reuse.evidence)require('./submission-review.cjs').proof(binding,proof,id);
  }
}
function entriesForDecision(run,snapshot,event,passed){
  const {registrationTime}=require('./submission-review.cjs');
  const packages=Object.values(snapshot.packages||{}).flat();
  const submittedTime=pkg=>registrationTime(run,pkg.submission?.revision)||Date.parse(pkg.submittedAt);
  const start=registrationTime(run,event.revision)||submittedTime(packages.find(pkg=>pkg.submission?.revision===event.revision)||{});
  const result=new Map(),latest=new Map();
  for(const pkg of packages){
    const ids=pkg.submission?.criteria||pkg.acceptanceIds||[];
    if(!pkg.submission?.manifest||pkg.submission.revision===event.revision||!ids.some(id=>passed.includes(id)))continue;
    const at=submittedTime(pkg);
    if(!(at>start)||!fs.existsSync(pkg.submission.manifest))continue;
    const next=JSON.parse(fs.readFileSync(pkg.submission.manifest,'utf8'));
    const version=next.source?.commit||next.source?.revision;
    for(const id of ids)if(version&&passed.includes(id)&&at>(latest.get(id)||0)){
      latest.set(id,at);result.set(id,version);
    }
  }
  return result;
}
function record(run,progress,snapshotFile=path.join(run,'dispatch.json'),packages=null,contract=null){
  const previous=fs.existsSync(snapshotFile)?JSON.parse(fs.readFileSync(snapshotFile,'utf8')).acceptance:null;
  if(!progress){need(!previous,'Acceptance progress cannot be removed from the saved snapshot');return;}
  const rows=history(run,!!previous),attempts=new Map(),states=new Map(),latest=new Map(),add=[],changes=new Map(rows.filter(r=>r.kind==='change').map(r=>[r.id,r]));
  checkHistory(rows,previous);
  if(previous&&previous.revision!==progress.revision){
    need(progress.change?.fromRevision===previous.revision,'Candidate changed: provide the actual impact and required regression mapping');
    if(previous.change?.repo){
      const c=progress.change,old=commit(c.repo||'',previous.change.toCommit);
      need(!c.notGit&&old&&commit(c.repo,c.fromCommit)===old,
        '換版的 fromCommit 要接前一輪已登記的 toCommit');
    }
  }
  if(progress.change){const row={kind:'change',...progress.change},prior=changes.get(row.id);need(!prior||JSON.stringify(prior)===JSON.stringify(row),'Recorded change is immutable: '+row.id);
    if(!prior){
      need(!previous||previous.revision!==progress.revision,'新候選換版要使用新的 acceptance.revision');
      changeImpact(run,progress.change,rows,packages,contract||{criteria:progress.items.map(({id})=>({id}))});
      add.push(row);
    }}
  // Several execution conversations share one history but each saves its own candidate revision (v1.29.0): compare a
  // status with the last one written for the same criterion and revision, so lanes taking turns do not rewrite every row.
  for(const row of rows){if(row.kind==='attempt')attempts.set(row.criterionId+'\0'+row.id,row);else if(row.kind==='status'){states.set(row.criterionId+'\0'+row.revision,row);latest.set(row.criterionId,row);}}
  for(const item of progress.items){
    if(item.lastAttempt){
      const row=attemptRecord(item),key=item.id+'\0'+row.id,prior=attempts.get(key);
      need(!prior||JSON.stringify(prior)===JSON.stringify(row),'Recorded attempt is immutable: '+item.id+'/'+row.id);
      if(!prior)add.push(row);
    }
    if(previous?.items.find(i=>i.id===item.id)?.status==='PASS'&&item.status!=='PASS'){
      const w={kind:'withdrawal',criterionId:item.id,revision:progress.revision};
      if(rows.findLast(r=>r.criterionId===item.id&&['withdrawal','adjudicated'].includes(r.kind))?.kind==='adjudicated')add.push(w);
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
// A supervisor's adoption is independent of each lane's work-in-progress
// checklist. Mirror it separately so it cannot turn an untested item into PASS.
function effectiveItems(run,snapshot,rows=history(run)){
  const accepted=new Map();
  for(const r of rows){
    if(r.kind==='adjudicated'){
      if(r.status==='PASS')accepted.set(r.criterionId,r);
      else accepted.delete(r.criterionId);
    }else if(r.kind==='change'){
      for(const id of r.affectedCriterionIds||[])accepted.delete(id);
      for(const a of rows)if(a.kind==='attempt'&&[...r.affectedCaseIds,...r.requiredRegressionCaseIds].includes(a.caseId))accepted.delete(a.criterionId);
    }else if(r.kind==='withdrawal')accepted.delete(r.criterionId);
  }
  if(accepted.size){
    const binding=JSON.parse(fs.readFileSync(path.join(run,'binding.json')));
    const contract=require('./contract-state.cjs').effective(run,binding);
    for(const [id,r] of accepted)if(!contract.criteria.some(x=>x.id===id)||r.fingerprint!==require('./submission-review.cjs').criterionFingerprint(contract,id))accepted.delete(id);
  }
  return (snapshot?.acceptance?.items||[]).map(i=>accepted.has(i.id)?{...i,status:'PASS',adopted:accepted.get(i.id)}:i);
}
function mirror(run,snapshot){
  const adopted=effectiveItems(run,snapshot).filter(i=>i.adopted).map(i=>i.adopted);
  if(adopted.length||snapshot.taskAcceptance)snapshot.taskAcceptance=adopted;
}
function adjudicate(run,event,d){
  if(!d.packageRulings?.length||event.kind!=='submission')return;
  const lanes=require('./lanes.cjs'),binding=JSON.parse(fs.readFileSync(path.join(run,'binding.json')));
  if(!binding.workflowVersion&&!lanes.registry(lanes.taskRun(run)).lanes.length)return;
  lanes.withTaskLock(lanes.taskRun(run),'workspaces.lock',()=>{
    const contract=require('./contract-state.cjs').effective(run,binding),rows=history(run),updates=[];
    for(const r of d.packageRulings)for(const key of ['accepted','failed'])for(const id of r[key]||[]){
      if([...rows,...updates].some(x=>x.kind==='adjudicated'&&x.eventId===event.id&&x.criterionId===id))continue;
      updates.push({kind:'adjudicated',eventId:event.id,revision:event.revision,criterionId:id,
        fingerprint:require('./submission-review.cjs').criterionFingerprint(contract,id),status:key==='accepted'?'PASS':'FAIL'});
    }
    if(updates.length)fs.appendFileSync(lanes.taskFile(run,'acceptance-history.jsonl'),updates.map(x=>JSON.stringify(x)+'\n').join(''));
    for(const lane of lanes.all(run)){
      const f=path.join(lane.run,'binding.json');if(!fs.existsSync(f))continue;
      const b=JSON.parse(fs.readFileSync(f)),file=path.join(lane.run,b.dispatchAudit?.snapshot||'dispatch.json');
      if(!fs.existsSync(file))continue;
      const snap=JSON.parse(fs.readFileSync(file));if(!snap.acceptance)continue;
      mirror(lane.run,snap);
      const tmp=file+'.adopt-'+process.pid;
      fs.writeFileSync(tmp,JSON.stringify(snap,null,2)+'\n');fs.renameSync(tmp,file);
    }
  });
}
function submissionDue(run,snapshot,now=Date.now()){
  if(!snapshot?.acceptance)return [];
  const {DUE_MS}=require('./segment-tests.cjs'),packages=Object.entries(snapshot.packages||{}).flatMap(([list,items])=>(items||[]).map(item=>({list,item})));
  const received=require('./lane-delivery.cjs').receiptLookup(run);
  return effectiveItems(run,snapshot).filter(criterion=>{
    if(['PASS','EXCLUDED'].includes(criterion.status))return false;
    const covering=packages.filter(({item})=>(item.acceptanceIds||[]).includes(criterion.id)),collected=covering.map(({item})=>Date.parse(item.collectedAt));
    if(!covering.length||covering.some(({list})=>!['returned','completed'].includes(list))||!collected.every(Number.isFinite))return false;
    const last=Math.max(...collected);
    return now-last>=DUE_MS&&!received(criterion.id,last);
  }).map(criterion=>criterion.id);
}
function issues(run,progress,packages){
  const owners=Object.values(packages||{}).flat(),effective=new Map(effectiveItems(run,{acceptance:progress}).map(i=>[i.id,i]));
  const summary=summarize(run,progress,true);if(!summary)return [];
  const result=[];
  // A criterion held for research (rework.cjs: its 2nd, 4th and 6th unsuccessful delivery, Jay 2026-11-26) shows once
  // per research point; the count goes on after the study, so the failure count tells the points apart. A criterion
  // waiting for Jay's ruling wakes the supervisor through the watcher's rework decision instead.
  // A criterion waiting for the supervisor (rework.cjs supervisorTrigger: the 5th failure, research without confidence
  // after two more rounds, two outside causes in a row; Jay 2026-11-30) wakes it to ask the experts and decide.
  for (const row of require('./rework.cjs').status(run).filter(row=>row.waitsForSupervisor)) {
    result.push({kind:'acceptance_supervisor', affected:[row.criterionId], episode:[row.criterionId, row.rulings, row.failures, row.waitsForSupervisor, row.decisions],
      detail:{finding:require('./rework.cjs').TRIGGERS[row.waitsForSupervisor]+'，工具已擋下這條的派工與送審，等監督決定。從最初需求的角度照 tech-experts 的「開專家的方法」問專家（附最初需求文件與商業目的、功能需求、相關契約條文、環境表、已試過的方案與失敗證據、執行那一輪的問答紀錄），由監督依契約、實驗與證據，用 rework.cjs decide 登記決定；保留事項登記待決題交 Jay。',
        criterionId:row.criterionId, trigger:row.waitsForSupervisor, failures:row.current}});
  }
  for (const row of require('./rework.cjs').status(run).filter(row=>row.held&&!row.waitsForJay&&!row.waitsForSupervisor)) {
    result.push({kind:'acceptance_rework', affected:[row.criterionId], episode:[row.criterionId, row.rulings, row.failures],
      detail:{finding:'同一驗收條文累計第 '+row.failures+' 次不合格，工具已擋下這條的下一次派工與送審。核對執行主線已派研究子代理，第二、四次直接問一位領域專家並以小實驗驗證。',
        criterionId:row.criterionId, failures:row.current}});
  }
  for(const item of summary.items){
    if(item.wasPass&&effective.get(item.id)?.status!=='PASS'&&(!packages||require('./lanes.cjs').all(run).length===1||owners.some(w=>w.acceptanceIds?.includes(item.id))))result.push({kind:'acceptance_withdrawn',affected:[item.id],episode:item.passGeneration,detail:{finding:'先前通過證據已撤回；核對變更影響與必要重測',evidence:item.evidence}});
  }
  return result;
}
module.exports={adjudicate,effectiveItems,mirror,validate,validateFailureBasis,record,summarize,issues,submissionDue,checkSubmission,checkDecisionVersion};
