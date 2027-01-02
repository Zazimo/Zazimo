'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {chromium}=require('playwright');
const html=readFileSync(join(__dirname,'..','index.html'),'utf8');
test('no unconditional smooth programmatic navigation remains',()=>{
 assert(!/behavior\s*:\s*["']smooth["']/.test(html));
});
for(const width of [390,1280]){
 test('navigation respects a changed motion preference and returns keyboard focus at '+width,{timeout:60000},async()=>{
  const browser=await chromium.launch();
  const context=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block'});
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>route.request().url()==='https://app.invalid/'?route.fulfill({contentType:'text/html',body:html}):route.abort());
  await page.addInitScript(()=>{
   const calls=window.__navigationScrollCalls=[];
   const elementScroll=Element.prototype.scrollIntoView;
   Element.prototype.scrollIntoView=function(options){
    if(options&&typeof options==='object'&&Object.hasOwn(options,'behavior'))calls.push({kind:'element',target:this.id,behavior:options.behavior});
    return elementScroll.call(this,options);
   };
   const windowScroll=window.scrollTo.bind(window);
   window.scrollTo=(...args)=>{
    const options=args[0];
    if(options&&typeof options==='object'&&Object.hasOwn(options,'behavior'))calls.push({kind:'window',target:String(options.top),behavior:options.behavior});
    return windowScroll(...args);
   };
  });
  async function expectClick(selector,kind,target,behavior){
   await page.evaluate(sel=>{window.__navigationScrollCalls.length=0;const node=document.querySelector(sel);if(!node)throw Error(sel);node.click();},selector);
   await page.waitForFunction(({kind,target,behavior})=>window.__navigationScrollCalls.some(c=>c.kind===kind&&c.target===target&&c.behavior===behavior),{kind,target,behavior});
   const relevant=await page.evaluate(({kind,target})=>window.__navigationScrollCalls.filter(c=>c.kind===kind&&c.target===target),{kind,target});
   assert(relevant.every(c=>c.behavior===behavior),JSON.stringify(relevant));
  }
  try{
   await page.goto('https://app.invalid/',{waitUntil:'domcontentloaded'});
   for(const reducedMotion of ['no-preference','reduce']){
    await page.emulateMedia({reducedMotion});
    const behavior=reducedMotion==='reduce'?'auto':'smooth';
    await expectClick('#authOpen','element','authPanel',behavior);
    await expectClick('#premiumOpen','element','premiumPanel',behavior);
    await expectClick('.hero-secondary','element','form',behavior);
    if(width<650){
     await expectClick('#mobileNav [data-destination="discover"]','element','activitySearch',behavior);
     await expectClick('#mobileNav [data-destination="home"]','window','0',behavior);
     await expectClick('#mobileNav [data-destination="messages"]','element','authPanel',behavior);
    }
    await page.evaluate(()=>window.scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'}));
    await page.waitForFunction(()=>document.getElementById('backToTop').classList.contains('is-visible'));
    await page.locator('#backToTop').focus();
    await page.evaluate(()=>{window.__navigationScrollCalls.length=0;});
    await page.keyboard.press('Enter');
    await page.waitForFunction(behavior=>window.__navigationScrollCalls.some(c=>c.kind==='window'&&c.target==='0'&&c.behavior===behavior),behavior);
    await page.waitForFunction(()=>window.scrollY===0&&document.getElementById('backToTop').getAttribute('aria-hidden')==='true');
    assert.equal(await page.evaluate(()=>document.activeElement.id),'hero-title');
   }
   await page.emulateMedia({reducedMotion:'no-preference'});
   await expectClick('#authOpen','element','authPanel','smooth');
   assert.deepEqual(errors,[]);
  }finally{await context.close();await browser.close();}
 });
}
