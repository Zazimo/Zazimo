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
    crypto: {randomUUID: () => 'mock'}, sendText: String, loadMessages: noop,
    updateBlockButton: noop, refreshDailyQuotas: noop, loadConversationOverview: noop,
    api: (url, opts) => opts?.method === 'POST' ? post.promise : Promise.resolve(confirmation)
  });
  const switchTo = id => { recipient.value = id; events.change(); };
  const type = value => { field.value = value; events.input(); };
  switchTo('A');
  type('hello');
  const done = events.submit({preventDefault:noop,currentTarget:{querySelector:()=>null}});
  return {field, post, done, switchTo, type, session};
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
