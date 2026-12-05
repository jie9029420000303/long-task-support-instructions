// A submission's immutable scope is smaller than a segment and may be smaller than its packages.
// Bind evidence to exactly that scope before an event is emitted, and read it again when deciding.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {need, hash, inside} = require('./guard.cjs');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const text = value => typeof value === 'string' && Boolean(value.trim());
const distinct = (xs, allowEmpty=false) => Array.isArray(xs) && (allowEmpty || xs.length > 0) &&
  xs.every(text) && new Set(xs).size === xs.length;
const same = (left,right) => left.length === right.length && left.every(value=>right.includes(value));
const object = value => value && typeof value==='object' && !Array.isArray(value);
function proof(binding,row,label) {
  need(row && text(row.path) && path.isAbsolute(row.path) && fs.statSync(row.path,{throwIfNoEntry:false})?.isFile() &&
    binding.allowedRoots.some(root=>fs.existsSync(root)&&inside(fs.realpathSync(row.path),fs.realpathSync(root))) &&
    /^[a-f0-9]{64}$/.test(row.sha256) && hash(row.path)===row.sha256,label+'：證據須在授權範圍內，能讀取且雜湊相符');
}
function criterionFingerprint(contract,id) {
  const c=contract.criteria.find(item=>item.id===id);
  return c && require('node:crypto').createHash('sha256').update(JSON.stringify([c.requirement,c.verify,c.verificationPlan||null])).digest('hex');
}
function version(contract,binding) { return contract.contractStateSha256||binding.contractSha256; }
function scopeOf(packages,ids,input) {
  const rows=Object.values(packages||{}).flat().filter(item=>ids.includes(item.id));
  need(distinct(ids)&&rows.length===ids.length,'請先用 dispatch 登記本次送件的工作包');
  const selected=input?.packageCriteria||Object.fromEntries(rows.map(row=>[row.id,row.acceptanceIds||[]]));
  need(object(selected)&&same(Object.keys(selected),ids),'packageCriteria 要逐一列出本次送件的工作包');
  for(const row of rows)need(distinct(selected[row.id])&&selected[row.id].every(id=>row.acceptanceIds?.includes(id)),
    row.id+'：送審範圍必須是工作包實際承接的條文');
  const criteria=[...new Set(Object.values(selected).flat())];
  const segments=[...new Set(rows.map(row=>row.segment).filter(Boolean))];
  need(segments.length<=1,'送審：一次只送一個區段');
  return {packageCriteria:selected,criteria,...(segments.length?{segment:segments[0]}:{})};
}
function readyEvidence(input,files) {
  if(!input?.packageCriteria||!input.evidence)return {input,files};
  const requested=[...new Set(Object.values(input.packageCriteria).flat())];
  const missing=new Set(files.filter(file=>path.isAbsolute(file)&&!fs.statSync(file,{throwIfNoEntry:false})?.isFile()));
  const gaps=Object.fromEntries(requested.flatMap(id=>{
    const refs=input.evidence[id];
    if(!Array.isArray(refs))return [[id,[]]];
    const absent=refs.filter(file=>missing.has(file)||!files.includes(file));
    return absent.length||(!refs.length&&input.intent?.[id]!=='remaining')?[[id,absent]]:[];
  }));
  if(!Object.keys(gaps).length)return {input,files};
  const selected=Object.fromEntries(Object.entries(input.packageCriteria).map(([wp,ids])=>[wp,ids.filter(id=>!Object.hasOwn(gaps,id))]).filter(([,ids])=>ids.length));
  need(Object.keys(selected).length,'這批條文都在等原件：'+Object.keys(gaps).join('、'));
  const kept=Object.values(selected).flat();
  const subset=map=>Object.fromEntries(Object.entries(map||{}).filter(([key])=>kept.includes(key)));
  const gapFiles=new Set(Object.values(gaps).flat());
  return {input:{...input,packageCriteria:selected,intent:subset(input.intent),evidence:subset(input.evidence),deferred:gaps},
    files:files.filter(file=>!missing.has(file)||!gapFiles.has(file))};
}
function build(run,binding,packages,ids,files,input) {
  const scope=scopeOf(packages,ids,input);
  const contract=require('./contract-state.cjs').effective(run,binding);
  const paths=files.map(row=>row.path);
  const intent=input?.intent||Object.fromEntries(scope.criteria.map(id=>[id,'pass']));
  const evidence=input?.evidence||Object.fromEntries(scope.criteria.map(id=>[id,paths]));
  if(input?.evidenceOnly)need(object(input.intent)&&object(input.evidence),'只送證據時請逐條填寫 intent 與 evidence');
  return {...scope,intent,evidence,contractStateSha256:version(contract,binding),
    criterionVersions:Object.fromEntries(scope.criteria.map(id=>[id,criterionFingerprint(contract,id)])),
    authorizationVersions:(contract.authorizationUpdates||[]).map(row=>JSON.stringify(row)),
    ...(input?.integration?{integration:input.integration}:{}),
    ...(input?.deferred?{deferred:input.deferred}:{}),
    ...(input?.evidenceOnly?{evidenceOnly:true}:{}),...(input?.checks?{checks:input.checks}:{})};
}
function checkManifest(run,binding,manifest,scoped) {
  const contract=require('./contract-state.cjs').effective(run,binding),review=manifest.review;
  const paths=new Set(manifest.files.map(row=>row.path));
  for(const row of manifest.files)proof(binding,row,'送審');
  need(review.contractStateSha256===version(contract,binding),'有效契約已變：依本輪條文更新送審清單');
  need(distinct(review.criteria)&&same(review.criteria,scoped.criteria)&&review.segment===scoped.segment,'實際送審條文或區段與登記不符');
  need(object(review.intent)&&object(review.evidence)&&same(Object.keys(review.intent),review.criteria)&&same(Object.keys(review.evidence),review.criteria),'逐條列送審目的 intent 與對應原件 evidence');
  for(const id of review.criteria){
    need(contract.criteria.some(row=>row.id===id)&&['pass','fail','remaining'].includes(review.intent[id]),'無效的送審條文或 intent：'+id);
    need(review.criterionVersions?.[id]===criterionFingerprint(contract,id),'條文與候選不符：'+id);
    need(distinct(review.evidence[id],review.intent[id]==='remaining')&&review.evidence[id].every(file=>paths.has(file)),id+'：原件須列在本候選的 files');
  }
  verifyChecks(contract,manifest,'eachSubmission',run,binding);
}
function verifyChecks(contract,manifest,stage,run,binding) {
  const files=new Set((manifest.files||[]).map(row=>row.path));
  for(const item of require('./acceptance-protocol.cjs').atStage(run,binding,contract,stage)){
    const evidence=manifest.review?.checks?.[item.id];
    need(distinct(evidence)&&evidence.every(file=>files.has(file)),item.id+'：契約要求本次提供 '+stage+' 原件，請在 review.checks 填寫清單內的路徑');
    if(binding)for(const file of evidence)proof(binding,manifest.files.find(row=>row.path===file),item.id);
  }
}
function archiveFile(run,revision) {
  need(/^sha256:[a-f0-9]{64}$/.test(revision),'Invalid candidate revision');
  return path.join(run,'submitted-candidates',revision.slice(7)+'.json');
}
function record(run,submission,review,sectionBatches) {
  const file=archiveFile(run,submission.revision);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const value=JSON.stringify({manifest:submission.manifest,criteria:review.criteria,packageCriteria:review.packageCriteria,segment:review.segment,...(sectionBatches?{sectionBatches}:{})});
  if(fs.existsSync(file)){
    const {submittedAt,...recorded}=read(file);
    need(JSON.stringify(recorded)===value,'已登記清單與送件不符');return;
  }
  const tmp=file+'.'+process.pid+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify({...JSON.parse(value),submittedAt:new Date().toISOString()}));fs.renameSync(tmp,file);
}
function registrationTime(run,revision) {
  if(!/^sha256:[a-f0-9]{64}$/.test(revision))return NaN;
  const file=archiveFile(run,revision);
  return fs.existsSync(file)?Date.parse(read(file).submittedAt):NaN;
}
function replay(run,submission,ids) {
  const file=archiveFile(run,submission.revision);
  if(!fs.existsSync(file))return null;
  const first=read(file);
  need(distinct(ids)&&same(ids,Object.keys(first.packageCriteria)),'重送的工作包與第一次送件不符');
  const event={kind:'submission',revision:submission.revision,manifest:first.manifest,...(first.segment?{segment:first.segment}:{}),criteria:first.criteria};
  registered(run,event);
  return event;
}
function sectionBatches(run,event) {
  const file=archiveFile(run,event.revision);
  return fs.existsSync(file)?read(file).sectionBatches:null;
}
function registered(run,event) {
  if(!/^sha256:[a-f0-9]{64}$/.test(event.revision))return null;
  const file=archiveFile(run,event.revision);
  if(!fs.existsSync(file))return null;
  const receipt=read(file);
  need(typeof event.manifest==='string'&&receipt.manifest===event.manifest&&fs.existsSync(event.manifest)&&'sha256:'+hash(event.manifest)===event.revision,'已登記送審清單變動');
  if(event.criteria)need(distinct(event.criteria)&&same(event.criteria,receipt.criteria),'事件條文與已登記送審清單不符');
  if(event.segment)need(event.segment===receipt.segment,'事件區段與已登記送審清單不符');
  return read(event.manifest);
}
function closeReview(config,contract,decision,manifest,run) {
  need(!manifest.review?.evidenceOnly,'只送證據的事件不能結束整項任務');
  verifyChecks(contract,manifest,'eachSubmission',run,config);
  verifyChecks(contract,manifest,'final',run,config);
  require('./acceptance-protocol.cjs').assertHuman(run,config,contract,decision);
}
module.exports={proof,scopeOf,readyEvidence,build,checkManifest,criterionFingerprint,record,registrationTime,registered,sectionBatches,replay,closeReview,verifyChecks,version};
