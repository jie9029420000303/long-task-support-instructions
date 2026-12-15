// Long tasks consume a per-task receipt. No knowledge-base layout or list of
// domains belongs to the caller. Legacy record paths remain readable.
'use strict';
const fs=require('node:fs'),path=require('node:path');
const text=x=>typeof x==='string'&&x.trim();
const need=(b,m)=>{if(!b)throw Error(m);};
function desk(input,platform){
  if(!input)return null;
  need(text(input.authorization)&&text(input.id)&&path.isAbsolute(input.root||'')&&fs.statSync(input.root).isDirectory(),'專家對話須附授權、識別與本案紀錄資料夾');
  return {id:input.id,root:fs.realpathSync(input.root),authorization:input.authorization,platform};
}
function validate(input,records,mode,binding){
  const q=input.consultation;
  need(q?.mode===mode&&text(q.questionId)&&records.length&&records.every(r=>r.body.includes(q.questionId)),'需對應本題的 '+mode+' 諮詢完成紀錄');
  if(binding?.expertDesk)need(q.deskId===binding.expertDesk.id,'專家回覆不屬本案');
  if(mode==='single'){
    need(records.length===1&&text(q.domain)&&records[0].body.includes(q.domain)&&!records[0].counter&&text(q.counterexample)&&text(q.method),'第 2、4 次只問一位領域專家，附反例與驗法');
  }else{
    need(records.some(r=>r.counter)&&records.some(r=>!r.counter)&&text(q.assistance),'完整諮詢須有領域專家、協答及反證紀錄');
    if(input.candidates?.length||input.components?.length||input.decision)
      need(text(q.recommendation)&&records.some(r=>!r.counter&&r.body.includes(q.recommendation)),'完整諮詢有方案時須引用整合推薦');
  }
  return q;
}
// Recognise actual shell tools, not a sentence in an answer or a quoted example.
function gh(row){
  const p=row.payload,commands=[];
  if(p?.type==='function_call'&&['exec_command','shell_command','shell'].includes(p.name)){
    try{const a=JSON.parse(p.arguments);commands.push(a.cmd||a.command);}catch{}
  }
  if(p?.type==='custom_tool_call'&&p.name==='exec'){
    for(const m of String(p.input).matchAll(/\btools\.exec_command\(\s*\{[^{}]*?\bcmd\s*:\s*(["'\x60])((?:\\.|(?!\1)[^\\])*)\1/g))commands.push(m[2]);
  }
  if(row.type==='assistant')for(const b of row.message?.content||[])if(b.type==='tool_use'&&b.name==='Bash')commands.push(b.input?.command);
  for(let cmd of commands){
    if(Array.isArray(cmd))cmd=cmd.at(-1);
    if(typeof cmd!=='string')continue;
    if(/^\s*(?:\/\S+\/)?gh\s+(?:search\s+(?:code|repos|issues|prs|commits)\s+\S|api\s+(?:(?:-X\s*GET|--method[= ]GET|--paginate)\s+)*['"]?\/?search\/(?:repositories|issues|code|commits|users|topics)(?:\?|['"\s]))/m.test(cmd))
      return {call:p?.call_id||row.message?.content?.find(b=>b.name==='Bash'&&b.input?.command===cmd)?.id,queries:['github '+cmd.slice(0,300)]};
  }
  return null;
}
function outputs(row){
  const p=row.payload;
  if(['function_call_output','custom_tool_call_output'].includes(p?.type))return [[p.call_id,JSON.stringify(p.output)]];
  return (Array.isArray(row.message?.content)?row.message.content:[]).filter(b=>b.type==='tool_result'&&!b.is_error).map(b=>[b.tool_use_id,JSON.stringify(b.content)]);
}
module.exports={desk,validate,gh,outputs};
