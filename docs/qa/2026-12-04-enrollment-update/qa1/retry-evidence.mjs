// One bounded retry of exactly the four failed evidence cases after adding Git to the explicit
// empty-environment PATH. The original 4 failures remain in the packet and are harness failures.
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const qa=dirname(fileURLToPath(import.meta.url)), repo=process.argv[2];
const started=new Date().toISOString();
const args=[join(repo,'node_modules/vitest/vitest.mjs'),'run','scripts/windows-launcher-evidence.test.mjs','--maxWorkers=1','--no-file-parallelism','-t','initialization binds the run|CLI entry runs natively|complete evidence needs a verified revision binding|verified run without its run ID'];
const child=spawn(process.execPath,args,{cwd:join(repo,'tooling'),env:process.env,windowsHide:true,stdio:['ignore','pipe','pipe']});
const chunks=[];child.stdout.on('data',b=>chunks.push(b));child.stderr.on('data',b=>chunks.push(b));
const timer=setTimeout(()=>child.kill(),120000);const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)});clearTimeout(timer);
const raw=Buffer.concat(chunks).toString('utf8');
await writeFile(join(qa,'restricted-raw/tooling-evidence-git-path-retry.log'),raw);
await writeFile(join(qa,'packet/tooling-evidence-git-path-retry.log.txt'),raw.replaceAll(repo,'<CANDIDATE>').replaceAll(repo.replaceAll('\\','/'),'<CANDIDATE>').replaceAll(qa,'<QA_ROOT>').replaceAll(qa.replaceAll('\\','/'),'<QA_ROOT>'));
await writeFile(join(qa,'packet/tooling-evidence-git-path-retry.json'),JSON.stringify({reason:'Git prerequisite missing from QA empty-environment PATH',retryScope:'Exactly four originally failed evidence cases',started,ended:new Date().toISOString(),exitCode:code,environmentNames:Object.keys(process.env).sort()},null,2)+'\n');
console.log(`Focused evidence prerequisite correction: ${code===0?'PASS':'FAIL'}`);
const installerStarted=new Date().toISOString();
const installerArgs=['--test','--test-concurrency=1','--test-name-pattern=PowerShell 5.1 installer','tooling/scripts/windows-launcher.acceptance.mjs'];
const installer=spawn(process.execPath,installerArgs,{cwd:repo,env:process.env,windowsHide:true,stdio:['ignore','pipe','pipe']});
const installerChunks=[];installer.stdout.on('data',b=>installerChunks.push(b));installer.stderr.on('data',b=>installerChunks.push(b));
const installerTimer=setTimeout(()=>installer.kill(),180000);const installerCode=await new Promise((resolve,reject)=>{installer.once('error',reject);installer.once('close',resolve)});clearTimeout(installerTimer);
const installerRaw=Buffer.concat(installerChunks).toString('utf8');
await writeFile(join(qa,'restricted-raw/native-installer.log'),installerRaw);
await writeFile(join(qa,'packet/native-installer.log.txt'),installerRaw.replaceAll(repo,'<CANDIDATE>').replaceAll(repo.replaceAll('\\','/'),'<CANDIDATE>').replaceAll(qa,'<QA_ROOT>').replaceAll(qa.replaceAll('\\','/'),'<QA_ROOT>'));
await writeFile(join(qa,'packet/native-installer.json'),JSON.stringify({scope:'Disposable staged installer only; no owner installation, shortcuts or profile',started:installerStarted,ended:new Date().toISOString(),exitCode:installerCode},null,2)+'\n');
console.log(`Disposable native installer: ${installerCode===0?'PASS':'FAIL'}`);
process.exitCode=code||installerCode;
