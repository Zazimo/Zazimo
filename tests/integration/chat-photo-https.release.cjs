// Offline packaging and startup checks. Never open a listener or contact the
// configured project. Compare credentials as booleans to keep them out of diffs.
const { before, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, resolve, relative } = require("node:path");
const { pathToFileURL } = require("node:url");

const root = resolve(__dirname, "../..");
const entry = join(root, "supabase/chat-photos/build-release.mjs");
const project = "yurqbwylqbzuvpgdcyvv", api = "https://" + project + ".supabase.co";
const origin = "https://chat.example.invalid";
const env = { ZAZIMO_CHAT_RELEASE_ORIGIN: origin, ZAZIMO_CHAT_RELEASE_PROJECT: project };
const stage = "abcdefghijklmnopqrst", stageURL = "https://" + stage + ".supabase.co";
const folder = "supabase/drafts/event-attachment-upload/";
const index = join(root, "index.html");
let dir, original, key, buildRelease;

before(async () => {
  original = await readFile(index, "utf8");
  key = original.match(/const KEY="(sb_publishable_[a-zA-Z0-9_-]+)";/)?.[1];
  assert.ok(key && original.includes('const API="' + api + '";'));
  ({ buildRelease } = await import(pathToFileURL(entry).href));
  dir = await mkdtemp(join(tmpdir(), "zazimo-release-"));
});
after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  assert.ok(original === await readFile(index, "utf8"), "The source page must stay unchanged");
});

async function files(path) {
  const entries = await readdir(path, { recursive: true, withFileTypes: true });
  assert.ok(entries.every(e => e.isDirectory() || e.isFile()), "Unexpected link in output");
  return entries.filter(e => e.isFile()).map(e => relative(path, join(e.parentPath, e.name))).sort();
}

test("the release CLI changes only the chat origin and keeps server files out of the web root", async () => {
  const out = join(dir, "cli");
  const run = spawnSync(process.execPath, [entry, out], { env, encoding: "utf8" });
  assert.equal(run.status, 0);
  assert.ok(!(run.stdout + run.stderr).includes(key));
  assert.deepEqual((await readdir(out)).sort(), ["proxy", "service", "web"]);
  assert.deepEqual(await readdir(join(out, "web")), ["Zazimo"]);
  assert.deepEqual(await files(join(out, "proxy")), ["nginx-chat.conf"]);
  const web = join(out, "web/Zazimo");
  const allowed = ["index.html", "activity-photo-preview.js", "homepage-shortcuts.js", "manifest.webmanifest",
    "data/interest-catalog.json", "push-config.json", "push-worker.js", "zazimo-icon.svg",
    folder + "gallery-photo-client.mjs", folder + "photo-privacy.mjs", folder + "photo-preflight.mjs"];
  assert.deepEqual(await files(web), allowed.sort());
  const disabled = 'const eventChatPhotoGatewayOrigin="";';
  assert.equal(original.split(disabled).length, 2);
  assert.ok(original.includes("const eventPhotoGatewayEnabled=false;"));
  for (const name of allowed) {
    const expected = name === "index.html"
      ? original.replace(disabled, 'const eventChatPhotoGatewayOrigin="' + origin + '";')
      : await readFile(join(root, name), "utf8");
    assert.ok(expected === await readFile(join(web, name), "utf8"), "Unexpected change to " + name);
  }
  const service = join(out, "service");
  const modules = ["photo-gateway", "photo-preflight", "photo-privacy", "photo-validation",
    "photo-validation-worker", "photo-webp-validation", "photo-jpeg-validation", "photo-png-validation"];
  assert.deepEqual(await files(service), [
    "chat-photos/project.mjs", "chat-photos/release.json", "chat-photos/serve-release.mjs",
    ...modules.map(name => "drafts/event-attachment-upload/" + name + ".mjs"),
  ].sort());
});

async function rejectBuild(patch) {
  const out = join(dir, "rejected");
  await assert.rejects(buildRelease(out, { ...env, ...patch }));
  assert.ok(!existsSync(out), "A rejected configuration left output behind");
}

test("requires explicit opt-in for the exact release project", async () => {
  for (const value of [undefined, "", true, "true", stage, api, project + " ", [project]])
    await rejectBuild({ ZAZIMO_CHAT_RELEASE_PROJECT: value });
});

test("rejects loopback, Pages, provider hosts and noncanonical or malformed release origins", async () => {
  for (const value of [undefined, "", [origin], "http://chat.example.invalid", "https://127.0.0.1:54989",
    "https://[::1]", "https://localhost", "https://zazimo.github.io", api, stageURL, "https://bad-.invalid",
    "https://a..invalid", "https://user@chat.example.invalid", origin + ":0", origin + ":443",
    origin + "/", origin + "/Zazimo/", origin + "?v=1", origin + "#fragment"])
    await rejectBuild({ ZAZIMO_CHAT_RELEASE_ORIGIN: value });
});

test("rejects staging settings even when disabled and never builds with server secrets", async () => {
  for (const [name, value] of Object.entries({
    ZAZIMO_ALLOW_STAGING_TESTS: "false", ZAZIMO_STAGING_PROJECT_REF: stage, ZAZIMO_STAGING_URL: stageURL,
    ZAZIMO_STAGING_ANON_KEY: "sb_publishable_test", ZAZIMO_CHAT_STAGING_ORIGIN: origin,
    ZAZIMO_STAGING_UNEXPECTED: "", ZAZIMO_CHAT_SIGNING_KEY: "b".repeat(64), SUPABASE_SERVICE_ROLE_KEY: "test-only",
    SUPABASE_SECRET_KEY: "test-only", SUPABASE_DB_PASSWORD: "test-only",
    ZAZIMO_CHAT_PUBLIC_KEY: "sb_publishable_other_project", ZAZIMO_CHAT_SUPABASE_URL: stageURL,
  })) await rejectBuild({ [name]: value });
});

test("CLI failures do not print URL credentials, server secrets or the browser key", () => {
  const out = join(dir, "cli-rejected"), marker = "redaction_test_only";
  for (const patch of [{ ZAZIMO_CHAT_RELEASE_ORIGIN: "https://user:" + marker + "@@" },
    { ZAZIMO_CHAT_SIGNING_KEY: marker }, { SUPABASE_SERVICE_ROLE_KEY: marker }]) {
    const run = spawnSync(process.execPath, [entry, out], { env: { ...env, ...patch }, encoding: "utf8" });
    assert.equal(run.status, 1);
    assert.ok([marker, key].every(value => !(run.stdout + run.stderr).includes(value)));
    assert.ok(!existsSync(out));
  }
});

test("leaves existing output, symlink targets and source tree alone", async () => {
  const existing = join(dir, "existing"), link = join(dir, "link"), checkout = join(dir, "checkout");
  await mkdir(existing);
  await writeFile(join(existing, "keep"), "original");
  await symlink(existing, link);
  await symlink(root, checkout);
  for (const out of [existing, link, join(checkout, "forbidden-release")])
    await assert.rejects(buildRelease(out, env));
  assert.deepEqual(await readdir(existing), ["keep"]);
  assert.equal(await readFile(join(existing, "keep"), "utf8"), "original");
});

function rejectBeforeSecret(start, settings) {
  let readSigningKey = false;
  assert.throws(() => start(name => {
    if (name === "ZAZIMO_CHAT_SIGNING_KEY") readSigningKey = true;
    return settings[name];
  }));
  assert.equal(readSigningKey, false, "Refuse mismatched settings before requesting the signing key");
}

test("the packaged service checks project, origin and pinned public key before reading its own secret", async () => {
  const out = join(dir, "runtime");
  await buildRelease(out, env);
  const service = join(out, "service/chat-photos");
  const config = JSON.parse(await readFile(join(service, "release.json"), "utf8"));
  assert.deepEqual(Object.keys(config).sort(), ["api", "key", "origin"]);
  assert.ok(config.origin === origin && config.api === api && config.key === key);
  const { releaseHandler } = await import(pathToFileURL(join(service, "serve-release.mjs")).href);
  for (const patch of [{ origin: "https://other.example.invalid" }, { api: stageURL }, { api: api + "/" },
    { key: "sb_publishable_other_project" }, { key: "sb_secret_fixture" }, { key: undefined }, { signingKey: "test-only" }]) {
    rejectBeforeSecret(get => releaseHandler({ ...config, ...patch }, get), env);
  }
  for (const patch of [{ ZAZIMO_CHAT_RELEASE_PROJECT: undefined }, { ZAZIMO_CHAT_RELEASE_PROJECT: stage },
    { ZAZIMO_CHAT_RELEASE_ORIGIN: undefined }, { ZAZIMO_CHAT_RELEASE_ORIGIN: origin + ":8443" }]) {
    rejectBeforeSecret(get => releaseHandler(config, get), { ...env, ...patch });
  }
  assert.throws(() => releaseHandler(config, name => env[name]));
  const settings = { ...env, ZAZIMO_CHAT_SIGNING_KEY: "b".repeat(64) };
  assert.equal(typeof releaseHandler(config, name => settings[name]), "function");
});

test("the staging service rejects the live publishable key even for a valid test project", async () => {
  const { stagingHandler } = await import("../../supabase/chat-photos/server.mjs");
  rejectBeforeSecret(stagingHandler, {
    ZAZIMO_CHAT_SUPABASE_URL: stageURL, ZAZIMO_STAGING_PROJECT_REF: stage, ZAZIMO_CHAT_PUBLIC_KEY: key,
  });
});
