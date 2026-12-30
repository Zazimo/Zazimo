import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const source=html.slice(html.indexOf('let chatReadObserver='),html.indexOf('let messageLoadGeneration='))+
 html.slice(html.indexOf('document.addEventListener("visibilitychange",()=>{\n if(document.hidden){retireConversationOverview();'),html.indexOf('function closeChatLocations(){'));

test('returning to a tab requires fresh visibility before receipt',async()=>{
 let notify,change,loads=0,writes=0,locationsClosed=0,overviewRetired=0,overviewLoads=0;
 const card={dataset:{chatId:'42'}};
 const context={retireConversationOverview:()=>overviewRetired++,loadConversationOverview:()=>overviewLoads++,closeChatLocations:()=>locationsClosed++,session:{user:{id:'A'},access_token:'token'},loadMessages:()=>loads++,
 document:{hidden:false,addEventListener:(name,fn)=>change=fn,getElementById:()=>({value:'friend',classList:{contains:()=>false}})},
 IntersectionObserver:class{constructor(cb){notify=cb} observe(){} unobserve(){} disconnect(){}},
 messageCache:[],refreshUnreadBadge:()=>{},api:async()=>writes++};
 runInNewContext(source,context);
 const watch=()=>context.watchChatReads({children:[card],contains:()=>true},[{id:42,recipient_id:'A'}],'A','friend','token');
 const entries=[{target:card,isIntersecting:true,intersectionRect:{width:100,height:40},boundingClientRect:{height:40}}];
 watch();
 context.document.hidden=true;change();await notify(entries);
 assert.equal(locationsClosed,1);assert.equal(overviewRetired,1);
 context.document.hidden=false;change();await notify(entries);
 assert.equal(loads,1);assert.equal(overviewLoads,1);assert.equal(writes,0);
 watch();await notify(entries);assert.equal(writes,1);
});