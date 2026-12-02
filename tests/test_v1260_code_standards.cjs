// v1.26.0 (Jay 2026-12-02「4A」「我這個技能所有更新要兩邊都同步」): a package that changes code carries the code
// standards, the mainline judges a breach of the repo's written rules or of global rule 2B's patch signals as a quality
// failure, and before each submission a fresh subagent reads the whole segment for cross-package duplication. WebRPA's
// learning mode had one console-member lookup written as three SQL copies and two scan scopes that disagreed (D-18).
// What this pins: both platforms ship the same standards and both reach it from dispatch, intake and submission.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const SIDES={codex:['codex/.agents/skills/goal-orchestrator','codex/.agents/skills/long-task-supervisor'],
  claude:['claude-code/.claude/skills/long-task-orchestrator','claude-code/.claude/skills/long-task-supervisor']};
const read=rel=>fs.readFileSync(path.join(root,rel),'utf8');

test('both platforms ship the same code standards, with the written rules and 2B as failures and the smells as hints',()=>{
  const codex=read(SIDES.codex[0]+'/references/code-standards.md'),claude=read(SIDES.claude[0]+'/references/code-standards.md');
  assert.equal(claude,codex);
  assert.match(codex,/明文規範[\s\S]*違反算品質不合格/);
  assert.match(codex,/2B[\s\S]*違反算品質不合格/);
  assert.match(codex,/只當提示，不判不合格/);
  assert.equal((codex.match(/^\| [^|-][^|]*\| [^|]+\| [^|]+\|$/gm)||[]).length-1,12,'twelve smells, each with what it is and how to fix it');
});

for(const [platform,[orchestrator,supervisor]] of Object.entries(SIDES)){
  test(platform+': dispatch, intake and segment submission all reach the code standards',()=>{
    const execution=read(orchestrator+'/references/execution.md'),skill=read(orchestrator+'/SKILL.md'),acceptance=read(supervisor+'/references/acceptance.md');
    assert.match(execution,/品質不合格[^。]*違反\[程式規範\]\(code-standards\.md\)第 1、2 項/,'a breach is a quality failure at intake');
    assert.match(execution,/改程式的包[^\n]*code-standards\.md[^\n]*交件前自查/,'a code package carries the standards');
    assert.match(skill,/\[程式規範\]\(references\/code-standards\.md\)[^\n]*跨工作包/,'a fresh subagent reads the whole segment before submission');
    const link=acceptance.match(/\[程式規範\]\(([^)]+)\)/)[1];
    assert.ok(fs.existsSync(path.resolve(root,supervisor,'references',link)),'the supervisor\'s link resolves: '+link);
  });
}
