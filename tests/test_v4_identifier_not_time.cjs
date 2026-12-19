// V4 S4-2 (Codex native suite-4, M8, 2026-12-18): the supervisor's reply cited the revision sha256:04a5b539…, and the check
// that every time or threshold carries a source read the 56:04 inside the hash as a clock time, so the reply was refused.
// V4 makes supervisors cite revisions far more often, so a hash, a commit or a model name must pass, while a real
// deadline written next to them must still name its source. The same check guards decisions, pending answers and
// amendments, on new and old cases alike.
// Revised the same day, a letter right after a time no longer hides it, so 3:30pm, 10:00Z and ISO times need a source,
// while a date still stops at a following letter so a thread ID such as 01a28855-8e60-7530-8dca-… is not read as a date.
// due-12-18, ETA-12/18 and an ISO time without seconds still pass unsourced. They are known limits, left unpinned here
// so that a later fix is not blocked.
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const NEED=/時間或門檻須逐句附來源/;
for(const [platform,prefix] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const policy=require(path.resolve(__dirname,'..',prefix,'skills/long-task-supervisor/scripts/task-policy.cjs'));
  const close={status:'working',todo:['A'],evidence:'回執',handoffs:[]},event={id:'e1',kind:'progress'};
  test(platform+' a revision hash, a commit or a model name in a reply is not a clock time',()=>{
    const reply='M8 採認 revision sha256:04a5b539101c 的成品。提交 ee84e6d 已合併。採用 anthropic/claude-haiku-5-5 與 gemini-2-5。';
    assert.equal(policy.sourced(reply,{},{}),reply);
    // Supervisors also cite priorities, versions, other model names and thread IDs. The suite-4 supervisor's own thread ID
    // holds 7530-8dca, so a date check that stopped only at a following digit would refuse a reply that names it.
    const ids='P1-2 先做。v2:30 版已合併。gpt-4-1 與 llama-3-1 已比較。對話 01a28855-8e60-7530-8dca-1515d444c1b2 已收線。採認 sha256:04a5e6f7。';
    assert.equal(policy.sourced(ids,{},{}),ids);
    // The decision entry is the path that refused M8. New and old cases share it.
    for(const binding of [{workflowVersion:11,workflowRevision:4},{workflowVersion:11}])
      policy.decision(binding,{criteria:[{id:'A'}]},event,{eventId:'e1',disposition:'reply',reply,laneClose:close});
    // An amendment that names the version it adopts is not held to the time rule either.
    policy.amendment({criteria:[{id:'A',requirement:'r',verify:'v'}],principles:[]},
      {changes:[{action:'authorization',id:'x',scope:'s',instruction:'改用 sha256:04a5b539101c 的版本',replaces:'舊版'}],authority:{quote:'同意'}});
  });
  test(platform+' a real time or date still needs a source, also right next to a hash or a model name',()=>{
    // A time followed by am/pm or a zone letter, and an ISO time, are real times too (V4 S4-2, revised 2026-12-18). Jay's
    // rule that a time names its source must not loosen because an English letter follows it.
    for(const s of ['15:30前完成。','下午3:30回報。','10:00-12:00 測試。','2026-12-18 交件。','12/18 交件。','deadline:15:30 交件。',
      '採認 sha256:04a5b539，15:30前交件。','採用 anthropic/claude-haiku-5-5，5-5 前交件。','gpt-5-5分鐘內回覆。','08:59:35 收到。',
      '3:30pm 前回報。','10:00Z 開始。','2026-12-18T15:30:00Z 交件。','ETA 12/18 交件。','due-2026-12-18 交件。'])
      assert.throws(()=>policy.sourced(s,{},{}),NEED,s);
    assert.throws(()=>policy.decision({workflowVersion:11,workflowRevision:4},{criteria:[{id:'A'}]},event,
      {eventId:'e1',disposition:'reply',reply:'採認 sha256:04a5b539。明天 15:30 前交件。',laneClose:close}),NEED);
    // The decision entry refuses a time with a letter suffix on new and old cases alike, with no other time word to lean on.
    for(const binding of [{workflowVersion:11,workflowRevision:4},{workflowVersion:11}])
      assert.throws(()=>policy.decision(binding,{criteria:[{id:'A'}]},event,
        {eventId:'e1',disposition:'reply',reply:'採認 sha256:04a5b539。3:30pm 前交件。',laneClose:close}),NEED);
    assert.throws(()=>policy.amendment({criteria:[{id:'A',requirement:'r',verify:'v'}],principles:[]},
      {changes:[{action:'authorization',id:'x',scope:'s',instruction:'每天 15:30前回報',replaces:'舊版'}],authority:{quote:'同意'}}),NEED);
    // A cited source still releases the sentence.
    const s='15:30前完成。';
    assert.equal(policy.sourced(s,{bases:[{sentence:s,kind:'jay',source:'Jay 12/18 原話'}]},{}),s);
  });
  // A7-N1 (Codex native suite-5, 2026-12-18). The refusal named the sentences but not where a source goes, so the
  // supervisor wrote the source into the sentence, was refused again and had to read task-policy.cjs to find bases. Why
  // it matters: the refusal now says to add one {sentence,kind,source} per named sentence in bases, so the supervisor
  // fixes every sentence in one pass, and the same decision then passes, on new and old cases alike.
  test(platform+' a refusal says how to add the sources in bases, and the same decision passes once they are added',()=>{
    const named=['明天 10:00 前交件。','另外最多 3 次重試。'],reply='已收到成品。'+named.join('');
    for(const binding of [{workflowVersion:11,workflowRevision:4},{workflowVersion:11}]){
      const decision={eventId:'e1',disposition:'reply',reply,laneClose:close};
      assert.throws(()=>policy.decision(binding,{criteria:[{id:'A'}]},event,decision),e=>{
        assert.match(e.message,/時間或門檻須逐句附來源：明天 10:00 前交件。 另外最多 3 次重試。/,'the named sentences keep their format');
        assert.match(e.message,/bases 陣列為每個點名的句子附一筆 \{sentence,kind,source\}/);
        assert.match(e.message,/sentence 連句尾標點照抄那一句，kind 填 jay、amendment、dashboard 或 proposal/);
        return true;});
      // The supervisor follows the refusal word for word.
      const bases=named.map(sentence=>({sentence,kind:'jay',source:'Jay 2026-12-18 原話「明天 10:00 前交件，最多重試 3 次」'}));
      policy.decision(binding,{criteria:[{id:'A'}]},event,{...decision,bases});
    }
  });
}

