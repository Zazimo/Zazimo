// Package only the approved staging target. No network or deployment.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stagingWeb } from "./build-staging.mjs";
import { writeHost } from "./build-host.mjs";
import { addService } from "./service-assets.mjs";

const inputs = new Set([
  "ZAZIMO_ALLOW_STAGING_TESTS", "ZAZIMO_STAGING_PROJECT_REF", "ZAZIMO_STAGING_URL",
  "ZAZIMO_STAGING_ANON_KEY", "ZAZIMO_CHAT_STAGING_ORIGIN",
]);

export async function stagingTarget(env) {
  // Unlike the web-only builder, refuse mixed target settings and credentials
  // intended for runtime use, even if they would otherwise be ignored.
  if (Object.keys(env).some(name => !inputs.has(name) &&
      /^(?:ZAZIMO_(?:STAGING|CHAT_|SIGNING_|TLS_)|SUPABASE_|DATABASE_URL$|PGPASSWORD$)/.test(name)))
    throw Error("Use an isolated staging build environment");
  return stagingWeb(env);
}

export async function buildStagingHost(output, env = process.env) {
  const project = env.ZAZIMO_STAGING_PROJECT_REF;
  const { config, assets: web } = await stagingTarget(env);
  const assets = new Map();
  for (const [file, text] of web) assets.set("web/" + file, text);
  await addService(assets, "staging", config);
  await writeHost(output, assets, "staging", config.origin, project);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw Error();
    await buildStagingHost(process.argv[2]);
  } catch {
    console.error("Staging host build rejected. Check the test project, HTTPS origin, clean environment and new output path.");
    process.exitCode = 1;
  }
}
