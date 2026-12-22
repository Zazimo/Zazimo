// Exercise the complete profile form with two synthetic owners. Every browser
// request is fulfilled in memory or aborted, including authenticated avatar reads.
const { before, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { chromium } = require("playwright");

const site = "https://profile-visibility.example.invalid";
const ref = "abcdefghijklmnopqrst", api = "https://" + ref + ".supabase.co";
const read = "/rest/v1/rpc/my_profile_details", save = "/rest/v1/rpc/save_profile_details";
const download = "/storage/v1/object/authenticated/avatars/";
const fields = ["display_name", "city", "bio", "interests", "avatar_path"];
let browser, assets, jpeg;
before(async () => {
  const { stagingWeb } = await import("../../supabase/chat-photos/build-staging.mjs");
  const { fixtures } = await import("../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs");
  jpeg = Buffer.from(fixtures.jpeg[1], "base64");
  ({ assets } = await stagingWeb({
    ZAZIMO_ALLOW_STAGING_TESTS: "true", ZAZIMO_STAGING_PROJECT_REF: ref, ZAZIMO_STAGING_URL: api,
    ZAZIMO_STAGING_ANON_KEY: "sb_publishable_fake_stage_only", ZAZIMO_CHAT_STAGING_ORIGIN: site,
  }));
  browser = await chromium.launch();
});
after(async () => browser?.close());

function account(name, hidden = []) {
  const id = randomUUID();
  return { id, display_name: name, city: name + " City", bio: "Výlet " + name,
    interests: ["Hiking", name], avatar_path: id + "/avatar-" + Date.now() + ".jpg",
    created_at: new Date().toISOString(), hidden_fields: hidden, revision: 0 };
}
const sessionFor = row => ({ user: { id: row.id }, access_token: "offline-" + row.id });
const tick = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function setup(t) {
  const a = account("Alex"), b = account("Sam", ["city", "avatar_path"]);
  const state = { reads: [], writes: [], downloads: [], errors: [] };
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "sk-SK", serviceWorkers: "block",
  });
  page.setDefaultTimeout(7500);
  page.on("pageerror", e => state.errors.push(e.message));
  t.after(async () => { await page.close(); assert.deepEqual(state.errors, []); });
  await page.context().route("**/*", route => {
    const req = route.request(), method = req.method(), url = new URL(req.url()), path = url.pathname;
    if (url.origin === site && method === "GET") {
      const file = path === "/Zazimo/" ? "Zazimo/index.html" : path.slice(1);
      if (!assets.has(file)) return route.abort();
      const contentType = file.endsWith(".html") ? "text/html" :
        /\.m?js$/.test(file) ? "text/javascript" : file.endsWith(".svg") ? "image/svg+xml" : "application/json";
      return route.fulfill({ contentType, body: assets.get(file) });
    }
    if (url.origin !== api) return route.abort();
    const headers = { "access-control-allow-origin": site, "access-control-allow-methods": "GET, POST",
      "access-control-allow-headers": "apikey, authorization, content-type, prefer" };
    const reply = (json, status = 200) => route.fulfill({ json, status, headers });
    if (method === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (path === "/rest/v1/profiles" && method !== "GET") {
      state.errors.push("Unexpected legacy profile write");
      return reply({ message: "Denied" }, 403);
    }
    const row = [a, b].find(actor => req.headers().authorization === "Bearer " + sessionFor(actor).access_token);
    if (!row) return route.abort();
    if (path === "/rest/v1/profiles" && method === "GET" && url.searchParams.get("id") === "eq." + b.id) {
      state.publicReads = (state.publicReads || 0) + 1;
      return reply(state.blocked ? [] : [{id:b.id,display_name:"ZAZIMO abcd1234",city:null,bio:null,interests:[],avatar_path:null}]);
    }
    if (path === read) {
      if (method !== "GET") state.errors.push("Expected a GET for profile details");
      state.reads.push(row.id);
      if (state.unavailable) return reply({ message: "Unavailable" }, 503);
      return reply(row);
    }
    if (path === save) {
      if (method !== "POST") state.errors.push("Expected a POST to save profile details");
      const body = req.postDataJSON();
      state.writes.push({ owner: row.id, body });
      if (body.p_revision !== row.revision) return reply({ code: "P0001", message: "profile_changed" }, 400);
      Object.assign(row, { display_name: body.p_display_name, city: body.p_city, bio: body.p_bio,
        interests: body.p_interests, hidden_fields: body.p_hidden_fields, revision: row.revision + 1 });
      return reply(row);
    }
    if (method === "GET" && path.startsWith(download) && !url.search) {
      const name = path.slice(download.length);
      const own = name === row.avatar_path;
      if (!own && !(row === a && name === b.avatar_path && state.peerPhotoVisible))
        return reply({ message: "Denied" }, 403);
      state.downloads.push({ viewer: row.id, name });
      return route.fulfill({ headers, contentType: "image/jpeg", body: jpeg });
    }
    // Public profile reads deliberately provide none of the owner's private fields.
    if (path.startsWith("/rest/v1/") && ["GET", "POST"].includes(method)) return reply([]);
    return route.abort();
  });
  await page.goto(site + "/Zazimo/");
  await page.locator("#languageSelect").selectOption("sk");
  const form = page.locator("#profileForm"), submit = form.locator('button[type="submit"]');
  const controls = form.locator('#profileVisibility input[type="checkbox"]');
  const field = name => controls.and(page.locator('[value="' + name + '"]'));
  const login = row => page.evaluate(s => setSession(s), row ? sessionFor(row) : null);

  async function check(row) {
    await form.locator('button[type="submit"]:enabled').waitFor();
    assert.equal(await controls.count(), fields.length);
    for (const name of fields) assert.equal(await field(name).isChecked(), !row.hidden_fields.includes(name), name);
    assert.equal(await form.locator("#displayName").inputValue(), row.display_name);
    assert.equal(await form.locator("#city").inputValue(), row.city);
    assert.equal(await form.locator("#bio").inputValue(), row.bio);
    assert.deepEqual((await form.locator("#interests").inputValue()).split(",").map(s => s.trim()), row.interests);
    await page.waitForFunction(() => {
      const img = document.getElementById("myAvatar");
      return img.src.startsWith("blob:") && img.complete && img.naturalWidth === 3;
    });
    assert.ok(state.downloads.some(d => d.viewer === row.id && d.name === row.avatar_path));
  }
  async function persist(row, hidden, expectedStatus = 200) {
    const count = state.writes.length;
    const response = page.waitForResponse(r => r.url() === api + save && r.request().method() === "POST");
    await submit.tap();
    const result = await response;
    assert.equal(result.status(), expectedStatus);
    await result.finished();
    await tick(page);
    assert.equal(state.writes.length, count + 1);
    const { owner, body } = state.writes[count];
    assert.equal(owner, row.id);
    assert.deepEqual({ ...body, p_hidden_fields: [...body.p_hidden_fields].sort() }, {
      p_display_name: row.display_name, p_city: row.city, p_bio: row.bio, p_interests: row.interests,
      p_hidden_fields: [...hidden].sort(), p_revision: row.revision,
    });
    if (expectedStatus === 200) {
      row.hidden_fields = [...hidden];
      row.revision++;
      await check(row);
    }
  }
  return { a, b, state, page, form, submit, field, login, check, persist };
}

test("all five fields can be hidden independently and stay editable by their owner", async t => {
  const { a, login, check, field, persist } = await setup(t);
  const original = structuredClone(a);
  await login(a);
  await check(original);
  for (const name of fields) {
    await field(name).uncheck();
    await persist(original, [...original.hidden_fields, name]);
  }
  await login(null);
  await login(a);
  await check(original);
  await field("city").check();
  await persist(original, fields.filter(name => name !== "city"));
});

test("private interest selections and search stay with their owner, and logout retires open profiles", async t => {
  const { a, b, state, page, login, check, field, persist } = await setup(t);
  const picker = page.locator("#interestPicker"), catalog = picker.locator("#interestCatalog");
  const search = catalog.locator('input[type="search"]');
  const choice = catalog.getByRole("checkbox", { name: "Ferraty", exact: true });
  const original = structuredClone(a);
  await login(a);
  await check(original);
  await field("interests").uncheck();
  await picker.locator(":scope > summary").tap();
  await search.fill("Ferraty");
  await choice.check();
  original.interests.push("Klettersteig"); // Stored key for the Slovak catalog label.
  await persist(original, ["interests"]);
  assert.equal(await search.inputValue(), "Ferraty");
  assert.ok(await choice.isChecked());
  const stale = await choice.elementHandle();

  await login(b);
  await check(b);
  assert.equal(await picker.evaluate(el => el.open), false);
  assert.equal(await catalog.evaluate(el => el.childNodes.length), 0);
  await picker.locator(":scope > summary").tap();
  assert.equal(await search.inputValue(), "");
  // Dispatch a queued change from the detached first owner's checkbox while
  // the new owner's picker is open, so a plain "picker.open" guard is insufficient.
  await stale.evaluate(el => {
    el.checked = true;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await stale.dispose();
  await check(b);
  await search.fill("Ferraty");
  assert.equal(await choice.isChecked(), false);
  assert.deepEqual(state.writes.map(w => w.owner), [a.id]);

  const projection = { id: a.id, display_name: a.display_name, interests: [], avatar_path: null };
  const open = () => page.evaluate(p => openMemberProfile(p, true), projection);
  const dialog = page.locator("dialog[data-member-profile-dialog]");
  await open();
  assert.equal(await dialog.locator("h2").innerText(), a.display_name);
  await login(null);
  assert.equal(await dialog.count(), 0);
  await open(); // A stale member action must not open even a cached projection for a guest.
  assert.equal(await dialog.count(), 0);
  assert.ok(await page.locator("#profilePanel").isHidden());
  assert.equal(await catalog.evaluate(el => el.childNodes.length), 0);
});

test("failed owner read blocks even an explicit form submission without a legacy write", async t => {
  const { a, state, page, form, login } = await setup(t);
  state.unavailable = true;
  await login(a);
  assert.ok(state.reads.includes(a.id));
  await form.evaluate(node => node.requestSubmit());
  await tick(page);
  assert.deepEqual(state.writes, []);
});

test("a stale edit does not retry or overwrite a newer privacy choice", async t => {
  const { a, state, login, check, field, persist } = await setup(t);
  const original = structuredClone(a);
  await login(a);
  await check(original);
  await field("city").uncheck();
  a.hidden_fields = ["bio"];
  a.revision++;
  await persist(original, ["city"], 400);
  assert.deepEqual(a.hidden_fields, ["bio"]);
  assert.equal(state.writes.length, 1);
});

for (const operation of ["load", "save"]) {
  test("late " + operation + " response cannot change another owner's fields or save revision", async t => {
    const { a, b, state, page, field, submit, check, login, persist } = await setup(t);
    const expected = structuredClone(b);
    if (operation === "save") { await login(a); await check(a); await field("bio").uncheck(); }
    // Hold a complete response in memory so even cancellation cannot prevent
    // this old account's callback from running after the new login.
    await page.evaluate(target => {
      const original = window.fetch;
      window.fetch = async (...args) => {
        const response = await original(...args);
        if (response.url !== target) return response;
        window.fetch = original;
        const snapshot = await response.json();
        await new Promise(resolve => { window.releaseProfile = resolve; });
        return Response.json(snapshot);
      };
    }, api + (operation === "save" ? save : read));
    if (operation === "save") await submit.tap();
    else await page.evaluate(s => { window.firstLogin = setSession(s); }, sessionFor(a));
    await page.waitForFunction(() => typeof window.releaseProfile === "function");
    await login(b);
    await check(expected);
    const status = await page.locator("#profileStatus").innerText();
    await page.evaluate(async () => { window.releaseProfile(); await window.firstLogin; });
    await tick(page);
    await check(expected);
    assert.equal(await page.locator("#profileStatus").innerText(), status);
    assert.deepEqual(state.writes.map(w => w.owner), operation === "save" ? [a.id] : []);
    await field("interests").uncheck();
    await persist(expected, ["city", "avatar_path", "interests"]);
  });
}

test("a stale member card cannot fill in fields, initials or a photo after they become hidden", async t => {
  const { a, b, state, page, login } = await setup(t);
  await login(a);
  const old = { ...b, display_name:"SecretName", city:"SecretCity", bio:"SecretBio", interests:["SecretHobby"] };
  const open = () => page.evaluate(async p => {publicProfiles=[p];await openMemberProfile(p);}, old);
  const dialog = page.locator("dialog[data-member-profile-dialog][open]");
  await open();
  assert.equal(await dialog.locator("h2").innerText(), "ZAZIMO abcd1234");
  assert.doesNotMatch(await dialog.innerText(), /Secret/);
  assert.equal(await dialog.locator("img").count(),0);
  assert.equal(await dialog.locator(".presence-fallback").innerText(),"Z");
  await dialog.evaluate(d=>d.close());
  state.blocked=true;
  await open();
  assert.equal(state.publicReads,2);
  assert.equal(await dialog.locator("h2").innerText(), "Profil nie je dostupný.");
  assert.equal(await dialog.locator("[data-presence-user]").count(),0);
  assert.doesNotMatch(await dialog.innerText(), /Secret|abcd1234/);
});

test("late visitors stay with their owner and switching back cannot restore an older sharing preference", async t => {
  const { a, b, page, login } = await setup(t);
  const visitors = page.locator("#visitorsList"), share = page.locator("#shareVisits");
  await page.evaluate(() => {
    const original = api;
    window.visitPreferenceReads = 0;
    let lists = 0;
    api = async (path, ...args) => {
      if (path.startsWith("/rest/v1/visit_preferences?")) {
        if (++window.visitPreferenceReads === 1) {
          await new Promise(resolve => { window.releaseOldPreference = resolve; });
          return [{ share_visits: true }];
        }
        return [{ share_visits: false }];
      }
      if (path === "/rest/v1/rpc/my_profile_visit_count") return ++lists === 1 ? 34 : 17;
      if (path.startsWith("/rest/v1/premium_entitlements?"))
        return [{ valid_until: new Date(Date.now() + 86400000).toISOString() }];
      if (path.startsWith("/rest/v1/profile_visits?")) {
        if (lists !== 1) return [];
        await new Promise(resolve => { window.releaseOldVisitors = resolve; });
        return [{ viewer_id: crypto.randomUUID(), visited_at: "2025-02-01T10:00:00Z" }];
      }
      return original(path, ...args);
    };
  });

  await login(a);
  await page.locator("#visitorsOpen").tap();
  await page.waitForFunction(() => window.releaseOldVisitors && window.releaseOldPreference);
  await login(b);
  assert.equal(await visitors.textContent(), "");
  await page.locator("#visitorsOpen").tap();
  await visitors.locator("p").waitFor();
  const current = await visitors.textContent();
  assert.match(current, /17/);
  await page.evaluate(() => window.releaseOldVisitors());
  await tick(page);
  assert.equal(await visitors.textContent(), current);

  // The user ID matches again, but the latest login has already read an opt-out.
  await login(a);
  assert.equal(await page.evaluate(() => window.visitPreferenceReads), 3);
  assert.equal(await share.isChecked(), false);
  await page.evaluate(() => window.releaseOldPreference());
  await tick(page);
  assert.equal(await share.isChecked(), false);
});

test("an unchanged private thread refreshes hidden names and pictures without clearing the draft", async t => {
  const { a, b, page, login, state } = await setup(t);
  await login(a);
  state.peerPhotoVisible = true;
  await page.evaluate(async ({viewer,peer,path})=>{
    const original=api, stamp=new Date().toISOString();
    const before={id:peer,display_name:"FormerName",avatar_path:path};
    const message={id:crypto.randomUUID(),sender_id:peer,recipient_id:viewer,
      body:"Chat content",created_at:stamp,read_at:stamp};
    publicProfiles=[before];
    window.currentAuthor=before;
    window.lookups=[];
    api=async (url,options,...args)=>{
      if(url.startsWith("/rest/v1/direct_messages?"))return [message];
      if(url.startsWith("/rest/v1/profiles?")){
        window.lookups.push([url,options.cache]);
        const response=window.currentAuthor;
        if(window.holdAuthor)await new Promise(resolve=>{window.releaseAuthor=resolve;});
        return response?[response]:[];
      }
      return original(url,options,...args);
    };
    document.getElementById("messagesPanel").classList.remove("hidden");
    document.getElementById("messageRecipient").replaceChildren(new Option(before.display_name,peer));
    await loadMessages();
  },{viewer:a.id,peer:b.id,path:b.avatar_path});
  const identity=page.locator("#messageThread .chat-identity"),draft=page.locator("#messageBody");
  await identity.locator('img[src^="blob:"]').waitFor();
  assert.ok(state.downloads.some(d => d.viewer === a.id && d.name === b.avatar_path));
  state.peerPhotoVisible = false;
  assert.match(await identity.textContent(),/FormerName/);
  const card=await page.locator("#messageThread [data-chat-id]").elementHandle();
  await draft.fill("Keep this draft");
  await page.evaluate(async id=>{
    window.holdAuthor=true;
    await loadMessages();
    window.holdAuthor=false;
    window.currentAuthor={id,display_name:"ZAZIMO abcd1234",avatar_path:null};
    await loadMessages();
  },b.id);
  await page.waitForFunction(()=>!!window.releaseAuthor);
  await page.evaluate(()=>window.releaseAuthor());
  await tick(page);
  assert.equal(await identity.locator("img").count(),0);
  assert.equal(await identity.locator(".presence-fallback").textContent(),"Z");
  assert.doesNotMatch(await identity.textContent(),/FormerName/);
  assert.match(await identity.textContent(),/ZAZIMO abcd1234/);
  assert.equal(await page.locator("#messageRecipient option:checked").textContent(),"ZAZIMO abcd1234");
  assert.equal(await card.evaluate(node=>node.isConnected),true);
  assert.equal(await draft.inputValue(),"Keep this draft");
  assert.deepEqual(await page.evaluate(()=>window.lookups),Array(3).fill([
    "/rest/v1/profiles?select=id,display_name,avatar_path&id=in.("+b.id+")","no-store"
  ]));
  await page.evaluate(async()=>{window.currentAuthor=null;await loadMessages();});
  await tick(page);
  assert.doesNotMatch(await identity.textContent(),/FormerName|abcd1234/);
  assert.equal(await identity.locator(".presence-fallback").textContent(),"?");
  assert.equal(await draft.inputValue(),"Keep this draft");
});

test("account change closes and clears an open ownership transfer history", async t=>{
  const {a,b,page,login}=await setup(t);
  await login(a);
  await page.evaluate(()=>{
    privacyBox.open=true;
    transferPanel.open=true;
    const original=api;
    api=async (path,...args)=>{
      if(path.startsWith("/rest/v1/ownership_transfer_requests?")){
        await new Promise(resolve=>{window.finishHistory=resolve;});
        return [{status:"pending",recipient_id:session.user.id,event_id:"former-event"}];
      }
      return original(path,...args);
    };
  });
  await page.waitForFunction(()=>!!window.finishHistory);
  await page.evaluate(()=>{transferRoot.textContent="Old transfer history";});
  await login(b);
  await page.evaluate(()=>window.finishHistory());
  await tick(page);
  assert.deepEqual(await page.evaluate(()=>[transferPanel.open,transferRoot.textContent]),[false,""]);
});

test("the activity author and the pinned announcement use the same fresh profile", async t=>{
  const {a,b,page,login}=await setup(t);
  await login(a);
  await page.evaluate(({viewer,author})=>{
    const original=api,event=crypto.randomUUID();
    const row={id:crypto.randomUUID(),author_id:author,body:"Meet at 8",created_at:new Date().toISOString()};
    publicProfiles=[{id:author,display_name:"Outdated name",avatar_path:author+"/outdated.jpg"}];
    participants=[{event_id:event,user_id:viewer}];
    window.visibleName="First name";
    api=async (path,options,...args)=>{
      if(path.startsWith("/rest/v1/event_chat_messages?"))return [row];
      if(path.startsWith("/rest/v1/event_chat_pins?"))return [{message_id:row.id}];
      if(path.startsWith("/rest/v1/profiles?"))return [{id:author,display_name:window.visibleName,avatar_path:null}];
      return original(path,options,...args);
    };
    openEventChat({id:event,name:"Walk",organizer_id:author});
  },{viewer:a.id,author:b.id});
  const chat=page.locator("dialog[data-event-chat]"),names=chat.locator(".chat-identity");
  await names.filter({hasText:"First name"}).nth(1).waitFor();
  await chat.locator("textarea").fill("Route suggestion");
  await page.evaluate(()=>{window.visibleName="ZAZIMO abcd1234";});
  await chat.getByRole("button",{name:"Obnoviť",exact:true}).tap();
  await names.filter({hasText:"ZAZIMO abcd1234"}).nth(1).waitFor();
  assert.equal(await names.locator(".event-role-icon.organizer").count(),2);
  assert.equal(await names.locator("img").count(),0);
  assert.doesNotMatch(await chat.innerText(),/First name|Outdated name/);
  assert.equal(await chat.locator("textarea").inputValue(),"Route suggestion");
});
