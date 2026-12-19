#!/usr/bin/env node
// The watcher rewrites daemon-state.json whole on every save, and two of its fields only grow: resolved keeps every
// processed event with its full content, supervisorWake every wake of the supervisor. Workspace E's file reached 11.5 MB
// on 2026-11-30, 52% of it older than seven days, inside the Google Drive folder that uploads it whole each time. Their
// readers only look up recent events (a decision sent again, the last three for status), so entries older than seven
// days move to an append-only daemon-state-archive.jsonl beside it, at the watcher's start and once an hour (Jay
// 2026-11-30 item 3 A). Kept: the pending event, and decisions a reader still uses whatever their age (inForce).
// seen and messages stay whole: the turn reader and handoff use seen to know what is new, and messages stops resends.
'use strict';
const fs=require('node:fs'),path=require('node:path');
const KEEP_MS=7*24*60*60*1000,EVERY_MS=60*60*1000,FILE='daemon-state-archive.jsonl';
const latest=values=>{const times=values.map(value=>typeof value==='number'?value:Date.parse(value)).filter(Number.isFinite);return times.length?Math.max(...times):null;};
function due(state,now=Date.now()){return !(now-(state.stateArchivedAt||0)<EVERY_MS);}
// Decisions still in force: an old one that carries pendingApprovals (pending-decisions legacy), and an expert model
// ruling until seven days after a newer ruling in this file replaced it. expert-route.cjs reads the ruling in force, and
// the ones recent experts started under, from this file (#047: archived on day 8, the case's ruling silently lapsed).
// Past the seven days a state file thus keeps at most one ruling, the newest not marked obsolete.
function inForce(resolved,cut){
  const kept=new Set(),rulings=[];
  for(const [id,item] of Object.entries(resolved||{})){
    if(Array.isArray(item?.decision?.pendingApprovals)&&item.decision.pendingApprovals.length)kept.add(id);
    const ruling=item?.decision?.expertModel&&require('./expert-route.cjs').rulingOf(id,item);
    if(ruling&&!ruling.obsolete)rulings.push([id,ruling.choice.at]);
  }
  for(const [id,at] of rulings)if(!rulings.some(([,later])=>later>at&&later<cut))kept.add(id);
  return kept;
}
function trim(run,state,now=Date.now()){
  state.stateArchivedAt=now;
  const cut=now-KEEP_MS,rows=[],pendingId=state.pending?.id,kept=inForce(state.resolved,cut);
  for(const [id,item] of Object.entries(state.resolved||{})){
    const at=latest([item?.event?.at,item?.event?.writtenAt]);
    if(at===null||at>=cut||id===pendingId||kept.has(id))continue;
    rows.push({field:'resolved',id,at,value:item});
  }
  for(const [id,item] of Object.entries(state.supervisorWake||{})){
    const at=latest([item?.deliveredAt,item?.modelStartedAt,item?.wakeSentAt]);
    if(at===null||at>=cut||id===pendingId)continue;
    rows.push({field:'supervisorWake',id,at,value:item});
  }
  if(!rows.length)return 0;
  // Written before the entries leave the state: a crash in between leaves a duplicate line, never a lost entry.
  const archivedAt=new Date(now).toISOString();
  require('./telemetry-hook.cjs').append(path.join(run,FILE),rows.map(row=>JSON.stringify({archivedAt,field:row.field,id:row.id,at:new Date(row.at).toISOString(),value:row.value})).join('\n')+'\n');
  for(const row of rows)delete state[row.field][row.id];
  return rows.length;
}
module.exports={FILE,KEEP_MS,due,trim};
