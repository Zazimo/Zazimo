// Regression checks for connectivity recovery and stale session guards.
// Run: node tests/reconnect-regression.test.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const start = html.indexOf('let reconnectRefreshPending=false;');
assert.ok(start >= 0, 'Reconnect handler must exist');
const end = html.indexOf('if("serviceWorker" in navigator', start);
assert.ok(end > start, 'Reconnect handler must precede service-worker setup');
const handler = html.slice(start, end);
assert.match(handler, /if\(reconnectRefreshPending\)return/, 'Duplicate online events must be coalesced');
assert.match(handler, /reconnectRefreshPending=true/, 'Reconnect refresh must acquire lock');
assert.match(handler, /finally\{reconnectRefreshPending=false;\}/, 'Lock must release after failure');
assert.match(handler, /if\(!navigator\.onLine\)return;[\s\S]*?await refreshRemote\(\)/, 'Do not refresh while offline');
assert.doesNotMatch(handler, /restoreSession|localStorage|sessionStorage/, 'Reconnect must use only the open session');
assert.doesNotMatch(html, /(?:getItem|setItem)\(["']zazimo\.auth\.session/, 'Legacy credentials must not be used');
assert.match(handler, /if\(session\?\.user\?\.id!==viewer\)return/, 'Account changes must invalidate refresh');
assert.match(handler, /if\(!document\.getElementById\("messagesPanel"\)\.classList\.contains\("hidden"\)\)/, 'Do not refresh closed chat');
assert.match(handler, /Promise\.allSettled/, 'One failed secondary refresh must not cancel the others');


require('node:test')('one reconnect refreshes the open thread without waiting for the feed or overview',async()=>{
  let online;
  const calls=[];
  const gate=Promise.withResolvers();
  const context={
    session:{user:{id:'viewer'}},navigator:{onLine:false},
    window:{addEventListener:(name,fn)=>{if(name==='online')online=fn;}},
    document:{hidden:false,getElementById:()=>({classList:{contains:()=>false}})},
    refreshRemote:()=>{calls.push('feed');return gate.promise;},
    loadConversationOverview:()=>{calls.push('overview');return gate.promise;},
    loadMessages:()=>calls.push('thread'),
    refreshUnreadBadge(){},refreshSocialFeed(){},refreshMemberRecommendations(){}
  };
  require('node:vm').runInNewContext(handler,context);
  await online();
  assert.deepEqual(calls,[]);
  context.navigator.onLine=true;
  const first=online(), duplicate=online();
  assert.deepEqual(calls,['overview','thread','feed']);
  gate.resolve();
  await Promise.all([first,duplicate]);
  assert.deepEqual(calls,['overview','thread','feed']);
  context.document.hidden=true;
  await online();
  assert.deepEqual(calls,['overview','thread','feed','feed']);
});

require('node:test')('reconnecting as a guest never restores a cached account or opens a private chat', async () => {
  let online;
  const calls = [];
  const context = {
    session:null, logoutInProgress:false, navigator:{onLine:true},
    window:{addEventListener:(name, fn) => {if (name === 'online') online = fn;}},
    document:{hidden:false, getElementById:() => ({classList:{contains:()=>false}})},
    restoreSession(){calls.push('restore');},
    loadConversationOverview(){calls.push('overview');},
    loadMessages(){calls.push('messages');},
    refreshRemote(){calls.push('guest feed');},
    refreshUnreadBadge(){calls.push('badge');}
  };
  require('node:vm').runInNewContext(handler, context);
  await online();
  assert.equal(context.session,null);
  assert.deepEqual(calls,['guest feed']);
});
