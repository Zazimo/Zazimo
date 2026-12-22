// Build two separate Docker contexts. Never read or package runtime secrets.
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sourceText, writeTree } from "./assets.mjs";
import { releaseAssets } from "./build-release.mjs";
import { checkOrigin, checkRelease, liveRef } from "./project.mjs";
import { checkStagingProject } from "./staging-project.mjs";

function service(context, uid, memory, processes) {
  return {
    build: { context }, user: uid + ":" + uid, restart: "unless-stopped",
    read_only: true, cap_drop: ["ALL"], security_opt: ["no-new-privileges:true"],
    mem_limit: memory, pids_limit: processes, cpus: 1,
    tmpfs: ["/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777"],
  };
}

function compose(url, environment) {
  return {
    services: {
      proxy: {
        ...service("./proxy", 10001, "128m", 16),
        ports: [{ host_ip: "${ZAZIMO_BIND_IP:-127.0.0.1}", target: 8443, published: url.port || "443", protocol: "tcp" }],
        secrets: ["tls_cert", "tls_key"],
      },
      upload: {
        ...service("./service", 10002, "384m", 64),
        network_mode: "service:proxy", depends_on: ["proxy"],
        environment,
        secrets: ["signing_key"],
      },
    },
    secrets: {
      tls_cert: { file: "${ZAZIMO_TLS_CERT_FILE:?Missing certificate file}" },
      tls_key: { file: "${ZAZIMO_TLS_KEY_FILE:?Missing TLS key file}" },
      signing_key: { file: "${ZAZIMO_SIGNING_KEY_FILE:?Missing signing key file}" },
    },
  };
}

export async function buildHost(output, env = process.env) {
  // Reuse every release check, including the exact origin, project and key pin.
  const origin = env.ZAZIMO_CHAT_RELEASE_ORIGIN;
  const source = await releaseAssets(env);
  await writeHost(output, source, "release", origin, liveRef);
}

// Host identity, Deno permissions and nginx settings all derive from the
// validated build target. No runtime fallback between environments.
export async function writeHost(output, source, mode, origin, project) {
  if (mode !== "release" && mode !== "staging") throw Error("Unknown host target");
  const config = JSON.parse(source.get("service/chat-photos/" + mode + ".json"));
  let environment;
  if (mode === "release") {
    checkRelease(config, project, origin);
    environment = { ZAZIMO_CHAT_RELEASE_PROJECT: project, ZAZIMO_CHAT_RELEASE_ORIGIN: origin };
  } else {
    checkOrigin(origin);
    if (config.origin !== origin) throw Error("Unexpected staging origin");
    checkStagingProject(project, config.api, config.key);
    environment = {
      ZAZIMO_STAGING_PROJECT_REF: project, ZAZIMO_CHAT_STAGING_ORIGIN: origin,
      ZAZIMO_CHAT_STAGING_KEY_SHA256: createHash("sha256").update(config.key).digest("hex"),
    };
  }
  const url = new URL(origin);
  const assets = new Map();
  for (const [file, text] of source) assets.set(file.startsWith("web/") ? "proxy/" + file : file, text);
  const template = file => sourceText("supabase/chat-photos/host/" + file);
  assets.set("compose.json", JSON.stringify(compose(url, environment), null, 2) + "\n");
  assets.set("proxy/Dockerfile", await template("proxy.Dockerfile"));
  assets.set("proxy/nginx.conf", (await template("nginx.conf"))
    .replace("@HOST@", url.hostname).replace("@AUTHORITY@", url.host));
  assets.set("service/Dockerfile", (await template("upload.Dockerfile"))
    .replace("@PROJECT@", project).replace("@MODE@", mode)
    .replace("@SETTINGS@", Object.keys(environment).join(",")));
  assets.set("service/chat-photos/serve-container.mjs", (await template("serve-container.mjs")).replaceAll("@MODE@", mode));
  await writeTree(output, assets);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw Error();
    await buildHost(process.argv[2]);
  } catch {
    console.error("Host build rejected. Check the release project, HTTPS origin, clean environment and new output path.");
    process.exitCode = 1;
  }
}
