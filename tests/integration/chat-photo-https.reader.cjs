// Offline checks for the static reader. Build only in a fresh temporary tree.
const { before, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, relative, resolve } = require("node:path");

const root = resolve(__dirname, "../..");
const index = join(root, "index.html");
const entry = join(root, "supabase/chat-photos/build-reader.mjs");
const project = "yurqbwylqbzuvpgdcyvv", pages = "https://zazimo.github.io";
const dedicated = "https://chat.example.invalid:8443";
const env = { ZAZIMO_CHAT_RELEASE_PROJECT: project, ZAZIMO_CHAT_READER_ORIGIN: pages };
const disabled = 'const eventChatPhotoReaderOrigin="";';
const folder = "supabase/drafts/event-attachment-upload/";
const allowed = [
  "index.html", "activity-photo-preview.js", "homepage-shortcuts.js", "manifest.webmanifest",
  "data/interest-catalog.json", "push-config.json", "push-worker.js", "zazimo-icon.svg",
  folder + "gallery-photo-client.mjs", folder + "photo-privacy.mjs", folder + "photo-preflight.mjs",
];
let dir, original, key, buildReader, buildRelease;

before(async () => {
  original = await readFile(index, "utf8");
  key = original.match(/const KEY="(sb_publishable_[a-zA-Z0-9_-]+)";/)?.[1];
  assert.ok(key && original.includes('const API="https://' + project + '.supabase.co";'));
  assert.equal(original.split(disabled).length, 2);
  ({ buildReader } = await import("../../supabase/chat-photos/build-reader.mjs"));
  ({ buildRelease } = await import("../../supabase/chat-photos/build-release.mjs"));
  dir = await mkdtemp(join(tmpdir(), "zazimo-reader-"));
});

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  assert.ok(original === await readFile(index, "utf8"), "The build must preserve the default page");
});

async function checkReader(out, origin) {
  assert.deepEqual(await readdir(out), ["Zazimo"]);
  const entries = await readdir(out, { recursive: true, withFileTypes: true });
  assert.ok(entries.every(e => e.isDirectory() || e.isFile()), "Unexpected link in reader build");
  const files = entries.filter(e => e.isFile()).map(e => relative(out, join(e.parentPath, e.name)));
  assert.deepEqual(files.sort(), allowed.map(name => join("Zazimo", name)).sort());
  for (const name of allowed) {
    const actual = await readFile(join(out, "Zazimo", name), "utf8");
    const expected = name === "index.html"
      ? original.replace(disabled, 'const eventChatPhotoReaderOrigin="' + origin + '";')
      : await readFile(join(root, name), "utf8");
    assert.ok(actual === expected, "Unexpected change to " + name);
    if (name === "index.html") {
      assert.ok(actual.includes('const eventChatPhotoGatewayOrigin="";'));
      assert.ok(actual.includes("const eventPhotoGatewayEnabled=false;"));
    }
  }
}

test("reader CLI packages only eleven static assets for the exact ZAZIMO Pages origin", async () => {
  const out = join(dir, "pages");
  const run = spawnSync(process.execPath, [entry, out], { env, encoding: "utf8" });
  assert.equal(run.status, 0);
  assert.ok(!(run.stdout + run.stderr).includes(key));
  await checkReader(out, pages);
});

test("reader accepts a canonical dedicated HTTPS origin without enabling either upload route", async () => {
  const out = join(dir, "dedicated");
  await buildReader(out, { ...env, ZAZIMO_CHAT_READER_ORIGIN: dedicated });
  await checkReader(out, dedicated);
});

async function rejectBuild(patch) {
  const out = join(dir, "rejected");
  await assert.rejects(buildReader(out, { ...env, ...patch }));
  assert.ok(!existsSync(out), "Rejected reader settings left output behind");
}

test("reader requires the exact project reference", async () => {
  for (const value of [undefined, "", true, "abcdefghijklmnopqrst", project + " ", [project], "https://" + project + ".supabase.co"])
    await rejectBuild({ ZAZIMO_CHAT_RELEASE_PROJECT: value });
});

test("reader rejects alternate Pages hosts, paths and noncanonical or unsafe origins", async () => {
  for (const value of [
    undefined, "", [pages], "http://zazimo.github.io", "https://other.github.io", "https://github.io",
    "https://sub.zazimo.github.io", pages + ":8443", pages + ":443", pages + "/", pages + "/Zazimo/",
    pages + "?v=1", pages + "#fragment", "https://user@zazimo.github.io", "https://Zazimo.github.io",
    dedicated + "/Zazimo", "https://localhost", "https://[::1]", "https://127.0.0.1:8000",
    "https://" + project + ".supabase.co", "https://bad-.invalid", "https://chat.example.invalid:0",
  ]) await rejectBuild({ ZAZIMO_CHAT_READER_ORIGIN: value });
});

test("reader rejects staging, uploader and private server settings even when disabled", async () => {
  for (const [name, value] of Object.entries({
    ZAZIMO_CHAT_RELEASE_ORIGIN: dedicated, ZAZIMO_ALLOW_STAGING_TESTS: "false",
    ZAZIMO_CHAT_STAGING_ORIGIN: dedicated, ZAZIMO_STAGING_PROJECT_REF: "abcdefghijklmnopqrst",
    ZAZIMO_STAGING_URL: "https://abcdefghijklmnopqrst.supabase.co", ZAZIMO_STAGING_ANON_KEY: "fixture",
    ZAZIMO_STAGING_UNEXPECTED: "", ZAZIMO_CHAT_SIGNING_KEY: "b".repeat(64),
    ZAZIMO_CHAT_PUBLIC_KEY: "sb_publishable_fixture", ZAZIMO_CHAT_SUPABASE_URL: "https://chat.example.invalid",
    SUPABASE_SERVICE_ROLE_KEY: "fixture", SUPABASE_SECRET_KEY: "fixture", SUPABASE_DB_PASSWORD: "fixture",
  })) await rejectBuild({ [name]: value });
  await rejectBuild({ ZAZIMO_CHAT_RELEASE_ORIGIN: "" });
});

test("upload release rejects reader settings alongside a valid upload origin", async () => {
  const release = { ZAZIMO_CHAT_RELEASE_PROJECT: project, ZAZIMO_CHAT_RELEASE_ORIGIN: dedicated };
  const valid = join(dir, "upload");
  await buildRelease(valid, release);
  assert.ok((await readFile(join(valid, "web/Zazimo/index.html"), "utf8")).includes(disabled));
  const out = join(dir, "mixed");
  for (const value of [pages, dedicated, ""]) {
    await assert.rejects(buildRelease(out, { ...release, ZAZIMO_CHAT_READER_ORIGIN: value }));
    assert.ok(!existsSync(out));
  }
});

test("reader CLI errors omit credentials, signing settings and the public key", () => {
  const out = join(dir, "cli-rejected"), marker = "reader_redaction_fixture";
  for (const patch of [
    { ZAZIMO_CHAT_READER_ORIGIN: "https://user:" + marker + "@chat.example.invalid" },
    { ZAZIMO_CHAT_SIGNING_KEY: marker }, { SUPABASE_SERVICE_ROLE_KEY: marker },
  ]) {
    const run = spawnSync(process.execPath, [entry, out], { env: { ...env, ...patch }, encoding: "utf8" });
    assert.equal(run.status, 1);
    assert.ok([marker, key].every(value => !(run.stdout + run.stderr).includes(value)));
    assert.ok(!existsSync(out));
  }
});

test("reader refuses existing output, symlink targets and paths inside the checkout", async () => {
  const existing = join(dir, "existing"), link = join(dir, "link"), checkout = join(dir, "checkout");
  await mkdir(existing);
  await writeFile(join(existing, "keep"), "original");
  await symlink(existing, link);
  await symlink(root, checkout);
  for (const out of [existing, link, join(checkout, "forbidden-reader")])
    await assert.rejects(buildReader(out, env));
  assert.deepEqual(await readdir(existing), ["keep"]);
  assert.equal(await readFile(join(existing, "keep"), "utf8"), "original");
});
