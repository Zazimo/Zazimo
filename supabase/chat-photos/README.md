# Activity chat photo service

This release candidate is off by default. The independently hosted Deno service handles activity chat uploads only. A GitHub Pages build alone cannot run it. Existing gallery and private direct-message paths stay separate.

## Photo limits and profile visibility

Each member can keep **5 photos per chat on Free** or **20 on Premium**. Direct messages use the recipient to scope a sender's allowance. Activity messages use the activity ID. A different sender or conversation has an independent allowance. Retraction frees the slot. There is no daily reset. Existing images stay in place, including in an account that already exceeds a limit. The activity gallery has separate rules.

The server reads the member's active entitlement from the local, administrator-controlled `public.premium_entitlements` table. A separate chat server without an authoritative local entitlement uses Free. A badge cannot change the cap. On expiry all existing photos remain readable. A member can switch their current picture or remove old ones, and can upload again once below their new limit.

The web client compresses new static profile and chat photos to at most 1,200 px on the longest side and 500 KiB per image. A chat attachment can use more network bytes because of base64 transport. These are client upload targets. Stored legacy files and the activity gallery keep their existing limits. Animated activity chat files must fit the byte limit without losing frames.

1. For a database that already has direct message photos, apply `conversation-limit.sql`. After adding the activity photo table, reapply this script so both tables are covered. Each installation checks that a client cannot move the parent message to a different conversation. A rejected send must leave no caption or image. Keep the existing message-rate limit too.
2. On a full profile test system, verify that the avatars bucket is private and the current profile read, own-folder write and block policies are in place. Ensure the trusted entitlement table allows only reading one’s own row for members. Apply `profile-photo-limit.sql` once and then `profile-visibility.sql` once. The second migration expects authenticated usage of the private schema, which must stay outside the API's exposed schemas. The limited hosted chat project does not have the full profile setup. Keep the disposable CLI policies and fixtures out of it.
3. Deploy the editor only with the matching owner APIs. It reads `my_profile_details` and saves with a revision through `save_profile_details`. Call `reserve_profile_photo` before uploading a new file. Use only its returned object name with the original content type and overwrite disabled. Select a stored photo through `choose_profile_photo` with the current revision. List files by POST to `my_profile_photos` to reconcile successful uploads after an interrupted request. Older clients cannot upload unreserved files or restore protected fields. A failed owner read disables saving. An older client cannot manage the new choices.
4. Verify the full profile path against real Auth, PostgREST and Storage on an isolated stack using `tests/integration/chat-photo-https.pair.sh`. Also run the visibility, quota and concurrency cases in the event attachment workflow before release. Never apply the local fixtures to production.

The authenticated avatar reader can ship independently of the editor. Set the `avatars` bucket to private and deploy the reader before applying `avatar-session-reads.sql` once. The additional read policy requires the Storage operation helpers. It prevents members from creating single and batch signed links for visitors. Ensure signed-in image downloads work and that both signing routes deny access. Keep the bucket private if you roll back the reader. A reader that relies on signed links will need the additional policy removed first.

Two concurrent requests for an unfilled place receive the same pending object name. A successful upload is reconciled on the next list, selection or reservation. Until then, the pending file cannot be deleted. A lost response leaves the file in the owner's private list. A deletion frees space without reusing the old path. Check a fresh authenticated download after changing visibility.

The profile limit is **10 stored photos on Free** or **50 on Premium**, including the current picture and earlier uploads. Only the owner sees the library. They can select another photo or confirm removal of an older one. The current picture stays protected even if hidden. Choose another current picture before deleting it.

The directory is visible to signed-in members subject to blocks. Hiding a name shows a stable alias. The directory, searches and recommendations read only the fields published in `public.profiles`. Hidden originals stay in the private table. They are returned to their owner for editing and export. Hiding an avatar stops new access requests by other members. A link already signed for five minutes may remain usable until it expires. Previously delivered content cannot be recalled. Presence, activity history, location sharing and relationship settings remain independent.

## Isolated verification

The event attachment workflow runs the original loopback test and a signed service test on separate disposable stacks. To run the latter with the tools pinned in that workflow, use `ZAZIMO_CHAT_TEST_MODE=signed bash tests/integration/run-event-attachment-local.sh` from the repository root. No application credentials are needed. The test creates a short-lived database key, exercises Auth, PostgREST, RLS, image decoding, role withdrawal and retries, and pauses publication after two browser sessions exchange images. It compares both messages and their stored image bytes across that pause. The synthetic fixtures under tests must never be applied to an existing project.

The signed run also requires Linux Docker with host networking, OpenSSL and curl. A temporary nginx listener at `https://127.0.0.1:54989/Zazimo/` serves a minimal chat build and routes uploads through the same include as staging. It mounts only that build, two configs and disposable TLS files. The browser trusts the test certificate's public key for this run. The test routes just the two read endpoints to local PostgREST and authenticates two synthetic users. Each sender loses the first successful upload response and retries. The tests check matching receipts, the stored rows and both decoded images. The fixture and its test-only REST routes must never be published.

An additional browser view of the same participant saves the organizer's photo and keeps the preview open with polling paused. On the participant's next upload, the disposable fixture withdraws attendance after decoding and before the database write. PostgreSQL must refuse the insert. The test checks that the original two messages remain, the sender still has the draft and the extra view cannot download from the old preview. It also checks that the saved file is intact and the organizer can still download the participant's earlier photo. Each successful download must match the bytes returned by a fresh authenticated read of that exact message. The fixture restores membership before testing the gallery independently.

### Two accounts signing in from the invitation link

Run `bash tests/integration/chat-photo-https.pair.sh` on an isolated Linux runner with the same tools as the workflow's `photo-pair` job. This requires free local ports 54321, 54322, 54988 and 54989 and a fresh Supabase CLI stack. The runner creates two disposable Auth accounts, generates a one-time TLS certificate and starts the signed upload service. It has no hosted credentials. It discards the stack and keys on exit.

The desktop organizer and a participant using touch emulation in Chromium sign in through the form. They each send a different image, open the other's preview and compare the download with both the preview and a fresh database read. The participant mutes the chat, acknowledges the pinned announcement and reopens the chat to check both settings. The test verifies denial from an open preview after retraction. A second event tests the same behavior on leaving. Only the disposable database has the additional self-withdrawal policy from `tests/integration/chat-photo-https.leave-ci.sql`. Never apply this fixture to a hosted project. The original signed job also covers administrator removal.

### Recipient access test without Docker

Install Playwright 1.51.1 and @electric-sql/pglite 0.3.14 with the matching Chromium build. Run `node --test tests/integration/chat-photo-https.access.cjs` from the repository root. Two browser contexts share an in-memory PostgreSQL database. The test uses the disposable message policies and the photo table, grants and read policies from `install.sql`. It checks the received WebP bytes, denial after withdrawal, a fresh read as coordinator and cascading deletion. It also removes the coordinator role after the browser submits a reply. The test verifies that PostgreSQL rejects the message insert, both tables retain only the original records and the browser clears previously shared content while keeping the local draft. Authentication, HTTP responses and the photo writer use fixtures. The signed Docker test above covers the actual upload service and PostgREST.

## Keep text chat available during a rollout

The signed test uses two disposable Auth accounts in the local CLI stack. A participant sends a text before the migration. The second account can read it and reply after installation only once admitted to the event. Withdrawal hides the timeline and prevents further sends in both phases. Only membership changes use the service key in this test.

The browser retries the same timeline without the optional photo relationship only for HTTP 400 with `PGRST200` naming both chat tables. It keeps the original event, account, ordering, deadline and cancellation signal. Other errors, including access denials, never trigger this retry.

While photos are unavailable, the browser retires cached tiles, interrupts photo transfers and keeps the local draft. The user can remove the draft photo and send just the text. A manual refresh checks the relationship immediately. Automatic polling checks it again after one minute. Neither action resubmits the draft. A busy upload service leaves text and existing photos available.

## Keep existing chat photos readable while uploads are paused

The static reader needs the existing photo table, relationship, read policies and authenticated sessions. It serves only the public application files. The browser requests the stored bytes directly from Supabase using the current session on preview and again on every download. The reader has no chat upload route or file picker. Text chat still supports sending. Private messages and the activity gallery keep their existing paths.

Build the reader with Node 22 or later. Set only the public release project and the exact reader origin. The example uses the ZAZIMO GitHub Pages site. A dedicated HTTPS origin is also supported. The reader requires the exact origin and either `/Zazimo/` or `/Zazimo/index.html`. This check prevents accidental activation on a different deployment. Database policies decide access to every photo.

```sh
ZAZIMO_CHAT_RELEASE_PROJECT=yurqbwylqbzuvpgdcyvv \
  ZAZIMO_CHAT_READER_ORIGIN=https://zazimo.github.io \
  node supabase/chat-photos/build-reader.mjs /tmp/zazimo-reader
```

The command creates a new directory without publishing. For a project site, map the contents of the generated `Zazimo/` directory to the project root exactly once. The reader cannot create missing photo records. When the relationship is absent, text-only recovery still applies. Never enable the writer on a static host. Disable the writer at the proxy and in the database when pausing, since previously opened clients can still attempt sends.

Automated tests intercept all requests for the Pages build. An independent loopback HTTPS site without the upload route also checks the same saved bytes and the loss of access against disposable Auth sessions and real PostgREST policies. Before beta, verify sign-in, a full download on Android, removal from the activity and the return to an upload-enabled site on the approved origin.

## Prepare a release without publishing

Run `preflight.sql` as a read-only query on the intended database before the first installation. It checks catalog metadata only. Investigate any false result, including the review flags. Existing objects make a repeated install fail the check. Review the actual policy predicates and grants separately. The query cannot confirm the API schema cache, user sessions, service availability or secret provisioning.

The release builder writes a new directory outside the checkout. Use a clean build environment with Node 22 or later. Set `ZAZIMO_CHAT_RELEASE_PROJECT` to the reviewed ZAZIMO project reference and `ZAZIMO_CHAT_RELEASE_ORIGIN` to the canonical HTTPS origin of a dedicated server under your control. No trailing slash or path is accepted. Keep credentials and staging settings out of this process. The source page supplies the existing public API URL and publishable key. The service and the builder compare them to the project and public key fingerprint in `project.mjs`. When the publishable key rotates, verify it in the project and update the browser and fingerprint together.

```sh
node supabase/chat-photos/build-release.mjs /srv/zazimo/release-new
```

Only `web/` may be served as the document root. The app stays under `/Zazimo/`. Use the nginx template below with the release hostname, TLS certificate, the release web root and the packaged `proxy/nginx-chat.conf` include. Keep `service/` private. Confirm the new site URL is allowed for Supabase Auth redirects. The release does not install SQL, create a secret, start a process or change the default site.

Follow the database installation and key provisioning sequence below on the intended environment before enabling the new web root. Verify an authenticated read of the message timeline including `event_chat_photos(message_id)` through PostgREST before switching traffic. Keep the previous site available for rollback. The release listener requires the same two public release settings at startup and a separate signing key from the server secret manager. From the packaged `service/` directory, cache dependencies before restricting runtime network access.

```sh
deno cache --no-lock chat-photos/serve-release.mjs drafts/event-attachment-upload/photo-validation-worker.mjs drafts/event-attachment-upload/photo-jpeg-validation.mjs
deno run --cached-only --no-lock --no-prompt \
  --allow-read=chat-photos/release.json,drafts/event-attachment-upload \
  --allow-env=ZAZIMO_CHAT_RELEASE_PROJECT,ZAZIMO_CHAT_RELEASE_ORIGIN,ZAZIMO_CHAT_SIGNING_KEY \
  --allow-net="127.0.0.1:8000,${ZAZIMO_CHAT_RELEASE_PROJECT}.supabase.co:443" chat-photos/serve-release.mjs
```

The packaged service listens only on loopback. Apply the same resource limits, logging restrictions, isolated validation and pause procedure as for staging. The release tests intercept every HTTP call in Chromium. The packaged decoder check runs without Deno network permission, using simulated Auth and REST responses. Neither check publishes to the configured project.

## Build a single-host HTTPS bundle

The signed uploader runs Web Workers for isolated decoding and cancellation. [Supabase Edge Functions limits](https://supabase.com/docs/guides/functions/limits) exclude this API. The host bundle keeps the existing decoder and the same-origin browser route. Building it never starts a service or changes DNS, the database or GitHub Pages.

Use Node 22 or later on a clean checkout and choose an output directory that does not exist. Replace the example origin with the final HTTPS origin. The public project and key are checked against the same pins as the release build.

```sh
ZAZIMO_CHAT_RELEASE_PROJECT=yurqbwylqbzuvpgdcyvv \
  ZAZIMO_CHAT_RELEASE_ORIGIN=https://chat.example.invalid \
  node supabase/chat-photos/build-host.mjs /srv/zazimo/new-host
```

The two Docker Compose build contexts are separate. Only nginx serves web assets. The Deno container shares the network namespace of nginx and listens on loopback. Its decoder dependencies are cached during the image build. Both containers run as unprivileged users with read-only filesystems, bounded temporary storage, memory and process limits. The only published port is HTTPS. It binds to 127.0.0.1 by default.

For deployment on an approved server with Docker Compose v2, mount three independent files outside both build contexts. Set these environment variables to absolute paths. Keep the parent directory private and make the files readable only by the intended container identities. Compose file mounts preserve host permissions, so check the UID mapping on the actual host.

| Variable | File | Container UID |
| --- | --- | --- |
| ZAZIMO_TLS_CERT_FILE | PEM certificate chain for the configured hostname | 10001 |
| ZAZIMO_TLS_KEY_FILE | Corresponding TLS private key | 10001 |
| ZAZIMO_SIGNING_KEY_FILE | Unique 32-byte signing key encoded as 64 lowercase hex characters, matching the private database key | 10002 |

Complete the database preflight, migration, key provisioning and Auth redirect checks described below before any traffic switch. In the generated directory use `docker compose -p zazimo-chat -f compose.json config --quiet` and `docker compose -p zazimo-chat -f compose.json up -d --build`. Check the published port locally first. To expose HTTPS directly, set `ZAZIMO_BIND_IP` to the approved host interface and recreate both services together. Keep the public host, port and origin intact. Rotate the certificate files and recreate the containers before expiration. Keep the previous site available for rollback. To withdraw this bundle, restore the previous route, stop the new Compose project and follow the pause procedure below. Preserve existing message and photo rows.

The signed CI job uses a one-day local certificate, a disposable key and an invalid test hostname. It checks private paths, host, origin and missing-login rejections over loopback HTTPS. It exercises the image decoders inside the upload container with networking disabled and simulated Auth and REST. The disposable Supabase integration separately verifies real sessions, delivery and withdrawal. Before beta, verify the approved hostname and certificate, login redirect, mobile upload, download, loss of membership and rollback on the intended host.

## Prepare a staging web root

Use Node 22 or later from the repository root. Supply the following public settings to the build process only. Keep the signing secret and database credentials out of its environment.

| Variable | Required value |
| --- | --- |
| ZAZIMO_ALLOW_STAGING_TESTS | `true` |
| ZAZIMO_STAGING_PROJECT_REF | Dedicated test project reference, 20 lowercase alphanumeric characters |
| ZAZIMO_STAGING_URL | `https://<test-ref>.supabase.co` |
| ZAZIMO_STAGING_ANON_KEY | Test project's publishable key or legacy anon JWT for that project |
| ZAZIMO_CHAT_STAGING_ORIGIN | Exact dedicated HTTPS web origin, e.g. `https://chat-stage.example.invalid`, without a trailing slash |

```sh
node --test tests/integration/chat-photo-https.build.cjs
node supabase/chat-photos/build-staging.mjs /srv/zazimo/new-stage
```

The parent directory must exist. Choose a new output directory outside the checkout. The command creates a private directory with only the eleven public assets under `Zazimo/`. Give the static server read access to that tree. It does not install SQL, publish files or modify the checked-in site. Do not copy the checkout into the document root.

The web build and service each require a matching non-production project origin and reference. The build rejects the original browser key, secret key formats and mismatched legacy JWT claims. An opaque publishable key does not identify its project locally. Verify that key and control of the separate hostname before use. These checks do not verify credentials with the provider. Run the signed disposable test above for two-way HTTPS delivery or `node --test tests/integration/chat-photo-https.browser.cjs` with Playwright for simulated cross-origin reads.

## Prepare an empty test project for activity chat

Only for a new, empty Supabase project dedicated to this feature. Never apply `staging-base.sql` to an existing app or a production database. It creates a limited test schema with a private marker, activity membership, text chat, read receipts and administrator-managed blocks and suspensions. Profiles double as the list of invited testers. Signups without profiles cannot see events, enroll themselves or post. There is no group management, private messaging or full application onboarding here. The staging rate limit counts activity messages only.

1. Check project identity, empty public schema, zero Auth users and pgcrypto in extensions. Apply `staging-base.sql` as one atomic migration. Run `preflight.sql` and review every flag.
2. Apply `install.sql` once, followed by `conversation-limit.sql`. Then apply `staging-chat.sql` as a single transaction. It supplies the pinned announcements, acknowledgements and mute settings that the activity dialog reads. Run `postflight.sql` with the writer paused. Do not copy data, credentials or signing material from the live project.
3. Before provisioning a signing key or creating accounts, run `tests/integration/chat-photo-https.staging.sql` as the migration owner. It requires an empty, marked project. It temporarily simulates organizer, participant, outsider and uninvited accounts, checks text and photo delivery, retry, blocking, suspension, coordination, removal and pause, and rolls back all sample records. Recheck that the tables are empty. Never run the separate `staging-ci.sql` bootstrap on Supabase.
4. For a hosted trial, provision dedicated test Auth accounts and corresponding profiles through the administrator. Create only synthetic events and role assignments. Use the independent host and key provisioning steps below. The automated database check does not exercise login or a real device.

## Package a complete staging host

For the Docker path, use the five public staging settings above in a clean build process. Set the project reference, API URL and browser key from the same **separate** Supabase project. Use a different hostname, certificate, signing key and Compose project from production. The command below builds the web root, proxy and uploader together. No server, DNS or database is modified.

```sh
node supabase/chat-photos/build-staging-host.mjs /srv/zazimo/chat-stage-new
```

The staging builder reuses the web-only checks. It rejects release settings, private Supabase settings and signing material. The service image contains only the staging entry point. The launcher checks the configured hostname, project and public key fingerprint against Compose before opening its signing secret. The fingerprint detects mismatched builds. Independently confirm the public key belongs to the project.

In a separate runtime session, follow steps 1 and 2 below on the test database. Set the three file paths from the single-host instructions to the staging files outside both image contexts. Use the generated Compose project in place of steps 3 and 4.

```sh
cd /srv/zazimo/chat-stage-new
docker compose --env-file /dev/null -p zazimo-chat-stage -f compose.json config --quiet
docker compose --env-file /dev/null -p zazimo-chat-stage -f compose.json up -d --build
```

The listener binds to loopback by default. Check the hostname, certificate and Auth redirects before granting access to the test devices. Complete step 5 on the test host. To stop it, run `docker compose --env-file /dev/null -p zazimo-chat-stage -f compose.json down` from the same directory and follow the pause procedure on that test database.

The signed CI job builds both hosts with disposable local TLS and key files. Each host must serve its exact web bundle and reject incorrect hosts, foreign origins and unsigned sessions. A second check exercises JPEG, PNG and WebP inside each built uploader without network access using simulated Auth and REST. The browser suite uses the staging proxy's actual web files. None of these checks confirms hosted credentials or domain ownership.

### Check the deployed test site before login

After the staging host starts, use the same source revision, Node 22 or later, and the same five public settings as for the build. Run `node supabase/chat-photos/check-staging-host.mjs` from the checkout in a clean environment. This command makes network requests. Use only a separate test hostname and project you control.

The check compares the served application and ten public assets byte for byte with the expected build. It checks HTML and JavaScript MIME types. Only after a match does it send the public key to the configured test project's Auth settings endpoint. Finally it sends a single placeholder byte to the photo route without a user token. The expected response is HTTP 401 with `sign_in_required` and caching disabled. Redirects, invalid TLS, mismatched assets and unexpected replies stop the check. Diagnostics omit response bodies and credentials.

Run `node --test tests/integration/chat-photo-https.deployment.cjs` to exercise this check offline with the packaged service and simulated HTTP responses. The check never creates a session. Actual acceptance still requires delivery, download and membership withdrawal with authenticated test users.

### Optional exchange on a dedicated HTTPS test host

This command writes two temporary photos and retracts them, updates read receipts and leaves the participant's test chat muted. It uses no administrator credentials. Use only a fresh synthetic activity on the isolated project, after enabling the test writer and verifying control of its hostname. The project administrator must create two confirmed Auth users without sending mail. Use unique addresses under `@example.com`, matching profiles and distinct random test passwords. Create a fresh event with a lowercase UUID and title `ZAZIMO test <event-uuid>`, substituting its exact ID. Set the first account as organizer. Enroll only the second account as participant. Leave coordinators, messages, pins and mutes empty.

Use Node 22 or later, Playwright 1.51.1 and Chromium. Provide a JSON object with exactly three fields, `event` (the event UUID), `organizer` and `participant`. Each account object contains only `id`, `email` and `password`. Use lowercase canonical UUIDs and independent 12–128 character printable ASCII passwords without spaces, with letters, nonletters and at least six distinct characters. Pipe this JSON through standard input from a private source. The limit is 4 KiB. Never put passwords in arguments, environment variables, CI logs or the checkout.

```sh
env -i PATH="$PATH" \
  ZAZIMO_ALLOW_STAGING_TESTS=true \
  ZAZIMO_STAGING_PROJECT_REF="$ZAZIMO_STAGING_PROJECT_REF" \
  ZAZIMO_STAGING_URL="$ZAZIMO_STAGING_URL" \
  ZAZIMO_STAGING_ANON_KEY="$ZAZIMO_STAGING_ANON_KEY" \
  ZAZIMO_CHAT_STAGING_ORIGIN="$ZAZIMO_CHAT_STAGING_ORIGIN" \
  node tests/integration/chat-photo-https.pair-hosted.mjs --exchange-and-retract-test-photos \
  < /run/secrets/zazimo-disposable-pair.json
```

The runner checks the complete site before entering credentials. It verifies both identities and each account's view of the empty activity before the exchange. Use a single exclusive test run. Keep the fixture private and dispose of the accounts, sessions, test event and residual preferences after either success or failure. A failed run can leave messages. Inspect it before cleanup. Pause the writer when the trial ends. Hosted removal of the final participant role remains a separate administrator test. A physical phone is still required for final acceptance.

Run `node --test tests/integration/chat-photo-https.pair-guards.cjs` for offline checks of the input, target, order of operations and sanitized diagnostics.

## Database checks after installation

Run `postflight.sql` as the migration owner after installation, after provisioning and again after any pause. It reads catalogs and the existence of the writer row only. An error, a missing value or a failed diagnostic needs review before continuing.

| Phase | signer_provisioned | reader_schema_ok | writer_schema_ok | All diagnostics |
| --- | --- | --- | --- | --- |
| New installation or paused | false | true | true | true |
| Key provisioned | true | true | true | true |

The checks cover the message relationship, read policies, table and column privileges, triggers, RPC signatures and execution grants. They cannot verify the policy expressions, key agreement, API schema cache or successful delivery. Verify those independently. A provisioned key alone does not establish that the service is working.

## Same-origin HTTPS route

The following is a template for an independently controlled staging host. Substitute the actual hostname, valid certificate paths and web root. The web root must contain only public browser assets, including the three browser photo modules. Keep SQL, service sources, repository metadata and secrets outside it. Use a dedicated hostname without untrusted scripts or other tenants. Point the server at the generated web root. Keep the checked-in origin empty.

```nginx
# http context
limit_req_zone $binary_remote_addr zone=zazimo_photo_ips:1m rate=2r/s;
upstream zazimo_photo_service { server 127.0.0.1:8000; }
server {
    listen 443 ssl;
    server_name chat-stage.example.invalid;
    ssl_certificate /etc/zazimo/fullchain.pem;
    ssl_certificate_key /etc/zazimo/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    access_log off;
    error_log /dev/null crit;
    client_header_timeout 10s;
    large_client_header_buffers 4 16k;
    set $zazimo_authority "chat-stage.example.invalid";
    include /etc/zazimo/nginx-chat.conf;
    root /srv/zazimo/new-stage;
    types {
        text/html html;
        text/javascript js mjs;
        application/json json;
        image/svg+xml svg;
        application/manifest+json webmanifest;
    }
    location /Zazimo/ {
        limit_except GET { deny all; }
        try_files $uri $uri/ =404;
    }
    location / { return 404; }
}
```

Use the same authority as ZAZIMO_CHAT_STAGING_ORIGIN. For a nondefault port include the port in both the origin and the authority. Validate the nginx configuration before reload. Avoid additional location rules that can override the upload location. Apply service resource limits and a total connection limit at ingress. The per-address burst control complements the database's per-account limit.

## Deployment sequence for an independent staging environment

1. Run `preflight.sql` and review every result. Confirm that the target has the current chat policies, helper functions, rate trigger and pgcrypto in the extensions schema. Review grants on public and private schemas. Keep private outside the PostgREST exposed schemas. Inspect the migration and run `install.sql` once with a migration owner in a transaction-aware SQL client. It makes no changes to existing chat grants or policies. Name conflicts or missing prerequisites abort installation. Apply `conversation-limit.sql` after the photo table exists. Verify `photo_quota_triggers` in `postflight.sql` before provisioning. The empty writer table leaves publication disabled.
2. Use a secret manager to generate a unique 32-byte random key for this environment. Provision the same 64 lowercase hex characters to the service and database using a private, parameterized administrator connection with statement parameter logging disabled. Never put the key into a browser build, request header, repository, SQL history, console output or CI artifact. The database holds secret key material, so limit administrative and backup access. Use a fresh key for rotation.

```sql
insert into private.event_chat_photo_writer(singleton,signing_key)
values(true,decode($1,'hex'))
on conflict(singleton) do update set signing_key=excluded.signing_key
```

3. Run `server.mjs` from the repository root in an isolated Deno 2 runtime with the sibling validation modules available. Set ZAZIMO_STAGING_PROJECT_REF to the same test project reference as the build, ZAZIMO_CHAT_SUPABASE_URL to its exact HTTPS project origin without a trailing slash, ZAZIMO_CHAT_PUBLIC_KEY to a publishable or legacy anon key, and ZAZIMO_CHAT_SIGNING_KEY to the secret. Use the same project as the browser. Restrict outbound access to that project, bind the listener to loopback, and preinstall the decoder dependencies. An example with the host substituted by the operator follows.

```sh
deno run --allow-read=supabase/drafts/event-attachment-upload \
  --allow-env=ZAZIMO_STAGING_PROJECT_REF,ZAZIMO_CHAT_SUPABASE_URL,ZAZIMO_CHAT_PUBLIC_KEY,ZAZIMO_CHAT_SIGNING_KEY \
  --allow-net=127.0.0.1:8000,PROJECT_REF.supabase.co:443 supabase/chat-photos/server.mjs
```

4. Route only HTTPS POST requests for `/event-chat-photos/<event UUID>/photo.<ext>` from the app origin to 127.0.0.1 port 8000. Pass Authorization, Content-Type, x-zazimo-caption and x-zazimo-request-id. Disable logging of these fields, bodies and provider payloads. Enforce a 1.5 MiB body limit, bounded headers, request deadlines, ingress throttling and process memory and CPU limits. Keep service clocks synchronized. Use the generated web root unchanged. The separate gallery upload switch stays disabled.
5. Verify the actual reverse proxy, authentication, browser upload, decoding, access loss, deletion and pause with disposable accounts before any public rollout. Check database capacity and retention. A photo is stored as up to 2 MiB of base64 in PostgreSQL. Do not mix the legacy loopback proof with this configuration.

## What is protected

The service uses the verified user's session, checks membership, decodes the photo, strips metadata and signs a single request for 60 seconds. PostgreSQL verifies the actual author, event, caption, MIME, bytes, request ID and expiry. The parent insert runs under the caller's policies and rate limit. A failed attachment rolls back the message. Direct API photo writes are denied. Reads depend on the parent message and its visibility. Deleting a parent cascades to its photo. A hashed retry identifier prevents re-creation for 24 hours after removal. Expired identifiers are pruned on successful writes, up to 128 per request. With no traffic, expired identifiers can remain until maintenance.

## Pausing and resuming

Apply `pause.sql` to remove the active database key. Writes and replays stop after the transaction commits. The existing message and photo rows and read policies remain available. Disable the upload route at the proxy, and retire the service secret. Use the static reader to keep existing photos visible. Leaving both browser settings empty disables all activity chat photo reads and uploads. To resume, provision a fresh matching key, restart the service and verify with staging accounts. Do not drop the tables for rollback.
