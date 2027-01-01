const test=require("node:test");
const assert=require("node:assert/strict");
const vm=require("node:vm");
const html=require("node:fs").readFileSync(require.resolve("../index.html"),"utf8");
const block=(a,b)=>{
 const i=html.indexOf(a),j=html.indexOf(b,i);
 assert.ok(i>=0&&j>i);
 return html.slice(i,j);
};
// Include the real logout and token refresh state used by api().
const code=block("let logoutInProgress=false","let profileRefreshFlight")+
 block("const notificationMessages=","notificationSettings.addEventListener")+
 block("let notificationRefreshGeneration=",'document.addEventListener("visibilitychange"')+
 block("function resetNotificationView","function syncNotifications");

class Element{
 constructor(){this.textContent="";this.style={};this.classList={add(){}};}
 scrollIntoView(){}
 get lastElementChild(){return this.children.at(-1)||null;}
 setAttribute(name,value){this[name]=value;}
 set textContent(value){this.value=value;this.children=[];}
 get textContent(){return this.value+this.children.map(n=>n.textContent).join("");}
 replaceChildren(...nodes){this.value="";this.children=nodes;}
 append(...nodes){this.children.push(...nodes);}
 contains(node){return this===node||this.children.some(child=>child.contains(node));}
}
const fixtureEvent="00000000-0000-4000-8000-000000000101",fixturePin="00000000-0000-4000-8000-000000000102",fixtureAuthor="00000000-0000-4000-8000-000000000103";
const fixturePinRow={event_id:fixtureEvent,message_id:fixturePin,event_chat_messages:{event_id:fixtureEvent,author_id:fixtureAuthor}};
const row=i=>({id:String(i).padStart(4,"0"),title:"Activity "+i,created_at:"2026-01-02T03:04:05.001+00:00",time_changed:true});
function inbox({total=101,quiet=false,disabled=false,range,fail=()=>false,pause,other=0,failMessages=()=>false,prefs={},failCategory=()=>false,reminders=false,clock=null,chatRows=[],pinRows=[],muteRows=[],readRows=[],eventLookup=null,pageTransform=null,patchReply=null,messageRows=null,requestRows=[],transferRows=[]}={}){
 const bell=new Element(),list=new Element();
 const nodes={notificationsList:list,notificationsOpen:bell,notificationsPanel:new Element()};
 const calls=[],actions=[],session={user:{id:"A"}};
 let remaining=total;
 const context={
  API:"",session,avatarAccountEpoch:0,currentLanguage:"sk",blockedIds:[],remoteActivities:[],headers:()=>({}),
  openEventChat:event=>actions.push(event.id),alert:message=>actions.push("alert:"+message),
  AbortController,performance:require("node:perf_hooks").performance,setTimeout:clock?.setTimeout||setTimeout,clearTimeout:clock?.clearTimeout||clearTimeout,
  navigator:{onLine:true},document:{hidden:false,createElement:()=>new Element(),getElementById:id=>nodes[id]},
  syncNotificationPrefs:async()=>{},syncFriendReads:async()=>{},friendNotificationSeen:()=>({}),
  recentGroupNotifications:async()=>{if(failCategory('groups'))throw Error('offline');return [];},
  recentFriendEvents:async(user,posts)=>{if(failCategory(posts?'friendPosts':'friendEvents'))throw Error('offline');return [];},
  upcomingNotificationEvents:async()=>{if(failCategory('reminders'))throw Error('offline');return [];},
  notificationPrefs:()=>({messages:!!other,...prefs}),isNotificationQuiet:()=>quiet,
  localStorage:{getItem:key=>key==="zazimo.eventChanges.A"&&disabled?"false":key==="zazimo.reminders.A"&&reminders?"true":null},
  fetch:async(path,options)=>{
   if(path.startsWith("/rest/v1/direct_messages?"))return {ok:!failMessages(),json:async()=>messageRows??Array.from({length:other},(_,i)=>({id:"00000000-0000-4000-8000-"+String(i).padStart(12,"0"),recipient_id:"A",read_at:null}))};
   if(path.startsWith("/rest/v1/friendships?"))return {ok:!failCategory("friends"),status:503,json:async()=>requestRows};
   const category=Object.entries({eventChat:"/rest/v1/rpc/event_chat_unread",mutes:"/rest/v1/event_chat_mutes",transfers:"/rest/v1/ownership_transfer_requests",pins:"/rest/v1/event_chat_pins",reads:"/rest/v1/event_announcement_reads"}).find(([,prefix])=>path.startsWith(prefix))?.[0];
   if(category){if(category==="reads"&&options.method==="POST"){actions.push("ack");return {ok:true,json:async()=>null};}return {ok:!failCategory(category),status:503,json:async()=>category==="eventChat"?chatRows:category==="pins"?pinRows:category==="mutes"?muteRows:category==="reads"?readRows:category==="transfers"?transferRows:[]};}
   if(path.startsWith("/rest/v1/events?")){actions.push("lookup");const rows=eventLookup?await eventLookup():null;return {ok:true,json:async()=>rows??[{id:fixtureEvent,title:"Activity",organizer_id:"owner"}]};}
   const url=new URL(path,"https://mock.invalid"),params=url.searchParams;
   calls.push({params,options,url});
   if(pause)await pause(params);
   if(fail())return {ok:false,status:503,json:async()=>({})};
   if(options.method==="PATCH"){
    remaining--;
    const receipt={id:params.get("id").slice(3),user_id:params.get("user_id").slice(3),read_at:JSON.parse(options.body).read_at};
    return {ok:true,json:async()=>patchReply?patchReply(receipt):[receipt]};
   }
   const after=params.get("or")?.match(/id\.lt\.(\d+)/);
   const count=after?Number(after[1])-1:remaining;
   const data=Array.from({length:Math.min(count,Number(params.get("limit")))},(_,i)=>row(count-i));
   const content=range===undefined?(data.length?"0-"+(data.length-1):"*")+"/"+count:range;
   return {ok:true,headers:{get:key=>key.toLowerCase()==="content-range"?content:null},json:async()=>pageTransform?pageTransform(data,params):data};
  }
 };
 vm.runInNewContext(code,context);
 return {list,bell,calls,actions,session,context,load:context.refreshNotifications,reset:context.resetNotificationView,
  entries:()=>list.children.at(-1).children[0].children,more:()=>list.children.at(-1).children.at(-1)};
}

test("101 changes contribute 101 to the total alongside other categories, with 100 rendered",async()=>{
 const h=inbox({other:2});await h.load();
 assert.equal(h.bell.textContent,"🔔 103");
 assert.equal(h.entries().length,100);
 assert.equal(h.calls.length,1);
 const {params,options}=h.calls[0];
 assert.equal(options.headers.Prefer,"count=exact");
 assert.equal(params.get("order"),"created_at.desc,id.desc");
 assert.equal(params.get("read_at"),"is.null");
 assert.equal(params.get("user_id"),"eq.A");
 assert.equal(params.get("limit"),"100");
 assert.equal(h.more().hidden,false);
 await h.more().onclick();
 assert.equal(h.entries().length,101);
 assert.equal(h.more().hidden,true);
 assert.equal(h.bell.textContent,"🔔 103");
 assert.equal(h.calls[1].params.get("or"),"(created_at.lt."+row(2).created_at+",and(created_at.eq."+row(2).created_at+",id.lt.0002))");
 assert.equal(new Set(h.entries().map(x=>x.textContent)).size,101);
});
test("zero, exactly one page, quiet hours and 999+ keep their meaning",async()=>{
 for(const [total,quiet,label] of [[0,false,"🔔"],[100,false,"🔔 100"],[105,true,"🔔"],[1098,false,"🔔 999+"]]){
  const h=inbox({total,quiet});await h.load();
  assert.equal(h.bell.textContent,label);
  assert.ok(h.bell["aria-label"].startsWith(total+" "));
  if(!total)assert.match(h.list.textContent,/Žiadne nové/);
  if(total===100)assert.equal(h.more().hidden,true);
 }
});
test("missing and inconsistent count headers give a lower bound for a full page",async()=>{
 for(const range of [null,"0-99/*","0-99/2","garbage","0-10/300"]){
  const h=inbox({range});await h.load();
  assert.equal(h.bell.textContent,"🔔 100+");
  assert.equal(h.entries().length,100);
  await h.more().onclick();
  assert.equal(h.entries().length,101);
 }
});
test("disabled activity updates issue no requests",async()=>{
 const h=inbox({disabled:true});await h.load();
 assert.equal(h.calls.length,0);assert.equal(h.bell.textContent,"🔔");
});
test("failed refresh does not claim an empty inbox and can recover",async()=>{
 let offline=true;
 const h=inbox({fail:()=>offline});await h.load();
 assert.equal(h.bell.textContent,"🔔 ?");
 assert.doesNotMatch(h.list.textContent,/Žiadne nové/);
 assert.match(h.more().textContent,/Skús znova/);
 offline=false;h.more().onclick();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.bell.textContent,"🔔 101");
});
test("a failed older page preserves rows and retries the same cursor",async()=>{
 let offline=false;
 const h=inbox({fail:()=>offline});await h.load();
 offline=true;await h.more().onclick();
 assert.equal(h.entries().length,100);assert.equal(h.more().disabled,false);
 offline=false;await h.more().onclick();
 assert.equal(h.calls[1].params.get("or"),h.calls[2].params.get("or"));
 assert.equal(h.entries().length,101);
});
test("a pending older page cannot cross account changes or run twice",async()=>{
 let release,paused=false;
 const pending=new Promise(resolve=>{release=resolve;});
 const h=inbox({pause:()=>paused?pending:undefined});
 await h.load();paused=true;
 const previous=h.entries(),more=h.more(),next=more.onclick();
 await more.onclick();assert.equal(h.calls.length,2);
 h.reset();h.session.user.id="B";
 h.list.textContent="New session";
 release();await next;
 assert.equal(h.list.textContent,"New session");
 assert.equal(previous.length,100);
});
test("reading a notice older than the first page refreshes its account's total exactly once",async()=>{
 const h=inbox();await h.load();await h.more().onclick();
 const mark=h.entries()[100].children[1];
 await Promise.all([mark.onclick(),mark.onclick()]);
 await new Promise(resolve=>setImmediate(resolve));
 const writes=h.calls.filter(c=>c.options.method==="PATCH");
 assert.equal(writes.length,1);
 assert.equal(writes[0].params.get("id"),"eq.0001");
 assert.equal(writes[0].params.get("read_at"),"is.null");
 assert.equal(writes[0].params.get("user_id"),"eq.A");
 assert.equal(h.bell.textContent,"🔔 100");
 assert.equal(h.more().hidden,true);
});
test("an unchanged poll keeps older notices without fetching their pages again",async()=>{
 const h=inbox({total:201});
 await h.load();await h.more().onclick();await h.more().onclick();
 const loaded=h.entries();
 assert.equal(loaded.length,201);
 await h.load();
 assert.equal(h.entries().length,201);
 assert.equal(h.entries()===loaded,true);
 assert.equal(h.calls.length,4);
 assert.equal(h.bell.textContent,"🔔 201");
});
test("a poll while loading older notices does not discard the click or duplicate rows",async()=>{
 let release;
 const pending=new Promise(resolve=>{release=resolve;});
 const h=inbox({pause:params=>params.has("or")?pending:undefined});
 await h.load();
 const next=h.more().onclick();
 await h.load();
 release();await next;
 assert.equal(h.entries().length,101);
 assert.equal(h.calls.length,3);
 assert.equal(h.more().hidden,true);
});
test("after a poll error keep visible rows, offer retry and replace their stale count",async()=>{
 let fail=false;
 const h=inbox({fail:()=>fail});
 await h.load();await h.more().onclick();
 fail=true;await h.load();
 assert.match(h.list.textContent,/Activity 1Označiť/);
 assert.match(h.list.textContent,/Skús znova/);
 assert.equal(h.bell.textContent,"🔔 ?");
 fail=false;await h.load();
 assert.equal(h.entries().length,101);
 assert.doesNotMatch(h.list.textContent,/Skús znova/);
 assert.equal(h.bell.textContent,"🔔 101");
});
test("an outage in a second category retains the current account's expanded list until retry",async()=>{
 let offline=false;
 const h=inbox({other:3,failMessages:()=>offline});
 await h.load();await h.more().onclick();
 const loaded=h.entries();
 offline=true;await h.load();
 assert.equal(h.entries()===loaded,true);
 assert.equal(h.bell.textContent,"🔔 101+");
 const retry=h.list.children[0];
 assert.match(retry.textContent,/Skús znova/);
 offline=false;retry.onclick();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.bell.textContent,"🔔 104");
 assert.equal(h.entries()===loaded,true);
});
test("an old account's expanded pages cannot return on a failed refresh for another session",async()=>{
 let offline=false;
 const h=inbox({fail:()=>offline});
 await h.load();await h.more().onclick();
 h.context.avatarAccountEpoch++;
 offline=true;await h.load();
 assert.doesNotMatch(h.list.textContent,/Activity/);
 assert.match(h.list.textContent,/Skús znova/);
});
test("turning off activity changes clears previously expanded pages",async()=>{
 const h=inbox();
 await h.load();await h.more().onclick();
 h.context.localStorage.getItem=k=>k==="zazimo.eventChanges.A"?"false":null;
 await h.load();
 assert.equal(h.calls.length,2);
 assert.doesNotMatch(h.list.textContent,/Activity/);
 assert.equal(h.bell.textContent,"🔔");
});

test("notification reads stop during GPS logout cleanup and can resume after a failed logout",async()=>{
 const h=inbox({total:1});
 vm.runInContext("logoutInProgress=true;logoutCleanupSession=session",h.context);
 await h.load();
 assert.equal(h.calls.length,0);
 vm.runInContext("logoutInProgress=false;logoutCleanupSession=null",h.context);
 await h.load();
 assert.equal(h.calls.length,1);
 assert.equal(h.bell.textContent,"🔔 1");
 assert.equal(h.entries().length,1);
});


test("unavailable optional notification categories mark the bell partial and retry without discarding known changes",async()=>{
 for(const category of ["eventChat","transfers","friendEvents","friendPosts","reminders","groups","pins","reads"]){
  let unavailable=true;
  const h=inbox({total:101,other:2,prefs:{chats:true,transfers:true,friendEvents:true,friendPosts:true},reminders:true,
   failCategory:name=>unavailable&&name===category});
  await h.load();
  assert.equal(h.bell.textContent,"🔔 103+",category);
  assert.match(h.bell["aria-label"],/^103\+ /,category);
  assert.equal(h.entries().length,100,category);
  await h.more().onclick();
  const expanded=h.entries(),retry=h.list.children.find(x=>x.textContent==="Skús znova");
  assert.ok(retry,category);
  unavailable=false;retry.onclick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.bell.textContent,"🔔 103",category);
  assert.equal(h.entries()===expanded,true,category);
  assert.equal(h.entries().length,101,category);
  assert.doesNotMatch(h.list.textContent,/Skús znova/,category);
 }
});
test("recipient category transport failures preserve independent counts and recover on retry",async()=>{
 const id=i=>"00000000-0000-4000-8000-"+String(i).padStart(12,"0");
 const pending=i=>({id:id(i),recipient_id:"A",status:"pending"});
 const message={id:id(101),recipient_id:"A",read_at:null};
 const categories=["messages","friends","transfers"];
 for(const failed of [["messages"],["friends"],["transfers"],categories]){
  let unavailable=new Set(failed);
  const h=inbox({total:0,disabled:true,prefs:{messages:true,friends:true,transfers:true},messageRows:[message],
   requestRows:[pending(201),pending(202)],transferRows:[pending(301),pending(302),pending(303)],
   failMessages:()=>unavailable.has("messages"),failCategory:category=>unavailable.has(category)});
  await h.load();
  const count=categories.reduce((n,category,i)=>n+(unavailable.has(category)?0:i+1),0);
  assert.equal(h.bell.textContent,"🔔 "+(count?count+"+":"?"),failed.join(","));
  assert.equal(h.bell["aria-label"],(count?count+"+":"?")+" Benachrichtigungen");
  for(const [category,label] of [["messages","Neprečítané správy: 1"],["friends","Nové žiadosti o priateľstvo: 2"],["transfers","Čakajúce žiadosti o prevod: 3"]]){
   assert.equal(h.list.children.some(row=>row.textContent===label),!unavailable.has(category),category);
  }
  const retry=h.list.children.find(row=>row.textContent==="Skús znova");
  assert.ok(retry);
  assert.doesNotMatch(h.list.textContent,/Žiadne nové/);
  unavailable.clear();retry.onclick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.bell.textContent,"🔔 6");
  assert.doesNotMatch(h.list.textContent,/Skús znova/);
 }
});

test("an unknown optional count is not presented as an empty inbox, including quiet hours",async()=>{
 for(const quiet of [false,true]){
  const h=inbox({total:0,quiet,prefs:{chats:true},failCategory:name=>name==="eventChat"});
  await h.load();
  assert.equal(h.bell.textContent,quiet?"🔔":"🔔 ?");
  assert.match(h.bell["aria-label"],/^\? /);
  assert.match(h.list.textContent,/Skús znova/);
  assert.doesNotMatch(h.list.textContent,/Žiadne nové/);
 }
});

function notificationClock(){
 const pending=new Map();let sequence=0;
 return {
  setTimeout(fn,ms){assert.equal(ms,20000);const id=++sequence;pending.set(id,fn);return id;},
  clearTimeout(id){pending.delete(id);},
  expire(){assert.equal(pending.size,1);[...pending.values()][0]();},
  size:()=>pending.size
 };
}
test("a stalled notification poll expires, preserves known pages, and ignores its late response",async()=>{
 const clock=notificationClock();let hold=false,release;
 const paused=new Promise(resolve=>{release=resolve;});
 const h=inbox({clock,pause:()=>hold?paused:undefined});
 await h.load();await h.more().onclick();const expanded=h.entries();
 hold=true;const stale=h.load();await new Promise(resolve=>setImmediate(resolve));
 const signal=h.calls.at(-1).options.signal;assert.equal(signal.aborted,false);
 clock.expire();await stale;
 assert.equal(signal.aborted,true);assert.equal(clock.size(),0);
 assert.equal(h.bell.textContent,"🔔 ?");assert.equal(h.entries(),expanded);
 assert.match(h.list.textContent,/Skús znova/);
 hold=false;await h.load();assert.equal(h.bell.textContent,"🔔 101");
 assert.equal(h.entries(),expanded);
 release();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.bell.textContent,"🔔 101");assert.equal(h.entries(),expanded);
 assert.equal(clock.size(),0);
});
test("a queued poll runs after the deadline and does not inherit the retired request",async()=>{
 const clock=notificationClock();let hold=true,release;
 const paused=new Promise(resolve=>{release=resolve;});
 const h=inbox({clock,pause:()=>hold?paused:undefined});
 const stalled=h.load();await new Promise(resolve=>setImmediate(resolve));await h.load();
 assert.equal(h.calls.length,1);const firstSignal=h.calls[0].options.signal;
 hold=false;clock.expire();await stalled;await new Promise(resolve=>setImmediate(resolve));
 assert.equal(firstSignal.aborted,true);assert.equal(h.calls.length,2);
 assert.notEqual(h.calls[1].options.signal,firstSignal);
 assert.equal(h.bell.textContent,"🔔 101");assert.equal(clock.size(),0);
 release();await new Promise(resolve=>setImmediate(resolve));assert.equal(h.calls.length,2);
});
test("account reset aborts the poll immediately, even when signing back in as the same member",async()=>{
 const clock=notificationClock();let hold=true,release;
 const paused=new Promise(resolve=>{release=resolve;});
 const h=inbox({clock,pause:()=>hold?paused:undefined});
 const old=h.load();await new Promise(resolve=>setImmediate(resolve));
 const signal=h.calls[0].options.signal;
 h.reset();h.context.avatarAccountEpoch++;
 hold=false;await h.load();await old;
 assert.equal(signal.aborted,true);assert.equal(h.bell.textContent,"🔔 101");
 const newer=h.entries();release();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.entries(),newer);assert.equal(clock.size(),0);
});

test("detached notification chat and announcement actions cannot read or acknowledge, even in the same account",async()=>{
 const h=inbox({total:0,prefs:{chats:true},chatRows:[{event_id:fixtureEvent,unread:2}],pinRows:[fixturePinRow]});
 await h.load();
 const chat=h.list.children[0],announcement=h.list.children[1],open=announcement.children[1],ack=announcement.children[2];
 await h.load();
 await Promise.all([chat.onclick(),open.onclick(),ack.onclick()]);
 assert.deepEqual(h.actions,[]);
 const fresh=h.list.children[0];await fresh.onclick();
 assert.deepEqual(h.actions,["lookup",fixtureEvent]);
});
test("notification lookup finishing after A-B-A account reset cannot open the old chat",async()=>{
 let release;
 const held=new Promise(resolve=>release=resolve);
 const h=inbox({total:0,prefs:{chats:true},chatRows:[{event_id:fixtureEvent,unread:1}],eventLookup:()=>held});
 await h.load();const chat=h.list.children[0],pending=chat.onclick();
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(h.actions,["lookup"]);
 h.reset();h.context.avatarAccountEpoch++;h.session.user.id="B";
 h.reset();h.context.avatarAccountEpoch++;h.session.user.id="A";
 release();await pending;
 assert.deepEqual(h.actions,["lookup"]);
 await h.load();await h.list.children[0].onclick();
 assert.deepEqual(h.actions,["lookup","lookup",fixtureEvent]);
});
test("notification actions cannot dispatch during logout cleanup",async()=>{
 const h=inbox({total:0,prefs:{chats:true},chatRows:[{event_id:fixtureEvent,unread:1}],pinRows:[fixturePinRow]});
 await h.load();const chat=h.list.children[0],ack=h.list.children[1].children[2];
 vm.runInContext("logoutInProgress=true;logoutCleanupSession=session",h.context);
 await chat.onclick();await ack.onclick();
 assert.deepEqual(h.actions,[]);
 vm.runInContext("logoutInProgress=false;logoutCleanupSession=null",h.context);
 await chat.onclick();assert.deepEqual(h.actions,["lookup",fixtureEvent]);
});

function settingsFixture({hold=null,patchReply=null,readReply=null,clock=null}={}){
 const settings=new Element(),body=new Element(),storage=new Map(),session={user:{id:"A"}},calls=[],handlers={},logout=new Element();
 settings.open=true;settings.addEventListener=(name,fn)=>handlers[name]=fn;
 logout.addEventListener=()=>{};
 const row={user_id:"A",messages:true,friends:true,chats:true,transfers:true,friend_events:false,friend_posts:false,reminders:false,event_changes:true,quiet_enabled:false,quiet_start:"22:00:00",quiet_end:"07:00:00",timezone:"UTC"};
 const ctx={session,avatarAccountEpoch:0,logoutInProgress:false,notificationSettings:settings,notificationSettingsBody:body,
  AbortController,performance:require("node:perf_hooks").performance,setTimeout:clock?.setTimeout||setTimeout,clearTimeout:clock?.clearTimeout||clearTimeout,
  notificationPrefs:user=>({messages:true,friends:true,chats:true,transfers:true,...JSON.parse(storage.get("zazimo.notifications."+user)||"{}")}),
  notificationQuietHours:user=>JSON.parse(storage.get("zazimo.quietHours."+user)||'{"enabled":false,"start":"22:00","end":"07:00"}'),
  localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)},
  notificationText:i=>String(i),refreshNotifications:()=>{},
  document:{createElement:()=>new Element(),createTextNode:value=>{const el=new Element();el.textContent=value;return el;},getElementById:()=>logout},
  api:async(path,options={},active)=>{if(active&&!active())throw Error("retired");calls.push({path,method:options.method||"GET",body:options.body});if(hold)await hold(path,options);if(path.includes("/notification_preferences")){if(options.method==="PATCH"){Object.assign(row,JSON.parse(options.body));return patchReply?patchReply({...row}):[{...row}];}return readReply?readReply({...row}):[{...row}];}if(path.includes("/community_members"))return [{group_id:"00000000-0000-4000-8000-000000000001",user_id:session.user.id}];if(path.includes("/community_groups"))return [{id:"00000000-0000-4000-8000-000000000001",name:"Group"}];return [];}
 };
 vm.runInNewContext(block("async function notificationRead","async function notificationEventLookup")+
  block("const notificationKeys=","function notificationQuietHours")+
  block('notificationSettings.addEventListener("toggle"',"async function recentFriendEvents")+
  block("function groupNotificationIds","async function recentGroupNotifications"),ctx);
 const open=()=>{settings.open=true;handlers.toggle();};
 const close=()=>{settings.open=false;handlers.toggle();};
 const checkbox=i=>body.children[i].children[0];
 return {ctx,settings,body,storage,calls,session,open,close,checkbox,row};
}
test("retired notification settings cannot update preferences or local group choices",async()=>{
 const h=settingsFixture();h.open();await new Promise(resolve=>setImmediate(resolve));
 const retired=h.checkbox(6),group=h.body.children.at(-1).children[0].children[0];
 h.close();h.open();await new Promise(resolve=>setImmediate(resolve));
 const before=h.calls.length;retired.checked=true;await retired.onchange();group.checked=true;group.onchange();
 assert.equal(h.calls.length,before);assert.equal(h.storage.get("zazimo.groupNotifications.A"),undefined);
 const fresh=h.checkbox(6);fresh.checked=true;await fresh.onchange();
 assert.equal(h.row.reminders,true);assert.equal(h.storage.get("zazimo.reminders.A"),"true");
 const current=h.checkbox(7);current.checked=false;await current.onchange();
 assert.equal(h.row.event_changes,false);assert.equal(h.storage.get("zazimo.eventChanges.A"),"false");
});
test("notification preference read retired during A-B-A never starts a patch",async()=>{
 let release;const held=new Promise(resolve=>release=resolve);
 const h=settingsFixture({hold:(path,opts)=>path.includes("/notification_preferences")&&!opts.method?held:undefined});
 h.open();const old=h.checkbox(0);old.checked=false;const pending=old.onchange();
 await new Promise(resolve=>setImmediate(resolve));
 h.close();h.ctx.avatarAccountEpoch++;h.session.user.id="B";
 h.ctx.avatarAccountEpoch++;h.session.user.id="A";h.open();
 release();await pending;
 assert.equal(h.calls.filter(c=>c.method==="PATCH").length,0);
 assert.equal(h.storage.get("zazimo.notifications.A"),undefined);
});
test("notification preference and group actions cannot dispatch during logout",async()=>{
 const h=settingsFixture();h.open();await new Promise(resolve=>setImmediate(resolve));
 const old=h.checkbox(0),group=h.body.children.at(-1).children[0].children[0],before=h.calls.length;
 h.ctx.logoutInProgress=true;old.checked=false;await old.onchange();group.checked=true;group.onchange();
 assert.equal(h.calls.length,before);assert.equal(h.storage.get("zazimo.groupNotifications.A"),undefined);
});

test("older notice read expires, retains the current cursor and can retry before a stale reply returns",async()=>{
 const clock=notificationClock();let hold=true,release;
 const held=new Promise(resolve=>{release=resolve;});
 const h=inbox({clock,pause:p=>hold&&p.has("or")?held:undefined});
 await h.load();
 const more=h.more(),stalled=more.onclick();
 await new Promise(resolve=>setImmediate(resolve));
 const signal=h.calls.at(-1).options.signal;assert.equal(signal.aborted,false);
 clock.expire();await stalled;
 assert.equal(signal.aborted,true);assert.equal(more.disabled,false);assert.equal(h.entries().length,100);
 hold=false;await more.onclick();assert.equal(h.entries().length,101);
 assert.equal(h.calls[1].params.get("or"),h.calls[2].params.get("or"));
 release();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.entries().length,101);assert.equal(clock.size(),0);
});
test("duplicate or malformed older pages never append or advance the cursor",async()=>{
 let malformed=true;
 const h=inbox({pageTransform:(rows,params)=>malformed&&params.has("or")?[...rows,row(5)]:rows});
 await h.load();await h.more().onclick();assert.equal(h.entries().length,100);
 malformed=false;await h.more().onclick();assert.equal(h.entries().length,101);
 assert.equal(h.calls[1].params.get("or"),h.calls[2].params.get("or"));
});
test("invalid first page is not rendered as an authoritative count",async()=>{
 for(const transform of [rows=>[...rows,rows[0]],rows=>[{...rows[0],created_at:"invalid"}],rows=>[{...rows[0],id:"bad,or"}]]){
  const h=inbox({pageTransform:transform});await h.load();
  assert.equal(h.bell.textContent,"🔔 ?");assert.match(h.list.textContent,/Skús znova/);
 }
});
test("notification chat lookup rejects foreign event and a stalled read can be retried",async()=>{
 const clock=notificationClock();let mode="foreign",release;
 const held=new Promise(resolve=>{release=resolve;});
 const h=inbox({clock,total:0,prefs:{chats:true},chatRows:[{event_id:fixtureEvent,unread:1}],
  eventLookup:async()=>mode==="foreign"?[{id:"other",title:"Other",organizer_id:"owner"}]:mode==="hold"?held:undefined});
 await h.load();const button=h.list.children[0];
 await button.onclick();assert.equal(h.actions.includes("other"),false);assert.equal(h.actions.includes(fixtureEvent),false);
 mode="hold";const stalled=button.onclick();await new Promise(resolve=>setImmediate(resolve));
 clock.expire();await stalled;assert.equal(button.disabled,false);
 mode="valid";await button.onclick();assert.equal(h.actions.filter(x=>x===fixtureEvent).length,1);
 release([{id:fixtureEvent,title:"Late",organizer_id:"owner"}]);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.actions.filter(x=>x===fixtureEvent).length,1);assert.equal(clock.size(),0);
});

test("notification settings reject a foreign or malformed preference row before any write",async()=>{
 for(const transform of [row=>[{...row,user_id:"B"}],row=>[{...row,quiet_start:"garbage"}],row=>[row,row]]){
  const h=settingsFixture({readReply:transform});h.open();await new Promise(resolve=>setImmediate(resolve));
  const cb=h.checkbox(6);cb.checked=true;await cb.onchange();
  assert.equal(h.calls.filter(c=>c.method==="PATCH").length,0);
  assert.equal(h.storage.get("zazimo.reminders.A"),undefined);
  assert.equal(cb.checked,false);
 }
});
test("lost settings PATCH receipt reconciles exact server preference without replay",async()=>{
 const h=settingsFixture({patchReply:()=>{throw Error("lost receipt");}});h.open();await new Promise(resolve=>setImmediate(resolve));
 const cb=h.checkbox(6);cb.checked=true;await cb.onchange();
 assert.equal(h.row.reminders,true);assert.equal(h.storage.get("zazimo.reminders.A"),"true");
 assert.equal(h.calls.filter(c=>c.method==="PATCH").length,1);assert.equal(cb.checked,true);
 assert.equal(h.calls.find(c=>c.method==="PATCH").body,JSON.stringify({reminders:true}));
});
test("a non-cooperative settings PATCH expires, reconciles and ignores its late result",async()=>{
 const clock=notificationClock();let release;const held=new Promise(resolve=>{release=resolve;});
 const h=settingsFixture({clock,patchReply:()=>held});h.open();await new Promise(resolve=>setImmediate(resolve));
 const cb=h.checkbox(6);cb.checked=true;const pending=cb.onchange();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.checkbox(0).disabled,true);assert.equal(h.row.reminders,true);
 clock.expire();await pending;
 assert.equal(h.checkbox(0).disabled,false);assert.equal(h.storage.get("zazimo.reminders.A"),"true");
 release([{...h.row,reminders:false}]);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.storage.get("zazimo.reminders.A"),"true");assert.equal(clock.size(),0);
 assert.equal(h.calls.filter(c=>c.method==="PATCH").length,1);
});
test("an older preference poll cannot overwrite the confirmed settings cache",async()=>{
 let hold=false,release;const held=new Promise(resolve=>{release=resolve;});
 const h=settingsFixture({readReply:row=>{if(hold){hold=false;return held;}return [row];}});
 h.open();await new Promise(resolve=>setImmediate(resolve));const previous={...h.row};
 hold=true;const poll=h.ctx.syncNotificationPrefs("A");
 await new Promise(resolve=>setImmediate(resolve));
 const cb=h.checkbox(6);cb.checked=true;await cb.onchange();
 assert.equal(h.storage.get("zazimo.reminders.A"),"true");
 release([previous]);await Promise.allSettled([poll]);
 assert.equal(h.storage.get("zazimo.reminders.A"),"true");
});

test("event-change pages enforce descending microseconds and cursor ordering",async()=>{
 const h=inbox({total:3,pageTransform:rows=>rows.map((r,i)=>({...r,id:String(i+1),created_at:"2026-01-02T03:04:05.00100"+(3-i)+"Z"}))});
 await h.load();assert.equal(h.bell.textContent,"🔔 3");
 for(const transform of [
  rows=>[rows[1],rows[0],...rows.slice(2)],
  rows=>rows.map((r,i)=>({...r,created_at:"2026-01-02T03:04:05.00100"+(i+1)+"Z"}))
 ]){
  const bad=inbox({total:3,pageTransform:transform});await bad.load();
  assert.equal(bad.bell.textContent,"🔔 ?");
 }
 let bad=true;
 const paged=inbox({pageTransform:(rows,params)=>bad&&params.has("or")?[{...rows[0],id:"9999"}]:rows});
 await paged.load();await paged.more().onclick();assert.equal(paged.entries().length,100);
 bad=false;await paged.more().onclick();assert.equal(paged.entries().length,101);
});
test("mark read uses an exact receipt and reconciles ambiguous responses without replay",async()=>{
 for(const patchReply of [null,r=>[{...r,user_id:"B"}],r=>[{...r,read_at:null}],r=>[],()=>{throw Error("lost receipt")} ]){
  const h=inbox({total:2,patchReply});await h.load();
  await h.entries()[0].children[1].onclick();await new Promise(resolve=>setImmediate(resolve));
  const writes=h.calls.filter(c=>c.options.method==="PATCH");
  assert.equal(writes.length,1);assert.equal(writes[0].options.headers.Prefer,"return=representation");
  assert.equal(writes[0].params.get("select"),"id,user_id,read_at");
  assert.equal(writes[0].options.cache,"no-store");assert.equal(writes[0].options.redirect,"error");
  assert.equal(h.bell.textContent,"🔔 1");
 }
});
test("detached mark-read button cannot dispatch",async()=>{
 const h=inbox({total:2});await h.load();const button=h.entries()[0].children[1];
 h.reset();await button.onclick();
 assert.equal(h.calls.filter(c=>c.options.method==="PATCH").length,0);
});

test("friend and group read acknowledgements validate exact owner/pairs and reconcile lost responses",async()=>{
 const source=block("function friendReadKey","function notificationQuietHours")+
  block("function eventChangeTimestampKey","function compareEventChangeKeys");
 const cached=Object.create(null),writes=[];
 let active=true;
 const user="owner",id="00000000-0000-4000-8000-000000000001",other="00000000-0000-4000-8000-000000000002";
 const row={user_id:user,kind:"event",item_id:id},stamp="2026-12-31T10:00:00.123456+00:00",receipt={...row,read_at:stamp};
 const env={avatarAccountEpoch:0,friendNotificationSeen:()=>({...cached}),localStorage:{setItem(key,value){writes.push([key,value]);Object.assign(cached,JSON.parse(value));}}};
 const app=vm.runInNewContext(source+"\n({validateFriendReadRows,mergeFriendReadRows,syncFriendReads,acknowledgeFriendReads})",env);
 assert.throws(()=>app.validateFriendReadRows([{...receipt,user_id:"other"}],user),/Invalid/);
 assert.throws(()=>app.validateFriendReadRows([receipt,receipt],user),/Invalid/);
 assert.throws(()=>app.validateFriendReadRows([{...receipt,read_at:"not a timestamp"}],user),/Invalid/);
 assert.throws(()=>app.validateFriendReadRows([{...receipt,item_id:"__proto__"}],user),/Invalid/);
 const calls=[];
 const within=async(check,task)=>task({},check);
 const request=async(path,options)=>{calls.push([path,options]);if(options.method==="POST")throw Error("lost receipt");return [receipt];};
 const result=await app.acknowledgeFriendReads(user,[row],()=>active,request,within);
 assert.equal(result.get("event:"+id),Date.parse(stamp));
 assert.equal(calls.length,2);
 assert.equal(calls[0][1].headers.Prefer,"resolution=ignore-duplicates,return=minimal");
 assert.match(calls[1][0],/kind=eq.event/);
 assert.equal(calls[1][1].strictJson,true);
 assert.equal(calls[1][1].redirect,"error");
 app.mergeFriendReadRows(user,result);
 assert.equal(writes.length,1);
 await assert.rejects(app.acknowledgeFriendReads(user,[row],()=>active,async(path,options)=>options.method==="POST"?null:[],within),/unconfirmed/);
 await assert.rejects(app.acknowledgeFriendReads(user,[row],()=>active,async(path,options)=>options.method==="POST"?null:[{...receipt,item_id:other}],within),/Invalid/);
 await assert.rejects(app.acknowledgeFriendReads(user,[row,row],()=>active,request,within),/Invalid/);
 await assert.rejects(app.acknowledgeFriendReads(user,[row],()=>active,async()=>{active=false;return null;},within),/retired/);
 assert.equal(writes.length,1);
 active=true;
 cached["event:"+id]=Date.parse(stamp)+1000;
 await app.syncFriendReads(user,async()=>[receipt],()=>active);
 assert.equal(cached["event:"+id],Date.parse(stamp)+1000);
 await assert.rejects(app.syncFriendReads(user,async()=>[{...receipt,user_id:"other"}],()=>active),/Invalid/);
 const before=writes.length;
 await app.syncFriendReads(user,async()=>{env.avatarAccountEpoch++;return [receipt];},()=>active);
 assert.equal(writes.length,before);
});


test("announcement acknowledgement checks the exact pair and reconciles ambiguous writes without automatic retry",async()=>{
 const source=block("async function acknowledgeNotificationAnnouncement(","async function notificationEventLookup(");
 const helper=vm.runInNewContext(source+"\nacknowledgeNotificationAnnouncement",{encodeURIComponent});
 const user="00000000-0000-4000-8000-000000000111",id="00000000-0000-4000-8000-000000000222",
  other="00000000-0000-4000-8000-000000000333",receipt={user_id:user,message_id:id};
 let active=true;
 const within=(current,task)=>task(new AbortController().signal,current);
 for(const mode of ["success","lost","empty","foreign","duplicate","malformed","retired"]){
  active=true;const calls=[];
  const request=async(path,options,valid)=>{
   assert.equal(valid(),true);calls.push({path,options});
   assert.equal(options.cache,"no-store");assert.equal(options.redirect,"error");
   if(options.method==="POST"){
    assert.deepEqual(JSON.parse(options.body),receipt);
    assert.equal(options.headers.Prefer,"resolution=ignore-duplicates,return=minimal");
    if(mode==="retired")active=false;
    if(mode==="lost")throw Error("lost reply");
    return null;
   }
   assert.equal(options.strictJson,true);
   assert.match(path,new RegExp("user_id=eq."+user+"&message_id=eq."+id));
   return mode==="empty"?[]:mode==="foreign"?[{...receipt,user_id:other}]:
    mode==="duplicate"?[receipt,receipt]:mode==="malformed"?null:[receipt];
  };
  const operation=helper(user,id,()=>active,request,within);
  if(mode==="success"||mode==="lost")assert.equal(await operation,true);
  else await assert.rejects(operation,/unconfirmed|Invalid|retired/);
  assert.equal(calls.filter(c=>c.options.method==="POST").length,1);
  assert.equal(calls.length,mode==="retired"?1:2);
 }
 let calls=0;
 await assert.rejects(helper(user,"bad",()=>true,async()=>{calls++;},within),/Invalid/);
 await assert.rejects(helper(user,id,()=>false,async()=>{calls++;},within),/Invalid/);
 assert.equal(calls,0);
});


test("group notification choices recover malformed storage and batch only current memberships",async()=>{
 const source=block("function groupNotificationIds(user)","let notificationRefreshGeneration");
 const timestamp=block("function eventChangeTimestampKey(","async function acknowledgeEventChange(");
 const storage=new Map(),ctx={localStorage:{getItem:key=>storage.get(key)},encodeURIComponent};
 const h=vm.runInNewContext(source+timestamp+"\n({groupNotificationIds,recentGroupNotifications})",ctx);
 const id=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0"),user=id(999),key="zazimo.groupNotifications."+user;
 for(const malformed of ["null","{}","123",'"garbage"',"["]){
  storage.set(key,malformed);
  assert.deepEqual(Array.from(h.groupNotificationIds(user)),[]);
  assert.equal((await h.recentGroupNotifications(user,async()=>{throw Error("unexpected request")})).length,0);
 }
 const groups=Array.from({length:51},(_,i)=>id(i+1));
 storage.set(key,JSON.stringify([...groups,groups[0],"bad",null,id(777)]));
 assert.equal(h.groupNotificationIds(user).length,52);
 const requests=[],stamp=new Date().toISOString();
 const request=async(path,options)=>{
  requests.push(path);assert.equal(options.strictJson,true);
  if(path.includes("community_members")){assert.match(path,/select=group_id,user_id&/);assert.match(path,/&limit=1000$/);return groups.map(group_id=>({group_id,user_id:user}));}
  const query=new URL("https://example.test"+path);
  const selected=query.searchParams.get("group_id").slice(4,-1).split(",");
  assert.ok(selected.length<=50);assert.ok(!selected.includes(id(777)));
  return selected.map((group_id)=>({id:group_id,group_id,author_id:id(998),created_at:stamp}));
 };
 const result=await h.recentGroupNotifications(user,request);
 assert.equal(requests.length,3);assert.equal(result.length,50);
 assert.equal(result[0].id,id(51));assert.equal(result[49].id,id(2));
 await assert.rejects(h.recentGroupNotifications(user,async(path)=>path.includes("community_members")?[{group_id:groups[0],user_id:user}]:[{id:id(101),group_id:id(777),author_id:id(998),created_at:stamp}]),/Invalid group notification/);
 await assert.rejects(h.recentGroupNotifications(user,async()=>[null]),/Invalid group notification memberships/);
 for(const invalid of [[{group_id:groups[0]}],[{group_id:groups[0],user_id:id(998)}],Array.from({length:1000},(_,i)=>({group_id:id(i+1),user_id:user}))]){
  let calls=0;await assert.rejects(h.recentGroupNotifications(user,async()=>{calls++;return invalid;}),/Invalid group notification memberships/);assert.equal(calls,1);
 }
});


test("friend activity and reminder notifications batch only verified relationships, with deterministic global limits",async()=>{
 const source=block("async function recentFriendEvents(","function friendNotificationSeen(user)")+
  block("async function upcomingNotificationEvents(","function groupNotificationIds(user)")+
  block("function validGroupNotificationId(","async function groupNotificationMemberships(")+
  block("function eventChangeTimestampKey(","async function acknowledgeEventChange(");
 const id=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0"),user=id(999);
 const blockedIds=[id(51)],ctx={blockedIds,encodeURIComponent};
 const h=vm.runInNewContext(source+"\n({recentFriendEvents,upcomingNotificationEvents})",ctx);
 const friends=Array.from({length:52},(_,i)=>id(i+1));
 const friendships=friends.map(recipient_id=>({requester_id:user,recipient_id,status:"accepted"}));
 const calls=[],stamp=new Date().toISOString();
 const request=async(path,options)=>{
  calls.push(path);assert.equal(options.strictJson,true);
  if(path.includes("/friendships?")){assert.match(path,/&limit=1000$/);return [...friendships,{requester_id:friends[0],recipient_id:user,status:"accepted"}];}
  const query=new URL("https://example.test"+path),posts=query.pathname.endsWith("community_posts"),owner=posts?"author_id":"organizer_id";
  const selected=query.searchParams.get(owner).slice(4,-1).split(",");
  assert.ok(selected.length<=50);assert.ok(!selected.includes(id(51)));
  assert.equal(query.searchParams.get("order"),"created_at.desc,id.desc");
  return selected.map(friend=>({id:friend,[owner]:friend,created_at:stamp,title:"Fixture"}));
 };
 for(const posts of [false,true]){
  calls.length=0;const rows=await h.recentFriendEvents(user,posts,request);
  assert.equal(calls.length,3);assert.equal(rows.length,50);assert.equal(rows[0].id,id(52));assert.equal(rows[49].id,id(2));
 }
 for(const bad of [null,[{requester_id:id(777),recipient_id:id(778),status:"accepted"}],[{...friendships[0],status:"pending"}]]){
  let count=0;await assert.rejects(h.recentFriendEvents(user,false,async()=>{count++;return bad;}),/Invalid friend/);assert.equal(count,1);
 }
 for(const bad of [null,[{id:id(1),organizer_id:id(777),title:"Foreign",created_at:stamp}],
  [{id:id(1),organizer_id:id(1),title:"Old",created_at:"2000-01-01T00:00:00Z"}],
  [{id:id(1),organizer_id:id(1),title:null,created_at:stamp}]]){
  await assert.rejects(h.recentFriendEvents(user,false,async path=>path.includes("/friendships?")?[friendships[0]]:bad),/Invalid related/);
 }
 const members=Array.from({length:101},(_,i)=>({event_id:id(i+1),user_id:user})),starts=new Date(Date.now()+3600000).toISOString();
 calls.length=0;
 const reminderRequest=async(path,options)=>{
  calls.push(path);assert.equal(options.strictJson,true);
  if(path.includes("/event_participants?")){assert.match(path,/&limit=1000$/);return [...members,members[0]];}
  const query=new URL("https://example.test"+path),selected=query.searchParams.get("id").slice(4,-1).split(",");
  assert.ok(selected.length<=50);assert.equal(query.searchParams.get("order"),"starts_at.asc,id.asc");
  assert.equal(query.searchParams.getAll("starts_at").length,2);
  return selected.map(event=>({id:event,title:"Reminder",starts_at:starts}));
 };
 const upcoming=await h.upcomingNotificationEvents(user,reminderRequest);
 assert.equal(calls.length,4);assert.equal(upcoming.length,100);assert.equal(upcoming[0].id,id(1));assert.equal(upcoming[99].id,id(100));
 await assert.rejects(h.upcomingNotificationEvents(user,async()=>[{...members[0],user_id:id(998)}]),/Invalid reminder/);
 for(const [operation,rows,error] of [[h.upcomingNotificationEvents,Array(1000).fill(members[0]),/Invalid reminder/],[(u,r)=>h.recentFriendEvents(u,false,r),Array(1000).fill(friendships[0]),/Invalid friend/]]){
  let reads=0;await assert.rejects(operation(user,async()=>{reads++;return rows;}),error);assert.equal(reads,1);
 }
 for(const bad of [[{id:id(777),title:"Foreign",starts_at:starts}],[{id:id(1),title:"Expired",starts_at:"2000-01-01T00:00:00Z"}],[{id:id(1),title:"Far future",starts_at:"2099-01-01T00:00:00Z"}]]){
  await assert.rejects(h.upcomingNotificationEvents(user,async path=>path.includes("/event_participants?")?[members[0]]:bad),/Invalid related/);
 }
 const duplicate={id:id(1),organizer_id:id(1),title:"Duplicate",created_at:stamp};
 await assert.rejects(h.recentFriendEvents(user,false,async path=>path.includes("/friendships?")?[friendships[0]]:[duplicate,duplicate]),/Invalid related/);
 const lateBlocked=await h.recentFriendEvents(user,false,async path=>{
  if(path.includes("/friendships?"))return [friendships[0]];
  blockedIds.push(id(1));return [duplicate];
 });
 assert.equal(lateBlocked.length,0);
});

test("chat notification snapshots validate counts, exact pin context and complete own mute/receipt state",async()=>{
 const good={event_id:fixtureEvent,unread:2};
 const read={user_id:"A",message_id:fixturePin};
 const mute={user_id:"A",event_id:fixtureEvent,muted:true};
 const h=inbox({total:0,prefs:{chats:true},chatRows:[good],pinRows:[fixturePinRow]});
 await h.load();assert.equal(h.bell.textContent,"🔔 3");
 const snap=h.context.notificationChatSnapshot;
 const check=(events,mutes,pins,reads)=>snap("A",events,mutes,pins,reads);
 assert.equal(check([{...good,unread:"2"}],[],[],[]).eventUnread[0].unread,2);
 for(const bad of [null,0,-1,1.5,"2.0","",false,"9007199254740992",{},Infinity]){
  const result=check([{...good,unread:bad}],[],[],[]);
  assert.equal(result.partial,true);assert.equal(result.eventUnread.length,0);
 }
 for(const rows of [[good,good],[{...good,event_id:"foreign/invalid"}]]){
  assert.equal(check(rows,[],[],[]).partial,true);
 }
 for(const bad of [null,[{...mute,user_id:"B"}],[{...mute,muted:false}],[mute,mute]]){
  const result=check([good],bad,[fixturePinRow],[]);
  assert.equal(result.partial,true);assert.equal(result.eventUnread.length,0);assert.equal(result.unreadAnnouncements.length,0);
 }
 const muted=check([good],[mute],[fixturePinRow],[]);
 assert.equal(muted.partial,false);assert.equal(muted.eventUnread.length,0);assert.equal(muted.unreadAnnouncements.length,0);
 for(const bad of [[{...fixturePinRow,event_chat_messages:{event_id:fixturePin,author_id:fixtureAuthor}}],[{...fixturePinRow,event_chat_messages:null}],[fixturePinRow,fixturePinRow]]){
  const result=check([good],[],bad,[]);
  assert.equal(result.partial,true);assert.equal(result.eventUnread.length,1);assert.equal(result.unreadAnnouncements.length,0);
 }
 for(const bad of [null,[{...read,user_id:"B"}],[read,read]]){
  const result=check([good],[],[fixturePinRow],bad);
  assert.equal(result.partial,true);assert.equal(result.eventUnread.length,1);assert.equal(result.unreadAnnouncements.length,0);
 }
 assert.equal(check([good],[],[fixturePinRow],[read]).unreadAnnouncements.length,0);
 const long=Array.from({length:1000},(_,i)=>({event_id:"00000000-0000-4000-8000-"+String(i).padStart(12,"0"),user_id:"A",muted:true}));
 assert.equal(check([good],long,[fixturePinRow],[]).partial,true);
 assert.equal(check([good],long,[fixturePinRow],[]).eventUnread.length,0);
 const malformed=inbox({total:1,prefs:{chats:true},chatRows:[{...good,unread:"oops"}]});
 await malformed.load();assert.equal(malformed.bell.textContent,"🔔 1+");assert.doesNotMatch(malformed.list.textContent,/NaN|oops/);
 const foreign=inbox({total:1,prefs:{chats:true},chatRows:[good],pinRows:[fixturePinRow],muteRows:[{...mute,user_id:"B"}]});
 await foreign.load();assert.equal(foreign.bell.textContent,"🔔 1+");
});

test("notification recipient snapshots reject foreign, duplicate, non-pending and already-read rows; capped snapshots are lower bounds",async()=>{
 const good={id:fixtureEvent,recipient_id:"A",read_at:null};
 const pending={id:fixturePin,recipient_id:"A",status:"pending"};
 const h=inbox({total:1,prefs:{messages:true,friends:true,transfers:true},messageRows:[good],requestRows:[pending],transferRows:[pending]});
 await h.load();assert.equal(h.bell.textContent,"🔔 4");
 const snap=h.context.notificationRecipientSnapshot;
 for(const rows of [null,{},[good,good],[{...good,recipient_id:"B"}],[{...good,read_at:"2026-01-01"}],[{...good,id:"bad"}],[{...good,read_at:undefined}]]){
  const result=snap("A",rows,"messages");assert.equal(result.partial,true);assert.equal(result.rows.length,0);
 }
 for(const rows of [[{...pending,status:"accepted"}],[{...pending,recipient_id:"B"}],[pending,pending]]){
  const result=snap("A",rows,"pending");assert.equal(result.partial,true);assert.equal(result.rows.length,0);
 }
 const full=Array.from({length:1000},(_,i)=>({...pending,id:"00000000-0000-4000-8000-"+String(i).padStart(12,"0")}));
 assert.equal(snap("A",full,"pending").partial,true);assert.equal(snap("A",full,"pending").rows.length,1000);
 assert.equal(snap("A",[...full,pending],"pending").rows.length,0);
 const partial=inbox({total:1,prefs:{messages:true,friends:true,transfers:true},messageRows:[{...good,recipient_id:"B"}],requestRows:[pending],transferRows:[{...pending,status:"accepted"}]});
 await partial.load();assert.equal(partial.bell.textContent,"🔔 2+");
 const cap=inbox({total:0,prefs:{transfers:true},transferRows:full});
 await cap.load();assert.equal(cap.bell.textContent,"🔔 999+");assert.match(cap.bell["aria-label"],/^1000\+ /);
});
test("notification cache recovery accepts only known boolean settings and valid quiet-hour clocks",()=>{
 const storage=new Map(),user="A",key="zazimo.notifications."+user,qkey="zazimo.quietHours."+user;
 const ctx={localStorage:{getItem:k=>storage.get(k)??null}};
 const h=vm.runInNewContext(block("function notificationQuietHours(user)","const notificationSettings=")+"\n({notificationPrefs,notificationQuietHours,isNotificationQuiet})",ctx);
 for(const bad of ["null","[]","false","{","42"]){
  storage.set(key,bad);storage.set(qkey,bad);
  assert.equal(h.notificationPrefs(user).messages,true);assert.equal(h.notificationPrefs(user).friendEvents,false);
  assert.equal(h.notificationQuietHours(user).enabled,false);assert.equal(h.isNotificationQuiet(user),false);
 }
 storage.set(key,JSON.stringify({messages:false,friends:"false",chats:0,friendEvents:true,unknown:true}));
 const prefs=h.notificationPrefs(user);assert.equal(prefs.messages,false);assert.equal(prefs.friends,true);assert.equal(prefs.chats,true);assert.equal(prefs.friendEvents,true);assert.equal(prefs.unknown,undefined);
 for(const bad of [{enabled:"false",start:"22:00",end:"07:00"},{enabled:true,start:"99:00",end:"07:00"},{enabled:true,start:"22:00",end:null}]){
  storage.set(qkey,JSON.stringify(bad));assert.equal(h.notificationQuietHours(user).enabled,false);
 }
 storage.set(qkey,JSON.stringify({enabled:true,start:"12:30",end:"12:30"}));assert.equal(h.notificationQuietHours(user).enabled,true);assert.equal(h.isNotificationQuiet(user),false);
});
