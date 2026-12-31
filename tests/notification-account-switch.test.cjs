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
const context={document:{getElementById:id=>nodes[id]},session:{user:{id:"A"}},AbortController,setTimeout,clearTimeout,avatarAccountEpoch:0,logoutInProgress:false,navigator:{onLine:true},performance:require("node:perf_hooks").performance,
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
  document:context.document,session,AbortController,setTimeout,clearTimeout,avatarAccountEpoch:0,logoutInProgress:false,navigator:{onLine:true},performance:require("node:perf_hooks").performance,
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

require("node:test")("notification refresh rejects a late response even when its timer has not fired",async()=>{
 const vm=require("node:vm");let mono=0,resolve,guard,headerCalled=false,readOptions,publication=0,errors=0;
 const ctx={document:context.document,session:{user:{id:"A"}},avatarAccountEpoch:0,logoutInProgress:false,navigator:{onLine:true},
  AbortController,setTimeout,clearTimeout,performance:{now:()=>mono},
  showNotificationError:()=>errors++,
  api(path,options,current,onHeaders){guard=current;readOptions=options;return new Promise(done=>{resolve=()=>{onHeaders({});done([]);};});},
  async performNotificationRefresh(user,active,request){await request("/rest/v1/example",{},null,()=>{headerCalled=true;});if(active())publication++;}
 };
 const app=vm.runInNewContext(schedule+"\n({refreshNotifications,retireNotificationRefresh})",ctx);
 const pending=app.refreshNotifications();
 assert.equal(guard(),true);assert.equal(readOptions.strictJson,true);assert.equal(readOptions.cache,"no-store");
 mono=20001;assert.equal(guard(),false);resolve();await pending;
 assert.equal(headerCalled,false);assert.equal(publication,0);assert.equal(errors,1);
});
require("node:test")("background retirement discards queued and noncooperative notification work; foreground can retry",async()=>{
 const vm=require("node:vm"),finish=[];let calls=0,published=0,errors=0;
 const ctx={document:{...context.document,hidden:false},session:{user:{id:"A"}},avatarAccountEpoch:0,logoutInProgress:false,navigator:{onLine:true},AbortController,setTimeout,clearTimeout,performance:require("node:perf_hooks").performance,
  showNotificationError:()=>errors++,
  async performNotificationRefresh(user,active){calls++;await new Promise(done=>finish.push(done));if(active())published++;}
 };
 const app=vm.runInNewContext(schedule+"\n({refreshNotifications,retireNotificationRefresh})",ctx);
 const old=app.refreshNotifications();await app.refreshNotifications();
 ctx.document.hidden=true;app.retireNotificationRefresh();await old;
 ctx.document.hidden=false;const fresh=app.refreshNotifications();assert.equal(calls,2);
 finish[0]();await new Promise(done=>setImmediate(done));assert.equal(published,0);assert.equal(errors,0);
 finish[1]();await fresh;assert.equal(published,1);
 ctx.navigator.onLine=false;await app.refreshNotifications();assert.equal(calls,2);
});
