import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash, createHmac } from "node:crypto";
import { createChatPhotoService, createPhotoGateway } from "./photo-gateway.mjs";
import { fixtures } from "./photo-test-fixtures.mjs";

const event = "10000000-0000-0000-0000-000000000001";
const uid = "20000000-0000-0000-0000-000000000001";
const owner = "20000000-0000-0000-0000-000000000002";
const requestId = "30000000-0000-0000-0000-000000000001";
const id = "40000000-0000-0000-0000-000000000001";
const receipt = { id, event_id: event, author_id: uid };
const config = { supabaseUrl: "http://127.0.0.1:54321", apiKey: "sb_publishable_test_public_key", gate: "a".repeat(64) };
const rpc = "/rest/v1/rpc/send_event_chat_photo";
const auth = "Bearer synthetic.member.token";
const png = Buffer.from(fixtures.png[1], "base64");
const membership = { event_id: event, user_id: uid };
const participantsPath = "/rest/v1/event_participants";
const coordinatorsPath = "/rest/v1/event_coordinators";
function request({ headers, body = png, route = "event-chat-photos" } = {}) {
  return new Request("http://localhost/" + route + "/" + event + "/trip.png", {
    method: "POST", body, duplex: "half",
    headers: { authorization: auth, "content-type": "image/png", "x-zazimo-request-id": requestId, ...headers },
  });
}
function mock({ participants = [membership], coordinators = [], send = () => Response.json(receipt) } = {}) {
  const calls = [], writes = [];
  const handle = createPhotoGateway({ ...config, fetchImpl: async (target, options) => {
    const url = new URL(target);
    const headers = new Headers(options.headers);
    calls.push(url.pathname);
    assert.equal(url.origin, config.supabaseUrl);
    assert.equal(options.redirect, "error");
    assert.equal(headers.get("authorization"), auth);
    assert.equal(headers.get("apikey"), config.apiKey);
    if (url.pathname === rpc) {
      writes.push({ headers, body: JSON.parse(options.body), method: options.method });
      return send();
    }
    assert.equal(headers.has("x-zazimo-photo-gate"), false);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: uid, role: "authenticated" });
    if (url.pathname === "/rest/v1/events") return Response.json([{ id: event, organizer_id: owner }]);
    if (url.pathname === participantsPath || url.pathname === coordinatorsPath) {
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        select: "event_id,user_id", event_id: "eq." + event, user_id: "eq." + uid, limit: "1",
      });
      return Response.json(url.pathname === participantsPath ? participants : coordinators);
    }
    throw Error("unexpected_request");
  } });
  return { handle, calls, writes };
}
Deno.test("chat sends only the verified image and caption to the atomic RPC under the member identity", async () => {
  const { handle, calls, writes } = mock({
    send: () => Response.json({ ...receipt, secret: "provider diagnostics" }),
  });
  const caption = "Na vrchole 🏔️\r\n\tDruhý riadok + 5 %";
  const result = await handle(request({ headers: {
    "x-zazimo-caption": encodeURIComponent("  " + caption + "  "), "x-zazimo-photo-gate": "forged",
    "x-upsert": "true", cookie: "secret",
  } }));
  assert.equal(result.status, 201);
  assert.deepEqual(await result.json(), receipt);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.deepEqual(calls, ["/auth/v1/user", "/rest/v1/events", "/rest/v1/event_participants", rpc]);
  const [{ headers, body, method }] = writes;
  assert.equal(method, "POST");
  assert.equal(headers.get("content-type"), "application/json");
  assert.equal(headers.get("x-zazimo-photo-gate"), config.gate);
  for (const key of ["cookie", "x-upsert", "x-zazimo-caption", "x-zazimo-request-id"]) assert.equal(headers.has(key), false);
  assert.deepEqual(body, {
    p_event_id: event, p_request_id: requestId, p_body: caption, p_mime: "image/png", p_photo: fixtures.png[1],
  });
});
Deno.test("chat supports photo-only posts, explicit retry identity and the 6000-byte caption boundary", async () => {
  const { handle, writes } = mock();
  const caption = "📷".repeat(500);
  for (const headers of [{}, { "x-zazimo-caption": "%20%09" }, { "x-zazimo-caption": encodeURIComponent(caption) }]) {
    assert.equal((await handle(request({ headers }))).status, 201);
  }
  assert.deepEqual(writes.map(w => w.body.p_body), ["📷", "📷", caption]);
  assert.ok(writes.every(w => w.body.p_request_id === requestId));
});
Deno.test("chat accepts 500 caption code points and rejects 501 even below the header byte limit", async () => {
  const { handle, calls, writes } = mock();
  for (const unit of ["a", "š", "📷a"]) {
    const caption = unit.repeat(500 / [...unit].length);
    const send = text => handle(request({ headers: { "x-zazimo-caption": encodeURIComponent(text) } }));
    assert.equal((await send(caption)).status, 201);
    assert.equal(writes.at(-1).body.p_body, caption);
    const count = calls.length;
    const result = await send(caption + "a");
    assert.equal(result.status, 400);
    assert.deepEqual(await result.json(), { error: "invalid_caption" });
    assert.equal(calls.length, count, "Reject long captions before contacting Auth or writing a message");
  }
});
Deno.test("chat rejects invalid request IDs, malformed captions and oversized bodies before publication", async () => {
  const { handle, calls, writes } = mock();
  for (const raw of ["%", "%C0%AF", "%00", "%7F", "%C2%85", "a".repeat(4001), "%41".repeat(2001)]) {
    const response = await handle(request({ headers: { "x-zazimo-caption": raw } }));
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "invalid_caption" });
  }
  for (const bad of ["", "invalid", requestId + ", " + requestId]) {
    assert.equal((await handle(request({ headers: { "x-zazimo-request-id": bad } }))).status, 400);
  }
  assert.equal((await handle(request({ headers: { "content-length": "1572865" } }))).status, 413);
  assert.deepEqual(calls, []);
  assert.equal((await handle(request({ body: new Uint8Array(1_572_865) }))).status, 413);
  const damaged = Uint8Array.from(png);
  damaged[45] ^= 1;
  assert.equal((await handle(request({ body: damaged }))).status, 422);
  assert.equal(writes.length, 0);
});
Deno.test("chat enforces membership at lookup and on authorization failures at publication", async () => {
  const outsider = mock({ participants: [] });
  assert.equal((await outsider.handle(request())).status, 403);
  assert.equal(outsider.writes.length, 0);
  for (const [status, expected] of [[401, 401], [403, 403], [400, 403]]) {
    const { handle, writes } = mock({ send: () => Response.json({ code: "42501", details: "private" }, { status }) });
    const result = await handle(request());
    assert.equal(result.status, expected);
    assert.deepEqual(await result.json(), { error: expected === 401 ? "sign_in_required" : "membership_required" });
    assert.equal(writes.length, 1);
  }
});
Deno.test("coordinator-only membership allows chat photos but does not expand gallery permissions", async () => {
  const role = { participants: [], coordinators: [membership] };
  const chat = mock(role);
  const result = await chat.handle(request());
  assert.equal(result.status, 201);
  assert.deepEqual(await result.json(), receipt);
  assert.deepEqual(chat.calls, ["/auth/v1/user", "/rest/v1/events", participantsPath, coordinatorsPath, rpc]);
  assert.equal(chat.writes[0].headers.get("authorization"), auth);
  const gallery = mock(role);
  assert.equal((await gallery.handle(request({ route: "event-photos" }))).status, 403);
  assert.deepEqual(gallery.calls, ["/auth/v1/user", "/rest/v1/events", participantsPath]);
  const revoked = mock({ ...role, send: () => Response.json({ code: "42501" }, { status: 403 }) });
  assert.equal((await revoked.handle(request())).status, 403);
  assert.equal(revoked.writes.length, 1, "The RPC checks access again at publication");
});
Deno.test("chat rejects malformed role responses and only checks coordinators after an empty participant list", async () => {
  for (const invalid of [null, {}, [null], [membership, membership], [{ ...membership, event_id: id }],
    [{ ...membership, user_id: owner }], [{ event_id: event }]]) {
    const member = mock({ participants: invalid, coordinators: [membership] });
    assert.equal((await member.handle(request())).status, 403);
    assert.equal(member.calls.at(-1), participantsPath);
    const coordinator = mock({ participants: [], coordinators: invalid });
    assert.equal((await coordinator.handle(request())).status, 403);
    assert.equal(coordinator.calls.at(-1), coordinatorsPath);
    assert.equal(member.writes.length + coordinator.writes.length, 0);
  }
});
Deno.test("only an explicit chat database rejection confirms a rate or photo limit", async () => {
  const rate = { code: "P0001", message: "Message rate limit reached. Try again shortly.", details: "private" };
  for (const [status, payload, expected] of [
    [400, { ...rate, message: "chat_photo_limit" }, 409],
    [400, { ...rate, message: "chat_photo_limit", code: "P0002" }, 502],
    [409, { ...rate, message: "chat_photo_limit" }, 502],
    [400, rate, 429],
    [400, { ...rate, code: "P0002" }, 502],
    [400, { ...rate, message: rate.message + " " }, 502],
    [429, rate, 502],
    [429, { error: "transport_rate_limit" }, 502],
  ]) {
    const { handle, calls, writes } = mock({ send: () => Response.json(payload, { status }) });
    const result = await handle(request());
    assert.equal(result.status, expected);
    assert.deepEqual(await result.json(), { error: expected === 429 ? "chat_rate_limit" :
      expected === 409 ? "chat_photo_limit" : "upload_unknown" });
    assert.equal(result.headers.get("cache-control"), "no-store");
    assert.equal(writes.length, 1);
    assert.equal(calls.at(-1), rpc);
  }
});
Deno.test("chat never retries or switches to gallery on transport loss or a mismatched receipt", async () => {
  for (const send of [
    () => { throw Error("sensitive provider message"); },
    () => Response.json({ ...receipt, id: "invalid" }),
    () => Response.json({ ...receipt, author_id: owner }),
    () => Response.json({ ...receipt, event_id: uid }),
    () => Response.json({ ...receipt }, { status: 500 }),
  ]) {
    const { handle, calls, writes } = mock({ send });
    const result = await handle(request());
    assert.equal(result.status, 502);
    assert.deepEqual(await result.json(), { error: "upload_unknown" });
    assert.equal(writes.length, 1);
    assert.equal(calls.some(path => path.startsWith("/storage/")), false);
  }
});

const signedConfig = {
  supabaseUrl: "https://0123456789abcdefghij.supabase.co",
  apiKey: "sb_publishable_chat_test_only",
  signingKey: "0123456789abcdef".repeat(4),
};
const fixtureKey = role => "header." + Buffer.from(JSON.stringify({ role })).toString("base64url") + ".signature";

Deno.test("chat service accepts only a Supabase origin, public key and 32-byte signing secret", () => {
  for (const change of [
    { supabaseUrl: "http://0123456789abcdefghij.supabase.co" },
    { supabaseUrl: "https://short.supabase.co" },
    { supabaseUrl: "http://localhost:54321" },
    { supabaseUrl: signedConfig.supabaseUrl + "/" },
    { supabaseUrl: signedConfig.supabaseUrl + "@example.invalid" },
    { supabaseUrl: signedConfig.supabaseUrl + ".example.invalid" },
    { apiKey: "sb_secret_private" }, { apiKey: fixtureKey("service_role") },
    { apiKey: "" }, { apiKey: signedConfig.signingKey },
    { signingKey: undefined }, { signingKey: "a".repeat(63) }, { signingKey: "A".repeat(64) },
  ]) {
    assert.throws(() => createChatPhotoService({ ...signedConfig, ...change }), /chat_photo_configuration_required/);
  }
  assert.throws(() => createPhotoGateway({ ...config, supabaseUrl: signedConfig.supabaseUrl }),
    /local_photo_configuration_required/);
});

Deno.test("signed chat authenticates the caller and never permits gallery uploads", async () => {
  const calls = [];
  const handle = createChatPhotoService({
    ...signedConfig, supabaseUrl: config.supabaseUrl, apiKey: fixtureKey("anon"),
    fetchImpl: async (target) => {
      calls.push(target);
      return Response.json({ id: uid, role: "authenticated", is_anonymous: true });
    },
  });
  assert.equal((await handle(request({ route: "event-photos" }))).status, 400);
  assert.equal((await handle(request({ headers: { authorization: "Bearer not-a-jwt" } }))).status, 401);
  assert.deepEqual(calls, []);
  assert.equal((await handle(request())).status, 401);
  assert.deepEqual(calls, [config.supabaseUrl + "/auth/v1/user"]);
});

Deno.test("signed chat binds the validated user, normalized caption and sanitized bytes to one expiring RPC", async () => {
  const calls = [];
  const handle = createChatPhotoService({ ...signedConfig, fetchImpl: async (target, options) => {
    const url = new URL(target);
    calls.push({ target, options });
    if (url.pathname === "/auth/v1/user") return Response.json({ id: uid, role: "authenticated" });
    if (url.pathname === "/rest/v1/events") return Response.json([{ id: event, organizer_id: uid }]);
    if (url.pathname === rpc) return Response.json({ ...receipt, diagnostics: "provider only" });
    throw Error("unexpected_request");
  } });
  const caption = "Zážitok 🏔️\r\n100 %";
  const before = Math.floor(Date.now() / 1000);
  const result = await handle(request({ headers: {
    "x-zazimo-caption": encodeURIComponent("  " + caption + "  "), "x-zazimo-photo-gate": "client gate",
    "x-zazimo-signature": "forged", cookie: "secret", apikey: "sb_secret_wrong",
  } }));
  const after = Math.floor(Date.now() / 1000);
  assert.equal(result.status, 201);
  assert.deepEqual(await result.json(), receipt);
  assert.deepEqual(calls.map(c => new URL(c.target).pathname), ["/auth/v1/user", "/rest/v1/events", rpc]);
  for (const { target, options } of calls) {
    assert.equal(new URL(target).origin, signedConfig.supabaseUrl);
    assert.equal(options.redirect, "error");
    const headers = Object.fromEntries(new Headers(options.headers));
    assert.deepEqual(headers, {
      authorization: auth, apikey: signedConfig.apiKey,
      ...(options.method === "POST" ? { "content-type": "application/json" } : {}),
    });
    assert.ok(!JSON.stringify({ target, headers, body: options.body }).includes(signedConfig.signingKey));
  }
  const { p_expires, p_mac, ...params } = JSON.parse(calls.at(-1).options.body);
  assert.deepEqual(params, {
    p_event_id: event, p_request_id: requestId, p_body: caption, p_mime: "image/png", p_photo: fixtures.png[1],
  });
  assert.ok(Number.isSafeInteger(p_expires) && p_expires >= before + 60 && p_expires <= after + 60);
  const hash = s => createHash("sha256").update(s, "utf8").digest("hex");
  const expected = ["zazimo-chat-v1", uid, event, requestId, p_expires, hash(caption),
    "image/png", hash(fixtures.png[1])].join("\n");
  assert.equal(p_mac, createHmac("sha256", Buffer.from(signedConfig.signingKey, "hex")).update(expected).digest("hex"));
});
