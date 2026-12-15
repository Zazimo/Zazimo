// Run with Playwright and Chromium installed: node tests/meeting-place.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

async function meetingPage(browser, width, html) {
  const page = await browser.newPage({
    viewport: { width, height: 844 }, locale: 'de-DE', serviceWorkers: 'block', reducedMotion: 'reduce'
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  const mapRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  // Intercept the whole context, including any unexpected popup navigations.
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    if (html && url.href === 'https://zazimo.test/') return route.fulfill({ contentType: 'text/html', body: html });
    if (url.origin === 'https://zazimo.test' && ['/', '/activity-share.js', '/data/interest-catalog.json'].includes(url.pathname)) {
      return route.fulfill({ path: path.join(__dirname, '..', url.pathname === '/' ? 'index.html' : url.pathname) });
    }
    if (['maps.app.goo.gl', 'maps.google.com', 'www.google.com', 'maps.googleapis.com'].includes(url.hostname)) mapRequests.push(url.href);
    return route.abort();
  });
  return { page, errors, mapRequests };
}

async function check(browser, width) {
  const { page, errors, mapRequests } = await meetingPage(browser, width);
  const storage = 'zazimo.demo.activities.v1';
  const legacy = { name: 'Stadtpark', place: 'Wien, Tor 2 & 3', date: '2099-01-03T15:00', category: 'Sport', description: 'Test' };
  await page.addInitScript(({ storage, legacy }) => {
    window.openedTargets = [];
    window.open = url => { window.openedTargets.push(String(url)); return null; };
    if (!localStorage.getItem(storage)) localStorage.setItem(storage, JSON.stringify([legacy]));
  }, { storage, legacy });
  const saved = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), storage);
  const opened = () => page.evaluate(() => window.openedTargets);
  const showForm = () => page.locator('.hero button[onclick="showForm()"]').click();
  const submit = () => page.locator('#activityForm button[type=submit]').click();
  const maps = page.locator('#placeMapsUrl');
  const preview = page.locator('a#placeMapsPreview');
  const label = 'München & Umgebung, Tor #2 + Süd';
  const shortLink = 'https://maps.app.goo.gl/ABcD3fGh7XyZ';
  await page.goto('https://zazimo.test/');
  await showForm();
  assert.ok(await page.locator('#place').evaluate(field => field.required));
  assert.equal(await page.locator('#placeSuggestions').count(), 1);
  assert.ok(await page.locator('#placeSuggestions').isHidden());
  assert.ok(await maps.isVisible());
  assert.equal(await maps.evaluate(field => field.required), false);
  // Synthetic paste, including the default text insertion unless the handler consumed it.
  await maps.evaluate((field, link) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', link);
    if (field.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))) {
      field.value = link;
      field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: link }));
    }
  }, 'https://www.google.com/maps/place/Marienplatz/');
  await page.waitForFunction(() => document.getElementById('place').value === 'Marienplatz');
  await page.click('#placeMapsClear');
  await page.fill('#name', 'Treffpunkt Süd');
  await page.fill('#place', label);
  await page.fill('#date', '2099-01-04T15:00');
  await page.selectOption('#category', 'Sport');
  await page.fill('#description', 'Test');
  assert.deepEqual(await opened(), []);
  assert.equal(await page.getAttribute('#placeMapsSearch', 'type'), 'button');
  await page.click('#placeMapsSearch');
  const targets = await opened();
  assert.equal(targets.length, 1);
  const search = new URL(targets[0]);
  if (search.origin === 'https://maps.google.com') {
    assert.equal(search.searchParams.get('q') ?? search.searchParams.get('query'), label);
  } else {
    assert.equal(search.origin + search.pathname, 'https://www.google.com/maps/search/');
    assert.equal(search.searchParams.get('api'), '1');
    assert.equal(search.searchParams.get('query'), label);
  }
  assert.deepEqual(await saved(), [legacy]);

  await maps.fill('https://maps.app.goo.gl.example.invalid/ABcD3fGh7XyZ');
  await submit();
  assert.equal(await maps.evaluate(field => field.validity.valid), false);
  assert.ok((await page.innerText('#placeMapsStatus')).trim());
  assert.equal(await preview.isVisible(), false);
  assert.deepEqual(await saved(), [legacy]);
  await maps.fill(shortLink);
  assert.ok(await preview.isVisible());
  assert.equal(await preview.getAttribute('href'), shortLink);
  await page.click('#placeMapsClear');
  assert.equal(await maps.inputValue(), '');
  assert.equal(await page.inputValue('#place'), label);
  assert.equal(await preview.isVisible(), false);
  assert.ok(await page.locator('#activityForm').evaluate(form => form.checkValidity()));
  await maps.fill(shortLink);
  assert.deepEqual(await opened(), targets);

  await page.reload();
  await showForm();
  await page.selectOption('#languageSelect', 'sk');
  assert.equal(await page.inputValue('#place'), label);
  assert.equal(await maps.inputValue(), shortLink);
  assert.ok(await preview.isVisible());
  assert.equal(await preview.getAttribute('href'), shortLink);
  await submit();
  const activities = await saved();
  assert.equal(activities.length, 2);
  assert.equal(activities[0].place, label + '\n' + shortLink);
  assert.deepEqual(activities[1], legacy);
  assert.deepEqual(await opened(), []);

  await page.reload();
  const cards = page.locator('#activities article');
  const activity = cards.filter({ hasText: 'Treffpunkt Süd' });
  const text = await activity.innerText();
  assert.ok(text.includes(label));
  assert.doesNotMatch(text, /maps\.app\.goo\.gl/);
  await activity.getByRole('button', { name: 'Zobraziť podrobnosti' }).click();
  assert.ok((await page.innerText('#detailMeta')).includes(label));
  assert.deepEqual(await opened(), []);
  await page.click('#detailDirections');
  assert.deepEqual(await opened(), [shortLink]);
  await page.click('#closeDetail');
  await page.selectOption('#languageSelect', 'de');
  await cards.filter({ hasText: legacy.name }).getByRole('button', { name: 'Details ansehen' }).click();
  await page.click('#detailDirections');
  const directions = await opened();
  assert.equal(directions.length, 2);
  const route = new URL(directions[1]);
  assert.equal(route.origin + route.pathname, 'https://www.google.com/maps/dir/');
  assert.equal(route.searchParams.get('destination'), legacy.place);
  assert.deepEqual(mapRequests, []);
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Meeting place checks passed at ' + width + 'px');
}

async function checkSuggestions(browser) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const html = source.replace('<meta name="zazimo-maps-browser-key" content="">',
    '<meta name="zazimo-maps-browser-key" content="simulated-key">');
  assert.ok(html !== source, 'Missing the empty Maps browser key placeholder');
  const { page, errors, mapRequests } = await meetingPage(browser, 390, html);
  await page.addInitScript(() => {
    window.open = () => { throw new Error('Suggestions should not open a window'); };
    class PlaceAutocompleteElement extends HTMLElement {}
    customElements.define('mock-place-autocomplete', PlaceAutocompleteElement);
    window.google = { maps: { importLibrary: async library => {
      if (library !== 'places') throw new Error('Unexpected Maps library: ' + library);
      return { PlaceAutocompleteElement };
    } } };
  });
  await page.goto('https://zazimo.test/');
  await page.locator('.hero button[onclick="showForm()"]').click();
  await page.fill('#place', 'South entrance');
  await page.click('#placeSuggestions');
  const widget = await page.locator('#placeWidget mock-place-autocomplete').elementHandle();
  const placeId = 'ChIJtest_FAKE13';
  const select = () => widget.evaluate((element, placeId) => {
    const event = new Event('gmp-select', { bubbles: true });
    event.placePrediction = { placeId };
    element.dispatchEvent(event);
  }, placeId);
  await select();
  const link = new URL(await page.inputValue('#placeMapsUrl'));
  assert.equal(link.searchParams.get('query_place_id'), placeId);
  assert.equal(await page.inputValue('#place'), 'South entrance');
  await page.click('#discardActivityDraft');
  assert.equal(await page.inputValue('#placeMapsUrl'), '');
  await page.fill('#place', 'North entrance');
  await select(); // A delayed event from the previous draft must not affect its replacement.
  assert.equal(await page.inputValue('#placeMapsUrl'), '');
  assert.equal(await page.inputValue('#place'), 'North entrance');
  assert.equal(await page.locator('#placeMapsPreview').isVisible(), false);
  assert.deepEqual(mapRequests, []);
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Simulated Google Places selection and draft isolation passed');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    for (const width of [1280, 390]) await check(browser, width);
    await checkSuggestions(browser);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
