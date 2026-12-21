// The parent supplies only local temporary user sessions and the anonymous API key on stdin. The code
// under test uses the real local HTTP gateway. Gallery listing is synthetic.
const { chromium } = require("playwright");
const { readFile } = require("node:fs/promises");
const assert = require("node:assert/strict");

async function main() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const { event, member, owner, anon } = JSON.parse(input);
  const { fixtures, brokenWebp } = await import("../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs");
  const origin = "http://127.0.0.1:54988";
  const original = await readFile("index.html", "utf8");
  assert.equal(original.split("const eventPhotoGatewayEnabled=false;").length, 2);
  const html = original.replace("const eventPhotoGatewayEnabled=false;", "const eventPhotoGatewayEnabled=true;")
    .replace(/const API="[^"]+";/, 'const API="' + origin + '";')
    .replace(/const KEY="[^"]+";/, 'const KEY="loopback-gallery-only";');
  const browser = await chromium.launch();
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
    let loseResponse = true;
    async function openThread(account, width) {
      const page = await browser.newPage({viewport:{width,height:844},serviceWorkers:"block"});
      page.setDefaultTimeout(10_000);
      page.on("pageerror", () => errors.push("chat page error"));
      await page.route("**/*", async route => {
        const req=route.request(), url=new URL(req.url());
        if(url.origin!==origin)return route.abort();
        if(url.pathname==="/")return route.fulfill({contentType:"text/html",body:html});
        if(/^\/supabase\/drafts\/event-attachment-upload\/(gallery-photo-client|photo-preflight|photo-privacy)\.mjs$/.test(url.pathname))
          return route.fulfill({contentType:"text/javascript",path:url.pathname.slice(1)});
        if(["/rest/v1/event_chat_messages","/rest/v1/event_chat_photos"].includes(url.pathname)){
          if((await req.allHeaders()).authorization!=="Bearer "+account.token){errors.push("chat identity");return route.abort();}
          const response=await route.fetch({url:"http://127.0.0.1:54321"+url.pathname+url.search,headers:{apikey:anon,authorization:"Bearer "+account.token},maxRedirects:0});
          return route.fulfill({response});
        }
        if(url.pathname.startsWith("/rest/v1/"))return route.fulfill({json:[]});
        if(url.pathname==="/event-chat-photos/"+event+"/photo.webp"&&req.method()==="POST"){
          const h=await req.allHeaders();
          if(h.authorization!=="Bearer "+account.token||h["x-zazimo-photo-gate"]){errors.push("chat credentials");return route.abort();}
          chatPosts.push(h["x-zazimo-request-id"]);
          if(loseResponse){
            loseResponse=false;
            const committed=await route.fetch({maxRedirects:0});
            if(committed.status()!==201)errors.push("first send failed");
            return route.abort();
          }
          return route.continue();
        }
        if(req.method()==="POST")errors.push("unexpected POST");
        return route.abort();
      });
      await page.goto(origin+"/");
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
      const visiblePhoto=()=>page.waitForFunction(()=>[...document.querySelectorAll("img[data-event-chat-photo]")].some(im=>im.complete&&im.naturalWidth===3));
      return {page,chat,send,select,visiblePhoto};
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
    await desktop.page.waitForFunction(()=>document.querySelectorAll("img[data-event-chat-photo]").length===2);
    assert.equal(chatPosts.length,3);
    await mobile.chat.getByRole("button",{name:"Aktualisieren",exact:true}).click();
    await mobile.page.waitForFunction(()=>document.querySelectorAll("img[data-event-chat-photo]").length===2);
    await mobile.chat.getByRole("log").evaluate(list=>{list.scrollTop=list.scrollHeight;});
    await mobile.page.waitForFunction(()=>document.querySelector("article:last-child img[data-event-chat-photo]")?.naturalWidth===3);
    await mobile.page.evaluate(()=>{window.previousImages=[...document.querySelectorAll("img[data-event-chat-photo]")];retireEventAttachmentDialogs();});
    assert.ok(await mobile.page.evaluate(()=>window.previousImages.every(im=>!im.hasAttribute("src"))));
    assert.deepEqual(errors,[]);
    await mobile.page.close();await desktop.page.close();
  } finally { await browser.close(); }
}
main().catch(error => {
  // Avoid printing Playwright request details or serialized account inputs.
  console.error("Gallery browser check failed:", error.name, error.stack?.split("\n").filter(l => l.includes(".cjs:")).slice(-3));
  process.exitCode = 1;
});
