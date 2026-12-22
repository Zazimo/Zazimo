import { Buffer } from "node:buffer";
import { inspectAttachmentPhoto } from "../../drafts/event-attachment-upload/photo-preflight.mjs";
import { stripGalleryMetadata } from "../../drafts/event-attachment-upload/photo-privacy.mjs";
import { validateOriginalJpeg } from "../../drafts/event-attachment-upload/photo-jpeg-validation.mjs";

const origin = "https://zazimo.github.io";
const mime = "image/jpeg";
const maxBytes = 500 * 1024; // 512000 bytes = 682668 base64 characters with padding.
const limits = Object.freeze({
  maxSide: 1200, maxPixels: 1440000, maxTotalPixels: 1440000, maxFrames: 1, maxChunks: 64,
});
const uuid = value => typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const allowHeaders = [
  "apikey", "authorization", "content-type", "x-zazimo-event-id", "x-zazimo-request-id", "x-zazimo-caption",
];
const cors = {
  "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "POST",
  "Access-Control-Allow-Headers": allowHeaders.join(", "), "Vary": "Origin",
  "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
};
const reply = (status, data) => Response.json(data, { status, headers: cors });
class Stop extends Error {
  constructor(status, code) { super(code); this.status = status; }
}
function stop(status, code) { throw new Stop(status, code); }
function cancel(stream) {
  if (stream && !stream.locked) void stream.cancel().catch(() => {});
}

function captionOf(headers) {
  const raw = headers.get("x-zazimo-caption") ?? "";
  if (raw.length > 6000 || !/^[a-z0-9.!~*'()_%-]*$/i.test(raw)) stop(400, "invalid_caption");
  let value;
  try { value = decodeURIComponent(raw); } catch { stop(400, "invalid_caption"); }
  if (/\p{Cc}/u.test(value.replace(/[\r\n\t]/g, ""))) stop(400, "invalid_caption");
  value = value.trim() || "📷";
  if ([...value].length > 500) stop(400, "invalid_caption");
  return value;
}

async function read(stream, cap, signal, active) {
  if (!stream) throw Error();
  const reader = stream.getReader(), out = new Uint8Array(cap);
  const abort = () => { void reader.cancel().catch(() => {}); };
  let used = 0, done = false;
  signal.addEventListener("abort", abort, { once: true });
  try {
    while (true) {
      active();
      const chunk = await reader.read();
      active();
      if (chunk.done) { done = true; break; }
      if (chunk.value.byteLength > cap - used) stop(413, "body_too_large");
      out.set(chunk.value, used);
      used += chunk.value.byteLength;
    }
    return out.subarray(0, used);
  } finally {
    signal.removeEventListener("abort", abort);
    if (!done) abort();
    reader.releaseLock();
  }
}

// Narrow the inspected container to one baseline interleaved scan. The Pages
// client sends canvas JPEGs. Progressive frames and restart intervals are out
// of scope here. Edge runtime resource limits bound synchronous codec work.
function baseline(bytes) {
  const invalid = () => stop(422, "invalid_photo");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let channels = 0;
  for (let p = 2; p < bytes.length;) {
    if (bytes[p++] !== 255) invalid();
    const marker = bytes[p++], end = p + view.getUint16(p);
    if (marker === 0xc0) {
      channels = bytes[p + 7];
      if (channels !== 1 && channels !== 3) invalid();
      for (let i = 0; i < channels; i++) {
        const sample = bytes[p + 9 + 3*i];
        if (i === 0 ? ![0x11,0x21,0x12,0x22].includes(sample) : sample !== 0x11) invalid();
      }
    } else if (marker === 0xda) {
      if (!channels || bytes[p + 2] !== channels ||
          bytes[end - 3] !== 0 || bytes[end - 2] !== 63 || bytes[end - 1] !== 0) invalid();
      for (let i = end; i < bytes.length - 2; i++) if (bytes[i] === 255 && bytes[++i] !== 0) invalid();
      if (bytes.at(-2) !== 255 || bytes.at(-1) !== 217) invalid();
      return;
    } else if (![0xdb, 0xc4, 0xe0].includes(marker)) invalid();
    p = end;
  }
  invalid();
}

function sanitize(bytes, deadline, signal) {
  try {
    inspectAttachmentPhoto(bytes, mime, limits);
    const clean = stripGalleryMetadata(bytes, mime);
    baseline(clean);
    validateOriginalJpeg(clean, { limits, memoryMiB: 48, deadline, signal });
    return Buffer.from(clean).toString("base64");
  } catch (e) {
    if (e?.message === "photo_resource_limit") stop(413, "photo_limit");
    if (e?.message === "photo_decode_timeout") stop(408, "photo_timeout");
    stop(422, "invalid_photo");
  }
}

function keyRole(value) {
  if (typeof value !== "string") return null;
  try { return JSON.parse(Buffer.from(value.split(".")[1], "base64url").toString("utf8")).role; }
  catch { return null; }
}

export function createGateway({ url, anon, publishable = "", service, fetchImpl = fetch, timeoutMs = 15000 }) {
  // All destinations and both API credentials come from deployment settings.
  // Never treat unverified client claims as an identity or an entitlement.
  if (!(/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url) ||
        /^http:\/\/supabase_kong_[a-zA-Z0-9._-]+:8000$/.test(url) ||
        ["http://127.0.0.1:54321","http://kong:8000"].includes(url))) throw Error("invalid project URL");
  if (!(keyRole(anon) === "anon" || /^sb_publishable_[\w-]+$/.test(anon))) throw Error("invalid public configuration");
  if (publishable !== "" && !/^sb_publishable_[\w-]+$/.test(publishable)) throw Error("invalid publishable configuration");
  const legacy = keyRole(service) === "service_role";
  if ((!legacy && !/^sb_secret_[\w-]+$/.test(service)) || anon === service) throw Error("invalid service configuration");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) throw Error("invalid timeout");

  let busy = false;
  return async function upload(request) {
    const h = request.headers, path = new URL(request.url);
    const deny = (status, error) => { cancel(request.body); return reply(status,{error}); };
    if (h.get("origin") !== origin) {
      cancel(request.body);
      return Response.json({ error: "origin_denied" }, { status: 403, headers: { "Cache-Control":"no-store", Vary:"Origin" } });
    }
    if (!["/functions/v1/activity-chat-photo","/activity-chat-photo"].includes(path.pathname) ||
        path.search || path.hash) return deny(404, "invalid_photo_path");
    if (request.method === "OPTIONS") {
      const headers = h.get("access-control-request-headers")?.toLowerCase().split(",") || [];
      if (h.get("access-control-request-method") !== "POST" ||
          headers.some(key => !allowHeaders.includes(key.trim()))) return deny(403, "invalid_preflight");
      return new Response(null, { status:204, headers:cors });
    }
    if (request.method !== "POST") return deny(405, "post_required");
    if (busy) return deny(503, "photo_busy");
    busy = true;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, request.signal]);
    const deadline = performance.now() + timeoutMs;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let writing = false;
    function active() {
      if (signal.aborted || performance.now() >= deadline) stop(408, "photo_timeout");
    }
    try {
      const auth = h.get("authorization");
      if (!/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/i.test(auth) || auth.length > 8192 ||
          auth.slice(7) === service || !h.get("apikey") ||
          !(h.get("apikey") === anon || h.get("apikey") === publishable))
        stop(401, "sign_in_required");
      if (h.get("content-type")?.toLowerCase() !== mime || h.has("content-encoding")) stop(415, "invalid_photo_type");
      const length = h.get("content-length");
      if (length !== null && !/^[1-9][0-9]*$/.test(length)) stop(400, "invalid_length");
      if (Number(length) > maxBytes) stop(413, "body_too_large");
      if (!request.body) stop(400, "missing_body");
      const event = h.get("x-zazimo-event-id"), id = h.get("x-zazimo-request-id");
      if (!uuid(event) || !uuid(id)) stop(400, "invalid_request_id");
      const caption = captionOf(h);
      async function provider(endpoint, data) {
        active();
        const signer = endpoint === "/rest/v1/rpc/authorize_event_chat_jpeg";
        const login = endpoint === "/auth/v1/user";
        // A modern secret key belongs only in apikey. Never pass it as a
        // bearer token or pair it with the caller's Authorization header.
        const headers = { apikey: signer ? service : anon };
        if (!signer || legacy) headers.Authorization = signer ? "Bearer " + service : auth;
        if (data) headers["Content-Type"] = "application/json";
        const response = await fetchImpl(url + endpoint, {
          method: data ? "POST" : "GET", headers, redirect: "error", signal,
          body: data ? JSON.stringify(data) : undefined,
        });
        if (signer && response.status !== 200) {
          cancel(response.body);
          stop(503, "photo_unavailable");
        }
        if (!signer && (response.status === 401 || response.status === 403 || (login && response.status === 400))) {
          cancel(response.body);
          if (login || response.status === 401) stop(401, "sign_in_required");
          stop(403, "membership_required");
        }
        let result;
        try {
          const raw = await read(response.body, 65536, signal, active);
          result = JSON.parse(new TextDecoder().decode(raw));
        } catch { throw Error(); }
        active();
        if (response.status === 400 && result?.code === "42501") stop(403, "membership_required");
        if (response.status === 400 && result?.code === "P0001") {
          if (result.message === "chat_photo_limit") stop(409, "chat_photo_limit");
          if (result.message === "Message rate limit reached. Try again shortly." ||
              result.message === "chat_rate_limit") stop(429, "chat_rate_limit");
        }
        if (response.status !== 200 && !(writing && response.status === 201)) throw Error();
        return result;
      }
      const user = await provider("/auth/v1/user");
      if (!uuid(user?.id) || user.role !== "authenticated" || user.is_anonymous === true) stop(401,"sign_in_required");
      const quota = await provider("/rest/v1/rpc/my_event_chat_photo_quota", { p_event_id:event });
      // A retry can itself be the last retained photo. Only the atomic RPC
      // can distinguish such a retry from a new photo when the quota is full.
      if (!Number.isSafeInteger(quota?.used) || quota.used < 0 ||
          ![5,20].includes(quota.max_photos)) stop(403, "membership_required");
      const bytes = await read(request.body, maxBytes, signal, active);
      if (length !== null && bytes.length !== Number(length)) stop(400, "invalid_length");
      const payload = {
        p_event_id:event, p_request_id:id, p_body:caption, p_photo:sanitize(bytes,deadline,signal),
      };
      const proof = await provider("/rest/v1/rpc/authorize_event_chat_jpeg", { ...payload, p_actor:user.id });
      const now = Math.floor(Date.now()/1000);
      if (typeof proof?.mac !== "string" || !/^[a-f0-9]{64}$/.test(proof.mac) ||
          !Number.isSafeInteger(proof.expires) || proof.expires < now || proof.expires > now + 90) throw Error();
      active();
      writing = true;
      const receipt = await provider("/rest/v1/rpc/send_event_chat_photo", {
        ...payload, p_mime:mime, p_mac:proof.mac, p_expires:proof.expires,
      });
      if (!uuid(receipt?.id) || receipt.event_id !== event || receipt.author_id !== user.id) throw Error();
      return reply(201, { id:receipt.id, event_id:event, author_id:user.id });
    } catch (e) {
      if (e instanceof Stop && [401,403,409,429].includes(e.status)) return reply(e.status, { error:e.message });
      if (writing) return reply(502,{ error:"upload_unknown" });
      if (signal.aborted || performance.now() >= deadline) return reply(408, { error:"photo_timeout" });
      if (e instanceof Stop) return reply(e.status, { error:e.message });
      return reply(503, { error:"photo_unavailable" });
    } finally {
      clearTimeout(timer);
      cancel(request.body);
      busy = false;
    }
  };
}
