const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const source=fs.readFileSync(path.join(__dirname,"..","beta","index.html"),"utf8");

const vm=require("node:vm");
const script=new vm.Script(source.match(/<script>([\s\S]*?)<\/script>/)[1]);

function inbox({rpc,signOut,beforeUser,insertEvent,updateEvent,participation,clock,locks,disabled=false,failCount=false,rows=[],events=[],storage=new Map(),beforeList=async()=>{},
 beforeWrite=async()=>{},failVerification=false,restored=false}={}){
 class Node{
  constructor(){this.hidden=false;this.checked=false;this.children=[];this.textContent="";this.attributes=new Map();}
  set textContent(text){this.text=text;for(const child of this.children)child.parent=null;this.children=[];}
  get textContent(){return this.text+this.children.map(n=>n.textContent).join("");}
  append(...nodes){for(const node of nodes){node.parent=this;this.children.push(node);}}
  setAttribute(key,value){this.attributes.set(key,value);}
  getAttribute(key){return this.attributes.get(key);}
  get isConnected(){return this.parent?this.parent.isConnected:[...els.values()].includes(this);}
  contains(node){return this===node||this.children.some(child=>child.contains(node));}
  focus(){document.activeElement=this;}
  scrollIntoView(){}
 }
 const els=new Map([...source.matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],new Node()]));
 const el=k=>els.get(k);
 const document={getElementById:el,createElement:()=>new Node()};
 const queries=[];
 let uid=restored?"alice":null,authChanged=()=>{},checks=0;
 const session=()=>uid?{user:{id:uid}}:null;
 const auth={
  async getUser(){
   if(beforeUser)await beforeUser();
   if(++checks===2&&failVerification)return {data:{user:null},error:Error("offline")};
   return {data:{user:session()?.user}};
  },
  async getSession(){return {data:{session:session()}};},
  async signInWithPassword({email}){
   uid=email.split("@")[0];
   authChanged("SIGNED_IN",session());
   return {data:{session:session()}};
  },
  async signOut(){
   if(signOut){const result=await signOut();if(result?.error)return result;}
   uid=null;
   authChanged("SIGNED_OUT",null);
   return {error:null};
  },
  onAuthStateChange(fn){authChanged=fn;}
 };
 const calls=[];
 const db={auth,rpc(name,args){
  const request={name,args};calls.push(request);
  return {
   select(columns){request.columns=columns;return this;},
   abortSignal(signal){request.signal=signal;return rpc(request);}
  };
 },from(table){
  const q={table,columns:"",filters:{},sort:[],max:Infinity};
  queries.push(q);
  const chain={
   insert(values){
    if(table!=="event_participants")return insertEvent(values);
    q.insert=values;return this;
   },
   delete(){q.delete=true;return this;},
   select(columns,opts){q.columns=columns;q.opts=opts;return this;},
   eq(k,v){q.filters[k]=v;return this;},
   is(k,v){q.filters[k]=v;return this;},
   gt(){return this;},
   order(k,opts={}){q.sort.push([k,opts.ascending]);return this;},
   limit(n){q.max=n;return this;},
   update(values){q.update=values;return this;},
   upsert(values){disabled=!values.event_changes;return Promise.resolve({error:null});},
   async maybeSingle(){
    if(table==="events"&&q.update)return updateEvent(q);
    if(table==="notification_preferences")return {data:{event_changes:!disabled}};
    assert.equal(table,"event_change_notifications");
    await beforeWrite();
    const row=rows.find(x=>Object.entries(q.filters).every(([k,v])=>x[k]===v));
    if(row)Object.assign(row,q.update);
    return {data:row?{id:row.id}:null};
   },
   then(resolve,reject){
    const run=async()=>{
     if(table==="events")return {data:events};
     if(table==="event_participants")return participation?participation(q):{data:[]};
     assert.equal(table,"event_change_notifications");
     const found=rows.filter(x=>Object.entries(q.filters).every(([k,v])=>x[k]===v));
     if(q.opts?.head)return failCount?{error:{message:"timeout"}}:{count:found.length};
     await beforeList();
     return {data:found.sort((a,b)=>{for(const [k,asc] of q.sort){const diff=String(a[k]).localeCompare(String(b[k]));if(diff)return asc?diff:-diff;}return 0;}).slice(0,q.max)};
    };
    return run().then(resolve,reject);
   }
  };
  return chain;
 }};
 const handlers={};
 const localStorage={getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)};
 const context=vm.createContext({document,AbortController,setTimeout,clearTimeout,...clock,localStorage,navigator:{locks},
  window:{supabase:{createClient:()=>db},addEventListener:(name,fn)=>{handlers[name]=fn;}}});
 const ready=script.runInContext(context);
 const login=async(name="alice")=>{
  await ready;
  el("email").value=name+"@example.invalid";
  el("password").value="test";
  await el("signin").onclick();
 };
 const load=async()=>{
  await ready;
  if(!uid){uid="alice";context.showSession(session());}
  await el("reloadNotifications").onclick();
 };
 const switchTo=newId=>{uid=newId;authChanged(uid?"SIGNED_IN":"SIGNED_OUT",session());};
 return {el,queries,calls,load,login,ready,switchTo,document,storageChanged:key=>handlers.storage({key,storageArea:localStorage}),
  messages:()=>el("notifications").children.map(n=>n.textContent)};
}

const fixture=(onlyOldest=true)=>Array.from({length:31},(_,i)=>({id:String(i).padStart(2,"0"),user_id:"alice",title:"Notice "+i,created_at:new Date(Date.UTC(2026,0,i+1)).toISOString(),read_at:onlyOldest&&i>0?"read":null}));

test("the total includes the oldest notification and the filter reaches it",async()=>{
 const rows=fixture();
 rows.push({...rows[0],id:"other",user_id:"bob"});
 const h=inbox({rows});
 await h.load();
 assert.equal(h.messages()[0],"Neprečítané upozornenia celkom: 1");
 assert.ok(!h.messages().some(x=>x.startsWith("●")));
 h.el("unreadNotificationsOnly").checked=true;
 await h.el("unreadNotificationsOnly").onchange();
 assert.ok(h.messages().some(x=>x.includes("● Notice 0")));
 await h.el("notifications").children.find(n=>n.textContent==="Označiť ako prečítané").onclick();
 assert.equal(h.messages()[0],"Neprečítané upozornenia celkom: 0");
 assert.equal(rows[31].read_at,null);
});

test("31 unread counts as 31 but the oldest-first list remains bounded to 30",async()=>{
 const h=inbox({rows:fixture(false)});
 await h.load();
 assert.ok(h.messages()[1].includes("Notice 30"));
 h.el("unreadNotificationsOnly").checked=true;
 await h.el("unreadNotificationsOnly").onchange();
 assert.equal(h.messages()[0],"Neprečítané upozornenia celkom: 31");
 assert.equal(h.messages().filter(x=>x.startsWith("●")).length,30);
 assert.ok(h.messages()[1].includes("Notice 0"));
 assert.ok(h.queries.some(q=>q.opts?.count==="exact"&&q.opts.head&&q.max===Infinity));
});

test("disabled preferences do not read notification rows or counts",async()=>{
 const h=inbox({disabled:true,rows:fixture()});
 await h.load();
 assert.ok(h.el("unreadNotificationFilter").hidden);
 assert.ok(h.el("notifications").textContent.includes("vypnuté"));
 assert.equal(h.queries.length,1);
});

test("count failure is not displayed as zero and the latest notices remain readable",async()=>{
 const h=inbox({failCount:true,rows:fixture()});
 await h.load();
 assert.ok(h.messages()[0].includes("nepodarilo"));
 assert.ok(h.messages().some(x=>x.includes("Notice 30")));
});

test("an account switch while a list loads discards the old results",async()=>{
 const g=gate();
 const h=inbox({rows:fixture(),beforeList:g.pause});
 const pending=h.load();
 await g.entered;
 h.switchTo("bob");
 g.release();
 await pending;
 assert.equal(h.messages().length,0);
 assert.equal(h.el("notifyEventChanges").checked,false);
});

for(const restored of [false,true]){
 test((restored?"restored session":"manual sign-in")+" loads preferences and all unread automatically",async()=>{
  const h=inbox({rows:fixture(),restored});
  if(restored)await h.ready;else await h.login();
  assert.equal(h.messages()[0],"Neprečítané upozornenia celkom: 1");
  assert.equal(h.el("notifyEventChanges").checked,true);
  assert.equal(h.queries.filter(q=>q.table==="notification_preferences").length,1);
 });
}

for(const disabled of [true,false]){
 test("failed final user verification leaves a retryable view, disabled="+disabled,async()=>{
  const h=inbox({rows:fixture(),disabled,failVerification:true});
  await h.load();
  assert.match(h.el("notifications").textContent,/Skús obnoviť/);
  assert.equal(h.messages().length,0);
  await h.load();
  assert.match(h.el("notifications").textContent,disabled?/vypnuté/:/celkom: 1/);
 });
}

function gate(){
 let enter,release;
 const entered=new Promise(resolve=>enter=resolve);
 const wait=new Promise(resolve=>release=resolve);
 return {entered,release,pause(){enter();return wait;}};
}

test("a delayed read refreshes the current filter and total without a second write",async()=>{
 const rows=fixture(),g=gate();
 const h=inbox({rows,beforeWrite:g.pause});
 await h.load();
 const filter=h.el("unreadNotificationsOnly");
 filter.checked=true;
 await filter.onchange();
 const button=h.el("notifications").children.find(n=>n.textContent==="Označiť ako prečítané");
 const pending=button.onclick();
 await g.entered;
 await button.onclick();
 filter.checked=false;
 await filter.onchange();
 assert.equal(h.messages()[0],"Neprečítané upozornenia celkom: 1");
 g.release();
 await pending;
 assert.equal(h.messages()[0],"Neprečítané upozornenia celkom: 0");
 assert.equal(filter.checked,false);
 assert.ok(h.messages().some(x=>x.includes("Notice 30")));
 assert.equal(h.queries.filter(q=>q.update).length,1);
});

test("signing back into the same user cannot resurrect a delayed write error",async()=>{
 const g=gate();
 const h=inbox({rows:fixture(false),beforeWrite:async()=>{await g.pause();throw Error("old error");}});
 await h.load();
 const pending=h.el("notifications").children.find(n=>n.textContent==="Označiť ako prečítané").onclick();
 await g.entered;
 h.switchTo(null);
 assert.equal(h.el("notifications").textContent,"");
 assert.equal(h.el("unreadNotificationFilter").hidden,true);
 await h.login();
 const status=h.el("message").textContent;
 g.release();
 await pending;
 assert.equal(h.el("message").textContent,status);
 assert.equal(h.messages()[0],"Neprečítané upozornenia celkom: 31");
});

test("saving disabled preferences clears the filter and skips fetching the inbox",async()=>{
 const h=inbox({rows:fixture()});
 await h.load();
 const filter=h.el("unreadNotificationsOnly");
 filter.checked=true;
 await filter.onchange();
 const reads=()=>h.queries.filter(q=>q.table==="event_change_notifications").length;
 const count=reads();
 h.el("notifyEventChanges").checked=false;
 await h.el("saveNotificationPreferences").onclick();
 assert.equal(reads(),count);
 assert.equal(filter.checked,false);
 assert.equal(h.el("unreadNotificationFilter").hidden,true);
 assert.match(h.el("notifications").textContent,/vypnuté/);
 h.el("notifyEventChanges").checked=true;
 await h.el("saveNotificationPreferences").onclick();
 assert.equal(h.messages()[0],"Neprečítané upozornenia celkom: 1");
});

const share=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const listShares="my_active_live_locations";
const revoke="stop_live_location";

test("the public beta never reads coordinates or uses the legacy GPS table",async()=>{
 assert.doesNotMatch(source,/live_location_shares|navigator\.geolocation|read_live_location|start_live_location|update_live_location/);
 let exits=0;
 const h=inbox({restored:true,rpc:()=>({data:[]}),signOut:()=>{exits++;}});
 await h.ready;
 assert.equal(h.calls.length,0);
 await h.el("logout").onclick();
 assert.deepEqual(h.calls.map(x=>[x.name,x.columns]),[[listShares,"share_id"]]);
 assert.equal(exits,1);
 assert.equal(h.el("app").hidden,true);
 assert.equal(h.el("login").hidden,false);
 assert.equal(h.el("notifications").textContent,"");
 assert.equal(h.el("message").textContent,"Odhlásenie úspešné.");
});

test("logout drains multiple batches and verifies zero before sign-out",async()=>{
 const active=Array.from({length:31},(_,i)=>share(i));
 const stopped=[];
 let remaining;
 const h=inbox({restored:true,rpc:({name,args})=>{
  if(name===listShares)return {data:active.slice(0,30).map(share_id=>({share_id}))};
  assert.equal(name,revoke);
  assert.equal(args.share,active.shift());
  stopped.push(args.share);
  return {data:stopped.length!==1}; // One ended concurrently.
 },signOut:()=>{remaining=active.length;}});
 await h.ready;
 await h.el("logout").onclick();
 assert.equal(remaining,0);
 assert.equal(stopped.length,31);
 assert.equal(h.calls.filter(x=>x.name===listShares).length,3);
 assert.equal(h.calls.at(-1).name,listShares);
});

test("manual revocation stays signed in and double clicks do not duplicate requests",async()=>{
 const g=gate();
 let active=true;
 const h=inbox({restored:true,rpc:async({name})=>{
  if(name===listShares)return {data:active?[{share_id:share(1)}]:[]};
  await g.pause();active=false;return {data:true};
 }});
 await h.ready;
 const pending=h.el("stopLocation").onclick();
 await g.entered;
 await h.el("logout").onclick();await h.el("stopLocation").onclick();
 g.release();await pending;
 assert.equal(h.el("app").hidden,false);
 assert.equal(h.el("logout").disabled,false);
 assert.deepEqual(h.calls.map(x=>x.name),[listShares,revoke,listShares]);
 assert.match(h.el("locationStatus").textContent,/ukončené/);
});

for(const mode of ["offline","invalid id","invalid list","missing confirmation","unchanged list","logout error"]){
 test("retry after "+mode+" never reports false success",async()=>{
  let failed=true,exits=0;
  const h=inbox({restored:true,rpc:({name})=>{
   if(!failed||mode==="logout error")return {data:[]};
   if(mode==="offline")throw Error("offline");
   if(mode==="invalid list")return {data:null};
   if(name===listShares)return {data:[{share_id:mode==="invalid id"?"invalid":share(3)}]};
   return {data:mode==="missing confirmation"?null:true};
  },signOut:()=>{if(failed)return {error:Error("network")};exits++;}});
  await h.ready;
  await h.el("logout").onclick();
  assert.equal(exits,0);
  assert.equal(h.el("app").hidden,false);
  assert.equal(h.el("logout").disabled,false);
  assert.match(h.el("locationStatus").textContent,/nepodarilo/);
  assert.equal(h.calls.filter(c=>c.name===revoke).length,["missing confirmation","unchanged list"].includes(mode)?1:0);
  failed=false;
  await h.el("logout").onclick();
  assert.equal(exits,1);
 });
}

test("a stalled RPC times out and a late response cannot sign out",async()=>{
 const g=gate();let timer;
 const clock={setTimeout(fn,ms){assert.equal(ms,15000);timer=fn;return fn;},clearTimeout(fn){if(fn===timer)timer=null;}};
 const h=inbox({restored:true,clock,rpc:async()=>{await g.pause();return {data:[]};}});
 await h.ready;
 const pending=h.el("logout").onclick();
 await g.entered;timer();
 await pending;
 assert.equal(h.calls[0].signal.aborted,true);
 assert.equal(h.el("app").hidden,false);
 assert.equal(h.el("logout").disabled,false);
 g.release();await new Promise(r=>setImmediate(r));
 assert.equal(h.el("app").hidden,false);
});

for(const phase of ["list","stop"]){
 test("a delayed GPS "+phase+" cannot sign out a replacement session",async()=>{
  const g=gate();let exits=0;
  const h=inbox({restored:true,signOut:()=>{exits++;},rpc:async({name})=>{
   if((phase==="list")===(name===listShares))await g.pause();
   if(name===listShares)return {data:[{share_id:share(4)}]};
   return {data:true};
  }});
  await h.ready;
  const pending=h.el("logout").onclick();
  await g.entered;
  h.switchTo(null);await h.login("alice");
  const status=h.el("message").textContent;
  g.release();await pending;
  assert.equal(exits,0);
  assert.equal(h.el("app").hidden,false);
  assert.equal(h.el("locationStatus").textContent,"");
  assert.equal(h.el("message").textContent,status);
  assert.equal(h.calls.length,phase==="list"?1:2);
 });
}

for(const phase of ["verification","insert"]){
 test("switching accounts during activity "+phase+" protects both drafts",async()=>{
  let armed=false;const g=gate(),writes=[];
  const h=inbox({restored:true,beforeUser:async()=>{if(armed&&phase==="verification"){armed=false;await g.pause();}},
   insertEvent:async values=>{writes.push(values);await g.pause();return {error:null};}});
  await h.ready;
  h.el("title").value="Alice draft";h.el("date").value="2099-01-01T10:00";armed=true;
  const pending=h.el("create").onclick();await g.entered;
  assert.equal(h.el("title").readOnly,true);
  h.switchTo("bob");await h.login("bob");
  assert.equal(h.el("title").value,"");
  assert.equal(h.el("title").readOnly,false);
  h.el("title").value="Bob draft";
  g.release();await pending;
  assert.deepEqual(writes.map(r=>r.organizer_id),phase==="insert"?["alice"]:[]);
  assert.equal(h.el("title").value,"Bob draft");
  assert.equal(h.el("create").disabled,false);
 });
}

const editorFields=["title","date","description","location"];
const draft=["Hike","2099-01-01T10:00","Before sunrise","Station"];
const editorValues=h=>editorFields.map(id=>h.el(id).value);
const typeDraft=h=>editorFields.forEach((id,i)=>h.el(id).value=draft[i]);
function checkSaving(h,busy){
 for(const field of editorFields)assert.equal(h.el(field).readOnly,busy,field);
 for(const action of ["create","cancelEdit"])assert.equal(h.el(action).disabled,busy,action);
}
for(const editing of [false,true]){
 test((editing?"edit":"create")+" holds the submitted fields until confirmation and preserves them on failure",async()=>{
  const slow=gate(),writes=[];
  const save=async input=>{
   writes.push(input);
   if(writes.length===1){await slow.pause();return {error:Error("offline")};}
   return {data:{id:"walk"}};
  };
  const h=inbox({restored:true,insertEvent:save,updateEvent:save,
   events:[{id:"walk",organizer_id:"alice",title:"Walk",starts_at:"2099-01-01T12:00:00Z"}]});
  await h.ready;
  const edit=h.el("events").children[0].children.find(node=>node.textContent==="Upraviť aktivitu");
  if(editing)edit.onclick();
  typeDraft(h);
  const submit=h.el("create"),pending=submit.onclick();
  await slow.entered;
  checkSaving(h,true);
  assert.match(submit.textContent,/Ukladám/);
  await submit.onclick();edit.onclick();h.el("cancelEdit").onclick();
  assert.equal(writes.length,1);
  assert.deepEqual(editorValues(h),draft);
  slow.release();await pending;
  checkSaving(h,false);
  assert.equal(submit.textContent,editing?"Uložiť zmeny":"Vytvoriť aktivitu");
  assert.deepEqual(editorValues(h),draft);
  await submit.onclick();
  assert.equal(writes.length,2);
  if(editing)assert.deepEqual(writes[1].filters,{id:"walk",organizer_id:"alice"});
  else assert.equal(writes[1].organizer_id,"alice");
  assert.deepEqual(editorValues(h),["","","",""]);
  checkSaving(h,false);
 });
}

test("the next draft is editable while the list refreshes after a successful save",async()=>{
 const slow=gate();let refresh=false;
 const h=inbox({restored:true,insertEvent:async()=>{refresh=true;return {error:null};},
  participation:async()=>{if(refresh)await slow.pause();return {data:[]};}});
 await h.ready;
 typeDraft(h);
 const pending=h.el("create").onclick();
 await slow.entered;
 checkSaving(h,false);
 h.el("title").value="Next draft";
 slow.release();await pending;
 assert.equal(h.el("title").value,"Next draft");
});

const favoriteEvents=()=>["first","second"].map(id=>({
 id,title:"Activity "+id,description:"Private description",starts_at:"2027-01-03T11:00:00Z"
}));
const aliceFavorites="zazimo.favorites.v2:user:alice";
const favoriteButton=(h,index=0)=>h.el("events").children[index].children.find(node=>node.className==="secondary favorite");

const joinButton=(h,index=0)=>h.el("events").children[index].children.find(node=>typeof node.onclick==="function"&&node.className!=="secondary favorite");
for(const joined of [false,true]){
 for(const slowRead of [false,true]){
  test((joined?"leave":"join")+" survives refresh finishing "+(slowRead?"after":"before")+" confirmation",async()=>{
   const write=gate(),read=gate(),writes=[];
   let member=joined;
   const h=inbox({events:favoriteEvents(),restored:true,participation:async q=>{
    if(q.insert||q.delete){
     writes.push(q);
     await write.pause();
     member=!member;
     return {data:[{event_id:"first"}]};
    }
    const data=member?[{event_id:"first"}]:[];
    if(slowRead&&writes.length)await read.pause();
    return {data};
   }});
   await h.ready;
   const old=joinButton(h),pending=old.onclick();
   await write.entered;
   const reload=h.el("reload").onclick();
   if(slowRead)await read.entered;
   else await reload;
   const button=joinButton(h);
   assert.equal(button.disabled,true);
   assert.equal(joinButton(h,1).disabled,false);
   await button.onclick();
   assert.equal(writes.length,1);
   const q=writes[0];
   assert.equal(!!q.delete,joined);
   assert.deepEqual({...(q.insert||q.filters)},{event_id:"first",user_id:"alice"});
   write.release();await pending;
   read.release();await reload;
   assert.equal(joinButton(h).textContent,joined?"Pridať sa":"Odhlásiť sa z aktivity");
   assert.equal(joinButton(h).disabled,false);
   assert.match(h.el("events").children[0].textContent,joined?/nie si prihlásený/:/účasť je potvrdená/);
   await old.onclick();
   assert.equal(writes.length,1);
   // A later independent read must still reflect external changes.
   member=joined;
   await h.el("reload").onclick();
   assert.equal(joinButton(h).textContent,joined?"Odhlásiť sa z aktivity":"Pridať sa");
  });
 }
}

test("a delayed participation confirmation cannot update a replacement session",async()=>{
 const write=gate();
 const h=inbox({events:favoriteEvents(),restored:true,participation:async q=>{
  if(!q.insert)return {data:[]};
  await write.pause();
  return {data:[{event_id:"first"}]};
 }});
 await h.ready;
 const pending=joinButton(h).onclick();await write.entered;
 h.switchTo("bob");await h.login("bob");
 const message=h.el("message").textContent;
 assert.equal(joinButton(h).disabled,false);
 write.release();await pending;
 assert.equal(joinButton(h).textContent,"Pridať sa");
 assert.equal(h.el("message").textContent,message);
});

test("a switch during participation verification prevents sending the old request",async()=>{
 const gateUser=gate();let armed=false;
 const h=inbox({events:favoriteEvents(),restored:true,beforeUser:async()=>{
  if(armed){armed=false;await gateUser.pause();}
 }});
 await h.ready;
 armed=true;
 const pending=joinButton(h).onclick();await gateUser.entered;
 h.switchTo("bob");await h.login("bob");
 gateUser.release();await pending;
 assert.ok(!h.queries.some(q=>q.table==="event_participants"&&(q.insert||q.delete)));
 assert.equal(joinButton(h).disabled,false);
});

for(const result of [{data:[]},{data:[{event_id:"second"}]},{error:Error("offline")}]){
 test("uncertain participation needs a new read: "+(result.error?.message||JSON.stringify(result.data)),async()=>{
  const write=gate();let writes=0;
  const h=inbox({events:favoriteEvents(),restored:true,participation:async q=>{
   if(!q.insert)return {data:[]};
   writes++;await write.pause();return result;
  }});
  await h.ready;
  const pending=joinButton(h).onclick();await write.entered;
  await h.el("reload").onclick();
  write.release();await pending;
  assert.equal(joinButton(h).disabled,true);
  assert.match(h.el("events").children[0].textContent,/Obnov zoznam/);
  await joinButton(h).onclick();
  assert.equal(writes,1);
  await h.el("reload").onclick();
  assert.equal(joinButton(h).disabled,false);
  assert.equal(joinButton(h).textContent,"Pridať sa");
 });
}

test("favorites persist by event ID, preserve local entries and do not write to the server",async()=>{
 const events=favoriteEvents(),storage=new Map([[aliceFavorites,'["local:demo"]']]);
 const h=inbox({events,storage});
 await h.login();
 const queryCount=h.queries.length;
 const original=favoriteButton(h);
 original.onclick();
 assert.equal(original.getAttribute("aria-pressed"),"true");
 assert.equal(storage.get(aliceFavorites),'["local:demo","event:first"]');
 assert.equal(h.queries.length,queryCount);
 events[0].title="Renamed";
 await h.el("reload").onclick();
 assert.equal(favoriteButton(h).getAttribute("aria-pressed"),"true");
 original.onclick();
 assert.equal(storage.get(aliceFavorites),'["local:demo","event:first"]');
});

test("switching accounts resets favorites and rejects clicks from a previous session",async()=>{
 const storage=new Map(),h=inbox({events:favoriteEvents(),storage});
 await h.login();
 const old=favoriteButton(h);
 old.onclick();
 h.el("favoritesOnly").checked=true;
 h.el("favoritesOnly").onchange();
 h.switchTo("bob");
 assert.equal(h.el("events").children.length,0);
 await h.login("bob");
 assert.equal(h.el("favoritesOnly").checked,false);
 assert.equal(favoriteButton(h).getAttribute("aria-pressed"),"false");
 old.onclick();
 assert.equal(storage.size,1);
 favoriteButton(h,1).onclick();
 assert.equal(storage.get("zazimo.favorites.v2:user:bob"),'["event:second"]');
 await h.login("alice");
 old.onclick();
 assert.equal(storage.get(aliceFavorites),'["event:first"]');
 assert.equal(favoriteButton(h,1).getAttribute("aria-pressed"),"false");
});

test("favorite filter follows storage changes and restores focus after removing the last heart",async()=>{
 const storage=new Map(),h=inbox({events:favoriteEvents(),storage});
 await h.login();
 const filter=h.el("favoritesOnly");
 filter.checked=true;filter.onchange();
 assert.ok(h.el("events").children.every(card=>card.hidden));
 assert.match(h.el("favoriteStatus").textContent,/žiadne/);
 storage.set(aliceFavorites,'["event:second"]');
 h.storageChanged("zazimo.favorites.v2:user:bob");
 assert.ok(h.el("events").children.every(card=>card.hidden));
 h.storageChanged(aliceFavorites);
 assert.deepEqual(h.el("events").children.map(card=>card.hidden),[true,false]);
 const selected=favoriteButton(h,1);
 selected.focus();selected.onclick();
 assert.equal(h.document.activeElement,filter);
 assert.equal(storage.get(aliceFavorites),"[]");
 storage.set(aliceFavorites,'["event:first"]');
 h.storageChanged(aliceFavorites);
 storage.clear();h.storageChanged(null);
 assert.ok(h.el("events").children.every(card=>card.hidden));
});

test("a stale heart cannot undo a save in another tab or overwrite unreadable storage",async()=>{
 const storage=new Map(),h=inbox({events:favoriteEvents(),storage});
 await h.login();
 storage.set(aliceFavorites,'["event:first","event:second"]');
 favoriteButton(h).onclick();
 assert.equal(storage.get(aliceFavorites),'["event:first","event:second"]');
 storage.set(aliceFavorites,"broken");
 favoriteButton(h).onclick();
 assert.equal(storage.get(aliceFavorites),"broken");
 assert.match(h.el("favoriteStatus").textContent,/nepodarilo uložiť/);
 h.storageChanged(aliceFavorites);
 assert.ok(favoriteButton(h).disabled);
 assert.ok(h.el("events").children.every(card=>!card.hidden));
 storage.delete(aliceFavorites);h.storageChanged(aliceFavorites);
 assert.ok(!favoriteButton(h).disabled);
 storage.set=()=>{throw Error("quota");};
 favoriteButton(h).onclick();
 assert.equal(favoriteButton(h).getAttribute("aria-pressed"),"false");
 assert.match(h.el("favoriteStatus").textContent,/nepodarilo uložiť/);
});

test("two tabs queue favorites under the same account key and merge the latest list",async()=>{
 const names=[],storage=new Map(),hold=gate();
 let tail=hold.pause();
 const locks={request(name,save){
  names.push(name);
  tail=tail.then(save);
  return tail;
 }};
 const open=()=>inbox({events:favoriteEvents(),storage,locks,restored:true});
 const a=open(),b=open();
 await Promise.all([a.ready,b.ready]);
 const pending=[favoriteButton(a).onclick(),favoriteButton(b,1).onclick()];
 assert.deepEqual(names,[aliceFavorites,aliceFavorites]);
 assert.equal(storage.size,0);
 // A main-app tab updates the same list while both beta tabs are waiting.
 storage.set(aliceFavorites,'["local:demo","event:first"]');
 a.storageChanged(aliceFavorites);
 await b.el("reload").onclick();
 hold.release();
 await Promise.all(pending);
 assert.equal(storage.get(aliceFavorites),'["local:demo","event:first","event:second"]');
 assert.equal(favoriteButton(b,1).getAttribute("aria-pressed"),"true");
});

for(const next of ["alice","bob"]){
 test("a queued favorite cannot write after signing back in as "+next,async()=>{
  const hold=gate(),storage=new Map();
  let requested;
  const locks={async request(name,save){requested=name;await hold.pause();return save();}};
  const h=inbox({events:favoriteEvents(),storage,locks,restored:true});
  await h.ready;
  const pending=favoriteButton(h).onclick();
  assert.equal(requested,aliceFavorites);
  h.switchTo(null);await h.login(next);
  hold.release();await pending;
  assert.equal(storage.size,0);
  assert.equal(favoriteButton(h).getAttribute("aria-pressed"),"false");
  assert.equal(h.el("favoriteStatus").textContent,"");
 });
}

test("a rejected lock never writes unlocked or reports an old error to another session",async()=>{
 const hold=gate(),storage=new Map();
 let requested;
 const locks={async request(name){requested=name;await hold.pause();throw Error("lock denied");}};
 const h=inbox({events:favoriteEvents(),storage,locks,restored:true});
 await h.ready;
 const pending=favoriteButton(h).onclick();
 assert.equal(requested,aliceFavorites);
 h.switchTo("bob");await h.login("bob");
 hold.release();await pending;
 assert.equal(h.el("favoriteStatus").textContent,"");
 await favoriteButton(h).onclick();
 assert.match(h.el("favoriteStatus").textContent,/nepodarilo uložiť/);
 assert.equal(storage.size,0);
 assert.equal(favoriteButton(h).getAttribute("aria-pressed"),"false");
});
