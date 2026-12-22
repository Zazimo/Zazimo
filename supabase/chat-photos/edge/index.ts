import { createGateway } from "./gateway.mjs";

Deno.serve(createGateway({
  url: Deno.env.get("SUPABASE_URL") ?? "",
  anon: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
  publishable: JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}").default ?? "",
  service: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
}));
