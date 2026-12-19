"""Claude Code adapter 回歸測試：並行派工閘、積極派工、狀態檔容量守門、執行期資源收尾、子代理定義與 hook、共用規格一致性。

每個測試都對應一個「為什麼重要」：假衝突會讓可並行的工作被迫排隊，漏判衝突會讓並行包互相踩壞
工作區；缺 [工作區] 時猜測隔離狀態會讓舊工作包悄悄共用 worktree；狀態檔膨脹會讓主線壓縮後讀不起狀態；
席位空著或整批收齊才補派，長任務就退化成序列執行。

可在兩種佈局執行：正式 repo（adapter 在 claude-code/.claude，旁邊有共用 SPEC.md、tests/behavioral-cases.md、
codex/），或獨立技能副本（本機封裝 repo：tests/ 旁邊直接是 .claude/，與 ~/.claude 同形）。跨 adapter
一致性只有正式 repo 才有比對對象，獨立副本會明確標為 skipped。
"""
import contextlib
import datetime as dt
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import tempfile
import time
import unittest

import yaml


REPOSITORY = Path(__file__).resolve().parents[1]
ADAPTER = REPOSITORY / "claude-code" / ".claude"
if not ADAPTER.is_dir():
    ADAPTER = REPOSITORY / ".claude"
CANONICAL = (REPOSITORY / "SPEC.md").is_file() and (REPOSITORY / "codex").is_dir()
canonical_only = unittest.skipUnless(
    CANONICAL, "獨立技能副本沒有共用 SPEC.md／tests/behavioral-cases.md／codex/，跨 adapter 一致性只在正式 repo 驗"
)
SKILL = ADAPTER / "skills" / "long-task-orchestrator"
SCRIPTS = SKILL / "scripts"
AGENTS = ADAPTER / "agents"
BASE = "0123456789abcdef0123456789abcdef01234567"


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


scope_overlap = load("claude_scope_overlap", "scope-overlap.py")
sidecar_guard = load("claude_sidecar_guard", "sidecar-guard.py")
resource_ledger = load("claude_resource_ledger", "resource-ledger.py")


def write_wp(directory, name, scope, shared, workspace=None, path=None, worktree=None, base=BASE):
    """寫一個工作包 prompt 檔；workspace=False 代表舊工作包沒有 [工作區] 段。"""
    stem = Path(name).stem
    if workspace is None:
        workspace = (
            f"- path:{path or f'/tmp/repo.worktrees/{stem}'}\n"
            f"- worktree:{worktree or stem}\n"
            f"- base:{base}\n"
        )
    text = "[工作包] " + stem + "\n"
    if workspace is not False:
        text += "[工作區]\n" + workspace + "\n"
    text += "[可修改範圍]\n" + scope + "\n\n[共用資源]\n" + shared + "\n\n[禁止事項]\n不改 lockfile\n"
    target = Path(directory) / name
    target.write_text(text, encoding="utf-8")
    return str(target)


class ScopeOverlapTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()

    def gate(self, *files, in_flight=()):
        argv = list(files) + (["--in-flight", *in_flight] if in_flight else [])
        return scope_overlap.main(argv)

    # 1. .worktrees 不截斷
    def test_dotted_worktrees_directory_is_not_truncated(self):
        left = write_wp(self.dir, "wp-a.md", "repo.worktrees/wp-a/src/a.py", "無")
        right = write_wp(self.dir, "wp-b.md", "repo.worktrees/wp-b/src/b.py", "無")
        items, missing = scope_overlap.scope_of(left)
        self.assertIsNone(missing)
        self.assertIn("repo.worktrees/wp-a/src/a.py", items)
        self.assertFalse(any(i.endswith("repo.worktree") for i in items), items)
        self.assertEqual(0, self.gate(left, right))

    # 2. 否定資源不衝突
    def test_negative_resource_values_do_not_collide(self):
        shared = "套件:不安裝\n瀏覽器:不使用\n服務:不啟動\nDB:不修改\n帳號:無"
        left = write_wp(self.dir, "wp-a.md", "src/a.py", shared)
        right = write_wp(self.dir, "wp-b.md", "src/b.py", shared)
        items, _ = scope_overlap.scope_of(left)
        self.assertFalse([i for i in items if i.startswith("共用:套件") or i.startswith("共用:瀏覽器")], items)
        self.assertEqual(0, self.gate(left, right))

    # 3. 相同正值衝突
    def test_same_positive_resource_collides(self):
        left = write_wp(self.dir, "wp-a.md", "src/a.py", "DB:canonical")
        right = write_wp(self.dir, "wp-b.md", "src/b.py", "DB：canonical")
        self.assertEqual(1, self.gate(left, right))

    def test_positive_value_still_collides_when_mixed_with_negative(self):
        left = write_wp(self.dir, "wp-a.md", "src/a.py", "瀏覽器:pane|playwright\n套件:不安裝")
        right = write_wp(self.dir, "wp-b.md", "src/b.py", "瀏覽器:pane")
        self.assertEqual(1, self.gate(left, right))

    def test_shared_resources_are_kind_and_name_and_prose_is_sent_back(self):
        # 使用者 2026-12-02 選 A：共用資源寫成句子或沒有種類的名稱時退回，括號裡的說明不讀，兩個平台讀法相同。
        prose = write_wp(self.dir, "prose.md", "src/a.py", "拋棄式 postgres:17（名稱加 wpa 前綴）")
        bare = write_wp(self.dir, "bare.md", "src/b.py", "- win-1")
        self.assertEqual(2, self.gate(prose))
        self.assertEqual(2, self.gate(bare))
        left = write_wp(self.dir, "wp-a.md", "src/c.py", "容器:wpa-pg（拋棄式 postgres:17）、工作電腦:win-1")
        right = write_wp(self.dir, "wp-b.md", "src/d.py", "容器:wpb-pg（拋棄式 postgres:17）\n無（其他不共用）")
        items, missing = scope_overlap.scope_of(left)
        self.assertIsNone(missing)
        self.assertNotIn("共用:postgres:17", items)
        self.assertEqual(0, self.gate(left, right))
        same_machine = write_wp(self.dir, "wp-c.md", "src/e.py", "工作電腦:win-1")
        self.assertEqual(1, self.gate(left, same_machine))

    def test_research_topics_collide_only_when_equal(self):
        a = write_wp(self.dir, "c-1.md", "evidence/C-1/**", "議題:cdc")
        b = write_wp(self.dir, "c-2.md", "evidence/C-2/**", "議題:batch")
        c = write_wp(self.dir, "c-3.md", "evidence/C-3/**", "議題:cdc")
        self.assertEqual(0, self.gate(a, b))
        self.assertEqual(1, self.gate(a, c))

    # 4. recursive scope
    def test_recursive_scope_covers_nested_file_but_single_level_does_not(self):
        deep = write_wp(self.dir, "wp-a.md", "src/**", "無")
        single = write_wp(self.dir, "wp-c.md", "src/*", "無")
        nested = write_wp(self.dir, "wp-b.md", "src/pkg/a.py", "無")
        self.assertEqual(1, self.gate(deep, nested))
        self.assertEqual(0, self.gate(single, nested))

    def test_bare_filenames_and_annotated_lines_are_still_parsed(self):
        # Claude 既有支援：無目錄前綴檔名、行內註記；改成整 token 解析後不得退化
        left = write_wp(self.dir, "wp-a.md", "- `index.html`（新增按鈕）\n- src/a.ts(只改 foo)", "無")
        right = write_wp(self.dir, "wp-b.md", "index.html", "無")
        items, _ = scope_overlap.scope_of(left)
        self.assertIn("index.html", items)
        self.assertIn("src/a.ts", items)
        self.assertEqual(1, self.gate(left, right))

    def test_route_group_parentheses_are_kept(self):
        left = write_wp(self.dir, "wp-a.md", "app/(auth)/page.tsx", "無")
        items, _ = scope_overlap.scope_of(left)
        self.assertIn("app/(auth)/page.tsx", items)

    # 5. 隔離 worktree（同 base）exit 0
    def test_isolated_worktrees_on_same_base_can_run_in_parallel(self):
        left = write_wp(self.dir, "wp-a.md", "src/a.py", "無", path="/tmp/長任務 repo.worktrees/wp-a", worktree="wp-a")
        right = write_wp(self.dir, "wp-b.md", "src/b.py", "無", path="/tmp/長任務 repo.worktrees/wp-b", worktree="wp-b")
        self.assertEqual(0, self.gate(left, right))

    # 6. 同 worktree exit 1（識別值相同，或路徑相同）
    def test_same_worktree_id_collides_even_with_disjoint_scopes(self):
        left = write_wp(self.dir, "wp-a.md", "src/a.py", "無", path="/tmp/a", worktree="shared")
        right = write_wp(self.dir, "wp-b.md", "src/b.py", "無", path="/tmp/b", worktree="shared")
        self.assertEqual(1, self.gate(left, right))

    def test_same_workspace_path_collides_even_with_different_ids(self):
        left = write_wp(self.dir, "wp-a.md", "src/a.py", "無", path="/tmp/canonical", worktree="a")
        right = write_wp(self.dir, "wp-b.md", "src/b.py", "無", path="/tmp/canonical/", worktree="b")
        self.assertEqual(1, self.gate(left, right))

    def test_new_package_is_checked_against_in_flight_worktree(self):
        flying = write_wp(self.dir, "wp-a.md", "src/a.py", "無", worktree="wp-shared")
        other_flying = write_wp(self.dir, "wp-c.md", "src/c.py", "無", worktree="wp-shared")
        new = write_wp(self.dir, "wp-b.md", "src/b.py", "無", worktree="wp-shared")
        self.assertEqual(1, self.gate(new, in_flight=[flying]))
        # 兩個都已在途的包不再互比，只比新包
        fresh = write_wp(self.dir, "wp-d.md", "src/d.py", "無")
        self.assertEqual(0, self.gate(fresh, in_flight=[flying, other_flying]))

    # 7. 缺 [工作區] exit 2
    def test_legacy_package_without_workspace_is_rejected(self):
        legacy = write_wp(self.dir, "legacy.md", "src/a.py", "無", workspace=False)
        ok = write_wp(self.dir, "wp-b.md", "src/b.py", "無")
        self.assertEqual(2, self.gate(ok, legacy))
        self.assertEqual(2, self.gate(ok, in_flight=[legacy]))

    def test_workspace_missing_a_field_is_rejected(self):
        for dropped in ("path", "worktree", "base"):
            fields = {"path": "/tmp/x", "worktree": "x", "base": BASE}
            fields.pop(dropped)
            body = "".join(f"{k}:{v}\n" for k, v in fields.items())
            wp = write_wp(self.dir, f"miss-{dropped}.md", "src/a.py", "無", workspace=body)
            self.assertEqual(2, self.gate(wp), dropped)

    # 8. 相對 path exit 2
    def test_relative_workspace_path_is_rejected(self):
        wp = write_wp(self.dir, "rel.md", "src/a.py", "無", path="repo.worktrees/wp-a")
        self.assertEqual(2, self.gate(wp))

    def test_placeholder_base_is_rejected(self):
        wp = write_wp(self.dir, "ph.md", "src/a.py", "無", base="<commit>")
        self.assertEqual(2, self.gate(wp))

    def test_cli_exit_codes_match_main(self):
        left = write_wp(self.dir, "wp-a.md", "src/a.py", "無", worktree="same")
        right = write_wp(self.dir, "wp-b.md", "src/b.py", "無", worktree="same")
        result = subprocess.run(
            [sys.executable, str(SCRIPTS / "scope-overlap.py"), left, right],
            capture_output=True, text=True,
        )
        self.assertEqual(1, result.returncode, result.stdout)
        self.assertIn("共用:worktree:same", result.stdout)


class SidecarGuardTests(unittest.TestCase):
    def run_guard(self, lines):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "state.md"
            path.write_text("\n".join(f"line {i}" for i in range(lines)) + "\n", encoding="utf-8")
            before = hashlib.sha256(path.read_bytes()).hexdigest()
            result = subprocess.run(
                [sys.executable, str(SCRIPTS / "sidecar-guard.py"), str(path)],
                capture_output=True, text=True,
            )
            after = hashlib.sha256(path.read_bytes()).hexdigest()
            self.assertEqual(before, after, "sidecar-guard 只能報告，不得改寫狀態檔")
            return result.returncode, result.stdout

    def test_150_lines_pass_quietly(self):
        code, out = self.run_guard(150)
        self.assertEqual(0, code)
        self.assertNotIn("提醒", out)

    def test_151_and_180_lines_pass_with_archive_reminder(self):
        for lines in (151, 180):
            code, out = self.run_guard(lines)
            self.assertEqual(0, code, lines)
            self.assertIn("下次派工前", out)

    def test_181_lines_block_new_dispatch(self):
        code, out = self.run_guard(181)
        self.assertEqual(1, code)
        self.assertIn("不得開新工作包", out)
        self.assertIn("active／BLOCKED", out)

    def test_missing_state_file_is_an_argument_error(self):
        self.assertEqual(2, sidecar_guard.main(["/nonexistent/state.md"]))

    def test_template_passes_and_counts_only_closed_work_rows(self):
        template = (SKILL / "templates" / "state.md").read_text(encoding="utf-8")
        rows = (
            "| B-1 | B 技術 | lt-tech-worker-medium | — | abc1234 | /tmp/r.worktrees/B-1／B-1／abc1234 | PASS | 0 | medium | x |\n"
            "| B-2 | B 技術 | lt-tech-worker-medium | — | abc1234 | /tmp/r.worktrees/B-2／B-2／abc1234 | 在途 | 0 | medium | x |\n"
        )
        filled = template.replace("|---|---|---|---|---|---|---|---|---|---|\n", "|---|---|---|---|---|---|---|---|---|---|\n" + rows, 1)
        self.assertNotEqual(template, filled, "範本的工作包表頭應有 10 欄（含工作區）")
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "state.md"
            path.write_text(filled, encoding="utf-8")
            result = subprocess.run(
                [sys.executable, str(SCRIPTS / "sidecar-guard.py"), str(path)],
                capture_output=True, text=True,
            )
        self.assertEqual(0, result.returncode)
        self.assertIn("可封存的已關閉工作包 1 列", result.stdout)


def frontmatter(path):
    text = path.read_text(encoding="utf-8")
    _, head, body = text.split("---", 2)
    return yaml.safe_load(head), body


class AgentDefinitionTests(unittest.TestCase):
    ROLES = {
        "lt-visual-checker": ("medium", "high", "xhigh"),
        "lt-tech-worker": ("medium", "high", "xhigh"),
        "lt-researcher": ("medium", "high", "xhigh"),
        "lt-ui-tester": ("low", "medium", "high"),
    }
    BLOCKED = [
        "git commit -m x", "git push origin main", "git merge main", "git rebase main",
        "git cherry-pick abc", "git worktree add ../x", "git reset --hard", "git tag v1",
        "gh pr merge 3", "gh pr create", "gh release create v1",
        "pnpm add lodash", "npm install lodash", "yarn add x",
    ]
    ALLOWED = [
        "git status --short", "git diff --stat", "git rev-parse --short HEAD", "git log --oneline -3",
        "git tag -l", "cd /tmp/repo.worktrees/wp-a && python3 -m unittest", "npm test", "npm ci",
        "python3 scripts/sidecar-guard.py state.md",
    ]

    def definitions(self):
        for role, tiers in self.ROLES.items():
            for tier in tiers:
                path = AGENTS / f"{role}-{tier}.md"
                self.assertTrue(path.is_file(), path)
                yield role, tier, path

    def test_twelve_definitions_lock_model_effort_and_tools(self):
        seen = 0
        for role, tier, path in self.definitions():
            meta, _ = frontmatter(path)
            tools = [t.strip() for t in meta["tools"].split(",")]
            self.assertEqual("sonnet", meta["model"], path.name)
            self.assertEqual(tier, meta["effort"], path.name)
            self.assertNotIn("Agent", tools, path.name)
            if role != "lt-tech-worker":
                self.assertNotIn("Edit", tools, path.name)
                self.assertNotIn("Write", tools, path.name)
            seen += 1
        self.assertEqual(12, seen)

    def test_git_and_package_hook_blocks_writes_and_allows_reads(self):
        for _, _, path in self.definitions():
            meta, _ = frontmatter(path)
            command = meta["hooks"]["PreToolUse"][0]["hooks"][0]["command"]
            for cmd, expected in [(c, 2) for c in self.BLOCKED] + [(c, 0) for c in self.ALLOWED]:
                payload = '{"tool_name":"Bash","tool_input":{"command":"%s"}}' % cmd
                result = subprocess.run(["bash", "-c", command], input=payload, capture_output=True, text=True)
                self.assertEqual(expected, result.returncode, f"{path.name}: {cmd}")

    def test_tech_workers_stay_inside_declared_workspace(self):
        for tier in self.ROLES["lt-tech-worker"]:
            _, body = frontmatter(AGENTS / f"lt-tech-worker-{tier}.md")
            self.assertIn("[工作區] path", body)


def section(text, heading):
    """取出 `## <heading>` 開頭的那一節（到下一個 `## ` 為止），讓斷言只在該節內成立。"""
    match = re.search(rf"^## {re.escape(heading)}.*?(?=^## |\Z)", text, re.S | re.M)
    return match.group(0) if match else ""


def table_header(text, heading):
    return next((line for line in section(text, heading).splitlines() if line.startswith("|")), "")


class EagerDispatchTests(unittest.TestCase):
    """積極派工：可並行的工作要立刻占滿席位，任一包完成就補派；不然長任務會退化成一包一包跑。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = self.tmp.name
        self.skill = (SKILL / "SKILL.md").read_text(encoding="utf-8")
        self.template = (SKILL / "templates" / "state.md").read_text(encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def gate(self, *files, in_flight=()):
        argv = list(files) + (["--in-flight", *in_flight] if in_flight else [])
        return scope_overlap.main(argv)

    def test_refill_checks_new_package_only_against_still_running_packages(self):
        # 一完成就補派的前提：新解鎖的包只跟「仍在途」的包比對。已完成的包若還留在在途清單，
        # 接續它同一檔案的後續包會被自己的前包擋下，只能等整批收齊——正是積極派工要消滅的空等。
        done = write_wp(self.dir, "B-1.md", "src/auth.py", "無")
        running = write_wp(self.dir, "B-2.md", "src/report.py", "無")
        unlocked = write_wp(self.dir, "B-3.md", "src/auth.py\ntests/test_auth.py", "無")
        self.assertEqual(0, self.gate(unlocked, in_flight=[running]))
        self.assertEqual(1, self.gate(unlocked, in_flight=[done, running]))

    def test_conflict_names_only_colliding_packages_so_the_rest_still_ship(self):
        # 一個交集不該讓整批改成序列：閘要指名是哪幾包撞到，主線才能先把其餘互斥包派出去填席位，
        # 只讓撞到的那包加依賴或隔離後再派。
        a = write_wp(self.dir, "B-1.md", "src/a.py", "DB:canonical")
        b = write_wp(self.dir, "B-2.md", "src/b.py", "無")
        c = write_wp(self.dir, "B-3.md", "src/c.py", "DB:canonical")
        result = subprocess.run(
            [sys.executable, str(SCRIPTS / "scope-overlap.py"), a, b, c], capture_output=True, text=True,
        )
        self.assertEqual(1, result.returncode, result.stdout)
        hits = "\n".join(line for line in result.stdout.splitlines() if line.strip().startswith("- "))
        self.assertIn("B-1.md", hits)
        self.assertIn("B-3.md", hits)
        self.assertNotIn("B-2.md", hits)
        self.assertEqual(0, self.gate(a, b))
        self.assertEqual(1, self.gate(c, in_flight=[a, b]))

    def test_skill_fills_every_free_slot_in_background(self):
        # 只「允許」並行不夠：主線若每輪只派一包、或用前景 Agent 等整批結果回來，席位就一直空著。
        # 等待只能是結束回合等完成通知；輪詢只會空轉，也不會比通知更早補派。
        eager = section(self.skill, "積極派工")
        self.assertTrue(eager, "SKILL.md 缺「積極派工」節")
        for marker in (
            "可派即派", "不留空席", "run_in_background: true", "同一則回覆內",
            "不等同批其他包收齊", "結束回合等完成通知", "不為填席位切出",
        ):
            self.assertIn(marker, eager)

    def test_platform_slot_limit_is_used_and_overflow_is_not_retried(self):
        # 席位數要用平台真實上限，否則不是少派就是撞牆。Claude Code 超過上限時 Agent 呼叫直接失敗、不排隊；
        # 重試會空轉，記成品質錯誤會錯誤升檔、甚至冒充錯 3 讓主線接手實作。
        eager = section(self.skill, "積極派工")
        for marker in (
            "CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS", "Concurrent subagent limit reached", "不重試",
            "不計品質錯誤", "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS",
        ):
            self.assertIn(marker, eager)

    def test_state_template_shows_slots_ready_set_and_underfill_reason(self):
        # 壓縮後主線只信狀態檔：看不出上限、當輪席位、派了幾包與為何少派，就分不出「刻意依序」與「漏派」；
        # 工作包狀態沒有「待派／在途」，下一輪也算不出就緒包與可用席位。
        head = self.template.split("\n## ", 1)[0]
        self.assertIn("並行上限", head)
        self.assertIn("背景派工", head)
        batch = table_header(self.template, "並行批次")
        self.assertIn("可用席位／就緒／派出", batch)
        self.assertIn("少派理由", batch)
        work = table_header(self.template, "工作包")
        for status in ("待派", "在途", "PASS", "FAIL", "BLOCKED"):
            self.assertIn(status, work)

    def test_template_leaves_room_for_guard_before_every_refill(self):
        # 積極派工在每次補派前都跑 sidecar-guard；範本本身若已逼近 150 行，實跑很快撞 180 行硬上限而停派。
        # 也確認新增欄位後 guard 仍數得到並行批次列（封存提示靠它）。
        start = self.template.index("## 並行批次")
        separator = self.template.index("|---", start)
        insert_at = self.template.index("\n", separator) + 1
        row = "| 1 | B-1、B-2 | 20／2／2 | exit 0，無 | — | 並行派出 | 2026-09-27 10:00 |\n"
        filled = self.template[:insert_at] + row + self.template[insert_at:]
        path = Path(self.dir) / "state.md"
        path.write_text(filled, encoding="utf-8")
        result = subprocess.run(
            [sys.executable, str(SCRIPTS / "sidecar-guard.py"), str(path)], capture_output=True, text=True,
        )
        self.assertEqual(0, result.returncode)
        self.assertIn("並行批次 1 列", result.stdout)
        self.assertNotIn("提醒", result.stdout)


def acceptance_state(rows, verdict, approvals=(), padding=0):
    """寫一份含驗收逐條表的狀態檔內容；rows＝[(條文, 狀態, 核准依據)]。padding 用來撐大行數。"""
    text = "# 長任務狀態：t\n\n## 核准變更\n| 日期 | 變更 | 核准者 |\n|---|---|---|\n"
    text += "".join(f"| {a} |\n" for a in approvals)
    text += ("\n## 驗收標準（逐條）\n| # | 條文（原文） | 狀態（PASS／未達／部分／待決／核准不做） | 證據 | 核准依據 |\n"
             "|---|---|---|---|---|\n")
    text += "".join(f"| {i} | {t} | {st} | evidence/x.png＋abc1234 | {ok} |\n" for i, (t, st, ok) in enumerate(rows, 1))
    text += "\n" + "填充\n" * padding + f"\n## 最終判定\n{verdict}\n"
    return text


def run_script(script, text, directory):
    path = Path(directory) / "state.md"
    path.write_text(text, encoding="utf-8")
    before = hashlib.sha256(path.read_bytes()).hexdigest()
    result = subprocess.run([sys.executable, str(script), str(path)], capture_output=True, text=True)
    assert before == hashlib.sha256(path.read_bytes()).hexdigest(), "sidecar-guard 只能報告，不得改寫狀態檔"
    return result.returncode, result.stdout


# 2026-09-28 稽核：主線看得到條文、甚至自記「未達」仍宣稱完成（online-e2e 25 項未過報完成、capture-defects
# 部分 PASS→全數通過、online-check「PASS（附條件）」）。這些情境是守門工具必須擋下的；誠實的進度回報則絕不能誤擋，
# 否則主線會被迫停住（等於另一種卡死）。
GATE_CASES = [
    ("全部 PASS 才宣稱完成", [("A", "PASS", ""), ("B", "PASS", "")], "PASS（候選版 abc1234）", 0),
    ("有部分仍宣稱完成", [("A", "PASS", ""), ("B", "部分", "")], "PASS（候選版 abc1234）", 3),
    ("有待決仍說全部通過", [("A", "PASS", ""), ("B", "待決", "")], "九條全部通過", 3),
    ("條目寫附條件", [("A", "PASS（附條件）", "")], "PASS", 3),
    ("最終判定寫附條件", [("A", "PASS", "")], "PASS（附條件）", 3),
    ("核准不做缺使用者原話", [("A", "PASS", ""), ("B", "核准不做", "")], "完成", 3),
    ("核准不做有原話與時間", [("A", "PASS", ""), ("B", "核准不做", "Jay 09-27 01:11「這條不修」")], "完成", 0),
    ("誠實回報未完成", [("A", "PASS", ""), ("B", "未達", "")], "未完成（1／2，剩 #2）", 0),
    ("誠實判 FAIL", [("A", "PASS", ""), ("B", "未達", "")], "FAIL（#2 未達；其餘已完成）", 0),
    ("範本佔位", [("A", "未達", "")], "<未完成／PASS／FAIL>", 0),
]


class AcceptanceGateTests(unittest.TestCase):
    """放行紀律：判定只能照驗收逐條，宣稱完成而逐條不符時 exit 3，交主線修正、不等人。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = self.tmp.name
        self.guard = SCRIPTS / "sidecar-guard.py"

    def tearDown(self):
        self.tmp.cleanup()

    def test_completion_gate_cases(self):
        for name, rows, verdict, expected in GATE_CASES:
            code, out = run_script(self.guard, acceptance_state(rows, verdict), self.dir)
            self.assertEqual(expected, code, f"{name}\n{out}")

    def test_mismatch_names_the_open_criteria(self):
        # 只說「不一致」不夠：主線要知道是哪幾條，才能改判定或補證據。
        code, out = run_script(self.guard, acceptance_state(
            [("A", "PASS", ""), ("B", "部分", ""), ("C", "待決", "")], "PASS"), self.dir)
        self.assertEqual(3, code)
        self.assertIn("#2", out)
        self.assertIn("#3", out)
        self.assertNotIn("#1［", out)

    def test_every_run_reprints_criteria_and_latest_approval(self):
        # 壓縮後狀態檔 15 次只附回 2 次；每次派工前／判定後跑的守門工具把條文原文與最新核准重印，主線就不必靠記憶。
        rows = [("線上 80 品批次跑完 80/80", "PASS", ""), ("首重通路規格未驗 0", "未達", "")]
        code, out = run_script(self.guard, acceptance_state(
            rows, "未完成", approvals=["2026-09-27 | 重新界定目標 | Jay"]), self.dir)
        self.assertEqual(0, code)
        for text, _, _ in rows:
            self.assertIn(text, out)
        self.assertIn("重新界定目標", out)

    def test_legacy_numbered_criteria_are_printed_but_not_gated(self):
        # 進行中的舊任務沒有狀態欄；守門只能印出條文提醒改格式，不能因為讀不懂而擋住它們。
        text = "## 驗收標準\n1. 舊格式條文甲\n2. 舊格式條文乙\n\n## 最終判定\nPASS\n"
        code, out = run_script(self.guard, text, self.dir)
        self.assertEqual(0, code)
        self.assertIn("舊格式條文甲", out)
        self.assertIn("舊格式", out)

    def test_capacity_block_wins_but_both_problems_are_reported(self):
        # 超過 180 行本來就不得派工（exit 1）；同時存在的完成宣稱不一致也要印出來，否則封存後才發現又得多跑一輪。
        code, out = run_script(self.guard, acceptance_state([("A", "部分", "")], "PASS", padding=200), self.dir)
        self.assertEqual(1, code)
        self.assertIn("不得開新工作包", out)
        self.assertIn("#1［部分］", out)

    def test_template_has_gateable_criteria_table_and_prerequisite_category(self):
        template = (SKILL / "templates" / "state.md").read_text(encoding="utf-8")
        header = table_header(template, "驗收標準")
        for column in ("條文", "狀態", "證據", "核准"):
            self.assertIn(column, header)
        self.assertIn("前置", table_header(template, "待決清單"))


class DisciplineContractTests(unittest.TestCase):
    """技能文字必須寫明放行紀律、前置盤點、外部等待喚醒與提問紀律——這四項是 2026-09-28 稽核的根因修正。"""

    skill = (SKILL / "SKILL.md").read_text(encoding="utf-8")

    def test_release_discipline_forbids_conditional_pass_and_unapproved_criteria_edits(self):
        # 已查證：主線自寫「未達」仍判 PASS（附條件）、自改 AC2 條文；/goal 評估只看主線說法擋不住。
        body = self.skill[self.skill.index("**放行紀律**"):]
        for marker in ("附條件 PASS", "核准變更", "使用者原話與時間", "exit 3", "不停下來等人"):
            self.assertIn(marker, body)

    def test_launch_lists_prerequisites_once_and_keeps_working(self):
        # 16 個任務有約 100 小時花在執行到一半才回頭要權限、帳號、決定。
        start = section(self.skill, "啟動與續接")
        for marker in ("前置盤點", "一次列給使用者", "不等回答"):
            self.assertIn(marker, start)

    def test_external_waits_arm_a_wakeup_before_ending_the_turn(self):
        # CI／主機排程不會通知主線；沒掛監看就結束回合，實測 11 小時沒動靜直到使用者回來。
        eager = section(self.skill, "積極派工")
        for marker in ("run_in_background", "Monitor", "不得只說"):
            self.assertIn(marker, eager)

    def test_question_discipline_limits_what_may_be_asked(self):
        # 2026-09-27：17 題中 13 題是 /goal 已授權且有推薦的修正選擇，1 題使用者前一天已定調。
        pending = section(self.skill, "待決事項")
        for marker in ("**提問紀律**", "要不要修（推薦修）", "集中成一次", "先查待決清單", "單獨看懂"):
            self.assertIn(marker, pending)

    def test_release_approval_is_scoped_and_persists_across_resume(self):
        # The old UAT waited again at release even after its work was prepared.
        # Preserve approval scope so the agent acts when covered and stops only
        # the particular operation when the target or scope changes.
        template = (SKILL / "templates" / "state.md").read_text(encoding="utf-8")
        for marker in ("發布授權核對", "使用者原話與時間", "候選提交", "直接執行、不重問", "範圍或目標改變", "不在續接回合重提"):
            self.assertIn(marker, self.skill)
        for marker in ("## 發布授權", "來源→目標分支／環境", "允許的候選變更範圍與放行條件", "實際候選提交與核對結果"):
            self.assertIn(marker, template)


# ---------- 執行期資源收尾 ----------
# 2026-09-30 實測：16GB 機器記憶體需求 39.8GB、swap 97%。已結束的長任務留下 50 個容器（佔 Docker 95% CPU）、
# 前一波工作包的 dev server 活了 10.5 小時、預覽 server 活了 22–30 天、6 個等待迴圈沒有逾時空轉 12–23 小時。
# 並行閘只問「誰在用」，沒有任何一步問「誰負責關」，所以下面每個測試都在守「關得掉、找得到、不誤殺」。

T0 = dt.datetime(2026, 9, 30, 12, 0, 0)
AFTER = T0 + dt.timedelta(minutes=5)
BEFORE = T0 - dt.timedelta(days=3)


def proc(pid, cwd, ppid=1, pgid=None, start=AFTER, uid=None, command="node server.js"):
    return {"pid": pid, "ppid": ppid, "pgid": pgid or pid, "uid": os.getuid() if uid is None else uid,
            "start": start, "command": command, "cwd": cwd}


def container(name, project="", working_dir="", task="", created=AFTER):
    return {"id": f"id-{name}", "name": name, "created": created, "project": project,
            "working_dir": working_dir, "task": task}


def snapshot(procs=(), containers=(), launchd=()):
    return {"procs": {p["pid"]: p for p in procs}, "uid": os.getuid(), "launchd": set(launchd),
            "containers": None if containers is None else list(containers)}


def resource(rid, wp, pgid, close="wp", reason="", kind="process", **extra):
    record = {"id": rid, "wp": wp, "kind": kind, "close": close, "reason": reason, "command": "npm run dev"}
    if kind == "process":
        record.update(pgid=pgid, start=AFTER.isoformat())
    record.update(extra)
    return record


def task_state(root, packages=(), verdict="未完成", resources=(), task="t", created="2026-09-30 12:00"):
    """在 <root>/.claude/long-task/<task>/ 寫狀態檔（可選帳本）；packages＝[(id, 狀態)]，工作區在 <root>/wt-<id>。"""
    directory = Path(root) / ".claude" / "long-task" / task
    directory.mkdir(parents=True, exist_ok=True)
    rows = "".join(f"| {i} | B | {state} | path:{root}/wt-{i}／worktree:{i}／base:{BASE} |\n" for i, state in packages)
    (directory / "state.md").write_text(
        f"# 長任務狀態：{task}\n\n- 建立：{created}\n\n## 工作包\n"
        "| id | 類型 | 狀態（待派／在途／PASS／FAIL） | 工作區（path／worktree／base） |\n|---|---|---|---|\n"
        f"{rows}\n## 最終判定\n{verdict}\n", encoding="utf-8")
    if resources:
        (directory / "resources.json").write_text(
            json.dumps({"resources": list(resources)}, ensure_ascii=False), encoding="utf-8")
    return directory / "state.md"


class ResourceAuditTests(unittest.TestCase):
    """注入程序／容器實況，驗證守門的判斷；不碰真實系統，結果可重現。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = os.path.realpath(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_judged_package_server_must_be_closed_but_in_flight_one_may_run(self):
        # Rillet 前一波 ui-w1 的 next dev 在該波判定後又活了 10.5 小時；在途包的服務則是正在用，不能誤報。
        state = task_state(self.root, [("B-1", "PASS"), ("B-2", "在途")],
                           resources=[resource("r1", "B-1", 101), resource("r2", "B-2", 102)])
        _, problems = resource_ledger.audit(state, snapshot=snapshot([
            proc(101, f"{self.root}/wt-B-1", ppid=1), proc(102, f"{self.root}/wt-B-2", ppid=1)]))
        self.assertEqual(1, len(problems), problems)
        self.assertIn("r1", problems[0])
        self.assertIn("B-1 已判定", problems[0])

    def test_completion_claim_requires_closing_but_keeps_the_acceptance_preview(self):
        # 最終版預覽要留給使用者驗收（使用者定案），但必須寫理由；主線自用服務在宣稱完成前一定要關。
        state = task_state(self.root, [("B-1", "PASS")], verdict="PASS", resources=[
            resource("r1", "主線", 201, close="final"),
            resource("r2", "B-1", 202, close="acceptance", reason="最終候選版交 Jay 驗收"),
            resource("r3", "B-1", 203, close="acceptance"),
            resource("r4", "主線", 204, close="external", reason="使用者自己的開發資料庫"),
        ])
        live = snapshot([proc(pid, self.root) for pid in (201, 202, 203, 204)])
        _, problems = resource_ledger.audit(state, claimed=True, snapshot=live)
        flagged = sorted(p.split("［")[0] for p in problems)
        self.assertEqual(["r1", "r3"], flagged, problems)
        _, problems = resource_ledger.audit(state, claimed=False, snapshot=live)
        self.assertEqual(["r3"], [p.split("［")[0] for p in problems], "未宣稱完成時 final 資源可以繼續跑")

    def test_unregistered_detached_process_in_workspace_is_reported_without_false_positives(self):
        # 真正漏掉的是「脫離 session、沒人登記」的程序；開機常駐服務、任務前就在跑的服務、別的任務的資源、
        # 還掛在 session 底下的程序、不在任務範圍的程序、別的使用者的程序都不能被當成本任務的殘留。
        other = task_state(self.root, task="other", resources=[resource("r9", "B-9", 207)])
        state = task_state(self.root, [("B-1", "在途")])
        self.assertTrue(other.is_file())
        live = snapshot([
            proc(201, f"{self.root}/wt-B-1"),                    # 要抓：脫離、任務開始後、在工作區內
            proc(202, self.root, start=BEFORE),                  # 任務開始前就在跑
            proc(203, self.root),                                # launchd 常駐
            proc(204, self.root, ppid=4242),                     # 還掛在 session 底下
            proc(205, "/somewhere/else"),                        # 不在任務範圍
            proc(206, self.root, uid=os.getuid() + 1),           # 別的使用者
            proc(207, self.root),                                # 其他任務帳本登記過
        ], launchd={203})
        _, problems = resource_ledger.audit(state, snapshot=live)
        self.assertEqual(1, len(problems), problems)
        self.assertIn("pid 201", problems[0])

    def test_unregistered_compose_project_is_reported_once_per_project(self):
        # 今天最大宗是 compose：一個專案 7 個容器，回報要以專案為單位，主線才知道要收哪一組。
        state = task_state(self.root, [("B-1", "在途")], resources=[
            resource("r1", "B-1", None, kind="compose", project="lt-registered")])
        live = snapshot(containers=[
            container("lt-b1-api-1", "lt-b1", f"{self.root}/wt-B-1"),
            container("lt-b1-db-1", "lt-b1", f"{self.root}/wt-B-1"),
            container("ops-db", "ops", self.root, created=BEFORE),          # 任務前就在跑的開發資料庫
            container("reg-1", "lt-registered", self.root),                  # 已登記
            container("pg-x", task="t"),                                     # docker run 帶 lt.task 標籤
            container("elsewhere-1", "far", "/somewhere/else"),
        ])
        _, problems = resource_ledger.audit(state, snapshot=live)
        self.assertEqual(2, len(problems), problems)
        self.assertTrue(any("compose 專案 lt-b1（2 個容器" in p for p in problems), problems)
        self.assertTrue(any("容器 pg-x" in p for p in problems), problems)

    def test_candidate_and_archived_workspaces_named_in_task_records_are_in_scope(self):
        # 2026-09-30 對現役 Rillet 任務唯讀演練：整合候選版 worktree 不屬任何工作包，前一波工作包
        # 又已封存進 archive.md；只看工作包表時 next dev 3850 與兩個 vite-node 全都掃不到。紀錄提到的同 repo
        # worktree 與封存工作包的工作區要納入；紀錄沒提到的（別的 session 剛開的 worktree）不能納入。
        repo = Path(self.root) / "repo"
        git = lambda *args: subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True)
        repo.mkdir()
        git("init", "-q")
        git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init")
        for name in ("wt-candidate", "wt-other"):
            git("worktree", "add", "-q", "--detach", f"{self.root}/{name}")
        state = task_state(str(repo), [("B-1", "在途")])
        (state.parent / "archive.md").write_text(
            f"## 工作包\n| id | 類型 | 狀態 | 工作區（path／worktree／base） |\n|---|---|---|---|\n"
            f"| B-0 | B | PASS | path:{self.root}/wt-archived／worktree:B-0／base:{BASE} |\n\n"
            f"整合候選版在 {self.root}/wt-candidate/app 起 next dev 3850。\n", encoding="utf-8")
        live = snapshot([proc(301, f"{self.root}/wt-candidate/app"), proc(302, f"{self.root}/wt-archived"),
                         proc(303, f"{self.root}/wt-other")])
        _, problems = resource_ledger.audit(state, snapshot=live)
        # v1.8.0 起任務期間建立、紀錄寫到的 wt-candidate 另列「未登記 工作樹」；這裡只看程序的範圍。
        processes = [p for p in problems if "程序 " in p]
        self.assertEqual(["pid 301", "pid 302"], sorted(p.split("程序 ")[1].split("（")[0] for p in processes), problems)

    def test_resources_started_after_the_last_state_write_belong_to_no_finished_task(self):
        # 202 份真實狀態檔實測：被 git 帶進整合候選版 worktree 的 6 份舊任務（09-15～22 已結案）會把今天才啟動的
        # Rillet 服務算到自己頭上。狀態檔最後寫入之後才出現的程序與容器，不能歸給這個任務。
        state = task_state(self.root, [("B-1", "PASS")], verdict="PASS")
        written = dt.datetime.fromtimestamp(state.stat().st_mtime)
        later = written + dt.timedelta(minutes=10)
        live = snapshot([proc(401, self.root, start=later)],
                        containers=[container("late-1", "late", self.root, created=later)])
        self.assertEqual([], resource_ledger.audit(state, snapshot=live)[1])
        live = snapshot([proc(402, self.root, start=written - dt.timedelta(minutes=1))])
        self.assertEqual(1, len(resource_ledger.audit(state, snapshot=live)[1]))

    def test_a_later_work_package_status_write_extends_the_scan_window(self):
        # 2026-10-15 起狀態檔只在送驗、判定、發版節點改寫，派出與收回只改 wp/<id>.md 的 [狀態] 行。
        # 兩個節點之間派出的工作包若啟動常駐程序，守門仍要看得到，不能因狀態檔沒動就漏掃。
        state = task_state(self.root, [("B-1", "在途")])
        written = dt.datetime.fromtimestamp(state.stat().st_mtime)
        started = written + dt.timedelta(minutes=5)
        wp = state.parent / "wp"
        wp.mkdir(exist_ok=True)
        status = wp / "B-1.md"
        status.write_text('[工作包] id=B-1\n[狀態] {"list":"inFlight","handle":"agent:a"}\n', encoding="utf-8")
        stamp = (written + dt.timedelta(minutes=10)).timestamp()
        os.utime(status, (stamp, stamp))
        live = snapshot([proc(403, self.root, start=started)])
        self.assertEqual(1, len(resource_ledger.audit(state, snapshot=live)[1]))

    def test_docker_unavailable_is_disclosed_not_treated_as_clean(self):
        # docker 沒開時不能默默當成「沒有容器」，否則最大宗的殘留會被當成已清乾淨。
        state = task_state(self.root, [("B-1", "在途")])
        shown, problems = resource_ledger.audit(state, snapshot=snapshot(containers=None))
        self.assertEqual([], problems)
        self.assertIn("docker 不可用", shown[0])

    def test_container_stop_uses_registered_ids_and_leaves_replacements_alone(self):
        # Compose 專案名會被重用；舊任務的帳本若只記名稱，會把之後重建的新容器誤停。
        state = task_state(self.root, [("B-1", "在途")])
        old = container("old-api", "shared", self.root)
        original = resource_ledger.docker_containers
        try:
            resource_ledger.docker_containers = lambda: [old]
            self.assertEqual(0, resource_ledger.main([
                "register", "--state", str(state), "--wp", "B-1", "--compose-project", "shared"]))
        finally:
            resource_ledger.docker_containers = original
        saved = resource_ledger.load(state.parent / "resources.json")["resources"][0]
        self.assertEqual([old["id"]], [item["id"] for item in saved["container_identities"]])

        replacement = container("new-api", "shared", self.root)
        calls = []
        old_run = resource_ledger.subprocess.run
        try:
            resource_ledger.subprocess.run = lambda argv, **kwargs: calls.append(argv)
            ok, note = resource_ledger.terminate(saved, snapshot(containers=[replacement]))
        finally:
            resource_ledger.subprocess.run = old_run
        self.assertTrue(ok)
        self.assertEqual([], calls, "身分不符的新容器不得交給 docker stop")
        self.assertIn("身分不符", note)
        self.assertIn("未動", note)

    def test_state_outside_a_task_layout_is_not_scanned(self):
        # 沒有帳本、不在長任務目錄、也沒有工作區時不掃系統：既有測試與舊任務不該多出環境依賴。
        path = Path(self.root) / "state.md"
        path.write_text(acceptance_state([("A", "PASS", "")], "PASS"), encoding="utf-8")
        original = resource_ledger.take_snapshot
        resource_ledger.take_snapshot = lambda: self.fail("不應讀取系統實況")
        try:
            self.assertEqual(([], []), resource_ledger.audit(path))
        finally:
            resource_ledger.take_snapshot = original

    def test_guard_exit_4_only_after_capacity_and_claim_checks(self):
        # 優先序 1＞3＞4：容量爆了本來就不得派工；宣稱不一致也先處理；資源問題不能蓋掉這兩個訊息。
        state = task_state(self.root, [("B-1", "PASS")], resources=[resource("r1", "B-1", 101)])
        live = snapshot([proc(101, self.root)])
        before = hashlib.sha256(state.read_bytes()).hexdigest()
        self.assertEqual(4, sidecar_guard.main([str(state)], snapshot=live))
        self.assertEqual(before, hashlib.sha256(state.read_bytes()).hexdigest(), "守門只能報告，不得改寫狀態檔")
        self.assertEqual(0, sidecar_guard.main([str(state)], snapshot=snapshot()))
        text = state.read_text(encoding="utf-8").replace("## 最終判定\n未完成", "## 最終判定\nPASS（附條件）")
        state.write_text(text, encoding="utf-8")
        self.assertEqual(3, sidecar_guard.main([str(state)], snapshot=live))
        state.write_text(text + "填充\n" * 200, encoding="utf-8")
        self.assertEqual(1, sidecar_guard.main([str(state)], snapshot=live))


class ResourceLedgerProcessTests(unittest.TestCase):
    """用真的程序驗證：關得掉整組、到期自己關、不誤殺 PID 被重用的程序、等待一定有逾時、真實掃描抓得到殘留。"""

    ledger_script = str(SCRIPTS / "resource-ledger.py")

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = os.path.realpath(self.tmp.name)
        created = (dt.datetime.now() - dt.timedelta(minutes=1)).strftime("%Y-%m-%d %H:%M")
        self.state = task_state(self.root, [("B-1", "在途")], created=created)
        self.cleanup_pids = []

    def tearDown(self):
        for pid in self.cleanup_pids:
            for kill in (lambda: os.killpg(pid, signal.SIGKILL), lambda: os.kill(pid, signal.SIGKILL)):
                try:
                    kill()
                except (ProcessLookupError, PermissionError):
                    pass
        data = resource_ledger.load(self.state.parent / "resources.json")
        for res in data["resources"]:
            if res.get("pgid"):
                try:
                    os.killpg(res["pgid"], signal.SIGKILL)
                except (ProcessLookupError, PermissionError):
                    pass
        self.tmp.cleanup()

    def cli(self, *args, timeout=60):
        return subprocess.run([sys.executable, self.ledger_script, *args], capture_output=True, text=True,
                              cwd=self.root, timeout=timeout)

    def ledger(self):
        return resource_ledger.load(self.state.parent / "resources.json")["resources"]

    @staticmethod
    def group_alive(pgid):
        try:
            os.killpg(pgid, 0)
            return True
        except ProcessLookupError:
            return False

    def wait_until(self, predicate, seconds):
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline:
            if predicate():
                return True
            time.sleep(0.1)
        return predicate()

    def test_stop_terminates_the_whole_process_group_and_records_it(self):
        # npm → node 這種會再生子程序的服務，只殺最上層會留下孫程序；stop 要收整組並核對真的停了。
        spawn = "import subprocess, time; subprocess.Popen(['sleep', '61']); time.sleep(61)"
        result = self.cli("start", "--state", str(self.state), "--wp", "B-1", "--", sys.executable, "-c", spawn)
        self.assertEqual(0, result.returncode, result.stderr)
        pgid = self.ledger()[0]["pgid"]
        self.assertTrue(self.wait_until(lambda: len(resource_ledger.members(self.ledger()[0],
                                                                            {"procs": resource_ledger.ps_table()})) >= 3, 5))
        result = self.cli("stop", "--state", str(self.state), "--wp", "B-1")
        self.assertEqual(0, result.returncode, result.stdout + result.stderr)
        self.assertFalse(self.group_alive(pgid))
        self.assertIsNotNone(self.ledger()[0]["stopped_at"])

    def test_ttl_closes_the_resource_without_anyone_stopping_it(self):
        # 使用者定案：忘了關的預覽最多活 3 天。這一條不能靠主線記得，所以由程序自己到期收掉並記帳。
        result = self.cli("start", "--state", str(self.state), "--wp", "B-1", "--ttl", "1s", "--", "sleep", "62")
        self.assertEqual(0, result.returncode, result.stderr)
        pgid = self.ledger()[0]["pgid"]
        self.assertTrue(self.wait_until(lambda: not self.group_alive(pgid), 8), "TTL 到期後程序仍在")
        self.assertTrue(self.wait_until(lambda: "到期" in (self.ledger()[0].get("stop_note") or ""), 3), self.ledger())

    def test_natural_child_exit_still_reaps_term_ignoring_descendant_before_stopped(self):
        # 直接 child 結束不代表服務整組結束；忽略 TERM 的後代必須升級 KILL，帳本才能寫 stopped。
        pid_file = Path(self.root) / "descendant.pid"
        descendant = ("import os,pathlib,signal,time; "
                      f"pathlib.Path({str(pid_file)!r}).write_text(str(os.getpid())); "
                      "signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(60)")
        child = ("import subprocess,sys,time; "
                 f"subprocess.Popen([sys.executable, '-c', {descendant!r}]); time.sleep(0.5)")
        result = self.cli("start", "--state", str(self.state), "--wp", "B-1", "--",
                          sys.executable, "-c", child)
        self.assertEqual(0, result.returncode, result.stderr)
        pgid = self.ledger()[0]["pgid"]
        self.assertTrue(self.wait_until(pid_file.exists, 3), "後代未啟動")
        descendant_pid = int(pid_file.read_text())
        self.assertTrue(self.wait_until(lambda: bool(self.ledger()[0].get("stopped_at")), 16),
                        (self.ledger(), [p for p in resource_ledger.ps_table().values() if p["pgid"] == pgid]))
        self.assertTrue(self.wait_until(lambda: descendant_pid not in resource_ledger.ps_table(), 3),
                        "忽略 TERM 的後代沒有被 KILL")
        self.assertTrue(self.wait_until(lambda: not self.group_alive(pgid), 3), "stopped 後 process group 仍存活")

    def test_acceptance_preview_needs_a_reason_and_defaults_to_72_hours(self):
        result = self.cli("start", "--state", str(self.state), "--wp", "B-1", "--close", "acceptance", "--", "sleep", "63")
        self.assertEqual(2, result.returncode)
        self.assertEqual([], self.ledger())
        result = self.cli("start", "--state", str(self.state), "--wp", "B-1", "--close", "acceptance",
                          "--reason", "最終候選版交使用者驗收", "--", "sleep", "63")
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(72 * 3600, self.ledger()[0]["ttl"])
        # 只指定工作包時不會順手關掉要給使用者驗收的預覽。
        self.cli("stop", "--state", str(self.state), "--wp", "B-1")
        self.assertTrue(self.group_alive(self.ledger()[0]["pgid"]))
        self.assertEqual(0, self.cli("stop", "--state", str(self.state), "--id", "r1").returncode)
        self.assertFalse(self.group_alive(self.ledger()[0]["pgid"]))

    def test_stop_never_kills_a_process_that_reused_the_pid(self):
        # 登記後原程序可能早已結束、PID 被別的程序拿走；stop 核對啟動時間，對不上就不動它。
        victim = subprocess.Popen(["sleep", "64"], start_new_session=True)
        self.cleanup_pids.append(victim.pid)
        self.assertEqual(0, self.cli("register", "--state", str(self.state), "--wp", "B-1",
                                     "--pid", str(victim.pid)).returncode)
        path = self.state.parent / "resources.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        data["resources"][0]["start"] = "2000-01-01T00:00:00"
        path.write_text(json.dumps(data), encoding="utf-8")
        self.cli("stop", "--state", str(self.state), "--all")
        self.assertIsNone(victim.poll(), "PID 被重用時不得被關閉")

    def test_wait_requires_a_timeout_and_reports_it(self):
        # 今天 6 個手寫等待迴圈沒有逾時、空轉 12–23 小時；逾時是必填，逾時要以非 0 回報叫醒主線。
        self.assertEqual(2, self.cli("wait", "--", "true").returncode)
        begin = time.monotonic()
        result = self.cli("wait", "--timeout", "1s", "--interval", "0.2s", "--", "false")
        self.assertEqual(124, result.returncode)
        self.assertIn("TIMEOUT", result.stdout)
        self.assertLess(time.monotonic() - begin, 10)
        result = self.cli("wait", "--timeout", "5s", "--", "test -d /")
        self.assertEqual(0, result.returncode, result.stdout)
        self.assertIn("READY", result.stdout)

    def test_real_scan_reports_a_detached_process_left_in_the_workspace(self):
        # 端到端：`cmd &` 讓程序脫離 session（父程序變 1），這正是 next dev、預覽 server 殘留的方式。
        time.sleep(1.1)  # ps 的啟動時間只到秒；隔開一秒，程序才確定晚於狀態檔的寫入時間
        subprocess.run(["sh", "-c", f"cd '{self.root}' && exec sleep 65 >/dev/null 2>&1 &"], check=True)
        found = []
        self.assertTrue(self.wait_until(lambda: found.extend(
            p["pid"] for p in resource_ledger.ps_table().values() if p["command"] == "sleep 65" and p["ppid"] == 1) or found, 3))
        self.cleanup_pids.extend(found)
        # 狀態檔最後寫入之後才啟動的程序還不歸這個任務；主線照流程先更新狀態檔、再跑守門，就會被掃到。
        self.assertEqual(0, self.cli("check", "--state", str(self.state)).returncode)
        os.utime(self.state, None)
        result = self.cli("check", "--state", str(self.state))
        self.assertEqual(4, result.returncode, result.stdout + result.stderr)
        self.assertIn(f"未登記 程序 pid {found[0]}", result.stdout)
        # 補登記後就有主人，守門不再擋；關掉後帳本記下停止。
        self.assertEqual(0, self.cli("register", "--state", str(self.state), "--wp", "B-1", "--pid", str(found[0])).returncode)
        self.assertEqual(0, self.cli("check", "--state", str(self.state)).returncode)
        self.assertEqual(0, self.cli("stop", "--state", str(self.state), "--all").returncode)
        self.assertTrue(self.wait_until(lambda: not any(
            p["pid"] == found[0] for p in resource_ledger.ps_table().values()), 5))


class ResourceContractTests(unittest.TestCase):
    """技能文字與範本必須把收尾寫進主線每天會走的路：派工前／判定後的守門、工作包提示、等待方式。"""

    skill = (SKILL / "SKILL.md").read_text(encoding="utf-8")

    def test_skill_states_when_to_close_and_what_the_guard_blocks(self):
        body = section(self.skill, "執行期資源收尾")
        for marker in ("resource-ledger.py", "--close wp", "--close final", "--close acceptance", "--close external",
                       "72 小時", "exit 4", "不等使用者", "不自動關閉", "launchd", "lt.task", "nohup"):
            self.assertIn(marker, body)
        eager = section(self.skill, "積極派工")
        self.assertIn("resource-ledger.py wait --timeout", eager)

    def test_template_and_package_prompt_carry_the_ledger(self):
        template = (SKILL / "templates" / "state.md").read_text(encoding="utf-8")
        self.assertIn("resources.json", template)
        execution = (SKILL / "references" / "execution.md").read_text(encoding="utf-8")
        self.assertIn("[常駐資源]", execution)

    def test_tech_workers_may_write_only_the_ledger_and_must_stop_their_servers(self):
        # 技術子代理自測常要起 dev server；定義若只寫「不動狀態檔」，它不是拒絕登記就是用 & 丟背景——正是殘留來源。
        for tier in ("medium", "high", "xhigh"):
            body = (AGENTS / f"lt-tech-worker-{tier}.md").read_text(encoding="utf-8")
            for marker in ("resource-ledger.py start", "stop --state", "`resources.json` 除外", "nohup"):
                self.assertIn(marker, body, f"{tier}: {marker}")


class SharedSpecTests(unittest.TestCase):
    @canonical_only
    def test_spec_copies_match_root_spec(self):
        spec = (REPOSITORY / "SPEC.md").read_text(encoding="utf-8")
        for copy in (
            SKILL / "references" / "spec.md",
            REPOSITORY / "codex" / ".agents" / "skills" / "goal-orchestrator" / "references" / "spec.md",
        ):
            self.assertEqual(spec, copy.read_text(encoding="utf-8"), copy)

    @canonical_only
    def test_common_behavioral_cases_are_verbatim_in_claude_adapter(self):
        common = {}
        for line in (REPOSITORY / "tests" / "behavioral-cases.md").read_text(encoding="utf-8").splitlines():
            number, _, text = line.partition(". ")
            if number.isdigit():
                common[int(number)] = text
        adapter, numbers = {}, []
        for line in (SKILL / "references" / "behavioral-cases.md").read_text(encoding="utf-8").splitlines():
            cells = [c.strip() for c in line.strip().strip("|").split(" | ")]
            if len(cells) == 3 and cells[0].isdigit():
                adapter[int(cells[0])] = cells[1]
                numbers.append(int(cells[0]))
        # Claude 專屬案例若沿用共同案例的編號，會把共同案例蓋掉，新增的共同案例就沒人驗。
        self.assertEqual(len(numbers), len(set(numbers)), f"案例編號重複：{numbers}")
        self.assertGreaterEqual(len(common), 25)
        for number, text in common.items():
            self.assertEqual(text, adapter.get(number), f"case {number}")

    @canonical_only
    def test_both_adapters_carry_the_shared_eager_dispatch_rule(self):
        # 積極派工是共同語意：只有一個平台做到，另一個平台的長任務仍會一包一包跑；
        # 少派必記理由也要兩邊都有，否則該平台的空席位無從稽核。
        spec = (REPOSITORY / "SPEC.md").read_text(encoding="utf-8")
        self.assertIn("17. 積極派工（可派即派、不留空席）", spec)
        codex = REPOSITORY / "codex" / ".agents" / "skills" / "goal-orchestrator"
        for skill_dir in (SKILL, codex):
            text = "".join(
                (skill_dir / name).read_text(encoding="utf-8") for name in ("SKILL.md", "references/execution.md")
            )
            for marker in ("可派即派", "一次全部派出", "只派一包", "少於可用席位"):
                self.assertIn(marker, text, f"{skill_dir.name}: {marker}")

    @canonical_only
    def test_both_adapters_carry_the_evidence_carryover_rule(self):
        # 2026-10-16 GDB Gate 2：三處小修正讓整套視覺查核（約 2.8 小時、上億 token）從頭重跑。
        # v0.29.0 改成預設只重驗受影響部分；v0.30.0 依使用者同日補充再收斂：連帶範圍（引用與呼叫鏈、
        # 研究的來源與截止時點）一定要追，但執行端不整套重跑，最終由監督分功能段落全套驗收一次。
        # 沒追連帶範圍，程式與研究的沿用就沒有依據；執行端與監督各跑一次全套，最後一關等於做兩遍；
        # 像素比對只寫在規則裡、沒有工具，執行端每次換版都得臨時自製；只改一個平台，另一個平台照舊流程跑。
        # v0.34.0（使用者 2026-10-29）：GDB V32 整套自動化測試每版跑 3～4 次；改成每版只跑受影響範圍，
        # 整套只在最終候選的乾淨匯出跑一次，監督核對紀錄、做突變抽查與主機讀回，不再重跑整套。
        # v1.4.0（使用者 2026-11-11）：WebRPA 中途版本仍整場重跑閘門；最終整套改由監督在自己的工作區親自跑、
        # 不沿用執行端結果。v1.4.1 同日補正：中途版本監督只看主線報告、不重跑；新規則由 test_v140_test_split.cjs 釘住。
        # v1.16.0（使用者 2026-11-25）：改成區段驗收，結案只重測聯動範圍並交付真人QA驗收腳本，不再有最終整套與分功能段落全套驗收。
        # V7 的結案分工改為整合線跑、監督審證、真人與 AI 做最終驗收。
        spec = (REPOSITORY / "SPEC.md").read_text(encoding="utf-8")
        for marker in (
            "執行端只重驗受影響範圍、其連帶範圍及既定必要回歸",
            "未受影響項目的舊證據預設沿用",
            "沿引用與呼叫鏈",
            "改到共用基礎",
            "判斷不出影響時，重驗該功能段落",
            "所有區段通過後只重測有聯動到的範圍",
            "整合線跑跨段測試、保存原件",
            "契約明定獨立實跑、突變抽查",
            "主機讀回",
            "scripts/pixel-diff.js",
            "再交付真人QA驗收腳本",
            "執行端不另跑全套人工回歸",
        ):
            self.assertIn(marker, spec, marker)
        for gone in ("未變依賴的舊證據只能在契約或最新使用者授權允許", "對最終候選版做一次完整同版回歸", "該範圍整套重驗", "自動化測試每版整套跑", "整套自動化測試只在最終候選版的乾淨匯出跑一次", "分功能段落做一次全套驗收",
                     # Jay 2026-11-26: the C research line left this skill, so research cutoff carry-over left the spec too.
                     "截止時點往後移時"):
            self.assertNotIn(gone, spec, gone)
        codex = REPOSITORY / "codex" / ".agents" / "skills"
        claude = ADAPTER / "skills"
        for orchestrator in (claude / "long-task-orchestrator", codex / "goal-orchestrator"):
            text = "".join((orchestrator / name).read_text(encoding="utf-8") for name in ("SKILL.md", "references/execution.md"))
            for marker in ("附沿用核對後沿用", "連帶範圍", "pixel-diff.js capture", "pixel-diff.js compare", "needsReverify", "沿用核對", "主線不另跑全套人工回歸", "結案只重測有聯動到的範圍"):
                self.assertIn(marker, text, f"{orchestrator.name}: {marker}")
            self.assertNotIn("做一次完整同版回歸", text, orchestrator.name)
            self.assertNotIn("自動化測試每版整套跑", text, orchestrator.name)
            self.assertTrue((orchestrator / "scripts" / "pixel-diff.js").is_file(), orchestrator.name)
        for supervisor in (claude / "long-task-supervisor", codex / "long-task-supervisor"):
            acceptance = (supervisor / "references" / "acceptance.md").read_text(encoding="utf-8")
            for marker in ("未受影響的案例沿用原證據", "記下來源版本、核對依據及適用條文", "needsReverify", "少列就拒收", "定向重驗舊 PASS", "真人QA驗收腳本", "契約指定結案同版全套、獨立實跑或突變抽查"):
                self.assertIn(marker, acceptance, f"{supervisor}: {marker}")
            review = (supervisor / "references" / "event-review.md").read_text(encoding="utf-8")
            self.assertIn("換版沿用的項目查影響清單", review, str(supervisor))
            self.assertIn("結案由監督審查聯動範圍的實測原件並交付真人QA驗收腳本", review, str(supervisor))
            skill = (supervisor / "SKILL.md").read_text(encoding="utf-8")
            self.assertIn("監督審查聯動範圍的實測原件並交付真人QA驗收腳本", skill, str(supervisor))
            self.assertNotIn("分功能段落全套驗收", skill, str(supervisor))
            self.assertNotIn("最終放行前須有完整同版回歸", skill, str(supervisor))
        for effort in ("medium", "high", "xhigh"):
            agent = (AGENTS / f"lt-visual-checker-{effort}.md").read_text(encoding="utf-8")
            for marker in ("pixel-diff.js capture", "pixel-diff.js compare", "沿用核對", "有差異的區塊仍要親眼判定"):
                self.assertIn(marker, agent, f"{effort}: {marker}")

    @canonical_only
    def test_both_adapters_carry_the_visual_pipeline_rule(self):
        # 2026-10-15～16 GDB：時間不是花在閒置，而是所有截圖排在唯一的瀏覽器控制上、一次修一個點、
        # 每個效能包重搭量測環境。只改一個平台，另一個平台的視覺任務照舊排隊；規則沒寫進子代理定義，
        # 派出去的查核仍逐張用互動瀏覽器重拍，監督也看不出執行端在逐點派修。
        spec = (REPOSITORY / "SPEC.md").read_text(encoding="utf-8")
        # v0.32.0：GDB 實測平台瀏覽器截圖排版與批次截圖一致、但把高彩度顏色調淡；首次採用要抽查，顏色以批次截圖判定。
        # v0.33.0：截圖改批次後瓶頸移到看圖，一個子代理看 50 張首屏約 30 分鐘、另有 2 個名額閒著；規則只寫「可以」並行就不會被採用。
        for marker in ("28. 畫面成品查核", "批次截圖腳本一次截完", "先掃完全部頁面", "同一份樣式來源", "量測腳本與固定設定", "契約明文指定截圖用的瀏覽器或工具時照契約", "以平台瀏覽器同版截圖抽查", "顏色與對比以批次截圖判定", "預設按頁分給 2～3 個查核子代理並行判讀"):
            self.assertIn(marker, spec, marker)
        codex = REPOSITORY / "codex" / ".agents" / "skills"
        claude = ADAPTER / "skills"
        for orchestrator in (claude / "long-task-orchestrator", codex / "goal-orchestrator"):
            text = "".join((orchestrator / name).read_text(encoding="utf-8") for name in ("SKILL.md", "references/execution.md"))
            for marker in ("## 畫面成品查核流程", "#畫面成品查核流程", "瀏覽器能力", "capture-batch", "compare-batch", "--top", "一趟走完", "先掃完", "同一份樣式來源", "效能量測", "渲染一致性抽查", "顏色與對比以批次截圖判定", "看圖依圖量分工", "預設按頁分給 2～3 個子代理並行看"):
                self.assertIn(marker, text, f"{orchestrator.name}: {marker}")
        for supervisor in (claude / "long-task-supervisor", codex / "long-task-supervisor"):
            acceptance = (supervisor / "references" / "acceptance.md").read_text(encoding="utf-8")
            for marker in ("第一次全面掃描完成前就逐點派修", "沿用第一個效能包的量測腳本", "卻只派一個查核子代理"):
                self.assertIn(marker, acceptance, f"{supervisor}: {marker}")
            # v0.33.0：主線自己做的工作包（handle 為 main）被當成測試程序、只看證據檔修改時間，GDB 7 小時誤報停住 6 次。
            dispatch = (supervisor / "references" / "dispatch.md").read_text(encoding="utf-8")
            self.assertIn("填 `main`", dispatch, str(supervisor))
            runtime = (supervisor / "references" / "runtime.md").read_text(encoding="utf-8")
            self.assertIn("的主線包不算程序", runtime, str(supervisor))
        for effort in ("medium", "high", "xhigh"):
            agent = (AGENTS / f"lt-visual-checker-{effort}.md").read_text(encoding="utf-8")
            for marker in ("pixel-diff.js capture-batch", "--top", "不再用 Browser pane 逐張重拍", "內容狀態", "顏色與對比以批次截圖判定"):
                self.assertIn(marker, agent, f"{effort}: {marker}")
        for effort in ("low", "medium", "high"):
            agent = (AGENTS / f"lt-ui-tester-{effort}.md").read_text(encoding="utf-8")
            self.assertIn("一趟走完", agent, effort)

    @canonical_only
    def test_both_guards_enforce_the_same_completion_gate(self):
        # 放行紀律是共同語意：兩個平台的守門工具對同一份狀態檔必須給出同一個結論，否則同一個任務換平台就換標準。
        codex_guard = REPOSITORY / "codex" / ".agents" / "skills" / "goal-orchestrator" / "scripts" / "sidecar-guard.py"
        with tempfile.TemporaryDirectory() as directory:
            for name, rows, verdict, expected in GATE_CASES:
                text = acceptance_state(rows, verdict)
                claude_code, _ = run_script(SCRIPTS / "sidecar-guard.py", text, directory)
                codex_code, _ = run_script(codex_guard, text, directory)
                self.assertEqual((expected, expected), (claude_code, codex_code), name)

    @canonical_only
    def test_both_adapters_ship_the_same_resource_ledger_and_gate(self):
        # 執行期資源收尾是共同語意：今天最大宗的 50 個容器是 Codex 長任務留下的，只修一邊等於沒修。
        spec = (REPOSITORY / "SPEC.md").read_text(encoding="utf-8")
        self.assertIn("27. 執行期資源收尾", spec)
        codex = REPOSITORY / "codex" / ".agents" / "skills" / "goal-orchestrator"
        self.assertEqual((SCRIPTS / "resource-ledger.py").read_bytes(),
                         (codex / "scripts" / "resource-ledger.py").read_bytes(), "兩邊帳本工具必須是同一份")
        for skill_dir in (SKILL, codex):
            text = (skill_dir / "SKILL.md").read_text(encoding="utf-8")
            for marker in ("## 執行期資源收尾", "resource-ledger.py", "--close acceptance", "exit 4" if skill_dir == SKILL else "回 4"):
                self.assertIn(marker, text, f"{skill_dir.name}: {marker}")
            self.assertIn("resources.json", (skill_dir / "templates" / "state.md").read_text(encoding="utf-8"))
        spec_ = importlib.util.spec_from_file_location("codex_sidecar_guard_for_resources", codex / "scripts" / "sidecar-guard.py")
        codex_guard = importlib.util.module_from_spec(spec_)
        spec_.loader.exec_module(codex_guard)
        with tempfile.TemporaryDirectory() as directory:
            root = os.path.realpath(directory)
            cases = [
                ("已判定包的服務還在跑", [("B-1", "PASS")], "未完成", [resource("r1", "B-1", 101)], [proc(101, root)], 4),
                ("在途包的服務", [("B-1", "在途")], "未完成", [resource("r1", "B-1", 101)], [proc(101, root)], 0),
                ("宣稱完成但主線服務在跑", [("B-1", "PASS")], "PASS", [resource("r1", "主線", 101, close="final")], [proc(101, root)], 4),
                ("未登記的脫離程序", [("B-1", "在途")], "未完成", [], [proc(102, root)], 4),
                ("服務已自行結束", [("B-1", "PASS")], "PASS", [resource("r1", "B-1", 101)], [], 0),
            ]
            for index, (name, packages, verdict, resources, procs, expected) in enumerate(cases):
                state = task_state(root, packages, verdict=verdict, resources=resources, task=f"case{index}")
                live = snapshot(procs)
                self.assertEqual((expected, expected), (sidecar_guard.main([str(state)], snapshot=live),
                                                        codex_guard.main([str(state)], snapshot=live)), name)

    @canonical_only
    def test_both_adapters_ship_the_same_scope_gate(self):
        # 並行派工閘是共同語意（不變量 12）。兩邊 2026-09-23 各寫一份後讀法分歧，獨占工作區也一起漏掉子目錄與連結；
        # 只修一邊，同一批工作包換平台就換結論。
        codex = REPOSITORY / "codex" / ".agents" / "skills" / "goal-orchestrator" / "scripts" / "scope-overlap.py"
        self.assertEqual((SCRIPTS / "scope-overlap.py").read_bytes(), codex.read_bytes(), "兩邊並行派工閘必須是同一份")

    @canonical_only
    def test_spec_and_both_adapters_carry_release_prerequisite_wait_and_question_rules(self):
        spec = (REPOSITORY / "SPEC.md").read_text(encoding="utf-8")
        for marker in ("18. 驗收逐條與放行紀律", "19. 驗收條文只能依使用者明確授權變更", "20. 開工前置盤點", "21. 外部等待須有喚醒",
                       "使用者要求逐項確認待決事項時"):
            self.assertIn(marker, spec)
        codex = REPOSITORY / "codex" / ".agents" / "skills" / "goal-orchestrator"
        for skill_dir in (SKILL, codex):
            text = (skill_dir / "SKILL.md").read_text(encoding="utf-8")
            for marker in ("**放行紀律**", "**提問紀律**", "附條件 PASS", "前置", "監看", "exit 3"):
                self.assertIn(marker, text, f"{skill_dir.name}: {marker}")

    def test_decisions_go_to_state_list_not_blocking_questions(self):
        # 阻塞式提問會讓整條主線與 /goal 續跑一起停住（2026-09-25 實測停 10.5 小時），
        # 所以技能必須明文禁止，狀態檔也必須有承接待決事項的地方。
        skill = (SKILL / "SKILL.md").read_text(encoding="utf-8")
        self.assertIn("不呼叫 `AskUserQuestion`", skill)
        # 「不阻塞」不等於主線可自行拍板：只有已確認範圍內的可逆事項能先採預設；上層規則要求事前確認的
        # 重大變更只 BLOCKED 該動作；模糊回答只能採可逆解讀，否則不問就等於越權。
        pending = section(skill, "待決事項")
        for marker in ("已確認範圍內", "上層規則", "可逆解讀", "其餘已授權工作照常"):
            self.assertIn(marker, pending)
        template = (SKILL / "templates" / "state.md").read_text(encoding="utf-8")
        self.assertIn("## 待決清單", template)
        self.assertEqual(0, sidecar_guard.main([str(SKILL / "templates" / "state.md")]))

    def test_skill_references_existing_scripts(self):
        skill = (SKILL / "SKILL.md").read_text(encoding="utf-8")
        for script in ("scope-overlap.py", "sidecar-guard.py", "resource-ledger.py"):
            self.assertIn(f"scripts/{script}", skill)
            self.assertTrue((SCRIPTS / script).is_file(), script)


class DocCheckTests(unittest.TestCase):
    """文件類成品的執行端檢查只用腳本（2026-10-15）。GDB v1.2.0 退件 21 項中 15 項是內容與程式或主機不符，
    例如主機值在最後一次改設定之前讀、簡報寫了 .md 沒有的數字；這些都要在送驗前由腳本抓到，不靠子代理預檢。"""

    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="doc-check-"))
        self.module = load("claude_doc_check", "doc-check.py")
        (self.root / "repo" / "gateway_core").mkdir(parents=True)
        (self.root / "repo" / "gateway_core" / "deploy_main.py").write_text("a = 1\nb = 2\n", encoding="utf-8")
        self.facts = self.root / "事實表.md"
        self.facts.write_text("# 事實表\n讀取時間：2026-10-15 09:00\n| F1 | 硬碟剩 14 GB |\n| F2 | 每日 08:00 備份 |\n", encoding="utf-8")
        self.keep = self.root / "保留清單.txt"
        self.keep.write_text("不會發 Telegram\n", encoding="utf-8")
        self.slides = self.root / "簡報.html"
        self.map = self.root / "出處對照.json"

    def tearDown(self):
        import shutil
        shutil.rmtree(self.root, ignore_errors=True)

    def run_check(self, md):
        path = self.root / "完整說明.md"
        path.write_text(md, encoding="utf-8")
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = self.module.main(["--md", str(path), "--facts", str(self.facts), "--derived", str(self.slides),
                                     "--source-map", str(self.map), "--keep", str(self.keep), "--repo", str(self.root / "repo"), "--json"])
        return code, json.loads(out.getvalue())["problems"]

    def test_each_kind_of_mismatch_is_reported_with_its_line(self):
        self.slides.write_text("<section><h2>備份</h2><p>每日 08:00，剩 14 GB，共 30 份</p></section><script>let n = 99</script>",
                               encoding="utf-8")
        self.map.write_text(json.dumps([{"file": "簡報.html", "page": 1, "md": "## 備份"},
                                        {"file": "簡報.html", "page": 2, "md": "## 不存在的段落"}], ensure_ascii=False), encoding="utf-8")
        md = ("# 交接說明\n## 備份\n1. 每日 08:00 備份，硬碟剩 14 GB。\n"
              "見 gateway_core/deploy_main.py:3 與 [附錄](附錄.md)\n这是說明\n## 通知\n不發通知，保留 9 GB。\n")
        code, problems = self.run_check(md)
        self.assertEqual(1, code)
        found = {(p["kind"], p["where"].rsplit("/", 1)[-1], p["detail"]) for p in problems}
        self.assertIn(("簡體字", "完整說明.md:5", "这"), found)
        self.assertIn(("連結", "完整說明.md:4", "找不到 附錄.md"), found)
        self.assertIn(("程式行號", "完整說明.md:4", "gateway_core/deploy_main.py:3 超出檔案長度 2 行"), found)
        self.assertIn(("事實表", "完整說明.md:7", "數字 9 在事實表找不到"), found)
        self.assertIn(("衍生件", "簡報.html:1", "數字 30 在 .md 找不到"), found)
        self.assertIn(("保留清單", "保留清單.txt", "找不到「不會發 Telegram」"), found)
        self.assertIn(("出處對照", "出處對照.json#2", "對到的 .md 標題「不存在的段落」不存在"), found)
        self.assertFalse(any("99" in p["detail"] for p in problems), "程式碼區塊裡的數字不是讀者看得到的內容")
        self.assertFalse(any(p["detail"].startswith("數字 1 ") for p in problems), "清單編號不是事實")

    def test_a_document_that_matches_its_facts_passes(self):
        self.slides.write_text("<section><h2>備份</h2><p>每日 08:00，剩 14 GB</p></section>", encoding="utf-8")
        self.map.write_text(json.dumps([{"file": "簡報.html", "page": 1, "md": "## 備份"}], ensure_ascii=False), encoding="utf-8")
        (self.root / "附錄.md").write_text("附錄\n", encoding="utf-8")
        md = ("# 交接說明\n## 備份\n1. 每日 08:00 備份，硬碟剩 14 GB。\n"
              "見 gateway_core/deploy_main.py:2 與 [附錄](附錄.md)\n## 通知\n不會發 Telegram。\n")
        self.assertEqual((0, []), self.run_check(md))

    def test_facts_without_a_read_time_are_rejected(self):
        self.facts.write_text("# 事實表\n| F1 | 硬碟剩 14 GB |\n", encoding="utf-8")
        self.slides.write_text("<p>剩 14 GB</p>", encoding="utf-8")
        self.map.write_text(json.dumps([{"file": "簡報.html", "md": "## 備份"}], ensure_ascii=False), encoding="utf-8")
        code, problems = self.run_check("# 說明\n## 備份\n硬碟剩 14 GB。不會發 Telegram。\n")
        self.assertEqual(1, code)
        self.assertEqual(["事實表"], [p["kind"] for p in problems])

    def test_the_bundled_deck_template_is_caught_until_every_placeholder_is_filled(self):
        # 模板直接交出去會把「（填入：…）」帶進成品；腳本要逐處抓出來，模板本身不能夾帶 .md 沒有的數字。
        template = SKILL / "templates" / "交接簡報模板.html"
        self.slides.write_text(template.read_text(encoding="utf-8"), encoding="utf-8")
        (self.root / "流程圖").mkdir()
        for media in ("概覽影片.mp4", "流程圖/總體流程.png", "流程圖/細部流程一.png", "流程圖/細部流程二.png", "流程圖/細部流程三.png"):
            (self.root / media).write_bytes(b"")
        self.map.write_text(json.dumps([{"file": "簡報.html", "page": 1, "md": "## 備份"}], ensure_ascii=False), encoding="utf-8")
        code, problems = self.run_check("# 說明\n## 備份\n硬碟剩 14 GB。不會發 Telegram。\n")
        self.assertEqual(1, code)
        self.assertEqual({"占位字"}, {p["kind"] for p in problems}, problems)
        self.assertGreaterEqual(len(problems), 15)

    @canonical_only
    def test_both_adapters_ship_the_same_doc_check(self):
        codex = REPOSITORY / "codex" / ".agents" / "skills" / "goal-orchestrator" / "scripts" / "doc-check.py"
        self.assertEqual((SCRIPTS / "doc-check.py").read_bytes(), codex.read_bytes(), "兩邊文件檢查腳本必須是同一份")


if __name__ == "__main__":
    unittest.main()
