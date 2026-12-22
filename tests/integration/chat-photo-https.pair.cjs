// End-to-end test for an isolated HTTPS host. Both accounts sign in through
// the invitation link. No browser responses, credentials or UI state are faked.
const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");

async function exercisePair({ browser, site, api: backend, key, event, organizer, participant, verifyRows, leave = false }) {
  const { fixtures } = await import("../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs");
  const origin = new URL(site);
  assert.ok(origin.protocol === "https:" && site === origin.origin);
  const disposable = site === "https://127.0.0.1:54989";
  assert.ok(disposable || !leave);
  if (disposable) assert.equal(backend, site);
  else {
    const { checkOrigin } = await import("../../supabase/chat-photos/project.mjs");
    const { checkStagingProject } = await import("../../supabase/chat-photos/staging-project.mjs");
    checkOrigin(site);
    checkStagingProject(new URL(backend).hostname.split(".")[0], backend, key);
  }
  for (const id of [organizer.id, participant.id, event])
    assert.match(id, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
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
    await context.route("**/*", route => {
      const request = route.request(), url = new URL(request.url());
      const web = url.origin === site && (url.pathname.startsWith("/Zazimo/") ||
        url.pathname === "/event-chat-photos/" + event + "/photo.webp");
      const service = url.origin === backend && (url.pathname.startsWith("/rest/v1/") ||
        url.pathname === "/auth/v1/token");
      return !request.redirectedFrom() && (web || service) ? route.continue() : route.abort("blockedbyclient");
    });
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
    const refresh = () => press(button("Obnoviť"));
    const downloads = [];
    page.on("download", item => downloads.push(item));
    await page.goto(site + "/Zazimo/?event=" + encodeURIComponent(event));
    await page.locator("#languageSelect").selectOption("sk");
    step(name + " login");
    await press(page.locator("#authOpen"));
    await page.locator("#email").fill(account.email);
    await page.locator("#password").fill(account.password);
    const [login] = await Promise.all([
      page.waitForResponse(r => r.url() === backend + "/auth/v1/token?grant_type=password" &&
        r.request().method() === "POST"),
      press(page.locator("#loginBtn")),
    ]);
    assert.ok(login.ok() && login.request().headers().apikey === key &&
      (await login.json()).user?.id === account.id);
    step(name + " verify empty test activity");
    await page.locator("#eventDialog[open] #eventChatOpen").waitFor();
    // Both actors must see the exact pair, no other role, no conversation
    // and an event intentionally marked for this single-use fixture.
    const empty = await page.evaluate(async ({ id, host, guest }) => {
      const suffix = "?event_id=eq." + id;
      const [events, attendees, roles, posts, pins, mutes] = await Promise.all([
        api("/rest/v1/events?id=eq." + id + "&select=organizer_id,title"),
        api("/rest/v1/event_participants" + suffix + "&select=user_id&limit=2"),
        api("/rest/v1/event_coordinators" + suffix + "&select=user_id&limit=1"),
        api("/rest/v1/event_chat_messages" + suffix + "&select=id&limit=1"),
        api("/rest/v1/event_chat_pins" + suffix + "&select=message_id&limit=1"),
        api("/rest/v1/event_chat_mutes" + suffix + "&select=user_id&limit=1"),
      ]);
      return events.length === 1 && events[0].organizer_id === host &&
        events[0].title === "ZAZIMO test " + id && attendees.length === 1 &&
        attendees[0].user_id === guest && [roles, posts, pins, mutes].every(rows => rows.length === 0);
    }, { id: event, host: organizer.id, guest: participant.id });
    assert.ok(empty);
    step(name + " event detail and chat");
    await press(page.locator("#eventDialog[open] #eventChatOpen"));
    await button("Stíšiť čet").waitFor();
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
    step(name + " check own photo quota");
    // Both authors are making their first upload to this empty activity.
    // Listen for both responses before submitting. If the proxy drops the RPC,
    // report that failure immediately instead of timing out on the photo POST.
    const [upload] = await Promise.all([
      page.waitForResponse(r => r.url() === site + "/event-chat-photos/" + event + "/photo.webp" &&
        r.request().method() === "POST"),
      page.waitForResponse(r => r.url() === backend + "/rest/v1/rpc/my_event_chat_photo_quota" &&
        r.request().method() === "POST").then(async response => {
        console.log(name, "quota HTTP", response.status());
        assert.equal(response.status(), 200);
        assert.deepEqual(response.request().postDataJSON(), { p_event_id: event });
        const quota = await response.json();
        assert.equal(quota.used, 0);
        assert.ok(quota.max_photos === 5 || (!disposable && quota.max_photos === 20));
        step(name + " upload");
      }),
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
      return r.request().method() === "GET" && url.origin === backend && url.pathname === "/rest/v1/event_chat_photos" &&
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
  async function retract(sender, id) {
    step(sender.name + " retract own photo");
    const article = sender.chat.getByRole("article").filter({
      has: sender.page.locator('[data-chat-tile="' + id + '"]'),
    });
    const remove = article.getByRole("button", { name: "Odstrániť", exact: true });
    sender.page.once("dialog", dialog => dialog.type() === "confirm" &&
      dialog.message() === "Odstrániť túto správu?" ? dialog.accept() : dialog.dismiss());
    const [reply] = await Promise.all([
      sender.page.waitForResponse(r => r.request().method() === "DELETE" &&
        r.url() === backend + "/rest/v1/event_chat_messages?id=eq." + id + "&event_id=eq." + event),
      sender.press(remove),
    ]);
    assert.ok(reply.ok());
    await tile(sender, id).waitFor({ state: "detached" });
  }
  async function expectDenied(viewer, id, { save, image }) {
    step(viewer.name + " refuse download and retire preview");
    const [denied] = await Promise.all([freshRead(viewer, id), viewer.press(save)]);
    assert.equal(denied.status(), 200);
    assert.deepEqual(await denied.json(), []);
    await save.waitFor({ state: "hidden" });
    await image.waitFor({ state: "detached" });
    await viewer.refresh();
    await tile(viewer, id).waitFor({ state: "detached" });
  }
  try {
    const desktop = await open(organizer, false);
    const mobile = await open(participant, true);
    step("mute participant notifications");
    await mobile.press(mobile.button("Stíšiť čet"));
    await mobile.button("Zapnúť upozornenia").waitFor();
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
    if (disposable) verifyRows();
    const stale = await preview(desktop, second);
    await retract(mobile, second);
    await expectDenied(desktop, second, stale);
    await desktop.button("✓ Pripnuté").waitFor();
    step("reopen mobile chat and check stored preferences");
    await mobile.press(mobile.button("Zavrieť"));
    await mobile.chat.waitFor({ state: "detached" });
    await mobile.press(mobile.page.locator("#eventDialog[open] #eventChatOpen"));
    await mobile.button("Zapnúť upozornenia").waitFor();
    await mobile.button("✓ Prečítané").waitFor();
    const pinned = await preview(mobile, first);
    if (leave) {
      step("withdraw participant with organizer preview open");
      // Only the disposable stack supports self-withdrawal. Exercise the
      // ordinary authenticated client while the image remains on screen.
      const departed = await mobile.page.evaluate(async ({ id, user }) => {
        const rows = await api("/rest/v1/event_participants?event_id=eq." + id + "&user_id=eq." + user,
          { method: "DELETE", headers: { Prefer: "return=representation" } });
        return rows.length === 1 && rows[0].event_id === id && rows[0].user_id === user;
      }, { id: event, user: participant.id });
      assert.ok(departed);
      await expectDenied(mobile, first, pinned);
      await retract(desktop, first);
    } else {
      await retract(desktop, first);
      await expectDenied(mobile, first, pinned);
    }
    await mobile.chat.locator("[data-chat-tile]").first().waitFor({ state: "detached" });
    await mobile.chat.getByRole("region").waitFor({ state: "hidden" });
    await desktop.chat.getByRole("region").waitFor({ state: "hidden" });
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
