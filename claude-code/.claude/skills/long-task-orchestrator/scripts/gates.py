#!/usr/bin/env python3
"""長任務 hooks 閘：把「主線要記得做」的規則改成事件發生當下的程式檢查。

由 Claude Code hooks 呼叫（stdin 是 hook 輸入 JSON），只做兩種反應：放行（可附一行備註），或
exit 2 把原因交回模型自行修正。絕不用 ask 跳確認框（長任務沒人按，會整批停擺）。

- G4 SessionStart(compact)：本對話載入過 long-task-orchestrator 時，壓縮後補一段「先重載技能、再讀狀態檔」。
  根因：壓縮後技能內容大多會附回，但狀態檔只有少數會（2026-09-28 稽核 14/15 對 2/15）；
  v0.2 那場 125 分鐘重跑、41 包從 high 起跳、並行閘 0 次執行都來自沒重載。
- G3 PreToolUse(AskUserQuestion)：進行中的長任務不得用提問框卡住主線或監督。受監督的執行對話唯一的讀者是監督，
  改走監督代答（question／blocked 事件、原生事件交接），逐項確認模式也不放行；未受監督時採推薦選項並記
  「已採預設」，完成時一次列給使用者確認，狀態檔「逐項確認模式」記有使用者原話時放行。監督對話（本對話就是
  run 綁定檔記的監督，run 未驗收、未停止，且還有待處理事件或接收器／保持載入在跑）同樣擋下，不必載入協作技能：
  改用 supervise.cjs ask 取全部未決項、以不會停住回合的選擇卡一次列出（2026-10-13 A 開發監督在提問框裡等了
  9 小時 57 分，期間送驗沒人處理）。
- G1＋G2 PreToolUse(Agent)：派 lt-* 子代理時，工作包要有 [工作區]／[可修改範圍]／[共用資源]；
  新包從基準檔起跳；不合格次數累計、研究後不歸零（使用者 2026-11-26 定案，取代 2026-11-23 的升兩檔、研究歸零）：
  第 1、3、5 次交回原子代理同檔重做（新開也不得升檔；受監督時第 5 次改等監督決定，工作包寫 [監督決定] 5 後與主線同模型同推理，
  2026-11-30）；第 2、4、6 次先派研究（主線的模型與 effort，2026-11-27 決策 50），研究登記（工作包寫
  [研究登記] <次數>）後才能重派：第 2 次升兩檔（最高 max），第 4 次與主線同模型同推理（可帶 model 參數）；
  第 6 次研究後交使用者裁決，裁決前不派，裁決後主線把狀態檔次數改回 0。工作包＝派工提示加上它引用的 wp 檔
  （技能規定 prompt 先存成 <狀態目錄>/wp/<id>.md，派工訊息常只引用該檔）。錯誤次數以狀態檔工作包表為準，
  查不到才用派工提示表頭；兩者都查不到就放行加備註，不猜。
- G1＋G2 也套用到 PreToolUse(Workflow)：長任務一批互不相依的包改交技能附的 long-task-batch 工作流程一次派出，
  args.packages 每包照單獨派工的同一套檢查；長任務中其他工作流程會繞過這兩道閘，所以擋下。

狀態檔不假設在目前工作目錄：主線常在 git worktree 裡、或沿用舊版 .codex/long-task 工作（2026-10-06 Gateway
實測兩者皆是，閘因此一直找不到狀態檔）。依序取 wp 檔所在任務的 state.md、本對話工具呼叫最近碰過的
state.md，最後才是目前工作目錄的 .claude/long-task（技能預設位置）。
"""
import functools
import json
import os
import re
import sys
from pathlib import Path

EFFORTS = ["low", "medium", "high", "xhigh", "max"]
BASE = {"visual-checker": "medium", "tech-worker": "medium", "researcher": "medium", "ui-tester": "low"}
STUDY_AT = (2, 4, 6)
JAY_AT = 6
MAINLINE_AT = 4
SUPERVISOR_AT = 5
RESEARCH_AGENT = "研究工作包派 lt-researcher-<主線的 effort>，Agent 的 model 參數填主線的模型；研究範圍含開發與測試驗收環境條件、使用的套件與軟體背景"
STUDIED = re.compile(r"^\[研究登記\]\s*(\d+)\s*$", re.M)
AGENT = re.compile(r"^lt-(visual-checker|tech-worker|researcher|ui-tester)-(low|medium|high|xhigh|max)$")
# 受監督時第 5 次不合格等監督決定（Jay 2026-11-30 D33）；監督用 rework.cjs decide 登記後，工作包寫 [監督決定] 5，
# 重做與第 4 次研究後一樣用主線的模型與推理。
DECIDED = re.compile(r"^\[監督決定\]\s*(\d+)\s*$", re.M)
PRIOR = re.compile(r"^\[上次推論\]\s*(low|medium|high|xhigh|max)\s*$", re.M)
REQUIRED = ("[工作區]", "[可修改範圍]", "[共用資源]")
PACKAGE = re.compile(r"\[工作包\]\s*id\s*[=＝]\s*([^\s；;，,|]+)")
PROMPT_ERRORS = re.compile(r"錯誤次數\s*[=＝:：]?\s*(\d+)")
STATE_TAIL = r"/long-task/[^/\s\"'`]+/state\.md"
WP_TAIL = r"/wp/[^/\s\"'`]+\.md"
ITEMIZED = re.compile(r"^-\s*逐項確認模式[:：]\s*(?!關閉|<)(\S.*)$", re.M)
BATCH = "long-task-batch"
# 監督自己指令裡的 run：claude-watch.cjs RUN、claude-hold.cjs RUN、supervise.cjs <指令> RUN（同 lt-status 面板）。
RUN_ARG = re.compile(r"""(?:claude-(?:watch|hold)\.cjs["']?|supervise\.cjs["']?\s+[a-z-]+)\s+(?:"([^"]+)"|'([^']+)'|(\S+))""")


def file_refs(text, tail):
    """text 提到、且真的存在的檔案：獨占一行的路徑、引號包住的路徑（兩者可含空白），或不含空白的路徑。"""
    found = [line.strip() for line in text.splitlines() if line.strip().startswith("/")]
    pattern = rf'"(/[^"\n]+?{tail})"|\'(/[^\'\n]+?{tail})\'|(/[^\s"\'`]*?{tail})'
    found += [next(group for group in match.groups() if group) for match in re.finditer(pattern, text)]
    return [Path(path) for path in found if re.search(tail + "$", path) and Path(path).is_file()]


def strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from strings(item)


@functools.lru_cache(maxsize=1)
def transcript(path):
    """本對話 user 列的文字（不含工具結果）、本對話自己的工具呼叫碰過的狀態檔，與本對話 Bash 指令點名的監督 run（皆舊到新）。

    文字只認真的技能載入與真的綁定訊息，不認工具輸出裡剛好印出的字串；狀態檔只看本對話自己的工具呼叫，
    監督對話讀執行端狀態檔不影響（G1／G2／G4 只在載入協作技能的對話作用）。run 只供 G3 認出監督對話，
    還要 run 綁定檔記的監督就是本對話才算，執行端讀 run 檔不算。"""
    try:
        lines = Path(path or "").read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return [], [], []
    texts, touched, runs = [], [], []
    for line in lines:
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if row.get("isSidechain"):
            continue
        # A message that arrives mid-turn is stored as a queued_command attachment, not a user row.
        attachment = row.get("attachment") or {}
        if row.get("type") == "attachment" and attachment.get("type") == "queued_command":
            prompt = attachment.get("prompt")
            texts.extend([prompt] if isinstance(prompt, str) else [b.get("text", "") for b in prompt or [] if isinstance(b, dict) and b.get("type") == "text"])
            continue
        content = (row.get("message") or {}).get("content")
        if row.get("type") == "assistant":
            for block in content if isinstance(content, list) else []:
                if isinstance(block, dict) and block.get("type") == "tool_use":
                    touched.extend(ref for text in strings(block.get("input")) for ref in file_refs(text, STATE_TAIL))
                    if block.get("name") == "Bash":
                        run = run_path(str((block.get("input") or {}).get("command", "")))
                        if run:
                            runs.append(run)
            continue
        if row.get("type") != "user":
            continue
        blocks = [content] if isinstance(content, str) else [b.get("text", "") for b in content or [] if isinstance(b, dict) and b.get("type") == "text"]
        texts.extend(blocks)
    return texts, touched, runs


def run_path(command):
    """指令裡的 run 絕對路徑；RUN 可為同一指令裡賦值的變數。"""
    match = RUN_ARG.search(command)
    run = next((group for group in match.groups() if group), None) if match else None
    var = run and re.fullmatch(r"\$\{?([A-Za-z_]\w*)\}?", run)
    if var:
        assigned = re.search(r"(?:^|[\s;&])" + var.group(1) + r"""=(?:"([^"]+)"|'([^']+)'|([^\s;&]+))""", command)
        run = next((group for group in assigned.groups() if group), None) if assigned else None
    return run if run and run.startswith("/") else None


def alive(path):
    """鎖檔記的程序還活著（watcher.lock、hold.json）。"""
    try:
        os.kill(int(json.loads(path.read_text(encoding="utf-8")).get("pid")), 0)
        return True
    except PermissionError:
        return True
    except (OSError, ValueError, TypeError, AttributeError):
        return False


def supervised_run(data):
    """本對話正在監督的 run：綁定檔記的監督就是本對話，run 未驗收、未停止，且有待處理事件或接收器／保持載入在跑。
    已放棄的 run 由監督 stop 或停掉保持載入後就不再擋。"""
    me = {data.get("session_id"), Path(data.get("transcript_path") or "").stem} - {None, ""}
    seen = set()
    for run in reversed(transcript(data.get("transcript_path"))[2]):
        if run in seen:
            continue
        seen.add(run)
        folder = Path(run)
        try:
            binding = json.loads((folder / "binding.json").read_text(encoding="utf-8"))
            state = json.loads((folder / "daemon-state.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not me & {binding.get("supervisorId"), binding.get("toolSessionId")}:
            continue
        if state.get("phase") in ("accepted", "stopped") or (folder / "STOP").exists():
            continue
        if state.get("pending") or alive(folder / "watcher.lock") or alive(folder / "hold.json"):
            return run
    return None


def user_texts(data):
    return transcript(data.get("transcript_path"))[0]


def long_task(texts):
    return any(t.startswith("Base directory for this skill:") and "long-task-orchestrator" in t.split("\n", 1)[0] for t in texts)


def states(data, wps=()):
    """這個長任務的狀態檔，最可信的在前（見模組說明）；逐個產生，前面找到就不必讀整份對話紀錄。"""
    seen = set()

    def fresh(paths):
        for path in paths:
            if path.is_file() and path.resolve() not in seen:
                seen.add(path.resolve())
                yield path

    yield from fresh(wp.parent.parent / "state.md" for wp in wps if wp.parent.name == "wp")
    yield from fresh(reversed(transcript(data.get("transcript_path"))[1]))
    root = Path(data.get("cwd") or ".") / ".claude" / "long-task"
    if root.is_dir():
        yield from fresh(sorted(root.glob("*/state.md"), key=lambda p: p.stat().st_mtime, reverse=True))


def section(text, title):
    out, inside = [], False
    for line in text.splitlines():
        if line.startswith("## "):
            inside = line[3:].strip().startswith(title)
        elif inside:
            out.append(line)
    return out


def finished(text):
    final = " ".join(line.strip() for line in section(text, "最終判定") if line.strip())
    return final.startswith("PASS")


def table_errors(text, package):
    """工作包表該包的錯誤次數；欄位依表頭含「錯誤」者定位（新範本「錯誤次數」、舊版「品質錯誤」）。"""
    column = None
    for line in section(text, "工作包"):
        cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
        if cells[0] == "id":
            column = next((i for i, cell in enumerate(cells) if "錯誤" in cell), None)
        elif column is not None and cells[0] == package and len(cells) > column and cells[column].isdigit():
            return int(cells[column])
    return None


def note(event, text):
    print(json.dumps({"hookSpecificOutput": {"hookEventName": event, "additionalContext": text}}, ensure_ascii=False))
    return 0


def block(text):
    print(text, file=sys.stderr)
    return 2


def open_rows(text, title, limit):
    """狀態檔某節表格裡還沒結的列（不含表頭、分隔線與 PASS／核准不做的列）。"""
    rows = [line.strip() for line in section(text, title) if line.strip().startswith("|")]
    rows = [row for row in rows[2:] if not re.search(r"\|\s*(PASS|核准不做)\b", row)]
    return [row[:200] for row in rows[:limit]], max(0, len(rows) - limit)


def compact(data):
    """壓縮後直接把狀態重點印進對話：2026-10-07 GDB 實測三次壓縮有一次過了約 20 分鐘才讀回狀態檔，
    只提醒「去讀」靠不住；技能內容 Claude Code 會附回，狀態檔不會。"""
    if not long_task(user_texts(data)):
        return 0
    found = next(states(data), None)
    if not found:
        print("長任務壓縮後續接：先讀狀態檔（在專案 .claude/long-task/ 下），以驗收逐條表、工作包錯誤次數與待決清單為準；"
              "壓縮摘要不是規則或狀態的來源。若對話裡沒有附回本技能內容，先執行 Skill(long-task-orchestrator, \"續接\")。")
        return 0
    text = found.read_text(encoding="utf-8", errors="replace")
    lines = [f"長任務壓縮後續接：以下是狀態檔 {found} 的重點，以狀態檔為準，壓縮摘要不是規則或狀態的來源。"]
    for title, label, limit in (("驗收標準", "還沒通過的驗收條", 15), ("工作包", "還沒結的工作包", 12)):
        rows, more = open_rows(text, title, limit)
        lines.append(f"【{label}】" + ("無" if not rows else ""))
        lines += rows + ([f"（另有 {more} 列，見狀態檔）"] if more else [])
    body = [line.strip() for line in section(text, "待決") if line.strip()]
    pending = open_rows(text, "待決", 10)[0] if body and body[0].startswith("|") else [line[:200] for line in body[:10]]
    lines.append("【待決清單】" + ("無" if not pending else ""))
    lines += pending
    lines.append("派工或判定前讀完整狀態檔；若對話裡沒有附回本技能內容，先執行 Skill(long-task-orchestrator, \"續接\")。")
    print("\n".join(lines))
    return 0


def ask(data):
    run = supervised_run(data)
    if run:
        return block("監督不用提問框：等回答時整個監督回合停住，執行端的提問、送驗與背景事件都沒人處理（2026-10-13 A 開發監督在提問框裡"
                     "等了 9 小時 57 分，期間送驗沒人處理）。要使用者決定的事用 supervise.cjs pending 登記到待決帳；要問時先執行 "
                     f"supervise.cjs ask \"{run}\"，把回傳的全部未決項放進同一張選擇卡（mcp__visualize__show_widget，不會停住回合），"
                     "出卡後用 supervise.cjs shown 記下列過的 key，回合照常結束。此 run 已不再監督時，依使用者原話 supervise.cjs stop，"
                     "或用 TaskStop 停掉它的接收器與保持載入。")
    texts = user_texts(data)
    if not long_task(texts):
        return 0
    found = next(states(data), None)
    text = found.read_text(encoding="utf-8") if found else ""
    if text and finished(text):
        return 0
    if any("LONG_TASK_BIND:" in t for t in texts):
        return block("長任務受監督中，本對話唯一的讀者是監督，不向使用者提問：把問題寫成 LONG_TASK_EVENT question（只剩未授權動作或"
                     "被權限擋下用 blocked，附拒絕原文），依 long-task-supervisor runtime「原生事件交接」交監督，由監督依契約代答或"
                     "登記待決帳再決定何時問使用者；其餘工作續行。")
    if text and ITEMIZED.search(text):
        return 0
    return block("長任務期間不用提問框卡住主線：可逆且有推薦選項的事項直接採推薦，在狀態檔待決清單記「已採預設」與改回方式；"
                 "不可逆、付費、刪除、憑證或對外動作只暫停該動作，其餘工作續行；本任務自己的測試中間產物有使用者預設授權，"
                 "記入刪除清冊（狀態目錄 deletions.md）後直接刪，不必問。完成時在最終回覆一次列出全部已採預設，交使用者確認。"
                 "使用者明說要逐項確認時，先在狀態檔記「- 逐項確認模式：<使用者原話＋時間>」再問。")


def check(data, subagent_type, prompt, fallback_id=None):
    """一個工作包的 G1＋G2；回 None（放行）、("note", 備註) 或 ("block", 原因)。"""
    match = AGENT.match(str(subagent_type or "").split(":")[-1])
    if not match:
        return None
    role, tier = match.groups()
    override = (data.get("tool_input") or {}).get("model")
    prompt = str(prompt or "")
    wps = file_refs(prompt, WP_TAIL)
    work = "\n".join([prompt] + [wp.read_text(encoding="utf-8", errors="replace") for wp in wps])
    missing = [field for field in REQUIRED if field not in work]
    if missing:
        return "block", f"派 lt-* 前工作包缺 {'、'.join(missing)}（派工提示與它引用的 wp 檔都沒有）：補齊後重派（並行閘靠這三段判斷隔離，不能猜）。"
    match = PACKAGE.search(work)
    package = match.group(1) if match else (wps[0].stem if wps else fallback_id)
    errors = source = None
    if package:
        for state in states(data, wps):
            errors = table_errors(state.read_text(encoding="utf-8", errors="replace"), package)
            if errors is not None:
                source = state
                break
    # A research package answers its parent's 2nd, 4th or 6th unsuccessful delivery and runs on the mainline's own model
    # and effort (Jay 2026-11-27 decision 50; it ran on lt-researcher-xhigh, a Sonnet definition, before).
    parent = re.search(r"^\[研究來源工作包\]\s*([\w-]+)\s*$", work, re.M)
    if parent:
        if role != "researcher":
            return "block", RESEARCH_AGENT + "。"
        for state in states(data, wps):
            count = table_errors(state.read_text(encoding="utf-8", errors="replace"), parent.group(1))
            if count is not None:
                if count not in STUDY_AT:
                    return "block", f"研究只在原工作包第 2、4、6 次不合格後派；狀態檔記 {parent.group(1)} 累計 {count} 次。"
                return None
        return "block", "請在狀態檔工作包表登記研究來源工作包與累計不合格次數。"
    header = PROMPT_ERRORS.search(work)
    header_errors = int(header.group(1)) if header else None
    if errors is None:
        errors = header_errors
    if errors is None:
        return "note", "派工閘：查不到這個工作包累計的不合格次數（狀態檔工作包表或派工表頭的「目前錯誤次數」），未檢查起跳檔。"
    name = f"工作包{' ' + package if package else ''}"
    studied = [int(m) for m in STUDIED.findall(work)]
    if errors in STUDY_AT and errors not in studied:
        return "block", (f"{name}已累計 {errors} 次不合格：先另派研究子代理（{RESEARCH_AGENT}）上網研究失敗原因"
                         f"（研究工作包寫 [研究來源工作包] 原 id），研究交回後在工作包寫 [研究登記] {errors} 再派新的子代理。")
    if errors >= JAY_AT:
        return "block", (f"{name}已累計 {errors} 次不合格、研究也做了：交使用者裁決接下來怎麼做（受監督時監督在待決帳問他），"
                         "裁決前不派這條；裁決後把狀態檔次數改回 0 再派。")
    mainline_redo = errors == MAINLINE_AT or (errors == SUPERVISOR_AT and SUPERVISOR_AT in [int(m) for m in DECIDED.findall(work)])
    if override and override != "sonnet" and not mainline_redo:
        return "block", "此角色已指定模型；只有第 4 次不合格研究後、或受監督時第 5 次監督決定後（工作包寫 [監督決定] 5）的重做可用 model 參數改成主線的模型，其他時候省略 model 參數。"
    # The effort the package last ran at ([上次推論]) or the baseline. The 1st, 3rd and 5th failures go back at that
    # effort; the 2nd adds two steps after research; the 4th takes the mainline's own effort, up to max.
    prior_match = PRIOR.search(work)
    prior = max(EFFORTS.index(BASE[role]), EFFORTS.index(prior_match.group(1)) if prior_match else 0)
    allowed = len(EFFORTS) - 1 if mainline_redo else {2: min(prior + 2, len(EFFORTS) - 1)}.get(errors, prior)
    if EFFORTS.index(tier) > allowed:
        # 2026-10-07 GDB：主線只改了工作包檔表頭就派高一檔，被擋時看不出是哪邊記的次數；直接講清楚兩邊各記幾次。
        where = f"狀態檔工作包表（{source}）記累計不合格 {errors} 次" if source else f"派工表頭記累計不合格 {errors} 次"
        conflict = (f"；派工提示／工作包檔表頭寫 {header_errors} 次，兩邊不一致：先把狀態檔工作包表改成實際次數再派"
                    if source and header_errors is not None and header_errors != errors else "")
        return "block", (f"lt-{role} 這包{where}，最高派 lt-{role}-{EFFORTS[allowed]}{conflict}："
                         "新包從基準檔起跳；第 1、3 次（未受監督時含第 5 次）不合格交回原子代理同檔重做，第 2 次研究後升兩檔、最高 max，研究後重做寫 [上次推論]。")
    return None


def dispatch(data):
    tool = data.get("tool_input") or {}
    verdict = check(data, tool.get("subagent_type"), tool.get("prompt"))
    if not verdict:
        return 0
    return block(verdict[1]) if verdict[0] == "block" else note("PreToolUse", verdict[1])


def workflow(data):
    """長任務的批次派工只走 long-task-batch，每包照單獨派工的檢查；其他工作流程裡的代理不經過 G1＋G2。"""
    if not long_task(user_texts(data)):
        return 0
    tool = data.get("tool_input") or {}
    if tool.get("name") != BATCH and not str(tool.get("scriptPath") or "").endswith(BATCH + ".js"):
        return block(f"長任務的批次派工用技能附的工作流程：Workflow(name=\"{BATCH}\", args={{packages:[{{id, agentType, prompt}}]}})，"
                     "每包的 agentType 與 prompt 同單獨派工；其他工作流程不經過派工閘（起跳檔、升檔與研究、隔離欄位），長任務中不用。")
    args = tool.get("args")
    if isinstance(args, str):
        try:
            args = json.loads(args)
        except ValueError:
            args = None
    packages = args.get("packages") if isinstance(args, dict) else None
    if not isinstance(packages, list) or not packages:
        return block(f"{BATCH} 的 args.packages 是空的：放入這批要派的工作包（id、agentType、prompt）。")
    notes = []
    for item in packages:
        item = item if isinstance(item, dict) else {}
        verdict = check(data, item.get("agentType"), item.get("prompt"), item.get("id"))
        if verdict and verdict[0] == "block":
            return block(f"工作包 {item.get('id')}：{verdict[1]}")
        if verdict:
            notes.append(f"{item.get('id')}：{verdict[1]}")
    return note("PreToolUse", "；".join(notes)) if notes else 0


def main():
    try:
        data = json.load(sys.stdin)
    except (json.JSONDecodeError, ValueError):
        return 0
    event, tool = data.get("hook_event_name"), data.get("tool_name")
    if event == "SessionStart" and data.get("source") == "compact":
        return compact(data)
    if event == "PreToolUse" and tool == "AskUserQuestion":
        return ask(data)
    if event == "PreToolUse" and tool in ("Agent", "Task"):
        return dispatch(data)
    if event == "PreToolUse" and tool == "Workflow":
        return workflow(data)
    return 0


if __name__ == "__main__":
    sys.exit(main())
