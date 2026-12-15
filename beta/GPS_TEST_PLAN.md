# ZAZIMO beta – GPS release checks

## Public beta with stop controls only

The public beta can end all of the signed-in member's active shares, including those started on another device. It cannot start a share or display coordinates. Before sign-out it asks the server for the member's active share IDs and checks again after stopping them. A failure to confirm the result leaves the screen available for another attempt.

Run `node --test tests/beta-notification-unread.cjs` for simulated account changes, revocation, retries and notification checks. For an authenticated acceptance run, use isolated test accounts and synthetic locations.

- [ ] With no active shares, sign out and return to the sign-in form.
- [ ] With a share on a second device, select **Ukončiť všetky moje zdieľania polohy**. Confirm that the viewer loses access and the beta stays signed in.
- [ ] Start another share on the second device. Sign out from the beta and verify revocation before sign-out.
- [ ] Interrupt a request. Verify the failure message and retry after reconnecting.
- [ ] Switch accounts in another tab during a delayed response. Verify that the new account remains signed in and the old data is cleared.

## Future sharing and viewing release

The following checks apply only to a candidate that supports new location shares and viewing. Keep these features out of the public beta until these tests pass.

Run on HTTPS with two separate authenticated test accounts A and B, preferably on two Android devices. Do not use real private coordinates in screenshots or issue reports.

### Setup
1. Sign in as A and B in separate browsers/devices.
2. Copy B's UUID from **Moje testovacie ID** into A's recipient field.
3. Enable browser location permission for A only.

### Acceptance checks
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

### Release gate
Do not mark GPS sharing production-ready until all checks are recorded as passed with date, browser/device and test-account identifiers (never passwords). Do not use actual private locations in logs.
