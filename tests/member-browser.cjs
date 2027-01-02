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
    const profile = (n, display_name) => ({ id: uid(n), display_name, city: 'Rome', interests: ['Hiking', 'Pešia turistika'] });
    const demo = window.demo = {
      session: n => ({ user: { id: uid(n), email: n + '@example.invalid' }, access_token: 'fixture-' + n }),
      searches: [], sends: 0, likes: 0, nearbyCalls: 0, recommendationProfileReads:0, notificationWrites:0, recommendationWrites:0, recommendationEnabled:true
    };
    const notificationRows = new Map();
    const educationSettings=new Map(); demo.educationWrites=0;demo.educationSearches=[];
    const people = [profile(3, '  '), profile(3, 'Roma'), profile(4, 'Blocked')];
    window.fetch = async (url, opts = {}) => {
      const { pathname, searchParams } = new URL(url, location.href);
      const response = data => Response.json(data);
      if (pathname.endsWith('/profiles')) {
        if (searchParams.get('id') === 'eq.' + uid(3)){
          ++demo.recommendationProfileReads;
          return response([{ ...profile(3, 'Roma'), avatar_path: uid(3) + '/fixture.jpg' }]);
        }
        // The base table has unique primary keys. Keep duplicate search RPC candidates below.
        return response(searchParams.has('id') ? [] : [profile(3, 'Roma'), profile(4, 'Blocked')]);
      }
      if (pathname.endsWith('/user_blocks')) return response(searchParams.has('blocked_id') ? [] : [{ blocked_id: uid(4) }]);
      if (pathname.endsWith('/is_platform_admin')) return response(false);
      if (pathname.endsWith('/premium_entitlements')) {
        if (demo.delayPremium) await new Promise(resolve => { demo.releasePremium = resolve; });
        return response(demo.noPremium?[]:[{ user_id:searchParams.get('user_id')?.slice(3),valid_until: '2099-01-01T00:00:00Z' }]);
      }
      if(pathname.endsWith('/my_member_education')){
        const owner=uid(Number((opts.headers?.Authorization||opts.headers?.authorization||'').split('fixture-').at(-1))||1);
        return response(educationSettings.get(owner)||{user_id:owner,education_level:null,discoverable:false,revision:0});
      }
      if(pathname.endsWith('/set_my_member_education')){
        const owner=uid(Number((opts.headers?.Authorization||opts.headers?.authorization||'').split('fixture-').at(-1))||1);
        const body=JSON.parse(opts.body);
        const prior=educationSettings.get(owner);
        if(body.p_revision!==(prior?.revision||0)) return Response.json({message:'education_changed'},{status:409});
        const next={user_id:owner,education_level:body.p_level,discoverable:body.p_discoverable,revision:body.p_revision+1};
        ++demo.educationWrites;
        educationSettings.set(owner,next);
        if(demo.loseEducationReceipt){demo.loseEducationReceipt=false;throw new TypeError('Lost receipt');}
        return response(next);
      }
      if(pathname.endsWith('/search_members_by_education')){
        demo.educationSearches.push(JSON.parse(opts.body));
        if(demo.noPremium||demo.failEducation) return Response.json({message:'Unavailable'},{status:403});
        return response([profile(8,'Academic match')]);
      }
      if (pathname.endsWith('/search_members_advanced')) {
        demo.searches.push(JSON.parse(opts.body));
        if (demo.delaySearch) {
          await new Promise(resolve => { demo.releaseSearch = resolve; });
          return response([profile(7, 'Obsolete')]);
        }
        return response([...people, profile(1, 'Self')]);
      }
      if (pathname.endsWith('/recommendation_preferences')) {
        const owner=searchParams.get('user_id')?.slice(3);
        if(opts.method==='POST'){
          ++demo.recommendationWrites;demo.recommendationEnabled=JSON.parse(opts.body).enabled;
          if(demo.loseRecommendationReply){demo.loseRecommendationReply=false;throw new TypeError('Lost response');}
          return response([]);
        }
        return response([{user_id:owner,enabled:demo.recommendationEnabled}]);
      }
      if (pathname.endsWith('/recommend_members')) return response([{user_id:uid(3),display_name:'Roma'}]);
      if (pathname.endsWith('/nearby_members')) {
        ++demo.nearbyCalls;
        return response([1, 3, 3, 4].map(n => ({ member_id:uid(n), distance_band:'10–25 km' })));
      }
      if (pathname.endsWith('/notification_preferences')) {
        const owner=searchParams.get('user_id')?.slice(3);
        if(!owner)return response([]);
        const row=notificationRows.get(owner)||{user_id:owner,messages:true,friends:true,chats:true,transfers:true,friend_events:false,friend_posts:false,reminders:false,event_changes:true,quiet_enabled:false,quiet_start:'22:00:00',quiet_end:'07:00:00',timezone:'UTC'};
        if(opts.method==='PATCH'){
          ++demo.notificationWrites;
          Object.assign(row,JSON.parse(opts.body));
          notificationRows.set(owner,row);
        }
        return response([{...row}]);
      }
      if (pathname.endsWith('/direct_messages') && opts.method === 'POST') ++demo.sends;
      if (pathname.endsWith('/profile_photo_likes') && opts.method === 'POST') {
        ++demo.likes;
        throw new TypeError('Lost response');
      }
      if (pathname.endsWith('/profile_photo_likes')) {
        const owner=searchParams.get('user_id')?.slice(3);
        if(demo.invalidLikePair&&owner)return response([{user_id:uid(2),profile_id:uid(3)}]);
        return response(demo.likes ? [{user_id:owner||uid(1),profile_id:uid(3)}] : []);
      }
      if (pathname.endsWith('/my_daily_quotas')) return response({ premium: false, contacts_used: 5, likes_used: 4 + demo.likes });
      return response([]);
    };
  });
  await page.goto('https://app.invalid/');
  await page.locator('#languageSelect').selectOption('en');
  await page.evaluate(() => setSession(demo.session(1)));
  const click = id => page.evaluate(id => document.getElementById(id).click(), id);
  await click('peopleOpen');
  await page.waitForFunction(() => demo.searches.length === 1 && memberSearchResult !== null);
  const names = page.locator('#peopleResults h3');
  assert.deepEqual(await names.allTextContents(), ['Roma']);
  // A retired administrator discovery response cannot reveal navigation on reconnect.
  await page.evaluate(()=>{
    const original=api,state=demo.adminNavigationFixture={original,calls:0};
    api=async(path,options,guard,...rest)=>{
      if(path.endsWith('/is_platform_admin')){
        if(++state.calls===1){state.signal=options.signal;state.guard=guard;return new Promise(resolve=>state.release=resolve);}
        return false;
      }
      return original(path,options,guard,...rest);
    };
    void refreshAdminNavigation();
  });
  try {
    await page.waitForFunction(()=>demo.adminNavigationFixture.release);
    await page.context().setOffline(true);
    await page.waitForFunction(()=>demo.adminNavigationFixture.signal.aborted&&!demo.adminNavigationFixture.guard()&&document.getElementById('adminOpen').hidden);
    await page.context().setOffline(false);
    await page.waitForFunction(()=>demo.adminNavigationFixture.calls>=2);
    await page.evaluate(async()=>{demo.adminNavigationFixture.release(true);await new Promise(resolve=>setTimeout(resolve,0));});
    assert.equal(await page.locator('#adminOpen').evaluate(el=>el.hidden),true);
  } finally {
    await page.context().setOffline(false);
    await page.evaluate(()=>{retireAdminNavigation();demo.adminNavigationFixture.release?.(false);api=demo.adminNavigationFixture.original;});
  }
  // A malformed base snapshot must preserve the last valid directory on both viewports.
  const profileSnapshotCheck = await page.evaluate(async () => {
    retireProfileRefresh(); await refreshProfiles();
    const before = JSON.stringify(publicProfiles);
    const original = api;
    api = async (path,...args) => path.startsWith('/rest/v1/profiles?select=id,display_name')
      ? [{id:'bad',display_name:'Duplicate'},{id:'bad',display_name:'Second duplicate'}]
      : original(path,...args);
    try { await refreshProfiles(); return {before,after:JSON.stringify(publicProfiles)}; }
    finally {api=original;}
  });
  assert.match(profileSnapshotCheck.before,/Roma/);
  assert.equal(profileSnapshotCheck.after,profileSnapshotCheck.before);
  // A short page with a malformed profile is also rejected atomically.
  await page.evaluate(async()=>{
    const original=api;
    api=async(path,...args)=>path.endsWith('/search_members_advanced')
      ? [{id:'aaaabbbb-cccc-4ddd-8eee-000000000099',display_name:'Unverified result'},
         {id:'aaaabbbb-cccc-4ddd-8eee-000000000098',display_name:'Bad profile',interests:[42]}]
      : original(path,...args);
    try{await runMemberSearch();}finally{api=original;}
  });
  assert.equal(await page.evaluate(()=>memberSearchResult),null);
  assert.match(await page.locator('#peopleStatus').textContent(),/Server search unavailable.*complete results unknown/);
  assert.ok(!(await names.allTextContents()).includes('Unverified result'));
  await page.evaluate(()=>memberMore.onclick());
  assert.deepEqual(await names.allTextContents(),['Roma']);
  assert.equal(await page.evaluate(()=>memberSearchRetry),false);
  // A malformed oversized RPC page must not be published; retry uses the current query.
  await page.evaluate(async()=>{
    const original=api;
    api=async(path,...args)=>path.endsWith('/search_members_advanced')?Array.from({length:31},()=>({id:'invalid',display_name:'Invalid page'})):original(path,...args);
    try{await runMemberSearch();}finally{api=original;}
  });
  assert.equal(await page.evaluate(()=>memberMore.classList.contains('hidden')),false);
  assert.match(await page.locator('#peopleStatus').textContent(),/Server search unavailable.*complete results unknown/);
  await page.evaluate(()=>memberMore.onclick());
  assert.deepEqual(await names.allTextContents(),['Roma']);
  assert.equal(await page.evaluate(()=>memberSearchRetry),false);
  await page.evaluate(() => { document.getElementById('premiumPeopleFilters').open = true; });
  // Optional educational settings are private by default and changes must be
  // confirmed by the own-account receipt, including a lost save response.
  await page.evaluate(()=>{document.getElementById('educationPrivacy').open=true;});
  await page.waitForFunction(()=>!document.getElementById('educationLevel').disabled);
  assert.equal(await page.locator('#educationLevel').inputValue(),'');
  assert.equal(await page.locator('#educationDiscoverable').isChecked(),false);
  await page.locator('#educationLevel').selectOption('bachelor');
  await page.locator('#educationDiscoverable').check();
  await page.locator('#educationSave').click();
  await page.waitForFunction(()=>demo.educationWrites===1&&!document.getElementById('educationSave').disabled);
  await page.evaluate(()=>{demo.loseEducationReceipt=true;});
  await page.locator('#educationDiscoverable').uncheck();
  await page.locator('#educationSave').click();
  await page.waitForFunction(()=>demo.educationWrites===2&&!document.getElementById('educationSave').disabled);
  assert.equal(await page.locator('#educationDiscoverable').isChecked(),false);
  await page.evaluate(()=>{document.getElementById('educationPrivacy').open=false;});
  await page.locator('#premiumEducation').selectOption('bachelor');
  await page.waitForFunction(()=>demo.educationSearches.at(-1)?.p_level==='bachelor'&&document.querySelector('#peopleResults h3')?.textContent==='Academic match');
  assert.deepEqual(await names.allTextContents(),['Academic match']);
  await page.evaluate(()=>{document.getElementById('nearbyPanel').open=true;});
  await click('nearbySearch');
  assert.equal(await page.locator('#nearbyStatus').textContent(),'Education filtering and nearby search cannot yet be combined.');
  assert.equal(await page.evaluate(()=>demo.nearbyCalls),0);
  await page.evaluate(()=>{document.getElementById('nearbyPanel').open=false;});
  await page.evaluate(()=>{demo.failEducation=true;});
  await page.locator('#premiumEducation').selectOption('master');
  await page.waitForFunction(()=>memberSearchRetry&&demo.educationSearches.at(-1)?.p_level==='master');
  assert.deepEqual(await names.allTextContents(),[]);
  await page.evaluate(async()=>{demo.noPremium=true;demo.failEducation=false;await loadPeoplePremium();});
  assert.equal(await page.locator('#premiumEducation').isDisabled(),true);
  assert.equal(await page.locator('#premiumEducation').inputValue(),'');
  await page.evaluate(async()=>{demo.noPremium=false;await loadPeoplePremium();});
  assert.equal(await page.locator('#premiumEducation').isEnabled(),true);
  await page.locator('#premiumCity').fill('Rome');
  await page.waitForFunction(() => demo.searches.at(-1).premium_city === 'Rome');
  await click('peopleClose');
  const before = await page.evaluate(() => { demo.delayPremium = true; return demo.searches.length; });
  await click('peopleOpen');
  await page.waitForFunction(n => demo.releasePremium && demo.searches.length > n, before);
  assert.equal(await page.evaluate(() => demo.searches.at(-1).premium_city), 'Rome');
  await page.evaluate(() => { demo.delayPremium = false; demo.releasePremium(); });
  await page.evaluate(async()=>{
    const original=api;
    api=async(path,...args)=>path.includes('/premium_entitlements?')
      ? [{user_id:'aaaabbbb-cccc-4ddd-8eee-000000000002',valid_until:'2000-01-01T00:00:00Z'}]
      : original(path,...args);
    try{await loadPeoplePremium();}finally{api=original;}
  });
  assert.equal(await page.locator('#premiumCity').isEnabled(),true);
  assert.equal(await page.locator('#premiumCity').inputValue(),'Rome');

  assert.equal(await page.evaluate(() => demo.nearbyCalls), 0);
  await page.evaluate(() => { document.getElementById('nearbyPanel').open = true; });
  await page.locator('#peopleSearch').fill('pesia');
  const nearby = page.locator('#nearbyResults button');
  await nearby.first().waitFor();
  assert.equal(await nearby.count(), 1);
  assert.match(await nearby.first().textContent(), /Roma.*10–25 km/);
  // An obsolete provider callback must not opt in or turn invalid coordinates into a null revoke.
  const nearbyLocationRecovery=await page.evaluate(async()=>{
    const original=api,originalGeo=navigator.geolocation,originalTimer=window.setTimeout,originalClear=window.clearTimeout;
    const hiddenDescriptor=Object.getOwnPropertyDescriptor(document,"hidden");
    let success,expire,throwProvider=false,writes=[],calls=0;
    const fix={coords:{latitude:48.12345,longitude:11.56789}};
    const flush=async()=>{await nearbyLocationWrite;await Promise.resolve();};
    const restoreHidden=()=>{if(hiddenDescriptor)Object.defineProperty(document,"hidden",hiddenDescriptor);else delete document.hidden;};
    api=async(path,options,guard,...rest)=>{
      if(path.endsWith("/set_member_location")){if(!guard())throw Error("Retired");writes.push(JSON.parse(options.body));return null;}
      return original(path,options,guard,...rest);
    };
    Object.defineProperty(navigator,"geolocation",{configurable:true,value:{getCurrentPosition(ok){calls++;success=ok;if(throwProvider)throw Error("Provider failed");}}});
    window.setTimeout=(fn,ms,...args)=>{if(ms===15000){expire=()=>fn(...args);return 123456787;}return originalTimer(fn,ms,...args);};
    window.clearTimeout=id=>{if(id!==123456787)originalClear(id);};
    try{
      nearbyEnable.onclick();const late=success;expire();late(fix);await flush();
      const timeout=!nearbyEnable.disabled&&writes.length===0;
      nearbyEnable.onclick();success({coords:{latitude:NaN,longitude:NaN}});await flush();
      const invalid=!nearbyEnable.disabled&&writes.length===0;
      nearbyEnable.onclick();const hiddenReply=success;
      Object.defineProperty(document,"hidden",{configurable:true,value:true});
      document.dispatchEvent(new Event("visibilitychange"));hiddenReply(fix);await flush();
      const hidden=!nearbyEnable.disabled&&writes.length===0;restoreHidden();
      throwProvider=true;nearbyEnable.onclick();throwProvider=false;
      const thrown=!nearbyEnable.disabled&&writes.length===0;
      nearbyEnable.onclick();const revokedReply=success;await nearbyDisable.onclick();revokedReply(fix);await flush();
      const revoked=writes.length===1&&writes[0].a===null&&writes[0].b===null;
      nearbyEnable.onclick();const duplicate=success;success(fix);duplicate({coords:{latitude:0,longitude:0}});await flush();
      const once=writes.length===2&&writes[1].a===48.12&&writes[1].b===11.57&&!nearbyEnable.disabled;
      // A stale queued opt-in must not be sent after closing and reopening the view.
      let release;nearbyLocationWrite=new Promise(r=>release=r);
      nearbyEnable.onclick();success(fix);retireNearbyAcquisition();release();await flush();
      const queuedRetired=writes.length===2&&!nearbyEnable.disabled;
      return {timeout,invalid,hidden,thrown,revoked,once,queuedRetired};
    }finally{
      retireNearbyAcquisition();restoreHidden();window.setTimeout=originalTimer;window.clearTimeout=originalClear;api=original;
      if(originalGeo)Object.defineProperty(navigator,"geolocation",{configurable:true,value:originalGeo});else delete navigator.geolocation;
    }
  });
  assert.deepEqual(nearbyLocationRecovery,{timeout:true,invalid:true,hidden:true,thrown:true,revoked:true,once:true,queuedRetired:true});
  await page.evaluate(() => { document.getElementById('nearbyPanel').open = false; });
  await page.waitForFunction(() => !document.getElementById('nearbyResults').childElementCount);
  await page.locator('#peopleSearch').fill('');
  await page.locator('#languageSelect').selectOption('de');
  await click('messagesOpen');
  const contacts = page.locator('#messageForm #contactQuota');
  await contacts.filter({ hasText: /0 von 5.*Bestehende Chats.*24 Stunden/ }).waitFor();
  assert.equal(await page.locator('#messageForm button[type=submit]').isEnabled(), true);
  // The pending limit read must switch languages without replaying a send.
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = async (url,opts) => {
      if (String(url).endsWith('/my_daily_quotas')) {
        window.fetch = original;
        await new Promise(resolve => { demo.resumeQuota = resolve; });
      }
      return original(url,opts);
    };
    document.getElementById('messageStatus').textContent = memberNotice('contacts');
    void refreshDailyQuotas();
  });
  await page.waitForFunction(()=>!!demo.resumeQuota);
  await page.locator('#languageSelect').selectOption('sk');
  assert.equal(await page.locator('#quotaDetails summary').textContent(),'Denné limity · Free / Premium');
  assert.equal(await page.locator('#quotaRefresh').textContent(),'Načítavam…');
  assert.equal(await page.locator('#quotaSummary').textContent(),'Načítavam limity…');
  assert.match(await page.locator('#messageStatus').textContent(),/5 nových ľudí/);
  await page.evaluate(()=>demo.resumeQuota());
  await contacts.filter({hasText:/0 z 5.*24 hodinách/}).waitFor();
  assert.equal(await page.locator('#quotaRefresh').textContent(),'Obnoviť');
  await page.locator('#languageSelect').selectOption('pl');
  await contacts.filter({hasText:/Nowe kontakty.*0 z 5.*24 godziny/}).waitFor();
  assert.equal(await page.locator('#quotaRefresh').textContent(),'Odśwież');
  await page.locator('#languageSelect').selectOption('de');
  await contacts.filter({hasText:/0 von 5.*Bestehende Chats/}).waitFor();
  assert.equal(await page.evaluate(()=>demo.sends),0);
  // The cached card has stale details. Render the current directory projection.
  await page.evaluate(() => {demo.invalidLikePair=true;return openMemberProfile({ ...publicProfiles.find(p => p.display_name === 'Roma'),
    display_name: 'Old name', city: 'Old city', avatar_path: null });});
  assert.equal(await page.locator('dialog[data-member-profile-dialog] h2').innerText(), 'Roma');
  assert.equal(await page.getByRole('dialog',{name:'Roma',exact:true}).isVisible(),true);
  assert.doesNotMatch(await page.locator('dialog[data-member-profile-dialog]').innerText(), /Old name|Old city/);
  const photoAction=page.locator('dialog[data-member-profile-dialog] [data-photo-like-action]');
  await page.waitForFunction(()=>{const b=document.querySelector('[data-photo-like-action]');return b&&!b.disabled&&!b.hasAttribute('aria-pressed');});
  assert.equal(await page.evaluate(()=>demo.likes),0);
  await page.evaluate(()=>{demo.invalidLikePair=false;});
  await photoAction.click();
  const like = photoAction;
  await page.waitForFunction(()=>document.querySelector('[data-photo-like-action]')?.getAttribute('aria-pressed')==='false');
  const likes = page.locator('dialog[open] [data-photo-like-quota]');
  await likes.filter({ hasText: /Foto-Likes.*1 von 5/ }).waitFor();
  await like.click();
  await page.waitForFunction(() => document.querySelector('dialog[data-member-profile-dialog] button[aria-pressed="true"]'));
  assert.equal(await page.evaluate(() => demo.likes), 1);
  await likes.filter({ hasText: /0 von 5.*24 Stunden/ }).waitFor();
  assert.equal(await like.isEnabled(), true);

  await page.context().setOffline(true);
  await page.waitForFunction(() => !navigator.onLine && document.getElementById('peopleStatus').textContent.includes('Offline'));
  assert.equal(await like.isDisabled(), true);
  assert.match(await likes.textContent(), /Offline/);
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

  // A profile request may stall during session refresh or body decoding.
  // Expiry must release the modal for read-only retry, and a late private
  // projection must never replace a newer snapshot.
  await page.evaluate(()=>{
    const original=api,originalTimer=window.setTimeout;
    const id=demo.session(3).user.id;
    demo.profileReadAttempts=0;
    window.setTimeout=(fn,ms,...args)=>{
      if(ms===12000&&document.querySelector('dialog[data-member-profile-dialog][open]')&&!demo.profileDeadline){
        demo.profileDeadline=()=>fn(...args);
        return originalTimer(()=>{},120000);
      }
      return originalTimer(fn,ms,...args);
    };
    api=async(path,options,guard,...rest)=>{
      if(path.startsWith('/rest/v1/profiles?select=id,display_name,city,bio,interests,avatar_path&id=eq.')&&path.includes(id)){
        ++demo.profileReadAttempts;
        if(!guard()||!options.signal||!options.strictJson)throw Error('Missing profile request guard');
        if(demo.profileReadAttempts===1){
          await new Promise(resolve=>demo.releaseExpiredProfile=resolve);
          return [{id,display_name:'Expired private name',city:'Expired private city'}];
        }
        if(demo.profileReadAttempts===2)return [{id:demo.session(2).user.id,display_name:'Foreign private name'}];
      }
      return original(path,options,guard,...rest);
    };
    demo.restoreProfileRead=()=>{api=original;window.setTimeout=originalTimer;};
    void openMemberProfile({id});
  });
  const profileDialog=page.locator('dialog[data-member-profile-dialog][open]');
  const profileRetry=profileDialog.locator('[data-member-profile-retry]');
  await page.waitForFunction(()=>demo.profileDeadline&&demo.releaseExpiredProfile);
  await page.evaluate(()=>demo.profileDeadline());
  await profileRetry.waitFor();
  await profileRetry.click();
  await page.waitForFunction(()=>demo.profileReadAttempts===2&&!document.querySelector('[data-member-profile-retry]').disabled);
  assert.doesNotMatch(await profileDialog.innerText(),/Foreign private name/);
  await profileRetry.click();
  await profileDialog.getByRole('heading',{name:'Roma',exact:true}).waitFor();
  await page.evaluate(()=>demo.releaseExpiredProfile());
  assert.equal(await page.evaluate(()=>demo.profileReadAttempts),3);
  assert.doesNotMatch(await profileDialog.innerText(),/Expired private name|Expired private city/);
  await page.evaluate(()=>{demo.restoreProfileRead();document.querySelector('dialog[data-member-profile-dialog][open]').close();});

  // Account retirement closes an in-flight dialog. Late results do not
  // recreate it or disclose its old projection under the new account.
  await page.evaluate(()=>{
    const original=api,id=demo.session(3).user.id;
    api=async(path,...args)=>{
      if(path.startsWith('/rest/v1/profiles?select=id,display_name,city,bio,interests,avatar_path&id=eq.')&&path.includes(id)){
        await new Promise(resolve=>demo.releaseRetiredProfile=resolve);
        return [{id,display_name:'Retired private name'}];
      }
      return original(path,...args);
    };
    demo.restoreRetiredProfile=()=>api=original;
    void openMemberProfile({id});
  });
  await page.waitForFunction(()=>typeof demo.releaseRetiredProfile==='function');
  await page.evaluate(async()=>{await setSession(demo.session(2));demo.releaseRetiredProfile();demo.restoreRetiredProfile();await setSession(demo.session(1));});
  assert.equal(await page.locator('dialog[data-member-profile-dialog]').count(),0);
  assert.doesNotMatch(await page.locator('body').innerText(),/Retired private name/);
  await click('peopleOpen');
  await page.waitForFunction(()=>memberSearchResult!==null);

  // A successful server write with a lost reply must be reconciled, not replayed.
  await page.evaluate(async()=>{await refreshMemberRecommendations();demo.loseRecommendationReply=true;recToggle.checked=false;recToggle.dispatchEvent(new Event('change'));});
  await page.waitForFunction(()=>demo.recommendationWrites===1&&!recToggle.disabled&&!recToggle.checked&&recRoot.hidden);
  await page.evaluate(()=>{recToggle.checked=true;recToggle.dispatchEvent(new Event('change'));});
  await page.waitForFunction(()=>demo.recommendationWrites===2&&!recToggle.disabled&&recToggle.checked&&!recRoot.hidden&&recRoot.querySelector('button'));
  await page.evaluate(async()=>{await refreshMemberRecommendations();demo.retiredRecommendation=document.querySelector('#recommendationsResults button');if(!demo.retiredRecommendation)throw Error('Missing recommendation card');});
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
  assert.equal(await contacts.textContent(), '');
  await page.evaluate(async()=>{
    await refreshMemberRecommendations();
    const old=demo.retiredRecommendation,fresh=document.querySelector('#recommendationsResults button');
    if(!fresh||old.isConnected||fresh===old)throw Error('Recommendation card was not retired');
    const before=demo.recommendationProfileReads;
    await old.onclick();if(demo.recommendationProfileReads!==before)throw Error('Retired recommendation dispatched a read');
    await fresh.onclick();if(demo.recommendationProfileReads!==before+1)throw Error('Fresh recommendation did not dispatch');
  });
  await page.evaluate(()=>{document.getElementById('notificationsOpen').click();notificationSettings.open=true;});
  await page.waitForFunction(()=>notificationSettingsBody.querySelectorAll('input[type=checkbox]').length>=9);
  await page.evaluate(()=>{demo.retiredNotificationSetting=notificationSettingsBody.querySelector('input[type=checkbox]');});
  await page.evaluate(async()=>{await setSession(demo.session(2));await setSession(demo.session(1));});
  assert.equal(await page.evaluate(()=>notificationSettings.open),false);
  assert.equal(await page.evaluate(()=>notificationSettingsBody.childElementCount),0);
  await page.evaluate(()=>{document.getElementById('notificationsOpen').click();notificationSettings.open=true;});
  await page.waitForFunction(()=>notificationSettingsBody.querySelectorAll('input[type=checkbox]').length>=9);
  await page.evaluate(async()=>{const before=demo.notificationWrites,old=demo.retiredNotificationSetting,fresh=notificationSettingsBody.querySelector('input[type=checkbox]');if(old.isConnected)throw Error('Retired setting still connected');old.checked=false;await old.onchange();if(demo.notificationWrites!==before)throw Error('Retired preference dispatched');fresh.checked=false;await fresh.onchange();if(demo.notificationWrites!==before+1)throw Error('Fresh preference did not dispatch');});
  // Group settings must not trust a membership response for another account.
  await page.evaluate(async()=>{
    const user=session.user.id,group='00000000-0000-4000-8000-000000000123';
    const root=document.createElement('div');
    let reads=0;
    await groupNotificationSettings(user,root,()=>true,async(path)=>{
      reads++;if(!path.includes('select=group_id,user_id&'))throw Error('Missing membership owner projection');
      return [{group_id:group,user_id:'00000000-0000-4000-8000-000000000999'}];
    });
    if(reads!==1||root.querySelector('input')||!root.textContent)throw Error('Foreign membership exposed a group choice');
    root.replaceChildren();reads=0;
    await groupNotificationSettings(user,root,()=>true,async(path)=>{
      reads++;return path.includes('/community_members?')?[{group_id:group,user_id:user}]:[{id:group,name:'Fixture group'}];
    });
    if(reads!==2||root.querySelectorAll('input').length!==1||!root.textContent.includes('Fixture group'))throw Error('Valid group choice did not recover');
  });
  // Shared recipient snapshot survives a valid token rotation but not a retired epoch.
  const snapshot=await page.evaluate(async()=>{
    const original=api,originalSession=session;
    let release,entered,guard,calls=0;
    const waiting=new Promise(resolve=>entered=resolve);
    profileRefreshFlight=null;
    api=async(path,options,canSend,...rest)=>{
      if(path.startsWith('/rest/v1/profiles?select=id,display_name,city,bio,interests,avatar_path&limit=1000')){
        calls++;
        if(calls===1){guard=canSend;entered();return new Promise(resolve=>release=resolve);}
        return [{id:'fresh-fixture',display_name:'Fresh fixture'}];
      }
      return original(path,options,canSend,...rest);
    };
    try{
      const old=refreshProfiles();await waiting;
      session={...session,access_token:'rotated-fixture'};
      const same=refreshProfiles(),rotated=guard()&&calls===1;
      ++avatarAccountEpoch;
      await refreshProfiles();
      const retired=!guard();
      release([{id:'obsolete-fixture',display_name:'Obsolete fixture'}]);
      await Promise.all([old,same]);
      const ids=publicProfiles.map(x=>x.id),options=[...document.getElementById('messageRecipient').options].map(x=>x.value);
      return {rotated,retired,calls,ids,options};
    }finally{api=original;session=originalSession;profileRefreshFlight=null;await refreshProfiles();}
  });
  assert.deepEqual(snapshot,{rotated:true,retired:true,calls:2,ids:['fresh-fixture'],options:['fresh-fixture']});
  // Received-like reads reject foreign rows and recover on actual mobile/desktop DOM.
  await page.evaluate(()=>{
    const original=api;demo.receivedReadCalls=0;
    api=async(path,options,guard,...rest)=>{
      if(path.startsWith('/rest/v1/profile_photo_likes?profile_id=eq.')){
        if(!guard())throw Error('Retired received-like request');
        const owner=session.user.id,peer='aaaabbbb-cccc-4ddd-8eee-000000000003';
        const n=++demo.receivedReadCalls;
        return n===1?[{profile_id:peer,user_id:peer,created_at:'2026-12-29T08:24:00+00:00'}]:
          n===2?[{profile_id:owner,user_id:peer,created_at:'2026-12-29T08:24:00+00:00'}]:[];
      }
      return original(path,options,guard,...rest);
    };
    document.getElementById('receivedLikes').open=true;
  });
  const received=page.locator('#receivedLikesList');
  await page.waitForFunction(()=>document.querySelector('#receivedLikesList p')?.textContent==='Likes nicht verfügbar.');
  await page.evaluate(()=>document.querySelector('#receivedLikesList > button').click());
  await page.waitForFunction(()=>document.querySelectorAll('#receivedLikesList .chat-identity').length===1);
  await page.evaluate(()=>{demo.retiredReceivedButton=document.querySelector('#receivedLikesList > button');demo.retiredReceivedButton.click();});
  await page.waitForFunction(()=>document.querySelector('#receivedLikesList p')?.textContent==='Alle Foto-Likes geladen.');
  await page.evaluate(async()=>{await setSession(demo.session(2));await setSession(demo.session(1));await demo.retiredReceivedButton.onclick();});
  assert.equal(await page.evaluate(()=>demo.receivedReadCalls),3);
  assert.equal(await received.locator('.chat-identity').count(),0);
  // Privacy preference must be read back after an ambiguous response and reset on logout.
  await page.evaluate(()=>{
    const original=api;demo.presenceVisible=true;demo.presenceWrites=0;demo.presenceReads=0;
    api=async(path,options,guard,...rest)=>{
      if(path.includes('/member_presence?select=user_id,visible')){
        if(!guard())throw Error('Retired presence read');
        ++demo.presenceReads;return [{user_id:session.user.id,visible:demo.presenceVisible}];
      }
      if(path.includes('/rpc/set_presence_visibility')){
        if(!guard())throw Error('Retired presence write');
        ++demo.presenceWrites;demo.presenceVisible=JSON.parse(options.body).show_online;
        throw Error('Simulated lost response');
      }
      return original(path,options,guard,...rest);
    };
    document.getElementById('presencePrivacy').open=true;
  });
  await page.waitForFunction(()=>!document.getElementById('presenceSave').disabled);
  await page.evaluate(()=>{document.getElementById('presenceVisible').checked=false;document.getElementById('presenceSave').click();});
  await page.waitForFunction(()=>document.getElementById('presenceStatus').textContent==='Aktuelle Einstellung bestätigt.');
  assert.deepEqual(await page.evaluate(()=>[demo.presenceWrites,demo.presenceReads,document.getElementById('presenceVisible').checked]),[1,2,false]);
  await page.evaluate(async()=>{await setSession(demo.session(2));await setSession(demo.session(1));await document.getElementById('presenceSave').onclick();});
  assert.deepEqual(await page.evaluate(()=>[demo.presenceWrites,document.getElementById('presencePrivacy').open,document.getElementById('presenceSave').disabled,document.getElementById('presenceStatus').textContent]),[1,false,true,'']);
  // Relationship and badge preferences recover uncertain saves without changing product rules.
  await page.evaluate(async()=>{
    const original=api;demo.preferenceWrites=[];demo.relationshipPreference={seeking_relationship:true,anti_dating:false};demo.badgeVisible=true;
    api=async(path,options,guard,...rest)=>{
      if(path.includes('/relationship_preferences')||path.includes('/premium_badge_preferences')){
        if(!guard())throw Error('Retired preference');
        const relationship=path.includes('/relationship_preferences');
        if(options.method==='POST'){
          const row=JSON.parse(options.body);demo.preferenceWrites.push(row);
          if(relationship)demo.relationshipPreference={seeking_relationship:row.seeking_relationship,anti_dating:row.anti_dating};
          else demo.badgeVisible=row.show_badge;
          throw Error('Simulated lost response');
        }
        return [{user_id:session.user.id,...(relationship?demo.relationshipPreference:{show_badge:demo.badgeVisible})}];
      }
      return original(path,options,guard,...rest);
    };
    document.getElementById('relationshipPrivacy').open=true;
    await badgePreferenceView.load();
  });
  await page.waitForFunction(()=>!document.getElementById('relationshipSave').disabled&&!document.getElementById('saveBadgePreference').disabled);
  await page.evaluate(async()=>{document.getElementById('relationshipMode').value='anti';await document.getElementById('relationshipSave').onclick();document.getElementById('showPremiumBadge').checked=false;await document.getElementById('saveBadgePreference').onclick();});
  assert.deepEqual(await page.evaluate(()=>demo.preferenceWrites.map(({user_id,...row})=>row)),[{seeking_relationship:false,anti_dating:true},{show_badge:false}]);
  assert.deepEqual(await page.evaluate(()=>[document.getElementById('relationshipStatus').textContent,document.getElementById('badgePreferenceStatus').textContent]),['Aktuelle Einstellung bestätigt.','Aktuelle Einstellung bestätigt.']);
  await page.evaluate(async()=>{await setSession(demo.session(2));await setSession(demo.session(1));await document.getElementById('relationshipSave').onclick();});
  assert.deepEqual(await page.evaluate(()=>[demo.preferenceWrites.length,document.getElementById('relationshipPrivacy').open,document.getElementById('relationshipSave').disabled]),[2,false,true]);
  // History settings use an owner-scoped snapshot; an uncertain write is never replayed.
  await page.evaluate(()=>{
    const original=api;demo.historyWrites=0;demo.historyVisible=true;demo.historyForeign=true;demo.historyReads=0;demo.historyMalformed=true;
    api=async(path,options,guard,...rest)=>{
      if(path.includes('/activity_history_preferences')){
        if(!guard())throw Error('Retired history setting');
        if(options.method==='POST'){demo.historyWrites++;demo.historyVisible=JSON.parse(options.body).visible;throw Error('Lost save response');}
        return [{user_id:demo.historyForeign?demo.session(2).user.id:session.user.id,visible:demo.historyVisible}];
      }
      if(path.includes('/rpc/member_activity_history')){
        if(!guard())throw Error('Retired history request');
        if(options.strictJson!==true||options.redirect!=='error'||options.cache!=='no-store')throw Error('Unsafe history transport');
        demo.historyReads++;
        const row={id:demo.session(7).user.id,title:'Verified walk',starts_at:demo.historyMalformed?'not-a-date':'2026-01-01T10:00:00Z',organized:true,joined:true};
        if(demo.historyHold){demo.historySignal=options.signal;await new Promise(resolve=>demo.historyRelease=resolve);}
        return demo.historyDuplicate?[row,{...row}]:[row];
      }
      if(demo.historyBlockPeer&&path.includes('/user_blocks?')&&path.includes('select=blocked_id&order=blocked_id.asc'))
        return path.includes('blocked_id=gt.')?[]:[{blocked_id:demo.session(3).user.id},{blocked_id:demo.session(4).user.id}];
      return original(path,options,guard,...rest);
    };
    document.getElementById('historyPrivacy').open=true;
  });
  await page.waitForFunction(()=>!document.getElementById('historyRetry').hidden);
  assert.equal(await page.locator('#historySave').isDisabled(),true);
  await page.evaluate(async()=>{demo.historyForeign=false;await document.getElementById('historyRetry').onclick();document.getElementById('historyVisible').checked=false;await document.getElementById('historySave').onclick();});
  assert.deepEqual(await page.evaluate(()=>[demo.historyWrites,document.getElementById('historyVisible').checked,document.getElementById('historyStatus').textContent]),[1,false,'Aktuelle Einstellung bestätigt.']);
  await page.evaluate(()=>openActivityHistory(session.user.id));
  const history=page.locator('dialog[data-activity-history]');
  assert.match(await history.innerText(),/Verlauf derzeit nicht verfügbar/);
  assert.doesNotMatch(await history.innerText(),/Verified walk/);
  await page.evaluate(()=>{demo.historyMalformed=false;});
  await history.getByRole('button',{name:'Erneut versuchen'}).click();
  await history.getByText('Verified walk',{exact:false}).first().waitFor();
  // Suspended or malformed history must not retain an earlier complete snapshot.
  await page.evaluate(()=>{demo.historyDuplicate=true;window.dispatchEvent(new Event('pagehide'));});
  assert.doesNotMatch(await history.innerText(),/Verified walk/);
  await history.getByRole('button',{name:'Erneut versuchen'}).click();
  await history.getByRole('button',{name:'Erneut versuchen'}).waitFor();
  assert.match(await history.innerText(),/Verlauf derzeit nicht verfügbar/);
  assert.doesNotMatch(await history.innerText(),/Verified walk/);
  await page.evaluate(()=>{demo.historyDuplicate=false;demo.historyHold=true;});
  await history.getByRole('button',{name:'Erneut versuchen'}).click();
  await page.waitForFunction(()=>demo.historyRelease);
  try{
    await page.context().setOffline(true);
    await page.waitForFunction(()=>demo.historySignal.aborted);
    await page.evaluate(()=>{demo.historyHold=false;demo.historyRelease();});
    assert.doesNotMatch(await history.innerText(),/Verified walk/);
  }finally{await page.context().setOffline(false);}
  await history.getByRole('button',{name:'Erneut versuchen'}).click();
  await history.getByText('Verified walk',{exact:false}).first().waitFor();
  await history.getByRole('button',{name:'Schließen'}).click();
  await page.evaluate(()=>openActivityHistory(demo.session(3).user.id));
  await history.getByText('Verified walk',{exact:false}).first().waitFor();
  await page.evaluate(async()=>{demo.historyBlockPeer=true;await loadBlocks();});
  assert.equal(await history.count(),0);
  await page.evaluate(async()=>{demo.historyBlockPeer=false;await loadBlocks();await openActivityHistory(session.user.id);});
  await history.getByText('Verified walk',{exact:false}).first().waitFor();
  await page.evaluate(async()=>{await setSession(demo.session(2));await setSession(demo.session(1));await document.getElementById('historySave').onclick();});
  assert.deepEqual(await page.evaluate(()=>[demo.historyWrites,document.querySelectorAll('dialog[data-activity-history]').length,document.getElementById('historySave').disabled]),[1,0,true]);
  // Visit sharing requires both a verified setting and a fresh exact-owner server read.
  await page.evaluate(async()=>{
    const original=api;demo.visitWrites=0;demo.visitReports=0;demo.visitShare=false;demo.visitForeign=true;
    api=async(path,options,guard,...rest)=>{
      if(path.includes('/visit_preferences')){
        if(!guard())throw Error('Retired visit preference');
        if(options.method==='POST'){demo.visitWrites++;demo.visitShare=JSON.parse(options.body).share_visits;throw Error('Lost save response');}
        return [{user_id:demo.visitForeign?demo.session(2).user.id:session.user.id,share_visits:demo.visitShare}];
      }
      if(path.endsWith('/profile_visits')&&options.method==='POST'){
        if(!guard())throw Error('Retired visit report');
        demo.visitReports++;return null;
      }
      return original(path,options,guard,...rest);
    };
    await visitPreferenceView.load();
  });
  assert.equal(await page.locator('#visitSettingsSave').isDisabled(),true);
  assert.equal(await page.locator('#visitPreferenceRetry').isHidden(),false);
  await page.evaluate(async()=>{
    demo.visitForeign=false;await document.getElementById('visitPreferenceRetry').onclick();
    document.getElementById('shareVisits').checked=true;await document.getElementById('visitSettingsSave').onclick();
    await recordMemberVisit(session.user.id,'aaaabbbb-cccc-4ddd-8eee-000000000003',()=>true);
    demo.visitForeign=true;
    await recordMemberVisit(session.user.id,'aaaabbbb-cccc-4ddd-8eee-000000000003',()=>true);
    demo.visitForeign=false;document.getElementById('shareVisits').checked=false;
    await recordMemberVisit(session.user.id,'aaaabbbb-cccc-4ddd-8eee-000000000003',()=>true);
    await document.getElementById('visitSettingsSave').onclick();
  });
  assert.deepEqual(await page.evaluate(()=>[demo.visitWrites,demo.visitReports,document.getElementById('shareVisits').checked,document.getElementById('visitPreferenceStatus').textContent]),[2,1,false,'Aktuelle Einstellung bestätigt.']);
  // Premium status is exact-owner, deadline-bounded, and retired on close/account switch.
  await page.evaluate(async()=>{
    const original=api;demo.premiumStatusMode='foreign';
    api=async(path,options,guard,...rest)=>{
      if(path.includes('/premium_entitlements?select=user_id,valid_until')&&path.endsWith('&limit=2')){
        if(!guard())throw Error('Retired premium status');
        return demo.premiumStatusMode==='free'?[]:[{user_id:demo.premiumStatusMode==='foreign'?demo.session(2).user.id:session.user.id,valid_until:'2099-01-01T00:00:00Z'}];
      }
      return original(path,options,guard,...rest);
    };
    document.getElementById('premiumOpen').click();
  });
  await page.waitForFunction(()=>!document.getElementById('premiumStatusRetry').hidden);
  assert.match(await page.locator('#premiumAccountStatus').textContent(),/nicht verfügbar/);
  await page.evaluate(async()=>{demo.premiumStatusMode='premium';await document.getElementById('premiumStatusRetry').onclick();});
  assert.match(await page.locator('#premiumAccountStatus').textContent(),/Premium aktiv/);
  await page.evaluate(async()=>{await setSession(demo.session(2));await setSession(demo.session(1));demo.premiumStatusMode='free';document.getElementById('premiumOpen').click();});
  await page.waitForFunction(()=>document.getElementById('premiumAccountStatus').textContent==='Dein aktueller Tarif: Free');
  assert.equal(await page.locator('#premiumExpiryHint').textContent(),'');
  await page.locator('#premiumClose').click();
  assert.equal(await page.locator('#premiumAccountStatus').textContent(),'');
  // Exercise the real notification poll across a genuine browser offline event.
  // The fake transport deliberately ignores AbortSignal and returns its old reply later.
  await page.evaluate(()=>{
    retireNotificationRefresh();
    const original=api,state=demo.notificationPoll={reads:0,entered:false,original};
    const user=session.user.id;
    state.row=n=>({id:'aaaabbbb-cccc-4ddd-8eee-'+String(n).padStart(12,'0'),recipient_id:user,status:'pending'});
    api=async(path,options,guard,...rest)=>{
      if(path.startsWith('/rest/v1/friendships?recipient_id=eq.')&&path.includes('status=eq.pending&select=id,recipient_id,status&limit=1000')){
        ++state.reads;
        if(state.reads===1){
          state.signal=options.signal;state.guard=guard;state.entered=true;
          return new Promise(resolve=>state.release=resolve);
        }
        return [state.row(801),state.row(802)];
      }
      return original(path,options,guard,...rest);
    };
    state.old=refreshNotifications();
  });
  try {
    await page.waitForFunction(()=>demo.notificationPoll.entered);
    await page.context().setOffline(true);
    await page.waitForFunction(()=>!navigator.onLine&&demo.notificationPoll.signal.aborted&&!demo.notificationPoll.guard()&&!notificationRefreshRunning);
    await page.context().setOffline(false);
    await page.waitForFunction(()=>navigator.onLine&&demo.notificationPoll.reads>=2&&!notificationRefreshRunning&&document.getElementById('notificationsList').textContent.includes('2'));
    const snapshot=await page.evaluate(()=>({bell:document.getElementById('notificationsOpen').textContent,list:document.getElementById('notificationsList').textContent}));
    assert.match(snapshot.bell,/2/);
    await page.evaluate(async()=>{
      demo.notificationPoll.release([demo.notificationPoll.row(803)]);
      await demo.notificationPoll.old;
      await new Promise(resolve=>setTimeout(resolve,0));
    });
    assert.deepEqual(await page.evaluate(()=>({bell:document.getElementById('notificationsOpen').textContent,list:document.getElementById('notificationsList').textContent})),snapshot);
  } finally {
    await page.context().setOffline(false);
    await page.evaluate(()=>{retireNotificationRefresh();demo.notificationPoll.release?.([]);api=demo.notificationPoll.original;});
  }
  // A failed private recipient category must not hide independent known counts.
  await page.evaluate(async()=>{
    retireNotificationRefresh();
    const user=session.user.id,keys=["notifications","reminders","eventChanges","quietHours","friendNotificationSeen","groupNotifications"].map(key=>"zazimo."+key+"."+user);
    const saved=keys.map(key=>[key,localStorage.getItem(key)]);
    const bell=document.getElementById("notificationsOpen"),list=document.getElementById("notificationsList");
    const id=i=>"aaaabbbb-cccc-4ddd-8eee-"+String(i).padStart(12,"0");
    const pending=i=>({id:id(i),recipient_id:user,status:"pending"});
    const categories=["messages","friends","transfers"];
    const labels=[noticeText(0)+": 1",noticeText(1)+": 2",noticeText(3)+"3"];
    let failures=new Set(),disabled=new Set(),reads=[];
    const request=async(path)=>{
      if(path.startsWith("/rest/v1/notification_preferences?"))return [{user_id:user,messages:!disabled.has("messages"),friends:!disabled.has("friends"),transfers:!disabled.has("transfers"),chats:false,friend_events:false,friend_posts:false,reminders:false,event_changes:false,quiet_enabled:false,quiet_start:"22:00:00",quiet_end:"07:00:00",timezone:"UTC"}];
      const category=path.startsWith("/rest/v1/direct_messages?")?"messages":path.startsWith("/rest/v1/friendships?")?"friends":path.startsWith("/rest/v1/ownership_transfer_requests?")?"transfers":null;
      if(!category)return [];
      reads.push(category);
      if(failures.has(category))throw Error("fixture transport failure");
      if(category==="messages")return [{id:id(901),recipient_id:user,read_at:null}];
      if(category==="friends")return [pending(902),pending(903)];
      return [pending(904),pending(905),pending(906)];
    };
    try{
      localStorage.setItem("zazimo.groupNotifications."+user,"[]");
      for(const failed of [["messages"],["friends"],["transfers"],categories,[]]){
        failures=new Set(failed);reads=[];
        await performNotificationRefresh(user,()=>session?.user?.id===user,request);
        const count=categories.reduce((n,key,i)=>n+(failures.has(key)?0:i+1),0);
        const expected=failed.length?(count?count+"+":"?"):String(count);
        if(bell.getAttribute("aria-label")!==expected+" Benachrichtigungen")throw Error("Invalid partial count "+failed.join(",")+": "+bell.getAttribute("aria-label"));
        const buttons=[...list.querySelectorAll("button")].map(node=>node.textContent);
        categories.forEach((key,i)=>{if(buttons.includes(labels[i])===failures.has(key))throw Error("Wrong recipient row "+key);});
        if(buttons.includes(eventNoticeText(8))!==!!failed.length||reads.length!==3)throw Error("Invalid category retry or dispatch");
      }
      disabled=new Set(categories);reads=[];failures=new Set(categories);
      await performNotificationRefresh(user,()=>session?.user?.id===user,request);
      if(reads.length||bell.getAttribute("aria-label")!=="0 Benachrichtigungen")throw Error("Disabled categories must not be fetched");
    }finally{
      for(const [key,value] of saved){if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value);}
      retireNotificationRefresh();void refreshNotifications();
    }
  });
  // Real DOM notification acknowledgement: malformed receipt is reconciled, never replayed.
  await page.evaluate(async()=>{
    retireNotificationRefresh();
    const original=api,originalRefresh=refreshNotifications,user=session.user.id;
    const id='00000000-0000-4000-8000-000000000221';
    const list=document.getElementById('notificationsList');
    let writes=0,refreshes=0;
    try{
      api=async(path,options,guard)=>{
        if(!guard()||options.signal.aborted||options.redirect!=='error'||options.headers.Prefer!=='return=representation')
          throw Error('Missing notification receipt guard');
        writes++;
        return [{id,user_id:'wrong-account',read_at:JSON.parse(options.body).read_at}];
      };
      refreshNotifications=()=>{refreshes++;};
      list.replaceChildren();
      renderEventChanges(list,{rows:[{id,title:'receipt browser fixture',kind:'changed',time_changed:true,location_changed:false,created_at:'2026-01-02T03:04:05.001002Z'}],total:1,more:false,partial:false},user,null);
      const mark=list.querySelector('button');
      if(!mark)throw Error('Missing notification acknowledgement');
      await mark.onclick();
      if(writes!==1||refreshes!==1||mark.disabled)throw Error('Ambiguous notification receipt did not reconcile');
      list.replaceChildren();await mark.onclick();
      if(writes!==1)throw Error('Detached notification acknowledgement dispatched');
    }finally{api=original;refreshNotifications=originalRefresh;list.replaceChildren();void refreshNotifications();}
  });
  // Private warning history must not republish a closed panel's delayed response.
  await page.evaluate(()=>{
    const panel=document.getElementById('memberWarnings'),original=api;
    panel.open=false;retireMemberWarnings();
    const state=demo.warningRead={original,reads:0};
    api=async(path,options,guard,...rest)=>{
      if(path.startsWith('/rest/v1/member_warnings?')){
        ++state.reads;
        const row=n=>({id:'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),user_id:session.user.id,created_at:'2026-01-02T03:04:05.123456+00:00',reason:n===1?'obsolete warning fixture':'fresh warning fixture'});
        if(state.reads===1){state.signal=options.signal;state.guard=guard;return new Promise(resolve=>state.release=()=>resolve([row(1)]));}
        return [row(2)];
      }
      return original(path,options,guard,...rest);
    };
  });
  try {
    await page.evaluate(()=>{document.getElementById('memberWarnings').open=true;});
    await page.waitForFunction(()=>demo.warningRead.release);
    await page.evaluate(()=>{document.getElementById('memberWarnings').open=false;});
    await page.waitForFunction(()=>demo.warningRead.signal.aborted&&!demo.warningRead.guard()&&!document.getElementById('memberWarningsList').childElementCount);
    await page.evaluate(()=>{document.getElementById('memberWarnings').open=true;});
    await page.waitForFunction(()=>document.getElementById('memberWarningsList').textContent.includes('fresh warning fixture'));
    await page.evaluate(async()=>{demo.warningRead.release();await new Promise(resolve=>setTimeout(resolve,0));});
    assert.doesNotMatch(await page.locator('#memberWarningsList').textContent(),/obsolete warning fixture/);
  } finally {
    await page.evaluate(()=>{retireMemberWarnings();demo.warningRead.release?.();api=demo.warningRead.original;document.getElementById('memberWarnings').open=false;});
  }
  // A lost appeal submission receipt must reconcile the member's exact row, not resend.
  await page.evaluate(()=>{
    const original=api,originalPrompt=window.prompt,owner=session.user.id;
    const id='00000000-0000-4000-8000-000000000101',appealId='00000000-0000-4000-8000-000000000102';
    const state=demo.sanctionsFixture={original,originalPrompt,writes:0,exists:false};
    const row={id:appealId,sanction_id:id,user_id:owner,reason:'appeal browser fixture',status:'pending',decision_reason:null,created_at:'2026-01-02T03:04:05.123456Z'};
    window.prompt=()=>row.reason;
    api=async(path,options,guard,...rest)=>{
      if(path.endsWith('/is_platform_admin'))return false;
      if(path.endsWith('/list_communication_sanctions'))return [{id,user_id:owner,reason:'restriction browser fixture',expires_at:'2099-01-02T03:04:05Z',revoked_at:null}];
      if(path.endsWith('/submit_sanction_appeal')){++state.writes;state.exists=true;throw Error('lost receipt fixture');}
      if(path.startsWith('/rest/v1/sanction_appeals?'))return state.exists?[row]:[];
      return original(path,options,guard,...rest);
    };
  });
  try {
    await page.evaluate(()=>document.getElementById('sanctionsOpen').onclick());
    const dialog=page.locator('dialog[data-sanctions-dialog]');
    await dialog.getByRole('button',{name:'Einspruch einlegen'}).click();
    await dialog.getByRole('button',{name:'Einspruch gespeichert'}).waitFor();
    assert.equal(await dialog.getByRole('button',{name:'Einspruch gespeichert'}).isDisabled(),true);
    await page.waitForFunction(()=>document.querySelector('dialog[data-sanctions-dialog]')?.textContent.includes('appeal browser fixture'));
    assert.equal(await page.evaluate(()=>demo.sanctionsFixture.writes),1);
    await dialog.getByRole('button',{name:'Schließen'}).click();
  } finally {
    await page.evaluate(()=>{for(const dialog of document.querySelectorAll('dialog[data-sanctions-dialog]'))dialog.close();api=demo.sanctionsFixture.original;window.prompt=demo.sanctionsFixture.originalPrompt;});
  }
  // Admin report reads belong to one dialog; a lost review response only triggers a read.
  await page.evaluate(()=>{
    const original=api,originalPrompt=window.prompt,originalConfirm=window.confirm,id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
    const state=demo.adminReportsFixture={original,originalPrompt,originalConfirm,reads:0,writes:0,warningWrites:0,restrictionWrites:0,review:'pending',badContent:true,staleId:id(301),freshId:id(302)};
    window.prompt=()=> 'warning browser fixture';window.confirm=()=>true;
    const row=(n,status)=>({id:id(n+100),message_id:id(n),reason:'spam',review_status:status,created_at:'2026-01-02T03:04:05.123456Z'});
    api=async(path,options={},guard,...rest)=>{
      if(path.endsWith('/is_platform_admin'))return true;
      if(path.endsWith('/admin_report_content'))return [{body:'report content fixture',author_id:state.badContent?'invalid-author':id(501),event_id:id(502)}];
      if(path.startsWith('/rest/v1/member_warnings?')&&options.method==='POST'){if(!guard())throw Error('Retired warning');++state.warningWrites;throw Error('lost warning receipt fixture');}
      if(path.endsWith('/issue_suspension')){if(!guard())throw Error('Retired restriction');++state.restrictionWrites;return null;}
      if(path.startsWith('/rest/v1/event_chat_reports?')){
        if(!guard())throw Error('Retired report fixture');
        if(options.method==='PATCH'){++state.writes;state.review='reviewed';throw Error('lost review receipt fixture');}
        if(++state.reads===1){state.signal=options.signal;state.guard=guard;return new Promise(resolve=>state.release=()=>resolve([row(301,'pending')]));}
        return [row(302,state.review)];
      }
      return original(path,options,guard,...rest);
    };
  });
  try {
    await page.evaluate(()=>document.getElementById('adminOpen').onclick());
    await page.waitForFunction(()=>demo.adminReportsFixture.release);
    const dialog=page.locator('dialog[data-admin-dialog]');
    await dialog.getByRole('button',{name:'Schließen',exact:true}).click();
    await page.waitForFunction(()=>demo.adminReportsFixture.signal.aborted&&!demo.adminReportsFixture.guard());
    await page.evaluate(()=>document.getElementById('adminOpen').onclick());
    await page.waitForFunction(()=>document.querySelector('dialog[data-admin-dialog]')?.textContent.includes(demo.adminReportsFixture.freshId));
    await page.evaluate(async()=>{demo.adminReportsFixture.release();await new Promise(resolve=>setTimeout(resolve,0));});
    assert.ok(!(await dialog.textContent()).includes(await page.evaluate(()=>demo.adminReportsFixture.staleId)));
    const view=dialog.getByRole('button',{name:'Gemeldete Nachricht anzeigen'});
    await view.click();
    await dialog.getByText('Zugriff fehlgeschlagen.',{exact:true}).waitFor();
    assert.equal(await view.isDisabled(),false);
    assert.equal(await dialog.getByRole('button',{name:'Verwarnung erteilen'}).count(),0);
    await page.evaluate(()=>{demo.adminReportsFixture.badContent=false;});
    await view.click();
    await dialog.getByText(/report content fixture/).waitFor();
    await dialog.getByRole('button',{name:'Verwarnung erteilen'}).click();
    const warning=dialog.getByRole('button',{name:/Speicherstatus der Verwarnung unklar/});
    await warning.waitFor();
    assert.equal(await warning.isDisabled(),true);
    assert.equal(await page.evaluate(()=>demo.adminReportsFixture.warningWrites),1);
    await dialog.getByRole('button',{name:'Kommunikation beschränken',exact:true}).click();
    const nested=page.locator('dialog[data-admin-dialog]').last();
    assert.equal(await page.getByRole('dialog',{name:'Kommunikation beschränken',exact:true}).isVisible(),true);
    assert.equal(await nested.getByRole('combobox',{name:'Dauer in Tagen'}).isVisible(),true);
    assert.equal(await nested.getByRole('textbox',{name:'Begründung'}).isVisible(),true);
    await nested.locator('textarea').fill('restriction browser fixture');
    await nested.getByRole('button',{name:'Beschränkung bestätigen'}).click();
    await nested.getByText(/Speicherstatus unklar/).waitFor();
    assert.equal(await nested.getByRole('button',{name:'Beschränkung bestätigen'}).isDisabled(),true);
    assert.equal(await page.evaluate(()=>demo.adminReportsFixture.restrictionWrites),1);
    await nested.getByRole('button',{name:'Schließen',exact:true}).click();
    await dialog.getByRole('button',{name:'Geprüft',exact:true}).click();
    await dialog.getByText(/Speicherstatus unklar/).waitFor();
    await page.waitForFunction(()=>document.querySelector('dialog[data-admin-dialog] article p')?.textContent.includes('reviewed'));
    assert.equal(await page.evaluate(()=>demo.adminReportsFixture.writes),1);
    await dialog.getByRole('button',{name:'Schließen',exact:true}).click();
  } finally {
    await page.evaluate(()=>{for(const dialog of document.querySelectorAll('dialog[data-admin-dialog]'))dialog.close();demo.adminReportsFixture.release?.();api=demo.adminReportsFixture.original;window.prompt=demo.adminReportsFixture.originalPrompt;window.confirm=demo.adminReportsFixture.originalConfirm;});
  }
  assert.deepEqual(errors, []);
  console.log('Member checks passed at ' + viewport.width + ' × ' + viewport.height);
  await page.close();
}

require('node:test')('Member directory on desktop and mobile', async () => {
  const browser = await chromium.launch();
  try {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
      await checkDirectory(browser, viewport);
    }
  } finally { await browser.close(); }
});

async function checkJoinedCalendarRoot(browser,viewport){
 const page=await browser.newPage({viewport,serviceWorkers:"block"}),errors=[];
 page.on("pageerror",error=>errors.push(error.message));
 try{
  await page.route("**/*",route=>route.request().url()==="https://app.invalid/"?route.fulfill({contentType:"text/html",body:html}):route.abort());
  await page.addInitScript(()=>{window.fetch=async()=>Response.json([]);});
  await page.goto("https://app.invalid/");
  await page.evaluate(async()=>{
   const user="aaaabbbb-cccc-4ddd-8eee-000000999001",other="aaaabbbb-cccc-4ddd-8eee-000000999002";
   const id=n=>"aaaabbbb-cccc-4ddd-8eee-"+String(n).padStart(12,"0");
   const ids=Array.from({length:201},(_,i)=>id(i+1));
   const f=window.calFixture={user,other,ids,files:[],calls:[],mode:"ok",changed:false};
   const original=api;
   api=async(path,options={},guard,...rest)=>{
    if(path.startsWith("/rest/v1/event_participants?select=event_id,user_id&user_id=")&&path.includes("&order=event_id.asc&limit=200")){
     const q=new URL(path,location.href).searchParams;
     const actor=q.get("user_id").slice(3);
     if(actor!==session.user.id)throw Error("Cross-account membership");
     const cursor=q.get("event_id")?.slice(3)||"";
     f.calls.push({kind:"membership",cursor,actor});
     if(f.mode==="failPage"&&cursor)throw Error("Second page unavailable");
     if(f.mode==="stall"&&!cursor){f.entered=true;f.signal=options.signal;await new Promise(r=>f.release=r);}
     return (actor===other?[]:ids.filter(x=>x>cursor).slice(0,200)).map(event_id=>({event_id,user_id:actor}));
    }
    if(path.startsWith("/rest/v1/events?select=id,title,description,location,starts_at&id=in.")){
     const q=new URL(path,location.href).searchParams,requested=q.get("id").slice(4,-1).split(",");
     f.calls.push({kind:"event",requested});
     if(requested.some(x=>!ids.includes(x)))throw Error("Unjoined event queried");
     const rows=requested.map(x=>({id:x,title:x===ids.at(-1)?(f.changed?"Rescheduled late activity":"Late activity"):"Joined "+x.slice(-3),description:"Meeting",location:"München · 48.13714,11.57540",starts_at:x===ids.at(-1)&&f.changed?"2099-01-03T11:00:00Z":"2099-01-01T10:00:00Z"}));
     if(f.mode==="badEvent")rows[0].id=id(999);
     return rows;
    }
    return original(path,options,guard,...rest);
   };
   const realObject=URL.createObjectURL,realClick=HTMLAnchorElement.prototype.click;
   URL.createObjectURL=function(blob){const url=realObject.call(this,blob);if(blob.type.startsWith("text/calendar"))blob.text().then(text=>f.files.push(text));return url;};
   HTMLAnchorElement.prototype.click=function(){if(this.download==="zazimo-meine-aktivitaeten.ics")return;return realClick.call(this);};
   await setSession({user:{id:user,email:"a@example.invalid"},access_token:"fixture"});
   remoteActivities=[{id:ids[0],name:"Old cached activity",date:"2098-01-01"}];
   participants=[{event_id:ids[0],user_id:user}];
   render();
  });
  await page.locator("#languageSelect").selectOption("en");
  const button=page.locator("#exportJoinedCalendar"),status=page.locator("#joinedCalendarStatus");
  await button.waitFor();assert.match(await page.locator("#joinedCalendarNote").textContent(),/snapshot.*not automatically/);
  await button.click();await page.waitForFunction(()=>calFixture.files.length===1);
  let file=await page.evaluate(()=>calFixture.files[0].replace(/\r\n /g,""));
  assert.equal((file.match(/BEGIN:VEVENT/g)||[]).length,201);
  assert.match(file,/SUMMARY:Late activity/);assert.doesNotMatch(file,/Old cached activity|20980101/);
  assert.equal(new Set(file.match(/^UID:.*$/gm)).size,201);
  let calls=await page.evaluate(()=>calFixture.calls);
  assert.equal(calls.filter(x=>x.kind==="membership").length,3);assert.equal(calls.filter(x=>x.kind==="event").length,3);
  assert.ok(calls.filter(x=>x.kind==="event").every(x=>x.requested.length<=100));
  await page.evaluate(()=>calFixture.changed=true);await button.click();await page.waitForFunction(()=>calFixture.files.length===2);
  file=await page.evaluate(()=>calFixture.files[1].replace(/\r\n /g,""));
  assert.match(file,/DTSTART:20990103T110000Z[\s\S]*SUMMARY:Rescheduled late activity/);
  for(const mode of ["failPage","badEvent"]){
   await page.evaluate(mode=>calFixture.mode=mode,mode);await button.click();
   await status.getByText("Activities could not be loaded completely. No file was created. Please try again.",{exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>calFixture.files.length),2);assert.equal(await button.isEnabled(),true);
  }
  await page.evaluate(()=>calFixture.mode="stall");await button.click();
  await page.waitForFunction(()=>calFixture.entered);
  await page.evaluate(async()=>{await setSession({user:{id:calFixture.other,email:"b@example.invalid"},access_token:"fixture-b"});calFixture.release();calFixture.mode="ok";});
  assert.equal(await page.evaluate(()=>calFixture.signal.aborted),true);
  assert.equal(await button.isEnabled(),true);await button.click();
  await status.getByText("No activities to export.",{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>calFixture.files.length),2);
  assert.deepEqual(errors,[]);
  console.log("Validated complete joined calendar export, reschedule and retired account at "+viewport.width+" × "+viewport.height);
 }finally{await page.close();}
}
require("node:test")("Joined calendar root candidate on desktop and mobile",async()=>{
 const browser=await chromium.launch();
 try{for(const viewport of [{width:1280,height:800},{width:390,height:844}])await checkJoinedCalendarRoot(browser,viewport);}
 finally{await browser.close();}
});


async function checkDirectorySearchRecovery(browser,viewport){
 const page=await browser.newPage({viewport,serviceWorkers:"block"}),errors=[];
 page.on("pageerror",error=>errors.push(error.message));
 try{
  await page.route("**/*",route=>route.request().url()==="https://app.invalid/"?route.fulfill({contentType:"text/html",body:html}):route.abort());
  await page.addInitScript(()=>{window.fetch=async()=>Response.json([]);});
  await page.goto("https://app.invalid/");
  await page.evaluate(async()=>{
   const user="aaaabbbb-cccc-4ddd-8eee-000000999001",other="aaaabbbb-cccc-4ddd-8eee-000000999002";
   const id=n=>"aaaabbbb-cccc-4ddd-8eee-"+String(n).padStart(12,"0");
   const rows=Array.from({length:30},(_,i)=>({id:id(i+1),display_name:"Peer "+i,city:"München",interests:["Hiking"]}));
   const f=window.directoryFixture={user,other,rows,premium:false,mode:"initial",calls:[]};
   const orig=api;
   api=async(path,options={},guard,...rest)=>{
    if(path==="/rest/v1/rpc/active_premium_members")return [];
    if(path.startsWith("/rest/v1/premium_entitlements?select=user_id,valid_until&user_id=eq."))return f.premium&&session?.user?.id===user?[{user_id:user,valid_until:"2099-01-01T00:00:00Z"}]:[];
    if(path==="/rest/v1/rpc/search_members_advanced"){
     const body=JSON.parse(options.body),actor=session?.user?.id;
     f.calls.push({actor,body});
     if(actor===other)return [];
     if(f.mode==="stall"){
      f.entered=true;f.signal=options.signal;await new Promise(r=>f.release=r);return [{id:id(999),display_name:"Retired account"}];
     }
     if(f.mode==="fail")throw Error("Server unavailable");
     if(body.page_offset===0)return rows;
     if(f.mode==="malformed")return [{...rows[0],id:"bad-id"}];
     if(f.mode==="repeat")return rows;
     return [{id:id(31),display_name:"Late unique peer",city:"München",interests:["Hiking"]}];
    }
    return orig(path,options,guard,...rest);
   };
   await setSession({user:{id:user,email:"a@example.invalid"},access_token:"fixture"});
  });
  await page.locator("#languageSelect").selectOption("en");
  await page.evaluate(()=>document.getElementById("peopleOpen").click());
  await page.waitForFunction(()=>memberSearchResult?.offset===30);
  const status=page.locator("#peopleStatus"),more=page.locator("#memberSearchMore"),names=page.locator("#peopleResults h3");
  assert.match(await status.textContent(),/30 members loaded.*More members/);
  await page.evaluate(()=>{directoryFixture.originalCard=document.querySelector("#peopleResults article");directoryFixture.beforeLocaleCalls=directoryFixture.calls.length;});
  await page.locator("#languageSelect").selectOption("sk");
  assert.match(await status.textContent(),/Načítaní členovia: 30/);
  assert.equal(await page.evaluate(()=>directoryFixture.originalCard===document.querySelector("#peopleResults article")),true);
  assert.equal(await page.evaluate(()=>directoryFixture.calls.length),await page.evaluate(()=>directoryFixture.beforeLocaleCalls));
  await page.locator("#languageSelect").selectOption("en");
  assert.match(await status.textContent(),/30 members loaded.*More members/);
  assert.equal(await names.count(),30);assert.equal(await page.locator("#premiumCity").isDisabled(),true);
  assert.equal(await page.evaluate(()=>directoryFixture.calls.at(-1).body.premium_city),"");
  for(const mode of ["malformed","repeat"]){
   await page.evaluate(mode=>directoryFixture.mode=mode,mode);await more.click();
   await page.waitForFunction(()=>memberSearchRetry&&memberSearchResult?.offset===30);
   assert.equal(await names.count(),30);assert.match(await status.textContent(),/Could not load additional members/);
   assert.equal(await more.textContent(),"Try again");
  }
  await page.evaluate(()=>directoryFixture.mode="tail");await more.click();
  await page.waitForFunction(()=>memberSearchResult?.offset===31);
  assert.equal(await names.count(),31);assert.equal(await names.filter({hasText:"Late unique peer"}).count(),1);
  assert.equal(await more.isVisible(),false);
  await page.evaluate(()=>{directoryFixture.premium=true;return loadPeoplePremium();});
  assert.equal(await page.locator("#premiumCity").isEnabled(),true);
  await page.evaluate(()=>{document.getElementById("premiumPeopleFilters").open=true;});
  await page.locator("#premiumCity").fill("München");
  await page.waitForFunction(()=>directoryFixture.calls.at(-1)?.body.premium_city==="München"&&memberSearchResult?.offset===30);
  await page.evaluate(()=>directoryFixture.mode="fail");await page.locator("#peopleSearch").fill("No result");
  await page.waitForFunction(()=>memberSearchRetry&&memberSearchResult===null);
  assert.match(await status.textContent(),/Server search unavailable.*complete results unknown/);
  assert.equal(await more.textContent(),"Try again");
  await page.evaluate(()=>directoryFixture.mode="stall");await more.click();await page.waitForFunction(()=>directoryFixture.entered);
  await page.evaluate(async()=>{
   await setSession({user:{id:directoryFixture.other,email:"b@example.invalid"},access_token:"fixture-b"});
   directoryFixture.release();directoryFixture.mode="initial";
  });
  assert.equal(await page.evaluate(()=>directoryFixture.signal.aborted),true);
  await page.evaluate(()=>document.getElementById("peopleOpen").click());
  await page.waitForFunction(()=>memberSearchResult?.user===directoryFixture.other&&memberSearchResult.offset===0);
  assert.equal(await names.count(),0);assert.equal(await status.textContent(),"No matching members found.");
  assert.deepEqual(errors,[]);
  console.log("Validated member search pagination, retry, Free/Premium filter and retired account at "+viewport.width+" × "+viewport.height);
 }finally{await page.close();}
}
require("node:test")("Member search recovery root candidate on desktop and mobile",async()=>{
 const browser=await chromium.launch();
 try{for(const viewport of [{width:1280,height:800},{width:390,height:844}])await checkDirectorySearchRecovery(browser,viewport);}
 finally{await browser.close();}
});


async function checkActivityDiscoveryRecovery(browser,viewport){
 const page=await browser.newPage({viewport,serviceWorkers:"block"}),errors=[];
 page.on("pageerror",error=>errors.push(error.message));
 try{
  await page.route("**/*",route=>route.request().url()==="https://app.invalid/"?route.fulfill({contentType:"text/html",body:html}):route.abort());
  await page.addInitScript(()=>{window.fetch=async()=>Response.json([]);});
  await page.goto("https://app.invalid/");
  await page.evaluate(async()=>{
   const user="aaaabbbb-cccc-4ddd-8eee-000000999001",other="aaaabbbb-cccc-4ddd-8eee-000000999002";
   const id=n=>"aaaabbbb-cccc-4ddd-8eee-"+String(n).padStart(12,"0");
   const rows=Array.from({length:501},(_,i)=>({id:id(i+1),title:i===500?"Alpine late activity":"Unrelated "+i,description:"Walk",location:i===500?"Žilina":"Elsewhere",starts_at:i===500?"2099-01-03T11:00:00Z":"2099-01-01T10:00:00Z",organizer_id:user,capacity:10,category:i===500?"Wandern":"Sport",subcategory:null,group_id:null}));
   const f=window.activityFeedFixture={user,other,rows,mode:"failure",calls:[]};
   const orig=api;
   api=async(path,options={},guard,...rest)=>{
    if(path.startsWith("/rest/v1/events?select=id,title,description,location,starts_at,organizer_id,capacity,group_id,category,subcategory&order=starts_at.asc,id.asc")){
     const q=new URL(path,location.href).searchParams,offset=Number(q.get("offset")),actor=session?.user?.id;
     f.calls.push({actor,offset});if(actor===other)return [];
     if(offset===500){
      if(f.mode==="failure")throw Error("Second page unavailable");
      if(f.mode==="overlap")return [{...rows[0],title:"Overlapping corrupt result"}];
      if(f.mode==="stall"){
       f.entered=true;f.signal=options.signal;await new Promise(r=>f.release=r);
       return [{...rows[500],title:"Retired account activity"}];
      }
     }
     return rows.slice(offset,offset+500);
    }
    if(path.startsWith("/rest/v1/event_participants?select=event_id,user_id&order=event_id.asc,user_id.asc"))return [];
    return orig(path,options,guard,...rest);
   };
   await setSession({user:{id:user,email:"a@example.invalid"},access_token:"fixture"});
   document.getElementById("activitySearch").value="Alpine zilina";
   document.getElementById("categoryFilter").value="Wandern";
   document.getElementById("activityDateFrom").value="2099-01-02";
   document.getElementById("activityDateTo").value="2099-01-04";
   await refreshRemote();
  });
  await page.locator("#languageSelect").selectOption("en");
  const status=page.locator("#activityCount"),retry=page.locator("#activityFeedRetry"),names=page.locator("#activities h3");
  assert.match(await status.textContent(),/Activities could not be loaded completely.*complete results unknown/);
  assert.equal(await names.count(),0);assert.equal(await retry.isVisible(),true);
  assert.match(await page.locator("#activities .empty").textContent(),/Complete results are not available/);
  await page.locator("#activitySearch").fill("Alpine");
  assert.match(await status.textContent(),/complete results unknown/);
  await page.evaluate(()=>activityFeedFixture.mode="ok");await retry.click();
  await page.waitForFunction(()=>activityFeedState==="ready"&&attendanceFeedState==="ready"&&remoteActivities.length===501);
  assert.deepEqual(await names.allTextContents(),["Alpine late activity"]);
  assert.equal(await retry.isVisible(),false);assert.match(await status.textContent(),/1 activity found/i);
  assert.deepEqual(await page.evaluate(()=>activityFeedFixture.calls.filter(x=>x.actor===activityFeedFixture.user).map(x=>x.offset)),[0,500,0,500]);
  await page.evaluate(()=>{activityFeedFixture.mode="overlap";return refreshRemote();});
  assert.equal(await page.evaluate(()=>remoteActivities.length),501);
  assert.deepEqual(await names.allTextContents(),["Alpine late activity"]);
  assert.match(await status.textContent(),/complete results unknown/);
  await page.evaluate(()=>{activityFeedFixture.mode="stall";activityFeedFixture.old=refreshRemote();});
  await page.waitForFunction(()=>activityFeedFixture.entered);
  await page.evaluate(async()=>{
   document.getElementById("joinedOnly").checked=true;
   await setSession({user:{id:activityFeedFixture.other,email:"b@example.invalid"},access_token:"fixture-b"});
   await refreshRemote();activityFeedFixture.release();await activityFeedFixture.old;
  });
  assert.equal(await page.evaluate(()=>activityFeedFixture.signal.aborted),true);
  assert.equal(await page.evaluate(()=>document.getElementById("joinedOnly").checked),false);
  assert.equal(await names.count(),0);
  assert.equal(await page.evaluate(()=>remoteActivities.length),0);
  assert.doesNotMatch(await status.textContent(),/unknown/);
  assert.deepEqual(errors,[]);
  console.log("Validated complete activity discovery filters, partial failure, late-page retry and retired account at "+viewport.width+" × "+viewport.height);
 }finally{await page.close();}
}
require("node:test")("Activity discovery recovery root candidate on desktop and mobile",async()=>{
 const browser=await chromium.launch();
 try{for(const viewport of [{width:1280,height:800},{width:390,height:844}])await checkActivityDiscoveryRecovery(browser,viewport);}
 finally{await browser.close();}
});

require('./profile-browser.cjs');
