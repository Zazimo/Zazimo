'use strict';

// Run after installing Playwright and Chromium. No live accounts or network endpoints.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const html = readFileSync(join(__dirname, '../index.html'), 'utf8');

async function checkNotificationCandidate(browser,viewport){
 const page=await browser.newPage({viewport,serviceWorkers:"block",reducedMotion:"reduce"});
 const errors=[];page.on("pageerror",error=>errors.push(error.message));
 try{
  await page.route("**/*",route=>route.request().url()==="https://app.invalid/"?route.fulfill({contentType:"text/html",body:html}):route.abort());
  await page.addInitScript(()=>{window.fetch=async()=>Response.json([]);});
  await page.goto("https://app.invalid/");
  await page.locator("#languageSelect").selectOption("de");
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
