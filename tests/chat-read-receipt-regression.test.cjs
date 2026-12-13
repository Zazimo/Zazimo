const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('chat read receipt uses an authenticated user and event identifier', () => {
  assert.match(html, /\/rest\/v1\/event_chat_reads/);
  assert.match(html, /user_id\s*:\s*user\s*,\s*event_id\s*:\s*a\.id/);
});

test('chat loading stops when dialog closes or account changes', () => {
  assert.match(html, /if\(!d\.open\|\|session\?\.user\?\.id!==user\)return/);
});

test('chat read receipt failures do not prevent message rendering', () => {
  assert.match(html, /event_chat_reads[\s\S]{0,350}\.catch\(\(\)=>\{\}\)/);
});
