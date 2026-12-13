# ZAZIMO – MVP acceptance tests

This checklist is for the first usable release. A checked box requires a real test with two separate accounts, not just visual inspection.

## Accounts and privacy
- [ ] Register, sign in, sign out, and sign in again without stale session data.
- [ ] Switching accounts clears the previous account's profile, messages and cached private data.
- [ ] Public member searches never include the signed-in member.
- [ ] Private profiles and precise GPS coordinates are never exposed to unauthorized users.
- [ ] Disabled or deleted accounts cannot be contacted.

## Member discovery
- [ ] Search by name, city, interests and distance; combined filters work.
- [ ] Sort by common interests and distance, with stable tie-breaking.
- [ ] Each member appears once, including after repeated refreshes.
- [ ] Anti-Dating disables relationship-based ranking and recommendations when enabled.
- [ ] Relationship is an optional interest; archery has its own category.

## Activities and groups
- [ ] Create, edit, join, leave and cancel an activity with permission checks.
- [ ] Filter activities by date, location and category; empty states are clear.
- [ ] Group membership and organizer roles are enforced server-side.
- [ ] Duplicate clicks do not create duplicate joins or posts.

## Messaging and free tier
- [ ] A free account can initiate contact with at most 5 distinct new members per day.
- [ ] A free account can like at most 5 distinct profile photos per day.
- [ ] Repeated likes/contact attempts do not consume extra quota.
- [ ] Quotas cannot be bypassed by refreshing, changing device or simultaneous requests.
- [ ] Define and display the quota reset timezone consistently.
- [ ] Existing conversations remain accessible after reaching the new-contact limit.
- [ ] Premium entitlements are checked server-side, not only in the browser.

## Security and reliability
- [ ] Authorization is tested on every write and private read.
- [ ] User content is safely rendered; malicious HTML/scripts cannot execute.
- [ ] Offline failures show a retry option without duplicate writes.
- [ ] Keyboard navigation, screen readers, dark mode and reduced motion are tested.
- [ ] Verify on a small Android phone and a desktop browser.

## Release gate
Do not mark the MVP ready until the critical account, authorization, activity, messaging and quota tests pass against the deployed backend. Record each failure with steps to reproduce.
