'use strict';
// Browser fixture executes the actual cover module and photo preview script, without real accounts or external network.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const html=readFileSync(join(__dirname,'../index.html'),'utf8');
const preview=readFileSync(join(__dirname,'../activity-photo-preview.js'),'utf8');
const start=html.indexOf('/* Private event covers:'),end=html.indexOf('function render(){',start);
assert(start>=0&&end>start,'cover module must exist');
const cover=html.slice(start,end);
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAYAAACzzX7wAAAAFUlEQVR4nGPUiKpoYMADmPBJUkcBAME4AYKzkDyVAAAAAElFTkSuQmCC','base64');
const jpeg=Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAEAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJEAsV//2Q==','base64');
const fixture=String.raw`
let currentLanguage='sk',session={user:{id:'owner'}},avatarAccountEpoch=1;
const API='https://cover-test.invalid';
const old='event/00000000-0000-4000-8000-000000000001.jpg';
const state=window.coverTest={calls:[],renders:0,records:new Map([['event',old]]),signMode:'valid',resolveSign:null};
function render(){state.renders++;}
function setAccount(id){session=id?{user:{id}}:null;avatarAccountEpoch++;eventCoverReads.clear();}
function showCard(event,manage=true){
 const root=document.querySelector('#cards');root.replaceChildren();
 const card=document.createElement('article');root.append(card);appendEventCover(card,event,manage);
}
async function api(path,options={},active=()=>true){
 if(!active())throw Error('context changed');
 const method=options.method||'GET',url=new URL(path,API);
 state.calls.push({method,path,type:options.body?.type||null});
 if(url.pathname==='/rest/v1/event_cover_photos'){
  const id=url.searchParams.get('event_id')?.slice(3);
  if(method==='GET')return state.records.has(id)?[{object_path:state.records.get(id)}]:[];
  if(method==='PATCH'){const p=JSON.parse(options.body);state.records.set(id,p.object_path);return [p];}
  if(method==='POST'){const p=JSON.parse(options.body);state.records.set(p.event_id,p.object_path);return [p];}
  if(method==='DELETE'){const p=state.records.get(id);state.records.delete(id);return p?[{object_path:p}]:[];}
 }
 if(url.pathname==='/functions/v1/event-cover-upload')return {object_path:options.headers['x-event-id']+'/'+crypto.randomUUID()+'.jpg'};
 if(url.pathname==='/rest/v1/rpc/retire_event_cover')return true;
 if(url.pathname.startsWith('/storage/v1/object/sign/')){
  const result={signedURL:'/object/sign/event-cover-photos/event/fixture.jpg?token=synthetic'};
  if(state.signMode==='foreign')return {signedURL:'/object/sign/other-bucket/event/fixture.jpg?token=synthetic'};
  if(state.signMode==='delayed')return new Promise(resolve=>{state.resolveSign=()=>resolve(result);});
  return result;
 }
 return [];
}
`;
const markup='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:8px}article{width:min(300px,100%)}img[hidden]{display:none}dialog{max-width:90%}</style><form><input id="activityPhoto" type="file"><img id="activityPhotoPreview" hidden><p id="activityPhotoStatus"></p></form><main id="cards"></main><script>'+fixture+cover+'</script><script>'+preview+'</script>';
async function run(browser,viewport){
 const page=await browser.newPage({viewport,serviceWorkers:'block'});
 const errors=[];const outside=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',route=>{
  const u=new URL(route.request().url());
  if(u.origin!=='https://cover-test.invalid'){outside.push(u.origin);return route.abort();}
  if(route.request().isNavigationRequest())return route.fulfill({contentType:'text/html; charset=utf-8',body:markup});
  if(u.pathname.startsWith('/storage/v1/object/sign/event-cover-photos/'))return route.fulfill({contentType:'image/jpeg',body:jpeg});
  return route.abort();
 });
 try{
  await page.goto('https://cover-test.invalid/');
  const picker=page.locator('#activityPhoto'),img=page.locator('#activityPhotoPreview');
  const file={name:'fixture.png',mimeType:'image/png',buffer:png};
  await picker.setInputFiles(file);
  await img.waitFor({state:'visible'});
  await page.waitForFunction(()=>document.querySelector('#activityPhotoPreview').naturalWidth===8);
  assert.match(await page.locator('#activityPhotoStatus').innerText(),/Náhľad/);
  await page.locator('form').evaluate(f=>f.reset());assert.equal(await img.isVisible(),false);
  await picker.setInputFiles({name:'invalid.txt',mimeType:'text/plain',buffer:Buffer.from('not an image')});
  assert.equal(await img.isVisible(),false);
  assert.match(await page.locator('#activityPhotoStatus').innerText(),/JPG/);
  const converted=await page.evaluate(async()=>{
   const canvas=document.createElement('canvas');canvas.width=2000;canvas.height=1000;
   const source=await new Promise(r=>canvas.toBlob(r,'image/png'));
   const out=await coverJpeg(new File([source],'photo.png',{type:'image/png'}));
   const bitmap=await createImageBitmap(out);const result={width:bitmap.width,height:bitmap.height,type:out.type,size:out.size};bitmap.close();return result;
  });
  assert.equal(converted.width,1024);assert.equal(converted.height,512);assert.equal(converted.type,'image/jpeg');assert(converted.size>0&&converted.size<=5242880);
  await page.evaluate(()=>showCard({id:'event',organizer_id:'owner'}));
  const coverImage=page.locator('#cards img');
  await coverImage.waitFor({state:'visible'});
  await page.waitForFunction(()=>document.querySelector('#cards img')?.naturalWidth>0);
  assert.equal(await coverImage.getAttribute('referrerpolicy'),'no-referrer');
  await page.getByRole('button',{name:'Spravovať fotku'}).click();
  await page.locator('dialog input').setInputFiles(file);
  await page.getByRole('button',{name:'Uložiť fotku'}).click();
  await page.waitForFunction(()=>coverTest.renders===1);
  const saved=await page.evaluate(()=>({calls:coverTest.calls,updated:coverTest.records.get('event')}));
  assert(saved.updated.startsWith('event/'));assert.notEqual(saved.updated,'event/00000000-0000-4000-8000-000000000001.jpg');
  assert(saved.calls.some(c=>c.method==='POST'&&c.type==='image/jpeg'&&c.path==='/functions/v1/event-cover-upload'));
  assert(saved.calls.some(c=>c.method==='PATCH'&&c.path.includes('object_path=eq.')));
  const claimIndex=saved.calls.findIndex(c=>c.method==='POST'&&c.path==='/rest/v1/rpc/retire_event_cover');
  const deletionIndex=saved.calls.findIndex(c=>c.method==='DELETE'&&c.path==='/storage/v1/object/event-cover-photos');
  assert(claimIndex>=0&&deletionIndex>claimIndex,'must retire before deleting bytes');
  await page.evaluate(()=>{setAccount('viewer');showCard({id:'event',organizer_id:'owner'});});
  await coverImage.waitFor({state:'visible'});
  assert.equal(await page.getByRole('button',{name:'Spravovať fotku'}).count(),0);
  await page.evaluate(()=>{setAccount(null);showCard({id:'event',organizer_id:'owner'});});
  assert.equal(await coverImage.count(),0);
  await page.evaluate(()=>{setAccount('owner');showCard({id:'event',group_id:'group',organizer_id:'owner'});});
  assert.equal(await coverImage.count(),0);
  await page.evaluate(()=>{coverTest.signMode='foreign';showCard({id:'event',organizer_id:'owner'});});
  await page.waitForFunction(()=>coverTest.calls.filter(c=>c.path.startsWith('/storage/v1/object/sign/')).length>=3);
  assert.equal(await coverImage.isVisible(),false);assert.equal(await coverImage.getAttribute('src'),null);
  await page.evaluate(()=>{coverTest.signMode='delayed';showCard({id:'event',organizer_id:'owner'});});
  await page.waitForFunction(()=>typeof coverTest.resolveSign==='function');
  await page.evaluate(async()=>{setAccount('other');coverTest.resolveSign();await new Promise(requestAnimationFrame);});
  assert.equal(await coverImage.isVisible(),false);assert.equal(await coverImage.getAttribute('src'),null);
  assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);
  console.log('Passed photo preview, JPEG conversion and private cover UI at '+viewport.width+'px');
 }finally{await page.close();}
}
(async()=>{const browser=await chromium.launch();try{for(const viewport of [{width:1280,height:800},{width:390,height:844}])await run(browser,viewport);}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
