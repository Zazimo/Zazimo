import { sourceText } from "./assets.mjs";

// Each package gets a single entry point and configuration. Staging never
// contains a release listener or a switch to enable one at runtime.
export async function addService(assets, mode, config) {
  if (mode !== "release" && mode !== "staging") throw Error("Unknown service target");
  const modules = [
    "chat-photos/project.mjs", "chat-photos/serve-" + mode + ".mjs",
    ...["gateway", "preflight", "validation", "validation-worker", "privacy",
        "jpeg-validation", "png-validation", "webp-validation"]
      .map(name => "drafts/event-attachment-upload/photo-" + name + ".mjs"),
  ];
  if (mode === "staging") modules.push("chat-photos/staging-project.mjs");
  for (const file of modules) assets.set("service/" + file, await sourceText("supabase/" + file));
  assets.set("service/chat-photos/" + mode + ".json", JSON.stringify(config) + "\n");
  assets.set("proxy/nginx-chat.conf", await sourceText("supabase/chat-photos/nginx-chat.conf"));
}
