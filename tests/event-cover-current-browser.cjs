// Full reconciled web, real Auth/PostgREST/Storage, actual prior gateway handlers.
// The test adapter is loopback-only; the production/staging deployment guard is unchanged.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const jpeg=require('jpeg-js');
const ORIGIN='http://127.0.0.1:8765',API='http://127.0.0.1:54321',URL0=ORIGIN+'/Zazimo/';
const GATEWAY_PARENT='https://aaaaaaaaaaaaaaaaaaaa.supabase.co',GATEWAY_ORIGIN='https://beta.example.invalid';
let stage='startup';const step=value=>{stage=value;};

async function main(){
 const ids=JSON.parse(process.env.COVER_LOCAL_IDENTITIES||'[]'),key=process.env.COVER_LOCAL_KEY,admin=process.env.COVER_LOCAL_ADMIN;
 const event=process.env.COVER_EVENT_ID,groupEvent=process.env.COVER_GROUP_EVENT_ID;
 assert.equal(ids.length,2);assert.ok(key&&admin&&key!==admin);
 assert.match(event,/^[a-f0-9-]{36}$/i);assert.match(groupEvent,/^[a-f0-9-]{36}$/i);
 const {createHandler}=await import('../supabase/drafts/event-cover-upload/handler.mjs');
 const {createReadHandler}=await import('../supabase/drafts/event-cover-read/handler.mjs');
 // Equivalent to the prior #52 local test adapter. Actual handler still
 // validates JWT/owner/RLS, quotas, image bytes, fixed TTL and publication.
 const upstream=(target,options)=>{
  const u=new URL(target);assert.equal(u.origin,GATEWAY_PARENT);
  return fetch(API+u.pathname+u.search,{...options,redirect:'error'});
 };
 const upload=createHandler({baseUrl:GATEWAY_PARENT,anonKey:key,serviceKey:admin,origins:[GATEWAY_ORIGIN],codec:jpeg,request:upstream});
 const read=createReadHandler({baseUrl:GATEWAY_PARENT,anonKey:key,serviceKey:admin,origins:[GATEWAY_ORIGIN],request:upstream});
 const source=readFileSync(join(__dirname,'../index.html'),'utf8');
 assert.equal(source.split('const EVENT_COVER_ENABLED=false;').length,2);
 const local=source.replace(/const API="[^"]+";/,'const API='+JSON.stringify(API)+';').replace(/const KEY="[^"]+";/,'const KEY='+JSON.stringify(key)+';');
 const enabled=local.replace('const EVENT_COVER_ENABLED=false;','const EVENT_COVER_ENABLED=true;');
 const assets=new Map(['activity-photo-preview.js','homepage-shortcuts.js'].map(x=>['/Zazimo/'+x,readFileSync(join(__dirname,'..',x))]));
 const core=new Set(['/rest/v1/events','/rest/v1/event_participants','/rest/v1/profiles',
  '/rest/v1/event_coordinators','/rest/v1/event_cover_photos','/rest/v1/rpc/retire_event_cover','/rest/v1/rpc/my_profile_details']);
 const browser=await chromium.launch();
 const contexts=[],requests=[],errors=[];
 try{
  async function login(account,width,feature){
   const ctx=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block',locale:'de-DE'});contexts.push(ctx);
   const p=await ctx.newPage();p.setDefaultTimeout(15000);
   p.on('pageerror',()=>errors.push('page-error'));
   await p.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.protocol==='blob:'&&u.origin===ORIGIN)return route.continue();
    if(u.origin===ORIGIN&&req.isNavigationRequest()&&u.pathname.startsWith('/Zazimo/'))return route.fulfill({contentType:'text/html',body:feature?enabled:local});
    if(u.origin===ORIGIN&&assets.has(u.pathname))return route.fulfill({contentType:'application/javascript',body:assets.get(u.pathname)});
    if(u.origin!==API)return route.abort();
    const method=req.method();
    const headers={'access-control-allow-origin':ORIGIN,'access-control-allow-methods':'GET,POST,PATCH,DELETE,OPTIONS','access-control-allow-headers':'apikey,authorization,content-type,prefer,x-event-id,x-client-info'};
    if(u.pathname==='/functions/v1/event-cover-upload'||u.pathname==='/functions/v1/event-cover-read'){
     if(method==='OPTIONS')return route.fulfill({status:204,headers});
     requests.push({account,width,feature,path:u.pathname,method});
     const h=await req.allHeaders();
     const request=new Request('https://gateway.invalid/',{method,headers:{origin:GATEWAY_ORIGIN,
       Authorization:h.authorization||'','Content-Type':h['content-type']||'application/json','x-event-id':h['x-event-id']||''},body:req.postDataBuffer()});
     const result=await (u.pathname.endsWith('upload')?upload:read)(request);
     const body=Buffer.from(await result.arrayBuffer());
     return route.fulfill({status:result.status,headers:{...Object.fromEntries(result.headers),...headers},body});
    }
    if(u.pathname.startsWith('/auth/v1/')||u.pathname.startsWith('/storage/v1/')||core.has(u.pathname)){
     requests.push({account,width,feature,path:u.pathname,method});return route.continue();
    }
    if(method==='OPTIONS')return route.fulfill({status:204,headers});
    return route.fulfill({json:u.pathname.endsWith('/is_platform_admin')?false:[],headers});
   });
   await p.goto(URL0);await p.locator('#languageSelect').selectOption('de');
   if(await p.locator('#authOpen').isVisible())await p.locator('#authOpen').click();
   await p.locator('#email').fill(ids[account].email);await p.locator('#password').fill(ids[account].password);
   await p.locator('#loginBtn').click();
   await p.waitForFunction(uid=>session?.user?.id===uid,ids[account].id);
   await p.locator('#newMemberGuide').waitFor();
   return p;
  }
  const card=p=>p.locator('#activities > .card').filter({hasText:'Disposable private cover'});
  const groupCard=p=>p.locator('#activities > .card').filter({hasText:'Disposable group event'});
  const manager=p=>p.locator('dialog[data-event-cover-editor]');
  const cover=p=>card(p).locator('img[data-event-cover-image]:not([hidden])');
  const getPath=async p=>new URL(await cover(p).getAttribute('src')).pathname;
  async function show(p){
   await p.evaluate(()=>refreshRemote());await card(p).waitFor();await card(p).scrollIntoViewIfNeeded();
  }
  step('disabled-default');
  const disabled=await login(0,1280,false);await show(disabled);
  assert.equal(await card(disabled).getByRole('button',{name:'Foto verwalten',exact:true}).count(),0);
  assert.equal(await card(disabled).locator('img[data-event-cover-image]').count(),0);
  assert.equal(requests.filter(x=>!x.feature&&x.path.includes('event-cover')).length,0);
  await disabled.context().close();console.log('PASS: disabled default makes no cover requests or controls');
  step('real-owner-viewer-login');
  const mobile=await login(0,390,true),desktop=await login(0,1280,true),viewer=await login(1,390,true);
  await show(mobile);await show(desktop);await show(viewer);
  assert.equal(await card(viewer).getByRole('button',{name:'Foto verwalten',exact:true}).count(),0);
  assert.equal(await groupCard(mobile).getByRole('button',{name:'Foto verwalten',exact:true}).count(),0);
  assert.equal(await groupCard(mobile).locator('img[data-event-cover-image]').count(),0);
  assert.equal(await cover(viewer).count(),0);
  console.log('PASS: actual Auth, optional cover empty state, nonowner and group management absent');
  async function save(p,color){
   const file=Buffer.from(await p.evaluate(color=>{
    const c=document.createElement('canvas');c.width=8;c.height=4;const ctx=c.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,8,4);
    return c.toDataURL('image/png').split(',')[1];
   },color),'base64');
   await card(p).getByRole('button',{name:'Foto verwalten',exact:true}).click();
   const d=manager(p);await d.waitFor();
   const button=d.getByRole('button',{name:'Foto speichern',exact:true});
   const input=d.locator('input[type=file]');
   await input.waitFor();await p.waitForFunction(()=>!document.querySelector('[data-event-cover-editor] input[type=file]').disabled);
   assert.equal(await d.evaluate(x=>x.getBoundingClientRect().width<=innerWidth),true);
   await input.setInputFiles({name:'fixture.png',mimeType:'image/png',buffer:file});
   await button.click();await d.waitFor({state:'detached'});
   await card(p).scrollIntoViewIfNeeded();await cover(p).waitFor();
   return getPath(p);
  }
  step('mobile-create-persist');
  const first=await save(mobile,'#115577');
  assert.match(first,new RegExp('/event-cover-photos/'+event+'/[a-f0-9-]{36}\\.jpg$'));
  await show(viewer);await cover(viewer).waitFor();assert.equal(await getPath(viewer),first);
  console.log('PASS: mobile owner uploads and publishes persisted private cover, viewer loads actual signed JPEG');
  step('desktop-replace-persist');
  await show(desktop);await cover(desktop).waitFor();assert.equal(await getPath(desktop),first);
  const second=await save(desktop,'#aa4422');
  assert.notEqual(second,first);
  await show(viewer);await cover(viewer).waitFor();assert.equal(await getPath(viewer),second);
  console.log('PASS: desktop owner replaces cover, viewer sees new immutable object path');
  step('viewer-expiry');
  await viewer.evaluate(()=>{
   const real=Date.now;Date.now=()=>real()+61000;
   try{window.dispatchEvent(new Event('focus'));}finally{Date.now=real;}
  });
  assert.equal(await cover(viewer).count(),0);
  assert.equal(await card(viewer).locator('img[data-event-cover-image][src]').count(),0);
  await show(viewer);await cover(viewer).waitFor();assert.equal(await getPath(viewer),second);
  step('viewer-logout');
  await viewer.evaluate(()=>document.getElementById('logout').click());
  await viewer.waitForFunction(()=>!session?.user?.id);
  assert.equal(await viewer.locator('img[data-event-cover-image][src]').count(),0);
  console.log('PASS: signed image lifetime retired and account logout clears all sources');
  step('mobile-remove-persist');
  await show(mobile);await cover(mobile).waitFor();assert.equal(await getPath(mobile),second);
  await card(mobile).getByRole('button',{name:'Foto verwalten',exact:true}).click();
  const d=manager(mobile),remove=d.getByRole('button',{name:'Foto entfernen',exact:true});
  await d.getByText('Die Aktivität hat bereits ein Foto.',{exact:true}).waitFor();
  mobile.once('dialog',dlg=>dlg.accept());await remove.click();await d.waitFor({state:'detached'});
  await show(desktop);await desktop.waitForFunction(()=>!document.querySelector('#activities img[data-event-cover-image]:not([hidden])'));
  assert.equal(await cover(desktop).count(),0);
  const reader=await login(1,1280,true);await show(reader);
  assert.equal(await cover(reader).count(),0);
  const finalMetadata=await reader.evaluate(async eventId=>api('/rest/v1/event_cover_photos?event_id=eq.'+eventId+'&select=object_path'),event);
  assert.deepEqual(finalMetadata,[]);
  assert.equal(requests.filter(r=>r.path==='/functions/v1/event-cover-upload').length,2);
  assert.ok(requests.some(r=>r.path==='/rest/v1/rpc/retire_event_cover'&&r.method==='POST'));
  assert.ok(requests.some(r=>r.path==='/storage/v1/object/event-cover-photos'&&r.method==='DELETE'));
  assert.deepEqual(errors,[]);
  console.log('PASS: mobile removal persisted, fresh viewer sees no cover, cleanup called');
 }finally{for(const context of contexts)await context.close();await browser.close();}
}
main().catch(()=>{console.error('FAIL_STAGE: '+stage);process.exitCode=1;});
