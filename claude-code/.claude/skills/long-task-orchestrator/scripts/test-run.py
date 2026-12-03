#!/usr/bin/env python3
"""Run a test command, keep its full output in a log, print only the result, totals and failures.

Usage: test-run.py --log LOG [--timeout MINUTES] [--max-lines N] [--slot short|long|none] [--kind contract --samples DIR...] -- COMMAND [ARG...]

Jay 2026-11-09 asked where long tasks spend their time; checking took more of it than building, partly because
agents pasted whole test outputs into their context and polled long runs every few seconds. Here the full output
goes to LOG and LOG.summary.json keeps the one-line evidence (command, exit, duration, totals, failures, log hash);
the screen gets only that summary. The run is one wait bounded by --timeout: on expiry the whole process group is
stopped and the exit code is 124. Otherwise the exit code is the command's own.

Heavy-work slots (2026-11-14: a 16GB machine crashed with six 1.3-2.0GB node processes running at once, and a full
suite took 43-44 minutes under that load, twice its normal time). When this machine's
<LONG_TASK_HOME or ~/.config/long-task-supervisor>/capacity.json sets "heavySlots", every run takes a slot first and
queues inside this one command until one is free. --slot long (full suites, builds, anything expected over 5 minutes)
may hold at most heavyLongMax slots (default: all but one), so a short run never queues behind long ones. Queue time
is not part of --timeout and is recorded in the summary. A slot whose holder is gone, or whose lease has run out, is
taken back. After heavyWaitMinutes (default 30) in the queue the run starts anyway and says so: a stuck queue must
not stop the work. Without that file nothing queues. Each run also adds one line (duration, queue time) to
samples/heavy-<month>.jsonl in the same local folder.

Contract tests (v1.29.0, long-task-supervisor segment-tests.cjs): --kind contract runs a handoff's checker on samples saved
from an earlier run, so a mismatch between two segments shows on this machine before a deploy (WebRPA: at least 14
defects, such as D-18 and D-88, showed only after deploying). The summary also records the commit of the current folder,
whether it had uncommitted changes, and the hash of the sample set (every file of every --samples folder, by path and
content); deploy-check compares them with the commit to deploy and the samples saved now.
"""
import argparse
import datetime
import fcntl
import hashlib
import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import time

TAP = re.compile(r"^# (tests|pass|fail|cancelled|skipped|todo) (\d+)\s*$")
UNITTEST_RAN = re.compile(r"^Ran (\d+) tests? in ")
UNITTEST_END = re.compile(r"^(OK|FAILED)(?: \((.*)\))?\s*$")
PYTEST_END = re.compile(r"^=+ (.+) in [\d.]+s.*=+\s*$")
JEST_END = re.compile(r"^Tests:\s+(.*)$")
VITEST_END = re.compile(r"^\s*Tests\s+(.*\d.*)$")
COUNT_LINE = re.compile(r"^\s+(\d+) (passing|failing|pending|passed|failed|flaky|skipped)\b")
FAILURE = re.compile(r"^\s*(not ok \d+\b.*|(?:FAIL|ERROR): .*|FAILED .*|--- FAIL: .*|[✗✕×✘] .*|● .*|\d+\) .*)$")
NAMES = {"tests": "total", "pass": "passed", "fail": "failed", "failures": "failed", "error": "errors",
         "passing": "passed", "failing": "failed", "pending": "skipped", "expected failures": "xfailed"}


def totals_of(lines):
    found = {}
    for line in lines:
        match = TAP.match(line)
        if match:
            found[NAMES.get(match.group(1), match.group(1))] = int(match.group(2))
            continue
        match = UNITTEST_RAN.match(line)
        if match:
            found["total"] = int(match.group(1))
            continue
        match = UNITTEST_END.match(line)
        if match:
            found["status"] = match.group(1)
            for key, value in re.findall(r"([a-z ]+)=(\d+)", match.group(2) or ""):
                found[NAMES.get(key.strip(), key.strip())] = int(value)
            continue
        match = PYTEST_END.match(line) or JEST_END.match(line) or VITEST_END.match(line)
        if match:
            for value, key in re.findall(r"(\d+) (passed|failed|skipped|errors?|xfailed|xpassed|deselected|todo|total)\b", match.group(1)):
                found[NAMES.get(key, key)] = int(value)
            total = re.search(r"\((\d+)\)\s*$", match.group(1))
            if total:
                found["total"] = int(total.group(1))
            continue
        match = COUNT_LINE.match(line)
        if match:
            found[NAMES.get(match.group(2), match.group(2))] = int(match.group(1))
    return found


def failures_of(lines, limit):
    seen, picked = set(), []
    for line in lines:
        match = FAILURE.match(line)
        if not match:
            continue
        text = match.group(1).strip()[:200]
        if text in seen:
            continue
        seen.add(text)
        picked.append(text)
        if len(picked) >= limit:
            break
    return picked


def stop(process):
    for sig, wait in ((signal.SIGTERM, 10), (signal.SIGKILL, 5)):
        try:
            os.killpg(process.pid, sig)
        except (ProcessLookupError, PermissionError):
            return
        try:
            process.wait(timeout=wait)
            return
        except subprocess.TimeoutExpired:
            continue


def local_home():
    return os.environ.get("LONG_TASK_HOME") or os.path.join(os.path.expanduser("~"), ".config", "long-task-supervisor")


def machine_config():
    try:
        with open(os.path.join(local_home(), "capacity.json"), encoding="utf-8") as handle:
            data = json.load(handle)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def holder_alive(lease, at):
    try:
        os.kill(int(lease["pid"]), 0)
    except ProcessLookupError:
        return False
    except (PermissionError, KeyError, TypeError, ValueError):
        pass
    return at < float(lease.get("until") or 0)


def take_slot(kind, hold_seconds, label):
    """Return (lease file or None, seconds queued, whether the queue limit passed without a slot)."""
    config = machine_config()
    total = config.get("heavySlots")
    if kind == "none" or not isinstance(total, int) or total < 1:
        return None, 0.0, False
    long_max = config.get("heavyLongMax")
    long_max = long_max if isinstance(long_max, int) and long_max >= 1 else max(1, total - 1)
    wait_limit = float(config.get("heavyWaitMinutes", 30)) * 60
    folder = os.path.join(local_home(), "heavy-slots")
    os.makedirs(folder, exist_ok=True)
    began = time.time()
    while True:
        with open(os.path.join(folder, ".lock"), "a+") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            held = []
            for name in os.listdir(folder):
                if not name.endswith(".json"):
                    continue
                path = os.path.join(folder, name)
                try:
                    with open(path, encoding="utf-8") as handle:
                        lease = json.load(handle)
                except (OSError, ValueError):
                    lease = {}
                if holder_alive(lease, time.time()):
                    held.append(lease)
                else:
                    try:
                        os.unlink(path)
                    except OSError:
                        pass
            if len(held) < total and (kind != "long" or sum(item.get("kind") == "long" for item in held) < long_max):
                path = os.path.join(folder, str(os.getpid()) + ".json")
                with open(path, "w", encoding="utf-8") as handle:
                    json.dump({"pid": os.getpid(), "kind": kind, "label": label, "since": time.time(),
                               "until": time.time() + hold_seconds}, handle)
                return path, time.time() - began, False
        if time.time() - began >= wait_limit:
            return None, time.time() - began, True
        time.sleep(float(os.environ.get("LONG_TASK_SLOT_POLL_SECONDS") or 5))


def record_sample(log, entry):
    """One line per run in the local samples folder; test logs under the system temp folder are not recorded."""
    tmp = os.path.realpath(tempfile.gettempdir())
    if os.path.realpath(log).startswith(tmp.rstrip(os.sep) + os.sep) and not os.environ.get("LONG_TASK_HOME"):
        return
    try:
        folder = os.path.join(local_home(), "samples")
        os.makedirs(folder, exist_ok=True)
        with open(os.path.join(folder, "heavy-" + time.strftime("%Y-%m") + ".jsonl"), "a", encoding="utf-8") as handle:
            handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except OSError:
        pass


def main(argv=None):
    parser = argparse.ArgumentParser(description="Run tests with the full output in a log and a short summary on screen.")
    parser.add_argument("--log", required=True, help="full output file (its folder is created)")
    parser.add_argument("--timeout", type=float, default=60.0, help="minutes before the run is stopped (exit 124)")
    parser.add_argument("--max-lines", type=int, default=40, help="failure lines shown on screen")
    parser.add_argument("--slot", choices=("short", "long", "none"), default="short",
                        help="heavy-work slot to take first when this machine sets heavySlots; long = full suites and builds")
    parser.add_argument("--kind", choices=("contract",), help="contract: a handoff checker run on saved samples")
    parser.add_argument("--samples", action="append", default=[], help="a sample folder of the contract test (repeatable)")
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args(argv)
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command:
        parser.error("give the test command after --")
    if args.kind == "contract" and not (args.samples and all(os.path.isdir(folder) for folder in args.samples)):
        parser.error("--kind contract needs --samples with existing sample folders")
    if args.samples and args.kind != "contract":
        parser.error("--samples belongs to --kind contract")
    args.contract = contract_facts(args.samples) if args.kind == "contract" else None
    if args.contract and not args.contract["commit"]:
        parser.error("--kind contract runs inside the git repo of the commit it tests")
    log = os.path.abspath(args.log)
    os.makedirs(os.path.dirname(log), exist_ok=True)
    lease, queued, queue_expired = take_slot(args.slot, args.timeout * 60 + 120, os.path.basename(log))
    try:
        return run(args, command, log, queued, queue_expired)
    finally:
        if lease:
            try:
                os.unlink(lease)
            except OSError:
                pass


def samples_hash(folders):
    """The same value as segment-tests.cjs samplesHash: each file's folder, relative path and SHA-256, sorted by UTF-8 bytes."""
    body = []
    for root in sorted({os.path.realpath(folder) for folder in folders}, key=lambda value: value.encode()):
        names = []
        for base, _, files in os.walk(root):
            for name in files:
                full = os.path.join(base, name)
                if os.path.isfile(full) and not os.path.islink(full):
                    names.append(os.path.relpath(full, root).replace(os.sep, "/"))
        for rel in sorted(names, key=lambda value: value.encode()):
            with open(os.path.join(root, rel), "rb") as handle:
                body.append(root + "\0" + rel + "\0" + hashlib.sha256(handle.read()).hexdigest() + "\n")
    return "sha256:" + hashlib.sha256("".join(body).encode()).hexdigest()


def contract_facts(folders):
    """Taken before the run: the commit tested, whether the tree had changes not committed, and the sample set."""
    def git(*arguments):
        try:
            return subprocess.run(["git", *arguments], capture_output=True, text=True, check=True).stdout.strip()
        except (OSError, subprocess.CalledProcessError):
            return None
    status = git("status", "--porcelain")
    return {"kind": "contract", "commit": git("rev-parse", "HEAD"), "dirty": bool(status), "samples": [os.path.realpath(folder) for folder in folders],
            "samplesHash": samples_hash(folders)}


def run(args, command, log, queued, queue_expired):
    started = time.time()
    timed_out = False
    with open(log, "wb") as output:
        try:
            process = subprocess.Popen(command, stdout=output, stderr=subprocess.STDOUT, start_new_session=True)
        except OSError as error:
            print("結果：無法啟動（" + str(error) + "）", file=sys.stderr)
            return 127
        try:
            process.wait(timeout=args.timeout * 60)
        except subprocess.TimeoutExpired:
            timed_out = True
            stop(process)
        except KeyboardInterrupt:
            stop(process)
            raise
    seconds = round(time.time() - started, 1)
    code = 124 if timed_out else (process.returncode if process.returncode >= 0 else 128 - process.returncode)
    data = open(log, "rb").read()
    lines = data.decode("utf-8", errors="replace").splitlines()
    totals, failures = totals_of(lines), failures_of(lines, args.max_lines)
    digest = hashlib.sha256(data).hexdigest()
    summary = {"command": command, "cwd": os.getcwd(), "exit": code, "timedOut": timed_out, "seconds": seconds,
               "log": log, "sha256": digest, "lines": len(lines), "totals": totals, "failures": failures,
               "queuedSeconds": round(queued, 1), "queueExpired": queue_expired,
               "at": datetime.datetime.now(datetime.timezone.utc).isoformat(), **(args.contract or {})}
    with open(log + ".summary.json", "w", encoding="utf-8") as handle:
        json.dump(summary, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    record_sample(log, dict({key: summary[key] for key in ("at", "cwd", "log", "exit", "seconds", "queuedSeconds",
                                                            "queueExpired")}, slot=args.slot))
    state = ("逾時（超過 " + format(args.timeout, "g") + " 分鐘，已終止）") if timed_out else ("通過" if code == 0 else "失敗")
    print("結果：" + state + "（exit " + str(code) + "）｜耗時 " + str(seconds) + " 秒｜完整紀錄 " + log + "（" + str(len(lines)) + " 行，sha256 " + digest[:16] + "…）")
    if queued >= 1 or queue_expired:
        print("名額：排隊 " + str(round(queued)) + " 秒（不計入逾時）" + ("；等到上限仍沒有名額，已直接開跑" if queue_expired else ""))
    if totals:
        print("總數：" + "、".join(key + " " + str(value) for key, value in totals.items()))
    if failures and code != 0:
        print("失敗（最多 " + str(args.max_lines) + " 行，完整內容見紀錄）：")
        for line in failures:
            print("- " + line)
    elif code != 0 and not timed_out:
        print("沒有可辨識的失敗行；最後幾行：")
        for line in lines[-5:]:
            print("  " + line[:200])
    return code


if __name__ == "__main__":
    sys.exit(main())
