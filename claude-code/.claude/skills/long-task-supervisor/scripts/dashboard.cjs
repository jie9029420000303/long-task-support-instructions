// A plain-language page the supervisor opens for Jay at start (Jay 2026-10-11, Codex parity). The model-free watcher
// rewrites it at most once a minute while it runs, so looking at progress never wakes a model or costs a turn.
const fs=require('node:fs'),path=require('node:path');
const ledger=require('./pending-decisions.cjs'),{queued}=require('./handoff-lib.cjs');
const FILE='監督儀表板.md';
const clock=ms=>ms?new Date(ms).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'—';
const ago=(ms,now)=>ms?Math.max(0,Math.round((now-ms)/60000))+' 分鐘前':'—';
const OPEN=['FAIL','PENDING','INCONCLUSIVE','BLOCKED'];
const cell=value=>String(value??'').replace(/\|/g,'／').replace(/\s+/g,' ').slice(0,160);
// A question push that did not get through is on the page until one does (Jay 2026-11-09, Codex parity).
const pushLine=problem=>'- 題目推播到你手機：'+(problem?clock(Date.parse(problem.at))+' 沒送出（'+cell(problem.error).slice(0,100)+'）；每 10 分鐘自動重試，最多 3 次，監督下一則回覆會說明':'沒有失敗');
// What the supervisor decided in Jay's place, newest first, each with the way back (Jay 2026-11-09). Delegations are
// not pushed: they stay in the task's closing report, which lists every one once the run is accepted (Jay 2026-11-24
// 「只要留在他的專案裡面的結案報告，或者是當我詢問的時候」).
function delegatedLines(delegated=[],closing=false){
  const lines=['',closing?'## 結案報告：監督代決的全部事項（'+delegated.length+' 項）':'## 監督已代決（'+delegated.length+' 項）',''];
  if(!delegated.length)return [...lines,closing?'這個任務沒有代決。':'目前沒有。'];
  const shown=closing?delegated:delegated.slice(0,20);
  return [...lines,'監督依規格先決定、不等你；要改回直接跟監督說。'+(shown.length<delegated.length?'這裡列最近 20 項，完整清單在 run 目錄的 pending-decisions.json。':''),'',
    '| 決定的事 | 監督的選擇 | 依據 | 怎麼改回 | 時間 |','|---|---|---|---|---|',
    ...shown.map(item=>'| '+cell(item.ask)+' | '+cell(item.choice)+' | '+cell(item.basis)+' | '+cell(item.revert)+' | '+clock(Date.parse(item.at))+' |')];
}
function render({binding,state,snapshot,paced,alive,hold,paused,pendingDecisions={open:[]},pushProblem=null,queue=[],segments=null,deploys=null,lanes=null,recovery=[],recoveryError=null,now=Date.now()}){
  const items=snapshot?.acceptance?.items||[],passed=items.filter(item=>item.status==='PASS').length;
  const open=items.filter(item=>OPEN.includes(item.status)),settings=state.executorSettings;
  const pending=state.pending?state.pending.id+'（'+state.pending.kind+(state.pending.reasons?'：'+state.pending.reasons.join('、'):'')+'）':'無';
  const permission=(!settings?.permissionMode?'尚未讀到':settings.permissionMode==='auto'?'自動模式（是否允許依實際審查結果）'+
    (state.rejectionCount?'，已被擋 '+state.rejectionCount+' 次（可查原始事件）':''):settings.permissionMode==='bypassPermissions'?'略過權限':settings.permissionMode)+
    (settings?.permissionMode&&settings.permissionMode!=='bypassPermissions'?'；不是完全存取，監督會請你切換一次':'');
  const model=settings?.model?settings.model+(settings.effort?'／'+settings.effort:''):'尚未讀到';
  const limit=state.rateLimit&&state.rateLimit.until>now?'限速中（'+(state.rateLimit.who||'執行端')+'），預計 '+clock(state.rateLimit.until)+' 恢復；期間不叫醒模型，恢復後自動續接':'無';
  const failed=state.platformError?clock(state.platformError.since)+' 執行對話被平台錯誤中斷（可查原始紀錄）；2 分鐘內沒恢復就叫醒監督處理':'無';
  const lines=['# 監督儀表板','','更新時間：'+clock(now)+'（台北）','','## 監看','',
    '- 背景監看：'+(alive?'運作中':'已停止')+'（狀態 '+(state.phase||'—')+(paused?'，使用者暫停中':'')+'）',
    '- 監督保持載入：'+(hold?'運作中':'未掛（監督可能在交出事件時被 App 暫停而叫不醒，監督下次醒來會補掛）'),
    '- 執行對話最後一次交回進度：'+clock(state.lastRealEventAt)+'（'+ago(state.lastRealEventAt,now)+'）',
    '- 等監督處理：'+pending+(queue.length?'；另有 '+queue.length+' 個執行端事件排隊，依送出先後送到':''),'- 執行對話權限：'+permission,'- 執行對話模型：'+model,'- 額度限速：'+limit,'- 平台錯誤：'+failed,pushLine(pushProblem)];
  const shared=state.sharedQuota?.stops||[];
  if(shared.length)lines.push(...shared.map(entry=>'- '+require('./shared-account-quota.cjs').describePause(entry)));
  if(state.instruction){const due=state.instruction.sentAt+state.instruction.deadlineMs*((state.instruction.misses||0)+1);
    lines.push('- 等執行端回應的指示：'+state.instruction.what.slice(0,80)+'（期限 '+clock(due)+'）');}
  // Jay's decisions from the run ledger: the same list the supervisor asks once (Jay 2026-10-14).
  const waiting=pendingDecisions.open||[];
  lines.push('','## 待你決定（'+waiting.length+' 項）','');
  if(pendingDecisions.error)lines.push('待決帳讀不到：'+cell(pendingDecisions.error));
  else if(waiting.length)lines.push('| 要決定的事 | 推薦 | 為什麼要你決定 | 列給你的時間 |','|---|---|---|---|',
    ...waiting.map(item=>'| '+cell(item.ask)+' | '+cell(item.recommend)+' | '+(ledger.KINDS[item.kind]||item.kind)+' | '+(item.presentedAt?clock(Date.parse(item.presentedAt)):'還沒列')+' |'));
  else lines.push(pendingDecisions.legacy?'監督還沒把舊版決策裡的待核准事項登記進待決帳：'+pendingDecisions.legacy.pendingApprovals.map(cell).join('；'):'目前沒有要你決定的事。');
  lines.push(...delegatedLines(pendingDecisions.delegated,state.phase==='accepted'));
  lines.push('','## 驗收條件（共 '+items.length+' 條，通過 '+passed+'，未通過 '+open.length+'）','');
  if(items.length)lines.push('| 條件 | 狀態 |','|---|---|',...items.map(item=>'| '+item.id+' | '+item.status+' |'));
  else lines.push('派工快照還沒有逐條驗收狀態。');
  // Each segment with the criteria the supervisor has passed (Jay 2026-11-25): segments are ruled one at a time while
  // the mainline works on the next, so progress shows here during development instead of only at the end.
  // Every lane of the task with its watcher (Jay 2026-12-02), when there is more than main.
  if(lanes?.length>1)lines.push('','## 執行線（共 '+lanes.length+' 條）','','| 線 | 執行對話 | 自己的測試環境 | 背景監看 | 最後讀取 |','|---|---|---|---|---|',
    ...lanes.map(lane=>'| '+lane.id+(lane.id==='main'?'（整合線）':'')+' | '+lane.executorId+' | '+(lane.environment||'—')+' | '+(lane.phase||'—')+' | '+(lane.lastReadAt||'—')+' |'));
  if(segments?.length)lines.push('','## 區段進度（共 '+segments.length+' 段，已全部通過 '+segments.filter(item=>item.passed.length===item.criteria.length).length+' 段）','',
    '| 區段 | 通過／條文 | 依賴 | 部署 |','|---|---|---|---|',...segments.map(item=>'| '+item.id+(item.title?' '+cell(item.title):'')+(item.lane?'（線 '+item.lane+'）':'')+' | '+item.passed.length+'／'+item.criteria.length+' | '+(item.dependsOn.join('、')||'—')+' | '+deployCell(deploys?.[item.id])+' |'));
  // Deploys per segment, from the mainline's commands and the deploy-check each used up (segment-tests.cjs deployStats).
  if(deploys?.unmatched)lines.push('','另有 '+deployCell(deploys.unmatched)+' 的部署之前沒有先過 deploy-check（通過一次只放行一次部署），對不到區段。');
  if(recoveryError)lines.push('','知識回收紀錄暫時讀不到，請用 knowledge-recovery.cjs status 核對。');
  if(recovery.length)lines.push('','## 知識回收','',
    ...recovery.map(item=>'- '+cell(item.criterionId)+'，正式不合格 '+item.failures+' 次，'+
      ({tracked:'列管，等正式驗收',ready:'待回收（已登記 '+(4-(item.pending?.length||0))+'／4）',complete:'四項已登記'}[item.status])));
  lines.push('','## 在途工作','');
  if(paced.packages.length)lines.push('| 工作包 | 已跑（分） | 預估（分） | 比值 |','|---|---|---|---|',
    ...paced.packages.map(item=>'| '+item.id+' | '+(item.elapsedMinutes??'—')+' | '+(item.baselineMinutes??'未填')+' | '+(item.ratio??'—')+' |'));
  else lines.push('目前沒有在途工作包。');
  // Only measured package baselines estimate the rest; without them the page says 未估 (no measurement, no estimate).
  // Passed criteria per hour said 19.7 hours on GDB 2026-10-15 while most criteria pass together after one deploy.
  lines.push('','## 預估完成','');
  // A package not yet started cannot be placed in time; one in flight counts only before it passes its baseline.
  const notStarted=['ready','blocked'].flatMap(key=>snapshot?.packages?.[key]||[]),inFlight=paced.packages.filter(item=>!item.finished);
  const measured=item=>item.baselineMinutes>0&&item.elapsedMinutes!==null&&item.elapsedMinutes<item.baselineMinutes;
  const unmeasured=[...notStarted.map(item=>item.id),...inFlight.filter(item=>!measured(item)).map(item=>item.id)];
  if(!snapshot)lines.push('未估：還沒有派工快照。');
  else if(unmeasured.length)lines.push('未估：'+unmeasured.length+' 個工作包沒有可用的時程基準（就緒或受阻、還沒開跑的包，以及沒填基準或已超過基準的在途包）：'+
    unmeasured.slice(0,8).join('、')+(unmeasured.length>8?' 等':'')+'。');
  else if(inFlight.length){const minutes=Math.max(...inFlight.map(item=>item.baselineMinutes-item.elapsedMinutes));
    lines.push('約 '+Math.round(minutes)+' 分鐘（'+clock(now+minutes*60000)+' 前後）。依據：派工快照在途 '+inFlight.length+' 個工作包的時程基準減去已跑時間（扣掉電腦睡眠），取最晚的一包；不含等你核准、限速、外部結果與之後還沒拆出的工作。');}
  else lines.push(open.length?'未估：還有 '+open.length+' 條未通過，派工快照沒有剩餘的工作包。':'所有條件都已通過，或尚未建立驗收表。');
  lines.push('','背景監看在每個事件後暫停、由監督處理完再重掛；暫停期間與驗收後本頁不更新，最新的「待你決定」以狀態面板或 run 目錄的 pending-decisions.json 為準。');
  return lines.join('\n')+'\n';
}
const deployCell=entry=>entry?entry.count+' 次，'+entry.minutes+' 分鐘':'—';
function write(run,args){
  // An outage notice from watch-health.cjs stays at the top until the watch works again.
  const file=path.join(run,FILE),body=require('./watch-health.cjs').withBanner(render({pendingDecisions:ledger.view(run,args.state),pushProblem:ledger.pushProblem(run),queue:queued(run),
    segments:require('./segments.cjs').progress(require('./segments.cjs').read(run),args.snapshot?.acceptance?.items),lanes:require('./lanes.cjs').overview(run),
    deploys:require('./segment-tests.cjs').deployStats(run),
    ...(require('./lanes.cjs').laneOf(run)?{}:require('./knowledge-recovery.cjs').view(run,args)),...args}),run);
  fs.writeFileSync(file+'.tmp',body);fs.renameSync(file+'.tmp',file);
  return file;
}
module.exports={FILE,render,write};
