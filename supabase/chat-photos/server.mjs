// Terminate TLS at the app's same-origin reverse proxy. Forward only
// POST /event-chat-photos/... to this private listener, without logging
// authorization, captions, request bodies or server proof material.
import { createChatPhotoService } from "../drafts/event-attachment-upload/photo-gateway.mjs";
import { checkStagingProject } from "./staging-project.mjs";

export function stagingHandler(get) {
  const supabaseUrl = get("ZAZIMO_CHAT_SUPABASE_URL");
  const apiKey = get("ZAZIMO_CHAT_PUBLIC_KEY");
  // Check the independently configured service before reading its signing
  // key or starting the listener, even if the web build was already checked.
  checkStagingProject(get("ZAZIMO_STAGING_PROJECT_REF"), supabaseUrl, apiKey);
  return createChatPhotoService({ supabaseUrl, apiKey, signingKey: get("ZAZIMO_CHAT_SIGNING_KEY") });
}

if (import.meta.main) {
  const handle = stagingHandler(name => Deno.env.get(name));
  Deno.serve({ hostname: "127.0.0.1", port: 8000 }, handle);
}
