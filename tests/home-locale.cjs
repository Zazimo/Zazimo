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
  let premiumMode=null,premiumRequests=0;
  const premiumExpiry=new Date(Date.now()+3*86400000).toISOString();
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
    if(premiumMode!==null&&url.pathname==='/rest/v1/premium_entitlements'&&url.searchParams.get('select')==='user_id,valid_until'){
      premiumRequests++;
      const actor=url.searchParams.get('user_id')?.slice(3);
      return route.fulfill({json:premiumMode==='active'?[{user_id:actor,valid_until:premiumExpiry}]:premiumMode==='invalid'?[{user_id:actor,valid_until:'invalid'}]:[]});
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
  // All supported language choices update actual status and retry copy without reloading cards.
  const counts={"de":"","sk":"Počet odporúčaných členov: ","cs":"Počet doporučených členů: ","en":"Recommended members: ","pl":"Polecani członkowie: ","hu":"Ajánlott tagok: ","fr":"Membres recommandés : ","es":"Miembros recomendados: ","pt":"Membros recomendados: ","it":"Membri suggeriti: ","tr":"Önerilen üyeler: ","uk":"Рекомендовані учасники: ","ru":"Рекомендованные участники: ","ar":"الأعضاء الموصى بهم: ","hi":"सुझाए गए सदस्य: ","zh":"推荐成员：","ja":"おすすめメンバー：","ko":"추천 회원: ","id":"Anggota yang direkomendasikan: "};
  const guestMessages={"de":"Bitte anmelden, um Empfehlungen zu sehen.","sk":"Ak chceš vidieť odporúčania, prihlás sa.","cs":"Přihlas se pro zobrazení doporučení.","en":"Sign in to see recommendations.","pl":"Zaloguj się, aby zobaczyć rekomendacje.","hu":"Jelentkezz be az ajánlások megtekintéséhez.","fr":"Connectez-vous pour voir les recommandations.","es":"Inicia sesión para ver las recomendaciones.","pt":"Inicie sessão para ver as recomendações.","it":"Accedi per vedere i suggerimenti.","tr":"Önerileri görmek için giriş yap.","uk":"Увійдіть, щоб переглянути рекомендації.","ru":"Войдите, чтобы увидеть рекомендации.","ar":"سجّل الدخول لعرض التوصيات.","hi":"सुझाव देखने के लिए साइन इन करें।","zh":"请登录以查看推荐。","ja":"おすすめを見るにはログインしてください。","ko":"추천을 보려면 로그인하세요.","id":"Masuk untuk melihat rekomendasi."};
  const retryMessages={"de":"Einstellung erneut prüfen","sk":"Znova skontrolovať nastavenie","cs":"Znovu zkontrolovat nastavení","en":"Check setting again","pl":"Sprawdź ustawienie ponownie","hu":"Beállítás ellenőrzése újra","fr":"Revérifier le paramètre","es":"Volver a comprobar la configuración","pt":"Verificar novamente a definição","it":"Controlla di nuovo l’impostazione","tr":"Ayarı tekrar kontrol et","uk":"Перевірити налаштування ще раз","ru":"Проверить настройку снова","ar":"تحقق من الإعداد مجددًا","hi":"सेटिंग फिर जाँचें","zh":"重新检查设置","ja":"設定を再確認","ko":"설정 다시 확인","id":"Periksa kembali pengaturan"};
  await page.evaluate(()=>{window.__localeRecommendationCard=recRoot.querySelector('button');});
  for(const [locale,prefix] of Object.entries(counts)){
    await language.selectOption(locale);
    assert.equal(await page.innerText('#recommendationsStatus'),locale==='de'?'1 Mitglied empfohlen':prefix+'1');
    const labels=await page.evaluate(()=>[recText('Bitte anmelden, um Empfehlungen zu sehen.'),recRetry.textContent,recRoot.querySelector('button')===window.__localeRecommendationCard]);
    assert.deepEqual(labels,[guestMessages[locale],retryMessages[locale],true]);
    assert.equal(await member.locator('h3').innerText(),'Anzeigen');
  }
  await language.selectOption('de');
  assert.equal(recommendationRequests, 1, 'Switching languages should reuse the member list');
  // Membership view is localized without additional reads or stale account data.
  premiumMode='free';
  await page.click('#premiumOpen');
  await page.waitForFunction(()=>document.getElementById('premiumAccountStatus').textContent==='Dein aktueller Tarif: Free');
  const freeReads=premiumRequests;
  for(const locale of await language.locator('option').evaluateAll(nodes=>nodes.map(node=>node.value))){
    await language.selectOption(locale);
    const shown=await page.innerText('#premiumAccountStatus');
    assert.match(shown,/Free/);
    if(locale!=='de')assert.doesNotMatch(shown,/Dein aktueller Tarif/);
    assert.equal(await page.innerText('#premiumExpiryHint'),'');
  }
  assert.equal(premiumRequests,freeReads,'Locale switch must not re-read membership');
  await language.selectOption('en');
  assert.equal(await page.innerText('#premiumAccountStatus'),'Your current plan: Free');
  await page.click('#premiumClose');
  premiumMode='active';
  await page.click('#premiumOpen');
  await page.waitForFunction(()=>document.getElementById('premiumAccountStatus').textContent.startsWith('Premium active until '));
  assert.equal(await page.innerText('#premiumExpiryHint'),'Membership days remaining: 3');
  const activeReads=premiumRequests;
  await language.selectOption('sk');
  assert.match(await page.innerText('#premiumAccountStatus'),/^Premium aktívne do /);
  assert.equal(await page.innerText('#premiumExpiryHint'),'Zostávajúce dni členstva: 3');
  assert.equal(premiumRequests,activeReads);
  await page.click('#premiumClose');
  assert.equal(await page.innerText('#premiumAccountStatus'),'');
  assert.equal(await page.innerText('#premiumExpiryHint'),'');
  premiumMode='invalid';
  await page.click('#premiumOpen');
  await page.waitForFunction(()=>document.getElementById('premiumAccountStatus').textContent==='Stav členstva nie je dostupný.');
  assert.equal(await page.locator('#premiumStatusRetry').isVisible(),true);
  await language.selectOption('en');
  assert.equal(await page.innerText('#premiumAccountStatus'),'Membership status unavailable.');
  assert.equal(await page.innerText('#premiumStatusRetry'),'Try again');
  assert.equal(await page.innerText('#premiumExpiryHint'),'');
  premiumMode='free';
  await page.click('#premiumStatusRetry');
  await page.waitForFunction(()=>document.getElementById('premiumAccountStatus').textContent==='Your current plan: Free');
  assert.equal(await page.locator('#premiumStatusRetry').isVisible(),false);
  await page.click('#premiumClose');
  await page.evaluate(()=>{session=null;resetPremiumStatus();});
  const guestReads=premiumRequests;
  await page.click('#premiumOpen');
  assert.equal(await page.innerText('#premiumAccountStatus'),'Sign in to see your membership status.');
  await language.selectOption('fr');
  assert.equal(await page.innerText('#premiumAccountStatus'),'Connectez-vous pour voir votre statut d’abonnement.');
  assert.equal(premiumRequests,guestReads,'Guest membership view must not query');
  await page.click('#premiumClose');
  // A category-only draft must survive an actual reload; a signed-in editor
  // must not revert to the guest/local-only notice on input or locale changes.
  await language.selectOption('de');
  await page.locator('.hero button[onclick="showForm()"]').click();
  assert.equal(await page.innerText('#storageNotice'), 'Ohne Anmeldung bleiben Aktivitäten nur in diesem Browser gespeichert.');
  await page.selectOption('#category','Sport');
  const draftKey='zazimo.activity.draft.v2.guest';
  assert.equal(await page.evaluate(key=>JSON.parse(localStorage.getItem(key))?.category,draftKey),'Sport');
  await page.reload();
  await page.locator('.hero button[onclick="showForm()"]').click();
  assert.equal(await page.inputValue('#category'),'Sport');
  // A failed local discard must not reset the editor or claim that its stored draft is gone.
  await page.evaluate(key=>{const remove=Storage.prototype.removeItem;window.restoreDraftRemove=()=>{Storage.prototype.removeItem=remove;};Storage.prototype.removeItem=function(name){if(name===key)throw new Error('synthetic unavailable storage');return remove.call(this,name);};},draftKey);
  await page.click('#discardActivityDraft');
  assert.equal(await page.inputValue('#category'),'Sport');
  assert.equal(await page.evaluate(key=>JSON.parse(localStorage.getItem(key))?.category,draftKey),'Sport');
  assert.equal(await page.innerText('#draftStatus'),'Entwurf konnte nicht verworfen werden. Bitte erneut versuchen.');
  assert.equal(await page.locator('#discardActivityDraft').isVisible(),true);
  await language.selectOption('en');
  assert.equal(await page.innerText('#draftStatus'),'Draft could not be discarded. Please try again.');
  await page.evaluate(()=>window.restoreDraftRemove());
  await page.click('#discardActivityDraft');
  assert.equal(await page.inputValue('#category'),'');
  assert.equal(await page.evaluate(key=>localStorage.getItem(key),draftKey),null);
  await language.selectOption('de');
  await page.evaluate(()=>{session={user:{id:'draft-fixture',email:'draft@example.invalid'},access_token:'test-draft'};});
  await page.fill('#name','Synthetic draft');
  assert.equal(await page.innerText('#storageNotice'),'Nach erfolgreichem Speichern wird die Aktivität online gespeichert.');
  await language.selectOption('sk');
  assert.equal(await page.innerText('#storageNotice'),'Po úspešnom uložení sa aktivita uloží online.');
  await page.fill('#description','Synthetic description');
  assert.equal(await page.innerText('#storageNotice'),'Po úspešnom uložení sa aktivita uloží online.');
  await language.selectOption('en');
  assert.equal(await page.innerText('#storageNotice'),'After a successful save, the activity is stored online.');
  for(const locale of await language.locator('option').evaluateAll(nodes=>nodes.map(node=>node.value))){
    await language.selectOption(locale);
    const shown=await page.innerText('#storageNotice');
    assert.ok(shown.trim());
    assert.doesNotMatch(shown,/Ohne Anmeldung|Bez prihlásenia|Without signing in/);
    if(locale!=='de')assert.notEqual(shown,'Nach erfolgreichem Speichern wird die Aktivität online gespeichert.');
    assert.equal(await page.inputValue('#name'),'Synthetic draft');
  }
  await page.click('#discardActivityDraft');
  await page.evaluate(()=>{session=null;updateActivityPreview();});
  await language.selectOption('en');
  assert.equal(await page.innerText('#storageNotice'),'Without signing in, activities are saved only in this browser.');
  // A successfully saved local activity must never be resubmitted merely because
  // removing its old draft failed. Keep the cleanup warning visible and retryable.
  await page.fill('#name','Synthetic cleanup activity');
  await page.fill('#place','Synthetic meeting point');
  await page.fill('#date','2099-01-03T18:00');
  await page.fill('#description','Synthetic description');
  await page.selectOption('#category','Sport');
  // Actual guest save errors are stable localized UI, never raw browser/transport exceptions.
  await page.evaluate(async()=>{document.getElementById('name').value=' ';await saveActivity({preventDefault(){},currentTarget:document.getElementById('activityForm')});});
  assert.equal(await page.locator('#saveStatus').getAttribute('data-message'),'invalid');
  assert.equal(await page.innerText('#saveStatus'),"Enter a title, place, description, valid date and positive participant limit.");
  await language.selectOption('sk');assert.equal(await page.innerText('#saveStatus'),"Vyplň názov, miesto, opis, platný termín a kladný počet účastníkov.");
  await page.fill('#name','Synthetic cleanup activity');
  await language.selectOption('en');
  await page.evaluate(async()=>{const store=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key===storageKey)throw Error('synthetic private browser detail');return store.call(this,key,value);};try{await saveActivity({preventDefault(){},currentTarget:document.getElementById('activityForm')});}finally{Storage.prototype.setItem=store;}});
  assert.equal(await page.locator('#saveStatus').getAttribute('data-message'),'failed');
  assert.equal(await page.innerText('#saveStatus'),"Activity could not be saved. Check your entries and try again.");
  assert.doesNotMatch(await page.innerText('#saveStatus'),/private browser detail/);
  assert.equal(await page.inputValue('#name'),'Synthetic cleanup activity');
  for(const locale of await language.locator('option').evaluateAll(nodes=>nodes.map(node=>node.value))){
    await language.selectOption(locale);
    assert.ok((await page.innerText('#saveStatus')).trim());
    if(locale!=='de')assert.notEqual(await page.innerText('#saveStatus'),"Aktivität konnte nicht gespeichert werden. Prüfe deine Eingaben und versuche es erneut.");
  }
  await language.selectOption('en');
  const beforeSave=await page.evaluate(()=>savedActivities.length);
  await page.evaluate(key=>{const remove=Storage.prototype.removeItem;window.restoreDraftRemove=()=>{Storage.prototype.removeItem=remove;};Storage.prototype.removeItem=function(name){if(name===key)throw new Error('synthetic unavailable storage');return remove.call(this,name);};},draftKey);
  await page.locator('#activityForm button[type="submit"]').click();
  await page.waitForFunction(()=>document.getElementById('draftStatus').dataset.message==='cleanupFailed');
  assert.equal(await page.locator('#saveStatus').isVisible(),false);
  assert.equal(await page.evaluate(()=>savedActivities.length),beforeSave+1);
  assert.equal(await page.inputValue('#name'),'');
  assert.equal(await page.locator('#discardActivityDraft').isVisible(),true);
  assert.equal(await page.innerText('#draftStatus'),'Activity saved. The old draft could not be removed. Discard it before reloading.');
  assert.equal(await page.evaluate(key=>JSON.parse(localStorage.getItem(key))?.name,draftKey),'Synthetic cleanup activity');
  await page.evaluate(()=>showForm());
  assert.equal(await page.inputValue('#name'),'');
  assert.equal(await page.evaluate(()=>savedActivities.length),beforeSave+1);
  await page.evaluate(()=>window.restoreDraftRemove());
  await page.click('#discardActivityDraft');
  assert.equal(await page.evaluate(key=>localStorage.getItem(key),draftKey),null);
  assert.equal(await page.innerText('#draftStatus'),'');
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Home language checks passed at ' + width + 'px');
};
