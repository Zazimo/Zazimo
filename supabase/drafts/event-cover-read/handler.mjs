import {requireIndependentCoverUrl,waitForCoverOperation} from '../_shared/event-cover-staging.mjs';
// Staging-only read gateway: viewers cannot choose the path or URL lifetime.
export const COVER_TTL_SECONDS=60;
export const READ_TIMEOUT_MS=10000;
export const MAX_READ_JSON_BYTES=128*1024;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SUFFIX=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/;
const validPath=(path,id)=>typeof path==='string'&&path.startsWith(id+'/')&&SUFFIX.test(path.slice(id.length+1));
const bucket='event-cover-photos';
// Discard bodies that are never parsed, without waiting on upstream cleanup.
function discardResponse(response){
 void response.body?.cancel().catch(()=>{});
}
export function createReadHandler({baseUrl,anonKey,serviceKey,origins,request=fetch,now=()=>performance.now(),wallNow=()=>Date.now()}){
 requireIndependentCoverUrl(baseUrl);
 if(typeof anonKey!=='string'||!anonKey||typeof serviceKey!=='string'||!serviceKey||anonKey===serviceKey)throw Error('Server configuration missing');
 if(!Array.isArray(origins)||origins.some(x=>typeof x!=='string'||!/^https:\/\//.test(x)||new URL(x).origin!==x))throw Error('Exact HTTPS origins required');
 const allowed=new Set(origins);
 return async req=>{
  const origin=req.headers.get('origin');
  const headers={'Cache-Control':'private, no-store','Vary':'Origin'};
  if(origin&&allowed.has(origin))Object.assign(headers,{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info, x-event-id'});
  const reply=(status,message)=>Response.json({message},{status,headers});
  if(origin&&!allowed.has(origin))return reply(403,'origin_not_allowed');
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
  if(req.method!=='POST')return reply(405,'method_not_allowed');
  const authorization=req.headers.get('authorization')||'';
  if(!/^Bearer [^\s]+$/.test(authorization)||authorization.length>8192)return reply(401,'authentication_required');
  const eventId=req.headers.get('x-event-id')||'';
  if(!UUID.test(eventId))return reply(400,'invalid_event');
  // The request body is never used: no user-supplied path, TTL or identity.
  try{
   // One end-to-end upstream deadline, including both metadata checks. A
   // disconnected caller must not keep the authorization/signing chain alive.
   const deadline=now()+READ_TIMEOUT_MS,wallDeadline=wallNow()+READ_TIMEOUT_MS;
   const signal=AbortSignal.any([req.signal,AbortSignal.timeout(READ_TIMEOUT_MS)]);
   // A resolved response or synchronous JSON work can delay timer delivery.
   // A suspended runtime may pause the monotonic clock. Either clock may expire the budget.
   const ensureActive=()=>{if(signal.aborted||now()>=deadline||wallNow()>=wallDeadline)throw Error('Read interrupted');};
   const fetchInternal=async(path,options)=>{
    ensureActive();
    const response=await waitForCoverOperation(signal,()=>request(baseUrl+path,{...options,redirect:'error',signal}),discardResponse);
    try{ensureActive();}catch(e){discardResponse(response);throw e;}
    if(!response.ok)discardResponse(response);
    return response;
   };
   // Bound actual decoded response bytes, not just Content-Length (which
   // may be absent or describe compressed bytes). None of these five
   // endpoints needs a large payload; fail closed on unexpected bodies.
   const readJson=async response=>{
    // The deadline may expire between receiving headers and taking the reader.
    try{ensureActive();}catch(e){discardResponse(response);throw e;}
    if(!response.body)throw Error('Missing response body');
    const reader=response.body.getReader();
    const bytes=new Uint8Array(MAX_READ_JSON_BYTES);
    let used=0,complete=false;
    try{
     const declared=response.headers.get('content-length');
     if(declared!==null&&Number(declared)>MAX_READ_JSON_BYTES)throw Error('Response too large');
     while(true){
      ensureActive();
      const {done,value}=await waitForCoverOperation(signal,()=>reader.read());
      ensureActive();
      if(done){complete=true;break;}
      if(!(value instanceof Uint8Array)||value.byteLength>bytes.length-used)throw Error('Response too large');
      bytes.set(value,used);used+=value.byteLength;
     }
     const parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,used)));
     ensureActive();
     return parsed;
    }finally{
     if(!complete)void reader.cancel().catch(()=>{});
     reader.releaseLock();
    }
   };
   // Both metadata reads must request current authorization, not a cached grant.
   const userHeaders={apikey:anonKey,Authorization:authorization,'Cache-Control':'no-cache, no-store'};
   const auth=await fetchInternal('/auth/v1/user',{method:'GET',headers:userHeaders});
   if(auth.status===401||auth.status===403)return reply(401,'authentication_required');
   if(!auth.ok)return reply(503,'cover_unavailable');
   const user=await readJson(auth);
   // Do not coerce malformed Auth JSON (e.g. a one-element UUID array).
   // An absent anonymous flag remains compatible with older Auth responses.
   if(typeof user?.id!=='string'||!UUID.test(user.id)||user.role!=='authenticated'||
      (user.is_anonymous!==undefined&&user.is_anonymous!==false))return reply(401,'authentication_required');
   // A global per-account reservation protects signing/metadata work across
   // isolates. Count missing/blocked event attempts too, and fail closed.
   const serviceHeaders={apikey:serviceKey,Authorization:'Bearer '+serviceKey,'Content-Type':'application/json'};
   const reservation=await fetchInternal('/rest/v1/rpc/reserve_event_cover_read',{method:'POST',headers:serviceHeaders,body:JSON.stringify({p_user_id:user.id})});
   if(!reservation.ok)return reply(503,'cover_unavailable');
   const permitted=await readJson(reservation);
   if(permitted===false){headers['Retry-After']='60';headers['Access-Control-Expose-Headers']='Retry-After';return reply(429,'cover_read_limit');}
   if(permitted!==true)return reply(503,'cover_unavailable');
   const metadata=async()=>{
    // Use the caller JWT, not the service key. Existing event RLS checks blocks
    // and the cover policy excludes group activities.
    const result=await fetchInternal('/rest/v1/event_cover_photos?event_id=eq.'+eventId+'&select=object_path&limit=1',{method:'GET',headers:userHeaders});
    if(result.status===401||result.status===403)return null;
    if(!result.ok)throw Error('Metadata unavailable');
    const rows=await readJson(result);
    if(!Array.isArray(rows)||rows.length>1)throw Error('Invalid metadata response');
    if(!rows.length)return null;
    if(!validPath(rows[0]?.object_path,eventId))throw Error('Invalid object path');
    return rows[0].object_path;
   };
   const path=await metadata();
   if(!path)return reply(404,'cover_not_found');
   const signed=await fetchInternal('/storage/v1/object/sign/'+bucket+'/'+path,{method:'POST',headers:serviceHeaders,body:JSON.stringify({expiresIn:COVER_TTL_SECONDS})});
   if(!signed.ok)return reply(503,'cover_unavailable');
   const {signedURL}=await readJson(signed);
   const prefix='/object/sign/'+bucket+'/'+path+'?token=';
   if(typeof signedURL!=='string'||!signedURL.startsWith(prefix)||!/^[A-Za-z0-9._~-]{1,8192}$/.test(signedURL.slice(prefix.length)))return reply(503,'cover_unavailable');
   // Narrow the in-flight block/replacement race. A link already delivered
   // remains valid until Storage expiry; this is not instant revocation.
   if(await metadata()!==path)return reply(404,'cover_not_found');
   ensureActive();
   return Response.json({object_path:path,signedURL},{status:200,headers});
  }catch{return reply(503,'cover_unavailable');}
 };
}
