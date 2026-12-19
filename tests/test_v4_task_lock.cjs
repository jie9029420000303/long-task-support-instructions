'use strict';
// R6L-9: a task lock (lanes.cjs withTaskLock) left behind by a writer that has ended. The Codex watcher takes
// lane-schedule.lock on every loop and has no signal handler, so a SIGTERM inside the locked section ends it there and the
// file stays. Such a lock was taken over only after a minute, so in that minute every lane receipt (supervise.cjs
// cross-lane) waited 15 seconds and failed with "Another writer holds" (blind_c 18:35, test_v4_lane_dispositions under the
// full suite: the owner was the test's native-watch, already gone).
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn,spawnSync}=require('node:child_process');
const repo=path.resolve(__dirname,'..');
const until=async(fn,ms=10000)=>{const end=Date.now()+ms;while(!fn()){if(Date.now()>end)throw Error('Timed out '+fn);await new Promise(r=>setTimeout(r,20));}};
for(const platform of ['codex','claude-code']){
  const lanes=path.join(repo,platform==='codex'?'codex/.agents':'claude-code/.claude','skills/long-task-supervisor/scripts/lanes.cjs');
  // A writer that takes the lock, says so, and stays in its section until it is ended.
  function holder(t){
    const task=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'task-lock-'))),marker=path.join(task,'inside');
    const child=spawn(process.execPath,['-e','const l=require('+JSON.stringify(lanes)+');l.withTaskLock('+JSON.stringify(task)+
      ',"lane-schedule.lock",()=>{require("fs").writeFileSync('+JSON.stringify(marker)+',"in");Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);});'],{stdio:'ignore'});
    t.after(async()=>{if(child.exitCode===null&&!child.signalCode)child.kill('SIGKILL');await until(()=>child.exitCode!==null||child.signalCode);fs.rmSync(task,{recursive:true,force:true});});
    return {task,child,lock:path.join(task,'lane-schedule.lock'),inside:()=>until(()=>fs.existsSync(marker))};
  }
  test(platform+': a lock left by a writer ended inside its section is taken over at once, not after a minute',async t=>{
    // The next lane receipt, or the watcher started again, must not wait 15 seconds and fail on a writer that is gone.
    const {task,child,lock,inside}=holder(t);await inside();
    child.kill('SIGTERM');await until(()=>child.exitCode!==null||child.signalCode);
    assert.equal(JSON.parse(fs.readFileSync(lock,'utf8')).pid,child.pid,'the signal ended it inside the section and the file stayed');
    const started=Date.now();
    assert.equal(require(lanes).withTaskLock(task,'lane-schedule.lock',()=>'mine'),'mine');
    assert.ok(Date.now()-started<2000,'taken over at once, not after the 15-second wait');
    assert.equal(fs.existsSync(lock),false,'released after the work');
  });
  test(platform+': a lock held by a live writer is not taken',async t=>{
    // Taking a lock from a writer still in its section would let two writers rewrite the same record.
    const {task,child,lock,inside}=holder(t);await inside();
    const other=spawnSync(process.execPath,['-e','require('+JSON.stringify(lanes)+').withTaskLock('+JSON.stringify(task)+',"lane-schedule.lock",()=>console.log("taken"))'],
      {encoding:'utf8',timeout:2000});
    assert.equal(other.stdout.trim(),'');assert.equal(other.signal,'SIGTERM','still waiting for the live writer when stopped');
    assert.equal(JSON.parse(fs.readFileSync(lock,'utf8')).pid,child.pid);
  });
  test(platform+': a writer ended while it creates the lock leaves no lock that names nobody (R6L-10)',t=>{
    // The lock used to be created empty and written next. A writer ended between the two left a lock naming nobody, and
    // every writer after it waited a minute, failing after 15 seconds each time, though nobody held it.
    const task=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'task-lock-'))),lock=path.join(task,'lane-schedule.lock');
    t.after(()=>fs.rmSync(task,{recursive:true,force:true}));
    // The child is ended at the first file it writes for the lock, once the file exists and before anything is in it.
    const child=spawnSync(process.execPath,['-e','const fs=require("fs"),write=fs.writeFileSync;fs.writeFileSync=function(p,...rest){if(String(p).startsWith('+JSON.stringify(lock)+
      ')){fs.closeSync(fs.openSync(p,rest[1]?.flag||"w"));process.kill(process.pid,"SIGKILL");}return write.call(this,p,...rest);};require('+JSON.stringify(lanes)+').withTaskLock('+
      JSON.stringify(task)+',"lane-schedule.lock",()=>{});'],{encoding:'utf8',timeout:10000});
    assert.equal(child.signal,'SIGKILL','ended inside the lock step');
    const started=Date.now();
    assert.equal(require(lanes).withTaskLock(task,'lane-schedule.lock',()=>'mine'),'mine');
    assert.ok(Date.now()-started<2000,'taken at once, not after 15 seconds of waiting');
    assert.equal(fs.existsSync(lock),false,'released after the work');
  });
  test(platform+': a lock naming nobody, left by an older version, is taken over at once (R6L-10)',t=>{
    // No writer of this version leaves such a file, so it is one an older version left when it was ended: it holds nobody.
    const task=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'task-lock-'))),lock=path.join(task,'workspaces.lock');
    t.after(()=>fs.rmSync(task,{recursive:true,force:true}));
    fs.writeFileSync(lock,'');
    const started=Date.now();
    assert.equal(require(lanes).withTaskLock(task,'workspaces.lock',()=>'mine'),'mine');
    assert.ok(Date.now()-started<2000,'taken at once, not after 15 seconds of waiting');
    assert.equal(fs.existsSync(lock),false);
  });
}

