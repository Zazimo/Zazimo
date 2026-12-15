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

## Validated upload gateway follow-up (2026-12-15)
The stacked draft introduces a server-only upload endpoint; direct owner Storage
INSERT/UPDATE is blocked for the dedicated cover bucket by restrictive RLS.
Supabase Auth verifies the caller, a service-only RPC checks current non-group
ownership and atomically limits expensive attempts (5 per 15 min, 20 per 24h),
and the server generates immutable paths. Input is bounded to 2 MiB and baseline
JPEG at most 1024 px per side. The browser continues to accept JPG/PNG/WebP source
files up to 5 MB and converts them to that smaller format. Actual strict decoding
and fresh encoding use pinned `jpeg-js@0.4.4`, never forwarding EXIF/comments.
No user data or credentials are logged. CORS is restricted to configured exact
HTTPS origins; browser requests are still fully authenticated server-side.

Source is under `supabase/drafts/event-cover-upload/`, not deployed. For isolated
staging, review dependency advisories, deploy as `event-cover-upload` with
platform JWT verification enabled, set `EVENT_COVER_ALLOWED_ORIGINS` to the exact
staging frontend origin, and apply both cover SQL drafts in order. Never use
production credentials or disable JWT verification to pass staging tests.
Enable the matching frontend only after the gateway and restrictive policies
are ready. Run the synthetic integration workflow against the isolated project;
the shared synthetic account must not exceed the new quota between test runs.

Release gates: real mobile canvas baseline output (including Safari), actual
hosted Edge latency/CPU/memory and repeated-upload load, dependency security
review, quota boundaries and simultaneous reservations, direct Storage bypass,
canonical byte inspection, orphan cleanup and real blocked-account checks.
The hosted Edge CPU limit is 2s per worker according to the current
[Supabase limits](https://supabase.com/docs/guides/functions/limits); local
benchmarks do not guarantee this budget. Codec option reference:
[jpeg-js 0.4.4](https://app.unpkg.com/jpeg-js%400.4.4/files/README.md).
The chosen tighter dimension/byte bounds are a beta tradeoff; do not broaden them
without profiling. No paid processing service, production deployment, or live
data changes.

## Upload stream resource bounds (2026-12-15)
A follow-up draft caps the total request-body read at 10 seconds, returns a
controlled 408 for a stalled body, cancels aborted/oversized/mismatched streams,
and avoids accumulating a deadline listener per chunk. Cancellation itself
is not awaited. Quota attempts remain consumed even when a client disconnects.
No bytes are written to Storage unless the body is complete and canonicalized.
Added tests for slow, aborted, failed, fragmented and non-settling cancellation
streams. Hosted ingress/worker limits and concurrent abuse still require
measurement; the per-request deadline is not a global concurrency limit.

Baseline gateway PR #30 head `8ca4b931`: all nine GitHub PR workflows,
including disposable local Supabase Auth/PostgREST/Storage lifecycle integration,
reported success at inspection. This does not constitute a hosted Edge or
production release. Production still has no cover table/bucket; no data or
paid infrastructure changed. The new follow-up has its own CI result.
