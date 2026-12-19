// The append-only, de-identified journal is authoritative. SQLite indexes it for
// incremental reads. Publish before committing the cursor: a crash on either side
// of COMMIT can only replay an identical record, never advance past a lost event.
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
const encode=value=>JSON.stringify(value,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)
  ?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
const need=(ok,msg)=>{if(!ok)throw Error(msg);};
const journal=(root,n)=>path.join(root,'journal',String(n).padStart(16,'0')+'.json');
const filename=root=>path.join(root,'telemetry-v4.sqlite');
const head=db=>db.prepare('SELECT n,hash FROM commits ORDER BY n DESC LIMIT 1').get()||{n:0,hash:null};
const cache=(db,task)=>JSON.parse(db.prepare('SELECT body FROM checkpoints WHERE task=?').get(task)?.body||'{}');
function open(file,writable){
  const db=new (require('node:sqlite').DatabaseSync)(file,{readOnly:!writable});
  try{
    db.exec('PRAGMA busy_timeout=15000');
    if(writable)db.exec(`PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS commits(n INTEGER PRIMARY KEY,hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS facts(id TEXT,signature TEXT,task TEXT,n INTEGER,body TEXT NOT NULL,PRIMARY KEY(id,signature));
      CREATE INDEX IF NOT EXISTS by_task ON facts(task,n);
      CREATE INDEX IF NOT EXISTS by_cursor ON facts(n);
      CREATE TABLE IF NOT EXISTS checkpoints(task TEXT PRIMARY KEY,n INTEGER,body TEXT NOT NULL);`);
    return db;
  }catch(err){db.close();throw err;}
}
// Version and contract describe the original observation. A repeated read after
// a release, a contract amendment, or relocation of a transcript is not a conflict.
function signature(event){
  const {source,digest,version,contract,...facts}=event;
  return sha(encode(facts));
}
function index(db,frame,hash){
  const {n,events,task,checkpoint}=frame;
  const insert=db.prepare('INSERT INTO facts VALUES (?,?,?,?,?)');
  for(const row of events){
    need(row.task===task&&row.id&&row.kind,'量測事件與任務不符');
    insert.run(row.id,signature(row),task,n,encode(row));
  }
  db.prepare('INSERT INTO commits VALUES (?,?)').run(n,hash);
  db.prepare('INSERT OR REPLACE INTO checkpoints VALUES (?,?,?)').run(task,n,encode(checkpoint));
}
function load(root,n,prev){
  const bytes=fs.readFileSync(journal(root,n)),frame=JSON.parse(bytes);
  need(frame.n===n&&frame.prev===prev&&frame.schema===4,'量測留存順序或前次摘要不符');
  const hash=sha(encode(frame));
  need(fs.existsSync(path.join(root,'journal',hash+'.seal')),'量測留存內容摘要不符');
  return {frame,hash};
}
function replay(db,root){
  let {n,hash}=head(db);
  while(fs.existsSync(journal(root,n+1))){
    const next=load(root,++n,hash);
    index(db,next.frame,hash=next.hash);
  }
  return {n,hash};
}
function publish(root,frame){
  const bytes=encode(frame),hash=sha(bytes),dir=path.join(root,'journal');
  const file=path.join(dir,crypto.randomUUID()+'.tmp');
  fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600,flush:true});
  const seal=path.join(dir,hash+'.seal');
  if(!fs.existsSync(seal))fs.writeFileSync(seal,'',{flag:'wx',mode:0o600,flush:true});
  fs.linkSync(file,journal(root,frame.n));
  fs.unlinkSync(file);
  const fd=fs.openSync(dir,'r');
  try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  return hash;
}
function write(root,task,produce){
  fs.mkdirSync(path.join(root,'journal'),{mode:0o700,recursive:true});
  const file=filename(root);
  if(!fs.existsSync(file))fs.closeSync(fs.openSync(file,'a',0o600));
  const db=open(file,true);
  try{
    db.exec('BEGIN IMMEDIATE');
    const {n,hash}=replay(db,root);
    if(n)need(load(root,n,db.prepare('SELECT hash FROM commits WHERE n=?').get(n-1)?.hash||null).hash===hash,'量測留存最後一筆摘要不符');
    const old=cache(db,task),prior=encode(old);
    const same=db.prepare('SELECT signature FROM facts WHERE id=?');
    const {checkpoint,events:incoming}=produce(old);
    const events=[],seen=new Map();
    let conflicts=0;
    for(const row of incoming){
      const sig=signature(row);
      if(!seen.has(row.id))seen.set(row.id,new Set(same.all(row.id).map(x=>x.signature)));
      const versions=seen.get(row.id);
      if(versions.has(sig))continue;
      if(versions.size)conflicts++;
      versions.add(sig);events.push(row);
    }
    const changed=events.length>0||encode(checkpoint)!==prior;
    if(changed){
      const frame={schema:4,n:n+1,prev:hash,task,events,checkpoint};
      index(db,frame,publish(root,frame));
    }
    db.exec('COMMIT');
    return {task,added:events.length,conflicts,issues:checkpoint.issues,cursor:n+Number(changed)};
  }finally{db.close();}
}
// Conflicting versions are retained and quarantined together. A consumer of
// deltas uses the ids in conflicts to remove any earlier provisional readings.
// A settlement (telemetry.cjs settleRestored) that names exactly the versions a record has puts the version it kept back
// among the events and the others in setAside, retained as they were. A version added later opens the conflict again,
// and two settlements of the same versions that keep different ones settle nothing (r5_measure A6 備註 3). A version is
// named by its signature as stored, so only rows given as events take the package of their link.
function view(rows,checkpoints,cursor){
  const counts=new Map(),versions=new Map(),signed=new Map(),kept=new Map(),events=[],conflicts=[],setAside=[],issues=[],links=new Map(),missing={};
  for(const [task,c] of checkpoints){
    for(const i of c.issues||[])issues.push({task,issue:i});
    for(const link of c.links||[])links.set(task+':'+link.thread,{...link,task});
    // The conversations whose transcript the collector could not find, for each task whose state is read here. An empty
    // list says they were all found again, so a reader of deltas drops what it held (telemetry-usage.cjs inventory).
    missing[task]=c.missing||[];
  }
  for(const row of rows){
    counts.set(row.id,(counts.get(row.id)||0)+1);
    if(row.kind!=='conflict_settled')continue;
    const k=row.settles+' '+[...row.versions].sort().join(' ');
    kept.set(k,kept.has(k)&&kept.get(k)!==row.kept?null:row.kept);
  }
  for(const row of rows)if(counts.get(row.id)>1){
    signed.set(row,signature(row));
    versions.set(row.id,[...(versions.get(row.id)||[]),signed.get(row)]);
  }
  for(const row of rows){
    if(counts.get(row.id)>1){
      const keep=kept.get(row.id+' '+[...versions.get(row.id)].sort().join(' '));
      if(signed.get(row)!==keep){(keep?setAside:conflicts).push(row);continue;}
    }
    const link=links.get(row.task+':'+row.thread);
    if(link&&row.role==='worker'&&!row.pkg)Object.assign(row,{pkg:link.pkg,lane:link.lane});
    events.push(row);
  }
  return {events,conflicts,setAside,issues,cursor,links:[...links.values()],missing};
}
function read(root,task,{after=0}={}){
  need(Number.isSafeInteger(after)&&after>=0,'無效增量游標');
  if(!fs.existsSync(filename(root))){
    need(!fs.existsSync(journal(root,1)),'量測索引缺失，請執行 rebuild');
    return view([],[],0);
  }
  const db=open(filename(root),false);
  try{
    db.exec('BEGIN');
    const {n}=head(db);
    need(after<=n,'游標晚於量測索引，請重讀全量');
    const scope=task?' AND task=?':'',args=task?[after,task]:[after];
    const rows=db.prepare('SELECT body FROM facts WHERE id IN (SELECT id FROM facts WHERE n>?'+scope+') ORDER BY n,rowid')
      .all(...args).map(x=>JSON.parse(x.body));
    // A settlement can name a record collected before the window. Its versions come along, so a reader of deltas puts
    // the kept version back.
    const have=new Set(rows.map(r=>r.id)),byId=db.prepare('SELECT body FROM facts WHERE id=? ORDER BY n,rowid');
    for(const s of rows.filter(r=>r.kind==='conflict_settled'&&!have.has(r.settles))){
      have.add(s.settles);rows.push(...byId.all(s.settles).map(x=>JSON.parse(x.body)));
    }
    const cp=db.prepare('SELECT task,body FROM checkpoints WHERE n>?'+scope).all(...args).map(x=>[x.task,JSON.parse(x.body)]);
    return view(rows,cp,n);
  }finally{db.close();}
}
function summary(data){
  const totals={native_usage:null,service_usage:null},counts={};
  for(const e of data.events){
    counts[e.kind]=(counts[e.kind]||0)+1;
    if(!Object.hasOwn(totals,e.kind)||e.total==null)continue;
    need(Number.isSafeInteger(e.input)&&Number.isSafeInteger(e.output)&&e.input>=0&&e.output>=0&&e.total===e.input+e.output,'量測用量原件與總數不符');
    totals[e.kind]=(totals[e.kind]||0)+e.input+e.output;
  }
  return {counts,totals,conflicts:data.conflicts.length};
}
// Recalculate directly from the sealed originals, independently of the query
// index. Include cursor metadata, so corruption cannot silently skip new bytes.
function verify(root,task){
  const db=open(filename(root),false);
  try{
    db.exec('BEGIN');
    need(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok','量測索引損壞');
    const {n}=head(db),rows=[],checkpoints=new Map();
    let hash=null,count=0;
    const commit=db.prepare('SELECT hash FROM commits WHERE n=?'),fact=db.prepare('SELECT * FROM facts WHERE id=? AND signature=?');
    for(let i=1;i<=n;i++){
      const next=load(root,i,hash),frame=next.frame;
      need(commit.get(i)?.hash===(hash=next.hash),'量測索引與原件摘要不符');
      checkpoints.set(frame.task,{n:i,body:frame.checkpoint});
      for(const row of frame.events){
        const entry=fact.get(row.id,signature(row));
        need(entry?.n===i&&entry.task===frame.task&&entry.body===encode(row),'量測明細與原件不符');
        count++;
        if(!task||task===frame.task)rows.push(row);
      }
    }
    need(count===db.prepare('SELECT count(*) c FROM facts').get().c&&!fs.existsSync(journal(root,n+1)),'量測索引未同步');
    const stored=db.prepare('SELECT * FROM checkpoints').all();
    need(stored.length===checkpoints.size&&stored.every(x=>checkpoints.get(x.task)?.n===x.n&&encode(checkpoints.get(x.task).body)===x.body),'量測游標與原件不符');
    const replayed=view(rows,[...checkpoints].filter(([k])=>!task||task===k).map(([k,x])=>[k,x.body]),n);
    return {replayed,checkpoint:checkpoints.get(task)?.body,summary:summary(replayed),hash};
  }finally{db.close();}
}
function rebuild(root){
  const file=filename(root),tmp=file+'.'+crypto.randomUUID();
  need(fs.existsSync(journal(root,1)),'沒有可復原的量測原件');
  const db=open(tmp,true);fs.chmodSync(tmp,0o600);
  let cursor;
  try{
    db.exec('BEGIN IMMEDIATE');
    cursor=replay(db,root).n;
    need(fs.readdirSync(path.join(root,'journal')).filter(x=>/^\d{16}\.json$/.test(x)).length===cursor,'量測留存有斷號');
    db.exec('COMMIT');
  }finally{db.close();}
  // Preserve even a damaged index. Rebuilding requires a stopped collector.
  if(fs.existsSync(file)){
    const prior=file+'.'+crypto.randomUUID()+'.bak';
    fs.linkSync(file,prior);
  }
  fs.renameSync(tmp,file);
  return {cursor,summary:verify(root,null).summary};
}
module.exports={sha,encode,need,write,read,verify,rebuild,summary,signature};
