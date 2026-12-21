import assert from "node:assert/strict";
import { inspectAttachmentPhoto } from "./photo-preflight.mjs";
import { stripGalleryMetadata } from "./photo-privacy.mjs";
import { fixtures, mixedWebp } from "./photo-test-fixtures.mjs";

const limits = { maxSide: 100, maxPixels: 1000, maxTotalPixels: 2000, maxFrames: 5, maxChunks: 100 };
const decode = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const text = s => new TextEncoder().encode(s);
const gps = text("GPSLatitude=48.1234;GPSLongitude=16.9876");
const pack = (...parts) => Uint8Array.from(parts.flatMap(p => [...p]));
const int = (n, little = false) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, little);
  return b;
};
function check(source, expected, mime) {
  const input = pack([99], source, [98]).subarray(1, source.length + 1);
  const metadata = inspectAttachmentPhoto(input, mime, limits);
  const clean = stripGalleryMetadata(input, mime);
  assert.deepEqual(input, source, "caller bytes unchanged");
  assert.deepEqual(clean, expected, "only renderable content retained");
  assert.deepEqual(inspectAttachmentPhoto(clean, mime, limits), metadata);
  assert.deepEqual(stripGalleryMetadata(clean, mime), clean, "idempotent");
}

Deno.test("metadata-free JPEG, PNG, APNG and WebP fixtures retain exact encoded data", () => {
  for (const [mime, encoded] of [...Object.values(fixtures), ["image/webp", mixedWebp]]) {
    const bytes = decode(encoded);
    check(bytes, bytes, mime);
  }
});

Deno.test("JPEG strips EXIF, XMP, IPTC, comments and thumbnails, even between progressive scans", () => {
  const bytes = decode(fixtures.jpegProgressive[1]);
  const segment = (marker, title) => {
    const data = pack(text(title), gps);
    return pack([255, marker, 0, data.length + 2], data);
  };
  const sos = bytes.findIndex((v, i) => v === 255 && bytes[i + 1] === 0xda);
  const next = bytes.findIndex((v, i) => i > sos + 3 && v === 255 && bytes[i + 1] === 0xc4);
  assert.ok(next > sos);
  check(pack(bytes.subarray(0, 2), segment(224, "JFIF\0"), segment(225, "Exif\0\0"),
    segment(225, "http://ns.adobe.com/xap/1.0/\0"), segment(237, "Photoshop 3.0\0"),
    bytes.subarray(2, next), segment(254, "comment"), bytes.subarray(next)), bytes, "image/jpeg");
});

function png(type, data) {
  const body = pack(text(type), data);
  let crc = 0xffffffff;
  for (const byte of body) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return pack(int(data.length), body, int(crc ^ 0xffffffff));
}
Deno.test("PNG and APNG remove location-bearing ancillary chunks and preserve transparency and frames", () => {
  for (const key of ["png", "apng"]) {
    const bytes = decode(fixtures[key][1]);
    const head = pack(bytes.subarray(0, 33), png("tRNS", [0, 5, 0, 6, 0, 7]));
    const tagged = ["eXIf", "tEXt", "zTXt", "iTXt", "iCCP", "prIv"].map(k => png(k, gps));
    check(pack(head, ...tagged, bytes.subarray(33, -12), png("tEXt", gps), bytes.subarray(-12)),
      pack(head, bytes.subarray(33)), "image/png");
  }
});

const chunk = (tag, body) => pack(text(tag), int(body.length, true), body, body.length & 1 ? [0] : []);
Deno.test("WebP removes EXIF, ICC, XMP and nested frame metadata, fixes flags and both sizes", () => {
  const bytes = decode(mixedWebp);
  const header = bytes.slice(8, 44);
  header[12] |= 0x2c;
  const frameSize = new DataView(bytes.buffer).getUint32(48, true);
  const frame = chunk("ANMF", pack(bytes.subarray(52, 52 + frameSize), chunk("EXIF", gps)));
  const tagged = chunk("RIFF", pack(header, frame, bytes.subarray(52 + frameSize),
    chunk("XMP ", gps), chunk("EXIF", gps), chunk("ICCP", gps), chunk("priv", pack(gps, [0]))));
  check(tagged, bytes, "image/webp");
});
