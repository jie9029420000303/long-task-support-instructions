#!/usr/bin/env node
// Unsuccessful deliveries counted per acceptance criterion (Jay 2026-11-23「接受你的固化方法」). The model judges
// each delivery; this file keeps the count and holds the criterion where the cycle needs a step first (Jay 2026-11-26
// decision 33): the count never resets; at the 2nd and the 4th failure the criterion waits for research (or the
// supervisor's reason research is not needed, decision 49); at the 6th it waits for research and then for Jay's ruling, registered with resume, which
// starts a new count. Before it the count lived in a hand-kept header column on a
// package that is renamed for every retry: of 2,792 live packages the 65 that carried the column all read 0, and
// workspace E's criterion I04 failed ten times in 21 hours without research. A supervisor's "not passed this time"
// counts toward the same criterion (Jay 2026-11-23 23:03). Rows live in acceptance-history.jsonl next to the
// criterion statuses; the readers there skip kinds they do not know.
// v1.24.0 (Jay 2026-11-30, 技術專家架構 D25-D38): research asks the technical experts and checks experimental evidence;
// the 5th failure, research without a viable experiment after two more rounds, and the 2nd outside cause in a row wait for
// the supervisor, who asks the experts from the whole case and registers a decision; two outside causes in a row after a
// supervisor decision go to Jay.
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const os=require('node:os');
const contract=require('./contract-state.cjs');
const HISTORY='acceptance-history.jsonl';
// The failures at which the criterion waits for research; the last one then waits for Jay.
const STUDY_AT=[2,4,6],SUPERVISOR_AT=5,JAY_AT=6,LIMIT=STUDY_AT[0],EXTERNAL_LIMIT=2,INNER_ROUNDS=2;
const consult=require('./consultation.cjs');
// Where the experts keep a record of every consultation (tech-experts SKILL「問答紀錄」).
const QA_ROOT=()=>process.env.LONG_TASK_QA_ROOT||path.join(os.homedir(),'我的雲端硬碟','jjdigi','JAY檔案交換資料夾(同步Nas)','一般代理任務','技術專家','問答紀錄');
const need=(ok,message)=>{if(!ok)throw Error(message);};
const text=value=>typeof value==='string'&&value.trim().length>0;
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
function rows(run){
  const file=require('./lanes.cjs').taskFile(run,HISTORY);
  return fs.existsSync(file)?fs.readFileSync(file,'utf8').split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line)):[];
}
function append(run,list){if(list.length)require('./telemetry-hook.cjs').append(require('./lanes.cjs').taskFile(run,HISTORY),list.map(row=>JSON.stringify(row)).join('\n')+'\n');}
// Per criterion: the failures since Jay's last ruling (resume), the studies and supervisor decisions registered since
// then, the outside causes in a row (an adoption or a quality failure starts them again), every resume and every failure
// ever recorded. A study counts for the failures before it; the count itself goes on. Jay's ruling on outside causes
// after a supervisor decision starts only the outside count and the decisions again.
const COUNTED=new Set(['direction','verdict','reset','resume','external','adopt','decide','research-open','research-round','research-input','research-experiment']);
function tally(history){
  const seenSupervisor=new Set();
  const map=new Map(),get=id=>map.get(id)||map.set(id,{failures:[],resets:[],resumes:[],decisions:[],external:[],all:[],notes:[],research:[],inputs:[],experiments:[]}).get(id);
  for(const row of history){
    if(!COUNTED.has(row.kind)||(row.kind==='verdict'&&row.outcome!=='FAIL'))continue;
    if(row.kind==='verdict'&&row.source==='supervisor'&&row.eventId){
      const key=JSON.stringify([row.eventId,row.criterionId]);
      if(seenSupervisor.has(key))continue;
      seenSupervisor.add(key);
    }
    const t=get(row.criterionId);
    if(row.kind==='verdict'){t.failures.push(row);t.all.push(row);t.external=[];}
    else if(row.kind==='direction')t.notes.push(row);
    else if(row.kind==='research-experiment')t.experiments.push(row);
    else if(row.kind==='research-input')t.inputs.push(row);
    else if(row.kind==='research-open'||row.kind==='research-round')t.research.push(row);
    else if(row.kind==='reset'){
      t.resets.push({...row,after:t.failures.length});
      if(row.mode==='research')t.research.push(row);
    }
    else if(row.kind==='external')t.external.push(row);
    else if(row.kind==='adopt')t.external=[];
    else if(row.kind==='decide'){t.decisions.push({...row,after:t.failures.length,studies:t.resets.length});t.external=[];t.research=[];}
    else{t.resumes.push(row);t.research=[];t.decisions=[];t.external=[];if(row.trigger!=='external'){t.failures=[];t.resets=[];}}
  }
  return map;
}
// Waiting for research: an even count from 2 with no study since its latest failure. Waiting for Jay: 6 or more.
const studied=t=>t.resets.some(r=>r.after===t.failures.length)&&t.research?.at(-1)?.kind!=='research-round';
const waitsForStudy=t=>STUDY_AT.includes(t.failures.length)&&!studied(t)||t.failures.length>JAY_AT&&!studied(t);
// Jay rules on the 6th failure once it was studied, and on two outside causes in a row after a supervisor decision
// (Jay 2026-11-30 第 22 題 A, D38).
function jayTrigger(t){
  if(t.failures.length>=JAY_AT&&studied(t))return 'sixth';
  if(t.decisions.length&&t.external.length>=EXTERNAL_LIMIT)return 'external';
  return null;
}
const waitsForJay=t=>Boolean(jayTrigger(t));
// The supervisor decides, after asking the experts from the whole case (Jay 2026-11-30 D29, D32, D33): the 5th quality
// failure, research with no further evidence or viable experiment, and the 2nd outside cause in a row.
function supervisorTrigger(t){
  if(jayTrigger(t)||waitsForStudy(t))return null;
  const last=t.resets.at(-1);
  if(last?.escalate&&last.after===t.failures.length&&!t.decisions.some(d=>d.studies>=t.resets.length))return 'no_confidence';
  if(t.failures.length===SUPERVISOR_AT&&!t.decisions.some(d=>d.after===SUPERVISOR_AT))return 'fifth';
  if(!t.decisions.length&&t.external.length>=EXTERNAL_LIMIT)return 'external';
  return null;
}
const TRIGGERS={fifth:'第 '+SUPERVISOR_AT+' 次品質不合格',no_confidence:'研究無法試做且無新證可取，或再問專家 '+INNER_ROUNDS+' 輪仍無可行路線',external:'連續 '+EXTERNAL_LIMIT+' 次判非子代理責任',sixth:'第 '+JAY_AT+' 次不合格且研究已登記'};
const waitsForSupervisor=t=>Boolean(supervisorTrigger(t));
const held=(history,ids=[])=>{const t=tally(history);return [...new Set(ids)].filter(id=>{const item=t.get(id);return item&&(waitsForStudy(item)||waitsForSupervisor(item)||waitsForJay(item));});};
// What the next delivery of a criterion is, by its count (model-route.cjs takes the same count as failures).
function experimentFor(t){
  const study=t?.research.at(-1);
  if(!study?.requiresExperiment||study.escalate||study.kind!=='reset')return null;
  const result=t.experiments.findLast(row=>row.issueId===study.issueId&&row.studyAt===study.at);
  return {study,result};
}
function needsExperiment(t){const trial=experimentFor(t);return trial&&trial.result?.outcome!=='pass'?trial:null;}
function nextStep(t){
  const n=t.failures.length,jay=jayTrigger(t),supervisor=supervisorTrigger(t);
  if(jay)return TRIGGERS[jay]+'，等 Jay 裁決（監督在待決帳問他）；裁決後用 rework.cjs resume 登記他的原話';
  if(supervisor)return TRIGGERS[supervisor]+'，等監督：背景程式叫醒監督，監督從最初需求的角度問專家後用 rework.cjs decide 登記決定，這條才放行；其他工作照常';
  const trial=needsExperiment(t);
  if(trial?.result)return '驗證小實驗未通過，帶實測原件回到同一問題 '+trial.study.issueId+' 續問專家；其他條文可繼續';
  if(trial)return '研究方案先由 '+trial.study.workPackage+' 的子代理做驗證小實驗，登記同一候選的實跑結果後才正式實作';
  if(t.research?.at(-1)?.kind==='research-round')return '接續同一問題的問答，依已記錄的缺口與新證來源再問；剩餘可追加 '+(INNER_ROUNDS-t.research.at(-1).innerRounds)+' 輪';
  if(waitsForStudy(t))return '派同主線模型的研究子代理。第 2、4 次只問一位領域專家，附反例與驗法。其他完整研究另附反證與整合推薦。以 rework.cjs research 登記，主線派小實驗。';
  const decided=t.decisions.at(-1);
  if(decided&&decided.after===n&&n%2===1)return '監督已決定（'+decided.decision+'）：照監督的決定開新的子代理，用執行主線當下的模型與推理，附決定、問答紀錄與前幾次的錯誤摘要；第一步先做驗證小實驗';
  // A failed smoke scenario has no delivery to hand back: its defect gets a fix package (segment-tests.cjs, v1.29.0).
  const last=t.failures.at(-1);
  if(last?.source==='smoke'&&n%2===1)return '短測情境 '+last.scenario+' 失敗：照缺陷 '+last.defect+' 派修正包，工作包寫 [缺陷] '+last.defect+'；採用時結果檔寫 commit，部署前跑 segment-tests.cjs deploy-check';
  return ['照常派工',
    '交回剛交件的子代理，同模型同推理重做，附這次的具體指正',
    '研究已登記：開新的子代理，推理升兩檔（開源模型改派下一款開源），附研究選定的方案與前兩次的錯誤摘要；第一步先做專家寫的驗證小實驗，沒過就帶失敗證據交回研究子代理再問專家',
    '交回第 3 次做的子代理，同模型同推理重做，附這次的具體指正',
    '研究已登記：開新的子代理，用執行主線當下的模型與推理，附研究選定的方案與前四次的錯誤摘要；第一步先做專家寫的驗證小實驗，沒過就帶失敗證據交回研究子代理再問專家'][n]||'照常派工';
}
// Every failure has a stable location in the existing criterion history. The
// owner supplies the meaning; no text similarity classifier or extra strike.
function directions(t){
  const list=t.all.map((r,i)=>({attempt:i+1,...(r.failureBasis?.direction||r.direction),failure:r.reason||r.defect||r.packageId}));
  for(const r of t.notes)if(list[r.attempt-1])Object.assign(list[r.attempt-1],r.direction);
  const [a,b]=list.slice(-2);
  return {list,missing:list.filter(r=>!r.approach||!r.result||!r.closedBecause).map(r=>r.attempt),
    changeRequired:Boolean(a?.approach&&a.approach===b.approach&&a.result===b.result)};
}
function noteDirection(run,input){
  mainlineOnly('補方向帳');
  return researchLock(run,()=>{
    const t=tally(rows(run)).get(input.criterionId);
    need(t&&Number.isInteger(input.attempt)&&input.attempt>0&&input.attempt<=t.all.length,'指定條文及原退件序號');
    const d=input.direction;
    need(['approach','result','closedBecause'].every(k=>text(d?.[k])),'方向帳要列做法、結果及關閉原因');
    append(run,[{kind:'direction',criterionId:input.criterionId,attempt:input.attempt,direction:d,at:new Date().toISOString()}]);
    return directions(tally(rows(run)).get(input.criterionId));
  });
}
function status(run){
  return [...tally(rows(run))].map(([criterionId,t])=>({criterionId,directions:directions(t),failures:t.failures.length,held:waitsForStudy(t)||waitsForSupervisor(t)||waitsForJay(t),
    waitsForJay:waitsForJay(t),waitsForSupervisor:supervisorTrigger(t),externalInRow:t.external.length,decisions:t.decisions.length,
    experiment:experimentFor(t)?{workPackage:experimentFor(t).study.workPackage,status:experimentFor(t).result?.outcome||'pending'}:null,
    research:t.research.length?{issueId:t.research.at(-1).issueId,kind:t.research.at(-1).kind,
      innerRounds:t.research.at(-1).innerRounds||0,followup:t.research.at(-1).followup||null,
      evidence:t.inputs.filter(row=>row.issueId===t.research.at(-1).issueId)}:null,studies:t.resets.length,rulings:t.resumes.length,totalFailures:t.all.length,next:nextStep(t),
    ...(t.external.length?{outside:t.external.map(({packageId,handle,reason,at,lane})=>({packageId,handle,reason,at,lane}))}:{}),
    current:t.failures.map(f=>({source:f.source,packageId:f.packageId||null,reason:f.reason,at:f.at}))}));
}
// Who is calling: a Codex subagent's shell carries its own thread ID and the top conversation's session ID; in the
// mainline both are the same (codex-rs shell_environment.rs, seen on workspace E's e2049 and wp_relprep_sql). Eight
// subagents took themselves for the mainline after compaction (2026-11-21..22) and four wrote dispatch state, one
// collecting its own package after revoking a production credential; a prompt line saying "you are a subagent" was
// present in four of the five workspace E cases.
function caller(env=process.env){
  const thread=env.CODEX_THREAD_ID||env.CLAUDE_SESSION_ID||null,session=env.CODEX_SESSION_ID||null;
  return {thread,session,subagent:Boolean(env.CODEX_THREAD_ID&&env.CODEX_SESSION_ID&&env.CODEX_THREAD_ID!==env.CODEX_SESSION_ID)};
}
function mainlineOnly(action){
  need(!caller().subagent,'子代理不能'+action+'：把成果與證據交回執行主線，由主線收件與登記（本對話 '+process.env.CODEX_THREAD_ID+' 是子代理，最上層對話是 '+process.env.CODEX_SESSION_ID+'）');
}
// The criteria an unsuccessful delivery counts against: named in the verdict, or the package's acceptance tags.
function criteriaFor(run,binding,named,fallback,where){
  const ids=Array.isArray(named)&&named.length?named:fallback||[];
  const active=new Set(contract.effective(run,binding).criteria.map(item=>item.id));
  need(ids.length&&ids.every(id=>active.has(id)),where+'：品質不合格要對到現行契約的驗收條文。在判定寫 "criteria":["條文 ID"]，或在工作包加 [驗收條目]；現行條文有 '+[...active].join('、'));
  return [...new Set(ids)];
}
// A delivery may be adopted, rejected or blocked externally. A registration correction or zero-case wait is not a delivery.
const VERDICTS={adopt:'採用',fail:'品質不合格',external:'非子代理責任',registration:'主線登記錯誤',waiting:'尚無可測題目'};
function verdictRows(run,binding,{id,verdict,before,tagIds,handle,at=new Date().toISOString()}){
  const where='收件 '+id;
  need(verdict&&Object.hasOwn(VERDICTS,verdict.kind),where+'：收回交付要在結果檔寫 "verdict":{"kind":"adopt|fail|external|registration|waiting",...}：'+
    Object.entries(VERDICTS).map(([k,v])=>k+'＝'+v).join('、')+'。除採用外要寫 reason');
  // Only verified outside causes extend the streak. Adoption clears it
  // (Jay 2026-11-30 D32: the 2nd outside cause in a row of one criterion goes to the supervisor).
  const named=Array.isArray(verdict.criteria)&&verdict.criteria.length?verdict.criteria:before.acceptanceIds||tagIds||[];
  let active=null;const current=()=>active||=new Set(contract.effective(run,binding).criteria.map(item=>item.id));
  if(verdict.kind==='adopt'){
    const t=tally(rows(run));
    return [...new Set(named)].filter(criterionId=>t.get(criterionId)?.external.length).map(criterionId=>({kind:'adopt',criterionId,packageId:id,handle:handle||null,at}));
  }
  need(text(verdict.reason),where+'：'+VERDICTS[verdict.kind]+'要寫 reason（fail 寫具體指正，external 寫是哪個外部原因）');
  // Administrative corrections and zero-case waits are traceable, but neither advance nor reset the external streak.
  if(['external','registration','waiting'].includes(verdict.kind)){
    const lane=require('./lanes.cjs').laneOf(run)?.id||'main';
    const known=new Set(rows(run).filter(r=>(r.lane||'main')===lane&&r.kind===verdict.kind&&r.packageId===id&&r.handle===(handle||null)&&r.reason===verdict.reason.trim()).map(r=>r.criterionId));
    return [...new Set(named)].filter(criterionId=>current().has(criterionId)&&!known.has(criterionId)).map(criterionId=>({kind:verdict.kind,lane,criterionId,packageId:id,handle:handle||null,reason:verdict.reason.trim(),at}));
  }
  // A failed formal or real run of this package already counted itself (formalFailure, efficiency.cjs); judging the
  // same delivery again does not count the one failure twice. Nor does collecting the same failed delivery twice: a
  // package that stays in flight for its redo can be collected again with the same verdict.
  const reason=verdict.reason.trim();
  const counted=new Set(rows(run).filter(r=>r.kind==='verdict'&&r.packageId===id&&(['formal','efficiency'].includes(r.source)||
    r.source==='executor'&&r.handle===(handle||null)&&r.reason===reason)).map(r=>r.criterionId));
  const eligible=before.acceptanceIds||tagIds||[];
  const criteria=criteriaFor(run,binding,verdict.criteria,eligible,where);
  need(criteria.every(id=>eligible.includes(id)),where+'：只能退回這個工作包承接的有效驗收條文');
  require('./acceptance-audit.cjs').validateFailureBasis(contract.effective(run,binding),criteria,verdict.failureBasis,where);
  return criteria.filter(criterionId=>!counted.has(criterionId)).map(criterionId=>({kind:'verdict',criterionId,outcome:'FAIL',source:'executor',
    packageId:id,handle:handle||null,reason:verdict.reason.trim(),failureBasis:verdict.failureBasis.find(row=>row.id===criterionId),at}));
}
// A formal run on the scarce machine that reports FAIL is a measured failure of its criterion, whoever ran it; the
// mainline running the case itself has no delivery to judge. INCONCLUSIVE and BLOCKED say nothing about the work.
function formalFailure(run,permit,attempt,at=new Date().toISOString()){
  if(attempt.outcome!=='FAIL')return;
  // The same attempt may already have counted as too slow (efficiency.cjs); one run is one failure.
  if(rows(run).some(r=>r.kind==='verdict'&&r.attemptId===permit.id))return;
  append(run,[{kind:'verdict',criterionId:permit.criterionId,outcome:'FAIL',source:'formal',packageId:permit.workPackage,attemptId:permit.id,reason:attempt.reason,at}]);
}
const entries=snapshot=>Object.entries(snapshot?.packages||{}).flatMap(([list,items])=>(Array.isArray(items)?items:[]).map(item=>({list,item})));
// A V4 submission is registered by candidate.cjs --review in the same command that sends it (acceptance-audit.cjs
// checkSubmission), and a per-package ruling answers that registration: the originals, amendments, real tests and the
// decision version are all checked against it. A V4 revision without one gets no per-package ruling and no application,
// only a request to resend. Before V4 an unregistered submission is the normal v1.33.0 path. package-review.cjs apply
// asks the same question before it applies a ruling.
function rulingRegistration(binding,manifest){
  need(manifest||binding.workflowRevision!==4,'這一版沒有工作包登記，無法逐包裁決或套用：請執行端用 candidate.cjs 重送（送審指令會一併登記工作包）；監督對這筆用 observe 記為等待重送');
  return manifest;
}
// The submission a ruling answers covers every criterion of every submitted package, each one of three: accepted
// (採認), failed (這次未過) or remaining (還沒做完). A reject names at least one failed criterion of the current
// contract (Jay 2026-11-24, 代決原則: what the criteria already require is returned against its ID).
// The refusal when the rulings do not answer each registered package once. task-policy lists it beside a decision's
// other gaps (V4 N10), so both read this one text.
function coverage(ids,supplied){
  return '逐包裁決要和這次送審登記的工作包一一對應。這一版登記在：'+(ids.join('、')||'（沒有工作包登記這一版）')+
    '；裁決附了：'+(supplied.map(r=>r?.id).join('、')||'（沒附）')+'。每個登記的工作包附一筆 {id,accepted,failed,remaining}，不多不少';
}
function scope(run,binding,event,decision){
  if(event.kind!=='submission'||!['reply','reject'].includes(decision.disposition))return;
  const file=path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json');
  const reviewScope=require('./submission-review.cjs'), manifest=reviewScope.registered(run,event);
  const scoped=manifest?Object.entries(manifest.review.packageCriteria).map(([id,acceptanceIds])=>({item:{id,acceptanceIds}})):
    fs.existsSync(file)?entries(read(file)).filter(({item})=>item.submission?.revision===event.revision&&item.submission.manifest===event.manifest):[];
  const supplied=decision.packageRulings||[];
  const ids=scoped.map(({item})=>item.id);
  need(scoped.length||decision.disposition!=='reject','這一版沒有工作包登記，無法逐條退件：請執行端用 candidate.cjs 重送（送審指令會一併登記工作包）；這筆用 observe 記為等待重送');
  need(scoped.length===supplied.length&&scoped.every(({item})=>supplied.some(r=>r.id===item.id)),coverage(ids,supplied));
  const outcomes=new Map();
  for(const {item} of scoped){
    const row=supplied.find(r=>r.id===item.id),named=new Set([...row.accepted,...(row.failed||[]),...row.remaining]);
    const ids=item.submission?.criteria||item.acceptanceIds||[];
    need([...named].every(id=>ids.includes(id)),item.id+'：採認、退件及待補只限本次實收條文');
    const missing=ids.filter(id=>!named.has(id));
    for(const kind of ['accepted','failed','remaining'])for(const id of row[kind]||[]){
      need(!outcomes.has(id)||outcomes.get(id)===kind,'同一判定事件內同一條文不可同時採認、退件或待補：'+id);
      outcomes.set(id,kind);
    }
    const failed=row.failed||[];
    if(failed.length){
      need(failed.every(id=>item.acceptanceIds?.includes(id)),item.id+'：只能退回這個工作包承接的有效驗收條文');
      require('./acceptance-audit.cjs').validateFailureBasis(contract.effective(run,binding),failed,row.failureBasis,item.id);
    }
    need(!missing.length,item.id+' 的驗收條文要逐條分到採認、這次未過或還沒做完：還沒分的有 '+missing.join('、'));
  }
  if(supplied.length)rulingRegistration(binding,manifest);
  if(manifest){
    const effective=contract.effective(run,binding),review=manifest.review;
    const amended=review.contractStateSha256!==reviewScope.version(effective,binding);
    if(amended)need(Array.isArray(review.authorizationVersions)&&JSON.stringify(review.authorizationVersions)===
      JSON.stringify((effective.authorizationUpdates||[]).map(row=>JSON.stringify(row))),'裁決前授權已變，請重新核對送件');
    reviewScope.verifyChecks(effective,manifest,'eachSubmission',run,binding);

    for(const [id,status] of outcomes){
      if(status==='remaining')continue;
      need(!amended||review.criterionVersions?.[id]===reviewScope.criterionFingerprint(effective,id),
        id+' 的有效條文已變，該項列待補並重送對應原件');
      need(!(review.intent[id]==='fail'&&status==='accepted')&&review.intent[id]!=='remaining',id+'：失敗原件不能直接採認，待補項需要新的證據');
      for(const file of review.evidence[id])reviewScope.proof(binding,manifest.files.find(r=>r.path===file),id);
    }

  }
  const passed=[...outcomes].filter(([,v])=>v==='accepted').map(([id])=>id);
  if(binding.workflowVersion===11&&manifest&&passed.length)reviewScope.realTests(run,binding,contract.effective(run,binding),manifest,passed);
  if(manifest&&passed.length)require('./acceptance-audit.cjs').checkDecisionVersion(run,binding,fs.existsSync(file)?read(file):null,manifest,passed,decision,event);
  if(passed.length){
    const segments=require('./segments.cjs'),table=segments.read(run)||[];
    const blockers=table.filter(seg=>seg.criteria.some(id=>passed.includes(id))).flatMap(seg=>
      segments.actionBlockers(run,seg.id,'accept',passed.filter(id=>seg.criteria.includes(id))));
    need(!blockers.length,'採認條文前置未完成：'+blockers.map(row=>row.id).join('、')+'；未受影響條文可先採認，缺證列 remaining');
  }
  // A criterion with an efficiency expectation is accepted only on runs within it (efficiency.cjs, Jay 2026-11-27).
  const efficiency=require('./efficiency.cjs'),expected=efficiency.expectations(run),history=rows(run);
  for(const r of supplied)for(const id of r.accepted||[]){
    const problems=efficiency.blockers(expected,history,id);
    need(!problems.length,id+' 不能採認，實跑沒達到效率預期：'+problems.join('；')+'。改列在 failed（這次未過）或 remaining');
  }
  if(decision.disposition==='reject')need(supplied.some(r=>(r.failed||[]).length),'退件要指出這次未過的驗收條文：在逐包裁決的 failed 列出條文 ID');
}
function rulingRows(event,decision,at=new Date().toISOString()){
  if(event.kind!=='submission'||!['reply','reject'].includes(decision.disposition))return [];
  const verdicts=new Map();
  for(const row of decision.packageRulings||[])for(const criterionId of row.failed||[]){
    if(verdicts.has(criterionId))continue;
    verdicts.set(criterionId,{kind:'verdict',criterionId,outcome:'FAIL',source:'supervisor',
      packageId:row.id,eventId:event.id,revision:event.revision||null,reason:String(decision.reply||'').slice(0,500),
      failureBasis:row.failureBasis?.find(basis=>basis.id===criterionId),at});
  }
  return [...verdicts.values()];
}
function recordRuling(run,event,decision){
  require('./lane-delivery.cjs').recordRuling(run,event,decision);
  require('./acceptance-audit.cjs').adjudicate(run,event,decision);
  const verdicts=rulingRows(event,decision);
  if(!verdicts.length)return;
  return require('./lanes.cjs').withTaskLock(run,'ruling-history.lock',()=>{
    const prior=rows(run).filter(r=>r.kind==='verdict'&&r.source==='supervisor');
    const receipt=require('./submission-review.cjs').registered(run,event);
    append(run,verdicts.filter(r=>!prior.some(old=>old.criterionId===r.criterionId&&
      (old.eventId===r.eventId||receipt&&old.revision===r.revision&&old.submissionRegistered)))
      .map(r=>receipt?{...r,submissionRegistered:true}:r));
  });
}
// The gate: a package entering work (new, or under a new handle) or a new submission on a held criterion waits for
// research. The research package itself does not list that criterion, so it is never held.
function dispatchCheck(run,snapshot,previous){
  const history=rows(run);
  if(!history.some(r=>r.kind==='verdict'||r.kind==='reset'||r.kind==='research-open'))return;
  const states=tally(history);
  const old=new Map(entries(previous).map(({list,item})=>[item.id,{list,item}]));
  for(const {list,item} of entries(snapshot)){
    const prior=old.get(item.id);
    const entering=list==='inFlight'&&!(prior?.list==='inFlight'&&prior.item.handle===item.handle);
    const submitting=item.submission&&JSON.stringify(item.submission)!==JSON.stringify(prior?.item.submission);
    const adopting=(list==='completed'||list==='returned'&&item.integrated)&&!(prior?.list==='completed'||prior?.list==='returned'&&prior.item.integrated);
    const stageChanged=list==='inFlight'&&prior?.list==='inFlight'&&(prior.item.researchStep!==item.researchStep||prior.item.commit!==item.commit);
    if(!entering&&!submitting&&!adopting&&!stageChanged)continue;
    const submitIds=item.submission?.criteria||item.acceptanceIds;
    const review=submitting&&item.submission?.manifest&&fs.existsSync(item.submission.manifest)?read(item.submission.manifest).review:null;
    const checkedIds=submitting&&review?submitIds.filter(id=>review.intent[id]==='pass'):submitting?submitIds:item.acceptanceIds;
    for(const [id,state] of states){
      const trial=needsExperiment(state);
      const own=!trial?.study.workPackageLane||trial.study.workPackageLane===(require('./lanes.cjs').laneOf(run)?.id||'main');
      if(!trial||!(checkedIds||[]).includes(id)&&!prior?.item.acceptanceIds?.includes(id)&&!(own&&trial.study.workPackage===item.id))continue;
      if(submitting&&review&&review.intent[id]!=='pass')continue; // Genuine negative evidence may still go to the supervisor.
      need(!trial.result&&own&&list==='inFlight'&&item.id===trial.study.workPackage&&item.researchStep==='experiment'&&
        text(item.commit)&&text(item.handle)&&item.handle!=='main'&&!item.handle.startsWith('resource:')&&!submitting,
        id+'：'+nextStep(state)+'（小實驗派工填 researchStep:"experiment"、commit 與子代理 handle）');
    }
    if(!entering&&!submitting)continue;
    const stop=held(history,checkedIds),t=states;
    need(!stop.length,stop.map(id=>'驗收條文 '+id+' 已累計 '+t.get(id).failures.length+' 次不合格，'+item.id+(submitting?' 先不送審':' 先不派')+'：'+nextStep(t.get(id))).join('；')+
      (stop.some(id=>waitsForStudy(t.get(id)))?'。確定不需研究時把理由交監督核可，由監督用 rework.cjs waive 登記':''));
  }
}
function registered(run,binding,id){
  const file=path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json');
  return fs.existsSync(file)&&entries(read(file)).some(({item})=>item.id===id);
}
// Research is a web search for workable answers (Jay 2026-11-28「他要把這遇到的問題定位了以後，一定要開啟上網，搜尋
// GitHub，各種技術論壇，或是他們使用的語言，或是情境的外部技術文件，找到可能可行的方案了以後，回來分析，然後再回給執行
// 主線，派子代理去做實作」). Workspace E's research C69 ran 112 commands and two searches, proposed a design no source
// held, and wrote all five sources' times within four seconds of each other. So the research subagent's own transcript
// is read: it has to have searched (a Codex web_search_call, a web__run call in a command, or Claude's WebSearch or
// WebFetch), and every source it gives first appears there at or after its first search; that moment is recorded as
// when the source was seen. Only what it did after the latest failure it studies counts. The research itself only reads and checks: the subagent the mainline dispatches on the
// chosen candidate runs the confirming experiment first (Jay 2026-11-28, replacing the passing experiment of 2026-11-19).
const SEARCH_TOOLS=new Set(['WebSearch','WebFetch','web_search','web__run']);
function searchOf(row){
  const item=row.payload;
  if(item?.type==='web_search_call')return [].concat(item.action?.queries||item.action?.query||item.action?.url||'search').map(String);
  if(['custom_tool_call','function_call'].includes(item?.type)){
    const body=String(item.input||item.arguments||'');
    if(SEARCH_TOOLS.has(item.name)||/\bweb__run\s*\(|\bweb_search\s*\(/.test(body))return [body.slice(0,300)];
  }
  if(row.type==='assistant')for(const block of row.message?.content||[])
    if(block?.type==='tool_use'&&SEARCH_TOOLS.has(block.name))return [JSON.stringify(block.input||{}).slice(0,300)];
  return null;
}
function researchTrail(binding,handle,since){
  const pace=require('./pace.cjs'),key=String(handle).replace(/^agent:/,'');
  // An agent path can be reused after its subagent closes; the latest run under that path is the research.
  const agent=pace.agentRuns(binding).filter(item=>[item.path,item.id].includes(key)).sort((a,b)=>(b.lastAt||0)-(a.lastAt||0))[0];
  need(agent,'researchAgent '+handle+' 不是'+(binding.role==='supervisor'?'這個監督對話':'這個執行主線')+'派出的子代理：寫研究子代理的代號（Codex 的 /root/... 路徑或子代理對話 ID，Claude Code 的 agent ID）');
  const files=pace.sessionFiles?pace.sessionFiles(agent.id):[];
  const searches=[],after=[],lines=[],ghCalls=new Set();let web=false;
  for(const file of files.length?files:[agent.sourceFile])for(const line of fs.readFileSync(file,'utf8').split('\n')){
    let row;try{row=JSON.parse(line);}catch{continue;}
    const at=Date.parse(row.timestamp);
    if(!Number.isFinite(at)||at<since)continue;
    lines.push(line);
    const queries=searchOf(row);
    const gh=consult.gh(row);
    if(gh){
      searches.push({at:new Date(at).toISOString(),queries:gh.queries});
      if(gh.call)ghCalls.add(gh.call);
    }else if(queries){web=true;searches.push({at:new Date(at).toISOString(),queries});}
    if(web)after.push({at,line});
    else for(const [id,output] of consult.outputs(row))if(ghCalls.has(id))after.push({at,line:output});
  }
  const seen=url=>{const bare=url.replace(/#.*$/,'').replace(/\/+$/,''),hit=after.find(item=>item.line.includes(bare));return hit?new Date(hit.at).toISOString():null;};
  // Whether the research subagent saw a text at all since then: an expert's answer names its record's path.
  const mentioned=value=>lines.some(line=>line.includes(value)||line.includes(JSON.stringify(value).slice(1,-1)));
  return {agent:agent.path||agent.id,searches,seen,mentioned};
}
// The experts' records of this consultation (Jay 2026-11-30 第 5 步題目四 A): each is in the experts' record folder,
// was created after the failure or decision point it answers, holds its answer (not「作答中」), and its path appears in the
// research subagent's own transcript (the expert's answer names it). A source counts as read when a record names it.
const realPath=file=>{try{return fs.realpathSync(file);}catch{return path.resolve(file);}};
// Jay 2026-12-09 1A (tech-experts D54): every web check by an expert also searches GitHub, and its answer carries a
// 「GitHub 現成做法」part, written even when nothing is found (the search terms and the gap). The part is checked, not a
// find, so a topic GitHub has nothing on never blocks. Records made before the rule went live (12/9 17:00 Taipei; the 65
// records before it have no such part, the 5 after it all do), records asked not to go online, and the counter-expert's
// records (it goes online only when a premise needs outside data) are exempt.
const GITHUB_PART='GitHub 現成做法',GITHUB_SINCE=Date.parse('2026-12-09T17:00:00+08:00');
function needsGithubPart(file,body,created){
  const domain=path.basename(file).match(/^\d{4}-\d{2}-\d{2}_([^_]+)_/u)?.[1];
  const ask=body.match(/^##[ \t]*提問包原文[ \t]*\r?\n([\s\S]*?)(?=^##[ \t]+|(?![\s\S]))/m)?.[1]||'';
  return created>=GITHUB_SINCE&&domain!=='腦殘專家'&&!/要不要上網\s*[:：]\s*(?:不(?:要|需|必|用|上網)|否|免)/.test(ask);
}
const hasGithubPart=answer=>answer.replace(/\s+/g,'').toLowerCase().includes(GITHUB_PART.replace(/\s+/g,'').toLowerCase());
function qaRecords(list,since,{mentioned=null,agent='',overview=false,label='qaRecords',desk=null}={}){
  need(Array.isArray(list),label+' 要是問答紀錄的絕對路徑陣列');
  const root=realPath(desk?.root||QA_ROOT());
  return list.map(file=>{
    need(typeof file==='string'&&path.isAbsolute(file),label+' 每項是問答紀錄的絕對路徑：'+file);
    const full=realPath(file);
    need(full.startsWith(root+path.sep)&&fs.existsSync(full),label+'：問答紀錄要在 '+root+' 底下：'+file);
    const stat=fs.statSync(full),body=fs.readFileSync(full,'utf8'),created=stat.birthtimeMs>0?stat.birthtimeMs:stat.mtimeMs;
    need(created>=since,label+'：這份問答紀錄建立於 '+new Date(created).toISOString()+'，早於這次要回答的 '+new Date(since).toISOString()+'，不是這次問的：'+file);
    // The answer runs to the record's next top part. An expert answering several questions heads each one with「## Q…」
    // inside the answer (2026-12-09 R4 record), so a nearer ## would cut its GitHub part off.
    const answer=body.match(/^##[ \t]*回答全文[ \t]*\r?\n([\s\S]*?)(?=^##[ \t]*(?:擬寫回知識庫|提問包原文)|(?![\s\S]))/m)?.[1]?.trim();
    need(answer&&!answer.startsWith('作答中'),label+'：這份問答紀錄還是「作答中」，先請同一位專家收尾（開專家的方法第 5 點）：'+file);
    const counter=/^[ \t]*(?:[-*][ \t]+)?領域\s*[:：]\s*腦殘專家\s*[,，]\s*協答\s*$/m.test(body);
    need(!counter&&!needsGithubPart(desk?'receipt':file,body,created)||counter||hasGithubPart(answer),label+'：這份問答紀錄的回答全文沒有「'+GITHUB_PART+'」段。tech-experts 12/9 起每次上網都要寫這段，沒找到也要寫搜尋詞與差距；請同一位專家補寫這段，不必重問（開專家的方法第 5 點）：'+file);
    need(!overview||body.includes('全案面'),label+'：監督的決定要附監督以全案面問的問答紀錄（提問包「呼叫方與角度」寫監督，全案面）：'+file);
    need(!mentioned||[file,full,path.basename(file)].some(mentioned),label+'：這份問答紀錄沒有出現在研究子代理 '+agent+' 的執行紀錄裡，不是它這次拿到的：'+file);
    return {path:file,createdAt:new Date(created).toISOString(),body,counter,local:Boolean(desk)};
  });
}
// A question the mainline sends the supervisor says whether it asks for a choice between technical approaches, and a
// technical one comes with the experts' records (Jay 2026-12-02「只要碰到要帶決定技術面的問題，他都一定要問專家」):
// jev-spec-entry reached the supervisor as a question whose options the mainline drafted after a test, recommending a
// way around the Jev check, and the failure loop never saw it because nothing had failed. Records made within the day
// before the question count. Returns what the mainline must do first, or null when the question may go on.
const QUESTION_QA_MS=24*3600*1000;
function questionGate(event,now=Date.now(),binding={}){
  if(typeof event.technical!=='boolean')return '提問事件的 LONG_TASK_EVENT 要寫 "technical"：要監督或 Jay 在技術做法之間選擇時寫 true，其他寫 false。';
  if(!event.technical)return null;
  let records=[];
  try{records=qaRecords(Array.isArray(event.qaRecords)?event.qaRecords:[],now-QUESTION_QA_MS,{desk:binding.expertDesk});}catch(error){return error.message;}
  return records.length?null:'技術提問要先問專家：照 tech-experts 的「開專家的方法」問相關領域，請專家回答根因三題（問題最早在哪一步產生、既有機制為什麼給出錯的答案、推薦做法在哪一層修，有沒有繞過或取代既有機制），提問包附現象、錯誤證據、已試過的做法和打算採用的做法，整合回答後把問答紀錄的絕對路徑寫進 LONG_TASK_EVENT 的 "qaRecords" 再送 question。其他不受影響的工作照做。';
}
const named=(records,url)=>{const bare=url.replace(/#.*$/,'').replace(/\/+$/,'');return records.find(record=>record.body.includes(bare));};
// Tech-experts names every answer <date>_<domain>_<subject>. Two answers by the counterexpert still count as one role.
function hasDomainAnswer(records){
  return records.some(record=>{
    if(record.local)return !record.counter;
    const domain=path.basename(record.path).match(/^\d{4}-\d{2}-\d{2}_([^_]+)_/u)?.[1];
    return domain&&domain!=='腦殘專家';
  });
}
function researchCountercheck(input,records){
  const report=input?.countercheck;
  const record=typeof report?.record==='string'&&path.isAbsolute(report.record)&&records.find(row=>realPath(row.path)===realPath(report.record)&&
    (row.local||/_腦殘專家_/.test(path.basename(row.path)))&&
    /^[ \t]*(?:[-*][ \t]+)?領域\s*[:：]\s*腦殘專家\s*[,，]\s*協答\s*$/m.test(row.body));
  need(record&&Array.isArray(report.verifiedPremises)&&report.verifiedPremises.every(text)&&text(report.nextPremise),
    '研究回交要在 qaRecords 附本次腦殘專家協答的紀錄，並填 countercheck:{record,verifiedPremises,nextPremise}。沒有已查實的前提時 verifiedPremises 填 []');
  return {record:record.path,verifiedPremises:report.verifiedPremises.map(value=>value.trim()),nextPremise:report.nextPremise.trim()};
}
// Jay 2026-12-09 2A: a candidate built on a GitHub project the experts marked usable carries it as reuse. The opening
// research already records the license of each reference; failure research had no place for it, so a candidate could
// copy code from a project whose license nobody knew. Code is copied only under a known license; otherwise design only.
// Which projects a candidate relies on, and whether a known license suits this case, are the research agent's reading.
// A license is known when it is written as an SPDX id or expression (MIT, Apache-2.0, MIT OR Apache-2.0). Anything else,
// in any language (無授權、未標示、N/A、NOASSERTION, GitHub's Other), is unknown: listing every way to write "unknown"
// would always miss one.
const REUSE_USE=['direct','design'],NOT_A_LICENSE=/^(?:noassertion|none|other|null|unknown|unlicensed|proprietary|custom|tbd|na)$/i;
function knownLicense(value){
  const words=String(value??'').replace(/[()]/g,' ').trim().split(/\s+/);
  return words.length%2===1&&words.every((word,i)=>i%2?/^(?:AND|OR|WITH)$/.test(word):/^[A-Za-z0-9][A-Za-z0-9.+-]*$/.test(word)&&!NOT_A_LICENSE.test(word));
}
const LICENSE_DIRECT='授權不明或沒有授權只能標 design 借設計，不能直接用它的程式碼；授權要寫 SPDX 代號，例如 MIT、Apache-2.0、BSD-3-Clause';
function reuseProblem(candidate,urls){
  if(candidate?.reuse===undefined)return null;
  if(Array.isArray(candidate.reuse)&&!candidate.reuse.length)return 'reuse 是空的：這個候選方案沒用到 GitHub 專案就把 reuse 拿掉';
  if(!Array.isArray(candidate.reuse))return 'reuse 要是陣列，每項寫 url、ref（版本或 commit）、license、updatedAt（最後更新日）、use（direct 直接用｜design 借設計）';
  for(const item of candidate.reuse){
    if(!(urls.has(item?.url)&&['ref','license','updatedAt'].every(key=>text(item[key]))&&Number.isFinite(Date.parse(item.updatedAt))&&REUSE_USE.includes(item.use)))
      return 'reuse 每項要有 url（要是 sources 列過的）、ref（版本或 commit）、license、updatedAt（日期）、use（direct 或 design）：'+JSON.stringify(item);
    if(item.use==='direct'&&!knownLicense(item.license))return item.url+' 的授權是「'+item.license+'」：'+LICENSE_DIRECT;
  }
  return null;
}
// Jay 2026-12-09 3A: with no applicable domain no expert writes the GitHub part, so the research agent writes the same
// part itself: what it found, each read in its own transcript after a search, or the search terms and the gap. When
// nothing was found, its transcript must show a search that went to GitHub, else the gap was never searched for. A
// research that also has a domain expert's answer is covered by that expert's part.
const GITHUB_USE=['direct','design','reference','unfit'];
function selfGithub(input,trail,records){
  if(!text(input.noApplicableDomain)||hasDomainAnswer(records))return null;
  const g=input.github;
  need(g&&Array.isArray(g.queries)&&g.queries.length&&g.queries.every(text)&&Array.isArray(g.found)&&(g.found.length||text(g.gap)),
    '相關領域皆不適用、研究代理自行查時，要附 github:{queries,found,gap}：queries 寫搜 GitHub 用的搜尋詞，found 列找到的項目；沒找到時 found 寫 []，gap 寫現有做法和題目的差距');
  need(g.found.length||trail.searches.some(search=>/github/i.test(JSON.stringify(search.queries))),
    'github.found 是空的，但研究子代理 '+trail.agent+' 的執行紀錄裡沒有搜 GitHub 的搜尋（搜尋內容要含 github，例如加 site:github.com）：請先搜 GitHub 再寫 gap');
  for(const item of g.found){
    need(/^https:\/\/github\.com\//.test(item?.url)&&['ref','license','updatedAt'].every(key=>text(item[key]))&&Number.isFinite(Date.parse(item.updatedAt))&&GITHUB_USE.includes(item.use)&&trail.seen(item.url),
      'github.found 每項要有 url（github.com 網址，要在研究代理自己搜尋之後的紀錄裡）、ref、license、updatedAt（日期）、use（direct、design、reference 或 unfit）：'+JSON.stringify(item));
    need(item.use!=='direct'||knownLicense(item.license),'github.found 的 '+item.url+' 授權是「'+item.license+'」：'+LICENSE_DIRECT);
  }
  return {queries:g.queries.map(query=>query.trim()),found:g.found,...(text(g.gap)?{gap:g.gap.trim()}:{})};
}
// 關卡二 (Jay 2026-11-23): research lists the direct cause of each failure and their common upstream cause, the excluded
// causes, and (Jay 2026-11-27 decision 50) the development and test/acceptance environment conditions and the packages
// and software involved. Skipping research needs the supervisor (decision 49): on workspace E the mainline itself waived
// the 2nd failure of I07 and of I23, and no research subagent was ever dispatched; I23 was a performance cause, not a typo.
function researchLock(run,work){
  const lanes=require('./lanes.cjs');
  return lanes.withTaskLock(lanes.taskRun(run),'research-write.lock',work);
}
// Early research registers the observed problem before a research agent is dispatched. It belongs to
// the shared task and criterion, so a package, conversation or lane change does not start it again.
function researchEvidence(binding,file){
  const full=text(file)&&path.isAbsolute(file)&&realPath(file);
  need(full&&(binding.allowedRoots||[]).some(root=>full.startsWith(realPath(root)+path.sep))&&fs.statSync(full,{throwIfNoEntry:false})?.isFile(),'研究要附允許路徑內可讀的實測原件');
  return {evidence:full,sha256:crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')};
}
function openResearch(run,binding,input,at=new Date().toISOString()){
  mainlineOnly('登記提早研究');
  return researchLock(run,()=>{
    const criterionId=input?.criterionId,issueId=input?.issueId;
    criteriaFor(run,binding,[criterionId],[],'提早研究');
    need(text(issueId)&&['commit','reproduction','expected','actual','evidence'].every(k=>text(input[k])),'提早研究要寫 issueId、commit、reproduction（重現步驟或案例）、expected、actual、evidence');
    const proof=researchEvidence(binding,input.evidence),history=rows(run),all=tally(history),t=all.get(criterionId);
    const owner=[...all].find(([,state])=>state.research.some(row=>row.issueId===issueId));
    if(owner){
      const primary=owner[0],last=owner[1].research.findLast(row=>row.issueId===issueId);
      const sameProof=history.some(row=>row.issueId===issueId&&row.commit===input.commit&&row.sha256===proof.sha256&&row.expected===input.expected&&row.actual===input.actual&&row.reproduction===input.reproduction);
      if(!sameProof)append(run,[{kind:'research-input',criterionId:primary,relatedCriterion:criterionId,issueId,commit:input.commit,
        reproduction:input.reproduction,expected:input.expected,actual:input.actual,...proof,at}]);
      return {registered:primary,issueId,reused:true,newEvidence:!sameProof,last};
    }
    need(!t||!supervisorTrigger(t)&&!jayTrigger(t),'裁決中：請沿用這條既有研究與裁決');
    const unclosed=t?.research.at(-1);
    need(!unclosed||unclosed.kind==='reset'&&!needsExperiment(t),'同一條已有研究或待核對的小實驗，請續接原問題 '+unclosed?.issueId);
    const row={kind:'research-open',criterionId,issueId,commit:input.commit,reproduction:input.reproduction,
      expected:input.expected,actual:input.actual,...proof,at};
    append(run,[row]);return {registered:criterionId,issueId,reused:false,last:row};
  });
}
function reset(run,binding,mode,input,at=new Date().toISOString()){
  return researchLock(run,()=>recordStudy(run,binding,mode,input,at));
}
function recordStudy(run,binding,mode,input,at){
  if(mode==='research')mainlineOnly('登記研究');
  else{
    try{contract.supervisorOnly(binding);}
    catch{throw Error('「不需研究」要監督核可：執行主線把理由用 question 事件交監督，監督同意後由監督執行 rework.cjs waive（Jay 2026-11-27 決策 49）');}
  }
  const history=rows(run),t=tally(history).get(input?.criterionId);

  const prev=t?.research.at(-1),registeredStudy=t?.resets.at(-1);
  const pending=prev?.kind==='research-round'||prev?.kind==='research-open';
  const failedTrial=experimentFor(t)?.result;
  const revising=mode==='research'&&(text(input?.experimentFailure)||failedTrial?.outcome==='fail')&&prev?.kind==='reset'&&
    prev.mode==='research'&&(prev.failureCount===t.failures.length||failedTrial?.outcome==='fail')&&!supervisorTrigger(t)&&!waitsForJay(t);
  const early=mode==='research'&&pending;
  const requestHash=crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const replay=t?.research.findLast(r=>r.requestHash===requestHash&&r.failureCount===t.failures.length);
  if(mode==='research'&&replay)return {registered:input.criterionId,replayed:true,issueId:replay.issueId,innerRounds:replay.innerRounds,next:nextStep(t),waitsForJay:waitsForJay(t)};
  need(text(input?.criterionId)&&t&&(waitsForStudy(t)||early||revising),'只有等研究的驗收條文能登記（也可先 research-open 登記反證；小實驗失敗附 experimentFailure）：'+(input?.criterionId||'（沒寫 criterionId）')+' 目前 '+(t?.failures.length||0)+' 次'+(t&&studied(t)?'，這次已登記過':''));
  need(mode!=='waived'||binding.workflowVersion!==11||![2,4].includes(t.failures.length),'第 2、4 次品質不合格須直接諮詢一位領域專家');
  need(mode!=='waived'||!pending,'已經登記的產品反證或續問要接續原研究，不能直接免研究');
  const same=early||revising;
  // A failed experiment after the last allowed follow-up goes straight to the existing supervisor exit.
  // There is no further consultation to register, and it must not create a seventh formal rejection.
  if(revising&&prev.requiresExperiment)need(failedTrial?.outcome==='fail','先以 rework.cjs experiment 回交原工作包在指定版本實測失敗的原件');
  if(revising&&failedTrial?.outcome==='fail')input={...input,experimentFailure:failedTrial.actual};
  const issueId=same?(prev.issueId||input.criterionId):input.issueId||input.criterionId+'@'+(t.failures.at(-1)?.at||at);
  need(!same||!input.issueId||input.issueId===issueId,'同一問題的追加研究要沿用 issueId '+issueId);
  const covered=t.failures.slice(revising||prev?.kind==='research-round'?prev.failureCount:registeredStudy?.after||0);
  const causes=input.directCauses;
  need(Array.isArray(causes)&&causes.length>=covered.length&&(causes.length||same)&&causes.every(text),'directCauses 要逐次列出上次研究之後這 '+covered.length+' 次不合格的直接原因（每次一句）');
  if(mode==='research'&&input.issueId){
    const owner=[...tally(history)].find(([,state])=>state.research.some(r=>r.issueId===input.issueId));
    need(!owner||owner[0]===input.criterionId,'沿用同一問題的主責條文 '+owner?.[0]+' 與既有研究帳');
  }
  const row={kind:'reset',criterionId:input.criterionId,mode,cycle:t.resets.length+1,failureCount:t.failures.length,failures:covered.map(f=>({source:f.source,packageId:f.packageId||null,at:f.at})),
    directCauses:causes.map(c=>c.trim()),at};
  if(mode==='research'){
    need(text(input.commonCause),'commonCause 要寫各次失敗共同的上游原因');
    const single=[2,4].includes(t.failures.length)&&binding.workflowVersion===11;
    const rounds=same&&prev.kind!=='research-open'?(prev.innerRounds||0)+1:0;
    need(rounds<=INNER_ROUNDS&&(input.innerRounds===undefined||input.innerRounds===rounds),'同一問題依已收問答自動累計，目前 '+rounds+' 輪，最多再問 '+INNER_ROUNDS+' 輪；不能跳輪或歸零');
    const more=input.followup,exhausted=input.exhausted;
    need(!(more&&exhausted),'有新證可取與無新證可取不能同時登記');
    const seeking=Boolean(more||exhausted);
    need(!more||['question','previousFinding','nextEvidence'].every(k=>text(more[k])),'續問 followup 要寫未解問題 question、上輪查實結果 previousFinding、下一輪可取得的新證 nextEvidence');
    need(!exhausted||text(exhausted.whyNoExperiment)&&text(exhausted.whyNoEvidence),'提早升監督要列出為什麼無法試做 whyNoExperiment 及無新證可取 whyNoEvidence');
    const escalate=Boolean(exhausted)||seeking&&rounds===INNER_ROUNDS;
    const continuing=seeking&&!escalate;
    need(['environment','software','researchAgent'].every(k=>text(input[k]))&&(seeking||text(input.workPackage))&&
      Array.isArray(input.sources)&&(seeking||input.sources.length)&&input.sources.every(x=>/^https?:\/\//.test(x?.url)),
      '研究登記要有 environment、software、researchAgent、sources、qaRecords、candidates（完整諮詢另附 countercheck）；要試做時附 workPackage');
    if(continuing&&same&&prev.followup)
      need(['question','previousFinding','nextEvidence'].some(k=>prev.followup[k]!==more[k])||text(input.experimentFailure),
        '與上一輪相同的疑問、查實結果和取證路徑沒有新訊息；沿用原待辦，無法試做且無新證可取時填 exhausted');
    const sinceAt=Math.max(Date.parse(covered.at(-1)?.at)||0,same?Date.parse(prev.at)||0:0);
    const trail=researchTrail(binding,input.researchAgent.trim(),sinceAt);
    const records=qaRecords(input.qaRecords??[],sinceAt,{mentioned:trail.mentioned,agent:trail.agent,desk:binding.expertDesk});
    need(records.length||trail.searches.length,'研究子代理 '+trail.agent+' 在 '+new Date(sinceAt).toISOString()+' 之後沒有專家問答紀錄（qaRecords），自己的執行紀錄也沒有網路搜尋：研究先照 tech-experts 的「開專家的方法」問專家，問題不屬相關領域才自己上網搜尋。請派研究子代理照這個順序重做');
    const sources=input.sources.map(x=>{const record=named(records,x.url);return {url:x.url,seenAt:record?record.createdAt:trail.seen(x.url),...(record?{qaRecord:record.path}:{})};});
    const unseen=sources.filter(x=>!x.seenAt).map(x=>x.url);
    need(!unseen.length,'這些來源沒有出現在問答紀錄裡，也不在研究子代理 '+trail.agent+' 搜尋之後的執行紀錄裡：'+unseen.join('、')+'。來源要是專家或研究子代理查到、讀到的網址');
    const urls=new Set(sources.map(x=>x.url)),candidates=Array.isArray(input.candidates)?input.candidates:[];
    need(candidates.length||seeking,'candidates 要列研究找到的候選方案；無法試做時寫 followup 或 exhausted');
    need(candidates.every(c=>['approach','conditions','risks'].every(k=>text(c?.[k]))&&Array.isArray(c.sources)&&c.sources.length&&c.sources.every(url=>urls.has(url))),
      '每個候選方案要寫 approach（做法）、conditions（適用條件）、risks（風險），sources 列它依據的外部網址（至少一個，要是 sources 列過的）');
    const reuse=candidates.map(c=>reuseProblem(c,urls)).find(Boolean);
    need(!reuse,reuse);
    const chosen=candidates.find(c=>c.approach===input.selected);
    const closed=directions(t);
    if(closed.changeRequired)row.directionReminder='同一方向結果相同，下一輪換類或補新證據；不增加退件次數';
    if(chosen&&closed.list.some(r=>r.approach===chosen.approach)){
      row.reopen=input.reopen||{};
      if(!text(row.reopen.newEvidence)||!text(row.reopen.reason))row.directionReminder='改換方向或補重開理由與新證據，實驗與原計次照常';
    }
    need(seeking||chosen&&text(input.selectionReason),'selected 照抄選定候選方案的 approach，selectionReason 寫為什麼選它');
    need(seeking||registered(run,binding,input.workPackage),'workPackage '+input.workPackage+' 還沒登記在派工表');
    if(binding.workflowVersion===11){
      if(single||!input.noApplicableDomain)row.consultation=consult.validate(input,records,single?'single':'full',binding);
      need(seeking||text(input.passCondition),'寫明小實驗通過條件');
      if(!seeking)row.passCondition=input.passCondition;
    }
    const countercheck=single?undefined:researchCountercheck(input,records);
    need(single||hasDomainAnswer(records)||text(input.noApplicableDomain)&&trail.searches.length,
      '研究要附適用領域的專家問答，或寫 noApplicableDomain 並由研究代理自行上網實查');
    const github=selfGithub(input,trail,records);
    if(continuing)row.kind='research-round';
    if(same&&prev.qaRecords)need(!prev.qaRecords.some(old=>records.some(record=>realPath(record.path)===realPath(old.path))),'追加輪次要附本輪重新取得的問答紀錄；同一份回執不得計入兩輪');
    Object.assign(row,{requestHash,issueId,requiresExperiment:!seeking,...(text(input.noApplicableDomain)?{noApplicableDomain:input.noApplicableDomain}:{}),...(github?{github}:{}),...(more?{followup:more}:{}),...(exhausted?{exhausted}:{}),escalate,commonCause:input.commonCause.trim(),excluded:binding.workflowVersion===11?closed.list:input.excluded||closed.list,environment:input.environment.trim(),software:input.software.trim(),countercheck,
      researchAgent:trail.agent,searches:trail.searches,qaRecords:records.map(({path:file,createdAt})=>({path:file,createdAt})),sources,candidates,
      innerRounds:rounds,...(revising?{experimentFailure:input.experimentFailure.trim()}:{}),
      ...(chosen&&text(input.selectionReason)?{selected:chosen.approach,selectionReason:input.selectionReason.trim(),solution:chosen.approach}:{}),
      ...(escalate?{solution:'轉問監督：'+(exhausted?.whyNoEvidence||more.question)}:{}),
      ...(seeking?{}:{workPackage:input.workPackage,workPackageLane:require('./lanes.cjs').laneOf(run)?.id||'main'})});
  }else{
    need(text(input.reason),'不需研究要寫 reason：為什麼這兩次不合格不必上網研究（只限錯字、設定值這類不涉及技術判斷的小修，或補做實測就能佐證）');
    row.reason=input.reason.trim();row.by='supervisor';
    if(text(input.commonCause))row.commonCause=input.commonCause.trim();
  }
  // V4 with several lanes: a registration that ends the criterion's wait for study closes its shared review, so each
  // relevant lane's ruling is recorded first (R5L-2 waive, R5L-4 research). A research round keeps the wait and the review.
  if(!waitsForStudy(tally([...history,row]).get(row.criterionId)))
    require('./lane-coordination.cjs').release(run,binding,row.criterionId,'acceptance_rework',mode==='research'?'executor':'supervisor');
  append(run,[row]);
  const after=tally(rows(run)).get(row.criterionId);
  return {registered:row.criterionId,mode,directions:directions(after),directionReminder:row.directionReminder,...(mode==='research'?{issueId:row.issueId,innerRounds:row.innerRounds,waitingForMore:row.kind==='research-round',waitsForSupervisor:supervisorTrigger(after)}:{}),cycle:row.cycle,failures:row.failureCount,next:nextStep(after),waitsForJay:waitsForJay(after)};
}
// The dispatched worker fixes the experiment's version before running it. Read its receipt and
// hash the underlying observations. The model judges what those observations establish.
function experiment(run,binding,input,at=new Date().toISOString()){
  mainlineOnly('登記驗證小實驗');
  return researchLock(run,()=>{
    const receipt=researchEvidence(binding,input?.receipt),record=read(receipt.evidence);
    const state=tally(rows(run)).get(record.criterionId);
    const replay=state?.experiments.find(r=>r.receipt.sha256===receipt.sha256);
    if(replay)return {replayed:true,result:replay,next:nextStep(state)};
    const trial=experimentFor(state);
    need(trial&&record.issueId===trial.study.issueId&&record.workPackage===trial.study.workPackage,'小實驗的 issueId、criterionId 與 workPackage 要符合本輪研究派工');
    need(!trial.result,'這輪小實驗已收件，舊回報不能取代原判定');
    const lane=require('./lanes.cjs').laneOf(run)?.id||'main';
    need(!trial.study.workPackageLane||trial.study.workPackageLane===lane,'小實驗回執由派工該包的原線登記：'+trial.study.workPackageLane);
    const dispatch=read(path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json'));
    const assigned=entries(dispatch).find(({list,item})=>list==='inFlight'&&item.id===record.workPackage)?.item;
    need(assigned?.researchStep==='experiment'&&text(assigned.handle)&&assigned.handle!=='main'&&
      !assigned.handle.startsWith('resource:')&&assigned.handle===record.handle&&text(assigned.commit)&&assigned.commit===record.commit,
      '小實驗要由已派出的子代理在指定的 commit 實跑，回執 handle 與 commit 必須和在途派工一致');
    need(contract.exactTime(record.ranAt)!==null&&contract.notLater(contract.exactTime(record.ranAt))&&Date.parse(record.ranAt)>=Date.parse(trial.study.at),
      '小實驗 ranAt 要是本輪研究交件後的實跑時間');
    need(['pass','fail'].includes(record.outcome)&&text(record.expected)&&text(record.actual),'小實驗回執要有 outcome（pass/fail）、expected、actual');
    if(trial.study.passCondition)need(record.expected===trial.study.passCondition,'小實驗須照已登記的通過條件驗證');
    const artifact=researchEvidence(binding,record.evidence);
    need(artifact.sha256===record.sha256&&artifact.evidence!==receipt.evidence,'小實驗原件不存在、已更動或指回回執');
    const result={kind:'research-experiment',criterionId:record.criterionId,issueId:record.issueId,studyAt:trial.study.at,workPackage:record.workPackage,
      handle:record.handle,commit:record.commit,ranAt:record.ranAt,outcome:record.outcome,expected:record.expected,actual:record.actual,receipt,artifact,at};
    const events=[result];
    if(result.outcome==='fail'&&trial.study.innerRounds===INNER_ROUNDS)
      events.push({...trial.study,at,escalate:true,requiresExperiment:false,experimentFailure:result.actual,experimentEvidence:artifact,
        solution:'最後一次研究的小實驗未通過，交監督：'+result.actual});
    append(run,events);
    const updated=tally(rows(run)).get(record.criterionId);
    return {result,waitsForSupervisor:supervisorTrigger(updated),next:nextStep(updated)};
  });
}
function reuseResearch(run,binding,input,at=new Date().toISOString()){
  mainlineOnly('沿用研究');
  return researchLock(run,()=>{
    const t=tally(rows(run)).get(input?.criterionId);
    need(!(binding.workflowVersion===11&&[2,4].includes(t?.failures.length)),'正式第 2、4 次須問一位領域專家，不沿用舊研究');
    const previous=t?.research.findLast(row=>row.issueId===input.issueId&&row.kind==='reset'&&row.selected&&!row.escalate);
    need(previous&&text(input.applicability)&&registered(run,binding,input.workPackage),'沿用研究須有同一條文已完成的方案、適用理由及已登記的後續工作包');
    const proof=researchEvidence(binding,input.evidence);
    const last=t.resets.at(-1);
    if(last?.reusedStudy&&last.after===t.failures.length&&last.issueId===input.issueId&&last.sha256===proof.sha256)return {registered:input.criterionId,replayed:true,next:nextStep(t)};
    need(waitsForStudy(t)&&t.research.at(-1)===previous&&experimentFor(t)?.result?.outcome!=='fail','須在正式研究點核對已有研究，不能跳過尚待解決的新反證、待決或正在進行的研究');
    const covered=t.failures.slice(last?.after||0);
    need(Array.isArray(input.directCauses)&&input.directCauses.length===covered.length&&input.directCauses.every(text),'沿用研究仍要逐次列出新失敗的直接原因');
    // Reusing a study ends the wait for study as registering one does (R5L-4).
    require('./lane-coordination.cjs').release(run,binding,input.criterionId,'acceptance_rework','executor');
    append(run,[{...previous,kind:'reset',requiresExperiment:true,reusedStudy:previous.reusedStudy||previous.at,applicability:input.applicability,...proof,at,
      cycle:t.resets.length+1,failureCount:t.failures.length,failures:covered.map(f=>({source:f.source,packageId:f.packageId||null,at:f.at})),
      directCauses:input.directCauses,workPackage:input.workPackage,workPackageLane:require('./lanes.cjs').laneOf(run)?.id||'main'}]);
    return {registered:input.criterionId,issueId:input.issueId,next:nextStep(tally(rows(run)).get(input.criterionId))};
  });
}
// Jay's ruling after the 6th failure and its study (decision 33): his words are registered and the count starts again.
function resume(run,binding,input,at=new Date().toISOString()){
  mainlineOnly('登記 Jay 的裁決');
  const t=tally(rows(run)).get(input?.criterionId),trigger=t&&jayTrigger(t);
  need(text(input?.criterionId)&&trigger,'只有等 Jay 的驗收條文能登記裁決（第 '+JAY_AT+' 次不合格且研究已登記，或監督決定後又連續 '+EXTERNAL_LIMIT+' 次非子代理責任）：'+(input?.criterionId||'（沒寫 criterionId）')+' 目前 '+(t?.failures.length||0)+' 次');
  need(text(input.ruling),'ruling 要照錄 Jay 的裁決原話');
  const row={kind:'resume',criterionId:input.criterionId,trigger,failures:t.failures.length,ruling:input.ruling.trim(),...(text(input.pendingKey)?{pendingKey:input.pendingKey.trim()}:{}),at};
  append(run,[row]);
  return {resumed:row.criterionId,trigger,failures:trigger==='external'?t.failures.length:0};
}
// The supervisor reviews the whole case. Reserved decisions still need Jay's own words.
function decide(run,binding,input,at=new Date().toISOString()){
  try{contract.supervisorOnly(binding);}catch{throw Error('監督的決定只能由監督登記：執行主線把這條的交付、退件理由、研究與問答紀錄交監督，等監督用 rework.cjs decide 登記');}
  const t=tally(rows(run)).get(input?.criterionId),trigger=t&&supervisorTrigger(t);
  need(text(input?.criterionId)&&trigger,'只有等監督的驗收條文能登記決定（'+['fifth','no_confidence','external'].map(key=>TRIGGERS[key]).join('、')+'）：'+(input?.criterionId||'（沒寫 criterionId）')+' 目前不在等監督');
  need(text(input.decision),'decision 寫監督的決定：照哪個做法重派、換什麼路線或調整什麼');
  const byJay=text(input.ruling);
  const since=Date.parse(trigger==='fifth'?t.failures[SUPERVISOR_AT-1].at:trigger==='no_confidence'?t.resets.at(-1).at:t.external.at(-1).at)||0;
  const records=qaRecords(input.qaRecords??[],since,{overview:true,desk:binding.expertDesk});
  need(records.length||byJay,'qaRecords 寫監督這次以全案面問專家的問答紀錄路徑（提問附最初需求文件與商業目的、功能需求、相關契約條文、環境表、已試過的方案與失敗證據、執行那一輪的問答紀錄）');
  if(binding.workflowVersion===11&&(trigger==='fifth'||!byJay))consult.validate(input,records,'full',binding);
  // V4 with several lanes: each relevant lane's ruling is recorded before the shared hold lifts (R5L-2).
  require('./lane-coordination.cjs').release(run,binding,input.criterionId,'acceptance_supervisor');
  const row={kind:'decide',criterionId:input.criterionId,trigger,consultation:input.consultation,decision:input.decision.trim(),
    qaRecords:records.map(({path:file,createdAt})=>({path:file,createdAt})),failures:t.failures.length,
    ...(text(input.ruling)?{ruling:input.ruling.trim()}:{}),...(text(input.pendingKey)?{pendingKey:input.pendingKey.trim()}:{}),at};
  append(run,[row]);
  return {decided:row.criterionId,trigger,next:nextStep(tally(rows(run)).get(row.criterionId))};
}
// The criteria waiting for Jay (the 6th failure studied), once per ruling round. The supervisor is woken to read the six
// deliveries, the rejections and the studies and to put one question to Jay in the pending ledger (decision 34); Veda's
// summaries at 07:00, 13:00 and 19:00 carry it, and the watcher tells Veda's background thread once the whole task stalls.
const keyOf=(id,round)=>{const slug=String(id).replace(/[^A-Za-z0-9_-]+/g,'_').slice(0,32);
  return 'rework-'+(slug===id?slug:slug+'-'+crypto.createHash('sha256').update(String(id)).digest('hex').slice(0,6))+'-r'+round;};
function alerts(run,binding){
  const out=[];
  let criteria=[];try{criteria=contract.effective(run,binding).criteria;}catch{}
  for(const [criterionId,t] of tally(rows(run))){
    const trigger=jayTrigger(t);
    if(!trigger)continue;
    out.push({key:keyOf(criterionId,t.resumes.length+1)+(trigger==='external'?'-x':''),criterionId,trigger,situation:TRIGGERS[trigger],round:t.resumes.length+1,total:t.all.length,failures:t.failures.length,
      requirement:criteria.find(c=>c.id===criterionId)?.requirement||null,causes:t.resets.flatMap(x=>x.directCauses||[]),
      common:t.resets.map(x=>x.commonCause).filter(Boolean),studies:t.resets.map(x=>x.mode==='research'?x.solution:'不需研究：'+x.reason),
      decisions:t.decisions.map(d=>TRIGGERS[d.trigger]+'：'+d.decision),external:t.external.map(x=>x.reason),
      at:(trigger==='external'?t.external.at(-1):t.resets.at(-1)).at});
  }
  return out;
}
function describe(alert,title){
  return ['任務：'+(title||'（監督對話）'),'驗收條文：'+alert.criterionId+(alert.requirement?'（'+alert.requirement+'）':''),
    '交 Jay 的原因：'+(alert.situation||TRIGGERS.sixth)+(alert.trigger==='external'?'（監督已決定過）':''),
    '這一輪累計不合格 '+alert.failures+' 次（全部 '+alert.total+' 次），研究 '+alert.studies.length+' 次。',
    '各次直接原因：'+alert.causes.join('；'),'共同上游原因：'+(alert.common.join('；')||'（未寫）'),'各次研究結論：'+alert.studies.join('；'),
    ...(alert.decisions?.length?['監督的決定：'+alert.decisions.join('；')]:[]),...(alert.external?.length?['連續的非子代理責任：'+alert.external.join('；')]:[])].join('\n');
}
// Raised by Claude's watcher, which has no supervisor turn to wake: the question goes to the pending ledger as it is.
function raiseAlerts(run,binding,{title}={}){
  const pending=require('./pending-decisions.cjs'),ledger=pending.load(run),known=new Set(ledger.items.map(item=>item.key));
  const fresh=alerts(run,binding).filter(a=>!known.has(a.key));
  if(!fresh.length)return [];
  pending.apply(run,{raise:fresh.map(a=>({key:a.key,kind:'rework_decision',ask:'情境：同一驗收條文 '+a.criterionId+'：'+a.situation+(a.trigger==='external'?'（監督已決定過）':'')+'。\n現況：這條停止派工與送驗，其他工作照常。\n'+describe(a,title),
    recommend:a.trigger==='external'?'先排除外部原因（工具、權限、環境），再照原決定重派':'依研究結論決定方向：改做法、調整條文或暫緩這條',
    why:a.trigger==='external'?'Jay 2026-11-30 定案（第 22 題 A）：監督決定後又連續 2 次非子代理責任，交 Jay 裁決':'Jay 2026-11-26 定案：第 6 次不合格研究完成後由 Jay 裁決接下來怎麼做',
    options:a.trigger==='external'?['排除外部原因後照原決定重派','我要調整方向（請寫明）']:['照研究結論再做一輪','我要調整方向（請寫明）']}))},{binding});
  return fresh.map(a=>a.key);
}
module.exports={noteDirection,directions,needsExperiment,openingResearch,openingIntake,LIMIT,STUDY_AT,SUPERVISOR_AT,JAY_AT,EXTERNAL_LIMIT,INNER_ROUNDS,QA_ROOT,TRIGGERS,rows,tally,held,jayTrigger,supervisorTrigger,nextStep,status,caller,mainlineOnly,verdictRows,formalFailure,coverage,scope,rulingRegistration,rulingRows,recordRuling,dispatchCheck,qaRecords,questionGate,reset,resume,decide,alerts,describe,raiseAlerts,keyOf};
// Opening research (Jay 2026-11-28「監督任務今天如果被觸發了時候，他第一件事情應該是要先去看給他的這個計畫內容，有沒有先做外部
// 開源 GitHub 或是一些技術文件 ... 的引用」, then「大部分的狀況我應該在事前就會先做完 ... 如果有疏漏的話，就是進到監督任務後他
// 再做一次 ... 如果裡面已經有做過的話，那他就是再做一次驗證」). Before a new run exists the supervisor's own research subagent
// checks the requirement documents' outside references and the environment they need, or finds them when the documents
// have none. Its transcript is read the same way as a rework study: it searched, and every reference appears after the
// search. A continued run keeps its first run's opening research; a run under the system temp directory is a test, and
// there the record is checked only when it is given.
// An opening record may be left out only by a run continued from another (it keeps that run's) or a test run made under
// the temporary folder, as notify.cjs temporary() recognizes it (the run folder does not exist yet: it resolves the
// nearest existing parent, and macOS /var is /private/var).
function openingOptional(run,inherited){
  return inherited||Boolean(process.env.NODE_TEST_CONTEXT)&&require('./notify.cjs').temporary(path.dirname(run));
}
function openingResearch(run,conversation,input,{inherited=false}={}){
  if(input===undefined&&openingOptional(run,inherited))return null;
  need(input&&typeof input==='object','priorArt is required: the opening research of outside references and the environment, done by a research subagent of this supervisor (see SKILL「開案五項與環境」)');
  need(typeof input.documented==='boolean','priorArt.documented 寫需求文件原本有沒有外部參考與環境評估（true＝已有、這次驗證；false＝沒有或有缺、這次補做）');
  need(text(input.researchAgent),'priorArt.researchAgent 寫監督派出的研究子代理代號');
  need(text(input.environment),'priorArt.environment 寫環境評估的結論：每條驗收條文要在哪一層環境驗，需要的服務、硬體、資料與套件版本，寫進環境表（ENV- 條文）');
  const references=Array.isArray(input.references)?input.references:[];
  need(references.length||text(input.notFound),'priorArt.references 列可沿用的開源專案、套件或技術文件；真的沒有可沿用的，寫 notFound 說明查了哪些地方');
  need(references.every(item=>/^https?:\/\//.test(item?.url)&&['license','maintenance','fit'].every(key=>text(item[key]))),
    '每項參考要有 url、license（授權，商用產品要能用）、maintenance（維護狀況與評分）、fit（要改什麼才合用，或為什麼不合用）');
  const trail=researchTrail({...conversation,role:'supervisor'},input.researchAgent.trim(),0);
  // The experts answer first (Jay 2026-11-30 D27): their records stand for the search; a subagent that searched itself still counts.
  const records=qaRecords(input.qaRecords??[],0,{mentioned:trail.mentioned,agent:trail.agent,label:'priorArt.qaRecords',desk:conversation.expertDesk});
  need(records.length||trail.searches.length,'研究子代理 '+trail.agent+' 沒有專家問答紀錄（priorArt.qaRecords），執行紀錄也沒有網路搜尋：開案研究先照 tech-experts 的「開專家的方法」問專家，問題不屬相關領域才自己上網搜尋，再回來對照需求文件');
  const seen=references.map(item=>{const record=named(records,item.url);return {...item,seenAt:record?record.createdAt:trail.seen(item.url),...(record?{qaRecord:record.path}:{})};});
  const unseen=seen.filter(item=>!item.seenAt).map(item=>item.url);
  need(!unseen.length,'這些參考沒有出現在問答紀錄裡，也不在研究子代理 '+trail.agent+' 搜尋之後的執行紀錄裡：'+unseen.join('、'));
  if(conversation.expertDesk&&!input.noApplicableDomain)consult.validate(input,records,'full',conversation);
  const countercheck=researchCountercheck(input,records);
  need(hasDomainAnswer(records)||text(input.noApplicableDomain)&&trail.searches.length,'開案研究要附相關領域專家的完成紀錄；相關領域皆不適用時，寫 noApplicableDomain 並由研究代理上網實查');
  const github=selfGithub(input,trail,records);
  const components=input.components,urls=new Set(references.map(item=>item.url));
  need(Array.isArray(components)&&(components.length||text(input.noComponents)),'priorArt.components 逐一列主要元件；無主要元件時附 noComponents 理由');
  const names=new Set();
  for(const c of components){
    need(text(c?.name)&&!names.has(c.name.trim())&&['adopt','adapt','build'].includes(c.choice)&&text(c.reason),
      '每個主要元件要有唯一 name、choice（adopt 採用、adapt 改造、build 自建）及 reason');
    names.add(c.name.trim());
    need(Array.isArray(c.references)&&c.references.every(url=>urls.has(url))&&(c.references.length||c.choice==='build'&&text(input.notFound)),'元件選型要引用已查核的 references 網址；無現成選項的自建要寫 notFound');
    need(c.choice!=='build'||text(c.gap),'自建元件要寫 gap，說明現成方案哪裡不符合目的、安全或效率');
  }
  const reviewed=contract.exactTime(input.reviewedAt);
  need(text(input.assessment)&&contract.notLater(reviewed)&&records.every(record=>Date.parse(record.createdAt)<=reviewed),'監督讀完本次研究及專家回答後，寫 assessment（依目的、安全、效率判讀）及 reviewedAt（含時區）');
  return {components,...(conversation.expertDesk?{consultation:input.consultation}:{}),noComponents:input.noComponents,noApplicableDomain:input.noApplicableDomain,...(github?{github}:{}),assessment:input.assessment,reviewedAt:input.reviewedAt,documented:input.documented,researchAgent:trail.agent,searches:trail.searches,qaRecords:records.map(({path:file,createdAt})=>({path:file,createdAt})),references:seen,environment:input.environment.trim(),countercheck,
    ...(text(input.notFound)?{notFound:input.notFound.trim()}:{}),at:new Date().toISOString()};
}
// The opening interview (Jay 2026-12-02 9A, 11A; the decision tree and its rounds adapted from Matt Pocock's grilling,
// MIT). Before, the opening only checked that the five items were written, so a requirement written but never thought
// through reached the run: Julie v1.7.0's spec asked for the Jev check and Jev blocked the spec's own change sentences.
// Every branch of the tree says how it was settled. The two roots, the business purpose and the functional need, are
// Jay's: only his words in a source or his answer settle them; the supervisor cannot delegate them and research cannot
// rewrite them (「這兩點如果都可以被研究跟被追問，那基準到底是什麼？」). The run opens only once Jay confirmed the
// shared understanding.
const INTAKE_ROOTS={business:'商業目的',need:'功能需求目的'};
const TEXT_SOURCE=/\.(md|markdown|txt|json|ya?ml|csv|html?)$/i;
function openingIntake(run,input,{inherited=false,priorArt=null,binding=null}={}){
  if(input===undefined&&openingOptional(run,inherited))return null;
  need(input&&typeof input==='object'&&Array.isArray(input.branches),'intake is required: the opening decision tree, every branch settled and Jay\'s confirmation (see references/intake.md)');
  const ids=new Set();
  const branches=input.branches.map(branch=>{
    need(branch&&/^[\w-]+$/.test(branch.id||'')&&!ids.has(branch.id),'決策樹每個分支要有唯一的 id（英數字、底線或連字號）：'+JSON.stringify(branch?.id));ids.add(branch.id);
    const name='分支 '+branch.id;
    need(text(branch.question)&&text(branch.answer),name+' 要寫 question（要決定什麼）與 answer（定下來的內容）');
    need(branch.dependsOn===undefined||Array.isArray(branch.dependsOn),name+' 的 dependsOn 要是分支 id 陣列');
    need(['source','jay','expert','supervisor'].includes(branch.settledBy),name+' 還沒定：settledBy 寫 source（來源文件）、jay（Jay 的回答）、expert（專家問答紀錄）或 supervisor（監督代決）');
    need(!INTAKE_ROOTS[branch.id]||['source','jay'].includes(branch.settledBy),INTAKE_ROOTS[branch.id]+'是樹根，只能用來源文件裡 Jay 的原文（source）或 Jay 的回答（jay）定；監督不能代決，研究不能改寫，做不到時把事實交 Jay 決定');
    const out={id:branch.id,question:branch.question.trim(),answer:branch.answer.trim(),dependsOn:[...(branch.dependsOn||[])],settledBy:branch.settledBy};
    if(branch.settledBy==='source'){
      need(typeof branch.source==='string'&&path.isAbsolute(branch.source)&&fs.statSync(branch.source,{throwIfNoEntry:false})?.isFile()&&text(branch.quote),name+' 用來源文件定：寫 source（來源文件絕對路徑）與 quote（原文）');
      // A quote from a text source is found with spaces and line breaks ignored on both sides, and it stands only where
      // the source's words break, so a quote cut inside a run of characters cannot reverse what he wrote. A JSON source
      // is read as the words its strings hold, and as written only when the quote is nowhere in them (contract-state
      // findInSource).
      const found=TEXT_SOURCE.test(branch.source)?contract.findInSource(branch.source,branch.quote):'';
      need(found!=='absent',name+' 的 quote 不在來源文件裡：'+branch.source);
      need(found!=='cut',name+' 的 quote 頭或尾落在字中間，可能把原意截反。請引用到標點、空白處或整句：'+branch.source);
      Object.assign(out,{source:branch.source,quote:branch.quote.trim()});
    }else if(branch.settledBy==='jay'){
      need(text(branch.quote)&&!Number.isNaN(Date.parse(branch.at||'')),name+' 用 Jay 的回答定：寫 quote（原話）與 at（時間）');
      Object.assign(out,{quote:branch.quote.trim(),at:branch.at});
    }else if(branch.settledBy==='expert'){
      out.qaRecords=qaRecords(branch.qaRecords??[],0,{desk:binding?.expertDesk,label:name+' 的 qaRecords'}).map(record=>record.path);
      need(out.qaRecords.length,name+' 用專家定：qaRecords 寫問答紀錄的絕對路徑');
    }else{
      need(text(branch.basis)&&text(branch.revert)&&typeof branch.technical==='boolean',name+' 由監督代決：寫 basis（契約條文或代決原則）、revert（怎麼改回）與 technical（是不是在技術做法之間選擇）');
      Object.assign(out,{basis:branch.basis.trim(),revert:branch.revert.trim(),technical:branch.technical});
      if(branch.technical){
        out.qaRecords=qaRecords(branch.qaRecords??[],0,{desk:binding?.expertDesk,label:name+' 的 qaRecords'}).map(record=>record.path);
        need(out.qaRecords.length,name+' 是技術做法的選擇：先問專家，qaRecords 寫問答紀錄的絕對路徑');
      }
    }
    return out;
  });
  for(const [id,label] of Object.entries(INTAKE_ROOTS))need(ids.has(id),'決策樹要有樹根 '+id+'（'+label+'）');
  // How many lanes may run at once (Jay 2026-12-02 2A): the supervisor works it out from the segments' dependencies and
  // recommends a number, and Jay settles it, because every lane is one more mainline on the top model.
  const lanes=branches.find(branch=>branch.id==='lanes');
  need(Number.isInteger(input.lanes)&&input.lanes>=1&&lanes&&['source','jay'].includes(lanes.settledBy),
    'intake.lanes 寫 Jay 確認的並行線數（含整合線，至少 1），決策樹要有分支 lanes，用 Jay 的原文（source）或回答（jay）定');
  for(const branch of branches)for(const dep of branch.dependsOn)need(ids.has(dep)&&dep!==branch.id,'分支 '+branch.id+' 依賴不存在的分支：'+dep);
  const deps=new Map(branches.map(branch=>[branch.id,branch.dependsOn])),done=new Set(),visiting=new Set();
  const visit=id=>{if(done.has(id))return;need(!visiting.has(id),'決策樹的依賴形成循環：'+id);visiting.add(id);deps.get(id).forEach(visit);visiting.delete(id);done.add(id);};
  branches.forEach(branch=>visit(branch.id));
  need(text(input.confirmed?.quote)&&!Number.isNaN(Date.parse(input.confirmed?.at||'')),'intake.confirmed 寫 Jay 確認雙方理解一致的原話（quote）與時間（at）：樹走完、Jay 確認後才寫契約');
  if(priorArt)need(contract.notLater(contract.exactTime(input.confirmed.at))&&contract.exactTime(input.confirmed.at)>=contract.exactTime(priorArt.reviewedAt),'先完成開案研究及監督判讀，再由 Jay 確認理解一致後鎖契約');
  const confirmed={quote:input.confirmed.quote.trim(),at:input.confirmed.at};
  if(binding){
    const {openingConfirmation}=require('./acceptance-protocol.cjs');
    confirmed.proof=openingConfirmation(binding,input.confirmed,priorArt?contract.exactTime(priorArt.reviewedAt):0);
    confirmed.at=confirmed.proof.at;
    for(const [index,branch] of branches.entries())if(branch.settledBy==='jay'){
      branch.proof=openingConfirmation(binding,input.branches[index]);branch.at=branch.proof.at;
      need(Date.parse(branch.at)<=Date.parse(confirmed.at),'開案問題的回答不能晚於最終確認：'+branch.id);
    }
  }
  return {branches,lanes:input.lanes,confirmed,at:new Date().toISOString()};
}
if(require.main===module){
  const [command,run,inputFile]=process.argv.slice(2);
  try{
    need(['status','direction','research-open','research-reuse','experiment','research','waive','resume','decide'].includes(command)&&path.isAbsolute(run||'')&&(command==='status'||path.isAbsolute(inputFile||'')),
      'Usage: rework.cjs status ABSOLUTE_RUN | direction/research-open/research-reuse/experiment ABSOLUTE_RUN ABSOLUTE_INPUT_JSON | research ABSOLUTE_RUN ABSOLUTE_INPUT_JSON | waive ABSOLUTE_RUN ABSOLUTE_INPUT_JSON | resume ABSOLUTE_RUN ABSOLUTE_INPUT_JSON | decide ABSOLUTE_RUN ABSOLUTE_INPUT_JSON');
    const binding=read(path.join(run,'binding.json'));
    console.log(JSON.stringify(command==='status'?status(run):command==='direction'?noteDirection(run,read(inputFile)):command==='experiment'?experiment(run,binding,read(inputFile)):command==='research-open'?openResearch(run,binding,read(inputFile)):command==='research-reuse'?reuseResearch(run,binding,read(inputFile)):command==='resume'?resume(run,binding,read(inputFile)):command==='decide'?decide(run,binding,read(inputFile)):reset(run,binding,command==='research'?'research':'waived',read(inputFile)),null,2));
  }catch(error){console.error(error.message);process.exitCode=1;}
}
