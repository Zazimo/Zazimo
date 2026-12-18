// Check the complete, submitted password on sign-up and reset only.
// Configure equivalent Supabase Auth rules for direct API clients.
(() => {
  "use strict";

  function failure(code) {
    return Object.assign(new Error("Password check failed"), { code });
  }

  function common(password) {
    // Folding is for the local comparison only. Never change the submitted value.
    const folded = password.normalize("NFKC").toLowerCase().replace(/\s/gu, "");
    if (!folded || /^(.{1,12})\1+$/u.test(folded)) return true;
    const plain = folded.replace(/@/g, "a").replace(/\$/g, "s").replace(/([a-z])0(?=[a-z])/g, "$1o")
      .replace(/[^\p{L}]/gu, "");
    if (/^(?:zazimo|password|passwort|heslo|qwerty|qwertz|azerty|asdfgh|admin|administrator|letmein|welcome|changeme|iloveyou|correcthorsebatterystaple)+$/.test(plain)) return true;
    const compact = folded.replace(/[^a-z0-9]/g, "");
    return compact.length >= 10 && [
      "0123456789", "9876543210", "abcdefghijklmnopqrstuvwxyz",
      "qwertyuiopasdfghjklzxcvbnm", "qwertzuiopasdfghjklyxcvbnm"
    ].some(sequence => sequence.repeat(9).includes(compact));
  }

  // https://haveibeenpwned.com/API/v3#PwnedPasswords
  async function breached(bytes, signal) {
    // SHA-1 is the range API's lookup key, never a stored password verifier.
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", bytes));
    const hash = Array.from(digest, b => b.toString(16).padStart(2, "0")).join("").toUpperCase();
    const response = await fetch("https://api.pwnedpasswords.com/range/" + hash.slice(0, 5), {
      headers: { "Add-Padding": "true" },
      credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", cache: "no-store", signal
    });
    if (response.status !== 200 || !/^text\/plain\b/i.test(response.headers.get("Content-Type") || "")) {
      throw failure("unavailable");
    }
    const body = await response.text();
    if (body.length > 262144) throw failure("unavailable");
    const rows = body.trimEnd().split(/\r?\n/);
    // Padded ranges contain at least 800 records. Never accept a short/error response.
    if (rows.length < 800) throw failure("unavailable");
    const suffix = hash.slice(5);
    let hasData = false;
    for (const row of rows) {
      const match = /^([a-f0-9]{35}):(\d{1,12})$/i.exec(row);
      if (!match) throw failure("unavailable");
      if (Number(match[2]) === 0) continue; // Padding, even if the suffix matches.
      hasData = true;
      if (match[1].toUpperCase() === suffix) return true;
    }
    if (!hasData) throw failure("unavailable");
    return false;
  }

  async function check(password) {
    if (typeof password !== "string") throw failure("short");
    if (password.length > 72) throw failure("long");
    if (Array.from(password).length < 15) throw failure("short");
    const bytes = new TextEncoder().encode(password);
    if (bytes.length > 72) throw failure("long");
    if (common(password)) throw failure("common");
    let timer, found;
    try {
      const controller = new AbortController();
      timer = setTimeout(() => controller.abort(), 6000);
      found = await breached(bytes, controller.signal);
    } catch {
      throw failure("unavailable");
    } finally {
      clearTimeout(timer);
    }
    if (found) throw failure("breached");
  }

  globalThis.ZazimoPasswords = Object.freeze({ check });
})();
