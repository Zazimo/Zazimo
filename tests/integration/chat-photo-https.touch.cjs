// Exercise the complete staging web build in Chromium's touch viewports.
// A shorter viewport tests the space available for editing, not a native IME.
// All requests are answered in memory or blocked, including background reads.
const { before, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { chromium } = require("playwright");

const site = "https://chat-touch.example.invalid";
const ref = "abcdefghijklmnopqrst", api = "https://" + ref + ".supabase.co";
const copy = {
  sk: {
    write: "Napíš správu", caption: "Popis fotky (nepovinný)", send: "Odoslať",
    add: "Pridať fotku", remove: "Odstrániť fotku", preview: "Náhľad fotky",
    mute: "Stíšiť čet", unmute: "Zapnúť upozornenia", refresh: "Obnoviť",
    close: "Zavrieť", save: "Stiahnuť fotku", message: "Prídem o ôsmej.",
    limit: "Limit fotiek je plný. Uvoľni miesto odstránením vlastných fotiek z tohto četu. Free 5 · Premium 20",
  },
  fr: {
    write: "Écrire un message", caption: "Légende (facultative)", send: "Envoyer",
    add: "Ajouter une photo", remove: "Retirer la photo", preview: "Aperçu de la photo",
    mute: "Mettre le chat en sourdine", unmute: "Activer les notifications", refresh: "Actualiser",
    close: "Fermer", save: "Télécharger la photo", message: "J’arrive à huit heures.",
    limit: "Limite atteinte. Retirez des photos que vous avez envoyées dans cette discussion pour libérer de la place. Free 5 · Premium 20",
  },
};
let assets, png, browser;
before(async () => {
  const { stagingWeb } = await import("../../supabase/chat-photos/build-staging.mjs");
  const { fixtures } = await import("../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs");
  png = Buffer.from(fixtures.png[1], "base64");
  ({ assets } = await stagingWeb({
    ZAZIMO_ALLOW_STAGING_TESTS: "true", ZAZIMO_STAGING_PROJECT_REF: ref, ZAZIMO_STAGING_URL: api,
    ZAZIMO_STAGING_ANON_KEY: "sb_publishable_fake_stage_only", ZAZIMO_CHAT_STAGING_ORIGIN: site,
  }));
  browser = await chromium.launch();
});
after(async () => browser?.close());

async function open(t, width, height, language, fullChat = null) {
  const page = await browser.newPage({
    viewport: { width, height }, hasTouch: true, isMobile: true, locale: language, serviceWorkers: "block",
  });
  const errors = [], sent = [];
  const quota = { checks: 0, used: fullChat === "activity" ? 19 : 0, max_photos: fullChat ? 20 : 5, keys: [] };
  page.on("pageerror", error => errors.push(error.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  page.setDefaultTimeout(7500);
  const event = randomUUID(), user = randomUUID(), author = randomUUID(), photo = randomUUID();
  const title = "ZAZIMO " + "Montagne".repeat(12);
  const pin = { id: randomUUID(), author_id: author, body: "Hike".repeat(40),
    created_at: new Date(Date.now() - 60000).toISOString() };
  const rows = [pin];
  const history = Array.from({ length: fullChat ? 20 : 0 }, (_, i) => ({
    id: randomUUID(), body: "📷 Foto " + (20 - i), created_at: new Date(Date.now() - 1000 * (i + 1)).toISOString(),
  }));
  if (fullChat === "activity") rows.unshift(...history.map(row => ({
    ...row, author_id: user, event_chat_photos: { message_id: row.id },
  })));
  let bytes;
  await page.context().route("**/*", route => {
    const req = route.request(), url = new URL(req.url()), path = url.pathname;
    const post = req.method() === "POST";
    if (url.origin === site && req.method() === "GET") {
      const file = path === "/Zazimo/" ? "Zazimo/index.html" : path.slice(1);
      if (!assets.has(file)) return route.abort();
      const contentType = file.endsWith(".html") ? "text/html" :
        /\.m?js$/.test(file) ? "text/javascript" : file.endsWith(".svg") ? "image/svg+xml" : "application/json";
      return route.fulfill({ contentType, body: assets.get(file) });
    }
    if (url.origin === site && post && path === "/event-chat-photos/" + event + "/photo.webp") {
      const body = decodeURIComponent(req.headers()["x-zazimo-caption"] || "");
      sent.push({ kind: "photo", body });
      quota.keys.push(req.headers()["x-zazimo-request-id"]);
      if (fullChat === "activity") return route.fulfill({ status: 409, json: { error: "chat_photo_limit" } });
      const receipt = { id: photo, author_id: user, event_id: event };
      if (bytes && quota.keys.at(-1) === quota.keys[0]) {
        if (!bytes.equals(req.postDataBuffer())) errors.push("Retry changed the photo");
        return route.fulfill({ status: 201, json: receipt });
      }
      bytes = req.postDataBuffer();
      rows.unshift({ ...receipt, body, created_at: new Date().toISOString(), event_chat_photos: { message_id: photo } });
      if (quota.loseReceipt) return route.fulfill({ status: 502, json: {} });
      return route.fulfill({ status: 201, json: receipt });
    }
    if (url.origin !== api || !path.startsWith("/rest/v1/")) return route.abort();
    const reply = (json, status = 200) => route.fulfill({ json, status, headers: { "access-control-allow-origin": site } });
    if (path === "/rest/v1/rpc/my_event_chat_photo_quota") {
      if (!post || req.headers().authorization !== "Bearer offline-member" ||
          req.postData() !== JSON.stringify({ p_event_id: event })) errors.push("Unexpected quota lookup");
      quota.checks++;
      if (quota.status === 404) return reply({ code: "PGRST202", message: "Missing function" }, 404);
      if (quota.status) return reply({ message: "Denied" }, quota.status);
      return reply({ used: quota.used, max_photos: quota.max_photos });
    }
    if (fullChat === "private") {
      if (path === "/rest/v1/profiles") return reply([{ id: author, display_name: "Test" }]);
      if (path === "/rest/v1/direct_messages") {
        if (post) sent.push({ kind: "text", body: req.postDataJSON().body });
        // The rejected message must not be found by the delivery recovery read.
        if (!url.searchParams.has("or")) return reply([]);
        return reply(history.map(row => ({ ...row, sender_id: user, recipient_id: author })));
      }
      if (post && path === "/rest/v1/rpc/send_chat_photo") {
        const { target, caption, picture } = req.postDataJSON();
        if (target !== author || !picture?.startsWith("/9j/")) errors.push("Invalid private photo payload");
        sent.push({ kind: "photo", body: caption });
        return reply({ code: "P0001", message: "chat_photo_limit" }, 400);
      }
    }
    if (fullChat === "activity" && path === "/rest/v1/event_chat_photos") {
      const row = history.find(item => url.searchParams.get("message_id") === "eq." + item.id);
      return reply(row ? [{ message_id: row.id, mime: "image/png", image_base64: png.toString("base64") }] : []);
    }
    if (path === "/rest/v1/event_chat_messages") {
      if (!post) return reply(url.searchParams.has("id") ? [pin] : rows);
      const { body } = req.postDataJSON();
      sent.push({ kind: "text", body });
      rows.unshift({ id: randomUUID(), author_id: user, body, created_at: new Date().toISOString() });
    }
    if (path === "/rest/v1/event_chat_pins") return reply([{ message_id: pin.id }]);
    if (path === "/rest/v1/event_chat_photos" && bytes && url.searchParams.get("message_id") === "eq." + photo)
      return reply([{ message_id: photo, mime: "image/webp", image_base64: bytes.toString("base64") }]);
    if (path === "/rest/v1/event_chat_reads" && post) return reply([{ read_at: req.postDataJSON().read_at }]);
    return reply([]);
  });
  await page.goto(site + "/Zazimo/");
  await page.locator("#languageSelect").selectOption(language);
  await page.evaluate(({ event, user, author, title, language, fullChat }) => {
    session = { user: { id: user }, access_token: "offline-member" };
    if (fullChat === "private") return openMessagePanel(author);
    participants = [{ event_id: event, user_id: user }];
    // Include both participant and organizer controls in the layout checks.
    openEventChat({ id: event, name: title, organizer_id: language === "fr" ? user : author });
    window.chatSubmits = 0;
    document.querySelector("dialog[data-event-chat] form").addEventListener("submit", () => window.chatSubmits++);
  }, { event, user, author, title, language, fullChat });
  if (fullChat === "private") {
    return { page, chat: page.locator("#messagesPanel"), input: page.locator("#messageBody"), sent };
  }
  const chat = page.locator("dialog[data-event-chat][open]");
  const button = name => chat.getByRole("button", { name, exact: true });
  const input = chat.locator("form textarea");
  await chat.getByRole("region").getByText(pin.body, { exact: true }).waitFor();
  assert.ok((await chat.locator("h2").innerText()).includes(title));
  return { page, chat, input, button, sent, quota };
}

async function activityDraft(t) {
  const state = await open(t, 390, 844, "sk");
  const { chat, input } = state;
  const preview = chat.getByAltText(copy.sk.preview, { exact: true });
  await chat.locator("input[data-chat-file]").setInputFiles({ name: "Hike.png", mimeType: "image/png", buffer: png });
  await preview.waitFor();
  await input.fill(copy.sk.message);
  return { ...state, preview, send: chat.locator('form button[type="submit"]') };
}

for (const [used, maximum] of [[5, 5], [20, 20], [17, 5]]) {
  test("activity quota stops bytes at " + used + "/" + maximum + " and rechecks after removal", async t => {
    const { chat, input, preview, send, sent, quota } = await activityDraft(t);
    const src = await preview.getAttribute("src");
    quota.used = used;
    quota.max_photos = maximum;
    await send.tap();
    await chat.getByText(copy.sk.limit, { exact: true }).waitFor();
    assert.deepEqual(sent, []);
    assert.equal(quota.checks, 1);
    assert.equal(await preview.getAttribute("src"), src);
    assert.equal(await input.inputValue(), copy.sk.message);
    assert.ok(await input.isEditable());
    quota.used = maximum - 1;
    await send.tap();
    await preview.waitFor({ state: "hidden" });
    assert.equal(quota.checks, 2);
    assert.deepEqual(sent, [{ kind: "photo", body: copy.sk.message }]);
  });
}

test("activity upload with lost receipt can replay its own last slot", async t => {
  const { chat, preview, send, sent, quota } = await activityDraft(t);
  quota.used = 4;
  quota.loseReceipt = true;
  await send.tap();
  await chat.getByText(/Odoslanie nie je potvrdené/).waitFor();
  quota.used = 5;
  await send.tap();
  await preview.waitFor({ state: "hidden" });
  assert.equal(quota.checks, 1);
  assert.equal(sent.length, 2);
  assert.ok(quota.keys[0] && quota.keys[0] === quota.keys[1]);
  assert.deepEqual(sent[0], sent[1]);
});

for (const status of [401, 403]) {
  test("quota denial " + status + " never submits a photo or text", async t => {
    const { chat, input, preview, send, sent, quota } = await activityDraft(t);
    quota.status = status;
    await send.tap();
    await chat.getByText("Do tejto aktivity nemôžeš nahrať fotku.", { exact: true }).waitFor();
    assert.equal(quota.checks, 1);
    assert.deepEqual(sent, []);
    assert.ok(await preview.isVisible());
    assert.equal(await input.inputValue(), copy.sk.message);
    assert.ok(await input.isEditable());
  });
}

test("an older writer can still verify the limit if the quota RPC is missing", async t => {
  const { preview, send, sent, quota } = await activityDraft(t);
  quota.status = 404;
  await send.tap();
  await preview.waitFor({ state: "hidden" });
  assert.equal(quota.checks, 1);
  assert.deepEqual(sent, [{ kind: "photo", body: copy.sk.message }]);
});

// These are the two distinct server responses to the same quota. The separate
// SQL tests exercise counting and concurrency. Here the actual submit handlers
// must preserve the prepared image, caption and controls without a text retry.
for (const kind of ["activity", "private"]) for (const [language, labels] of Object.entries(copy)) {
  test(kind + " photo 21 keeps its editable draft and explains the limit in " + language, async t => {
    const { page, chat, input, button, sent, quota } = await open(t, 390, 844, language, kind);
    const dm = kind === "private";
    const existing = chat.locator(dm ? "#messageThread img[data-private-photo]" : "[data-chat-tile]");
    const preview = chat.locator(dm ? "#chatPhotoPreview" : "form img");
    const send = chat.locator('form button[type="submit"]');
    const remove = dm ? chat.locator("#chatPhotoRemove") : button(labels.remove);
    const add = dm ? chat.locator("#chatPhotoInput") : button(labels.add);
    assert.equal(await existing.count(), 20);
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), add.tap()]);
    await chooser.setFiles({ name: "Hike.png", mimeType: "image/png", buffer: png });
    await preview.waitFor();
    const src = await preview.getAttribute("src");
    assert.ok(src?.startsWith(dm ? "data:image/jpeg;base64," : "blob:"));
    await input.fill(labels.message);
    await send.tap();
    await chat.getByText(labels.limit, { exact: true }).waitFor();
    assert.deepEqual(sent, [{ kind: "photo", body: (dm ? "📷 Foto " : "") + labels.message }]);
    assert.equal(await existing.count(), 20);
    assert.ok(await preview.isVisible());
    assert.equal(await preview.getAttribute("src"), src);
    assert.equal(await input.inputValue(), labels.message);
    assert.ok(await input.isEditable());
    for (const action of [send, add, remove]) assert.ok(await action.isEnabled());
    if (!dm) {
      // Another device occupied the last slot after our optimistic check.
      // A definitive rejection must perform another check even with the same caption.
      assert.equal(quota.checks, 1);
      quota.used = 20;
      await send.tap();
      await page.waitForFunction(() => !document.querySelector("dialog[data-event-chat] button[type=submit]").disabled);
      assert.equal(quota.checks, 2);
      assert.equal(sent.length, 1);
    }
    await remove.tap();
    await preview.waitFor({ state: "hidden" });
    assert.equal(await input.inputValue(), labels.message);
    assert.equal(sent.length, 1);
  });
}

async function checkLayout(chat, width) {
  const failures = await chat.evaluate((dialog, width) => {
    const problems = [], bounds = dialog.getBoundingClientRect();
    if (innerWidth !== width || bounds.left < -1 || bounds.right > width + 1 ||
        bounds.top < -1 || bounds.bottom > innerHeight + 1) problems.push("dialog outside viewport");
    const visible = node => node.getClientRects().length && getComputedStyle(node).visibility === "visible";
    const blocks = dialog.querySelectorAll("h2,form,[role=log],article,[role=region],[data-chat-tile]");
    for (const node of [dialog, ...blocks]) {
      if (!visible(node)) continue;
      if (node.scrollWidth > node.clientWidth + 1) problems.push(node.tagName + " horizontal overflow");
      if (node.tagName === "H2" && node.scrollHeight > node.clientHeight + 1) problems.push("clipped title");
    }
    const actions = [...dialog.querySelectorAll("button:enabled,textarea:enabled")].filter(visible);
    if (!actions.length) problems.push("no controls");
    const boxes = [];
    for (const node of actions) {
      const name = node.getAttribute("aria-label") || node.innerText;
      const r = node.getBoundingClientRect(), log = node.closest('[role="log"]');
      const parent = log ? log.getBoundingClientRect() : bounds;
      if (r.height < 48 || r.width < 48) problems.push(name + " small target");
      if (r.left < parent.left - 1 || r.right > parent.right + 1 || node.scrollWidth > node.clientWidth + 1)
        problems.push(name + " clipped horizontally");
      // Controls beyond the scrollable log's vertical edges may share screen
      // coordinates with the composer. Only compare within one scroll area.
      for (const other of boxes) {
        if (other.log === log && Math.min(r.right, other.r.right) > Math.max(r.left, other.r.left) + 0.5 &&
            Math.min(r.bottom, other.r.bottom) > Math.max(r.top, other.r.top) + 0.5)
          problems.push(name + " overlaps " + other.name);
      }
      boxes.push({ name, r, log });
    }
    return problems;
  }, width);
  assert.deepEqual(failures, []);
}

for (const [width, height] of [[320, 568], [390, 844]]) for (const [language, labels] of Object.entries(copy)) {
  test("chat touch controls and multiline draft at " + width + "px in " + language, async t => {
    const { page, chat, input, button, sent } = await open(t, width, height, language);
    const preview = chat.getByAltText(labels.preview, { exact: true });
    const checkSubmits = async expected => {
      assert.equal(await page.evaluate(() => window.chatSubmits), expected);
      assert.equal(sent.length, expected);
    };
    async function choose() {
      const [picker] = await Promise.all([page.waitForEvent("filechooser"), button(labels.add).tap()]);
      await picker.setFiles({ name: "Hike.png", mimeType: "image/png", buffer: png });
      await preview.waitFor();
      assert.equal(await input.getAttribute("aria-label"), labels.caption);
    }
    for (const name of [labels.add, labels.send, labels.refresh, labels.mute, labels.close])
      await button(name).waitFor();
    assert.equal(await input.getAttribute("aria-label"), labels.write);
    await checkLayout(chat, width);
    await button(labels.mute).tap();
    await button(labels.unmute).waitFor();
    await button(labels.refresh).tap();
    await choose();
    await page.setViewportSize({ width, height: 360 });
    await input.tap();
    const firstLine = "Écho".repeat(85);
    await page.keyboard.insertText(firstLine);
    await page.keyboard.press("Enter");
    await page.keyboard.insertText(labels.message);
    const caption = firstLine + "\n" + labels.message;
    assert.equal(await input.inputValue(), caption);
    await checkLayout(chat, width);
    await button(labels.remove).tap();
    await preview.waitFor({ state: "hidden" });
    assert.ok(await input.evaluate(node => document.activeElement === node));
    assert.equal(await input.getAttribute("aria-label"), labels.write);
    assert.equal(await input.inputValue(), caption);
    await choose();
    assert.equal(await input.inputValue(), caption);
    await checkSubmits(0);
    await button(labels.send).tap();
    await preview.waitFor({ state: "hidden" });
    await chat.getByRole("log").getByText(caption, { exact: true }).waitFor();
    assert.equal(await input.inputValue(), "");
    await checkSubmits(1);
    await page.setViewportSize({ width, height });
    await chat.locator("[data-chat-tile]").scrollIntoViewIfNeeded();
    await button(labels.save).waitFor();
    await checkLayout(chat, width);
    await input.tap();
    await page.keyboard.insertText(labels.message);
    await button(labels.send).tap();
    await chat.getByRole("log").getByText(labels.message, { exact: true }).waitFor();
    await checkSubmits(2);
    assert.deepEqual(sent, [{ kind: "photo", body: caption }, { kind: "text", body: labels.message }]);
    await button(labels.close).tap();
    await chat.waitFor({ state: "detached" });
    await checkSubmits(2);
  });
}
