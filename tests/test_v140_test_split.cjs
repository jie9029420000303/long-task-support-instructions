// v1.4.0 (Jay 2026-11-11): "執行端只就子代理交付成果做測試驗證，整套檢查是監督依照執行交付做一次。最後整套監督做一個大全套".
// WebRPA 11/11 ran its whole seven-stage gate 11 times over 5 versions, 6 of them from scratch; v0.14.0 r1 and r2
// differed by one test file and still re-ran for about 28 minutes. Its supervisor then planned to reuse the executor's
// v0.14.1 gate as the final full suite. These tests pin the split on both platforms so neither drifts back.
// v1.4.1, same day (Jay 21:30): "主線如果測過，監督就是看他的報告，而不是自己再測一次，反正最後大全套監督會總驗收".
// On v1.4.0's first day the same scope ran twice: WebRPA stage 1 by the executor and again by the supervisor (50.7
// minutes together), and the accounting supervisor reran 782 files for 47.6 minutes. Interim reviews read the report.
// v1.16.0 (Jay 2026-11-25): "所有東西做完後監督就是把有改的區段的地方，就是每一個區段條件有聯動到的地方再測一次". The final
// full suite is gone: at the close the supervisor reruns only the linked scope itself, then hands over the human QA script.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const ROOT=path.resolve(__dirname,'..');
const read=rel=>fs.readFileSync(path.join(ROOT,rel),'utf8');
const CX='codex/.agents/skills/',CL='claude-code/.claude/skills/';
const PLATFORMS=[
  {name:'codex',supervisor:CX+'long-task-supervisor/',orchestrator:CX+'goal-orchestrator/',runner:'goal-orchestrator'},
  {name:'claude',supervisor:CL+'long-task-supervisor/',orchestrator:CL+'long-task-orchestrator/',runner:'long-task-orchestrator'},
];

test('both adapters preserve the common testing policy and stage-specific evidence responsibilities',()=>{
  const spec=read('SPEC.md');
  for(const p of PLATFORMS){
    assert.equal(read(p.orchestrator+'references/spec.md'),spec);
    const acceptance=read(p.supervisor+'references/acceptance.md');
    for(const term of ['整合線','審查證據','真人QA驗收腳本','突變抽查','受影響','實跑','evidenceOnly','packageCriteria'])
      assert.ok(acceptance.includes(term),p.name+': '+term);
    for(const text of [spec,acceptance,read(p.supervisor+'SKILL.md'),read(p.supervisor+'references/event-review.md'),
      read(p.orchestrator+'SKILL.md'),read(p.orchestrator+'references/execution.md')]){
      assert.doesNotMatch(text,/受監督時由監督在自己的工作區親自跑、不沿用執行端結果|結案只重測有聯動到的範圍，由監督親自跑|由監督重測有聯動到的範圍並交付真人QA驗收腳本/);
    }
  }
});

test('behavioral case 65 is shared word for word and both adapters say how to check it',()=>{
  const common=read('tests/behavioral-cases.md').split('\n').find(line=>line.startsWith('65. '));
  assert.ok(common,'common case 65');
  for(const p of PLATFORMS){
    const row=read(p.orchestrator+'references/behavioral-cases.md').split('\n').find(line=>line.startsWith('| 65 |'));
    assert.ok(row,p.name);
    const cells=row.replace(/^\|\s*/,'').replace(/\s*\|$/,'').split(' | ');
    assert.equal(cells.length,3,p.name);
    assert.equal(cells[1],common.slice(4),p.name);
    assert.match(cells[2],/整合線/,p.name);
    assert.match(cells[2],/真人QA|真人驗收/,p.name);
  }
});
