'use strict';
// A6 監控中心 N7. One final ruling accepts a criterion once for each work package it covers, so a criterion's card can
// show 監督採認 three times in the same second. Each entry names the package it was recorded for (the pkg of the
// acceptance-history row, which telemetry-report.cjs carries into the history), so the entries can be told apart
// without opening the records. They stay separate entries, and an older record without a package reads as before.
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const stamp=n=>new Date(Date.UTC(2026,11,18)+n*1000).toISOString();
for(const [platform,folder] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',folder,'skills/long-task-supervisor/scripts');
  const {report}=require(path.join(scripts,'telemetry-report.cjs')),center=require(path.join(scripts,'dashboard-center.cjs'));
  test(platform+': each 監督採認 on a criterion card names its work package, and a record without one reads as before',()=>{
    const events=[],add=(n,kind,extra)=>events.push({kind,at:stamp(n),id:String(events.length),task:'task',platform,version:'v',...extra});
    add(1,'verdict',{lane:'main',pkg:'FIX',acceptanceIds:['sum'],outcome:'FAIL',origin:'supervisor',eventId:'e1',candidate:'c1'});
    for(const pkg of ['FIX','TEST','REVIEW'])add(2,'accepted',{lane:'main',pkg,acceptanceIds:['sum'],eventId:'executor-turn-1',candidate:'c2'});
    add(3,'accepted',{lane:'main',acceptanceIds:['sum'],eventId:'executor-turn-2',candidate:'c3'});
    const view=report({events,conflicts:[]},{until:stamp(100)}).tasks[0].rework;
    const card=center.rework(view,null,{}).issues.find(i=>i.title==='條文 sum 退回紀錄');
    assert.deepEqual(card.log.map(e=>e[1]).filter(w=>w.startsWith('監督採認')),['監督採認（FIX）','監督採認（TEST）','監督採認（REVIEW）','監督採認']);
  });
}
