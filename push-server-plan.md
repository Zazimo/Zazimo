# Web Push delivery — activation checklist

Delivery remains disabled until secrets, subscription ownership and server-side preferences are verified.

- Configure VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT as server secrets. Never commit the private key.
- Use a pinned Web Push library. Send only generic notification text.
- Require an internal authenticated dispatcher; never accept arbitrary recipient IDs or endpoints from a public send request.
- Validate subscription endpoints against supported push-provider HTTPS hosts; reject credentials, unexpected ports, redirects and private network destinations.
- Bind subscriptions to the active account and revoke on logout or account switch before enabling delivery.
- Enforce server-side category preferences and quiet hours before sending. Local-only settings must be migrated first.
- Use a durable queue with unique notification IDs, bounded retries, rate limits and expired subscription cleanup (HTTP 404/410).
- Test cross-account isolation, opt-out, Android, installed iOS web app and failure recovery before activation.
