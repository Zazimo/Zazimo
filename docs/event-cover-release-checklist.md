# Activity covers: staged release checklist

- [x] Initial draft PR passed seven GitHub workflow runs on its initial head.
- [x] Protect replacement/removal against stale metadata, confirm affected row, isolate photo identity updates, verify re-encoded JPEG output, add no-referrer attribute and include 11 isolated regression cases in CI.
- [x] Provide a manual, opt-in multi-account staging test. It checks real JPEG bytes, non-owner/guest access, unpublished photos, overwrites, stale deletion, cleanup and replacement. The shared-account workflow now serializes across refs.
- [ ] Run the staging migration and the opt-in workflow on a separately provisioned project. The project inventory at review time contained no separate staging project or development branch; no project or paid branch was created. Production was not changed.
- [ ] Verify image decode/format and dimension limits for direct API uploads, browser mobile upload flow, blocked-user behavior, and group privacy separately. Never broaden storage visibility to compensate for a failed test.
- [ ] Implement and test a privileged cleanup process via the Storage API, not direct deletion of storage.objects. Unpublished uploads and files left after event deletion can be identified by comparing object paths with published metadata. Do not delete based on a single snapshot or age alone: use a grace period, a second check immediately before deletion, and a concurrency strategy that prevents a newly published file from being removed. Dry-run with synthetic fixtures first, bound batches, log counts without paths or signed URLs, and do not expose credentials to clients.
- [ ] Signed URLs have a 60-second lifetime; previously issued links cannot be instantly revoked. Confirm expected privacy semantics and avoid storing or logging signed URLs.
- [ ] Do not merge or deploy before staging permissions, cleanup, and mobile/browser tests pass.

To run the new test: apply the reviewed draft to a dedicated staging project, configure the existing staging environment and its synthetic accounts, dispatch **Staging integration tests** with `event_covers` enabled. The existing production-project denylist and explicit staging guard remain in force. The test removes its own synthetic fixtures only. No runtime credentials are added to the repository.

## Race-safe cleanup follow-up (2026-12-15)
The draft now uses a durable private path state (linked / unlinked / retired) and
a single-path retirement RPC. Publication and retirement contend on the same
unique row; a retired path can never be published or uploaded again. Missing
objects cannot be published. Organizers retire only their own unlinked objects
before requesting deletion; a lost claim response leaves bytes private for
later cleanup. Event deletion cascades metadata and unlinks the path.

Service-only orphan discovery is bounded to 100 and uses a 24h grace period for
unretired uploads. The worker rechecks and claims each path in a separate
transaction before deleting through the Storage API. Tombstones are permanent
unless a new protocol safely prevents path reuse; monitor registry growth.
Successful DELETE HTTP responses count requests, not guaranteed removed bytes.
Failures remain eligible for a subsequent run. No direct storage.objects deletion,
scheduled deployment, real user-data changes or paid infrastructure.

A staging-only worker is provided at `scripts/event-cover-cleanup.mjs`; default
dry-run needs the existing staging URL/ref/opt-in and matching staging service
JWT (never the public key or production JWT). Apply mode additionally needs
`ZAZIMO_ALLOW_EVENT_COVER_CLEANUP=true` and `--apply`. It logs counts only,
rejects redirects and production, limits batches, and never prints credentials.
No job is scheduled. Run only on an isolated staging project after reviewing
the migration and approving synthetic fixture deletion.

Added SQL policy and two-session concurrency tests plus browser, client, worker
unit and staging integration assertions. CI is the source of truth for results.
Release remains blocked until real Storage API and direct-upload byte validation,
staging cleanup with actual synthetic bytes, and privacy semantics are verified.
