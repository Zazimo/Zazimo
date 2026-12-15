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
  const message = {id:42, recipient_id:'viewer'};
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
  resolveWrite();
  await pending;
  assert.equal(message.read_at,undefined);
  assert.equal(badges,0);
});
