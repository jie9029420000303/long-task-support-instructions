'use strict';
// Run as the worker's first command. A worker may attest only its current
// directory and version. Its actual identity comes from the parent's logs.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const need=(ok,msg)=>{if(!ok)throw Error(msg);};
function version(binding,item,workdir){
  const cwd=fs.realpathSync(workdir);
  need((binding.allowedRoots||[]).some(p=>{const r=fs.realpathSync(p);return r===cwd||cwd.startsWith(r+path.sep);}),
    '工作區不在授權路徑');
  const base=item.workspace.base;
  if(/^sha256:[a-f0-9]{64}$/.test(base)){
    const file=item.versionFile;
    need(file&&path.isAbsolute(file)&&fs.realpathSync(file).startsWith(cwd+path.sep),'非 Git 工作區須指定區內 versionFile 原件');
    need('sha256:'+crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')===base,'版本原件已變更');
    return base;
  }
  const env={...process.env};
  for(const key of Object.keys(env))if(key.startsWith('GIT_'))delete env[key];
  const head=require('node:child_process').execFileSync('git',['rev-parse','--verify','HEAD'],{cwd,env,timeout:10000,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  need(head===base,'工作區版本不符 '+base);
  return head;
}
module.exports={version};
if(require.main===module){
  // Collect V4 measurements once the proof is durable. A collection failure only leaves a retry record.
  process.once('exit',()=>{require('./telemetry-hook.cjs').capture(process.argv[2]);});
  try{
    const [run,attempt]=process.argv.slice(2);
    need(path.isAbsolute(run||'')&&attempt,'action-proof.cjs ABSOLUTE_RUN ATTEMPT');
    console.log(JSON.stringify(require('./action-reservations.cjs').proof(run,attempt,process.cwd())));
  }catch(error){console.error(error.message);process.exitCode=1;}
}
