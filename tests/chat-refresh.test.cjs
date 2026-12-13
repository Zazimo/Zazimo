const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
const start = html.indexOf('let messageLoadGeneration');
const end = html.indexOf('document.getElementById("messagesOpen")', start);
assert.ok(start >= 0 && end > start);

function element() {
  return {
    children: [], text: '',
    append(...items) { this.children.push(...items); },
    replaceChildren() { this.children = []; this.text = ''; },
    querySelectorAll() { return []; },
    set textContent(value) { this.replaceChildren(); this.text = value; },
    get textContent() { return this.text + this.children.map(x => x.textContent).join(''); }
  };
}
function chat() {
  const calls = [];
  const nodes = {
    messageThread: element(), messageLoadStatus: element(),
    messageRecipient: { value: 'A' }, messagesPanel: { classList: { contains: () => false } }
  };
  const session = { user: { id: 'me' }, access_token: 'one' };
  const load = vm.runInNewContext(html.slice(start, end) + '\nloadMessages', {
    session, publicProfiles: [], presenceAvatar: element,
    document: { getElementById: id => nodes[id], createElement: element, createTextNode: textContent => ({textContent}) },
    api(url, options) {
      const request = Promise.withResolvers();
      calls.push({ ...request, url, options });
      return request.promise;
    }
  });
  return { ...nodes, session, load, calls };
}
const row = (sender_id, body, read_at = 'read') => ({ id: body, sender_id, recipient_id: 'me', body, read_at });
test('refresh failure followed by identical data keeps the conversation', async () => {
  const c = chat();
  const data = [row('A', 'hello')];
  for (const result of [data, null, data]) {
    const pending = c.load();
    if (result) c.calls.at(-1).resolve(result);
    else c.calls.at(-1).reject(Error('offline'));
    await pending;
    assert.match(c.messageThread.textContent, /hello/);
    assert.equal(Boolean(c.messageLoadStatus.textContent), !result);
  }
});
test('late unread response cannot replace another contact or mark messages read', async () => {
  const c = chat();
  const old = c.load();
  c.messageRecipient.value = 'B';
  const current = c.load();
  c.calls[1].resolve([row('B', 'current')]);
  await current;
  c.calls[0].resolve([row('A', 'old', null)]);
  await old;
  assert.equal(c.calls.length, 2);
  assert.match(c.messageThread.textContent, /current/);
});
test('expired session errors stay invisible', async () => {
  const c = chat();
  const pending = c.load();
  const before = c.messageThread.textContent + c.messageLoadStatus.textContent;
  c.session.access_token = 'two';
  c.calls[0].reject(Error('expired'));
  await pending;
  assert.equal(c.messageThread.textContent + c.messageLoadStatus.textContent, before);
});
test('failed read receipt preserves rendered messages', async () => {
  const c = chat();
  const pending = c.load();
  c.calls[0].resolve([row('A', 'incoming', null)]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(c.calls[1].options.method, 'PATCH');
  c.calls[1].reject(Error('offline'));
  await pending;
  assert.match(c.messageThread.textContent, /incoming/);
});
test('older poll failure cannot hide a newer result', async () => {
  const c = chat();
  const first = c.load();
  const second = c.load();
  c.calls[1].resolve([row('A', 'new')]);
  await second;
  c.calls[0].reject(Error('timeout'));
  await first;
  assert.match(c.messageThread.textContent, /new/);
  assert.equal(c.messageLoadStatus.textContent, '');
});
