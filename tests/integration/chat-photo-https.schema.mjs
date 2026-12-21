// Confirm the actual PostgREST error contract before installing the optional
// relation and its recovery afterwards. No browser receives the fixture's
// administrative key. All probes request zero rows on a disposable CLI stack.
import assert from "node:assert/strict";

const [statusPath, phase] = Deno.args;
assert.ok(statusPath && ["before", "after"].includes(phase));
const cfg = JSON.parse(await Deno.readTextFile(statusPath));
const base = "http://127.0.0.1:54321";
assert.ok([base, "http://localhost:54321"].includes(cfg.API_URL));
const admin = cfg.SERVICE_ROLE_KEY, anon = cfg.ANON_KEY;
assert.ok([admin, anon].every(k => typeof k === "string" && k.length > 20) && admin !== anon);

async function probe(embedded, key) {
  const select = "id,author_id,body,created_at" + (embedded ? ",event_chat_photos(message_id)" : "");
  const url = base + "/rest/v1/event_chat_messages?select=" + select +
    "&event_id=eq.10000000-0000-0000-0000-000000000001&order=created_at.desc,id.desc&limit=0";
  const response = await fetch(url, {
    headers: { apikey: key, Authorization: "Bearer " + key },
    redirect: "error", signal: AbortSignal.timeout(5000),
  });
  return { status: response.status, data: await response.json() };
}

const empty = ({ status, data }) => status === 200 && Array.isArray(data) && data.length === 0;
const deadline = performance.now() + 15000;
while (true) {
  const plain = await probe(false, admin);
  const related = await probe(true, admin);
  const missing = related.status === 400 && related.data?.code === "PGRST200" &&
    /\bevent_chat_messages\b/.test(related.data.message) && /\bevent_chat_photos\b/.test(related.data.message);
  if (empty(plain) && (phase === "before" ? missing : empty(related))) break;
  assert.ok(performance.now() < deadline, "Unexpected chat schema " + phase + " install. HTTP " +
    plain.status + " and " + related.status);
  await new Promise(resolve => setTimeout(resolve, 200));
}
const guest = await probe(false, anon);
assert.ok([401, 403].includes(guest.status), "The text projection must still require login");
console.log("Chat message projections verified " + phase + " photo installation. Guest reads denied.");
