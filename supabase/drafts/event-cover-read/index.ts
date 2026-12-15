// Staging-only draft; keep platform verify_jwt enabled.
import { createReadHandler } from "./handler.mjs";
Deno.serve(createReadHandler({
  baseUrl: Deno.env.get("SUPABASE_URL") ?? "",
  anonKey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
  serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  origins: (Deno.env.get("EVENT_COVER_ALLOWED_ORIGINS") ?? "").split(",").map(x => x.trim()).filter(Boolean),
}));
