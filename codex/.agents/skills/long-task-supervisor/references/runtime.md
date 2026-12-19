# Codex 監督啟動與事件協定

## 一次性啟動

使用者明確說「研究定案，啟動監督並建立執行對話」，或明確指定要綁定的既有執行對話即可。`create_thread` 與往另一對話傳訊都要有使用者直接授權；把原話、來源位置、目標專案／對話與用途寫入契約，不能把一般查狀態或「監看」擴成建立新 task。監督在本對話建一份 task-owned `input.json`，勿要求使用者填 schema：

```json
{
  "projectRoot": "/absolute/project",
  "allowedRoots": ["/absolute/project", "/absolute/executor-workspace"],
  "supervisorId": "this real Codex thread id",
  "executorId": "the real created or selected Codex thread id",
  "executorCursor": "只在綁定既有執行對話時，啟動前 wait_threads(timeoutMs:0) 讀得的當前游標；新建對話省略",
  "executorBaselineTurnId": "同一次快照的 latestTurn.id；用來排除已有回合，新建對話省略",
  "loginSites": [
    {"name": "Jira", "url": "https://example.atlassian.net/jira", "loggedOutPattern": "login|登入"},
    {"name": "uat2 GDB-AI MCP", "check": "唯讀檢查指令，見 login_expired", "login": "失效時怎麼恢復"}
  ],
  "production": ["ops-accounting", "157.230.33.83"],
  "deploy": {"commands": ["ssh staging-host ./deploy.sh"], "minutes": 8, "repo": "/absolute/product-repo"},
  "contract": {
    "goal": "已定案的使用者目標原文",
    "authorization": "本次監督、代答及執行授權原文",
    "criteria": [
      {"id": "A1", "requirement": "驗收條文原文", "source": "訊息 ID 或檔案與位置", "verify": "可重現的查核方法"}
    ],
    "sources": [{"path": "/absolute/source-snapshot", "sha256": "the real SHA-256"}]
  }
}
```

同一任務從舊 run 續接時不填 `contract`，改填 `"inheritFrom": "<舊 run 絕對路徑>"`（見下方「原契約、使用者修訂與舊 run 接入」的「換 run 續接同一任務」）；兩個都給或都沒給，init 拒絕。

`loginSites` 必填：SKILL 啟動第 1 步在準備目錄預檢過的同一份清單（格式見下方 `login_expired`），init 檢查格式後寫成 `RUN/login-sites.json`；本任務不用任何登入時填 `[]`。續接舊 run 也要重新預檢並填這一欄，登入清單不隨 `inheritFrom` 帶過來。

`production` 必填（使用者 2026-12-01）：環境表裡正式環境的主機別名與位址，寫法照指令裡實際用的（ssh 別名、IP、資料庫主機名），init 寫成 `RUN/production.json`，背景程式據此判斷對正式機的資料寫入。本任務沒有正式環境填 `[]`。續接舊 run 沒填時沿用舊 run 的清單。之後環境表改了用 `supervise.cjs production RUN <別名或位址>...` 整份重登。

`deploy` 必填（使用者 2026-12-03 選 7A′）：照環境表寫主線部署到測試環境時下的指令 `commands`（寫指令開頭即可，例如 `["ssh staging-host ./deploy.sh"]`。每通過一次部署前檢查只放行一次部署，一次部署要打好幾個指令時，只登記真正啟動部署的那一個）、一次部署大約幾分鐘 `minutes`、部署的提交所在的 git repo 絕對路徑 `repo`；沒有部署驗證的任務寫 `null`。init 寫成 `RUN/deploy.json`。登記了部署時，區段表每個還沒通過的區段都要有短測依賴圖 `smoke`（見 acceptance「候選版與定版」第 2 點），否則 init、segments 與 deploy 都拒收。續接舊 run 沒填時沿用舊 run 的登記，舊 run 沒有就要填；v1.29.0 前開的 run 沒有這個檔，寫下一份區段表之前（`supervise.cjs segments`，開新的線也會寫區段表）要先用 `supervise.cjs deploy RUN <檔>` 登記，程式拒收沒登記的（使用者 2026-12-04 選 3A）。第一次登記時，程式把尚未通過且已開工的區段記進 `inProgress`。開工證據包括區段自己的在途工作包、已收件工作包或已開的區段專線。這些區段照舊做完，部署前檢查仍須登記，每筆只放行一次。舊登記缺 `inProgress` 時，監督用原設定重登，程式只按首次登記時間與當時的紀錄補算。時間、區段歸屬或當時未通過的證據不足時，仍要補短測圖。其他還沒通過的區段由 `smokeMissing` 列出。原設定以外的重登仍須先補齊應有的短測圖。進行中用 `supervise.cjs deploy RUN <檔>` 整份重登，同一格式另可加 `deferred:[{"defect":"缺陷代號","reason":"為什麼可以先部署"}]`，登記監督決定延後修的擋鏈缺陷。

`priorArt` 新開的 run 必填（使用者 2026-11-28，開案研究見 SKILL「開案五項與環境」；續接舊 run 沿用第一個 run 的開案研究，可省略）。研究、元件選型、監督判斷與 Jay 確認的必要欄位見[開案追問](intake.md)。開案另登記 `documented`、`researchAgent`、`environment` 及 `references`（每項寫 url、license、maintenance 與 fit，沒有可用參考則寫 notFound），並附反證專家摘要 `countercheck:{record,verifiedPremises,nextPremise}`。

`intake` 新開的 run 必填（使用者 2026-12-02 選 11A；續接舊 run 可省略）：開案追問的決策樹，格式與檢查見[開案追問](intake.md#寫進-init)。有分支沒定、樹根不是用 Jay 的原文或回答定，或沒有 Jay 確認理解一致的原話，init 就拒絕，通過後寫成 `RUN/intake.json`。

建立或綁定前先依[模型路由](model-routing.md)選定並傳入執行模型；Claude 監督不依賴 App 全域預設。模型路線另記在啟動 prompt 與 sidecar，不將執行設定改寫進已鎖定的驗收條文。

先保存來源快照，再實際計算 SHA-256。來源是已定案文件與對話摘錄，不能用會持續變動的進度 log 充當鎖定條文。允許根目錄只列本次已授權的專案／工作區。Run 目錄建議 `<projectRoot>/.codex/long-task-supervisor/<executorId>`，不要在真實專案寫合成測試資料。

```text
node <installed-skill>/scripts/login-check.cjs PREP_DIR_OR_RUN
node <installed-skill>/scripts/supervise.cjs init RUN INPUT.json
/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node <installed-skill>/scripts/run-watch.cjs RUN
node <installed-skill>/scripts/supervise.cjs status RUN
node <installed-skill>/scripts/supervise.cjs decision RUN DECISION.json
node <installed-skill>/scripts/supervise.cjs pending RUN CHANGE.json
node <installed-skill>/scripts/supervise.cjs ask RUN
node <installed-skill>/scripts/supervise.cjs shown RUN KEY...
node <installed-skill>/scripts/supervise.cjs deploy RUN DEPLOY.json
node <installed-skill>/scripts/supervise.cjs live-test RUN LIVE_TEST.json
node <installed-skill>/scripts/supervise.cjs stop RUN "<使用者原話>"
```

`run-watch.cjs` 在 App 持有的本機工具 session 執行，使用可回傳 session ID 的背景命令方式；不要用父程序立即退出的 detached 啟動。啟動指令要單獨執行，不加 `cd`、分號、`&&` 或管線，工作目錄用工具參數指定（2026-11-09 實測：同一條指令單獨執行可連線，後面加 `; echo` 讓 shell 留在中間就被 App 拒絕；改用系統安裝的 node 也被拒）。父程序啟動的 `native-watch.cjs` 在自己的程序群組、以技能的 `scripts` 目錄為工作目錄執行（脫離父程序後不會被執行端的資源檢查當成任務裡未登記的程序），輸出附加寫進 run 的 `native-watch.log`：App 結束父程序所在的工作階段時，子程序沿用原連線照常讀取與送訊，但 App 不接受它再開新連線，所以父程序仍要由監督重掛（2026-11-09 實測：父程序群組被強制結束後，子程序約 15 分鐘內讀取 12 次、送訊 1 次都成功，期間電腦曾睡眠；新連線一律回 "Codex app tools pipe closed"）。等待期間是本機程式而非模型：每 3 分鐘用 `read_thread` 讀一次執行對話與監督對話（使用者 2026-10-29 定案），不用 `wait_threads`（它綁在監督當下的回合，回合一結束就失敗）。執行對話回合一結束（它自己的 rollout 出現 `task_complete` 或 `turn_aborted`），背景程式幾秒內就提前讀取；App 還沒顯示該回合完成時，每 2 秒重讀一次、最多 5 次，並各跑一次進度時鐘，之後回到 3 分鐘補漏（使用者 2026-11-08）。監督每個回合第一步都跑這個啟動指令，可以重複執行：同一 run 已有活著的父程序（PID 在、執行的是 `run-watch.cjs`）時，不論心跳新舊都直接退出並印出 `alreadyRunning`，不會搶鎖；PID 已被其他程式使用就照常啟動；父程序不在、`watcher.lock` 的子程序還在時，新父程序接管它（`runtime-state.json` 的 launch 記 `adopted:true`），等它結束才開新的，不開第二組；run 已有 STOP、accepted、stopped 或等人工收件對帳時印 `ended` 直接退出。啟動後 status 必須同時是 active、readVerified，且指定 executorId 正確，才回報已啟動。若平台權限需要核准，走該工具的原生核准機制；沒有權限時如實回報，不能繞過本機 socket 限制。

讀取工具在最小讀取量（1 個回合）仍回單一回合過大的錯誤時（App 有兩種措辭並存（2026-11-14 實測），「A single oversized turn cannot be returned by this tool」與「Thread history exceeds the read size limit. Try fewer turns. A single oversized turn cannot be read by this tool」兩種都認；2026-11-13 OPS 因只認舊措辭，監看子程序自 16:45（台北）起每 10～40 秒重啟一次），背景程式改讀執行對話在 `CODEX_HOME/sessions` 的本機紀錄檔，取得各回合的狀態（完成、失敗、中斷、進行中）與最後的使用者訊息、助理訊息和最終回覆，照常交監督或續接；啟動時的讀取證明、送出後讀回與續接都走同一條，每次改讀記在 `daemon-state.json` 的 `rolloutReads`（2026-11-10 OPS 主線同一回合從前一天 21:44 做到 04:03（台北），監看子程序 04:01～04:04 重啟 11 次）。不打斷主線、不加數字門檻。

開工時（續接也一樣）跑 `node <installed-skill>/scripts/watch-guard.cjs status`：`loaded` 不是 true 就跑一次 `watch-guard.cjs install`（系統排程，launchd 每 3 分鐘、不叫模型，見下方「監看中斷」）；`notify.configured` 不是 true 時小秘書推播（監看中斷與恢復）不會送出，登記待決帳（`user_action`）請使用者提供推播設定，其餘照常開工。

綁定既有執行對話時，先以 `wait_threads({targets:[{threadId:executorId}],timeoutMs:0})` 同時取當前 `cursor` 與 `latestTurn.id`，分別寫入 `executorCursor`、`executorBaselineTurnId`，從下一個新回合才開始監看；通知 API 即使游標未變仍會附上舊的 latestTurn，因此必須以 ID 排除它。新建執行對話須監看其第一個完成回合，不填這兩欄。

## 多條執行主線

使用者 2026-12-02 定案（1A、2A、2B、3A、4A），2026-12-03 改成一個區段一個對話（1A、2A、3A）：區段能同時開工時，每個區段開一個新的執行主線對話，只載入這一段。起因是 WebRPA 學習模式所有區段擠在同一個執行主線，約 22 小時壓縮 23 次；第一版讓一條線做好幾段，線 b 做三段，約 15 小時壓縮 16 次，跟改版前一樣。

- **線數**：開案追問依區段依賴推薦最多同時開幾個執行對話（含整合線），Jay 確認後寫在 intake 的 `lanes`，init 記成 `RUN/lanes.json`。進行中的任務要加時，監督把數字和理由寫成題目問 Jay，Jay 確認後跑 `supervise.cjs lanes RUN <檔>`（`{"limit":3,"quote":"Jay 原話","at":"<ISO 時間>"}`，原話要是本回合收到的，引文頭尾還要落在原話的開頭、結尾、標點或空白處，空白與換行不計，從字中間截的拒收）。數字不自動減，只算還在做的對話。
- **整合線**：run 目錄本身是線 `main`，它的執行主線是整合線，只做合併、部署、送驗，不做區段（Jay 2026-12-03 2A）。
- **一個區段一個對話**：有空位、這段至少一個已授權動作具備前置時，背景程式送 `dispatch_review` 的 `segment_ready`（affected 是可以開的區段，detail 的 `freeConversations` 是空位數）。監督照上方一次性啟動為每個區段建一個新的執行對話，prompt 只給這個區段的簡報、共同規則與契約，RUN 寫 `RUN/lanes/<區段 ID>`，派工快照、事件與送驗都在那裡。再用 `supervise.cjs lane RUN <檔>` 綁定，檔案 `{"id":"<區段 ID>","executorId":"<執行對話 id>","environment":"ENV-B"}`，綁既有對話時另加 `executorCursor` 與 `executorBaselineTurnId`。id 必須是區段表裡還沒有對話的區段，程式會在區段表記下 `lane`，不用另跑 segments。照它印出的 `next` 在本對話用 `run-watch.cjs` 啟動這個目錄的背景監看。`workflowRevision` 4 的案子在區段還沒有執行線、前置已完成，但沒有已核定範圍（`scope`）的開發或實測動作時，也會送 `segment_ready`，因為程式不能替這種區段開對話。這種提醒不看空位，每段每種原因只送一次，affected 是這個區段，detail 的 `reason` 寫原因（「尚未拆包或未核定動作範圍」，或只有正式採認有範圍時的「待核對主責線與可先做的動作」），`next` 寫監督要做的事。監督核對能否提早開發及授權。能提早做的話，照 action-reservations.md「先由監督核定」用 `supervise.cjs segments` 登記動作與 scope，有空位時會再收到可開對話的 `segment_ready`。暫時不能做的話，在這次決策寫明原因和要等什麼。
- **區段通過**：新線的條文全部 PASS 或 EXCLUDED 才結束區段。舊案同線多段，還須核對所有段的工作與交付責任已完成或已有原件的接手回執。對話保留到整案結束。之後正式退件，原線仍主責；取得席位才叫回原對話，若其監看已結束，監督用該線原 RUN 續掛監看。
- **共用與各自**：契約、修訂、待決帳、區段表、效率預期、驗收紀錄、不合格計數、正式機清單、部署登記、短測與部署前檢查紀錄和即時測試約定全任務只有一份，放在 run 目錄，各線讀寫同一份。每條線的背景監看狀態、送訊紀錄、派工快照和模型路線放在自己的目錄。
- **區段程式交付**：固定本批提交後，同時派本區段測試、跨包獨立審碼兩個工作包。原線收齊同版兩份結果、判斷可以交付，才交給整合線。單純異味記入改善；有阻擋留在區段修。契約授權的專用環境可自行送監督。只有共用環境必測的單項可提前委託，部署與還原仍依原有授權。監督只審送來的逐條證據，退件回給主責線。

單線純文件工作包若列出可修改的文件範圍，可附產品 Git 提交供追溯，照既有逐條驗收。程式實作仍須收齊測試與審碼回執。

**區段交接命令**：以下各動作用 `node scripts/lane-delivery.cjs 動作 RUN 輸入JSON絕對路徑`。原線以自己的 RUN 操作，整合線用整案 RUN。用 `status RUN` 讀回現有編號和原件。

| 動作與負責人 | 輸入與結果 |
|---|---|
| 原線固定範圍 `open` | `{segment,branch,commit,criteria,repo?}`。repo 可指向專案內真正的 Git 工作樹，未指定時先用已登記的部署 repo，沒登記部署時用 binding 的 `projectRoot`。這個位置由 git 判斷是否在 Git 工作目錄裡，repo 的子資料夾也算，commit 寫 4～64 碼十六進位時會在這個 repo 解析成完整提交存下。任務有登記部署，或新案的 `projectRoot` 在 Git repo 裡時，另外指定的 repo 要和任務 repo 是同一個 Git 庫（同庫的其他工作樹也算），不同庫的提交會被退件，退件訊息寫明要用哪一個 repo。指定的位置不在 Git 裡、commit 又寫成 4～64 碼十六進位時，同樣照不同庫退件。取回批次 id，再派兩包。單線舊案無區段表時 segment 用 main。 |
| 原線收件 `report` | 收件時保留兩個工作包的 `deliveryRole`（test、review）、commit、實際子代理 handle 與報告原件。呼叫 `{id,kind,file}`，file 是該子代理交回的 JSON 絕對路徑，列 `{packageId,agent,commit,criteria,blocked,evidence}`，blocked 是阻擋條文陣列，evidence 列可讀原件路徑。兩位作者不同，審碼者獨立於實作者。同版補證沿用已涵蓋範圍的回執；前後版本無影響的項目可附 `reuseFrom,applicability,diffEvidence` 指明來源與原因，受影響項另測、審。 |
| 原線正式交付 `ready`，整合線接手 `take` | 原線送 `{id,decision:"deliver"}`，將輸出的 event 放在 LONG_TASK_EVENT 標記中。整合線收到後用 `take {id}` 登記接手，再合併、定向測試、按環境授權送驗。相同交接重送讀回原回執。單線或專用環境可依原授權自行送驗。補證時以實際版本與條文為準；需要補件或等前置，以 `wait {id,criterion,missing,resumeWhen}` 保留送件待辦，條件成就再 `resume {id,criterion}`。 |
| 原線申請共用代測 `shared` | `{id,criterion,environment,reason,expectedEvidence}` 指明原線無法驗的原因，只轉送輸出的代測 event。整合線 `take` 的 id 用代測 id。原線繼續能做的事，保留正式交付責任。 |
| 整合線回交 `result`，原線核對 `ack` | `{id,environment,outcome:"tested",testedCommit,evidence,behavior,dependencies,restoredCommit?}`。若為 failed 加 `origin:section、integration 或 unknown`；若為 blocked 則寫 `missing,resumeWhen`。將輸出的 result event 送回原對話，原線 `ack {id,resultId,usable,applicability}` 核對實跑行為及依賴。環境受阻保留待辦，組合才失敗或責任未明由整合線查；舊版回執留原版。 |
| 單送證據及收件 | `candidate.cjs --review` 的資料可寫 `evidenceOnly:true`，逐條附 pass/fail 及原件；送出已確認的失敗或未受影響的合格證據，程式交接繼續等雙件。整合後提交不同時，review.integration 對應條文記 sectionCommit、testedCommit、impact 及該 manifest 所附的 evidence。監督開啟當前 submission 的 context 才記實收，逐條結束已收條文的正式送件待辦。 |

Codex 的背景程式將已登記的通知送至對應執行對話。檢查與接手狀態在整案 lane-delivery.json，歷史訊息傳送在 lane-handoffs.jsonl。
- **停止與暫停**：在 run 目錄跑 stop、pause、resume 會作用到每條線；在某條線的目錄跑 stop 只停那條線。整個任務通過時，其他線一起停。
- **查看**：`status RUN` 列出每條線；要看某條線的背景監看，對那條線的目錄跑 status。儀表板列出各線與區段所屬的線。
- **續接舊 run**：新 run 從單線開始，要多線照上面加線。
- **既有多段同線**：按區段表的 lane 逐段查完再讓席或結束。整合線已開工的段落仍由 main 主責，未開線的新段依動作前提另開對話。

**按動作登記前置。** 監督用既有 `supervise.cjs segments RUN FILE` 寫區段表。在段內以 `actions` 分列 `develop`（開發／準備）、`sharedTest`（共用環境實跑）、`accept`（採認），每項填 `id,kind,criteria,requires,authorization`；需要綁定版本時加 `commit`。例如準備動作 `{"id":"prep","kind":"develop","criteria":["C1"],"requires":[],"authorization":"依契約 ENV-TEST 可先準備"}`；id 用英數字、底線或連字號。requires 的條文 ID 等正式通過，`S2/prep` 等另一動作有可讀完成原件。契約要求整段完成的前置列 `hardDependsOn`，舊資料未細分時沿用原 `dependsOn`。有效動作完成由主責線用 `supervise.cjs segment-action RUN FILE` 登記 `{"action":"S2/prep","commit":"實際提交","evidence":["原件絕對路徑"]}`。同條文有數個可能動作時，工作包填 `[區段動作] prep`。程式於派工、部署檢查、採認分別核對前置；硬性前置不能靠重開對話解除。新案在開案 `init` 或之後用 `segments` 登記動作版本時，`commit` 寫成 4～39 碼十六進位縮寫會在任務 repo 解析成完整提交再存，對到多個提交或找不到時當場拒收，舊案照原樣存。新案用 `segment-action` 登記完成時，`commit` 照抄區段計畫存下的完整提交，對不上時訊息寫出兩邊的值與應照抄的值。

**只等結果的線讓席。** 各線在派工快照填實際工作與具體等待項、所屬段及恢復條件。滿席且有另一段可做，程式逐線核對待派、在途、待收、跨線和區段交件，確認閒置才暫讓。整合席固定保留。原線有交件、退件或前置就緒時，背景程式先在任務帳保留空位，再通知原對話。用 `supervise.cjs lane-seat RUN FILE` 讀或回報，FILE 為 `{"action":"status"}` 或 `{"action":"ack","receipt":"通知所附回執"}`。只有原線能確認接手。Claude Code 的監督依派工檢查 `lane_delivery_due` 裡的原桌面對話與訊息，用既有桌面傳送工具移交，原線回相同收件回執。暫停不分派；依本人本回合恢復授權另讀回各線監看狀態，有失聯循既有故障處理。

**跨線問題。** 整合線以 `supervise.cjs cross-lane RUN FILE` 登記 `operation:"report"`，附 `criterionId, commit, premise, input, expected, actual, mergeDiff, affected`（區段 ID 列表）及可讀 `evidence` 檔。區段可在表內登記主責 `interfaces`；問題若指定其中的 `interface`，用其既有歸屬。重複回報保留同一主責、合併不同輸入與條文。歸屬衝突由監督 `assign`（key, owner）。已知原因由原線定向修復；不確定時依研究流程。升監督 `escalate` 要列影響標準 `impact`、`authority`、理由與證據；需主管判定的技術選擇依全案專家流程。區段 `fix` 交修正 commit、reason、evidence；整合線 `close` 逐案例回驗，提供 key、原 input（重名填 caseKey）、整合 commit、mergeDiff、reason、evidence 與 regression JSON 原件。回執記 `criterionId, input, expected, outcome:"PASS", fixCommit, commit, environment, affected, evidence`。同案各輸入都要有實跑據，原失敗或修正本身的證據不能作通過原件。某個輸入通過後，同候選又收到該輸入的新失敗原件或結果，整合線只重驗那一項。其餘輸入沿用既有結果；重送已處理的失敗原件與結果不重開，也不能拿失敗前的通過紀錄再結案。新案 `report` 與 `fix` 的 `commit` 在登記時解析成完整提交。`close` 判斷寫的版本是不是原失敗候選、修正提交有沒有變，以及多個案例是否都在同一個整合版結案時，同一提交的完整 SHA 與唯一縮寫算同一版，新舊案都一樣，所以原失敗候選寫成縮寫也會被擋下，同一提交換個寫法可以結案。回歸回執的 `commit` 和 `close` 寫的版本仍要同一種寫法，回執對不上時，訊息逐項寫出哪一項不符。

**分線處置。** V4 多線任務裡，同一個共同事實（條文等監督或擋派）只由整合線送一件審查，監督在裁決的 `laneDispositions` 逐線寫知悉、交辦或補驗、指令與接手線。程式核對每條相關線都有一筆，套用裁決時在 `cross-lane-work.json` 為每條線寫一列分線處置，鍵含事件、條文與線別，重啟不會重寫或重送。Codex 由整合線監看送出各線通知，Claude Code 由派工檢查列成 `lane_delivery_due` 交監督用桌面工具送出。接手線在自己的 RUN 用 `supervise.cjs cross-lane RUN FILE` 登記 `{"key","operation"}`，只有該線綁定的執行者能確認。知悉登記 receive 就結案，交辦與補驗依序 receive、take（暫停或未取得席位不得開工）、complete（附本案範圍內的新原件，補驗另寫 commit 與 outcome）。未結的分線處置擋該線結束與全案結案，監控頁逐線列出。接手線的監看為每一筆等它確認收到的分線處置或交接各自計時，不受這條線之後收到的其他回覆影響，期限沿用回覆指示的預設 30 分鐘，從該列開始等這條線時起算。到期還沒登記 receive 就照 `instruction_overdue` 叫醒監督，第一次改道，第二次在第一次叫醒後再滿 30 分鐘才發，由監督自行處理，登記 receive 後期限結束。同一件審查給整合線的回覆指示和整合線自己的那一筆共用這兩次。每次叫醒記在該列的 `overdue`（`misses` 次數、`at` 最近一次時間），次數與時間顯示在監控中心的分線處置卡。交接逾時的完成條件寫出 receive 要帶的 `commit` 與這一步的新原件。新案的回覆指示第二次逾時同樣在第一次叫醒後再滿期限才發。主責線或條文改變時該列轉為失效並通知監督，監督用 `{"operation":"dispose","replaces":"失效列的 key","action","instruction","assignee"}` 重評，舊列保留原紀錄。必填的線每次核對都依目前的主責線重算，主責線改了以後，通知與拒收訊息會點名新的主責線，它也要有一筆才放行。要把還沒結案的一筆改派給別線（例如該線一直沒回），同樣用 `replaces` 指定那一筆並寫 `reason`，程式記下改派者、理由與時間，新接手的線重新計時。接手線不是原本那條線時（指定別線接手或改派），這一筆在結案檢查、執行頁、逾時叫醒、拒收訊息與監控中心分線處置卡都寫成「main 線交辦條文 A（給 OPS 線的交辦，由 main 線接手，待接手線確認收到）」這種說法，和接手線收到的通知相同，由原線自己處理的列寫法不變。同一件審查、同一條線再送內容不同的處置會被拒收並附改派範本，內容相同視為重啟。解除共同事實的擋派（`rework.cjs decide` 或 `waive`）或結束等研究（執行主線的 `rework.cjs research` 或 `research-reuse`，續問輪次除外）前，程式核對該審查每條相關線都有分線處置且沒有待重評的失效列，缺了就拒收並寫出下一步。Codex 監督已提交帶 laneDispositions 的裁決、監看還沒套用時，拒收訊息寫明裁決已提交、監看套用中，稍候用同一個指令重跑。研究登記的拒收訊息寫給執行主線，請它用 question 請監督先逐線裁決，各線的分線處置登記後再登記研究。審查已用 observe 回覆時，監督用 `{"operation":"dispose","eventId","reason","laneDispositions"}` 補登，列的鍵與送達方式和裁決套用時相同，知悉沒寫指令時沿用 reason。同一條文真的復發會有新事件與新處置，同線仍未結的舊處置由新處置取代。舊案與單線任務照舊。


## 執行對話的事件

執行技能把一行結構化標記放在**最終回覆**，每次只交最小狀態：

```text
LONG_TASK_EVENT {"kind":"progress","nextAction":"接下來要執行的具體工作"}
LONG_TASK_EVENT {"kind":"waiting","nextAction":"讀回結果後整合與續派","waitMinutes":15,"waitFor":[{"ledger":"/允許根目錄/resources.json","id":"r1"}]}
LONG_TASK_EVENT {"kind":"question","technical":false}
LONG_TASK_EVENT {"kind":"question","technical":true,"qaRecords":["/技術專家問答紀錄的絕對路徑"]}
LONG_TASK_EVENT {"kind":"blocked"}
LONG_TASK_EVENT {"kind":"submission","revision":"sha256:<候選清單檔的 SHA-256>","manifest":"<候選清單檔絕對路徑>","segment":"S2","criteria":["A3","A4"]}
```

寫明下一步的 `progress` 只讓背景程式依 `nextAction` 立即發一則簡短續接訊息，不喚醒監督模型；附 `waitMinutes` 或 `waitFor` 也一樣立即續接，續接訊息另提醒主線真要等時改用 `waiting`（使用者 2026-11-08：「主線寫明下一步就直接續做，其他所有停下一律立刻交監督」；WEB 當天兩次 `progress + waitMinutes 10` 讓兩個對話同時停 8～9 分鐘）。相同下一步連報兩次則轉成停滯事件交監督。剩下的工作全部都要等背景結果時才用 `waiting`：`waitMinutes` 必須是 1～120 分鐘，表示原本的查核時間，不是最早可續接時間；事件附 `completion`，除了下段三種停頓都立刻交監督審查。依[執行層完成通知與定期補漏](execution-wake.md)登記工作包資源或 `waitFor`；檔案通知與定期讀狀態共用去重及收件，有結果就直接續接綁定執行主線，監督審查期間也一樣。可觀察的工作仍在跑時不單因到期叫 AI；沒有完成來源的等待，監督裁決後到期由執行主線核對現況並補來源。一般失敗先由執行主線處理，需要裁決、授權、獨立驗收或無法恢復才升級監督。等待不是 PASS，也不會關閉監督自己的進度時鐘。文字若包含權限審查、使用者核准、push、merge、發布等真正阻塞，即使標成 `waiting` 也改送監督。普通進度應在回合中通報；回合結束仍有工作才使用事件標記。執行回合結束卻沒有標記時依下段直接續接，標記格式有誤時作為異常事件送來，避免無聲停止。格式有誤時事件種類改成 `protocol_error`，帶 `protocolReason` 寫明哪個欄位、規定是什麼、這次寫了什麼（例如等待超過 120 分鐘），監督照原因請執行端改正。事件標記那一行本身是完整 JSON 即可，標記後面另起一行的文字會被忽略。新事件先持久保存完整原文，喚醒只傳事件識別、雜湊及 `supervise.cjs context RUN EVENT_ID`；不附整段處理規則或歷史。context 只接受目前待決事件，一次提供 brief 與授權來源；送驗才載完整有效契約。舊版未確認送達的 prompt 保留原文對帳，不在升級時改寫或重送。

**背景程式直接續接的三種停頓**（使用者 2026-11-25 選甲；工區 D、E、清票、WebRPA v015 與續接五個 run 共 291 次：等的來源已完成 78 次、沒有可觀察來源 103 次、回合結束沒送事件 110 次，執行端等監督回覆合計約 596 分鐘）：`waiting` 的 `completion.running` 是空的而 `finished` 有東西（等的都已完成）、`running` 與 `finished` 都是空的（沒有可觀察來源），或回合結束沒有事件標記（`unmarked_final`），背景程式不叫監督，直接用固定訊息續接執行主線。已完成的列出來源，請它讀結果續做，這些來源同時記收件、之後不重送；沒有來源的請它用 resource-ledger 啟動背景程序並登記、結果檔寫進 `waitFor` 再送 `waiting`；沒送事件的請它照最後寫的下一步續做。每次寫一行進 `RUN/auto-continue.jsonl`（時間、事件、種類、送給誰）。同一種情況連續第 2 次（中間沒有其他事件）改交監督，事件帶 `autoContinueRepeat`。暫停中不自動續接；等待文字含權限審查、使用者核准等阻塞時照上段改送監督。Claude Code 的背景程式不能直接傳訊給執行對話，這三種停頓仍交監督。監督收線後，程式核對這條線已結案（最後一筆裁決 `laneClose` 為 closed、todo 空，派工快照沒有待派、進行中、受阻或交回未整合的工作包，相關條文都 PASS、排除或已移交）時，回合結束沒送事件只在 `auto-continue.jsonl` 記一行（`sentTo` 為 `none`），不續接也不叫醒監督。Claude Code 同一情況也只記錄，不叫醒監督（V4 S4-3，新舊案都適用）。收線判斷相同時，子代理或程序完成觸發的執行層續接也不送，只在 `RUN/auto-continue.jsonl` 記一行，種類為 `execution_continue`，`sentTo` 為 `none`，新舊案都適用。

監督一次只處理一個事件。每次讀取只看最新回合，所以背景程式每讀到一個新的完成回合，就從對話紀錄往回補讀（最多 8 個回合，到上一個已處理回合為止）：前一事件未決期間或兩次讀取之間完成的提問、阻塞、送驗、無標記或格式錯誤的回合，依完成先後排進 `eventQueue`，前一事件決策後依序成為待決事件，排在派工檢查與進度時鐘前面；已被後續回合取代的一般進度與等待、沒有最終回覆的回合只記為已處理，不再續接。brief 的 `eventQueue` 列出排隊事件，儀表板顯示件數。佇列裡有較新的送驗時不能接受目前這份（程式會拒絕）：用 observe 寫明「被排隊中的送驗 <id> 取代」，再處理那一份。佇列裡沒有送驗、只有提問或阻塞等事件時，送驗的 context 另附它們的完整原文（`queued`），接受照常；背景程式把它們記為驗收時一併結案（resolved 的 `closedWithAcceptance`），監督把它們列進給使用者的收尾清單。

送驗前用 `node <installed-skill>/scripts/candidate.cjs RUN <狀態目錄> <工作包 ID[,ID…]> <新版清單絕對路徑> [--source <產品 Git 目錄> <提交> | --not-git <版本>] <候選檔絕對路徑>...` 產生候選清單及**可直接貼在最終回覆末尾的完整事件行**；不要手寫或截短雜湊。清單至少列一個檔案，包含本次候選版所有直接修改的交付檔。有區段表（`RUN/segments.json`）時，工具要求這次送審的工作包都標同一個 `[區段]`，事件另帶 `segment` 與該段的 `criteria`，監督依此逐條判定該段（見[區段驗收](acceptance.md#區段驗收)）；沒有區段表的 run 不帶這兩欄。監督接收時會重算清單及每個候選檔，變動後必須另建清單並重交；舊證據只能附沿用核對後沿用（[換版與有效證據](acceptance.md#換版與有效證據)），不得未經核對拼接。

## 開發期產品通知測試

產品有向真人發送通知的功能時，開工依使用者原話、有效契約及任務設定，盤點通知類別、既有渠道與收件對象。產品通知和監督本身的待決／監看提醒是兩條不同路徑：以下僅安排產品通知測試，不調整監督提醒；監督提醒仍依本任務原有授權與通知規則處理。不同任務已有明示設定或禁令時照其設定與最新原話，不自行擴大渠道、收件對象或發送範圍。

先在已授權的真人與渠道上，做確認產品通知功能所必要、盡可能少量的真實通知測試，不設固定次數；依既有測試標示規範操作，不擅改登入或產品指定訊息格式。在證據中標示測試，保存觸發情境、時間、渠道、發送結果及可取得的收件證據，不記秘密或驗證碼。尚未獲准真實發送的類別不發，記下未驗與原因；測試替身或 API 接收成功不得冒稱真人已收到。若真實測試失敗，保留證據並在保持狀態可查的條件下先暫停非必要發送，修正後再做必要的受控實測；不得把失敗記為通過。

功能確認後，在已授權範圍內以可還原方式暫停開發迭代中對真人的非必要產品通知；依使用者指示保留登入驗證通知，其他必須本人動作的通知僅在該類通知及渠道均已獲准時保留。若當次任務明示只准登入通知，不自行新增其他推播例外。逐項記錄原設定、暫停設定及恢復步驟，並讀回確認；不能因暫停發送而關閉產品故障判斷、任務狀態或必要的內部告警紀錄，須確保開發中仍可查詢、追蹤及處理。若現有機制無法同時做到，記錄限制並先處理，不宣稱已安全暫停。

上線前依任務有效契約與授權，按暫停清單恢復應啟用的產品通知，逐項讀回設定與狀態、確認渠道及收件對象，納入既有全系統驗收並保留實測結果；核對靜音期間尚未處置的事件與通知狀態，避免誤判為已通知或已解決。暫停不是刪除通知功能，也不改驗收標準；恢復範圍、真實收件與正式環境操作仍依該任務已有授權。

## 判定與收件

監督收到事件後只在 context 回傳的 `RUN/draft-decision-<eventId>.json` 寫草稿，絕不寫舊版監看會自動讀取的 `RUN/decision-<eventId>.json`。`disposition` 為 `accept`、`reject`、`reply`、`observe` 或 `needs_user`；`eventId` 必須精確相同。退件與代答有 `reply`；接受另有 `revision` 及逐條 `results`。每條結果含 `id`、`status:"PASS"`、`method`、`expected`、`actual` 與至少一個 `evidence:[{"path":"絕對路徑","sha256":"真實檔案雜湊"}]`。可用獨立測試輸出、瀏覽器／視覺證據或原始資料查核檔；只寫 PASS 不構成證據。執行上方 `decision` 命令提交後，還須查 `status` 確認 `phase:accepted`，才能宣稱已接受。

背景程式只讀 `decision` 命令成功提交的不可變快照，不讀決策草稿。命令會核對目前事件及契約，原子提交當下完整內容；同一份重送視為重複，不會再發一次。送出後改草稿不會改變已提交內容。平台拒絕提交時不得另行轉發或繞過。已處理後命令只能核對同一份草稿，改過的會拒絕。舊 run 遷移前必須先停舊版父程序和監看程序、停止舊版監督對話的進行中回合，再核對事件、草稿、送達及拒絕紀錄；新版 context 與提交會拒絕仍存活的舊監看或父程序；PID 無效或無法判定時不得視為已退出，檢查程序回 EPERM 時保守視為仍在。不得憑舊版 status 的 false 判定舊監看已停止。舊草稿不自動提交，核對後若仍適用須由監督重新寫進新版草稿再明確提交。若被平台拒絕，不得換路徑重送或繞過。若舊版已有送達中且無新提交快照，監督先自行核對收件，不可盲目重送。提交鎖殘留或提交快照遺失、損壞時，監督先自行核對：鎖檔記載的程序 PID 與監看父子程序是否仍在、當前事件與草稿、提交指標和快照、送達中狀態與收件紀錄、平台是否曾拒絕相關操作；先保存現有證據，不覆蓋或抹除受損快照，也不以草稿自行重建歷史。暫存鎖只有在確認持鎖程序已停止、沒有未對帳的在途或不明送達，且沒有仍有效的平台拒絕時，才由監督依適用規則處理；不得自動解鎖或直接重送。不能安全判定時只停受影響的操作，其他已授權工作繼續；不要一律轉問 Jay，只有確需本人決定或動手時才依原有規則提問。平台曾拒絕的動作不得藉重新提交或其他路徑繞過。

草稿由 `decision` 命令檢查；檢查失敗不提交、不送出。背景程式再校驗已提交快照；若快照不能套用，事件維持待決，錯誤記在 `decisionErrors`，45 秒後仍未修正則喚醒監督一次。修正草稿後重新提交；已處理的事件不得藉修改草稿重送。執行端用 `dispatch.cjs collect` 套用裁決時，比對監看實際送出的答覆，帶「監督提議、未經 Jay 決定：」前綴的答覆照常收下。監看還沒寫完這個事件的處理紀錄時，帶前綴的裁決會被擋下，訊息請執行端稍候用同一份結果檔重跑。新舊案相同。

V4 新案的裁決要等監看把答覆送達執行端，或排在執行對話進行中的回合後面，才寫入採認與退件紀錄。快照不能套用而被監看拒收的裁決不留下任何採認，同一事件改判後再提交的裁決照常寫入。監看只在送出答覆前核對裁決引用的檔案，驗過的檔案雜湊在送出前先存下，事件處理完記在處理紀錄的 `verifiedEvidence`。答覆一旦開始送出，裁決就交給執行端，不論送出中、已送達或排在執行對話後面，再交裁決都會被擋下，訊息寫明下一步。V4 案在背景監看停了時照 `status` 回傳的 `watch.restartCommand` 重啟，重啟的監看用已提交的裁決完成套用，不再核對檔案，答覆還在途時先照[延遲收件恢復](#延遲收件恢復)確認在途內容。舊案照讀回對帳，兩者都不重送。舊案的採認與退件紀錄維持 v1.33.0 的做法，在提交時寫入。

背景程式只把 `reject` 或 `reply` 傳給精確執行對話，並讀回完整訊息保存 receipt。執行者問到待核准動作而仍有其他工作可做時，監督用 `reply` 指明可逆方案、暫停的具體動作與繼續項目；**不可用 `needs_user` 凍結整條主線**。純確認、已知阻塞且無需再發訊時用 `observe`，即使當下只剩待核准事項也繼續接新事件。`needs_user` 保留當前 pending 並暫停消費新事件，只在已有使用者指示確實需要整體暫停時使用；不是一般待核准事項的預設。送達不明只讀回對帳，不重送。接受後關閉該 run 的監看；執行對話即使先自稱完成也不得讓監督狀態提前完成。

送往監督的事件讀回確認後，若 45 秒內監督對話沒有任何動作、decision 不存在且沒有 `STOP`，resident watcher 送一次獨立的短喚醒訊息，只引用原 `LONG_TASK_DELIVERY` 識別；不得複製或重送原業務事件。「沒有任何動作」要三項都成立：對話不在回合進行中、最新回合已結束，而且最新回合自事件送出前到現在沒有多出任何指令、推理或訊息（送給它的訊息不算）。只要監督正在跑指令或推理、模型已有輸出、decision 已出現或 STOP 存在就不補送；每個事件至多一次（2026-11-17 工區 E：監督收到事件後 45 秒內跑完 3 個指令、還沒寫出新訊息，舊判斷只看訊息，補了一則「尚未偵測到模型輸出」）。另有漏交決策恢復：最新監督回合已結束、完成時間在事件送達之後，且原事件仍沒有正式提交時，補一則要求先提交的短訊；回合進行中、完成時間未知、STOP 或 PAUSED 存在時不送。原事件、提醒鍵與內容先保存，重掛依原鍵對帳，每事件只補一次，不重送業務事件、不自動授權，也不增加定時喚醒。這是漏啟動備援，不是固定 heartbeat。它和監看同在監督對話自己的工作階段，只在監督對話保持載入時有效，不能用來對抗 App 卸載或暫停對話；那由下方「保持載入」處理。

`observe`（記錄後繼續監看）必須有非空 `reason`；不得含 `reply`、`delivery`、`revision`、`results` 或 `pendingApprovals`（待決事項登記在[待決帳](#待決帳)，決策帶這欄會被拒）。背景程式保存完整決策及雜湊、清除該 pending，再繼續等新事件；不向執行者發訊、不接受候選、不把待核准改成授權。範例：

```json
{"eventId":"原事件識別值","disposition":"observe","reason":"執行者只確認收到；正式發布仍待使用者授權，已在待決帳 release-approval，不需再回覆。"}
```

使用者之後提供核准時，先核對原話與操作範圍，用 `amend`（action:"authorization"）登記並帶 `pendingKeys` 一併結掉待決帳對應項（見下方「原契約、使用者修訂與舊 run 接入」），再以新的唯一 `LONG_TASK_DELIVERY` 標記、原生 App 傳訊及讀回交給執行者，保存送達與決策帳；不要改已處理的 observe 決策。這是使用者新答覆的交接，日常事件仍由 resident watcher 傳訊。`STOP` 仍優先，不自行清除或重啟。

**時間**：`supervise.cjs status` 附 `nowTaipei`，`context` 的 brief 開頭是 `now:{utc,taipei}`，都是讀取當下由程式取系統時鐘；監督寫給使用者、執行端或紀錄的時間以它們或同一步跑的 `TZ=Asia/Taipei date` 為準。背景程式送給執行主線的訊息最後一行是「背景程式送出時間（台北）：YYYY-MM-DD HH:MM:SS」，由程式產生。程式拒收不合格的新時間欄位：修訂的 `authority.at`、驗收實測的 `lastAttempt.startedAt`／`finishedAt`、派工快照的 `planningReview.at`、`baseline.startedAt` 與 `docBudget.startedAt`，都要含日期、時間與時區（`Z` 或 `+08:00`），不能晚於現在（容許 1 分鐘）；已登記的舊修訂照常讀取。

## 待決帳

要使用者決定或本人動手的事登記在 `RUN/pending-decisions.json`，只經監督對話的 `supervise.cjs pending` 寫入（程式核對呼叫者是原監督對話）；背景程式與儀表板只讀。一份變更檔可含四種清單，任一項不合格整份都不寫入：

```json
{"raise":[{"key":"r24-r21-relogin","kind":"credential","ask":"R24/R21 要 uat2、uat3 重新登入才能跑，要怎麼驗？","recommend":"A 兩個都重登：你在兩個視窗各輸入一次信箱和驗證碼，約 2 小時跑完","why":"驗證碼只有你收得到；不重登就得縮小驗收","options":["A 兩個都重登","B 只重登 uat2","C 列已知缺口"]}],
 "reopen":[{"key":"deploy-window","fact":"主機維護時段改到週六，原答案的時段已不能用"}],
 "withdraw":[{"key":"webhook-fix","reason":"修訂 AMEND-AUTH-OLD-R21-JIRA-FULLACCESS-20261011 的「代我回答所有執行對話」涵蓋，監督採根因修正"}],
 "answer":[{"key":"r24-r21-relogin","choice":"A","quote":"R24R21: A 兩個都重登"}]}
```

- `kind` 包括 defer_scope（推薦延期或少做）、restrict（推薦加限制或開例外）、manual_alternative（推薦人手且另有自動選項），以及 irreversible（不可逆）、paid（付費）、delete（刪除，測試中間產物除外）、credential（帳號或憑證）、external（對外發送）、prohibition（推翻禁令）、acceptance（改驗收條文，含新增或加嚴驗收細節；必填 `criteria`，列出問題卡在哪一條現行驗收條文，契約目標寫 `goal`）、rework_decision（同一條文第 6 次不合格研究後請 Jay 裁決，監督被叫醒後登記；裁決前只停這條，Jay 回覆後先 `rework.cjs resume` 再用 `answer` 結案，不能 delegate）、user_action（要本人到場或動手，或只有他知道的事實）、major_change（沒有明確推薦的超出契約目標或範圍的變更；有明確推薦時監督照推薦用 `delegate` 登記、不等使用者，範圍內的設計、資訊架構與技術路線由監督依規格代決）、gate（使用者在契約自設的核准關卡，只擋依賴它的工作）、design（契約範圍內的重大設計、技術路線或做法選擇，由監督 `delegate`，要寫 `impact` 與 `claims`）、routine（其他一般處置，例如清理時機、版本標籤、證據取捨，只能 `delegate`）；其他類程式拒收，由監督自己決定並用 `delegate` 登記。kind 只逼監督寫出理由，不證明真的該問。 依[預設類別授權](authorization.md#長任務預設類別授權)，有推薦、Git 操作、標明測試的對外發送、開工已授權的帳號密碼／付費／正式部署、開發過程產物的刪除，須先確認預設授權適用且無本案限制，才不登記：paid、credential 只用在開工沒授權的部分，irreversible 用在改寫 Git 歷史、未授權的正式部署或本案須確認的其他不可逆操作，delete 只用在既有資料，external 用在非測試的正式發送或本案須確認的對外發送。`ask`、`recommend`、`why` 必填，`options` 選填。
- `delegate` 記監督依[依規格代決](authorization.md#依規格代決)替使用者做的決定：`key`、`ask`、`choice`、`basis`（契約條文、使用者原話或代決原則）、`revert`（怎麼改回）必填，`kind` 必填（使用者 2026-12-01）：契約範圍內的重大設計、技術路線或做法選擇寫 `design`，沒有明確推薦的超出範圍變更寫 `major_change`，其他一般處置寫 `routine`。未決項代決時沒寫 `kind` 就沿用原題的類別。`kind` 是 `design`（契約範圍內的重大設計、技術路線或做法選擇）或 `major_change` 時另要 `impact`：`resources`（要用的資源）、`efficiency`（對效率的影響）、`alternatives`（考慮過的替代做法，至少一個）、`borrowed`（`false`，或搬用既有系統時寫 `{"from":既有系統,"purposeDifference":兩邊目的差異}`），以及 `claims`：每條技術說法寫 `{"claim":說法,"basis":"verified" 或 "inferred","source":出處}`，標 verified 要附出處，沒有技術說法寫 `[]`。代決或 `amend` 的授權內容是鎖定、凍結或原樣保留某個版本時，要附 `lock`：`{"version":版本,"efficiency":{"measuredMinutes":這版實測分鐘,"expectedMinutes":效率預期分鐘,"source":實測紀錄位置}}`，實測超過預期程式拒收，先改善效率或照驗收程序回報（使用者 2026-11-30；工區 E 11/25 原樣保留 V54 時沒有實測速度，之後兩項效能修正都要改被保留的兩支程式）。未決的同一 key 改成已代決；已代決的 key 再 delegate 是修改原決定（舊內容留在 history）；新 key 直接記為已代決。使用者之後要改回，用 `answer` 記他的原話，該項改成已答。代決不等使用者，登記後照常回覆執行端。代決不通知使用者（使用者 2026-11-24）：儀表板「監督已代決」列出最近 20 項，結案報告列出全部，使用者問起時照 `brief.pendingDecisions.delegated` 回答。
- 同一 key 再 raise 是更新原項；kind、ask、recommend、why、options 完全相同時不算變動，不留歷史、不需重列。已回答或已撤下的 key 只能用 `reopen` 附改變題目的新事實重開，舊答案留在 history。問題文字和任何一項相同（不論狀態）的會被拒：未決的請更新那個 key，已結的請 reopen 那個 key。換了說法的重複，由監督對照 context 附的完整清單自己判斷。
- 使用者的回答要登記成授權或驗收修訂（同意某動作、給授權範圍、改驗收條文）時，唯一做法是 `supervise.cjs amend RUN FILE`，在修訂 JSON 加 `pendingKeys`（它回答的待決 key，每項是 key 字串或 `{"key":…,"choice":…}`）：一步登記修訂並以修訂 id 結案這些項（`answer.amendmentId`），不再另跑 `pending` 的 `answer`。任一 key 不在待決帳、已撤下或已由別的回答結案時整筆不寫，修訂帳與待決帳都不變；同一修訂重送只結案仍未決的項，修訂不重複登記。先 `answer` 原話再另做 `amend`，兩邊會連不起來（2026-10-15 IA 10 項待決的 `answer.amendmentId` 全空）。`pending` 的 `answer` 只用於不需登記修訂的回答（例如本人已切好權限選單），或結掉已被先前登記的修訂解決的項目（附那筆 `amendmentId`）。
- `answer` 的 `quote` 是本回合收到的使用者原話（本對話輸入或別的對話轉來，規則同 pause）；不是本回合收到的，另附 `source:{path,sha256}` 指向允許根目錄內、含這句原話的已存原文快照，或改用已登記修訂的 `amendmentId`。新案（binding 有 `workflowRevision:4`）只認使用者本人在監督對話打的字。程式看訊息本身的紀錄，要有 Codex 用戶端送出時留下、帶 `client_id` 的完成紀錄，加上同回合把這段文字標成使用者輸入的保留訊息，兩筆都在才算。回合怎麼開始的不影響結果，所以監督回合進行中送出的、手機遠端回覆與編輯後重送的訊息都算。別的對話或工具轉來的話（包括 Veda 轉來的回覆）、分支時承接的舊訊息、平台自己寫入的內容都不算本人原話，這類回答改附 `source`。引文的頭尾要落在原話的開頭、結尾、標點或空白處，從字中間截一段會被拒收，例如「我不同意這個修約」截不出「同意這個修約」，意思仍由監督判斷。引文頭尾的空白不計，中間的空白與換行要和原話相同。舊案本回合收到的原話也照這條切點規則，空白與換行一律不計。附 `source` 的引文不論新舊案都照這條比對存檔原文，`amend` 的 `authority.source` 也一樣。存檔原文是 `.json` 或 `.jsonl` 檔時，程式先去掉檔案開頭的 BOM，在字串值解開後的文字找，JSON 裡寫成 `\n` 的換行算真的換行。解開後完全找不到才照檔案原樣找，所以照抄 `\n`、`\u3002` 這類跳脫寫法的引文也收。兩種找法的切點都照跳脫寫法代表的字判斷，`\u3002` 算句號，`\n` 算換行，代表中文字的 `\uXXXX` 算字，所以照抄到 `\u3002` 為止的整句收下，從 `\n` 後面起引算從行首起引，緊貼在代表中文字的跳脫寫法後面起引算截在字中間。解析失敗的 JSON 照檔案原樣找，切點規則相同。登記後 `answer.original` 記下整則原話所在的紀錄檔（`source`）、該行的位元組位置（`offset`）與雜湊（`sha256`），以及整則原話的雜湊（`messageSha256`），監督可以回頭讀全文。`withdraw` 寫明為什麼監督能自己決定、依據哪份授權或修訂，或哪個事件讓它不再需要（例如 `permission_changed` 的事件識別）。
- 問使用者：`supervise.cjs ask RUN` 只讀，回 `{items,new,repeat}`：`items` 是全部未決項，全部寫在同一則回覆；先前已列而未答的可簡述題意、推薦與後果；`new` 是還沒列過或列過後改過的 key；`repeat:true` 表示全都列過且沒變，不再問。列出的同一回合執行 `supervise.cjs shown RUN <key…>`，key 必須正好是全部未決項才記為已列，少列、多列都拒絕。使用者的提問管道是 Veda 的定時彙整（使用者 2026-11-23：「統一讓Veda來問我，但不要直接傳進對話就發給我」）：「Veda背景執行序」每天台北 07:00、13:00、19:00 對每個登記中的 run 跑只讀的 `ask`，不寫 run 目錄；Jay 在 Veda對接對話回答後，Veda 把原話與題目 key 轉到本對話並註明是 Jay 透過 Veda 回覆，舊案視同本回合收到的原話，照 `amend`（`pendingKeys`）或 `answer` 登記，新案的 `answer` 要改附 `source`（見待決帳 `answer` 的說明）。`ask` 的輸出欄位（`file`、`items[].key`、`ask`、`recommend`、`why`、`options`、`status`、`updatedAt`）維持相容，改驗收的題目多一個 `criteria`；上鎖契約雜湊不符時 `ask` 以非零結束，Veda 當成讀取失敗。題目即時推到「Jay的小秘書」預設關閉，`notify.json` 設 `"questionPush":true` 才推：監督處理完事件（沒有待裁決事件、沒有未確認送達）後，背景程式把全部未決項的問題、推薦、理由與影響、選項推一則；每個未決項依版本記為已推，只有新增或改過的題目才再推，回答其中一題不會重推其他題；`shown` 遇到還沒推過的題目也會推；`LONG_TASK_NOTIFY_DISABLE` 只在測試用暫存目錄有效；推播失敗不影響記錄，10 分鐘後重試、最多 3 次，最近一次沒送出的推播出現在 `status.questionPush`、`brief.questionPush` 與儀表板，監督下一則給使用者的回覆先說明。推播關閉時這三處都不記推播失敗（收件設定見 runtime「監看中斷」）。
- **停住通知**（使用者 2026-11-29：「我希望我們的監督跟開發是持續24小時地推進的，所以就通知我」；11/29 22:12 工區 E 停在核准關卡，Jay 23:19 才自己發現）：背景程式每輪判定整個任務是否停住，條件是執行端、子代理與測試程序最後活動距今滿 10 分鐘，沒有等監督處理或送達中的事件，執行端不在工具呼叫或核對過的外部等待中，派工快照沒有 ready 的工作包，且待決帳有未答題，或有逾時兩次仍沒人處理的跨線待辦。多條線時，有空位可開的區段、其他未結的跨線待辦，以及還沒送給監督、帶 `reason` 的 `segment_ready` 區段提醒都算還能推進。這種提醒送出後區段狀態沒變，就照常判定。使用者暫停或任務已結案時不判定。停住時不分日夜送一則到 `notify.json` 的 `stallNotifyThread`（Veda 背景執行序的 thread id；依全域規則不送 Veda對接對話），內容是監督對話名稱、`codex://threads/<監督對話 id>`、停住起點、卡住的工作（受阻與在途工作包，沒有時列未通過的條文）與全部未決題的題目、推薦、理由與選項；送不到或沒有設定時改用小秘書推播並註明原因。同一次停住只送一次，停住期間新增題目才帶全部題目再送，送不到 10 分鐘後重試；執行端恢復活動後，下次停住重新計算。每次送出記在 run 的 `stall-notices.jsonl`。因逾時兩次仍沒人處理的跨線待辦而停住時（使用者 2026-12-19），通知逐筆寫是哪條線的哪一筆待辦與最後一次逾時的時間，附監督對話連結，同一次停住同一筆只通知一次，又有別筆逾時兩次才再送，通知只轉述程式記下的事實，這一筆怎麼處理仍由監督決定。程式算成逾時兩次仍沒人處理的，是一筆分線處置或交接，那條線的監看已因它逾時叫醒監督兩次（該列 `overdue.misses` 為 2），而且第二次叫醒後再滿 10 分鐘仍在等那條線登記 receive，這 10 分鐘留給監督處理第二次叫醒。這種待辦不算還能推進，改派、被取代或那條線登記 receive 以後就不再算，失效轉回監督重評的列也算還能推進。有這種待辦時，受阻工作包不論在等外部結果（`external`）、條文要求的時間（`time`）或其他事，都不擋通知（使用者 2026-12-19）。程式照這條把派工快照沒有受阻工作包的線也算成停住，受阻工作包一律列進卡住的工作。只有未答題時照舊，`external` 受阻工作包與不是在等 Jay 的受阻工作包都算還能推進。通知標題是「開發任務停住，跨線待辦逾時沒人處理」，同時有未答題時沿用原標題，兩段都列。停住原因寫成「已逾時叫醒監督兩次，接手線仍未登記收到」。卡住的工作和只有未答題時一樣用全形分號隔開，小秘書推播把整則壓成一行時仍分得出每一項。背景監看對同一個事件送完叫醒與補訊後，滿 10 分鐘監督仍沒有裁決，或監督的模型全部不能用，而且整個任務停住時（使用者 2026-12-19），也照同一路徑通知 Jay 一次，寫明是哪個事件、從何時開始等、原因是沒有回應還是模型不能用，附監督對話連結，同一次停住同一個事件只通知一次，監督裁決後不再算，通知只轉述程式記下的事實，事件怎麼處理仍由監督決定。兩種原因都要等事件送達監督（`supervisorWake.<事件>.deliveredAt`），而且送達後背景監看已讀過一次監督對話（`seenMarker` 有值）才判定，重啟後從舊版背景監看接手的事件也要等這次讀取。從送達起背景監看每輪讀一次監督對話最新一個回合，和送達前記下的（`activityMarker`）或上一輪讀到的比對，出現新的回合或新的項目（例如指令、推理）才記下時間（`seenWorkingAt`），回合只是顯示進行中不算。從事件送達、喚醒補訊（`wakeSentAt`）、回合結束補訊（`completionWakeSentAt`）與最後一次看到新動作四者最晚的時間起滿 10 分鐘沒有新的動作，就算沒有回應，這 10 分鐘沿用停住判定的時間。送達時監督回合已在進行，依喚醒補訊的規則不送補訊，回合沒結束也沒有回合結束補訊，這時從送達起算，通知的原因寫「事件已送達」，送過補訊時寫「叫醒與補訊都已送出」。送過喚醒補訊或回合結束補訊以後，本任務任一條線的狀態裡有監督的 `routeWaiting`（儀表板寫成正在等可用模型）時，算模型全部不能用，不再多等 10 分鐘。監督由別的任務的背景監看負責換模型時，這邊讀不到那筆紀錄，只會照沒有回應判定。已寫出 `committed-decision-<事件>.json` 或 `held-acceptance-<事件>.json` 就算監督裁決了，即使背景監看還沒套用。這種事件與排在它後面的事件都不算還能推進，負責一筆未結跨線待辦的線有這種事件時，那筆待辦即使還沒逾時兩次也不算，等監督本人處理的待辦（失效待重評、等監督轉交、升級給監督、待指定主責線）在有任何一個這種事件時也不算，受阻工作包也和有逾時兩次的跨線待辦時一樣不擋通知。只有這種事件時標題是「開發任務停住，監督沒有裁決」，同時有未答題或逾時兩次的跨線待辦時沿用那兩種標題，各段都列。Claude Code 還沒有這個觸發，差異登記在 Claude Code 版的待對齊清單。Jay 直接在監督對話回答，Veda 不轉送答覆；透過 Veda 回覆的原話照舊視同本回合收到。不擋路的題目照舊只由 Veda 每天三次彙整，代決不通知。
- **狀態檔留存**（使用者 2026-11-30；工區 E 的 `daemon-state.json` 11.5 MB，52% 是 7 天前的紀錄，每次存檔都整份重寫進雲端同步資料夾）：背景程式啟動時與每小時一次，把 `resolved`（已處理事件）與 `supervisorWake`（叫醒紀錄）裡超過 7 天的項目移到同資料夾只追加的 `daemon-state-archive.jsonl`；目前待決的事件、帶舊版 `pendingApprovals` 的事件，以及仍有效的專家選模裁決不移（被較新的裁決取代滿 7 天才移），`seen` 與 `messages` 不動。要查 7 天前的事件讀這個檔。
- `context` 與 `brief` 的 `pendingDecisions` 有 `open`（完整未決項）、`delegated`（已代決項，新的在前，含選擇、依據與改回方法）、`closed`（已答／已撤下的 key、問題與答案）、`unpresented`（還沒列給使用者的 key）；檔案損壞時改附 `error`，修好前 `pending` 拒絕寫入。`監督儀表板.md` 的「待你決定」節顯示同一份未決清單、「監督已代決」節列出代決，`pending`、`shown` 寫入後立即更新。
- 舊版 run 的待決帳檔還沒建立時，`pendingDecisions.legacy` 列出歷次決策的 pendingApprovals 文字；監督依決策帳與現況把仍未決的以新格式登記一次（都已解決就送 `{"raise":[]}`），之後不再出現。舊文字有的是全表、有的是增量，所以程式不自動匯入。

## 派工檢查事件

啟用、快照格式與判斷見[派工狀態協定](dispatch.md)。`dispatch_review` 是背景程式產生的監督事件，不是執行者要貼的最終回覆事件。監督核對快照和真實來源後，照原流程寫具體 reply 決策；不要自行傳訊。resident watcher 在真正送出前重查，目前已解決的事件會記為 obsolete，不送舊指示；同一事件中仍有未處理問題則重新形成事件。有空席未派、未登記子代理與工作包檔不符三類線索先由程式複查 3 分鐘才形成事件（見 dispatch.md「監督處理」）。外部 `dispatch-preflight` 僅供唯讀查核，不改 daemon state。新 run 預設啟用；既有 run 使用 `attach-dispatch`，不改驗收契約，也不因掛載而清 STOP 或重新啟動。

**先傳主線的種類**（使用者 2026-12-03 選 3A、7A′；WebRPA 三條線 173 次派工檢查喚醒裡 110 次監督只記錄，`dependency_ready_review` 69 次有 39 次）：`dependency_ready_review`、`returned_unintegrated`、`snapshot_missing`、`snapshot_mismatch`（Claude Code 為 `wp_mismatch`）、`snapshot_invalid`、`planning_review`、`ready_capacity`、`submission_due`、`deploy_due`、`smoke_ungated` 第一次出現時不叫醒監督，背景程式傳一則 `LONG_TASK_DISPATCH_CHECK` 固定訊息給主線，寫明要怎麼修（表在 `dispatch-route.cjs`）。同一個問題（種類加受影響項目）在主線之後完成一個回合時還在，或處理掉又出現，才叫醒監督，叫醒後重新計算；表外的種類照舊直接叫醒監督。Codex 的背景程式直接傳訊給主線。Claude Code 的背景程式不能直接傳訊，主線忙著時把訊息排進主線通知檔，由 PreToolUse 掛勾在主線下一次 Bash 或編輯工具呼叫時附上；主線閒著時直接叫醒監督。

## 主動進度查核

監督有自己的進度時鐘，不以執行者說的等待或步調為準。時鐘分層：背景程式每分鐘用程式確認工作有在動、在途包是否超過 AI 時程基準，每 30 分鐘在 `RUN/clock.jsonl` 留一筆查核紀錄（活動時間、各包經過／基準、發現的問題，另列 `open`：當下仍未解決的問題，包括已通報過的）；只有發現問題才產生 `progress_review` 送進本對話，`reasons` 標明原因。執行端忙碌時（有指令在跑，只輪詢或背景執行的不算；或正在等監督核對過的外部結果 `external_result`。執行端自己宣告的 `waitMinutes` 不算忙碌，監督照樣用自己的時鐘，使用者 2026-10-07 定案），`silence`、`idle_with_work`、`unplanned_criteria`、`all_blocked` 不發，`overdue`、`executor_blocked`、`process_stalled`、`no_event_hour` 照發（使用者 2026-10-29 定案：GDB V32 監督被誤報叫醒 23 次）。

- `executor_blocked`：執行對話的指令發出 5 分鐘仍沒有結果、這段期間沒有任何指令跑完，程序清單裡也找不到它在跑，這只是可能卡住的線索。先核對原工具結果及上層授權；沒有明確拒絕不得推定需要本人處理。工具確實要求本人確認時才用 `observe` 記錄拒絕原文與受阻動作，集中交由原監督向使用者說明。
- `silence`：兩個對話、執行端子代理與在跑的測試程序全部靜止 15 分鐘。監督對執行端事件（送驗、提問、阻塞等；進度查核與派工檢查不算）的判定套用時間（`lastDecisionAt`：送出 reply／reject，或記下 observe）也算活動起點：15 分鐘從上述最後活動與 `lastDecisionAt` 取較晚者起算，事件等監督判定期間執行端是在等判定，不算靜止（2026-10-15 GDB 兩次送驗驗了 21、27 分鐘後退件，接收器重掛就立刻誤發 silence）。工具輸出或游標變動不算新訊息；子代理以它在 `CODEX_HOME/sessions` 的紀錄為準；測試程序是派工快照中非代理的在途包，以 evidence 檔（例如紀錄檔）的更新時間為準，透過資源帳本啟動、程序還活著的，即使不寫紀錄也算在動。
- `wait_changed`：已核對的等待因條件檔變動、既定期限到達或使用者在監督對話輸入而解除（見下節）。只因執行端重新開始工作而解除的等待不發這個原因。
- `overdue`：在途工作包扣掉電腦睡眠後的經過時間達 AI 時程基準 1.5 倍時叫醒一次，達 3 倍再叫醒一次，不論該包是否仍有產出或程序還在跑（Jay 2026-10-13）。同一包每一級最多通知一次，第一次查到就已過 3 倍時只叫醒一次。執行端重估寫入新基準後，只有重估把該級的叫醒時點（`startedAt` 加該倍數的基準分鐘）往後延到比先前叫醒過的都晚（範圍擴大或換新階段）才算新基準、重新起算那一級（去重鍵仍是 `overdue:<包>@<startedAt>/<分鐘>x<級數>`，舊 run 已叫醒的紀錄升級後照樣算數）；基準改小或只是重算數字不重叫（2026-10-15 IA 一包 3 倍叫醒後基準由 26 改成 19.5 分，4 分鐘後同級又叫醒一次）。叫醒時，其他在途、已達基準 1.2 倍的包一併交監督分析，這些包的 1.5 倍那一級記為已叫醒、之後不再各自叫醒；3 倍那一級照舊各自叫醒（Jay 2026-10-15；IA 同批基準相近的 4 包 7 分鐘內陸續到 1.5 倍，原本叫醒 3 次）。一併列出的包在事件的 `nearOverdue`：只列已達 1.2 倍、未滿 1.5 倍、這次把 1.5 倍記為已叫醒的包；已過 1.5 倍的包看 `pace`。處理方式見[單次事件處理](event-review.md)。子代理紀錄已顯示做完、只是派工快照沒更新的包不算落後，記為 `snapshot_stale`。
- `no_event_hour`：距離執行對話上一次真正事件（任何完成回合送出的 LONG_TASK_EVENT）已滿 1 小時，扣掉電腦睡眠；每段安靜期只問一次，新事件回來就重新計時；監督對執行端事件（送驗、提問、阻塞等）的判定套用時（送出 reply／reject 或記下 observe，`lastDecisionAt`）也重新計時：等判定的時間不算安靜；進度查核與派工檢查的判定不重新計時。用途是抓「預估時長報得過長，超時永遠不會觸發」的情況，所以執行端看起來仍在動也照樣觸發。處理方式見[單次事件處理](event-review.md)。
- `baseline_missing`：在途工作包沒有基準時長；同一包只通知一次，請執行端補上。
- `process_stalled`：在跑的測試程序 15 分鐘沒有產出，而且查不到它還活著。例如故障演練依設計等待租約時，程序還在就不算停住。只看測試、主機程序等非代理工作；`handle` 為 `main` 的主線包不算程序，它的活動取執行對話自己的實際工作（輪詢不算）與 evidence 修改時間，主線停住由 `idle_with_work` 處理（2026-10-16 GDB：主線一直在平台瀏覽器操作，只因新存檔點沒列進 evidence，13:20～20:18 誤報 6 次，4 次還讓執行端回頭補紀錄）。
- `resource_underused`：派工快照宣告的真實資源（主機排查名額、測試身分）還有空位，卻有依賴已全部完成、可立即開跑的包在等同一個資源；監督評估能否並行。可立即開跑＝就緒包須 `independent`、`safe`、依賴全部完成、排他資源沒被在途包占用；受阻包只算 kind 為 `resource_conflict` 的；且它用到的每個已宣告資源空位都夠它的 units。`resourceUnderused[].waiting` 只列這些包；依賴還沒完成或實際互斥的等待包不算。同一資源的可派包集合沒變就不再叫醒，包開始或結束只改變已用名額時不重叫（2026-10-15 IA 19 次叫醒中 15 次監督判 observe，因為舊去重以已用數與等待清單為準）。
- `parallel_test_review`：可辨識的完整閘門工具呼叫，或開頭以獨立一行 `# LONG_TASK_LONG_TEST` 明確標註的長測試呼叫，仍有程序開始證據或工具回傳持續執行線索時，按每次呼叫最多提示一次；多個同輪線索合併。若曾觀察到工具程式仍在跑、之後工具程式結束但底層測試是否結束無可靠證據，最多保留一次狀態未知的線索，監督查證後即結束；不得把自由文字中的 session 字樣當程序 ID。已明確完成或拒絕的不提示。監督查真實代理活動、未拆工作與資源，不把零代理、待決或長測試本身當違規；無法查證就是未知。快照與代理紀錄都可能過期，不以兩者一致就自動判滿席；代理紀錄或快照發生變化只是重新查證的線索。無法辨識的舊命令不代表沒有長測試，依其他事件持續查核；不同平台的工具回傳若無可靠在途識別也只可記未知。本線索不更動既有忙碌抑制、30 分鐘條件或整套測試規則；同一項使用者待決不妨礙核對其他已授權工作。
- `repeat`：綁定後同一條指令連續失敗 3 次。處理過一次進度查核後重新計數。
- `idle_with_work`：執行端與所有子代理都停了 5 分鐘（扣掉電腦睡眠；停頓從執行端最後活動或監督對它事件的判定套用時（`lastDecisionAt`）起算，取較晚者），派工快照卻還有未通過的驗收條件（FAIL／PENDING／INCONCLUSIVE）或就緒包。執行端只在輪詢背景程序或等待工具時也算停；真正下指令、改檔或思考都算活動。每段停頓通知一次，事件附 `idleWithWork:{idleMinutes,openCriteria,readyPackages}`。監督核對後用 reply 請執行端把能並行的派出去（依驗收條件分線、查核與測試交子代理、批次派工），或說明為何只能依序；剩下的都只差使用者核准或外部結果時用 observe；等使用者核准的附含 `dependsOn` 的 wait，之後才不再為同一批條文提醒。這類事件不是 silence，其餘 observe 不需 wait。
- `all_blocked`：派工快照沒有 ready、也沒有 inFlight，剩下的工作包全部在 blocked，執行端不忙且已閒置 5 分鐘（扣掉電腦睡眠；從這組受阻包出現與執行端開始閒置兩者較晚的時間起算）。同一組受阻包（每包的 id 與 kind）只通知一次，換一組才重新計時；這組出現後監督已對執行端事件提交過判定（`lastDecisionAt`），表示已在 `brief.allBlocked` 看過，就不通知；等使用者核准不擋這個提醒（使用者 2026-11-10：「不要因為等待我就停下來動作」；WEB 11/09 22:52 起 12 分鐘可派 0、進行中 0、受阻 14）。事件附 `allBlocked:{packages,minutes}`，處理見[單次事件處理](event-review.md)與[受阻只限四種](dispatch.md#受阻只限四種)。
- `unplanned_criteria`：未通過的驗收條件 30 分鐘沒有任何 ready／inFlight／blocked／returned 工作包用 `acceptanceIds` 標到它（扣掉電腦睡眠），而且執行端正閒置（同 `idle_with_work` 的判斷）；執行端在忙時不發（2026-10-29 由 10 分鐘、在忙也發改成這樣：排下一包常超過 10 分鐘，多半是誤報）。同一組條件只通知一次，事件附 `unplannedCriteria:{criteria,freeCapacity,minutes}`，freeCapacity 是快照驗證過的子代理席位減在途包數。監督用 reply 逐條點名要派的工作包；暫停中不發，等使用者核准時比照 `idle_with_work`（checked wait 已用 `dependsOn` 逐條寫明依賴才不發），暫停解除後重新計時。
- `doc_budget`：派工快照的 `docBudget`（文件時間預算＝開發實測分鐘 × 1.5，2026-10-15 定案；格式見[派工快照協定](dispatch.md#文件時間預算)）只算真正在寫文件的時間：有標 `"doc":true`（或 id 以 DOC 開頭）的文件包在途，且執行端或子代理 5 分鐘內有活動，兩次檢查相隔超過 5 分鐘的那段不算（使用者 2026-10-29 定案：V32 把等待也算進去，誤報用了 728 分鐘）。用掉一半時叫醒一次（`stage:"half"`），用完時再叫醒一次（`stage:"spent"`）；事件附 `docBudget:{stage,startedAt,devMinutes,budgetMinutes,usedMinutes,basis,estimate}`。同一份預算每一級只叫醒一次，`startedAt` 或 `minutes` 改變才算新預算；等使用者核准時不發。

事件附 `pace`（每個在途包的開始時間、扣掉睡眠後的經過分鐘、睡眠分鐘、基準分鐘、比值、是否已做完、程序是否還活著、執行端與監督各自算的基準及是否差超過一半、子代理已輸出 token、最後活動時間、本場各模型實測每秒輸出 token）、`executorBlocked`、`machineSlept`、`overdue`、`nearOverdue`、`baselineMissing`、`processStalled`、`resourceUnderused`、`failedCommands` 與各類最後活動時間（含監督最近一次判定套用的 `lastDecisionAt`）。

處理步驟要少：先 `supervise.cjs context RUN EVENT_ID` 一次取得事件、監看狀態、各包速度、執行端最後幾段話、派工現況與最近決策，不逐檔探查；需要時再讀相關原始證據。落後、重複或證據不足時用 `reply`，填 `progressCheck.evidence`、`finding`、`guidance`；guidance 是已授權範圍內的具體加速建議，例如拆包並行、只跑受影響測試、停止重試改換做法、先收回整合已完成成果、補基準或更新快照，原文須在 reply。進度正常時用 `observe`，附 reason、`progressCheck.evidence`、`finding`，不傳訊、不打斷執行者。不要重問已有授權或已提出的核准題。

背景程式在送出決策前重查：`silence`、`wait_changed` 事件遇到執行對話的新訊息即過期，記為 obsolete、不送舊指示；`overdue`、`baseline_missing`、`process_stalled`、`repeat` 等仍核對對應問題，不因新活動過期；STOP 一律優先。

AI 時程基準＝預估輸出 token ÷ 本場同模型實測每秒輸出 token（只算子代理回合內的時間，不算回合之間的等待），加上已量測的工具時間（完整測試、部署等）。`scripts/pace.cjs status RUN` 列出在途包與基準；`pace.cjs estimate RUN --model <模型> [--tokens N] [--tool-minutes M]` 產生快照用的基準。本場同模型已完成的子代理少於 3 個時，用技能內建的實測預設值。不用人類開發經驗估時；執行端寫進派工快照的基準，監督以同一公式重算覆核，差超過一半先請執行端說明依據。

`silence`、`wait_changed` 核對後只剩已核對、未變的等待時才用 `observe`，填非空 reason、`progressCheck.evidence`、`finding` 與下節 wait；其他原因的 `observe` 不需要 wait。背景保持接收新事件，不能因省 Token 停止 watcher。新的使用者答覆、條件檔變動或既定期限到達會解除靜默等待並再查核；監督自己結束回合不解除等待。執行端自己有新活動也會解除等待，但只記錄、不查核：背景程式在 run 的 `wait-releases.jsonl` 記一行，靜默計時從這次活動重新起算，落後、閒置、整點等其他時鐘照沒有等待時運作，結果、提問與阻塞仍由執行端的事件送達（2026-11-17 工區 E 查核 112、114 與 A WebRPA 16～18：監督交辦後執行端一開工就被叫回來查核，格式又要求附 wait，只能補一個一小時後到期的外部等待）。`wait_changed` 查核當下執行端正在工作（事件 `executorWorking` 為 true）時，`observe` 不必附 wait。一般 observe 不會永久取消進度查核。

### checked wait（已核對的等待）

`wait:{kind:"user_approval",conditions:[]}` 用於已提出且沒有其他可行工作的使用者核准；另填 `dependsOn:[{"id":"<未通過條文 ID>","pendingKey":"<待決帳 key>","reason":"<為何依賴>"}]`：每個 FAIL／PENDING／INCONCLUSIVE 條文都列到、對應的待決項仍未決、且沒有可派工作包，閒置與整點提醒才靜音。有條文不依賴它就不是「沒有其他可行工作」，改用 reply 交辦那些工作。外部結果用 `kind:"external_result"`，至少有可觀察條件檔 `conditions:[{path:"絕對路徑",sha256:"當下實際雜湊"}]` 或已有依據的 `resumeAt`。等待尚未出現的檔案時 sha256 填 null。只能列本 run 允許根目錄內的檔案；用具體結果或授權檔，勿列每次輪詢都改的 daemon-state。resumeAt 只承接原訂工作／業務期限，不自行設定新門檻。等待仍不是 PASS 或授權，STOP 優先。

### 延遲收件恢復

App 持有的 `run-watch.cjs` 遇 needs_reconcile 且有 saved inflight 時，以既有退避重啟只讀對帳；送達對帳時若目標對話正在跑回合（訊息排在回合後面），每 15 秒再查一次，等回合結束收進去為止，不判為無法確認、不重開監看。該 delivery 預設不再送第二次。唯一例外是能證明遺失：目標對話在本機有紀錄檔、目前沒在跑回合（閒置，或回合出錯後的 systemError）、送出後已有回合結束，或送出滿 5 分鐘仍沒有開始任何回合（閒置的對話收到訊息就會開新回合，2026-11-29 工區 E：App 不穩時送出的事件沒進到閒置的監督，監看每 50 秒重啟到 04:27），所有紀錄段落卻都沒有該送達標記（例如訊息排在進行中的回合後面，該回合被中斷而丟失）。這時重送一次並記入 `lostDeliveries`；重送後仍對不到，或缺任何一項證據，照舊停在 needs_reconcile。排隊中的答覆可能屬於比目前待決事件更早的事件（2026-11-25 工區 E），重啟時拿該答覆實際送出的內容核對。待決事件把已提交的裁決照送出前同樣整理一次再比，監督提議的句子會加上「監督提議、未經 Jay 決定：」，裁決引用的檔案不重新核對。已處理的事件讀處理紀錄裡同一份提交的裁決。事件既不在待決、也沒有同一份提交的處理紀錄時，才比已提交的原稿。相符才續接對帳或重送。沒有 inflight、STOP、stopped、accepted 不自動復活。外部操作只有排隊時仍不可聲稱模型已讀。恢復不代表整個 App 父程序可自行復活。

### 監看中斷

使用者 2026-10-29 定案：監看停住要在 10 分鐘內讓他知道（先前三次停擺都是幾小時後才被發現，合計空等約 18 小時）。

- 判定：只有成功讀到執行對話才算監看在運作。停在 needs_reconcile（送達無法確認、監看反覆重啟）也算沒在運作，從送出時間起算，不因每次重啟重新計時。連續讀不到（`daemon-state` 的 `appHealth.failingSince`，只記執行對話與監督對話的讀取或送出失敗，送往長技能執行錯誤紀錄對話、Veda 背景執行序等其他對話的失敗留在各自的紀錄）、程式反覆出錯、父程序 `run-watch.cjs` 與子程序 `native-watch.cjs` 都消失（`runtime-state.json` 與 `watcher.lock` 的 PID 都不在），都算沒在運作；只有父程序被結束、子程序還在讀取時不算，中斷時間從子程序最後一次寫狀態起算。
- 通知：滿 10 分鐘時，`watch-health.cjs`（父程序每分鐘、系統排程 `watch-guard.cjs` 每 3 分鐘各查一次）用「Jay的小秘書」推一則「【開發任務中止，需要開啟查看】…請打開監督對話『…』查看」，並在儀表板最上方標示；同一次中斷只推一則，恢復時再推一則「【已恢復，不用處理】」。推播失敗重試一次，仍失敗就寫在儀表板。App 還收得到訊息時，監督對話另外收到一則 `LONG_TASK_WATCH_ALERT`；恢復後收到 `LONG_TASK_WATCH_RECOVERED`，用一句話結束回合即可。
- 推播設定：Telegram bot 金鑰在鑰匙圈，收件對象在 `~/.config/long-task-supervisor/notify.json`（`notify.cjs status` 檢查、`notify.cjs configure` 設定，只改 `telegram` 一段，其他欄位照原樣保留）；兩者都不寫進 run 或技能 repo。訊息不放按鈕。推播給使用者本人不算對外發送：任務禁令或 `LONG_TASK_NOTIFY_DISABLE` 都不關閉正式 run 的推播，這個開關只在測試用暫存目錄有效（2026-11-06～08 GDB 監看以 `LONG_TASK_NOTIFY_DISABLE=1` 啟動，6 則題目推播都沒送出）。使用者層的開關也放在 `notify.json`，升版不會覆蓋：`questionPush`（題目推播，預設關，使用者 2026-11-23）；`stallNotifyThread`（停住通知送到的 Veda 背景執行序 thread id，沒有設定時停住通知改用小秘書推播）。只有 `questionPush` 能關題目推播；監看中斷與恢復推播一律照送。
  技能錯誤登記送到的對話也設在 `notify.json`，欄位是 `skillIssueThread`（長技能執行錯誤紀錄對話的 thread id，見[技能錯誤登記](#技能錯誤登記)），沒有設定時改用小秘書推播 Jay。
- 重開：子程序 `native-watch.cjs` 掛掉由父程序自動重開；父程序被 App 結束時子程序照常監看。父程序消失時，系統排程無法從 App 外重開它（2026-10-29 實測：App 只接受它自己啟動的程式連線），所以子程序也停了才推播；監督每個回合第一步跑啟動指令重掛，子程序還在就由新父程序接管。
- **監督每個回合結束前**跑 `supervise.cjs status RUN`：`active` 為 true 才能宣稱監看啟動；`readVerified` 只代表先前讀取成功，要搭配 `readVerifiedAt`、`lastReadAt` 及實際讀取判斷目前連線。`watch.orphaned` 為 true 表示父程序已被結束、子程序仍在監看：跑 `watch.remountCommand`（就是上方啟動指令）接管，不另開第二組。若 `active` 或 `parentAlive` 任一為 `null`，優先視為狀態不明：監督先核對 PID、父子程序、鎖、心跳及收件，不宣稱已停止或已連線，不另行手動重掛；其他已授權工作繼續。重掛一律用上方啟動指令，由程式核對舊父程序、子程序與 STOP／accepted／stopped。新 run 剛初始化、尚無 ready 或監看紀錄時，先確認確實尚未啟動且沒有舊程序或鎖，再依啟動步驟首次啟動，不等待只能由監看產生的 ready 檔。父程序還在但 `appHealth` 顯示讀不到，依 `lastError` 處理（例如執行對話被封存或刪除就登記待決帳），不另開第二組監看。

## 技能錯誤登記

技能錯誤或程式缺陷讓任務卡住時，監督排除後登記，背景監看會送到「長技能執行錯誤紀錄對話」，作為之後更新技能的依據。使用者 2026-12-19 原話「未來監督技能執行過程中，有發生技能錯誤或程式缺陷阻滯，排除後要到這對話紀錄。作為日後更新長任務監督技能的依據」。同一天使用者也選定，結案檢討給技能的改版建議走同一個入口，標成改版建議。

- 監督用 `supervise.cjs skill-issue RUN INPUT.json` 登記，只有監督對話能登記。是不是技能錯誤，以及現象、影響、根因與排除方式，由監督判斷後寫進輸入。輸入每一筆缺的欄位與不認得的欄位，程式會在同一則拒收訊息一次列出。
- 技能錯誤寫在 `errors`，每筆有 `key`（同一問題重送沿用同一個）、`occurredAt`（發生時間）、`symptom`（現象）、`stalledMinutes`（卡住幾分鐘）、`skillFiles`（相關技能檔或指令）、`impact`（影響）、`rootCause`（根因）、`fix`（排除方式）、`fixedAt`（排除時間）與 `evidence`（`[{path,sha256}]`）。背景監看事故造成的另加 `incidents`（事故 id 陣列）。時間寫含時區的 ISO 時間。缺任何一欄、時間晚於現在、排除早於發生、卡住分鐘數超過發生到排除的時間、證據不在允許根目錄或雜湊不符，程式都會拒收並寫出是哪一欄。對話紀錄等不在允許根目錄的原生檔，先複製一份到 run 目錄再當證據。
- 改版建議寫在 `suggestions`，每筆有知識回收的 `key`、`criterionId`（條文）、`evidence`、`suggestion`（改版建議內容）與 `review`（run 內的結案檢討路徑）。key 要是 `knowledge-recovery.cjs status RUN` 列出的項目（列管中的也可以），或回執帳裡已有的項目。
- 長技能執行錯誤紀錄對話只收技能本身的問題。知識回收分類為純專案技術問題的項目不送出，改在輸入的 `recoveries` 寫 `[{"key":"知識回收 key","reason":"為什麼不是技能問題"}]`，只留在登記帳。同一項已登記改版建議，就不能再記成純專案技術問題，要改判就登記那筆改版建議的新版，寫明撤回與理由。
- 程式自動附上登記時已安裝的技能版本、任務名稱、監督對話連結 `codex://threads/<監督對話 id>`、run 路徑與登記時間。技能檔沒有版本號，版本用量測記錄任務版本的同一個實裝檔指紋，另附安裝位置。同一個 key 內容相同只記一筆，證據或相關技能檔換了順序、時間換了時區寫法都算相同，登記帳照監督寫的原文存。內容改了記成下一版，舊版留在修改紀錄，新版另外送一次，訊息寫明取代哪一版、改了哪些欄位。
- 背景監看的整合線每輪把還沒有回執的登記送到 `notify.json` 的 `skillIssueThread`。訊息第一行是送達標記，接著寫種類（技能錯誤或改版建議）、全部欄位、版本、任務名稱、監督對話連結、run 路徑與證據路徑，收件對話不必翻別處就能核對。送出前先記下送出時間，讀回看到標記才記回執。送出後沒讀回時，照[延遲收件恢復](#延遲收件恢復)的條件證明遺失才重送，送達不明不盲重送，之後每次證明遺失都會再送。收件對話在本機沒有對話紀錄檔，或這一輪讀不到收件對話時，背景監看證明不了遺失，不會自動重送。推播與 `status` 用背景監看這一輪核對遺失的結果寫明原因，請監督核對 `notify.json` 的 `skillIssueThread`，改成正確的對話後下一輪就送。讀不到可能只是一時的，之後某一輪讀得到時，`status` 就不再列這項提醒。
- 沒設定 `skillIssueThread`、送出失敗或證明遺失，而且同一輪讀回也沒看到時，用小秘書推播 Jay 一次，每筆寫明最後的原因與背景監看接下來怎麼做。之後每輪照上一點讀回，證明遺失才重送，沒設定的設定後下一輪就送，收到才記回執。任務停止或結案時還有登記沒收到回執，背景監看結束前再推播 Jay 一次，請他把內容轉到該對話，因為之後沒有背景監看會再送。任務停止或結案後才登記的，登記時當場推播 Jay 一次。推播沒送出時，任務進行中或結束後 `status` 的 `skillIssues` 都會寫明幾筆沒送出，監督回覆 Jay 時一併說明。
- 背景監看事故恢復後，`status`、`brief` 與 `context` 的 `skillIssues` 會列出還沒歸類的事故，提醒監督判斷是不是技能問題。是就登記技能錯誤，在 `incidents` 連到事故 id。不是就在輸入的 `incidents` 寫 `[{"id":"事故 id","reason":"為什麼不是技能問題"}]`。還沒送達的登記也列在 `skillIssues`，每筆附送出與讀回失敗的原因與時間（`sendError`、`readError`、`readErrorAt`）。
- 新案送正式 accept 前，用 `closing`（`{"stalled":true 或 false,"keys":[這次登記的技能錯誤 key]}`）登記結案聲明，寫明這次有沒有技能錯誤卡住，有就列全部登記的 key。程式在 accept 核對四件事，結案聲明與現有登記一致、每筆登記都有回執、每件恢復過的監看事故都已歸類、每項已採認或這次結案會採認的知識回收都已登記改版建議或在 `recoveries` 記了理由。缺一項就不能結案，訊息寫出缺什麼。結案後背景監看就停了，所以改版建議也要在送結案裁決前登記並等到回執。儀表板的「技能錯誤登記」一段列出每筆登記、送達情形與結案聲明。舊案照樣登記與送件，結案時不做這四項核對。
- Claude Code 版還沒有這個機制，差異記在 Claude Code 技能的待對齊清單（使用者 2026-12-19「先以codex版本符合設計為主，Claude code版本先不改，登記差異」）。

## 原契約、使用者修訂與舊 run 接入

鎖定來源完成正式版本歸檔後，只有內容雜湊完全相同時可用 `supervise.cjs relocate-sources RUN INPUT.json` 登記精確搬移。輸入逐項綁定原絕對路徑、歸檔後絕對路徑與原 SHA-256；歸檔檔案必須位於 run 的允許根目錄。這只處理檔案搬移，不改契約內容、驗收條文或授權；不得用同名搜尋、未綁定候選或不同雜湊代替原來源。

開案後要用到允許根目錄以外的工作資料夾時，由監督對話用 `supervise.cjs add-root RUN INPUT.json` 登記，輸入為 `{"path":"/絕對路徑","purpose":"這個資料夾要做什麼","quote":"使用者原話","source":{"path":"/允許根目錄內的原文快照","sha256":"…"}}`。程式先核對呼叫者是原監督對話、用途有寫、路徑是已存在資料夾的絕對路徑，再依真實路徑判斷。主線與每條分線都已涵蓋的路徑不必登記。任務先前已登記（在主線的允許根目錄內，或 `allowed-roots.jsonl` 已有紀錄）但還有分線沒寫到時，add-root 把那個根目錄補寫到缺的線，回報 `completed:true` 與補上的線，不必再附原話，也不新增紀錄。路徑經過符號連結時退回並列出真實位置，確認後改用真實路徑重送。資料夾的 `.git` 借用某個 Git 庫、那個庫卻沒有登記它是 worktree 時一律拒收。真實路徑在已授權 repo 的 linked worktree 裡（列在該 repo 的 worktree 清單，Git 共用目錄相同）時，監督判定既有授權涵蓋，`route` 記 `same-repo`，`quote` 與 `source` 可省略。其他資料夾（別的 repo、非 Git 資料夾）要附使用者原話，`route` 記 `user`，核對方式和待決答覆相同。`quote` 要是本回合收到的使用者原話。原話若不是本回合收到的，另附 `source` 原文快照，兩者都沒有就交使用者決定。登記時程式在任務 run 的 `allowed-roots.jsonl` 留一筆紀錄，含路徑、真實路徑、repo、用途、授權路線、原話與其位置雜湊或原件雜湊、登記者與時間，並把真實路徑加進主線與每條分線的 `allowedRoots`，`status` 的 `addedRoots` 列出全部紀錄。程式先讀齊各線的設定才動手，有一份讀不到或內容不完整就整筆退回，不寫任何檔案，修好那份設定後重送。紀錄先寫，再逐線寫入，寫到一半失敗時訊息會列出已寫入的線，排除原因後用同一份輸入重跑 add-root 補完。開分線、add-root、attach-dispatch、attach-acceptance 與修約改各線設定時用同一把鎖，不會蓋掉彼此剛寫的內容。背景監看不必重啟，下一輪就讀到新的允許根目錄。用途目前只記錄供審查，程式不依用途限制資料夾的使用。任務已停止或已驗收時不能登記。

先讀 [授權承接](authorization.md)，核對真實使用者原文。`supervise.cjs effective-contract RUN` 輸出原契約加已核准修訂的有效範圍、排除項、授權更新及 contractStateSha256。監督、執行、派工查核和最後接受都讀同一有效範圍。

用 `supervise.cjs amend RUN INPUT.json` 登記修訂（STOP/accepted/stopped 不改）。使用者的修訂或授權一收到就登記，不等下一個事件，也不停監看（2026-11-09 WEB 監督為登記停掉監看，6 秒後撞到用量上限，監看停了 1 小時 47 分）：監看在跑時，amend 把輸入寫成 `RUN/amend-request.json` 交給監看，監看在沒有待裁決事件（pending）、沒有未確認送達（inflight）、執行端派工寫入未進行中的安全點代為登記，結果寫在 `RUN/amend-results/`；amend 最多等 90 秒，拿到結果就照常回傳（附 `recordedBy:"watcher"`），登記失敗就回錯誤原文。當下有 pending 或 inflight、或 90 秒內沒登記完，amend 回 `queued:true`；之後監看登記完會在監督對話送 `LONG_TASK_AMEND_RECORDED`（失敗送 `LONG_TASK_AMEND_FAILED` 附錯誤原文），收到成功再把授權交給執行主線。有 pending 時照常先完成它的決策，監看處理完就會登記。上一筆請求還沒登記完時 amend 會拒絕，等通知後再跑。沒有活的監看時（例如換 run 的安全停點），amend 直接登記。INPUT 含 id、原 contractSha256、authority:{role:"user",quote:"逐字原話",locator:"原對話訊息／文件位置",at:"來源時間（含日期、時間與時區的 ISO，例如 2026-11-10T08:48:00+08:00，不晚於現在）",source:{path:"允許根目錄內的原文快照",sha256:"實算雜湊"}}、changes:[{id:"原條文ID",action:"exclude/replace/restore"}]。replace 另填完整 requirement、verify；授權更新用 action:"authorization"、固定 id、scope、instruction。這筆修訂回答了待決帳的哪幾項，就加 `pendingKeys:["待決 key",…]`，修訂寫入後程式以這筆修訂的 id 結掉它們（見[待決帳](#待決帳)），不另跑 `pending` 的 `answer`。代理提案不能冒填 role:user，來源檔須含原話，語意與操作範圍由監督實際查原對話核實。工具只檢查來源完整性，不能證明任意檔案作者真是使用者。

修訂另存不可改寫的 contract-amendments.jsonl，保留原 contract.json；遺失、變動、衝突皆先對帳，不清檔重置。接受決策必須帶當前 contractStateSha256，結果只對有效條文逐條 PASS；排除項明列 EXCLUDED 及核准來源，不能偽填 PASS。

**換 run 續接同一任務**（Claude 長任務搬到 Codex、換監督或執行對話）：`input.json` 不填 `contract`，改填 `inheritFrom:"<舊 run 絕對路徑>"`。`init` 原樣複製舊 run 的 `contract.json`、`contract-amendments.jsonl`、`source-relocations.json` 與 `pending-decisions.json`，逐項重算原契約來源與每筆修訂的使用者原文快照；任一份遺失、變動或不在 `allowedRoots` 內，一次列出全部並拒絕建立。舊 run 的監看（Codex 是 `run-watch.cjs` 父程序與其 `native-watch.cjs`，兩個都要停）、派工寫入或契約更新仍在跑也拒絕。建立後新 run 的 contractStateSha256 與舊 run 相同，`authorization` 附 `inheritedFrom`。不要拿 `effective-contract` 的輸出重寫新契約：修訂的原話、定位與雜湊會消失，新 run 登記第一筆修訂後，寫進契約的授權更新也會被蓋掉，所以 init 拒收帶 `authorizationUpdates`、`excluded` 或 `contractStateSha256` 的契約。舊 run 原地保留，不改不刪。

`inheritFrom` 只帶走已登記的修訂。init 之後、掛監看之前就是安全停點，依序：① 核對舊監督的決策帳與舊 run 目錄，舊版技能只存成檔案、沒登記的使用者授權，逐份回原對話核對原話後，在新 run 用 `amend`（action:"authorization"）補登，來源指向舊 run 的原文快照；② 本次換 run 的使用者原話同樣登記；①②解決了承接來的待決項時，在那份 amend 帶 `pendingKeys` 一併結案；③ 承接來的待決帳若有項目已被舊 run 登記過的修訂解決，用 `pending` 的 `answer` 附那筆 `amendmentId` 結案；④ 再 `attach-acceptance`、掛監看、把 run 路徑交給執行者，並要求執行者先讀 `supervise.cjs authorization RUN` 同步授權表。

舊 run 的結果帳用 `supervise.cjs attach-acceptance RUN ACCEPTANCE.json` 接入。原執行者準備目前實際候選與逐條狀態，涵蓋有效條文及 EXCLUDED 項；未測 PENDING，已跑但不足判定 INCONCLUSIVE，缺口 FAIL／BLOCKED，不能憑執行次數補成 PASS。工具保存結果歷史、保留既有派工快照與條文，最後才標記 acceptance 已接入。若已有歷史不得清空或覆蓋舊實測。

接入後原監督與執行者都讀回有效契約、摘要與新規則，再以原游標、pending、receipt 續接唯一 watcher；安裝檔案一致不代表現役已切換。不得由另一對話直接改 live run，也不自動清除 STOP。


時鐘叫醒不改驗收門檻、不減少工作範圍；時鐘不是人工驗收。指令成功清除該指令失敗計數，只有未被成功打斷的三次失敗才算 repeat。

## 指令期限、權限模式、排程、登入、限速、儀表板與暫停

以下都由背景程式不呼叫模型地查核，有問題才產生 `progress_review`；處理方式見 event-review。

- `instruction_overdue`：監督送出 reply／reject 後開始計時，期限是 decision 的 `instruction.deadlineMinutes`，沒填則 30 分鐘，扣掉電腦睡眠。instruction 有 `done`（格式見 formats）時，done 列的動作要在送出之後全部做到才結案；沒有 done 時，期限內只要有執行端的真正事件，或派工快照的 `updatedAt` 晚於送出時間，就算有動靜。逾時發第一次（`misses=1`），再過一個期限發第二次（`misses=2`），之後不再追這則。只差使用者核准期間不發逾時通知，但有動靜照樣結案，核准等待解除後不會把已完成的指示誤報為逾時。
- 即時測試通知：區段表 `liveTests` 約好的時段（`supervise.cjs live-test RUN <檔>` 登記，檔案 `{"segment":"S1","id":"B7-login","at":"<含時區的 ISO 時間>","quote":"Jay 約時段的原話"}`），開始前 30 分鐘（使用者 2026-12-04 選 2A）由整合線的背景程式通知 Jay，同一個約定只送一次，紀錄在 `RUN/live-test-notices.jsonl`。Codex 送 Veda 背景執行序，Claude Code 用小秘書推播，都和停住通知走同一個通道。
- `permission_review`／`permission_changed`：從執行對話紀錄的 `turn_context` 與 `thread_settings_applied` 讀權限模式，從工具輸出掃描帶理由或拒絕通知的候選紀錄，文字本身可能只是引用，必須由監督查原始工具回應及上下文才可判定實際拒絕。僅有模式不產生 `permission_review`，候選紀錄依工具呼叫去重並保留原文來源；同一工作的新呼叫可能另觸發查證，但同一已列待決無新事實時不重問使用者。設定變更不證明平台已允許操作，依[授權承接](authorization.md#平台自動審查擋下操作時)核對。開工時讀 `brief.executorPermission`，`fullAccess` 為 false 時依 SKILL「開工三件事」請使用者切換一次。
- `automation_found`：啟動時及每 30 分鐘讀 `CODEX_HOME/automations/*/automation.toml`，找出 ACTIVE 且 `target_thread_id` 或 prompt 指向監督／執行對話的排程；同一排程同一版本只通知一次。
- `login_expired`：`RUN/login-sites.json`（init 依 `loginSites` 寫入）列出本任務會用到的每個登入，格式 `{"sites":[…]}`，每筆是下列其一。網站：`{"name":"網站名","url":"https://…","loggedOutPattern":"登出時網址或標題會出現的正規式"}`，用 chrome-relay 在使用者已登入的 Chrome 另開背景分頁，讀落點網址與標題後只關閉該分頁。非瀏覽器的登入或權限（CLI／API token、ssh、MCP 授權、測試身分、chrome-relay 連線等）：`{"name":"名稱","check":"唯讀檢查指令"}`，在系統暫存目錄以 `/bin/sh -c` 執行，60 秒逾時，輸出一律丟棄、不寫進 run 目錄；結束碼 0＝有效、1＝已失效，其他（126／127 找不到指令、當掉、名稱打錯被攔下）或逾時＝檢查本身出錯（`error`），不當成登出。指令只有在確定是認證失效時才 exit 1；連不到主機、網路逾時、服務沒回應等回其他非 0 碼（判 `error`），否則會把連線問題誤報成要使用者重登（2026-10-15 GDB 的 ssh 檢查以結束碼 255 一律判失效，直連主機被擋、網路逾時也是 255，被誤判 `logged_out`）。指令只讀狀態：不呼叫模型、不開登入視窗、不寫資料，也不把 token 寫在指令裡；用不會被管線吃掉錯誤的寫法，例如 `out=$(CLAUDE_CONFIG_DIR=$HOME/.gateway-uat-clients/uat2 claude mcp get gateway) || exit 3; case "$out" in *Connected*) exit 0;; *) exit 1;; esac`（2026-10-13 GDB 的 uat2／uat3 以 `claude mcp get` 判斷已驗證）；ssh 以輸出分辨，例如 `out=$(ssh -o BatchMode=yes -o ConnectTimeout=10 user@host true 2>&1) && exit 0; case "$out" in *"Permission denied"*) exit 1;; *) exit 3;; esac`（只有金鑰或帳號被拒才判失效，連不到主機、逾時等其他非 0 回 3）。Codex MCP 的 OAuth 是否仍有效目前沒有唯讀檢查指令（`codex mcp list` 只顯示 `Auth: OAuth`，代表權杖存在、不代表有效），是已知缺口，不寫成 check、也不宣稱有在看。兩種都可加 `login`（失效時怎麼恢復，給執行端或使用者看）。開工預檢與清單有變動後跑 `node <installed-skill>/scripts/login-check.cjs DIR`（init 前 DIR 是準備目錄，之後是 RUN）：不受每小時限制、立刻全部實測，印出 `needsAction`；目錄或清單不存在、格式不對時印原因並以 2 結束。它逐筆依序檢查（網站每筆最久約 2.5 分鐘，指令每筆最多 60 秒），登入多時加長指令逾時或放背景跑。背景程式每小時再全部實測一次，結果寫入 `RUN/login-status.json`；同一個登入每進入一種失效狀態（`logged_out` 或 `error`）通知一次，狀態換了再通知，恢復有效後重新計算。執行端以 `question` 交來新的登入時，監督補進這個檔並跑一次 `login-check.cjs RUN`。檢查只偵測、通知，不會自動續期登入。平台自己帳號的錯誤（例如執行對話回合的 401 OAuth 過期）屬 `platform_error`，不列在這裡。
- 限速換模型依[模型路由](model-routing.md)。監看從 OpenCodex usage.jsonl 與對話自己的 rollout 核對拒絕、週額度、恢復和模型輸出；重啟後依各角色保留的狀態自動續接。
- `platform_error`（平台錯誤回合，2026-10-14 定案）：執行對話的回合被平台錯誤中斷時，rollout 的 `task_complete` 帶 `error:{message,codex_error_info}`，App 把對話標成 `systemError`、回合 `failed`，不算完成回合，所以不會成為事件（2026-09-23～10-14 全機 65 筆：串流中斷或伺服器過載 17、429 重試用完 13、用量上限 9、opencodex 路由錯誤 6、連線失敗 7、全部 OAuth 帳號限速 5、提供者停用 3、API 額度上限 3、內容政策 2；用量上限 9 筆都寫明恢復時間「try again at …」）。錯誤一出現就發一次 `platform_error`（使用者 2026-11-08：停下一律立刻交監督；回合結束後幾秒內由 rollout 察覺），附 `platformError:{who,since,kind,status,text}`，kind 是 `codex_error_info`。限速類（kind 含 `usage_limit` 或 `rate_limit`、HTTP 429，或原文含 rate limit）仍等 2 分鐘（扣掉電腦睡眠）執行對話自己的紀錄沒有新的工作才發，因為限速換模型或排隊訊息常在監看迴圈內讓它恢復，恢復了就結案、不叫醒。是否恢復只看執行對話紀錄裡錯誤之後的工作，解除暫停不算恢復；錯誤未恢復前 brief 的 `platformError` 與儀表板「平台錯誤」一直附原文。同一筆錯誤只通知一次，只差使用者核准（checked wait 的 kind 為 user_approval）期間不發。子代理的非限速平台錯誤由執行對話自己重派，子代理限速照上一條換模型。
- `監督儀表板.md`：每分鐘更新一次，包括監看狀態、執行對話權限、限速換模型、平台錯誤、等待中的指示、逐條驗收、在途工作與剩餘時間。剩餘時間依「沒有量測就不填估計值」：只用派工快照裡剩餘工作包的 AI 時程基準並註明依據——剩下的都是在途包且都有未超過的基準時，取各包「基準減已跑時間」最晚的一包；還有就緒或受阻包（尚無基準）、在途包沒填基準或已超過基準時，顯示「未估」並列出這些包；不以每小時通過條數換算剩餘條數（多數條目要等部署後一起通過，2026-10-15 GDB 因此顯示 19.7 小時，嚴重高估）。V4 案的逐條驗收、brief 各區段的通過條文、等使用者核准時閒置與整點提醒的靜音判斷，以及知識回收，都用同一個算法判斷條文是否通過。條文要有已套用、沒被撤回或取代的監督裁決才算通過，執行端自報的 PASS 在裁決套用前仍算未通過。舊案照派工快照。收到 idle_with_work 或 all_blocked 時核對等待是否涵蓋每條受阻驗收，也用這個算法。背景監看結束時會再寫一次儀表板，頁面標明背景監看已停止，內容停在結束時。這一頁之後不再更新，所以只寫實際時刻，不寫幾分鐘前，用 STOP 停止時仍列著的待回應指示註明監看已停止、期限不再追蹤。驗收通過結案的頁面另加一行結案說明，不再列等執行端回應的指示，兩平台寫法相同。新舊案相同。監看被訊號直接終止時不會補寫這一次。
- 暫停：`supervise.cjs pause RUN "<使用者原話>"` 寫入 `PAUSED.json`。暫停期間不送時鐘與派工事件，執行對話交回的真正事件照常處理；`supervise.cjs resume RUN "<使用者原話>"` 解除暫停並重新起算各時鐘。resume 在寫完暫停紀錄、清掉 PAUSED.json 前中斷時，可以再執行一次，同一次暫停只留一筆紀錄。pause 與 stop 都要附使用者原話，程式在監督對話紀錄中核對這句話是本回合收到的（使用者輸入或別的對話轉來）；壓縮後重現的舊訊息會被拒絕。resume 的原話另外要切在原話的開頭、結尾、標點或空白處（空白與換行不計），從字中間截的拒收，例如「先不要恢復」截不出「恢復」。pause 與 stop 只核對是本回合收到，不查切點。
- 本機容量：`~/.config/long-task-supervisor/capacity.json`（本機檔、不同步，數值由使用者決定）可設 `totalAgents`（全機受監督任務合計在途與已預留子代理上限）、`stagger:{batch,seconds}`（錯開啟動）、`heavySlots`／`heavyLongMax`／`heavyWaitMinutes`（重型工作名額，執行端 `test-run.py` 讀取；排隊超過 heavyWaitMinutes、預設 30 分鐘就照跑並註明）；缺檔或缺鍵就不合計、不錯開、不排隊。目前這台機器只設重型工作名額，子代理不合計、不錯開（使用者 2026-11-25：「重型工作已經鎖定的話其他子代理就是全面放寬」）。設了 `totalAgents` 時，reserve 從核對名額到寫入預留，會持有同一個資料夾的 `capacity.lock`，兩個任務同時預留也不會超過全機上限。鎖最多等 15 秒，持有的程序已結束就直接接手。launch 不新增席位，不拿這把鎖。沒設 `totalAgents` 時也不拿這把鎖。`machine.cjs status` 列出目前設定與各 run 在途數，有預留時另列各 run 的 reserved 與合計 agentsReserved；每輪測試的耗時與排隊記在同目錄 `samples/heavy-<月>.jsonl`。監看與守衛日誌超過 5MB 輪替、只留前一份。新增的高頻可重建檔（名額、日誌）放本機這個目錄，不放同步資料夾或 /tmp、不留兩份；狀態檔與證據留在原位（使用者 2026-11-16 定案）。
- 不監看整機資源（使用者 2026-11-18 定案：「技能裡面要監看資源這件事情完全拔掉，監督任務就是專注目標任務達成，系統的事情不要管」）：背景程式不取樣機器速度、swap、記憶體、開機天數或磁碟空間，不推播磁碟通知，brief 不帶機器狀態，電腦睡眠只從計時扣除、不叫醒監督。監督不盤點整台電腦、不提清理方案、不自訂空間或負載門檻，也不要求執行端加這類門檻，不因此停工、減派或延後派工。某一步真的因環境失敗（例如寫檔回報空間不足）時照一般失敗處理：回報寫明是哪一步、錯誤原文與已做到哪裡，不延伸成整機盤點。使用者定的固定名額（合計上限、錯開啟動、重型名額）與任務自己啟動的資源回收不屬於監看，照舊執行。（2026-11-18：v1.8.0 的磁碟提醒讓每個監督各自回報一次；其中一個監督自訂「低於 3GiB 先停住」的門檻擋下一個步驟，並四次送出清理表單。）
- 保持載入：App 可能卸載閒置約 3 小時的對話並終止它啟動的程序（2026-10-12 量到；2026-11-14 實測 14 個對話閒置超過 8 小時仍未被卸載，不是每次都發生，保持載入照做）；App 在記憶體壓力下是否也會暫停 Codex 對話，目前未量測。監看必須在監督對話自己的工作階段啟動；監督連續閒置 150 分鐘（`CODEX_KEEPALIVE_MS`）時，監看送一則 `LONG_TASK_KEEPALIVE` 短訊讓監督對話保持載入，每段閒置一則。待監督決策的期間也沿用同一個 150 分鐘計時，不因 pending 分支跳過；仍在進行的監督回合不打斷，使用者暫停期間不喚醒。保持載入和喚醒備援分開：這則短訊是讓對話不被卸載；事件送達 45 秒的補喚醒跟監看同在這個工作階段，對話被卸載或暫停時一起停，只在對話保持載入時有效，所以不能當作對抗卸載的手段。
- 等監督裁決：執行端回報即使標成 `progress` 或 `waiting`，內容在等監督裁決、決定或回覆時，改當 `question` 立即交給監督。另外，等使用者核准的 checked wait（kind 為 user_approval）只有在 `dependsOn` 逐條寫明每個未通過條文依賴哪個仍未決的待決 key、且派工快照沒有可派工作包時，才不發 `no_event_hour` 和 `idle_with_work`；沒寫或沒寫全就照發（使用者 2026-11-13：「等我回覆期間，跟這沒關係的工作應該要求執行主線繼續做，而不是整個停下來等我」；A WebRPA 11/07～11/12 等他回覆時整條線停了 7.2 小時）。沒有驗收逐條表的舊 run 無從對照，照舊不發。
- 線上狀態：使用者 10 分鐘內在監督對話打過字，context 的 `brief.user.online` 為 true。brief 另附 `pendingDecisions`（完整待決帳，見[待決帳](#待決帳)）、`eventQueue`（排隊的執行對話事件）與 `decisionError`（目前事件上一版決策檔沒通過檢查的原因）。
