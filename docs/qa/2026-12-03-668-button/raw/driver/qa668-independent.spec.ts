// Independent #668 state paths; staged only, not executed.
import { readFile,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test,expect,control,publishLoop,approvalLoop } from './fixtures.js';
import { minimalLoop } from '@graphgoblin/contracts/testing';
import { CURRENT_DEFINITION_FORMAT } from '@graphgoblin/contracts';
import { replaySeedLoop } from '../scripts/replay-seed-fixture.js';
import { CORE,EXTRA,measure,assertControl,saveNew } from './geometry668.mjs';
import { uncertain668 } from './native668.mjs';
import { frames,public668,timeline668,off668,held668,oneCommand668,requiredSemanticChecks } from './public668.js';
const binding=JSON.parse(await readFile(process.env.QA668_BINDING!,'utf8'));
if(binding.status!=='ROOT_GRANTED'||!binding.candidate||binding.target!=='fb649233953263cc9894b21752debba63fbf40dc'||!['baseline','candidate'].includes(binding.role))throw Error('Incomplete candidate/grant binding');
const ledger={},expected={},visits=[],mutations=[],failures=[];
const semantics=[],network=[];
let observed;
function prove(id,receipt){semantics.push({id,receipt});}
let waiting,history,manual,short,long;
const timeline=['Load older','Previous rows','Next rows','Load newer','Follow live','Go to event'];
const runControls=['Pause','Resume','Cancel run','Replay...'];
test.describe.configure({mode:'serial'});
test.beforeEach(async({page})=>{observed=public668(page);});
async function snapshot(request,id,origin=''){const r=await request.get(origin+'/runs/'+id);expect(r.ok()).toBe(true);return r.json();}
async function start(request,definition,origin=''){
 const id=await publishLoop(request,definition,origin);
 const r=await request.post(origin+'/loops/'+id+'/runs',{data:{triggerNodeId:'start',input:{}}});expect(r.status()).toBe(202);return {id:(await r.json()).run.id,loopId:id,origin};
}
async function ready(request,run,status,timeout=60000){await expect.poll(async()=>(await snapshot(request,run.id,run.origin)).status,{timeout}).toBe(status);}
async function visit(page,route,cell,origin=''){
 await page.setViewportSize({width:cell.width,height:900});
 await page.goto(origin+'/app/settings');const theme=page.getByRole('radiogroup',{name:'Theme'}),themeName=cell.theme==='dark'?'Dark':'Light';await theme.getByText(themeName,{exact:true}).click();await expect(theme.getByRole('radio',{name:themeName,exact:true})).toBeChecked();
 await expect(page.locator('html')).toHaveAttribute('data-theme',cell.theme);
 await page.goto(origin+route);await expect(page.locator('h1').first()).toBeVisible();
 const base=await page.evaluate(()=>parseFloat(getComputedStyle(document.documentElement).fontSize));
 if(cell.text===200)await page.addStyleTag({content:'html { font-size: 200% !important; }'});
 await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
 const actual=await page.evaluate(()=>parseFloat(getComputedStyle(document.documentElement).fontSize));
 expect(Math.abs(actual-base*(cell.text/100))).toBeLessThanOrEqual(.01);
}
async function capture(page,info,state,cell,names,scope=page,wrapping=true){
 const key=state+'/'+cell.key;
 if(ledger[key])throw Error('Duplicate cell');visits.push(key);if(visits.length>45)throw Error('45 visits/build cap');
 const controls={};
 for(const name of names){const loc=scope.getByRole('button',{name,exact:true});await expect(loc).toBeVisible();controls[name]=await measure(loc,name,wrapping);assertControl(controls[name]);}
 ledger[key]={cell,controls};expected[key]=names;
 await page.screenshot({path:info.outputPath(key.replaceAll('/','-')+'.png'),fullPage:true});
}
async function cancel(page,dialog,trigger){const mark=observed.mark();await page.keyboard.press('Escape');await expect(dialog).toBeHidden();await expect(trigger).toBeFocused();await frames(page);expect(observed.commandsSince(mark)).toHaveLength(0);return {network:observed.since(mark)};}
async function missing(request,id){
 const base=minimalLoop();
 await control(request,'/harness/script',{turns:[{}, {announceSession:false,accepted:false,items:[],submission:'session-missing',error:{code:'HARNESS_SESSION_MISSING',message:'Session removed from provider store'}},{finalText:'Recovered task'}]});
 const definition={...base,name:'QA668 missing session '+(id==='worker'?'short':'long'),nodes:[base.nodes[0],{id:'warm',kind:'inference',label:'Warm',config:{prompt:{template:'Warm'}}},{id,kind:'inference',label:'Worker',config:{session:{policy:'resume-previous'},model:'gpt-6-luna',effort:'low',prompt:{template:'Original task'}}},base.nodes[1]],edges:[{id:'a',from:{node:'start',port:'out'},to:{node:'warm'}},{id:'b',from:{node:'warm',port:'out'},to:{node:id}},{id:'c',from:{node:id,port:'out'},to:{node:'done'}}]};
 const run=await start(request,definition);await ready(request,run,'failed');return run;
}
test('668 waiting controls, input form, default controls and coarse pointer',async({page,request,browser},info)=>{
 const base=approvalLoop('QA668 waiting input');base.nodes=base.nodes.map(n=>n.id==='approve'?{...n,config:{...n.config,inputSchema:{type:'object',properties:{reason:{type:'string',title:'Reason'}},required:['reason']}}}:n);
 waiting=await start(request,base);await ready(request,waiting,'waiting');
 manual=await publishLoop(request,{...minimalLoop(),name:'QA668 new run'});
 for(const cell of CORE){
  await visit(page,'/app/runs/'+waiting.id,cell);
  await capture(page,info,'waiting',cell,[...runControls,...timeline,'Submit input']);
  const defaultName='Full thread JSON';ledger['waiting/'+cell.key].controls[defaultName]=await measure(page.getByRole('button',{name:defaultName,exact:true}),defaultName,false);assertControl(ledger['waiting/'+cell.key].controls[defaultName]);expected['waiting/'+cell.key].push(defaultName);
  const rows=page.getByRole('list',{name:'Timeline',exact:true});await expect(rows.locator('[tabindex="0"]')).toHaveCount(1);
  if(cell.key==='narrow-text-light'){
   await expect(page.getByRole('button',{name:'Resume',exact:true})).toBeDisabled();
   const offMark=observed.mark();await page.getByRole('button',{name:'Pause',exact:true}).focus();await page.keyboard.press('Tab');await expect(page.getByRole('button',{name:'Cancel run',exact:true})).toBeFocused();await frames(page);expect(observed.commandsSince(offMark)).toHaveLength(0);
   const recovery=(await snapshot(request,waiting.id)).recovery;expect(recovery.resume.allowed).toBe(false);prove('waiting.resume-disabled',{recovery,commands:observed.commandsSince(offMark),keyboard:'Tab skips the disabled Resume and sends nothing'});
   prove('waiting.timeline-off',await off668(page,observed,['Load older','Previous rows','Next rows','Load newer','Follow live'],waiting.id));
  }
 }
 // One coarse smoke, at 100% text. A separate private context keeps native pointer semantics.
 const touch=await browser.newContext({baseURL:process.env.GG_E2E_BASE_URL,viewport:{width:320,height:900},hasTouch:true});
 const p=await touch.newPage();
 try{const cell={key:'coarse-light',width:320,text:100,theme:'light'};await visit(p,'/app/runs/'+waiting.id,cell);expect(await p.evaluate(()=>matchMedia('(pointer: coarse)').matches)).toBe(true);await capture(p,info,'coarse',cell,['Pause',...timeline]);for(const v of Object.values(ledger['coarse/coarse-light'].controls))expect(v.box.height).toBeGreaterThanOrEqual(43.5);}finally{await touch.close();}
 const cancelRun=await start(request,approvalLoop('QA668 cancel run'));await ready(request,cancelRun,'waiting');
 await visit(page,'/app/runs/'+cancelRun.id,CORE[1]);const mark=observed.mark();await page.getByRole('button',{name:'Cancel run',exact:true}).click();await ready(request,cancelRun,'cancelled');prove('run.cancel-once',await oneCommand668(observed,mark,'/runs/'+cancelRun.id+'/cancel',200));
});
test('668 paused, resume, invalid/valid input and default controls',async({page,request},info)=>{
 await visit(page,'/app/runs/'+waiting.id,CORE[1]);let mark=observed.mark();const pauseHeld=await held668(page,'POST','/runs/'+waiting.id+'/pause');
 try{await page.getByRole('button',{name:'Pause',exact:true}).click();await pauseHeld.ready();for(const name of runControls)await expect(page.getByRole('button',{name,exact:true})).toBeDisabled();expect(observed.commandsSince(mark)).toHaveLength(1);pauseHeld.release();await ready(request,waiting,'paused');prove('run.pause-once',{...await oneCommand668(observed,mark,'/runs/'+waiting.id+'/pause',200),held:pauseHeld.receipt()});}finally{await pauseHeld.close();}
 for(const cell of CORE){await visit(page,'/app/runs/'+waiting.id,cell);await capture(page,info,'paused',cell,['Resume','Cancel run','Replay...']);}
 await visit(page,'/app/runs/'+waiting.id,CORE[1]);mark=observed.mark();const resumeBefore=await snapshot(request,waiting.id);const resumeHeld=await held668(page,'POST','/runs/'+waiting.id+'/resume');
 try{await page.getByRole('button',{name:'Resume',exact:true}).focus();await page.keyboard.press('Enter');await resumeHeld.ready();for(const name of ['Resume','Cancel run','Replay...'])await expect(page.getByRole('button',{name,exact:true})).toBeDisabled();await page.keyboard.press('Enter');await frames(page);expect(observed.commandsSince(mark)).toHaveLength(1);resumeHeld.release();await ready(request,waiting,'waiting');const resumed=await oneCommand668(observed,mark,'/runs/'+waiting.id+'/resume',200);expect(resumed.body).toEqual({observedSeq:resumeBefore.recovery.observedSeq});prove('run.resume-once',{...resumed,held:resumeHeld.receipt()});}finally{await resumeHeld.close();}
 mark=observed.mark();await page.getByRole('button',{name:'Submit input',exact:true}).click();await frames(page);expect(observed.commandsSince(mark)).toHaveLength(0);prove('form.invalid-no-command',{commands:observed.commandsSince(mark)});
 const before=await snapshot(request,waiting.id);await page.getByRole('textbox',{name:/Reason/}).fill('QA668 accepted');
 const held=await held668(page,'POST','/runs/'+waiting.id+'/input');mark=observed.mark();
 try{await page.getByRole('button',{name:'Submit input',exact:true}).click();await held.ready();await expect(page.getByRole('button',{name:'Submit input',exact:true})).toBeDisabled();await page.getByRole('textbox',{name:/Reason/}).press('Enter');await frames(page);expect(observed.commandsSince(mark)).toHaveLength(1);held.release();await ready(request,waiting,'succeeded');const sent=await oneCommand668(observed,mark,'/runs/'+waiting.id+'/input',200);expect(sent.body).toEqual({waitId:before.waiting.waitId,input:{reason:'QA668 accepted'}});prove('form.input-pending-once',{held:held.receipt(),sent});mutations.push({kind:'input',sent:1});}finally{await held.close();}
});
test('668 real long history and individual paging',async({page,request},info)=>{
 test.setTimeout(180000);
 const origin=String((await control(request,'/apps')).url);
 const definition=replaySeedLoop('QA668 bounded history');definition.settings={maxNodeVisits:1000};const gate=definition.nodes.find(n=>n.kind==='decision');if(!gate||gate.kind!=='decision')throw Error('Source-bound history decision missing');gate.config.maxPasses=150;
 history=await start(request,definition,origin);await ready(request,history,'succeeded',90000);
 await expect.poll(async()=>!!(await snapshot(request,history.id,origin)).finalizedAt).toBe(true);
 expect((await snapshot(request,history.id,origin)).lastEventSeq).toBeGreaterThan(512);
 for(const cell of [...CORE,...EXTRA]){await visit(page,'/app/runs/'+history.id,cell,origin);await capture(page,info,'history',cell,['Review delete-ready history','Withdraw delete-ready mark',...timeline]);}
 await visit(page,'/app/runs/'+history.id,CORE[1],origin);
 const paging=[];let mark=observed.mark(),before=await timeline668(page);
 const olderHeld=await held668(page,'GET','/runs/'+history.id+'/events');
 try{
  await page.getByRole('button',{name:'Load older',exact:true}).click();await olderHeld.ready();
  prove('history.busy-no-op',{held:olderHeld.receipt(),off:await off668(page,observed,timeline,history.id)});
  olderHeld.release();await expect.poll(async()=>(await timeline668(page)).rows[0]?.seq).toBeLessThan(before.rows[0].seq);await observed.drain();
  const reads=observed.eventReadsSince(mark,history.id);expect(reads).toHaveLength(1);expect(reads[0].status).toBe(200);expect(reads[0].query.limit).toBe('128');expect(Boolean(reads[0].query.cursor)!==(reads[0].query.around!==undefined)).toBe(true);
  if(reads[0].query.around!==undefined)expect(Number(reads[0].query.around)).toBeLessThan(before.rows[0].seq);
  paging.push({action:'Load older',before,after:await timeline668(page),reads});
 }finally{await olderHeld.close();}
 mark=observed.mark();before=await timeline668(page);
 await page.getByRole('spinbutton',{name:'Event sequence'}).fill('1');await page.getByRole('button',{name:'Go to event',exact:true}).click();await expect(page.getByRole('heading',{name:'Thread at event 1',exact:true})).toBeVisible();await observed.drain();
 let after=await timeline668(page);expect(after.rows[0].seq).toBe(1);expect(after.rows.filter(r=>r.current==='true').map(r=>r.seq)).toEqual([1]);
 const seeks=observed.eventReadsSince(mark,history.id);expect(seeks.length).toBeLessThanOrEqual(1);for(const r of seeks){expect(r.query).toEqual({around:'1',limit:'128'});expect(r.status).toBe(200);}
 paging.push({action:'Go to event',before,after,reads:seeks,threadReads:observed.since(mark).filter(r=>r.path.endsWith('/thread'))});
 before=after;mark=observed.mark();const newer=page.getByRole('button',{name:'Load newer',exact:true});await expect(newer).not.toHaveAttribute('aria-disabled','true');await newer.click();await expect.poll(async()=>(await timeline668(page)).rows[0]?.seq).toBeGreaterThan(before.rows[0].seq);await observed.drain();after=await timeline668(page);
 const newerReads=observed.eventReadsSince(mark,history.id);expect(newerReads).toHaveLength(1);expect(newerReads[0].status).toBe(200);expect(Boolean(newerReads[0].query.cursor)!==(newerReads[0].query.after!==undefined)).toBe(true);
 if(newerReads[0].query.cursor){const known=observed.rows.filter(r=>r.ordinal<mark&&r.path.endsWith('/events')).flatMap(r=>[r.response?.olderCursor,r.response?.newerCursor]).filter(Boolean);expect(known).toContain(newerReads[0].query.cursor);}
 else expect(newerReads[0].response.items.every(item=>item.seq>Number(newerReads[0].query.after))).toBe(true);
 paging.push({action:'Load newer',before,after,reads:newerReads});
 before=after;mark=observed.mark();const previous=page.getByRole('button',{name:'Previous rows',exact:true});await expect(previous).not.toHaveAttribute('aria-disabled','true');await previous.click();await expect.poll(async()=>(await timeline668(page)).rows[0]?.seq).toBeLessThan(before.rows[0].seq);after=await timeline668(page);expect(after.active.seq).toBe(after.rows[0].seq);expect(after.rows.filter(r=>r.tabIndex===0)).toHaveLength(1);expect(after.selectedHeading).toEqual(before.selectedHeading);expect(observed.eventReadsSince(mark,history.id)).toHaveLength(0);paging.push({action:'Previous rows',before,after,reads:[]});
 before=after;mark=observed.mark();const next=page.getByRole('button',{name:'Next rows',exact:true});await expect(next).not.toHaveAttribute('aria-disabled','true');await next.focus();await page.keyboard.press('Space');
 await expect.poll(async()=>(await timeline668(page)).rows[0]?.seq).toBeGreaterThan(before.rows[0].seq);after=await timeline668(page);expect(after.active.seq).toBeGreaterThan(before.rows.at(-1).seq);expect(after.rows.filter(r=>r.tabIndex===0)).toHaveLength(1);expect(after.selectedHeading).toEqual(before.selectedHeading);expect(observed.eventReadsSince(mark,history.id)).toHaveLength(0);paging.push({action:'Next rows',before,after,reads:[]});
 before=after;mark=observed.mark();const last=(await snapshot(request,history.id,origin)).lastEventSeq;const follow=page.getByRole('button',{name:'Follow live',exact:true});await follow.focus();await page.keyboard.press('Enter');await expect(follow).toHaveAttribute('aria-disabled','true');await expect(follow).toBeFocused();await observed.drain();after=await timeline668(page);expect(after.rows.at(-1).seq).toBe(last);expect(after.rows.filter(r=>r.current==='true').map(r=>r.seq)).toEqual([last]);expect(after.selectedHeading).toEqual([]);
 const liveReads=observed.eventReadsSince(mark,history.id);expect(liveReads.length).toBeGreaterThanOrEqual(1);expect(liveReads.length).toBeLessThanOrEqual(9);expect(liveReads[0].query).toEqual({around:String(last),limit:'128'});for(const r of liveReads)expect(r.status).toBe(200);
 expect(observed.commandsSince(mark)).toHaveLength(0);paging.push({action:'Follow live',before,after,reads:liveReads,off:await off668(page,observed,['Follow live'],history.id)});prove('history.paging-six',paging);
});
for(const mode of [{key:'mark',trigger:'Review delete-ready history',title:'Mark selected history delete-ready?',confirm:'Confirm delete-ready selection',after:true},{key:'withdraw',trigger:'Withdraw delete-ready mark',title:'Withdraw deletion approval?',confirm:'Confirm withdrawal',after:false}]){
 test('668 history '+mode.key+' real review/footer',async({page,request},info)=>{
  const cancellations=[];
  for(const cell of CORE){await visit(page,'/app/runs/'+history.id,cell,history.origin);const trigger=page.getByRole('button',{name:mode.trigger,exact:true});await trigger.click();const dialog=page.getByRole('dialog',{name:mode.title});await expect(dialog.getByRole('button',{name:mode.confirm,exact:true})).toBeEnabled();await capture(page,info,mode.key,cell,['Cancel',mode.confirm],dialog);cancellations.push({cell:cell.key,...await cancel(page,dialog,trigger)});}
  await visit(page,'/app/runs/'+history.id,CORE[1],history.origin);await page.getByRole('button',{name:mode.trigger,exact:true}).click();const dialog=page.getByRole('dialog',{name:mode.title});let mark=observed.mark();await dialog.getByRole('button',{name:'Cancel',exact:true}).click();await expect(dialog).toBeHidden();await frames(page);expect(observed.commandsSince(mark)).toHaveLength(0);expect(Boolean((await snapshot(request,history.id,history.origin)).deletionApproval)).toBe(!mode.after);prove('history.'+mode.key+'-cancel',{cancellations,buttonCancelCommands:observed.commandsSince(mark)});
  mark=observed.mark();await page.getByRole('button',{name:mode.trigger,exact:true}).click();await expect(dialog.getByRole('button',{name:mode.confirm,exact:true})).toBeEnabled();await observed.drain();const previews=observed.since(mark).filter(r=>r.path==='/runs/deletion-eligibility/preview');expect(previews).toHaveLength(1);expect(previews[0].body).toEqual({runIds:[history.id]});const preview=previews[0].response;
  const held=await held668(page,'POST','/runs/deletion-eligibility');mark=observed.mark();
  try{await dialog.getByRole('button',{name:mode.confirm,exact:true}).click();await held.ready();await expect(dialog.getByRole('button',{name:'Saving…',exact:true})).toBeDisabled();await expect(dialog.getByRole('button',{name:'Cancel',exact:true})).toBeDisabled();for(const name of ['Review delete-ready history','Withdraw delete-ready mark'])await expect(page.getByRole('button',{name,exact:true,includeHidden:true})).toBeDisabled();await page.keyboard.press('Escape');await expect(dialog).toBeVisible();await frames(page);expect(observed.commandsSince(mark)).toHaveLength(1);held.release();await expect.poll(async()=>Boolean((await snapshot(request,history.id,history.origin)).deletionApproval)).toBe(mode.after);const sent=await oneCommand668(observed,mark,'/runs/deletion-eligibility',200);expect(sent.body).toEqual({runIds:[history.id],action:mode.key,token:preview.token,confirmed:true});prove('history.'+mode.key+'-save',{preview,sent,held:held.receipt()});mutations.push({kind:mode.key,oneReviewedId:history.id,result:mode.after});}finally{await held.close();}
 });
}
test('668 Replay footer and one deliberate new run',async({page,request},info)=>{
 const cancellations=[];
 for(const cell of CORE){await visit(page,'/app/runs/'+history.id,cell,history.origin);const trigger=page.getByRole('button',{name:'Replay...',exact:true});await trigger.click();const d=page.getByRole('dialog',{name:'Replay as a new run'});await capture(page,info,'replay',cell,['Create replay run','Cancel'],d);cancellations.push({cell:cell.key,...await cancel(page,d,trigger)});}
 await visit(page,'/app/runs/'+history.id,CORE[1],history.origin);const trigger=page.getByRole('button',{name:'Replay...',exact:true});await trigger.click();const d=page.getByRole('dialog',{name:'Replay as a new run'});let mark=observed.mark();await d.getByRole('button',{name:'Cancel',exact:true}).click();await expect(d).toBeHidden();await expect(trigger).toBeFocused();await frames(page);expect(observed.commandsSince(mark)).toHaveLength(0);prove('replay.cancel',{cancellations,buttonCancelCommands:observed.commandsSince(mark)});
 await trigger.click();await d.getByLabel('Replay from node').selectOption('done');const before=await snapshot(request,history.id,history.origin);const held=await held668(page,'POST','/runs/'+history.id+'/replay');mark=observed.mark();
 try{const response=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/runs/'+history.id+'/replay');await d.getByRole('button',{name:'Create replay run',exact:true}).click();await held.ready();await expect(d.getByRole('button',{name:'Create replay run',exact:true})).toBeDisabled();await expect(d.getByRole('button',{name:'Cancel',exact:true})).toBeDisabled();await page.keyboard.press('Escape');await expect(d).toBeVisible();expect(observed.commandsSince(mark)).toHaveLength(1);held.release();const r=await response;expect(r.status()).toBe(202);const fork=(await r.json()).run;expect(fork.id).not.toBe(history.id);await expect(page).toHaveURL(new RegExp('/app/runs/'+fork.id+'$'));const sent=await oneCommand668(observed,mark,'/runs/'+history.id+'/replay',202);expect(sent.body).toEqual({nodeId:'done',observedSeq:before.recovery.observedSeq});prove('replay.pending-once',{held:held.receipt(),sent,fork:fork.id});mutations.push({kind:'replay',source:history.id,fork:fork.id});}finally{await held.close();}
});
test('668 fresh session short/unbroken real provider fixture',async({page,request},info)=>{
 short=await missing(request,'worker');long=await missing(request,'worker'+'W'.repeat(58));
 for(const [label,run,node] of [['fresh-short',short,'worker'],['fresh-long',long,'worker'+'W'.repeat(58)]]){
  for(const cell of CORE){await visit(page,'/app/runs/'+run.id,cell);await capture(page,info,label,cell,['Start fresh session for '+node]);if(label==='fresh-long'&&cell.text===200)expect(ledger[label+'/'+cell.key].controls['Start fresh session for '+node].lines).toBeGreaterThan(1);}
 }
 await control(request,'/harness/script',{turns:[{finalText:'Recovered task'}]});await visit(page,'/app/runs/'+long.id,CORE[1]);const before=await snapshot(request,long.id);const failureQuery={around:before.lastEventSeq,limit:128};const failure=await request.get('/runs/'+long.id+'/events',{params:failureQuery});expect(failure.ok()).toBe(true);const failurePage=await failure.json();const failed=failurePage.items.findLast(event=>event.type==='run.failed'&&event.runId===long.id&&event.failure.code==='HARNESS_SESSION_MISSING'&&event.failure.nodeId===before.failure.nodeId&&event.failure.missingSession?.visitId===before.failure.missingSession.visitId);expect(failed).toBeTruthy();
 const held=await held668(page,'POST','/runs/'+long.id+'/recover-session');const mark=observed.mark();const button=page.getByRole('button',{name:'Start fresh session for '+'worker'+'W'.repeat(58),exact:true});
 try{await button.focus();await page.keyboard.press('Enter');await held.ready();await expect(button).toBeDisabled();await page.keyboard.press('Enter');await frames(page);expect(observed.commandsSince(mark)).toHaveLength(1);held.release();await ready(request,long,'succeeded');const sent=await oneCommand668(observed,mark,'/runs/'+long.id+'/recover-session',200);expect(sent.body).toEqual({nodeId:before.failure.nodeId,failureSeq:failed.seq});prove('fresh.pending-once',{failureRead:{query:failureQuery,matchedEvent:failed},beforeFailure:{nodeId:before.failure.nodeId,visitId:before.failure.missingSession.visitId,failureSeq:failed.seq},held:held.receipt(),sent});}finally{await held.close();}
});
test('668 Recover script real lifecycle, own labels, cancellation and replay',async({page,request},info)=>{
 test.setTimeout(180000);const f=await uncertain668({...binding.native,nativeChildSpawnGranted:binding.nativeChildSpawnGranted,inheritedJobNoBreakawayVerified:binding.inheritedJobNoBreakawayVerified,definitionFormat:CURRENT_DEFINITION_FORMAT},request);let finished=false;
 try{
  const cancellations=[];
  for(const cell of CORE){await visit(page,'/app/runs/'+f.id,cell,f.origin);await expect(page.getByText('Failed: SCRIPT_OUTCOME_UNCERTAIN',{exact:true})).toBeVisible();const trigger=page.getByRole('button',{name:'Recover script',exact:true});const triggerBox=await measure(trigger,'Recover script');assertControl(triggerBox);await trigger.click();const d=page.getByRole('dialog',{name:'Recover script'});await capture(page,info,'script',cell,['Resume','Replay','Cancel'],d);ledger['script/'+cell.key].controls['Recover script']=triggerBox;expected['script/'+cell.key].push('Recover script');cancellations.push({cell:cell.key,...await cancel(page,d,trigger)});expect(await f.count()).toBe(1);}
  await visit(page,'/app/runs/'+f.id,CORE[1],f.origin);let mark=observed.mark();await expect(page.getByRole('button',{name:'Resume',exact:true})).toBeDisabled();await page.getByRole('button',{name:'Replay...',exact:true}).click();const plain=page.getByRole('dialog',{name:'Replay as a new run'});await plain.getByLabel('Replay from node').selectOption('script');await expect(plain.getByRole('button',{name:'Create replay run',exact:true})).toBeDisabled();await expect(plain.getByRole('checkbox',{name:/I explicitly allow/})).not.toBeChecked();await cancel(page,plain,page.getByRole('button',{name:'Replay...',exact:true}));expect(observed.commandsSince(mark)).toHaveLength(0);prove('script.consent-refusal',{snapshot:(await f.call('get','/runs/'+f.id)).recovery,commands:observed.commandsSince(mark),markers:await f.count()});
  const trigger=page.getByRole('button',{name:'Recover script',exact:true});await trigger.click();const d=page.getByRole('dialog',{name:'Recover script'});mark=observed.mark();await d.getByRole('button',{name:'Cancel',exact:true}).click();await expect(d).toBeHidden();await expect(trigger).toBeFocused();await frames(page);expect(observed.commandsSince(mark)).toHaveLength(0);expect(await f.count()).toBe(1);prove('script.cancel',{cancellations,buttonCancelCommands:observed.commandsSince(mark),markers:1});
  await trigger.click();const before=await f.call('get','/runs/'+f.id);const held=await held668(page,'POST','/runs/'+f.id+'/replay');mark=observed.mark();
  try{const response=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/runs/'+f.id+'/replay');await d.getByRole('button',{name:'Replay',exact:true}).click();await held.ready();for(const name of ['Resume','Replay','Cancel'])await expect(d.getByRole('button',{name,exact:true})).toBeDisabled();await expect(page.getByRole('button',{name:'Recover script',exact:true,includeHidden:true})).toBeDisabled();await page.keyboard.press('Escape');await expect(d).toBeVisible();expect(await f.count()).toBe(1);expect(observed.commandsSince(mark)).toHaveLength(1);held.release();const r=await response;expect(r.status()).toBe(202);const fork=(await r.json()).run;expect(fork.id).not.toBe(f.id);await expect(page).toHaveURL(new RegExp('/app/runs/'+fork.id+'$'));await expect.poll(f.count).toBe(2);const sent=await oneCommand668(observed,mark,'/runs/'+f.id+'/replay',202);expect(sent.body).toEqual({nodeId:'script',observedSeq:before.recovery.observedSeq,retryUncertainScript:true});prove('script.pending-once',{held:held.receipt(),sent,fork:fork.id,markers:2});await f.finish();finished=true;}finally{await held.close();}
 }finally{if(!finished)await f.dispose();}
});
test('668 Start run and unchanged default served controls',async({page,request},info)=>{
 for(const cell of [...CORE,...EXTRA]){await visit(page,'/app/runs/new?loop='+manual,cell);await capture(page,info,'new-run',cell,['Start run']);}
 await visit(page,'/app/runs/new?loop='+manual,CORE[1]);const held=await held668(page,'POST','/loops/'+manual+'/runs');const mark=observed.mark();
 try{const r=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/loops/'+manual+'/runs');await page.getByRole('button',{name:'Start run',exact:true}).click();await held.ready();await expect(page.getByRole('button',{name:'Start run',exact:true})).toBeDisabled();await page.getByRole('textbox',{name:'Input (JSON)',exact:true}).press('Enter');await frames(page);expect(observed.commandsSince(mark)).toHaveLength(1);held.release();const response=await r;expect(response.status()).toBe(202);const fork=(await response.json()).run;await expect(page).toHaveURL(new RegExp('/app/runs/'+fork.id+'$'));const sent=await oneCommand668(observed,mark,'/loops/'+manual+'/runs',202);expect(sent.body.triggerNodeId).toBe('start');expect(sent.body.versionId).toBeTruthy();prove('form.start-pending-once',{held:held.receipt(),sent,runId:fork.id});}finally{await held.close();}
});
test.afterEach(async({},info)=>{network.push({test:info.title,rows:await observed.finish()});if(info.status!==info.expectedStatus)failures.push({test:info.title,status:info.status,errors:info.errors});});
test.afterAll(async()=>{
 await saveNew(join(binding.output,'geometry.json'),ledger);await saveNew(join(binding.output,'expected.json'),expected);await saveNew(join(binding.output,'visits.json'),{role:binding.role,visits,count:visits.length,incomplete:visits.length!==45,failures});await saveNew(join(binding.output,'mutations.json'),mutations);
 await saveNew(join(binding.output,'public-network.json'),network);await saveNew(join(binding.output,'public-semantics.json'),{role:binding.role,checks:semantics,required:requiredSemanticChecks});
 if(!failures.length){if(visits.length!==45)throw Error('Expected exactly45 capture visits per build');expect(semantics.map(v=>v.id).sort()).toEqual([...requiredSemanticChecks].sort());}
});

