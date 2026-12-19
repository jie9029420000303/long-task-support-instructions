// Read-only private replay: node tests/replay_v4_actions.cjs GDB_PREP_DIR CODEX_SESSION_DAY.
// Record only hashes, IDs, times and the independently replayed dispatch decisions.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const [root,day]=process.argv.slice(2);
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const read=file=>JSON.parse(fs.readFileSync(file));
const lines=file=>fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(JSON.parse);
const run=path.join(root,'run'),web=path.join(run,'lanes','WEB');
const planFile=path.join(run,'segments.json'),snapshotFile=path.join(web,'dispatch.json'),historyFile=path.join(web,'dispatch-history.jsonl');
const source=read(planFile),snap=read(snapshotFile),history=lines(historyFile),binding=read(path.join(web,'binding.json'));
const ids=[68,69,70].map(n=>'WP-WEB-'+n);
const sources=Object.fromEntries([planFile,snapshotFile,historyFile,path.join(root,'pause-1217','WEB.md')].map(f=>[path.basename(f),hash(f)]));
const workers=[];
const logs=fs.readdirSync(day).filter(f=>/^rollout-2026-12-17T10-45-2\d-.*\.jsonl$/.test(f)).map(f=>path.join(day,f));
for(const id of ids){
  const file=path.join(snap.workPackageDirectory,id+'.md');
  const item=Object.values(snap.packages).flat().find(i=>i.id===id);
  assert.equal(item.segment,'ART');assert.equal(item.segmentAction,'develop');
  const dependencies=fs.readFileSync(file,'utf8').match(/^\[工作包\].*依賴：(.+)$/m)[1].split('、');
  if(item.dependencies)assert.deepEqual(item.dependencies,dependencies);
  assert.ok(dependencies.every(dependency=>snap.packages.completed.some(i=>i.id===dependency)));
  assert.equal(history.some(row=>row.inFlight.some(i=>i.id===id)),false);
  const match=logs.filter(log=>{
    const meta=JSON.parse(fs.readFileSync(log,'utf8').split('\n')[0]).payload;
    return meta.agent_path==='/root/'+id.toLowerCase().replaceAll('-','_')&&[meta.session_id,meta.parent_thread_id].includes(binding.executorId);
  });
  assert.equal(match.length,1);
  const sourceFile=match[0],events=lines(sourceFile);
  const first=events.findIndex(e=>e.payload.type==='task_started'),end=events.findIndex((e,i)=>i>first&&['task_complete','turn_aborted'].includes(e.payload.type));
  assert.ok(first>=0&&end>first);
  const tools=events.slice(first,end).filter(e=>e.payload.type?.endsWith('call_output'));
  workers.push({id,sourceFile,item,agentId:events[0].payload.id,lastActivity:tools.at(-1).timestamp,
    firstActivity:events.slice(first,end).find(e=>['custom_tool_call','function_call'].includes(e.payload.type)).timestamp,
    wpHash:hash(file),nativeHash:hash(sourceFile),status:snap.packages.blocked.includes(item)?'blocked':'completed'});
}
const overlapMs=Math.min(...workers.map(w=>Date.parse(w.lastActivity)))-Math.max(...workers.map(w=>Date.parse(w.firstActivity)));
assert.ok(overlapMs>0);
const results=[];
for(const dir of ['codex/.agents','claude-code/.claude']){
  const scripts=path.resolve(__dirname,'..',dir,'skills/long-task-supervisor/scripts');
  const actions=require(path.join(scripts,'segment-actions.cjs'));
  const observation=require(path.join(scripts,'action-observation.cjs'));
  const isolated=fs.mkdtempSync(path.join(os.tmpdir(),'v4-web-'));
  try{
    const save=p=>fs.writeFileSync(path.join(isolated,'segments.json'),JSON.stringify(p));
    fs.writeFileSync(path.join(isolated,'binding.json'),'{}');save(source);
    const replay=(i,op)=>({packages:{inFlight:[{...workers[i].item,handle:'agent:same',segmentAction:op}]}});
    for(const i of [0,1,2])assert.throws(()=>actions.dispatchCheck(isolated,replay(i,'develop')),/WEB\/develop/);
    const split=structuredClone(source),art=split.segments.find(s=>s.id==='ART');
    art.actions.push({kind:'develop',id:'inventory',authorization:'replay-only',requires:[],criteria:art.criteria});
    actions.validate(split.segments);save(split);
    actions.dispatchCheck(isolated,replay(1,'inventory'));
    assert.throws(()=>actions.dispatchCheck(isolated,replay(1,'develop'),replay(1,'inventory')),/WEB\/develop/);
    assert.throws(()=>actions.dispatchCheck(isolated,replay(2,'develop')),/WEB\/develop/);
    const observed=observation.inspect([],workers.map(w=>({id:w.agentId,sourceFile:w.sourceFile})),new Set(ids));
    assert.deepEqual(observed.issues.map(r=>r.id),ids);
    results.push({adapter:dir,existingPlanAllBlocked:true,isolatedInventoryAllowed:true,sameHandleSwitchBlocked:true,mergeWithoutReceiptBlocked:true,unregisteredNativeStarts:observed.issues.length});
  }finally{fs.rmSync(isolated,{recursive:true,force:true});}
}
console.log(JSON.stringify({sources,events:workers.map(({id,status,firstActivity,lastActivity,wpHash,nativeHash})=>({id,status,firstActivity,lastActivity,wpHash,nativeHash})),
  overlapMs,interval:'first tool call to last tool result before turn end, historical Codex evidence only',results},null,2));
