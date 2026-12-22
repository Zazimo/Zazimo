// Browser only. No account data, upload URLs or server credentials.
import { inspectAttachmentPhoto, MAX_PHOTO_BYTES } from "./photo-preflight.mjs";
import { stripGalleryMetadata } from "./photo-privacy.mjs";

const sourceLimits = {
  maxPixels: 52_000_000, maxSide: 12288, maxFrames: 64, maxChunks: 4096, maxTotalPixels: 52_000_000,
};
const outputLimits = {
  maxPixels: 8_000_000, maxSide: 8192, maxFrames: 64, maxChunks: 1024, maxTotalPixels: 8_000_000,
};
const mimeFor = new Map([
  ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"], ["png", "image/png"], ["webp", "image/webp"],
]);
const extension = new Map([["image/webp", "webp"], ["image/png", "png"], ["image/jpeg", "jpg"]]);
const check = signal => {
  if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
};
const encode = (canvas, type) => new Promise(resolve => canvas.toBlob(resolve, type, 0.85));
const MAX_CHAT_BYTES = 500 * 1024;
function scaledCanvas(source, width, height, scale) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d", { alpha: true });
  if (!context) throw Error("photo_unavailable");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}
let processing = false;

export async function compressGalleryPhoto(file, signal, forChat = false) {
  check(signal);
  if (processing) throw Error("photo_busy");
  if (!(file instanceof File) || !file.size || file.size > MAX_PHOTO_BYTES) throw Error("photo_limit");
  const dot = file.name.lastIndexOf(".");
  const mime = mimeFor.get(file.name.slice(dot + 1).toLowerCase());
  if (dot < 0 || !mime) throw Error("invalid_photo");
  const limit = forChat ? MAX_CHAT_BYTES : MAX_PHOTO_BYTES;
  processing = true;
  let bitmap, canvas;
  try {
    let source = new Uint8Array(await file.arrayBuffer());
    check(signal);
    const info = inspectAttachmentPhoto(source, mime, sourceLimits);
    if (info.animated) {
      // A canvas only draws one frame. Preserve the compressed frames, stripping
      // private metadata before upload. The server verifies every frame.
      inspectAttachmentPhoto(source, mime, outputLimits);
      const clean = stripGalleryMetadata(source, mime);
      check(signal);
      if (clean.byteLength > limit) throw Error("photo_limit");
      return new File([clean], file.name, { type: mime });
    }
    source = null;
    // Decode the original with its orientation before removing EXIF. The
    // resulting raster is upright even when the file carried a rotation tag.
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    check(signal);
    const w = bitmap.width, h = bitmap.height;
    if (!((w === info.width && h === info.height) || (w === info.height && h === info.width))) {
      throw Error("invalid_photo");
    }
    let scale = Math.min(1, (forChat ? 1200 : 2048) / Math.max(w, h));
    canvas = scaledCanvas(bitmap, w, h, scale);
    bitmap.close();
    bitmap = null;
    let blob;
    for (let attempt = 0; ; attempt++) {
      check(signal);
      blob = await encode(canvas, "image/webp");
      check(signal);
      // Browsers without a WebP encoder return PNG. Keep transparency for
      // PNG/WebP sources and use JPEG for opaque camera photos in this case.
      if (blob?.type === "image/png" && mime === "image/jpeg") {
        blob = await encode(canvas, "image/jpeg");
        check(signal);
      }
      if (!blob?.size || !extension.has(blob.type)) throw Error("photo_unavailable");
      if (blob.size <= limit) break;
      if (!forChat || attempt >= 2) throw Error("photo_limit");
      // Estimate a smaller pixel area from the measured bytes, leaving room
      // for codec variation. Resize the existing raster, never the lossy file.
      scale *= Math.min(0.85, 0.92 * Math.sqrt(limit / blob.size));
      const smaller = scaledCanvas(canvas, w, h, scale);
      canvas.width = canvas.height = 0;
      canvas = smaller;
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    check(signal);
    const output = inspectAttachmentPhoto(bytes, blob.type, outputLimits);
    if (output.animated || output.width !== canvas.width || output.height !== canvas.height) throw Error("invalid_photo");
    const clean = stripGalleryMetadata(bytes, blob.type);
    if (clean.byteLength > limit) throw Error("photo_limit");
    const name = (file.name.slice(0, dot) || "photo") + "." + extension.get(blob.type);
    return new File([clean], name, { type: blob.type });
  } catch (error) {
    check(signal);
    if (error?.message === "photo_resource_limit") throw Error("photo_limit");
    if (["photo_unavailable", "photo_limit"].includes(error?.message)) throw error;
    throw Error("invalid_photo");
  } finally {
    bitmap?.close();
    if (canvas) canvas.width = canvas.height = 0;
    processing = false;
  }
}
