# Gallery upload and privacy candidate

The candidate runs only on a disposable loopback Supabase stack. The live gallery still uses direct uploads. The gallery build flag stays off by default. No production policy or deployment is included.

## Browser processing

With the isolated build flag on, the gallery and the attachment picker prepare still JPEG, PNG and WebP files on the device. They apply the source orientation, preserve aspect ratio and transparency, and encode WebP at quality 0.85 with a maximum long edge of 2,048 pixels. Small photos are never enlarged. Browsers returning PNG instead of WebP use a fresh JPEG for JPEG input and PNG for images that might have transparency. No unsuccessful conversion sends the raw still image. The source file stays on the device. Downloads and ZIPs contain the saved gallery copy.

The browser checks the compressed file size (25 MiB), source dimensions (52 million pixels, at most 12,288 per side), and structure before decoding. A source below these limits can still exceed available device memory. Animated PNG and WebP retain their encoded frames within the server budget instead of being flattened into a still. Both client and server remove EXIF, XMP, text, thumbnails and other ancillary metadata. Color profiles are discarded, which can affect color rendering. The server independently checks the input, strips metadata again and decodes the exact sanitized data that it sends to Storage. No changes are made to previously stored files. Filenames, visible landmarks and text in the pixels may still identify a location.

## Local HTTP path

`createPhotoGateway({supabaseUrl, apiKey, gate})` creates a Fetch handler for Deno. Instantiate it once per server. It accepts a raw `POST /event-photos/<event UUID>/<safe filename>` with a user bearer token and the matching JPEG, PNG or WebP content type. The filename follows the gallery's ASCII convention and 100-character limit. The server verifies the token with Auth, checks the organizer or participant through PostgREST, decodes the original and sends only the verified Blob to Storage. It generates the user directory from Auth and prefixes the filename with a fresh UUID. The gateway has no administrator credentials.

A 201 response includes the confirmed private object path. On `upload_unknown`, refresh the gallery before any manual retry. A lost response or disconnect after dispatch can still leave a committed object. No automatic retry or fallback to a direct photo POST is allowed. The local candidate accepts one in-flight request per handler. Its experimental limits are 25 MiB encoded, 8,000,000 pixels in total including animation frames, 8,192 pixels per side, 64 frames, 1,024 chunks, 15 seconds for decoding and 60 seconds overall. The server also rejects a still with either side above 2,048 pixels. Large source images are resized in the browser first.

## Two-stage Storage test

Run `bash tests/integration/run-event-attachment-local.sh` with Docker, the pinned Supabase CLI, psql, Python 3, Deno, Node 22 and Playwright with Chromium as pinned in the workflow. This launches and removes its own temporary stack. It checks the baseline canonical policy, then installs `photo-gate.sql` as an additional restrictive policy. The HTTP test uses two temporary Auth accounts, a local Deno listener, PostgREST and the private Storage API. Only the fixture runner gets the local service credential.

The browser test turns on `eventPhotoGatewayEnabled` in an in-memory copy of the app pointed at loopback. It uses a temporary participant session and blocks external requests. Gallery listing is simulated. The actual photo POST, decoding, Storage write and organizer's read-back run against the disposable stack. The intentionally wrong receipt is a synthetic response. An invalid upload or missing receipt must keep the selection and must never fall back to direct Storage.

The runner creates a new 256-bit random value per stack. Only its digest is stored in the policy. Only the internal Storage POST receives the value in `x-zazimo-photo-gate`. The client cannot supply or override it through the handler. The existing user token and canonical rules still govern membership, operation, MIME, namespace and immutability. GPX, XML, PDF and MP4 retain the original direct path. Non-photo file contents are outside this decoder's scope.

This local proof is a reusable bearer secret for the lifetime of the test stack. A leak could allow unvalidated uploads by members. Keep it out of clients, response bodies, request logs and diagnostics. Do not copy this configuration to a hosted project. Review service authentication, redaction, rotation and the hosted Storage header context in isolation before rollout. Storage checks membership when authorizing a POST. This test removes membership after decode but before that check and does not guarantee atomic revocation during a later in-flight commit.

## Unit tests

Run the suite from the repository root with Deno 2.7 or later. The local worker needs read access to this directory. The test uses synthetic images and needs no Supabase credentials.

```sh
deno test --allow-read=supabase/drafts/event-attachment-upload supabase/drafts/event-attachment-upload/photo-preflight_test.mjs supabase/drafts/event-attachment-upload/photo-gateway_test.mjs supabase/drafts/event-attachment-upload/photo-privacy_test.mjs
```

The standalone browser checks use `node tests/integration/event-photo-compression.browser.cjs` and `node --test tests/integration/event-chat-recovery.browser.cjs` after installing Playwright and Chromium. They run with synthetic images and responses at loopback or intercepted test origins.

## Validation contract

The gallery calls `prepareGalleryUpload`. Only its worker-returned, sanitized Blob is eligible for the authenticated POST. The separate original helpers below support baseline validation tests and do not implement gallery privacy.

Call `validateAttachmentPhoto(bytes, mime, options)` from `photo-validation.mjs` with private, request-owned bytes. The validator copies only the supplied view and transfers the copy to one worker. On success it returns MIME type, width, height, frame count and animation status. It never issues upload rights.

Use `prepareAttachmentPhoto(bytes, mime, options)` when the validated original will be written. It returns a frozen pair of `metadata` and an immutable `body` Blob made from the same private byte range passed to the worker. Use that Blob for the authorized write even if the caller's buffer is reused. Budget for an extra copy of the encoded file. The disposable Storage test checks byte identity for progressive JPEG, APNG and animated WebP and removes membership between validation and a delayed upload.

Supply trusted positive integer limits for `maxSide`, `maxPixels`, `maxTotalPixels`, `maxChunks` and `maxFrames` inside `options.limits`. Also pass a JPEG `memoryMiB` or PNG `maxInflatedBytes` budget as appropriate. The individual validators enforce experimental ceilings. Set `options.deadline` using the caller's monotonic `performance.now()` with at most 30 seconds remaining. Pass the request's `AbortSignal` in `options.signal`. A busy isolate rejects concurrent work with `photo_decoder_busy`. A missing decoder, abort, timeout or other error must stop publication.

The worker uses the existing JPEG decoder and PNG/APNG scanline validator. For WebP it rebuilds a temporary still container for every frame, including transparent VP8 tiles, and checks the decoded bitmap dimensions before closing the bitmap. This avoids relying on the first frame and keeps EXIF orientation out of the dimension check. Original metadata remains in the retained file.

## Before enabling uploads

- Verify module loading, worker and [WebP bitmap support](https://docs.deno.com/runtime/reference/web_platform_apis/#createimagebitmap) in the intended isolated runtime. A Deno CLI pass does not establish hosted Edge compatibility.
- Enforce native memory, CPU and aggregate concurrency limits outside the worker. Termination and deadline checks reject late results but cannot guarantee immediate interruption of native code.
- Verify the client switch, coordinated policy cutover, expiry of old signed uploads and a safe rollback in staging. Keep the bucket private. Test cancellation, cleanup, revocation during transfer and retries there. Review rate limits for slow or unauthenticated callers before public access.
- Test real devices, including high-resolution camera input and fallback codecs, and review filename privacy, older uploads, download labels and retention before release. This is not a malware scanner.

## Activity chat in the isolated build

The private chat and the activity gallery keep their existing storage models. The new activity chat composer sends one processed image with an optional 500-character caption through `POST /event-chat-photos/<event UUID>/photo.<ext>`. Photos for the conversation do not enter the gallery. The composer, gateway and database each limit captions to 500 Unicode code points after trimming. The client keeps a local preview until confirmation. The user can discard a photo without losing the text. An unchanged retry within the open draft uses the same random request ID. The server and client cap a processed chat image at 1.5 MiB. The user token, server proof and verified image go to a single invoker-rights RPC for the message and photo. A failure rolls back both rows. Replaying a request after its message was deleted is outside this deduplication guarantee.

Still images above the chat limit after their first encode get at most two further reductions in pixel dimensions. Each attempt scales from the available canvas and preserves the aspect ratio. The client rejects an oversized animation without discarding frames. The gallery keeps its own size limit.

A confirmed upload immediately frees the composer. The chat refresh has a shared 15-second deadline for messages, pins, roles and the pinned body. Unchanged visible images can finish their own reads across refreshes. Missing image references are retired before loading pins. On refresh failure, the client drops rendered photo bytes and can fetch them again after the next successful refresh.

The separate photo row is linked to its parent message with cascading deletion. RLS requires visibility of the parent. Polls fetch only the relationship ID. Visible photos load on demand and a refresh discards inaccessible images. Closing the chat, hiding the page or switching accounts clears rendered images and the bounded in-memory cache. Downloaded copies elsewhere cannot be revoked.

### Access checks in the disposable stack

The isolated Supabase test creates two Auth users and models the event visibility, coordinator, participant, blocking, suspension and message rate rules inspected on 2026-12-21. The service role sets up grants and synthetic message timestamps and checks stored row counts. Chat reads, sends, retries and deletes use the users' own sessions.

- A coordinator may post to the activity chat without a participant row. This does not grant gallery access.
- The gateway checks membership before decoding. The database checks again after the request lock, including for a replay of an existing photo. Tests remove access between these two checks.
- Blocking the organizer hides the event. Blocking another sender removes that author's images, captions and pins. The browser discards old image URLs and ignores late replies. When attendance is withdrawn it checks for a separate coordinator grant.
- The combined limit allows 30 messages per sender in one minute. An exact retry returns the prior receipt without another insert. A recognized database rate rejection preserves the draft until a manual retry. An ambiguous transport error still reports unconfirmed delivery.

The schema and proof in this directory are disposable. Do not copy them to a hosted project. Before enabling uploads, verify the deployed policies, runtime and credential handling in an independent staging environment. Review request header redaction, retention, replay expiry and database capacity. Keep the final phone and desktop acceptance cases in the development checklist.
