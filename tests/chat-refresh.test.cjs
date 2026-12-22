const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
const identityStart = html.indexOf('async function readVisibleIdentities(');
const identityEnd = html.indexOf('function openEventChat(', identityStart);
assert.ok(identityStart >= 0 && identityEnd > identityStart);
const authors = html.slice(identityStart, identityEnd);
const start = html.indexOf('let chatReadObserver=');
const end = html.indexOf('document.addEventListener("visibilitychange"', start);
assert.ok(start >= 0 && end > start);

function element() {
  return {
    children: [], text: '', dataset:{}, scrollTop:0,scrollHeight:100,clientHeight:100,
    contains(card){return this.children.includes(card);},
    getBoundingClientRect:()=>({left:0,right:240,top:0,bottom:50,width:240,height:50}),
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; this.text = ''; },
    querySelectorAll() { return []; },
    set textContent(value) { this.replaceChildren(); this.text = value; },
    get textContent() { return this.text + this.children.map(x => x.textContent).join(''); }
  };
}
function chat(clock = Date) {
  const calls = [];let observe;
  const nodes = {
    messageThread: element(), messageLoadStatus: element(),
    messageRecipient: { value: 'A' }, messagesPanel: { classList: { contains: () => false } }
  };
  const session = { user: { id: 'me' }, access_token: 'one' };
  const load = vm.runInNewContext(authors + html.slice(start, end) + '\nloadMessages', {
    performance, AbortController, setTimeout, clearTimeout, avatarAccountEpoch: 0, logoutInProgress: false,
    Date: class extends Date {static now(){return clock.now();}}, session, publicProfiles: [], presenceAvatar: element,
    blockedIds:[],messageCache:[],chatText:()=>"retry",currentLanguage:"sk",refreshUnreadBadge:()=>{},
    window:{innerHeight:500,innerWidth:500},
    IntersectionObserver:class {constructor(cb){observe=cb;}observe(){}unobserve(){}disconnect(){}},
    document: { getElementById: id => nodes[id], createElement: element, createTextNode: textContent => ({textContent}) },
    api(url, options) {
      const request = Promise.withResolvers();
      calls.push({ ...request, url, options });
      return request.promise;
    }
  });
  return { ...nodes, session, load, calls, visible(){
    const card=nodes.messageThread.children[0];
    return observe([{target:card,isIntersecting:true,intersectionRect:{width:230,height:50},boundingClientRect:{height:50}}]);
  } };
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
  await pending;
  const receipt=c.visible();
  assert.equal(c.calls[1].options.method, 'PATCH');
  c.calls[1].reject(Error('offline'));
  await receipt;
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
test('slow periodic requests finish before another poll starts for that contact', async () => {
  const c = chat();
  const first = c.load(true);
  const next = c.load(true);
  assert.equal(c.calls.length, 1);
  c.calls[0].resolve([row('A', 'slow')]);
  await Promise.all([first, next]);
  assert.match(c.messageThread.textContent, /slow/);
  const again = c.load(true);
  assert.equal(c.calls.length, 2);
  c.calls[1].resolve([]);
  await again;
});
test('pending poll allows another recipient to load immediately', async () => {
  const c = chat();
  const first = c.load(true);
  c.messageRecipient.value = 'B';
  const next = c.load(true);
  assert.equal(c.calls.length, 2);
  c.calls[1].resolve([row('B', 'second')]);
  await next;
  c.calls[0].resolve([]);
  await first;
  assert.match(c.messageThread.textContent, /second/);
});
test('stalled request can be retried after 45 seconds without losing the new request', async () => {
  let time = 0;
  const c = chat({now: () => time});
  const old = c.load(true);
  time = 45000;
  const retry = c.load(true);
  assert.equal(c.calls.length, 2);
  c.calls[0].reject(Error('timeout'));
  await old;
  time += 15000;
  const tick = c.load(true);
  assert.equal(c.calls.length, 2);
  c.calls[1].resolve([row('A', 'recovered')]);
  await Promise.all([tick, retry]);
  assert.match(c.messageThread.textContent, /recovered/);
});

test('polling does not replace a slow first fetch until retry time',async()=>{
  let t=0;
  const c=chat({now:()=>t});
  const first=c.load();
  for(t of [15000,30000,44999]){
    const tick=c.load(true);
    assert.equal(c.calls.length,1);
    await tick;
  }
  assert.equal(c.calls.length,1);
  c.calls[0].resolve([row('A','first visible')]);
  await first;
  assert.match(c.messageThread.textContent,/first visible/);
});

test('same contact can recover after a failed first load',async()=>{
  const c=chat();
  const first=c.load();
  c.calls[0].reject(Error('offline'));
  await first;
  assert.ok(c.messageLoadStatus.textContent);
  const retry=c.load(true);
  c.calls[1].resolve([row('A','back')]);
  await retry;
  assert.equal(c.messageLoadStatus.textContent,'');
  assert.match(c.messageThread.textContent,/back/);
});

test('an automatic retry leaves the first-load error visible until recovery',async()=>{
  const c=chat();
  const first=c.load();
  c.calls[0].reject(Error('offline'));
  await first;
  const warning=c.messageLoadStatus.textContent;
  assert.ok(warning);
  const retry=c.load(true);
  assert.equal(c.messageLoadStatus.textContent,warning);
  c.calls[1].resolve([row('A','recovered')]);
  await retry;
  assert.equal(c.messageLoadStatus.textContent,'');
  assert.match(c.messageThread.textContent,/recovered/);
});
