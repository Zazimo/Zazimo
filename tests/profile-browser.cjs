'use strict';
// node --test tests/profile-browser.cjs. Use the actual Pages HTML and a private,
// in-memory replica of the two account sessions. No real endpoints or files.
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { before, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { chromium } = require("playwright");

const site = "https://profile.example.invalid";
const api = "https://profile-api.example.invalid";
const read = "/rest/v1/rpc/my_profile_details", save = "/rest/v1/rpc/save_profile_details";
const html = readFileSync(join(__dirname, "../index.html"), "utf8")
  .replace(/const API="[^"]+";/, 'const API="' + api + '";')
  .replace(/const KEY="[^"]+";/, 'const KEY="offline-test";');
assert.ok(html.includes('const API="' + api + '";') && html.includes('const KEY="offline-test";'));
const rpc = "/rest/v1/rpc/my_profile_photos";
const bucket = "/storage/v1/object/avatars", download = "/storage/v1/object/authenticated/avatars/";
// One pixel for the second account. A blob URL cannot tell us whose image was decoded.
const smallAvatar = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
// Synthetic 3 x 2 JPEG used by the album, selected by its decoded dimensions.
const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAACAAMBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8ADf/Z", "base64");
let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => browser?.close());

function account(total, name) {
  const id = randomUUID(), now = Date.now() - 60000;
  const paths = Array.from({ length: total }, (_, i) => id + "/avatar-" + (now - i) + ".jpg");
  // The newest upload need not be the current photo.
  return { id, paths, revision: 0, current: paths[Math.floor(total / 2)], token: "offline-" + id,
    display_name: name, city: name + " City", bio: "Výlet " + name, interests: ["Hiking", name], hidden_fields: [] };
}

async function setup(t, mode = "ok", total = 50, limit = 50, viewport = {width:390,height:844}) {
  const owner = account(total, "Alex"), other = account(1, "Sam");
  owner.limit = limit;
  other.limit = 10;
  other.hidden_fields = ["city", "avatar_path"];
  const state = { mode, reads: 0, reservations: 0, deletes: [], uploads: [], updates: [], writes: [], ownerReads: 0, fallback: [], errors: [] };
  const details = ({ id, current, display_name, city, bio, interests, hidden_fields, revision }) =>
    ({ id, avatar_path: current, display_name, city, bio, interests, hidden_fields, revision });
  const page = await browser.newPage({
    viewport, isMobile: viewport.width<500, hasTouch: viewport.width<500, locale: "sk-SK", serviceWorkers: "block",
  });
  page.setDefaultTimeout(7500);
  page.on("pageerror", e => state.errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(state.errors, []); });
  await page.context().route("**/*", route => {
    const req = route.request(), method = req.method(), url = new URL(req.url()), path = url.pathname;
    if (url.origin === site && path === "/Zazimo/" && method === "GET")
      return route.fulfill({ contentType: "text/html", body: html });
    if (url.origin !== api) return route.abort();
    if (path.startsWith("/storage/v1/object/sign/") || path.startsWith("/storage/v1/object/public/")) {
      state.errors.push("Avatar access must use an authenticated download");
      return route.abort();
    }
    const headers = { "access-control-allow-origin": site, "access-control-allow-methods": "GET, POST, DELETE",
      "access-control-allow-headers": "apikey, authorization, content-type, prefer, x-upsert" };
    const reply = (json, status = 200) => route.fulfill({ json, status, headers });
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers });
    const actor = [owner, other].find(a => req.headers().authorization === "Bearer " + a.token);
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
    if (path === "/rest/v1/rpc/my_profile_photo_limit") {
      if (method !== "GET") state.errors.push("Expected a GET for the photo allowance");
      return state.mode === "capError" ? reply({ message: "Unavailable" }, 503) : reply(actor.limit);
    }
    if (path === "/rest/v1/rpc/reserve_profile_photo" && method === "POST") {
      state.reservations++;
      if (actor.paths.length >= actor.limit)return reply({message:"profile_photo_limit"},400);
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
      if (name!==actor.pending || !name.startsWith(actor.id + "/") || actor.paths.length >= actor.limit || actor.paths.includes(name)) {
        state.errors.push("Unexpected avatar upload");
        return reply({ message: "Denied" }, 403);
      }
      actor.paths.unshift(name); actor.pending=null;
      return reply({ Key: "avatars/" + name });
    }
    if (path === read && method === "GET") {
      state.ownerReads++;
      if (state.mode === "missing") return reply({ code: "PGRST202", message: "Missing RPC" }, 404);
      if (state.mode === "error") return reply({ message: "Unavailable" }, 503);
      if (state.mode === "unknown") return reply({ code: "NOT_FOUND", message: "Unknown" }, 404);
      return reply(details(actor));
    }
    if (path === "/rest/v1/profiles") {
      if (method !== "GET") {
        state.errors.push("Unexpected legacy profile write");
        return reply({ message: "Denied" }, 403);
      }
      if (url.searchParams.get("id") === "eq." + actor.id) {
        state.fallback.push(actor.id);
        const { hidden_fields, revision, ...projection } = details(actor);
        return reply([{ ...projection, display_name: "Public name only" }]);
      }
      return reply([]);
    }
    if (path === save && method === "POST") {
      const body = req.postDataJSON();
      state.writes.push({ owner: actor.id, body });
      if (body.p_revision !== actor.revision) return reply({ code: "P0001", message: "profile_changed" }, 400);
      Object.assign(actor, { display_name: body.p_display_name, city: body.p_city, bio: body.p_bio,
        interests: body.p_interests, hidden_fields: body.p_hidden_fields, revision: actor.revision + 1 });
      return reply(details(actor));
    }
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
  const login = actor => page.evaluate(user => setSession(user),
    actor ? { user: { id: actor.id }, access_token: actor.token } : null);
  async function expand() {
    if (!await panel.evaluate(el => el.open)) await panel.locator("summary").tap();
  }
  async function expectCount(n, cap = 50) {
    await page.locator("#profilePhotoCount").filter({ hasText: new RegExp("\\b" + n + "\\s*/\\s*" + cap + "\\b") }).waitFor();
    assert.equal(await remove.count(), n - 1);
    assert.equal(await upload.isDisabled(), n >= cap);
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
  if (mode !== "defer") await login(owner);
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
  await expectCount(1, 10);
  await page.evaluate(async () => {
    window.releaseAlbum();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expectCount(1, 10);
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

test("the tenth Free photo is accepted and an eleventh cannot start a second reservation", async t => {
  const { owner, state, page, upload, expand, expectCount } = await setup(t, "ok", 9, 10);
  await expand();
  await expectCount(9, 10);
  const input = page.locator("#avatarFile");
  await input.setInputFiles({ name: "ten.jpg", mimeType: "image/jpeg", buffer: jpeg });
  await upload.tap();
  await expectCount(10, 10);
  assert.equal(owner.current, state.uploads[0]);
  await input.setInputFiles({ name: "eleven.jpg", mimeType: "image/jpeg", buffer: jpeg });
  await upload.evaluate(button => button.click());
  assert.equal(await upload.isDisabled(), true);
  assert.equal(state.reservations, 1);
  assert.equal(state.uploads.length, 1);
  assert.equal(owner.paths.length, 10);
});

test("downgrading from Premium preserves all 50 photos and permits choosing an earlier image", async t => {
  const { owner, state, page, retry, expand, expectCount } = await setup(t);
  const paths = [...owner.paths];
  await expand();
  await expectCount(50);
  owner.limit = 10;
  await retry.tap();
  await expectCount(50, 10);
  assert.equal(await page.locator("#profilePhotoList img").count(), paths.length);
  const first = page.locator("#profilePhotoList button[data-avatar-select]").first();
  const response = page.waitForResponse(r => r.url() === api + "/rest/v1/rpc/choose_profile_photo" &&
    r.request().method() === "POST");
  await first.tap();
  assert.equal((await response).status(), 200);
  await page.waitForFunction(path =>
    document.querySelector("#profilePhotoList strong")?.parentElement?.querySelector("img")?.dataset.avatarPath === path,
    paths[0]);
  await expectCount(50, 10);
  assert.deepEqual(owner.paths, paths);
  assert.equal(owner.current, paths[0]);
  assert.deepEqual([state.deletes, state.uploads], [[], []]);
});

test("a missing allowance never enables a Premium upload and can be refreshed", async t => {
  const { state, retry, expand, expectCount } = await setup(t, "capError", 12);
  await expand();
  await expectCount(12, 10);
  state.mode = "ok";
  await retry.tap();
  await expectCount(12, 50);
  assert.deepEqual([state.deletes, state.uploads], [[], []]);
});

const tick = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));
const field = (page, name) => page.locator('#profileVisibility input[value="' + name + '"]');

for (const mode of ["missing", "unknown", "error"]) {
  test(mode + " owner RPC keeps the editor read-only until a successful retry", async t => {
    const { owner, state, page, upload } = await setup(t, mode);
    const saveButton = page.locator("#profileSaveButton");
    const reload = page.locator("#profileReload");
    await reload.waitFor();
    assert.equal(state.ownerReads, 1);
    // Only the specific missing-RPC response permits loading the public projection.
    assert.deepEqual(state.fallback, mode === "missing" ? [owner.id] : []);
    if (mode === "missing") assert.equal(await page.locator("#displayName").inputValue(), "Public name only");
    assert.ok(await saveButton.isDisabled());
    assert.ok(await upload.isDisabled());
    await page.locator("#profileForm").evaluate(node => node.requestSubmit());
    await tick(page);
    assert.deepEqual([state.writes, state.updates, state.uploads], [[], [], []]);
    state.mode = "ok";
    await reload.tap();
    await page.locator("#profileSaveButton:enabled").waitFor();
    assert.equal(await page.locator("#displayName").inputValue(), owner.display_name);
    assert.equal(state.ownerReads, 2);
  });
}

test("all hidden fields survive a profile save, logout, a different login and restoration", async t => {
  const { owner, other, state, page, login } = await setup(t);
  const fields = ["display_name", "city", "bio", "interests", "avatar_path"];
  const expected = { p_display_name: owner.display_name, p_city: "Nitra", p_bio: owner.bio,
    p_interests: owner.interests, p_hidden_fields: fields, p_revision: 0 };
  await page.locator("#city").fill(expected.p_city);
  for (const name of fields) await field(page, name).uncheck();
  await page.locator("#profileSaveButton").tap();
  await page.waitForFunction(() => document.getElementById("profileStatus").textContent.trim() &&
    !document.getElementById("profileSaveButton").disabled);
  assert.deepEqual(state.writes, [{ owner: owner.id, body: expected }]);
  await login(null);
  assert.ok(await page.locator("#profilePanel").isHidden());
  assert.equal(await page.locator("#city").inputValue(), "");
  assert.equal(await page.locator("#myAvatar").getAttribute("src"), null);
  await login(other);
  assert.equal(await page.locator("#displayName").inputValue(), other.display_name);
  for (const name of fields) assert.equal(await field(page, name).isChecked(), !other.hidden_fields.includes(name));
  await login(owner);
  assert.equal(await page.locator("#city").inputValue(), expected.p_city);
  for (const name of fields) assert.ok(!await field(page, name).isChecked());
  await page.waitForFunction(() => document.getElementById("myAvatar").naturalWidth === 3);
  assert.deepEqual(state.fallback, []);
});

test("a late save cannot change another owner's fields or revision", async t => {
  const { owner, other, state, page, login } = await setup(t);
  await field(page, "bio").uncheck();
  await page.evaluate(target => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      const response = await original(...args);
      if (response.url !== target) return response;
      window.fetch = original;
      const snapshot = await response.json();
      await new Promise(resolve => { window.releaseProfile = resolve; });
      return Response.json(snapshot);
    };
  }, api + save);
  await page.locator("#profileSaveButton").tap();
  await page.waitForFunction(() => typeof window.releaseProfile === "function");
  await login(other);
  await page.evaluate(() => window.releaseProfile());
  await tick(page);
  assert.equal(await page.locator("#displayName").inputValue(), other.display_name);
  assert.equal(await field(page, "bio").isChecked(), true);
  await field(page, "interests").uncheck();
  const response = page.waitForResponse(r => r.url() === api + save && r.request().method() === "POST");
  await page.locator("#profileSaveButton").tap();
  assert.equal((await response).status(), 200);
  assert.deepEqual(state.writes.map(w => [w.owner, w.body.p_revision]), [[owner.id, 0], [other.id, 0]]);
});

for (const limit of [10, 50]) {
  test("a transparent PNG becomes a bounded JPEG and is displayed at the " + limit + "-photo tier", async t => {
    const { state, page, upload, expand, expectCount } = await setup(t, "ok", 1, limit);
    await expand();
    await expectCount(1, limit);
    await page.evaluate(({ bucket, download }) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1600;
      canvas.height = 800;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "blue";
      ctx.fillRect(400, 200, 800, 400);
      const input = document.getElementById("avatarFile");
      const original = window.fetch;
      let saved, path;
      // Preserve mock authorization and return the actual uploaded Blob for the
      // new file. Playwright cannot always expose a Blob via request.postData().
      window.fetch = async (target, options) => {
        const response = await original(target, options);
        const url = new URL(target, location.href);
        if (!response.ok) return response;
        if (url.pathname.startsWith(bucket + "/") && options?.method === "POST") {
          saved = options.body;
          path = url.pathname.slice(bucket.length + 1);
          window.uploadedPhoto = { size: saved.size, type: saved.type, header: options.headers["Content-Type"] };
        }
        if (saved && url.pathname === download + path) return new Response(saved);
        return response;
      };
      return new Promise(resolve => canvas.toBlob(png => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([png], "large.png", { type: "image/png" }));
        input.files = transfer.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
        resolve();
      }, "image/png"));
    }, { bucket, download });
    await upload.tap();
    await expectCount(2, limit);
    assert.equal(state.uploads.length, 1);
    const photo = await page.evaluate(() => window.uploadedPhoto);
    assert.equal(photo.header, "image/jpeg");
    assert.equal(photo.type, "image/jpeg");
    assert.ok(photo.size > 0 && photo.size <= 500 * 1024);
    await page.waitForFunction(() => {
      const img = document.getElementById("myAvatar");
      return img.complete && img.naturalWidth === 1200 && img.naturalHeight === 600;
    });
    const pixels = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      ctx.drawImage(document.getElementById("myAvatar"), 0, 0, canvas.width, canvas.height);
      return [[5, 5], [150, 75]].map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]);
    });
    assert.ok(pixels[0].every(channel => channel > 245));
    assert.ok(pixels[1][0] < 15 && pixels[1][1] < 15 && pixels[1][2] > 240);
  });
}

test("a corrupt JPEG never reaches Storage or changes the current photo", async t => {
  const { owner, state, page, upload, expand, expectCount } = await setup(t, "ok", 1, 10);
  const current = owner.current;
  await expand();
  await expectCount(1, 10);
  await page.locator("#avatarFile").setInputFiles({
    name: "broken.jpg", mimeType: "image/jpeg", buffer: Buffer.from("Not a photo"),
  });
  await upload.tap();
  await page.waitForFunction(() => document.getElementById("profileStatus").textContent.trim() &&
    !document.getElementById("uploadAvatar").disabled);
  assert.deepEqual([state.uploads, state.updates, state.deletes], [[], [], []]);
  assert.equal(owner.current, current);
});

test("account privacy controls: eight locales, exact partial export, manual review and lost cancel on mobile and desktop", async t=>{
 for(const viewport of [{width:390,height:844},{width:1280,height:800}]){
  const {owner,other,page,login}=await setup(t,"ok",1,10,viewport);
  await page.evaluate(({origin,owner,other})=>{
   const originalFetch=window.fetch,originalClick=HTMLAnchorElement.prototype.click;
   const f=window.privacyFixture={stamps:{},writes:[],statusReads:0,confirmations:[],exports:[],loseCancel:false,blockingGroup:true};
   window.confirm=text=>{f.confirmations.push(text);return true;};
   window.fetch=async(input,init)=>{
    const url=new URL(String(input),location.href),actor=session?.user?.id;
    if(url.origin!==origin)return originalFetch(input,init);
    if(url.pathname==="/rest/v1/rpc/manage_deletion_request"){
     const body=JSON.parse(init.body);
     if(![owner,other].includes(actor)||body.expected_user!==actor)throw Error("wrong actor");
     if(body.action==="status"){f.statusReads++;return Response.json(f.stamps[actor]||null);}
     f.writes.push({actor,action:body.action});
     if(body.action==="request"){f.stamps[actor]="2026-12-30T12:00:00Z";return Response.json(f.stamps[actor]);}
     if(body.action==="cancel"){delete f.stamps[actor];if(f.loseCancel){f.loseCancel=false;throw Error("lost cancel receipt");}return Response.json(null);}
     throw Error("unexpected deletion operation");
    }
    if(url.pathname==="/rest/v1/community_groups"&&url.searchParams.get("select")==="owner_id,id,name"&&f.blockingGroup&&actor===owner)
     return Response.json([{owner_id:owner,id:"fixture-group",name:"Untranslated group name"}]);
    return originalFetch(input,init);
   };
   HTMLAnchorElement.prototype.click=function(){
    if(this.download!=="zazimo-account.json")return originalClick.call(this);
    originalFetch(this.href).then(r=>r.json()).then(data=>f.exports.push(data));
   };
  },{origin:api,owner:owner.id,other:other.id});
  const privacy=page.locator("#accountPrivacy"),summary=privacy.locator(":scope > summary"),check=page.locator("#accountDeletionButton"),result=page.locator("#accountDeletionResult"),exportButton=page.locator("#accountExportButton"),language=page.locator("#languageSelect");
  await summary.click();
  const locales={
   de:["Datenschutz und persönliche Daten","Kontodaten herunterladen (JSON)","Kontolöschung beantragen oder Status prüfen"],
   en:["Privacy and personal data","Download account data (JSON)","Request account deletion or check status"],
   sk:["Súkromie a osobné údaje","Stiahnuť údaje účtu (JSON)","Požiadať o vymazanie účtu alebo skontrolovať stav"],
   cs:["Soukromí a osobní údaje","Stáhnout údaje účtu (JSON)","Požádat o odstranění účtu nebo zkontrolovat stav"],
   pl:["Prywatność i dane osobowe","Pobierz dane konta (JSON)","Złóż wniosek o usunięcie konta lub sprawdź status"],
   hu:["Adatvédelem és személyes adatok","Fiókadatok letöltése (JSON)","Fióktörlés kérése vagy az állapot ellenőrzése"],
   fr:["Confidentialité et données personnelles","Télécharger les données du compte (JSON)","Demander la suppression du compte ou vérifier son statut"],
   es:["Privacidad y datos personales","Descargar los datos de la cuenta (JSON)","Solicitar la eliminación de la cuenta o comprobar el estado"]
  };
  for(const [locale,labels] of Object.entries(locales)){
   await language.selectOption(locale);
   assert.deepEqual([await summary.textContent(),await exportButton.textContent(),await check.textContent()],labels);
   assert.equal(await exportButton.getAttribute("aria-describedby"),"accountPrivacyScope");
   assert.equal(await check.getAttribute("aria-controls"),"accountDeletionResult");
  }
  await language.selectOption("en");
  assert.match(await page.locator("#accountPrivacyScope").textContent(),/JSON export is partial.*Messages and media are not included.*manual review.*does not automatically delete or deactivate/);
  await check.click();
  await result.getByText("Untranslated group name",{exact:true}).waitFor();
  assert.equal(await result.locator("button").count(),0);
  assert.match(await result.textContent(),/Transfer or close/);
  await page.evaluate(()=>window.privacyFixture.blockingGroup=false);await check.click();
  const request=result.getByRole("button",{name:"Request account deletion",exact:true});
  await request.waitFor();
  assert.match(await result.locator("#accountDeletionStatus").textContent(),/manual review.*remains active/);
  assert.equal(await request.getAttribute("aria-describedby"),"accountDeletionStatus");
  await request.evaluate(b=>window.retiredPrivacyRequest=b);
  await request.click();const cancel=result.getByRole("button",{name:"Withdraw request",exact:true});await cancel.waitFor();
  assert.match(await result.locator("#accountDeletionStatus").textContent(),/manual review.*still active/);
  const before=await page.evaluate(()=>window.privacyFixture.statusReads);
  await language.selectOption("sk");
  assert.match(await result.locator("#accountDeletionStatus").textContent(),/manuálne posúdenie.*stále aktívny/);
  await result.getByRole("button",{name:"Stiahnuť žiadosť",exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.privacyFixture.statusReads),before,"locale must not refresh private state or dispatch");
  await language.selectOption("en");
  await page.evaluate(()=>window.privacyFixture.loseCancel=true);await cancel.click();await request.waitFor();
  assert.match(await result.textContent(),/Change not confirmed.*manual review/);
  assert.deepEqual(await page.evaluate(()=>window.privacyFixture.writes),[{actor:owner.id,action:"request"},{actor:owner.id,action:"cancel"}]);
  await exportButton.click();
  await page.waitForFunction(()=>window.privacyFixture.exports.length===1);
  const [exp]=await page.evaluate(()=>window.privacyFixture.exports);
  assert.deepEqual(Object.keys(exp).sort(),["events","exported_at","groups","memberships","notifications","participation","profile","relationships","visits"]);
  assert.equal(exp.profile.id,owner.id);
  assert.equal(await exportButton.getAttribute("aria-describedby"),"accountPrivacyScope");
  await login(other);assert.equal(await privacy.evaluate(el=>el.open),false);
  assert.equal(await result.textContent(),"");
  await summary.click();await check.click();await request.waitFor();
  await page.evaluate(()=>window.retiredPrivacyRequest.onclick());await page.waitForTimeout(100);
  assert.equal(await page.evaluate(()=>window.privacyFixture.writes.length),2);
  assert.match(await result.textContent(),/manual review.*remains active/);
  assert.equal(await exportButton.isEnabled(),true);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),true);
 }
});


