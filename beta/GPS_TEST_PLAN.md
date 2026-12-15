# ZAZIMO beta – GPS integration acceptance tests

Run on HTTPS with two separate authenticated test accounts A and B, preferably on two Android devices. Do not use real private coordinates in screenshots or issue reports.

## Setup
1. Sign in as A and B in separate browsers/devices.
2. Copy B's UUID from **Moje testovacie ID** into A's recipient field.
3. Enable browser location permission for A only.

## Acceptance checks
- [ ] A starts sharing. A sees confirmation; B clicks **Zobraziť prijaté polohy** and sees A's coordinates.
- [ ] A updates position. B refreshes and sees the new coordinates.
- [ ] A stops sharing. B refreshes and no longer sees A's position.
- [ ] B cannot update or delete A's share (test via authenticated REST request, expect no affected rows or permission denial).
- [ ] A cannot specify another sender_id (expect RLS rejection).
- [ ] Unauthenticated browser cannot read GPS records.
- [ ] A signs out during a pending GPS permission request. No new location share is created.
- [ ] A signs out, then B signs in on same device. A's UUID, recipient ID and received coordinates are cleared.
- [ ] After 15 minutes, share is no longer returned to B.
- [ ] Denying GPS permission shows an error and creates no share.
- [ ] Reloading the page during active sharing restores A's active share controls.

## Release gate
Do not mark GPS sharing production-ready until all checks are recorded as passed with date, browser/device and test-account identifiers (never passwords). Do not use actual private locations in logs.
