// Run only from the disposable pair stack. The HTML and browser origin are
// local fixtures. A 429 and a stalled read are simulated. Both writes use
// the loopback Edge function and the first confirmation is intentionally lost.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { readFile } = require("node:fs/promises");
const pages = "https://zazimo.github.io/Zazimo/";
const backend = "https://api.zazimo.invalid";
const local = "http://127.0.0.1:54321";
const upload = "/functions/v1/activity-chat-photo";
const quota = "/rest/v1/rpc/my_event_chat_photo_quota";
const paths = new Set([upload, quota, ...[
  "event_chat_messages", "event_chat_reads", "event_chat_photos", "event_chat_pins",
  "event_chat_mutes", "event_coordinators", "event_announcement_reads",
].map(name => "/rest/v1/" + name)]);

async function exercisePages({html, key, event, owner, member, initial, holdRefresh, verifySingle}) {
  assert.match(key, /^sb_publishable_[\w-]+$/);
  const source = html.replace(/const API="https:\/\/[a-z]{20}\.supabase\.co";/, 'const API="'+backend+'";')
    .replace(/const KEY="sb_publishable_[\w-]+";/, 'const KEY="'+key+'";');
  assert.ok(source.includes('const API="'+backend+'";') && source.includes('const KEY="'+key+'";'));
  const browser = await chromium.launch();
  const errors = [];
  let phase = "opening chat";
  async function open(account, mobile) {
    const attempts = {keys:[], checks:0, original:null};
    const page = await browser.newPage({serviceWorkers:"block", hasTouch:mobile, isMobile:mobile,
      viewport:{width:mobile ? 390 : 1280, height:844}, locale:"sk-SK", acceptDownloads:true});
    const holdFirstPin = holdRefresh && account === member;
    if (holdFirstPin) await page.clock.install();
    page.setDefaultTimeout(15000);
    page.on("pageerror", () => errors.push("browser"));
    await page.route("**/*", async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.href === pages && req.isNavigationRequest())
        return route.fulfill({contentType:"text/html", body:source});
      if (url.origin !== backend || !paths.has(url.pathname) || req.redirectedFrom()) return route.abort();
      const headers = req.headers();
      if (headers.authorization !== "Bearer "+account.token || headers.apikey !== key) return route.abort();
      // Keep just the first pin read unresolved. All uploads, message rows,
      // later pin reads and photo downloads go to the disposable backend.
      if (holdFirstPin && !attempts.held && url.pathname==="/rest/v1/event_chat_pins" && req.method()==="GET") {
        attempts.held=route;
        return;
      }
      const sending = url.pathname===upload && req.method()==="POST";
      if (url.pathname===quota && req.method()==="POST") attempts.checks++;
      if (sending) attempts.keys.push(headers["x-zazimo-request-id"]);
      if (url.pathname === upload && (headers.origin !== new URL(pages).origin ||
          headers["content-type"] !== "image/jpeg" || headers["x-zazimo-event-id"] !== event))
        errors.push("upload headers");
      try {
        if (sending && account===owner && attempts.keys.length===2) {
          return route.fulfill({status:429,headers:{"access-control-allow-origin":new URL(pages).origin},
            json:{error:"chat_rate_limit"}});
        }
        const response = await route.fetch({url:local+url.pathname+url.search,maxRedirects:0,timeout:14000});
        if (!response.ok()) console.log("Pages loopback",url.pathname,response.status());
        if (sending && account===owner && attempts.keys.length===1 && response.status()===201) {
          attempts.original = await response.json();
          return route.abort("failed");
        }
        await route.fulfill({response});
      } catch {
        if (!page.isClosed()) await route.abort().catch(()=>{});
      }
    });
    await page.goto(pages);
    await page.locator("#languageSelect").selectOption("sk");
    await page.evaluate(account => {
      session = {user:{id:account.id},access_token:account.token};
    },account);
    const openChat = () => page.evaluate(({event,host}) => {
      openEventChat({id:event,name:"Výlet",organizer_id:host});
    },{event,host:owner.id});
    const firstPin = holdFirstPin ? page.waitForRequest(r=>
      r.method()==="GET" && new URL(r.url()).pathname==="/rest/v1/event_chat_pins") : null;
    await openChat();
    if (firstPin) await firstPin;
    const chat = page.locator("dialog[data-event-chat]");
    const press = button => mobile ? button.tap() : button.click();
    const update = () => press(chat.getByRole("button",{name:"Obnoviť",exact:true}));
    return {page,chat,press,update,openChat,account,attempts};
  }
  async function exchange(sender,recipient,caption,fixture) {
    const {page,chat,press} = sender;
    const {fixtures} = await import("../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs");
    const [mimeType,data] = fixtures[fixture];
    const article = who => who.chat.getByRole("article").filter({hasText:caption});
    const previewImage = chat.locator('form img[src^="blob:"]');
    async function selectPhoto() {
      await chat.locator("textarea").fill(caption);
      await chat.locator('[data-event-photo="input"]').setInputFiles({
        name:"Test."+fixture,mimeType,buffer:Buffer.from(data,"base64"),
      });
      await previewImage.waitFor();
    }
    phase = "preparing "+fixture;
    await selectPhoto();
    phase = "sending "+fixture;
    const send = () => press(chat.locator('button[type="submit"]'));
    const response = endpoint => page.waitForResponse(r=>r.url()===backend+endpoint && r.request().method()==="POST");
    const status = response(quota);
    if (sender.account===owner) {
      phase = "recovering a committed upload after a lost response";
      await Promise.all([status,send()]);
      const note = chat.locator('[data-event-photo="status"]');
      await note.filter({hasText:"Odoslanie sa nepotvrdilo"}).waitFor();
      assert.ok(sender.attempts.original?.id);
      verifySingle();
      // Recreate only the dialog. The session survives, but the file input
      // and the unconfirmed draft belong to the old dialog.
      phase = "reopening the chat after a lost receipt";
      await press(chat.getByRole("button",{name:"Zavrieť",exact:true}));
      await chat.waitFor({state:"detached"});
      await sender.openChat();
      await article(sender).waitFor();
      assert.equal(await chat.locator("textarea").inputValue(),"");
      assert.equal(await previewImage.count(),0);
      await selectPhoto();
      assert.equal(sender.attempts.keys.length,1);
      phase = "retrying the same photo and caption after reopening";
      const [busy] = await Promise.all([response(upload),send()]);
      assert.equal(busy.status(),429);
      await note.filter({hasText:"Skús odoslať neskôr."}).waitFor();
      assert.equal(await chat.locator("textarea").inputValue(),caption);
      assert.equal(sender.attempts.checks,1);
      assert.equal(sender.attempts.keys[1],sender.attempts.keys[0]);
      verifySingle();
    }
    const [,posted] = await Promise.all([status,response(upload),send()]);
    assert.deepEqual(await (await status).json(),{used:sender.account===owner ? initial : 0,max_photos:5});
    assert.equal(posted.status(),201);
    const receipt = await posted.json();
    assert.equal(receipt.event_id,event);
    assert.equal(receipt.author_id,sender.account.id);
    assert.equal(sender.attempts.checks,1);
    assert.equal(sender.attempts.keys.length,sender.account===owner ? 3 : 1);
    assert.match(sender.attempts.keys[0],/^[a-f0-9-]{36}$/);
    assert.equal(new Set(sender.attempts.keys).size,1);
    verifySingle();
    // The original message can already be visible after reopening. Require
    // the editor to acknowledge the successful receipt as well.
    await previewImage.waitFor({state:"detached"});
    assert.equal(await chat.locator("textarea").inputValue(),"");
    if (sender.account===owner) {
      assert.deepEqual(receipt,sender.attempts.original);
      console.log("Lost JPEG receipt, reopened chat, reselected photo, HTTP 429 and retry returned exactly one new message and photo.");
    }
    await article(sender).waitFor();
    phase = "receiving "+fixture;
    await recipient.update();
    const tile = article(recipient);
    if (holdRefresh && sender.account===owner) {
      phase = "recovering a stalled mobile refresh";
      assert.ok(recipient.attempts.held);
      assert.equal(await tile.count(),0);
      // The manual update above must be queued behind the stalled read.
      // Let the real app deadline fire. No second update or send is issued.
      await recipient.page.clock.fastForward(21000);
      await tile.waitFor();
      assert.equal(await tile.count(),1);
      await recipient.attempts.held.abort().catch(()=>{});
      verifySingle();
      console.log("The mobile recipient recovered a blocked refresh with one confirmed photo.");
    }
    await recipient.press(tile.locator('[data-event-photo="show"]'));
    const img = tile.locator('img[src^="blob:"]');
    await img.waitFor();
    const preview = await img.evaluate(async node => {
      await node.decode();
      return Array.from(new Uint8Array(await (await fetch(node.src)).arrayBuffer()));
    });
    phase = "saving "+fixture;
    const [download,fresh] = await Promise.all([
      recipient.page.waitForEvent("download"),
      recipient.page.waitForResponse(r=>new URL(r.url()).pathname==="/rest/v1/event_chat_photos" &&
        new URL(r.url()).searchParams.get("message_id")==="eq."+receipt.id),
      recipient.press(tile.locator('[data-event-photo="download"]')),
    ]);
    assert.equal(download.suggestedFilename(),"ZAZIMO-"+receipt.id+".jpg");
    const saved = await readFile(await download.path());
    assert.ok(saved.length>0 && saved.length<=512000 && saved.equals(Buffer.from(preview)));
    assert.ok(saved.equals(Buffer.from((await fresh.json())[0].image_base64,"base64")));
    phase = "removing "+fixture;
    page.once("dialog", d=>d.accept());
    await press(article(sender).getByRole("button",{name:"Odstrániť",exact:true}));
    await article(sender).waitFor({state:"detached"});
    await recipient.update();
    await tile.waitFor({state:"detached"});
    console.log("Pages JPEG exchange, fresh download and retraction passed for",fixture);
  }
  try {
    const desktop = await open(owner,false), mobile = await open(member,true);
    await exchange(desktop,mobile,"Stretnutie pri jazere 🌄","png");
    await exchange(mobile,desktop,"O ôsmej pri stanici","jpeg");
    assert.deepEqual(errors,[]);
  } catch {
    // Do not emit browser call logs, credentials or message contents.
    console.error("Pages photo test failed during",phase); throw Error("Pages test");
  } finally { await browser.close(); }
}
module.exports = {exercisePages};
