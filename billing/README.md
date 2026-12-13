# ZAZIMO billing integration

Status: design only; checkout remains disabled until test-mode integration passes.

## Configuration
Use Stripe test mode first. Create recurring EUR monthly and annual prices (proposed 5.99 and 49.99 EUR). Store Stripe secret key, webhook signing secret and price IDs exclusively in server-side environment variables. Never commit secrets.

## Checkout
Authenticated server endpoint verifies the Supabase access token with Auth, accepts only a monthly/yearly enum, maps it to a server-configured price ID, and creates a Stripe Checkout subscription session. Associate the Stripe customer with the verified Supabase user in a server-only mapping. Use fixed allowlisted return URLs. Never trust a client-supplied user ID, amount or entitlement.

## Webhook
Verify the signature over the raw request body before processing. Persist event IDs for idempotency; reconcile current subscription and paid invoice state from Stripe, not client redirects. Update premium_entitlements only from the privileged server after verified payment and valid subscription period. Handle failed renewals, cancellations, refunds and out-of-order delivery; use transactions and retry-safe processing. Never grant entitlement merely because checkout completed.

## Customer portal
Verify user authentication and server-side customer ownership before creating a portal session. Allow cancellation and payment method management.

## Launch gates
Test successful payment, failed payment, duplicate and out-of-order webhooks, cancellation at period end, expired entitlement, cross-account access and forged signatures. Confirm VAT, consumer cancellation disclosures, invoicing, privacy and app-store billing requirements before live launch. Keep checkout disabled until configuration and tests are complete.
