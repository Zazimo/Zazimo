import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const browser=await chromium.launch();
try {
 for(const [mode,premium] of [['Free',false],['Premium',true]]){
  for(const width of [390,1280]){
   const page=await browser.newPage({viewport:{width,height:844},serviceWorkers:'block'});page.setDefaultTimeout(7500);
   const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.route('**/*',route=>route.request().isNavigationRequest()&&new URL(route.request().url()).origin==='https://app.invalid'?route.fulfill({contentType:'text/html',body:html}):route.abort());
   await page.addInitScript(flag=>{
    window.fetch=async (url,options={})=>{
     const u=new URL(url,location.href);
     if(u.pathname==='/rest/v1/premium_entitlements')return Response.json(flag?[{valid_until:'2099-01-01T10:00:00Z'}]:[]);
     return Response.json([]);
    };
   },premium);
   await page.goto('https://app.invalid/');
   const state=await page.evaluate(async()=>{
    session={user:{id:'11111111-1111-4111-8111-111111111111'},access_token:'synthetic'};
    blockedIds=[];
    const select=document.getElementById('messageRecipient');select.replaceChildren(new Option('Peer','22222222-2222-4222-8222-222222222222'));
    await refreshLiveDurationOptions();
    const d=document.getElementById('liveLocationDuration');
    return {duration:d.value,allowed:[...d.options].filter(o=>!o.disabled).map(o=>Number(o.value)),precise:document.getElementById('liveLocationPrecise').checked};
   });
   assert.deepEqual(state.allowed,premium?[15,60,240,480,720,1440]:[15]);
   assert.equal(state.duration,'15','Shortest consent window by default');
   assert.equal(state.precise,false,'No precise opt-in by default');
   assert.deepEqual(errors,[]);
   console.log('PASS: '+mode+' mode '+width+'px — permitted durations '+state.allowed.join(',')+', approximate by default');
   await page.close();
  }
 }
} finally {await browser.close();}
