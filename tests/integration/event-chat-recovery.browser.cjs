// Exercise the real composer, 10 s poll and image observers. All responses are
// synthetic, including the deliberately stalled reads. No Supabase access.
const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { test, before, after } = require("node:test");
const { chromium } = require("playwright");

const origin = "https://event-chat.test";
const backend = "https://synthetic-storage.invalid";
const missingRelationship = {
  status: 400, code: "PGRST200",
  message: "Could not find a relationship between 'event_chat_messages' and 'event_chat_photos' in the schema cache",
};
const hostedSwitch = 'const eventChatPhotoGatewayOrigin="";';
let browser, html, standard, png;
before(async () => {
  const { fixtures } = await import("../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs");
  png = fixtures.png[1];
  const source = await readFile("index.html", "utf8");
  assert.equal(source.split("const eventPhotoGatewayEnabled=false;").length, 2);
  assert.equal(source.split(hostedSwitch).length, 2);
  standard = source.replace(/const API="[^"]+";/, 'const API="' + backend + '";')
    .replace(/const KEY="[^"]+";/, 'const KEY="synthetic-key";');
  html = source.replace("const eventPhotoGatewayEnabled=false;", "const eventPhotoGatewayEnabled=true;")
    .replace(/const API="[^"]+";/, 'const API="' + origin + '";')
    .replace(/const KEY="[^"]+";/, 'const KEY="synthetic-key";');
  browser = await chromium.launch();
});
after(async () => browser?.close());

async function thread(t, width, delayPhoto = false, mixed = false, pin = null, language = "sk") {
  const local = pin === null;
  const build = local ? html : standard.replace(hostedSwitch, 'const eventChatPhotoGatewayOrigin="' + pin + '";');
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
    if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: build });
    if (/^\/supabase\/drafts\/event-attachment-upload\/(gallery-photo-client|photo-preflight|photo-privacy)\.mjs$/.test(url.pathname))
      return route.fulfill({ contentType: "text/javascript", path: url.pathname.slice(1) });
    return route.abort();
  });
  await page.goto(origin);
  await page.clock.install();
  await page.evaluate(({ png, delayPhoto, mixed, backend, language }) => {
    const user = crypto.randomUUID(), event = crypto.randomUUID(), author = crypto.randomUUID(), id = crypto.randomUUID();
    const row = { id, author_id: author, body: "Hike", created_at: new Date().toISOString(), event_chat_photos: { message_id: id } };
    currentLanguage = language;
    session = { user: { id: user }, access_token: "test-session" };
    participants = [{ event_id: event, user_id: user }];
    const state = window.fixture = { rows: [row], writes: [], event, attendance: participants, reads: 0,
      pins: 0, posts: 0, textPosts: 0, timelineReads: [], revoked: [] };
    const organizer = mixed ? crypto.randomUUID() : author;
    if (mixed) state.rows.push({ id: crypto.randomUUID(), author_id: organizer, body: "Meeting point",
      created_at: new Date(Date.now() - 60_000).toISOString() });
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = url => { state.revoked.push(url); revoke(url); };
    // These reads intentionally ignore cancellation, allowing a late response
    // to race with an account switch or an expired refresh.
    window.fetch = async (input, options = {}) => {
      const url = new URL(input);
      if (options.method === "POST") {
        const { credentials, redirect, mode } = options;
        state.writes.push({ url: url.href, credentials, redirect, mode,
          headers: Object.fromEntries(new Headers(options.headers)) });
      }
      if (![location.origin, backend].includes(url.origin)) throw Error("Unexpected origin");
      if (url.pathname === "/rest/v1/rpc/my_event_chat_photo_quota")return Response.json({used:0,max_photos:5});
      if (url.pathname === "/auth/v1/token") {
        if (state.stallRefresh) await new Promise(resolve => state.resumeRefresh = resolve);
        return Response.json({
          user: { id: user }, access_token: "rotated", refresh_token: "new-refresh", expires_in: 3600,
        });
      }
      if (url.pathname === "/rest/v1/event_participants") return Response.json(state.attendance);
      if (url.pathname === "/rest/v1/events" && url.searchParams.has("id"))
        return Response.json([{ id: event, organizer_id: organizer }]);
      if (url.pathname === "/rest/v1/event_coordinators") {
        if (state.stallCoordinator && url.searchParams.has("user_id"))
          await new Promise(resolve => state.resumeCoordinator = resolve);
        if (state.coordinator) state.checkedCoordinator = true;
        return Response.json(state.coordinator ? [{ event_id: event, user_id: user }] : []);
      }
      if (url.pathname === "/rest/v1/user_blocks") return Response.json(state.blocked ? [{ blocked_id: author }] : []);
      if (url.pathname === "/rest/v1/event_chat_messages") {
        if (options.method === "POST") {
          state.textPosts++;
          state.textBody = JSON.parse(options.body);
          if (state.denyText) return Response.json({ message: "Permission denied" }, { status: 403 });
          return Response.json([]);
        }
        state.query = url.searchParams.get("select");
        if (!url.searchParams.has("id")) {
          state.timelineReads.push(Object.fromEntries(url.searchParams));
          const embedded = state.query.includes("event_chat_photos");
          if (embedded && state.failEmbed) {
            const { status, code, message } = state.failEmbed;
            return Response.json({ code, message }, { status });
          }
          if (!embedded && state.stallFallback) {
            state.fallbackSignal = options.signal;
            await new Promise(resolve => state.resumeFallback = resolve);
          }
          if (state.stallTimeline) await new Promise(resolve => state.resumeTimeline = resolve);
          if (state.denyTimeline) {
            state.timelineDenied = true;
            return Response.json({ message: "Permission denied" }, { status: state.denyTimeline });
          }
          if (!embedded) return Response.json(state.rows.map(({ event_chat_photos, ...text }) => text));
        }
        return Response.json(url.searchParams.has("id") ? [row] : state.rows);
      }
      // Notification refreshes also read this table. Only the current chat's
      // own pin query belongs to the timeline and can be stalled with it.
      if (url.pathname === "/rest/v1/event_chat_pins" && (options.method || "GET") === "GET" &&
          url.searchParams.get("event_id") === "eq." + event && url.searchParams.get("select") === "message_id") {
        state.pins++;
        if (state.stallPins) {
          state.stallPins = false;
          state.pinSignal = options.signal;
          await new Promise(resolve => state.resumePins = resolve);
        }
        if (mixed && state.rows.includes(row)) return Response.json([{ message_id: id }]);
      }
      if (url.pathname === "/rest/v1/event_chat_photos") {
        state.lastRead = [url.origin, options.method || "GET", url.searchParams.get("message_id"), options.cache];
        if ((++state.reads === 1 && delayPhoto) || state.stallPhoto) {
          state.photoSignal = options.signal;
          await new Promise(resolve => state.resumePhoto = resolve);
        }
        if (state.photoError) return Response.json({ message: "Photo read failed" }, { status: state.photoError });
        if (state.missingPhoto) return Response.json([]);
        if (state.changedPhoto) {
          const bytes = atob(png);
          const changed = bytes.slice(0, -1) + String.fromCharCode(bytes.charCodeAt(bytes.length - 1) ^ 1);
          return Response.json([{ message_id: id, mime: "image/png", image_base64: btoa(changed) }]);
        }
        return Response.json([{ message_id: id, mime: "image/png", image_base64: png, ...state.photoOverride }]);
      }
      if (url.pathname === "/event-chat-photos/" + event + "/photo.webp" && options.method === "POST") {
        state.posts++;
        if (state.denyPost) return Response.json({ error: "membership_required" }, { status: 403 });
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
  }, { png, delayPhoto, mixed, backend, language });
  const dialog = page.locator("dialog[data-event-chat]");
  const select = async () => {
    await dialog.locator("input[data-chat-file]").setInputFiles({
      name: "Hike.png", mimeType: "image/png", buffer: Buffer.from(png, "base64")
    });
    await dialog.getByAltText("Náhľad fotky", { exact: true }).waitFor();
  };
  const visible = () => page.waitForFunction(() => document.querySelector("img[data-event-chat-photo]")?.naturalWidth === 3);
  if (!local && pin !== origin) await dialog.locator("article").first().waitFor();
  else if (delayPhoto) await page.waitForFunction(() => !!fixture.resumePhoto);
  else await visible();
  return { page, dialog, select, visible };
}

for (const [language, refresh, mute] of [
  ["de", "Aktualisieren", "Chat stummschalten"],
  ["sk", "Obnoviť", "Stíšiť čet"],
  ["cs", "Obnovit", "Ztlumit chat"],
  ["en", "Refresh", "Mute chat"],
  ["pl", "Odśwież", "Wycisz czat"],
  ["hu", "Frissítés", "Csevegés némítása"],
  ["fr", "Actualiser", "Mettre le chat en sourdine"],
  ["es", "Actualizar", "Silenciar chat"],
]) {
  test("chat refresh and mute controls in " + language, async t => {
    const { dialog } = await thread(t, 390, false, false, "", language);
    for (const name of [refresh, mute]) {
      const button = dialog.getByRole("button", { name, exact: true });
      await button.waitFor({ state: "visible" });
      assert.ok(await button.isEnabled());
    }
  });
}

for (const pin of ["", "https://other.invalid", "http://event-chat.test"]) {
  test("chat upload disabled for " + (pin || "default build"), async t => {
    const { page, dialog } = await thread(t, 390, false, false, pin);
    assert.equal(await dialog.locator("input[data-chat-file]").count(), 0);
    assert.equal(await page.evaluate(() => fixture.query.includes("event_chat_photos")), false);
    assert.equal(await page.evaluate(async () => {
      fixture.writes = [];
      try { await api("/event-chat-photos/" + fixture.event + "/photo.webp", { method:"POST" }); }
      catch { return fixture.writes.length === 0; }
      return false;
    }), true);
  });
}

test("chat opt-in leaves the gallery on its original Storage route", async t => {
  const { page, dialog } = await thread(t, 390, false, false, origin);
  await dialog.getByRole("button", { name: "Fotogaléria", exact: true }).click();
  const gallery = page.locator("dialog[data-event-files]");
  await gallery.locator("input[type=file]").setInputFiles({
    name: "Gallery.png", mimeType: "image/png", buffer: Buffer.from(png, "base64")
  });
  await gallery.getByRole("button", { name: "Nahrať súbor", exact: true }).click();
  await gallery.getByText("Súbor je uložený.", { exact: true }).waitFor();
  const transfers = await page.evaluate(() => fixture.writes.filter(r => r.headers["content-type"]?.startsWith("image/")));
  assert.equal(transfers.length, 1);
  assert.ok(transfers[0].url.startsWith(backend + "/storage/v1/object/event-attachments/"));
  assert.equal(transfers[0].headers["content-type"], "image/png");
  assert.equal(transfers[0].headers.apikey, "synthetic-key");
});

for (const failure of ["denied", "missing", "changed bytes", "wrong message", "wrong MIME", "invalid bytes", "attendance lost"]) {
  test("chat download discards a cached preview and rejects a fresh response after " + failure, async t => {
    const { page, dialog } = await thread(t, 390, false, false, origin);
    const button = dialog.locator("[data-chat-download]");
    const image = dialog.locator("img[data-event-chat-photo]");
    const old = await image.getAttribute("src");
    let downloads = 0;
    page.on("download", () => downloads++);
    await page.evaluate(failure => {
      fixture.stallPhoto = true;
      fixture.photoError = failure === "denied" ? 403 : null;
      fixture.missingPhoto = failure === "missing";
      fixture.changedPhoto = failure === "changed bytes";
      if (failure === "wrong message") fixture.photoOverride = { message_id: crypto.randomUUID() };
      if (failure === "wrong MIME") fixture.photoOverride = { mime: "image/webp" };
      if (failure === "invalid bytes") fixture.photoOverride = { image_base64: btoa("<html>error</html>") };
      fixture.handoffs = 0;
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (this.hasAttribute("download")) fixture.handoffs++;
        return click.call(this);
      };
    }, failure);
    await button.click();
    await page.waitForFunction(() => !!fixture.resumePhoto);
    assert.ok(await button.isDisabled());
    if (failure === "attendance lost") {
      await page.evaluate(async () => { fixture.attendance = []; await refreshParticipants(); });
      await dialog.waitFor({ state: "detached" });
      assert.equal(await page.evaluate(() => fixture.photoSignal.aborted), true);
    }
    await page.evaluate(() => fixture.resumePhoto());
    await page.clock.fastForward(250);
    assert.deepEqual(await page.evaluate(() => [fixture.reads, fixture.handoffs]), [2, 0]);
    assert.equal(downloads, 0);
    assert.equal(await page.evaluate(url => fixture.revoked.includes(url), old), true);
    if (failure !== "attendance lost") {
      assert.equal(await image.getAttribute("src"), null);
      assert.ok(await button.isHidden());
      await page.evaluate(() => { fixture.stallPhoto = false; });
      await page.clock.fastForward(10_050);
      await page.waitForFunction(() => fixture.pins >= 2);
      assert.equal(await image.getAttribute("src"), null, "A poll cannot restore a denied preview from cache");
      assert.ok(await button.isHidden());
      assert.equal(await page.evaluate(() => fixture.reads), 2);
      await page.evaluate(() => {
        fixture.photoError = null;
        fixture.missingPhoto = fixture.changedPhoto = false;
        fixture.photoOverride = null;
      });
      await dialog.getByRole("button", { name: "Znova načítať náhľad", exact: true }).click();
      await button.waitFor();
      assert.equal(await page.evaluate(() => fixture.reads), 3, "Retry must not reuse the evicted photo");
      assert.notEqual(await image.getAttribute("src"), old);
      assert.equal(downloads, 0, "Retrying a preview must not save a file");
    }
  });
}

test("hosted photo fallback cancels a stale download, keeps text and draft, then recovers on refresh", async t => {
  const { page, dialog, select, visible } = await thread(t, 390, false, true, origin);
  const refresh = dialog.getByRole("button", { name: "Obnoviť", exact: true });
  const photo = dialog.locator("img[data-event-chat-photo]"), old = await photo.getAttribute("src");
  const input = dialog.locator("textarea"), preview = dialog.locator("form img");
  const picker = dialog.locator("input[data-chat-file]"), alert = dialog.locator("[data-chat-photo-unavailable]");
  await select();
  const draft = await preview.getAttribute("src");
  await input.fill("Na vrchole");
  let downloads = 0;
  page.on("download", () => downloads++);
  await page.evaluate(() => { fixture.stallPhoto = true; });
  await dialog.locator("[data-chat-download]").click();
  await page.waitForFunction(() => !!fixture.resumePhoto);
  await page.evaluate(failure => {
    fixture.failEmbed = failure;
    fixture.stallFallback = true;
    // A changed caption and text message prove we got a new list and pin.
    fixture.rows[0].body = "Nová trasa";
    fixture.rows[1].body = "Nové miesto";
  }, missingRelationship);
  await refresh.click();
  await page.waitForFunction(() => !!fixture.resumeFallback);
  assert.ok(await alert.isHidden(), "Wait for the text read before advertising text chat");
  const [first, failed, reduced, ...extra] = await page.evaluate(() => fixture.timelineReads);
  assert.deepEqual(failed, first);
  assert.match(first.select, /,event_chat_photos\(message_id\)$/);
  assert.deepEqual(reduced, { ...first, select: "id,author_id,body,created_at" });
  assert.equal(extra.length, 0);
  assert.deepEqual(await page.evaluate(url => [
    fixture.revoked.includes(url), fixture.photoSignal.aborted,
  ], old), [true, true], "Retire old bytes before the text response arrives");
  assert.equal(await dialog.locator("img[data-event-chat-photo][src]").count(), 0);
  await page.evaluate(() => {
    fixture.stallPhoto = fixture.stallFallback = false;
    fixture.resumePhoto();
    fixture.resumeFallback();
  });
  await alert.waitFor();
  await dialog.getByText("Nové miesto", { exact: true }).waitFor();
  assert.equal(await dialog.getByText("Nová trasa", { exact: true }).count(), 2);
  assert.equal(await dialog.locator("[data-chat-download]").count(), 0);
  assert.ok(await picker.isDisabled());
  assert.ok(await dialog.locator('button[aria-label="Pridať fotku"]').isDisabled());
  assert.ok(await input.isEditable());
  // Form submission must never turn a selected photo's caption into a message.
  await dialog.locator("form").evaluate(form => form.requestSubmit());
  await page.clock.fastForward(250);
  assert.equal(await preview.getAttribute("src"), draft);
  assert.equal(await input.inputValue(), "Na vrchole");
  assert.deepEqual(await page.evaluate(() => [fixture.timelineReads.length, fixture.posts, fixture.textPosts]), [3, 0, 0]);
  assert.equal(downloads, 0);
  await page.evaluate(() => { fixture.failEmbed = null; });
  await refresh.click();
  await visible();
  assert.ok(await alert.isHidden());
  assert.ok(await picker.isEnabled());
  assert.notEqual(await photo.getAttribute("src"), old);
  assert.deepEqual(await page.evaluate(() => fixture.timelineReads.slice(3)), [first]);
  assert.deepEqual(await page.evaluate(url => [
    fixture.reads, fixture.posts, fixture.textPosts, fixture.revoked.includes(url),
  ], draft), [3, 0, 0, false]);
  await dialog.locator("button[type=submit]").click();
  await preview.waitFor({ state: "hidden" });
  assert.deepEqual(await page.evaluate(() => [fixture.posts, fixture.textPosts, fixture.caption]), [1, 0, "Na vrchole"]);
});

test("hosted photo fallback allows explicit text-only sending after removing the draft photo", async t => {
  const { page, dialog, select } = await thread(t, 1280, false, true, origin);
  await select();
  const input = dialog.locator("textarea");
  await input.fill("Ideme spolu");
  await page.evaluate(failure => { fixture.failEmbed = failure; }, missingRelationship);
  await page.clock.fastForward(10_050);
  await dialog.locator("[data-chat-photo-unavailable]").waitFor();
  await dialog.getByRole("button", { name: "Odstrániť fotku", exact: true }).click();
  assert.equal(await input.inputValue(), "Ideme spolu");
  assert.ok(await input.isEditable());
  assert.deepEqual(await page.evaluate(() => [fixture.posts, fixture.textPosts]), [0, 0]);
  await dialog.locator("button[type=submit]").click();
  await page.waitForFunction(() => fixture.textPosts === 1);
  assert.equal(await input.inputValue(), "");
  assert.deepEqual(await page.evaluate(() => [
    fixture.posts, fixture.textBody.event_id === fixture.event,
    fixture.textBody.author_id === session.user.id, fixture.textBody.body,
  ]), [0, true, true, "Ideme spolu"]);
});

test("hosted photo fallback polls text for 59 seconds then rechecks photos once at 60 without sending", async t => {
  const { page, dialog, select, visible } = await thread(t, 1280, false, true, origin);
  const caption = dialog.locator("textarea"), preview = dialog.locator("form img");
  await select();
  await caption.fill("Pri rozhľadni");
  const draft = await preview.getAttribute("src");
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await page.evaluate(failure => { fixture.failEmbed = failure; }, missingRelationship);
  await page.clock.fastForward(10_000);
  const notice = dialog.locator("[data-chat-photo-unavailable]");
  await notice.waitFor();
  const [first, failed, plain] = await page.evaluate(() => fixture.timelineReads);
  assert.deepEqual(failed, first);
  assert.equal(plain.select, "id,author_id,body,created_at");
  await page.evaluate(() => { fixture.failEmbed = null; });
  // Keep the 10-second poll cadence while advancing the monotonic clock.
  for (let tick = 0; tick < 5; tick++) await page.clock.fastForward(10_000);
  await page.clock.fastForward(9_000);
  assert.deepEqual(await page.evaluate(() => fixture.timelineReads.slice(3)), Array(5).fill(plain));
  assert.ok(await notice.isVisible());
  await page.clock.fastForward(1_000);
  await page.clock.resume();
  await visible();
  assert.deepEqual(await page.evaluate(() => fixture.timelineReads.slice(8)), [first]);
  assert.ok(await notice.isHidden());
  assert.equal(await caption.inputValue(), "Pri rozhľadni");
  assert.equal(await preview.getAttribute("src"), draft);
  assert.deepEqual(await page.evaluate(() => [fixture.posts, fixture.textPosts, fixture.reads]), [0, 0, 2]);
});

test("hosted photo fallback clears cached history and pins if the text read returns 403", async t => {
  const { page, dialog } = await thread(t, 390, false, true, origin);
  assert.equal(await dialog.getByText("Hike", { exact: true }).count(), 2);
  const old = await dialog.locator("img[data-event-chat-photo]").getAttribute("src");
  await page.evaluate(failure => {
    fixture.failEmbed = failure;
    fixture.denyTimeline = 403;
  }, missingRelationship);
  await page.clock.fastForward(10_050);
  await page.waitForFunction(() => fixture.timelineDenied);
  await assertPublishedChatCleared(dialog);
  assert.ok(await dialog.locator("[data-chat-photo-unavailable]").isHidden(),
    "Never promise that text works after the same account has been denied");
  const [first, failed, ...later] = await page.evaluate(() => fixture.timelineReads);
  assert.deepEqual(failed, first);
  assert.deepEqual(later, [{ ...first, select: "id,author_id,body,created_at" }]);
  assert.deepEqual(await page.evaluate(url => [
    fixture.revoked.includes(url), fixture.pins, fixture.reads,
  ], old), [true, 1, 1]);
});

test("hosted photo fallback ignores a late text response after attendance loss", async t => {
  const { page, dialog } = await thread(t, 390, false, true, origin);
  await page.evaluate(failure => {
    fixture.failEmbed = failure;
    fixture.stallFallback = true;
  }, missingRelationship);
  await page.clock.fastForward(10_050);
  await page.waitForFunction(() => !!fixture.resumeFallback);
  await page.evaluate(async () => { fixture.attendance = []; await refreshParticipants(); });
  await dialog.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => fixture.fallbackSignal.aborted), true);
  await page.evaluate(() => fixture.resumeFallback());
  await page.clock.fastForward(250);
  assert.equal(await dialog.count(), 0);
  assert.deepEqual(await page.evaluate(() => [
    fixture.timelineReads.length, fixture.pins, fixture.reads, fixture.posts, fixture.textPosts,
  ]), [3, 1, 1, 0, 0]);
});

for (const failure of [
  { ...missingRelationship, code: "PGRST100" },
  { ...missingRelationship, message: missingRelationship.message.replace("event_chat_photos", "event_chat_photos_archive") },
  ...[401, 403, 429, 500].map(status => ({ ...missingRelationship, status })),
]) {
  const reason = failure.message === missingRelationship.message ? failure.code : "a different relationship";
  test("hosted photo fallback never retries HTTP " + failure.status + " with " + reason, async t => {
    const { page, dialog } = await thread(t, 390, false, true, origin);
    await page.evaluate(failure => { fixture.failEmbed = failure; }, failure);
    await page.clock.fastForward(10_050);
    await dialog.getByText("Správy sa nepodarilo načítať.", { exact: true }).waitFor();
    const [first, ...later] = await page.evaluate(() => fixture.timelineReads);
    assert.deepEqual(later, [first]);
    assert.ok(await dialog.locator("[data-chat-photo-unavailable]").isHidden());
  });
}

async function assertPublishedChatCleared(dialog, retryFrame = false) {
  assert.equal(await dialog.locator("article").count(), 0);
  assert.equal(await dialog.locator("img[data-event-chat-photo]").count(), retryFrame ? 1 : 0);
  assert.equal(await dialog.getByText("Hike", { exact: true }).count(), 0);
  assert.equal(await dialog.getByText("Meeting point", { exact: true }).count(), 0);
  assert.ok(await dialog.locator(':scope > div.card').first().isHidden());
  if (retryFrame) {
    const tile = dialog.locator("[data-chat-tile]");
    assert.equal(await tile.count(), 1);
    assert.equal(await tile.locator("img").getAttribute("src"), null);
    assert.ok(await tile.getByRole("button", { name: "Znova načítať náhľad", exact: true }).isVisible());
    assert.ok(await tile.locator("[data-chat-download]").isHidden());
  }
}

for (const action of ["preview", "save"]) {
  for (const response of [401, 403, "empty result", 503]) {
    test("mobile photo " + action + " handles " + response + " during a pending pin read", async t => {
      const { page, dialog, select } = await thread(t, 390, action === "preview", true, origin);
      const image = dialog.locator("img[data-event-chat-photo]"), save = dialog.locator("[data-chat-download]");
      const old = await image.getAttribute("src");
      assert.equal(await dialog.getByText("Hike", { exact: true }).count(), 2);
      await select();
      const preview = dialog.locator("form img"), caption = dialog.locator("textarea");
      const draft = await preview.getAttribute("src");
      await caption.fill("Nový výlet");
      let downloads = 0;
      page.on("download", () => downloads++);
      await page.evaluate(response => {
        fixture.stallPins = true;
        fixture.missingPhoto = response === "empty result";
        if (!fixture.missingPhoto) fixture.photoError = response;
      }, response);
      await page.clock.fastForward(10_050);
      await page.waitForFunction(() => !!fixture.resumePins);
      if (action === "save") await save.click();
      else await page.evaluate(() => fixture.resumePhoto());

      if (response === 503 && action === "save") {
        await dialog.getByText("Sťahovanie zlyhalo.", { exact: true }).waitFor();
        assert.equal(await image.getAttribute("src"), old);
        assert.ok(await save.isEnabled());
      } else {
        await dialog.getByRole("button", { name: "Znova načítať náhľad", exact: true }).waitFor();
      }
      if (response === 503) {
        assert.equal(await page.evaluate(() => fixture.pinSignal.aborted), false);
        assert.equal(await dialog.getByText("Hike", { exact: true }).count(), 2);
        assert.ok(await dialog.getByText("Meeting point", { exact: true }).isVisible());
      } else {
        assert.equal(await page.evaluate(() => fixture.pinSignal.aborted), true);
        if (old) assert.ok(await page.evaluate(url => fixture.revoked.includes(url), old));
        await assertPublishedChatCleared(dialog, true);
      }
      // The simulated server ignores cancellation and still returns the old pin.
      await page.evaluate(() => fixture.resumePins());
      await page.clock.fastForward(250);
      if (response !== 503) await assertPublishedChatCleared(dialog, true);
      assert.equal(await preview.getAttribute("src"), draft);
      assert.ok(await preview.isVisible());
      assert.equal(await caption.inputValue(), "Nový výlet");
      assert.ok(await caption.isEditable());
      assert.equal(downloads, 0);
      assert.deepEqual(await page.evaluate(url => [
        fixture.revoked.includes(url), fixture.posts, fixture.textPosts, fixture.reads,
      ], draft), [false, 0, 0, action === "save" ? 2 : 1]);
    });
  }
}

test("withdrawn photo clears its pin before the pin read finishes and leaves other text visible", async t => {
  const { page, dialog } = await thread(t, 390, false, true, origin);
  assert.equal(await dialog.getByText("Hike", { exact: true }).count(), 2);
  const old = await dialog.locator("img[data-event-chat-photo]").getAttribute("src");
  await page.evaluate(() => { fixture.rows.shift(); fixture.stallPins = true; });
  await page.clock.fastForward(10_050);
  await page.waitForFunction(() => !!fixture.resumePins);
  assert.equal(await page.evaluate(url => fixture.revoked.includes(url), old), true);
  assert.equal(await dialog.locator("[data-chat-tile]").count(), 0);
  assert.equal(await dialog.getByText("Hike", { exact: true }).count(), 0);
  assert.ok(await dialog.getByRole("region").isHidden());
  assert.ok(await dialog.getByText("Meeting point", { exact: true }).isVisible());
  await page.evaluate(() => fixture.resumePins());
  await page.clock.fastForward(250);
  assert.equal(await dialog.getByText("Hike", { exact: true }).count(), 0);
  assert.ok(await dialog.getByText("Meeting point", { exact: true }).isVisible());
});

test("photo POST denial cancels stale poll and download, clears history and pins, and preserves the draft", async t => {
  const { page, dialog, select, visible } = await thread(t, 390, false, true, origin);
  assert.equal(await dialog.getByText("Hike", { exact: true }).count(), 2);
  const old = await dialog.locator("img[data-event-chat-photo]").getAttribute("src");
  await select();
  const preview = dialog.locator("form img"), caption = dialog.locator("textarea");
  const draft = await preview.getAttribute("src");
  assert.match(draft, /^blob:/);
  await caption.fill("Nový výlet");
  let downloads = 0;
  page.on("download", () => downloads++);
  await page.evaluate(() => { fixture.stallPins = fixture.stallPhoto = true; });
  await page.clock.fastForward(10_050);
  await page.waitForFunction(() => !!fixture.resumePins);
  await dialog.locator("[data-chat-download]").click();
  await page.waitForFunction(() => !!fixture.resumePhoto);
  // Hold any fresh authorization check until both stale requests have replied.
  await page.evaluate(() => { fixture.denyPost = fixture.stallTimeline = true; });
  await dialog.locator("button[type=submit]").click();
  await dialog.getByText(/Do tejto aktivity nemôžeš nahrať fotku/).waitFor();
  assert.deepEqual(await page.evaluate(url => [
    fixture.pinSignal.aborted, fixture.photoSignal.aborted, fixture.revoked.includes(url),
  ], old), [true, true, true]);
  await assertPublishedChatCleared(dialog);
  await page.evaluate(() => { fixture.resumePins(); fixture.resumePhoto(); });
  await page.clock.fastForward(250);
  await assertPublishedChatCleared(dialog);
  assert.equal(downloads, 0);
  assert.ok(await preview.isVisible());
  assert.equal(await preview.getAttribute("src"), draft);
  assert.equal(await caption.inputValue(), "Nový výlet");
  // A fresh successful read can restore messages but cannot resubmit the draft.
  await page.evaluate(() => {
    fixture.stallTimeline = fixture.stallPhoto = false;
    fixture.resumeTimeline?.();
  });
  await page.clock.fastForward(10_050);
  await visible();
  assert.deepEqual(await page.evaluate(url => [
    fixture.reads, fixture.posts, fixture.revoked.includes(url),
  ], draft), [3, 1, false]);
  assert.equal(await caption.inputValue(), "Nový výlet");
  assert.ok(await caption.isEditable());
  assert.ok(await dialog.locator("button[type=submit]").isEnabled());
});

for (const status of [401, 403]) {
  test("timeline denial " + status + " clears cached photos, history and pins", async t => {
    const { page, dialog } = await thread(t, 1280, false, true, origin);
    assert.equal(await dialog.getByText("Hike", { exact: true }).count(), 2);
    const old = await dialog.locator("img[data-event-chat-photo]").getAttribute("src");
    await page.evaluate(code => { fixture.denyTimeline = code; }, status);
    await page.clock.fastForward(10_050);
    await page.waitForFunction(url => fixture.timelineDenied && fixture.revoked.includes(url), old);
    await assertPublishedChatCleared(dialog);
  });
}

for (const pin of ["", origin]) {
  test("text POST denial clears history and pins and preserves the draft with photos " + (pin ? "on" : "off"), async t => {
    const { page, dialog } = await thread(t, 390, false, true, pin);
    assert.equal(await dialog.getByText("Hike", { exact: true }).count(), 2);
    const input = dialog.locator("textarea");
    await input.fill("Čakám na stanici");
    await page.evaluate(() => { fixture.denyText = true; });
    await dialog.locator("button[type=submit]").click();
    await dialog.getByText("Správu sa nepodarilo odoslať.", { exact: true }).waitFor();
    await assertPublishedChatCleared(dialog);
    assert.equal(await input.inputValue(), "Čakám na stanici");
    assert.ok(await input.isEditable());
    assert.equal(await page.evaluate(() => fixture.textPosts), 1);
  });
}

test("token renewal cannot dispatch a queued photo during a role check", async t => {
  const { page, dialog, select, visible } = await thread(t, 1280, false, false, origin);
  await select();
  await dialog.locator("textarea").fill("Čakám");
  await page.evaluate(() => {
    fixture.stallRefresh = true;
    Object.assign(session, { expires_at: 1, refresh_token: "expired" });
  });
  const send = dialog.locator("button[type=submit]");
  await send.click();
  await page.waitForFunction(() => !!fixture.resumeRefresh);
  await page.evaluate(() => {
    fixture.coordinator = fixture.stallCoordinator = true;
    participants = [];
    syncEventChatAccess(true);
    fixture.resumeRefresh();
  });
  await page.waitForFunction(() => !!fixture.resumeCoordinator);
  assert.equal(await page.evaluate(() => fixture.posts), 0);
  await page.evaluate(() => { fixture.stallCoordinator = false; fixture.resumeCoordinator(); });
  await visible();
  assert.equal(await page.evaluate(() => fixture.posts), 0);
  assert.equal(await dialog.locator("textarea").inputValue(), "Čakám");
  assert.ok(await dialog.locator("form img").isVisible());
  await send.click();
  await dialog.locator("form img").waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => fixture.posts), 1);
});

test("coordinator role check cancels a pending upload and keeps its request ID for explicit retry", async t => {
  const { page, dialog, select, visible } = await thread(t, 390, false, false, origin);
  await select();
  const preview = dialog.locator("form img"), caption = dialog.locator("textarea");
  const draft = await preview.getAttribute("src"), send = dialog.locator("button[type=submit]");
  await caption.fill("Trasa výletu");
  await page.evaluate(() => { fixture.stallPost = true; });
  await send.click();
  await page.waitForFunction(() => !!fixture.resumePost);
  const key = await page.evaluate(() => fixture.lastKey);
  assert.ok(key);
  await page.evaluate(async () => {
    fixture.attendance = [];
    fixture.coordinator = fixture.stallCoordinator = true;
    await refreshParticipants();
  });
  await page.waitForFunction(() => !!fixture.resumeCoordinator);
  assert.equal(await page.evaluate(() => fixture.postSignal.aborted), true);
  assert.equal(await dialog.locator("form").evaluate(form => form.inert), true);
  await page.evaluate(() => { fixture.stallCoordinator = false; fixture.resumeCoordinator(); });
  await visible();
  // Even after the coordinator regains access, the original successful response
  // must not complete the cancelled attempt or consume the draft.
  await page.evaluate(() => { fixture.stallPost = false; fixture.resumePost(); });
  await page.waitForFunction(() => fixture.caption === "Trasa výletu");
  assert.equal(await page.evaluate(() => fixture.posts), 1);
  assert.equal(await preview.getAttribute("src"), draft);
  assert.equal(await caption.inputValue(), "Trasa výletu");
  assert.ok(await caption.isEditable());
  await send.click();
  await preview.waitFor({ state: "hidden" });
  assert.deepEqual(await page.evaluate(() => [fixture.posts, fixture.lastKey]), [2, key]);
  assert.equal(await caption.inputValue(), "");
});

for (const width of [390, 1280]) {
  test("chat download rechecks the message and saves the stored bytes at " + width, async t => {
    const { page, dialog } = await thread(t, width, false, false, origin);
    const id = await dialog.locator("img[data-event-chat-photo]").getAttribute("data-event-chat-photo");
    const button = dialog.getByRole("button", { name: "Stiahnuť fotku", exact: true });
    await button.waitFor();
    const rect = await button.boundingBox();
    assert.ok(rect.height >= 44 && rect.x >= 0 && rect.x + rect.width <= width);
    const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
    assert.deepEqual(await page.evaluate(() => [fixture.reads, ...fixture.lastRead]), [2, backend, "GET", "eq." + id, "no-store"]);
    assert.equal(download.suggestedFilename(), "ZAZIMO-" + id + ".png");
    assert.deepEqual(await readFile(await download.path()), Buffer.from(png, "base64"));
  });

  test("pinned HTTPS chat uses refreshed credentials and never retries via Storage at " + width, async t => {
    const { page, dialog, select } = await thread(t, width, false, false, origin);
    await select();
    await dialog.locator("textarea").fill("Výlet");
    const id = await page.evaluate(() => {
      fixture.writes = [];
      fixture.rateLimited = true;
      Object.assign(session, { expires_at: 1, refresh_token: "expired" });
      return fixture.event;
    });
    const send = dialog.locator("button[type=submit]");
    await send.click();
    await page.waitForFunction(() => fixture.posts === 1 && !document.querySelector("dialog[data-event-chat] button[type=submit]").disabled);
    const writes = await page.evaluate(() => fixture.writes);
    const endpoint = origin + "/event-chat-photos/" + id + "/photo.webp";
    assert.deepEqual(writes.map(r => r.url), [backend + "/auth/v1/token?grant_type=refresh_token", backend + "/rest/v1/rpc/my_event_chat_photo_quota", endpoint]);
    assert.equal(writes[1].headers.authorization,"Bearer rotated");
    const { headers, credentials, redirect, mode } = writes[2];
    assert.deepEqual([credentials, redirect, mode], ["omit", "error", "same-origin"]);
    assert.deepEqual(Object.keys(headers).sort(), ["authorization", "content-type", "x-zazimo-caption", "x-zazimo-request-id"]);
    assert.equal(headers.authorization, "Bearer rotated");
    assert.equal(headers["content-type"], "image/webp");
    assert.equal(decodeURIComponent(headers["x-zazimo-caption"]), "Výlet");
    assert.equal(await dialog.locator("textarea").inputValue(), "Výlet");
    assert.ok(await dialog.locator("form img").isVisible());
    await page.evaluate(() => { fixture.rateLimited = false; });
    await send.click();
    await dialog.locator("form img").waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => fixture.firstKey === fixture.lastKey && fixture.posts === 2), true);
    assert.equal(await page.evaluate(() => eventPhotoGatewayEnabled), false);
    assert.equal(await page.evaluate(async () => {
      session.access_token = "";
      fixture.writes = [];
      try { await api("/event-chat-photos/" + fixture.event + "/photo.webp", { method:"POST" }); }
      catch { return fixture.writes.length === 0; }
      return false;
    }), true, "Missing token cannot fall back to an anonymous key");
  });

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
