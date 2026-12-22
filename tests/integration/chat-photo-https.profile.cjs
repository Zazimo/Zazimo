// Profile photo ownership and the 50-image limit in the actual app. Only the
// in-memory browser build, synthetic REST responses and test JPEG are served.
const { before, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { chromium } = require("playwright");

const site = "https://profile.example.invalid";
const ref = "abcdefghijklmnopqrst", api = "https://" + ref + ".supabase.co";
const rpc = "/rest/v1/rpc/my_profile_photos";
const bucket = "/storage/v1/object/avatars", download = "/storage/v1/object/authenticated/avatars/";
// One pixel for the second account. A blob URL cannot tell us whose image was decoded.
const smallAvatar = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
let assets, jpeg, browser;
before(async () => {
  const { stagingWeb } = await import("../../supabase/chat-photos/build-staging.mjs");
  const { fixtures } = await import("../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs");
  jpeg = Buffer.from(fixtures.jpeg[1], "base64");
  ({ assets } = await stagingWeb({
    ZAZIMO_ALLOW_STAGING_TESTS: "true", ZAZIMO_STAGING_PROJECT_REF: ref, ZAZIMO_STAGING_URL: api,
    ZAZIMO_STAGING_ANON_KEY: "sb_publishable_fake_stage_only", ZAZIMO_CHAT_STAGING_ORIGIN: site,
  }));
  browser = await chromium.launch();
});
after(async () => browser?.close());

function account(total) {
  const id = randomUUID(), now = Date.now() - 60000;
  const paths = Array.from({ length: total }, (_, i) => id + "/avatar-" + (now - i) + ".jpg");
  // The newest upload need not be the current photo.
  return { id, paths, revision:0, current: paths[Math.floor(total / 2)], token: "offline-" + id };
}

async function setup(t, mode = "ok") {
  const owner = account(50), other = account(1);
  const state = { mode, reads: 0, deletes: [], uploads: [], updates: [], errors: [] };
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "sk-SK", serviceWorkers: "block",
  });
  page.setDefaultTimeout(7500);
  page.on("pageerror", e => state.errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(state.errors, []); });
  await page.context().route("**/*", route => {
    const req = route.request(), method = req.method(), url = new URL(req.url()), path = url.pathname;
    if (url.origin === site && method === "GET") {
      const file = path === "/Zazimo/" ? "Zazimo/index.html" : path.slice(1);
      if (!assets.has(file)) return route.abort();
      const contentType = file.endsWith(".html") ? "text/html" :
        /\.m?js$/.test(file) ? "text/javascript" : file.endsWith(".svg") ? "image/svg+xml" : "application/json";
      return route.fulfill({ contentType, body: assets.get(file) });
    }
    if (url.origin !== api) return route.abort();
    const headers = { "access-control-allow-origin": site, "access-control-allow-methods": "GET, POST, DELETE",
      "access-control-allow-headers": "apikey, authorization, content-type, prefer, x-upsert" };
    const reply = (json, status = 200) => route.fulfill({ json, status, headers });
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers });
    const actor = [owner, other].find(a => req.headers().authorization === "Bearer " + a.token);
    if (actor && method==="GET" && path==="/rest/v1/rpc/my_profile_photo_limit") return reply(50);
    if (method === "DELETE") {
      const body = req.postDataJSON();
      state.deletes.push({ actor: actor?.id, path, body });
      const target = body?.prefixes?.[0];
      if (!actor || path !== bucket || body?.prefixes?.length !== 1 ||
          !actor.paths.includes(target) || actor.current === target) {
        state.errors.push("Unsafe photo deletion");
        return reply({ message: "Denied" }, 403);
      }
      if (state.mode === "denied") return reply({ message: "Denied" }, 403);
      actor.paths.splice(actor.paths.indexOf(target), 1);
      return reply([{ name: target }]);
    }
    if (!actor) return route.abort();
    if (path === "/rest/v1/rpc/reserve_profile_photo" && method === "POST") {
      if(actor.paths.length>=50)return reply({message:"profile_photo_limit"},400);
      actor.pending ??= actor.id+"/avatar-"+randomUUID();
      return reply(actor.pending);
    }
    if (path === rpc) {
      state.reads++;
      if (method !== "POST") state.errors.push("Expected library reconciliation");
      if (state.mode === "unavailable") return reply({ message: "Unavailable" }, 503);
      const rows = actor.paths.map(path => ({ path, is_current: path === actor.current }));
      if (state.mode === "foreign") rows[0].path = other.current;
      return reply(rows);
    }
    if (path.startsWith(download) && method === "GET" && !url.search) {
      const name = path.slice(download.length);
      if (!actor.paths.includes(name)) {
        if (!name.startsWith(actor.id + "/")) state.errors.push("Cross-account album download");
        return reply({ message: "Denied" }, 403);
      }
      return actor === other
        ? route.fulfill({ headers, contentType: "image/png", body: smallAvatar })
        : route.fulfill({ headers, contentType: "image/jpeg", body: jpeg });
    }
    if (path.startsWith(bucket + "/") && method === "POST") {
      const name = path.slice(bucket.length + 1);
      state.uploads.push(name);
      if (name!==actor.pending || !name.startsWith(actor.id + "/") || actor.paths.length >= 50 || actor.paths.includes(name)) {
        state.errors.push("Unexpected avatar upload");
        return reply({ message: "Denied" }, 403);
      }
      actor.paths.unshift(name); actor.pending=null;
      return reply({ Key: "avatars/" + name });
    }
    if (path === "/rest/v1/rpc/my_profile_details" && method === "GET")
      return reply({ id: actor.id, avatar_path: actor.current, display_name: "Test", city: null, bio: null, interests: [], hidden_fields: [], revision: actor.revision });
    if (path === "/rest/v1/rpc/choose_profile_photo" && method === "POST") {
      const body = req.postDataJSON();
      state.updates.push(body);
      if (!actor.paths.includes(body.p_path)) {
        state.errors.push("Unexpected profile update");
        return reply({ message: "Denied" }, 403);
      }
      if(body.p_revision!==actor.revision)return reply({code:"P0001",message:"profile_changed"},400);
      actor.current = body.p_path;
      return reply(++actor.revision);
    }
    // Unrelated signed-in page refreshes receive empty lists, never live data.
    if (path.startsWith("/rest/v1/") && ["GET", "POST"].includes(method)) return reply([]);
    return route.abort();
  });
  await page.goto(site + "/Zazimo/");
  await page.locator("#languageSelect").selectOption("sk");
  const panel = page.locator("#profilePhotoLibrary"), remove = page.locator("#profilePhotoList button[data-avatar-delete]");
  const upload = page.locator("#uploadAvatar"), retry = page.locator("#profilePhotoRefresh");
  const login = actor => page.evaluate(({ id, token }) => setSession({ user: { id }, access_token: token }),
    { id: actor.id, token: actor.token });
  async function expand() {
    if (!await panel.evaluate(el => el.open)) await panel.locator("summary").tap();
  }
  async function expectCount(n) {
    await page.locator("#profilePhotoCount").filter({ hasText: new RegExp("\\b" + n + "\\s*/\\s*50\\b") }).waitFor();
    assert.equal(await remove.count(), n - 1);
    assert.equal(await upload.isDisabled(), n === 50);
  }
  async function confirmOne(accept) {
    const choice = page.waitForEvent("dialog").then(async dialog => {
      const type = dialog.type();
      if (accept && type === "confirm") await dialog.accept();
      else await dialog.dismiss();
      assert.equal(type, "confirm");
    });
    await Promise.all([choice, remove.first().tap()]);
  }
  await login(owner);
  return { owner, other, state, page, panel, remove, upload, retry, login, expand, expectCount, confirmOne };
}

test("50 photos block upload until a confirmed old-photo deletion, then allow one replacement", async t => {
  const { owner, state, page, upload, expand, expectCount, confirmOne } = await setup(t);
  const old = owner.current, originals = new Set(owner.paths);
  await expand();
  await expectCount(50);
  await confirmOne(false);
  await expectCount(50);
  assert.deepEqual(state.deletes, []);
  assert.deepEqual(state.uploads, []);
  await confirmOne(true);
  await expectCount(49);
  const erased = state.deletes[0]?.body.prefixes[0];
  assert.ok(originals.has(erased) && erased !== old);
  assert.deepEqual(state.deletes, [{ actor: owner.id, path: bucket, body: { prefixes: [erased] } }]);
  assert.equal(owner.current, old);
  await page.locator("#avatarFile").setInputFiles({ name: "Test.jpg", mimeType: "image/jpeg", buffer: jpeg });
  await upload.tap();
  await page.waitForFunction(() => document.getElementById("avatarFile").files.length === 0);
  await expectCount(50);
  assert.equal(state.uploads.length, 1);
  assert.deepEqual(state.updates, [{ p_path: state.uploads[0], p_revision:0 }]);
  assert.ok(owner.paths.includes(old) && owner.current !== old && owner.paths.length === 50);
  assert.equal(state.deletes.length, 1);
});

for (const mode of ["unavailable", "foreign"]) {
  test(mode + " photo list prevents deletion or upload and can be retried", async t => {
    const { state, page, remove, upload, retry, expand, expectCount } = await setup(t, mode);
    const response = page.waitForResponse(r => new URL(r.url()).pathname === rpc && r.request().method() === "POST");
    await expand();
    await (await response).finished();
    await retry.waitFor();
    await page.locator("#profilePhotoRefresh:enabled").waitFor();
    assert.ok(state.reads > 0);
    assert.equal(await remove.count(), 0);
    assert.ok(await upload.isDisabled());
    state.mode = "ok";
    await retry.tap();
    await expectCount(50);
    assert.deepEqual([state.deletes, state.uploads, state.updates], [[], [], []]);
  });
}

test("denied Storage deletion does not free a place or trigger another deletion", async t => {
  const { state, page, expand, expectCount, confirmOne } = await setup(t, "denied");
  await expand();
  await expectCount(50);
  const response = page.waitForResponse(r => r.url() === api + bucket && r.request().method() === "DELETE");
  await confirmOne(true);
  assert.equal((await response).status(), 403);
  await page.waitForFunction(() => !document.querySelector("#profilePhotoList button[data-avatar-delete]")?.disabled &&
    document.getElementById("profileStatus").textContent.trim().length > 0);
  await expectCount(50);
  assert.equal(state.deletes.length, 1);
  assert.deepEqual([state.uploads, state.updates], [[], []]);
});

test("a previous account's delayed album cannot replace the new account's current photo", async t => {
  const { owner, other, state, page, panel, expand, login, expectCount } = await setup(t);
  // Return a fully received response late even if the app aborts the old fetch.
  await page.evaluate(target => {
    const fetchPhoto = window.fetch;
    window.fetch = async (...args) => {
      const response = await fetchPhoto(...args);
      if (response.url.split("?")[0] !== target) return response;
      window.fetch = fetchPhoto;
      const snapshot = await response.json();
      await new Promise(resolve => { window.releaseAlbum = resolve; });
      return Response.json(snapshot);
    };
  }, api + rpc);
  await expand();
  await page.waitForFunction(() => typeof window.releaseAlbum === "function");
  await login(other);
  await expand();
  await expectCount(1);
  await page.evaluate(async () => {
    window.releaseAlbum();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expectCount(1);
  assert.equal(await panel.locator('img[data-avatar-path^="' + owner.id + '/"]').count(), 0);
  await page.waitForFunction(() => {
    const img = document.getElementById("myAvatar");
    return img.src.startsWith("blob:") && img.complete && img.naturalWidth === 1;
  });
  assert.deepEqual([state.deletes, state.uploads, state.updates], [[], [], []]);
});

test("an older tab cannot choose a photo after another editor changed visibility", async t => {
  const { owner,state,page,panel,expand,expectCount }=await setup(t);
  await expand();
  await expectCount(50);
  const old=owner.current;
  owner.revision++;
  await page.locator("#profilePhotoList button[data-avatar-select]").first().tap();
  await page.locator("#profileReload:visible").waitFor();
  assert.equal(owner.current,old);
  assert.equal(state.updates.length,1);
  assert.equal(state.updates[0].p_revision,0);
  assert.equal(await panel.evaluate(el=>el.open),false);
  assert.ok(await page.locator("#profileSaveButton").isDisabled());
  await page.locator("#profileReload").tap();
  await page.locator("#profileSaveButton:enabled").waitFor();
  assert.equal(state.updates.length,1);
});
