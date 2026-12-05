import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, unlink } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { createRequire } from 'node:module';
const base=await mkdtemp('<AUTHOR_SCRATCH>/ci806-layout-');
const source=join(base,'source'),old=join(base,'old-copy'),fixed=join(base,'fixed-copy');
const links=[];
async function pkg(path,name){await mkdir(path,{recursive:true});await writeFile(join(path,'package.json'),JSON.stringify({name,main:'index.cjs'}));await writeFile(join(path,'index.cjs'),'module.exports=1;');}
async function link(target,path){await mkdir(dirname(path),{recursive:true});await symlink(target,path,'junction');links.push(path);}
try{
 await pkg(join(source,'node_modules','fixture-root-only'),'fixture-root-only');
 await pkg(join(source,'apps','api','node_modules','fixture-api-only'),'fixture-api-only');
 for(const copy of [old,fixed]){await mkdir(join(copy,'apps','api'),{recursive:true});await link(join(source,'apps','api','node_modules'),join(copy,'apps','api','node_modules'));}
 const oldRequire=createRequire(join(old,'apps','api','entry.cjs'));
 assert.ok(oldRequire.resolve('fixture-api-only'));
 assert.throws(()=>oldRequire.resolve('fixture-root-only'),{code:'MODULE_NOT_FOUND'});
 await link(join(source,'node_modules'),join(fixed,'node_modules'));
 const fixedRequire=createRequire(join(fixed,'apps','api','entry.cjs'));
 assert.ok(fixedRequire.resolve('fixture-api-only'));assert.ok(fixedRequire.resolve('fixture-root-only'));
 console.log(JSON.stringify({tier:'controlled-module-layout',oldCopy:{apiDependency:'resolved',rootDependency:'MODULE_NOT_FOUND'},fixedCopy:{apiDependency:'resolved',rootDependency:'resolved'},limits:'Synthetic package resolution proves the missing-root-fallback defect; it does not identify the suppressed CI module error.'}));
}finally{for(const path of links.reverse())await unlink(path);}
