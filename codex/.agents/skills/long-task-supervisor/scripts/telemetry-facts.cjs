// Project workflow records onto an allowlist. In particular, do not retain
// execution commands, prompts, receipts in plaintext, or absolute paths.
'use strict';
const fs=require('node:fs'),path=require('node:path');
const {sha,encode,need}=require('./telemetry-store.cjs');
const key=x=>x?sha(String(x)).slice(0,32):undefined;
const id=x=>x==null?undefined:typeof x==='string'&&/^[\p{L}\p{N}_.:-]+$/u.test(x)&&!/^(sk-|bearer|ghp_|github_pat_|eyJ.*\.)/i.test(x)?x:key(encode(x));
const ids=xs=>Array.isArray(xs)?xs.map(id):undefined;
const iso=x=>Number.isFinite(typeof x==='number'?x:Date.parse(x))?new Date(x).toISOString():null;
const fields=p=>({pkg:id(p.id),segment:id(p.segment),acceptanceIds:ids(p.acceptanceIds),action:id(p.segmentAction),
  candidate:id(p.commit||p.workspace?.base),batch:id(p.batchId),category:id(p.category||p.deliveryRole||p.segmentAction),defects:Array.isArray(p.defects)?p.defects.map(key):undefined,
  environment:id(p.environment),difficulty:id(p.difficulty)});
function collectFacts(root,binding,checkpoint,emit,problems,full){
  const sources=checkpoint.sources||={},seen=new Set(),times=new Map();
  // Append-only logs: consume only complete lines from a fixed prefix.
  // Recheck the full prefix hash before cleanup, even on an unchanged inode.
  // An unterminated last line stays for the next pass: its writer may still be
  // appending. Everything before it is collected and checkpointed now, and the
  // pending tail is reported as partial_line until a newline completes it.
  // A record the reader cannot understand, such as a row without a field it needs
  // or a complete line that is not JSON, is skipped and reported as malformed until
  // its source changes. The rest of the source and every other source are still
  // collected. A deliberate check (need) still stops the whole pass.
  // A journal keeps the numbers of its unreadable lines (bad) and a hash chain of the readable lines before, between and
  // after them. The person may delete or rewrite exactly those lines. The next pass then finds every collected line still
  // in place and in order, records the repair (source_repaired) and reads the journal again. A collected line that
  // changed or went missing still stops. Until 2026-12-18 no repair could pass, so cleanup stayed blocked (r4_measure 1).
  function scan(lane,name,visit,always=false){
    const source=lane==='main'?name:'lanes/'+lane+'/'+name;
    const file=path.join(root,source),prev=sources[source];
    if(!fs.existsSync(file))return;
    need(fs.realpathSync(file)===file,'量測來源不得連到工作目錄以外');
    const stamp=()=>{const s=fs.statSync(file,{bigint:true});return [s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':');};
    const identity=stamp();
    seen.add(source);
    if(!full&&!always&&identity===prev?.identity){
      if(prev.pending)problems.push('partial_line:'+source);
      if(prev.malformed)problems.push('malformed:'+source);
      return;
    }
    const lines=name.endsWith('.jsonl'),size=fs.statSync(file).size;
    const old=lines&&prev?prev.size:0,repairable=lines&&prev?.bad?.length>0;
    // A collected line that is gone or differs stops the pass. The message says which of the two kept() found and
    // where, with the line numbers of the last collection as the malformed message gives them. The file size alone
    // misleads, since deleting a torn fragment shortens a file whose other lines may have been edited (r5_measure 備註 2).
    function lost(where){
      const at=!where?'行':where.to>where.from?'第 '+where.from+'～'+where.to+' 行裡有行':'第 '+where.from+' 行';
      return (where?.missing??size<old)?'量測原始事件遭截斷 '+source+'，已收進量測的'+at+'被刪掉。把這些行還原後再重新採集':
        '量測歷史原件摘要改變 '+source+'，已收進量測的'+at+'被改動或調換順序。把這些行還原後再重新採集，只有量測列出的不完整行'+
        (repairable?'（第 '+prev.bad.map(b=>b.line).join('、')+' 行）':'')+'可以刪改';
    }
    // A checkpoint written before line numbers were kept reads its journal once from the start.
    let offset=full||!prev?.sha256Prefix||lines&&prev.lineCount==null||size<old?0:old;
    // Hash exactly the previous byte count. A rewritten longer line need not have a newline at the old offset.
    function load(){
      const bytes=Buffer.alloc(size-offset),fd=fs.openSync(file,'r'),hash=require('node:crypto').createHash('sha256');
      try{
        for(let pos=0,block=Buffer.alloc(Math.min(offset,262144));pos<offset;){
          const count=fs.readSync(fd,block,0,Math.min(block.length,offset-pos),pos);
          need(count>0,'量測來源讀取中變動');
          hash.update(block.subarray(0,count));pos+=count;
        }
        for(let n=0;n<bytes.length;){
          const count=fs.readSync(fd,bytes,n,bytes.length-n,offset+n);
          need(count>0,'量測來源讀取中變動');n+=count;
        }
      }finally{fs.closeSync(fd);}
      return {bytes,hash};
    }
    let {bytes,hash}=load();
    if(offset&&hash.copy().digest('hex')!==prev.digest){offset=0;({bytes,hash}=load());}
    need(identity===stamp(),'量測來源讀取中變動');
    let repaired=false;
    if(lines&&!offset&&old){
      const prefix=bytes.subarray(0,old);
      let digest=sha(prefix);
      // Earlier V4 captures used a rolling hash of complete lines.
      // Migrate only a byte-exact prefix, never an unterminated replacement.
      if(!prev.sha256Prefix&&digest!==prev.digest){
        digest='';
        for(let pos=0;pos<old;){
          const end=prefix.indexOf(10,pos);
          if(end<0)break;
          digest=sha(digest+sha(prefix.subarray(pos,end+1)));pos=end+1;
        }
      }
      if(size<old||prefix[old-1]!==10||digest!==prev.digest){
        // A checkpoint from before line numbers were kept has no stretches to compare.
        const where=prev.open?kept(bytes,prev):undefined;
        need(repairable&&where===null,lost(where));
        repaired=true;
      }
    }
    const done=lines?bytes.lastIndexOf(10)+1:bytes.length,pending=bytes.length-done;
    const digest=hash.update(bytes.subarray(0,done)).digest('hex');
    let buffer=null,failures=0;
    const put=(kind,at,uid,details,raw)=>{const row=[kind,at,uid,{lane,...details},source,sha(raw)];if(buffer)buffer.push(row);else emit(...row);};
    // put.each reads the rows of one record one by one, so a bad row skips only itself, including what it put before failing.
    put.each=(list,read)=>{
      let ok=true;
      for(const x of list){
        const outer=buffer;buffer=[];
        try{read(x);for(const row of buffer)outer?outer.push(row):emit(...row);}
        catch(error){if(!(error instanceof TypeError||error instanceof SyntaxError))throw error;failures++;ok=false;}
        finally{buffer=outer;}
      }
      return ok;
    };
    if(repaired)put('source_repaired',Date.now(),prev.digest,{lines:prev.bad.map(b=>b.line)},prev.digest);
    // Line numbers count every line, as an editor shows them. Blank lines carry no record and stay out of the chain.
    const book=offset?{lineCount:prev.lineCount,open:prev.open,bad:[...prev.bad]}:{lineCount:0,open:{count:0,chain:''},bad:[]};
    if(lines){
      for(let pos=0;pos<done;){
        const end=bytes.indexOf(10,pos);
        const line=bytes.subarray(pos,end+1);
        book.lineCount++;
        if(line.toString().trim()){
          const h=sha(line),{open}=book;
          if(put.each([line],l=>visit(JSON.parse(l),put,l)))book.open={count:open.count+1,chain:sha(open.chain+h),first:open.first??h};
          else{book.bad.push({line:book.lineCount,hash:h,...open});book.open={count:0,chain:''};}
        }
        pos=end+1;
      }
    }else{
      put.each([bytes],b=>visit(JSON.parse(b),put,b));
    }
    const malformed=lines?book.bad.length:failures;
    if(pending)problems.push('partial_line:'+source);
    if(malformed)problems.push('malformed:'+source);
    sources[source]={identity,size:offset+done,digest,sha256Prefix:lines,...(lines?book:{}),...(pending?{pending}:{}),...(malformed?{malformed}:{})};
  }
  // Whether every line collected before is still in the journal and in order. Only the lines reported as unreadable
  // (prev.bad) may be gone or rewritten, into any number of lines, and new lines may follow the last collected one.
  // Null when they are. Otherwise the first stretch of collected lines that no longer fits, numbered as at the last
  // collection, and whether collected lines are gone. They are when, setting aside listed lines still as they were,
  // fewer lines remain than were collected. Otherwise a collected line holds other content.
  function kept(bytes,prev){
    const hashes=[];
    for(let pos=0,end;(end=bytes.indexOf(10,pos))>=0;pos=end+1){
      const line=bytes.subarray(pos,end+1);
      if(line.toString().trim())hashes.push(sha(line));
    }
    const fits=(part,j)=>{
      if(j+part.count>hashes.length)return false;
      let chain='';
      for(let k=j;k<j+part.count;k++)chain=sha(chain+hashes[k]);
      return chain===part.chain;
    };
    let at=0;
    for(const [i,part] of [...prev.bad,prev.open].entries()){
      if(!part.count)continue;
      // The lines before the first unreadable one start the journal. Later runs may follow replacement lines.
      let j=i?hashes.indexOf(part.first,at):at;
      while(j>=0&&!fits(part,j))j=i?hashes.indexOf(part.first,j+1):-1;
      if(j<0){
        const listed=new Set(prev.bad.map(b=>b.hash)),collected=[...prev.bad,prev.open].reduce((n,p)=>n+p.count,0);
        return {from:i?prev.bad[i-1].line+1:1,to:i<prev.bad.length?prev.bad[i].line-1:prev.lineCount,missing:hashes.filter(h=>!listed.has(h)).length<collected};
      }
      at=j+part.count;
    }
    return null;
  }
  const bindingBytes=fs.readFileSync(path.join(root,'binding.json'));
  need(encode(binding)===encode(JSON.parse(bindingBytes)),'量測中任務綁定變動');
  emit('opened',binding.createdAt,'opened',{lane:'main',project:key(binding.projectRoot)},'binding.json',sha(bindingBytes));
  scan('main','contract.json',(c,put,raw)=>{
    if(binding.contractSha256)need(sha(raw)===binding.contractSha256,'量測契約與綁定不符');
    put('contract',binding.createdAt,'contract',{acceptanceIds:ids(c.criteria?.map(x=>x.id))},raw);
  });
  scan('main','contract-amendments.jsonl',(x,put,raw)=>put('amendment',x.at,x.id||sha(raw),{eventId:id(x.id)},raw));
  const pause=(r,put,raw)=>{
    put('paused',r.at,r.at,{},raw);
    if(r.resumedAt)put('resumed',r.resumedAt,r.at,{},raw);
  };
  scan('main','PAUSED.json',pause);
  scan('main','pause-history.jsonl',pause);
  scan('main','action-reservations.json',(rows,put)=>{
    put.each(rows,r=>{
      const lane=fs.realpathSync(r.run)===root?'main':path.basename(r.run);
      const o=r.observed||{},base={...fields(r.item),lane:id(lane),attempt:id(r.attemptId),pkg:id(r.id)};
      for(const [kind,at] of Object.entries({ready:r.readyAt,reserved:r.reservedAt,launched:r.launchedAt,proof:r.proof?.at,
        created:o.createdAt,started:o.startedAt,registered:r.registeredAt,collected:r.collectedAt,cancelled:r.cancelledAt})){
        if(!at)continue;
        const extra=['created','started','registered'].includes(kind)?{thread:key(o.agentId),turn:key(o.turnId),model:id(o.model)}:
          kind==='proof'?{workspace:key(r.proof.workspace),observedVersion:id(r.proof.version),receipt:key(r.proof.receipt)}:{};
        put(kind,at,r.attemptId,{...base,...extra},encode(r));
      }
    });
  });
  scan('main','test-batches.json',(state,put)=>{
    for(const b of state.batches){
      const base={batch:id(b.batchId),candidate:id(b.commit),environment:id(b.environment),target:key(b.target)};
      const questions=new Map(b.cases.map(c=>[c.id,c]));
      for(const c of b.cases)put('question',b.at,[b.batchId,c.id],{...base,question:id(c.id),acceptanceIds:ids(c.criteria),
        dependsOn:ids(c.dependsOn),previousBatchId:id(b.previousBatchId),feature:key(c.feature),expected:key(c.expected)},encode(c));
      for(const x of [...b.results,...b.conflicts]){
        put('result',x.at,[b.batchId,x.id],{...base,question:id(x.id),acceptanceIds:ids(questions.get(x.id)?.criteria),
          outcome:id(x.outcome),real:typeof x.real==='boolean'?x.real:undefined,sampleSources:ids(x.sampleSources),
          reusedFrom:id(x.reusedFrom),blockedBy:id(x.blockedBy),defect:key(x.defect),receipt:id(x.proof?.sha256)},encode(x));
      }
      for(const x of b.exceptions)put('exception',x.at,[b.batchId,x.exceptionId],{...base,reason:id(x.kind),scope:ids(x.scope),defect:key(x.defect),
        receipt:id(x.proof?.sha256),owner:key(x.owner)},encode(x));
    }
  });
  function deployment(r,put,raw,check=false){
    const kind=check?'deploy_check':r.kind;
    need(['build_started','build_failed','build','build_reused','deploy_attempt','deploy_check','deploy_success',
      'deploy_failure','deploy_unknown','deploy_restored','deploy_reserved','deploy_return','deploy_not_started','external_review','external_observed'].includes(kind),'未識別部署事件');
    put(kind,r.at,r.eventId||r.checkId||sha(raw),{eventId:id(r.eventId),segment:id(r.segment),lane:id(r.lane)||'main',
      candidate:id(r.commit),batch:id(r.batchId),target:key(r.target),environment:id(r.environment),build:id(r.buildId),
      artifact:id(r.artifactSha256),receipt:id(r.readbackSha256||r.sha256),outcome:id(r.outcome),observation:id(r.observation),check:id(r.checkId),attempt:id(r.attemptId),ok:typeof r.ok==='boolean'?r.ok:undefined},raw);
  }
  scan('main','deployment-events.jsonl',deployment);
  scan('main','deploy-checks.jsonl',(r,put,raw)=>deployment(r,put,raw,true));
  scan('main','smoke-runs.jsonl',(r,put,raw)=>put('smoke',r.finishedAt||r.at,r.id,{batch:id(r.batchId),candidate:id(r.commit),
    segment:id(r.segment),questions:ids(r.scenarios?.map(x=>x.id)),startedAt:iso(r.startedAt)},raw));
  scan('main','lane-handoffs.jsonl',(r,put,raw)=>put('handoff',r.at,r.eventId,{eventId:id(r.eventId),receipt:key(r.messageId)},raw));
  // Section delivery receipts (lane-delivery.cjs). Each timestamp is written once by
  // its own step, so an event never changes after it is collected. A ready delivery
  // without its own environment waits for the integration line's take; a shared test
  // waits for its take, and its result waits for the section's acknowledgement.
  scan('main','lane-delivery.json',(s,put)=>{
    const base=b=>({lane:id(b.lane)||'main',segment:id(b.segment),candidate:id(b.commit),delivery:id(b.id),environment:id(b.environment)});
    for(const b of Object.values(s.batches||{})){
      const info={...base(b),acceptanceIds:ids(b.criteria)};
      put('delivery_opened',b.at,b.id,info,encode([b.id,b.at]));
      if(b.readyAt)put('delivery_ready',b.readyAt,b.id,{...info,handoff:b.lane!=='main'&&!b.environment},encode([b.id,b.readyAt]));
      if(b.takenAt)put('delivery_taken',b.takenAt,b.id,info,encode([b.id,b.takenAt]));
      for(const [k,r] of Object.entries(b.reports||{}))if(r.at)
        put('delivery_report',r.at,[b.id,k],{...base(b),acceptanceIds:ids(r.criteria),category:id(r.kind)},encode([b.id,k,r.at]));
    }
    for(const t of Object.values(s.tests||{})){
      const info={...base(s.batches?.[t.batch]||{id:t.batch}),environment:id(t.environment),test:id(t.id),acceptanceIds:ids([t.criterion])};
      put('shared_requested',t.at,t.id,info,encode([t.id,t.at]));
      if(t.takenAt)put('shared_taken',t.takenAt,t.id,info,encode([t.id,t.takenAt]));
      for(const [k,x] of Object.entries(t.results||{}))put('shared_result',x.at,[t.id,k],{...info,result:id(k),outcome:id(x.outcome)},encode([t.id,k,x.at]));
      for(const [k,x] of Object.entries(t.acknowledged||{}))
        put('shared_ack',x.at,[t.id,k],{...info,result:id(k),usable:typeof x.usable==='boolean'?x.usable:undefined},encode([t.id,k,x.at]));
    }
  });
  function resolved(x,put,lane){
    const e=x.event,d=x.decision;
    if(!e?.id)return;
    const info={eventId:id(e.id),candidate:id(e.revision),eventKind:id(e.kind)};
    put('pending',e.at||e.writtenAt,e.id,info,encode(e));
    if(!d||!x.resolvedAt)return;
    const at=x.resolvedAt;
    times.set(e.id,{at,lane});
    put('decision',at,e.id,{...info,disposition:id(d.disposition),receipt:id(x.decisionSha256)},encode(x));
    for(const r of d.packageRulings||[]){
      const result={...info,pkg:id(r.id),accepted:ids(r.accepted),failed:ids(r.failed),remaining:ids(r.remaining)};
      put('ruling',at,[e.id,r.id],result,encode(r));
    }
    for(const q of d.qualityFindings||[]){
      const file=q.evidence?.path;
      if(!['false_block','false_pass','missed_test','recurrence','unregistered_deploy'].includes(q.kind)||!q.pkg||!q.criterionId||
        !file||!path.isAbsolute(file)||!fs.existsSync(file)||!binding.allowedRoots?.some(r=>fs.existsSync(r)&&
          require('./guard.cjs').inside(fs.realpathSync(file),fs.realpathSync(r)))||!fs.statSync(file).isFile()||
          sha(fs.readFileSync(file))!==q.evidence.sha256){problems.push('quality_evidence:'+id(e.id));continue;}
      put(q.kind,at,[e.id,q.pkg,q.criterionId,q.evidence.sha256],{...info,pkg:id(q.pkg),acceptanceIds:[id(q.criterionId)],receipt:q.evidence.sha256},encode(q));
    }
    if(d.disposition==='accept'&&/^[a-f0-9]{64}$/.test(d.humanQA?.id)){
      const receipt=d.humanQA.id;
      scan(lane,'human-qa/'+receipt+'.json',(ticket,save,raw)=>{
        if(ticket.openedAt)save('human_started',ticket.openedAt,e.id,info,raw);
        const native=!ticket.external&&require('./acceptance-protocol.cjs').humanMessage(binding,ticket.session,ticket.choice,
          {since:Date.parse(ticket.openedAt),until:Date.parse(at),exact:true});
        const completed=native?.at||ticket.external?.at;
        if(completed)save('human_completed',completed,e.id,{...info,receipt},raw);
        else problems.push('human_timestamp:'+receipt);
      });
    }
  }
  for(const {id:lane,run} of require('./lanes.cjs').all(root)){
    need(lane==='main'||/^[A-Za-z0-9_-]+$/.test(lane)&&fs.realpathSync(run)===path.join(root,'lanes',lane),'量測執行線路徑不符');
    scan(lane,'watch-incidents.json',(state,put)=>{
      for(const e of state.events||[])for(const stage of ['detected','attempted','received','closed']){
        const at=e[stage+'At'];
        if(at)put('watch_'+stage,at,[e.id,at],{eventId:id(e.id),since:iso(e.since)},encode(e));
      }
    });
    for(const name of fs.readdirSync(run).filter(n=>/^wait-report-[a-f0-9]{32}-\d+\.json$/.test(n))){
      scan(lane,name,(r,put,raw)=>put('wait_check',r.at,[r.checkId,r.checkedThrough],{check:id(r.checkId),
        through:iso(r.checkedThrough),deadline:iso(r.resourceDeadline),next:iso(r.nextCheck),outcome:id(r.status)},raw));
    }
    scan(lane,'dispatch-history.jsonl',(r,put,raw)=>{
      put('dispatch',r.at,sha(raw),{capacity:Number.isInteger(r.capacity)?r.capacity:undefined,free:Number.isInteger(r.free)?r.free:undefined,eligible:ids(r.eligible),ready:ids(r.ready),
        blocked:ids(r.blocked),inFlight:ids(r.inFlight?.map(x=>x.id)),blockedKinds:Object.fromEntries(
          Object.entries(r.blockedKinds||{}).map(([k,v])=>[id(k),id(v)]))},raw);
      for(const v of r.verdicts||[])put('collection',v.at||r.at,[v.pkg,v.at||r.at],{
        pkg:id(v.pkg),outcome:id(v.kind),acceptanceIds:ids(v.acceptanceIds)},raw);
    });
    const snapshot=binding.dispatchAudit?.snapshot||'dispatch.json';
    need(path.basename(snapshot)===snapshot,'量測快照路徑無效');
    scan(lane,snapshot,(s,put)=>{
      for(const [state,list] of Object.entries(s.packages||{}))for(const p of list){
        put('package',s.updatedAt,[p.id,s.updatedAt],{...fields(p),state:id(state),blockKind:state==='blocked'?id(p.kind):undefined},encode(p));
        if(p.submission&&p.submittedAt)put('submitted',p.submittedAt,[p.id,p.submission.revision,p.submittedAt],
          {pkg:id(p.id),candidate:id(p.submission.revision),acceptanceIds:ids(p.submission.criteria)},encode(p.submission));
      }
    });
    const reviews=checkpoint.reviews||={};
    scan(lane,'review-starts.jsonl',(r,put,raw)=>{
      const k=sha(encode([lane,r.eventId]));
      if(!reviews[k]||iso(r.at)<reviews[k]){
        reviews[k]=iso(r.at);
        put('review_started',r.at,r.eventId,{eventId:id(r.eventId)},raw);
      }
    });
    scan(lane,'daemon-state-archive.jsonl',(r,put)=>{if(r.field==='resolved')resolved(r.value,put,lane);});
    scan(lane,'daemon-state.json',(s,put)=>{
      if(s.pending)resolved({event:s.pending},put,lane);
      for(const x of Object.values(s.resolved||{}))resolved(x,put,lane);
      if(s.acceptedAt)put('task_accepted',s.acceptedAt,s.acceptedAt,{},encode(s.acceptedAt));
    });
  }
  scan('main','acceptance-history.jsonl',(r,put,raw)=>{
    const facts={attempt:id(r.attemptId||r.id),pkg:id(r.packageId),acceptanceIds:ids([r.criterionId]),candidate:id(r.revision),outcome:id(r.outcome)};
    if(r.kind==='attempt')put('attempt',r.finishedAt,[r.criterionId,r.id],{...facts,question:id(r.caseId),startedAt:iso(r.startedAt)},raw);
    if(r.kind==='verdict')put('verdict',r.at,sha(raw),{...facts,eventId:id(r.eventId),origin:id(r.source)},raw);
    // Expert consultation and research steps (rework.cjs): only the step and its
    // criterion. Questions, answers and decision text stay in the task directory.
    if(r.kind==='decide'||r.kind==='reset'&&r.mode==='research'||r.kind==='research-experiment')
      put('expert',r.at,sha(raw),{acceptanceIds:ids([r.criterionId]),action:id(r.kind)},raw);
    if(r.kind==='adjudicated'){
      const owner=times.get(r.eventId);
      for(const pkg of r.packageIds||[r.packageId])put(r.status==='PASS'?'accepted':'rejected',r.at||owner?.at,[r.eventId,r.criterionId,pkg],
        {...facts,pkg:id(pkg),eventId:id(r.eventId),lane:id(r.lane)||owner?.lane},raw);
    }
  });
  for(const name of Object.keys(sources))if(!seen.has(name)&&!name.startsWith('human-qa/')&&!name.includes('/human-qa/')){
    if(name==='PAUSED.json'&&seen.has('pause-history.jsonl'))delete sources[name];
    else problems.push('source_missing:'+name);
  }
}
module.exports={collectFacts,iso,id};
