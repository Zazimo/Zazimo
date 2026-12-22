// Explicit, manual staging acceptance only. Each test account retracts its own
// new image. Never receive account credentials through arguments or environment.
import { resolve } from "node:path";
import { addAbortSignal } from "node:stream";
import { fileURLToPath } from "node:url";
import { stagingTarget } from "../../supabase/chat-photos/build-staging-host.mjs";
import { checkStagingHost } from "../../supabase/chat-photos/check-staging-host.mjs";
import { exercisePair } from "./chat-photo-https.pair.cjs";

const settings = [
  "ZAZIMO_ALLOW_STAGING_TESTS", "ZAZIMO_STAGING_PROJECT_REF", "ZAZIMO_STAGING_URL",
  "ZAZIMO_STAGING_ANON_KEY", "ZAZIMO_CHAT_STAGING_ORIGIN",
];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const email = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?@example\.com$/i;

function exact(value, names) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(k => Object.hasOwn(value, k));
}

function validAccount(account) {
  if (!exact(account, ["id", "email", "password"])) return false;
  const { id, email: address, password } = account;
  return typeof id === "string" && uuid.test(id) &&
    typeof address === "string" && email.test(address) && !address.includes("..") &&
    typeof password === "string" && /^[!-~]{12,128}$/.test(password) &&
    /[a-z]/i.test(password) && /[^a-z]/i.test(password) && new Set(password).size >= 6;
}

async function readFixture(input) {
  if (input.isTTY) throw Error();
  const buffer = Buffer.alloc(4096);
  let length = 0;
  for await (const chunk of addAbortSignal(AbortSignal.timeout(15000), input)) {
    const size = Buffer.byteLength(chunk);
    if (size > buffer.length - length) throw Error();
    buffer.set(typeof chunk === "string" ? Buffer.from(chunk) : chunk, length);
    length += size;
  }
  const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length));
  const fixture = JSON.parse(text);
  // JSON.parse keeps the last duplicate key. Count separators outside strings
  // as well, so even repeated keys with different escape spellings are rejected.
  const fields = text.match(/"(?:[^"\\]|\\.)*"|:/g)?.filter(token => token === ":").length;
  if (fields !== 9 || !exact(fixture, ["organizer", "participant", "event"])) throw Error();
  const { organizer, participant, event } = fixture;
  if (!validAccount(organizer) || !validAccount(participant) ||
      typeof event !== "string" || !uuid.test(event) ||
      new Set([event, organizer.id, participant.id]).size !== 3 ||
      organizer.email.toLowerCase() === participant.email.toLowerCase() ||
      organizer.password === participant.password) throw Error();
  return fixture;
}

async function launchChromium(options) {
  const { chromium } = await import("playwright");
  return chromium.launch(options);
}

// The CLI always uses real dependencies. Tests supply a closed, offline transport.
export async function runHostedPair({ args, env, input, request = fetch, launch = launchChromium, run = exercisePair }) {
  let phase = "configuration";
  try {
    if (args.length !== 1 || args[0] !== "--exchange-and-retract-test-photos" ||
        Object.keys(env).some(name => name !== "PATH" && !settings.includes(name)) ||
        settings.some(name => !Object.hasOwn(env, name) || typeof env[name] !== "string")) throw Error();
    const publicEnv = Object.freeze(Object.fromEntries(settings.map(name => [name, env[name]])));
    const { config: { origin, api, key } } = await stagingTarget(publicEnv);
    phase = "test account input";
    const { event, organizer, participant } = await readFixture(input);
    phase = "staging host verification";
    await checkStagingHost(publicEnv, request);
    phase = "browser launch";
    const browser = await launch({ env: {} });
    try {
      phase = "two-account acceptance";
      await run({ browser, site: origin, api, key, event, organizer, participant });
    } finally {
      await browser.close();
    }
  } catch {
    // Never print JSON parser messages, browser call logs or provider data.
    throw Error("Hosted chat pair stopped during " + phase);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await runHostedPair({ args: process.argv.slice(2), env: process.env, input: process.stdin });
    console.log("Hosted chat pair passed. Both test photos were retracted.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
