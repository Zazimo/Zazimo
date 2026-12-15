import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const source=html.slice(html.indexOf('let chatReadObserver='),html.indexOf('let messageLoadGeneration='));
test('overlapping refreshes, account switch and retry after network loss',async()=>{
 let notify;
 const requests=[],card={dataset:{chatId:'42'}};
 const context={
  session:{user:{id:'A'},access_token:'token'},
  document:{hidden:false,getElementById:()=>({value:'friend',classList:{contains:()=>false}})},
  IntersectionObserver:class{constructor(cb){notify=cb} observe(){} unobserve(){} disconnect(){}},
  messageCache:[],refreshUnreadBadge:()=>{},
  api:path=>new Promise((resolve,reject)=>requests.push({path,resolve,reject}))
 };
 runInNewContext(source,context);
 function refresh(viewer){
  context.session.user.id=viewer;
  context.watchChatReads({children:[card],contains:()=>true},[{id:42,recipient_id:viewer}],viewer,'friend','token');
  return notify([{target:card,isIntersecting:true,intersectionRect:{width:100,height:40},boundingClientRect:{height:40}}]);
 }
 const first=refresh('A');
 const duplicate=refresh('A');
 assert.equal(requests.length,1);
 await duplicate;
 const second=refresh('B');
 assert.equal(requests.length,2);
 assert.match(requests[1].path,/recipient_id=eq.B/);
 requests[0].reject(Error('offline'));
 requests[1].resolve();
 await Promise.all([first,second]);
 const retry=refresh('A');
 assert.equal(requests.length,3);
 assert.match(requests[2].path,/read_at=is.null/);
 requests[2].resolve();
 await retry;
});