// Regression checks for asynchronous private-chat responses.
// Run: node tests/chat-race.test.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
assert.match(source, /let messageLoadGeneration=0/);
assert.match(source, /getElementById\("messageRecipient"\)\.addEventListener\("change",event=>\{stopChatReads\(\);messageLoadGeneration\+\+;const nextRecipient=/);
assert.match(source, /const generation=\+\+messageLoadGeneration/);
assert.match(source, /generation!==messageLoadGeneration/);
assert.match(source, /session\?\.user\?\.id!==viewer/);
assert.match(source, /session\?\.access_token!==accessToken/);
assert.match(source, /document\.getElementById\("messageRecipient"\)\.value!==other/);
assert.match(source, /document\.getElementById\("messagesPanel"\)\.classList\.contains\("hidden"\)/);


// Switching A -> B -> A must invalidate pending requests immediately.
// The recipient change handler increments messageLoadGeneration before loading.
const deferred = () => { let resolve; const promise = new Promise(r => resolve = r); return {promise, resolve}; };
async function simulate() {
  let generation = 0, viewer = 'alice', token = 'token-1', recipient = 'bob', visible = true, rendered = '';
  const load = async request => {
    const current = ++generation, originalViewer = viewer, originalToken = token, originalRecipient = recipient;
    const data = await request.promise;
    if (current !== generation || viewer !== originalViewer || token !== originalToken || recipient !== originalRecipient || !visible) return;
    rendered = data;
  };
  const old = deferred(), fresh = deferred();
  const first = load(old);
  recipient = 'carol';
  const second = load(fresh);
  fresh.resolve('carol messages'); await second;
  old.resolve('bob messages'); await first;
  assert.equal(rendered, 'carol messages', 'late previous contact must not overwrite current contact');
  const pending = deferred(); const third = load(pending);
  token = 'token-2'; pending.resolve('old session'); await third;
  assert.equal(rendered, 'carol messages', 'old session must not render');
  const hidden = deferred(); const fourth = load(hidden);
  visible = false; hidden.resolve('hidden panel'); await fourth;
  assert.equal(rendered, 'carol messages', 'hidden panel must not render');
  const switched = deferred(); const switchedLoad = load(switched);
  viewer = 'another-user'; switched.resolve('wrong account'); await switchedLoad;
  assert.equal(rendered, 'carol messages', 'response from previous account must not render');
  viewer = 'alice';
  const cleared = deferred(); const clearedLoad = load(cleared);
  recipient = ''; cleared.resolve('cleared recipient'); await clearedLoad;
  assert.equal(rendered, 'carol messages', 'cleared recipient must not render');
  recipient = 'carol';
  const revoked = deferred(); const revokedLoad = load(revoked);
  token = null; revoked.resolve('logged out response'); await revokedLoad;
  assert.equal(rendered, 'carol messages', 'logged-out response must not render');
  token = 'token-2';
  const reopened = deferred(); const reopenedLoad = load(reopened);
  visible = false;
  visible = true;
  recipient = 'bob';
  reopened.resolve('previously visible conversation'); await reopenedLoad;
  assert.equal(rendered, 'carol messages', 'response from closed conversation must not render after reopening another');
  recipient = 'carol';
  const sameContactOld = deferred(), sameContactNew = deferred();
  const oldPoll = load(sameContactOld), newPoll = load(sameContactNew);
  sameContactNew.resolve('newer same-contact poll'); await newPoll;
  sameContactOld.resolve('older same-contact poll'); await oldPoll;
  assert.equal(rendered, 'newer same-contact poll', 'out-of-order polling for same contact must be ignored');
  const sameTokenOld = deferred(); const staleTokenRequest = load(sameTokenOld);
  token = 'token-3';
  sameTokenOld.resolve('previous authentication token'); await staleTokenRequest;
  assert.equal(rendered, 'newer same-contact poll', 'token refresh must invalidate pending response');
  const failed = deferred();
  const pendingFailure = load(failed);
  failed.resolve('recovered after failed request'); await pendingFailure;
  assert.equal(rendered, 'recovered after failed request', 'subsequent valid fetch should recover');
  const switchedBackOld = deferred(); const switchedBackLoad = load(switchedBackOld);
  generation++; recipient = 'bob'; generation++; recipient = 'carol';
  switchedBackOld.resolve('stale ABA response'); await switchedBackLoad;
  assert.equal(rendered, 'recovered after failed request', 'A-B-A switch must invalidate old request');
  const invalidated = deferred(); const invalidatedLoad = load(invalidated);
  generation++;
  invalidated.resolve('cancelled on recipient change'); await invalidatedLoad;
  assert.equal(rendered, 'recovered after failed request', 'recipient change invalidation must discard pending response');
  const hiddenPoll = deferred(); const hiddenLoad = load(hiddenPoll);
  visible = false; hiddenPoll.resolve('poll while hidden'); await hiddenLoad;
  assert.equal(rendered, 'recovered after failed request', 'hidden chat must ignore poll response');
  visible = true;
  const logoutPoll = deferred(); const logoutLoad = load(logoutPoll);
  viewer = null; token = null; logoutPoll.resolve('response after logout'); await logoutLoad;
  assert.equal(rendered, 'recovered after failed request', 'logout must reject pending polling response');
  viewer = 'alice'; token = 'token-3';
  const accountOld = deferred(); const accountLoad = load(accountOld);
  viewer = 'different-account'; token = 'different-token';
  accountOld.resolve('other account private messages'); await accountLoad;
  assert.equal(rendered, 'recovered after failed request', 'account switch must not leak previous account messages');
  viewer = 'alice'; token = 'token-3';
  const contactOld = deferred(); const contactLoad = load(contactOld);
  recipient = 'bob'; generation++;
  contactOld.resolve('stale contact data'); await contactLoad;
  assert.equal(rendered, 'recovered after failed request', 'contact change must invalidate in-flight response');
  recipient = 'carol';
  const older = deferred(), newer = deferred();
  visible = true; const fifth = load(older), sixth = load(newer);
  newer.resolve('latest poll'); await sixth;
  older.resolve('stale poll'); await fifth;
  assert.equal(rendered, 'latest poll', 'slow polling result must not replace newer result');
}
simulate().then(() => console.log('Chat race regression checks passed')).catch(error => { console.error(error); process.exitCode = 1; });

 
// Exercise the actual overview implementation with simulated responses, not
// a second implementation. The lease helper covers delayed timeout callbacks.
const vm = require('node:vm');
const {test} = require('node:test');
test('conversation overview validates and retires requests before publishing', async () => {
  const section=(a,b)=>{const i=source.indexOf(a),j=source.indexOf(b,i);assert.ok(i>=0&&j>i);return source.slice(i,j);};
  let wall=0,mono=0,requests=[],renders=0,hidden=false;
  const panel={classList:{contains:()=>hidden}},summary={textContent:''};
  const context=vm.createContext({
    AbortController, setTimeout, clearTimeout, Date:{now:()=>wall,parse:Date.parse},performance:{now:()=>mono},
    session:{user:{id:'alice'},access_token:'one'},avatarAccountEpoch:1,logoutInProgress:false,navigator:{onLine:true},
    document:{hidden:false,getElementById:id=>id==='messagesPanel'?panel:summary},
    messageCache:[],chatText:()=> 'unavailable',updateMessageSummary:()=>{renders++;},
    api:(path,options,guard)=>{assert.ok(guard());const d=deferred();requests.push({path,options,guard,...d});return d.promise;}
  });
  vm.runInContext(section('async function readEventAttachmentMetadata(', '// Storage list rows are untrusted metadata.')+
    section('let conversationOverviewGeneration=0,overviewRequest=null;', 'const chatMessages='),context);
  const row=(id,peer='bob',viewer='alice')=>({id,sender_id:peer,recipient_id:viewer,created_at:'2026-12-30T12:00:00Z',read_at:null});
  const initial=context.loadConversationOverview();requests.at(-1).resolve([row('1')]);await initial;
  assert.equal(context.messageCache[0].id,'1');assert.equal(renders,1);
  assert.equal(requests[0].options.cache,'no-store');assert.equal(requests[0].options.strictJson,true);
  for(const malformed of [[row('x','bob','foreign')],[row('x'),row('x')],[{...row('x'),created_at:'invalid'}],Array.from({length:501},(_,i)=>row(String(i))),null]){
    const p=context.loadConversationOverview();requests.at(-1).resolve(malformed);await p;
    assert.equal(context.messageCache[0].id,'1');assert.equal(renders,1);assert.equal(summary.textContent,'unavailable');
  }
  const expired=context.loadConversationOverview();const old=requests.at(-1);
  // A monotonic deadline can pass even if the wall clock rolls backwards and
  // the real setTimeout callback has not yet fired.
  mono+=12001;wall-=100;old.resolve([row('expired')]);await expired;
  assert.equal(context.messageCache[0].id,'1');
  const pending=context.loadConversationOverview();const retired=requests.at(-1);
  const count=requests.length;await context.loadConversationOverview(true);assert.equal(requests.length,count);
  const next=context.loadConversationOverview();assert.equal(retired.options.signal.aborted,true);
  requests.at(-1).resolve([row('2')]);await next;retired.resolve([row('old')]);await pending;
  assert.equal(context.messageCache[0].id,'2');
  const rotated=context.loadConversationOverview();context.session.access_token='two';
  requests.at(-1).resolve([row('3')]);await rotated;assert.equal(context.messageCache[0].id,'3');
  const close=context.loadConversationOverview();const closed=requests.at(-1);hidden=true;context.retireConversationOverview();
  await close;closed.resolve([row('closed')]);hidden=false;assert.equal(context.messageCache[0].id,'3');
  const switched=context.loadConversationOverview();const wrong=requests.at(-1);
  context.avatarAccountEpoch++;context.session={user:{id:'carol'},access_token:'three'};context.retireConversationOverview();
  context.messageCache=[];await switched;wrong.resolve([row('previous')]);
  const fresh=context.loadConversationOverview();requests.at(-1).resolve([row('4','bob','carol')]);await fresh;
  assert.equal(context.messageCache[0].id,'4');
  context.navigator.onLine=false;const before=requests.length;await context.loadConversationOverview();assert.equal(requests.length,before);
});

test('unread badge keeps a valid count across interrupted and malformed reads', async () => {
  const section=(a,b)=>{const i=source.indexOf(a),j=source.indexOf(b,i);assert.ok(i>=0&&j>i);return source.slice(i,j);};
  let wall=0,mono=0,requests=[],count=0;
  const context=vm.createContext({
    AbortController,setTimeout,clearTimeout,Date:{now:()=>wall,parse:Date.parse},performance:{now:()=>mono},
    session:{user:{id:'alice'}},avatarAccountEpoch:1,logoutInProgress:false,navigator:{onLine:true},document:{hidden:false},
    syncMessageCount:value=>{count=value;},
    api:(path,options,guard)=>{assert.ok(guard());const d=deferred();requests.push({path,options,guard,...d});return d.promise;}
  });
  vm.runInContext(section('async function readEventAttachmentMetadata(', '// Storage list rows are untrusted metadata.')+
    section('let unreadBadgeGeneration=0,unreadBadgeFlight=null;', 'function updateMessageSummary()'),context);
  const load=()=>context.refreshUnreadBadge();
  const first=load();requests.at(-1).resolve([{id:'one'},{id:'two'}]);await first;assert.equal(count,2);
  assert.equal(requests[0].options.cache,'no-store');assert.equal(requests[0].options.strictJson,true);
  for(const rows of [null,[{id:'one'},{id:'one'}],[{}],Array.from({length:1001},(_,i)=>({id:String(i)}))]){
    const p=load();requests.at(-1).resolve(rows);await p;assert.equal(count,2);
  }
  const expired=load();const late=requests.at(-1);mono+=15001;wall-=100;late.resolve([]);await expired;assert.equal(count,2);
  const old=load(),retired=requests.at(-1);const fresh=load();assert.equal(retired.options.signal.aborted,true);
  requests.at(-1).resolve([{id:'three'}]);await fresh;retired.resolve([]);await old;assert.equal(count,1);
  const switched=load(),wrong=requests.at(-1);context.avatarAccountEpoch++;context.session={user:{id:'carol'}};
  context.retireUnreadBadge();count=0;await switched;wrong.resolve([{id:'previous'}]);assert.equal(count,0);
  const next=load();requests.at(-1).resolve([{id:'new-account'}]);await next;assert.equal(count,1);
  const hidden=load(),hiddenRequest=requests.at(-1);context.document.hidden=true;context.retireUnreadBadge();
  await hidden;hiddenRequest.resolve([]);assert.equal(count,1);
  const before=requests.length;await load();assert.equal(requests.length,before);
  context.document.hidden=false;context.navigator.onLine=false;await load();assert.equal(requests.length,before);
  context.navigator.onLine=true;const zero=load();requests.at(-1).resolve([]);await zero;assert.equal(count,0);
});
