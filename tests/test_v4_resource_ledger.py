"""Exercise both installed layouts through the CLI. No active task or live VM is changed."""
import contextlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
TOOLS = [ROOT / name / 'scripts' / 'resource-ledger.py' for name in (
    'codex/.agents/skills/goal-orchestrator', 'claude-code/.claude/skills/long-task-orchestrator')]
# docker 一律回報沒有容器，讓這台機器的 docker 狀態不影響占用判定。
FAKE_DOCKER = '#!/bin/sh\nif [ "$1" = ps ]; then exit 0; fi\necho "fake docker: $*" >&2; exit 1\n'


class ResourceTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve()
        self.env = dict(os.environ, LONG_TASK_HOME=str(self.root / 'home'), LONG_TASK_TMP_BASE=str(self.root / 'base'))
        for lane in ['main', 'owner']:
            (self.root / lane / 'wp').mkdir(parents=True)
            (self.root / lane / 'state.md').write_text('## 工作包\n')
        self.file = self.root / 'owner/wp/INT-39.md'

    def cli(self, tool, command, lane='owner', wp='INT-39', extra=(), status=0):
        result = subprocess.run([sys.executable, str(tool), command, '--state', str(self.root / lane / 'state.md'),
                                 '--wp', wp, *extra], env=self.env, capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, status, result.stdout + result.stderr)
        return (result.stdout + result.stderr).strip()

    def fake_bin(self, name='bin', **scripts):
        """把假指令放在 PATH 最前面，回傳資料夾；docker 一律在內。"""
        folder = self.root / name
        folder.mkdir()
        for command, body in {'docker': FAKE_DOCKER, **scripts}.items():
            (folder / command).write_text(body)
            (folder / command).chmod(0o755)
        self.env['PATH'] = str(folder) + os.pathsep + self.env['PATH']
        return folder

    def hold(self, until, code, *args, cwd=None):
        """另開一支程序用資料夾，用上之後才回傳；until（ExitStack）結束時一定收掉，測試也可以自己先結束它。"""
        proc = subprocess.Popen([sys.executable, '-c', code + '\nprint("ready", flush=True)\nimport time\ntime.sleep(60)',
                                 *args], cwd=cwd, stdout=subprocess.PIPE, text=True)

        def end():
            proc.kill()
            proc.wait(timeout=10)
            proc.stdout.close()
        until.callback(end)
        self.assertEqual(proc.stdout.readline().strip(), 'ready')
        return proc

    def module(self, tool):
        spec = importlib.util.spec_from_file_location('resource_ledger', tool)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod

    def test_030_registration_diagnoses_distinct_failures_without_authorizing_cross_lane_access(self):
        for tool in TOOLS:
            with self.subTest(tool=tool):
                self.assertIn('缺檔', self.cli(tool, 'tmpdir', lane='missing', status=2))
                self.assertIn('缺檔', self.cli(tool, 'tmpdir', wp='missing', status=2))
                self.file.write_text('[工作包] id=INT-39\n')
                self.assertIn('錯線', self.cli(tool, 'tmpdir', lane='main', status=2))
                self.assertIn('缺 [狀態]', self.cli(tool, 'tmpdir', status=2))
                self.file.write_text('[狀態] {"list":"completed"} garbage\n')
                self.assertIn('格式錯誤', self.cli(tool, 'tmpdir', status=2))
                self.file.write_text('[工作包] id=INT-38\n[狀態] {"list":"completed"}\n')
                self.assertIn('ID 不符', self.cli(tool, 'tmpdir', status=2))
                self.assertFalse((self.root / 'main/resources.json').exists())
                self.file.write_text('[工作包] id=INT-39\n[狀態] {"list":"ready"}\n')
                folder = self.root / tool.parents[1].name
                folder.mkdir()
                self.cli(tool, 'register', extra=['--workdir', str(folder)])
                (folder / 'candidate.json').write_text('{}')
                self.file.write_text('[狀態] {"list":"completed"} garbage\n')
                self.cli(tool, 'prune', extra=['--', str(folder / 'candidate.json')], status=4)
                self.assertTrue((folder / 'candidate.json').exists())

    def test_043_replaced_workdir_cannot_authorize_pruning_another_directory(self):
        self.file.write_text('[狀態] {"list":"completed"}\n')
        for tool in TOOLS:
            with self.subTest(tool=tool):
                folder = self.root / tool.parents[1].name
                folder.mkdir()
                self.cli(tool, 'register', extra=['--workdir', str(folder)])
                folder.rename(folder.with_suffix('.original'))
                folder.mkdir()
                target = folder / 'result.json'
                target.write_text('{}')
                self.assertIn('身分已變', self.cli(tool, 'prune', extra=['--', str(target)], status=4))
                self.assertTrue(target.is_file())

    def test_043_a_real_open_descriptor_blocks_cleanup_but_a_similar_argument_does_not(self):
        self.file.write_text('[狀態] {"list":"completed"}\n')
        for tool in TOOLS:
            with self.subTest(tool=tool):
                folder = Path(self.cli(tool, 'tmpdir'))
                file = folder / 'live'
                file.write_text('open')
                with subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(40)', str(folder)+'0']) as bystander:
                    try:
                        with file.open():
                            # 完整說法連同右括號：只有本測試程序在用，指令列寫著相近路徑的 bystander 不能被列進來。
                            self.assertIn(f'還有程序在用（開檔 pid {os.getpid()}）', self.cli(tool, 'stop', status=4))
                            self.assertTrue(file.is_file())
                        self.cli(tool, 'stop')
                        self.assertFalse(folder.exists())
                    finally:
                        bystander.terminate()
                        bystander.wait(timeout=10)

    def test_043_a_folder_in_use_names_each_process_and_how_it_uses_the_folder(self):
        """lsof 加 +D 時，資料夾裡只要有一個檔案沒人開就回 1，所以資料夾真的被占用也回 1（2026-12-17 macOS 14.6.1、lsof 4.91
        實測：子目錄是別的程序的工作目錄時印出「p<pid> fcwd」、回 1）。先前把這種結果都當成查詢失敗，訊息只剩「開檔及工作目錄
        查核失敗（ValueError）」：看的人會先去查 lsof，也拿不到 pid，INT-39 當初就是靠 pid 12842 才查清楚。所以原因要寫出每支
        程序的 pid，以及它是工作目錄在裡面還是開著裡面的檔案；程序都結束後才刪。"""
        self.file.write_text('[狀態] {"list":"completed"}\n')
        self.fake_bin()
        for tool in TOOLS:
            # 每個平台收掉自己開的程序：前一個平台失敗時留下的程序和資料夾，不能讓下一個平台跟著失敗。
            with self.subTest(tool=tool), contextlib.ExitStack() as procs:
                folder = Path(self.cli(tool, 'tmpdir'))
                (folder / 'sub').mkdir(exist_ok=True)
                live = folder / 'sub' / 'live'
                live.write_text('open')
                worker = self.hold(procs, 'pass', cwd=folder / 'sub')
                self.assertIn(f'還有程序在用（工作目錄 pid {worker.pid}）', self.cli(tool, 'stop', status=4))
                reader = self.hold(procs, 'import sys\nheld = open(sys.argv[1])', str(live))
                self.assertIn(f'還有程序在用（工作目錄 pid {worker.pid}；開檔 pid {reader.pid}）',
                              self.cli(tool, 'stop', status=4))
                worker.kill()
                worker.wait(timeout=10)
                self.assertIn(f'還有程序在用（開檔 pid {reader.pid}）', self.cli(tool, 'stop', status=4))
                self.assertTrue(live.is_file())
                reader.kill()
                reader.wait(timeout=10)
                self.cli(tool, 'stop')
                self.assertFalse(folder.exists())

    def test_043_an_lsof_answer_that_cannot_be_read_keeps_the_folder_as_a_failed_check(self):
        """只有「回 1、什麼都沒印」代表沒人用。stderr 有警告、回 0 卻沒列程序、輸出不是 lsof 的欄位格式、找不到 lsof，都是
        查不清，要保留資料夾並標成查核失敗；改了占用的判定，不能讓查不清變成可以刪。lsof 列出的程序即使同時有警告也照樣寫出，
        它確實在用這個資料夾。"""
        self.file.write_text('[狀態] {"list":"completed"}\n')
        fake = '#!/bin/sh\nprintf "$FAKE_LSOF_OUT"\nprintf "$FAKE_LSOF_ERR" >&2\nexit "$FAKE_LSOF_EXIT"\n'
        bin_dir = self.fake_bin(lsof=fake)
        warning = "lsof: WARNING: can't opendir(/x/deny): Permission denied\\n"
        failed = '開檔及工作目錄查核失敗'
        answers = [('', warning, 1, failed), ('', '', 0, failed), ('garbage\\n', '', 1, failed), ('fcwd\\n', '', 1, failed),
                   ('p4242\\nfcwd\\n', warning, 1, '還有程序在用（工作目錄 pid 4242）'),
                   ('p4242\\nf3\\n', '', 0, '還有程序在用（開檔 pid 4242）')]
        for tool in TOOLS:
            with self.subTest(tool=tool):
                folder = Path(self.cli(tool, 'tmpdir'))
                for out, err, code, reason in answers:
                    self.env.update(FAKE_LSOF_OUT=out, FAKE_LSOF_ERR=err, FAKE_LSOF_EXIT=str(code))
                    self.assertIn(reason, self.cli(tool, 'stop', status=4), (out, err, code))
                    self.assertTrue(folder.is_dir())
                (bin_dir / 'lsof').rename(bin_dir / 'lsof.off')
                path = self.env['PATH']
                self.env['PATH'] = os.pathsep.join([str(bin_dir), '/usr/bin', '/bin', '/sbin'])
                try:
                    self.assertIn(failed + '（FileNotFoundError）', self.cli(tool, 'stop', status=4))
                    self.assertTrue(folder.is_dir())
                finally:
                    self.env['PATH'] = path
                    (bin_dir / 'lsof.off').rename(bin_dir / 'lsof')
                self.env.update(FAKE_LSOF_OUT='', FAKE_LSOF_ERR='', FAKE_LSOF_EXIT='1')
                self.cli(tool, 'stop')
                self.assertFalse(folder.exists())

    def test_043_temporary_tasks_match_every_spelling_of_the_temp_root_and_only_the_chosen_root(self):
        """系統暫存目錄下的任務多半是測試，它們的帳本不能寫進全機索引（結案守門會讀它）。macOS 同一個暫存目錄有 /tmp 與
        /private/tmp、/var/folders 與 /private/var/folders 兩種寫法，任務資料夾判定時也可能已經刪掉，兩種寫法、刪掉的資料夾
        都要認得。設了 LONG_TASK_TEMP_ROOT 時只認它，系統暫存目錄底下的任務此時不算暫存；與 notify.cjs 的 temporary() 同一條規則。"""
        for tool in TOOLS:
            with self.subTest(tool=tool), patch.dict(os.environ):
                os.environ.pop('LONG_TASK_TEMP_ROOT', None)
                mod = self.module(tool)
                if sys.platform == 'darwin':
                    gone = tempfile.mkdtemp(dir='/tmp')
                    os.rmdir(gone)
                    system = '/var/folders/zz/lt-test/T'
                    for spelled_root in [system, '/private' + system]:
                        with patch.object(mod.tempfile, 'gettempdir', return_value=spelled_root):
                            for task in [gone, '/private' + gone, system + '/run', '/private' + system + '/run']:
                                self.assertTrue(mod.temporary(task + '/state.md'), (spelled_root, task))
                            self.assertFalse(mod.temporary('/Users/Shared/lt-not-temp/state.md'))
                chosen = self.root / 'chosen'  # 從沒建立過：不存在的根目錄同樣要認得
                os.environ['LONG_TASK_TEMP_ROOT'] = str(chosen).removeprefix('/private')
                self.assertTrue(mod.temporary(chosen / 'run' / 'state.md'))
                self.assertTrue(mod.temporary(str(chosen).removeprefix('/private') + '/run/state.md'))
                self.assertFalse(mod.temporary('/tmp/lt-not-chosen/state.md'))
                self.assertFalse(mod.temporary(Path(tempfile.gettempdir()) / 'lt-not-chosen' / 'state.md'))
                self.assertFalse(mod.temporary(self.root / 'chosen-sibling' / 'state.md'))

    def test_043_a_temp_task_stays_out_of_the_machine_index_unless_the_temp_root_excludes_it(self):
        """temporary() 實際決定的是帳本要不要記進全機索引。暫存目錄下的測試帳本不記；LONG_TASK_TEMP_ROOT 指到別處時，
        同一份帳本就不算暫存而照常記入。HOME 指到測試資料夾，不碰這台機器真正的索引。"""
        self.file.write_text('[狀態] {"list":"completed"}\n')
        ledger = os.path.realpath(self.root / 'owner' / 'resources.json')
        for tool in TOOLS:
            with self.subTest(tool=tool):
                home = self.root / ('machine-' + tool.parents[1].name)
                index = home / '.config' / 'long-task-supervisor' / 'ledgers.json'
                env = {k: v for k, v in self.env.items() if k not in ('LONG_TASK_HOME', 'LONG_TASK_TEMP_ROOT')}
                env['HOME'] = str(home)
                for extra, indexed in [({}, False), ({'LONG_TASK_TEMP_ROOT': str(self.root / 'elsewhere')}, True)]:
                    result = subprocess.run([sys.executable, str(tool), 'tmpdir', '--state', str(self.root / 'owner/state.md'),
                                             '--wp', 'INT-39'], env={**env, **extra}, capture_output=True, text=True, timeout=60)
                    self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                    known = json.loads(index.read_text())['ledgers'] if index.is_file() else {}
                    self.assertEqual(ledger in known, indexed, extra)

    def test_043_mount_read_failure_or_changed_ownership_must_keep_files(self):
        self.file.write_text('[狀態] {"list":"completed"}\n')
        for tool in TOOLS:
            with self.subTest(tool=tool), patch.dict(os.environ, self.env):
                spec = importlib.util.spec_from_file_location('resource_ledger', tool)
                mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod)
                folder = Path(self.cli(tool, 'tmpdir'))
                ledger = self.root / 'owner/resources.json'
                record = json.loads(ledger.read_text())['resources'][-1]
                run = subprocess.run

                def probe(argv, **kwargs):
                    if argv[:2] == ['docker', 'ps']:
                        return subprocess.CompletedProcess(argv, 0, 'active\n', '')
                    if argv[:2] == ['docker', 'inspect']:
                        return subprocess.CompletedProcess(argv, 0, json.dumps([{'Type':'bind','Source':str(folder / 'inputs')}]), '')
                    return run(argv, **kwargs)

                with patch.object(mod.shutil, 'which', return_value='docker'), patch.object(mod.subprocess, 'run', side_effect=probe):
                    self.assertIn('容器掛載', mod.remove_tmp(record, ledger)[1])
                with patch.object(mod, 'mounted_at', return_value=None), patch.object(mod.subprocess, 'run',
                        return_value=subprocess.CompletedProcess([], 1, b'', b'could not stat')):
                    self.assertIn('查核失敗', mod.remove_tmp(record, ledger)[1])
                other = folder.parent / 'INT-40'
                other.mkdir(exist_ok=True)
                self.assertIn('所有權', mod.remove_tmp(dict(record, path=str(other)), ledger)[1])
                self.assertTrue(folder.exists() and other.exists())
                self.cli(tool, 'stop')

    def test_043_a_stopped_local_docker_daemon_has_no_container_but_an_unknown_one_keeps_files(self):
        """docker ps fails in every case. Only a missing local socket of the current context proves no container runs."""
        self.file.write_text('[狀態] {"list":"completed"}\n')
        fake = self.root / 'bin'
        fake.mkdir()
        (fake / 'docker').write_text(
            '#!/bin/sh\n'
            'if [ "$1" = ps ]; then echo "failed to connect to the docker API" >&2; exit 1; fi\n'
            'if [ "$1 $2" = "context inspect" ] && [ -n "$FAKE_DOCKER_HOST" ]; then echo "$FAKE_DOCKER_HOST"; exit 0; fi\n'
            'echo "context unreadable" >&2; exit 1\n')
        (fake / 'docker').chmod(0o755)
        self.env['PATH'] = str(fake) + os.pathsep + self.env['PATH']
        socket = self.root / 'daemon' / 'docker.sock'
        for tool in TOOLS:
            with self.subTest(tool=tool):
                folder = Path(self.cli(tool, 'tmpdir'))
                socket.parent.mkdir(exist_ok=True)
                socket.write_text('')
                for endpoint in ['unix://' + str(socket), 'tcp://127.0.0.1:2375', '']:
                    self.env['FAKE_DOCKER_HOST'] = endpoint
                    self.assertIn('掛載查核失敗', self.cli(tool, 'stop', status=4), endpoint)
                    self.assertTrue(folder.is_dir(), endpoint)
                socket.unlink()
                self.env['FAKE_DOCKER_HOST'] = 'unix://' + str(socket)
                self.cli(tool, 'stop')
                self.assertFalse(folder.exists())


if __name__ == '__main__':
    unittest.main()
