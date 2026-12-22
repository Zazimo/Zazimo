// Two isolated Chrome processes, one in-memory mailbox. Never contact a real service.
import {chromium,devices} from 'playwright';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const url='https://zazimo.invalid/';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const profiles=['Alice','Bob','Carol'].map((display_name,i)=>({
 id:'00000000-0000-4000-8000-00000000000'+(i+1),display_name,city:'',bio:'',interests:[]
}));
const [alice,bob,carol]=profiles;
let profileDelay;
let confirmPhotoDeletion=false;
const photos=new Map(),photoReads=[];
let fullFreeThread=false,slotChecks=0,photoPosts=0,planChecks=0;
const rows=new Map(),posts=[],lookups=[],receipts=[],errors=[],browsers=[];
const cors={
 'access-control-allow-origin':new URL(url).origin,
 'access-control-allow-methods':'GET, POST, PATCH, DELETE, HEAD, OPTIONS',
 'access-control-allow-headers':'apikey, authorization, content-type, prefer, range, range-unit',
 'access-control-expose-headers':'Content-Range'
};

async function handle(route,user){
 const req=route.request(),method=req.method();
 if(req.url()===url)return route.fulfill({contentType:'text/html',body:html});
 const {pathname,searchParams:q}=new URL(req.url());
 const reply=(data,status=200)=>route.fulfill({status,headers:cors,json:data});
 if(method==='OPTIONS')return route.fulfill({status:204,headers:cors});
 if(pathname==='/auth/v1/token'){
  const email=user.display_name.toLowerCase()+'@example.invalid';
  assert.equal(q.get('grant_type'),'password');
  assert.equal(req.postDataJSON().email,email);
  return reply({access_token:'test-'+user.id,refresh_token:'dummy',expires_at:4102444800,user:{id:user.id,email}});
 }
 if(pathname==='/rest/v1/profiles'){
  if(user===alice&&profileDelay&&q.get('limit')==='1000'){
   const delay=profileDelay;
   profileDelay=null;
   delay.started.resolve();
   await delay.resume.promise;
  }
  return reply(profiles.filter(p=>!q.has('id')||q.get('id')==='eq.'+p.id));
 }
 if(pathname==='/rest/v1/rpc/send_chat_photo'){
  photoPosts++;
  assert.equal(method,'POST');
  assert.equal(req.headers().authorization,'Bearer test-'+user.id);
  const {mid,target,caption,picture}=req.postDataJSON();
  assert.ok(mid&&!rows.has(mid)&&picture.startsWith('/9j/')&&picture.length<=682664);
  assert.equal(target,user===alice?bob.id:alice.id);
  photos.set(mid,{message_id:mid,author:user.id,viewer:target,jpeg:picture});
  rows.set(mid,{id:mid,sender_id:user.id,recipient_id:target,body:caption,created_at:new Date().toISOString(),read_at:null});
  return reply(null);
 }
 if(pathname==='/rest/v1/chat_photos'){
  assert.equal(method,'GET');
  assert.equal(req.headers().authorization,'Bearer test-'+user.id);
  if(q.get('select')==='message_id'){
   assert.equal(req.postData(),null);
   assert.equal(q.get('author'),'eq.'+bob.id);
   assert.equal(q.get('viewer'),'eq.'+alice.id);
   assert.equal(q.get('offset'),'4');
   assert.equal(q.get('limit'),'16');
   slotChecks++;
   return reply(fullFreeThread?[{message_id:'slot-five'}]:[]);
  }
  const id=q.get('message_id').slice(3),photo=photos.get(id);
  const visible=!!photo&&[photo.author,photo.viewer].includes(user.id);
  photoReads.push({id,user:user.id,visible});
  return reply(visible?[photo]:[]);
 }
 if(pathname==='/rest/v1/premium_entitlements'&&q.get('select')==='user_id'){
  assert.equal(method,'GET');
  assert.equal(req.headers().authorization,'Bearer test-'+bob.id);
  assert.equal(q.get('user_id'),'eq.'+bob.id);
  assert.equal(q.get('valid_until'),'gt.now');
  planChecks++;
  return reply([]);
 }
 if(pathname!=='/rest/v1/direct_messages'){
  if(pathname.startsWith('/rest/v1/'))return reply([]);
  return route.abort();
 }
 assert.equal(req.headers().authorization,'Bearer test-'+user.id);
 if(method==='DELETE'){
  const id=q.get('id').slice(3),message=rows.get(id);
  assert.equal(q.get('sender_id'),'eq.'+user.id);
  assert.equal(message.sender_id,user.id);
  assert.equal(q.get('recipient_id'),'eq.'+message.recipient_id);
  assert.ok(photos.delete(id));
  rows.delete(id);
  return reply([{id}]);
 }
 if(method==='POST'){
  const msg=req.postDataJSON();
  assert.equal(msg.sender_id,user.id);
  assert.equal(msg.recipient_id,user===alice?bob.id:alice.id);
  assert.ok(msg.id);
  posts.push(msg);
  if(rows.has(msg.id))return reply({message:'duplicate key'},409);
  rows.set(msg.id,{...msg,created_at:new Date().toISOString(),read_at:null});
  // The write committed, but the client never received the response.
  if(posts.length===1)return route.abort('failed');
  return reply(null);
 }
 if(method==='PATCH'){
  assert.equal(q.get('recipient_id'),'eq.'+user.id);
  assert.equal(q.get('read_at'),'is.null');
  const ids=q.get('id').slice(4,-1).split(',');
  const read=req.postDataJSON().read_at;
  assert.ok(Number.isFinite(Date.parse(read)));
  for(const id of ids){
   const msg=rows.get(id);
   assert.equal(msg.recipient_id,user.id);
   if(!msg.read_at){msg.read_at=read;receipts.push(id);}
  }
  return reply(null);
 }
 assert.equal(method,'GET');
 if(q.get('id')?.startsWith('eq.')){
  const id=q.get('id').slice(3);
  assert.equal(q.get('sender_id'),'eq.'+user.id);
  assert.equal(q.get('recipient_id'),'eq.'+bob.id);
  assert.equal(q.get('select'),'id,body');
  lookups.push(id);
  if(lookups.length===1)return route.abort('failed');
  const msg=rows.get(id);
  return reply(msg&&msg.sender_id===user.id?[{id,body:msg.body}]:[]);
 }
 const visible=[...rows.values()].reverse().filter(m=>
  (m.sender_id===user.id||m.recipient_id===user.id)&&
  (!q.has('recipient_id')||q.get('recipient_id')==='eq.'+m.recipient_id)&&
  (q.get('read_at')!=='is.null'||!m.read_at)
 );
 return reply(visible);
}

async function client(user,options){
 const browser=await chromium.launch({channel:'chrome'});
 browsers.push(browser);
 const ctx=await browser.newContext({...options,locale:'sk-SK',serviceWorkers:'block',reducedMotion:'reduce'});
 await ctx.route('**/*',async route=>{
  try{await handle(route,user);}
  catch(error){errors.push(error.message);await route.abort().catch(()=>{});}
 });
 const page=await ctx.newPage();
 page.setDefaultTimeout(7500);
 page.on('pageerror',err=>errors.push(err.message));
 page.on('dialog',d=>{
  if(confirmPhotoDeletion&&user===bob&&d.type()==='confirm'&&d.message().startsWith('Natrvalo odstrániť fotku')){
   confirmPhotoDeletion=false;
   return void d.accept();
  }
  errors.push(d.message());
  void d.dismiss();
 });
 await page.goto(url);
 await page.locator('#authOpen').click();
 await page.locator('#email').fill(user.display_name.toLowerCase()+'@example.invalid');
 await page.locator('#password').fill('offline-test-only');
 await page.locator('#loginBtn').click();
 await page.locator('#messagesOpen').waitFor();
 console.log(user.display_name,'test session',browser.version(),page.viewportSize());
 return page;
}

async function openThread(page,peer){
 await page.locator('#messagesOpen').click();
 await page.locator('#messageRecipient option[value="'+peer.id+'"]').waitFor({state:'attached'});
 assert.equal(await page.locator('#messageRecipient').inputValue(),peer.id);
}
async function send(page,text){
 const field=page.locator('#messageBody');
 if(text!==undefined)await field.fill(text);
 await page.locator('#messageForm button[type=submit]').click();
 await page.waitForFunction(()=>!document.querySelector('#messageForm button[type=submit]').disabled);
}
async function showMessage(page,id,text){
 const card=page.locator('#messageThread [data-chat-id="'+id+'"]');
 await card.waitFor();
 await card.scrollIntoViewIfNeeded();
 assert.equal(await card.count(),1);
 assert.ok((await card.innerText()).includes(text));
}
async function waitForReceipt(id){
 const until=Date.now()+6000;
 while(!receipts.includes(id)&&Date.now()<until)await new Promise(r=>setTimeout(r,40));
 assert.ok(receipts.includes(id),'Missing visible-message receipt');
}

try{
 const desktop=await client(alice,{viewport:{width:1280,height:800}});
 const mobile=await client(bob,devices['Pixel 5']);
 await openThread(desktop,bob);
 const text='Sobota o deviatej?';
 await send(desktop,text);
 assert.equal(rows.size,1);
 const id=posts[0].id;
 assert.deepEqual(lookups,[id]);
 assert.equal(await desktop.locator('#messageBody').inputValue(),text);
 assert.equal(receipts.length,0);
 console.log('Lost send response and failed delivery check preserved the draft');

 await openThread(mobile,alice);
 await showMessage(mobile,id,text);
 await waitForReceipt(id);
 await send(desktop);
 assert.deepEqual(posts.map(m=>m.id),[id,id]);
 assert.deepEqual(lookups,[id,id]);
 assert.equal(rows.size,1);
 assert.equal(await desktop.locator('#messageBody').inputValue(),'');
 await showMessage(desktop,id,text);
 assert.equal(await mobile.locator('#messageThread [data-chat-id]').count(),1);
 console.log('Retry reused the original ID, one record and one card per client');

 const answer='Platí, prídem.';
 await send(mobile,answer);
 assert.equal(rows.size,2);
 const replyId=posts[2].id;
 assert.notEqual(replyId,id);
 await showMessage(mobile,replyId,answer);
 // Reopen the conversation to refresh without waiting for a polling tick.
 await desktop.locator('#messagesOpen').click();
 await openThread(desktop,bob);
 await showMessage(desktop,replyId,answer);
 await waitForReceipt(replyId);
 assert.deepEqual(receipts,[id,replyId]);
 for(const page of [desktop,mobile])assert.equal(await page.locator('#messageThread [data-chat-id]').count(),2);
 assert.deepEqual(errors,[]);
 console.log('Both clients received exactly two messages and confirmed reading the other message');

 // Open Bob's profile shortcut but manually choose Carol before profiles return.
 const peer=desktop.locator('#messageRecipient'),draft=desktop.locator('#messageBody');
 await draft.fill('Draft for Bob');
 const delay={started:Promise.withResolvers(),resume:Promise.withResolvers()};
 profileDelay=delay;
 const deadline=setTimeout(()=>delay.started.reject(Error('Expected a pending profile refresh')),7500);
 try{
  await desktop.evaluate(id=>{window.panelOpened=openMessagePanel(id);},bob.id);
  await delay.started.promise;
  await peer.selectOption(carol.id);
  await draft.fill('Draft for Carol');
 }finally{
  clearTimeout(deadline);
  delay.resume.resolve();
 }
 await desktop.evaluate(()=>window.panelOpened);
 assert.equal(await peer.inputValue(),carol.id);
 assert.equal(await draft.inputValue(),'Draft for Carol');
 assert.equal(await desktop.locator('#messageThread [data-chat-id]').count(),0);
 await peer.selectOption(bob.id);
 assert.equal(await draft.inputValue(),'Draft for Bob');
 await showMessage(desktop,replyId,answer);
 assert.equal(posts.length,3);
 assert.deepEqual(errors,[]);
 console.log('Delayed profile response preserved manual selection and both private drafts');

 // Hold the recipient's polling tick to exercise a preview that is still
 // visible immediately after the sender has deleted its parent message.
 await desktop.evaluate(()=>clearInterval(messageRefreshTimer));
 const caption='Pozdrav z hôr 🏔️';
 const png=await mobile.evaluate(()=>{
  const canvas=document.createElement('canvas');
  canvas.width=160;canvas.height=90;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#1981ff';ctx.fillRect(0,0,160,90);
  return canvas.toDataURL('image/png').split(',')[1];
 });
 await mobile.locator('#chatPhotoInput').setInputFiles({
  name:'trip.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')
 });
 await mobile.locator('#chatPhotoPreview').waitFor();
 fullFreeThread=true;
 await send(mobile,caption);
 assert.deepEqual([slotChecks,planChecks,photoPosts,photos.size,photoReads.length],[1,1,0,0,0]);
 assert.equal(await mobile.locator('#messageBody').inputValue(),caption);
 assert.ok(await mobile.locator('#chatPhotoPreview').isVisible());
 assert.match(await mobile.locator('#messageStatus').textContent(),/Free 5 .*Premium 20/);
 fullFreeThread=false;
 await send(mobile);
 assert.deepEqual([slotChecks,planChecks,photoPosts],[2,1,1]);
 console.log('Free chat at five stopped before sending bytes. A free slot allowed the intact draft.');
 assert.equal(photos.size,1);
 const [photoId,photo]=photos.entries().next().value;
 assert.equal(rows.get(photoId).body,'📷 Foto '+caption);
 await desktop.evaluate(()=>loadMessages());
 for(const page of [mobile,desktop])await showMessage(page,photoId,caption);
 await waitForReceipt(photoId);
 const card=page=>page.locator('#messageThread [data-chat-id="'+photoId+'"]');
 const preview=card(desktop).locator('img[data-private-photo]');
 const save=card(desktop).getByRole('button',{name:'Stiahnuť fotku',exact:true});
 const downloads=[];
 desktop.on('download',file=>downloads.push(file.suggestedFilename()));
 assert.equal(photoReads.length,0);
 await card(desktop).getByRole('button',{name:'Zobraziť fotku',exact:true}).click();
 await preview.waitFor();
 assert.deepEqual(await preview.evaluate(img=>[img.naturalWidth,img.naturalHeight]),[160,90]);
 const [file]=await Promise.all([desktop.waitForEvent('download'),save.click()]);
 assert.equal(file.suggestedFilename(),'ZAZIMO-'+photoId+'.jpg');
 assert.deepEqual(readFileSync(await file.path()),Buffer.from(photo.jpeg,'base64'));
 assert.equal(photoReads.length,2);
 confirmPhotoDeletion=true;
 await card(mobile).getByRole('button',{name:'Odstrániť pre oboch',exact:true}).click();
 await card(mobile).waitFor({state:'detached'});
 assert.ok(!confirmPhotoDeletion&&!photos.has(photoId)&&!rows.has(photoId));
 assert.ok(await preview.isVisible());
 await save.click();
 await preview.waitFor({state:'hidden'});
 assert.equal(await preview.getAttribute('src'),null);
 assert.ok(await save.isHidden());
 assert.deepEqual(photoReads,[true,true,false].map(visible=>({id:photoId,user:alice.id,visible})));
 await desktop.evaluate(()=>loadMessages());
 await card(desktop).waitFor({state:'detached'});
 assert.deepEqual(downloads,[file.suggestedFilename()]);
 assert.deepEqual(errors,[]);
 console.log('Recipient saved the sent JPEG once. Deletion retired the stale preview and prevented another download.');
}catch(error){
 console.error('Observed counts', {posts:posts.length,rows:rows.size,lookups:lookups.length,receipts:receipts.length,errors});
 throw error;
}finally{
 await Promise.allSettled(browsers.map(b=>b.close()));
}
