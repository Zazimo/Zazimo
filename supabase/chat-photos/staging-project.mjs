// Configuration checks for the staging build and Deno entry point. User
// authorization still belongs to Supabase Auth and the database policies.
import { Buffer } from "node:buffer";

import { liveRef, isLivePublicKey } from "./project.mjs";
export { liveRef };

export function checkPublicKey(key, project) {
  if (typeof key === "string" && key.length <= 8192 && !isLivePublicKey(key)) {
    if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key) && !key.includes("sb_secret_")) return;
    if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key)) {
      try {
        const claims = JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString("utf8"));
        if (claims.role === "anon" && claims.ref !== liveRef &&
            (project === undefined || claims.ref === project)) return;
      } catch { /* Never log the supplied credential. */ }
    }
  }
  throw Error("Staging public API key required");
}

export function checkStagingProject(ref, api, key) {
  if (typeof ref !== "string" || !/^[a-z0-9]{20}$/.test(ref) || ref === liveRef ||
      api !== "https://" + ref + ".supabase.co") throw Error("Dedicated staging project required");
  checkPublicKey(key, ref);
}
