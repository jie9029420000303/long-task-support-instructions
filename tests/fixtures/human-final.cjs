// Isolated Codex reviewer input for watcher integration tests that close a real run through the CLI.
const fs=require('node:fs'), path=require('node:path');
const {execFileSync}=require('node:child_process');
module.exports=function finalHuman({scripts,run,env,log,revision,script,result,expected,actual}) {
  const input=path.join(run,'test-human-qa.json');
  fs.writeFileSync(input,JSON.stringify({revision,script,result,steps:[{expected,actual,status:'PASS'}]}));
  const ticket=JSON.parse(execFileSync(process.execPath,[path.join(scripts,'supervise.cjs'),'human-qa',run,input],{env,encoding:'utf8'}));
  fs.appendFileSync(log,JSON.stringify({type:'event_msg',timestamp:new Date().toISOString(),payload:{type:'user_message',message:ticket.choice}})+'\n');
  return {id:ticket.id};
};
