# ZAZIMO sign-in security

This branch is a release candidate. The database script and provider settings require a separate release. The security checks below apply before public beta and whenever authentication changes.

## Five checks

| Control | Implementation | Verification and remaining work |
| --- | --- | --- |
| Keep session credentials out of browser storage | Access and refresh tokens exist only in the open document. On page load the old session key is deleted without reading it. No session is restored on reload. Recovery retains a single PKCE verifier across tabs for up to an hour and checks its age before exchange. | Verify login, refresh, sign-out, reload, offline navigation and the update from the previous service worker. Memory-only sessions reduce persistence. They cannot protect an active session from arbitrary script execution. Closing a tab drops local access but does not revoke a server session. |
| Authorize administrators on the server | Existing RPCs and row policies use the authenticated user ID and a private grant table. The client hides controls based on a server response. | Run [the catalog check](../tests/admin-authorization.sql). Zero rows are expected for the current moderation implementation. Check allowed and denied operations with synthetic admin and member accounts before release. |
| Offer a second factor | Optional authenticator app TOTP with QR or manual setup, verification, cancellation, and removal with a fresh code. Login and recovery wait for verification before using an enrolled account. The proposed pre-request function protects the Data API including RPCs. An additional restrictive policy protects Storage objects. | Enrollment stays unavailable unless the server confirms the guards are installed. Test the real provider and new and existing sessions. A recovery email alone must not replace the second factor. Plan support for lost authenticators before opening enrollment. |
| Limit retries | The app pauses for 60 seconds after five rejected password attempts, five rejected authenticator attempts or a successful reset request. It honors HTTP 429 and Retry-After. Only cooldown timestamps persist. | These client delays can be bypassed. Review provider limits on sign-in, recovery, verification and token refresh. Confirm 429 handling in staging. Do not generate traffic against production accounts to measure limits. |
| Reject weak and compromised passwords | Registration and reset check at least 15 Unicode code points and at most 72 UTF-8 bytes, local weak patterns and a padded Pwned Passwords query. Existing passwords remain usable for sign-in. Only a five-character hash prefix goes to the range service. The service can observe the network address. | Failure to check blocks new passwords until the service recovers. Direct Auth API clients need equivalent provider enforcement. Verify the provider minimum. Provider-side leaked password checks require a supported plan. |

## Run isolated checks

Use Node 22 or newer and a Chromium executable. Run these commands from the repository root. Set CHROMIUM_PATH to your local Chromium binary if needed.

```sh
npm ci --prefix tests --ignore-scripts
CHROMIUM_PATH=/usr/bin/chromium npm test --prefix tests
```

The tests use disposable PostgreSQL roles in PGlite and Playwright with synthetic accounts. External browser requests are mocked or blocked. No credentials, emails or hosted writes are required. The PostgreSQL tests simulate pre-request dispatch. They do not operate a hosted PostgREST instance.

## Release checklist

1. Use a separate test project with matching schemas, policies and grants. Verify the existing pre-request configuration, managed Storage policy permissions and access paths for Edge Functions, Realtime and signed URLs. The new guard covers PostgREST and authenticated Storage object operations. Other services need independent checks. Previously issued signed links retain their individual expiry.
2. Run [the SQL installation](../sql/opt-in-mfa.sql) in staging as the trusted owner. The transaction refuses to replace an existing hook. Run [the assurance check](../tests/mfa-assurance.sql) and the admin check. Both should return zero rows. Through the actual Data API, verify that an ordinary signed-in user receives true from `zazimo_mfa_ready()`. Confirm guest access remains as intended.
3. In a trusted release environment with the intended SUPABASE_PROJECT_REF and SUPABASE_ACCESS_TOKEN provided by a secret manager, run `node tests/check-auth-settings.cjs`. This optional read-only check prints only field names. Keep credentials and full configuration responses out of the site, Git, chat and logs. Review the [provider configuration](https://supabase.com/docs/reference/api/v1-get-auth-service-config) for a password minimum of at least 15, TOTP enrollment and verification, email and token quotas, the recovery interval, approved redirects, SMTP delivery and leaked password protection. A plan change requires separate owner approval.
4. Point the staging frontend at the test project. Exercise registration, email confirmation, reset in a second tab, a stale link, a second device, prior app caches, account switching and signed-out behavior. Verify that a verified factor blocks AAL1 requests to protected rows, RPCs and new object downloads. Confirm AAL2 still respects the original member and admin boundaries. Verify removal, refreshed tokens, rejected codes and loss of connectivity. Test the ranges endpoint from the deployed origin.
5. Release only after reviewing these results. Deploy the server controls and verify them before enabling enrollment on the live site. Publish the HTML, both auth scripts and updated worker together. Advise users that reloading requires signing in again. Account for older open tabs and previously issued credentials.

## Rollback

A failed SQL installation rolls back within its transaction. Before any verified enrollments, a trusted operator can revert an isolated installation by resetting the authenticator pre-request setting only if it still points at this exact hook, removing the added Storage policy and functions and reloading the PostgREST configuration and schema. Verify that there are no dependent changes first. Once any account has enrolled, keep the enforcement rules and a compatible sign-in and recovery flow available. Pause new enrollment and fix forward. Restoring an older client without TOTP can lock out enrolled members.

## References

- [Supabase MFA enforcement](https://supabase.com/docs/guides/auth/auth-mfa)
- [Data API request checks and scope](https://supabase.com/docs/guides/api/securing-your-api)
- [Supabase rate limits](https://supabase.com/docs/guides/auth/rate-limits)
- [Password security and plan availability](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection)
- [Pwned Passwords range API](https://haveibeenpwned.com/API/v3#PwnedPasswords)
- [NIST SP 800-63B password guidance](https://pages.nist.gov/800-63-4/sp800-63b.html)
