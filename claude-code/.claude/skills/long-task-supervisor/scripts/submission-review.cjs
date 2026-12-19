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
  return {input:{...input,packageCriteria:selected,intent:subset(input.intent),evidence:subset(input.evidence),...(input.partial?{partial:subset(input.partial)}:{}),deferred:gaps},
    files:files.filter(file=>!missing.has(file)||!gapFiles.has(file))};
}
function citationNotes(citations,paths,criteria){
  const notes={};
  for(const id of criteria)for(const c of citations?.[id]||[]){
    const note=msg=>(notes[id]||=[]).push({file:c?.file,msg});
    if(!text(c?.file)){note('引用空白，請核對原件');continue;}
    need(paths.includes(c.file)&&fs.statSync(c.file,{throwIfNoEntry:false})?.isFile(),id+'：送件線補引用檔 '+c.file);
    const body=fs.readFileSync(c.file,'utf8');
    if(!body.trim())note('檔案空白');
    if(c.section&&!body.includes(c.section))note('查無段落 '+c.section);
    if(c.callId&&!body.split(/[\s"'=,:]+/).includes(c.callId))note('編號可能截短或不存在 '+c.callId);
    if(!text(c.section)&&!text(c.callId))note('未列引用位置');
  }
  return notes;
}
// Carry a reviewer index, not an automatic verdict. A semantic step still needs its
// complete original. A contradiction or a change to a source invalidates this index.
function testIndex(run,packages,scope){
  const selected=Object.values(packages).flat().filter(p=>p.deliveryRole==='test'&&scope.packageCriteria[p.id]&&p.testRun);
  return selected.flatMap(p=>scope.packageCriteria[p.id].map(criterionId=>{
    const row={packageId:p.id,commit:p.commit,criterionId};
    try{
      const {cases,history,notes}=require('./verify-run.cjs').review(run,p,{criterionId});
      return {...row,cases,history,...(notes?{notes}:{})};
    }catch(error){return {...row,unresolved:error.message};}
  }));
}
function partial(review){
  for(const [id,value] of Object.entries(review.partial||{})){
    need(review.evidenceOnly&&review.intent[id]==='remaining'&&review.evidence[id]?.length&&distinct(value?.verified)&&text(value.gap)&&text(value.owner),
      id+'：部分送件須標只送證據、remaining，附已驗題號、原件、缺口及責任線');
  }
  if(review.evidenceOnly)for(const id of review.criteria){
    if(review.intent[id]==='remaining'&&review.evidence[id].length)need(review.partial?.[id],id+'：附 partial 的 verified、gap、owner');
  }
}
function build(run,binding,packages,ids,files,input) {
  const scope=scopeOf(packages,ids,input);
  const contract=require('./contract-state.cjs').effective(run,binding);
  const paths=files.map(row=>row.path);
  const intent=input?.intent||Object.fromEntries(scope.criteria.map(id=>[id,'pass']));
  const evidence=input?.evidence||Object.fromEntries(scope.criteria.map(id=>[id,paths]));
  if(input?.evidenceOnly)need(object(input.intent)&&object(input.evidence),'只送證據時請逐條填寫 intent 與 evidence');
  const notes=citationNotes(input?.citations,paths,scope.criteria);
  if(Object.keys(notes).length)console.error('逐條核對原件（提示） '+JSON.stringify(notes));
  return {...scope,intent,evidence,...(input?.partial?{partial:input.partial}:{}),
    ...(binding.workflowRevision===4?{testIndex:testIndex(run,packages,scope)}:{}),...(input?.citations?{citations:input.citations,notes}:{}),contractStateSha256:version(contract,binding),
    criterionVersions:Object.fromEntries(scope.criteria.map(id=>[id,criterionFingerprint(contract,id)])),
    authorizationVersions:(contract.authorizationUpdates||[]).map(row=>JSON.stringify(row)),
    ...(input?.integration?{integration:input.integration}:{}),
    ...(input?.integrationProof?{integrationProof:input.integrationProof}:{}),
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
  if(binding.workflowRevision===4){
    partial(review);
    realTests(run,binding,contract,manifest,review.criteria.filter(id=>review.intent[id]==='pass'));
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
function realTests(run,binding,contract,manifest,passed){
  if(binding.workflowVersion!==11||!passed.length)return;
  const file=path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json');
  const snapshot=fs.existsSync(file)?read(file).packages||{}:{},packages=Object.values(snapshot).flat();
  const strict=binding.workflowRevision===4;
  if(strict){
    const commit=manifest.source?.commit||manifest.source?.revision;
    const criteria=passed.filter(id=>{
      const item=contract.criteria.find(c=>c.id===id);
      return !(item?.evidenceOnly===true||item?.verificationPlan?.evidenceOnly===true)||item?.verificationPlan?.requiresIntegration;
    });
    if(criteria.length){
      require('./test-batch.cjs').guard(run,'accept',{criteria,commit});
      require('./deployment.cjs').guardDelivery(run,{segment:manifest.review?.segment,commit,criteria});
    }
    if(manifest.review?.packageCriteria){
      // A note says only that a file time moved after intake; it never decides whether the index still holds.
      const selected=rows=>(rows||[]).filter(row=>passed.includes(row.criterionId)).map(({notes,...row})=>row);
      const actual=selected(testIndex(run,snapshot,manifest.review));
      need(!actual.some(row=>row.unresolved)&&JSON.stringify(actual)===JSON.stringify(selected(manifest.review.testIndex)),
        '送審測題或原件有變動，請重核該條文及補驗來源');
    }
  }
  // A test package keeps its commit as written at dispatch, and an integration receipt as its sender wrote it, often 7
  // characters, while candidate.cjs stores the full commit it resolved. The task repo decides whether both name one
  // commit, through the match collect uses (r6 R6I-5, R6I-7).
  const sameVersion=(version,commit)=>require('./acceptance-audit.cjs').sameCommit(run,binding,version,commit);
  // A refusal names each original whose commit is not the submitted one, why, and the submitted commit to copy (r6
  // R6I-10). Before, every such case read only "缺當版測試或真實串接原件". Only the refusal reads this, and whether an
  // original counts is still decided by sameVersion.
  const commitGaps=(version,receipt,packs)=>{
    const label=manifest.source?.commit?'送審提交':'送審版本';
    const why=written=>{
      if(!text(written))return '沒有寫';
      if(!manifest.source?.commit)return '寫的 '+written+' 和'+label+'不同，這個版本不是 Git 提交，只認完全相同的寫法';
      if(!/^[a-f0-9]{4,64}$/i.test(written))return '寫的 '+JSON.stringify(written)+' 不是提交的 SHA 寫法';
      const repo=require('./acceptance-audit.cjs').taskRepo(run,binding);
      if(!repo)return '寫的是 '+written+'，任務沒有登記 repo，無法核對是不是同一個提交';
      try{return '寫的 '+written+' 是另一個提交 '+require('./acceptance-audit.cjs').resolveCommit(run,binding,repo,written);}catch(e){
        return '寫的 '+written+(e.reason==='ambiguous'?' 在任務 repo '+repo+' 對到不只一個提交（'+e.candidates.map(sha=>sha.slice(0,12)).join('、')+'）':
          e.reason==='missing'?' 在任務 repo '+repo+' 找不到':' 無法在任務 repo 核對（'+e.message+'）');
      }
    };
    return [...(version&&receipt&&!sameVersion(version,receipt.commit)?['串接回執 '+(receipt.file||'（未填 file）')+' 的 commit '+why(receipt.commit)+'。'+label+'是 '+
        version+'，回執證明的若是這個版本，commit 照抄 '+version+'。證明的是另一個版本，要對'+label+'重做真實串接']:[]),
      ...(version?packs.filter(p=>!sameVersion(version,p.commit)):[]).map(p=>'測試包 '+p.id+' 的 commit '+why(p.commit)+'。'+label+'是 '+version+
        '，要對這個版本重新派測，或在 packageCriteria 改列測這個版本的測試包')].map(line=>'。'+line).join('');
  };
  for(const id of passed){
    const tests=packages.filter(p=>p.deliveryRole==='test'&&p.acceptanceIds?.includes(id)&&
      (manifest.review?.packageCriteria?.[p.id]?.includes(id)||manifest.source?.commit&&sameVersion(manifest.source.commit,p.commit)));
    const c=contract.criteria.find(c=>c.id===id);
    if(!tests.length&&!c?.verificationPlan?.requiresIntegration)continue;
    const version=manifest.source?.commit||manifest.source?.revision;
    const receipt=manifest.review?.integrationProof?.[id];
    const integrationProof=Boolean(version&&sameVersion(version,receipt?.commit)&&receipt.inputSource==='real'&&text(receipt.upstream)&&text(receipt.effects)&&
      manifest.files.some(f=>f.path===receipt.file)&&manifest.review.evidence[id]?.includes(receipt.file));
    // Integration can be delivered by another lane. It cannot clear an
    // unrelated breakpoint or turn a test from another version into a pass.
    if(strict){
      const selected=tests.filter(p=>manifest.review?.packageCriteria?.[p.id]?.includes(id));
      const applicable=selected.length?selected:tests;
      if(integrationProof)proof(binding,manifest.files.find(f=>f.path===receipt.file),id);
      const valid=p=>sameVersion(version,p.commit)&&require('./verify-run.cjs').eligible(run,p,
        {criterionId:id,integrationProof,requiresIntegration:c?.verificationPlan?.requiresIntegration});
      if(!(applicable.length?(selected.length?applicable.every(valid):applicable.some(valid)):integrationProof))
        need(false,id+'：缺當版測試、前置、原件或真實串接，先列待補'+commitGaps(version,receipt,selected));
      continue;
    }
    const valid=tests.length?tests.some(p=>sameVersion(version,p.commit)&&require('./verify-run.cjs').eligible(run,p,{integrationProof})&&
      (!c?.verificationPlan?.requiresIntegration||integrationProof||p.testRun.results.some(v=>v.inputSource==='real'))):integrationProof;
    if(!valid)need(false,id+'：缺當版測試或真實串接原件，先列待補'+commitGaps(version,receipt,tests));
  }
}
function closeReview(config,contract,decision,manifest,run) {
  if(config.workflowVersion===11)realTests(run,config,contract,manifest,decision.results.filter(r=>r.status==='PASS').map(r=>r.id));
  need(!manifest.review?.evidenceOnly,'只送證據的事件不能結束整項任務');
  verifyChecks(contract,manifest,'eachSubmission',run,config);
  verifyChecks(contract,manifest,'final',run,config);
  require('./acceptance-protocol.cjs').assertHuman(run,config,contract,decision);
}
module.exports={realTests,citationNotes,proof,scopeOf,readyEvidence,build,checkManifest,criterionFingerprint,record,registrationTime,registered,sectionBatches,replay,closeReview,verifyChecks,version};
