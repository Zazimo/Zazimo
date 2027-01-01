const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const { setImmediate: settle } = require('node:timers/promises');

// Exercise the application's dialog, message loader and receipt writer together.
const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
const start = html.indexOf('function activityChatPhotos(');
const end = html.indexOf('function showEventMembers(', start);
assert.ok(start >= 0 && end > start);
const labelsStart = html.indexOf('function eventFileLabels(');
const labelsEnd = html.indexOf('\n}', labelsStart);
assert.ok(labelsStart >= 0 && labelsEnd > labelsStart && labelsEnd < start);
const fileLabels = html.slice(labelsStart, labelsEnd + 2);
const deadlines = html.slice(html.indexOf('async function readEventAttachmentMetadata('),
  html.indexOf('// Storage list rows are untrusted metadata'));
const openChat = fileLabels + '\n' + deadlines + '\n' + html.slice(start, end);
const stamp = n => '2026-12-15T12:15:00.12300' + n + '+00:00';
const message = n => ({id: n, author_id: 'friend', body: 'Message ' + n, created_at: stamp(n)});

class Element extends EventTarget {
  childNodes = [];
  style = {};
  dataset = {};
  isConnected = true;
  insertBefore(child, reference) {
    const index = this.childNodes.indexOf(reference);
    if(index < 0) throw Error('Missing reference element');
    this.childNodes.splice(index, 0, child);
  }
  textContent = '';
  clientHeight = 100;
  scrollHeight = 500;
  scrollTop = 0;
  setAttribute(name, value) { this[name] = value; }
  removeAttribute(name) { delete this[name]; }
  append(...children) { this.childNodes.push(...children); }
  replaceChildren(...children) { this.childNodes = children; }
  contains(target) { return this === target || this.childNodes.some(child => child.contains?.(target)); }
  querySelectorAll(selector) {
    assert.equal(selector, '[data-event-chat-pin]');
    const matches = [];
    const visit = node => {
      if (node.dataset && Object.hasOwn(node.dataset, 'eventChatPin')) matches.push(node);
      for (const child of node.childNodes ?? []) visit(child);
    };
    for (const child of this.childNodes) visit(child);
    return matches;
  }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event('close')); }
  remove() {}
}

function chat({write, messages, intercept, hidden = false} = {}) {
  const document = Object.assign(new EventTarget(), {
    hidden, body: new Element(), createElement: () => new Element()
  });
  const session = {user: {id: 'viewer'}, access_token:'fixture'};
  const state = {writes: [], notifications: 0, rows: [message(2), message(1)], document, session};
  const timers = new Map();
  state.expire = ms => {
    const timer = [...timers].find(([,delay]) => delay === ms)?.[0];
    assert.ok(timer, 'Expected a deadline of ' + ms);
    timers.delete(timer);
    timer();
  };
  state.timers = timers;
  const context = {
    performance, setTimeout(fn, ms) { timers.set(fn, ms); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    document, session, URLSearchParams, queueMicrotask, currentLanguage: "sk", navigator: {onLine: true},
    avatarAccountEpoch: 0, logoutInProgress: false, blockedIds: [], AbortController,
    console: {warn() {}}, recentChatReports: [], pendingChatReports: new Map(),
    publicProfiles: [], presenceAvatar: () => new Element(),
    setInterval(fn) { state.poll = fn; }, clearInterval() {},
    refreshNotifications() { state.notifications++; },
    async api(path, options = {}, canSend) {
      const url = new URL(path, 'https://zazimo.test');
      const result = intercept?.(url, options, canSend);
      if (result !== undefined) return result;
      if (url.pathname === '/rest/v1/event_chat_messages') return messages ? messages() : [...state.rows];
      if (url.pathname !== '/rest/v1/event_chat_reads') return [];
      if (canSend && !canSend()) throw Error('Context changed');
      const body = JSON.parse(options.body);
      const request = {url, body, method: options.method, prefer: options.headers?.Prefer, canSend};
      state.writes.push(request);
      return write ? write(request, state) : [body];
    }
  };
  runInNewContext(openChat + '\nopenEventChat({id:"trip",name:"Trip",organizer_id:"host"});', context);
  state.dialog = document.body.childNodes[0];
  state.list = state.dialog.childNodes.find(node => node.role === 'log');
  state.status = state.dialog.childNodes.find(node => node.role === 'status');
  state.bodies = () => state.list.childNodes.map(item => item.childNodes[2].textContent);
  return state;
}

test('chat includes both file actions and complete gallery labels for all six locales', async () => {
  const c = chat();
  await settle();
  const buttons = c.dialog.childNodes.map(n => n.textContent);
  assert.ok(buttons.includes('📎 Prílohy'));
  assert.ok(buttons.includes('Fotogaléria'));
  const labels = runInNewContext(fileLabels + '\neventFileLabels');
  for (const language of ['de','sk','cs','en','pl','hu']) {
    const values = labels(language);
    assert.ok(Object.values(values).every(value => typeof value === 'string' && value.trim()));
    assert.match(values.zipLimit, /25 MiB.*100 MiB/);
    assert.match(values.invalid, /25 MiB/);
    assert.notEqual(values.selectAll, values.deselect);
  }
  assert.deepEqual(labels('unknown'), labels('en'));
});

test('receipt failure leaves the chat readable and a later refresh retries once', async () => {
  const c = chat({write({body}, state) {
    if (state.writes.length === 1) throw Error('network down');
    return [body];
  }});
  await settle();
  assert.deepEqual(c.bodies(), ['Message 1', 'Message 2']);
  assert.equal(c.status.textContent, '');
  assert.equal(c.notifications, 0);
  assert.equal(c.writes.length, 1);
  assert.deepEqual(c.writes[0].body, {user_id:'viewer', event_id:'trip', read_at:stamp(2)});
  c.poll();
  await settle();
  assert.equal(c.notifications, 1);
  c.poll();
  await settle();
  assert.equal(c.writes.length, 2);
});

for (const scenario of ['close', 'switch']) {
  test('ignore late messages after ' + scenario, async () => {
    const pending = Promise.withResolvers();
    const c = chat({messages: () => pending.promise});
    if (scenario === 'close') c.dialog.close();
    else c.session.user.id = 'other';
    pending.resolve([message(3)]);
    await settle();
    assert.deepEqual(c.bodies(), []);
    assert.equal(c.writes.length, 0);
  });
}

test('a refresh keeps the reader above the bottom until they actually scroll down', async () => {
  const c = chat({hidden:true});
  await settle();
  assert.equal(c.writes.length, 0);
  c.list.scrollTop = 360; // 40px above the bottom
  c.document.hidden = false;
  c.document.dispatchEvent(new Event('visibilitychange'));
  c.rows.unshift(message(3));
  c.poll();
  await settle();
  assert.equal(c.list.scrollTop, 360);
  assert.equal(c.writes.length, 0);
  c.list.scrollTop = 400;
  c.list.dispatchEvent(new Event('scroll'));
  await settle();
  assert.deepEqual(c.writes.map(w => w.body.read_at), [stamp(3)]);
});

test('one pending write coalesces later messages and never rewinds after deletion', async () => {
  const pending = Promise.withResolvers();
  const c = chat({write: () => pending.promise});
  await settle();
  for (const n of [3, 4]) {
    c.rows.unshift(message(n));
    c.poll();
    await settle();
  }
  assert.equal(c.writes.length, 1);
  assert.equal(c.bodies().at(-1), 'Message 4');
  pending.resolve([{read_at:stamp(2)}]);
  await settle();
  assert.deepEqual(c.writes.map(w => w.body.read_at), [stamp(2), stamp(4)]);
  c.rows.shift();
  c.poll();
  await settle();
  assert.equal(c.bodies().at(-1), 'Message 3');
  assert.equal(c.writes.length, 2);
});

test('a receipt created by another tab can only be advanced for this user and event', async () => {
  const c = chat({write: () => []});
  await settle();
  assert.equal(c.writes.length, 2);
  const [insert, update] = c.writes;
  assert.equal(insert.method, 'POST');
  assert.match(insert.prefer, /resolution=ignore-duplicates/);
  assert.match(insert.prefer, /return=representation/);
  assert.equal(update.method, 'PATCH');
  assert.deepEqual(Object.fromEntries(update.url.searchParams), {
    user_id:'eq.viewer', event_id:'eq.trip', read_at:'lt.' + stamp(2)
  });
  assert.deepEqual(update.body, {read_at:stamp(2)});
  assert.equal(update.canSend(), true);
  c.session.user.id = 'other';
  assert.equal(update.canSend(), false);
});

test('closing during a pending insert prevents a follow-up write and notification refresh', async () => {
  const pending = Promise.withResolvers();
  const c = chat({write: () => pending.promise});
  await settle();
  c.dialog.close();
  pending.resolve([]);
  await settle();
  assert.equal(c.writes.length, 1);
  assert.equal(c.notifications, 0);
});

test('failed polling preserves messages and position, then clears the warning on recovery', async () => {
  let offline = false;
  const c = chat({messages: () => {
    if (offline) throw Error('unavailable');
    return [message(2), message(1)];
  }});
  await settle();
  c.list.scrollTop = 320;
  offline = true;
  c.poll();
  await settle();
  assert.ok(c.status.textContent);
  assert.deepEqual(c.bodies(), ['Message 1', 'Message 2']);
  assert.equal(c.list.scrollTop, 320);
  offline = false;
  c.poll();
  await settle();
  assert.equal(c.status.textContent, '');
  assert.equal(c.list.scrollTop, 320);
  assert.equal(c.writes.length, 1);
});

// A failed write must not be retried while the reader is hidden or above the end.
test('failed receipt waits for visible chat end before retry', async () => {
  const c = chat({write({body}, state) {
    if (state.writes.length === 1) throw Error('network down');
    return [body];
  }});
  await settle();
  assert.equal(c.writes.length, 1);
  c.document.hidden = true;
  c.list.dispatchEvent(new Event('scroll'));
  await settle();
  c.list.scrollTop = 320;
  c.document.hidden = false;
  c.document.dispatchEvent(new Event('visibilitychange'));
  await settle();
  assert.equal(c.writes.length, 1);
  c.list.scrollTop = 400;
  c.list.dispatchEvent(new Event('scroll'));
  await settle();
  assert.equal(c.writes.length, 2);
  assert.equal(c.notifications, 1);
  assert.deepEqual(c.bodies(), ['Message 1', 'Message 2']);
});

for (const stage of ['messages','pins','coordinators','pinned message','fallback']) {
  test('a stalled ' + stage + ' read releases the queued activity chat refresh and ignores late data', async () => {
    let hang = false, lateSignal, requests = 0;
    const pending = Promise.withResolvers();
    const c = chat({intercept(url, {signal}) {
      const messages = url.pathname.endsWith('/event_chat_messages');
      const pin = url.pathname.endsWith('/event_chat_pins');
      if (messages && !url.searchParams.has('id')) requests++;
      if (!hang) return;
      if (stage === 'pinned message' && pin) return [{message_id: 1}];
      if (stage === 'fallback' && messages && url.searchParams.get('select').includes('event_chat_photos'))
        throw Object.assign(Error('no embed'), {postgrestCode:'PGRST200'});
      if ((messages && (stage === 'messages' || stage === 'fallback')) ||
          (stage === 'pins' && pin) || (stage === 'coordinators' && url.pathname.endsWith('/event_coordinators')) ||
          (stage === 'pinned message' && messages && url.searchParams.has('id'))) {
        lateSignal = signal;
        return pending.promise;
      }
    }});
    await settle();
    hang = true;
    c.poll();
    await settle();
    c.rows.unshift(message(3));
    c.poll(); // e.g. a confirmed upload asks for a refresh while the old read is stuck
    hang = false;
    c.expire(20000);
    await settle();
    assert.ok(lateSignal.aborted);
    assert.equal(requests, stage === 'fallback' ? 4 : 3);
    assert.deepEqual(c.bodies(), ['Message 1','Message 2','Message 3']);
    assert.equal(c.status.textContent, '');
    pending.resolve([message(1)]);
    await settle();
    assert.deepEqual(c.bodies(), ['Message 1','Message 2','Message 3']);
    assert.equal(c.timers.size, 0);
  });
}

test('closing the activity chat cancels a stalled metadata read without posting a receipt', async () => {
  let signal;
  const c = chat({intercept(url, options) {
    if (url.pathname.endsWith('/event_chat_pins')) {
      signal = options.signal;
      return new Promise(() => {});
    }
  }});
  await settle();
  c.dialog.close();
  await settle();
  assert.ok(signal?.aborted);
  assert.equal(c.writes.length, 0);
  assert.equal(c.timers.size, 0);
});

const reportHelperStart=html.indexOf('async function submitEventChatReport(');
const reportHelperEnd=html.indexOf('function openEventChat(',reportHelperStart);
const folderStart=html.indexOf('function validEventAttachmentFolder(');
const folderEnd=html.indexOf('\n}',folderStart)+2;
assert.ok(reportHelperStart>=0&&reportHelperEnd>reportHelperStart&&folderStart>=0);
const reportSource=html.slice(folderStart,folderEnd)+'\n'+deadlines+'\n'+html.slice(reportHelperStart,reportHelperEnd);
const reportHelper=runInNewContext(reportSource+'\nsubmitEventChatReport',{performance,AbortController,setTimeout,clearTimeout});
const reporter='44af9ae4-e03c-4903-b4df-0d7cb61e19a8', reportMessage='a4d6ff57-f7f2-4cbd-961f-9f69760853dc';
const uniqueReport='duplicate key value violates unique constraint "event_chat_reports_reporter_id_message_id_key"';
test('report delivery accepts only a successful write or exact reporter-message duplicate',async()=>{
 const calls=[];let error=null;
 const request=async(path,options,guard)=>{
  assert.ok(guard());assert.equal(path,'/rest/v1/event_chat_reports');assert.equal(options.method,'POST');
  assert.equal(options.headers.Prefer,'return=minimal');assert.equal(options.redirect,'error');
  assert.deepEqual(JSON.parse(options.body),{reporter_id:reporter,message_id:reportMessage,reason:'spam'});
  calls.push(path);if(error)throw error;
 };
 const submit=()=>reportHelper(reporter,reportMessage,'spam',new AbortController(),()=>true,request);
 assert.equal(await submit(),'saved');
 error=Object.assign(Error(uniqueReport),{status:409,postgresCode:'23505'});
 assert.equal(await submit(),'existing');
 for(const wrong of [
  Object.assign(Error(uniqueReport),{status:409}),
  Object.assign(Error(uniqueReport),{status:403,postgresCode:'23505'}),
  Object.assign(Error('different constraint'),{status:409,postgresCode:'23505'}),
  Object.assign(Error('foreign key'),{status:409,postgresCode:'23503'}),
  Error('network lost')
 ]){error=wrong;await assert.rejects(submit(),e=>e===wrong);}
 assert.equal(calls.length,7); // no hidden retries
});
test('report guard denies dispatch after retirement and rejects invalid identities and reasons',async()=>{
 let calls=0;const request=async()=>{calls++;};
 await assert.rejects(reportHelper(reporter,reportMessage,'other',new AbortController(),()=>false,request));
 await assert.rejects(reportHelper('wrong',reportMessage,'other',new AbortController(),()=>true,request));
 await assert.rejects(reportHelper(reporter,reportMessage,'wrong',new AbortController(),()=>true,request));
 assert.equal(calls,0);
});
test('report lost receipt does not replay; deliberate retry recognizes existing pair',async()=>{
 let posts=0,committed=false;
 const request=async()=>{
  ++posts;
  if(!committed){committed=true;throw Error('connection lost');}
  throw Object.assign(Error(uniqueReport),{status:409,postgresCode:'23505'});
 };
 const submit=()=>reportHelper(reporter,reportMessage,'spam',new AbortController(),()=>true,request);
 await assert.rejects(submit(),/connection lost/);assert.equal(posts,1);
 assert.equal(await submit(),'existing');assert.equal(posts,2);
});
