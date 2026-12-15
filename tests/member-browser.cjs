'use strict';

// Run after installing Playwright and Chromium. No live accounts or network endpoints.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const html = readFileSync(join(__dirname, '../index.html'), 'utf8');

async function checkDirectory(browser, viewport) {
  const page = await browser.newPage({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.request().url() === 'https://app.invalid/'
    ? route.fulfill({ contentType: 'text/html', body: html })
    : route.abort());
  await page.addInitScript(() => {
    const uid = n => 'aaaabbbb-cccc-4ddd-8eee-' + String(n).padStart(12, '0');
    const profile = (n, display_name) => ({ id: uid(n), display_name, city: 'Rome', interests: ['Hiking'] });
    const demo = window.demo = {
      session: n => ({ user: { id: uid(n), email: n + '@example.invalid' }, access_token: 'fixture-' + n }),
      searches: [], sends: 0, likes: 0
    };
    const people = [profile(3, '  '), profile(3, 'Roma'), profile(4, 'Blocked')];
    window.fetch = async (url, opts = {}) => {
      const { pathname, searchParams } = new URL(url, location.href);
      const response = data => Response.json(data);
      if (pathname.endsWith('/profiles')) return response(searchParams.has('id') ? [] : people);
      if (pathname.endsWith('/user_blocks')) return response([{ blocked_id: uid(4) }]);
      if (pathname.endsWith('/is_platform_admin')) return response(false);
      if (pathname.endsWith('/premium_entitlements')) {
        if (demo.delayPremium) await new Promise(resolve => { demo.releasePremium = resolve; });
        return response([{ valid_until: '2099-01-01T00:00:00Z' }]);
      }
      if (pathname.endsWith('/search_members_advanced')) {
        demo.searches.push(JSON.parse(opts.body));
        if (demo.delaySearch) {
          await new Promise(resolve => { demo.releaseSearch = resolve; });
          return response([profile(7, 'Obsolete')]);
        }
        return response([...people, profile(1, 'Self')]);
      }
      if (pathname.endsWith('/direct_messages') && opts.method === 'POST') ++demo.sends;
      if (pathname.endsWith('/profile_photo_likes') && opts.method === 'POST') {
        ++demo.likes;
        throw new TypeError('Lost response');
      }
      if (pathname.endsWith('/profile_photo_likes')) return response(demo.likes ? [{ profile_id: uid(3) }] : []);
      if (pathname.endsWith('/my_daily_quotas')) return response({ premium: true });
      return response([]);
    };
  });
  await page.goto('https://app.invalid/');
  await page.evaluate(() => setSession(demo.session(1)));
  const click = id => page.evaluate(id => document.getElementById(id).click(), id);
  await click('peopleOpen');
  await page.waitForFunction(() => demo.searches.length === 1 && memberSearchResult !== null);
  const names = page.locator('#peopleResults h3');
  assert.deepEqual(await names.allTextContents(), ['Roma']);
  await page.evaluate(() => { document.getElementById('premiumPeopleFilters').open = true; });
  await page.locator('#premiumCity').fill('Rome');
  await page.waitForFunction(() => demo.searches.at(-1).premium_city === 'Rome');
  await click('peopleClose');
  const before = await page.evaluate(() => { demo.delayPremium = true; return demo.searches.length; });
  await click('peopleOpen');
  await page.waitForFunction(n => demo.releasePremium && demo.searches.length > n, before);
  assert.equal(await page.evaluate(() => demo.searches.at(-1).premium_city), 'Rome');
  await page.evaluate(() => { demo.delayPremium = false; demo.releasePremium(); });

  await page.evaluate(() => openMemberProfile({ ...publicProfiles.find(p => p.display_name === 'Roma'), avatar_path: 'fixture.jpg' }));
  const like = page.locator('dialog[data-member-profile-dialog] button[aria-pressed]');
  await like.click();
  await page.waitForFunction(() => document.querySelector('dialog[data-member-profile-dialog] button[aria-pressed="true"]'));
  assert.equal(await page.evaluate(() => demo.likes), 1);

  await page.context().setOffline(true);
  await page.waitForFunction(() => !navigator.onLine && document.getElementById('peopleStatus').textContent.includes('Offline'));
  assert.equal(await like.isDisabled(), true);
  await page.evaluate(() => {
    document.querySelector('dialog[data-member-profile-dialog]').close();
    document.getElementById('messageBody').value = 'offline draft';
    document.getElementById('messageForm').dispatchEvent(new Event('submit', { cancelable: true }));
  });
  await page.locator('#peopleSearch').fill('Roma');
  assert.deepEqual(await names.allTextContents(), ['Roma']);
  await page.context().setOffline(false);
  await page.waitForFunction(() => demo.searches.at(-1).query_text === 'Roma');
  assert.equal(await page.locator('#messageBody').inputValue(), 'offline draft');
  assert.deepEqual(await page.evaluate(() => [demo.sends, demo.likes]), [0, 1]);

  await page.evaluate(async () => {
    demo.delaySearch = true;
    const pending = runMemberSearch();
    if (!demo.releaseSearch) throw Error('Expected a pending directory search');
    await setSession(demo.session(2));
    await setSession(demo.session(1));
    demo.releaseSearch();
    await pending;
  });
  assert.equal(await page.locator('#peoplePanel').isVisible(), false);
  assert.deepEqual(await names.allTextContents(), []);
  for (const id of ['peopleSearch', 'premiumCity', 'messageBody']) assert.equal(await page.locator('#' + id).inputValue(), '');
  assert.equal(await page.evaluate(() => memberSearchResult), null);
  assert.deepEqual(errors, []);
  console.log('Member checks passed at ' + viewport.width + ' × ' + viewport.height);
  await page.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
      await checkDirectory(browser, viewport);
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
