#!/usr/bin/env node
// A routed expert is identified by a task-bound receipt in the actual opening
// prompt. Neither an agent nickname nor a caller-supplied model grants the role.
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const lanes=require('./lanes.cjs'),pace=require('./pace.cjs');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const digest=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const need=(b,m)=>{if(!b)throw Error(m);};
const text=x=>typeof x==='string'&&x.trim();
const effort=x=>['low','medium','high','xhigh','max','ultra'].includes(x);
const version=(binding,contract)=>contract.contractStateSha256||binding.contractSha256;
const taskKey=(run,binding)=>digest([path.resolve(run),binding.createdAt,binding.executorId,binding.supervisorId,binding.expertDesk?.id,binding.contractSha256]);
// bound: the contract version the ruling must name. A new ruling names the effective one, a recorded ruling its own.
function validateRuling(binding,contract,decision,bound=version(binding,contract)){
  const r=decision.expertModel;
  if(r===undefined)return;
  need(binding.workflowRevision===4&&decision.disposition==='reply'&&text(r?.deskId)&&r.deskId===binding.expertDesk?.id&&
    text(r.version)&&r.version===bound&&text(r.reason),'專家選模須有本案專家識別、有效契約雜湊及監督裁決理由');
  need(r.inherit===true?!r.model&&!r.effort:text(r.model)&&effort(r.effort)&&!require('./work-package.cjs').lowModel(r.model),
    '專家須指定可用的完整模型與推理，或恢復沿用呼叫方');
}
// One processed watcher entry read as an expert model ruling, or null. state-archive.cjs keeps the rulings in force by it.
function rulingOf(id,item){
  const d=item?.decision,r=d?.expertModel,at=Date.parse(item?.resolvedAt);
  if(!r||!text(r.version)||d.eventId!==id||item.event?.id!==id||!Number.isFinite(at)||!item.decisionSha256)return null;
  return {version:r.version,obsolete:Boolean(item.obsolete),decision:d,
    choice:{at,eventId:id,decisionSha256:item.decisionSha256,...(r.inherit?{}:{model:r.model,effort:r.effort})}};
}
// Every expert ruling of this case in the task's lanes, newest first, whichever contract version it names.
function history(run,binding){
  const rows=[];
  for(const lane of lanes.all(run)){
    const peer=read(path.join(lane.run,'binding.json'));
    if(peer.supervisorId!==binding.supervisorId||peer.contractSha256!==binding.contractSha256||peer.expertDesk?.id!==binding.expertDesk?.id)continue;
    const state=read(path.join(lane.run,'daemon-state.json'));
    for(const [id,item] of Object.entries(state.resolved||{})){const row=rulingOf(id,item);if(row)rows.push(row);}
  }
  return rows.sort((a,b)=>b.choice.at-a.choice.at);
}
// The ruling in force at a time: the newest one naming the given contract version, or issued after the given time (a
// ruling under a newer version shows the contract had changed by then). An obsolete ruling no longer counts, except the
// one an expert's receipt recorded: it was in force when that expert was prepared, and the mark carries no time.
function inForce(binding,rows,at,{version:bound,after=Infinity,kept=null}){
  const list=rows.filter(x=>(x.version===bound||x.choice.at>after)&&(!x.obsolete||kept&&digest(x.choice)===digest(kept)));
  for(const x of list)validateRuling(binding,null,x.decision,x.version);
  const i=list.findIndex(x=>x.choice.at<=at);
  if(i<0)return null;
  if(list[i].choice.at===list[i+1]?.choice.at)
    throw Error('本案有兩筆專家選模裁決時間相同（'+list[i].choice.eventId+'、'+list[i+1].choice.eventId+'），無法判斷哪一筆有效，請監督重發一筆裁決');
  return list[i].choice;
}
function callerSettings(binding,id){
  const codex=binding.platform==='codex',actual=codex?process.env.CODEX_THREAD_ID:process.env.CLAUDE_SESSION_ID;
  const supervisor=[binding.supervisorId,binding.toolSessionId].filter(Boolean).includes(id);
  need(text(id)&&actual===id,'呼叫者識別與目前對話不符');
  if(codex){
    need(supervisor||id===binding.executorId||pace.agentRuns(binding).some(a=>a.id===id),'呼叫者不屬本案');
    return require('./model-fallback.cjs').settingsOf(id);
  }
  need(supervisor||id===binding.executorId,'Claude Code 專家由監督或主線代開');
  const log=supervisor?binding.supervisorLog:binding.executorLog;
  for(const line of fs.readFileSync(log,'utf8').split('\n').reverse()){
    let row;try{row=JSON.parse(line);}catch{continue;}
    if(row.type==='assistant'&&row.message?.model&&row.message.model!=='<synthetic>'&&!row.isApiErrorMessage)
      return {model:row.message.model,effort:row.effort||row.message.effort||null};
  }
}
function prepare(run,binding,input){
  need(binding.workflowRevision===4&&text(input.deskId)&&input.deskId===binding.expertDesk?.id&&text(binding.expertDesk.authorization)&&text(input.questionId),
    '先核對本案專家授權、識別及題號');
  for(const dir of new Set([run,lanes.taskRun(run)])){
    const state=read(path.join(dir,'daemon-state.json'));
    need(!lanes.SWITCHES.some(name=>fs.existsSync(path.join(dir,name)))&&!['accepted','paused','stopped'].includes(state.phase),'暫停、停止或結案中不可派專家');
  }
  const contract=require('./contract-state.cjs').effective(run,binding),current=version(binding,contract);
  const rows=history(run,binding),ruling=inForce(binding,rows,Date.now(),{version:current});
  const caller=callerSettings(binding,input.callerId);
  const selected=ruling?.model?ruling:caller;
  need(text(caller?.model)&&text(selected?.model)&&!require('./work-package.cjs').lowModel(selected.model),'無法核對呼叫方或模型低於 Sonnet');
  const {model,effort:level}=selected;
  if(binding.platform==='codex'){
    const route=require('./model-route.cjs').expert(run,caller,selected);
    need(route?.status==='ready',route?.reason||'專家模型或推理不可用，交監督處理');
  }else need(/^claude-(sonnet|opus|fable)(?:-|$)/i.test(model),'Claude Code 無法核對此模型，交監督處理');
  const record={role:'expert',task:taskKey(run,binding),deskId:input.deskId,questionId:input.questionId,version:current,
    callerId:input.callerId,model,effort:level||null,basis:ruling?.model?'decision':'caller',ruling,at:Date.now(),nonce:crypto.randomUUID()};
  const ticket=digest(record),file=path.join(run,'expert-'+ticket+'.json');
  fs.writeFileSync(file,JSON.stringify(record)+'\n',{flag:'wx',mode:0o600});
  // A ruling under an earlier contract version lapsed with the amendment (model-routing.md). Whoever opens the expert is
  // told so, and that the case model returns only when the supervisor rules again under the current contract.
  const lapsed=ruling?null:rows.find(x=>!x.obsolete);
  return {ticket,marker:'LONG_TASK_EXPERT '+ticket,model,effort:record.effort,basis:record.basis,version:record.version,
    ...(lapsed?.choice.model&&lapsed.version!==current?{note:'本案監督先前裁決專家用 '+lapsed.choice.model+'／'+lapsed.choice.effort+
      '，那筆裁決綁在修約前的契約版本，修約後已失效，這次沿用呼叫方設定。要改回本案指定的模型，需要監督依目前的契約重發專家選模裁決。'}:{})};
}
function marker(content){
  const prompt=Array.isArray(content)?content.find(b=>['text','input_text'].includes(b?.type))?.text:content;
  return typeof prompt==='string'&&/^(?:Message Type: NEW_TASK\r?\n(?:[^\n]*\n)*?Payload:\s*)?LONG_TASK_EXPERT ([a-f0-9]{64})(?:\s|$)/.exec(prompt)?.[1]||null;
}
function audit(run,binding,agents){
  const results=new Map();
  if(!run||binding?.workflowRevision!==4)return results;
  const tickets=new Map();
  for(const a of agents)if(a.expertTicket){
    const key=a.expertTicket;
    if(!tickets.has(key))tickets.set(key,[]);
    tickets.get(key).push(a);
  }
  if(!tickets.size)return results;
  const rows=history(run,binding);
  for(const [ticket,group] of tickets){
    let r;
    try{r=read(path.join(run,'expert-'+ticket+'.json'));}catch{continue;}
    if(digest(r)!==ticket||r.task!==taskKey(run,binding)||r.role!=='expert')continue;
    for(const a of group){
      const expected={model:r.model,effort:r.effort},actual={model:a.model||null,effort:a.effort||null};
      // Judged as of the expert's start, under the contract version its receipt recorded: a ruling issued between receipt
      // and start makes the receipt stale, while a later ruling, amendment or obsolete mark leaves a correct dispatch as is.
      const invalid=group.length!==1||!(a.startedAt>=r.at)||(a.parentId&&a.parentId!==r.callerId)||
        digest(r.ruling)!==digest(inForce(binding,rows,a.startedAt,{version:r.version,after:r.at,kept:r.ruling}));
      const mismatch=(actual.model&&r.model!==actual.model)||(actual.effort&&r.effort&&actual.effort!==r.effort);
      const status=invalid?'invalid':mismatch?'mismatch':!actual.model||!actual.effort||!r.effort?'unverified':'matched';
      results.set(a.id,{ticket,id:a.id,questionId:r.questionId,status,expected,actual,basis:r.basis,sourceFile:a.sourceFile});
    }
  }
  return results;
}
function verify(run,binding,ticket){
  need(/^[a-f0-9]{64}$/.test(ticket),'需提供本次派工識別');
  const receipt=path.join(run,'expert-'+ticket+'.json');
  const record=fs.existsSync(receipt)&&read(receipt);
  const supervisor=record&&[binding.supervisorId,binding.toolSessionId].filter(Boolean).includes(record.callerId);
  const scan=supervisor?{...binding,executorId:record.callerId,executorLog:binding.supervisorLog}:binding;
  const agents=pace.agentRuns(scan);
  if(binding.platform==='codex'&&record&&!supervisor&&record.callerId!==binding.executorId){
    for(const agent of pace.agentRuns({...binding,executorId:record.callerId}))if(!agents.some(a=>a.id===agent.id))agents.push(agent);
  }
  const rows=[...audit(run,binding,agents).values()].filter(x=>x.ticket===ticket);
  return rows.length===1?rows[0]:{ticket,status:rows.length?'invalid':'unverified'};
}
module.exports={prepare,marker,audit,verify,validateRuling,rulingOf};
if(require.main===module)try{
  const [command,dir,arg]=process.argv.slice(2),run=path.resolve(dir),binding=read(path.join(run,'binding.json'));
  need(['prepare','verify'].includes(command),'expert-route.cjs prepare RUN INPUT.json | verify RUN TICKET');
  const result=command==='prepare'?prepare(run,binding,read(arg)):verify(run,binding,arg);
  console.log(JSON.stringify(result));
  if(command==='verify'&&result.status!=='matched')process.exitCode=1;
}catch(error){console.error(error.message);process.exitCode=1;}
