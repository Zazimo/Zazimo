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

const sportsLabels = {
  de: ['Mannschaftssport', 'Schläger- und Netzsport', 'Freizeit- und Präzisionssport', 'Klettern und Outdoor',
    'Rollen und Skaten', 'Kampfsport', 'Leichtathletik, Schwimmen und Ausdauer', 'Turnen und Akrobatik'],
  sk: ['Kolektívne športy', 'Raketové a sieťové športy', 'Rekreačné športy a hry na presnosť', 'Lezenie a športy v prírode',
    'Športy na kolieskach', 'Bojové športy', 'Atletika, plávanie a vytrvalostné športy', 'Gymnastika a akrobacia']
};
const interests = new Map(catalog.flatMap(group => group.subcategories.map(item => [item.de, item])));

async function checkSports(page, language) {
  const grouped = selector => page.locator(selector + ' optgroup').evaluateAll(groups => groups.map(group => ({
    label: group.label, options: Array.from(group.children, option => [option.value, option.label])
  })));
  const groups = await grouped('#subcategory');
  assert.deepEqual(await grouped('#subcategoryFilter'), groups);
  for (const selector of ['#subcategory', '#subcategoryFilter']) {
    assert.equal(await page.locator(selector + ' option:not([value=""])').count(), 72);
  }
  assert.deepEqual(groups.map(group => group.label), sportsLabels[language]);
  assert.ok(groups.every(group => group.options.length));
  const options = groups.flatMap(group => group.options);
  assert.equal(options.length, 72);
  assert.equal(new Set(options.map(([key]) => key)).size, 72);
  const collator = new Intl.Collator(language);
  for (const group of groups) {
    const labels = group.options.map(option => option[1]);
    assert.deepEqual(labels, [...labels].sort(collator.compare));
  }
  for (const [key, label] of options) {
    assert.equal(label, interests.get(key)?.[language], key);
    for (const lang of ['de', 'sk', 'en', 'cs', 'pl', 'hu']) assert.ok(interests.get(key)[lang]?.trim(), key);
  }
  return new Map(options);
}

async function combinedSports(page, label) {
  const group = page.locator(`#subcategoryFilter optgroup[label="${label}"]`);
  assert.equal(await group.count(), 1);
  const entries = await group.locator('option').evaluateAll(options => options.map(o => [o.value, o.label]));
  assert.equal(entries.length, 72);
  return new Map(entries);
}

async function checkActivityMap(browser, width) {
  const page = await browser.newPage({
    viewport: { width, height: 844 }, locale: 'de-DE', serviceWorkers: 'block', reducedMotion: 'reduce'
  });
  page.setDefaultTimeout(5000);
  const errors = [], lookups = [], unexpected = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://zazimo.test' && ['/', '/data/interest-catalog.json', '/activity-share.js'].includes(url.pathname)) {
      return route.fulfill({ path: path.join(__dirname, '..', url.pathname === '/' ? 'index.html' : url.pathname) });
    }
    if (url.origin + url.pathname === 'https://nominatim.openstreetmap.org/search') {
      lookups.push(url.searchParams.get('q'));
      return route.fulfill({
        headers: { 'Access-Control-Allow-Origin': 'https://zazimo.test' },
        json: [{ display_name: 'Testplatz', lat: '48.12345', lon: '11.23456' }]
      });
    }
    if (url.hostname !== 'zazimo.test' && url.hostname !== 'unpkg.com') unexpected.push(url.hostname);
    return route.abort();
  });
  await page.addInitScript(() => {
    window.openedTargets = [];
    window.open = url => { window.openedTargets.push(String(url)); return null; };
    // Replace Leaflet only. The guest uses the real editor, dialog and save handler.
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
      tileLayer: () => ({ addTo() { return this; }, on() { return this; } }),
      marker: () => ({ addTo() { return this; }, setLatLng() { return this; }, remove() {} })
    };
  });
  await page.goto('https://zazimo.test/');
  await page.locator('.hero button[onclick="showForm()"]').click();
  await page.fill('#name', 'Treffen am Kartenpunkt');
  await page.fill('#place', 'Alter Treffpunkt');
  await page.selectOption('#category', 'Sport');
  await page.fill('#date', '2099-01-06T15:00');
  await page.fill('#description', 'Test');
  const draft = () => page.evaluate(() => JSON.parse(localStorage.getItem('zazimo.activity.draft.v2.guest')));
  const original = await draft();
  assert.equal(original.place, 'Alter Treffpunkt');
  await page.click('#placeOnMap');
  assert.ok(await page.isVisible('#manualLocationDialog'));
  await page.click('#locationMap');
  assert.equal(await page.inputValue('#manualLat'), '48.11111');
  assert.equal(await page.inputValue('#manualLon'), '11.22222');
  await page.click('#manualLocationCancel');
  assert.equal(await page.inputValue('#place'), original.place);
  assert.deepEqual(await draft(), original);

  const confirm = () => page.click('#manualLocationForm button[type=submit]');
  await page.click('#placeOnMap');
  await page.click('#locationMap');
  await page.fill('#manualLat', '48.11112');
  await page.fill('#manualLon', '11.22223');
  await confirm();
  assert.equal(await page.inputValue('#place'), '48.11112,11.22223');
  await page.click('#placeOnMap');
  assert.equal(await page.inputValue('#manualLat'), '48.11112');
  assert.equal(await page.inputValue('#manualLon'), '11.22223');
  assert.deepEqual(lookups, []);
  await page.fill('#locationQuery', 'Testplatz');
  await page.click('#locationLookup');
  await page.locator('#locationResults button', { hasText: 'Testplatz' }).click();
  await confirm();
  const point = '48.12345,11.23456';
  const place = 'Testplatz · ' + point;
  assert.equal(await page.inputValue('#place'), place);
  assert.equal((await draft()).place, place);
  assert.equal(await page.evaluate(() => localStorage.getItem('zazimo.demo.activities.v1')), null);
  await page.click('#activityForm button[type=submit]');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('zazimo.demo.activities.v1')));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].place, place);
  assert.deepEqual(await page.evaluate(() => window.openedTargets), []);
  await page.reload();
  const card = page.locator('#activities article').filter({ hasText: 'Treffen am Kartenpunkt' });
  assert.match(await card.innerText(), /Testplatz/);
  await card.getByRole('button', { name: 'Details ansehen' }).click();
  await page.click('#detailDirections');
  const targets = await page.evaluate(() => window.openedTargets);
  assert.equal(targets.length, 1);
  const route = new URL(targets[0]);
  assert.equal(route.origin + route.pathname, 'https://www.google.com/maps/dir/');
  assert.equal(route.searchParams.get('destination'), point);
  // Copying a meeting pin adds a usable location URL without navigating or
  // sending the location to a map provider in the background.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async value => { window.copiedMeeting = value; }
    }});
    window.alert = () => {};
  });
  await page.click('#detailCopy');
  const copied = await page.evaluate(() => window.copiedMeeting);
  assert.ok(copied.includes(place));
  assert.ok(copied.includes('https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(point)));
  assert.equal((await page.evaluate(() => window.openedTargets)).length, 1);
  assert.deepEqual(lookups, ['Testplatz']);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Guest map selection, draft, cancellation and directions passed at ' + width + 'px');
}

async function checkNoticePages(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 844 }, locale: 'sk-SK', serviceWorkers: 'block' });
  const errors = [], external = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://zazimo.test' && ['/', '/data/interest-catalog.json', '/activity-share.js'].includes(url.pathname)) {
      return route.fulfill({ path: path.join(__dirname, '..', url.pathname === '/' ? 'index.html' : url.pathname) });
    }
    external.push(url.hostname);
    return route.abort();
  });
  await page.goto('https://zazimo.test/');
  assert.ok(!external.includes('unpkg.com'), 'Map assets are deferred');
  // Simulate PostgREST without touching real users, messages or read status.
  await page.evaluate(async () => {
    session = {user:{id:'fixture'},access_token:'dummy'};
    window.fetch = async (input, options) => {
      const url = new URL(input, location.href);
      if (url.pathname !== '/rest/v1/event_change_notifications') return Response.json([]);
      if (options.headers.Prefer !== 'count=exact') throw new Error('Missing count request');
      const older = url.searchParams.has('or');
      const rows = Array.from({length:older ? 1 : 100}, (_,i) => ({
        id:'00000000-0000-4000-8000-'+String(older ? 1 : 101-i).padStart(12,'0'),title:'Notice '+(older ? 1 : 101-i),
        kind:'changed',time_changed:true,created_at:'2026-01-02T03:04:05.001+00:00'
      }));
      return Response.json(rows,{headers:{'Content-Range':older ? '0-0/1' : '0-99/101'}});
    };
    document.getElementById('notificationsPanel').classList.remove('hidden');
    await refreshNotifications();
  });
  // A malformed device-local preference must not suppress the other notification categories.
  await page.evaluate(async () => {
    localStorage.setItem('zazimo.groupNotifications.fixture','null');
    await refreshNotifications();
    if(groupNotificationIds('fixture').length!==0)throw Error('Invalid group preference was not recovered');
    localStorage.removeItem('zazimo.groupNotifications.fixture');
  });
  const notices = page.locator('#notificationsList');
  assert.match(await page.textContent('#notificationsOpen'),/101/);
  const more = notices.getByRole('button',{name:'Načítať staršie upozornenia'});
  await more.click();
  await notices.getByText(/Notice 1$/).waitFor();
  assert.equal(await notices.locator('p').count(),101);
  assert.ok(await more.isHidden());
  await page.evaluate(() => { session=null; resetNotificationView(); });
  assert.equal(await notices.textContent(),'');
  // Exercise the actual mark-read control, including an unconfirmed 2xx.
  await page.evaluate(async () => {
    const user='00000000-0000-4000-8000-000000000111',friend='00000000-0000-4000-8000-000000000222',
      item='00000000-0000-4000-8000-000000000333';
    session={user:{id:user},access_token:'dummy'};
    localStorage.setItem('zazimo.notifications.'+user,JSON.stringify({friendEvents:true}));
    localStorage.setItem('zazimo.eventChanges.'+user,'false');
    window.friendMarkWrites=0;window.friendMarkCommitted=false;window.friendMarkForeign=true;
    window.fetch=async (input,options={})=>{
      const url=new URL(input,location.href);
      if(url.pathname==='/rest/v1/friendships'&&url.searchParams.get('status')==='eq.accepted')
        return Response.json([{requester_id:user,recipient_id:friend,status:'accepted'}]);
      if(url.pathname==='/rest/v1/events'&&url.searchParams.has('organizer_id'))
        return Response.json([{id:item,title:window.friendMarkForeign?'Foreign friend fixture':'Friend fixture',organizer_id:window.friendMarkForeign?item:friend,created_at:new Date().toISOString()}]);
      if(url.pathname==='/rest/v1/friend_notification_reads'){
        if(options.method==='POST'){window.friendMarkWrites++;if(window.friendMarkWrites===2)window.friendMarkCommitted=true;return new Response(null,{status:201});}
        return Response.json(window.friendMarkCommitted?[{user_id:user,kind:'event',item_id:item,read_at:new Date().toISOString()}]:[]);
      }
      return Response.json([]);
    };
    document.getElementById('notificationsPanel').classList.remove('hidden');
    await refreshNotifications();
  });
  assert.match(await page.textContent('#notificationsOpen'),/\?/);
  assert.doesNotMatch(await notices.textContent(),/Foreign friend fixture/);
  await page.evaluate(async()=>{window.friendMarkForeign=false;await refreshNotifications();});
  const mark=notices.getByRole('button',{name:'Označiť aktivity priateľov a skupín ako prečítané'});
  await mark.click();
  const retry=notices.getByRole('button',{name:'Uloženie zlyhalo. Skús znova.'});
  await retry.waitFor();
  assert.equal(await page.evaluate(()=>window.friendMarkWrites),1);
  assert.match(await notices.textContent(),/Friend fixture/);
  await retry.click();
  await notices.getByText('Žiadne nové upozornenia.').waitFor();
  assert.equal(await page.evaluate(()=>window.friendMarkWrites),2);
  assert.doesNotMatch(await notices.textContent(),/Friend fixture/);
  await page.evaluate(async () => {
    resetNotificationView();
    const user='00000000-0000-4000-8000-000000000111',message='00000000-0000-4000-8000-000000000444',
      event='00000000-0000-4000-8000-000000000555';
    localStorage.setItem('zazimo.notifications.'+user,JSON.stringify({friendEvents:false,chats:true}));
    window.announcementWrites=0;window.announcementCommitted=false;
    window.fetch=async (input,options={})=>{
      const url=new URL(input,location.href);
      if(url.pathname==='/rest/v1/event_chat_pins')return Response.json([{event_id:event,message_id:message,event_chat_messages:{event_id:event,author_id:"00000000-0000-4000-8000-000000000666"}}]);
      if(url.pathname==='/rest/v1/event_announcement_reads'){
        if(options.method==='POST'){
          window.announcementWrites++;
          if(window.announcementWrites===2){window.announcementCommitted=true;throw Error('lost acknowledgement reply');}
          return new Response(null,{status:201});
        }
        return Response.json(window.announcementCommitted?[{user_id:user,message_id:message}]:[]);
      }
      return Response.json([]);
    };
    document.getElementById('notificationsPanel').classList.remove('hidden');
    await refreshNotifications();
  });
  const announcementMark=notices.getByRole('button',{name:'Označiť ako prečítané',exact:true});
  await announcementMark.click();
  const announcementRetry=notices.getByRole('button',{name:'Uloženie zlyhalo. Skús znova.'});
  await announcementRetry.waitFor();
  assert.equal(await page.evaluate(()=>window.announcementWrites),1);
  assert.match(await page.textContent('#notificationsOpen'),/1/);
  await announcementRetry.click();
  await notices.getByText('Žiadne nové upozornenia.').waitFor();
  assert.equal(await page.evaluate(()=>window.announcementWrites),2);
  // A malformed or unavailable mute snapshot cannot announce an unmuted chat.
  await page.evaluate(async()=>{
    const user='00000000-0000-4000-8000-000000000111',event='00000000-0000-4000-8000-000000000555';
    window.chatSnapshotMode='invalid';
    window.fetch=async input=>{
      const url=new URL(input,location.href);
      if(url.pathname==='/rest/v1/rpc/event_chat_unread')return Response.json([{event_id:event,unread:window.chatSnapshotMode==='invalid'?'bad':2}]);
      if(url.pathname==='/rest/v1/event_chat_mutes')return Response.json(window.chatSnapshotMode==='foreign'?[{event_id:event,user_id:event,muted:true}]:window.chatSnapshotMode==='muted'?[{event_id:event,user_id:user,muted:true}]:[]);
      return Response.json([]);
    };
    await refreshNotifications();
  });
  assert.match(await page.textContent('#notificationsOpen'),/\?/);
  assert.doesNotMatch(await notices.textContent(),/NaN|bad/);
  await page.evaluate(async()=>{window.chatSnapshotMode='foreign';await refreshNotifications();});
  assert.match(await page.textContent('#notificationsOpen'),/\?/);
  await page.evaluate(async()=>{window.chatSnapshotMode='valid';await refreshNotifications();});
  assert.equal(await page.textContent('#notificationsOpen'),'🔔 2');
  await page.evaluate(async()=>{window.chatSnapshotMode='muted';await refreshNotifications();});
  assert.equal(await page.textContent('#notificationsOpen'),'🔔');
  await page.evaluate(async()=>{
    const user='00000000-0000-4000-8000-000000000111',event='00000000-0000-4000-8000-000000000555';
    localStorage.setItem('zazimo.notifications.'+user,JSON.stringify({friendEvents:false,chats:false}));
    localStorage.setItem('zazimo.reminders.'+user,'true');
    window.reminderForeign=true;
    window.fetch=async input=>{
      const url=new URL(input,location.href);
      if(url.pathname==='/rest/v1/event_participants')return Response.json([{user_id:user,event_id:event}]);
      if(url.pathname==='/rest/v1/events'&&url.searchParams.has('starts_at'))return Response.json([{id:window.reminderForeign?user:event,title:window.reminderForeign?'Foreign reminder':'Joined reminder',starts_at:new Date(Date.now()+3600000).toISOString()}]);
      return Response.json([]);
    };
    await refreshNotifications();
  });
  assert.match(await page.textContent('#notificationsOpen'),/\?/);
  assert.doesNotMatch(await notices.textContent(),/Foreign reminder/);
  await page.evaluate(async()=>{window.reminderForeign=false;await refreshNotifications();});
  assert.match(await notices.textContent(),/Joined reminder/);
  assert.equal(await page.textContent('#notificationsOpen'),'🔔 1');
  // Recipient-scoped counts and cache recovery in the actual notification bell.
  await page.evaluate(async()=>{
    const user='00000000-0000-4000-8000-000000000111',id='00000000-0000-4000-8000-000000000555';
    localStorage.setItem('zazimo.notifications.'+user,JSON.stringify({messages:true,chats:false,friends:true,transfers:true}));
    localStorage.setItem('zazimo.quietHours.'+user,'null');
    localStorage.setItem('zazimo.reminders.'+user,'false');
    window.recipientSnapshotValid=false;
    window.fetch=async input=>{
      const url=new URL(input,location.href);
      if(url.pathname==='/rest/v1/direct_messages')return Response.json([{id,recipient_id:window.recipientSnapshotValid?user:id,read_at:null}]);
      if(url.pathname==='/rest/v1/friendships')return Response.json([{id,recipient_id:user,status:'pending'}]);
      if(url.pathname==='/rest/v1/ownership_transfer_requests')return Response.json([{id,recipient_id:user,status:window.recipientSnapshotValid?'pending':'accepted'}]);
      return Response.json([]);
    };
    await refreshNotifications();
  });
  assert.equal(await page.textContent('#notificationsOpen'),'🔔 1+');
  await page.evaluate(async()=>{window.recipientSnapshotValid=true;await refreshNotifications();});
  assert.equal(await page.textContent('#notificationsOpen'),'🔔 3');
  assert.deepEqual(errors,[]);
  await page.close();
  console.log('Older notices and account reset passed at ' + width + 'px');
}

async function check(browser, width) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, locale: 'de-DE', serviceWorkers: 'block' });
  const page = await context.newPage();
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
    if (localStorage.getItem('zazimo.demo.activities.v1')) return;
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
  // Same browser, distinct synthetic identities, no database writes. The
  // actual rendered favorite buttons and filter must follow the active account.
  const favoriteFor = title => cards.filter({has:page.getByRole('heading',{name:title,exact:true})})
    .locator('button[aria-pressed]');
  assert.equal(await favoriteFor('Neu').getAttribute('aria-pressed'),'false');
  // Use another tab on this origin to exercise real StorageEvents. No login,
  // network service or fake events are needed in the second tab.
  const other = await context.newPage();
  await other.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<title>Storage writer</title>' }));
  await other.goto('https://zazimo.test/storage-writer');
  const key = 'zazimo.favorites.v2:user:viewer';
  await favoriteFor('Neu').focus();
  await other.evaluate(key => localStorage.setItem(key, '["event:new"]'),key);
  await page.locator('#activities button.favorite[aria-pressed="true"]').waitFor();
  assert.equal(await favoriteFor('Neu').getAttribute('aria-pressed'),'true');
  assert.ok(await favoriteFor('Neu').evaluate(button=>button===document.activeElement));
  await other.evaluate(key => localStorage.removeItem(key),key);
  await page.locator('#activities button.favorite[aria-pressed="true"]').waitFor({state:'detached'});
  await favoriteFor('Neu').click();
  await page.locator('#activities button.favorite[aria-pressed="true"]').waitFor();
  assert.equal(await page.evaluate(()=>localStorage.getItem('zazimo.favorites.v2:user:viewer')),'["event:new"]');
  await page.evaluate(()=>{
    document.getElementById('favoritesOnly').checked=true;
    document.getElementById('favoritesOnly').dispatchEvent(new Event('change'));
  });
  assert.deepEqual(await titles(),['Neu']);
  await other.evaluate(key => localStorage.setItem(key, '["event:other"]'),key);
  await cards.locator('h3').filter({ hasText: /^Andere$/ }).waitFor();
  assert.deepEqual(await titles(),['Andere']);
  await other.evaluate(key => localStorage.setItem(key, '["event:new"]'),key);
  await cards.locator('h3').filter({ hasText: /^Neu$/ }).waitFor();
  assert.deepEqual(await titles(),['Neu']);
  await other.close();
  await page.evaluate(()=>{
    const row=remoteActivities.find(a=>a.id==='new');row.name='Neu bearbeitet';render();
  });
  assert.deepEqual(await titles(),['Neu bearbeitet']);
  assert.equal(await favoriteFor('Neu bearbeitet').getAttribute('aria-pressed'),'true');
  await page.evaluate(()=>{
    remoteActivities.find(a=>a.id==='new').name='Neu';
    window.fixturePreviousSession=session;
    session={user:{id:'another-viewer'},access_token:'synthetic-other'};
    render();
  });
  assert.deepEqual(await titles(),[]);
  await page.evaluate(()=>{session=window.fixturePreviousSession;delete window.fixturePreviousSession;render();});
  assert.deepEqual(await titles(),['Neu']);
  await favoriteFor('Neu').click();
  await cards.waitFor({state:'detached'});
  assert.ok(await page.locator('#favoritesOnly').evaluate(el=>el===document.activeElement));
  assert.deepEqual(await titles(),[]);
  await page.evaluate(()=>{
    document.getElementById('favoritesOnly').checked=false;
    document.getElementById('favoritesOnly').dispatchEvent(new Event('change'));
  });
  assert.equal(await favoriteFor('Neu').getAttribute('aria-pressed'),'false');
  // These two different guest records shared the same legacy pipe-delimited ID.
  await page.evaluate(row=>{
    savedActivities.push({...row,name:'A|B',place:'C'},{...row,name:'A',place:'B|C'});
    render();
  },saved);
  await favoriteFor('A|B').click();
  await page.locator('#activities button.favorite[aria-pressed="true"]').waitFor();
  assert.equal(await favoriteFor('A|B').getAttribute('aria-pressed'),'true');
  assert.equal(await favoriteFor('A').getAttribute('aria-pressed'),'false');
  await favoriteFor('A|B').click();
  await page.locator('#activities button.favorite[aria-pressed="true"]').waitFor({state:'detached'});
  await page.evaluate(()=>{savedActivities.splice(-2);render();});
  const german = await combinedSports(page, 'Sport');
  await page.selectOption('#categoryFilter', 'Sport');
  assert.deepEqual(await checkSports(page, 'de'), german);
  assert.deepEqual(await titles(), ['Alt', 'Andere', 'Darts Abend', 'Lokal', 'Neu']);
  await page.selectOption('#subcategoryFilter', 'Bogenschießen');
  assert.deepEqual(await titles(), ['Alt', 'Lokal', 'Neu']);
  await page.selectOption('#languageSelect', 'sk');
  const slovak = await checkSports(page, 'sk');
  assert.deepEqual(new Set(slovak.keys()), new Set(german.keys()));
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
  assert.deepEqual(await combinedSports(page, 'Šport'), slovak);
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
  // The new sport must survive a guest save and remain searchable by its translated label alone.
  await page.locator('.hero button[onclick="showForm()"]').click();
  await page.fill('#name', 'Na piesku');
  for (const field of ['place', 'date', 'description']) await page.fill('#' + field, saved[field]);
  await page.selectOption('#category', 'Sport');
  await page.selectOption('#subcategory', 'Beachvolleyball');
  assert.match(await page.textContent('#previewCategory'), /Šport · Plážový volejbal$/);
  await page.selectOption('#languageSelect', 'de');
  assert.match(await page.textContent('#previewCategory'), /Sport · Beachvolleyball$/);
  await page.selectOption('#languageSelect', 'sk');
  assert.equal(await page.inputValue('#subcategory'), 'Beachvolleyball');
  await page.locator('#activityForm').evaluate(form => form.requestSubmit());
  await page.reload();
  await page.selectOption('#categoryFilter', 'Sport');
  await page.selectOption('#subcategoryFilter', 'Beachvolleyball');
  assert.deepEqual(await titles(), ['Na piesku']);
  assert.match(await cards.locator('.pill').textContent(), /Šport · Plážový volejbal$/);
  await page.selectOption('#languageSelect', 'de');
  assert.equal(await page.inputValue('#subcategoryFilter'), 'Beachvolleyball');
  assert.deepEqual(await titles(), ['Na piesku']);
  await page.selectOption('#languageSelect', 'sk');
  assert.equal(await page.textContent('#subcategoryFilter option:checked'), 'Plážový volejbal');
  await page.click('#resetActivityFilters');
  await page.fill('#activitySearch', 'plazovy volejbal');
  assert.deepEqual(await titles(), ['Na piesku']);
  // Simulate an already loaded, editable profile; the public catalog needs no account or API calls.
  await page.evaluate(() => {
    session = { user: { id: 'viewer', email: 'viewer@example.invalid' }, access_token: 'test-viewer' };
    profileEditor = { owner: session.user.id, epoch: avatarAccountEpoch, ready: true, readOnly: false, revision: 0, controller: new AbortController() };
    document.getElementById('profilePanel').classList.remove('hidden');
    document.getElementById('interests').disabled = false;
  });
  await page.click('#interestPicker > summary');
  await page.fill('#interestCatalog input[type=search]', 'plazovy volejbal');
  const matches = page.locator('#interestCatalog label:visible');
  assert.deepEqual(await matches.allTextContents(), ['Plážový volejbal']);
  await matches.locator('input').check();
  assert.equal(await page.inputValue('#interests'), 'Beachvolleyball');
  await page.selectOption('#languageSelect', 'de');
  await page.fill('#interestCatalog input[type=search]', 'Beachvolleyball');
  assert.equal(await matches.locator('input').isChecked(), true);
  await page.fill('#interests', [...interests.keys()].slice(0, 174).join(', '));
  await page.locator('#profileForm').evaluate(form => form.requestSubmit());
  assert.match(await page.textContent('#profileStatus'), /173/);
  assert.equal((await page.inputValue('#interests')).split(',').length, 174);
  console.log('72 sports in 8 groups, activity and profile search passed at ' + width + 'px');
  assert.deepEqual(writes, []);
  assert.deepEqual(errors, []);
  await context.close();
  console.log('Activity category checks passed at ' + width + 'px');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    for (const width of [1280, 390]) {
      await check(browser, width);
      await checkActivityMap(browser, width);
      await checkNoticePages(browser, width);
      await checkHomeLocale(browser, width);
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
