// The same receiver runs against an in-memory model in CI or one authorized
// staging grant in a separate manual run. Only read() crosses into the page.
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {chromium} from "playwright";

function isolateReceiver() {
  const grant = "12345678-1234-4234-8234-123456789abc";
  window.receiverTest = {grant, reads: 0, removed: 0};
  window.fetch = async (url, options = {}) => {
    const path = new URL(url, location.href).pathname;
    if (path === "/rest/v1/rpc/read_live_location_v2") {
      if (options.method !== "POST" || JSON.parse(options.body).share !== grant ||
          options.headers?.Authorization !== "Bearer receiver-placeholder") throw Error("Unexpected read");
      window.receiverTest.reads++;
      return Response.json(await window.readReceiverFix());
    }
    return Response.json([], {headers: {"Content-Range": "*/0"}});
  };
}

async function openViewer() {
  const t = window.receiverTest;
  const byId = id => document.getElementById(id);
  const viewer = "22222222-2222-4222-8222-222222222222";
  const sender = "11111111-1111-4111-8111-111111111111";
  // No hosted token, message or user record enters the browser.
  session = {user: {id: viewer}, access_token: "receiver-placeholder"};
  byId("messageRecipient").replaceChildren(new Option("Sender", sender));
  byId("messagesPanel").classList.remove("hidden");
  lastRenderedConversation = viewer + ":" + sender;
  const open = t.open = document.createElement("button");
  const hide = document.createElement("button");
  const body = t.body = document.createElement("div");
  open.dataset.liveShare = t.grant;
  byId("messageThread").replaceChildren(open, hide, body);
  window.L = {
    map(node) {
      return {
        setView(point, zoom) { node.dataset.zoom = String(zoom); return this; },
        remove() { t.removed++; },
        invalidateSize() {}
      };
    },
    marker(point) { return {point, addTo() { return this; }}; },
    tileLayer() { return {addTo() {}}; }
  };
  loadLocationMapAssets = async () => {};
  attachLiveLocationViewer(open, hide, body, t.grant, viewer, sender);
  await open.onclick();
}

async function chooseMap(zoom) {
  const t = window.receiverTest;
  const {open, body} = t;
  const link = body.querySelector("a[href]");
  const button = body.querySelector("button");
  if (open._liveMap || !button || !link?.hash.startsWith("#map=" + zoom + "/")) {
    throw Error("Expected a fresh map choice for this consent revision");
  }
  await button.onclick();
  t.readsAtOpen = t.reads;
  t.map = open._liveMapDiv;
  t.link = body.querySelector("a[href]");
  if (!t.map?.isConnected || !t.link || t.map.dataset.zoom !== String(zoom) ||
      !open._liveMap || !open._liveMarker || link.hasAttribute("href")) throw Error("Map was not authorized");
  const {searchParams} = new URL(t.link.href);
  const [lat, lon] = open._liveMarker.point;
  if (String(lat) !== searchParams.get("mlat") || String(lon) !== searchParams.get("mlon")) {
    throw Error("Link and marker disagree");
  }
  if (zoom === 16 ? lat !== 12.345 || lon !== 67.89 : lat === 12.345 || lon === 67.89) {
    throw Error("Marker has wrong precision");
  }
}

// A refresh itself removes the map. Check the stale timer before triggering
// any new read, including the detached link retained by a previous render.
function staleWithoutRefresh() {
  const {open, body, map, link, reads, readsAtOpen, removed} = window.receiverTest;
  if (reads !== readsAtOpen || removed !== 1 || open.disabled || !open.dataset.liveOpened ||
      open._liveMap || open._liveMarker || open._liveMapDiv || map.isConnected ||
      link.hasAttribute("href") || body.querySelector("a,button") ||
      !body.textContent.includes(uiText("Standort veraltet")) ||
      !body.textContent.includes(uiText("Aktualisiert"))) {
    throw Error("Stale location was not retired locally before polling");
  }
}

async function retryStoppedGrant() {
  const t = window.receiverTest;
  const {open, body, reads, link, map} = t;
  if (open.disabled) throw Error("Stopped invitation cannot be checked for reopening");
  await open.onclick();
  if (t.reads !== reads || open.dataset.liveOpened || open._liveMap || open._liveMarker ||
      open._liveMapDiv || map.isConnected || link.hasAttribute("href") || body.querySelector("a,button") ||
      body.textContent !== uiText("Freigabe abgelaufen oder beendet.")) {
    throw Error("Reopening a stopped grant repeated the lookup or restored coordinates");
  }
}

async function refresh(phase) {
  const t = window.receiverTest;
  const {open, body, link, map, reads} = t;
  // Use the same function as the 15-second open-chat poll. Assert removal
  // synchronously, before any response from the browser binding can arrive.
  refreshOpenedLocations();
  if (!open.disabled || open._liveMap || open._liveMapDiv || open._liveMarker ||
      map?.isConnected || link?.hasAttribute("href") || body.querySelector("a[href]")) {
    throw Error("Location or navigation survived the start of a recheck");
  }
  for (let n = 0; open.disabled && n < 800; n++) await new Promise(resolve => setTimeout(resolve, 20));
  if (open.disabled || t.reads !== reads + 1 || link?.hasAttribute("href")) throw Error("Refresh failed");
  if (phase === "fresh") {
    t.map = open._liveMapDiv;
    t.link = body.querySelector("a[href]");
    if (!t.map?.isConnected || !t.link?.hash.startsWith("#map=16/") || !open._liveMarker ||
        body.textContent.includes(uiText("Standort veraltet"))) throw Error("Fresh point not displayed");
    return;
  }
  if (open._liveMap || open._liveMarker ||
      t.removed !== ({stale: 1, empty: 2, grid: 2, stop: 3})[phase]) throw Error("Map survived consent change");
  if (phase === "stale" && (!open.dataset.liveOpened || body.querySelector("a,button") ||
      !body.textContent.includes(uiText("Standort veraltet")) ||
      !body.textContent.includes(uiText("Aktualisiert")))) throw Error("Missing stale timestamp");
  if (phase === "empty" && (!open.dataset.liveOpened || body.querySelector("a,button") ||
      body.textContent.includes(uiText("Aktualisiert")) || body.textContent.includes(uiText("Standort veraltet")) ||
      !body.textContent.includes(uiText("Warte auf GPS-Signal.")))) throw Error("Previous fix visible after downgrade");
  if (phase === "stop" && (open.dataset.liveOpened || body.querySelector("a,button") ||
      body.textContent !== uiText("Freigabe abgelaufen oder beendet."))) throw Error("Stopped map not retired");
}

export async function checkReceiver({read, age, renewFix, downgrade, update, end}, offlineTime) {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const url = "https://zazimo.invalid/";
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("ZAZIMO_")));
  const browser = await chromium.launch({env});
  try {
    const pages = [];
    let errors = 0;
    for (const width of [390, 1280]) {
      const page = await browser.newPage({viewport: {width, height: 844}, serviceWorkers: "block"});
      if (offlineTime !== undefined) await page.clock.install({time: new Date(offlineTime)});
      page.on("pageerror", () => { errors++; });
      await page.route("**/*", route => route.request().url() === url
        ? route.fulfill({contentType: "text/html", body: html}) : route.abort());
      await page.exposeFunction("readReceiverFix", () => read());
      await page.addInitScript(isolateReceiver);
      await page.goto(url);
      await page.locator("#languageSelect").selectOption(width === 390 ? "sk" : "de");
      await page.evaluate(openViewer);
      await page.evaluate(chooseMap, 16);
      pages.push(page);
    }
    const both = (fn, arg) => Promise.all(pages.map(page => page.evaluate(fn, arg)));
    await age();
    // The hosted run waits on the server clock. Only the in-memory scenario
    // advances Playwright time alongside its synthetic timestamps.
    if (offlineTime !== undefined) await Promise.all(pages.map(page => page.clock.fastForward(125000)));
    await both(staleWithoutRefresh);
    await both(refresh, "stale");
    await renewFix();
    await both(refresh, "fresh");
    await downgrade();
    await both(refresh, "empty");
    await update();
    await both(refresh, "grid");
    await both(chooseMap, 12);
    await end();
    await both(refresh, "stop");
    await both(retryStoppedGrant);
    assert.equal(errors, 0, "Unhandled error on receiver page");
  } finally {
    await browser.close();
  }
}
