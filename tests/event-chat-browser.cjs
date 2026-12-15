// Run with Playwright and Chromium installed: node tests/event-chat-browser.cjs
// The app and every service request are served from local or synthetic data.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

async function check(browser, width) {
  const page = await browser.newPage({viewport:{width, height:844}, locale:'de-DE', serviceWorkers:'block'});
  page.setDefaultTimeout(7500);
  const errors = [], writes = [];
  let offline = false;
  const message = n => ({
    id:n, author_id:'someone', body:'Test message ' + n,
    created_at:new Date(Date.UTC(2026, 10, 4, 12, 0, n)).toISOString()
  });
  const rows = Array.from({length:15}, (_, i) => message(15 - i));
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.href === 'https://zazimo.test/') {
      return route.fulfill({path:path.join(__dirname, '..', 'index.html')});
    }
    if (url.pathname === '/rest/v1/event_chat_messages') {
      return offline ? route.abort() : route.fulfill({json:rows});
    }
    if (url.pathname === '/rest/v1/event_chat_reads') {
      writes.push({method:req.method(), at:req.postDataJSON().read_at});
      return route.fulfill({json:[]}); // An existing receipt needs a conditional update.
    }
    if (url.pathname.startsWith('/rest/v1/')) return route.fulfill({json:[]});
    return route.abort();
  });
  await page.goto('https://zazimo.test/');
  const nextUpdate = () => page.waitForResponse(r =>
    new URL(r.url()).pathname === '/rest/v1/event_chat_reads' && r.request().method() === 'PATCH');
  const first = nextUpdate();
  await page.evaluate(() => {
    session = {user:{id:'viewer'}};
    openEventChat({id:'trip', name:'Trip', organizer_id:'host'});
  });
  await first;
  const chat = page.locator('dialog[data-event-chat]');
  const list = chat.getByRole('log');
  const refresh = () => chat.getByRole('button', {name:'Aktualisieren', exact:true}).evaluate(button => button.onclick());
  const warning = chat.locator('p[role="status"]');
  const position = await list.evaluate(node => {
    node.scrollTop = node.scrollHeight - node.clientHeight - 40;
    return node.scrollTop;
  });
  assert.ok(position > 0);
  await chat.locator('textarea').fill('Unsent draft');
  offline = true;
  await refresh();
  assert.ok(await warning.textContent());
  assert.equal(await list.locator('article').count(), 15);
  offline = false;
  rows.unshift(message(16));
  await refresh();
  assert.equal(await warning.textContent(), '');
  assert.equal(await list.locator('article').count(), 16);
  assert.equal(await chat.locator('textarea').inputValue(), 'Unsent draft');
  assert.equal(await list.evaluate(node => node.scrollTop), position);
  assert.deepEqual(writes.map(r => r.method), ['POST', 'PATCH']);
  const update = nextUpdate();
  await list.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await update;
  assert.equal(writes.at(-1).at, message(16).created_at);
  rows.shift();
  await refresh();
  assert.equal(writes.length, 3);
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Event chat scroll and recovery passed at ' + width + 'px');
}

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    for (const width of [390, 1280]) await check(browser, width);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
