'use strict';
// verify_23, round 3 quick check: what the push and status say about resending, against what the real watcher (with
// the mock App server) does, the legacy end-of-watch push the status promises, and skillFiles order. Isolated like
// test_v4_skill_issues.cjs: temp runs, a stand-in Telegram and the mock App. Nothing real is reached.
// Kept as tests after the fourth round of fixes (V23-21). Item 3 also checks that the push and status say the log
// conversation could not be read this round, so no loss can be proven and nothing is sent again.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {issues,save,read,until,pushes,fixture,watch}=require('./fixtures/v23v-fixture.cjs');
const rollout=f=>{const day=new Date(),parts=[day.getFullYear(),day.getMonth()+1,day.getDate()].map(n=>String(n).padStart(2,'0'));
  return save(path.join(f.root,'sessions',...parts,'rollout-2026-12-19T00-00-00-'+f.log+'.jsonl'),JSON.stringify({type:'session_meta',payload:{id:f.log}})+'\n');};
const sends=(w,f)=>w.calls().filter(call=>call.name==='send_message_to_thread'&&call.threadId===f.log).length;
const rounds=async(w,n)=>{const start=w.daemon().reads||0;await until(()=>(w.daemon().reads||0)>=start+n,w.output,30000);};
const next=f=>{const s=f.cli('status',[]);assert.equal(s.status,0,s.stderr);return JSON.parse(s.stdout).skillIssues?.next||'';};
const tail=f=>pushes(f.bot).map(item=>item.text.split('\n').slice(1).join(' '));

test('R3-1 local log: the push says resend on proof, and the watcher resends once the loss is proven',async t=>{
  const f=await fixture(t);process.env.CODEX_HOME=f.root;rollout(f);
  const failures=save(path.join(f.root,'send-errors'),'1');
  issues.register(f.run,{errors:[f.error()]});
  const w=watch(f,{sendErrorFile:failures,sendErrorThread:f.log});
  await until(()=>f.item('error','watch-crash').delivery.receivedAt,w.output,30000);
  const d=f.item('error','watch-crash').delivery;
  console.log('R3-1 attempts='+d.attempts+' lostAt='+(d.lostAt||[]).length+' sendCalls='+sends(w,f)+' push='+JSON.stringify(tail(f)));
  assert.equal(d.attempts,2);assert.equal(d.lostAt.length,1);assert.match(pushes(f.bot)[0].text,/證實沒送到就重送/);
});

test('R3-2 no local log: the push and status say never resent, and the watcher never resends',async t=>{
  const f=await fixture(t);process.env.CODEX_HOME=f.root;
  const failures=save(path.join(f.root,'send-errors'),'1');
  issues.register(f.run,{errors:[f.error()]});
  const w=watch(f,{sendErrorFile:failures,sendErrorThread:f.log});
  await until(()=>pushes(f.bot).length===1,w.output,30000);
  await rounds(w,4);
  const d=f.item('error','watch-crash').delivery,status=next(f);
  console.log('R3-2 attempts='+d.attempts+' sendCalls='+sends(w,f)+' push='+JSON.stringify(tail(f))+' status='+JSON.stringify(status));
  assert.equal(d.attempts,1,'never sent again');assert.equal(sends(w,f),1);assert.equal(pushes(f.bot).length,1);
  assert.match(pushes(f.bot)[0].text,/不會自動重送/);assert.match(status,/不會自動重送/);
});

test('R3-3 a local log the App cannot reach (read and send fail as thread not found): never resent, and the push and status say the chat could not be read',async t=>{
  const f=await fixture(t);process.env.CODEX_HOME=f.root;rollout(f);
  issues.register(f.run,{errors:[f.error()]});
  const w=watch(f,{missingThreads:[f.log]});
  await until(()=>pushes(f.bot).length===1,w.output,30000);
  await rounds(w,4);
  const d=f.item('error','watch-crash').delivery,status=next(f);
  console.log('R3-3 attempts='+d.attempts+' sendCalls='+sends(w,f)+' readError='+d.readError+' push='+JSON.stringify(tail(f))+' status='+JSON.stringify(status)+' appHealth='+JSON.stringify(w.daemon().appHealth));
  assert.equal(d.attempts,1,'never sent again');
  assert.equal(pushes(f.bot).length,1,'Jay hears once');
  assert.match(pushes(f.bot)[0].text,/原因：送不出去（[^\n]*thread not found[^\n]*），這一輪讀不到收件對話（[^\n]*thread not found[^\n]*），讀得到之前背景監看證明不了沒送到，不會自動重送，請核對 notify\.json 的 skillIssueThread/);
  assert.match(status,/1 筆送往的收件對話在背景監看最近一輪讀不到（[^）]*thread not found[^）]*），讀得到之前證明不了沒送到，不會自動重送，請核對 notify\.json 的 skillIssueThread/);
  assert.doesNotMatch(status,/在本機找不到紀錄/,'the chat has a rollout here');
});

test('R3-4 legacy run: status promises the forward push, and stopping the run makes the watcher push it',async t=>{
  const f=await fixture(t,{binding:{workflowRevision:undefined,workflowVersion:10}});process.env.CODEX_HOME=f.root;
  const gate=path.join(f.root,'receipt-gate');
  issues.register(f.run,{errors:[f.error()]});
  const w=watch(f,{receiptGate:gate});
  await until(()=>f.item('error','watch-crash').delivery.acceptedAt,w.output,30000);
  await rounds(w,2);
  const before=next(f),v4=issues.status(f.run,{...read(path.join(f.run,'binding.json')),workflowRevision:4,platform:'codex'}).skillIssues.next;
  console.log('R3-4 before='+JSON.stringify(before)+' asV4='+JSON.stringify(v4));
  assert.match(before,/舊案結案不核對回執，任務停止或結案時還沒收到的，背景監看結束前會用小秘書請 Jay 轉到該對話/);assert.doesNotMatch(before,/結案前要全部收到/);
  assert.match(v4,/結案前要全部收到/);assert.equal(pushes(f.bot).length,0);
  fs.writeFileSync(path.join(f.run,'STOP'),'');
  await until(()=>f.children.every(child=>child.exitCode!==null||child.signalCode),w.output,30000);
  const after=next(f);
  console.log('R3-4 push='+JSON.stringify(pushes(f.bot).map(item=>item.text))+' after='+JSON.stringify(after));
  assert.equal(pushes(f.bot).length,1);assert.match(pushes(f.bot)[0].text,/任務已結束，背景監看不會再送，請把內容轉到該對話。[\s\S]*原因：任務已停止，背景監看不會再送/);
});

test('R3-5 skillFiles in another order is the same revision, and the ledger keeps what was written',async t=>{
  const f=await fixture(t);
  issues.register(f.run,{errors:[f.error({skillFiles:['skill-issues.cjs','native-watch.cjs']})]});
  const again=issues.register(f.run,{errors:[f.error({skillFiles:['native-watch.cjs','skill-issues.cjs']})]});
  const one=f.item('error','watch-crash');
  console.log('R3-5 '+JSON.stringify({unchanged:again.unchanged,revision:one.revision,skillFiles:one.fields.skillFiles}));
  assert.deepEqual(again.unchanged,['error:watch-crash']);assert.equal(one.revision,1);
  assert.deepEqual(one.fields.skillFiles,['skill-issues.cjs','native-watch.cjs'],'the ledger keeps the first wording');
  const changed=issues.register(f.run,{errors:[f.error({skillFiles:['native-watch.cjs','skill-issues.cjs'],fix:'改成證明遺失才重送，並讀回確認'})]});
  const two=f.item('error','watch-crash');
  console.log('R3-5b '+JSON.stringify({updated:changed.updated,revision:two.revision,skillFiles:two.fields.skillFiles,head:issues.message(two).split('\n')[0]}));
  assert.equal(two.revision,2);assert.deepEqual(two.fields.skillFiles,['native-watch.cjs','skill-issues.cjs']);
  assert.match(issues.message(two).split('\n')[0],/這版改了排除方式$/);
});

