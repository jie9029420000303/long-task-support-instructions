// Read-only projection. Only the existing dashboard writer registers tasks.
// No watcher, delivery, model, prompt, or task mutation is reachable from HTTP.
'use strict';
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const base=run=>require('./telemetry.cjs').archive({},run);
const registry=run=>path.join(base(run),'dashboard-runs');
function register(run){
  const root=fs.realpathSync(require('./lanes.cjs').taskRun(run));
  const file=path.join(registry(root),sha(root)+'.json');
  if(fs.existsSync(file))return;
  fs.mkdirSync(registry(root),{recursive:true,mode:0o700});
  const tmp=file+'.'+crypto.randomUUID();
  fs.writeFileSync(tmp,JSON.stringify({root}),{mode:0o600});
  fs.renameSync(tmp,file);
}
const hour=3600000;
const stamp=t=>Number.isFinite(+new Date(t))&&t?new Date(+new Date(t)+8*hour).toISOString().slice(0,19).replace('T',' ').replaceAll('-','/'):'待核實';
// Only typed identifiers and fixed vocabulary may reach troubleshooting prompts.
// Never forward free-form event reasons, roster rows, commands or evidence contents.
const safe=s=>typeof s==='string'&&/^[\p{L}\d_.-]+$/u.test(s)&&!/(?:^sk-|ghp_|github_pat_|AKIA|bearer|secret|密碼|名冊|token|password|api[_-]?key|憑證|私鑰)/i.test(s)?s:'待核實';
const version=s=>s?safe(s).slice(0,12):'待核實';
const list=a=>Array.isArray(a)?a:[];
const shown=root=>root.split(path.sep).map(s=>s?safe(s):'').join('/');

const positive=n=>Number.isSafeInteger(n)&&n>=0;
const at=t=>Date.parse(t)||0;
function source(){
  // Cache parsed state by file identity, consume only complete appended JSONL
  // records. A truncate, rename or same-size rewrite invalidates the cursor.
  // A journal that grew is read on from the cursor only while the bytes just before the cursor are unchanged, so a line
  // rewritten in place is read again from the start. A complete line that is not JSON is skipped and its number kept
  // (bad), so the task stays on screen with its other records (r4_measure 2). Until 2026-12-18 one such line hid the task.
  const cache=new Map();
  let bytes=0;
  function get(file){
    const s=fs.statSync(file,{bigint:true,throwIfNoEntry:false});
    if(!s){cache.delete(file);return null;}
    const sig=[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':'),prev=cache.get(file);
    if(prev?.sig===sig)return prev;
    const size=Number(s.size),journal=file.endsWith('.jsonl');
    const fd=fs.openSync(file,'r');
    let next;
    try{
      let append=journal&&prev?.ino===s.ino&&size>prev.size;
      if(append){
        const tail=Buffer.alloc(prev.tail.length);
        append=fs.readSync(fd,tail,0,tail.length,prev.start-tail.length)===tail.length&&tail.equals(prev.tail);
      }
      let start=append?prev.start:0,value=append?prev.value:[],lines=append?prev.lines:0,bad=append?prev.bad:[],tail=append?prev.tail:Buffer.alloc(0);
      const buf=Buffer.alloc(size-start);
      if(fs.readSync(fd,buf,0,buf.length,start)!==buf.length)throw Error('讀取期間來源已改變');
      bytes+=buf.length;
      if(journal){
        const end=buf.lastIndexOf(10)+1,rows=[];
        bad=bad.slice();
        for(const row of buf.subarray(0,end).toString().split('\n').slice(0,-1)){
          lines++;
          if(row.trim())try{rows.push(JSON.parse(row));}catch{bad.push(lines);}
        }
        value=value.concat(rows);
        tail=Buffer.concat([tail,buf.subarray(0,end)]).subarray(-256);
        start+=end;
      }else{
        try{value=JSON.parse(buf.toString());}catch{throw Object.assign(Error('不是完整有效的 JSON'),{file});}
      }
      next={value,start,size,ino:s.ino,sig,partial:journal&&start!==size,bad,lines,tail};
    }finally{fs.closeSync(fd);}
    cache.set(file,next);return next;
  }
  return {get,bytes:()=>bytes};
}
function usage(jobs,events){
  const workers=new Map(),pool=new Set(),totals={native_usage:null,service_usage:null},common={native_usage:null,service_usage:null};
  // A receipt without a usable input, output or total is counted as missing, never as zero (#061).
  const gaps={native_usage:0,service_usage:0},commonGaps={native_usage:0,service_usage:0};
  const mapped=new Map(jobs.map(x=>[JSON.stringify([x.lane,x.id]),x]));
  const seen=new Set();
  for(const e of events){
    const {kind,thread,lane,pkg}=e;
    if(!['native_usage','service_usage','started','collected'].includes(kind))continue;
    const x=pkg?mapped.get(JSON.stringify([lane,pkg])):null;
    if(thread&&(e.role==='worker'||kind==='started')){
      pool.add(thread);
      if(x){
        if(!workers.has(x))workers.set(x,new Map());
        const state=workers.get(x);
        if(!state.has(thread)||['started','collected'].includes(kind))state.set(thread,kind);
      }
    }
    if(kind==='collected'&&x&&workers.has(x))for(const id of workers.get(x).keys())workers.get(x).set(id,kind);
    if(!Object.hasOwn(totals,kind)||!e.id||seen.has(kind+':'+e.id))continue;
    seen.add(kind+':'+e.id);
    const total=positive(e.input)&&positive(e.output)&&!(e.cached>e.input)?e.input+e.output:null;
    if(total==null||e.total!=null&&total!==e.total){
      gaps[kind]++;
      if(x)(x.gaps||={native_usage:0,service_usage:0})[kind]++;else commonGaps[kind]++;
      continue;
    }
    totals[kind]+=total;
    if(!x){common[kind]+=total;continue;}
    const field=kind==='native_usage'?'actual':'service';
    const v=x[field]||[0,0,0];
    x[field]=[v[0]+total,v[1]+e.output,v[2]!=null&&positive(e.cached)?v[2]+e.cached:null];
  }
  for(const x of jobs){
    const refs=workers.get(x);
    x.count=refs?.size??null;
    const states=[...(refs?.values()||[])];
    x.active=states.some(s=>['started','collected'].includes(s))?states.filter(y=>y==='started').length:null;
    x.ended=states.includes('collected')?states.filter(y=>y==='collected').length:null;
    x.status=x.actual?(x.gaps?.native_usage?'partial':'measured'):x.main?'main':'missing';
  }
  return {agents:pool.size||null,totals,common,gaps,commonGaps};
}
function issue(title,code,badge,short,log,src,tone='wait',next='核對現行版本、責任線與最新交接回執。'){
  return {title,code,badge,short,log,src,tone,next,ask:'比對原件、重複事件與解除條件，再判斷是否仍受阻。'};
}
// Words for the telemetry report's reading of repeated failures (telemetry-report.cjs
// returns). The monitoring center keeps no count of its own, so both show one number.
const failed={executor:'工作包收件未過',supervisor:'監督退回',formal:'正式不合格',efficiency:'正式不合格',batch:'測試批次未過'};
const passed={accepted:'監督採認',attempt:'補驗通過',batch:'測試批次通過',adopt:'工作包已採用'};
const causes={repeat:'同缺陷再次退回',recurrence:'補驗後復發',different:'不同缺陷',first:'首次記錄缺陷',unlinked:'缺陷關聯待核實'};
const fileOf=h=>h.source==='batch'?'test-batches.json':h.kind==='external'||h.source==='adopt'?'dispatch-history.jsonl':'acceptance-history.jsonl';
function rework(view,pending,states){
  if(!view)return {issues:[],known:false,rounds:null,durationMs:null};
  const issues=view.criteria.map(c=>{
    const jay=pending?.items?.some(x=>x.status==='open'&&x.criteria?.includes(c.id));
    const log=c.history.map(h=>[stamp(h.at),h.kind==='failure'?[safe(h.lane||'main'),h.pkg?safe(h.pkg):h.batch?'批次 '+safe(h.batch):'待核實',
      failed[h.source]||'退回',causes[h.cause],'版本 '+version(h.candidate)].join(' · ')+' · 涉及 '+h.affects.map(safe).join('、'):
      h.kind==='pass'?(passed[h.source]||'補驗通過')+(h.source==='accepted'&&h.pkg?'（'+safe(h.pkg)+'）':''):h.kind==='expert'?'專家介入或研究紀錄':'補件或外部因素，不計退回']);
    return issue('條文 '+safe(c.id)+' 退回紀錄',c.lanes.map(safe).join('、')||'main','累計 '+c.count+' 次','連續 '+c.streak+' 次 · '+(states[c.id]||'現況待核實')+' · '+
      (jay?'待 Jay 決定':pending?'未見對應待決':'待決狀態待核實'),log,[...new Set(c.history.map(fileOf)),'pending-decisions.json'].join('、'),c.streak?'danger':'check');
  });
  return {issues,known:true,rounds:view.rounds,durationMs:view.durationMs};
}
function progress(root,contract,segs,delivery,history,jobs,binding,snapshot,state){
  // In a V4 run (workflowVersion 11, revision 4) the adoption ledger owns formal progress. Never inherit local PASS rows
  // from any dispatch snapshot there. The existing reader checks withdrawals, change sets, amendments and fingerprints,
  // including rulings from other lanes. An older run counts what its own page counts (acceptance-audit counted, as
  // v1.33.0 did), and once accepted, the table of the applied final ruling, which guard.cjs lets through only when it
  // rules every criterion.
  const scores=Object.create(null),states=Object.create(null),candidates=Object.create(null),tests=[],received=[];
  const v4=!binding||binding.workflowVersion===11&&binding.workflowRevision===4,audit=require('./acceptance-audit.cjs');
  const items=contract.criteria.map(({id})=>({id,status:'PENDING'}));
  const adopted=v4?audit.effectiveItems(root,{acceptance:{items}},history):[];
  const local=v4?[]:audit.counted(root,binding,snapshot)?.acceptance?.items||[];
  const final=v4||require('./dashboard.cjs').ended(state)!=='accepted'?null:Object.values(state.resolved||{}).find(r=>r.decision?.disposition==='accept');
  const scope=new Map();
  for(const c of contract.criteria){
    const id=c.id,seg=segs.find(s=>s.criteria.includes(id));
    const slot=seg||{id:'main',lane:'main',title:'未分段'};
    if(!scope.has(slot.id))scope.set(slot.id,{id:safe(slot.id),name:safe(slot.title),owner:safe(slot.lane||'main'),deps:list(slot.dependsOn).map(safe),ids:[]});
    scope.get(slot.id).ids.push(id);
    const batch=delivery.batches?.[delivery.current?.[JSON.stringify([slot.id,id])]];
    const mapped=batch&&batch.contract?.[id]===sha(JSON.stringify(c));
    const receipt=Object.values(delivery.received||{}).filter(r=>r.criteria.includes(id)).sort((a,b)=>at(a.at)-at(b.at)).at(-1);
    const ver=mapped?batch.commit:receipt?.evidenceOnly?receipt.source:null;
    const evidence=c.evidenceOnly===true||c.verificationPlan?.evidenceOnly===true||!batch&&receipt?.evidenceOnly;
    const ruling=adopted.find(i=>i.id===id)?.adopted;
    const kept=final?.decision.results?.find(r=>r.id===id)?.status==='PASS'?'daemon-state.json':local.find(i=>i.id===id)?.status==='PASS'?path.basename(binding.dispatchAudit?.snapshot||'dispatch.json'):null;
    const validReceipt=ruling&&(!receipt||receipt.eventId===ruling.eventId||receipt.source&&receipt.source===ver&&Object.values(delivery.received).some(r=>r.eventId===ruling.eventId&&r.source===ver));
    const relevant=jobs.filter(j=>j.crit.includes(id));
    const active=relevant.filter(j=>j.commit===ver&&ver&&j.proof&&j.cat==='completed');
    const refs=active.map(j=>j.id);
    const reports=Object.values(batch?.reports||{}).filter(r=>r.commit===ver&&r.criteria.includes(id)&&r.contract?.[id]===batch.contract[id]&&r.file?.sha256&&r.evidence?.length);
    const live=Object.values(delivery.tests||{}).filter(t=>t.criterion===id&&!t.cancelled&&t.batch===batch?.id);
    const outcomes=live.map(t=>{
      const [key,result]=Object.entries(t.results||{}).at(-1)||[];
      const state=!result?t.takenAt?'pending':'sent':result.outcome==='tested'&&t.acknowledged?.[key]?.usable&&result.evidence?.length?'通過':'failed';
      tests.push([id,version(ver),stamp(t.at),state,true]);return state;
    });
    const failed=batch?.returned?.[id]?.failed||reports.some(r=>r.blocked?.includes(id))||outcomes.includes('failed');
    const reviewed=!failed&&reports.some(t=>t.kind==='test'&&t.agent&&reports.some(r=>r.kind==='review'&&r.agent&&r.agent!==t.agent));
    // A start or delivery receipt proves work began, even before a candidate exists.
    const started=relevant.filter(j=>j.cat==='inFlight'&&j.startedAt||j.cat==='returned'||j.cat==='completed'&&j.proof).map(j=>j.id);
    const waiting=relevant.length&&relevant.every(j=>['ready','blocked'].includes(j.cat))&&!receipt;
    let n=null,why=(relevant.length||batch||receipt?'缺當版證據或條文對照':'尚無工作包或候選對應本條')+'，無法判定階段',next='核實當版原件與對應條文';
    if(ver)candidates[id]=version(ver);
    if(kept){
      n=100;why=final&&kept==='daemon-state.json'?'全案結案裁決 '+safe(final.event?.id)+' 通過本條':'派工快照記為通過';next=final?'任務已結案，不需再處理':'按原契約完成後續驗收';refs.push(kept);
    }else if(ruling&&validReceipt&&!failed&&(!batch||mapped&&receipt?.batches?.[id]===batch.id)){
      n=100;why='有效監督裁決 '+safe(ruling.eventId);next='按原契約完成後續驗收';refs.push('acceptance-history.jsonl');
    }else if(batch&&!mapped){
      why='當版候選對應的條文版本與現行契約不符';next='依現行條文重新登記候選';
    }else if(evidence){
      // Evidence-only criteria use 0, 20, 40 and 100. Never a review, test or deployment stage.
      if(receipt?.evidenceOnly&&receipt.source&&receipt.revision){
        n=40;why='監督實收證據清單 '+version(receipt.source);next='待正式採認';refs.push('lane-delivery.json');
      }else if(started.length||mapped){n=20;why='整理原件中';next='備齊原件';refs.push(...started.slice(-6));}
      else if(waiting){n=0;why='已登記待辦，尚未見成果';next='核對前置與開工條件';}
    }else if(mapped){
      refs.push('lane-delivery.json');
      if(reviewed&&outcomes.length&&outcomes.every(v=>v==='通過')&&batch.readyAt){
        n=90;why='當版代測原件均已確認適用，區段已確認可交付';next='待正式採認';
      }else if(reviewed&&(outcomes.includes('pending')||outcomes.includes('sent')||batch.readyAt)){
        n=70;why='測試與審碼通過，等待整合';next='取得當版整合測試結果';
      }else if(reviewed){
        n=60;why='當版獨立測試與審碼已通過';next='確認整合交接';
      }else if(active.length||reports.length){
        n=40;why=failed?'有實作，當版仍有未過項目':'可測實作已有交件原件';next='完成同版測試及獨立審碼';
      }else if(batch.at){
        n=20;why='已登記當版候選';next='核對可測實作';
      }
    }else if(started.length){
      n=20;why=relevant.some(j=>j.cat==='inFlight'&&j.startedAt)?'已有開工回執':'已有工作包交件，尚未登記當版候選';next='交付可測實作並登記候選';refs.push(...started.slice(-6));
    }else if(waiting){
      n=0;why='已登記待辦，尚未見成果';next='核對前置與開工條件';
    }
    // Formal state comes only from the formal record named above. Neither the trial score
    // nor a failed candidate test changes it; those stay in the trial evidence.
    states[id]=ruling||kept?'PASS':'待驗';
    scores[id]=[n,safe(c.title||c.name||slot.title||id),why,next,refs,evidence===true];
    if(receipt)received.push([stamp(receipt.at),version(ver),ruling||kept?[id]:[],ruling||kept?[]:[id]]);
  }
  return {scores,states,candidates,tests,received,segs:[...scope.values()]};
}
function readLane(row,read,events,paused,closed){
  const lane=row.id,folder=lane==='main'?'':'lanes/'+lane+'/';
  if(lane!==safe(lane)||lane==='..'||lane==='.')throw Error('執行線識別不符');
  const load=name=>read(folder+name);
  const binding=load('binding.json');
  const snapshot=load(path.basename(binding?.dispatchAudit?.snapshot||'dispatch.json'));
  const history=load('dispatch-history.jsonl');
  const health=load('watch-health.json'),runtime=load('runtime-state.json');
  const finish=require('./dashboard.cjs').ended(load('daemon-state.json'));
  const first=new Map(),blockedSince=new Map();
  for(const h of history||[]){
    for(const w of list(h.inFlight)){
      if(!first.has(w.id))first.set(w.id,h.at);
    }
    for(const id of blockedSince.keys())if(!list(h.blocked).includes(id))blockedSince.delete(id);
    for(const id of list(h.blocked))if(!blockedSince.has(id))blockedSince.set(id,h.at);
  }
  const jobs=[],issues=[],work=events.filter(e=>e.lane===lane&&!['native_usage','service_usage','tool_return'].includes(e.kind));
  for(const cat of ['ready','blocked','inFlight','returned','completed']){
    for(const j of list(snapshot?.packages?.[cat])){
      const receipt=work.filter(e=>e.pkg===j.id);
      const startedAt=receipt.find(e=>e.kind==='started')?.at||j.startedAt||j.baseline?.startedAt;
      const x={lane,id:safe(j.id),cat,crit:list(j.acceptanceIds).map(safe),deps:list(j.dependencies).map(safe),kind:safe(j.kind),
        startedAt,registeredAt:first.get(j.id),start:first.has(j.id)?stamp(first.get(j.id)):null,commit:j.commit,collectedAt:j.collectedAt,proof:!!(j.collectedAt&&j.evidence?.length),
        main:j.handle==='main',plan:positive(j.baseline?.estimatedOutputTokens)?j.baseline.estimatedOutputTokens:null};
      jobs.push(x);
      if(cat==='completed'&&j.collectedAt&&j.evidence?.length)work.push({at:j.collectedAt,kind:'collected',pkg:x.id});
    }
  }
  const byId=new Map(jobs.map(j=>[j.id,j]));
  const waiting=jobs.filter(j=>j.cat==='blocked').map(j=>{
    const since=blockedSince.get(j.id);
    const dep=j.deps.map(d=>d+(byId.has(d)?'（'+lane+'）':'')).join('、');
    const why=dep?'等待前置 '+dep:j.kind==='external'?'等待外部結果':'等待對象待核實';
    const line=j.id+' · '+why+' · 解除後可推進 '+(j.crit.join('、')||'待核實');
    return {line,since,entry:[stamp(since),line]};
  });
  const yielded=row.seat?.state==='yielded';
  // A lane whose watch has ended has no parent to check: only a recorded parent state is shown.
  const parent=runtime?.endedAt?'父程序已離開':runtime?.heartbeatAt?'父程序最後回報 '+stamp(runtime.heartbeatAt):finish?'':'父程序狀態待核實';
  const alert=health?.open?stamp(health.open.since||health.open.at):null;
  const watch=alert?'監看異常':paused?'任務暫停':finish==='accepted'?'已結案，監看已結束':finish==='stopped'?'監看已停止':health?'未見未結監看告警':'監看狀態待核實';
  const latest=work.filter(e=>['collected','ruling','accepted','submitted','deploy_success','build','human_completed'].includes(e.kind)&&at(e.at)).sort((a,b)=>at(b.at)-at(a.at))[0];
  const activity=latest?stamp(latest.at)+' '+({collected:'收件',ruling:'裁決',accepted:'採認',submitted:'送審',deploy_success:'部署成功',build:'建置',human_completed:'真人完成'})[latest.kind]+' '+safe(latest.pkg||latest.candidate||lane):'最近成果待核實';
  const active=jobs.filter(j=>j.cat==='inFlight').map(j=>[j.id,j.crit]);
  // A closed task waits on nothing: packages its snapshot still lists stay in the counts but are nobody's next step.
  const state=closed?'已結案':paused?'已暫停':yielded?'已讓席':active.length?'有在途登記':waiting.length?'等待前置':finish==='stopped'?'監看已停止':'進度待核實';
  if(waiting.length&&!closed)issues.push(issue('工作包等待接續',lane,state,waiting[0].line,waiting.map(w=>w.entry),folder+'dispatch.json、'+folder+'dispatch-history.jsonl','status'));
  if(alert)issues.push(issue('監看異常',lane,watch,parent,[[alert,watch],[stamp(latest?.at),activity]],folder+'watch-health.json、'+folder+'runtime-state.json','danger'));
  return {jobs,issues,starts:[...first.values()].map(at).filter(Boolean),last:at(latest?.at),item:{
    name:lane,at:stamp(snapshot?.updatedAt),done:jobs.filter(j=>j.cat==='completed').length,blocked:waiting.map(w=>w.line),waiting,active,
    alert,watch,parent,state,activity,missing:!snapshot?.packages,unknownHistory:!history}};
}
function project(root,read,events,now,lost=[]){
  const binding=read('binding.json'),paused=read('PAUSED.json');
  const contract=require('./contract-state.cjs').effective(root,binding);
  if(contract.criteria.some(c=>safe(c.id)!==c.id))throw Error('條文識別需核對');
  const registry=read('lanes.json');
  // How the task ended, read the way its own page reads it (dashboard.cjs ended): the main run's watcher record.
  const finish=require('./dashboard.cjs').ended(read('daemon-state.json'));
  const lines=[{id:'main'},...list(registry?.lanes)].map(row=>readLane(row,read,events,paused,finish==='accepted'));
  const jobs=lines.flatMap(l=>l.jobs),lanes=lines.map(l=>l.item);
  const history=read('acceptance-history.jsonl'),delivery=read('lane-delivery.json')||{};
  const snapshot=read(path.basename(binding?.dispatchAudit?.snapshot||'dispatch.json'));
  const p=progress(root,contract,read('segments.json')?.segments||[],delivery,history||[],jobs,binding,snapshot,read('daemon-state.json'));
  const view=events.length?require('./telemetry-report.cjs').report({events,conflicts:[],issues:[]},{until:now}).tasks[0]?.rework:null;
  const review=rework(view,read('pending-decisions.json'),p.states);
  const issues=review.issues.concat(lines.flatMap(l=>l.issues));
  // A lane's ruling on a shared review stays on screen until that lane's own executor confirms it (R5L-1). Fixed words
  // and identifiers only: the supervisor's instruction is free text and stays in the run.
  if(read('cross-lane-work.json')){
    const coord=require('./lane-coordination.cjs');
    // The handling line's own records in the words of its card states (lane-coordination STATES), and who acts next.
    const said={receive:'接手線確認收到',take:'接手線登記開工',complete:'接手線登記完成'};
    const who=row=>safe(row.owner)+' 線的執行者';
    const step={assigned:row=>who(row)+'在自己的對話登記確認收到'+(row.action==='acknowledge'?'，登記後這筆就結案。':'。'),
      received:row=>who(row)+'開工時在自己的對話登記開工。',
      taken:row=>who(row)+'做完時在自己的對話登記完成，附本案範圍內的原件'+(row.action==='reverify'?'與補驗的版本、結果':'')+'。',
      needsSupervisor:()=>'由監督依新條文重新登記處置，接手線不必登記。'};
    // A row still waiting for its lane's receipt after the deadline: the lane's clock woke the supervisor and wrote
    // overdue.misses on the row (lane-coordination woke), the first time to reroute, the second to take it over itself
    // (SKILL.md 3). Jay hears of a row still unreceived a stall time after the second wake once the whole task stops
    // (stall.cjs, group 22). A row its lane has received keeps the field and reads by its state; the wake stays in its
    // history.
    const late=['','第一次逾時 · 監督改道','第二次逾時 · 監督自己接手'];
    const help=['','監督改道，例如交子代理、拆小或換做法。','監督自己接手處理。第二次叫醒後再過 10 分鐘仍沒確認收到，而且整個任務停住時，背景監看會通知使用者。'];
    for(const row of coord.open(root).filter(r=>r.disposition)){
      const woke=row.overdue?.misses>0?Math.min(row.overdue.misses,2):0,n=row.state==='assigned'?woke:0;
      const log=[[row.createdAt,'監督分派'],...row.updates.map(u=>[u.at,said[u.operation]||'待核實']),...(woke?[[row.overdue.at,late[woke].replace(' · ','，叫醒')]]:[])];
      issues.push(issue('分線處置 條文 '+safe(row.criterionId),safe(row.owner),n?late[n]:coord.STATES[row.state]||'待核實',
        // A row another lane takes says whose it was in the words of its notice and its label (lane-coordination, R7L-2).
        coord.ACTIONS[row.action]+(row.owner!==row.lane?' · 給 '+safe(row.lane)+' 線的'+coord.ACTIONS[row.action]+'，由 '+safe(row.owner)+' 線接手':'')+' · 事件 '+safe(row.eventId),
        log.sort((a,b)=>at(a[0])-at(b[0])).map(([t,s])=>[stamp(t),s]),
        'cross-lane-work.json',n||row.state==='needsSupervisor'?'danger':'wait',n?help[n]+step.assigned(row):step[row.state]?.(row)));
    }
  }
  for(const [id,b] of Object.entries(delivery.batches||{})){
    const tests=Object.values(delivery.tests||{}).filter(t=>t.batch===id&&!t.cancelled);
    for(const t of tests){
      const results=Object.values(t.results||{});
      if(!results.length&&delivery.current?.[JSON.stringify([b.segment,t.criterion])]!==id)continue;
      const failed=results.some(r=>r.outcome!=='tested');
      const status=failed?'代測未過':results.length?'有代測結果':t.takenAt?'待代測結果':'待接手';
      const log=[[stamp(t.at),'已送代測 · '+version(b.commit)],...results.map(r=>[stamp(r.at),r.outcome==='tested'?'代測已回交':'代測未過'])];
      issues.push(issue('共用環境代測 '+safe(t.criterion),safe(b.lane),status,'版本 '+version(b.commit)+' · '+safe(t.environment),log,'lane-delivery.json',failed?'danger':results.length?'check':'wait'));
    }
  }
  // Every criterion formally accepted and no package in flight or blocked: the task is complete. The formal record
  // decides, so a package delivered back but never merged does not hold an accepted task open.
  const done=contract.criteria.length>0&&contract.criteria.every(c=>p.states[c.id]==='PASS')&&!jobs.some(j=>['inFlight','blocked'].includes(j.cat));
  if(done)for(const l of lanes)if(l.state==='進度待核實')l.state='已完成';
  const latest=lines.slice().sort((a,b)=>b.last-a.last)[0];
  const status=finish==='accepted'?'已結案':paused?'已暫停':lanes.some(l=>l.alert)?'監看異常':finish==='stopped'&&!done?'監看已停止':
    lanes.some(l=>l.active.length)?'有在途登記':lanes.some(l=>l.waiting.length)?'等待接續':done?'已完成':'待核實';
  const starts=lines.flatMap(l=>l.starts);
  const end=at(paused?.at)||now;
  const firstHour=Math.floor(Math.min(end,at(binding.createdAt)||end,...starts)/hour);
  const hours=Array.from({length:Math.floor(end/hour)-firstHour+1},(_,i)=>stamp((firstHour+i)*hour).slice(5,13));
  const series=hours.map(()=>0);
  for(const t of starts)if(t<=end)series[Math.floor(t/hour)-firstHour]++;
  const title=safe(path.basename(binding.projectRoot||root));
  // Conversations whose transcript the collector could not find (telemetry.cjs collect) are in none of the usage totals,
  // so the page says how many there are and how many the supervisor recorded as never having one (telemetry.cjs absent).
  // A record counts as the check before cleanup counts it, under a reason that can still be recorded (V24-11).
  const absent=new Set(events.filter(e=>e.kind==='transcript_absent').map(e=>e.thread)),{recordable}=require('./telemetry-usage.cjs');
  return {...p,title,root:shown(root),platform:safe(binding.platform),hours,series,ended:finish,
    issues,lanes,review:{...review,issues:undefined},...usage(jobs,events),
    transcripts:lost.length?{missing:lost.length,registered:lost.filter(m=>absent.has(m.thread)&&recordable(m.why)).length}:null,
    jobs:jobs.map(({commit,proof,startedAt,registeredAt,collectedAt,main,...j})=>j),
    desc:[status,finish==='accepted'?'任務已結案，背景監看隨之結束':finish==='stopped'?'背景監看已停止':lanes.find(l=>l.waiting.length)?.waiting[0].line||latest.item.state,
      latest.item.name+' · '+latest.item.activity],
    historyKnown:binding.workflowVersion===11&&binding.workflowRevision===4?!!history:finish==='accepted'||!!snapshot?.acceptance?.items};
}
function center(extra=[]){
  const src=source(),cache=new Map(),events=new Map(),dirty=new Set(),archives=new Map(),homes=new Map(),lost=new Map();
  const explicit=extra.map(r=>fs.realpathSync(require('./lanes.cjs').taskRun(path.resolve(r))));
  // Each task keeps its measurements where telemetry.cjs archive({},run) puts them:
  // a named LONG_TASK_TELEMETRY_DIR, a rehearsal's temporary archive or the
  // permanent default. Reading never creates or changes an archive.
  const home=root=>homes.get(root)||homes.set(root,base(root)).get(root);
  function collect(dir){
    const state=archives.get(dir)||archives.set(dir,{cursor:0,key:null,tasks:new Set()}).get(dir);
    const stat=fs.statSync(path.join(dir,'telemetry-v4.sqlite'),{bigint:true,throwIfNoEntry:false});
    const key=[stat?.ino,stat?.mtimeNs,stat?.size].join(':');
    if(state.key===key)return;
    const result=require('./telemetry.cjs').read(null,{archive:dir,after:state.cursor});
    for(const e of result.events){
      if(!events.has(e.task))events.set(e.task,new Map());
      events.get(e.task).set(e.id,e);dirty.add(e.task);state.tasks.add(e.task);
    }
    for(const e of result.conflicts){events.get(e.task)?.delete(e.id);dirty.add(e.task);}
    // Each newer state of a task names its conversations without a transcript, an empty list once all are found again.
    for(const [task,list] of Object.entries(result.missing||{})){
      state.tasks.add(task);
      if(JSON.stringify(lost.get(task)||[])!==JSON.stringify(list)){lost.set(task,list);dirty.add(task);}
    }
    const links=new Map(result.links.map(x=>[x.task+':'+x.thread,x]));
    for(const task of new Set(result.links.map(x=>x.task))){
      for(const e of events.get(task)?.values()||[]){
        const link=links.get(task+':'+e.thread);
        if(link&&e.role==='worker'&&e.pkg!==link.pkg){
          Object.assign(e,{pkg:link.pkg,lane:link.lane});dirty.add(task);
        }
      }
    }
    state.key=key;state.cursor=result.cursor;
  }
  function reset(dir){
    for(const task of archives.get(dir)?.tasks||[]){events.delete(task);lost.delete(task);dirty.add(task);}
    archives.delete(dir);
  }
  function snapshot(known={}){
    const roots=new Set(explicit),registered=new Set(),updated={},versions={},warnings=[];
    if(fs.existsSync(registry()))for(const f of fs.readdirSync(registry()).filter(f=>/^[a-f0-9]{64}\.json$/.test(f))){
      try{
        const {root}=src.get(path.join(registry(),f)).value;
        if(sha(root)+'.json'!==f)throw Error();
        roots.add(root);registered.add(root);
      }catch{warnings.push('監控中心登記 '+f.slice(0,6)+'（'+path.join(registry(),f)+'）讀不到任務目錄，這筆登記的任務沒有顯示。執行 node '+
        path.join(__dirname,'dashboard.cjs')+' unregister '+f.slice(0,6)+' 清除這筆登記，監督下次更新儀表板時會重新登記仍在監督的任務');}
    }
    let unreadable=false;
    for(const dir of new Set([...roots].flatMap(root=>{try{return [home(root)];}catch{unreadable=true;return [];}}))){
      try{collect(dir);}catch{reset(dir);unreadable=true;}
    }
    if(unreadable)warnings.push('用量來源暫時無法核實');
    const now=Date.now();
    for(const root of roots){
      const task=sha(root),key='P'+task.slice(0,12),old=cache.get(task);
      // A registration outlives a deleted or moved task folder. Say so plainly and keep
      // the registration until someone removes it: the folder may only be unmounted.
      if(!fs.existsSync(root)){
        cache.delete(task);
        warnings.push('任務 '+key.slice(1,7)+' 的任務目錄已不存在（'+shown(root)+'），不會再有新進度。'+(registered.has(root)?
          '確認不再需要後，執行 node '+path.join(__dirname,'dashboard.cjs')+' unregister '+key.slice(1,7)+' 清除這筆登記。':'重新啟動監控中心時不要再指定這個目錄。'));
        continue;
      }
      // Journals contribute their complete lines only. A last line still being written
      // waits for the next refresh while the task stays on screen, marked as writing.
      // A complete line that is not a record is named with its line number while the rest stays on screen.
      const signatures=new Map(),partial=new Set(),broken=new Map();
      function read(name){
        const value=src.get(path.join(root,name));
        signatures.set(name,value?.sig);
        if(value?.partial)partial.add(name);
        if(value?.bad?.length)broken.set(name,value.bad);
        return value?.value;
      }
      try{
        if(!old||dirty.has(task)||old.hour!==Math.floor(now/hour)||[...old.signatures].some(([name,sig])=>src.get(path.join(root,name))?.sig!==sig)){
          for(const name of ['contract.json','contract-amendments.jsonl','contract-commit.json'])read(name);
          const p=project(root,read,[...(events.get(task)?.values()||[])].sort((a,b)=>at(a.at)-at(b.at)),now,lost.get(task)||[]);
          if(partial.size)p.desc[0]='來源寫入中';
          const hash=sha(JSON.stringify(p));
          cache.set(task,{p,hash,signatures,hour:Math.floor(now/hour),partial:[...partial],broken:[...broken]});
        }
        const {hash,p,partial:writing,broken:damaged}=cache.get(task);
        for(const name of writing)warnings.push('任務 '+key.slice(1,7)+' 來源寫入中（'+name+' 最後一行尚未寫完），先顯示已寫完的紀錄');
        for(const [name,lines] of damaged)warnings.push('任務 '+key.slice(1,7)+' 的 '+name+' 第 '+lines.join('、')+' 行不是完整的紀錄，畫面略過這幾行，其餘照常顯示。'+
          '只改這幾行，中斷的半行刪掉，同一行裡接在後面的完整紀錄留下來自成一行，或把整行改成完整正確的紀錄，其他行不要動');
        versions[key]=hash;
        if(known[key]!==hash)updated[key]=p;
      }catch(err){
        cache.delete(task);
        warnings.push('任務 '+key.slice(1,7)+(err.file?' 的 '+path.relative(root,err.file)+' 不是完整有效的 JSON，這案暫時無法顯示。核對這個檔的原件，改回有效的 JSON 後會自動恢復顯示':
          ' 的紀錄這次讀不成畫面，這案暫時不顯示，下一輪更新會重讀。一直出現時請監督核對任務目錄 '+shown(root)+' 的 binding.json、contract.json 與派工快照'));
      }
    }
    dirty.clear();
    return {updated,versions,warnings,time:stamp(now)};
  }
  return {snapshot,bytes:src.bytes};
}
// Remove one registration on request. The monitoring center never removes one by
// itself: a missing folder can be an unmounted drive or a folder being moved.
function unregister(target){
  const dir=registry(),files=fs.existsSync(dir)?fs.readdirSync(dir).filter(f=>/^[a-f0-9]{64}\.json$/.test(f)):[];
  if(typeof target!=='string'||!target.trim())throw Error('請指定監控中心警示裡的任務代碼或任務目錄路徑，例如 node dashboard.cjs unregister 1a2b3c');
  const code=/^[a-f0-9]{5,64}$/i.test(target)?target.toLowerCase():null;
  const forms=code?[]:[path.resolve(target),require('./notify.cjs').realPath(target)];
  const stored=f=>{try{return JSON.parse(fs.readFileSync(path.join(dir,f))).root;}catch{return null;}};
  const hits=files.filter(f=>code?f.startsWith(code):forms.some(p=>sha(p)+'.json'===f||stored(f)===p));
  if(!hits.length)throw Error('找不到符合「'+target+'」的監控中心登記（'+dir+'）。請用監控中心警示裡的任務代碼，或任務目錄的完整路徑。');
  if(code&&hits.length>1)throw Error('任務代碼 '+code+' 對到 '+hits.length+' 筆登記，請多給幾碼或改用任務目錄的完整路徑。');
  return {registry:dir,removed:hits.map(f=>{
    const root=stored(f);
    fs.unlinkSync(path.join(dir,f));
    const live=typeof root==='string'&&fs.existsSync(root);
    return {code:f.slice(0,6),root,...(live?{note:'任務目錄仍存在，監督下次更新儀表板時會再登記；要停止顯示請先結束這個任務的監督。'}:{})};
  })};
}
function serve(roots=[]){
  const monitor=center(roots),prefix='/'+crypto.randomBytes(24).toString('hex')+'/';
  const server=http.createServer((req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader('X-Frame-Options','DENY');res.setHeader('X-Content-Type-Options','nosniff');
    const host='127.0.0.1:'+server.address().port;
    if(req.headers.host!==host||req.method!=='GET'||!req.url.startsWith(prefix)||req.headers.origin&&req.headers.origin!=='http://'+host)return res.writeHead(403).end();
    try{
      const url=new URL(req.url,'http://'+host);
      const route=url.pathname.slice(prefix.length);
      if(route===''||route==='dashboard.js'){
        res.setHeader('Content-Type',route?'text/javascript; charset=utf-8':'text/html; charset=utf-8');
        return res.end(fs.readFileSync(path.join(__dirname,route||'dashboard.html')));
      }
      if(route==='data'){
        res.setHeader('Content-Type','application/json; charset=utf-8');
        return res.end(JSON.stringify(monitor.snapshot(Object.fromEntries(url.searchParams))));
      }
      res.writeHead(404).end();
    }catch{res.writeHead(503).end();}
  });
  server.listen(0,'127.0.0.1',()=>{server.url='http://127.0.0.1:'+server.address().port+prefix;console.log(server.url);});
  return server;
}
module.exports={center,register,unregister,serve,progress,usage,rework};
