// Run together with the activity filters in tests/activity-categories.cjs.
const assert = require('node:assert/strict');
const path = require('node:path');

module.exports = async function checkHomeLocale(browser, width) {
  const page = await browser.newPage({
    locale: 'de-DE', viewport: { width, height: 844 }, serviceWorkers: 'block', reducedMotion: 'reduce'
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // User content that happens to match filter labels must stay in the original language.
  const event = {
    id: 'guest-test', title: 'Heute', description: 'Morgen', location: 'München',
    category: 'Sport', starts_at: '2099-01-02T18:00:00Z', capacity: 10, organizer_id: 'host'
  };
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://zazimo.test' && ['/', '/activity-share.js', '/data/interest-catalog.json'].includes(url.pathname)) {
      return route.fulfill({ path: path.join(__dirname, '..', url.pathname === '/' ? 'index.html' : url.pathname) });
    }
    if (url.pathname.startsWith('/rest/v1/')) {
      return route.fulfill({ json: url.pathname === '/rest/v1/events' ? [event] : [] });
    }
    return route.abort();
  });
  const language = page.locator('#languageSelect');
  const cards = page.locator('#activities article');
  const titles = () => cards.locator('h3').allTextContents();
  const assertSlovak = async () => {
    await page.locator('#recommendations h3').waitFor();
    assert.equal(await language.inputValue(), 'sk');
    assert.equal(await page.innerText('#userState'), 'Režim hosťa');
    assert.equal(await page.innerText('#memberRecommendations h2'), 'Odporúčaní členovia');
    assert.match(await page.innerText('#recommendationsStatus'), /prihlás/i);
    assert.equal(await page.innerText('#activityToday'), 'Dnes');
    assert.equal(await page.innerText('#activityTomorrow'), 'Zajtra');
    assert.equal(await page.innerText('#resetActivityFilters'), 'Obnoviť filtre');
    assert.equal(await page.getAttribute('#activitySearch', 'aria-label'), 'Hľadať aktivity');
    assert.equal(await page.getAttribute('#sortOrder', 'aria-label'), 'Zoradiť podľa');
    assert.equal(await page.getAttribute('#backToTop', 'aria-label'), 'Späť hore');
    assert.equal(await page.innerText('#recommendations h3'), event.title);
    assert.deepEqual((await titles()).sort(), [event.title, 'Spoločná túra', 'Večer so šípkami'].sort());
    assert.match(await cards.filter({ hasText: event.title }).innerText(), /Morgen/);
    assert.equal(await cards.getByRole('button', { name: 'Zobraziť podrobnosti', exact: true }).count(), 3);
  };

  await page.goto('https://zazimo.test/');
  await page.locator('#recommendations h3').waitFor();
  assert.equal(await language.inputValue(), 'de');
  await language.selectOption('sk');
  await assertSlovak();
  await page.click('#themeToggle');
  assert.match(await page.innerText('#themeToggle'), /Tmavý režim/);
  await page.fill('#activityDateFrom', '2099-12-01');
  await page.fill('#activityDateTo', '2099-01-01');
  assert.match(await page.innerText('#activityDateWarning'), /Dátum konca/);
  await page.click('#resetActivityFilters');
  await page.fill('#activitySearch', 'spolocna tura');
  assert.deepEqual(await titles(), ['Spoločná túra']);
  await cards.getByRole('button', { name: 'Zobraziť podrobnosti' }).click();
  assert.equal(await page.innerText('#detailTitle'), 'Spoločná túra');
  assert.match(await page.innerText('#detailMeta'), /Mníchov/);
  assert.equal(await page.innerText('#detailAttendance'), 'Ukážková aktivita');
  await page.click('#closeDetail');
  await cards.locator('button.favorite').click();
  await page.fill('#activitySearch', '');
  await page.reload();
  await assertSlovak();
  await language.selectOption('de');
  assert.equal(await page.innerText('#memberRecommendations h2'), 'Empfohlene Mitglieder');
  assert.match(await page.innerText('#recommendationsStatus'), /Bitte anmelden/);
  assert.equal(await page.getAttribute('#activitySearch', 'aria-label'), 'Aktivitäten suchen');
  assert.equal(await page.innerText('#activityToday'), 'Heute');
  assert.equal(await page.innerText('#userState'), 'Gastmodus');
  const hike = cards.filter({ hasText: 'Gemeinsame Wanderung' });
  assert.equal(await hike.locator('button.favorite').getAttribute('aria-pressed'), 'true');
  assert.equal(await hike.getByRole('button', { name: 'Details ansehen' }).count(), 1);
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Home language checks passed at ' + width + 'px');
};
