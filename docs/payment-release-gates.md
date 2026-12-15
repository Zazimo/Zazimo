# Premium payment release gates

Payment provider not yet selected or configured. Keep checkout disabled until all gates pass.

- Server creates checkout using authenticated user identity and an allowlisted monthly/yearly price ID; never accept price or entitlement duration from the browser.
- Provider webhook verifies signature against raw request body; reject invalid signatures. Store event IDs uniquely for idempotency.
- Grant or extend premium only after verified paid subscription events; reconcile cancellation, refund, failed renewal and expiry with provider state. Never trust success redirect.
- Customer portal session is created server-side for the authenticated account's mapped customer only.
- Store secrets in server environment, not index.html or repository. Separate sandbox and live credentials.
- Verify pricing, tax, consumer cancellation disclosures and renewal terms before live activation.
- Test duplicate and out-of-order webhooks, account switching, expired subscriptions and failed payments in sandbox.

Current proposed prices: EUR 5.99 monthly and EUR 49.99 yearly. Provider, merchant account, tax treatment and live launch require owner decisions. No real payments enabled.
