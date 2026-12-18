const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const source=fs.readFileSync(path.join(__dirname,"..","index.html"),"utf8");
const authSource=fs.readFileSync(path.join(__dirname,"..","auth-security.js"),"utf8");

function harness(respond,search="?event=fixture-2",attendance=async()=>{}){
 const begin=source.indexOf('const eventListColumns=');
 const end=source.indexOf('const avatarSignedCache=',begin);
 assert.ok(begin>=0&&end>begin);
 const fields={};
 const element=()=>Object.assign(new EventTarget(),{value:"",open:false,hidden:true,textContent:"",classList:{add(){},toggle(){}},
  append(){},reportValidity:()=>true,close(){this.open=false;},focus(){this.focused=true;},removeAttribute(){},replaceChildren(){this.textContent="";}});
 const el=id=>fields[id]??=element();
 const location=new URL("https://example.invalid/app/"+search);
 const history={state:{keep:true},replaceState(state,_,path){this.state=state;location.href=new URL(path,location).href;}};
 const calls=[],shown=[],account={user:{id:"recipient",email:"recipient@example.invalid",factors:[]},access_token:"dummy",refresh_token:"dummy-refresh"};
 const authOrigin="https://auth.example.invalid";
 const authRequests=[];
 const noop=()=>{};
 const context={
  document:Object.assign(new EventTarget(),{getElementById:el,createElement:element,querySelectorAll:()=>[]}),
  addEventListener:noop,Event,AbortSignal,URLSearchParams,URL,location,history,navigator:{onLine:true},
  API:authOrigin,logoutInProgress:false,retryRefreshAt:0,headers:token=>token?{Authorization:"Bearer "+token}:{},
  fetch:async(url,options)=>{
   const route=url.slice(authOrigin.length);
   authRequests.push([options.method,url,options.headers.Authorization]);
   if(route==="/auth/v1/token?grant_type=password"&&options.method==="POST"){
    calls.push(route);
    return {ok:true,status:200,json:async()=>({...account,user:{id:account.user.id}})};
   }
   if(route==="/auth/v1/user"&&options.method==="GET"&&options.headers.Authorization==="Bearer "+account.access_token){
    return {ok:true,status:200,json:async()=>account.user};
   }
   throw Error("Unexpected synthetic request");
  },
  currentLanguage:"en",session:null,remoteActivities:[],participants:[],participantRefreshGeneration:0,
  feedCalls:[],rendered:[],refreshProfiles:noop,
  fetchAllRestRows:async path=>{context.feedCalls.push(path);return [];},
  render:()=>{context.rendered.push(context.remoteActivities.map(row=>row.id));},
  commentLoadGeneration:0,currentEventId:null,avatarAccountEpoch:0,memberWarningsRequest:0,receivedLikesRequest:0,
  historyPanel:{},unreadRefreshTimer:null,localStorage:{getItem:()=>null,setItem:noop,removeItem:noop},
  AbortController,setTimeout,clearTimeout,setInterval:()=>1,clearInterval:noop,authText:key=>key,refreshSocialFeed:noop,detachDevicePush:noop,
  resetMemberDirectory:noop,resetNotificationView:noop,invalidateMessageLocation:noop,resetEventComment:noop,closeDiscussion:noop,
  resetAccountMap:noop,resetHistoryPrivacy:noop,closeChatLocations:noop,syncNotifications:noop,
  syncUserState:noop,syncMessageCount:noop,
  stopMessageRefresh:noop,refreshUnreadBadge:noop,refreshParticipants:attendance,showAuth(){el("authPanel").hidden=false;},
  api:async(p,opts,active)=>{
   if(p.startsWith("/rest/v1/events?")){calls.push(p);return respond(p,active);}
   return [];
  },
  showDetails(row){
   shown.push(row);el("eventDialog").open=true;
   context.currentEventId=row.id;el("detailTitle").textContent=row.name;
  }
 };
 const categoryStart=source.indexOf("function normalizeActivityCategory("),categoryEnd=source.indexOf("function loadActivities(",categoryStart);
 assert.ok(categoryStart>=0&&categoryEnd>categoryStart);
 const sessionStart=source.indexOf("async function setSession("),sessionEnd=source.indexOf("const sampleActivities=",sessionStart);
 assert.ok(sessionStart>=0&&sessionEnd>sessionStart);
 vm.runInNewContext(source.slice(categoryStart,categoryEnd)+"\n"+source.slice(begin,end)+"\n"+source.slice(sessionStart,sessionEnd),context);
 vm.runInContext(authSource,context,{filename:"auth-security.js"});
 async function login(){
  el("email").value=account.user.email;
  el("password").value="synthetic-login";
  const submit=new Event("submit",{cancelable:true});
  el("authForm").onsubmit(submit);
  assert.ok(submit.defaultPrevented);
  await tick();
  assert.deepEqual(authRequests,[
   ["POST",authOrigin+"/auth/v1/token?grant_type=password",undefined],
   ["GET",authOrigin+"/auth/v1/user","Bearer "+account.access_token]
  ]);
  assert.deepEqual(context.session?.user,account.user);
  assert.equal(context.session?.access_token,account.access_token);
 }
 return {...context,context,el,account,calls,shown,login,notice:el("linkedActivityStatus"),action:el("linkedActivityAction"),
  status:el("authStatus"),dialog:el("eventDialog"),close(){el("eventDialog").close();context.closeLinkedActivity();}};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test("fresh sign-in opens the exact shared activity without a poll",async()=>{
 const h=harness(async()=>[{id:"fixture-2",title:"Synthetic invite",capacity:4}]);
 await h.resolveLinkedActivity();
 assert.equal(h.calls.length,0);
 await h.login();
 assert.equal(h.status.textContent,"");
 assert.match(h.calls[1],/\/rest\/v1\/events\?select=.*&id=eq\.fixture-2&limit=1$/);
 await new Promise(setImmediate);
 assert.deepEqual(h.shown.map(row=>[row.id,row.name]),[["fixture-2","Synthetic invite"]]);
 await h.resolveLinkedActivity();
 assert.equal(h.calls.length,2);
});

test("invisible activity and another event never substitute for the requested one",async()=>{
 for(const rows of [[],[{id:"fixture-3",title:"Other event"}]]){
  const h=harness(async()=>rows);
  await h.setSession(h.account);
  await tick();
  assert.equal(h.shown.length,0);
  assert.equal(h.notice.hidden,false);
  assert.equal(h.notice.textContent,"This activity is unavailable.");
 }
});

test("sign-in without an invite does not fetch a linked activity",async()=>{
 const h=harness(async()=>[],"");
 await h.login();
 assert.equal(h.calls.length,1);
});

test("account change drops a late response from the old session",async()=>{
 let finish;
 let count=0;
 const h=harness(()=>++count===1?new Promise(resolve=>{finish=resolve;}):[]);
 await h.setSession(h.account);
 const pending=tick();
 await h.setSession(null);
 await h.setSession(h.account);
 finish([{id:"fixture-2",title:"Old session result"}]);
 await pending;
 assert.equal(h.shown.length,0);
 assert.equal(h.notice.textContent,"This activity is unavailable.");
});

test("changed link drops an old response and transient failures can retry",async()=>{
 let finish,calls=0;
 const h=harness(()=>{if(++calls===1)return new Promise(resolve=>{finish=resolve;});if(calls===2)throw Error("temporary");return [{id:"fixture-3",title:"New link"}];});
 await h.setSession(h.account);
 const pending=tick();
 h.location.search="?event=fixture-3";
 finish([{id:"fixture-2",title:"Old link"}]);
 await pending;
 assert.equal(h.shown.length,0);
 await h.resolveLinkedActivity();
 assert.match(h.notice.textContent,/Could not load/);
 await h.action.onclick();
 assert.deepEqual(h.shown.map(row=>row.id),["fixture-3"]);
});

test("a guest cannot open cached data, keeps the invitation and sees it once after login",async()=>{
 const row={id:"fixture-2",title:"Signed in"};
 const h=harness(async()=>[row],"?keep=yes&event=fixture-2#details");
 const preview={id:row.id,name:"Guest preview"};
 h.openGuestLinkedActivity([preview]);
 assert.equal(h.dialog.open,false);
 assert.equal(h.action.hidden,false);
 assert.equal(h.shown.length,0);
 assert.equal(h.location.searchParams.get("event"),row.id);
 h.openGuestLinkedActivity([preview]);
 assert.equal(h.dialog.open,false);
 h.action.onclick();
 assert.equal(h.el("email").focused,true);
 await h.login();await tick();
 assert.deepEqual(h.shown.map(item=>item.name),["Signed in"]);
 h.close();
 assert.equal(h.location.search,"?keep=yes");
 assert.equal(h.location.hash,"#details");
 assert.equal(h.history.state.keep,true);
 await h.resolveLinkedActivity();
 assert.equal(h.calls.length,2);
});
test("no public match offers sign-in without revealing the event or running an anonymous query",async()=>{
 const h=harness(async()=>[]);
 h.openGuestLinkedActivity([]);
 assert.equal(h.action.textContent,"Sign in");assert.equal(h.calls.length,0);
 h.action.onclick();await h.login();await tick();
 assert.equal(h.notice.textContent,"This activity is unavailable.");
 assert.equal(h.action.textContent,"Try again");
});
test("manual retry after an offline login uses the latest account and a single request",async()=>{
 const h=harness(async()=>[{id:"fixture-2",title:"Online"}]);
 h.navigator.onLine=false;
 await h.login();
 assert.equal(h.action.hidden,false);
 assert.equal(h.calls.length,1);
 h.navigator.onLine=true;
 const retry=h.action.onclick();
 await h.resolveLinkedActivity();await retry;
 assert.equal(h.shown.length,1);assert.equal(h.calls.length,2);
});
test("closing the password reset dialog is required before opening an invite",async()=>{
 const h=harness(async()=>[{id:"fixture-2",title:"Online"}]);
 h.el("resetDialog").open=true;
 await h.setSession(h.account);
 assert.equal(h.calls.length,0);
 h.el("resetDialog").open=false;
 await h.resolveLinkedActivity();
 assert.equal(h.shown.length,1);
});
test("a stale account guard prevents sending a delayed fetch and stale dialog close cannot remove a new link",async()=>{
 let guard;
 const h=harness(async(_,current)=>{guard=current;return [{id:"fixture-2",title:"First"}];});
 await h.setSession(h.account);await tick();
 assert.equal(h.dialog.open,true);
 const old=guard;
 await h.setSession(null);
 assert.equal(old(),false);
 assert.equal(h.dialog.open,false);
 assert.equal(h.el("detailTitle").textContent,"");
 h.location.search="?event=fixture-3";
 h.closeLinkedActivity();
 assert.equal(h.location.search,"?event=fixture-3");
});
test("the invite lookup starts before attendance and cannot show details after switching accounts",async()=>{
 let release;
 const wait=new Promise(resolve=>release=resolve);
 const h=harness(async()=>[{id:"fixture-2",title:"Old account"}],"?event=fixture-2",()=>wait);
 const starting=h.setSession(h.account);
 assert.equal(h.calls.length,1);
 await tick();
 assert.equal(h.shown.length,0);
 await h.setSession(null);release();
 await starting;await tick();
 assert.equal(h.shown.length,0);
});
test("malformed links and unrelated responses cannot open any event",async()=>{
 const h=harness(async()=>[{id:"fixture-2",title:"Other"}],"?event=a%26limit%3D2");
 await h.setSession(h.account);await tick();
 assert.equal(h.calls.length,0);assert.equal(h.shown.length,0);
 assert.equal(h.notice.textContent,"This activity is unavailable.");
});

 test("a stalled linked lookup times out, can retry and ignores its late response",async()=>{
 let finish,expire,guard,calls=0;
 const h=harness((_,active)=>{if(++calls===1){guard=active;return new Promise(resolve=>{finish=resolve;});}return [{id:"fixture-2",title:"Retry"}];});
 h.context.setTimeout=callback=>{expire=callback;return 1;};h.context.clearTimeout=()=>{};
 await h.setSession(h.account);await tick();assert.equal(h.shown.length,0);
 expire();await tick();assert.equal(guard(),false);assert.match(h.notice.textContent,/Could not load/);
 await h.action.onclick();finish([{id:"fixture-2",title:"Old response"}]);await tick();
 assert.deepEqual(h.shown.map(row=>row.name),["Retry"]);
 });
 test("closing a resolved mixed-case link preserves unrelated URL parameters",async()=>{
 const h=harness(async()=>[{id:"fixture-2",title:"Activity"}],"?keep=yes&event=FIXTURE-2#details");
 await h.setSession(h.account);await tick();assert.equal(h.shown.length,1);h.close();
 assert.equal(h.location.search,"?keep=yes");assert.equal(h.location.hash,"#details");
 });

test("initial guest load and reconnect do not query private lists or consume the invite",async()=>{
 const h=harness(async()=>{throw Error("unexpected lookup");},"?x=1&event=fixture-2#details");
 h.context.remoteActivities=[{id:"fixture-2",name:"Previous session"}];
 h.context.participants=[{event_id:"fixture-2"}];
 await h.refreshRemote();
 await h.refreshRemote();
 assert.equal(h.feedCalls.length,0);
 assert.equal(h.calls.length,0);
 assert.equal(h.context.remoteActivities.length,0);
 assert.equal(h.context.participants.length,0);
 assert.equal(h.dialog.open,false);
 assert.equal(h.action.textContent,"Sign in");
 assert.equal(h.location.search,"?x=1&event=fixture-2");
 assert.equal(h.location.hash,"#details");
 assert.doesNotMatch(h.el("activityCount").textContent,/permission denied/);
});
test("guest browsing without an invite makes no event reads and offers a localized sign-in hint",async()=>{
 const h=harness(async()=>[],"");
 h.context.currentLanguage="sk";
 await h.refreshRemote();
 assert.equal(h.feedCalls.length,0);
 assert.equal(h.calls.length,0);
 assert.equal(h.action.hidden,true);
 assert.match(h.activityFeedHint(true),/Prihlás/);
});
test("manual login loads the online list immediately and logout clears cards and old actions",async()=>{
 const h=harness(async()=>[],"");
 h.context.fetchAllRestRows=async path=>{h.feedCalls.push(path);return [{id:"synthetic",title:"Signed in only"}];};
 await h.login();await tick();
 assert.equal(h.feedCalls.length,1);
 assert.match(h.feedCalls[0],/^\/rest\/v1\/events\?select=/);
 assert.equal(h.rendered.at(-1)[0],"synthetic");
 const actions=["detailCopy","detailCalendar","detailShare","detailWhatsApp","detailDirections","eventMembersOpen","eventChatOpen"];
 for(const id of actions)h.el(id).onclick=()=>{};
 await h.setSession(null);
 assert.equal(h.rendered.at(-1).length,0);
 for(const id of actions)assert.equal(h.el(id).onclick,null,id);
 assert.equal(h.context.remoteActivities.length,0);
});
test("a late list response cannot repopulate a guest view",async()=>{
 const h=harness(async()=>[],"");
 await h.setSession(h.account);
 let finish;
 h.context.fetchAllRestRows=()=>new Promise(resolve=>{finish=resolve;});
 const pending=h.refreshRemote();
 await h.setSession(null);
 finish([{id:"late",title:"Private"}]);await pending;
 assert.equal(h.context.remoteActivities.length,0);
 assert.equal(h.rendered.at(-1).length,0);
});
test("authenticated feed errors never print raw database or request details",async()=>{
 const h=harness(async()=>[],"");
 await h.setSession(h.account);
 h.context.fetchAllRestRows=async()=>{throw Error("permission denied for table events");};
 await h.refreshRemote();
 assert.equal(h.el("activityCount").textContent,"Could not load activities. Please try again.");
});


test("a legacy archery invitation uses Sport and the archery subcategory",async()=>{
 const h=harness(async()=>[{id:"fixture-2",title:"Archery",category:"Lukostreľba"}]);
 await h.setSession(h.account);await tick();
 assert.equal(h.shown.length,1);
 assert.equal(h.shown[0].category,"Sport");
 assert.equal(h.shown[0].subcategory,"Bogenschießen");
});
