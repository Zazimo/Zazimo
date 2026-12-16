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
