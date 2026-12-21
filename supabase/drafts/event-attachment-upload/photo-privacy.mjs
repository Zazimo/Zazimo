// Call only after inspectAttachmentPhoto has bounded and verified the source
// container. Fully validate the returned image before authorizing any write.
// Preserve compressed image data, not EXIF, profiles, comments or thumbnails.
// No guarantees for information embedded in the pixels or codec bitstream.
export function stripGalleryMetadata(bytes, mime) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Uint8Array(bytes.length);
  const result = new DataView(out.buffer);
  const tag = p => String.fromCharCode(bytes[p], bytes[p + 1], bytes[p + 2], bytes[p + 3]);
  const invalid = () => { throw Error("photo_structure"); };
  let used = 0;
  function copy(start, end) {
    if (end > bytes.length || end < start) invalid();
    out.set(bytes.subarray(start, end), used);
    used += end - start;
  }

  if (mime === "image/png") {
    copy(0, 8);
    const keep = new Set(["IHDR", "PLTE", "IDAT", "IEND", "acTL", "fcTL", "fdAT"]);
    const sizes = new Map([["sRGB", 1], ["gAMA", 4], ["cHRM", 32], ["cICP", 4]]);
    let palette = 0;
    for (let p = 8; p < bytes.length;) {
      const length = view.getUint32(p), type = tag(p + 4), end = p + 12 + length;
      if (type === "PLTE") palette = length / 3;
      if (type === "tRNS") {
        const color = bytes[25];
        if (!(color === 0 && length === 2 || color === 2 && length === 6 ||
              color === 3 && length > 0 && length <= palette)) invalid();
        copy(p, end);
      } else if (keep.has(type) || sizes.get(type) === length) {
        copy(p, end); // CRC covers only this chunk and stays valid.
      }
      p = end;
    }
  } else if (mime === "image/webp") {
    copy(0, 12);
    function chunks(p, limit, frame) {
      while (p < limit) {
        const type = tag(p), length = view.getUint32(p + 4, true);
        const end = p + 8 + length, next = end + (length & 1);
        if (next > limit) invalid();
        if (type === "VP8 " || type === "VP8L" || type === "ALPH" || (!frame && type === "ANIM")) {
          copy(p, next);
        } else if (!frame && type === "VP8X") {
          const start = used;
          copy(p, next);
          out[start + 8] &= 0x12; // Keep alpha and animation only.
        } else if (!frame && type === "ANMF") {
          const start = used;
          copy(p, p + 24); // Chunk header and 16-byte frame control.
          chunks(p + 24, end, true);
          result.setUint32(start + 4, used - start - 8, true);
        }
        p = next;
      }
    }
    chunks(12, bytes.length, false);
    result.setUint32(4, used - 8, true);
  } else if (mime === "image/jpeg") {
    copy(0, 2);
    let p = 2;
    while (p < bytes.length) {
      const start = p;
      if (bytes[p] !== 0xff) invalid();
      while (bytes[p] === 0xff) p++;
      const marker = bytes[p++];
      if (marker === 0xd9) {
        copy(start, p);
        break;
      }
      const length = view.getUint16(p), end = p + length;
      if (length < 2 || end > bytes.length) invalid();
      const jfif = marker === 0xe0 && length === 16 && tag(p + 2) === "JFIF" &&
        bytes[p + 6] === 0 && bytes[p + 7] === 1 && bytes[p + 8] <= 2 && bytes[p + 9] <= 2 &&
        view.getUint16(p + 10) && view.getUint16(p + 12) && !bytes[p + 14] && !bytes[p + 15];
      if (jfif || [0xc0, 0xc1, 0xc2, 0xc4, 0xda, 0xdb, 0xdd].includes(marker)) copy(start, end);
      p = end;
      if (marker !== 0xda) continue;
      // Preserve stuffed FF bytes and restart markers inside each entropy
      // scan. An APP or COM segment can also occur between progressive scans.
      while (p < bytes.length) {
        if (bytes[p] !== 0xff) { p++; continue; }
        const mark = p;
        while (bytes[p] === 0xff) p++;
        if (bytes[p] === 0 || (bytes[p] >= 0xd0 && bytes[p] <= 0xd7)) { p++; continue; }
        p = mark;
        break;
      }
      copy(end, p);
    }
  } else {
    throw Error("photo_mime");
  }
  return out.subarray(0, used);
}
