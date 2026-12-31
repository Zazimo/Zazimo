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
 if(pathname!=='/rest/v1/direct_messages'){
  if(pathname.startsWith('/rest/v1/'))return reply([]);
  return route.abort();
 }
 assert.equal(req.headers().authorization,'Bearer test-'+user.id);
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
  assert.equal(q.get('sender_id'),'eq.'+(user===alice?bob.id:alice.id));
  assert.equal(q.get('read_at'),'is.null');
  assert.equal(q.get('select'),'id,read_at');
  assert.equal(req.headers().prefer,'return=representation');
  const updated=[];
  const ids=q.get('id').slice(4,-1).split(',');
  const read=req.postDataJSON().read_at;
  assert.ok(Number.isFinite(Date.parse(read)));
  for(const id of ids){
   const msg=rows.get(id);
   assert.equal(msg.recipient_id,user.id);
   if(!msg.read_at){msg.read_at=read;receipts.push(id);updated.push({id,read_at:read});}
  }
  return reply(updated);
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
 page.on('dialog',d=>{errors.push(d.message());void d.dismiss();});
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
 for(const page of [desktop,mobile]){
  const input=page.locator('#chatPhotoInput'),preview=page.locator('#chatPhotoPreview'),draft=page.locator('#messageBody');
  const preserved=await draft.inputValue();
  await page.evaluate(()=>{
   const decode=window.createImageBitmap,timer=window.setTimeout;
   window.dmPhotoStall={decode,timer,closed:0,release:null};
   window.setTimeout=(fn,ms,...args)=>timer(fn,ms===20000?250:ms,...args);
   window.createImageBitmap=()=>new Promise(resolve=>window.dmPhotoStall.release=()=>resolve({width:3,height:2,close(){window.dmPhotoStall.closed++;}}));
  });
  const image=Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAACAAMBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8ADf/Z','base64');
  await input.setInputFiles({name:'Slow.jpg',mimeType:'image/jpeg',buffer:image});
  await page.waitForFunction(()=>window.dmPhotoStall.release&&!preparingChatPhoto&&chatPhotoFailed);
  assert.equal(await draft.inputValue(),preserved);assert.equal(await preview.isVisible(),false);
  await page.evaluate(()=>{const f=window.dmPhotoStall;window.createImageBitmap=f.decode;window.setTimeout=f.timer;});
  await input.setInputFiles({name:'Retry.jpg',mimeType:'image/jpeg',buffer:image});
  await preview.waitFor();
  const src=await preview.getAttribute('src');
  await page.evaluate(()=>window.dmPhotoStall.release());
  await page.waitForFunction(()=>window.dmPhotoStall.closed===1);
  assert.equal(await preview.getAttribute('src'),src);
  await page.locator('#chatPhotoRemove').click();
  assert.equal(await preview.isVisible(),false);assert.equal(await draft.inputValue(),preserved);
 }
 assert.equal(posts.length,3);assert.deepEqual(errors,[]);
 console.log('Private photo decode timeout and late callback recovery passed on desktop and mobile');
}catch(error){
 console.error('Observed counts', {posts:posts.length,rows:rows.size,lookups:lookups.length,receipts:receipts.length,errors});
 throw error;
}finally{
 await Promise.allSettled(browsers.map(b=>b.close()));
}
