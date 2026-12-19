'use strict';
// Dispatch-check routing (v1.29.0, Jay 2026-12-03 3A and 7A'). WebRPA's three lanes woke the supervisor 173 times for
// dispatch checks and 110 of those ended with it only recording; 39 of the 69 dependency_ready_review ones did. These
// kinds name something the mainline fixes itself, so the watcher first tells the mainline in a fixed message what to do;
// the same problem (kind and affected items) still there after the mainline finished a turn, or back after it cleared,
// wakes the supervisor, and the count starts again. Kinds not in the table wake the supervisor at once.
const ROUTES={
  action_reconciliation:'平台已有活動但工作包 {items} 缺啟動登記。先跑 dispatch.cjs reconcile RUN，核對原代理與回合，取回交件。不得重派或補造核准。',
  dependency_ready_review:'工作包 {items} 依賴的工作包都完成了：派出去，或用 dispatch.cjs from-wp --reviewed "<理由>" 寫明為什麼還不派。',
  returned_unintegrated:'工作包 {items} 已交回還沒整合：整合、收件判定後更新狀態。',
  snapshot_missing:'派工快照不存在，首次建檔請用 dispatch.cjs from-wp RUN STATE --base BASE 從工作包建立。',
  snapshot_mismatch:'派工快照和工作包檔不一致（{items}）：用 dispatch.cjs from-wp 重寫快照，讓兩邊一致。',
  wp_mismatch:'派工快照和工作包檔不一致（{items}）：用 dispatch.cjs from-wp 重寫快照，讓兩邊一致。',
  snapshot_invalid:'請核對派工快照與原件。既有快照遺失、損毀或權限異常時先還原或修復，勿重新初始化。',
  planning_review:'契約或修訂變了：核對工作包仍符合現行條文，用 dispatch.cjs from-wp --reviewed "<核對結果>" 登記。',
  ready_capacity:'有空位，可派的工作包 {items} 還沒派：派出去，或寫明為什麼不派。',
  submission_due:'條文 {items} 的工作包都交回 30 分鐘以上還沒送驗：證據齊了就送驗（多條線時送 lane_ready），還缺什麼就派工補。',
  deploy_due:'區段 {items} 擋鏈缺陷的修正都採用 30 分鐘以上了：跑 segment-tests.cjs deploy-check，通過就部署、再跑短測。',
  smoke_ungated:'區段 {items} 最新一場短測的版本沒有通過的 deploy-check：之後每次部署前先跑 segment-tests.cjs deploy-check。',
  knowledge_recovery:'條文 {items} 多次不合格後已正式通過：用 knowledge-recovery.cjs status 查待回收項，依驗收說明留存並登記成果。'
};
const DAY_MS=24*3600*1000;
const problem=issue=>issue.kind+'\0'+issue.affected.join(',');
function message(issues){
  return 'LONG_TASK_DISPATCH_CHECK：背景程式的派工檢查看到下面這些，請你自己處理，這一則不叫醒監督；你完成一個回合後還在，或處理掉又出現，背景程式會請監督處理。\n'+
    issues.map(item=>'- '+ROUTES[item.kind].replace('{items}',item.affected.join('、')||'—')).join('\n');
}
// Splits one inspection's new issues: tell are told to the mainline now, wake go to the supervisor; issues already told
// and waiting for the mainline's next finished turn are held. memory keeps each told problem and when it cleared;
// turnEndedAt is when the mainline last finished a turn. canTell is false when the mainline cannot be told now (Claude
// Code with the mainline idle): routed kinds then wake the supervisor at once.
function split(memory,newIssues,activeIssues,turnEndedAt,{canTell=true,now=Date.now()}={}){
  const active=new Set(activeIssues.map(problem)),tell=[],wake=[];
  for(const [key,item] of Object.entries(memory)){
    if(!active.has(key))item.clearedAt??=now;
    if(item.clearedAt&&now-item.clearedAt>DAY_MS)delete memory[key];
  }
  for(const issue of newIssues){
    const key=problem(issue),item=memory[key];
    if(!ROUTES[issue.kind]||!canTell&&!item)wake.push(issue);
    else if(!item){memory[key]={toldAt:now};tell.push(issue);}
    else if(item.clearedAt||(turnEndedAt||0)>item.toldAt){delete memory[key];wake.push(issue);}
  }
  return {tell,wake};
}
module.exports={ROUTES,split,message};
