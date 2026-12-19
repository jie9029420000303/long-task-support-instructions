// V4 S4-3 follow-up (Codex native suite-4, 2026-12-18): the executor collected SUM and DIFF but never integrated them, so
// dispatch.json kept both returned with integrated:false, watch-flow unfinished() stayed true, and the lane the supervisor
// closed could not count as closed. The native procedure gets one step, integrate ROOT ID, through the shipped entry
// (dispatch.cjs mark with the package's own status line plus integrated:true). This pins that the step is accepted, keeps
// every recorded field, touches no other package, and that a bare status is refused, which is why the step carries the
// whole line. The offline flow itself does not call it, so its existing expectations stay as they were.
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const harness=path.join(__dirname,'v4-integration.cjs');
const status=(root,id)=>JSON.parse(fs.readFileSync(path.join(root,'state','wp',id+'.md'),'utf8').split('\n').find(row=>row.startsWith('[狀態] ')).slice('[狀態] '.length));
const returned=root=>Object.fromEntries(JSON.parse(fs.readFileSync(path.join(root,'run','dispatch.json'))).packages.returned.map(p=>[p.id,p.integrated]));
for(const platform of ['codex','claude-code']){
  test(platform+': the executor integrates returned SUM and DIFF through dispatch.cjs mark, keeping every recorded field',{timeout:240000},()=>{
    const parent=fs.mkdtempSync(path.join(os.tmpdir(),'v4-integrate-')),root=path.join(parent,'root');
    try{
      const env={...process.env};for(const k of ['CODEX_THREAD_ID','CODEX_TURN_ID','CODEX_SESSION_ID','CLAUDE_SESSION_ID','NODE_TEST_CONTEXT','LONG_TASK_HOME'])delete env[k];
      const offline=spawnSync(process.execPath,[harness,'offline',platform,root],{env,encoding:'utf8',timeout:200000});
      assert.equal(offline.status,0,offline.stderr.slice(-2000));
      assert.deepEqual([returned(root).SUM,returned(root).DIFF],[false,false],'collected but not integrated, as in suite-4');
      const kept=Object.fromEntries(['SUM','DIFF','FIX'].map(id=>[id,status(root,id)]));
      for(const id of ['SUM','DIFF']){
        const step=spawnSync(process.execPath,[harness,'integrate',root,id],{env,encoding:'utf8',timeout:60000});
        assert.equal(step.status,0,step.stderr.slice(-2000));
        assert.deepEqual(status(root,id),{...kept[id],integrated:true},id+' keeps every recorded field');
      }
      assert.deepEqual([returned(root).SUM,returned(root).DIFF],[true,true]);
      assert.deepEqual(status(root,'FIX'),kept.FIX,'no other package changes');
      // A bare status would drop the recorded fields, so mark refuses it.
      const cfg=JSON.parse(fs.readFileSync(path.join(root,'test.json'))),who=platform==='codex'?{CODEX_THREAD_ID:cfg.executorId,CODEX_SESSION_ID:cfg.executorId}:{CLAUDE_SESSION_ID:cfg.executorId};
      const bare=spawnSync(process.execPath,[path.join(cfg.scripts,'dispatch.cjs'),'mark',path.join(root,'run'),path.join(root,'state'),'FIX',JSON.stringify({list:'returned',integrated:true})],
        {env:{...env,...who,LONG_TASK_HOME:path.join(root,'home'),LONG_TASK_TELEMETRY_DIR:path.join(root,'archive')},encoding:'utf8'});
      assert.notEqual(bare.status,0);assert.match(bare.stderr,/resultEvidence/);
    }finally{fs.rmSync(parent,{recursive:true,force:true});}
  });
}

