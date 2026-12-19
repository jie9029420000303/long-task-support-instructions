#!/usr/bin/env node
const fs=require('node:fs');
const wp=require('./work-package.cjs');
const reservations=require('./action-reservations.cjs');
const contractState=require('./contract-state.cjs');
const path=require('node:path');
const {parse,planningBasis,planReview,readSnapshot}=require('./dispatch-audit.cjs');
const acceptance=require('./acceptance-audit.cjs');
const formal=require('./formal-case.cjs');
const rework=require('./rework.cjs');
// Dispatch is shared by both adapters. Only Codex commits version-bound package rulings.
const review=require('./guard.cjs').packageReview?.();
const workerStart=review?require('./worker-start.cjs'):null;
const LISTS=['ready','inFlight','returned','blocked','completed'];
const USAGE='Usage: dispatch.cjs template work|fix|test|review | reserve RUN STATE ID STATUS_JSON | launch RUN STATE ID ATTEMPT | cancel-reservation RUN ID ATTEMPT | resolve-start RUN ID DECISION_JSON | write ABSOLUTE_RUN ABSOLUTE_INPUT_JSON | summary ABSOLUTE_RUN | reconcile ABSOLUTE_RUN | from-wp ABSOLUTE_RUN ABSOLUTE_STATE_DIR [--activity A] [--revision R] [--base ABSOLUTE_JSON] [--reviewed REASON] | mark ABSOLUTE_RUN ABSOLUTE_STATE_DIR PACKAGE_ID STATUS_JSON [--estimate MODEL[:OUTPUT_TOKENS[:TOOL_MINUTES]]] [same options] | collect ABSOLUTE_RUN ABSOLUTE_STATE_DIR PACKAGE_ID ABSOLUTE_RESULT_JSON [PACKAGE_ID ABSOLUTE_RESULT_JSON ...] [same options] | submit ABSOLUTE_RUN ABSOLUTE_STATE_DIR ABSOLUTE_MANIFEST PACKAGE_ID [PACKAGE_ID ...] (called by candidate.cjs)';

// Work-package files are the bookkeeping (Jay 2026-10-15). In GDB v1.2.0 the main line spent 99 minutes and 506 turns
// on records alone, rewriting snapshot JSON and a generator of its own by hand. Each wp/<id>.md carries one
// "[狀態] {json}" line; the snapshot is derived from those files, so a state change is one command.
// [共用資源] is read the way both platforms' scope-overlap.py read it (Jay 2026-12-02 A): one item per line or several
// split by 、，;, each item "種類:名稱", notes in brackets ignored, and a negative value ("容器:無", "套件:不安裝") is no
// claim (behavioral cases 22 and 17). The gate rejects any other wording before dispatch; packages written before that
// are read the same way here, so prose such as "拋棄式 postgres:17（名稱加本包前綴）" is no claim. Reading every key:value
// anywhere woke the WebRPA learning-mode supervisor 22 times on 12/02 for conflicts on 容器:無 and postgres:17.
const NEGATIVE=new Set(['','-','無','none','n/a','na','null','disabled','禁止','not-used','not_use','not-use']);
const {KINDS}=wp;
const NOTE=/(?:（[^（）]*）|\([^()]*\))(?=\s*(?:[、，,;；]|$))/g,CLAIM=/^([A-Za-z_\u4e00-\u9fff]+)[:：](\S+)$/u;
function claims(text,id,v4=false){
  const parts=section(text,'共用資源').split('\n').flatMap(line=>line.trim().replace(/^(?:[-*+]\s+|\d+[.)]\s+)/,'').replace(NOTE,'').split(/[、，,;；]/))
    .map(part=>part.trim().replace(/^[\x60\s]+|[\x60\s。]+$/g,'')).filter(Boolean);
  if(v4&&((text.match(/^\[共用資源\]/gm)||[]).length>1||parts.some(x=>/^(依賴|名額|容量|dependencies|capacity|uses)[:：]/i.test(x))))
    throw Error(id+'：[共用資源] 僅一段，只放獨占，依賴寫在 [工作包] 表頭，名額用 capacity.resources 和 [狀態] uses');
  if(id&&(!parts.length||parts.some(s=>!NEGATIVE.has(s.toLowerCase())&&!CLAIM.test(s))))throw Error(id+'：共用資源寫「種類:名稱」或「無」');
  const declared=parts.map(part=>part.match(CLAIM)).filter(Boolean)
    .flatMap(([,prefix,value])=>value.split('|').map(item=>item.trim()).filter(item=>!NEGATIVE.has(item.toLowerCase())&&!item.startsWith('不'))
      .map(item=>({key:prefix+':'+item,kind:KINDS[prefix.toLowerCase()]||'other'})));
  return v4?wp.resourceClaims(declared):declared;
}
const listOf=text=>{const value=(text||'').trim();return !value||/^(無|none|-)$/i.test(value)?[]:value.split(/[、,，\s]+/).map(item=>item.trim()).filter(Boolean);};
const section=(text,tag)=>(text.match(new RegExp('^\\['+tag+'\\]([\\s\\S]*?)(?=\\n\\[|\\n## |$(?![\\s\\S]))','m'))||[])[1]||'';
// [可修改範圍]: one path per line, notes in brackets ignored, as scope-overlap.py reads it; a path inside the package's
// [工作區] path is kept relative to it, the way git diff names files (acceptance-audit changeImpact, v1.29.0).
function editableOf(text){
  const root=((section(text,'工作區').match(/^\s*path\s*[:：]\s*(\S.*)$/m)||[])[1]||'').replace(NOTE,'').trim().replace(/\/+$/,'');
  return section(text,'可修改範圍').split('\n').map(line=>line.trim().replace(/^(?:[-*+]\s+|\d+[.)]\s+)/,'').replace(NOTE,'').trim().replace(/^`+|`+$/g,''))
    .filter(line=>line&&!NEGATIVE.has(line.toLowerCase())).map(line=>root&&line.startsWith(root+'/')?line.slice(root.length+1):line);
}
const tagLine=(text,tag)=>{const match=text.match(new RegExp('^\\['+tag+'\\][ \\t]*(.*)$','m'));return match?match[1].trim():null;};
const packageId=(text,file)=>((tagLine(text,'工作包')||'').match(/id\s*[=＝]\s*([^；;\s]+)/)||[])[1]||path.basename(file,'.md');
function status(value,where){
  let state;try{state=typeof value==='string'?JSON.parse(value):value;}catch{throw Error(where+': the status must be one JSON object, for example {"list":"inFlight","handle":"agent:abc"}');}
  if(!state||typeof state!=='object'||!(LISTS.includes(state.list)||state.list==='archived'))throw Error(where+': status list must be one of '+LISTS.join(', ')+' or archived');
  return state;
}
// R6I-13 rule 1 (/root 2026-12-18). Where a package is registered, a new task stores every package's workspace base and a
// test or review package's commit as the full commit acceptance.entryCommit resolves, so the sealed plan, test run and
// receipt that copy it later meet one spelling. A legacy task, a full or non-hex value and a fix package's delivered
// commit stay as written.
function entryVersions(run,binding,item){
  if(!item||typeof item!=='object')return item;
  const at=field=>({id:item.id,field});
  if(typeof item.workspace?.base==='string')item.workspace={...item.workspace,base:acceptance.entryCommit(run,binding,item.workspace.base,at('[工作區] base'))};
  if(item.commit!==undefined&&[item.deliveryRole,item.purpose].some(role=>role==='test'||role==='review'))
    item.commit=acceptance.entryCommit(run,binding,item.commit,at('[狀態] commit'));
  return item;
}
// A delivered package is submitted as it was adopted at collect (#016): the collected commit, its own criteria, and for
// each criterion at least one adopted evidence file cited with an unchanged hash.
function citesAdopted(tracked,before,manifest,criteria){
  const commit=manifest.source?.commit||manifest.source?.revision,cited=manifest.review?.evidence||{};
  return Boolean(tracked.collectedAt&&tracked.commit&&tracked.commit===commit&&tracked.commit===before.commit&&criteria.length&&
    criteria.every(c=>tracked.acceptanceIds?.includes(c)&&tracked.adoptedEvidence?.some(row=>
      cited[c]?.includes(row.path)&&manifest.files.some(f=>f.path===row.path&&f.sha256===row.sha256))));
}
// 收包 (Jay 2026-10-29): taking a package back was four separate steps (status line, evidence, acceptance table,
// snapshot), each a round of hand-written JSON. One result file now does all four: {"status":{list,...,evidence},
// "acceptance":[{id,status,evidence,lastAttempt?}]}. Every path and ID is checked before anything is written.
// A subagent's delivery also carries "verdict":{kind:adopt|fail|external,reason,criteria?} (rework.cjs).
function collected(file,binding={}){
  let input;try{input=JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){throw Error('RESULT_JSON: '+error.message);}
  // A V4 receipt holds the collect fields only, the list the supervisor's activity check also reads (work-package
  // collectResult): a misspelt or wrapped field is refused by name instead of passing unread (V4 F6).
  const extra=binding.workflowVersion===11&&binding.workflowRevision===4?wp.unknownFields('收件檔',input,wp.COLLECT_FIELDS):'';
  if(extra)throw Error(extra);
  const state=status(input?.status,'RESULT_JSON status');
  const updates=input.acceptance===undefined?[]:input.acceptance;
  if(!Array.isArray(updates))throw Error('RESULT_JSON acceptance must be a list of {id,status,evidence}');
  if(state.evidence!==undefined&&!Array.isArray(state.evidence))throw Error('status.evidence 須為字串陣列');
  const paths=[...(state.evidence||[]),...(Array.isArray(state.resultEvidence)?state.resultEvidence:[]),...updates.flatMap(item=>item?.evidence||[])].filter(item=>typeof item==='string'&&item.startsWith('/'));
  const missing=paths.filter(item=>!fs.existsSync(item));
  if(missing.length)throw Error('RESULT_JSON evidence does not exist: '+missing.join(', '));
  return {input,state,updates,ruling:input.ruling,verdict:input.verdict,commit:input.commit};
}
// A delivery from a subagent: the package leaves flight from a subagent handle, or is judged failed and stays in flight
// to go back to the same subagent (the 1st, 3rd and 5th failure, decision 33), and no supervisor ruling is applied.
// Before, only leaving flight counted: on workspace E the mainline collected WP-E-WIRING-C59 as failed and in flight at
// 20:15 on 2026-11-27, the count stayed at 2, and the redo went to a new subagent instead of the same one.
const fromSubagent=(before,result)=>before.list==='inFlight'&&typeof before.handle==='string'&&before.handle!=='main'&&
  !before.handle.startsWith('resource:')&&(result.state.list!=='inFlight'||result.verdict?.kind==='fail')&&!result.ruling;
const glm=model=>['openrouter/z-ai-glm-5.3-flash','z-ai/glm-5.3-flash','openrouter/z-ai/glm-5.3-flash'].includes(model);
const hasGlm=item=>glm(item?.model)||glm(item?.baseline?.model);
const handleRef=handle=>String(handle||'').replace(/^agent:/,'');
const matchesAgent=(agent,handle)=>agent.id===handle||agent.path===handle||
  (agent.workflow&&'workflow:'+agent.workflow+':'+agent.label===handle);
function checkGlmAcceptance(item,previous,prior,binding){
  const checked=prior?.glmAcceptance;
  if(checked&&checked.revision===item.commit&&checked.reviewerPackage===item.independentAcceptancePackage)return checked;
  const reviewer=[...(previous?.packages?.completed||[]),...(previous?.packages?.returned||[]).filter(row=>row.integrated)]
    .find(row=>row.id===item.independentAcceptancePackage&&row.id!==item.id);
  const report=reviewer?.independentReview;
  const owner=handleRef(prior?.handle||item.handle),reader=handleRef(reviewer?.handle);
  const revision=item.commit, ids=item.acceptanceIds||prior?.acceptanceIds||[];
  const evidence=report?.evidence;
  if(!owner||!reader||reader==='main'||reader.startsWith('resource:')||owner===reader||!report||report.package!==item.id||
    !/^(?:[a-f0-9]{40}|(?:sha256:)?[a-f0-9]{64})$/i.test(revision||'')||report.revision!==revision||report.status!=='PASS'||
    !Array.isArray(report.criteria)||!ids.every(id=>report.criteria.includes(id))||!path.isAbsolute(evidence||'')||
    ![...(reviewer.resultEvidence||[]),...(reviewer.evidence||[])].includes(evidence)||!fs.existsSync(evidence)||!fs.statSync(evidence).isFile())
    throw Error('收件 '+item.id+'：GLM 交件須有另一位驗收者對同一版本與全部條文的 PASS 證據，再登記 independentAcceptancePackage 與 commit');
  if(require('./pace.cjs').agentRuns(binding).some(agent=>matchesAgent(agent,reader)&&matchesAgent(agent,owner)))
    throw Error('收件 '+item.id+'：GLM 交件與獨立驗收不能使用同一位子代理');
  return {revision,reviewerPackage:reviewer.id,evidence};
}
// Protect direct mark/write as well as collect. Finalising a returned package must keep its verified receipt.
function validateGlmAdoptions(value,previous,binding){
  const old=new Map(Object.values(previous?.packages||{}).flat().map(item=>[item.id,item]));
  const adopted=[...(value.packages.completed||[]),...(value.packages.returned||[]).filter(item=>item.integrated)];
  for(const item of adopted){
    const prior=old.get(item.id);
    if(!hasGlm(item)&&!hasGlm(prior))continue;
    checkGlmAcceptance(item,previous,prior,binding);
  }
}
// Fewer bookkeeping calls (Jay 2026-11-12; A WebRPA's main line made 516 collect and 150 estimate calls in five days,
// 160 collects within 3 minutes of another and 81 estimates next to a mark, each call carrying its whole context):
// collect takes several packages in one validated write, and mark --estimate fills the in-flight baseline with the
// same formula as pace.cjs estimate.
function estimated(binding,state,spec){
  if(spec===undefined)return state;
  const match=/^(.+?)(?::(\d+(?:\.\d+)?))?(?::(\d+(?:\.\d+)?))?$/.exec(spec.trim());
  if(!match||state.list!=='inFlight')throw Error('--estimate MODEL[:OUTPUT_TOKENS[:TOOL_MINUTES]] applies to a package marked inFlight');
  const pace=require('./pace.cjs');
  return {...state,baseline:{...pace.baseline({model:match[1],estimatedOutputTokens:Number(match[2]),toolMinutes:Number(match[3]||0)},pace.speed(pace.agentRuns(binding))),startedAt:new Date().toISOString()}};
}
function applyAcceptance(value,updates){
  if(!updates.length)return;
  if(!value.acceptance)throw Error('The snapshot has no acceptance table yet; write it once with --base before collecting results into it');
  const items=value.acceptance.items=value.acceptance.items.map(item=>({...item}));
  for(const update of updates){
    const item=items.find(entry=>entry.id===update?.id);
    if(!item)throw Error('RESULT_JSON acceptance names '+(update?.id||'no id')+', which is not in the acceptance table');
    item.status=update.status;item.evidence=update.evidence;
    if(update.lastAttempt)item.lastAttempt=update.lastAttempt;
  }
}
function instructions(text,record){
  const tags=[...text.matchAll(/^\[驗證規格\]/gm)];
  if(!tags.length)return;
  if(tags.length>1)throw Error(record.id+'：[驗證規格] 重複，請保留唯一規格');
  const raw=section(text,'驗證規格').trim();
  if(!raw)throw Error(record.id+'：[驗證規格] 空白，須填一份 JSON 物件');
  let spec;
  try{spec=JSON.parse(raw);}catch{throw Error(record.id+'：[驗證規格] JSON 語法錯誤，限一個物件（可跨行）');}
  if(record.instructions!==undefined&&!require('node:util').isDeepStrictEqual(record.instructions,spec))
    throw Error(record.id+'：[狀態].instructions 與 [驗證規格] 衝突');
  record.instructions=spec;
}
function packagesFrom(stateDir,overrides,strict=false,v4=false,previous,entry=item=>item){
  const dir=path.join(stateDir,'wp');
  const realDir=fs.realpathSync(dir);
  const files=fs.readdirSync(dir).filter(name=>name.endsWith('.md')).sort().map(name=>{const file=path.join(dir,name);
    if(path.dirname(fs.realpathSync(file))!==realDir)throw Error('Work-package file leaves its trusted directory');return file;});
  let deploymentTargets;
  const out=Object.fromEntries(LISTS.map(name=>[name,[]])),missing=[];
  for(const file of files){
    const text=fs.readFileSync(file,'utf8'),over=overrides.find(item=>item.file===file);
    if((text.match(/^\[狀態\]/gm)||[]).length>1)throw Error(file+'：[狀態] 重複');
    let raw=over?over.state:tagLine(text,'狀態');
    if(raw===null){
      const known=Object.values(previous?.packages||{}).flat().some(p=>p.id===packageId(text,file));
      if(!v4||known||!['from-wp','mark'].includes(command)){missing.push(file);continue;}
      raw={list:'blocked',kind:'uninitialized'};
      overrides.push({file,state:raw,initialized:true,text:'[狀態] '+JSON.stringify(raw)+'\n'+text});
    }
    const {list,...extra}=status(raw,file);if(list==='archived')continue;
    const header=tagLine(text,'工作包')||'',ids=listOf(tagLine(text,'驗收條目'));
    const record={id:packageId(text,file),...extra,evidence:[file,...(extra.evidence||[])]};
    // [區段] names the segment the package works for (Jay 2026-11-25); the status JSON wins when it names one too.
    const segment=tagLine(text,'區段');if(segment&&record.segment===undefined)record.segment=segment;
    if(tagLine(text,'區段動作'))record.segmentAction=tagLine(text,'區段動作');
    // [缺陷] names the smoke-test defects a fix package fixes (segment-tests.cjs deployCheck, v1.29.0).
    const defects=listOf(tagLine(text,'缺陷'));if(defects.length)record.defects=defects;
    if(v4&&['ready','inFlight','blocked'].includes(list)&&!(list==='blocked'&&extra.kind==='uninitialized')||strict&&list==='inFlight'&&extra.handle!=='main'&&!String(extra.handle).startsWith('resource:')){
      record.exclusiveResources=claims(text,record.id,v4);
      if(list==='inFlight'&&(!section(text,'可修改範圍').trim()||!section(text,'工作區').trim()))throw Error(record.id+'：工作區與可修改範圍必填，唯讀寫無');
      if(v4&&extra.exclusiveResources&&JSON.stringify(wp.resourceClaims(extra.exclusiveResources))!==JSON.stringify(record.exclusiveResources))
        throw Error(record.id+'：[狀態] exclusiveResources 與 [共用資源] 宣告不同');
    }
    const editable=editableOf(text);
    if(editable.length||/^\[可修改範圍\]/m.test(text))record.editable=editable;
    if(section(text,'工作區'))record.workspace=wp.fromText(section(text,'工作區'));
    instructions(text,record);
    if(list==='inFlight'&&record.purpose!==undefined)wp.assignRole(record,true);
    // The [狀態] line keeps the commit the snapshot stores, because collect compares the two as written. The [工作區]
    // text stays as the person wrote it, since rewriting it would change the package file a reservation was made on.
    const written=record.commit;entry(record);
    if(record.commit!==written){
      const state=over?over.state:{list,...extra};state.commit=record.commit;
      const update=body=>body.replace(/^\[狀態\].*$/m,()=>'[狀態] '+JSON.stringify(state));
      if(over)over.text=update(over.text);
      else if(['from-wp','mark'].includes(command))overrides.push({file,state,text:update(text)});
    }
    if(workerStart && list==='inFlight' && !record.baseline && !record.activeTurnId){
      const fromFile=workerStart.declared(tagLine(text,'baseline'));
      if(fromFile && (!record.startedAt || Date.parse(record.startedAt)===Date.parse(fromFile.startedAt)))record.baseline=fromFile;
    }
    const components=tagLine(text,'部署元件');
    if(review && components!==null){
      const names=JSON.parse(components);
      if(!Array.isArray(names)||!names.length||new Set(names).size!==names.length)throw Error('List each deployment component once in '+file);
      record.components=names;
      if(['ready','inFlight'].includes(list)){
        deploymentTargets??=JSON.parse(fs.readFileSync(path.join(stateDir,'deployment-targets.json'),'utf8'));
        record.deployment=names.map(component=>{
          const matches=deploymentTargets.targets.filter(row=>row.component===component);
          if(matches.length!==1)throw Error('Missing or ambiguous deployment component: '+component);
          return matches[0];
        });
      }
    }
    const questions=tagLine(text,'待回答問題');
    if(review && questions!==null)record.questions=JSON.parse(questions);
    if(ids.length&&!extra.acceptanceIds)record.acceptanceIds=ids;
    const testKind=tagLine(text,'測試類型'), cases=listOf(tagLine(text,'驗收案例'));
    if(testKind) record.testKind=testKind;
    if(cases.length) record.caseIds=cases;
    if(record.testKind==='formal'){
      const map=tagLine(text,'案例對照'),suite=tagLine(text,'案例套件'),target=tagLine(text,'稀缺實機'),preflight=tagLine(text,'實機前置');
      if(map) record.caseMap=JSON.parse(map);
      if(suite) record.suite=suite;
      if(target) {record.target=target;record.scarceMachine=true;}
      if(preflight && list==='inFlight'){
        if(!path.isAbsolute(preflight)) throw Error('Use an absolute target preflight evidence path in '+file);
        record.preflight=JSON.parse(fs.readFileSync(preflight,'utf8').replace(/^\uFEFF/,''));
      }
    }
    if(['ready','inFlight','blocked'].includes(list)&&record.exclusiveResources===undefined)record.exclusiveResources=claims(text);
    if(['ready','inFlight','blocked'].includes(list)&&!extra.dependencies)record.dependencies=listOf((header.match(/依賴\s*[：:]\s*([^；;]*)/)||[])[1]);
    if(list==='ready'){
      if(record.independent===undefined)record.independent=true;if(record.safe===undefined)record.safe=true;}
    if(list==='returned'&&record.integrated===undefined)record.integrated=false;
    if(list==='completed'&&!record.acceptanceIds)record.acceptanceIds=[];
    out[list].push(record);
  }
  if(missing.length)throw Error('Add a [狀態] line to '+missing.join(', ')+' (packages that are no longer current take {"list":"archived"})');
  return out;
}
function trustedPackageDir(binding,stateDir){
  const dir=fs.realpathSync(path.join(stateDir,'wp'));
  const roots=(binding.allowedRoots||[]).map(root=>fs.realpathSync(root));
  if(!roots.some(root=>dir===root||dir.startsWith(root+path.sep)))throw Error('Work-package directory is outside allowed roots');
  return dir;
}
function build(run,binding,stateDir,options,overrides,packageDir){
  const previous=readSnapshot(run,binding,true)||{},base=options.base?JSON.parse(fs.readFileSync(options.base,'utf8')):{};
  if(!previous.capacity&&!base.capacity)throw Error('The first snapshot needs --base ABSOLUTE_JSON with capacity (and acceptance when this run tracks it)');
  const packages=packagesFrom(stateDir,overrides,binding.workflowVersion===11,binding.workflowRevision===4,previous,item=>entryVersions(run,binding,item));
  // Defaults keep missed dispatch visible: nothing in flight reads as waiting, so ready work still raises a review.
  const activity=options.activity||(packages.inFlight.length?'working':packages.returned.some(item=>!item.integrated)?'integrating':'waiting');
  return {...previous,...base,schemaVersion:1,executorId:binding.executorId,planningRevision:options.revision||base.planningRevision||previous.planningRevision||'wp',
    activity,updatedAt:new Date().toISOString(),packages,workPackageDirectory:packageDir};
}
function checked(run,binding,value){
  parse(value,binding);
  // Once the supervisor has a segment table, a package's segment must be one of its segments.
  const table=require('./segments.cjs').read(run);
  if(table){const known=new Set(table.map(item=>item.id));
    for(const item of Object.values(value.packages||{}).flat())if(item.segment!==undefined&&!known.has(item.segment))
      throw Error('Work package '+item.id+' names segment '+item.segment+', which is not in segments.json');}
  // [驗收條目] holds criterion IDs of the effective contract and nothing else (Jay 2026-11-26「這裡處理就好了」). A
  // ruling on a submission files each of a package's IDs under accepted, failed or remaining, and those may only be
  // contract criteria, so any other word made the supervisor's reject impossible: 工區 E 11/26 00:16 and 00:31, a
  // segment code S4 in WP-E-WIRING-C. Completed packages with no submission are history and stay as written.
  const listed=Object.entries(value.packages||{}).flatMap(([list,items])=>list==='completed'?items.filter(item=>item.submission):items)
    .filter(item=>item.acceptanceIds?.length);
  if(listed.length){
    const criteria=new Set(contractState.effective(run,binding).criteria.map(item=>item.id));
    for(const item of listed){
      const unknown=item.acceptanceIds.filter(id=>!criteria.has(id));
      if(unknown.length)throw Error('工作包 '+item.id+' 的 [驗收條目] 只能寫現行契約的條文 ID，這些不是：'+unknown.join('、')+'。區段代號寫在 [區段]，說明文字寫在其他行');
    }
  }
  if(value.acceptance)acceptance.validate(value.acceptance,contractState.effective(run,binding),run);
  else if(binding.dispatchAudit?.acceptance||fs.existsSync(require('./lanes.cjs').taskFile(run,'acceptance-history.jsonl')))throw Error('Acceptance progress is missing from the current snapshot');
  return value;
}
function reviewed(run,value,binding,reason){
  if(reason!==undefined){if(!reason.trim())throw Error('--reviewed needs the actual reconciliation reason');
    value.planningReview={basis:planningBasis(binding,run),reason,at:new Date().toISOString()};}
  return value;
}
let lock,wrote=false;
function acquire(run){
  if(lock)return;
  const lockFile=path.join(run,'dispatch-write.lock');
  try{fs.writeFileSync(lockFile,JSON.stringify({pid:process.pid,at:new Date().toISOString()})+'\n',{flag:'wx'});lock=lockFile;}catch(error){if(error.code==='EEXIST')throw Error('Dispatch writer is active or recovery is required: inspect '+lockFile+' and retry the same attempt IDs after the owner exits');throw error;}
}
function save(run,binding,value,overrides=[]){
  const output=path.join(run,binding.dispatchAudit?.snapshot||'dispatch.json'),temporary=output+'.tmp-'+process.pid;
  acquire(run);
  const previous=readSnapshot(run,binding,true);
  if(workerStart){workerStart.fill(value,previous,binding,run);parse(value,binding);}
  require('./segment-actions.cjs').dispatchCheck(run,value,previous);
  if(command==='write')wp.preflight(run,binding,value,previous);
  validateGlmAdoptions(value,previous,binding);
  review?.validateSnapshot(value,previous,run,binding);
  formal.dispatchCheck(run,value,previous);
  rework.dispatchCheck(run,value,previous);
  require('./efficiency.cjs').dispatchCheck(run,value,previous);
  const confirm=reservations.validate(run,binding,value,previous,command);
  acceptance.record(run,value.acceptance,output,value.packages,value.acceptance?.change?contractState.effective(run,binding):null);
  if(value.acceptance)acceptance.mirror(run,value);
  const ledger=new Map(rework.status(run).map(r=>[r.criterionId,r.directions]));
  for(const w of [...value.packages.ready,...value.packages.inFlight]){
    const records=(w.acceptanceIds||[]).filter(id=>ledger.get(id)?.list.length);
    if(records.length)w.directions=Object.fromEntries(records.map(id=>[id,ledger.get(id)]));
  }
  fs.writeFileSync(temporary,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
  fs.renameSync(temporary,output);
  // The snapshot goes before the reservations' registeredAt. machine.cjs otherRuns reads the reservations first, so a
  // registration between its two reads counts the seat twice and never loses it (r9 R9P-2).
  confirm?.();
  // A short line per write, so a finished run shows when work waited while packages were ready or criteria open.
  const hook=require('./telemetry-hook.cjs');
  hook.append(path.join(run,'dispatch-history.jsonl'),JSON.stringify(hook.line(run,binding,value,overrides,new Date().toISOString()))+'\n');
  return output;
}
const args=process.argv.slice(2),[command,runArg]=args;
const flag=name=>{const at=args.indexOf('--'+name);return at>=0?args[at+1]:undefined;};
try{
  if(command==='template'){
    console.log(JSON.stringify(wp.template(runArg),null,2));
    return;
  }
  const absolute=value=>path.isAbsolute(value||'');
  const positional=args.filter((value,at)=>!value.startsWith('--')&&!(at>0&&args[at-1].startsWith('--')));
  const preparing=command==='reserve'||command==='launch';
  const valid={reserve:absolute(positional[2])&&positional.length===5,launch:absolute(positional[2])&&positional.length===5,
    'cancel-reservation':positional.length===4,'resolve-start':positional.length===4,'resume-observed':workerStart&&absolute(positional[2])&&positional.length===5,write:absolute(positional[2]),summary:true,reconcile:true,'from-wp':absolute(positional[2]),mark:absolute(positional[2])&&positional[3]&&positional[4],
    collect:absolute(positional[2])&&positional.length>=5&&positional.length%2===1&&positional.slice(3).every((value,at)=>at%2?absolute(value):Boolean(value)),
    submit:absolute(positional[2])&&absolute(positional[3])&&positional.length>=5}[command];
  if(!valid||!absolute(runArg)||(flag('base')!==undefined&&!absolute(flag('base'))))throw Error(USAGE);
  // Only the execution mainline writes dispatch state (Jay 2026-11-23「4這一版就做」); the prompt line telling a
  // subagent what it is stays as a reminder, the tool is the stop.
  const run=path.resolve(runArg),binding=JSON.parse(fs.readFileSync(path.join(run,'binding.json'),'utf8'));
  // Launch permits exist only under workflowRevision 4. A legacy run keeps v1.33.0's mark and collect. A V4 package that
  // continues takes a new permit; resume-observed would put it back in flight without one.
  if(['reserve','launch','cancel-reservation','resolve-start'].includes(command)&&!reservations.managed(run,binding))
    throw Error('舊案（未啟用 workflowRevision 4）不用預留與啟動許可，照原流程以 mark 登記在途、collect 收件');
  if(command==='resume-observed'&&reservations.managed(run,binding))
    throw Error('V4 案件不用 resume-observed。已收件的包要原代理續做：reserve 的 STATUS 填原 handle，launch 後請它在新回合的第一個工具呼叫執行讀回指令，再 mark。代理已自行開工時先查 reconcile，照 next 用 resolve-start 處理');
  if(!['summary','reconcile'].includes(command)){
    rework.mainlineOnly('改派工狀態（'+command+'）');
    if(binding.workflowRevision===4){
      const caller=binding.platform==='codex'?process.env.CODEX_THREAD_ID:
        binding.platform==='claude-code'?process.env.CLAUDE_SESSION_ID:null;
      if(!caller||caller!==binding.executorId)throw Error('派工 '+command+' 僅限本線登記的執行對話，請由原主線核對與接手');
    }
  }
  if(!binding.dispatchAudit?.enabled&&!fs.existsSync(path.join(run,'DISPATCH_AUDIT')))throw Error('Dispatch auditing is not attached to this run');
    // Staggered starts: when this machine sets "stagger" (machine.cjs), marking a subagent in flight waits here, before
    // the write lock, so the delay costs no model turn and blocks no other dispatch command.
    const machine=require('./machine.cjs');let staggeredMs=0;
    // A package already in flight under the same handle (a new baseline for its next stage) is not a start.
    const starting=command==='launch'||command==='mark'&&!reservations.managed(run,binding)&&(()=>{const state=status(positional[4],'STATUS_JSON');
      if(state.list!=='inFlight'||state.handle==='main'||String(state.handle||'').startsWith('resource:'))return false;
      try{return !readSnapshot(run,binding).packages.inFlight.some(item=>item.id===positional[3]&&item.handle===state.handle);}catch{return true;}})();
    if(starting){staggeredMs=machine.staggerWait(run);if(staggeredMs>0)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,staggeredMs);}
  if(command==='summary'){const snapshot=checked(run,binding,readSnapshot(run,binding));
    console.log(JSON.stringify(acceptance.summarize(run,snapshot.acceptance)));}
  else if(command==='reconcile'){const snapshot=checked(run,binding,readSnapshot(run,binding));
    console.log(JSON.stringify(planReview(snapshot,binding,run)));}
  // dispatch-write.lock is removed before workspaces.lock is let go, the reverse of taking them. Removed after it, the
  // next writer queued on workspaces.lock could still find it and stop with "recovery is required" (r9 R9P-3). A writer
  // that dies inside leaves it behind for that recovery, as before. wrote keeps the telemetry capture for every writer.
  else require('./lanes.cjs').withTaskLock(require('./lanes.cjs').taskRun(run),'workspaces.lock',()=>{try{
  if(command==='cancel-reservation')return console.log(JSON.stringify(reservations.cancel(run,binding,positional[2],positional[3])));
  if(command==='resolve-start')return console.log(JSON.stringify(reservations.resolve(run,binding,readSnapshot(run,binding),positional[2],positional[3])));
  if(command==='write'){const input=JSON.parse(fs.readFileSync(positional[2],'utf8'));
    for(const item of Object.values(input?.packages||{}).flat())entryVersions(run,binding,item);
    const value=checked(run,binding,reviewed(run,input,binding,flag('reviewed')));
    console.log(JSON.stringify({written:true,path:save(run,binding,value),planningRevision:value.planningRevision,reconciliation:planReview(value,binding,run)}));}
  else{
    const stateDir=path.resolve(positional[2]),options={activity:flag('activity'),revision:flag('revision'),base:flag('base')};
    const packageDir=trustedPackageDir(binding,stateDir);
    acquire(run);
    const overrides=[],updates=[],counted=[],submittedSegments=[];
    const reviewScope=require('./submission-review.cjs');
    const previous=readSnapshot(run,binding,true);
    if(command==='resume-observed'){
      const snapshot=readSnapshot(run,binding);
      const [threadId,turnId]=positional.slice(3);
      const agents=require('./pace.cjs').agentRuns(binding);
      const agent=agents.find(a=>a.id===threadId && a.turnId===turnId);
      const prior=workerStart.continuation(snapshot,agent);
      if(!prior || snapshot.workPackageDirectory!==packageDir)throw Error('No matching active continuation');
      const file=(prior.evidence||[]).find(f=>typeof f==='string'&&path.dirname(f)===packageDir&&f.endsWith('.md')&&
        fs.existsSync(f)&&path.dirname(fs.realpathSync(f))===packageDir&&packageId(fs.readFileSync(f,'utf8'),f)===prior.id);
      if(!file || fs.statSync(file).mtimeMs>=agent.turnStartedAt)throw Error('Package was updated after this turn began');
      const text=fs.readFileSync(file,'utf8'),before=status(tagLine(text,'狀態'),file);
      if(!((before.list==='completed'||before.list==='returned'&&before.integrated)&&!before.submission))throw Error('Work package already changed');
      const {integrated,baseline,...history}=before;
      const state={...history,list:'inFlight',handle:agent.path||agent.id,activeTurnId:turnId,
        startedAt:new Date(agent.turnStartedAt).toISOString(),model:agent.model};
      // A fresh stage uses its own measured model and start. Earlier result files remain evidence.
      state.baseline={...require('./pace.cjs').baseline({model:agent.model},require('./pace.cjs').speed(agents)),startedAt:state.startedAt};
      overrides.push({file,state,text:text.replace(/^\[狀態\].*$/m,()=>'[狀態] '+JSON.stringify(state))});
    }
    // 送審 (Jay 2026-11-23「2A」): candidate.cjs registers the submitted version on its packages in the same step.
    const submission=command==='submit'?(()=>{const manifest=positional[3];
      return {revision:'sha256:'+require('./guard.cjs').hash(manifest),manifest};})():null;
    const priorEvent=submission&&reviewScope.replay(run,submission,positional.slice(4));
    if(priorEvent){
      console.log(JSON.stringify({written:false,replayed:true,event:'LONG_TASK_EVENT '+JSON.stringify(priorEvent)}));
      return;
    }
    if(preparing||command==='mark'||command==='collect'||command==='submit'){
      if(preparing){
        if(options.base)throw Error('預留及啟動沿用現行快照，不接受 --base');
        positional[4]=JSON.stringify(reservations.prepare(run,command,positional[3],positional[4]));
      }
      const dir=path.join(stateDir,'wp');
      const pairs=command==='collect'?positional.slice(3):command==='submit'?positional.slice(4).flatMap(id=>[id,null]):[positional[3],positional[4]];
      for(let at=0;at<pairs.length;at+=2){
        const id=pairs[at],result=command==='collect'?collected(pairs[at+1],binding):command==='submit'?{state:null,updates:[]}:{state:estimated(binding,status(pairs[at+1],'STATUS_JSON'),flag('estimate')),updates:[]};
        if(!/^[A-Za-z0-9_-]+$/.test(id))throw Error('Invalid work-package ID');
        const wpFile=[path.join(dir,id+'.md'),...fs.readdirSync(dir).filter(name=>name.endsWith('.md')).sort().map(name=>path.join(dir,name))]
          .find(file=>fs.existsSync(file)&&path.dirname(fs.realpathSync(file))===packageDir&&packageId(fs.readFileSync(file,'utf8'),file)===id);
        if(!wpFile)throw Error('No work-package file for '+id+' under '+dir);
        if(overrides.some(item=>item.file===wpFile))throw Error('Work package '+id+' is named twice in one collect');
        const text=fs.readFileSync(wpFile,'utf8'),before=JSON.parse(tagLine(text,'狀態')||'{}');
        const tracked=Object.values(previous?.packages||{}).flat().find(item=>item.id===id);
        if(command==='collect'&&binding.workflowRevision===4&&tracked?.attemptId){
          // A new task's result names the attempt it delivers. One naming another attempt or none is late, also once the
          // package left flight: a withdrawn or void attempt, or one collected before, never delivers over the one it holds.
          // A legacy run collects as v1.33.0 did, also when its own STATUS carried an attemptId field (r6 R6P-3).
          if(!result.ruling&&result.input.attemptId!==tracked.attemptId){
            // Neither refusal prints the attempt the package holds now, so a stale result is not relabelled from it.
            const named=result.input.attemptId;
            throw Error(named==null||named===''?id+' 的結果檔沒有寫 attemptId。新案的結果檔頂層要寫產出這份交件的那次派工的 attemptId（見那次派工的回執），補上後重跑 collect。那次派工已撤回或作廢時，這份交件不會被採用':
              '遲到交件，'+id+' 的結果檔寫的 attemptId '+JSON.stringify(named)+' 屬於已撤回、作廢或先前收過的那次派工，這份交件不採用，這包目前的派工照常進行');
          }
          result.state.attemptId=tracked.attemptId;
        }
        if(result.state?.list==='inFlight'&&result.state.purpose!==undefined)wp.assignRole(result.state,true);
        // The records collect and submit made stay on the package. A ruling's result file names status and ruling only:
        // applying it clears the submitted version and its time and keeps every other record (r4 E2E-2), and an adopted
        // fix package keeps the commit its receipt registered (r5 A5-D1, below).
        if(binding.workflowRevision===4&&tracked&&result.state){
          for(const key of ['testRun','testHistory','adoptedEvidence','registration','submission','submittedAt']){
            if(result.state[key]!==undefined&&!require('node:util').isDeepStrictEqual(result.state[key],tracked[key]))
              throw Error(id+'：不能改寫原收件紀錄 '+key);
            if(tracked[key]!==undefined)result.state[key]=tracked[key];
          }
          if(result.ruling)delete result.state.submittedAt;
          if(!result.ruling&&before.list==='inFlight'&&command==='collect'&&result.verdict?.kind!=='format')delete result.state.adoptedEvidence;
        }
        if(command==='collect'&&before.list==='inFlight'&&tracked&&binding.workflowRevision===4){
          if(!previous.packages.inFlight.includes(tracked)||['handle','deliveryRole','purpose','commit','attemptId'].some(k=>before[k]!==tracked[k]))
            throw Error(id+'：原派工與工作包狀態不符，先核對原件');
          if(result.state.handle!==undefined&&result.state.handle!==before.handle)throw Error(id+'：收件 handle 與原派工不同');
        }
        if(command==='mark'&&binding.workflowRevision===4&&result.state.list==='archived'){
          // A reservation still open on the package is settled first, by the step reconcile names for it.
          const held=['blocked','ready'].includes(before.list)&&reservations.pending(run).find(r=>r.id===id);
          if(held)throw Error(id+' 還有未收回的預留（attemptId '+held.attemptId+'）。撤回工作包前先查 reconcile，照這筆的 next 撤回預留或釋放許可');
          if(!['blocked','ready'].includes(before.list)||before.attemptId||!result.state.reason?.trim())
            throw Error('未啟動的登記失誤須填 reason 撤回；已派出的工作包請用 collect 對帳');
          result.state={...before,...result.state,withdrawnAt:new Date().toISOString()};
        }
        if(submission){
          if(before.list==='archived'||before.list==='completed'&&binding.workflowRevision!==4)throw Error('送審：'+id+' 已是 '+before.list+'，不能登記送審版本；改登記仍在進行的工作包，或先開新的工作包');
          const manifest=JSON.parse(fs.readFileSync(submission.manifest,'utf8'));
          const criteria=manifest.review?.packageCriteria?.[id]||before.acceptanceIds||listOf(tagLine(text,'驗收條目'));
          result.state={...before,submission:{...submission,criteria},submittedAt:before.submission?.revision===submission.revision?before.submittedAt:new Date().toISOString()};
          // The first submission of a completed package and every later one that repeats a criterion already sent from
          // it (pending, or named in an applied ruling) cite the same adopted delivery.
          const sent=new Set([...(before.submission?.criteria||[]),...(before.appliedRulings||[]).flatMap(r=>[...(r.accepted||[]),...(r.failed||[]),...(r.remaining||[])])]);
          const resend=before.list==='returned'&&before.integrated&&tracked?.adoptedEvidence&&criteria.some(c=>sent.has(c));
          if((before.list==='completed'||resend)&&(!previous?.packages[before.list]?.includes(tracked)||!citesAdopted(tracked,before,manifest,criteria)))
            throw Error(resend?'送審：'+id+' 再送已送過的條文，原件或版本與收件時採用的交件不同；改過的原件要重新派工收件（collect）或另開工作包重驗後再送':
              '送審：'+id+' 已完成，須對應原採用交件的版本、條文與證據');
          if(before.list==='completed'){
            result.state.list='returned';result.state.integrated=true;
            result.state.resultEvidence=tracked.adoptedEvidence.map(r=>r.path);
          }
          submittedSegments.push(before.segment||tagLine(text,'區段'));
        }
        if(result.state.appliedRulings && JSON.stringify(result.state.appliedRulings)!==JSON.stringify(before.appliedRulings))throw Error('Use collect with the delivered ruling');
        if(before.appliedRulings)result.state.appliedRulings=before.appliedRulings;
        if(before.submission && !result.state.submission)result.state.submission=before.submission;
        if(before.questions&&!result.state.questions)result.state.questions=before.questions;
        if(result.state.list!=='inFlight'){
          const observed=review&&command==='collect'&&result.verdict?.kind==='adopt'&&
            before.handle&&!before.model&&!before.baseline?.model&&!tracked?.model&&!tracked?.baseline?.model&&
            require('./pace.cjs').agentRuns(binding).find(agent=>matchesAgent(agent,handleRef(before.handle)));
          if(hasGlm(before)||hasGlm(tracked)||hasGlm(observed))result.state.model='openrouter/z-ai-glm-5.3-flash';
          if(hasGlm(result.state)||result.state.independentReview)result.state.handle=before.handle||tracked?.handle;
        }
        if(result.state.list==='archived' && (before.submission || before.answers?.some(row=>row.gap)))throw Error('Resolve open evidence or submission before archiving '+id);
        if(result.state.answers?.some(row=>row?.gap) && result.updates.some(u=>u.status==='PASS' && (before.acceptanceIds||listOf(tagLine(text,'驗收條目'))).includes(u.id)))throw Error('An unresolved answer cannot pass acceptance');
        if(result.ruling){
          require('./package-review.cjs').apply(run,binding,id,before,result);
        }
        // Every collect records when (submission_due waits 30 minutes from the last one, v1.29.0); a replayed delivery is no
        // new collection. An adopted fix package records the commit it delivered, which deploy-check looks for inside the
        // deployed commit.
        if(command==='collect'&&!result.replayed){
          result.state.collectedAt=new Date().toISOString();
          // Preserve the actual assignee and candidate named at dispatch across intake, so a code author cannot later
          // appear to be its independent reviewer. The returned report must also be named among the package evidence.
          if(before.handle&&(before.deliveryRole||result.commit))result.state.handle=before.handle;
          if(before.deliveryRole){
            if(binding.workflowRevision===4&&result.verdict?.kind==='adopt'&&!result.commit&&!result.state.commit)
              throw Error(id+'：採用測試或審碼結果須明列收回 commit');
            if(!['test','review'].includes(before.deliveryRole)||!before.commit)throw Error('派測與獨立審碼的工作包須先登記 deliveryRole 及 commit');
            // Either spelling has to name the dispatched commit. The package keeps the registered text, the version its
            // sealed plan, test run and work-package receive compare. A V4 dispatch registers the workspace base, the
            // full commit its read-back checked.
            for(const value of [result.commit,result.state.commit]){
              if(value!==undefined){acceptance.matchCommit(run,binding,{id,registered:before.commit,submitted:value,lead:'派工登記的提交是'});result.commit=before.commit;}
            }
            result.state.deliveryRole=before.deliveryRole;result.state.commit=before.commit;
          }
          const defects=listOf(tagLine(text,'缺陷')),fix=defects.length||before.purpose==='fix';
          let commit=typeof result.commit==='string'&&result.commit.trim();
          // The receipt that adopted a fix package from its agent (adoptedEvidence) already checked and registered the
          // delivered commit, and keepAssigned below carries it. A V4 ruling keeps that commit: the result file may leave
          // it out and may not name another one (r5 A5-D1). It may name the same one in any spelling the task repo resolves
          // to it, through the same match as a test or review package, and the package then keeps the full commit (r6 R6-CD-2).
          const owner=tracked||before,registered=fix&&binding.workflowRevision===4&&result.ruling&&owner.adoptedEvidence?.length&&
            typeof owner.commit==='string'&&owner.commit.trim();
          if(registered){
            const same=value=>acceptance.matchCommit(run,binding,{id,registered,submitted:value,lead:'套用裁決時，修正包沿用收件採用時登記的提交',
              copy:'結果檔不寫 commit，或照抄 '});
            if(commit)commit=same(commit);
            if(result.state.commit)result.state.commit=same(result.state.commit);
          }
          if(fix&&['returned','completed'].includes(result.state.list)&&!['fail','external','registration'].includes(result.verdict?.kind)&&!commit&&!registered)
            throw Error('收件 '+id+'：修正包（[缺陷] '+defects.join('、')+'）採用時，結果檔要寫 "commit":"交件的提交"');
          // R6I-13 rule 1: a new task stores the full commit a fix package delivered, as a ruling does above, so test-batch.cjs
          // candidate() and deploy-check meet one spelling. The result file stays as the agent wrote it.
          if(commit)result.state.commit=fix?acceptance.entryCommit(run,binding,commit,{id:'收件 '+id,field:'結果檔的 commit',next:'改結果檔的 commit 後重新 collect'}):commit;
        }
        if(hasGlm(result.state)&&result.verdict?.kind==='adopt'){
          const delivery={...result.state,id,acceptanceIds:listOf(tagLine(text,'驗收條目'))};
          result.state.glmAcceptance=checkGlmAcceptance(delivery,previous,tracked||before,binding);
        }
        if(hasGlm(result.state)&&before.glmAcceptance&&command!=='submit'&&result.state.list!=='inFlight'&&
          !['fail','external'].includes(result.verdict?.kind)){
          result.state.commit??=before.commit;
          result.state.independentAcceptancePackage??=before.independentAcceptancePackage;
          result.state.glmAcceptance=before.glmAcceptance;
        }
        // A V4 collect, received, integrated or ruled, keeps what the dispatch assigned unless the result writes it (r4 19-2).
        if(binding.workflowRevision===4&&command==='collect')wp.keepAssigned(result.state,tracked||before);
        if(command==='collect'&&!result.ruling&&before.list==='inFlight'&&before.handle!=='main'&&!String(before.handle).startsWith('resource:')){
          wp.receive(run,binding,tracked||before,result);
        }
        if(command==='collect'&&fromSubagent(before,result))
          counted.push(...rework.verdictRows(run,binding,{id,verdict:result.verdict,before,tagIds:listOf(tagLine(text,'驗收條目')),handle:before.handle}));
        if(binding.workflowRevision===4&&command==='collect'&&!result.ruling&&result.verdict?.kind==='adopt'&&before.list==='inFlight'){
          const files=[...new Set([...(result.state.evidence||[]),...(Array.isArray(result.state.resultEvidence)?result.state.resultEvidence:[])])];
          result.state.adoptedEvidence=files.filter(f=>typeof f==='string'&&path.isAbsolute(f)&&
            binding.allowedRoots.some(root=>require('./guard.cjs').inside(fs.realpathSync(f),fs.realpathSync(root)))&&fs.statSync(f).isFile())
            .map(file=>({path:file,sha256:require('./guard.cjs').hash(file)}));
        }
        const line='[狀態] '+JSON.stringify(result.state);
        overrides.push({file:wpFile,state:result.state,collectedId:id,submitting:Boolean(submission||result.ruling),
          ...(command==='collect'&&!result.replayed&&result.verdict?{verdict:{pkg:id,kind:result.verdict.kind,at:result.state.collectedAt,acceptanceIds:result.state.acceptanceIds||tracked?.acceptanceIds||[]}}:{}),
          text:/^\[狀態\].*$/m.test(text)?text.replace(/^\[狀態\].*$/m,()=>line):/^\[工作包\].*$/m.test(text)?text.replace(/^\[工作包\].*$/m,match=>match+'\n'+line):line+'\n'+text});
        updates.push(...result.updates);
      }
    }
    // With a segment table one submission is one segment (Jay 2026-11-25): the event names it and its criteria, so the
    // supervisor rules on that segment while the mainline starts the next.
    let segmentOf=null;
    if(submission){const table=require('./segments.cjs').read(run);
      if(table){const named=[...new Set(submittedSegments)];
        if(named.length!==1||!named[0])throw Error('送審：有區段表時一次只送一個區段，每個工作包都要有同一個 [區段] 行（這次是 '+JSON.stringify(named)+'）');
        const segment=table.find(item=>item.id===named[0]);if(!segment)throw Error('送審：區段 '+named[0]+' 不在 segments.json');
        const criteria=[...new Set(overrides.flatMap(row=>row.state.submission.criteria))];
        if(criteria.some(id=>!segment.criteria.includes(id)))throw Error('工作包的送審條文不屬於這次區段');
        segmentOf={segment:segment.id,criteria};}}
    // Validate the whole snapshot before touching any package file, so a rejected change leaves everything as it was.
    const draft=build(run,binding,stateDir,options,overrides,packageDir);
    if(binding.workflowRevision===4&&draft.acceptance&&updates.length)
      acceptance.validate(draft.acceptance,contractState.effective(run,binding),run);
    applyAcceptance(draft,updates);reviewed(run,draft,binding,flag('reviewed'));
    const notes=review && command==='collect'?require('./review-followup.cjs').collectionNotes(run).filter(n=>!draft.readCollectionNotes?.includes(n.eventId)):[];
    if(notes.length)draft.readCollectionNotes=[...(draft.readCollectionNotes||[]),...notes.map(n=>n.eventId)];
    workerStart?.fill(draft,previous,binding,run);
    const value=checked(run,binding,draft);
    require('./segment-actions.cjs').dispatchCheck(run,value,previous);
    wp.preflight(run,binding,value,previous,command==='collect'?overrides.map(i=>i.collectedId):[],overrides.filter(i=>i.submitting).map(i=>i.collectedId));
    validateGlmAdoptions(value,previous,binding);
    review?.validateSnapshot(value,previous,run,binding);
    formal.dispatchCheck(run,value,previous);
    rework.dispatchCheck(run,value,previous);
    require('./efficiency.cjs').dispatchCheck(run,value,previous);
    if(preparing){
      const receipt=reservations.reserve(run,binding,value,previous,positional[3],overrides[0].state,command);
      if(starting)machine.recordStart(run);
      return console.log(JSON.stringify(receipt));
    }
    reservations.validate(run,binding,value,previous,command);
    let sectionBatches;
    if(submission){
      const manifest=JSON.parse(fs.readFileSync(submission.manifest,'utf8'));
      const ids=positional.slice(4), criteria=segmentOf?.criteria||[...new Set(overrides.flatMap(row=>row.state.submission.criteria))];
      if(manifest.review){
        if(!segmentOf&&binding.workflowRevision===4)segmentOf={criteria};
        const scoped=reviewScope.scopeOf(value.packages,ids,manifest.review);
        reviewScope.checkManifest(run,binding,manifest,scoped);
      }
      sectionBatches=require('./lane-delivery.cjs').assertSubmission(run,manifest,criteria,value.packages);
      acceptance.checkSubmission(run,binding,value,manifest.source,manifest.review?{criteria,intent:manifest.review.intent,evidenceOnly:manifest.review.evidenceOnly}:null);
    }
    for(const override of overrides){
      if(override.state.list!=='inFlight')continue;
      const row=value.packages.inFlight.find(r=>r.evidence[0]===override.file);
      if(row?.baseline||row?.activeTurnId){
        if(row.activeTurnId)override.state.activeTurnId=row.activeTurnId;
        if(row.baseline)override.state.baseline=row.baseline;
        override.text=override.text.replace(/^\[狀態\].*$/m,()=>'[狀態] '+JSON.stringify(override.state));
      }
    }
    for(const item of overrides){const temporary=item.file+'.tmp-'+process.pid;fs.writeFileSync(temporary,item.text,{flag:'wx'});fs.renameSync(temporary,item.file);}
    const counts=Object.fromEntries(LISTS.map(name=>[name,value.packages[name].length]));
    const written=save(run,binding,value,overrides);if(starting)machine.recordStart(run);
    if(submission){
      const manifest=JSON.parse(fs.readFileSync(submission.manifest,'utf8'));
      if(manifest.review)reviewScope.record(run,submission,manifest.review,sectionBatches);
    }
    if(counted.length)require('./telemetry-hook.cjs').append(require('./lanes.cjs').taskFile(run,'acceptance-history.jsonl'),counted.map(row=>JSON.stringify(row)).join('\n')+'\n');
    const rework_=counted.length?rework.status(run).filter(row=>counted.some(c=>c.criterionId===row.criterionId)):[];
    console.log(JSON.stringify({written:true,path:written,planningRevision:value.planningRevision,activity:value.activity,packages:counts,initialized:overrides.filter(i=>i.initialized).map(i=>i.file),reconciliation:planReview(value,binding,run),
      ...(staggeredMs>0?{staggeredSeconds:Math.round(staggeredMs/1000)}:{}),
      ...(notes.length?{collectionNotes:notes}:{}),
      directions:value.packages.inFlight.filter(w=>w.directions).map(w=>({id:w.id,directions:w.directions})),
      ...(submission?{submission,...segmentOf,event:'LONG_TASK_EVENT '+JSON.stringify({kind:'submission',...submission,...segmentOf})}:{}),
      ...(rework_.length?{rework:rework_.map(r=>({criterionId:r.criterionId,failures:r.failures,held:r.held,next:r.next}))}:{}),
      ...(command==='collect'?{acceptance:updates.map(item=>({id:item.id,status:item.status}))}:{})}));
  }
  }finally{if(lock){wrote=true;fs.unlinkSync(lock);lock=undefined;}}});
}catch(error){console.error(error.message);process.exitCode=1;}
finally{
  // Cancelling or releasing a reservation frees a seat under workspaces.lock alone.
  if(wrote||command==='cancel-reservation'||command==='resolve-start')require('./telemetry-hook.cjs').capture(runArg);
}
