// Deployment identity. This is a fingerprint of a browser-visible key,
// never a server secret. A key rotation requires a reviewed pin update.
import { createHash } from "node:crypto";

export const liveRef = "yurqbwylqbzuvpgdcyvv";

export function isLivePublicKey(value) {
  return typeof value === "string" && /^sb_publishable_[A-Za-z0-9_-]{1,8100}$/.test(value) &&
    createHash("sha256").update(value).digest("hex") === "ec1d84dbe1ada4ca08570630c844a653df88ff3647f6ea176cdfff757d825f29";
}

export function checkOrigin(origin) {
  const reject = () => { throw Error("Dedicated HTTPS origin required"); };
  if (typeof origin !== "string" || !URL.canParse(origin)) reject();
  const url = new URL(origin);
  const host = url.hostname;
  if (url.protocol !== "https:" || url.origin !== origin || url.port === "0" ||
      host.length > 253 || !/\.[a-z]{2,}$/.test(host) ||
      /(^|\.)(github\.io|supabase\.co|localhost)$/.test(host) ||
      !host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) reject();
}

function checkProject(config, project, origin) {
  if (project !== liveRef || !config || Object.keys(config).length !== 3 ||
      config.origin !== origin || config.api !== "https://" + liveRef + ".supabase.co" ||
      !isLivePublicKey(config.key)) throw Error("Unexpected release configuration");
}

export function checkRelease(config, project, origin) {
  checkOrigin(origin);
  checkProject(config, project, origin);
}

// Pages is an option only for the static reader. Never accept it as an
// upload host, and never allow a different Pages organization here.
export function checkReader(config, project, origin) {
  if (origin !== "https://zazimo.github.io") checkOrigin(origin);
  checkProject(config, project, origin);
}
