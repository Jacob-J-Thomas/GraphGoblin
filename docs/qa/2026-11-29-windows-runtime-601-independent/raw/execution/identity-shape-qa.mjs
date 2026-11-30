import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {join,dirname,basename} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
const repo=process.env.QA_REPO,out=process.env.QA_OUT;
const base=join(out,'temp','identity-shapes');await fs.mkdir(base,{recursive:true});
const originalRead=fs.readFile,originalWrite=fs.writeFile;
let inject=false,foreignMarker,foreignBytes;
fs.readFile=async function(path,...args){
  if(inject&&typeof path==='string'&&dirname(path).endsWith('.reclaim')&&/^[0-9a-f-]{36}\.json$/.test(basename(path))){
    inject=false;foreignMarker=path;foreignBytes=JSON.stringify({pid:process.pid,token:randomUUID(),fixture:'foreign exact bytes'});await originalWrite(path,foreignBytes);
  }
  return originalRead(path,...args);
};
syncBuiltinESMExports();
const locks=await import(pathToFileURL(join(repo,'apps/api/dist/data-dir-lock.js')));
const results=[];
async function run(name,fn){try{const result=await fn();results.push({name,outcome:'PASS',result});}catch(error){results.push({name,outcome:'FAIL',error:{message:error.message,stack:error.stack}});}console.log(JSON.stringify(results.at(-1)));}
const exists=path=>fs.lstat(path).then(()=>true,e=>e.code==='ENOENT'?false:Promise.reject(e));
for(const shape of ['malformed-main','malformed-guard','old-file-guard','junction-guard'])await run(shape,async()=>{
  const dir=await fs.mkdtemp(join(base,'shape-')),main=join(dir,'graphgoblin.lock'),guard=`${main}.reclaim`,token=randomUUID();
  let path,target;
  if(shape==='malformed-main'){path=main;await fs.writeFile(path,'{broken json');}
  else if(shape==='malformed-guard'){await fs.mkdir(guard);path=join(guard,`${token}.json`);await fs.writeFile(path,'{broken json');}
  else if(shape==='old-file-guard'){path=guard;await fs.writeFile(path,JSON.stringify({pid:process.pid,token}));}
  else{target=join(dir,'private-link-target');await fs.mkdir(target);await fs.writeFile(join(target,'sentinel'),'private-target-bytes');await fs.symlink(target,guard,'junction');path=join(target,'sentinel');}
  const bytes=await fs.readFile(path),before=await fs.lstat(shape==='junction-guard'?guard:path,{bigint:true});
  const observed=await locks.dataDirLockState(dir);assert.equal(observed.state,'held');assert.match(observed.detail,/could not be verified/);
  await assert.rejects(locks.acquireDataDirLock(dir),e=>e.name==='StoreOwnershipRefusedError');
  assert.deepEqual(await fs.readFile(path),bytes);const after=await fs.lstat(shape==='junction-guard'?guard:path,{bigint:true});assert.equal(before.ino,after.ino);assert.equal(before.birthtimeNs,after.birthtimeNs);
  return {observed,bytesPreserved:true,physicalIdentityPreserved:true,entries:await fs.readdir(dir)};
});
await run('foreign-marker-kept-during-own-guard-release',async()=>{
  const dir=await fs.mkdtemp(join(base,'own-guard-'));inject=true;const lease=await locks.acquireDataDirLock(dir);assert.equal(inject,false);assert.ok(foreignMarker);assert.equal(await fs.readFile(foreignMarker,'utf8'),foreignBytes);assert.equal(await lease.release(),'removed');assert.equal(await lease.release(),'removed');assert.equal(await exists(join(dir,'graphgoblin.lock')),false);assert.equal(await fs.readFile(foreignMarker,'utf8'),foreignBytes);return{foreignMarker,foreignBytes,preserved:true};
});
fs.readFile=originalRead;syncBuiltinESMExports();
await fs.writeFile(join(out,'identity-shape-results.json'),JSON.stringify({candidate:process.env.QA_HEAD,results,hooksRestored:true},null,2)+'\n');
process.exitCode=results.some(r=>r.outcome!=='PASS')?1:0;
