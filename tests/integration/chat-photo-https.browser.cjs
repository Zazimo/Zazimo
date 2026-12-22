// Exercise both generated bundles unchanged. Release has its normal public
// configuration. All sessions and responses are synthetic. Intercept every
// browser request locally and never continue a request to a network service.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, readFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const { chromium } = require("playwright");

const origin = "https://chat-stage.example.invalid";
const ref = "abcdefghijklmnopqrst", apiOrigin = "https://" + ref + ".supabase.co";
const key = "sb_publishable_synthetic_stage";
const releaseOrigin = "https://chat-release.example.invalid";
let browser, directory, output, release, releaseConfig;
before(async () => {
  const { buildStagingHost } = await import("../../supabase/chat-photos/build-staging-host.mjs");
  directory = await mkdtemp(join(tmpdir(), "zazimo-chat-browser-"));
  const staging = join(directory, "staging");
  output = join(staging, "proxy/web");
  await buildStagingHost(staging, {
    ZAZIMO_ALLOW_STAGING_TESTS: "true", ZAZIMO_STAGING_PROJECT_REF: ref,
    ZAZIMO_STAGING_URL: apiOrigin, ZAZIMO_STAGING_ANON_KEY: key, ZAZIMO_CHAT_STAGING_ORIGIN: origin,
  });
  const { buildRelease } = await import("../../supabase/chat-photos/build-release.mjs");
  const bundle = join(directory, "release");
  await buildRelease(bundle, {
    ZAZIMO_CHAT_RELEASE_PROJECT: "yurqbwylqbzuvpgdcyvv", ZAZIMO_CHAT_RELEASE_ORIGIN: releaseOrigin,
  });
  release = join(bundle, "web");
  releaseConfig = JSON.parse(await readFile(join(bundle, "service/chat-photos/release.json"), "utf8"));
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

const targets = { staging: origin, release: releaseOrigin };
for (const [mode, origin] of Object.entries(targets)) {
 for (const [site, width] of [[origin, 390], [origin, 1280], [origin + ":8443", 390]]) {
  test(mode + " chat bundle at " + site + " width " + width, async t => {
    const target = mode === "release" ? releaseConfig : { api: apiOrigin, key };
    const api = target.api, root = mode === "release" ? release : output;
    const page = await browser.newPage({ viewport: { width, height: 844 }, serviceWorkers: "block" });
    t.after(() => page.close());
    page.setDefaultTimeout(7500);
    const event = randomUUID(), user = randomUUID(), path = "/event-chat-photos/" + event + "/photo.webp";
    const receipt = { id: randomUUID(), author_id: user, event_id: event };
    const sentAt = new Date().toISOString();
    const errors = [], uploads = [], photoReads = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.context().route("**/*", async route => {
      const req = route.request(), url = new URL(req.url());
      if (req.method() === "GET" && url.origin === site && url.pathname.startsWith("/Zazimo/")) {
        const name = url.pathname === "/Zazimo/" ? "index.html" : url.pathname.slice("/Zazimo/".length);
        return route.fulfill({ path: join(root, "Zazimo", name),
          ...(name.endsWith(".mjs") ? { contentType: "text/javascript" } : {}) });
      }
      if (req.method() === "GET" && url.origin === api && url.pathname.startsWith("/rest/v1/")) {
        const json = [];
        if (uploads.length && url.pathname === "/rest/v1/event_chat_messages") {
          json.push({ ...receipt, body: "📷", created_at: sentAt,
            event_chat_photos: { message_id: receipt.id } });
        }
        if (url.pathname === "/rest/v1/event_chat_photos") {
          photoReads.push(req);
          if (uploads.length && url.searchParams.get("message_id") === "eq." + receipt.id) {
            json.push({ message_id: receipt.id, mime: "image/webp", image_base64: uploads[0].postDataBuffer().toString("base64") });
          }
        }
        return route.fulfill({ json, headers: { "Access-Control-Allow-Origin": site } });
      }
      if (req.method() === "POST" && url.origin === api && url.pathname === "/rest/v1/rpc/my_event_chat_photo_quota") {
        if(req.postDataJSON().p_event_id!==event || req.headers().authorization!=="Bearer offline-member")
          errors.push("Incorrect photo quota query");
        return route.fulfill({ json:{used:0,max_photos:5}, headers:{"Access-Control-Allow-Origin":site} });
      }
      if (uploads.length && req.method() === "POST" && url.origin === api) {
        const headers = { "Access-Control-Allow-Origin": site };
        if (url.pathname === "/rest/v1/event_chat_reads") return route.fulfill({ json: [{ read_at: sentAt }], headers });
        if (["/rest/v1/notification_preferences", "/rest/v1/rpc/event_chat_unread"].includes(url.pathname))
          return route.fulfill({ json: [], headers });
      }
      if (req.method() === "POST" && req.url() === origin + path) {
        uploads.push(req);
        return route.fulfill({ status: 201, json: receipt });
      }
      errors.push("unexpected request " + req.method() + " " + url.pathname);
      return route.abort();
    });
    await page.context().addCookies([{ url: site + "/", name: "zazimo_cookie_probe", value: "1", secure: true }]);
    await page.goto(site + "/Zazimo/");
    const timeline = page.waitForRequest(req => req.url().startsWith(api + "/rest/v1/event_chat_messages?"));
    await page.evaluate(({ event, user }) => {
      session = { user: { id: user }, access_token: "offline-member" };
      participants = [{ event_id: event, user_id: user }];
      openEventChat({ id: event, name: "Hike", organizer_id: crypto.randomUUID() });
    }, { event, user });
    const read = await timeline;
    assert.ok(read.headers().apikey === target.key);
    assert.equal(read.headers().authorization, "Bearer offline-member");
    assert.equal(new URL(read.url()).searchParams.get("select").includes("event_chat_photos"), site === origin);
    const chat = page.locator("dialog[data-event-chat]"), file = chat.locator("input[data-chat-file]");
    if (site === origin) {
      const { fixtures } = await import("../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs");
      await file.setInputFiles({ name: "Hike.png", mimeType: "image/png", buffer: Buffer.from(fixtures.png[1], "base64") });
      const preview = chat.locator("form img");
      await preview.waitFor();
      await chat.locator("button[type=submit]").click();
      await preview.waitFor({ state: "hidden" });
      assert.equal(uploads.length, 1);
      const headers = await uploads[0].allHeaders();
      assert.equal(headers.authorization, "Bearer offline-member");
      assert.equal(headers.origin, site, "The HTTPS upload proxy requires the exact app origin");
      assert.equal(headers.cookie, undefined);
      assert.equal(headers.referer, undefined);
      assert.ok(headers.apikey === undefined);
      assert.equal(headers["content-type"], "image/webp");
      assert.equal(uploads[0].postDataBuffer().toString("ascii", 8, 12), "WEBP");
      const save = chat.locator("[data-chat-download]");
      await save.waitFor();
      assert.equal(photoReads.length, 1);
      // Saving must use current credentials even if the preview was already decoded.
      await page.evaluate(() => { session.access_token = "rotated-member"; });
      const [download] = await Promise.all([page.waitForEvent("download"), save.click()]);
      assert.equal(download.suggestedFilename(), "ZAZIMO-" + receipt.id + ".webp");
      assert.deepEqual(await readFile(await download.path()), uploads[0].postDataBuffer());
      assert.ok(photoReads.every(req => req.headers().apikey === target.key));
      assert.deepEqual(photoReads.map(req => req.headers().authorization), [
        "Bearer offline-member", "Bearer rotated-member",
      ]);
    } else {
      assert.equal(await file.count(), 0);
      assert.equal(await chat.locator("[data-chat-download]").count(), 0);
      assert.equal(photoReads.length, 0);
      assert.equal(await page.evaluate(async path => {
        try { await api(path, { method: "POST" }); } catch { return true; }
        return false;
      }, path), true);
      assert.equal(uploads.length, 0);
    }
    assert.deepEqual(errors, []);
  });
}
}

// Use the same generated bundles for failures on either side of the chat:
// cross-origin timeline reads and the same-origin upload service.
async function openDegradedChat(t, mode, missing) {
  const site = targets[mode], width = mode === "release" ? 390 : 1280;
  const target = mode === "release" ? releaseConfig : { api: apiOrigin, key };
  const root = mode === "release" ? release : output;
  const { fixtures } = await import("../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs");
  const page = await browser.newPage({ viewport: { width, height: 844 }, serviceWorkers: "block" });
  const errors = [], event = randomUUID(), user = randomUUID(), other = randomUUID();
  const first = { id: randomUUID(), author_id: other, body: "Prvá správa", created_at: new Date().toISOString() };
  const state = { missing, lists: [], posted: [], reads: [], uploads: [] };
  const rows = [first];
  page.on("pageerror", e => errors.push(e.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.setDefaultTimeout(7500);
  await page.context().route("**/*", async route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    if (method === "GET" && url.origin === site && url.pathname.startsWith("/Zazimo/")) {
      const file = url.pathname.slice("/Zazimo/".length) || "index.html";
      return route.fulfill({ path: join(root, "Zazimo", file),
        ...(file.endsWith(".mjs") ? { contentType: "text/javascript" } : {}) });
    }
    if (method === "POST" && req.url() === site + "/event-chat-photos/" + event + "/photo.webp") {
      state.uploads.push(req);
      return route.fulfill({ status: 503, json: { error: "photo_busy" } });
    }
    if (url.origin === target.api && url.pathname.startsWith("/rest/v1/")) {
      const send = (json, status = 200) => route.fulfill({ status, json, headers: { "Access-Control-Allow-Origin": site } });
      if(method==="POST" && url.pathname==="/rest/v1/rpc/my_event_chat_photo_quota")return send({used:0,max_photos:5});
      if (["/rest/v1/event_chat_messages", "/rest/v1/event_chat_photos"].includes(url.pathname)) {
        if (req.headers().apikey !== target.key || req.headers().authorization !== "Bearer offline-member")
          errors.push("Incorrect credentials for " + url.pathname);
      }
      if (url.pathname === "/rest/v1/event_chat_messages" && method === "GET") {
        const query = Object.fromEntries(url.searchParams);
        state.lists.push(query);
        const embedded = query.select.includes("event_chat_photos");
        if (embedded && state.missing) return send({ code: "PGRST200",
          message: "Could not find a relationship between 'event_chat_messages' and 'event_chat_photos' in the schema cache" }, 400);
        return send(rows.map(row => embedded && row === first && missing
          ? { ...row, event_chat_photos: { message_id: row.id } } : row));
      }
      if (url.pathname === "/rest/v1/event_chat_messages" && method === "POST") {
        const item = req.postDataJSON();
        state.posted.push(item);
        rows.unshift({ ...item, id: randomUUID(), created_at: new Date(Date.parse(first.created_at) + 1000).toISOString() });
        return send([], 201);
      }
      if (url.pathname === "/rest/v1/event_chat_photos" && method === "GET") {
        state.reads.push(url.searchParams.get("message_id"));
        return send([{ message_id: first.id, mime: "image/png", image_base64: fixtures.png[1] }]);
      }
      if (url.pathname === "/rest/v1/event_chat_reads" && ["POST", "PATCH"].includes(method))
        return send([{ read_at: rows[0].created_at }]);
      if (method === "GET" || (method === "POST" &&
        ["/rest/v1/notification_preferences", "/rest/v1/rpc/event_chat_unread"].includes(url.pathname))) return send([]);
    }
    errors.push("unexpected request " + method + " " + url.pathname);
    return route.abort();
  });
  // Keep the 10-second poll out of the initial fallback request count.
  await page.clock.install();
  await page.goto(site + "/Zazimo/");
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await page.evaluate(({ event, user, other }) => {
    currentLanguage = "sk";
    session = { user: { id: user }, access_token: "offline-member" };
    participants = [{ event_id: event, user_id: user }];
    openEventChat({ id: event, name: "Hike", organizer_id: other });
  }, { event, user, other });
  const chat = page.locator("dialog[data-event-chat]"), input = chat.locator("textarea");
  const send = chat.locator("button[type=submit]");
  await chat.getByText(first.body, { exact: true }).waitFor();
  const sendText = async body => {
    await input.fill(body);
    await send.click();
    await chat.getByRole("log").getByText(body, { exact: true }).waitFor();
    assert.deepEqual(state.posted, [{ event_id: event, author_id: user, body }]);
    assert.equal(await input.inputValue(), "");
  };
  return { page, chat, input, send, event, first, state, sendText, png: fixtures.png[1] };
}

for (const mode of Object.keys(targets)) {
  test(mode + " missing photo relation falls back once and recovers on manual refresh", async t => {
    const { chat, event, first, state, sendText } = await openDegradedChat(t, mode, true);
    const plain = { event_id: "eq." + event, select: "id,author_id,body,created_at", order: "created_at.desc,id.desc", limit: "100" };
    const embedded = { ...plain, select: plain.select + ",event_chat_photos(message_id)" };
    assert.deepEqual(state.lists, [embedded, plain]);
    const notice = chat.locator("[data-chat-photo-unavailable]");
    const add = chat.getByRole("button", { name: "Pridať fotku", exact: true });
    assert.ok(await notice.isVisible() && (await notice.textContent()).trim());
    assert.ok(await add.isHidden() || await add.isDisabled());
    await sendText("Stretneme sa pri vchode.");
    assert.deepEqual(state.lists, [embedded, plain, plain]);
    assert.ok(await notice.isVisible());
    assert.equal(state.reads.length, 0);
    state.missing = false;
    await chat.getByRole("button", { name: "Obnoviť", exact: true }).click();
    await chat.locator("[data-chat-download]").waitFor();
    assert.deepEqual(state.lists, [embedded, plain, plain, embedded]);
    assert.deepEqual(state.reads, ["eq." + first.id]);
    assert.ok(await notice.isHidden());
    assert.ok(await add.isVisible() && await add.isEnabled());
    assert.equal(state.uploads.length, 0);
  });

  test(mode + " busy photo service preserves the draft and allows an independent text send", async t => {
    const { page, chat, input, send, state, sendText, png } = await openDegradedChat(t, mode, false);
    const caption = "Výhľad z vrcholu";
    await input.fill(caption);
    await chat.locator("input[data-chat-file]").setInputFiles({
      name: "Hike.png", mimeType: "image/png", buffer: Buffer.from(png, "base64"),
    });
    const preview = chat.locator("form img");
    await preview.waitFor();
    const src = await preview.getAttribute("src");
    await send.click();
    await chat.getByText(/^Fotku teraz nemožno nahrať\./).waitFor();
    assert.ok(await send.isEnabled());
    assert.equal(state.uploads.length, 1);
    const headers = await state.uploads[0].allHeaders();
    assert.equal(headers.authorization, "Bearer offline-member");
    assert.equal(decodeURIComponent(headers["x-zazimo-caption"]), caption);
    assert.ok(headers.apikey === undefined);
    const poll = page.waitForResponse(r => new URL(r.url()).pathname === "/rest/v1/event_chat_messages");
    await page.clock.fastForward(10_100);
    await poll;
    assert.equal(await input.inputValue(), caption);
    assert.ok(await preview.isVisible());
    assert.equal(await preview.getAttribute("src"), src);
    assert.equal(state.posted.length, 0);
    await chat.getByRole("button", { name: "Odstrániť fotku", exact: true }).click();
    assert.ok(await preview.isHidden());
    assert.equal(await input.inputValue(), caption);
    await sendText("Prídem o piatej.");
    assert.equal(state.uploads.length, 1);
    assert.ok(state.lists.every(query => query.select.includes("event_chat_photos")));
  });
}
