// Independent public native CLI controls. The gateway/helper here are explicitly controlled
// protocol fixtures, never evidence of real-API execution or platform authentication.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile, symlink, unlink, realpath, readdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, dirname } from 'node:path';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const repo = process.argv[2], packet = process.argv[3];
const base = await mkdtemp(join(process.env.TEMP, 'qa710-controls-'));
const install = join(base, 'install'), fixture = join(base, 'checkout'), alias = join(base, 'store-alias'), first = join(base, 'store-one'), second = join(base, 'store-two');
for (const p of [install, first, second]) await mkdir(p);
const command = async (exe, args, timeout = 40_000) => {
  try { return { code: 0, ...await exec(exe, args, { cwd: fixture, env: process.env, windowsHide: true, timeout }) }; }
  catch (error) { return { code: error.code ?? null, stdout: error.stdout ?? '', stderr: error.stderr ?? '', expired: error.killed === true }; }
};
await mkdir(fixture);
const who = await command('C:/Windows/System32/whoami.exe', ['/user', '/fo', 'csv', '/nh']);
assert.equal(who.code, 0);
const sid = /"(S-1-[0-9-]+)"/.exec(who.stdout)?.[1]; assert.ok(sid);
assert.equal((await command('C:/Windows/System32/icacls.exe', [install, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'])).code, 0);
const exe = join(install, 'GraphGoblin.exe'), checks = join(install, 'NativeChecks.exe');
const compiler = 'C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe';
for (const [out, target, sources, main] of [[exe, 'winexe', ['Launcher.cs'], []], [checks, 'exe', ['Launcher.cs', 'NativeChecks.cs'], ['/main:NativeChecks']]]) {
  const result = await command(compiler, ['/nologo', `/target:${target}`, '/platform:x64', '/reference:System.Windows.Forms.dll', '/reference:System.Web.Extensions.dll', `/out:${out}`, ...main, ...sources.map(s => join(repo, 'apps/windows-launcher', s))]);
  assert.equal(result.code, 0, result.stderr + result.stdout);
}
const cases = [];
async function check(id, detail, operation) { const started = new Date().toISOString(); try { const observations = await operation(); cases.push({ id, detail, status: 'PASS', started, ended: new Date().toISOString(), observations }); } catch(error) { cases.push({ id, detail, status: 'FAIL', started, ended: new Date().toISOString(), error: String(error.message).replaceAll(base, '<FIXTURE>') }); } await writeFile(join(packet, 'independent-controls.json'), JSON.stringify({ evidenceTier: 'compiled native Windows CLI + controlled protocol fixtures', cases }, null, 2) + '\n'); }
await check('S01', 'shared protocol vector and unsupported version', async () => { const vector = JSON.parse(await readFile(join(repo, 'tooling/fixtures/launch-identity-v2.json'), 'utf8')); assert.equal(vector.digest, `v2:${createHash('sha256').update(vector.projection).digest('hex')}`); const result = await command(checks, ['--launch-contract', join(repo, 'tooling/fixtures/launch-identity-v2.json')]); assert.equal(result.code, 0, result.stderr); return { vectorSha256: createHash('sha256').update(vector.projection).digest('hex'), nativeExit: result.code }; });
await check('S02', 'compiled enrollment strictness and configuration snapshot controls', async () => { const result = await command(checks, ['--enrollment-checks', join(base, 'enrollment-checks')]); assert.equal(result.code, 0, result.stderr); return { nativeExit: result.code, stdout: result.stdout.trim() }; });
await symlink(first, alias, 'junction');
await writeFile(join(first, 'graphgoblin.db'), 'original-db-sentinel');
await writeFile(join(second, 'graphgoblin.db'), 'other-db-sentinel');
const statePath = join(base, 'state.json'), startedPath = join(base, 'started.json'), stopPath = join(base, 'stop');
const launch = 'v2:' + 'a'.repeat(64), oldInstance = 'b'.repeat(64), freshInstance = 'c'.repeat(64);
const state = { launch, instance: oldInstance, phase: 'running', pid: 'actual' };
const saveState = () => writeFile(statePath, JSON.stringify(state));
await saveState();
const files = {
  'package.json': '{"type":"module"}',
  'apps/web/dist/index.html': '<html>controlled fixture</html>',
  'apps/api/dist/windows-log/guard.js': '',
  'apps/api/dist/instance-identity.js': `import fs from 'node:fs';import path from 'node:path';const state=JSON.parse(fs.readFileSync(${JSON.stringify(statePath)},'utf8'));if(process.argv[2]==='--store-state')console.log(JSON.stringify({state:'free'}));else console.log(JSON.stringify({version:'2',launch:state.launch,instance:state.instance,dataDir:fs.realpathSync(process.env.GG_DATA_DIR),database:'file',lookup:path.join(process.env.GG_DATA_DIR,'graphgoblin.db'),target:fs.realpathSync(path.join(process.env.GG_DATA_DIR,'graphgoblin.db'))}));`,
  'apps/api/dist/main.js': `export const WINDOWS_LAUNCHER_LOG_PROTOCOL = 1;\nimport fs from 'node:fs';import {createServer} from 'node:http';fs.writeFileSync(${JSON.stringify(startedPath)},JSON.stringify({pid:process.pid}));const server=createServer((req,res)=>{const s=JSON.parse(fs.readFileSync(${JSON.stringify(statePath)},'utf8'));const h={'x-graphgoblin-instance':s.instance,'x-graphgoblin-pid':s.pid==='actual'?String(process.pid):s.pid,'x-graphgoblin-phase':s.phase};if(s.launch)h['x-graphgoblin-launch-identity']=s.launch;if(req.url==='/healthz'){res.writeHead(200,h);res.end('{}')}else if(req.url==='/app/'){res.writeHead(200);res.end('<html/>')}else{res.writeHead(404);res.end()}});server.listen(Number(process.env.GG_PORT),'127.0.0.1');setInterval(()=>{if(fs.existsSync(${JSON.stringify(stopPath)}))server.close(()=>process.exit(0))},50).unref();setTimeout(()=>process.exit(92),120000).unref();`,
};
for (const [name, text] of Object.entries(files)) { const path = join(fixture, name); await mkdir(dirname(path), { recursive: true }); await writeFile(path, text); }
const reservation = createServer(); await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve)); const port = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
const configPath = join(install, 'launcher.json');
let config = { Repo: fixture, Node: process.execPath, DataDir: alias, Port: port, StartupTimeoutSeconds: 2, WindowTimeoutSeconds: 1, Environment: { GG_OLLAMA_ENABLED: 'false' } };
await writeFile(configPath, JSON.stringify(config));
const enrolled = await command(exe, ['--enroll-install', '--config', configPath]); assert.equal(enrolled.code, 0, enrolled.stderr);
config.Enrollment = JSON.parse(enrolled.stdout); const installed = Buffer.from(JSON.stringify(config)); await writeFile(configPath, installed);
const click = () => command(exe, ['--ensure-gateway', '--config', configPath], 35_000);
const health = async () => { const r=await fetch(`http://127.0.0.1:${port}/healthz`, {redirect:'error', signal:AbortSignal.timeout(2000)}); return { status:r.status,pid:r.headers.get('x-graphgoblin-pid'),instance:r.headers.get('x-graphgoblin-instance'),launch:r.headers.get('x-graphgoblin-launch-identity')}; };
let running;
async function stop() { await writeFile(stopPath, 'stop exact controlled fixture'); for(let i=0;i<100;i++){ try {await health();}catch{return;}await new Promise(r=>setTimeout(r,50)); } throw new Error('Owned controlled fixture did not stop'); }
async function refuse(id, detail, changed, pattern = /not enrolled|does not match|Invalid|unrelated|resolved store|configuration/i) { await check(id, detail, async () => { await writeFile(configPath, JSON.stringify(changed)); const result=await click(); assert.notEqual(result.code,0); assert.match(result.stderr,pattern); if(running) assert.equal((await health()).pid,running.pid); return { exitCode:result.code, existingPidPreserved:!!running, diagnostic:result.stderr.trim().replaceAll(base,'<FIXTURE>') }; }); await writeFile(configPath,installed); }
try {
  await check('S03', 'native cold success and unchanged installer record', async()=>{ const result=await click();assert.equal(result.code,0,result.stderr);running=await health();assert.equal(running.instance,oldInstance);assert.equal(running.launch,launch);assert.equal(running.pid,String(JSON.parse(await readFile(startedPath,'utf8')).pid));assert.deepEqual(await readFile(configPath),installed);return running; });
  await refuse('S04','missing enrollment while warm',{...config,Enrollment:null});
  await refuse('S05','enrollment version 1 is refused while warm',{...config,Enrollment:{...config.Enrollment,Version:1}});
  await refuse('S06','v1 digest is refused while warm',{...config,Enrollment:{...config.Enrollment,Launch:'v1:'+'a'.repeat(64)}});
  await refuse('S07','future enrollment is refused while warm',{...config,Enrollment:{...config.Enrollment,Version:3}});
  await refuse('S08','tampered Inputs is refused',{...config,Enrollment:{...config.Enrollment,Inputs:'f'.repeat(64)}});
  for(const [key,value] of [['Repo',fixture+'-changed'],['Node',process.execPath+'-changed'],['DataDir',second],['Port',port===65535?port-1:port+1]]) await refuse('S09-'+key,`changed ${key} requires enrollment`,{...config,[key]:value});
  await refuse('S10','changed explicit setting equal to build default requires enrollment',{...config,Environment:{...config.Environment,GG_LOG_LEVEL:'info'}});
  await refuse('S11','duplicate override spelling is refused',{...config,Environment:{GG_OLLAMA_ENABLED:'false',GG_Ollama_ENABLED:'false'}},/repeats|override/i);
  for(const [id,patch] of [['S12-missing',{launch:null}],['S12-v1',{launch:'v1:'+'a'.repeat(64)}],['S12-foreign',{launch:'v2:'+'d'.repeat(64)}],['S12-phase',{phase:'unknown'}]]) {Object.assign(state,patch);await saveState();await refuse(id,'controlled older/foreign listener is retained',config,/unrelated|configured|phase/i);Object.assign(state,{launch,phase:'running'});await saveState();}
  await check('S13','warm data alias retarget refuses and restoration reuses same PID',async()=>{await unlink(alias);await symlink(second,alias,'junction');const result=await click();assert.notEqual(result.code,0);assert.equal((await health()).pid,running.pid);await unlink(alias);await symlink(first,alias,'junction');assert.equal((await click()).code,0);assert.equal((await health()).pid,running.pid);return {refusalExit:result.code,pidPreserved:true,originalBytes:await readFile(join(first,'graphgoblin.db'),'utf8'),otherBytes:await readFile(join(second,'graphgoblin.db'),'utf8')};});
  await stop(); running=undefined; await unlink(stopPath);
  for(const [id,patch] of [['S14-wrong-pid',{pid:'1'}],['S14-stale-full',{instance:freshInstance,pid:'actual'}]]) {
    Object.assign(state,patch);await saveState();
    // For stale-full only the helper sees fresh while the listener is deliberately forced old.
    let original;
    if(id==='S14-stale-full'){const p=join(fixture,'apps/api/dist/main.js');original=await readFile(p,'utf8');await writeFile(p,original.replace("'x-graphgoblin-instance':s.instance",`'x-graphgoblin-instance':'${oldInstance}'`));}
    await check(id,'cold readiness refuses wrong spawned PID or fresh full fingerprint',async()=>{const result=await click();assert.notEqual(result.code,0);assert.match(result.stderr,/does not belong|configured|startup|gateway/i);assert.deepEqual(await readFile(configPath),installed);return {exitCode:result.code,fixtureStillListening:(await health()).status===200,settingsUnchanged:true};});
    await stop();await unlink(stopPath);if(original)await writeFile(join(fixture,'apps/api/dist/main.js'),original);Object.assign(state,{instance:oldInstance,pid:'actual'});await saveState();
  }
  await check('S15','cold missing enrollment refuses without fixture spawn',async()=>{await writeFile(configPath,JSON.stringify({...config,Enrollment:null}));const before=await readFile(startedPath);const result=await click();assert.notEqual(result.code,0);assert.deepEqual(await readFile(startedPath),before);return {exitCode:result.code,spawnReceiptUnchanged:true};});
} finally { await writeFile(configPath,installed); if(running) await stop(); await unlink(alias).catch(()=>{}); }
console.log(JSON.stringify({evidence:'independent-cli-controls',cases:cases.length,passed:cases.filter(x=>x.status==='PASS').length,failed:cases.filter(x=>x.status!=='PASS').length}));
process.exitCode=cases.some(x=>x.status!=='PASS')?1:0;
