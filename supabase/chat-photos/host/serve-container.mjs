// The key is a read-only container secret. Drop file access before any
// request can start a decoder worker. No secret goes into an environment.
import { prepareService } from "./serve-@MODE@.mjs";

const keyFile = "/run/secrets/signing_key";
async function start() {
  const config = JSON.parse(await Deno.readTextFile(new URL("./@MODE@.json", import.meta.url)));
  const create = prepareService(config, name => Deno.env.get(name));
  const key = (await Deno.readTextFile(keyFile)).replace(/\r?\n$/, "");
  const permission = await Deno.permissions.revoke({ name: "read", path: keyFile });
  if (permission.state === "granted" || !/^[0-9a-f]{64}$/.test(key)) throw Error();
  const handler = create(key);
  Deno.serve({ hostname: "127.0.0.1", port: 8000, onListen() {} }, handler);
}
try {
  await start();
} catch {
  console.error("Chat service startup failed. Check deployment settings and secret mount.");
  Deno.exit(1);
}
