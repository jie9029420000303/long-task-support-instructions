# Claude Desktop Code 監督啟動與事件協定

監督先保存已定案對話、規格與附件的原文快照，建立 `contract`：`goal`、`authorization`、`criteria:[{id,requirement,source,verify}]`、`sources:[{path,sha256}]`。本次 `executorPrompt` 是可直接在**另一個 Claude Desktop Code 對話**送出的完整指示，首行帶 `LONG_TASK_BIND:<uuid>`；不能從背景 CLI 建立執行主線。若桌面原生工具可建立對話就用它，否則交付 prompt 檔及桌面操作入口，讓使用者在新桌面對話送出。監督必須用桌面對話清單／搜尋核對顯示中的 `local_...` ID，並在本機 transcript 看到同一標記的 `user` 訊息及 `entrypoint=claude-desktop`；`claude --resume` 或 CLI 清單不構成桌面可見證據。

`input.json` 需要 `projectRoot`、`allowedRoots`、監督工具環境的 `supervisorId`、監督桌面對話 `supervisorDesktopId`、桌面執行的 transcript `executorId`、桌面對話 `executorDesktopId`、`executorMarker`、`executorPrompt`、`loginSites`、`deploy`、`contract`（同一任務從舊 run 續接時不填 `contract`，改填 `inheritFrom`，見[換 run 續接同一任務](#換-run-續接同一任務)）。Claude `auto` 模式可能用臨時工具子 session；`init` 解析可見原監督對話。執行對話與監督對話必須不同，來源及工作區須逐項核對。

`loginSites` 必填：SKILL 啟動第 1 步在準備目錄預檢過的同一份清單（格式見下方 `login_expired`），init 檢查格式後寫成 `RUN/login-sites.json`，格式不對就一次列出問題、不建 run 目錄；本任務不用任何登入時填 `[]`。續接舊 run 也要重新預檢並填這一欄，登入清單不隨 `inheritFrom` 帶過來。

`priorArt` 新開的 run 必填（使用者 2026-11-28，開案研究見 SKILL「開案五項與環境」；續接舊 run 沿用第一個 run 的開案研究，可省略）。研究、元件選型、監督判斷與 Jay 確認的必要欄位見[開案追問](intake.md)。開案另登記 `documented`、`researchAgent`、`environment` 及 `references`（每項寫 url、license、maintenance 與 fit，沒有可用參考則寫 notFound），並附反證專家摘要 `countercheck:{record,verifiedPremises,nextPremise}`。

`intake` 新開的 run 必填（使用者 2026-12-02 選 11A；續接舊 run 可省略）：開案追問的決策樹，格式與檢查見[開案追問](intake.md#寫進-init)。有分支沒定、樹根不是用 Jay 的原文或回答定，或沒有 Jay 確認理解一致的原話，init 就拒絕，通過後寫成 `RUN/intake.json`。

`deploy` 必填（使用者 2026-12-03 選 7A′）：照環境表寫主線部署到測試環境時下的指令 `commands`（寫指令開頭即可，例如 `["ssh staging-host ./deploy.sh"]`。每通過一次部署前檢查只放行一次部署，一次部署要打好幾個指令時，只登記真正啟動部署的那一個）、一次部署大約幾分鐘 `minutes`、部署的提交所在的 git repo 絕對路徑 `repo`；沒有部署驗證的任務寫 `null`。init 寫成 `RUN/deploy.json`。登記了部署時，區段表每個還沒通過的區段都要有短測依賴圖 `smoke`（見 acceptance「候選版與定版」第 2 點），否則 init、segments 與 deploy 都拒收。續接舊 run 沒填時沿用舊 run 的登記，舊 run 沒有就要填；v1.29.0 前開的 run 沒有這個檔，寫下一份區段表之前（`supervise.cjs segments`，開新的線也會寫區段表）要先用 `supervise.cjs deploy RUN <檔>` 登記，程式拒收沒登記的（使用者 2026-12-04 選 3A）。第一次登記時，程式把尚未通過且已開工的區段記進 `inProgress`。開工證據包括區段自己的在途工作包、已收件工作包或已開的區段專線。這些區段照舊做完，部署前檢查仍須登記，每筆只放行一次。舊登記缺 `inProgress` 時，監督用原設定重登，程式只按首次登記時間與當時的紀錄補算。時間、區段歸屬或當時未通過的證據不足時，仍要補短測圖。其他還沒通過的區段由 `smokeMissing` 列出。原設定以外的重登仍須先補齊應有的短測圖。進行中用 `supervise.cjs deploy RUN <檔>` 整份重登，同一格式另可加 `deferred:[{"defect":"缺陷代號","reason":"為什麼可以先部署"}]`，登記監督決定延後修的擋鏈缺陷。

```text
node <installed-skill>/scripts/login-check.cjs PREP_DIR_OR_RUN
node <installed-skill>/scripts/supervise.cjs init RUN INPUT.json
node <installed-skill>/scripts/claude-watch.cjs RUN
node <installed-skill>/scripts/claude-hold.cjs RUN
node <installed-skill>/scripts/supervise.cjs status RUN
node <installed-skill>/scripts/supervise.cjs context RUN EVENT_ID
node <installed-skill>/scripts/supervise.cjs decision RUN DECISION.json
node <installed-skill>/scripts/supervise.cjs authorization RUN
node <installed-skill>/scripts/supervise.cjs pending RUN CHANGE.json
node <installed-skill>/scripts/supervise.cjs ask RUN
node <installed-skill>/scripts/supervise.cjs shown RUN KEY...
node <installed-skill>/scripts/supervise.cjs deploy RUN DEPLOY.json
node <installed-skill>/scripts/supervise.cjs live-test RUN LIVE_TEST.json
node <installed-skill>/scripts/supervise.cjs pause RUN "<使用者原話>"
node <installed-skill>/scripts/supervise.cjs resume RUN ["<使用者原話>"]
node <installed-skill>/scripts/supervise.cjs stop RUN "<使用者原話>"
```

`context` 一次回傳待決事件、brief（含完整[待決帳](#待決帳)與執行端排隊事件 `eventQueue`）、授權來源、[單次事件處理](event-review.md)規則與 decisionPath，送驗才附完整有效契約與排在它後面的事件原文（`queue`）；事件還在排隊時只回 `queued:true`、排第幾與目前要先處理的事件（見[原生事件交接](#原生事件交接)）。`brief` 仍可單獨使用。`authorization` 只列有效授權與補充的來源位置，續接舊 run 的另附 `inheritedFrom`。`pending`、`ask`、`shown` 見[待決帳](#待決帳)；pause、resume、stop 見[暫停與停止](#指令期限權限模式排程登入限速儀表板與暫停)。

第二、三行必須作為**監督桌面對話的背景 Bash 工具**執行，不能由 CLI detached 程序代替。`claude-watch.cjs` 是事件接收器：它讀同一執行 transcript 的新完整回合，輸出 `LONG_TASK_WAKE` 後結束；原桌面監督對話收到背景完成通知後，讀背景輸出與 `daemon-state.json`，確認同一事件 ID 再作判斷。`model="<synthetic>"`、零模型用量的 `No response requested.` 不算成功：那是 App 暫停過的對話恢復時補上的空回覆。App 的記憶體管理（`~/Library/Logs/Claude/main.log` 的 `CliGovernor … pressure evicting`、`Pausing session (governor_evict)`）會暫停沒有模型回合、也沒有背景指令在跑的對話並結束它的程序，有背景指令在跑的對話則跳過（`Skipping pause … active background task(s)`）。接收器必須結束才發得出完成通知，結束那一刻監督對話正好成了這種閒置對話：2026-10-07、10-13 兩次、10-14 共 4 次，監督都在接收器結束後數秒內被暫停，通知沒能啟動模型回合，最長停 4.8 小時。所以另掛整場不結束的保持載入 `claude-hold.cjs RUN`：它不呼叫模型、只讀 STOP、`daemon-state.json` 的 phase 與自己的 `hold.json`，不寫 run 狀態；run 被 accepted、stopped、出現 STOP 或 run 目錄已不存在時印一行 `LONG_TASK_HOLD_END` 後結束；同一 run 已有活的保持載入時，新開的那個印 `LONG_TASK_HOLD_ALREADY` 立即結束；其他讀檔失敗每 10 秒重試，連續 5 分鐘都失敗才印 `LONG_TASK_HOLD_ERROR` 並以非 0 結束。`status.active` 要求事件接收器與保持載入都在跑，`status.hold` 單看保持載入。普通讀取不啟動模型；一次只掛一個接收器、一個保持載入。每次處理事件、送達確認及 `decision` 後只重掛接收器。未掛好背景工具或 `status.active` 為假，不得稱持續監看。

保持載入的輸出：收到 `LONG_TASK_HOLD_END` 時先跑 `supervise.cjs status RUN`，phase 確實是 accepted／stopped 或 run 有 STOP 才一句話結束回合，否則補掛 `claude-hold.cjs RUN`。`LONG_TASK_HOLD_ALREADY` 表示已有一個在跑，不必處理。輸出沒有 END／ALREADY 行就結束（被停掉、`LONG_TASK_HOLD_ERROR` 或其他非預期結束）時，看 `status.hold`，為 false 就補掛。清除殘留的背景程式只用 TaskStop 或接收器的 PID，不用名稱比對（例如 `pkill -f`）。改監督新 run 或放棄舊 run 時，依使用者原話 `supervise.cjs stop` 結束舊 run，或用 TaskStop 停掉它的保持載入；run 一直沒有結束，保持載入就不會結束。

待實測（尚未在真實 App 驗證，不宣稱已驗證）：①有保持載入在跑時，記憶體壓力不會暫停監督對話；②保持載入在跑時，接收器結束仍會發完成通知並啟動真實模型回合。以上依 main.log 推論。驗證步驟：在隔離的桌面 Code 對話建一個暫存資料夾並寫入 `daemon-state.json`（內容 `{"phase":"watching"}`），用背景 Bash 掛 `claude-hold.cjs <該資料夾>`，再掛一個約 20 秒後結束的背景指令（代替接收器），然後結束回合；確認完成通知產生的是真實模型回合（transcript 的 `message.model` 是 claude 模型，不是 `<synthetic>`），並查 main.log：該對話在這段期間沒有 `Pausing session`；最後在資料夾放 STOP，確認保持載入印 `LONG_TASK_HOLD_END` 結束。第一場真實長任務另核對：每次接收器結束後，監督都在數秒內起真實模型回合。

## 多條執行主線

使用者 2026-12-02 定案（1A、2A、2B、3A、4A），2026-12-03 改成一個區段一個對話（1A、2A、3A）：區段能同時開工時，每個區段開一個新的執行主線對話，只載入這一段。起因是 WebRPA 學習模式所有區段擠在同一個執行主線，約 22 小時壓縮 23 次；第一版讓一條線做好幾段，線 b 做三段，約 15 小時壓縮 16 次，跟改版前一樣。

- **線數**：開案追問依區段依賴推薦最多同時開幾個執行對話（含整合線），Jay 確認後寫在 intake 的 `lanes`，init 記成 `RUN/lanes.json`。進行中的任務要加時，監督把數字和理由寫成題目問 Jay，Jay 確認後跑 `supervise.cjs lanes RUN <檔>`（`{"limit":3,"quote":"Jay 原話","at":"<ISO 時間>"}`，原話要是本回合收到的）。數字不自動減，只算還在做的對話。
- **整合線**：run 目錄本身是線 `main`，它的執行主線是整合線，只做合併、部署、送驗，不做區段（Jay 2026-12-03 2A）。
- **一個區段一個對話**：有空位、這段至少一個已授權動作具備前置時，派工檢查送 `segment_ready`（affected 是可以開的區段，detail 的 `freeConversations` 是空位數）。監督照上方一次性啟動為每個區段建一個新的桌面執行對話，prompt 只給這個區段的簡報、共同規則與契約，RUN 寫 `RUN/lanes/<區段 ID>`，派工快照、事件與送驗都在那裡。再用 `supervise.cjs lane RUN <檔>` 綁定，檔案 `{"id":"<區段 ID>","executorId":"<transcript id>","executorDesktopId":"local_…","executorMarker":"LONG_TASK_BIND:<uuid>","executorPrompt":"…","environment":"ENV-B"}`；新的桌面執行對話跟主線一樣，先送帶唯一綁定標記的 prompt。id 必須是區段表裡還沒有對話的區段，程式會在區段表記下 `lane`，不用另跑 segments。照它印出的 `next` 在本對話的 App 背景 Bash 用 `claude-watch.cjs` 啟動這個目錄的背景監看。
- **區段通過**：新線的條文全部 PASS 或 EXCLUDED 才結束區段。舊案同線多段，還須核對所有段的工作與交付責任已完成或已有原件的接手回執。對話保留到整案結束。之後正式退件，原線仍主責；取得席位才叫回原對話，若其監看已結束，監督用該線原 RUN 續掛監看。
- **共用與各自**：契約、修訂、待決帳、區段表、效率預期、驗收紀錄、不合格計數、正式機清單、部署登記、短測與部署前檢查紀錄和即時測試約定全任務只有一份，放在 run 目錄，各線讀寫同一份。每條線的背景監看狀態、送訊紀錄、派工快照和模型路線放在自己的目錄。
- **區段程式交付**：固定本批提交後，同時派本區段測試、跨包獨立審碼兩個工作包。原線收齊同版兩份結果、判斷可以交付，才交給整合線。單純異味記入改善；有阻擋留在區段修。契約授權的專用環境可自行送監督。只有共用環境必測的單項可提前委託，部署與還原仍依原有授權。監督只審送來的逐條證據，退件回給主責線。

單線純文件工作包若列出可修改的文件範圍，可附產品 Git 提交供追溯，照既有逐條驗收。程式實作仍須收齊測試與審碼回執。

**區段交接命令**：以下各動作用 `node scripts/lane-delivery.cjs 動作 RUN 輸入JSON絕對路徑`。原線以自己的 RUN 操作，整合線用整案 RUN。用 `status RUN` 讀回現有編號和原件。

| 動作與負責人 | 輸入與結果 |
|---|---|
| 原線固定範圍 `open` | `{segment,branch,commit,criteria,repo?}`。repo 可指向專案內真正的 Git 工作樹，未指定時先用已登記的部署 repo。取回批次 id，再派兩包。單線舊案無區段表時 segment 用 main。 |
| 原線收件 `report` | 收件時保留兩個工作包的 `deliveryRole`（test、review）、commit、實際子代理 handle 與報告原件。呼叫 `{id,kind,file}`，file 是該子代理交回的 JSON 絕對路徑，列 `{packageId,agent,commit,criteria,blocked,evidence}`，blocked 是阻擋條文陣列，evidence 列可讀原件路徑。兩位作者不同，審碼者獨立於實作者。同版補證沿用已涵蓋範圍的回執；前後版本無影響的項目可附 `reuseFrom,applicability,diffEvidence` 指明來源與原因，受影響項另測、審。 |
| 原線正式交付 `ready`，整合線接手 `take` | 原線送 `{id,decision:"deliver"}`，將輸出的 event 放在 LONG_TASK_EVENT 標記中。整合線收到後用 `take {id}` 登記接手，再合併、定向測試、按環境授權送驗。相同交接重送讀回原回執。單線或專用環境可依原授權自行送驗。補證時以實際版本與條文為準；需要補件或等前置，以 `wait {id,criterion,missing,resumeWhen}` 保留送件待辦，條件成就再 `resume {id,criterion}`。 |
| 原線申請共用代測 `shared` | `{id,criterion,environment,reason,expectedEvidence}` 指明原線無法驗的原因，只轉送輸出的代測 event。整合線 `take` 的 id 用代測 id。原線繼續能做的事，保留正式交付責任。 |
| 整合線回交 `result`，原線核對 `ack` | `{id,environment,outcome:"tested",testedCommit,evidence,behavior,dependencies,restoredCommit?}`。若為 failed 加 `origin:section、integration 或 unknown`；若為 blocked 則寫 `missing,resumeWhen`。將輸出的 result event 送回原對話，原線 `ack {id,resultId,usable,applicability}` 核對實跑行為及依賴。環境受阻保留待辦，組合才失敗或責任未明由整合線查；舊版回執留原版。 |
| 單送證據及收件 | `candidate.cjs --review` 的資料可寫 `evidenceOnly:true`，逐條附 pass/fail 及原件；送出已確認的失敗或未受影響的合格證據，程式交接繼續等雙件。整合後提交不同時，review.integration 對應條文記 sectionCommit、testedCommit、impact 及該 manifest 所附的 evidence。監督開啟當前 submission 的 context 才記實收，逐條結束已收條文的正式送件待辦。 |

Claude Code 的監督從 context 讀 laneRoute，依目標 executorDesktopId 送出 message，再寫 observe 和 laneDelivery 的 status、messageId。laneRework 列出的退件照目標對話轉送。檢查與接手狀態在整案 lane-delivery.json，歷史訊息傳送在 lane-handoffs.jsonl。
- **停止與暫停**：在 run 目錄跑 stop、pause、resume 會作用到每條線；在某條線的目錄跑 stop 只停那條線。整個任務通過時，其他線一起停。
- **查看**：`status RUN` 列出每條線；要看某條線的背景監看，對那條線的目錄跑 status。儀表板列出各線與區段所屬的線。
- **續接舊 run**：新 run 從單線開始，要多線照上面加線。
- **既有多段同線**：按區段表的 lane 逐段查完再讓席或結束。整合線已開工的段落仍由 main 主責，未開線的新段依動作前提另開對話。

**按動作登記前置。** 監督用既有 `supervise.cjs segments RUN FILE` 寫區段表。在段內以 `actions` 分列 `develop`（開發／準備）、`sharedTest`（共用環境實跑）、`accept`（採認），每項填 `id,kind,criteria,requires,authorization`；需要綁定版本時加 `commit`。例如準備動作 `{"id":"prep","kind":"develop","criteria":["C1"],"requires":[],"authorization":"依契約 ENV-TEST 可先準備"}`；id 用英數字、底線或連字號。requires 的條文 ID 等正式通過，`S2/prep` 等另一動作有可讀完成原件。契約要求整段完成的前置列 `hardDependsOn`，舊資料未細分時沿用原 `dependsOn`。有效動作完成由主責線用 `supervise.cjs segment-action RUN FILE` 登記 `{"action":"S2/prep","commit":"實際提交","evidence":["原件絕對路徑"]}`。同條文有數個可能動作時，工作包填 `[區段動作] prep`。程式於派工、部署檢查、採認分別核對前置；硬性前置不能靠重開對話解除。

**只等結果的線讓席。** 各線在派工快照填實際工作與具體等待項、所屬段及恢復條件。滿席且有另一段可做，程式逐線核對待派、在途、待收、跨線和區段交件，確認閒置才暫讓。整合席固定保留。原線有交件、退件或前置就緒時，背景程式先在任務帳保留空位，再通知原對話。用 `supervise.cjs lane-seat RUN FILE` 讀或回報，FILE 為 `{"action":"status"}` 或 `{"action":"ack","receipt":"通知所附回執"}`。只有原線能確認接手。Claude Code 的監督依派工檢查 `lane_delivery_due` 裡的原桌面對話與訊息，用既有桌面傳送工具移交，原線回相同收件回執。暫停不分派；依本人本回合恢復授權另讀回各線監看狀態，有失聯循既有故障處理。

**跨線問題。** 整合線以 `supervise.cjs cross-lane RUN FILE` 登記 `operation:"report"`，附 `criterionId, commit, premise, input, expected, actual, mergeDiff, affected`（區段 ID 列表）及可讀 `evidence` 檔。區段可在表內登記主責 `interfaces`；問題若指定其中的 `interface`，用其既有歸屬。重複回報保留同一主責、合併不同輸入與條文。歸屬衝突由監督 `assign`（key, owner）。已知原因由原線定向修復；不確定時依研究流程。升監督 `escalate` 要列影響標準 `impact`、`authority`、理由與證據；需主管判定的技術選擇依全案專家流程。區段 `fix` 交修正 commit、reason、evidence；整合線 `close` 逐案例回驗，提供 key、原 input（重名填 caseKey）、整合 commit、mergeDiff、reason、evidence 與 regression JSON 原件。回執記 `criterionId, input, expected, outcome:"PASS", fixCommit, commit, environment, affected, evidence`。同案各輸入都要有實跑據，原失敗或修正本身的證據不能作通過原件。某個輸入通過後，同候選又收到該輸入的新失敗原件或結果，整合線只重驗那一項。其餘輸入沿用既有結果；重送已處理的失敗原件與結果不重開，也不能拿失敗前的通過紀錄再結案。


## 執行對話的事件

執行者每個完成回合在**最終回覆末尾**放一行：

```text
LONG_TASK_EVENT {"kind":"progress","nextAction":"接下來要執行的具體工作"}
LONG_TASK_EVENT {"kind":"question"}
LONG_TASK_EVENT {"kind":"blocked"}
LONG_TASK_EVENT {"kind":"waiting","nextAction":"正在等待的背景工作與完成後動作","waitMinutes":30}
LONG_TASK_EVENT {"kind":"submission","revision":"sha256:<候選清單檔的 SHA-256>","manifest":"<候選清單檔絕對路徑>","segment":"S2","criteria":["A3","A4"]}
```

若工作正在執行而回合尚未結束，背景監看保持安靜。一般完成或仍有可執行工作的 `progress`，由執行主線依[執行層原生續接](execution-wake.md)在自己的 Bash 先 register 等待輸入、需要時掛唯一背景 watcher，最終回覆用 register 回傳的 `event`。子代理成果、測試／CI 一般結果及可自行處理的失敗先回原執行主線；監督不代轉每次完成，只在通知缺失或未接手時依既有查核恢復。剩下的工作全部都要等背景結果時用 `waiting` 加 `waitMinutes`（1～120），它立刻交監督審查，事件附看得到的完成來源（`completion`）；沒登記的 `progress` 也立刻交監督，附 `waitMinutes` 不再安靜等待（使用者 2026-11-08：「主線寫明下一步就直接續做，其他所有停下一律立刻交監督」）。分鐘數用 `scripts/pace.cjs` 依等待中工作包的剩餘 AI 時程基準算出，不憑人類開發經驗填；完成來源使用工作包資源或 `waitFor`，檔案通知與定期讀狀態共用去重及收件；有結果由執行層直接回執行主線，可觀察的工作仍在跑時不單因到期叫 AI。宣告的等待不會暫停監督自己的進度時鐘，也不補發保活續接；同一回覆只要還有待決、授權遭拒或其他阻塞，改用 `question` 或 `blocked`，把背景工作寫在正文中。監督仍須讀完整回覆，不可只依標籤忽略阻塞。沒有事件或格式錯誤送監督處理，不能算完成。格式有誤時事件種類改成 `protocol_error`，帶 `protocolReason` 寫明哪個欄位、規定是什麼、這次寫了什麼（例如等待超過 120 分鐘），監督照原因請執行端改正。送驗前執行 `node <installed-skill>/scripts/candidate.cjs <新版清單絕對路徑> <候選檔絕對路徑>...`，用輸出的完整事件行；改版後另建清單並重交。有區段表（`RUN/segments.json`）時，工具要求這次送審的工作包都標同一個 `[區段]`，事件另帶 `segment` 與該段的 `criteria`，監督依此逐條判定該段（見[區段驗收](acceptance.md#區段驗收)）。

reply／reject 在呼叫桌面原生傳訊前先執行 `node <skill>/scripts/supervise.cjs decision-preflight RUN DECISION_PATH EVENT_HASH CONTRACT_HASH STATE_HASH_OR_DASH`；三個雜湊取自同一事件 context 的 `event.sha256`、`authorization.contractSha256` 與 `contractStateSha256`（後者為 null 時傳 `-`）。此指令只讀，核對目前 pending 事件、STOP、有效契約與授權狀態、裁示格式及準備傳送的內容，回傳事件 ID、契約／授權雜湊、草稿雜湊及「`LONG_TASK_DELIVERY:<eventId>`、換行、`reply` 原文」的訊息雜湊，不傳訊、不寫狀態。原有進度或派工 preflight 照舊；預檢失敗、被拒或事件／授權／草稿改變時不傳送，重查 context 後重新預檢。成功後緊接著用原生傳訊工具按上述精確內容送出；送達後照原流程記回執並執行 decision。預檢僅供監督遵守順序，不會在平台層攔住獨立的原生傳訊呼叫，也不保證預檢與傳訊之間狀態不再改變。

監督寫 `RUN/decision-<eventId>.json`。`eventId` 精確相同，`disposition` 為 `accept`、`reject`、`reply`、`observe` 或 `needs_user`。執行者問到待核准動作、但仍有其他工作可做時，使用 `reply` 指明已決定的可逆方案、暫停的具體動作與繼續項目，**不可用 `needs_user` 凍結整條主線**。純確認、已知阻塞且無需再發訊時使用 `observe`，即使當下只剩待核准事項，也須繼續接收新事件。`reject/reply` 有具體 `reply`；`accept` 有同一 `revision` 和每條 `PASS` 的 `method`、`expected`、`actual`、`evidence:[{path,sha256}]`。需向執行者續接、退件或代答時，訊息首行加入 `LONG_TASK_DELIVERY:<eventId>`，呼叫桌面原生送訊工具，保存它回報的 `delivered` 或 `queued` 及 `messageId` 到 `decision.delivery`。`delivered` 時 `decision` 檢查標記已進精確執行 transcript；只有 `queued` 時，桌面主機會把訊息扣到執行端本回合結束才寫入，`decision` 先記為待對帳（`status` 的 `unconfirmedDeliveries`），重新掛監看後由 watcher 讀到同一標記時確認。已排隊不可聲稱執行者已讀；遲遲未確認者列在進度查核事件，先對帳，不重送。`needs_user` 是保留當前 pending、暫停消費新事件的相容操作，只在確實需要整體暫停且已有使用者指示時使用；不是一般待核准事項的預設。

`needs_user` 決策另填 `wholeRunPauseSource`，記下使用者要求整案暫停的原文訊息／文件位置；沒有此欄，程式拒絕決策。個別待核准操作使用 `reply` 或 `observe`。

## 開發期產品通知測試

產品有向真人發送通知的功能時，開工依使用者原話、有效契約及任務設定，盤點通知類別、既有渠道與收件對象。產品通知和監督本身的待決／監看提醒是兩條不同路徑：以下僅安排產品通知測試，不調整監督提醒；監督提醒仍依本任務原有授權與通知規則處理。不同任務已有明示設定或禁令時照其設定與最新原話，不自行擴大渠道、收件對象或發送範圍。

先在已授權的真人與渠道上，做確認產品通知功能所必要、盡可能少量的真實通知測試，不設固定次數；依既有測試標示規範操作，不擅改登入或產品指定訊息格式。在證據中標示測試，保存觸發情境、時間、渠道、發送結果及可取得的收件證據，不記秘密或驗證碼。尚未獲准真實發送的類別不發，記下未驗與原因；測試替身或 API 接收成功不得冒稱真人已收到。若真實測試失敗，保留證據並在保持狀態可查的條件下先暫停非必要發送，修正後再做必要的受控實測；不得把失敗記為通過。

功能確認後，在已授權範圍內以可還原方式暫停開發迭代中對真人的非必要產品通知；依使用者指示保留登入驗證通知，其他必須本人動作的通知僅在該類通知及渠道均已獲准時保留。若當次任務明示只准登入通知，不自行新增其他推播例外。逐項記錄原設定、暫停設定及恢復步驟，並讀回確認；不能因暫停發送而關閉產品故障判斷、任務狀態或必要的內部告警紀錄，須確保開發中仍可查詢、追蹤及處理。若現有機制無法同時做到，記錄限制並先處理，不宣稱已安全暫停。

上線前依任務有效契約與授權，按暫停清單恢復應啟用的產品通知，逐項讀回設定與狀態、確認渠道及收件對象，納入既有全系統驗收並保留實測結果；核對靜音期間尚未處置的事件與通知狀態，避免誤判為已通知或已解決。暫停不是刪除通知功能，也不改驗收標準；恢復範圍、真實收件與正式環境操作仍依該任務已有授權。

## 原生事件交接

綁定完成後，監督把精確 run 路徑及本節交給執行對話。執行者在需要代答、阻塞判斷或送驗時，先保存事件，再以桌面原生跨對話工具喚醒監督，補足背景通知可能無法啟動模型的情況。只有 `question`、`blocked`、`submission` 走這條路徑；純背景等待與一般進度走[執行層原生續接](execution-wake.md)，監督巡查照常，不傳保活訊息。

1. 為本次事件產生唯一 UUID，另存 `EVENT.json`：`id`、`kind`、完整回覆正文 `text`，提問另含 `technical`（在技術做法之間選擇寫 true 並加一天內的 `qaRecords`，見執行技能的技術提問先問專家；缺少時 prepare 回 `LONG_TASK_QUESTION_GATE` 請主線補、不叫醒監督，同一個缺口連續兩次才交監督），送驗另含 `candidate.cjs` 產生的 `revision`、`manifest`（有區段表時另含 `segment`、`criteria`）。事件 ID 不因重試改變；正文不含最後的 `LONG_TASK_EVENT` 行。
2. 執行 `node <skill>/scripts/handoff.cjs prepare <ABS_RUN> <ABS_EVENT_JSON>`。程式先存原文並放進 run 的持久佇列（每個事件一個 `handoff-request-<id>.json`，依送出先後），再與 watcher 以同一鎖交接：監督手上沒有待決事件時，佇列最前面的事件成為 pending；監督還在處理前一個事件時，本事件留在佇列（輸出 `queued:true` 與 `ahead`：前面的事件與排第幾），等該事件決策、watcher 重掛後依序成為 pending，不報錯、不遺失（2026-10-12／13 A 開發 22 次 prepare 有 7 次被「Another event is already pending」拒絕，一則提問和一則補件送驗沒送到監督）。事件存進 pending 或佇列後，才輸出 `ready:true` 及原生傳訊所需的精確目的地與短訊。這一步不呼叫模型或 CLI。
3. 只有本次回傳 `ready:true` 才呼叫桌面原生傳訊一次，原樣使用 `targetDesktopId`、`message`。傳訊資格在呼叫前已落檔；中斷後再次 prepare 不會給第二次資格。`queued:true` 也照送這一則短訊（它會叫醒可能沒醒的監督），然後續做其他工作，不重試、不換 ID、不改請使用者處理。`ready:false`、錯誤或送達不明均先查事件、pending、佇列、收據及精確監督 transcript，不盲重送、不換新 ID 重試。
4. 原生工具回傳後另存 `{eventId,marker,status,messageId}`，其中 `status` 是 `delivered`、`queued` 或 `unknown`；unknown 可不含 messageId。執行 `node <skill>/scripts/handoff.cjs receipt <ABS_RUN> <ABS_RECEIPT_JSON>` 保存結果。已排隊不代表模型已讀。
5. 最終回覆使用已保存正文，加上 prepare 回傳的 `finalEventLine`。監督收到短訊先執行 `supervise.cjs context RUN <eventId>`：已是 pending 就核對同 ID／雜湊後依原契約處理；回 `queued:true` 時先處理它指出的目前事件，決策後重掛 watcher（沒有活的 watcher 才掛，不掛第二個），排隊事件依序送到。佇列裡有較新的送驗時，`decision` 拒絕接受目前候選：目前送驗記 observe（原因寫「被排隊中的送驗 <id> 取代」），再處理那份送驗；佇列只有提問或阻塞時驗收照常，context 附它們的原文，接受時它們一併結案（`decision` 回 `closedWithAcceptance`），列進給使用者的收尾清單。最終回覆的明確 ID 還在佇列時視為鏡像略過，未知的明確 ID 改成 `protocol_error` 交監督，不讓 watcher 當掉。背景通知、原生通知及 transcript 重播只處理同一事件一次；已有 decision 就不再回訊。代答／退件後按上節保存 delivery、執行 decision，再重掛唯一桌面背景 watcher；全數驗收才 accept。

`STOP` 或 accepted 禁止新交接；不得移除 STOP、自動重啟已停止任務。既有 run 由原監督在 pending 已處理、舊 watcher 已退出的安全停點切換並告知原執行者；禁止外部直接改 live run。原生交接需要執行對話正在運作且具備可用原生傳訊工具；兩端皆被暫停、App 關閉、原生送訊拒絕或只有背景派工檢查事件時，仍不能保證自動恢復，必須據實回報，不能新增第三個模型輪詢者或週期 prompt。

`observe` 決策必須有非空 `reason`；不得含 `reply`、`delivery`、`revision` 或 `results`。任何決策都不得帶 `pendingApprovals`：待核准事項登記在[待決帳](#待決帳)，決策帶這欄會被拒（v0.25.1 前已處理的舊決策照舊有效）。`decision` 保存完整決策及雜湊、清除該 pending，不傳訊、不接受候選；完成後由原監督桌面對話重新掛唯一背景 watcher。範例：

```json
{"eventId":"原事件識別值","disposition":"observe","reason":"執行者只確認收到；正式主機 AI 金鑰付費使用已在待決帳 ai-key-billing，不需再回覆。"}
```

使用者之後提供核准時，先核對原話與操作範圍，結掉待決帳該項：答覆是授權或驗收條文變更時，依[原契約、使用者修訂與舊 run 接入](#原契約使用者修訂與舊-run-接入)用 `amend` 登記並帶 `pendingKeys`，一步結案；其他答覆用 `pending` 的 `answer`。再以新的唯一 `LONG_TASK_DELIVERY` 標記、原生桌面傳訊及讀回交給執行者，更新決策帳；不要修改已處理的 observe 決策。`STOP` 仍有最高優先，不自行清除或重啟。

決策檔已處理後，同一檔重查會回傳 `processed:true`；事後改動會被拒絕。背景工具停止、App 關閉或綁定檔損壞時停止宣稱即時監看，從既有狀態及 transcript 對帳後續接。

**時間**：`supervise.cjs status` 附 `nowTaipei`，`context` 的 brief 開頭是 `now:{utc,taipei}`，都是讀取當下由程式取系統時鐘；監督寫給使用者、執行端或紀錄的時間以它們或同一步跑的 `TZ=Asia/Taipei date` 為準。背景程式送給執行主線的續接訊息最後一行是「背景程式送出時間（台北）：YYYY-MM-DD HH:MM:SS」，由程式產生。程式拒收不合格的新時間欄位：修訂的 `authority.at`、驗收實測的 `lastAttempt.startedAt`／`finishedAt`、派工快照的 `planningReview.at`、`baseline.startedAt` 與 `docBudget.startedAt`，都要含日期、時間與時區（`Z` 或 `+08:00`），不能晚於現在（容許 1 分鐘）；已登記的舊修訂照常讀取。

## 待決帳

要使用者決定的事登記在 `RUN/pending-decisions.json`，只經監督對話的 `supervise.cjs pending` 寫入（執行對話寫不進去）；背景程式、儀表板與狀態面板只讀。一份變更檔可含四種清單：

```json
{"raise":[{"key":"r24-r21-relogin","kind":"credential","ask":"R24/R21 要 uat2、uat3 重新登入才能跑，要怎麼驗？","recommend":"A 兩個都重登：你在兩個視窗各輸入一次信箱和驗證碼，約 2 小時跑完","why":"驗證碼只有你收得到；不重登就得縮小驗收","options":["A 兩個都重登","B 只重登 uat2","C 列已知缺口"]}],
 "reopen":[{"key":"jira-notice","fact":"通知對象從 3 人變成 12 人，超出原核准範圍"}],
 "withdraw":[{"key":"webhook-fix","reason":"修訂 AMEND-AUTH-OLD-R21-JIRA-FULLACCESS-20261011 的「代我回答所有執行對話」涵蓋，監督採根因修正"}],
 "answer":[{"key":"r24-r21-relogin","choice":"A","quote":"R24R21: A 兩個都重登"}]}
```

- `kind` 包括 defer_scope（推薦延期或少做）、restrict（推薦加限制或開例外）、manual_alternative（推薦人手且另有自動選項），以及 irreversible（不可逆）、paid（付費）、delete（刪除，測試中間產物除外）、credential（帳號或憑證）、external（對外發送）、prohibition（推翻禁令）、acceptance（改驗收條文，含新增或加嚴驗收細節；必填 `criteria`，列出問題卡在哪一條現行驗收條文，契約目標寫 `goal`）、rework_decision（同一條文第 6 次不合格研究後請 Jay 裁決，由背景程式登記，Veda 的定時彙整列給 Jay；裁決前只停這條，Jay 回覆後先 `rework.cjs resume` 再用 `answer` 結案，不能 delegate）、user_action（要本人到場或動手，例如切權限選單、重新登入、按只有本人能按的確認框，或只有他知道的事實）、major_change（沒有明確推薦的超出契約目標或範圍的變更；有明確推薦時監督照推薦用 `delegate` 登記、不等使用者，範圍內的設計、資訊架構與技術路線由監督依規格代決）、gate（使用者在契約自設的核准關卡，只擋依賴它的工作）、design（契約範圍內的重大設計、技術路線或做法選擇，由監督 `delegate`，要寫 `impact` 與 `claims`）、routine（其他一般處置，例如清理時機、版本標籤、證據取捨，只能 `delegate`）；其他類程式拒收，由監督自己決定並用 `delegate` 登記。kind 只是逼監督寫出為什麼要使用者決定，不代表程式能判斷該不該問。 依[預設類別授權](authorization.md#長任務預設類別授權)，有推薦、Git 操作、標明測試的對外發送、開工已授權的帳號密碼／付費／正式部署、開發過程產物的刪除，先確認預設授權適用且無本案限制，才不登記：paid、credential 只用在開工沒授權的部分，irreversible 用在改寫 Git 歷史、未授權的正式部署或本案須確認的其他不可逆操作，delete 只用在既有資料，external 用在非測試的正式發送或本案須確認的對外發送。`ask`、`recommend`、`why` 必填，`options` 選填。
- `delegate` 記監督依[依規格代決](authorization.md#依規格代決)替使用者做的決定：`key`、`ask`、`choice`、`basis`（契約條文、使用者原話或代決原則）、`revert`（怎麼改回）必填，`kind` 必填（使用者 2026-12-01）：契約範圍內的重大設計、技術路線或做法選擇寫 `design`，沒有明確推薦的超出範圍變更寫 `major_change`，其他一般處置寫 `routine`。未決項代決時沒寫 `kind` 就沿用原題的類別。`kind` 是 `design`（契約範圍內的重大設計、技術路線或做法選擇）或 `major_change` 時另要 `impact`：`resources`（要用的資源）、`efficiency`（對效率的影響）、`alternatives`（考慮過的替代做法，至少一個）、`borrowed`（`false`，或搬用既有系統時寫 `{"from":既有系統,"purposeDifference":兩邊目的差異}`），以及 `claims`：每條技術說法寫 `{"claim":說法,"basis":"verified" 或 "inferred","source":出處}`，標 verified 要附出處，沒有技術說法寫 `[]`。代決或 `amend` 的授權內容是鎖定、凍結或原樣保留某個版本時，要附 `lock`：`{"version":版本,"efficiency":{"measuredMinutes":這版實測分鐘,"expectedMinutes":效率預期分鐘,"source":實測紀錄位置}}`，實測超過預期程式拒收，先改善效率或照驗收程序回報（使用者 2026-11-30；工區 E 11/25 原樣保留 V54 時沒有實測速度，之後兩項效能修正都要改被保留的兩支程式）。未決的同一 key 改成已代決；已代決的 key 再 delegate 是修改原決定（舊內容留在 history）；新 key 直接記為已代決。使用者之後要改回，用 `answer` 記他的原話，該項改成已答。代決不等使用者，登記後照常回覆執行端。代決不通知使用者（使用者 2026-11-24）：儀表板「監督已代決」列出最近 20 項，結案報告列出全部，使用者問起時照 `brief.pendingDecisions.delegated` 回答。
- 同一 key 再 raise 是更新原項；內容完全相同時不算變動，不會再出卡。已回答或已撤下的 key 用 `reopen` 附 `fact`（改變題目的新事實）才重開，舊答案留在 history。和任何一項（含已結項）問題文字相同的會被拒：未決的請更新那個 key，已結的請 reopen 它。去重靠固定 key 與 context 附的完整清單，換句話問同一件事要靠監督自己對清單。
- `answer` 的 `quote` 是本回合收到的使用者原話（本對話真人輸入或別的對話轉來，規則同 pause）；不是本回合的話，改附 `source:{path,sha256}`（允許根目錄內含這句原話的快照）。使用者的回答要登記成授權或驗收修訂時，用 `supervise.cjs amend RUN FILE`，在修訂 JSON 加 `pendingKeys`（它回答的待決 key，每項是 key 字串或 `{"key":…,"choice":…}`），一步登記修訂並以修訂 id 結案這些項，不再另跑 `pending` 的 `answer`；任一 key 不在待決帳、已撤下或已由別的回答結案時整筆不寫；同一修訂重送只結案仍未決的項。`pending` 的 `answer` 只用於不需登記修訂的回答（2026-10-15 IA 以原話結掉 10 項、另登兩筆修訂，待決帳的 `amendmentId` 全空，兩本帳連不起來）。`withdraw` 寫明為什麼監督能自己決定、依據哪份授權、修訂或事件（例如 `permission_changed` 的事件 ID）。整份變更任一項不合格就整份不寫。
- `supervise.cjs ask RUN` 回 `{items,new,repeat}`：`items` 是全部未決項，全部放進同一張選擇卡；先前已列而未答的可簡述題意、推薦與後果；`new` 是上次出卡後新增或改過的 key；`repeat:true` 表示全都列過且沒變，不再出卡。`ask` 只讀不記；出卡後執行 `supervise.cjs shown RUN <全部未決 key>`，key 必須正好是全部未決項（少列、多列、重複都拒絕），程式才把它們記為已列。只列子集就記不上，避免沒列到的項目從此被當成問過。使用者的提問管道是 Veda 的定時彙整（使用者 2026-11-23：「統一讓Veda來問我，但不要直接傳進對話就發給我」）：「Veda背景執行序」每天台北 07:00、13:00、19:00 對每個登記中的 run 跑只讀的 `ask`，不寫 run 目錄；Jay 在 Veda對接對話回答後，Veda 把原話與題目 key 轉到本對話並註明是 Jay 透過 Veda 回覆，視同本回合收到的原話，照 `amend`（`pendingKeys`）或 `answer` 登記。`ask` 的輸出欄位（`file`、`items[].key`、`ask`、`recommend`、`why`、`options`、`status`、`updatedAt`）維持相容，改驗收的題目多一個 `criteria`；上鎖契約雜湊不符時 `ask` 以非零結束，Veda 當成讀取失敗。題目即時推到「Jay的小秘書」預設關閉，`notify.json` 設 `"questionPush":true` 才推：監督處理完事件、重掛接收器後，背景程式把全部未決項的問題、推薦、理由與影響、選項推一則；每個未決項依版本記為已推，只有新增或改過的題目才再推，回答其中一題不會重推其他題；`shown` 遇到還沒推過的題目也會推；`LONG_TASK_NOTIFY_DISABLE` 只在測試用暫存目錄有效；推播失敗不影響記錄，10 分鐘後重試、最多 3 次，最近一次沒送出的推播出現在 `status.questionPush`、`brief.questionPush` 與儀表板，監督下一則給使用者的回覆先說明。推播關閉時這三處都不記推播失敗（收件設定見 runtime「監看中斷」）。
- **停住通知**（使用者 2026-11-29：「我希望我們的監督跟開發是持續24小時地推進的，所以就通知我」）：背景程式每輪判定整個任務是否停住，條件是執行端、子代理與測試程序最後活動距今滿 10 分鐘，沒有等監督處理或送達中的事件，執行端不在工具呼叫或核對過的外部等待中，派工快照沒有 ready 的工作包，且待決帳有未答題；使用者暫停或任務已結案時不判定。停住時不分日夜用小秘書推播一則，內容是監督對話的 session、停住起點、卡住的工作（受阻與在途工作包，沒有時列未通過的條文）與全部未決題的題目、推薦、理由與選項；Claude Code 沒有送 Codex 對話的通道，訊息會註明。同一次停住只送一次，停住期間新增題目才帶全部題目再送，送不到 10 分鐘後重試；執行端恢復活動後，下次停住重新計算。每次送出記在 run 的 `stall-notices.jsonl`。Jay 直接在監督對話回答，Veda 不轉送答覆；透過 Veda 回覆的原話照舊視同本回合收到。不擋路的題目照舊只由 Veda 每天三次彙整，代決不通知。
- **狀態檔留存**（使用者 2026-11-30；工區 E 的 `daemon-state.json` 11.5 MB，52% 是 7 天前的紀錄，每次存檔都整份重寫進雲端同步資料夾）：背景程式啟動時與每小時一次，把 `resolved`（已處理事件）與 `supervisorWake`（叫醒紀錄）裡超過 7 天的項目移到同資料夾只追加的 `daemon-state-archive.jsonl`；目前待決的事件與帶舊版 `pendingApprovals` 的事件不移，`seen` 與 `messages` 不動。要查 7 天前的事件讀這個檔。
- `context` 與 `brief` 的 `pendingDecisions` 有 `open`（完整未決項）、`delegated`（已代決項，新的在前，含選擇、依據與改回方法）、`closed`（已答／已撤下的 key、問題與答案摘要）、`unpresented`（還沒列給使用者或列過後又改的 key）；檔案壞掉時附 `error`，先修復再登記。`監督儀表板.md` 的「待你決定」節與狀態面板顯示同一份未決清單，「監督已代決」節列出代決。
- 舊版 run（v0.25.1 前開的）還沒有待決帳時，`pendingDecisions.legacy` 列出歷次決策 `pendingApprovals` 的原文：依決策帳與現況把仍待決的事以新格式登記一次（舊文字有的是全表、有的是增量，所以程式不自動匯入），都已解決時送 `{"raise":[]}`；登記後這段就不再出現。

## 派工檢查事件

啟用、快照格式與判斷見[派工狀態協定](dispatch.md)。`dispatch_review` 是背景程式產生的監督事件，不是執行者要貼在最終回覆的事件種類；執行端已完成的回覆先處理，沒有待結算的回覆時才做派工稽核。收到事件後先查快照與真實來源；在桌面原生送訊**緊接之前**執行事件提供的 `preflightArgv`（argv 陣列，不將含空白路徑直接拼成 shell）：

```text
node "<skill>/scripts/supervise.cjs" dispatch-preflight "<RUN>" "<EVENT_ID>"
```

只在 `current:true` 時送具體指示並照原協定保存 delivery、執行 decision。`current:false` 表示事件已過期，程式清除該 pending 並保留尚未處理的問題；不送訊、不為舊事件寫決策，重新掛 watcher。`current:null` 表示來源暫時不可核對，事件已保存至 `deferredDispatchEvents`，不送訊、不作結案；重新掛唯一 watcher，讓其他事件繼續，背景程式在正常監看迴圈重查來源，恢復後再依結果交監督或標過期。不得把 `null` 當成已解決。preflight 與桌面傳訊是兩個步驟，中間仍有狀態改變的時間窗，執行者收到後也須核對，不宣稱原子送達保證。監督只在需要處理事件或自己的進度時鐘到點時醒來（見[主動進度查核](#主動進度查核)），不以定時模型回合保活。

**先傳主線的種類**（使用者 2026-12-03 選 3A、7A′；WebRPA 三條線 173 次派工檢查喚醒裡 110 次監督只記錄，`dependency_ready_review` 69 次有 39 次）：`dependency_ready_review`、`returned_unintegrated`、`snapshot_missing`、`snapshot_mismatch`（Claude Code 為 `wp_mismatch`）、`snapshot_invalid`、`planning_review`、`ready_capacity`、`submission_due`、`deploy_due`、`smoke_ungated` 第一次出現時不叫醒監督，背景程式傳一則 `LONG_TASK_DISPATCH_CHECK` 固定訊息給主線，寫明要怎麼修（表在 `dispatch-route.cjs`）。同一個問題（種類加受影響項目）在主線之後完成一個回合時還在，或處理掉又出現，才叫醒監督，叫醒後重新計算；表外的種類照舊直接叫醒監督。Codex 的背景程式直接傳訊給主線。Claude Code 的背景程式不能直接傳訊，主線忙著時把訊息排進主線通知檔，由 PreToolUse 掛勾在主線下一次 Bash 或編輯工具呼叫時附上；主線閒著時直接叫醒監督。

## 主動進度查核

監督有自己的進度時鐘，不以執行者宣告的等待為準：`waiting` 的 `waitMinutes` 只是參考；監督裁決後仍沒有原生續接的等待，有結果或到期另以 `continue` 喚醒。時鐘分層：背景程式每分鐘用程式確認工作有在動、在途包是否超過 AI 時程基準，每 30 分鐘在 `RUN/clock.jsonl` 留一筆查核紀錄（活動時間、各包經過／基準、發現的問題）；只有發現問題才輸出 `progress_review` 喚醒模型，`reasons` 標明原因。執行端忙碌時（有指令在跑，只輪詢或背景執行的不算；或正在等監督核對過的外部結果 `external_result`。執行端自己宣告的 `waitMinutes` 不算忙碌，監督照樣用自己的時鐘，使用者 2026-10-07 定案），`silence`、`idle_with_work`、`unplanned_criteria`、`all_blocked` 不發，`overdue`、`executor_blocked`、`process_stalled`、`no_event_hour` 照發（使用者 2026-10-29 定案：GDB V32 監督被誤報叫醒 23 次）。

`parallel_test_review` 是可辨識的完整測試或閘門的查核線索，不是閒置或違規：只辨識 Bash 呼叫第一個非空行為 `# LONG_TASK_LONG_TEST` 且後續有指令，或執行名稱明確為 `*-gate.sh`／`gate.sh` 的腳本。一般聊天、讀取檔案與未辨識的指令不當成測試；未辨識是未知。工具呼叫本身不代表已獲准，須由同一呼叫的工具結果提供平台 `backgroundTaskId` 才知已啟動；拒絕或已完成的呼叫不提醒。前景長測試若沒有可驗證的啟動識別，只標未知，不以其他同名程序推定，仍依既有進度事件查核；背景測試在監督處理時是否仍在執行亦須重查。每個工具呼叫至多送一次；只在同一輪取得平台 `TaskOutput` 對各代理的 `running` 回覆，且與有效快照及代理紀錄一致顯示席位全滿時暫不提醒；下輪沒有可信即時狀態則回到未知並最多提醒一次，不以歷史派出或缺少結束標記推定滿席。多個同時觀察到的呼叫合併一則，STOP／暫停優先；不增加等待分鐘數，也不改既有忙碌抑制。僅保存 transcript 位置、呼叫 ID、時間與命令雜湊，不保存命令或其輸出。`brief.agentActivity` 獨立讀子代理紀錄：沒有結束標記只表示待查，來源不可讀標 unknown，不把空快照當真實空席。

- `executor_blocked`：執行者的前景指令發出 5 分鐘仍沒有結果、這段期間沒有任何指令跑完，程序清單裡也找不到它在跑，這只是可能卡住的線索。先核對執行 transcript 中真實的工具結果及上層授權；沒有明確拒絕不得推定需要本人處理。工具確實停在要本人確認的地方時，才用 `observe` 記錄拒絕原文與受阻動作，登記待決帳（`user_action`），請使用者到該執行對話按確認（附對話標題與要按的按鈕）；這是平台限定本人操作的例外，不請他打字。這時傳訊給執行者，它收不到。
- `silence`：執行者、背景子代理（含 Dynamic workflows 派出的代理，紀錄在 `subagents/workflows/<runId>/`）與在跑的測試程序全部靜止 15 分鐘。測試程序是派工快照中非代理的在途包，以 evidence 檔（例如紀錄檔）的更新時間為準；透過資源帳本啟動、程序還活著的，即使不寫紀錄也算在動。監督對執行端事件（送驗、提問、阻塞、等待到期）的裁決以 reply、reject 或 observe 記下時，程式記 `lastDecisionAt`，這個時間也算活動起點：送驗後監督驗了多久，執行端等判定的那段不算靜止；進度查核與派工檢查的裁決不算（2026-10-15 GDB 兩次送驗各驗約 21、27 分鐘，退件、重掛接收器後立刻收到假的 silence）。
- `overdue`：在途工作包扣掉電腦睡眠後的經過時間達 AI 時程基準 1.5 倍時叫醒一次，達 3 倍再叫醒一次，不論該包是否仍有產出或程序還在跑（Jay 2026-10-13）。同一包每一級最多通知一次；第一次看到就已超過 3 倍時只通知一次。執行端重估寫入新基準後，只有重估讓該級的叫醒時間（`startedAt` 加「級數 × 執行端基準分鐘」）比該包該級先前每次叫醒時都晚（範圍擴大或換新階段），才重新叫醒；基準分鐘是執行端在派工快照填的 `baseline.minutes`，監督用 pace 重算的數字不算重估。基準改小或只是重算數字不再叫醒同一級（2026-10-15 IA 一包叫醒 3 倍後基準從 26 改成 19.5 分，4 分鐘後同一級又叫醒一次）。一包超時叫醒時，其他在途、已達基準 1.2 倍但未達 1.5 倍的包一併列在同一事件的 `nearOverdue` 交監督分析，這些包的 1.5 倍那一級記為已叫醒、不再各自叫醒；3 倍那一級照舊各自叫醒（Jay 2026-10-15；IA 同批 4 包在 7 分鐘內陸續到 1.5 倍，監督被叫醒 3 次）。限速中不叫醒，重置後再通知。處理方式見[單次事件處理](event-review.md)。子代理紀錄已顯示做完、只是派工快照沒更新的包不算落後，記為 `snapshot_stale`。
- `no_event_hour`：距離執行對話上一次真正事件（任何完成回合送出的 LONG_TASK_EVENT）已滿 1 小時，扣掉電腦睡眠；每段安靜期只問一次，新事件回來就重新計時；監督對執行端事件的裁決（`lastDecisionAt`）也重新計時。用途是抓「預估時長報得過長，超時永遠不會觸發」的情況，所以執行端看起來仍在動也照樣觸發。限速中不發；等使用者核准的 checked wait 已用 `dependsOn` 逐條寫明依賴、且沒有可派工作包時也不發，沒寫全照發。處理方式見[單次事件處理](event-review.md)。
- `baseline_missing`：在途工作包沒有基準時長；同一包只通知一次，請執行端補上。
- `process_stalled`：在跑的測試程序 15 分鐘沒有產出，而且查不到它還活著。例如故障演練依設計等待租約時，程序還在就不算停住。只看測試、主機程序等非代理工作；`handle` 為 `main` 的主線包不算程序，它的活動取執行對話自己的實際工作（輪詢不算）與 evidence 修改時間，主線停住由 `idle_with_work` 處理（2026-10-16 GDB：主線一直在平台瀏覽器操作，只因新存檔點沒列進 evidence，13:20～20:18 誤報 6 次，4 次還讓執行端回頭補紀錄）。
- `resource_underused`：派工快照宣告的真實資源（主機排查名額、測試身分）還有空位，卻有可立即開跑的工作包在等同一個資源。只算可派的包：就緒包須 `independent`、`safe`、依賴全部完成（都在 `completed`）、排他資源沒被在途包占用；受阻包只算 kind 為 `resource_conflict` 的；且它用到的每個已宣告資源空位都夠它的 `units`。依賴未完成或名額不夠的不算。同一資源的可派包集合沒變就不再叫醒，包開始或結束造成的已用數變動不算新事件（2026-10-14～15 IA 叫醒 19 次，15 次監督判不用動，多半就是依賴未完成或名額不夠）。監督評估能否並行，例如同一身分同時跑兩題、但同一題號不同時跑。
- `repeat`：同一條指令連續失敗 3 次；同一指令成功即清除它的失敗計數，處理過一次進度查核後重新計數。同一個 `nextAction` 連報兩次則直接成為 `stalled` 事件。
- `idle_with_work`：執行端與所有子代理都停了 5 分鐘（扣掉電腦睡眠；只有背景指令在跑也算停），從執行端工作、子代理活動與監督最後一次裁決執行端事件（`lastDecisionAt`）中最晚者起算，派工快照卻還有未通過的驗收條件（FAIL／PENDING／INCONCLUSIVE）或就緒包。執行端只在輪詢背景（`TaskOutput`、`BashOutput`、只有 sleep 的 Bash 等）時也算停；真正下指令、改檔或思考都算活動。每段停頓通知一次，等使用者核准的 checked wait 已用 `dependsOn` 逐條寫明依賴、且沒有可派工作包時不發（沒寫全照發），事件附 `idleWithWork:{idleMinutes,openCriteria,readyPackages}`。監督核對後用 reply 請執行端把能並行的派出去（依驗收條件分線、查核與測試交子代理、批次派工），或說明為何只能依序；剩下的都只差使用者核准或外部結果時用 observe；等使用者核准的附含 `dependsOn` 的 wait，之後才不再為同一批條文提醒。這類事件不是 silence，其餘 observe 不需 wait。
- `all_blocked`：派工快照沒有 ready、也沒有 inFlight，剩下的工作包全部在 blocked，執行端不忙且已閒置 5 分鐘（扣掉電腦睡眠；從這組受阻包出現與執行端開始閒置兩者較晚的時間起算；限速等待中不發）。同一組受阻包（每包的 id 與 kind）只通知一次，換一組才重新計時；這組出現後監督已對執行端事件提交過判定（`lastDecisionAt`），表示已在 `brief.allBlocked` 看過，就不通知；等使用者核准不擋這個提醒（使用者 2026-11-10：「不要因為等待我就停下來動作」；WEB 11/09 22:52 起 12 分鐘可派 0、進行中 0、受阻 14）。事件附 `allBlocked:{packages,minutes}`，處理見[單次事件處理](event-review.md)與[受阻只限四種](dispatch.md#受阻只限四種)。
- `unplanned_criteria`：快照 `acceptance.items` 中 FAIL／PENDING／INCONCLUSIVE 的條件，30 分鐘（扣掉電腦睡眠）沒有任何 ready／inFlight／blocked／returned 工作包用 `acceptanceIds` 標到它，而且執行端正閒置（同 `idle_with_work` 的判斷）；執行端在忙時不發（2026-10-29 由 10 分鐘、在忙也發改成這樣：排下一包常超過 10 分鐘，多半是誤報）。同一組條件只通知一次，事件附 `unplannedCriteria:{criteria,freeCapacity,minutes}`，freeCapacity 是快照驗證過的子代理席位減在途子代理數；main 與 resource 工作不佔子代理席位，未知 handle 保守計入。監督用 reply 逐條點名要派的工作包；暫停中不發，等使用者核准時比照 `idle_with_work`（checked wait 已用 `dependsOn` 逐條寫明依賴才不發），暫停解除後重新計時。
- `doc_budget`：派工快照的 `docBudget`（文件時間預算＝開發實測分鐘 × 1.5，2026-10-15 定案；格式見[派工快照協定](dispatch.md#文件時間預算)）只算真正在寫文件的時間：有標 `"doc":true`（或 id 以 DOC 開頭）的文件包在途，且執行端或子代理 5 分鐘內有活動，兩次檢查相隔超過 5 分鐘的那段不算（使用者 2026-10-29 定案：V32 把等待也算進去，誤報用了 728 分鐘）。用掉一半時叫醒一次（`stage:"half"`），用完時再叫醒一次（`stage:"spent"`）；事件附 `docBudget:{stage,startedAt,devMinutes,budgetMinutes,usedMinutes,basis,estimate}`。同一份預算每一級只叫醒一次，`startedAt` 或 `minutes` 改變才算新預算；限速等待中或等使用者核准時不發。
- `instruction_overdue`、`permission_review`、`permission_changed`、`automation_found`、`login_expired`、`rate_limit_reset`、`platform_error`、`executor_model`：見[下節](#指令期限權限模式排程登入限速儀表板與暫停)。

事件附 `pace`（每個在途包的開始時間、扣掉睡眠後的經過分鐘、睡眠分鐘、基準分鐘、比值、是否已做完、程序是否還活著、執行端與監督各自算的基準及是否差超過一半、子代理已輸出 token、最後活動時間、本場各模型實測每秒輸出 token）、`executorBlocked`、`machineSlept`、`overdue`、`nearOverdue`、`baselineMissing`、`processStalled`、`resourceUnderused`、`failedCommands`、`declaredWaitMinutes`、`lastDecisionAt`、各類最後活動時間與尚未確認的送達。`clock.jsonl` 每筆另列 `open`：當下仍未解決的問題，包括已通報過的，去重只決定要不要喚醒模型。等待到期的 `continue` 事件帶 `dueAt`（到期時間）與 `declaredAt`（宣告時間），`at` 是事件產生時間。

每次喚醒的模型回合都會重讀整段監督對話的快取（GDB 實測每次呼叫約 47.5 萬 token），所以處理步驟要少：① `supervise.cjs context RUN EVENT_ID` 一次取得事件、brief（監看狀態、各包速度、執行端最後幾段話、派工現況與最近決策）、授權來源與 event-review 規則，不逐檔探查，需要時再讀相關原始證據；② 同一個 Bash 先跑 `progress-preflight`（progress_review 事件）再寫決策並執行 `decision`；需回訊時在 preflight 後、decision 前送原生訊息；③ 同一則回覆並行送出背景 `claude-watch.cjs RUN` 與 `supervise.cjs status RUN --wait-active 10`（brief 的 `status.hold` 為 false 時，同一則回覆再加背景 `claude-hold.cjs RUN`，即 context 的 `holdArgv`）；④ 回報。

AI 時程基準＝預估輸出 token ÷ 本場同模型實測每秒輸出 token，加上已量測的工具時間（完整測試、部署等）。`scripts/pace.cjs status RUN` 列出在途包與基準；`pace.cjs estimate RUN --model <模型> [--tokens N] [--tool-minutes M]` 產生快照用的基準。本場同模型已完成的子代理少於 3 個時，用技能內建的實測預設值。不用人類開發經驗估時；執行端寫進派工快照的基準，監督以同一公式重算覆核，差超過一半先請執行端說明依據。

先核對實際工作：子代理是否仍在輸出、輸出速度、測試與程序紀錄。決策前執行 `supervise.cjs progress-preflight RUN EVENT_ID`：`silence`、`wait_changed` 類事件遇到執行對話的新活動即過期；`overdue`、`baseline_missing`、`process_stalled`、`repeat` 本來就是為忙碌中的執行者設計，仍核對對應問題，不因新活動過期；STOP 一律優先。落後、重複或證據不足時用 reply，附 progressCheck.evidence、finding、guidance；guidance 是已授權範圍內的具體加速建議，例如拆包並行、只跑受影響測試、停止重試改換做法、先收回整合已完成成果，實際原生訊息必須含 guidance。進度正常時用 observe，附 reason、progressCheck.evidence、finding，不傳訊、不打斷執行者；`silence` 類事件的 observe 仍須依下段保存 wait。

只剩已核對的等待時用 observe，填 reason、progressCheck.evidence、finding 及 `wait:{kind:"user_approval",conditions:[]}`，等使用者核准時另填 `dependsOn:[{"id":"<未通過條文 ID>","pendingKey":"<待決帳 key>","reason":"<為何依賴>"}]`（每個 FAIL／PENDING／INCONCLUSIVE 條文都列到、對應待決項仍未決、且沒有可派工作包，閒置與整點提醒才靜音；有條文不依賴它就改用 reply 交辦那些工作）；外部結果用 external_result，必須列允許根目錄內的條件檔 conditions:[{path,sha256}] 或有原訂期限來源的 resumeAt。尚未出現的結果檔 sha256 填 null，不自行新增期限。決策後重掛唯一背景 watcher；它繼續讀執行事件、使用者在監督對話的新答覆及條件檔，使用者答覆、條件檔變動或既定期限到達立即解除等待並以 `wait_changed` 查核。監督自身的工具輸出或結束回合不解除等待，也不催促同一條未變核准。執行端自己有新活動也會解除等待，但只記錄、不查核：背景程式在 run 的 `wait-releases.jsonl` 記一行，靜默計時從這次活動重新起算，落後、閒置、整點等其他時鐘照沒有等待時運作，結果、提問與阻塞仍由執行端的事件送達（2026-11-17 工區 E 查核 112、114 與 A WebRPA 16～18：監督交辦後執行端一開工就被叫回來查核，格式又要求附 wait，只能補一個一小時後到期的外部等待）。`wait_changed` 查核當下執行端正在工作（事件 `executorWorking` 為 true）時，`observe` 不必附 wait。

**面板不替監督打字**：狀態面板 mod（`claude-code/plugins/lt-status`）只顯示監看狀態。它跑在監督對話自己的程序裡，對話被 App 暫停時它也一起停；2026-10-08 加的 3 分鐘代打字備援，遇上 3 次暫停 0 次觸發，另有 2 次在監督已在驗收時誤觸發，所以拿掉，改用開頭的保持載入消除暫停的原因。

**外部送訊**：觀察者或其他對話要傳訊給進行中的監督或執行對話時，只用會排隊的桌面原生傳訊。對方忙碌時會等它這輪結束才送達；直接插入的跨對話傳訊會中斷對方正在跑的工具呼叫。

背景接收須保持運作，不因減少模型回合停止監看；避免為 idle watcher 外包會定時殺掉接收器的 timeout 命令。使用當前 App 真正支援的長期背景工具及事件完成通知，核對 status.active。若平台強制終止背景工具，據實記錄失效與原生交接途徑，不能保證 App 內部的喚醒，不能另建定時模型 heartbeat 或改由 CLI 代替桌面主線。

**監看中斷推播**（使用者 2026-10-29 定案）：開工時跑 `node <installed-skill>/scripts/watch-guard.cjs status`，`loaded` 不是 true 就跑一次 `watch-guard.cjs install`。這是系統排程（launchd 每 3 分鐘，不叫模型），接收器啟動時把 run 登記給它。接收器應該在跑（phase 為 watching）卻已不在，或停在 error，滿 10 分鐘就由 `watch-health.cjs` 用「Jay的小秘書」推一則「【開發任務中止，需要開啟查看】…請打開監督對話查看」，並在儀表板最上方標示；同一次中斷只推一則，恢復時再推「【已恢復，不用處理】」。接收器在事件交出後依設計結束（awaiting_decision），這段不算中斷。推播設定（鑰匙圈金鑰、`~/.config/long-task-supervisor/notify.json` 收件對象）不寫進 run 或技能 repo，訊息不放按鈕。推播給使用者本人不算對外發送：任務禁令或 `LONG_TASK_NOTIFY_DISABLE` 都不關閉正式 run 的推播，這個開關只在測試用暫存目錄有效（2026-11-06～08 GDB 監看以這個開關啟動，6 則題目推播都沒送出）。使用者層的開關也放在 `notify.json`，升版不會覆蓋：`questionPush`（題目推播，預設關，使用者 2026-11-23）只關題目推播，監看中斷與恢復推播一律照送。系統排程不能替監督重掛接收器；監督每次處理完事件、結束回合前，照舊確認 `status.active` 為 true。

## 原契約、使用者修訂與舊 run 接入

鎖定來源完成正式版本歸檔後，只有內容雜湊完全相同時可用 `supervise.cjs relocate-sources RUN INPUT.json` 登記精確搬移。輸入逐項綁定原絕對路徑、歸檔後絕對路徑與原 SHA-256；歸檔檔案必須位於 run 的允許根目錄。這只處理檔案搬移，不改契約內容、驗收條文或授權；不得用同名搜尋、未綁定候選或不同雜湊代替原來源。

先讀 [授權承接](authorization.md)，核對真實使用者原文。`supervise.cjs effective-contract RUN` 輸出原契約加已核准修訂的有效範圍、排除項、授權更新及 contractStateSha256。監督、執行、派工查核和最後接受都讀同一有效範圍。

在原監督的安全停點（無 pending、無 inflight、舊 watcher 與 dispatch writer 已退出，STOP/accepted/stopped 不改）用 `supervise.cjs amend RUN INPUT.json` 登記修訂。使用者的修訂與授權收到就登記，不等下一個事件，也不只存成檔案或寫在決策帳（那樣換 run 續接、壓縮後的程式與執行端授權表都讀不到）：正在處理事件時，在 `decision` 之後、重掛接收器之前登記；接收器在跑時，先用 TaskStop 停掉它、確認它的 PID 已退出（停掉時若剛交出事件，先處理該事件），立刻登記，再重掛唯一一個接收器；保持載入不是寫入者，不必停。它回答或解決的待決項列在同一份 INPUT 的 `pendingKeys`，登記時一併以修訂 ID 結案；登記後才把授權交給執行端。INPUT 含 id、原 contractSha256、authority:{role:"user",quote:"逐字原話",locator:"原對話訊息／文件位置",at:"來源時間（含日期、時間與時區的 ISO，例如 2026-11-10T08:48:00+08:00，不晚於現在）",source:{path:"允許根目錄內的原文快照",sha256:"實算雜湊"}}、changes:[{id:"原條文ID",action:"exclude/replace/restore/add"}]。replace 另填完整 requirement、verify；add 新增條件，id 不得與既有條文重複，同樣必填 requirement、verify；授權更新用 action:"authorization"、固定 id、scope、instruction；選填 `pendingKeys`（見[待決帳](#待決帳)）。代理提案不能冒填 role:user，來源檔須含原話，語意與操作範圍由監督實際查原對話核實。工具只檢查來源完整性，不能證明任意檔案作者真是使用者。

修訂另存不可改寫的 contract-amendments.jsonl，保留原 contract.json；遺失、變動、衝突皆先對帳，不清檔重置。接受決策必須帶當前 contractStateSha256，結果只對有效條文逐條 PASS；排除項明列 EXCLUDED 及核准來源，不能偽填 PASS。

### 換 run 續接同一任務

同一任務改由新 run 續接（Codex 長任務搬到 Claude、換監督或執行對話）時，`input.json` 不填 `contract`，改填 `inheritFrom:"<舊 run 絕對路徑>"`。`init` 原樣複製舊 run 的 `contract.json`、`contract-amendments.jsonl`、`source-relocations.json` 與 `pending-decisions.json`，逐項重算原契約來源與每筆修訂的使用者原文快照；任一份遺失、變動或不在 `allowedRoots` 內，一次列出全部問題並拒絕，不建新 run 目錄；舊 run 的接收器、派工寫入、契約更新或 Codex 的 run-watch 父程序仍在跑也拒絕。建立後新 run 的 contractStateSha256 與舊 run 相同，`binding.json`、`authorization` 附 `inheritedFrom`（來源 run、平台、修訂 ID、授權 ID），`init` 回 `inherited` 摘要；舊 run 原地保留，不改不刪。不要拿 `effective-contract` 的輸出重寫新契約：修訂的原話、定位與雜湊會消失，新 run 登記第一筆修訂後，寫進契約的授權也會被蓋掉，所以帶 `authorizationUpdates`、`excluded` 或 `contractStateSha256` 的 `contract` 會被拒。`inheritFrom` 只用於同一任務；新任務自建契約，不自動繼承舊任務的授權。登入清單不隨 `inheritFrom` 帶過來：換 run 前照 SKILL 啟動第 1 步重新預檢，`loginSites` 填這次實測的清單（2026-10-13 GDB 的 v117 run 沒有登入清單，整場沒有任何登入檢查）。

`inheritFrom` 只帶得走已登記的修訂與授權。init 之後、掛接收器之前（這時就是安全停點）依序：① 核對舊監督的決策帳與舊 run 目錄，舊版技能只存成檔案、沒登記的使用者授權（例如 `Jay*.md`、user-approval／user-update 檔），逐份回原對話核對原話後，在新 run 用 `amend`（action:"authorization"）補登，來源指向舊 run 的原文快照（2026-10-13 GDB 搬家只帶有效契約，漏了 6 份授權原文，新監督因此一直轉問使用者）；② 本次換 run 的使用者原話同樣登記；①② 的每筆 `amend` 用 `pendingKeys` 一併結掉承接來的待決帳中被它解決的項目；③ 再 `attach-acceptance`、掛接收器與保持載入，把 run 路徑交給執行者，要求它先讀 `supervise.cjs authorization RUN` 同步授權表。

舊 run 的結果帳用 `supervise.cjs attach-acceptance RUN ACCEPTANCE.json` 接入。原執行者準備目前實際候選與逐條狀態，涵蓋有效條文及 EXCLUDED 項；未測 PENDING，已跑但不足判定 INCONCLUSIVE，缺口 FAIL／BLOCKED，不能憑執行次數補成 PASS。工具保存結果歷史、保留既有派工快照與條文，最後才標記 acceptance 已接入。若已有歷史不得清空或覆蓋舊實測。

接入後原監督與執行者都讀回有效契約、摘要與新規則，再以原游標、pending、receipt 續接唯一 watcher；安裝檔案一致不代表現役已切換。不得由另一對話直接改 live run，也不自動清除 STOP。

## 指令期限、權限模式、排程、登入、限速、儀表板與暫停

以下都由背景程式不呼叫模型地查核，有問題才產生 `progress_review`；處理方式見[單次事件處理](event-review.md)。

- `instruction_overdue`：監督送出 reply／reject 後開始計時，期限是 decision 的 `instruction.deadlineMinutes`（1～240），沒填則 30 分鐘，扣掉電腦睡眠。instruction 有 `done`（格式見 formats）時，done 列的動作要在送出之後全部做到才結案；沒有 done 時，期限內只要執行端有完成回合，或派工快照的 `updatedAt` 晚於送出時間，就算有動靜。逾時發第一次（`misses=1`），再過一個期限發第二次（`misses=2`），之後不再追這則。只差使用者核准期間不發逾時通知，但有動靜照樣結案，核准等待解除後不會把已完成的指示誤報為逾時。
- 即時測試通知：區段表 `liveTests` 約好的時段（`supervise.cjs live-test RUN <檔>` 登記，檔案 `{"segment":"S1","id":"B7-login","at":"<含時區的 ISO 時間>","quote":"Jay 約時段的原話"}`），開始前 30 分鐘（使用者 2026-12-04 選 2A）由整合線的背景程式通知 Jay，同一個約定只送一次，紀錄在 `RUN/live-test-notices.jsonl`。Codex 送 Veda 背景執行序，Claude Code 用小秘書推播，都和停住通知走同一個通道。
- `permission_review`／`permission_changed`：權限模式本身不代表拒絕，不因 `auto` 叫醒；開工那一次權限檢查（`brief.executor.settings.fullAccess` 為 false 時請使用者切成略過權限，只問一次）以外，不要求使用者切換。工具結果確實出現自動模式分類器拒絕時，依工作項目去重並產生 `permission_review`；事件列出安全摘要、原始 transcript 路徑、列位置、工具呼叫 ID 與雜湊，監督依原始紀錄核對實際理由。暫時無法檢查安全性不等於拒絕。權限設定由使用者掌握，監督不得自行切換或繞過拒絕；確需本人處理才登記待決，其他工作續行。已處理的拒絕後若觀察到切成 `bypassPermissions`，才發 `permission_changed`。
- `automation_found`：監督或執行對話出現 `turnOrigin=scheduled` 的回合（由排程送進來的）。scheduled-tasks 排程用工具設成停用（不刪除），並告訴使用者名稱與原因；對話內的 `/loop` 或 cron 沒有停用選項，只告訴使用者名稱與原因，由他決定是否停掉，監督不自行刪除。
- `login_expired`：`RUN/login-sites.json`（init 依 `loginSites` 寫入）列出本任務會用到的每個登入，格式 `{"sites":[…]}`，每筆是下列其一。網站：`{"name":"網站名","url":"https://…","loggedOutPattern":"登出時網址或標題會出現的正規式"}`，用 chrome-relay 在使用者已登入的 Chrome 另開背景分頁，讀落點網址與標題後只關閉該分頁。非瀏覽器的登入或權限（CLI／API token、ssh、MCP 授權、測試身分、chrome-relay 連線等）：`{"name":"名稱","check":"唯讀檢查指令"}`，在系統暫存目錄以 `/bin/sh -c` 執行，60 秒逾時，輸出一律丟棄、不寫進 run 目錄；結束碼 0＝有效、1＝已失效，其他（126／127 找不到指令、當掉、名稱打錯被攔下）或逾時＝檢查本身出錯（`error`），不當成登出。只有確定是認證失效才回 1，連不到主機、逾時、名稱解析失敗等回其他碼：ssh 的 255 同時代表金鑰被拒與連不到主機，要看輸出分辨，例如 `out=$(ssh -o BatchMode=yes -o ConnectTimeout=10 deploy@host true 2>&1) && exit 0; case "$out" in *"Permission denied"*) exit 1;; *) exit 3;; esac`（2026-10-15 GDB 的 ssh 檢查把 255 一律當失效，防火牆擋下直連的逾時被判成登出）。指令只讀狀態：不呼叫模型、不開登入視窗、不寫資料，也不把 token 寫在指令裡；用不會被管線吃掉錯誤的寫法，例如 `out=$(CLAUDE_CONFIG_DIR=$HOME/.gateway-uat-clients/uat2 claude mcp get gateway) || exit 3; case "$out" in *Connected*) exit 0;; *) exit 1;; esac`（Claude CLI 設定檔裡的 MCP 授權以 `claude mcp get` 判斷，2026-10-13 GDB 的 uat2／uat3 已驗證）。Codex MCP 的 OAuth 是否仍有效目前沒有唯讀檢查指令（`codex mcp list` 只顯示 `Auth: OAuth`，代表權杖存在、不代表有效），是已知缺口，不寫成 check、也不宣稱有在看。兩種都可加 `login`（失效時怎麼恢復，給執行端或使用者看）。開工預檢與清單有變動後跑 `node <installed-skill>/scripts/login-check.cjs DIR`（init 前 DIR 是準備目錄，之後是 RUN）：不受每小時限制、立刻全部實測，印出 `needsAction`；目錄或清單不存在、格式不對時印原因並以 2 結束。它逐筆依序檢查（網站每筆最久約 2.5 分鐘，指令每筆最多 60 秒），登入多時用背景 Bash 或加長 Bash 逾時。背景程式每小時再全部實測一次，結果寫入 `RUN/login-status.json`；同一個登入每進入一種失效狀態（`logged_out` 或 `error`）通知一次，狀態換了再通知，恢復有效後重新計算；事件的 `loggedOut` 每筆附 `status`、`detail` 與 `login`。執行端以 `question` 交來新的登入（名稱、唯讀檢查指令、失效時怎麼恢復）時，監督補進這個檔並跑一次 `login-check.cjs RUN`。檢查只偵測、通知，不會自動續期登入。平台自己帳號的錯誤（例如執行對話回合的 401 OAuth 過期）屬 `platform_error`，不列在這裡。
- `rate_limit_reset`／`platform_error`（平台錯誤回合，2026-10-14 定案）：Claude 自己的重試（`system` 列 `subtype=api_error`）用完後，以一筆錯誤列結束回合：assistant 列 `isApiErrorMessage`、`error`、`model=<synthetic>`、`stop_reason=stop_sequence`，不是 `end_turn`，所以不會成為 LONG_TASK_EVENT（2026-09-23～10-14 全機 55 筆：`authentication_failed` 34、`server_error` 11、`rate_limit` 7、`unknown` 3）。限速且文字寫明重置時間（「resets 3:40am (Asia/Taipei)」或每週的「resets Oct 5 at 8pm (Asia/Taipei)」）時，執行端或其子代理撞到都由背景程式記下重置時間；監督與執行端用同一帳號，監督也被限，所以限速期間不叫醒模型，silence、overdue 等計時暫停；到重置時間才發 `rate_limit_reset`，附 `rateLimit:{since,until,basis,textSha256,source}`（原文留在來源）。執行端自己的紀錄在限速之後又有工作，等待就提前結束、不發 `rate_limit_reset`（2026-10-03 每一則寫明兩天後才重置的週限速，執行端都在 4～23 分鐘內恢復工作）。不換模型、不換帳號；桌面版同一帳號，改用 API key 會另外計費。其他錯誤（登入過期、連不到 API、伺服器錯誤、讀不到重置時間的限速，例如額度上限或「Server is temporarily limiting requests」）只看執行對話主線，發一次 `platform_error`，附 `platformError:{who,since,kind,status,textSha256,source}`（安全摘要及原始 transcript 定位，原文留在來源）：讀不到重置時間的限速（錯誤類別或原文含 rate limit、usage limit，或 HTTP 429）等錯誤後 2 分鐘（扣掉電腦睡眠）執行端仍沒有新的工作列才發，因為排隊訊息或背景工作通知常在 2 分鐘內先讓它恢復，恢復了就結案、不叫醒；其他錯誤不再等 2 分鐘，下一次每分鐘查核就發（使用者 2026-11-08：停下一律立刻交監督）。同一筆錯誤只通知一次；限速中或只剩等使用者核准（checked wait 的 kind 為 user_approval）時不發；暫停解除後重新計時。子代理的非限速平台錯誤由執行端自己重派，不叫醒監督。
- 模型與監看交接：Claude Code 使用原綁定的 Claude 桌面對話。接手時由新背景監看讀取該對話的實際活動與限速證據，依上述平台錯誤規則處理。Codex 的換模探測與切換只適用 Codex 對話，Claude 的桌面監看入口沒有對應的跨供應商換模操作。
- `executor_model` 比對兩個對話各自主線最近實際使用的 `message.model`。執行模型與監督不同，或已知執行推理為 low／medium，會提示一次並附 `executorModel.want.model` 和 Desktop 對話 ID。保留使用者的個別指定和已調高的推理，模型或推理調整從下一回合生效。監督尚無可確認的模型紀錄時，等其主線下次回覆再比對。
- 只有長任務進行時，監看才定期處理設有停用線的共用帳號。Codex 與 Claude Code 共用暫停紀錄和鎖。每輪先把受管理的帳號排除輪換，再用 OpenCodex 的獨立查詢取得週用量。每輪先讀 OpenCodex 最後一次人工設定，再以當週重置時間計算生效停用線。重置前 72 小時開始按剩餘時間從人工門檻逐步放寬到 100%，期間手動修改下輪重算。人工門檻由 OpenCodex 保管，生效值只記入監看紀錄並控制共用帳戶進出輪換。有效用量低於當下生效停用線才恢復輪換。達線、超線、讀取失敗或讀值已跨週，都維持或重新暫停。舊放行紀錄與已解除暫停的帳號都參與下輪複查。由使用者自行暫停的帳號繼續保留暫停。摘要區分當輪週用量達線、憑證到期或需要登入、以及額度查詢失敗。舊讀值標示時間且只供參考。OpenCodex 尚無暫停中續期入口時，憑證到期的 Claude 帳號繼續留在輪換池外。
- `監督儀表板.md`：背景監看執行中每分鐘更新 `RUN/監督儀表板.md`，包括監看狀態、保持載入、執行對話權限、限速、平台錯誤、等待中的指示、逐條驗收、在途工作與預估剩餘時間。剩餘時間只用派工快照中剩餘工作包的基準估算並寫明依據：剩下的包都在途且未超過基準時，取各包基準減已跑時間（扣掉電腦睡眠）最晚的一包；有還沒開跑（就緒或受阻）的包、沒填基準或已超過基準的在途包，就寫「未估」並列出這些包。不用每小時通過條數換算，因為多數條目要等部署後一起通過（2026-10-15 GDB 儀表板以通過率換算顯示 19.7 小時，監督估 5～6 小時）。開工時監督用桌面工具把它開給使用者看（例如 `mcp__ccd_view__show_pane` 的 file 窗格或 `mcp__ccd_host__open_in_editor`），查看不會叫醒模型。Claude 監看在每個事件後結束、由監督重掛，所以背景監看停止期間不會更新。
- 暫停與停止：`supervise.cjs pause RUN "<使用者原話>"` 寫入 `PAUSED.json`。暫停期間不送時鐘與派工事件，執行對話交回的真正事件照常處理；`supervise.cjs resume RUN ["<使用者原話>"]` 解除暫停並重新起算各時鐘。pause 與 stop 都要附使用者原話，程式核對這句話出現在監督對話本回合的真人輸入（`origin.kind=human`）或別的對話轉來的訊息（`origin.kind=peer`）中；壓縮摘要列不算，不符就拒絕。
- 等監督裁決：執行端回報即使標成 `progress` 或 `waiting`，內容在等監督裁決、決定或回覆時，背景程式改當 `question` 交給監督。等使用者核准的 checked wait（kind 為 user_approval）只有在 `dependsOn` 逐條寫明每個未通過條文依賴哪個仍未決的待決 key、且派工快照沒有可派工作包時，才不發 `no_event_hour` 和 `idle_with_work`；沒寫或沒寫全就照發（使用者 2026-11-13：「等我回覆期間，跟這沒關係的工作應該要求執行主線繼續做，而不是整個停下來等我」；A WebRPA 11/07～11/12 等他回覆時整條線停了 7.2 小時）。沒有驗收逐條表的舊 run 無從對照，照舊不發。
- 線上狀態：使用者 10 分鐘內在監督對話有真人輸入，`brief.user.online` 為 true，`brief.user.lastInputAt` 是最後輸入時間。brief 另有 `paused`、`executor.settings{permissionMode,model,effort}`、`reviewRejections`、`instruction`、`rateLimit`、`platformError`、`automations`、儀表板路徑、`pendingDecisions`（見[待決帳](#待決帳)）與 `eventQueue`（排在 pending 後面的執行端事件）。
- 本機容量：`~/.config/long-task-supervisor/capacity.json`（本機檔、不同步，數值由使用者決定）可設 `totalAgents`（全機受監督任務合計在途子代理上限）、`stagger:{batch,seconds}`（錯開啟動）、`heavySlots`／`heavyLongMax`／`heavyWaitMinutes`（重型工作名額，執行端 `test-run.py` 讀取；排隊超過 heavyWaitMinutes、預設 30 分鐘就照跑並註明）；缺檔或缺鍵就不合計、不錯開、不排隊。目前這台機器只設重型工作名額，子代理不合計、不錯開（使用者 2026-11-25：「重型工作已經鎖定的話其他子代理就是全面放寬」）。`machine.cjs status` 列出目前設定與各 run 在途數；每輪測試的耗時與排隊記在同目錄 `samples/heavy-<月>.jsonl`。守衛日誌超過 5MB 輪替、只留前一份。新增的高頻可重建檔（名額、日誌）放本機這個目錄，不放同步資料夾或 /tmp、不留兩份；狀態檔與證據留在原位（使用者 2026-11-16 定案）。
- 不監看整機資源（使用者 2026-11-18 定案：「技能裡面要監看資源這件事情完全拔掉，監督任務就是專注目標任務達成，系統的事情不要管」）：背景程式不取樣機器速度、swap、記憶體、開機天數或磁碟空間，不推播磁碟通知，brief 不帶機器狀態，電腦睡眠只從計時扣除、不叫醒監督。監督不盤點整台電腦、不提清理方案、不自訂空間或負載門檻，也不要求執行端加這類門檻，不因此停工、減派或延後派工。某一步真的因環境失敗（例如寫檔回報空間不足）時照一般失敗處理：回報寫明是哪一步、錯誤原文與已做到哪裡，不延伸成整機盤點。使用者定的固定名額（合計上限、錯開啟動、重型名額）與任務自己啟動的資源回收不屬於監看，照舊執行。（2026-11-18：v1.8.0 的磁碟提醒讓每個監督各自回報一次；其中一個監督自訂「低於 3GiB 先停住」的門檻擋下一個步驟，並四次送出清理表單。）
- 保持載入：Claude 桌面版不是按閒置時間卸載，而是在記憶體壓力下暫停沒有模型回合、也沒有背景指令在跑的對話（見開頭的 `claude-hold.cjs`）。保持載入是不呼叫模型的背景程序，不送保活回合。App 被關閉、電腦重開或對話被手動關掉時保持載入也會消失，只能在監督下次被喚醒時依 `status.hold` 補掛，這段期間不得稱持續監看；App 因同時開的對話數達上限而暫停對話時，是否也看背景指令，目前未實測。
- 壓縮：Claude 壓縮對話時，在同一份 transcript 寫入 `compact_boundary` 與 `isCompactSummary` 摘要列。摘要列不是送達證據、不是使用者新輸入，也不是 pause／stop 可用的原話；目前是否暫停、授權到哪裡，以 run 的 `PAUSED.json`、有效契約與決策帳為準。
