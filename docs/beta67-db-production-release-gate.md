# #67 database release readiness: four-candidate gate

This is a release checklist, NOT deployment authorization, an automatic migration, or a request to repeat the isolated suite. It excludes GPS (#77) and private event cover (#83). One integration owner under #59; freeze the exact release input set before scheduling production.

## Exact ordered inputs

The combined isolated check in #89 at 0b29b5c87843dfdb54284f6c3fffe63579786d1b passed with real Supabase Auth sessions and the four SQL bodies below, both within a pre-commit rollback and in the original separate transaction boundaries. The later combined candidate e104e702af955477d221c029e3c91810c70af669 contains the same blobs. Record the final integrated commit and compare actual Git blob IDs before launch.

| Order | Candidate | Exact tested Git blob |
|---|---|---|
| 1 | `supabase/release-candidates/20270101075100_event_waitlist.sql` | `faee1b5f4ab51454269705f0f2163b034ca97099` |
| 2 | `supabase/drafts/photo_like_quota_after_insert.sql` | `10d0ea1c26ef3d30d0b6f7ac5e7303e80444312f` |
| 3 | `supabase/release-candidates/20270101084000_unified_contact_on_accept.sql` (#76 at 926895f6df77af8a513b7bcfa1bb234c9f21ef0f) | `11b5e2a6870a140434294a6f6ae19c9e0b8e6266` |
| 4 | `supabase/release-candidates/20270101094000_member_education.sql` | `74a63fcbc280eaeaf2b8b141d307038b95e53652` |

The photo-like source still has a draft filename; for a final reviewed release manifest, assign a new ordered identifier (e.g. 20270101080000_photo_like_quota_after_insert.sql) without changing its bytes. The contact source must be reconciled into the canonical versioned release manifest by the integration owner; its #89 test-only pinned copy is not a production migration path. Confirm all version IDs are unused and order remains exact. Do not copy into automatic migrations, merge a broad web candidate, or enable unrelated features as part of this gate. A different body or ordering needs a new isolated compatibility check.

## Mandatory pre-release gates

- Record current migration history and confirm predecessor dependencies using read-only catalog assertions. Check that the waitlist and education target objects are absent (or fully and exactly installed; never replay). The photo-like trigger retains its reviewed original or exact revised binding, and the original contact guards are bound to their expected triggers. No superseded reservations. If partially applied, stop and reconcile history, don't overwrite.
- Check every exact candidate's owner, role, RLS, unique constraints, function/trigger/ACL and lock assumptions; read-only aggregate consistency checks only. Check education's existing search signature, body, extensions, profile types and entitlement/blocked-pair predicates. Ensure existing message timestamp and receipt-only ACL prerequisites stay intact. The four scripts' own preflights remain authoritative; a successful read-only scan does not guarantee lock availability at application time.
- Preserve pre-existing activity participants and usage ledgers; no historical refunds or reclassification. Verify the approved strict contact-cap behavior: when acceptance must defer, request stays pending, quota ownership is not reassigned, and retry UX is clear. All education data stays optional and private unless explicit discovery consent.
- Confirm a current secure recoverable backup, appropriate retention and a restoration procedure tested outside production. On Free, do not assume automated backups or PITR. Follow [Supabase backup guidance](https://supabase.com/docs/guides/platform/backups); a schema-only dump is not a data backup. Record restoration coverage for data, roles, Auth and Storage metadata/policies, migration history and Storage objects separately; never place backup data, credentials, or personal records in GitHub or chat. No paid backup/PITR upgrade without separate authorization. If no approved backup destination and restore proof, stop.
- Complete separately authorized hosted/practical acceptance at final beta stage, with synthetic fixtures only. Do not use production for acceptance. Confirm all checks on exact candidate, including the actual web entry point, compatibility with existing frontend and actual server contracts, and user-facing rollback/disable controls.
- Get explicit owner authorization for the **four named production DB changes**, exact final web commit/release scope, maintenance window, and backup handling. General instruction to develop or deploy already-tested web code does not authorize applying a hosted DB migration.

## Controlled release and post-release gate

One operator, one recorded release checkpoint. Keep the currently verified web serving until database verification and exact web acceptance pass. If old clients cannot coexist or registered interest/queue writes could be lost, use a planned safe maintenance window, not a live experiment. Confirm rollback web revision and guard deployment against a stale main head. Apply only the reviewed candidates in the recorded order, each with its original transaction boundary, its built-in preflight and lock/statement limits. A failed guard, lock conflict or prefix-only install means stop; never skip preflight or replay the entire stack. Record every applied version and result without private data.

After each committed step, verify only documented catalog/aggregate invariants (including new functions, trigger bindings, expected ownership/ACLs, no unexpected rows, retained attendance/ledger counts where a consistent maintenance window allows). After all four, verify prior receipt/ACL and old search boundaries, expected private visibility and no new automatic consent, and readiness of exact tested web version. Before opening traffic, confirm synthetic acceptance in the authorized non-production environment. After deployment verify actual served resource and ordinary health/error indicators without exposing any user data. Do not mark the beta live just because a branch or database job is green.

## Roll-forward/recovery

If failure occurs before a migration commits, its transaction must abort. If any prior migration has committed, preserve its new tables/rows and audit history. Disable only the affected **reviewed client entry point** if available; otherwise keep the previous verified compatible website or activate previously reviewed maintenance controls. Revert web through a reviewed forward revert/guarded release, never reset shared history. Check old web behavior with upgraded DB, especially waitlist promotion, before reopening traffic. Never simply drop queue/ledger/education objects, delete participants, change historical quotas, or restore a stale backup over live activity. DB reversal requires separately reviewed data-preserving forward fix, verification, and explicit authorization; restoration is last resort with a documented data-loss boundary and owner approval.

This checklist does not certify backup, hosted runtime, migration, production deployment, or a final beta. No production/staging changes are made by this documentation.
