const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
function section(start, end) {
  const i = html.indexOf(start), j = html.indexOf(end, i);
  assert.ok(i >= 0 && j > i);
  return html.slice(i, j);
}
function setup(confirmation, refresh = () => {}, transport = {}) {
  const post = Promise.withResolvers();
  let serial = 0;
  const sent = [];
  const events = {};
  const nodes = {};
  const getElementById = id => nodes[id] ??= {
    value: '', textContent: '', querySelectorAll: () => [], replaceChildren() {},
    addEventListener(name, fn) { events[name] = fn; }
  };
  const field = getElementById('messageBody');
  const recipient = getElementById('messageRecipient');
  const session = {user:{id:'me'}};
  const noop = () => {};
  vm.runInNewContext(section('let messageDraftRecipient=', 'let messageLocationGeneration=') +
    section('const memberNotices=', 'const likeQuotaSelector=') +
    section('let messageSendPending=', 'document.getElementById("authOpen")'), {
    document: {getElementById}, session, blockedIds: [], blocksSnapshotKnown:true, blockWritePending:null, messageLoadGeneration:0, friendshipConnectionGeneration:0, friendshipBlockGeneration:0, currentLanguage:'sk',
    lastRenderedConversation:'',lastRenderedMessagesSignature:'',stopChatReads:noop,
    chatPhoto:null,chatPhotoFailed:false,preparingChatPhoto:false,invalidateMessageLocation:noop,
    navigator: {onLine:true},AbortController,
    setTimeout:transport.schedule||setTimeout,clearTimeout:transport.cancel||clearTimeout,
    crypto: {randomUUID: () => String(++serial)}, sendText: String, loadMessages: ()=>refresh("thread"),
    updateBlockButton: noop, refreshDailyQuotas: noop, loadConversationOverview: ()=>refresh("overview"),
    api: (url, opts, canSend) => {
      if(transport.request)return transport.request(url,opts,canSend);
      if(opts?.method!=='POST')return Promise.resolve(confirmation);
      assert.equal(canSend(),true);
      sent.push(JSON.parse(opts.body));
      return post.promise;
    }
  });
  const switchTo = id => { recipient.value = id; events.change({detail:{deferLoad:true}}); };
  const type = value => { field.value = value; events.input(); };
  switchTo('A');
  type('hello');
  const button={disabled:false};
  const submit = () => events.submit({preventDefault:noop,currentTarget:{querySelector:()=>button}});
  return {field, button, post, done:submit(), sent, submit, switchTo, type, session};
}
for (const mode of ['success','verified','unconfirmed']) {
  test('recipient switch during send: '+mode, async () => {
    const c = setup(mode === 'verified' ? [{body:'hello'}] : []);
    c.switchTo('B');
    c.type('hello');
    if (mode === 'success') c.post.resolve();
    else c.post.reject(Error('timeout'));
    await c.done;
    assert.equal(c.field.value, 'hello');
    c.switchTo('A');
    assert.equal(c.field.value, mode === 'unconfirmed' ? 'hello' : '');
    c.switchTo('B');
    assert.equal(c.field.value, 'hello');
  });
}
test('new edits survive a delayed send confirmation', async () => {
  const c = setup([]);
  c.type('new text');
  c.switchTo('B');
  c.post.resolve();
  await c.done;
  c.switchTo('A');
  assert.equal(c.field.value, 'new text');
});

test('uncertain retry keeps its ID even after sending to another contact', async () => {
  const c = setup([]);
  c.post.reject(Error('timeout'));
  await c.done;
  c.switchTo('B');
  c.type('hello');
  await c.submit();
  c.switchTo('A');
  await c.submit();
  assert.deepEqual(c.sent.map(m => m.id), ['1','2','1']);
  c.type('changed');
  await c.submit();
  assert.equal(c.sent[3].id, '3');
});
test('confirmed sends can be repeated intentionally with a fresh ID', async () => {
  const c = setup([]);
  c.post.resolve();
  await c.done;
  c.type('hello');
  await c.submit();
  assert.deepEqual(c.sent.map(m => m.id), ['1','2']);
});
function overview() {
  const requests = [];
  const summary = {textContent:'initial'};
  const session = {user:{id:'me'}, access_token:'one'};
  const load = vm.runInNewContext(section('let conversationOverviewGeneration=', 'const chatMessages=') + '\nloadConversationOverview', {
    session, document:{getElementById:()=>summary}, chatText:()=> 'error',
    updateMessageSummary:()=>{summary.textContent='updated';},
    api:()=>{const r=Promise.withResolvers();requests.push(r);return r.promise;}
  });
  return {load, requests, session, summary};
}
for(const failed of [false,true]) test('obsolete overview ignores '+(failed?'error':'success'),async()=>{
  const c=overview();
  const done=c.load();
  c.session.access_token='two';
  if(failed)c.requests[0].reject(Error('timeout'));
  else c.requests[0].resolve([]);
  await done;
  assert.equal(c.summary.textContent,'initial');
});
test('periodic overview lets slow loads finish and releases after failure',async()=>{
  const c=overview();
  const first=c.load(true);
  const tick=c.load(true);
  assert.equal(c.requests.length,1);
  c.requests[0].reject(Error('timeout'));
  await Promise.all([first,tick]);
  const next=c.load(true);
  c.requests[1].resolve([]);
  await next;
  assert.equal(c.summary.textContent,'updated');
});

for (const recovered of [false,true]) test('confirmed send frees the composer before stuck reads settle, recovered='+recovered, async()=>{
  const pending=[];
  const h=setup([{body:'hello'}],kind=>{
    const gate=Promise.withResolvers();
    pending.push({kind,...gate});
    return gate.promise;
  });
  assert.equal(h.button.disabled,true);
  await h.submit();
  assert.equal(h.sent.length,1);
  if(recovered)h.post.reject(Error('offline'));else h.post.resolve();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(pending.map(x=>x.kind),['overview','thread']);
  assert.equal(h.button.disabled,false);
  assert.equal(h.field.value,'');
  h.switchTo('B');
  h.type('next');
  const second=h.submit();
  assert.equal(h.sent.length,2);
  assert.equal(h.sent[1].recipient_id,'B');
  h.type('later draft');
  pending[0].reject(Error('timeout'));pending[1].resolve();
  await Promise.all([h.done,second]);
  assert.equal(h.field.value,'later draft');
  assert.equal(h.button.disabled,false);
  for(const entry of pending.slice(2))entry.resolve();
});

function stalledDelivery(stage){
  const timers=new Map(),posts=[],signals=[],stuck=Promise.withResolvers();
  let first=true;
  const h=setup([],()=>{},{schedule(fn,ms){timers.set(fn,ms);return fn;},cancel(fn){timers.delete(fn);},
    request(url,opts,canSend){
      signals.push(opts.signal);
      if(opts.method!=='POST')return stage==='lookup'?stuck.promise:Promise.resolve([]);
      if(first&&stage==='before dispatch'){
        first=false;
        return stuck.promise.then(()=>{if(canSend())posts.push(JSON.parse(opts.body));});
      }
      assert.equal(canSend(),true);
      posts.push(JSON.parse(opts.body));
      if(!first)return Promise.resolve();
      first=false;
      return stage==='lookup'?Promise.reject(Error("offline")):stuck.promise;
    }});
  return {h,posts,signals,stuck,timers};
}
for(const stage of ['before dispatch','after dispatch','lookup']){
 test('timeout during '+stage+' frees send and rejects a late response',async()=>{
  const {h,posts,signals,stuck,timers}=stalledDelivery(stage);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(timers.size,1);
  const [[expire,ms]]=timers;
  assert.equal(ms,stage==='lookup'?15000:45000);
  expire();
  await h.done;
  assert.equal(timers.size,0);
  assert.equal(h.button.disabled,false);
  assert.equal(h.field.value,'hello');
  assert.equal(signals.at(-1).aborted,true);
  await h.submit();
  assert.equal(h.field.value,'');
  assert.equal(timers.size,0);
  h.type('new draft');
  stuck.resolve([{body:'hello'}]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.field.value,'new draft');
  assert.deepEqual(posts.map(m=>m.id),stage==='before dispatch'?['2']:['1','1']);
 });
}

test('changing contacts forgets an unsent location pin, but preserves ordinary drafts',async()=>{
  const c=setup([]);
  c.post.resolve();
  await c.done;
  const pin='📍 Standort: 48.13714, -11.57540';
  c.type(pin);
  c.switchTo('A');
  assert.equal(c.field.value,pin);
  c.switchTo('B');
  assert.equal(c.field.value,'');
  c.type('📍 Standort: Hauptbahnhof');
  c.switchTo('A');
  assert.equal(c.field.value,'');
  c.switchTo('B');
  assert.equal(c.field.value,'📍 Standort: Hauptbahnhof');
  assert.equal(c.sent.length,1);
});
