/* Independent scratch-only observer. No production functions or candidate test helpers imported. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const [repo, out, commit] = process.argv.slice(2);
const web = path.join(repo, 'apps/web');
const requireWeb = createRequire(path.join(web, 'package.json'));
const { chromium } = requireWeb('@playwright/test');
let CURRENT_DEFINITION_FORMAT;
const EDGE = 'fit-repeat-edge';
const report = { commit, startedAt:new Date().toISOString(), observations:[], controls:[], writes:[], boundary:'Disposable fake-harness server; public API and DOM/gestures only' };
const persist = () => fs.writeFileSync(path.join(out,'observations.json'), JSON.stringify(report,null,2)+'\n');
const fixture = (name, route) => ({
  schemaVersion:CURRENT_DEFINITION_FORMAT, name,
  nodes:[
    {id:'start',kind:'trigger',label:'Manual entry',config:{type:'manual'},ui:{x:0,y:257}},
    {id:'subject',kind:'decision',label:'Topology subject',config:{kind:'llm',harness:'codex',instructions:'Choose an available route.',model:{mode:'inherit'},effort:{mode:'inherit'},routes:[{id:'accept',label:'Take this route'},{id:'decline',label:'Use fallback',repeat:true}],maxPasses:3},ui:{x:345,y:70}},
    {id:'done',kind:'exit',label:'Success terminal',config:{outcome:'success',returns:'"first"'},ui:{x:705,y:35}},
    {id:'other',kind:'exit',label:'Failure terminal',config:{outcome:'failure',returns:'"second"'},ui:{x:705,y:233}},
    {id:'spent',kind:'exit',label:'Exhausted terminal',config:{outcome:'exhausted',returns:'"spent"'},ui:{x:705,y:425}},
    {id:'work',kind:'mutate',label:'Return to the gate',config:{operations:[{op:'append-message',role:'note',content:'Fixture topology'}]},ui:{x:25,y:35}},
    {id:'work-more',kind:'mutate',label:'Alternate return',config:{operations:[{op:'append-message',role:'note',content:'Fixture topology'}]},ui:{x:25,y:455}},
    {id:'spent-more',kind:'exit',label:'Alternate exhaustion',config:{outcome:'exhausted',returns:'"alt spent"'},ui:{x:705,y:617}},
  ],
  edges:[
    {id:'control',from:{node:'start',port:'out'},to:{node:'subject'},ui:{route:[250]}},
    {id:'reenter',from:{node:'work',port:'out'},to:{node:'subject'}},
    {id:'reenter-more',from:{node:'work-more',port:'out'},to:{node:'subject'}},
    {id:EDGE,from:{node:'subject',port:'decline'},to:{node:'work'},...(route?{ui:{route}}:{})},
    {id:'fit-ordinary-edge',from:{node:'subject',port:'accept'},to:{node:'other'}},
    {id:'fit-spent-edge',from:{node:'subject',port:'limit-reached'},to:{node:'spent'}},
  ],
});
let browser, server;
const edge = page => page.locator(`.react-flow__edge[data-id="${EDGE}"]`);
async function settle(page) {
  await page.evaluate(() => document.fonts.ready);
  await page.locator('.react-flow__viewport').evaluate(async el => {
    let prior=el.getAttribute('style'), stable=0;
    for(let i=0;i<240;i++){
      await new Promise(requestAnimationFrame);
      const next=el.getAttribute('style'); stable=next===prior?stable+1:0; prior=next;
      if(stable>=8)return;
    }
    throw Error('Viewport did not settle');
  });
}
async function select(page) {
  const e=edge(page);
  if(!await e.evaluate(el=>el.classList.contains('selected'))){
    await e.focus(); await page.keyboard.press('Enter');
  }
  await e.getByRole('button',{name:'Remove connection',exact:true}).waitFor({state:'visible'});
  await page.waitForFunction(id=>!document.querySelector(`.react-flow__edge[data-id="${id}"] button[data-gesture]`),EDGE);
}
async function measure(page, stage) {
  const value=await edge(page).evaluate(el=>{
    const rect=r=>Object.fromEntries(['left','right','top','bottom','width','height'].map(k=>[k,r[k]]));
    const row=el.querySelector('.gg-route-toolbar');
    const remove=[...row.querySelectorAll('button')].find(b=>b.textContent.trim()==='Remove connection');
    const box=remove.getBoundingClientRect(), pane=el.closest('.react-flow').getBoundingClientRect();
    const label=el.querySelector('.react-flow__edge-textbg').getBoundingClientRect();
    const hits=[];
    for(let y=0;y<7;y++)for(let x=0;x<9;x++){
      const px=box.left+4+(box.width-8)*x/8, py=box.top+4+(box.height-8)*y/6;
      const found=document.elementFromPoint(px,py);
      hits.push({x:px,y:py,hit:!!found&&remove.contains(found),tag:found?.tagName,classes:found?.getAttribute('class')});
    }
    const children=[...row.children].map(c=>({text:c.textContent.trim(),...rect(c.getBoundingClientRect())}));
    const centres=[...document.querySelectorAll('.react-flow__handle'),...el.querySelectorAll('.gg-route-handle-dot')].map(h=>{
      const r=h.getBoundingClientRect(),x=(r.left+r.right)/2,y=(r.top+r.bottom)/2;
      const hit=document.elementFromPoint(x,y);
      return {x,y,kind:h.classList.contains('react-flow__handle')?'port':'segment',node:h.closest('.react-flow__node')?.getAttribute('data-id'),port:h.getAttribute('data-handleid'),coveredByToolbar:!!hit&&row.contains(hit),hitText:hit?.textContent?.trim()};
    }).filter(p=>p.x>pane.left&&p.x<pane.right&&p.y>pane.top&&p.y<pane.bottom);
    return {placement:row.getAttribute('data-placement'),reportedOverlap:row.hasAttribute('data-covers-handle'),overflow:row.hasAttribute('data-overflow'),pane:rect(pane),row:rect(row.getBoundingClientRect()),remove:rect(box),label:{x:(label.left+label.right)/2,y:(label.top+label.bottom)/2},hitCount:hits.filter(p=>p.hit).length,hits,children,centres,viewport:document.querySelector('.react-flow__viewport').getAttribute('style')};
  });
  value.stage=stage;report.observations.push(value);persist();
  await page.screenshot({path:path.join(out,`${stage}.png`)});
  return value;
}
function contained(g){
  const insets={left:g.row.left-g.pane.left,top:g.row.top-g.pane.top,right:g.pane.right-g.row.right,bottom:g.pane.bottom-g.row.bottom};
  for(const [side,room] of Object.entries(insets))assert(room>=7.5,`${g.stage} ${side} inset ${room}`);
  assert.equal(g.overflow,false);
}
function ordinary(g, expected){
  contained(g);assert.equal(g.hitCount,63);assert.equal(g.reportedOverlap,false);
  assert.equal(g.centres.filter(c=>c.coveredByToolbar).length,0,'Ordinary port/segment centre covered by toolbar');
  assert.equal(g.placement,expected);
  assert(Math.abs(expected==='above'?g.row.bottom-g.label.y+18:g.row.top-g.label.y-18)<.5);
}
async function pan(page,dy){
  const start=await page.locator('.react-flow__pane').evaluate((el,delta)=>{
    const r=el.getBoundingClientRect();
    for(const yf of [.7,.6,.8,.5,.4,.3,.9,.2])for(const xf of [.5,.7,.3,.8,.2,.6,.4]){
      const x=r.left+r.width*xf,y=r.top+r.height*yf;
      if(document.elementFromPoint(x,y)===el&&y+delta>r.top+3&&y+delta<r.bottom-3)return{x,y};
    }
    return null;
  },dy);
  assert(start,'No background pan origin');
  await page.mouse.move(start.x,start.y);await page.mouse.down();
  await page.mouse.move(start.x,start.y+dy,{steps:12});await page.mouse.up();await settle(page);await select(page);
}
async function create(base,name,route){
  const res=await fetch(`${base}/loops`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({definition:fixture(name,route)})});
  assert.equal(res.status,201,await res.text().then(t=>{report.lastCreateResponse=t;return t;}));
  return JSON.parse(report.lastCreateResponse).loop.id;
}
async function open(page,base,id,name){
  await page.goto(`${base}/app/loops/${id}/edit`);
  await page.getByRole('heading',{name,exact:true}).waitFor({state:'visible'});
  await page.getByText('The editor is available. Checking the server and this device before saving changes.',{exact:true}).waitFor({state:'hidden'});
  await edge(page).waitFor({state:'attached'});await settle(page);await select(page);
}
async function rejectControl(name, action){
  let error;try{action();}catch(e){error=e;}
  assert(error,`${name} failed to reject artificial violation`);
  report.controls.push({name,kind:'artificial DOM negative control; not ordinary product behavior',rejected:true,error:String(error)});persist();
}
async function main(){
  ({ CURRENT_DEFINITION_FORMAT } = await import(pathToFileURL(path.join(repo,'packages/contracts/dist/index.js')).href));
  server=spawn(process.execPath,['--conditions=development','--import','tsx','e2e/server.ts'],{cwd:web,stdio:['pipe','pipe','pipe']});
  const log=fs.createWriteStream(path.join(out,'server.log'));
  server.stdout.pipe(log,{end:false});server.stderr.pipe(log,{end:false});
  const base=await new Promise((resolve,reject)=>{
    let text='';const timer=setTimeout(()=>reject(Error('Server readiness timeout')),60000);
    server.stdout.on('data',c=>{text+=String(c);const m=/GG_E2E_READY (\S+)/.exec(text);if(m){clearTimeout(timer);resolve(m[1]);}});
    server.once('exit',code=>{clearTimeout(timer);reject(Error(`Server exited ${code}`));});
  });
  assert(!['4747','4748'].includes(new URL(base).port));report.server={url:base,pid:server.pid};
  browser=await chromium.launch({channel:'msedge',headless:true});
  report.browser={version:browser.version(),channel:'msedge',headless:true};persist();
  for(const theme of ['light','dark']){
    const context=await browser.newContext({viewport:{width:320,height:800}});
    await context.addInitScript(value=>localStorage.setItem('graphgoblin-theme',value),theme);
    await context.tracing.start({screenshots:true,snapshots:true,sources:true});
    const page=await context.newPage();
    page.on('request',req=>{if(req.method()==='PUT'&&new URL(req.url()).pathname.includes('/draft')){report.writes.push({theme,url:req.url(),ifMatch:req.headers()['if-match']});persist();}});
    await context.route('**/*',route=>{const u=new URL(route.request().url());return ['127.0.0.1','localhost',''].includes(u.hostname)?route.continue():route.abort('blockedbyclient');});
    try{
      const name=`Independent QA741 ${theme} ${Date.now()}`;
      const id=await create(base,name);await open(page,base,id,name);
      report.browser.userAgent=await page.evaluate(()=>navigator.userAgent);
      let g=await measure(page,`${theme}-natural`);
      ordinary(g,g.label.y-18-g.row.height>=g.pane.top+8?'above':'below');
      await pan(page,g.pane.top+8+18+g.row.height+24-g.label.y);
      g=await measure(page,`${theme}-above`);ordinary(g,'above');
      await pan(page,g.pane.top+8+18+g.row.height*.35-g.label.y);
      g=await measure(page,`${theme}-below`);ordinary(g,'below');
      assert(g.label.y-18-g.row.height<g.pane.top+8);
      if(theme==='light'){
        await page.evaluate(box=>{const cover=document.createElement('div');cover.id='qa741-artificial-overlay';Object.assign(cover.style,{position:'fixed',left:`${box.left}px`,top:`${box.top}px`,width:`${box.width}px`,height:`${box.height}px`,zIndex:'2147483647',background:'magenta',pointerEvents:'auto'});document.body.append(cover);},g.remove);
        const blocked=await measure(page,'artificial-overlay');await rejectControl('63-hit control',()=>assert.equal(blocked.hitCount,63));
        await page.locator('#qa741-artificial-overlay').evaluate(el=>el.remove());
        const row=edge(page).locator('.gg-route-toolbar');
        const oldStyle=await row.getAttribute('style');
        await row.evaluate(el=>el.style.setProperty('transform','translateX(-1000px)','important'));
        const escaped=await measure(page,'artificial-off-pane');await rejectControl('8-pixel containment control',()=>contained(escaped));
        await row.evaluate((el,value)=>{if(value===null)el.removeAttribute('style');else el.setAttribute('style',value);},oldStyle);
        const restored=await measure(page,'restored-after-artificial-controls');ordinary(restored,'below');
      }
      const d=await edge(page).locator('.react-flow__edge-path').getAttribute('d');
      const corners=[...d.matchAll(/Q\s+(-?\d+(?:\.\d+)?(?:e[-+]?\d+)?)\s+(-?\d+(?:\.\d+)?(?:e[-+]?\d+)?)/g)].map(m=>({x:Number(m[1]),y:Number(m[2])}));
      assert.equal(corners.length,4);
      const crossingName=`Independent QA741 F2 ${theme} ${Date.now()}`;
      const crossing=await create(base,crossingName,[corners[0].x,65,corners[2].x]);
      await open(page,base,crossing,crossingName);g=await measure(page,`${theme}-f2-before-pan`);
      await pan(page,g.pane.top+8+18+g.row.height/2-g.label.y);
      g=await measure(page,`${theme}-f2-accepted`);
      contained(g);assert.equal(g.hitCount,63);assert.equal(g.placement,'clamp');assert.equal(g.reportedOverlap,true);
      assert(g.label.y-18-g.row.height<g.pane.top+8);assert(Math.abs(g.row.top-g.label.y-18)<.5);
      assert.deepEqual(g.children.map(c=>c.text),['Crosses a card','Reset route','Remove connection']);
      for(const child of g.children.slice(0,-1))assert(g.children.at(-1).top>=child.bottom);
      assert(g.row.width<=g.pane.width-16+.5);
      assert.equal(report.writes.filter(w=>w.theme===theme).length,0,'Camera moves or artificial probes wrote a draft');
    }finally{
      await context.tracing.stop({path:path.join(out,`${theme}-trace.zip`)});
      await context.close();
    }
  }
  report.outcome='pass';
}
main().catch(error=>{report.outcome='fail';report.error=error.stack;console.error(error);process.exitCode=1;}).finally(async()=>{
  if(browser)await browser.close();
  if(server&&server.exitCode===null){
    server.stdin.end('stop\n');
    await new Promise(resolve=>{const timer=setTimeout(()=>{server.kill();resolve();},10000);server.once('exit',()=>{clearTimeout(timer);resolve();});});
  }
  report.finishedAt=new Date().toISOString();persist();console.log(JSON.stringify({outcome:report.outcome,observations:report.observations.length,controls:report.controls},null,2));
});
