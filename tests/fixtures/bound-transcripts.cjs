// A real run has a transcript for every conversation it binds. Codex lists it in its state database and Claude Code keeps
// it under projects. Since 2026-12-19 (group 24, R8M-1) a bound conversation whose transcript the collector cannot find
// holds cleanup (telemetry.cjs verify --before-cleanup), so a fixture whose purpose lies elsewhere gives its conversations
// an empty transcript where the collector looks in the environment the fixture passes (telemetry-usage.cjs inventory).
// An empty transcript holds no usage. The Codex files stay out of CODEX_HOME/sessions, so no rollout lookup
// (pace.cjs sessionFiles) meets them. A Claude Code binding that names its own log is read from that log, which a real
// run names <id>.jsonl, so such a fixture names its log that way too.
// Nothing is written outside the temp directory, so an inherited LT_CODEX_STATE_DB or CLAUDE_CONFIG_DIR that names a real
// store stops the fixture instead of changing that store.
'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
module.exports=function boundTranscripts(platform,env,ids){
  const home=env.HOME||os.homedir(),tmp=fs.realpathSync(os.tmpdir());
  const temp=file=>{
    let dir=path.dirname(path.resolve(file));
    while(!fs.existsSync(dir))dir=path.dirname(dir);
    if(!fs.realpathSync(dir).startsWith(tmp+path.sep))throw Error('fixture transcripts stay under the temp directory: '+file);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    return file;
  };
  const blank=file=>{if(!fs.existsSync(temp(file)))fs.writeFileSync(file,'');return file;};
  if(platform!=='codex'){
    const projects=path.join(env.CLAUDE_CONFIG_DIR||path.join(home,'.claude'),'projects','fixture');
    for(const id of ids)blank(path.join(projects,id+'.jsonl'));
    return;
  }
  const file=temp(env.LT_CODEX_STATE_DB||path.join(env.CODEX_HOME||path.join(home,'.codex'),'state_5.sqlite'));
  const db=new (require('node:sqlite').DatabaseSync)(file);
  try{
    // The columns the skill's readers ask for (telemetry-usage.cjs, worker-ownership.cjs, subagent-archive.cjs).
    db.exec('CREATE TABLE IF NOT EXISTS threads(id TEXT PRIMARY KEY,rollout_path TEXT,created_at_ms INTEGER,agent_path TEXT,agent_nickname TEXT,archived INTEGER);'+
      'CREATE TABLE IF NOT EXISTS thread_spawn_edges(parent_thread_id TEXT,child_thread_id TEXT)');
    const put=db.prepare('INSERT OR REPLACE INTO threads VALUES (?,?,?,NULL,NULL,0)');
    for(const id of ids)put.run(id,blank(path.join(path.dirname(file),'fixture-transcripts',id+'.jsonl')),Date.now());
  }finally{db.close();}
};
