// Local-only browser test. The browser uploads an actual WebP to a simulated
// writer. Auth and PostgREST are simulated. Reads use the app's photo policies
// in a new in-memory PostgreSQL database, never an existing or hosted project.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdtemp, readFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const { PGlite } = require("@electric-sql/pglite");
const { chromium } = require("playwright");

const site = "https://chat-stage.example.invalid";
const ref = "abcdefghijklmnopqrst", api = "https://" + ref + ".supabase.co";
const key = "sb_publishable_synthetic_stage";
const owner = randomUUID(), member = randomUUID(), event = randomUUID();

async function seed(db) {
  // Minimal dependencies of the existing disposable event and chat fixtures.
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
    $$;
    grant usage on schema auth to authenticated;
    create schema storage;
    create table storage.buckets(id text, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects(bucket_id text, name text);
    create function storage.foldername(text) returns text[] language sql as $$ select string_to_array($1,'/') $$;
  `);
  await db.exec(await readFile("tests/integration/event-attachment-local-fixture.sql", "utf8"));
  await db.exec(await readFile("tests/integration/event-chat-photo-fixture.sql", "utf8"));
  // Only install the table, grants and RLS. The Docker suite separately
  // exercises the signed upload RPC, moderation and deletion triggers.
  const source = await readFile("supabase/chat-photos/install.sql", "utf8");
  const start = source.indexOf("create table public.event_chat_photos (");
  const end = source.indexOf("create function private.event_chat_photo_deleted()");
  assert.ok(start >= 0 && end > start);
  await db.exec(source.slice(start, end));
  await db.query("insert into auth.users values ($1), ($2)", [owner, member]);
  await db.query("insert into public.events values ($1,$2)", [event, owner]);
  await db.query("insert into public.event_participants values ($1,$2)", [event, member]);
}

function asUser(db, user, sql, args) {
  return db.transaction(async tx => {
    await tx.exec("set local role authenticated");
    await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
    return (await tx.query(sql, args)).rows;
  });
}

test("activity recipient saves once, loses access, then reopens only with a fresh grant", async t => {
  const { buildStaging } = await import("../../supabase/chat-photos/build-staging.mjs");
  const { fixtures } = await import("../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs");
  const db = new PGlite();
  const temp = await mkdtemp(join(tmpdir(), "zazimo-chat-access-"));
  const output = join(temp, "public");
  let browser;
  t.after(async () => {
    await browser?.close();
    await db.close();
    await rm(temp, { recursive: true, force: true });
  });
  await seed(db);
  await buildStaging(output, {
    ZAZIMO_ALLOW_STAGING_TESTS: "true", ZAZIMO_STAGING_PROJECT_REF: ref,
    ZAZIMO_STAGING_URL: api, ZAZIMO_STAGING_ANON_KEY: key, ZAZIMO_CHAT_STAGING_ORIGIN: site,
  });
  browser = await chromium.launch();
  const errors = [], reads = [], downloads = [];
  const caption = "Spoločný výlet ⛰️";
  const replyCaption = "Návrh trasy";
  let bytes, deniedUploads = 0;

  async function open(user, width) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, serviceWorkers: "block" });
    page.setDefaultTimeout(7500);
    page.on("pageerror", e => errors.push(e.message));
    const token = "offline-" + user;
    async function handle(route) {
      const req = route.request(), url = new URL(req.url());
      if (req.method() === "GET" && url.origin === site && url.pathname.startsWith("/Zazimo/")) {
        const name = url.pathname.slice("/Zazimo/".length) || "index.html";
        return route.fulfill({ path: join(output, "Zazimo", name),
          ...(name.endsWith(".mjs") ? { contentType: "text/javascript" } : {}) });
      }
      const headers = req.headers();
      assert.equal(headers.authorization, "Bearer " + token);
      if (req.method() === "POST" && url.href === site + "/event-chat-photos/" + event + "/photo.webp") {
        assert.equal(headers.apikey, undefined);
        assert.equal(headers["content-type"], "image/webp");
        if (user === member) {
          assert.equal(decodeURIComponent(headers["x-zazimo-caption"]), replyCaption);
          assert.equal(req.postDataBuffer().toString("ascii", 8, 12), "WEBP");
          // Withdraw the final role after the browser sent the photo but
          // before the writer inserts the message under the author's RLS.
          const allowed = "select local_event_chat_private.can_write($1) as allowed";
          assert.deepEqual(await asUser(db, user, allowed, [event]), [{ allowed: true }]);
          await db.query("delete from event_coordinators where event_id=$1 and user_id=$2", [event, user]);
          assert.deepEqual(await asUser(db, user, allowed, [event]), [{ allowed: false }]);
          await assert.rejects(asUser(db, user,
            "insert into event_chat_messages(event_id,author_id,body) values($1,$2,$3)",
            [event, user, replyCaption]), { code: "42501" });
          deniedUploads++;
          return route.fulfill({ status: 403, json: { error: "membership_required" } });
        }
        assert.equal(user, owner);
        assert.equal(decodeURIComponent(headers["x-zazimo-caption"]), caption);
        assert.equal(bytes, undefined);
        bytes = req.postDataBuffer();
        // Insert the parent as its author. Only the test fixture supplies the
        // bytes, since clients do not have INSERT access to the child table.
        const [row] = await asUser(db, owner,
          "insert into event_chat_messages(event_id,author_id,body) values($1,$2,$3) returning id,event_id,author_id",
          [event, owner, caption]);
        await db.query("insert into event_chat_photos values($1,$2,$3,'image/webp',$4)",
          [row.id, owner, headers["x-zazimo-request-id"], bytes.toString("base64")]);
        return route.fulfill({ status: 201, json: row });
      }
      assert.equal(url.origin, api);
      assert.equal(headers.apikey, key);
      const reply = json => route.fulfill({ json, headers: { "Access-Control-Allow-Origin": site } });
      if (url.pathname === "/rest/v1/rpc/my_event_chat_photo_quota") {
        assert.equal(req.method(),"POST");
        assert.deepEqual(req.postDataJSON(),{p_event_id:event});
        return reply({used:0,max_photos:5});
      }
      if (url.pathname === "/rest/v1/event_chat_messages") {
        assert.equal(req.method(), "GET");
        assert.equal(url.searchParams.get("event_id"), "eq." + event);
        return reply(await asUser(db, user, `select m.id, m.author_id, m.body, m.created_at,
          json_build_object('message_id',p.message_id) as event_chat_photos
          from event_chat_messages m join event_chat_photos p on p.message_id=m.id
          where m.event_id=$1`, [event]));
      }
      if (url.pathname === "/rest/v1/event_chat_photos") {
        assert.equal(req.method(), "GET");
        const message = url.searchParams.get("message_id");
        assert.match(message, /^eq\.[a-f0-9-]{36}$/);
        const rows = await asUser(db, user,
          "select message_id,mime,image_base64 from event_chat_photos where message_id=$1", [message.slice(3)]);
        reads.push({ user, count: rows.length });
        return reply(rows);
      }
      if (url.pathname.startsWith("/rest/v1/") && req.method() === "GET") return reply([]);
      if (url.pathname === "/rest/v1/event_chat_reads" && ["PATCH", "POST"].includes(req.method()))
        return reply([{ read_at: req.postDataJSON().read_at }]);
      if (req.method() === "POST" && ["/rest/v1/notification_preferences", "/rest/v1/rpc/event_chat_unread"].includes(url.pathname))
        return reply([]);
      throw Error("Unexpected route");
    }
    await page.route("**/*", route => handle(route).catch(e => {
      errors.push(route.request().method() + " " + new URL(route.request().url()).pathname + ": " + e.message);
      return route.abort();
    }));
    await page.goto(site + "/Zazimo/");
    // Keep the stale preview on the screen until the user actually tries to
    // save it. A timeline poll in between would test a different condition.
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    await page.evaluate(({ user, token, event, owner }) => {
      currentLanguage = "sk";
      session = { user: { id: user }, access_token: token };
      participants = user === owner ? [] : [{ user_id: user, event_id: event }];
      openEventChat({ id: event, name: "Hike", organizer_id: owner });
    }, { user, token, event, owner });
    const chat = page.locator("dialog[data-event-chat]");
    return { page, chat, save: chat.locator("[data-chat-download]") };
  }

  const sender = await open(owner, 1280);
  await sender.chat.locator("textarea").fill(caption);
  await sender.chat.locator("input[data-chat-file]").setInputFiles({
    name: "Hike.png", mimeType: "image/png", buffer: Buffer.from(fixtures.png[1], "base64")
  });
  await sender.chat.locator("form img").waitFor();
  await sender.chat.locator("button[type=submit]").click();
  await sender.save.waitFor();
  assert.equal(bytes.toString("ascii", 8, 12), "WEBP");

  const receiver = await open(member, 390);
  receiver.page.on("download", file => downloads.push(file.suggestedFilename()));
  await receiver.chat.getByText(caption, { exact: true }).waitFor();
  const img = receiver.chat.locator("img[data-event-chat-photo]");
  const message = await img.getAttribute("data-event-chat-photo");
  const [file] = await Promise.all([receiver.page.waitForEvent("download"), receiver.save.click()]);
  assert.equal(file.suggestedFilename(), "ZAZIMO-" + message + ".webp");
  assert.deepEqual(await readFile(await file.path()), bytes);
  await db.query("delete from event_participants where event_id=$1 and user_id=$2", [event, member]);
  assert.ok(await receiver.save.isVisible());
  await receiver.save.click();
  const retry = receiver.chat.getByRole("button", { name: "Znova načítať náhľad", exact: true });
  await retry.waitFor();
  assert.equal(await img.getAttribute("src"), null);
  assert.ok(await receiver.save.isHidden());
  assert.equal((await asUser(db, owner, "select message_id from event_chat_photos where message_id=$1", [message])).length, 1);
  await db.query("insert into event_coordinators values ($1,$2)", [event, member]);
  await retry.click();
  await receiver.save.waitFor();
  // Losing permission during a reply removes prior content but preserves
  // the author's unsent preview and caption. A new read must not resend it.
  const composer = receiver.chat.locator("textarea");
  await composer.fill(replyCaption);
  await receiver.chat.locator("input[data-chat-file]").setInputFiles({
    name: "Route.png", mimeType: "image/png", buffer: Buffer.from(fixtures.png[1], "base64")
  });
  const preview = receiver.chat.locator("form img");
  await preview.waitFor();
  await receiver.chat.locator("button[type=submit]").click();
  await receiver.chat.getByText("Do tejto aktivity nemôžeš nahrať fotku.", { exact: true }).waitFor();
  assert.equal(await receiver.chat.locator("article").count(), 0);
  assert.ok(await preview.isVisible());
  assert.equal(await composer.inputValue(), replyCaption);
  assert.deepEqual((await db.query("select id from event_chat_messages")).rows, [{ id: message }]);
  assert.deepEqual((await db.query("select message_id from event_chat_photos")).rows, [{ message_id: message }]);
  await db.query("insert into event_coordinators values ($1,$2)", [event, member]);
  await receiver.chat.getByRole("button", { name: "Obnoviť", exact: true }).click();
  await receiver.save.waitFor();
  assert.equal(deniedUploads, 1);
  assert.equal(await composer.inputValue(), replyCaption);
  // Deleting the parent must remove the stored photo even though the same
  // viewer has regained a role.
  const removed = await asUser(db, owner, "delete from event_chat_messages where id=$1 returning id", [message]);
  assert.deepEqual(removed, [{ id: message }]);
  assert.equal((await db.query("select message_id from event_chat_photos where message_id=$1", [message])).rows.length, 0);
  await receiver.save.click();
  await retry.waitFor();
  assert.equal(await img.getAttribute("src"), null);
  assert.ok(await receiver.save.isHidden());
  assert.deepEqual(reads.filter(r => r.user === member).map(r => r.count), [1, 1, 0, 1, 1, 0]);
  assert.deepEqual(downloads, [file.suggestedFilename()]);
  assert.deepEqual(errors, []);
});
