'use strict';
// The author seals inputs before running. A blocked test and a correctly
// exercised rejection have different meanings even if both returned an error.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const text=x=>typeof x==='string'&&x.trim(),need=(ok,m)=>{if(!ok)throw Error(m);};
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const digest=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const location=(run,id)=>path.join(run,'test-plans',digest(id)+'.json');
function freeze(run,pack,plan){
  need(pack.deliveryRole==='test'&&pack.commit&&plan.blind===true&&plan.author===pack.handle,'由未看答案的測試代理先出題');
  need(Array.isArray(plan.cases)&&plan.cases.length,'缺測題');
  const ids=new Set();
  for(const c of plan.cases){
    need(text(c.id)&&!ids.has(c.id)&&['normal','boundary','error','mutation'].includes(c.kind)&&c.input!==undefined&&text(c.target)&&
      text(c.forbidden)&&Array.isArray(c.steps)&&c.steps.length&&c.steps.every(s=>text(s.operation)&&text(s.expected)&&text(s.next)),'測題須有唯一編號、類別、輸入、目標、禁止副作用、操作、預期及下一步');
    if(c.reject!==undefined)need(text(c.reject),'預期拒絕須明列理由');
    ids.add(c.id);
  }
  if(!plan.resumeOf)for(const k of ['normal','boundary','error','mutation'])need(plan.cases.some(c=>c.kind===k),'首次出題須涵蓋正常、邊界、異常及隔離變異');
  else {
    const original=read(location(run,plan.resumeOf));
    const scope=original.acceptanceIds||[],current=pack.acceptanceIds||[];
    const sameScope=scope.length?scope.length===current.length&&scope.every(id=>current.includes(id)):original.packageId===pack.id;
    need(digest(original)===plan.resumeOf&&sameScope&&text(plan.impact),'補驗須對到原題本與影響範圍');
    const prior=read(location(run,plan.resumeOf)+'.result');
    need(prior.planId===plan.resumeOf&&[...prior.pending,...prior.defects].every(item=>!item.id||ids.has(item.id)),'未驗與缺陷的斷點須保留原題號');
  }
  const row={packageId:pack.id,acceptanceIds:pack.acceptanceIds||[],commit:pack.commit,plan,at:new Date().toISOString()};
  const id=digest(row),file=location(run,id);
  fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(row)+'\n',{flag:'wx'});
  return {id,at:row.at};
}
function receive(run,pack,r){
  need(text(r?.planId)&&r.before===pack.commit&&r.after===pack.commit,'同版測試須附一致的派工、跑前、跑後版本');
  const row=read(location(run,r.planId));
  need(digest(row)===r.planId&&row.packageId===pack.id&&row.commit===pack.commit&&row.plan.author===pack.handle&&Date.parse(r.startedAt)>=Date.parse(row.at)&&Date.parse(r.startedAt)<=Date.now(),'先固定同包同版題本再執行');
  need(Array.isArray(r.results)&&r.results.length===row.plan.cases.length,'列出每題結果，未跑的保留斷點');
  const pending=[],defects=[],seen=new Set();
  let ran=0;
  for(const c of row.plan.cases){
    const v=r.results.find(x=>x.id===c.id);
    need(v&&!seen.has(v.id),'缺題或重複：'+c.id);seen.add(c.id);
    if(v.blocked){
      need(pack.instructions?.stops?.some(s=>s.kind===v.blocked),'工作包未約定這個停止類別');
      need(require('./work-package.cjs').stops.includes(v.blocked)&&text(v.reason)&&text(v.breakpoint),'停止須附允許的類別、斷點及原因');
      pending.push({id:c.id,reason:v.reason});continue;
    }
    need(['real','generated'].includes(v.inputSource)&&Array.isArray(v.steps)&&text(v.evidence)&&Array.isArray(v.effects),'須提供輸入來源、逐步結果、副作用及實跑證據');
    ran++;
    const reached=v.target===c.target&&Number.isInteger(v.calls)&&v.calls>0&&(!c.reject||c.reject===v.rejectedBecause);
    if(!reached||!v.steps.length){pending.push({id:c.id,reason:'未驗，修正測法'});continue;}
    const mismatch=c.steps.findIndex((s,i)=>v.steps[i]?.operation!==s.operation||v.steps[i]?.actual!==s.expected||v.steps[i]?.next!==s.next);
    if(mismatch>=0||v.steps.length!==c.steps.length||v.forbiddenEffect===true||v.failed===true){
      need(text(v.defect),'記錄產品缺陷後繼續其他題目');
      defects.push({id:c.id,defect:v.defect,step:mismatch+1});
    }
    if(v.inputSource==='generated'&&(c.requiresIntegration||pack.instructions?.requiresIntegration))pending.push({id:c.id,kind:'integration',reason:'待當版真實串接'});
  }
  need(r.ran===ran,'實跑題數與逐題紀錄不符');
  if(!ran)pending.push({reason:'零題，未驗'});
  const measured={...r,pending,defects};
  // Preserve the first run, including a failed or inconclusive one, on retry.
  const file=location(run,r.planId)+'.result';
  if(fs.existsSync(file))need(digest(read(file))===digest(measured),'首輪結果不得改寫，補驗另封題本');
  else fs.writeFileSync(file,JSON.stringify(measured)+'\n',{flag:'wx'});
  return measured;
}
function eligible(run,p,{integrationProof=false}={}){
  const t=p?.testRun;
  if(!t||!t.ran||t.defects?.length||t.before!==p.commit||t.after!==p.commit)return false;
  if(t.pending?.some(item=>!integrationProof||item.kind!=='integration'))return false;
  const plan=read(location(run,t.planId));
  return digest(plan)===t.planId&&plan.packageId===p.id&&plan.commit===p.commit&&digest(read(location(run,t.planId)+'.result'))===digest(t);
}
module.exports={freeze,receive,eligible};
if(require.main===module)try{
  const [run,id,file]=process.argv.slice(2),binding=read(path.join(run,'binding.json')),p=read(path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json')).packages.inFlight.find(i=>i.id===id);
  need(p,'先登記在途測試包');console.log(JSON.stringify(freeze(run,p,read(file))));
}catch(e){console.error(e.message);process.exitCode=1;}
