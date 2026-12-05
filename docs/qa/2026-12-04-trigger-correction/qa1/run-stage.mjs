import {spawn} from 'node:child_process';
import {readFile,writeFile,mkdir,access} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const packet=dirname(fileURLToPath(import.meta.url)),checkout=resolve(process.argv[2]),nodeDir=process.argv[3],pnpm=process.argv[4],stage=process.argv[5];
if(!nodeDir||!pnpm||!stage)throw new Error('Usage: node run-stage.mjs checkout Node22-directory pnpm.exe stage');
const scratch=join(dirname(packet),'private'),home=join(scratch,'home'),temp=join(scratch,'temp');
await Promise.all([mkdir(home,{recursive:true}),mkdir(temp,{recursive:true}),mkdir(join(packet,'logs'),{recursive:true})]);
const env={PATH:[nodeDir,dirname(pnpm),'C:/Program Files/Git/cmd','C:/Windows/System32','C:/Windows'].join(';'),SystemRoot:'C:/Windows',WINDIR:'C:/Windows',COMSPEC:'C:/Windows/System32/cmd.exe',PATHEXT:'.COM;.EXE;.BAT;.CMD',TEMP:temp,TMP:temp,TMPDIR:temp,HOME:home,USERPROFILE:home,APPDATA:join(home,'AppData/Roaming'),LOCALAPPDATA:join(home,'AppData/Local'),PROGRAMFILES:'C:/Program Files','PROGRAMFILES(X86)':'C:/Program Files (x86)',LIVE:'0',CI:'1',PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN:'false',NO_COLOR:'1'};
for(const key of ['PATH','SystemRoot','WINDIR','COMSPEC','TEMP','TMP','TMPDIR','HOME','USERPROFILE','APPDATA','LOCALAPPDATA','PROGRAMFILES','PROGRAMFILES(X86)'])env[key]=env[key].replaceAll('/','\\');
await Promise.all([mkdir(env.APPDATA,{recursive:true}),mkdir(env.LOCALAPPDATA,{recursive:true})]);
const stages={
 build:['--filter','@graphgoblin/web','build'],
 light:['--filter','@graphgoblin/web','exec','tsx','--conditions=development',join(packet,'scripts/light-controls.mjs'),checkout,scratch],
 related:['--filter','@graphgoblin/web','exec','vitest','run','src/forms/SchemaForm.test.tsx','src/forms/introspect.test.ts','src/editor/TriggerEditor.test.tsx','src/editor/TriggerTypePicker.test.tsx','src/editor/NodeEditorDialog.test.tsx','src/forms/qa717-union-independent.test.tsx','--maxWorkers=1','--reporter=verbose','--reporter=json','--outputFile='+join(scratch,'related.json')],
 'dialog-recovery':['--filter','@graphgoblin/web','exec','vitest','run','src/editor/NodeEditorDialog.test.tsx','--maxWorkers=1','--reporter=verbose','--reporter=json','--outputFile='+join(scratch,'dialog-recovery.json')],
 browser:['--filter','@graphgoblin/web','exec','playwright','test','e2e/trigger-types.spec.ts','e2e/qa717-union-independent.spec.ts','--workers=1','--retries=0','--reporter=list,json','--output='+join(scratch,'browser-output')],
 'browser-recovery':['--filter','@graphgoblin/web','exec','playwright','test','e2e/trigger-types.spec.ts','e2e/qa717-union-independent.spec.ts','--workers=1','--retries=0','--reporter=list,json','--output='+join(scratch,'browser-recovery-output')],
 interfaces:['--filter','@graphgoblin/api-client','exec','tsx','--conditions=development','scripts/generate.ts',join(scratch,'generated')]
 , 'interface-controls':['--filter','@graphgoblin/api-client','exec','tsx','--conditions=development',join(packet,'scripts/interface-controls.mjs'),checkout,scratch]
};
if(!stages[stage])throw new Error('Unknown stage');
const rawPath=join(scratch,stage+'.raw.log');try{await access(rawPath);throw new Error('Refusing to overwrite an existing result.')}catch(e){if(e.code!=='ENOENT')throw e;}
if(stage.startsWith('browser'))env.PLAYWRIGHT_JSON_OUTPUT_FILE=join(scratch,stage+'.json');
const startedAt=new Date().toISOString(),child=spawn(pnpm,stages[stage],{cwd:checkout,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let log='';
for(const stream of [child.stdout,child.stderr])stream.on('data',b=>{log+=b.toString()});
const exit=await new Promise((r,j)=>{child.once('error',j);child.once('exit',r)});await writeFile(rawPath,log);
const safe=s=>[checkout,scratch,packet,nodeDir].reduce((v,p,i)=>[p,p.replaceAll('\\','/'),p.replaceAll('\\','\\\\')].reduce((x,a)=>x.replaceAll(a,['<checkout>','<private>','<packet>','<node22>'][i]),v),s).replaceAll(/[A-Za-z]:[\\/][^\s"<>]+/g,'<absolute-path>');
await writeFile(join(packet,'logs',stage+'.log.txt'),safe(log));
for(const file of [stage+'.json',stage+'-controls.json'])try{await writeFile(join(packet,'logs',file),safe(await readFile(join(scratch,file),'utf8')))}catch{}
const receipt={stage,startedAt,finishedAt:new Date().toISOString(),exit,command:['pnpm',...stages[stage]].map(safe),environment:{allowlisted:true,LIVE:'0',providerVariables:0,isolatedHome:true,isolatedTemp:true}};
await writeFile(join(packet,stage+'-receipt.json'),JSON.stringify(receipt,null,2));console.log(JSON.stringify(receipt));console.log(safe(log));process.exitCode=exit;
