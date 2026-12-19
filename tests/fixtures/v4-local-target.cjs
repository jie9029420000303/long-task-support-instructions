#!/usr/bin/env node
'use strict';
// Installed inside the temporary test root only. The file containing the runnable
// app is the artifact. The target computes its digest and executes its own copy.
const fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const f=name=>path.join(__dirname,name);
const digest=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const request=JSON.parse(fs.readFileSync(0,'utf8')),op=process.argv[2];
const {commit,target,environment,attemptId,artifact,challenge}=request;
const out={ok:true,target,environment,challenge};
const cfg=JSON.parse(fs.readFileSync(f('test.json')));
assert.equal(target,'local');assert.equal(environment,'sandbox');
const deployed=f('target.cjs'),receipt=f('receipt.json');
const entry={op,attemptId,at:new Date().toISOString()};
try{
  if(op==='build'){
    const src=execFileSync('tar',['-xOf',request.sourceArchive,'app.cjs'],{encoding:'utf8',timeout:5000});
    fs.writeFileSync(artifact,'// '+commit+'\n'+src,{flag:'wx'});
    out.commit=commit;
  }else if(op==='preflight'){
    assert.equal(digest(artifact),request.artifactSha256);
    execFileSync(process.execPath,['--check',artifact],{timeout:5000});
  }else if(op==='deploy'){
    require(path.join(cfg.scripts,'deployment.cjs')).claim(request);
    let status='success';
    try{
      // The retry case intentionally collides with a pre-existing target.
      fs.copyFileSync(artifact,deployed,fs.constants.COPYFILE_EXCL);
    }catch(error){
      if(error.code!=='EEXIST')throw error;
      status='failure';entry.error=error.code;
    }
    fs.writeFileSync(receipt,JSON.stringify({status,attemptId,commit,artifactSha256:digest(artifact)}));
  }else if(op==='readback'){
    assert.ok(!commit&&!request.artifactSha256);
    if(fs.existsSync(f('offline.flag')))throw Error('Target is disconnected');
    Object.assign(out,JSON.parse(fs.readFileSync(receipt)));
    if(out.status==='success'){
      out.commit=fs.readFileSync(deployed,'utf8').split('\n')[0].slice(3);
      out.artifactSha256=digest(deployed);
    }
  }else throw Error(op);
  console.log(JSON.stringify(out));
}catch(e){entry.error=e.stack;process.exitCode=1;}
finally{fs.appendFileSync(f('target.jsonl'),JSON.stringify(entry)+'\n');}
