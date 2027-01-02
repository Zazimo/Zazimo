'use strict';
// A real browser and actual service worker on loopback; no hosted accounts,
// APIs, or private application data. Update scenarios use a versioned fixture;
// guest scenarios run the actual application and actual static dependencies.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createServer}=require('node:http');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {chromium}=require('playwright');
const root=join(__dirname,'..');
const worker=readFileSync(join(root,'push-worker.js'),'utf8');
const candidateCache='zazimo-shell-v14-complete-app-shell';
const oldCache='zazimo-shell-fixture-previous';
assert(worker.includes(candidateCache));
const previousWorker=worker.replace(candidateCache,oldCache).replace(',"./activity-photo-preview.js"','');
const catalog=readFileSync(join(root,'data/interest-catalog.json'),'utf8');
const files=new Map([
 ['manifest.webmanifest','application/manifest+json'],
 ['zazimo-icon.svg','image/svg+xml'],
 ['homepage-shortcuts.js','application/javascript'],
 ['activity-photo-preview.js','application/javascript'],
 ['data/interest-catalog.json','application/json']
]);
async function fixture(actualApp=false){
 const state={version:actualApp?'new':'old',failCatalog:false,offline:false,privateCatalog:false};
 const server=createServer((req,res)=>{
  if(state.offline){req.socket.destroy();return;}
  const url=new URL(req.url,'http://127.0.0.1');
  if(!url.pathname.startsWith('/Zazimo/')){res.writeHead(404).end();return;}
  const path=url.pathname.slice('/Zazimo/'.length);
  res.setHeader('Cache-Control','no-cache');
  if(path==='push-worker.js'){
   res.setHeader('Content-Type','application/javascript');
   res.end(state.version==='old'?previousWorker:worker);return;
  }
  if(path===''||path==='index.html'){
   res.setHeader('Content-Type','text/html');
   res.end(actualApp?readFileSync(join(root,'index.html')):'<!doctype html><meta charset="utf-8"><title>shell '+state.version+'</title><h1>shell '+state.version+'</h1>');return;
  }
  if(path==='data/interest-catalog.json'&&state.failCatalog){res.writeHead(503).end('unavailable');return;}
  if(path==='data/interest-catalog.json'&&state.privateCatalog){
   res.setHeader('Cache-Control','private, no-store');res.setHeader('Content-Type','application/json');res.end('["private-fixture"]');return;
  }
  if(files.has(path)){res.setHeader('Content-Type',files.get(path));res.end(readFileSync(join(root,path)));return;}
  res.writeHead(404).end();
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 return {state,origin:'http://127.0.0.1:'+server.address().port+'/Zazimo/',close:()=>new Promise(resolve=>server.close(resolve))};
}
async function update(page){
 return page.evaluate(async()=>{
  const reg=await navigator.serviceWorker.ready;
  return new Promise((resolve,reject)=>{
   let watched;
   const timer=setTimeout(()=>reject(Error('Worker update did not settle')),20000);
   const finish=state=>{clearTimeout(timer);reg.removeEventListener('updatefound',found);resolve(state);};
   function watch(w){
    if(!w||w===watched)return;
    watched=w;
    const check=()=>{if(w.state==='redundant'||w.state==='activated')finish(w.state);};
    w.addEventListener('statechange',check);check();
   }
   function found(){watch(reg.installing);}
   reg.addEventListener('updatefound',found);
   reg.update().then(()=>watch(reg.installing||reg.waiting)).catch(error=>{
    if(!watched){clearTimeout(timer);reg.removeEventListener('updatefound',found);reject(error);}
   });
  });
 });
}
const catalogRead=page=>page.evaluate(async()=>{
 const res=await fetch('./data/interest-catalog.json',{redirect:'error',cache:'no-cache',credentials:'same-origin'});
 if(!res.ok)throw Error('catalog '+res.status);
 return res.text();
});
for(const width of [390,1280]){
 test('complete offline shell, retained previous worker and public cache at '+width, {timeout:90000}, async()=>{
  const {state,origin,close}=await fixture();
  const browser=await chromium.launch();
  const context=await browser.newContext({viewport:{width,height:844},serviceWorkers:'allow'});
  const page=await context.newPage();
  const offline=async value=>{state.offline=value;await context.setOffline(value);};
  try{
   await page.goto(origin);
   await page.evaluate(async()=>{await navigator.serviceWorker.register('./push-worker.js',{scope:'./',updateViaCache:'none'});await navigator.serviceWorker.ready;});
   await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
   assert((await page.evaluate(()=>caches.keys())).includes(oldCache));
   await offline(true);
   await page.reload({waitUntil:'domcontentloaded'});
   assert.equal(await page.title(),'shell old');
   assert.equal(await catalogRead(page),catalog);
   await offline(false);
   state.version='new';state.failCatalog=true;
   assert.equal(await update(page),'redundant','partial update must not activate');
   let keys=await page.evaluate(()=>caches.keys());
   assert(keys.includes(oldCache));assert(!keys.includes(candidateCache));
   await offline(true);
   await page.reload({waitUntil:'domcontentloaded'});
   assert.equal(await page.title(),'shell old','previous shell survives failed update');
   assert.equal(await catalogRead(page),catalog);
   await offline(false);state.failCatalog=false;
   assert.equal(await update(page),'activated');
   await page.waitForFunction(async key=>(await caches.keys()).includes(key),candidateCache);
   keys=await page.evaluate(()=>caches.keys());
   assert(!keys.includes(oldCache),'old cache retired only after a complete installation');
   // A non-public response is returned online but must not replace the cache.
   state.privateCatalog=true;
   assert.equal(await catalogRead(page),'["private-fixture"]');
   state.privateCatalog=false;
   await offline(true);
   await page.goto(origin,{waitUntil:'domcontentloaded'});
   assert.equal(await page.title(),'shell new');
   await page.goto(origin+'index.html',{waitUntil:'domcontentloaded'});
   assert.equal(await page.title(),'shell new');
   assert.equal(await catalogRead(page),catalog);
   await assert.rejects(page.evaluate(()=>fetch('./data/interest-catalog.json?fixture=uncached')));
   await assert.rejects(page.evaluate(()=>fetch('./data/interest-catalog.json',{cache:'no-store'})));
   const cached=await page.evaluate(async key=>(await (await caches.open(key)).keys()).map(request=>new URL(request.url).pathname).sort(),candidateCache);
   assert.deepEqual(cached,['/Zazimo/','/Zazimo/activity-photo-preview.js','/Zazimo/data/interest-catalog.json','/Zazimo/homepage-shortcuts.js','/Zazimo/index.html','/Zazimo/manifest.webmanifest','/Zazimo/zazimo-icon.svg']);
  }finally{await context.close();await browser.close();await close();}
 });
}

for(const width of [390,1280]){
 test('actual guest app starts offline with every required static script at '+width,{timeout:90000},async()=>{
  const {state,origin,close}=await fixture(true);
  const browser=await chromium.launch();
  const context=await browser.newContext({locale:'de-DE',viewport:{width,height:844},serviceWorkers:'allow',reducedMotion:'reduce'});
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  // The actual app runs against this loopback origin only. Abort every other
  // request; no hosted API, analytics, credentials, or accounts are involved.
  await context.route('**/*',route=>new URL(route.request().url()).origin===new URL(origin).origin?route.continue():route.abort());
  try{
   await page.goto(origin,{waitUntil:'load'});
   await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
   const previewPath=origin+'activity-photo-preview.js';
   const cached=await page.evaluate(async({key,url})=>{
    const response=await (await caches.open(key)).match(url);
    return response?response.text():null;
   },{key:candidateCache,url:previewPath});
   assert.equal(cached,readFileSync(join(root,'activity-photo-preview.js'),'utf8'));
   await page.locator('#languageSelect').selectOption('sk');
   await page.locator('#themeToggle').click();
   const theme=await page.getAttribute('html','data-theme');
   assert.equal(theme,'light');
   state.offline=true;
   await context.setOffline(true);
   await page.reload({waitUntil:'load'});
   await page.locator('#connectionStatus').waitFor({state:'visible'});
   assert.match(await page.innerText('#connectionStatus'),/Offline/);
   assert.equal(await page.inputValue('#languageSelect'),'sk');
   assert.equal(await page.innerText('#userState'),'Režim hosťa');
   assert.equal(await page.getAttribute('html','data-theme'),theme);
   assert.equal(await page.evaluate(()=>typeof activityPhotoDimensions),'function');
   assert.equal(await catalogRead(page),catalog);
   await page.locator('[data-hero-search="Wandern"]').click();
   assert.equal(await page.inputValue('#activitySearch'),'Turistika');
   assert.deepEqual(await page.locator('#activities article h3').allTextContents(),['Spoločná túra']);
   const keys=await page.evaluate(async key=>(await (await caches.open(key)).keys()).map(request=>new URL(request.url).pathname).sort(),candidateCache);
   assert.deepEqual(keys,['/Zazimo/','/Zazimo/activity-photo-preview.js','/Zazimo/data/interest-catalog.json','/Zazimo/homepage-shortcuts.js','/Zazimo/index.html','/Zazimo/manifest.webmanifest','/Zazimo/zazimo-icon.svg']);
   assert.deepEqual(errors,[]);
  }finally{await context.close();await browser.close();await close();}
 });
}

for(const width of [390,1280]){
 test('actual app update preserves current page on offline or failed registration and retries at '+width,{timeout:90000},async()=>{
  const {state,origin,close}=await fixture(true);
  state.version='old';
  const browser=await chromium.launch();
  const context=await browser.newContext({locale:'de-DE',viewport:{width,height:844},serviceWorkers:'allow',reducedMotion:'reduce'});
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await context.route('**/*',route=>new URL(route.request().url()).origin===new URL(origin).origin?route.continue():route.abort());
  try{
   await page.goto(origin,{waitUntil:'load'});
   await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
   assert.equal(await page.locator('#appUpdate').isVisible(),false,'first controller is not an update');
   state.version='new';
   assert.equal(await update(page),'activated');
   await page.locator('#appUpdate').waitFor({state:'visible'});
   await page.locator('#languageSelect').selectOption('sk');
   assert.match(await page.innerText('#appUpdate'),/Aktualizovať/);
   await page.evaluate(()=>{window.__updatePageSentinel='original';});
   state.offline=true;await context.setOffline(true);
   await page.locator('#appUpdate').click();
   await page.locator('#appUpdateStatus').waitFor({state:'visible'});
   assert.match(await page.innerText('#appUpdateStatus'),/Offline/);
   assert.equal(await page.evaluate(()=>window.__updatePageSentinel),'original');
   assert.equal(await page.locator('#appUpdate').isEnabled(),true);
   state.offline=false;await context.setOffline(false);
   // Lose the connection while a registration lookup is pending; a second
   // click must not start another lookup, and a late result cannot reload.
   await page.evaluate(()=>{
    const sw=navigator.serviceWorker;
    window.__originalGetRegistration=sw.getRegistration;
    window.__updateLookups=0;
    sw.getRegistration=()=>{window.__updateLookups++;return new Promise(resolve=>{window.__resolveUpdateLookup=resolve;});};
   });
   await page.locator('#appUpdate').click();
   await page.waitForFunction(()=>document.querySelector('#appUpdate').disabled);
   await page.evaluate(()=>document.querySelector('#appUpdate').dispatchEvent(new MouseEvent('click')));
   assert.equal(await page.evaluate(()=>window.__updateLookups),1);
   state.offline=true;await context.setOffline(true);
   await page.waitForFunction(()=>!document.querySelector('#appUpdate').disabled&&document.querySelector('#appUpdateStatus').textContent.includes('Offline'));
   await page.evaluate(async()=>window.__resolveUpdateLookup(await window.__originalGetRegistration.call(navigator.serviceWorker)));
   assert.equal(await page.evaluate(()=>window.__updatePageSentinel),'original');
   state.offline=false;await context.setOffline(false);
   await page.evaluate(()=>{
    navigator.serviceWorker.getRegistration=()=>Promise.reject(Error('synthetic registration failure'));
   });
   await page.locator('#appUpdate').click();
   await page.waitForFunction(()=>document.querySelector('#appUpdateStatus').textContent.includes('nepotvrdila'));
   assert.equal(await page.evaluate(()=>window.__updatePageSentinel),'original');
   assert.equal(await page.locator('#appUpdate').isEnabled(),true);
   await page.locator('#languageSelect').selectOption('en');
   assert.match(await page.innerText('#appUpdateStatus'),/Update not confirmed/);
   await page.evaluate(()=>{
    navigator.serviceWorker.getRegistration=window.__originalGetRegistration;
    delete window.__originalGetRegistration;
   });
   await Promise.all([page.waitForNavigation({waitUntil:'load'}),page.locator('#appUpdate').click()]);
   assert.equal(await page.evaluate(()=>window.__updatePageSentinel),undefined,'explicit successful retry reloaded the page');
   assert.equal(await page.locator('#appUpdate').isVisible(),false);
   assert.deepEqual(errors,[]);
  }finally{await context.close();await browser.close();await close();}
 });
}
