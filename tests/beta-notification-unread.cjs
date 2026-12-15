const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const source=fs.readFileSync(path.join(__dirname,"..","beta","index.html"),"utf8");

const vm=require("node:vm");
const script=new vm.Script(source.match(/<script>([\s\S]*?)<\/script>/)[1]);

function inbox({disabled=false,failCount=false,rows=[],beforeList=async()=>{},
 beforeWrite=async()=>{},failVerification=false,restored=false}={}){
 class Node{
  constructor(){this.hidden=false;this.checked=false;this.children=[];this.textContent="";}
  set textContent(text){this.text=text;this.children=[];}
  get textContent(){return this.text+this.children.map(n=>n.textContent).join("");}
  replaceChildren(){this.textContent="";}
  append(n){this.children.push(n);}
 }
 const els=new Map([...source.matchAll(/\bid="([^"]+)"/g)].map(m=>[m[1],new Node()]));
 const el=k=>els.get(k);
 const document={getElementById:el,createElement:()=>new Node()};
 const queries=[];
 let uid=restored?"alice":null,authChanged=()=>{},checks=0;
 const session=()=>uid?{user:{id:uid}}:null;
 const auth={
  async getUser(){
   if(++checks===2&&failVerification)return {data:{user:null},error:Error("offline")};
   return {data:{user:session()?.user}};
  },
  async getSession(){return {data:{session:session()}};},
  async signInWithPassword({email}){
   uid=email.split("@")[0];
   authChanged("SIGNED_IN",session());
   return {data:{session:session()}};
  },
  onAuthStateChange(fn){authChanged=fn;}
 };
 const db={auth,from(table){
  const q={table,columns:"",filters:{},sort:[],max:Infinity};
  queries.push(q);
  const chain={
   select(columns,opts){q.columns=columns;q.opts=opts;return this;},
   eq(k,v){q.filters[k]=v;return this;},
   is(k,v){q.filters[k]=v;return this;},
   gt(){return this;},
   order(k,opts={}){q.sort.push([k,opts.ascending]);return this;},
   limit(n){q.max=n;return this;},
   update(values){q.update=values;return this;},
   upsert(values){disabled=!values.event_changes;return Promise.resolve({error:null});},
   async maybeSingle(){
    if(table==="live_location_shares")return {data:null};
    if(table==="notification_preferences")return {data:{event_changes:!disabled}};
    assert.equal(table,"event_change_notifications");
    await beforeWrite();
    const row=rows.find(x=>Object.entries(q.filters).every(([k,v])=>x[k]===v));
    if(row)Object.assign(row,q.update);
    return {data:row?{id:row.id}:null};
   },
   then(resolve,reject){
    const run=async()=>{
     if(table==="events"||table==="event_participants")return {data:[]};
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
 const context=vm.createContext({document,window:{supabase:{createClient:()=>db}}});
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
 return {el,queries,load,login,ready,switchTo,messages:()=>el("notifications").children.map(n=>n.textContent)};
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
