// Runs inside the disposable attachment test. No production credentials,
// existing user data or external requests. Only the block fixture and physical cascade checks use service_role.
import assert from "node:assert/strict";
import { fixtures, brokenWebp } from "../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs";

export async function checkChatPhotos({owner, member, event, call, gate, service, url, anon}) {
  assert.equal(url, "http://127.0.0.1:54321");
  assert.ok(anon && anon !== service, "Use the local anonymous key for the anonymous read");
  const messages = "/rest/v1/event_chat_messages?event_id=eq." + event;
  const list = messages + "&select=id,body,event_chat_photos(message_id)";
  const photos = id => "/rest/v1/event_chat_photos?select=mime,image_base64&message_id=eq." + id;
  const blockRoute = "/rest/v1/local_event_chat_blocks";
  const pair = "?blocker_id=eq." + owner.id + "&blocked_id=eq." + member.id;
  const post = data => ({method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(data)});
  const expect = async (response, label) => {
    const text = await response.text();
    assert.ok(![gate, service, owner.token, member.token].some(value => text.includes(value)), "No private credentials in responses");
    assert.ok(response.ok, label + " (HTTP " + response.status + ")");
    return text ? JSON.parse(text) : null;
  };
  const rows = async (route, user) => expect(await call(route, user.token), "Read disposable chat fixture");
  const upload = (sender, requestId, caption, [mime, encoded] = fixtures.png) =>
    fetch("http://127.0.0.1:54988/event-chat-photos/" + event + "/test." + mime.split("/")[1], {
      method:"POST", redirect:"error", signal:AbortSignal.timeout(30_000),
      headers:{
        Authorization:"Bearer " + sender.token, "Content-Type":mime,
        "x-zazimo-request-id":requestId,
        ...(caption === undefined ? {} : {"x-zazimo-caption":encodeURIComponent(caption)}),
      },
      body:Uint8Array.from(atob(encoded), c => c.charCodeAt(0)),
    });
  const receipt = async (sender, requestId, caption) => {
    const res = await upload(sender, requestId, caption);
    const value = await expect(res, "Create or replay chat photo");
    assert.equal(res.status, 201);
    assert.match(value.id, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
    assert.deepEqual(value, {id:value.id, event_id:event, author_id:sender.id});
    return value.id;
  };

  // A local schema reload runs asynchronously. Require a working join before
  // treating any rejected operation as an authorization result.
  const deadline = performance.now() + 10_000;
  while (true) {
    const probe = await call(list, owner.token);
    if (probe.ok) {
      assert.deepEqual(await expect(probe, "Read joined chat schema"), []);
      break;
    }
    await probe.body?.cancel();
    assert.ok(performance.now() < deadline, "Chat schema did not reload (HTTP " + probe.status + ")");
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  const rejected = await upload(member, crypto.randomUUID(), "Corrupt", ["image/webp", brokenWebp]);
  await rejected.body?.cancel();
  assert.equal(rejected.status, 422);
  const direct = await call("/rest/v1/rpc/send_event_chat_photo", member.token, post({
    p_event_id:event, p_request_id:crypto.randomUUID(), p_body:"No server proof",
    p_mime:fixtures.png[0], p_photo:fixtures.png[1],
  }));
  await direct.body?.cancel();
  assert.ok(direct.status >= 400 && direct.status < 500 && direct.status !== 404,
    "RPC must reject an unverified photo (HTTP " + direct.status + ")");
  assert.deepEqual(await rows(list, owner), [], "Rejected requests leave no message");

  const requestId = crypto.randomUUID(), caption = "Výlet 🏔️ 100% + & ?";
  const id = await receipt(member, requestId, caption);
  assert.equal(await receipt(member, requestId, caption), id, "Exact retry reuses the message");
  for (const [body, photo] of [["Changed caption", fixtures.png], [caption, fixtures.apng]]) {
    const conflict = await upload(member, requestId, body, photo);
    await conflict.body?.cancel();
    assert.ok(conflict.status >= 400, "A reused request ID cannot change caption or bytes");
  }
  const ownId = await receipt(owner, crypto.randomUUID(), undefined);
  assert.notEqual(id, ownId);
  for (const [viewer, messageId, body] of [[owner, id, caption], [member, ownId, "📷"]]) {
    const visible = await rows(list, viewer);
    assert.equal(visible.length, 2, "Exactly two distinct chat messages");
    const message = visible.find(item => item.id === messageId);
    assert.equal(message?.body, body);
    const link = message.event_chat_photos;
    assert.deepEqual(Array.isArray(link) ? link : [link], [{message_id:messageId}]);
    assert.deepEqual(await rows(photos(messageId), viewer),
      [{mime:fixtures.png[0], image_base64:fixtures.png[1]}], "Verified photo is unchanged");
  }
  const guest = await call(photos(id), anon);
  if (guest.ok) assert.deepEqual(await expect(guest, "Anonymous photo read"), []);
  else {
    await guest.body?.cancel();
    assert.ok([401, 403].includes(guest.status), "Anonymous access denied");
  }
  await expect(await call(blockRoute, service, {key:service, ...post({
    blocker_id:owner.id, blocked_id:member.id,
  })}), "Block the sender");
  try {
    for (const [viewer, hiddenId] of [[owner, id], [member, ownId]]) {
      assert.deepEqual(await rows(list + "&id=eq." + hiddenId, viewer), []);
      assert.deepEqual(await rows(photos(hiddenId), viewer), [], "Blocked chat photo hidden in both directions");
    }
  } finally {
    await expect(await call(blockRoute + pair, service, {key:service, method:"DELETE"}), "Remove fixture block");
  }
  assert.equal((await rows(photos(id), owner)).length, 1, "Access restored after unblocking");
  const storedIds = () => call("/rest/v1/event_chat_photos?select=message_id&message_id=in.(" + id + "," + ownId + ")",
    service, {key:service}).then(response => expect(response, "Check physical photo rows"));
  assert.equal((await storedIds()).length, 2, "Both images persisted before deletion");
  for (const [sender, messageId] of [[member, id], [owner, ownId]]) {
    await expect(await call(messages + "&id=eq." + messageId, sender.token, {method:"DELETE"}), "Delete own chat message");
    assert.deepEqual(await rows(photos(messageId), owner), [], "Deleted photo no longer accessible");
  }
  assert.deepEqual(await rows(list, owner), []);
  assert.deepEqual(await storedIds(), [], "Cascading message deletion removes stored bytes");
  console.log("Event chat photos: optional caption, corrupt input, RPC gate, replay, two-way block and deletion verified");
}
