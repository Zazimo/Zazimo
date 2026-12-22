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
  },
  fr: {
    write: "Écrire un message", caption: "Légende (facultative)", send: "Envoyer",
    add: "Ajouter une photo", remove: "Retirer la photo", preview: "Aperçu de la photo",
    mute: "Mettre le chat en sourdine", unmute: "Activer les notifications", refresh: "Actualiser",
    close: "Fermer", save: "Télécharger la photo", message: "J’arrive à huit heures.",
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

async function open(t, width, height, language) {
  const page = await browser.newPage({
    viewport: { width, height }, hasTouch: true, isMobile: true, locale: language, serviceWorkers: "block",
  });
  const errors = [], sent = [];
  page.on("pageerror", error => errors.push(error.message));
  t.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  page.setDefaultTimeout(7500);
  const event = randomUUID(), user = randomUUID(), author = randomUUID(), photo = randomUUID();
  const title = "ZAZIMO " + "Montagne".repeat(12);
  const pin = { id: randomUUID(), author_id: author, body: "Hike".repeat(40),
    created_at: new Date(Date.now() - 60000).toISOString() };
  const rows = [pin];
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
      bytes = req.postDataBuffer();
      const receipt = { id: photo, author_id: user, event_id: event };
      rows.unshift({ ...receipt, body, created_at: new Date().toISOString(), event_chat_photos: { message_id: photo } });
      return route.fulfill({ status: 201, json: receipt });
    }
    if (url.origin !== api || !path.startsWith("/rest/v1/")) return route.abort();
    const reply = json => route.fulfill({ json, headers: { "access-control-allow-origin": site } });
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
  await page.evaluate(({ event, user, author, title, language }) => {
    session = { user: { id: user }, access_token: "offline-member" };
    participants = [{ event_id: event, user_id: user }];
    // Include both participant and organizer controls in the layout checks.
    openEventChat({ id: event, name: title, organizer_id: language === "fr" ? user : author });
    window.chatSubmits = 0;
    document.querySelector("dialog[data-event-chat] form").addEventListener("submit", () => window.chatSubmits++);
  }, { event, user, author, title, language });
  const chat = page.locator("dialog[data-event-chat][open]");
  const button = name => chat.getByRole("button", { name, exact: true });
  const input = chat.locator("form textarea");
  await chat.getByRole("region").getByText(pin.body, { exact: true }).waitFor();
  assert.ok((await chat.locator("h2").innerText()).includes(title));
  return { page, chat, input, button, sent };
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
