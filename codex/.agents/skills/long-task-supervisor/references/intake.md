# 開案追問（使用者 2026-12-02 選 9A、10A、11A）

契約驗收條文與驗證計畫的寫法見[開案條文與驗證計畫](acceptance.md#開案條文與驗證計畫)。

監督開案時用決策樹把需求問清楚，樹走完、Jay 確認雙方理解一致才寫契約。只用在開案，開案後要問 Jay 的事照待決帳流程。決策樹與分輪問的做法改寫自 Matt Pocock 的 grilling 技能（MIT 授權）。

起因：原本開案只核對五項有沒有寫，文件寫了、卻沒想到會互相衝突的地方要到執行中才發現。Julie v1.7.0 的規格要求送件規格檔過 Jev 入口檢查，Jev 卻擋下規格自己的改動句，到測試時才由執行主線提出。

## 樹根

商業目的和功能需求目的是樹根，也是所有決定的基準。Jay 原話：「這兩點如果都可以被研究跟被追問，那基準到底是什麼？」

- 只能用來源文件裡 Jay 的原文或 Jay 的回答定。監督不能代決，研究不能改寫。
- 追問只在它們不清楚或互相矛盾時問，例如沒寫做到什麼程度算值得。推薦答案從 Jay 的原文推出。
- 專家以樹根為標準衡量其他分支。查出樹根做不到或代價太高時，把事實和選項交 Jay 決定要不要改。

## 五步

1. **畫決策樹**：讀需求文件，列出每個決定和它依賴的前提。樹根之下是功能規格、環境與架構、驗收標準（含效率預期）和各種做法，每個分支都要對得上樹根。來源文件已寫明的分支標上出處，找出沒寫、寫了卻不清楚或互相矛盾的地方。同時依區段依賴算出能同時開工的區段數，推薦線數（含整合線，每條線多一個用最高模型的執行主線），放進分支 `lanes` 問 Jay（使用者 2026-12-02 選 2A）。環境與架構分支另寫出怎麼部署到測試環境（指令、一次大約幾分鐘，沒有部署驗證就寫沒有）、每段的短測情境與彼此的依賴、前後段交接什麼資料，以及哪些測試要 Jay 本人當下操作（使用者 2026-12-03 選 4A、7A′）。
2. **事實交專家查**：技術事實（環境撐不撐得住、效能大概多少、有沒有現成開源可用）照 tech-experts 的「開專家的方法」交專家，研究子代理整合，各分支同時查。這一步就是開案研究（init 的 `priorArt`）。只有依賴這項事實的分支等它，其他照常往下。
3. **決定先篩代決**：規格與授權範圍內的決定由監督照代決原則決定，在樹上記依據與改回方法；在技術做法之間選擇的要附專家問答紀錄。只有「仍要問」清單上的事、樹根不清楚之處和開工待決（登入、授權缺口）交 Jay。
4. **分輪問 Jay**：每輪把前提都已定的題目一次問完，每題照情境、現況、選項（標推薦）、效果四段寫。題目的答案要等同一輪另一題才能確定的，留到下一輪。事實不問 Jay。
5. **樹走完才寫契約**：每個分支都定了，問 Jay 一句雙方理解是否一致，他確認後才寫契約、環境表、效率預期、部署登記（init 的 `deploy`）與區段表（每段的短測依賴圖 `smoke` 與要 Jay 當下配合的 `liveTests`，格式見 formats「區段表」）。研究結果推翻已定的分支，就補問一輪。

每次開案先整合研究代理的查證與獨立反證。監督在 `priorArt.assessment` 說明這些結果如何支持目的、安全、效率及環境，`reviewedAt` 記實際判讀時間（含時區）；Jay 隨後確認，`intake.confirmed.at` 記下確認時間。開新區段或續接沿用開案紀錄。研究代理收回的領域專家與反證問答都列入 `priorArt.qaRecords`；五個技術領域全不適用時附 `noApplicableDomain` 並自行上網查，另附同樣的 GitHub 段 `github:{queries,found,gap}`（欄位見 formal-cases 的研究登記；使用者 2026-12-09）。

主要元件在 `priorArt.components` 逐一登記 `name`、`choice`（`adopt` 直接採用、`adapt` 改造、`build` 自建）、`reason` 及 `references`（引用同一份研究查核過的網址）。自建另寫 `gap` 說明現成選項與需求的差距；找不到任何現成選項時記 `priorArt.notFound`。無主要元件可評估時填空陣列並記 `noComponents` 理由。監督與專家判斷適用性，程式核對來源、選型與時間順序。

契約明定「每次送驗」或「定版才驗」的條文，在 `verificationPlan.checkAt` 分別寫 `eachSubmission` 或 `final`；其餘填 `criterion`，送該條時核對。舊案依有效原文用 `verification-plan` 登記，操作見 acceptance.md。

## 寫進 init

`init` 的 `intake`（新開的 run 必填，續接舊 run 可省略）：

```json
{"branches":[
  {"id":"business","question":"為什麼做、做到什麼程度算值得","answer":"…","settledBy":"source","source":"/需求文件絕對路徑","quote":"Jay 的原文"},
  {"id":"need","question":"使用者要系統做到什麼","answer":"…","settledBy":"jay","quote":"Jay 的回答","at":"2026-12-02T10:00:00+08:00"},
  {"id":"sync-method","question":"資料怎麼同步","answer":"…","dependsOn":["need"],"settledBy":"supervisor","basis":"代決原則","revert":"改回 …","technical":true,"qaRecords":["/問答紀錄絕對路徑"]},
  {"id":"env-load","question":"測試環境撐不撐得住預期負載","answer":"…","dependsOn":["sync-method"],"settledBy":"expert","qaRecords":["/問答紀錄絕對路徑"]},
  {"id":"lanes","question":"同時開幾條執行主線","answer":"2 條：S1、S2 一條，S3 一條","settledBy":"jay","quote":"Jay 的回答","at":"2026-12-02T10:30:00+08:00"}
 ],
 "lanes":2,
 "confirmed":{"quote":"Jay 確認理解一致的原話","at":"2026-12-02T11:00:00+08:00"}}
```

程式在建立 run 之前檢查，不過就拒絕開案：

- 樹根 `business` 與 `need` 都要有，而且只能用 `source` 或 `jay` 定。
- 每個分支都要有 `settledBy`：`source` 要附來源文件與原文（文字檔會核對原文在檔案裡）；`jay` 要附原話與時間；`expert` 要附問答紀錄；`supervisor` 要附依據、改回方法與 `technical`，在技術做法之間選擇時另附問答紀錄。
- `dependsOn` 只能指向樹上的分支，不能形成循環。
- `lanes` 寫 Jay 確認的最多同時執行對話數（含整合線，至少 1；一個區段一個對話），分支 `lanes` 只能用 `source` 或 `jay` 定。init 把它記成 `RUN/lanes.json`，同時在做的對話不能超過它。
- `confirmed` 與各 `settledBy: "jay"` 分支，照錄本案監督對話中真人的原話和原始時間（含時區）。程式讀回原訊息及時間；監督判讀其語意，最終確認須在研究判讀後。外部答覆可加 `external: {source, author, locator, review}` 指定本案契約已登記的來源檔、回答人、位置與監督判讀。原件為圖像時另附可比對的 `transcript` 絕對路徑；原件採其他時間格式可填 `timestamp` 原文。

開案通過後保存 `RUN/prior-art.json`（研究原件）和 `RUN/intake.json`（決策與真人確認）。同一任務用 `inheritFrom` 續接時原樣帶過兩份紀錄。
