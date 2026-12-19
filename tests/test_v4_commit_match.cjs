'use strict';
// r6 R6I-1. A collect compares the commit a test or review package was dispatched with against the one its result file
// writes. Only a returned spelling shorter than the registered one used to be resolved in the task repo, so a package
// dispatched with a 7-character abbreviation was refused when the tester wrote the same commit in full, with a refusal
// that called it another candidate and gave no way on. Both sides are now resolved in the task repo: any spelling of the
// dispatched commit is taken, another commit is still refused, and an abbreviation that names several commits or a
// commit the repo does not have each get their own next step. Old runs (workflowVersion 11 without workflowRevision)
// hand-write abbreviated commits in [狀態], and the status comparison applies to them too. Each case runs dispatch.cjs
// from-wp and collect, the entries the mainline uses, on both platforms against one real Git repo.
const {test,after}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const GIT=['-c','user.name=t','-c','user.email=t@example.invalid','-c','commit.gpgsign=false','-c','init.defaultBranch=main'];
const TOP=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'lt-commit-match-')));
after(()=>fs.rmSync(TOP,{recursive:true,force:true}));
const git=(dir,...args)=>execFileSync('git',[...GIT,'-C',dir,...args],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
// The task repo: C1 is dispatched, C2 is another commit, and P1 and P2 share their first four characters.
const REPO=path.join(TOP,'template');
fs.mkdirSync(REPO);git(REPO,'init','-q');
fs.writeFileSync(path.join(REPO,'a.txt'),'1\n');git(REPO,'add','-A');git(REPO,'commit','-qm','c1');
const C1=git(REPO,'rev-parse','HEAD');
fs.writeFileSync(path.join(REPO,'a.txt'),'2\n');git(REPO,'commit','-qam','c2');
const C2=git(REPO,'rev-parse','HEAD'),tree=git(REPO,'rev-parse','HEAD^{tree}'),seen=new Map();
let P1=null,P2=null;
for(let i=0;i<20000&&!P1;i++){
  const c=git(REPO,'commit-tree',tree,'-p',C2,'-m','probe '+i),key=c.slice(0,4);
  if(seen.has(key))[P1,P2]=[seen.get(key),c];else seen.set(key,c);
}
git(REPO,'update-ref','refs/heads/p1',P1);git(REPO,'update-ref','refs/heads/p2',P2);
const MISSING='deadbeef'.repeat(5);
const SPEC={rules:'r',inputFormat:'json',exceptions:'none',forbidden:'no writes',stops:[{kind:'blocked',when:'resource busy'}],protectSensitive:true,dedicated:true};

for(const [platform,dir] of [['codex','codex/.agents'],['claude-code','claude-code/.claude']]){
  const scripts=path.resolve(__dirname,'..',dir,'skills/long-task-supervisor/scripts');
  // An old run whose review package R is in flight, dispatched with the commit registered, then collected with the
  // given outer and status commits. Returns the collect's exit, its message and the package as the snapshot keeps it.
  function collect(registered,outer,inner){
    const root=fs.mkdtempSync(path.join(TOP,platform+'-')),file=name=>path.join(root,name);
    execFileSync('cp',['-R',REPO+'/.',root]);
    const save=(name,value)=>{fs.mkdirSync(path.dirname(file(name)),{recursive:true});fs.writeFileSync(file(name),typeof value==='string'?value:JSON.stringify(value));return file(name);};
    const binding={platform,supervisorId:'s',executorId:'e',workflowVersion:11,projectRoot:root,allowedRoots:[root],dispatchAudit:{enabled:true}};
    binding.contractSha256=crypto.createHash('sha256').update(fs.readFileSync(save('contract.json',{criteria:[{id:'a',mainPath:true,requirement:'run',verify:'compare'}]}))).digest('hex');
    save('binding.json',binding);
    const base=save('base.json',{capacity:{verified:3,evidence:['platform:list_agents']}});
    const env={...process.env,CODEX_HOME:root,CLAUDE_CONFIG_DIR:root,LONG_TASK_DISPATCH_HOLD_MS:'0'};
    for(const key of ['CODEX_TURN_ID','CODEX_SESSION_ID','LONG_TASK_HOME','NODE_TEST_CONTEXT'])delete env[key];
    Object.assign(env,{CODEX_THREAD_ID:'s',CLAUDE_SESSION_ID:'s'});
    const dispatch=(command,...args)=>spawnSync(process.execPath,[path.join(scripts,'dispatch.cjs'),command,root,file('state'),...args,'--base',base,'--revision','p1'],
      {env,encoding:'utf8',timeout:60000});
    fs.mkdirSync(file('w-R'),{recursive:true});
    save('state/wp/R.md',['[工作包] id=R；依賴：無','[狀態] '+JSON.stringify({list:'inFlight',model:'claude-sonnet',handle:'agent:R',deliveryRole:'review',commit:registered}),
      '[工作區]','path: '+file('w-R')+'（唯讀）','base: '+registered,'worktree: wt-R','[可修改範圍]','無','[共用資源] 無','[驗證規格] '+JSON.stringify(SPEC)].join('\n'));
    const from=dispatch('from-wp');
    assert.equal(from.status,0,'from-wp: '+from.stderr);
    const report=save('report.json','{"ok":true}');
    const r=dispatch('collect','R',save('result.json',{...(outer?{commit:outer}:{}),verdict:{kind:'adopt'},findings:[],
      status:{list:'returned',integrated:false,resultEvidence:[report],evidence:[report],...(inner?{commit:inner}:{})}}));
    const packages=JSON.parse(fs.readFileSync(file('dispatch.json'),'utf8')).packages;
    const [list]=Object.entries(packages).find(([,items])=>items.some(p=>p.id==='R'));
    return {code:r.status,err:r.stderr.split('\n').filter(line=>line&&!/ExperimentalWarning|trace-warnings/.test(line)).join('\n'),list,
      commit:Object.values(packages).flat().find(p=>p.id==='R').commit,repo:root};
  }

  test(platform+' / the same commit in any spelling is collected, and the package keeps the commit it was dispatched with',()=>{
    // Dispatched as a 7-character abbreviation. The reviewer writes git rev-parse HEAD in the status, or a 12-character
    // abbreviation outside it. Both name C1, so both are the dispatched candidate.
    for(const [outer,inner] of [[undefined,C1],[C1.slice(0,12),undefined],[C1,C1.slice(0,10)]]){
      const r=collect(C1.slice(0,7),outer,inner);
      assert.equal(r.code,0,JSON.stringify({outer,inner})+': '+r.err);
      assert.equal(r.list,'returned');
      // The registered text stays: a test package's sealed plan, its test run and the check in work-package receive
      // compare it as written. A V4 dispatch registers the full commit, so a V4 package keeps the full commit.
      assert.equal(r.commit,C1.slice(0,7));
    }
  });

  test(platform+' / another commit of the same repo is still refused, with the commit to copy',()=>{
    const r=collect(C1.slice(0,7),undefined,C2);
    assert.equal(r.code,1);
    assert.match(r.err,new RegExp('收件 R：派工登記的提交是 '+C1.slice(0,7)+'，結果檔寫的 '+C2+' 是另一個提交 '+C2+'，兩者不是同一個提交。'+
      '交回的若是登記的提交，結果檔的 commit 照抄 '+C1+'。交回的確實是另一個提交，這份結果不能用來收這個包'));
    assert.equal(r.list,'inFlight','nothing was collected');
  });

  test(platform+' / an abbreviation that names several commits asks for a longer one, naming each commit it could be',()=>{
    // Writing the same four characters again could never pass. The refusal names both commits and the full one to copy.
    const r=collect(P1,P1.slice(0,4),undefined);
    assert.equal(r.code,1);
    assert.match(r.err,new RegExp('結果檔寫的 '+P1.slice(0,4)+' 在任務 repo .+ 對到不只一個提交（[^）]*'+'）。請改寫較長的縮寫，或結果檔的 commit 照抄 '+P1));
    for(const sha of [P1,P2])assert.ok(r.err.includes(sha.slice(0,12)),'names '+sha.slice(0,12));
    assert.equal(r.list,'inFlight');
  });

  test(platform+' / a commit the task repo does not have is refused, with the registered commit to copy',()=>{
    const r=collect(C1.slice(0,7),MISSING,undefined);
    assert.equal(r.code,1);
    assert.match(r.err,new RegExp('結果檔寫的 '+MISSING+' 在任務 repo '+r.repo.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+' 找不到。交回的若是登記的提交，結果檔的 commit 照抄 '+C1+
      '。交回的是 repo 裡沒有的提交，就不是這次登記的版本，要重新派工或重新收件'));
    assert.equal(r.list,'inFlight');
  });
}
