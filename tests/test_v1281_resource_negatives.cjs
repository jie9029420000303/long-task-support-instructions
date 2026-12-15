// v1.28.1: a negative value in [共用資源] is not a claim (WebRPA learning mode 12/02: 16 of 22 dispatch reviews were a
// resource_conflict on 容器:無 between packages that use no container). Why it matters: a false conflict wakes the
// supervisor for nothing, and the mainline's own gate (scope-overlap.py, behavioral cases 22 and 17) already lets these
// packages run together, so the two checks disagreed. A real shared value must still conflict.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const ROOT=path.resolve(__dirname,'..');
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
for(const [platform,scripts] of [['codex','codex/.agents/skills/long-task-supervisor/scripts'],['claude','claude-code/.claude/skills/long-task-supervisor/scripts']]){
  test(platform+': 容器:無 and 不安裝 claim nothing; the same real account still conflicts',t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'v1281-negative-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const run=path.join(root,'run'),wp=path.join(root,'state','wp');fs.mkdirSync(run);fs.mkdirSync(wp,{recursive:true});
    save(path.join(run,'binding.json'),{platform:platform==='codex'?'codex':'claude-code',executorId:'e',supervisorId:'s',allowedRoots:[root],dispatchAudit:{enabled:true,snapshot:'dispatch.json'}});
    const pkg=(id,shared)=>fs.writeFileSync(path.join(wp,id+'.md'),'[工作包] id='+id+'；依賴：無\n[狀態] {"list":"inFlight","handle":"agent:'+id+'"}\n[共用資源]\n'+shared+'\n[禁止事項] 無\n');
    pkg('A','容器:無\n套件:不安裝\n帳號:jay-uat');pkg('B','容器:無\nDB:none\n拋棄式 postgres:17（名稱加 wpb 前綴）');pkg('C','帳號:jay-uat（拋棄式 postgres:17）');
    pkg('D','拋棄式 postgres:17（名稱加 wpd 前綴）\n- 容器:wpd-pg（自建自停）、工作電腦:win-1');
    const base=path.join(root,'base.json');save(base,{capacity:{verified:3,evidence:['platform:list_agents']}});
    const start=()=>execFileSync(process.execPath,[path.join(ROOT,scripts,'dispatch.cjs'),'from-wp',run,path.join(root,'state'),'--base',base,'--revision','p1'],{stdio:'pipe'});
    assert.throws(start,e=>/resource_conflict/.test(e.stderr),'reject before saving');
    assert.equal(fs.existsSync(path.join(run,'dispatch.json')),false);
    pkg('C','帳號:other');
    start();
    const snap=JSON.parse(fs.readFileSync(path.join(run,'dispatch.json'),'utf8'));
    const byId=Object.fromEntries(snap.packages.inFlight.map(item=>[item.id,item.exclusiveResources.map(claim=>claim.key)]));
    // v1.28.2: written before the gate sent prose back, "拋棄式 postgres:17（…）" is no claim and notes in brackets are not read.
    assert.deepEqual(byId,{A:['帳號:jay-uat'],B:[],C:['帳號:other'],D:['容器:wpd-pg','工作電腦:win-1']});
    // The audit still catches a damaged snapshot outside the dispatch writer.
    snap.packages.inFlight.find(i=>i.id==='C').exclusiveResources[0].key='帳號:jay-uat';
    const conflicts=require(path.join(ROOT,scripts,'dispatch-audit.cjs')).derive(snap).filter(item=>item.kind==='resource_conflict');
    assert.deepEqual(conflicts.map(item=>[item.detail.resource,item.affected]),[['帳號:jay-uat',['A','C']]]);
  });
}
