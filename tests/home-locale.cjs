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
    id: 'member-test', title: 'Heute', description: 'Morgen', location: 'München',
    category: 'Sport', starts_at: '2099-01-02T18:00:00Z', capacity: 10, organizer_id: 'host'
  };
  let recommendationRequests = 0;
  const feedRequests = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://zazimo.test' && ['/', '/homepage-shortcuts.js', '/activity-share.js', '/data/interest-catalog.json'].includes(url.pathname)) {
      return route.fulfill({ path: path.join(__dirname, '..', url.pathname === '/' ? 'index.html' : url.pathname) });
    }
    if (url.pathname === '/rest/v1/rpc/recommend_members') {
      recommendationRequests++;
      return route.fulfill({ json: [{
        user_id: '00000000-0000-4000-8000-000000000002', display_name: 'Anzeigen',
        common_interests: ['Heute', 'Beziehung'], distance_km: 8.6
      }] });
    }
    if (url.pathname.startsWith('/rest/v1/')) {
      if (url.pathname === '/rest/v1/events') feedRequests.push(route.request().headers().authorization);
      return route.fulfill({ json: url.pathname === '/rest/v1/events' ? [event] : [] });
    }
    return route.abort();
  });
  const language = page.locator('#languageSelect');
  const cards = page.locator('#activities article');
  const titles = () => cards.locator('h3').allTextContents();
  const assertSlovakGuest = async () => {
    await cards.locator('h3').filter({ hasText: /^Spoločná túra$/ }).waitFor();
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
    assert.match(await page.innerText('#activityCount'), /prihlás/i);
    assert.equal(await page.locator('#recommendations h3').count(), 0);
    assert.deepEqual((await titles()).sort(), ['Spoločná túra', 'Večer so šípkami']);
    assert.equal(await cards.getByRole('button', { name: 'Zobraziť podrobnosti', exact: true }).count(), 2);
    assert.deepEqual(feedRequests, [], 'Guests must not request the live feed');
    assert.equal(recommendationRequests, 0);
  };

  await page.goto('https://zazimo.test/');
  await cards.locator('h3').filter({ hasText: /^Gemeinsame Wanderung$/ }).waitFor();
  assert.equal(await language.inputValue(), 'de');
  assert.match(await page.innerText('#hero-title'), /Mehr erleben\.\s+Zusammen\./);
  await language.selectOption('sk');
  await assertSlovakGuest();
  assert.match(await page.innerText('#hero-title'), /Zaži viac\.\s+Spolu\./);
  assert.equal(await page.innerText('.hero-secondary'), '+ Zorganizovať stretnutie');
  assert.equal(await page.getAttribute('.hero-shortcuts', 'aria-label'), 'Rýchly výber');
  assert.match(await page.innerText('.hero-note'), /V prírode/);
  const hikeLink=page.locator('[data-hero-search="Wandern"]');
  await hikeLink.click();
  assert.equal(await page.inputValue('#activitySearch'), 'Turistika');
  assert.deepEqual(await titles(), ['Spoločná túra']);
  await language.selectOption('cs');
  assert.match(await page.innerText('#hero-title'), /Zažij víc\.\s+Společně\./);
  assert.deepEqual(await titles(), ['Společná túra']);
  assert.match(await page.innerText('#activityCount'), /^1 nalezená aktivita/);
  await language.selectOption('en');
  assert.match(await page.innerText('#hero-title'), /Do more\.\s+Together\./);
  assert.equal(await page.innerText('.hero-secondary'), '+ Organize a meetup');
  assert.equal(await page.inputValue('#activitySearch'), 'Hiking');
  assert.deepEqual(await titles(), ['Group hike']);
  assert.match(await page.innerText('#activityCount'), /^1 activity found/);
  await page.fill('#activitySearch', 'Darts night');
  assert.deepEqual(await titles(), ['Darts night']);
  await page.fill('#activitySearch', 'no-matching-fixture');
  assert.match(await page.innerText('#activityCount'), /^0 activities found/);
  assert.equal(await page.innerText('#activities .empty'), 'No activities found. Try changing the filters.');
  await page.click('#resetActivityFilters');
  for (const locale of await language.locator('option').evaluateAll(nodes=>nodes.map(node=>node.value))) {
    await language.selectOption(locale);
    const hero=page.locator('.hero');
    assert.equal(await page.getAttribute('html','dir'),locale==='ar'?'rtl':'ltr');
    assert.ok(await hero.evaluate(el=>el.scrollWidth<=el.clientWidth+1), 'Hero overflow at '+width+' in '+locale);
    if (locale!=='de') {
      assert.doesNotMatch(await hero.innerText(),/Mehr erleben|Gemeinsam statt allein|Treffen organisieren|Draußen unterwegs|Was hast du vor|Neue Leute kennenlernen/);
      assert.doesNotMatch(await page.innerText('#activityCount'),/Aktivitäten gefunden/);
    }
    assert.equal(await page.inputValue('#activitySearch'), '', 'Reset must survive language change in '+locale);
    await hikeLink.click();
    assert.equal((await titles()).length,1,'Hiking shortcut in '+locale);
    assert.equal(await page.locator('[data-hero-search]').count(),4,'Only links should be shortcuts');
    await page.click('#resetActivityFilters');
  }
  await page.fill('#activitySearch', 'My manual search');
  await language.selectOption('sk');
  assert.equal(await page.inputValue('#activitySearch'), 'My manual search');
  await page.fill('#activitySearch', '');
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
  await assertSlovakGuest();
  await language.selectOption('de');
  assert.equal(await page.innerText('#memberRecommendations h2'), 'Empfohlene Mitglieder');
  assert.match(await page.innerText('#recommendationsStatus'), /Bitte anmelden/);
  assert.equal(await page.getAttribute('#activitySearch', 'aria-label'), 'Aktivitäten suchen');
  assert.equal(await page.innerText('#activityToday'), 'Heute');
  assert.equal(await page.innerText('#userState'), 'Gastmodus');
  const hike = cards.filter({ hasText: 'Gemeinsame Wanderung' });
  assert.equal(await hike.locator('button.favorite').getAttribute('aria-pressed'), 'true');
  assert.equal(await hike.getByRole('button', { name: 'Details ansehen' }).count(), 1);
  // The host's own event is excluded from recommendations. Check the viewer first.
  await page.evaluate(async () => {
    session = { user: { id: 'viewer', email: 'viewer@example.invalid' }, access_token: 'test-viewer' };
    await refreshRemote();
  });
  assert.deepEqual(feedRequests, ['Bearer test-viewer']);
  await language.selectOption('sk');
  assert.equal(await page.innerText('#recommendations h3'), event.title);
  // Complete selected interests must not match substrings of unrelated sports.
  // Run the real home and discovery renderers with synthetic, unsaved activity data.
  const ranking = await page.evaluate(() => {
    const saved={remoteActivities,publicProfiles,participants,sort:document.getElementById('sortOrder').value};
    try {
      const fixture=(id,name,subcategory,date)=>({id,name,subcategory,date,category:'Sport',description:'',place:'Test',capacity:10,organizer_id:'fixture-host'});
      remoteActivities=[
        fixture('fixture-table','Tischtennis Abend','Tischtennis','2099-01-01T10:00:00Z'),
        fixture('fixture-tennis','Tennis Abend','Tennis','2099-01-02T10:00:00Z'),
        fixture('fixture-darts','Darts Abend','Darts','2099-01-03T10:00:00Z')
      ];
      publicProfiles=[{id:session.user.id,interests:['Tennis',' tennis '],city:''}];
      participants=[];
      renderRecommendations();
      const home=[...document.querySelectorAll('#recommendations article')].map(card=>[card.querySelector('h3').textContent,card.querySelector('.pill').textContent]);
      const matched=activityRecommendationInterestCount(remoteActivities[1],recommendationInterestKeys(['Tennis',' tennis ']));
      const falseMatch=activityRecommendationInterestCount(remoteActivities[0],recommendationInterestKeys(['Tennis']));
      const groupMatch=recommendationInterestCount(recommendationInterestKeys(['Tennis']),[],['Tischtennis Gruppe','']);
      const phraseMatch=recommendationInterestCount(recommendationInterestKeys(['Nordic Walking']),[],['Nordic-Walking Treff','']);
      document.getElementById('sortOrder').value='recommended';
      render();
      const discovery=[...document.querySelectorAll('#activities article h3')].map(h=>h.textContent);
      return {home,matched,falseMatch,groupMatch,phraseMatch,discovery};
    } finally {
      ({remoteActivities,publicProfiles,participants}=saved);
      document.getElementById('sortOrder').value=saved.sort;
      render();
      renderRecommendations();
    }
  });
  assert.equal(ranking.home[0][0], 'Tennis Abend');
  assert.notEqual(ranking.home[0][1], ranking.home[1][1]);
  assert.equal(ranking.home[1][0], 'Tischtennis Abend');
  assert.equal(ranking.matched, 1);
  assert.equal(ranking.falseMatch, 0);
  assert.equal(ranking.groupMatch, 0);
  assert.equal(ranking.phraseMatch, 1);
  assert.ok(ranking.discovery.includes('Tennis Abend') && ranking.discovery.includes('Tischtennis Abend'));
  assert.ok(ranking.discovery.indexOf('Tennis Abend') < ranking.discovery.indexOf('Tischtennis Abend'));
  assert.deepEqual((await titles()).sort(), [event.title, 'Spoločná túra', 'Večer so šípkami'].sort());
  assert.match(await cards.filter({ hasText: event.title }).innerText(), /Morgen/);
  assert.equal(await cards.getByRole('button', { name: 'Zobraziť podrobnosti', exact: true }).count(), 3);
  await language.selectOption('de');
  // Simulate an organizer. All requests are intercepted above, including the RPC.
  await page.evaluate(async () => {
    session = { user: { id: 'host', email: 'host@example.invalid' }, access_token: 'test-host' };
    await refreshRemote();
    await refreshMemberRecommendations();
  });
  assert.equal(await page.locator('#recommendations h3').count(), 0);
  const member = page.locator('#recommendationsResults');
  const details = cards.filter({ hasText: event.title });
  assert.equal(await member.locator('button').innerText(), 'Profil ansehen');
  await details.getByRole('button', {name: 'Details ansehen'}).click();
  assert.equal(await page.innerText('#eventMembersOpen'), 'Teilnehmende ansehen');
  assert.equal(await page.innerText('#eventChatOpen'), 'Aktivitätschat');
  assert.equal(await page.getAttribute('#detailWhatsApp', 'aria-label'), 'Aktivität über WhatsApp teilen');
  assert.equal(await page.getAttribute('#detailWhatsApp', 'title'), 'Aktivität über WhatsApp teilen');
  await page.click('#closeDetail');
  await language.selectOption('sk');
  assert.equal(await member.locator('h3').innerText(), 'Anzeigen');
  assert.equal(await member.locator('button').innerText(), 'Zobraziť profil');
  assert.deepEqual(await member.locator('p').allTextContents(),
    ['Spoločné záujmy: Heute', 'Vzdialenosť: 5–10 km']);
  assert.equal(await page.innerText('#recommendationsStatus'), 'Počet odporúčaných členov: 1');
  await details.getByRole('button', {name: 'Zobraziť podrobnosti'}).click();
  assert.equal(await page.innerText('#detailTitle'), event.title);
  assert.equal(await page.innerText('#detailDescription'), event.description);
  assert.equal(await page.innerText('#eventMembersOpen'), 'Zobraziť účastníkov');
  assert.equal(await page.innerText('#eventChatOpen'), 'Chat aktivity');
  assert.equal(await page.getAttribute('#detailWhatsApp', 'aria-label'), 'Zdieľať aktivitu cez WhatsApp');
  assert.equal(await page.getAttribute('#detailWhatsApp', 'title'), 'Zdieľať aktivitu cez WhatsApp');
  await page.click('#closeDetail');
  await language.selectOption('de');
  assert.equal(await member.locator('button').innerText(), 'Profil ansehen');
  assert.equal(recommendationRequests, 1, 'Switching languages should reuse the member list');
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Home language checks passed at ' + width + 'px');
};
