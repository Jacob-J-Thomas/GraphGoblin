// Independent lightweight controls: extracted diagnostic function + synthetic Node layout only.
// No native launcher, gateway, provider, browser, compiler, build or coverage process is started.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile, copyFile, symlink, unlink, lstat, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const qa=dirname(fileURLToPath(import.meta.url)),repo=process.argv[2],packet=join(qa,'packet');
await mkdir(packet,{recursive:true});
const candidate='4bf3ccd4f6e9361b425781e81a1f632a033d4d72',prior='31ad7d9e9d79fad21c2e66fe9ceac9462d2eb4c2';
const git=(...args)=>execFileSync('C:/Program Files/Git/cmd/git.exe',args,{cwd:repo,env:process.env,windowsHide:true,encoding:'utf8'}).trim();
const sha=b=>createHash('sha256').update(b).digest('hex');
assert.equal(git('rev-parse','HEAD'),candidate);assert.equal(git('status','--porcelain'),'');assert.equal(process.version,'v22.23.4');
assert.equal(Object.keys(process.env).some(k=>/^(GG_|JEV_|OPENAI_|ANTHROPIC_|NODE_OPTIONS)/i.test(k)),false);
const file='tooling/scripts/windows-launcher.acceptance.mjs',bytes=await readFile(join(repo,file)),source=bytes.toString('utf8').replaceAll('\r\n','\n'),before=git('show',`${prior}:${file}`).replaceAll('\r\n','\n');
function func(text,name){const pattern=new RegExp(`(?:async )?function ${name}\\(`);const match=pattern.exec(text);assert.ok(match,name);const end=text.indexOf('\n}',match.index);assert.ok(end>match.index,name);return text.slice(match.index,end+2);}
const proofNames=['observeCommand','assertOutput','loopbackSession','shutdownSnapshot','ownedAliasGateway','observeOwner','releaseAliasGateway','observeRelease','launchNative','gatewayLeases'];
const functions=proofNames.map(name=>{const current=func(source,name),old=func(before,name);assert.equal(current,old,name);return {name,unchanged:true,normalizedSourceSha256:sha(current)}});
const aliasCurrent=func(source,'checkLauncherAlias'),aliasPrior=func(before,'checkLauncherAlias');
assert.equal(aliasCurrent.replace('        observation.startup = await startupObservation(start);\n',''),aliasPrior);
const diagnostics=func(source,'startupObservation'),logRecords=func(source,'logRecords'),leases=func(source,'gatewayLeases');
const unchangedProductionFiles=git('diff','--name-only',prior,candidate,'--','apps','packages','scripts','.github','tooling/scripts/__fixtures__');assert.equal(unchangedProductionFiles,'');
const original=JSON.parse(await readFile(join(qa,'../packet/release-binding.json'),'utf8'));
const originalBindings=[];for(const input of original.inputs)if(input.path!==file){const current=sha(await readFile(join(repo,input.path)));assert.equal(current,input.sha256,input.path);originalBindings.push({path:input.path,sha256:current,unchanged:true})}
const built=JSON.parse(await readFile(join(qa,'../packet/built-inputs.json'),'utf8'));const builtDifferences=[];for(const item of built.artifacts)if(sha(await readFile(join(repo,item.path)))!==item.sha256)builtDifferences.push(item.path);
await writeFile(join(packet,'binding.json'),JSON.stringify({candidate,prior,nodeVersion:process.version,nodeSha256:sha(await readFile(process.execPath)),candidateSourceSha256:sha(bytes),functions,aliasOnlyAddition:'Failure-only startupObservation assignment; no proof/control-flow relaxation',productionDiffEmpty:true,originalBindings,builtArtifactsCompared:built.artifacts.length,builtDifferences,diagnosticNormalizedSourceSha256:sha(diagnostics),originalArchiveSha256:sha(await readFile(join(qa,'../qa710-independent-dde111a.zip'))),correctedArchiveSha256:sha(await readFile(join(qa,'../qa-v2/qa710-independent-corrected-31ad7d9.zip'))),environmentNames:Object.keys(process.env).sort(),observedAt:new Date().toISOString()},null,2)+'\n');
const cases=[];
const missing=()=>Object.assign(new Error('private canary error'),{code:'ENOENT'}),denied=()=>Object.assign(new Error('private canary error'),{code:'EACCES'});
async function observe({leaseStates=['present','present'],log=''}={}){let index=0;const ctx={join,dirname,lstat:async()=>{const state=leaseStates[index++];if(state==='absent')throw missing();if(state==='unavailable')throw denied();return {isSymbolicLink:()=>true}},readFile:async()=>{if(log==='ABSENT')throw missing();if(log==='DENIED')throw denied();return log}};vm.createContext(ctx);const probe=vm.runInContext(`${logRecords}\n${leases}\n${diagnostics}\nstartupObservation`,ctx);return JSON.parse(JSON.stringify(await probe({config:{DataDir:'fixture-store'},path:'fixture-install/launcher.json'})));}
async function check(name,input,expected){const actual=await observe(input);let status='PASS',error=null;try{assert.deepEqual(actual,expected)}catch(e){status='FAIL';error='Observable diagnostic differs from the exact closed-category expectation';}cases.push({name,status,inputKind:name,expected,actual,error});}
const known={msg:'GraphGoblin startup failed',stage:'store',cause:'process-identity-unavailable',detail:'PRIVATE_QA_CANARY'};
await check('absent-log-and-leases',{leaseStates:['absent','absent'],log:'ABSENT'},{leases:['absent','absent'],log:'absent'});
await check('unavailable-log-and-link-presence',{leaseStates:['unavailable','present'],log:'DENIED'},{leases:['unavailable','present'],log:'unavailable'});
await check('known-categories-drop-detail',{log:JSON.stringify(known)+'\n'},{leases:['present','present'],log:'present',listening:false,stage:'store',cause:'process-identity-unavailable'});
await check('unknown-categories-drop-canary',{log:JSON.stringify({...known,stage:'PRIVATE_QA_CANARY',cause:'PRIVATE_QA_CANARY'})+'\n'},{leases:['present','present'],log:'present',listening:false,stage:'unrecognized',cause:'unrecognized'});
await check('non-string-category-is-closed',{log:JSON.stringify({...known,stage:['store'],cause:{detail:'PRIVATE_QA_CANARY'}})+'\n'},{leases:['present','present'],log:'present',listening:false,stage:'unrecognized',cause:'unrecognized'});
await check('truncated-json-is-unparseable',{log:'{"partial":'},{leases:['present','present'],log:'unparseable'});
await check('null-record-is-unparseable',{log:'null\n'},{leases:['present','present'],log:'unparseable'});
await check('historical-listening-and-last-failure-are-not-live-proof',{log:[{msg:'GraphGoblin API listening'},known,{...known,stage:'http',cause:'http-setup-failed'}].map(JSON.stringify).join('\n')+'\n'},{leases:['present','present'],log:'present',listening:true,stage:'http',cause:'http-setup-failed'});
await check('trailing-newline-cause-is-not-an-exact-closed-category',{log:JSON.stringify({...known,cause:'unexpected\n'})+'\n'},{leases:['present','present'],log:'present',listening:false,stage:'store',cause:'unrecognized'});
assert.ok(!JSON.stringify(cases.map(c=>c.actual)).includes('PRIVATE_QA_CANARY'));
await writeFile(join(packet,'diagnostic-controls.json'),JSON.stringify({tier:'Controlled extracted candidate function with fake filesystem outcomes; not native qualification',sourceSha256:sha(bytes),cases,passed:cases.filter(c=>c.status==='PASS').length,failed:cases.filter(c=>c.status==='FAIL').length},null,2)+'\n');
const base=await mkdtemp(join(process.env.TEMP,'qa806-layout-')),workspace=join(base,'source'),old=join(base,'old'),fixed=join(base,'fixed');const links=[];
async function json(path,value){await mkdir(dirname(path),{recursive:true});await writeFile(path,JSON.stringify(value)+'\n')}
async function pkg(path,name){await json(join(path,'package.json'),{name,main:'index.cjs'});await writeFile(join(path,'index.cjs'),'module.exports=1;\n')}
async function link(target,path){await mkdir(dirname(path),{recursive:true});await symlink(target,path,'junction');links.push({path,target:await realpath(target)})}
const layout=[];
try{
await json(join(workspace,'package.json'),{name:'fixture-root',type:'module'});await json(join(workspace,'apps/api/package.json'),{name:'@fixture/api',type:'module',exports:{'.':'./dist/index.js'}});
await pkg(join(workspace,'node_modules/root-only'),'root-only');await pkg(join(workspace,'apps/api/node_modules/api-only'),'api-only');
for(const copy of [old,fixed]){await mkdir(join(copy,'apps/api/dist'),{recursive:true});await copyFile(join(workspace,'package.json'),join(copy,'package.json'));await link(join(workspace,'apps/api/node_modules'),join(copy,'apps/api/node_modules'));await writeFile(join(copy,'apps/api/dist/index.js'),'export const fixture=true;\n');await writeFile(join(copy,'apps/api/dist/self.mjs'),"export const self=import.meta.resolve('@fixture/api');\n")}
const oldRequire=createRequire(join(old,'apps/api/dist/entry.cjs'));assert.ok(oldRequire.resolve('api-only'));assert.throws(()=>oldRequire.resolve('root-only'),{code:'MODULE_NOT_FOUND'});await assert.rejects(import(pathToFileURL(join(old,'apps/api/dist/self.mjs')).href),{code:'ERR_MODULE_NOT_FOUND'});layout.push({case:'previous-incomplete-copy',apiLocal:'resolves',rootFallback:'MODULE_NOT_FOUND',apiSelfReference:'ERR_MODULE_NOT_FOUND',status:'PASS'});
await copyFile(join(workspace,'apps/api/package.json'),join(fixed,'apps/api/package.json'));await link(join(workspace,'node_modules'),join(fixed,'node_modules'));
const fixedRequire=createRequire(join(fixed,'apps/api/dist/entry.cjs'));assert.ok(fixedRequire.resolve('api-only'));assert.ok(fixedRequire.resolve('root-only'));const self=await import(pathToFileURL(join(fixed,'apps/api/dist/self.mjs')).href);assert.equal(self.self,pathToFileURL(join(fixed,'apps/api/dist/index.js')).href);layout.push({case:'faithful-copy',apiLocal:'resolves',rootFallback:'resolves',apiPackageSelfReference:'resolves to its own exported file',status:'PASS'});
}finally{for(const {path,target}of links.reverse()){assert.ok((await lstat(path)).isSymbolicLink());assert.equal(await realpath(path),target);await unlink(path)}}
await writeFile(join(packet,'layout-controls.json'),JSON.stringify({tier:'Synthetic actual Node module resolution; no API/provider/native launcher',cases:layout,cleanup:'Only verified fixture junctions unlinked; no recursive deletion',limit:'Does not identify the suppressed hosted missing module or resolve hosted cold-start timeouts'},null,2)+'\n');
assert.equal(git('rev-parse','HEAD'),candidate);assert.equal(git('status','--porcelain'),'');
await writeFile(join(packet,'completion.json'),JSON.stringify({candidate,lightweightOnly:true,nativeProductProcessesStarted:0,listenersStarted:0,productionEdits:0,ciEdits:0,diagnosticControlsPassed:cases.filter(c=>c.status==='PASS').length,diagnosticControlsFailed:cases.filter(c=>c.status==='FAIL').length,layoutControlsPassed:layout.length,sourceClean:true,hostedNativeQualification:'OPEN',endedAt:new Date().toISOString()},null,2)+'\n');
console.log(JSON.stringify({diagnosticPassed:cases.filter(c=>c.status==='PASS').length,diagnosticFailed:cases.filter(c=>c.status==='FAIL').length,layoutPassed:layout.length,lightweightOnly:true}));
