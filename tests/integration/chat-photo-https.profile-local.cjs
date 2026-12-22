// Called only by the disposable CLI pair runner. Setup creates a private
// bucket. All object, profile and RPC requests use regular account sessions.
const { randomUUID } = require("node:crypto");
const assert = require("node:assert/strict");
const api = "http://127.0.0.1:54321";
const bucket = "/storage/v1/object/avatars";

async function exerciseProfilePhotos(cfg, owner, other, withBlock, setPremium) {
  assert.ok([api, "http://localhost:54321"].includes(cfg.API_URL) &&
    cfg.ANON_KEY && cfg.SERVICE_ROLE_KEY && cfg.SERVICE_ROLE_KEY !== cfg.ANON_KEY);
  assert.ok(owner.id !== other.id && [owner, other].every(account =>
    /^[0-9a-f-]{36}$/.test(account.id) && account.email.endsWith("@example.com")));
  const { fixtures } = await import("../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs");
  const png = Buffer.from(fixtures.png[1], "base64");
  const jpeg = Buffer.from(fixtures.jpeg[1], "base64");
  async function request(token, path, body, method = "POST", headers = {}) {
    const response = await fetch(api + path, {
      method, redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { apikey: cfg.ANON_KEY, authorization: "Bearer " + token,
        "content-type": "application/json", ...headers },
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
    });
    const data = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data };
  }
  async function login({ id, email, password }) {
    const result = await request(cfg.ANON_KEY, "/auth/v1/token?grant_type=password", { email, password });
    assert.ok(result.ok && result.data?.user?.id === id && result.data.access_token);
    return result.data.access_token;
  }
  const created = await request(cfg.SERVICE_ROLE_KEY, "/storage/v1/bucket",
    { id: "avatars", name: "avatars", public: false }, "POST", { apikey: cfg.SERVICE_ROLE_KEY });
  assert.ok(created.ok);
  const member = await login(owner), viewer = await login(other);
  async function checkLimit(token, expected) {
    const cap = await request(token, "/rest/v1/rpc/my_profile_photo_limit", undefined, "GET");
    assert.equal(cap.status,200);
    assert.equal(cap.data,expected);
  }
  await checkLimit(member,10);
  const reservePath = "/rest/v1/rpc/reserve_profile_photo";
  async function reserve(token, account) {
    const result = await request(token, reservePath, {});
    assert.ok(result.ok && typeof result.data === "string" && result.data.startsWith(account.id + "/") &&
      /^avatar-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(result.data.slice(account.id.length + 1)));
    return result.data;
  }
  async function assertFull() {
    const result = await request(member, reservePath, {});
    assert.ok(!result.ok && result.data?.code === "P0001" && result.data.message === "profile_photo_limit");
  }
  function assertDenied(result) {
    assert.ok([400, 403, 404].includes(result.status), "Storage must reject an unreserved or protected path");
  }
  const upload = (token, path, bytes = png) => request(token, bucket + "/" + path, bytes, "POST",
    { "content-type": bytes === png ? "image/png" : "image/jpeg", "x-upsert": "false" });
  const sign = (token, path) => request(token, "/storage/v1/object/sign/avatars/" + path, { expiresIn: 60 });
  const remove = path => request(member, bucket, { prefixes: [path] }, "DELETE");
  async function checkDownload(token, path, expected) {
    const response = await fetch(api + "/storage/v1/object/authenticated/avatars/" + path, {
      headers: { apikey: cfg.ANON_KEY, authorization: "Bearer " + token },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000),
    });
    if (expected) {
      assert.equal(response.status, 200);
      assert.ok(Buffer.from(await response.arrayBuffer()).equals(expected), "Wrong avatar bytes");
    } else {
      await response.body?.cancel();
      assert.ok([400, 401, 403, 404].includes(response.status), "Private photo was accessible");
    }
  }
  async function checkLibrary(token, paths, current) {
    const result = await request(token, "/rest/v1/rpc/my_profile_photos", {});
    assert.ok(result.ok && Array.isArray(result.data) && result.data.length === paths.length);
    assert.equal(new Set(result.data.map(row => row.path)).size, paths.length);
    assert.ok(result.data.every(row => paths.includes(row.path) && row.is_current === (row.path === current)));
  }

  await checkLibrary(member, []);
  assert.ok([401, 403, 404].includes((await request(cfg.ANON_KEY, reservePath, {})).status));
  const unreserved = owner.id + "/avatar-" + randomUUID();
  assertDenied(await upload(member, unreserved));
  const photos = [];
  for (let i = 0; i < 49; i++) {
    const path = await reserve(member, owner);
    assert.ok(!photos.includes(path));
    if (!i) {
      assert.equal(await reserve(member, owner), path, "Retry must reuse the pending path");
      assertDenied(await upload(viewer, path));
    }
    assert.ok((await upload(member, path)).ok);
    photos.push(path);
    if (photos.length === 10) {
      await checkLibrary(member,photos);
      await assertFull();
      setPremium(true);
      await checkLimit(member,50);
      await checkLimit(viewer,10);
    }
  }
  await checkLibrary(member, photos);
  // Storage authorization and persistence can use separate transactions.
  // Concurrent callers must receive one name and only one POST may create it.
  const [first, second] = await Promise.all([reserve(member, owner), reserve(member, owner)]);
  assert.equal(first, second, "Concurrent reservations issued two names for the last slot");
  assert.ok(!photos.includes(first));
  assertDenied(await upload(member, unreserved));
  const outcomes = await Promise.all([upload(member, first), upload(member, second, jpeg)]);
  console.log("Parallel last slot HTTP statuses", ...outcomes.map(r=>r.status));
  assert.equal(outcomes.filter(r => r.ok).length, 1, "Only one POST may consume the 50th slot");
  assert.ok([400, 403, 409, 422].includes(outcomes.find(r => !r.ok).status));
  photos.push(first);
  await checkLibrary(member, photos);
  await assertFull();
  // A conflicting upload must not replace the successful photo.
  await checkDownload(member, first, outcomes[0].ok ? png : jpeg);
  const overLimit = await upload(member, unreserved);
  assertDenied(overLimit);
  const current = photos[0], previous = photos.at(-1);
  const selected = await request(member, "/rest/v1/rpc/choose_profile_photo", { p_path:current, p_revision:0 });
  assert.ok(selected.ok && selected.data===1);
  await checkLibrary(member, photos, current);
  await checkLibrary(viewer, []);
  // A direct read requires a session. Neither account can mint a link for visitors.
  for (const token of [viewer, member]) {
    assertDenied(await sign(token, current));
    const batch = await request(token, "/storage/v1/object/sign/avatars",
      { paths: [current, previous], expiresIn: 60 });
    if (batch.ok) {
      assert.ok(Array.isArray(batch.data) && batch.data.length === 2);
      assert.ok(batch.data.every(row => row.error && !row.signedURL && !row.signedUrl));
    } else assertDenied(batch);
  }
  await checkDownload(viewer, current, png);
  await checkDownload(viewer, previous, null);
  await checkDownload(cfg.ANON_KEY, current, null);
  const anonymousPhoto = await fetch(api + "/storage/v1/object/public/avatars/" + current,
    {redirect:"error", signal:AbortSignal.timeout(10000)});
  assert.ok([400,401,403,404].includes(anonymousPhoto.status));
  await anonymousPhoto.body?.cancel();
  assert.ok([400,401,403,404].includes((await sign(cfg.ANON_KEY,current)).status));
  assert.ok([400, 403, 404].includes((await sign(viewer, previous)).status));
  assertDenied(await sign(member, previous));
  await checkDownload(member, previous, outcomes[0].ok ? png : jpeg);

  setPremium(false);
  await checkLimit(member,10);
  await checkLibrary(member,photos,current);
  await checkDownload(viewer,current,png);
  await assertFull();
  setPremium(true);
  await checkLimit(member,50);
  console.log("Free 10, Premium 50, expired Premium and retained photo history verified through Auth and Storage.");
  const protectedFile = await remove(current);
  assert.ok([400, 403, 404].includes(protectedFile.status) ||
    (protectedFile.ok && Array.isArray(protectedFile.data) && !protectedFile.data.length));
  await checkLibrary(member, photos, current);
  const removed = await remove(previous);
  assert.ok(removed.ok && removed.data?.length === 1 && removed.data[0].name === previous);
  photos.pop();
  await checkLibrary(member, photos, current);
  // A deleted object can still have outstanding signed URLs. Never assign
  // that path again, even if a slot is free and the caller owns the folder.
  const extra = await reserve(member, owner);
  assert.ok(extra !== previous && !photos.includes(extra));
  assertDenied(await upload(member, previous));
  assertDenied(await request(member, bucket + "/" + current, png, "PUT",
    { "content-type": "image/png", "x-upsert": "false" }));
  assertDenied(await request(member, bucket + "/" + current, png, "POST",
    { "content-type": "image/png", "x-upsert": "true" }));
  assert.ok((await upload(member, extra)).ok);
  await checkLibrary(member, [...photos, extra], current);
  await assertFull();
  const independent = await reserve(viewer, other);
  assert.ok((await upload(viewer, independent)).ok);
  await checkLibrary(viewer, [independent]);
  const secondSelection = await request(viewer, "/rest/v1/rpc/choose_profile_photo",
    { p_path: independent, p_revision: 0 });
  assert.ok(secondSelection.ok && secondSelection.data === 1);
  await checkLibrary(viewer, [independent], independent);

  // Request only the ID. A match would disclose a hidden value even if the
  // projection returned by a direct profile read concealed that field.
  async function checkMatch(token, id, expected, filter = {}) {
    const query = new URLSearchParams({ select: "id", id: "eq." + id, ...filter });
    const result = await request(token, "/rest/v1/profiles?" + query, undefined, "GET");
    assert.equal(result.status, 200);
    assert.deepEqual(result.data, expected ? [{ id }] : []);
  }
  const filters = {
    display_name: "ilike.*Hidden*", city: "eq.LocalCity", bio: "ilike.*caption*",
    interests: 'cs.{"Private interest"}', avatar_path: "eq." + current,
  };
  async function checkFilters(hidden) {
    await checkMatch(viewer, owner.id, true);
    for (const [field, condition] of Object.entries(filters)) {
      await checkMatch(viewer, owner.id, !hidden.includes(field), { [field]: condition });
    }
  }
  // Check the public REST projection and fresh signing requests with another session.
  const profile = "/rest/v1/profiles?id=eq."+owner.id+"&select=id,display_name,city,bio,interests,avatar_path";
  const values = { p_display_name:"Hidden owner", p_city:"LocalCity", p_bio:"Private caption",
    p_interests:["Private interest"], p_hidden_fields:["city","display_name","bio","interests","avatar_path"], p_revision:1 };
  const saved = await request(member, "/rest/v1/rpc/save_profile_details", values);
  assert.ok(saved.ok && saved.data?.revision === 2 && saved.data?.avatar_path === current);
  const own = await request(member,"/rest/v1/rpc/my_profile_details",undefined,"GET");
  assert.ok(own.ok && own.data.city === values.p_city && own.data.display_name === values.p_display_name);
  const guest = await request(cfg.ANON_KEY,profile,undefined,"GET");
  assert.ok([401,403].includes(guest.status)||(guest.ok && Array.isArray(guest.data) && guest.data.length===0));
  const visible = await request(viewer,profile,undefined,"GET");
  assert.ok(visible.ok && visible.data?.length === 1 && visible.data[0].id === owner.id);
  const row = visible.data[0];
  assert.ok(/^ZAZIMO [0-9a-f]{8}$/.test(row.display_name) && row.city === null && row.bio === null &&
    row.avatar_path === null && row.interests.length === 0);
  await checkFilters(values.p_hidden_fields);
  assert.ok([400,403,404].includes((await sign(viewer,current)).status));
  assertDenied(await sign(member,current));
  await checkDownload(viewer, current, null);
  await checkDownload(member, current, png);
  await checkLibrary(member,[...photos, extra],current);
  const stale = await request(member,"/rest/v1/rpc/save_profile_details",{...values,p_hidden_fields:[]});
  assert.ok(!stale.ok && stale.data?.message==="profile_changed");
  const stalePhoto=await request(member,"/rest/v1/rpc/choose_profile_photo",{p_path:extra,p_revision:1});
  assert.ok(!stalePhoto.ok && stalePhoto.data?.message==="profile_changed");
  const reveal = await request(member,"/rest/v1/rpc/save_profile_details",{...values,p_revision:2,p_hidden_fields:["city"]});
  assert.ok(reveal.ok && reveal.data?.revision===3);
  const partial = await request(viewer,profile,undefined,"GET");
  assert.ok(partial.ok && partial.data[0].city===null && partial.data[0].display_name===values.p_display_name);
  await checkFilters(["city"]);
  const full = await request(member, "/rest/v1/rpc/save_profile_details",
    { ...values, p_revision: 3, p_hidden_fields: [] });
  assert.ok(full.ok && full.data?.revision === 4);
  await checkMatch(viewer, owner.id, true, { city: filters.city });

  // One directed block must hide both profiles and prevent new signed URLs
  // in both directions. Each person must still have access to their own file.
  async function checkPairAccess(visible) {
    for (const [token, target, photo] of [[viewer, owner, current], [member, other, independent]]) {
      await checkMatch(token, target.id, visible);
      await checkDownload(token, photo, visible ? png : null);
      assertDenied(await sign(token, photo));
    }
  }
  await checkPairAccess(true);
  await withBlock(async () => {
    await checkPairAccess(false);
    await checkMatch(viewer, owner.id, false, { city: filters.city });
    await checkDownload(member, current, png);
    await checkDownload(viewer, independent, png);
  });
  await checkPairAccess(true);
  console.log("PostgREST profile filters, two-way block enforcement and restored access verified.");
  console.log("Public profile, hidden fields, private owner read, stale update and denial of single and batch photo signing verified.");
  console.log("Local Storage verified one reserved last slot, 50 photos, protected paths and safe slot reuse.");
}
module.exports = { exerciseProfilePhotos };
