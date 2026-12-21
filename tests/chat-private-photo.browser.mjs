// The actual message renderer and photo controls run against a synthetic
// inbox. Stalled requests deliberately outlive their AbortSignal.
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = 'https://private-chat.invalid';
const html = (await readFile(new URL('../index.html', import.meta.url), 'utf8'))
  .replace(/const API="[^"]+";/, 'const API="' + origin + '";')
  .replace(/const KEY="[^"]+";/, 'const KEY="synthetic";');
let browser;
before(async () => { browser = await chromium.launch({channel:'chrome'}); });
after(async () => browser?.close());

async function conversation(t, width, outgoing = false) {
  const page = await browser.newPage({ viewport: { width, height: 844 }, serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(7500);
  await page.route('**/*', route => route.request().url() === origin + '/'
    ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort());
  await page.goto(origin);
  await page.clock.install();
  const id = await page.evaluate(async outgoing => {
    const id = crypto.randomUUID(), peer = crypto.randomUUID(), viewer = crypto.randomUUID();
    const stamp = new Date().toISOString();
    const message = { id, sender_id: outgoing ? viewer : peer, recipient_id: outgoing ? peer : viewer,
      body: '📷 Foto', created_at: stamp, read_at: stamp };
    const canvas = document.createElement('canvas');
    canvas.width = 7; canvas.height = 3;
    canvas.getContext('2d').fillRect(0, 0, canvas.width, canvas.height);
    const jpeg = canvas.toDataURL('image/jpeg').split(',')[1];
    const photo = { message_id: id, author: message.sender_id, viewer: message.recipient_id, jpeg };
    const select = document.getElementById('messageRecipient');
    const state = window.fixture = { reads: [], rows: [message], next: crypto.randomUUID() };
    session = { user: { id: viewer }, access_token: 'test-viewer' };
    document.getElementById('messagesPanel').classList.remove('hidden');
    select.replaceChildren(new Option('Peer', peer), new Option('Other', state.next));
    window.fetch = async (input, options = {}) => {
      const url = new URL(input);
      if (url.origin !== location.origin) throw Error('Unexpected origin');
      if (url.pathname === '/rest/v1/direct_messages')
        return Response.json(select.value === peer ? state.rows : []);
      if (url.pathname !== '/rest/v1/chat_photos') return Response.json([]);
      state.reads.push({ method: options.method || 'GET', query: url.search, signal: options.signal });
      if (state.hold) {
        state.hold = false;
        await new Promise(resolve => state.release = resolve);
        state.resumed = true;
      }
      return Response.json([state.wrong ? { ...photo, [state.wrong]: state.next } : photo]);
    };
    await loadMessages();
    return id;
  }, outgoing);
  const card = page.locator('#messageThread [data-chat-id="' + id + '"]');
  const button = card.locator('button').first(), image = card.locator('img[data-private-photo]');
  await button.waitFor();
  assert.equal(await image.count(), 1);
  assert.equal(await page.evaluate(() => fixture.reads.length), 0, 'No automatic photo download');
  const visible = async () => {
    await image.waitFor({ state: 'visible' });
    assert.ok(await image.evaluate(el => el.complete && el.naturalWidth === 7 && el.naturalHeight === 3));
  };
  const open = async () => {
    await button.click();
    await visible();
  };
  const hold = async () => {
    await page.evaluate(() => { fixture.hold = true; });
    await button.click();
    await page.waitForFunction(() => !!fixture.release);
    assert.ok(await button.isDisabled());
  };
  const release = async () => {
    await page.evaluate(() => fixture.release());
    await page.waitForFunction(() => fixture.resumed);
  };
  const hide = hidden => page.evaluate(value => {
    if (value) Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    else delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  return { page, id, image, button, open, hold, release, hide, visible };
}

for (const width of [390, 1280]) {
  test('private photo loads on demand and disappears on hide at ' + width, async t => {
    const { page, id, open, hide, image } = await conversation(t, width, true);
    await open();
    await hide(true);
    assert.equal(await image.getAttribute('src'), null, 'Hide must clear a loaded image');
    await hide(false);
    assert.equal(await image.getAttribute('src'), null);
    assert.deepEqual(await page.evaluate(() => fixture.reads.map(r => [r.method, r.query])), [
      ['GET', '?select=message_id,author,viewer,jpeg&message_id=eq.' + id + '&limit=1'],
    ]);
  });

  test('private photo times out after 15 seconds and retries at ' + width, async t => {
    const { page, button, hold, open, release } = await conversation(t, width);
    await hold();
    await page.clock.fastForward(14_000);
    assert.ok(await button.isDisabled());
    await page.clock.fastForward(1_100);
    assert.ok(await button.isEnabled(), 'Timed-out read must allow another attempt');
    assert.equal(await page.evaluate(() => fixture.reads[0].signal?.aborted), true);
    await open();
    await release();
    assert.equal(await page.evaluate(() => fixture.reads.length), 2);
  });

  test('late private photo stays hidden after returning to the tab at ' + width, async t => {
    const { page, button, image, hold, hide, release, open } = await conversation(t, width);
    await hold();
    await hide(true);
    await hide(false);
    await release();
    assert.equal(await image.getAttribute('src'), null);
    assert.equal(await page.evaluate(() => fixture.reads[0].signal?.aborted), true);
    assert.ok(await button.isEnabled());
    await open();
    assert.equal(await page.evaluate(() => fixture.reads.length), 2);
  });

  test('changing recipients aborts an outstanding photo at ' + width, async t => {
    const { page, hold, release } = await conversation(t, width);
    await hold();
    await page.evaluate(() => { fixture.oldImage = document.querySelector('img[data-private-photo]'); });
    await page.locator('#messageRecipient').selectOption(await page.evaluate(() => fixture.next));
    await release();
    assert.deepEqual(await page.evaluate(() => [
      fixture.reads[0].signal?.aborted, fixture.oldImage.hasAttribute('src'),
      document.querySelectorAll('#messageThread img[data-private-photo][src]').length,
    ]), [true, false, 0]);
  });

  test('same-thread updates preserve the photo read and decoded image at ' + width, async t => {
    const { page, image, hold, release, visible } = await conversation(t, width, true);
    await hold();
    await image.evaluate(el => { fixture.original = el; });
    await page.evaluate(async () => {
      const row = fixture.rows[0];
      fixture.rows.unshift({ ...row, id: crypto.randomUUID(), sender_id: row.recipient_id,
        recipient_id: row.sender_id, body: 'New arrival', created_at: new Date().toISOString() });
      await loadMessages(true);
    });
    assert.equal(await page.locator('#messageThread [data-chat-id]').count(), 2);
    assert.ok(await image.evaluate(el => el === fixture.original && !fixture.reads[0].signal.aborted),
      'An unrelated message must not replace the original image or cancel its read');
    await release();
    await visible();
    const refreshed = await page.evaluate(async () => {
      const row = fixture.rows[1];
      row.read_at = new Date(Date.parse(row.read_at) + 60_000).toISOString();
      await loadMessages(true);
      return JSON.parse(lastRenderedMessagesSignature).some(r => r[0] === row.id && r.includes(row.read_at));
    });
    assert.ok(refreshed, 'Refresh the read receipt while retaining the image');
    assert.ok(await image.evaluate(el => el === fixture.original && fixture.reads.length === 1));
    await visible();
  });

  test('removing the photo message aborts its read and ignores late bytes at ' + width, async t => {
    const { page, image, button, open, hold, release } = await conversation(t, width);
    await open();
    await button.click();
    await hold();
    await image.evaluate(el => { fixture.original = el; });
    await page.evaluate(async () => {
      fixture.rows = [];
      await loadMessages(true);
    });
    assert.equal(await image.count(), 0);
    assert.equal(await page.evaluate(() => fixture.reads[1].signal.aborted), true);
    await release();
    assert.deepEqual(await page.evaluate(() => [
      fixture.original.isConnected, fixture.original.hasAttribute('src'), fixture.reads.length,
      document.querySelectorAll('#messageThread img[data-private-photo]').length,
    ]), [false, false, 2, 0]);
  });

  test('a late decode cannot redisplay a hidden photo or close a newer read at ' + width, async t => {
    const { page, image, button, hide, hold, release, visible } = await conversation(t, width);
    await image.evaluate(img => {
      const decode = img.decode.bind(img);
      img.decode = async () => {
        delete img.decode;
        await decode();
        await new Promise(resolve => { fixture.finishDecode = resolve; });
      };
    });
    await button.click();
    await page.waitForFunction(() => !!fixture.finishDecode);
    assert.ok(await image.isHidden());
    await hide(true);
    await hide(false);
    await hold();
    await page.evaluate(() => fixture.finishDecode());
    assert.equal(await image.getAttribute('src'), null);
    assert.ok(await button.isDisabled());
    await release();
    await visible();
    assert.equal(await page.evaluate(() => fixture.reads.length), 2);
  });

  test('private photo rejects mismatched message or participant at ' + width, async t => {
    const { page, button, image, open } = await conversation(t, width);
    for (const field of ['message_id', 'author', 'viewer']) {
      await page.evaluate(key => { fixture.wrong = key; }, field);
      await button.click();
      await page.waitForFunction(() => !document.querySelector('#messageThread [data-chat-id] button').disabled);
      assert.equal(await image.getAttribute('src'), null, 'Reject mismatched ' + field);
    }
    await page.evaluate(() => { fixture.wrong = null; });
    await open();
    assert.equal(await page.evaluate(() => fixture.reads.length), 4);
  });
}
