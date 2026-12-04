'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const os=require('node:os');
const path=require('node:path');
const base=process.env.CODEX_SUPERVISOR_SCRIPTS||path.resolve(__dirname,'../codex/.agents/skills/long-task-supervisor/scripts');
const probes=require(path.join(base,'route-probe.cjs'));
const fallback=require(path.join(base,'model-fallback.cjs'));
const route=require(path.join(base,'model-route.cjs'));
const claude='anthropic-apikey/',openai='openai-apikey/',opus=claude+'claude-opus-5-5',sol=openai+'gpt-6.2-sol';
const save=(p,data)=>fs.writeFileSync(p,JSON.stringify(data));

test('credential changes bypass stale probes and clear only older matching refusals after a completed stream',async t=>{
  const run=fs.mkdtempSync(path.join(os.tmpdir(),'api-credentials-'));
  const count={};let pass=false;
  const server=http.createServer(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;
    const model=JSON.parse(body).model;
    count[model]=(count[model]||0)+1;
    res.end(pass&&model===opus?'data: {"type":"response.completed"}\n':'data: {"type":"response.failed","error":{"code":"credit_balance_exhausted"}}\n');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const env={OPENCODEX_HOME:run,LONG_TASK_HOME:run,LONG_TASK_PROBE_URL:'http://127.0.0.1:'+server.address().port};
  const old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  Object.assign(process.env,env);
  t.after(()=>{
    for(const [key,value] of Object.entries(old)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
    server.close();fs.rmSync(run,{recursive:true,force:true});
  });
  const config=(key,pool=[],label='initial')=>save(path.join(run,'config.json'),{providers:{
    'anthropic-apikey':{apiKey:key,apiKeyPool:pool.map(x=>({id:x,key:x,label}))},'openai-apikey':{apiKey:'openai-fixture'}
  }});
  const since=Date.now()-1000,until=Date.now()+60000;
  const month={at:since,until,basis:'monthly'};
  save(path.join(run,'anthropic-api-month.json'),month);
  save(path.join(run,'model-unavailable.json'),{[claude]:{since,until,basis:fallback.BILLING_BASIS},[openai]:{since,until,basis:fallback.BILLING_BASIS}});
  const state={apiMonth:month,rateLimits:{'executor|anthropic-apikey/':{since,until},'executor|openai-apikey/':{since,until}}};
  config('old-fixture');
  assert.deepEqual(await probes.recheckApiRoutes(run,[opus,sol]),{});
  assert.equal(fallback.syncApiMonth(state,run),false,'HTTP 200 with a failed stream keeps the old block');
  pass=true;
  config('old-fixture',['added-fixture']);
  const parallel=await Promise.all([probes.recheckApiRoutes(run,[opus,sol]),probes.recheckApiRoutes(run,[opus,sol])]);
  const evidence=parallel.find(x=>x[claude]);
  assert.equal(count[opus],2,'a new pool key forces a live probe and other runs reuse the same probe');
  assert.equal(count[sol],1,'the other provider did not change');
  assert.equal(fallback.applyApiRecovery(state,evidence),true);
  assert.equal(fallback.syncApiMonth(state,run),true);
  fallback.syncUnsupported(state,run);
  assert.equal(state.rateLimits['executor|anthropic-apikey/'],undefined,'shared state cannot revive the obsolete block');
  assert.ok(state.rateLimits['executor|openai-apikey/'],'another provider is unaffected');
  fallback.recordApiMonth(state,run,until,'new refusal',evidence[claude].at+1);
  fallback.syncApiMonth(state,run);
  assert.equal(state.apiMonth.at,evidence[claude].at+1,'a later refusal still applies');
  config('old-fixture',['added-fixture'],'renamed');
  await probes.recheckApiRoutes(run,[opus,sol]);
  assert.equal(count[opus],2,'a label change does not spend a request');
  config('replaced-fixture',['added-fixture']);
  await probes.recheckApiRoutes(run,[opus,sol]);
  assert.equal(count[opus],3,'replacement also forces a fresh probe');
  assert.doesNotMatch(fs.readFileSync(path.join(run,'api-recheck-anthropic-apikey.json'),'utf8'),/fixture/);
});

test('executors start at High across native model families and explicit thinking still wins',()=>{
  for(const model of [opus,sol,'gpt-6.1-terra']){
    const input={supervisorModel:opus,roles:['executor'],catalogs:{executor:[{id:model,efforts:['high','xhigh']}]}};
    assert.equal(route.resolve(input).roles.executor.effort,'high');
    assert.equal(route.resolve({...input,overrides:{executor:{effort:'xhigh'}}}).roles.executor.effort,'xhigh');
  }
});
