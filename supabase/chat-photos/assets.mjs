// Shared, explicit input list for the web build. Keep all gateway code
// and server configuration outside the browser document root.
import { readFile, mkdir, writeFile, rm, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const client = "supabase/drafts/event-attachment-upload/";
export const files = Object.freeze([
  "index.html", "activity-photo-preview.js", "homepage-shortcuts.js",
  "manifest.webmanifest", "zazimo-icon.svg", "data/interest-catalog.json",
  "push-worker.js", "push-config.json",
  ...["gallery-photo-client.mjs", "photo-preflight.mjs", "photo-privacy.mjs"].map(name => client + name),
]);

export function replaceSetting(page, name, value) {
  const pattern = new RegExp('const ' + name + '="[^"]*";', "g");
  if (page.match(pattern)?.length !== 1) throw Error("Missing or repeated browser setting");
  return page.replace(pattern, () => "const " + name + "=" + JSON.stringify(value) + ";");
}

export async function sourceText(file) {
  const source = join(root, file);
  if (await realpath(source) !== source) throw Error("Unexpected asset link");
  return readFile(source, "utf8");
}

export async function writeTree(output, assets) {
  const destination = join(await realpath(dirname(resolve(output))), basename(resolve(output)));
  if (destination.startsWith(root)) throw Error("Build outside the source checkout");
  await mkdir(destination, { mode: 0o700 });
  try {
    for (const [file, text] of assets) {
      const path = join(destination, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, text, { flag: "wx" });
    }
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
}
