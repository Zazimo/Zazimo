import { createGateway } from "./gateway.mjs";

const publishable = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}").default ?? "";
const secret = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default ?? "";
Deno.serve(createGateway({
  url: (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, ""),
  anon: Deno.env.get("SUPABASE_ANON_KEY") || publishable,
  publishable,
  service: secret || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "",
}));
