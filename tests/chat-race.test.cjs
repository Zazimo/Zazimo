// Regression checks for asynchronous private-chat responses.
// Run: node tests/chat-race.test.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
assert.match(source, /let messageLoadGeneration=0/);
assert.match(source, /addEventListener\("change",\(\)=>\{messageLoadGeneration\+\+;const nextRecipient=/);
assert.match(source, /const generation=\+\+messageLoadGeneration/);
assert.match(source, /generation!==messageLoadGeneration/);
assert.match(source, /session\?\.user\?\.id!==viewer/);
assert.match(source, /session\?\.access_token!==accessToken/);
assert.match(source, /document\.getElementById\("messageRecipient"\)\.value!==other/);
assert.match(source, /document\.getElementById\("messagesPanel"\)\.classList\.contains\("hidden"\)/);


// Switching A -> B -> A must invalidate pending requests immediately.
// The recipient change handler increments messageLoadGeneration before loading.
const deferred = () => { let resolve; const promise = new Promise(r => resolve = r); return {promise, resolve}; };
async function simulate() {
  let generation = 0, viewer = 'alice', token = 'token-1', recipient = 'bob', visible = true, rendered = '';
  const load = async request => {
    const current = ++generation, originalViewer = viewer, originalToken = token, originalRecipient = recipient;
    const data = await request.promise;
    if (current !== generation || viewer !== originalViewer || token !== originalToken || recipient !== originalRecipient || !visible) return;
    rendered = data;
  };
  const old = deferred(), fresh = deferred();
  const first = load(old);
  recipient = 'carol';
  const second = load(fresh);
  fresh.resolve('carol messages'); await second;
  old.resolve('bob messages'); await first;
  assert.equal(rendered, 'carol messages', 'late previous contact must not overwrite current contact');
  const pending = deferred(); const third = load(pending);
  token = 'token-2'; pending.resolve('old session'); await third;
  assert.equal(rendered, 'carol messages', 'old session must not render');
  const hidden = deferred(); const fourth = load(hidden);
  visible = false; hidden.resolve('hidden panel'); await fourth;
  assert.equal(rendered, 'carol messages', 'hidden panel must not render');
  const switched = deferred(); const switchedLoad = load(switched);
  viewer = 'another-user'; switched.resolve('wrong account'); await switchedLoad;
  assert.equal(rendered, 'carol messages', 'response from previous account must not render');
  viewer = 'alice';
  const cleared = deferred(); const clearedLoad = load(cleared);
  recipient = ''; cleared.resolve('cleared recipient'); await clearedLoad;
  assert.equal(rendered, 'carol messages', 'cleared recipient must not render');
  recipient = 'carol';
  const revoked = deferred(); const revokedLoad = load(revoked);
  token = null; revoked.resolve('logged out response'); await revokedLoad;
  assert.equal(rendered, 'carol messages', 'logged-out response must not render');
  token = 'token-2';
  const reopened = deferred(); const reopenedLoad = load(reopened);
  visible = false;
  visible = true;
  recipient = 'bob';
  reopened.resolve('previously visible conversation'); await reopenedLoad;
  assert.equal(rendered, 'carol messages', 'response from closed conversation must not render after reopening another');
  recipient = 'carol';
  const sameContactOld = deferred(), sameContactNew = deferred();
  const oldPoll = load(sameContactOld), newPoll = load(sameContactNew);
  sameContactNew.resolve('newer same-contact poll'); await newPoll;
  sameContactOld.resolve('older same-contact poll'); await oldPoll;
  assert.equal(rendered, 'newer same-contact poll', 'out-of-order polling for same contact must be ignored');
  const sameTokenOld = deferred(); const staleTokenRequest = load(sameTokenOld);
  token = 'token-3';
  sameTokenOld.resolve('previous authentication token'); await staleTokenRequest;
  assert.equal(rendered, 'newer same-contact poll', 'token refresh must invalidate pending response');
  const failed = deferred();
  const pendingFailure = load(failed);
  failed.resolve('recovered after failed request'); await pendingFailure;
  assert.equal(rendered, 'recovered after failed request', 'subsequent valid fetch should recover');
  const switchedBackOld = deferred(); const switchedBackLoad = load(switchedBackOld);
  generation++; recipient = 'bob'; generation++; recipient = 'carol';
  switchedBackOld.resolve('stale ABA response'); await switchedBackLoad;
  assert.equal(rendered, 'recovered after failed request', 'A-B-A switch must invalidate old request');
  const invalidated = deferred(); const invalidatedLoad = load(invalidated);
  generation++;
  invalidated.resolve('cancelled on recipient change'); await invalidatedLoad;
  assert.equal(rendered, 'recovered after failed request', 'recipient change invalidation must discard pending response');
  const hiddenPoll = deferred(); const hiddenLoad = load(hiddenPoll);
  visible = false; hiddenPoll.resolve('poll while hidden'); await hiddenLoad;
  assert.equal(rendered, 'recovered after failed request', 'hidden chat must ignore poll response');
  visible = true;
  const logoutPoll = deferred(); const logoutLoad = load(logoutPoll);
  viewer = null; token = null; logoutPoll.resolve('response after logout'); await logoutLoad;
  assert.equal(rendered, 'recovered after failed request', 'logout must reject pending polling response');
  viewer = 'alice'; token = 'token-3';
  const accountOld = deferred(); const accountLoad = load(accountOld);
  viewer = 'different-account'; token = 'different-token';
  accountOld.resolve('other account private messages'); await accountLoad;
  assert.equal(rendered, 'recovered after failed request', 'account switch must not leak previous account messages');
  viewer = 'alice'; token = 'token-3';
  const older = deferred(), newer = deferred();
  visible = true; const fifth = load(older), sixth = load(newer);
  newer.resolve('latest poll'); await sixth;
  older.resolve('stale poll'); await fifth;
  assert.equal(rendered, 'latest poll', 'slow polling result must not replace newer result');
}
simulate().then(() => console.log('Chat race regression checks passed')).catch(error => { console.error(error); process.exitCode = 1; });
