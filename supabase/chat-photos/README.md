# Activity chat photo service

This release candidate is off by default. The independently hosted Deno service handles activity chat uploads only. A GitHub Pages build alone cannot run it. Existing gallery and private direct-message paths stay separate.

## Isolated verification

The event attachment workflow runs the original loopback test and a signed service test on separate disposable stacks. To run the latter with the tools pinned in that workflow, use `ZAZIMO_CHAT_TEST_MODE=signed bash tests/integration/run-event-attachment-local.sh` from the repository root. No application credentials are needed. The test creates a short-lived database key, exercises Auth, PostgREST, RLS, image decoding, role withdrawal and retries, and pauses publication after two browser sessions exchange images. It compares both messages and their stored image bytes across that pause. The synthetic fixtures under tests must never be applied to an existing project.

The signed run also requires Linux Docker with host networking, OpenSSL and curl. A temporary nginx listener at `https://127.0.0.1:54989/Zazimo/` serves a minimal chat build and routes uploads through the same include as staging. It mounts only that build, two configs and disposable TLS files. The browser trusts the test certificate's public key for this run. The test routes just the two read endpoints to local PostgREST and authenticates two synthetic users. Both browsers lose their first successful upload response and retry. The tests check matching receipts, the stored rows and both decoded images. The fixture and its test-only REST routes must never be published.

## Same-origin HTTPS route

The following is a template for an independently controlled staging host. Substitute the actual hostname, valid certificate paths and web root. The web root must contain only public browser assets, including the three browser photo modules. Keep SQL, service sources, repository metadata and secrets outside it. Use a dedicated hostname without untrusted scripts or other tenants. Supply the matching staging API and public key to the app. Keep the checked-in origin empty.

```nginx
# http context
limit_req_zone $binary_remote_addr zone=zazimo_photo_ips:1m rate=2r/s;
upstream zazimo_photo_service { server 127.0.0.1:8000; }
server {
    listen 443 ssl;
    server_name chat-stage.example.invalid;
    ssl_certificate /etc/zazimo/fullchain.pem;
    ssl_certificate_key /etc/zazimo/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    access_log off;
    error_log /dev/null crit;
    client_header_timeout 10s;
    large_client_header_buffers 4 16k;
    set $zazimo_authority "chat-stage.example.invalid";
    include /etc/zazimo/nginx-chat.conf;
    root /srv/zazimo/public;
    location /Zazimo/ {
        limit_except GET { deny all; }
        try_files $uri $uri/ =404;
    }
    location / { return 404; }
}
```

Provide a JavaScript MIME mapping for `.mjs` as well as `.js`. Set `eventChatPhotoGatewayOrigin` in the staged index to the exact HTTPS origin, excluding the application path. For a nondefault port include the port in both the origin and the authority. Validate the nginx configuration before reload. Avoid additional location rules that can override the upload location. Apply service resource limits and a total connection limit at ingress. The per-address burst control complements the database's per-account limit.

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
