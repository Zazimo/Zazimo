// Exercise the packaged service, including its private decoder workers.
// Run with Deno's network permissions disabled. A synthetic transport replies
// to the exact Auth and REST endpoints and never sends traffic to the project.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import { fixtures } from "../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs";

const directory = globalThis.Deno?.args?.[0] ?? process.argv[2];
const entry = join(directory, "service/chat-photos");
const config = JSON.parse(await readFile(join(entry, "release.json"), "utf8"));
const settings = {
  ZAZIMO_CHAT_RELEASE_PROJECT: "yurqbwylqbzuvpgdcyvv",
  ZAZIMO_CHAT_RELEASE_ORIGIN: "https://chat-release.example.invalid",
  ZAZIMO_CHAT_SIGNING_KEY: "c".repeat(64),
};
const event = crypto.randomUUID(), user = crypto.randomUUID();
const auth = "Bearer synthetic.member.token";
const original = globalThis.fetch;
let sent = 0;
try {
  globalThis.fetch = async (target, options) => {
    const url = new URL(target), headers = new Headers(options.headers);
    assert.ok(url.origin === config.api && headers.get("apikey") === config.key);
    assert.equal(headers.get("authorization"), auth);
    assert.equal(options.redirect, "error");
    if (url.pathname === "/auth/v1/user") return Response.json({ id: user, role: "authenticated" });
    if (url.pathname === "/rest/v1/events") return Response.json([{ id: event, organizer_id: user }]);
    assert.equal(url.pathname, "/rest/v1/rpc/send_event_chat_photo");
    assert.equal(options.method, "POST");
    const payload = JSON.parse(options.body);
    assert.equal(payload.p_event_id, event);
    assert.match(payload.p_mac, /^[a-f0-9]{64}$/);
    assert.ok(payload.p_photo && !options.body.includes(settings.ZAZIMO_CHAT_SIGNING_KEY));
    sent++;
    return Response.json({ id: crypto.randomUUID(), event_id: event, author_id: user });
  };
  const { releaseHandler } = await import(pathToFileURL(join(entry, "serve-release.mjs")).href);
  const handle = releaseHandler(config, name => settings[name]);
  for (const format of ["png", "jpeg", "webp"]) {
    const [mime, bytes] = fixtures[format];
    const request = new Request(config.origin + "/event-chat-photos/" + event + "/photo." + (format === "jpeg" ? "jpg" : format), {
      method: "POST", headers: { "content-type": mime, "x-zazimo-request-id": crypto.randomUUID(), authorization: auth },
      body: Buffer.from(bytes, "base64"),
    });
    const result = await handle(request);
    assert.equal(result.status, 201, "Packaged " + format + " upload");
    assert.equal((await result.json()).author_id, user);
    console.log("Packaged service accepted " + mime + " with simulated Auth and REST.");
  }
  assert.equal(sent, 3);
} finally {
  globalThis.fetch = original;
}
