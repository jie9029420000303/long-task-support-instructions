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
const quantified=/(?:\d{1,2}[:：]\d{2}|\d{1,4}[\/-]\d{1,2}(?![\w-])|\d+(?:\.\d+)?\s*(?:分鐘|小時|秒|天|週|時|分|次|筆|日|%|％)|今天|明天|今晚|明早|期限|截止|門檻|最多|至少|不得超過)/;
function sourced(value,entry,contract){
  if(!text(value))return value;
  return value.split(/(?<=[。！？；\n])/u).map(x=>{
    if(!quantified.test(x))return x;
    const a=entry.bases?.find(b=>b.sentence===x.trim().replace(/^監督提議、未經 Jay 決定：/,''));
    need(a,'時間或門檻須逐句附來源：'+x);
    if(a.kind==='proposal')return x.trim().startsWith('監督提議、未經 Jay 決定')?x:'監督提議、未經 Jay 決定：'+x;
    need(['jay','amendment','dashboard'].includes(a.kind)&&text(a.source),'須附 Jay 原話、修訂編號或儀表板實測依據');
    return x;
  }).join('');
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
function decision(config,contract,event,d){
  require('./watch-flow.cjs').validateClose(d.laneClose);
  for(const x of [d,d.instruction,...(d.packageRulings||[])])if(x)
    need(![x.model,x.executorModel,x.subagentModel,x.supervisorModel].some(require('./work-package.cjs').lowModel),'監督指定模型不得低於 Sonnet');
  if(d.disposition==='accept')need(d.laneClose.status==='closed'&&!d.laneClose.todo.length,'尚有執行線待辦，不能結案');
  if(d.reply)d.reply=sourced(d.reply,d,contract);
  for(const key of ['what','doneWhen'])if(d.instruction?.[key])d.instruction[key]=sourced(d.instruction[key],d,contract);
  if(d.instruction?.deadlineMinutes!==undefined)need(text(d.instruction.deadlineSource),'交辦時限須附依據');
  for(const p of d.packageRulings||[])for(const id of p.failed||[]){
    const b=p.failureBasis?.find(x=>x.id===id);
    need(text(b?.owner),id+'：正式退件附修正對象 owner');
  }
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
