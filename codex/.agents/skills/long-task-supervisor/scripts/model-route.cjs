#!/usr/bin/env node
// This resolver never switches a chat. Only explicit requests and observed tool inventories
// determine the role, model and supported reasoning level.
const fs=require('node:fs');
const {keyOf,billingAccount,subscriptionOpenAI,stopIndex,MAINLINE_STOPS,SUBAGENT_STOPS,standardRoute,prioritizeRoute}=require('./model-fallback.cjs');
const {efforts,identity,available,latest,installed,workerBaseline,mainlineEffort}=require('./model-catalog.cjs');
const openrouter=()=>require('./openrouter-route.cjs');
// The executor plans, dispatches and judges the work: it defaults to high (Jay 2026-12-04). Workers start at
// Medium on every closed model now that the mainline is stronger (decision 9, replacing 2026-11-23's Sonnet High);
// interface work keeps Low, and Sol and Terra start one step higher (model-catalog workerBaseline). Open-source routes
// are pinned at max by OpenCodex.
const roles={executor:'high',general:'medium',ui:'low'};
const baseline=(role,model)=>workerBaseline(role,model)||roles[role];
// Unsuccessful deliveries of one criterion, counted without reset (Jay 2026-11-26 decision 33; rework.cjs keeps the
// count): the 1st and 3rd go back to the subagent that delivered, at the same model and effort (followup_task keeps
// its context and its trail of the error). The 2nd and 4th go to research first; then the 2nd opens a new subagent two
// efforts higher (an open-source model cannot go higher, so the approved backup can stand for the raise), and
// the 4th opens one on the executor's own model and effort. The 6th goes to research and then to Jay (no model here).
// The research itself runs on the executor's own model and effort (Jay 2026-11-27 decision 50).
// The 5th waits for the supervisor's decision (Jay 2026-11-30 D33); the redo on that decision opens a new subagent on
// the executor's own model and effort, as after the 4th.
const CEILING='max',RAISE_AT=2,MAINLINE_AT=4,SUPERVISOR_AT=5,JAY_AT=6;
const isOpen=id=>openrouter().isOpen(id);
const workerOpen=id=>openrouter().choicesFor('subagent').some(route=>route.model===id);
const isRouter=id=>String(id||'').startsWith('openrouter/');
// The models of a role's order that this inventory offers, front first.
function orderOf(role,catalog,fourth){
  const stops=role==='executor'?MAINLINE_STOPS:SUBAGENT_STOPS;
  const closed=stops.map(stop=>{
    const [kind,provider]=stop.split('|');
    return kind==='claude'?latest(catalog,'claude',provider,role==='executor'?'opus':'sonnet'):latest(catalog,'gpt',provider,kind);
  }).filter(item=>standardRoute(item?.id,role));
  const open=openrouter().routes(role==='executor'?fourth:null,catalog,role).map(route=>catalog.find(item=>item.id===route.model)).filter(Boolean);
  return [...closed,...open];
}
function resolve(input) {
  if([input.executorModel,input.supervisorModel,input.model].some(require('./work-package.cjs').lowModel))
    throw Error('模型低於 Sonnet，交監督調整路線');
  const main=identity(input.supervisorModel);
  if(!input.supervisorModel)throw Error('Provide the observed supervisor model ID');
  if(!Array.isArray(input.roles)||!input.roles.length||input.roles.some(r=>!Object.hasOwn(roles,r)))throw Error('Request known roles');
  if(input.errors!==undefined)throw Error('errors 已改為 failures：這條驗收條文目前累計的不合格次數（rework.cjs status 的 failures），0 到 5');
  if(!main&&!isRouter(input.executorModel)&&!isRouter(input.supervisorModel))return {family:'unchanged',roles:{},reason:'Use the observed inventory for this model family.'};
  const result={family:main?.family||'openrouter',provider:main?.provider||'openrouter/',supervisorModel:input.supervisorModel,roles:{}};
  let limits={},openaiHeld=false,floors={},apiMonth=null,crossFamily=false;
  if(input.fallback){
    // The watcher publishes the executor side's limits, the ladder floor of each role and whether the OpenAI
    // subscription is out; before its first reading nothing is held here and the watcher moves the mainline later.
    try{const published=JSON.parse(fs.readFileSync(input.fallback,'utf8'));limits=published.limits||{};floors=published.ladder?.floors||{};
      openaiHeld=published.openaiQuota?.subscriptionHeld===true;apiMonth=published.apiMonth||null;
      crossFamily=published.plaintextAgentMessages?.enabled===true;}
    catch(error){if(error.code!=='ENOENT')throw error;} // A new run has no limit ledger yet.
  }
  const refused=id=>Date.parse(limits[keyOf(id)]?.until)>Date.now()||isOpen(id)&&Date.parse(limits['openrouter/']?.until)>Date.now()||
    Boolean(billingAccount(id))&&Date.parse(limits[billingAccount(id)]?.until)>Date.now()||
    // The Claude API out for the month, as the watcher skips it (model-fallback.cjs refused). Before, workers were still
    // routed to it: workspace E's C67 went to the Sonnet API at 22:18 on 2026-11-27 and was refused at once.
    keyOf(id)==='anthropic-apikey/'&&Date.parse(apiMonth?.until)>Date.now();
  const serving=id=>!refused(id)&&!(openaiHeld&&subscriptionOpenAI(id));
  const failures=input.failures??0;
  if(!Number.isInteger(failures)||failures<0)throw Error('failures 是這條驗收條文累計的不合格次數（不歸零），0 以上的整數');
  if(input.previousEffort!==undefined&&!efforts.includes(input.previousEffort))throw Error('previousEffort must be one of '+efforts.join(', '));
  for(const role of input.roles){
    const worker=role!=='executor', side=worker?'subagent':'executor';
    const catalog=available(input.catalogs?.[worker?'subagent':'executor']||[]);
    const override=input.overrides?.[role]||{}, research=worker&&input.research===true, step=worker?failures:0;
    const unavailable=reason=>{result.roles[role]={status:'unavailable',reason};};
    if(research&&step%2===1){unavailable('研究在第 2、4、6 次不合格後才派：failures 要是偶數');continue;}
    if(step>=JAY_AT&&!research){unavailable('這條已累計 '+step+' 次不合格：研究登記後由監督在待決帳問 Jay，裁決前不再派這條');continue;}
    const executorModel=input.executorModel||input.supervisorModel;
    // A mainline on the ChatGPT subscription can only hand work to the subscription Terra, whatever the subagent ladder
    // says (Jay 2026-11-27 decision 37; any other provider refuses the encrypted task), unless the watcher reads
    // OpenCodex's plaintextV2AgentMessages on: then every worker follows the subagent order (Jay 2026-11-28).
    // The mainline's model as the caller observed it (observedInput reads it from the calling chat's rollout).
    const subscriptionMainline=worker&&subscriptionOpenAI(input.executorModel)&&!crossFamily;
    // 1st and 3rd: the same subagent again, same model and effort, with the correction (followup_task).
    if(step%2===1&&step!==SUPERVISOR_AT&&!override.model){
      if(!input.previousModel||!input.previousEffort){unavailable('交回原子代理重做要附 previousModel 與 previousEffort（它剛才的模型與推理）');continue;}
      const previousOpenAvailable=!subscriptionMainline&&workerOpen(input.previousModel)&&
        openrouter().routes(null,catalog,side).some(route=>route.model===input.previousModel)&&serving(input.previousModel);
      if(!isRouter(input.previousModel)||previousOpenAvailable){
        result.roles[role]={status:'ready',model:input.previousModel,effort:input.previousEffort,basis:'same-subagent',reuse:true};
        continue;
      }
    }
    const order=subscriptionMainline?[latest(catalog,'gpt','','terra')].filter(Boolean):orderOf(side,catalog,input.fourthExecutorModel);
    // The ladder floor, never past the last stop that can still serve.
    const usable=order.filter(item=>serving(item.id));
    const floorAt=subscriptionMainline?0:Math.min(floors[side]||0,Math.max(0,...usable.map(item=>stopIndex(item.id,side)??0)));
    const allowed=usable.filter(item=>(stopIndex(item.id,side)??0)>=floorAt);
    let basis=Object.keys(override).length?'explicit-user-override':'role-policy', selected, restoreAfter;
    if(require('./work-package.cjs').lowModel(override.model))throw Error('監督指定模型不得低於 Sonnet');
    if(override.model){
      if(input.expert&&(!serving(override.model)||subscriptionMainline&&override.model!==order[0]?.id)){
        unavailable('專家選模與可用額度或平台交接能力衝突，交監督處理');continue;
      }
      selected=catalog.find(x=>x.id===override.model);
    }
    else if(worker&&(step===MAINLINE_AT||step===SUPERVISOR_AT||research)){
      // The 4th, the 5th after the supervisor's decision, and every research: the executor's own model and effort.
      if(research){
        if(!input.executorModel||(!isOpen(executorModel)&&!input.executorEffort)){
          unavailable('研究需讀取執行主線的實際模型與推理，核對後再派');continue;
        }
        if(!serving(executorModel)){unavailable('執行主線的同級研究路線目前受限，換到可用路線後再派研究');continue;}
      }
      selected=catalog.find(x=>x.id===executorModel)||(isOpen(executorModel)?{id:executorModel,efforts:['max']}:null);basis='executor-equivalent';
    }else if(worker&&step===RAISE_AT&&!research&&isRouter(input.previousModel)&&!subscriptionMainline){
      // Retry at the available open-source stop. If Muse was the previous worker, try GLM first.
      const open=usable.filter(item=>workerOpen(item.id));
      selected=open.find(item=>item.id!==input.previousModel)||open[0];basis='open-source-next';
    }else if(worker&&step===RAISE_AT&&!research&&input.previousModel&&allowed.some(item=>item.id===input.previousModel)){
      selected=allowed.find(item=>item.id===input.previousModel);
    }else {
      const first=allowed[0]?.id;
      const model=prioritizeRoute(usable.map(item=>item.id),first,side);
      selected=usable.find(item=>item.id===model);
      if(model&&model!==first&&basis==='role-policy')basis=identity(first)?.family==='gpt'?'claude-api-before-openai':'api-before-open-source';
    }
    if(isRouter(selected?.id)&&!usable.some(item=>item.id===selected.id)){
      unavailable('OpenRouter 路線須已啟用並有合格供應商。同級路線不可用時，先等執行主線換到可用模型');continue;
    }
    if(!selected&&subscriptionMainline){unavailable('主線在 ChatGPT 訂閱上只能派 Terra 訂閱子代理，Terra 訂閱目前不能用或不在派工清單：背景程式會把主線換到下一站，換站後再派這包');continue;}
    if(!selected){unavailable('The requested enabled role/model is unavailable in this tool inventory');continue;}
    if(!override.model&&order[0]&&selected.id!==order[0].id&&refused(order[0].id))restoreAfter=limits[keyOf(order[0].id)]?.until;
    if(!override.model&&order[0]&&selected.id!==order[0].id&&basis==='role-policy')basis=floorAt>0?'quota-ladder':'rate-limit-fallback';
    if(subscriptionMainline&&basis==='role-policy')basis='subscription-mainline';
    if(require('./work-package.cjs').lowModel(selected.id))throw Error('派工路線低於 Sonnet');
    const open=isOpen(selected.id);
    const supported=open?['max']:efforts.filter(e=>selected.efforts.includes(e));
    const rank=e=>efforts.indexOf(e);
    let effort,extra={};
    if(override.effort)effort=override.effort;
    else if(open)effort='max';
    else if(worker&&(step===MAINLINE_AT||step===SUPERVISOR_AT||research))effort=input.executorEffort||roles.executor;
    else if(worker&&step===RAISE_AT){
      const prior=input.previousEffort&&rank(input.previousEffort)>rank(baseline(role,selected.id))?input.previousEffort:baseline(role,selected.id);
      const want=Math.min(rank(prior)+2,rank(CEILING));
      effort=supported.filter(e=>rank(e)<=want).at(-1)||prior;
      if(rank(effort)<=rank(prior))extra.effortAtCeiling=true;
    }else effort=worker?baseline(role,selected.id):mainlineEffort(selected.id,roles.executor);
    if(open&&step===RAISE_AT&&selected.id===input.previousModel)extra.effortAtCeiling=true;
    if(!supported.includes(effort)){unavailable('The selected model does not support '+effort);continue;}
    result.roles[role]={status:'ready',model:selected.id,effort,basis,...(worker?{newAgent:true}:{}),...extra,...(research?{research:true}:{}),...(restoreAfter?{restoreAfter}:{})};
  }
  return result;
}
// The tools list only part of the routed models: on 2026-11-27 spawn_agent showed the first 16, so workspace E's Opus
// mainline never saw Terra and its workers fell from Sonnet straight to OpenRouter, while the watcher, reading the whole
// OpenCodex catalog, published Terra as their first stop. The CLI adds that catalog, so both choose from the same models.
function withInstalled(catalogs={}){
  const all=installed(), idOf=item=>item.id||item.slug;
  const merged=list=>[...(list||[]),...all.filter(item=>!(list||[]).some(listed=>idOf(listed)===idOf(item)))];
  return {...catalogs,subagent:merged(catalogs.subagent),executor:merged(catalogs.executor)};
}
// A worker's executorModel and executorEffort come from the calling chat's own rollout, not a stale input.
function observedInput(input,threadId){
  const full={...input,catalogs:withInstalled(input.catalogs)};
  if(!threadId || !input.roles?.some(role=>role==='general'||role==='ui'))return full;
  const observed=require('./model-fallback.cjs').settingsOf(threadId);
  return observed?.model?{...full,executorModel:observed.model,...(observed.effort?{executorEffort:observed.effort}:{})}:full;
}
// An expert keeps the exact caller or case ruling. Never silently substitute
// the first worker station if that selection is unavailable.
function expert(run,caller,selected){
  if(!selected.effort)return {status:'unavailable',reason:'缺少專家推理強度，交監督核對'};
  return resolve({roles:['general'],expert:true,supervisorModel:caller.model,executorModel:caller.model,
    catalogs:{subagent:installed()},fallback:require('node:path').join(run,'model-fallback.json'),
    overrides:{general:{model:selected.model,effort:selected.effort}}}).roles.general;
}
module.exports={resolve,observedInput,expert};
if(require.main===module){try{console.log(JSON.stringify(resolve(observedInput(JSON.parse(fs.readFileSync(process.argv[2],'utf8')),process.env.CODEX_THREAD_ID)),null,2));}
catch(error){console.error(error.message);process.exitCode=1;}}
