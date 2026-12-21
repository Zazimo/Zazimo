import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createPhotoGateway, createChatPhotoService } from "./photo-gateway.mjs";
import { MAX_PHOTO_BYTES } from "./photo-preflight.mjs";
import { fixtures } from "./photo-test-fixtures.mjs";

const event = "10000000-0000-0000-0000-000000000001";
const uid = "20000000-0000-0000-0000-000000000001";
const other = "20000000-0000-0000-0000-000000000002";
const config = { supabaseUrl: "http://127.0.0.1:54321", apiKey: "sb_publishable_test_public_key", gate: "a".repeat(64) };
const png = Uint8Array.from(atob(fixtures.png[1]), c => c.charCodeAt(0));
const auth = "Bearer synthetic.member.token";
const root = "/storage/v1/object/";
function request({ name = "trip.PNG", headers, body = png, method = "POST", signal } = {}) {
  return new Request("http://localhost/event-photos/" + event + "/" + name, {
    method, signal, body, duplex: "half",
    headers: { authorization: auth, "content-type": "image/png", ...headers },
  });
}
function mock({ user = { id: uid, role: "authenticated" }, owner = uid, members = [], store } = {}) {
  const calls = [], writes = [];
  const handle = createPhotoGateway({ ...config, fetchImpl: async (target, options) => {
    const url = new URL(target);
    const headers = new Headers(options.headers);
    calls.push(url.pathname);
    assert.equal(url.origin, config.supabaseUrl);
    assert.equal(options.redirect, "error");
    assert.equal(headers.get("authorization"), auth);
    assert.equal(headers.get("apikey"), config.apiKey);
    assert.equal(headers.get("cookie"), null);
    if (url.pathname.startsWith(root)) {
      const key = url.pathname.slice(root.length);
      writes.push({ key, headers, options });
      return store ? store(key, options) : Response.json({ Key: key });
    }
    assert.equal(headers.has("x-zazimo-photo-gate"), false);
    if (url.pathname === "/auth/v1/user") return Response.json(user);
    if (url.pathname === "/rest/v1/events") return Response.json([{ id: event, organizer_id: owner }]);
    if (url.pathname === "/rest/v1/event_participants") return Response.json(members);
    throw Error("unexpected_request");
  } });
  return { handle, calls, writes };
}
Deno.test("gateway only targets the disposable local stack and requires a public key and its own gate", () => {
  const fixtureKey = role => "header." + Buffer.from(JSON.stringify({ role })).toString("base64url") + ".signature";
  for (const change of [
    { supabaseUrl: "https://example.invalid" }, { gate: "" }, { gate: config.apiKey },
    { apiKey: "" }, { apiKey: "sb_secret_fixture" }, { apiKey: fixtureKey("service_role") },
    { apiKey: fixtureKey("authenticated") }, { apiKey: "arbitrary-key" }, { apiKey: "header.bad.signature" },
  ]) {
    assert.throws(() => createPhotoGateway({ ...config, ...change }), /local_photo_configuration_required/);
  }
  assert.equal(typeof createPhotoGateway(config), "function");
  assert.equal(typeof createPhotoGateway({ ...config, apiKey: fixtureKey("anon") }), "function");
});
Deno.test("gateway rejects wrong route, method, media type, encoding, length and bearer before any lookup", async () => {
  const { handle, calls } = mock();
  for (const [options, status] of [
    [{ method: "PUT" }, 405], [{ name: "nested/trip.png" }, 400], [{ name: "a%2fb.png" }, 400],
    [{ name: "a".repeat(97) + ".png" }, 400], [{ name: "fake.pdf" }, 415], [{ name: "fake.jpg" }, 415],
    [{ headers: { "content-encoding": "gzip" } }, 415], [{ headers: { authorization: "" } }, 401],
    [{ headers: { "content-length": "123, 123" } }, 400],
    [{ headers: { "content-length": String(MAX_PHOTO_BYTES + 1) } }, 413],
  ]) assert.equal((await handle(request(options))).status, status);
  assert.deepEqual(calls, []);
});
Deno.test("anonymous and unrelated identities fail before decoding or writing", async () => {
  for (const [options, status] of [
    [{ user: { id: uid, role: "authenticated", is_anonymous: true } }, 401],
    [{ user: { id: uid, role: "service_role" } }, 401],
    [{ owner: other, members: [{ event_id: event, user_id: other }] }, 403],
    [{ owner: other, members: [{ event_id: other, user_id: uid }] }, 403],
  ]) {
    const { handle, writes } = mock(options);
    assert.equal((await handle(request({ body: new Uint8Array(2) }))).status, status);
    assert.equal(writes.length, 0);
  }
});
Deno.test("actual stream length is bounded even with a false or missing Content-Length", async () => {
  const { handle, writes } = mock();
  for (const delta of [-1, 1]) {
    assert.equal((await handle(request({ headers: { "content-length": String(png.length + delta) } }))).status, 400);
  }
  let stopped = false;
  const body = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(MAX_PHOTO_BYTES + 1)); },
    cancel() { stopped = true; },
  });
  assert.equal((await handle(request({ body }))).status, 413);
  assert.ok(stopped);
  assert.equal(writes.length, 0);
});
Deno.test("abort releases a stalled stream, rejects concurrent work and permits a fresh request", async () => {
  const { handle, writes } = mock();
  const controller = new AbortController();
  const reading = Promise.withResolvers();
  let stopped = false;
  const body = new ReadableStream({
    pull() { reading.resolve(); }, cancel() { stopped = true; },
  }, { highWaterMark: 0 });
  const first = handle(request({ body, signal: controller.signal }));
  await reading.promise;
  assert.equal((await handle(request())).status, 503);
  controller.abort();
  assert.equal((await first).status, 408);
  assert.ok(stopped);
  assert.equal(writes.length, 0);
  assert.equal((await handle(request())).status, 201);
  assert.equal(writes.length, 1);
});
Deno.test("a malformed image cannot reach Storage even when sent by the organizer", async () => {
  const { handle, writes } = mock();
  const damaged = png.slice();
  damaged[45] ^= 1;
  assert.equal((await handle(request({ body: damaged }))).status, 422);
  assert.equal(writes.length, 0);
});
Deno.test("participant upload binds the original to an authenticated immutable path and strips client headers", async () => {
  const { handle, writes } = mock({ owner: other, members: [{ event_id: event, user_id: uid }] });
  const response = await handle(request({ headers: {
    cookie: "secret", apikey: "wrong", "x-upsert": "true", "x-zazimo-photo-gate": "caller",
  } }));
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const result = await response.json();
  assert.deepEqual(Object.keys(result), ["path"]);
  assert.ok(result.path.startsWith(event + "/" + uid + "/"));
  assert.ok(result.path.endsWith("-trip.PNG"));
  assert.equal(writes.length, 1);
  const { key, headers, options } = writes[0];
  assert.equal(key, "event-attachments/" + result.path);
  assert.equal(options.method, "POST");
  assert.equal(headers.get("x-upsert"), "false");
  assert.equal(headers.get("x-zazimo-photo-gate"), config.gate);
  assert.equal(headers.get("content-type"), "image/png");
  assert.ok(options.body instanceof Blob);
  assert.deepEqual(new Uint8Array(await options.body.arrayBuffer()), png);
});
Deno.test("failed, mismatched and interrupted writes are never retried or reported as saved", async () => {
  for (const store of [
    () => { throw Error("sensitive provider message"); },
    () => Response.json({ Key: "wrong" }),
    () => Response.json({ error: "sensitive provider message" }, { status: 500 }),
    (_key, options) => { options.signal.throwIfAborted(); return new Response("invalid"); },
  ]) {
    const { handle, writes } = mock({ store });
    const result = await handle(request());
    assert.equal(result.status, 502);
    assert.deepEqual(await result.json(), { error: "upload_unknown" });
    assert.equal(writes.length, 1);
  }
});
Deno.test("an explicit Storage authorization denial needs no JSON body", async () => {
  for (const status of [401, 403]) {
    const { handle, writes } = mock({ store: () => new Response(null, { status }) });
    const result = await handle(request());
    assert.equal(result.status, status);
    assert.deepEqual(await result.json(), { error: status === 401 ? "sign_in_required" : "storage_denied" });
    assert.equal(writes.length, 1);
  }
});

Deno.test("abort releases a stalled upstream fetch without reporting uncertain writes as saved", async () => {
  const stages = ["/auth/v1/user", "/rest/v1/events", "/rest/v1/event_participants", root, "/rest/v1/rpc/send_event_chat_photo"];
  for (const stage of stages) {
    const chat = stage.endsWith("send_event_chat_photo");
    const controller = new AbortController();
    const entered = Promise.withResolvers(), delayed = Promise.withResolvers(), discarded = Promise.withResolvers();
    const calls = [];
    let stall = true;
    const fetchImpl = async target => {
      const path = new URL(target).pathname;
      calls.push(path);
      if (stall && (path === stage || (stage === root && path.startsWith(root)))) {
        entered.resolve();
        return delayed.promise; // deliberately ignores the transport signal
      }
      if (path === "/auth/v1/user") return Response.json({ id: uid, role: "authenticated" });
      if (path === "/rest/v1/events") return Response.json([{ id: event, organizer_id: other }]);
      if (path === "/rest/v1/event_participants") return Response.json([{ event_id: event, user_id: uid }]);
      if (path.startsWith(root)) return Response.json({ Key: path.slice(root.length) });
      if (chat && path === stages.at(-1)) return Response.json({ id: event, event_id: event, author_id: uid });
      throw Error("unexpected_request");
    };
    const handle = chat
      ? createChatPhotoService({ supabaseUrl: config.supabaseUrl, apiKey: config.apiKey, signingKey: "b".repeat(64), fetchImpl })
      : createPhotoGateway({ ...config, fetchImpl });
    const makeRequest = signal => chat
      ? new Request("http://localhost/event-chat-photos/" + event + "/trip.png", {
        method: "POST", signal, body: png,
        headers: { authorization: auth, "content-type": "image/png", "x-zazimo-request-id": other },
      })
      : request({ signal });
    const first = handle(makeRequest(controller.signal));
    let timer;
    try {
      await Promise.race([entered.promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("did not enter " + stage)), 5000);
      })]);
      clearTimeout(timer);
      assert.equal((await handle(makeRequest())).status, 503);
      const before = calls.length;
      controller.abort();
      const result = await Promise.race([first, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("abort did not settle " + stage)), 1000);
      })]);
      clearTimeout(timer);
      const writing = stage === root || chat;
      assert.equal(result.status, writing ? 502 : 408);
      assert.deepEqual(await result.json(), { error: writing ? "upload_unknown" : "photo_timeout" });
      assert.equal(calls.length, before, "no follow-on request after cancellation");
      stall = false;
      assert.equal((await handle(makeRequest())).status, 201);
      const after = calls.length;
      delayed.resolve(new Response(new ReadableStream({ cancel() { discarded.resolve(); } })));
      await Promise.race([discarded.promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("late body was not discarded")), 1000);
      })]);
      assert.equal(calls.length, after);
    } finally {
      clearTimeout(timer);
      controller.abort();
      delayed.resolve(new Response(null));
      await first;
    }
  }
});
