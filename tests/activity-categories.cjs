// Run with Playwright and Chromium installed: node tests/activity-categories.cjs
// All requests are intercepted. No server, Supabase account or real data needed.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const checkHomeLocale = require('./home-locale.cjs');
const catalog = require('../data/interest-catalog.json');

assert.equal(catalog.some(group => group.id === 'archery'), false);
assert.deepEqual(catalog.flatMap(group => group.subcategories
  .filter(item => item.sk === 'Lukostreľba')
  .map(item => [group.id, item.de])), [['sport', 'Bogenschießen']]);

async function check(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 844 }, locale: 'de-DE', serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const errors = [];
  const writes = [];
  const feedRequests = [];
  const events = [
    { id: 'old', title: 'Alt', category: 'Lukostreľba', subcategory: null },
    { id: 'new', title: 'Neu', category: 'Sport', subcategory: 'Bogenschießen' },
    { id: 'other', title: 'Andere', category: 'Sport', subcategory: 'Tennis' }
  ].map(row => ({ ...row, starts_at: '2099-01-02T18:00:00Z', capacity: 10, organizer_id: 'host' }));
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === 'https://zazimo.test' && ['/', '/data/interest-catalog.json', '/activity-share.js'].includes(url.pathname)) {
      return route.fulfill({ path: path.join(__dirname, '..', url.pathname === '/' ? 'index.html' : url.pathname) });
    }
    if (url.pathname.startsWith('/rest/v1/')) {
      if (req.method() !== 'GET') writes.push(req.method() + ' ' + url.pathname);
      if (url.pathname === '/rest/v1/events') feedRequests.push(req.headers().authorization);
      return route.fulfill({ json: url.pathname === '/rest/v1/events' ? events : [] });
    }
    return route.abort();
  });
  const saved = { name: 'Lokal', place: 'Test', date: '2099-01-03T15:00', description: 'Test', category: 'Lukostreľba' };
  await page.addInitScript(row => {
    localStorage.setItem('zazimo.demo.activities.v1', JSON.stringify([row]));
    localStorage.setItem('zazimo.activity.draft.v2.guest', JSON.stringify(row));
  }, saved);
  await page.goto('https://zazimo.test/');
  const cards = page.locator('#activities article');
  const titles = async () => (await cards.locator('h3').allTextContents()).sort();
  // Guests see the demos and their own legacy draft, without requesting online activities.
  await cards.locator('h3').filter({ hasText: /^Lokal$/ }).waitFor();
  assert.deepEqual(await titles(), ['Darts Abend', 'Gemeinsame Wanderung', 'Lokal']);
  await page.locator('.hero button[onclick="showForm()"]').click();
  assert.equal(await page.inputValue('#category'), 'Sport');
  assert.equal(await page.inputValue('#subcategory'), 'Bogenschießen');
  assert.deepEqual(feedRequests, []);
  // Exercise the same filters against a mocked member's feed.
  await page.evaluate(async () => {
    session = { user: { id: 'viewer', email: 'viewer@example.invalid' }, access_token: 'test-viewer' };
    await refreshRemote();
  });
  assert.deepEqual(feedRequests, ['Bearer test-viewer']);
  await cards.locator('h3').filter({ hasText: /^Neu$/ }).waitFor();
  await page.selectOption('#categoryFilter', 'Sport');
  assert.deepEqual(await titles(), ['Alt', 'Andere', 'Darts Abend', 'Lokal', 'Neu']);
  await page.selectOption('#subcategoryFilter', 'Bogenschießen');
  assert.deepEqual(await titles(), ['Alt', 'Lokal', 'Neu']);
  await page.selectOption('#languageSelect', 'sk');
  assert.match(await page.textContent('#previewCategory'), /Šport · Lukostreľba/);
  assert.match(await page.textContent('#subcategoryFilter option:checked'), /^Lukostreľba$/);
  for (const pill of await cards.locator('.pill').allTextContents()) assert.match(pill, /Šport · Lukostreľba/);
  await page.selectOption('#languageSelect', 'de');
  assert.match(await page.textContent('#previewCategory'), /Sport · Bogenschießen/);
  assert.equal(await page.inputValue('#subcategoryFilter'), 'Bogenschießen');
  await page.selectOption('#languageSelect', 'sk');
  await page.selectOption('#category', 'Wandern');
  assert.equal(await page.inputValue('#subcategory'), '');
  assert.equal(await page.locator('#subcategory option[value="Bogenschießen"]').count(), 0);
  await page.selectOption('#categoryFilter', 'Wandern');
  assert.equal(await page.inputValue('#subcategoryFilter'), '');
  assert.deepEqual(await titles(), ['Spoločná túra']);
  await page.click('#resetActivityFilters');
  assert.equal(await page.locator('#category option, #categoryFilter option, #quickCategories button').filter({ hasText: /Bogenschießen|Lukostreľba/ }).count(), 0);
  const sport = page.locator('#subcategoryFilter optgroup[label="Šport"]');
  assert.equal(await sport.locator('option[value="Bogenschießen"]').count(), 1);
  assert.equal(await page.locator('#subcategoryFilter option[value="Bogenschießen"]').count(), 1);
  for (const term of ['lukostrelba', 'Bogenschießen']) {
    await page.fill('#activitySearch', term);
    assert.deepEqual(await titles(), ['Alt', 'Lokal', 'Neu']);
  }
  await page.fill('#activitySearch', '');
  await page.locator('#quickCategories button').filter({ hasText: /⚽ Šport$/ }).click();
  await page.selectOption('#subcategoryFilter', 'Bogenschießen');
  events[0].title = 'Aktualisiert';
  await page.evaluate(() => refreshActivityOccupancy());
  assert.deepEqual(await titles(), ['Aktualisiert', 'Lokal', 'Neu']);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('zazimo.demo.activities.v1'))), [saved]);
  // Return to the guest feed before saving. Only the local match should remain.
  await page.evaluate(async () => {
    session = null;
    await refreshRemote();
  });
  assert.deepEqual(await titles(), ['Lokal']);
  assert.deepEqual(feedRequests, ['Bearer test-viewer', 'Bearer test-viewer']);
  await page.fill('#name', 'Added');
  await page.selectOption('#category', 'Sport');
  await page.selectOption('#subcategory', 'Bogenschießen');
  await page.locator('#activityForm').evaluate(form => form.requestSubmit());
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('zazimo.demo.activities.v1')));
  assert.equal(stored.length, 2);
  assert.equal(stored[0].category, 'Sport');
  assert.equal(stored[0].subcategory, 'Bogenschießen');
  assert.deepEqual(stored[1], saved);
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Activity category checks passed at ' + width + 'px');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    for (const width of [1280, 390]) {
      await check(browser, width);
      await checkHomeLocale(browser, width);
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
