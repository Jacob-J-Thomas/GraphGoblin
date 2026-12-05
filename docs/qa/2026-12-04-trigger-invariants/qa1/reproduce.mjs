// Windows reproduction: node reproduce.mjs <checkout> <Node22-directory> <new-output-root> <build|editor|backend>
// Dependencies must already be installed. No package manager or installer is called.
import {spawn,execFileSync} from 'node:child_process';
import {readFile,writeFile,mkdir,access} from 'node:fs/promises';
import {join,dirname,resolve,relative} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const source=dirname(fileURLToPath(import.meta.url)),[repoArg,nodeDir,outArg,stage]=process.argv.slice(2),repo=resolve(repoArg),out=resolve(outArg);
const meta=JSON.parse(await readFile(join(source,'summary.json'),'utf8'));
if(execFileSync('C:/Program Files/Git/cmd/git.exe',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8'}).trim()!==meta.head)throw new Error('Wrong immutable target head.');
if(execFileSync('C:/Program Files/Git/cmd/git.exe',['status','--porcelain=v1'],{cwd:repo,encoding:'utf8'}).trim())throw new Error('Use an isolated clean checkout.');
if(!relative(source,out).startsWith('..')||!relative(repo,out).startsWith('..'))throw new Error('Output must be outside the packet and checkout.');
const privateRoot=join(out,'private'),publicRoot=join(out,'public'),home=join(privateRoot,'home'),temp=join(privateRoot,'temp');
await Promise.all([mkdir(home,{recursive:true}),mkdir(temp,{recursive:true}),mkdir(publicRoot,{recursive:true})]);
const env={PATH:[nodeDir,'C:/Program Files/Git/cmd','C:/Windows/System32','C:/Windows'].join(';'),SystemRoot:'C:/Windows',WINDIR:'C:/Windows',COMSPEC:'C:/Windows/System32/cmd.exe',PATHEXT:'.COM;.EXE;.BAT;.CMD',HOME:home,USERPROFILE:home,APPDATA:join(home,'AppData/Roaming'),LOCALAPPDATA:join(home,'AppData/Local'),TEMP:temp,TMP:temp,TMPDIR:temp,PROGRAMFILES:'C:/Program Files','PROGRAMFILES(X86)':'C:/Program Files (x86)',LIVE:'0',CI:'1',NO_COLOR:'1'};
for(const k of Object.keys(env))if(!['LIVE','CI','NO_COLOR','PATHEXT'].includes(k))env[k]=env[k].replaceAll('/','\\');
await Promise.all([mkdir(env.APPDATA,{recursive:true}),mkdir(env.LOCALAPPDATA,{recursive:true})]);
const commands={build:[join(repo,'apps/web/node_modules/vite/bin/vite.js'),'build','--outDir',join(privateRoot,'web-dist')],editor:['--conditions=development','--import',pathToFileURL(join(repo,'apps/web/node_modules/tsx/dist/loader.mjs')).href,join(source,'scripts/editor.mjs'),repo,privateRoot,publicRoot],backend:['--conditions=development','--import',pathToFileURL(join(repo,'apps/api/node_modules/tsx/dist/loader.mjs')).href,join(source,'scripts/backend.mjs'),repo,privateRoot,publicRoot]};
if(!commands[stage])throw new Error('Unknown stage');const logFile=join(privateRoot,stage+'.raw.log');try{await access(logFile);throw new Error('Refusing prior stage output')}catch(e){if(e.code!=='ENOENT')throw e;}
const child=spawn(join(nodeDir,'node.exe'),commands[stage],{cwd:join(repo,'apps/web'),env,windowsHide:true,stdio:['ignore','pipe','pipe']});let log='';for(const stream of [child.stdout,child.stderr])stream.on('data',b=>log+=b.toString());const exit=await new Promise((r,j)=>{child.once('error',j);child.once('exit',r)});await writeFile(logFile,log);
const safe=s=>[repo,out,nodeDir,source].reduce((v,p,i)=>[p,p.replaceAll('\\','/'),p.replaceAll('\\','\\\\')].reduce((a,b)=>a.replaceAll(b,['<checkout>','<output>','<node22>','<packet>'][i]),v),s).replaceAll(/(?<![A-Za-z])[A-Za-z]:[\\/][^\s"<>]+/g,'<absolute-path>');
await writeFile(join(publicRoot,stage+'.log.txt'),safe(log));console.log(JSON.stringify({head:meta.head,stage,exit,allowlisted:true,LIVE:'0',newEvidenceRoot:true}));process.exitCode=exit;
