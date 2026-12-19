// Compare the local monitor in four states: closed, background tab, foreground
// and a new delivery. A dedicated headless Chromium profile is driven through
// CDP. Tabs are switched for real, never by an injected visibility event, and no
// other browser or tab is touched.
// Refreshing must add no model call, no supervisor round and no token: the
// server opens no outbound connection, starts no process and writes no file,
// and every task root and the measurement archive stay byte-identical.
// Usage: node tests/dashboard-load.cjs <scripts> <archive|-> [task roots...] [--record FILE] [--window MS]
'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {spawn,execFileSync}=require('node:child_process');
const argv=process.argv.slice(2);
function option(name,fallback){const i=argv.indexOf(name);if(i<0)return fallback;const [,value]=argv.splice(i,2);return value;}
const recordFile=option('--record',null),windowMs=Number(option('--window','6000'));
const [scriptsArg,source,...rootArgs]=argv;
assert(scriptsArg&&source&&windowMs>=2500,'用法：node tests/dashboard-load.cjs <scripts> <量測留存|-> [任務目錄...] [--record 檔案] [--window 毫秒]');
const scripts=path.resolve(scriptsArg),startedAt=new Date().toISOString();
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const real=p=>fs.realpathSync(p);
const inside=(p,dir)=>p===dir||p.startsWith(dir+path.sep);
const tick=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const tmp=real(fs.mkdtempSync(path.join(os.tmpdir(),'dashboard-load-')));
const profile=path.join(tmp,'browser'),run=path.join(tmp,'run'),archive=path.join(tmp,'archive'),home=path.join(tmp,'home'),user=path.join(tmp,'user');
for(const dir of [run,home,user])fs.mkdirSync(dir);
// The default retention area is never an input. A supplied archive is copied, so
// even a native SQLite write could only reach the copy, where it is detected.
// The scripts under test name that area: telemetry/v4 under notify.cjs home().
const formalHome=path.resolve(require(path.join(scripts,'notify.cjs')).home(),'telemetry','v4');
const formalReal=fs.existsSync(formalHome)?real(formalHome):formalHome;
if(source!=='-'){
  const src=real(source);
  assert(!inside(src,formalReal),'測試不得使用預設正式留存區，請改用留存副本');
  fs.cpSync(src,archive,{recursive:true});
}else fs.mkdirSync(archive);
function manifest(dir,skip=new Set()){
  const out={};
  (function walk(d){
    for(const e of fs.readdirSync(d,{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:1)){
      const file=path.join(d,e.name),rel=path.relative(dir,file);
      if(skip.has(rel))continue;
      if(e.isDirectory())walk(file);
      else out[rel]=e.isSymbolicLink()?'link:'+fs.readlinkSync(file):sha(fs.readFileSync(file));
    }
  })(dir);
  return out;
}
const digest=m=>sha(JSON.stringify(m));
const changed=(a,b)=>[...new Set([...Object.keys(a),...Object.keys(b)])].filter(k=>a[k]!==b[k]);
function listing(dir){
  // Names, sizes and times only. Other work may legitimately use this area.
  if(!fs.existsSync(dir))return null;
  const out=[];
  (function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=path.join(d,e.name),s=fs.lstatSync(f);if(e.isDirectory())walk(f);else out.push([path.relative(dir,f),s.size,s.mtimeMs]);}})(dir);
  return {files:out.length,digest:sha(JSON.stringify(out.sort()))};
}
const binary=execFileSync('python3',['-c','from playwright.sync_api import sync_playwright\nwith sync_playwright() as p: print(p.chromium.executable_path)'],{encoding:'utf8'}).trim();
// A fresh profile otherwise asks the macOS keychain for "Chromium Safe Storage".
// That raises a password dialog on the user's screen, and the browser sends no
// request until someone answers it. Playwright launches with the same two flags.
const browser=spawn(binary,['--headless','--use-mock-keychain','--password-store=basic','--disable-background-networking','--disable-sync','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
const formalBefore=listing(formalReal);
// Point every default location at empty sentinels for the code under test.
Object.assign(process.env,{LONG_TASK_TELEMETRY_DIR:archive,LONG_TASK_HOME:home,HOME:user});
delete process.env.NODE_TEST_CONTEXT;
const save=(name,value)=>fs.writeFileSync(path.join(run,name),JSON.stringify(value));
const contract={criteria:[{id:'A',requirement:'A',verify:'A'}]};
save('contract.json',contract);
save('binding.json',{createdAt:new Date().toISOString(),contractSha256:sha(fs.readFileSync(path.join(run,'contract.json'))),platform:'claude-code',projectRoot:'/第三案'});
// A late third case deliberately reuses a package identifier from a real run.
const job={id:'WP-WEB-68',acceptanceIds:['A'],startedAt:new Date().toISOString()};
save('dispatch.json',{packages:{inFlight:[job]}});
const lanes=require(path.join(scripts,'lanes.cjs')),store=require(path.join(scripts,'telemetry-store.cjs'));
const roots=[...new Set(rootArgs.map(r=>real(lanes.taskRun(path.resolve(r)))))];
const expected=roots.length+1;
function usageState(){
  const data=store.read(archive,null),s=store.summary(data);
  return {cursor:data.cursor,events:data.events.length,conflicts:data.conflicts.length,counts:s.counts,totals:s.totals};
}
const before={roots:Object.fromEntries(roots.map(r=>[r,manifest(r)])),run:manifest(run),archive:manifest(archive),usage:usageState()};
let seq=0,socket,server,url,targetId,sessionId,own=false;
const calls=new Map(),exceptions=[],requestLog=[],modes=[],checks=[];
const counters={readBytes:0,requests:0,dataRequests:0,otherMethods:0,responseBytes:0,writes:0,connections:0,processes:0};
const check=(name,ok,detail)=>{checks.push({name,ok:!!ok,...detail===undefined?{}:{detail}});assert(ok,name+(detail===undefined?'':' '+JSON.stringify(detail)));};
function cdp(method,params={},session){
  const id=++seq;
  return new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error(method+' timeout')),15000);
    calls.set(id,m=>{clearTimeout(timeout);if(m.error)reject(Error(method+' '+JSON.stringify(m.error)));else resolve(m.result);});
    socket.send(JSON.stringify({id,method,params,sessionId:session}));
  });
}
const evaluate=async expression=>(await cdp('Runtime.evaluate',{expression,returnByValue:true},sessionId)).result.value;
async function metrics(){return Object.fromEntries((await cdp('Performance.getMetrics',{},sessionId)).metrics.map(x=>[x.name,x.value]));}
function instrument(){
  // Observe file reads, every write path, outbound calls and child processes.
  const read=fs.readSync;
  fs.readSync=function(...a){const n=read.apply(this,a);counters.readBytes+=n;return n;};
  const count=()=>{if(!own)counters.writes++;};
  const writeFlag=f=>typeof f==='string'?/[wa+]/.test(f):typeof f==='number'&&(f&(fs.constants.O_WRONLY|fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_APPEND|fs.constants.O_TRUNC))!==0;
  for(const name of ['writeFileSync','appendFileSync','renameSync','mkdirSync','rmSync','rmdirSync','unlinkSync','copyFileSync','cpSync','symlinkSync','linkSync','truncateSync','ftruncateSync','utimesSync','futimesSync','chmodSync','fchmodSync','mkdtempSync','createWriteStream',
    'writeFile','appendFile','rename','mkdir','rm','rmdir','unlink','copyFile','cp','symlink','link','truncate','ftruncate','utimes','chmod','mkdtemp']){
    const fn=fs[name];if(typeof fn==='function')fs[name]=function(...a){count();return fn.apply(this,a);};
  }
  for(const name of ['writeSync','writevSync','write','writev']){
    // Console output to a redirected log file is the test's own reporting.
    const fn=fs[name];fs[name]=function(fd,...a){if(fd!==1&&fd!==2)count();return fn.call(this,fd,...a);};
  }
  for(const name of ['openSync','open']){const fn=fs[name];fs[name]=function(file,flags,...a){if(writeFlag(flags))count();return fn.call(this,file,flags,...a);};}
  for(const name of ['writeFile','appendFile','rename','mkdir','rm','rmdir','unlink','copyFile','cp','symlink','link','truncate','utimes','chmod','mkdtemp']){
    const fn=fs.promises[name];if(typeof fn==='function')fs.promises[name]=function(...a){count();return fn.apply(this,a);};
  }
  const popen=fs.promises.open;fs.promises.open=function(file,flags,...a){if(writeFlag(flags))count();return popen.call(this,file,flags,...a);};
  const net=require('node:net'),connect=net.Socket.prototype.connect;
  net.Socket.prototype.connect=function(...a){counters.connections++;return connect.apply(this,a);};
  for(const [mod,names] of [[require('node:http'),['request','get']],[require('node:https'),['request','get']],[require('node:tls'),['connect']],[require('node:dgram'),['createSocket']]]){
    for(const name of names){const fn=mod[name];mod[name]=function(...a){counters.connections++;return fn.apply(this,a);};}
  }
  const fetch=globalThis.fetch;globalThis.fetch=function(...a){counters.connections++;return fetch.apply(this,a);};
  const child=require('node:child_process');
  for(const name of ['spawn','exec','fork','execFile','spawnSync','execSync','execFileSync']){
    const fn=child[name];child[name]=function(...a){counters.processes++;return fn.apply(this,a);};
  }
  const http=require('node:http'),end=http.ServerResponse.prototype.end;
  http.ServerResponse.prototype.end=function(chunk,...a){if(chunk&&typeof chunk!=='function')counters.responseBytes+=Buffer.byteLength(chunk);return end.call(this,chunk,...a);};
}
const stats=()=>({cpu:process.cpuUsage(),rss:process.memoryUsage.rss(),...counters,at:performance.now()});
// Collect garbage outside each window, so one phase does not pay for another.
require('node:v8').setFlagsFromString('--expose-gc');
const gc=require('node:vm').runInNewContext('gc');
const labels={closed:'關閉',initial:'首次開啟',background:'背景分頁',foreground:'前景',['new-delivery']:'新交件'};
async function phase(mode,body){
  const archiveBefore=digest(manifest(archive)),m0=sessionId?await metrics():null;
  gc();
  const s=stats();
  const extra=await body()||{};
  const e=stats(),m1=sessionId?await metrics():null,archiveAfter=digest(manifest(archive));
  const d=k=>e[k]-s[k];
  const label=labels[mode];
  const row={mode,label,wallMs:Math.round(e.at-s.at),...extra,
    server:{cpuMs:+(((e.cpu.user-s.cpu.user)+(e.cpu.system-s.cpu.system))/1000).toFixed(1),rssMB:+(e.rss/1048576).toFixed(1),fileReadBytes:d('readBytes'),
      requests:d('requests'),dataRequests:d('dataRequests'),responseBytes:d('responseBytes'),otherMethods:d('otherMethods')},
    browser:m0&&m1?{taskMs:+((m1.TaskDuration-m0.TaskDuration)*1000).toFixed(1),scriptMs:+((m1.ScriptDuration-m0.ScriptDuration)*1000).toFixed(1),
      layouts:m1.LayoutCount-m0.LayoutCount,styleRecalcs:m1.RecalcStyleCount-m0.RecalcStyleCount,heapMB:+(m1.JSHeapUsedSize/1048576).toFixed(1),nodes:m1.Nodes}:null,
    side:{writes:d('writes'),outgoing:d('connections'),children:d('processes'),archiveUnchanged:archiveBefore===archiveAfter}};
  modes.push(row);console.log(JSON.stringify(row));
  check(label+'：不寫檔',row.side.writes===0,row.side.writes);
  check(label+'：不對外連線',row.side.outgoing===0,row.side.outgoing);
  check(label+'：不啟動子程序',row.side.children===0,row.side.children);
  check(label+'：量測留存逐位不變',row.side.archiveUnchanged);
  check(label+'：只收 GET',row.server.otherMethods===0);
  return row;
}
async function test(){
  const signal=path.join(profile,'DevToolsActivePort');
  for(let n=0;n<200&&!fs.existsSync(signal);n++)await tick(100);
  const [port,endpoint]=fs.readFileSync(signal,'utf8').split('\n');
  socket=new WebSocket('ws://127.0.0.1:'+port+endpoint);
  await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
  socket.onmessage=e=>{
    const m=JSON.parse(e.data);
    if(m.id&&calls.has(m.id)){calls.get(m.id)(m);calls.delete(m.id);}
    else if(m.method==='Runtime.exceptionThrown')exceptions.push(m.params.exceptionDetails?.exception?.description||m.params.exceptionDetails?.text);
  };
  const existing=(await cdp('Target.getTargets')).targetInfos.filter(t=>t.type==='page');
  check('瀏覽器為測試專用設定檔，只有空白頁',existing.every(t=>t.url==='about:blank'));
  const version=await cdp('Browser.getVersion');
  instrument();
  const {serve}=require(path.join(scripts,'dashboard-center.cjs'));
  server=serve([...roots,run]);
  server.on('request',req=>{
    counters.requests++;if(req.method!=='GET')counters.otherMethods++;
    const route=new URL(req.url,'http://local').pathname.split('/').pop();
    if(route==='data')counters.dataRequests++;
    requestLog.push({at:performance.now(),route});
  });
  if(!server.listening)await new Promise(resolve=>server.once('listening',resolve));
  url=server.url;
  check('站台位址來自伺服器本身',/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}\/$/.test(url||''),url);
  const closed=await phase('closed',async()=>{await tick(windowMs);});
  check('關閉：無任何請求',closed.server.requests===0);
  ({targetId}=await cdp('Target.createTarget',{url:'about:blank'}));
  ({sessionId}=await cdp('Target.attachToTarget',{targetId,flatten:true}));
  for(const domain of ['Page','Runtime','Performance'])await cdp(domain+'.enable',{},sessionId);
  const initial=await phase('initial',async()=>{
    const t0=performance.now(),nav=await cdp('Page.navigate',{url},sessionId);
    check('導航沒有錯誤',!nav.errorText,nav.errorText);
    const deadline=t0+60000;
    let count=0;
    while(performance.now()<deadline&&(count=await evaluate("document.querySelectorAll('article').length"))!==expected)await tick(100);
    const latencyMs=Math.round(performance.now()-t0);
    check('瀏覽器確實向站台取頁與資料',counters.requests>=2&&counters.dataRequests>=1,{requests:counters.requests,data:counters.dataRequests});
    check('頁址與站台一致',await evaluate('location.href')===url);
    check('每個任務各一張卡',count===expected,{count,expected});
    return {latencyMs};
  });
  check('首次載入在 10 秒內完成',initial.latencyMs<10000,initial.latencyMs);
  check('首次載入為前景',await evaluate('document.visibilityState')==='visible');
  const {targetId:other}=await cdp('Target.createTarget',{url:'about:blank',newWindow:false});
  await cdp('Target.activateTarget',{targetId:other});await tick(400);
  check('切到另一分頁後監控頁轉為背景',await evaluate('document.visibilityState')==='hidden');
  const background=await phase('background',async()=>{await tick(windowMs);});
  check('背景：不再刷新',background.server.requests===0,background.server.requests);
  const foreground=await phase('foreground',async()=>{
    const t0=performance.now();
    await cdp('Target.activateTarget',{targetId:targetId});
    await tick(windowMs);
    const first=requestLog.find(r=>r.route==='data'&&r.at>=t0);
    return {resumeMs:first?Math.round(first.at-t0):null};
  });
  check('回到前景後恢復監控頁可見',await evaluate('document.visibilityState')==='visible');
  check('前景：每兩秒增量刷新',foreground.server.dataRequests>=2,foreground.server.dataRequests);
  check('前景：恢復後立即刷新',foreground.resumeMs!=null&&foreground.resumeMs<1500,foreground.resumeMs);
  const third="[...document.querySelectorAll('article')].find(a=>a.querySelector('h2').textContent.includes('第三案')).querySelector('.stat .num').innerText";
  check('第三案初始已完成 0 包',await evaluate(third)==='0');
  const delivery=await phase('new-delivery',async()=>{
    // The test producer writes only its own fixture. The server never writes.
    own=true;save('dispatch.json',{packages:{completed:[{...job,collectedAt:new Date().toISOString(),evidence:['report']}]}});own=false;
    const t0=performance.now(),deadline=t0+20000;
    while(performance.now()<deadline&&await evaluate(third)!=='1')await tick(50);
    return {latencyMs:Math.round(performance.now()-t0)};
  });
  check('新交件在 5 秒內反映到畫面',await evaluate(third)==='1'&&delivery.latencyMs<5000,delivery.latencyMs);
  check('頁面沒有程式例外',exceptions.length===0,exceptions);
  const after={roots:Object.fromEntries(roots.map(r=>[r,manifest(r)])),run:manifest(run),archive:manifest(archive),usage:usageState()};
  const rootChanges=Object.fromEntries(roots.map(r=>[r,changed(before.roots[r],after.roots[r])]));
  const runChanges=changed(before.run,after.run).filter(f=>f!=='dispatch.json');
  check('真實任務目錄逐位不變',Object.values(rootChanges).every(c=>!c.length),rootChanges);
  check('第三案只多了測試自己寫的交件',!runChanges.length,runChanges);
  check('量測留存全程逐位不變',digest(before.archive)===digest(after.archive));
  const empty=dir=>!fs.readdirSync(dir,{recursive:true}).length;
  check('預設留存位置的替身目錄全程保持空白',empty(home)&&empty(user));
  const newEvents=after.usage.events-before.usage.events+after.usage.conflicts-before.usage.conflicts;
  const tokens=['native_usage','service_usage'].reduce((n,k)=>n+(after.usage.totals[k]||0)-(before.usage.totals[k]||0),0);
  const sum=k=>modes.reduce((n,m)=>n+m.side[k],0);
  const zero={
    modelCalls:sum('outgoing')+sum('children')+newEvents,
    supervisorRounds:Object.values(rootChanges).flat().length+runChanges.length+newEvents,
    tokens,
    basis:{outgoingConnections:sum('outgoing'),childProcesses:sum('children'),fileWrites:sum('writes'),newMeasurementEvents:newEvents,changedRootFiles:Object.values(rootChanges).flat().length+runChanges.length,
      usageBefore:before.usage.totals,usageAfter:after.usage.totals,cursorBefore:before.usage.cursor,cursorAfter:after.usage.cursor}};
  check('刷新新增模型呼叫為零',zero.modelCalls===0,zero.modelCalls);
  check('刷新新增監督回合為零',zero.supervisorRounds===0,zero.supervisorRounds);
  check('刷新新增 Token 為零',zero.tokens===0,zero.tokens);
  return {version,zero,usage:after.usage};
}
let outcome,failure;
test().then(r=>{outcome=r;},e=>{failure=e;console.error(e);process.exitCode=1;}).finally(async()=>{
  own=true;
  const formalAfter=listing(formalReal);
  if(recordFile){
    const digests=Object.fromEntries(['dashboard-center.cjs','dashboard.cjs','dashboard.html','dashboard.js','telemetry.cjs','telemetry-store.cjs'].map(f=>[f,sha(fs.readFileSync(path.join(scripts,f)))]));
    digests['tests/dashboard-load.cjs']=sha(fs.readFileSync(__filename));
    const record={ok:!failure,error:failure?String(failure.stack||failure):null,startedAt,finishedAt:new Date().toISOString(),
      command:['node',path.relative(process.cwd(),__filename),...process.argv.slice(2)],cwd:process.cwd(),scripts,digests,
      node:process.version,browser:outcome?.version?{product:outcome.version.product,revision:outcome.version.revision}:null,windowMs,
      inputs:{roots:roots.map(r=>({root:r,files:Object.keys(before.roots[r]).length,digest:digest(before.roots[r])})),archiveSource:source==='-'?null:real(source),
        archiveCopyDigest:digest(before.archive),usage:before.usage,thirdCase:'臨時第三案（測試自建，含重名工作包 WP-WEB-68）'},
      modes,zero:outcome?.zero||null,checks,
      formalArea:{path:formalReal,before:formalBefore,after:formalAfter,unchanged:JSON.stringify(formalBefore)===JSON.stringify(formalAfter),
        note:'只比對檔名、大小與時間；測試期間程式碼看到的預設位置已改指向空白替身目錄。'}};
    fs.mkdirSync(path.dirname(path.resolve(recordFile)),{recursive:true});
    fs.writeFileSync(recordFile,JSON.stringify(record,null,2)+'\n');
  }
  server?.closeAllConnections?.();server?.close();socket?.close();browser.kill('SIGTERM');
  browser.once('exit',()=>fs.rmSync(tmp,{recursive:true,force:true,maxRetries:3}));
});
