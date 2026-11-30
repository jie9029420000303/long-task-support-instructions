"""長任務 hooks 閘回歸測試。

每個測試對應一個「為什麼重要」：壓縮後沒重載技能，主線會照摘要亂派工（v0.2 重跑 125 分鐘、41 包從
high 起跳）；長任務裡用提問框等人，主線會整條停住（2026-09-25 UAT 卡 74＋176＋380 分鐘）；工作包缺隔離欄位
會讓並行閘無從判斷；從高檔起跳、或第 2、4、6 次不合格不先研究就重派，會把失敗換成更貴的重試而不是找出原因。
閘誤擋一般對話同樣有害，所以每道閘都同時測「該擋」與「不該擋」。
"""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

REPOSITORY = Path(__file__).resolve().parents[1]
ADAPTER = REPOSITORY / "claude-code" / ".claude"
if not ADAPTER.is_dir():
    ADAPTER = REPOSITORY / ".claude"
GATES = ADAPTER / "skills" / "long-task-orchestrator" / "scripts" / "gates.py"
SKILL_ROW = "Base directory for this skill: /Users/x/Application Support/skills/long-task-orchestrator\n\n# 長任務協作"
WP = "[工作包] id=WP-1；類型=B 技術；目前錯誤次數={errors}；本次 effort 檔=x\n[工作區]\npath:/w\n[可修改範圍]\nsrc/**\n[共用資源]\n無\n"


def state(final="未完成", itemized="關閉", rows=()):
    table = "\n".join(f"| {wp} | B 技術 | lt-tech-worker-medium | | | /w | 在途 | {errors} | medium | |" for wp, errors in rows)
    return (f"# 長任務狀態：qa\n\n- 逐項確認模式：{itemized}\n\n## 工作包\n"
            "| id | 類型 | 負責定義 | 依賴 | 候選版 | 工作區 | 狀態 | 錯誤次數 | 目前檔 | 成果 |\n|---|---|---|---|---|---|---|---|---|---|\n"
            f"{table}\n\n## 最終判定\n{final}\n")


class Gate:
    def __init__(self, rows=(), state_text=None):
        self.dir = tempfile.TemporaryDirectory()
        root = Path(self.dir.name)
        self.transcript = root / "t.jsonl"
        self.transcript.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")
        if state_text is not None:
            (root / ".claude" / "long-task" / "qa").mkdir(parents=True)
            (root / ".claude" / "long-task" / "qa" / "state.md").write_text(state_text, encoding="utf-8")

    def run(self, **event):
        payload = {"cwd": self.dir.name, "transcript_path": str(self.transcript), **event}
        return subprocess.run([sys.executable, str(GATES)], input=json.dumps(payload, ensure_ascii=False),
                              capture_output=True, text=True)

    def close(self):
        self.dir.cleanup()


def user(text):
    return {"type": "user", "message": {"content": [{"type": "text", "text": text}]}}


def tool_result(text):
    return {"type": "user", "message": {"content": [{"type": "tool_result", "content": text}]}}


class CompactReloadTests(unittest.TestCase):
    def test_long_task_session_gets_reload_reminder_after_compaction(self):
        gate = Gate([user(SKILL_ROW)], state(rows=[("WP-1", 0)]))
        try:
            result = gate.run(hook_event_name="SessionStart", source="compact")
            self.assertEqual(0, result.returncode)
            self.assertIn('Skill(long-task-orchestrator, "續接")', result.stdout)
            self.assertIn("state.md", result.stdout)
        finally:
            gate.close()

    def test_skill_text_only_printed_by_a_tool_is_not_a_long_task_session(self):
        # 監督對話會在工具輸出印出執行端 transcript；把它當長任務就會誤擋監督自己。
        gate = Gate([tool_result(SKILL_ROW)])
        try:
            self.assertEqual("", gate.run(hook_event_name="SessionStart", source="compact").stdout)
        finally:
            gate.close()

    def test_ordinary_startup_adds_nothing(self):
        gate = Gate([user(SKILL_ROW)])
        try:
            self.assertEqual("", gate.run(hook_event_name="SessionStart", source="startup").stdout)
        finally:
            gate.close()


class QuestionGateTests(unittest.TestCase):
    def ask(self, rows, state_text):
        gate = Gate(rows, state_text)
        try:
            return gate.run(hook_event_name="PreToolUse", tool_name="AskUserQuestion", tool_input={})
        finally:
            gate.close()

    def test_unsupervised_long_task_adopts_recommendation_instead_of_waiting(self):
        result = self.ask([user(SKILL_ROW)], state())
        self.assertEqual(2, result.returncode)
        self.assertIn("已採預設", result.stderr)

    def test_supervised_executor_routes_the_question_to_the_supervisor(self):
        result = self.ask([user("LONG_TASK_BIND:abc 啟動"), user(SKILL_ROW)], state())
        self.assertEqual(2, result.returncode)
        self.assertIn("監督", result.stderr)
        self.assertIn("question", result.stderr)

    def test_binding_that_arrived_mid_turn_still_routes_to_the_supervisor(self):
        # 2026-10-06 Gateway 實測：回合中途送到的訊息存成 queued_command 附件；只認 user 列會把受監督的執行端
        # 當成未受監督，提示它自己採預設，而不是交監督代答。
        bind = {"type": "attachment", "attachment": {"type": "queued_command",
                                                       "prompt": "<cross-session-message>LONG_TASK_BIND:abc 啟動</cross-session-message>"}}
        result = self.ask([user(SKILL_ROW), bind], state())
        self.assertEqual(2, result.returncode)
        self.assertIn("監督", result.stderr)
        self.assertIn("question", result.stderr)

    def test_user_requested_itemized_confirmation_is_allowed(self):
        self.assertEqual(0, self.ask([user(SKILL_ROW)], state(itemized="使用者：「逐項跟我確認」2026-10-06 10:00")).returncode)

    def test_finished_task_and_ordinary_sessions_can_still_ask(self):
        self.assertEqual(0, self.ask([user(SKILL_ROW)], state(final="PASS（候選版 abc）")).returncode)
        self.assertEqual(0, self.ask([user("一般對話")], state()).returncode)


class DispatchGateTests(unittest.TestCase):
    def dispatch(self, agent, prompt, rows=(("WP-1", 0),)):
        gate = Gate([user(SKILL_ROW)], state(rows=rows) if rows is not None else None)
        try:
            return gate.run(hook_event_name="PreToolUse", tool_name="Agent",
                            tool_input={"subagent_type": agent, "prompt": prompt, "description": "wp"})
        finally:
            gate.close()

    def test_missing_isolation_fields_are_rejected(self):
        result = self.dispatch("lt-tech-worker-medium", WP.format(errors=0).replace("[共用資源]\n無\n", ""))
        self.assertEqual(2, result.returncode)
        self.assertIn("[共用資源]", result.stderr)

    def test_new_package_starts_at_baseline(self):
        self.assertEqual(0, self.dispatch("lt-tech-worker-medium", WP.format(errors=0)).returncode)
        self.assertEqual(2, self.dispatch("lt-tech-worker-high", WP.format(errors=0)).returncode)
        self.assertEqual(2, self.dispatch("long-task:lt-tech-worker-high", WP.format(errors=0)).returncode)
        self.assertEqual(0, self.dispatch("lt-ui-tester-low", WP.format(errors=0)).returncode)
        self.assertEqual(2, self.dispatch("lt-ui-tester-medium", WP.format(errors=0)).returncode)

    def test_first_failure_goes_back_at_the_same_effort_and_second_failure_requires_research(self):
        # 2026-11-26 定案：第 1 次不合格交回原子代理同檔重做（保留上下文與錯誤軌跡），升檔要等第 2 次研究之後。
        once = (("WP-1", 1),)
        self.assertEqual(0, self.dispatch("lt-tech-worker-medium", WP.format(errors=1), rows=once).returncode)
        result = self.dispatch("lt-tech-worker-high", WP.format(errors=1), rows=once)
        self.assertEqual(2, result.returncode)
        self.assertIn("最高派 lt-tech-worker-medium", result.stderr)
        result = self.dispatch("lt-tech-worker-xhigh", WP.format(errors=2), rows=(("WP-1", 2),))
        self.assertEqual(2, result.returncode)
        self.assertIn("lt-researcher-<主線的 effort>", result.stderr)

    def test_research_raises_two_steps_and_the_count_goes_on(self):
        # 研究登記後次數不歸零：第 2 次研究後升兩檔；第 3 次交回同檔；第 4 次研究後才能用主線的模型與推理。
        studied = WP.format(errors=2) + "\n[研究登記] 2\n"
        self.assertEqual(0, self.dispatch("lt-tech-worker-xhigh", studied, rows=(("WP-1", 2),)).returncode)
        self.assertEqual(2, self.dispatch("lt-tech-worker-max", studied, rows=(("WP-1", 2),)).returncode)
        third = WP.format(errors=3) + "\n[研究登記] 2\n[上次推論] xhigh\n"
        self.assertEqual(0, self.dispatch("lt-tech-worker-xhigh", third, rows=(("WP-1", 3),)).returncode)
        self.assertEqual(2, self.dispatch("lt-tech-worker-max", third, rows=(("WP-1", 3),)).returncode)
        fourth = WP.format(errors=4) + "\n[研究登記] 2\n[上次推論] xhigh\n"
        self.assertEqual(2, self.dispatch("lt-tech-worker-max", fourth, rows=(("WP-1", 4),)).returncode, "the 4th needs its own study")
        fourth += "[研究登記] 4\n"
        self.assertEqual(0, self.dispatch("lt-tech-worker-max", fourth, rows=(("WP-1", 4),)).returncode)
        tool = {"subagent_type": "lt-tech-worker-max", "model": "opus", "prompt": fourth}
        gate = Gate([user(SKILL_ROW)], state(rows=(("WP-1", 4),)))
        self.addCleanup(gate.close)
        self.assertEqual(0, gate.run(hook_event_name="PreToolUse", tool_name="Agent", tool_input=tool).returncode, "the 4th may run on the mainline's model")
        tool = {"subagent_type": "lt-tech-worker-xhigh", "model": "opus", "prompt": third}
        gate = Gate([user(SKILL_ROW)], state(rows=(("WP-1", 3),)))
        self.addCleanup(gate.close)
        self.assertEqual(2, gate.run(hook_event_name="PreToolUse", tool_name="Agent", tool_input=tool).returncode, "other redos keep the role model")

    def test_fifth_failure_redo_after_the_supervisor_decision_runs_on_the_mainline_model(self):
        # 2026-11-30 D33：受監督時第 5 次不合格等監督決定；工作包寫 [監督決定] 5 後，與第 4 次研究後一樣用主線的模型與推理。
        fifth = WP.format(errors=5) + "\n[研究登記] 2\n[研究登記] 4\n[上次推論] xhigh\n"
        self.assertEqual(2, self.dispatch("lt-tech-worker-max", fifth, rows=(("WP-1", 5),)).returncode, "without a decision the 5th keeps its effort")
        decided = fifth + "[監督決定] 5\n"
        self.assertEqual(0, self.dispatch("lt-tech-worker-max", decided, rows=(("WP-1", 5),)).returncode)
        tool = {"subagent_type": "lt-tech-worker-max", "model": "opus", "prompt": decided}
        gate = Gate([user(SKILL_ROW)], state(rows=(("WP-1", 5),)))
        self.addCleanup(gate.close)
        self.assertEqual(0, gate.run(hook_event_name="PreToolUse", tool_name="Agent", tool_input=tool).returncode, "the decided redo may run on the mainline's model")

    def test_sixth_failure_waits_for_the_user_even_after_research(self):
        sixth = WP.format(errors=6) + "\n[研究登記] 2\n[研究登記] 4\n[研究登記] 6\n"
        result = self.dispatch("lt-tech-worker-medium", sixth, rows=(("WP-1", 6),))
        self.assertEqual(2, result.returncode)
        self.assertIn("交使用者裁決", result.stderr)

    def test_research_package_runs_on_the_mainline_effort_only_after_the_second_fourth_or_sixth_failure(self):
        package = WP.format(errors=0).replace("WP-1", "RESEARCH")
        prompt = package + "\n[研究來源工作包] WP-1"
        rows = (("WP-1", 2), ("RESEARCH", 0))
        # 2026-11-27 決策 50：研究用執行主線當下的模型與推理，主線推理是哪一檔就派哪一檔的研究代理，可帶 model。
        for effort in ("high", "xhigh", "max"):
            self.assertEqual(0, self.dispatch("lt-researcher-" + effort, prompt, rows=rows).returncode, effort)
        result = self.dispatch("lt-tech-worker-xhigh", prompt, rows=rows)
        self.assertEqual(2, result.returncode, "a research package goes to a researcher definition")
        self.assertIn("lt-researcher-<主線的 effort>", result.stderr)
        # 第 1、3 次不合格還輪不到研究，先交回原子代理重做；第 4 次又輪到研究。
        self.assertEqual(2, self.dispatch("lt-researcher-xhigh", prompt, rows=(("WP-1", 1),)).returncode)
        self.assertEqual(2, self.dispatch("lt-researcher-xhigh", prompt, rows=(("WP-1", 3),)).returncode)
        self.assertEqual(0, self.dispatch("lt-researcher-xhigh", prompt, rows=(("WP-1", 4), ("RESEARCH", 0))).returncode)
        tool = {"subagent_type": "lt-researcher-xhigh", "model": "opus", "prompt": prompt}
        gate = Gate([user(SKILL_ROW)], state(rows=rows))
        self.addCleanup(gate.close)
        self.assertEqual(0, gate.run(hook_event_name="PreToolUse", tool_name="Agent", tool_input=tool).returncode, "the mainline's model rides on the call")

    def test_state_table_is_authoritative_over_the_prompt_header(self):
        # 主線在派工表頭少寫錯誤次數時，以狀態檔為準，避免藉表頭把第 2 次不合格的包當新包、跳過研究重派。
        result = self.dispatch("lt-tech-worker-xhigh", WP.format(errors=0), rows=(("WP-1", 2),))
        self.assertEqual(2, result.returncode)
        self.assertIn("lt-researcher-<主線的 effort>", result.stderr)

    def test_unknown_error_count_passes_with_a_note_instead_of_guessing(self):
        result = self.dispatch("lt-tech-worker-high", WP.format(errors=0).replace("目前錯誤次數=0；", ""), rows=None)
        self.assertEqual(0, result.returncode)
        self.assertIn("查不到", result.stdout)

    def test_other_agents_are_untouched(self):
        self.assertEqual(0, self.dispatch("general-purpose", "no work package here").returncode)


OLD_STATE = ("# 長任務狀態：gw\n\n## 工作包\n"
             "| id | 類型 | 負責者 | 依賴 | 候選版 | 狀態 | 品質錯誤 | 推理 | 證據／下一步 |\n|---|---|---|---|---|---|---|---|---|\n"
             "| B245 | B 技術 | lt-tech-worker-medium（sonnet） | | **73eaf69** | 在途 | {errors} | medium | |\n\n## 最終判定\n{final}\n")
WP_FILE = "# B245 修 404\n\n[工作區]\npath:/w/v20\nworktree:v20\nbase:4f950d9\n\n[可修改範圍]\n- src/a.py\n\n[共用資源]\n- worktree:v20\n"


def tool_use(name, **tool_input):
    return {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": name, "input": tool_input}]}}


class StateLocationTests(unittest.TestCase):
    """2026-10-06 Gateway 實測：主線在 git worktree 裡工作，狀態檔在專案根的舊版 .codex/long-task，工作包寫在
    wp 檔、派工訊息只引用它，表頭寫「目前錯誤次數 0」。閘只看目前工作目錄與訊息本身，結果正常派工被誤擋，
    錯誤次數與提問檢查則從沒對到狀態檔——擋錯的同時該擋的也沒擋。"""

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        root = Path(self.dir.name) / "雲端 (同步Nas)"
        self.task = root / "proj" / ".codex" / "long-task" / "gw"
        (self.task / "wp").mkdir(parents=True)
        self.worktree = root / "proj.worktrees" / "v20"
        self.worktree.mkdir(parents=True)
        self.transcript = Path(self.dir.name) / "t.jsonl"
        self.state = self.task / "state.md"
        self.wp = self.task / "wp" / "B245.md"

    def tearDown(self):
        self.dir.cleanup()

    def write(self, errors=0, final="未完成", wp=WP_FILE, rows=(user(SKILL_ROW),)):
        self.state.write_text(OLD_STATE.format(errors=errors, final=final), encoding="utf-8")
        self.wp.write_text(wp, encoding="utf-8")
        self.transcript.write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in rows), encoding="utf-8")

    def run_gate(self, **event):
        payload = {"cwd": str(self.worktree), "transcript_path": str(self.transcript), **event}
        return subprocess.run([sys.executable, str(GATES)], input=json.dumps(payload, ensure_ascii=False),
                              capture_output=True, text=True)

    def dispatch(self, agent):
        prompt = f"你是長任務 B 技術子代理，執行工作包 B245（目前錯誤次數 0）。完整工作包在這個檔案，請先完整讀它：\n\n{self.wp}\n\n重點提醒：只在工作區內改檔。"
        return self.run_gate(hook_event_name="PreToolUse", tool_name="Agent",
                             tool_input={"subagent_type": agent, "prompt": prompt, "description": "B245"})

    def test_sections_written_in_the_referenced_work_package_file_count(self):
        self.write()
        result = self.dispatch("lt-tech-worker-medium")
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual("", result.stdout)

    def test_missing_section_in_both_prompt_and_file_is_still_rejected(self):
        self.write(wp=WP_FILE.replace("[共用資源]\n- worktree:v20\n", ""))
        result = self.dispatch("lt-tech-worker-medium")
        self.assertEqual(2, result.returncode)
        self.assertIn("[共用資源]", result.stderr)

    def test_error_count_comes_from_the_task_that_owns_the_work_package_file(self):
        # 表頭說 0、狀態檔說 1：以 wp 檔所屬任務的狀態檔為準——第 1 次同檔 medium 重做合規，升到 high 是越級。
        self.write(errors=1)
        self.assertEqual(0, self.dispatch("lt-tech-worker-medium").returncode)
        result = self.dispatch("lt-tech-worker-high")
        self.assertEqual(2, result.returncode)
        self.assertIn("最高派 lt-tech-worker-medium", result.stderr)
        self.write(errors=2)
        self.assertIn("lt-researcher-<主線的 effort>", self.dispatch("lt-tech-worker-xhigh").stderr)

    def test_question_gate_reads_the_state_file_this_session_works_on(self):
        # 任務已 PASS 的對話要能正常問使用者；找不到狀態檔就會把它當進行中而擋下。
        touched = (user(SKILL_ROW), tool_use("Read", file_path=str(self.state)))
        self.write(final="PASS（候選版 73eaf69）", rows=touched)
        self.assertEqual(0, self.run_gate(hook_event_name="PreToolUse", tool_name="AskUserQuestion", tool_input={}).returncode)
        self.write(rows=touched)
        self.assertEqual(2, self.run_gate(hook_event_name="PreToolUse", tool_name="AskUserQuestion", tool_input={}).returncode)

    def test_compact_reminder_points_at_the_state_file_this_session_works_on(self):
        self.write(rows=(user(SKILL_ROW), tool_use("Bash", command=f'python3 sidecar-guard.py "{self.state}"')))
        result = self.run_gate(hook_event_name="SessionStart", source="compact")
        self.assertIn(str(self.state), result.stdout)


if __name__ == "__main__":
    unittest.main()


class RunFindingsTests(unittest.TestCase):
    """2026-10-07 GDB 長任務：壓縮三次有一次過了約 20 分鐘才讀回狀態檔（技能內容會被附回，狀態檔不會）；
    主線只改工作包檔表頭就派高一檔，被擋時看不出是哪一邊記的次數。"""

    STATE = ("# 長任務狀態：gw\n\n## 驗收標準\n| id | 條文 | 狀態 | 證據 |\n|---|---|---|---|\n"
             "| A1 | 原案重跑找出停機 | PASS | evidence/A1 |\n| A2 | 20 題通過 80% | 未達 | |\n\n"
             "## 工作包\n| id | 類型 | 負責定義 | 依賴 | 候選版 | 工作區 | 狀態 | 錯誤次數 | 目前檔 | 成果 |\n|---|---|---|---|---|---|---|---|---|---|\n"
             "| WP-1 | B 技術 | lt-tech-worker-high | | | /w | 在途 | 1 | high | |\n| WP-0 | B 技術 | lt-tech-worker-medium | | | /w | PASS | 0 | medium | |\n\n"
             "## 待決清單\n| id | 事項 |\n|---|---|\n| Q1 | 演練時段 |\n\n## 最終判定\n未完成\n")

    def gate(self, rows):
        gate = Gate(rows, self.STATE)
        self.addCleanup(gate.close)
        return gate

    def test_compaction_prints_the_open_state_instead_of_asking_to_read_it(self):
        result = self.gate([user(SKILL_ROW)]).run(hook_event_name="SessionStart", source="compact")
        self.assertIn("state.md", result.stdout)
        self.assertIn("| A2 | 20 題通過 80% | 未達 |", result.stdout)
        self.assertNotIn("| A1 |", result.stdout)
        self.assertIn("| WP-1 |", result.stdout)
        self.assertNotIn("| WP-0 |", result.stdout)
        self.assertIn("| Q1 | 演練時段 |", result.stdout)
        self.assertIn('Skill(long-task-orchestrator, "續接")', result.stdout)

    def test_a_tier_block_names_both_counts_when_header_and_state_disagree(self):
        prompt = WP.format(errors=0)
        result = self.gate([user(SKILL_ROW)]).run(hook_event_name="PreToolUse", tool_name="Agent",
                                                  tool_input={"subagent_type": "lt-tech-worker-max", "prompt": prompt, "description": "wp"})
        self.assertEqual(2, result.returncode)
        self.assertIn("狀態檔工作包表", result.stderr)
        self.assertIn("記累計不合格 1 次", result.stderr)
        self.assertIn("表頭寫 0 次", result.stderr)
        self.assertIn("最高派 lt-tech-worker-medium", result.stderr)
