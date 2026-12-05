import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const packet=dirname(fileURLToPath(import.meta.url));
const checkout=resolve(process.argv[2] ?? '../GraphGoblin');
const nodeBin=process.argv[3];
const pnpm=process.argv[4];
const stage=process.argv[5];
const attempt=process.argv[6] ?? 'initial';
const label=attempt==='initial'?stage:stage+'-'+attempt;
if(!nodeBin || !pnpm || !stage) throw new Error('usage: node run-stage.mjs <checkout> <Node22-directory> <pnpm-executable> <stage>');
const scratch=join(dirname(packet),'qa-private-v1');
const home=join(scratch,'home'); const temp=join(scratch,'temp');
await Promise.all([mkdir(home,{recursive:true}),mkdir(temp,{recursive:true}),mkdir(join(packet,'logs'),{recursive:true})]);
const env={PATH:[nodeBin,dirname(pnpm),'C:/Program Files/Git/cmd','C:/Windows/System32','C:/Windows'].join(';'),SystemRoot:'C:/Windows',WINDIR:'C:/Windows',COMSPEC:'C:/Windows/System32/cmd.exe',TEMP:temp,TMP:temp,TMPDIR:temp,HOME:home,USERPROFILE:home,APPDATA:join(home,'AppData/Roaming'),LOCALAPPDATA:join(home,'AppData/Local'),PROGRAMFILES:'C:/Program Files','PROGRAMFILES(X86)':'C:/Program Files (x86)',LIVE:'0',CI:'1',PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN:'false',GG_QA_PACKET:packet,GG_QA_SCRATCH:scratch,NO_COLOR:'1',FORCE_COLOR:'0'};
env.PATHEXT='.COM;.EXE;.BAT;.CMD';
for(const key of ['PATH','SystemRoot','WINDIR','COMSPEC','TEMP','TMP','TMPDIR','HOME','USERPROFILE','APPDATA','LOCALAPPDATA','PROGRAMFILES','PROGRAMFILES(X86)'])env[key]=env[key].replaceAll('/','\\');
await Promise.all([mkdir(env.APPDATA,{recursive:true}),mkdir(env.LOCALAPPDATA,{recursive:true})]);
const specs={
 probe:['exec','node','-e','const cp=require("node:child_process"); for(const args of [["/d","/s","/c","where node"],["/d","/s","/c","node --version"]]){const x=cp.spawnSync(process.env.COMSPEC,args,{encoding:"utf8"}); console.log(JSON.stringify({args,status:x.status,stdout:x.stdout,stderr:x.stderr}));}'],
 build:['--filter','@graphgoblin/web','build'],
 api:['--filter','@graphgoblin/api','exec','vitest','run','src/inactive-triggers.test.ts','src/triggers.test.ts','src/triggers/github-recipe.test.ts','src/qa717-independent.test.ts','--maxWorkers=1','--reporter=verbose','--reporter=json','--outputFile='+join(scratch,'api.json')],
 contracts:['--filter','@graphgoblin/contracts','exec','vitest','run','src/inactive-triggers.test.ts','src/schemas.test.ts','src/trigger-integrations.test.ts','--maxWorkers=1','--reporter=verbose','--reporter=json','--outputFile='+join(scratch,'contracts.json')],
 domain:['--filter','@graphgoblin/domain','exec','vitest','run','src/chat.test.ts','src/portable.test.ts','--maxWorkers=1','--reporter=verbose','--reporter=json','--outputFile='+join(scratch,'domain.json')],
 portable:['--filter','@graphgoblin/domain','exec','vitest','run','src/loop-io.test.ts','--maxWorkers=1','--reporter=verbose','--reporter=json','--outputFile='+join(scratch,'portable.json')],
 engine:['--filter','@graphgoblin/engine','exec','vitest','run','src/scheduled-task.test.ts','src/session-policy.test.ts','--maxWorkers=1','--reporter=verbose','--reporter=json','--outputFile='+join(scratch,'engine.json')],
 history:['--filter','@graphgoblin/engine','exec','vitest','run','src/own-session.test.ts','src/chat-admission.test.ts','--maxWorkers=1','--reporter=verbose','--reporter=json','--outputFile='+join(scratch,'history.json')],
 cron:['--filter','@graphgoblin/infrastructure','exec','vitest','run','src/scheduler/cron-scheduler.test.ts','src/sqlite/triggers.test.ts','--maxWorkers=1','--reporter=verbose','--reporter=json','--outputFile='+join(scratch,'cron.json')],
 manual:['--filter','@graphgoblin/api','exec','vitest','run','src/chat.test.ts','--maxWorkers=1','--reporter=verbose','--reporter=json','--outputFile='+join(scratch,'manual.json')],
 infrastructure:['--filter','@graphgoblin/infrastructure','exec','vitest','run','src/sqlite/chat.test.ts','src/sqlite/schedules.test.ts','src/scheduler/cron.test.ts','--maxWorkers=1','--reporter=verbose','--reporter=json','--outputFile='+join(scratch,'infrastructure.json')],
 web:['--filter','@graphgoblin/web','exec','vitest','run','src/editor/TriggerTypePicker.test.tsx','src/editor/TriggerPresets.test.tsx','--maxWorkers=1','--reporter=verbose','--reporter=json','--outputFile='+join(scratch,'web.json')],
 tooling:['--filter','@graphgoblin/tooling','exec','vitest','run','scripts/node-reference.test.mjs','--maxWorkers=1','--reporter=verbose','--reporter=json','--outputFile='+join(scratch,'tooling.json')],
 browser:['--filter','@graphgoblin/web','exec','playwright','test','e2e/trigger-types.spec.ts','--workers=1','--retries=0','--reporter=list,json','--output='+join(scratch,'browser-output')],
 'browser-independent':['--filter','@graphgoblin/web','exec','playwright','test','e2e/qa717-independent.spec.ts','--workers=1','--retries=0','--reporter=list,json','--output='+join(scratch,'browser-independent-output')],
 'browser-independent-fixed':['--filter','@graphgoblin/web','exec','playwright','test','e2e/qa717-independent.spec.ts','--workers=1','--retries=0','--reporter=list,json','--output='+join(scratch,'browser-independent-fixed-output')],
 docs:['check:docs'],
 diagrams:['check:diagrams']
};
if(!specs[stage]) throw new Error('unknown stage');
if(stage.startsWith('browser'))env.PLAYWRIGHT_JSON_OUTPUT_FILE=join(scratch,stage+'.json');
const start=new Date().toISOString();let output='';
const child=spawn(pnpm,specs[stage],{cwd:checkout,env,stdio:['ignore','pipe','pipe'],windowsHide:true});
for(const stream of [child.stdout,child.stderr])stream.on('data',c=>{output+=c.toString()});
const exit=await new Promise((r,j)=>{child.once('error',j);child.once('exit',r)});
await writeFile(join(scratch,label+'.raw.log'),output);
const safe=s=>[checkout,scratch,nodeBin,packet].reduce((v,p,i)=>[p,p.replaceAll('/','\\'),p.replaceAll('\\','/'),p.replaceAll('\\','\\\\')].reduce((x,a)=>x.replaceAll(a,['<checkout>','<private-scratch>','<node22>','<packet>'][i]),v),s).replaceAll(/[A-Za-z]:[\\/][^\s"<>]+/g,'<absolute-path>');
await writeFile(join(packet,'logs',label+'.log.txt'),safe(output));
let summary={stage,attempt,startedAt:start,finishedAt:new Date().toISOString(),exit,command:['pnpm',...specs[stage]].map(safe),environment:{allowlisted:true,providerVariables:0,LIVE:'0',HOME:'isolated',TEMP:'isolated',network:'Only repository fake/local interfaces are selected; no live suites'}};
try{const data=JSON.parse(await readFile(join(scratch,stage+'.json'),'utf8'));await writeFile(join(packet,'logs',stage+'.json'),safe(JSON.stringify(data,null,2)));summary={...summary,tests:data.numTotalTests,passed:data.numPassedTests,failed:data.numFailedTests,pending:data.numPendingTests};}catch{}
await writeFile(join(packet,label+'-receipt.json'),JSON.stringify(summary,null,2));
console.log(JSON.stringify(summary)); console.log(safe(output).slice(-18000));process.exitCode=exit;
