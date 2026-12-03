// v1.28.3: the amendment journal is the task's, so the hash it is checked against is the task's too (WebRPA 2026-12-02: two
// lanes opened at 22:11 kept the hash from that moment, the amendment at 22:12 changed the journal, and both lanes stopped
// with "Amendment journal changed" until the supervisor edited their binding.json by hand).
// Each test pins why it matters: an amendment recorded by any lane must not stop the other lanes or a watcher holding the
// binding in memory, and a lane must see the new contract state so its planning review is asked again.
const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const ROOT=path.resolve(__dirname,'..');
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const json=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

for(const [platform,dir] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.join(ROOT,dir,'skills/long-task-supervisor/scripts');
  const lanes=require(path.join(scripts,'lanes.cjs'));
  const contracts=require(path.join(scripts,'contract-state.cjs'));
  const audit=require(path.join(scripts,'dispatch-audit.cjs'));

  test(platform+': an amendment recorded from main or from a lane stops no other lane',t=>{
    const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'v1283-lane-state-'))),run=path.join(root,'run');
    const ids={CODEX_THREAD_ID:process.env.CODEX_THREAD_ID,CLAUDE_SESSION_ID:process.env.CLAUDE_SESSION_ID};
    t.after(()=>{fs.rmSync(root,{recursive:true,force:true});for(const [key,value] of Object.entries(ids))if(value===undefined)delete process.env[key];else process.env[key]=value;});
    process.env.CODEX_THREAD_ID='sup';process.env.CLAUDE_SESSION_ID='sup';
    fs.mkdirSync(run);
    const source=path.join(root,'source.txt');fs.writeFileSync(source,'Continue authorized work.\n');
    save(path.join(run,'contract.json'),{goal:'g',authorization:'QA only',criteria:['A1','B1','C1'].map(id=>({id,requirement:id,verify:'read',source:'source.txt:1'})),sources:[{path:source,sha256:sha(source)}]});
    save(path.join(run,'binding.json'),{platform,supervisorId:'sup',executorId:'exec-main',allowedRoots:[root],contractSha256:sha(path.join(run,'contract.json'))});
    save(path.join(run,'daemon-state.json'),{phase:'watching'});
    save(path.join(run,'deploy.json'),{deploy:null,at:new Date().toISOString()});
    save(path.join(run,'segments.json'),{schemaVersion:1,segments:[{id:'a',criteria:['A1'],dependsOn:[],lane:'main'},{id:'b',criteria:['B1'],dependsOn:[]},{id:'c',criteria:['C1'],dependsOn:[]}]});
    const amend=(where,binding,n)=>contracts.append(where,binding,{id:'AMEND-'+n,contractSha256:binding.contractSha256,
      authority:{role:'user',quote:'Continue authorized work',locator:'message '+n,at:new Date(Date.now()-1000).toISOString(),source:{path:source,sha256:sha(source)}},
      changes:[{action:'authorization',id:'AUTH-'+n,scope:'QA',instruction:'Continue A and B'}]});
    const main=json(path.join(run,'binding.json'));
    amend(run,main,1);
    lanes.confirm(run,{limit:3,quote:'開三條',at:'2026-12-02T22:00:00+08:00'});
    const b=lanes.add(run,{id:'b'},['A1','B1','C1'],{executorId:'exec-b',binding:()=>({}),state:{phase:'watching'}});
    const c=lanes.add(run,{id:'c'},['A1','B1','C1'],{executorId:'exec-c',binding:()=>({}),state:{phase:'watching'}});
    const laneB=json(path.join(b.run,'binding.json')),laneC=json(path.join(c.run,'binding.json'));
    assert.equal('contractStateSha256' in laneB,false,'a lane keeps no copy of the task hash that could go stale');
    const before=audit.planningBasis(laneB,b.run);

    amend(run,json(path.join(run,'binding.json')),2);
    for(const [where,binding] of [[b.run,laneB],[c.run,laneC]])
      assert.equal(contracts.effective(where,binding).authorizationUpdates.length,2,'a lane reads the amendment main recorded');
    assert.notEqual(audit.planningBasis(laneB,b.run),before,'the lane is asked to review its plan against the new contract state');

    amend(b.run,laneB,3);
    assert.equal(contracts.effective(run,main).authorizationUpdates.length,3,'a watcher holding the main binding from before is not stopped');
    assert.equal(json(path.join(run,'binding.json')).contractStateSha256,sha(path.join(run,'contract-amendments.jsonl')));
    // A lane opened before this fix still carries the hash from when it was opened; it is no longer read.
    save(path.join(c.run,'binding.json'),{...laneC,contractStateSha256:'0'.repeat(64)});
    assert.equal(contracts.effective(c.run,json(path.join(c.run,'binding.json'))).authorizationUpdates.length,3);
  });
}
