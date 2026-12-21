// Exercise the generated bundle unchanged. All origins, credentials and
// responses are synthetic. No request is forwarded to a network service.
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
let browser, directory, output;
before(async () => {
  const { buildStaging } = await import("../../supabase/chat-photos/build-staging.mjs");
  directory = await mkdtemp(join(tmpdir(), "zazimo-chat-browser-"));
  output = join(directory, "public");
  await buildStaging(output, {
    ZAZIMO_ALLOW_STAGING_TESTS: "true", ZAZIMO_STAGING_PROJECT_REF: ref,
    ZAZIMO_STAGING_URL: apiOrigin, ZAZIMO_STAGING_ANON_KEY: key, ZAZIMO_CHAT_STAGING_ORIGIN: origin,
  });
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

for (const [site, width] of [[origin, 390], [origin, 1280], [origin + ":8443", 390]]) {
  test("staged chat bundle at " + site + " width " + width, async t => {
    const page = await browser.newPage({ viewport: { width, height: 844 }, serviceWorkers: "block" });
    t.after(() => page.close());
    page.setDefaultTimeout(7500);
    const event = randomUUID(), user = randomUUID(), path = "/event-chat-photos/" + event + "/photo.webp";
    const receipt = { id: randomUUID(), author_id: user, event_id: event };
    const sentAt = new Date().toISOString();
    const errors = [], uploads = [], photoReads = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", async route => {
      const req = route.request(), url = new URL(req.url());
      if (req.method() === "GET" && url.origin === site && url.pathname.startsWith("/Zazimo/")) {
        const name = url.pathname === "/Zazimo/" ? "index.html" : url.pathname.slice("/Zazimo/".length);
        return route.fulfill({ path: join(output, "Zazimo", name),
          ...(name.endsWith(".mjs") ? { contentType: "text/javascript" } : {}) });
      }
      if (req.method() === "GET" && url.origin === apiOrigin && url.pathname.startsWith("/rest/v1/")) {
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
      if (uploads.length && req.method() === "POST" && url.origin === apiOrigin) {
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
    const timeline = page.waitForRequest(req => req.url().startsWith(apiOrigin + "/rest/v1/event_chat_messages?"));
    await page.evaluate(({ event, user }) => {
      session = { user: { id: user }, access_token: "offline-member" };
      participants = [{ event_id: event, user_id: user }];
      openEventChat({ id: event, name: "Hike", organizer_id: crypto.randomUUID() });
    }, { event, user });
    const read = await timeline;
    assert.equal(read.headers().apikey, key);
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
      assert.equal(headers.apikey, undefined);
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
      assert.deepEqual(photoReads.map(req => [req.headers().apikey, req.headers().authorization]), [
        [key, "Bearer offline-member"], [key, "Bearer rotated-member"],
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
