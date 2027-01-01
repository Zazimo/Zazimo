'use strict';

// Run after installing Playwright and Chromium. No live accounts or network endpoints.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const html = readFileSync(join(__dirname, '../index.html'), 'utf8');

async function checkDirectory(browser, viewport) {
  const page = await browser.newPage({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().url() === 'https://app.invalid/'
    ? route.fulfill({ contentType: 'text/html', body: html })
    : route.abort());
  await page.addInitScript(() => {
    const uid = n => 'aaaabbbb-cccc-4ddd-8eee-' + String(n).padStart(12, '0');
    const profile = (n, display_name) => ({ id: uid(n), display_name, city: 'Rome', interests: ['Hiking', 'Pešia turistika'] });
    const demo = window.demo = {
      session: n => ({ user: { id: uid(n), email: n + '@example.invalid' }, access_token: 'fixture-' + n }),
      searches: [], sends: 0, likes: 0, nearbyCalls: 0
    };
    const people = [profile(3, '  '), profile(3, 'Roma'), profile(4, 'Blocked')];
    window.fetch = async (url, opts = {}) => {
      const { pathname, searchParams } = new URL(url, location.href);
      const response = data => Response.json(data);
      if (pathname.endsWith('/profiles')) {
        if (searchParams.get('id') === 'eq.' + uid(3))
          return response([{ ...profile(3, 'Roma'), avatar_path: uid(3) + '/fixture.jpg' }]);
        return response(searchParams.has('id') ? [] : people);
      }
      if (pathname.endsWith('/user_blocks')) return response([{ blocked_id: uid(4) }]);
      if (pathname.endsWith('/is_platform_admin')) return response(false);
      if (pathname.endsWith('/premium_entitlements')) {
        if (demo.delayPremium) await new Promise(resolve => { demo.releasePremium = resolve; });
        return response([{ valid_until: '2099-01-01T00:00:00Z' }]);
      }
      if (pathname.endsWith('/search_members_advanced')) {
        demo.searches.push(JSON.parse(opts.body));
        if (demo.delaySearch) {
          await new Promise(resolve => { demo.releaseSearch = resolve; });
          return response([profile(7, 'Obsolete')]);
        }
        return response([...people, profile(1, 'Self')]);
      }
      if (pathname.endsWith('/nearby_members')) {
        ++demo.nearbyCalls;
        return response([1, 3, 3, 4].map(n => ({ member_id:uid(n), distance_band:'10–25 km' })));
      }
      if (pathname.endsWith('/direct_messages') && opts.method === 'POST') ++demo.sends;
      if (pathname.endsWith('/profile_photo_likes') && opts.method === 'POST') {
        ++demo.likes;
        throw new TypeError('Lost response');
      }
      if (pathname.endsWith('/profile_photo_likes')) return response(demo.likes ? [{ profile_id: uid(3) }] : []);
      if (pathname.endsWith('/my_daily_quotas')) return response({ premium: false, contacts_used: 5, likes_used: 4 + demo.likes });
      return response([]);
    };
  });
  await page.goto('https://app.invalid/');
  await page.evaluate(() => setSession(demo.session(1)));
  const click = id => page.evaluate(id => document.getElementById(id).click(), id);
  await click('peopleOpen');
  await page.waitForFunction(() => demo.searches.length === 1 && memberSearchResult !== null);
  const names = page.locator('#peopleResults h3');
  assert.deepEqual(await names.allTextContents(), ['Roma']);
  await page.evaluate(() => { document.getElementById('premiumPeopleFilters').open = true; });
  await page.locator('#premiumCity').fill('Rome');
  await page.waitForFunction(() => demo.searches.at(-1).premium_city === 'Rome');
  await click('peopleClose');
  const before = await page.evaluate(() => { demo.delayPremium = true; return demo.searches.length; });
  await click('peopleOpen');
  await page.waitForFunction(n => demo.releasePremium && demo.searches.length > n, before);
  assert.equal(await page.evaluate(() => demo.searches.at(-1).premium_city), 'Rome');
  await page.evaluate(() => { demo.delayPremium = false; demo.releasePremium(); });

  assert.equal(await page.evaluate(() => demo.nearbyCalls), 0);
  await page.evaluate(() => { document.getElementById('nearbyPanel').open = true; });
  await page.locator('#peopleSearch').fill('pesia');
  const nearby = page.locator('#nearbyResults button');
  await nearby.first().waitFor();
  assert.equal(await nearby.count(), 1);
  assert.match(await nearby.first().textContent(), /Roma.*10–25 km/);
  await page.evaluate(() => { document.getElementById('nearbyPanel').open = false; });
  await page.waitForFunction(() => !document.getElementById('nearbyResults').childElementCount);
  await page.locator('#peopleSearch').fill('');
  await page.locator('#languageSelect').selectOption('de');
  await click('messagesOpen');
  const contacts = page.locator('#messageForm #contactQuota');
  await contacts.filter({ hasText: /0 von 5.*Bestehende Chats.*24 Stunden/ }).waitFor();
  assert.equal(await page.locator('#messageForm button[type=submit]').isEnabled(), true);
  // The cached card has stale details. Render the current directory projection.
  await page.evaluate(() => openMemberProfile({ ...publicProfiles.find(p => p.display_name === 'Roma'),
    display_name: 'Old name', city: 'Old city', avatar_path: null }));
  assert.equal(await page.locator('dialog[data-member-profile-dialog] h2').innerText(), 'Roma');
  assert.equal(await page.getByRole('dialog',{name:'Roma',exact:true}).isVisible(),true);
  assert.doesNotMatch(await page.locator('dialog[data-member-profile-dialog]').innerText(), /Old name|Old city/);
  const like = page.locator('dialog[data-member-profile-dialog] button[aria-pressed]');
  const likes = page.locator('dialog[open] [data-photo-like-quota]');
  await likes.filter({ hasText: /Foto-Likes.*1 von 5/ }).waitFor();
  await like.click();
  await page.waitForFunction(() => document.querySelector('dialog[data-member-profile-dialog] button[aria-pressed="true"]'));
  assert.equal(await page.evaluate(() => demo.likes), 1);
  await likes.filter({ hasText: /0 von 5.*24 Stunden/ }).waitFor();
  assert.equal(await like.isEnabled(), true);

  await page.context().setOffline(true);
  await page.waitForFunction(() => !navigator.onLine && document.getElementById('peopleStatus').textContent.includes('Offline'));
  assert.equal(await like.isDisabled(), true);
  assert.match(await likes.textContent(), /Offline/);
  await page.evaluate(() => {
    document.querySelector('dialog[data-member-profile-dialog]').close();
    document.getElementById('messageBody').value = 'offline draft';
    document.getElementById('messageForm').dispatchEvent(new Event('submit', { cancelable: true }));
  });
  await page.locator('#peopleSearch').fill('Roma');
  assert.deepEqual(await names.allTextContents(), ['Roma']);
  await page.context().setOffline(false);
  await page.waitForFunction(() => demo.searches.at(-1).query_text === 'Roma');
  assert.equal(await page.locator('#messageBody').inputValue(), 'offline draft');
  assert.deepEqual(await page.evaluate(() => [demo.sends, demo.likes]), [0, 1]);

  await page.evaluate(async () => {
    demo.delaySearch = true;
    const pending = runMemberSearch();
    if (!demo.releaseSearch) throw Error('Expected a pending directory search');
    await setSession(demo.session(2));
    await setSession(demo.session(1));
    demo.releaseSearch();
    await pending;
  });
  assert.equal(await page.locator('#peoplePanel').isVisible(), false);
  assert.deepEqual(await names.allTextContents(), []);
  for (const id of ['peopleSearch', 'premiumCity', 'messageBody']) assert.equal(await page.locator('#' + id).inputValue(), '');
  assert.equal(await page.evaluate(() => memberSearchResult), null);
  assert.equal(await contacts.textContent(), '');
  assert.deepEqual(errors, []);
  console.log('Member checks passed at ' + viewport.width + ' × ' + viewport.height);
  await page.close();
}

require('node:test')('Member directory on desktop and mobile', async () => {
  const browser = await chromium.launch();
  try {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
      await checkDirectory(browser, viewport);
    }
  } finally { await browser.close(); }
});


async function checkNotificationCandidate(browser,viewport){
 const page=await browser.newPage({viewport,serviceWorkers:"block",reducedMotion:"reduce"});
 const errors=[];page.on("pageerror",error=>errors.push(error.message));
 try{
  await page.route("**/*",route=>route.request().url()==="https://app.invalid/"?route.fulfill({contentType:"text/html",body:html}):route.abort());
  await page.addInitScript(()=>{window.fetch=async()=>Response.json([]);});
  await page.goto("https://app.invalid/");
  await page.evaluate(async()=>{
   const uid=n=>"abcdabcd-abcd-4abc-8abc-"+String(n).padStart(12,"0");
   await setSession({user:{id:uid(1),email:"fixture@example.invalid"},access_token:"fixture"});
   retireNotificationRefresh();
   const user=uid(1),friend=uid(2),blocked=uid(3),chat=uid(4),muted=uid(5),pin=uid(6),activity=uid(7),reminder=uid(8);
   blockedIds=[blocked];
   const orig=api,f=window.rootNotices={mode:"ok",receipt:false,writes:0,paths:[],old:null,entered:false,release:null,signal:null,guard:null};
   f.expected={user,friend,blocked,chat,muted,pin,activity,reminder};
   api=async(path,options={},guard=null,...rest)=>{
    if(guard&&!guard())throw Error("Retired request");
    if(path.startsWith("/rest/v1/notification_preferences?"))
     return [{user_id:user,messages:false,friends:false,chats:true,transfers:false,friend_events:true,friend_posts:false,reminders:true,event_changes:false,quiet_enabled:false,quiet_start:"22:00:00",quiet_end:"07:00:00",timezone:"UTC"}];
    if(path.startsWith("/rest/v1/friend_notification_reads?"))return [];
    if(path.startsWith("/rest/v1/friendships?select=requester_id,recipient_id,status")){
     f.paths.push(path);
     if(f.mode==="stall"){
      f.entered=true;f.signal=options.signal;f.guard=guard;
      await new Promise(resolve=>f.release=resolve);
     }
     return [{requester_id:user,recipient_id:friend,status:"accepted"},{requester_id:blocked,recipient_id:user,status:"accepted"}];
    }
    if(path.startsWith("/rest/v1/events?select=id,title,organizer_id,created_at")){
     f.paths.push(path);
     return [{id:activity,organizer_id:friend,title:"Friend activity",created_at:new Date(Date.now()-10000).toISOString()}];
    }
    if(path.startsWith("/rest/v1/event_participants?select=event_id,user_id")){
     f.paths.push(path);return [{event_id:reminder,user_id:user}];
    }
    if(path.startsWith("/rest/v1/events?select=id,title,starts_at")){
     f.paths.push(path);return [{id:reminder,title:"Joined reminder",starts_at:new Date(Date.now()+60000).toISOString()}];
    }
    if(path==="/rest/v1/rpc/event_chat_unread")return [{event_id:chat,unread:"2"},{event_id:muted,unread:5}];
    if(path.startsWith("/rest/v1/event_chat_mutes?select=event_id,user_id,muted")){
     f.paths.push(path);
     if(f.mode==="muteFailure")throw Error("Mutes unavailable");
     return [{event_id:muted,user_id:user,muted:true}];
    }
    if(path.startsWith("/rest/v1/event_chat_pins?select=event_id,message_id,event_chat_messages!inner(author_id,event_id)")){
     f.paths.push(path);return [{event_id:chat,message_id:pin,event_chat_messages:{event_id:chat,author_id:friend}}];
    }
    if(path.startsWith("/rest/v1/event_announcement_reads?select=message_id,user_id")){
     if(f.mode==="readFailure")throw Error("Announcement receipts unavailable");
     return f.receipt?[{message_id:pin,user_id:user}]:[];
    }
    if(path==="/rest/v1/event_announcement_reads"&&options.method==="POST"){
     const body=JSON.parse(options.body);if(body.user_id!==user||body.message_id!==pin)throw Error("Unexpected acknowledgement");
     f.writes++;f.receipt=true;throw Error("Lost write receipt");
    }
    if(path.startsWith("/rest/v1/event_announcement_reads?user_id="))return f.receipt?[{message_id:pin,user_id:user}]:[];
    return orig(path,options,guard,...rest);
   };
   localStorage.setItem("zazimo.eventChanges."+user,"false");
   document.getElementById("notificationsPanel").classList.remove("hidden");
   await refreshNotifications();
  });
  const bell=page.locator("#notificationsOpen"),list=page.locator("#notificationsList");
  await page.waitForFunction(()=>document.getElementById("notificationsOpen").textContent==="🔔 5");
  assert.match(await list.textContent(),/Friend activity/);assert.match(await list.textContent(),/Joined reminder/);
  const related=await page.evaluate(()=>({paths:rootNotices.paths,expected:rootNotices.expected}));
  const query=related.paths.find(x=>x.startsWith("/rest/v1/events?select=id,title,organizer_id"));
  assert.ok(query.includes(related.expected.friend)&&!query.includes(related.expected.blocked));
  assert.equal(await list.getByRole("button",{name:"Als gelesen markieren",exact:true}).count(),1);
  await page.evaluate(async()=>{rootNotices.mode="muteFailure";await refreshNotifications();});
  assert.equal(await bell.textContent(),"🔔 2+");
  assert.equal(await list.getByRole("button",{name:"Als gelesen markieren",exact:true}).count(),0);
  await page.evaluate(async()=>{rootNotices.mode="readFailure";await refreshNotifications();});
  assert.equal(await bell.textContent(),"🔔 4+");
  assert.equal(await list.getByRole("button",{name:"Als gelesen markieren",exact:true}).count(),0);
  await page.evaluate(async()=>{rootNotices.mode="ok";await refreshNotifications();});
  const ack=list.getByRole("button",{name:"Als gelesen markieren",exact:true});
  await ack.waitFor();await ack.evaluate(el=>window.retiredAck=el);await ack.click();
  await page.waitForFunction(()=>rootNotices.writes===1&&document.getElementById("notificationsOpen").textContent==="🔔 4");
  await page.evaluate(()=>window.retiredAck.onclick());
  assert.equal(await page.evaluate(()=>rootNotices.writes),1);
  await page.evaluate(()=>{rootNotices.mode="stall";rootNotices.old=refreshNotifications();});
  await page.waitForFunction(()=>rootNotices.entered);
  await page.context().setOffline(true);
  await page.waitForFunction(()=>rootNotices.signal.aborted&&!rootNotices.guard());
  await page.evaluate(()=>rootNotices.mode="ok");
  await page.context().setOffline(false);
  await page.waitForFunction(()=>!notificationRefreshRunning&&document.getElementById("notificationsOpen").textContent==="🔔 4");
  const snapshot=await list.textContent();
  await page.evaluate(async()=>{rootNotices.release();await rootNotices.old;});
  assert.equal(await list.textContent(),snapshot);assert.equal(await bell.textContent(),"🔔 4");
  assert.deepEqual(errors,[]);
  console.log("Validated related activity/reminder and muted/pinned notification root UX at "+viewport.width+" × "+viewport.height);
 }finally{await page.close();}
}
require("node:test")("Notification root candidate on desktop and mobile",async()=>{
 const browser=await chromium.launch();
 try{for(const viewport of [{width:1280,height:800},{width:390,height:844}])await checkNotificationCandidate(browser,viewport);}
 finally{await browser.close();}
});


async function checkJoinedCalendarRoot(browser,viewport){
 const page=await browser.newPage({viewport,serviceWorkers:"block"}),errors=[];
 page.on("pageerror",error=>errors.push(error.message));
 try{
  await page.route("**/*",route=>route.request().url()==="https://app.invalid/"?route.fulfill({contentType:"text/html",body:html}):route.abort());
  await page.addInitScript(()=>{window.fetch=async()=>Response.json([]);});
  await page.goto("https://app.invalid/");
  await page.evaluate(async()=>{
   const user="aaaabbbb-cccc-4ddd-8eee-000000999001",other="aaaabbbb-cccc-4ddd-8eee-000000999002";
   const id=n=>"aaaabbbb-cccc-4ddd-8eee-"+String(n).padStart(12,"0");
   const ids=Array.from({length:201},(_,i)=>id(i+1));
   const f=window.calFixture={user,other,ids,files:[],calls:[],mode:"ok",changed:false};
   const original=api;
   api=async(path,options={},guard,...rest)=>{
    if(path.startsWith("/rest/v1/event_participants?select=event_id,user_id&user_id=")&&path.includes("&order=event_id.asc&limit=200")){
     const q=new URL(path,location.href).searchParams;
     const actor=q.get("user_id").slice(3);
     if(actor!==session.user.id)throw Error("Cross-account membership");
     const cursor=q.get("event_id")?.slice(3)||"";
     f.calls.push({kind:"membership",cursor,actor});
     if(f.mode==="failPage"&&cursor)throw Error("Second page unavailable");
     if(f.mode==="stall"&&!cursor){f.entered=true;f.signal=options.signal;await new Promise(r=>f.release=r);}
     return (actor===other?[]:ids.filter(x=>x>cursor).slice(0,200)).map(event_id=>({event_id,user_id:actor}));
    }
    if(path.startsWith("/rest/v1/events?select=id,title,description,location,starts_at&id=in.")){
     const q=new URL(path,location.href).searchParams,requested=q.get("id").slice(4,-1).split(",");
     f.calls.push({kind:"event",requested});
     if(requested.some(x=>!ids.includes(x)))throw Error("Unjoined event queried");
     const rows=requested.map(x=>({id:x,title:x===ids.at(-1)?(f.changed?"Rescheduled late activity":"Late activity"):"Joined "+x.slice(-3),description:"Meeting",location:"München · 48.13714,11.57540",starts_at:x===ids.at(-1)&&f.changed?"2099-01-03T11:00:00Z":"2099-01-01T10:00:00Z"}));
     if(f.mode==="badEvent")rows[0].id=id(999);
     return rows;
    }
    return original(path,options,guard,...rest);
   };
   const realObject=URL.createObjectURL,realClick=HTMLAnchorElement.prototype.click;
   URL.createObjectURL=function(blob){const url=realObject.call(this,blob);if(blob.type.startsWith("text/calendar"))blob.text().then(text=>f.files.push(text));return url;};
   HTMLAnchorElement.prototype.click=function(){if(this.download==="zazimo-meine-aktivitaeten.ics")return;return realClick.call(this);};
   await setSession({user:{id:user,email:"a@example.invalid"},access_token:"fixture"});
   remoteActivities=[{id:ids[0],name:"Old cached activity",date:"2098-01-01"}];
   participants=[{event_id:ids[0],user_id:user}];
   render();
  });
  await page.locator("#languageSelect").selectOption("en");
  const button=page.locator("#exportJoinedCalendar"),status=page.locator("#joinedCalendarStatus");
  await button.waitFor();assert.match(await page.locator("#joinedCalendarNote").textContent(),/snapshot.*not automatically/);
  await button.click();await page.waitForFunction(()=>calFixture.files.length===1);
  let file=await page.evaluate(()=>calFixture.files[0].replace(/\r\n /g,""));
  assert.equal((file.match(/BEGIN:VEVENT/g)||[]).length,201);
  assert.match(file,/SUMMARY:Late activity/);assert.doesNotMatch(file,/Old cached activity|20980101/);
  assert.equal(new Set(file.match(/^UID:.*$/gm)).size,201);
  let calls=await page.evaluate(()=>calFixture.calls);
  assert.equal(calls.filter(x=>x.kind==="membership").length,3);assert.equal(calls.filter(x=>x.kind==="event").length,3);
  assert.ok(calls.filter(x=>x.kind==="event").every(x=>x.requested.length<=100));
  await page.evaluate(()=>calFixture.changed=true);await button.click();await page.waitForFunction(()=>calFixture.files.length===2);
  file=await page.evaluate(()=>calFixture.files[1].replace(/\r\n /g,""));
  assert.match(file,/DTSTART:20990103T110000Z[\s\S]*SUMMARY:Rescheduled late activity/);
  for(const mode of ["failPage","badEvent"]){
   await page.evaluate(mode=>calFixture.mode=mode,mode);await button.click();
   await status.getByText("Activities could not be loaded completely. No file was created. Please try again.",{exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>calFixture.files.length),2);assert.equal(await button.isEnabled(),true);
  }
  await page.evaluate(()=>calFixture.mode="stall");await button.click();
  await page.waitForFunction(()=>calFixture.entered);
  await page.evaluate(async()=>{await setSession({user:{id:calFixture.other,email:"b@example.invalid"},access_token:"fixture-b"});calFixture.release();calFixture.mode="ok";});
  assert.equal(await page.evaluate(()=>calFixture.signal.aborted),true);
  assert.equal(await button.isEnabled(),true);await button.click();
  await status.getByText("No activities to export.",{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>calFixture.files.length),2);
  assert.deepEqual(errors,[]);
  console.log("Validated complete joined calendar export, reschedule and retired account at "+viewport.width+" × "+viewport.height);
 }finally{await page.close();}
}
require("node:test")("Joined calendar root candidate on desktop and mobile",async()=>{
 const browser=await chromium.launch();
 try{for(const viewport of [{width:1280,height:800},{width:390,height:844}])await checkJoinedCalendarRoot(browser,viewport);}
 finally{await browser.close();}
});


async function checkDirectorySearchRecovery(browser,viewport){
 const page=await browser.newPage({viewport,serviceWorkers:"block"}),errors=[];
 page.on("pageerror",error=>errors.push(error.message));
 try{
  await page.route("**/*",route=>route.request().url()==="https://app.invalid/"?route.fulfill({contentType:"text/html",body:html}):route.abort());
  await page.addInitScript(()=>{window.fetch=async()=>Response.json([]);});
  await page.goto("https://app.invalid/");
  await page.evaluate(async()=>{
   const user="aaaabbbb-cccc-4ddd-8eee-000000999001",other="aaaabbbb-cccc-4ddd-8eee-000000999002";
   const id=n=>"aaaabbbb-cccc-4ddd-8eee-"+String(n).padStart(12,"0");
   const rows=Array.from({length:30},(_,i)=>({id:id(i+1),display_name:"Peer "+i,city:"München",interests:["Hiking"]}));
   const f=window.directoryFixture={user,other,rows,premium:false,mode:"initial",calls:[]};
   const orig=api;
   api=async(path,options={},guard,...rest)=>{
    if(path==="/rest/v1/rpc/active_premium_members")return [];
    if(path==="/rest/v1/premium_entitlements?select=valid_until")return f.premium?[{valid_until:"2099-01-01T00:00:00Z"}]:[];
    if(path==="/rest/v1/rpc/search_members_advanced"){
     const body=JSON.parse(options.body),actor=session?.user?.id;
     f.calls.push({actor,body});
     if(actor===other)return [];
     if(f.mode==="stall"){
      f.entered=true;f.signal=options.signal;await new Promise(r=>f.release=r);return [{id:id(999),display_name:"Retired account"}];
     }
     if(f.mode==="fail")throw Error("Server unavailable");
     if(body.page_offset===0)return rows;
     if(f.mode==="malformed")return [{...rows[0],id:"bad-id"}];
     if(f.mode==="repeat")return rows;
     return [{id:id(31),display_name:"Late unique peer",city:"München",interests:["Hiking"]}];
    }
    return orig(path,options,guard,...rest);
   };
   await setSession({user:{id:user,email:"a@example.invalid"},access_token:"fixture"});
  });
  await page.locator("#languageSelect").selectOption("en");
  await page.evaluate(()=>document.getElementById("peopleOpen").click());
  await page.waitForFunction(()=>memberSearchResult?.offset===30);
  const status=page.locator("#peopleStatus"),more=page.locator("#memberSearchMore"),names=page.locator("#peopleResults h3");
  assert.match(await status.textContent(),/30 members loaded.*More members/);
  assert.equal(await names.count(),30);assert.equal(await page.locator("#premiumCity").isDisabled(),true);
  assert.equal(await page.evaluate(()=>directoryFixture.calls.at(-1).body.premium_city),"");
  for(const mode of ["malformed","repeat"]){
   await page.evaluate(mode=>directoryFixture.mode=mode,mode);await more.click();
   await page.waitForFunction(()=>memberSearchRetry&&memberSearchResult?.offset===30);
   assert.equal(await names.count(),30);assert.match(await status.textContent(),/Could not load additional members/);
   assert.equal(await more.textContent(),"Try again");
  }
  await page.evaluate(()=>directoryFixture.mode="tail");await more.click();
  await page.waitForFunction(()=>memberSearchResult?.offset===31);
  assert.equal(await names.count(),31);assert.equal(await names.filter({hasText:"Late unique peer"}).count(),1);
  assert.equal(await more.isVisible(),false);
  await page.evaluate(()=>{directoryFixture.premium=true;return loadPeoplePremium();});
  assert.equal(await page.locator("#premiumCity").isEnabled(),true);
  await page.evaluate(()=>{document.getElementById("premiumPeopleFilters").open=true;});
  await page.locator("#premiumCity").fill("München");
  await page.waitForFunction(()=>directoryFixture.calls.at(-1)?.body.premium_city==="München"&&memberSearchResult?.offset===30);
  await page.evaluate(()=>directoryFixture.mode="fail");await page.locator("#peopleSearch").fill("No result");
  await page.waitForFunction(()=>memberSearchRetry&&memberSearchResult===null);
  assert.match(await status.textContent(),/Server search unavailable.*complete results unknown/);
  assert.equal(await more.textContent(),"Try again");
  await page.evaluate(()=>directoryFixture.mode="stall");await more.click();await page.waitForFunction(()=>directoryFixture.entered);
  await page.evaluate(async()=>{
   await setSession({user:{id:directoryFixture.other,email:"b@example.invalid"},access_token:"fixture-b"});
   directoryFixture.release();directoryFixture.mode="initial";
  });
  assert.equal(await page.evaluate(()=>directoryFixture.signal.aborted),true);
  await page.evaluate(()=>document.getElementById("peopleOpen").click());
  await page.waitForFunction(()=>memberSearchResult?.user===directoryFixture.other&&memberSearchResult.offset===0);
  assert.equal(await names.count(),0);assert.equal(await status.textContent(),"No matching members found.");
  assert.deepEqual(errors,[]);
  console.log("Validated member search pagination, retry, Free/Premium filter and retired account at "+viewport.width+" × "+viewport.height);
 }finally{await page.close();}
}
require("node:test")("Member search recovery root candidate on desktop and mobile",async()=>{
 const browser=await chromium.launch();
 try{for(const viewport of [{width:1280,height:800},{width:390,height:844}])await checkDirectorySearchRecovery(browser,viewport);}
 finally{await browser.close();}
});


async function checkActivityDiscoveryRecovery(browser,viewport){
 const page=await browser.newPage({viewport,serviceWorkers:"block"}),errors=[];
 page.on("pageerror",error=>errors.push(error.message));
 try{
  await page.route("**/*",route=>route.request().url()==="https://app.invalid/"?route.fulfill({contentType:"text/html",body:html}):route.abort());
  await page.addInitScript(()=>{window.fetch=async()=>Response.json([]);});
  await page.goto("https://app.invalid/");
  await page.evaluate(async()=>{
   const user="aaaabbbb-cccc-4ddd-8eee-000000999001",other="aaaabbbb-cccc-4ddd-8eee-000000999002";
   const id=n=>"aaaabbbb-cccc-4ddd-8eee-"+String(n).padStart(12,"0");
   const rows=Array.from({length:501},(_,i)=>({id:id(i+1),title:i===500?"Alpine late activity":"Unrelated "+i,description:"Walk",location:i===500?"Žilina":"Elsewhere",starts_at:i===500?"2099-01-03T11:00:00Z":"2099-01-01T10:00:00Z",organizer_id:user,capacity:10,category:i===500?"Wandern":"Sport",subcategory:null,group_id:null}));
   const f=window.activityFeedFixture={user,other,rows,mode:"failure",calls:[]};
   const orig=api;
   api=async(path,options={},guard,...rest)=>{
    if(path.startsWith("/rest/v1/events?select=id,title,description,location,starts_at,organizer_id,capacity,group_id,category,subcategory&order=starts_at.asc,id.asc")){
     const q=new URL(path,location.href).searchParams,offset=Number(q.get("offset")),actor=session?.user?.id;
     f.calls.push({actor,offset});if(actor===other)return [];
     if(offset===500){
      if(f.mode==="failure")throw Error("Second page unavailable");
      if(f.mode==="overlap")return [{...rows[0],title:"Overlapping corrupt result"}];
      if(f.mode==="stall"){
       f.entered=true;f.signal=options.signal;await new Promise(r=>f.release=r);
       return [{...rows[500],title:"Retired account activity"}];
      }
     }
     return rows.slice(offset,offset+500);
    }
    if(path.startsWith("/rest/v1/event_participants?select=event_id,user_id&order=event_id.asc,user_id.asc"))return [];
    return orig(path,options,guard,...rest);
   };
   await setSession({user:{id:user,email:"a@example.invalid"},access_token:"fixture"});
   document.getElementById("activitySearch").value="Alpine zilina";
   document.getElementById("categoryFilter").value="Wandern";
   document.getElementById("activityDateFrom").value="2099-01-02";
   document.getElementById("activityDateTo").value="2099-01-04";
   await refreshRemote();
  });
  await page.locator("#languageSelect").selectOption("en");
  const status=page.locator("#activityCount"),retry=page.locator("#activityFeedRetry"),names=page.locator("#activities h3");
  assert.match(await status.textContent(),/Activities could not be loaded completely.*complete results unknown/);
  assert.equal(await names.count(),0);assert.equal(await retry.isVisible(),true);
  assert.match(await page.locator("#activities .empty").textContent(),/Complete results are not available/);
  await page.locator("#activitySearch").fill("Alpine");
  assert.match(await status.textContent(),/complete results unknown/);
  await page.evaluate(()=>activityFeedFixture.mode="ok");await retry.click();
  await page.waitForFunction(()=>activityFeedState==="ready"&&attendanceFeedState==="ready"&&remoteActivities.length===501);
  assert.deepEqual(await names.allTextContents(),["Alpine late activity"]);
  assert.equal(await retry.isVisible(),false);assert.match(await status.textContent(),/1 activity found/i);
  assert.deepEqual(await page.evaluate(()=>activityFeedFixture.calls.filter(x=>x.actor===activityFeedFixture.user).map(x=>x.offset)),[0,500,0,500]);
  await page.evaluate(()=>{activityFeedFixture.mode="overlap";return refreshRemote();});
  assert.equal(await page.evaluate(()=>remoteActivities.length),501);
  assert.deepEqual(await names.allTextContents(),["Alpine late activity"]);
  assert.match(await status.textContent(),/complete results unknown/);
  await page.evaluate(()=>{activityFeedFixture.mode="stall";activityFeedFixture.old=refreshRemote();});
  await page.waitForFunction(()=>activityFeedFixture.entered);
  await page.evaluate(async()=>{
   document.getElementById("joinedOnly").checked=true;
   await setSession({user:{id:activityFeedFixture.other,email:"b@example.invalid"},access_token:"fixture-b"});
   await refreshRemote();activityFeedFixture.release();await activityFeedFixture.old;
  });
  assert.equal(await page.evaluate(()=>activityFeedFixture.signal.aborted),true);
  assert.equal(await page.evaluate(()=>document.getElementById("joinedOnly").checked),false);
  assert.equal(await names.count(),0);
  assert.equal(await page.evaluate(()=>remoteActivities.length),0);
  assert.doesNotMatch(await status.textContent(),/unknown/);
  assert.deepEqual(errors,[]);
  console.log("Validated complete activity discovery filters, partial failure, late-page retry and retired account at "+viewport.width+" × "+viewport.height);
 }finally{await page.close();}
}
require("node:test")("Activity discovery recovery root candidate on desktop and mobile",async()=>{
 const browser=await chromium.launch();
 try{for(const viewport of [{width:1280,height:800},{width:390,height:844}])await checkActivityDiscoveryRecovery(browser,viewport);}
 finally{await browser.close();}
});

require('./profile-browser.cjs');
