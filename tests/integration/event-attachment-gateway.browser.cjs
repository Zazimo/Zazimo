// The parent supplies disposable local credentials and, for signed chat, the
// loopback TLS origin and its ephemeral certificate's public key pin on stdin.
// Gallery listings are synthetic. Uploads use the real local gateway.
const { chromium } = require("playwright");
const { readFile } = require("node:fs/promises");
const assert = require("node:assert/strict");

// Wait for the preview first. Only the subsequent fresh read for this
// message may authorize a save. Both authors use the same source PNG.
async function photoControl({chat, page, chatOrigin}, id) {
  assert.match(id, /^[a-f0-9-]{36}$/);
  const tile = chat.locator('[data-chat-tile="' + id + '"]');
  const image = tile.locator("img"), button = tile.locator("[data-chat-download]");
  await image.scrollIntoViewIfNeeded();
  await button.waitFor();
  const read = () => page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.origin === chatOrigin && url.pathname === "/rest/v1/event_chat_photos" &&
      url.searchParams.get("message_id") === "eq." + id && response.request().method() === "GET";
  });
  return { tile, image, button, read };
}

async function saveReceived(thread, id) {
  const { button, read } = await photoControl(thread, id);
  const [response, file] = await Promise.all([
    read(), thread.page.waitForEvent("download"), button.click(),
  ]);
  assert.equal(response.status(), 200);
  const rows = await response.json();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].message_id, id);
  assert.equal(rows[0].mime, "image/webp");
  assert.equal(file.suggestedFilename(), "ZAZIMO-" + id + ".webp");
  const saved = await readFile(await file.path());
  assert.equal(saved.toString("ascii", 8, 12), "WEBP");
  assert.deepEqual(saved, Buffer.from(rows[0].image_base64, "base64"));
  return file;
}

async function main() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const { event, member, owner, anon, httpsOrigin, spki } = JSON.parse(input);
  const signed = httpsOrigin !== undefined || spki !== undefined;
  if (signed) {
    assert.ok(httpsOrigin === "https://127.0.0.1:54989" &&
      typeof spki === "string" && /^[A-Za-z0-9+/]{43}=$/.test(spki), "Invalid local TLS configuration");
  }
  const { fixtures, brokenWebp } = await import("../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs");
  const origin = "http://127.0.0.1:54988";
  const original = await readFile("index.html", "utf8");
  assert.equal(original.split("const eventPhotoGatewayEnabled=false;").length, 2);
  const html = original.replace("const eventPhotoGatewayEnabled=false;", "const eventPhotoGatewayEnabled=true;")
    .replace(/const API="[^"]+";/, 'const API="' + origin + '";')
    .replace(/const KEY="[^"]+";/, 'const KEY="loopback-gallery-only";');
  const browser = await chromium.launch(signed ? { args: ["--ignore-certificate-errors-spki-list=" + spki] } : {});
  try {
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 844 }, serviceWorkers: "block" });
      page.setDefaultTimeout(10_000);
      const posts = [], errors = [];
      let direct = 0;
      page.on("pageerror", () => errors.push("page error"));
      await page.route("**/*", async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin !== origin) return route.abort();
        if (/^\/supabase\/drafts\/event-attachment-upload\/(gallery-photo-client|photo-preflight|photo-privacy)\.mjs$/.test(url.pathname)) {
          return route.fulfill({ contentType: "text/javascript", path: url.pathname.slice(1) });
        }
        if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: html });
        if (url.pathname === "/storage/v1/object/list/event-attachments" || url.pathname.startsWith("/rest/v1/")) {
          return route.fulfill({ json: [] });
        }
        if (url.pathname.startsWith("/storage/v1/object/event-attachments/")) direct++;
        if (req.method() === "POST" && url.pathname.startsWith("/event-photos/" + event + "/")) {
          const headers = await req.allHeaders();
          if (headers.authorization !== "Bearer " + member.token || headers["x-zazimo-photo-gate"]) {
            errors.push("incorrect credentials");
            return route.abort();
          }
          posts.push(url.pathname.split("/").pop());
          // A successful HTTP status with a mismatched receipt must not
          // clear the selection or initiate a fallback upload.
          if (url.pathname.endsWith("/wrong.webp")) return route.fulfill({ status: 201, json: { path: "wrong" } });
          return route.continue();
        }
        return route.abort();
      });
      await page.goto(origin + "/");
      await page.evaluate(({ event, member }) => {
        currentLanguage = "sk";
        session = { user: { id: member.id }, access_token: member.token };
        participants = [{ event_id: event, user_id: member.id }];
        openEventAttachments({ id: event, name: "Synthetic meetup" }, true);
      }, { event, member });
      const gallery = page.locator("dialog[data-event-files]");
      const picker = gallery.getByLabel("Vybrať súbor", { exact: true });
      const send = async (name, [mimeType, bytes], label, saved = false) => {
        await picker.setInputFiles({ name, mimeType, buffer: Buffer.from(bytes, "base64") });
        await gallery.getByRole("button", { name: "Nahrať súbor" }).click();
        await gallery.getByText(label, { exact: true }).waitFor();
        assert.equal(await picker.evaluate(el => el.files.length), saved ? 0 : 1);
      };
      await send("broken.webp", ["image/webp", brokenWebp], "Fotka je poškodená alebo má nepodporovaný formát.");
      await send("wrong.png", fixtures.png, "Nahrávanie nie je potvrdené. Pred opakovaním obnov zoznam a skontroluj súbor.");
      await send("Trip " + width + ".png", fixtures.png, "Súbor je uložený.", true);
      await send("Movement " + width + ".png", fixtures.apng, "Súbor je uložený.", true);
      assert.deepEqual(posts, ["broken.webp", "wrong.webp", "Trip_" + width + ".webp", "Movement_" + width + ".png"]);
      assert.equal(direct, 0);
      assert.deepEqual(errors, []);
      await page.close();
    }
    // Reopen the same activity in two separate browser contexts. Route
    // timeline/photo reads to real loopback PostgREST under each user's JWT.
    const chatPosts = [], errors = [];
    const writerOrigin = signed ? httpsOrigin : origin;
    const base = signed ? "/Zazimo/" : "/";
    const upload = writerOrigin + "/event-chat-photos/" + event + "/photo.webp";
    let loseResponse = true;
    async function openThread(account, width, holdPoll = false, reader = false) {
      if (reader) assert.ok(signed);
      const chatOrigin = reader ? "https://127.0.0.1:54990" : writerOrigin;
      const page = await browser.newPage({viewport:{width,height:844},serviceWorkers:"block"});
      page.setDefaultTimeout(10_000);
      page.on("pageerror", () => errors.push("chat page error"));
      if (signed && !reader) {
        await page.context().addCookies([{url:upload,name:"zazimo_tls_probe",value:"1",secure:true}]);
        // Lose only the first committed response in each context. Keep the
        // actual HTTPS request and response inside Chromium, including retries.
        await page.addInitScript(target=>{
          const nativeFetch=window.fetch.bind(window);
          const receipts=window.chatReceipts=[];
          window.fetch=async (...args)=>{
            const response=await nativeFetch(...args);
            if(response.url===target&&response.status===201){
              receipts.push((await response.clone().json()).id);
              if(receipts.length===1)throw new TypeError("Simulated response loss");
            }
            return response;
          };
        },upload);
      }
      async function handle(route){
        const req=route.request(), url=new URL(req.url());
        if(reader&&req.method()==="POST"&&
          (url.pathname.startsWith("/event-chat-photos/")||url.pathname.includes("send_event_chat_photo")||
           url.pathname.startsWith("/storage/"))){
          errors.push("static reader attempted upload");return route.abort();
        }
        if(url.origin!==chatOrigin)return route.abort();
        if(req.method()==="GET"&&url.pathname===base)
          return signed?route.continue():route.fulfill({contentType:"text/html",body:html});
        if(signed&&req.method()==="GET"&&url.pathname.startsWith(base)&&
           ["activity-photo-preview.js","homepage-shortcuts.js","data/interest-catalog.json",
            "manifest.webmanifest","zazimo-icon.svg","push-config.json"].includes(url.pathname.slice(base.length)))
          return route.continue();
        if(req.method()==="GET"&&url.pathname.startsWith(base)&&
           /^supabase\/drafts\/event-attachment-upload\/(gallery-photo-client|photo-preflight|photo-privacy)\.mjs$/.test(url.pathname.slice(base.length)))
          return signed?route.continue():route.fulfill({contentType:"text/javascript",path:url.pathname.slice(1)});
        if(["/rest/v1/event_chat_messages","/rest/v1/event_chat_photos"].includes(url.pathname)){
          const h=await req.allHeaders();
          if(req.method()!=="GET"||h.authorization!=="Bearer "+account.token||(signed&&h.apikey!==anon)){
            errors.push("chat identity");return route.abort();
          }
          if(signed)return route.continue();
          const response=await route.fetch({url:"http://127.0.0.1:54321"+url.pathname+url.search,headers:{apikey:anon,authorization:"Bearer "+account.token},maxRedirects:0});
          return route.fulfill({response});
        }
        if(url.pathname.startsWith("/rest/v1/"))return route.fulfill({json:[]});
        if(req.url()===upload&&req.method()==="POST"){
          const h=await req.allHeaders();
          if(h.authorization!=="Bearer "+account.token||"x-zazimo-photo-gate" in h||
             (signed&&(h.origin!==chatOrigin||"apikey" in h||"cookie" in h))){errors.push("chat credentials");return route.abort();}
          chatPosts.push(h["x-zazimo-request-id"]);
          if(!signed&&loseResponse){
            loseResponse=false;
            const committed=await route.fetch({maxRedirects:0});
            if(committed.status()!==201)errors.push("first send failed");
            return route.abort();
          }
          return route.continue();
        }
        if(req.method()==="POST")errors.push("unexpected POST");
        return route.abort();
      }
      await page.route("**/*",route=>handle(route).catch(()=>{
        errors.push("chat request failed");
        return route.abort().catch(()=>{});
      }));
      // Hold only the extra viewer's timers. Its open preview must survive
      // until the click, even when the CI runner takes longer than one poll.
      if(holdPoll)await page.clock.install();
      const doc=await page.goto(chatOrigin+base);
      if(holdPoll)await page.clock.pauseAt(new Date(Date.now()+1000));
      if(signed){
        assert.ok(doc.ok()&&doc.url()===chatOrigin+base&&await doc.securityDetails());
        assert.ok(await page.evaluate(reader=>window.isSecureContext&&!eventPhotoGatewayEnabled&&
          API===location.origin&&(reader
            ? eventChatPhotoReaderOrigin===location.origin&&chatPhotoReaderEnabled()&&!hostedChatPhotosEnabled()
            : eventChatPhotoGatewayOrigin===location.origin&&hostedChatPhotosEnabled()&&!chatPhotoReaderEnabled()),reader));
      }
      await page.evaluate(({event,account,organizer})=>{
        currentLanguage="sk";
        session={user:{id:account.id},access_token:account.token};
        participants=[{event_id:event,user_id:account.id}];
        openEventChat({id:event,name:"Photo hike",organizer_id:organizer});
      },{event,account,organizer:owner.id});
      const chat=page.locator("dialog[data-event-chat]");
      const picker=chat.locator("input[data-chat-file]");
      const select=async()=>{
        await picker.setInputFiles({name:"Chat visit.png",mimeType:fixtures.png[0],buffer:Buffer.from(fixtures.png[1],"base64")});
        await chat.getByAltText("Náhľad fotky",{exact:true}).waitFor();
      };
      const send=()=>chat.getByRole("button",{name:"Odoslať",exact:true}).click();
      const visiblePhoto=()=>page.waitForFunction(()=>[...document.querySelectorAll("img[data-event-chat-photo]")].some(im=>im.complete&&im.naturalWidth===3&&im.naturalHeight===2));
      if(reader){
        assert.equal(await picker.count(),0);
        assert.equal(await chat.getByRole("button",{name:"Pridať fotku",exact:true}).count(),0);
      }
      return {page,chat,send,select,visiblePhoto,chatOrigin};
    }
    const mobile=await openThread(member,390);
    const caption="Spoločný výlet ⛰️";
    await mobile.chat.locator("textarea").fill(caption);
    await mobile.select();
    await mobile.chat.getByRole("button",{name:"Odstrániť fotku"}).click();
    assert.equal(await mobile.chat.locator("textarea").inputValue(),caption);
    await mobile.select();
    await mobile.send();
    await mobile.chat.getByText(/Odoslanie nie je potvrdené/).waitFor();
    assert.equal(await mobile.chat.locator("textarea").inputValue(),caption);
    await mobile.send();
    await mobile.visiblePhoto();
    assert.equal(chatPosts.length,2);
    assert.ok(chatPosts[0]&&chatPosts[0]===chatPosts[1],"Lost response reused the original request ID");
    assert.equal(await mobile.chat.locator("article").count(),1);
    const desktop=await openThread(owner,1280);
    await desktop.visiblePhoto();
    await desktop.chat.getByText(caption,{exact:true}).waitFor();
    await desktop.select();
    await desktop.send();
    if(signed){
      await desktop.chat.getByText(/Odoslanie nie je potvrdené/).waitFor();
      await desktop.send();
      await desktop.chat.getByAltText("Náhľad fotky",{exact:true}).waitFor({state:"hidden"});
      assert.ok(chatPosts[2]&&chatPosts[2]!==chatPosts[0]&&chatPosts[2]===chatPosts[3]);
    }
    await desktop.page.waitForFunction(()=>document.querySelectorAll("img[data-event-chat-photo]").length===2);
    assert.equal(chatPosts.length,signed?4:3);
    await mobile.chat.getByRole("button",{name:"Aktualisieren",exact:true}).click();
    await mobile.page.waitForFunction(()=>document.querySelectorAll("img[data-event-chat-photo]").length===2);
    await mobile.chat.getByRole("log").evaluate(list=>{list.scrollTop=list.scrollHeight;});
    await mobile.page.waitForFunction(()=>document.querySelector("article:last-child img[data-event-chat-photo]")?.naturalWidth===3);
    if(signed){
      for(const {page,chat} of [mobile,desktop]){
        // Off-screen tiles deliberately release their object URLs.
        for(const pos of [0,1]){
          await chat.locator("img[data-event-chat-photo]").nth(pos).scrollIntoViewIfNeeded();
          await page.waitForFunction(index=>{
            const im=document.querySelectorAll("img[data-event-chat-photo]")[index];
            return im?.complete&&im.naturalWidth===3&&im.naturalHeight===2;
          },pos);
        }
        assert.equal(await chat.locator("article").count(),2);
        assert.ok(await page.evaluate(()=>{
          const ids=[...document.querySelectorAll("img[data-event-chat-photo]")].map(im=>im.dataset.eventChatPhoto);
          const receipts=window.chatReceipts;
          return ids.length===2&&new Set(ids).size===2&&receipts.length===2&&
            receipts[0]===receipts[1]&&ids.includes(receipts[0]);
        }));
      }

      // Keep another view of the same participant open. A successful save
      // proves this exact photo was readable before the role was withdrawn.
      const ownerPhoto=await desktop.page.evaluate(()=>window.chatReceipts[0]);
      const memberPhoto=await mobile.page.evaluate(()=>window.chatReceipts[0]);
      assert.notEqual(ownerPhoto,memberPhoto);
      const viewer=await openThread(member,390,true);
      let downloads=0;
      viewer.page.on("download",()=>downloads++);
      await viewer.page.evaluate(()=>{
        window.saveClicks=0;
        document.addEventListener("click",e=>{
          if(e.target.closest("a[download]"))window.saveClicks++;
        },true);
      });
      const saved=await saveReceived(viewer,ownerPhoto);
      const before=await readFile(await saved.path());
      const cached=await photoControl(viewer,ownerPhoto);
      const preview=await cached.image.getAttribute("src");
      assert.match(preview,/^blob:/);
      assert.equal(await viewer.page.evaluate(()=>window.saveClicks),1);
      assert.equal(downloads,1);

      // The same participant on a static HTTPS origin has no photo writer.
      // Compare both saved copies before withdrawal, then reject both stale
      // previews using fresh reads against the same database.
      const reader=await openThread(member,1280,true,true);
      let readerDownloads=0;
      reader.page.on("download",()=>readerDownloads++);
      const staticCopy=await saveReceived(reader,ownerPhoto);
      assert.deepEqual(await readFile(await staticCopy.path()),before);
      const staticControl=await photoControl(reader,ownerPhoto);
      const staticPreview=await staticControl.image.getAttribute("src");
      assert.match(staticPreview,/^blob:/);
      assert.equal(readerDownloads,1);

      // The loopback parent removes the member between validation and the
      // actual PostgreSQL insert. The browser has no administrative key.
      const draft="withdraw-at-write";
      const captionInput=mobile.chat.locator("textarea");
      await captionInput.fill(draft);
      await mobile.select();
      const [denied]=await Promise.all([
        mobile.page.waitForResponse(r=>r.url()===upload&&r.request().method()==="POST"),
        mobile.send(),
      ]);
      assert.equal(denied.status(),403);
      assert.deepEqual(await denied.json(),{error:"membership_required"});
      await mobile.chat.getByText("Do tejto aktivity nemôžeš nahrať fotku.",{exact:true}).waitFor();
      assert.equal(await mobile.chat.locator("article").count(),0);
      assert.equal(await captionInput.inputValue(),draft);
      assert.ok(await mobile.chat.locator("form img").isVisible());
      assert.equal(chatPosts.length,5);
      assert.ok(chatPosts[4]&&!chatPosts.slice(0,4).includes(chatPosts[4]));

      // PostgREST hides the row from the old JWT. A retained preview cannot
      // supply a second download, even though a previous copy still exists.
      assert.equal(await cached.image.getAttribute("src"),preview);
      assert.ok(await cached.button.isVisible());
      const [empty]=await Promise.all([cached.read(),cached.button.click()]);
      assert.equal(empty.status(),200);
      assert.deepEqual(await empty.json(),[]);
      await cached.tile.getByRole("button",{name:"Znova načítať náhľad",exact:true}).waitFor();
      assert.equal(await cached.image.getAttribute("src"),null);
      assert.ok(await cached.button.isHidden());
      assert.equal(await staticControl.image.getAttribute("src"),staticPreview);
      const [hidden]=await Promise.all([staticControl.read(),staticControl.button.click()]);
      assert.equal(hidden.status(),200);
      assert.deepEqual(await hidden.json(),[]);
      await staticControl.tile.getByRole("button",{name:"Znova načítať náhľad",exact:true}).waitFor();
      assert.equal(await staticControl.image.getAttribute("src"),null);
      assert.ok(await staticControl.button.isHidden());
      await saveReceived(desktop,memberPhoto);
      assert.equal(readerDownloads,1);
      assert.deepEqual(await readFile(await staticCopy.path()),before);
      await reader.page.close();
      assert.equal(await viewer.page.evaluate(()=>window.saveClicks),1);
      assert.equal(downloads,1);
      assert.deepEqual(await readFile(await saved.path()),before);
      await viewer.page.close();
    }
    const cleanup=signed?desktop:mobile;
    assert.ok(await cleanup.page.evaluate(()=>{
      const previous=[...document.querySelectorAll("img[data-event-chat-photo]")];
      const loaded=previous.length===2&&previous.some(im=>im.hasAttribute("src"));
      retireEventAttachmentDialogs();
      return loaded&&previous.every(im=>!im.hasAttribute("src"));
    }));
    assert.deepEqual(errors,[]);
    await mobile.page.close();await desktop.page.close();
    if(signed)console.log("TLS chat uploads, retries, downloads and withdrawal passed.");
  } finally { await browser.close(); }
}
main().catch(error => {
  // Avoid printing Playwright request details or serialized account inputs.
  console.error("Attachment browser check failed", error.stack?.match(/event-attachment-gateway\.browser\.cjs:\d+:\d+/)?.[0]||"");
  process.exitCode = 1;
});
