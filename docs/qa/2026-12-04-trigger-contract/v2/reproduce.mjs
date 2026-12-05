// Run only in an isolated checkout with installed offline dependencies and existing web builds.
// Usage: node reproduce.mjs <checkout> <Node22-directory> <pnpm.exe> <new-evidence-directory>
import {spawn,execFileSync} from 'node:child_process';
import {readFile,writeFile,mkdir,unlink,access} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const [checkoutArg,nodeDirectory,pnpm,evidenceArg]=process.argv.slice(2);
if(!checkoutArg||!nodeDirectory||!pnpm||!evidenceArg)throw new Error('Four arguments required; see script header.');
const checkout=resolve(checkoutArg),evidence=resolve(evidenceArg),here=dirname(fileURLToPath(import.meta.url));
const candidate='5ff050b43a61e180ec99ba89fd75e9a7407f9089';
const git='C:/Program Files/Git/cmd/git.exe';
if(execFileSync(git,['rev-parse','HEAD'],{cwd:checkout,encoding:'utf8'}).trim()!==candidate)throw new Error('Wrong candidate.');
if(execFileSync(git,['status','--porcelain=v1'],{cwd:checkout,encoding:'utf8'}).trim())throw new Error('Checkout must be clean.');
if(process.versions.node.split('.')[0]!=='22')throw new Error('Use supported Node 22.22.2 or later.');
await access(join(checkout,'apps/web/dist/index.html'));
await mkdir(evidence); // Refuse a prior evidence directory; never overwrite previous results.
const privateRoot=join(evidence,'private'),publicRoot=join(evidence,'public'),home=join(privateRoot,'home'),temp=join(privateRoot,'temp');
await Promise.all([mkdir(home,{recursive:true}),mkdir(temp,{recursive:true}),mkdir(publicRoot,{recursive:true})]);
const env={PATH:[nodeDirectory,dirname(pnpm),dirname(git),'C:/Windows/System32','C:/Windows'].join(';'),SystemRoot:'C:/Windows',WINDIR:'C:/Windows',COMSPEC:'C:/Windows/System32/cmd.exe',PATHEXT:'.COM;.EXE;.BAT;.CMD',HOME:home,USERPROFILE:home,APPDATA:join(home,'AppData/Roaming'),LOCALAPPDATA:join(home,'AppData/Local'),TEMP:temp,TMP:temp,TMPDIR:temp,PROGRAMFILES:'C:/Program Files','PROGRAMFILES(X86)':'C:/Program Files (x86)',LIVE:'0',CI:'1',PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN:'false',NO_COLOR:'1'};
for(const key of ['PATH','SystemRoot','WINDIR','COMSPEC','TEMP','TMP','TMPDIR','HOME','USERPROFILE','APPDATA','LOCALAPPDATA','PROGRAMFILES','PROGRAMFILES(X86)'])env[key]=env[key].replaceAll('/','\\');
await Promise.all([mkdir(env.APPDATA,{recursive:true}),mkdir(env.LOCALAPPDATA,{recursive:true})]);
env.PLAYWRIGHT_JSON_OUTPUT_FILE=join(privateRoot,'browser.json');
const overlay=join(checkout,'apps/web/e2e/qa717-native-observation.spec.ts');
const fixture=await readFile(join(here,'scripts/qa717-native-observation.spec.ts.txt'));
await writeFile(overlay,fixture,{flag:'wx'}); // Refuse an existing file.
const args=['--filter','@graphgoblin/web','exec','playwright','test','e2e/trigger-types.spec.ts','e2e/qa717-native-observation.spec.ts','--workers=1','--retries=0','--reporter=list,json','--output='+join(privateRoot,'browser-output')];
let log='',exit,cleanup='not-started';
try{
 const child=spawn(pnpm,args,{cwd:checkout,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
 for(const stream of [child.stdout,child.stderr])stream.on('data',c=>{log+=c.toString()});
 exit=await new Promise((r,j)=>{child.once('error',j);child.once('exit',r)});
}finally{
 if(!(await readFile(overlay)).equals(fixture))throw new Error('Overlay changed; preserve it for inspection.');
 await unlink(overlay);cleanup='owned-overlay-removed';
 await writeFile(join(privateRoot,'browser.raw.log'),log);
 const safe=s=>[checkout,evidence,nodeDirectory].reduce((v,p,i)=>[p,p.replaceAll('\\','/'),p.replaceAll('\\','\\\\')].reduce((x,a)=>x.replaceAll(a,['<checkout>','<evidence>','<node22>'][i]),v),s).replaceAll(/[A-Za-z]:[\\/][^\s"<>]+/g,'<absolute-path>');
 await writeFile(join(publicRoot,'browser.log.txt'),safe(log));
 try{await writeFile(join(publicRoot,'browser.json'),safe(await readFile(env.PLAYWRIGHT_JSON_OUTPUT_FILE,'utf8')))}catch{}
 await writeFile(join(publicRoot,'receipt.json'),JSON.stringify({candidate,exit,cleanup,command:['pnpm',...args.map(safe)],environment:{allowlisted:true,LIVE:'0',inheritedProviderVariables:0,isolatedHome:true,isolatedTemp:true},node:process.versions.node},null,2));
}
process.exitCode=exit??1;
