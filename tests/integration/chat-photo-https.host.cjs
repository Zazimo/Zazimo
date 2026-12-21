// Offline only. Compare the host package with the independently tested
// release, without invoking Docker, starting listeners or supplying secrets.
const { before, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, relative, resolve } = require("node:path");

const root = resolve(__dirname, "../..");
const cli = join(root, "supabase/chat-photos/build-host.mjs");
const origin = "https://chat.example.invalid";
const env = { ZAZIMO_CHAT_RELEASE_PROJECT: "yurqbwylqbzuvpgdcyvv", ZAZIMO_CHAT_RELEASE_ORIGIN: origin };
const text = (dir, name) => readFile(join(dir, name), "utf8");
let dir, host, release, buildHost, compose;

before(async () => {
  ({ buildHost } = await import("../../supabase/chat-photos/build-host.mjs"));
  const { buildRelease } = await import("../../supabase/chat-photos/build-release.mjs");
  dir = await mkdtemp(join(tmpdir(), "zazimo-host-"));
  host = join(dir, "host");
  release = join(dir, "release");
  await buildRelease(release, env);
  await buildHost(host, env);
  compose = JSON.parse(await text(host, "compose.json"));
});
after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function files(path) {
  const entries = await readdir(path, { recursive: true, withFileTypes: true });
  assert.ok(entries.every(e => e.isDirectory() || e.isFile()), "Unexpected link in output");
  return entries.filter(e => e.isFile()).map(e => relative(path, join(e.parentPath, e.name)));
}

test("proxy receives only the release web assets and nginx files, workers stay private", async () => {
  assert.deepEqual((await readdir(host)).sort(), ["compose.json", "proxy", "service"]);
  const expected = ["compose.json", "proxy/Dockerfile", "proxy/nginx.conf",
    "service/Dockerfile", "service/chat-photos/serve-container.mjs"];
  for (const name of await files(release)) {
    const target = name.startsWith("web/") ? "proxy/" + name : name;
    expected.push(target);
    assert.ok(await text(host, target) === await text(release, name), "Host changed " + target);
  }
  assert.deepEqual((await files(host)).sort(), expected.sort());
});

function checkPort(proxy, port) {
  assert.deepEqual(proxy.ports, [{
    host_ip: "${ZAZIMO_BIND_IP:-127.0.0.1}", target: 8443, published: String(port), protocol: "tcp",
  }]);
}

test("only nginx publishes a port, bound to loopback by default, and the uploader shares its network namespace", () => {
  assert.deepEqual(Object.keys(compose.services).sort(), ["proxy", "upload"]);
  const { proxy, upload } = compose.services;
  checkPort(proxy, 443);
  assert.equal(upload.network_mode, "service:proxy");
  assert.ok(!upload.ports?.length && !upload.networks);
  for (const [service, context, user] of [[proxy, "./proxy", "10001:10001"], [upload, "./service", "10002:10002"]]) {
    assert.equal(service.build.context, context);
    assert.equal(service.user, user);
    assert.equal(service.read_only, true);
    assert.deepEqual(service.cap_drop, ["ALL"]);
    assert.ok(!service.privileged && !service.cap_add?.length);
    assert.ok(service.security_opt.some(flag => /^no-new-privileges(?:[:=]true)?$/.test(flag)));
    assert.ok(Number.isInteger(service.pids_limit) && service.pids_limit > 0);
    assert.ok(/^[1-9]\d*(?:[kmgt]b?|b)?$/i.test(service.mem_limit));
  }
});

test("only the proxy sees TLS material and only the upload service sees the signing key", async () => {
  assert.deepEqual(compose.services.proxy.secrets.toSorted(), ["tls_cert", "tls_key"]);
  assert.deepEqual(compose.services.upload.secrets, ["signing_key"]);
  assert.ok(!compose.services.proxy.environment);
  assert.deepEqual(Object.keys(compose.services.upload.environment).sort(), Object.keys(env).sort());
  assert.deepEqual(Object.keys(compose.secrets).sort(), ["signing_key", "tls_cert", "tls_key"]);
  for (const [name, secret] of Object.entries(compose.secrets)) {
    assert.deepEqual(Object.keys(secret), ["file"]);
    assert.ok(secret.file.startsWith("${ZAZIMO_" + name.toUpperCase() + "_FILE:?"));
  }
  const nginx = await text(host, "proxy/nginx.conf");
  assert.ok(nginx.includes("ssl_certificate /run/secrets/tls_cert;") &&
    nginx.includes("ssl_certificate_key /run/secrets/tls_key;") && !nginx.includes("signing_key"));
  const upload = await text(host, "service/Dockerfile");
  assert.ok(upload.includes("/run/secrets/signing_key") && !upload.includes("/run/secrets/tls_"));
  assert.ok(upload.includes("--allow-net=127.0.0.1:8000," + env.ZAZIMO_CHAT_RELEASE_PROJECT + ".supabase.co:443"));
  for (const name of ["compose.json", "service/Dockerfile", "proxy/Dockerfile", "proxy/nginx.conf"]) {
    const content = (await text(host, name)).replace(/@sha256:[a-f0-9]{64}/g, "");
    assert.ok(!/-----BEGIN .*PRIVATE KEY-----|\b[0-9a-f]{64}\b|sb_secret_|sb_publishable_/i.test(content),
      "Unexpected credential in " + name);
  }
});

test("CLI keeps a custom HTTPS port consistent in the proxy, browser and service", async () => {
  const out = join(dir, "custom"), url = origin + ":9443";
  const run = spawnSync(process.execPath, [cli, out], { encoding: "utf8", env: { ...env, ZAZIMO_CHAT_RELEASE_ORIGIN: url } });
  assert.equal(run.status, 0);
  assert.ok(!(run.stdout + run.stderr).includes("sb_publishable_"));
  const { proxy, upload } = JSON.parse(await text(out, "compose.json")).services;
  checkPort(proxy, 9443);
  assert.ok(upload.environment.ZAZIMO_CHAT_RELEASE_ORIGIN === url &&
    upload.environment.ZAZIMO_CHAT_RELEASE_PROJECT === env.ZAZIMO_CHAT_RELEASE_PROJECT);
  const nginx = await text(out, "proxy/nginx.conf");
  assert.ok(nginx.includes("server_name " + new URL(url).hostname + ";"));
  assert.ok(nginx.includes('set $zazimo_authority "' + new URL(url).host + '";'));
  assert.ok((await text(out, "proxy/web/Zazimo/index.html")).includes('const eventChatPhotoGatewayOrigin="' + url + '";'));
  assert.equal(JSON.parse(await text(out, "service/chat-photos/release.json")).origin, url);
});

test("mixed settings, unexpected projects, invalid hosts and build-time secrets leave no output", async () => {
  const out = join(dir, "rejected"), marker = "synthetic_do_not_log";
  for (const patch of [
    { ZAZIMO_CHAT_RELEASE_PROJECT: undefined }, { ZAZIMO_CHAT_RELEASE_PROJECT: "abcdefghijklmnopqrst" },
    { ZAZIMO_CHAT_RELEASE_ORIGIN: "https://zazimo.github.io" }, { ZAZIMO_CHAT_RELEASE_ORIGIN: origin + "/Zazimo/" },
    { ZAZIMO_CHAT_RELEASE_ORIGIN: "http://chat.example.invalid" }, { ZAZIMO_CHAT_RELEASE_ORIGIN: origin + ":65536" },
    { ZAZIMO_ALLOW_STAGING_TESTS: "false" }, { ZAZIMO_STAGING_PROJECT_REF: "abcdefghijklmnopqrst" },
    { ZAZIMO_CHAT_STAGING_ORIGIN: origin }, { ZAZIMO_CHAT_SIGNING_KEY: "b".repeat(64) },
    { SUPABASE_SERVICE_ROLE_KEY: marker }, { SUPABASE_DB_PASSWORD: marker },
  ]) {
    await assert.rejects(buildHost(out, { ...env, ...patch }));
    assert.ok(!existsSync(out));
  }
  for (const patch of [{ ZAZIMO_CHAT_SIGNING_KEY: marker }, { ZAZIMO_CHAT_RELEASE_ORIGIN: "https://user:" + marker + "@@" }]) {
    const run = spawnSync(process.execPath, [cli, out], { encoding: "utf8", env: { ...env, ...patch } });
    assert.equal(run.status, 1);
    assert.ok([marker, "sb_publishable_"].every(item => !(run.stdout + run.stderr).includes(item)));
    assert.ok(!existsSync(out));
  }
});

test("an existing directory, a symlink and a path into the checkout cannot be overwritten", async () => {
  const existing = join(dir, "existing"), link = join(dir, "link"), checkout = join(dir, "checkout");
  await mkdir(existing);
  await writeFile(join(existing, "keep"), "original");
  await symlink(existing, link);
  await symlink(root, checkout);
  for (const out of [existing, link, join(checkout, "forbidden-host")])
    await assert.rejects(buildHost(out, env));
  assert.deepEqual(await readdir(existing), ["keep"]);
  assert.equal(await text(existing, "keep"), "original");
});
