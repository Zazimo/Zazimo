// Exercise the packaged service, including its private decoder workers.
// Run with Deno's network permissions disabled. A synthetic transport replies
// to the exact Auth and REST endpoints and never sends traffic to the project.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import { fixtures } from "../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs";

const [directory, mode = "release"] = globalThis.Deno?.args ?? process.argv.slice(2);
assert.ok(mode === "release" || mode === "staging");
const entry = join(directory, "service/chat-photos");
const config = JSON.parse(await readFile(join(entry, mode + ".json"), "utf8"));
const settings = mode === "staging" ? {
  ZAZIMO_STAGING_PROJECT_REF: "abcdefghijklmnopqrst",
  ZAZIMO_CHAT_STAGING_ORIGIN: "https://chat-stage.example.invalid",
  ZAZIMO_CHAT_STAGING_KEY_SHA256: createHash("sha256").update("sb_publishable_fake_stage_only").digest("hex"),
} : {
  ZAZIMO_CHAT_RELEASE_PROJECT: "yurqbwylqbzuvpgdcyvv",
  ZAZIMO_CHAT_RELEASE_ORIGIN: "https://chat-release.example.invalid",
};
settings.ZAZIMO_CHAT_SIGNING_KEY = "c".repeat(64);
if (mode === "staging") {
  assert.ok(config.api === "https://abcdefghijklmnopqrst.supabase.co" &&
    config.key === "sb_publishable_fake_stage_only" && config.origin === settings.ZAZIMO_CHAT_STAGING_ORIGIN);
}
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
  const service = await import(pathToFileURL(join(entry, "serve-" + mode + ".mjs")).href);
  const handler = mode === "staging" ? service.stagingHostHandler : service.releaseHandler;
  const handle = handler(config, name => settings[name]);
  for (const format of ["png", "jpeg", "webp"]) {
    const [mime, bytes] = fixtures[format];
    const request = new Request(config.origin + "/event-chat-photos/" + event + "/photo." + (format === "jpeg" ? "jpg" : format), {
      method: "POST", headers: { "content-type": mime, "x-zazimo-request-id": crypto.randomUUID(), authorization: auth },
      body: Buffer.from(bytes, "base64"),
    });
    const result = await handle(request);
    assert.equal(result.status, 201, "Packaged " + format + " upload");
    assert.equal((await result.json()).author_id, user);
    console.log("Packaged " + mode + " service accepted " + mime + " with simulated Auth and REST.");
  }
  assert.equal(sent, 3);
} finally {
  globalThis.fetch = original;
}
