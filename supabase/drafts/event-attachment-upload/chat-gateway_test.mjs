import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createPhotoGateway } from "./photo-gateway.mjs";
import { fixtures } from "./photo-test-fixtures.mjs";

const event = "10000000-0000-0000-0000-000000000001";
const uid = "20000000-0000-0000-0000-000000000001";
const owner = "20000000-0000-0000-0000-000000000002";
const requestId = "30000000-0000-0000-0000-000000000001";
const id = "40000000-0000-0000-0000-000000000001";
const receipt = { id, event_id: event, author_id: uid };
const config = { supabaseUrl: "http://127.0.0.1:54321", apiKey: "test-public-key", gate: "a".repeat(64) };
const rpc = "/rest/v1/rpc/send_event_chat_photo";
const auth = "Bearer synthetic.member.token";
const png = Buffer.from(fixtures.png[1], "base64");
function request({ headers, body = png } = {}) {
  return new Request("http://localhost/event-chat-photos/" + event + "/trip.png", {
    method: "POST", body, duplex: "half",
    headers: { authorization: auth, "content-type": "image/png", "x-zazimo-request-id": requestId, ...headers },
  });
}
function mock({ member = true, send = () => Response.json(receipt) } = {}) {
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
    if (url.pathname === "/rest/v1/event_participants") return Response.json(member ? [{ event_id: event, user_id: uid }] : []);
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
  const outsider = mock({ member: false });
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
