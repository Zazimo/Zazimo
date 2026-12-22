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

async function checkPhotos(browser) {
  const page = await browser.newPage({viewport:{width:390,height:844}, locale:'sk-SK', serviceWorkers:'block'});
  page.setDefaultTimeout(7500);
  const event = '076d7d1d-c2a8-47f4-a4a6-dd44bcd93ca5';
  const viewer = '44af9ae4-e03c-4903-b4df-0d7cb61e19a8';
  const author = '99fc2138-3d5d-4c0c-ba98-3c31307bb330';
  const id = 'a4d6ff57-f7f2-4cbd-961f-9f69760853dc';
  const sent = 'd40cedbc-38df-4dc9-b390-2413dad29acb';
  const jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAACAAMBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8ADf/Z';
  const caption = 'Večer pri jazere 🌄';
  const row = {id,author_id:author,body:'Lake',created_at:'2026-01-01T10:00:00Z'};
  const errors = [], uploads = [];
  let embedded = false, transfers = 0, checks = 0, full = true, published = false, deletes = 0;
  page.on('pageerror', e => errors.push(e.message));
  await page.context().route('**/*', route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    const headers = {'access-control-allow-origin':'https://zazimo.test','access-control-allow-methods':'GET,POST,DELETE,PATCH',
      'access-control-allow-headers':'apikey,authorization,content-type,prefer,x-zazimo-caption,x-zazimo-event-id,x-zazimo-request-id'};
    const reply = (json,status=200) => route.fulfill({json,status,headers});
    if (url.href === 'https://zazimo.test/') return route.fulfill({path:path.join(__dirname,'..','index.html')});
    if (method === 'OPTIONS') return route.fulfill({status:204,headers});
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
      const rows = [embedded ? {...row,event_chat_photos:{message_id:id}} : row];
      if (published) rows.unshift({...row,id:sent,author_id:viewer,body:caption,event_chat_photos:[{message_id:sent}]});
      return reply(rows);
    }
    if (url.pathname === '/rest/v1/event_chat_photos') {
      transfers++;
      if (req.headers().authorization !== 'Bearer offline' || url.searchParams.get('message_id') !== 'eq.'+id)
        errors.push('Wrong photo access');
      return reply([{message_id:id,mime:'image/jpeg',image_base64:jpeg}]);
    }
    if (url.pathname === '/rest/v1/rpc/my_event_chat_photo_quota') {
      checks++;
      if (req.postDataJSON().p_event_id !== event) errors.push('Bad activity');
      return reply({used:full ? 5 : 4,max_photos:5});
    }
    if (url.pathname === '/functions/v1/activity-chat-photo') {
      uploads.push(req.headers());
      if (method !== 'POST' || req.headers()['content-type']!=='image/jpeg' ||
          req.headers()['x-zazimo-event-id']!==event || req.headers().authorization!=='Bearer offline' ||
          req.headers()['x-zazimo-caption']!==encodeURIComponent(caption)) errors.push('Wrong upload');
      if (uploads.length===1) { full=true; return route.abort(); }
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
  },{event,viewer,author});
  const chat=page.locator('dialog[data-event-chat]'), list=chat.getByRole('log');
  const control = key => chat.locator('[data-event-photo="'+key+'"]');
  const refresh = () => chat.getByRole('button',{name:'Obnoviť',exact:true}).evaluate(button=>button.onclick());
  await list.getByText('Lake').waitFor();
  assert.equal(await control('show').count(),0);
  embedded=true;
  await refresh();
  assert.equal(transfers,0);
  await control('show').click();
  await page.waitForFunction(()=>document.querySelector('[data-event-chat] [role=log] img[src^="blob:"]')?.naturalWidth===3);
  await refresh();
  assert.equal(transfers,1);
  assert.equal(await list.locator('img[src^="blob:"]').count(),1);
  const download=page.waitForEvent('download');
  await control('download').click();
  const file=await download;
  assert.equal(file.suggestedFilename(),'ZAZIMO-'+id+'.jpg');
  assert.equal(require('node:fs').readFileSync(await file.path()).toString('base64'),jpeg);
  const editor=chat.locator('textarea'), send=chat.locator('button[type="submit"]');
  await editor.fill(caption);
  await control('input').setInputFiles({name:'Trip.jpg',mimeType:'image/jpeg',buffer:Buffer.from(jpeg,'base64')});
  const submit=()=>chat.locator('form').evaluate(form=>form.onsubmit({preventDefault(){}}));
  await chat.locator('form img[src^="blob:"]').waitFor();
  await submit();
  assert.equal(checks,1);assert.equal(uploads.length,0);
  assert.match(await control('status').innerText(),/Limit/);
  assert.equal(await editor.inputValue(),caption);
  full=false;
  await submit();
  assert.equal(checks,2);assert.equal(uploads.length,1);
  assert.equal(await editor.inputValue(),caption);
  assert.ok(await send.isEnabled());
  await send.click();
  await list.getByText(caption).waitFor();
  assert.equal(checks,2);
  assert.equal(uploads.length,2);
  assert.match(uploads[0]['x-zazimo-request-id'],/^[0-9a-f-]{36}$/);
  assert.equal(uploads[0]['x-zazimo-request-id'],uploads[1]['x-zazimo-request-id']);
  assert.equal(await editor.inputValue(),'');
  page.once('dialog',dialog=>dialog.accept());
  await list.locator('article').filter({hasText:caption}).getByRole('button',{name:/Löschen|Odstrániť|Vymazať|Delete/}).click();
  await list.getByText(caption).waitFor({state:'detached'});
  assert.equal(deletes,1);
  await page.evaluate(author=>{blockedIds=[author];},author);
  await refresh();
  assert.equal(await control('download').count(),0);
  assert.equal(await list.locator('img[src^="blob:"]').count(),0);
  assert.equal(transfers,2);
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
  assert.equal(uploads.length,2);
  assert.deepEqual(errors,[]);
  await page.close();
  console.log('Event chat metadata fallback, previews, download, quota, retry, deletion and blocking passed');
}

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    for (const width of [390, 1280]) await check(browser, width);
    await checkPhotos(browser);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
