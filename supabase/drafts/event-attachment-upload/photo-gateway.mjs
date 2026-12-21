// Disposable Deno server candidate. Intentionally restricted to local Supabase.
// No service-role key, client-provided path, signed upload URL or direct fallback.
import { MAX_PHOTO_BYTES } from "./photo-preflight.mjs";
import { prepareAttachmentPhoto } from "./photo-validation.mjs";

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

async function providerJson(response, signal) {
  try {
    const bytes = await readBytes(response.body, null, 64 * 1024, signal);
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    reject(502, "invalid_provider_response");
  }
}

export function createPhotoGateway({ supabaseUrl, apiKey, gate, fetchImpl = fetch }) {
  if (supabaseUrl !== "http://127.0.0.1:54321" || typeof apiKey !== "string" ||
      !apiKey || typeof gate !== "string" || !/^[0-9a-f]{64}$/.test(gate) || gate === apiKey) {
    throw Error("local_photo_configuration_required");
  }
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
      if (route !== "event-photos" || !uuid.test(event) || !name || extra.length ||
          url.search || url.hash || !/^[A-Za-z0-9._-]{1,100}$/.test(name)) {
        reject(400, "invalid_photo_path");
      }
      const mime = mimeTypes.get(name.split(".").pop().toLowerCase());
      if (!name.includes(".") || !mime || request.headers.get("content-type")?.toLowerCase() !== mime ||
          request.headers.has("content-encoding")) reject(415, "invalid_photo_type");
      const raw = request.headers.get("content-length");
      if (raw !== null && !/^(0|[1-9][0-9]*)$/.test(raw)) reject(400, "invalid_length");
      const length = raw === null ? null : Number(raw);
      if (length > MAX_PHOTO_BYTES) reject(413, "body_too_large");
      if (length === 0 || !request.body) reject(400, "missing_body");
      const authorization = request.headers.get("authorization");
      if (!authorization || !/^Bearer [A-Za-z0-9._~-]{1,8192}$/i.test(authorization)) {
        reject(401, "sign_in_required");
      }

      // Never pass through cookies, upsert flags, alternate credentials or
      // incoming gate values. Only Storage receives the private gate header.
      const userHeaders = { apikey: apiKey, Authorization: authorization };
      async function lookup(path, auth = false) {
        active();
        const response = await fetchImpl(supabaseUrl + path, {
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
      if (!uuid.test(user?.id) || user.role !== "authenticated" || user.is_anonymous === true) {
        reject(401, "sign_in_required");
      }
      const owner = await lookup("/rest/v1/events?select=id,organizer_id&id=eq." + event + "&limit=1");
      if (!Array.isArray(owner) || owner.length !== 1 || owner[0]?.id !== event) reject(403, "membership_required");
      if (owner[0].organizer_id !== user.id) {
        const rows = await lookup("/rest/v1/event_participants?select=event_id,user_id&event_id=eq." +
          event + "&user_id=eq." + user.id + "&limit=1");
        if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.event_id !== event ||
            rows[0]?.user_id !== user.id) reject(403, "membership_required");
      }

      active();
      const bytes = await readBytes(request.body, length, MAX_PHOTO_BYTES, signal);
      active();
      const photo = await prepareAttachmentPhoto(bytes, mime, {
        limits, deadline: Math.min(deadline, performance.now() + 15_000),
        signal, memoryMiB: 64, maxInflatedBytes: 64 * 1024 * 1024,
      });
      const path = event + "/" + user.id + "/" + crypto.randomUUID() + "-" + name;
      const key = "event-attachments/" + path;
      // The user's own token keeps the final Storage membership check intact.
      // Once dispatched the result may be unknown. Never retry a write here.
      active();
      writing = true;
      const stored = await fetchImpl(supabaseUrl + "/storage/v1/object/" + key, {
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
