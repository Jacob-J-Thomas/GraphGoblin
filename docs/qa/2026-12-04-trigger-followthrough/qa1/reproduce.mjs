import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {mkdir,writeFile,access} from 'node:fs/promises';
import {join,dirname,resolve,isAbsolute,relative,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const packet=dirname(fileURLToPath(import.meta.url)),[repoArg,nodeArg,outArg,stage='all']=process.argv.slice(2);
if(!repoArg||!nodeArg||!outArg)throw new Error('Usage: node reproduce.mjs <checkout> <node22-directory> <fresh-output-directory> [all|build|editor|backend]');
const repo=resolve(repoArg),nodeDir=resolve(nodeArg),out=resolve(outArg),head='dbad15e69f37d10a7d4df0266938e46c5c6ca14b';
const contains=(root,path)=>{const r=relative(root,path);return !r||(!r.startsWith('..'+sep)&&r!=='..'&&!isAbsolute(r));};
assert(!contains(repo,out)&&!contains(packet,out),'Output must be outside checkout and packet');
assert.equal(execFileSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8'}).trim(),head);
assert.equal(execFileSync('git',['status','--porcelain=v1'],{cwd:repo,encoding:'utf8'}).trim(),'');
assert.equal(execFileSync(join(nodeDir,'node.exe'),['--version'],{encoding:'utf8'}).trim().split('.')[0],'v22');
const privateRoot=join(out,'private'),publicRoot=join(out,'public'),home=join(privateRoot,'home'),temp=join(privateRoot,'temp');
await Promise.all([mkdir(home,{recursive:true}),mkdir(temp,{recursive:true}),mkdir(publicRoot,{recursive:true})]);
const env={PATH:[nodeDir,'C:/Program Files/Git/cmd','C:/Windows/System32','C:/Windows'].join(';'),SystemRoot:'C:/Windows',WINDIR:'C:/Windows',COMSPEC:'C:/Windows/System32/cmd.exe',PATHEXT:'.COM;.EXE;.BAT;.CMD',HOME:home,USERPROFILE:home,APPDATA:join(home,'AppData/Roaming'),LOCALAPPDATA:join(home,'AppData/Local'),TEMP:temp,TMP:temp,TMPDIR:temp,PROGRAMFILES:'C:/Program Files','PROGRAMFILES(X86)':'C:/Program Files (x86)',LIVE:'0',CI:'1',NO_COLOR:'1'};
for(const k of Object.keys(env))if(!['LIVE','CI','NO_COLOR','PATHEXT'].includes(k))env[k]=env[k].replaceAll('/','\\');
await Promise.all([mkdir(env.APPDATA,{recursive:true}),mkdir(env.LOCALAPPDATA,{recursive:true})]);
const safe=s=>[repo,nodeDir,out,packet].reduce((v,p,i)=>[p,p.replaceAll('\\','/'),p.replaceAll('\\','\\\\')].reduce((a,b)=>a.replaceAll(b,['<checkout>','<node22>','<output>','<packet>'][i]),v),s).replaceAll(/(?<![A-Za-z])[A-Za-z]:[\\/][^\s"<>]+/g,'<absolute-path>');
const stages={build:[join(repo,'apps/web/node_modules/vite/bin/vite.js'),'build','--outDir',join(privateRoot,'web-dist')],editor:['--conditions=development','--import',pathToFileURL(join(repo,'apps/web/node_modules/tsx/dist/loader.mjs')).href,join(packet,'scripts/editor.mjs'),repo,privateRoot,publicRoot,head],backend:['--conditions=development','--import',pathToFileURL(join(repo,'apps/api/node_modules/tsx/dist/loader.mjs')).href,join(packet,'scripts/backend.mjs'),repo,privateRoot,publicRoot,head]};
if(process.argv[6])stages.backend.push(process.argv[6]);
const selected=stage==='all'?['build','editor','backend']:[stage];assert(selected.every(s=>stages[s]),'Unknown stage');
for(const name of selected){
 const rawFile=join(privateRoot,name+'.raw.log');try{await access(rawFile);throw new Error('Prior stage evidence exists; use separate fresh output for a new attempt')}catch(e){if(e.code!=='ENOENT')throw e;}
 const startedAt=new Date().toISOString(),child=spawn(join(nodeDir,'node.exe'),stages[name],{cwd:join(repo,'apps/web'),env,windowsHide:true,stdio:['ignore','pipe','pipe']});let log='';for(const stream of [child.stdout,child.stderr])stream.on('data',b=>log+=b.toString());const exit=await new Promise((r,j)=>{child.once('error',j);child.once('exit',r)});await writeFile(rawFile,log);await writeFile(join(publicRoot,name+'.log.txt'),safe(log));const receipt={stage:name,head,startedAt,finishedAt:new Date().toISOString(),exit,command:['node',...stages[name]].map(safe),environment:{allowlisted:true,LIVE:'0',inheritedProviderVariables:0,isolatedHome:true,isolatedTemp:true,directInstalledTool:true,noPackageManager:true}};await writeFile(join(publicRoot,name+'-receipt.json'),JSON.stringify(receipt,null,2));console.log(JSON.stringify(receipt));console.log(safe(log));if(exit){process.exitCode=1;if(name==='build')break;}
}
