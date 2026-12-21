// The parent supplies only an ephemeral member session on stdin. The code
// under test uses the real local HTTP gateway. Gallery listing is synthetic.
const { chromium } = require("playwright");
const { readFile } = require("node:fs/promises");
const assert = require("node:assert/strict");

async function main() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const { event, member } = JSON.parse(input);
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
  } finally { await browser.close(); }
}
main().catch(error => {
  // Avoid printing Playwright request details or serialized account inputs.
  console.error("Gallery browser check failed:", error.name, error.stack?.split("\n").filter(l => l.includes(".cjs:")).slice(-3));
  process.exitCode = 1;
});
