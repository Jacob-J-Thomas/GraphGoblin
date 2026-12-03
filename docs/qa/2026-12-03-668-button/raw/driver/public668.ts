// Source-prepared #668 observer. No invented API responses or product-state injection.
import { expect, type Page, type Request, type Route } from '@playwright/test';
type Row = { ordinal:number; method:string; path:string; query:Record<string,string>; body:unknown; status?:number; response?:any; responseReadError?:string };
export const requiredSemanticChecks = [
 'waiting.resume-disabled','waiting.timeline-off','run.cancel-once','run.pause-once','run.resume-once',
 'form.invalid-no-command','form.input-pending-once','history.paging-six','history.busy-no-op',
 'history.mark-cancel','history.mark-save','history.withdraw-cancel','history.withdraw-save',
 'replay.cancel','replay.pending-once','fresh.pending-once','script.cancel',
 'script.consent-refusal','script.pending-once','form.start-pending-once',
];
export const command = (r:Row) => r.method !== 'GET' && r.path !== '/runs/deletion-eligibility/preview';
export async function frames(page:Page) { await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())))); }
export function public668(page:Page) {
 const rows:Row[]=[]; const byRequest=new Map<Request,Row>(); const pending=new Set<Promise<void>>();
 const onRequest=(request:Request)=>{
  const url=new URL(request.url());
  if(url.hostname!=='127.0.0.1'||!/^\/(runs(?:\/|$)|loops\/[^/]+\/runs$)/.test(url.pathname))return;
  let body:unknown;try{body=request.postDataJSON();}catch{body=request.postData();}
  const row:Row={ordinal:rows.length,method:request.method(),path:url.pathname,query:Object.fromEntries(url.searchParams),body};rows.push(row);byRequest.set(request,row);
 };
 const onResponse=(response:any)=>{
  const row=byRequest.get(response.request());if(!row)return;row.status=response.status();
  if(!response.headers()['content-type']?.includes('application/json'))return;
  const job=(async()=>{
   try{
    const body=await response.json();
    // Event payloads/threads may contain arbitrary content: retain the public sequence/type and cursors only.
    row.response=row.path.endsWith('/events')?{items:body.items?.map((item:any)=>({seq:item.seq,type:item.type})),nextAfter:body.nextAfter,hasMore:body.hasMore,olderCursor:body.olderCursor,newerCursor:body.newerCursor}:
     row.path.endsWith('/thread')?{historicalThreadRead:true}:row.method==='GET'?{id:body.id,status:body.status,lastEventSeq:body.lastEventSeq,deletionApproval:!!body.deletionApproval,recovery:body.recovery,waiting:body.waiting}:body;
   }catch(error){row.responseReadError=String(error);}
  })();pending.add(job);void job.finally(()=>pending.delete(job));
 };
 page.on('request',onRequest);page.on('response',onResponse);
 const since=(mark:number)=>rows.slice(mark);
 return { rows, mark:()=>rows.length,since,
  commandsSince:(mark:number)=>since(mark).filter(command),
  eventReadsSince:(mark:number,id:string)=>since(mark).filter(r=>r.method==='GET'&&r.path==='/runs/'+id+'/events'&&r.query.limit==='128'),
  drain:async()=>{await Promise.all([...pending]);},
  finish:async()=>{await Promise.all([...pending]);page.off('request',onRequest);page.off('response',onResponse);return rows;},
 };
}
export async function timeline668(page:Page) {
 const list=page.getByRole('list',{name:'Timeline',exact:true});
 return {rows:await list.locator('button[data-seq]').evaluateAll(buttons=>buttons.map(b=>({seq:Number((b as HTMLElement).dataset.seq),tabIndex:(b as HTMLElement).tabIndex,current:b.getAttribute('aria-current')}))),
  selectedHeading:await page.getByRole('heading',{name:/^Thread at event /}).allTextContents(),
  windowText:await page.getByText(/^Showing events \d+–\d+ of the retained window\.$/).allTextContents(),
  active:await page.evaluate(()=>({seq:Number((document.activeElement as HTMLElement)?.dataset?.seq)||null,name:document.activeElement?.textContent?.trim()})),
  followingOff:await page.getByRole('button',{name:'Follow live',exact:true}).getAttribute('aria-disabled')};
}
export async function off668(page:Page,observer:ReturnType<typeof public668>,names:string[],runId:string) {
 const before=await timeline668(page),mark=observer.mark();
 for(const name of names){const b=page.getByRole('button',{name,exact:true});await expect(b).toHaveAttribute('aria-disabled','true');await expect(b).toHaveJSProperty('disabled',false);await b.focus();await page.keyboard.press('Enter');await page.keyboard.press('Space');await expect(b).toBeFocused();}
 await frames(page);const after=await timeline668(page);
 expect(after.rows).toEqual(before.rows);expect(after.selectedHeading).toEqual(before.selectedHeading);expect(after.followingOff).toBe(before.followingOff);
 expect(observer.eventReadsSince(mark,runId)).toHaveLength(0);expect(observer.commandsSince(mark)).toHaveLength(0);
 return {names,before,after,network:observer.since(mark)};
}
export async function held668(page:Page,method:string,path:string) {
 let release!:()=>void;const barrier=new Promise<void>(r=>{release=r;});let count=0;const duplicateRequests:string[]=[];
 const match=(url:URL)=>url.hostname==='127.0.0.1'&&url.pathname===path;
 const continuations:Promise<void>[]=[];
 const handler=(route:Route)=>{const continuation=(async()=>{
  if(route.request().method()!==method){await route.fallback();return;}
  count++;
  // Record/fail a duplicate rather than letting an unexpected second external effect happen.
  if(count!==1){duplicateRequests.push(route.request().url());await route.abort('failed');return;}
  await barrier;await route.continue();
 })();continuations.push(continuation);return continuation;};
 await page.route(match,handler);
 return {ready:async()=>{await expect.poll(()=>count).toBe(1);},release,
  close:async()=>{release();await Promise.all(continuations);await page.unroute(match,handler);expect(duplicateRequests,'duplicate public intent').toEqual([]);},
  receipt:()=>({method,path,count,duplicateRequests,transport:'one real request held before normal continue; no fulfilled/fabricated response'})};
}
export async function oneCommand668(observer:ReturnType<typeof public668>,mark:number,path:string,status:number) {
 await observer.drain();const commands=observer.commandsSince(mark);expect(commands).toHaveLength(1);expect(commands[0].path).toBe(path);expect(commands[0].status).toBe(status);return commands[0];
}
