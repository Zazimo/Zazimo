// No browser, network or test project. Even the success path uses a fake host
// backed by the local build and a recording browser stub.
const { before, test } = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { randomUUID } = require("node:crypto");

const ref = "abcdefghijklmnopqrst", api = "https://" + ref + ".supabase.co";
const origin = "https://stage.example.invalid", key = "sb_publishable_fake_stage_only";
const env = {
  ZAZIMO_ALLOW_STAGING_TESTS: "true", ZAZIMO_STAGING_PROJECT_REF: ref, ZAZIMO_STAGING_URL: api,
  ZAZIMO_STAGING_ANON_KEY: key, ZAZIMO_CHAT_STAGING_ORIGIN: origin,
};
const args = ["--exchange-and-retract-test-photos"];
const organizer = { id: randomUUID(), email: "test-alex@example.com", password: 'Only:for"tests42' };
const participant = { id: randomUUID(), email: "test-sam@example.com", password: "Here-for-tests:73" };
const event = randomUUID(), fixture = { organizer, participant, event }, json = JSON.stringify(fixture);
let runHostedPair, assets;
before(async () => {
  ({ runHostedPair } = await import("./chat-photo-https.pair-hosted.mjs"));
  const { stagingTarget } = await import("../../supabase/chat-photos/build-staging-host.mjs");
  ({ assets } = await stagingTarget(env));
});

function offline(overrides = {}) {
  const calls = [];
  const browser = { async close() { calls.push("closed"); } };
  const options = {
    args, env, input: Readable.from([Buffer.from(json)]),
    async request(url, opts) {
      calls.push(opts.method);
      if (url === api + "/auth/v1/settings") return Response.json({ external: { email: true } });
      if (opts.method === "POST") {
        assert.equal(opts.body, "x");
        assert.ok(url.startsWith(origin + "/event-chat-photos/"));
        assert.deepEqual(opts.headers, { origin, "content-type": "image/webp" });
        return Response.json({ error: "sign_in_required" }, {
          status: 401, headers: { "cache-control": "no-store" },
        });
      }
      const path = url === origin + "/Zazimo/" ? "Zazimo/index.html" : url.slice(origin.length + 1);
      assert.ok(assets.has(path));
      return new Response(assets.get(path), {
        headers: { "content-type": path.endsWith(".html") ? "text/html" : "text/javascript" },
      });
    },
    async launch(options) {
      calls.push("launch");
      assert.deepEqual(options, { env: {} });
      return browser;
    },
    async run(options) {
      calls.push("exercise");
      assert.deepEqual(options, { browser, site: origin, api, key, ...fixture });
    },
    ...overrides,
  };
  return { calls, start: () => runHostedPair(options) };
}

async function refused(overrides, phase) {
  const { calls, start } = offline(overrides);
  await assert.rejects(start(), { message: "Hosted chat pair stopped during " + phase });
  assert.deepEqual(calls, []);
}

test("explicit action, isolated public configuration and non-production destinations are mandatory", async () => {
  for (const extra of [[], ["--exercise"], [...args, "account.json"], [...args, ...args]]) {
    await refused({ args: extra }, "configuration");
  }
  for (const name of Object.keys(env)) {
    const incomplete = { ...env };
    delete incomplete[name];
    await refused({ env: incomplete }, "configuration");
  }
  const live = "yurqbwylqbzuvpgdcyvv";
  for (const patch of [
    { ZAZIMO_ALLOW_STAGING_TESTS: "false" }, { ZAZIMO_CHAT_STAGING_ORIGIN: "https://zazimo.github.io" },
    { ZAZIMO_CHAT_STAGING_ORIGIN: "http://stage.example.invalid" }, { ZAZIMO_STAGING_URL: api + "/rest" },
    { ZAZIMO_STAGING_PROJECT_REF: live, ZAZIMO_STAGING_URL: "https://" + live + ".supabase.co" },
    { ZAZIMO_STAGING_ANON_KEY: "sb_secret_fake" }, { ZAZIMO_CHAT_RELEASE_PROJECT: live },
    { SUPABASE_SERVICE_ROLE_KEY: "fake" }, { ZAZIMO_STAGING_B_PASSWORD: "fake" },
    { NODE_TLS_REJECT_UNAUTHORIZED: "0" }, { HTTPS_PROXY: origin }, { GITHUB_TOKEN: "fake" },
  ]) await refused({ env: { ...env, ...patch } }, "configuration");
});

test("reject malformed or ambiguous fixtures before even a preflight GET", async () => {
  const inputs = [
    "", "{", "null", json + json, json + " ".repeat(4096), json.replace('{"organizer"', '{"event":"hidden","organizer"'),
    JSON.stringify([fixture]), JSON.stringify({ ...fixture, key }), JSON.stringify({ organizer, participant }),
    JSON.stringify({ ...fixture, event: organizer.id }), JSON.stringify({ ...fixture, event: "not-an-id" }),
    JSON.stringify({ ...fixture, event: "12345678-9ABC-4DEF-9234-000000000000" }),
    JSON.stringify({ ...fixture, organizer: null }), JSON.stringify({ ...fixture, participant: [] }),
    Buffer.concat([Buffer.from(json), Buffer.from([255])]),
  ];
  for (const patch of [
    { id: organizer.id }, { id: "00000000-0000-0000-0000-000000000000" }, { id: 42 }, { role: "admin" },
    { email: organizer.email.toUpperCase() }, { email: "abc@example.com.invalid" }, { email: "person@real.invalid" },
    { email: "a..b@example.com" }, { email: "abc@example.com\n" }, { email: 3 },
    { password: organizer.password }, { password: "short" }, { password: "a".repeat(17) + "1" },
    { password: "invalid\npassword1" }, { password: null }, { password: "z".repeat(128) + "1" },
  ]) inputs.push(JSON.stringify({ ...fixture, participant: { ...participant, ...patch } }));
  for (const text of inputs) await refused({ input: Readable.from([text]) }, "test account input");
  await refused({ input: Object.assign(Readable.from([json]), { isTTY: true }) }, "test account input");
});

test("stop a byte-limited stream without reading the remaining input", async () => {
  let chunks = 0;
  const input = Readable.from((async function* () {
    for (let i = 0; i < 32; ++i) { chunks++; yield Buffer.alloc(1024, 32); }
  })());
  await refused({ input }, "test account input");
  assert.ok(chunks < 32 && input.destroyed);
});

test("host failure is redacted and blocks browser launch and authenticated operations", async () => {
  let requests = 0;
  const { start, calls } = offline({ async request() { requests++; throw Error(json); } });
  await assert.rejects(start(), { message: "Hosted chat pair stopped during staging host verification" });
  assert.equal(requests, 1);
  assert.deepEqual(calls, []);
});

test("full public preflight precedes a clean launch, precise inputs and teardown", async () => {
  const { start, calls } = offline({
    input: Readable.from([json.slice(0, 4), json.slice(4) + "\n"]), env: { ...env, PATH: "/bin" },
  });
  await start();
  assert.deepEqual(calls, [...Array(assets.size + 1).fill("GET"), "POST", "launch", "exercise", "closed"]);
});

test("close the browser and suppress provider, account and browser errors", async () => {
  const { start, calls } = offline({ async run() { throw Error(json + key); } });
  await assert.rejects(start(), { message: "Hosted chat pair stopped during two-account acceptance" });
  assert.deepEqual(calls.slice(-2), ["launch", "closed"]);
});
