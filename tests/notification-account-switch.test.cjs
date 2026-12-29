const assert=require("node:assert/strict");
const html=require("node:fs").readFileSync(require.resolve("../index.html"),"utf8");
assert.match(html,/if\(previousUserId!==s\?\.user\?\.id\)\{resetNotificationView\(\)/);
const refresh=html.split("\n").find(line=>line.startsWith("async function performNotificationRefresh"));
const schedule=html.slice(html.indexOf("let notificationRefreshGeneration="),html.indexOf("const noticeMessages="));
const reset=html.slice(html.indexOf("function resetNotificationView"),html.indexOf("function syncNotifications"));
let release,requests=0;
const pending=new Promise(resolve=>release=resolve);
const bell={textContent:"🔔 4",setAttribute(k,v){this[k]=v}};
const list={textContent:"private",replaceChildren(){this.textContent=""}};
let hidden=false;
const nodes={notificationsOpen:bell,notificationsList:list,notificationsPanel:{classList:{add(k){hidden=k==="hidden"}}}};
const context={document:{getElementById:id=>nodes[id]},session:{user:{id:"A"}},AbortController,setTimeout,clearTimeout,
 syncNotificationPrefs:()=>pending,syncFriendReads:()=>{},notificationPrefs(){requests++;throw Error("stale refresh")}};
const app=require("node:vm").runInNewContext(`
${schedule}
${refresh}
${reset}
({refreshNotifications,resetNotificationView})`,context);
require("node:test")("discard old notifications even after switching A to B and back",async()=>{
 const old=app.refreshNotifications();
 app.resetNotificationView();
 context.session.user.id="B";
 assert.equal(hidden,true);
 assert.equal(list.textContent,"");
 assert.equal(bell.textContent,"🔔");
 assert.equal(bell["aria-label"],"Benachrichtigungen");
 app.resetNotificationView();
 context.session.user.id="A";
 list.textContent="fresh";
 release();
 await old;
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(requests,0);
 assert.equal(list.textContent,"fresh");
});

require("node:test")("new account starts immediately and owns its queued refresh",async()=>{
 const calls=[],finish=[];
 const session={user:{id:"A"}};
 const scheduler=require("node:vm").runInNewContext(`
 ${schedule}
 ${reset}
 ({refreshNotifications,resetNotificationView})`,{
  document:context.document,session,AbortController,setTimeout,clearTimeout,
  performNotificationRefresh(){
   calls.push(session.user.id);
   return new Promise(resolve=>finish.push(resolve));
  }
 });
 const old=scheduler.refreshNotifications();
 scheduler.resetNotificationView();
 session.user.id="B";
 const current=scheduler.refreshNotifications();
 assert.deepEqual(calls,["A","B"]);
 await scheduler.refreshNotifications();
 finish[0]();
 await old;
 await scheduler.refreshNotifications();
 assert.deepEqual(calls,["A","B"]);
 finish[1]();
 await current;
 assert.deepEqual(calls,["A","B","B"]);
 finish[2]();
 await new Promise(resolve=>setImmediate(resolve));
});
