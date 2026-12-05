// Before the watcher switches a chat to a model it sends one small request for that model through OpenCodex and only
// switches when the request completes (Jay 2026-11-27 decision 44:「背景程序偵測到有條件改變，要做模型替換，能不能先
// 自己打API測試，會通的再一次替換」). 2026-11-27 13:54～14:16 both supervisors were switched to the OpenAI API Sol,
// whose balance was used up, and fell to OpenRouter only after their own turns were refused there; the 15:46 test told
// the same answer in 2.6 seconds (HTTP 200 stream, response.failed, credit_balance_exhausted). One answer per model is
// kept for a minute in a file every run on this Mac reads, so three runs switching at once send one request.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const PROBE_TTL_MS=60000,PROBE_TIMEOUT_MS=45000;
const home=()=>process.env.OPENCODEX_HOME||path.join(os.homedir(),'.opencodex');
function endpoint(){
  if(process.env.LONG_TASK_PROBE_URL)return process.env.LONG_TASK_PROBE_URL;
  let port=10100;try{port=JSON.parse(fs.readFileSync(path.join(home(),'config.json'),'utf8')).port||port;}catch{}
  return 'http://127.0.0.1:'+port+'/v1/responses';
}
function cacheFile(run){return require('./model-fallback.cjs').sharedFile(run,'route-probe.json');}
function readCache(run){try{return JSON.parse(fs.readFileSync(cacheFile(run),'utf8'));}catch{return {};}}
function writeCache(run,model,result,now){
  const all=readCache(run),file=cacheFile(run);
  for(const [key,item] of Object.entries(all))if(now-item.at>=PROBE_TTL_MS)delete all[key];
  all[model]=result;
  try{fs.mkdirSync(path.dirname(file),{recursive:true});const temp=file+'.'+process.pid+'.tmp';fs.writeFileSync(temp,JSON.stringify(all)+'\n');fs.renameSync(temp,file);}catch{}
}
// The provider's own error, from a JSON body or from the stream's error event.
function errorOf(text){
  for(const line of String(text||'').split('\n')){
    const json=line.startsWith('data:')?line.slice(5).trim():line.trim();
    if(!json.startsWith('{'))continue;
    let row;try{row=JSON.parse(json);}catch{continue;}
    const error=row.error||row.response?.error||(typeof row.detail==='string'?{message:row.detail}:null);
    if(error)return {code:error.code||error.type||null,message:String(error.message||'').slice(0,200)};
  }
  return null;
}
async function request(model){
  const body={model,instructions:'Reply with OK only.',input:[{role:'user',content:[{type:'input_text',text:'Reply with OK only.'}]}],stream:true,store:false};
  try{
    const response=await fetch(endpoint(),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(PROBE_TIMEOUT_MS)});
    const text=await response.text();
    const ok=response.status===200&&text.includes('"type":"response.completed"');
    return {ok,status:response.status,...(ok?{}:errorOf(text)||{code:null,message:text.slice(0,200)})};
  }catch(error){return {ok:false,status:null,code:error.name==='TimeoutError'?'timeout':'unreachable',message:String(error.message||error).slice(0,200)};}
}
// A run under the system temp directory is a test: it never asks the real OpenCodex unless a probe URL is named.
async function probe(model,run,now=Date.now(),{fresh=false}={}){
  if(!process.env.LONG_TASK_PROBE_URL&&run&&require('./claude-quota.cjs').temporary(run))return {model,ok:true,at:now,skipped:true};
  const known=readCache(run)[model];
  if(!fresh&&known&&now-known.at<PROBE_TTL_MS)return known;
  const result={model,...await request(model),at:now};
  writeCache(run,model,result,now);
  return result;
}
// A model whose probe failed within the last minute, for any run on this Mac.
function failedRecently(model,run,now=Date.now()){
  const known=readCache(run)[model];
  return Boolean(known&&!known.ok&&now-known.at<PROBE_TTL_MS);
}
// Only API credential changes invalidate old probe results. Labels and unrelated settings do not.
function credentials(){
  let providers;
  try{providers=JSON.parse(fs.readFileSync(path.join(home(),'config.json'),'utf8')).providers;}catch{return {};}
  return Object.fromEntries(['anthropic-apikey','openai-apikey'].flatMap(provider=>{
    const config=providers?.[provider];
    const pool=Array.isArray(config?.apiKeyPool)?config.apiKeyPool.map(({id,key})=>[id,key]):[];
    if(!config||config.disabled||!(config.apiKey||pool.length))return [];
    const revision=crypto.createHash('sha256').update(JSON.stringify([config.apiKey,pool,config.apiKeySelectionRevision])).digest('hex');
    return [[provider,revision]];
  }));
}

function readCheck(file){
  try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return {};}
}

// A successful completed stream supersedes earlier refusals even in other runs. The lock deduplicates the
// paid probe and the atomic receipt lets a restarted watcher reuse the evidence.
async function recheckApiRoutes(run,models){
  const {sharedFile,billingAccount}=require('./model-fallback.cjs');
  const successes={};
  for(const [provider,revision] of Object.entries(credentials())){
    const file=sharedFile(run,'api-recheck-'+provider+'.json');
    const prior=readCheck(file);
    if(prior.success)successes[provider+'/']=prior.success;
    const model=models.find(id=>billingAccount(id)===provider+'/');
    if(!model||prior.revision===revision)continue;
    const lock=file+'.lock';
    fs.mkdirSync(path.dirname(file),{recursive:true});
    try{fs.writeFileSync(lock,String(process.pid),{flag:'wx'});}
    catch(error){
      if(error.code!=='EEXIST')throw error;
      // Recover a lock left by a dead watcher on the next pass.
      let owner;try{owner=Number(fs.readFileSync(lock,'utf8'));}catch{continue;}
      if(require('./process-probe.cjs').probe(owner)===false)fs.rmSync(lock,{force:true});
      continue;
    }
    try{
      const saved=readCheck(file);
      if(saved.success)successes[provider+'/']=saved.success;
      if(saved.revision===revision)continue;
      const result=await probe(model,run,Date.now(),{fresh:true});
      if(result.skipped||credentials()[provider]!==revision)continue;
      const success=result.ok?{model,at:result.at}:saved.success;
      const temp=file+'.'+process.pid+'.tmp';
      fs.writeFileSync(temp,JSON.stringify({revision,checkedAt:result.at,ok:result.ok,success})+'\n',{mode:0o600});
      fs.renameSync(temp,file);
      if(success)successes[provider+'/']=success;
    }finally{fs.rmSync(lock,{force:true});}
  }
  return successes;
}
module.exports={PROBE_TTL_MS,PROBE_TIMEOUT_MS,endpoint,errorOf,probe,failedRecently,recheckApiRoutes};
