const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const ORIGIN='http://127.0.0.1:8765',API='http://127.0.0.1:54321',URL0=ORIGIN+'/Zazimo/';
let stage='startup';
function step(value){stage=value;}
async function main(){
 const ids=JSON.parse(process.env.BETA_LOCAL_IDENTITIES||'[]'),key=process.env.BETA_LOCAL_KEY,title=process.env.BETA_FIXTURE_TITLE;
 assert.equal(ids.length,3);assert.ok(key&&title==='Isolated beta journey');
 const source=readFileSync(join(__dirname,'../index.html'),'utf8');
 // Replace only the declared endpoints in this ephemeral virtual page, not
 // repository files. No requests can leave loopback.
 const app=source.replace(/const API="[^"]+";/,'const API='+JSON.stringify(API)+';').replace(/const KEY="[^"]+";/,'const KEY='+JSON.stringify(key)+';');
 assert.ok(app.includes('const API="'+API+'"')&&app!==source);
 const core=new Set(['/rest/v1/events','/rest/v1/event_participants','/rest/v1/profiles','/rest/v1/event_coordinators','/rest/v1/event_chat_messages','/rest/v1/event_chat_photos','/rest/v1/rpc/event_waitlist_action','/rest/v1/rpc/my_profile_details']);
 const browser=await chromium.launch();
 const contexts=[],pages=[],requests=[],errors=[];
 try{
  for(const [i,width] of [1280,390,390].entries()){
   step('sign-in-'+i);
   const ctx=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block',locale:'de-DE'});contexts.push(ctx);
   const p=await ctx.newPage();pages.push(p);p.setDefaultTimeout(12000);
   p.on('pageerror',()=>errors.push('page-error'));
   await p.route('**/*',route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin===ORIGIN&&req.isNavigationRequest()&&u.pathname.startsWith('/Zazimo/'))return route.fulfill({contentType:'text/html',body:app});
    if(u.origin!==API)return route.abort();
    if(u.pathname.startsWith('/auth/v1/')||core.has(u.pathname)){requests.push({path:u.pathname,method:req.method(),account:i});return route.continue();}
    // Ancillary services outside the core journey are omitted on purpose.
    const headers={'access-control-allow-origin':ORIGIN,'access-control-allow-methods':'GET,POST,PATCH,DELETE,OPTIONS','access-control-allow-headers':'apikey,authorization,content-type,prefer'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    return route.fulfill({json:u.pathname.endsWith('/is_platform_admin')?false:[],headers});
   });
   await p.goto(URL0);await p.locator('#languageSelect').selectOption('de');
   if(await p.locator('#authOpen').isVisible())await p.locator('#authOpen').click();
   await p.locator('#email').fill(ids[i].email);await p.locator('#password').fill(ids[i].password);
   await p.locator('#loginBtn').click();
   await p.waitForFunction(uid=>session?.user?.id===uid,ids[i].id);
   await p.locator('#newMemberGuide').waitFor();
  }
  console.log('PASS: three real browser Auth sign-ins and own profile guide');
  const [a,b,c]=pages;
  const card=p=>p.locator('#activities > .card').filter({hasText:title});
  const refresh=p=>p.evaluate(()=>refreshRemote());
  step('create-activity');
  await a.evaluate(()=>showForm());
  await a.locator('#name').fill(title);await a.locator('#place').fill('Synthetic trailhead');
  await a.locator('#category').selectOption('Treffen');await a.locator('#date').fill('2099-01-01T10:00');await a.locator('#capacity').fill('1');await a.locator('#description').fill('Disposable activity');
  await a.locator('#activityForm button[type=submit]').click();
  await card(a).waitFor();
  const event=await a.evaluate(title=>remoteActivities.find(row=>row.name===title)?.id,title);
  assert.match(event,/^[a-f0-9-]{36}$/i);
  step('owner-joins');
  await card(a).getByRole('button',{name:'Teilnehmen',exact:true}).click();
  await card(a).getByRole('button',{name:'Teilnahme absagen',exact:true}).waitFor();
  step('second-account-queues');
  await refresh(b);await card(b).waitFor();
  await card(b).getByRole('button',{name:'Details ansehen',exact:true}).click();
  const queue=b.locator('#eventWaitlistPanel');
  await queue.getByRole('button',{name:'Platz prüfen'}).click();
  await queue.getByRole('button',{name:'Auf die Warteliste'}).click();
  await queue.getByText('In der Warteliste: Platz Nr. 1',{exact:true}).waitFor();
  console.log('PASS: actual organizer-created activity visible to second user and queue enrolled');
  step('owner-departs');
  await card(a).getByRole('button',{name:'Teilnahme absagen',exact:true}).click();
  step('second-promoted');
  for(let retry=0;retry<8;retry++){
   await queue.getByRole('button',{name:'Status aktualisieren'}).click();
   try{await queue.getByText('Ein Platz wurde frei. Du bist angemeldet!',{exact:true}).waitFor({timeout:1500});break;}catch(e){if(retry===7)throw e;}
  }
  step('promoted-member-chat');
  await b.locator('#eventChatOpen').click();
  const chat=b.locator('dialog[data-event-chat]');
  await chat.locator('textarea').fill('Synthetic beta message');
  await chat.locator('button[type=submit]').click();
  await chat.getByRole('log').getByText('Synthetic beta message',{exact:true}).waitFor();
  step('owner-sees-chat');
  await refresh(a);await card(a).getByRole('button',{name:'Details ansehen',exact:true}).click();
  await a.locator('#eventChatOpen').click();
  await a.locator('dialog[data-event-chat]').getByRole('log').getByText('Synthetic beta message',{exact:true}).waitFor();
  step('unrelated-account-denied');
  await refresh(c);await card(c).getByRole('button',{name:'Details ansehen',exact:true}).click();
  assert.equal(await c.locator('#eventChatOpen').isVisible(),false);
  const visible=await c.evaluate(async id=>{try{return await api('/rest/v1/event_chat_messages?event_id=eq.'+encodeURIComponent(id)+'&select=id,body');}catch{return []; }},event);
  assert.ok(Array.isArray(visible)&&visible.length===0);
  assert.ok(requests.some(r=>r.path==='/rest/v1/events'&&r.method==='POST'&&r.account===0));
  assert.ok(requests.some(r=>r.path==='/rest/v1/rpc/event_waitlist_action'&&r.method==='POST'&&r.account===1));
  assert.ok(requests.some(r=>r.path==='/rest/v1/event_chat_messages'&&r.method==='POST'&&r.account===1));
  assert.deepEqual(errors,[]);
  console.log('PASS: actual promotion, member chat, organizer view and unrelated account denied');
 }finally{for(const context of contexts)await context.close();await browser.close();}
}
main().catch(()=>{console.error('FAIL_STAGE: '+stage);process.exitCode=1;});
