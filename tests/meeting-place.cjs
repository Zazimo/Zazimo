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
  assert.ok(await page.locator('#placeQuery').isHidden());
  assert.ok(await page.locator('#placeManual').isHidden());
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

async function checkActivityMap(browser, width) {
  const { page, errors, mapRequests } = await meetingPage(browser, width);
  await page.addInitScript(() => {
    window.openedTargets = [];
    window.open = url => { window.openedTargets.push(String(url)); return null; };
    // Keep the real dialog and its event handlers, without fetching map tiles.
    window.L = {
      map(id) {
        const el = document.getElementById(id);
        return {
          setView() { return this; }, getZoom() { return 12; }, invalidateSize() {},
          remove() { el.onclick = null; },
          on(type, callback) {
            if (type === 'click') el.onclick = () => callback({
              target: this, latlng: { lat: 48.11111, lng: 11.22222 }
            });
            return this;
          }
        };
      },
      tileLayer: () => ({ addTo() { return this; } }),
      marker: () => ({ addTo() { return this; }, setLatLng() { return this; }, remove() {} })
    };
  });
  await page.route('https://nominatim.openstreetmap.org/search?*', route => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': 'https://zazimo.test' },
    json: [{ display_name: 'Testplatz', lat: '48.12345', lon: '11.23456' }]
  }));
  await page.goto('https://zazimo.test/');
  await page.locator('.hero button[onclick="showForm()"]').click();
  await page.fill('#name', 'Treffen am Kartenpunkt');
  await page.fill('#place', 'Alter Treffpunkt');
  await page.selectOption('#category', 'Sport');
  await page.fill('#date', '2099-01-06T15:00');
  await page.fill('#description', 'Test');

  // A guest without contacts can inspect a result and abandon the change.
  await page.click('#placeOnMap');
  assert.ok(await page.isVisible('#manualLocationDialog'));
  await page.fill('#locationQuery', 'Testplatz');
  await page.click('#locationLookup');
  await page.locator('#locationResults button', { hasText: 'Testplatz' }).click();
  assert.equal(await page.inputValue('#manualLat'), '48.12345');
  await page.click('#manualLocationCancel');
  assert.equal(await page.inputValue('#place'), 'Alter Treffpunkt');
  assert.equal(await page.inputValue('#placeMapsUrl'), '');

  await page.click('#placeOnMap');
  await page.click('#locationMap');
  assert.equal(await page.inputValue('#manualLat'), '48.11111');
  assert.equal(await page.inputValue('#manualLon'), '11.22222');
  await page.fill('#manualLat', '48.12345');
  await page.fill('#manualLon', '11.23456');
  await page.click('#manualLocationForm button[type=submit]');
  assert.ok(await page.locator('#manualLocationDialog').isHidden());
  const point = '48.12345,11.23456';
  const label = await page.inputValue('#place');
  assert.equal(label.replace(/\s/g, ''), point);
  const pin = new URL(await page.inputValue('#placeMapsUrl'));
  assert.equal(pin.origin + pin.pathname, 'https://www.google.com/maps/search/');
  assert.equal(pin.searchParams.get('query'), point);
  assert.equal(await page.evaluate(() => localStorage.getItem('zazimo.demo.activities.v1')), null);
  await page.click('#activityForm button[type=submit]');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('zazimo.demo.activities.v1')));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].place, label + '\n' + pin.href);
  assert.deepEqual(await page.evaluate(() => window.openedTargets), []);
  await page.reload();
  const card = page.locator('#activities article').filter({ hasText: 'Treffen am Kartenpunkt' });
  await card.getByRole('button', { name: 'Details ansehen' }).click();
  await page.click('#detailDirections');
  const targets = await page.evaluate(() => window.openedTargets);
  assert.equal(targets.length, 1);
  const route = new URL(targets[0]);
  assert.equal(route.origin + route.pathname, 'https://www.google.com/maps/dir/');
  assert.equal(route.searchParams.get('destination'), point);
  assert.deepEqual(mapRequests, []);
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Guest activity map, cancel, coordinates and directions passed at ' + width + 'px');
}

async function checkSuggestions(browser, width) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const html = source.replace('<meta name="zazimo-maps-browser-key" content="">',
    '<meta name="zazimo-maps-browser-key" content="simulated-key">');
  assert.ok(html !== source, 'Missing the empty Maps browser key placeholder');
  const { page, errors, mapRequests } = await meetingPage(browser, width, html);
  await page.addInitScript(() => {
    window.openedTargets = [];
    window.open = url => { window.openedTargets.push(String(url)); return null; };
    window.imports = [];
    class PlaceAutocompleteElement extends HTMLElement {
      constructor(options) {
        super();
        this.value = options.value;
      }
    }
    customElements.define('mock-place-autocomplete', PlaceAutocompleteElement);
    window.google = { maps: { importLibrary: async library => {
      window.imports.push(library);
      if (library !== 'places') throw new Error('Unexpected Maps library: ' + library);
      return { PlaceAutocompleteElement };
    } } };
  });
  const activate = async (target = '#placeQuery') => {
    await page.click(target);
    return page.locator('#placeWidget mock-place-autocomplete').elementHandle();
  };
  const select = (widget, prediction) => widget.evaluate((element, placePrediction) => {
    const event = new Event('gmp-select', { bubbles: true });
    event.placePrediction = placePrediction;
    element.dispatchEvent(event);
  }, prediction);
  const place = page.locator('#place');
  const maps = page.locator('#placeMapsUrl');
  const preview = page.locator('#placeMapsPreview');
  await page.goto('https://zazimo.test/');
  await page.locator('.hero button[onclick="showForm()"]').click();
  const query = page.locator('#placeQuery');
  assert.ok(await query.isVisible());
  assert.ok(await place.isHidden());
  assert.ok(await page.locator('#placeSuggestions').isHidden());
  assert.ok(await maps.isHidden());
  assert.deepEqual(await page.evaluate(() => window.imports), []);
  assert.deepEqual(mapRequests, []);
  const widget = await activate();
  assert.ok(await query.isHidden());
  assert.ok(await place.isHidden());
  assert.deepEqual(await page.evaluate(() => window.imports), ['places']);
  const placeId = 'ChIJtest_FAKE13';
  await select(widget, { placeId });
  const link = new URL(await maps.inputValue());
  assert.equal(link.searchParams.get('query_place_id'), placeId);
  assert.equal(await place.inputValue(), '');
  await place.fill('South entrance');
  const cancelled = await activate('#placeSuggestions');
  await page.click('#placeManual');
  await select(cancelled, { placeId: 'stale' });
  assert.equal(await place.inputValue(), 'South entrance');
  assert.equal(await maps.inputValue(), link.href);
  await select(await activate('#placeSuggestions'), { placeId: 'different' });
  assert.equal(await place.inputValue(), '', 'The previous entrance must not label a new place');
  await page.click('#discardActivityDraft');
  assert.equal(await maps.inputValue(), '');
  assert.ok(await query.isVisible());
  await page.click('#placeManual');
  await place.fill('München');
  await select(widget, { placeId }); // A late selection must not affect the new draft.
  assert.equal(await maps.inputValue(), '');
  assert.equal(await place.inputValue(), 'München');
  assert.equal(await preview.isVisible(), false);

  // The chosen place alone must suffice, even when the organizer supplies no label.
  const station = { placeId: 'ChIJtest_FAKE42', text: { text: 'Synthetic Station' } };
  await select(await activate('#placeSuggestions'), station);
  assert.equal(await place.inputValue(), '', 'A manual address must not override a new destination');
  assert.equal(await place.evaluate(field => field.required), false);
  assert.ok(await maps.isHidden());
  assert.ok(await preview.isVisible());
  const stationLink = new URL(await maps.inputValue());
  assert.equal(stationLink.searchParams.get('query_place_id'), station.placeId);
  assert.equal(await preview.getAttribute('href'), stationLink.href);
  assert.match(await page.innerText('#placeChosen'), /Synthetic Station/);
  await page.selectOption('#languageSelect', 'sk');
  assert.equal(await page.innerText('#placeMapsStatus'), 'Miesto je vybrané v Google Maps.');
  assert.equal(await maps.inputValue(), stationLink.href);
  await page.selectOption('#languageSelect', 'de');
  await page.click('#placeMapsClear');
  assert.equal(await maps.inputValue(), '');
  assert.equal(await page.textContent('#placeChosen'), '');
  assert.ok(await query.isVisible());
  assert.equal(await preview.isVisible(), false);

  const failed = await activate();
  await failed.evaluate(element => element.dispatchEvent(new Event('gmp-error')));
  assert.ok(await place.isVisible());
  assert.ok(await place.evaluate(field => field.required));
  await place.fill('Manual fallback');
  await page.click('#discardActivityDraft');
  await query.fill('Bahnhof');
  const active = await page.locator('#placeWidget mock-place-autocomplete').elementHandle();
  assert.equal(await active.evaluate(element => element.value), 'Bahnhof');
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /Bahnhof/);
  await page.fill('#name', 'Treffen am Bahnhof');
  await page.selectOption('#category', 'Sport');
  await page.fill('#date', '2099-01-05T15:00');
  await page.fill('#description', 'Test');
  await page.click('#activityForm button[type=submit]');
  assert.ok(await page.isVisible('#placeWidgetStatus'));
  assert.equal(await page.evaluate(() => localStorage.getItem('zazimo.demo.activities.v1')), null);
  await select(active, station);
  await page.click('#activityForm button[type=submit]');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('zazimo.demo.activities.v1')));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].name, 'Treffen am Bahnhof');
  assert.doesNotMatch(saved[0].place, /Synthetic Station/);
  assert.equal(new URL(saved[0].place.split('\n').pop()).searchParams.get('query_place_id'), station.placeId);
  const card = page.locator('#activities article').filter({ hasText: saved[0].name });
  assert.doesNotMatch(await card.innerText(), /https?:\/\/|query_place_id/);
  await card.getByRole('button', { name: 'Details ansehen' }).click();
  assert.deepEqual(await page.evaluate(() => window.openedTargets), []);
  await page.click('#detailDirections');
  const targets = await page.evaluate(() => window.openedTargets);
  assert.equal(targets.length, 1);
  const directions = new URL(targets[0]);
  assert.equal(directions.origin + directions.pathname, 'https://www.google.com/maps/dir/');
  assert.equal(directions.searchParams.get('destination_place_id'), station.placeId);
  assert.deepEqual(mapRequests, []);
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Simulated Google Places selection, draft isolation and directions passed at ' + width + 'px');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    for (const width of [1280, 390]) {
      await check(browser, width);
      await checkActivityMap(browser, width);
      await checkSuggestions(browser, width);
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
