// Terminate TLS at the app's same-origin reverse proxy. Forward only
// POST /event-chat-photos/... to this private listener, without logging
// authorization, captions, request bodies or server proof material.
import { createChatPhotoService } from "../drafts/event-attachment-upload/photo-gateway.mjs";

if (import.meta.main) {
  const supabaseUrl = Deno.env.get("ZAZIMO_CHAT_SUPABASE_URL");
  // The factory accepts a disposable loopback project for integration tests.
  // This entry point requires a hosted project, checked fully by the factory.
  if (!supabaseUrl?.startsWith("https://")) throw Error("hosted_chat_project_required");
  const handle = createChatPhotoService({
    supabaseUrl,
    apiKey: Deno.env.get("ZAZIMO_CHAT_PUBLIC_KEY"),
    signingKey: Deno.env.get("ZAZIMO_CHAT_SIGNING_KEY"),
  });
  Deno.serve({ hostname: "127.0.0.1", port: 8000 }, handle);
}
