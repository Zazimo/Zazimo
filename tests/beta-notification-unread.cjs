const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const source=fs.readFileSync(path.join(__dirname,"..","beta","index.html"),"utf8");

function inbox({disabled=false,failCount=false,rows=[],beforeList=async()=>{}}={}){
 class Node{
  constructor(){this.hidden=false;this.checked=false;this.children=[];this.textContent="";}
  replaceChildren(){this.children=[];this.textContent="";}
  append(n){this.children.push(n);}
 }
 const els=new Map();
 const el=k=>{if(!els.has(k))els.set(k,new Node());return els.get(k);};
 const document={createElement:()=>new Node()};
 const queries=[];
 let uid="alice";
 const db={auth:{getUser:async()=>({data:{user:uid?{id:uid}:null}})},from(table){
  const q={table,columns:"",filters:{},sort:[],max:Infinity};
  queries.push(q);
  const chain={
   select(columns,opts){q.columns=columns;q.opts=opts;return this;},
   eq(k,v){q.filters[k]=v;return this;},
   is(k,v){q.filters[k]=v;return this;},
   order(k,opts){q.sort.push([k,opts.ascending]);return this;},
   limit(n){q.max=n;return this;},
   update(values){q.update=values;return this;},
   async maybeSingle(){
    if(table==="notification_preferences")return {data:{event_changes:!disabled}};
    const row=rows.find(x=>Object.entries(q.filters).every(([k,v])=>x[k]===v));
    if(row)Object.assign(row,q.update);
    return {data:row?{id:row.id}:null};
   },
   then(resolve,reject){
    const run=async()=>{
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
 const start=source.indexOf("let notificationVersion=0;");
 const end=source.indexOf("let signingIn=false;",start);
 assert.ok(start>=0&&end>start);
 const load=new Function("db","el","document","say",source.slice(start,end)+"\nreturn loadNotifications;")(db,el,document,()=>{});
 return {el,queries,load,switchTo:newId=>{uid=newId;},messages:()=>el("notifications").children.map(n=>n.textContent)};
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
 h.el("unreadNotificationsOnly").checked=true;
 await h.load();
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
 let entered,release;
 const loading=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});
 const h=inbox({rows:fixture(),beforeList:()=>{entered();return gate;}});
 const pending=h.load();
 await loading;
 h.switchTo("bob");
 release();
 await pending;
 assert.equal(h.messages().length,0);
});
