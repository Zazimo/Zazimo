"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash, webcrypto } = require("node:crypto");
if (!globalThis.crypto) globalThis.crypto = webcrypto;
require("../password-policy.js");
const { check } = globalThis.ZazimoPasswords;

const sample = "  Žltý vrch ❄️ und Tal!  ";
const hash = createHash("sha1").update(sample).digest("hex").toUpperCase();
const rows = Array.from({ length: 800 }, (_, n) => n.toString(16).padStart(35, "0") + ":1");
const range = rows.join("\r\n");

test("short, overlong and common values are rejected locally", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => { throw Error("offline"); });
  await assert.rejects(check("🌷".repeat(14)), { code: "short" });
  await assert.rejects(check("🌷".repeat(19)), { code: "long" });
  await assert.rejects(check("A".repeat(73)), { code: "long" });
  for (const candidate of [" ", "123456789012345", "Password123456!", "ZaZiMo-123456789!", "aber".repeat(5), "🫠".repeat(16)]) {
    await assert.rejects(check(candidate.padEnd(15)), { code: "common" });
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("only the correct five-character prefix leaves the device, padding does not count", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    new Response(range + "\r\n" + hash.slice(5) + ":0\r\n"));
  await check(sample);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, "https://api.pwnedpasswords.com/range/" + hash.slice(0, 5));
  assert.equal(options.body, undefined);
  assert.deepEqual(options.headers, { "Add-Padding": "true" });
  assert.equal(options.credentials, "omit");
  assert.equal(options.referrerPolicy, "no-referrer");
  assert.equal(options.redirect, "error");
  assert.equal(options.cache, "no-store");
});

test("inclusive boundaries and a disclosed password", async t => {
  t.mock.method(globalThis, "fetch", async () =>
    new Response(range + "\r\n" + hash.slice(5).toLowerCase() + ":7"));
  await check("Blaue Eule 4 x!");
  await check("🌷".repeat(17) + "abcd");
  await assert.rejects(check(sample), { code: "breached" });
});

test("fail closed on API errors, incomplete or malformed ranges, and outages", async t => {
  const replies = [
    new Response(range, { status: 429 }),
    new Response(range, { status: 206 }),
    new Response(range, { headers: { "Content-Type": "text/html" } }),
    new Response(""), new Response(rows[0]), new Response(range + "\nmalformed"),
    new Response(range.replaceAll(":1", ":0"))
  ];
  t.mock.method(globalThis, "fetch", async () => {
    if (!replies.length) throw Error(sample);
    return replies.shift();
  });
  do { await assert.rejects(check(sample), { code: "unavailable" }); } while (replies.length);
  await assert.rejects(check(sample), { code: "unavailable", message: "Password check failed" });
});

test("aborts stalled requests", async t => {
  t.mock.method(globalThis, "setTimeout", fn => { queueMicrotask(fn); });
  t.mock.method(globalThis, "fetch", async (_, { signal }) => {
    signal.throwIfAborted();
    return new Response(range);
  });
  await assert.rejects(check(sample), { code: "unavailable" });
});
