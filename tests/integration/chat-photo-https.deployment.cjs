// The packaged staging site and handler are real. Intercept every request,
// including the public Auth endpoint. Never contact an external service.
const { before, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, readFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");

const ref = "abcdefghijklmnopqrst", api = "https://" + ref + ".supabase.co";
const origin = "https://chat-stage.example.invalid:9443", key = "sb_publishable_fake_stage_only";
const env = {
  ZAZIMO_ALLOW_STAGING_TESTS: "true", ZAZIMO_STAGING_PROJECT_REF: ref, ZAZIMO_STAGING_URL: api,
  ZAZIMO_STAGING_ANON_KEY: key, ZAZIMO_CHAT_STAGING_ORIGIN: origin,
};
let dir, checkStagingHost, handle;

before(async () => {
  const { buildStagingHost } = await import("../../supabase/chat-photos/build-staging-host.mjs");
  ({ checkStagingHost } = await import("../../supabase/chat-photos/check-staging-host.mjs"));
  dir = await mkdtemp(join(tmpdir(), "zazimo-stage-probe-"));
  await buildStagingHost(join(dir, "host"), env);
  const read = async file => JSON.parse(await readFile(join(dir, "host", file), "utf8"));
  const { environment } = (await read("compose.json")).services.upload;
  const { stagingHostHandler } = await import(pathToFileURL(join(dir, "host/service/chat-photos/serve-staging.mjs")));
  handle = stagingHostHandler(await read("service/chat-photos/staging.json"),
    name => name === "ZAZIMO_CHAT_SIGNING_KEY" ? "a".repeat(64) : environment[name]);
});
after(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });

async function local(target, options) {
  const url = new URL(target);
  assert.equal(options.redirect, "error");
  assert.equal(options.credentials, "omit");
  assert.equal(options.cache, "no-store");
  assert.ok(options.signal && !options.signal.aborted);
  if (target === api + "/auth/v1/settings") {
    assert.equal(options.method, "GET");
    assert.deepEqual(options.headers, { apikey: key });
    return Response.json({ external: { email: true } });
  }
  assert.equal(url.origin, origin);
  if (options.method === "POST") {
    assert.deepEqual(options.headers, { origin, "content-type": "image/webp" });
    assert.equal(options.body, "x");
    return handle(new Request(target, options));
  }
  assert.equal(options.method, "GET");
  assert.ok(!options.headers && !options.body);
  const path = url.pathname === "/Zazimo/" ? "Zazimo/index.html" : url.pathname.slice(1);
  const mime = path.endsWith(".html") ? "text/html" : "text/javascript";
  return new Response(await readFile(join(dir, "host/proxy/web", path)), { headers: { "content-type": mime } });
}

test("all eleven web assets must match before Auth and the one-byte unauthenticated upload check", async () => {
  const urls = [];
  const count = await checkStagingHost(env, async (target, options) => {
    urls.push(target);
    return local(target, options);
  });
  assert.equal(count, 11);
  assert.equal(new Set(urls).size, 13);
  assert.equal(urls[0], origin + "/Zazimo/");
  assert.equal(urls[11], api + "/auth/v1/settings");
  assert.ok(urls[12].startsWith(origin + "/event-chat-photos/"));
});

test("wrong targets, server credentials and absent approval stop the check before any request", async () => {
  let contacted = false;
  const live = "yurqbwylqbzuvpgdcyvv";
  for (const patch of [
    { NODE_TLS_REJECT_UNAUTHORIZED: "0" }, { ZAZIMO_ALLOW_STAGING_TESTS: undefined }, { ZAZIMO_CHAT_STAGING_ORIGIN: "https://zazimo.github.io" },
    { ZAZIMO_STAGING_PROJECT_REF: live, ZAZIMO_STAGING_URL: "https://" + live + ".supabase.co" },
    { ZAZIMO_STAGING_ANON_KEY: "sb_secret_fixture" }, { ZAZIMO_CHAT_SIGNING_KEY: "private_fixture" },
    { ZAZIMO_STAGING_A_PASSWORD: "private_fixture" }, { ZAZIMO_CHAT_RELEASE_PROJECT: live },
  ]) {
    await assert.rejects(checkStagingHost({ ...env, ...patch }, async () => { contacted = true; }), /configuration/);
  }
  assert.equal(contacted, false);
});

test("stale site, bad MIME, redirects, provider failures and unexpected upload responses stop without leaking data", async () => {
  const marker = "unexpected_sensitive_payload";
  for (const [phase, fault] of [
    ["web asset", () => new Response(marker, { headers: { "content-type": "text/html" } })],
    ["web asset", () => new Response(marker)],
    ["web asset", () => Response.redirect("https://redirect.example.invalid")],
    ["public Auth", () => { throw Error(marker); }],
    ["public Auth", () => new Response(marker, { status: 401 })],
    ["public Auth", () => new Response("x".repeat(65537))],
    ["public Auth", () => Response.json({ error: marker })],
    ["upload rejection", () => Response.json({ error: "sign_in_required" }, { status: 401 })],
    ["upload rejection", () => Response.json({ error: marker }, { status: 401, headers: { "cache-control": "no-store" } })],
    ["upload rejection", () => new Response(marker, { status: 201 })],
  ]) {
    let calls = 0;
    const stop = phase === "web asset" ? 1 : phase === "public Auth" ? 12 : 13;
    await assert.rejects(checkStagingHost(env, (url, opts) => ++calls === stop ? fault() : local(url, opts)),
      error => error.message.includes(phase) && !error.message.includes(key) && !error.message.includes(marker));
    assert.equal(calls, stop);
  }
});
