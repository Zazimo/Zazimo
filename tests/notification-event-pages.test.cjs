const test=require("node:test");
const assert=require("node:assert/strict");
const vm=require("node:vm");
const html=require("node:fs").readFileSync(require.resolve("../index.html"),"utf8");
const block=(a,b)=>{
 const i=html.indexOf(a),j=html.indexOf(b,i);
 assert.ok(i>=0&&j>i);
 return html.slice(i,j);
};
const code=block("async function api(path","let profileRefreshFlight")+
 block("const notificationMessages=","notificationSettings.addEventListener")+
 block("let notificationRefreshGeneration=",'document.addEventListener("visibilitychange"')+
 block("function resetNotificationView","function syncNotifications");

class Element{
 constructor(){this.textContent="";this.style={};this.classList={add(){}};}
 get lastElementChild(){return this.children.at(-1)||null;}
 setAttribute(name,value){this[name]=value;}
 set textContent(value){this.value=value;this.children=[];}
 get textContent(){return this.value+this.children.map(n=>n.textContent).join("");}
 replaceChildren(...nodes){this.value="";this.children=nodes;}
 append(...nodes){this.children.push(...nodes);}
 contains(node){return this===node||this.children.some(child=>child.contains(node));}
}
const row=i=>({id:String(i).padStart(4,"0"),title:"Activity "+i,created_at:"2026-01-02T03:04:05.001+00:00",time_changed:true});
function inbox({total=101,quiet=false,disabled=false,range,fail=()=>false,pause,other=0,failMessages=()=>false}={}){
 const bell=new Element(),list=new Element();
 const nodes={notificationsList:list,notificationsOpen:bell,notificationsPanel:new Element()};
 const calls=[],session={user:{id:"A"}};
 let remaining=total;
 const context={
  API:"",session,avatarAccountEpoch:0,currentLanguage:"sk",blockedIds:[],remoteActivities:[],headers:()=>({}),
  navigator:{onLine:true},logoutInProgress:false,AbortController,setTimeout,clearTimeout,performance,
  document:{hidden:false,createElement:()=>new Element(),getElementById:id=>nodes[id]},
  syncNotificationPrefs:async()=>{},syncFriendReads:async()=>{},friendNotificationSeen:()=>({}),
  recentGroupNotifications:async()=>[],notificationPrefs:()=>({messages:!!other}),isNotificationQuiet:()=>quiet,
  localStorage:{getItem:key=>key==="zazimo.eventChanges.A"&&disabled?"false":null},
  fetch:async(path,options)=>{
   if(path.startsWith("/rest/v1/direct_messages?"))return {ok:!failMessages(),json:async()=>Array(other).fill({})};
   const url=new URL(path,"https://mock.invalid"),params=url.searchParams;
   calls.push({params,options,url});
   if(pause)await pause(params);
   if(fail())return {ok:false,status:503,json:async()=>({})};
   if(options.method==="PATCH"){
    remaining--;
    return {ok:true,json:async()=>null};
   }
   const after=params.get("or")?.match(/id\.lt\.(\d+)/);
   const count=after?Number(after[1])-1:remaining;
   const data=Array.from({length:Math.min(count,Number(params.get("limit")))},(_,i)=>row(count-i));
   const content=range===undefined?(data.length?"0-"+(data.length-1):"*")+"/"+count:range;
   return {ok:true,headers:{get:key=>key.toLowerCase()==="content-range"?content:null},json:async()=>data};
  }
 };
 vm.runInNewContext(code,context);
 return {list,bell,calls,session,context,load:context.refreshNotifications,reset:context.resetNotificationView,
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
 assert.equal(h.bell.textContent,"🔔 ?");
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

const uuid=n=>"aaaaaaaa-bbbb-4ccc-8ddd-"+String(n).padStart(12,"0");
const helpers=block("async function recentFriendEvents(","function friendNotificationSeen(")+
 block("async function upcomingNotificationEvents(","function groupNotificationIds(")+
 block("function validGroupNotificationId(","async function groupNotificationSettings(").split("async function groupNotificationMemberships(")[0]+
 block("function eventChangeTimestampKey(","function notificationChatSnapshot(")+block("function notificationChatSnapshot(","async function performNotificationRefresh(");
function readHelpers(blocked=[]){
 const context={blockedIds:blocked,api:()=>{throw Error("unexpected default path")},Date};
 vm.runInNewContext(helpers,context);return context;
}
test("friend activity lookup validates membership, batches bounded UUIDs and preserves global time order",async()=>{
 const context=readHelpers([uuid(2)]),user=uuid(1);
 const people=Array.from({length:105},(_,i)=>uuid(i+2));
 const calls=[],recent=new Date(Date.now()-10000).toISOString();
 const result=await context.recentFriendEvents(user,false,async path=>{
  const url=new URL(path,"https://fixture.invalid");
  if(url.pathname.endsWith("/friendships"))return people.map(recipient_id=>({requester_id:user,recipient_id,status:"accepted"}));
  const batch=url.searchParams.get("organizer_id").slice(4,-1).split(",");
  calls.push(batch);
  const number=calls.length;
  return [{id:uuid(900+number),organizer_id:batch[0],title:"Batch "+number,created_at:recent}];
 });
 assert.deepEqual(calls.map(x=>x.length),[50,50,4]);
 assert.ok(calls.every(x=>!x.includes(uuid(2))));
 assert.deepEqual(Array.from(result,x=>x.title),["Batch 3","Batch 2","Batch 1"]);
 await assert.rejects(()=>context.recentFriendEvents(user,false,async()=>[{requester_id:uuid(2),recipient_id:uuid(3),status:"accepted"}]),/Invalid friend/);
 await assert.rejects(()=>context.recentFriendEvents(user,false,async path=>path.includes("/friendships")?[{requester_id:user,recipient_id:uuid(3),status:"accepted"}]:[{id:uuid(911),organizer_id:uuid(8),title:"Wrong owner",created_at:recent}]),/Invalid related/);
});
test("joined reminder lookup rejects wrong participants and validates 24-hour bound",async()=>{
 const context=readHelpers(),user=uuid(1),event=uuid(20);
 await assert.rejects(()=>context.upcomingNotificationEvents(user,async()=>[{event_id:event,user_id:uuid(9)}]),/Invalid reminder/);
 await assert.rejects(()=>context.upcomingNotificationEvents(user,async path=>path.includes("/event_participants")?[{event_id:event,user_id:user}]:[{id:event,title:"Too late",starts_at:new Date(Date.now()+90000000).toISOString()}]),/Invalid related/);
 const result=await context.upcomingNotificationEvents(user,async path=>path.includes("/event_participants")?[{event_id:event,user_id:user}]:[{id:event,title:"Soon",starts_at:new Date(Date.now()+60000).toISOString()}]);
 assert.equal(result.length,1);assert.equal(result[0].title,"Soon");
});
test("activity-chat mute and announcement snapshot never treats unknown mute state as unmuted",()=>{
 const context=readHelpers(),user=uuid(1),event=uuid(2),other=uuid(3),pin=uuid(4);
 const rows=[{event_id:event,unread:"2"},{event_id:other,unread:5}],mutes=[{event_id:other,user_id:user,muted:true}];
 const pins=[{event_id:event,message_id:pin,event_chat_messages:{event_id:event,author_id:uuid(9)}}];
 let result=context.notificationChatSnapshot(user,rows,mutes,pins,[]);
 assert.equal(result.partial,false);assert.equal(result.eventUnread.length,1);assert.equal(result.eventUnread[0].unread,2);
 assert.equal(result.unreadAnnouncements.length,1);
 result=context.notificationChatSnapshot(user,rows,null,pins,[]);
 assert.equal(result.partial,true);assert.equal(result.eventUnread.length,0);assert.equal(result.unreadAnnouncements.length,0);
 result=context.notificationChatSnapshot(user,rows,mutes,pins,[{message_id:pin,user_id:uuid(99)}]);
 assert.equal(result.partial,true);assert.equal(result.eventUnread.length,1);assert.equal(result.unreadAnnouncements.length,0);
 result=context.notificationChatSnapshot(user,rows,mutes,[{event_id:event,message_id:pin,event_chat_messages:{event_id:other,author_id:uuid(9)}}],[]);
 assert.equal(result.partial,true);assert.equal(result.unreadAnnouncements.length,0);
});
