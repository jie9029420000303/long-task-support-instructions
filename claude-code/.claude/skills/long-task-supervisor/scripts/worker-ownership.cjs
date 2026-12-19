// Preserve worker-to-package ownership with each dispatch snapshot. Import the old journal just once.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

// Read a handle the way action-reservations matches() does, with an optional agent: prefix before the platform's agent
// ID, App path or workflow:<run>:<label>. The mainline, a resource process and the placeholder of an unlaunched
// reservation are no subagent (null). Any other handle names a worker. One that names nothing is undefined, and the
// check refuses it with the forms to use.
function v4WorkerId(handle, item) {
  if (handle === 'main' || /^resource:/.test(handle) || item?.attemptId && handle === 'reservation:' + item.attemptId) return null;
  if (typeof handle !== 'string') return undefined;
  return handle.trim().replace(/^agent:/, '').trim() || undefined;
}

// An older run reads handles as v1.33.0 did. Only agent:<id>, a thread UUID and an App path name a worker there, and
// any other text is not tracked, so two packages may still share it. Holding every spelling to one worker per package
// is a V4 rule and no safety fix (r4 L1), so an older run keeps the reading it was dispatched under.
function legacyWorkerId(handle) {
  if (typeof handle !== 'string' || handle === 'main' || /^(resource|workflow):/.test(handle)) return null;
  if (handle.startsWith('agent:')) return handle.slice(6);
  if (/^[\da-f]{8}-[\da-f-]{27}$/i.test(handle) || handle.startsWith('/root/')) return handle;
  return null;
}

// An App path and a thread UUID can designate the same worker. Verify the root before sharing ownership.
function discover(run, ids) {
  const found = new Map(), binding = JSON.parse(fs.readFileSync(path.join(run,'binding.json'),'utf8'));
  if (binding.platform !== 'codex') return found;
  const home = process.env.CODEX_HOME || path.join(os.homedir(),'.codex');
  const file = process.env.LT_CODEX_STATE_DB || path.join(home,'state_5.sqlite');
  if (fs.existsSync(file)) {
    let db;
    try {
      db = new (require('node:sqlite').DatabaseSync)(file,{readOnly:true});
      const query = db.prepare(`WITH RECURSIVE parents(id) AS (
        SELECT parent_thread_id FROM thread_spawn_edges WHERE child_thread_id = ?
        UNION SELECT e.parent_thread_id FROM thread_spawn_edges e JOIN parents p ON e.child_thread_id = p.id
      ) SELECT agent_path FROM threads WHERE id = ? AND EXISTS (SELECT 1 FROM parents WHERE id = ?)`);
      for (const id of ids) {
        const row = query.get(id,id,binding.executorId);
        if (row?.agent_path?.startsWith('/root/')) found.set(id,row.agent_path);
      }
    } catch { /* The exact thread headers also identify workers when the App index is unavailable. */ }
    finally { db?.close(); }
  }
  const missing = new Set([...ids].filter(id=>!found.has(id)));
  if (missing.size) for (const pair of require('./pace.cjs').workerPaths(binding,missing)) found.set(...pair);
  return found;
}

function check(run, snapshot, previous) {
  const file=path.join(run,'binding.json');
  const strict=fs.existsSync(file)&&JSON.parse(fs.readFileSync(file,'utf8')).workflowRevision===4;
  const workerId=strict?v4WorkerId:legacyWorkerId;
  const owners = new Map(Object.entries(previous?.workerOwners || {}));
  const current = previous?.packages?.inFlight || [];
  if (previous && !previous.workerOwners) {
    const file = path.join(run, 'dispatch-history.jsonl');
    if (fs.existsSync(file)) {
      const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
      for (const line of lines) {
        for (const item of JSON.parse(line).inFlight || []) {
          const worker = workerId(item.handle, item);
          if (worker && item.id) owners.set(worker, item.id);
        }
      }
    }
    for (const item of current) {
      const worker = workerId(item.handle, item);
      if (worker) owners.set(worker, item.id);
    }
  }
  const active = snapshot.packages.inFlight;
  const records=Object.values(previous?.packages||{}).flat();
  // Worker ownership is permanent, including while an author is waiting for permission.
  // Preserve the original role separately: package ID alone cannot establish independence.
  const roles=new Map(Object.entries(previous?.workerRoles||{}));
  const role=item=>item.deliveryRole||'implementation';
  // A blind tester keeps the version and the questions (caseIds) it was first given: it may rerun some of them, and new
  // questions go to another tester or a new package.
  const cases=item=>item.caseIds===undefined?undefined:[].concat(item.caseIds);
  const assigned=item=>({role:role(item),commit:item.commit,caseIds:cases(item)});
  if(strict)for(const old of records){
    const id=workerId(old.handle,old);
    if(id&&!owners.has(id))owners.set(id,old.id);
    if(id&&!roles.has(id))roles.set(id,assigned(old));
  }
  const paths = new Map(Object.entries(previous?.workerAliases || {}));
  const workers = [...owners.keys(), ...active.map(item=>workerId(item.handle, item)).filter(Boolean)];
  if (workers.some(id=>id.startsWith('/root/')) && active.some(item=>workerId(item.handle, item) && !owners.has(workerId(item.handle, item)))) {
    const unknown = new Set(workers.filter(id=>uuid.test(id) && !paths.has(id)));
    if (unknown.size) for (const [id,agentPath] of discover(run,unknown)) paths.set(id,agentPath);
  }
  for (const [id,agentPath] of paths) {
    if (owners.has(id) && !owners.has(agentPath)) owners.set(agentPath,owners.get(id));
  }
  for (const item of active) {
    const worker = workerId(item.handle, item);
    if (worker === undefined) throw Error(item.id+'：handle '+JSON.stringify(item.handle)+' 認不出是哪個代理。子代理填平台的代理 ID、代理路徑或 workflow:<runId>:<工作包 id>（agent: 可加可不加），主線填 main，資源程序填 resource:<id>');
    if (!worker) continue;
    const agentPath = paths.get(worker);
    const owner = owners.get(worker) || (agentPath && owners.get(agentPath));
    if(strict){
      const canonical=agentPath||worker;
      const prior=roles.get(worker)||roles.get(canonical);
      const test=role(item)==='test';
      if(prior&&(prior.role!==role(item)||test&&(prior.commit!==item.commit||!(cases(item)||[]).every(id=>prior.caseIds?.includes(id)))))
        throw Error(item.id+'：原代理只可接續原角色，盲測補驗限原版原題');
      if(role(item)==='implementation'&&item.defects?.length){
        const old=records.find(p=>p.id===item.id&&workerId(p.handle,p));
        if(old&&(paths.get(workerId(old.handle,old))||workerId(old.handle,old))!==canonical)
          throw Error(item.id+'：同包修正須由原作者續作');
      }
      for(const key of [worker,canonical])roles.set(key,test&&prior?prior:assigned(item));
    }
    if (owner && owner !== item.id && (strict||!current.some(old => old.id === item.id && old.handle === item.handle)))
      throw Error('Use a new subagent for '+item.id+'; '+worker+' belongs to '+owner);
    owners.set(worker, item.id);
    if (agentPath) owners.set(agentPath,item.id);
  }
  if (paths.size) snapshot.workerAliases = Object.fromEntries(paths);
  else delete snapshot.workerAliases;
  if(strict)snapshot.workerRoles=Object.fromEntries(roles);
  snapshot.workerOwners = Object.fromEntries(owners);
}
module.exports = {check};
