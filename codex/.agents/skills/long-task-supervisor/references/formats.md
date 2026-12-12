# 常用格式摘要

部署與逐題收件依 [執行協定](../../goal-orchestrator/references/execution.md#部署目標與收件)。執行端讀回裁決編號、該次送審 revision 和 appliedRulings；監督處理無人解卡、階段採認及合併進度提醒時，讀[事件處理](event-review.md)。

壓縮後只重讀這一頁（使用者 2026-10-29 定案）。這裡只收常用的格式與指令；規則以 SKILL.md 和各 references 為準，本頁沒寫到的才回頭讀原文件。`<skill>` 是已安裝技能的 `scripts` 目錄，`RUN` 是本 run 目錄。

## 執行端

- 最終回覆最後一行放事件（一次一行）：
  - `LONG_TASK_EVENT {"kind":"progress","nextAction":"下一步具體工作"}`
  - `LONG_TASK_EVENT {"kind":"waiting","nextAction":"結果出來後要做的事","waitMinutes":15}`（1～120 分鐘；剩下的工作全部都要等背景結果時才用，會立刻交監督審查）
  - `LONG_TASK_EVENT {"kind":"question"}`、`LONG_TASK_EVENT {"kind":"blocked"}`
  - 送驗：`node <skill>/candidate.cjs RUN <狀態目錄> <工作包 ID[,ID…]> <新版清單絕對路徑> [--source <產品 Git 目錄> <提交> | --not-git <版本>] <候選檔>...`，把它印出的 submission 行原樣貼上；有區段表時一次只送一個區段，事件自動帶 `segment` 與 `criteria`。
- 區段（`RUN/segments.json`，監督劃分；多個對話時區段 ID 就是做這一段的對話的線代號，`lane` 由開對話時寫入，`main` 只用在 v1.29.0 前整合線已開工的區段）：區段對話只載入自己這一段，有條文的工作包採用、證據齊了就送驗，其餘條文由監督列 remaining、做完再送；整段通過後背景監看自己停，對話保留到任務結束。只有一個執行對話（`lanes` 為 1）時，整合線照舊一次載入一個區段，送完寫進度檔、壓縮上下文再進下一段，不等判定。切法不合適用提問提出。
- 多條線時，不是整合線、也沒有自己測試環境的線，區段證據齊了，在回覆最後一行送 `LONG_TASK_EVENT {"kind":"lane_ready","segment":"<區段>","branch":"<分支>","commit":"<提交編號>"}`，交件說明寫在前面；由整合線合併、部署、送驗（見 runtime「多條執行主線」）。
- `progress` 一律立即續接，附 `waitMinutes` 也不等待。一般結果與可自行處理的失敗先回執行主線，完成通知＋定期讀狀態補漏並存，倒數不是最早續接時間；依[執行層完成通知](execution-wake.md)用工作包資源或 `waitFor:[{"ledger":"/允許根目錄/resources.json","id":"r1"}]` 登記。

- 工作包檔 `<狀態目錄>/wp/<id>.md`：`[工作包] id=WP-X；依賴：WP-Y`、`[狀態] {"list":"inFlight","handle":"agent:<id>","baseline":{"minutes":20,"startedAt":"<ISO 時間>","basis":"pace.cjs 估算"}}`、`[驗收條目] A1、A2`、`[區段] S1`（有區段表時必填）、`[共用資源] 帳號:… 瀏覽器:…`；修短測缺陷的修正包加 `[缺陷] D-12`。文件工作包在狀態加 `"doc":true`；主線自己做的包 `handle` 寫 `main`。
- 改狀態：`node <skill>/dispatch.cjs mark RUN <狀態目錄> WP-X '<狀態 JSON>'`；派出時加 `--estimate <模型>[:<預估輸出 token>[:<工具分鐘>]]`，同一步填好 `baseline`，不另跑 `pace.cjs estimate`。同時交回多包用一次 `collect RUN <狀態目錄> WP-A <結果A> WP-B <結果B>`。
- 收包（一步完成標記、證據、驗收表與快照，先驗格式，有錯什麼都不寫）：`node <skill>/dispatch.cjs collect RUN <狀態目錄> WP-X <結果檔絕對路徑>`，結果檔 `{"status":{"list":"completed","handle":"agent:<id>","evidence":["/絕對路徑"]},"acceptance":[{"id":"A1","status":"PASS","evidence":["/絕對路徑"]}]}`。修正包採用時結果檔另寫 `"commit":"<交件的提交>"`。
- 短測與部署前檢查（任務登記了部署時，規則見 acceptance「候選版與定版」第 2 點）：短測跑完 `node <skill>/segment-tests.cjs record RUN <輸入檔>`，輸入 `{"segment":"S1","commit":"<部署的提交>","startedAt":"<ISO 時間>","finishedAt":"<ISO 時間>","scenarios":[{"id":"login","outcome":"PASS","evidence":["/絕對路徑"]},{"id":"sync","outcome":"FAIL","defect":"D-12","evidence":["/絕對路徑"]},{"id":"report","outcome":"SKIPPED","blockedBy":"sync"}],"samples":["/登記的樣本資料夾"]}`；依賴的情境沒過、改從樣本起跑的加 `"fromSample":true`，整場停下才寫 `"stopped":{"reason":"production_data|shared_environment|safety_stop","evidence":["…"]}`。部署前跑 `node <skill>/segment-tests.cjs deploy-check RUN <輸入檔>`，輸入 `{"segment":"S1","commit":"<要部署的提交>","contractTest":"<契約測試摘要 .summary.json 絕對路徑>"}`，沒過時結束碼 1，照 problems 補齊再跑。每通過一次只放行一次部署，部署失敗要重跑也先重跑。契約測試在產品 repo 裡用執行技能的 `test-run.py --log <LOG> --kind contract --samples <樣本資料夾> -- <檢查程式指令>` 跑。
- 新定案登記、壓縮續接及收包後，用 `node <skill>/dispatch.cjs reconcile RUN` 對照有效決策、可派包、已完成的前置與未分派條件；核對後在原 mark／collect／from-wp 命令加 `--reviewed "核對依據與結果"`，不另寫一份帳。未定案討論不改目標、授權、驗收或積極派工原則；只停確實受阻的動作。
- 容量：`capacity.verified` 只記核實的總子代理席位；已有暫時節流另記 `capacity.throttle:{limit,reason,evidence,reviewWhen}`，不改平台或本機設定，不自行新增／放寬數值限制。收包與條件變更時重新核對節流依據。本機合計上限由程式另行扣除（見[派工快照協定](dispatch.md)），不寫進快照。
- 子代理一交回就收包、補派下一包；長測試或等待前也查全部未完成項與最新指示，能隔離且依賴已滿足的先派，不能並行記理由。受監督的 shell 長測試，在支援註解的 shell 中須於原指令前加獨立一行 `# LONG_TASK_LONG_TEST` 再接原指令；不支援註解的 shell 照原方式執行，缺標記不阻止測試，也不代表沒有長測試。平台拒絕的命令不可藉刪標記、換工具或路徑繞過。現役舊 run 的格式摘要不會自動更新，應於安全時點核對後合併該任務相關的新指引，不整份覆蓋既有摘要。
- 開發與真實環境測試期間只出中途候選：以 commit 部署到已授權環境、只跑受影響範圍的測試，不合併發版分支、不打版號、不發 Release；不擋後續情境的缺陷先收清單、同一場走完一次修；定版由監督判定，定版後才正式發版、部署定版並重驗受影響項目（產品要靠版本字串辨識新舊時用預發行版本字串）。
- 開發中只記事實紀錄（改了什麼、commit 或版號、部署讀回值），不寫文件；帶版本內容的文件（手冊、發版說明、證據索引、授權依據清單、執行單與數值卡）定版前列 blocked（kind `dependency`，等定版），定版後依最終結果一次寫；空席依序給測試、查核與下一批實作。
- 主線只做切分、派工與收件判定：改程式或設定檔、跑任何測試、讀大量輸出的查核與證據整理都派子代理，主線不 sleep；正式主機與現場電腦的部署留主線，輸出寫進檔案、只讀摘要。
- 文件時間預算（派工快照 `docBudget`）：`{"startedAt":"<ISO 時間>","devMinutes":76,"minutes":114,"basis":"開發 76 分鐘 × 1.5","estimate":[{"item":"說明 .md","minutes":40},{"item":"Archify 流程圖與圖片檢查","minutes":60}]}`。開寫前逐項估時；只算真正在寫文件的時間。
- 可撤回、自己有推薦的執行細節不等監督答覆：照推薦先做並繼續其他工作，回合結束時補報做了什麼與改回方法；改驗收、刪除或永久改動既有資料、未授權的付費／帳號密碼／正式部署、改寫 Git 歷史、非測試的正式對外發送不適用，只停該動作，等待期間做監督點名的其他工作。
- 受阻只限四種，`kind` 寫 `dependency`／`external`（前置結果還沒出來）、`user`（要使用者本人）、`resource_conflict`（資源被占用）、`time`（條文明定要真等的時長），evidence 寫具體原因；排在後面不算受阻，列 ready 或拆準備包。宣告等待或說沒有可並行工作前，逐包列出原因與已派的準備包。
- 時間條件（排程、間隔、逾時、到期、N 天）直接觸發或縮短時間驗，週期至少看到兩次，正式值用設定讀回或自動化測試確認；只有條文明定觀察時長才真等；不自行排「幾點以後」。
- 時間取系統時鐘（同一步 `TZ=Asia/Taipei date '+%F %T'`），不推估、不寫 05:5x；時間欄位用含時區的 ISO（例如 `2026-11-10T12:30:00+08:00`），不能晚於現在。

## 監督

- 每個回合第一步（背景程式要求一句話結束回合的短訊除外）：用可回傳 session ID 的背景命令單獨跑 `/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node <skill>/run-watch.cjs RUN`（不加 `cd`、分號、`&&` 或管線，工作目錄用工具參數）。印 `alreadyRunning` 是監看在跑；印 `ended` 是 run 已結束，不重掛；沒有立即結束就是已重掛或接管了留下的監看，這個 session 不要結束（見 runtime「監看中斷」）。
- 處理事件：`node <skill>/supervise.cjs context RUN <事件 ID>`，決策寫到它給的 `decisionPath`，寫完跑 `supervise.cjs decision RUN <決策檔>`，通過才結束回合；由背景事件叫醒的回合，`context` 回的 `watch.active` 為 true 且 `watch.orphaned` 為 false 時不必先跑 run-watch，`decision` 成功時回傳的 `status` 就是回合結束前要看的狀態、不必另跑 `status`（`status.unavailable` 有值或 accept 時照舊另查）；已有答案先提交、確認送達，再處理延展討論。只有模型輸出、沒有決策不算處理完。
- 決策檔（`eventId` 與事件相同）：
  - 代答或退件：`{"eventId":"…","disposition":"reply","reply":"具體指示","instruction":{"what":"…","doneWhen":"…","deadlineMinutes":30,"done":[{"submitted":["A3"]}]}}`；退件把 disposition 換成 `reject`。`done` 列程式核對得到的完成動作，全部在送出後做到才結案：`{"submitted":["條文"]}`（送驗了，多條線時含 lane_ready）、`{"package":"WP-X","list":"returned"}`（工作包到這個清單）、`{"file":"/絕對路徑"}`（檔案在送出後寫入）、`{"smoke":"S1"}`（這段登記了短測）。寫不成這幾種動作就不填，照舊以有動靜結案。
  - 記錄後繼續：`{"eventId":"…","disposition":"observe","reason":"…"}`。進度查核另加 `"progressCheck":{"evidence":["查了什麼"],"finding":"結論"}`；靜默類只剩已知等待時再加 `"wait":{"kind":"user_approval","conditions":[]}`（外部結果用 `external_result`，附條件檔或 `resumeAt`）。
  - 進度查核要執行端動作：`disposition` 用 `reply`，`progressCheck` 加 `guidance`，`reply` 要包含這句 guidance。
- 進度查核不只看主線是否在動；一併看 `brief.agentActivity` 的實際活動線索、未驗收項、最新指示及未拆工作，核對依賴與排他資源。來源不完整或空清單不等於零代理；長測試線索也不等於違規或必須重跑全套。
  - 驗收：`{"eventId":"…","disposition":"accept","revision":"sha256:…","contractStateSha256":"<有修訂時必填>","results":[{"id":"A1","status":"PASS","method":"…","expected":"…","actual":"…","evidence":[{"path":"/絕對路徑","sha256":"…"}]}]}`，每條驗收都要列。
- 代決原則（使用者 2026-11-24）：不拖慢進度、不損品質或契約目標就自決，兩種都行選較快的；會多等、重做或多一道核准的做法不採用（計畫一次核准整份，程序錯誤當場修、只重跑那一步）。看交付發現的問題分三種：條文已要求的，退件時在逐包裁決的 `failed` 列條文 ID；條文沒寫而重要的（卡在指得出的條文或契約目標，而且正常操作多數時候會碰到；後果補不回來的一律算），登記 `acceptance` 題、`criteria` 寫條文 ID 或 `goal`，問過才加驗收細節；條文沒寫也不重要的放行，用 `delegate` 記上線後觀察。仍要問的照[「仍要問」清單](authorization.md#長任務預設類別授權)，其餘照推薦代決，登記選項、依據與改回方式。
- 待決帳：`supervise.cjs pending RUN <變更檔>`，變更檔 `{"raise":[{"key":"k","kind":"acceptance","ask":"…","recommend":"…","why":"…","options":["…"]}],"reopen":[{"key":"k","fact":"新事實"}],"withdraw":[{"key":"k","reason":"…"}],"answer":[{"key":"k","choice":"A","quote":"使用者原話"}],"delegate":[{"key":"k","kind":"routine","ask":"…","choice":"監督的選擇","basis":"契約條文或代決原則","revert":"怎麼改回","technical":false}]}`。raise（rework_decision 除外）與 delegate 都要寫 `technical`：在技術做法之間選擇寫 true（design 一律 true），並加 `"firstPrinciples":{"origin":"問題最早在哪一步產生","whyWrong":"既有機制為什麼給出錯的答案","fixLayer":"推薦做法在哪一層修","bypass":false}`（推薦做法繞過、另開或取代既有機制時，bypass 寫 `{"mechanism":"那個機制","whyNotRoot":"為什麼不能在根因那一層修"}`）與 `"qaRecords":["監督以全案面問的問答紀錄絕對路徑"]`，提問包的「問題」或「案情」寫這題的 key，四項照問答紀錄的「根因檢查」填（使用者 2026-12-02）。kind：defer_scope、restrict、manual_alternative、irreversible、paid、delete、credential、external、prohibition、acceptance（要加 `"criteria":["A3"]`，契約目標寫 `"goal"`）、user_action、major_change、gate；rework_decision 在第 6 次不合格研究後登記；代決的 kind 必填：design（重大設計或技術路線，另寫 impact 與 claims）、major_change 或 routine（其他一般處置）。
- 問使用者：`supervise.cjs ask RUN`，把全部未決項寫在同一則，先前已列而未答的可簡述題意、推薦與後果；列出當回合跑 `supervise.cjs shown RUN <全部 key>`（題目推播預設關，Jay 由 Veda 每天三次的彙整收到題目，整個任務停住時背景程式另送停住通知；他透過 Veda 回覆的原話視同本回合收到，照 amend 或 answer 登記）。代決不另外通知，結案報告列出全部，Jay 問起時照 `brief.pendingDecisions.delegated` 回答。`brief.questionPush` 不是 null 時，下一則給使用者的回覆先說推播沒送出。背景事件沒有新進展或新決定時不重問，回合結尾只用一句話說明仍在監看或等待。
- 答使用者提問（使用者 2026-12-12 定案，原話：「以後再做研究與開發的測試的時候，都用這格式回覆我答案……也要把這格式的回應寫進去長任務中，當我對監督提問時的回應格式」）：使用者問進度、測試或驗收結果，或某個做法有沒有用時，只寫五段，依序：①一句結論：達成、沒達成或只達成一部分；②目的：對準使用者的原始目標；③有沒有達成：逐項寫，附實際數字；④理由：用實測數字說明，沒測的照實標未測；⑤後續可以深挖的方向：依對目標的效益排序，標明已定案、已有數字或建議未測。做了哪些步驟、開了哪些代理，使用者追問才講；待決帳一句帶過；要使用者選的題照四段題目格式（情境、現況、選項標推薦、效果）。
- 授權或驗收修訂：`supervise.cjs amend RUN <檔>`，檔案 `{"id":"AMEND-…","contractSha256":"<binding 裡的值>","authority":{"role":"user","quote":"原話","locator":"訊息位置","at":"<含時區的 ISO 時間，例如 2026-11-10T08:48:00+08:00>"},"changes":[{"action":"authorization","id":"…","scope":"…","instruction":"…"}],"pendingKeys":["k"]}`；`changes` 另有 add、replace、exclude、restore。原文快照依 authorization.md。監看在跑時直接跑、不停監看；回 `queued` 就等本對話的 `LONG_TASK_AMEND_RECORDED` 再交主線，收到 `LONG_TASK_AMEND_FAILED` 就修正輸入後重跑。
- 每個回合結束前：`supervise.cjs status RUN` 的 `active` 為 true 才可稱監看啟動；`watch.orphaned` 為 true 就跑 `watch.remountCommand` 接管；同時看 `pendingDecision` 是否仍有漏交決策，先處理原事件；若狀態不明，先核對 PID、心跳與收件，不另行手動重掛，其他已授權工作繼續。新 run 尚未啟動過時先核對無舊程序與鎖，再依啟動步驟首次啟動（見 runtime「監看中斷」）。
- 收到 `LONG_TASK_WATCH_RECOVERED`、`LONG_TASK_KEEPALIVE` 或 `LONG_TASK_MODEL_RESTORED`：用一句話結束回合。
- 時間：用 `brief.now`、`status.nowTaipei` 或同一步的 `TZ=Asia/Taipei date`；amend 的 `authority.at` 要含時區的完整 ISO 時間、不晚於現在，否則程式拒收。指令輸出前面的語系警告不要當成結果。
- `all_blocked` 或 `brief.allBlocked` 不是 null：逐包核對受阻四種原因，排在後面的請改 ready、拆準備包並當輪派出；不接受籠統的「沒有可並行工作」。
- 時間條件用直接觸發或縮短時間驗（監督代決，不問使用者）；不自排「幾點以後」；驗收收尾附上線後觀察清單（含條文沒寫也不重要、記成代決的問題）。
- 候選版與定版：執行端為中途候選發正式版時請它改以 commit 部署；真實環境情境每一項都有有效結果、最後一次修正影響到的項目已在最後一版跑過、沒有要改程式的新缺陷與未決新需求時，用 reply 通知定版；定版後才正式發版與寫帶版本內容的文件，候選上的真實環境結果依影響清單沿用，契約寫明同一版本的項目照條文在定版後做。
- 部署登記：`supervise.cjs deploy RUN <檔>`，檔案 `{"commands":["<部署指令開頭>"],"minutes":8,"repo":"/產品 repo 絕對路徑","deferred":[{"defect":"D-12","reason":"為什麼可以先部署"}]}`（`deferred` 選填），沒有部署驗證寫 `null`。`commands` 每次部署只下其中一個。
- 區段表：`supervise.cjs segments RUN <檔>`，檔案 `{"segments":[{"id":"S1","title":"…","criteria":["A1","A2"],"dependsOn":[],"smoke":{"scenarios":[{"id":"login","dependsOn":[],"maxMinutes":5,"criteria":["A1"]},{"id":"sync","dependsOn":["login"],"maxMinutes":10,"criteria":["A2"],"endToEnd":true}],"handoffs":[{"id":"task-json","checker":"/repo/tools/check_task.py","samples":"/絕對路徑/samples/task-json"}]},"liveTests":[{"id":"B7-login","criteria":["A2"],"minutes":10,"what":"在手機上登入並按確認"}]}]}`（`lane` 由開對話時寫入，只有 v1.29.0 前整合線已開工的區段由監督寫 `"lane":"main"`）。`smoke` 是短測依賴圖：情境 ID 唯一，`dependsOn` 只指向同段情境且不成環，每段至少一條 `endToEnd`，有效率預期的條文都要被情境涵蓋；`handoffs` 每種交接物一支前後段共用的檢查程式與一個樣本資料夾。登記了部署的任務，每個還沒通過的區段都要寫 `smoke`。`liveTests` 列要 Jay 當下配合的測試，區段開工時監督問 Jay 約時段，用 `supervise.cjs live-test RUN <檔>` 登記 `{"segment":"S1","id":"B7-login","at":"<含時區的 ISO 時間>","quote":"Jay 原話"}`；區段送驗用逐包裁決的 `accepted` 採認通過的條文。所有區段通過後只重測聯動範圍，再依技能 `templates/` 的範本寫真人QA驗收腳本，交付後登記 `user_action` 等驗收結果（見 acceptance「結案與真人QA」）。
- 效率預期：`supervise.cjs efficiency RUN <檔>`（監督寫，檔案 `{"criteria":{"I23":{"maxMinutes":14,"cases":{"PDS26020017":14},"basis":"…"}}}`，調高或移除要附使用者原話 `authority`）。實跑由執行主線登記 `efficiency.cjs run RUN <檔>`（criterionId、caseId、revision、startedAt、finishedAt、outcome、reason、evidence），實跑包的時程基準用 `efficiency.cjs baseline RUN --criterion <ID> --cases <A,B>`，目前內容用 `efficiency.cjs show RUN`（見 acceptance「效率預期」）。
- 登記要問使用者的事時，同一則回覆點名執行端接著做的不相關工作；等使用者核准的 wait 填 `"dependsOn":[{"id":"條文 ID","pendingKey":"待決 key","reason":"為何依賴"}]`，涵蓋每個未通過條文且沒有可派工作包，才會靜音閒置與整點提醒。
