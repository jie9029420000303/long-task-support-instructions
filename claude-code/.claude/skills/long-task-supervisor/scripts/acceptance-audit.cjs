// Diagnostic progress only: the locked contract and independent acceptance still decide release.
const fs=require('node:fs');
const path=require('node:path');
const statuses=['PASS','FAIL','BLOCKED','PENDING','INCONCLUSIVE'];
const text=value=>typeof value==='string'&&value.trim();
const need=(value,message)=>{if(!value)throw Error(message);};
function evidence(value,label){need(Array.isArray(value)&&value.length&&value.every(text),label+' needs evidence references');}
function validateFailureBasis(contract, ids, bases, where) {
  need(Array.isArray(bases) && bases.length===ids.length && new Set(bases.map(row=>row?.id)).size===ids.length,
    where+'：每條未過條文都要在 failureBasis 附 {id, requirement, expected, actual, evidence}');
  for(const id of ids){
    const criterion=contract.criteria.find(item=>item.id===id), basis=bases.find(item=>item?.id===id);
    need(criterion && basis?.requirement===criterion.requirement,
      where+'：'+id+' 的 failureBasis.requirement 必須逐字對到現行契約的條文內容');
    need(text(basis.expected)&&text(basis.actual)&&basis.expected.trim()!==basis.actual.trim(),
      where+'：'+id+' 要寫明條文預期與實際量到或觀察到的差距');
    need(Array.isArray(basis.evidence)&&basis.evidence.length&&basis.evidence.every(text),
      where+'：'+id+' 的 failureBasis.evidence 必須是非空文字陣列，例如 ["報告路徑#段落"]');
  }
}
const laneId=run=>require('./lanes.cjs').laneOf(run)?.id||'main';
// Checks that would refuse an old contract's writes or overturn its rulings apply to workflowRevision 4 runs only (/root
// 2026-12-17), so older runs keep v1.33.0's lane writes, withdrawals and local statuses.
const revision4=run=>{const file=path.join(run,'binding.json');return fs.existsSync(file)&&JSON.parse(fs.readFileSync(file,'utf8')).workflowRevision===4;};
// The task owns the contract index. Other lanes' entries are references, never observations.
function validate(progress,contract,run){
  need(progress&&text(progress.revision),'acceptance.revision is required');
  need(Array.isArray(progress.items),'acceptance.items must be an array');
  const excluded=new Set((contract.excluded||[]).map(item=>item.id));
  const expected=new Set([...contract.criteria.map(item=>item.id),...excluded]),seen=new Set();
  const lane=run&&laneId(run),table=lane&&lane!=='main'&&revision4(run)&&require('./segments.cjs').read(run);
  if(table){
    const owned=new Set(table.filter(s=>s.lane===lane).flatMap(s=>s.criteria));
    need(owned.size,'分線尚未登記主責條文：'+lane);
    const provided=new Set(progress.items.map(item=>item.id));
    for(const c of contract.criteria)need(table.filter(s=>s.criteria.includes(c.id)).length===1,'條文缺少唯一主責區段：'+c.id);
    for(const id of expected){
      if(owned.has(id)&&!excluded.has(id))continue;
      const status=excluded.has(id)?'EXCLUDED':'PENDING';
      if(!provided.has(id))progress.items.push({id,status,evidence:['contract:'+id]});
      else need(progress.items.every(i=>i.id!==id||i.status===status&&!i.lastAttempt),id+' 並非本線主責，不能改寫實測');
    }
  }
  // A V4 snapshot holds no adoption, which only the supervisor's ruling writes. Older runs accept the field, as v1.33.0
  // did (r4 L4): effectiveItems drops it on reading.
  const v4=Boolean(run)&&revision4(run);
  for(const item of progress.items){
    need(expected.has(item.id)&&!seen.has(item.id),'acceptance items must use unique contract criterion IDs');seen.add(item.id);
    if(v4)need(!Object.hasOwn(item,'adopted'),item.id+'：採認結果由監督裁決產生');
    need(excluded.has(item.id)?item.status==='EXCLUDED':statuses.includes(item.status),item.id+' has invalid acceptance status');evidence(item.evidence,item.id);
    if(item.lastAttempt){
      const a=item.lastAttempt;need(text(a.id)&&text(a.caseId)&&text(a.revision)&&text(a.reason),item.id+' attempt needs id, stable caseId, revision and reason');
      need(['PASS','FAIL','BLOCKED','INCONCLUSIVE'].includes(a.outcome),item.id+' has invalid attempt outcome');
      evidence(a.evidence,item.id+' attempt');
      const {exactTime,notLater}=require('./contract-state.cjs'),started=exactTime(a.startedAt),finished=exactTime(a.finishedAt);
      need(started!==null&&notLater(finished)&&finished>=started,item.id+' attempt needs actual start/end timestamps with date, time and zone, not later than now');
    }
  }
  need(seen.size===expected.size,'acceptance.items must cover every locked criterion');
  if(progress.change){
    const c=progress.change;need(text(c.id)&&text(c.fromRevision)&&c.toRevision===progress.revision,'change needs id, source and current revision');
    for(const key of ['affectedCaseIds','requiredRegressionCaseIds'])need(Array.isArray(c[key])&&c[key].every(text),'change '+key+' must list stable case IDs');
    if(c.affectedCriterionIds!==undefined)
      need(Array.isArray(c.affectedCriterionIds)&&c.affectedCriterionIds.every(id=>contract.criteria.some(item=>item.id===id)),
        'change.affectedCriterionIds must list effective contract criteria');
    evidence(c.impactEvidence,'change impact');evidence(c.policyEvidence,'change policy');
  }
  return progress;
}
function history(run,required=false){
  const file=require('./lanes.cjs').taskFile(run,'acceptance-history.jsonl');
  if(!fs.existsSync(file)){need(!required,'Acceptance history is missing; reconcile the saved snapshot and restore the journal before continuing');return [];}
  const rows=fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));
  need(!required||rows.length,'Acceptance history is empty; restore the journal before continuing');
  return rows;
}
function attemptRecord(item){
  const a=item.lastAttempt;
  return {kind:'attempt',criterionId:item.id,id:a.id,caseId:a.caseId,revision:a.revision,outcome:a.outcome,reason:a.reason,evidence:a.evidence,startedAt:a.startedAt,finishedAt:a.finishedAt};
}
function localHistory(run,rows){
  const lane=laneId(run);
  return rows.filter(r=>!['status','attempt'].includes(r.kind)||(r.lane||'main')===lane);
}
function checkHistory(rows,progress,archive=rows,same=(a,b)=>a===b){
  if(!progress)return;
  // Pre-V4 snapshots have no lane tag. Reconcile them against their original journal
  // without attributing the entire task's old sequence of passes to every lane.
  const local=new Set(rows),saved=archive===rows?rows:archive.filter(r=>!r.lane||local.has(r));
  for(const item of progress.items){
    need(saved.some(row=>row.kind==='status'&&row.criterionId===item.id&&same(row.revision,progress.revision)&&row.status===item.status),'Acceptance history does not cover saved status: '+item.id);
    if(item.lastAttempt)need(saved.some(row=>JSON.stringify({...row,lane:undefined})===JSON.stringify(attemptRecord(item))),'Acceptance history does not cover saved attempt: '+item.id+'/'+item.lastAttempt.id);
  }
  if(progress.change)need(rows.some(row=>JSON.stringify(row)===JSON.stringify({kind:'change',...progress.change})),'Acceptance history does not cover saved change: '+progress.change.id);
}
function checkCurrentPasses(rows,progress,same=(a,b)=>a===b){
  const changes=rows.filter(row=>row.kind==='change');
  for(const item of progress.items){
    const a=item.lastAttempt;if(item.status!=='PASS'||!a||a.outcome!=='PASS'||same(a.revision,progress.revision))continue;
    let valid=new Set([changes[0]?.fromRevision||progress.revision]);
    for(const change of changes){if([...change.affectedCaseIds,...change.requiredRegressionCaseIds].includes(a.caseId))valid=new Set([change.toRevision]);else valid.add(change.toRevision);}
    need([...valid].some(revision=>same(revision,a.revision)),'Invalidated attempt cannot establish current PASS: '+item.id+'/'+a.id);
  }
}
// A candidate change names its two commits (v1.29.0), and the program finds the criteria it touched: git diff gives the
// changed files, and a criterion's packages in every lane give the files its work may change ([可修改範圍]). Every case
// of a touched criterion that has run is listed in affectedCaseIds or requiredRegressionCaseIds; the mainline may list
// more, for shared files no package names, never fewer. Before, the mapping was only checked for being written, and
// whether B1's and B12's earlier evidence still held was never settled (WebRPA 2026-12-03).
const covers=(pattern,file,repo)=>{
  const target=path.isAbsolute(pattern)?path.join(repo,file):file;
  if(pattern.endsWith('/**'))return target.startsWith(pattern.slice(0,-2));
  if(pattern.endsWith('/*'))return path.dirname(target)===pattern.slice(0,-2);
  return target===pattern||target.startsWith(pattern.replace(/\/+$/,'')+'/');
};
function git(repo,args){
  return require('node:child_process').execFileSync('git',['-C',repo,...args],
    {encoding:'utf8',stdio:['ignore','pipe','ignore']}).trimEnd();
}
function gitCommonDir(repo){
  return fs.realpathSync(path.resolve(repo,git(repo,['rev-parse','--git-common-dir'])));
}
function commit(repo,revision){
  if(typeof revision!=='string'||!/^[a-f0-9]{4,64}$/i.test(revision))return null;
  try{
    const ref=revision.toLowerCase(),sha=git(repo,['rev-parse','--verify',ref+'^{commit}']);
    return sha.startsWith(ref)?sha:null;
  }catch{return null;}
}
// The commits a hex abbreviation could name. A refusal then tells an abbreviation that names several commits from a
// commit the repo does not have, since the next step differs (r6 R6I-1).
function named(repo,revision){
  try{
    return git(repo,['rev-parse','--disambiguate='+revision.toLowerCase()]).split('\n').filter(sha=>sha&&git(repo,['cat-file','-t',sha])==='commit');
  }catch{return [];}
}
// Resolve an outside linked checkout via the registered repository's worktree list.
// This permits commit lookup only. It never widens access to files or authorizes a write.
function resolveSource(run,binding,repo,revision){
  need(path.isAbsolute(repo||'')&&fs.existsSync(repo),'候選 repo 需要已授權的絕對路徑');
  const p=place(run,binding,repo),{registered,canonical}=p;
  // The repo the refusals below name, worked out once so a repo outside the roots or a link out of them names it too (R10-N1).
  const repoToUse=registered?'任務登記的部署 repo '+(canonical||registered):binding.workflowRevision===4&&canonical?' binding 的 projectRoot 所在的 repo '+canonical:'';
  const useRepo=repoToUse&&'候選提交要來自'+repoToUse+'，或同一個 Git 庫的其他工作樹';
  let source=p.real;
  if(!p.inRoots&&p.real!==(registered&&canonical)){
    need(!p.viaLink,'候選 repo 連結超出任務允許範圍'+(useRepo?'，'+useRepo:''));
    const {top,owner}=checkout(p);
    need(owner&&top===p.real,'候選 repo 不在任務允許範圍，'+(useRepo||'請用已授權同庫核對提交'));
    source=owner;
  }
  // The refusal names the repo to use with its real path, the registered deploy repo or else the repo the project root is
  // in. Lane delivery and the other entries share it, so it carries no entry prefix, and a folder outside Git is refused
  // with it too (R9L-2, /root 2026-12-19). Before, it named a deploy repo even when none was registered, and such a folder
  // stopped on git's own error.
  if(registered||binding.workflowRevision===4&&canonical){
    const shared=r=>{try{return gitCommonDir(r);}catch{return null;}};
    need(canonical&&shared(source)===shared(canonical),useRepo);
  }
  const resolved=commit(source,revision);
  if(!resolved&&typeof revision==='string'&&/^[a-f0-9]{4,64}$/i.test(revision)){
    const found=named(source,revision);
    if(found.length>1)throw Object.assign(Error('候選提交 '+revision+' 無法由指定 repo 核對，這個縮寫在 '+source+' 對到 '+found.length+' 個提交（'+
      found.map(sha=>sha.slice(0,12)).join('、')+'），請改寫較長的縮寫或完整提交'),{reason:'ambiguous',candidates:found});
    if(!found.length)throw Object.assign(Error('候選提交 '+revision+' 無法由指定 repo 核對，'+source+' 裡沒有這個提交，請填這個 repo 裡的完整或縮寫 SHA'),{reason:'missing'});
  }
  need(resolved,'候選提交無法由指定 repo 核對，請填完整或縮寫 SHA');
  return {repo:source,commit:resolved,...(source!==p.real?{worktree:p.real}:{})};
}
const resolveCommit=(run,binding,repo,revision)=>resolveSource(run,binding,repo,revision).commit;
const HEX=/^[a-f0-9]{4,64}$/i;
// The task repository every commit check reads: deploy.json's deploy.repo, else the project root.
const taskRepo=(run,binding)=>{const deploy=require('./lanes.cjs').taskFile(run,'deploy.json');
  return (fs.existsSync(deploy)&&JSON.parse(fs.readFileSync(deploy)).deploy?.repo)||binding.projectRoot;};
// One rule for every check that compares a registered commit with the one written back (r6 R6I-1, R6-CD-2, R6I-4).
// Both are resolved in the task repo, so any spelling that names the same commit is taken and the full commit comes
// back. Before, collect resolved a returned spelling only when it was shorter than the registered one, and a ruling on
// an adopted fix package and a test run's before and after compared the two as text, so the same commit written another
// way was refused as another version. A version that is no Git commit (a version file's sha256) is still written exactly
// as registered. lead names the registered commit in a refusal, field names what was written back and copy says what
// to write instead. dispatch.cjs and verify-run.cjs share this function, with no second copy.
function matchCommit(run,binding,{id,registered,submitted,lead='登記的提交是',field='結果檔寫的',copy='結果檔的 commit 照抄 '}){
  const repo=taskRepo(run,binding);
  const resolve=value=>resolveCommit(run,binding,repo,value);
  if(submitted===registered){try{return resolve(registered);}catch{return registered;}}
  const hex=value=>typeof value==='string'&&HEX.test(value);
  const refuse=text=>Error('收件 '+id+'：'+lead+' '+registered+'，'+text);
  if(!hex(registered)||!hex(submitted))throw refuse(field+' '+(JSON.stringify(submitted)??'（未填）')+(hex(registered)?' 不是提交的 SHA 寫法':
    ' 和它不同，這個版本不是 Git 提交，只認完全相同的寫法')+'。'+copy+registered);
  const where=e=>e.reason==='ambiguous'?'在任務 repo '+repo+' 對到不只一個提交（'+e.candidates.map(sha=>sha.slice(0,12)).join('、')+'）':
    e.reason==='missing'?'在任務 repo '+repo+' 找不到':'無法在任務 repo 核對（'+e.message+'）';
  let full,actual;
  if(!repo)throw refuse('任務沒有登記 repo（deploy.json 的 deploy.repo 或 binding.json 的 projectRoot），無法核對'+field+' '+submitted+' 是不是同一個提交。'+copy+registered);
  try{full=resolve(registered);}catch(e){throw refuse('這個提交'+where(e)+'，無法和'+field+' '+submitted+' 比對。'+copy+registered);}
  try{actual=resolve(submitted);}catch(e){
    throw refuse(field+' '+submitted+' '+where(e)+'。'+(e.reason==='ambiguous'?'請改寫較長的縮寫，或'+copy+full:'交回的若是登記的提交，'+copy+full+
      '。交回的是 repo 裡沒有的提交，就不是這次登記的版本，要重新派工或重新收件'));
  }
  if(actual!==full)throw refuse(field+' '+submitted+' 是另一個提交 '+actual+'，兩者不是同一個提交。交回的若是登記的提交，'+copy+full+
    '。交回的確實是另一個提交，這份結果不能用來收這個包，要對那個提交重新派工或重新收件');
  return full;
}
// Whether two spellings name the same commit, for a check that only selects or allows. Two hex spellings of one commit
// are always a prefix of each other, so any other pair is told apart without asking git.
function sameCommit(run,binding,a,b){
  if(a===b)return true;
  const x=String(a).toLowerCase(),y=String(b).toLowerCase();
  if(!HEX.test(x)||!HEX.test(y)||!(x.startsWith(y)||y.startsWith(x)))return false;
  try{matchCommit(run,binding,{registered:a,submitted:b});return true;}catch{return false;}
}
// R6I-17 (/root 2026-12-18). Whether two acceptance revisions are one version, for the checks that only decide whether
// the candidate changed: acceptance.revision against the history rows and the change chain. A new task takes any spelling
// the task repo resolves to one commit, so a revision first written in 12 characters and later in full, as the submission
// refusal asks, needs no change record, impact mapping or retest. A legacy task compares the text, as v1.33.0 did. Rows
// and progress files keep the text as written. Returns the comparison, with each pair asked of git once.
function sameRevision(run,binding){
  if(binding===undefined){const file=run&&path.join(run,'binding.json');binding=file&&fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null;}
  if(binding?.workflowRevision!==4)return (a,b)=>a===b;
  const known=new Map();
  return (a,b)=>{if(a===b)return true;const key=a+'\0'+b;if(!known.has(key))known.set(key,sameCommit(run,binding,a,b));return known.get(key);};
}
// R6I-13 rule 1 (/root 2026-12-18). A record the system keeps from a person's input stores the full commit: a test or
// review package's commit and workspace base, a segment action's version, a lane handoff's commit. A new task resolves an
// abbreviation of 4 to 39 hex characters in the task repo when it is registered, so a later check that compares the stored
// text with a copied one meets a single spelling. A full or 64-character value, one that is no hex (a version file's
// sha256), a task whose repo is missing or no Git checkout, and a legacy task keep the value as written, as v1.33.0 did.
// An abbreviation naming several commits or none is refused at once with what to write instead (reason ambiguous or
// missing, as resolveSource names it). Every registration entry calls this one function, with no second copy.
function entryCommit(run,binding,value,{id,field='commit',next}={}){
  if(binding?.workflowRevision!==4||typeof value!=='string'||!/^[a-f0-9]{4,39}$/i.test(value))return value;
  const repo=commitRepo(run,binding);
  if(!repo)return value;
  try{return resolveCommit(run,binding,repo,value);}catch(error){
    // next replaces the closing step where the value is not a registration, such as a fix package's result file.
    // A7-T2 (/root 2026-12-18). A workspace in another repository is reported as missing here too, so the refusal ends
    // with what to write for it. Resolving in the workspace's own repository is left for the next version.
    const head=(id?id+'：':'')+field+' 寫的 '+value+' ',then=next?'，'+next:null;
    throw Object.assign(Error(head+(error.reason==='ambiguous'?'在任務 repo '+repo+' 對到 '+error.candidates.length+' 個提交（'+
      error.candidates.map(sha=>sha.slice(0,12)).join('、')+'）。請改寫成只對到要登記那個提交的較長縮寫，或照抄它的完整提交'+(then||'，再重新登記'):
      error.reason==='missing'?'在任務 repo '+repo+' 找不到。請先確認這個提交已在任務 repo，再照抄它的完整提交'+(then||'重新登記')+
        '。工作區在別的 repo 時，'+field+' 改寫那個 repo 的 40 碼完整提交，這個值會照原樣存下，不拿到任務 repo 核對':
      '無法在任務 repo '+repo+' 核對（'+error.message+'）。請照抄任務 repo 裡的完整提交'+(then||'重新登記'))),
      {reason:error.reason||'unchecked',...(error.candidates?{candidates:error.candidates}:{})});
  }
}
// The top level of the Git checkout a folder is in, else null. git answers, so a folder inside a repository counts.
// lane-delivery.cjs asks this same function whether a repo is a Git checkout (R8-B1b, /root 2026-12-19).
const gitRoot=r=>{try{return fs.realpathSync(git(r,['rev-parse','--show-toplevel']));}catch{return null;}};
// The task repo when it is a Git checkout, else null. A check that resolves commits there keeps its earlier rule only
// when this is null (R7P-1, /root 2026-12-18).
const commitRepo=(run,binding)=>{const repo=taskRepo(run,binding);return repo&&gitRoot(repo)?repo:null;};
// Where a folder really is against the allowed roots and the registered deploy repository. Commit lookup and root
// registration (add-root) read the same facts.
function place(run,binding,dir){
  const {inside}=require('./guard.cjs'),real=fs.realpathSync(dir),roots=(binding.allowedRoots||[]).filter(r=>fs.existsSync(r)).map(r=>fs.realpathSync(r));
  const file=require('./lanes.cjs').taskFile(run,'deploy.json');
  const registered=fs.existsSync(file)&&JSON.parse(fs.readFileSync(file)).deploy?.repo;
  return {real,roots,registered,canonical:gitRoot(registered||binding.projectRoot),inRoots:roots.some(r=>inside(real,r)),viaLink:path.resolve(dir)!==real};
}
// owner is the authorized repository whose worktree list holds this folder's Git top level, with the same Git common
// directory. genuine is true when the folder's own repository lists it. A .git file pointing at a repository that does
// not list the folder borrows that repository's history without being one of its checkouts.
function checkout({real,roots,registered,canonical}){
  const {inside}=require('./guard.cjs');
  const common=r=>{try{return gitCommonDir(r);}catch{return null;}};
  const listed=(repo,top)=>{try{return git(repo,['worktree','list','--porcelain','-z']).split('\0').includes('worktree '+top);}catch{return false;}};
  const top=gitRoot(real),shared=top&&common(real);
  const trusted=registered?[canonical].filter(Boolean):[...new Set(roots.map(gitRoot).filter(r=>r&&roots.some(root=>inside(r,root))))];
  return {top,owner:shared&&trusted.find(r=>listed(r,top)&&common(r)===shared)||null,genuine:!!top&&listed(top,top)};
}
// A work root added after init (V4 #013), from the supervisor's chat only. A folder in a linked worktree of an
// authorized repository belongs to the same repository, so the supervisor judges the existing authorization covers it
// and names its use. Another repository or a folder outside Git needs Jay's words, checked like amendments and pending
// answers. The purpose is recorded for review. No check limits a root to that purpose.
// Every lane's binding is read under the binding lock (lanes.updateBinding) before anything is written, and the record
// goes in before the bindings. A registration that stopped part way leaves a root the task's binding or the record
// already grants, and add-root run again writes that root to each lane still without it.
function registerRoot(run,binding,input){
  const caller=binding.platform==='codex'?process.env.CODEX_THREAD_ID:process.env.CLAUDE_SESSION_ID;
  need(text(caller)&&[binding.supervisorId,binding.toolSessionId].includes(caller),'新增工作根目錄只限監督對話執行');
  need(text(input?.purpose),'請寫明用途 purpose，說明這個資料夾要拿來做什麼');
  need(typeof input.path==='string'&&path.isAbsolute(input.path)&&fs.statSync(input.path,{throwIfNoEntry:false})?.isDirectory(),'path 要寫已存在資料夾的絕對路徑');
  const lanes=require('./lanes.cjs'),contract=require('./contract-state.cjs'),{inside}=require('./guard.cjs'),task=lanes.taskRun(run);
  return lanes.withTaskLock(task,lanes.BINDING_LOCK,()=>{
    const stateFile=path.join(task,'daemon-state.json'),state=fs.existsSync(stateFile)?JSON.parse(fs.readFileSync(stateFile,'utf8')):{};
    need(!fs.existsSync(path.join(task,'STOP'))&&!['accepted','stopped'].includes(state.phase),'任務已停止或已驗收，不能再新增工作根目錄');
    contract.settled(task);
    const lines=lanes.all(task).map(lane=>({id:lane.id,file:path.join(lane.run,'binding.json')})).filter(line=>line.id===lanes.MAIN||fs.existsSync(line.file)).map(line=>{
      try{return {...line,value:JSON.parse(fs.readFileSync(line.file,'utf8'))};}
      catch(error){throw Error(line.id+' 線的設定檔 '+line.file+' 讀不到或內容不完整（'+error.message+'），這次沒有寫入任何檔案。修好這個檔案後，用同一份輸入重跑 add-root');}
    });
    const current=lines[0].value,p=place(task,current,input.path);
    const covers=(root,dir)=>{try{return inside(dir,fs.realpathSync(root));}catch{return false;}};
    const missing=lines.filter(line=>!(line.value.allowedRoots||[]).some(root=>covers(root,p.real)));
    need(missing.length,p.real+' 已在任務允許範圍內，不必登記');
    const write=root=>{
      const done=[];
      for(const line of missing){
        try{
          line.value.allowedRoots=[...(line.value.allowedRoots||[]),root];
          const temp=line.file+'.'+process.pid+'.tmp';fs.writeFileSync(temp,JSON.stringify(line.value,null,2)+'\n');fs.renameSync(temp,line.file);
        }catch(error){throw Error(root+' 已登記，寫入 '+line.id+' 線的設定時失敗（'+error.message+'）。'+(done.length?'已寫入 '+done.join('、')+'。':'')+'排除原因後用同一份輸入重跑 add-root，會補寫還沒有的線');}
        done.push(line.id);
      }
      return done;
    };
    // Granted before, by the task's binding or by a record whose lanes were not all written.
    const granted=(current.allowedRoots||[]).find(root=>covers(root,p.real))||
      (addedRoots(task).addedRoots||[]).map(row=>row.realPath).find(root=>typeof root==='string'&&covers(root,p.real));
    if(granted)return {registered:false,completed:true,path:input.path,realPath:p.real,root:granted,lanes:write(granted),note:'這個資料夾任務已登記，先前沒寫到這些線，這次補上'};
    need(!p.viaLink,'路徑經過符號連結，實際位置是 '+p.real+'，確認要登記的就是這個位置後，改用真實路徑重送');
    const {top,owner,genuine}=checkout(p);
    need(!top||genuine,'這個資料夾的 .git 借用另一個 Git 庫，但那個庫沒有登記它是 worktree，不能登記為工作根目錄');
    let authority=null;
    if(!owner){
      need(text(input.quote),'這個資料夾不屬於已授權的 repo（別的 repo 或非 Git 資料夾），要附使用者本人原話 quote，另有存檔原件再附 source，沒有原話就交使用者決定');
      if(input.source){
        contract.userSource(input.source,input.quote,current.allowedRoots);
        authority={quote:input.quote,source:{path:input.source.path,sha256:input.source.sha256}};
      }else{
        const proof=require('./acceptance-protocol.cjs').humanMessage(current,current.supervisorId,input.quote,{since:0,current:true});
        need(proof,'quote 不是使用者本回合傳給監督的原話，另有存檔原件請附 source，否則交使用者決定');
        authority={quote:input.quote,proof};
      }
    }
    const row={path:input.path,realPath:p.real,repo:owner||top||null,purpose:input.purpose.trim(),route:owner?'same-repo':'user',
      note:owner?'已授權 repo 的 linked worktree，監督判定既有授權涵蓋':'使用者原話授權',...(authority?{authority}:{}),by:caller,at:new Date().toISOString()};
    require('./telemetry-hook.cjs').append(path.join(task,'allowed-roots.jsonl'),JSON.stringify(row)+'\n');
    return {registered:true,...row,lanes:write(p.real)};
  });
}
function addedRoots(run){
  const file=path.join(require('./lanes.cjs').taskRun(run),'allowed-roots.jsonl');
  if(!fs.existsSync(file))return {};
  return {addedRoots:fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>{try{return JSON.parse(line);}catch{return {unreadable:line};}})};
}
function changeImpact(run,change,rows,packages,contract){
  if(text(change.notGit))return new Set();
  need(path.isAbsolute(change.repo||'')&&text(change.fromCommit)&&text(change.toCommit),'change 要寫 repo（git repo 絕對路徑）、fromCommit、toCommit；不是 git 管理的專案寫 notGit 與原因');
  const from=commit(change.repo,change.fromCommit),to=commit(change.repo,change.toCommit);
  need(from&&to,'change 的 repo 裡比對不出 '+change.fromCommit+'..'+change.toCommit+'：寫兩個版本實際的提交');
  const lanes=require('./lanes.cjs'),others=lanes.all(run).filter(lane=>path.resolve(lane.run)!==path.resolve(run)).flatMap(lane=>{
    const bindingFile=path.join(lane.run,'binding.json');
    if(!fs.existsSync(bindingFile))return [];
    const binding=JSON.parse(fs.readFileSync(bindingFile,'utf8')),snapshot=path.join(lane.run,binding.dispatchAudit?.snapshot||'dispatch.json');
    return fs.existsSync(snapshot)?Object.values(JSON.parse(fs.readFileSync(snapshot,'utf8')).packages||{}).flat():[];
  });
  const mappings=new Map(contract.criteria.map(item=>[item.id,[...(item.verificationPlan?.sharedPaths||[])]]));
  for(const item of [...Object.values(packages||{}).flat(),...others])
    for(const id of item.acceptanceIds||[])if(mappings.has(id))mappings.get(id).push(...(item.editable||[]));
  const diffCache=new Map();
  const changesFrom=base=>{
    if(!diffCache.has(base))diffCache.set(base,git(change.repo,['diff','--no-renames','--name-only','-z',base,to,'--']).split('\0').filter(Boolean));
    return diffCache.get(base);
  };
  const changed=changesFrom(from),touched=new Set(),cases=new Set(),passVersions=new Map();
  for(const row of rows){
    if(row.kind==='attempt'&&row.outcome==='PASS'||row.kind==='status'&&row.status==='PASS')
      passVersions.set(JSON.stringify([row.criterionId,row.caseId]),row.revision);
  }
  const versions=new Map();
  for(const row of rows){
    if(!mappings.has(row.criterionId)||!['attempt','status'].includes(row.kind))continue;
    const paths=mappings.get(row.criterionId);
    if(!paths.length)continue;
    // Legacy evidence can carry a real short Git SHA even when the dispatch snapshot still carries its initial label.
    const version=passVersions.get(JSON.stringify([row.criterionId,row.caseId]));
    if(version&&!versions.has(version))versions.set(version,commit(change.repo,version));
    const earlier=versions.get(version);
    if(!paths.some(pattern=>changed.some(file=>covers(pattern,file,change.repo))||
      (earlier&&changesFrom(earlier).some(file=>covers(pattern,file,change.repo)))))continue;
    touched.add(row.criterionId);
    if(row.kind==='attempt'&&row.revision!==change.toRevision)cases.add(row.caseId);
  }
  const listed=new Set([...change.affectedCaseIds,...change.requiredRegressionCaseIds]);
  const missing=[...cases].filter(id=>!listed.has(id));
  need(!missing.length,'這次換版改到條文 '+[...touched].join('、')+' 的檔案，這些跑過的案例要列進 affectedCaseIds 或 requiredRegressionCaseIds：'+missing.join('、'));
  return touched;
}
function checkSubmission(run,binding,snapshot,source,scope=null){
  // Scoped manifests run the batch and deployment checks in submission-review.checkManifest.
  if(binding.workflowRevision===4)need(scope,'送審須附逐包條文、意圖與證據，請用 candidate.cjs --review');
  const rows=history(run);
  if(!source&&!rows.some(row=>row.outcome==='PASS'||row.status==='PASS'))return;
  const contract=require('./contract-state.cjs').effective(run,binding);
  const evaluated=id=>!scope||scope.criteria.includes(id)&&scope.intent[id]==='pass';
  const active=new Set(contract.criteria.map(item=>item.id).filter(evaluated));
  const prior=rows.filter(row=>active.has(row.criterionId)&&(row.kind==='attempt'&&row.outcome==='PASS'||row.kind==='status'&&row.status==='PASS'));
  if(!source&&!prior.length)return;
  need(source&&typeof source==='object'&&!Array.isArray(source),'送審：已有 PASS，候選清單須綁定實際版本（--source <產品 Git 路徑> <提交>，非 Git 專案用 --not-git <本次版本>）');
  const progress=snapshot.acceptance, change=progress?.change;
  const deployFile=require('./lanes.cjs').taskFile(run,'deploy.json');
  const deploymentRepo=fs.existsSync(deployFile)?JSON.parse(fs.readFileSync(deployFile,'utf8')).deploy?.repo:null;
  if(source.repo){
    const checked=resolveSource(run,binding,source.worktree||source.repo,source.commit);
    need(checked.commit===source.commit&&checked.repo===fs.realpathSync(source.repo),'送審：清單必須記錄已授權同庫的實際完整 Git 提交');
  }else{
    need(text(source.revision),'送審：非 Git 候選清單要寫明實際版本');
    for(const root of [deploymentRepo,binding.projectRoot,change?.repo].filter(Boolean)){
      let gitRoot;
      try{gitRoot=git(root,['rev-parse','--show-toplevel']);}catch{}
      need(!gitRoot,'送審：專案有 Git 提交，請使用 --source');
    }
  }
  if(!prior.length)return;
  // R6I-13 rule 2: the refusal names both values and the one to copy. The check itself is unchanged.
  const candidate=source.commit||source.revision;
  need(progress?.revision===candidate,'送審：候選清單的版本要和 acceptance.revision 一致。候選清單的版本是 '+candidate+
    '，acceptance.revision 寫的是 '+(JSON.stringify(progress?.revision)??'（未填）')+'。送審的就是這個候選時，acceptance.revision 照抄 '+candidate+
    '。acceptance.revision 記的是另一個版本時，表示驗收進度還沒換到這個候選，先用 acceptance.change 登記換版再送審');
  const same=sameRevision(run,binding);
  if(!prior.some(row=>!same(row.revision,progress.revision)))return;
  need(progress?.revision===(source.commit||source.revision)&&change?.toRevision===progress.revision&&
    (source.repo ? !change.notGit&&path.isAbsolute(change.repo||'')&&gitCommonDir(change.repo)===gitCommonDir(source.repo)&&
      commit(source.repo,change.toCommit)===source.commit : text(change.notGit)),
    '送審：候選實際版本尚未綁定本輪的 acceptance.change 換版影響對照');
  checkHistory(localHistory(run,rows),progress,rows,same);
  const changeIndex=rows.findIndex(row=>row.kind==='change'&&row.id===change.id);
  const earlier=rows.slice(0,changeIndex);
  const touched=changeImpact(run,change,earlier,snapshot.packages,contract);
  const declared=new Set(change.affectedCriterionIds||[]);
  for(const id of declared)if(active.has(id))touched.add(id);
  const affected=new Set([...change.affectedCaseIds,...change.requiredRegressionCaseIds]);
  const fresh=rows.slice(changeIndex+1).filter(row=>row.kind==='attempt'&&row.outcome==='PASS'&&same(row.revision,progress.revision));
  const missing=new Set();
  for(const row of prior){
    if(row.kind==='attempt'&&!same(row.revision,progress.revision)&&(affected.has(row.caseId)||declared.has(row.criterionId))&&
      !fresh.some(test=>test.criterionId===row.criterionId&&test.caseId===row.caseId))
      missing.add(row.criterionId+'/'+row.caseId);
  }
  for(const id of change.requiredRegressionCaseIds){
    if(scope){
      const owners=new Set(rows.filter(row=>row.kind==='attempt'&&row.caseId===id).map(row=>row.criterionId));
      if(owners.size&&![...owners].some(evaluated))continue;
    }
    if(!fresh.some(row=>row.caseId===id))missing.add(id);
  }
  for(const id of touched){
    const before=prior.filter(row=>row.criterionId===id&&!same(row.revision,progress.revision));
    if(before.some(row=>row.kind==='status')&&!before.some(row=>row.kind==='attempt')&&
      !fresh.some(row=>row.criterionId===id))missing.add(id+'（先前只有條文 PASS，補登本輪實測）');
  }
  need(!missing.size,'送審：這一版須先補驗受影響的舊 PASS：'+[...missing].join('、'));
}
// An older result may arrive after the released candidate changed. A change impacting this item
// cannot be accepted on the old result. For an unaffected item, retain the original version and
// require the supervisor's explicit comparison with the version that is being adopted.
function checkDecisionVersion(run,binding,snapshot,manifest,passed,decision,event){
  if(!passed.length||!snapshot)return;
  const change=snapshot.acceptance?.change, tested=manifest.source?.commit||manifest.source?.revision;
  const newer=entriesForDecision(run,snapshot,event,passed);
  const same=sameRevision(run,binding);
  const changedRevision=Boolean(change&&same(change.toRevision,snapshot.acceptance.revision)&&!same(tested,change.toRevision));
  const contract=require('./contract-state.cjs').effective(run,binding);
  const historyRows=history(run);
  for(const id of passed){
    const current=newer.get(id)||(changedRevision?change.toRevision:null);
    if(!current||current===tested)continue;
    need(tested,id+'：舊版原件缺少實跑版本，不能採認到其他版本');
    const affectedCases=new Set([...(change?.affectedCaseIds||[]),...(change?.requiredRegressionCaseIds||[])]);
    const affected=changedRevision&&((change.affectedCriterionIds||[]).includes(id)||
      historyRows.some(r=>r.criterionId===id&&affectedCases.has(r.caseId)));
    need(!affected,id+'：此條受換版影響，先補新版實測再採認');
    // R7P-1 (/root 2026-12-18). Any spelling the shared rule takes is resolved in the repo before the diff, so a version
    // written in 4 to 6 characters is checked too. Before, only 7 to 64 lowercase characters were, and others skipped it.
    if(manifest.source?.repo&&HEX.test(current)){
      let target;
      try{target=resolveCommit(run,binding,manifest.source.repo,current);}catch(e){throw Error(id+'：無法比對原件版本和 '+current+' 之間的程式差異。'+e.message);}
      const changed=git(manifest.source.repo,['diff','--no-renames','--name-only','-z',tested,target,'--']).split('\0').filter(Boolean);
      const patterns=[...(contract.criteria.find(item=>item.id===id)?.verificationPlan?.sharedPaths||[]),
        ...Object.values(snapshot.packages||{}).flat().filter(pkg=>pkg.acceptanceIds?.includes(id)).flatMap(pkg=>pkg.editable||[])];
      need(!patterns.some(pattern=>changed.some(file=>covers(pattern,file,manifest.source.repo))),id+'：兩個版本間有已知相關程式差異，補新版證據');
    }
    const reuse=decision.evidenceReuse?.[id];
    need(reuse?.from===tested&&reuse?.to===current&&text(reuse.reason)&&Array.isArray(reuse.evidence)&&reuse.evidence.length,
      id+'：舊版原件須註明 evidenceReuse 的 from、to、未受影響理由及比對原件');
    for(const proof of reuse.evidence)require('./submission-review.cjs').proof(binding,proof,id);
  }
}
function entriesForDecision(run,snapshot,event,passed){
  const {registrationTime}=require('./submission-review.cjs');
  const packages=Object.values(snapshot.packages||{}).flat();
  const submittedTime=pkg=>registrationTime(run,pkg.submission?.revision)||Date.parse(pkg.submittedAt);
  const start=registrationTime(run,event.revision)||submittedTime(packages.find(pkg=>pkg.submission?.revision===event.revision)||{});
  const result=new Map(),latest=new Map();
  for(const pkg of packages){
    const ids=pkg.submission?.criteria||pkg.acceptanceIds||[];
    if(!pkg.submission?.manifest||pkg.submission.revision===event.revision||!ids.some(id=>passed.includes(id)))continue;
    const at=submittedTime(pkg);
    if(!(at>start)||!fs.existsSync(pkg.submission.manifest))continue;
    const next=JSON.parse(fs.readFileSync(pkg.submission.manifest,'utf8'));
    const version=next.source?.commit||next.source?.revision;
    for(const id of ids)if(version&&passed.includes(id)&&at>(latest.get(id)||0)){
      latest.set(id,at);result.set(id,version);
    }
  }
  return result;
}
function record(run,progress,snapshotFile=path.join(run,'dispatch.json'),packages=null,contract=null){
  const previous=fs.existsSync(snapshotFile)?JSON.parse(fs.readFileSync(snapshotFile,'utf8')).acceptance:null;
  if(!progress){need(!previous,'Acceptance progress cannot be removed from the saved snapshot');return;}
  const rows=history(run,!!previous),attempts=new Map(),states=new Map(),latest=new Map(),add=[],changes=new Map(rows.filter(r=>r.kind==='change').map(r=>[r.id,r]));
  const lane=laneId(run),local=localHistory(run,rows);
  const same=sameRevision(run);
  checkHistory(local,previous,rows,same);
  if(previous&&!same(previous.revision,progress.revision)){
    need(same(progress.change?.fromRevision,previous.revision),'Candidate changed: provide the actual impact and required regression mapping');
    if(previous.change?.repo){
      const c=progress.change,old=commit(c.repo||'',previous.change.toCommit);
      need(!c.notGit&&old&&commit(c.repo,c.fromCommit)===old,
        '換版的 fromCommit 要接前一輪已登記的 toCommit');
    }
  }
  if(progress.change){const row={kind:'change',...progress.change},prior=changes.get(row.id);need(!prior||JSON.stringify(prior)===JSON.stringify(row),'Recorded change is immutable: '+row.id);
    if(!prior){
      need(!previous||!same(previous.revision,progress.revision),'新候選換版要使用新的 acceptance.revision');
      const touched=changeImpact(run,progress.change,rows,packages,contract||{criteria:progress.items.map(({id})=>({id}))});
      add.push(row);
      if(revision4(run))for(const id of touched)if(rows.findLast(r=>r.criterionId===id&&r.kind==='adjudicated')?.status==='PASS')
        add.push({kind:'withdrawal',criterionId:id,revision:progress.revision,lane,changeId:row.id});
    }}
  // Several execution conversations share one history but each saves its own candidate revision (v1.29.0): compare a
  // status with the last one written for the same criterion and revision, so lanes taking turns do not rewrite every row.
  for(const row of local){if(row.kind==='attempt')attempts.set(row.criterionId+'\0'+row.id,row);else if(row.kind==='status'){states.set(row.criterionId+'\0'+row.revision,row);latest.set(row.criterionId,row);}}
  for(const item of progress.items){
    if(item.lastAttempt){
      const row={...attemptRecord(item),lane},key=item.id+'\0'+row.id,prior=attempts.get(key);
      need(!prior||JSON.stringify({...prior,lane})===JSON.stringify(row),'Recorded attempt is immutable: '+item.id+'/'+row.id);
      if(!prior)add.push(row);
    }
    if(previous?.items.find(i=>i.id===item.id)?.status==='PASS'&&item.status!=='PASS'){
      const prior=rows.findLast(r=>r.criterionId===item.id&&['withdrawal','adjudicated'].includes(r.kind));
      if(prior?.kind==='adjudicated'&&prior.status==='PASS'&&!add.some(r=>r.kind==='withdrawal'&&r.criterionId===item.id)&&
        ((prior.lane||'main')===lane||item.status==='FAIL'))
        add.push({kind:'withdrawal',criterionId:item.id,revision:progress.revision,lane,eventId:prior.eventId});
    }
    if(states.get(item.id+'\0'+progress.revision)?.status!==item.status)add.push({kind:'status',lane,criterionId:item.id,status:item.status,revision:progress.revision,evidence:item.evidence});
  }
  // Efficiency expectations (efficiency.cjs, Jay 2026-11-27): a run over its limit counts as a failure of its criterion,
  // and a criterion with an expectation turns PASS only when every case has a run that passed within its limit.
  const efficiency=require('./efficiency.cjs'),criteria=efficiency.expectations(run);
  for(const row of add.filter(r=>r.kind==='attempt')){const verdict=efficiency.judge(criteria,row,[...rows,...add]);if(verdict)add.push(verdict);}
  for(const row of add.filter(r=>r.kind==='status'&&r.status==='PASS'&&latest.get(r.criterionId)?.status!=='PASS')){
    const problems=efficiency.blockers(criteria,[...rows,...add],row.criterionId);
    need(!problems.length,row.criterionId+' 還不能記 PASS：'+problems.join('；'));
  }
  checkCurrentPasses([...rows,...add],progress,same);
  // Persist each completed result before replacing the current snapshot; retry is idempotent.
  if(add.length)require('./telemetry-hook.cjs').append(require('./lanes.cjs').taskFile(run,'acceptance-history.jsonl'),add.map(row=>JSON.stringify(row)).join('\n')+'\n');
}
function summarize(run,progress,details=false){
  if(!progress)return null;
  const all=history(run,true),rows=localHistory(run,all),byId=new Map(progress.items.map(item=>[item.id,{id:item.id,status:item.status,evidence:item.evidence,wasPass:false,passGeneration:0,cases:{}}])),knownRevisions=new Set(),validRevisions=new Map();
  const same=sameRevision(run);
  checkHistory(rows,progress,all,same);
  checkCurrentPasses(rows,progress,same);
  for(const row of rows){
    if(row.kind==='change'){
      knownRevisions.add(row.fromRevision);knownRevisions.add(row.toRevision);
      for(const revisions of validRevisions.values())revisions.add(row.toRevision);
      const affected=new Set([...row.affectedCaseIds,...row.requiredRegressionCaseIds]);
      for(const caseId of affected)validRevisions.set(caseId,new Set([row.toRevision]));
      for(const item of byId.values())for(const trial of Object.values(item.cases))if(affected.has(trial.caseId))trial.consecutivePasses=0;
      continue;
    }
    const item=byId.get(row.criterionId);if(!item)continue;
    if(!knownRevisions.size)knownRevisions.add(row.revision);
    if(row.kind==='status'){if(row.status==='PASS'){item.wasPass=true;item.passGeneration++;}continue;}
    if(row.kind!=='attempt')continue;
    const trial=item.cases[row.caseId]||={caseId:row.caseId,attempts:0,passAttempts:0,consecutivePasses:0,staleAttempts:0,lastPassId:null,unresolvedAttempts:[],durations:[]};
    trial.attempts++;trial.durations.push((Date.parse(row.finishedAt)-Date.parse(row.startedAt))/1000);
    if(row.outcome==='PASS')trial.passAttempts++;
    if(!(validRevisions.get(row.caseId)||knownRevisions).has(row.revision)){trial.staleAttempts++;continue;}
    if(row.outcome==='PASS'){trial.consecutivePasses++;trial.lastPassId=row.id;trial.unresolvedAttempts=[];}
    else{trial.consecutivePasses=0;trial.unresolvedAttempts.push({id:row.id,revision:row.revision,outcome:row.outcome,reason:row.reason,evidence:row.evidence});}
  }
  const items=[...byId.values()].map(item=>{
    const cases=Object.values(item.cases).map(trial=>{
      const durations=trial.durations.sort((a,b)=>a-b),n=durations.length;
      const medianSeconds=n?(durations[Math.floor((n-1)/2)]+durations[Math.floor(n/2)])/2:null;
      return {...trial,durations:undefined,unresolvedAttempts:details?trial.unresolvedAttempts:undefined,unresolvedCount:trial.unresolvedAttempts.length,latestUnresolved:trial.unresolvedAttempts.at(-1)||null,medianSeconds};
    });
    return {...item,cases};
  });
  return {revision:progress.revision,items,taskAcceptance:effectiveItems(run,{acceptance:progress},all).filter(i=>i.adopted).map(i=>i.adopted)};
}
// A criterion ready to submit and not submitted (v1.29.0): open in this snapshot, every package that covers it delivered,
// the last one collected 30 minutes ago or more, and nothing submitted since (a package's submission, or from a lane a
// lane_ready for its segment). WebRPA submitted 6 times in 2.5 days and S2A never. A package collected before v1.29.0 has
// no collection time and is not judged.
// A supervisor's adoption is independent of each lane's work-in-progress
// checklist. Mirror it separately so it cannot turn an untested item into PASS.
function effectiveItems(run,snapshot,rows=history(run)){
  const accepted=new Map();
  for(const r of rows){
    if(r.kind==='adjudicated'){
      if(r.status==='PASS')accepted.set(r.criterionId,r);
      else accepted.delete(r.criterionId);
    }else if(r.kind==='change'){
      for(const id of r.affectedCriterionIds||[])accepted.delete(id);
      for(const a of rows)if(a.kind==='attempt'&&[...r.affectedCaseIds,...r.requiredRegressionCaseIds].includes(a.caseId))accepted.delete(a.criterionId);
    }else if(r.kind==='withdrawal')accepted.delete(r.criterionId);
  }
  const file=path.join(run,'binding.json'),binding=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):{};
  if(accepted.size){
    const contract=require('./contract-state.cjs').effective(run,binding);
    for(const [id,r] of accepted)if(!contract.criteria.some(x=>x.id===id)||r.fingerprint!==require('./submission-review.cjs').criterionFingerprint(contract,id))accepted.delete(id);
  }
  // In a workflowRevision 4 run an old local PASS cannot restore a withdrawn or superseded supervisor decision.
  return (snapshot?.acceptance?.items||[]).map(({adopted,...i})=>accepted.has(i.id)?{...i,status:'PASS',adopted:accepted.get(i.id)}:
    binding.workflowRevision===4&&i.status==='PASS'?{...i,status:'PENDING'}:i);
}
// The acceptance items as they count wherever a criterion is judged passed or still open: the dashboard and the
// supervisor's brief, the approval wait that keeps the idle and hourly reviews quiet (checked-wait silencesIdle), the
// unblock check (review-followup validateUnblock) and knowledge recovery. In a V4 run (workflowVersion 11, revision 4)
// a criterion passes only by an applied supervisor ruling (effectiveItems). The Codex watcher applies one once its
// answer is delivered or queued, and Claude Code's supervise.cjs decision applies it with the delivery it records. A
// submitted or refused decision and an executor's own PASS stay open (r4_e2e E2E-1). An older run reads its snapshot as
// v1.33.0 did.
function counted(run,binding,snapshot){
  if(!(binding?.workflowVersion===11&&binding?.workflowRevision===4)||!snapshot?.acceptance?.items)return snapshot;
  return {...snapshot,acceptance:{...snapshot.acceptance,items:effectiveItems(run,snapshot)}};
}
function mirror(run,snapshot){
  const adopted=effectiveItems(run,snapshot).filter(i=>i.adopted).map(i=>i.adopted);
  if(adopted.length||snapshot.taskAcceptance)snapshot.taskAcceptance=adopted;
}
function adjudicate(run,event,d){
  if(!d.packageRulings?.length||event.kind!=='submission')return;
  const lanes=require('./lanes.cjs'),binding=JSON.parse(fs.readFileSync(path.join(run,'binding.json')));
  if(!binding.workflowVersion&&!lanes.registry(lanes.taskRun(run)).lanes.length)return;
  lanes.withTaskLock(lanes.taskRun(run),'workspaces.lock',()=>{
    const contract=require('./contract-state.cjs').effective(run,binding),rows=history(run),updates=[];
    for(const r of d.packageRulings)for(const key of ['accepted','failed'])for(const id of r[key]||[]){
      if([...rows,...updates].some(x=>x.kind==='adjudicated'&&x.eventId===event.id&&x.criterionId===id))continue;
      const packageIds=d.packageRulings.filter(p=>p[key]?.includes(id)).map(p=>p.id);
      updates.push({kind:'adjudicated',lane:laneId(run),at:new Date().toISOString(),packageId:r.id,packageIds,eventId:event.id,revision:event.revision,criterionId:id,
        fingerprint:require('./submission-review.cjs').criterionFingerprint(contract,id),status:key==='accepted'?'PASS':'FAIL'});
    }
    if(updates.length)require('./telemetry-hook.cjs').append(lanes.taskFile(run,'acceptance-history.jsonl'),updates.map(x=>JSON.stringify(x)+'\n').join(''));
    for(const lane of lanes.all(run)){
      const f=path.join(lane.run,'binding.json');if(!fs.existsSync(f))continue;
      const b=JSON.parse(fs.readFileSync(f)),file=path.join(lane.run,b.dispatchAudit?.snapshot||'dispatch.json');
      if(!fs.existsSync(file))continue;
      const snap=JSON.parse(fs.readFileSync(file));if(!snap.acceptance)continue;
      mirror(lane.run,snap);
      const tmp=file+'.adopt-'+process.pid;
      fs.writeFileSync(tmp,JSON.stringify(snap,null,2)+'\n');fs.renameSync(tmp,file);
    }
  });
}
function submissionDue(run,snapshot,now=Date.now()){
  if(!snapshot?.acceptance)return [];
  const {DUE_MS}=require('./segment-tests.cjs'),packages=Object.entries(snapshot.packages||{}).flatMap(([list,items])=>(items||[]).map(item=>({list,item})));
  const delivery=require('./lane-delivery.cjs'),received=delivery.receiptLookup(run),segments=require('./segments.cjs').read(run)||[],lane=laneId(run);
  return effectiveItems(run,snapshot).filter(criterion=>{
    if(['PASS','EXCLUDED'].includes(criterion.status))return false;
    const segment=segments.find(s=>s.criteria.includes(criterion.id));
    const owner=segment&&delivery.transferred(run,segment.id,criterion.id)?'main':segment?.lane||'main';
    if(segment&&lane!==owner)return false;
    const covering=packages.filter(({item})=>(item.deliveryIds??item.acceptanceIds??[]).includes(criterion.id)),collected=covering.map(({item})=>Date.parse(item.collectedAt));
    if(!covering.length||covering.some(({list})=>!['returned','completed'].includes(list))||!collected.every(Number.isFinite))return false;
    const last=Math.max(...collected);
    return now-last>=DUE_MS&&!received(criterion.id,last);
  }).map(criterion=>criterion.id);
}
// The facts every lane shares, read from the task-wide rework history: told once, by main (issues below), and the
// review whose lanes must each be ruled before rework.cjs decide or waive lifts the hold (lane-coordination release).
function shared(run){
  const result=[];
  // A criterion held for research (rework.cjs: its 2nd, 4th and 6th unsuccessful delivery, Jay 2026-11-26) shows once
  // per research point; the count goes on after the study, so the failure count tells the points apart. A criterion
  // waiting for Jay's ruling wakes the supervisor through the watcher's rework decision instead.
  // A criterion waiting for the supervisor (rework.cjs supervisorTrigger: the 5th failure, research without confidence
  // after two more rounds, two outside causes in a row; Jay 2026-11-30) wakes it to ask the experts and decide.
  const held=require('./rework.cjs').status(run);
  // The episode is the identity of the review (dispatch-audit issueKey): a run v1.33.0 opened keeps v1.33.0's five values,
  // so a review sent before the update is still the same review after it (R9B-1). V4 adds the latest outside cause, so a
  // cause that moves to another lane is a new review.
  const latest=revision4(run)?row=>[row.outside?.[0]]:()=>[];
  for (const row of held.filter(row=>row.waitsForSupervisor)) {
    result.push({kind:'acceptance_supervisor', affected:[row.criterionId], episode:[row.criterionId, row.rulings, row.failures, row.waitsForSupervisor, row.decisions, ...latest(row)],
      detail:{finding:require('./rework.cjs').TRIGGERS[row.waitsForSupervisor]+'，工具已擋下這條的派工與送審，等監督決定。從最初需求的角度照 tech-experts 的「開專家的方法」問專家（附最初需求文件與商業目的、功能需求、相關契約條文、環境表、已試過的方案與失敗證據、執行那一輪的問答紀錄），由監督依契約、實驗與證據，用 rework.cjs decide 登記決定；保留事項登記待決題交 Jay。',
        criterionId:row.criterionId, trigger:row.waitsForSupervisor, failures:row.current,...(row.outside?{outside:row.outside}:{})}});
  }
  for (const row of held.filter(row=>row.held&&!row.waitsForJay&&!row.waitsForSupervisor)) {
    result.push({kind:'acceptance_rework', affected:[row.criterionId], episode:[row.criterionId, row.rulings, row.failures],
      detail:{finding:'同一驗收條文累計第 '+row.failures+' 次不合格，工具已擋下這條的下一次派工與送審。核對執行主線已派研究子代理，第二、四次直接問一位領域專家並以小實驗驗證。',
        criterionId:row.criterionId, failures:row.current}});
  }
  return result;
}
// The integrating watcher owns the shared review. Acknowledgement in one lane never clears another lane's work: main, the
// lane answering for the criterion, lanes with packages on it and the lanes of its outside causes are the relevantLanes,
// and each needs its own ruling (decision.laneDispositions, lane-coordination gaps). lane-coordination counts them again
// at every check with this same rule (R6L-4), so a lane that became responsible after the review is required too.
function laneDetail(run){
  const snapshots=require('./lanes.cjs').all(run).map(({id,run:dir,executorId})=>{
    const f=path.join(dir,'binding.json'),b=fs.existsSync(f)?JSON.parse(fs.readFileSync(f)):{};
    const source=path.join(dir,b.dispatchAudit?.snapshot||'dispatch.json');
    let snapshot;
    try{snapshot=JSON.parse(fs.readFileSync(source));}catch{}
    return {id,executorId,source,snapshot};
  });
  return issue=>{
    const owner=require('./lane-coordination.cjs').responsible(run,issue.affected[0]),outside=new Set((issue.detail.outside||[]).map(o=>o.lane||'main'));
    const list=snapshots.map(({snapshot,...lane})=>({...lane,responsible:lane.id===owner,outside:outside.has(lane.id),
      packages:snapshot?Object.values(snapshot.packages||{}).flat().filter(p=>p.acceptanceIds?.includes(issue.affected[0])).map(p=>({id:p.id,evidence:p.resultEvidence||p.evidence})):null}));
    return {lanes:list,relevantLanes:list.filter(l=>l.id==='main'||l.responsible||l.outside||l.packages?.length).map(l=>l.id)};
  };
}
function issues(run,progress,packages){
  const owners=Object.values(packages||{}).flat(),effective=new Map(effectiveItems(run,{acceptance:progress}).map(i=>[i.id,i]));
  const summary=summarize(run,progress,true);
  const result=shared(run);
  if(result.length){const detail=laneDetail(run);for(const issue of result)Object.assign(issue.detail,detail(issue));}
  const single=require('./lanes.cjs').all(run).length===1,accepted=new Map();
  for(const row of history(run))if(row.kind==='adjudicated'&&row.status==='PASS')accepted.set(row.criterionId,row);
  for(const item of summary?.items||[]){
    if(effective.get(item.id)?.status==='PASS')continue;
    const adoption=accepted.get(item.id);
    const withdrawn=adoption&&(adoption.lane||'main')===laneId(run)&&revision4(run);
    const local=item.wasPass&&item.status!=='PASS'&&(!packages||single||owners.some(w=>(w.deliveryIds??w.acceptanceIds)?.includes(item.id)));
    if(withdrawn||local)result.push({kind:'acceptance_withdrawn',affected:[item.id],episode:withdrawn?[adoption.eventId,item.passGeneration]:item.passGeneration,
      detail:{finding:'先前通過證據已撤回；核對變更影響與必要重測',evidence:item.evidence,...(withdrawn?{adoption}:{})}});
  }
  return result;
}
module.exports={laneDetail,HEX,commitRepo,taskRepo,gitRoot,resolveCommit,resolveSource,matchCommit,sameCommit,entryCommit,registerRoot,addedRoots,adjudicate,effectiveItems,counted,mirror,validate,validateFailureBasis,record,summarize,issues,shared,submissionDue,checkSubmission,checkDecisionVersion};
