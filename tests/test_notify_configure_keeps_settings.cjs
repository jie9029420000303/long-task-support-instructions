'use strict';
// notify.cjs configure wrote a new notify.json holding only the bot settings, so setting the bot up again wiped Jay's
// other settings kept in the same file: skillIssueThread (where the skill's error log goes), stallNotifyThread (Veda's
// background thread for a stalled task) and questionPush. Nothing in a run brings them back, so the next stall or skill
// error would quietly fall back to a push. Main-line ruling 2026-12-19: configure reads the file and replaces only the
// telegram section, on both platforms. Isolated: every case names its own notify.json and LONG_TASK_HOME under a temp
// folder; the real ~/.config/long-task-supervisor is never read or written.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const platforms=[['Codex','codex/.agents/skills/long-task-supervisor/scripts/notify.cjs'],['Claude Code','claude-code/.claude/skills/long-task-supervisor/scripts/notify.cjs']]
  .map(([name,file])=>[name,path.resolve(__dirname,'..',file)]);
function folder(t){
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'lt-notify-configure-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'bot.json');fs.writeFileSync(source,JSON.stringify({chatId:'4242'}));
  return {root,source,config:path.join(root,'config','notify.json')};
}
function cli(script,{root,config},args){
  const env={...process.env,LONG_TASK_NOTIFY_CONFIG:config,LONG_TASK_HOME:path.join(root,'home')};delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath,[script,...args],{env,encoding:'utf8',timeout:20000});
}
for(const [name,script] of platforms){
  test(name+': configure replaces only the bot settings and keeps every other setting in notify.json',t=>{
    const f=folder(t);
    fs.mkdirSync(path.dirname(f.config),{recursive:true});
    const others={questionPush:true,stallNotifyThread:'veda-thread-for-test',skillIssueThread:'log-thread-for-test',kept:{nested:[1,'二']}};
    fs.writeFileSync(f.config,JSON.stringify({telegram:{keychainService:'old.service',keychainAccount:'old',chatId:'1',note:'old bot'},...others},null,2)+'\n');
    const done=cli(script,f,['configure','qa.telegram','qa',f.source]);
    assert.equal(done.status,0,done.stderr);
    const written=JSON.parse(fs.readFileSync(f.config,'utf8'));
    const {telegram,...rest}=written;
    assert.deepEqual(rest,others,'skillIssueThread, stallNotifyThread, questionPush and anything else stay as they were');
    assert.deepEqual(Object.keys(telegram).sort(),['chatId','configuredAt','configuredFrom','keychainAccount','keychainService']);
    assert.equal(telegram.keychainService,'qa.telegram');assert.equal(telegram.keychainAccount,'qa');assert.equal(telegram.chatId,'4242');
    assert.equal(telegram.configuredFrom,f.source);
    const status=JSON.parse(cli(script,f,['status']).stdout);
    assert.equal(status.configured,true);assert.equal(status.questionPush,true,'the push switch Jay set still reads as set');
  });
  test(name+': configure with no notify.json yet writes the bot settings alone, readable only by the owner',t=>{
    const f=folder(t);
    const done=cli(script,f,['configure','qa.telegram','',f.source]);
    assert.equal(done.status,0,done.stderr);
    const written=JSON.parse(fs.readFileSync(f.config,'utf8'));
    assert.deepEqual(Object.keys(written),['telegram']);
    assert.equal(fs.statSync(f.config).mode&0o777,0o600);
  });
  test(name+': configure leaves a notify.json it cannot read as a JSON object untouched',t=>{
    const f=folder(t);
    fs.mkdirSync(path.dirname(f.config),{recursive:true});
    for(const broken of ['{"skillIssueThread":"log-thread-for-test",','[1,2]']){
      fs.writeFileSync(f.config,broken);
      const done=cli(script,f,['configure','qa.telegram','qa',f.source]);
      assert.notEqual(done.status,0);
      assert.match(done.stderr,/fix it first so its other settings are kept/);
      assert.equal(fs.readFileSync(f.config,'utf8'),broken,'nothing in the file was replaced');
    }
  });
}
