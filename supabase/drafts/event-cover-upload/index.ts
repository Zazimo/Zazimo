// Staging-only draft. Keep platform verify_jwt enabled; also verify the user
// with Supabase Auth in the handler. Refuse to start on production.
import jpeg from "npm:jpeg-js@0.4.4";
import { createHandler } from "./handler.mjs";
import { stagingCoverConfig } from "../_shared/event-cover-staging.mjs";

Deno.serve(createHandler({
  ...stagingCoverConfig((name: string) => Deno.env.get(name)),
  codec: jpeg,
}));
