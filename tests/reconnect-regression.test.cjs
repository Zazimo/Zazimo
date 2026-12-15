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
assert.match(handler, /if\(!navigator\.onLine\)return;await refreshRemote\(\)/, 'Do not refresh while offline');
assert.match(handler, /if\(!session\?\.user&&!logoutInProgress\)await restoreSession\(\)/, 'Restore session before refresh');
assert.match(handler, /if\(session\?\.user\?\.id!==viewer\)return/, 'Account changes must invalidate refresh');
assert.match(handler, /if\(!document\.getElementById\("messagesPanel"\)\.classList\.contains\("hidden"\)\)/, 'Do not refresh closed chat');
assert.match(handler, /Promise\.allSettled/, 'One failed secondary refresh must not cancel the others');
console.log('Reconnect regression checks passed');
