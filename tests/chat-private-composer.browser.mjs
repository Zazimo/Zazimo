// Exercise the private composer with browser codecs and an in-memory mailbox.
// Every request is fulfilled by this test or blocked. No accounts are required.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const origin = 'https://composer.invalid';
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  .replace(/const API="[^"]+";/, 'const API="' + origin + '";')
  .replace(/const KEY="[^"]+";/, 'const KEY="synthetic";');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const errors = [], sends = [];
  page.setDefaultTimeout(7500);
  page.on('pageerror', err => errors.push(err.message));
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
    if (!url.pathname.startsWith('/rest/v1/')) return route.abort();
    if (req.method() === 'POST' && ['/rest/v1/direct_messages', '/rest/v1/rpc/send_chat_photo'].includes(url.pathname)) {
      sends.push({ path: url.pathname, data: req.postDataJSON() });
    }
    return route.fulfill({ json: [] });
  });
  await page.clock.install();
  await page.goto(origin + '/');
  const metrics = await page.evaluate(async () => {
    session = { user: { id: 'alice' }, access_token: 'fixture' };
    document.querySelector('#messagesPanel').classList.remove('hidden');
    document.querySelector('#messageRecipient').replaceChildren(new Option('Bob', 'bob'));
    document.querySelector('#messageBody').value = 'Caption';

    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1200;
    const ctx = canvas.getContext('2d');
    const data = ctx.createImageData(1200, 1200);
    const pixels = new Uint32Array(data.data.buffer);
    let state = 123456;
    for (let i = 0; i < pixels.length; i++) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      pixels[i] = state | 0xff000000;
    }
    ctx.putImageData(data, 0, 0);
    const lengths = [0.8, 0.55].map(q => canvas.toDataURL('image/jpeg', q).split(',')[1].length);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    canvas.width = 32;
    canvas.height = 24;
    const small = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    window.selectPhoto = (image = small) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([image], 'photo.png', { type: 'image/png' }));
      const picker = document.querySelector('#chatPhotoInput');
      picker.files = transfer.files;
      picker.dispatchEvent(new Event('change', { bubbles: true }));
    };
    window.selectDense = () => selectPhoto(blob);
    selectDense();
    return { lengths, size: blob.size };
  });
  assert.ok(metrics.size <= 8388608 && metrics.lengths.every(n => n > 700000), JSON.stringify(metrics));
  console.log('Private composer, full-size JPEG lengths:', metrics.lengths);
  await page.waitForFunction(() => !preparingChatPhoto);
  const preview = page.locator('#chatPhotoPreview');
  assert.equal(await preview.evaluate(img => img.hidden), false, 'A dense valid photo should be resized, not rejected');
  const result = await preview.evaluate(async img => {
    await img.decode();
    return { width: img.naturalWidth, height: img.naturalHeight, size: img.src.split(',')[1].length };
  });
  assert.ok(result.width > 0 && result.width < 1200 && result.width === result.height && result.size <= 700000);
  console.log('Private preview after resizing:', result);
  const submit = async () => {
    await page.evaluate(() => document.querySelector('#messageForm').requestSubmit());
    await page.waitForFunction(() => !messageSendPending);
  };
  await submit();
  assert.equal(sends.length, 1);
  assert.equal(sends[0].path, '/rest/v1/rpc/send_chat_photo');
  assert.equal(sends[0].data.target, 'bob');
  assert.ok(sends[0].data.picture.startsWith('/9j/') && sends[0].data.picture.length === result.size);

  // Simulate a decoder that ignores cancellation. Its late bitmap must not
  // replace a subsequent selection or send the caption without the photo.
  await page.evaluate(() => {
    document.querySelector('#messageBody').value = 'Keep this text';
    const decode = window.createImageBitmap.bind(window);
    window.createImageBitmap = (...args) => {
      window.createImageBitmap = decode;
      return new Promise(resolve => {
        window.finishOld = async () => {
          window.oldBitmap = await decode(...args);
          resolve(oldBitmap);
        };
      });
    };
    selectDense();
  });
  await page.waitForFunction(() => typeof window.finishOld === 'function');
  await submit();
  assert.equal(sends.length, 1);
  await page.clock.fastForward(20001);
  assert.equal(await page.evaluate(() => !preparingChatPhoto && chatPhotoFailed), true, 'A stalled decoder must time out');
  await submit();
  assert.equal(sends.length, 1);
  assert.equal(await page.locator('#messageBody').inputValue(), 'Keep this text');
  await page.evaluate(() => selectPhoto());
  await page.waitForFunction(() => !preparingChatPhoto);
  const retry = await preview.getAttribute('src');
  assert.ok(retry?.startsWith('data:image/jpeg;base64,/9j/'));
  await page.evaluate(() => finishOld());
  await page.waitForFunction(() => oldBitmap.width === 0);
  assert.equal(await preview.getAttribute('src'), retry, 'A late decode cannot replace the retry');
  assert.equal(await page.locator('#messageBody').inputValue(), 'Keep this text');
  await submit();
  assert.equal(sends.length, 2);
  assert.equal(sends[1].path, '/rest/v1/rpc/send_chat_photo');
  assert.equal(sends[1].data.picture, retry.split(',')[1]);
  assert.ok(sends[1].data.caption.endsWith('Keep this text'));

  await page.evaluate(() => {
    document.querySelector('#messageBody').value = 'Only after discard';
    selectPhoto(new Blob(['broken PNG'], { type: 'image/png' }));
  });
  await page.waitForFunction(() => !preparingChatPhoto && chatPhotoFailed);
  await submit();
  assert.equal(sends.length, 2);
  await page.evaluate(() => document.querySelector('#chatPhotoRemove').click());
  await submit();
  assert.equal(sends.length, 3);
  assert.equal(sends[2].path, '/rest/v1/direct_messages');
  assert.equal(sends[2].data.body, 'Only after discard');
  assert.deepEqual(errors, []);
  console.log('Private decoder timeout, retry and explicit text-only discard passed');
} finally { await browser.close(); }
