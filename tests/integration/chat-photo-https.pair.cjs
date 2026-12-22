// End-to-end test for the disposable HTTPS host. Both accounts sign in through
// the invitation link. No browser responses, credentials or UI state are faked.
const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");

async function exercisePair({ browser, site, event, organizer, participant, withdraw }) {
  const { fixtures } = await import("../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs");
  const origin = new URL(site);
  assert.ok(origin.protocol === "https:" && site === origin.origin);
  assert.ok(organizer.id && participant.id && organizer.id !== participant.id);
  const contexts = [];
  let phase = "setup";
  function step(label) {
    phase = label;
    console.log("Chat pair — " + label);
  }
  async function open(account, mobile) {
    const name = mobile ? "mobile participant" : "desktop organizer";
    step(name + " invitation");
    const context = await browser.newContext({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
      locale: "sk-SK", hasTouch: mobile, isMobile: mobile, serviceWorkers: "block",
      acceptDownloads: true,
    });
    contexts.push(context);
    await context.route("**/*", route => new URL(route.request().url()).origin === site
      ? route.continue() : route.abort("blockedbyclient"));
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on("response", response => {
      const path = new URL(response.url()).pathname;
      if (response.status() >= 400 && /^\/(?:rest\/v1\/(?:profiles|events|event_participants|event_coordinators|event_chat_[a-z_]+|event_announcement_reads)|auth\/v1\/token|event-chat-photos\/[^/]+\/photo\.webp)$/.test(path))
        console.log(name, path.startsWith("/event-chat-photos/") ? "photo upload" : path, response.status());
    });
    const press = locator => mobile ? locator.tap() : locator.click();
    const chat = page.locator("dialog[data-event-chat]");
    const button = name => chat.getByRole("button", { name, exact: true });
    const refresh = () => press(button("Aktualisieren"));
    const downloads = [];
    page.on("download", item => downloads.push(item));
    await page.goto(site + "/Zazimo/?event=" + encodeURIComponent(event));
    await page.locator("#languageSelect").selectOption("sk");
    step(name + " login");
    await press(page.locator("#authOpen"));
    await page.locator("#email").fill(account.email);
    await page.locator("#password").fill(account.password);
    const [login] = await Promise.all([
      page.waitForResponse(r => r.url() === site + "/auth/v1/token?grant_type=password" &&
        r.request().method() === "POST"),
      press(page.locator("#loginBtn")),
    ]);
    assert.ok(login.ok() && (await login.json()).user?.id === account.id);
    step(name + " event detail and chat");
    await press(page.locator("#eventDialog[open] #eventChatOpen"));
    await button("Chat stummschalten").waitFor();
    await button("Pridať fotku").waitFor();
    return { page, press, chat, button, name, refresh, downloads, id: account.id };
  }
  async function send(sender, format, caption = "") {
    const { page, press, chat, button, name } = sender;
    step(name + " choose " + format);
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), press(button("Pridať fotku"))]);
    const [mimeType, encoded] = fixtures[format];
    await chooser.setFiles({ name: "Hike." + format, mimeType, buffer: Buffer.from(encoded, "base64") });
    const draft = chat.locator("form img");
    await draft.waitFor();
    if (caption) await chat.locator("form textarea").fill(caption);
    step(name + " upload");
    const [upload] = await Promise.all([
      page.waitForResponse(r => r.url() === site + "/event-chat-photos/" + event + "/photo.webp" &&
        r.request().method() === "POST"),
      press(chat.locator("button[type=submit]")),
    ]);
    assert.equal(upload.status(), 201);
    const receipt = await upload.json();
    assert.ok(receipt.id && receipt.event_id === event && receipt.author_id === sender.id);
    await draft.waitFor({ state: "hidden" });
    await tile(sender, receipt.id).waitFor();
    return receipt.id;
  }
  function tile(viewer, id) {
    return viewer.chat.locator('[data-chat-tile="' + id + '"]');
  }
  async function preview(viewer, id) {
    const frame = tile(viewer, id);
    await frame.scrollIntoViewIfNeeded();
    const save = frame.locator("button[data-chat-download]");
    await save.waitFor();
    return { save, image: frame.locator("img[src]") };
  }
  function freshRead(viewer, id) {
    return viewer.page.waitForResponse(r => {
      const url = new URL(r.url());
      return r.request().method() === "GET" && url.pathname === "/rest/v1/event_chat_photos" &&
        url.searchParams.get("message_id") === "eq." + id;
    });
  }
  async function receive(viewer, id) {
    step(viewer.name + " preview");
    await viewer.refresh();
    const { save, image } = await preview(viewer, id);
    const shown = await image.evaluate(async img => {
      if (!img.src.startsWith("blob:") || !img.naturalWidth) throw Error("No decoded preview");
      return Array.from(new Uint8Array(await (await fetch(img.src)).arrayBuffer()));
    });
    step(viewer.name + " save after fresh read");
    const [response, download] = await Promise.all([
      freshRead(viewer, id), viewer.page.waitForEvent("download"), viewer.press(save),
    ]);
    assert.equal(response.status(), 200);
    const rows = await response.json();
    assert.ok(rows.length === 1 && rows[0].message_id === id && rows[0].mime === "image/webp");
    const fresh = Buffer.from(rows[0].image_base64, "base64");
    assert.ok(fresh.length > 0 && fresh.equals(Buffer.from(shown)));
    assert.equal(download.suggestedFilename(), "ZAZIMO-" + id + ".webp");
    assert.ok(fresh.equals(await readFile(await download.path())));
    return fresh;
  }
  try {
    const desktop = await open(organizer, false);
    const mobile = await open(participant, true);
    step("mute participant notifications");
    await mobile.press(mobile.button("Chat stummschalten"));
    await mobile.button("Benachrichtigungen aktivieren").waitFor();
    const caption = "Stretnutie pri jazere o ôsmej.";
    const first = await send(desktop, "png", caption);
    step("pin organizer photo");
    await desktop.press(desktop.button("📌 Pripnúť oznámenie"));
    await desktop.button("✓ Pripnuté").waitFor();
    const a = await receive(mobile, first);
    await mobile.chat.getByRole("log").getByText(caption, { exact: true }).waitFor();
    step("acknowledge announcement");
    await mobile.chat.getByRole("region").getByText(caption, { exact: true }).waitFor();
    await mobile.press(mobile.button("Potvrdiť prečítanie"));
    await mobile.button("✓ Prečítané").waitFor();
    const second = await send(mobile, "jpeg");
    const b = await receive(desktop, second);
    assert.ok(first !== second && !a.equals(b));
    step("withdraw participant with organizer preview open");
    const { save, image } = await preview(mobile, first);
    await withdraw();
    step("refuse download and retire preview");
    const [denied] = await Promise.all([freshRead(mobile, first), mobile.press(save)]);
    assert.equal(denied.status(), 200);
    assert.deepEqual(await denied.json(), []);
    await save.waitFor({ state: "hidden" });
    await image.waitFor({ state: "detached" });
    await mobile.refresh();
    await mobile.chat.locator("[data-chat-tile]").first().waitFor({ state: "detached" });
    assert.equal(mobile.downloads.length, 1);
    assert.equal(desktop.downloads.length, 1);
    step("passed");
  } catch (error) {
    // Playwright's raw form-action errors can include credentials.
    const reason = error.name === "TimeoutError" ? "timeout" : "failed";
    const line = error.stack?.match(/chat-photo-https\.pair\.cjs:\d+:\d+/)?.[0] || "";
    console.error("Chat pair " + reason + " at " + phase, line);
    throw Error("Chat pair " + reason + " at " + phase);
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
}

module.exports = { exercisePair };
