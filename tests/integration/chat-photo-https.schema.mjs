// Disposable CLI only. Each phase gets a fresh Auth user. Only membership
// setup and teardown use the service key. No credentials cross phases.
import assert from "node:assert/strict";

const [statusPath, phase] = Deno.args;
assert.ok(statusPath && ["before", "after"].includes(phase));
const cfg = JSON.parse(await Deno.readTextFile(statusPath));
const base = "http://127.0.0.1:54321";
assert.ok([base, "http://localhost:54321"].includes(cfg.API_URL) && /^[a-f0-9]{64}$/.test(cfg.PHOTO_GATE));
const admin = cfg.SERVICE_ROLE_KEY, anon = cfg.ANON_KEY;
assert.ok([admin, anon].every(k => typeof k === "string" && k.length > 20) && admin !== anon);
const event = "10000000-0000-0000-0000-000000000001";
const installed = phase === "after";
const messages = "/rest/v1/event_chat_messages";
const participants = "/rest/v1/event_participants";

function call(path, token, body, method = body ? "POST" : "GET") {
  return fetch(base + path, {
    method, redirect: "error", signal: AbortSignal.timeout(10000),
    headers: {
      apikey: token === admin ? admin : anon, Authorization: "Bearer " + token,
      ...(body && { "Content-Type": "application/json" }),
    },
    body: body && JSON.stringify(body),
  });
}

const signup = await call("/auth/v1/signup", anon, {
  email: "timeline-" + crypto.randomUUID() + "@example.com", password: crypto.randomUUID() + "!1Aa",
});
assert.ok(signup.ok, "Disposable signup HTTP " + signup.status);
const { user, access_token: token } = await signup.json();
assert.ok(user?.id && token && token !== admin && token !== anon, "Expected a new local user session");

async function probe(embedded, bearer = token) {
  const select = "id,author_id,body,created_at" + (embedded ? ",event_chat_photos(message_id)" : "");
  const response = await call(messages + "?event_id=eq." + event + "&select=" + select +
    "&order=created_at.desc,id.desc&limit=100", bearer);
  return { status: response.status, data: await response.json() };
}

// Wait for schema propagation without retrying any write. In the second
// phase the first user's message must already be hidden from this outsider.
const empty = ({ status, data }) => status === 200 && Array.isArray(data) && data.length === 0;
const deadline = performance.now() + 15000;
while (true) {
  const plain = await probe(false);
  const related = await probe(true);
  const missing = related.status === 400 && related.data?.code === "PGRST200" &&
    /\bevent_chat_messages\b/.test(related.data.message) && /\bevent_chat_photos\b/.test(related.data.message);
  if (empty(plain) && (installed ? empty(related) : missing)) break;
  assert.ok(performance.now() < deadline, "Unexpected chat schema " + phase + " install. HTTP " +
    plain.status + " and " + related.status);
  await new Promise(resolve => setTimeout(resolve, 200));
}
const guest = await probe(false, anon);
assert.ok([401, 403].includes(guest.status), "The text projection must still require login");
console.log("Chat message projections verified " + phase + " photo installation. Guest reads denied.");

const membership = { event_id: event, user_id: user.id };
const admitted = await call(participants, admin, membership);
await admitted.body?.cancel();
assert.equal(admitted.status, 201, "Admit the local participant");
const original = "Stretnutie pri jazere o 9:00";
const body = installed ? "Budem tam." : original;
const payload = { event_id: event, author_id: user.id, body };
const previous = await probe(installed);
assert.equal(previous.status, 200);
assert.equal(previous.data.length, installed ? 1 : 0);
if (installed) {
  const first = previous.data[0];
  assert.notEqual(first.author_id, user.id);
  assert.equal(first.body, original, "Keep the original message across the installation");
  assert.ok(first.event_chat_photos === null ||
    (Array.isArray(first.event_chat_photos) && first.event_chat_photos.length === 0));
}
const sent = await call(messages, token, payload);
await sent.body?.cancel();
assert.equal(sent.status, 201, "Authorized participant sends text");
const timeline = await probe(installed);
assert.equal(timeline.status, 200);
assert.equal(timeline.data.length, previous.data.length + 1);
assert.equal(timeline.data[0].author_id, user.id);
assert.equal(timeline.data[0].body, body);
assert.deepEqual(timeline.data.slice(1), previous.data);
const removed = await call(participants + "?event_id=eq." + event + "&user_id=eq." + user.id,
  admin, undefined, "DELETE");
await removed.body?.cancel();
assert.equal(removed.status, 204);
assert.ok(empty(await probe(false)), "Text hidden after withdrawal");
if (installed) assert.ok(empty(await probe(true)), "Photo-aware timeline hidden after withdrawal");
const denied = await call(messages, token, payload);
await denied.body?.cancel();
assert.equal(denied.status, 403, "Former participant cannot send a message");
console.log("Authenticated text exchange verified " + phase + " photo installation. Withdrawal blocked reads and writes.");
