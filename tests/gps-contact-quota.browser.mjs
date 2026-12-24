// Run with the Playwright installation used by browser-smoke. Real page and
// session refresh logic, synthetic HTTP, no external requests or locations.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {chromium} from "playwright";

function installMocks() {
  const state = window.quotaTest = {
    member: "11111111-1111-4111-8111-111111111111",
    newPeer: "22222222-2222-4222-8222-222222222222",
    oldPeer: "33333333-3333-4333-8333-333333333333",
    calls: [], samples: 0, grant: null
  };
  state.account = token => ({
    user: {id: state.member, email: "member@example.invalid"},
    access_token: token, refresh_token: token + "-refresh", expires_at: 4102444800
  });
  window.confirm = () => true;
  Object.defineProperty(navigator, "permissions", {value: {
    query: async () => Object.assign(new EventTarget(), {state: "granted"})
  }});
  Object.defineProperty(navigator, "geolocation", {value: {
    watchPosition() { state.samples++; return 0; },
    getCurrentPosition() { state.samples++; },
    clearWatch() {}
  }});
  window.fetch = async (url, options = {}) => {
    const path = new URL(url, location.href).pathname.split("/").pop();
    const data = options.body && JSON.parse(options.body);
    if (options.method === "POST") state.calls.push({path, data, auth: options.headers.Authorization});
    if (path === "my_daily_quotas") {
      if (state.deferQuota) {
        state.deferQuota = false;
        await new Promise(resolve => { state.resumeQuota = resolve; });
      }
      return Response.json({premium: false, contacts_used: 5, likes_used: 0});
    }
    if (path === "start_live_location") {
      state.grant = crypto.randomUUID();
      return Response.json(state.grant);
    }
    if (path === "set_live_location_precision") return Response.json(true);
    if (path === "direct_messages" && options.method === "POST") {
      if (data.recipient_id === state.oldPeer) return new Response(null, {status: 201});
      // Force quota refresh and grant cleanup to share a single token renewal.
      session.expires_at = 1;
      return Response.json({code: "P0001", message: "Free: daily new contact limit reached"}, {status: 400});
    }
    if (path === "token") return Response.json(state.account("renewed"));
    if (path === "stop_live_location") {
      if (state.rejectStop) return Response.json({message: "Temporary outage"}, {status: 503});
      if (data.share !== state.grant) return Response.json(null);
      state.grant = null;
      return Response.json(true);
    }
    return Response.json([], {headers: {"Content-Range": "*/0"}});
  };
}

async function exercise(precise) {
  const state = window.quotaTest;
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const calls = path => state.calls.filter(call => call.path === path);
  const recipient = document.getElementById("messageRecipient");
  await setSession(state.account("initial"));
  await refreshDailyQuotas();
  const counter = document.getElementById("contactQuota");
  check(counter.textContent.includes("0 z 5"), "Expected the Free contact limit before sharing");
  state.calls.length = 0;
  state.rejectStop = precise;
  recipient.replaceChildren(new Option("New", state.newPeer), new Option("Existing", state.oldPeer));
  if (precise) document.getElementById("liveLocationPrecise").click();
  await liveStart.onclick();
  const invite = calls("direct_messages")[0];
  check(calls("start_live_location").length === 1 && calls("direct_messages").length === 1 &&
    invite.data.sender_id === state.member && invite.data.recipient_id === state.newPeer &&
    invite.auth === "Bearer initial", "Expected one invitation from the original account");
  check(calls("set_live_location_precision").length === Number(precise), "Unexpected precision consent");
  const stop = calls("stop_live_location")[0];
  check(calls("stop_live_location").length === 1 && invite.data.body.endsWith(stop.data.share),
    "Quota refusal must revoke exactly the share in the invitation");
  check(calls("token").length === 1 && stop.auth === "Bearer renewed" &&
    calls("my_daily_quotas").length === 1 && calls("my_daily_quotas")[0].auth === "Bearer renewed",
    "Stop and quota refresh must use the renewed session");
  if (state.rejectStop) {
    check(state.grant && liveShare?.stopRequested && liveStart.disabled && !liveStop.disabled &&
      liveStatus.textContent === liveStopText(2), "Unconfirmed stop must take priority over quota notice");
    state.rejectStop = false;
    await liveStop.onclick();
    check(calls("stop_live_location").length === 2 && calls("direct_messages").length === 1,
      "Stop retry must not replay the invitation");
  } else {
    check(liveStatus.textContent.includes("5 nových ľudí"), "Missing localized quota rejection");
  }
  check(!state.grant && !liveShare && !liveStart.disabled && liveStop.disabled &&
    !document.getElementById("liveLocationPrecise").checked, "Grant or consent survived cleanup");
  check(state.samples === 0 && !state.calls.some(call => call.path.startsWith("update_live_location")),
    "Rejected invitation must never acquire or transmit a location");

  // The quota applies to new contacts. An existing chat still works at 5/5.
  recipient.value = state.oldPeer;
  state.deferQuota = true;
  await liveStart.onclick();
  check(liveShare?.precision === "approximate" && state.samples === 1 &&
    calls("direct_messages").at(-1).data.recipient_id === state.oldPeer,
    "Existing contact was blocked or reused old precision consent");
  check(document.getElementById("quotaRefresh").disabled && counter.textContent === "",
    "Asynchronous quota refresh must not display a stale count");
}

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const browser = await chromium.launch();
try {
  for (const width of [390, 1280]) {
    const page = await browser.newPage({viewport: {width, height: 844}, serviceWorkers: "block"});
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const url = "https://zazimo.invalid/";
    await page.route("**/*", route => route.request().url() === url
      ? route.fulfill({contentType: "text/html", body: html}) : route.abort());
    await page.addInitScript(installMocks);
    await page.goto(url);
    await page.locator("#languageSelect").selectOption("sk");
    await page.evaluate(exercise, width === 390);
    // The GPS invitation does not wait for the informational quota read.
    // Wait for that independent request instead of assuming same-tick completion.
    await page.waitForFunction(() => typeof quotaTest.resumeQuota === "function");
    await page.evaluate(() => quotaTest.resumeQuota());
    await page.locator("#contactQuota").filter({hasText: /0 z 5/}).waitFor({state: "attached"});
    await page.evaluate(async () => {
      if (liveShare?.precision !== "approximate" || quotaTest.samples !== 1)
        throw Error("Quota refresh changed the active grant or restarted GPS");
      await liveStop.onclick();
      if (quotaTest.grant || liveShare) throw Error("Existing chat grant was not released");
    });
    assert.deepEqual(errors, []);
    await page.close();
    console.log("PASS: GPS invitation at contact limit, token renewal, revocation and existing chat", width);
  }
} finally {
  await browser.close();
}
