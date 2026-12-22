// Run from the same revision and public configuration used for the build.
// Do not accept credentials, create a session or send image content.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stagingTarget } from "./build-staging-host.mjs";

async function read(response, limit) {
  if (!response.body) throw Error();
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw Error();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function checkStagingHost(env, request = fetch) {
  let phase = "configuration";
  try {
    if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw Error();
    const { config: { origin, api, key }, assets } = await stagingTarget(env);
    const deadline = AbortSignal.timeout(60000);
    const send = (target, options) => request(target, {
      method: "GET", ...options, credentials: "omit", redirect: "error", cache: "no-store",
      signal: AbortSignal.any([deadline, AbortSignal.timeout(10000)]),
    });
    for (const [file, text] of assets) {
      phase = "web asset " + file;
      const path = file === "Zazimo/index.html" ? "Zazimo/" : file;
      const response = await send(origin + "/" + path);
      const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
      const expected = Buffer.from(text);
      if (response.status !== 200 || (file.endsWith(".html") && mime !== "text/html") ||
          (/\.m?js$/.test(file) && !["text/javascript", "application/javascript"].includes(mime))) {
        await response.body?.cancel();
        throw Error();
      }
      if (!(await read(response, expected.length)).equals(expected)) throw Error();
    }
    phase = "public Auth settings";
    const auth = await send(api + "/auth/v1/settings", { headers: { apikey: key } });
    if (auth.status !== 200) {
      await auth.body?.cancel();
      throw Error();
    }
    const settings = JSON.parse((await read(auth, 65536)).toString("utf8"));
    if (!settings.external || typeof settings.external !== "object" || Array.isArray(settings.external)) throw Error();

    phase = "unauthenticated upload rejection";
    // Same path as the disposable HTTPS check. The request has no file,
    // cookie, bearer token, caption, API key or valid message identifier.
    const response = await send(origin + "/event-chat-photos/abcde012-3456-4abc-8123-abcde0123456/photo.webp", {
      method: "POST", body: "x", headers: { origin, "content-type": "image/webp" },
    });
    if (response.status !== 401 || response.headers.get("cache-control") !== "no-store") {
      await response.body?.cancel();
      throw Error();
    }
    if (JSON.parse((await read(response, 1024)).toString("utf8")).error !== "sign_in_required") throw Error();
    return assets.size;
  } catch {
    // All phase labels are local literals or names from the asset allowlist.
    throw Error("Staging check failed at " + phase);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw Error("Expected no command line arguments");
    const count = await checkStagingHost(process.env);
    console.log("Verified " + count + " staging assets, public Auth settings and login enforcement.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
