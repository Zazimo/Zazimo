// Manual staging-only test; requires the event-cover migration and dedicated synthetic accounts.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {stagingConfig} from './staging-config.mjs';
const bucket='event-cover-photos';
const jpeg=Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAEAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJEAsV//2Q==','base64');
test('event cover ownership, visibility, replacement and removal on isolated staging',async()=>{
 const {url,key}=stagingConfig(),sessions=[];
 const call=(path,token,options={})=>fetch(url+path,{...options,headers:{apikey:key,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...options.headers},signal:AbortSignal.timeout(15000),redirect:'error'});
 const write=(method,body)=>({method,headers:{Prefer:'return=representation'},...(body?{body:JSON.stringify(body)}:{})});
 const rows=async(r,label)=>{assert.equal(r.ok,true,label+' (HTTP '+r.status+')');const data=await r.json();assert.ok(Array.isArray(data),label+' must return rows');return data;};
 const denied=async(r,label)=>{if(r.ok)assert.equal((await r.json()).length,0,label);else assert.ok([400,401,403,404].includes(r.status),label+' unexpected HTTP '+r.status);};
 let eventId,paths=[];
 try{
  for(const name of ['A','B']){
   const email=process.env['ZAZIMO_STAGING_'+name+'_EMAIL'],password=process.env['ZAZIMO_STAGING_'+name+'_PASSWORD'];
   assert(email&&password,'Dedicated synthetic credentials required');
   const r=await call('/auth/v1/token?grant_type=password',null,{method:'POST',body:JSON.stringify({email,password})});
   assert.equal(r.ok,true,'Synthetic login failed');sessions.push(await r.json());
  }
  const [a,b]=sessions;assert.notEqual(a.user.id,b.user.id);
  const created=await rows(await call('/rest/v1/events',a.access_token,write('POST',{organizer_id:a.user.id,title:'Synthetic cover '+randomUUID(),starts_at:new Date(Date.now()+86400000).toISOString(),capacity:4})),'Create fixture event');
  eventId=created[0]?.id;assert.match(eventId,/^[0-9a-f-]{36}$/);
  const base='/rest/v1/event_cover_photos?event_id=eq.'+encodeURIComponent(eventId);
  const [first,second,foreign]=paths=[0,1,2].map(()=>eventId+'/'+randomUUID()+'.jpg');
  const obj=path=>'/storage/v1/object/'+bucket+'/'+path;
  const upload=(path,token,upsert=false)=>call(obj(path),token,{method:'POST',headers:{'Content-Type':'image/jpeg','x-upsert':String(upsert)},body:jpeg});
  const sign=(path,token)=>call('/storage/v1/object/sign/'+bucket+'/'+path,token,{method:'POST',body:JSON.stringify({expiresIn:60})});
  const remove=(path,token)=>call('/storage/v1/object/'+bucket,token,{method:'DELETE',body:JSON.stringify({prefixes:[path]})});
  const verifySign=async(path,token)=>{const r=await sign(path,token);assert.equal(r.ok,true,'Eligible viewer must sign published cover');const {signedURL}=await r.json();assert.ok(signedURL?.startsWith('/object/sign/'+bucket+'/'));const image=await fetch(url+'/storage/v1'+signedURL,{signal:AbortSignal.timeout(15000),redirect:'error'});assert.equal(image.ok,true);assert.deepEqual(Buffer.from(await image.arrayBuffer()),jpeg);};
  assert.equal((await upload(foreign,b.access_token)).ok,false,'Non-owner upload denied');
  const missing=await call('/rest/v1/event_cover_photos',a.access_token,write('POST',{event_id:eventId,object_path:first}));
  assert.equal(missing.ok,false,'Metadata cannot publish a nonexistent object');
  assert.equal((await rows(await call(base,a.access_token),'Read missing cover metadata')).length,0);
  assert.equal((await upload(first,a.access_token)).ok,true,'Owner uploads JPEG');
  await remove(first,a.access_token);
  assert.equal((await sign(first,a.access_token)).ok,true,'Unclaimed upload must survive owner deletion until lifecycle retirement');
  assert.equal((await sign(first,b.access_token)).ok,false,'Unpublished photo must remain private');
  assert.equal((await sign(first,null)).ok,false,'Anonymous signed URL denied');
  assert.equal((await call('/rest/v1/event_cover_photos',b.access_token,write('POST',{event_id:eventId,object_path:foreign}))).ok,false,'Non-owner metadata denied');
  assert.equal((await rows(await call('/rest/v1/event_cover_photos',a.access_token,write('POST',{event_id:eventId,object_path:first})),'Publish first cover'))[0]?.object_path,first);
  await verifySign(first,b.access_token);
  // A block must revoke new metadata and signed-URL requests in either direction.
  // Never touch a pre-existing block, even on the dedicated synthetic accounts.
  for(const [blocker,blocked] of [[a,b],[b,a]]){
   const filter='/rest/v1/user_blocks?blocker_id=eq.'+encodeURIComponent(blocker.user.id)+'&blocked_id=eq.'+encodeURIComponent(blocked.user.id);
   assert.equal((await rows(await call(filter,blocker.access_token),'Synthetic block preflight')).length,0,'Pre-existing synthetic block: stop without modifying it');
   try{
    const inserted=await rows(await call('/rest/v1/user_blocks',blocker.access_token,write('POST',{blocker_id:blocker.user.id,blocked_id:blocked.user.id})),'Create synthetic block');
    assert.equal(inserted.length,1);
    assert.equal((await rows(await call(base,b.access_token),'Blocked viewer cover metadata')).length,0,'Blocked viewer must not read cover metadata');
    const blockedSign=await sign(first,b.access_token);
    assert.ok([400,401,403,404].includes(blockedSign.status),'Blocked viewer must be denied a new signed URL (HTTP '+blockedSign.status+')');
    await verifySign(first,a.access_token);
   }finally{
    // Exact pair only; preflight plus serialized dedicated staging accounts.
    const removed=await call(filter,blocker.access_token,write('DELETE'));
    assert.equal(removed.ok,true,'Synthetic block cleanup failed');
    assert.equal((await rows(await call(filter,blocker.access_token),'Verify synthetic unblock')).length,0);
   }
   await verifySign(first,b.access_token);
  }
  const guest=await call(base,null);await denied(guest,'Guest metadata visibility denied');
  await denied(await call(base,b.access_token,write('PATCH',{object_path:foreign})),'Non-owner replacement denied');
  await denied(await call(base,b.access_token,write('DELETE')),'Non-owner removal denied');
  await remove(first,b.access_token);await verifySign(first,a.access_token);
  await remove(first,a.access_token);await verifySign(first,a.access_token); // linked files cannot be removed
  assert.equal((await upload(first,a.access_token,true)).ok,false,'Existing object cannot be overwritten');
  const missingReplacement=await call(base+'&object_path=eq.'+encodeURIComponent(first),a.access_token,write('PATCH',{object_path:second}));
  assert.equal(missingReplacement.ok,false,'Metadata cannot replace cover with a nonexistent object');
  assert.equal((await rows(await call(base,a.access_token),'Verify original cover'))[0]?.object_path,first);
  assert.equal((await upload(second,a.access_token)).ok,true,'Owner uploads replacement');
  assert.equal((await rows(await call(base+'&object_path=eq.'+encodeURIComponent(first),a.access_token,write('PATCH',{object_path:second})),'Publish replacement'))[0]?.object_path,second);
  await denied(await call(base+'&object_path=eq.'+encodeURIComponent(first),a.access_token,write('DELETE')),'Stale deletion must affect zero rows');
  assert.equal((await sign(first,b.access_token)).ok,false,'Previous cover no longer signable by viewer');
  assert.equal((await remove(first,a.access_token)).ok,true,'Owner removes obsolete object');
  assert.equal((await sign(first,a.access_token)).ok,false,'Obsolete object deleted');
  assert.equal((await upload(first,a.access_token)).ok,false,'Retired path cannot be uploaded again');
  await verifySign(second,b.access_token);
  assert.equal((await rows(await call(base,a.access_token,write('DELETE')),'Unpublish current cover')).length,1);
  assert.equal((await sign(second,b.access_token)).ok,false,'Removed cover no longer signable by viewer');
  assert.equal((await remove(second,a.access_token)).ok,true,'Owner removes unpublished object');
  assert.equal((await sign(second,a.access_token)).ok,false,'Removed object deleted');
  assert.equal((await upload(second,a.access_token)).ok,false,'Removed path is terminal');
 }finally{
  try{
   if(eventId&&sessions[0]){
    const token=sessions[0].access_token;
    const metadata=await call('/rest/v1/event_cover_photos?event_id=eq.'+encodeURIComponent(eventId),token,write('DELETE'));
    assert.equal(metadata.ok,true,'Fixture metadata cleanup failed');
    if(paths.length){const objects=await call('/storage/v1/object/'+bucket,token,{method:'DELETE',body:JSON.stringify({prefixes:paths})});assert.equal(objects.ok,true,'Fixture Storage cleanup failed');}
    const deleted=await call('/rest/v1/events?id=eq.'+encodeURIComponent(eventId),token,write('DELETE'));
    assert.equal(deleted.ok,true,'Fixture event cleanup failed');
   }
  }finally{await Promise.allSettled(sessions.map(s=>call('/auth/v1/logout?scope=local',s.access_token,{method:'POST'})));}
 }
});
