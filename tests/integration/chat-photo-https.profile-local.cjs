// Called only by the disposable CLI pair runner. Setup creates a private
// bucket. All object, profile and RPC requests use regular account sessions.
const { randomUUID } = require("node:crypto");
const assert = require("node:assert/strict");
const api = "http://127.0.0.1:54321";
const bucket = "/storage/v1/object/avatars";

async function exerciseProfilePhotos(cfg, owner, other) {
  assert.ok([api, "http://localhost:54321"].includes(cfg.API_URL) &&
    cfg.ANON_KEY && cfg.SERVICE_ROLE_KEY && cfg.SERVICE_ROLE_KEY !== cfg.ANON_KEY);
  assert.ok(owner.id !== other.id && [owner, other].every(account =>
    /^[0-9a-f-]{36}$/.test(account.id) && account.email.endsWith("@example.com")));
  const { fixtures } = await import("../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs");
  const png = Buffer.from(fixtures.png[1], "base64");
  async function request(token, path, body, method = "POST", headers = {}) {
    const response = await fetch(api + path, {
      method, redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { apikey: cfg.ANON_KEY, authorization: "Bearer " + token,
        "content-type": "application/json", ...headers },
      body: body === png ? png : JSON.stringify(body),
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
  const upload = (token, path) => request(token, bucket + "/" + path, png, "POST",
    { "content-type": "image/png", "x-upsert": "false" });
  const sign = (token, path) => request(token, "/storage/v1/object/sign/avatars/" + path, { expiresIn: 60 });
  const remove = path => request(member, bucket, { prefixes: [path] }, "DELETE");
  async function checkLibrary(token, paths, current) {
    const result = await request(token, "/rest/v1/rpc/my_profile_photos", {});
    assert.ok(result.ok && Array.isArray(result.data) && result.data.length === paths.length);
    assert.equal(new Set(result.data.map(row => row.path)).size, paths.length);
    assert.ok(result.data.every(row => paths.includes(row.path) && row.is_current === (row.path === current)));
  }

  await checkLibrary(member, []);
  const names = Array.from({ length: 51 }, () => owner.id + "/avatar-" + randomUUID() + ".png");
  const photos = names.slice(0, 50), current = photos[0], previous = photos[1], extra = names[50];
  for (const path of photos) assert.ok((await upload(member, path)).ok);
  const selected = await request(member, "/rest/v1/profiles", { id: owner.id, avatar_path: current },
    "POST", { Prefer: "resolution=merge-duplicates,return=minimal" });
  assert.ok(selected.ok);
  await checkLibrary(member, photos, current);
  await checkLibrary(viewer, []);
  assert.ok((await sign(viewer, current)).ok);
  assert.ok([400, 403, 404].includes((await sign(viewer, previous)).status));
  assert.ok((await sign(member, previous)).ok);

  // The same 51st path must succeed after exactly one old file is removed.
  const refused = await upload(member, extra);
  assert.ok([400, 403, 422].includes(refused.status) || (refused.status === 500 &&
    /profile_photo_limit|P0001|DatabaseError/.test(JSON.stringify(refused.data))));
  const protectedFile = await remove(current);
  assert.ok([400, 403, 404].includes(protectedFile.status) ||
    (protectedFile.ok && Array.isArray(protectedFile.data) && !protectedFile.data.length));
  await checkLibrary(member, photos, current);
  const removed = await remove(previous);
  assert.ok(removed.ok && removed.data?.length === 1 && removed.data[0].name === previous);
  photos.splice(1, 1);
  await checkLibrary(member, photos, current);
  assert.ok((await upload(member, extra)).ok);
  await checkLibrary(member, [...photos, extra], current);
  const independent = other.id + "/avatar-" + randomUUID() + ".png";
  assert.ok((await upload(viewer, independent)).ok);
  await checkLibrary(viewer, [independent]);
  console.log("Local Storage verified 50 profile photos, private history, protected current avatar and slot reuse.");
}
module.exports = { exerciseProfilePhotos };
