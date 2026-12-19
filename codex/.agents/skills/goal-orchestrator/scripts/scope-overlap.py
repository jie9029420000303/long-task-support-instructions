#!/usr/bin/env python3
"""並行派工閘：比對多個工作包 prompt 檔的「工作區」「可修改範圍」與「共用資源」，找出交集。

用法：python3 scope-overlap.py <wp/*.md ...>
      加 --in-flight <檔...> 把在途工作包一併納入比對。
輸出：每個交集項與它出現的工作包；有交集 exit 1，無交集 exit 0，缺必要段、[工作區] 欄位不合格或 [共用資源] 有看不懂的寫法 exit 2。
[工作區]：每行一個 `鍵:值`，必填 `path:<絕對路徑>`、`worktree:<唯一識別值>`、`base:<這個工作區的版本>`。
  Git 工作區的 base 寫提交，4～64 碼十六進位，完整提交或至少 4 碼的縮寫都可以，和登記入口 acceptance-audit.cjs 的 HEX 是同一條規則。
  非 Git 工作區寫 sha256: 加版本檔的 64 碼小寫十六進位雜湊，和讀回核對 action-proof.cjs 是同一種寫法。
  同工作區可共讀，寫入工作區即互斥。外部證據依實際路徑比對。
[可修改範圍]：認路徑類項目（含 / 且以副檔名、`/**`、`/*` 結尾，或無目錄前綴的檔名）；路徑以空白與標點切成完整 token，
  `.worktrees` 這類含點的目錄不會被截斷；`dir/**`、`dir/*` 視為前綴，涵蓋其下所有路徑／單層路徑；
  中段有萬用字元（例如 `src/**/*.ts`）時，寫入範圍取第一個含 * 或 ? 的段落前的目錄，涵蓋其下所有路徑；
  路徑與 worktree 識別值不分大小寫比對，只差大小寫的視為同一個；
  資料表、測試資料、帳號等非路徑項目用 `表:<名>`、`資料:<名>`、`帳號:<名>` 寫法，也可寫 `table:`、`data:`、`account:`。
  冒號後可以空格。名稱到空白、分隔符、括號、引號或句號為止，其他符號都算名稱，例如 qa@corp.com、ops+qa、
  app/orders。用 | 隔開的多個名稱各算一個，和 [共用資源] 的讀法相同。名稱結尾緊貼的單一半形句點是英文句子的
  句點，不算名稱，[共用資源] 也一樣，網域中間的句點照舊算名稱。
  英文種類名緊接在英文字母、數字或底線後面時屬於較長的字，例如 docs/metadata:x，不算資源。
  種類先用下方 KINDS 別名表統一再比對（表與資料都歸 database），中英寫法算同一個。這些項目算寫入宣告，和 [共用資源]
  用同一把比對鍵，兩包不論在哪一節寫到同一個資源都算交集，判定與 work-package.cjs 相同。
[共用資源]：只寫實際會讀取、鎖定或改動的 `鍵:值` 正值（全形冒號也可），同名即交集，例如 `瀏覽器:playwright`、
  `套件:安裝`、`migration:134`、`服務:3300`、`DB:ops_acceptance`、`帳號:ceo`、`議題:<slug>`；寫「無」代表沒有。
  獨占工作區寫絕對路徑（`工作區:/路徑`）時涵蓋其下所有子目錄與連到其中的連結，別包的工作區、寫入目標或獨占工作區
  落在其中或包住它都算交集；寫識別值時只跟同名的 worktree 交集。判定與監督端 work-package.cjs 相同。
  「不使用／不安裝／不修改／不啟動」等否定值不算占用，會被忽略（禁止事項寫在 [禁止事項]）。
  每項寫成「種類:名稱」，一行一項或用「、」分開，括號裡的說明不讀；寫成句子或沒有種類的項目
  （如「拋棄式 postgres:17（名稱加前綴）」「win-1」）退回。
兩個平台共用這一份，內容須逐位一致。
"""
import re, sys, collections, os, unicodedata

SECTION = re.compile(r"\[可修改範圍\](.*?)(?=\n\[|\n## |\Z)", re.S)
SHARED = re.compile(r"\[共用資源\](.*?)(?=\n\[|\n## |\Z)", re.S)
WORKSPACE = re.compile(r"\[工作區\](.*?)(?=\n\[|\n## |\Z)", re.S)
TAG = re.compile(r"(表|資料|帳號|(?<![A-Za-z0-9_])(?:table|data|account))[:：]\s*([^\s、，,;；。：（）()「」『』《》〈〉`'\"]+)", re.I)
LINE_KV = re.compile(r"^([A-Za-z一-鿿_]+)[:：](.+)$")
BULLET = re.compile(r"^\s*(?:[-*+]\s+|\d+[.)]\s+)")
# 路徑 token 的分隔：空白、反引號、引號與全形／半形標點（含半形逗號分號，不含 . / * - _ ( ) [ ]）
TOKEN_SPLIT = re.compile(r"[\s`'\"，、。；：（）「」『』《》〈〉,;]+")
FILE = re.compile(r"^[^/:]*[^/:.]\.[A-Za-z0-9]{1,8}$")
TRAILING_NOTE = re.compile(r"\([^/()]*\)?$")
BASE = re.compile(r"^(?:[0-9a-fA-F]{4,64}|sha256:[0-9a-f]{64})$")
NEGATIVE = {"", "-", "無", "none", "n/a", "na", "null", "disabled", "禁止", "not-used", "not_use", "not-use",
            "不使用", "不安裝", "不修改", "不啟動", "不接觸", "不共用"}


def _clean(line):
    return BULLET.sub("", line.strip())


def _fold(value):
    """比對用：不分大小寫與 Unicode 正規化形式，與 work-package.cjs 相同；不分大小寫的磁碟上同一路徑不會拆成兩個。"""
    return unicodedata.normalize("NFC", value).lower()


def _name(value):
    """名稱結尾緊貼的單一半形句點是英文句子的句點（Rotate account:qa@corp.com.），不算名稱，網域中間的句點照舊。
    [可修改範圍] 與 [共用資源] 的名稱都經過這裡，與 work-package.cjs 的 resourceKey 相同。"""
    return value[:-1] if value.endswith(".") else value


def _glob_prefix(item):
    """萬用字元前的目錄：src/**/*.ts 取 src，涵蓋其下所有路徑（寧可多判衝突）；只認 * 與 ?，[id] 是實際目錄名。"""
    parts = item.split("/")
    i = next((n for n, part in enumerate(parts) if "*" in part or "?" in part), None)
    if i is None:
        return item
    return "/".join(parts[:i]) or ("/" if item.startswith("/") else ".")


def _is_path(token):
    """完整 token 是否為路徑：dir/** 或 dir/*、含 / 且末段有副檔名、或無目錄前綴的檔名。"""
    if ":" in token or token.startswith("<"):
        return False
    if "/" in token:
        if token.endswith(("/**", "/*")):
            return True
        return bool(FILE.match(token.rsplit("/", 1)[-1]))
    return bool(FILE.match(token))


def _scope_items(body):
    items = set()
    for raw in body.splitlines():
        line = _clean(raw)
        if not line or line.lower() in {"無", "none"}:
            continue
        items |= {f"共用:{KINDS.get(k.lower(), k.lower())}:{_name(name)}"
                  for k, v in TAG.findall(line) for name in v.split("|") if name}
        for tok in TOKEN_SPLIT.split(line):
            tok = tok.strip().rstrip(".")
            if tok.startswith("./"):
                tok = tok[2:]
            if not _is_path(tok):
                tok = TRAILING_NOTE.sub("", tok)  # src/a.py(新增) → src/a.py；app/(auth)/x.tsx 不受影響
            if _is_path(tok):
                items.add(tok)
    return items


# [共用資源] 的讀法（使用者 2026-12-02 選 A）：每行一項或用「、，;」分開的多項，每項都是「種類:名稱」，括號裡的說明不算。
# 看不懂的寫法退回，請主線改寫，不從句子裡猜：WebRPA 學習模式 15 包寫「拋棄式 postgres:17（名稱加本包前綴）」，
# 句中的映像版本被監督端讀成共用資源，誤判 6 次；「正式主機（唯讀 ssh）」這類真的共用卻因為不是這個寫法而沒被比對。
NOTE = re.compile(r"（[^（）]*）|\([^()]*\)")
ITEM_SPLIT = re.compile(r"[、，,;；]")
CLAIM = re.compile(r"^([A-Za-z\u4e00-\u9fff_]+)[:：](\S+)$")


KINDS = {"工作區": "worktree", "瀏覽器": "browser", "帳號": "account", "db": "database",
         "資料庫": "database", "資料": "database", "data": "database", "表": "database", "table": "database",
         "host": "test_environment", "主機": "test_environment",
         "env": "test_environment", "environment": "test_environment", "測試環境": "test_environment"}


def _shared_items(body):
    """回傳 (項目集合, 看不懂的寫法)；有看不懂的寫法回 (None, 說明)。"""
    items = set()
    for raw in body.splitlines():
        line = NOTE.sub("", _clean(raw)).strip()
        if line.lower() in {"", "無", "none", "-"}:
            continue
        for part in ITEM_SPLIT.split(line):
            part = part.strip().strip("` 。")
            if not part:
                continue
            match = CLAIM.match(part)
            if not match:
                return None, (
                    f"[共用資源] 看不懂「{part}」：每項寫成「種類:名稱」，例如「容器:wps2cancelrace-pg」「帳號:jay-uat」，"
                    "說明放在括號裡；只用本包自己開的資源也寫它的名稱，沒有共用資源寫「無」"
                )
            key = match.group(1).lower()
            if key in {"依賴", "名額", "容量", "dependencies", "capacity", "uses"}:
                return None, "[共用資源] 看不懂「" + part + "」：只填獨占，依賴寫在 [工作包] 表頭，名額用 capacity.resources 及 uses"
            key = KINDS.get(key, key)
            for value in match.group(2).split("|"):
                value = value.strip()
                if value.lower() in NEGATIVE or value.startswith("不"):
                    continue  # 否定值是禁止事項，不是資源占用
                value = _name(value)
                if key == "worktree":
                    value = _fold(os.path.realpath(value) if os.path.isabs(value) else value)
                items.add(f"共用:{key}:{value}")
    return items, None


def _workspace_items(body):
    """回傳 (項目集合, 錯誤)；path 必須是絕對路徑，base 是 4～64 碼十六進位的提交或 sha256: 版本檔雜湊，與登記入口和讀回核對相同。"""
    values = {}
    for raw in body.splitlines():
        m = LINE_KV.match(_clean(raw))
        if m:
            values[m.group(1).strip().lower()] = m.group(2).strip().strip("`").strip()
    values = {key: re.sub(r"(?:（[^（）]*）|\([^()]*\))\s*$", "", value).strip() for key, value in values.items()}
    missing = [k for k in ("path", "worktree", "base") if not values.get(k)]
    if missing:
        return None, "[工作區] 缺 " + "／".join(missing)
    path = values["path"]
    if not os.path.isabs(path):
        return None, f"[工作區] path 必須是絕對路徑（目前：{path}）"
    if not BASE.match(values["base"]):
        return None, (f"[工作區] base 要寫這個工作區的版本，Git 工作區寫提交（4～64 碼十六進位，完整提交或至少 4 碼的縮寫都可以），"
                      f"非 Git 工作區寫 sha256: 加版本檔的 64 碼小寫十六進位雜湊，目前寫的是 {values['base']}")
    path = _fold(os.path.realpath(path))
    return {f"共用:工作區路徑:{path}", f"共用:worktree:{_fold(values['worktree'])}"}, None


def _access(workspace, body):
    # Resolve whole paths before comparing them. Keep original scope tokens for
    # table/filename and single-level glob checks across isolated worktrees.
    root = next(x.split(":", 2)[2] for x in workspace if x.startswith("共用:工作區路徑:"))
    local = False
    writes = set()
    for raw in body.splitlines():
        item = re.sub(r"(?:（[^（）]*）|\([^()]*\))\s*$", "", BULLET.sub("", raw.strip())).strip().strip("‘’'\"“”\x60")
        if item.lower() in NEGATIVE or item.lower() in {"只讀", "唯讀", "read-only", "不修改"} or TAG.fullmatch(item):
            continue
        target = _fold(os.path.realpath(os.path.join(root, _glob_prefix(item))))
        local |= os.path.commonpath([root, target]) in (root, target)
        writes.add("寫入:" + target)
    return writes | (workspace if local else {"唯讀:" + key for key in workspace})


def _location(item):
    """寫入目標、工作區路徑（含唯讀）與獨占工作區的實際路徑；識別值與其他項目回 None。"""
    item = item.removeprefix("唯讀:")
    for prefix in ("寫入:", "共用:工作區路徑:", "共用:worktree:"):
        if item.startswith(prefix) and os.path.isabs(item[len(prefix):]):
            return item[len(prefix):]
    return None


def _path_overlap(a, b):
    # 寫入目標與獨占工作區的絕對路徑涵蓋其下所有路徑，連結與別名在讀入時已用 realpath 解開。
    # 獨占工作區連只讀的包都擋，與 work-package.cjs 的 sameResource 及工作區鎖定相同。
    if not a.startswith(("寫入:", "共用:worktree:")):
        return False
    mine, other = _location(a), _location(b)
    return bool(mine and other) and os.path.commonpath([mine, other]) in (mine, other)


def scope_of(path):
    """回傳 (項目集合, 缺哪一段或欄位錯誤)；不合格回 (None, 說明)。"""
    with open(path, encoding="utf-8") as handle:
        text = handle.read()
    m = SECTION.search(text)
    if not m:
        return None, "缺 [可修改範圍] 段"
    s = SHARED.search(text)
    if not s:
        return None, "缺 [共用資源] 段"
    w = WORKSPACE.search(text)
    if not w:
        return None, "缺 [工作區] 段"
    ws, err = _workspace_items(w.group(1))
    if ws is None:
        return None, err
    shared, unreadable = _shared_items(s.group(1))
    if shared is None:
        return None, unreadable
    edits = _scope_items(m.group(1))
    return edits | shared | _access(ws, m.group(1)), None


def covers(a, b):
    """a 是否涵蓋 b（寫入目標或獨占工作區與 b 的路徑重疊、相等，或 a 是 dir/** / dir/* 前綴）。"""
    if _path_overlap(a, b):
        return True
    if a.startswith("唯讀:") and b.startswith("唯讀:"):
        return False
    a, b = a.removeprefix("唯讀:"), b.removeprefix("唯讀:")
    if a == b:
        return True
    for suf in ("/**", "/*"):
        if a.endswith(suf):
            prefix = a[: -len(suf)] + "/"
            if b.startswith(prefix):
                return suf == "/**" or "/" not in b[len(prefix):]
    return False


def main(argv):
    files, in_flight = [], []
    cur = files
    for a in argv:
        if a == "--in-flight":
            cur = in_flight; continue
        cur.append(a)
    if not files:
        print(__doc__); return 2
    scopes = {}
    for f in files + in_flight:
        s, missing = scope_of(f)
        if s is None:
            print(f"工作包不合格：{f}——{missing}（沒有共用資源也要寫「[共用資源] 無」；舊工作包先補 [工作區] 再比對，不猜測隔離狀態）")
            return 2
        scopes[f] = s
    names = list(scopes)
    hits = collections.defaultdict(set)
    for i, x in enumerate(names):
        for y in names[i + 1:]:
            if x in in_flight and y in in_flight:
                continue  # 兩個都在途，已派出，不再重比
            for a in scopes[x]:
                for b in scopes[y]:
                    if covers(a, b) or covers(b, a):
                        key = a if covers(a, b) else b
                        hits[key].update({os.path.basename(x), os.path.basename(y)})
    if not hits:
        print(f"並行派工閘：{len(files)} 包（另 {len(in_flight)} 包在途）工作區、可修改範圍與實際共用資源無交集，可並行。")
        return 0
    print(f"並行派工閘：發現 {len(hits)} 個交集，不得同批並行——")
    for k in sorted(hits):
        print(f"  - {k} → {', '.join(sorted(hits[k]))}")
    print("處置：B 技術包改用綁定同一 base 的隔離 worktree 與獨立測試資源；仍無法隔離就把後派的一包加依賴改依序，或把共用項切給唯一一包並在另一包 prompt 寫明不改；同一瀏覽器工具的介面包一次只跑一個；改完重跑本檢查。")
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
