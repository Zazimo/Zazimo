# ZAZIMO development status

## Mobile recovery for activity photos, location sharing and contacts · 26 December 2026

Integration parent [62ee958](https://github.com/Zazimo/Zazimo/commit/62ee95870ccc045b639928670d65df0beb25ee7d) passed all eight push workflows. This change limits each activity chat refresh to 20 seconds across messages, optional photo metadata, pins and coordinators. A queued refresh can then display a confirmed upload even when the previous read stalled. Closing the chat cancels the read. Photo preparation has a separate 20-second deadline. A delayed quota or sign-in response cannot start an upload after the 45-second send window. A lost receipt still requires an explicit retry with the same photo and caption.

On foregrounding or reconnecting, the sender retires an expired GPS watch before server recovery. Unconfirmed stop warnings survive offline, visibility and recipient changes. A definitive first-send HTTP 400 contact-limit refusal releases the private composer immediately and keeps the draft. A retry of an uncertain delivery still reconciles its original ID. No changes to database policies, quotas, sharing durations or entitlements.

All six new chat refresh cases failed on the parent and pass with this change. Local checks passed 244 Node tests with two hosted-only cases skipped, plus 665 sender, 318 receiver, 25 transport and 12 block assertions. Verify browser and database workflows on the resulting commit. The live site showed the signed-out Slovak guest view. No member chat was used. Hosted GPS with dedicated accounts, coordinated deployment and [device checks](MVP_ACCEPTANCE_TESTS.md) remain outstanding.

## GPS sibling map supersession · 26 December 2026

The integrated parent [1c0a5af](https://github.com/Zazimo/Zazimo/commit/1c0a5afed1012a2d3ec1fb35d21b95d341fc5687) passed all eight push workflows, including [browser](https://github.com/Zazimo/Zazimo/actions/runs/51967137192) and [unified contacts](https://github.com/Zazimo/Zazimo/actions/runs/51967137342); it is zero commits behind main at review. When a different card observed a newer authorized GPS measurement, an older sibling retained its map and href until a later interaction or timer even though the shared freshness guard already rejected that sample. Retire sibling views immediately when a newer valid measurement supersedes a known measurement. The old client fails the added regression; the candidate passes 318 receiver, 616 sender and 25 transport assertions in the isolated JavaScript harness, and 2 inline scripts parse. Native mobile/browser and database CI on the resulting commit remain required. Production catalog read-only: all public tables have RLS, one active GPS cleanup job, 12 successes and zero failures in the prior hour; precision mode remains undeployed. Hosted exclusive signed-in fixtures and coordinated migration approval are still release gates. No account creation, database mutation, entitlement changes, merge or deployment.

## GPS known masked fix after clock rollback · 26 December 2026

The integrated parent [53cbb16](https://github.com/Zazimo/Zazimo/commit/53cbb169f843d1dd5c681ce6a46c5a9b52433560) passed all eight push workflows, including [browser](https://github.com/Zazimo/Zazimo/actions/runs/51947377537) and [unified contacts](https://github.com/Zazimo/Zazimo/actions/runs/51947377505). A complete server-masked response for the exact known timestamp could be rejected as implausibly future after a receiver clock rollback, leaving sibling maps open. Accept the mask only for the already observed timestamp in this case, retire it across sibling views, reject its replay and allow recovery on a newer valid fix. Unknown future masks and partial coordinates remain rejected. The baseline fails the new regression; the candidate passes all 317 receiver assertions in the isolated JavaScript harness and 2 inline scripts parse. Full native CI is still required for this commit. Staging cron read-only aggregate: 288 successes, zero other outcomes in 24 hours, latest 15:15 UTC. Hosted exclusive signed-in fixtures and coordinated migration approval remain release gates. No account creation, database mutation, quota change, merge or deployment.

## Integrated GPS clock rollback and current release gates · 26 December 2026

At [b217594](https://github.com/Zazimo/Zazimo/commit/b2175940c7f6b53d8fdecd148943021b9fd2bfe2), all eight push workflows passed, including [mobile/desktop browser smoke with GPS receiver regression](https://github.com/Zazimo/Zazimo/actions/runs/51940221553) and [all five unified contact jobs](https://github.com/Zazimo/Zazimo/actions/runs/51940221518). The #54 head a176e6a had eleven successful PR workflows; its protected hosted job was skipped, not passed. The integrated head was zero commits behind main at review.

The regression added here demonstrates that a backward wall-clock jump of more than 60 seconds could retire the clicked or refreshed card but leave its sibling map and link visible. Retire that known measurement across the grant and reject its replay even after clock correction; a newer valid measurement can recover. A previously unobserved implausible future response cannot poison the shared observation ledger. The old client failed the new regression; the candidate passed all 312 receiver assertions in the isolated JavaScript harness and 2 inline scripts parsed. Full native CI remains required on the resulting commit.

At 13:21 CET the complete read-only staging precision release check passed 21/21, including the reviewed RPC bodies and all eight recent matching cron executions. Production and staging each had 288 successful scheduled purges in the previous 24 hours and zero other outcomes; staging Auth contained zero users. No hosted account, database change, product quota change or production deployment was made. Full hosted signed-in GPS/open-map acceptance remains blocked on approved exclusive fixtures; retain the final Android/device and coordinated migration gates. The activity chat photo retry is already deployed on main fe26e08; keep the cover candidate #52 separate pending its hosted validation.

## GPS sibling freshness and release checks · 26 December 2026

On the integrated candidate (parent [5428f57](https://github.com/Zazimo/Zazimo/commit/5428f57c2f97060d3e94f6e9b0a8c6c806993106)), a second card could learn that an unmasked measurement was locally stale after a wall-clock jump while the first card still retained its map and href. The fix retires sibling views immediately when the stale timestamp is not older than the shared observation. It does not retire another grant or a newer measurement. Six new assertions: the first fails against the old client; the candidate passes all 293 receiver assertions. The sender (616) and transport (25) harness assertions also passed in the isolated V8 test environment. The full block lifecycle harness requires browser/Node globals unavailable there and failed equally on the unchanged baseline; native CI is the release gate. Both inline scripts parse. No server, entitlement or production changes.

Read-only GPS preflight: staging precision 21/21; production base 15/17, with the expected missing block revocation trigger and reviewed RPC revisions. Both recorded eight successful five-minute cron executions, no cleanup backlog. Keep #54 draft and the integrated release gated on hosted signed-in acceptance with approved exclusive fixtures, coordinated migration approval and final device acceptance; no new hosted identities were created. The approved Free 15-minute and Premium 15/60/240/480/720/1440-minute durations remain unchanged.

The prior integrated push had a registry rate limit on the disposable signed-in contact job; its [single-job retry](https://github.com/Zazimo/Zazimo/actions/runs/51930751716/job/160570667517) succeeded. All five #55 jobs on the parent are green. New commit CI remains required; no production contact rule or reservation change.

## Hosted photo delivery and GPS response replay · 24 December 2026

Three synthetic accounts used ordinary sign-ins on the isolated staging project. Before testing uploads, the active `activity-chat-photo` function rejected a missing session (401) and an unrelated origin (403). A signed-in request with the writer paused returned 503. With the writer enabled briefly, the organizer sent a 159-byte JPEG twice with the same request ID. Both HTTP calls returned 201 with the same message ID. The database contained one message and one photo. The participant could fetch the JPEG and an account outside the activity received no rows. The organizer used one of five slots and the participant used zero of twenty.

The [GPS checks](live-location.md#movement-and-response-replay--24-december-2026) verified a moved point, loss of precision and revocation on the hosted APIs. The [browser run](https://github.com/Zazimo/Zazimo/actions/runs/51616581029/job/159541678256) replayed the synthetic responses offline at 390 and 1280 px. The staging writer is paused again. After cleanup the test project contained zero users, sessions, refresh tokens, events, messages, photos, retractions and location shares. This was an API test of the deployed upload function. Sending from the latest browser client directly to hosted staging, the simultaneous hosted map run and physical-device acceptance remain separate checks.

## Activity photo retries after reopening the chat · 24 December 2026

The original retry test kept the composer open. Closing it after a lost response dropped the request ID. In the new browser test, a Free sender's fifth photo filled the last slot and the next attempt stopped at the quota check. The integrated client now recognizes an explicit retry in the same tab by account, activity, prepared JPEG and caption. It keeps up to 20 unconfirmed fingerprints and request IDs across dialogs in memory. Signing out or changing accounts clears them. The file and caption must be selected again. A page reload clears this state. Other tabs do not share it.

The new case in [event-chat-browser.cjs](../tests/event-chat-browser.cjs) failed before the fix and passed afterward at 390 and 1280 px. It covers a lost reply, reopening the chat, a rate-limited retry, the original receipt, a deliberate repeat after success, another file with the same name, a changed caption, another activity and signing back in. Those responses are simulated. [Integrated client 7010116](https://github.com/Zazimo/Zazimo/commit/7010116b13d440ef886b6a96c2f7e3ad26a58568) passed eight push workflows and the [disposable two-account check](https://github.com/Zazimo/Zazimo/actions/runs/51607479721/job/159511130816).

The [standalone Pages candidate fe26e08](https://github.com/Zazimo/Zazimo/commit/fe26e0879585e1ebd131f0026793fca1597f13ce) is one commit above main 939578e and excludes the GPS and contact changes. It passed 161 local tests and all seven push workflows, including [browser checks](https://github.com/Zazimo/Zazimo/actions/runs/51608013337/job/159512921780). The [attachment workflow](https://github.com/Zazimo/Zazimo/actions/runs/51608185286) passed all five jobs. The [pair job](https://github.com/Zazimo/Zazimo/actions/runs/51608185286/job/159513505199) verified the pinned client using disposable Auth, Edge and PostgreSQL. It ran once in an empty activity and again after four real uploads. Dropping the first receipt, reopening, selecting the same photo and caption, simulating HTTP 429 and retrying returned the original message ID. Each case added exactly one message and photo. Fresh downloads matched both previews. Retraction restored the initial counts of zero and four, preserving the four earlier photo IDs.

Published fe26e08 on main at 15:58 CET after approval for the photo fix. [Pages deployment](https://github.com/Zazimo/Zazimo/actions/runs/51609677568) and the seven other main checks, including [browser tests](https://github.com/Zazimo/Zazimo/actions/runs/51609679831), passed. Artifact 17777378095 matched the tested index.html, homepage script, interest catalog and both changed tests byte for byte. Offline Chromium checks against the packaged page passed at 390 and 1280 px. No upload to a real member chat, database change or physical phone test. The next physical check covers first upload and recovery of the fifth photo after a lost response.

## Daily contact and photo-like counters · Development only, 24 December 2026

A stalled quota read previously left the refresh button disabled and a stale balance visible. In the integration branch, the old count clears during the read and the user can retry after 15 seconds. Superseded requests, logout and offline transitions cancel the previous read. Late responses cannot overwrite the next account or a newer balance. The quota screens now use all 19 interface languages. The two new cancellation cases failed on the previous client and passed after the change. Desktop and mobile Chromium tests check changing language while a response is pending. The server still decides whether a contact is new. No quota rules or database objects changed.

The integration branch retains its own session refresh and GPS logout handling, plus the mismatched-account regression test from the Pages release. Keep the remaining hosted GPS and final device checks separate.

Earlier checks on isolated hosted staging used three synthetic sign-ins. Two successful photo RPC calls left one organizer message with a 159-byte JPEG. Authenticated database checks found one readable photo for the organizer and participant, none for the outsider, and individual usage of 1/5 and 0/20. A separate rolled-back GPS test verified eight outcomes including a simulated 125-second-old fix, a distinct fresh point, precision downgrade, rejection of a delayed write and revocation. After cleanup the fixture accounts, sessions, events, photos, messages and GPS rows were absent and the writer was paused. These checks do not cover the new client through a hosted upload gateway or a physical device. No production changes.

## Activity chat photos and GPS follow-up · 24 December 2026

Latest integrated retry candidate [f226244](https://github.com/Zazimo/Zazimo/commit/f2262448fb2f9281e7abbfa88b65d3c871b88b66) preserves the initial photo request ID across an interrupted upload and a subsequent rate-limited retry. All eight push workflows passed, including [browser smoke](https://github.com/Zazimo/Zazimo/actions/runs/51603339929) and [contact acceptance](https://github.com/Zazimo/Zazimo/actions/runs/51603339781). At 15:20 CET both production and isolated staging recorded eight successful, completed GPS purges on the five-minute schedule; staging had both GPS migrations, zero shares and the photo writer paused. No cron repair was necessary. The current #55 candidate remains unchanged; do not introduce a reservation that counts an unaccepted request against the five-contact allowance. Hosted signed-in GPS acceptance and device tests remain release gates. CI for the new SQL test commit had not yet appeared at the time of this check.

The [attachment workflow](https://github.com/Zazimo/Zazimo/actions/runs/51603502030) passed all five jobs, including PostgreSQL 16 and 17 and both storage variants. The [two-account test](https://github.com/Zazimo/Zazimo/actions/runs/51603502030/job/159497815185) verified the pinned f226244 client with disposable Auth, Edge and database services. Its [test branch](https://github.com/Zazimo/Zazimo/commit/a07bc5cddf9334ba8e86748a918123f35fd1ab54) contains the upload service and test setup.

The first JPEG reached the database. The test dropped its success response and simulated HTTP 429 on the next attempt. An explicit third send returned the original message ID. The database held one message and one photo before and after the retry. Both accounts sent photos, downloaded fresh copies matching the previews and removed their own messages. This test covered a single open draft in Chromium. It used no remote Supabase accounts or physical devices.

[Client change 12b3907](https://github.com/Zazimo/Zazimo/commit/12b3907ab76d5c35ef15fb2ea478d662d1b59201) keeps the 45-second photo deadline in effect while a shared sign-in renewal is pending. Cancelling one caller leaves the renewal available to other requests. The [Chromium checks](https://github.com/Zazimo/Zazimo/actions/runs/51602028488/job/159492887665) held the renewal beyond the deadline for the first photo in an empty activity chat. The organizer retained the preview and caption. Resuming the renewal sent nothing automatically. One explicit retry performed one quota check and sent one photo. These browser checks use simulated services. All eight push workflows passed, including the [five contact jobs](https://github.com/Zazimo/Zazimo/actions/runs/51602028286).

The [photo quota test](../tests/db/event-chat-photo-quota-staging.sql) passed on empty, isolated staging with the photo writer paused. It checked the organizer and a participant in two activities, rejected the sixth Free and twenty-first Premium photo, recovered a slot after deletion and denied a non-member's quota lookup. It seeds and removes synthetic rows as the database administrator and queries quotas as the authenticated member. The transaction rolled back. A separate count found no accounts, sessions, events, messages, photos or retractions. The follow-up [5e7f7fb](https://github.com/Zazimo/Zazimo/commit/5e7f7fb5bbe61af6523ff13ada1e17311ba852b7) extended the same rollback-only staging test. It passed on 24 December: authors delete their own message, the organizer can moderate a participant's message, an ordinary participant cannot delete the organizer's message, outsiders and blocked members cannot read the corresponding photo bytes, direct photo deletion is denied, and moderation cascades to the photo and frees a Premium slot. A separate post-rollback aggregate confirmed zero Auth users, sessions, profiles, events, messages, photos, chat blocks, entitlements and GPS shares, with the writer still paused. No actual sign-in, service key, production change or paid infrastructure was used. Full hosted JPEG upload through the service using this client revision remains open.

To repeat the SQL test, confirm that the target is the empty, dedicated chat staging project. In a single connection, set `zazimo.chat_quota_test` to `isolated-staging` and run the complete script. Check for `event_chat_photo_quota_checks_passed` and confirm empty tables after rollback. Never enable the writer for this check.

The [24 December GPS push](https://github.com/Zazimo/Zazimo/actions/runs/51544792586) passed the offline job and skipped the manual hosted job. On staging, the precision check passed 21/21, including eight scheduled purges. The second set of three disposable GPS accounts and their sessions was removed after confirming the run marker and empty location tables. The [database scenario](../tests/db/gps-staging-check.sql) then passed and rolled back. No shares, blocks or fixture identities remained. Full signed-in hosted HTTP and open-map acceptance still need fresh exclusive fixtures. Keep physical devices, including Android, for the final pre-beta check. No production deployment.

## Location and contact integration · 24 December 2026

[Integration 623e2df](https://github.com/Zazimo/Zazimo/commit/623e2df13456a87a32a2733fb3be63ac8062cafc) combines [GPS #54](https://github.com/Zazimo/Zazimo/commit/256d6ea20e80eb8ba56ad7506d39614776198576) and [contacts #55](https://github.com/Zazimo/Zazimo/commit/76f519707c259d45f4aeb550238e2c2c2c53393b). A clock correction cannot extend a running sender or viewer deadline while the monotonic clock advances. Real device sleep still needs verification.

The [browser run](https://github.com/Zazimo/Zazimo/actions/runs/51543348964) passed the block and logout scenarios at 360, 390 and 1280 px. At 390 and 1280 px it also checked rejected invitations at the Free limit, session renewal, existing contacts and map refresh. These tests use simulated accounts, positions and server responses. The [contact suite](https://github.com/Zazimo/Zazimo/actions/runs/51543349201) passed all five jobs, including 99 checks with eight disposable sign-ins and separate service and read receipt checks.

[Upgrade rehearsal 9f5242e](https://github.com/Zazimo/Zazimo/actions/runs/51543729768) passed on PostgreSQL 16 and 17 in both installation orders. With GPS already in place, the fixture started with five prior contacts, two pending requests and one precise share. Acceptance for the existing pair preserved its original charge. The sixth request stayed pending. Neither recipient lost a slot. Blocking cleared the point and unblocking kept the old share inaccessible. The disposable schema passed 15 of 16 permission checks before the change, all 16 with the quota helpers installed, and the original 15 after rolling back to the savepoint. This covers rollback inside a transaction before commit.

See the [hosted expiry record](live-location.md#hosted-expiry-follow-up--24-december-2026). Release still requires the complete hosted runs, real devices, a review of the proposed recontact and sixth-request behavior and a coordinated client and database rollout. The integration branch has no production deployment.

## Combined location and contact checks · 23 December 2026

This integration candidate combines [GPS #54](https://github.com/Zazimo/Zazimo/commit/036be8ce5e7ed224a482dd0d9f17018c5c763dc9) and [contacts #55](https://github.com/Zazimo/Zazimo/commit/a6a4d84ef0446312c2c1f067d4a8f88f96f8af1e). The contact branch passed [all five quota jobs](https://github.com/Zazimo/Zazimo/actions/runs/51313249403), including 99 checks with eight disposable sign-ins and the service role rollback.

Blocking a contact immediately stops the local GPS watch for that person, clears the precise choice and removes open location links. A pending block prevents restarting or reopening that person's location. The client reconciles the server's block result separately. Even a failed block leaves sharing stopped locally. If revocation cannot reach the server, keep the existing stop retry. A previously shared point on a different device may remain until that device rechecks access or the grant expires.

The browser regression holds the block response and tries a late GPS update, a new start and a link refresh before both success and failure. It uses synthetic data at 360, 390 and 1280 pixels. Run `node tests/gps-sender-release.test.mjs`, `node --test tests/member-directory.cjs` and `node tests/gps-logout.browser.mjs` together. The tests retain the paginated block list, session replacement checks and explicit contact retry.

The separate staging database passed all 21 precision checks, including eight scheduled purges. Its Auth service responded and anonymous table reads were rejected. The 24 December entry records the subsequent expiry and account cleanup. Use two physical devices including Android during final acceptance. The production database and live client have not been updated by this integration.

## Friendship limits and server writes · 23 December 2026

The #55 candidate distinguishes the 30 outgoing requests in a rolling 24-hour window from the Free allowance of five new contacts in that window. All 19 interface languages cover the five friendship actions and both rejection messages. Changing language keeps the current buttons and pending action. If the requester has reached five contacts, the incoming request remains pending until the recipient tries again. No automatic retry or reservation is enabled.

The [local Auth job](../tests/db/unified-contact-local-auth.py) now runs a [rollback test with the existing service role](../tests/db/unified-contact-trusted-writers.sql) before creating its eight temporary users. A maintenance request without a member identity may create a pending invitation only. A block or requester suspension prevents it. The recipient must accept and only the requester is charged. A direct message without a member identity is rejected by #55, a change from the original guard. The [signed-in checks](../tests/db/unified-contact-auth-cases.py) cover photo failure and retry, a location invitation without coordinates, and duplicate charges after acceptance.

The application sends invitations and text with the member session. A catalog review of the public and private schemas found one direct SQL writer for these tables, `public.send_chat_photo`, which uses the caller's permissions and `auth.uid()`. This review cannot exclude dynamic SQL or external clients. Verify any external writers and complete hosted acceptance and the final device checks before release. These changes remain on the development branch.

## Production client permissions · 23 December 2026

Supabase migration `20261223075309_restrict_message_timestamps_and_client_table_permissions` applied #39 and #15 together with owner approval. The [tested source](https://github.com/Zazimo/Zazimo/commit/c1f8165bcd22b6c6811f686af588ae4c868087b2) and [all five successful checks](https://github.com/Zazimo/Zazimo/actions/runs/51280108115) are on the development branch. To reproduce the body for review, run `python3 db/build-client-permissions.py` at that revision. Its output with the final newline has Git blob ID `072a099bd8a04a7b92ccca546c2f17adec407a7c`. Do not reapply these drafts as pending dependencies.

The hosted catalog report improved from 11/16 to 15/16. The complete grants on messages, event comments and blocks matched the expected result. The authenticated role can supply only id, sender_id, recipient_id and body on message creation. Recipient updates to read_at remain subject to row policies. Photo execution, comment access and block management retained their application grants. The policy and trigger names matched the pre-release snapshot. No message contents were inspected or modified. Functional requests used only the disposable test environment.

The remaining check is `quota_helpers_private`. The #55 contact changes and the client-side receipt change are still on the development branch. The website remains at [939578e](https://github.com/Zazimo/Zazimo/commit/939578ebb7c39cee1e1f898c60229b804d43ab97). Final device verification is pending.

## Separate client permissions rehearsal · 23 December 2026

The `existing-client-permissions` job tests the current contact guard with only #39 and #15. On a disposable Supabase instance it starts with the five known permission differences, rolls the transaction back and compares grants and triggers. It then commits on that instance and expects only the missing #55 helpers to remain. The local schema omits profiles, so it has 15 catalog checks compared with 16 on the hosted database.

Three test members and anonymous requests exercise text, retries, read receipts, a location invitation without coordinates, photo attachment permissions, blocks and event comments. The photo fixture checks database access and deletion. It does not decode an image or share a live position.

[The first isolated run](https://github.com/Zazimo/Zazimo/actions/runs/51279838041/job/158404544791) passed 75 API and database checks, verified rollback before commit and removed all three test users. The follow-up also tests rejection of changed column grants and delegation rights and checks that repeating the release preserves the resulting permissions and triggers. Capture the original grants before applying to a hosted instance. A rollback before commit cannot undo a completed release.

`python3 db/build-client-permissions.py` prints a transaction body using reviewed revisions of both drafts. It connects nowhere. Apply only inside a single transaction after successful acceptance, a current client and schema review and production approval. A client supplying either timestamp during message creation will receive a permission error. Check the [catalog report](../tests/db/unified-contact-privileges.sql) after release. Contact accounting and the website require separate releases.

## Login and permissions · 23 December 2026

The #55 workflow now checks contact accounting with eight independent password logins on a temporary Supabase instance. It uses real Auth identities, PostgREST and the contact test schema. Only local account creation and cleanup use the local administrator key. Application requests carry the member's session or the anonymous key. No hosted credentials or live messages are needed.

The [read-only permissions query](../tests/db/unified-contact-privileges.sql) inspects role grants and database metadata. It checks 14 baseline conditions plus Auth and profiles when present. Production met 11 of 16 at review. The pending differences concern message timestamps on insert, non-DML rights on messages, event comments and blocks, and the missing #55 helpers. These differences describe rollout prerequisites. They do not establish that a member accessed someone else's data.

The separate hosted project has already passed a rollback rehearsal with transient schemas. The login workflow runs on a disposable local stack. Full hosted API acceptance and a physical-device check remain separate.

## Reconnecting after deletion · 23 December 2026

The #55 development branch treats a confirmed pair as one contact for the life of its private quota record. Removing a friendship or deleting the last message leaves the original initiator and time unchanged. Either member can reconnect without another charge, including at the five-contact cap. Blocks, suspensions, recipient consent and the independent pending-request limit still apply. This is a proposed rule for review before release.

The new `confirmed_pair` flag stores no message contents. Existing records start unconfirmed because the old guard could record a skipped insert. A historic charge still counts for its owner. On its own it grants no exemption to the other member. A later successful message or acceptance can confirm a pair without resetting the original time. No bulk backfill or new charge is created for unlogged conversations.

The disposable CI rehearsal installs the bodies of #39, #15 and #55 together under a savepoint. It checks recontact behavior, rolls back and compares the original permissions, trigger functions, schema and quota history. This verifies recovery **before commit**. It does not roll back a live release. Keep the existing hosted API, trusted-writer, strict sixth-contact and final device checks open.

## Contact and message candidate on 23 December 2026

Branch `feature/unified-contact-quota-55` builds on [the previous candidate](https://github.com/Zazimo/Zazimo/commit/da6adae8a49bf399294a1daf9d0026029c04657f). If the invitee started a conversation, accepting the invitation now preserves the requester's remaining slots. This requires a recorded reverse contact and a surviving message between the pair. Block and suspension checks still run first. The rolling 24-hour window limits new contacts only. Pending invitations still count toward the separate 30-request limit.

On isolated staging, a full requester was incorrectly rejected at acceptance before the change. The revised trigger functions passed the same test with synthetic identities, a block and unblock, an aged first charge, a genuine sixth contact and a combined message and acceptance. The transaction used temporary test schemas with the normal authenticated role. Rollback and cleanup were verified. This exercised the accounting logic only. Hosted HTTP, complete migration rehearsal, #39 permissions, trusted writers, deleted or unlogged conversations and the strict sixth-contact retry decision remain release checks.

The private chat now updates its local read state only for message IDs confirmed by the server in the active conversation. See the offline chat suite and the PostgreSQL 16/17 workflow for the matching HTTP contract. No production migration or release is included.

The disposable HTTP suite first checks the existing message permissions. It then applies the [timestamp draft from #15](https://github.com/Zazimo/Zazimo/commit/ff375d2f07c4ea6f7809dc8f86440af046c042ee) on top of #39 and #55. This second phase covers server timestamps, recipient read receipts, text, photo and location invitation messages using a shared quota. It creates no GPS shares. Production still allows the client to supply timestamps on message creation.

## Combined web release on 22 December 2026

The starting [Pages revision](https://github.com/Zazimo/Zazimo/commit/a4d4547b1cdcb0dec575c123580ba500664d0bc0) includes member-only avatar reads, profile privacy controls, photo limits and activity chat JPEGs. The [two-account test](https://github.com/Zazimo/Zazimo/actions/runs/51109853860) exercised both the Pages client and the separate private WebP host on a disposable stack.

This update brings together the account and browser tab changes from #33, the home translations from #56 and the gallery downloads from #58. The first screen, shortcuts, example activities and result counts use the selected language. Member-authored content stays unchanged. These changes do not migrate Storage permissions or activate a new upload service. The gallery fetches the stored originals. Activity chat photos use the existing compressed JPEG path.

The combined offline suite passed 204 Node tests and the HTML checks. See the release workflow results for browser coverage. Physical phone checks with two members remain in the final acceptance checklist. Track contact counting in #55 and location privacy in #53 separately.

## Review on 21 December 2026

The [main snapshot](https://github.com/Zazimo/Zazimo/commit/c4c8c5e3b86731b191184473f20f68894577f8a4) has a [successful Pages deployment](https://github.com/Zazimo/Zazimo/actions/runs/49849576669). There were four open issues and 30 open pull requests at review time. Several PRs are earlier stages of the same feature. Review the integrated candidates before merging individual drafts.

| Area | Evidence and remaining work |
| --- | --- |
| Accounts and discovery | Main has profiles, member search, relationship preferences, groups, coordinators and blocking. Offline member checks passed. Premium education filtering lacks a profile field and query support. [Auth and MFA](https://github.com/Zazimo/Zazimo/pull/57) still need hosted testing. |
| Activities | Main includes the map picker, invitations, attendance, activity chat and 72 sports including archery. Browser fixtures passed for a guest meeting point, directions and invitations. Google autocomplete is a separate [candidate](https://github.com/Zazimo/Zazimo/pull/26). Check the configured domain before promotion. |
| Chat and notifications | Private and activity chat, read receipts and older unread changes have offline tests. The authenticated direct-message UPDATE grant is limited to read_at. Verify hosted API permissions for [#5](https://github.com/Zazimo/Zazimo/issues/5). Device push registration and server delivery are disabled. Keep in-app notification checks separate. |
| Free and Premium | [#55](https://github.com/Zazimo/Zazimo/issues/55) passed [isolated database checks](https://github.com/Zazimo/Zazimo/actions/runs/50410882701). The deployed friendship triggers still lack acceptance accounting. Resolve the sixth acceptance, inbound contacts and trusted writes before promotion. Complete [#4](https://github.com/Zazimo/Zazimo/issues/4) on isolated staging. Checkout remains a draft. |
| Location | All 37 public tables had row-level security enabled. The last eight GPS cleanup runs succeeded. Production has no precision column. [#54](https://github.com/Zazimo/Zazimo/pull/54) includes consent, client and SQL tests. The [hosted job](https://github.com/Zazimo/Zazimo/actions/runs/50693854835) was skipped. Verify approximate default, revocation and cleanup on isolated staging before deploying [#53](https://github.com/Zazimo/Zazimo/issues/53). |
| Photos | [Covers](https://github.com/Zazimo/Zazimo/pull/52) and [gallery](https://github.com/Zazimo/Zazimo/pull/58) are candidates. The [combined attachment run](https://github.com/Zazimo/Zazimo/actions/runs/50742854169) passed PostgreSQL 16/17 and local Storage. Remaining work includes bounded WebP decoding, enforcing validation during upload, private access, hosted cleanup and device tests. |

### Account favorites in [#33](https://github.com/Zazimo/Zazimo/pull/33)

- Reproduced on main at 390 px with two simulated sessions. After switching accounts, the filter stayed checked and the second account saw the first account’s saved event. The same test with the candidate cleared the filter and the second heart.
- Main and beta use the same per-account storage key and stable event IDs. Web Locks serialize read-modify-write updates where supported. Other browsers retain best-effort writes. A session change invalidates queued actions. A temporary storage error keeps the original list intact. The updated offline shell has a new cache name.
- Favorites remain in this browser. The previous mixed list stays untouched. Only recognizable, unambiguous guest entries can be recovered. Previously saved remote activities without a known owner must be selected again. Browser storage is accessible to people with access to the browser profile.
- Local candidate verification with mocked services passed 198 Node tests, zero failed or skipped, plus HTML checks and six Chromium scripts. The two-document fixture queued simultaneous saves and verified both selections, an actual session switch in the UI code, and recovery after a failed read at 360, 390 and 1280 px. No hosted account, database mutation or physical device was used.
- Before release, check the candidate in CI and reconcile any overlapping card, translation and offline shell changes. Final manual checks are tracked in [MVP acceptance](MVP_ACCEPTANCE_TESTS.md).

## Historical notes from 16 December 2026

This file records verified facts, draft work and open tasks. Always re-check main, open PRs/issues and Supabase before coding. Do not infer that a feature is production-ready from its existence in code.

## Verified by inspection, NOT full end-to-end testing
- GPS: private.read_live_location checks participants, expiry, revocation and blocked users. private.update_live_location checks sender and active sharing.
- GPS cleanup: cron job zazimo-purge-live-location runs every 5 minutes; inspection on 2026-12-16 found 288 successful executions in the prior 24 hours. Cleanup removes expired or stopped shares.
- Map: Leaflet/OpenStreetMap plus manual coordinate fallback exists in index.html.
- Live sharing: Free 15 minutes, Premium up to 24 hours; user confirmation before sharing.
- Direct messages: authenticated role has column-level UPDATE privilege for read_at, not message body or sender.

## Draft / not deployed
- GPS privacy issue #53 and draft PR #54: approximate location by default (~1 km), precise only with explicit opt-in. SQL helper, smoke-test draft and server-enforcement draft exist on feature/gps-approximate-privacy-53. These are NOT tested or deployed.
- Do not merge until authenticated permission tests, atomic precise-to-approximate downgrade, UI consent switch, concurrency tests and safe migration/rollback are verified.

## Open tasks
- Issue #5: check recipient-only read receipts, RLS and DELETE/TRUNCATE permissions, run negative authorization tests. Do not repeat completed column-level UPDATE inspection.
- Issue #4: server-side Free quota boundary audit.
- Finish GPS UI and server integration; run mobile, functional and security regression tests before public beta.
- Home, profiles, groups, chats and notifications: inventory actual implementation before declaring complete.

## Coordination
One active hourly ZAZIMO development automation; duplicate paused. Check newest commits and open PRs before every write, avoid overlapping changes. Keep accurate commit/test/blocker evidence. Do not alter production user data unnecessarily or deploy risky changes without testing/approval.

## Testing policy agreed with project owner (2026-12-16)
- Defer **manual/practical end-to-end user tests** until the final pre-beta testing phase. Do not repeatedly ask the owner to test during feature development.
- Continue safe automated/static/SQL verification for each change; do not confuse deferring manual tests with permission to ship unverified security changes.
- Track every deferred practical test in a final acceptance checklist, and clearly distinguish verified code/DB behavior from untested user flows.
- Security fix applied in Supabase: revoked TRUNCATE on public.direct_messages from PUBLIC, anon and authenticated; subsequently verified both anon and authenticated lack TRUNCATE while authenticated SELECT remains available. Still requires final practical regression testing.

## Approved contact counting rule (2026-12-16)
- Count a Free user's new contact at the earlier of first direct conversation or acceptance of friendship. A pending friend request counts only toward the separate 30 requests / 24h anti-spam limit.
- Enforce the shared 5 new contacts / rolling 24h quota server-side, without double counting a user pair. Existing private.new_contact_log has unique (user_id,recipient_id); evaluate its lifetime uniqueness semantics and whether expiry/recontact should count before migration.
- Ensure acceptance charges the correct actor(s) according to product policy; do not silently penalize the recipient for accepting an inbound request. Avoid race conditions and preserve Premium exemptions.
- Status: APPROVED SPECIFICATION, NOT IMPLEMENTED. Manual practical tests are deferred to final pre-beta phase; automated verification still required before deployment.

## Permanent optimized execution protocol (approved 2026-12-16)
- Plan work as **large, coherent end-to-end feature blocks**, spanning frontend, Supabase schema/RLS/functions, security, integration, documentation and automated verification; do not fragment into a string of planning-only commits.
- At the start of each run, inspect current main HEAD, open branches/PRs/issues and this status file; prioritize blocking security/data-integrity issues and beta-critical user flows. Reuse existing work; never redo completed changes.
- For each block, define observable acceptance criteria and the smallest safe implementation path, then implement, review and run non-destructive automated/static checks in the same run. Batch independent reads; sequence dependent writes; refresh file SHAs before writes.
- Only call a block DONE when the integrated code is merged/deployed as appropriate and required technical checks pass. Distinguish drafted, implemented on branch, verified, merged and deployed. Record blockers once, then move to another independent block.
- Prefer complete functioning features and verified fixes over commit counts, repeated audits, speculative issues, or status messages. Minimize unnecessary user approvals and reports, but do not bypass required authorization for risky production changes.
- Maintain a short prioritized backlog and final pre-beta manual acceptance checklist. Defer manual/practical user testing until final pre-beta; continue technical verification during development.
- Preserve one active hourly automation, no duplicate jobs, no unsolicited progress reports. Current focus: issue #55 branch feature/unified-contact-quota-55, then GPS #53/#54 and beta-critical modules.
- **Resolve policy conflict before deployment**: original contact rule counts on first DM or accepted friendship; experimental reservation design counts on outbound initiation. Do not silently replace approved product semantics. Record the tradeoff and request a decision only when genuinely blocking safe implementation.
