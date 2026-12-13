# Premium billing — implementation contract

Status: design only; checkout remains disabled. No live charges.

## Server flow
- Authenticated checkout endpoint derives user ID from verified access token, accepts only monthly/yearly enum, maps to server-configured test price IDs (EUR 599/4999 cents). Never accept price, entitlement or customer ID from client.
- Create or reuse customer bound uniquely to user; create subscription Checkout session with allowlisted return URLs. No entitlement from redirect.
- Webhook verifies signature over raw body with environment-specific secret; deduplicate event IDs transactionally. Resolve customer/subscription against server mapping, retrieve current subscription from provider to handle out-of-order events. Grant entitlement only for confirmed paid service period; reconcile refunds, disputes, cancellation and failed renewals under explicit policy. Never extend from client input.
- Billing portal endpoint verifies authenticated ownership before creating session. Cancellation at period end retains paid access until expiry.
- Keep provider mapping and event ledger in private schema; no client writes to premium_entitlements. Do not store card details. Separate test and live secrets and IDs. Test events must never grant production entitlements.

## Release gates
- Configure Stripe test account and prices; verify official API version and SDK before implementation.
- Test valid/invalid signatures, replay, out-of-order events, concurrent delivery, wrong account, unpaid checkout, renewal, cancellation, refund, expired entitlement and network failure.
- Confirm VAT, invoices, consumer cancellation terms, privacy and refund policy before live launch. Prices are proposed gross consumer prices; tax treatment pending confirmation.
- Enable live checkout only after explicit owner approval and successful end-to-end tests.
