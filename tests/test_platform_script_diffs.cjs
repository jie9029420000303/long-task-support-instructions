'use strict';
// The two platforms' supervisor scripts may differ only where the Claude Code skill's references/待對齊Codex清單.md says so
// (Jay 2026-12-19:「先以codex版本符合設計為主，Claude code版本先不改，登記差異，未來我要使用Claude code發動技能時再提醒我修正對齊codex」).
// One JSON block in that list is the only record. A difference it does not name, a name whose two copies are the same
// again, a script that no longer exists, or an item number the list does not have fails here, so the record cannot
// drift from the code. platform is a script each platform keeps its own way, pending waits to be aligned (each names the
// list items it waits on), codexOnly and claudeCodeOnly exist on one side only.
// Each platform and pending entry also keeps the sha256 of both copies (null where one side has none), so a new difference
// inside an already registered script fails too (independent check V23-8). After checking whether Claude Code should
// follow the change, `node tests/test_platform_script_diffs.cjs --rehash` writes the current hashes and nothing else.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const ROOT=path.resolve(__dirname,'..');
const CODEX=path.join(ROOT,'codex/.agents/skills/long-task-supervisor'),CLAUDE=path.join(ROOT,'claude-code/.claude/skills/long-task-supervisor');
const LIST=path.join(CLAUDE,'references','待對齊Codex清單.md');
const KINDS=['platform','pending','codexOnly','claudeCodeOnly'];
// Where a script may be registered, by what the two folders hold.
const ALLOWED={differs:['platform','pending'],same:[],codexOnly:['codexOnly','pending'],claudeCodeOnly:['claudeCodeOnly','pending']};
const HASHED=['platform','pending'],REHASH='node tests/test_platform_script_diffs.cjs --rehash';
const hashOf=file=>fs.existsSync(file)&&fs.statSync(file).isFile()?crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'):null;
const hashes=(codexDir,claudeDir,name)=>({codex:hashOf(path.join(codexDir,name)),claudeCode:hashOf(path.join(claudeDir,name))});

function parse(text){
  const blocks=[...text.matchAll(/^```json\n([\s\S]*?)\n```$/gm)];
  assert.equal(blocks.length,1,'one JSON block in the whole list is the only record');
  const section=text.split(/^## 兩平台程式差異登記$/m)[1];
  assert.ok(section&&section.includes(blocks[0][0]),'the block sits in the 兩平台程式差異登記 section');
  const items=new Set([...text.matchAll(/^### (\d+)\. /gm)].map(match=>Number(match[1])));
  return {record:JSON.parse(blocks[0][1]),items};
}
// Every finding at once, so one run shows the whole gap.
function audit(codexDir,claudeDir,record,items){
  const scripts=dir=>new Set(fs.readdirSync(dir).filter(name=>fs.statSync(path.join(dir,name)).isFile()));
  const codex=scripts(codexDir),claude=scripts(claudeDir),problems=[],kinds=new Map();
  for(const kind of KINDS){
    const entries=record?.[kind];
    if(!entries||typeof entries!=='object'||Array.isArray(entries)){problems.push(kind+' is missing');continue;}
    for(const [name,entry] of Object.entries(entries)){
      if(kinds.has(name))problems.push(name+' is registered as both '+kinds.get(name)+' and '+kind);
      kinds.set(name,kind);
      if(typeof entry?.reason!=='string'||!entry.reason.trim())problems.push(name+' has no reason');
      const refs=entry?.items??[];
      if(!Array.isArray(refs))problems.push(name+' items is not a list');
      else{
        if(kind==='pending'&&!refs.length)problems.push(name+' is pending without the list item it waits on');
        for(const n of refs)if(!items.has(n))problems.push(name+' names item '+n+', which the list does not have');
      }
      if(HASHED.includes(kind)){
        const now=hashes(codexDir,claudeDir,name),then=entry?.sha256;
        if(!then||typeof then!=='object')problems.push(name+' has no sha256 of its two copies, run '+REHASH);
        else for(const [side,label] of [['codex','Codex'],['claudeCode','Claude Code']])if(then[side]!==now[side])
          problems.push(name+' changed in '+label+' since it was registered. Check whether Claude Code should follow this change: if so add an item to the list and name it in items, if not update the reason. Then run '+REHASH);
      }
    }
  }
  for(const name of [...new Set([...codex,...claude])].sort()){
    const both=codex.has(name)&&claude.has(name),kind=kinds.get(name);
    const where=!both?(codex.has(name)?'codexOnly':'claudeCodeOnly'):
      fs.readFileSync(path.join(codexDir,name)).equals(fs.readFileSync(path.join(claudeDir,name)))?'same':'differs';
    if(where==='same'){if(kind)problems.push(name+' is the same on both platforms but still registered as '+kind);}
    else if(!kind)problems.push(name+' '+(where==='differs'?'differs between the platforms':'is only in '+(where==='codexOnly'?'Codex':'Claude Code'))+' and is not registered');
    else if(!ALLOWED[where].includes(kind))problems.push(name+' is registered as '+kind+' but is '+where);
  }
  for(const [name,kind] of kinds)if(!codex.has(name)&&!claude.has(name))problems.push(name+' is registered as '+kind+' but no longer exists');
  return problems;
}
// Writes the current sha256 of both copies into every platform and pending entry. The block is kept in JSON.stringify's
// two-space layout, so nothing else in the list changes.
function rehash(list=LIST,codexDir=path.join(CODEX,'scripts'),claudeDir=path.join(CLAUDE,'scripts')){
  const text=fs.readFileSync(list,'utf8'),blocks=[...text.matchAll(/^```json\n([\s\S]*?)\n```$/gm)];
  if(blocks.length!==1)throw Error('one JSON block in the whole list is the only record, found '+blocks.length);
  const record=JSON.parse(blocks[0][1]),changed=[];
  for(const kind of HASHED)for(const [name,entry] of Object.entries(record[kind]||{})){
    const now=hashes(codexDir,claudeDir,name);
    if(JSON.stringify(entry.sha256)!==JSON.stringify(now)){entry.sha256=now;changed.push(name);}
  }
  fs.writeFileSync(list,text.replace(blocks[0][0],()=>'```json\n'+JSON.stringify(record,null,2)+'\n```'));
  return changed;
}
if(process.argv.includes('--rehash')){
  const changed=rehash();
  console.log(changed.length?'sha256 written for '+changed.join(', '):'every sha256 is already current');
  process.exit(0);
}

test('every difference between the two platforms\' supervisor scripts is registered, and nothing else is',()=>{
  const {record,items}=parse(fs.readFileSync(LIST,'utf8'));
  assert.deepEqual(audit(path.join(CODEX,'scripts'),path.join(CLAUDE,'scripts'),record,items),[]);
});

test('the audit fails on a difference left unregistered and on a registration whose two copies are the same again',t=>{
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'lt23-script-diffs-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const codex=path.join(root,'codex'),claude=path.join(root,'claude');fs.mkdirSync(codex);fs.mkdirSync(claude);
  for(const [folder,name,body] of [[codex,'same.cjs','a'],[claude,'same.cjs','a'],[codex,'differs.cjs','a'],[claude,'differs.cjs','b'],[codex,'codex.cjs','a'],[claude,'claude.cjs','a']])
    fs.writeFileSync(path.join(folder,name),body);
  const empty={platform:{},pending:{},codexOnly:{},claudeCodeOnly:{}};
  assert.deepEqual(audit(codex,claude,empty,new Set([1])),['claude.cjs is only in Claude Code and is not registered','codex.cjs is only in Codex and is not registered',
    'differs.cjs differs between the platforms and is not registered']);
  const hashed=(name,entry)=>({...entry,sha256:hashes(codex,claude,name)});
  const stale={platform:{'same.cjs':hashed('same.cjs',{reason:'r'}),'differs.cjs':hashed('differs.cjs',{reason:'r'})},
    pending:{'codex.cjs':hashed('codex.cjs',{reason:'r',items:[9]}),'gone.cjs':hashed('gone.cjs',{reason:'r',items:[]})},
    codexOnly:{'claude.cjs':{reason:'r'}},claudeCodeOnly:{}};
  assert.deepEqual(audit(codex,claude,stale,new Set([1])),['codex.cjs names item 9, which the list does not have','gone.cjs is pending without the list item it waits on',
    'claude.cjs is registered as codexOnly but is claudeCodeOnly','same.cjs is the same on both platforms but still registered as platform','gone.cjs is registered as pending but no longer exists']);
  assert.deepEqual(audit(codex,claude,{...empty,platform:{'differs.cjs':hashed('differs.cjs',{reason:' '})},codexOnly:{'codex.cjs':{reason:'r'}},claudeCodeOnly:{'claude.cjs':{reason:'r'}}},new Set()),
    ['differs.cjs has no reason']);
});

// Before, a new difference inside a script already registered passed unnoticed (independent check V23-8).
test('a registered script that changes on either side fails until the change is checked and the hashes are written again',t=>{
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'lt23-script-hashes-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const codex=path.join(root,'codex'),claude=path.join(root,'claude');fs.mkdirSync(codex);fs.mkdirSync(claude);
  for(const [folder,name,body] of [[codex,'differs.cjs','a'],[claude,'differs.cjs','b'],[codex,'codex.cjs','a'],[claude,'claude.cjs','a']])
    fs.writeFileSync(path.join(folder,name),body);
  const record={platform:{'differs.cjs':{reason:'r'}},pending:{'codex.cjs':{reason:'r',items:[1]}},codexOnly:{},claudeCodeOnly:{'claude.cjs':{reason:'r'}}};
  const list=path.join(root,'清單.md'),prose='# 清單\n\n### 1. 一項\n\n說明不動。\n\n## 兩平台程式差異登記\n\n';
  fs.writeFileSync(list,prose+'```json\n'+JSON.stringify(record,null,2)+'\n```\n\n結尾不動。\n');
  const current=()=>parse(fs.readFileSync(list,'utf8')).record;
  assert.deepEqual(audit(codex,claude,current(),new Set([1])),['differs.cjs has no sha256 of its two copies, run '+REHASH,'codex.cjs has no sha256 of its two copies, run '+REHASH]);
  assert.deepEqual(rehash(list,codex,claude),['differs.cjs','codex.cjs']);
  assert.deepEqual(audit(codex,claude,current(),new Set([1])),[]);
  const text=fs.readFileSync(list,'utf8'),strip=value=>JSON.parse(JSON.stringify(value,(key,inner)=>key==='sha256'?undefined:inner));
  assert.ok(text.startsWith(prose)&&text.endsWith('\n```\n\n結尾不動。\n'),'the prose around the block is untouched');
  assert.deepEqual(strip(current()),record,'only the hashes were added');
  assert.deepEqual(current().pending['codex.cjs'].sha256,{codex:hashes(codex,claude,'codex.cjs').codex,claudeCode:null});
  fs.appendFileSync(path.join(codex,'differs.cjs'),'\n// one more line');fs.writeFileSync(path.join(claude,'codex.cjs'),'now on both');
  const asked=(name,side)=>name+' changed in '+side+' since it was registered. Check whether Claude Code should follow this change: if so add an item to the list and name it in items, if not update the reason. Then run '+REHASH;
  assert.deepEqual(audit(codex,claude,current(),new Set([1])),[asked('differs.cjs','Codex'),asked('codex.cjs','Claude Code')]);
  assert.deepEqual(rehash(list,codex,claude),['differs.cjs','codex.cjs']);
  assert.deepEqual(audit(codex,claude,current(),new Set([1])),[]);
  assert.deepEqual(rehash(list,codex,claude),[],'nothing left to write');
});

test('the Claude Code supervisor tells Jay at the start that items still wait to be aligned with Codex, and the list says what each needs',()=>{
  const text=fs.readFileSync(LIST,'utf8'),{record,items}=parse(text);
  const skill=fs.readFileSync(path.join(CLAUDE,'SKILL.md'),'utf8').split('\n');
  const title=skill.indexOf('# 長任務監督（Claude Desktop Code）'),line=skill.slice(title+1).find(row=>row.trim());
  assert.ok(title>0,'the title is where the reminder goes under');
  const link=/\[待對齊 Codex 清單\]\((references\/待對齊Codex清單\.md)\)/.exec(line||'');
  if(Object.keys(record.pending).length){
    assert.ok(link,'the first line under the title points to the list: '+line);
    assert.ok(fs.existsSync(path.join(CLAUDE,link[1])),'the link resolves');
    assert.ok((line.match(/。/g)||[]).length<=2,'two sentences at most');
    assert.match(line,/開工時先告訴 Jay/);
  }
  assert.match(text,/先以codex版本符合設計為主，Claude code版本先不改，登記差異，未來我要使用Claude code發動技能時再提醒我修正對齊codex/);
  // Each item says what Codex has, which files, why this version did not align and what aligning takes.
  const sections=text.split(/^### /m).slice(1).filter(part=>/^\d+\. /.test(part));
  assert.equal(sections.length,items.size);
  for(const part of sections){
    const name=part.split('\n')[0];
    assert.match(part,/Codex 版/,name);assert.match(part,/涉及/,name);assert.match(part,/沒對齊/,name);assert.match(part,/對齊時/,name);
  }
  for(const entry of Object.values(record.pending))for(const n of entry.items)assert.ok(items.has(n));
});

