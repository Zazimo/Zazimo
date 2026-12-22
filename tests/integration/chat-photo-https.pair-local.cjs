// This runner accepts no host, account or project overrides. Its entire CLI
// stack is discarded, including local Auth, sessions and the one-time key.
const { readFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const { randomUUID, randomBytes } = require("node:crypto");
const { chromium } = require("playwright");
const { exercisePair } = require("./chat-photo-https.pair.cjs");
const assert = require("node:assert/strict");

const url = "http://127.0.0.1:54321";
const site = "https://127.0.0.1:54989";
function sql(query) {
  return execFileSync("psql", ["-X", "-w", "-qAt", "-h", "127.0.0.1", "-p", "54322", "-U", "postgres",
    "-d", "postgres", "-v", "ON_ERROR_STOP=1"], {
    input: query, encoding: "utf8", env: { PATH: process.env.PATH, PGPASSWORD: "postgres" },
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
}

async function run() {
  const cfg = JSON.parse(readFileSync(process.argv[2], "utf8"));
  const spki = readFileSync(process.argv[3], "utf8").trim();
  assert.ok(/^[A-Za-z0-9+/]{43}=$/.test(spki));
  assert.ok([url, "http://localhost:54321"].includes(cfg.API_URL) &&
    cfg.SERVICE_ROLE_KEY && cfg.ANON_KEY && cfg.SERVICE_ROLE_KEY !== cfg.ANON_KEY);
  assert.equal(sql("select scope from private.chat_staging_marker where not exists(select from auth.users) and not exists(select from public.events)"), "activity-chat-v1");

  async function account() {
    const email = "test-" + randomUUID() + "@example.com", password = randomBytes(24).toString("base64url") + "1!zM";
    const response = await fetch(url + "/auth/v1/admin/users", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { apikey: cfg.SERVICE_ROLE_KEY, authorization: "Bearer " + cfg.SERVICE_ROLE_KEY, "content-type": "application/json" },
      body: JSON.stringify({ email, password, email_confirm: true }),
    });
    if (!response.ok) throw Error("Local Auth did not create an account");
    const { id } = await response.json();
    assert.ok(typeof id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id));
    return { id, email, password };
  }
  const organizer = await account(), participant = await account();
  assert.notEqual(organizer.id, participant.id);
  sql(`insert into public.profiles(id,display_name) values ('${organizer.id}','Alex'), ('${participant.id}','Sam');`);
  async function checkEvent(leave) {
    const event = randomUUID();
    sql(`begin;
    insert into public.events(id,organizer_id,title,location,starts_at)
    values ('${event}','${organizer.id}','ZAZIMO test ${event}','Mníchov',now()+interval '1 day');
    insert into public.event_participants(event_id,user_id) values ('${event}','${participant.id}');
    commit;`);
    function verifyRows() {
      assert.equal(sql(`select count(*)=2 and count(distinct f.author_id)=2 and
        count(distinct f.image_base64)=2 from public.event_chat_photos f
        join public.event_chat_messages m on f.message_id=m.id where m.event_id='${event}'`), "t");
    }
    await exercisePair({ browser, site, api: site, key: cfg.ANON_KEY, event, organizer, participant, verifyRows, leave });
    assert.equal(sql(`select (select count(*) from public.event_participants where event_id='${event}')=${leave ? 0 : 1}
      and not exists(select from public.event_chat_photos)
      and not exists(select from public.event_chat_messages)
      and not exists(select from public.event_chat_pins)
      and not exists(select from public.event_announcement_reads)
      and (select count(*) from private.event_chat_photo_retractions)=${leave ? 4 : 2}`), "t");
  }
  const browser = await chromium.launch({ args: ["--ignore-certificate-errors-spki-list=" + spki] });
  try {
    await checkEvent(false);
    await checkEvent(true);
    console.log("Both authors, distinct photos, departure, retractions and pin cleanup verified.");
  } finally { await browser.close(); }
  // Only the disposable stack provisions blocks. The two ordinary sessions
  // stay signed in across all requests before, during and after this change.
  async function withBlock(check) {
    assert.equal(sql(`insert into private.chat_blocks(blocker_id,blocked_id)
      select '${organizer.id}', '${participant.id}' from private.chat_staging_marker
      where scope='activity-chat-v1' returning 1`), "1");
    try { await check(); }
    finally {
      assert.equal(sql(`delete from private.chat_blocks where blocker_id='${organizer.id}'
        and blocked_id='${participant.id}' returning 1`), "1");
    }
  }
  function setPremium(active) {
    // Loopback only. No credit card, subscription or real billing system.
    sql(`insert into public.premium_entitlements(user_id,valid_until)
      values ('${organizer.id}',now()+interval '${active ? "1 day" : "-1 day"}')
      on conflict (user_id) do update set valid_until=excluded.valid_until;`);
  }
  await require("./chat-photo-https.profile-local.cjs").exerciseProfilePhotos(cfg, organizer, participant, withBlock, setPremium);
  await require("./chat-photo-https.edge-local.cjs").exerciseEdge({cfg,organizer,participant,withBlock,setPremium,sql});
}

run().catch(error => {
  // Avoid Playwright call logs, response contents and account details.
  console.error("Local chat pair failed (" + (error?.name === "TimeoutError" ? "timeout" : "check") + ").");
  const source = error?.stack?.match(/chat-photo-https\.(?:pair(?:-local)?|profile-local|edge-local)\.cjs:\d+:\d+/g);
  if (source) console.error(source.slice(0, 3).join(", "));
  process.exitCode = 1;
});
