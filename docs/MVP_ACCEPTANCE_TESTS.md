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
- [ ] On phone and desktop, interrupt member search and nearby requests, retry, then change the query/radius, close the panel or switch accounts while a reply is pending. Verify late results do not replace the current page; confirm paging offsets, local fallback and explicit read-only retry.
- [ ] With existing eligible members, interrupt a recommendation preference save after dispatch, then verify the setting from a fresh read without a second write. Fail the preference read and retry, switch accounts during a profile read, and verify old recommendations/profile controls cannot publish or dispatch.
- [ ] Sort by common interests and distance, with stable tie-breaking.
- [ ] Each member appears once, including after repeated refreshes.
- [ ] Anti-Dating disables relationship-based ranking and recommendations when enabled.
- [ ] Relationship is optional. Archery is listed under Sport, including previously saved activities.

## Activities and groups
- [ ] On a phone, choose Slovak, Czech, Polish, Hungarian, German and English. Follow the hiking shortcut, switch languages and confirm the search still finds the sample hike. Search for a member's activity and verify that the title and description are unchanged.
- [ ] With two test members of the same activity, open the gallery, load more photos and download an original and a ZIP with duplicate photo names. Check the names, files and selection in the device's download manager. Sign out while a preview is loading and check the next account sees no previous previews.
- [ ] In activity chat, exchange compressed camera photos and download one. Verify each member's own limit, release a slot by deleting a message and confirm that leaving the activity removes access to further downloads.
- [ ] On Android, send the organizer's first photo and the last Free photo. Interrupt the reply, reopen the chat, select the same file and caption and retry. Confirm one new message and one slot used. During a slow refresh confirm the chat recovers without resending the photo.
- [ ] Create, edit, join, leave and cancel an activity with permission checks.
- [ ] With existing eligible members on a phone and desktop, interrupt a comment POST or owner DELETE receipt and fail the next list read. Confirm the draft and uncertainty message are retained, sending remains disabled until a successful explicit read, the true state is visible, and the retry never resends a write. Close the activity or switch accounts while a reply is pending; verify stale reads and controls cannot publish or send.
- [ ] With an existing organizer on mobile, interrupt a create receipt and temporarily fail read-back. Reopen the same draft in the same tab, retry and verify exactly one event with the retained UUID; ensure a different draft cannot inherit it. Interrupt edit/delete receipts, refresh and check authoritative state without automatic replay. Retire the editor/card or switch accounts while a read is pending; stale controls cannot send another write.
- [ ] With existing eligible organizer/coordinator accounts, interrupt a participant removal or coordinator assignment receipt, refresh and verify exact visible membership without a second automatic write. Change the organizer or revoke the coordinator before a stale action; confirm the server rejects unauthorized changes. Close/reopen and switch accounts; old staff controls must not dispatch.
- [ ] With existing eligible members on phone and desktop, interrupt a join/leave receipt and temporarily fail the read-back. Verify that retry only checks attendance, stale cards cannot act, the displayed membership is reconciled, and the server still rejects over-capacity joins.
- [ ] Open the group directory, interrupt a join/leave receipt, fail and retry the directory read, then close/reopen or switch accounts. Verify the true membership is displayed, no automatic second write occurs, and blocked-owner joins still fail.
- [ ] On phone and desktop, open a group's activity list, interrupt the read and retry, then change the group filter, close the panel or switch accounts while the reply is pending. Verify late results and retired detail buttons cannot open an activity, group identity remains correct, and category/date are displayed.
- [ ] With an existing member, select group radius/distance, fail and retry city search, change the profile city while results are pending, reset filters, and reopen the directory. Verify no stale distances, no fictitious zero coordinates from malformed data, no lookup when the filter is inactive, and correct empty/failure states.
- [ ] Filter activities by date, location and category. Empty states are clear.
- [ ] On Android and desktop, save two different events simultaneously from main and beta in the same browser profile. Confirm both selections in both tabs after reloading. Rename an event and check its saved state.
- [ ] With favorites filtered, sign out and sign in as another member. Confirm no inherited filter or saved event. Return to the first account and verify the list.
- [ ] Update an existing installed app, reopen offline after worker activation, and check guest favorites. Verify storage error feedback, recovery and keyboard focus.
- [ ] Group membership and organizer roles are enforced server-side.
- [ ] With existing eligible group-owner accounts, interrupt settings and member-removal replies; confirm exact current state, no automatic second write, preserved uncertain settings draft and stale-control rejection after ownership change or logout.
- [ ] After approved city-coordinate migration and compatible client release, create a group with and without a city, edit/clear the city, verify radius results and no stale or half coordinate pair. Try an unauthorized owner edit and the third Free group; confirm server rejection. Interrupt a create reply and verify the draft stays visible, the group directory refreshes, and a further attempt needs explicit confirmation of duplicate risk.
- [ ] Duplicate clicks do not create duplicate joins or posts.
- [ ] With existing eligible members, exercise ownership request, acceptance, decline and cancellation on a phone and desktop. Close the privacy panel or change accounts while a request is loading; verify stale controls cannot act and a lost receipt reconciles without an automatic second request.
- [ ] After the approved group-photo policy rollout, confirm an owner who is not a separate group member can publish a photo, an enrolled member can publish, and a nonmember or mismatched author cannot upload. Interrupt text/photo post replies, change the draft, and reopen the discussion. Confirm a fresh view and no automatic duplicate post or deletion of a possibly published photo.

## Messaging and free tier
- [ ] At the contact limit try a new text message and a photo. Confirm prompt feedback, preserved drafts and immediate access to an existing conversation.
- [ ] With two phones, background the sender through expiry and resume offline. Check that location sampling stops, any unconfirmed stop remains visible across conversation changes, and reconnect revokes the grant without a new location. Repeat for approximate and precise sharing.
- [ ] After B initiates, delete the last message or remove the accepted friendship. At five other contacts A can still write to B and re-establish friendship. Confirm the original contact time is unchanged, a block still prevents contact and a genuinely new sixth contact is denied.
- [ ] With A already at five new contacts, have B write to A before accepting A's invitation. Confirm acceptance succeeds, the exchange costs one slot to B only and a genuinely new sixth contact stays pending. Repeat with the message sent before A's request.
- [ ] Open the same private chat on two devices. Read a message on one while the other is refreshing. Verify the unread count after refresh, switching chats and signing out. Confirm that a deleted message cannot mark another message as read.
- [ ] On phone and desktop, interrupt a private-message overview or unread-count request, switch chats, close and reopen the messages panel, background/resume, reconnect and switch accounts. Verify the last same-account count/cache is not replaced by a failed reply, late replies cannot publish for the old account, and a fresh successful read recovers the overview and unread count.
- [ ] A free account can initiate contact with at most 5 distinct new members per day.
- [ ] A free account can like at most 5 distinct profile photos per day.
- [ ] Repeated likes/contact attempts do not consume extra quota.
- [ ] After approved photo-like quota migration, verify duplicate conflict-no-op likes do not consume an extra slot, the sixth actual Free insertion is rejected, the rolling window reopens at the correct time, and simultaneous requests cannot overspend; verify Premium expiry and unlike/re-like behavior.
- [ ] Quotas cannot be bypassed by refreshing, changing device or simultaneous requests.
- [ ] Define and display the quota reset timezone consistently.
- [ ] Existing conversations remain accessible after reaching the new-contact limit.
- [ ] Premium entitlements are checked server-side, not only in the browser.

## Moderation and notifications
- [ ] With existing authorized admin/member accounts on phone and desktop, open the report list, change filters or close/reopen during a pending read, and verify malformed or late private content is not displayed. Verify non-admins cannot retrieve or review reports.
- [ ] Interrupt a report review, warning issuance or communication restriction reply after dispatch; check the authoritative current status before any deliberate further write. Verify no automatic replay or false success, exactly one request per deliberate action, and a delayed dispatch cannot execute after retiring the original form/account. Check warning/appeal history and existing cross-tab restriction locking. Do not rely on the client to provide durable server-side idempotency.

## Security and reliability
- [ ] Authorization is tested on every write and private read.
- [ ] User content is safely rendered; malicious HTML/scripts cannot execute.
- [ ] Offline failures show a retry option without duplicate writes.
- [ ] Keyboard navigation, screen readers, dark mode and reduced motion are tested.
- [ ] Verify on a small Android phone and a desktop browser.

## Release gate
Do not mark the MVP ready until the critical account, authorization, activity, messaging and quota tests pass against the deployed backend. Record each failure with steps to reproduce.
