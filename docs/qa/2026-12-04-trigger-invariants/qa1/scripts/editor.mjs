import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [repoArg,privateRoot,publicRoot]=process.argv.slice(2),repo=resolve(repoArg),require=createRequire(join(repo,'apps/web/package.json'));
const {chromium,expect}=require('@playwright/test'),{createTestApp}=await import(pathToFileURL(join(repo,'apps/api/src/testing/test-app.ts')).href),{minimalLoop}=await import(pathToFileURL(join(repo,'packages/contracts/src/testing/index.ts')).href),{NodeSchema}=await import(pathToFileURL(join(repo,'packages/contracts/src/index.ts')).href);
const hash=s=>createHash('sha256').update(s).digest('hex');let t,browser;const result={head:'8b2f0cb493c1a67e69efbda895d3c0b6f54cc07f',cases:[],pageErrors:[]};
async function eventually(fn,predicate,label){const deadline=Date.now()+10000;let value;do{value=await fn();if(predicate(value))return value;await new Promise(r=>setTimeout(r,100));}while(Date.now()<deadline);throw new Error(label+': state deadline; '+JSON.stringify(value));}
try{
 t=await createTestApp({env:{GG_WEB_DIST:join(privateRoot,'web-dist')}});const base=await t.app.listen({host:'127.0.0.1',port:0});assert(!['4747','4748'].includes(new URL(base).port));
 const original=NodeSchema.parse({id:'start',kind:'trigger',label:'Webhook fixture',config:{type:'webhook',enabled:true,authentication:{type:'hmac-sha256',message:'timestamp-body',header:'x-fixture-signature',secretRef:'fixture-reference-only',windowSeconds:123},body:{type:'json'},eventType:{source:'json-pointer',pointer:'/event/type',fallback:'fixture-event'},dedupeKey:'id'}}).config;
 const definition=minimalLoop();definition.name='Opus webhook roundtrip';definition.nodes[0].config=original;definition.nodes.forEach((node,index)=>node.ui={x:index*320,y:0});const id=await t.publishLoop(definition);
 const read=async()=>{let response=await t.app.inject(`/loops/${id}/export?draft=true`);if(response.statusCode===404)response=await t.app.inject(`/loops/${id}/export`);assert.equal(response.statusCode,200);return response.json().loop.nodes[0].config};
 const triggerPath=async()=>{const x=await t.container.triggers.listForLoop(id);return x.webhooks.filter(w=>w.enabled).map(w=>w.path)};
 const initialPath=(await triggerPath())[0];assert(initialPath);
 browser=await chromium.launch({channel:'msedge',headless:true,args:['--disable-background-networking','--no-default-browser-check']});const context=await browser.newContext({viewport:{width:1440,height:1000},serviceWorkers:'block'});
 await context.route('**/*',route=>new URL(route.request().url()).origin===new URL(base).origin?route.continue():route.abort());const page=await context.newPage();page.on('pageerror',e=>result.pageErrors.push(e.message));
 const open=async()=>{await page.getByTestId('node-start').locator(':scope > div:has([data-kind])').click();const dialog=page.getByRole('dialog');await dialog.waitFor();return dialog};
 await page.goto(base+`/app/loops/${id}/edit`);let dialog=await open();await expect(dialog.getByLabel('Trigger type',{exact:true})).toHaveValue('webhook');await expect(dialog.getByLabel('Enabled',{exact:true})).toBeChecked();
 await dialog.getByLabel('Enabled',{exact:true}).click();const paused=await eventually(read,v=>v.enabled===false,'paused server draft');assert.deepEqual(paused,{...original,enabled:false});await expect(page.getByTestId('save-state')).toHaveText('All changes saved');
 await page.reload();dialog=await open();const pausedChoice=await dialog.getByLabel('Trigger type',{exact:true}).inputValue(),pausedEnabledCount=await dialog.getByLabel('Enabled',{exact:true}).count();
 const inactiveHelpLinked=await dialog.getByLabel('Trigger type',{exact:true}).getAttribute('aria-describedby');const inactiveHelpText=await dialog.getByText(/This entry stays inactive/).count();
 await page.screenshot({path:join(publicRoot,'webhook-paused-remount.png')});const pubPaused=await t.app.inject({method:'POST',url:`/loops/${id}/publish`});assert.equal(pubPaused.statusCode,200);assert.equal((await triggerPath()).length,0);
 await page.reload();dialog=await open();const rootType=dialog.getByLabel('Trigger type',{exact:true});if(await rootType.inputValue()==='webhook-inactive')await rootType.selectOption('webhook');else await dialog.getByLabel('Enabled',{exact:true}).click();
 const resumed=await eventually(read,v=>v.enabled===true,'resumed server draft');await expect(page.getByTestId('save-state')).toHaveText('All changes saved');
 const lostFields=['authentication','body','eventType','dedupeKey'].filter(k=>JSON.stringify(resumed[k])!==JSON.stringify(original[k]));await page.screenshot({path:join(publicRoot,'webhook-resumed-roundtrip.png')});
 const published=await t.app.inject({method:'POST',url:`/loops/${id}/publish`});assert.equal(published.statusCode,200);const activePath=(await triggerPath())[0];
 result.cases.push({id:'N1-editor-pause-resume',pausedConfigPreserved:true,pausedChoice,pausedEnabledControlPresent:pausedEnabledCount>0,inactiveHelpPresent:inactiveHelpText>0,inactiveHelpDescribedBy:inactiveHelpLinked,resumedConfig:resumed,expectedConfig:original,lostFields,endpointTokenStable:initialPath===activePath,endpointTokenSha256:hash(initialPath),blockingConditionObserved:lostFields.length>0});
 const directDef=minimalLoop();directDef.name='Opus direct webhook roundtrip';directDef.nodes[0].config=original;const directId=await t.publishLoop(directDef);const before=(await t.container.triggers.listForLoop(directId)).webhooks.find(w=>w.enabled).path;
 for(const enabled of [false,true]){directDef.nodes[0].config={...original,enabled};assert.equal((await t.app.inject({method:'PUT',url:`/loops/${directId}/draft`,payload:{definition:directDef}})).statusCode,200);assert.equal((await t.app.inject({method:'POST',url:`/loops/${directId}/publish`})).statusCode,200);}
 const directAfter=(await t.container.triggers.listForLoop(directId)).webhooks.find(w=>w.enabled).path;const stored=(await t.container.repos.loops.getLatestPublished(directId)).definition.nodes[0].config;assert.deepEqual(stored,original);assert.equal(before,directAfter);result.cases.push({id:'Q2-direct-server-pause-resume',allFieldsPreserved:true,endpointTokenStable:true,noPausedEndpointCreated:true});
 result.passed=!lostFields.length&&pausedEnabledCount>0;console.log(JSON.stringify(result));
}finally{await browser?.close();await t?.close();await writeFile(join(publicRoot,'editor-results.json'),JSON.stringify(result,null,2));}
if(!result.passed)process.exitCode=1;
