/* ZAZIMO activity sharing utility. Safe to load as a classic script. */
(function (root) {
  "use strict";
  function activityUrl(id, origin) {
    const base = new URL(origin || root.location.href);
    if (!["http:", "https:"].includes(base.protocol)) throw new TypeError("Invalid URL protocol");
    const eventId = String(id).trim();
    if (!eventId) throw new TypeError("Activity ID is required");
    base.search = "";
    base.hash = "";
    base.searchParams.set("event", eventId);
    return base.toString();
  }
  async function shareActivity(activity, options) {
    const opts = options || {};
    if (!activity || activity.id == null || String(activity.id).trim() === "") {
      throw new TypeError("Activity ID is required");
    }
    const url = activityUrl(activity.id, opts.origin);
    const title = String(activity.title || "Aktivita na ZAZIMO");
    const payload = { title, text: String(activity.description || "").slice(0, 280), url };
    const nav = opts.navigator || root.navigator;
    if (nav && typeof nav.share === "function") {
      try { await nav.share(payload); return { method: "native", url }; }
      catch (error) { if (error && error.name === "AbortError") return { method: "cancelled", url }; }
    }
    if (nav && nav.clipboard && typeof nav.clipboard.writeText === "function") {
      try {
        await nav.clipboard.writeText(url);
        return { method: "clipboard", url };
      } catch (_) {
        // Clipboard access may be blocked on insecure origins or by permissions.
        // Return the URL so the interface can offer manual copying instead.
      }
    }
    return { method: "manual", url };
  }
  function whatsappActivityUrl(activity, options) {
    if (!activity || activity.id == null || String(activity.id).trim() === "") {
      throw new TypeError("Activity ID is required");
    }
    const opts = options || {};
    const url = activityUrl(activity.id, opts.origin);
    const title = String(activity.title || "Aktivita na ZAZIMO").trim();
    const message = [title, url].filter(Boolean).join("\n");
    return "https://wa.me/?text=" + encodeURIComponent(message);
  }
  root.ZazimoActivityShare = Object.freeze({ activityUrl, shareActivity, whatsappActivityUrl });
})(typeof window !== "undefined" ? window : globalThis);
