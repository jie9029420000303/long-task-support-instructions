'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const text=x=>typeof x==='string'&&x.trim(),need=(ok,m)=>{if(!ok)throw Error(m);};
const sha=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
function criterion(c){
  need(typeof c.mainPath==='boolean',c.id+'：鎖約前標明 mainPath 主動線');
  if(c.mainPath===false)need(Array.isArray(c.protectedBy)&&c.protectedBy.every(x=>['safety','production','commitment','law'].includes(x)),c.id+'：非主動線明列不可延後原因 protectedBy，無則 []');
  if(c.restriction||c.premise!==undefined)need(text(c.premise),'限制要寫適用前提');
}
function lock(contract){
  contract.criteria.forEach(criterion);
  const keys=new Set();
  for(const p of contract.principles||[]){
    need(text(p.id)&&!keys.has(p.id)&&text(p.quote)&&Array.isArray(p.scope)&&p.scope.length&&p.scope.every(id=>id==='*'||contract.criteria.some(c=>c.id===id)),'通則帳逐筆寫唯一編號、Jay 原話及適用條文或 *');
    keys.add(p.id);
  }
}
// Punctuation supplies an index into the original. It never changes the unit of judgement.
function clauses(contract){
  return contract.criteria.map(({id,requirement,source,verify,premise})=>({id,source,requirement,verify,premise,
    sentences:[...requirement.matchAll(/[^。！？；\n]+[。！？；]?/gu)].map(m=>({at:m.index,quote:m[0]}))}));
}
function compare(contract,entry,ids){
  for(const p of contract.principles||[])if(p.scope.includes('*')||!ids?.length||p.scope.some(i=>ids.includes(i))){
    const r=entry.principleReview?.find(r=>r.id===p.id);
    need(['match','conflict'].includes(r?.result)&&text(r.reason),'逐條對照通則 '+p.id+' '+p.quote);
  }
  const changed=entry.changedPremises||[];
  for(const c of contract.criteria)if(c.premise&&changed.includes(c.premise))
    need(entry.reconsidered?.some(r=>r.id===c.id&&text(r.reason)),'前提異動，重審 '+c.id+' '+c.premise);
}
// A time or date counts only when it stands alone (V4 S4-2). A letter or digit, or a letter joined by - or _, right before
// it marks an identifier (sha256:04a5…, a commit, claude-haiku-5-5). After a time only a digit does, so 3:30pm and 10:00Z
// count. After a date a letter, digit, - or _ does, so the 7530-8 in a UUID …-7530-8dca-… stays out. Units, words as before.
const quantified=/(?:(?<![A-Za-z0-9]|[A-Za-z][-_])\d{1,2}[:：]\d{2}(?!\d)|(?<![A-Za-z0-9]|[A-Za-z][-_])\d{1,4}[\/-]\d{1,2}(?![\w-])|\d+(?:\.\d+)?\s*(?:分鐘|小時|秒|天|週|時|分|次|筆|日|%|％)|今天|明天|今晚|明早|期限|截止|門檻|最多|至少|不得超過)/;
function sourced(value,entry,contract){
  if(!text(value))return value;
  const bases=Array.isArray(entry?.bases)?entry.bases:[],missing=[],weak=[];
  const out=value.split(/(?<=[。！？；\n])/u).map(x=>{
    if(!quantified.test(x))return x;
    const a=bases.find(b=>b?.sentence===x.trim().replace(/^監督提議、未經 Jay 決定：/,''));
    if(!a){missing.push(x.trim());return x;}
    if(a.kind==='proposal')return x.trim().startsWith('監督提議、未經 Jay 決定')?x:'監督提議、未經 Jay 決定：'+x;
    if(!(['jay','amendment','dashboard'].includes(a.kind)&&text(a.source)))weak.push(x.trim());
    return x;
  }).join('');
  // Every sentence that still needs a source is named in one refusal (V4 N10). The refusal also says where the source goes
  // (A7-N1, suite-5), so the supervisor adds every source in one pass without reading this file.
  const gaps=[...(missing.length?['時間或門檻須逐句附來源：'+missing.join(' ')]:[]),...(weak.length?['須附 Jay 原話、修訂編號或儀表板實測依據：'+weak.join(' ')]:[])];
  const named=gaps.join('。');
  need(!gaps.length,named+(/[。！？；]$/u.test(named)?'':'。')+'請在 bases 陣列為每個點名的句子附一筆 {sentence,kind,source}，出處寫進句子本身不算數。'+
    'sentence 連句尾標點照抄那一句，kind 填 jay、amendment、dashboard 或 proposal。前三種要在 source 寫 Jay 原話、修訂編號或儀表板實測依據，'+
    'proposal 表示監督提議，該句會標成「監督提議、未經 Jay 決定」');
  return out;
}
function amendment(contract,input){
  compare(contract,input,input.changes?.map(c=>c.id));
  for(const c of input.changes||[]){
    if(['add','replace'].includes(c.action))criterion(c);
    need(text(c.replaces),'修訂須說明取代或保留的既有機制');
    // Journal the exact user-authorized wording. A proposal cannot amend a contract.
    for(const value of [c.instruction,c.requirement,c.verify])if(value&&quantified.test(value)&&!input.authority?.quote?.includes(value)){
      need(!input.bases?.some(b=>b.kind==='proposal'),'監督提議不能直接修約');sourced(value,input,contract);
    }
  }
}
// The fields a V4 decision may carry (V4 F6): a misspelt optional field would otherwise be dropped without a word.
// principleReview, changedPremises and reconsidered belong to amendments and pending-decision answers, never to a decision.
const DECISION_FIELDS=['eventId','disposition','reply','reason','instruction','revision','results','contractStateSha256','laneClose',
  'packageRulings','progressCheck','wait','collectionNote','expertModel','expertArchive','humanQA','backlogApproval','evidenceReuse',
  'unblockResearch','qualityFindings','bases','model','executorModel','subagentModel','supervisorModel','delivery','laneDelivery',
  'wholeRunPauseSource','pendingApprovals','laneDispositions'];
const kind=v=>v===undefined?'未填':v===null?'null':Array.isArray(v)?'陣列':typeof v==='object'?'物件':typeof v==='string'?'字串':typeof v;
// Every gap of a decision is named in one refusal (V4 N10), so the supervisor fixes the draft once.
// run: the run folder, read for the packages a registered submission needs a ruling for. Optional.
// sent: the answer already went out. What its laneClose points at was checked before the send (V4 N11) and is not checked
// again: a ruling the executor has is not taken back for a file removed since (r4 2A). Optional.
function decision(config,contract,event,d,run,sent){
  const flow=require('./watch-flow.cjs'),lowModel=require('./work-package.cjs').lowModel,problems=[];
  const take=work=>{try{work();}catch(error){problems.push(error.message);}};
  const v4=config.workflowVersion===11&&config.workflowRevision===4;
  if(v4){const extra=require('./work-package.cjs').unknownFields('裁決',d,DECISION_FIELDS);if(extra)problems.push(extra);}
  const close=flow.closeProblems(d.laneClose);
  problems.push(...close,...(v4&&!sent?flow.closeContent(d.laneClose):[]));
  const rulings=Array.isArray(d.packageRulings)?d.packageRulings:[];
  if(d.packageRulings!==undefined&&!Array.isArray(d.packageRulings))
    problems.push('packageRulings 須為陣列 [{id,accepted,failed,remaining}]，每個送審工作包一筆，收到 '+kind(d.packageRulings));
  if(config.workflowRevision===4&&d.laneClose?.status==='closed'){
    if(rulings.some(r=>r?.remaining?.length||r?.failed?.length))problems.push('分段尚有退修或待補，請用 reply 或 reject 並保留執行線待辦');
    if(d.disposition==='accept'&&d.packageRulings)problems.push('分段採認用 reply 加 packageRulings，accept 僅供全案結案');
  }
  if([d,d.instruction,...rulings].some(x=>x&&typeof x==='object'&&[x.model,x.executorModel,x.subagentModel,x.supervisorModel].some(lowModel)))
    problems.push('監督指定模型不得低於 Sonnet');
  if(d.disposition==='accept'&&['working','waiting'].includes(d.laneClose?.status))
    problems.push('尚有執行線待辦，不能結案：accept 要等 laneClose.status 為 closed，收到 '+d.laneClose.status);
  if(['reply','reject'].includes(d.disposition)&&!text(d.reply))problems.push('Missing specific reply：reply 與 reject 要附給執行端看的具體回覆 reply');
  take(()=>{if(d.reply)d.reply=sourced(d.reply,d,contract);});
  for(const key of ['what','doneWhen'])take(()=>{if(d.instruction?.[key])d.instruction[key]=sourced(d.instruction[key],d,contract);});
  // A shared review of several lanes needs one ruling per relevant lane (lane-coordination gaps, R5L-1). Checked before
  // the answer goes out; a sent one is the executors' already. Each lane's instruction cites its sources like the reply.
  if(v4&&run&&!sent)problems.push(...require('./lane-coordination.cjs').gaps(run,event,d));
  if(v4&&Array.isArray(d.laneDispositions))for(const e of d.laneDispositions)take(()=>{if(text(e?.instruction))e.instruction=sourced(e.instruction,d,contract);});
  if(d.instruction?.deadlineMinutes!==undefined&&!text(d.instruction.deadlineSource))problems.push('交辦時限須附依據');
  for(const p of rulings)for(const id of Array.isArray(p?.failed)?p.failed:[]){
    const b=Array.isArray(p.failureBasis)?p.failureBasis.find(x=>x?.id===id):undefined;
    if(!text(b?.owner))problems.push(id+'：正式退件附修正對象 owner');
  }
  // A registered submission needs one ruling per package (rework.scope). A draft without any hears it with its other
  // gaps. Only the registered manifest is read: it stays the same while the decision waits to be processed.
  if(run&&event?.kind==='submission'&&['reply','reject'].includes(d.disposition)&&d.packageRulings===undefined){
    let manifest=null;
    try{manifest=require('./submission-review.cjs').registered(run,event);}catch{}
    const ids=Object.keys(manifest?.review?.packageCriteria||{});
    if(ids.length)problems.push(require('./rework.cjs').coverage(ids,[]));
  }
  const list=[...new Set(problems)];
  need(list.length<2,'裁決有 '+list.length+' 處要補，請一次補齊再送：'+list.map((m,i)=>(i+1)+'. '+m).join(' '));
  need(!list.length,list[0]);
}
function account(config,contract,d){
  const deferred=d.results.filter(x=>x.status==='DEFERRED');
  if(!deferred.length)return null;
  const items=deferred.map(row=>{
    const c=contract.criteria.find(x=>x.id===row.id);
    need(c?.mainPath===false&&c.protectedBy?.length===0&&!c.verificationPlan?.requiresIntegration&&
      !['final','eachSubmission'].includes(c.verificationPlan?.checkAt),'主動線、受保護或原約必要驗收不得延後：'+row.id);
    const a=row.backlog;
    need(a&&['progress','why','impact','workaround','revisit','action'].every(k=>text(a[k]))&&row.evidence?.length,'建構管理逐條列完成狀況、原件、理由、影響、暫時做法、重看條件與建議：'+row.id);
    return {id:c.id,requirement:c.requirement,evidence:row.evidence,progress:a.progress,why:a.why,impact:a.impact,
      workaround:a.workaround,revisit:a.revisit,action:a.action};
  });
  const body={revision:d.revision,contract:contract.contractStateSha256||config.contractSha256,items};
  return {...body,id:sha(body)};
}
function preview(run,config,contract,d){
  const book=account(config,contract,d);
  need(book&&d.results.length===contract.criteria.length&&contract.criteria.every(c=>d.results.some(r=>r.id===c.id&&['PASS','DEFERRED'].includes(r.status))),'先核對全部條文，未過的主動線不能提結案');
  const state=JSON.parse(fs.readFileSync(path.join(run,'daemon-state.json')));
  need(state.pending?.kind==='submission'&&state.pending.revision===d.revision,'只可提目前送審版本');
  const manifest=JSON.parse(fs.readFileSync(state.pending.manifest));
  require('./submission-review.cjs').closeReview(config,contract,d,manifest,run);
  const ticket={id:book.id,proposedAt:new Date().toISOString(),eventId:state.pending.id};
  fs.writeFileSync(path.join(run,'backlog-review.json'),JSON.stringify(ticket)+'\n');
  return {...book,...ticket};
}
function confirm(config,contract,d,run){
  if(config.workflowRevision===4&&run){
    const open=require('./pending-decisions.cjs').ask(run).items;
    need(!open.length,'仍有待決，不能結案：'+open.map(i=>i.key).join('、'));
    const flow=require('./watch-flow.cjs');
    const coord=require('./lane-coordination.cjs'),work=coord.open(run);
    need(!work.length,'仍有跨線待辦未結案：'+work.map(coord.label).join('；')+'。等各線照線間通知登記完成，失效的分線處置由監督重評，全部結案後再送結案');
    for(const lane of require('./lanes.cjs').all(run)){
      const binding=JSON.parse(fs.readFileSync(path.join(lane.run,'binding.json')));
      const state=JSON.parse(fs.readFileSync(path.join(lane.run,'daemon-state.json')));
      const delivery=require('./lane-delivery.cjs').pending(lane.run);
      need(!Object.keys(state.unconfirmedDeliveries||{}).length&&!delivery.actionable.length&&!delivery.waiting.length,lane.id+' 仍有交付或回執未核對');
      need(!require('./action-reservations.cjs').pending(lane.run).length,lane.id+' 尚有派出動作未收回');
      if(lane.run!==run){
        need(flow.closed(lane.run,binding,state,{kind:'progress'}),lane.id+' 尚未核實待辦、移交與收尾裁決');
        continue;
      }
      const file=path.join(lane.run,binding.dispatchAudit?.snapshot||'dispatch.json');
      if(fs.existsSync(file))need(!flow.unfinished(JSON.parse(fs.readFileSync(file)).packages),lane.id+' 仍有未結工作包');
    }
  }
  const book=account(config,contract,d);
  if(!book)return;
  const a=d.backlogApproval;
  const file=path.join(run,'backlog-review.json');
  need(fs.existsSync(file),'先預覽建構管理帳並列在對話給 Jay 確認');
  const ticket=JSON.parse(fs.readFileSync(file));
  need(ticket.eventId===d.eventId&&ticket.id===book.id&&a?.bookId===book.id&&a.confirmed===true&&text(a.quote)&&text(a.review),'帳本改變或未經 Jay 確認，請重新列帳');
  require('./acceptance-protocol.cjs').openingConfirmation({...config,sources:contract.sources},a,Date.parse(ticket.proposedAt));
}
const directory=project=>path.join(project,'.long-task','建構管理');
function archive(config,contract,d){
  if(config.workflowVersion!==11||d.disposition!=='accept')return;
  const book=account(config,contract,d);if(!book)return;
  const dir=directory(config.projectRoot),file=path.join(dir,book.id+'.json');
  fs.mkdirSync(dir,{recursive:true});
  need(fs.realpathSync(dir).startsWith(fs.realpathSync(config.projectRoot)+path.sep),'建構管理帳不得離開專案');
  if(!fs.existsSync(file))fs.writeFileSync(file,JSON.stringify({...book,approval:d.backlogApproval},null,2)+'\n',{flag:'wx'});
  else need(JSON.parse(fs.readFileSync(file)).id===book.id,'建構管理帳版本衝突');
}
function backlog(root){
  const dir=directory(root);if(!fs.existsSync(dir))return [];
  return fs.readdirSync(dir).filter(x=>/^[a-f0-9]{64}\.json$/.test(x)).flatMap(name=>{
    const book=JSON.parse(fs.readFileSync(path.join(dir,name)));
    return book.items.filter(x=>!x.resolvedEvidence).map(x=>({...x,book:book.id}));
  });
}
module.exports={preview,criterion,lock,clauses,compare,sourced,amendment,decision,account,confirm,archive,backlog};

if(require.main===module)try{
  const [command,run,file]=process.argv.slice(2);
  const config=JSON.parse(fs.readFileSync(path.join(run,'binding.json')));
  const contracts=require('./contract-state.cjs');
  contracts.supervisorOnly(config);
  need(command==='preview'&&config.workflowVersion===11,'task-policy.cjs preview RUN DECISION_JSON');
  console.log(JSON.stringify(preview(run,config,contracts.effective(run,config),JSON.parse(fs.readFileSync(file))),null,2));
}catch(e){console.error(e.message);process.exitCode=1;}
