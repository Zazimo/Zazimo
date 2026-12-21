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
let processing = false;

export async function compressGalleryPhoto(file, signal) {
  check(signal);
  if (processing) throw Error("photo_busy");
  if (!(file instanceof File) || !file.size || file.size > MAX_PHOTO_BYTES) throw Error("photo_limit");
  const dot = file.name.lastIndexOf(".");
  const mime = mimeFor.get(file.name.slice(dot + 1).toLowerCase());
  if (dot < 0 || !mime) throw Error("invalid_photo");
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
    const scale = Math.min(1, 2048 / Math.max(w, h));
    canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const context = canvas.getContext("2d", { alpha: true });
    if (!context) throw Error("photo_unavailable");
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    bitmap = null;
    check(signal);
    let blob = await encode(canvas, "image/webp");
    check(signal);
    // Browsers without a WebP encoder return PNG. Keep transparency for
    // PNG/WebP sources and use JPEG for opaque camera photos in this case.
    if (blob?.type === "image/png" && mime === "image/jpeg") {
      blob = await encode(canvas, "image/jpeg");
      check(signal);
    }
    if (!blob?.size || !extension.has(blob.type)) throw Error("photo_unavailable");
    if (blob.size > MAX_PHOTO_BYTES) throw Error("photo_limit");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    check(signal);
    const output = inspectAttachmentPhoto(bytes, blob.type, outputLimits);
    if (output.animated || output.width !== canvas.width || output.height !== canvas.height) throw Error("invalid_photo");
    const clean = stripGalleryMetadata(bytes, blob.type);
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
