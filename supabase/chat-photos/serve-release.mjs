// The release bundle is tied to one reviewed project and a dedicated origin.
// Staging and local test entry points cannot enable this listener.
import { createChatPhotoService } from "../drafts/event-attachment-upload/photo-gateway.mjs";
import { checkRelease } from "./project.mjs";

export function prepareService(config, get) {
  checkRelease(config, get("ZAZIMO_CHAT_RELEASE_PROJECT"), get("ZAZIMO_CHAT_RELEASE_ORIGIN"));
  const { api, key } = config;
  return signingKey => createChatPhotoService({ supabaseUrl: api, apiKey: key, signingKey });
}

export function releaseHandler(config, get) {
  const create = prepareService(config, get);
  return create(get("ZAZIMO_CHAT_SIGNING_KEY"));
}

if (import.meta.main) {
  const config = JSON.parse(await Deno.readTextFile(new URL("./release.json", import.meta.url)));
  const handler = releaseHandler(config, name => Deno.env.get(name));
  Deno.serve({ hostname: "127.0.0.1", port: 8000 }, handler);
}
