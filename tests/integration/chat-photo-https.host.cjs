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

const stageRef = "abcdefghijklmnopqrst", stageAPI = "https://" + stageRef + ".supabase.co";
const stageOrigin = "https://chat-stage.example.invalid:9443", stageKey = "sb_publishable_fake_stage_only";
const stageEnv = {
  ZAZIMO_ALLOW_STAGING_TESTS: "true", ZAZIMO_STAGING_PROJECT_REF: stageRef,
  ZAZIMO_STAGING_URL: stageAPI, ZAZIMO_STAGING_ANON_KEY: stageKey, ZAZIMO_CHAT_STAGING_ORIGIN: stageOrigin,
};
const stageCli = join(root, "supabase/chat-photos/build-staging-host.mjs");

test("staging serves the exact web-only build and restricts the service to its test project", async () => {
  const bundle = join(dir, "stage-host"), standalone = join(dir, "stage-web");
  const { buildStaging } = await import("../../supabase/chat-photos/build-staging.mjs");
  const run = spawnSync(process.execPath, [stageCli, bundle], { encoding: "utf8", env: stageEnv });
  assert.equal(run.status, 0);
  assert.ok(!(run.stdout + run.stderr).includes(stageKey));
  await buildStaging(standalone, stageEnv);
  const web = join(bundle, "proxy/web");
  assert.deepEqual((await files(web)).sort(), (await files(standalone)).sort());
  for (const file of await files(web))
    assert.ok(await text(web, file) === await text(standalone, file), "Changed staging web file " + file);
  const config = JSON.parse(await text(bundle, "service/chat-photos/staging.json"));
  assert.deepEqual(config, { origin: stageOrigin, api: stageAPI, key: stageKey });
  const expected = (await files(host)).map(f => f.replace("release.json", "staging.json").replace("serve-release", "serve-staging"));
  expected.push("service/chat-photos/staging-project.mjs");
  assert.deepEqual((await files(bundle)).sort(), expected.sort());
  const { proxy, upload } = JSON.parse(await text(bundle, "compose.json")).services;
  checkPort(proxy, 9443);
  assert.deepEqual(proxy.secrets, ["tls_cert", "tls_key"]);
  assert.deepEqual(upload.secrets, ["signing_key"]);
  assert.equal(upload.network_mode, "service:proxy");
  assert.ok(!upload.ports && !proxy.environment);
  assert.deepEqual(upload.environment, {
    ZAZIMO_STAGING_PROJECT_REF: stageRef, ZAZIMO_CHAT_STAGING_ORIGIN: stageOrigin,
    ZAZIMO_CHAT_STAGING_KEY_SHA256: require("node:crypto").createHash("sha256").update(stageKey).digest("hex"),
  });
  const nginx = await text(bundle, "proxy/nginx.conf");
  assert.ok(nginx.includes('set $zazimo_authority "chat-stage.example.invalid:9443";'));
  const dockerfile = await text(bundle, "service/Dockerfile");
  assert.ok(dockerfile.includes('"--allow-net=127.0.0.1:8000,' + stageRef + '.supabase.co:443"'));
  assert.ok(dockerfile.includes('"--allow-env=' + Object.keys(upload.environment).join(",") + '"'));
  assert.ok(dockerfile.includes("--allow-read=chat-photos/staging.json,"));
  const launcher = await text(bundle, "service/chat-photos/serve-container.mjs");
  assert.ok(launcher.includes('"./staging.json"') && launcher.includes('"./serve-staging.mjs"'));
  const liveKey = (await text(root, "index.html")).match(/const KEY="([^"]+)";/)[1];
  for (const file of await files(bundle)) {
    const data = await text(bundle, file);
    assert.ok(!data.includes(liveKey) && !data.includes(env.ZAZIMO_CHAT_RELEASE_PROJECT + ".supabase.co"));
    if (!["proxy/web/Zazimo/index.html", "service/chat-photos/staging.json"].includes(file))
      assert.ok(!data.includes(stageKey), "Unexpected key in " + file);
    if (file !== "service/chat-photos/project.mjs")
      assert.ok(!data.includes(env.ZAZIMO_CHAT_RELEASE_PROJECT), "Unexpected production reference in " + file);
  }
});

test("staging launcher rejects mismatched configuration before opening the secret mount", async () => {
  const { buildStagingHost } = await import("../../supabase/chat-photos/build-staging-host.mjs");
  const out = join(dir, "stage-start");
  await buildStagingHost(out, stageEnv);
  const { environment } = JSON.parse(await text(out, "compose.json")).services.upload;
  const config = JSON.parse(await text(out, "service/chat-photos/staging.json"));
  const { stagingHostHandler } = await import(require("node:url").pathToFileURL(join(out, "service/chat-photos/serve-staging.mjs")));
  const liveKey = (await text(root, "index.html")).match(/const KEY="([^"]+)";/)[1];
  const get = name => name === "ZAZIMO_CHAT_SIGNING_KEY" ? "a".repeat(64) : environment[name];
  assert.equal(typeof stagingHostHandler(config, get), "function");
  for (const [patch, settings] of [
    [{ api: stageAPI + "/" }], [{ origin }], [{ key: liveKey }], [{ key: "sb_publishable_swapped" }],
    [{ key: "sb_secret_fixture" }], [{ extra: true }], [{}, { ZAZIMO_CHAT_STAGING_KEY_SHA256: undefined }],
    [{}, { ZAZIMO_CHAT_STAGING_ORIGIN: origin }], [{}, { ZAZIMO_STAGING_PROJECT_REF: "a".repeat(20) }],
    [{ api: "https://" + env.ZAZIMO_CHAT_RELEASE_PROJECT + ".supabase.co" },
     { ZAZIMO_STAGING_PROJECT_REF: env.ZAZIMO_CHAT_RELEASE_PROJECT }],
  ]) {
    let opened = false;
    assert.throws(() => stagingHostHandler({ ...config, ...patch }, name => {
      if (name === "ZAZIMO_CHAT_SIGNING_KEY") opened = true;
      return { ...environment, ...settings }[name];
    }));
    assert.equal(opened, false);
  }
});

test("staging host refuses live credentials, ambiguous settings and malformed origins without writing or logging them", async () => {
  const { buildStagingHost } = await import("../../supabase/chat-photos/build-staging-host.mjs");
  const out = join(dir, "stage-reject"), marker = "private_fixture_do_not_log";
  for (const patch of [
    env, { ZAZIMO_ALLOW_STAGING_TESTS: "false" }, { ZAZIMO_CHAT_READER_ORIGIN: origin },
    { ZAZIMO_STAGING_PROJECT_REF: env.ZAZIMO_CHAT_RELEASE_PROJECT,
      ZAZIMO_STAGING_URL: "https://" + env.ZAZIMO_CHAT_RELEASE_PROJECT + ".supabase.co" },
    { ZAZIMO_STAGING_ANON_KEY: (await text(root, "index.html")).match(/const KEY="([^"]+)";/)[1] },
    { ZAZIMO_CHAT_STAGING_ORIGIN: "https://zazimo.github.io" }, { ZAZIMO_CHAT_STAGING_ORIGIN: stageOrigin + "/" },
    { ZAZIMO_CHAT_SIGNING_KEY: marker }, { ZAZIMO_SIGNING_KEY_FILE: marker },
    { SUPABASE_DB_PASSWORD: marker }, { DATABASE_URL: marker }, { SUPABASE_SERVICE_ROLE_KEY: marker },
  ]) {
    await assert.rejects(buildStagingHost(out, { ...stageEnv, ...patch }));
    assert.ok(!existsSync(out));
  }
  for (const patch of [{ ZAZIMO_STAGING_URL: "https://test:" + marker + "@@" }, { ZAZIMO_STAGING_ANON_KEY: "sb_secret_" + marker }]) {
    const run = spawnSync(process.execPath, [stageCli, out], { encoding: "utf8", env: { ...stageEnv, ...patch } });
    assert.equal(run.status, 1);
    assert.ok(![stageKey, marker].some(s => (run.stdout + run.stderr).includes(s)));
    assert.ok(!existsSync(out));
  }
});
