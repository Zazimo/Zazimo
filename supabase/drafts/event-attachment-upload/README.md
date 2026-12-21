# Original attachment photo validation

The candidate runs only on a disposable loopback Supabase stack. The live gallery still uses direct uploads. The gallery build flag stays off by default. No production policy or deployment is included.

## Local HTTP path

`createPhotoGateway({supabaseUrl, apiKey, gate})` creates a Fetch handler for Deno. Instantiate it once per server. It accepts a raw `POST /event-photos/<event UUID>/<safe filename>` with a user bearer token and the matching JPEG, PNG or WebP content type. The filename follows the gallery's ASCII convention and 100-character limit. The server verifies the token with Auth, checks the organizer or participant through PostgREST, decodes the original and sends only the verified Blob to Storage. It generates the user directory from Auth and prefixes the filename with a fresh UUID. The gateway has no administrator credentials.

A 201 response includes the confirmed private object path. On `upload_unknown`, refresh the gallery before any manual retry. A lost response or disconnect after dispatch can still leave a committed object. No automatic retry or fallback to a direct photo POST is allowed. The local candidate accepts one in-flight request per handler. Its experimental limits are 25 MiB encoded, 8,000,000 pixels in total including animation frames, 8,192 pixels per side, 64 frames, 1,024 chunks, 15 seconds for decoding and 60 seconds overall. These limits can reject common full-resolution phone images.

## Two-stage Storage test

Run `bash tests/integration/run-event-attachment-local.sh` with Docker, the pinned Supabase CLI, psql, Python 3, Deno, Node 22 and Playwright with Chromium as pinned in the workflow. This launches and removes its own temporary stack. It checks the baseline canonical policy, then installs `photo-gate.sql` as an additional restrictive policy. The HTTP test uses two temporary Auth accounts, a local Deno listener, PostgREST and the private Storage API. Only the fixture runner gets the local service credential.

The browser test turns on `eventPhotoGatewayEnabled` in an in-memory copy of the app pointed at loopback. It uses a temporary participant session and blocks external requests. Gallery listing is simulated. The actual photo POST, decoding, Storage write and organizer's read-back run against the disposable stack. The intentionally wrong receipt is a synthetic response. An invalid upload or missing receipt must keep the selection and must never fall back to direct Storage.

The runner creates a new 256-bit random value per stack. Only its digest is stored in the policy. Only the internal Storage POST receives the value in `x-zazimo-photo-gate`. The client cannot supply or override it through the handler. The existing user token and canonical rules still govern membership, operation, MIME, namespace and immutability. GPX, XML, PDF and MP4 retain the original direct path. Non-photo file contents are outside this decoder's scope.

This local proof is a reusable bearer secret for the lifetime of the test stack. A leak could allow unvalidated uploads by members. Keep it out of clients, response bodies, request logs and diagnostics. Do not copy this configuration to a hosted project. Review service authentication, redaction, rotation and the hosted Storage header context in isolation before rollout. Storage checks membership when authorizing a POST. This test removes membership after decode but before that check and does not guarantee atomic revocation during a later in-flight commit.

## Unit tests

Run the suite from the repository root with Deno 2.7 or later. The local worker needs read access to this directory. The test uses synthetic images and needs no Supabase credentials.

```sh
deno test --allow-read=supabase/drafts/event-attachment-upload supabase/drafts/event-attachment-upload/photo-preflight_test.mjs supabase/drafts/event-attachment-upload/photo-gateway_test.mjs
```

## Validation contract

Call `validateAttachmentPhoto(bytes, mime, options)` from `photo-validation.mjs` with private, request-owned bytes. The validator copies only the supplied view and transfers the copy to one worker. On success it returns MIME type, width, height, frame count and animation status. It never issues upload rights.

Use `prepareAttachmentPhoto(bytes, mime, options)` when the validated original will be written. It returns a frozen pair of `metadata` and an immutable `body` Blob made from the same private byte range passed to the worker. Use that Blob for the authorized write even if the caller's buffer is reused. Budget for an extra copy of the encoded file. The disposable Storage test checks byte identity for progressive JPEG, APNG and animated WebP and removes membership between validation and a delayed upload.

Supply trusted positive integer limits for `maxSide`, `maxPixels`, `maxTotalPixels`, `maxChunks` and `maxFrames` inside `options.limits`. Also pass a JPEG `memoryMiB` or PNG `maxInflatedBytes` budget as appropriate. The individual validators enforce experimental ceilings. Set `options.deadline` using the caller's monotonic `performance.now()` with at most 30 seconds remaining. Pass the request's `AbortSignal` in `options.signal`. A busy isolate rejects concurrent work with `photo_decoder_busy`. A missing decoder, abort, timeout or other error must stop publication.

The worker uses the existing JPEG decoder and PNG/APNG scanline validator. For WebP it rebuilds a temporary still container for every frame, including transparent VP8 tiles, and checks the decoded bitmap dimensions before closing the bitmap. This avoids relying on the first frame and keeps EXIF orientation out of the dimension check. Original metadata remains in the retained file.

## Before enabling uploads

- Verify module loading, worker and [WebP bitmap support](https://docs.deno.com/runtime/reference/web_platform_apis/#createimagebitmap) in the intended isolated runtime. A Deno CLI pass does not establish hosted Edge compatibility.
- Enforce native memory, CPU and aggregate concurrency limits outside the worker. Termination and deadline checks reject late results but cannot guarantee immediate interruption of native code.
- Verify the client switch, coordinated policy cutover, expiry of old signed uploads and a safe rollback in staging. Keep the bucket private. Test cancellation, cleanup, revocation during transfer and retries there. Review rate limits for slow or unauthenticated callers before public access.
- Review location metadata, original downloads and retention before release. Pixel decoding does not sanitize EXIF or scan for malware.
