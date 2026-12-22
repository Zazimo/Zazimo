import { createHash } from "node:crypto";
import { createChatPhotoService } from "../drafts/event-attachment-upload/photo-gateway.mjs";
import { checkOrigin } from "./project.mjs";
import { checkStagingProject } from "./staging-project.mjs";

// Validate the installed image against the independently mounted Compose
// settings before the launcher opens the signing key file.
export function prepareService(config, get) {
  if (!config || Object.keys(config).length !== 3 ||
      config.origin !== get("ZAZIMO_CHAT_STAGING_ORIGIN")) throw Error("Unexpected staging configuration");
  const { origin, api, key } = config;
  checkOrigin(origin);
  checkStagingProject(get("ZAZIMO_STAGING_PROJECT_REF"), api, key);
  if (get("ZAZIMO_CHAT_STAGING_KEY_SHA256") !== createHash("sha256").update(key).digest("hex"))
    throw Error("Unexpected staging public key");
  return signingKey => createChatPhotoService({ supabaseUrl: api, apiKey: key, signingKey });
}

export function stagingHostHandler(config, get) {
  const create = prepareService(config, get);
  return create(get("ZAZIMO_CHAT_SIGNING_KEY"));
}
