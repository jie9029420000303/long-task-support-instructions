'use strict';
// Match actual tool calls and their results within the native turns of each agent.
// A user prompt, session header, claimed status or another agent quoting the
// launch instruction is not proof of work. Keep only references, never prompts.
// The executor of a permit is one agent. A turn of it whose first tool call runs the
// permit's proof command links that agent, and its links name the packages it works on.
// Its later turns (a follow-up, also after the collection, a format return, a proof
// rerun after a failure or a pause) are the same executor. Briefs name siblings and the
// output paths of prerequisites, so a package a linked agent names besides its own makes
// it no suspect of that package. A second agent on one permit, activity on its package
// before the agent's own proof, any use of a permit after it closed (collected, withdrawn
// or void) and every package an agent linked to no permit names stay for the mainline to
// verify and settle with dispatch.cjs resolve-start (action-reservations.cjs resolve).
const fs=require('node:fs');
const iso=ms=>new Date(ms).toISOString();
const UUID=/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/gi;
const cache=new Map();
const str=v=>typeof v==='string'?v:JSON.stringify(v??'');
// The text a message delivers, as written, from every field of every part, wherever the platform files it: a Codex
// multi-agent NEW_TASK keeps only its header in the text part and the brief in a second, encrypted_content part. A
// part's type tag only names the part. Ciphertext names no package: a WP- token needs a separator before it.
const textOf=v=>typeof v==='string'?v:Array.isArray(v)?v.map(textOf).filter(Boolean).join('\n'):
  v&&typeof v==='object'?textOf(Object.entries(v).filter(([key])=>key!=='type').map(([,value])=>value)):'';
// Every "工作包 X" and every WP- token of the opening messages, so a brief naming two packages names both.
function named(text,into){
  for(const m of text.matchAll(/(?:工作包|packageId|workPackage)\s*[：:=]?\s*([A-Za-z0-9_-]+)/gi))into.add(m[1]);
  for(const m of text.matchAll(/(?<![A-Za-z0-9_-])WP-[A-Za-z0-9_-]+/g))into.add(m[0]);
}
function turns(agent){
  if(!agent.sourceFile)return [];
  const file=agent.sourceFile,stat=fs.statSync(file,{throwIfNoEntry:false});
  if(!stat)return [];
  const cached=cache.get(file);
  if(cached?.mtime===stat.mtimeMs&&cached.size===stat.size)return cached.out;
  const out=[];
  let turn;
  for(const line of fs.readFileSync(file,'utf8').split('\n')){
    let row;try{row=JSON.parse(line);}catch{continue;}
    const at=Date.parse(row.timestamp),p=row.payload||{};
    if(!Number.isFinite(at))continue;
    const claude=row.type==='user'&&!row.message?.content?.some?.(b=>b.type==='tool_result');
    if(p.type==='task_started'||claude){
      turn={id:claude?row.uuid:p.turn_id,at,calls:new Map(),packages:new Set()};out.push(turn);
    }
    if(!turn)continue;
    if(!turn.firstAt&&(p.type==='agent_message'||p.type==='user_message'||claude))named(textOf(claude?row.message?.content:p.content||p.message),turn.packages);
    // Calls carrying an attempt ID are kept, with whether each was the first tool call of its turn.
    function call(id,body){
      if(!id)return;
      const first=turn.firstAt===undefined;
      turn.firstAt??=at;
      const attempts=body.match(UUID)?.map(id=>id.toLowerCase());
      if(attempts)turn.calls.set(id,{at,first,proof:body.includes('action-proof.cjs'),attempts});
    }
    function result(id,body){
      const c=turn.calls.get(id);
      if(c)c.receipts=body.match(/[0-9a-f]{48}/g)||[];
    }
    if(['function_call','custom_tool_call'].includes(p.type))call(p.call_id,str(p.arguments||p.input||''));
    if(['function_call_output','custom_tool_call_output'].includes(p.type))result(p.call_id,JSON.stringify(p.output||''));
    if(Array.isArray(row.message?.content))for(const part of row.message.content){
      if(part.type==='tool_use')call(part.id,JSON.stringify(part.input));
      if(part.type==='tool_result')result(part.tool_use_id,JSON.stringify(part.content));
    }
  }
  cache.set(file,{mtime:stat.mtimeMs,size:stat.size,out});
  return out;
}
const observation=e=>{
  const turn=e.verifiedTurn||e.turns[0],agent=e.agent;
  return {agentId:agent.id,path:agent.path,turnId:turn.id,createdAt:iso(agent.startedAt||e.turns[0].at),startedAt:iso(turn.firstAt),
    source:agent.sourceFile,model:agent.model,verified:!!e.verifiedTurn,...(agent.workflow?{workflow:'workflow:'+agent.workflow+':'+agent.label}:{})};
};
// records: this line's reservations, open or closed. packages: the snapshot's package IDs, in its order. reviews: the
// mainline's settled decisions; each covers the listed turns of one package, and an executor decision also links the
// turn that holds the receipt. issues: one entry per package and reason, naming every agent held on it with its turns.
function inspect(records,agents,packages,reviews=[]){
  const matches=new Map(),flags=[],holders=new Map(),carriers=new Map(),links=new Map();
  const add=(map,key,value)=>{const list=map.get(key)||[];list.push(value);map.set(key,list);};
  const settled=(agent,turn,id)=>reviews.some(v=>v.id===id&&v.turns?.some(t=>t.agentId===agent.id&&t.turnId===turn.id));
  const confirmed=(r,agent,turn)=>reviews.some(v=>v.decision==='executor'&&v.attemptId===r.attemptId&&v.agentId===agent.id&&v.turnId===turn.id);
  // One flag per agent, turn and package; the first, more specific reason stays.
  const flag=(agent,turn,id,reason)=>flags.some(i=>i.id===id&&i.agentId===agent.id&&i.turnId===turn.id)||
    flags.push({id,reason,agentId:agent.id,turnId:turn.id,startedAt:iso(turn.firstAt),source:agent.sourceFile});
  const runs=agents.map(agent=>({agent,list:turns(agent).filter(t=>t.id&&t.firstAt)}));
  for(const {agent,list} of runs)for(const turn of list){
    const calls=[...turn.calls.values()];
    for(const r of records){
      const carrying=calls.filter(c=>c.attempts.includes(r.attemptId));
      if(!carrying.length)continue;
      const done=settled(agent,turn,r.id);
      if(!done)add(carriers,r.attemptId,{agentId:agent.id,turnId:turn.id});
      // A permit authorizes nothing once it closed (collected, withdrawn or void), and nothing at all when it closed
      // before its launch. Its turns before the close keep their link.
      if(carrying.some(c=>c.at>=Date.parse(r.collectedAt||r.cancelledAt))||r.cancelledAt&&!r.launchedAt){
        if(!done)flag(agent,turn,r.id,'已收回或作廢的啟動許可仍有活動');
        continue;
      }
      if(!r.launchedAt)continue;
      const verified=!!r.proof&&carrying.some(c=>c.proof&&c.receipts?.includes(r.proof.receipt));
      if(verified)add(holders,r.attemptId,{agentId:agent.id,turnId:turn.id});
      const first=carrying.some(c=>c.proof&&c.first&&c.at>=Date.parse(r.launchedAt));
      if(!(first||confirmed(r,agent,turn))||done)continue;
      const byAgent=links.get(r.attemptId)||new Map();links.set(r.attemptId,byAgent);
      const entry=byAgent.get(agent.id)||{agent,record:r,turns:[],verifiedTurn:null,from:Infinity};byAgent.set(agent.id,entry);
      entry.turns.push(turn);entry.from=Math.min(entry.from,turn.at);
      if(verified&&!entry.verifiedTurn)entry.verifiedTurn=turn;
    }
  }
  // The links, never the text, decide which packages a linked agent works on. It is their executor from its first
  // linked turn on, also after the collection; only its turns naming one of them before that stay for the mainline.
  // Real briefs name siblings, often before those have an executor of their own, so a package it names besides its own
  // is no start of it: holding it would stop a sibling dispatched after it from launching. Text decides only for an
  // agent linked to no permit, and every package it names stays for the mainline to verify.
  const entries=[...links.values()].flatMap(m=>[...m.values()]);
  for(const {agent,list} of runs){
    const mine=entries.filter(e=>e.agent.id===agent.id);
    for(const turn of list)for(const id of turn.packages){
      const own=mine.filter(e=>e.record.id===id);
      if(!packages.has(id)||settled(agent,turn,id)||mine.length&&!own.length||own.some(e=>e.turns.includes(turn)||turn.at>=e.from))continue;
      flag(agent,turn,id,own.some(e=>turn.at>=Date.parse(e.record.launchedAt))?'原代理在讀回前已有活動':'平台已開工，查無本次啟動許可');
    }
  }
  for(const [attemptId,byAgent] of links){
    const list=[...byAgent.values()],r=list[0].record;
    // A registered permit has one executor; another agent on it holds deliveries until settled.
    if(r.registeredAt)for(const e of list)if(e.agent.id!==r.observed?.agentId)for(const turn of e.turns)flag(e.agent,turn,r.id,'同一許可有多個執行者，暫停交付');
    matches.set(attemptId,list.map(observation));
  }
  // One entry per package and reason, listing every agent and turn, in the snapshot's package order.
  const issues=[],order=[...packages],rank=id=>order.includes(id)?order.indexOf(id):order.length;
  for(const {id,reason,...turn} of flags){
    let entry=issues.find(i=>i.id===id&&i.reason===reason);
    if(!entry)issues.push(entry={id,reason,agents:[],turns:[]});
    if(!entry.agents.includes(turn.agentId))entry.agents.push(turn.agentId);
    entry.turns.push(turn);
  }
  issues.sort((a,b)=>rank(a.id)-rank(b.id));
  const linked=new Map([...links].map(([k,m])=>[k,[...m.values()].map(e=>({agentId:e.agent.id,turns:e.turns.map(t=>t.id),verified:!!e.verifiedTurn}))]));
  return {matches,issues,holders,carriers,links:linked};
}
// The turns held on one package, one row each with its reason, as messages name them and rulings settle them.
const heldTurns=(issues,id)=>issues.filter(i=>i.id===id).flatMap(i=>i.turns.map(t=>({id,reason:i.reason,...t})));
module.exports={inspect,textOf,heldTurns};
