'use strict';
// The guard has no App connection. It persists the incident in the failed run before any push.
// A live watcher of this task claims it. Never treat a push or a successful write as supervisor receipt.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const lanes=require('./lanes.cjs'),{probe,runs}=require('./process-probe.cjs');
const file=run=>path.join(run,'watch-incidents.json');
const read=(name,empty)=>{try{return JSON.parse(fs.readFileSync(name,'utf8'));}catch(error){if(error.code==='ENOENT')return empty;throw error;}};
const paused=run=>[run,lanes.taskRun(run)].some(dir=>['STOP','PAUSED.json','contract-update.lock'].some(name=>fs.existsSync(path.join(dir,name))));
function edit(run,apply){
  return lanes.withTaskLock(run,'watch-incidents.lock',()=>{
    const store=read(file(run),{events:[]});
    const result=apply(store);
    if(!result)return;
    const tmp=file(run)+'.'+process.pid+'.tmp';
    fs.writeFileSync(tmp,JSON.stringify(store,null,2)+'\n',{mode:0o600});
    fs.renameSync(tmp,file(run));
    return result;
  });
}
function alive(pid,script){
  const result=probe(pid);
  return result===true?runs(pid,script):result;
}
function observe(run,outage,now,threshold){
  const {binding,state}=outage;
  if(binding?.workflowRevision!==4||!state)return outage;
  const at=new Date(now).toISOString(),desktop=binding.platform==='claude-code';
  const parent=desktop?null:read(path.join(run,'runtime-state.json'),null);
  const child=read(path.join(run,'watcher.lock'),null)?.pid??state.pid;
  const status={at,parentPid:parent?.pid??null,parentAlive:alive(parent?.pid,'run-watch.cjs'),heartbeatAt:parent?.heartbeatAt??null,
    watcherPid:child??null,watcherAlive:alive(child,desktop?'claude-watch.cjs':'native-watch.cjs'),lastPollAt:state.appHealth?.lastOkAt??null};
  const idle=desktop&&['awaiting_decision','idle'].includes(state.phase);
  // The parent can stay alive after ENOSPC. Its heartbeat is not evidence of a working child, or vice versa.
  if(paused(run)&&!outage.ended)return {binding,state,processUnknown:true,paused:true};
  if(!outage.ended&&!idle){
    if(status.watcherAlive===false){
      outage.kind='watcher_dead';
      outage.since=Date.parse(status.lastPollAt)||Date.parse(state.updatedAt)||outage.since||now;
    }else if(status.watcherAlive===true){
      delete outage.processUnknown;
      const lastState=Date.parse(state.updatedAt);
      if(!outage.kind&&desktop&&now-lastState>=threshold)
        Object.assign(outage,{kind:'heartbeat_stale',since:lastState,detail:'監看程序仍在，請核對最後輪詢與落盤紀錄'});
      if(!outage.kind&&status.parentAlive===true&&now-Date.parse(status.heartbeatAt)>=threshold){
        Object.assign(outage,{kind:'heartbeat_stale',since:Date.parse(status.heartbeatAt),detail:'父程序仍在，心跳未更新，請核對寫入紀錄'});
      }
    }else if(!outage.kind)outage.processUnknown=true;
  }
  edit(run,store=>{
    store.status=status;
    let event=store.events.find(row=>!row.closedAt);
    if(outage.ended){if(event){event.closedAt=at;event.ended=true;}return true;}
    if(outage.kind){
      if(!event){
        const id=crypto.createHash('sha256').update(JSON.stringify([binding.supervisorId,binding.executorId,outage.since,store.events.length])).digest('hex').slice(0,32);
        event={id:'watch-outage-'+id,executorId:binding.executorId,supervisorId:binding.supervisorId,detectedAt:at,since:new Date(outage.since).toISOString(),first:status};
        store.events.push(event);
      }
      event.kind=outage.kind;
      event.detail=outage.detail||null;
      outage.since=Math.min(outage.since,Date.parse(event.since));
      if(outage.kind==='watcher_dead'||now-outage.since>=threshold)event.pendingAt??=at;
    }else if(event&&!outage.processUnknown&&Date.parse(status.lastPollAt)>Date.parse(event.since)&&(idle||status.watcherAlive===true)){
      event.closedAt=at;
    }else if(event&&!outage.kind){
      outage.processUnknown=true;
    }
    return true;
  });
  return outage;
}
function candidates(run,binding){
  if(binding.workflowRevision!==4||!binding.supervisorId||paused(run))return [];
  const task=lanes.taskRun(run);
  return lanes.all(run).filter(lane=>{
    if(!lane.run||!fs.existsSync(file(lane.run))||paused(lane.run))return false;
    const source=read(path.join(lane.run,'binding.json'),null);
    return source?.workflowRevision===4&&source.platform===binding.platform&&source.supervisorId===binding.supervisorId&&
      source.executorId===lane.executorId&&lanes.taskRun(lane.run)===task;
  });
}
function claim(run,binding){
  for(const lane of candidates(run,binding)){
    const eligible=row=>row.pendingAt&&!row.ended&&!row.receivedAt&&row.supervisorId===binding.supervisorId&&row.executorId===lane.executorId;
    if(!read(file(lane.run)).events.some(eligible))continue;
    const result=edit(lane.run,store=>{
      for(const item of store.events.filter(eligible)){
        if(item.owner&&item.owner.pid!==process.pid&&alive(item.owner.pid,binding.platform==='claude-code'?'claude-watch.cjs':'native-watch.cjs')!==false)continue;
        if(item.attemptedAt&&binding.platform==='claude-code')continue; // only a bound context read acknowledges Bash completion
        item.owner={pid:process.pid,run,at:new Date().toISOString()};
        return {...item,source:lane.run,lane:lane.id};
      }
    });
    if(result)return result;
  }
}
function update(run,binding,id,changes){
  for(const lane of candidates(run,binding)){
    if(!read(file(lane.run)).events.some(row=>row.id===id))continue;
    return edit(lane.run,store=>{
      const item=store.events.find(row=>row.id===id&&row.supervisorId===binding.supervisorId&&row.executorId===lane.executorId);
      if(!item||item.ended||item.receivedAt||item.owner?.run!==run)return;
      if(binding.platform==='claude-code'&&changes.receivedAt){
        if(process.env.CLAUDE_SESSION_ID!==binding.supervisorId||!item.attemptedAt)throw Error('Read the incident from the bound supervisor session');
      }else if(item.owner.pid!==process.pid)return;
      Object.assign(item,changes);return true;
    });
  }
}
function outstanding(run,binding){
  if(binding.workflowRevision!==4)return {};
  return {watchIncidents:lanes.all(run).flatMap(lane=>{
    try{
      const events=read(file(lane.run),{events:[]}).events;
      return events.filter(item=>item.pendingAt&&!item.ended&&(!item.receivedAt||!item.closedAt)&&
        item.executorId===lane.executorId&&item.supervisorId===binding.supervisorId)
        .map(({id,kind,since,attemptedAt,receivedAt,closedAt,owner})=>({id,lane:lane.id,kind,since,attemptedAt,receivedAt,closedAt,
          ...(owner?{relay:owner.run}:{}),source:file(lane.run)}));
    }catch(error){return [{lane:lane.id,error:error.message}];}
  })};
}
function text(item){
  return 'LONG_TASK_WATCH_ALERT '+item.id+'：'+item.lane+' 背景監看異常，起點 '+item.since+'。'+
    (item.closedAt?'已於 '+item.closedAt+' 恢復。':'請查 '+file(item.source)+'。確認任務允許、平台可用及原監看已停止，才從監督對話重掛一次。保留暫停、待核回執與原裁決。');
}
module.exports={observe,claim,update,text,paused,outstanding};
