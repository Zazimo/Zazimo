// Only staging and disposable loopback settings are accepted here.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkPublicKey, checkStagingProject, liveRef } from "./staging-project.mjs";
import { checkOrigin } from "./project.mjs";
import { files, replaceSetting, sourceText, writeTree } from "./assets.mjs";
import { stagingConfig } from "../../tests/integration/staging-config.mjs";

const loopback = "https://127.0.0.1:54989";
async function webAssets(origin, api, key, reader = false) {
  const assets = new Map();
  let originalKey;
  for (const file of files) {
    let text = await sourceText(file);
    if (file === "index.html") {
      if (text.match(/const eventPhotoGatewayEnabled=/g)?.length !== 1 ||
          !text.includes('const eventPhotoGatewayEnabled=false;') ||
          !text.includes('const eventChatPhotoGatewayOrigin="";') ||
          !text.includes('const eventChatPhotoReaderOrigin="";') ||
          text.match(/const eventChatPhoto(?:Gateway|Reader)Origin=/g)?.length !== 2) throw Error("Expected disabled default settings");
      originalKey = text.match(/const KEY="([^"]+)";/)?.[1];
      if (!originalKey) throw Error("Missing browser credential");
      text = replaceSetting(text, "API", api);
      text = replaceSetting(text, "KEY", key);
      text = replaceSetting(text, reader ? "eventChatPhotoReaderOrigin" : "eventChatPhotoGatewayOrigin", origin);
    }
    // Only the two replaced settings may refer to a Supabase host or key.
    const rest = file === "index.html"
      ? text.replace('const API="' + api + '";', "").replace('const KEY="' + key + '";', "")
      : text;
    if (text.includes(liveRef) || text.includes(originalKey) || text.includes("sb_secret_") ||
        /\.supabase\.co\b|sb_publishable_/i.test(rest))
      throw Error("Unexpected live project or private credential in staging asset");
    assets.set("Zazimo/" + file, text);
  }
  return assets;
}

export async function stagingWeb(env) {
  // URL parsing errors can include the raw value, including embedded credentials.
  if ("ZAZIMO_CHAT_READER_ORIGIN" in env) throw Error("Unexpected reader origin in staging");
  let config;
  try { config = stagingConfig(env); }
  catch { throw Error("Invalid or disabled staging configuration"); }
  const { url, key } = config;
  checkStagingProject(env.ZAZIMO_STAGING_PROJECT_REF, url, key);
  if (![url, url + "/"].includes(env.ZAZIMO_STAGING_URL)) throw Error("Use the exact staging URL");
  const origin = env.ZAZIMO_CHAT_STAGING_ORIGIN;
  checkOrigin(origin);
  return { config: { origin, api: url, key }, assets: await webAssets(origin, url, key) };
}

export async function buildStaging(output, env = process.env) {
  const { assets } = await stagingWeb(env);
  await writeTree(output, assets);
}

// Loopback fixtures explicitly allow only the local endpoints required by the test.
export async function buildLoopback(output, anon) {
  checkPublicKey(anon);
  await writeTree(output, await webAssets(loopback, loopback, anon));
}

// Separate loopback-only listener with no upload route.
export async function buildLoopbackReader(output, anon) {
  checkPublicKey(anon);
  const local = "https://127.0.0.1:54990";
  await writeTree(output, await webAssets(local, local, anon, true));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw Error("Provide one new output directory");
  await buildStaging(process.argv[2]);
}
