# Activity chat photos on GitHub Pages

The Pages client posts a JPEG to the Supabase function `activity-chat-photo` on its own project's API. This is separate from the optional same-origin WebP server. No nginx route or external signing key is needed for Pages.

## Client and delivery

The client accepts JPG, PNG and WebP files up to 12 MiB. It converts each selection to a still JPEG with a white background, at most 1,200 pixels on its longest side and 500 KiB. Only a member with access to the activity chat can request an image. Previews and downloads each make an authenticated read. Deleting the message deletes the image and frees that sender's slot. Previously downloaded files remain on the recipient's device.

Free permits five retained photos per member per activity. An active Premium entitlement permits twenty. The sender receives a count from `my_event_chat_photo_quota` before transferring the image. An unconfirmed upload may reuse its original request ID even at capacity. The final insert checks membership, the current entitlement and the per-sender count inside the transaction. A member whose Premium plan expires keeps all existing photos. Further uploads require fewer than five retained images or a renewed entitlement with available space.

## Verification

Run the event attachment workflow on the integration branch. Its two-account job uses a disposable Supabase CLI project. The job checks both the WebP host build and the Pages client. The Pages test loads a pinned release from Git or its public raw file and checks the SHA-256 digest before creating the test accounts. For a new Pages release, update both the commit and the digest in `tests/integration/chat-photo-https.pair.sh`. The two browser sessions use only the disposable project. The test compares fresh reads with the preview and the file saved on disk.

The other jobs cover PostgreSQL 16 and 17, concurrent last-slot writes, profile access, legacy storage and signed uploads. Keep the one-time Auth accounts, entitlement fixtures and staging-only setup SQL confined to their test environments.

## Deployment and recovery

1. Inspect `supabase/chat-photos/preflight.sql` and the existing message policies. The message read policy must enforce activity membership and blocking. Keep the private schema outside the exposed API schemas.
2. On a new installation apply `install.sql`, `conversation-limit.sql`, `activity-quota.sql` and `edge-authorize.sql` in order. When both quota helpers are already installed for direct messages, verify their definitions and attach the two retained-photo triggers to the new activity table. The service role needs usage of the private schema and execution of the dedicated authorization functions. It must have no direct privileges on the writer table. The client must have no signing privilege. Keep the writer table empty until the checks pass.
3. Deploy `edge/index.ts`, `edge/gateway.mjs` and the three imported photo modules from `supabase/drafts/event-attachment-upload`. If packaging all five in one directory, rewrite the three relative imports as in the pair runner. The function reads project URL and keys from the managed environment. Pages uses the project's default publishable key. The server validates the member bearer with Auth, checks the member quota, validates the JPEG and removes metadata. Only the authorization RPC receives the server key. The final write uses the member's session. The function handles its own authentication with `verify_jwt = false` for publishable-key support. Keep the exact origin check and the signed-in user checks enabled.
4. Run `postflight.sql`. All results except `signer_provisioned` must be true before activation. A request missing the Pages origin should return HTTP 403. An allowed origin without a member session should return HTTP 401. Check that the release's public application key matches the target project.
5. Provision one 32-byte random key inside PostgreSQL with `extensions.gen_random_bytes(32)` in the empty singleton table. Never return the key, copy it into a client or log it. Recheck that all postflight results are true. Publish only the tested Pages revision and verify the Pages deployment.
6. To pause, run `pause.sql` and confirm only `signer_provisioned` changed to false. This interrupts uploads and retries. Existing messages and photo reads remain intact. If necessary restore the previous client in a new commit. Avoid dropping the photo tables or disabling access policies. Use a fresh database key to resume.

Monitor database size and function errors during the beta. Photos are stored as base64 in PostgreSQL. The per-chat limits do not bound total storage across all activities.
