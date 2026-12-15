# 受監督的派工、驗收與結案

新案以 binding.workflowVersion = 11 辨識。兩平台採同一驗收順序。繼承舊案保留原契約、授權和有效證據。下列程式都在 long-task-supervisor/scripts，RUN 和輸入檔使用絕對路徑。

## 開案與修約

1. 先請 Jay 核對每條 mainPath（布林值）。非主動線寫 protectedBy 陣列，安全 safety、正式資料風險 production、對外承諾 commitment、法規 law 逐項列入，確實沒有才寫 []。限制條文標 restriction 並寫 premise。需要真實串接的條文在 verificationPlan 標 requiresIntegration，保留原 checkAt、sharedPaths、抽樣與真人驗收。核對原文、原始需求位置、預期動作和例外。程式切句索引只用來查漏，監督讀整條裁決。
2. 通則放 contract.principles，每筆 {id,quote,scope}。quote 是 Jay 原話，scope 列條文 ID 或 "*"。修訂、待決與答覆填 principleReview 陣列，逐筆 {id,result,reason}，result 為 match 或 conflict。前提有改列 changedPremises，並將所有依賴此前提的限制寫入 reconsidered，每筆 {id,reason}。每項 changes 附 replaces 說明取代或保留的機制。先核對實質衝突再修約。
3. 經程式送出的答覆、代決與修訂，凡有時間或門檻逐句附 bases 陣列，每筆 {sentence,kind,source}，分別引用 jay 原話、amendment 編號、dashboard 實測資料。提議用 proposal，程式加「監督提議、未經 Jay 決定」，不能用提議自行修約。instruction.deadlineMinutes 附 deadlineSource。改代決附 originalBasis。直接回答也遵守，監督讀原件核對語意。

## 諮詢與不合格

Codex 監督依本案授權建立本案專家對話，交代目標、可用資料及範圍。Claude Code 由主線或監督代開，先讓研究子代理選領域和題目，再帶原題詢問，將紀錄交還原研究代理。init 記 expertDesk {id,root,authorization}，root 是本案可回查紀錄的絕對目錄。技術專家管理人選、分診、查證、整合、問答和知識庫。不得把整套流程加在單一專家前後。

- 開案 priorArt、監督全案面及第 5 次品質不合格走完整諮詢。附原始需求、環境、契約、失敗原件和已試過的方向。consultation 填 {deskId,questionId,mode:"full",assistance,recommendation}。qaRecords 附相關問答，題號要能對上，收協答、獨立反證及適用的整合推薦。完整研究填 countercheck {record,verifiedPremises,nextPremise}。所有領域不適用才由研究代理查證並記 noApplicableDomain 及 GitHub 搜尋、找到的項目或差距。
- 第 1、3 次回原人原模型重做。第 2、4 次研究子代理依差距選一位領域專家，直接問。consultation 填 {deskId,questionId,mode:"single",domain,counterexample,method}，只收一份領域回答。不走分診、協答、反證專家、整合或免研究。若對端尚不支援就列受阻，不擅改完整諮詢。第 5 次由監督判，保留事項交 Jay。第 6 次研究後交 Jay，原有連續外因處理不變。
- 開案與研究查官方文件及 GitHub。可用 gh search 或 gh api search/...。查無適用項寫搜尋詞與差距即可。專家回覆缺「GitHub 現成做法」由原人補，不上網與反證協答免查。候選 reuse 附網址、版本、授權與最後更新，授權不明只借設計。
- 每次品質不合格的 failureBasis 逐條寫原條文、預期、實際、原件、owner 及 direction {approach,result,closedBecause}。主線用 rework.cjs direction RUN INPUT 依 {criterionId,attempt,direction} 補資料，不增加退件。派工與研究帶回 directions。連兩次同方向同結果就換類，重開寫 reopen {newEvidence,reason}，缺項由研究代理補，不阻斷小實驗。
- 研究只交根因、查證、選案和 passCondition。主線登記後派執行子代理，先量小實驗，expected 對齊 passCondition。通過才正式做。未過附指定版本的實跑回執與失敗證據，續同一 issueId。無法試做但有新證可取，寫 followup {question,previousFinding,nextEvidence}。首輪後最多追加兩輪。沒有實驗也沒有新證可取，寫 exhausted {whyNoExperiment,whyNoEvidence}，或額滿仍未解，交監督。主線不評研究信心。

## 派工與測試

先將工作包寫入 wp。每包明列業務規則、條文、依賴、輸入格式、例外、可改範圍、禁用操作、停止理由及證據。缺憑證停下交待決，不借更大權限，不印敏感輸出。派工與實際模型不得低於 Sonnet，發現違規交監督。登記在途前核對本案全部在途包。共用資源寫「種類:名稱」或「無」。同一工作區可同讀，有寫入就分開，明列的獨占資源仍獨占。受監督時派工指令完成比對，背景稽核補查。未成功登記前不得開始作業。

工作包多一行 [驗證規格]，其後放一行 JSON。rules、inputFormat、exceptions、forbidden 寫具體內容。protectSensitive 為 true。stops 是 {kind,when} 的陣列。六類為 production_data 正式資料、shared_environment 共用環境、safety_stop 安全、blocked 前置或資源受阻、out_of_scope 超出可改範圍、human_checkpoint 約定交人。只停受影響的操作。區段短測整場停下仍限前三類並附證據。產品錯誤記缺陷，其餘照跑。

同版測試在專用唯讀工作區執行，[工作區] 分行寫 path、worktree、base，狀態列 deliveryRole 為 test、commit 等於 base，規格標 dedicated，真實串接標 requiresIntegration。測試與獨立審碼可同版並行，實作另用工作區。先收齊可跑結果再集中修，從斷點及受影響處補驗。每次部署按實際讀回，預跑不算。專用環境由區段線補，共用環境由整合線補。

1. 未看過實作、舊輸出與歷史判定的測試代理，從派工生成資料。先執行 node verify-run.cjs RUN WP PLAN.json 固定題本 {author,blind:true,cases}，author 對應 handle。每題 {id,kind,input,target,steps,forbidden}，涵蓋 normal、boundary、error、mutation，變異在隔離環境。每步 {operation,expected,next}。預期拒絕寫 reject，真實相依標 requiresIntegration。補驗附原題本 resumeOf 和 impact。同一組條文可以換包補驗，未驗及缺陷保留原題號，補驗斷點和受影響項。原約要求同版全套時仍跑全套。
2. collect 的 testRun 寫 {planId,startedAt,before,after,ran,results}。跑前後版本都要對到 commit。逐題 {id,inputSource,target,calls,steps,effects,evidence}，每步 {operation,actual,next}。拒絕核對 rejectedBecause，錯誤附 defect，違禁副作用標 forbiddenEffect。受阻留 {id,blocked,reason,breakpoint}。零題、未打到目標、錯誤拒絕點均列未驗。generated 只證明獨立行為，修完用當版 real 上游結果補真實串接。保留首輪原件。跨線補件可在候選的 integrationProof 逐條附 {commit,inputSource:"real",upstream,effects,file}，file 列入該條原件，監督讀原件判讀。
3. 每份回報第⑤節「待判定發現」必填，collect 逐項填 findings [{observation,action,reason}]，無發現填 []。主線逐件選 defect、supervisor 或 dismissed 並說明理由。主線漏判自行補。原件缺欄用 verdict {kind:"format",reportId,missing} 留在途，原人原模型補，單獨記次。格式不折算品質退件。
4. 送件可附 citations，依條文列 {file,section,callId}。明列檔缺件由送件線補，空白、截短或段落疑點逐條提示，監督查原件。只缺附件就補附件。不得依檔名免驗、靠清單或小模型直接裁決。原契約、有效證據、當版真實串接與真人 QA 全保留。

## 監督與收尾

強制事件、異常和逾時優先。只有等待來源變動及一小時沒事件可留到下次叫醒併送。保留背景監看。先處理提問、送驗、線交件、授權、待決、本人處理及派工檢查。一般進度需要監督時標 needsSupervisor，有新交辦標 newAssignment。每次裁決附 laneClose {status,todo,handoffs,evidence}，status 為 working、waiting 或 closed。每筆移交 {item,to,receipt,criterionId}。核對派工、驗收、待辦、移交與裁決後才停自動續接，新增任務照常啟動。

履行原約必要測試、真人 QA，主動線及受保護項目通過後，監督才可提議結案。非主動線未完成項目不得寫 PASS，不設比例。每條在 results 標 DEFERRED，保留 method、expected、actual、evidence，附 backlog {progress,why,impact,workaround,revisit,action}。已知限制及上線觀察併入同一帳。用 node task-policy.cjs preview RUN DECISION.json 登記待確認，將所有原文、完成程度、證據、理由、影響、暫行方案、重看條件及建議列在對話。Jay 要求現在改就退原線，補驗後重列。確認才在裁決附 backlogApproval {bookId,confirmed:true,quote,at,review}，核對本人原話和時間。正式結案才存專案 .long-task/建構管理，同一產品下次開案列未結項目供 Jay 選。

主線回報採用項目、版本、模組、實驗及證據，核對知識回收回執。Codex 依授權通知本案專家對話封存並驗收結果，在裁決附 expertArchive {id,archived:true,receipt}，receipt 為本案回執檔，內含 id、archived、adoptions 陣列與 recovery。Claude Code 延用主線代開與回收。未授權不得對外傳送。
