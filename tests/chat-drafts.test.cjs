const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
function section(start, end) {
  const i = html.indexOf(start), j = html.indexOf(end, i);
  assert.ok(i >= 0 && j > i);
  return html.slice(i, j);
}
function setup(confirmation) {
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
    section('let messageSendPending=', 'document.getElementById("authOpen")'), {
    document: {getElementById}, session, blockedIds: [], navigator: {onLine:true},
    crypto: {randomUUID: () => String(++serial)}, sendText: String, loadMessages: noop,
    updateBlockButton: noop, refreshDailyQuotas: noop, loadConversationOverview: noop,
    api: (url, opts) => opts?.method === 'POST' ? (sent.push(JSON.parse(opts.body)), post.promise) : Promise.resolve(confirmation)
  });
  const switchTo = id => { recipient.value = id; events.change(); };
  const type = value => { field.value = value; events.input(); };
  switchTo('A');
  type('hello');
  const submit = () => events.submit({preventDefault:noop,currentTarget:{querySelector:()=>null}});
  return {field, post, done:submit(), sent, submit, switchTo, type, session};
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
