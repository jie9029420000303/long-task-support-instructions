# 建置、部署及斷線讀回

適用於 `binding.workflowRevision === 4` 的登記部署。沒有部署的任務填 `deploy:null`。舊任務沿原有登記及查核方式。監督先核實有效契約、目標、原始授權、復原方法和執行線。測試收齊不增加部署權限。不得把以下本機示範直接套到正式環境。

## 先登記，再由授權執行線操作

1. 監督在開案的 `deploy` 欄位或 `node scripts/supervise.cjs deploy RUN DEPLOY.json` 登記整份設定。保留 `commands`、`minutes`、`repo`、`deferred`。每個實際目標在 `targets` 登記一次。跨線和跨案對同一目標用相同識別。填 `target`、`environment`、`lane`，可執行的 `adapter` 和授權原件 `authorization` 均用絕對路徑。另填 `dependencies`、`parameters`、`buildEnvironment` 三個非空字串，分別固定相依版本、建置參數和工具環境，以識別碼或摘要表達，不寫機密。
2. 授權 JSON 的 `target`、`environment`、`lane` 要相符。`commits` 列獲准的完整 Git 提交，`evidence` 寫原授權依據，`timeoutMs` 填專案核准的單次指令逾時毫秒數。`minutes` 仍供估時。改入口或授權原件後由監督重登並重取預檢。監督負責核實原文、實際環境及部署身分，程式固定原件摘要、候選、目標及綁定的執行對話。
3. 先固定同版測試批次。執行線在原綁定的對話依序執行 `node scripts/segment-tests.cjs 操作 RUN INPUT.json`，兩個路徑均為絕對路徑。每步使用新輸入檔，讀取標準輸出的單份 JSON，非零結束碼時停止該步並處理結果。不要直接呼叫部署腳本。
   - `build`、`deploy-check`、`deploy` 都先核對批次內每個區段的前置。沒有列動作的區段要等 `dependsOn` 與 `hardDependsOn` 列的區段都已通過或排除。區段內尚未完成登記、指定 Git `commit` 的共用實測動作，只接受相同的候選。缺任何一項就拒收，細節見 [動作授權、預留與實際開工](action-reservations.md)。讀回用的 `deploy-reconcile` 不受此限，已開始的嘗試仍能查清結果。
   - `build` 收 `{segment,commit,batchId,target}`，輸出 `buildId`、`artifactSha256`。同一建置條件最近一次的成品原件相符時回傳 `build_reused`，沒有第二次建置。成品被改動或遺失時不沿用，同一條件重新建置一份新成品，`build_started` 與 `build` 紀錄以 `replaces` 寫被取代的 `buildId`、`replacedBecause` 寫原因，之後改用新的 `buildId` 預檢。採固定提交的 Git 封存檔，須依原契約確認工作分支已推送及成品來源。
   - `deploy-check` 收相同欄位加 `buildId`，有交接樣本附 `contractTest` 原件絕對路徑。跨段用 `contractTests` 以區段識別對應各段檔案，整批逐段核對。通過時取 `checkId`。舊許可不累加。目標目前跑的候選若還有批次在這個目標上測，而且尚未收齊、也沒被修訂批次接續封存，目標不能換成別的候選。擋下訊息列出卡住的批次與待登記題目，等該批收齊，或監督以修訂批次接續後，再重新預檢。環境、批次、成品、授權、目標上的在測批次與預檢條件在啟動前重查。
   - `deploy` 只收 `{checkId}`。同一 `checkId` 在整個任務只能啟動一次部署，不同 `LONG_TASK_HOME` 的程序也一樣。保留 `attemptId`。成功只認 `deploy_success`，再跑實際功能與受影響回歸，依 `record` 登記同版短測。登記了部署的目標，短測要在部署指令結束後才開始，測的是開始時目標上的版本。登記時程式用這場的開始與結束時間（`startedAt`、`finishedAt`）判定測到哪一次部署，也就是這個目標在開始時間以前已結束的最後一次 `deploy_success`。部署結束的時間是部署指令返回時記下的 `deploy_return`，程序中斷沒有這筆紀錄時以讀回成功的時間為準。從開始到結束這段期間，這個目標若有其他部署嘗試，失敗或還沒讀回的也算，這一場就不算數。目標仍跑這場開始時的那次部署，或還有嘗試沒讀回時，等目標上的部署都讀回結果後在目標上重跑。目標已改跑別的部署、嘗試也都讀回結果時，重跑測到的是別的部署，拒收訊息直接給下面重新部署本批、先部署或封存批次不用登記的下一步。換版前就跑完的那一場，換版後才登記仍然算數。自己部署過的批次，測到的必須是本批的部署。目標已改跑別的批次部署的版本時，這一場不算數，拒收訊息寫明測到的是哪一批、哪個版本，下一步是照正常部署流程（`build`、`deploy-check`、`deploy`）重新部署本批，讀回成功後在目標上重跑。這一批若已被接續封存，不會再部署，這一場不用登記，訊息照實寫出這一批的部署是否已有短測測到，沒測到的才會列在 `untestedDeploys`。這一批沒有部署過時，例如同一版本的修訂批次（`deploy-check` 不重推同一成品），測到的要是把這個版本部署上目標的那次部署。短測開始時目標跑的是別的版本，這一批要自己部署才能登記。登記時判定這一場算在哪一次部署，寫進短測紀錄的 `deployBatchId`，`deploy-check` 直接採用這個判定，所以不會算數的那一場在登記時就被拒收，訊息寫明先部署、重新部署本批、先用 `deploy-reconcile` 讀回，或在目標上重跑。已被接續封存、從沒部署過的批次不用登記短測。同一批功能以修訂接續的各批（`previousBatchId`），目標還在跑的每次 `deploy_success` 都登記短測後，下一次 `deploy-check` 才會通過，部署到不同目標也一樣。改送另一個目標前，先登記原目標那次部署的短測。已被接續封存的批次只列已定案的情境，不必回原目標重測。某次部署還沒登記短測，目標就被這條修訂鏈以外的部署換掉時，換版後跑的短測都測不到它，`deploy-check` 不再要求這一場，改在結果的 `untestedDeploys` 列出批次、那次部署與換掉它的部署。這一項不擋部署，也不算進預檢條件，只讓監督與報表看得到這次部署從沒被短測測到。目標上還有沒讀回結果的部署嘗試時，目標現在跑哪個版本還不確定，照舊要求登記，訊息附上要用 `deploy-reconcile` 讀回的嘗試。正在部署的這一批自己的嘗試不算在內，因為那就是這次部署。已知限制有兩項。換版前跑過、看到失敗卻沒登記的那一場，換版後不會再被要求補登，只能由監督依 `untestedDeploys` 向執行線追問。短測紀錄的識別由區段、提交與開始時間組成，不含目標，同一提交在兩個目標同一毫秒開始的兩場會被當成同一場。`deploy_failure` 及已證明未啟動的 `deploy_not_started` 須查因，依原授權重取預檢。復原另記 `deploy_restored`。
   - 未回覆或 `deploy_unknown` 先從全案 `deployment-events.jsonl` 的 `deploy_reserved` 取得原 `attemptId`，用 `deploy-reconcile` 只傳 `{attemptId}` 查目標。查不清保留待核，交監督，不重推。預檢在 `deploy-checks.jsonl`，真正開始以 `deploy_attempt` 計次。
4. 監看遇到外部指令會核對登記命令與可辨識的部署腳本，經 `bash`、`sh`、`zsh`、`dash`、`ksh`、`node`、`python`、`source`、`.` 或 `eval` 執行的腳本都算。前面加上 `env`、`sudo`、`doas`、`nice`、`nohup`、`time`、`timeout`、`setsid`、`caffeinate`、`stdbuf`、`exec`、`command`、`builtin` 等前置指令與它們的選項，或在直譯器加上 `node --require` 這類選項，也照樣認得。shell 或直譯器讀到的程式碼來自這些腳本時也算執行，例如經管線（`cat 腳本 | bash`）、輸入導向（`bash < 腳本`、`bash <<< "$(cat 腳本)"`）、程序替換（`bash <(cat 腳本)`）或指令替換（`bash -c "$(cat 腳本)"`）交給它。指令替換裡的指令一定會執行，寫在雙引號裡也一樣，例如 `out="$(./09-deploy.local.sh)"`。只讀取、列出或檢查腳本，內容沒有交給 shell 或直譯器執行的寫法不算，例如單獨的 `cat`、`grep`、`--dry-run`、`bash -n`、`command -v`，或管線後面接 `grep`、`less` 這類不執行程式碼的指令。待核識別見擋下訊息或 `require('./scripts/deployment.cjs').external(RUN)`。監督核對實際目標、指令、執行原件及處置，經 `deploy-review` 傳 `{observation,outcome,reason,evidence}`。未執行用 `no_execution`，已核實處理完成用 `resolved`，`evidence` 是原件絕對路徑。這只解除該指令的待核，不補造預檢或成功紀錄。

## 部署入口的約定

程式以第一個參數指定階段，將 JSON 送進標準輸入。標準輸出只寫一份 JSON，原樣回傳本次 `challenge`。除建置外，回傳實際的 `target`、`environment`。正式接入時從目標和部署日誌讀值，實際環境仍須驗證，勿照抄請求值充當讀回。

- `build` 從 `sourceArchive` 的 tar 檔建置，將唯一成品寫到 `artifact`，回傳 `ok:true`、`commit`。相依檔、建置參數、建置環境由入口核對。
- `preflight` 做唯讀檢查，包含憑證及實際服務帳號、路徑存取、必要設定、可用空間、復原能力和套件雜湊。每次重查都要能安全執行。通過回傳 `ok:true`。
- `deploy` 在改動目標前呼叫 `deployment.cjs` 的 `claim(原始輸入)` 一次。若委派給另一支腳本，原樣交由最終寫入端核銷，失敗立即停。以 `attemptId` 保存原件，另核對目標收到的成品摘要。正常返回用 `ok:true`。不記錄可重用的輸入、授權挑戰碼或憑證。
- `readback` 只收到目標、環境、嘗試識別和挑戰碼，依下節〈讀回輸出與判定〉回傳實際查到的結果。無法確定就以非零結束。

目標互斥限同一主機、同一鎖資料夾、相同目標識別。正式任務的鎖在 `LONG_TASK_HOME`（沒設時是 `~/.config/long-task-supervisor`）的 `deployment-targets`。系統暫存目錄下的測試任務沒設 `LONG_TASK_HOME` 時，鎖在暫存區（`LONG_TASK_TEMP_ROOT`，沒設時是系統暫存目錄）的 `long-task-supervisor-<使用者編號>/deployment-targets`，不寫正式留存區，共用同一暫存區的測試任務之間照樣互斥。跨主機應由目標端再核對唯一嘗試及互斥。未接入此入口的其他機器、手動操作、未被觀察的包裝腳本及可直接改寫本機紀錄的權限不受此程式攔截。監看也認不出先把腳本複製或改名到別處再執行、腳本內容寫在 heredoc 裡、用前面另外設定的變數代入路徑，以及經 `xargs`、`alias`、`tee >(bash)`、大括號群組接管線（`{ cat 腳本; } | bash`）、巢狀的指令替換或遠端 `ssh` 執行的部署。交給 shell 的程式碼只是印出腳本路徑或內容時，例如 `bash <<< 'echo 腳本'`、`bash <<< "cat 腳本"`，監看會誤認成執行並列為待核，監督核對沒有執行後用 `deploy-review` 記 `no_execution` 解除。正式環境的寫入權限應只交給已驗證的入口。監督需要確認授權和獨立實際讀回。

## 讀回輸出與判定

`readback` 的標準輸入只有 `{target,environment,attemptId,challenge}`，不含預期的提交或成品摘要。入口從目標和部署日誌實際查出下列欄位，在標準輸出寫單份 JSON。

- `challenge` 原樣回傳本次挑戰碼。
- `ok` 已實際查到目標並為以下欄位負責時填 `true`。查不到或無法確定時以非零結束，或回傳 `ok:false`。
- `target`、`environment` 填目標實際的識別與環境，須與登記相同。
- `attemptId` 填目標記錄的嘗試識別，須為本次嘗試。
- `commit`、`artifactSha256` 填從目標讀出的完整提交與成品 SHA-256，須與本次候選及建置成品相同。建置回執、讀回與還原回執寫的提交和登記的完整提交對不上時判定不變，建置當場拒收的訊息與記為結果不明的原因，都寫出回執上的值、登記的提交與應照抄的完整提交。
- `status` 成功填 `success`，確定失敗填 `failure`。已復原填 `restored`，另填 `restoredCommit` 和 `restoredArtifactSha256`。該目標有成功紀錄時須回到上一次 `deploy_success` 的版本，原先無版本且確認已回到空目標可改填 `restoredState:"empty"`。目標上沒有本任務部署成功的紀錄時，`restoredCommit` 要寫目標實際還原到的完整提交。入口尚未核銷且有明確未啟動原件時，才可回傳同次 `attemptId` 及 `status:"not_started"`。

所需欄位齊全且全部相符時，程式才結算這次嘗試並解除目標占用。`success` 記 `deploy_success`，`failure` 記 `deploy_failure`，`restored` 記 `deploy_failure` 並加記 `deploy_restored`，`not_started` 記 `deploy_not_started`。`ok` 不是 `true`、任何欄位缺漏或不符、非零結束或逾時，一律記 `deploy_unknown`，`problems` 寫原因，目標維持占用。這類讀回證明不了成功，也證明不了失敗。記成失敗會解除占用、允許重推，可能蓋過已生效或寫到一半的目標，所以列為待核。依第 3 步用 `deploy-reconcile` 重查，查不清交監督。

## 隔離執行範例

在含 `scripts` 的本技能目錄執行下段，將 `REPO` 指向可讀且已有提交的本機 Git 儲存庫。範例只取 HEAD 的封存檔作成品，寫入全新的暫存資料夾及讀回紀錄檔。所有識別、授權及對話均僅用於此隔離案例，沒有遠端操作。第一次部署時入口回傳 `ok:false` 的讀回，程式記 `deploy_unknown` 並保留目標，改用 `deploy-reconcile` 重查才取得 `deploy_success`。輸出含本機目錄與實際回執，`readbacks` 依序列出入口兩次實際回傳的讀回，第二筆是合格的成功讀回。正式任務由平台提供身分，勿自行設定或代填。

```sh
set -eu
: "${REPO:?請將 REPO 設為本機 Git 儲存庫絕對路徑}"
export DEMO="$(mktemp -d "${TMPDIR:-/tmp}/deploy-demo.XXXXXX")" SKILL="$PWD" READBACK_LOG="$(mktemp "${TMPDIR:-/tmp}/deploy-readback.XXXXXX")"
cat > "$DEMO/entry.cjs" <<'ADAPTER'
#!/usr/bin/env node
const fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path');
const x=JSON.parse(fs.readFileSync(0,'utf8')),phase=process.argv[2];
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const target=fs.realpathSync(__dirname),environment='local-demo';
if(x.target!==target||x.environment!==environment)throw Error('目標不符');
const out={challenge:x.challenge,target,environment,ok:true};
if(phase==='build'){
  fs.copyFileSync(x.sourceArchive,x.artifact,fs.constants.COPYFILE_EXCL);
  out.commit=x.commit;
}else if(phase==='preflight'){
  fs.accessSync(target,fs.constants.W_OK);
  out.ok=!fs.existsSync('installed.tar')&&sha(x.artifact)===x.artifactSha256;
}else if(phase==='deploy'){
  require(path.join(process.env.SKILL,'scripts/deployment.cjs')).claim(x);
  fs.copyFileSync(x.artifact,'installed.tar',fs.constants.COPYFILE_EXCL);
  fs.writeFileSync('receipt.json',JSON.stringify({attemptId:x.attemptId,commit:x.commit}),{flag:'wx'});
}else if(phase==='readback'){
  Object.assign(out,JSON.parse(fs.readFileSync('receipt.json','utf8')));
  out.artifactSha256=sha('installed.tar');
  out.status='success';
  out.ok=process.env.DEMO_UNCONFIRMED!=='1';
  fs.appendFileSync(process.env.READBACK_LOG,JSON.stringify(out)+'\n');
}else throw Error('未知階段');
console.log(JSON.stringify(out));
ADAPTER
chmod 700 "$DEMO/entry.cjs"
node - "$REPO" <<'DEMO_JS'
const fs=require('node:fs'),path=require('node:path'),{execFileSync,spawnSync}=require('node:child_process');
const root=fs.realpathSync(process.env.DEMO),file=n=>path.join(root,n),run=file('run');
const repo=fs.realpathSync(process.argv[2]),target=root,environment='local-demo',lane='main';
const timeoutMs=30000,commit=execFileSync('git',['-C',repo,'rev-parse','HEAD'],{timeout:timeoutMs,encoding:'utf8'}).trim();
const save=(p,v)=>{fs.writeFileSync(p,JSON.stringify(v),{flag:'wx'});return p;};
fs.mkdirSync(run);
const platform=process.cwd().includes('/.claude/')?'claude-code':'codex';
const executorId='local-executor',supervisorId='local-supervisor';
save(file('run/binding.json'),{platform,workflowVersion:11,workflowRevision:4,executorId,supervisorId,allowedRoots:[root]});
save(file('run/contract.json'),{criteria:[{id:'A'}]});
const segment='S',criteria=['A'],id='check';
save(file('run/segments.json'),{segments:[{id:segment,criteria,dependsOn:[],smoke:{scenarios:[{id,criteria,dependsOn:[],endToEnd:true,maxMinutes:1}],handoffs:[]}}]});
const authorization=save(file('authorization.json'),{target,environment,lane,timeoutMs,commits:[commit],evidence:'local demo only'});
const adapter=file('entry.cjs'),settings={commands:[adapter+' deploy'],minutes:1,repo,targets:[
  {target,environment,lane,adapter,authorization,dependencies:'none',parameters:'archive',buildEnvironment:process.version}]};
require('./scripts/segment-tests.cjs').writeDeploy(run,settings);
const call=(op,input,{exit=0,env:extra={}}={})=>{
  const owner=op==='freeze'?supervisorId:executorId;
  const env={...process.env,...extra,LONG_TASK_HOME:root,LONG_TASK_TELEMETRY_DIR:path.join(root,'archive'),CODEX_THREAD_ID:owner,CODEX_SESSION_ID:owner,CLAUDE_SESSION_ID:owner};
  const script=op==='freeze'?'test-batch':'segment-tests';
  const args=['scripts/'+script+'.cjs',op,run,save(file(op+'.json'),input)];
  const r=spawnSync(process.execPath,args,{env,timeout:timeoutMs,encoding:'utf8'});
  if(r.status!==exit||!r.stdout)throw Error(op+' 結束碼 '+r.status+' '+(r.stderr||r.stdout||r.error||''));
  return JSON.parse(r.stdout);
};
const input={batchId:'demo',target,segment,commit};
call('freeze',{...input,environment,cases:[{id,criteria,feature:'local',dependsOn:[],expected:'same package',evidence:file('check.log')}]});
const build=call('build',input);
const check=call('deploy-check',{...input,buildId:build.buildId});
const pending=call('deploy',{checkId:check.checkId},{exit:1,env:{DEMO_UNCONFIRMED:'1'}});
if(pending.kind!=='deploy_unknown')throw Error('未確認的讀回不得結算');
const result=call('deploy-reconcile',{attemptId:pending.attemptId});
if(result.kind!=='deploy_success'||result.artifactSha256!==build.artifactSha256)throw Error('讀回不符');
const readbacks=fs.readFileSync(process.env.READBACK_LOG,'utf8').trim().split('\n').map(line=>JSON.parse(line));
console.log(JSON.stringify({root,build,check,pending,result,readbacks},null,2));
DEMO_JS
```
