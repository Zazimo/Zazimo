// The real uploader, restricted to the disposable CLI. Read the one-time
// signing material from the runner's pipe, never from the browser or a URL.
import { createChatPhotoService } from "../../supabase/drafts/event-attachment-upload/photo-gateway.mjs";
const { anon, key } = JSON.parse(await new Response(Deno.stdin.readable).text());
const upload = createChatPhotoService({
  supabaseUrl: "http://127.0.0.1:54321", apiKey: anon, signingKey: key,
});
Deno.serve({ hostname: "127.0.0.1", port: 54988, onListen() {} }, upload);
