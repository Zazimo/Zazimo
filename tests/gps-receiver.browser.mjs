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
        setView(point, zoom) { this.center = [...point]; node.dataset.zoom = String(zoom); return this; },
        remove() { t.removed++; },
        invalidateSize() {}
      };
    },
    marker(point) { return {point: [...point], addTo() { return this; }}; },
    tileLayer() { return {getTileUrl() { return "https://tile.openstreetmap.org/0/0/0.png"; }, addTo() {}}; }
  };
  t.verifyPoint = (link, zoom, expected, withMap) => {
    const matches = point => Array.isArray(point) && point.length === 2 &&
      expected.every((value, i) => Number.isFinite(point[i]) && Math.abs(point[i] - value) < 1e-8);
    const url = new URL(link.href);
    const lat = Number(url.searchParams.get("mlat")), lon = Number(url.searchParams.get("mlon"));
    // Both the pin in the query and the viewport in the fragment must move.
    if (!matches([lat, lon]) ||
        link.href !== "https://www.openstreetmap.org/?mlat=" + lat + "&mlon=" + lon + "#map=" + zoom + "/" + lat + "/" + lon) {
      throw Error("Location link did not match the authorized point and zoom");
    }
    if (withMap && (open._liveMapDiv?.dataset.zoom !== String(zoom) ||
        !matches(open._liveMap?.center) || !matches(open._liveMarker?.point))) {
      throw Error("Map center or marker did not match the authorized point");
    }
  };
  loadLocationMapAssets = async () => {};
  attachLiveLocationViewer(open, hide, body, t.grant, viewer, sender);
  await open.onclick();
}

async function chooseMap({zoom, point}) {
  const t = window.receiverTest;
  const {open, body} = t;
  const link = body.querySelector("a[href]");
  const button = body.querySelector("button");
  if (open._liveMap || !button || !link) {
    throw Error("Expected a fresh map choice for this consent revision");
  }
  t.verifyPoint(link, zoom, point, false);
  await button.onclick();
  t.readsAtOpen = t.reads;
  t.map = open._liveMapDiv;
  t.link = body.querySelector("a[href]");
  if (!t.map?.isConnected || !t.link || link.hasAttribute("href")) throw Error("Map was not authorized");
  t.verifyPoint(t.link, zoom, point, true);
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

async function refresh({phase, point}) {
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
    if (!t.map?.isConnected || !t.link ||
        body.textContent.includes(uiText("Standort veraltet"))) throw Error("Fresh point not displayed");
    t.verifyPoint(t.link, 16, point, true);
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

async function observeDowngradeOnDuplicate() {
  const t=window.receiverTest;
  const {open,body,map,link}=t;
  const duplicate=document.createElement("button"),hide=document.createElement("button"),content=document.createElement("div");
  duplicate.dataset.liveShare=t.grant;
  document.getElementById("messageThread").append(duplicate,hide,content);
  attachLiveLocationViewer(duplicate,hide,content,t.grant,"22222222-2222-4222-8222-222222222222","11111111-1111-4111-8111-111111111111");
  await duplicate.onclick();
  if(open.dataset.liveOpened||open._liveMap||open._liveMapDiv||open._liveMarker||
      map.isConnected||link.hasAttribute("href")||body.querySelector("a,button")||t.removed!==2||
      !content.textContent.includes(uiText("Warte auf GPS-Signal."))) {
    throw Error("Duplicate card did not immediately retire the old map on downgrade");
  }
  duplicate._closeLocation();
  duplicate.remove();hide.remove();content.remove();
  await open.onclick();
  if(!open.dataset.liveOpened||open._liveMap||body.querySelector("a,button")||
      body.textContent.includes(uiText("Aktualisiert"))||!body.textContent.includes(uiText("Warte auf GPS-Signal."))) {
    throw Error("Reopened primary card restored a retired fix");
  }
}

export async function checkReceiver({expected, read, age, renewFix, downgrade, update, end}, offlineTime, elapsedMs = 125000) {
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
      await page.evaluate(chooseMap, {zoom: 16, point: expected.first});
      pages.push(page);
    }
    const both = (fn, arg) => Promise.all(pages.map(page => page.evaluate(fn, arg)));
    await age();
    // The hosted run waits on the server clock. Only offline scenarios
    // advance the browser clock to the next sample.
    if (offlineTime !== undefined) await Promise.all(pages.map(page => page.clock.fastForward(elapsedMs)));
    await both(staleWithoutRefresh);
    await both(refresh, {phase: "stale"});
    await renewFix();
    await both(refresh, {phase: "fresh", point: expected.fresh});
    await downgrade();
    await both(observeDowngradeOnDuplicate);
    await update();
    await both(refresh, {phase: "grid"});
    await both(chooseMap, {zoom: 12, point: expected.cell});
    await end();
    await both(refresh, {phase: "stop"});
    await both(retryStoppedGrant);
    assert.equal(errors, 0, "Unhandled error on receiver page");
  } finally {
    await browser.close();
  }
}
