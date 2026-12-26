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

Hosted cover acceptance additionally requires `ZAZIMO_COVER_FIXTURES_EXCLUSIVE=true` and the existing exclusive A/B fixture UUIDs in `ZAZIMO_STAGING_A_ID` / `ZAZIMO_STAGING_B_ID`. The runner rejects elevated or mismatched legacy keys, checks both login identities and verifies each access token with Auth before creating a fixture event. No new accounts are created. To run cover acceptance independently of nearby discovery, dispatch with `event_covers=true` and `discovery=false`. Discovery defaults to true, with its own configured credentials and expected member ID. Do not dispatch either network test until the corresponding pre-existing fixtures and staging approval are available.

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


## Fixed-lifetime viewer read gateway (2026-12-16)

A caller-visible Storage SELECT policy also permits direct signed-URL creation.
The prior client requested 60 seconds, but that is not a server-enforced bound
for an ordinary eligible viewer calling Storage directly. Do not claim instant
block revocation or a universal 60-second lifetime based solely on client code.

This stacked draft restricts direct Storage SELECT for the cover bucket to its
organizer; non-owner viewers must use `event-cover-read`. The Edge handler
authenticates the caller, reads the current cover through caller RLS, signs the
exact validated path with service credentials for a fixed 60 seconds, and
rechecks the metadata through caller RLS before returning the URL. No
client-selected path or lifetime, no shared cache, no URL or credential logging.
The frontend coalesces only concurrent reads and rejects mismatched paths or
tokens; images become visible only after a successful load in the same account.

Owners retain direct access to their own bytes for retirement/deletion;
this does not prevent an organizer from sharing their own original image.
A URL already delivered to an eligible viewer can still be used until its
expiry (and a downloaded image cannot be recalled). The new server-mediated
viewer path narrows, but cannot eliminate, the in-flight block/replacement race.
The 60-second bound is for gateway-issued links. Hosted rate limits, response
latency, storage cache behavior and direct owner-sharing semantics remain
release gates.

Apply the reviewed stacked `event_cover_photos.sql`, `event_cover_upload_gateway.sql`
and `event_cover_read_gateway.sql` only to an isolated project, deploy both
functions `event-cover-upload` and `event-cover-read` with platform JWT checks
enabled and the same exact staging-origin allowlist, then enable the matching
frontend. No production deploy or migration. Do not mix the independent
retirement draft on PR #27 with the different lifecycle protocol on PR #29:
PRs #29–#31 are a stacked alternative from an older #27 snapshot; #29 is
currently unmergeable against the newer base. Reconcile and retest a single
canonical migration chain before any promotion, rather than applying both.

Tests: read handler unit cases, disposable PostgreSQL restrictive-policy
assertions, actual local Storage lifecycle including viewer direct signing
and download denial and signed-token expiry, Chromium/WebKit client routing
and stale/wrong-path rejection, opt-in hosted staging block/unblock in both
directions. The actual `user_blocks` staging assertions were also added to
the separate #27 branch (a185b86) and carried to #31 (2fe5e9d) before this
follow-up. The staging test refuses a pre-existing pair block, deletes only
its exact synthetic block, and never uses production. No independent hosted
staging project/branch was available at inventory check; hosted tests remain
unexecuted. GitHub CI is authoritative for the new head; do not infer passing
checks from the earlier stack.

## Cross-worker read budget (2026-12-16)

Verified prior read-gateway head `4dc5efd2c44ff2baa85717c8e228900cde32d02c`:
all nine GitHub PR workflows passed, including real disposable local Supabase
integration and browser smoke. The production inventory still has no cover
column or cover bucket; existing private attachments are unchanged.

This follow-up extends the read SQL draft with a service-only atomic quota
reservation keyed by verified account. A maximum of 120 attempts per anchored
60-second window is a proposed beta default, not a measured hosted throughput
limit. Missing and blocked activity attempts also consume a reservation.
The handler returns a sanitized 429 with conservative Retry-After: 60, and
fails closed on unavailable/malformed reservation responses. No client can
reserve for another account or read counters via the API. Counters contain no
activity IDs, IP addresses, image data, or links; account deletion cascades them.
Fixed windows can admit two adjacent bursts; the additional Auth call and
distributed/multi-account abuse still need hosted ingress rate/concurrency
limits. The gateway does not cap owner-issued direct Storage links.

Tests include boundary, expiry, user isolation, concurrent last-slot reservation,
RPC grants, actual local PostgREST denial and handler failure/identity checks.
The current client silently falls back to no image on 429; no automatic retry
storm. Tune budget and any explicit retry affordance from staging measurements.
All changes are draft-only, with no production migration or merge. Do not mix
the divergent lifecycle branches. This head has its own CI status.

## Consolidated release candidate (2026-12-16)

Draft PR #34 now targets main for a single aggregate review, rather than
requiring the mutually divergent intermediate branches to merge in sequence.
At retargeting the candidate included 34 changed files and was entirely ahead
of main `63d4deff406e1b6bacbced6546af1a4e67859655`, with no behind commits.
Do not merge #27's separate `event_cover_retirement.sql` into this protocol.
The independent protocol retires old paths immediately upon unlink; this
candidate instead serializes unlink/explicit retirement and permits re-link
by the same owner only before a successful retirement claim. Review this
difference for the desired UX and privacy contract before promotion; both
prevent publication of retired paths. The actual user-block staging assertions
from #27 are already carried into this candidate, as noted above.
Keep #28's group-photo policy and #33's favorites fix separate and reconcile
the current main before any promotion. No other PR is closed or merged.

CI on initial quota changes caught two issues: a malformed dollar-quoted SQL
function body (fixed in `0148c05`) and a missing synthetic auth row intentionally
deleted by the preceding upload test (fixed in `5aab4ad`). On corrected head
`5aab4ad`, gateway checks and disposable PostgreSQL tests, including competing
last-slot reservations, passed; local Supabase integration was still running
when inspected. Full candidate CI must be checked on the actual latest head,
not inferred from a green intermediate stack. Production inspection confirmed
that event UPDATE uses restrictive group guards and column privileges exclude
event ID, organizer and group identity; no change was required there. Hosted
staging, deployment-order rehearsal, rate and privacy gates remain open.


## End-to-end upload cancellation and migration contention (2026-12-16)

Full candidate head `396f472fb4ca7d9249abe2dd3c571958015e63fe` on PR #34
passed all ten PR workflows, including the browser suite, isolated PostgreSQL,
gateway checks and disposable local Supabase integration. Live catalog inspection
confirmed the new cover metadata/bucket are not deployed; existing private
attachments remain unchanged. The separate hosted staging environment remains
unavailable.

This follow-up propagates the caller's abort signal into authentication,
reservation and Storage requests with a shared 30-second request deadline and
the existing shorter 10-second body deadline. Explicit cancellation checks
before and after upstream requests and after image re-encoding prevent starting
later work on a known disconnected request. An in-flight Storage write may still
commit after a client disconnect; cleanup remains necessary. The timer is not a
preemptive CPU bound on synchronous JPEG decoding; real hosted Edge resource
limits and latency remain release gates. Quota reservations are not refunded.
New tests cover pre-abort, abort during Auth/reservation and encoding, total
upstream timeout and total timeout during body streaming.

All three draft migrations now use transaction-local 3-second lock and
30-second per-statement limits to fail atomically instead of indefinitely
waiting on busy tables. A disposable PostgreSQL test holds an exclusive lock
in a separate synthetic session, verifies timeout/rollback and then applies
each migration normally. This is not a bound on total migration runtime nor
proof that hosted staging has adequate lock availability. New head CI must
pass; no production migration, hosted deploy, real accounts or paid resources.

The existing favorites draft #33 and separate group photo draft #28 are
independent; do not merge parallel changes into this stack without checking
the latest main and reconciling overlapping files. Continue to hold release
until the independent hosted staging, mobile, privacy, cleanup and deployment
order gates above are verified.

## Mobile raster preflight follow-up (2026-12-16)

The previous client checked the pixel count only after createImageBitmap, and
its file picker assigned an uninspected blob to an image element. The follow-up
uses bounded header inspection before both browser decodes; accepts static
ordinary 8-bit sequential/progressive JPEG, PNG and WebP, capped at 5 MiB,
40 million pixels and 16384 pixels per side. Animated PNG/WebP and unusual JPEG
families are intentionally outside beta scope. The browser still verifies actual
decoded dimensions before canvas conversion, and the server still verifies and
re-encodes canonical JPEG independently. Header checks alone cannot certify
full file integrity, decode memory use or malicious browser decoder behavior.

The asynchronous picker invalidates pending checks on reset, selection change
and pagehide, revokes old blob URLs and clears file selection on pagehide;
non-Slovak/German preview status falls back to English. Tests cover synthetic
oversized/truncated/mislabelled and animated headers, progressive JPEG and a
static WebP header, no bitmap decode on bad headers, and Chromium/WebKit preview
and reset behavior. Actual supported-device memory, real WebP/HEIC compatibility
(HEIC remains unsupported), mobile camera photos and hosted staging remain
release gates. No production changes. Do not fast-forward the consolidated draft
until this follow-up's CI passes and its base is reconciled with current candidate.


## Hosted staging startup guard (2026-12-16)

Both draft Edge entrypoints now share a fail-closed configuration guard. Set
`EVENT_COVER_STAGING_PROJECT_REF` explicitly to the independently provisioned
staging project, ensure the platform `SUPABASE_URL` matches its exact hosted
origin, and configure explicit HTTPS browser origins in
`EVENT_COVER_ALLOWED_ORIGINS`. The known production project is denied even
if it is supplied as the staging ref. Missing/identical credentials and missing
or non-origin allowlist entries fail startup without logging keys. The guard
does not authenticate keys against a project, cannot protect deployments of
older code, and is not a substitute for deployment controls or database RLS.
The disposable local integration invokes the handlers directly and remains
independent of this hosted-entrypoint guard.

Base candidate bae0e37 passed the latest ten PR checks (including real local
Supabase, gateway and browser workflows). Twelve configuration cases passed
using Node 22 locally (valid synthetic staging plus eleven invalid
configurations); equivalent Deno tests are wired into the gateway workflow.
The new candidate's CI and independent hosted staging remain required.
Read-only live catalog check confirmed the cover bucket and metadata are
not deployed; no production writes, provisioning or credentials were used.


## Integrated candidate verification (2026-12-16)
PR #52 head `7789de304bf0e2aad5932dc6684868566a9d7dc6` passed all ten observed
pull-request workflow runs, including desktop/mobile browser smoke, disposable
local Supabase lifecycle, Deno gateway checks and PostgreSQL policy fixtures.
This verifies that head only; it is not evidence of hosted staging approval.
Production catalog inspection: no activity-cover bucket; existing community
photos and event attachments remain private. Production data unchanged.

Follow-up adds two-session upload quota boundary checks (burst and daily),
both quota ledgers' account-deletion isolation, and tighter hosted-stage
assertions for denied origins, expected denial statuses, private signed-response
caching and actual baseline JPEG dimensions/metadata. New CI must pass before
promotion; hosted tests remain unexecuted without dedicated staging.

First follow-up head `bca304f`: CI confirmed both new upload quota races passed, but the independent-account test incorrectly referenced the event intentionally deleted by the earlier orphan fixture. Corrected to create a fresh synthetic event; rerun required. No application or migration change.

## Private cover cache policy (2026-12-23)

The upload gateway explicitly requests `Cache-Control: private, no-store` on new
canonical objects rather than relying on Storage defaults or caller headers.
The disposable Storage integration inspects the object's persisted cache metadata
and the actual signed GET's advertised freshness against its token expiration.
This does not retroactively rewrite existing objects, withdraw downloaded bytes,
or guarantee hosted CDN/browser behavior. Verify both authenticated and signed
GET responses (including after a block and expiry) on the approved isolated
hosted project before enabling uploads. A signed response may use `Expires`
instead of object cache metadata; see [Supabase Storage signed URL cache semantics](https://github.com/supabase/storage/issues/1186)
and [private object cache guidance](https://supabase.com/kb/troubleshooting/storage-private-bucket-files-still-accessible-after-remove-access-or-logout).

The local and manual hosted cover acceptance now use the same signed-response
freshness check. Each obtains a viewer URL immediately before a block, confirms
that new viewer signing is denied, and reuses the exact prior URL after the
embedded expiry plus a small clock allowance while the block remains in place.
It must return a denial, not an outage or cached image. The test deliberately
does not claim immediate invalidation of already-issued URLs and does not use a
cache-busting query. The bounded wait adds up to 70 seconds once per run.


## Unambiguous PNG preflight · 2026-12-26

The shared client raster preflight previously accepted a second IHDR, missing IDAT or separated IDAT chunks and passed them to native decode. The cover candidate now checks unique critical header/data order, nonempty total IDAT data, legal IHDR fields and palette constraints before native decode, following [PNG §11.2](https://www.w3.org/TR/png/#11Critical-chunks). This affects shared client preview/compression only; it does not change file size limits, JPEG canonicalization, Storage policy, quota or server permissions. Header checks still do not validate CRCs, decompression or every PNG semantic. Tests cover malformed structures plus legitimate consecutive split IDAT and indexed palette layout. The isolated JS check reproduces the previous acceptance and verifies the new checks; native browser/CI and hosted acceptance remain separate gates. No production change.


## WebP reconstruction preflight · 2026-12-26

The shared client header preflight now checks the first RIFF image/extended chunk, zero RIFF padding, unique and ordered ICC/alpha reconstruction chunks, and prohibits separate alpha with a lossless frame, following [RFC 9649](https://www.rfc-editor.org/rfc/rfc9649.html). Reserved fields and unknown metadata remain uninterpreted; this does not validate compressed image data or replace server-side JPEG validation. The isolated JS regression reproduced nine malformed structures accepted by the baseline; the candidate rejected all nine and preserved five positive header structures. Native CI and hosted acceptance are separate gates. No production, quota or storage policy changes.


## JPEG single-frame structural preflight · 2026-12-26

The shared client preflight now walks marker boundaries through the first JPEG image, including additional progressive scans, byte stuffing and restart markers. It validates one supported frame, component and scan-header lengths and references, rejects a second frame, deferred-height and unsupported extension markers, and requires a scan and end marker. This follows the ordinary sequential/progressive Huffman structure in [ITU-T T.81](https://www.w3.org/Graphics/JPEG/itu-t81.pdf). Trailing bytes after the first image are not interpreted; entropy and actual decoding still belong to the native decoder and server canonical JPEG checks. The structural regression fixtures are not complete decodable JPEGs. No change to product limits, quotas, storage or production.
