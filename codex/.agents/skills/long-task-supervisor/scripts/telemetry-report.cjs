// Projection of retained facts only. No clock polling, model calls or workflow decisions.
// Each duration is a union of half-open intervals. Counters for different ledgers,
// packages, stages and versions are separate views, never additive estimates.
'use strict';
const {encode,sha}=require('./telemetry-store.cjs'),{modelName,recordable}=require('./telemetry-usage.cjs');
const key=(...v)=>JSON.stringify(v), pkgKey=e=>key(e.lane,e.pkg), iso=t=>new Date(t).toISOString();
const usageKinds={native_usage:'native',service_usage:'service',tool_return:'tool'};
const stages=['dispatchWait','launchWait','execution','external','resource','idle','unknownWait','handoffWait','reviewWait',
  'review','rework','test','build','deployment','paused','human','unknown'];
const earlyFix=e=>e.kind==='exception'&&['blocking','production_damage'].includes(e.reason);
const defined=v=>v!=null&&v!=='';
function groups(rows,by){
  const map=new Map();
  for(const row of rows){const k=by(row);if(!map.has(k))map.set(k,[]);map.get(k).push(row);}
  return map;
}
const values=(rows,name)=>[...new Set(rows.map(e=>e[name]).filter(defined))];
const unique=(rows,name)=>{const v=values(rows,name);return v.length===1?v[0]:null;};
function union(spans,min=1){
  if(!spans.length)return null;
  const edges=new Map();
  for(const {a,b} of spans){
    edges.set(a,(edges.get(a)||0)+1);edges.set(b,(edges.get(b)||0)-1);
  }
  let total=0,live=0,last=0;
  for(const [t,delta] of [...edges].sort(([a],[b])=>a-b)){
    if(live>=min)total+=t-last;
    live+=delta;last=t;
  }
  return total;
}
function ledger(rows){
  const out={};
  for(const [kind,name] of Object.entries(usageKinds)){
    const list=rows.filter(e=>e.kind===kind),item=out[name]={records:list.length,missing:{}};
    for(const field of name==='tool'?['bytes']:['total','input','output','cached','reasoning','cacheWrite']){
      const known=list.map(e=>e[field]).filter(n=>Number.isSafeInteger(n)&&n>=0);
      item[field]=known.length?known.reduce((a,b)=>a+b,0):null;
      if(known.length!==list.length)item.missing[field]=list.length-known.length;
    }
  }
  return out;
}
function byLedger(rows,by){
  return Object.fromEntries([...groups(rows,e=>by(e)??'unknown')].map(([k,v])=>[k,ledger(v)]));
}
function adoption(events){
  const decisions=events.filter(e=>e.kind==='collection'&&['adopt','fail'].includes(e.outcome));
  const formal=events.findLast(e=>e.formalComplete);
  return {first:decisions.find(e=>e.firstDecision)?.outcome??null,latest:decisions.at(-1)?.outcome??null,
    returns:decisions.length?decisions.filter(e=>e.outcome==='fail').length:null,
    formalAt:formal?.at??null};
}
function overlap(execution){
  // Count simultaneous packages, not two records of the same package.
  const sweep=[];
  for(const set of groups(execution,pkgKey).values()){
    let last;
    for(const {a,b} of set.sort((l,r)=>l.a-r.a)){
      if(last&&a<=last.b)last.b=Math.max(last.b,b);
      else sweep.push(last={a,b});
    }
  }
  return union(sweep,2);
}
function summary(rows,spans){
  const usage=rows.filter(e=>Object.hasOwn(usageKinds,e.kind)),byStage=groups(usage,e=>e.stage||'unknown');
  const byTime=groups(spans,s=>s.stage),execution=byTime.get('execution')||[];
  const counts=Object.fromEntries([...groups(rows,e=>e.kind)].map(([k,list])=>[k,list.length]));
  const quality={};
  for(const kind of ['false_block','false_pass','missed_test','recurrence','unregistered_deploy'])
    quality[kind]=counts[kind]??null;
  quality.earlyFixExceptions=rows.filter(earlyFix).length||null;
  quality.earlyFixes=rows.filter(e=>e.earlyFix).length||null;
  const decisions=[...groups(rows.filter(e=>e.pkg&&e.kind!=='split_feedback'),pkgKey).values()].map(adoption);
  const samples=decisions.filter(e=>e.first),latest=decisions.filter(e=>e.latest),attempts=rows.filter(e=>e.kind==='deploy_attempt');
  const artifacts=values(attempts,'artifact'),targets=groups(attempts,e=>key(e.target,e.artifact));
  return {
    counts,quality,packages:new Set([...rows.filter(e=>e.pkg&&e.kind!=='split_feedback'),...spans.filter(e=>e.pkg)].map(pkgKey)).size,adoptionSamples:samples.length,
    firstAdopted:samples.length?samples.filter(e=>e.first==='adopt').length:null,
    latestSamples:latest.length,lastAdopted:latest.length?latest.filter(e=>e.latest==='adopt').length:null,
    formalPackages:decisions.filter(d=>d.formalAt).length||null,
    distinctArtifacts:artifacts.length||null,
    repeatAttempts:attempts.length&&attempts.every(e=>e.artifact)?attempts.length-targets.size:null,
    elapsedMs:union(spans.filter(s=>s.stage!=='paused')),startedToCollectionOverlapMs:overlap(execution),
    observedActivityOverlapMs:overlap(byTime.get('observedActivity')||[]),
    stages:Object.fromEntries([...new Set([...stages,...byStage.keys(),...byTime.keys()])].map(stage=>
      [stage,{durationMs:union(byTime.get(stage)||[]),...(byStage.has(stage)?{usage:ledger(byStage.get(stage))}:{})}])),
    reworkUsage:ledger(usage.filter(e=>e.duringRework||e.stage==='rework')),
    usage:ledger(usage),sharedUsage:ledger(usage.filter(e=>!e.pkg)),
    // Rows collected before 2026-12-18 can still carry a route prefix. The collector's own name keeps one row per model.
    roles:byLedger(usage,e=>e.role),models:byLedger(usage,e=>modelName(e.model)),retry:byLedger(usage,e=>e.retry)
  };
}
function link(rows){
  // One review can cover several packages. Attribute it only with a unique receipt.
  const links=groups(rows.filter(e=>e.eventId&&e.kind==='ruling'),e=>e.eventId);
  for(const e of rows){
    if(e.pkg||!e.eventId)continue;
    let owners=links.get(e.eventId)||[];
    if(['accepted','rejected'].includes(e.kind)&&e.acceptanceIds?.length)
      owners=owners.filter(o=>e.acceptanceIds.every(c=>(e.kind==='accepted'?o.accepted:o.failed)?.includes(c)));
    if(owners.length===1){e.pkg=owners[0].pkg;e.lane=owners[0].lane;}
  }
  // An accepted criterion alone cannot close the rest of a package. Keep first
  // adoption tied to its actual date across weekly and version boundaries.
  for(const list of groups(rows.filter(e=>e.pkg),pkgKey).values()){
    const first=list.find(e=>e.kind==='collection'&&['adopt','fail'].includes(e.outcome));
    if(first)first.firstDecision=true;
    // A verdict without the package's scope proves only those particular
    // criteria. A later submission can supersede the same criteria.
    const scope=list.filter(e=>['package','ready','started','collected','collection'].includes(e.kind));
    const required=new Set(scope.flatMap(e=>e.acceptanceIds||[]).filter(defined));
    const passed=new Set();
    let last,submission;
    for(const e of list){
      if(e.kind==='submitted'){
        submission=e.candidate;
        for(const id of e.acceptanceIds||[])passed.delete(id);
      }
      if(e.kind==='rejected')for(const id of e.acceptanceIds||[])passed.delete(id);
      if(e.kind==='accepted'&&(!submission||submission===e.candidate)){
        for(const id of e.acceptanceIds||[])if(required.has(id))passed.add(id);
        if(required.size&&passed.size===required.size)last=e;
      }
      if(last&&passed.size<required.size)last=null;
    }
    if(last)last.formalComplete=true;
  }
}
// The lane a package belongs to, from its snapshot rows. Task-wide records such as acceptance-history carry the main
// lane, so a verdict on a package of another lane is read against that package's own lane.
function homes(rows){
  const by=groups(rows.filter(e=>e.pkg&&e.kind==='package'),e=>e.pkg);
  return e=>(e.pkg&&unique(by.get(e.pkg)||[],'lane'))||e.lane||null;
}
function timeline(rows,end){
  const spans=[],missing=[],open=new Map(),snapshots=new Map(),versions=[],pauses=[];
  // Rework is the redo of a package after a failure receipt, the same receipts returns() counts as rounds (r4_measure
  // note 1). A failed test is redone by a package that carries its defects, and a FAIL verdict by the same package
  // starting again. Until an intake adopts it, each new start of that package is rework, up to its collection.
  const laneOf=homes(rows),failed=new Set();
  // The mainline can collect long after a worker has stopped. Separate the
  // outer start-to-collection window from the last observed native activity.
  // Neither window measures uninterrupted CPU use.
  const receipts=groups(rows.filter(e=>e.pkg&&e.thread&&e.role==='worker'&&
    ['tool_return','native_usage'].includes(e.kind)),e=>key(pkgKey(e),e.thread));
  const add=(stage,e,t,openEnd=false)=>{
    if(t<e.t)return;
    const s={a:e.t,b:t,stage,lane:e.lane,pkg:e.pkg,version:e.version,open:openEnd,source:e.id};
    (stage==='paused'?pauses:spans).push(s);
    if(stage==='execution'&&e.thread){
      const last=receipts.get(key(pkgKey(e),e.thread))?.findLast(r=>r.t>=e.t&&r.t<=t&&
        (!e.turn||!r.turn||e.turn===r.turn));
      if(last)spans.push({...s,stage:'observedActivity',b:last.t,open:false,lastReceipt:last.id});
    }
  };
  const begin=(stage,k,e)=>{const id=key(stage,k);if(!open.has(id))open.set(id,{stage,e});};
  const finish=(stage,k,e,required=false)=>{
    const id=key(stage,k),start=open.get(id);
    if(start){add(stage,start.e,e.t);open.delete(id);}
    else if(required)missing.push({stage,end:e.id});
  };
  // A section's ready delivery waits for the integration line's take. A shared test
  // waits for its take, then its result waits for the section's acknowledgement. A
  // newer candidate for overlapping criteria of the same segment ends the waits of
  // the candidate it replaces, because nobody will take that one any more.
  const deliveries=new Map();
  const handoff=(e,k)=>{deliveries.get(e.delivery)?.waits.push(k);begin('handoffWait',k,e);};
  // A reservation holds its seat and its own reserved, launched and started events time it, so it is no wait. Every
  // reason dispatch.md gives a blocked package has a named class (r4_parallel 19-3). A prerequisite, a person, a time
  // condition, an authorization or a pause is waited for outside the package, and a resource or a lane seat is a resource
  // wait. A reason nobody recorded stays unknown.
  const outside=['external','dependency','authorization','user','time','human_checkpoint','paused'];
  const blockStage=kind=>kind==='reserved'?null:/^resource/.test(kind)?'resource':outside.includes(kind)?'external':'unknownWait';
  function snapshot(e,stage){
    const k=pkgKey(e),old=snapshots.get(k);
    if(old?.stage===stage)return;
    if(old)add(old.stage,old.e,e.t);
    if(stage)snapshots.set(k,{stage,e});else snapshots.delete(k);
  }
  for(const e of rows){
    const k=pkgKey(e),attempt=key(k,e.attempt),review=e.eventId,build=e.build??key(e.batch,e.candidate),deploy=e.attempt;
    switch(e.kind){
      case 'opened':case 'version': versions.push(e);break;
      case 'paused':begin('paused','task',e);break;
      case 'resumed':finish('paused','task',e,true);break;
      case 'dispatch':{
        // A package that cannot start waits for its recorded reason. Only one that could start (eligible)
        // waits for a seat or sits idle beside a free one.
        const eligible=new Set(e.eligible||[]);
        const present=new Set([...(e.ready||[]),...(e.blocked||[])]);
        for(const {e:prev} of [...snapshots.values()])
          if(prev.lane===e.lane&&!present.has(prev.pkg))
            snapshot({...e,pkg:prev.pkg},null);
        // dispatchWait runs from the first line on which a package could start until its launch permit, its
        // cancellation or its leaving this lane's lists. It overlaps idle and seat waits, so never add it to them.
        for(const {stage,e:start} of [...open.values()])
          if(stage==='dispatchWait'&&start.lane===e.lane&&!present.has(start.pkg))finish(stage,pkgKey(start),e);
        for(const pkg of present){
          const p={...e,pkg};
          if(!eligible.has(pkg)){snapshot(p,blockStage(e.blockedKinds?.[pkg]));continue;}
          snapshot(p,e.free===0?'resource':e.free>0?'idle':'unknownWait');
          begin('dispatchWait',pkgKey(p),p);
        }
        break;
      }
      case 'reserved':snapshot(e,null);break;
      case 'package':
        if(e.state==='blocked')snapshot(e,blockStage(e.blockKind));
        else if(e.state!=='ready')snapshot(e,null);
        break;
      case 'launched':finish('dispatchWait',k,e);begin('launchWait',attempt,e);break;
      case 'cancelled':
        finish('dispatchWait',k,e);finish('launchWait',attempt,e);finish('execution',attempt,e);finish('rework',k,e);snapshot(e,null);break;
      case 'started':
        if(e.defects?.length||failed.has(key(laneOf(e),e.pkg)))begin('rework',k,e);
        snapshot(e,null);finish('launchWait',attempt,e,true);begin('execution',attempt,e);break;
      case 'collected':
        finish('execution',attempt,e,true);finish('rework',k,e);
        break;
      case 'verdict':if(e.outcome==='FAIL'&&e.origin!=='smoke'&&e.pkg)failed.add(key(laneOf(e),e.pkg));break;
      case 'collection':
        if(e.outcome==='adopt')failed.delete(key(laneOf(e),e.pkg));
        break;
      case 'pending':if(review)begin('reviewWait',review,e);break;
      case 'review_started':if(review){finish('reviewWait',review,e,true);begin('review',review,e);}break;
      case 'decision':
        if(review){finish('review',review,e,true);open.delete(key('reviewWait',review));}
        break;
      case 'human_started':begin('human','task',e);break;
      case 'human_completed':finish('human','task',e,true);break;
      case 'smoke':case 'attempt':if(Number.isFinite(Date.parse(e.startedAt)))add('test',{...e,t:Date.parse(e.startedAt)},e.t);break;
      case 'build_started':begin('build',build,e);break;
      case 'build':case 'build_failed':finish('build',build,e,true);break;
      case 'deploy_attempt':begin('deployment',deploy,e);break;
      case 'deploy_success':case 'deploy_unknown':case 'deploy_failure':finish('deployment',deploy,e,true);break;
      case 'delivery_opened':
        for(const [id,d] of deliveries)if(id!==e.delivery&&d.segment===e.segment&&d.criteria.some(c=>e.acceptanceIds?.includes(c))){
          for(const k of d.waits)finish('handoffWait',k,e);
          deliveries.delete(id);
        }
        if(!deliveries.has(e.delivery))deliveries.set(e.delivery,{segment:e.segment,criteria:e.acceptanceIds||[],waits:[]});
        break;
      case 'delivery_ready':if(e.handoff)handoff(e,['delivery',e.delivery]);break;
      case 'delivery_taken':finish('handoffWait',['delivery',e.delivery],e);break;
      case 'shared_requested':handoff(e,['shared',e.test]);break;
      case 'shared_taken':finish('handoffWait',['shared',e.test],e);break;
      case 'shared_result':handoff(e,['ack',e.test,e.result]);break;
      case 'shared_ack':finish('handoffWait',['ack',e.test,e.result],e);break;
    }
  }
  const completed=rows.findLast(e=>e.kind==='human_completed');
  for(const {stage,e} of [...open.values(),...snapshots.values()]){
    if(completed&&completed.t>=e.t&&stage!=='paused'){
      missing.push({stage,start:e.id});continue;
    }
    add(stage,e,end,true);
  }
  // Clip observed work at every pause and installed-version boundary before grouping.
  const parts=[];
  for(const s of [...spans,...pauses]){
    const cuts=[...versions.map(v=>v.t),...pauses.flatMap(p=>[p.a,p.b])].filter(t=>t>s.a&&t<s.b);
    let a=s.a;
    for(const b of [...new Set(cuts.sort((x,y)=>x-y)),s.b]){
      if(s.stage==='paused'||!pauses.some(p=>p.a<=a&&a<p.b))
        parts.push({...s,a,b,version:versions.findLast(v=>v.t<=a&&v.t>s.a)?.version??s.version??null});
      a=b;
    }
  }
  // Native receipts can omit stage. Use only an unambiguous package interval; never
  // infer ownership or split one request by the relative lengths of its neighbours.
  const perPackage=groups(parts.filter(s=>s.pkg),pkgKey);
  for(const e of rows)if(e.pkg&&Object.hasOwn(usageKinds,e.kind)){
    const hit=(perPackage.get(pkgKey(e))||[]).filter(s=>s.a<=e.t&&e.t<s.b);
    const work=hit.filter(s=>s.stage!=='rework'&&s.stage!=='observedActivity');
    e.stage??=unique(work.length?work:hit,'stage');
    e.duringRework=hit.some(s=>s.stage==='rework');
  }
  return {parts,missing,versions};
}
// One reading of repeated failures (#059) for both the report and the monitoring
// center. A round is one failure receipt: a test batch with failed questions, or a
// FAIL verdict from collection, supervision, a formal run or an efficiency check.
// A smoke verdict repeats the frozen batch it was recorded with, and a rejected
// ruling or a failed collection repeats its verdict row, so neither counts again.
// Defects are compared by their retained hash and never shown.
function returns(rows,durationMs){
  const laneOf=homes(rows);
  const fresh=e=>e.kind==='result'&&!e.reusedFrom;
  const failedIn=new Set(rows.filter(e=>fresh(e)&&e.outcome==='FAIL').flatMap(e=>(e.acceptanceIds||[]).map(c=>key(e.batch,c))));
  const marks=[],rounds=new Map(),found=new Map();
  for(const e of rows){
    const ids=(e.acceptanceIds||[]).filter(defined),batch=fresh(e);
    if(e.kind==='verdict'&&e.outcome==='FAIL'&&e.origin!=='smoke'||batch&&e.outcome==='FAIL'){
      const round=batch?key('batch',e.batch):key('verdict',e.eventId??e.attempt??[e.pkg,e.at],e.candidate);
      if(!rounds.has(round))rounds.set(round,new Set());
      for(const id of ids){
        rounds.get(round).add(id);
        let m=found.get(key(round,id));
        if(!m){
          found.set(key(round,id),m={type:'failure',id,round,at:e.at,source:batch?'batch':e.origin??null,lane:laneOf(e),
            pkg:e.pkg??null,batch:e.batch??null,candidate:e.candidate??null,defects:new Set()});
          marks.push(m);
        }
        if(e.defect)m.defects.add(e.defect);
      }
      continue;
    }
    // A pass ends the consecutive count; expert steps and outside causes stay in the history only.
    const pass=e.kind==='accepted'||e.kind==='attempt'&&e.outcome==='PASS'||e.kind==='collection'&&e.outcome==='adopt'||
      batch&&e.outcome==='PASS'&&e.real===true;
    const note=e.kind==='expert'?'expert':e.kind==='collection'&&['external','registration','waiting'].includes(e.outcome)?'external':null;
    if(!pass&&!note)continue;
    for(const id of ids)if(!batch||!failedIn.has(key(e.batch,id)))
      marks.push({type:pass?'pass':note,id,at:e.at,source:pass?(batch?'batch':e.kind==='collection'?'adopt':e.kind):e.action??e.outcome??null,pkg:e.pkg??null});
  }
  const criteria=new Map();
  for(const m of marks){
    let c=criteria.get(m.id);
    if(m.type!=='failure'){
      if(!c)continue;
      if(m.type==='pass')c.streak=0;
      c.history.push({at:m.at,kind:m.type,source:m.source,pkg:m.pkg});
      continue;
    }
    if(!c)criteria.set(m.id,c={id:m.id,count:0,streak:0,lanes:new Set(),defects:new Set(),history:[]});
    const d=[...m.defects];
    const cause=!d.length?'unlinked':d.some(x=>c.defects.has(x))?(c.streak?'repeat':'recurrence'):c.defects.size?'different':'first';
    c.count++;c.streak++;if(m.lane)c.lanes.add(m.lane);
    for(const x of d)c.defects.add(x);
    c.history.push({at:m.at,kind:'failure',source:m.source,cause,lane:m.lane,pkg:m.pkg,batch:m.batch,candidate:m.candidate,affects:[...rounds.get(m.round)]});
  }
  return {rounds:rounds.size,durationMs:durationMs??null,
    criteria:[...criteria.values()].map(({defects,lanes,...c})=>({...c,lanes:[...lanes]}))};
}
function batchStats(rows,conflicts=[]){
  const batches=[],repairs=rows.filter(e=>e.kind==='started'&&e.defects?.length);
  for(const list of groups(rows.filter(e=>e.batch&&['question','result','exception','build','deploy_attempt'].includes(e.kind)),e=>key(e.batch,e.candidate)).values()){
    const {batch,candidate}=list[0],questions=list.filter(e=>e.kind==='question');
    const results=list.filter(e=>e.kind==='result'),reals=new Set(results.filter(e=>e.real&&!e.reusedFrom&&
      ['PASS','FAIL'].includes(e.outcome)).map(e=>e.question));
    const planned=values(questions,'question'),submitted=values(results,'question');
    // A question with two different results is a conflict, neither missing nor failed.
    const disputed=conflicts.filter(c=>c.batch===batch&&c.question);
    const sample=values(results.filter(e=>e.sampleSources?.length),'question');
    const prior=unique(questions,'previousBatchId');
    const previous=prior?batches.findLast(b=>b.batch===prior):null;
    const priorSamples=previous?.pendingReal||[];
    const fixes=repairs.filter(e=>e.batch===batch||!e.batch&&e.candidate===candidate&&
      results.some(r=>r.defect&&r.t<=e.t&&e.defects.includes(r.defect)));
    for(const e of fixes){
      if(planned.some(q=>!results.some(r=>r.question===q&&r.t<=e.t))&&
        list.some(x=>earlyFix(x)&&x.t<=e.t&&e.defects.includes(x.defect)))e.earlyFix=true;
    }
    batches.push({batch,candidate,planned:planned.length||null,submitted:submitted.length||null,
      missing:planned.length?planned.filter(q=>!submitted.includes(q)&&!disputed.some(c=>c.question===q)):null,
      conflicts:values(disputed,'question').map(question=>({question,resolvedBy:disputed.find(c=>c.question===question).resolvedBy})),
      failed:values(results.filter(e=>e.outcome==='FAIL'),'question'),
      blocked:values(results.filter(e=>['BLOCKED','SKIPPED'].includes(e.outcome)),'question'),
      sample,real:[...reals],pendingReal:[...new Set([...priorSamples,...sample])].filter(q=>!reals.has(q)),
      retested:priorSamples.filter(q=>reals.has(q)),earlyFixExceptions:list.filter(earlyFix).map(e=>e.id),
      fixes:fixes.map(({lane,pkg,attempt,id,earlyFix})=>({lane,pkg,attempt,id,early:!!earlyFix})),
      builds:list.filter(e=>e.kind==='build').length||null,deploymentAttempts:list.filter(e=>e.kind==='deploy_attempt').length||null});
  }
  return batches;
}
function packageView(rows,spans){
  const {lane,pkg}=rows[0]||spans[0],events=rows.filter(e=>e.kind!=='split_feedback');
  const review=events.filter(e=>!Object.hasOwn(usageKinds,e.kind));
  const first=review.find(e=>e.kind==='launched'),decision=adoption(review);
  return {lane,pkg,category:unique(events,'category'),environment:unique(events,'environment'),
    difficulty:unique(events,'difficulty'),contract:unique(events,'contract'),versions:values(events,'version'),
    acceptanceIds:[...new Set(events.flatMap(e=>e.acceptanceIds||[]))],adoption:decision,
    dispatchToAcceptanceMs:first&&decision.formalAt&&Date.parse(decision.formalAt)>=first.t?
      Date.parse(decision.formalAt)-first.t:null,
    timeline:review.map(({kind,at,id,attempt,version,action,candidate,eventId,outcome})=>
      ({kind,at,id,attempt,version,action,candidate,eventId,outcome})),
    summary:summary(events,spans)};
}
const dimensions=['category','contract','difficulty','environment'];
function cohortId(p){return key(...dimensions.map(k=>p[k]));}
function costs(p){
  const {stages,usage,reworkUsage}=p.summary;
  return {lane:p.lane,pkg:p.pkg,category:p.category,contract:p.contract,difficulty:p.difficulty,environment:p.environment,
    adoption:p.adoption,quality:p.summary.quality,dispatchToAcceptanceMs:p.dispatchToAcceptanceMs,
    waitMs:Object.fromEntries(['dispatchWait','launchWait','resource','external','idle','reviewWait','unknownWait']
      .map(s=>[s,stages[s].durationMs])),review:stages.review,reworkMs:stages.rework.durationMs,
    reworkUsage,usage,versions:p.versions};
}
function planning(packages,events){
  const cohorts=[];
  for(const set of groups(packages.filter(p=>p.category),cohortId).values()){
    const first=set[0];
    cohorts.push({...Object.fromEntries(dimensions.map(k=>[k,first[k]])),missing:dimensions.filter(k=>!first[k]),
      samples:set.length,unfinished:set.filter(p=>!p.adoption.formalAt).length,packages:set.map(costs)});
  }
  const byPackage=new Map(packages.map(p=>[pkgKey(p),p]));
  const feedback=events.filter(e=>e.kind==='split_feedback').map(e=>{
    const target=byPackage.get(pkgKey(e)),prior=e.baseline;
    const comparable=target&&dimensions.every(k=>target[k])&&prior.length>0&&
      prior.every(p=>p.adoption.formalAt&&cohortId(p)===cohortId(target));
    return {id:e.id,at:e.at,lane:e.lane,pkg:e.pkg,category:e.category,adopted:e.adopted,change:e.change,reason:e.reason,
      baseline:e.baseline,observed:target?costs(target):null,
      status:!target?.adoption.formalAt?'unfinished':!comparable?'unmatched':'review_quality',verifiedSavings:null};
  });
  return {cohorts,feedback};
}
function taskReport(rows,end,days,conflicts,lost=[]){
  const {task,platform}=rows[0],opened=rows.find(e=>e.kind==='opened'),human=rows.findLast(e=>e.kind==='human_completed');
  const lastPause=rows.findLast(e=>['paused','resumed'].includes(e.kind));
  // A late receipt can carry the collector's newer installation hash. Preserve
  // it in the journal, but do not assign its cost to either side of the change.
  let installed;
  const mixed=[];
  for(const e of rows){
    if(['opened','version'].includes(e.kind))installed=e.version;
    if(installed&&e.version&&e.version!==installed){mixed.push(e.id);e.version='mixed';}
  }
  link(rows);
  const batches=batchStats(rows,conflicts);
  const {parts,missing,versions}=timeline(rows,end);
  const byPackage=groups(parts.filter(s=>s.pkg),pkgKey);
  const seen=groups(rows.filter(e=>e.pkg&&e.kind!=='split_feedback'),pkgKey);
  const packages=[...new Set([...seen.keys(),...byPackage.keys()])].map(k=>{
    const spans=byPackage.get(k)||[];
    return packageView(seen.get(k)||[],spans);
  });
  const byVersion=groups(rows,e=>e.version??null),durations=groups(parts,e=>e.version);
  const view={task,platform,summary:summary(rows,parts),packages,batches,mixedVersionEvents:mixed,
    openedAt:opened?.at??null,humanCompletedAt:human?.at??null,
    fullDurationMs:human&&opened&&human.t>=opened.t?human.t-opened.t:null,
    paused:lastPause?.kind==='paused',unfinishedPackages:packages.filter(p=>!p.adoption.formalAt).length,
    ...planning(packages,rows),missingStarts:missing,
    milestones:rows.filter(e=>['opened','paused','resumed','human_completed','version','accepted'].includes(e.kind))
      .map(({kind,at,id,version,acceptanceIds})=>({kind,at,id,version,acceptanceIds})),
    intervals:parts.map(({a,b,...s})=>({...s,from:iso(a),until:iso(b)})),
    versions:[...new Set([...byVersion.keys(),...durations.keys()])].map(version=>
      ({version,summary:summary(byVersion.get(version)||[],durations.get(version)||[])})),
    changes:versions.map(({at,version})=>({at,version}))};
  view.rework=returns(rows,view.summary.stages.rework.durationMs);
  const window=(a,b,version)=>({from:iso(a),until:iso(b),
    summary:summary(rows.filter(e=>a<=e.t&&e.t<b&&(!version||e.version===version)),
      parts.filter(s=>s.a<b&&a<s.b&&(!version||s.version===version))
        .map(s=>({...s,a:Math.max(a,s.a),b:Math.min(b,s.b)})))});
  if(versions.length>1)view.versionWindows=versions.map((e,i)=>({version:e.version,
    ...window(e.t,versions[i+1]?.t??end,e.version)}));
  if(days){
    const span=days*86400000;
    view.weekly={previous:window(end-2*span,end-span),current:window(end-span,end)};
  }
  // Conversations whose transcript the collector could not find from the start (telemetry-usage.cjs inventory), with the
  // reason when the supervisor recorded that one never had a transcript (telemetry.cjs absent). Their usage is in no total.
  // When it happened is unknown, so each total over the whole task or a time window says how many conversations it lacks,
  // never filled in as zero. A package's total holds only usage that names its package (Jay 2026-12-19, group 24).
  // A record counts only under a reason that can still be recorded (telemetry-usage.cjs recordable). One made before the
  // lookup turned up two files or a binding path leaves registered null, while the record stays in the archive (V24-11).
  const absent=new Map(rows.filter(e=>e.kind==='transcript_absent').map(e=>[e.thread,e]));
  view.missingTranscripts=lost.map(({thread,role,lane,why})=>({thread,role,lane,why,
    registered:absent.has(thread)&&recordable(why)?{reason:absent.get(thread).reason,at:absent.get(thread).at}:null}));
  if(lost.length)for(const s of [view.summary,...view.versions.map(v=>v.summary),...(view.versionWindows||[]).map(w=>w.summary),
    ...(view.weekly?[view.weekly.previous.summary,view.weekly.current.summary]:[])])for(const name of ['native','tool'])s.usage[name].missing.transcripts=lost.length;
  return view;
}
// A same-question conflict in a test batch is settled by the first later batch in
// its successor chain that retested the question itself, whatever its result was.
// Both originals stay quarantined. Any other conflicting record has no follow-up
// step, so it stays open until someone checks its source.
function settle(conflicts,events){
  const next=groups(events.filter(e=>e.kind==='question'&&e.previousBatchId),e=>key(e.task,e.previousBatchId));
  const retested=new Set(events.filter(e=>e.kind==='result'&&!e.reusedFrom).map(e=>key(e.task,e.batch,e.question)));
  const settled=new Map();
  for(const [id,[row]] of groups(conflicts,e=>e.id)){
    let resolvedBy=null;
    if(row.kind==='result'&&row.batch&&row.question){
      const queue=[row.batch],seen=new Set(queue);
      while(queue.length&&!resolvedBy)for(const b of values(next.get(key(row.task,queue.shift()))||[],'batch')){
        if(seen.has(b))continue;
        seen.add(b);
        if(retested.has(key(row.task,b,row.question))){resolvedBy=b;break;}
        queue.push(b);
      }
    }
    settled.set(id,resolvedBy);
  }
  return conflicts.map(({id,kind,task,digest,batch,question})=>({id,kind,task,digest,batch,question,resolvedBy:settled.get(id)}));
}
function report(data,options={}){
  const end=options.until==null?Date.now():new Date(options.until).getTime();
  if(!Number.isFinite(end))throw Error('截止時間格式錯誤');
  // The weekly report compares the last seven days with the seven before (SPEC 70) and takes 7 only. Until 2026-12-18 a
  // 0 or an empty value quietly gave the plain report and 7.0 or 0x7 counted as 7 (r4_measure note 4).
  const raw=options.rollingDays,days=raw==null?0:7;
  if(raw!=null&&String(raw)!=='7')throw Error('--rolling-days 收到 '+JSON.stringify(raw)+'，週報固定比較近七天與前七天，只收 7。週報請用 --rolling-days 7，一般報告請省略這個參數');
  const wanted=e=>(!options.task||e.task===options.task)&&(!options.platform||e.platform===options.platform);
  const conflicts=(data.conflicts||[]).filter(wanted);
  const issues=(data.issues||[]).filter(i=>!options.task||!i.task||i.task===options.task),valid=[];
  for(const e of data.events.filter(wanted)){
    const t=Date.parse(e.at);
    if(!Number.isFinite(t)){issues.push({kind:'missing_time',id:e.id});continue;}
    if(t<end)valid.push({...e,t});
  }
  valid.sort((a,b)=>a.t-b.t);
  const settled=settle(conflicts,valid);
  const tasks=[...groups(valid,e=>key(e.task,e.platform)).values()].map(rows=>taskReport(rows,end,days,settled.filter(c=>c.task===rows[0].task),
    data.missing?.[rows[0].task]||[]));
  return {until:iso(end),rollingDays:days||null,tasks,issues,conflicts:settled,verifiedSavings:null};
}
// Keep only short, sanitized explanations and references. Never persist an input document, a prompt, an absolute path,
// a request body or caller-supplied costs (feedback), nor in the reason a conversation never had a transcript
// (telemetry.cjs absent). Each caller says what to fix in its own words.
// A path counts as absolute wherever the character before it is not a letter, digit, underscore, dot or hyphen, so one
// right after Chinese text or a bracket is refused while a date like 2026/12/19 or a relative path passes. A home or drive
// path and a full-width at sign are refused too. Until 2026-12-19 only a path at the start
// or after a space was (group 24 review V24-2). Spellings without a fixed form, such as a bare domain, a spelled-out at or
// a vendor's key prefix, rest on each caller's plain-words rule and are listed as a known limit.
// A character that does not show is refused by its Unicode category, control (Cc), format (Cf) or line and paragraph
// separator (Zl, Zp), so a soft hyphen or a tag character inside /Users/ cannot hide a path while the text looks the
// same. A list of single characters let those through (group 24 review V24-13). The categories need the u flag, so they
// are a check of their own and the rest of the pattern keeps the meaning it has without that flag.
function safe(v,message='拆包回饋需填去敏的識別及理由'){
  if(typeof v!=='string'||!v.trim()||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v)||/:\/\/|\/Users\/|[@\uff20]|(?:secret|token|authorization|password|api[_-]?key)\s*[:=]|Bearer\s|sk-\w+|gh[pousr]_|github_pat_|eyJ[\w-]+\.|-----BEGIN|(?:^|[^\w.-])(?:\/[\w.-]+\/|~\/|[a-z]:[\\/])/i.test(v))
    throw Error(message);
  return v.trim();
}
function feedback(data,input,options={}){
  const id=require('./telemetry-facts.cjs').id;
  const {adopted}=input,lane=id(safe(input.lane)),pkg=id(safe(input.pkg)),category=id(safe(input.category));
  if(typeof adopted!=='boolean'||!Array.isArray(input.baseline)||!input.baseline.length)
    throw Error('請指定是否採用及同類包依據');
  const {tasks}=report(data,options);
  if(tasks.length!==1)throw Error('需指定單一任務和平台');
  const [task]=tasks,byPackage=new Map(task.packages.map(p=>[pkgKey(p),p]));
  const target=byPackage.get(key(lane,pkg)),seen=new Set([key(lane,pkg)]);
  if(target?.category&&target.category!==category)throw Error('新包類別不符');
  if(target?.timeline.some(e=>['started','collected','collection','accepted'].includes(e.kind)))
    throw Error('拆包決定須在開工前記錄');
  const baseline=input.baseline.map(b=>{
    const k=key(id(safe(b.lane)),id(safe(b.pkg))),p=byPackage.get(k);
    if(!p||seen.has(k)||p.category!==category||(!p.adoption.latest&&!p.adoption.formalAt))
      throw Error('須引用已收件的其他同類包，不能重複或跨案');
    seen.add(k);
    return {...costs(p),basis:sha(encode(p.timeline))};
  });
  return {kind:'split_feedback',lane,pkg,category,adopted,baseline,reason:safe(input.reason),change:safe(input.change)};
}
module.exports={report,feedback,safe};
