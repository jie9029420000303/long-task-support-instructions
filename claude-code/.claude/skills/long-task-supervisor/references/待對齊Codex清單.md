# 待對齊 Codex 清單

這一版 Claude Code 監督技能還沒有下面這些 Codex 版已經有的機制。使用者 2026-12-19 原話「先以codex版本符合設計為主，Claude code版本先不改，登記差異，未來我要使用Claude code發動技能時再提醒我修正對齊codex」。監督在 Claude Code 開工時先把這份清單告訴 Jay，提醒後照現行做法繼續。對齊完成的項目從清單移除，下面的程式差異登記也一起更新。

### 1. 技能錯誤登記與送件

- Codex 版監督在技能錯誤或程式缺陷排除後，用 `supervise.cjs skill-issue RUN INPUT.json` 登記。程式核對必填欄位與證據雜湊，自動附上已安裝技能的版本指紋、任務名稱、監督對話連結、run 路徑與登記時間，同一個 key 只記一筆並保留修改紀錄。整合線的背景監看每輪把還沒有回執的登記送到 `notify.json` 的 `skillIssueThread`，讀回看到送達標記才記回執，證明遺失才重送。沒設定、送不出去或證明遺失，而且同一輪讀回也沒看到時，用小秘書推播 Jay 一次，每筆寫明原因與背景監看接下來怎麼做。任務停止或結案時還有登記沒收到回執，背景監看結束前再推播 Jay 一次，請他轉到該對話。
- 涉及 Codex 版的 `scripts/skill-issues.cjs`（新檔）、`scripts/supervise.cjs`（`skill-issue` 指令與 `status`）、`scripts/native-watch.cjs`（`relaySkillIssues` 與結束時呼叫的 `watchEnded`）、`scripts/telemetry.cjs`（匯出 `installed`），以及 `references/runtime.md` 的「技能錯誤登記」一節與「監看中斷」的推播設定、`references/formats.md` 的輸入範例、`SKILL.md` 指向登記的一句。
- 這版沒對齊，原因是使用者 2026-12-19 原話「先以codex版本符合設計為主，Claude code版本先不改，登記差異，未來我要使用Claude code發動技能時再提醒我修正對齊codex」。
- 對齊時先決定由誰送件與讀回。Claude Code 的 `claude-watch.cjs` 每次叫醒監督就退出，沒有每輪都在跑的整合線監看。長技能執行錯誤紀錄對話是 Codex 對話，Claude Code 版程式目前沒有呼叫 Codex App 跨對話工具的模組（`mcp-client.cjs` 只在 Codex 版）。送件方式定了以後，把 `skill-issues.cjs` 放進 Claude Code 版，`supervise.cjs` 加 `skill-issue` 指令，版本指紋改用 `telemetry.cjs` 的 `installed('claude-code')`，監督對話連結改成 Claude Code 的對話識別（Codex 版寫死 `codex://threads/`），再補送件、讀回與推播的測試。送件或讀回收件對話失敗只記在登記帳，不算成背景監看讀不到執行對話（Codex 版 `native-watch.cjs` 的 `rpc` 只把執行對話與監督對話的失敗記進 `appHealth`）。能不能證明遺失由 Codex 版 `native-watch.cjs` 的 `provenLost` 判斷，收件對話在本機沒有對話紀錄檔（用 `pace.cjs` 的 `sessionFiles` 查 Codex 的對話紀錄），或這一輪讀不到收件對話，就證明不了。`skill-issues.cjs` 把 `provenLost` 這一輪回報的結果記在登記帳，推播與 `status` 照這個紀錄寫。Claude Code 版的 `pace.cjs` 沒有 `sessionFiles`，對齊時要補上同樣的查法，推播與 `status` 也要用同一個判斷的結果。

### 2. 背景監看事故恢復後提醒歸類

- Codex 版的 `status`、`brief` 與 `context` 在 `skillIssues` 列出已恢復、還沒判斷是不是技能問題的背景監看事故。監督用同一個 `skill-issue` 入口歸類，是技能問題就登記技能錯誤並在 `incidents` 連到事故 id，不是就記理由。
- 涉及 Codex 版的 `scripts/skill-issues.cjs`（`status`）與 `scripts/supervise.cjs`（`status` 與 `watchNow`）。事故紀錄程式 `watch-incidents.cjs` 兩平台相同。
- 這版沒對齊的原因同第 1 項。
- 對齊時在 Claude Code 版 `supervise.cjs` 的 `status` 接上同一份輸出，再核對 `brief` 與 `context` 有沒有帶出。Claude Code 的事故要等監督對話讀取事件內容才算收到，恢復的判定要用 Claude Code 事故紀錄實際寫入的時間欄位重新核對。

### 3. 結案核對

- Codex 版 workflowRevision 4 的新案正式 accept 時，`guard.cjs` 呼叫 `skill-issues.cjs` 的 `closingCheck`，核對結案聲明寫明這次有沒有技能錯誤卡住並列出登記 key、每筆登記都有回執、每件恢復過的背景監看事故都已歸類、每項應登記的知識回收都已登記改版建議或記了理由，缺一項就不能結案。
- 涉及 Codex 版的 `scripts/guard.cjs`（accept 分支）、`scripts/skill-issues.cjs`（`closingCheck`）、`references/workflow.md` 結案段落的最後一句與 `references/runtime.md` 的「技能錯誤登記」。
- 這版沒對齊的原因同第 1 項。
- 對齊時要等第 1 項的送件在 Claude Code 能運作，再在 Claude Code 版 `guard.cjs` 的 accept 加同一個核對。送件還不能運作就先加核對，回執永遠收不齊，新案會結不了案。

### 4. 結案檢討的改版建議走同一個入口

- Codex 版 `references/acceptance.md` 知識回收的 `skill` 去處，要把每項改版建議用 `skill-issue` 的 `suggestions` 登記，由背景監看送到長技能執行錯誤紀錄對話，標成改版建議。分類為純專案技術問題的項目不送出，改在同一個入口的 `recoveries` 記理由。結案時程式核對已採認或這次結案會採認的知識回收項目都已登記改版建議或記了理由。
- 涉及 Codex 版的 `references/acceptance.md`（`skill` 去處那一條）、`references/formats.md`、`references/runtime.md` 的「技能錯誤登記」與 `scripts/skill-issues.cjs`（`checkSuggestion`、`register` 的 `recoveries` 與 `closingCheck`）。
- 這版沒對齊，原因是使用者 2026-12-19 選定這項只做 Codex，以及第 1 項引用的同一天原話。
- 對齊時把 Claude Code 版 `references/acceptance.md` 的 `skill` 去處改成和 Codex 版相同，結案核對一併加上改版建議。

### 5. 儀表板的技能錯誤登記段落

- Codex 版儀表板在知識回收之後加「技能錯誤登記」一段，列出每筆登記與送達情形、還沒歸類的背景監看事故，以及結案聲明。
- 涉及 Codex 版的 `scripts/dashboard.cjs`（`render` 與 `write`）與 `scripts/skill-issues.cjs`（`page`）。
- 這版沒對齊的原因同第 1 項。
- 對齊時在 Claude Code 版 `dashboard.cjs` 接上同一段。

### 6. 量測程式匯出實裝版本指紋

- Codex 版 `scripts/telemetry.cjs` 多匯出 `installed`，讓技能錯誤登記附上和量測相同的實裝檔指紋。兩平台這支程式原本逐字相同，現在只差這一行匯出與它的註解。
- 涉及兩平台的 `scripts/telemetry.cjs`。
- 這版沒對齊的原因同第 1 項。
- 對齊時把 Codex 版這一行與註解照抄到 Claude Code 版，兩份恢復逐字相同，再從下面的程式差異登記拿掉 `telemetry.cjs`。

### 7. 監督沒有裁決事件時的停住通知

- Codex 版背景監看把事件送達監督後，從送達、最後一則補訊與監督最後一次新動作三者最晚的時間起滿 10 分鐘監督仍沒有新的動作也沒有裁決（送達時監督回合已在進行而沒有送補訊時從送達起算），或送過補訊後監督的模型全部不能用，而且整個任務停住時，照逾時跨線待辦的停住通知同一路徑通知 Jay 一次，寫明是哪個事件、從何時開始等、原因是沒有回應還是模型不能用，附監督對話連結。同一次停住只通知一次，監督裁決後不再算。判斷由 Codex 版 `native-watch.cjs` 用 `unanswered` 傳進 `stall.cjs` 的 `check`，兩平台的 `stall.cjs` 仍逐字相同。Claude Code 的監看沒有傳這個判斷，有等裁決的事件時照舊算還能推進，監督一直不裁決時不會通知 Jay。
- 涉及 Codex 版的 `scripts/native-watch.cjs`（`unanswered`、`stallNotice`，以及 `pendingDecision` 從事件送達起記下監督對話最後一次出現新回合或新項目的 `seenWorkingAt`）、兩平台相同的 `scripts/stall.cjs`（`check` 的 `unanswered` 參數與通知內文）、Codex 版 `references/runtime.md` 的「停住通知」與 `SKILL.md` 第 4 點指向停住通知的半句。
- 這版沒對齊，原因是使用者 2026-12-19 原話「先以codex版本符合設計為主，Claude code版本先不改，登記差異，未來我要使用Claude code發動技能時再提醒我修正對齊codex」，以及同一天使用者對這項選 A，只做 Codex，Claude Code 登記到本清單。
- 對齊時 Claude Code 要在每 3 分鐘跑一次的 watch-health 判斷 awaiting_decision 持續多久沒有監督活動。`claude-watch.cjs` 交出事件後就退出，沒有每輪都在跑的監看記下補訊時間，所以要用事件交給監督的時間、監督對話紀錄最後一次出現新回合或新項目的時間（回合只是顯示進行中不算）與限速紀錄判斷，再用同一個 `unanswered` 參數交給 `stall.check`，沿用小秘書推播送出。Claude Code 限速期間逾時計時會暫停，也不換模型，模型不能用要改讀限速紀錄判定。對齊後補 Claude Code 的同一組測試（Codex 版見 `tests/test_v4_stall_unanswered.cjs`）。

## 兩平台程式差異登記

兩平台 `long-task-supervisor/scripts` 的差異只登記在下面這段 JSON，`tests/test_platform_script_diffs.cjs` 逐支比對。兩平台都有但內容不同的程式登記在 `platform`（平台專屬）或 `pending`（待對齊），只有一邊有的程式登記在 `codexOnly`、`claudeCodeOnly` 或 `pending`。每筆寫一句原因，`items` 是上面待對齊項目的編號，`pending` 一定要寫。有差異沒登記、登記了卻已經相同、登記的程式不存在，或編號對不到上面的項目，測試都會失敗。`platform` 與 `pending` 每筆另記兩平台檔案的 `sha256`（沒有的一邊寫 null），任一邊改了測試也會失敗，訊息寫出哪支檔在哪一邊變了。這時核對這次改動 Claude Code 要不要跟著改，要就在上面補一項並寫進 `items`，不用就更新原因，再跑 `node tests/test_platform_script_diffs.cjs --rehash`，只重寫雜湊欄位。

```json
{
  "platform": {
    "checked-wait.cjs": {
      "reason": "判斷 Jay 有沒有在監督對話打字的讀法不同。Codex 讀 App 對話項目並記下最後輸入時間，Claude Code 用 guard.cjs 的 inputSource 讀 Claude 對話紀錄裡的人工輸入。",
      "sha256": {
        "codex": "c00208f421b25e1fc94db2ad7886ea6d2452ed5bac05dcf172efbe6e0d79f679",
        "claudeCode": "c6102b76ad27b6fcf3e0f5f2e7527ab54595ad82757edbc9e66b9b2823eda198"
      }
    },
    "dashboard.cjs": {
      "reason": "狀態列依平台機制不同。Codex 列模型順位、額度降級與審查政策，Claude Code 列權限模式、保持載入與共用帳號額度。2026-12-19 在 Codex 版加的技能錯誤登記段落待對齊。",
      "items": [
        5
      ],
      "sha256": {
        "codex": "33455ccbefadcb8bb7c58e0294098d92a95748d62b1494994e9e386293788dff",
        "claudeCode": "729c42f596c6597270e6043da4dee05aec34ca5716b1994b80e9bca777cb0a5a"
      }
    },
    "dispatch-audit.cjs": {
      "reason": "子代理與工作包對帳的來源不同。Codex 讀 Codex 對話紀錄（rollout），Claude Code 用 activity-correlation.cjs 讀 Claude 對話紀錄，兩邊的發現代碼也不同。",
      "sha256": {
        "codex": "9d35b1fd4996fded08c66573db0f836c47ea951c74f1ddaa9b79d4cfab52159c",
        "claudeCode": "8d28a39229bf146c6dd780ced811a5aa767578291d67d4d9b854862bb00d9a50"
      }
    },
    "guard.cjs": {
      "reason": "裁決核對依平台的事件來源不同。Codex 有事件排隊、進度查核的逾時涵蓋與收件註記。2026-12-19 在 Codex 版 accept 加的結案核對待對齊。",
      "items": [
        3,
        4
      ],
      "sha256": {
        "codex": "6ccf0b915fb61ea89eb81f15483c85fd11f4df4fcbba1f67b0a88472ac16adbc",
        "claudeCode": "d77b667fcf02059dbc2706251f8200578678109a4ed4300bb07f78dee32db983"
      }
    },
    "lane-schedule.cjs": {
      "reason": "判斷執行主線有沒有子代理在跑的讀法不同。Codex 用 pace.cjs 的 agentRuns 讀對話紀錄，Claude Code 用 activity-correlation.cjs，並收 execution-waits 的喚醒回執。",
      "sha256": {
        "codex": "128afef5368cd1b5de0d628408c51b9db5caced0dcbf5387edd0719a3208db36",
        "claudeCode": "fb3ce3f17581b40b99e9c00e7276723c3da1a6c0f8b24541625a94dd458a677e"
      }
    },
    "pace.cjs": {
      "reason": "速度基準與子代理紀錄讀各自平台的對話紀錄。Codex 讀 CODEX_HOME 底下的 sessions，Claude Code 讀 Claude 對話紀錄。",
      "sha256": {
        "codex": "b52fa5a6574527e9a82150cef98f39080304b08be72e7cfa1157c8447ce08487",
        "claudeCode": "7e901633f7663651d526749833bc239e5e32b37de383735b876ae4da5dff29f2"
      }
    },
    "review-context.cjs": {
      "reason": "叫醒監督的方式不同。Codex 由背景監看組好喚醒提示送進監督對話，Claude Code 存一份去敏的事件副本給監督讀取。",
      "sha256": {
        "codex": "0fecc9a8aba629fa18901bbdd6aa8b325f7d2fadc561566f1b8bab6d2b18f69d",
        "claudeCode": "b273a2a91163bb36f45768af6ce43b1c29123e8ef5915f047debdc6ef8bc6497"
      }
    },
    "run-watch.cjs": {
      "reason": "Codex 版由它在 App 工作階段掛起背景監看。Claude Code 改由 claude-watch.cjs 從背景工具啟動，這支只留給舊指令安全失敗。",
      "sha256": {
        "codex": "77f727d39ea0a6531b814503636b6bd39249a792949cec932c13f675176503e4",
        "claudeCode": "2c0e762a8cb972a7b2c7a55e4a9549d4042f9665da406a43afefbb82c9d9fbcd"
      }
    },
    "supervise.cjs": {
      "reason": "監督指令綁的平台介面不同。Codex 綁 Codex App 對話、對話紀錄、native-watch.cjs 與正式主機登記，Claude Code 綁 Claude 對話紀錄、claude-hold.cjs、交接佇列與裁決預檢。2026-12-19 在 Codex 版加的 skill-issue 指令與 status 欄位待對齊。",
      "items": [
        1,
        2
      ],
      "sha256": {
        "codex": "5f7179bc71704c4936757736f63adcbf38262c6b61d88ef833d81f48adabd1b5",
        "claudeCode": "f62f07422d7c88d4ba730fc62e1adf8c0acfb270182fe729ae3a9d86071bbd87"
      }
    }
  },
  "pending": {
    "skill-issues.cjs": {
      "reason": "2026-12-19 在 Codex 版新增的技能錯誤登記模組，Claude Code 版還沒有。",
      "items": [
        1,
        2,
        3,
        4,
        5
      ],
      "sha256": {
        "codex": "856a115ad61450665cedffdac4a2418ac42b1f3c0c92d5c77e4db4e144003094",
        "claudeCode": null
      }
    },
    "telemetry.cjs": {
      "reason": "2026-12-19 只在 Codex 版多匯出 installed，兩平台原本逐字相同。",
      "items": [
        6
      ],
      "sha256": {
        "codex": "2a9455cac1c348840205954b2c6cd0e193a77ea6b98cba0396e64ed94aa8abc5",
        "claudeCode": "1e248122324e667b1642064fbc83f46b9cc00f439c3d790c2eb348de38fdf7e7"
      }
    }
  },
  "codexOnly": {
    "automations.cjs": {
      "reason": "處理 Codex App 裡對著監督對話的排程，屬 Codex App 介面。"
    },
    "claude-quota.cjs": {
      "reason": "透過 OpenCodex 讀訂閱額度，供 Codex 背景監看排模型降級順位。"
    },
    "decision-commit.cjs": {
      "reason": "監督明確提交裁決與快照，由 Codex 背景監看送出答覆前核對並套用。Claude Code 的裁決由 supervise.cjs decision 直接套用。"
    },
    "mcp-client.cjs": {
      "reason": "經由本機 Codex App 的工具橋接列出與呼叫 App 工具，屬 Codex App 介面。"
    },
    "model-catalog.cjs": {
      "reason": "讀 OpenCodex 的模型清單與設定，供 Codex 選模型。"
    },
    "model-fallback.cjs": {
      "reason": "Codex 監督與執行對話的模型順位與降級。"
    },
    "model-route.cjs": {
      "reason": "依實際可用的工具清單解析 Codex 子代理的角色、模型與推理等級。"
    },
    "native-watch.cjs": {
      "reason": "Codex 的常駐背景監看。Claude Code 對應的是 claude-watch.cjs。"
    },
    "openrouter-route.cjs": {
      "reason": "Codex 經 OpenCodex 選 OpenRouter 供應商的路線。"
    },
    "parallel-test.cjs": {
      "reason": "從 Codex 對話紀錄辨認整套測試指令。Claude Code 對應的是 parallel-test-review.cjs。"
    },
    "progress-review.cjs": {
      "reason": "Codex 背景監看判斷何時做進度查核。"
    },
    "review-followup.cjs": {
      "reason": "判斷已送出的指示是否涵蓋之後的時鐘檢查，供 Codex 背景監看使用。"
    },
    "rollout-turns.cjs": {
      "reason": "App 回不了過大的回合時，從本機 Codex 對話紀錄讀最近幾個回合。"
    },
    "route-probe.cjs": {
      "reason": "Codex 背景監看換模型前，先經 OpenCodex 試打一次。"
    },
    "subagent-archive.cjs": {
      "reason": "判斷 Codex App 已完成的子代理能不能封存，以及封存有沒有生效。"
    },
    "supervisor-clock.cjs": {
      "reason": "Codex 監督的分層時鐘。Claude Code 的同類判斷放在 guard.cjs 與 activity-correlation.cjs。"
    },
    "supervisor-response.cjs": {
      "reason": "讀 Codex 監督對話的最新回合，判斷監督是否還在處理。"
    },
    "worker-handoff.cjs": {
      "reason": "Codex 執行主線收不到子代理交付時，經一般回合與子代理可讀的輸出恢復。"
    },
    "worker-start.cjs": {
      "reason": "記下 Codex 子代理實際開工，供派工對帳。"
    }
  },
  "claudeCodeOnly": {
    "activity-correlation.cjs": {
      "reason": "從 Claude 對話紀錄讀子代理與工具活動，規則和 Codex 的監督時鐘相同。"
    },
    "claude-hold.cjs": {
      "reason": "讓 Claude Desktop 的監督對話在監看退出時保持載入，避免被 App 的記憶體管理暫停。"
    },
    "claude-watch.cjs": {
      "reason": "Claude Code 的監看，看到執行對話下一個完成回合就退出並叫醒監督。Codex 對應的是 native-watch.cjs。"
    },
    "clock-safety.cjs": {
      "reason": "指令與拒絕輸出留在原對話紀錄，審查只帶雜湊與位置。"
    },
    "deferred-dispatch.cjs": {
      "reason": "來源暫時讀不到時重查保存的派工線索，不擋其他監督事件。"
    },
    "execution-watch.cjs": {
      "reason": "只在 Claude Code 執行對話自己的 Bash 執行的續接等待。"
    },
    "handoff-lib.cjs": {
      "reason": "Claude Code 執行端交給監督的事件佇列與共用函式。"
    },
    "handoff.cjs": {
      "reason": "Claude Code 執行端把事件交給監督的入口。"
    },
    "parallel-test-review.cjs": {
      "reason": "從 Claude 對話紀錄辨認整套測試指令，只留雜湊與位置。Codex 對應的是 parallel-test.cjs。"
    },
    "signals.cjs": {
      "reason": "讀 Claude Desktop 對話紀錄裡的平台錯誤、自動模式拒絕與模型設定。"
    }
  }
}
```

