// Runs inside the disposable attachment test. No production credentials,
// existing user data or external requests. Only fixture setup, role transitions and physical row checks use service_role.
import assert from "node:assert/strict";
import { fixtures, brokenWebp } from "../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs";

export async function checkChatPhotos({owner, member, event, call, gate, service, url, anon, atChatWrite, signed}) {
  assert.equal(url, "http://127.0.0.1:54321");
  assert.ok(anon && anon !== service, "Use the local anonymous key for the anonymous read");
  const messages = "/rest/v1/event_chat_messages?event_id=eq." + event;
  const list = messages + "&select=id,body,event_chat_photos(message_id)";
  const photos = id => "/rest/v1/event_chat_photos?select=mime,image_base64&message_id=eq." + id;
  const blockRoute = "/rest/v1/local_event_chat_blocks";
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
    ...(signed ? {p_mac:"0".repeat(64),p_expires:Math.floor(Date.now()/1000)+60} : {}),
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
  const admin = async (path, init = {}) =>
    expect(await call(path, service, {key:service, ...init}), "Update or inspect the disposable fixture");
  async function remove(path) {
    const deleted = await admin(path, {method:"DELETE", headers:{Prefer:"return=representation"}});
    assert.equal(deleted.length, 1, "Exactly one test grant or restriction changed");
  }
  const denied = async (key = requestId, body = caption) => {
    const res = await upload(member, key, body);
    assert.equal(res.status, 403, "Posting or replaying without current permission is forbidden");
    assert.deepEqual(await res.json(), {error:"membership_required"});
  };
  const storedIds = () => admin("/rest/v1/event_chat_photos?select=message_id");
  const checkUnchanged = async () => {
    const expected = [id,ownId].sort();
    assert.deepEqual((await storedIds()).map(row=>row.message_id).sort(),expected);
    assert.deepEqual((await admin(messages+"&select=id")).map(row=>row.id).sort(),expected);
  };
  await checkUnchanged();
  const foreignDelete = await call(messages+"&id=eq."+ownId, member.token, {
    method:"DELETE", headers:{Prefer:"return=representation"},
  });
  assert.deepEqual(await expect(foreignDelete,"Unauthorized message deletion"),[]);
  await checkUnchanged();

  for (const [blocker, blocked] of [[owner,member],[member,owner]]) {
    const setBlock = () => admin(blockRoute, post({blocker_id:blocker.id,blocked_id:blocked.id}));
    await atChatWrite(setBlock, () => denied(crypto.randomUUID(),"Blocked during upload"));
    try {
      for (const [viewer, hiddenId] of [[owner,id],[member,ownId]]) {
        assert.deepEqual(await rows(list+"&id=eq."+hiddenId, viewer), []);
        assert.deepEqual(await rows(photos(hiddenId), viewer), [], "Blocked photo hidden in both directions");
      }
      await denied();
      await checkUnchanged();
    } finally {
      await remove(blockRoute+"?blocker_id=eq."+blocker.id+"&blocked_id=eq."+blocked.id);
    }
    assert.equal((await rows(photos(id),owner)).length,1,"Access restored after unblocking");
  }
  const suspensions="/rest/v1/local_event_chat_suspensions";
  const restrict=()=>admin(suspensions,post({user_id:member.id,expires_at:new Date(Date.now()+3600000).toISOString()}));
  await atChatWrite(restrict,()=>denied());
  try {
    await denied(crypto.randomUUID(),"Suspended");
    assert.equal((await rows(photos(ownId),member)).length,1,"Suspension is a write restriction");
    await checkUnchanged();
  } finally { await remove(suspensions+"?user_id=eq."+member.id); }
  assert.equal(await receipt(member,requestId,caption),id,"Restored user can recover receipt");

  const grant={event_id:event,user_id:member.id},where="?event_id=eq."+event+"&user_id=eq."+member.id;
  const members="/rest/v1/event_participants",coordinators="/rest/v1/event_coordinators";
  const interruptedId=crypto.randomUUID();
  await atChatWrite(()=>remove(members+where),()=>denied(interruptedId,"Membership changed"));
  assert.deepEqual(await rows(list,member),[]);
  assert.deepEqual(await rows(photos(id),member),[],"Former member loses access even to own photo");
  await denied();
  await denied(crypto.randomUUID(),"Nonmember");
  await checkUnchanged();
  await admin(coordinators,post(grant));
  assert.equal((await rows(photos(ownId),member)).length,1,"Coordinator alone can read chat");
  const third=await receipt(member,interruptedId,"Membership changed");
  assert.notEqual(third,id);
  assert.equal(await receipt(member,interruptedId,"Membership changed"),third,"One coordinator message after recovery");
  assert.equal((await rows(photos(third),owner)).length,1);
  await atChatWrite(()=>remove(coordinators+where),()=>denied(interruptedId,"Membership changed"));
  assert.deepEqual(await rows(photos(third),member),[],"Revoked coordinator cannot read the photo");
  assert.equal((await storedIds()).length,3);
  await expect(await call(messages+"&id=eq."+third,owner.token,{method:"DELETE"}),"Organizer moderation");
  await admin(members,post(grant));
  await checkUnchanged();
  console.log("Event chat access: both block directions, suspension, removal during publish, coordinator-only access, revoked replay and recovery passed");
  for (const [sender, messageId] of [[member, id], [owner, ownId]]) {
    await expect(await call(messages + "&id=eq." + messageId, sender.token, {method:"DELETE"}), "Delete own chat message");
    assert.deepEqual(await rows(photos(messageId), owner), [], "Deleted photo no longer accessible");
  }
  assert.deepEqual(await rows(list, owner), []);
  assert.deepEqual(await storedIds(), [], "Cascading message deletion removes stored bytes");
  if(signed){
    await denied();
    assert.deepEqual(await rows(list, owner), [], "A delayed replay must not recreate a removed message");
    assert.deepEqual(await storedIds(), [], "A delayed replay must not restore the bytes");
  }
  // Fill the sender's retained slots in one conversation. Exact retries
  // and a different sender are independent of this limit.
  // The standalone activity fixture has no entitlement source. PostgreSQL
  // tests separately cover Premium, expiry and downgrade in the shared DB.
  const freeLimit = 5;
  const keys = Array.from({length: freeLimit + 1}, () => crypto.randomUUID());
  const sent = [];
  for (let i=0; i<freeLimit; i++) sent.push(await receipt(member,keys[i],"Image " + i));
  const lastIndex = freeLimit - 1;
  assert.equal(await receipt(member,keys[lastIndex],"Image " + lastIndex), sent[lastIndex]);
  const extraCaption = "Over quota";
  const full = await upload(member,keys[freeLimit],extraCaption);
  assert.equal(full.status,409);
  assert.deepEqual(await full.json(),{error:"chat_photo_limit"});
  const retained = await rows(list,owner);
  assert.equal(retained.length,freeLimit,"No orphan caption at the Free limit");
  assert.deepEqual(retained.map(r=>r.id).sort(),[...sent].sort());
  assert.equal(retained.some(r=>r.body===extraCaption),false);
  assert.equal((await storedIds()).length,freeLimit);
  const other = await receipt(owner,crypto.randomUUID(),"Other author");
  const retract = async (account,id) =>
    expect(await call(messages+"&id=eq."+id,account.token,{method:"DELETE"}),"Retract test photo");
  await retract(member,sent.shift());
  const recovered = await receipt(member,keys[freeLimit],extraCaption);
  sent.push(recovered);
  assert.equal((await rows(list,owner)).find(r=>r.id===recovered)?.body,extraCaption);
  assert.equal((await storedIds()).length,freeLimit+1);
  await retract(owner,other);
  for(const id of sent)await retract(member,id);
  assert.deepEqual(await rows(list,owner),[]);
  assert.deepEqual(await storedIds(),[]);
  console.log("Free photo limit verified for two authors, retry at 5, rejection at 6 and reuse after removal");
  // The combined minute limit counts direct and activity messages. Use only
  // synthetic timestamps from the disposable sender, never private content.
  const recent = "/rest/v1/local_event_chat_recent_direct";
  // One timestamp is already outside the window. One more will expire in
  // 20 seconds. Leave all rows in place until the retry has been verified.
  const now = Date.now(), expires = now + 20_000;
  await admin(recent,post(Array.from({length:30},(_,i)=>({
    sender_id:member.id,created_at:new Date(i===0 ? now-300_000 : i===1 ? expires-60_000 : now).toISOString(),
  }))));
  const lastKey=crypto.randomUUID(),nextKey=crypto.randomUUID();
  const last=await receipt(member,lastKey,"30");
  const over=await upload(member,nextKey,"31");
  assert.equal(over.status,429,"Reject the next message after 29 recent direct messages plus a photo");
  assert.deepEqual(await over.json(),{error:"chat_rate_limit"});
  assert.equal(await receipt(member,lastKey,"30"),last,"A retry is not another message");
  assert.deepEqual(await storedIds(),[{message_id:last}]);
  assert.equal((await rows(list,owner)).length,1,"Rate rejection left no orphan message");
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,expires+1_000-Date.now())));
  const next=await receipt(member,nextKey,"31");
  assert.notEqual(next,last);
  assert.equal(await receipt(member,nextKey,"31"),next,"A repeated request returns the recovered receipt");
  assert.deepEqual((await storedIds()).map(row=>row.message_id).sort(),[last,next].sort());
  assert.deepEqual((await rows(list,owner)).map(row=>row.body).sort(),["30","31"]);
  assert.deepEqual(await rows(photos(next),owner),[{mime:fixtures.png[0],image_base64:fixtures.png[1]}]);
  const fullAgain=await upload(member,crypto.randomUUID(),"32");
  assert.equal(fullAgain.status,429,"Only one slot became available");
  assert.deepEqual(await fullAgain.json(),{error:"chat_rate_limit"});
  await admin(recent+"?sender_id=eq."+member.id,{method:"DELETE"});
  for (const mid of [last,next]) {
    await expect(await call(messages+"&id=eq."+mid,member.token,{method:"DELETE"}),"Clear rate fixture");
  }
  assert.deepEqual(await storedIds(),[]);
  assert.deepEqual(await rows(list,owner),[]);
  console.log("Event chat rate: 30th accepted, 31st rejected, safe replay and retry after cooldown passed");
  console.log("Event chat photos: optional caption, corrupt input, RPC gate, replay, two-way block and deletion verified");
}
