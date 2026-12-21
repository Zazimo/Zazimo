// Prepare a new offline release. No network, migration, signing or publishing.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkReader, checkRelease, liveRef } from "./project.mjs";
import { files, replaceSetting, sourceText, writeTree } from "./assets.mjs";

const modules = [
  "chat-photos/project.mjs", "chat-photos/serve-release.mjs",
  ...["gateway", "preflight", "validation", "validation-worker", "privacy",
      "jpeg-validation", "png-validation", "webp-validation"]
    .map(name => "drafts/event-attachment-upload/photo-" + name + ".mjs"),
];

export async function releaseWeb(env, reader) {
  // A build process never needs to hold the runtime signing key or DB access.
  if (Object.keys(env).some(name => name.startsWith("ZAZIMO_STAGING") || [
    "ZAZIMO_ALLOW_STAGING_TESTS", "ZAZIMO_CHAT_STAGING_ORIGIN", "ZAZIMO_CHAT_SIGNING_KEY",
    "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEY", "SUPABASE_DB_PASSWORD",
    "ZAZIMO_CHAT_PUBLIC_KEY", "ZAZIMO_CHAT_SUPABASE_URL",
    reader ? "ZAZIMO_CHAT_RELEASE_ORIGIN" : "ZAZIMO_CHAT_READER_ORIGIN",
  ].includes(name))) throw Error("Use an isolated release environment");
  const origin = reader ? env.ZAZIMO_CHAT_READER_ORIGIN : env.ZAZIMO_CHAT_RELEASE_ORIGIN;
  const setting = reader ? "eventChatPhotoReaderOrigin" : "eventChatPhotoGatewayOrigin";
  const assets = new Map();
  const page = await sourceText("index.html");
  const config = {
    origin, api: page.match(/const API="([^"]+)";/)?.[1], key: page.match(/const KEY="([^"]+)";/)?.[1],
  };
  (reader ? checkReader : checkRelease)(config, env.ZAZIMO_CHAT_RELEASE_PROJECT, origin);
  if (page.match(/const eventPhotoGatewayEnabled=/g)?.length !== 1 ||
      !page.includes("const eventPhotoGatewayEnabled=false;") ||
      !page.includes('const eventChatPhotoGatewayOrigin="";') ||
      !page.includes('const eventChatPhotoReaderOrigin="";') ||
      page.match(/const eventChatPhoto(?:Gateway|Reader)Origin=/g)?.length !== 2) throw Error("Expected disabled default settings");

  for (const file of files) {
    const html = file === "index.html";
    const text = html ? replaceSetting(page, setting, origin) : await sourceText(file);
    const rest = html ? replaceSetting(replaceSetting(text, "API", ""), "KEY", "") : text;
    if (rest.includes(liveRef) || /\.supabase\.co\b|sb_(secret|publishable)_|ZAZIMO_CHAT_SIGNING_KEY|SUPABASE_SERVICE_ROLE_KEY/i.test(rest))
      throw Error("Unexpected project setting in web assets");
    assets.set((reader ? "Zazimo/" : "web/Zazimo/") + file, text);
  }
  return { config, assets };
}

export async function releaseAssets(env) {
  const { config, assets } = await releaseWeb(env, false);
  for (const file of modules) assets.set("service/" + file, await sourceText("supabase/" + file));
  assets.set("service/chat-photos/release.json", JSON.stringify(config) + "\n");
  assets.set("proxy/nginx-chat.conf", await sourceText("supabase/chat-photos/nginx-chat.conf"));
  return assets;
}

export async function buildRelease(output, env = process.env) {
  await writeTree(output, await releaseAssets(env));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw Error();
    await buildRelease(process.argv[2]);
  } catch {
    console.error("Release build rejected. Check the project, HTTPS origin, clean environment and new output path.");
    process.exitCode = 1;
  }
}
