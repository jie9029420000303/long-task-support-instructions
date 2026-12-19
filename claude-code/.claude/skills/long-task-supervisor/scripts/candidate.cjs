#!/usr/bin/env node
// 送審 in one step (Jay 2026-11-23「2A」): write the manifest, register its version on the submitted packages through
// dispatch.cjs submit (same lock and checks as every dispatch write), and print the submission event only when that
// worked. Before, registering was a second step written only in execution.md: of 85 rulings on 2026-11-21..23, 25 met
// a submission no package carried, and the supervisor's package rulings were refused without saying why.
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const { hash, need } = require('./guard.cjs');
const USAGE='Usage: candidate.cjs ABSOLUTE_RUN ABSOLUTE_STATE_DIR PACKAGE_ID[,PACKAGE_ID...] ABSOLUTE_MANIFEST [--source ABSOLUTE_REPO COMMIT | --not-git REVISION] [--review ABSOLUTE_REVIEW_JSON] ABSOLUTE_FILE [ABSOLUTE_FILE ...]。只交原件請在 --review 檔填 evidenceOnly:true、逐條 intent 和 evidence；部分成果填 remaining 及 partial（verified、gap、owner），不能用來交程式或結案。';
let created=null;
try {
  const [run,stateDir,ids,manifest,...files]=process.argv.slice(2);
  need([run,stateDir,manifest].every(value=>path.isAbsolute(value||''))&&ids&&files.length>0,USAGE+
    '。送審要寫明這一版屬於哪些工作包（PACKAGE_ID，多個用逗號分隔），工具會把版本登記到這些工作包，監督才能逐包裁決');
  const binding=JSON.parse(fs.readFileSync(path.join(run,'binding.json'),'utf8'));
  let source;
  const scopeAt=files.indexOf('--review');
  let input=scopeAt<0?null:JSON.parse(fs.readFileSync(files.splice(scopeAt,2)[1],'utf8'));
  if(files[0]==='--source'){
    const [,repo,ref]=files.splice(0,3);
    // resolveSource checks the spelling with the shared rule and says what to write (R7P-1, /root 2026-12-18).
    need(path.isAbsolute(repo||'')&&ref?.trim(),USAGE);
    source=require('./acceptance-audit.cjs').resolveSource(run,binding,repo,ref);
  }else if(files[0]==='--not-git'){
    const [,revision]=files.splice(0,2);
    need(revision?.trim(),USAGE);
    source={revision};
  }
  need(files.length>0,USAGE);
  const snapshotFile=path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json');
  const snapshot=fs.existsSync(snapshotFile)?JSON.parse(fs.readFileSync(snapshotFile,'utf8')):{};
  let packageIds=ids.split(',').map(id=>id.trim());
  if(input?.packageCriteria&&input?.evidence){
    const reviewTools=require('./submission-review.cjs');
    reviewTools.scopeOf(snapshot.packages,packageIds,input);
    const available=reviewTools.readyEvidence(input,files);
    input=available.input;
    if(input.deferred){
      console.error('這些條文留原線補原件：'+Object.keys(input.deferred).join('、'));
      packageIds=Object.keys(input.packageCriteria);
      files.splice(0,files.length,...available.files);
    }
  }
  const listed=[];
  for (const file of files) {
    need(path.isAbsolute(file) && fs.statSync(file,{throwIfNoEntry:false})?.isFile(),'Candidate must be an existing absolute file: '+file);
    need(!listed.some(row=>row.path===file),'Duplicate candidate file');
    listed.push({path:file,sha256:hash(file)});
  }
  const rows=Object.values(snapshot.packages||{}).flat().filter(item=>packageIds.includes(item.id));
  // Historic non-criterion packages can still pass an unscoped manifest through the original adapter.
  const prior=fs.existsSync(manifest)?JSON.parse(fs.readFileSync(manifest,'utf8')):null;
  const requestMatches=prior?.review&&packageIds.length===Object.keys(prior.review.packageCriteria).length&&
    packageIds.every(id=>Object.hasOwn(prior.review.packageCriteria,id))&&
    Object.entries(input||{}).every(([key,v])=>JSON.stringify(prior.review[key])===JSON.stringify(v));
  const review=requestMatches?prior.review:input||rows.length===packageIds.length&&rows.every(item=>item.acceptanceIds?.length)
    ?require('./submission-review.cjs').build(run,binding,snapshot.packages,packageIds,listed,input):null;
  const bytes=JSON.stringify({files:listed,...(source?{source}:{}),...(review?{review}:{})},null,2)+'\n';
  if(fs.existsSync(manifest))need(fs.readFileSync(manifest,'utf8')===bytes,'Use a new manifest path for changed evidence or scope');
  else {fs.writeFileSync(manifest,bytes,{flag:'wx'});created=manifest;}
  let out;
  try{out=execFileSync(process.execPath,[path.join(__dirname,'dispatch.cjs'),'submit',run,stateDir,manifest,...packageIds],
    {encoding:'utf8',stdio:['ignore','pipe','pipe']});}
  catch(error){throw Error('沒有送出送審事件：版本登記到工作包失敗（'+String(error.stderr||error.message).trim()+'）。請按缺項補證，變更送件內容時使用新的清單路徑');}
  created=null;
  console.log(JSON.parse(out.trim().split('\n').at(-1)).event);
} catch (error) {
  if(created)fs.rmSync(created,{force:true});
  console.error(error.message);process.exitCode=1;
}
