const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {runInNewContext} = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('chat read receipt uses an authenticated user and event identifier', () => {
  assert.match(html, /\/rest\/v1\/event_chat_reads/);
  assert.match(html, /user_id\s*:\s*user\s*,\s*event_id\s*:\s*a\.id/);
});

test('chat loading stops when dialog closes or account changes', () => {
  assert.match(html, /if\(!d\.open\|\|session\?\.user\?\.id!==user\)return/);
});

test('a failed event read keeps messages visible and retries only at the visible chat end', async () => {
  const start = html.indexOf('function openEventChat(');
  const end = html.indexOf('function showEventMembers(', start);
  assert.ok(start >= 0 && end > start);
  class Element extends EventTarget {
    style = {};
    childNodes = [];
    text = '';
    set textContent(value) { this.text = value; this.childNodes = []; }
    get textContent() { return this.text + this.childNodes.map(n => n.textContent).join(''); }
    clientHeight = 100;
    scrollHeight = 300;
    scrollTop = 0;
    setAttribute(name, value) { this[name] = value; }
    append(...items) { this.childNodes.push(...items); }
    replaceChildren(...items) { this.text = ''; this.childNodes = items; }
    showModal() { this.open = true; }
  }
  const document = Object.assign(new EventTarget(), {
    hidden: false, body: new Element(), createElement: () => new Element()
  });
  const latest = '2026-01-02T00:00:00Z';
  const failure = new Error('test receipt failure');
  const writes = [], warnings = [], unexpected = [];
  let refreshes = 0;
  async function api(url, options, canSend) {
    switch (url.split('?')[0]) {
      case '/rest/v1/event_chat_messages':
        return [
          {id: 2, author_id: 'friend', body: 'second message', created_at: latest},
          {id: 1, author_id: 'friend', body: 'first message', created_at: '2026-01-01T00:00:00Z'}
        ];
      case '/rest/v1/event_chat_mutes':
      case '/rest/v1/event_chat_pins':
      case '/rest/v1/event_coordinators':
        return [];
      case '/rest/v1/event_chat_reads':
        writes.push([options.method, JSON.parse(options.body), canSend()]);
        if (writes.length === 1) throw failure;
        return;
      default:
        unexpected.push(url);
        throw new Error('Unexpected request: ' + url);
    }
  }
  const open = runInNewContext(html.slice(start, end) + '\nopenEventChat', {
    document, api, session: {user: {id: 'viewer'}}, publicProfiles: [],
    pendingChatReports: new Map(), recentChatReports: new Set(),
    presenceAvatar: () => new Element(), setInterval: () => 1,
    console: {warn: (...args) => warnings.push(args)},
    refreshNotifications: () => refreshes++
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  open({id: 'walk', name: 'Walk'});
  await settle();
  const dialog = document.body.childNodes[0];
  const list = dialog.childNodes.find(node => node.role === 'log');
  const checkMessages = () => {
    assert.match(list.textContent, /first message.*second message/s);
    for (const node of dialog.childNodes.filter(node => node.role === 'status')) {
      assert.equal(node.textContent, '');
    }
  };
  const expected = ['POST', {user_id: 'viewer', event_id: 'walk', read_at: latest}, true];
  checkMessages();
  assert.deepEqual(writes, [expected]);
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].includes(failure));
  assert.equal(refreshes, 0);

  document.hidden = true;
  list.dispatchEvent(new Event('scroll'));
  await settle();
  list.scrollTop = 0;
  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  await settle();
  assert.equal(writes.length, 1);
  list.scrollTop = list.scrollHeight - list.clientHeight;
  list.dispatchEvent(new Event('scroll'));
  await settle();
  list.dispatchEvent(new Event('scroll'));
  await settle();
  assert.deepEqual(writes, [expected, expected]);
  assert.equal(refreshes, 1);
  checkMessages();
  assert.deepEqual(unexpected, []);
});
