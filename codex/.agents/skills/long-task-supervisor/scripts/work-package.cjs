// One overlap predicate for scheduling, writing and auditing. An explicit exclusive
// claim still excludes even readers. Worktree access is inferred from editable paths.
'use strict';
const fs=require('node:fs'),path=require('node:path'),lanes=require('./lanes.cjs');
const text=x=>typeof x==='string'&&x.trim();
const check=(ok,msg)=>{if(!ok)throw Error(msg);};
const negative=/^(?:無|唯讀|只讀|none|read.only|n\/a|-|不修改)$/i;
const clean=s=>s.replace(/(?:（[^（）]*）|\([^()]*\))\s*$/g,'').trim().replace(/^['"\x60]|['"\x60]$/g,'');
function canonical(file){
  let root=path.resolve(file),tail=[];
  while(!fs.existsSync(root)&&path.dirname(root)!==root){tail.unshift(path.basename(root));root=path.dirname(root);}
  return path.join(fs.realpathSync(root),...tail);
}
function fromText(body){
  const get=k=>clean(body.match(new RegExp('^\\s*(?:[-*]\\s*)?'+k+'\\s*[:：](.+)$','im'))?.[1]||'');
  return {path:get('path'),worktree:get('worktree'),base:get('base')};
}
function access(p){
  const w=p.workspace;
  if(!w?.path||!path.isAbsolute(w.path))return null;
  const root=canonical(w.path),name=clean(w.worktree||'');
  const writes=(p.editable||[]).map(clean).filter(x=>x&&!negative.test(x))
    .map(x=>canonical(path.resolve(root,x.replace(/\/\*\*?$/,''))));
  return {root,name,writes};
}
const under=(p,r)=>p===r||p.startsWith(r+path.sep);
function conflict(a,b){
  const claimed=(a.exclusiveResources||[]).find(x=>b.exclusiveResources?.some(y=>x.key===y.key));
  if(claimed)return claimed.key;
  const l=access(a),r=access(b);if(!l||!r)return null;
  const touch=(x,y)=>x.writes.some(p=>under(p,y.root)||under(y.root,p)||y.writes.some(q=>under(p,q)||under(q,p)));
  if(touch(l,r)||touch(r,l)||(l.name&&l.name===r.name&&!negative.test(l.name)&&(l.writes.length||r.writes.length)))return 'worktree:'+l.root;
  return null;
}
const lowModel=model=>typeof model==='string'&&/(?:^|[-/_.\s])haiku(?:$|[-/_.:\s])/i.test(model);
const stops=['production_data','shared_environment','safety_stop','blocked','out_of_scope','human_checkpoint'];
function validate(p){
  const w=access(p),spec=p.instructions;
  check(w&&text(p.workspace.worktree)&&text(p.workspace.base)&&Array.isArray(p.editable),p.id+'：工作區須有絕對 path、worktree、base 與可修改範圍（唯讀寫無）');
  check(spec?.protectSensitive===true,p.id+'：派工須保護敏感輸出');
  for(const key of ['rules','inputFormat','exceptions','forbidden'])check(text(spec[key]),p.id+'：派工缺 '+key);
  check(Array.isArray(p.dependencies)&&Array.isArray(spec.stops)&&spec.stops.every(s=>stops.includes(s.kind)&&text(s.when)),p.id+'：逐條列停止類別與情況，產品錯誤記缺陷後繼續');
  if(p.deliveryRole==='test')check(text(p.commit)&&p.commit===p.workspace.base&&spec.dedicated===true&&!w.writes.some(x=>under(x,w.root)||under(w.root,x)),p.id+'：同版測試須使用該 commit 的專用唯讀工作區');
}
function otherLanes(run){
  const others=[],reserved=[];
  for(const lane of run?lanes.all(run):[]){
    if(path.resolve(lane.run)===path.resolve(run))continue;
    const cfg=path.join(lane.run,'binding.json');
    const name=fs.existsSync(cfg)?JSON.parse(fs.readFileSync(cfg)).dispatchAudit?.snapshot:null;
    const file=path.join(lane.run,name||'dispatch.json');
    if(fs.existsSync(file)){
      const pkgs=JSON.parse(fs.readFileSync(file)).packages||{};
      others.push(...(pkgs.inFlight||[]));reserved.push(...Object.values(pkgs).flat());
    }
  }
  return {others,reserved};
}
function preflight(run,binding,draft,previous,collecting=[]){
  const p=draft.packages,active=p.inFlight,strict=binding.workflowVersion===11;
  const {others,reserved}=otherLanes(run);
  for(const [i,a] of active.entries()){
    const operator=a.handle==='main'||String(a.handle).startsWith('resource:');
    check(![a.model,a.baseline?.model].some(lowModel),a.id+'：低於 Sonnet，請交監督處理');
    if(strict&&!operator)validate(a);
    if(strict&&a.deliveryRole==='test')check(!a.editable?.some(x=>!negative.test(clean(x))),'受驗工作區與測試包均須唯讀');
    for(const b of [...active.slice(0,i),...others]){
      const key=conflict(a,b);
      check(!key,'resource_conflict '+a.id+' / '+b.id+' '+key);
    }
    if(a.deliveryRole==='test'&&a.workspace)for(const b of [...reserved,...p.ready,...p.completed,...p.returned,...p.blocked])
      if(b.workspace&&access(b)?.writes.length&&conflict({...a,exclusiveResources:[]},b))throw Error('測試與實作工作區必須分開：'+a.id+' / '+b.id);
  }
  if(strict)for(const old of previous?.packages?.inFlight||[]){
    if(old.handle==='main'||String(old.handle).startsWith('resource:'))continue;
    const now=active.find(i=>i.id===old.id);
    if(!now||now.handle!==old.handle)check(collecting.includes(old.id),'須先 collect 收回原代理：'+old.id);
    else check(['workspace','editable','commit','deliveryRole','instructions'].every(k=>JSON.stringify(old[k])===JSON.stringify(now[k])),'在途工作包不可換版或變更工作區與條件：'+old.id);
  }
}
// Only the author fixes missing report fields. A missing disposition belongs to
// the mainline. Neither ever consumes a quality attempt.
function receive(run,binding,p,result){
  const data=result.input,kind=data.verdict?.kind;
  if(kind==='format'){
    const {missing,reportId}=data.verdict;
    check(text(reportId)&&Array.isArray(missing)&&missing.length&&missing.every(text),'格式退補要列回報編號與缺項');
    check(!result.updates.length&&!result.ruling,'格式退補不能改驗收');
    const prior=p.formatReturns||[];
    result.state={...p,list:'inFlight',formatReturns:prior.some(x=>x.reportId===reportId)?prior:[...prior,{reportId,missing,handle:p.handle,model:p.model||p.baseline?.model}]};
    delete result.state.id;delete result.state.evidence;
    return;
  }
  if(p.formatReturns)result.state.formatReturns=p.formatReturns;
  for(const field of ['workspace','editable','deliveryRole','handle','model','commit','acceptanceIds','dependencies']){
    if(p[field]!==undefined&&result.state[field]===undefined)result.state[field]=p[field];
  }
  if(p.formatReturns?.length)check(result.state.handle===p.handle&&(!p.model||result.state.model===p.model),'格式只能由原人原模型補');
  if(p.instructions)result.state.instructions=p.instructions;
  if(p.deliveryRole==='test'&&kind!=='external'&&(binding.workflowVersion===11||data.testRun)){
    check(result.state.handle===p.handle&&p.commit===result.state.commit,'同版測試必須由原人交回受驗版本');
    const checked=require('./verify-run.cjs').receive(run,p,data.testRun);
    result.state.testRun=checked;
    if(p.testRun)result.state.testHistory=[...(p.testHistory||[]),p.testRun];
    check(!(checked.pending.length||checked.defects.length)||!result.updates.some(u=>u.status==='PASS'),'未驗或待真實串接不得採認');
  }
  if(binding.workflowVersion!==11)return;
  check(Array.isArray(data.findings),'第⑤節待判定發現必填，沒有填 []，漏填請原人原模型補');
  for(const [i,f] of data.findings.entries()){
    check(text(f?.observation),'待判定發現缺原件內容，原人補');
    check(['defect','supervisor','dismissed'].includes(f.action)&&text(f.reason),'主線補第 '+(i+1)+' 項去向及理由');
  }
  result.state.findings=data.findings;
}
// Mixed edits remain visible. Match a task path, never just a filename.
function bookkeeping(item,run,wp){
  const target=file=>{
    if(!file)return false;
    const p=path.normalize(file);
    return /(?:^|\/)\.(?:claude|codex)\/long-task(?:-supervisor)?\/[^/]+\//.test(p)||
      [run,wp,wp&&fs.existsSync(path.join(path.dirname(wp),'state.md'))&&path.dirname(wp)].some(root=>root&&path.isAbsolute(p)&&under(p,path.resolve(root)));
  };
  if(!/^(?:sed|perl)\s/.test(item))return target(item);
  const tokens=item.match(/"[^"]*"|'[^']*'|\S+/g)||[];
  if(tokens.some(x=>!/^['"]/.test(x)&&/[;|&><]/.test(x)))return false;
  const expr=tokens.findIndex((x,i)=>i>0&&!x.startsWith('-')&&!["''",'""'].includes(x));
  return expr>0&&tokens.length>expr+1&&tokens.slice(expr+1).every(x=>target(x.replace(/^['"]|['"]$/g,'')));
}
module.exports={otherLanes,bookkeeping,fromText,conflict,lowModel,preflight,receive,stops};
