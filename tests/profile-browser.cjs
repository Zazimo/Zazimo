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
const interestCatalog = readFileSync(join(__dirname, "../data/interest-catalog.json"), "utf8");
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
  const state = { mode, reads: 0, reservations: 0, deletes: [], uploads: [], updates: [], writes: [], ownerReads: 0, fallback: [], errors: [], catalogRequests: 0, catalogFailures: 0 };
  const details = ({ id, current, display_name, city, bio, interests, hidden_fields, revision }) =>
    ({ id, avatar_path: current, display_name, city, bio, interests, hidden_fields, revision });
  const page = await browser.newPage({
    viewport, isMobile: viewport.width<600, hasTouch: true, locale: "sk-SK", serviceWorkers: "block",
  });
  page.setDefaultTimeout(7500);
  page.on("pageerror", e => state.errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(state.errors, []); });
  await page.context().route("**/*", route => {
    const req = route.request(), method = req.method(), url = new URL(req.url()), path = url.pathname;
    if (url.origin === site && path === "/Zazimo/" && method === "GET")
      return route.fulfill({ contentType: "text/html", body: html });
    if (url.origin === site && path === "/Zazimo/data/interest-catalog.json" && method === "GET") {
      state.catalogRequests++;
      if (state.catalogFailures > 0) { state.catalogFailures--; return route.fulfill({ status: 503, body: "Unavailable" }); }
      return route.fulfill({ contentType: "application/json", body: interestCatalog });
    }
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

test("mobile avatar decode deadline revokes the private URL and permits a fresh image",async t=>{
 const {owner,page,state}=await setup(t);
 const result=await page.evaluate(async path=>{
  const img=document.createElement("img");document.body.append(img);
  const oldSet=window.setTimeout,oldClear=window.clearTimeout;
  let expire,release,started;const waiting=new Promise(r=>started=r);
  img.decode=()=>new Promise(r=>{release=r;started();});
  window.setTimeout=(fn,ms,...args)=>ms===10000?(expire=()=>fn(...args),987654321):oldSet(fn,ms,...args);
  window.clearTimeout=id=>{if(id!==987654321)oldClear(id);};
  try{
   // Real card builders create the image and start its read before insertion.
   img.remove();const first=setAvatarSource(img,path);document.body.append(img);await waiting;
   const retired=img.getAttribute("src");const live=avatarObjectUrls.has(retired);
   expire();await first;
   const cleared=!img.hasAttribute("src")&&!avatarObjectUrls.has(retired);
   img.decode=async()=>{};await setAvatarSource(img,path);const fresh=img.getAttribute("src");
   release();await Promise.resolve();
   return {live,cleared,fresh:typeof fresh==="string"&&fresh.startsWith("blob:")&&fresh!==retired,stable:img.getAttribute("src")===fresh,revoked:!avatarObjectUrls.has(fresh)};
  }finally{window.setTimeout=oldSet;window.clearTimeout=oldClear;img.remove();}
 },owner.paths[0]);
 assert.deepEqual(result,{live:true,cleared:true,fresh:true,stable:true,revoked:true});
 assert.equal(state.reservations,0);assert.deepEqual(state.uploads,[]);
});

test("profile album: stalled decoder and encoder unlock without reserving or uploading",async t=>{
 const {owner,state,page,upload,expand,expectCount}=await setup(t,"ok",2,10);
 await expand();await expectCount(2,10);
 const input=page.locator("#avatarFile");
 for(const phase of ["decode","encode"]){
  await input.setInputFiles({name:"fixture.jpg",mimeType:"image/jpeg",buffer:jpeg});
  await page.evaluate(phase=>{
   const decoder=window.createImageBitmap,encoder=HTMLCanvasElement.prototype.toBlob,timer=window.setTimeout;
   const fixture=window.albumStall={phase,decoder,encoder,timer,closed:0,release:null,canvas:null};
   window.setTimeout=(fn,ms,...args)=>timer(fn,ms===20000?500:ms,...args);
   if(phase==="decode")window.createImageBitmap=()=>new Promise(resolve=>fixture.release=()=>resolve({width:3,height:2,close(){fixture.closed++;}}));
   else HTMLCanvasElement.prototype.toBlob=function(callback){fixture.canvas=this;fixture.release=()=>callback(new Blob(["late"],{type:"image/jpeg"}));};
  },phase);
  await upload.tap();
  await page.waitForFunction(()=>window.albumStall.release&&albumOperation===null);
  const cleanup=await page.evaluate(async()=>{
   const f=window.albumStall,unlocked=!document.getElementById("uploadAvatar").disabled;
   const cleared=f.phase==="decode"||f.canvas.width===0&&f.canvas.height===0;
   f.release();await Promise.resolve();await Promise.resolve();
   window.createImageBitmap=f.decoder;HTMLCanvasElement.prototype.toBlob=f.encoder;window.setTimeout=f.timer;
   return {unlocked,cleared,closed:f.phase==="decode"?f.closed:1};
  });
  assert.deepEqual(cleanup,{unlocked:true,cleared:true,closed:1});
  assert.equal(state.reservations,0);assert.deepEqual(state.uploads,[]);
 }
 await input.setInputFiles({name:"retry.jpg",mimeType:"image/jpeg",buffer:jpeg});
 await upload.tap();await expectCount(3,10);
 assert.equal(state.reservations,1);assert.equal(state.uploads.length,1);assert.equal(owner.current,state.uploads[0]);
});

test("profile album: a noncooperative list expires and a late snapshot cannot overwrite recovery",async t=>{
 const {page,expand,expectCount,retry,state}=await setup(t,"ok",2,10);
 await page.evaluate(()=>{
  const original=api,timer=window.setTimeout;
  window.albumReadStall={original,timer,release:null,signal:null};
  window.setTimeout=(fn,ms,...args)=>timer(fn,ms===15000?250:ms,...args);
  api=async(path,options,guard,...rest)=>{
   if(path==="/rest/v1/rpc/my_profile_photos"){
    window.albumReadStall.signal=options.signal;
    return new Promise(resolve=>window.albumReadStall.release=resolve);
   }
   return original(path,options,guard,...rest);
  };
 });
 await expand();
 await page.waitForFunction(()=>window.albumReadStall.release&&albumOperation===null&&albumState?.error===true);
 assert.equal(await page.evaluate(()=>window.albumReadStall.signal.aborted),true);
 await page.evaluate(()=>{api=window.albumReadStall.original;window.setTimeout=window.albumReadStall.timer;});
 await retry.tap();await expectCount(2,10);
 await page.evaluate(async()=>{window.albumReadStall.release([]);await Promise.resolve();await Promise.resolve();});
 await expectCount(2,10);assert.deepEqual([state.deletes,state.uploads,state.updates],[[],[],[]]);
});

test("profile album: lost choice receipt reconciles the exact own profile without replay",async t=>{
 const {owner,state,page,expand,expectCount}=await setup(t,"ok",2,10);
 await expand();await expectCount(2,10);
 const target=owner.paths.find(path=>path!==owner.current);
 await page.evaluate(()=>{
  const original=api,timer=window.setTimeout;
  window.albumChoiceStall={original,timer,release:null};
  window.setTimeout=(fn,ms,...args)=>timer(fn,ms===20000?500:ms,...args);
  api=async(path,options,guard,...rest)=>{
   if(path==="/rest/v1/rpc/choose_profile_photo"){
    const revision=await original(path,options,guard,...rest);
    return new Promise(resolve=>window.albumChoiceStall.release=()=>resolve(revision));
   }
   return original(path,options,guard,...rest);
  };
 });
 await page.locator("#profilePhotoList button[data-avatar-select]").first().tap();
 await page.waitForFunction(target=>window.albumChoiceStall.release&&albumOperation===null&&profileEditor.ready&&profileEditor.revision===1&&document.querySelector("#profilePhotoList strong")?.parentElement?.querySelector("img")?.dataset.avatarPath===target,target);
 assert.equal(owner.current,target);assert.equal(state.updates.length,1);
 await page.evaluate(async()=>{const f=window.albumChoiceStall;api=f.original;window.setTimeout=f.timer;f.release();await Promise.resolve();});
 await expectCount(2,10);assert.equal(state.updates.length,1);assert.equal(state.ownerReads,2);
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


const interestBox=(page,value)=>page.locator('#interestCatalog input[data-interest="'+value+'"]');
const interestSearch=page=>page.locator('#interestCatalog input[type="search"]');
async function openInterests(page) {
 const picker=page.locator("#interestPicker");
 if(!await picker.evaluate(node=>node.open))await picker.locator("summary").first().tap();
}
async function checkedInterests(page,value) {
 return interestBox(page,value).evaluateAll(nodes=>nodes.map(node=>node.checked));
}
test("interest catalog: exact duplicate selections, multilingual search and saved custom values on mobile",async t=>{
 const {owner,state,page}=await setup(t,"ok",1,10);
 await page.locator("#profileSaveButton:enabled").waitFor();
 await openInterests(page);
 await interestSearch(page).waitFor();
 assert.equal(state.catalogRequests,1);
 await interestSearch(page).fill("brunch");
 assert.equal(await interestBox(page,"Brunch").count(),2);
 await interestBox(page,"Brunch").first().check();
 assert.deepEqual(await checkedInterests(page,"Brunch"),[true,true]);
 assert.equal(await page.locator("#interests").inputValue(),"Hiking, Alex, Brunch");
 await interestBox(page,"Brunch").last().uncheck();
 assert.deepEqual(await checkedInterests(page,"Brunch"),[false,false]);
 await page.locator("#interests").fill("Hiking, Custom, Brunch, Picknick");
 assert.deepEqual(await checkedInterests(page,"Brunch"),[true,true]);
 assert.deepEqual(await checkedInterests(page,"Picknick"),[true,true]);
 await interestSearch(page).fill("turystyka gorska");
 assert.ok(await interestBox(page,"Bergwandern").isVisible());
 assert.equal(await interestBox(page,"Brunch").first().isVisible(),false);
 await page.locator("#languageSelect").selectOption("en");
 await page.waitForFunction(()=>document.querySelector('#interestCatalog input[type="search"]')?.placeholder==="Search interests");
 assert.equal(await interestSearch(page).inputValue(),"turystyka gorska");
 assert.ok(await interestBox(page,"Bergwandern").isVisible());
 await interestBox(page,"Bergwandern").check();
 const response=page.waitForResponse(r=>r.url()===api+save&&r.request().method()==="POST");
 await page.locator("#profileSaveButton").tap();
 assert.equal((await response).status(),200);
 assert.equal(state.writes.length,1);
 assert.deepEqual(state.writes[0].body.p_interests,["Hiking","Custom","Brunch","Picknick","Bergwandern"]);
 assert.equal(state.writes[0].owner,owner.id);
 assert.equal(state.catalogRequests,1);
});
test("interest catalog: failure can retry; read-only editor cannot alter selections",async t=>{
 const {page,state}=await setup(t,"missing",1,10);
 await page.locator("#profileReload:visible").waitFor();
 state.catalogFailures=1;
 await openInterests(page);
 await page.locator("#interestCatalog").filter({hasText:"Katalóg nie je dostupný"}).waitFor();
 await page.locator("#interestPicker summary").first().tap();
 await openInterests(page);
 await interestSearch(page).waitFor();
 await interestSearch(page).fill("brunch");
 assert.equal(state.catalogRequests,2);
 assert.ok(await interestBox(page,"Brunch").first().isDisabled());
 const before=await page.locator("#interests").inputValue();
 await interestBox(page,"Brunch").first().evaluate(cb=>{cb.checked=true;cb.dispatchEvent(new Event("change"));});
 assert.equal(await page.locator("#interests").inputValue(),before);
 assert.deepEqual(await checkedInterests(page,"Brunch"),[false,false]);
 state.mode="ok";
 await page.locator("#profileReload").tap();
 await page.locator("#profileSaveButton:enabled").waitFor();
 await openInterests(page);
 await interestSearch(page).waitFor();
 await interestSearch(page).fill("brunch");
 assert.equal(await interestBox(page,"Brunch").first().isDisabled(),false);
 assert.equal(state.catalogRequests,2);
 assert.deepEqual(state.writes,[]);
});
test("interest catalog: an in-flight public catalog cannot restore old profile selections after account switch",async t=>{
 const {page,state,other,login}=await setup(t,"ok",1,10);
 await page.locator("#profileSaveButton:enabled").waitFor();
 await page.evaluate(()=>{
  const original=window.fetch;
  window.fetch=async(...args)=>{
   const response=await original(...args);
   if(!new URL(args[0],location.href).pathname.endsWith("/data/interest-catalog.json"))return response;
   window.fetch=original;
   const data=await response.json();
   await new Promise(resolve=>{window.releaseInterestCatalog=resolve;});
   return Response.json(data);
  };
 });
 await openInterests(page);
 await page.waitForFunction(()=>typeof window.releaseInterestCatalog==="function");
 await page.locator("#interests").fill("Brunch, Alex private draft");
 await login(other);
 await page.locator("#profileSaveButton:enabled").waitFor();
 await openInterests(page);
 await page.evaluate(()=>window.releaseInterestCatalog());
 await interestSearch(page).waitFor();
 assert.equal(state.catalogRequests,1);
 assert.equal(await page.locator("#interests").inputValue(),other.interests.join(", "));
 assert.deepEqual(await checkedInterests(page,"Brunch"),[false,false]);
 await interestSearch(page).fill("brunch");
 await interestBox(page,"Brunch").first().check();
 assert.deepEqual(await checkedInterests(page,"Brunch"),[true,true]);
 assert.equal(await page.locator("#interests").inputValue(),other.interests.join(", ")+", Brunch");
 assert.deepEqual(state.writes,[]);
});

test("account transition retires personal export and old completion cannot unlock a new export", async t => {
  const { owner, other, page, login } = await setup(t, "ok", 1, 10);
  await page.evaluate(({origin,owner,other}) => {
    const originalFetch=window.fetch, originalClick=HTMLAnchorElement.prototype.click;
    window.exportWaits={};window.exportResults=[];
    window.fetch=async (input,init)=>{
      const url=new URL(String(input),location.href);
      const actor=[owner,other].find(id=>url.searchParams.get("organizer_id")==="eq."+id);
      if(url.origin===origin&&url.pathname==="/rest/v1/events"&&actor&&url.searchParams.get("select")?.includes("description")&&url.searchParams.has("offset")){
        await new Promise(resolve=>window.exportWaits[actor]=resolve);
        return Response.json([{organizer_id:actor,id:"activity-"+actor,title:"Private "+actor}]);
      }
      return originalFetch(input,init);
    };
    HTMLAnchorElement.prototype.click=function(){
      if(this.download!=="zazimo-account.json")return originalClick.call(this);
      originalFetch(this.href).then(r=>r.json()).then(data=>window.exportResults.push(data));
    };
  },{origin:api,owner:owner.id,other:other.id});
  const privacy=page.locator("#accountPrivacy"),button=page.locator("#accountExportButton");
  await privacy.locator(":scope > summary").tap();
  await button.tap();
  await page.waitForFunction(id=>typeof window.exportWaits[id]==="function",owner.id);
  assert.equal(await button.isDisabled(),true);
  await login(other);
  assert.equal(await privacy.evaluate(el=>el.open),false);
  assert.equal(await button.isDisabled(),false);
  await privacy.locator(":scope > summary").tap();
  await button.tap();
  await page.waitForFunction(id=>typeof window.exportWaits[id]==="function",other.id);
  await page.evaluate(id=>window.exportWaits[id](),owner.id);
  await tick(page);
  assert.equal(await button.isDisabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.exportResults),[]);
  await page.evaluate(id=>window.exportWaits[id](),other.id);
  await page.waitForFunction(()=>window.exportResults.length===1);
  const [data]=await page.evaluate(()=>window.exportResults);
  assert.equal(data.profile.id,other.id);
  assert.deepEqual(data.events,[{organizer_id:other.id,id:"activity-"+other.id,title:"Private "+other.id}]);
  await page.locator("#accountExportButton:enabled").waitFor();
});

test("ownership view clears synchronously and a detached old button cannot submit on account return", async t => {
  const { owner, other, page, login } = await setup(t,"ok",1,10);
  const group=randomUUID(),requestId=randomUUID();
  await page.evaluate(({origin,owner,other,group,requestId})=>{
    const originalFetch=window.fetch;
    window.transferWrites=[];
    window.confirm=()=>true;
    window.fetch=async(input,init)=>{
      const url=new URL(String(input),location.href);
      if(url.origin!==origin)return originalFetch(input,init);
      const actor=session?.user?.id;
      if(url.pathname==="/rest/v1/community_groups"&&url.searchParams.get("owner_id")==="eq."+actor&&url.searchParams.has("offset"))
        return Response.json([{owner_id:actor,id:group,name:"Group "+actor}]);
      if(url.pathname==="/rest/v1/ownership_transfer_requests"){
        return Response.json([{id:requestId,requester_id:owner,recipient_id:other,group_id:group,event_id:null,status:"pending",created_at:new Date().toISOString(),resolved_at:null}]);
      }
      if(url.pathname==="/rest/v1/profiles"&&url.searchParams.get("select")==="id,display_name")
        return Response.json([{id:owner,display_name:"Alex"},{id:other,display_name:"Sam"}].filter(p=>(url.searchParams.get("id")||"").slice(4,-1).split(",").includes(p.id)));
      if(url.pathname==="/rest/v1/rpc/close_ownership_transfer"){
        window.transferWrites.push({actor,body:JSON.parse(init.body)});
        return Response.json(true);
      }
      return originalFetch(input,init);
    };
  },{origin:api,owner:owner.id,other:other.id,group,requestId});
  const privacy=page.locator("#accountPrivacy"),transfers=page.locator("#accountTransferPanel"),root=page.locator("#accountTransferRoot");
  const open=async()=>{await privacy.locator(":scope > summary").tap();await transfers.locator(":scope > summary").tap();};
  await open();
  const cancel=root.getByRole("button",{name:"Zurückziehen",exact:true});
  await cancel.waitFor();
  await cancel.evaluate(button=>window.oldTransferButton=button);
  await login(other);
  assert.equal(await root.textContent(),"");
  assert.equal(await transfers.evaluate(el=>el.open),false);
  await login(owner);
  await open();
  await cancel.waitFor();
  await page.evaluate(()=>window.oldTransferButton.onclick());
  await tick(page);
  assert.deepEqual(await page.evaluate(()=>window.transferWrites),[]);
  await cancel.tap();
  await page.waitForFunction(()=>window.transferWrites.length===1);
  assert.deepEqual(await page.evaluate(()=>window.transferWrites),[{actor:owner.id,body:{request_id:requestId,decision:"cancelled"}}]);
  await privacy.locator(":scope > summary").tap();
  await page.waitForFunction(()=>document.getElementById("accountTransferRoot").textContent==="");
});

test("visitor and organizer statistics cannot cross an account transition", async t => {
  const { owner, other, page, login }=await setup(t,"ok",1,10);
  await page.evaluate(({origin,owner,other})=>{
    const originalFetch=window.fetch;
    window.privateReads=[];window.privateRelease={};
    window.fetch=async(input,init)=>{
      const url=new URL(String(input),location.href),actor=session?.user?.id;
      if(url.origin!==origin)return originalFetch(input,init);
      const path=url.pathname;
      if(path==="/rest/v1/rpc/my_profile_visit_count"||path==="/rest/v1/rpc/my_organizer_stats"){
        window.privateReads.push({actor,path});
        if(actor===owner){
          await new Promise(resolve=>window.privateRelease[path]=resolve);
          return Response.json(path.endsWith("visit_count")?99:{events:99,registrations:99,capacity:99});
        }
        return Response.json(path.endsWith("visit_count")?2:{events:3,registrations:4,capacity:10});
      }
      if(path==="/rest/v1/premium_entitlements"&&url.searchParams.get("select")==="user_id,valid_until"){
        window.privateReads.push({actor,path});
        return Response.json([]);
      }
      return originalFetch(input,init);
    };
  },{origin:api,owner:owner.id,other:other.id});
  const visitors=page.locator("#visitorsList"),stats=page.locator("#organizerStats");
  await page.locator("#visitorsOpen").tap();
  await page.locator("#organizerStatsOpen").tap();
  await page.waitForFunction(()=>Object.keys(window.privateRelease).length===2);
  await login(other);
  assert.equal(await visitors.textContent(),"");
  assert.equal(await stats.textContent(),"");
  await page.locator("#visitorsOpen").tap();
  await page.locator("#organizerStatsOpen").tap();
  await visitors.getByText("2 Profilbesuche in 30 Tagen").waitFor();
  await stats.getByText("Erstellte Aktivitäten: 3").waitFor();
  await page.evaluate(()=>Object.values(window.privateRelease).forEach(fn=>fn()));
  await tick(page);
  assert.match(await visitors.textContent(),/2 Profilbesuche/);
  assert.match(await stats.textContent(),/Aktivitäten: 3/);
  assert.doesNotMatch(await visitors.textContent(),/99/);
  assert.doesNotMatch(await stats.textContent(),/99/);
  const reads=await page.evaluate(()=>window.privateReads);
  assert.equal(reads.filter(r=>r.path.endsWith("premium_entitlements")&&r.actor===owner.id).length,0);
});

test("closing or timing out an export aborts the same-account operation and permits a fresh complete download", async t => {
  const { owner, page } = await setup(t,"ok",1,10);
  await page.locator("#languageSelect").selectOption("de");
  await page.evaluate(({origin,id})=>{
    const originalFetch=window.fetch, originalClick=HTMLAnchorElement.prototype.click, originalTimer=window.setTimeout;
    window.exportWaits=[];window.exportResults=[];window.exportDeadlines=[];
    window.setTimeout=(fn,ms,...args)=>{
      if(ms===60000){window.exportDeadlines.push(()=>fn(...args));return originalTimer(()=>{},120000);}
      return originalTimer(fn,ms,...args);
    };
    window.fetch=async(input,init)=>{
      const url=new URL(String(input),location.href);
      if(url.origin===origin&&url.pathname==="/rest/v1/events"&&url.searchParams.get("organizer_id")==="eq."+id&&url.searchParams.get("select")?.includes("description")&&url.searchParams.has("offset")){
        const n=window.exportWaits.length;
        await new Promise(resolve=>window.exportWaits.push(resolve));
        return Response.json([{organizer_id:id,id:"activity-"+n,title:"Export "+n}]);
      }
      return originalFetch(input,init);
    };
    HTMLAnchorElement.prototype.click=function(){
      if(this.download!=="zazimo-account.json")return originalClick.call(this);
      originalFetch(this.href).then(r=>r.json()).then(data=>window.exportResults.push(data));
    };
  },{origin:api,id:owner.id});
  const privacy=page.locator("#accountPrivacy"),button=page.locator("#accountExportButton"),summary=privacy.locator(":scope > summary");
  const ready=n=>page.waitForFunction(n=>window.exportWaits.length===n,n);
  await summary.tap();await button.tap();await ready(1);
  await summary.tap();
  await page.waitForFunction(()=>!document.getElementById("accountExportButton").disabled);
  await summary.tap();await button.tap();await ready(2);
  await page.evaluate(()=>window.exportWaits[0]());await tick(page);
  assert.equal(await button.isDisabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.exportResults),[]);
  await page.evaluate(()=>window.exportDeadlines[1]());
  await page.locator("#accountExportButton:enabled").waitFor();
  assert.match(await page.locator("#accountExportStatus").textContent(),/Zeitlimit/);
  assert.deepEqual(await page.evaluate(()=>window.exportResults),[]);
  await button.tap();await ready(3);
  await page.evaluate(()=>window.exportWaits[1]());await tick(page);
  assert.equal(await button.isDisabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.exportResults),[]);
  await page.evaluate(()=>window.exportWaits[2]());
  await page.waitForFunction(()=>window.exportResults.length===1);
  const [data]=await page.evaluate(()=>window.exportResults);
  assert.equal(data.profile.id,owner.id);
  assert.deepEqual(data.events,[{organizer_id:owner.id,id:"activity-2",title:"Export 2"}]);
  await page.locator("#accountExportButton:enabled").waitFor();
});

test("account deletion request view retires on close and reconciles ambiguous responses without replay", async t => {
  const { owner,page }=await setup(t,"ok",1,10);
  await page.locator("#languageSelect").selectOption("de");
  await page.evaluate(({origin,id})=>{
    const originalFetch=window.fetch,originalTimer=window.setTimeout;
    window.confirm=()=>true;
    window.deleteFixture={stamp:null,mode:"normal",reads:0,writes:[],wait:null,expire:null};
    const f=window.deleteFixture;
    window.setTimeout=(fn,ms,...args)=>{
      if(ms===15000&&f.mode==="stallStatus"&&!f.expire){f.expire=()=>fn(...args);return originalTimer(()=>{},60000);}
      return originalTimer(fn,ms,...args);
    };
    window.fetch=async(input,init)=>{
      const url=new URL(String(input),location.href);
      if(url.origin!==origin)return originalFetch(input,init);
      if(url.pathname==="/rest/v1/rpc/manage_deletion_request"){
        const body=JSON.parse(init.body);
        if(body.expected_user!==id)throw Error("wrong actor");
        if(body.action==="status"){
          f.reads++;
          if(f.mode==="invalid")return Response.json(false);
          if(f.mode==="badJson")return new Response("not JSON",{status:200,headers:{"Content-Type":"application/json"}});
          if(f.mode==="stallStatus"){await new Promise(resolve=>f.wait=resolve);return Response.json("2020-01-01T00:00:00Z");}
          return Response.json(f.stamp);
        }
        f.writes.push(body.action);
        if(body.action==="request"){f.stamp="2026-12-30T12:00:00Z";if(f.mode==="lost")throw Error("receipt lost");return Response.json(f.stamp);}
        if(body.action==="cancel"){f.stamp=null;return Response.json(null);}
        throw Error("unexpected action");
      }
      if((url.pathname==="/rest/v1/community_groups"||url.pathname==="/rest/v1/events")&&url.searchParams.has("offset"))return Response.json([]);
      return originalFetch(input,init);
    };
  },{origin:api,id:owner.id});
  const privacy=page.locator("#accountPrivacy"),summary=privacy.locator(":scope > summary"),check=page.locator("#accountDeletionButton"),result=page.locator("#accountDeletionResult"),request=result.getByRole("button",{name:"Kontolöschung beantragen",exact:true}),cancel=result.getByRole("button",{name:"Antrag zurückziehen",exact:true});
  await summary.tap();await check.tap();await request.waitFor();
  await request.evaluate(b=>window.retiredDeleteRequest=b);
  await summary.tap();await page.waitForFunction(()=>document.getElementById("accountDeletionResult").textContent==="");
  await summary.tap();await check.tap();await request.waitFor();
  await page.evaluate(()=>window.retiredDeleteRequest.onclick());await tick(page);
  assert.deepEqual(await page.evaluate(()=>window.deleteFixture.writes),[]);
  await page.evaluate(()=>window.deleteFixture.mode="invalid");await check.tap();
  await page.waitForFunction(()=>!document.getElementById("accountDeletionButton").disabled);
  assert.equal(await request.count(),0);assert.match(await result.textContent(),/Prüfung fehlgeschlagen/);
  await page.evaluate(()=>window.deleteFixture.mode="badJson");await check.tap();
  await page.waitForFunction(()=>!document.getElementById("accountDeletionButton").disabled);
  assert.equal(await request.count(),0);assert.match(await result.textContent(),/Prüfung fehlgeschlagen/);
  await page.evaluate(()=>window.deleteFixture.mode="stallStatus");await check.tap();
  await page.waitForFunction(()=>!!window.deleteFixture.wait&&!!window.deleteFixture.expire);
  await page.evaluate(()=>window.deleteFixture.expire());
  await page.waitForFunction(()=>!document.getElementById("accountDeletionButton").disabled);
  assert.match(await result.textContent(),/Zeitlimit/);
  await page.evaluate(()=>window.deleteFixture.mode="normal");await check.tap();await request.waitFor();
  await page.evaluate(()=>window.deleteFixture.wait());await tick(page);
  assert.equal(await cancel.count(),0);
  await page.evaluate(()=>window.deleteFixture.mode="lost");await request.tap();await cancel.waitFor();
  assert.match(await result.textContent(),/nicht bestätigt/);
  assert.deepEqual(await page.evaluate(()=>window.deleteFixture.writes),["request"]);
  await page.evaluate(()=>window.deleteFixture.mode="normal");await cancel.tap();await request.waitFor();
  assert.deepEqual(await page.evaluate(()=>window.deleteFixture.writes),["request","cancel"]);
});

test("ownership transfer view rejects invalid snapshots and reconciles a lost receipt without replay", async t => {
  const { owner,other,page }=await setup(t,"ok",1,10);
  const group=randomUUID(),id=randomUUID();
  await page.evaluate(({origin,actor,peer,group,id})=>{
    const originalFetch=window.fetch,originalTimer=window.setTimeout;
    window.confirm=()=>true;
    window.transferFixture={mode:"normal",status:"pending",writes:[],wait:null,expire:null};
    const f=window.transferFixture;
    window.setTimeout=(fn,ms,...args)=>{
      if(ms===15000&&f.mode==="stall"&&!f.expire){f.expire=()=>fn(...args);return originalTimer(()=>{},60000);}
      return originalTimer(fn,ms,...args);
    };
    const row=()=>({id,group_id:group,event_id:null,requester_id:peer,recipient_id:actor,status:f.status,created_at:"2026-12-29T12:00:00Z",resolved_at:f.status==="pending"?null:"2026-12-30T12:00:00Z"});
    window.fetch=async(input,init)=>{
      const url=new URL(String(input),location.href);
      if(url.origin!==origin)return originalFetch(input,init);
      if(url.pathname==="/rest/v1/ownership_transfer_requests"){
        if(f.mode==="invalid")return Response.json([{...row(),recipient_id:peer}]);
        if(f.mode==="stall"){await new Promise(resolve=>f.wait=resolve);return Response.json([row()]);}
        return Response.json([row()]);
      }
      if(url.pathname==="/rest/v1/rpc/accept_ownership_transfer"){
        f.writes.push(JSON.parse(init.body));f.status="accepted";throw Error("lost receipt");
      }
      if(url.pathname==="/rest/v1/profiles"&&url.searchParams.get("select")==="id,display_name")return Response.json([{id:peer,display_name:"Sam"}]);
      if((url.pathname==="/rest/v1/community_groups"||url.pathname==="/rest/v1/events")&&url.searchParams.has("offset"))return Response.json([]);
      return originalFetch(input,init);
    };
  },{origin:api,actor:owner.id,peer:other.id,group,id});
  const privacy=page.locator("#accountPrivacy"),summary=privacy.locator(":scope > summary"),panel=page.locator("#accountTransferPanel"),heading=panel.locator(":scope > summary"),root=page.locator("#accountTransferRoot");
  const accept=root.getByRole("button",{name:"Annehmen",exact:true}),refresh=root.getByRole("button",{name:"Anfragen aktualisieren"}),retry=root.getByRole("button",{name:"Erneut prüfen"});
  await summary.tap();await heading.tap();await accept.waitFor();
  await accept.evaluate(b=>window.retiredTransfer=b);
  await heading.tap();await page.waitForFunction(()=>document.getElementById("accountTransferRoot").textContent==="");
  await heading.tap();await accept.waitFor();
  await page.evaluate(()=>window.retiredTransfer.onclick());await tick(page);
  assert.deepEqual(await page.evaluate(()=>window.transferFixture.writes),[]);
  await page.evaluate(()=>window.transferFixture.mode="invalid");await refresh.tap();await retry.waitFor();
  assert.equal(await accept.count(),0);
  await page.evaluate(()=>window.transferFixture.mode="stall");await retry.tap();
  await page.waitForFunction(()=>!!window.transferFixture.wait&&!!window.transferFixture.expire);
  await page.evaluate(()=>window.transferFixture.expire());await retry.waitFor();
  await page.evaluate(()=>window.transferFixture.mode="normal");await retry.tap();await accept.waitFor();
  await page.evaluate(()=>window.transferFixture.wait());await tick(page);
  await accept.tap();await refresh.waitFor();
  assert.match(await root.textContent(),/nicht bestätigt/);
  assert.equal(await accept.count(),0);
  assert.deepEqual(await page.evaluate(()=>window.transferFixture.writes),[{request_id:id}]);
});

test("interest catalog: stalled response expires, explicit retry succeeds and retired response cannot replace it",async t=>{
 const {page,state}=await setup(t,"ok",1,10);
 await page.locator("#profileSaveButton:enabled").waitFor();
 await page.evaluate(()=>{
  const originalFetch=window.fetch,originalTimer=window.setTimeout;
  let catalogWaiting=false;
  window.setTimeout=(fn,ms,...args)=>{
   if(ms===15000&&!catalogWaiting&&document.getElementById("interestPicker").open&&!window.catalogDeadline){
    window.catalogDeadline=()=>fn(...args);
    return originalTimer(()=>{},120000);
   }
   return originalTimer(fn,ms,...args);
  };
  window.fetch=async(...args)=>{
   const response=await originalFetch(...args);
   if(!new URL(args[0],location.href).pathname.endsWith("/data/interest-catalog.json")||catalogWaiting)return response;
   catalogWaiting=true;
   const data=await response.json();
   await new Promise(resolve=>window.releaseExpiredCatalog=resolve);
   return Response.json(data.slice(0,1));
  };
 });
 await openInterests(page);
 await page.waitForFunction(()=>typeof window.releaseExpiredCatalog==="function"&&typeof window.catalogDeadline==="function");
 await page.evaluate(()=>window.catalogDeadline());
 const retry=page.locator("#interestCatalog button[data-interest-retry]");
 await retry.waitFor();
 await retry.tap();
 await interestSearch(page).waitFor();
 assert.equal(state.catalogRequests,2);
 await interestSearch(page).fill("brunch");
 assert.equal(await interestBox(page,"Brunch").count(),2);
 await page.evaluate(()=>window.releaseExpiredCatalog());
 await tick(page);
 assert.equal(await interestBox(page,"Brunch").count(),2);
 await interestBox(page,"Brunch").first().check();
 assert.deepEqual(await checkedInterests(page,"Brunch"),[true,true]);
 assert.deepEqual(state.writes,[]);
});

test("owner profile read deadline permits a fresh load and rejects a late previous snapshot",async t=>{
 const {owner,state,page}=await setup(t,"ok",1,10);
 await page.locator("#profileSaveButton:enabled").waitFor();
 await page.evaluate(target=>{
  const original=window.fetch,originalTimer=window.setTimeout;
  window.setTimeout=(fn,ms,...args)=>{
   if(ms===15000&&new Error().stack.includes("loadProfileEditor")){
    window.ownerReadDeadline=()=>fn(...args);return originalTimer(()=>{},120000);
   }
   return originalTimer(fn,ms,...args);
  };
  window.fetch=async(...args)=>{
   const response=await original(...args);
   if(response.url!==target)return response;
   window.fetch=original;
   const snapshot=await response.json();
   await new Promise(resolve=>window.releaseOwnerRead=resolve);
   return Response.json(snapshot);
  };
  void loadProfileEditor(session.user.id,avatarAccountEpoch);
 },api+read);
 await page.waitForFunction(()=>typeof window.releaseOwnerRead==="function"&&typeof window.ownerReadDeadline==="function");
 owner.display_name="Fresh profile";
 await page.evaluate(()=>window.ownerReadDeadline());
 await page.locator("#profileReload:visible").waitFor();
 assert.equal(await page.locator("#profileSaveButton").isDisabled(),true);
 await page.locator("#profileReload").tap();
 await page.locator("#profileSaveButton:enabled").waitFor();
 assert.equal(await page.locator("#displayName").inputValue(),"Fresh profile");
 await page.evaluate(()=>window.releaseOwnerRead());
 await tick(page);
 assert.equal(await page.locator("#displayName").inputValue(),"Fresh profile");
 assert.deepEqual(state.writes,[]);
});
test("lost profile save receipt reconciles the exact committed revision without replay",async t=>{
 const {owner,state,page}=await setup(t,"ok",1,10);
 await page.locator("#profileSaveButton:enabled").waitFor();
 await page.evaluate(target=>{
  const original=window.fetch,originalTimer=window.setTimeout;
  window.setTimeout=(fn,ms,...args)=>{
   if(ms===20000&&new Error().stack.includes("saveProfileEditor")){
    window.ownerSaveDeadline=()=>fn(...args);return originalTimer(()=>{},120000);
   }
   return originalTimer(fn,ms,...args);
  };
  window.fetch=async(...args)=>{
   const response=await original(...args);
   if(response.url!==target)return response;
   window.fetch=original;
   const snapshot=await response.json();
   await new Promise(resolve=>window.releaseOwnerSave=resolve);
   return Response.json(snapshot);
  };
 },api+save);
 await page.locator("#city").fill("Nitra");
 await field(page,"city").uncheck();
 await page.locator("#profileSaveButton").tap();
 await page.waitForFunction(()=>typeof window.releaseOwnerSave==="function"&&typeof window.ownerSaveDeadline==="function");
 assert.equal(owner.revision,1);assert.equal(state.writes.length,1);
 await page.evaluate(()=>window.ownerSaveDeadline());
 await page.locator("#profileSaveButton:enabled").waitFor();
 assert.equal(await page.locator("#profileReload").isHidden(),true);
 assert.equal(state.writes.length,1);assert.equal(state.ownerReads,2);
 await page.evaluate(()=>window.releaseOwnerSave());
 await tick(page);
 await page.locator("#city").fill("Munich");
 await page.locator("#profileSaveButton").tap();
 await page.locator("#profileSaveButton:enabled").waitFor();
 assert.deepEqual(state.writes.map(w=>w.body.p_revision),[0,1]);
 assert.equal(owner.city,"Munich");
});
test("mismatched profile receipt and authoritative snapshot require reload instead of replay",async t=>{
 const {owner,state,page}=await setup(t,"ok",1,10);
 await page.locator("#profileSaveButton:enabled").waitFor();
 await page.evaluate(target=>{
  const original=window.fetch;
  window.fetch=async(...args)=>{
   if(String(args[0])===target){
    window.fetch=original;
    return Response.json({id:session.user.id,revision:1,display_name:"Foreign receipt",city:"Nitra",
     bio:"Wrong",interests:[],avatar_path:null,hidden_fields:[]});
   }
   return original(...args);
  };
 },api+save);
 await page.locator("#city").fill("Unconfirmed draft");
 await page.locator("#profileSaveButton").tap();
 await page.locator("#profileReload:visible").waitFor();
 assert.equal(await page.locator("#profileSaveButton").isDisabled(),true);
 assert.equal(await page.locator("#city").inputValue(),"Unconfirmed draft");
 assert.deepEqual(state.writes,[]);
 assert.equal(owner.revision,0);
 await page.locator("#profileReload").tap();
 await page.locator("#profileSaveButton:enabled").waitFor();
 assert.equal(await page.locator("#city").inputValue(),owner.city);
 assert.deepEqual(state.writes,[]);
});

test("mobile notification pages and preference save recover without duplicate dispatch",async t=>{
 const {owner,page}=await setup(t,"ok",1,10);
 await page.locator("#profileSaveButton:enabled").waitFor();
 await page.evaluate(({origin,user})=>{
  const original=window.fetch,originalTimer=window.setTimeout;
  const fixture=window.notificationPreferenceFixture={writes:[],pages:[],row:{user_id:user,messages:true,friends:true,chats:true,
   transfers:true,friend_events:false,friend_posts:false,reminders:false,event_changes:true,
   quiet_enabled:false,quiet_start:"22:00:00",quiet_end:"07:00:00",timezone:"UTC"}};
  window.setTimeout=(fn,ms,...args)=>{
   if(ms===20000&&new Error().stack.includes("saveNotificationSettings")){
    window.notificationPreferenceDeadline=()=>fn(...args);
    return originalTimer(()=>{},120000);
   }
   return originalTimer(fn,ms,...args);
  };
  window.fetch=async(input,init)=>{
   const url=new URL(String(input),location.href),method=init?.method||"GET";
   if(url.origin!==origin)return original(input,init);
   if(url.pathname==="/rest/v1/notification_preferences"){
    if(method==="GET")return Response.json([{...fixture.row}]);
    if(method==="PATCH"){
     const patch=JSON.parse(init.body);fixture.writes.push(patch);Object.assign(fixture.row,patch);
     if(fixture.writes.length===1){
      await new Promise(resolve=>window.releaseNotificationPreference=resolve);
      return Response.json([{...fixture.row,reminders:false}]);
     }
     return Response.json([{...fixture.row}]);
    }
   }
   if(url.pathname==="/rest/v1/event_change_notifications"&&method==="GET"){
    const older=url.searchParams.has("or");fixture.pages.push(older);
    const count=older?1:101;
    const rows=Array.from({length:Math.min(count,100)},(_,i)=>{
     const n=count-i;return {id:String(n).padStart(4,"0"),title:"Activity "+n,kind:"changed",
      time_changed:true,location_changed:false,created_at:"2026-01-02T03:04:05.001+00:00"};
    });
    return Response.json(rows,{headers:{"Content-Range":"0-"+(rows.length-1)+"/"+count}});
   }
   return original(input,init);
  };
 },{origin:api,user:owner.id});
 await page.locator("#notificationsOpen").tap();
 const list=page.locator("#notificationsList");
 await list.getByRole("button",{name:"Načítať staršie upozornenia"}).waitFor();
 await list.getByRole("button",{name:"Načítať staršie upozornenia"}).tap();
 await list.locator("p").filter({hasText:/Activity 1$/}).waitFor();
 assert.equal(await list.locator("p").filter({hasText:/Activity 1$/}).count(),1);
 const details=page.locator("#notificationsPanel details").first();
 await details.locator("summary").tap();
 const choices=details.locator('input[type="checkbox"]'),reminders=choices.nth(6),changes=choices.nth(7);
 await reminders.waitFor();assert.equal(await reminders.isChecked(),false);
 await reminders.check();
 await page.waitForFunction(()=>window.notificationPreferenceFixture.writes.length===1&&typeof window.releaseNotificationPreference==="function"&&typeof window.notificationPreferenceDeadline==="function");
 assert.equal(await changes.isDisabled(),true);
 await page.evaluate(()=>window.notificationPreferenceDeadline());
 await page.waitForFunction(()=>!document.querySelector("#notificationsPanel details input[type=checkbox]").disabled);
 assert.equal(await reminders.isChecked(),true);
 assert.equal(await page.evaluate(user=>localStorage.getItem("zazimo.reminders."+user),owner.id),"true");
 await page.evaluate(()=>window.releaseNotificationPreference());await tick(page);
 assert.equal(await reminders.isChecked(),true);
 await changes.uncheck();
 await page.waitForFunction(user=>localStorage.getItem("zazimo.eventChanges."+user)==="false",owner.id);
 await list.locator("p").filter({hasText:/Activity 1$/}).waitFor({state:"detached"});
 assert.deepEqual(await page.evaluate(()=>window.notificationPreferenceFixture.writes),[{reminders:true},{event_changes:false}]);
 assert.equal(await page.evaluate(()=>window.notificationPreferenceFixture.pages.filter(Boolean).length),1);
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
  await page.evaluate(()=>window.retiredPrivacyRequest.onclick());await tick(page);
  assert.equal(await page.evaluate(()=>window.privacyFixture.writes.length),2);
  assert.match(await result.textContent(),/manual review.*remains active/);
  assert.equal(await exportButton.isEnabled(),true);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),true);
 }
});


test("ownership transfer recipient choices follow the exact roster and retire stale lookups", async t => {
  const {owner,other,page}=await setup(t,"ok",1,10);
  const first=randomUUID(),second=randomUUID(),event=randomUUID(),third=randomUUID(),unrelated=randomUUID(),receipt=randomUUID();
  await page.evaluate(({origin,actor,peer,first,second,event,third,unrelated,receipt})=>{
    const originalFetch=window.fetch;
    const f=window.transferRosterFixture={mode:"normal",reads:[],profiles:[],writes:[],wait:null};
    window.confirm=()=>true;
    window.fetch=async(input,init)=>{
      const url=new URL(String(input),location.href);
      if(url.origin!==origin)return originalFetch(input,init);
      const q=url.searchParams,path=url.pathname;
      if(path==="/rest/v1/community_groups"&&q.get("owner_id")==="eq."+actor&&q.has("offset"))return Response.json([{owner_id:actor,id:first,name:"First"},{owner_id:actor,id:second,name:"Second"}]);
      if(path==="/rest/v1/events"&&q.get("organizer_id")==="eq."+actor&&q.has("offset"))return Response.json([{organizer_id:actor,id:event,title:"Event"}]);
      if(path==="/rest/v1/ownership_transfer_requests")return Response.json([]);
      if((path==="/rest/v1/community_members"&&q.get("select")==="group_id,user_id")||(path==="/rest/v1/event_participants"&&q.get("select")==="event_id,user_id")){
        const field=path.endsWith("community_members")?"group_id":"event_id",target=q.get(field)?.slice(3);
        f.reads.push({target,cursor:q.get("user_id")});
        if(q.has("user_id"))return Response.json([]);
        if(target===second&&f.mode==="stall"){await new Promise(r=>f.wait=r);return Response.json([{[field]:second,user_id:peer}]);}
        if(target===second&&f.mode==="foreign")return Response.json([{[field]:first,user_id:peer}]);
        return Response.json([{[field]:target,user_id:target===event?third:peer}]);
      }
      if(path==="/rest/v1/profiles"&&q.get("select")==="id,display_name"){
        const ids=(q.get("id")||"").slice(4,-1).split(",");f.profiles.push(ids);
        if(f.mode==="badProfiles")return Response.json([{id:unrelated,display_name:"Unrelated"}]);
        return Response.json(ids.map(id=>({id,display_name:id===peer?"Eligible Sam":"Eligible event member"})));
      }
      if(path==="/rest/v1/rpc/request_ownership_transfer"){f.writes.push(JSON.parse(init.body));return Response.json(receipt);}
      return originalFetch(input,init);
    };
  },{origin:api,actor:owner.id,peer:other.id,first,second,event,third,unrelated,receipt});
  const privacy=page.locator("#accountPrivacy"),panel=page.locator("#accountTransferPanel"),root=page.locator("#accountTransferRoot");
  await privacy.locator(":scope > summary").tap();await panel.locator(":scope > summary").tap();
  const target=root.getByLabel("Gruppe oder Aktivität"),recipient=root.getByLabel("Neuer Organisator"),send=root.getByRole("button",{name:"Übertragungsanfrage senden"}),retry=root.getByRole("button",{name:"Teilnehmer erneut prüfen"});
  // Native select options have no independently visible mobile layout box.
  await page.waitForFunction(id=>document.querySelector("#accountTransferRoot select[aria-label='Neuer Organisator']")?.value===id,other.id);
  assert.deepEqual(await recipient.locator("option").evaluateAll(o=>o.map(x=>x.value)),[other.id]);
  assert.deepEqual(await page.evaluate(()=>window.transferRosterFixture.profiles),[[other.id]]);
  await page.evaluate(()=>window.transferRosterFixture.mode="stall");await target.selectOption("group:"+second);
  await page.waitForFunction(()=>!!window.transferRosterFixture.wait);
  assert.equal(await send.isDisabled(),true);
  await target.selectOption("event:"+event);
  await page.waitForFunction(id=>document.querySelector("#accountTransferRoot select[aria-label='Neuer Organisator']").value===id,third);
  await page.evaluate(()=>window.transferRosterFixture.wait());await tick(page);
  assert.deepEqual(await recipient.locator("option").evaluateAll(o=>o.map(x=>x.value)),[third]);
  await page.evaluate(()=>window.transferRosterFixture.mode="foreign");await target.selectOption("group:"+second);
  await retry.waitFor();assert.equal(await send.isDisabled(),true);
  assert.equal(await recipient.locator("option").count(),0);
  await page.evaluate(()=>window.transferRosterFixture.mode="badProfiles");await retry.tap();await retry.waitFor();
  assert.equal(await send.isDisabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.transferRosterFixture.writes),[]);
  await page.evaluate(()=>window.transferRosterFixture.mode="normal");await retry.tap();
  await page.waitForFunction(id=>document.querySelector("#accountTransferRoot select[aria-label='Neuer Organisator']").value===id,other.id);
  await send.tap();await page.waitForFunction(()=>window.transferRosterFixture.writes.length===1);
  assert.deepEqual(await page.evaluate(()=>window.transferRosterFixture.writes),[{kind:"group",target:second,recipient:other.id}]);
});
