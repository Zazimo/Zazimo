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

const smallJpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAACAAMBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8ADf/Z';

async function checkPhotos(browser, organizer = false) {
  const page = await browser.newPage({viewport:{width:390,height:844}, locale:'sk-SK', serviceWorkers:'block'});
  page.setDefaultTimeout(7500);
  if (organizer) await page.clock.install();
  const event = '076d7d1d-c2a8-47f4-a4a6-dd44bcd93ca5';
  const viewer = '44af9ae4-e03c-4903-b4df-0d7cb61e19a8';
  const author = '99fc2138-3d5d-4c0c-ba98-3c31307bb330';
  const id = 'a4d6ff57-f7f2-4cbd-961f-9f69760853dc';
  const sent = 'd40cedbc-38df-4dc9-b390-2413dad29acb';
  const jpeg = smallJpeg;
  const caption = 'Večer pri jazere 🌄';
  const row = {id,author_id:author,body:'Lake',created_at:'2026-01-01T10:00:00Z'};
  const errors = [], uploads = [];
  let embedded = organizer, transfers = 0, checks = 0, full = !organizer, published = false, deletes = 0;
  let photoAttached = true, pinActive = false, photoReadStatus = 200;
  const expectedToken = organizer ? 'Bearer renewed' : 'Bearer offline';
  let resumeRefresh, renewals = 0;
  const refreshGate = new Promise(resolve => { resumeRefresh = resolve; });
  page.on('pageerror', e => errors.push(e.message));
  await page.context().route('**/*', async route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    const headers = {'access-control-allow-origin':'https://zazimo.test','access-control-allow-methods':'GET,POST,DELETE,PATCH',
      'access-control-allow-headers':'apikey,authorization,content-type,prefer,x-zazimo-caption,x-zazimo-event-id,x-zazimo-request-id'};
    const reply = (json,status=200) => route.fulfill({json,status,headers});
    if (url.href === 'https://zazimo.test/') return route.fulfill({path:path.join(__dirname,'..','index.html')});
    if (method === 'OPTIONS') return route.fulfill({status:204,headers});
    if (organizer && url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'refresh_token') {
      renewals++;
      await refreshGate;
      return reply({user:{id:viewer},access_token:'renewed',refresh_token:'next',expires_in:3600});
    }
    if (url.pathname === '/rest/v1/event_chat_messages') {
      if (method === 'DELETE') {
        if (url.searchParams.get('id') !== 'eq.'+sent || url.searchParams.get('event_id') !== 'eq.'+event)
          errors.push('Wrong message deleted');
        published=false; deletes++; return reply([{id:sent}]);
      }
      if (method !== 'GET') errors.push('Unexpected separate text message');
      const fields=url.searchParams.get('select');
      if (fields.includes('image_base64')) errors.push('Eager byte download');
      if (!embedded && fields.includes('event_chat_photos')) return reply({code:'PGRST200'},400);
      const rows = organizer ? [] : [embedded && photoAttached ? {...row,event_chat_photos:{message_id:id}} : row];
      if (published) rows.unshift({...row,id:sent,author_id:viewer,body:caption,event_chat_photos:[{message_id:sent}]});
      return reply(rows);
    }
    if (url.pathname === '/rest/v1/event_chat_pins') return reply(pinActive ? [{message_id:id}] : []);
    if (url.pathname === '/rest/v1/event_chat_photos') {
      transfers++;
      if (req.headers().authorization !== 'Bearer offline' || url.searchParams.get('message_id') !== 'eq.'+id)
        errors.push('Wrong photo access');
      if(photoReadStatus===204)return reply([]);
      if(photoReadStatus===403)return reply({message:'Photo access denied'},403);
      return reply([{message_id:id,mime:'image/jpeg',image_base64:jpeg}]);
    }
    if (url.pathname === '/rest/v1/rpc/my_event_chat_photo_quota') {
      checks++;
      if (req.postDataJSON().p_event_id !== event) errors.push('Bad activity');
      if (req.headers().authorization !== expectedToken) errors.push('Wrong quota session');
      return reply({used:full ? 5 : organizer ? 0 : 4,max_photos:5});
    }
    if (url.pathname === '/functions/v1/activity-chat-photo') {
      uploads.push(req.headers());
      if (method !== 'POST' || req.headers()['content-type']!=='image/jpeg' ||
          req.headers()['x-zazimo-event-id']!==event || req.headers().authorization!==expectedToken ||
          req.headers()['x-zazimo-caption']!==encodeURIComponent(caption)) errors.push('Wrong upload');
      if (!organizer && uploads.length===1) { full=true; return route.abort(); }
      if (!organizer && uploads.length===2) return reply({error:'chat_rate_limit'},429);
      published=true;
      return reply({id:sent,event_id:event,author_id:viewer},201);
    }
    if (url.pathname.startsWith('/rest/v1/')) return reply([]);
    return route.abort();
  });
  await page.goto('https://zazimo.test/');
  await page.locator('#languageSelect').selectOption('sk');
  await page.evaluate(({event,viewer,author}) => {
    session = {user:{id:viewer}, access_token:'offline'};
    openEventChat({id:event,name:'Výlet',organizer_id:author});
  },{event,viewer,author:organizer ? viewer : author});
  const chat=page.locator('dialog[data-event-chat]'), list=chat.getByRole('log');
  const control = key => chat.locator('[data-event-photo="'+key+'"]');
  const editor=chat.locator('textarea'), send=chat.locator('button[type="submit"]');
  const selectPhoto = async () => {
    await editor.fill(caption);
    await control('input').setInputFiles({name:'Trip.jpg',mimeType:'image/jpeg',buffer:Buffer.from(jpeg,'base64')});
    await chat.locator('form img[src^="blob:"]').waitFor();
  };
  if (organizer) {
    await list.getByText('Noch keine sichtbaren Nachrichten.').waitFor();
    // A mobile decoder can outlive its selection. A late decode must not
    // replace the next photo or silently submit the caption on its own.
    await page.evaluate(()=>{
      const decode=window.createImageBitmap;
      window.createImageBitmap=async (...args)=>{
        window.createImageBitmap=decode;
        await new Promise(resolve=>{ window.resumeDecode=resolve; });
        const bitmap=await decode.call(window,...args);
        window.lateBitmap=bitmap;
        return bitmap;
      };
    });
    await editor.fill(caption);
    await control('input').setInputFiles({name:'Slow.jpg',mimeType:'image/jpeg',buffer:Buffer.from(jpeg,'base64')});
    await page.waitForFunction(()=>!!window.resumeDecode);
    await page.clock.fastForward(21000);
    await control('status').filter({hasText:'Vyber fotku znova.'}).waitFor();
    assert.ok(await send.isDisabled());
    assert.equal(await editor.inputValue(),caption);
    await selectPhoto();
    const src=await chat.locator('form img').getAttribute('src');
    await page.evaluate(()=>window.resumeDecode());
    await page.waitForFunction(()=>window.lateBitmap?.width===0);
    assert.equal(await chat.locator('form img').getAttribute('src'),src);
    // Hold the real shared renewal past the photo deadline. No background
    // upload may start when the token arrives after the form has recovered.
    await page.evaluate(()=>{session.refresh_token='synthetic';session.expires_at=1;});
    const started=page.waitForRequest(r=>r.method()==='POST' && new URL(r.url()).pathname==='/auth/v1/token');
    try {
      await Promise.all([started,send.click()]);
      assert.ok(await send.isDisabled());
      await page.clock.fastForward(46000);
      await control('status').filter({hasText:'Skús odoslať neskôr.'}).waitFor();
      assert.ok(await send.isEnabled());
      assert.equal(await editor.inputValue(),caption);
      assert.ok(await chat.locator('form img[src^="blob:"]').isVisible());
    } finally { resumeRefresh(); }
    await page.evaluate(()=>sessionRefreshPromise);
    assert.equal(checks,0);
    assert.equal(uploads.length,0);
    // Simulate the app returning from sleep after the quota HTTP request.
    // The timer has not run yet, but the original send lease has expired.
    await page.evaluate(()=>{
      const fetchBefore=window.fetch, now=Date.now;
      window.fetch=async (...args)=>{
        const result=await fetchBefore(...args);
        if(result.url.endsWith('/my_event_chat_photo_quota')){
          window.fetch=fetchBefore;
          Date.now=()=>now()+46000;
          window.restoreClock=()=>{Date.now=now;};
        }
        return result;
      };
    });
    await chat.locator('form').evaluate(form=>form.onsubmit({preventDefault(){}}));
    await page.evaluate(()=>window.restoreClock());
    assert.equal(checks,1);
    assert.equal(uploads.length,0);
    assert.equal(await editor.inputValue(),caption);
    assert.ok(await send.isEnabled());
    // A quota response body can ignore abort. The composer must recover
    // before it settles, and the abandoned response must never upload.
    await page.evaluate(()=>{
      const before=window.fetch;
      window.fetch=async (...args)=>{
        const result=await before(...args);
        if(!result.url.endsWith('/my_event_chat_photo_quota'))return result;
        window.fetch=before;
        await new Promise(resolve=>{window.releaseQuota=resolve;});
        return result;
      };
    });
    await send.click();
    await page.waitForFunction(()=>!!window.releaseQuota);
    await page.clock.fastForward(46000);
    await control('status').filter({hasText:'Skús odoslať neskôr.'}).waitFor();
    assert.ok(await send.isEnabled());
    assert.equal(uploads.length,0);
    await page.evaluate(()=>window.releaseQuota());
    // Simulate a committed upload whose receipt never completes. The next
    // explicit retry must reuse the ID, even after the first receipt returns.
    await page.evaluate(()=>{
      const before=window.fetch;
      window.fetch=async (...args)=>{
        const result=await before(...args);
        if(!result.url.endsWith('/functions/v1/activity-chat-photo'))return result;
        window.fetch=before;
        await new Promise(resolve=>{window.releaseReceipt=resolve;});
        return result;
      };
    });
    await send.click();
    await page.waitForFunction(()=>!!window.releaseReceipt);
    await page.clock.fastForward(46000);
    await control('status').filter({hasText:'Odoslanie sa nepotvrdilo.'}).waitFor();
    assert.ok(await send.isEnabled());
    assert.equal(await editor.inputValue(),caption);
    await page.evaluate(()=>window.releaseReceipt());
    await send.click();
    await list.getByText(caption).waitFor();
    await page.waitForFunction(()=>!document.querySelector('[data-event-chat] form img[src^="blob:"]'));
    assert.equal(renewals,1);
    assert.equal(checks,3);
    assert.equal(uploads.length,2);
    assert.equal(uploads[0]['x-zazimo-request-id'],uploads[1]['x-zazimo-request-id']);
    assert.equal(await list.locator('article').count(),1);
    assert.equal(await editor.inputValue(),'');
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('Organizer photo survived stalled decoder, renewal, quota and receipt; explicit retry reused the ID');
    return;
  }
  const refresh = () => chat.getByRole('button',{name:'Obnoviť',exact:true}).evaluate(button=>button.onclick());
  await list.getByText('Lake').waitFor();
  assert.equal(await control('show').count(),0);
  embedded=true;
  await refresh();
  assert.equal(transfers,0);
  await page.clock.install();
  await page.evaluate(()=>{
    const before=window.fetch;
    window.fetch=async (...args)=>{
      const result=await before(...args);
      if(!result.url.includes('/rest/v1/event_chat_photos?'))return result;
      window.fetch=before;
      await new Promise(resolve=>{window.releasePhoto=resolve;});
      return result;
    };
  });
  await control('show').click();
  await page.waitForFunction(()=>!!window.releasePhoto);
  await page.clock.fastForward(21000);
  await list.getByText('Fotka nie je dostupná.').waitFor();
  assert.ok(await control('show').isEnabled());
  assert.equal(await list.locator('img[src^="blob:"]').count(),0);
  await page.evaluate(()=>window.releasePhoto());
  await control('show').click();
  await page.waitForFunction(()=>document.querySelector('[data-event-chat] [role=log] img[src^="blob:"]')?.naturalWidth===3);
  await refresh();
  assert.equal(transfers,2);
  assert.equal(await list.locator('img[src^="blob:"]').count(),1);
  const download=page.waitForEvent('download');
  await control('download').click();
  const file=await download;
  assert.equal(file.suggestedFilename(),'ZAZIMO-'+id+'.jpg');
  assert.equal(require('node:fs').readFileSync(await file.path()).toString('base64'),jpeg);
  // A confirmed removal must retire both copies before either the
  // pin lookup or the unrelated coordinator response finishes.
  pinActive=true;
  await refresh();
  await chat.locator('[role="region"] [data-event-photo="show"]').click();
  await page.waitForFunction(()=>document.querySelector('[data-event-chat] [role=region] img[src^="blob:"]')?.naturalWidth===3);
  assert.equal(transfers,4);
  // A byte lookup can confirm revocation even while chat metadata still
  // advertises the photo. The other copy must not remain visible.
  for(const denial of [204,403]){
    const beforeDenial=transfers;
    photoReadStatus=denial;
    await chat.locator('[role="region"] [data-event-photo="download"]').click();
    await page.waitForFunction(()=>!document.querySelector('[data-event-chat] [role=log] img[src^="blob:"], [data-event-chat] [role=region] img[src^="blob:"]'));
    assert.equal(await control('show').count(),0);
    assert.equal(transfers,beforeDenial+1);
    photoReadStatus=200;
    await refresh();
    await list.locator('[data-event-photo="show"]').click();
    await chat.locator('[role="region"] [data-event-photo="show"]').click();
    await page.waitForFunction(()=>document.querySelector('[data-event-chat] [role=log] img[src^="blob:"]')?.naturalWidth===3&&document.querySelector('[data-event-chat] [role=region] img[src^="blob:"]')?.naturalWidth===3);
    assert.equal(transfers,beforeDenial+3);
  }
  assert.equal(transfers,10);
  await page.evaluate(()=>{
    const before=window.fetch;
    window.fetch=async (...args)=>{
      const result=await before(...args);
      if(result.url.includes('/rest/v1/event_chat_pins?')){
        await new Promise(resolve=>{window.releasePhotoPin=resolve;});
      }
      if(!result.url.includes('/rest/v1/event_coordinators?'))return result;
      window.fetch=before;
      await new Promise(resolve=>{window.releasePhotoCoordinator=resolve;});
      return result;
    };
  });
  photoAttached=false;pinActive=false;
  const pendingRefresh=refresh();
  try{
    await page.waitForFunction(()=>!!window.releasePhotoCoordinator&&!!window.releasePhotoPin);
    await page.waitForFunction(()=>!document.querySelector('[data-event-chat] [role=log] img[src^="blob:"], [data-event-chat] [role=region] img[src^="blob:"]'));
    assert.equal(await control('show').count(),0);
    assert.ok(await list.getByText('Lake').isVisible());
  }finally{
    await page.evaluate(()=>{window.releasePhotoPin?.();window.releasePhotoCoordinator?.();});
    await pendingRefresh;
  }
  photoAttached=true;
  await refresh();
  assert.equal(await control('show').count(),1);
  assert.equal(await list.locator('img[src^="blob:"]').count(),0);
  assert.equal(transfers,10);
  await selectPhoto();
  const submit=()=>chat.locator('form').evaluate(form=>form.onsubmit({preventDefault(){}}));
  await submit();
  assert.equal(checks,1);assert.equal(uploads.length,0);
  assert.match(await control('status').innerText(),/Limit/);
  assert.equal(await editor.inputValue(),caption);
  full=false;
  await submit();
  assert.equal(checks,2);assert.equal(uploads.length,1);
  assert.equal(await editor.inputValue(),caption);
  assert.ok(await send.isEnabled());
  // The missing first receipt may already account for the last Free slot.
  // A rate-limited retry must not lose the ID or recheck that full quota.
  await submit();
  assert.equal(uploads.length,2);
  assert.equal(await control('status').innerText(),'Skús odoslať neskôr.');
  assert.equal(await editor.inputValue(),caption);
  assert.ok(await send.isEnabled());
  await send.click();
  await list.getByText(caption).waitFor();
  assert.equal(checks,2);
  assert.equal(uploads.length,3);
  assert.match(uploads[0]['x-zazimo-request-id'],/^[0-9a-f-]{36}$/);
  assert.equal(new Set(uploads.map(h=>h['x-zazimo-request-id'])).size,1);
  assert.equal(await list.locator('article').filter({hasText:caption}).count(),1);
  assert.equal(await editor.inputValue(),'');
  page.once('dialog',dialog=>dialog.accept());
  await list.locator('article').filter({hasText:caption}).getByRole('button',{name:/Löschen|Odstrániť|Vymazať|Delete/}).click();
  await list.getByText(caption).waitFor({state:'detached'});
  assert.equal(deletes,1);
  await page.evaluate(author=>{blockedIds=[author];},author);
  await refresh();
  assert.equal(await control('download').count(),0);
  assert.equal(await list.locator('img[src^="blob:"]').count(),0);
  assert.equal(transfers,10);
  // A quota response may resolve after signing out. It must not send the file.
  full=false;
  await page.evaluate(() => {
    blockedIds=[];
    const original=window.fetch;
    window.fetch=async (...args)=>{
      const response=await original(...args);
      if(!response.url.endsWith('/my_event_chat_photo_quota'))return response;
      const quota=await response.json();
      await new Promise(resolve=>{window.finishPreflight=resolve;});
      return Response.json(quota);
    };
  });
  await control('input').setInputFiles({name:'Other.jpg',mimeType:'image/jpeg',buffer:Buffer.from(jpeg,'base64')});
  await chat.locator('form img[src^="blob:"]').waitFor();
  await chat.locator('form').evaluate(form=>{window.pendingSubmission=form.onsubmit({preventDefault(){}});});
  await page.waitForFunction(()=>typeof window.finishPreflight==='function');
  await page.evaluate(async()=>{await setSession(null);window.finishPreflight();await window.pendingSubmission;});
  assert.equal(await chat.count(),0);
  assert.equal(uploads.length,3);
  assert.deepEqual(errors,[]);
  await page.close();
  console.log('Event chat metadata fallback, previews, download, quota, retry, deletion and blocking passed');
}

// A committed upload may have consumed the last slot even if the receipt
// never arrived. Only an explicit retry of that exact send may reuse its ID.
async function checkReopenedPhoto(browser, width) {
  const page = await browser.newPage({viewport:{width,height:844},locale:'sk-SK',serviceWorkers:'block'});
  page.setDefaultTimeout(7500);
  const user = '44af9ae4-e03c-4903-b4df-0d7cb61e19a8';
  const event = '076d7d1d-c2a8-47f4-a4a6-dd44bcd93ca5';
  const other = '33e2ecda-c6e9-4add-ac89-0862ae4b55f5';
  const caption = 'Na vrchole 🥾';
  const attempts = [], checks = [], errors = [];
  let full = false;
  page.on('pageerror', e => errors.push(e.message));
  await page.context().route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.href === 'https://zazimo.test/') return route.fulfill({path:path.join(__dirname,'..','index.html')});
    const headers = {'access-control-allow-origin':'https://zazimo.test',
      'access-control-allow-methods':'GET,POST,PATCH',
      'access-control-allow-headers':'apikey,authorization,content-type,prefer,x-zazimo-caption,x-zazimo-event-id,x-zazimo-request-id'};
    if (req.method() === 'OPTIONS') return route.fulfill({status:204,headers});
    if (url.pathname === '/rest/v1/rpc/my_event_chat_photo_quota') {
      checks.push(req.postDataJSON().p_event_id);
      return route.fulfill({headers,json:{used:full ? 5 : 4,max_photos:5}});
    }
    if (url.pathname === '/functions/v1/activity-chat-photo') {
      const h = req.headers();
      attempts.push({id:h['x-zazimo-request-id'],event:h['x-zazimo-event-id'],
        caption:decodeURIComponent(h['x-zazimo-caption']),bytes:req.postDataBuffer()});
      full = true;
      if (attempts.length === 2) return route.fulfill({headers,status:429,json:{error:'chat_rate_limit'}});
      if (attempts.length === 3) return route.fulfill({headers,status:201,json:{
        id:'d40cedbc-38df-4dc9-b390-2413dad29acb',event_id:event,author_id:user}});
      return route.abort();
    }
    return url.pathname.startsWith('/rest/v1/') ? route.fulfill({headers,json:[]}) : route.abort();
  });
  await page.goto('https://zazimo.test/');
  await page.locator('#languageSelect').selectOption('sk');
  const different = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 3; canvas.height = 2;
    canvas.getContext('2d').fillRect(0,0,3,2);
    return canvas.toDataURL('image/jpeg').split(',')[1];
  });
  const chat = page.locator('dialog[data-event-chat]');
  const editor = chat.locator('textarea'), preview = chat.locator('form img[src^="blob:"]');
  async function open(id = event) {
    if (await chat.count()) {
      await chat.getByRole('button',{name:'Zavrieť',exact:true}).click();
      await chat.waitFor({state:'detached'});
    }
    await page.evaluate(({user,id}) => {
      session ??= {user:{id:user},access_token:'synthetic'};
      openEventChat({id,organizer_id:user,name:'Výlet'});
    },{user,id});
    assert.equal(await editor.inputValue(),'');
    assert.equal(await preview.count(),0);
  }
  async function select(bytes = smallJpeg) {
    await editor.fill('  '+caption+'  ');
    await chat.locator('[data-event-photo="input"]').setInputFiles({
      name:'Trip.jpg',mimeType:'image/jpeg',buffer:Buffer.from(bytes,'base64')
    });
    await preview.waitFor();
  }
  const send = () => chat.locator('form').evaluate(form => form.onsubmit({preventDefault(){}}));
  await open(); await select(); await send();
  assert.equal(attempts.length,1);
  await open(); await select();
  assert.equal(attempts.length,1, 'reopening must not submit automatically');
  await send();
  assert.equal(attempts.length,2,'retry at the limit must reach the original receipt');
  assert.deepEqual(attempts[1],attempts[0]);
  assert.deepEqual(checks,[event]);
  await editor.fill(caption+'!');
  await send();
  await select(different); await send();
  await open(other); await select(); await send();
  assert.deepEqual(checks,[event,event,event,other]);
  assert.equal(attempts.length,2);
  await open(); await select(); await send();
  assert.equal(attempts.length,3);
  assert.deepEqual(attempts[2],attempts[0]);
  assert.equal(await editor.inputValue(),'');
  assert.equal(await preview.count(),0);
  full = false;
  await select(); await send();
  assert.equal(attempts.length,4);
  assert.notEqual(attempts[3].id,attempts[0].id,'confirmed sends must leave no retry ID');
  await select(); await send();
  assert.equal(attempts.length,5);
  assert.deepEqual(attempts[4],attempts[3],'same selection after a lost response');
  await page.evaluate(()=>setSession(null));
  await chat.waitFor({state:'detached'});
  await open(); await select(); await send();
  assert.deepEqual(checks,[event,event,event,other,event,event]);
  assert.equal(attempts.length,5,'signing back in must not revive the old retry');
  assert.deepEqual(errors,[]);
  await page.close();
  console.log('Reopened photo retry, last slot and session isolation passed at '+width+'px');
}


// Exercise both actual controls with synthetic HTTP, including a committed
// mutation whose receipt is lost. No hosted account is used.
async function checkChatControls(browser, width) {
 const page=await browser.newPage({viewport:{width,height:844},locale:'de-DE',serviceWorkers:'block'});
 page.setDefaultTimeout(7500);
 const user='44af9ae4-e03c-4903-b4df-0d7cb61e19a8', event='076d7d1d-c2a8-47f4-a4a6-dd44bcd93ca5',
  host='99fc2138-3d5d-4c0c-ba98-3c31307bb330', pin='a4d6ff57-f7f2-4cbd-961f-9f69760853dc';
 let muted=false,acknowledged=false,foreignMute=true,foreignAck=true;
 const writes=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.context().route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),method=req.method();
  const headers={'access-control-allow-origin':'https://zazimo.test','access-control-allow-methods':'GET,POST,PATCH',
   'access-control-allow-headers':'apikey,authorization,content-type,prefer'};
  const reply=json=>route.fulfill({headers,json});
  if(url.href==='https://zazimo.test/')return route.fulfill({path:path.join(__dirname,'..','index.html')});
  if(method==='OPTIONS')return route.fulfill({headers,status:204});
  if(url.pathname==='/rest/v1/event_chat_mutes'){
   // Notification inbox also reads mutes; isolate the actual control query.
   if(method==='GET'&&url.searchParams.get('select')==='user_id,event_id,muted'){
    assert.equal(url.searchParams.get('user_id'),'eq.'+user);
    assert.equal(url.searchParams.get('event_id'),'eq.'+event);
    assert.equal(url.searchParams.get('limit'),'2');
    if(foreignMute)return reply([{user_id:host,event_id:event,muted:true}]);
    return reply(muted?[{user_id:user,event_id:event,muted:true}]:[]);
   }
   if(method==='POST'){
    const body=req.postDataJSON();writes.push(['mute',body]);
    muted=body.muted;return route.abort();
   }
  }
  if(url.pathname==='/rest/v1/event_announcement_reads'){
   if(method==='GET'&&url.searchParams.get('select')==='user_id,message_id'){
    assert.equal(url.searchParams.get('user_id'),'eq.'+user);
    assert.equal(url.searchParams.get('message_id'),'eq.'+pin);
    assert.equal(url.searchParams.get('limit'),'2');
    if(foreignAck)return reply([{user_id:host,message_id:pin}]);
    return reply(acknowledged?[{user_id:user,message_id:pin}]:[]);
   }
   if(method==='POST'){writes.push(['ack',req.postDataJSON()]);acknowledged=true;return route.abort();}
  }
  if(url.pathname==='/rest/v1/event_chat_pins')return reply([{message_id:pin}]);
  if(url.pathname==='/rest/v1/event_chat_messages')return reply([{id:pin,author_id:host,body:'Pinned',created_at:'2026-01-01T10:00:00Z'}]);
  if(url.pathname.startsWith('/rest/v1/'))return reply([]);
  return route.abort();
 });
 await page.goto('https://zazimo.test/');
 await page.locator('#languageSelect').selectOption('de');
 const open=()=>page.evaluate(({user,event,host})=>{
  session={user:{id:user},access_token:'synthetic'};
  openEventChat({id:event,name:'Trip',organizer_id:host});
 },{user,event,host});
 await open();
 const chat=page.locator('dialog[data-event-chat]'),mute=chat.locator('[data-event-chat-mute]'),ack=chat.locator('[data-event-chat-ack]');
 async function label(control,text){await control.filter({hasText:text}).waitFor();assert.equal(await control.textContent(),text);}
 await label(mute,'Einstellung erneut laden');
 await label(ack,'Einstellung erneut laden');
 foreignMute=foreignAck=false;
 await mute.click();await label(mute,'Chat stummschalten');
 await ack.click();await label(ack,'Als gelesen bestätigen');
 assert.deepEqual(writes,[]);
 await mute.click();await label(mute,'Benachrichtigungen aktivieren');
 await ack.click();await label(ack,'✓ Gelesen');assert.ok(await ack.isDisabled());
 assert.deepEqual(writes,[['mute',{user_id:user,event_id:event,muted:true}],['ack',{user_id:user,message_id:pin}]]);
 await chat.getByRole('button',{name:'Schließen',exact:true}).click();
 await chat.waitFor({state:'detached'});
 // Ignore abort in a delayed HTTP response, as a suspended mobile browser
 // can do. Expiry must offer retry, not accept the late response.
 await page.clock.install();
 await page.evaluate(()=>{
  const before=window.fetch;
  window.fetch=async (...args)=>{
   const response=await before(...args);
   if(!response.url.includes('/event_chat_mutes?')||!response.url.includes('user_id'))return response;
   window.fetch=before;
   await new Promise(resolve=>{window.releaseMute=resolve;});
   return response;
  };
 });
 await open();
 await page.waitForFunction(()=>!!window.releaseMute);
 await page.clock.fastForward(16000);
 await label(mute,'Einstellung erneut laden');
 await page.evaluate(()=>window.releaseMute());
 await label(mute,'Einstellung erneut laden');
 await mute.click();await label(mute,'Benachrichtigungen aktivieren');
 // Keep a stale DOM action across a retired same-ID account epoch.
 await page.evaluate(()=>{window.retiredMute=document.querySelector('[data-event-chat-mute]');++avatarAccountEpoch;});
 await page.evaluate(()=>window.retiredMute.onclick());
 assert.equal(writes.length,2);
 assert.deepEqual(errors,[]);
 await page.close();
 console.log('Event mute and announcement consent recovery passed at '+width+'px');
}


// Exercise compare-and-swap against a second moderator changing the pin
// between a displayed snapshot and the user's deliberate action.
async function checkPinRace(browser,width) {
 const page=await browser.newPage({viewport:{width,height:844},locale:'de-DE',serviceWorkers:'block'});
 page.setDefaultTimeout(7500);
 const user='44af9ae4-e03c-4903-b4df-0d7cb61e19a8', event='076d7d1d-c2a8-47f4-a4a6-dd44bcd93ca5',
  ids=['a4d6ff57-f7f2-4cbd-961f-9f69760853dc','d40cedbc-38df-4dc9-b390-2413dad29acb','99fc2138-3d5d-4c0c-ba98-3c31307bb330'];
 const rows=ids.map((id,i)=>({id,author_id:user,body:'Message '+(i+1),created_at:'2026-01-01T10:00:0'+i+'Z'}));
 let serverPin=ids[0],lose=false;
 const writes=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.context().route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),method=req.method();
  const headers={'access-control-allow-origin':'https://zazimo.test','access-control-allow-methods':'GET,POST,PATCH,DELETE',
   'access-control-allow-headers':'apikey,authorization,content-type,prefer'};
  const reply=json=>route.fulfill({headers,json});
  if(url.href==='https://zazimo.test/')return route.fulfill({path:path.join(__dirname,'..','index.html')});
  if(method==='OPTIONS')return route.fulfill({headers,status:204});
  if(url.pathname==='/rest/v1/event_chat_messages'){
   const filter=url.searchParams.get('id');return reply(filter?rows.filter(row=>'eq.'+row.id===filter):rows.slice().reverse());
  }
  if(url.pathname==='/rest/v1/event_chat_pins'){
   if(method==='GET')return reply(serverPin?[{message_id:serverPin}]:[]);
   assert.equal(url.searchParams.get('select'),'event_id,message_id');
   assert.match(req.headers().prefer,/return=representation/);
   const body=method==='DELETE'?null:req.postDataJSON();
   writes.push({method,expected:url.searchParams.get('message_id'),body});
   if(method==='POST'){
    assert.match(req.headers().prefer,/resolution=ignore-duplicates/);
    assert.equal(body.event_id,event);
    if(serverPin)return reply([]);
    serverPin=body.message_id;
   }else{
    assert.equal(url.searchParams.get('event_id'),'eq.'+event);
    if(!serverPin||url.searchParams.get('message_id')!=='eq.'+serverPin)return reply([]);
    if(method==='DELETE'){const deleted=serverPin;serverPin=null;return reply([{event_id:event,message_id:deleted}]);}
    assert.equal(method,'PATCH');assert.deepEqual(Object.keys(body),['message_id']);serverPin=body.message_id;
   }
   if(lose){lose=false;return route.abort();}
   return reply([{event_id:event,message_id:serverPin}]);
  }
  if(url.pathname.startsWith('/rest/v1/'))return reply([]);
  return route.abort();
 });
 await page.goto('https://zazimo.test/');
 await page.locator('#languageSelect').selectOption('de');
 await page.evaluate(({user,event})=>{session={user:{id:user},access_token:'synthetic'};openEventChat({id:event,name:'Trip',organizer_id:user});},{user,event});
 const chat=page.locator('dialog[data-event-chat]'),region=chat.locator('[role="region"]');
 const control=n=>chat.getByRole('log').locator('article').filter({hasText:'Message '+n}).locator('[data-event-chat-pin]');
 const remove=chat.locator('[data-event-chat-pin="remove"]');
 const pinned=async n=>{await region.getByText('Message '+n,{exact:true}).waitFor();await page.waitForFunction(()=>!document.querySelector('[data-event-chat-pin="remove"]')?.disabled);};
 async function replace(n){page.once('dialog',dialog=>dialog.accept());await control(n).click();}
 await pinned(1);
 serverPin=ids[2];await replace(2);await pinned(3);
 assert.equal(serverPin,ids[2]);assert.equal(writes.length,1);assert.equal(writes[0].expected,'eq.'+ids[0]);
 lose=true;await replace(2);await pinned(2);
 assert.equal(serverPin,ids[1]);assert.equal(writes.length,2);assert.equal(writes[1].expected,'eq.'+ids[2]);
 serverPin=ids[0];await remove.click();await pinned(1);
 assert.equal(serverPin,ids[0]);assert.equal(writes[2].expected,'eq.'+ids[1]);
 await remove.click();await region.waitFor({state:'hidden'});
 await page.waitForFunction(()=>Array.from(document.querySelectorAll('[data-event-chat-pin="replace"]')).every(x=>!x.disabled));
 assert.equal(serverPin,null);assert.equal(writes[3].expected,'eq.'+ids[0]);
 serverPin=ids[2];await control(2).click();await pinned(3);
 assert.equal(serverPin,ids[2]);assert.equal(writes[4].method,'POST');assert.equal(writes.length,5);
 await page.evaluate(()=>{window.retiredPin=document.querySelector('[data-event-chat-pin="replace"]');++avatarAccountEpoch;});
 await page.evaluate(()=>window.retiredPin.onclick());assert.equal(writes.length,5);
 assert.deepEqual(errors,[]);await page.close();
 console.log('Concurrent moderator pin replacement, unpin, creation and retired controls passed at '+width+'px');
}

async function checkTextDelivery(browser,width){
 const page=await browser.newPage({viewport:{width,height:844},locale:'de-DE',serviceWorkers:'block'});
 page.setDefaultTimeout(7500);
 const user='44af9ae4-e03c-4903-b4df-0d7cb61e19a8',event='076d7d1d-c2a8-47f4-a4a6-dd44bcd93ca5',id='a4d6ff57-f7f2-4cbd-961f-9f69760853dc';
 let posts=0,wrong=true;const errors=[],rows=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.context().route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),method=req.method();
  const headers={'access-control-allow-origin':'https://zazimo.test','access-control-allow-methods':'GET,POST,PATCH','access-control-allow-headers':'apikey,authorization,content-type,prefer'};
  const reply=(json,status=200)=>route.fulfill({json,status,headers});
  if(url.href==='https://zazimo.test/')return route.fulfill({path:path.join(__dirname,'..','index.html')});
  if(method==='OPTIONS')return route.fulfill({status:204,headers});
  if(url.pathname==='/rest/v1/event_chat_messages'){
   if(method==='GET')return reply(rows);
   if(method==='POST'){
    posts++;const payload=req.postDataJSON();
    assert.equal(req.headers().prefer,'return=representation');
    assert.equal(payload.event_id,event);assert.equal(payload.author_id,user);
    const row={...payload,id,created_at:'2026-01-01T10:00:00Z'};
    if(wrong)return reply([{...row,author_id:'another-account'}],201);
    rows.unshift(row);return reply([row],201);
   }
  }
  if(url.pathname.startsWith('/rest/v1/'))return reply([]);
  return route.abort();
 });
 await page.goto('https://zazimo.test/');
 await page.locator('#languageSelect').selectOption('de');
 await page.evaluate(({user,event})=>{session={user:{id:user},access_token:'synthetic'};openEventChat({id:event,name:'Trip',organizer_id:user});},{user,event});
 const chat=page.locator('dialog[data-event-chat]'),editor=chat.locator('textarea'),send=chat.locator('button[type="submit"]');
 const submit=()=>chat.locator('form').evaluate(form=>form.onsubmit({preventDefault(){}}));
 await editor.fill('Keep draft');await submit();
 assert.equal(posts,1);assert.equal(await editor.inputValue(),'Keep draft');assert.ok(await send.isEnabled());
 await chat.getByText('Versand nicht bestätigt. Entwurf behalten; Chat vor erneutem Senden prüfen.',{exact:true}).waitFor();
 page.once('dialog',dialog=>dialog.dismiss());await submit();assert.equal(posts,1);
 wrong=false;
 page.once('dialog',dialog=>dialog.accept());await submit();
 assert.equal(posts,2);assert.equal(await editor.inputValue(),'');
 await chat.getByRole('log').getByText('Keep draft',{exact:true}).waitFor();
 assert.deepEqual(errors,[]);await page.close();
 console.log('Activity text receipt validation and deliberate retry passed at '+width+'px');
}

async function checkReportReceipt(browser,width){
 const page=await browser.newPage({viewport:{width,height:844},locale:'de-DE',serviceWorkers:'block'});
 page.setDefaultTimeout(7500);
 const event='076d7d1d-c2a8-47f4-a4a6-dd44bcd93ca5',user='44af9ae4-e03c-4903-b4df-0d7cb61e19a8',author='99fc2138-3d5d-4c0c-ba98-3c31307bb330';
 const id='a4d6ff57-f7f2-4cbd-961f-9f69760853dc';
 const row={id,author_id:author,body:'Message to report',created_at:'2026-01-01T10:00:00Z'};
 const errors=[];let posts=0,reads=0,stored=false;
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),method=req.method();
  const headers={'access-control-allow-origin':'https://zazimo.test','access-control-allow-methods':'GET,POST,PATCH,OPTIONS','access-control-allow-headers':'apikey,authorization,content-type,prefer'};
  const reply=(json,status=200)=>route.fulfill({json,status,headers});
  if(url.href==='https://zazimo.test/')return route.fulfill({path:path.join(__dirname,'..','index.html')});
  if(method==='OPTIONS')return route.fulfill({status:204,headers});
  if(url.pathname==='/rest/v1/event_chat_messages')return reply([row]);
  if(url.pathname==='/rest/v1/event_chat_reports'){
   if(method!=='POST'){reads++;return reply([],403);}
   posts++;assert.deepEqual(req.postDataJSON(),{reporter_id:user,message_id:id,reason:'spam'});
   assert.equal(req.headers().authorization,'Bearer synthetic');
   if(!stored){stored=true;await route.abort();return;}
   return reply({code:'23505',message:'duplicate key value violates unique constraint "event_chat_reports_reporter_id_message_id_key"'},409);
  }
  if(url.pathname.startsWith('/rest/v1/'))return reply([]);
  return route.abort();
 });
 await page.goto('https://zazimo.test/');const sk=width<500;await page.locator('#languageSelect').selectOption(sk?'sk':'de');
 const open=()=>page.evaluate(({user,event,author})=>{session={user:{id:user},access_token:'synthetic'};openEventChat({id:event,name:'Trip',organizer_id:author});},{user,event,author});
 await open();
 const chat=page.locator('dialog[data-event-chat]'),report=page.locator('dialog[data-chat-report]');
 const show=()=>chat.getByRole('button',{name:sk?'Nahlásiť':'Melden',exact:true}).click();const reportSend=()=>report.getByRole('button',{name:sk?'Odoslať hlásenie':'Meldung senden'});
 await show();assert.equal(await report.getAttribute('aria-label'),sk?'Nahlásiť správu':'Nachricht melden');assert.ok(await report.getByRole('combobox',{name:sk?'Dôvod':'Grund'}).isVisible());assert.ok(await report.evaluate(node=>node.getBoundingClientRect().width<=innerWidth&&node.scrollWidth<=node.clientWidth+1));await reportSend().click();
 const unknown=sk?'Prijatie sa nepotvrdilo. Rovnaké hlásenie môžeš skúsiť odoslať znova.':'Empfang nicht bestätigt. Du kannst dieselbe Meldung erneut senden.';
 await report.getByText(unknown,{exact:true}).waitFor();assert.equal(posts,1);
 await report.getByRole('button',{name:sk?'Zavrieť':'Schließen',exact:true}).click();
 await chat.getByRole('button',{name:sk?'Zavrieť':'Schließen',exact:true}).click();
 await open();await show();
 await report.getByText(unknown,{exact:true}).waitFor();assert.equal(posts,1);
 await reportSend().click();
 await report.waitFor({state:'detached'});
 await chat.getByText(sk?'Túto správu si už nahlásil.':'Diese Nachricht wurde bereits gemeldet.',{exact:true}).waitFor();
 assert.equal(posts,2);assert.equal(reads,0);assert.deepEqual(errors,[]);
 await page.close();
 console.log('Report lost receipt and deliberate retry passed at '+width+'px');
}

// Native dialog accessibility and focus through actual activity-detail controls.
// No account service or external map is contacted by this fixture.
async function checkDialogAccessibility(browser,width){
 const page=await browser.newPage({viewport:{width,height:844},locale:'de-DE',serviceWorkers:'block',reducedMotion:'reduce'});
 page.setDefaultTimeout(7500);
 const errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.href==='https://zazimo.test/')return route.fulfill({path:path.join(__dirname,'..','index.html')});
  if(url.pathname.startsWith('/rest/v1/'))return route.fulfill({json:[]});
  return route.abort();
 });
 await page.goto('https://zazimo.test/');
 const sk=width<500;
 await page.locator('#languageSelect').selectOption(sk?'sk':'de');
 if(sk)await page.locator('#mobileNav button[data-destination="discover"]').click();
 const search=page.locator('#activitySearch');
 await search.focus();
 assert.equal(await search.evaluate(el=>document.activeElement===el),true);
 await page.evaluate(()=>{
  session={user:{id:'44af9ae4-e03c-4903-b4df-0d7cb61e19a8'},access_token:'synthetic'};
  showDetails({id:'076d7d1d-c2a8-47f4-a4a6-dd44bcd93ca5',organizer_id:session.user.id,name:'Accessibility fixture',category:'Treffen',place:'Fixture',date:'2099-01-01T10:00:00Z',description:'Fixture',capacity:10});
 });
 const detail=page.getByRole('dialog',{name:'Accessibility fixture',exact:true});
 await detail.waitFor();
 assert.equal(await detail.getByRole('textbox',{name:sk?'Napíš komentár…':'Deinen Kommentar schreiben...'}).count(),1);
 const chatOpen=page.locator('#eventChatOpen');
 await chatOpen.click();
 const chat=page.getByRole('dialog',{name:'Chat · Accessibility fixture',exact:true});
 await chat.waitFor();
 const composer=chat.getByRole('textbox',{name:sk?'Napíš správu':'Nachricht schreiben',exact:true});
 await composer.fill('Draft stays in dialog');
 const checkShortcut=()=>page.evaluate(()=>{
  const event=new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true,cancelable:true});
  document.activeElement.dispatchEvent(event);
  return {prevented:event.defaultPrevented,inModal:!!document.activeElement.closest('dialog[open]')};
 });
 assert.deepEqual(await checkShortcut(),{prevented:false,inModal:true});
 assert.equal(await composer.inputValue(),'Draft stays in dialog');
 // Native dialog semantics keep the background out of the tab order.
 for(let i=0;i<5;i++){
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(()=>document.activeElement===document.body||!!document.activeElement.closest('dialog[data-event-chat]')),true);
 }
 assert.equal(await chat.evaluate(el=>el.getBoundingClientRect().width<=innerWidth&&el.scrollWidth<=el.clientWidth+1),true);
 await page.keyboard.press('Escape');
 await chat.waitFor({state:'detached'});
 assert.equal(await chatOpen.evaluate(el=>document.activeElement===el),true);
 const membersOpen=page.locator('#eventMembersOpen');
 await membersOpen.click();
 const members=page.getByRole('dialog',{name:(sk?'Účastníci · ':'Teilnehmende · ')+'Accessibility fixture',exact:true});
 await members.waitFor();
 assert.equal(await members.evaluate(el=>el.getBoundingClientRect().width<=innerWidth),true);
 await page.keyboard.press('Escape');
 await members.waitFor({state:'detached'});
 assert.equal(await membersOpen.evaluate(el=>document.activeElement===el),true);
 await page.keyboard.press('Escape');
 await detail.waitFor({state:'hidden'});
 assert.equal(await search.evaluate(el=>document.activeElement===el),true);
 // The global shortcut still works once the dialog has been dismissed.
 const shortcut=await page.evaluate(()=>{
  const event=new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true,cancelable:true});
  document.activeElement.dispatchEvent(event);
  return event.defaultPrevented&&document.activeElement===document.getElementById('activitySearch');
 });
 assert.equal(shortcut,true);
 assert.deepEqual(errors,[]);
 await page.close();
 console.log('Accessible nested dialogs, named controls, keyboard focus/shortcuts and Escape restoration passed at '+width+'px');
}

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    for (const width of [390, 1280]) { await checkDialogAccessibility(browser,width); await check(browser, width); await checkChatControls(browser, width); await checkPinRace(browser, width); await checkTextDelivery(browser, width); await checkReportReceipt(browser,width); }
    await checkPhotos(browser);
    await checkPhotos(browser, true);
    for (const width of [390, 1280]) await checkReopenedPhoto(browser, width);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
