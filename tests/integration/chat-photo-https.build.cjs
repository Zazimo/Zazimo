// Offline only. Never print the original application's settings on failure.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const { mkdtemp, rm, mkdir, readFile, readdir, symlink, writeFile } = require("node:fs/promises");
const { existsSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { tmpdir } = require("node:os");

const script = resolve(__dirname, "../../supabase/chat-photos/build-staging.mjs");
const ref = "abcdefghijklmnopqrst", live = "yurqbwylqbzuvpgdcyvv";
const url = "https://" + ref + ".supabase.co", origin = "https://stage.example.invalid:8443";
const key = "sb_publishable_fake_stage_only";
const base = {
  ZAZIMO_ALLOW_STAGING_TESTS: "true", ZAZIMO_STAGING_PROJECT_REF: ref,
  ZAZIMO_STAGING_URL: url + "/", ZAZIMO_STAGING_ANON_KEY: key, ZAZIMO_CHAT_STAGING_ORIGIN: origin,
};
const jwt = (role, project) => "test." + Buffer.from(JSON.stringify({ role, ref: project })).toString("base64url") + ".dummy";
let dir, buildStaging, buildLoopback, stagingHandler, original;
before(async () => {
  ({ buildStaging, buildLoopback } = await import("../../supabase/chat-photos/build-staging.mjs"));
  ({ stagingHandler } = await import("../../supabase/chat-photos/server.mjs"));
  dir = await mkdtemp(join(tmpdir(), "zazimo-stage-"));
  original = await readFile(resolve(__dirname, "../../index.html"), "utf8");
});
after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  assert.ok(original === await readFile(resolve(__dirname, "../../index.html"), "utf8"));
});

test("CLI exports just the enabled browser assets with no live settings or server values", async () => {
  const out = join(dir, "cli");
  const marker = "ignored-server-credential-123";
  execFileSync(process.execPath, [script, out], { env: { ...base,
    ZAZIMO_CHAT_SIGNING_KEY: marker, SUPABASE_SERVICE_ROLE_KEY: marker, ZAZIMO_CHAT_PUBLIC_KEY: marker } });
  assert.deepEqual(await readdir(out), ["Zazimo"]);
  const root = join(out, "Zazimo");
  const files = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter(f => f.isFile()).map(f => join(f.parentPath, f.name).slice(root.length + 1)).sort();
  const client = "supabase/drafts/event-attachment-upload/";
  assert.deepEqual(files, ["index.html", "activity-photo-preview.js", "homepage-shortcuts.js",
    "manifest.webmanifest", "data/interest-catalog.json", "push-config.json", "push-worker.js",
    "zazimo-icon.svg", client + "gallery-photo-client.mjs", client + "photo-privacy.mjs",
    client + "photo-preflight.mjs"].sort());
  const liveKey = original.match(/const KEY="([^"]+)";/)[1];
  for (const file of files) {
    const text = await readFile(join(root, file), "utf8");
    assert.ok(text && [marker, liveKey, live, "sb_secret_"].every(item => !text.includes(item)));
    if (file !== "index.html") assert.ok(text === await readFile(resolve(__dirname, "../..", file), "utf8"));
    else {
      for (const [name, value] of Object.entries({ API: url, KEY: key, eventChatPhotoGatewayOrigin: origin })) {
        assert.equal(text.split('const ' + name + '="' + value + '";').length, 2);
      }
      assert.ok(text.includes("const eventPhotoGatewayEnabled=false;"));
    }
  }
});

test("rejects production, missing opt-in, noncanonical and mismatched projects before writing", async () => {
  const out = join(dir, "wrong-project");
  for (const patch of [
    { ZAZIMO_ALLOW_STAGING_TESTS: "false" }, { ZAZIMO_STAGING_PROJECT_REF: [ref] },
    { ZAZIMO_STAGING_PROJECT_REF: "a".repeat(20) },
    { ZAZIMO_STAGING_PROJECT_REF: live, ZAZIMO_STAGING_URL: "https://" + live + ".supabase.co" },
    ...[url + "/?", url + "/..", url + ":443", url + ".invalid", url + "/#secret"].map(ZAZIMO_STAGING_URL => ({ ZAZIMO_STAGING_URL })),
  ]) {
    await assert.rejects(buildStaging(out, { ...base, ...patch }));
    assert.ok(!existsSync(out));
  }
});

test("requires a canonical dedicated HTTPS browser origin", async () => {
  const out = join(dir, "bad-origin");
  for (const bad of [undefined, url, "http://stage.example.invalid", "https://zazimo.github.io",
    "https://localhost", "https://127.0.0.1", "https://bad-.invalid", "https://a..invalid",
    "https://user@stage.example.invalid", "https://stage.invalid:0", origin + "/", origin + "?a=1", origin + "/Zazimo/"]) {
    await assert.rejects(buildStaging(out, { ...base, ZAZIMO_CHAT_STAGING_ORIGIN: bad }));
    assert.ok(!existsSync(out));
  }
});

test("rejects private, malformed, original and foreign project keys with no output", async () => {
  const out = join(dir, "bad-key");
  for (const bad of ["sb_secret_only_a_fixture", "sb_publishable_", "a".repeat(64), "bad.notjson.token",
    jwt("service_role", ref), jwt("authenticated", ref), jwt("anon", live), jwt("anon"), jwt("anon", "a".repeat(20)),
    original.match(/const KEY="([^"]+)";/)[1], key + '"</script>', key + "x".repeat(8200)]) {
    await assert.rejects(buildStaging(out, { ...base, ZAZIMO_STAGING_ANON_KEY: bad }));
    assert.ok(!existsSync(out));
  }
});

test("CLI errors do not print URL credentials or bad keys", () => {
  const out = join(dir, "cli-error");
  const marker = "synthetic_do_not_log";
  for (const patch of [{ ZAZIMO_STAGING_URL: "https://user:" + marker + "@@" },
    { ZAZIMO_STAGING_ANON_KEY: "sb_secret_" + marker }, { ZAZIMO_CHAT_STAGING_ORIGIN: "https://" + marker + "@?" }]) {
    const run = spawnSync(process.execPath, [script, out], { env: { ...base, ...patch }, encoding: "utf8" });
    assert.equal(run.status, 1);
    assert.ok(!(run.stdout + run.stderr).includes(marker));
    assert.ok(!existsSync(out));
  }
});

test("valid legacy anon keys and disposable local keys keep separate targets", async () => {
  await buildStaging(join(dir, "legacy"), { ...base, ZAZIMO_STAGING_ANON_KEY: jwt("anon", ref) });
  const out = join(dir, "local");
  await assert.rejects(buildLoopback(out, jwt("service_role")));
  await buildLoopback(out, jwt("anon"));
  const text = await readFile(join(out, "Zazimo/index.html"), "utf8");
  assert.ok(!text.includes(".supabase.co") && !text.includes(live));
  for (const name of ["API", "eventChatPhotoGatewayOrigin"])
    assert.ok(text.includes('const ' + name + '="https://127.0.0.1:54989";'));
});

test("existing outputs, symlinks and the checkout are left alone", async () => {
  const existing = join(dir, "existing");
  await mkdir(existing);
  await writeFile(join(existing, "keep"), "original");
  await symlink(existing, join(dir, "link"));
  await symlink(resolve(__dirname, "../.."), join(dir, "checkout"));
  for (const out of [existing, join(dir, "link"), join(dir, "checkout/forbidden")])
    await assert.rejects(buildStaging(out, base));
  assert.deepEqual(await readdir(existing), ["keep"]);
  assert.equal(await readFile(join(existing, "keep"), "utf8"), "original");
});

test("service independently rejects invalid targets and keys before requesting a signing secret", () => {
  const settings = { ZAZIMO_CHAT_SUPABASE_URL: url, ZAZIMO_CHAT_PUBLIC_KEY: key, ZAZIMO_STAGING_PROJECT_REF: ref };
  for (const patch of [
    { ZAZIMO_CHAT_SUPABASE_URL: "https://" + live + ".supabase.co", ZAZIMO_STAGING_PROJECT_REF: live },
    { ZAZIMO_STAGING_PROJECT_REF: undefined }, { ZAZIMO_CHAT_SUPABASE_URL: "http://127.0.0.1:54321" },
    { ZAZIMO_CHAT_SUPABASE_URL: url + ".invalid" }, { ZAZIMO_CHAT_PUBLIC_KEY: jwt("anon", live) },
    { ZAZIMO_CHAT_PUBLIC_KEY: "sb_secret_fake" }, { ZAZIMO_CHAT_PUBLIC_KEY: jwt("service_role", ref) },
  ]) {
    let accessed = false;
    assert.throws(() => stagingHandler(name => {
      if (name === "ZAZIMO_CHAT_SIGNING_KEY") accessed = true;
      return { ...settings, ...patch }[name];
    }));
    assert.equal(accessed, false);
  }
  assert.equal(typeof stagingHandler(name => ({ ...settings, ZAZIMO_CHAT_SIGNING_KEY: "b".repeat(64) })[name]), "function");
});
