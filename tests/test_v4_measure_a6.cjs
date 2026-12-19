// A6 re-check, measurement (r5_measure A6 應修 1 and 備註 3). Isolated fixtures only, and every step a person takes goes
// through the telemetry.cjs entry point both installations ship. An A5 collection is rebuilt with the store's own write(),
// since it differs from what this collector writes only in the model name, and the last test drives the store directly
// because only a cleanup check writes the settlements it reads.
'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process'),{DatabaseSync}=require('node:sqlite');
const ROOTS={codex:'codex/.agents/skills/long-task-supervisor/scripts','claude-code':'claude-code/.claude/skills/long-task-supervisor/scripts'};
const PLATFORMS=Object.keys(ROOTS);
const scripts=platform=>path.resolve(__dirname,'..',ROOTS[platform]);
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const line=o=>JSON.stringify(o)+'\n';
const HOUR=3600000;
const says=(text,parts)=>{for(const part of parts)assert.ok(String(text).includes(part),'missing '+JSON.stringify(part)+' in: '+text);};
// Settings that move where the collector looks for native logs. Each call names its own HOME and archive.
const MOVES=['CODEX_HOME','CLAUDE_CONFIG_DIR','LT_CODEX_STATE_DB','LT_USAGE_LOG','LONG_TASK_TELEMETRY_DIR','LONG_TASK_HOME','NODE_TEST_CONTEXT'];
function telemetry(platform,args,env){
  const base={...process.env};for(const name of MOVES)delete base[name];
  const out=spawnSync(process.execPath,[path.join(scripts(platform),'telemetry.cjs'),...args],{encoding:'utf8',timeout:60000,env:{...base,...env}});
  const stderr=out.stderr.split('\n').filter(l=>l&&!/ExperimentalWarning|trace-warnings/.test(l)).join('\n');
  return {status:out.status,stderr,json:()=>JSON.parse(out.stdout)};
}
function scratch(t){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'measure-a6-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const frames=archive=>fs.readdirSync(path.join(archive,'journal')).filter(f=>/^\d{16}\.json$/.test(f)).sort()
  .map(f=>JSON.parse(fs.readFileSync(path.join(archive,'journal',f))));
// A V4 run whose native logs sit where the collector looks under HOME by default. The native log names the model with
// the route prefix Codex writes through OpenCodex, the proxy log without it. The executor's log holds one tool return.
function nativeRun(dir,platform){
  const home=path.join(dir,'home'),run=path.join(dir,'run'),created=Date.now()-HOUR,at=n=>new Date(created+n*60000).toISOString();
  fs.mkdirSync(run,{recursive:true});
  fs.writeFileSync(path.join(run,'binding.json'),line({workflowVersion:11,workflowRevision:4,platform,createdAt:at(0),projectRoot:'/project',
    supervisorId:'sup-a6',executorId:'exec-a6'}));
  const proxy=path.join(home,'.opencodex','usage.jsonl');
  fs.mkdirSync(path.dirname(proxy),{recursive:true});
  fs.writeFileSync(proxy,line({conversationId:sha('exec-a6').slice(0,32),requestId:'r1',timestamp:created+5*60000,status:200,
    servedModel:'claude-opus-5-5',usage:{inputTokens:100,outputTokens:20}}));
  let exec;
  if(platform==='codex'){
    const logs=path.join(home,'.codex','sessions');
    fs.mkdirSync(logs,{recursive:true});
    const db=new DatabaseSync(path.join(home,'.codex','state_5.sqlite'));
    db.exec('CREATE TABLE threads(id,rollout_path,created_at_ms,agent_path);CREATE TABLE thread_spawn_edges(parent_thread_id,child_thread_id)');
    for(const id of ['sup-a6','exec-a6'])db.prepare('INSERT INTO threads VALUES (?,?,?,?)').run(id,path.join(logs,id+'.jsonl'),created+1000,null);
    db.close();
    const count=(n,i,o)=>line({type:'event_msg',timestamp:at(n),payload:{type:'token_count',info:{total_token_usage:{
      input_tokens:i,output_tokens:o,cached_input_tokens:0,reasoning_output_tokens:0,total_tokens:i+o}}}});
    const turn=n=>line({type:'turn_context',timestamp:at(n),payload:{model:'anthropic/claude-opus-5-5',turn_id:'t'+n}});
    fs.writeFileSync(path.join(logs,'sup-a6.jsonl'),turn(2)+count(3,50,10));
    exec=path.join(logs,'exec-a6.jsonl');
    fs.writeFileSync(exec,turn(4)+count(5,100,20)+
      line({type:'response_item',timestamp:at(6),payload:{type:'function_call_output',call_id:'c1',output:'done'}})+count(7,250,40));
  }else{
    const project=path.join(home,'.claude','projects','p');
    fs.mkdirSync(project,{recursive:true});
    const reply=(session,n,id)=>line({sessionId:session,type:'assistant',timestamp:at(n),requestId:'q-'+id,message:{id,
      model:'anthropic/claude-opus-5-5',stop_reason:'end_turn',content:[],usage:{input_tokens:100,cache_read_input_tokens:0,
      cache_creation_input_tokens:0,output_tokens:20}}});
    fs.writeFileSync(path.join(project,'sup-a6.jsonl'),reply('sup-a6',3,'m1'));
    exec=path.join(project,'exec-a6.jsonl');
    fs.writeFileSync(exec,reply('exec-a6',5,'m2')+line({type:'user',timestamp:at(6),message:{content:[{type:'tool_result',tool_use_id:'c1',content:'done'}]}}));
  }
  // Claude Code has no default proxy log, a person points it at one.
  return {home,run,exec,archive:path.join(dir,'archive'),env:{HOME:home,...(platform==='codex'?{}:{LT_USAGE_LOG:proxy})}};
}
// What an A5 installation retained for this run. The same records and read positions, with the native model name still
// carrying its route prefix, which A5 kept and this collector drops.
function a5Collection(platform,r,dir){
  const first=path.join(dir,'first'),out=telemetry(platform,['collect','--run',r.run,'--archive',first],r.env);
  assert.equal(out.status,0,out.stderr);
  const [frame]=frames(first),store=require(path.join(scripts(platform),'telemetry-store.cjs'));
  const events=frame.events.map(e=>['native_usage','tool_return'].includes(e.kind)&&e.model?{...e,model:'anthropic/'+e.model}:e);
  assert.ok(events.some(e=>e.model==='anthropic/claude-opus-5-5'));
  store.write(r.archive,frame.task,()=>({checkpoint:frame.checkpoint,events}));
  return frame;
}
const USAGE=['native_usage','service_usage','tool_return'];

for(const platform of PLATFORMS){
  test(platform+': a check that cannot find the originals keeps the read positions, so the right HOME passes without reading again',t=>{
    // A cleanup check collects first. With another HOME it found no originals and that pass dropped their read
    // positions. Back on the HOME of the collection the collector read every transcript again from the start, and the
    // records an A5 installation retained under the prefixed name came back as conflicts that held cleanup for good.
    const dir=scratch(t),r=nativeRun(dir,platform),seeded=a5Collection(platform,r,dir);
    const other={...r.env,HOME:path.join(dir,'other-home')};
    fs.mkdirSync(other.HOME);
    const wrong=telemetry(platform,['verify','--run',r.run,'--archive',r.archive,'--before-cleanup'],other);
    assert.equal(wrong.status,1);
    says(wrong.stderr,['找不到原件','HOME']);
    assert.equal(Object.keys(seeded.checkpoint.cache.files).length,3);
    assert.deepEqual(frames(r.archive).at(-1).checkpoint.cache.files,seeded.checkpoint.cache.files);
    const right=telemetry(platform,['verify','--run',r.run,'--archive',r.archive,'--before-cleanup'],r.env);
    assert.equal(right.status,0,right.stderr);
    // Nothing was read again, so no usage record was written a second time.
    assert.deepEqual(frames(r.archive).slice(1).flatMap(f=>f.events).filter(e=>USAGE.includes(e.kind)),[]);
    const read=telemetry(platform,['read','--run',r.run,'--archive',r.archive],r.env).json();
    assert.equal(read.conflicts.length,0);
    const models=telemetry(platform,['report','--run',r.run,'--archive',r.archive],r.env).json().tasks[0].summary.models;
    assert.deepEqual(Object.keys(models),['claude-opus-5-5']);
    const m=models['claude-opus-5-5'];
    assert.ok(m.native.records>0&&m.tool.records===1&&m.service.records===1,JSON.stringify(m));
  });

  test(platform+': a transcript read again whose bytes still match both versions keeps holding cleanup',t=>{
    // A file with a new identity is read again from the start (scan). Here the A5 name and this collector's name both
    // come from the bytes the original still holds, so nothing tells which one is right and a person decides.
    const dir=scratch(t),r=nativeRun(dir,platform);
    a5Collection(platform,r,dir);
    fs.copyFileSync(r.exec,r.exec+'.copy');fs.renameSync(r.exec+'.copy',r.exec);
    const out=telemetry(platform,['verify','--run',r.run,'--archive',r.archive,'--before-cleanup'],r.env);
    assert.equal(out.status,1);
    says(out.stderr,['同一識別有兩份不同內容']);
    const read=telemetry(platform,['read','--run',r.run,'--archive',r.archive],r.env).json();
    assert.ok(read.conflicts.length>0);
    assert.ok(!read.events.some(e=>e.kind==='conflict_settled'));
  });

  test(platform+': restoring a rewritten original to what was collected first clears the conflict and keeps the rewrites aside',t=>{
    // A rewrite of a collected native line is caught (SPEC 73) and both versions are retained. Restoring the original
    // left the conflict open for good, because the check compared the original with the rewrite too, so the documented
    // way out, restore the original and check again, never worked.
    const dir=scratch(t),r=nativeRun(dir,platform);
    const cleanup=()=>telemetry(platform,['verify','--run',r.run,'--archive',r.archive,'--before-cleanup'],r.env);
    assert.equal(telemetry(platform,['collect','--run',r.run,'--archive',r.archive],r.env).status,0);
    assert.equal(cleanup().status,0);
    const original=fs.readFileSync(r.exec,'utf8');
    // A rewrite matches only the version collected from it, so it never settles itself, however often it is checked.
    for(const text of ['"dXne"','"dXne"','"dYne"']){
      fs.writeFileSync(r.exec,original.replace('"done"',text));
      const out=cleanup();
      assert.equal(out.status,1);
      says(out.stderr,['同一識別有兩份不同內容']);
    }
    const before=telemetry(platform,['read','--run',r.run,'--archive',r.archive],r.env).json();
    assert.equal(before.conflicts.length,3);
    fs.writeFileSync(r.exec,original);
    const restored=cleanup();
    assert.equal(restored.status,0,restored.stderr);
    const read=telemetry(platform,['read','--run',r.run,'--archive',r.archive],r.env).json();
    const settled=read.events.filter(e=>e.kind==='conflict_settled'),tool=read.events.filter(e=>e.kind==='tool_return');
    assert.deepEqual([settled.length,tool.length,read.conflicts.length],[1,1,0]);
    assert.equal(tool[0].contentDigest,sha('done'));
    // The settlement says when, which record, the version kept and each version it compared with the original.
    const [s]=settled;
    assert.equal(s.settles,tool[0].id);
    assert.ok(Number.isFinite(Date.parse(s.at)));
    assert.deepEqual(s.checked.map(c=>c.holds),['ok','mismatch','mismatch']);
    assert.equal(s.kept,s.checked[0].version);
    assert.deepEqual(s.versions,s.checked.map(c=>c.version).sort());
    assert.deepEqual(read.setAside.map(e=>e.contentDigest).sort(),[sha('dXne'),sha('dYne')].sort());
    // A reader of deltas, such as the monitoring center, gets the kept version back.
    const delta=telemetry(platform,['read','--run',r.run,'--archive',r.archive,'--after',String(before.cursor)],r.env).json();
    assert.ok(delta.events.some(e=>e.id===tool[0].id&&e.contentDigest===sha('done')),JSON.stringify(delta.events.map(e=>e.kind)));
    assert.equal(cleanup().status,0);
    // A later rewrite adds a version the settlement did not name, so the conflict opens again until the next restore.
    fs.writeFileSync(r.exec,original.replace('"done"','"dZne"'));
    assert.equal(cleanup().status,1);
    fs.writeFileSync(r.exec,original);
    assert.equal(cleanup().status,0);
    const last=telemetry(platform,['read','--run',r.run,'--archive',r.archive],r.env).json();
    assert.deepEqual([last.events.filter(e=>e.kind==='conflict_settled').length,last.setAside.length,last.conflicts.length],[2,3,0]);
  });

  test(platform+': a settlement covers exactly the versions it names, and settlements that disagree settle nothing',t=>{
    // The store keeps every version. A version collected after a settlement is one the cleanup check never compared, so
    // the conflict opens again. Two settlements of the same versions keeping different ones leave the choice open.
    const dir=scratch(t),archive=path.join(dir,'archive'),task='a6-store',at=new Date(Date.now()-HOUR).toISOString();
    const store=require(path.join(scripts(platform),'telemetry-store.cjs'));
    const row=content=>({id:'tool-1',kind:'tool_return',task,at,platform,version:'v',contract:'c',lane:'main',pkg:null,role:'executor',
      model:'claude-opus-5-5',bytes:4,contentDigest:sha(content),source:'codex:'+'0'.repeat(32)+':0:10',digest:sha(content+'\n')});
    const settle=(n,kept,versions)=>({id:'settle-'+n,kind:'conflict_settled',task,at,platform,version:'v',contract:'c',source:'verify',
      digest:sha(String(n)),settles:'tool-1',record:'tool_return',kept,versions:[...versions].sort(),checked:[]});
    const [a,b,c]=['done','dXne','dYne'].map(row),[va,vb,vc]=[a,b,c].map(store.signature);
    const shape=()=>{const v=store.read(archive,task);
      return [v.events.filter(e=>e.kind==='tool_return').map(e=>e.contentDigest),(v.setAside||[]).map(e=>e.contentDigest),v.conflicts.length];};
    store.write(archive,task,()=>({checkpoint:{},events:[a,b]}));
    assert.deepEqual(shape(),[[],[],2]);
    store.write(archive,task,()=>({checkpoint:{},events:[settle(1,va,[va,vb])]}));
    assert.deepEqual(shape(),[[sha('done')],[sha('dXne')],0]);
    store.write(archive,task,()=>({checkpoint:{},events:[c]}));
    assert.deepEqual(shape(),[[],[],3]);
    store.write(archive,task,()=>({checkpoint:{},events:[settle(2,va,[va,vb,vc]),settle(3,vb,[va,vb,vc])]}));
    assert.deepEqual(shape(),[[],[],3]);
    // The sealed originals give the same view as the index.
    assert.equal(JSON.stringify(store.verify(archive,task).summary),JSON.stringify(store.summary(store.read(archive,task))));
  });
}

