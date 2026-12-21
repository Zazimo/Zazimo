// Build only the web assets for an isolated rehearsal. Never rewrite the
// checked-in index or copy the checkout to an HTTP document root.
import { readFile, mkdir, writeFile, rm, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkPublicKey, checkStagingProject, liveRef } from "./staging-project.mjs";
import { stagingConfig } from "../../tests/integration/staging-config.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const loopback = "https://127.0.0.1:54989";
const client = "supabase/drafts/event-attachment-upload/";
const files = [
  "index.html", "activity-photo-preview.js", "homepage-shortcuts.js",
  "manifest.webmanifest", "zazimo-icon.svg", "data/interest-catalog.json",
  "push-worker.js", "push-config.json",
  ...["gallery-photo-client.mjs", "photo-preflight.mjs", "photo-privacy.mjs"].map(name => client + name),
];

function checkOrigin(origin) {
  const reject = () => { throw Error("Dedicated HTTPS staging origin required"); };
  if (typeof origin !== "string" || !URL.canParse(origin)) reject();
  const url = new URL(origin);
  const host = url.hostname;
  if (url.protocol !== "https:" || url.origin !== origin || url.port === "0" ||
      host.length > 253 || !/\.[a-z]{2,}$/.test(host) ||
      /(^|\.)(github\.io|supabase\.co|localhost)$/.test(host) ||
      !host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) reject();
}

function replaceSetting(page, name, value) {
  const pattern = new RegExp('const ' + name + '="[^"]*";', "g");
  if (page.match(pattern)?.length !== 1) throw Error("Missing or repeated browser setting");
  return page.replace(pattern, () => "const " + name + "=" + JSON.stringify(value) + ";");
}

async function emit(output, origin, api, key) {
  const destination = join(await realpath(dirname(resolve(output))), basename(resolve(output)));
  if (destination.startsWith(root)) throw Error("Build outside the source checkout");
  const assets = new Map();
  let originalKey;
  for (const file of files) {
    const source = join(root, file);
    if (await realpath(source) !== source) throw Error("Unexpected browser asset link");
    let text = await readFile(source, "utf8");
    if (file === "index.html") {
      if (text.match(/const eventPhotoGatewayEnabled=/g)?.length !== 1 ||
          !text.includes('const eventPhotoGatewayEnabled=false;') ||
          !text.includes('const eventChatPhotoGatewayOrigin="";')) throw Error("Expected disabled default settings");
      originalKey = text.match(/const KEY="([^"]+)";/)?.[1];
      if (!originalKey) throw Error("Missing browser credential");
      text = replaceSetting(text, "API", api);
      text = replaceSetting(text, "KEY", key);
      text = replaceSetting(text, "eventChatPhotoGatewayOrigin", origin);
    }
    // Only the two replaced settings may refer to a Supabase host or key.
    const rest = file === "index.html"
      ? text.replace('const API="' + api + '";', "").replace('const KEY="' + key + '";', "")
      : text;
    if (text.includes(liveRef) || text.includes(originalKey) || text.includes("sb_secret_") ||
        /\.supabase\.co\b|sb_publishable_/i.test(rest))
      throw Error("Unexpected live project or private credential in staging asset");
    assets.set(file, text);
  }
  await mkdir(destination, { mode: 0o700 });
  try {
    for (const [file, text] of assets) {
      const path = join(destination, "Zazimo", file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text, { flag: "wx" });
    }
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
}

export async function buildStaging(output, env = process.env) {
  // URL parsing errors can include the raw value, including embedded credentials.
  let config;
  try { config = stagingConfig(env); }
  catch { throw Error("Invalid or disabled staging configuration"); }
  const { url, key } = config;
  checkStagingProject(env.ZAZIMO_STAGING_PROJECT_REF, url, key);
  if (![url, url + "/"].includes(env.ZAZIMO_STAGING_URL)) throw Error("Use the exact staging URL");
  const origin = env.ZAZIMO_CHAT_STAGING_ORIGIN;
  checkOrigin(origin);
  await emit(output, origin, url, key);
}

// The disposable nginx fixture proxies only the two local chat read endpoints.
export async function buildLoopback(output, anon) {
  checkPublicKey(anon);
  await emit(output, loopback, loopback, anon);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw Error("Provide one new output directory");
  await buildStaging(process.argv[2]);
}
