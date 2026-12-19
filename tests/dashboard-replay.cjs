// Input is Jay's existing retained, de-identified measurement archive, opened
// read-only. Import only usage counters into a separate test archive.
'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const [scripts,old,...runs]=process.argv.slice(2);
const store=require(path.resolve(scripts,'telemetry-store.cjs')),dashboard=require(path.resolve(scripts,'dashboard-center.cjs'));
const db=new (require('node:sqlite').DatabaseSync)(old,{readOnly:true});
const archive=process.env.LONG_TASK_TELEMETRY_DIR;
assert(archive&&!fs.existsSync(archive),'Use a fresh temporary archive');
const totals=[];
for(const {payload} of db.prepare('SELECT payload FROM captures').all()){
  const {summary:s,facts:f}=JSON.parse(payload),run=runs[s.project==='GDB'?0:1],task=store.sha(fs.realpathSync(run));
  const binding=JSON.parse(fs.readFileSync(path.join(run,'binding.json')));
  assert.equal(binding.createdAt,s.start);
  const events=[],links=Object.entries(f.unambiguous_worker_links).map(([thread,[lane,pkg]])=>({thread,lane,pkg}));
  const role=x=>({'子代理':'worker','監督':'supervisor','執行主線':'executor'})[x];
  for(const [thread,[owner,,,usage]] of Object.entries(f.native_usage)){
    if(!usage)continue;
    const [input,cached,output,total]=usage;
    events.push({task,thread,id:store.sha(task+thread),kind:'native_usage',input,cached,output,total,at:s.cutoff,role:role(owner)});
  }
  for(const [id,[thread,ms,input,output,cached,owner]] of Object.entries(f.requests)){
    events.push({task,thread,id:store.sha(task+id),kind:'service_usage',input,cached,output,at:new Date(ms).toISOString(),role:role(owner)});
  }
  store.write(archive,task,()=>({events,checkpoint:{links}}));
  const c=dashboard.center([run]),first=c.snapshot(),p=Object.values(first.updated)[0];
  assert(p);assert.equal(p.totals.native_usage,s.native_usage.known_tokens);
  const before=c.bytes();
  assert.equal(Object.keys(c.snapshot(first.versions).updated).length,0);
  assert.equal(c.bytes(),before);
  totals.push({project:s.project,totals:p.totals,common:p.common,jobs:p.jobs.length,measured:p.jobs.filter(x=>x.actual).length,agents:p.agents,
    lanes:p.lanes.length,scores:Object.values(p.scores).map(x=>x[0]),formal:Object.keys(p.states).filter(id=>p.states[id]==='PASS'),rounds:p.review,firstBytes:before,hotBytes:c.bytes()-before});
}
db.close();console.log(JSON.stringify(totals,null,2));
