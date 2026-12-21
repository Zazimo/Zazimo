// Static assets only. Existing photos remain behind session-authenticated
// Supabase reads. This build cannot turn on either upload gateway.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { releaseWeb } from "./build-release.mjs";
import { writeTree } from "./assets.mjs";

export async function buildReader(output, env = process.env) {
  const { assets } = await releaseWeb(env, true);
  await writeTree(output, assets);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw Error();
    await buildReader(process.argv[2]);
  } catch {
    console.error("Static reader build rejected. Check project, reader origin, environment and output directory.");
    process.exitCode = 1;
  }
}
