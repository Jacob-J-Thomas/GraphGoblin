// Independent #668 browser geometry. Preparation only; never imported during preparation.
import { readFile, writeFile } from 'node:fs/promises';
export const CORE = [
  { key:'wide-light', width:1440, text:100, theme:'light' },
  { key:'narrow-text-light', width:320, text:200, theme:'light' },
  { key:'wide-dark', width:1440, text:100, theme:'dark' },
  { key:'narrow-text-dark', width:320, text:200, theme:'dark' },
];
export const EXTRA = [
  { key:'narrow-light', width:320, text:100, theme:'light' },
  { key:'wide-text-light', width:1440, text:200, theme:'light' },
];
const near = (a,b) => Math.abs(a-b) <= .5;
export async function measure(locator, expectedName, wrapping=true) {
  if (await locator.count() !== 1 || !await locator.isVisible()) throw Error('Missing/ambiguous control: '+expectedName);
  return locator.evaluate((button, arg) => {
    const rect = e => { const r=e.getBoundingClientRect(); return Object.fromEntries(['left','top','right','bottom','width','height'].map(k=>[k,r[k]])); };
    const b=rect(button), css=getComputedStyle(button);
    const rangeRects=[], text=[];
    const walker=document.createTreeWalker(button,NodeFilter.SHOW_TEXT);
    for(let n=walker.nextNode();n;n=walker.nextNode()) {
      if (!n.textContent.trim() || n.parentElement.closest('svg,[aria-hidden="true"],.sr-only')) continue;
      const r=document.createRange(); r.selectNodeContents(n); text.push(n.textContent);
      for(const v of r.getClientRects()) if(v.width && v.height) rangeRects.push(Object.fromEntries(['left','top','right','bottom','width','height'].map(k=>[k,v[k]])));
    }
    const lines=[...new Set(rangeRects.map(r=>Math.round(r.top*2)/2))];
    const inside=(r,p)=>r.left>=p.left-.5&&r.right<=p.right+.5&&r.top>=p.top-.5&&r.bottom<=p.bottom+.5;
    const parent=button.parentElement, anchor=parent.nextElementSibling;
    const own={left:b.left+parseFloat(css.borderLeftWidth),right:b.right-parseFloat(css.borderRightWidth),top:b.top+parseFloat(css.borderTopWidth),bottom:b.bottom-parseFloat(css.borderBottomWidth)};
    const clipped=rangeRects.some(r=>!inside(r,own));
    const labels=[...button.querySelectorAll(':scope > span')].map(e=>({box:rect(e),whiteSpace:getComputedStyle(e).whiteSpace,overflowWrap:getComputedStyle(e).overflowWrap,clientWidth:e.clientWidth,scrollWidth:e.scrollWidth}));
    const labelClipped=labels.some(l=>l.scrollWidth>l.clientWidth+1);
    const visible=e=>e.getClientRects().length&&!e.closest('[inert]')&&getComputedStyle(e).visibility!=='hidden';
    const focus=[...document.querySelectorAll('a[href],button,input,select,textarea,[tabindex]')].filter(e=>e.tabIndex>=0&&visible(e)).map(e=>({tag:e.tagName,name:(e.getAttribute('aria-label')||e.textContent||e.getAttribute('name')||'').trim().replace(/[0-9A-HJKMNP-TV-Z]{26}/g,'<id>'),disabled:e.disabled===true,ariaDisabled:e.getAttribute('aria-disabled')}));
    return {expectedName:arg.expectedName,wrapping:arg.wrapping,text:text.join(''),box:b,parent:rect(parent),anchor:anchor&&visible(anchor)?rect(anchor):null,labelRanges:rangeRects,lines:lines.length,clipped:clipped||labelClipped,fit:lines.length===1&&!clipped&&!labelClipped,labels,
      type:button.getAttribute('type'),disabled:button.disabled,ariaDisabled:button.getAttribute('aria-disabled'),wrapAttribute:button.hasAttribute('wrap'),
      font:{font:css.font,fontSize:css.fontSize,lineHeight:css.lineHeight,letterSpacing:css.letterSpacing},rootFont:parseFloat(getComputedStyle(document.documentElement).fontSize),
      page:{viewport:document.documentElement.clientWidth,document:document.documentElement.scrollWidth,body:document.body.scrollWidth},focus,
      containedByParent:inside(b,rect(parent)),withinViewport:b.left>=-.5&&b.right<=document.documentElement.clientWidth+.5};
  }, {expectedName,wrapping});
}
export function assertControl(value) {
  if(value.wrapAttribute) throw Error('wrap prop leaked to DOM');
  if(!value.labelRanges.length || value.box.width<=0 || value.box.height<=0) throw Error('Empty control/label');
  if(!value.containedByParent||!value.withinViewport||value.page.document>value.page.viewport+1||value.page.body>value.page.viewport+1) throw Error('Control/document escaped');
  if(value.wrapping && value.clipped) throw Error('Wrapped own label is clipped: '+value.expectedName);
}
export function compare(before,after,expected) {
  const failures=[];
  const keys=Object.keys(expected);
  if(JSON.stringify(Object.keys(before).sort())!==JSON.stringify(keys.sort())||JSON.stringify(Object.keys(after).sort())!==JSON.stringify(keys.sort())) throw Error('Missing/extra baseline/candidate state');
  for(const key of keys) {
    const a=before[key],b=after[key],names=expected[key];
    if(JSON.stringify(Object.keys(a.controls).sort())!==JSON.stringify(names.slice().sort())||JSON.stringify(Object.keys(b.controls).sort())!==JSON.stringify(names.slice().sort())) throw Error('Missing/extra named control '+key);
    for(const name of names) {
      const x=a.controls[name],y=b.controls[name];assertControl(x);assertControl(y);
      if(x.text!==y.text||JSON.stringify(x.focus)!==JSON.stringify(y.focus)) failures.push({key,name,kind:'text/focus-order'});
      // No old intended=reflow bypass. Both fit and already-wrapped ordinary controls stay neutral.
      for(const part of ['box','parent','anchor']) {
        if((x[part]===null)!==(y[part]===null)) failures.push({key,name,part,kind:'missing anchor'});
        else if(x[part]&&['left','top','right','bottom','width','height'].some(e=>!near(x[part][e],y[part][e]))) failures.push({key,name,part,kind:'geometry',before:x[part],after:y[part],fitBoth:x.fit&&y.fit});
      }
      if(JSON.stringify(x.font)!==JSON.stringify(y.font)||x.lines!==y.lines||x.type!==y.type||x.disabled!==y.disabled||x.ariaDisabled!==y.ariaDisabled) failures.push({key,name,kind:'semantics/font/wrapping'});
    }
  }
  return {ok:!failures.length,comparedStates:keys.length,failures,toleranceCssPx:.5};
}
export async function saveNew(path,value) { await writeFile(path,JSON.stringify(value,null,2)+'\n',{flag:'wx'}); }
export async function load(path) { return JSON.parse(await readFile(path,'utf8')); }

