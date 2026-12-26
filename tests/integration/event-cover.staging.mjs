// Manual staging-only test; requires the event-cover migration and dedicated synthetic accounts.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {coverFixtureConfig,authenticateCoverFixtures} from './staging-config.mjs';
import {COVER_JPEG_BASE64,assertCoverFreshness,assertExpiredCoverUnavailable,withOwnedCoverBlock,lookupOwnedCoverEvent,ownedCoverEventDeletePath,logoutCoverFixtures} from './event-cover-fixture.mjs';
import {inspectJpeg} from '../../supabase/drafts/event-cover-upload/handler.mjs';
const bucket='event-cover-photos';
const jpeg=Buffer.from(COVER_JPEG_BASE64,'base64');
test('event cover ownership, visibility, replacement and removal on isolated staging',async()=>{
 const config=coverFixtureConfig(),{url,key}=config,sessions=[];
 const call=(path,token,options={})=>fetch(url+path,{...options,headers:{apikey:key,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...options.headers},signal:AbortSignal.timeout(15000),redirect:'error'});
 const write=(method,body)=>({method,headers:{Prefer:'return=representation'},...(body?{body:JSON.stringify(body)}:{})});
 const rows=async(r,label)=>{assert.equal(r.ok,true,label+' (HTTP '+r.status+')');const data=await r.json();assert.ok(Array.isArray(data),label+' must return rows');return data;};
 const denied=async(r,label)=>{if(r.ok)assert.equal((await r.json()).length,0,label);else assert.ok([400,401,403,404].includes(r.status),label+' unexpected HTTP '+r.status);};
 let eventId,scope,attempted=false,paths=[],failure;
 const cleanupFailures=[];
 try{
  await authenticateCoverFixtures(config,call,sessions);
  const [a,b]=sessions;
  // Do not create an event if either fixture is already blocked. Otherwise
  // unrelated viewer denials could pass for the wrong authorization reason.
  for(const [owner,peer] of [[a,b],[b,a]]){
   const filter='/rest/v1/user_blocks?blocker_id=eq.'+owner.user.id+'&blocked_id=eq.'+peer.user.id;
   assert.deepEqual(await rows(await call(filter,owner.access_token),'Fixture block preflight'),[],'Pre-existing fixture block; no writes permitted');
  }
  scope=Object.freeze({owner:a.user.id,title:'Synthetic cover '+randomUUID()});
  assert.equal(await lookupOwnedCoverEvent(call,a.access_token,scope),null,'Pre-existing fixture event; no writes permitted');
  attempted=true;
  const created=await rows(await call('/rest/v1/events',a.access_token,write('POST',{organizer_id:scope.owner,title:scope.title,starts_at:new Date(Date.now()+86400000).toISOString(),capacity:4})),'Create fixture event');
  assert(created.length===1&&created[0]?.organizer_id===scope.owner&&created[0]?.title===scope.title,'Unexpected event creation receipt');
  const confirmed=await lookupOwnedCoverEvent(call,a.access_token,scope);
  assert(confirmed&&confirmed===created[0].id,'Event identity not confirmed');
  eventId=confirmed;
  const base='/rest/v1/event_cover_photos?event_id=eq.'+encodeURIComponent(eventId);
  const foreign=eventId+'/'+randomUUID()+'.jpg';
  const obj=path=>'/storage/v1/object/'+bucket+'/'+path;
  const directUpload=(path,token,upsert=false)=>call(obj(path),token,{method:'POST',headers:{'Content-Type':'image/jpeg','x-upsert':String(upsert)},body:jpeg});
  const gateway=(token,bytes=jpeg,origin)=>call('/functions/v1/event-cover-upload',token,{method:'POST',headers:{'Content-Type':'image/jpeg','x-event-id':eventId,...(origin?{Origin:origin}:{})},body:bytes});
  const upload=async token=>{const r=await gateway(token);assert.equal(r.status,201,'Gateway upload failed');const {object_path}=await r.json();assert(typeof object_path==='string'&&object_path.startsWith(eventId+'/')&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/.test(object_path.slice(eventId.length+1)),'Unexpected upload path; cleanup withheld for that path');paths.push(object_path);return object_path;};
  const sign=(path,token,expiresIn=60)=>call('/storage/v1/object/sign/'+bucket+'/'+path,token,{method:'POST',body:JSON.stringify({expiresIn})});
  const read=(token,origin)=>call('/functions/v1/event-cover-read',token,{method:'POST',headers:{'x-event-id':eventId,...(origin?{Origin:origin}:{})},body:'{}'});
  const retire=async(path,token)=>{const r=await call('/rest/v1/rpc/retire_event_cover',token,{method:'POST',body:JSON.stringify({p_path:path})});assert.equal(r.ok,true,'Retirement RPC failed');return r.json();};
  const remove=(path,token)=>call('/storage/v1/object/'+bucket,token,{method:'DELETE',body:JSON.stringify({prefixes:[path]})});
  const verifySign=async(path,token)=>{const r=await read(token);assert.equal(r.ok,true,'Eligible viewer must get gateway signed cover');assert.match(r.headers.get('cache-control')||'',/\bno-store\b/i,'Signed response must not be cached');const {signedURL,object_path}=await r.json();assert.equal(object_path,path);assert.ok(signedURL?.startsWith('/object/sign/'+bucket+'/'+path+'?token='));const jwt=new URL(url+'/storage/v1'+signedURL).searchParams.get('token');const claims=JSON.parse(Buffer.from(jwt.split('.')[1],'base64url').toString('utf8'));assert.ok(claims.exp>Math.floor(Date.now()/1000)&&claims.exp<=Math.floor(Date.now()/1000)+65,'Server-bounded signed URL lifetime');const image=await fetch(url+'/storage/v1'+signedURL,{signal:AbortSignal.timeout(15000),redirect:'error'});assert.equal(image.ok,true);assertCoverFreshness(image.headers,claims.exp);const bytes=new Uint8Array(await image.arrayBuffer());assert.deepEqual(inspectJpeg(bytes),{width:8,height:4,metadata:false},'Gateway delivers bounded baseline JPEG without APP1–APP15/comment metadata');return {url:url+'/storage/v1'+signedURL,expiresAt:claims.exp};};
  assert.equal((await directUpload(foreign,a.access_token)).ok,false,'Owner cannot bypass gateway');
  assert.equal((await gateway(b.access_token)).status,403,'Non-owner gateway upload denied, not an outage');
  assert.ok([401,403].includes((await gateway(null)).status),'Guest gateway upload denied, not an outage');
  // Unknown HTTPS origin must fail before quota reservation or signing.
  const untrustedOrigin='https://cover-untrusted.invalid';
  for(const response of [await gateway(a.access_token,jpeg,untrustedOrigin),await read(a.access_token,untrustedOrigin)]){
   assert.equal(response.status,403,'Unconfigured browser origin denied');
   assert.equal(response.headers.get('access-control-allow-origin'),null,'Unconfigured origin not granted CORS access');
   await response.body?.cancel();
  }
  assert.equal((await gateway(a.access_token,new Uint8Array([1,2,3]))).status,422,'Invalid image rejected');
  const first=await upload(a.access_token);
  assert.equal((await sign(first,b.access_token)).ok,false,'Unpublished photo must remain private');
  assert.equal((await read(b.access_token)).status,404,'Unpublished photo gateway denied');
  assert.equal((await read(null)).ok,false,'Guest gateway denied');
  assert.equal((await sign(first,null)).ok,false,'Anonymous signed URL denied');
  assert.equal((await call('/rest/v1/event_cover_photos',b.access_token,write('POST',{event_id:eventId,object_path:foreign}))).ok,false,'Non-owner metadata denied');
  assert.equal((await rows(await call('/rest/v1/event_cover_photos',a.access_token,write('POST',{event_id:eventId,object_path:first})),'Publish first cover'))[0]?.object_path,first);
  await verifySign(first,b.access_token);
  assert.equal((await sign(first,b.access_token,86400)).ok,false,'Viewer cannot mint long-lived direct signed link');
  assert.equal((await call('/storage/v1/object/authenticated/'+bucket+'/'+first,b.access_token)).ok,false,'Viewer cannot bypass gateway with direct byte read');
  // Actual staging user_blocks policies, not the local synthetic visibility fixture.
  for(const [blocker,blocked] of [[a,b],[b,a]]){
   const issuedBeforeBlock=blocker===a?await verifySign(first,b.access_token):null;
   await withOwnedCoverBlock({call,blocker:blocker.user.id,blocked:blocked.user.id,token:blocker.access_token},async()=>{
    assert.equal((await rows(await call(base,b.access_token),'Blocked viewer cover metadata')).length,0,'Blocked viewer must not read cover metadata');
    const blockedSign=await read(b.access_token);
    assert.ok([400,401,403,404].includes(blockedSign.status),'Blocked viewer cannot obtain a new signed URL (HTTP '+blockedSign.status+')');
    await blockedSign.body?.cancel();
    if(issuedBeforeBlock)await assertExpiredCoverUnavailable(issuedBeforeBlock);
    await verifySign(first,a.access_token);
   });
   await verifySign(first,b.access_token);
  }
  const guest=await call(base,null);await denied(guest,'Guest metadata visibility denied');
  await denied(await call(base,b.access_token,write('PATCH',{object_path:foreign})),'Non-owner replacement denied');
  await denied(await call(base,b.access_token,write('DELETE')),'Non-owner removal denied');
  assert.equal(await retire(first,b.access_token),false,'Foreign retirement denied');
  assert.equal(await retire(first,a.access_token),false,'Linked cover cannot be retired');
  await remove(first,b.access_token);await verifySign(first,a.access_token);
  await remove(first,a.access_token);await verifySign(first,a.access_token); // linked files cannot be removed
  assert.equal((await directUpload(first,a.access_token,true)).ok,false,'Existing object cannot be overwritten');
  const second=await upload(a.access_token);
  assert.equal((await rows(await call(base+'&object_path=eq.'+encodeURIComponent(first),a.access_token,write('PATCH',{object_path:second})),'Publish replacement'))[0]?.object_path,second);
  await denied(await call(base+'&object_path=eq.'+encodeURIComponent(first),a.access_token,write('DELETE')),'Stale deletion must affect zero rows');
  assert.equal((await sign(first,b.access_token)).ok,false,'Previous cover no longer signable by viewer');
  await remove(first,a.access_token);assert.equal((await sign(first,a.access_token)).ok,true,'Unretired object cannot be deleted'); // owner direct access remains for management
  assert.equal(await retire(first,a.access_token),true,'Owner retires obsolete object');
  assert.equal((await call(base,a.access_token,write('PATCH',{object_path:first}))).ok,false,'Retired path cannot be published again');
  assert.equal((await remove(first,a.access_token)).ok,true,'Owner removes obsolete object');
  assert.equal((await directUpload(first,a.access_token)).ok,false,'Retired object path cannot be reused');
  assert.equal((await sign(first,a.access_token)).ok,false,'Obsolete object deleted');
  await verifySign(second,b.access_token);
  assert.equal((await rows(await call(base,a.access_token,write('DELETE')),'Unpublish current cover')).length,1);
  assert.equal((await read(b.access_token)).status,404,'Removed cover denied by gateway');
  assert.equal((await sign(second,b.access_token)).ok,false,'Removed cover no longer signable by viewer');
  assert.equal(await retire(second,a.access_token),true,'Owner retires unpublished object');
  assert.equal((await remove(second,a.access_token)).ok,true,'Owner removes unpublished object');
  assert.equal((await sign(second,a.access_token)).ok,false,'Removed object deleted');
 }catch(e){failure=e;}
 finally{
  try{
   if(attempted&&sessions[0]){
    const token=sessions[0].access_token;
    // Reconcile a lost or malformed POST receipt by the independent nonce;
    // never remove an event whose current owner/title no longer matches.
    const owned=await lookupOwnedCoverEvent(call,token,scope);
    assert(!eventId||owned===eventId,'Fixture event ownership changed; cleanup withheld');
    if(owned){
     const metadata=await call('/rest/v1/event_cover_photos?event_id=eq.'+encodeURIComponent(owned),token,write('DELETE'));
     assert.equal(metadata.ok,true,'Fixture metadata cleanup failed');
     for(const p of paths){
      assert(p.startsWith(owned+'/'),'Unexpected cleanup path');
      const claim=await call('/rest/v1/rpc/retire_event_cover',token,{method:'POST',body:JSON.stringify({p_path:p})});assert.equal(claim.ok,true,'Fixture retirement failed');
     }
     if(paths.length){const objects=await call('/storage/v1/object/'+bucket,token,{method:'DELETE',body:JSON.stringify({prefixes:paths})});assert.equal(objects.ok,true,'Fixture Storage cleanup failed');}
     const deleted=await rows(await call(ownedCoverEventDeletePath(scope,owned),token,write('DELETE')),'Fixture event cleanup');
     assert(deleted.length===1&&deleted[0]?.id===owned&&deleted[0]?.organizer_id===scope.owner&&deleted[0]?.title===scope.title,'Exact fixture event deletion not confirmed');
     assert.equal(await lookupOwnedCoverEvent(call,token,scope),null,'Fixture event remains after cleanup');
    }
   }
  }catch(e){cleanupFailures.push(e);}
  try{await logoutCoverFixtures(call,sessions);}catch(e){cleanupFailures.push(e);}
 }
 if(failure||cleanupFailures.length)throw new AggregateError([...(failure?[failure]:[]),...cleanupFailures],'Hosted cover acceptance failed');
});
