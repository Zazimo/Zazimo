const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const source=fs.readFileSync(path.join(__dirname,"..","index.html"),"utf8");

function harness(respond,search="?event=fixture-2",attendance=async()=>{}){
 const begin=source.indexOf('const eventListColumns=');
 const end=source.indexOf('const avatarCache=',begin);
 assert.ok(begin>=0&&end>begin);
 const line=prefix=>source.split("\n").find(x=>x.startsWith(prefix));
 const fields={};
 const el=id=>fields[id]??={value:"",open:false,hidden:true,textContent:"",classList:{add(){},toggle(){}},
  close(){this.open=false;},focus(){this.focused=true;},removeAttribute(){},replaceChildren(){this.textContent="";}};
 const location=new URL("https://example.invalid/app/"+search);
 const history={state:{keep:true},replaceState(state,_,path){this.state=state;location.href=new URL(path,location).href;}};
 const calls=[],shown=[],account={user:{id:"recipient"},access_token:"dummy"};
 const noop=()=>{};
 const context={
  document:{getElementById:el,querySelectorAll:()=>[]},URLSearchParams,URL,location,history,navigator:{onLine:true},
  currentLanguage:"en",uiText:key=>key,session:null,remoteActivities:[],participants:[],participantRefreshGeneration:0,
  feedCalls:[],rendered:[],refreshProfiles:noop,
  fetchAllRestRows:async path=>{context.feedCalls.push(path);return [];},
  render:()=>{context.rendered.push(context.remoteActivities.map(row=>row.id));},
  commentLoadGeneration:0,currentEventId:null,avatarAccountEpoch:0,logoutInProgress:false,memberWarningsRequest:0,receivedLikesRequest:0,
  historyPanel:{},unreadRefreshTimer:null,localStorage:{removeItem:noop,setItem:noop},sessionKey:"dummy",
  AbortController,performance,setTimeout,clearTimeout,setInterval:()=>1,clearInterval:noop,authText:key=>key,refreshSocialFeed:noop,detachDevicePush:noop,
  resetAvatarReads:noop,resetProfilePhotos:noop,loadProfileEditor:noop,resetMemberDirectory:noop,resetNotificationView:noop,resetLiveSession:noop,invalidateMessageLocation:noop,resetEventComment:noop,closeDiscussion:noop,
  resetAccountMap:noop,resetHistoryPrivacy:noop,closeChatLocations:noop,syncNotifications:noop,
  syncUserState:noop,syncMessageCount:noop,retireUnreadBadge:noop,refreshAdminNavigation:noop,
  stopMessageRefresh:noop,refreshUnreadBadge:noop,refreshBadgePreference:noop,refreshVisitPreference:noop,refreshParticipants:attendance,showAuth(){el("authPanel").hidden=false;},
  api:async(p,opts,active)=>{
   if(p.startsWith("/auth/")){calls.push(p);return account;}
   if(p.startsWith("/rest/v1/events?")){calls.push(p);return respond(p,active,opts);}
   return [];
  },
  showDetails(row){
   shown.push(row);el("eventDialog").open=true;
   context.currentEventId=row.id;el("detailTitle").textContent=row.name;
  }
 };
 const categoryStart=source.indexOf("function normalizeActivityCategory("),categoryEnd=source.indexOf("function loadActivities(",categoryStart);
 assert.ok(categoryStart>=0&&categoryEnd>categoryStart);
 const persistenceStart=source.indexOf("function persistSessionCredentials(s)"),persistenceEnd=source.indexOf("async function api(",persistenceStart);
 assert.ok(persistenceStart>=0&&persistenceEnd>persistenceStart);
 const galleryStart=source.indexOf("function retireEventAttachmentDialogs()"),galleryEnd=source.indexOf("function openEventAttachments(",galleryStart);
 assert.ok(galleryStart>=0&&galleryEnd>galleryStart);
 const boundedStart=source.indexOf("async function readEventAttachmentMetadata("),boundedEnd=source.indexOf("\nfunction validEventAttachmentName",boundedStart);
 assert.ok(boundedStart>=0&&boundedEnd>boundedStart);
 vm.runInNewContext(source.slice(boundedStart,boundedEnd)+"\n"+source.slice(persistenceStart,persistenceEnd)+"\n"+source.slice(categoryStart,categoryEnd)+"\n"+source.slice(begin,end)+"\n"+source.slice(galleryStart,galleryEnd)+"\n"+line("let feedGeneration=")+"\n"+line("function retireSocialFeed(")+"\n"+line("function resetSocialFeed(")+"\n"+line("function renderActivityStorageNotice(")+"\n"+line("async function setSession(")+"\n"+line("async function authenticate("),context);
 return {...context,context,el,account,calls,shown,notice:el("linkedActivityStatus"),action:el("linkedActivityAction"),
  status:el("authStatus"),dialog:el("eventDialog"),close(){el("eventDialog").close();context.closeLinkedActivity();}};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test("fresh sign-in opens the exact shared activity without a poll",async()=>{
 const h=harness(async()=>[{id:"fixture-2",title:"Synthetic invite",capacity:4}]);
 await h.resolveLinkedActivity();
 assert.equal(h.calls.length,0);
 await h.authenticate("login");
 assert.equal(h.status.textContent,"Erfolgreich angemeldet.");
 assert.equal(h.el("storageNotice").textContent,"Nach erfolgreichem Speichern wird die Aktivität online gespeichert.");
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

test("malformed exact activity snapshots fail closed and use a strict read-only retry",async()=>{
 for(const bad of [
  [{id:"fixture-2",title:"A"},{id:"fixture-3",title:"B"}],
  [{id:"fixture-2",title:"A"},{id:"fixture-2",title:"A"}],
  [{id:"fixture-2",title:null}],
  [{id:"fixture-2",title:"A",capacity:"8"}],
  [{id:"fixture-2",title:"A",starts_at:"not a date"}],
  [null],{}
 ]){
  let reads=0;
  const h=harness(async(_,guard,opts)=>{
   assert.equal(opts.strictJson,true);assert.equal(opts.cache,"no-store");assert.equal(opts.redirect,"error");assert.equal(guard(),true);
   return ++reads===1?bad:[{id:"fixture-2",title:"Recovered"}];
  });
  await h.setSession(h.account);await tick();
  assert.equal(h.shown.length,0);assert.match(h.notice.textContent,/Could not load/);
  await h.action.onclick();assert.deepEqual(h.shown.map(row=>row.name),["Recovered"]);assert.equal(reads,2);
 }
});
test("a stalled attendance wait shares the lookup deadline and cannot reopen the activity",async()=>{
 let release,expire;
 const waiting=new Promise(resolve=>release=resolve);
 const h=harness(async()=>[{id:"fixture-2",title:"Verified"}]);
 h.context.session=h.account;
 h.context.setTimeout=callback=>{expire=callback;return 1;};h.context.clearTimeout=()=>{};
 const pending=h.resolveLinkedActivity(waiting);
 await tick();assert.equal(h.shown.length,0);expire();await pending;
 assert.match(h.notice.textContent,/Could not load/);
 release();await tick();assert.equal(h.shown.length,0);
 await h.action.onclick();assert.equal(h.shown.length,1);
});
test("offline or expired lookup replies cannot open even before a delayed timeout callback",async()=>{
 for(const mode of ["offline","monotonic"]){
  let h,mono=0,reads=0;
  h=harness(async()=>{
   if(++reads===1){if(mode==="offline")h.navigator.onLine=false;else mono=20001;}
   return [{id:"fixture-2",title:"Fresh"}];
  });
  h.context.performance={now:()=>mono};
  await h.setSession(h.account);await tick();
  assert.equal(h.shown.length,0);assert.match(h.notice.textContent,/Could not load/);
  h.navigator.onLine=true;
  await h.action.onclick();assert.equal(h.shown.length,1);
 }
});

test("sign-in without an invite does not fetch a linked activity",async()=>{
 const h=harness(async()=>[],"");
 await h.authenticate("login");
 assert.equal(h.calls.length,1);
});

test("account change drops a late response from the old session",async()=>{
 let finish;
 let count=0;
 const h=harness(()=>++count===1?new Promise(resolve=>{finish=resolve;}):[]);
 await h.setSession(h.account);
 const pending=tick();
 await h.setSession(null);
 assert.equal(h.el("storageNotice").textContent,"Ohne Anmeldung bleiben Aktivitäten nur in diesem Browser gespeichert.");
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
 await h.authenticate("login");await tick();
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
 h.action.onclick();await h.authenticate("login");await tick();
 assert.equal(h.notice.textContent,"This activity is unavailable.");
 assert.equal(h.action.textContent,"Try again");
});
test("manual retry after an offline login uses the latest account and a single request",async()=>{
 const h=harness(async()=>[{id:"fixture-2",title:"Online"}]);
 h.navigator.onLine=false;
 await h.authenticate("login");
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
 await h.authenticate("login");await tick();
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

test("account transition resets owner and participant filters",async()=>{
 const h=harness(async()=>[],"");
 await h.setSession(h.account);
 for(const id of ["favoritesOnly","myEventsOnly","joinedOnly","hideMyActivities"])h.el(id).checked=true;
 await h.setSession(null);
 for(const id of ["favoritesOnly","myEventsOnly","joinedOnly","hideMyActivities"])assert.equal(h.el(id).checked,false,id);
});


function rosterHarness(sourceText=source){
 const start=sourceText.indexOf("function showEventMembers(a)"),end=sourceText.indexOf("\nfunction eventShareLink",start);
 assert.ok(start>=0&&end>start);
 const calls=[],profiles=[],dialogs=[],alerts=[];
 const node=tag=>({tag,children:[],dataset:{},attributes:{},setAttribute(name,value){this.attributes[name]=String(value);},open:false,isConnected:true,textContent:"",disabled:false,append(...children){this.children.push(...children);},replaceChildren(){this.children=[];this.textContent="";},remove(){this.isConnected=false;},close(){this.open=false;},showModal(){this.open=true;},addEventListener(){}});
 const context={AbortController,performance,setTimeout,clearTimeout,session:{user:{id:"owner"}},avatarAccountEpoch:0,logoutInProgress:false,currentLanguage:"en",publicProfiles:[{id:"owner"},{id:"participant",display_name:"Participant"}],navigator:{onLine:true},confirm:()=>true,alert:m=>alerts.push(m),presenceAvatar:()=>node("avatar"),refreshPresence(){},refreshParticipants:async()=>{},openMemberProfile:p=>profiles.push(p.id),document:{createElement:node,body:{append:d=>dialogs.push(d)}},api:async(path,options={},guard)=>{calls.push({path,options,guard});return context.respond(path,options,guard);}};
 let present=true;context.respond=async(path,options)=>{if(options.method==="DELETE"){present=false;return [{event_id:"event",user_id:"participant"}];}return path.includes("/events?")?[{id:"event",organizer_id:"owner"}]:path.includes("/event_coordinators")?[]:present?[{event_id:"event",user_id:"participant"}]:[];};
 const helperStart=sourceText.indexOf("async function readEventAttachmentMetadata("),helperEnd=sourceText.indexOf("\nfunction validEventAttachmentName",helperStart);assert.ok(helperStart>=0&&helperEnd>helperStart);vm.runInNewContext(sourceText.slice(helperStart,helperEnd)+"\n"+sourceText.slice(start,end),context);
 const open=()=>{context.showEventMembers({id:"event",name:"Hike",organizer_id:"owner"});return dialogs.at(-1);};
 const controls=d=>{const row=d.children[1].children.find(r=>r.children.some(c=>c.textContent==="Participant"));return row?.children.filter(c=>c.tag==="button")||[];};
 return {context,calls,profiles,alerts,open,controls};
}
test("retired activity roster cannot reopen a profile or remove a member after same-ID account reset",async()=>{
 const h=rosterHarness(),d=h.open();await tick();
 assert.equal(d.attributes["aria-label"],"Teilnehmende · Hike");
 const [profile,remove]=h.controls(d);assert.ok(profile&&remove);
 h.context.avatarAccountEpoch+=2;
 profile.onclick();await remove.onclick();
 assert.deepEqual(h.profiles,[]);assert.equal(h.calls.length,3);
 assert.equal(h.calls[0].guard(),false);
});
test("activity roster rechecks dispatch and discards late authorization after logout",async()=>{
 const h=rosterHarness(),d=h.open();await tick();
 const [,remove]=h.controls(d);assert.ok(remove);
 let finish;h.context.respond=(path)=>path.includes("/events?")?new Promise(r=>finish=r):Promise.resolve([]);
 const pending=remove.onclick();assert.equal(h.calls.length,6);
 h.context.logoutInProgress=true;assert.equal(h.calls[3].guard(),false);
 finish([{id:"event",organizer_id:"owner"}]);await pending;
 assert.equal(h.calls.length,6);assert.equal(h.alerts.length,0);
});
test("fresh roster removes the exact requested participant and rejects malformed snapshots",async()=>{
 const h=rosterHarness(),d=h.open();await tick();const [profile,remove]=h.controls(d);
 profile.onclick();await remove.onclick();
 assert.deepEqual(h.profiles,["participant"]);
 const deletes=h.calls.filter(c=>c.options.method==="DELETE");assert.equal(deletes.length,1);
 assert.ok(deletes[0].path.includes("event_id=eq.event&user_id=eq.participant"));
 assert.equal(h.controls(d).length,0);
 h.context.respond=async path=>{if(path.includes("/event_coordinators"))throw Error("temporary");return [{event_id:"other",user_id:"participant"}];};
 const failed=h.open();await tick();assert.match(failed.children[1].textContent,/nicht geladen/);assert.equal(h.controls(failed).length,0);
});
test("lost removal receipt reloads without replay and a failed reload stays read-only until retry",async()=>{
 const h=rosterHarness(),d=h.open();await tick();const [,remove]=h.controls(d);
 let present=true,fail=false;
 h.context.respond=async(path,options)=>{
  if(options.method==="DELETE"){present=false;fail=true;throw Error("lost receipt");}
  if(fail)throw Error("read unavailable");
  return path.includes("/events?")?[{id:"event",organizer_id:"owner"}]:path.includes("/event_coordinators")?[]:present?[{event_id:"event",user_id:"participant"}]:[];
 };
 await remove.onclick();assert.equal(h.controls(d).length,0);assert.match(d.children[1].textContent,/nicht geladen/);
 fail=false;d.children[3].onclick();await tick();
 assert.equal(h.controls(d).length,0);assert.equal(h.calls.filter(c=>c.options.method==="DELETE").length,1);
});

function activityActionsHarness(sourceText=source){
 const start=sourceText.indexOf("function activityActionContext("),end=sourceText.indexOf('\ndocument.getElementById("closeDetail")',start);assert.ok(start>=0&&end>start);
 const fields={},calls=[],opened=[],prompts=[],alerts=[],clipboard=[];
 const node=()=>({open:false,isConnected:true,hidden:false,disabled:false,textContent:"",children:[],classList:{toggle(){}},replaceChildren(){this.children=[];},append(...a){this.children.push(...a);},setAttribute(){},addEventListener(_,fn){this.handler=fn;},showModal(){this.open=true;},click(){opened.push("anchor");},remove(){this.isConnected=false;}});
 const el=id=>fields[id]??=node();
 const context={session:{user:{id:"viewer"}},avatarAccountEpoch:0,logoutInProgress:false,currentEventId:null,currentLanguage:"en",participants:[],publicProfiles:[],attendanceRequestsPending:new Set(),attendanceUnconfirmed:new Set(),participantRefreshGeneration:0,activitySnapshotRevision:0,AbortController,performance,setTimeout,clearTimeout,refreshParticipants:async()=>{},URL,location:new URL("https://app.invalid"),history:{replaceState(){}},navigator:{onLine:true,clipboard:{writeText:async v=>clipboard.push(v)}},window:{isSecureContext:true,open:()=>opened.push("map")},document:{getElementById:el,createElement:node,body:{append(){}}},uiText:x=>x,activityDisplay:x=>x,activityCategoryLabel:()=>"",activityDateText:()=>"",eventCountdownText:()=>"",activityMapPoint:()=>null,eventShareLink:()=>"https://app.invalid/?event=event",meetingPointLink:()=>"",resetEventComment(){},loadComments(){},showEventMembers:()=>opened.push("members"),openEventChat:()=>opened.push("chat"),downloadEventCalendar:()=>opened.push("calendar"),prompt:m=>prompts.push(m),alert:m=>alerts.push(m),render(){},refreshRemote:async()=>{},api:async(path,options,guard)=>{calls.push({path,options,guard});return context.respond(path,options,guard);}};
 context.respond=async(path)=>path.includes("/events?")?[{id:"event",capacity:3}]:[];
 const deadlineStart=sourceText.indexOf("async function readEventAttachmentMetadata("),deadlineEnd=sourceText.indexOf("function validEventAttachmentName(",deadlineStart);
 assert.ok(deadlineStart>=0&&deadlineEnd>deadlineStart);
 vm.runInNewContext(sourceText.slice(deadlineStart,deadlineEnd)+"\n"+sourceText.slice(start,end),context);
 const event={id:"event",name:"Hike",place:"Place",description:"Description",date:"2099-01-01",capacity:3,organizer_id:"owner"};
 return {context,el,node,calls,opened,prompts,alerts,clipboard,event,show:()=>context.showDetails(event)};
}
test("retired same-event detail actions cannot open or share information and coordinator access is rechecked",async()=>{
 const h=activityActionsHarness();let finish;
 h.context.respond=()=>new Promise(r=>finish=r);h.show();
 const old=Object.fromEntries(["eventMembersOpen","eventChatOpen","detailCalendar","detailCopy","detailDirections","detailWhatsApp","detailShare"].map(id=>[id,h.el(id).onclick]));
 const firstGuard=h.calls[0].guard;
 h.context.avatarAccountEpoch+=2;h.context.respond=async()=>[];h.show();
 assert.equal(firstGuard(),false);
 finish([{user_id:"viewer"}]);await tick();
 assert.equal(h.el("eventChatOpen").hidden,true);
 for(const fn of Object.values(old))await fn();
 assert.deepEqual(h.opened,[]);assert.deepEqual(h.clipboard,[]);assert.deepEqual(h.prompts,[]);
 h.el("eventMembersOpen").onclick();h.el("detailCalendar").onclick();
 assert.deepEqual(h.opened,["members","calendar"]);
});
test("failed clipboard operation cannot open a prompt after detail retirement",async()=>{
 const h=activityActionsHarness();h.show();let reject;
 h.context.navigator.clipboard.writeText=()=>new Promise((_,r)=>reject=r);
 const pending=h.el("detailCopy").onclick();h.context.avatarAccountEpoch++;
 reject(Error("denied"));await pending;assert.deepEqual(h.prompts,[]);assert.deepEqual(h.alerts,[]);
});
test("retired activity cards and delayed attendance preflight cannot act under another epoch; fresh admission works",async()=>{
 const h=activityActionsHarness(),button=h.node(),details=h.node();let finish;
 h.context.bindActivityDetails(details,h.event);h.context.bindActivityAttendance(button,h.event,false);
 h.context.respond=path=>path.includes("/events?")?new Promise(r=>finish=r):Promise.resolve([]);
 const pending=button.handler();await tick();assert.equal(h.calls.length,2);
 h.context.avatarAccountEpoch+=2;assert.equal(h.calls[0].guard(),false);
 finish([{id:"event",capacity:3}]);await pending;
 details.handler();assert.equal(h.el("eventDialog").open,false);
 assert.equal(h.calls.length,2);
 const fresh=h.node();h.context.respond=async(path,options)=>path.includes("/events?")?[{id:"event",capacity:3}]:options.method==="POST"?[{event_id:"event",user_id:"viewer"}]:[];
 h.context.bindActivityAttendance(fresh,h.event,false);await fresh.handler();
 const writes=h.calls.filter(c=>c.options?.method==="POST");
 assert.equal(writes.length,1);assert.deepEqual(JSON.parse(writes[0].options.body),{event_id:"event",user_id:"viewer"});assert.equal(writes[0].guard(),false);
 assert.equal(h.context.participants.length,1);
});
test("attendance lost receipt uses read-only recovery, rejects foreign rows and never repeats the mutation",async()=>{
 const h=activityActionsHarness();let present=false,failed=false,writes=0;
 h.context.respond=async(path,options)=>{
  if(path.includes("/events?"))return [{id:"event",capacity:3}];
  if(options.method==="POST"){writes++;present=true;failed=true;throw Error("lost receipt");}
  if(failed)return [{event_id:"foreign",user_id:"viewer"}];
  return present?[{event_id:"event",user_id:"viewer"}]:[];
 };
 const join=h.node();h.context.bindActivityAttendance(join,h.event,false);await join.handler();
 assert.equal(writes,1);assert.equal(h.context.participants.length,0);
 failed=false;const recovery=h.node();h.context.bindActivityAttendance(recovery,h.event,false);
 assert.equal(recovery.textContent,"Check attendance");await recovery.handler();
 assert.equal(writes,1);assert.equal(h.context.participants.length,1);
});


function commentHarness(sourceText=source){
 const start=sourceText.indexOf("let currentEventId=null;\n"),end=sourceText.indexOf("\nasync function eventPhotoZip(",start);assert.ok(start>=0&&end>start);
 const fields={},calls=[],alerts=[],positions=[];
 const node=tag=>({tag,children:[],handlers:{},isConnected:true,open:false,disabled:false,value:"",textContent:"",append(...children){this.children.push(...children);},replaceChildren(){for(const child of this.children)child.isConnected=false;this.children=[];this.textContent="";},addEventListener(name,fn){this.handlers[name]=fn;},dispatchEvent(e){this.handlers[e.type]?.(e);},querySelector(){return this.submit??=node("submit");}});
 const el=id=>fields[id]??=node(id);
 const context={session:{user:{id:"viewer"}},avatarAccountEpoch:0,logoutInProgress:false,publicProfiles:[],uiText:x=>x,activityLocale:()=>"en",Event:class{constructor(type){this.type=type;}},document:{getElementById:el,createElement:node,hidden:false,handlers:{},addEventListener(name,fn){this.handlers[name]=fn;}},window:{handlers:{},addEventListener(name,fn){this.handlers[name]=fn;}},navigator:{onLine:true,geolocation:{getCurrentPosition:(success,fail)=>positions.push({success,fail})}},AbortController,setTimeout,clearTimeout,performance,confirm:()=>true,alert:m=>alerts.push(m),api:async(path,options,guard)=>{calls.push({path,options,guard});return context.respond(path,options,guard);}};
 context.respond=async()=>[{id:"own",event_id:"event",user_id:"viewer",body:"Comment",created_at:"2026-01-01"}];
 const helperStart=sourceText.indexOf("async function readEventAttachmentMetadata("),helperEnd=sourceText.indexOf("\nfunction validEventAttachmentName",helperStart);
 assert.ok(helperStart>=0&&helperEnd>helperStart);
 vm.runInNewContext(sourceText.slice(helperStart,helperEnd)+"\n"+sourceText.slice(start,end),context);
 function open(id="event"){context.resetEventComment();vm.runInNewContext("currentEventId="+JSON.stringify(id),context);el("eventDialog").open=true;return context.loadComments();}
 const submit=()=>el("commentForm").handlers.submit({preventDefault(){},currentTarget:el("commentForm")});
 const remove=()=>el("commentList").children[0]?.children.find(n=>n.tag==="button");
 return {context,el,calls,alerts,positions,open,submit,remove};
}
test("retired comment controls cannot delete after same-event account reset; current deletion is precisely scoped",async()=>{
 const h=commentHarness();await h.open();const old=h.remove();assert.ok(old);
 h.context.avatarAccountEpoch+=2;await h.open();await old.onclick();
 assert.equal(h.calls.length,2);assert.equal(h.calls[0].guard(),false);
 await h.remove().onclick();const write=h.calls.find(c=>c.options.method==="DELETE");
 assert.ok(write);assert.match(write.path,/id=eq\.own&event_id=eq\.event&user_id=eq\.viewer/);
 assert.equal(h.calls.filter(c=>c.options.method==="DELETE").length,1);
});
test("closed activity comment view discards a late read and coordinate callback",async()=>{
 const h=commentHarness();let finish;
 h.context.respond=()=>new Promise(r=>finish=r);const read=h.open();
 h.el("eventLocation").onclick();assert.equal(h.positions.length,1);
 h.el("eventDialog").open=false;h.el("eventDialog").handlers.close();
 h.positions[0].success({coords:{latitude:48.12345,longitude:11.12345}});
 finish([{id:"old",event_id:"event",user_id:"viewer",body:"Old",created_at:"2026-01-01"}]);await read;
 assert.equal(h.calls[0].options.signal.aborted,true);
 assert.equal(h.calls[0].guard(),false);assert.equal(h.el("commentBody").value,"");assert.equal(h.el("commentList").children.length,0);
 h.context.respond=async()=>[];await h.open();
 h.el("eventLocation").onclick();h.positions[1].success({coords:{latitude:48.12345,longitude:11.12345}});
 assert.equal(h.el("commentBody").value,"📍 Standort: 48.12345, 11.12345");
});
test("uncertain event comment write preserves draft, requires fresh read, and never replays automatically",async()=>{
 const h=commentHarness();await h.open();
 let writes=0,reads=0;
 h.context.respond=async(_,options)=>{
  if(options.method==="POST"){writes++;throw Error("lost receipt");}
  reads++;throw Error("offline read");
 };
 h.el("commentBody").value="Keep me";await h.submit();
 assert.equal(writes,1);assert.equal(reads,1);
 assert.equal(h.el("commentBody").value,"Keep me");
 assert.match(h.el("commentStatus").textContent,/nicht bestätigt/);
 assert.equal(h.el("commentForm").querySelector().disabled,true);
 await h.submit();assert.equal(writes,1);
 h.context.respond=async()=>[];
 const retry=h.el("commentList").children.find(n=>n.tag==="button");assert.ok(retry);
 await retry.onclick();assert.equal(h.el("commentForm").querySelector().disabled,false);
 assert.equal(writes,1);assert.equal(h.el("commentBody").value,"Keep me");
});
test("event comment read rejects foreign and duplicate rows, then recovers through read-only retry",async()=>{
 const row={id:"own",event_id:"event",user_id:"viewer",body:"Comment",created_at:"2026-01-01"};
 for(const rows of [[{...row,event_id:"foreign"}],[row,row],[{...row,created_at:"bad"}]]){
  const h=commentHarness();h.context.respond=async()=>rows;await h.open();
  assert.equal(h.el("commentForm").querySelector().disabled,true);
  assert.match(h.el("commentList").textContent,/nicht geladen/);
  h.context.respond=async()=>[row];await h.el("commentList").children[0].onclick();
  assert.ok(h.remove());assert.equal(h.el("commentForm").querySelector().disabled,false);
  assert.equal(h.calls.length,2);assert.ok(h.calls.every(c=>!c.options.method));
 }
});
test("old comment send cannot clear a new draft or unlock a new pending send",async()=>{
 const h=commentHarness();await h.open();const releases=[];
 h.context.respond=async(_,options)=>options.method==="POST"?new Promise(r=>releases.push(r)):[];
 h.el("commentBody").value="Old";const old=h.submit();
 h.context.avatarAccountEpoch+=2;await h.open();h.el("commentBody").value="New";const fresh=h.submit();
 assert.equal(releases.length,2);assert.equal(h.el("commentForm").querySelector().disabled,true);
 releases[0]([]);await old;
 assert.equal(h.el("commentBody").value,"New");assert.equal(h.el("commentForm").querySelector().disabled,true);
 releases[1]([]);await fresh;
 assert.equal(h.el("commentBody").value,"");assert.equal(h.el("commentForm").querySelector().disabled,false);
});


test("event comment location expires independently and cannot survive visibility or repeated callbacks",async()=>{
 const h=commentHarness();await h.open();
 const button=h.el("eventLocation"),field=h.el("commentBody"),fix={coords:{latitude:0,longitude:0}};
 let expire;const originalTimer=h.context.setTimeout,originalClear=h.context.clearTimeout;
 h.context.setTimeout=(fn,ms,...args)=>{if(ms===15000){expire=()=>fn(...args);return 123456788;}return originalTimer(fn,ms,...args);};
 h.context.clearTimeout=id=>{if(id!==123456788)originalClear(id);};
 try{
  field.value="Keep";button.onclick();assert.equal(button.disabled,true);
  const old=h.positions.at(-1);expire();old.success(fix);assert.equal(field.value,"Keep");assert.equal(button.disabled,false);
  button.onclick();const duplicate=h.positions.at(-1);duplicate.success(fix);duplicate.success({coords:{latitude:1,longitude:1}});
  assert.equal(field.value,"📍 Standort: 0.00000, 0.00000");
  field.value="Hidden";button.onclick();const hidden=h.positions.at(-1);h.context.document.hidden=true;h.context.document.handlers.visibilitychange();hidden.success(fix);
  assert.equal(field.value,"Hidden");assert.equal(button.disabled,false);
  h.context.document.hidden=false;button.onclick();const leaving=h.positions.at(-1);h.context.window.handlers.pagehide();leaving.success(fix);
  assert.equal(field.value,"Hidden");assert.equal(button.disabled,false);
 }finally{h.context.resetEventComment();h.context.setTimeout=originalTimer;h.context.clearTimeout=originalClear;}
});

function editorStaffHarness(sourceText=source){
 const helperStart=sourceText.indexOf("function activityActionContext("),helperEnd=sourceText.indexOf("function bindActivityDetails(",helperStart);
 const saveStart=sourceText.indexOf("let activitySavePending=false;"),saveEnd=sourceText.indexOf('document.getElementById("activitySearch")',saveStart);
 assert.ok(helperStart>=0&&helperEnd>helperStart&&saveStart>=0&&saveEnd>saveStart);
 const fields={},calls=[],alerts=[],opens=[],refreshes=[],markers=new Map();
 const node=tag=>({tag,children:[],handlers:{},dataset:{},isConnected:true,disabled:false,open:false,value:"",hidden:false,textContent:"",classList:{add(){},remove(){}},
  append(...children){this.children.push(...children);},replaceChildren(){this.children=[];this.textContent="";},setAttribute(){},addEventListener(name,fn){this.handlers[name]=fn;},querySelector(){return this.submit??=node("submit");},reset(){}});
 const el=id=>fields[id]??=node(id);
 const context={AbortController,performance,setTimeout,clearTimeout,crypto:require("node:crypto").webcrypto,TextEncoder,navigator:{onLine:true},showEventMembers:()=>opens.push("roster"),session:{user:{id:"viewer"}},avatarAccountEpoch:0,logoutInProgress:false,currentLanguage:"de",activityEditorRevision:0,draftFields:["name","place","date","capacity","description","category","subcategory"],savedActivities:[],storageKey:"guest",publicProfiles:[{id:"target",display_name:"Target"}],participants:[],uiText:x=>x,presenceAvatar:()=>node("avatar"),document:{getElementById:el,createElement:node,createTextNode:x=>x},window:{localStorage:{setItem(){}},sessionStorage:{getItem:k=>markers.get(k)??null,setItem:(k,v)=>markers.set(k,v),removeItem:k=>markers.delete(k)},scrollTo(){}},syncSubcategoryOptions(){},showForm:mode=>opens.push(mode),clearActivityDraft(){},render(){},updateActivityPreview(){},refreshRemote:async()=>refreshes.push("remote"),refreshParticipants:async()=>refreshes.push("participants"),confirm:()=>true,alert:m=>alerts.push(m),api:async(path,options,guard)=>{calls.push({path,options,guard});if(guard&&!guard())throw Error("Retired request");return context.respond(path,options,guard);}};
 context.respond=async path=>path.includes("/events?")?[{id:"event",organizer_id:"viewer"}]:[];
 const deadlineStart=sourceText.indexOf("async function readEventAttachmentMetadata("),deadlineEnd=sourceText.indexOf("\nfunction validEventAttachmentName",deadlineStart);assert.ok(deadlineStart>=0&&deadlineEnd>deadlineStart);vm.runInNewContext(sourceText.slice(deadlineStart,deadlineEnd)+"\n"+sourceText.slice(helperStart,helperEnd)+"\n"+sourceText.slice(saveStart,saveEnd),context);
 function fill(name="Event",group="",edit=""){
  for(const [id,value] of Object.entries({name,place:"Place",date:"2027-01-01T10:00",description:"Description",capacity:"20",category:"Sonstiges",subcategory:"",eventGroupId:group,editEventId:edit}))el(id).value=value;
 }
 const submit=()=>context.saveActivity({preventDefault(){},currentTarget:el("activityForm")});
 const event={id:"event",organizer_id:"viewer",name:"Event",place:"Place",date:"2027-01-01",description:"Description",capacity:20};
 return {context,el,node,calls,alerts,opens,refreshes,fill,submit,event,markers};
}
test("retired staff card cannot query or mutate after same-account epoch reset; fresh exact assignment and owner edit work",async()=>{
 const h=editorStaffHarness(),card=h.node("card"),coord=h.context.bindActivityCoordinatorControls(card,h.event);h.context.bindActivityOwnerControls(card,h.event);
 coord.open=true;await coord.handlers.toggle();
 const body=coord.children[1],select=body.children.find(n=>n.tag==="select"),add=body.children.find(n=>n.textContent==="Koordinator hinzufügen");select.value="target";
 h.context.avatarAccountEpoch+=2;await coord.handlers.toggle();await add.onclick();await card.children[1].handlers.click();await card.children[2].handlers.click();
 assert.equal(h.calls.length,2);assert.equal(h.calls[0].guard(),false);assert.deepEqual(h.opens,[]);
 const fresh=h.node("card"),newCoord=h.context.bindActivityCoordinatorControls(fresh,h.event);h.context.bindActivityOwnerControls(fresh,h.event);
 h.context.respond=async(path,options)=>options?.method==="POST"?[{event_id:"event",user_id:"target"}]:path.includes("/events?")?[{id:"event",organizer_id:"viewer"}]:[];
 newCoord.open=true;await newCoord.handlers.toggle();
 const controls=newCoord.children[1].children;controls.find(n=>n.tag==="select").value="target";await controls.find(n=>n.textContent==="Koordinator hinzufügen").onclick();
 const writes=h.calls.filter(c=>c.options?.method==="POST");assert.equal(writes.length,1);assert.deepEqual(JSON.parse(writes[0].options.body),{event_id:"event",user_id:"target"});
 fresh.children[1].handlers.click();assert.deepEqual(h.opens,["edit"]);assert.equal(h.el("editEventId").value,"event");
});
test("delayed group ownership read cannot dispatch a write after same-account reset; fresh group creation succeeds",async()=>{
 const h=editorStaffHarness();let finish;
 h.fill("Old","group");h.context.respond=()=>new Promise(r=>finish=r);
 const old=h.submit();assert.equal(h.calls.length,1);assert.equal(h.calls[0].guard(),true);
 h.context.avatarAccountEpoch+=2;h.context.retireActivityEditor();h.fill("Fresh","group");
 finish([{id:"group",owner_id:"viewer"}]);await old;
 assert.equal(h.calls[0].guard(),false);assert.equal(h.calls.length,1);
 h.context.respond=async(path,options)=>options?.method==="POST"?[JSON.parse(options.body)]:[{id:"group",owner_id:"viewer"}];
 await h.submit();const writes=h.calls.filter(c=>c.options?.method==="POST");assert.equal(writes.length,1);
 const payload=JSON.parse(writes[0].options.body);assert.equal(payload.title,"Fresh");assert.equal(payload.organizer_id,"viewer");assert.equal(payload.group_id,"group");assert.deepEqual(h.refreshes,["remote"]);
});
test("old event save completion cannot clear a new draft or unlock a new write",async()=>{
 const h=editorStaffHarness(),releases=[];h.context.respond=(_,options)=>new Promise(r=>releases.push(()=>r([JSON.parse(options.body)])));
 const waitFor=async n=>{for(let i=0;i<200&&releases.length<n;i++)await new Promise(r=>setTimeout(r,1));assert.equal(releases.length,n);};
 h.fill("Old");const old=h.submit();await waitFor(1);h.context.avatarAccountEpoch+=2;h.context.retireActivityEditor();h.fill("Fresh");const fresh=h.submit();await waitFor(2);
 assert.equal(h.el("activityForm").querySelector().disabled,true);
 releases[0]();await old;
 assert.equal(h.el("name").value,"Fresh");assert.equal(h.el("activityForm").querySelector().disabled,true);assert.deepEqual(h.refreshes,[]);
 releases[1]();await fresh;
 assert.equal(h.el("activityForm").querySelector().disabled,false);assert.deepEqual(h.refreshes,["remote"]);
});
test("coordinator edit rejects mismatched event or assignment and dispatches exact authorized patch",async()=>{
 const h=editorStaffHarness();h.fill("Edit","","event");
 h.context.respond=async()=>[{id:"other",organizer_id:"owner"}];await h.submit();assert.equal(h.calls.length,1);
 h.context.respond=async path=>path.includes("event_coordinators")?[{event_id:"other",user_id:"viewer"}]:[{id:"event",organizer_id:"owner"}];
 await h.submit();assert.equal(h.calls.length,3);assert.equal(h.calls.filter(c=>c.options?.method==="PATCH").length,0);
 h.context.respond=async(path,options)=>options?.method==="PATCH"?[{id:"event",organizer_id:"owner"}]:path.includes("event_coordinators")?[{event_id:"event",user_id:"viewer"}]:[{id:"event",organizer_id:"owner"}];
 await h.submit();const writes=h.calls.filter(c=>c.options?.method==="PATCH");assert.equal(writes.length,1);assert.equal(writes[0].path,"/rest/v1/events?id=eq.event&organizer_id=eq.owner");assert.equal(JSON.parse(writes[0].options.body).organizer_id,undefined);
});

test("coordinator assignment reconciles a lost receipt and stale ownership blocks a later write",async()=>{
 const h=editorStaffHarness(),card=h.node("card"),coord=h.context.bindActivityCoordinatorControls(card,h.event);coord.open=true;
 let owner="viewer",assigned=false,fail=false;
 h.context.respond=async(path,options)=>{
  if(options?.method==="POST"){assigned=true;throw Error("lost receipt");}
  if(fail)throw Error("failed read");
  return path.includes("/events?")?[{id:"event",organizer_id:owner}]:assigned?[{event_id:"event",user_id:"target"}]:[];
 };
 await coord.handlers.toggle();let body=coord.children[1],children=body.children;
 children.find(n=>n.textContent==="Teilnehmende verwalten").onclick();assert.deepEqual(h.opens,["roster"]);
 children.find(n=>n.tag==="select").value="target";const add=children.find(n=>n.textContent==="Koordinator hinzufügen");
 await add.onclick();assert.equal(h.calls.filter(c=>c.options?.method==="POST").length,1);
 assert.ok(body.children.some(n=>n.tag==="p"&&n.children.some(c=>c==="Target")));
 await add.onclick();assert.equal(h.calls.filter(c=>c.options?.method==="POST").length,1);
 const remove=body.children.find(n=>n.tag==="p"&&n.children.some(c=>c==="Target")).children.find(n=>n.tag==="button");
 owner="other";await remove.onclick();assert.equal(h.calls.filter(c=>c.options?.method==="DELETE").length,0);
 fail=true;await coord.handlers.toggle();assert.equal(body.children.some(n=>n.textContent==="Koordinator hinzufügen"),false);
 assert.ok(body.children.some(n=>n.textContent==="Koordinatoren konnten nicht geladen werden."));
});

test("lost creation receipt and failed reconciliation preserve the draft and stable UUID across editor retirement",async()=>{
 const h=editorStaffHarness();h.fill("New");let stored=null,readFails=true;
 h.context.respond=async(path,options)=>{
  if(options.method==="POST"){stored=JSON.parse(options.body);throw Error("lost receipt");}
  assert.match(path,/organizer_id=eq\.viewer/);
  assert.ok(path.includes("id=eq."+stored.id));
  if(readFails)throw Error("temporary failed read");
  return [stored];
 };
 await h.submit();assert.ok(stored);assert.match(stored.id,/^[0-9a-f-]{36}$/);
 assert.equal(h.markers.size,1);assert.equal(h.el("name").value,"New");assert.equal(h.el("saveStatus").hidden,false);assert.deepEqual(h.refreshes,["remote"]);
 h.context.retireActivityEditor();h.fill("New");readFails=false;await h.submit();
 assert.equal(h.calls.filter(c=>c.options.method==="POST").length,1);assert.equal(h.markers.size,0);assert.equal(h.el("saveStatus").hidden,true);
});
test("a missing reconciliation row retries only on explicit submit with the original UUID; mismatched row never authorizes a second POST",async()=>{
 const h=editorStaffHarness();h.fill("New");const ids=[];let mismatch=false;
 h.context.respond=async(path,options)=>{
  if(options.method==="POST"){ids.push(JSON.parse(options.body).id);throw Error("lost receipt");}
  return mismatch?[{id:ids[0],organizer_id:"other"}]:[];
 };
 await h.submit();assert.equal(ids.length,1);assert.equal(h.el("saveStatus").hidden,false);
 mismatch=true;await h.submit();assert.equal(ids.length,1);
 mismatch=false;await h.submit();assert.deepEqual(ids,[ids[0],ids[0]]);assert.equal(h.markers.size,1);
});
test("a late edit preflight cannot dispatch after its monotonic lease expires",async()=>{
 const h=editorStaffHarness();h.fill("Edit","","event");let now=0;
 h.context.performance={now:()=>now};
 h.context.respond=async()=>{now=15001;return [{id:"event",organizer_id:"viewer"}];};
 await h.submit();assert.equal(h.calls.length,1);assert.equal(h.calls[0].guard(),false);assert.equal(h.el("activityForm").querySelector().disabled,false);
});
test("activity save feedback never publishes raw preflight failures and preserves the draft",async()=>{
 const h=editorStaffHarness();h.fill("Keep","","event");
 h.context.respond=async()=>{throw Error("synthetic transport detail: private-field");};
 await h.submit();
 assert.equal(h.el("saveStatus").dataset.message,"failed");
 assert.equal(h.el("saveStatus").textContent,"Aktivität konnte nicht gespeichert werden. Prüfe deine Eingaben und versuche es erneut.");
 assert.doesNotMatch(h.el("saveStatus").textContent,/private-field|transport detail/);
 assert.equal(h.el("name").value,"Keep");
 assert.equal(h.calls.filter(c=>c.options?.method==="PATCH").length,0);
 h.context.respond=async()=>[];await h.submit();
 assert.equal(h.el("saveStatus").dataset.message,"permission");
 assert.equal(h.el("saveStatus").textContent,"Die Berechtigung für diese Aktivität konnte nicht bestätigt werden. Prüfe die Aktivität und deine Rolle.");
 h.context.retireActivityEditor();assert.equal(h.el("saveStatus").hidden,true);assert.equal(h.el("saveStatus").dataset.message,"");
 h.fill(" ");await h.submit();assert.equal(h.el("saveStatus").dataset.message,"invalid");assert.equal(h.calls.length,2);
});
test("activity save feedback keeps ambiguous writes distinct from confirmed preflight failure",async()=>{
 const h=editorStaffHarness();h.fill("Edit","","event");
 h.context.respond=async(path,options)=>{if(options?.method==="PATCH")throw Error("synthetic ambiguous receipt");return [{id:"event",organizer_id:"viewer"}];};
 await h.submit();assert.equal(h.el("saveStatus").dataset.message,"edit");assert.equal(h.el("saveStatus").textContent,"Änderung nicht bestätigt. Prüfe die aktualisierte Aktivitätenliste vor einem neuen Versuch.");
 assert.equal(h.calls.filter(c=>c.options?.method==="PATCH").length,1);assert.deepEqual(h.refreshes,["remote"]);
});

test("event deletion validates current owner and refreshes after an ambiguous response without replay",async()=>{
 const h=editorStaffHarness(),card=h.node("card");h.context.bindActivityOwnerControls(card,h.event);
 const remove=card.children[1];let owner="other";
 h.context.respond=async(path,options)=>{
  if(options.method==="DELETE")throw Error("lost deletion receipt");
  return [{id:"event",organizer_id:owner}];
 };
 await remove.handlers.click();assert.equal(h.calls.filter(c=>c.options.method==="DELETE").length,0);
 owner="viewer";await remove.handlers.click();
 const writes=h.calls.filter(c=>c.options.method==="DELETE");assert.equal(writes.length,1);
 assert.match(writes[0].path,/id=eq\.event&organizer_id=eq\.viewer/);
 assert.equal(writes[0].options.strictJson,true);assert.deepEqual(h.refreshes,["remote"]);assert.equal(remove.disabled,false);
});
