# 封題、補驗與逐條審證

適用於 `binding.json` 中 `workflowVersion` 為 11、`workflowRevision` 為 4 的任務。舊案沿用原契約與既有封存。以下從監督技能的 scripts 目錄執行，RUN、STATE 與檔案參數均用絕對路徑，WP 為工作包編號。

## 備題與正式封題

1. `node verify-run.cjs draft PLAN.json` 只檢查題目結構，回傳題號。可在候選確定前備題，沒有正式題本識別，也不列實跑。
2. 主線先登記測試包。使用專用唯讀工作區，核實測試者沒看過實作、舊答案和歷史裁決。實作者不可自驗。同包修正交原作者，原獨立測試者可補同版原題。開新包換人。
3. `node verify-run.cjs RUN WP PLAN.json` 回傳 `{id,at}`。正式題本填 `{author,blind:true,commit,cases}`，作者對上工作包 handle，commit 對上受驗版。首次 cases 涵蓋 normal、boundary、error、mutation。每題依下列欄位填寫，實際資料以契約為準。題本、題目與步驟只收這裡列出的欄位，多出或拼錯的欄位封題時會點名拒收。

| 欄位 | 內容 |
| --- | --- |
| id、kind、input、target、forbidden | 唯一題號、類別、輸入、要打到的目標、禁止的副作用 |
| acceptanceIds、dependsOn | 本題涵蓋的條文陣列、必須成功的前題編號陣列。包內只有一條文可略前者，無相依可略後者 |
| steps | 逐步填 `{operation,expected,compare,next}`。exact 比原值，number 比可明確解析的數值，semantic 留給監督閱讀完整原件、核對業務意義。以 observed 保留實測原值。number 題的 observed 填可解析的數字，例如 7，量詞、單位與說明寫在實測原件或日誌 |
| reject、requiresIntegration、sources | 預期拒絕時列實際應見理由。須真實串接時標 true。sources 是封題時固定的附件，列授權範圍內的絕對路徑陣列，範圍外的路徑封題時就拒收，實跑結果原樣帶回同一組。沒封附件的題目，結果仍要自附實測原件（見下方第 3 點） |

## 逐題留證與收件

1. 主線彙整所有題本交監督凍結本輪清單，執行 `node test-batch.cjs freeze RUN BATCH.json`。之後才實跑，保留實際開始時間、時區、版次。逐題寫原件，立即用 `node test-batch.cjs result RUN RESULT.json` 登記。原件路徑、題號、條文、相依、缺陷編號須與批次一致。
2. `node dispatch.cjs collect RUN STATE WP DELIVERY.json` 的 testRun 填 `{planId,before,after,startedAt,ran,results}`。planId 填封題回傳的 id，before 和 after 均為派工提交，可寫完整提交或能唯一對到該提交的縮寫，新案的 before、after 與每題原件裡的 commit 都照抄測試批次存下的完整提交，startedAt 填含時區的 ISO 8601 實際時間，ran 填實跑題數。可以外包一層 `{measured:結果物件}`，重複欄位須一致，不用重寫首輪。
3. results 每題填 `{id,target,inputSource,calls,effects,steps,evidence,sources}`。inputSource 為 real 或 generated，calls 是實際呼叫數，effects 是副作用陣列。steps 逐步寫 `{operation,observed,next}`，若另有 actual 須與 observed 一致。按實況附 rejectedBecause、failed、forbiddenEffect、defect，保留完整缺陷。number 題的 observed 無法解析成數字時收件退回，有量到數值就改填數字，沒有量到數值才寫 defect。原件已用 test-batch.cjs result 登記後要更正，由監督另開補驗批次，在新的原件路徑寫入改好的結果再登記。evidence 為該題實測 JSON 的絕對路徑。檔案內容為這一題移除 evidence 後加上 planId 和 commit（sources 也在內），測試程式在觀察當下產生，不能從預期反填。sources 列這次實跑當下產生的原件，例如原始日誌、命令輸出、畫面或匯出檔的絕對路徑，每題至少一個，須存在且在授權範圍內。收件時記下每個原件的大小、SHA-256 和修改時間，送審時重核大小與雜湊。沒附 sources 的題目收件時列待核（pending 的 kind 為 source），送審不能算通過，要補驗附上原件。
4. 未跑題填 `{id,blocked,reason,breakpoint}`，blocked 為派工約定的停止類別。若只有題本尚待授權，回報 `verdict.kind="waiting"` 和 reason，status 填 `list="blocked"`、`kind="human_checkpoint"`，testRun 列全部斷點、ran 填 0，可略 startedAt。保留原派工 attemptId、findings 和必要收件欄位，不計為實跑或品質失敗。
5. 首次派修前核實失敗題、原始版本和附件。失敗的批次結果附 `failureReview:{cause,reproduce,impact,checkedBy}`，分別記歸因、重現方法、受影響題號陣列（含失敗題）、核實者，四項都要填，缺哪項就拒收。缺證先獨立重現並保留原件。若於派修補齊，工作包 failureProofs 陣列逐項填同四欄，另附原失敗的 batchId、id 和 sha256。主線依缺陷編號列修正包，主管確認影響範圍。正式封題的失敗須先收件核對。

## 同版補驗與裁決

- 原包接續或獨立新包補驗仍用 `node verify-run.cjs RUN WP PLAN.json`。填 `resumeOf` 為前次題本 id，`impact` 為影響說明。cases 複用原題完整內容，涵蓋前次未驗、缺陷、修正影響和相關回歸。另凍結新一輪批次，列 previousBatchId、impact 題號、reason 和 receipt。首輪檔留存，收件從新結果逐層核對其來源。版本改變不可把舊結果當本版補驗，依批次修訂與既有跨版證據沿用程序保留不受影響項。
- 同一斷點可能另封了不只一份補驗，例如原測試者補驗後又換包另派。同一斷點每份已封的補驗，以及從目前斷點往下另封、還沒交回的補驗，都要有收件結果，或由監督撤回，鏈上的題目才可採認。晚到的那份仍要收件，結果記入歷程，不取代目前的補驗。它記了缺陷的題，要從目前斷點另封補驗重跑後才可採認。不跑的那份由監督執行 `node verify-run.cjs withdraw RUN WITHDRAW.json` 撤回，內容 `{planId,reason,impact}`：planId 是那份補驗封題回傳的 id，reason 寫為什麼不跑，impact 列那份題本裡因此沒有結果的題號。只能撤回還沒有結果的補驗題本，撤回紀錄留在題本旁，之後每次審證都列在歷程。撤回只能在原監督對話執行，沒有呼叫者身分（Codex 的 `CODEX_THREAD_ID`、Claude Code 的 `CLAUDE_SESSION_ID`）的程序會被拒絕。
- 送審使用 `node candidate.cjs RUN STATE WP MANIFEST --source REPO COMMIT --review REVIEW.json FILE...`。packageCriteria 按工作包列條文，intent 和 evidence 按條文列目的與原件。尚未完成可只送證據，填 evidenceOnly 為 true、intent 對應 remaining，已驗部分附 `partial[條文]={verified:已驗題號陣列,gap:待補內容,owner:責任線}`。只送證據不能結案。
- 監督按清單 review.testIndex 逐條讀取 cases、history，核對原件位置、雜湊、預期、觀察、比較方法和先前缺陷。未驗、缺實測原件、相依失敗、混版、來源不明或原件變動不得採認。原件有無變動以大小與 SHA-256 判定。雲端同步或複製常只改修改時間，這種情況不算變動，testIndex 會附 notes 列出路徑、收件時與目前的修改時間供監督知悉。樣本接測須在當版補真實路徑。語意題要看完整原件，數字、雜湊或系統內部狀態不足以證明外部效果。確認使用目的、涵蓋、授權、例外與復原，保留跨包審碼及真人驗收。
