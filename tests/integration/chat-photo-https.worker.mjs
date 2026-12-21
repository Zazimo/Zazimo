// Run with Node or "deno run --no-prompt". No network or project credentials.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createChatPhotoService } from "../../supabase/drafts/event-attachment-upload/photo-gateway.mjs";
import { fixtures } from "../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs";

const supabaseUrl = "http://127.0.0.1:54321";
const apiKey = "sb_publishable_worker_fixture", signingKey = "a".repeat(64);
const authorization = "Bearer synthetic.worker.token";
const event = "10000000-0000-0000-0000-000000000001";
const author = "20000000-0000-0000-0000-000000000001";
const diagnostic = "synthetic worker startup failure";
const calls = [];
const handle = createChatPhotoService({
  supabaseUrl, apiKey, signingKey,
  async fetchImpl(target, options) {
    const url = new URL(target), headers = new Headers(options.headers);
    // Record unexpected requests outside the handler's error mapping. A failed
    // mock assertion inside fetch could otherwise look like a decoder failure.
    calls.push([options.method ?? "GET", url.pathname,
      url.origin === supabaseUrl && headers.get("apikey") === apiKey &&
      headers.get("authorization") === authorization && !options.body]);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: author, role: "authenticated" });
    if (url.pathname === "/rest/v1/events") return Response.json([{ id: event, organizer_id: author }]);
    throw Error("Unexpected request");
  },
});

const original = Object.getOwnPropertyDescriptor(globalThis, "Worker");
try {
  for (const mode of ["missing", "throwing"]) {
    let attempts = 0;
    class BrokenWorker {
      constructor() {
        attempts++;
        throw Error(diagnostic + " " + authorization + " " + signingKey);
      }
    }
    if (mode === "missing") delete globalThis.Worker;
    else Object.defineProperty(globalThis, "Worker", { value: BrokenWorker, configurable: true });

    // Reuse the same service for all requests. Each one must reach validation
    // even after the preceding decoder failed to start.
    for (const format of ["png", "jpeg", "webp"]) {
      const [mime, encoded] = fixtures[format];
      const request = new Request("https://chat.example.invalid/event-chat-photos/" + event + "/photo." + format, {
        method: "POST", body: Buffer.from(encoded, "base64"),
        headers: { authorization, "content-type": mime, "x-zazimo-request-id": crypto.randomUUID() },
      });
      const result = await handle(request);
      const body = await result.text();
      const wire = JSON.stringify([...result.headers]) + body;
      assert.ok(![signingKey, apiKey, authorization.slice(7), diagnostic].some(value => wire.includes(value)),
        "No credential or worker diagnostics in the response");
      assert.equal(result.status, 503);
      assert.deepEqual(JSON.parse(body), { error: "photo_unavailable" });
      assert.equal(result.headers.get("cache-control"), "no-store");
      assert.ok(request.bodyUsed);
      assert.deepEqual(calls.splice(0), [
        ["GET", "/auth/v1/user", true], ["GET", "/rest/v1/events", true],
      ], "Fresh authorization only, no RPC or Storage write");
    }
    assert.equal(attempts, mode === "missing" ? 0 : 3, "The decoder must release its busy state");
    console.log("PNG, JPEG and WebP uploads safely refused with a " + mode + " Worker.");
  }
} finally {
  if (original) Object.defineProperty(globalThis, "Worker", original);
  else delete globalThis.Worker;
}
