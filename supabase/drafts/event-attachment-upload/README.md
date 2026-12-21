# Original attachment photo validation

This draft does not handle live uploads. The gallery and Storage policies are unchanged.

Run the suite from the repository root with Deno 2.7 or later. The local worker needs read access to this directory. The test uses synthetic images and needs no Supabase credentials.

```sh
deno test --allow-read=supabase/drafts/event-attachment-upload supabase/drafts/event-attachment-upload/photo-preflight_test.mjs
```

## Validation contract

Call `validateAttachmentPhoto(bytes, mime, options)` from `photo-validation.mjs` with private, request-owned bytes. The validator copies only the supplied view and transfers the copy to one worker. On success it returns MIME type, width, height, frame count and animation status. It never issues upload rights.

Use `prepareAttachmentPhoto(bytes, mime, options)` when the validated original will be written. It returns a frozen pair of `metadata` and an immutable `body` Blob made from the same private byte range passed to the worker. Use that Blob for the authorized write even if the caller's buffer is reused. Budget for an extra copy of the encoded file. The disposable Storage test checks byte identity for progressive JPEG, APNG and animated WebP and removes membership between validation and a delayed upload.

Supply trusted positive integer limits for `maxSide`, `maxPixels`, `maxTotalPixels`, `maxChunks` and `maxFrames` inside `options.limits`. Also pass a JPEG `memoryMiB` or PNG `maxInflatedBytes` budget as appropriate. The individual validators enforce experimental ceilings. Set `options.deadline` using the caller's monotonic `performance.now()` with at most 30 seconds remaining. Pass the request's `AbortSignal` in `options.signal`. A busy isolate rejects concurrent work with `photo_decoder_busy`. A missing decoder, abort, timeout or other error must stop publication.

The worker uses the existing JPEG decoder and PNG/APNG scanline validator. For WebP it rebuilds a temporary still container for every frame, including transparent VP8 tiles, and checks the decoded bitmap dimensions before closing the bitmap. This avoids relying on the first frame and keeps EXIF orientation out of the dimension check. Original metadata remains in the retained file.

## Before enabling uploads

- Verify module loading, worker and [WebP bitmap support](https://docs.deno.com/runtime/reference/web_platform_apis/#createimagebitmap) in the intended isolated runtime. A Deno CLI pass does not establish hosted Edge compatibility.
- Enforce native memory, CPU and aggregate concurrency limits outside the worker. Termination and deadline checks reject late results but cannot guarantee immediate interruption of native code.
- Authenticate each request, check membership again at publication, bind the exact validated bytes to immutable private storage, and close alternate write paths including outstanding upload capabilities. Test cancellation, cleanup, access revocation and retries against isolated hosted Storage.
- Review location metadata, original downloads and retention before release. Pixel decoding does not sanitize EXIF or scan for malware.
