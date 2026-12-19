# 受監督的派工、驗收與結案

正式流程為 binding.workflowVersion = 11，新案另有 workflowRevision = 4。兩平台採同一驗收順序。繼承舊案保留原契約、授權和有效證據。下列程式都在 long-task-supervisor/scripts，RUN 和輸入檔使用絕對路徑。

## 開案與修約

1. 先請 Jay 核對每條 mainPath（布林值）。非主動線寫 protectedBy 陣列，安全 safety、正式資料風險 production、對外承諾 commitment、法規 law 逐項列入，確實沒有才寫 []。限制條文標 restriction 並寫 premise。需要真實串接的條文在 verificationPlan 標 requiresIntegration，保留原 checkAt、sharedPaths、抽樣與真人驗收。核對原文、原始需求位置、預期動作和例外。程式切句索引只用來查漏，監督讀整條裁決。
2. 通則放 contract.principles，每筆 {id,quote,scope}。quote 是 Jay 原話，scope 列條文 ID 或 "*"。修訂、待決與答覆填 principleReview 陣列，逐筆 {id,result,reason}，result 為 match 或 conflict。前提有改列 changedPremises，並將所有依賴此前提的限制寫入 reconsidered，每筆 {id,reason}。每項 changes 附 replaces 說明取代或保留的機制。先核對實質衝突再修約。
3. 經程式送出的答覆、代決與修訂，凡有時間或門檻逐句附 bases 陣列，每筆 {sentence,kind,source}，分別引用 jay 原話、amendment 編號、dashboard 實測資料。時刻與日期前面緊接英文字母或數字，或前面是英文字母加 - 或 _ 時，算識別碼的一部分，不必附來源，例如 sha256:04a5…、提交縮寫、claude-haiku-5-5。時刻後面只有緊接數字才算識別碼，3:30pm、10:00Z 仍要附來源。日期後面緊接英文字母、數字、- 或 _ 時也算識別碼，例如 UUID 裡的 7530-8dca（V4 S4-2）。提議用 proposal，程式加「監督提議、未經 Jay 決定」，不能用提議自行修約。instruction.deadlineMinutes 附 deadlineSource。改代決附 originalBasis。直接回答也遵守，監督讀原件核對語意。

## 諮詢與不合格

Codex 監督依本案授權建立本案專家對話，交代目標、可用資料及範圍。Claude Code 由主線或監督代開，先讓研究子代理選領域和題目，再帶原題詢問，將紀錄交還原研究代理。init 記 expertDesk {id,root,authorization}，root 是本案可回查紀錄的絕對目錄。技術專家管理人選、分診、查證、整合、問答和知識庫。不得把整套流程加在單一專家前後。

- 開案 priorArt、監督全案面及第 5 次品質不合格走完整諮詢。附原始需求、環境、契約、失敗原件和已試過的方向。consultation 填 {deskId,questionId,mode:"full",assistance,recommendation}。qaRecords 附相關問答，題號要能對上，收協答、獨立反證及適用的整合推薦。完整研究填 countercheck {record,verifiedPremises,nextPremise}。所有領域不適用才由研究代理查證並記 noApplicableDomain 及 GitHub 搜尋、找到的項目或差距。
- 第 1、3 次回原人原模型重做。第 2、4 次研究子代理依差距選一位領域專家，直接問。consultation 填 {deskId,questionId,mode:"single",domain,counterexample,method}，只收一份領域回答。不走分診、協答、反證專家、整合或免研究。若對端尚不支援就列受阻，不擅改完整諮詢。第 5 次由監督判，保留事項交 Jay。第 6 次研究後交 Jay，原有連續外因處理不變。
- 開案與研究查官方文件及 GitHub。可用 gh search 或 gh api search/...。查無適用項寫搜尋詞與差距即可。專家回覆缺「GitHub 現成做法」由原人補，不上網與反證協答免查。候選 reuse 附網址、版本、授權與最後更新，授權不明只借設計。
- 每次品質不合格的 failureBasis 逐條寫原條文、預期、實際、原件、owner 及 direction {approach,result,closedBecause}。主線用 rework.cjs direction RUN INPUT 依 {criterionId,attempt,direction} 補資料，不增加退件。派工與研究帶回 directions。連兩次同方向同結果就換類，重開寫 reopen {newEvidence,reason}，缺項由研究代理補，不阻斷小實驗。
- 研究只交根因、查證、選案和 passCondition。主線登記後派執行子代理，先量小實驗，expected 對齊 passCondition。通過才正式做。未過附指定版本的實跑回執與失敗證據，續同一 issueId。無法試做但有新證可取，寫 followup {question,previousFinding,nextEvidence}。首輪後最多追加兩輪。沒有實驗也沒有新證可取，寫 exhausted {whyNoExperiment,whyNoEvidence}，或額滿仍未解，交監督。主線不評研究信心。

## 新案的派工與測試批次

1. 開工先讀有效契約、裁決及驗證計畫。監督先登記動作的輸入原件與版本、工作區、可改範圍、產出、獨占資源、環境、授權與必要前置。準備、開發、整合、交付分列。主線拆包前從下方量測報告讀同類包的等待和返工，確認實際可用名額。
2. 用 [派工與對帳](action-reservations.md) 先預留再啟動。由主線核對實際代理、回合、工作區、版本和工具活動。換包、動作、工作區、輸入或授權都重查。每次變更、退回、解除等待都重算下游，先派能解鎖更多工作者。未派列原因、負責人、原件及解除條件。中斷先核對原執行者，未知不重派。平台直接啟動的代理只能事後對帳，不得據此採認。
3. 技術專家用 `node expert-route.cjs prepare RUN INPUT.json`，輸入 deskId、questionId、callerId，照輸出模型、推理及首行 marker 派出。再用 `node expert-route.cjs verify RUN TICKET` 核實。採該案有效 expertModel 裁決，否則沿用呼叫者。未核實或不符交監督。
4. 依[測試批次](test-batch.md)由監督封存同版必測項、預期、環境、樣本及原件位置。依[逐題驗證](evidence-review.md)每題完成即留證。失敗時其餘可測項照跑。樣本影響傳到所有下游，同版真實重跑才能解除。缺題、受阻、未核實分列。原失敗保留。先核實失敗，有充分原件就沿用，否則交獨立者重現。可跑項目收齊，按根因合併，互不衝突的修正同時進行。提前解阻或阻止正式資料持續受損須核實例外與責任，整場停測仍限正式資料、共用環境及安全風險。
5. 同例和影響範圍重驗後，依[建置與部署](deployment.md)按核准目標和相同建置條件共用成品。失聯先讀回目標，結果未明不重試。實際部署成功仍須回歸、獨立審碼、逐條審查和原約真人驗收。監督展開矛盾、授權變更、證據不足及高風險項目，核對語意和例外，逐項填裁決。
6. 跨線用 `supervise.cjs cross-lane RUN JSON`，handoff 填 criterionId、commit、owner、reason、evidence。需轉交時由監督 relay，收件線依序 receive、take、complete，各附 key、commit 及該步原件。新案 handoff 的 commit 在登記時解析成完整提交，給收件線的通知也顯示完整提交。receive、take、complete 對不上交接時，訊息分開寫出是收件線、原件、條文還是版本變了，版本那一項寫出兩邊的值與應照抄的完整提交。共用審查的分線處置也記在跨線待辦，接手線照通知登記，知悉只要 receive，交辦與補驗依序 receive、take、complete，補驗完成另附 commit 與 outcome（PASS 或 FAIL）。等待來源列 upstream。長等待用 resource-ledger.py wait 的原截止與回執，180 分鐘先查 120 再追剩餘 60。收到 watch_outage 由綁定監督讀 context 核實實收。確認原監看已停、任務允許、平台可用且唯一接手才能重掛。

## 派工與測試

先將工作包寫入 wp。每包明列業務規則、條文、依賴、輸入格式、例外、可改範圍、禁用操作、停止理由及證據。缺憑證停下交待決，不借更大權限，不印敏感輸出。派工與實際模型不得低於 Sonnet，發現違規交監督。登記在途前核對本案全部在途包。共用資源寫「種類:名稱」或「無」。同一工作區可同讀，有寫入就分開，明列的獨占資源仍獨占。受監督時派工指令完成比對，背景稽核補查。未成功登記前不得開始作業。

工作包的 [驗證規格] 放唯一一個 JSON 物件，同行或換行均可。rules、inputFormat、exceptions、forbidden 寫具體內容。protectSensitive 為 true。stops 是 {kind,when} 的陣列。六類為 production_data 正式資料、shared_environment 共用環境、safety_stop 安全、blocked 前置或資源受阻、out_of_scope 超出可改範圍、human_checkpoint 約定交人。只停受影響的操作。區段短測整場停下仍限前三類並附證據。產品錯誤記缺陷，其餘照跑。

同版測試在專用唯讀工作區執行，[工作區] 分行寫 path、worktree、base，狀態列 purpose 為 test（程式產生 deliveryRole），commit 等於 base，規格標 dedicated:true，真實串接標 requiresIntegration。測試與獨立審碼可同版並行，實作另用工作區。先收齊可跑結果再集中修，從斷點及受影響處補驗。每次部署按實際讀回，預跑不算。專用環境由區段線補，共用環境由整合線補。

新案 workflowRevision 為 4 時，封題、實測原件、補驗、逐條審證依 [封題、補驗與逐條審證](evidence-review.md)。以下第 1、2 款為舊版欄位。

1. 未看過實作、舊輸出與歷史判定的測試代理，從派工生成資料。先執行 node verify-run.cjs RUN WP PLAN.json 固定題本 {author,blind:true,cases}，author 對應 handle。每題 {id,kind,input,target,steps,forbidden}，涵蓋 normal、boundary、error、mutation，變異在隔離環境。每步 {operation,expected,next}。預期拒絕寫 reject，真實相依標 requiresIntegration。補驗附原題本 resumeOf 和 impact。同一組條文可以換包補驗，未驗及缺陷保留原題號，補驗斷點和受影響項。原約要求同版全套時仍跑全套。
2. collect 的 testRun 寫 {planId,startedAt,before,after,ran,results}。跑前後版本都要對到派工的提交，可寫完整提交或能唯一對到該提交的縮寫。新案有測試批次，before、after 與每題原件的 commit 都照抄批次存下的完整提交。逐題 {id,inputSource,target,calls,steps,effects,evidence}，每步 {operation,actual,next}。拒絕核對 rejectedBecause，錯誤附 defect，違禁副作用標 forbiddenEffect。受阻留 {id,blocked,reason,breakpoint}。零題、未打到目標、錯誤拒絕點均列未驗。generated 只證明獨立行為，修完用當版 real 上游結果補真實串接。保留首輪原件。跨線補件可在候選的 integrationProof 逐條附 {commit,inputSource:"real",upstream,effects,file}，commit 寫候選的完整提交或能唯一對到它的縮寫，file 列入該條原件，監督讀原件判讀。
3. 子代理交回的每份回報第⑤節「待判定發現」必填，collect 逐項填 findings [{observation,action,reason}]，無發現填 []。主線逐件選 defect、supervisor 或 dismissed 並說明理由。主線漏判自行補。原件缺欄用 verdict {kind:"format",reportId,missing} 留在途，原人原模型補，單獨記次。格式不折算品質退件。主線自辦包（handle 為 main 或 resource:…）收件不要求 verdict 與 findings。
4. 送件可附 citations，依條文列 {file,section,callId}。明列檔缺件由送件線補，空白、截短或段落疑點逐條提示，監督查原件。只缺附件就補附件。不得依檔名免驗、靠清單或小模型直接裁決。原契約、有效證據、當版真實串接與真人 QA 全保留。

## 監督與收尾

強制事件、異常和逾時優先。只有等待來源變動及一小時沒事件可留到下次叫醒併送。保留背景監看。先處理提問、送驗、線交件、授權、待決、本人處理及派工檢查。一般進度需要監督時標 needsSupervisor，有新交辦標 newAssignment。每次裁決附 laneClose {status,todo,handoffs,evidence}，status 為 working、waiting 或 closed。每筆移交 {item,to,receipt,criterionId}，receipt 填回執檔的絕對路徑（以 / 開頭）或送訊回報的訊息識別（不含空白）。新案每筆移交必填 criterionId，evidence 裡以 / 開頭的路徑和回執檔都要真的存在，說明文字不要以 / 開頭。核對派工、驗收、待辦、移交與裁決後才停自動續接，新增任務照常啟動。

履行原約必要測試、真人 QA，主動線及受保護項目通過後，監督才可提議結案。非主動線未完成項目不得寫 PASS，不設比例。每條在 results 標 DEFERRED，保留 method、expected、actual、evidence，附 backlog {progress,why,impact,workaround,revisit,action}。已知限制及上線觀察併入同一帳。用 node task-policy.cjs preview RUN DECISION.json 登記待確認，將所有原文、完成程度、證據、理由、影響、暫行方案、重看條件及建議列在對話。Jay 要求現在改就退原線，補驗後重列。確認才在裁決附 backlogApproval {bookId,confirmed:true,quote,at,review}，核對本人原話和時間。正式結案才存專案 .long-task/建構管理，同一產品下次開案列未結項目供 Jay 選。

主線回報採用項目、版本、模組、實驗及證據，核對知識回收回執。Codex 依授權通知本案專家對話封存並驗收結果，在裁決附 expertArchive {id,archived:true,receipt}，receipt 為本案回執檔，內含 id、archived、adoptions 陣列與 recovery。Claude Code 延用主線代開與回收。未授權不得對外傳送。新案送結案裁決前，依[技能錯誤登記](runtime.md#技能錯誤登記)登記結案聲明、改版建議與監看事故歸類，收齊回執才能結案。


## 量測與回收

新案在開案、派工、逐題回報、部署、監看與審查時自動採集。資料根可用 LONG_TASK_TELEMETRY_DIR 指定在所有工作目錄以外。隔離驗收用獨立目錄。用 `node dashboard.cjs serve RUN` 檢視已登記任務，進度試算只供排查。任務是否已結束，監控中心和監督儀表板讀同一份監看狀態 `daemon-state.json`。已結案的任務顯示已結案，寫明背景監看隨之結束，不列入接下來的工作，也不要求核實。用 STOP 停止的任務寫出監看已停止。登記指向的任務目錄已不存在時，畫面寫明清除方法，用 `node dashboard.cjs unregister 任務代碼` 移除登記，監控中心不自動刪除登記。

- 背景補收用 `node telemetry.cjs collect --run RUN`，含原生來源與可核對的服務端帳。重送按原件去重，衝突留待核。測試批次同一題的衝突，在後續批次只補驗這題後結清。原生與服務端分列，工具回傳單列，共用或未知不可攤進每包。監督查到誤擋、錯放、漏測、再犯或漏登部署時，在裁決的 qualityFindings 附 kind、pkg、criterionId、evidence {path,sha256}，kind 依序為 false_block、false_pass、missed_test、recurrence、unregistered_deploy。
- `node telemetry.cjs report --run RUN --rolling-days 7` 比較近七天與前七天。省略 --run 看跨案，歷史以 --task 接留存識別。版本變更另查。實際並行要看工作原件的時間交集。只知道派出和收件，無法證明期間都在工作。
- 拆包前查 tasks[].cohorts。有可比樣本時用 `node telemetry.cjs feedback --run RUN --file INPUT.json`，填 lane、pkg、category、baseline 陣列（逐筆 lane 及 pkg）、adopted 布林、reason、change。只留去敏理由與改動，後續核對採用、等待、審查、返工和缺件，不由試算宣稱節省。
- 清理工作區前先執行 `node telemetry.cjs verify --run RUN --before-cleanup`，保留回執、來源摘要、任務識別及報告。未核實不得清理。原生用量原件已不在記下的位置時記 `source_missing`（找不到原件）並提醒 HOME 或量測設定要和採集時相同，還沒收下紀錄就不見的原件同樣擋下。原件還在但沒有讀取權限或讀取失敗時記 `source_unreadable`（原件讀不到），不提醒 HOME，兩種都擋清理。程式從頭就找不到紀錄檔的對話記 `transcript_missing`（找不到紀錄檔的對話）並擋清理。訊息逐一寫出是哪個對話、程式去哪裡找過與找不到的原因，並提醒 HOME 與量測設定要和採集時相同。Codex 狀態資料庫讀不到時，這些對話開的子代理也列不出來。找回紀錄檔後再核對一次，程式重新採集就放行。確定這個對話本來就沒有紀錄檔時，由監督對話用 `node telemetry.cjs absent --run RUN --thread 對話識別或對話代碼 --reason 原因` 登記，原因只寫白話，不放網址、絕對路徑、帳號或密鑰。程式只收清單上的對話，同名紀錄檔不只一份、binding 指定了紀錄檔，或量測紀錄已收過這個對話的用量時，表示這個對話有紀錄檔，程式拒收並寫明處理方法，同一個對話只記一筆，登記存在量測留存區，清理後仍查得到，登記後放行，之後程式找到同名紀錄檔不只一份或 binding 指定了紀錄檔時，先前的登記不採認，照樣擋下。報告的 `missingTranscripts` 列出這些對話，登記被採認的附上原因，任務、各版本與週報的用量合計標上缺幾個對話（`missing.transcripts`），監控中心也寫明合計不完整（使用者 2026-12-19 原話「丙B，兩平台一起改，繼續把剩下的驗收做完發版」）。報告依角色、模型、共用與未歸屬等細分的合計不標缺件，要看缺了哪些對話讀 `missingTranscripts`。索引受損可用 `node telemetry.cjs rebuild` 從留存紀錄重建，再以 verify 重算。覆核本身不授權刪除。
