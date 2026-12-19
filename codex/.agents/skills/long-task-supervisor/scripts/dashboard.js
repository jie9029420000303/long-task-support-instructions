'use strict';
const $=id=>document.getElementById(id),panel=$('panel'),data=Object.create(null);
let keys=[],titles={},desc={},issues=[],jobs=[],versions={},maxBar=1;
const code=k=>k==='全部'?k:k.slice(1,6);
const tone=k=>'project'+(keys.indexOf(k)%2?' alt':'');
const known=v=>v.filter(n=>n!=null).length;
const caption=v=>'已核 '+known(v)+' / '+v.length+' 條';
const points=v=>known(v)===v.length?sum(v):null;
const stage=(value,only)=>value==null?'未計入試算':only&&value===20?'開始整理':only&&value===40?'原件備齊':only&&value===100?'正式採認':stages[value];
const esc=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const paths={copy:'M9 9h11v12H9z M15 6V3H4v12h2',arrow:'M4 12h16m-6-6 6 6-6 6',close:'M5 5l14 14M5 19 19 5',box:'M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v5H3zM14 15h7v5h-7z',branch:'M5 4v12a4 4 0 1 0 4 4M5 13c0-5 13-1 13-7 M15 3h6v4h-6z',list:'M8 5h13M8 12h13M8 19h13M3 5h.1M3 12h.1M3 19h.1',wait:'M12 3a9 9 0 1 1-.01 0 M12 7v5l4 2'};
const icon=k=>'<svg class="icon" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[k]+'"/></svg>';
$('close').innerHTML=icon('close');$('close').onclick=()=>panel.close();
// Unknown values stay a quiet label without a denominator, so a narrow stat never wraps.
const unknown='<span class="unknown">待核實</span>';
const total=(p,k)=>p.lanes.some(l=>l.missing)?unknown:p.lanes.reduce((n,l)=>n+(k==='done'?l.done:l[k].length),0);
// chosen keeps the user's own filter, so a task that is briefly unreadable comes back selected.
let tab=0,scope='全部',chosen='全部',timer;
const pill=(t,s)=>'<span class="pill '+t+'">'+s+'</span>';
// Colour follows the status word itself, so a paused lane that still has registered packages reads as paused.
const statusPill=s=>pill(s==='監看異常'?'danger':s==='有在途登記'||s==='已完成'||s==='已結案'?'ok':'wait',s);
// A card whose badge is one of those status words takes that word's colour, so one word reads the same everywhere.
const badge=x=>x.tone==='status'?statusPill(x.badge):pill(x.tone,x.badge);
const titlesNav=['全案總覽','執行線','條文追蹤','工作包'];
const seen=p=>Object.entries(p.states).filter(([,v])=>v==='PASS').length;
const link=(key,t,txt)=>'<button class="arrow" data-go="'+t+'" data-key="'+key+'">'+txt+icon('arrow')+'</button>';
function card(k){
 const p=data[k],d=desc[k],n=Object.keys(p.states).length;
 const values=p.series;
 const bars=values.map((v,i)=>{
 const label=p.hours[i]+' 時 · '+v+' 包'+(p.lanes.some(l=>l.unknownHistory)?'（紀錄不全）':'');
 return '<button class="bar" style="--idx:'+i+'" data-val="'+label+'" aria-label="'+label+'"><i style="height:'+v/maxBar*100+'%"></i></button>'}).join('');
 const stat=(txt,val,c='')=>'<div class="stat"><small>'+txt+'</small><div class="num '+c+'">'+val+'</div></div>';
 const hint=Object.keys(p.candidates).length+' 條有候選 · '+p.tests.filter(t=>t[3]==='pending').length+' 條代測已接手 · '+p.tests.filter(t=>t[3]==='sent').length+' 條待接手';
 // Three places on the axis (the middle one is placed by CSS); an hour already named at an end is not named again.
 const first=p.hours[0],mid=p.hours[Math.floor(p.hours.length/2)],last=p.hours.at(-1);
 const axis=[first,mid!==first&&mid!==last?mid:null,last!==first?last:null].map(t=>'<span>'+(t?t+':00':'')+'</span>').join('');
 return '<article class="'+tone(k)+'"><div class="between"><h2 class="row"><span class="tag">'+code(k)+'</span>'+data[k].title+'</h2>'+statusPill(d[0])+'</div>'+metrics(k)+'<div class="stats">'+stat('已完成工作包',total(p,'done'),'tint')+stat('登記在途',total(p,'active'))+stat('受阻工作包',total(p,'blocked'))+stat('整案通過',p.historyKnown?seen(p)+'<span> / '+n+'</span>':unknown)+'</div>'+resource(k)+'<div class="between charthead"><small>每小時新增在途包</small><div class="seek"><span class="hint">點選看數量</span><button data-play>▷ 回放</button></div></div><div class="chart">'+bars+'</div><div class="axis">'+axis+'</div><div class="flow">'+icon('wait')+'<strong>'+d[1]+'</strong></div><p class="note">'+d[2]+'</p><div class="between after"><span class="sub">'+hint+'</span>'+link(k,2,'看逐條計分')+'</div></article>';
}
function filters(){
 return '<div class="filters" aria-label="篩選專案">'+['全部',...keys].map(k=>'<button data-scope="'+k+'" aria-pressed="'+(scope===k)+'">'+(k==='全部'?k:titles[k])+'</button>').join('')+'</div>';
}
const copyBtn=i=>'<button class="cp" data-copy="'+i+'" aria-label="複製排查提示詞：'+issues[i].title+'">'+icon('copy')+'複製提示詞</button>';
function issue(x,i){
 return '<div class="issue '+x.p+'"><span class="tag">'+code(x.p)+'</span><div class="desc"><h3>'+x.title+'</h3><p class="sub">'+x.code+'　'+x.short+'</p></div><div class="mark">'+badge(x)+'</div><div class="tools"><button data-detail="'+i+'" aria-label="查看歷程：'+x.title+'">看歷程</button>'+copyBtn(i)+'</div></div>';
}
function lanes(k){
 const p=data[k];

 return '<section class="'+tone(k)+'"><div class="title between"><h2>'+titles[k]+'</h2>'+link(k,2,'條文追蹤')+'</div><div class="box">'+p.lanes.map(l=>{
 const ids=l.active.map(x=>x[0]),head=statusPill(l.alert?'監看異常':l.state);
 const end=Date.parse(data.time.replaceAll('/','-').replace(' ','T')+'+08:00');
 const blocked=l.waiting.map(w=>'<p>'+esc(w.line)+' · '+esc(w.entry[0])+' · '+(w.since?'已等 '+Math.max(0,Math.floor((end-Date.parse(w.since))/60000))+' 分鐘':'等待起點待核實')+'</p>').join('');
 return '<div class="lane"><div><strong class="tint">'+esc(l.name)+'</strong><small class="ts">'+l.at+'</small></div><div>'+(l.missing?'派工紀錄待核實':'已完成 <b>'+l.done+'</b>　受阻 <b>'+l.blocked.length+'</b>　登記在途 <b>'+ids.length+'</b>')+'<small>'+[l.parent,l.watch].filter(Boolean).join(' · ')+'</small></div><div><div>'+esc(ids.join('、')||l.state)+'</div><p class="more">'+esc(l.activity)+'</p>'+(blocked?'<details class="more"><summary>受阻工作包明細</summary>'+blocked+'</details>':'')+(l.alert?'<p class="more">'+l.alert+' 起監看異常，需核對執行狀態。</p>':'')+'</div>'+head+'</div>'}).join('')+'</div></section>';
}

function trace(k){
 const p=data[k],rows=[];
 for(const s of p.segs)for(const id of s.ids){
 const log=[],cur=p.tests.find(x=>x[0]===id&&x[4]),fails=p.issues.filter(x=>x.title==="條文 "+id+" 退回紀錄");
 if(p.candidates[id])log.push('已登記候選 '+p.candidates[id]);
 if(cur)log.push(cur[3]==='sent'?'已送代測，待接手':cur[3]==='failed'?'當版代測失敗':cur[3]==='通過'?'代測通過':'已接手，等代測結果');
 if(p.received.some(x=>x[2].includes(id)))log.push('證據已分段採認');
 else if(p.received.some(x=>x[3].includes(id)))log.push('已交部分證據，仍有待辦');
 if(fails.length)log.push(fails[0].badge);
 for (const l of p.lanes) for(const [pack,ids] of l.active)if(ids.includes(id))log.push(esc(pack)+' 登記在途');
 const [n,label,why,next]=p.scores[id];
 const state=p.states[id]==='PENDING'?'待驗':p.states[id];
 rows.push('<tr><th scope="row">'+esc(id)+'</th><td><b>'+esc(label)+'</b><br><small>'+esc(s.id)+' · '+esc(s.name)+'<br>負責線 '+esc(s.owner)+'　前置 '+esc(s.deps.join('、')||'無')+'</small></td><td class="value"><span class="weight">'+(n==null?'待核實':n+'%')+'</span>'+(n==null?'<br>':'<progress max="100" value="'+n+'" aria-label="'+k+' '+id+' 交付進度"></progress>')+'<small>'+stage(n,p.scores[id][5])+'</small><button class="arrow" data-score="'+id+'" data-project="'+k+'" aria-label="'+id+' 看依據">看依據 '+icon('arrow')+'</button></td><td>'+esc(why)+'<div class="more">下一步　'+esc(next)+'</div><div class="more">整案'+state+(log.length?' · '+log.join(' · '):'')+'</div></td></tr>');
 }
 const v=valuesFor(k);
 return '<section class="trace '+tone(k)+'"><div class="title between"><h2>'+titles[k]+' <small>'+rows.length+' 條</small></h2>'+link(k,1,'看執行線')+'</div><div class="scoring">'+meter(points(v),v.length*100,'整體交付進度',caption(v),'primary')+'<button data-method>查看計分方式</button></div><div tabindex="0" role="region" aria-label="'+k+' 驗收條文" class="box scroll"><table><thead><tr><th scope="col">條文</th><th scope="col">項目與執行線</th><th scope="col">交付進度</th><th scope="col">依據與下一步</th></tr></thead><tbody>'+rows.join('')+'</tbody></table></div></section>';
}

const span=ms=>ms<1e4?(ms/1e3).toFixed(1)+' 秒':ms<6e4?Math.round(ms/1e3)+' 秒':ms<36e5?Math.round(ms/6e4)+' 分鐘':(ms/36e5).toFixed(1)+' 小時';
const fmt=n=>n==null?'待核實':Number(n).toLocaleString('en-US'),people=n=>n==null?'待核實':fmt(n)+' 位',compact=n=>n==null?'待核實':n<1e8?fmt(n):(n/1e8).toFixed(2)+' 億';
const names={inFlight:'登記在途',ready:'就緒待派',blocked:'受阻待接續',returned:'待收件',completed:'已完成'};
const byId=id=>jobs.filter(x=>x.k===id);
const stages={0:'未見開工成果',20:'開發或準備中',40:'開發完成',60:'測試與審碼通過',70:'等待整合部署',90:'整合測試通過',100:'正式驗收通過'};
const selected=k=>k==='全部'?keys:[k];
const valuesFor=k=>selected(k).flatMap(key=>Object.values(data[key].scores).map(a=>a[0]));
const sum=xs=>xs.reduce((s,x)=>s+x,0);
const percent=(a,b)=>a!=null&&b?(a*100/b).toFixed(1)+'%':'待核實';
function meter(a,b,label,caption,cls){
 const bar=a==null||!b?'':'<progress aria-label="'+label+' '+caption+'" value="'+a+'" max="'+b+'"></progress>';
 return '<div class="meter '+cls+'"><div class="between"><span>'+label+'<small>'+caption+'</small></span><b>'+percent(a,b)+'</b></div>'+bar+'</div>';
}
function metrics(k){
 const v=valuesFor(k),n=v.length,x=selected(k).flatMap(key=>data[key].jobs),done=x.filter(y=>y.cat==='completed').length,pass=sum(selected(k).map(key=>seen(data[key]))),formal=sum(selected(k).filter(key=>data[key].historyKnown).map(key=>Object.keys(data[key].scores).length));
 return '<div class="meters">'+meter(points(v),100*n,'整體交付進度',caption(v),'primary')+meter(selected(k).some(key=>data[key].lanes.some(l=>l.missing))?null:done,x.length,'工作包完成率',done+' / '+x.length+' 包','second')+meter(formal===n?pass:null,n,'正式驗收通過率',formal===n?pass+' / '+n+' 條':'已核 '+formal+' / '+n+' 條','second')+'</div>';
}
function lead(){
 return '<div class="allmeter box">'+metrics('全部')+'<div class="links"><button data-method>查看計分方式</button><button data-go="3" data-key="全部" data-kind="future">接下來的工作 '+icon('arrow')+'</button></div></div>';
}
function method(){
 const formula=k=>{
 const v=valuesFor(k),unknown=v.length-known(v);
 const terms=Object.keys(stages).map(n=>[v.filter(m=>m===+n).length,n]).filter(([count])=>count).map(([count,n])=>count+' × '+n);
 if(unknown)terms.push('待核實 '+unknown+' 條（未計入）');
 return '<div class="math"><div class="between"><strong>'+(k==='全部'?'全案合計':titles[k])+'</strong><b>'+percent(points(v),v.length*100)+'</b></div><div class="sub">'+terms.join(' ＋ ')+'</div><div>'+caption(v)+'</div></div>'};
 const unknownRow=keys.some(k=>valuesFor(k).includes(null))?'<div class="strip"><span><b>—</b> 待核實（未計入）</span>'+keys.map(k=>'<span>'+valuesFor(k).filter(x=>x==null).length+'</span>').join('')+'</div>':'';
 openPanel('整體交付進度','<h2>每條只計一次</h2><p>各案按全部有效條文等權平均，每條只採當版有證據的最高有效階段。有條文待核實時，另列待核實條數，全案百分比等資料齊全後才計算。</p>'+[...keys,'全部'].map(formula).join('')+'<h3>各階段條文數</h3><div id="distribution" style="--projects:'+keys.length+'"><div class="strip"><small>階段分數</small>'+keys.map(k=>'<small>'+code(k)+'</small>').join('')+'</div>'+Object.entries(stages).map(([n,title])=>'<div class="strip"><span><b>'+n+'%</b> '+title+'</span>'+keys.map(k=>'<span>'+valuesFor(k).filter(x=>x===+n).length+'</span>').join('')+'</div>').join('')+unknownRow+'</div><h3>試算如何判讀</h3><p>一般條文按上表判讀。純證據條文未見成果計 0，開始整理計 20，原件備齊計 40，正式採認計 100，不計審碼、整合或部署階段。正式採認依有效裁決，工作包完成及分段送審另列。試算不參與放行。</p>');
}
function showScore(k,id){
 const p=data[k],[n,label,why,next,refs]=p.scores[id],ver=p.candidates[id],seg=p.segs.find(s=>s.ids.includes(id));
 const log=p.tests.filter(x=>x[0]===id).map(x=>x[2]+'　'+x[1]+'　'+(x[3]==='sent'?'已送代測待接手':x[3]==='pending'?'已接手待測':x[3]==='failed'?'代測失敗':x[3]));
 const items=refs.map(ref=>{
 const a=byId(k).find(x=>x.id===ref);
 return '<div class="proof">'+esc(ref)+(a?'<small>'+esc(a.lane)+' · '+names[a.cat]+'</small>':'<small>任務紀錄</small>')+'</div>'}).join('');
 openPanel(titles[k]+'　／　'+id,'<div class="'+tone(k)+'"><h2>'+label+'</h2>'+meter(n,100,stage(n,p.scores[id][5]),'','primary')+'<h3>計分依據</h3><p>'+esc(why)+'</p><div class="notice"><b>下一步</b><br>'+esc(next)+'</div><h3>交付紀錄</h3><p>'+esc(seg.name)+' · '+esc(seg.owner)+' 線<br>正式驗收 '+(p.states[id]==='PENDING'?'待驗':p.states[id])+(ver?'<br>當版候選 <code>'+ver+'</code>':'')+'</p>'+items+(log.length?'<h3>共用環境代測</h3><p>'+log.map(esc).join('<br>')+'</p>':'')+'<p class="sub more">依 '+data.time+' 的派工、工作包證據及交接紀錄判讀。</p></div>');
}
function resource(k){
 const p=data[k],measured=p.jobs.filter(x=>x.actual);
 return '<div class="resource"><span class="sub">可核對 Token <b>'+compact(p.totals.native_usage)+'</b><br>含快取輸入 · '+measured.length+' 包可核對'+(p.gaps?.native_usage?'<br>缺漏 '+fmt(p.gaps.native_usage)+' 筆未計入':'')+(p.transcripts?'<br>缺 '+fmt(p.transcripts.missing)+' 個對話的紀錄檔，合計不完整'+(p.transcripts.registered?'（'+fmt(p.transcripts.registered)+' 個已登記原因）':''):'')+'<br>共用或未歸屬 '+compact(p.common.native_usage)+'<br>服務端另計 '+compact(p.totals.service_usage)+(p.gaps?.service_usage?'（缺漏 '+fmt(p.gaps.service_usage)+' 筆）':'')+'</span><span class="sub">累計子代理 <b>'+fmt(p.agents)+'</b><br>回合進行中 '+people(p.jobs.some(x=>x.active!=null)?sum(p.jobs.map(x=>x.active)):null)+'</span>'+link(k,3,'逐包用量')+'</div>';
}
let playback=null;
function stopPlayback(){
 clearInterval(playback);playback=null;
 for(const c of document.querySelectorAll('.playing')){c.classList.remove('playing');c.querySelector('.hint').textContent='點選看數量';c.querySelector('[data-play]').textContent='▷ 回放'}
}
function play(b){
 const card=b.closest('article'),was=card.classList.contains('playing');stopPlayback();if(was)return;
 card.classList.add('playing');b.textContent='Ⅱ 停止';const bars=[...card.querySelectorAll('.bar')];let n=0;
 function showHour(){if(n===bars.length){stopPlayback();return}
 bars.forEach((z,i)=>{z.classList.toggle('played',i<=n);z.classList.toggle('current',i===n)});readBar(bars[n++])}
 showHour();playback=setInterval(showHour,620)
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopPlayback()});
const med=a=>{if(!a.length)return null;const sorted=a.slice().sort((a,b)=>a-b),i=Math.floor(a.length/2);return a.length%2?sorted[i]:(sorted[i-1]+sorted[i])/2};
const refs=new Map();
function reference(x){
 if(refs.has(x))return refs.get(x);
 const same=jobs.filter(y=>y.k===x.k&&y.lane===x.lane&&y.cat==='completed'&&y.actual);
 const aligned=same.filter(y=>y.crit.some(id=>x.crit.includes(id)));
 const list=aligned.length?aligned:same;
 const ref={size:list.length,desc:aligned.length?'同線且有共同條文':'同一執行線',tokens:med(list.map(z=>z.actual[0])),output:med(list.map(z=>z.actual[1])),agents:med(list.map(z=>z.count).filter(positive=>positive!=null))};
 refs.set(x,ref);return ref;
}
let kind='open',term='',laneFilter='*',page=0,sortedBy='default';
// A closed task has no next work: packages its last snapshot still lists are not shown as coming up.
const future=x=>['ready','blocked'].includes(x.cat)&&data[x.k]?.ended!=='accepted';
const categories={open:'未完成',inFlight:'登記在途',future:'接下來',ready:'就緒待派',completed:'已完成',all:'全部'};
const matches=(x,k)=>k==='all'||k==='open'&&x.cat!=='completed'||k==='future'&&future(x)||x.cat===k;
const counts=()=>jobs.filter(x=>scope==='全部'||scope===x.k);
const jobState=x=>x.cat==='inFlight'&&x.ended&&!x.active?pill('wait','已交待收'):pill(({inFlight:'ok',blocked:'wait',ready:'check'})[x.cat]||'',names[x.cat]);
const amt=x=>x.actual?fmt(x.actual[0]):x.status==='main'?'主線處理':x.status==='shared'?'跨包共用':x.status==='missing'?'未能核對':'未登記實耗';
// Skipped receipts stay visible as a count; a missing value is never shown as zero.
const gapNote=x=>x.gaps?.native_usage?'<small>缺漏 '+fmt(x.gaps.native_usage)+' 筆</small>':'';
const agent=x=>x.status==='main'?'主線':x.count?(x.status==='missing'?'至少 ':'')+x.count+' 位':x.status==='missing'?'未能核對':'未綁定';
function work(){
 const xs=counts(),futureList=xs.filter(future);
 return '<div class="between"><h2>工作包與用量</h2>'+filters()+'</div><div class="pstats">'+Object.entries(categories).map(([k,label])=>'<button data-kind="'+k+'" aria-pressed="'+(k===kind)+'">'+label+'<b>'+xs.filter(x=>matches(x,k)).length+'</b></button>').join('')+'</div><div class="notice">接下來有 '+futureList.filter(x=>x.cat==='ready').length+' 包已就緒，'+futureList.filter(x=>x.cat==='blocked').length+' 包尚受阻。未來用量與人數採同線已完成包的中位數作參考，未排定啟動順序。<br><small>總 Token 含快取輸入和輸出。「參考」為整包歷史中位數，預估輸出另列。各包可開啟「明細」查看依據。</small></div><div class="toolbar"><input type="search" id="query" aria-label="搜尋工作包或條文" placeholder="搜尋工作包、條文或執行線" value="'+esc(term)+'"><select id="laneSel" aria-label="篩選執行線"><option value="*">所有執行線</option>'+[...new Set(xs.map(x=>titles[x.k]+' · '+x.lane))].map(l=>'<option '+(laneFilter===l?'selected':'')+'>'+l+'</option>').join('')+'</select><select id="sort" aria-label="工作包排序">'+[['default','按派工狀態'],['usage','總 Token 由高到低'],['agents','子代理由多到少'],['recent','最近開始優先']].map(([id,label])=>'<option value="'+id+'" '+(id===sortedBy?'selected':'')+'>'+label+'</option>').join('')+'</select><span class="sub" id="hit" role="status"></span></div><div id="jobTable"></div>'
}
function updateJobs(){
 const xs=counts().filter(x=>matches(x,kind)&&(laneFilter==='*'||titles[x.k]+' · '+x.lane===laneFilter)&&[titles[x.k],x.lane,x.id,...x.crit].join(' ').toLowerCase().includes(term.trim().toLowerCase()));
 const seq=Object.keys(names);
 xs.sort((x,y)=>sortedBy==='usage'?(y.actual?.[0]??-1)-(x.actual?.[0]??-1):sortedBy==='agents'?y.count-x.count:sortedBy==='recent'?(y.start||'').localeCompare(x.start||''):seq.indexOf(x.cat)-seq.indexOf(y.cat)||(y.start||'').localeCompare(x.start||''));
 const size=24,n=Math.ceil(xs.length/size);page=Math.min(page,Math.max(0,n-1));const chunk=xs.slice(page*size,(page+1)*size);
 $('hit').textContent=xs.length+' 個工作包';
 const pager='<div class="between pager"><button data-step="-1" '+(!page?'disabled':'')+'>上一頁</button><span class="sub">第 '+(page+1)+' / '+n+' 頁</span><button data-step="1" '+(page+1>=n?'disabled':'')+'>下一頁</button></div>';
 $('jobTable').innerHTML=xs.length?'<div class="box scroll package" tabindex="0" role="region" aria-label="工作包用量"><table><thead><tr><th scope="col">工作包 / 執行線</th><th scope="col">派工狀態</th><th scope="col">子代理</th><th scope="col">總 Token</th><th scope="col">輸出 Token</th><th scope="col">查核</th></tr></thead><tbody>'+chunk.map(x=>{
 const f=future(x),ref=reference(x),ratio=x.actual&&x.plan?x.actual[1]/x.plan:null;
 return '<tr class="'+tone(x.k)+'"><th scope="row">'+esc(x.id)+'<small>'+titles[x.k]+' · '+x.lane+'</small></th><td>'+jobState(x)+'<small>'+esc(x.crit.join('、')||'未列條文')+'</small></td><td data-title="子代理">'+agent(x)+(f&&ref.size?'<small>參考 '+fmt(ref.agents)+' 位</small>':'')+'</td><td class="numeric" data-title="總 Token">'+amt(x)+gapNote(x)+(f&&ref.size?'<small>參考 '+fmt(Math.round(ref.tokens))+'</small>':'')+'</td><td class="numeric" data-title="輸出 Token">'+(x.actual?fmt(x.actual[1]):'—')+(x.plan!=null?'<small>預估 '+fmt(x.plan)+'</small>':(f||x.cat==='inFlight')&&ref.size?'<small>參考 '+fmt(Math.round(ref.output))+'</small>':'')+(ratio!==null?'<progress class="tiny" aria-label="輸出與估量的比例" max="'+Math.max(1,ratio)+'" value="'+ratio+'"></progress><small>'+(ratio*100).toFixed(0)+'% 估量</small>':'')+'</td><td><button data-job="'+jobs.indexOf(x)+'" aria-label="查看 '+esc(x.id)+' 用量明細">明細</button></td></tr>'}).join('')+'</tbody></table></div>'+(n>1?pager:''):'<div class="box pad">'+(kind==='ready'?'此範圍沒有就緒待派包。選「接下來」可查看尚受阻的包。':'沒有符合條件的工作包。')+'</div>';
}
function jobInfo(x){
 const r=reference(x),a=x.actual;
 const line=(k,v)=>'<div class="kv"><span>'+k+'</span><strong class="break">'+esc(v)+'</strong></div>';
 const status=x.status==='main'?'主線自行處理，無法拆分主線的混合用量。':x.status==='partial'?'部分用量回執缺輸入、輸出或總量，缺漏筆數另列，未計入合計。':x.status==='shared'?'此代理對應多個工作包。保留人數，不重複加總或猜分用量。':x.status==='missing'?'無法完整對應子代理紀錄，缺漏部分未計入用量。':'只納入可單獨歸屬的回執，共用回合不分攤。';
 openPanel(titles[x.k]+' ／ '+x.lane+' 線','<div class="'+tone(x.k)+' break"><h2>'+esc(x.id)+'</h2>'+jobState(x)+'<div class="summary">'+line('驗收條文',x.crit.join('、')||'未登記')+line('已列前置條件',x.deps.join('、')||'未列')+line('首次登記在途',x.start||'未見紀錄')+line('子代理（已核對）',agent(x))+(x.cat==='inFlight'?line('回合進行中 / 已交回合結果',x.active==null&&x.ended==null?'待核實':fmt(x.active)+' / '+fmt(x.ended)+' 位'):'')+'</div><h3>實際 Token</h3>'+line('輸入（含快取）',a?fmt(a[0]-a[1]):'—')+line('其中快取輸入',a?fmt(a[2]):'—')+line('輸出',a?fmt(a[1]):'—')+line('輸入與輸出合計',amt(x))+(x.gaps?line('缺漏用量回執（未計入）','原生 '+fmt(x.gaps.native_usage)+' 筆 ／ 服務端 '+fmt(x.gaps.service_usage)+' 筆'):'')+line('服務端輸入／其中快取／輸出（另計）',x.service?[x.service[0]-x.service[1],x.service[2],x.service[1]].map(fmt).join(' ／ '):'待核實')+line('派工預估輸出',x.plan!=null?fmt(x.plan):'無登記值')+'<p class="info">'+status+'</p>'+(future(x)?'<div class="notice">目前為'+esc(({dependency:'等待前置工作',external:'等待外部結果',blocked:'受阻'})[x.kind]||names[x.cat])+'。下方為整包參考，不代表剩餘需求或預約額度。</div>':'')+'<h3>同類工作包參考</h3>'+(r.size?'<p>'+r.desc+'，取 '+r.size+' 個有實耗紀錄的已完成包，分別計算中位數。</p>'+line('總 Token 中位數',fmt(r.tokens))+line('輸出 Token 中位數',fmt(r.output))+line('子代理中位數',fmt(r.agents)+' 位'):'<p>目前沒有可比較樣本。</p>')+'</div>');
}
document.addEventListener('click',e=>{
 const b=e.target.closest('button');if(!b)return;
 const d=b.dataset;
 if('job' in d)jobInfo(jobs[+d.job]);
 if('play' in d)play(b);
 if('kind' in d&&!('go' in d)){kind=d.kind;page=0;render()}
 if('step' in d){page+=+d.step;updateJobs();$('jobTable').scrollIntoView({block:'start'})}
});
document.addEventListener('input',e=>{if(e.target.id==='query'){term=e.target.value;page=0;updateJobs()}});
document.addEventListener('change',e=>{
 if(e.target.id==='laneSel')laneFilter=e.target.value;
 else if(e.target.id==='sort')sortedBy=e.target.value;else return;
 page=0;updateJobs()
});
function render(refresh=false){
 stopPlayback();
 if(!refresh)$('nav').innerHTML=titlesNav.map((x,i)=>'<button data-tab="'+i+'" aria-pressed="'+(i===tab)+'">'+icon(['box','branch','list','box'][i])+x+'</button>').join('');
 const ks=keys.filter(k=>scope==='全部'||scope===k);
 $('counts').textContent=keys.length+' 個專案　·　'+keys.reduce((n,k)=>n+data[k].lanes.length,0)+' 條執行線';
 const markup='<div class="appear">'+(tab===3?work():tab===0?lead()+'<div class="grid">'+keys.map(card).join('')+'</div><section><div class="between title"><div><h2>阻塞與反覆退回</h2><p class="sub">複製提示詞，貼到新對話即可獨立排查。</p></div>'+filters()+'</div><p class="sub">'+ks.map(k=>{
 const r=data[k].review;
 return code(k)+' · '+(r.known?r.rounds+' 輪退回 · '+(r.durationMs!=null?'重工 '+span(r.durationMs)+'（重疊只算一次）':r.rounds?'重工耗時待核實':'未見重工'):'退回紀錄待核實')
 }).join('　')+'</p><div class="box">'+issues.map((x,i)=>ks.includes(x.p)?issue(x,i):'').join('')+'</div></section>':'<div class="between"><div class="sub">'+(tab===1?'列出各線派工快照時間。登記在途不保證此刻仍在執行。':'每條以當版證據計分。點「看依據」可查工作包和下一步。')+'</div>'+filters()+'</div>'+ks.map(tab===1?lanes:trace).join(''))+'</div>';
 if(!refresh)$('view').innerHTML=markup;
 else{
  const next=document.createElement('template');next.innerHTML=markup;
  sync($('view').firstElementChild,next.content.firstElementChild);
 }
 if(tab===3)updateJobs();
}
function promptFor(i){
 const x=issues[i];
 return ['請獨立排查「'+titles[x.p]+'｜'+x.title+'」（'+x.code+'）。請用繁體中文回答。',
 '版本：'+([...new Set(Object.values(data[x.p].candidates))].join('、')||'待核實'),
 '這是 '+data.time+'（台北）的歷史快照。第一步先讀最新任務紀錄、現有授權與專案規則，確認問題是否仍存在，若已解決，回報證據並停止，避免跟原執行線重工。',
 '現象：'+x.short,'歷程（台北時間）',...x.log.map(e=>'- '+e.join('　')),
 '快照中的下一步：'+x.next,'任務目錄：'+data[x.p].root,'查核線索（相對於任務目錄）：'+x.src,
 '排查重點：'+x.ask,
 '先唯讀查證，不修改程式、技能、任務紀錄或正式環境，不重啟監看、不派工、不代為傳訊。不要輸出金鑰、個資或憑證。請分開列出已確認事實及推測，附證據路徑與版本、建議處理步驟、驗收方式及需我決定的事項。'].join('\n');
}
function openPanel(title,html){
 $('dt').textContent=title;$('detail').innerHTML=html;
 if(!panel.open)panel.showModal();panel.scrollTop=0;
}
function show(i){
 const x=issues[i];openPanel(titles[x.p]+'　／　'+x.code,'<div class="'+tone(x.p)+'"><h2>'+x.title+'</h2>'+badge(x)+'<h3>處理歷程</h3><ol class="hist">'+x.log.map(e=>'<li><span class="ts">'+esc(e[0])+'</span>'+esc(e[1])+'</li>').join('')+'</ol><div class="notice">'+x.next+'</div><h3>新對話排查提示詞</h3><p class="sub">包含本機證據位置。貼入新對話後先查現況，後續操作由你決定。</p>'+copyBtn(i)+'<p id="feedback" role="status"></p><textarea id="prompt" aria-label="可手動複製的提示詞" readonly></textarea></div>');
 $('prompt').value=promptFor(i);
}
function toast(txt){
 clearTimeout(timer);$('toast').textContent=txt;timer=setTimeout(()=>$('toast').textContent='',3400)
}
async function copy(i){
 const txt=promptFor(i),title=issues[i].title;
 try{await navigator.clipboard.writeText(txt)}
 catch{
  if(!panel.open)show(i);
  const a=$('prompt');a.focus();a.select();
  $('feedback').textContent='瀏覽器未允許自動複製。已選取全文，請按 ⌘C 或 Ctrl+C。';return;
 }
 const msg='已複製「'+title+'」，可貼到新對話。';
 if(panel.open&&$('feedback'))$('feedback').textContent=msg;else toast(msg)
}
$('how').onclick=()=>openPanel('資料說明','<h2>本機唯讀監控</h2><p>前景增量讀取，背景停止更新。明細及回放保留開啟時的資料，關閉後恢復更新。操作不會派工。</p><h3>工作包與驗收</h3><p>完成、在途與受阻按執行線與工作包計算，含測試與重作。整體交付按條文等權試算。正式通過只計有效監督裁決。</p><h3>工作包與子代理</h3><p>完成率以所有已登記包為分母。子代理按可對應的對話去重。登記在途不保證仍在執行。</p><h3>Token 口徑</h3><p>以原生用量回執的輸入加輸出計算，快取和推理不重複加總。服務端另列。共用或缺值不猜分。找不到紀錄檔的對話沒有計入，合計會標明不完整。參考值取同線已完成包的中位數，有共同條文者優先。</p><h3>圖表怎麼看</h3><p>每根柱代表該小時首次登記在途的包數。同線同包僅計一次。各案共用縱軸。首尾為部分小時，空白不能推斷停工。</p><h3>本機依據</h3>'+keys.map(k=>'<p>'+titles[k]+'<br><code>'+esc(data[k].root)+'</code></p>').join('')+'<p>依據各線派工、交接、有效裁決、監看和用量回執。原始名冊、憑證與自由填寫的原因不提供給瀏覽器。</p>');
document.addEventListener('click',e=>{
 const b=e.target.closest('button');if(!b)return;
 const d=b.dataset;
 if('method' in d)method();else if('score' in d)showScore(d.project,d.score);else if('detail' in d)show(+d.detail);
 else if('copy' in d)copy(+d.copy);
 else if('val' in d)readBar(b);
 else if('tab' in d||'go' in d||'scope' in d){
  const filter='scope' in d;
  if(filter)scope=d.scope;else{tab=Number(d.tab??d.go);scope=d.key||'全部'}
  chosen=scope;
  if(!filter){term='';kind=d.kind||'open';sortedBy='default'}
  laneFilter='*';page=0;
  render();
  if(!filter)window.scrollTo(0,0);
  if(e.detail===0)document.querySelector(filter?'[data-scope][aria-pressed=true]':'[data-tab][aria-pressed=true]').focus({preventScroll:true});
 }
});
function readBar(b){b.closest('article').querySelector('.hint').textContent=b.dataset.val}
for(const evt of ['pointerover','focusin'])$('view').addEventListener(evt,e=>{const b=e.target.closest('.bar');if(b)readBar(b)});
// Keep the current focus, open disclosures, and scroll positions on live updates.
// Package rows have their own renderer below the persistent search controls.
function sync(node,next){
 if(node.isEqualNode(next)||node.id==='jobTable')return;
 if(node.nodeName!==next.nodeName){node.replaceWith(next.cloneNode(true));return}
 if(node.nodeType===Node.TEXT_NODE){node.nodeValue=next.nodeValue;return}
 for(const a of [...node.attributes])if(a.name!=='open'&&!next.hasAttribute(a.name))node.removeAttribute(a.name);
 for(const a of next.attributes)if(node.getAttribute(a.name)!==a.value)node.setAttribute(a.name,a.value);
 for(const [i,n] of [...next.childNodes].entries()){
  if(!node.childNodes[i])node.append(n.cloneNode(true));else sync(node.childNodes[i],n);
 }
 while(node.childNodes.length>next.childNodes.length)node.lastChild.remove();
}
let refreshTimer,controller,loaded=false;
// The warnings line is a live region. Rewrite it only when its words change, so a
// screen reader is not interrupted by the same notice on every refresh.
const warn=t=>{if($('warnings').textContent!==t)$('warnings').textContent=t};
async function refresh(){
 clearTimeout(refreshTimer);
 if(document.hidden||controller)return;
 try{
  if(panel.open||playback)return;
  controller=new AbortController();
  const response=await fetch('data?'+new URLSearchParams(versions),{cache:'no-store',signal:controller.signal,priority:loaded?'low':'auto'});
  if(!response.ok)throw Error();
  const payload=await response.json();
  if(document.hidden||panel.open||playback)return;
  const changed=Object.keys(payload.updated),next=Object.keys(payload.versions);
  warn(payload.warnings.join(' · ')||(!next.length?'尚無登記任務。':''));
  if(!loaded||changed.length||next.join()!==keys.join()){
   keys=next;
   scope=keys.includes(chosen)?chosen:'全部';
   for(const k of Object.keys(versions))if(!keys.includes(k))delete data[k];
   Object.assign(data,payload.updated);
   data.time=payload.time;
   $('time').textContent=data.time;
   titles=Object.fromEntries(keys.map(k=>[k,code(k)+' · '+data[k].title]));
   desc=Object.fromEntries(keys.map(k=>[k,data[k].desc]));
   maxBar=keys.reduce((max,k)=>data[k].series.reduce((m,n)=>Math.max(m,n),max),1);
   issues=keys.flatMap(k=>data[k].issues.map(x=>({...x,p:k})));
   jobs=keys.flatMap(k=>data[k].jobs.map(x=>({...x,k})));
   refs.clear();
   if(laneFilter!=='*'&&!jobs.some(x=>titles[x.k]+' · '+x.lane===laneFilter))laneFilter='*';
   if(!loaded||tab===0||scope==='全部'||changed.includes(scope)||next.join()!==Object.keys(versions).join())render(loaded);
   versions=payload.versions;loaded=true;
  }
 }catch(error){
  if(error.name!=='AbortError')warn('目前無法更新。上次顯示的資料可能已過時。');
 }finally{
  controller=null;
  if(!document.hidden)refreshTimer=setTimeout(refresh,2000);
 }
}
document.addEventListener('visibilitychange',()=>{
 clearTimeout(refreshTimer);
 if(document.hidden)controller?.abort();else refresh();
});
panel.addEventListener('close',refresh);
refresh();
