import {createRequire} from 'node:module';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const checkout=resolve(process.argv[2]),output=resolve(process.argv[3]);
const require=createRequire(join(checkout,'apps/web/package.json'));
const {z}=require('zod'),ts=require('typescript');
const sourcePath='apps/web/src/forms/introspect.ts';
const revisions={before:'3b68e9007245eaa63ec39db186abd3f2215bc0dd',correction:'d73edecd738b799c8446029130f44c27eb1cb906',integrated:'233b0afcc14242e808c0211c1b2541806c0dc1bc',incoming:'4c37c4cb5fc7d73a89830bdaa06bfc8c4f44e93a'};
const git=(...args)=>execFileSync('git',args,{cwd:checkout,encoding:'utf8',maxBuffer:24*1024*1024});
const hash=s=>createHash('sha256').update(s).digest('hex');
await mkdir(output,{recursive:true});
const {NodeConfigSchemas}=await import(pathToFileURL(join(checkout,'packages/contracts/src/index.ts')).href);
const sources={},modules={};
for(const key of ['before','correction','integrated']){
 const source=git('show',revisions[key]+':'+sourcePath);sources[key]={revision:revisions[key],sha256:hash(source)};
 if(key==='integrated')modules[key]=await import(pathToFileURL(join(checkout,sourcePath)).href);
 else{
  const rewritten=source.replace("from '@graphgoblin/contracts'",'from '+JSON.stringify(pathToFileURL(join(checkout,'packages/contracts/src/index.ts')).href)).replace("from './unset.js'",'from '+JSON.stringify(pathToFileURL(join(checkout,'apps/web/src/forms/unset.ts')).href));
  const compiled=ts.transpileModule(rewritten,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
  const file=join(output,key+'-introspect.mjs');await writeFile(file,compiled);modules[key]=await import(pathToFileURL(file).href);
 }
}
const controls=[];
function observe(id,source,value,expected,options,discriminator,scope='targeted'){
 const module=modules[source],before=structuredClone(value),index=module.matchOption(options,value,discriminator),actual=module.optionLabel(options[index], 'type');
 const unchanged=JSON.stringify(value)===JSON.stringify(before);controls.push({id,source,scope,expected,actual,inputUnchanged:unchanged,passed:actual===expected&&unchanged});
}
for(const source of Object.keys(modules)){
 const m=modules[source],shape=m.shapeOf(NodeConfigSchemas.trigger);if(shape.kind!=='union')throw new Error('Missing trigger union');
 for(const mode of ['tagged','untagged']){
  const discriminator=mode==='tagged'?shape.discriminator:undefined;
  for(const enabled of ['omitted',true,false]){
   const input={type:'webhook',...(enabled==='omitted'?{}:{enabled}),authentication:{type:'hmac-sha256',message:'body',header:'x-hub-signature-256',secretRef:''}};
   observe(`body-signature-${mode}-${enabled}`,source,input,enabled===false?'webhook (inactive)':'webhook',shape.options,discriminator);
  }
  for(const type of ['cron','webhook','event','poll'])observe(`explicit-inactive-${mode}-${type}`,source,{type,enabled:false},type+' (inactive)',shape.options,discriminator);
  observe(`unknown-signing-${mode}`,source,{type:'webhook',authentication:{type:'unknown-signature',privateMarker:'preserve-authored-data'}},'webhook',shape.options,discriminator);
  const ordered=[...shape.options].reverse();observe(`reordered-configured-${mode}`,source,{type:'webhook',authentication:{type:'hmac-sha256',message:'body',secretRef:''}},'webhook',ordered,discriminator);
 }
 const options=[z.object({type:z.literal('job'),enabled:z.literal(false),text:z.string().min(1)}),z.object({type:z.literal('job'),enabled:z.literal(true).default(true),text:z.string().min(1)})];
 const ownOptions=options.map((o,i)=>o.meta({title:i===0?'inactive-job':'configured-job'}));
 for(const mode of ['tagged','untagged']){
  const discriminator=mode==='tagged'?'type':undefined;
  const input={type:'job',text:''},idx=m.matchOption(ownOptions,input,discriminator);controls.push({id:`defaulted-literal-${mode}`,source,scope:'targeted',expected:1,actual:idx,passed:idx===1});
  const value={type:'job',enabled:undefined,text:''},actual=m.matchOption(ownOptions,value,discriminator);controls.push({id:`own-undefined-default-${mode}`,source,scope:'generic-existing-limit',expected:1,actual,passed:actual===1});
 }
}
const interfaces=[];
for(const key of ['correction','incoming','integrated']){
 const openapiText=git('show',revisions[key]+':packages/api-client/openapi.json'),schemaText=git('show',revisions[key]+':packages/api-client/src/generated/schema.ts'),document=JSON.parse(openapiText);
 const route=document.paths['/chat/audio/transcribe'];
 interfaces.push({source:key,revision:revisions[key],openapiSha256:hash(openapiText),typescriptSha256:hash(schemaText),openapiHasTranscription:!!route?.post,typescriptHasTranscription:schemaText.includes('"/chat/audio/transcribe"'),openapiScheduledTaskOccurrences:(openapiText.match(/"scheduledTask"/g)??[]).length,typescriptScheduledTaskOccurrences:(schemaText.match(/scheduledTask\??:/g)??[]).length,openapiHasTaskContextReferences:openapiText.includes('"contextReferences"'),typescriptHasTaskContextReferences:schemaText.includes('contextReferences:')});
}
const result={schemaVersion:1,kind:'lightweight-no-vitest-no-browser',runtime:process.versions.node,revisions,sources,controls,interfaces,assembly:'Frozen before/correction TypeScript is transpiled without semantic edits; only imports are rewritten to the identical current trigger-contract source and unset constant. Integrated matcher imports the actual checkout source.',targetedCurrentFailures:controls.filter(c=>c.source!=='before'&&c.scope==='targeted'&&!c.passed),genericExistingLimits:controls.filter(c=>c.source!=='before'&&c.scope==='generic-existing-limit'&&!c.passed)};
await writeFile(join(output,'light-controls.json'),JSON.stringify(result,null,2));
console.log(JSON.stringify({targetedCases:controls.filter(c=>c.scope==='targeted').length,targetedBeforeNegatives:controls.filter(c=>c.source==='before'&&c.scope==='targeted'&&!c.passed),targetedCurrentFailures:result.targetedCurrentFailures,genericExistingLimits:result.genericExistingLimits,interfaces}));
if(result.targetedCurrentFailures.length)process.exitCode=1;
