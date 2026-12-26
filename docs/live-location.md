# Live location implementation requirements

Allowed durations (minutes): 15, 60, 240, 480, 720, 1440. Free senders: 15 minutes only. Premium senders: all six durations. Default 15 minutes for Free and 60 minutes for Premium. Receiving and viewing is free. Server must check active premium entitlement when creating a session; reject longer Free sessions regardless of client input. Existing sessions must not extend automatically.

First scope: direct messages, explicit recipient and sender consent. Never publish live coordinates to the public feed. Server must enforce expiration and revocation on every read and update, verify sender identity and recipient access, and deny blocked pairs. No location history: overwrite latest fix only; purge expired/revoked coordinates. No automatic restart or extension. Display last update timestamp and stale status. Stop geolocation watch on logout, revocation or expiry. Browser background tracking is not guaranteed. Group/event sharing requires separate membership authorization and explicit audience confirmation.

Acceptance tests: all six durations for Premium; Free 15 minutes allowed and all longer durations rejected server-side; Free recipients can view authorized shares; unauthorized third party denied; expired and revoked sessions unreadable; blocked pair denied; sender-only updates; no location access before consent; stale location indicator; no automatic restart. This document is a specification, not a deployed implementation.

## Precision and map refresh candidate · 21 December 2026

Sharing starts only after confirmation, with a roughly 1 km grid by default. A sender must choose precise sharing separately for each grant. Loading the embedded map also requires a separate action from the viewer.

- Revision zero is reserved for approximate sharing. The draft database constraint prevents a precise row at revision zero. The viewer also rejects such a response before creating a link or map. An active grant with no coordinate fix cannot retain a previous fix timestamp; the migration clears legacy fixes before validating that constraint. Stopped rows may retain a timestamp until the existing purge, but are not readable. A positive revision alone does not grant access. The sender-only operation, participant checks, mode, expiry, revocation and blocking still apply.
- Changing to approximate or stopping a share closes all matching previews in the sender’s chat before the request leaves the client. A pending stop or downgrade prevents reopening that preview. A failed stop remains pending until retried.
- A recipient’s open chat normally checks every 15 seconds. At the start of each check the client removes the old marker, map and link. A change in the server’s consent revision requires a new map choice. When the same grant appears in multiple cards, observing changed consent, terminal denial or expiry immediately closes the other open cards for that grant, including pending reads, without retaining detached DOM nodes in the observation ledger. The same retirement applies when a validated server response masks or resets the current fix, or reports a shorter expiry than previously observed. An older masked timestamp cannot retire a newer fix; an older expiry response cannot extend authorization. A locally stale, still-unmasked measurement (for example after a wall-clock jump before timer delivery) also retires sibling views without changing another grant or retiring a newer measurement. A delayed or failed initial map library load triggers a fresh permission check before displaying a point or fallback link.
- The receiver can learn about a remote change only when it contacts the server. Polling, background tabs and connectivity can delay detection. These controls cannot retract coordinates already copied or sent to an external map service.

### Verification before release

1. Run `node tests/gps-sender-release.test.mjs`, `node tests/check-html.mjs`, `node --test tests/notification-event-pages.test.cjs` and `node tests/gps-logout.browser.mjs` with the browser dependencies used by CI. The browser test uses simulated GPS, map tiles, accounts and HTTP responses.
2. Run the precision SQL fixture in its disposable database. The release gate must also reject direct or delegated replication-role SET, block-table mutation privileges outside the reviewed owner-scoped RLS, and Premium entitlement write grants. The existing client non-DML ACL candidate (#39) is a release dependency where those grants are still present; do not silently fix production ACLs as part of a GPS test. Confirm the release check rejects a missing, unvalidated or weakened consent constraint. Run `ZAZIMO_RUN_HOSTED_GPS=false node --test tests/gps-hosted-staging.test.mjs` to check the acceptance runner offline. Only the separate hosted run verifies the target service.
3. On isolated hosted staging, verify a precise-to-approximate change and a stop during an open receiver map. Check that the old point has been cleared in the database, that an older revision cannot restore it, and that blocked or unrelated accounts have no access. Exercise the six durations and verify cleanup.
4. Before production, verify migration and recovery steps and repeat the two-device test on Android and desktop. Keep the versioned client and server changes together.

### Open receiver maps

The receiver distinguishes waiting for a first fix from a measurement that has aged out. After two minutes the browser removes the marker and link. A server response with hidden coordinates and a retained measurement time shows the stale warning and the last update, including its date across local midnight. A change of precision removes the earlier timestamp. An expired or stopped grant closes the preview.

The [map test](../tests/gps-receiver.browser.mjs) opens the integration page in two Chromium contexts at 390 and 1280 pixels. Both represent the recipient. The test invokes the open-chat refresh function, simulates the invitation and map tiles, and blocks outgoing browser requests. Only the receiver's read for one synthetic grant is connected to the test driver. All login credentials remain outside the page.

With the Playwright and Chromium versions used by the browser workflow, run these checks without a hosted connection.

```sh
ZAZIMO_RUN_HOSTED_GPS=false ZAZIMO_RUN_HOSTED_GPS_MAP=false ZAZIMO_TEST_OFFLINE_GPS_MAP=true node --test tests/gps-hosted-staging.test.mjs
node tests/gps-contact-quota.browser.mjs
```

The manual `GPS hosted staging acceptance` workflow runs both hosted scenarios sequentially under its existing protected environment and exclusive concurrency lock. It installs the pinned Chromium dependency before the test step receives credentials, and runs the receiver scenario only if API acceptance succeeded. Push and pull-request runs remain offline-only. Do not dispatch until existing exclusive fixture identities and staging approval are available.

For hosted verification, use the same three exclusive staging accounts and public client configuration as the GPS acceptance workflow. Finish the main hosted run first and verify zero active grants and blocks. Keep these fixtures exclusive until the map run has logged out. Never supply an administrator key. The run takes a little over two minutes and uses normal server time.

```sh
ZAZIMO_RUN_HOSTED_GPS=false ZAZIMO_RUN_HOSTED_GPS_MAP=true node --test tests/gps-hosted-staging.test.mjs
```

Verify that an old precise write fails after the downgrade, both viewers discard the earlier link and timestamp, and the next approximate point requires a new map choice. Stop the grant with both maps open. Verify the scheduled purge before removing any disposable accounts. The checks use synthetic locations. Android permission changes, suspended tabs and real device switching still need a separate device run.

### Coordinated ACL and GPS migration order

The existing #39 non-DML ACL draft is included unchanged as a GPS release prerequisite. On disposable PostgreSQL only, the base and precision fixtures reproduce the catalog drift, run that exact draft twice, verify the client non-DML privileges are absent and ordinary message/comment grants and RLS remain intact, then run the GPS migrations and tests. The test uses synthetic tables, not hosted accounts. A production rollout still requires isolated hosted acceptance, current catalog checks, coordinated migration review and approval. Do not copy fixture DDL into staging or production. Apply the reviewed ACL migration before the block revocation and precision migrations; keep the versioned client and server release coordinated.

### Cron operational gate

The release check requires the configured maintenance role to retain LOGIN, permission to execute the invoker-only purge, and RLS-capable table access. A green run history alone is insufficient if the role has since lost LOGIN. Eight recent, completed, identity-matched executions must not overlap and each must finish before the next nominal five-minute period; slower purges block release for investigation, not automatic rescheduling. pg_cron documents single-instance execution per job and requires LOGIN for job roles. The disposable fixture tests no-login drift, overlapping logs and a five-minute execution without modifying real cron jobs.

### Disposable Supabase sign-in test

The precision PR workflow starts a fresh local Supabase stack and runs the same HTTP scenario as the hosted test. It signs in three temporary accounts through Auth and sends GPS requests with the ordinary client key. Only the local setup and cleanup use the local administrator key. The SQL fixture retains Supabase Auth and models the GPS tables and the Premium field of the quota lookup. It has no chat data or scheduled jobs.

The test checks stored coordinates immediately after a precision downgrade and a block in both directions. It waits 125 seconds for actual server-side freshness checks. For the final expiry case it shifts the disposable grant timestamps back 16 minutes and invokes the purge directly. It removes the temporary users and discards the stack without a backup. Hosted acceptance still requires its own dedicated fixtures, natural expiry, scheduled cleanup and the two-device check. Never install the local fixture on a hosted project.

### Empty chat staging project

The local sign-in job now models the paused chat dependencies before installing the GPS schema. It rehearses the staging transaction, checks that rollback removes the new objects, installs the same body, runs the SQL scenario and checks that all test rows disappear. The full Auth and HTTP scenario then signs in on this local stack.

The output of `node db/build-gps-staging.mjs` is a single transaction body for the empty, dedicated chat staging project. Verify the project identity and migration history first. The installation requires a transaction-local `zazimo.gps_target` equal to `isolated-staging`. Run only with the chat writer paused, no users and no current GPS or contact schema. The installation reuses profiles and the existing photo limit helper. GPS uses public.user_blocks, separate from the isolated chat fixture. Only the Premium flag of my_daily_quotas is modeled. No contact ledger, production policy, scheduled purge or photo writer is installed.

Run `tests/db/gps-staging-check.sql` as one script on that verified empty project with `zazimo.gps_test` set to `isolated-staging` for the connection. It uses three uncommitted synthetic identities with database role and claim changes and rolls back. Check the marker and zero residual rows. The test simulates age and expiry and calls the purge directly. It does not exercise hosted password login, API routing, cron or physical devices. Never upload the local fixture or point the staging installer at production.

### Hosted staging record · 23 December 2026

The dedicated staging project received `20261223082908_staging_gps_precision_and_block_revocation` from [the tested candidate](https://github.com/Zazimo/Zazimo/commit/bf4d52f3f1f0792869bb783e356ecf5f583c59d5). The database scenario returned `gps_staging_checks_passed`. After rollback, users, profiles, entitlements, blocks and shares were empty. The chat photo writer remained paused. The photo helper returned 5 slots for Free, 20 for Premium and 5 after entitlement expiry.

A separate staging migration `20261223083029_staging_gps_purge_every_five_minutes` installed the five-minute job. Its source is in `db/gps-staging-purge.sql`. Both migrations are already installed on this staging project. Do not replay them.

Use `tests/db/gps-staging-status.sql` for aggregate counts and the latest purge timestamps. Run the full read-only `db/live-location-release-check.sql` with transaction-local `zazimo.gps_release_phase` set to `precision` for the actual release criteria, including eight recent successful scheduled runs. A job count alone cannot show correct timing or access.

The [disposable sign-in run](https://github.com/Zazimo/Zazimo/actions/runs/51286136323) and the hosted SQL test cover different paths. The manual hosted HTTP workflow still needs three dedicated QA accounts. The hosted database test rolls back all identities, so it provides no login credentials. See the follow-up below for the separate expiry test. No production changes were made by either staging migration.

### Hosted expiry follow-up · 24 December 2026

On 23 December a 15-minute staging share expired at 11:15:42 UTC. The scheduled job ran at 11:20 UTC. The 11:21 UTC database check found zero active shares, coordinates or remaining rows.

On 24 December all three dedicated accounts signed in again. Each authenticated HTTP POST to `my_active_live_locations` returned HTTP 200 and an empty array. An unauthenticated request with the public key returned HTTP 401. All three global logouts succeeded. Cleanup targeted the exact three IDs, test addresses, creation time and server-side run marker. A separate query confirmed zero fixture users, sessions, profiles, entitlements, blocks and location rows. The photo writer stayed paused.

This follow-up verified sender recovery after the scheduled purge. It did not query the original expired ID through both reader APIs. The [automated workflow](https://github.com/Zazimo/Zazimo/actions/runs/51543348973) ran its offline checks only. The full hosted suite needs fresh exclusive fixtures for the pre-expiry refresh, reader checks and open map test. Repeat on Android and a second device before release.

### Movement and response replay · 24 December 2026

The dedicated staging API returned the first synthetic precise fix to the intended recipient. A third signed-in account received an empty result. After more than two minutes of actual server time, both read APIs hid the previous coordinates. The versioned read retained the measurement time. A new measurement moved the point. Switching to approximate mode cleared the stored fix and timestamp, rejected a delayed precise write and then returned the expected approximate cell. Stopping the share left both reader calls and sender recovery empty. Scheduled cleanup removed the stopped row.

The [browser regression](https://github.com/Zazimo/Zazimo/commit/b734b3f64a17b1526abc4a75013a39665d936f07) contains six synthetic response states with fractional timestamps. It checks the marker, map center, zoom, full link, old link retirement and attempted reopening on two screen widths. Use the existing offline browser command above with `ZAZIMO_TEST_OFFLINE_GPS_MAP=true`. No project key, account details or share ID are stored in the replay.

The [push workflow](https://github.com/Zazimo/Zazimo/actions/runs/51616580995) ran its offline checks and skipped the manual hosted job. Direct server calls and the browser replay were separate. For a live browser check, run the signed-in suite and then the open-map command above with fresh, exclusive staging fixtures.
