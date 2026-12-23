import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const source = html.slice(html.indexOf('let chatReadObserver='), html.indexOf('let messageLoadGeneration='));

test('A to B to A ignores delayed visibility and stale receipt completion', async () => {
  const recipient = {value:'A'};
  const card = {dataset:{chatId:'42'}};
  const thread = {children:[card], contains: node => node === card};
  const message = {id:42, sender_id:'A', recipient_id:'viewer'};
  const entries = [{target:card,isIntersecting:true,intersectionRect:{width:120,height:50},boundingClientRect:{height:50}}];
  const writes = [];
  let callback, resolveWrite, badges = 0;
  const context = {
    session:{user:{id:'viewer'},access_token:'token'},
    document:{hidden:false,getElementById:id=>id==='messageRecipient'?recipient:{classList:{contains:()=>false}}},
    IntersectionObserver:class {
      constructor(fn){callback=fn}
      disconnect(){}
      observe(){}
      unobserve(){}
    },
    messageCache:[message],
    refreshUnreadBadge:()=>badges++,
    api:(path,options)=>new Promise(resolve=>{
      writes.push([path,options.method]);
      resolveWrite=resolve;
    })
  };
  runInNewContext(source,context);
  const watch = () => context.watchChatReads(thread,[message],'viewer','A','token');
  watch();
  const stale = callback;
  recipient.value='B';
  context.stopChatReads();
  await stale(entries);
  recipient.value='A';
  watch();
  await stale(entries);
  assert.equal(writes.length,0);
  const pending = callback(entries);
  assert.equal(writes.length,1);
  assert.equal(writes[0][1],'PATCH');
  assert.match(writes[0][0],/id=in\.\(42\)$/);
  recipient.value='B';
  context.stopChatReads();
  resolveWrite([{id:42, read_at:'2026-12-23T07:00:00Z'}]);
  await pending;
  assert.equal(message.read_at,undefined);
  assert.equal(badges,0);
});

test('only confirmed incoming receipts update the cache, omitted messages can retry', async () => {
  const stamp='2026-12-23T07:00:00Z';
  const incoming=id=>({id,sender_id:'A',recipient_id:'viewer',read_at:null});
  const conversation=[incoming('first'),incoming('second')];
  const cache=[...conversation.map(m=>({...m})),incoming('elsewhere')];
  const cards=conversation.map(m=>({dataset:{chatId:m.id}}));
  const thread={children:cards,contains:node=>cards.includes(node)};
  const entries=cards.map(target=>({target,isIntersecting:true,intersectionRect:{width:120,height:50},boundingClientRect:{height:50}}));
  const requests=[];
  let callback, response=[], badges=0;
  const context={
    session:{user:{id:'viewer'},access_token:'token'},
    document:{hidden:false,getElementById:()=>({value:'A',classList:{contains:()=>false}})},
    IntersectionObserver:class {
      constructor(fn){callback=fn}
      disconnect(){}
      observe(){}
      unobserve(){}
    },
    messageCache:cache,
    refreshUnreadBadge:()=>badges++,
    api:async(path,options)=>{
      requests.push({params:new URL(path,'https://zazimo.invalid').searchParams,options});
      return response;
    }
  };
  runInNewContext(source,context);
  const refresh=async()=>{
    context.watchChatReads(thread,conversation,'viewer','A','token');
    await callback(entries);
  };
  await refresh();
  assert.deepEqual(cache.map(m=>m.read_at),[null,null,null]);
  const {params,options}=requests[0];
  assert.equal(options.headers.Prefer,'return=representation');
  assert.equal(params.get('select'),'id,read_at');
  assert.equal(params.get('recipient_id'),'eq.viewer');
  assert.equal(params.get('sender_id'),'eq.A');
  assert.equal(params.get('read_at'),'is.null');
  assert.equal(params.get('id'),'in.(first,second)');
  response=[{id:'first',read_at:'invalid'},{id:'second',read_at:stamp},{id:'elsewhere',read_at:stamp}];
  await refresh();
  assert.deepEqual(cache.map(m=>m.read_at),[null,stamp,null]);
  conversation[1].read_at=stamp;
  response=[{id:'first',read_at:stamp}];
  await refresh();
  assert.equal(requests[2].params.get('id'),'in.(first)');
  assert.deepEqual(cache.map(m=>m.read_at),[stamp,stamp,null]);
  assert.equal(badges,3);
});
