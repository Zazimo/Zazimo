import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const source=html.slice(html.indexOf('async function ensureFreshSession('),html.indexOf('let profileRefreshFlight'))+'\n'+html.slice(html.indexOf('let chatReadObserver='),html.indexOf('let messageLoadGeneration='));
for(const scenario of ['switch','unchanged','hidden','blocked']){
 test('read receipt waiting for refresh: '+scenario,async()=>{
  let release,notify;
  const sent=[],card={dataset:{chatId:'42'}};
  const context={
   API:'',logoutInProgress:false,retryRefreshAt:0,session:{user:{id:'A'},access_token:'first',refresh_token:'refresh',expires_at:1},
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