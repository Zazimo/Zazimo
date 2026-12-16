// Staging-only draft; keep platform verify_jwt enabled.
import { createReadHandler } from "./handler.mjs";
import { stagingCoverConfig } from "../_shared/event-cover-staging.mjs";

Deno.serve(createReadHandler(stagingCoverConfig(name => Deno.env.get(name))));
