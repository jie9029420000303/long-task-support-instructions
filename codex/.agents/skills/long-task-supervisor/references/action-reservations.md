# 動作授權、預留與實際開工

適用於 `workflowRevision=4` 的受監督任務。執行主線先拆出能獨立做的最小工作，再由監督核對授權、實際依賴和隔離。等正式交付才需要的前置留在正式動作。沒有獨立核准就維持原阻擋。舊案沿用既有契約和進度，新增細分動作前先確認適用範圍與換版授權。舊案照原流程以 mark 登記在途、collect 收件，`reserve`、`launch`、`cancel-reservation`、`resolve-start` 在舊案會拒絕。舊案收件不核對結果檔的 `attemptId`，舊案的 `STATUS` 自己帶了這個欄位也一樣。

## 先由監督核定

使用原本的 `node "$S/supervise.cjs" segments "$RUN" "$PLAN"` 更新完整區段表。保留其他區段、正式動作、硬前置及驗收要求。`S` 指向當版監督技能的 scripts，`RUN` 是實際執行線的 run，`PLAN` 是完整區段表檔案。這些路徑和下文檔案路徑都用絕對路徑。

- 區段的 `hardDependsOn` 保留真正擋整段的前置。動作用 `id`、`kind`、`criteria`、`authorization`、`requires`、`commit` 與 `scope`。一個可獨立派出的工作對應一項動作。多個動作可以對同一條文。準備及本地開發用 `develop`，共用環境實跑用 `sharedTest`，正式採認用 `accept`。正式採認由監督裁決，不能當作子代理工作。
- 沒有列動作的區段視為一項整段動作。`dependsOn` 與 `hardDependsOn` 列的區段都已通過或排除，這段才可派工、建置、部署前檢查、部署、回交共用環境實跑結果及採認。這幾處讀同一份前置判定。要讓其中部分工作先做，先由監督把這段拆成動作。
- `requires` 中的條文 ID 要有有效通過紀錄，`區段/動作` 要有該版有效原件。候選提交與動作登記分開。唯讀盤點有自己獲准的輸入時，可先派這項盤點。合併仍要另核合併權限、目標、提交和真正的前置。
- `scope.workspace` 填工作區絕對路徑，`scope.environment` 填已核准的環境，`scope.inputs` 逐項寫 `{path,sha256}` 供現場重算，`scope.outputs` 列交回原件的絕對路徑。`scope.editable` 照工作包列出實際可改位置，唯讀填空陣列。`scope.exclusiveResources` 列獨占的「種類:名稱」字串。需要共享名額時加 `scope.uses`，逐項填 `{key,units}`，同時在快照 `capacity.resources` 登記核實的 `{key,slots}`。
- Git 工作區的 `commit` 和工作包 `[工作區]` 的 base 填相同完整 HEAD。非 Git 工作區用 `sha256:` 加版本原件的 64 字元小寫雜湊，並在狀態填 `versionFile` 指向工作區內的版本原件。測試與審碼仍須填受驗 commit。
- 區段內尚未完成登記的共用實測動作指定 Git `commit` 時，建置、部署前檢查及部署只接受相同的候選。候選換版要先重核還要做的動作。已在自己版本完成登記的動作不限制之後的候選。`sha256:` 版本不是提交，不做這項比對。
- 主線在工作包明列 `[區段]`、`[區段動作]`、`[驗收條目]`、`[工作區]`、`[可修改範圍]`、`[共用資源]` 和 `[驗證規格]`。表頭列工作包依賴，狀態寫 ready、用途、環境及適用名額。安全或授權未核實時維持 blocked，寫明欠缺、責任人、依據與可解除條件。

## 主線預留，再交給原生平台

`STATE` 是含 wp 子目錄的狀態目錄。`BASE` 是首份有已核實總名額、來源及適用驗收逐條的快照基底。`ID` 是工作包識別。`STATUS` 是此次預計派工的 JSON 字串，依用途填 `purpose`、`environment`、版本、共享數量及適用的修正或測試資訊。新代理不填 handle，同一包交給原代理續做時填原 handle。

```sh
node "$S/dispatch.cjs" from-wp "$RUN" "$STATE" --base "$BASE"
node "$S/dispatch.cjs" reconcile "$RUN"
node "$S/dispatch.cjs" reserve "$RUN" "$STATE" "$ID" "$STATUS"
```

只在首次建立時傳入 `--base`。讀回 `eligible` 的解鎖順序，並行預留互不衝突的工作。順序依能解鎖的下游數，工作包依賴和動作的 `requires` 都算。`blocked` 每筆列出原因，`needs` 逐項寫缺什麼、由誰提供、哪一版、什麼事件能解除。受阻清單裡的包沿用自己寫的原因與 `kind`，動作核對不過時另附 `actionCheck`（核對的原因、等待類別與 needs）。預留只接受本線主責區段的工作包（區段表的 `lane`，沒寫就是 main），別線主責的包交給主責線派工，或請監督改分工。將每包回傳的 `attemptId` 分別保留為 `ATTEMPT`。預留已占用席位及資源，不代表子代理已建立。派出前逐包執行一次下列命令。

```sh
node "$S/dispatch.cjs" launch "$RUN" "$STATE" "$ID" "$ATTEMPT"
```

成功後由主線立即呼叫該平台的派工工具。交辦首句寫「工作包」和本包 ID，附上 launch 回傳的 `workspace` 與完整 `proofCommand`。需要前置結果時給原件路徑。交辦可以提到平行中的其他工作包，原件路徑帶別包 ID 也可以。代理讀回後，程式以許可連結認定它做哪一包，它提到的其他包不會列待核。還沒讀回的代理提到的每個包都會列待核並限制續派，所以要求子代理第一個工具呼叫就在此目錄執行該命令，保留完整 JSON 回傳，成功才做已核准工作。Codex 使用程式工具時須將命令輸出寫到工具結果，Claude Code 使用 Bash。主線不可代跑。命令會讀回實際工作區與版本，程式再從本線原生紀錄核實代理、回合、工具呼叫和回傳的回執。

將平台回傳的代理識別設為 `HANDLE`，沿用預留時的完整 `STATUS`。需要原先的實測時程基準時一併附上。

```sh
IN_FLIGHT=$(node -e 'const [s,handle,attemptId]=process.argv.slice(1); console.log(JSON.stringify({...JSON.parse(s),list:"inFlight",handle,attemptId}))' "$STATUS" "$HANDLE" "$ATTEMPT")
node "$S/dispatch.cjs" mark "$RUN" "$STATE" "$ID" "$IN_FLIGHT"
node "$S/dispatch.cjs" reconcile "$RUN"
```

## 中斷、收件與交付

- 每次先查 `reconcile` 的 `reservations`。每筆的 `reason` 是現況，`next` 是主線下一步要用的指令。執行者以代理為單位認定。代理某個回合的第一個工具呼叫跑了這張許可的讀回指令，就連到這張許可。同一代理之後的回合，包括主線追問、格式退補、重跑讀回、暫停後恢復，收件後也一樣，都算同一個執行者，提到本包不會再列待核。它做哪一包以連結為準，提到其他包不會讓它成為那一包的待核代理。一個代理只做一包，要它接別的包會在預留或登記時被拒絕，別的包改派新代理。不同代理連到同一張許可仍會擋下。禁止重送 launch、補造許可、手改紀錄或自動恢復暫停案。
- 尚未領取啟動許可時，用 `node "$S/dispatch.cjs" cancel-reservation "$RUN" "$ID" "$ATTEMPT"` 撤回預留。
- 預留後、登記在途前，契約、執行主線、工作包檔（`[狀態]` 行以外）或核定動作改了，`reason` 會是「預留後核定內容已變」，`changed` 列出改了什麼。這張許可不能再讀回或登記，已領許可也同樣用 cancel-reservation 撤回，席位和工作包隨即釋放。要續做就照新狀態重新 reserve 和 launch，工作包檔改過先跑 from-wp，已讀回開工的原代理續做時 `STATUS` 填原 handle，請它在新回合的第一個工具呼叫跑新的讀回指令，再 mark。`changed` 有「執行主線已換」時，原代理的原生紀錄在舊主線底下，新主線核對不到，原代理不能續做，產出不採用，要續做就改派新主線派出的新代理，`next` 和其他指令的退件也只寫這條路。不續做就請它停止，產出不採用。只有工作包檔被誤改時，改回原檔後原許可照常可用。
- 讀回許可的代理登記會被拒時，`reason` 是「讀回的代理不能登記」，`refused` 寫出代理和退件原因。程式用登記時同一套檢查判斷，包括這個代理已在做別包、原角色不符、修正包不是原作者，以及實際模型低於 Sonnet。這張許可也用 cancel-reservation 撤回，席位和工作包隨即釋放，這次 attemptId 作廢，這個代理的產出不採用。要續做就重新 reserve 和 launch，改派登記規則允許的代理，通常是新的子代理，請它在新回合的第一個工具呼叫跑新的讀回指令，再 mark。
- 不是上面兩種情況時，已領的許可不能撤回，照下一條處理。
- 已領許可後，回執遲到、暫停、重啟、讓席或登記失敗，都照 `reason` 處理。
  - 「已開工，待接回原代理並登記」用原 attemptId 和這個代理的 handle 補做 mark。
  - 「已讀回工作區，等待平台回執」等平台把工具結果寫進原生紀錄再查，不重派也不撤回。回執始終沒出現時，例如執行主線換了、原代理的原生紀錄在舊主線底下，或原生紀錄讀不到，主線查證讀回的代理已停止或無法接回後，用 resolve-start 的 abandoned 釋放。
  - 「代理已開工，讀回尚未成功」以及暫停期間被擋下的讀回，請同一個代理在新回合的第一個工具呼叫重跑讀回指令，成功後補做 mark。
  - 「代理已讀回，但讀回不是該回合第一個工具呼叫」和「同一許可有多個執行者，暫停交付」由主線核對，再用 resolve-start 的 executor 指定工具結果裡有這次讀回回執的代理。
  - 「啟動結果未知，保留原名額」先查平台有沒有建立代理。有就請它在新回合的第一個工具呼叫重跑讀回指令。確認沒有建立任何代理，才用 resolve-start 的 not-started 釋放名額和工作包。查不清楚就保留，其他無衝突工作照常進行。
- 原生平台可以在技能外直接建立對話，本流程無法事前攔截該操作。背景讀回原生紀錄時，帶 `agents` 的列是待核的工作包，每包每種原因一筆，`agents` 列出所有待核代理，`turns` 逐筆列出代理與回合。主線查證前對應工作包限制續派及交付。缺可讀的原生紀錄或工作包識別時仍需主線核實，不能宣稱已完整對帳。
  - 「平台已開工，查無本次啟動許可」是沒有連到任何許可的代理提到本包，例如技能外建立的代理、還沒讀回的代理，或已裁定不是執行者的代理。連到本包許可的代理在許可領取前就提到本包，也列在這一項。
  - 「原代理在讀回前已有活動」是同一代理在讀回成功前就提到本包。
  - 「已收回或作廢的啟動許可仍有活動」是已收件或已作廢的 attemptId 又被使用。收件或作廢之前已連上的回合照常算原執行者。
  - 工具結果有某次讀回回執的原執行者用 executor 接回。不是本包執行者的代理，例如只是提到或引用本包，或已停止且產出不採用，用 not-executor 記下。
- 主線裁決用下列指令。`DECISION` 是 JSON 字串，`reason` 寫查證經過與結論，`evidence` 至少列一項，原件寫絕對路徑（程式記下雜湊），其他寫文字說明。程式先讀同一份原生紀錄核對，不符就拒絕。裁決紀錄留在任務目錄的 `action-start-resolutions.json`。

  ```sh
  node "$S/dispatch.cjs" resolve-start "$RUN" "$ID" "$DECISION"
  ```

  - `{"decision":"not-started","attemptId":"…","reason":"…","evidence":["…"]}` 用在領了許可但確認沒有代理開工。原生紀錄沒有任何回合帶這個 attemptId、領許可後沒有代理提到本包、工作區也沒有被讀回，才會釋放名額和工作包。這個 attemptId 隨即作廢，讀回指令會拒絕，之後帶它的活動列為待核並限制交付。要派就重新 reserve。
  - `{"decision":"executor","attemptId":"…","agent":"<handle>","reason":"…","evidence":["…"]}` 用在確認原執行者。代理的工具結果必須有這次讀回的回執，已登記時只能是登記的那個代理。其他連到這張許可的代理，以及這個代理尚未連上的回合，都列為已核。之後補做 mark，已登記就照常收件。
  - `{"decision":"not-executor","agent":"<handle>","reason":"…","evidence":["…"]}` 用在確認這個代理不是本包的執行者，它在本包的待核回合列為已核。持有本包讀回回執的代理不能用這個裁決。代理已停止而許可還開著時，先用 not-executor 記下，再用 not-started 釋放。
  - `{"decision":"abandoned","attemptId":"…","reason":"…","evidence":["…"]}` 用在工作區已讀回、平台回執始終沒出現，主線查證後確認讀回的代理已停止或無法接回。代理是否停止由主線判斷，`reason` 寫查證經過。程式只核對欄位與證據，以及這張許可確實停在「已讀回工作區，等待平台回執」，回執已出現或還沒讀回都會拒絕。通過後席位和工作包隨即釋放，這個 attemptId 作廢，讀回指令和 mark 都會拒絕，帶它的結果檔一律拒收，讀回的代理產出不採用。要續做就重新 reserve 和 launch，改派新代理，執行主線換了就派新主線的新代理。
  - 每次裁決只涵蓋當下列出的回合，同一代理之後的新回合仍會讀取。
- 結果檔 `RESULT` 的頂層必須帶產出這份交件的那次派工的 `attemptId`。沒帶的結果檔會被退回，訊息要求照那次派工的回執補上後重跑 collect，那次派工已撤回或作廢時不會採用。帶別次（已撤回、作廢或先前收過的）attemptId 的結果檔一律拒收，工作包已離開在途也一樣，這包目前的派工照常進行。兩種退件訊息都不印工作包目前的 attemptId。依收件規則保留原件、裁決及發現，採用的輸出列入 evidence 或 resultEvidence。執行 `node "$S/dispatch.cjs" collect "$RUN" "$STATE" "$ID" "$RESULT"`，再查 reconcile 並立即補派。換動作、版本、授權或工作區前先收件、重核分工後更新工作包，再從預留開始。同人同包也要新嘗試，純心跳沿用原回合。
- 已收件的包要原代理續做時，reserve 的 `STATUS` 填原 handle，launch 後請它在新回合的第一個工具呼叫執行讀回指令，再 mark。V4 案件不用 `resume-observed`，指令會拒絕。
- 狀態帶 `segmentAction`、`purpose` 或 `attemptId` 的工作包，以及條文屬於有動作區段的工作包，都要經本次 attemptId 的 collect 才能進 returned 或 completed。之後在 returned 與 completed 之間移動沿用同一個 attemptId，區段、動作和條文也要和派工時相同。要改就退回 ready、重核分工，再從預留開始取得新的 attemptId。退回重做同樣要重新預留。handle 改成 `main` 或 `resource:` 同樣拒收。主線自做與資源代號只用於動作表以外、沒有 `purpose` 的工作。
- 登記指定動作時，`RECEIPT` 檔填 `action`（區段/動作）、`attemptId`、`commit`、`evidence`（原件絕對路徑陣列）。由主責線或監督執行 `node "$S/supervise.cjs" segment-action "$RUN" "$RECEIPT"`。有效採用的輸出與實際版本須相符。登記後查 reconcile 並立即補派，監督代為登記時一併告知執行主線。跨線交接另追到下游接手，正式條文逐條送審。
