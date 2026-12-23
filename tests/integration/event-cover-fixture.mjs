import assert from 'node:assert/strict';
// Synthetic 8x4 baseline JPEG; no user photos or metadata.
export const COVER_JPEG_BASE64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAEAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDMooor7M+MP//Z';

// Shared by real local Storage and manual hosted acceptance. Do not log bearer links.
export function assertCoverFreshness(headers,expiresAt){
 assert.ok(Number.isFinite(expiresAt),'Finite signed token expiry required');
  // Signed response expiry, rather than upload metadata alone, governs a
  // delivered URL. Reject an advertised positive freshness beyond its token.
  const expiry=headers.get('expires');
  if(expiry!==null){const httpExpiresAt=Date.parse(expiry);assert.ok(Number.isFinite(httpExpiresAt)&&httpExpiresAt<=expiresAt*1000+1000,'HTTP expiry cannot outlive signed token');}
  const cache=headers.get('cache-control')||'';
  // This is a conservative release gate, not a general HTTP cache parser.
  // Never mistake field-qualified no-cache or a quoted extension value for
  // a prohibition on reuse of the entire image. Reject ambiguous directives.
  const directives=new Map();
  for(const raw of cache.split(',')){
   const part=raw.trim();
   if(!part)continue;
   const match=/^([a-z][a-z0-9-]*)(?:\s*=\s*(?:"([0-9]+)"|([0-9]+)))?$/i.exec(part);
   assert.ok(match,'Ambiguous cache directive');
   const name=match[1].toLowerCase(),value=match[2]??match[3];
   assert.ok(!directives.has(name),'Duplicate cache directive');
   const seconds=['max-age','s-maxage','stale-while-revalidate','stale-if-error'].includes(name);
   assert.ok(seconds ? value!==undefined&&Number.isSafeInteger(Number(value)) :
    ['private','public','no-cache','no-store','must-revalidate','proxy-revalidate','immutable','no-transform'].includes(name)&&value===undefined,
    'Unsupported cache directive');
   directives.set(name,value===undefined?null:Number(value));
  }
  assert.ok(!(directives.has('private')&&directives.has('public')),'Conflicting cache directives');
  for(const name of ['stale-while-revalidate','stale-if-error']){
   assert.ok((directives.get(name)??0)===0,'Stale cache reuse cannot outlive signed token');
  }
  if(!directives.has('no-cache')&&!directives.has('no-store')){
   const date=Date.parse(headers.get('date')||'');
   const maxAges=['max-age','s-maxage'].filter(name=>directives.has(name)).map(name=>directives.get(name));
   if(maxAges.length)assert.ok(Number.isFinite(date),'Valid HTTP Date required for cache freshness');
   for(const age of maxAges)assert.ok(date+age*1000<=expiresAt*1000+2000,'HTTP cache freshness cannot outlive signed token');
   assert.ok(expiry!==null||maxAges.length>0,'Signed object must have an explicit cache freshness bound');
  }
 }

export async function assertExpiredCoverUnavailable(link){
 const delay=Math.max(0,link.expiresAt*1000-Date.now()+3000);
 assert.ok(delay<=70000,'Expiry verification wait must stay bounded');
 await new Promise(resolve=>setTimeout(resolve,delay));
 // Reuse the exact URL; no cache-busting query parameter or special request header.
 const response=await fetch(link.url,{redirect:'error',signal:AbortSignal.timeout(15000)});
 try{assert.ok([400,401,403,404].includes(response.status),'Expired signed URL must be denied (HTTP '+response.status+')');}
 finally{await response.body?.cancel();}
}


// Only remove the exact block this test conclusively created. A failed or
// ambiguous POST (including a lost response) must never delete a block that
// existed independently. Preserve the server's full timestamp precision.
export async function withOwnedCoverBlock({call,blocker,blocked,token},exercise){
 const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
 assert.ok(uuid.test(blocker)&&uuid.test(blocked)&&blocker!==blocked&&typeof token==='string'&&token,'Distinct fixture identities required');
 const root='/rest/v1/user_blocks';
 const filter=root+'?blocker_id=eq.'+encodeURIComponent(blocker)+'&blocked_id=eq.'+encodeURIComponent(blocked);
 const getRows=async(response,label)=>{
  assert.equal(response.ok,true,label+' (HTTP '+response.status+')');
  const data=await response.json();
  assert.ok(Array.isArray(data),label+' must return rows');
  return data;
 };
 const samePair=row=>row?.blocker_id===blocker&&row?.blocked_id===blocked;
 const validStamp=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)&&Number.isFinite(Date.parse(value));
 const before=await getRows(await call(filter,token),'Synthetic block preflight');
 assert.equal(before.length,0,'Pre-existing synthetic block: stop without modifying it');
 // A lost response can leave a test-owned block, but deleting by pair alone
 // would be unsafe. Stop with a clear gate failure for manual reconciliation.
 let inserted;
 try{
  inserted=await getRows(await call(root,token,{method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify({blocker_id:blocker,blocked_id:blocked})}),'Create synthetic block');
  assert.ok(inserted.length===1&&samePair(inserted[0])&&validStamp(inserted[0].created_at));
 }catch{
  throw Error('Synthetic block insertion unconfirmed; cleanup withheld, reconcile staging fixture before retry');
 }
 const stamp=inserted[0].created_at;
 try{
  return await exercise();
 }finally{
  const exact=filter+'&created_at=eq.'+encodeURIComponent(stamp);
  const removed=await getRows(await call(exact,token,{method:'DELETE',headers:{Prefer:'return=representation'}}),'Remove owned synthetic block');
  assert.ok(removed.length===1&&samePair(removed[0])&&removed[0].created_at===stamp,'Owned block cleanup not confirmed; no broader deletion attempted');
  assert.equal((await getRows(await call(filter,token),'Verify synthetic unblock')).length,0,'Another block is present; left untouched');
 }
}
