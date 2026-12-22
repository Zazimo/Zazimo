// The disposable gallery gateway is loopback-only. The separate chat service
// signs a single verified message and never receives Storage permissions.
import { MAX_PHOTO_BYTES } from "./photo-preflight.mjs";
import { prepareGalleryUpload } from "./photo-validation.mjs";
import { Buffer } from "node:buffer";

const MAX_CHAT_BYTES = 1_572_864;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const mimeTypes = new Map([
  ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"], ["png", "image/png"], ["webp", "image/webp"],
]);
const limits = Object.freeze({
  maxSide: 8192, maxPixels: 8_000_000, maxTotalPixels: 8_000_000, maxFrames: 64, maxChunks: 1024,
});
const reply = (status, data) => Response.json(data, {
  status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});
class Rejection extends Error {
  constructor(status, code) { super(code); this.status = status; }
}
function reject(status, code) { throw new Rejection(status, code); }
function chatFields(headers) {
  const requestId = headers.get("x-zazimo-request-id");
  if (!uuid.test(requestId)) reject(400, "invalid_request_id");
  const raw = headers.get("x-zazimo-caption") ?? "";
  // Bound the ASCII header before decoding. The UI offers 500 Unicode
  // characters even when every scalar consumes twelve encoded bytes.
  if (raw.length > 6_000 || !/^[a-z0-9.!~*'()_%-]*$/i.test(raw)) reject(400, "invalid_caption");
  let caption;
  try { caption = decodeURIComponent(raw); }
  catch { reject(400, "invalid_caption"); }
  if (/\p{Cc}/u.test(caption.replace(/[\r\n\t]/g, ""))) reject(400, "invalid_caption");
  caption = caption.trim() || "📷";
  if ([...caption].length > 500) reject(400, "invalid_caption");
  return { requestId, caption };
}
function cancel(stream) {
  if (stream && !stream.locked) void stream.cancel().catch(() => {});
}

// Bound actual bytes, including requests without Content-Length. Grow a single
// accumulator geometrically instead of retaining arbitrary numbers of chunks.
async function readBytes(stream, declared, max, signal) {
  if (!stream) reject(400, "missing_body");
  const reader = stream.getReader();
  const stop = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", stop, { once: true });
  let bytes = new Uint8Array(0), used = 0, done = false;
  try {
    while (true) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) { done = true; break; }
      const value = chunk.value;
      if (!(value instanceof Uint8Array)) reject(400, "invalid_body");
      const next = used + value.byteLength;
      if (next > max) reject(413, "body_too_large");
      if (declared !== null && next > declared) reject(400, "length_mismatch");
      if (next > bytes.length) {
        const capacity = Math.min(declared ?? max, Math.max(next, bytes.length * 2, 4096));
        const grown = new Uint8Array(capacity);
        grown.set(bytes.subarray(0, used));
        bytes = grown;
      }
      bytes.set(value, used);
      used = next;
    }
    if (declared !== null && used !== declared) reject(400, "length_mismatch");
    return bytes.subarray(0, used);
  } finally {
    signal.removeEventListener("abort", stop);
    if (!done) stop();
    reader.releaseLock();
  }
}

// A transport or adapter may fail to settle even after its signal aborts.
// Release the single-request gate at the deadline, and discard late bodies.
function fetchUntilAbort(fetchImpl, target, options) {
  const signal = options.signal;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    Promise.resolve().then(() => {
      signal.throwIfAborted();
      return fetchImpl(target, options);
    }).then(response => {
      signal.removeEventListener("abort", stop);
      if (signal.aborted) {
        cancel(response.body);
        reject(signal.reason);
      } else resolve(response);
    }, error => {
      signal.removeEventListener("abort", stop);
      reject(error);
    });
  });
}

async function providerJson(response, signal) {
  try {
    const bytes = await readBytes(response.body, null, 64 * 1024, signal);
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    reject(502, "invalid_provider_response");
  }
}

export function createPhotoGateway({ supabaseUrl, apiKey, gate, fetchImpl = fetch }) {
  // Even a disposable gateway must not be configured with a service-role
  // credential. Use the same public-key guard as the signed chat service.
  if (supabaseUrl !== "http://127.0.0.1:54321" || !isPublicKey(apiKey) ||
      typeof gate !== "string" || !/^[0-9a-f]{64}$/.test(gate) || gate === apiKey) {
    throw Error("local_photo_configuration_required");
  }
  return createHandler({ supabaseUrl, apiKey, gate, fetchImpl });
}

const jwt = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
function isPublicKey(value) {
  if (typeof value !== "string" || value.length > 8192) return false;
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(value)) return true;
  // Configuration guard for legacy anon keys (including the local CLI).
  // Never authorize the caller from locally parsed claims. Auth validates it.
  if (!jwt.test(value)) return false;
  try {
    return JSON.parse(Buffer.from(value.split(".")[1], "base64url").toString("utf8"))?.role === "anon";
  } catch { return false; }
}

const utf8 = new TextEncoder();
async function digestText(text) {
  return Buffer.from(await crypto.subtle.digest("SHA-256", utf8.encode(text))).toString("hex");
}

export function createChatPhotoService({ supabaseUrl, apiKey, signingKey, fetchImpl = fetch }) {
  if (typeof supabaseUrl !== "string" || (supabaseUrl !== "http://127.0.0.1:54321" &&
      !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(supabaseUrl)) ||
      !isPublicKey(apiKey) || typeof signingKey !== "string" || !/^[a-f0-9]{64}$/.test(signingKey)) {
    throw Error("chat_photo_configuration_required");
  }
  const key = crypto.subtle.importKey("raw", Buffer.from(signingKey, "hex"),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  async function sign(actor, data) {
    // Hash the UTF-8 base64 string exactly as the RPC receives it. Only
    // canonical UUIDs, numbers, MIME and hex digests cross field boundaries.
    const expires = Math.floor(Date.now() / 1000) + 60;
    const text = ["zazimo-chat-v1", actor, data.p_event_id, data.p_request_id, expires,
      await digestText(data.p_body), data.p_mime, await digestText(data.p_photo)].join("\n");
    const mac = await crypto.subtle.sign("HMAC", await key, utf8.encode(text));
    return { p_expires: expires, p_mac: Buffer.from(mac).toString("hex") };
  }
  return createHandler({ supabaseUrl, apiKey, sign, fetchImpl });
}

function createHandler({ supabaseUrl, apiKey, gate, sign, fetchImpl }) {
  // One handler per server. Keep slow readers and decoders out of a wait queue.
  let busy = false;
  return async function upload(request) {
    if (busy) {
      cancel(request.body);
      return reply(503, { error: "photo_busy" });
    }
    busy = true;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(60_000)]);
    const deadline = performance.now() + 60_000;
    let writing = false;
    function active() {
      signal.throwIfAborted();
      if (performance.now() >= deadline) reject(408, "photo_timeout");
    }
    try {
      if (request.method !== "POST") reject(405, "post_required");
      const url = new URL(request.url);
      const [, route, event, name, ...extra] = url.pathname.split("/");
      const chat = route === "event-chat-photos";
      if ((!chat && (sign || route !== "event-photos")) || !uuid.test(event) || !name || extra.length ||
          url.search || url.hash || !/^[A-Za-z0-9._-]{1,100}$/.test(name)) {
        reject(400, "invalid_photo_path");
      }
      const mime = mimeTypes.get(name.split(".").pop().toLowerCase());
      if (!name.includes(".") || !mime || request.headers.get("content-type")?.toLowerCase() !== mime ||
          request.headers.has("content-encoding")) reject(415, "invalid_photo_type");
      const raw = request.headers.get("content-length");
      if (raw !== null && !/^(0|[1-9][0-9]*)$/.test(raw)) reject(400, "invalid_length");
      const length = raw === null ? null : Number(raw);
      const max = chat ? MAX_CHAT_BYTES : MAX_PHOTO_BYTES;
      if (length > max) reject(413, "body_too_large");
      if (length === 0 || !request.body) reject(400, "missing_body");
      const authorization = request.headers.get("authorization");
      if (!authorization || !/^Bearer [A-Za-z0-9._~-]{1,8192}$/i.test(authorization) ||
          (sign && !jwt.test(authorization.slice(7)))) {
        reject(401, "sign_in_required");
      }

      // Never pass through cookies, upsert flags, alternate credentials or
      // incoming proof values. Only the disposable gateway uses a gate header.
      const message = chat ? chatFields(request.headers) : null;
      const userHeaders = { apikey: apiKey, Authorization: authorization };
      async function lookup(path, auth = false) {
        active();
        const response = await fetchUntilAbort(fetchImpl, supabaseUrl + path, {
          headers: userHeaders, redirect: "error", signal,
        });
        if (response.status !== 200) {
          cancel(response.body);
          if (response.status === 401 || (auth && [400, 403].includes(response.status))) reject(401, "sign_in_required");
          if (response.status === 403) reject(403, "membership_required");
          reject(502, "authorization_unavailable");
        }
        return providerJson(response, signal);
      }
      const user = await lookup("/auth/v1/user", true);
      if (typeof user?.id !== "string" || !uuid.test(user.id) || user.role !== "authenticated" || user.is_anonymous === true) {
        reject(401, "sign_in_required");
      }
      const owner = await lookup("/rest/v1/events?select=id,organizer_id&id=eq." + event + "&limit=1");
      if (!Array.isArray(owner) || owner.length !== 1 || owner[0]?.id !== event) reject(403, "membership_required");
      if (owner[0].organizer_id !== user.id) {
        const filter = "?select=event_id,user_id&event_id=eq." + event + "&user_id=eq." + user.id + "&limit=1";
        let rows = await lookup("/rest/v1/event_participants" + filter);
        // Coordinators may use activity chat without joining as participants.
        // Never reinterpret a malformed reply or broaden gallery access.
        if (chat && Array.isArray(rows) && rows.length === 0) {
          rows = await lookup("/rest/v1/event_coordinators" + filter);
        }
        if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.event_id !== event ||
            rows[0]?.user_id !== user.id) reject(403, "membership_required");
      }

      active();
      const bytes = await readBytes(request.body, length, max, signal);
      active();
      const photo = await prepareGalleryUpload(bytes, mime, {
        limits, deadline: Math.min(deadline, performance.now() + 15_000),
        signal, memoryMiB: 64, maxInflatedBytes: 64 * 1024 * 1024,
      });
      if (message) {
        // The chat RPC inserts the message and its private image together.
        // Never publish a gallery object on this path, even if the RPC fails.
        if (photo.body.size > max) reject(413, "body_too_large");
        const data = {
          p_event_id: event, p_request_id: message.requestId, p_body: message.caption,
          p_mime: photo.metadata.mime, p_photo: Buffer.from(await photo.body.arrayBuffer()).toString("base64"),
        };
        const headers = { ...userHeaders, "Content-Type": "application/json" };
        if (sign) Object.assign(data, await sign(user.id, data));
        else headers["x-zazimo-photo-gate"] = gate;
        const body = JSON.stringify(data);
        active();
        writing = true;
        const response = await fetchUntilAbort(fetchImpl, supabaseUrl + "/rest/v1/rpc/send_event_chat_photo", {
          method: "POST", redirect: "error", signal, body, headers,
        });
        if (response.status === 401 || response.status === 403) {
          cancel(response.body);
          reject(response.status, response.status === 401 ? "sign_in_required" : "membership_required");
        }
        const result = await providerJson(response, signal);
        active();
        if (response.status === 400 && result?.code === "42501") reject(403, "membership_required");
        if (response.status === 400 && result?.code === "P0001" && result.message === "chat_photo_limit") {
          return reply(409, { error: "chat_photo_limit" });
        }
        // Only this database exception establishes that the transaction rolled
        // back. A proxy's HTTP 429 can still leave delivery unconfirmed.
        if (response.status === 400 && result?.code === "P0001" &&
            result.message === "Message rate limit reached. Try again shortly.") {
          return reply(429, { error: "chat_rate_limit" });
        }
        if (![200, 201].includes(response.status) || typeof result?.id !== "string" ||
            !uuid.test(result.id) || result.event_id !== event || result.author_id !== user.id) {
          reject(502, "upload_unknown");
        }
        return reply(201, { id: result.id, event_id: event, author_id: user.id });
      }
      const path = event + "/" + user.id + "/" + crypto.randomUUID() + "-" + name;
      const key = "event-attachments/" + path;
      // The user's own token keeps the final Storage membership check intact.
      // Once dispatched the result may be unknown. Never retry a write here.
      active();
      writing = true;
      const stored = await fetchUntilAbort(fetchImpl, supabaseUrl + "/storage/v1/object/" + key, {
        method: "POST", redirect: "error", signal, body: photo.body,
        headers: { ...userHeaders, "Content-Type": photo.metadata.mime,
          "x-upsert": "false", "x-zazimo-photo-gate": gate },
      });
      if (stored.status === 401 || stored.status === 403) {
        cancel(stored.body);
        reject(stored.status, stored.status === 401 ? "sign_in_required" : "storage_denied");
      }
      const result = await providerJson(stored, signal);
      active();
      if (stored.status === 400 &&
          (String(result?.statusCode) === "403" || result?.error === "AccessDenied")) {
        reject(403, "storage_denied");
      }
      if (![200, 201].includes(stored.status) || result?.Key !== key) reject(502, "upload_unknown");
      return reply(201, { path });
    } catch (error) {
      if (writing && !(error instanceof Rejection && [401, 403].includes(error.status))) {
        return reply(502, { error: "upload_unknown" });
      }
      if (signal.aborted || error?.message === "photo_decode_timeout") return reply(408, { error: "photo_timeout" });
      if (error instanceof Rejection) return reply(error.status, { error: error.message });
      if (error?.message === "photo_resource_limit") return reply(413, { error: "photo_limit" });
      if (["photo_size", "photo_mime", "photo_structure", "photo_decode_invalid"].includes(error?.message)) {
        return reply(422, { error: "invalid_photo" });
      }
      return reply(503, { error: "photo_unavailable" });
    } finally {
      if (!request.bodyUsed) cancel(request.body);
      busy = false;
    }
  };
}
