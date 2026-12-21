// Exercise the app's real browser conversion code. Only synthetic canvases
// are used, and the page cannot reach either hosted or local services.
const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { chromium } = require("playwright");

async function main() {
  const origin = "https://gallery.test";
  const original = await readFile("index.html", "utf8");
  assert.equal(original.split("const eventPhotoGatewayEnabled=false;").length, 2);
  const html = original.replace("const eventPhotoGatewayEnabled=false;", "const eventPhotoGatewayEnabled=true;")
    .replace(/const API="[^"]+";/, 'const API="' + origin + '";')
    .replace(/const KEY="[^"]+";/, 'const KEY="gallery-fixture";');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (/^\/supabase\/drafts\/event-attachment-upload\/(gallery-photo-client|photo-preflight|photo-privacy)\.mjs$/.test(url.pathname)) {
        return route.fulfill({ contentType: "text/javascript", path: url.pathname.slice(1) });
      }
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: html });
      if (url.pathname.startsWith("/rest/v1/")) return route.fulfill({ json: [] });
      return route.abort();
    });
    await page.goto(origin + "/");
    for (const [name, type, width, height, expectedWidth, expectedHeight] of [
      ["landscape.jpg", "image/jpeg", 4032, 3024, 2048, 1536],
      ["portrait.png", "image/png", 3024, 4032, 1536, 2048],
      ["small.webp", "image/webp", 96, 64, 96, 64],
    ]) {
      const result = await page.evaluate(async ({ name, type, width, height }) => {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        const fill = ctx.createLinearGradient(0, 0, width, height);
        fill.addColorStop(0, "#194670");
        fill.addColorStop(1, "#fab949");
        ctx.fillStyle = fill;
        ctx.fillRect(0, 0, width, height);
        if (type !== "image/jpeg") ctx.clearRect(0, 0, width / 3, height / 3);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, type, 0.9));
        if (blob?.type !== type) throw Error("Source format unsupported: " + type);
        canvas.width = canvas.height = 1;
        const source = new File([blob], name, { type });
        const before = new Uint8Array(await source.arrayBuffer());
        const output = await prepareGalleryPhoto(source, new AbortController().signal);
        if (name === "small.webp") {
          const chat = await prepareGalleryPhoto(source, new AbortController().signal, true);
          const galleryBytes = new Uint8Array(await output.arrayBuffer());
          const chatBytes = new Uint8Array(await chat.arrayBuffer());
          if (chat.size !== output.size || !chatBytes.every((v, i) => v === galleryBytes[i])) {
            throw Error("Small chat photos must not undergo another encode");
          }
        }
        const after = new Uint8Array(await source.arrayBuffer());
        const bitmap = await createImageBitmap(output);
        try {
          const pixel = (x, y) => {
            ctx.clearRect(0, 0, 1, 1);
            ctx.drawImage(bitmap, x, y, 1, 1, 0, 0, 1, 1);
            return ctx.getImageData(0, 0, 1, 1).data;
          };
          const corner = pixel(2, 2);
          const opposite = pixel(bitmap.width - 3, bitmap.height - 3);
          return {
            file: output instanceof File, name: output.name, type: output.type,
            size: [bitmap.width, bitmap.height], alpha: [corner[3], opposite[3]],
            gradient: opposite[0] > opposite[2],
            intact: source.type === type && source.name === name && before.length === after.length &&
              before.every((value, i) => value === after[i]),
          };
        } finally { bitmap.close(); }
      }, { name, type, width, height });
      assert.deepEqual(result, {
        file: true, name: name.replace(/\.[^.]+$/, ".webp"), type: "image/webp",
        size: [expectedWidth, expectedHeight], alpha: [type === "image/jpeg" ? 255 : 0, 255],
        gradient: true, intact: true,
      }, name);
    }
    // Seeded, high-detail pixels force a real encoder retry without external photos.
    const dense = await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 2048;
      canvas.height = 1536;
      const ctx = canvas.getContext("2d");
      const image = ctx.createImageData(canvas.width, canvas.height);
      const pixels = new Uint32Array(image.data.buffer);
      let state = 123456;
      for (let i = 0; i < pixels.length; i++) {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        pixels[i] = state | 0xff000000;
      }
      ctx.putImageData(image, 0, 0);
      ctx.clearRect(0, 0, 160, 160);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      canvas.width = canvas.height = 1;
      const source = new File([blob], "detail.png", { type: blob.type });
      const signal = new AbortController().signal;
      const gallery = await prepareGalleryPhoto(source, signal);
      const chat = await prepareGalleryPhoto(source, signal, true);
      const bitmap = await createImageBitmap(chat);
      try {
        ctx.drawImage(bitmap, 0, 0);
        return { gallery: gallery.size, chat: chat.size, type: chat.type,
          width: bitmap.width, height: bitmap.height, alpha: ctx.getImageData(0, 0, 1, 1).data[3] };
      } finally { bitmap.close(); }
    });
    const chatLimit = 1.5 * 1024 * 1024;
    assert.ok(dense.gallery > chatLimit, "The same gallery image exceeds the chat limit");
    assert.ok(dense.chat > 0 && dense.chat <= chatLimit, "Chat photo fits without manual resizing");
    assert.equal(dense.type, "image/webp");
    assert.ok(dense.width < 2048 && Math.abs(dense.width * 3 / 4 - dense.height) < 1);
    assert.equal(dense.alpha, 0);
    console.log("High-detail photo in bytes:", dense.gallery, "gallery,", dense.chat, "chat");
    const rotated = await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 120;
      canvas.height = 80;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "red";
      ctx.fillRect(0, 0, 60, 80);
      ctx.fillStyle = "blue";
      ctx.fillRect(60, 0, 60, 80);
      const jpeg = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg"));
      // Synthetic little-endian TIFF orientation 6 rotates the red half to the top.
      const exif = Uint8Array.of(255,225,0,34,69,120,105,102,0,0,73,73,42,0,8,0,0,0,1,0,
        18,1,3,0,1,0,0,0,6,0,0,0,0,0,0,0);
      const source = new File([jpeg.slice(0,2), exif, jpeg.slice(2)], "camera.jpg", { type:"image/jpeg" });
      const output = await prepareGalleryPhoto(source, new AbortController().signal);
      const bitmap = await createImageBitmap(output);
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      const top = ctx.getImageData(40, 20, 1, 1).data;
      const bottom = ctx.getImageData(40, 100, 1, 1).data;
      const raw = new TextDecoder().decode(await output.arrayBuffer());
      return [canvas.width, canvas.height, top[0] > top[2], bottom[2] > bottom[0], !/EXIF|Exif|XMP /.test(raw)];
    });
    assert.deepEqual(rotated, [80, 120, true, true, true]);
    const checks = await page.evaluate(async () => {
      const rejected = async (file, signal) => {
        try { await prepareGalleryPhoto(file, signal); return false; }
        catch { return true; }
      };
      const damaged = new File([Uint8Array.of(255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 0)],
        "damaged.jpg", { type: "image/jpeg" });
      const canvas = document.createElement("canvas");
      const valid = new File([await new Promise(resolve => canvas.toBlob(resolve, "image/png"))],
        "valid.png", { type: "image/png" });
      const controller = new AbortController();
      controller.abort();
      return [
        await rejected(damaged, new AbortController().signal),
        await rejected(valid, controller.signal),
      ];
    });
    assert.deepEqual(checks, [true, true]);
    assert.deepEqual(errors, []);
    console.log("Chromium: 12 MP JPEG and PNG, small WebP, EXIF rotation, transparency, intact sources, malformed input and cancellation passed");
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
