const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
const start = html.indexOf('async function fetchAllRestRows(');
const end = html.indexOf('\nconst attendanceRequestsPending', start);
assert.ok(start >= 0 && end > start, 'pagination function must exist');
const source = html.slice(start, end);

function harness(api, online = true) {
  const context = { api, navigator: { onLine: online }, session: { user: { id: 'one' }, access_token: 'token' }, Error, JSON, Set, Number };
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
  const records = Array.from({length:1000}, (_, id) => ({id}));
  const ctx = harness(async path => {
    const params = new URL(path, 'https://example.test').searchParams;
    return records.slice(Number(params.get('offset')), Number(params.get('offset')) + Number(params.get('limit')));
  });
  const rows = await ctx.fetchRows('/rest/v1/event_participants?select=event_id,user_id',500,10);
  assert.equal(rows.length,1000);
  assert.equal(new Set(Array.from(rows, x => x.id)).size,1000);
});
