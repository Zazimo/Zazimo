'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { setMaxListeners } = require("node:events");
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const html = readFileSync(join(__dirname, '../index.html'), 'utf8');
const scripts = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
const markup = html.replace(scripts, '');
const uid = n => 'aaaabbbb-cccc-4ddd-8eee-' + String(n).padStart(12, '0');
const profile = (n, display_name) => ({ id: uid(n), display_name, city: 'Berlin', interests: ['History'] });

// Run the actual inline scripts. Model the DOM operations used by these flows, without layout or network.
function createDocument() {
  const elements = new Map();
  class Element extends EventTarget {
    constructor(tag = 'div', attrs = '') {
      super();
      this.tagName = tag.toUpperCase();
      this.dataset = {};
      this.style = {};
      this.value = this.textContent = this.className = '';
      for (const [, name, value] of attrs.matchAll(/([\w-]+)="([^"]*)"/g)) this.setAttribute(name, value);
      for (const name of ['checked', 'disabled', 'selected', 'hidden']) {
        this[name] = attrs.split(/\s+/).includes(name);
      }
      this.classList = {
        add: name => this.classes.add(name),
        remove: name => this.classes.delete(name),
        contains: name => this.classes.has(name),
        toggle: (name, on = !this.classes.has(name)) => on ? this.classes.add(name) : this.classes.delete(name),
      };
    }
    set id(id) { this._id = id; elements.set(id, this); }
    get id() { return this._id; }
    set className(value) { this.classes = new Set(value.split(/\s+/)); }
    get className() { return [...this.classes].join(' '); }
    set textContent(value) { this.text = value; this.children = []; }
    get textContent() { return this.text + this.children.map(c => c.textContent ?? c).join(''); }
    get options() { return this.children; }
    get childElementCount() { return this.children.length; }
    set selectedIndex(index) { this.value = this.options[index]?.value ?? ''; }
    set innerHTML(value) {
      this.replaceChildren();
      for (const [, attrs, text] of value.matchAll(/<option([^>]*)>(.*?)<\/option>/g)) {
        const option = new Element('option', attrs);
        option.textContent = text;
        this.append(option);
      }
    }
    append(...children) {
      for (const child of children) {
        if (this.tagName === 'SELECT' && (!this.children.length || child.selected)) this.value = child.value;
        this.children.push(child);
      }
    }
    replaceChildren(...children) { this.textContent = ''; this.append(...children); }
    add(child) { this.append(child); }
    setAttribute(name, value) { this[name === 'class' ? 'className' : name] = value; }
    hasAttribute(name) { return name in this; }
    removeAttribute(name) { delete this[name]; }
    click() {
      if (this.disabled) return;
      const event = new Event('click');
      this.dispatchEvent(event);
      this.onclick?.(event);
    }
    contains(node) { return this===node || this.children.some(c=>c instanceof Element && c.contains(node)); }
    querySelector(tag) {
      // The account transition updates labels in unrelated group and activity forms.
      if (['#groupPostForm button[type="submit"]', '#form h2', 'label[for="subcategory"]',
        '#activityPreviewPanel summary', 'button[type="submit"]'].includes(tag)) return new Element();
      return this.querySelectorAll(tag)[0] ?? null;
    }
    querySelectorAll(tag) {
      return this.children.flatMap(c => c instanceof Element
        ? [...(c.tagName === tag.toUpperCase() ? [c] : []), ...c.querySelectorAll(tag)] : []);
    }
    after() {} before() {} insertAdjacentElement() {} scrollIntoView() {} reset() {}
  }
  const document = new Element();
  document.body = new Element('body');
  document.documentElement = new Element('html');
  document.createElement = tag => new Element(tag);
  document.createDocumentFragment = () => new Element();
  document.createTextNode = textContent => ({ textContent });
  document.getElementById = id => elements.get(id) ?? null;
  document.createTreeWalker = () => ({ nextNode: () => null });
  for (const match of markup.matchAll(/<([a-z0-9]+)([^>]*\sid="[^"]+"[^>]*)>/gi)) {
    const element = new Element(match[1], match[2]);
    document.body.append(element);
    if (element.tagName === 'SELECT') element.innerHTML = markup.slice(match.index, markup.indexOf('</select>', match.index));
  }
  // Independent features register their own logout handlers.
  setMaxListeners(30, elements.get("logout"));
  return document;
}

async function createApp(t, fetchOverride) {
  const document = createDocument();
  const byId = id => document.getElementById(id);
  const names = () => byId('peopleResults').querySelectorAll('h3').map(el => el.textContent.trim()).sort();
  const fixtures = {
    uid, profile, searches: [],
    session: (n, version = 1) => ({ user: { id: uid(n) }, access_token: 'synthetic-' + n + '-' + version }),
    rows: [profile(3, '   '), profile(4, '  '), profile(4, 'Valid'), profile(5, 'Blocked'),
      profile(6, 'Bravo'), profile(6, 'Bravo duplicate'), profile(7, null)],
  };
  async function fetch(url, options = {}) {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/search_members_advanced')) fixtures.searches.push(JSON.parse(options.body));
    const override = await fetchOverride?.(url, options, fixtures);
    if (override !== undefined) return override;
    const rows = fixtures.rows;
    if (pathname.endsWith('/profiles')) {
      // The base table has a primary key; the search and nearby RPC fixtures
      // below deliberately still return duplicate/unnamed candidates.
      const unique=new Map();
      for(const row of rows){
        const prior=unique.get(row.id);
        if(!prior||(!String(prior.display_name??'').trim()&&String(row.display_name??'').trim()))unique.set(row.id,row);
      }
      return Response.json(searchParams.has('id') ? [] : [...unique.values()]);
    }
    if (pathname.endsWith('/user_blocks')) return blockPage(url,[{ blocked_id: uid(5) }]);
    if (pathname.endsWith('/recommend_members')) return Response.json([{ user_id: uid(6), display_name: 'Bravo' }]);
    if (pathname.endsWith('/nearby_members')) return Response.json(rows.map(p => ({ member_id: p.id, distance_band: '5–10 km' })));
    if (pathname.endsWith('/search_members_advanced')) return Response.json([...rows, profile(1, 'Self')]);
    if (pathname.endsWith('/is_platform_admin')) return Response.json(false);
    return Response.json([]);
  }
  const events = new EventTarget();
  setMaxListeners(20, events); // Multiple app features listen for reconnect.
  const storage = new Map();
  const timers = new Map();
  let time = 0, serial = 0;
  async function tick(ms = 0) {
    time += ms;
    for (const [id, timer] of [...timers]) {
      if (timer.at <= time && timers.delete(id)) timer.fn();
    }
    await new Promise(resolve => setImmediate(resolve));
  }
  const close = () => timers.clear();
  t.after(close);
  const env = {
    document, fixtures, fetch, console, URL, URLSearchParams, Event, TextEncoder, AbortController,
    crypto, queueMicrotask, NodeFilter: {}, location: new URL('https://app.invalid/'),
    performance: { now: () => time }, // Match the fixture's monotonic timer clock.
    navigator: { onLine: true, language: 'de', languages: ['de'] },
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    Option: class { constructor(text, value) { this.textContent = text; this.value = value; } },
    setTimeout(fn, delay = 0) { timers.set(++serial, { fn, at: time + delay }); return serial; },
    clearTimeout(id) { timers.delete(id); },
    setInterval() {}, clearInterval() {},
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
  };
  env.window = env;
  const context = vm.createContext(env);
  const run = js => vm.runInContext(js, context, { filename: 'index.html', displayErrors: false });
  for (const [, script] of html.matchAll(scripts)) run(script);
  await tick();
  return { run, close, tick, fixtures, byId, names };
}

// Fixed-row fixture handlers still emulate the server's keyset predicate.
// Explicit pagination/fault-injection tests can return raw pages instead.
function friendshipPage(url, rows) {
  const cursor=new URL(url).searchParams.get('id');
  return Response.json(cursor?.startsWith('gt.')?rows.filter(row=>row.id>cursor.slice(3)):rows);
}

// Fixed block fixtures emulate the server keyset predicate; fault tests below
// deliberately return raw, malformed or short pages.
function blockPage(url, rows) {
  const cursor=new URL(url).searchParams.get('blocked_id');
  return Response.json(cursor?.startsWith('gt.')?rows.filter(row=>row.blocked_id>cursor.slice(3)):rows);
}

async function openDirectory(t, fetchOverride) {
  const app = await createApp(t, fetchOverride);
  await app.run('setSession(fixtures.session(1))');
  app.byId('peopleOpen').click();
  await app.tick();
  await app.tick(400);
  assert.ok(app.fixtures.searches.length);
  return app;
}

test('A viewer without a profile sees only named, unblocked peers once in remote, nearby and fallback searches', async t => {
  let offline = false;
  const app = await openDirectory(t, url => {
    if (offline && url.endsWith('/search_members_advanced')) return Response.json({}, { status: 503 });
  });
  const { run, names, byId } = app;
  assert.equal(run('publicProfiles.some(p => p.id === session.user.id)'), false);
  assert.deepEqual(names(), ['Bravo', 'Valid']);
  assert.match(byId('peopleResults').textContent, /0 gemeinsame Interessen/);
  await run('searchNearby()');
  assert.deepEqual(byId('nearbyResults').children.map(b => b.textContent.split(' · ')[0]).sort(), ['Bravo', 'Valid']);
  // Even a previously populated legacy in-memory cache can contain duplicates.
  run('publicProfiles = fixtures.rows.map(row=>({...row}))');
  offline = true;
  await run('runMemberSearch()');
  assert.deepEqual(names(), ['Bravo', 'Valid']);
});

function nearbyNames(byId) {
  return byId('nearbyResults').children.map(button => button.textContent.split(' · ')[0]);
}

test('Nearby and local filters match accents in names, cities and interests without a viewer profile', async t => {
  const { byId, run, names, tick } = await openDirectory(t, url => {
    if (url.includes('/premium_entitlements')) return Response.json([{ user_id:new URL(url).searchParams.get('user_id')?.slice(3),valid_until: '2099-01-01' }]);
  });
  run(`Object.assign(publicProfiles.find(p => p.id === fixtures.uid(6)),
    { display_name: "Žofia", city: "München", interests: ["Pešia turistika"] })`);
  byId('peopleSearch').value = '  ZOFiA   munchen   pesia ';
  byId('premiumCity').value = 'munchen';
  byId('premiumInterest').value = 'turistika';
  byId('nearbyPanel').open = true;
  byId('peopleSearch').dispatchEvent(new Event('input'));
  assert.deepEqual(names(), ['Žofia']);
  await tick(400);
  assert.deepEqual(nearbyNames(byId), ['Žofia']);
  assert.match(byId('nearbyResults').textContent, /0 gemeinsame/);
  byId('premiumShared').checked = true;
  await run('searchNearby()');
  assert.deepEqual(nearbyNames(byId), []);
});

test('Missing distance data shows a neutral hint and leaves ordinary results available', async t => {
  const { byId, run, names } = await openDirectory(t, url => {
    if (url.endsWith('/nearby_members')) return Response.json([]);
  });
  byId('nearbyPanel').open = true;
  await run("currentLanguage='sk'; searchNearby()");
  assert.deepEqual(nearbyNames(byId), []);
  assert.match(byId('nearbyStatus').textContent, /30 dní/);
  assert.deepEqual(names(), ['Bravo', 'Valid']);
});

test('Nearby ordering ignores unknown bands and duplicates, counts shared interests once and breaks ties by id', async t => {
  const rows = [[9,'10–25 km'],[8,'10–25 km'],[6,'10–25 km'],[4,'5–10 km'],[6,'5–10 km'],
    [5,'0–5 km'],[1,'0–5 km'],[10,''],[11,'unknown'],[12,null],[7,'25–50 km']];
  const { byId, run } = await openDirectory(t, url => {
    if (url.endsWith('/nearby_members')) return Response.json(rows.map(([id,distance_band]) => ({ member_id:uid(id), distance_band })));
  });
  run(`publicProfiles = [
    { ...fixtures.profile(1,'Self'), interests:['Tanec', 'Pešia turistika'] },
    ...[8,9].map(n => ({...fixtures.profile(n, 'Twin'), interests:['PESIA turistika', 'tanec','Tanec']})),
    ...[4,5,6,7,10,11,12].map(n => ({ ...fixtures.profile(n, 'Peer'+n), interests:null }))
  ];`);
  byId('nearbyPanel').open = true;
  await run('searchNearby()');
  assert.deepEqual(nearbyNames(byId), ['Twin','Twin','Peer4','Peer6']);
  assert.match(byId('nearbyResults').children[0].textContent, /2 gemeinsame/);
  const selected = [];
  run('openMemberProfile=p=>fixtures.selected(p.id); fixtures').selected = id => selected.push(id);
  for (const button of byId('nearbyResults').children.slice(0,2)) button.click();
  assert.deepEqual(selected, [uid(8), uid(9)]);
  byId('nearbySort').value = 'distance';
  await run('searchNearby()');
  assert.deepEqual(nearbyNames(byId), ['Peer4','Peer6','Twin','Twin']);
});

test('A late match narrows the current distance result without a second location lookup', async t => {
  const delayed = Promise.withResolvers();
  let calls = 0;
  const { byId, tick } = await openDirectory(t, url => {
    if (url.endsWith('/relationship_matches')) return delayed.promise;
    if (url.endsWith('/nearby_members')) ++calls;
  });
  byId('nearbyPanel').open = true;
  byId('relationshipOnly').checked = true;
  byId('relationshipOnly').dispatchEvent(new Event('change'));
  await tick(400);
  assert.deepEqual(nearbyNames(byId), []);
  delayed.resolve(Response.json([{ member_id: uid(6) }]));
  await tick();
  await tick(400);
  assert.deepEqual(nearbyNames(byId), ['Bravo']);
  assert.equal(calls, 1);
});

test('Accepting a request immediately removes it from nearby pending requests', async t => {
  let status = 'pending';
  const { byId, tick } = await openDirectory(t, (url, opts) => {
    if (!url.includes('/friendships')) return;
    if (opts.method === 'PATCH') status = 'accepted';
    return friendshipPage(url,[{ id: uid(88), requester_id: uid(6), recipient_id: uid(1), status }]);
  });
  byId('nearbyPanel').open = true;
  byId('requestsOnly').checked = true;
  byId('requestsOnly').dispatchEvent(new Event('change'));
  await tick(400);
  assert.deepEqual(nearbyNames(byId), ['Bravo']);
  byId('peopleResults').querySelectorAll('button').find(b => b.textContent === 'Annehmen').click();
  await tick();
  assert.equal(status, 'accepted');
  assert.deepEqual(nearbyNames(byId), []);
});

test('Requester contact cap preserves pending acceptance and offers explicit retry', async t => {
  let status='pending',limited=true,writes=0;
  const {byId,tick}=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='PATCH'){
      writes++;
      if(limited)return Response.json({code:'P0001',message:'Free: daily new contact limit reached'},{status:400});
      status='accepted';
    }
    return friendshipPage(url,[{id:uid(88),requester_id:uid(6),recipient_id:uid(1),status}]);
  });
  byId('nearbyPanel').open=true;
  byId('requestsOnly').checked=true;
  byId('requestsOnly').dispatchEvent(new Event('change'));
  await tick(400);
  const accept=()=>byId('peopleResults').querySelectorAll('button').find(b=>b.textContent==='Annehmen');
  accept().click();await tick();
  assert.equal(status,'pending');
  assert.equal(writes,1);
  assert.match(byId('friendStatus').textContent,/anfragende Person.*Kontaktlimit.*Anfrage bleibt offen/);
  assert.deepEqual(nearbyNames(byId),['Bravo']);
  assert.ok(accept()&&!accept().disabled);
  await tick(400);assert.equal(writes,1,'No automatic acceptance retry');
  limited=false;accept().click();await tick();
  assert.equal(writes,2);
  assert.equal(status,'accepted');
  assert.deepEqual(nearbyNames(byId),[]);
  assert.equal(byId('friendStatus').textContent,'');
});

test('Shared location labels distinguish precision and freshness in every supported language', async t => {
  const {run}=await createApp(t);
  const approximate='Ungefährer Standort (~1 km)', precise='Exakter Standort';
  const keys=[approximate,precise,'Freigabe abgelaufen oder beendet.','Freigabe wird geprüft…',
    'Warte auf GPS-Signal.','Standort veraltet','Aktualisiert','Standort nicht verfügbar.',
    'Karte laden','Aktuellen Standort auf Karte öffnen'];
  for(const lang of run('supportedLanguages')){
    run('currentLanguage='+JSON.stringify(lang));
    const text=key=>run('uiText('+JSON.stringify(key)+')');
    for(const key of keys){
      assert.ok(text(key).trim(),lang+' missing '+key);
      if(lang!=='de')assert.notEqual(text(key),key,lang+' has a German fallback for '+key);
    }
    assert.match(text(approximate),/1\s*(km|км|كم|किमी|公里)/u,lang);
    assert.notEqual(text(approximate),text(precise),lang);
    assert.notEqual(text('Standort veraltet'),text('Aktualisiert'),lang);
  }
});

test('Friendship controls and both limit messages have translations for each supported language', async t => {
  const {run}=await openDirectory(t);
  const sendLimit=run('friendshipLimits.send.label'),acceptLimit=run('friendshipLimits.accept.label');
  const keys=['Freundschaft anfragen','Freund entfernen','Annehmen','Ablehnen','Anfrage zurückziehen',sendLimit,acceptLimit];
  const languages=run('supportedLanguages');
  for(const key of keys){
    const row=run('translations['+JSON.stringify(key)+']');
    assert.equal(row.length,languages.length-1,key);
    for(let i=1;i<languages.length;i++){
      assert.ok(row[i-1]?.trim(),languages[i]+' missing '+key);
      if(key===sendLimit)assert.match(row[i-1],/30.*24|24.*30/);
      if(key===acceptLimit)assert.match(row[i-1],/5.*24|24.*5/);
    }
  }
  run('currentLanguage="sk"');
  const labels=()=>Array.from(run('friendControls(fixtures.profile(6,"Bravo")).children'),b=>b.textContent);
  assert.deepEqual(labels(),['Poslať žiadosť o priateľstvo']);
  run('friendships=[{id:fixtures.uid(88),requester_id:fixtures.uid(1),recipient_id:fixtures.uid(6),status:"pending"}]');
  assert.deepEqual(labels(),['Stiahnuť žiadosť']);
  run('friendships[0].status="accepted"');
  assert.deepEqual(labels(),['Odstrániť z priateľov']);
  run('friendships=[{id:fixtures.uid(88),requester_id:fixtures.uid(6),recipient_id:fixtures.uid(1),status:"pending"}]');
  assert.deepEqual(labels(),['Prijať','Odmietnuť']);
});

test('Switching languages during a request preserves its button and distinguishes both limits without replay', async t => {
  const pending=Promise.withResolvers();
  const writes=[];
  const {byId,tick,run}=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='POST'){writes.push(opts.method);return pending.promise;}
    if(opts.method==='PATCH'){writes.push(opts.method);return quotaError('new contact');}
    return friendshipPage(url,[{id:uid(88),requester_id:uid(6),recipient_id:uid(1),status:'pending'}]);
  });
  const change=lang=>{
    const picker=byId('languageSelect');
    picker.value=lang;
    picker.onchange();
  };
  const button=text=>byId('peopleResults').querySelectorAll('button').find(b=>b.textContent===text);
  const send=button('Freundschaft anfragen');
  const request=send.onclick();
  await tick();
  assert.deepEqual(writes,['POST']);
  change('sk');
  assert.equal(button('Poslať žiadosť o priateľstvo'),send);
  assert.ok(send.disabled);
  assert.ok(button('Prijať')&&button('Odmietnuť'));
  pending.resolve(Response.json({code:'P0001',message:'Friend request daily limit reached'},{status:400}));
  await request;
  assert.match(byId('friendStatus').textContent,/24 hodín.*30 žiadostí o priateľstvo/);
  assert.equal(send.disabled,false);
  change('en');
  assert.match(byId('friendStatus').textContent,/30 friend requests.*24 hours/);
  await tick(400);
  assert.deepEqual(writes,['POST']);
  change('sk');
  await button('Prijať').onclick();
  assert.match(byId('friendStatus').textContent,/Odosielateľ.*5 nových kontaktov za 24 hodín.*zostáva otvorená/);
  assert.equal(run('friendships[0].status'),'pending');
  change('en');
  assert.match(byId('friendStatus').textContent,/requester.*5 new contacts in 24 hours.*pending/);
  await tick(400);
  assert.deepEqual(writes,['POST','PATCH']);
});

test('Zero-row friendship acceptance is reconciled without replaying the write', async t => {
  let status='pending',writes=0,reads=0;
  const observed=[];
  const {byId,tick}=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='PATCH'){
      writes++;
      observed.push(Object.fromEntries(new URL(url).searchParams));
      assert.ok(url.includes('status=eq.pending'));
      return Response.json([]);
    }
    reads++;
    return friendshipPage(url,[{id:uid(88),requester_id:uid(6),recipient_id:uid(1),status}]);
  });
  byId('nearbyPanel').open=true;
  byId('requestsOnly').checked=true;
  byId('requestsOnly').dispatchEvent(new Event('change'));
  await tick(400);
  const accept=()=>byId('peopleResults').querySelectorAll('button').find(b=>b.textContent==='Annehmen');
  const before=reads;
  accept().click();await tick();
  assert.ok(reads>before);
  assert.deepEqual(observed,[{id:'eq.'+uid(88),requester_id:'eq.'+uid(6),
    recipient_id:'eq.'+uid(1),status:'eq.pending'}]);
  assert.match(byId('friendStatus').textContent,/Freundschaftsstatus nicht bestätigt/);
  assert.deepEqual(nearbyNames(byId),['Bravo']);
  assert.ok(accept()&&!accept().disabled);
  await tick(400);assert.equal(writes,1);
  status='accepted'; // another tab accepted before the stale PATCH
  accept().click();await tick();
  assert.equal(writes,2);
  assert.deepEqual(nearbyNames(byId),[]);
  assert.equal(byId('friendStatus').textContent,'');
});

test('Stale withdrawal cannot delete a friendship accepted in another tab', async t => {
  let status='pending',writes=0;
  const {byId,tick}=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='DELETE'){
      writes++;
      assert.ok(url.includes('status=eq.pending'));
      if(status==='pending')status=null;
      return new Response(null,{status:204});
    }
    return friendshipPage(url,status?[{id:uid(88),requester_id:uid(1),recipient_id:uid(6),status}]:[]);
  });
  await tick(400);
  const buttons=()=>byId('peopleResults').querySelectorAll('button');
  const withdraw=buttons().find(b=>b.textContent==='Anfrage zurückziehen');
  assert.ok(withdraw);
  status='accepted';
  withdraw.click();await tick();
  assert.equal(writes,1);
  assert.equal(status,'accepted');
  assert.match(byId('friendStatus').textContent,/Freundschaftsstatus nicht bestätigt/);
  assert.ok(buttons().some(b=>b.textContent==='Freund entfernen'));
  await tick(400);assert.equal(writes,1);
});

test('Retained invitation controls cannot act on a reversed directed pair with the same row ID and status', async t => {
  let reversed=false, removed=false;
  const writes=[];
  const {run,tick,byId}=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='PATCH'||opts.method==='DELETE'){
      writes.push([opts.method,Object.fromEntries(new URL(url).searchParams)]);
      if(opts.method==='DELETE')removed=true;
      return new Response(null,{status:204});
    }
    return friendshipPage(url,removed?[]:[{id:uid(88),
      requester_id:uid(reversed?1:6),recipient_id:uid(reversed?6:1),status:'pending'}]);
  });
  const retained=run('friendControls(fixtures.profile(6,"Bravo"))').children;
  reversed=true;
  assert.equal(await run('loadFriendships()'),true);
  await retained[0].onclick();
  await retained[1].onclick();
  assert.deepEqual(writes,[]);
  assert.match(byId('friendStatus').textContent,/Freundschaftsstatus nicht bestätigt/);
  const fresh=run('friendControls(fixtures.profile(6,"Bravo"))').children[0];
  assert.equal(fresh.textContent,'Anfrage zurückziehen');
  await fresh.onclick();await tick();
  assert.deepEqual(writes,[['DELETE',{id:'eq.'+uid(88),requester_id:'eq.'+uid(1),
    recipient_id:'eq.'+uid(6),status:'eq.pending'}]]);
  assert.equal(removed,true);
});

test('Unconfirmed outgoing request is not automatically replayed', async t => {
  let writes=0;
  const {byId,tick}=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='POST'){writes++;return new Response(null,{status:201});}
    return Response.json([]);
  });
  await tick(400);
  const send=()=>byId('peopleResults').querySelectorAll('button').find(b=>b.textContent==='Freundschaft anfragen');
  assert.ok(send());send().click();await tick();
  assert.equal(writes,1);
  assert.match(byId('friendStatus').textContent,/Freundschaftsstatus nicht bestätigt/);
  assert.ok(send()&&!send().disabled);
  await tick(400);assert.equal(writes,1);
});

test('Failed friendship refresh preserves known pending relation', async t => {
  let fail=false,writes=0;
  const {byId,tick}=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='PATCH'){writes++;fail=true;return Response.json([]);}
    if(fail)return Response.json({message:'fixture refresh unavailable'},{status:503});
    return friendshipPage(url,[{id:uid(88),requester_id:uid(6),recipient_id:uid(1),status:'pending'}]);
  });
  byId('nearbyPanel').open=true;
  byId('requestsOnly').checked=true;
  byId('requestsOnly').dispatchEvent(new Event('change'));
  await tick(400);
  const accept=()=>byId('peopleResults').querySelectorAll('button').find(b=>b.textContent==='Annehmen');
  accept().click();await tick();
  assert.equal(writes,1);
  assert.match(byId('friendStatus').textContent,/fixture refresh unavailable/);
  assert.deepEqual(nearbyNames(byId),['Bravo']);
  assert.ok(accept()&&!accept().disabled);
});

test('Concurrent friendship controls cannot send conflicting writes and retained stale cards cannot remove an accepted contact', async t => {
  const delayed=Promise.withResolvers();
  let status='pending',writes=[];
  const {run,tick,byId}=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='PATCH'){writes.push('PATCH');return delayed.promise;}
    if(opts.method==='DELETE'){writes.push('DELETE');status=null;return new Response(null,{status:204});}
    return friendshipPage(url,status?[{id:uid(88),requester_id:uid(6),recipient_id:uid(1),status}]:[]);
  });
  const first=run('friendControls(fixtures.profile(6,"Bravo"))').children;
  const second=run('friendControls(fixtures.profile(6,"Bravo"))').children;
  const pending=first[0].onclick();
  await tick();
  await second[1].onclick();
  await first[1].onclick();
  assert.deepEqual(writes,['PATCH']);
  status='accepted';delayed.resolve(new Response(null,{status:204}));
  await pending;await tick();
  await second[1].onclick();
  assert.deepEqual(writes,['PATCH']);
  assert.equal(status,'accepted');
  assert.match(byId('friendStatus').textContent,/Freundschaftsstatus nicht bestätigt/);
});

test('Lost friendship acceptance response reconciles by reading and never replays the write', async t => {
  let status='pending',writes=0,reads=0;
  const {run,tick,byId}=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='PATCH'){writes++;status='accepted';throw Error('NetworkError');}
    reads++;
    return friendshipPage(url,[{id:uid(88),requester_id:uid(6),recipient_id:uid(1),status}]);
  });
  const before=reads;
  await run('friendControls(fixtures.profile(6,"Bravo")).children[0].onclick()');
  await tick();
  assert.equal(writes,1);
  assert.ok(reads>before);
  assert.equal(run('friendships[0].status'),'accepted');
  assert.equal(byId('friendStatus').textContent,'');
  await tick(500);assert.equal(writes,1);
});

test('Disconnect after friendship write starts reports unknown, not unsent, and reconnect does not replay', async t => {
  const delayed=Promise.withResolvers();
  let status='pending',writes=0;
  const app=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='PATCH'){writes++;return delayed.promise;}
    return friendshipPage(url,[{id:uid(88),requester_id:uid(6),recipient_id:uid(1),status}]);
  });
  const {run,tick,byId}=app;
  const pending=run('friendControls(fixtures.profile(6,"Bravo")).children[0].onclick()');
  await tick();assert.equal(writes,1);
  network(app,false);
  // The write committed, but the client never received its response.
  status='accepted';delayed.reject(new TypeError('Failed to fetch'));
  await pending;await tick();
  assert.match(byId('friendStatus').textContent,/Freundschaftsstatus nicht bestätigt/);
  assert.doesNotMatch(byId('friendStatus').textContent,/nicht gesendet/);
  assert.equal(run('friendshipSnapshotVerified'),false);
  assert.equal(run('friendshipMutation'),null);
  network(app,true);await tick(400);
  await run('loadFriendships()');
  assert.equal(run('friendships[0].status'),'accepted');
  assert.equal(writes,1);
});

test('Definitive acceptance quota rejection remains explicit after disconnect; offline click sends nothing', async t => {
  const delayed=Promise.withResolvers();
  let writes=0;
  const app=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='PATCH'){writes++;return delayed.promise;}
    return friendshipPage(url,[{id:uid(88),requester_id:uid(6),recipient_id:uid(1),status:'pending'}]);
  });
  const {run,tick,byId}=app;
  network(app,false);
  await run('friendControls(fixtures.profile(6,"Bravo")).children[0].onclick()');
  assert.equal(writes,0);
  assert.match(byId('friendStatus').textContent,/nicht gesendet/);
  network(app,true);await tick(400);await run('loadFriendships()');
  const pending=run('friendControls(fixtures.profile(6,"Bravo")).children[0].onclick()');
  await tick();assert.equal(writes,1);
  network(app,false);
  delayed.resolve(Response.json({code:'P0001',message:'Free: daily new contact limit reached'},{status:400}));
  await pending;await tick();
  assert.match(byId('friendStatus').textContent,/anfragende Person.*Kontaktlimit.*Anfrage bleibt offen/);
  assert.equal(run('friendships[0].status'),'pending');
  assert.equal(writes,1);
  network(app,true);await tick(400);
  assert.equal(writes,1);
});

test('An old account completion cannot unlock a new account friendship mutation', async t => {
  const first=Promise.withResolvers(),second=Promise.withResolvers();
  let writes=0;
  const {run,tick}=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='POST')return ++writes===1?first.promise:second.promise;
    return Response.json([]);
  });
  const a=run('friendControls(fixtures.profile(6,"Bravo")).children[0].onclick()');
  await tick();
  await run('setSession(fixtures.session(2))');
  const b=run('friendControls(fixtures.profile(6,"Bravo")).children[0].onclick()');
  await tick();
  assert.equal(writes,2,'the second account must have started its own write');
  first.resolve(new Response(null,{status:201}));await a;
  assert.ok(run('friendshipMutation'),'the first account cannot unlock the second');
  await run('friendControls(fixtures.profile(4,"Valid")).children[0].onclick()');
  assert.equal(writes,2);
  second.resolve(new Response(null,{status:201}));await b;
  assert.equal(run('friendshipMutation'),null);
});

test('A stalled friendship write releases the mutation lock after a deadline, reconciles and ignores late completion', async t => {
  const delayed=Promise.withResolvers();
  let writes=0,reads=0,signal;
  const {run,tick,byId}=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='POST'){writes++;signal=opts.signal;return delayed.promise;}
    reads++;return Response.json([]);
  });
  const before=reads;
  const pending=run('friendControls(fixtures.profile(6,"Bravo")).children[0].onclick()');
  await tick();assert.equal(writes,1);
  await tick(15000);await pending;
  assert.equal(signal.aborted,true);
  assert.equal(run('friendshipMutation'),null);
  assert.ok(reads>before);
  assert.match(byId('friendStatus').textContent,/Freundschaftsstatus nicht bestätigt/);
  const after=reads;
  delayed.resolve(new Response(null,{status:201}));await tick();
  assert.equal(writes,1);
  assert.equal(reads,after);
});

test('A stalled reconciliation read preserves the previous relation, unlocks and ignores a late row', async t => {
  const delayed=Promise.withResolvers();
  let stalled=false,signal;
  const {run,tick,byId}=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='PATCH'){stalled=true;return new Response(null,{status:204});}
    if(stalled){signal=opts.signal;return delayed.promise;}
    return friendshipPage(url,[{id:uid(88),requester_id:uid(6),recipient_id:uid(1),status:'pending'}]);
  });
  const pending=run('friendControls(fixtures.profile(6,"Bravo")).children[0].onclick()');
  await tick();await tick(15000);await pending;
  assert.equal(signal.aborted,true);
  assert.equal(run('friendshipMutation'),null);
  assert.equal(run('friendships[0].status'),'pending');
  assert.match(byId('friendStatus').textContent,/Freundschaftsstatus nicht bestätigt/);
  delayed.resolve(Response.json([{id:uid(88),requester_id:uid(6),recipient_id:uid(1),status:'accepted'}]));
  await tick();
  assert.equal(run('friendships[0].status'),'pending');
});

test('Closing nearby search, losing the connection or changing accounts discards delayed results', async t => {
  for (const reason of ['collapse', 'offline', 'switch']) {
    const delayed = Promise.withResolvers();
    const app = await openDirectory(t, url => url.endsWith('/relationship_matches') ? delayed.promise : undefined);
    const { byId, run, tick } = app;
    byId('nearbyPanel').open = true;
    byId('relationshipOnly').checked = true;
    byId('relationshipOnly').dispatchEvent(new Event('change'));
    await tick(400);
    if (reason === 'collapse') {
      byId('nearbyPanel').open = false;
      byId('nearbyPanel').dispatchEvent(new Event('toggle'));
    } else if (reason === 'offline') network(app, false);
    else await run('setSession(fixtures.session(2))');
    delayed.resolve(Response.json([{ member_id: uid(6) }]));
    await tick();
    assert.deepEqual(nearbyNames(byId), [], reason);
  }
});

test('Typing with the nearby panel closed does not look up distances. Disabling location cancels queued radius changes', async t => {
  let calls = 0;
  const delayed = Promise.withResolvers();
  const { byId, run, tick } = await openDirectory(t, url => {
    if (url.endsWith('/nearby_members')) {
      ++calls;
      if (calls === 1) return delayed.promise;
    }
  });
  byId('peopleSearch').dispatchEvent(new Event('input'));
  await tick(400);
  assert.equal(calls, 0);
  byId('nearbyPanel').open = true;
  const pending = run('searchNearby()');
  byId('nearbyRadius').value = '50';
  byId('nearbyRadius').dispatchEvent(new Event('change'));
  await byId('nearbyDisable').onclick();
  delayed.resolve(Response.json([{ member_id: uid(6), distance_band: '10–25 km' }]));
  await pending;
  await tick(400);
  assert.equal(calls, 1);
  assert.deepEqual(nearbyNames(byId), []);
  assert.match(byId('nearbyStatus').textContent, /beendet/);
});

test('A delayed location response must not re-enable the next account’s controls while it is disabling location', async t => {
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  let calls = 0;
  const { run, byId, tick } = await openDirectory(t, url => {
    if (url.endsWith('/set_member_location')) return ++calls === 1 ? first.promise : second.promise;
  });
  const a = byId('nearbyDisable').onclick();
  await tick();
  await run('setSession(fixtures.session(2))');
  byId('peopleOpen').click();
  const b = byId('nearbyDisable').onclick();
  first.resolve(Response.json(null));
  await a;
  await tick();
  assert.equal(calls, 2);
  assert.equal(byId('nearbyEnable').disabled, true);
  assert.equal(byId('nearbyDisable').disabled, true);
  second.resolve(Response.json(null));
  await b;
  assert.equal(byId('nearbyEnable').disabled, false);
});

test('Refreshing a token preserves the open directory. Switching accounts clears it and cancels pending input', async t => {
  const { byId, run, tick, fixtures, names } = await openDirectory(t);
  const before = names();
  byId('peopleSearch').value = 'private text';
  byId('peopleSort').value = 'city';
  byId('requestsOnly').checked = true;
  byId('relationshipOnly').checked = true;
  byId('premiumCity').value = 'Rome';
  byId('friendStatus').textContent = 'private status';
  await run('setSession(fixtures.session(1, 2))');
  assert.deepEqual(names(), before);
  assert.equal(byId('peopleSearch').value, 'private text');
  const count = fixtures.searches.length;
  byId('peopleSearch').dispatchEvent(new Event('input'));
  await run('setSession(fixtures.session(2))');
  await tick(500);
  assert.equal(fixtures.searches.length, count);
  assert.ok(byId('peoplePanel').classList.contains('hidden'));
  assert.deepEqual(names(), []);
  assert.equal(byId('peopleSearch').value, '');
  assert.equal(byId('peopleSort').value, 'shared');
  assert.equal(byId('requestsOnly').checked, false);
  assert.equal(byId('relationshipOnly').checked, false);
  assert.equal(byId('premiumCity').value, '');
  assert.equal(byId('friendStatus').textContent, '');
});

test('A response started before switching away and back cannot restore old cards', async t => {
  let delayed;
  const { run, names } = await openDirectory(t, url => {
    if (url.endsWith('/search_members_advanced')) return delayed?.promise;
  });
  delayed = Promise.withResolvers();
  const pending = run('runMemberSearch()');
  await run('setSession(fixtures.session(2))');
  await run('setSession(fixtures.session(1, 3))');
  delayed.resolve(Response.json([profile(9, 'Old session')]));
  await pending;
  assert.deepEqual(names(), []);
  assert.equal(run('memberSearchResult'), null);
});

test('Signing out via setSession clears visible results without a logout click', async t => {
  const { run, byId, names } = await openDirectory(t);
  assert.ok(names().length);
  await run('setSession(null)');
  assert.deepEqual(names(), []);
  assert.ok(byId('peoplePanel').classList.contains('hidden'));
});

test('A confirmed block hides cards and recommendations even when refreshing the block list fails', async t => {
  let blocked = false;
  const { byId, tick, names } = await openDirectory(t, (url, options) => {
    if (!url.includes('/user_blocks')) return;
    if (options.method === 'POST') {
      blocked = JSON.parse(options.body).blocked_id === uid(6);
      return Response.json([]);
    }
    if (blocked) return Response.json({}, { status: 503 });
  });
  assert.ok(names().includes('Bravo'));
  assert.match(byId('recommendationsResults').textContent, /Bravo/);
  byId('messageRecipient').value = uid(6);
  byId('blockContact').click();
  await tick();
  assert.ok(blocked);
  assert.ok(!names().includes('Bravo'));
  assert.doesNotMatch(byId('recommendationsResults').textContent, /Bravo/);
});

function network(app, online) {
  app.run('navigator.onLine=' + online + '; window.dispatchEvent(new Event(navigator.onLine ? "online" : "offline"))');
}

test('Offline search stays local. Reconnecting refreshes the current query, without replaying writes', async t => {
  const calls = [];
  const app = await openDirectory(t, (url, opts) => { calls.push([new URL(url).pathname, opts.method]); });
  const { byId, tick, names, fixtures } = app;
  const count = fixtures.searches.length;
  calls.length = 0;
  network(app, false);
  byId('peopleSearch').value = 'bravo';
  byId('peopleSearch').dispatchEvent(new Event('input'));
  await tick(500);
  assert.deepEqual(names(), ['Bravo']);
  assert.match(byId('peopleStatus').textContent, /Offline/);
  const [message, friend] = byId('peopleResults').querySelectorAll('button');
  message.click();
  friend.click();
  await tick();
  assert.equal(fixtures.searches.length, count);
  assert.equal(app.run('publicProfiles.length'), new Set(fixtures.rows.map(row=>row.id)).size);
  assert.ok(!calls.some(([path]) => /profiles|friendships|nearby_members/.test(path)));
  network(app, true);
  await tick();
  await tick(500);
  assert.equal(fixtures.searches.length, count + 1);
  assert.equal(fixtures.searches.at(-1).query_text, 'bravo');
  assert.ok(!calls.some(([path, method]) => /friendships|direct_messages|profile_photo_likes/.test(path) && method === 'POST'));
});

test('Switching accounts while offline discards the old query and cached profiles before reconnect', async t => {
  const app = await openDirectory(t);
  const { byId, run, tick, names, fixtures } = app;
  const count = fixtures.searches.length;
  network(app, false);
  byId('peopleSearch').value = 'Bravo';
  byId('peopleSearch').dispatchEvent(new Event('input'));
  await run('setSession(null)');
  assert.deepEqual(names(), []);
  assert.equal(run('publicProfiles.length'), 0);
  await run('setSession(fixtures.session(2))');
  network(app, true);
  await tick();
  await tick(500);
  assert.equal(fixtures.searches.length, count);
  assert.equal(byId('peopleSearch').value, '');
  assert.deepEqual(names(), []);
});

test('Offline hides stale Free counts and reconnect refreshes the open panel, including Premium', async t => {
  let quota = { premium: false, contacts_used: 5, likes_used: 2 };
  let requests = 0;
  const app = await createApp(t, url => {
    if (url.endsWith('my_daily_quotas')) { ++requests; return Response.json(quota); }
  });
  const { run, byId, tick } = app;
  await run('setSession(fixtures.session(1))');
  byId('quotaDetails').open = true;
  await run('refreshDailyQuotas()');
  assert.match(byId('quotaSummary').textContent, /0 von 5.*3 von 5.*24 Stunden/);
  network(app, false);
  await run('refreshDailyQuotas()');
  assert.match(byId('quotaSummary').textContent, /Offline/);
  assert.equal(requests, 1);
  quota = { premium: true };
  network(app, true);
  await tick();
  assert.equal(requests, 2);
  assert.match(byId('quotaSummary').textContent, /Premium/);
});

test('The composer reads its own quota without opening settings and clears unavailable or stale counts', async t => {
  let reads = 0;
  let quota = { premium: false, contacts_used: 3, likes_used: 4 };
  const app = await openDirectory(t, url => {
    if (url.endsWith('my_daily_quotas')) { ++reads; return Response.json(quota); }
  });
  const { run, byId, tick } = app;
  assert.equal(reads, 0);
  await run("currentLanguage='sk'; openMessagePanel()");
  await tick();
  const counter = byId('contactQuota');
  assert.equal(reads, 1);
  assert.match(counter.textContent, /Nové kontakty.*2 z 5/);
  network(app, false);
  assert.match(counter.textContent, /Bez internetu/);
  quota = { premium: false, contacts_used: -1, likes_used: 4 };
  network(app, true);
  await tick();
  assert.match(counter.textContent, /nepodarilo načítať/);
  quota = { premium: true };
  await run('refreshVisibleQuotas()');
  assert.match(counter.textContent, /Premium/);
  await run('setSession(fixtures.session(2))');
  assert.equal(counter.textContent, '');
});

test('Daily limits, refresh controls and refusals follow all supported languages', async t => {
  const {run,byId} = await createApp(t, url => url.endsWith('my_daily_quotas') ? usedUp() : undefined);
  await run('setSession(fixtures.session(1))');
  const languages = Array.from(run('supportedLanguages'));
  assert.deepEqual(Object.keys(run('dailyQuotaNotices')),languages);
  const keys = Object.keys(run('dailyQuotaNotices.en'));
  for (const language of languages) {
    run('currentLanguage='+JSON.stringify(language));
    const labels = run('dailyQuotaNotices[currentLanguage]');
    assert.deepEqual(Object.keys(labels),keys);
    for (const key of keys) {
      assert.ok(labels[key].trim(),language+' missing '+key);
      assert.equal(run('memberNotice('+JSON.stringify(key)+')'),labels[key]);
    }
    for (const key of ['contactsLeft','likesLeft']) {
      assert.equal(labels[key].split('{n}').length,2);
      assert.match(labels[key],/5/);
    }
    for (const key of ['contacts','likes','rollingQuota']) assert.match(labels[key],/24/);
    const pending = run('refreshDailyQuotas()');
    assert.equal(byId('quotaRefresh').textContent,labels.quotaBusy);
    assert.equal(byId('quotaSummary').textContent,labels.quotaLoading);
    await pending;
    assert.equal(byId('quotaRefresh').textContent,labels.quotaRefresh);
    assert.ok(byId('contactQuota').textContent.includes(labels.contactsLeft.replace('{n}',0)));
    assert.ok(byId('contactQuota').textContent.includes(labels.existingChats));
    assert.ok(byId('quotaSummary').textContent.includes(labels.likesLeft.replace('{n}',0)));
    assert.ok(byId('quotaSummary').textContent.includes(labels.rollingQuota));
    assert.equal(run('quotaRejection(Error("Free: daily new contact limit reached"))'),labels.contacts);
    assert.equal(run('quotaRejection(Error("Free: daily photo like limit reached"))'),labels.likes);
  }
});

test('A stalled daily limit lookup releases refresh, hides stale slots and ignores a late reply', async t => {
  const delayed = Promise.withResolvers();
  let reads = 0, signal;
  const {run,byId,tick} = await createApp(t, (url,options) => {
    if (!url.endsWith('my_daily_quotas')) return;
    ++reads;
    if (reads === 2) { signal = options.signal; return delayed.promise; }
    return Response.json({premium:false,contacts_used:reads===1 ? 2 : 5,likes_used:3});
  });
  await run('setSession(fixtures.session(1))');
  await run('refreshDailyQuotas()');
  const count = byId('contactQuota'), button = byId('quotaRefresh');
  assert.match(count.textContent,/3 von 5/);
  const pending = run('refreshDailyQuotas()');
  assert.equal(button.disabled,true);
  assert.doesNotMatch(count.textContent,/3 von 5/);
  await tick(15001);
  assert.equal(button.disabled,false);
  assert.equal(signal.aborted,true);
  assert.equal(count.textContent,run('memberNotice("unavailableQuota")'));
  await pending;
  await button.onclick();
  assert.equal(reads,3);
  assert.match(count.textContent,/0 von 5.*Bestehende Chats/);
  delayed.resolve(Response.json({premium:true}));
  await tick();
  assert.match(count.textContent,/0 von 5/);
});

test('A superseded limit read cannot unlock the next one or survive logout', async t => {
  const requests = [];
  const {run,byId,tick} = await createApp(t, (url,opts) => {
    if (!url.endsWith('my_daily_quotas')) return;
    const request = {...Promise.withResolvers(),signal:opts.signal};
    requests.push(request);
    return request.promise;
  });
  await run('setSession(fixtures.session(1))');
  const first = run('refreshDailyQuotas()');
  const second = run('refreshDailyQuotas()');
  assert.equal(requests[0].signal.aborted,true);
  await first;
  assert.equal(byId('quotaRefresh').disabled,true);
  assert.equal(requests[1].signal.aborted,false);
  await run('setSession(null)');
  assert.equal(requests[1].signal.aborted,true);
  await second;
  await run('setSession(fixtures.session(2))');
  for (const request of requests) request.resolve(Response.json({premium:true}));
  await tick();
  assert.equal(byId('quotaSummary').textContent,'');
  assert.equal(byId('contactQuota').textContent,'');
  assert.equal(byId('quotaRefresh').disabled,false);
});

test('Slow quota responses from the previous session cannot restore an old balance', async t => {
  const delayed = Promise.withResolvers();
  const { run, byId } = await createApp(t, url => url.endsWith('my_daily_quotas') ? delayed.promise : undefined);
  await run('setSession(fixtures.session(1))');
  const pending = run('refreshDailyQuotas()');
  await run('setSession(null)');
  await run('setSession(fixtures.session(1,2))');
  delayed.resolve(Response.json({ premium: true }));
  await pending;
  assert.equal(byId('quotaSummary').textContent, '');
  assert.equal(byId('contactQuota').textContent, '');
  assert.equal(byId('quotaRefresh').disabled, false);
});

const quotaError = kind => Response.json({ code: 'P0001', message: 'Free: daily ' + kind + ' limit reached' }, { status: 400 });
const usedUp = () => Response.json({ premium: false, contacts_used: 5, likes_used: 5 });
function submitMessage(app, target, body) {
  app.byId('messageRecipient').value = uid(target);
  app.byId('messageBody').value = body;
  app.byId('messageForm').dispatchEvent(new Event('submit', { cancelable: true }));
}

test('Free contact rejection keeps the draft and refreshes the count. An existing chat can still send', async t => {
  const sent = [];
  const app = await openDirectory(t, (url, opts) => {
    if (url.endsWith('my_daily_quotas')) return usedUp();
    if (url.endsWith('/direct_messages') && opts.method === 'POST') {
      const row = JSON.parse(opts.body);
      sent.push(row);
      return row.recipient_id === uid(6) ? quotaError('new contact') : Response.json([]);
    }
  });
  const { byId, tick } = app;
  network(app, false);
  submitMessage(app, 6, 'saved draft');
  network(app, true);
  await tick();
  assert.equal(sent.length, 0);
  assert.equal(byId('messageBody').value, 'saved draft');
  submitMessage(app, 6, 'saved draft');
  await tick();
  assert.match(byId('messageStatus').textContent, /5 neue Kontakte.*24 Stunden/);
  assert.equal(byId('messageBody').value, 'saved draft');
  assert.match(byId('quotaSummary').textContent, /0 von 5/);
  assert.match(byId('contactQuota').textContent, /0 von 5.*Bestehende Chats.*24 Stunden/);
  submitMessage(app, 4, 'existing chat');
  await tick();
  assert.equal(sent.length, 2);
  assert.equal(byId('messageBody').value, '');
});

for (const photo of [false, true]) {
  test('A first contact refusal releases the ' + (photo ? 'photo' : 'text') + ' composer without a receipt lookup', async t => {
    let writes = 0, receipts = 0;
    const app = await openDirectory(t, (url, opts) => {
      if (url.endsWith('my_daily_quotas')) return usedUp();
      if (url.includes('/direct_messages?id=eq.')) {
        ++receipts;
        return new Promise(() => {}); // A redundant receipt check would lock the composer for 15 s.
      }
      if (opts.method === 'POST' && url.endsWith(photo ? '/send_chat_photo' : '/direct_messages')) {
        ++writes;
        return quotaError('new contact');
      }
    });
    const { run, byId, tick } = app;
    if (photo) run('chatPhoto={user:fixtures.uid(1),target:fixtures.uid(6),jpeg:"synthetic",version:42}');
    submitMessage(app, 6, 'saved draft');
    await tick();
    assert.equal(writes, 1);
    assert.equal(receipts, 0);
    assert.equal(run('messageSendPending'), null);
    assert.equal(run('pendingMessageIds.size'), 0);
    assert.equal(byId('messageBody').value, 'saved draft');
    if (photo) assert.equal(run('chatPhoto?.version'), 42);
    assert.equal(byId('messageStatus').textContent, run('memberNotice("contacts")'));
    assert.match(byId('contactQuota').textContent, /0 von 5/);
  });
}

test('A contact refusal on a retry still checks the original uncertain delivery', async t => {
  const writes = [];
  let receipts = 0;
  const app = await openDirectory(t, (url, opts) => {
    if (url.endsWith('/direct_messages') && opts.method === 'POST') {
      writes.push(JSON.parse(opts.body));
      if (writes.length === 1) throw Error('Offline');
      return quotaError('new contact');
    }
    if (url.includes('/direct_messages?id=eq.' + writes[0]?.id)) {
      return Response.json(++receipts === 1 ? [] : [writes[0]]);
    }
  });
  submitMessage(app, 6, 'Hello');
  await app.tick();
  assert.equal(app.run('pendingMessageIds.size'), 1);
  submitMessage(app, 6, 'Hello');
  await app.tick();
  assert.equal(writes.length, 2);
  assert.equal(writes[1].id, writes[0].id);
  assert.equal(receipts, 2);
  assert.equal(app.byId('messageBody').value, '');
  assert.equal(app.run('pendingMessageIds.size'), 0);
});

test('A lost send response is reconciled by ID and body without submitting a duplicate message', async t => {
  let writes = 0, message;
  const app = await openDirectory(t, (url, options) => {
    if (url.endsWith('/direct_messages') && options.method === 'POST') {
      ++writes;
      message = JSON.parse(options.body);
      throw new Error('Offline');
    }
    if (message && url.includes('/direct_messages?id=eq.' + message.id)) return Response.json([message]);
  });
  submitMessage(app, 6, 'Hello');
  await app.tick();
  assert.equal(app.byId('messageBody').value, '');
  assert.equal(writes, 1);
  assert.equal(app.run('pendingMessageIds.size'), 0);
});

async function likeApp(t, handler) {
  const app = await createApp(t, (url, options) => {
    if (url.endsWith('my_daily_quotas')) return usedUp();
    if (url.includes('/profile_photo_likes')) return handler(options.method || 'GET',url,options);
  });
  await app.run('setSession(fixtures.session(1))');
  app.run(`
    const dialog = document.createElement('dialog');
    dialog.open = true;fixtures.likeDialog=dialog;
    attachPhotoLike(dialog, {before(like, note){fixtures.like=like;fixtures.note=note;}}, {id:fixtures.uid(6),avatar_path:'demo.jpg'});
  `);
  await app.tick();
  return app;
}

test('No photo write offline. A lost response is checked by reading the pair, without replaying the like', async t => {
  const methods = [];
  let liked = false;
  const app = await likeApp(t, method => {
    methods.push(method);
    if (method === 'POST') { liked = true; throw Error('Offline'); }
    if (method === 'DELETE') { liked = false; return Response.json([]); }
    return Response.json(liked ? [{ user_id:uid(1),profile_id:uid(6) }] : []);
  });
  const { like } = app.fixtures;
  network(app, false);
  like.click();
  assert.deepEqual(methods, ['GET']);
  network(app, true);
  await app.tick();
  assert.deepEqual(methods, ['GET', 'GET']);
  like.click();
  like.click();
  await app.tick();
  assert.deepEqual(methods, ['GET', 'GET', 'POST', 'GET']);
  assert.equal(like['aria-pressed'], 'true');
  like.click();
  await app.tick();
  assert.equal(methods.at(-1), 'DELETE');
  assert.equal(like['aria-pressed'], 'false');
  assert.match(app.byId('quotaSummary').textContent, /Foto-Likes: 0 von 5/);
});

test('Photo-like reads reject foreign and duplicate rows, time out and ignore late data',async t=>{
  let mode='foreign',late,signal,writes=0;
  const app=await likeApp(t,(method,url,options)=>{
    if(method!=='GET'){++writes;return Response.json([]);}
    const query=new URL(url).searchParams;
    assert.equal(query.get('select'),'user_id,profile_id');
    assert.equal(query.get('limit'),'2');
    assert.equal(options.cache,'no-store');assert.equal(options.redirect,'error');
    const row={user_id:uid(1),profile_id:uid(6)};
    if(mode==='foreign')return Response.json([{...row,user_id:uid(2)}]);
    if(mode==='duplicate')return Response.json([row,row]);
    if(mode==='stall'){signal=options.signal;return new Promise(resolve=>late=()=>resolve(Response.json([row])));}
    return Response.json([]);
  });
  const {like}=app.fixtures;
  assert.equal(like['aria-pressed'],undefined);
  mode='duplicate';like.click();await app.tick();
  assert.equal(like['aria-pressed'],undefined);
  mode='stall';like.click();await app.tick();
  assert.equal(like.disabled,true);await app.tick(15001);
  assert.equal(signal.aborted,true);assert.equal(like.disabled,false);
  mode='empty';like.click();await app.tick();
  assert.equal(like['aria-pressed'],'false');late();await app.tick();
  assert.equal(like['aria-pressed'],'false');assert.equal(writes,0);
  app.run("fixtures.likeDialog.open=false;fixtures.likeDialog.dispatchEvent(new Event('close'))");
  like.click();await app.tick();assert.equal(writes,0);
});

test('The sixth like is rejected without changing its state. Reconnect does not repeat the write', async t => {
  let writes = 0;
  const app = await likeApp(t, method => {
    if (method === 'POST') { ++writes; return quotaError('photo like'); }
    return Response.json([]);
  });
  const { like, note } = app.fixtures;
  like.click();
  await app.tick();
  assert.match(note.textContent, /5 Foto-Likes.*24 Stunden/);
  assert.equal(like['aria-pressed'], 'false');
  assert.match(app.byId('quotaSummary').textContent, /Foto-Likes: 0 von 5/);
  network(app, false);
  network(app, true);
  await app.tick();
  assert.equal(writes, 1);
});

test('A slow entitlement refresh on reopen preserves the active Premium city filter', async t => {
  const expiry = new Date(Date.now() + 3600000).toISOString();
  const premium = () => Response.json([{ user_id:uid(1),valid_until: expiry }]);
  let delayed;
  const { byId, fixtures, tick, names } = await openDirectory(t, (url, opts) => {
    if (url.includes('/premium_entitlements?')) return delayed?.promise ?? premium();
    if (url.endsWith('search_members_advanced') && JSON.parse(opts.body).premium_city === 'Rome') {
      return Response.json([{...profile(10, 'Roma'), city:'Rome'}]);
    }
  });
  assert.equal(byId('premiumCity').disabled, false);
  byId('premiumCity').value = 'Rome';
  byId('premiumCity').dispatchEvent(new Event('input'));
  await tick(400);
  assert.deepEqual(names(), ['Roma']);
  byId('peopleClose').click();
  delayed = Promise.withResolvers();
  byId('peopleOpen').click();
  await tick(400);
  assert.equal(fixtures.searches.at(-1).premium_city, 'Rome');
  assert.deepEqual(names(), ['Roma']);
  delayed.resolve(premium());
  await tick();
  await tick(400);
  assert.deepEqual(names(), ['Roma']);
});

test('Switching from Premium to Free clears rich filters and the restricted radius', async t => {
  const app = await openDirectory(t, url => {
    if (url.includes('/premium_entitlements?')) return Response.json([{ user_id:new URL(url).searchParams.get('user_id')?.slice(3),valid_until:'2099-01-01T00:00:00Z' }]);
  });
  const { run, byId } = app;
  byId('premiumShared').checked = true;
  byId('nearbyRadius').value = '10';
  await run('setSession(fixtures.session(2))');
  assert.equal(byId('premiumShared').checked, false);
  assert.equal(byId('premiumCity').disabled, true);
  assert.equal(byId('nearbyRadius').value, '25');
  assert.equal(byId('nearbyRadius').options.find(option => option.value === '10').disabled, true);
  assert.equal(run('memberSearchFilters().premium_shared'), false);
});

test('Paging counts raw results and filters invalid names before deduplication', async t => {
  const app = await openDirectory(t, (url, options) => {
    if (!url.endsWith('search_members_advanced')) return;
    if (JSON.parse(options.body).page_offset === 0) {
      return Response.json([...Array(29).fill(profile(8, ' ')), profile(9, 'First')]);
    }
    return Response.json([profile(8, 'Second'), profile(9, 'Duplicate')]);
  });
  assert.deepEqual(app.names(), ['First']);
  await app.run('runMemberSearch(true)');
  assert.equal(app.fixtures.searches.at(-1).page_offset, 30);
  assert.deepEqual(app.names(), ['First', 'Second']);
});

test('Malformed member RPC pages do not publish partial profiles or advance an existing offset', async t => {
  let response = null;
  const app = await openDirectory(t, (url, options) => {
    if (!url.endsWith('search_members_advanced')) return;
    if (response !== null) return Response.json(response);
    return Response.json(Array.from({length:30},(_,i)=>profile(100+i,'Peer '+i)));
  });
  const first = app.names();
  assert.equal(first.length,30);
  assert.equal(app.run('memberSearchResult.offset'),30);
  for(const malformed of [
    {...profile(150,'Bad identifier'),id:'not-a-uuid'},
    {...profile(150,'Bad interests'),interests:['History',42]},
    {...profile(150,'Bad city'),city:{name:'Berlin'}},
    {...profile(150,'Bad avatar'),avatar_path:[]},
    {...profile(150,'Bad count'),shared_count:-1}
  ]){
    response=[profile(149,'Do not publish'),malformed];
    await app.run('runMemberSearch(true)');
    assert.deepEqual(app.names(),first);
    assert.equal(app.run('memberSearchResult.offset'),30);
    assert.equal(app.run('memberSearchRetry'),true);
  }
  response=[profile(149,'Valid recovery')];
  await app.run('runMemberSearch(true)');
  assert.equal(app.fixtures.searches.at(-1).page_offset,30);
  assert.equal(app.run('memberSearchResult.offset'),31);
  assert.ok(app.names().includes('Valid recovery'));
  assert.equal(app.run('memberSearchRetry'),false);
  response=[{...profile(150,'Bad bio'),bio:[]},profile(151,'Do not publish')];
  await app.run('runMemberSearch()');
  assert.equal(app.run('memberSearchResult'),null);
  assert.ok(!app.names().includes('Do not publish'));
  assert.equal(app.run('memberSearchRetry'),true);
});

test('Friendship snapshot reads beyond the first REST page and scopes every request to the account', async t => {
  const full=Array.from({length:200},(_,i)=>({id:uid(1000+i),requester_id:uid(1),recipient_id:uid(2000+i),status:'pending'}));
  const tail={id:uid(1200),requester_id:uid(6),recipient_id:uid(1),status:'accepted'};
  let paths=[];
  const {run}=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    const query=new URL(url).searchParams;
    paths.push(query);
    assert.equal(query.get('or'),'('+'requester_id.eq.'+uid(1)+',recipient_id.eq.'+uid(1)+')');
    assert.equal(query.get('order'),'id.asc');
    assert.equal(query.get('limit'),'200');
    return friendshipPage(url,query.has('id')?[tail]:full);
  });
  assert.equal(run('friendships.length'),201);
  assert.equal(run('relation(fixtures.profile(6,"Bravo")).status'),'accepted');
  assert.ok(paths.some(p=>p.get('id')==='gt.'+uid(1199)));
});

test('A malformed or foreign friendship page never replaces the last valid account snapshot', async t => {
  const known={id:uid(88),requester_id:uid(6),recipient_id:uid(1),status:'pending'};
  const full=Array.from({length:200},(_,i)=>({id:uid(1000+i),requester_id:uid(1),recipient_id:uid(2000+i),status:'pending'}));
  let next=null;
  const {run,byId}=await openDirectory(t,url=>{
    if(!url.includes('/friendships'))return;
    if(!next)return friendshipPage(url,[known]);
    return Response.json(new URL(url).searchParams.has('id')?next:full);
  });
  for(const bad of [
    [{id:uid(1200),requester_id:uid(9),recipient_id:uid(10),status:'accepted'}],
    [{id:uid(1200),requester_id:uid(1),recipient_id:uid(2000),status:'accepted'}],
    [full[0]],
    [{...known,id:uid(1200),status:'unexpected'}],
    [{...known,id:[uid(1200)]}],
    [{...known,id:uid(1200),requester_id:[uid(6)]}]
  ]){
    next=bad;
    assert.equal(await run('loadFriendships()'),false);
    assert.equal(run('friendships.length'),1);
    assert.equal(run('friendships[0].id'),known.id);
    assert.match(byId('friendStatus').textContent,/Freundschaftsstatus nicht bestätigt/);
  }
});

test('Friendship pages share one deadline and late second pages cannot publish after timeout', async t => {
  const first=Promise.withResolvers(),second=Promise.withResolvers();
  const known={id:uid(88),requester_id:uid(6),recipient_id:uid(1),status:'pending'};
  const full=Array.from({length:200},(_,i)=>({id:uid(1000+i),requester_id:uid(1),recipient_id:uid(2000+i),status:'pending'}));
  let delayed=false,secondSignal;
  const {run,tick}=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(!delayed)return friendshipPage(url,[known]);
    if(new URL(url).searchParams.has('id')){secondSignal=opts.signal;return second.promise;}
    return first.promise;
  });
  delayed=true;
  const pending=run('loadFriendships()');
  await tick(10000);first.resolve(Response.json(full));await tick();
  assert.ok(secondSignal);
  await tick(5000);assert.equal(await pending,false);
  assert.equal(secondSignal.aborted,true);
  second.resolve(Response.json([]));await tick();
  assert.equal(run('friendships.length'),1);
  assert.equal(run('friendships[0].id'),known.id);
});


test('Friendship snapshot does not mistake a server-capped short page for the end', async t => {
  const rows=[
    {id:uid(1000),requester_id:uid(1),recipient_id:uid(2000),status:'pending'},
    {id:uid(1001),requester_id:uid(6),recipient_id:uid(1),status:'accepted'},
    {id:uid(1002),requester_id:uid(7),recipient_id:uid(1),status:'pending'}
  ];
  const paths=[];
  const {run}=await openDirectory(t,url=>{
    if(!url.includes('/friendships'))return;
    const cursor=new URL(url).searchParams.get('id');
    paths.push(cursor);
    return Response.json(rows.filter(row=>!cursor||row.id>cursor.slice(3)).slice(0,1));
  });
  assert.equal(run('friendships.length'),3);
  assert.equal(run('relation(fixtures.profile(6,"Bravo")).status'),'accepted');
  assert.ok(paths.some(cursor=>cursor==='gt.'+uid(1002)), 'Empty terminal keyset page requested');
});


test('Failed initial friendship snapshot prevents a blind request; explicit retry reads before writing', async t => {
  let unavailable=true,writes=0,reads=0,rows=[];
  const {run,byId}=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='POST'){
      writes++;
      rows=[{id:uid(88),requester_id:uid(1),recipient_id:uid(6),status:'pending'}];
      return new Response(null,{status:201});
    }
    reads++;
    if(unavailable)return Response.json({message:'fixture snapshot unavailable'},{status:503});
    return friendshipPage(url,rows);
  });
  const click=()=>run('friendControls(fixtures.profile(6,"Bravo")).children[0].onclick()');
  assert.equal(run('friendshipSnapshotVerified'),false);
  const before=reads;
  await click();
  assert.ok(reads>before);
  assert.equal(writes,0);
  assert.match(byId('friendStatus').textContent,/fixture snapshot unavailable/);
  unavailable=false;
  await click();
  assert.equal(writes,1);
  assert.equal(run('friendshipSnapshotVerified'),true);
  assert.equal(run('friendships[0].status'),'pending');
});

test('After a lost friendship write and failed reconciliation a retained card must read before a second mutation', async t => {
  let unavailable=false,writes=0,rows=[];
  const {run,byId}=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='POST'){
      writes++;
      rows=[{id:uid(88),requester_id:uid(1),recipient_id:uid(6),status:'pending'}];
      unavailable=true;
      throw Error('NetworkError');
    }
    if(unavailable)return Response.json({message:'fixture snapshot unavailable'},{status:503});
    return friendshipPage(url,rows);
  });
  const old=run('friendControls(fixtures.profile(6,"Bravo")).children[0]');
  await old.onclick();
  assert.equal(writes,1);
  assert.equal(run('friendshipSnapshotVerified'),false);
  assert.equal(run('friendships.length'),0);
  await old.onclick();
  assert.equal(writes,1);
  unavailable=false;
  await old.onclick();
  assert.equal(writes,1);
  assert.equal(run('friendshipSnapshotVerified'),true);
  assert.equal(run('friendships[0].status'),'pending');
  assert.match(byId('friendStatus').textContent,/Freundschaftsstatus nicht bestätigt/);
});


test('Blocking a peer during an uncertain friendship write invalidates an intervening snapshot', async t => {
  const reply=Promise.withResolvers();
  let writes=0, reads=0, rows=[], blocked=false;
  const {run,tick}=await openDirectory(t,(url,opts)=>{
    if(url.includes('/user_blocks'))return blockPage(url,blocked?[{blocked_id:uid(6)}]:[]);
    if(!url.includes('/friendships'))return;
    if(opts.method==='POST'){
      writes++;
      return reply.promise;
    }
    reads++;
    return friendshipPage(url,rows);
  });
  const card=run('friendControls(fixtures.profile(6,"Bravo")).children[0]');
  const pending=card.onclick();
  await tick();
  assert.equal(writes,1);
  assert.equal(await run('loadFriendships()'),true);
  assert.equal(run('friendshipSnapshotVerified'),true);
  blocked=true;
  await run('loadBlocks()');
  rows=[{id:uid(88),requester_id:uid(1),recipient_id:uid(6),status:'pending'}];
  reply.resolve(new Response(null,{status:201}));
  await pending;
  assert.equal(run('friendshipSnapshotVerified'),false);
  blocked=false;
  await run('loadBlocks()');
  const before=reads;
  await card.onclick();
  assert.ok(reads>before);
  assert.equal(writes,1);
  assert.equal(run('friendships[0].id'),uid(88));
});

test('A connection gap with the directory closed requires a fresh relationship read before a retained card can write', async t => {
  let rows=[],writes=0,reads=0;
  const app=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='POST'){writes++;return new Response(null,{status:201});}
    reads++;return friendshipPage(url,rows);
  });
  const {run,byId,tick}=app;
  const card=run('friendControls(fixtures.profile(6,"Bravo")).children[0]');
  assert.equal(run('friendshipSnapshotVerified'),true);
  byId('peopleClose').click();
  network(app,false);
  assert.equal(run('friendshipSnapshotVerified'),false);
  rows=[{id:uid(88),requester_id:uid(6),recipient_id:uid(1),status:'accepted'}];
  network(app,true);await tick();
  const before=reads;
  await card.onclick();
  assert.ok(reads>before);
  assert.equal(writes,0);
  assert.equal(run('friendships[0].status'),'accepted');
});

test('A pre-disconnect friendship response cannot become authoritative after reconnect with the directory closed', async t => {
  const delayed=Promise.withResolvers();
  let hold=false;
  const app=await openDirectory(t,url=>{
    if(!url.includes('/friendships'))return;
    if(hold){hold=false;return delayed.promise;}
    return friendshipPage(url,[]);
  });
  const {run,byId,tick}=app;
  byId('peopleClose').click();
  hold=true;
  const pending=run('loadFriendships()');
  await tick();
  network(app,false);
  network(app,true);await tick();
  delayed.resolve(Response.json([{id:uid(88),requester_id:uid(6),recipient_id:uid(1),status:'pending'}]));
  assert.equal(await pending,false);
  assert.equal(run('friendshipSnapshotVerified'),false);
  assert.equal(run('friendships.length'),0);
  assert.equal(await run('loadFriendships()'),true);
});

test('A friendship request waiting for token refresh cannot cross an offline/online cycle', async t => {
  const refresh=Promise.withResolvers();
  let writes=0,rows=[];
  const app=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='POST'){writes++;return new Response(null,{status:201});}
    return friendshipPage(url,rows);
  });
  const {run,byId,tick,fixtures}=app;
  byId('peopleClose').click();
  fixtures.refresh=refresh;
  run('session.refresh_token="synthetic";session.expires_at=1;sessionRefreshPromise=fixtures.refresh.promise');
  const pending=run('friendControls(fixtures.profile(6,"Bravo")).children[0].onclick()');
  await tick();assert.equal(writes,0);
  network(app,false);
  rows=[{id:uid(88),requester_id:uid(6),recipient_id:uid(1),status:'accepted'}];
  network(app,true);await tick();
  run('session.expires_at=0;sessionRefreshPromise=null');
  refresh.resolve();await pending;await tick();
  assert.equal(writes,0);
  assert.equal(run('friendships[0].status'),'accepted');
  assert.equal(run('friendshipMutation'),null);
});

test('A stale acceptance waiting for token refresh is not sent after reconnect; a new explicit action may proceed', async t => {
  const refresh=Promise.withResolvers();
  let writes=0,status='pending';
  const app=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/friendships'))return;
    if(opts.method==='PATCH'){writes++;status='accepted';return new Response(null,{status:204});}
    return friendshipPage(url,[{id:uid(88),requester_id:uid(6),recipient_id:uid(1),status}]);
  });
  const {run,byId,tick,fixtures}=app;
  byId('peopleClose').click();
  fixtures.refresh=refresh;
  run('session.refresh_token="synthetic";session.expires_at=1;sessionRefreshPromise=fixtures.refresh.promise');
  const pending=run('friendControls(fixtures.profile(6,"Bravo")).children[0].onclick()');
  await tick();assert.equal(writes,0);
  network(app,false);network(app,true);await tick();
  run('session.expires_at=0;sessionRefreshPromise=null');
  refresh.resolve();await pending;await tick();
  assert.equal(writes,0);
  assert.equal(run('friendships[0].status'),'pending');
  assert.match(byId('friendStatus').textContent,/Freundschaftsstatus nicht bestätigt/);
  await run('friendControls(fixtures.profile(6,"Bravo")).children[0].onclick()');
  assert.equal(writes,1);
  assert.equal(run('friendships[0].status'),'accepted');
});


test('Deferred friendship intent cannot survive an observed block and unblock during token refresh', async t => {
  const refresh=Promise.withResolvers();
  let writes=0,rows=[],blocked=false;
  const app=await openDirectory(t,(url,opts)=>{
    if(url.includes('/user_blocks'))return blockPage(url,blocked?[{blocked_id:uid(6)}]:[]);
    if(!url.includes('/friendships'))return;
    if(opts.method==='POST'){
      writes++;
      rows=[{id:uid(88),requester_id:uid(1),recipient_id:uid(6),status:'pending'}];
      return new Response(null,{status:201});
    }
    return friendshipPage(url,rows);
  });
  const {run,byId,tick,fixtures}=app;
  byId('peopleClose').click();
  fixtures.refresh=refresh;
  run('session.refresh_token="synthetic";session.expires_at=1;sessionRefreshPromise=fixtures.refresh.promise');
  const pending=run('friendControls(fixtures.profile(6,"Bravo")).children[0].onclick()');
  await tick();assert.equal(writes,0);
  // Simulate a fresh token being available to independent block-list reads
  // while the first action is still waiting for its earlier refresh.
  run('session.expires_at=0;sessionRefreshPromise=null');
  blocked=true;await run('loadBlocks()');
  assert.equal(run('friendshipSnapshotVerified'),false);
  blocked=false;await run('loadBlocks()');
  refresh.resolve();await pending;await tick();
  assert.equal(writes,0);
  assert.equal(run('friendshipMutation'),null);
  await run('friendControls(fixtures.profile(6,"Bravo")).children[0].onclick()');
  assert.equal(writes,1);
  assert.equal(run('friendships[0].status'),'pending');
});

test('A friendship read started before an observed block change cannot publish afterward', async t => {
  const reply=Promise.withResolvers();
  let delayed=false,blocked=false;
  const app=await openDirectory(t,(url,opts)=>{
    if(url.includes('/user_blocks'))return blockPage(url,blocked?[{blocked_id:uid(6)}]:[]);
    if(!url.includes('/friendships'))return;
    if(delayed)return reply.promise;
    return friendshipPage(url,[]);
  });
  const {run,tick,byId}=app;
  byId('peopleClose').click();
  delayed=true;
  const pending=run('loadFriendships()');
  await tick();
  blocked=true;await run('loadBlocks()');
  blocked=false;await run('loadBlocks()');
  delayed=false;
  reply.resolve(Response.json([{id:uid(88),requester_id:uid(1),recipient_id:uid(6),status:'pending'}]));
  assert.equal(await pending,false);
  assert.equal(run('friendshipSnapshotVerified'),false);
  assert.equal(run('friendships.length'),0);
  assert.equal(await run('loadFriendships()'),true);
});

test('A block request awaiting token refresh cannot be sent across a connection gap', async t => {
  const refresh=Promise.withResolvers();
  let writes=0,blocked=false;
  const app=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/user_blocks'))return;
    if(opts.method==='POST'){writes++;blocked=true;return new Response(null,{status:201});}
    return blockPage(url,blocked?[{blocked_id:uid(6)}]:[]);
  });
  const {run,byId,tick,fixtures}=app;
  byId('peopleClose').click();
  byId('messageRecipient').value=uid(6);
  fixtures.refresh=refresh;
  run('session.refresh_token="synthetic";session.expires_at=1;sessionRefreshPromise=fixtures.refresh.promise');
  byId('blockContact').click();await tick();
  assert.equal(writes,0);
  assert.equal(byId('blockContact').disabled,true);
  network(app,false);network(app,true);await tick();
  run('session.expires_at=0;sessionRefreshPromise=null');
  refresh.resolve();await tick();
  assert.equal(writes,0);
  assert.equal(byId('blockContact').disabled,false);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),false);
  byId('blockContact').click();await tick();
  assert.equal(writes,1);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
});

test('Deferred unblock cannot survive an observed unblock and reblock during token refresh', async t => {
  const refresh=Promise.withResolvers();
  let writes=0,blocked=true;
  const app=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/user_blocks'))return;
    if(opts.method==='DELETE'){writes++;blocked=false;return new Response(null,{status:204});}
    return blockPage(url,blocked?[{blocked_id:uid(6)}]:[]);
  });
  const {run,byId,tick,fixtures}=app;
  byId('peopleClose').click();
  byId('messageRecipient').value=uid(6);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  fixtures.refresh=refresh;
  run('session.refresh_token="synthetic";session.expires_at=1;sessionRefreshPromise=fixtures.refresh.promise');
  byId('blockContact').click();await tick();
  assert.equal(writes,0);
  run('session.expires_at=0;sessionRefreshPromise=null');
  blocked=false;await run('loadBlocks()');
  blocked=true;await run('loadBlocks()');
  refresh.resolve();await tick();
  assert.equal(writes,0);
  assert.equal(byId('blockContact').disabled,false);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  byId('blockContact').click();await tick();
  assert.equal(writes,1);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),false);
});

test('A block list read begun before disconnect cannot remove a known block after reconnect', async t => {
  const delayed=Promise.withResolvers();
  let hold=false;
  const app=await openDirectory(t,url=>{
    if(!url.includes('/user_blocks'))return;
    if(hold){hold=false;return delayed.promise;}
    return blockPage(url,[{blocked_id:uid(6)}]);
  });
  const {run,byId,tick}=app;
  byId('peopleClose').click();
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  hold=true;
  const read=run('loadBlocks()');
  await tick();
  network(app,false);network(app,true);await tick();
  delayed.resolve(Response.json([]));await read;
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  await run('loadBlocks()');
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
});


test('Delayed successful unblock cannot remove a newer observed block if reconciliation fails', async t => {
  const reply=Promise.withResolvers();
  let writes=0,blocked=true,failRead=false;
  const app=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/user_blocks'))return;
    if(opts.method==='DELETE'){writes++;blocked=false;return reply.promise;}
    if(failRead)return Response.json({}, {status:503});
    return blockPage(url,blocked?[{blocked_id:uid(6)}]:[]);
  });
  const {run,byId,tick}=app;
  byId('peopleClose').click();
  byId('messageRecipient').value=uid(6);
  byId('blockContact').click();await tick();
  assert.equal(writes,1);
  await run('loadBlocks()');
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),false);
  blocked=true;await run('loadBlocks()');
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  failRead=true;
  reply.resolve(new Response(null,{status:204}));await tick();
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  assert.equal(byId('blockContact').disabled,false);
  assert.equal(writes,1);
});

test('Lost block response reconciles by reading, not retrying the write', async t => {
  let writes=0,blocked=false;
  const app=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/user_blocks'))return;
    if(opts.method==='POST'){writes++;blocked=true;throw Error('response lost');}
    return blockPage(url,blocked?[{blocked_id:uid(6)}]:[]);
  });
  const {run,byId,tick}=app;
  byId('messageRecipient').value=uid(6);
  byId('blockContact').click();await tick();
  assert.equal(writes,1);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  assert.equal(byId('blockContact').disabled,false);
});

test('Reconciliation deadline releases the block control without discarding the confirmed block', async t => {
  let writes=0,blocked=false;
  const app=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/user_blocks'))return;
    if(opts.method==='POST'){writes++;blocked=true;return new Response(null,{status:201});}
    if(blocked)return new Promise(()=>{});
    return Response.json([]);
  });
  const {run,byId,tick}=app;
  byId('messageRecipient').value=uid(6);
  byId('blockContact').click();await tick();
  assert.equal(writes,1);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  assert.equal(byId('blockContact').disabled,true);
  await tick(15001);
  assert.equal(byId('blockContact').disabled,false);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  assert.equal(writes,1);
});


test('Block list traverses server-capped pages and hides a peer beyond the first page', async t => {
  const rows=[{blocked_id:uid(5)},{blocked_id:uid(6)}], cursors=[];
  const {run,names}=await openDirectory(t,url=>{
    if(!url.includes('/user_blocks'))return;
    const params=new URL(url).searchParams,cursor=params.get('blocked_id');
    assert.equal(params.get('blocker_id'),'eq.'+uid(1));
    assert.equal(params.get('order'),'blocked_id.asc');
    cursors.push(cursor);
    return Response.json(rows.filter(row=>!cursor||row.blocked_id>cursor.slice(3)).slice(0,1));
  });
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  assert.ok(!names().includes('Bravo'));
  assert.ok(cursors.includes('gt.'+uid(6)));
});

test('Failed later block page preserves the whole last known block list', async t => {
  let failed=false;
  const {run,byId}=await openDirectory(t,url=>{
    if(!url.includes('/user_blocks'))return;
    const cursor=new URL(url).searchParams.get('blocked_id');
    if(failed)return cursor?Response.json({}, {status:503}):Response.json([{blocked_id:uid(5)}]);
    return blockPage(url,[{blocked_id:uid(5)},{blocked_id:uid(6)}]);
  });
  byId('peopleClose').click();
  failed=true;await run('loadBlocks()');
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  assert.equal(run('blockedIds.length'),2);
});

test('Repeated block cursor rejects malformed traversal without publishing partial state', async t => {
  let malformed=false;
  const {run,byId}=await openDirectory(t,url=>{
    if(!url.includes('/user_blocks'))return;
    if(malformed)return Response.json([{blocked_id:uid(5)}]);
    return blockPage(url,[{blocked_id:uid(6)}]);
  });
  byId('peopleClose').click();
  malformed=true;await run('loadBlocks()');
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  assert.equal(run('blockedIds.includes(fixtures.uid(5))'),false);
});

test('Block pagination shares one deadline and does not publish an incomplete list', async t => {
  const first=Promise.withResolvers(),second=Promise.withResolvers();
  let delayed=false,secondSignal;
  const {run,byId,tick}=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/user_blocks'))return;
    if(!delayed)return blockPage(url,[{blocked_id:uid(6)}]);
    if(new URL(url).searchParams.has('blocked_id')){secondSignal=opts.signal;return second.promise;}
    return first.promise;
  });
  byId('peopleClose').click();
  delayed=true;
  const pending=run('loadBlocks()');
  await tick(10000);first.resolve(Response.json([{blocked_id:uid(5)}]));await tick();
  assert.ok(secondSignal);
  await tick(5000);await pending;
  assert.equal(secondSignal.aborted,true);
  second.resolve(Response.json([]));await tick();
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  assert.equal(run('blockedIds.includes(fixtures.uid(5))'),false);
});


test('Unknown initial block list cannot reverse a displayed block intent on discovery', async t => {
  let available=false,blocked=true,writes=[];
  const app=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/user_blocks'))return;
    if(opts.method==='POST'||opts.method==='DELETE'){
      writes.push(opts.method);blocked=opts.method==='POST';return new Response(null,{status:204});
    }
    if(!available)return Response.json({}, {status:503});
    return blockPage(url,blocked?[{blocked_id:uid(6)}]:[]);
  });
  const {run,byId,tick}=app;
  byId('peopleClose').click();
  byId('messageRecipient').value=uid(6);
  assert.equal(run('blocksSnapshotKnown'),false);
  byId('blockContact').click();await tick();
  assert.deepEqual(writes,[]);
  assert.equal(run('blocksSnapshotKnown'),false);
  assert.equal(byId('blockContact').disabled,false);
  available=true;
  byId('blockContact').click();await tick();
  assert.deepEqual(writes,[]);
  assert.equal(run('blocksSnapshotKnown'),true);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  assert.match(byId('blockContact').textContent,/freigeben/);
  byId('blockContact').click();await tick();
  assert.deepEqual(writes,['DELETE']);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),false);
});

test('Friendship intent requires a complete initial block snapshot, and never writes through a discovered block', async t => {
  let available=false,writes=0,blocked=true,rows=[];
  const app=await openDirectory(t,(url,opts)=>{
    if(url.includes('/user_blocks')){
      if(!available)return Response.json({}, {status:503});
      return blockPage(url,blocked?[{blocked_id:uid(6)}]:[]);
    }
    if(!url.includes('/friendships'))return;
    if(opts.method==='POST'){writes++;rows=[{id:uid(88),requester_id:uid(1),recipient_id:uid(6),status:'pending'}];return new Response(null,{status:201});}
    return friendshipPage(url,rows);
  });
  const {run,byId}=app;
  byId('peopleClose').click();
  const old=run('friendControls(fixtures.profile(6,"Bravo")).children[0]');
  assert.equal(run('blocksSnapshotKnown'),false);
  await old.onclick();
  assert.equal(writes,0);
  available=true;
  await old.onclick();
  assert.equal(writes,0);
  assert.equal(run('blocksSnapshotKnown'),true);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  blocked=false;
  await run('loadBlocks()');
  await run('friendControls(fixtures.profile(6,"Bravo")).children[0].onclick()');
  assert.equal(writes,1);
});


test('Initial discovery of an unrelated block permits the intended friendship write', async t => {
  let available=false,writes=0,rows=[];
  const app=await openDirectory(t,(url,opts)=>{
    if(url.includes('/user_blocks'))return available?blockPage(url,[{blocked_id:uid(5)}]):Response.json({}, {status:503});
    if(!url.includes('/friendships'))return;
    if(opts.method==='POST'){writes++;rows=[{id:uid(88),requester_id:uid(1),recipient_id:uid(6),status:'pending'}];return new Response(null,{status:201});}
    return friendshipPage(url,rows);
  });
  const {run,byId}=app;
  byId('peopleClose').click();
  assert.equal(run('blocksSnapshotKnown'),false);
  available=true;
  await run('friendControls(fixtures.profile(6,"Bravo")).children[0].onclick()');
  assert.equal(writes,1);
  assert.equal(run('blocksSnapshotKnown'),true);
  assert.equal(run('blockedIds.includes(fixtures.uid(5))'),true);
  assert.equal(run('friendships[0].status'),'pending');
});


test('A closed directory requires fresh block authority after reconnect before friendship mutation', async t => {
  let blocked=false,writes=0,reads=0;
  const app=await openDirectory(t,(url,opts)=>{
    if(url.includes('/user_blocks')){reads++;return blockPage(url,blocked?[{blocked_id:uid(6)}]:[]);}
    if(!url.includes('/friendships'))return;
    if(opts.method==='POST'){writes++;return new Response(null,{status:201});}
    return friendshipPage(url,[]);
  });
  const {run,byId,tick}=app;
  byId('peopleClose').click();
  assert.equal(run('blocksSnapshotKnown'),true);
  const old=run('friendControls(fixtures.profile(6,"Bravo")).children[0]');
  network(app,false);
  blocked=true;
  network(app,true);await tick();
  const before=reads;
  await old.onclick();
  assert.ok(reads>before);
  assert.equal(writes,0);
  assert.equal(run('blocksSnapshotKnown'),true);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
});

test('Failed block refresh retains cached display but requires a fresh read before unblock', async t => {
  let available=true,blocked=true,writes=0;
  const app=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/user_blocks'))return;
    if(opts.method==='DELETE'){writes++;blocked=false;return new Response(null,{status:204});}
    return available?blockPage(url,blocked?[{blocked_id:uid(6)}]:[]):Response.json({}, {status:503});
  });
  const {run,byId,tick}=app;
  byId('peopleClose').click();
  byId('messageRecipient').value=uid(6);
  assert.equal(run('blocksSnapshotKnown'),true);
  available=false;
  assert.equal(await run('loadBlocks()'),false);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  assert.equal(run('blocksSnapshotKnown'),false);
  byId('blockContact').click();await tick();
  assert.equal(writes,0);
  available=true;blocked=false;
  byId('blockContact').click();await tick();
  assert.equal(writes,0,'fresh discovery must not reverse the displayed intent');
  assert.equal(run('blocksSnapshotKnown'),true);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),false);
});


test('Deferred direct message cannot cross a connection gap while awaiting token refresh', async t => {
  const refresh=Promise.withResolvers();
  let writes=0;
  const app=await openDirectory(t,(url,opts)=>{
    if(url.endsWith('/direct_messages')&&opts.method==='POST'){writes++;return new Response(null,{status:201});}
  });
  const {run,byId,tick,fixtures}=app;
  byId('peopleClose').click();
  fixtures.refresh=refresh;
  run('session.refresh_token="synthetic";session.expires_at=1;sessionRefreshPromise=fixtures.refresh.promise');
  submitMessage(app,6,'keep this draft');await tick();
  assert.equal(writes,0);
  network(app,false);network(app,true);await tick();
  run('session.expires_at=0;sessionRefreshPromise=null');
  refresh.resolve();await tick();
  assert.equal(writes,0);
  assert.equal(byId('messageBody').value,'keep this draft');
  assert.equal(run('messageSendPending'),null);
  assert.equal(run('pendingMessageIds.size'),0);
  submitMessage(app,6,'keep this draft');await tick();
  assert.equal(writes,1);
});

test('Deferred direct message cannot survive an observed block and unblock during token refresh', async t => {
  const refresh=Promise.withResolvers();
  let writes=0,blocked=false;
  const app=await openDirectory(t,(url,opts)=>{
    if(url.endsWith('/direct_messages')&&opts.method==='POST'){writes++;return new Response(null,{status:201});}
    if(url.includes('/user_blocks'))return blockPage(url,blocked?[{blocked_id:uid(6)}]:[]);
  });
  const {run,byId,tick,fixtures}=app;
  byId('peopleClose').click();
  fixtures.refresh=refresh;
  run('session.refresh_token="synthetic";session.expires_at=1;sessionRefreshPromise=fixtures.refresh.promise');
  submitMessage(app,6,'retain this draft');await tick();
  assert.equal(writes,0);
  // Model the completed block snapshots independently of the token-refresh
  // wait: they advance the same authority generation as a real block change.
  run('session.expires_at=0;sessionRefreshPromise=null');
  blocked=true;assert.equal(await run('loadBlocks()'),true);
  blocked=false;assert.equal(await run('loadBlocks()'),true);
  refresh.resolve();await tick();
  assert.equal(writes,0);
  assert.equal(byId('messageBody').value,'retain this draft');
  assert.equal(run('messageSendPending'),null);
  submitMessage(app,6,'retain this draft');await tick();
  assert.equal(writes,1);
});


test('Deferred photo message retains its attachment and caption after connection changes', async t => {
  const refresh=Promise.withResolvers();
  let writes=0;
  const app=await openDirectory(t,(url,opts)=>{
    if(url.endsWith('/send_chat_photo')&&opts.method==='POST'){writes++;return new Response(null,{status:201});}
  });
  const {run,byId,tick,fixtures}=app;
  byId('peopleClose').click();
  fixtures.refresh=refresh;
  byId('messageRecipient').value=uid(6);
  run('chatPhoto={user:fixtures.uid(1),target:fixtures.uid(6),jpeg:"synthetic",version:42};session.refresh_token="synthetic";session.expires_at=1;sessionRefreshPromise=fixtures.refresh.promise');
  submitMessage(app,6,'photo caption');await tick();
  assert.equal(writes,0);
  network(app,false);network(app,true);await tick();
  run('session.expires_at=0;sessionRefreshPromise=null');
  refresh.resolve();await tick();
  assert.equal(writes,0);
  assert.equal(byId('messageBody').value,'photo caption');
  assert.equal(run('chatPhoto?.version'),42);
  assert.equal(run('photoRemove.disabled'),false);
  assert.equal(run('photoInput.disabled'),false);
  assert.equal(run('messageSendPending'),null);
  assert.equal(run('pendingMessageIds.size'),0);
  assert.match(byId('messageStatus').textContent,/Nachricht nicht gesendet|Message not sent/);
});


test('Unknown block snapshot must be verified before sending text or photo; discovered target block preserves draft', async t => {
  let phase='fail',writes=0,reads=0;
  const app=await openDirectory(t,(url,opts)=>{
    if(url.includes('/user_blocks')){
      reads++;
      if(phase==='fail')return Response.json({message:'Unavailable'},{status:503});
      return blockPage(url,phase==='blocked'?[{blocked_id:uid(6)}]:[{blocked_id:uid(5)}]);
    }
    if((url.endsWith('/direct_messages')||url.endsWith('/send_chat_photo'))&&opts.method==='POST'){
      writes++;return new Response(null,{status:201});
    }
  });
  const {run,byId,tick}=app;
  byId('peopleClose').click();
  assert.equal(run('blocksSnapshotKnown'),false);
  const initialReads=reads;
  submitMessage(app,6,'retain text');await tick();
  assert.ok(reads>initialReads);
  assert.equal(writes,0);
  assert.equal(byId('messageBody').value,'retain text');
  assert.equal(run('pendingMessageIds.size'),0);
  assert.equal(run('messageSendPending'),null);
  phase='blocked';
  byId('messageRecipient').value=uid(6);
  run('chatPhoto={user:fixtures.uid(1),target:fixtures.uid(6),jpeg:"synthetic",version:42}');
  submitMessage(app,6,'retain caption');await tick();
  assert.equal(writes,0);
  assert.equal(run('chatPhoto?.version'),42);
  assert.equal(byId('messageBody').value,'retain caption');
  assert.equal(run('pendingMessageIds.size'),0);
  assert.equal(run('messageSendPending'),null);
  phase='unrelated';
  assert.equal(await run('loadBlocks()'),true);
  submitMessage(app,6,'retain caption');await tick();
  assert.equal(writes,1);
});

test('Discovery of unrelated blocks permits explicit text send after an unknown snapshot', async t => {
  let available=false,writes=0;
  const app=await openDirectory(t,(url,opts)=>{
    if(url.includes('/user_blocks'))return available
      ?blockPage(url,[{blocked_id:uid(5)}]):Response.json({message:'Unavailable'},{status:503});
    if(url.endsWith('/direct_messages')&&opts.method==='POST'){
      writes++;return new Response(null,{status:201});
    }
  });
  const {run,byId,tick}=app;
  byId('peopleClose').click();
  assert.equal(run('blocksSnapshotKnown'),false);
  available=true;
  submitMessage(app,6,'safe retry');await tick();
  assert.equal(run('blocksSnapshotKnown'),true);
  assert.equal(writes,1);
  assert.equal(run('messageSendPending'),null);
});


test('Ambiguous block write immediately invalidates authority during reconciliation', async t => {
  const stale=Promise.withResolvers();
  let phase='initial',reads=0,blockWrites=0,messageWrites=0;
  const app=await openDirectory(t,(url,opts)=>{
    if(url.includes('/user_blocks')){
      if(opts.method==='POST'){
        blockWrites++;phase='uncertain';
        return Response.json({message:'Lost block response'},{status:503});
      }
      if(phase==='initial')return blockPage(url,[]);
      if(phase==='uncertain'){phase='reconciling';return stale.promise;}
      reads++;
      return blockPage(url,[{blocked_id:uid(6)}]);
    }
    if(url.endsWith('/direct_messages')&&opts.method==='POST'){
      messageWrites++;return new Response(null,{status:201});
    }
  });
  const {run,byId,tick}=app;
  byId('peopleClose').click();
  assert.equal(run('blocksSnapshotKnown'),true);
  byId('messageRecipient').value=uid(6);
  byId('blockContact').click();await tick();
  assert.equal(blockWrites,1);
  assert.equal(phase,'reconciling');
  assert.equal(run('blocksSnapshotKnown'),false);
  submitMessage(app,6,'retain during reconciliation');await tick();
  assert.ok(reads>0);
  assert.equal(messageWrites,0);
  assert.equal(byId('messageBody').value,'retain during reconciliation');
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  stale.resolve(Response.json([]));await tick();
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  assert.equal(run('blocksSnapshotKnown'),true);
  assert.equal(blockWrites,1);
});

test('Ambiguous unblock retains the cached block but invalidates mutation authority', async t => {
  const pending=Promise.withResolvers();
  let failed=false,reads=0,writes=0;
  const app=await openDirectory(t,(url,opts)=>{
    if(!url.includes('/user_blocks'))return;
    if(opts.method==='DELETE'){
      writes++;failed=true;
      return Response.json({message:'Lost unblock response'},{status:503});
    }
    if(failed){reads++;return pending.promise;}
    return blockPage(url,[{blocked_id:uid(6)}]);
  });
  const {run,byId,tick}=app;
  byId('peopleClose').click();
  byId('messageRecipient').value=uid(6);
  assert.equal(run('blocksSnapshotKnown'),true);
  byId('blockContact').click();await tick();
  assert.equal(writes,1);
  assert.equal(reads,1);
  assert.equal(run('blocksSnapshotKnown'),false);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  pending.resolve(Response.json([]));await tick();
  assert.equal(run('blocksSnapshotKnown'),true);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),false);
  assert.equal(writes,1);
});


test('In-flight block write denies contact mutations even after a complete pre-commit read', async t => {
  const reply=Promise.withResolvers();
  let blocked=false,blockWrites=0,textWrites=0,photoWrites=0,friendWrites=0;
  const app=await openDirectory(t,(url,opts)=>{
    if(url.includes('/user_blocks')){
      if(opts.method==='POST'){blockWrites++;return reply.promise;}
      return blockPage(url,blocked?[{blocked_id:uid(6)}]:[]);
    }
    if(url.endsWith('/direct_messages')&&opts.method==='POST'){textWrites++;return new Response(null,{status:201});}
    if(url.endsWith('/send_chat_photo')&&opts.method==='POST'){photoWrites++;return new Response(null,{status:201});}
    if(url.endsWith('/friendships')&&opts.method==='POST'){friendWrites++;return new Response(null,{status:201});}
    if(url.includes('/friendships'))return friendshipPage(url,[]);
  });
  const {run,byId,tick}=app;
  byId('peopleClose').click();
  const friend=run('friendControls(fixtures.profile(6,"Bravo")).children[0]');
  byId('messageRecipient').value=uid(6);
  byId('blockContact').click();await tick();
  assert.equal(blockWrites,1);
  assert.ok(run('blockWritePending'));
  assert.equal(await run('loadBlocks()'),true);
  assert.equal(run('blocksSnapshotKnown'),true);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),false);
  submitMessage(app,6,'retain during block');await tick();
  assert.equal(textWrites,0);
  assert.equal(byId('messageBody').value,'retain during block');
  assert.equal(run('pendingMessageIds.size'),0);
  run('chatPhoto={user:fixtures.uid(1),target:fixtures.uid(6),jpeg:"synthetic",version:42}');
  submitMessage(app,6,'retain photo');await tick();
  assert.equal(photoWrites,0);
  assert.equal(run('chatPhoto?.version'),42);
  assert.equal(byId('messageBody').value,'retain photo');
  await friend.onclick();
  assert.equal(friendWrites,0);
  blocked=true;
  reply.resolve(new Response(null,{status:201}));await tick();
  assert.equal(run('blockWritePending'),null);
  assert.equal(run('blocksSnapshotKnown'),true);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),true);
  await friend.onclick();
  assert.equal(friendWrites,0);
  submitMessage(app,6,'retain photo');await tick();
  assert.equal(photoWrites,0);
  assert.equal(blockWrites,1);
});

test('In-flight unblock cannot authorize a contact write before its response', async t => {
  const reply=Promise.withResolvers();
  let blocked=true,unblockWrites=0,textWrites=0;
  const app=await openDirectory(t,(url,opts)=>{
    if(url.includes('/user_blocks')){
      if(opts.method==='DELETE'){unblockWrites++;blocked=false;return reply.promise;}
      return blockPage(url,blocked?[{blocked_id:uid(6)}]:[]);
    }
    if(url.endsWith('/direct_messages')&&opts.method==='POST'){textWrites++;return new Response(null,{status:201});}
  });
  const {run,byId,tick}=app;
  byId('peopleClose').click();
  byId('messageRecipient').value=uid(6);
  byId('blockContact').click();await tick();
  assert.equal(unblockWrites,1);
  assert.equal(await run('loadBlocks()'),true);
  assert.equal(run('blockedIds.includes(fixtures.uid(6))'),false);
  assert.ok(run('blockWritePending'));
  submitMessage(app,6,'retain during unblock');await tick();
  assert.equal(textWrites,0);
  assert.equal(run('pendingMessageIds.size'),0);
  assert.equal(byId('messageBody').value,'retain during unblock');
  reply.resolve(new Response(null,{status:204}));await tick();
  assert.equal(run('blockWritePending'),null);
  assert.equal(run('blocksSnapshotKnown'),true);
  submitMessage(app,6,'retain during unblock');await tick();
  assert.equal(textWrites,1);
  assert.equal(unblockWrites,1);
});

test('retired recommendation card cannot initiate a profile lookup after A to B to A',async t=>{
 let reads=0;
 const app=await openDirectory(t,(url)=>{
  if(new URL(url).pathname.endsWith('/profiles')&&new URL(url).searchParams.get('id')==='eq.'+uid(6))reads++;
 });
 await app.run('refreshMemberRecommendations()');
 const old=app.byId('recommendationsResults').querySelector('button');assert.ok(old);
 await app.run('setSession(fixtures.session(2))');await app.run('setSession(fixtures.session(1,3))');
 await app.run('refreshMemberRecommendations()');
 const fresh=app.byId('recommendationsResults').querySelector('button');assert.ok(fresh&&fresh!==old);
 const before=reads;await old.onclick();assert.equal(reads,before);
 await fresh.onclick();assert.equal(reads,before+1);
});
test('recommendation profile request waiting on token refresh is not sent after the card is replaced',async t=>{
 let reads=0,gate=null,refreshStarted=false;
 const app=await openDirectory(t,(url)=>{
  const {pathname,searchParams}=new URL(url);
  if(pathname.endsWith('/auth/v1/token')&&gate){refreshStarted=true;return gate.promise;}
  if(pathname.endsWith('/profiles')&&searchParams.get('id')==='eq.'+uid(6))reads++;
 });
 await app.run('refreshMemberRecommendations()');
 const old=app.byId('recommendationsResults').querySelector('button');assert.ok(old);
 gate=Promise.withResolvers();
 app.run('session.refresh_token="synthetic-refresh";session.expires_at=Math.floor(Date.now()/1000)-10');
 const pending=old.onclick();await app.tick();assert.equal(refreshStarted,true);
 const newer=app.run('refreshMemberRecommendations()');
 gate.resolve(Response.json({...app.fixtures.session(1,4),refresh_token:'rotated',expires_at:Math.floor(Date.now()/1000)+3600}));
 await Promise.all([pending,newer]);assert.equal(reads,0);
 const fresh=app.byId('recommendationsResults').querySelector('button');assert.ok(fresh&&fresh!==old);await fresh.onclick();assert.equal(reads,1);
});
test('preference write hides recommendations and defers overlapping reads until confirmed',async t=>{
 let enabled=true,reads=0,writes=0,gate=null;
 const app=await openDirectory(t,async (url,options)=>{
  const {pathname,searchParams}=new URL(url);
  if(!pathname.endsWith('/recommendation_preferences'))return;
  if(options.method==='POST'){writes++;const next=JSON.parse(options.body);if(gate)await gate.promise;enabled=next.enabled;return Response.json([]);}
  reads++;return Response.json([{user_id:searchParams.get('user_id').slice(3),enabled}]);
 });
 await app.run('refreshMemberRecommendations()');
 assert.match(app.byId('recommendationsResults').textContent,/Bravo/);
 gate=Promise.withResolvers();
 const toggle=app.byId('recommendationsEnabled');toggle.checked=false;toggle.dispatchEvent(new Event('change'));
 await app.tick();assert.equal(writes,1);assert.equal(toggle.disabled,true);assert.equal(app.byId('recommendationsResults').hidden,true);
 const before=reads;await app.run('refreshMemberRecommendations()');assert.equal(reads,before);
 gate.resolve();await app.tick();await app.tick();assert.equal(toggle.checked,false);assert.equal(toggle.disabled,false);
 assert.equal(app.byId('recommendationsResults').hidden,true);assert.equal(reads,before+1);
});
test('foreign or malformed recommendation preference fails closed before member RPC',async t=>{
 let recCalls=0;
 const app=await createApp(t,url=>{
  const {pathname}=new URL(url);
  if(pathname.endsWith('/recommendation_preferences'))return Response.json([{user_id:uid(2),enabled:true}]);
  if(pathname.endsWith('/recommend_members'))recCalls++;
 });
 await app.run('setSession(fixtures.session(1))');await app.run('refreshMemberRecommendations()');
 assert.equal(recCalls,0);assert.equal(app.byId('recommendationsResults').hidden,true);assert.equal(app.byId('recommendationsEnabled').checked,false);
 assert.match(app.byId('recommendationsStatus').textContent,/nicht verfügbar/);
});

test('History privacy verifies owner, retries reads and reconciles a lost save once',async t=>{
 let visible=true,foreign=true,writes=0;
 const app=await createApp(t,(url,opts)=>{
  const {pathname,searchParams}=new URL(url);
  if(!pathname.endsWith('/activity_history_preferences'))return;
  if(opts.method==='POST'){writes++;visible=JSON.parse(opts.body).visible;return Response.json({}, {status:503});}
  return Response.json([{user_id:foreign?uid(2):searchParams.get('user_id').slice(3),visible}]);
 });
 const {run,byId}=app;
 await run('setSession(fixtures.session(1))');
 byId('historyPrivacy').open=true;await run('historyPreferenceView.load()');
 assert.equal(byId('historySave').disabled,true);assert.equal(byId('historyRetry').hidden,false);
 foreign=false;await byId('historyRetry').onclick();
 assert.equal(byId('historyVisible').checked,true);
 byId('historyVisible').checked=false;await byId('historySave').onclick();
 assert.equal(writes,1);assert.equal(byId('historyVisible').checked,false);
 assert.equal(byId('historyStatus').textContent,'Aktuelle Einstellung bestätigt.');
 await run('setSession(fixtures.session(2))');await run('setSession(fixtures.session(1,2))');
 await byId('historySave').onclick();
 assert.equal(writes,1);assert.equal(byId('historySave').disabled,true);
});

test('Visit privacy rejects foreign rows, reconciles one save and guards visit dispatch by verified consent',async t=>{
 let share=false,foreign=true,writes=0,visits=0,gate=null;
 const app=await createApp(t,(url,opts)=>{
  const {pathname,searchParams}=new URL(url);
  if(pathname.endsWith('/visit_preferences')){
   if(opts.method==='POST'){writes++;share=JSON.parse(opts.body).share_visits;return Response.json({}, {status:503});}
   if(gate)return gate.promise;
   return Response.json([{user_id:foreign?uid(2):searchParams.get('user_id')?.slice(3),share_visits:share}]);
  }
  if(pathname.endsWith('/profile_visits')&&opts.method==='POST'){visits++;return new Response(null,{status:201});}
 });
 const {run,byId,tick}=app;
 await run('setSession(fixtures.session(1))');await tick();
 assert.equal(byId('visitSettingsSave').disabled,true);
 assert.equal(byId('visitPreferenceRetry').hidden,false);
 foreign=false;await byId('visitPreferenceRetry').onclick();
 assert.equal(byId('shareVisits').checked,false);
 await run('recordMemberVisit(fixtures.uid(1),fixtures.uid(3),()=>true)');assert.equal(visits,0);
 byId('shareVisits').checked=true;await byId('visitSettingsSave').onclick();
 assert.equal(writes,1);assert.equal(byId('visitPreferenceStatus').textContent,'Aktuelle Einstellung bestätigt.');
 await run('recordMemberVisit(fixtures.uid(1),fixtures.uid(3),()=>true)');assert.equal(visits,1);
 foreign=true;await run('recordMemberVisit(fixtures.uid(1),fixtures.uid(3),()=>true)');assert.equal(visits,1);
 foreign=false;gate=Promise.withResolvers();
 const pending=run('recordMemberVisit(fixtures.uid(1),fixtures.uid(3),()=>true)');await tick();
 byId('shareVisits').checked=false;
 const reply=gate;gate=null;reply.resolve(Response.json([{user_id:uid(1),share_visits:true}]));await pending;
 assert.equal(visits,1);
 await byId('visitSettingsSave').onclick();assert.equal(writes,2);
 assert.equal(byId('shareVisits').checked,false);
 await run('recordMemberVisit(fixtures.uid(1),fixtures.uid(3),()=>true)');assert.equal(visits,1);
});

test('Premium status rejects foreign and duplicate rows, then retires late results across account changes',async t=>{
 let mode='foreign',gate=null;
 const app=await createApp(t,(url,opts)=>{
  const {pathname,searchParams}=new URL(url);
  if(!pathname.endsWith('/premium_entitlements')||searchParams.get('select')!=='user_id,valid_until'||searchParams.get('limit')!=='2')return;
  const owner=searchParams.get('user_id').slice(3);
  if(mode==='pending')return gate.promise;
  if(mode==='foreign')return Response.json([{user_id:uid(2),valid_until:'2099-01-01T00:00:00Z'}]);
  if(mode==='duplicate')return Response.json(Array.from({length:2},()=>({user_id:owner,valid_until:'2099-01-01T00:00:00Z'})));
  return Response.json(mode==='premium'?[{user_id:owner,valid_until:'2099-01-01T00:00:00Z'}]:[]);
 });
 const {run,byId,tick}=app;
 await run('setSession(fixtures.session(1))');
 byId('premiumPanel').classList.remove('hidden');
 await run('loadPremiumStatus()');
 assert.match(byId('premiumAccountStatus').textContent,/nicht verfügbar/);
 assert.equal(byId('premiumStatusRetry').hidden,false);
 mode='duplicate';await byId('premiumStatusRetry').onclick();
 assert.match(byId('premiumAccountStatus').textContent,/nicht verfügbar/);
 mode='premium';await byId('premiumStatusRetry').onclick();
 assert.match(byId('premiumAccountStatus').textContent,/Premium aktiv/);
 mode='pending';gate=Promise.withResolvers();
 const old=run('loadPremiumStatus()');await tick();
 await run('setSession(fixtures.session(2))');await run('setSession(fixtures.session(1,2))');
 assert.equal(byId('premiumPanel').classList.contains('hidden'),true);
 mode='free';byId('premiumPanel').classList.remove('hidden');await run('loadPremiumStatus()');
 gate.resolve(Response.json([{user_id:uid(1),valid_until:'2099-01-01T00:00:00Z'}]));await old;
 assert.equal(byId('premiumAccountStatus').textContent,'Dein aktueller Tarif: Free');
 assert.equal(byId('premiumExpiryHint').textContent,'');
});

test('Member search deadline retires a stalled response and permits explicit first-page retry', async t => {
  let pending=null;
  const app=await openDirectory(t,(url,opts)=>{
    if(url.endsWith('/search_members_advanced')&&pending)return pending.promise;
  });
  pending=Promise.withResolvers();
  const old=app.run('runMemberSearch()');
  await app.tick();
  await app.tick(15001);
  await old;
  assert.equal(app.run('memberMore.disabled'),false);
  assert.equal(app.run('memberSearchRetry'),true);
  assert.match(app.byId('peopleStatus').textContent,/Serversuche nicht verfügbar/);
  const late=pending;pending=null;
  await app.run('memberMore.onclick()');
  assert.equal(app.run('memberSearchRetry'),false);
  late.resolve(Response.json([profile(99,'Late result')]));
  await app.tick();
  assert.deepEqual(app.names(),['Bravo','Valid']);
});

test('Nearby deadline releases the flight and late results cannot replace a retry', async t => {
  let pending=null;
  const app=await openDirectory(t,url=>{
    if(url.endsWith('/nearby_members')&&pending)return pending.promise;
  });
  app.byId('nearbyPanel').open=true;
  pending=Promise.withResolvers();
  const old=app.run('searchNearby()');
  await app.tick();
  await app.tick(15001);
  await old;
  assert.equal(app.run('nearbyFlight'),null);
  assert.match(app.byId('nearbyStatus').textContent,/nicht verfügbar/);
  const late=pending;pending=null;
  await app.byId('nearbyResults').children[0].onclick();
  late.resolve(Response.json([{member_id:uid(99),distance_band:'0–5 km'}]));
  await app.tick();
  assert.deepEqual(nearbyNames(app.byId),['Bravo','Valid']);
});

test('Recommendation preference with lost write receipt reconciles the server row without replay',async t=>{
 let enabled=true,writes=0,reads=0;
 const app=await openDirectory(t,(url,opts)=>{
  const {pathname,searchParams}=new URL(url);
  if(!pathname.endsWith('/recommendation_preferences'))return;
  if(opts.method==='POST'){writes++;enabled=JSON.parse(opts.body).enabled;return Response.json({}, {status:503});}
  reads++;return Response.json([{user_id:searchParams.get('user_id').slice(3),enabled}]);
 });
 await app.run('refreshMemberRecommendations()');
 const before=reads,toggle=app.byId('recommendationsEnabled');
 toggle.checked=false;toggle.dispatchEvent(new Event('change'));
 await app.tick();await app.tick();
 assert.equal(writes,1);assert.equal(reads,before+1);
 assert.equal(toggle.checked,false);assert.equal(toggle.disabled,false);
 assert.equal(app.byId('recommendationsResults').hidden,true);
 assert.match(app.byId('recommendationsStatus').textContent,/deaktiviert/);
});

test('Recommendation preference timeout fails closed with a read-only retry',async t=>{
 let pending=null,writes=0;
 const app=await openDirectory(t,(url,opts)=>{
  const {pathname,searchParams}=new URL(url);
  if(!pathname.endsWith('/recommendation_preferences'))return;
  if(opts.method==='POST'){writes++;return Response.json([]);}
  return pending?.promise??Response.json([{user_id:searchParams.get('user_id').slice(3),enabled:true}]);
 });
 pending=Promise.withResolvers();
 const old=app.run('refreshMemberRecommendations()');
 await app.tick();await app.tick(15001);await old;
 assert.equal(app.byId('recommendationsEnabled').disabled,true);
 assert.equal(app.byId('recommendationsResults').hidden,true);
 assert.equal(app.run('recRetry.hidden'),false);
 const late=pending;pending=null;
 await app.run('recRetry.onclick()');
 late.resolve(Response.json([{user_id:uid(1),enabled:false}]));
 await app.tick();
 assert.equal(writes,0);assert.equal(app.byId('recommendationsEnabled').checked,true);
 assert.match(app.byId('recommendationsResults').textContent,/Bravo/);
});


// Exercise the real transport lease in isolation with clocks that advance
// without executing timer callbacks (e.g. a throttled/suspended browser).
function friendshipLeaseHarness(api){
 const start=html.indexOf('async function friendshipOperation(');
 const end=html.indexOf('\nfunction friendshipRequest(',start);
 const leaseStart=html.indexOf('function eventAttachmentLease(');
 const leaseEnd=html.indexOf('\n// Storage list rows',leaseStart);
 assert.ok(start>=0&&end>start&&leaseStart>=0&&leaseEnd>leaseStart);
 let wall=0,mono=0,aborts=0;
 const env={api,AbortController,Date:{now:()=>wall},performance:{now:()=>mono},
  friendshipConnectionGeneration:0,memberNotice:()=> 'unknown friendship state',
  setTimeout:()=>1,clearTimeout:()=>{},Error};
 vm.createContext(env);
 vm.runInContext(html.slice(leaseStart,leaseEnd)+'\n'+html.slice(start,end)+'\nthis.operate=friendshipOperation;',env);
 return {env,advance:(w,m)=>{wall+=w;mono+=m;}};
}
test('Friendship transport refuses a delayed acknowledgement even before its timer runs',async()=>{
 let resolve,signal;
 const h=friendshipLeaseHarness((path,opts)=>{signal=opts.signal;return new Promise(r=>resolve=r);});
 const pending=h.env.operate(request=>request('/rest/v1/friendships',{method:'DELETE'}),()=>true);
 h.advance(15001,0);
 resolve(null);
 await assert.rejects(pending,/unknown friendship state/);
 assert.equal(signal.aborted,true);
});
test('Friendship pagination cannot start a second request after monotonic expiry or a connection gap',async()=>{
 for(const mode of ['clock','connection']){
  let calls=0;
  const h=friendshipLeaseHarness(async(path,opts)=>{
   calls++;assert.equal(opts.strictJson,true);assert.equal(opts.cache,'no-store');assert.equal(opts.redirect,'error');
   if(mode==='clock')h.advance(0,15001);else h.env.friendshipConnectionGeneration++;
   return [];
  });
  await assert.rejects(h.env.operate(async request=>{await request('/one');return request('/two');},()=>true),/unknown friendship state/);
  assert.equal(calls,1);
 }
});
test('Friendship writes still accept a valid empty response inside the lease',async()=>{
 let calls=0;
 const h=friendshipLeaseHarness(async(path,opts,allowed)=>{
  calls++;assert.equal(opts.strictJson,undefined);assert.equal(opts.cache,'no-store');assert.equal(allowed(),true);
  return null;
 });
 assert.equal(await h.env.operate(request=>request('/rest/v1/friendships',{method:'DELETE'}),()=>true),null);
 assert.equal(calls,1);
});


test('Directory Premium reads reject foreign and duplicate entitlement rows and retire late responses', async t => {
  let mode='foreign',pending,seen=[];
  const app=await openDirectory(t,(url,opts)=>{
    const u=new URL(url);
    if(u.pathname.endsWith('/active_premium_members'))return Response.json(mode==='duplicate'?[{member_id:uid(6)},{member_id:uid(6)}]:[]);
    if(!u.pathname.endsWith('/premium_entitlements'))return;
    const owner=u.searchParams.get('user_id')?.slice(3);
    seen.push({owner,select:u.searchParams.get('select'),cache:opts.cache,redirect:opts.redirect});
    if(mode==='pending')return pending.promise;
    if(mode==='free')return Response.json([]);
    const row={user_id:mode==='foreign'?uid(2):owner,valid_until:'2099-01-01T00:00:00Z'};
    return Response.json(mode==='duplicate'?[row,row]:[row]);
  });
  const {run,byId,tick}=app;
  assert.equal(byId('premiumCity').disabled,true);
  assert.equal(seen.at(-1).owner,uid(1));
  assert.equal(seen.at(-1).select,'user_id,valid_until');
  assert.equal(seen.at(-1).cache,'no-store');
  assert.equal(seen.at(-1).redirect,'error');
  mode='duplicate';await run('loadPeoplePremium()');
  assert.equal(byId('premiumCity').disabled,true);
  assert.equal(run('premiumMemberIds.size'),0);
  mode='premium';await run('loadPeoplePremium()');
  assert.equal(byId('premiumCity').disabled,false);
  mode='pending';pending=Promise.withResolvers();
  const old=run('loadPeoplePremium()');await tick();
  byId('peopleClose').click();await old;
  mode='free';byId('peopleOpen').click();await tick();
  pending.resolve(Response.json([{user_id:uid(1),valid_until:'2099-01-01T00:00:00Z'}]));
  await tick();
  assert.equal(byId('premiumCity').disabled,true);
});


test('Admin navigation rejects a late role result after A-B-A, timeout and malformed reply',async t=>{
 let mode='pending',gate=Promise.withResolvers(),signal,requests=0;
 const {run,byId,tick}=await createApp(t,(url,opts)=>{
  if(!url.endsWith('/is_platform_admin'))return;
  requests++;assert.equal(opts.cache,'no-store');assert.equal(opts.redirect,'error');
  if(mode==='pending'){signal=opts.signal;return gate.promise;}
  return Response.json(mode==='admin'?true:mode==='malformed'?{admin:true}:false);
 });
 await run('setSession(fixtures.session(1))');await tick();
 assert.equal(byId('adminOpen').hidden,true);
 const old=gate,oldSignal=signal;mode='denied';
 await run('setSession(fixtures.session(2))');await run('setSession(fixtures.session(1,2))');await tick();
 assert.equal(oldSignal.aborted,true);
 old.resolve(Response.json(true));await tick();
 assert.equal(byId('adminOpen').hidden,true);
 mode='malformed';await run('refreshAdminNavigation()');
 assert.equal(byId('adminOpen').hidden,true);
 mode='admin';await run('refreshAdminNavigation()');
 assert.equal(byId('adminOpen').hidden,false);
 mode='pending';gate=Promise.withResolvers();
 const timed=run('refreshAdminNavigation()');await tick();await tick(15001);await timed;
 assert.equal(signal.aborted,true);
 gate.resolve(Response.json(true));await tick();
 assert.equal(byId('adminOpen').hidden,true);
 mode='admin';await run('refreshAdminNavigation()');
 run("navigator.onLine=false;window.dispatchEvent(new Event('offline'))");
 assert.equal(byId('adminOpen').hidden,true);
 mode='denied';run("navigator.onLine=true;window.dispatchEvent(new Event('online'))");await tick();
 assert.equal(byId('adminOpen').hidden,true);
 assert.ok(requests>=7);
});


test('A repeated page preserves the confirmed offset and renders persistent retry instead of a false count',async t=>{
 let mode="first";
 const page=Array.from({length:30},(_,i)=>profile(300+i,"Peer "+i));
 const app=await openDirectory(t,(url,opts)=>{
  if(!url.endsWith('search_members_advanced'))return;
  const offset=JSON.parse(opts.body).page_offset;
  return Response.json(offset===0||mode==="first"?page:[profile(331,"Tail")]);
 });
 const {run,byId,names}=app;
 assert.equal(names().length,30);
 await run('runMemberSearch(true)');
 assert.equal(run('memberSearchResult.offset'),30);
 assert.equal(run('memberSearchRetry'),true);
 assert.match(byId('peopleStatus').textContent,/Weitere Mitglieder konnten nicht geladen/);
 await run('renderPeople()');
 assert.match(byId('peopleStatus').textContent,/Weitere Mitglieder konnten nicht geladen/);
 mode="tail";await run('memberMore.onclick()');
 assert.equal(run('memberSearchResult.offset'),31);
 assert.equal(names().length,31);
 assert.equal(run('memberSearchRetry'),false);
});
test('A timed-out initial search is unknown, offers retry and does not publish late results',async t=>{
 let response,signal;
 const app=await openDirectory(t,(url,opts)=>{
  if(!url.endsWith('search_members_advanced'))return;
  if(response){signal=opts.signal;return response.promise;}
  return Response.json([]);
 });
 const {run,tick,byId}=app;
 assert.match(byId('peopleStatus').textContent,/Keine passenden Mitglieder gefunden/);
 byId('peopleSearch').value="nonexistent";
 response=Promise.withResolvers();
 const old=run('runMemberSearch()');await tick();await tick(15001);await old;
 assert.equal(signal.aborted,true);
 assert.match(byId('peopleStatus').textContent,/Serversuche nicht verfügbar.*vollständige Ergebnisse unbekannt/);
 assert.equal(run('memberSearchRetry'),true);
 const late=response;response=null;
 await run('memberMore.onclick()');
 late.resolve(Response.json([profile(888,"Late")]));await tick();
 assert.equal(run('memberSearchRetry'),false);
 assert.match(byId('peopleStatus').textContent,/Keine passenden Mitglieder gefunden/);
 assert.ok(!app.names().includes("Late"));
});
