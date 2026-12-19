# 逐題登記、集中修正與補驗

兩平台使用監督技能的 `scripts/test-batch.cjs`。測試批次只用在新案（`binding.workflowRevision === 4`），舊案執行 `test-batch.cjs` 一律拒絕，短測照原本的方式用 `segment-tests.cjs record` 登記，同版測試照原本的收件流程交回。監督先確認測試範圍、授權、樣本代表性、環境與交付目標。測試者依 `verify-run.cjs` 封存盲測題本後、第一題實跑前，由監督固定測試批次。主線每題完成立即登記。依共同候選、交付目標與相依關係分批，無關區段獨立進行。

## 固定題本和功能

在監督技能目錄執行。以下為欄位範例，實際執行請使用任務絕對路徑、原件和授權版本。假設區段 ENV 涵蓋 ENV-1、ENV-2、ENV-3，交接物 token 已登記，三題分別為 version、access、ready。

```sh
node scripts/test-batch.cjs freeze "$RUN" "$WORK/freeze.json"
```

```json
{
  "batchId":"env-a","segment":"ENV","target":"internal","environment":"staging","commit":"rev-a",
  "cases":[
    {"id":"version","feature":"版本","criteria":["ENV-2"],"dependsOn":[],"expected":"讀回同版","evidence":"/work/a/version.json"},
    {"id":"access","feature":"登入","criteria":["ENV-3"],"dependsOn":["version"],"expected":"可讀取","evidence":"/work/a/access.json"},
    {"id":"ready","feature":"啟動","criteria":["ENV-1"],"dependsOn":["access"],"expected":"啟動正常","evidence":"/work/a/ready.json"}
  ],
  "samples":[
    {"from":"version","to":"access","handoff":"token","sourceRun":"earlier-run","file":"/work/samples/token.json","receipt":"/work/check.json","purpose":"隔離驗證讀取","format":"json","reason":"格式相同，僅用於隔離讀取"}
  ]
}
```

- `batchId` 每輪唯一，`commit` 填實際受驗版本。任務有 Git repo 時（部署登記的 repo，沒登記部署時是 binding 的 `projectRoot`），凍結會在這個 repo 把它解析成完整提交存下，填完整 SHA 或只對到一個提交的縮寫都可以，縮寫對到多個提交或 repo 裡找不到時拒收，退件寫明下一步。同一批用同一份內容重送時，`commit` 換成同一提交的其他寫法，例如照抄凍結回覆的完整提交，仍算重送，回 `duplicate`，批次不變。之後登記的結果、原件、例外、`unavailable` 與區段短測的 `commit` 照抄凍結回覆的完整提交，凍結前寫好的樣本檢查回執與改版回執也寫完整提交。任務沒有 Git repo 時版本不是 Git 提交，照填的原樣存，之後各處都要寫得完全相同。目標與環境須和部署登記一致。跨段同批改用 `segments` 陣列，題號在整批內唯一。每個指令只收本頁列出的欄位，多出或拼錯的欄位會逐一點名拒收。
- 每題填功能、所屬條文、直接相依題號、預期結果和獨立原件的預定位置。預定位置要在任務授權範圍內，凍結時就核對。原件位置以實際位置比對，在整個任務只屬於一個批次的一題，已封存的批次也算在內。批次涵蓋區段的有效條文、已有短測及同候選盲測題本。沒有相依時填空陣列。主機啟動、授權、對外送出等必須取真實證據的題目加 `"realOnly":true`。沒有樣本略去 `samples`。
- 交接樣本放在該交接物已登記的目錄，先用登記的檢查程式檢查。監督查核來源、去敏與適用性。程式讀回檢查回執及樣本內容並掃描敏感格式，不會執行回執中記載的指令。

`/work/check.json` 必須是實際檢查取得的回執。下列欄位的版本、環境、來源、路徑關係及用途須與本批相符，`checker` 與交接物登記相同，`sha256` 填樣本檔案的 64 位十六進位摘要。

```json
{"commit":"rev-a","environment":"staging","from":"version","to":"access","handoff":"token","sourceRun":"earlier-run","purpose":"隔離驗證讀取","format":"json","checker":"node check-token.cjs","exit":0,"redacted":true,"isolated":true,"sideEffects":false,"sha256":"樣本檔案摘要"}
```

## 每題完成即登記

```sh
node scripts/test-batch.cjs result "$RUN" "$WORK/version-result.json"
node scripts/test-batch.cjs result "$RUN" "$WORK/access-result.json"
node scripts/test-batch.cjs result "$RUN" "$WORK/ready-result.json"
node scripts/test-batch.cjs status "$RUN" "$WORK/status.json"
```

原件與登記檔分開。原件採用既有題本的實跑 JSON，或由測試工具產生含 `id`、`commit`、`outcome` 與觀察結果的 JSON。另有交接輸出時在登記檔填 `output` 的絕對路徑。回傳 `sha256` 是交接輸出的摘要，未指定時為原件摘要。原件不得覆寫。以下依序是三題登記檔及狀態查詢內容。

```json
{"batchId":"env-a","commit":"rev-a","environment":"staging","id":"version","outcome":"FAIL","defect":"D1","evidence":"/work/a/version.json","failureReview":{"cause":"版本讀回錯誤","reproduce":"依原題重讀版本","checkedBy":"主線","impact":["version","access","ready"]}}
```

```json
{"batchId":"env-a","commit":"rev-a","environment":"staging","id":"access","outcome":"PASS","evidence":"/work/a/access.json","inputs":[{"id":"version","fromSample":true,"sourceRun":"earlier-run","sha256":"樣本檔案摘要"}],"isolated":true,"sideEffects":false}
```

```json
{"batchId":"env-a","commit":"rev-a","environment":"staging","id":"ready","outcome":"PASS","evidence":"/work/a/ready.json","inputs":[{"id":"access","sha256":"access 登記回傳摘要"}],"isolated":true,"sideEffects":false}
```

```json
{"batchId":"env-a"}
```

- 每個直接相依項均列一筆 `inputs`。中段用樣本接測後，末段即使用中段輸出仍只算局部測試，整條保留補驗。使用樣本及其下游限隔離環境，禁止外部副作用。
- `pending` 是仍缺結果的題目。每項有實跑結果或已核實受阻理由後，`collected` 才會為真。`retry` 是仍需補驗的題目。`chainComplete` 為真只表示本批必測題均已有真實通過證據。產品是否符合契約仍由監督逐條裁決。
- 相同批次、題號與內容重送回傳 `duplicate`。同題內容不同會留下衝突與原紀錄。查明後另開補驗批次。
- 有登記短測的區段仍執行 `segment-tests.cjs record`，在原輸入增加 `batchId`。開始時間不早於凍結，逐題結果、缺陷、證據須和本批一致，直接取樣的情境標記 `fromSample:true`。新取得的交接輸出依原規格存到樣本目錄，短測失敗仍按條文計次。目標登記了部署時，開始時間還要不早於這一批部署結束的時間，見[建置、部署及斷線讀回](deployment.md)。同一批同一區段只登記一場。同一場內容不同的重送，或開始時間不同的另一場，都會被拒收，後送的一份存進任務的 `smoke-conflicts.jsonl`，供監督和已登記的那一場一起核對原件，退件訊息寫明已登記那一場的開始時間。條文採認與部署前檢查不讀這份紀錄，因為各情境的結果已和本批逐題結果一致，重送只會差在時間、證據清單、樣本或停測描述。同一版只是重跑一次不用再登記，要重測就由監督以修訂批次接續本批，凍結後重跑短測，用新批次的 `batchId` 登記。
- 前一批已被補驗批次接續封存時，部署過的那一版仍用前一批的 `batchId` 登記短測，原件照樣核對。前一批沒有定案的情境（未作答或同題結果衝突）已轉入下一批，登記時不列，紀錄會記為 `SKIPPED` 並以 `carriedTo` 寫明轉入的批次，不算真實通過。

## 無可用樣本、提前解阻及安全停測

上游未能提供輸入且無適用樣本，登記 `SKIPPED`，無關題繼續實跑。若已登記的交接目錄有內容且允許樣本，另填 `unavailable`，指向核對不適用的原件，內含 `from`、`to`、`commit`、`applicable:false`、`reason` 及 `samplesHash`（用 `segment-tests.cjs` 的 `samplesHash(dirs)` 計算該批非空交接目錄）。已核准適用的樣本不可跳過。

```json
{"batchId":"env-a","commit":"rev-a","environment":"staging","id":"access","outcome":"SKIPPED","blockedBy":"version","reason":"上游無輸出且無適用樣本","next":"修正版本讀回後補跑","evidence":"/work/a/access.json"}
```

真正擋住後續或正在損壞正式資料才可提前處理。監督在 `exception` 登記例外與原件，保留受影響範圍、接續責任與下一步。執行主線不能登記例外，請把失敗原件、受影響題號、理由與下一步交監督。提前解阻須對到同批失敗與被擋題，正在損壞正式資料用 `production_damage`。

```sh
node scripts/test-batch.cjs exception "$RUN" "$WORK/ruling.json"
```

```json
{"batchId":"env-a","commit":"rev-a","exceptionId":"unblock1","kind":"blocking","defect":"D1","scope":["version","access"],"reason":"沒有可用版本輸入","owner":"ENV","next":"修正後補驗原路徑","receipt":"/work/decision.json"}
```

`receipt` 指向監督寫的例外回執，內容照抄這次例外的 `batchId`、`commit`、`kind`、`exceptionId`、`reason`、`scope`、`owner`、`next` 與 `defect`，停測沒有 `defect` 就兩邊都省略。回執和登記不符時，退件會逐欄寫出應填的值。上例的 `/work/decision.json`：

```json
{"batchId":"env-a","commit":"rev-a","exceptionId":"unblock1","kind":"blocking","defect":"D1","scope":["version","access"],"reason":"沒有可用版本輸入","owner":"ENV","next":"修正後補驗原路徑"}
```

整場停測限 `production_data`（正式資料）、`shared_environment`（共用環境）、`safety_stop`（安全）。個別非產品問題用 `external`。監督裁決改填對應 `kind`，省略 `defect`，只列受影響題號。該題另以 `result` 登記 `outcome:"BLOCKED"`、`exceptionId`、`reason`、`next` 與原件。停測不授予修正或部署權限。

## 集中修正及補驗

失敗原件足以核實時沿用，否則由獨立測試者重現。用 `failureReview` 登記，四項都要填：`cause` 根因、`reproduce` 重現方式、`checkedBy` 核實者、`impact` 受影響題號陣列（含失敗題本身，只列本批題號）。也可由修正包的 `failureProofs` 逐題補上相同四項及 `batchId`、`id`、原件 `sha256`。缺項的核實在登記、派修與補驗凍結時都會被拒收，退件寫明缺哪一項。依共同根因切包，在原派工入口註明缺陷與條文，收件登記採用提交。候選須包含各已採用修正。換候選時，程式在任務 repo（和凍結用的同一個，沒登記部署時是 binding 的 `projectRoot`）把修正包的 commit 和新候選都解析成完整提交，修正提交是新候選本身或它的祖先才算包含。任務沒有 Git repo 時，修正包的 commit 要和新候選寫得完全相同。

補驗仍呼叫 `freeze`，保留完整題目與原預期，使用新的 `batchId`、候選版本及原件路徑（下例為 env-b 與 rev-b），沒有重測的題也給新的原件路徑。沿用上例時移除舊版樣本，在輸入加入以下欄位。提前解阻另列 `defects` 陣列，只列核准提前修的缺陷。改送另一個交付目標同樣以修訂接續原批次，候選可以不變，換目標後全部題目重測。

```json
{"previousBatchId":"env-a","impact":["version","access","ready"],"reason":"修正版本讀回，重驗整條路徑","receipt":"/work/impact.json"}
```

`receipt` 指向監督寫的改版回執，寫本批候選 `commit`，並照抄 `previousBatchId`、`batchId`、`reason` 與 `impact`。也可以改附 `regression`，逐題列每個影響題號的 `{"id":"題號","outcome":"PASS"}`，取代照抄的四欄。回執不符時，退件會逐欄寫出應填的值。上例的 `/work/impact.json`：

```json
{"commit":"rev-b","previousBatchId":"env-a","batchId":"env-b","reason":"修正版本讀回，重驗整條路徑","impact":["version","access","ready"]}
```

程式保留原輪紀錄，自動帶入未完成、失敗、樣本、受影響及其相依下游。未受影響的通過題須有原件與沿用依據。依 `pending` 逐題補驗，真實輸入填前題回傳摘要，不加樣本標記。部署目標、授權、建置、預檢與讀回沿用原部署入口。
