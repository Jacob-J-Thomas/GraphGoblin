import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo=process.env.QA_REPO,out=process.env.QA_OUT;
assert.ok(repo&&out);await mkdir(out,{recursive:true});
const json=value=>JSON.stringify(value,(_key,item)=>typeof item==='bigint'?item.toString():item,2);
const load=path=>import(pathToFileURL(join(repo,path)));
const {createTestApp}=await load('apps/api/dist/testing/test-app.js');
const {LoopDefinitionSchema}=await load('packages/contracts/dist/index.js');
const {minimalLoop,fakeUlid,samplePin,sampleThread,FIXTURE_TS}=await load('packages/contracts/dist/testing/index.js');
const {singleNodeLoop}=await load('packages/engine/dist/testing/index.js');
const {SqliteHistoryCleanup}=await load('packages/infrastructure/dist/sqlite/history-cleanup.js');
const {SqliteWorkspaceReferences}=await load('packages/infrastructure/dist/sqlite/workspace-references.js');
const {OwnedRunResources}=await load('packages/infrastructure/dist/fs/owned-resources.js');
let phase='init';const events=[],counts={};
const log=(type,data={})=>events.push({at:new Date().toISOString(),ms:performance.now(),phase,type,...data});
for(const [Class,names]of [[SqliteHistoryCleanup,['prepareBatch','reapBatch']],[SqliteWorkspaceReferences,['refreshBatch']],[OwnedRunResources,['inspect','stage','remove']]]){
  for(const name of names){const original=Class.prototype[name];assert.equal(typeof original,'function',name);Class.prototype[name]=async function(...args){const key=`${phase}:${name}`;counts[key]=(counts[key]??0)+1;const result=await original.apply(this,args);log(name,{result:typeof result==='object'?result:result});return result;};}
}
const GiB=1024**3;const results=[];let app;let availableBytes=50*GiB;const setupStart=performance.now();
const watchdog=setTimeout(()=>{console.error('QA history safety watchdog expired; no load-independent performance claim');process.exit(124);},300_000);
try{
  phase='setup';app=await createTestApp({tempPrefix:'qa601-history-',storageCapacity:{read:async()=>({totalBytes:100*GiB,availableBytes})}});
  log('app-created',{dataDir:app.dataDir});
  const root=join(app.dataDir,'retained-root');await mkdir(root);await writeFile(join(root,'retain.txt'),'retained-root-bytes');
  const paths=Array.from({length:75},(_,i)=>join(root,`branch-${i}`));
  for(const path of paths){await mkdir(path);await writeFile(join(path,'retain.txt'),'retained-descendant-bytes');}
  const versions=[];
  for(const [name,workingDirectory]of [['fixed',{kind:'fixed',path:root}],['template',{kind:'template',template:'{{vars.path}}'}]]){
    const definition=LoopDefinitionSchema.parse({...minimalLoop(),name:`QA601 ${name}`,settings:{workingDirectory}});
    const {loop}=await app.container.repos.loops.create('local',definition);const v=await app.container.repos.loops.publish(loop.id);assert.ok(v);versions.push(v);
  }
  const createOwner=async(name)=>{
    const definition=singleNodeLoop(name,{id:'infer',kind:'inference',label:'Infer',config:{prompt:{template:'Fixture'},output:{captureTranscript:'artifact'}}});
    const loop=await app.publishLoop(definition);const response=await app.app.inject({method:'POST',url:`/loops/${loop}/runs`,payload:{}});assert.equal(response.statusCode,202);const run=response.json().run;await app.idle();assert.equal((await app.container.repos.runs.get(run.id)).status,'succeeded');const path=app.harness.started.at(-1).workingDirectory;await writeFile(join(path,'owned.txt'),`QA disposable ${name}`);return{run,path};
  };
  const disposable=await createOwner('unshared');
  const shared=await createOwner('shared');
  const ids=[];let realCreates=0,realFinalizations=0,realWorkspaceResolves=0;
  for(let i=0;i<1000;i++){
    const v=versions[i%2],id=fakeUlid(`qa601-retained-${i}`);ids.push(id);
    await app.container.repos.runs.create({id,ownerId:'local',loopId:v.loopId,versionId:v.id,invocationId:fakeUlid(`qa601-inv-${i}`),pinned:samplePin(),status:'succeeded',iteration:1,createdAt:FIXTURE_TS,lastEventSeq:0},sampleThread());realCreates++;
    await app.container.repos.runs.markFinalized(id);realFinalizations++;
    await app.container.ports.workspace.resolve({kind:'fixed',path:i===999?shared.path:i%2===0?root:paths[i%75]},id);realWorkspaceResolves++;
    if((i+1)%250===0){log('fixture-progress',{created:i+1});console.log(JSON.stringify({phase,created:i+1}));}
  }
  assert.equal(new Set(ids).size,1000);assert.equal(realCreates,1000);assert.equal(realFinalizations,1000);assert.equal(realWorkspaceResolves,1000);
  let beforeReadable=0;for(const id of ids){assert.equal((await app.container.repos.runs.get(id)).id,id);beforeReadable++;}
  assert.equal(beforeReadable,1000);
  const approve=async owners=>{const runIds=owners.map(o=>o.run.id);const preview=await app.app.inject({method:'POST',url:'/runs/deletion-eligibility/preview',payload:{runIds}});assert.equal(preview.statusCode,200);const token=preview.json().token;assert.equal(typeof token,'string');const marked=await app.app.inject({method:'POST',url:'/runs/deletion-eligibility',payload:{runIds,action:'mark',confirmed:true,token}});assert.equal(marked.statusCode,200);};
  await approve([disposable]);
  const setupReceipt={realCreates,realFinalizations,realWorkspaceResolves,distinctRetainedIds:new Set(ids).size,beforeReadable,setupElapsedMs:performance.now()-setupStart,ids,owners:[disposable.run.id,shared.run.id],paths:{data:app.dataDir,root,disposable:disposable.path,shared:shared.path}};
  log('setup-complete',setupReceipt);await writeFile(join(out,'history-setup-complete.json'),json(setupReceipt)+'\n');
  phase='adequate-negative';app.clock.advance(60_000);await app.container.historyCleanup.poll();
  for(const owner of [disposable,shared])assert.equal((await app.app.inject(`/runs/${owner.run.id}`)).statusCode,200);
  assert.equal(await readFile(join(disposable.path,'owned.txt'),'utf8'),'QA disposable unshared');
  results.push({case:'adequate-storage-keeps-approved-history',outcome:'PASS'});
  phase='cleanup-acceptance';availableBytes=0;const acceptStart=performance.now();let passes=0;
  // 1,000 uses + small fixed/template/owner metadata fit the 2,048-reference refresh batch;
  // one additional pass is allowed to settle an existing sweep, never unlimited polling.
  const maxPasses=Math.ceil((1000+10)/2048)+1;
  let status;
  while(passes<maxPasses){passes++;app.clock.advance(60_000);await app.container.historyCleanup.poll();status=(await app.app.inject('/system/storage')).json();if((await app.app.inject(`/runs/${disposable.run.id}`)).statusCode===404&&!(await lstat(disposable.path).then(()=>true,e=>e.code==='ENOENT'?false:Promise.reject(e))))break;}
  assert.ok(passes<=maxPasses);assert.equal((await app.app.inject(`/runs/${disposable.run.id}`)).statusCode,404);
  await assert.rejects(lstat(disposable.path),e=>e.code==='ENOENT');
  assert.equal(status.state,'pressure');assert.equal(status.deletedRuns,1);assert.ok(status.removedFileBytes>=Buffer.byteLength('QA disposable unshared'));
  assert.equal(await readFile(join(shared.path,'owned.txt'),'utf8'),'QA disposable shared');
  assert.equal(await readFile(join(root,'retain.txt'),'utf8'),'retained-root-bytes');
  for(const path of paths)assert.equal(await readFile(join(path,'retain.txt'),'utf8'),'retained-descendant-bytes');
  let afterReadable=0;for(const id of ids){const response=await app.app.inject(`/runs/${id}`);assert.equal(response.statusCode,200);assert.equal(response.json().id,id);afterReadable++;}assert.equal(afterReadable,1000);
  assert.equal(counts['cleanup-acceptance:prepareBatch'],passes);assert.equal(counts['cleanup-acceptance:reapBatch'],passes);assert.equal(counts['cleanup-acceptance:refreshBatch'],passes);
  assert.ok((counts['cleanup-acceptance:inspect']??0)<=32*passes);assert.ok((counts['cleanup-acceptance:remove']??0)<=32*passes);
  const receipt={case:'1000-real-users-bounded-cleanup-and-shared-protection',outcome:'PASS',passes,maxPasses,cleanupElapsedMs:performance.now()-acceptStart,afterReadable,status,counts};
  results.push(receipt);log('cleanup-accepted',receipt);console.log(JSON.stringify(receipt));
  phase='shared-workspace-negative';await approve([shared]);app.clock.advance(60_000);await app.container.historyCleanup.poll();
  assert.equal((await app.app.inject(`/runs/${shared.run.id}`)).statusCode,404);
  assert.equal((await app.app.inject(`/runs/${ids.at(-1)}`)).statusCode,200);
  assert.equal(await readFile(join(shared.path,'owned.txt'),'utf8'),'QA disposable shared');
  results.push({case:'retained-user-protects-approved-owner-workspace',outcome:'PASS',status:app.container.historyCleanup.status()});
}catch(error){results.push({case:phase,outcome:'FAIL',error:{name:error.name,message:error.message,stack:error.stack}});console.error(error);process.exitCode=1;}
finally{
  clearTimeout(watchdog);phase='teardown';const dataDir=app?.dataDir;try{await app?.close();globalThis.gc?.();log('app-closed',{dataDir,stillExists:dataDir?await lstat(dataDir).then(()=>true,e=>e.code==='ENOENT'?false:Promise.reject(e)):false});}catch(error){results.push({case:'teardown',outcome:'FAIL',error:{message:error.message,stack:error.stack}});process.exitCode=1;}
  await writeFile(join(out,'history-results.json'),json({candidate:process.env.QA_HEAD,results,counts,events})+'\n');
}
