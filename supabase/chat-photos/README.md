# Activity chat photo service

This release candidate is off by default. The independently hosted Deno service handles activity chat uploads only. A GitHub Pages build alone cannot run it. Existing gallery and private direct-message paths stay separate.

## Isolated verification

The event attachment workflow runs the original loopback test and a signed service test on separate disposable stacks. To run the latter with the tools pinned in that workflow, use `ZAZIMO_CHAT_TEST_MODE=signed bash tests/integration/run-event-attachment-local.sh` from the repository root. No application credentials are needed. The test creates a short-lived database key, exercises Auth, PostgREST, RLS, image decoding, role withdrawal and retries, and pauses publication after two browser sessions exchange images. It compares both messages and their stored image bytes across that pause. The synthetic fixtures under tests must never be applied to an existing project.

## Deployment sequence for an independent staging environment

1. Confirm that the target has the current chat policies, helper functions, rate trigger and pgcrypto in the extensions schema. Review grants on public and private schemas. Keep private outside the PostgREST exposed schemas. Inspect the migration and run `install.sql` once with a migration owner in a transaction-aware SQL client. It makes no changes to existing chat grants or policies. Name conflicts or missing prerequisites abort installation. The empty writer table leaves publication disabled.
2. Use a secret manager to generate a unique 32-byte random key for this environment. Provision the same 64 lowercase hex characters to the service and database using a private, parameterized administrator connection with statement parameter logging disabled. Never put the key into a browser build, request header, repository, SQL history, console output or CI artifact. The database holds secret key material, so limit administrative and backup access. Use a fresh key for rotation.

```sql
insert into private.event_chat_photo_writer(singleton,signing_key)
values(true,decode($1,'hex'))
on conflict(singleton) do update set signing_key=excluded.signing_key
```

3. Run `server.mjs` from the repository root in an isolated Deno 2 runtime with the sibling validation modules available. Set ZAZIMO_CHAT_SUPABASE_URL to the exact HTTPS project origin, ZAZIMO_CHAT_PUBLIC_KEY to a publishable or legacy anon key, and ZAZIMO_CHAT_SIGNING_KEY to the secret. Use the same project as the browser. Restrict outbound access to that project, bind the listener to loopback, and preinstall the decoder dependencies. An example with the host substituted by the operator follows.

```sh
deno run --allow-read=supabase/drafts/event-attachment-upload \
  --allow-env=ZAZIMO_CHAT_SUPABASE_URL,ZAZIMO_CHAT_PUBLIC_KEY,ZAZIMO_CHAT_SIGNING_KEY \
  --allow-net=127.0.0.1:8000,PROJECT_REF.supabase.co:443 supabase/chat-photos/server.mjs
```

4. Route only HTTPS POST requests for `/event-chat-photos/<event UUID>/photo.<ext>` from the app origin to 127.0.0.1 port 8000. Pass Authorization, Content-Type, x-zazimo-caption and x-zazimo-request-id. Disable logging of these fields, bodies and provider payloads. Enforce a 1.5 MiB body limit, bounded headers, request deadlines, ingress throttling and process memory and CPU limits. Keep service clocks synchronized. Set only `eventChatPhotoGatewayOrigin` in the staging browser build to its exact HTTPS origin without a trailing slash. Leave `eventPhotoGatewayEnabled` false.
5. Verify the actual reverse proxy, authentication, browser upload, decoding, access loss, deletion and pause with disposable accounts before any public rollout. Check database capacity and retention. A photo is stored as up to 2 MiB of base64 in PostgreSQL. Do not mix the legacy loopback proof with this configuration.

## What is protected

The service uses the verified user's session, checks membership, decodes the photo, strips metadata and signs a single request for 60 seconds. PostgreSQL verifies the actual author, event, caption, MIME, bytes, request ID and expiry. The parent insert runs under the caller's policies and rate limit. A failed attachment rolls back the message. Direct API photo writes are denied. Reads depend on the parent message and its visibility. Deleting a parent cascades to its photo. A hashed retry identifier prevents re-creation for 24 hours after removal. Expired identifiers are pruned on successful writes, up to 128 per request. With no traffic, expired identifiers can remain until maintenance.

## Pausing and resuming

Apply `pause.sql` to remove the active database key. Writes and replays stop after the transaction commits. The existing message and photo rows and read policies remain available. Disable the upload route at the proxy, and retire the service secret. Removing the browser switch also hides existing photos in that build. To resume, provision a fresh matching key, restart the service and verify with staging accounts. Do not drop the tables for rollback.
