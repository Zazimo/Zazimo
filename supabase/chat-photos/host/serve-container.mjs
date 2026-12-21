// The key is a read-only container secret. Drop file access before any
// request can start a decoder worker. No secret goes into an environment.
import { checkRelease } from "./project.mjs";
import { releaseHandler } from "./serve-release.mjs";

const keyFile = "/run/secrets/signing_key";
async function start() {
  const config = JSON.parse(await Deno.readTextFile(new URL("./release.json", import.meta.url)));
  checkRelease(config, Deno.env.get("ZAZIMO_CHAT_RELEASE_PROJECT"), Deno.env.get("ZAZIMO_CHAT_RELEASE_ORIGIN"));
  const key = (await Deno.readTextFile(keyFile)).replace(/\r?\n$/, "");
  const permission = await Deno.permissions.revoke({ name: "read", path: keyFile });
  if (permission.state === "granted" || !/^[0-9a-f]{64}$/.test(key)) throw Error();
  const handler = releaseHandler(config, name =>
    name === "ZAZIMO_CHAT_SIGNING_KEY" ? key : Deno.env.get(name));
  Deno.serve({ hostname: "127.0.0.1", port: 8000, onListen() {} }, handler);
}
try {
  await start();
} catch {
  console.error("Chat service startup failed. Check release settings and secret mount.");
  Deno.exit(1);
}
