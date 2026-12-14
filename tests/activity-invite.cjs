const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const source=fs.readFileSync(path.join(__dirname,"..","index.html"),"utf8");

function harness(respond,search="?event=fixture-2"){
 const begin=source.indexOf('const eventListColumns=');
 const end=source.indexOf('let remoteRefreshGeneration=',begin);
 const authBegin=source.indexOf('async function authenticate(');
 const authEnd=source.indexOf('\n',authBegin);
 assert.ok(begin>=0&&end>begin&&authBegin>=0&&authEnd>authBegin);
 const make=new Function('api','notice','status','dialog','location','shown',
  'let session; const navigator={onLine:true}; const currentLanguage="en";'+
  'const fields={authStatus:status,linkedActivityStatus:notice,eventDialog:dialog,email:{value:"fixture@example.invalid"},password:{value:"fixture"}};'+
  'const document={getElementById:id=>fields[id]}; const authText=key=>key; const refreshSocialFeed=()=>{}; const detachDevicePush=async()=>{};'+
  'const setSession=async next=>{if(session?.user?.id!==next?.user?.id)resetLinkedActivity();session=next;}; const showDetails=row=>{shown.push(row);dialog.open=true;};'+
  source.slice(begin,end)+'\n'+source.slice(authBegin,authEnd)+'\nreturn {authenticate,setSession,resolveLinkedActivity};');
 const calls=[],shown=[],notice={hidden:true},dialog={open:false},status={},location={search};
 const account={user:{id:"recipient"},access_token:"dummy"};
 const api=async p=>{calls.push(p);return p.startsWith("/auth/")?account:respond(p);};
 return {...make(api,notice,status,dialog,location,shown),account,calls,shown,notice,status,location};
}

test("fresh sign-in opens the exact shared activity without a poll",async()=>{
 const h=harness(async()=>[{id:"fixture-2",title:"Synthetic invite",capacity:4}]);
 await h.resolveLinkedActivity();
 assert.equal(h.calls.length,0);
 await h.authenticate("login");
 assert.equal(h.status.textContent,"Erfolgreich angemeldet.");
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
  await h.resolveLinkedActivity();
  assert.equal(h.shown.length,0);
  assert.equal(h.notice.hidden,false);
  assert.equal(h.notice.textContent,"This activity is unavailable.");
 }
});

test("sign-in without an invite does not fetch a linked activity",async()=>{
 const h=harness(async()=>[],"");
 await h.authenticate("login");
 assert.equal(h.calls.length,1);
});

test("account change drops a late response from the old session",async()=>{
 let finish;
 const h=harness(()=>new Promise(resolve=>{finish=resolve;}));
 await h.setSession(h.account);
 const pending=h.resolveLinkedActivity();
 await h.setSession(null);
 await h.setSession(h.account);
 finish([{id:"fixture-2",title:"Old session result"}]);
 await pending;
 assert.equal(h.shown.length,0);
 assert.equal(h.notice.hidden,true);
});

test("changed link drops an old response and transient failures can retry",async()=>{
 let finish,calls=0;
 const h=harness(()=>{if(++calls===1)return new Promise(resolve=>{finish=resolve;});if(calls===2)throw Error("temporary");return [{id:"fixture-3",title:"New link"}];});
 await h.setSession(h.account);
 const pending=h.resolveLinkedActivity();
 h.location.search="?event=fixture-3";
 finish([{id:"fixture-2",title:"Old link"}]);
 await pending;
 assert.equal(h.shown.length,0);
 await h.resolveLinkedActivity();
 assert.match(h.notice.textContent,/Could not load/);
 await h.resolveLinkedActivity();
 assert.deepEqual(h.shown.map(row=>row.id),["fixture-3"]);
});
