'use strict';
// One technical question per effective criterion/candidate/premise, even when several lanes observe the same failure.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const lanes=require('./lanes.cjs');
const text=v=>typeof v==='string'&&v.trim().length>0;
const check=(ok,msg)=>{if(!ok)throw Error(msg);};
const file=run=>path.join(lanes.taskRun(run),'cross-lane-work.json');
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
function relevant(run){
  const task=lanes.taskRun(run),binding=JSON.parse(fs.readFileSync(path.join(task,'binding.json'),'utf8'));
  const c=binding.contractSha256?require('./contract-state.cjs').effective(task,binding):
    JSON.parse(fs.readFileSync(path.join(task,'contract.json'),'utf8'));
  return id=>{
    const rule=c.criteria.find(i=>i.id===id);
    return rule?hash(JSON.stringify([rule,c.authorizationUpdates?.filter(i=>i.id===id)||[]])):null;
  };
}
function read(run){
  if(!fs.existsSync(file(run)))return {};
  const rows=JSON.parse(fs.readFileSync(file(run),'utf8')),basis=relevant(run);
  for(const row of Object.values(rows)){
    for(const c of row.cases){
      c.obsolete=c.basis!==basis(c.criterionId);
      if(c.regression&&[c.regression,...(c.regression.raw||[])].some(e=>{
        try{return hash(fs.readFileSync(e.path))!==e.sha256;}catch{return true;}
      }))delete c.regression;
    }
    if(row.state==='closed'&&row.cases.some(c=>!c.superseded&&(c.obsolete||!c.regression))){
      row.owner='main';row.state='integrate';
    }
  }
  return rows;
}
const pending=(run,lane)=>Object.values(read(run)).filter(row=>row.owner===lane&&['assigned','integrate'].includes(row.state));
const open=run=>Object.values(read(run)).filter(row=>row.state!=='closed');
function update(run,input){
  const b=JSON.parse(fs.readFileSync(path.join(run,'binding.json'),'utf8')),task=lanes.taskRun(run);
  const roots=b.allowedRoots.map(r=>fs.realpathSync(r));
  function proof(paths){
    check(Array.isArray(paths)&&paths.length,'跨線處理須附可讀原件路徑');
    return paths.map(p=>{
      check(text(p)&&path.isAbsolute(p),'原件須為絕對路徑');
      const f=fs.realpathSync(p);check(roots.some(r=>{const v=path.relative(r,f);return v!=='..'&&!v.startsWith('../')&&!path.isAbsolute(v);}), '證據不在本案範圍');
      return {path:f,sha256:hash(fs.readFileSync(f))};
    });
  }
  const caller=b.platform==='codex'?process.env.CODEX_THREAD_ID:process.env.CLAUDE_SESSION_ID;
  const supervisor=()=>require('./contract-state.cjs').supervisorOnly(b);
  const authority=lane=>{const owner=lanes.all(run).find(l=>l.id===lane);check(owner&&(!caller||caller===owner.executorId||caller===b.supervisorId||caller===b.toolSessionId),'須由目前主責線處理');};
  return lanes.withTaskLock(task,'lane-schedule.lock',()=>{
    const rows=read(task),table=require('./segments.cjs').read(task)||[];
    if(input.operation==='report'){
      for(const k of ['criterionId','commit','premise','input','expected','actual','mergeDiff'])check(text(input[k]),'最小重現須寫 '+k);
      check(Array.isArray(input.affected)&&input.affected.length,'列出牽涉的區段');
      const changed=input.affected.map(id=>{const s=table.find(s=>s.id===id);check(s,'查無受影響區段 '+id);return s;});
      check(table.some(s=>s.criteria.includes(input.criterionId)),'無效條文');
      const basis=relevant(task)(input.criterionId);check(basis,'跨線待辦所指條文已失效');
      const signature=hash(JSON.stringify([input.commit,input.premise.trim()]));
      let row=rows[signature];
      const evidence=proof(input.evidence);
      if(!row)row=rows[signature]={key:signature,criterionId:input.criterionId,commit:input.commit,premise:input.premise.trim(),
        input:input.input,expected:input.expected,actual:input.actual,mergeDiff:input.mergeDiff,affected:[],evidence:[],cases:[],updates:[],state:'assigned',owner:null};
      const key=hash(JSON.stringify([input.criterionId,input.input,input.expected,basis]));
      let entry=row.cases.find(c=>c.key===key);
      if(!entry){
        for(const c of row.cases)if(c.obsolete&&c.criterionId===input.criterionId&&c.input===input.input)c.superseded=key;
        row.cases.push(entry={key,criterionId:input.criterionId,basis,obsolete:false,input:input.input,expected:input.expected,observations:[],affected:[],evidence:[]});
        if(row.state==='closed'){row.state='assigned';row.owner=null;row.supervisorAssigned=false;}
      }
      // A failed outcome belongs to the original bytes, regardless of attachment name or reporting lane.
      const hashes=evidence.map(e=>e.sha256);
      for(const item of entry.observations)item.evidenceHashes??=entry.evidence.map(e=>e.sha256);
      const priorResults=entry.observations.filter(item=>item.actual===input.actual);
      const newFailure=!priorResults.length||hashes.some(h=>!priorResults.some(item=>item.evidenceHashes.includes(h)));
      let observation=priorResults.find(item=>item.mergeDiff===input.mergeDiff);
      if(!observation)entry.observations.push(observation={actual:input.actual,mergeDiff:input.mergeDiff,evidenceHashes:[]});
      observation.evidenceHashes=[...new Set([...observation.evidenceHashes,...hashes])];
      if(entry.regression&&(newFailure||input.affected.some(id=>!entry.regression.affected.includes(id)))){
        (entry.priorRegressions??=[]).push(entry.regression);
        delete entry.regression;
        if(row.state==='closed'){row.owner='main';row.state='integrate';}
      }
      entry.affected=[...new Set([...entry.affected,...input.affected])];
      row.affected=[...new Set([...row.affected,...input.affected])];
      for(const list of [entry.evidence,row.evidence])for(const e of evidence)if(!list.some(old=>old.sha256===e.sha256&&old.path===e.path))list.push(e);
      if(!row.supervisorAssigned&&['assigned','needsOwner'].includes(row.state)){
        const responsible=input.interface?table.filter(s=>s.interfaces?.includes(input.interface)):row.affected.map(id=>table.find(s=>s.id===id));
        const owners=new Set(responsible.map(s=>s.lane||'main'));
        row.owner=owners.size===1?[...owners][0]:null;
        row.state=row.owner?'assigned':'needsOwner';
      }
      input={...input,key:signature};
    }else{
      const row=rows[input.key];check(row,'查無跨線待辦');
      if(input.operation==='assign'){
        supervisor();check(lanes.all(task).some(l=>l.id===input.owner),'指定一條已開線主責');
        row.owner=input.owner;row.state='assigned';row.supervisorAssigned=true;
      }else{
        const evidence=proof(input.evidence);check(text(input.reason),'說明新證據解了哪個待辦');
        const k=hash(JSON.stringify([input.operation,input.commit,input.input||null,input.caseKey||null,input.regression?proof([input.regression])[0].sha256:null,evidence.map(e=>e.sha256)]));
        const prior=row.updates.find(u=>u.key===k);
        if(prior){authority(prior.actor||row.owner);return row;}
        const actor=row.owner;authority(actor);
        if(input.operation==='fix'){
          check(row.state==='assigned'&&text(input.commit),'主責區段要交修正的提交');
          row.owner='main';row.state='integrate';row.fixCommit=input.commit;
        }else if(input.operation==='close'){
          const candidates=row.cases.filter(c=>!c.superseded&&!c.obsolete&&(input.caseKey?c.key===input.caseKey:c.input===input.input));
          check(candidates.length===1,'請指定原輸入，若同輸入有不同預期需指定 caseKey');
          const c=candidates[0];
          check(row.state==='integrate'&&actor==='main'&&text(input.commit)&&input.input===c.input&&text(input.mergeDiff),'要有整合線用原輸入驗證實際整合版與合併差異');
          check(input.commit!==row.commit||row.fixCommit===row.commit,'修正提交已變，不能以原失敗候選宣稱複驗通過');
          const record=proof([input.regression])[0],receipt=JSON.parse(fs.readFileSync(record.path,'utf8'));
          const retired=(c.priorRegressions||[]).flatMap(reg=>[reg,...reg.raw||[]]);
          const previous=new Set([...row.evidence,...row.updates.filter(u=>u.operation!=='close').flatMap(u=>u.evidence),...retired].map(e=>e.sha256));
          check(!previous.has(record.sha256)&&receipt.outcome==='PASS'&&receipt.commit===input.commit&&receipt.fixCommit===row.fixCommit&&receipt.input===c.input&&receipt.expected===c.expected&&receipt.criterionId===c.criterionId&&
            text(receipt.environment)&&Array.isArray(receipt.affected)&&c.affected.every(id=>receipt.affected.includes(id)), '回歸回執須為本次實跑、已通過、涵蓋修正提交與影響範圍');
          const raw=proof(receipt.evidence);
          check(raw.every(e=>!previous.has(e.sha256)&&e.sha256!==record.sha256)&&raw.every(e=>evidence.some(item=>e.path===item.path&&e.sha256===item.sha256)),
            '須附新的回歸實測原件；原失敗、修正附件或回執本身不能當本次通過原件');
          c.regression={...record,raw,outcome:receipt.outcome,commit:receipt.commit,fixCommit:receipt.fixCommit,environment:receipt.environment,affected:receipt.affected};row.state=row.cases.every(c=>c.superseded||!c.obsolete&&c.regression?.commit===input.commit)?'closed':'integrate';
        }
        else if(input.operation==='escalate'){
          check(['purpose','safety','efficiency','authority','research'].includes(input.impact)&&text(input.authority),'列出影響的目的、安全、效率、授權或研究升級依據');
          row.state='needsSupervisor';row.owner=null;
        }else throw Error('未知跨線操作');
        row.updates.push({key:k,operation:input.operation,actor,commit:input.commit,evidence,reason:input.reason,impact:input.impact,authority:input.authority});
      }
    }
    const out=JSON.stringify(rows,null,2)+'\n',p=file(task);
    if(!fs.existsSync(p)||fs.readFileSync(p,'utf8')!==out){const tmp=p+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,out);fs.renameSync(tmp,p);}
    return rows[input.key];
  });
}
module.exports={pending,open,update};
