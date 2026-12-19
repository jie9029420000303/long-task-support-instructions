// The segment table of a run (Jay 2026-11-25): a segment is a group of related acceptance criteria and their
// dependencies. The executor's mainline loads one segment at a time, sends its packages to subagents, takes each delivery
// in, and submits the segment's criteria as soon as their packages are adopted, the rest staying remaining (Jay 2026-12-02 5A); the supervisor rules on that segment's criteria while the mainline
// starts the next. Before, the unit of review was a candidate grouped by scenario, code and test path, which did not map
// to criteria: 工區 E sent 122 submissions in 11/18～11/24 and had 1 of 45 criteria passed after 11 days.
// The supervisor writes the table (it knows the whole task); the mainline proposes changes by question. It is the
// supervisor's plan, not Jay's words, so it lives beside the locked contract instead of in its amendment journal.
'use strict';
const fs=require('node:fs'),path=require('node:path');
const FILE='segments.json';
const ID=/^[A-Za-z0-9_-]+$/;
const need=(ok,message)=>{if(!ok)throw Error(message);};
// Every criterion in scope belongs to exactly one segment; a segment depends only on other segments, without a cycle.
// A segment may carry its smoke graph and live tests (segment-tests.cjs, v1.29.0); efficient lists the criteria with an
// efficiency expectation, which a smoke scenario has to cover.
function validate(input,criterionIds,efficient=new Set()){
  const tests=require('./segment-tests.cjs');
  const segments=Array.isArray(input)?input:input?.segments;
  need(Array.isArray(segments)&&segments.length,'segments 至少要有一個區段');
  const ids=new Set(),owner=new Map(),known=new Set(criterionIds);
  for(const segment of segments){
    need(segment&&ID.test(segment.id||'')&&!ids.has(segment.id),'區段 ID 要唯一，只用英數字、底線或連字號：'+JSON.stringify(segment?.id));ids.add(segment.id);
    need(Array.isArray(segment.criteria)&&segment.criteria.length,'區段 '+segment.id+' 沒有列驗收條文');
    for(const id of segment.criteria){
      need(known.has(id),'區段 '+segment.id+' 列了有效契約裡沒有的條文：'+id);
      need(!owner.has(id),'條文 '+id+' 同時在區段 '+owner.get(id)+' 與 '+segment.id);owner.set(id,segment.id);
    }
    need(segment.interfaces===undefined||Array.isArray(segment.interfaces)&&segment.interfaces.every(i=>typeof i==='string'&&i.trim()),'interfaces 要列明區段主責的共用介面');
    need(segment.dependsOn===undefined||Array.isArray(segment.dependsOn),'區段 '+segment.id+' 的 dependsOn 要是陣列');
  }
  const missing=[...known].filter(id=>!owner.has(id));
  need(!missing.length,'這些條文沒有分進任何區段：'+missing.join('、'));
  for(const segment of segments)for(const dep of segment.dependsOn||[])need(ids.has(dep)&&dep!==segment.id,'區段 '+segment.id+' 依賴不存在的區段：'+dep);
  tests.acyclic(segments.map(s=>({...s,dependsOn:s.actions?s.hardDependsOn||[]:s.dependsOn||[]})),'區段依賴形成循環：');
  const out=segments.map(segment=>({id:segment.id,...(segment.title?{title:String(segment.title)}:{}),criteria:[...segment.criteria],dependsOn:[...(segment.dependsOn||[])],
    ...(segment.lane?{lane:String(segment.lane)}:{}),...(segment.interfaces?{interfaces:[...segment.interfaces]}:{}),...tests.validateSegment(segment,efficient),...require('./segment-actions.cjs').fields(segment)}));
  require('./segment-actions.cjs').validate(out);
  tests.validateTable(out);
  return out;
}
function read(run){
  const file=require('./lanes.cjs').taskFile(run,FILE);
  return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).segments:null;
}
function write(run,input,criterionIds,binding){
  const lanes=require('./lanes.cjs');
  return lanes.withTaskLock(lanes.taskRun(run),'lane-schedule.lock',()=>writeLocked(run,input,criterionIds,binding));
}
function writeLocked(run,input,criterionIds,binding){
  // A segment names the lane that works on it (Jay 2026-12-02 1A); without one it is main's.
  const segments=validate(input,criterionIds,new Set(Object.keys(require('./efficiency.cjs').expectations(run)))),file=require('./lanes.cjs').taskFile(run,FILE),lanes=require('./lanes.cjs').all(run).map(lane=>lane.id);
  for(const segment of segments)need(!segment.lane||lanes.includes(segment.lane),'區段 '+segment.id+' 分給不存在的線：'+segment.lane+'（現有 '+lanes.join('、')+'）');
  // A run opened before v1.29.0 registers how it deploys before its next segment table (Jay 2026-12-04 3A).
  const tests=require('./segment-tests.cjs'),registered=tests.readDeploy(run);
  need(registered,'這個任務還沒登記部署方式：先用 supervise.cjs deploy RUN <檔> 登記（{"commands":["部署指令開頭"],"minutes":一次部署幾分鐘,"repo":"部署的提交所在 repo 絕對路徑"}，沒有部署要驗就寫 null），再寫區段表');
  tests.requireSmoke(run,segments,registered.deploy);
  // R6I-13: a new task stores each action version as its full commit. init passes the binding it has not written yet.
  const config=path.join(require('./lanes.cjs').taskRun(run),'binding.json');
  require('./segment-actions.cjs').pin(run,binding||(fs.existsSync(config)?JSON.parse(fs.readFileSync(config,'utf8')):{}),segments);
  fs.writeFileSync(file+'.tmp',JSON.stringify({schemaVersion:1,updatedAt:new Date().toISOString(),segments},null,2)+'\n');
  fs.renameSync(file+'.tmp',file);
  return segments;
}
// Each segment with its criteria passed so far, from the acceptance items of the dispatch snapshot.
function progress(segments,items=[]){
  if(!segments)return null;
  const status=new Map(items.map(item=>[item.id,item.status]));
  return segments.map(segment=>({id:segment.id,...(segment.title?{title:segment.title}:{}),...(segment.lane?{lane:segment.lane}:{}),dependsOn:segment.dependsOn,criteria:segment.criteria,
    passed:segment.criteria.filter(id=>['PASS','EXCLUDED'].includes(status.get(id)))}));
}
module.exports={FILE,validate,read,write,progress,actionBlockers:require('./segment-actions.cjs').blockers};
