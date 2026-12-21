// Exercise the real composer, 10 s poll and image observers. All responses are
// synthetic, including the deliberately stalled reads. No Supabase access.
const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { test, before, after } = require("node:test");
const { chromium } = require("playwright");

const origin = "https://event-chat.test";
let browser, html, png;
before(async () => {
  const { fixtures } = await import("../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs");
  png = fixtures.png[1];
  const source = await readFile("index.html", "utf8");
  assert.equal(source.split("const eventPhotoGatewayEnabled=false;").length, 2);
  html = source.replace("const eventPhotoGatewayEnabled=false;", "const eventPhotoGatewayEnabled=true;")
    .replace(/const API="[^"]+";/, 'const API="' + origin + '";')
    .replace(/const KEY="[^"]+";/, 'const KEY="synthetic-key";');
  browser = await chromium.launch();
});
after(async () => browser?.close());

async function thread(t, width, delayPhoto = false, mixed = false) {
  const page = await browser.newPage({ viewport: { width, height: 844 }, serviceWorkers: "block" });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(4000);
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: html });
    if (/^\/supabase\/drafts\/event-attachment-upload\/(gallery-photo-client|photo-preflight|photo-privacy)\.mjs$/.test(url.pathname))
      return route.fulfill({ contentType: "text/javascript", path: url.pathname.slice(1) });
    return route.abort();
  });
  await page.goto(origin);
  await page.clock.install();
  await page.evaluate(({ png, delayPhoto, mixed }) => {
    const user = crypto.randomUUID(), event = crypto.randomUUID(), author = crypto.randomUUID(), id = crypto.randomUUID();
    const row = { id, author_id: author, body: "Hike", created_at: new Date().toISOString(), event_chat_photos: { message_id: id } };
    currentLanguage = "sk";
    session = { user: { id: user }, access_token: "test-session" };
    participants = [{ event_id: event, user_id: user }];
    const state = window.fixture = { rows: [row], attendance: participants, reads: 0, pins: 0, posts: 0, revoked: [] };
    const organizer = mixed ? crypto.randomUUID() : author;
    if (mixed) state.rows.push({ id: crypto.randomUUID(), author_id: organizer, body: "Meeting point",
      created_at: new Date(Date.now() - 60_000).toISOString() });
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = url => { state.revoked.push(url); revoke(url); };
    // These reads intentionally ignore cancellation, allowing a late response
    // to race with an account switch or an expired refresh.
    window.fetch = async (input, options = {}) => {
      const url = new URL(input);
      if (url.origin !== location.origin) throw Error("Unexpected origin");
      if (url.pathname === "/rest/v1/event_participants") return Response.json(state.attendance);
      if (url.pathname === "/rest/v1/events" && url.searchParams.has("id"))
        return Response.json([{ id: event, organizer_id: organizer }]);
      if (url.pathname === "/rest/v1/event_coordinators") {
        if (state.coordinator) state.checkedCoordinator = true;
        return Response.json(state.coordinator ? [{ event_id: event, user_id: user }] : []);
      }
      if (url.pathname === "/rest/v1/user_blocks") return Response.json(state.blocked ? [{ blocked_id: author }] : []);
      if (url.pathname === "/rest/v1/event_chat_messages")
        return Response.json(url.searchParams.has("id") ? [row] : state.rows);
      if (url.pathname === "/rest/v1/event_chat_pins") {
        state.pins++;
        if (state.stallPins) {
          state.stallPins = false;
          state.pinSignal = options.signal;
          await new Promise(resolve => state.resumePins = resolve);
        }
        if (mixed) return Response.json([{ message_id: id }]);
      }
      if (url.pathname === "/rest/v1/event_chat_photos") {
        if (++state.reads === 1 && delayPhoto) {
          state.photoSignal = options.signal;
          await new Promise(resolve => state.resumePhoto = resolve);
        }
        return Response.json([{ message_id: id, mime: "image/png", image_base64: png }]);
      }
      if (url.pathname === "/event-chat-photos/" + event + "/photo.webp" && options.method === "POST") {
        state.posts++;
        const requestId = new Headers(options.headers).get("x-zazimo-request-id");
        if (state.rateLimited) {
          state.firstKey = requestId;
          return Response.json({ error: "chat_rate_limit" }, { status: 429 });
        }
        state.lastKey = requestId;
        if (state.stallPost) {
          state.postSignal = options.signal;
          await new Promise(resolve => state.resumePost = resolve);
        }
        state.caption = decodeURIComponent(new Headers(options.headers).get("x-zazimo-caption"));
        return Response.json({ id: crypto.randomUUID(), author_id: user, event_id: event }, {status:201});
      }
      return Response.json([]);
    };
    openEventChat({ id: event, name: "Synthetic chat", organizer_id: organizer });
  }, { png, delayPhoto, mixed });
  const dialog = page.locator("dialog[data-event-chat]");
  const select = async () => {
    await dialog.locator("input[data-chat-file]").setInputFiles({
      name: "Hike.png", mimeType: "image/png", buffer: Buffer.from(png, "base64")
    });
    await dialog.getByAltText("Náhľad fotky", { exact: true }).waitFor();
  };
  const visible = () => page.waitForFunction(() => document.querySelector("img[data-event-chat-photo]")?.naturalWidth === 3);
  if (delayPhoto) await page.waitForFunction(() => !!fixture.resumePhoto);
  else await visible();
  return { page, dialog, select, visible };
}

for (const width of [390, 1280]) {
  test("rate limit keeps the photo and caption for an explicit retry at " + width, async t => {
    const { page, dialog, select } = await thread(t, width);
    await select();
    const preview = dialog.locator("form img"), before = await preview.getAttribute("src");
    const send = dialog.locator("button[type=submit]"), input = dialog.locator("textarea");
    await input.fill("Výlet");
    await page.evaluate(() => { fixture.rateLimited = true; });
    await send.click();
    await dialog.getByText(/Priveľa správ/).waitFor();
    assert.equal(await preview.getAttribute("src"), before);
    assert.equal(await input.inputValue(), "Výlet");
    assert.ok(await send.isEnabled());
    await page.clock.fastForward(61_000);
    assert.equal(await page.evaluate(() => fixture.posts), 1, "No automatic retry");
    await page.evaluate(() => { fixture.rateLimited = false; });
    await send.click();
    await preview.waitFor({state:"hidden"});
    assert.deepEqual(await page.evaluate(() => [
      fixture.posts, !!fixture.firstKey && fixture.lastKey === fixture.firstKey, fixture.caption,
    ]), [2,true,"Výlet"]);
  });

  test("500-character caption counts emoji once and preserves failed drafts at " + width, async t => {
    const { page, dialog, select } = await thread(t, width);
    await select();
    const input = dialog.locator("textarea");
    const send = dialog.getByRole("button", { name: "Odoslať", exact: true });
    const caption = "📷š".repeat(250);
    await input.fill(caption + "a");
    await send.click();
    await dialog.getByText(/najviac 500 znakov/).waitFor();
    assert.equal(await page.evaluate(() => fixture.posts), 0);
    assert.equal(await input.inputValue(), caption + "a");
    assert.ok(await dialog.getByAltText("Náhľad fotky").isVisible());
    await input.fill(caption);
    await send.click();
    await page.waitForFunction(() => fixture.posts === 1);
    assert.equal(await page.evaluate(() => fixture.caption), caption);
    assert.equal(await input.inputValue(), "");
  });

  test("unchanged poll lets a slow visible photo finish at " + width, async t => {
    const { page, visible } = await thread(t, width, true);
    await page.clock.fastForward(10_050);
    await page.waitForFunction(() => fixture.pins >= 2);
    assert.equal(await page.evaluate(() => fixture.photoSignal.aborted), false);
    await page.evaluate(() => fixture.resumePhoto());
    await visible();
    assert.equal(await page.evaluate(() => fixture.reads), 1);
  });

  test("confirmed send unlocks before stalled pins and the poll recovers at " + width, async t => {
    const { page, dialog, select } = await thread(t, width);
    await select();
    await page.evaluate(() => { fixture.stallPins = true; });
    await dialog.getByRole("button", { name: "Odoslať", exact: true }).click();
    await page.waitForFunction(() => !!fixture.resumePins);
    const input = dialog.locator("textarea");
    assert.equal(await input.isEditable(), true);
    assert.equal(await dialog.locator("button[type=submit]").isEnabled(), true);
    await input.fill("Next draft");
    await page.clock.fastForward(15_100);
    await page.waitForFunction(() => fixture.pinSignal?.aborted);
    await page.evaluate(() => { fixture.rows = []; fixture.resumePins(); });
    await page.clock.fastForward(10_050);
    await page.waitForFunction(() => fixture.pins >= 3 && !document.querySelector("img[data-event-chat-photo]"));
    assert.equal(await input.inputValue(), "Next draft");
    assert.equal(await page.evaluate(() => fixture.posts), 1);
  });

  test("revoked photo disappears even while a secondary read stalls at " + width, async t => {
    const { page, dialog } = await thread(t, width);
    const old = await dialog.locator("img[data-event-chat-photo]").getAttribute("src");
    assert.match(old, /^blob:/);
    await page.evaluate(() => { fixture.rows = []; fixture.stallPins = true; });
    await page.clock.fastForward(10_050);
    await page.waitForFunction(() => !!fixture.resumePins);
    assert.equal(await page.evaluate(src => fixture.revoked.includes(src), old), true);
    assert.equal(await dialog.locator("img[data-event-chat-photo][src]").count(), 0);
    assert.equal(await dialog.locator("article").count(), 0);
    await page.evaluate(() => fixture.resumePins());
  });

  test("confirmed attendance loss cancels photo reads and upload before delayed replies at " + width, async t => {
    const { page, dialog, select } = await thread(t, width, true);
    await select();
    const draft = await dialog.locator("form img").getAttribute("src");
    assert.match(draft, /^blob:/);
    await page.evaluate(() => { fixture.stallPost = fixture.stallPins = true; });
    await dialog.locator("button[type=submit]").click();
    await page.waitForFunction(() => !!fixture.resumePost);
    await page.clock.fastForward(10_050);
    await page.waitForFunction(() => !!fixture.resumePins);
    await page.evaluate(async () => {
      fixture.previous = document.querySelector("img[data-event-chat-photo]");
      fixture.attendance = [];
      await refreshParticipants();
    });
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual(await page.evaluate(url => [
      participants.length, fixture.photoSignal.aborted, fixture.pinSignal.aborted,
      fixture.postSignal.aborted, fixture.revoked.includes(url),
    ], draft), [0, true, true, true, true]);
    await page.evaluate(() => { fixture.resumePhoto(); fixture.resumePins(); fixture.resumePost(); });
    assert.deepEqual(await page.evaluate(() => [fixture.previous.hasAttribute("src"), fixture.reads, fixture.posts]), [false, 1, 1]);
  });

  test("coordinator access survives attendance removal at " + width, async t => {
    const { page, dialog, visible } = await thread(t, width);
    await page.evaluate(async () => {
      fixture.attendance = [];
      fixture.coordinator = true;
      await refreshParticipants();
    });
    await page.waitForFunction(() => fixture.checkedCoordinator);
    await page.clock.fastForward(10_050);
    await page.waitForFunction(() => fixture.pins >= 2);
    await visible();
    assert.ok(await dialog.isVisible());
    assert.equal(await page.evaluate(() => participants.length), 0);
  });

  test("blocking the organizer closes the chat and cancels the photo at " + width, async t => {
    const { page, dialog } = await thread(t, width, true);
    await page.evaluate(async () => {
      fixture.previous = document.querySelector("img[data-event-chat-photo]");
      fixture.blocked = true;
      await loadBlocks();
    });
    await dialog.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => fixture.photoSignal.aborted), true);
    await page.evaluate(() => fixture.resumePhoto());
    assert.equal(await page.evaluate(() => fixture.previous.hasAttribute("src")), false);
  });

  for (const delay of [true, false]) {
    const mode = delay ? "pending" : "visible";
    test("block clears a " + mode + " photo, caption and pin without losing other authors at " + width, async t => {
      const { page, dialog, visible } = await thread(t, width, delay, true);
      assert.equal(await dialog.getByText("Hike", { exact: true }).count(), 2);
      const old = await dialog.locator("img[data-event-chat-photo]").getAttribute("src");
      if (!delay) assert.match(old, /^blob:/);
      await page.evaluate(() => { fixture.stallPins = true; });
      await page.clock.fastForward(10_050);
      await page.waitForFunction(() => !!fixture.resumePins);
      // The block list has already caught up while this timeline still returns
      // the old rows. Neither its delayed pin nor the next poll may reveal them.
      const retired = await page.evaluate(async url => {
        fixture.previous = document.querySelector("img[data-event-chat-photo]");
        fixture.blocked = true;
        await loadBlocks();
        return [blockedIds.includes(fixture.rows[0].author_id),
          url ? fixture.revoked.includes(url) : fixture.photoSignal.aborted];
      }, old);
      assert.deepEqual(retired, [true, true]);
      const check = async () => {
        assert.equal(await dialog.getByText("Hike", { exact: true }).count(), 0);
        assert.equal(await dialog.locator("img[data-event-chat-photo]").count(), 0);
        await dialog.getByText("Meeting point", { exact: true }).waitFor();
      };
      await check();
      await page.evaluate(() => { fixture.resumePhoto?.(); fixture.resumePins(); });
      await page.clock.fastForward(10_050);
      await check();
      assert.deepEqual(await page.evaluate(() => [fixture.previous.hasAttribute("src"), fixture.reads]), [false, 1]);
      await page.evaluate(async () => { fixture.blocked = false; await loadBlocks(); });
      await page.clock.fastForward(10_050);
      await visible();
      assert.equal(await page.evaluate(() => fixture.reads), 2, "Unblocking needs a fresh photo read");
    });
  }

  test("hidden page ignores late bytes and loads a fresh photo on return at " + width, async t => {
    const { page, dialog, visible } = await thread(t, width, true);
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
      fixture.resumePhoto();
    });
    assert.equal(await page.evaluate(() => fixture.photoSignal.aborted), true);
    await page.clock.fastForward(10_050);
    assert.equal(await dialog.locator("img[data-event-chat-photo][src]").count(), 0);
    assert.equal(await page.evaluate(() => fixture.reads), 1);
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await visible();
    assert.equal(await page.evaluate(() => fixture.reads), 2);
  });

  test("session change revokes the draft and discards late photo bytes at " + width, async t => {
    const { page, dialog, select } = await thread(t, width, true);
    await select();
    const preview = await dialog.getByAltText("Náhľad fotky").getAttribute("src");
    assert.match(preview, /^blob:/);
    await page.evaluate(async () => {
      fixture.previous = document.querySelector("img[data-event-chat-photo]");
      await setSession(null);
      fixture.resumePhoto();
    });
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual(await page.evaluate(url => [
      fixture.revoked.includes(url), fixture.photoSignal.aborted, fixture.previous.hasAttribute("src"), fixture.posts,
    ], preview), [true, true, false, 0]);
  });
}
