# ZAZIMO — development status (2026-12-16)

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

## Chat photos on the integration branch (2026-12-21)

The private chat still uses the existing JPEG RPC. The composer resizes high-detail inputs to fit its limit and preserves the caption if preparation fails. A private photo opens on demand. A new message or receipt in the same conversation keeps the pending read or open image. Switching conversations, hiding the page or removing the message retires it. The offline chat workflow runs the composer and viewer against simulated responses in Chromium.

Activity chat uses the separate event attachment gateway. Its tests run against disposable infrastructure. Keep its deployment checks in [the gateway notes](../supabase/drafts/event-attachment-upload/README.md) separate from the private chat checks.

### Saving a chat photo

The integration build offers **Download photo** once the preview opens. The browser saves the copy held in chat, which may have been resized or compressed before sending. Private messages use JPEG. Activity messages use JPEG, PNG or WebP when the [activity chat service](../supabase/chat-photos/README.md) is enabled.

Each click reads the same message again under the current session, bypasses the browser cache and compares the bytes with the preview. A denied, missing or different response clears the preview and requires a fresh read. A timeout allows retry. A saved copy stays on the device even if the message is deleted.

Automated Chromium checks use simulated accounts and responses at 390 and 1280 pixels. They cover downloaded contents, access changes, retries and the staging build with separate upload and read origins. The production database had private photo support but no activity chat photo table at the 2026-12-21 schema check. The activity service remains disabled in the default build.

### Loss of activity chat access

The integration build clears the visible history, pinned announcement and cached images after a 401 or 403 on a timeline read or a message send. It cancels pending photo transfers and ignores late replies. Checking a coordinator grant after attendance removal also interrupts the upload. While the chat remains open, the author can keep editing the unsent draft and retry explicitly. A confirmed loss of all roles closes the chat.

Automated tests simulate a slow session refresh, a pending download, delayed messages and a coordinator check. The local PostgreSQL test withdraws the final role between submission and insert. It checks that the original message and photo are the only records left. The hosted upload service still requires separate verification.

### Final pre-beta acceptance, deferred

- [ ] Use two dedicated accounts on a phone and desktop. Exchange a detailed private photo with a caption in both directions. Check the preview after a failed attempt and retry.
- [ ] During a slow read, send another message and have the recipient read it. Check that the original photo finishes once. Switch contacts, background the app and delete the message for both participants in separate runs. Verify that late responses cannot display the previous photo.
- [ ] In an isolated environment with the activity gateway enabled, verify captions at the 500-character limit, retry after a lost response, removal and loss of access. Check that each accepted photo appears only once.
- [ ] From each account, save a received and a sent photo in both chats on Android and desktop. Compare the file to the copy stored in the chat. Repeat while deleting the message or withdrawing access during a slow download. Verify that no new file is offered after denial and that a copy already saved remains on the device.
- [ ] Remove attendance during a slow photo upload while the sender is still a coordinator. Confirm that the draft survives, the app does not resend it automatically and one explicit retry produces at most one message. Repeat after withdrawing all roles and check that shared content disappears.

## Activity chat photo staging · 22 December 2026

[Commit 9ea3536](https://github.com/Zazimo/Zazimo/commit/9ea35362fdc1e159df1495f57d9c71a9e9ed9a94) passed [all four isolated jobs](https://github.com/Zazimo/Zazimo/actions/runs/51069299984). Both packaged hosts served their expected web builds on loopback HTTPS and required a login. The packaged decoders processed JPEG, PNG and WebP with simulated Auth and REST. A separate disposable Supabase stack checked access before and after installation, key provisioning and pause. The organizer retained the same photos after pause and a former participant remained unable to read them.

The production preflight returned all 27 flags true before installation. This was a read-only check. The live photo table, service and browser configuration were left unchanged.

Follow the [staging instructions](../supabase/chat-photos/README.md#package-a-complete-staging-host) using a separate project, signing key and HTTPS host. The new `check-staging-host.mjs` command checks the exact public build, the Auth settings endpoint and unauthenticated upload rejection. Its automated tests run offline. Hosted acceptance remains open and includes the two-account Android and desktop tests above. Keep the production writer disabled until verified.

### Dedicated Supabase staging database

The separate EU test project now contains the limited activity chat schema and the paused photo migration. The 27 preflight flags passed before installation. Both postflight schema checks passed and no signing key is installed. On 22 December 2026 the transaction-only test passed with simulated database identities for the organizer, participant, nonparticipant and an uninvited account. It covered message and image visibility, retry, blocking, suspension, coordinator access, removal, retraction and paused uploads. A separate read confirmed zero users, profiles, events, messages, images, retractions and signing keys after rollback.

The third staging migration (`staging-chat.sql`) added pins, announcement acknowledgements and mute preferences. It fixes a missing table required by the timeline on opening the dialog. The rollback test passed, including visibility after the last role is removed. All 14 tables have RLS enabled. The four private tables deliberately have no client policies. An independent postflight check confirmed that the reader and writer schemas passed and that no signing key was installed.

Do not reapply these three migrations. The separate hosted staging project keeps enrollment and withdrawal under administrator control. A combined SQL trial for self-withdrawal was declined. A read-only check confirmed that the client role has no DELETE grant on attendance. The additional policy in `tests/integration/chat-photo-https.leave-ci.sql` is exclusively for disposable databases.

### Activity chat with two signed-in accounts · 22 December 2026

The [first UI run](https://github.com/Zazimo/Zazimo/actions/runs/51073539611) verified administrator removal. The [extended run](https://github.com/Zazimo/Zazimo/actions/runs/51074657089) passed all five jobs, including PostgreSQL 16 and 17. On a disposable HTTPS listener the organizer and a participant signed in through the invitation and login form, exchanged two distinct images and compared both downloads byte for byte with their previews and fresh authenticated reads. The test also verified pinning, acknowledgement and mute persistence, retraction, self-withdrawal, denial from a stale preview and automatic cleanup of the pin and acknowledgement. These runs used Chromium desktop and touch emulation with local Supabase.

The next hosted step is to connect a dedicated HTTPS host, provision its own signing material and run the [hosted two-account check](../supabase/chat-photos/README.md#optional-exchange-on-a-dedicated-https-test-host) with synthetic data. Only its offline safeguards have run so far. Hosted administrator removal and physical Android and desktop acceptance remain open. No production photo deployment has been made.

### Activity chat language checks · 22 December 2026

[The integration build](https://github.com/Zazimo/Zazimo/commit/bb10c75b78ce1131278f5cb00a2d718480990275) now localizes chat actions, photo controls, pinned announcements, reporting, confirmations and errors in German, Slovak, Czech, English, Polish, Hungarian, French and Spanish. The message field's accessible name changes when it becomes a photo caption. A local check found all 50 shared labels in the eight languages and verified the English fallback. The [Chromium checks](https://github.com/Zazimo/Zazimo/actions/runs/51075607794) cover the visible, enabled refresh and mute buttons at 390 pixels in each language. The two-account flow uses Slovak and passed both retraction and self-withdrawal after the translation changes.

## Photo limits and profile visibility · 22 December 2026

The owner confirmed that every profile must be discoverable by signed-in ZAZIMO members. Signed-out visitors do not have access. Preserve both directions of blocking. A member can hide the display name, city, biography, interests and current picture independently. A hidden name becomes a neutral alias. Hidden values remain editable by the owner and are excluded from the shared profiles table used by directory searches, recommendations and chats. New registrations without a chosen name no longer derive a public name from email. Existing rows are not rewritten.

Each sender can retain 20 photos in each individual private conversation and 20 in each activity chat. A different sender or conversation has its own allowance. Removing a sent photo frees a slot. The separate activity gallery is unchanged. The profile allowance of 50 includes the current photo and prior uploads. Only the account owner can manage the library. Replacing the current photo does not silently delete the old one.

[The browser and database checks](https://github.com/Zazimo/Zazimo/actions/runs/51082634972) covered narrow screens, retained captions, stale search cards and login changes. The [updated editor](https://github.com/Zazimo/Zazimo/commit/f9bc6378d729651eb6a7eac47d2d19309b86c9f2) checks the revision for both photo selection and profile edits. It also clears the open interest picker when the account changes.

A later [Storage test](https://github.com/Zazimo/Zazimo/actions/runs/51083521077) caught an intermittent last-slot failure despite both PostgreSQL tests passing. The [reservation change](https://github.com/Zazimo/Zazimo/commit/70706464b971c6132f994ac6e939d601b45f5257) authorizes only a server-selected pending name. An overlapping request receives that same name. The editor uses a fresh name after deletion, and client overwrites are denied. The [updated PostgreSQL 16 and 17 tests](https://github.com/Zazimo/Zazimo/actions/runs/51084657630) passed the reservation, stale path and concurrent write checks. The new editor and Storage rules must roll out together. An older client cannot upload to this bucket after these policies are active.

The [final two-account check](https://github.com/Zazimo/Zazimo/actions/runs/51085275764/job/157740710314) used [the updated policy](https://github.com/Zazimo/Zazimo/commit/e2a3bdf0296708363d08503f73cbe5b1a14fcdc2). Two simultaneous uploads of different files into the last profile slot returned HTTP 200 and 400. The stored bytes matched the successful request. The test confirmed a 50-photo library, denial of a 51st file and a new path after removal. It checked anonymous reads, signing, protected files, stale edits and fresh requests before and after hiding a photo. All 13 profile browser tests and 8 touch and caption tests passed. The two accounts, storage and test images were disposable.

The dedicated EU chat project received the activity branch of `conversation-limit.sql`. Read-only postflight checks confirmed both quota triggers and a paused writer. The hosted transaction-only scenario was declined on this run. The project still had no accounts, messages, photos or signing key. Direct messages, profile migrations and the new UI are on the development branch only. The avatars bucket was public at this stage. See the later private storage update below.

### Profile changes in open chats and on shared devices

[Commit 6b23b50](https://github.com/Zazimo/Zazimo/commit/6b23b5010a8f59fcfffdfd3eb4dd7d02b4b2d8c7) checks the visible names and photos of chat authors when opening a conversation, on a manual refresh and about once a minute during successful polling. Messages, the pinned announcement and the private recipient label use the latest result. A failed lookup falls back to a generic label. Updating an author does not discard an open photo or draft. Previously delivered information cannot be recalled. Existing signed links can remain usable for up to five minutes.

Switching accounts clears the visitor list, sharing preference and transfer history. Late replies cannot restore the first account's visits or undo a newer opt-out, including a return to the same account. The [browser checks](https://github.com/Zazimo/Zazimo/actions/runs/51089156341/job/157754295969) also covered an unchanged private thread and an activity announcement after a name change.

All 17 profile browser cases passed. In the [disposable two-account run](https://github.com/Zazimo/Zazimo/actions/runs/51089156341), a filter returning IDs alone could match each field only while visible. One directed block prevented both people from finding the other in the profiles table or signing the other's current photo. Each retained access to their own file. Both could read and sign again after the block was removed. These checks cover PostgREST table filters. The advanced search RPC still needs a full-system check before release. The live bucket setting is unchanged.

### Private avatar storage (2026-12-22)

The production avatars bucket was switched to private in the Storage dashboard. A database read confirmed the setting, zero objects, the 2 MiB limit, JPEG/PNG/WebP restrictions and authenticated access to visible profile photos. Blocked accounts remain excluded. The [web reader](https://github.com/Zazimo/Zazimo/commit/173e9d8e5bed01d5fa00c97b5e510872efeec48f) and [integration reader](https://github.com/Zazimo/Zazimo/commit/3d5261f3bd8083fa30343712ae2f21bdc0fdc67c) use the signed-in member's session for downloads. They revoke local image URLs after decoding and clear pending requests and images on account change. Run `node --test tests/avatar-reads.cjs` for the reader checks. The extra database policy in `avatar-session-reads.sql` is separate from the profile editor and the album limit. Production migration `20261222151439` installed the restrictive `avatars_session_access` policy after [Pages deployment](https://github.com/Zazimo/Zazimo/actions/runs/51091962082) succeeded. Do not apply it twice.

The [disposable two-account checks](https://github.com/Zazimo/Zazimo/actions/runs/51092304859/job/157765249461) verified direct downloads of current photos, denial of visitor requests and single and batch signing, blocking in both directions, owner access, and restoration after unblocking. All 17 profile browser cases passed. The production database showed no anonymous read path and both avatar policies in the authenticated query plan. No production photo or test account was created. Verify a real upload during final member acceptance.

### Free and Premium photo allowances (2026-12-22)

[GitHub Pages](https://github.com/Zazimo/Zazimo/actions/runs/51096830129) deployed [the editor and private chat changes](https://github.com/Zazimo/Zazimo/commit/d41b331c5b58794b342b9163b48c37696556fb54). Production migration `20261222153523` then installed `profile-photo-limit.sql`, `profile-visibility.sql` and `conversation-limit.sql` together. The profile migrations have already run. The signed-in member directory respects blocks and field visibility. Only the owner can browse the profile library.

| Plan | Profile, including current photo | Per sender in each private chat |
| --- | ---: | ---: |
| Free | 10 | 5 |
| Active Premium | 50 | 20 |

A downgrade preserves all photos. New uploads resume once the stored count falls below the applicable limit. The web client bounds new static photos to 1,200 px and 500 KiB. Chat encoding, retries, downloads and additional conversations affect actual traffic. The direct message form checks IDs before sending the picture. An uncertain retry uses its previous message ID. The server verifies each insertion even when the preliminary read fails.

Production checks confirmed the private bucket, session policy, six authenticated owner APIs, two private tables with no direct member access, both chat guards and the 10/5 fallback. The entitlement table is read-only for members. No Premium entitlement, photo or user was created in production for this release. The security advisor returned its prior findings.

The [database and Storage checks](https://github.com/Zazimo/Zazimo/actions/runs/51096384491) covered PostgreSQL 16 and 17, two disposable accounts, both upload gateways, concurrent writes, deletion, expiry, visibility, blocking, filters and recommendations. The [web tests](https://github.com/Zazimo/Zazimo/actions/runs/51096834178) covered the editor and retained library. The [updated browser fixture](https://github.com/Zazimo/Zazimo/actions/runs/51096764747) distinguishes the quota lookup from a download and confirmed zero photo posts at five before a successful retry.

Activity photo uploads remain off. Only isolated staging received activity migration `20261222153140`. It has no entitlement source, so the verified fallback is five per sender per activity. The shared-schema Premium limit of 20 passed disposable database tests. Before enabling uploads, verify the activity service against the same authoritative member entitlements as private chat and repeat the two-account checks.

### Remaining release checks

- [ ] At final acceptance, check a new avatar with a signed-out browser and a public object URL. Both must fail. Keep the bucket private. See the [installation notes](../supabase/chat-photos/README.md#photo-limits-and-profile-visibility).
- [ ] With two test accounts, hide each field on one device and check the directory, search filters, profile, avatar, recommendations and chat on the other. Test blocking in both directions. Allow previously issued five-minute image links to expire.
- [ ] At final Android and desktop acceptance, repeat the last-slot checks, confirm discarded changes cannot reappear after logout and check old versus current photos before confirming removal.
