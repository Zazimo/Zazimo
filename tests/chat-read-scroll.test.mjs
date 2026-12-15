import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const source=html.slice(html.indexOf('let chatReadObserver='),html.indexOf('let messageLoadGeneration='));
test('ignore stale intersections after scroll and mark only on return',async()=>{
 let notify,top=20,writes=0;
 const card={dataset:{chatId:'42'},getBoundingClientRect:()=>({top,bottom:top+50,height:50,left:0,right:100})};
 const context={window:{innerWidth:400,innerHeight:500},session:{user:{id:'A'},access_token:'token'},
 document:{hidden:false,getElementById:()=>({value:'friend',classList:{contains:()=>false}})},
 IntersectionObserver:class{constructor(cb){notify=cb} observe(){} unobserve(){} disconnect(){}},
 messageCache:[],refreshUnreadBadge:()=>{},api:async()=>writes++};
 runInNewContext(source,context);
 context.watchChatReads({children:[card],contains:()=>true,getBoundingClientRect:()=>({top:100,bottom:600,left:0,right:300})},[{id:42,recipient_id:'A'}],'A','friend','token');
 const entries=[{target:card,isIntersecting:true,intersectionRect:{width:100,height:50},boundingClientRect:{height:50}}];
 for(top of [20,510,495]){await notify(entries);assert.equal(writes,0)}
 top=120;await notify(entries);assert.equal(writes,1);
});