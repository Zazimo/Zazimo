import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const source=html.slice(html.indexOf('async function api(path'),html.indexOf('let profileRefreshFlight'))+'\n'+html.slice(html.indexOf('let chatReadObserver='),html.indexOf('let messageLoadGeneration='));
for(const scenario of ['switch','unchanged','hidden','blocked']){
 test('read receipt waiting for refresh: '+scenario,async()=>{
  let release,notify;
  const sent=[],card={dataset:{chatId:'42'}};
  const context={
   API:'',logoutInProgress:false,session:{user:{id:'A'},access_token:'first',refresh_token:'refresh',expires_at:1},
   sessionRefreshPromise:new Promise(resolve=>release=resolve),
   document:{hidden:false,getElementById:()=>({value:'friend',classList:{contains:()=>false}})},
   IntersectionObserver:class{constructor(cb){notify=cb} observe(){} unobserve(){} disconnect(){}},
   headers:token=>({token}),messageCache:[],refreshUnreadBadge:()=>{},
   fetch:async(path,options)=>{sent.push(options.headers.token);return {ok:true,json:async()=>null}}
  };
  runInNewContext(source,context);
  const blockedIds=[];
  context.watchChatReads({children:[card],contains:()=>true},[{id:42,recipient_id:'A'}],'A','friend','first',()=>!blockedIds.includes('friend'));
  const pending=notify([{target:card,isIntersecting:true,intersectionRect:{width:100,height:40},boundingClientRect:{height:40}}]);
  if(scenario==='switch'){context.stopChatReads();context.session={user:{id:'B'},access_token:'second'}}
  if(scenario==='hidden')context.document.hidden=true;
  if(scenario==='blocked')blockedIds.push('friend');
  release();
  await pending;
  assert.deepEqual(sent,scenario==='unchanged'?['first']:[]);
 });
}

test('a timed-out photo request detaches from refresh without blocking another caller',async()=>{
 let release,checks=0;
 const sent=[],controller=new AbortController();
 const context={
  API:'',logoutInProgress:false,session:{user:{id:'A'},access_token:'old',refresh_token:'refresh',expires_at:1},
  sessionRefreshPromise:new Promise(resolve=>release=resolve),
  headers:token=>({token}),
  fetch:async(path,options)=>{sent.push([path,options.headers.token]);return {ok:true,json:async()=>[]}}
 };
 runInNewContext(source,context);
 const quota='/rest/v1/rpc/my_event_chat_photo_quota';
 const outcome=context.api(quota,{method:'POST',signal:controller.signal},()=>{checks++;return true})
  .then(()=>'sent',error=>error);
 const other=context.api('/rest/v1/event_chat_messages');
 controller.abort();
 const first=await Promise.race([outcome,new Promise(resolve=>setImmediate(()=>resolve('still waiting')))]);
 context.session={...context.session,access_token:'new',expires_at:Date.now()/1000+3600};
 release();
 await Promise.all([other,outcome]);
 assert.equal(first,controller.signal.reason);
 assert.equal(checks,0,'a cancelled attempt must never reserve a request ID');
 assert.deepEqual(sent,[['/rest/v1/event_chat_messages','new']]);
});

test('already cancelled calls start neither token renewal nor a request',async()=>{
 const controller=new AbortController();
 controller.abort();
 const context={
  API:'',logoutInProgress:false,session:{user:{id:'A'},access_token:'old',refresh_token:'refresh',expires_at:1},
  sessionRefreshPromise:null,headers:()=>({}),fetch:async()=>assert.fail('unexpected fetch')
 };
 runInNewContext(source,context);
 await assert.rejects(context.api('/rest/v1/rpc/my_event_chat_photo_quota',{signal:controller.signal}),
  error=>error===controller.signal.reason);
 assert.equal(context.sessionRefreshPromise,null);
});

test('a renewal for a different account cannot send the pending photo',async()=>{
 const requests=[];
 const context={
  API:'',logoutInProgress:false,session:{user:{id:'A'},access_token:'old',refresh_token:'refresh',expires_at:1},
  sessionRefreshPromise:null,headers:()=>({}),setSession:()=>assert.fail('wrong user installed'),
  fetch:async path=>{
   requests.push(path);
   return {ok:true,json:async()=>({user:{id:'B'},access_token:'new',refresh_token:'next'})};
  }
 };
 runInNewContext(source,context);
 await assert.rejects(context.api('/functions/v1/activity-chat-photo',{method:'POST'}),
   /Session changed during refresh/);
 assert.deepEqual(requests,['/auth/v1/token?grant_type=refresh_token']);
 assert.equal(context.session.user.id,'A');
});
