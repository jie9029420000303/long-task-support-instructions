#!/usr/bin/env node
'use strict';
// The section owns code until both reviewers return and the receiver acknowledges it. A shared-environment test is a
// separate, narrow request. Sending a message or preparing a manifest does not establish supervisor receipt.
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const lanes=require('./lanes.cjs');
const {read,hash,need}=require('./guard.cjs');
const now=()=>new Date().toISOString();
const text=value=>typeof value==='string'&&value.trim().length>0;
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const uniq=values=>[...new Set(values)];
const scope=ids=>{need(Array.isArray(ids)&&ids.length&&ids.every(text)&&uniq(ids).length===ids.length,'缺少不重複的實際條文範圍 criteria');return [...ids].sort();};
const root=run=>lanes.taskRun(run);
const owner=run=>lanes.laneOf(run)?.id||'main';
const store=run=>path.join(root(run),'lane-delivery.json');
const load=run=>fs.existsSync(store(run))?read(store(run)):{batches:{},tests:{},current:{},received:{}};
const slot=(segment,id)=>JSON.stringify([segment,id]);
// A criterion the effective contract itself marks evidence-only has no code delivery: its evidence is the delivery.
const evidenceCriterion=c=>c?.evidenceOnly===true||c?.verificationPlan?.evidenceOnly===true;
function update(run,fn){
  return lanes.withTaskLock(root(run),'lane-delivery.lock',()=>{
    const state=load(run),out=fn(state),file=store(run),temp=file+'.'+process.pid+'.tmp';
    fs.writeFileSync(temp,JSON.stringify(state,null,2)+'\n');fs.renameSync(temp,file);return out;
  });
}
const binding=run=>read(path.join(run,'binding.json'));
function evidence(run,file){
  need(path.isAbsolute(file||'')&&fs.existsSync(file)&&fs.statSync(file).isFile(),'找不到證據原件：'+file);
  const actual=fs.realpathSync(file),roots=binding(run).allowedRoots||[];
  need(roots.some(dir=>{if(!fs.existsSync(dir))return false;const r=path.relative(fs.realpathSync(dir),actual);return !path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep);}),
    '證據不在任務可讀範圍：'+file);
  return {path:actual,sha256:hash(actual)};
}
const proofs=(run,files)=>{need(Array.isArray(files)&&files.length,'需附可讀的證據原件');return files.map(file=>evidence(run,file));};
function sourceRepo(run,supplied){
  const b=binding(run),registered=require('./segment-tests.cjs').readDeploy(run)?.deploy?.repo;
  const candidate=supplied||registered||b.projectRoot;
  if(!candidate||!fs.existsSync(candidate))return null;
  const repo=fs.realpathSync(candidate);
  need(b.allowedRoots.some(dir=>fs.existsSync(dir)&&require('./guard.cjs').inside(repo,fs.realpathSync(dir)))||repo===registered,'候選 repo 不在既有授權範圍');
  return repo;
}
function candidateSource(run,value,repo){
  need(text(value),'候選或實跑版本缺漏');
  const audit=require('./acceptance-audit.cjs'),b=binding(run),registered=require('./segment-tests.cjs').readDeploy(run)?.deploy?.repo;
  const dir=repo||registered||b.projectRoot;
  // A commit spelling follows the shared rule (acceptance-audit.cjs HEX) and is resolved in the repo, in new and legacy
  // tasks alike (R7P-1, /root 2026-12-18). Before, 4 to 6 characters were kept and compared as text.
  // Whether the repo is a Git checkout is asked of git (acceptance-audit.cjs gitRoot, as commitRepo does), so a project
  // root that is a folder inside a repository resolves here as freeze does, and a repo the caller names is resolved in
  // that repo (R8-B1b, /root 2026-12-19). Before, a folder counted only when it held .git itself.
  // A named folder outside Git goes to the resolver as well when the same-repo rule covers the task, which is when a
  // deploy is registered or the task is new and the task repo is in Git, so a hex version there gets the same-repo
  // refusal (R9L-3, /root 2026-12-19). Before, only the named folder was asked, and the version was kept as text that the
  // task repo's checks could not match. With no folder named, dir is the task repo and the first test already covers it.
  if(audit.HEX.test(value)&&dir&&(audit.gitRoot(dir)||(registered||b.workflowRevision===4)&&audit.commitRepo(run,b)))
    return audit.resolveSource(run,b,dir,value);
  return {repo:sourceRepo(run,repo),commit:value};
}
const version=(run,value,repo)=>candidateSource(run,value,repo).commit;
function segmentsFor(run){
  const table=require('./segments.cjs').read(run);
  if(table)return table;
  if(!fs.existsSync(path.join(run,'contract.json')))return [];
  return [{id:'main',lane:'main',criteria:require('./contract-state.cjs').effective(run,binding(run)).criteria.map(x=>x.id)}];
}
function segment(run,id){
  const entry=segmentsFor(run).find(row=>row.id===id);
  need(entry,'區段不存在：'+id);return entry;
}
function criterionState(run,ids){
  const b=binding(run),contract=require('./contract-state.cjs').effective(run,b),criteria=new Map(contract.criteria.map(c=>[c.id,c]));
  return Object.fromEntries(ids.map(id=>{need(criteria.has(id),'條文已失效或不存在：'+id);return [id,digest(criteria.get(id))];}));
}
function active(run,s,b,ids=b.criteria){
  const current=criterionState(run,ids);
  return ids.every(id=>{const latest=s.batches[s.current[slot(b.segment,id)]];return latest?.commit===b.commit&&b.contract[id]===current[id];});
}
function matches(report,b,id){return report.criteria.includes(id)&&report.commit===b.commit&&report.contract[id]===b.contract[id];}
function originals(run,r){
  for(const p of [r.file,...r.evidence,...(r.diffEvidence?[r.diffEvidence]:[])])need(evidence(run,p.path).sha256===p.sha256,'報告或證據原件已變動：'+p.path);
}
function sameTest(s,t,b){
  const previous=s.batches[t.batch];
  return previous&&previous.segment===b.segment&&previous.commit===b.commit&&previous.contract[t.criterion]===b.contract[t.criterion];
}
function checkReady(run,s,b){
  need(active(run,s,b),'候選版本或有效條文已變，僅重驗受影響部分');
  const reports=Object.values(b.reports);
  for(const kind of ['test','review'])for(const id of b.criteria){
    const r=reports.find(row=>row.kind===kind&&matches(row,b,id));
    need(r,'缺少本版、此範圍的 '+kind+' 回執：'+id);originals(run,r);
  }
  for(const other of Object.values(s.batches).filter(x=>x.commit===b.commit&&x.segment===b.segment)){
    for(const [id,ruling] of Object.entries(other.returned||{})){
      const current=s.batches[s.current[slot(other.segment,id)]];
      need(!ruling.failed||!current||current.commit!==b.commit||current.contract[id]!==other.contract[id],'候選有監督已確證的失敗：'+id);
    }
    for(const r of Object.values(other.reports))for(const id of r.blocked){
      const current=s.batches[s.current[slot(other.segment,id)]];
      need(!current||current.commit!==other.commit||current.contract[id]!==other.contract[id],'候選存在仍有效的阻擋項：'+id);
    }
  }
  for(const t of Object.values(s.tests).filter(t=>sameTest(s,t,b)&&b.criteria.includes(t.criterion)&&!t.cancelled)){
    const [key,result]=Object.entries(t.results).at(-1)||[];
    need(result?.outcome==='tested'&&t.acknowledged?.[key]?.usable===true,'共用測項尚未實跑、原區段尚未確認適用，或結果仍有阻擋：'+t.criterion);
    for(const p of result.evidence)need(evidence(run,p.path).sha256===p.sha256,'代測原件已變動：'+p.path);
  }
}
function canonicalAgent(run,handle){
  const alias=String(handle||'').replace(/^agent:/,'');
  need(text(alias)&&alias!=='main'&&!alias.startsWith('resource:'),'測試與審碼須由子代理執行');
  const b=binding(run);
  need(![b.executorId,b.supervisorId].includes(alias),'主線不可代替獨立子代理');
  const agents=b.executorLog||b.platform==='codex'?require('./pace.cjs').agentRuns(b):[];
  return agents.find(x=>x.id===alias||x.path===alias||(x.workflow&&'workflow:'+x.workflow+':'+x.label===alias))?.id||alias;
}
function apply(run,action,x){
  need(path.isAbsolute(run)&&fs.existsSync(path.join(run,'binding.json')),'需提供已綁定的任務或線目錄');
  if(action==='status')return load(run);
  return update(run,s=>{
    if(['open','shared','take','ready','resume'].includes(action)&&binding(run).workflowRevision===4){
      const schedule=require('./lane-schedule.cjs');
      need(!schedule.holds(run)&&!schedule.pausedLane(run)&&!fs.existsSync(path.join(run,'STOP')),'暫停、停止或尚未接回席位，不得開工或交辦');
    }
    if(action==='open'){
      const seg=segment(run,x.segment),criteria=scope(x.criteria);
      need((seg.lane||'main')===owner(run)&&criteria.every(id=>seg.criteria.includes(id)),'只有主責區段可登記自己範圍的交付');
      need(text(x.branch),'缺少分支或候選來源');
      const {repo,commit,worktree}=candidateSource(run,x.commit,x.repo),contract=criterionState(run,criteria),id=digest([seg.id,x.branch,commit,criteria,contract]);
      if(s.batches[id])return s.batches[id]; // Replay never revives an old candidate.
      require('./test-batch.cjs').guard(run,'candidate',{segment:seg.id,criteria,commit});
      const b={id,segment:seg.id,lane:owner(run),environment:lanes.laneOf(run)?.environment||null,repo,...(worktree?{worktree}:{}),branch:x.branch,commit,criteria,contract,reports:{},received:{},at:now()};
      for(const key of criteria)s.current[slot(seg.id,key)]=id;
      return s.batches[id]=b;
    }
    const shared=s.tests[x.id],b=s.batches[shared?.batch||x.id];need(b,'找不到原區段交件或代測編號');
    if(action==='take'){
      need(owner(run)==='main','由整合線實收');
      const item=shared||b;
      if(item.takenAt)return item;
      need(shared||b.readyAt,'須先由區段主線確認可交付');
      if(!shared)checkReady(run,s,b);
      else need(active(run,s,b,[shared.criterion]),'舊版代測未啟動，保留舊版紀錄');
      item.takenAt=now();return item;
    }
    if(action==='result'){
      need(shared&&shared.takenAt&&owner(run)==='main','代測結果由已接手的整合線回交');
      need(x.environment===shared.environment&&['tested','failed','blocked'].includes(x.outcome),'代測環境、結果不符');
      const out={outcome:x.outcome,environment:x.environment};
      if(out.outcome==='blocked'){
        need(text(x.missing)&&text(x.resumeWhen),'代測缺項與恢復條件必填');
        Object.assign(out,{missing:x.missing,resumeWhen:x.resumeWhen});
      }else{
        need(text(x.behavior)&&text(x.dependencies),'記錄實跑行為、設定及依賴');
        const prerequisites=require('./segments.cjs').actionBlockers?.(run,b.segment,'sharedTest',[shared.criterion])||[];
        need(!prerequisites.length,'共用環境實跑前置不足：'+JSON.stringify(prerequisites));
        Object.assign(out,{testedCommit:version(run,x.testedCommit,x.repo||b.repo),behavior:x.behavior,dependencies:x.dependencies,evidence:proofs(run,x.evidence)});
        if(x.restoredCommit)out.restoredCommit=version(run,x.restoredCommit,x.repo||b.repo);
        if(out.outcome==='failed'){
          need(['section','integration','unknown'].includes(x.origin),'失敗要記來源：區段、組合或待定位');
          out.origin=x.origin;
        }
      }
      const key=digest(out);if(!shared.results[key])shared.results[key]={...out,at:now()};
      return {...shared,resultId:key,event:{...eventFor(b,shared.id),resultId:key}};
    }
    if(action==='wait'||action==='resume'){
      const sender=b.takenAt&&!b.returned?.[x.criterion]?'main':b.lane;
      need(owner(run)===sender&&b.criteria.includes(x.criterion)&&(!b.received[x.criterion]||b.returned?.[x.criterion]),'待辦須屬於送件線且尚未實收');
      b.waits||={};
      if(action==='wait'){
        need(text(x.missing)&&text(x.resumeWhen),'寫待補項、恢復條件');
        b.waits[x.criterion]={missing:x.missing,resumeWhen:x.resumeWhen};
      }else delete b.waits[x.criterion];
      return b;
    }
    need(owner(run)===b.lane,'由原主責區段操作');
    if(action==='ack'){
      const result=shared?.results[x.resultId];need(result&&typeof x.usable==='boolean'&&text(x.applicability),'讀回指定實跑結果，寫 usable 與實際行為、依賴是否支持本條');
      if(binding(run).workflowRevision===4){
        need(Object.hasOwn(shared.results,x.resultId),'必須指定原始結果');
        for(const p of result.evidence||[])need(evidence(run,p.path).sha256===p.sha256,'代測原件已變');
        if(x.usable)need(active(run,s,b,[shared.criterion])&&result.outcome!=='blocked','待補或舊版結果不得採用於當版');
      }
      shared.acknowledged||={};
      return shared.acknowledged[x.resultId]||=( {at:now(),applicability:x.applicability,usable:x.usable} );
    }
    if(action==='shared'){
      need(b.criteria.includes(x.criterion)&&active(run,s,b,[x.criterion])&&text(x.environment)&&text(x.reason)&&text(x.expectedEvidence),'指定當版共用測項、區段無法驗的原因、環境與預期證據');
      need(x.environment!==b.environment,'專用環境可驗的測項由原線處理');
      const id=digest([b.segment,b.commit,b.contract[x.criterion],x.criterion,x.environment,x.expectedEvidence]);
      s.tests[id]||={id,batch:b.id,criterion:x.criterion,environment:x.environment,reason:x.reason,expectedEvidence:x.expectedEvidence,results:{},at:now()};
      return {...s.tests[id],event:eventFor(b,id)};
    }
    if(action==='report'){
      need(['test','review'].includes(x.kind),'回執類型為 test 或 review');
      const file=evidence(run,x.file),doc=read(file.path),all=scope(doc.criteria),criteria=x.criteria?scope(x.criteria):all,agent=canonicalAgent(run,doc.agent);
      need(criteria.every(id=>all.includes(id)),'沿用範圍須被原回執涵蓋');
      need(criteria.every(id=>b.criteria.includes(id))&&Array.isArray(doc.blocked)&&doc.blocked.every(id=>all.includes(id)),'回執範圍或阻擋項不符');
      const actual=version(run,doc.commit,b.repo);
      if(actual!==b.commit||x.reuseFrom||criteria.length!==all.length){
        const prior=s.batches[x.reuseFrom],previous=prior&&Object.values(prior.reports).find(r=>r.file.sha256===file.sha256&&r.kind===x.kind&&criteria.every(id=>r.criteria.includes(id)));
        if(previous)originals(run,previous);
        need(previous&&prior.segment===b.segment&&prior.lane===b.lane&&criteria.every(id=>previous.criteria.includes(id)&&!previous.blocked.includes(id))&&text(x.applicability)&&text(x.diffEvidence),'沿用須附原批次、無阻擋的回執、適用理由與差異證據');
      }else{
        const snapshot=read(path.join(run,binding(run).dispatchAudit?.snapshot||'dispatch.json'));
        const workers=['returned','completed'].flatMap(list=>snapshot.packages?.[list]||[]);
        const wp=workers.find(w=>w.id===doc.packageId);
        need(wp&&wp.segment===b.segment&&wp.deliveryRole===x.kind&&version(run,wp.commit,b.repo)===b.commit&&wp.handle&&canonicalAgent(run,wp.handle)===agent&&
          criteria.every(id=>wp.acceptanceIds?.includes(id))&&[...(wp.resultEvidence||[]),...(wp.evidence||[])].includes(x.file),
          '回執須對到本版、本段、該角色的已收工作包、領件子代理、條文與報告原件');
        const why=x.kind!=='test'||binding(run).workflowVersion!==11||criteria.every(id=>doc.blocked.includes(id))?'':binding(run).workflowRevision!==4?require('./verify-run.cjs').explain(run,wp):
          criteria.filter(id=>!doc.blocked.includes(id)).map(criterionId=>[criterionId,require('./verify-run.cjs').explain(run,wp,{criterionId})]).filter(([,w])=>w).map(([id,w])=>'條文 '+id+'：'+w).join('。');
        need(!why,'同版測試尚有未驗、缺陷或待真實串接，保留斷點：'+why); // V4 N14: names each criterion and what holds it
        if(x.kind==='review'){
          const own=workers.filter(w=>w.handle&&w.deliveryRole!=='test'&&w.deliveryRole!=='review'&&w.segment===b.segment&&
            (w.acceptanceIds||[]).some(id=>criteria.includes(id))&&String(w.handle).replace(/^agent:/,'')!=='main'&&!String(w.handle).startsWith('resource:'));
          need(!own.some(w=>canonicalAgent(run,w.handle)===agent),'獨立審碼者不能也是本批實作子代理');
        }
      }
      need(!Object.values(b.reports).some(r=>r.kind!==x.kind&&r.agent===agent),'測試與跨包審碼須為不同子代理');
      const r={kind:x.kind,agent,commit:b.commit,criteria,contract:b.contract,file,evidence:proofs(run,doc.evidence),blocked:uniq(doc.blocked.filter(id=>criteria.includes(id)))};
      if(binding(run).workflowRevision===4)r.at=now(); // places the receipt on the V4 measurement timeline
      if(x.reuseFrom)Object.assign(r,{reuseFrom:x.reuseFrom,applicability:x.applicability,diffEvidence:evidence(run,x.diffEvidence)});
      const key=digest([x.kind,file.sha256,criteria]);if(b.reports[key])return b.reports[key];
      need(!b.readyAt,'此候選已確認；新的阻擋須提交該條證據或重開受影響候選');
      s.batches[b.id].reports[key]=r;return r;
    }
    if(action==='ready'){
      need(x.decision==='deliver','區段主線必須明確確認可交付');
      checkReady(run,s,b);b.readyAt||=now();
      return {...b,event:eventFor(b,b.id)};
    }
    throw Error('未知的區段交接動作：'+action);
  });
}
function eventFor(b,id){return {kind:'lane_ready',segment:b.segment,branch:b.branch,commit:b.commit,deliveryId:id};}
function route(run,event){
  const s=load(run),t=s.tests[event.deliveryId],b=s.batches[t?.batch||event.deliveryId];
  if(owner(run)==='main'&&t&&event.resultId){
    need(t.results[event.resultId]&&b&&event.segment===b.segment&&event.branch===b.branch&&version(run,event.commit,b.repo)===b.commit,'指定的代測結果或版本不存在');
    return {type:'result',id:t.id,lane:b.lane,resultId:event.resultId,criterion:t.criterion,commit:b.commit};
  }
  need(b&&b.lane===owner(run)&&event.segment===b.segment&&event.branch===b.branch&&version(run,event.commit,b.repo)===b.commit,'請由 lane-delivery.cjs ready 或 shared 產生 lane_ready；缺原件、未登記或事件版本不符');
  if(t)need(active(run,s,b,[t.criterion]),'這是舊版代測，請讀回該版結果與現版待辦');
  else {need(b.readyAt,'區段尚未確認交付');checkReady(run,s,b);}
  return {id:event.deliveryId,batch:b.id,lane:b.lane,segment:b.segment,commit:b.commit,branch:b.branch,criteria:t?[t.criterion]:b.criteria,type:t?'shared':'delivery',environment:t?.environment};
}
function pending(run){
  const s=load(run),lane=owner(run),actionable=[],waiting=[];
  for(const b of Object.values(s.batches)){
    const criteria=b.criteria.filter(id=>s.current[slot(b.segment,id)]===b.id&&(!b.received[id]||b.returned?.[id]));
    if(!criteria.length)continue;
    const tests=Object.values(s.tests).filter(t=>sameTest(s,t,b)&&criteria.includes(t.criterion)&&!t.cancelled);
    for(const id of criteria){
      const sender=b.takenAt&&!b.returned?.[id]?'main':b.lane;
      if(lane!==sender)continue;
      // Only a taken test delegates work. An unacknowledged result always belongs to the section.
      const delegated=sender===b.lane&&sender!=='main'&&tests.find(t=>t.criterion===id&&t.takenAt&&!Object.keys(t.results).length);
      const blocked=delegated||b.waits?.[id]||(b.readyAt&&!b.takenAt&&b.lane!=='main'&&!b.environment);
      (blocked?waiting:actionable).push({id:b.id,segment:b.segment,criteria:[id],owner:sender,...(b.waits?.[id]||{}),
        ...(delegated?{reason:'整合線已接手代測',upstream:'main',testId:delegated.id,commit:b.commit}:{})});
    }
    if(b.readyAt&&!b.takenAt&&lane==='main'&&b.lane!=='main'&&!b.environment)actionable.push({id:b.id,segment:b.segment,criteria,owner:lane});
    for(const t of tests){
      const all=Object.values(t.results),last=all.at(-1),returned=last&&last.outcome!=='blocked';
      if(lane==='main'&&!returned)(last?.outcome==='blocked'?waiting:actionable).push({id:t.id,segment:b.segment,criteria:[t.criterion],owner:lane});
      if(lane===b.lane)for(const resultId of Object.keys(t.results))if(!t.acknowledged?.[resultId])
        actionable.push({id:t.id,resultId,commit:b.commit,segment:b.segment,criteria:[t.criterion],owner:lane});
    }
  }
  return {actionable,waiting};
}
function submittedScope(run,event,manifest,criteria){
  if(manifest.review?.criteria)return scope(manifest.review.criteria);
  if(criteria?.length)return scope(criteria);
  if(event?.criteria?.length)return scope(event.criteria);
  const snap=path.join(run,binding(run).dispatchAudit?.snapshot||'dispatch.json');
  if(!event?.revision||!fs.existsSync(snap))return [];
  return uniq(Object.values(read(snap).packages||{}).flat().filter(w=>w.submission?.revision===event.revision).flatMap(w=>w.acceptanceIds||[]));
}
// Check the original submission entry too. K validates the manifest and per-criterion evidence, prerequisites and authorization.
function changesCode(run,manifest,packages,ids){
  const selected=manifest.review?.packageCriteria;
  const rows=Object.values(packages||{}).flat().filter(w=>(selected?.[w.id]||(!selected?w.acceptanceIds:[])||[]).some(id=>ids.includes(id)));
  const doc=file=>/\.(?:md|markdown|txt|log|pdf|png|jpe?g|webp|gif|csv|docx|pptx|xlsx)$/i.test(file);
  if(!rows.length)return Boolean(manifest.source?.commit);
  return rows.some(w=>{
    if(w.editable?.length)return w.editable.some(file=>!doc(file));
    if(w.commit||w.deliveryRole||manifest.source?.commit)return true;
    // A Git-bound B package explicitly labelled implementation is a code candidate even if the sender omits --source.
    // Git-bound is asked of git as in candidateSource, so a folder inside a repository counts (R8-B1b).
    const repo=sourceRepo(run,manifest.source?.repo);
    if(!repo||!require('./acceptance-audit.cjs').gitRoot(repo))return false;
    const spec=w.evidence?.[0];
    if(!spec||!fs.existsSync(spec))return false;
    return /^\[工作包\][^\n]*類型\s*[=:：]\s*B\s*(?:實作|開發|程式|技術)/m.test(fs.readFileSync(spec,'utf8'));
  });
}
function submission(run,s,manifest,ids,packages){
  const table=segmentsFor(run),lane=owner(run),raw=manifest.source?.commit||manifest.source?.revision;
  const evidenceOnly=manifest.review?.evidenceOnly===true;
  const result=[];
  for(const id of ids){
    const seg=table.find(v=>v.criteria.includes(id));
    if(!seg){need(binding(run).workflowRevision!==4,'未登記主責區段：'+id);continue;}
    const origin=seg.lane||'main',b=s.batches[s.current[slot(seg.id,id)]];
    if(evidenceOnly){
      need([origin,'main'].includes(lane),'只有原區段或整合線可送此條原件');
      const intent=manifest.review.intent?.[id];
      if(intent==='pass'&&binding(run).workflowRevision===4){
        const c=require('./contract-state.cjs').effective(run,binding(run)).criteria.find(c=>c.id===id);
        need(evidenceCriterion(c)||!changesCode(run,manifest,packages,[id]),
          id+'：程式交付不能以只送證據採認，請先收齊同版測試及審碼');
      }
      const partial=manifest.review.partial?.[id];
      if(intent==='remaining')need(partial&&Array.isArray(partial.verified)&&partial.verified.length&&partial.verified.every(text)&&
        text(partial.gap)&&[origin,'main'].includes(partial.owner),id+'：部分送證須列已驗題 verified、缺口 gap 與責任線 owner');
      else need(['pass','fail'].includes(intent)&&!partial,'只送證據時要有確證的失敗、未受影響的合格原件或明列部分成果');
      need(manifest.review.evidence?.[id]?.length,id+'：只送證據仍要附已驗原件');
      for(const file of manifest.review.evidence[id]){
        const p=evidence(run,file);
        need(manifest.files?.some(f=>f.path===file&&f.sha256===p.sha256),'原件不在本次送審清單或已變動：'+file);
      }
      if(intent!=='remaining'&&b&&raw&&version(run,raw,manifest.source?.repo||b.repo)===b.commit)result.push({id,b});
      continue;
    }
    if(!b&&origin==='main'&&!changesCode(run,manifest,packages,[id]))continue; // A legacy or non-code single-line submission.
    need(b&&b.readyAt&&b.criteria.includes(id),'條文 '+id+' 尚未固定候選、收齊本版測試及審碼並確認交付');
    // A provisional shared test never transfers the right to submit the code.
    need((b.takenAt?'main':b.lane)===lane&&(b.takenAt||b.environment||b.lane==='main'),'條文 '+id+' 仍等整合線接手或區段專用環境授權');
    checkReady(run,s,b);
    const actual=version(run,raw,manifest.source?.repo||b.repo);
    if(actual!==b.commit){
      const entry=manifest.review?.integration?.[id];
      need(b.takenAt&&lane==='main'&&entry&&version(run,entry.sectionCommit,b.repo)===b.commit&&version(run,entry.testedCommit,manifest.source?.repo||b.repo)===actual&&
        text(entry.impact)&&Array.isArray(entry.evidence)&&entry.evidence.length,'合併後不同版本須列出區段提交、實跑版、差異影響與定向驗證原件');
      for(const p of proofs(run,entry.evidence))need(manifest.files?.some(f=>f.path===p.path&&f.sha256===p.sha256),'整合原件未隨送件或已變動');
    }
    result.push({id,b});
  }
  return result;
}
function registeredPackages(run){
  const f=path.join(run,binding(run).dispatchAudit?.snapshot||'dispatch.json');
  return fs.existsSync(f)?read(f).packages:{};
}
function assertSubmission(run,manifest,criteria,packages){
  const ids=submittedScope(run,null,manifest,criteria);
  const rows=ids.length?submission(run,load(run),manifest,ids,packages||registeredPackages(run)):[];
  return Object.fromEntries(rows.map(({id,b})=>[id,b.id]));
}
function requireReceived(run,event){
  if(event.kind!=='submission'||!require('./submission-review.cjs').registered(run,event))return;
  require('./contract-state.cjs').supervisorOnly(binding(run));
  const receipt=load(run).received[digest([owner(run),event.id,event.revision])];
  need(receipt,'先由監督對此送件執行 supervise.cjs context 核對本次實收，再裁決');
}
function receiveSubmission(run,event){
  if(event.kind!=='submission'||!event.manifest||!event.revision)return;
  require('./contract-state.cjs').supervisorOnly(binding(run));
  const p=evidence(run,event.manifest);need('sha256:'+p.sha256===event.revision,'監督收件時送審清單已改動');
  const manifest=read(p.path),ids=submittedScope(run,event,manifest);
  if(!ids.length)return;
  return update(run,s=>{
    const key=digest([owner(run),event.id,event.revision]);
    if(s.received[key])return s.received[key];
    const review=require('./submission-review.cjs');
    const registered=review.registered(run,event);
    const bound=registered?review.sectionBatches(run,event):null;
    const rows=bound?ids.flatMap(id=>s.batches[bound[id]]?[{id,b:s.batches[bound[id]]}]:[]):submission(run,s,manifest,ids,registeredPackages(run));
    const receipt={at:now(),sender:owner(run),eventId:event.id,revision:event.revision,criteria:ids,evidenceOnly:manifest.review?.evidenceOnly===true,
      source:manifest.source?.commit||manifest.source?.revision||null,batches:Object.fromEntries(rows.map(({id,b})=>[id,b.id]))};
    if(!receipt.evidenceOnly)for(const {id,b} of rows)b.received[id]=receipt;
    s.received[key]=receipt;return receipt;
  });
}
function recordRuling(run,event,decision){
  if(event.kind!=='submission'||!decision.packageRulings?.length||!fs.existsSync(store(run)))return;
  update(run,s=>{
    const receipt=Object.values(s.received).find(row=>row.eventId===event.id&&row.revision===event.revision);
    if(!receipt)return;
    for(const ruling of decision.packageRulings){
      for(const id of [...ruling.failed||[],...ruling.remaining||[]]){
        const b=s.batches[receipt.batches[id]];
        const current=b&&s.batches[s.current[slot(b.segment,id)]];
        if(current&&b.commit===current.commit&&b.contract[id]===current.contract[id]&&
          (!current.returned?.[id]||Date.parse(receipt.at)>=Date.parse(current.returned[id].at))){
          current.returned||={};current.returned[id]={eventId:event.id,revision:event.revision,at:receipt.at,failed:ruling.failed?.includes(id)||false};
        }
      }
      for(const id of ruling.accepted||[]){
        const b=s.batches[receipt.batches[id]];
        if(b?.returned?.[id]&&Date.parse(receipt.at)>=Date.parse(b.returned[id].at))delete b.returned[id];
      }
    }
  });
}
function transferred(run,segmentId,criterion){
  const s=load(run),b=s.batches[s.current[slot(segmentId,criterion)]];
  return Boolean(b&&b.takenAt&&!b.returned?.[criterion]&&active(run,s,b,[criterion]));
}
function receivedSince(run,id,since){
  return receiptLookup(run)(id,since);
}
// Receipt means the supervisor opened the submission (supervise.cjs context); sending it is not receipt. An
// evidence-only receipt closes the to-do only for criteria the contract marks evidence-only, the one way they can be
// delivered; a code criterion keeps waiting for its tested and reviewed batch. Until 2026-12-17 every evidence-only
// receipt was skipped, so such a criterion stayed due after intake until the ruling. An unreadable contract keeps
// the reminder, as before.
function evidenceCriteria(run){
  try{return new Set(require('./contract-state.cjs').effective(run,binding(run)).criteria.filter(evidenceCriterion).map(c=>c.id));}
  catch{return new Set();}
}
function receiptLookup(run){
  const s=load(run),rows=Object.values(s.received);
  const current=new Map(Object.entries(s.current).map(([key,batch])=>[JSON.parse(key)[1],s.batches[batch]]));
  const evidenceIds=rows.some(row=>row.evidenceOnly)?evidenceCriteria(run):new Set();
  return (id,since)=>rows.some(row=>{
    if(!row.criteria.includes(id)||Date.parse(row.at)<since||row.evidenceOnly&&!evidenceIds.has(id))return false;
    const active=current.get(id),received=s.batches[row.batches?.[id]];
    return !active||received&&received.commit===active.commit&&received.contract[id]===active.contract[id];
  });
}
module.exports={apply,route,pending,assertSubmission,receiveSubmission,receivedSince,receiptLookup,recordRuling,transferred,requireReceived};
if(require.main===module){
  // Collect V4 measurements once the receipt is durable. A collection failure only leaves a retry record.
  if(process.argv[2]!=='status')process.once('exit',()=>{require('./telemetry-hook.cjs').capture(process.argv[3]);});
  try{
    const [action,run,file]=process.argv.slice(2);
    need(action==='status'||path.isAbsolute(file||''),'lane-delivery.cjs open|report|ready|shared|take|result RUN ABSOLUTE_JSON，或 status RUN');
    if(action!=='status'){
      const b=binding(run),actor=b.platform==='codex'?process.env.CODEX_THREAD_ID:process.env.CLAUDE_SESSION_ID;
      need(actor===b.executorId||!actor&&b.workflowRevision!==4,'從該執行線對話登記交接與接手回執');
    }
    console.log(JSON.stringify(apply(run,action,file?read(file):{})));
  }catch(error){console.error(error.message);process.exitCode=1;}
}
