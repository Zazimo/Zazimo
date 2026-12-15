// Staging-only draft. Keep platform verify_jwt enabled; also verify the user
// with Supabase Auth in the handler. Do not deploy from this branch to production.
import jpeg from "npm:jpeg-js@0.4.4";
import { createHandler } from "./handler.mjs";

Deno.serve(createHandler({
  baseUrl: Deno.env.get("SUPABASE_URL") ?? "",
  anonKey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
  serviceKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  origins: (Deno.env.get("EVENT_COVER_ALLOWED_ORIGINS") ?? "").split(",").map(x => x.trim()).filter(Boolean),
  codec: jpeg,
}));
