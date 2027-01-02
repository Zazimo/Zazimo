const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
const start = html.indexOf('async function fetchAllRestRows(');
const end = html.indexOf('\nconst attendanceRequestsPending', start);
assert.ok(start >= 0 && end > start, 'pagination function must exist');
const leaseStart = html.indexOf('function eventAttachmentLease(');
const leaseEnd = html.indexOf('// Storage list rows are untrusted metadata', leaseStart);
assert.ok(leaseStart >= 0 && leaseEnd > leaseStart);
const source = html.slice(leaseStart, leaseEnd) + html.slice(start, end);

function harness(api, online = true, clock = { wall: () => Date.now(), mono: () => performance.now() }) {
  const context = { api, navigator: { onLine: online }, session: { user: { id: 'one' }, access_token: 'token' }, avatarAccountEpoch: 0, logoutInProgress: false, AbortController, setTimeout, clearTimeout, Error, JSON, Set, Number, Date: {now: clock.wall}, performance: {now: clock.mono} };
  vm.createContext(context);
  vm.runInContext(source + '\nthis.fetchRows = fetchAllRestRows;', context);
  return context;
}
test('loads multiple pages in order without losing records', async () => {
  const calls = [];
  const ctx = harness(async path => {
    const offset = Number(new URL(path, 'https://example.test').searchParams.get('offset'));
    calls.push(offset);
    return Array.from({length: Math.min(2, 5 - offset)}, (_, i) => ({id: offset + i}));
  });
  const rows = await ctx.fetchRows('/rest/v1/events?select=id', 2, 10);
  assert.deepEqual(Array.from(rows, x => x.id), [0,1,2,3,4]);
  assert.deepEqual(calls, [0,2,4]);
});
test('fails rather than returning partial records on later-page error', async () => {
  const ctx = harness(async path => {
    if (path.includes('offset=2')) throw Error('connection lost');
    return [{id:1},{id:2}];
  });
  await assert.rejects(ctx.fetchRows('/rest/v1/events',2,10), /Failed to load page 2: connection lost/);
});
test('rejects repeated full pages', async () => {
  const ctx = harness(async () => [{id:1},{id:2}]);
  await assert.rejects(ctx.fetchRows('/rest/v1/events',2,10), /Repeated pagination page 2/);
});
test('stops when account changes during a request', async () => {
  let ctx;
  ctx = harness(async () => { ctx.session = {user:{id:'two'},access_token:'other'}; return [{id:1}]; });
  await assert.rejects(ctx.fetchRows('/rest/v1/events',2,10), /Account changed during pagination/);
});
test('rejects offline state and invalid page limits', async () => {
  const ctx = harness(async () => [], false);
  await assert.rejects(ctx.fetchRows('/rest/v1/events',2,10), /Offline during pagination at page 1/);
  await assert.rejects(ctx.fetchRows('/rest/v1/events',1001,10), /Invalid pagination settings/);
});
test('rejects truncated maximum-page results rather than claiming success', async () => {
  const ctx = harness(async () => [{id:1},{id:2}]);
  await assert.rejects(ctx.fetchRows('/rest/v1/events',2,1), /Pagination safety limit reached/);
});

test('loads 1203 simulated records in 500-row batches without duplicates', async () => {
  const records = Array.from({length: 1203}, (_, id) => ({id}));
  const calls = [];
  const ctx = harness(async path => {
    const params = new URL(path, 'https://example.test').searchParams;
    const offset = Number(params.get('offset'));
    const limit = Number(params.get('limit'));
    calls.push({offset, limit});
    return records.slice(offset, offset + limit);
  });
  const rows = await ctx.fetchRows('/rest/v1/events?select=id&order=id.asc', 500, 10);
  assert.equal(rows.length, records.length);
  assert.deepEqual(Array.from(rows, x => x.id), records.map(x => x.id));
  assert.deepEqual(calls, [
    {offset:0, limit:500},
    {offset:500, limit:500},
    {offset:1000, limit:500}
  ]);
});
test('loads exactly 1000 simulated records with an empty terminal page', async () => {
  const records = Array.from({length:1000}, (_, id) => ({event_id:'event-'+Math.floor(id/10),user_id:'user-'+(id%10)}));
  const ctx = harness(async path => {
    const params = new URL(path, 'https://example.test').searchParams;
    return records.slice(Number(params.get('offset')), Number(params.get('offset')) + Number(params.get('limit')));
  });
  const rows = await ctx.fetchRows('/rest/v1/event_participants?select=event_id,user_id',500,10);
  assert.equal(rows.length,1000);
  assert.equal(new Set(Array.from(rows, x => JSON.stringify([x.event_id,x.user_id]))).size,1000);
});

test('rejects partly overlapping event pages, including changed row contents', async () => {
  const ctx = harness(async path => path.includes('offset=0') ? [{id:'A',capacity:10},{id:'B',capacity:20}] : [{id:'b',capacity:30}]);
  await assert.rejects(ctx.fetchRows('/rest/v1/events',2,10), /Overlapping pagination rows at page 2/);
});
test('rejects duplicate or malformed participant identities without publishing a partial snapshot', async () => {
  const a={event_id:'event',user_id:'one'}, b={event_id:'event',user_id:'two'};
  const ctx=harness(async path=>path.includes('offset=0')?[a,b]:[{...b,other:'changed'}]);
  await assert.rejects(ctx.fetchRows('/rest/v1/event_participants',2,10), /Overlapping pagination rows at page 2/);
  for(const rows of [[a,a],[{event_id:'event'}],[null],[{event_id:'',user_id:'one'}]]){
    const h=harness(async()=>rows);
    await assert.rejects(h.fetchRows('/rest/v1/event_participants',3,10), /Overlapping pagination rows|Invalid pagination row identity/);
  }
  const h=harness(async()=>[a,b,{event_id:'second',user_id:'one'}]);
  assert.equal((await h.fetchRows('/rest/v1/event_participants',4,10)).length,3);
});
test('all pages request strict fresh JSON without redirects and retire late offline replies', async () => {
  let ctx, count=0;
  ctx=harness(async(path,options,canSend)=>{
    count++;
    assert.equal(options.strictJson,true);
    assert.equal(options.cache,'no-store');
    assert.equal(options.redirect,'error');
    assert.equal(canSend(),true);
    if(count===1)return [{id:1},{id:2}];
    ctx.navigator.onLine=false;
    assert.equal(canSend(),false);
    return [{id:3}];
  });
  await assert.rejects(ctx.fetchRows('/rest/v1/events',2,10), /Offline during pagination at page 2/);
});
test('wall or monotonic expiry rejects late pages before a delayed timeout callback', async () => {
  for(const field of ['wall','mono']){
    let wall=0,mono=0, calls=0;
    const ctx=harness(async(path,options,canSend)=>{
      calls++;
      if(field==='wall')wall=45001;else mono=45001;
      assert.equal(canSend(),false);
      return [{id:1}];
    },true,{wall:()=>wall,mono:()=>mono});
    await assert.rejects(ctx.fetchRows('/rest/v1/events',2,10), /Pagination timed out/);
    assert.equal(calls,1);
  }
});

// The two-level Storage listing uses raw offsets independently of REST pagination.
const validators = html.slice(html.indexOf('function validEventAttachmentName('),html.indexOf('// Bind each signed capability'));
const pagerStart = html.indexOf('function createEventAttachmentPager(');
const pagerEnd = html.indexOf('// Retire capabilities synchronously', pagerStart);
assert.ok(pagerStart >= 0 && pagerEnd > pagerStart, 'pager source delimiters missing');
const createPager = vm.runInNewContext(validators + html.slice(pagerStart, pagerEnd) + '\ncreateEventAttachmentPager;', {}, { timeout: 1000 });
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const trip = id(999);
const pathOf = (n, name) => [trip, id(n), name].join('/');
const range = (n, make) => Array.from({length: n}, (_, i) => make(i));
const file = (name, n = 1) => ({ id: id(n + 1000), name });
const image = n => file('photo-' + String(n).padStart(4, '0') + '.png', n);
const pdf = n => file('doc-' + String(n).padStart(4, '0') + '.pdf', n);
const folder = n => ({ name: id(n), id: null });
const compareNames = (a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1;

function fixture(contents, photosOnly = true, intercept) {
  const calls = [];
  let pending = 0, peak = 0;
  const rows = new Map([[trip, contents.map((_, i) => folder(i))]]);
  contents.forEach((files, i) => rows.set(trip + '/' + id(i), [...files].sort(compareNames)));
  const next = createPager(trip, photosOnly, async (prefix, offset, limit) => {
    assert.equal(limit, 100, 'Storage limit');
    assert.ok(Number.isInteger(offset) && offset >= 0 && offset % limit === 0, 'raw Storage offset');
    assert.ok(rows.has(prefix), 'unexpected Storage prefix ' + prefix);
    calls.push({ prefix, offset });
    peak = Math.max(peak, ++pending);
    try {
      assert.ok(pending <= 4, 'over four concurrent Storage listings');
      await new Promise(resolve => setImmediate(resolve));
      const batch = rows.get(prefix).slice(offset, offset + limit);
      return intercept ? intercept({prefix, offset, batch}) : batch;
    } finally { pending--; }
  });
  return { next, calls, peak: () => peak };
}

async function drain(next, max = 500) {
  const seen = new Set(), pages = [];
  for (let click = 0; click < max; click++) {
    const { items, more } = await next();
    assert.equal(typeof more, 'boolean');
    assert.ok(Array.isArray(items) && items.length <= 24, 'one click exceeds tile budget');
    pages.push(items.length);
    for (const { path, name } of items) {
      assert.equal(typeof name, 'string');
      assert.ok(name.length && typeof path === 'string' && path.endsWith('/' + name));
      assert.ok(!seen.has(path), 'path emitted twice: ' + path);
      seen.add(path);
    }
    if (!more) return { seen, pages };
  }
  assert.fail('pagination did not terminate in ' + max + ' clicks');
}

test('reaches later uploaders past 100, preserving equal names in distinct folders', async () => {
  const {next, calls, peak} = fixture(range(105, () => [image(1)]));
  const result = await drain(next);
  assert.deepEqual(result.seen, new Set(range(105, n => pathOf(n, image(1).name))));
  assert.deepEqual(calls.filter(c => c.prefix === trip).map(c => c.offset), [0, 100]);
  assert.ok(peak() <= 4);
  assert.ok(result.pages.length >= 5);
});

test('photo at raw entry 101 after a full page of PDFs, including mixed-case format', async () => {
  const contents = [[...range(100, pdf), file('z-last.JpEg')]];
  const {next, calls} = fixture(contents);
  assert.deepEqual((await drain(next)).seen, new Set([pathOf(0, 'z-last.JpEg')]));
  assert.deepEqual(calls.filter(c => c.prefix !== trip).map(c => c.offset), [0, 100]);
  const all = await drain(fixture(contents, false).next);
  assert.deepEqual(all.seen, new Set(contents[0].map(x => pathOf(0, x.name))));
});

test('duplicate path on adjacent pages does not hide the next distinct photo', async () => {
  const source = range(101, image);
  const {next} = fixture([source, [image(99)]], true, ({prefix, offset, batch}) =>
    prefix === trip + '/' + id(0) && offset === 100 ? [source[99], ...batch] : batch);
  const expected = new Set([...source.map(row => pathOf(0, row.name)), pathOf(1, image(99).name)]);
  assert.deepEqual((await drain(next)).seen, expected);
});

test('empty root, empty or filtered folders, exact limits and multi-page remainders', async () => {
  for (const lengths of [[], [0], [1], [23], [24], [25], [48], [99], [100], [101], [200], [201], [24, 0, 17, 103, 1, 21]]) {
    const contents = lengths.map(n => range(n, image));
    const {next} = fixture(contents);
    const expected = new Set(contents.flatMap((rows, n) => rows.map(x => pathOf(n, x.name))));
    assert.deepEqual((await drain(next)).seen, expected, JSON.stringify(lengths));
  }
  assert.equal((await drain(fixture([range(200, pdf), [], range(17, pdf)]).next)).seen.size, 0);
});

test('malformed entries are skipped, never made into photo paths', async () => {
  const bad = [null, {}, {name: 'missing-id.jpg'}, {id: id(2)}, {id: id(1), name: null}, file('../escape.jpg')];
  for (const level of ['root','files']) {
    const {next} = fixture([[image(0)]], true, ({prefix, batch}) =>
      (prefix === trip) === (level === 'root') ? [...bad, ...batch] : batch);
    const result = await drain(next, 20);
    assert.deepEqual(result.seen, new Set([pathOf(0, image(0).name)]));
  }
});

test('failed or malformed listings cannot look like successful end-of-gallery', async () => {
  for (const level of ['root', 'files', 'second']) {
    for (const mode of ['unavailable', 'malformed']) {
      const {next} = fixture([[...range(100, pdf), image(1)]], true, ({prefix, offset, batch}) => {
        if (level === 'root' ? prefix === trip : level === 'files' ? prefix !== trip : offset === 100) {
          if (mode === 'unavailable') throw Error('Storage unavailable');
          return { error: 'invalid listing' };
        }
        return batch;
      });
      await assert.rejects(() => drain(next, 20), err => err.code !== 'ERR_ASSERTION' && Boolean(err.message));
    }
  }
});

test('gallery retry after one failed sibling preserves full pages and offsets', async () => {
  for (const offsetToFail of [0, 100]) {
    const contents = [range(201, image), range(201, image), [image(7)]];
    let failed = false;
    const {next, peak} = fixture(contents, true, ({prefix, offset, batch}) => {
      if (!failed && prefix === trip + '/' + id(1) && offset === offsetToFail) {
        failed = true;
        throw Error('Temporary Storage failure');
      }
      return batch;
    });
    const seen = new Set();
    let errors = 0, finished = false;
    for (let click = 0; click < 60; click++) {
      let page;
      try { page = await next(); }
      catch (error) {
        assert.match(error.message, /Temporary Storage failure/);
        errors++;
        continue;
      }
      assert.ok(page.items.length <= 24);
      for (const item of page.items) {
        assert.ok(!seen.has(item.path), 'duplicate after retry');
        seen.add(item.path);
      }
      if (!page.more) { finished = true; break; }
    }
    assert.ok(finished);
    assert.equal(errors, 1);
    assert.deepEqual(seen, new Set(contents.flatMap((rows, n) => rows.map(x => pathOf(n, x.name)))));
    assert.ok(peak() <= 4);
  }
});

test('gallery failed batch waits for delayed sibling before reporting failure', async () => {
  let release, started = false, reported = false;
  const gate = new Promise(resolve => { release = resolve; });
  const next = createPager(trip, true, async (prefix) => {
    if (prefix === trip) return [folder(0), folder(1)];
    if (prefix.endsWith(id(0))) throw Error('Temporary failure');
    started = true;
    await gate;
    return range(100, image);
  });
  const pending = next().catch(error => { reported = true; return error; });
  await new Promise(resolve => setImmediate(resolve));
  try {
    assert.ok(started);
    assert.equal(reported, false);
  } finally { release(); }
  assert.match((await pending).message, /Temporary failure/);
});

test('gallery stops when Storage repeats a full page ignoring the offset', async () => {
  for (const root of [true, false]) {
    const {next} = fixture(range(root ? 100 : 1, () => [image(0)]), true, ({prefix, batch}) =>
      (prefix === trip) === root ? range(100, root ? folder : pdf) : batch);
    await assert.rejects(() => drain(next, 40), /Repeated attachment page/);
  }
});

const zipStart = html.indexOf('async function eventPhotoZip(');
const zipEnd = html.indexOf('// Bound actual streamed bytes', zipStart);
assert.ok(zipStart >= 0 && zipEnd > zipStart);
const zip = vm.runInNewContext(html.slice(zipStart, zipEnd) + '\n({ eventPhotoZip, eventPhotoZipEntryBudget, eventPhotoZipEntryOverhead, eventPhotoZipMaxBytes, eventPhotoMaxBytes, eventPhotoZipMaxEntries, uniqueEventPhotoName })', { TextEncoder, Blob, setTimeout });

test('ZIP budget includes UTF-8 headers, central directory and end record', async () => {
  const name = 'žluťoučký 🐕.jpg', bytes = Uint8Array.of(1,2,3);
  const overhead = 76 + 2 * new TextEncoder().encode(name).length;
  assert.equal(zip.eventPhotoZipEntryOverhead(name), overhead);
  assert.equal(zip.eventPhotoZipEntryBudget(22,name), zip.eventPhotoMaxBytes);
  assert.equal(zip.eventPhotoZipEntryBudget(zip.eventPhotoZipMaxBytes-overhead-3,name),3);
  assert.throws(() => zip.eventPhotoZipEntryBudget(zip.eventPhotoZipMaxBytes-overhead,name), /ZIP size limit/);
  const archive = await zip.eventPhotoZip([{name,bytes}]);
  assert.equal(archive.size,22+overhead+bytes.length);
  const view = new DataView(await archive.arrayBuffer());
  assert.equal(view.getUint32(0,true),0x04034b50);
  assert.equal(view.getUint32(archive.size-22,true),0x06054b50);
  assert.equal(view.getUint16(archive.size-12,true),1);
});
test('ZIP entry count and actual total size fail closed before assembly', async () => {
  const one = {name:'a.jpg',bytes:Uint8Array.of(1)};
  await assert.rejects(() => zip.eventPhotoZip([]), /ZIP entry limit/);
  await assert.rejects(() => zip.eventPhotoZip(Array(zip.eventPhotoZipMaxEntries+1).fill(one)), /ZIP entry limit/);
  await assert.rejects(() => zip.eventPhotoZip([{name:'empty.jpg',bytes:new Uint8Array(0)}]), /ZIP size limit/);
  const bytes = new Uint8Array(zip.eventPhotoMaxBytes);
  await assert.rejects(() => zip.eventPhotoZip(Array.from({length:4},(_,i)=>({name:i+'.jpg',bytes}))), /ZIP size limit/);
  await assert.rejects(() => zip.eventPhotoZip([{name:'large.jpg',bytes:{length:zip.eventPhotoMaxBytes+1}}]), /ZIP size limit/);
});
test('ZIP counts disambiguated names and caps classic ZIP entry count', async () => {
  const used = new Set(), entries = Array.from({length:zip.eventPhotoZipMaxEntries},()=>({
    name:zip.uniqueEventPhotoName('foto.jpg',used),bytes:Uint8Array.of(7)
  }));
  assert.equal(used.size,entries.length);
  const archive=await zip.eventPhotoZip(entries);
  const expected=22+entries.reduce((n,e)=>n+zip.eventPhotoZipEntryOverhead(e.name)+1,0);
  assert.equal(archive.size,expected);
  const view=new DataView(await archive.arrayBuffer());
  assert.equal(view.getUint16(archive.size-12,true),entries.length);
});

 test('ZIP CRC is correct and a scope retired during CRC cannot produce an archive', async () => {
  const name='known.jpg',bytes=new TextEncoder().encode('123456789');
  const archive=await zip.eventPhotoZip([{name,bytes}]);
  const view=new DataView(await archive.arrayBuffer());
  assert.equal(view.getUint32(14,true),0xcbf43926);
  assert.equal(view.getUint32(30+name.length+bytes.length+16,true),0xcbf43926);
  let current=true,yields=0;
  await assert.rejects(()=>zip.eventPhotoZip([{name,bytes:new Uint8Array(3*1024*1024)}],()=>{
    if(!current)throw Error('ZIP preparation interrupted');
  },async()=>{yields++;current=false;}),/ZIP preparation interrupted/);
  assert.equal(yields,1);
  let boundaries=0;
  const many=await zip.eventPhotoZip([{name:'a.jpg',bytes:new Uint8Array(700000)},{name:'b.jpg',bytes:new Uint8Array(500000)}],()=>{},async()=>{boundaries++;});
  assert.equal(boundaries,1);
  assert.equal(many.size,22+zip.eventPhotoZipEntryOverhead('a.jpg')+zip.eventPhotoZipEntryOverhead('b.jpg')+1200000);
});


// Private downloads must release unread response streams even if an injected
// transport ignores abort. Exercise the actual production functions, not a copy.
function privateDownloadHarness(fetch) {
  const part=(first,last)=>{
    const start=html.indexOf(first),end=html.indexOf(last,start);
    assert.ok(start>=0&&end>start,'download source delimiters');
    return html.slice(start,end);
  };
  return vm.runInNewContext(
    part('function discardEventAttachmentResponse(','// Object URLs contain private bytes')+
    part('function eventAttachmentLease(','// Storage list rows are untrusted metadata')+
    part('function validEventAttachmentName(','// A signed preview is a short-lived capability')+
    '\n({readEventAttachmentDownload,readEventAttachmentBytes})',
    {fetch,API:'https://example.test',URL,URLSearchParams,AbortController,Uint8Array,
      performance,setTimeout,clearTimeout}
  );
}
const attachmentPath='event/uploader/photo.png';
const signAttachment=async()=>({signedURL:'/object/sign/event-attachments/'+attachmentPath+'?token=ok'});
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('rejected original response cancels unread body without waiting for cancellation',async()=>{
  for(const options of [{status:403},{status:206},{status:200,headers:{'Content-Range':'bytes 0-0/2'}}]){
    let cancelled=0;
    const response=new Response(new ReadableStream({
      cancel(){cancelled++;return new Promise(()=>{});}
    }),options);
    const scope=new AbortController();
    const h=privateDownloadHarness(async()=>response);
    await assert.rejects(h.readEventAttachmentDownload(signAttachment,scope,()=>true,attachmentPath,10,1000),/Download/);
    assert.equal(cancelled,1);
    assert.equal(response.body.locked,false);
  }
});

test('late response after scope retirement cancels unread private stream',async()=>{
  let deliver,cancelled=0;
  const scope=new AbortController(),h=privateDownloadHarness(()=>new Promise(resolve=>deliver=resolve));
  const pending=h.readEventAttachmentDownload(signAttachment,scope,()=>true,attachmentPath,10,1000);
  await tick();
  assert.equal(typeof deliver,'function');
  scope.abort();
  await assert.rejects(pending,/interrupted/);
  const response=new Response(new ReadableStream({cancel(){cancelled++;}}));
  deliver(response);
  await tick();
  assert.equal(cancelled,1);
  assert.equal(response.body.locked,false);
});

test('scope abort cancels a stalled locked body and releases its reader',async()=>{
  let pulled=0,cancelled=0;
  const response=new Response(new ReadableStream({
    pull(){pulled++;return new Promise(()=>{});},
    cancel(){cancelled++;return new Promise(()=>{});}
  }));
  const scope=new AbortController(),h=privateDownloadHarness(async()=>response);
  const pending=h.readEventAttachmentDownload(signAttachment,scope,()=>true,attachmentPath,10,1000);
  await tick();
  assert.ok(pulled>0);
  assert.equal(response.body.locked,true);
  scope.abort();
  await assert.rejects(pending,/interrupted/);
  await tick();
  assert.equal(cancelled,1);
  assert.equal(response.body.locked,false);
});

test('invalid byte-reader preconditions cancel the body; a complete original is unchanged',async()=>{
  const h=privateDownloadHarness(async()=>{throw Error('unused');});
  for(const [limit,current] of [[-1,()=>true],[10,()=>false]]){
    let cancelled=0;
    const response=new Response(new ReadableStream({cancel(){cancelled++;}}));
    await assert.rejects(h.readEventAttachmentBytes(response,limit,current),/Download/);
    assert.equal(cancelled,1);
  }
  const original=Uint8Array.of(0,255,1,128);
  const good=privateDownloadHarness(async()=>new Response(original));
  assert.deepEqual(await good.readEventAttachmentDownload(signAttachment,new AbortController(),()=>true,attachmentPath,10,1000),original);
});

const accountReaderStart=html.indexOf('function accountReader(){');
const accountReaderEnd=html.indexOf('const privacyBox=',accountReaderStart);
assert.ok(accountReaderStart>=0&&accountReaderEnd>accountReaderStart);
const accountReaderCode=html.slice(accountReaderStart,accountReaderEnd);
function accountReaderHarness(api){
 const ctx={api,session:{user:{id:'one'}},avatarAccountEpoch:1,logoutInProgress:false};
 vm.createContext(ctx);
 vm.runInContext(accountReaderCode+'\nthis.reader=accountReader();',ctx);
 return ctx;
}
test('account export reads retain a stable owner and guarded, uncached dispatch on all pages',async()=>{
 const offsets=[];
 const ctx=accountReaderHarness(async(path,options,canSend)=>{
   assert.equal(canSend(),true);assert.equal(options.cache,'no-store');assert.equal(options.redirect,'error');
   const p=new URL(path,'https://example.test').searchParams;
   assert.equal(p.get('owner_id'),'eq.one');
   const offset=Number(p.get('offset'));offsets.push(offset);
   return Array.from({length:Math.min(200,201-offset)},(_,i)=>({owner_id:'one',id:String(offset+i)}));
 });
 const rows=await ctx.reader.read('events','owner_id','id','id');
 assert.equal(rows.length,201);assert.deepEqual(offsets,[0,200]);
});
test('retired account export cannot dispatch after token wait, including same-account return',async()=>{
 for(const mode of ['switch','return','logout']){
   let resume,sent=0;
   const ctx=accountReaderHarness(async(path,options,canSend)=>{
     await new Promise(resolve=>resume=resolve);
     if(!canSend())throw Error('Request context changed');
     sent++;return [];
   });
   const pending=ctx.reader.read('events','owner_id','id','id');
   if(mode==='switch'){ctx.session={user:{id:'two'}};ctx.avatarAccountEpoch++;}
   if(mode==='return'){ctx.avatarAccountEpoch+=2;}
   if(mode==='logout')ctx.logoutInProgress=true;
   resume();
   await assert.rejects(pending,/context changed/i);assert.equal(sent,0);
 }
});
test('account export rejects foreign or duplicate rows, invalid pages and retired view results',async()=>{
 for(const result of [[{owner_id:'two',id:'a'}],[{owner_id:'one',id:'a'},{owner_id:'one',id:'a'}],Array.from({length:201},(_,i)=>({owner_id:'one',id:String(i)})),[null],null]){
   const ctx=accountReaderHarness(async()=>result);
   await assert.rejects(ctx.reader.read('events','owner_id','id','id'),/account data/i);
 }
 const duplicate=Array.from({length:200},(_,i)=>({owner_id:'one',id:String(i)}));
 const ctx=accountReaderHarness(async()=>duplicate);
 await assert.rejects(ctx.reader.read('events','owner_id','id','id'),/repeated account data/i);
 let visible=true;
 const retired=accountReaderHarness(async()=>{visible=false;return [];});
 await assert.rejects(retired.reader.read('events','owner_id','id','id',()=>visible),/context changed/i);
});
test('ownership operation checks view guard again after shared token renewal',async()=>{
 let resume,dispatches=0,visible=true;
 const ctx=accountReaderHarness(async(path,options,canSend)=>{
   await new Promise(resolve=>resume=resolve);
   if(!canSend())throw Error('Request context changed');
   dispatches++;return true;
 });
 const pending=ctx.reader.request('/rest/v1/rpc/accept_ownership_transfer',{method:'POST'},()=>visible);
 visible=false;resume();await assert.rejects(pending,/context changed/i);
 assert.equal(dispatches,0);
});

const privatePanelStart=html.indexOf('let visitPanelGeneration=0,organizerStatsGeneration=0;');
const privatePanelEnd=html.indexOf('document.getElementById("saveBadgePreference").onclick=',privatePanelStart);
assert.ok(privatePanelStart>=0&&privatePanelEnd>privatePanelStart);
const privatePanelSource=html.slice(privatePanelStart,privatePanelEnd);
const preferenceControllerStart=html.indexOf('async function boundedMemberPreferenceRequest(');
const preferenceControllerEnd=html.indexOf('const relationshipPreferenceView=',preferenceControllerStart);
const visitPreferenceStart=html.indexOf('const visitPreferenceView=',preferenceControllerEnd);
const visitPreferenceEnd=html.indexOf('const historyPreferenceView=',visitPreferenceStart);
assert.ok(preferenceControllerStart>=0&&preferenceControllerEnd>preferenceControllerStart&&visitPreferenceStart>preferenceControllerEnd&&visitPreferenceEnd>visitPreferenceStart);
const visitPreferenceSource=html.slice(preferenceControllerStart,preferenceControllerEnd)+'\n'+html.slice(visitPreferenceStart,visitPreferenceEnd);
function privatePanelHarness(api,clock={setTimeout,clearTimeout}){
 const nodes=new Map();
 function node(){
   return {disabled:false,checked:false,textContent:'',children:[],append(x){this.children.push(x)},replaceChildren(){this.textContent='';this.children=[]},addEventListener(){}};
 }
 const document={getElementById(id){if(!nodes.has(id))nodes.set(id,node());return nodes.get(id)},createElement:node,createTextNode:text=>({textContent:text})};
 const ctx={document,api,session:{user:{id:'one'}},avatarAccountEpoch:1,logoutInProgress:false,publicProfiles:[],setAvatarSource(){},AbortController,...clock,navigator:{onLine:true}};
 vm.createContext(ctx);
 vm.runInContext(accountReaderCode+'\n'+privatePanelSource+'\n'+visitPreferenceSource+'\nthis.visitPreference=visitPreferenceView;',ctx);
 return {ctx,element:id=>document.getElementById(id)};
}
test('retired visitor result does not trigger a membership or visitor-list read on the next account',async()=>{
 let release;const paths=[];
 const h=privatePanelHarness(async(path,options,guard)=>{
   paths.push(path);assert.equal(guard(),true);
   if(path.includes('my_profile_visit_count'))return new Promise(resolve=>release=resolve);
   throw Error('Unexpected follow-up');
 });
 const pending=h.element('visitorsOpen').onclick();
 h.ctx.session={user:{id:'two'}};h.ctx.avatarAccountEpoch++;
 h.element('visitorsList').replaceChildren();
 release(99);await pending;
 assert.equal(paths.length,1);assert.deepEqual(h.element('visitorsList').children,[]);
 assert.equal(h.element('visitorsList').textContent,'');
});
test('new visitor request supersedes a delayed same-account count and rejects foreign Premium rows',async()=>{
 let release;let first=true;
 const h=privatePanelHarness(async(path,options,guard)=>{
   if(path.includes('my_profile_visit_count')){
     if(first){first=false;return new Promise(resolve=>release=resolve);}
     return 2;
   }
   if(path.includes('premium_entitlements'))return [{user_id:'one',valid_until:'2099-01-01T00:00:00Z'}];
   if(path.includes('profile_visits'))return [{profile_id:'two',viewer_id:'other',visited_at:'2026-01-01T00:00:00Z'}];
   throw Error('Unexpected request');
 });
 const pending=h.element('visitorsOpen').onclick();
 await h.element('visitorsOpen').onclick();
 assert.match(h.element('visitorsList').textContent,/nicht geladen/);
 release(99);await pending;
 assert.match(h.element('visitorsList').textContent,/nicht geladen/);
 assert.equal(h.element('visitorsList').children.length,0);
});
test('visit sharing save and organizer stats do not render or unlock across an account epoch',async()=>{
 let oldSave,newSave,stats,writes=0,share=false;
 const h=privatePanelHarness(async(path,options,guard)=>{
   if(path.includes('visit_preferences')){
     if(options.method==='POST'){
       const desired=JSON.parse(options.body).share_visits;
       return new Promise(resolve=>{if(++writes===1)oldSave=resolve;else newSave=()=>{share=desired;resolve(null);};});
     }
     return [{user_id:'one',share_visits:share}];
   }
   return new Promise(resolve=>stats=resolve);
 });
 await h.ctx.visitPreference.load();
 const button=h.element('visitSettingsSave'),field=h.element('shareVisits'),status=h.element('visitPreferenceStatus');
 field.checked=true;const old=button.onclick();
 const oldStats=h.element('organizerStatsOpen').onclick();
 h.ctx.avatarAccountEpoch+=2;h.ctx.visitPreference.reset();
 h.element('organizerStats').replaceChildren();
 await h.ctx.visitPreference.load();
 field.checked=true;const latest=button.onclick();
 oldSave(null);stats({events:99,registrations:99,capacity:99});
 await Promise.all([old,oldStats]);assert.equal(button.disabled,true);
 assert.equal(h.element('organizerStats').children.length,0);assert.equal(h.element('organizerStats').textContent,'');
 newSave();await latest;assert.equal(button.disabled,false);
 assert.equal(status.textContent,'Aktuelle Einstellung bestätigt.');
 assert.equal(field.checked,true);assert.equal(writes,2);
});

test('visitor timeout retires stalled count and prevents a late Premium read',async()=>{
 let release,deadline,followups=0;
 const h=privatePanelHarness(async(path,options,guard)=>{
   if(path.includes('my_profile_visit_count'))return new Promise(resolve=>release=resolve);
   followups++;throw Error('Unexpected follow-up');
 },{setTimeout(fn){deadline=fn;return 1},clearTimeout(){}});
 const pending=h.element('visitorsOpen').onclick();deadline();await pending;
 assert.match(h.element('visitorsList').textContent,/nicht geladen/);
 release(2);await Promise.resolve();await Promise.resolve();
 assert.equal(followups,0);
 assert.match(h.element('visitorsList').textContent,/nicht geladen/);
});
test('organizer statistics timeout offers retry and does not render late results',async()=>{
 let release,deadline,attempt=0;
 const h=privatePanelHarness(async(path)=>{
   if(++attempt===1)return new Promise(resolve=>release=resolve);
   return {events:1,registrations:2,capacity:4};
 },{setTimeout(fn){deadline=fn;return 1},clearTimeout(){}});
 const old=h.element('organizerStatsOpen').onclick();deadline();await old;
 assert.match(h.element('organizerStats').textContent,/nicht geladen/);
 await h.element('organizerStatsOpen').onclick();
 const before=h.element('organizerStats').children.map(x=>x.textContent);
 assert.ok(before.includes('Auslastung: 50 %'));
 release({events:99,registrations:99,capacity:99});await Promise.resolve();await Promise.resolve();
 assert.deepEqual(h.element('organizerStats').children.map(x=>x.textContent),before);
});

test('activity pagination survives verified same-account token rotation', async () => {
  let ctx, calls=0;
  ctx=harness(async (_, options, canSend)=>{
    assert.equal(canSend(),true);
    if(++calls===1){ctx.session={user:{id:'one'},access_token:'rotated'};assert.equal(canSend(),true);return [{id:1},{id:2}];}
    return [{id:3}];
  });
  assert.deepEqual(Array.from(await ctx.fetchRows('/rest/v1/events',2,10),r=>r.id),[1,2,3]);
});
test('retired account epoch blocks delayed pagination dispatch even after same-user return', async () => {
  let ctx, finish, dispatches=0;
  ctx=harness(async (_, options, canSend)=>{
    await new Promise(resolve=>{finish=resolve;});
    if(canSend())dispatches++;
    return [{id:1},{id:2}];
  });
  const pending=ctx.fetchRows('/rest/v1/events',2,10);
  ctx.avatarAccountEpoch+=2;finish();
  await assert.rejects(pending,/Account changed during pagination/);
  assert.equal(dispatches,0);
});
test('retired feed generation stops at first page; logout forbids dispatch', async () => {
  let current=true, calls=0;
  const ctx=harness(async (_, options, canSend)=>{calls++;current=false;assert.equal(canSend(),false);return [{id:1},{id:2}];});
  await assert.rejects(ctx.fetchRows('/rest/v1/events',2,10,()=>current),/Account changed during pagination/);
  assert.equal(calls,1);
  ctx.logoutInProgress=true;
  await assert.rejects(ctx.fetchRows('/rest/v1/events',2,10),/Account changed during pagination/);
  assert.equal(calls,1);
});
test('stalled activity page times out, aborts dispatch and ignores late result', async () => {
  let finish, expire, signal, guard, calls=0;
  const ctx=harness(async (_, options, canSend)=>{
    calls++;signal=options.signal;guard=canSend;
    return new Promise(resolve=>{finish=resolve;});
  });
  ctx.setTimeout=fn=>{expire=fn;return 1;};
  ctx.clearTimeout=()=>{};
  const pending=ctx.fetchRows('/rest/v1/events',2,10);
  expire();
  await assert.rejects(pending,/Pagination timed out/);
  assert.equal(signal.aborted,true);assert.equal(guard(),false);
  finish([{id:1},{id:2}]);await Promise.resolve();
  assert.equal(calls,1);
});
const occupancyStart=html.indexOf('let occupancyRefreshFlight='),occupancyEnd=html.indexOf('function eventFromRow(',occupancyStart);
assert.ok(occupancyStart>=0&&occupancyEnd>occupancyStart);
function occupancyHarness(fetchAllRestRows){
 const noop=()=>{};
 const ctx={session:{user:{id:'one'}},avatarAccountEpoch:0,logoutInProgress:false,remoteRefreshGeneration:0,
  remoteActivities:[{id:'one',name:'Current',capacity:8}],participants:[],navigator:{onLine:true},document:{hidden:false,addEventListener:noop},window:{addEventListener:noop},setInterval:noop,console,
  fetchAllRestRows,normalizeActivityCategory:x=>x,renders:0,retries:0};
 ctx.render=()=>ctx.renders++;ctx.refreshRemote=async()=>ctx.retries++;
 vm.runInNewContext(html.slice(occupancyStart,occupancyEnd)+'\nthis.occupancy=refreshActivityOccupancy;this.revision=()=>++activitySnapshotRevision;this.recovery=()=>{activityFeedState="error";};this.ready=()=>{activityFeedState=attendanceFeedState="ready";};this.loading=()=>{activityFeedState="loading";};this.states=()=>[activityFeedState,attendanceFeedState];',ctx);
 ctx.ready();return ctx;
}
test('occupancy cannot overwrite a newer activity snapshot',async()=>{
 let finish;
 const gate=new Promise(resolve=>{finish=resolve;});
 const ctx=occupancyHarness(path=>path.includes('/events?')?gate:Promise.resolve([{event_id:'one',user_id:'old'}]));
 const pending=ctx.occupancy();
 ctx.remoteActivities=[{id:'one',name:'Newer',capacity:9}];ctx.revision();
 finish([{id:'one',title:'Old',capacity:5}]);await pending;
 assert.equal(ctx.remoteActivities[0].name,'Newer');assert.equal(ctx.participants.length,0);assert.equal(ctx.renders,0);
});
test('failed empty activity list gets a full recovery, not an empty occupancy success',async()=>{
 const ctx=occupancyHarness(()=>{throw Error('wrong read');});
 ctx.remoteActivities=[];ctx.recovery();await ctx.occupancy();
 assert.equal(ctx.retries,1);
});
test('a pending old-account occupancy does not block the new account',async()=>{
 let finish,calls=0;
 const gate=new Promise(resolve=>{finish=resolve;});
 const ctx=occupancyHarness(path=>{if(++calls<=2)return gate;return Promise.resolve(path.includes('/events?')?[{id:'one',title:'New account',capacity:8}]:[]);});
 const pending=ctx.occupancy();ctx.session={user:{id:'two'}};ctx.avatarAccountEpoch++;await ctx.occupancy();
 assert.equal(ctx.remoteActivities[0].name,'New account');
 finish([{id:'one',title:'Old account',capacity:8}]);await pending;
 assert.equal(ctx.remoteActivities[0].name,'New account');
});

test('occupancy failure preserves the snapshot, marks counts unknown and permits recovery',async()=>{
 const ctx=occupancyHarness(()=>{throw Error('Synthetic network error');});
 await ctx.occupancy();
 assert.equal(ctx.remoteActivities[0].name,'Current');
 assert.deepEqual(Array.from(ctx.states()),['error','error']);
 assert.equal(ctx.renders,1);await ctx.occupancy();assert.equal(ctx.retries,1);
});
test('occupancy does not compete with an in-flight full discovery load',async()=>{
 let calls=0;
 const ctx=occupancyHarness(()=>{calls++;return Promise.resolve([]);});
 ctx.loading();await ctx.occupancy();assert.equal(calls,0);assert.equal(ctx.retries,0);
});

const profileFlightStart=html.indexOf('let profileRefreshFlight=null;'),profileFlightEnd=html.indexOf('\nfunction updateRecipients()',profileFlightStart);
assert.ok(profileFlightStart>=0&&profileFlightEnd>profileFlightStart);
function sharedProfileHarness(api){
 const ctx={api,session:{user:{id:'one'},access_token:'initial'},avatarAccountEpoch:1,logoutInProgress:false,navigator:{onLine:true},AbortController,setTimeout,clearTimeout,publicProfiles:[{id:'cached'}],renders:0,refreshLikeProfiles:null};
 ctx.updateRecipients=()=>ctx.renders++;
 ctx.groupPanelHidden=true;ctx.groupDistanceActive=false;ctx.groupRadiusUpdates=0;
 ctx.groupProfileCity=()=>String(ctx.publicProfiles.find(p=>p.id===ctx.session?.user?.id)?.city||"").trim();
 ctx.document={getElementById:id=>{assert.equal(id,'groupsPanel');return {classList:{contains:()=>ctx.groupPanelHidden}};}};
 ctx.groupDistanceRequested=()=>ctx.groupDistanceActive;ctx.updateGroupRadius=async()=>{ctx.groupRadiusUpdates++;};
 ctx.clock=0;ctx.performance={now:()=>ctx.clock};
 const leaseStart=html.indexOf('function eventAttachmentLease('),leaseEnd=html.indexOf('\n// Storage list rows',leaseStart);
 assert.ok(leaseStart>=0&&leaseEnd>leaseStart);
 vm.runInNewContext(html.slice(leaseStart,leaseEnd)+'\n'+html.slice(profileFlightStart,profileFlightEnd)+'\nthis.refresh=refreshProfiles;this.retire=retireProfileRefresh;',ctx);
 return ctx;
}
test('shared profile refresh coalesces verified same-account token rotation',async()=>{
 let release,calls=0,guard;
 const ctx=sharedProfileHarness(async(path,options,canSend)=>{calls++;guard=canSend;return new Promise(resolve=>release=resolve);});
 const a=ctx.refresh();
 ctx.session={user:{id:'one'},access_token:'rotated'};
 const b=ctx.refresh();assert.equal(calls,1);assert.equal(guard(),true);
 release([{id:'fresh'}]);await Promise.all([a,b]);
 assert.equal(ctx.publicProfiles[0].id,'fresh');assert.equal(ctx.renders,1);
});
test('retired shared profile read cannot dispatch or overwrite a fresh account epoch',async()=>{
 let first,oldGuard,calls=0;
 const ctx=sharedProfileHarness(async(path,options,canSend)=>{
  if(++calls===1){oldGuard=canSend;return new Promise(resolve=>first=resolve);}
  return [{id:'new'}];
 });
 const old=ctx.refresh();ctx.avatarAccountEpoch+=2;
 await ctx.refresh();assert.equal(oldGuard(),false);
 first([{id:'obsolete'}]);await old;
 assert.equal(ctx.publicProfiles[0].id,'new');assert.equal(ctx.renders,1);
 ctx.logoutInProgress=true;await ctx.refresh();assert.equal(calls,2);
});
test('shared profile timeout releases flight and discards late results; malformed reply preserves cache',async()=>{
 let expire,release,guard,signal,calls=0;
 const ctx=sharedProfileHarness(async(path,options,canSend)=>{
  if(++calls===1){guard=canSend;signal=options.signal;return new Promise(resolve=>release=resolve);}
  if(calls===2)return null;
  return [{id:'recovered'}];
 });
 ctx.setTimeout=fn=>{expire=fn;return 1;};ctx.clearTimeout=()=>{};
 const pending=ctx.refresh();expire();await pending;
 assert.equal(signal.aborted,true);assert.equal(guard(),false);assert.equal(ctx.publicProfiles[0].id,'cached');
 await ctx.refresh();assert.equal(ctx.publicProfiles[0].id,'cached');
 await ctx.refresh();release([{id:'obsolete'}]);await Promise.resolve();
 assert.equal(ctx.publicProfiles[0].id,'recovered');assert.equal(ctx.renders,1);
});


test('shared profile refresh discards a late response before the throttled timeout callback',async()=>{
 let release,guard,calls=0;
 const ctx=sharedProfileHarness(async(path,options,canSend)=>{
  assert.equal(options.strictJson,true);
  if(++calls===1){guard=canSend;return new Promise(resolve=>release=resolve);}
  return [{id:'recovered',interests:['Hiking'],city:null}];
 });
 const pending=ctx.refresh();
 ctx.clock=15001;assert.equal(guard(),false);
 release([{id:'expired'}]);await pending;
 assert.equal(ctx.publicProfiles[0].id,'cached');assert.equal(ctx.renders,0);
 await ctx.refresh();assert.equal(ctx.publicProfiles[0].id,'recovered');assert.equal(ctx.renders,1);
});
test('retiring a shared profile refresh aborts and releases a noncooperative flight',async()=>{
 let release,signal;
 const ctx=sharedProfileHarness(async(path,options)=>{signal=options.signal;return new Promise(resolve=>release=resolve);});
 const pending=ctx.refresh();ctx.retire();await pending;
 assert.equal(signal.aborted,true);assert.equal(ctx.publicProfiles[0].id,'cached');
 release([{id:'obsolete'}]);await Promise.resolve();assert.equal(ctx.renders,0);
});
test('shared profile refresh rejects duplicated, oversized and malformed snapshots without clearing cache',async()=>{
 let rows;
 const ctx=sharedProfileHarness(async()=>rows);
 for(const invalid of [[{id:'one'},{id:'one'}],Array.from({length:1001},(_,i)=>({id:String(i)})),[{id:'one',city:{bad:true}}],[{id:'one',interests:[1]}],[{id:'one',avatar_path:12}]]){
  rows=invalid;await ctx.refresh();assert.equal(ctx.publicProfiles[0].id,'cached');assert.equal(ctx.renders,0);
 }
 rows=[{id:'one',display_name:null,city:null,bio:null,avatar_path:null,interests:[]}];await ctx.refresh();
 assert.equal(ctx.publicProfiles[0].id,'one');assert.equal(ctx.renders,1);
});


test('shared profile refresh only refreshes a visible active group radius after an own-city change',async()=>{
 let rows=[{id:'one',city:'New city'}];
 const ctx=sharedProfileHarness(async()=>rows);
 ctx.publicProfiles=[{id:'one',city:'Old city'}];ctx.groupPanelHidden=false;ctx.groupDistanceActive=true;
 await ctx.refresh();assert.equal(ctx.groupRadiusUpdates,1);assert.equal(ctx.publicProfiles[0].city,'New city');
 await ctx.refresh();assert.equal(ctx.groupRadiusUpdates,1);
 ctx.groupPanelHidden=true;rows=[{id:'one',city:'Another city'}];await ctx.refresh();assert.equal(ctx.groupRadiusUpdates,1);
 ctx.groupPanelHidden=false;ctx.groupDistanceActive=false;rows=[{id:'one',city:'Final city'}];await ctx.refresh();assert.equal(ctx.groupRadiusUpdates,1);
 assert.equal(ctx.publicProfiles[0].city,'Final city');assert.equal(ctx.renders,4);
});

const unreadStart=html.indexOf('let unreadBadgeGeneration='),unreadEnd=html.indexOf('\nfunction updateMessageSummary()',unreadStart);
assert.ok(unreadStart>=0&&unreadEnd>unreadStart);
function unreadHarness(api){
 const ctx={api,session:{user:{id:'one'},access_token:'initial'},avatarAccountEpoch:1,logoutInProgress:false,document:{hidden:false},navigator:{onLine:true},performance,AbortController,setTimeout,clearTimeout,counts:[]};
 ctx.syncMessageCount=count=>ctx.counts.push(count);
 const leaseStart=html.indexOf('async function readEventAttachmentMetadata('),leaseEnd=html.indexOf('// Storage list rows are untrusted metadata.',leaseStart);
 assert.ok(leaseStart>=0&&leaseEnd>leaseStart);
 vm.runInNewContext(html.slice(leaseStart,leaseEnd)+html.slice(unreadStart,unreadEnd)+'\nthis.refresh=refreshUnreadBadge;',ctx);
 return ctx;
}
test('unread badge rejects an old response even after the same account signs back in',async()=>{
 let release,guard;
 const ctx=unreadHarness(async(path,options,canSend)=>{guard=canSend;return new Promise(resolve=>release=resolve);});
 const old=ctx.refresh();
 ctx.avatarAccountEpoch+=2;
 assert.equal(guard(),false);
 release([{id:'one'}]);await old;
 assert.deepEqual(ctx.counts,[]);
});
test('unread badge takes latest response, cancels obsolete request and allows same-account token rotation',async()=>{
 let first,second,oldSignal,newGuard,calls=0;
 const ctx=unreadHarness(async(path,options,guard)=>{
  if(++calls===1){oldSignal=options.signal;return new Promise(resolve=>first=resolve);}
  newGuard=guard;return new Promise(resolve=>second=resolve);
 });
 const a=ctx.refresh(),b=ctx.refresh();
 assert.equal(oldSignal.aborted,true);
 ctx.session={user:{id:'one'},access_token:'rotated'};
 assert.equal(newGuard(),true);
 second([]);await b;first([{id:'one'}]);await a;
 assert.deepEqual(ctx.counts,[0]);
});
test('unread badge times out, ignores hidden/logout and malformed replies, then recovers',async()=>{
 let expire,release,signal,calls=0;
 const ctx=unreadHarness(async(path,options)=>{
  if(++calls===1){signal=options.signal;return new Promise(resolve=>release=resolve);}
  return calls===2?null:[{id:'one'},{id:'two'}];
 });
 ctx.setTimeout=fn=>{expire=fn;return 1;};ctx.clearTimeout=()=>{};
 const pending=ctx.refresh();expire();await pending;assert.equal(signal.aborted,true);
 ctx.document.hidden=true;await ctx.refresh();ctx.document.hidden=false;
 ctx.logoutInProgress=true;await ctx.refresh();ctx.logoutInProgress=false;
 await ctx.refresh();assert.deepEqual(ctx.counts,[]);
 await ctx.refresh();release([{id:'three'}]);await Promise.resolve();
 assert.deepEqual(ctx.counts,[2]);assert.equal(calls,3);
});

const receivedStart=html.indexOf('let retryReceivedLikes=null,'),receivedEnd=html.indexOf('let interestCatalogCache',receivedStart);
assert.ok(receivedStart>=0&&receivedEnd>receivedStart);
function receivedHarness(api){
 const nodes=new Map();
 function node(){
  return {open:true,children:[],textContent:'',disabled:false,hidden:false,
   append(...xs){this.children.push(...xs);},replaceChildren(){this.children=[];},
   contains(x){return this.children.includes(x);},addEventListener(){},setAttribute(){}};
 }
 const document={getElementById(id){if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);},createElement:node};
 const ctx={document,window:{addEventListener(){}},api,session:{user:{id:id(1)}},avatarAccountEpoch:1,receivedLikesRequest:0,refreshLikeProfiles:null,logoutInProgress:false,blockedIds:[],publicProfiles:[{id:id(3),display_name:'Current'}],presenceAvatar:node,openMemberProfile(){},AbortController,setTimeout,clearTimeout};
 vm.runInNewContext(html.slice(receivedStart,receivedEnd)+'\nthis.load=loadReceivedLikes;',ctx);
 return {ctx,root:()=>document.getElementById('receivedLikesList'),panel:()=>document.getElementById('receivedLikes')};
}
const receivedRow=(n,profile=1)=>({profile_id:id(profile),user_id:id(n),created_at:'2026-12-29T08:24:00.123456+00:00'});
test('received likes reject foreign rows, recover and paginate through a lower server cap',async()=>{
 const paths=[];const h=receivedHarness(async(path,options,guard)=>{
  assert.equal(guard(),true);paths.push(path);
  return paths.length===1?[receivedRow(3,9)]:paths.length===2?[receivedRow(3)]:paths.length===3?[receivedRow(2)]:[];
 });
 await h.ctx.load();const [list,status,more]=h.root().children;
 assert.equal(list.children.length,0);assert.match(status.textContent,/nicht verfügbar/);
 await more.onclick();assert.equal(list.children.length,1);assert.equal(more.hidden,false);
 await more.onclick();assert.equal(list.children.length,2);
 assert.ok(decodeURIComponent(paths[2]).includes('user_id.lt.'+id(3)));
 await more.onclick();assert.equal(more.hidden,true);assert.match(status.textContent,/Alle Foto-Likes/);
});
test('received likes ignore same-account retired pages and prevent retained pagination actions',async()=>{
 let release,guard,calls=0;
 const h=receivedHarness(async(path,options,canSend)=>{
  calls++;if(calls===1){guard=canSend;return new Promise(resolve=>release=resolve);}return [receivedRow(3)];
 });
 const old=h.ctx.load(),retired=h.root().children[2];
 h.ctx.avatarAccountEpoch+=2;await h.ctx.load();assert.equal(guard(),false);
 release([receivedRow(2)]);await old;await retired.onclick();
 assert.equal(calls,2);assert.equal(h.root().children[0].children.length,1);
 h.ctx.logoutInProgress=true;await h.root().children[2].onclick();assert.equal(calls,2);
});
test('received likes timeout aborts delayed dispatch; malformed repeats retain the cursor and retry',async()=>{
 let expire,release,signal,guard,calls=0;
 const h=receivedHarness(async(path,options,canSend)=>{
  if(++calls===1){signal=options.signal;guard=canSend;return new Promise(resolve=>release=resolve);}
  return calls===2||calls===3?[receivedRow(3)]:[];
 });
 h.ctx.setTimeout=fn=>{expire=fn;return 1;};h.ctx.clearTimeout=()=>{};
 const pending=h.ctx.load();expire();await pending;
 assert.equal(signal.aborted,true);assert.equal(guard(),false);
 const [list,status,more]=h.root().children;
 await more.onclick();assert.equal(list.children.length,1);
 release([receivedRow(2)]);await Promise.resolve();
 await more.onclick();assert.equal(list.children.length,1);assert.match(status.textContent,/nicht verfügbar/);
 await more.onclick();assert.equal(more.hidden,true);assert.equal(list.children.length,1);
});

const presenceStart=html.indexOf('let presenceSettingsGeneration='),presenceEnd=html.indexOf('function presenceAvatar(',presenceStart);
assert.ok(presenceStart>=0&&presenceEnd>presenceStart);
function presenceHarness(api){
 const nodes=new Map();
 function node(){return {open:true,checked:false,disabled:false,hidden:false,textContent:'',addEventListener(){}};}
 const document={hidden:false,getElementById(id){if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);},querySelectorAll(){return [];},addEventListener(){}};
 const ctx={document,window:{addEventListener(){}},navigator:{onLine:true},session:{user:{id:'one'}},avatarAccountEpoch:1,logoutInProgress:false,blockedIds:[],api,AbortController,setTimeout,clearTimeout,setInterval(){}};
 vm.runInNewContext(html.slice(presenceStart,presenceEnd)+'\nthis.load=loadPresenceSettings;this.reset=resetPresenceView;this.poll=refreshPresence;this.online=()=>Array.from(onlineMembers);',ctx);
 return {ctx,el:id=>document.getElementById(id)};
}
test('presence settings reject a retired same-account result and foreign preference row',async()=>{
 let release,guard,calls=0;
 const h=presenceHarness(async(path,options,canSend)=>{
  if(++calls===1){guard=canSend;return new Promise(resolve=>release=resolve);}
  return calls===2?[{user_id:'foreign',visible:true}]:[{user_id:'one',visible:false}];
 });
 const pending=h.ctx.load();h.ctx.avatarAccountEpoch+=2;h.ctx.reset();h.el('presencePrivacy').open=true;
 await h.ctx.load();assert.equal(guard(),false);assert.equal(h.el('presenceSave').disabled,true);assert.equal(h.el('presenceRetry').hidden,false);
 release([{user_id:'one',visible:true}]);await pending;assert.equal(h.el('presenceVisible').checked,false);
 await h.el('presenceRetry').onclick();assert.equal(h.el('presenceSave').disabled,false);assert.equal(h.el('presenceVisible').checked,false);
});
test('presence save does not replay a lost response and confirms current server state',async()=>{
 let visible=true,writes=0,reads=0;
 const h=presenceHarness(async(path,options,guard)=>{
  assert.equal(guard(),true);
  if(path.includes('set_presence_visibility')){writes++;visible=JSON.parse(options.body).show_online;throw Error('response lost');}
  if(path.includes('presence_ping'))return null;
  if(path.includes('select=user_id,visible')){reads++;return [{user_id:'one',visible}];}
  return [];
 });
 await h.ctx.load();h.el('presenceVisible').checked=false;
 await h.el('presenceSave').onclick();
 assert.equal(writes,1);assert.equal(reads,2);assert.equal(h.el('presenceVisible').checked,false);
 assert.equal(h.el('presenceSave').disabled,false);assert.match(h.el('presenceStatus').textContent,/bestätigt/);
});
test('presence poll timeout clears obsolete markers and blocks late follow-up read',async()=>{
 let ping=0,reads=0,release,expire,guard;
 const h=presenceHarness(async(path,options,canSend)=>{
  if(path.includes('presence_ping')){
   if(++ping===2){guard=canSend;return new Promise(resolve=>release=resolve);}
   return null;
  }
  reads++;return [{user_id:'peer'}];
 });
 await h.ctx.poll();assert.equal(h.ctx.online().join(','),'peer');
 h.ctx.setTimeout=fn=>{expire=fn;return 1;};h.ctx.clearTimeout=()=>{};
 const pending=h.ctx.poll();expire();await pending;
 assert.equal(h.ctx.online().length,0);assert.equal(guard(),false);
 release(null);await Promise.resolve();await Promise.resolve();assert.equal(reads,1);
});

const preferenceStart=html.indexOf('async function boundedMemberPreferenceRequest('),preferenceEnd=html.indexOf('\n// Keep the location readable',preferenceStart);
assert.ok(preferenceStart>=0&&preferenceEnd>preferenceStart);
function memberPreferenceHarness(api){
 const nodes=new Map();
 function node(){return {open:true,checked:false,value:'friends',disabled:false,hidden:false,textContent:'',addEventListener(){}};}
 const document={getElementById(id){if(!nodes.has(id))nodes.set(id,node());return nodes.get(id);}};
 const ctx={document,api,session:{user:{id:'one'}},avatarAccountEpoch:1,logoutInProgress:false,navigator:{onLine:true},relationshipMatchFlight:null,resetPrivateProfileReads(){},AbortController,setTimeout,clearTimeout,matchRefreshes:0,searchRefreshes:0,directoryVisible:()=>true,clearMemberSearch(){},loadPeoplePremium:async()=>{},renderPeople(){}};
 ctx.refreshRelationshipMatches=()=>{ctx.matchRefreshes++;};ctx.scheduleMemberSearch=()=>{ctx.searchRefreshes++;};
 vm.runInNewContext(html.slice(preferenceStart,preferenceEnd)+'\nthis.badge=badgePreferenceView;this.relationship=relationshipPreferenceView;this.reset=resetMemberPreferenceViews;',ctx);
 return {ctx,el:id=>document.getElementById(id)};
}
test('badge preference rejects retired same-account and foreign owner rows, then reads exact current setting',async()=>{
 let release,guard,calls=0;
 const h=memberPreferenceHarness(async(path,options,canSend)=>{
  if(++calls===1){guard=canSend;return new Promise(resolve=>release=resolve);}
  return calls===2?[{user_id:'foreign',show_badge:true}]:[{user_id:'one',show_badge:false}];
 });
 const pending=h.ctx.badge.load();h.ctx.avatarAccountEpoch+=2;h.ctx.reset();
 await h.ctx.badge.load();assert.equal(guard(),false);assert.equal(h.el('saveBadgePreference').disabled,true);
 release([{user_id:'one',show_badge:true}]);await pending;
 await h.el('badgePreferenceRetry').onclick();
 assert.equal(h.el('showPremiumBadge').checked,false);assert.equal(h.el('saveBadgePreference').disabled,false);
});
test('anti-dating mutation sends mutually exclusive flags once and verifies after a lost response',async()=>{
 let row={user_id:'one',seeking_relationship:true,anti_dating:false},writes=0,reads=0;
 const h=memberPreferenceHarness(async(path,options,guard)=>{
  assert.equal(guard(),true);
  if(options.method==='POST'){writes++;row=JSON.parse(options.body);throw Error('response lost');}
  reads++;return [row];
 });
 await h.ctx.relationship.load();assert.equal(h.el('relationshipMode').value,'relationship');
 h.el('relationshipMode').value='anti';await h.ctx.relationship.save();
 assert.equal(writes,1);assert.equal(reads,2);assert.equal(row.seeking_relationship,false);assert.equal(row.anti_dating,true);
 assert.equal(h.el('relationshipMode').value,'anti');assert.match(h.el('relationshipStatus').textContent,/bestätigt/);
 assert.equal(h.ctx.matchRefreshes,1);assert.equal(h.ctx.searchRefreshes,1);
});
test('relationship preference rejects contradictory flags and recovers after timeout without replay',async()=>{
 let calls=0,expire,release,signal,guard;
 const h=memberPreferenceHarness(async(path,options,canSend)=>{
  if(++calls===1){signal=options.signal;guard=canSend;return new Promise(resolve=>release=resolve);}
  return calls===2?[{user_id:'one',seeking_relationship:true,anti_dating:true}]:[];
 });
 h.ctx.setTimeout=fn=>{expire=fn;return 1;};h.ctx.clearTimeout=()=>{};
 const pending=h.ctx.relationship.load();expire();await pending;assert.equal(signal.aborted,true);assert.equal(guard(),false);
 await h.el('relationshipRetry').onclick();assert.equal(h.el('relationshipSave').disabled,true);
 await h.el('relationshipRetry').onclick();assert.equal(h.el('relationshipSave').disabled,false);assert.equal(h.el('relationshipMode').value,'friends');
 release([{user_id:'one',seeking_relationship:true,anti_dating:false}]);await Promise.resolve();assert.equal(h.el('relationshipMode').value,'friends');
});

test('interest catalog validates actual taxonomy while keeping repeated stored labels and rejecting malformed rows',()=>{
 const from=html.indexOf('function validInterestCatalog('),to=html.indexOf('async function loadInterestCatalog(',from);
 assert.ok(from>=0&&to>from);
 const ctx={};vm.runInNewContext(html.slice(from,to)+'\nthis.validate=validInterestCatalog;',ctx);
 const catalog=JSON.parse(fs.readFileSync(require('node:path').join(__dirname,'..','data','interest-catalog.json'),'utf8'));
 assert.equal(ctx.validate(catalog),true);
 assert.equal(catalog.flatMap(c=>c.subcategories).filter(i=>i.de==='Brunch').length,2);
 const bad=mutate=>{const value=JSON.parse(JSON.stringify(catalog));mutate(value);assert.equal(ctx.validate(value),false);};
 bad(a=>a.push(a[0]));
 bad(a=>a[0].subcategories.push(a[0].subcategories[0]));
 bad(a=>a[0].subcategories[0].de='Bad, label');
 bad(a=>a[0].subcategories[0].en={bad:true});
 bad(a=>a[0].subcategories[0].de=' ');
 bad(a=>a[0].subcategories=[]);
 bad(a=>a[0].subcategories[0].de='x'.repeat(201));
 assert.equal(ctx.validate(null),false);
});

const warningStart=html.indexOf("function retireMemberWarnings("),warningEnd=html.indexOf('document.getElementById("sanctionsOpen").onclick=',warningStart);
const warningLeaseStart=html.indexOf("async function readEventAttachmentMetadata("),warningLeaseEnd=html.indexOf("// Storage list rows are untrusted metadata.",warningLeaseStart);
assert.ok(warningStart>=0&&warningEnd>warningStart&&warningLeaseStart>=0&&warningLeaseEnd>warningLeaseStart);
function warningHarness(api){
 const node=()=>({children:[],textContent:"",hidden:false,disabled:false,open:true,replaceChildren(...v){this.children=v;},append(...v){this.children.push(...v);},setAttribute(){}});
 const panel=node(),root=node(),nodes={memberWarnings:panel,memberWarningsList:root};
 const ctx={api,session:{user:{id:"owner"}},avatarAccountEpoch:1,logoutInProgress:false,navigator:{onLine:true},memberWarningsRequest:0,memberWarningsScope:null,AbortController,setTimeout,clearTimeout,performance:require("node:perf_hooks").performance,document:{getElementById:id=>nodes[id],createElement:node}};
 vm.runInNewContext(html.slice(warningLeaseStart,warningLeaseEnd)+html.slice(warningStart,warningEnd)+"\nthis.load=loadMemberWarnings;this.retire=retireMemberWarnings;",ctx);
 return {ctx,panel,root,parts:()=>root.children};
}
const warningRow=(n,stamp="2026-01-02T03:04:05.123456+00:00",owner="owner")=>({id:"00000000-0000-4000-8000-"+String(n).padStart(12,"0"),user_id:owner,created_at:stamp,reason:"warning "+n});
test("own warnings use a validated keyset lookahead and retry the unchanged cursor on malformed pages",async()=>{
 const rows=Array.from({length:101},(_,i)=>warningRow(101-i)),paths=[];let calls=0;
 const h=warningHarness(async(path,options,guard)=>{
  paths.push(new URL(path,"https://fixture.invalid").searchParams);assert.equal(guard(),true);assert.equal(options.strictJson,true);assert.equal(options.cache,"no-store");
  switch(++calls){case 1:return rows;case 2:return [rows[99],rows[100]];case 3:return [warningRow(1,rows[100].created_at,"foreign")];default:return [rows[100]];}
 });
 await h.ctx.load();const [list,status,more]=h.parts();assert.equal(list.children.length,100);assert.equal(more.hidden,false);
 await more.onclick();assert.equal(list.children.length,100);assert.match(status.textContent,/nicht verfügbar/);
 await more.onclick();assert.equal(list.children.length,100);assert.equal(more.disabled,false);
 await more.onclick();assert.equal(list.children.length,101);assert.equal(more.hidden,true);
 assert.equal(paths[0].get("user_id"),"eq.owner");assert.equal(paths[0].get("select"),"id,user_id,reason,created_at");
 assert.equal(paths[1].get("or"),"(created_at.lt."+rows[99].created_at+",and(created_at.eq."+rows[99].created_at+",id.lt."+rows[99].id+"))");
 assert.equal(paths[1].get("or"),paths[2].get("or"));assert.equal(paths[2].get("or"),paths[3].get("or"));
});
test("warning pages reject invalid owners, duplicate IDs, unsafe timestamps and out-of-order microseconds before rendering",async()=>{
 const h=warningHarness(async()=>[]);
 const valid=h.ctx.validMemberWarningsPage;
 const row=warningRow(2);
 for(const malformed of [null,[{...row,user_id:"foreign"}],[row,row],[{...row,created_at:"2026-01-02,inject"}],[{...row,id:"unsafe,filter"}],[warningRow(1),warningRow(2)],[warningRow(2,"2026-01-02T03:04:05.123455Z"),warningRow(1,"2026-01-02T03:04:05.123456Z")],Array.from({length:102},(_,i)=>warningRow(102-i))])assert.equal(valid(malformed,"owner",null,new Set()),false);
 assert.equal(valid([warningRow(2,"2026-01-02T03:04:05.123456Z"),warningRow(3,"2026-01-02T03:04:05.123455Z")],"owner",null,new Set()),true);
});
test("warning timeout and retired panel reject noncooperative old replies; explicit retry is fresh",async()=>{
 let expire,release,guard,signal,calls=0;
 const h=warningHarness(async(path,options,current)=>{
  ++calls;if(calls===1){guard=current;signal=options.signal;return new Promise(done=>release=done);}
  return [warningRow(calls)];
 });
 h.ctx.setTimeout=fn=>{expire=fn;return 1;};h.ctx.clearTimeout=()=>{};
 const pending=h.ctx.load();expire();await pending;assert.equal(signal.aborted,true);assert.equal(guard(),false);
 const [list,status,more]=h.parts();assert.match(status.textContent,/nicht verfügbar/);
 await more.onclick();assert.equal(list.children.length,1);release([warningRow(99)]);await Promise.resolve();assert.equal(list.children.length,1);
 let late,lateSignal;
 h.ctx.api=async(path,options)=>{lateSignal=options.signal;return new Promise(done=>late=done);};
 const retired=h.ctx.load();h.panel.open=false;h.ctx.retire();await retired;assert.equal(lateSignal.aborted,true);
 h.panel.open=true;h.ctx.avatarAccountEpoch+=2;h.ctx.api=async()=>[warningRow(7)];await h.ctx.load();
 late([warningRow(88)]);await Promise.resolve();assert.match(h.parts()[0].children[0].textContent,/warning 7/);
});

const sanctionsStart=html.indexOf('document.getElementById("sanctionsOpen").onclick='),sanctionsEnd=html.indexOf("const memberNotices=",sanctionsStart);
assert.ok(sanctionsStart>=0&&sanctionsEnd>sanctionsStart);
const moderationId=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0"),moderationOwner=moderationId(100),moderationSanction=moderationId(101);
const sanctionRow=(user=moderationOwner)=>({id:moderationSanction,user_id:user,reason:"restriction fixture",expires_at:"2099-01-02T03:04:05.123456Z",revoked_at:null});
const appealRow=(n=1,user=moderationOwner,status="pending")=>({id:moderationId(n),sanction_id:n===1?moderationSanction:moderationId(n+1000),user_id:user,reason:"appeal fixture "+n,status,decision_reason:null,created_at:"2026-01-02T03:04:05.123456Z"});
function sanctionsHarness(api){
 const dialogs=[];
 class Node{
  constructor(tag="div"){this.tag=tag;this.children=[];this.value="";this.listeners={};this.open=false;this.isConnected=true;this.disabled=false;this.hidden=false;}
  set textContent(value){this.value=String(value);this.children=[];}
  get textContent(){return this.value+this.children.map(x=>typeof x==="string"?x:x.textContent).join("");}
  append(...v){this.children.push(...v);}
  replaceChildren(...v){this.value="";this.children=v;}
  setAttribute(){}
  addEventListener(name,fn){(this.listeners[name]??=[]).push(fn);}
  showModal(){this.open=true;}
  close(){this.open=false;for(const f of this.listeners.close||[])f();}
  remove(){this.isConnected=false;}
 }
 const open=new Node("button"),body=new Node(),document={body,getElementById:id=>id==="sanctionsOpen"?open:null,createElement:tag=>{const n=new Node(tag);if(tag==="dialog")dialogs.push(n);return n;},querySelectorAll:()=>dialogs.filter(d=>d.isConnected)};
 const ctx={api,session:{user:{id:moderationOwner}},avatarAccountEpoch:1,logoutInProgress:false,navigator:{onLine:true},document,AbortController,setTimeout,clearTimeout,performance:require("node:perf_hooks").performance,URLSearchParams,prompt:()=>"appeal reason",confirm:()=>true,alert:()=>{}};
 vm.runInNewContext(html.slice(warningLeaseStart,warningLeaseEnd)+html.slice(html.indexOf("function warningTimestamp("),html.indexOf("function validMemberWarningsPage("))+html.slice(sanctionsStart,sanctionsEnd),ctx);
 const all=(n)=>[n,...n.children.filter(x=>typeof x!=="string").flatMap(all)];
 return {ctx,open,dialog:()=>dialogs.at(-1),button:label=>all(dialogs.at(-1)).find(n=>n.tag==="button"&&n.textContent===label&&!n.hidden),all:()=>all(dialogs.at(-1))};
}
test("sanctions member view rejects foreign snapshots and retries with an exact owned projection",async()=>{
 let foreign=true;
 const h=sanctionsHarness(async(path,options,guard)=>{
  assert.equal(guard(),true);assert.equal(options.strictJson,true);
  if(path.endsWith("is_platform_admin"))return false;
  if(path.endsWith("list_communication_sanctions"))return [sanctionRow(foreign?moderationId(999):moderationOwner)];
  assert.match(path,/user_id=eq\./);return [];
 });
 await h.open.onclick();assert.match(h.dialog().textContent,/Nicht verfügbar/);assert.doesNotMatch(h.dialog().textContent,/restriction fixture/);
 foreign=false;h.button("Erneut versuchen").onclick();await new Promise(resolve=>setImmediate(resolve));
 assert.match(h.dialog().textContent,/restriction fixture/);assert.ok(h.button("Einspruch einlegen"));
});
test("lost sanction appeal receipt reconciles the exact own row once without replaying submission",async()=>{
 let writes=0,exists=false;
 const h=sanctionsHarness(async(path,options,guard)=>{
  assert.equal(guard(),true);
  if(path.endsWith("is_platform_admin"))return false;
  if(path.endsWith("list_communication_sanctions"))return [sanctionRow()];
  if(path.endsWith("submit_sanction_appeal")){writes++;assert.deepEqual(JSON.parse(options.body),{sanction:moderationSanction,reason_text:"appeal reason"});exists=true;throw Error("lost receipt");}
  if(path.includes("select=id,sanction_id,user_id&")){assert.match(path,/user_id=eq\./);return exists?[{id:moderationId(1),sanction_id:moderationSanction,user_id:moderationOwner}]:[];}
  return exists?[appealRow()]:[];
 });
 await h.open.onclick();await h.button("Einspruch einlegen").onclick();
 assert.equal(writes,1);const saved=h.button("Einspruch gespeichert");assert.equal(saved.disabled,true);
 await saved.onclick();assert.equal(writes,1);
});
test("sanctions appeal page rejects foreign and duplicate cursor rows; retry keeps exact cursor",async()=>{
 const rows=Array.from({length:51},(_,i)=>appealRow(51-i)),queries=[];let calls=0;
 const h=sanctionsHarness(async(path,options,guard)=>{
  assert.equal(guard(),true);
  if(path.endsWith("is_platform_admin"))return false;
  if(path.endsWith("list_communication_sanctions"))return [];
  queries.push(new URL(path,"https://fixture.invalid").searchParams);switch(++calls){case 1:return rows;case 2:return [rows[49],rows[50]];case 3:return [{...rows[50],user_id:moderationId(999)}];default:return [rows[50]];}
 });
 await h.open.onclick();assert.equal(h.all().filter(n=>n.tag==="article").length,50);
 await h.button("Weitere Einsprüche laden").onclick();assert.equal(h.all().filter(n=>n.tag==="article").length,50);
 await h.button("Erneut versuchen").onclick();assert.equal(h.all().filter(n=>n.tag==="article").length,50);
 await h.button("Erneut versuchen").onclick();assert.equal(h.all().filter(n=>n.tag==="article").length,51);
 assert.equal(queries[0].get("user_id"),"eq."+moderationOwner);assert.equal(queries[1].get("or"),queries[2].get("or"));assert.equal(queries[2].get("or"),queries[3].get("or"));
});
test("retired sanctions dialog aborts a pending read and cannot publish to a new same-account dialog",async()=>{
 let release,signal,guard,loads=0;
 const h=sanctionsHarness(async(path,options,current)=>{
  if(path.endsWith("is_platform_admin"))return false;
  if(path.endsWith("list_communication_sanctions")){if(++loads===1){signal=options.signal;guard=current;return new Promise(done=>release=done);}return [];}
  return [];
 });
 const old=h.open.onclick(),previous=h.dialog();previous.close();await old;
 assert.equal(signal.aborted,true);assert.equal(guard(),false);
 await h.open.onclick();release([sanctionRow()]);await Promise.resolve();
 assert.doesNotMatch(h.dialog().textContent,/restriction fixture/);assert.match(h.dialog().textContent,/Keine Beschränkungen/);
});
test("admin uncertain decision and revocation refresh authoritative state without automatic replay",async()=>{
 let decisions=0,revocations=0,decided=false,revoked=false;
 const h=sanctionsHarness(async(path,options,guard)=>{
  assert.equal(guard(),true);
  if(path.endsWith("is_platform_admin"))return true;
  if(path.endsWith("list_communication_sanctions"))return [{...sanctionRow(),revoked_at:revoked?"2026-01-02T03:04:05Z":null}];
  if(path.endsWith("resolve_sanction_appeal")){decisions++;decided=true;throw Error("lost decision");}
  if(path.endsWith("revoke_suspension")){revocations++;revoked=true;return false;}
  return [appealRow(1,moderationOwner,decided?"accepted":"pending")];
 });
 await h.open.onclick();const old=h.button("Einspruch akzeptieren");await old.onclick();
 assert.equal(decisions,1);assert.match(h.dialog().textContent,/Entscheidung nicht bestätigt/);assert.match(h.dialog().textContent,/accepted/);
 await old.onclick();assert.equal(decisions,1);
 await h.button("Aufheben").onclick();assert.equal(revocations,1);assert.match(h.dialog().textContent,/Aufhebung nicht bestätigt/);assert.match(h.dialog().textContent,/Beendet/);assert.equal(h.button("Aufheben"),undefined);
});
