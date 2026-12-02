"""v1.28.5 資源登記要在工作包所在的狀態目錄（2026-12-02 學習模式）。

多條線時每條線有自己的 sidecar（state.md、wp/），收件判定寫在那裡。線 b、c 卻用整合線的 --state 登記資源，163 筆進了
整合線的帳本；stop --remove 與 prune 只在帳本旁邊找判定，查不到就只停不刪，判定 PASS 的工作樹也一直留著。
這裡守的是：登記時就擋下不屬於這個狀態目錄的工作包，所以帳本旁邊一定找得到它的判定；主線自己的資源與 --ledger
（沒有狀態目錄的一般對話）照舊。兩個平台的工具是同一支檔案，兩份都測。
"""
import datetime as dt
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

REPOSITORY = Path(__file__).resolve().parents[1]
TOOLS = {
    "codex": REPOSITORY / "codex" / ".agents" / "skills" / "goal-orchestrator" / "scripts" / "resource-ledger.py",
    "claude-code": REPOSITORY / "claude-code" / ".claude" / "skills" / "long-task-orchestrator" / "scripts" / "resource-ledger.py",
}


class LaneLedger(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(os.path.realpath(self.tmp.name))
        self.env = {**os.environ, "LONG_TASK_HOME": str(self.root / "home"), "LONG_TASK_TMP_BASE": str(self.root / "tmp-base")}
        (self.root / "tmp-base").mkdir()
        self.main = self.sidecar("task", "MAIN-1")
        self.lane = self.sidecar("task-lane-b", "LANE-1")

    def tearDown(self):
        self.tmp.cleanup()

    def sidecar(self, name, package):
        directory = self.root / ".codex" / "long-task" / name
        (directory / "wp").mkdir(parents=True)
        created = (dt.datetime.now() - dt.timedelta(minutes=2)).strftime("%Y-%m-%d %H:%M")
        (directory / "state.md").write_text(f"# 長任務狀態：{name}\n\n- 建立：{created}\n\n## 工作包\n"
                                            "| ID | 類型 | 狀態 | 工作區 |\n|---|---|---|---|\n", encoding="utf-8")
        (directory / "wp" / f"{package}.md").write_text(f"[工作包] id={package}；類型：B\n[狀態] {{\"list\":\"inFlight\",\"handle\":\"/root/x\"}}\n",
                                                       encoding="utf-8")
        return directory / "state.md"

    def tmpdir(self, tool, state, package):
        return subprocess.run([sys.executable, str(tool), "tmpdir", "--state", str(state), "--wp", package],
                              capture_output=True, text=True, env=self.env, timeout=60)

    def test_a_package_registers_only_in_the_state_folder_that_holds_its_verdict(self):
        for platform, tool in TOOLS.items():
            with self.subTest(platform=platform):
                wrong = self.tmpdir(tool, self.main, "LANE-1")
                self.assertEqual(wrong.returncode, 2, wrong.stdout + wrong.stderr)
                self.assertIn("這條線自己的 sidecar", wrong.stderr + wrong.stdout)
                self.assertFalse((self.main.parent / "resources.json").exists() and "LANE-1" in (self.main.parent / "resources.json").read_text(encoding="utf-8"),
                                 "nothing is written to the other folder's ledger")
                right = self.tmpdir(tool, self.lane, "LANE-1")
                self.assertEqual(right.returncode, 0, right.stdout + right.stderr)
                self.assertIn("LANE-1", (self.lane.parent / "resources.json").read_text(encoding="utf-8"))
                own = self.tmpdir(tool, self.main, "主線")
                self.assertEqual(own.returncode, 0, own.stdout + own.stderr)


if __name__ == "__main__":
    unittest.main()
