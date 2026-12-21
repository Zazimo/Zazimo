// Run the generated Pages build unchanged. Every HTTP request is fulfilled
// locally or aborted, including requests to the configured project.
const { before, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { mkdtemp, readFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { chromium } = require("playwright");

const project = "yurqbwylqbzuvpgdcyvv", apiOrigin = "https://" + project + ".supabase.co";
const site = "https://zazimo.github.io";
let browser, dir, web, key, png;
before(async () => {
  const { buildReader } = await import("../../supabase/chat-photos/build-reader.mjs");
  const { fixtures } = await import("../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs");
  png = fixtures.png[1];
  dir = await mkdtemp(join(tmpdir(), "zazimo-reader-"));
  const out = join(dir, "bundle");
  await buildReader(out, { ZAZIMO_CHAT_RELEASE_PROJECT: project, ZAZIMO_CHAT_READER_ORIGIN: site });
  web = join(out, "Zazimo");
  key = (await readFile(join(web, "index.html"), "utf8")).match(/const KEY="([^"]+)";/)?.[1];
  assert.ok(key);
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function reader(t, address, width, missing = false) {
  const page = await browser.newPage({ viewport: { width, height: 844 }, serviceWorkers: "block" });
  const errors = [], event = randomUUID(), user = randomUUID(), other = randomUUID();
  const first = { id: randomUUID(), author_id: other, body: "Spoločný výlet", created_at: new Date().toISOString() };
  const rows = [first], base = new URL(address);
  const state = { lists: [], reads: [], posts: [], denied: false, downloads: 0 };
  page.setDefaultTimeout(7500);
  page.on("pageerror", e => errors.push(e.message));
  page.on("download", () => state.downloads++);
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.context().route("**/*", async route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    if (method === "GET" && url.origin === base.origin) {
      // Serve the identical app even from deliberately incorrect locations.
      if (req.isNavigationRequest() && url.pathname === base.pathname)
        return route.fulfill({ path: join(web, "index.html") });
      for (const asset of ["activity-photo-preview.js", "homepage-shortcuts.js", "manifest.webmanifest",
        "zazimo-icon.svg", "push-config.json", "data/interest-catalog.json"]) {
        if (url.pathname === new URL(asset, base).pathname) return route.fulfill({ path: join(web, asset) });
      }
    }
    if (url.origin === apiOrigin && url.pathname.startsWith("/rest/v1/")) {
      const reply = (json, status = 200) =>
        route.fulfill({ status, json, headers: { "Access-Control-Allow-Origin": base.origin } });
      const auth = req.headers().authorization;
      if (["/rest/v1/event_chat_messages", "/rest/v1/event_chat_photos"].includes(url.pathname) &&
          req.headers().apikey !== key) errors.push("Incorrect project key");
      if (url.pathname === "/rest/v1/event_chat_messages" && method === "GET") {
        const embedded = url.searchParams.get("select")?.includes("event_chat_photos(message_id)");
        if (url.searchParams.get("event_id") !== "eq." + event) errors.push("Incorrect event");
        state.lists.push([embedded, auth]);
        if (embedded && missing) return reply({ code: "PGRST200",
          message: "Could not find a relationship between 'event_chat_messages' and 'event_chat_photos' in the schema cache" }, 400);
        return reply(rows.map(row => embedded && row === first
          ? { ...row, event_chat_photos: { message_id: row.id } } : row));
      }
      if (url.pathname === "/rest/v1/event_chat_messages" && method === "POST") {
        const body = req.postDataJSON();
        state.posts.push([auth, body]);
        rows.unshift({ ...body, id: randomUUID(), created_at: new Date(Date.parse(first.created_at) + 1000).toISOString() });
        return reply([], 201);
      }
      if (url.pathname === "/rest/v1/event_chat_photos" && method === "GET") {
        state.reads.push([auth, url.searchParams.get("message_id")]);
        return reply(state.denied ? [] : [{ message_id: first.id, mime: "image/png", image_base64: png }]);
      }
      if (url.pathname === "/rest/v1/event_chat_reads" && ["POST", "PATCH"].includes(method))
        return reply([{ read_at: rows[0].created_at }]);
      if (method === "GET" || (method === "POST" &&
        ["/rest/v1/notification_preferences", "/rest/v1/rpc/event_chat_unread"].includes(url.pathname))) return reply([]);
    }
    errors.push("Unexpected request " + method + " " + url.pathname);
    return route.abort();
  });

  // Prevent a routine poll from adding a second query during the fallback test.
  await page.clock.install();
  await page.goto(address);
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await page.evaluate(({ event, user, other }) => {
    currentLanguage = "sk";
    session = { user: { id: user }, access_token: "offline-reader" };
    participants = [{ event_id: event, user_id: user }];
    openEventChat({ id: event, name: "Hike", organizer_id: other });
  }, { event, user, other });
  const chat = page.locator("dialog[data-event-chat]");
  await chat.getByRole("log").getByText(first.body, { exact: true }).waitFor();
  assert.equal(await chat.locator("input[data-chat-file]").count(), 0);
  assert.equal(await chat.getByRole("button", { name: "Pridať fotku", exact: true }).count(), 0);
  // A direct call through the application helper must fail before dispatch.
  assert.ok(await page.evaluate(async event => {
    try { await api("/event-chat-photos/" + event + "/photo.webp", { method: "POST" }); }
    catch { return true; }
    return false;
  }, event));
  async function sendText() {
    const body = "Prídem o piatej.";
    await page.evaluate(() => { session.access_token = "rotated-reader"; });
    await chat.locator("textarea").fill(body);
    await chat.locator("button[type=submit]").click();
    await chat.getByRole("log").getByText(body, { exact: true }).waitFor();
    assert.deepEqual(state.posts, [["Bearer rotated-reader", { event_id: event, author_id: user, body }]]);
  }
  return { page, chat, state, first, sendText };
}

for (const [width, path] of [[390, "/Zazimo/"], [1280, "/Zazimo/index.html"]]) {
  test("reader downloads the freshly authorized photo, clears a withdrawn preview and sends text at " + width, async t => {
    const { page, chat, state, first, sendText } = await reader(t, site + path, width);
    const image = chat.locator("img[data-event-chat-photo]"), save = chat.locator("[data-chat-download]");
    await save.waitFor();
    assert.ok(await image.evaluate(img => img.complete && img.naturalWidth === 3 && img.naturalHeight === 2));
    assert.deepEqual(state.lists, [[true, "Bearer offline-reader"]]);
    const filter = "eq." + first.id;
    assert.deepEqual(state.reads, [["Bearer offline-reader", filter]]);
    await page.evaluate(() => { session.access_token = "rotated-reader"; });
    const [file] = await Promise.all([page.waitForEvent("download"), save.click()]);
    assert.equal(file.suggestedFilename(), "ZAZIMO-" + first.id + ".png");
    assert.deepEqual(await readFile(await file.path()), Buffer.from(png, "base64"));
    assert.deepEqual(state.reads, [["Bearer offline-reader", filter], ["Bearer rotated-reader", filter]]);
    state.denied = true;
    await save.click();
    await chat.getByRole("button", { name: "Znova načítať náhľad", exact: true }).waitFor();
    assert.equal(await image.getAttribute("src"), null);
    assert.ok(await save.isHidden());
    assert.equal(state.reads.length, 3);
    assert.deepEqual(state.reads[2], ["Bearer rotated-reader", filter]);
    await sendText();
    assert.equal(state.downloads, 1);
  });

  test("reader can still send text without the photo relationship at " + width, async t => {
    const { state, chat, sendText } = await reader(t, site + path, width, true);
    await sendText();
    assert.deepEqual(state.lists, [
      [true, "Bearer offline-reader"], [false, "Bearer offline-reader"], [false, "Bearer rotated-reader"],
    ]);
    assert.deepEqual(state.reads, []);
    assert.equal(await chat.locator("[data-chat-download]").count(), 0);
  });
}

for (const address of ["https://other.github.io/Zazimo/", "http://zazimo.github.io/Zazimo/",
  site + ":8443/Zazimo/", site + "/other/", site + "/Zazimo/preview.html"]) {
  test("reader makes no photo queries at " + address, async t => {
    const { state, chat } = await reader(t, address, 390);
    assert.deepEqual(state.lists, [[false, "Bearer offline-reader"]]);
    assert.deepEqual(state.reads, []);
    assert.equal(await chat.locator("[data-chat-download]").count(), 0);
  });
}
