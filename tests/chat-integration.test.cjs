const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');

test('inline application scripts compile without starting the app', () => {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.some(m => m[1].includes('function loadMessages(')));
  scripts.forEach((m, i) => new vm.Script(m[1], {filename: 'index.html script ' + i}));
});

test('visible chat timer requests periodic refreshes and skips hidden tabs', () => {
  const start = html.indexOf('messageRefreshTimer=setInterval(');
  const end = html.indexOf(';document.getElementById("messagesPanel").scrollIntoView', start);
  assert.ok(start >= 0 && end > start);
  const calls = [];
  let tick;
  const document = {hidden:true};
  const session = {user:{id:'viewer'}};
  vm.runInNewContext(html.slice(start, end), {
    document, session,
    setInterval(fn, ms) { assert.equal(ms, 15000); tick = fn; },
    loadConversationOverview: periodic => calls.push(['overview', periodic]),
    loadMessages: periodic => calls.push(['thread', periodic])
  });
  tick();
  assert.equal(calls.length, 0);
  document.hidden = false;
  tick();
  assert.deepEqual(calls, [['overview', true], ['thread', true]]);
  session.user = null;
  tick();
  assert.equal(calls.length, 2);
});
