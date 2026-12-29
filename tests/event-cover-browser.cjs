'use strict';
// Browser fixture executes the actual cover module and photo preview script, without real accounts or external network.
const assert=require('node:assert/strict');
const {chromium,webkit}=require('playwright');
const jpegCodec=require('jpeg-js');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const html=readFileSync(join(__dirname,'../index.html'),'utf8');
const preview=readFileSync(join(__dirname,'../activity-photo-preview.js'),'utf8');
const start=html.indexOf('/* Private event covers:'),end=html.indexOf('function render(){',start);
assert(start>=0&&end>start,'cover module must exist');
const cover=html.slice(start,end);
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAYAAACzzX7wAAAAFUlEQVR4nGPUiKpoYMADmPBJUkcBAME4AYKzkDyVAAAAAElFTkSuQmCC','base64');
// Real baseline fixture rather than a permissive browser-only JPEG sample.
const jpeg=Buffer.from(jpegCodec.encode({width:8,height:4,data:Buffer.alloc(8*4*4,255)},80).data);

const fixture=String.raw`
let currentLanguage='sk',session={user:{id:'owner'}},avatarAccountEpoch=1;
const API='https://cover-test.invalid';
const old='event/00000000-0000-4000-8000-000000000001.jpg';
const state=window.coverTest={calls:[],renders:0,records:new Map([['event',old]]),signMode:'valid',resolveSign:null,mutationFailure:null};
function render(){state.renders++;}
function setAccount(id){session=id?{user:{id}}:null;avatarAccountEpoch++;invalidateCoverReads();}
function showCard(event,manage=true){
 clearRenderedEventCovers();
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
  if(method==='PATCH'){const p=JSON.parse(options.body);state.records.set(id,p.object_path);if(state.mutationFailure==='publish-loss')throw Error('response lost after publication');if(state.mutationFailure==='publish-malformed')return [null];if(state.mutationFailure==='publish-mismatch')return [{object_path:'event/bbbbbbbb-0000-4000-8000-000000000002.jpg'}];return [p];}
  if(method==='POST'){const p=JSON.parse(options.body);state.records.set(p.event_id,p.object_path);return [p];}
  if(method==='DELETE'){const p=state.records.get(id);state.records.delete(id);if(state.mutationFailure==='delete-loss')throw Error('response lost after removal');if(state.mutationFailure==='delete-malformed')return [null];if(state.mutationFailure==='delete-mismatch')return [{object_path:'event/bbbbbbbb-0000-4000-8000-000000000002.jpg'}];return p?[{object_path:p}]:[];}
 }
 if(url.pathname==='/functions/v1/event-cover-upload'){
  if(state.mutationFailure==='upload-loss')throw Error('upload response lost');
  if(state.mutationFailure==='upload-malformed')return {};
  if(state.mutationFailure==='upload-refused')throw Object.assign(Error('upload_not_allowed_or_limit'),{status:403});
  return {object_path:options.headers['x-event-id']+'/'+crypto.randomUUID()+'.jpg'};
 }
 if(url.pathname==='/rest/v1/rpc/retire_event_cover')return true;
 if(url.pathname==='/functions/v1/event-cover-read'){
  const p=state.records.get(options.headers['x-event-id']);
  if(!p)throw Error('cover_not_found');
  const result={object_path:p,signedURL:'/object/sign/event-cover-photos/'+p+'?token=synthetic'};
  if(state.signMode==='foreign')return {object_path:p,signedURL:'/object/sign/other-bucket/'+p+'?token=synthetic'};
  if(state.signMode==='wrong-path')return {object_path:p,signedURL:'/object/sign/event-cover-photos/event/aaaaaaaa-0000-4000-8000-000000000001.jpg?token=synthetic'};
  if(state.signMode==='delayed')return new Promise(resolve=>{state.resolveSign=()=>resolve(result);});
  return result;
 }
 return [];
}
`;
const markup='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:8px}article{width:min(300px,100%)}img[hidden]{display:none}dialog{max-width:90%}</style><form><input id="editEventId" type="hidden"><input id="eventGroupId" type="hidden"><label id="activityPhotoLabel" for="activityPhoto">Photo</label><p id="activityPhotoHelp"></p><input id="activityPhoto" type="file"><img id="activityPhotoPreview" hidden><p id="activityPhotoStatus"></p></form><main id="cards"></main><script>'+fixture+cover+'</script><script>'+preview+'</script>';
async function run(browser,viewport,engine,validateJpeg){
 const mobile=viewport.width<500;
 const page=await browser.newPage({viewport,serviceWorkers:'block',...(mobile?{isMobile:true,hasTouch:true,deviceScaleFactor:2}:{})});
 const errors=[];const outside=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',route=>{
  const u=new URL(route.request().url());
  // Blob previews are browser-local, not external network. WebKit may route
  // them through interception unlike Chromium. Do not replace/abort their bytes.
  if(u.protocol==='blob:'&&u.origin==='https://cover-test.invalid')return route.continue();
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
  try{
   await img.waitFor({state:'visible',timeout:10000});
   await page.waitForFunction(()=>document.querySelector('#activityPhotoPreview').naturalWidth===8,{},{timeout:10000});
  }catch(error){
   // Diagnostics for synthetic fixture only, no blob contents, URLs or photos.
   const details=await page.evaluate(()=>({status:document.querySelector('#activityPhotoStatus').textContent,files:Array.from(document.querySelector('#activityPhoto').files||[],f=>({type:f.type,size:f.size})),hidden:document.querySelector('#activityPhotoPreview').hidden,hasSrc:document.querySelector('#activityPhotoPreview').hasAttribute('src')}));
   throw Error(engine+' preview failed: '+JSON.stringify(details)+'; '+error.message);
  }
  assert.match(await page.locator('#activityPhotoStatus').innerText(),/Náhľad/);
  await page.evaluate(()=>{document.querySelector('#editEventId').value='existing';syncActivityPhotoPicker('edit');});
  assert.equal(await picker.isDisabled(),true);assert.equal(await picker.evaluate(p=>p.files.length),0);assert.equal(await img.isVisible(),false);
  await page.evaluate(()=>{document.querySelector('#editEventId').value='';syncActivityPhotoPicker('group');});assert.equal(await picker.isDisabled(),true);
  await page.evaluate(()=>syncActivityPhotoPicker('new'));assert.equal(await picker.isDisabled(),false);
  await picker.setInputFiles(file);await img.waitFor({state:'visible'});
  await page.locator('form').evaluate(f=>f.reset());assert.equal(await img.isVisible(),false);
  await picker.setInputFiles({name:'invalid.txt',mimeType:'text/plain',buffer:Buffer.from('not an image')});
  assert.equal(await img.isVisible(),false);
  await page.waitForFunction(()=>document.querySelector('#activityPhotoStatus').textContent.includes('JPG'));
  const oversized=Buffer.from(png);oversized.writeUInt32BE(10000,16);oversized.writeUInt32BE(10000,20);
  await picker.setInputFiles({name:'oversized.png',mimeType:'image/png',buffer:oversized});
  await page.waitForFunction(()=>document.querySelector('#activityPhotoStatus').textContent.includes('40 megapixelov'));
  assert.equal(await picker.evaluate(p=>p.files.length),0);assert.equal(await img.getAttribute('src'),null);
  const rejectedBeforeDecode=await page.evaluate(async data=>{
   const original=window.createImageBitmap;let calls=0;
   window.createImageBitmap=()=>{calls++;throw Error('unexpected decode');};
   try{
    await coverJpeg(new File([Uint8Array.from(data)],'oversized.png',{type:'image/png'}));
    return {rejected:false,calls};
   }catch{return {rejected:true,calls};}
   finally{window.createImageBitmap=original;}
  },Array.from(oversized));
  assert.deepEqual(rejectedBeforeDecode,{rejected:true,calls:0});
  // Reset during the asynchronous preflight must not resurrect a previous image.
  await page.evaluate(()=>{
   const input=document.querySelector('#activityPhoto'),dt=new DataTransfer();
   dt.items.add(new File([Uint8Array.from([1,2,3])],'delayed.png',{type:'image/png'}));input.files=dt.files;
   const file=input.files[0];
   window.finishPhotoHeader=null;
   Object.defineProperty(file,'arrayBuffer',{value:()=>new Promise(resolve=>{window.finishPhotoHeader=resolve;})});
   input.dispatchEvent(new Event('change'));
   input.form.reset();
  });
  await page.evaluate(async data=>{window.finishPhotoHeader(Uint8Array.from(data).buffer);await new Promise(requestAnimationFrame);},Array.from(png));
  assert.equal(await img.getAttribute('src'),null);assert.equal(await picker.evaluate(p=>p.files.length),0);
  assert.equal(await page.locator('#activityPhotoStatus').innerText(),'');
  const converted=await page.evaluate(async()=>{
   const canvas=document.createElement('canvas');canvas.width=2000;canvas.height=1000;
   const ctx=canvas.getContext('2d'),gradient=ctx.createLinearGradient(0,0,2000,1000);
   gradient.addColorStop(0,'#1a3954');gradient.addColorStop(1,'#edc78d');ctx.fillStyle=gradient;ctx.fillRect(0,0,2000,1000);
   const source=await new Promise(r=>canvas.toBlob(r,'image/png'));
   const out=await coverJpeg(new File([source],'photo.png',{type:'image/png'}));
   const bitmap=await createImageBitmap(out);const result={width:bitmap.width,height:bitmap.height,type:out.type,size:out.size,bytes:Array.from(new Uint8Array(await out.arrayBuffer()))};bitmap.close();return result;
  });
  assert.equal(converted.width,1024);assert.equal(converted.height,512);assert.equal(converted.type,'image/jpeg');assert(converted.size>0&&converted.size<=2097152);
  assert.deepEqual(validateJpeg(Uint8Array.from(converted.bytes)),{width:1024,height:512,metadata:false});
  await page.evaluate(()=>showCard({id:'event',organizer_id:'owner'}));
  const coverImage=page.locator('#cards img');
  await coverImage.waitFor({state:'visible'});
  await page.waitForFunction(()=>document.querySelector('#cards img')?.naturalWidth>0);
  assert.equal(await coverImage.getAttribute('referrerpolicy'),'no-referrer');
  // Exercise the real decoded image, not just a synthetic onload callback.
  // The retired card must release its signed source before being detached.
  const retired=await page.evaluate(()=>{
   const old=document.querySelector('#cards img');
   showCard({id:'event',organizer_id:'owner'});
   return {connected:old.isConnected,hidden:old.hidden,src:old.getAttribute('src'),handlers:Boolean(old.onload||old.onerror)};
  });
  assert.deepEqual(retired,{connected:false,hidden:true,src:null,handlers:false});
  await coverImage.waitFor({state:'visible'});
  await page.waitForFunction(()=>document.querySelector('#cards img')?.naturalWidth>0);
  // Synthetic lifecycle events exercise the real DOM and handlers, not actual
  // browser BFCache eligibility (which depends on browser/network settings).
  const frozen=await page.evaluate(()=>{
   const image=document.querySelector('#cards img');
   const reads=coverTest.calls.filter(c=>c.path==='/functions/v1/event-cover-read').length;
   const renders=coverTest.renders;
   window.dispatchEvent(new Event('pagehide'));
   showCard({id:'event',organizer_id:'owner'});
   return {hidden:image.hidden,src:image.getAttribute('src'),handlers:Boolean(image.onload||image.onerror),newImages:document.querySelectorAll('#cards img').length,reads,renders};
  });
  assert.equal(frozen.hidden,true);assert.equal(frozen.src,null);assert.equal(frozen.handlers,false);assert.equal(frozen.newImages,0);
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:false})));
  assert.equal(await page.evaluate(()=>coverTest.renders),frozen.renders);
  await page.evaluate(()=>{
   window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
   window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
   showCard({id:'event',organizer_id:'owner'});
  });
  assert.equal(await page.evaluate(()=>coverTest.renders),frozen.renders+1);
  await coverImage.waitFor({state:'visible'});
  assert.equal(await page.evaluate(()=>coverTest.calls.filter(c=>c.path==='/functions/v1/event-cover-read').length),frozen.reads+1);
  await page.getByRole('button',{name:'Spravovať fotku'}).click();
  await page.waitForFunction(()=>!document.querySelector('dialog input').disabled);
  assert.equal(await page.getByRole('dialog',{name:'Spravovať fotku'}).count(),1);
  assert.match(await page.locator('dialog label').innerText(),/40 megapixelov/);
  // Navigation retires an open editor and its selected file, even for the same account.
  await page.locator('dialog input').setInputFiles(file);
  const retiredEditor=await page.evaluate(()=>{
   const d=document.querySelector('dialog'),input=d.querySelector('input');
   window.dispatchEvent(new Event('pagehide'));
   const result={open:d.open,connected:d.isConnected,files:input.files.length};
   window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
   showCard({id:'event',organizer_id:'owner'});
   return result;
  });
  assert.deepEqual(retiredEditor,{open:false,connected:false,files:0});
  await page.getByRole('button',{name:'Spravovať fotku'}).click();
  await page.waitForFunction(()=>!document.querySelector('dialog input').disabled);
  assert.equal(await page.locator('dialog input').evaluate(p=>p.files.length),0);
  assert.equal(await page.getByRole('button',{name:'Uložiť fotku'}).isDisabled(),true);
  await page.getByRole('button',{name:'Zavrieť'}).click();
  await page.waitForFunction(()=>!document.querySelector('dialog'));
  for(const [language,label,manage,close,help] of [['de','Foto zur Aktivität','Foto verwalten','Schließen','40 Megapixel'],['en','Activity photo','Manage photo','Close','40 megapixels'],['pl','Activity photo','Manage photo','Close','40 megapixels']]){
   await page.evaluate(lang=>{currentLanguage=lang;syncActivityPhotoPicker('new');showCard({id:'event',organizer_id:'owner'});},language);
   assert((await page.locator('#activityPhotoLabel').innerText()).includes(label));
   assert((await page.locator('#activityPhotoHelp').innerText()).includes(help));
   await page.getByRole('button',{name:manage,exact:true}).click();
   await page.waitForFunction(()=>!document.querySelector('dialog input').disabled);
   assert.equal(await page.getByRole('dialog',{name:manage,exact:true}).count(),1);
   await page.getByRole('button',{name:close,exact:true}).click();
   await page.waitForFunction(()=>!document.querySelector('dialog'));
  }
  await page.evaluate(()=>{currentLanguage='sk';syncActivityPhotoPicker('new');showCard({id:'event',organizer_id:'owner'});});
  await page.getByRole('button',{name:'Spravovať fotku'}).click();
  await page.waitForFunction(()=>!document.querySelector('dialog input').disabled);
  await page.locator('dialog input').setInputFiles(file);
  const beforeSaveRender=await page.evaluate(()=>coverTest.renders);
  await page.getByRole('button',{name:'Uložiť fotku'}).click();
  await page.waitForFunction(n=>coverTest.renders===n+1&&!document.querySelector('dialog'),beforeSaveRender);
  const saved=await page.evaluate(()=>({calls:coverTest.calls,updated:coverTest.records.get('event')}));
  assert(saved.updated.startsWith('event/'));assert.notEqual(saved.updated,'event/00000000-0000-4000-8000-000000000001.jpg');
  assert(saved.calls.some(c=>c.method==='POST'&&c.type==='image/jpeg'&&c.path==='/functions/v1/event-cover-upload'));
  assert(saved.calls.some(c=>c.method==='PATCH'&&c.path.includes('object_path=eq.')));
  const claimIndex=saved.calls.findIndex(c=>c.method==='POST'&&c.path==='/rest/v1/rpc/retire_event_cover');
  const deletionIndex=saved.calls.findIndex(c=>c.method==='DELETE'&&c.path==='/storage/v1/object/event-cover-photos');
  assert(claimIndex>=0&&deletionIndex>claimIndex,'must retire before deleting bytes');
  // A second device changes the cover while this editor is open.
  await page.getByRole('button',{name:'Spravovať fotku'}).click();
  await page.waitForFunction(()=>!document.querySelector('dialog input').disabled);
  const uploadCount=await page.evaluate(()=>coverTest.calls.filter(c=>c.path==='/functions/v1/event-cover-upload').length);
  await page.evaluate(()=>coverTest.records.set('event','event/00000000-0000-4000-8000-000000000009.jpg'));
  await page.locator('dialog input').setInputFiles(file);
  await page.getByRole('button',{name:'Uložiť fotku'}).click();
  await page.waitForFunction(()=>document.querySelector('dialog [role=status]').textContent.includes('medzitým zmenila'));
  assert.equal(await page.evaluate(()=>coverTest.calls.filter(c=>c.path==='/functions/v1/event-cover-upload').length),uploadCount);
  assert.equal(await page.getByRole('button',{name:'Uložiť fotku'}).isDisabled(),true);
  await page.getByRole('button',{name:'Zavrieť'}).click();
  await page.waitForFunction(()=>!document.querySelector('dialog'));
  // An unacknowledged mutation must lock the old editor even if the request
  // completed before the response was lost. Reopening must read current metadata.
  for(const mode of ['upload-loss','upload-malformed','publish-loss','publish-malformed','publish-mismatch','delete-loss','delete-malformed','delete-mismatch']){
   const deleting=mode.startsWith('delete-');
   await page.evaluate(mode=>{
    if(mode.startsWith('delete-')&&!coverTest.records.has('event'))coverTest.records.set('event','event/00000000-0000-4000-8000-000000000009.jpg');
    coverTest.mutationFailure=mode;
   },mode);
   const before=await page.evaluate(()=>({calls:coverTest.calls.length,path:coverTest.records.get('event')}));
   await page.getByRole('button',{name:'Spravovať fotku'}).click();
   await page.waitForFunction(()=>!document.querySelector('dialog input').disabled);
   if(deleting){
    page.once('dialog',prompt=>prompt.accept());
    await page.getByRole('button',{name:'Odstrániť fotku'}).click();
   }else{
    await page.locator('dialog input').setInputFiles(file);
    await page.getByRole('button',{name:'Uložiť fotku'}).click();
   }
   await page.waitForFunction(()=>document.querySelector('dialog [role=status]').textContent.includes('Výsledok zmeny nie je potvrdený'));
   assert.equal(await page.locator('dialog input').isDisabled(),true);
   assert.equal(await page.getByRole('button',{name:'Uložiť fotku'}).isDisabled(),true);
   assert.equal(await page.getByRole('button',{name:'Odstrániť fotku'}).isDisabled(),true);
   const after=await page.evaluate(n=>({calls:coverTest.calls.slice(n),path:coverTest.records.get('event')}),before.calls);
   assert.equal(after.calls.filter(c=>c.path==='/functions/v1/event-cover-upload').length,deleting?0:1);
   assert(!after.calls.some(c=>c.path==='/rest/v1/rpc/retire_event_cover'||c.path==='/storage/v1/object/event-cover-photos'));
   if(mode.startsWith('publish-'))assert.notEqual(after.path,before.path);
   else if(deleting)assert.equal(after.path,undefined);
   else assert.equal(after.path,before.path);
   await page.getByRole('button',{name:'Zavrieť'}).click();
   await page.waitForFunction(()=>!document.querySelector('dialog'));
   await page.evaluate(()=>{coverTest.mutationFailure=null;});
   const readsBefore=await page.evaluate(()=>coverTest.calls.filter(c=>c.method==='GET'&&c.path.startsWith('/rest/v1/event_cover_photos')).length);
   await page.getByRole('button',{name:'Spravovať fotku'}).click();
   await page.waitForFunction(()=>!document.querySelector('dialog input').disabled);
   assert.equal(await page.evaluate(()=>coverTest.calls.filter(c=>c.method==='GET'&&c.path.startsWith('/rest/v1/event_cover_photos')).length),readsBefore+1);
   assert.equal(await page.getByRole('button',{name:'Odstrániť fotku'}).isDisabled(),deleting);
   await page.getByRole('button',{name:'Zavrieť'}).click();
   await page.waitForFunction(()=>!document.querySelector('dialog'));
  }
  // An explicit quota rejection is not an ambiguous write and retains the
  // normal recovery guidance instead of misreporting a lost acknowledgement.
  await page.evaluate(()=>{coverTest.records.set('event','event/00000000-0000-4000-8000-000000000009.jpg');coverTest.mutationFailure='upload-refused';});
  await page.getByRole('button',{name:'Spravovať fotku'}).click();
  await page.waitForFunction(()=>!document.querySelector('dialog input').disabled);
  await page.locator('dialog input').setInputFiles(file);
  await page.getByRole('button',{name:'Uložiť fotku'}).click();
  await page.waitForFunction(()=>document.querySelector('dialog [role=status]').textContent.includes('Nahrávanie nie je povolené'));
  assert.equal(await page.getByRole('button',{name:'Uložiť fotku'}).isDisabled(),false);
  await page.getByRole('button',{name:'Zavrieť'}).click();
  await page.waitForFunction(()=>!document.querySelector('dialog'));
  await page.evaluate(()=>{coverTest.mutationFailure=null;setAccount('viewer');showCard({id:'event',organizer_id:'owner'});});
  await coverImage.waitFor({state:'visible'});
  assert.equal(await page.getByRole('button',{name:'Spravovať fotku'}).count(),0);
  await page.evaluate(()=>{setAccount(null);showCard({id:'event',organizer_id:'owner'});});
  assert.equal(await coverImage.count(),0);
  await page.evaluate(()=>{setAccount('owner');showCard({id:'event',group_id:'group',organizer_id:'owner'});});
  assert.equal(await coverImage.count(),0);
  const beforeForeign=await page.evaluate(()=>coverTest.calls.filter(c=>c.path==='/functions/v1/event-cover-read').length);
  await page.evaluate(()=>{coverTest.signMode='foreign';showCard({id:'event',organizer_id:'owner'});});
  await page.waitForFunction(n=>coverTest.calls.filter(c=>c.path==='/functions/v1/event-cover-read').length>n,beforeForeign);
  assert.equal(await coverImage.isVisible(),false);assert.equal(await coverImage.getAttribute('src'),null);
  const beforeWrong=await page.evaluate(()=>coverTest.calls.filter(c=>c.path==='/functions/v1/event-cover-read').length);
  await page.evaluate(()=>{coverTest.signMode='wrong-path';showCard({id:'event',organizer_id:'owner'});});
  await page.waitForFunction(n=>coverTest.calls.filter(c=>c.path==='/functions/v1/event-cover-read').length>n,beforeWrong);
  assert.equal(await coverImage.isVisible(),false);assert.equal(await coverImage.getAttribute('src'),null);
  await page.evaluate(()=>{coverTest.signMode='delayed';showCard({id:'event',organizer_id:'owner'});});
  await page.waitForFunction(()=>typeof coverTest.resolveSign==='function');
  await page.evaluate(async()=>{setAccount('other');coverTest.resolveSign();await new Promise(requestAnimationFrame);});
  assert.equal(await coverImage.isVisible(),false);assert.equal(await coverImage.getAttribute('src'),null);
  assert.deepEqual(outside,[]);assert.deepEqual(errors,[]);
  console.log('Passed photo preview, JPEG conversion and private cover UI in '+engine+' at '+viewport.width+'px');
 }finally{await page.close();}
}
(async()=>{
 const {canonicalizeJpeg,inspectJpeg}=await import('../supabase/drafts/event-cover-upload/handler.mjs');
 const validate=bytes=>inspectJpeg(canonicalizeJpeg(bytes,jpegCodec));
 const engines=process.env.ZAZIMO_COVER_BROWSER==='webkit'?[['webkit',webkit]]:process.env.ZAZIMO_COVER_BROWSER==='chromium'?[['chromium',chromium]]:[['chromium',chromium],['webkit',webkit]];
 for(const [name,type] of engines){
  const browser=await type.launch();try{
   for(const viewport of [{width:1280,height:800},{width:390,height:844}])await run(browser,viewport,name,validate);
  }finally{await browser.close();}
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
