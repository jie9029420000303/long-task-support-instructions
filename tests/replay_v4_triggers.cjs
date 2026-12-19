#!/usr/bin/env node
'use strict';
// Read-only ENV-31 replay. Original rows and identifiers stay on the user's machine.
// Compare compound identities (not row order), definitions and enablement independently.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const [source,out]=process.argv.slice(2);
assert(source&&out&&path.isAbsolute(source)&&path.isAbsolute(out),'Usage: node replay_v4_triggers.cjs ABSOLUTE_ENV_LANE ABSOLUTE_NEW_DIRECTORY');
const invFile=path.join(source,'protection/inventory.json'),collected=path.join(source,'collect/ENV-31.json');
const logs=['trg.log','trg2.log'].map(s=>path.join(source,'evidence/ENV-31/data',s)),sources=[invFile,collected,...logs];
const read=file=>JSON.parse(fs.readFileSync(file)),hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const before=sources.map(file=>hash(fs.readFileSync(file)));
const inv=read(invFile),runReceipt=read(collected).testRun,commit=runReceipt.before;
assert(commit&&commit===runReceipt.after&&runReceipt.results.some(r=>r.id==='N2'&&r.inputSource==='real'));
const groups=['protection_triggers','mixed_guards','non_guard_triggers_do_not_touch'];
const key=(a,b,c)=>hash(JSON.stringify([a,b,c]));
const expected=groups.flatMap(group=>inv[group].map((v,i)=>({group,index:i,key:key(v.schema,v.table,v.trigger),
  definition:hash(v.definition),state:group==='protection_triggers'?'D':v.tgenabled})));
assert.equal(new Set(expected.map(x=>x.key)).size,expected.length);
function compare(rows){
  const seen=new Map(rows.map((x,i)=>[key(x.schema,x.tbl,x.trig),i]));
  assert.equal(seen.size,rows.length,'duplicate');
  const proof=expected.map(x=>{
    const i=seen.get(x.key),row=rows[i];assert(row,'missing');
    assert.equal(hash(row.def),x.definition,'definition');
    assert.equal(row.en,x.state,'state');
    seen.delete(x.key);return {...x,sourceRow:i};
  });
  assert.equal(seen.size,0,'extra');return proof;
}
function extract(file){
  const value=fs.readFileSync(file,'utf8');assert(value.startsWith('@@RESULT'));
  const parts=JSON.parse(value.slice(8));assert.equal(parts.length,1);
  assert.equal(parts[0].rows.length,parts[0].rowCount);return parts[0].rows;
}
const env={...process.env};
for(const key of ['CODEX_THREAD_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID'])delete env[key];
fs.mkdirSync(out,{mode:0o700});
for(const [platform,base] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',base,'skills/long-task-supervisor/scripts'),run=path.join(out,platform);
  fs.mkdirSync(run,{mode:0o700});
  const save=(name,data)=>{const file=path.join(run,name);fs.writeFileSync(file,JSON.stringify(data)+'\n',{flag:'wx',mode:0o600});return file;};
  const cli=(file,...args)=>{
    const actor=file==='test-batch'&&args[0]==='freeze'?'supervisor':'executor';
    const vars=platform==='codex'?{CODEX_THREAD_ID:actor,CODEX_SESSION_ID:actor}:{CLAUDE_SESSION_ID:actor};
    return JSON.parse(execFileSync(process.execPath,[path.join(scripts,file+'.cjs'),...args],{env:{...env,...vars},encoding:'utf8',timeout:30000}));
  };
  const contract={criteria:[{id:'N2',requirement:'Check the two snapshots against the inventory',verify:'compound key, state, definition',verificationPlan:{checkAt:'criterion'}}]};
  const binding={platform,supervisorId:'supervisor',executorId:'executor',workflowVersion:11,workflowRevision:4,projectRoot:run,allowedRoots:[run,source],
    contractSha256:hash(fs.readFileSync(save('contract.json',contract)))};
  save('binding.json',binding);
  const pack={id:'N2-replay',deliveryRole:'test',commit,acceptanceIds:['N2'],handle:'agent:offline-replay'};
  save('dispatch.json',{packages:{inFlight:[pack]}});
  const checks=[['normal','original','match'],['boundary','reverse','match'],['error','missing','missing'],['error','duplicate','duplicate'],
    ['mutation','definition','definition'],['mutation','state','state'],['mutation','extra','extra']];
  const cases=checks.map(([kind,id,expected])=>({kind,id,target:'inventory',input:id,forbidden:'write',sources,
    steps:logs.map(file=>({operation:path.basename(file),expected,next:'record',compare:'exact'}))}));
  const seal=cli('verify-run',run,pack.id,save('plan.json',{author:pack.handle,blind:true,commit,cases}));
  const batchId=seal.id,environment='offline-replay',baseRow={batchId,environment,commit};
  const batchCases=cases.map(c=>({id:c.id,feature:'inventory',criteria:['N2'],expected:c.steps[0].expected,dependsOn:[],evidence:path.join(run,c.id+'.json')}));
  cli('test-batch','freeze',run,save('batch.json',{...baseRow,segment:'main',target:'replay',cases:batchCases}));
  const startedAt=new Date().toISOString(),results=[];
  for(const c of cases){
    const steps=logs.map(file=>{
      const rows=extract(file);
      if(c.id==='reverse')rows.reverse();
      if(c.id==='missing')rows.pop();
      if(c.id==='duplicate')rows[0]=rows[1];
      if(c.id==='definition')rows[0].def+='!';
      if(c.id==='state')rows[0].en='?';
      if(c.id==='extra')rows.push({...rows[0],trig:'isolated-counterexample'});
      let observed='match';
      try{
        const proof=compare(rows);
        if(c.id==='original')save(path.basename(file)+'.proof.json',{sha256:hash(fs.readFileSync(file)),proof});
      }catch(e){assert(e instanceof assert.AssertionError);observed=e.message.split('\n')[0];}
      assert.equal(observed,c.steps[0].expected);
      return {operation:path.basename(file),observed,next:'record'};
    });
    const data={id:c.id,inputSource:'real',calls:2,target:c.target,effects:[],steps,sources};
    const evidence=save(c.id+'.json',{...data,planId:seal.id,commit});
    results.push({...data,evidence});
    cli('test-batch','result',run,save('result-'+c.id+'.json',{...baseRow,id:c.id,evidence,outcome:'PASS'}));
  }
  const verify=require(path.join(scripts,'verify-run.cjs'));
  pack.testRun=verify.receive(run,pack,{planId:seal.id,startedAt,before:commit,after:commit,results,ran:results.length});
  const reviewed=verify.review(run,pack,{criterionId:'N2'});
  assert(reviewed.eligible);save('review.json',reviewed);
  const files=results.map(v=>({path:v.evidence,sha256:hash(fs.readFileSync(v.evidence))}));
  const submission=require(path.join(scripts,'submission-review.cjs'));
  const review=submission.build(run,binding,{inFlight:[pack]},[pack.id],files);
  // This is an evidence replay only. Do not record a live submission, verdict, or authorization.
  const summary={platform,commit,originalPlan:runReceipt.planId,sourceDigests:before,counts:Object.fromEntries(groups.map(g=>[g,inv[g].length])),
    rows:expected.length,snapshots:logs.length,checks:review.testIndex[0].cases.map(c=>[c.id,...c.steps.map(s=>s.observed)])};
  save('summary.json',summary);console.log(JSON.stringify(summary));
}
assert.deepEqual(sources.map(file=>hash(fs.readFileSync(file))),before);
