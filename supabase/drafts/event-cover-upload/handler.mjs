import {requireIndependentCoverUrl,waitForCoverOperation} from '../_shared/event-cover-staging.mjs';
// Portable, dependency-injected handler for a staging-only Edge Function draft.
export const MAX_BYTES=2*1024*1024;
export const MAX_SIDE=1024;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SUFFIX=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/;
const validPath=(path,id)=>typeof path==='string'&&path.startsWith(id+'/')&&SUFFIX.test(path.slice(id.length+1));
const fail=()=>{throw Error('Invalid JPEG')};
// Inspect dimensions before decoding to bound memory. This is not a substitute
// for full decoding. Browser canvas outputs baseline JPEG; other encodings are
// intentionally outside this beta gateway's accepted input format.
export function inspectJpeg(bytes){
 if(!(bytes instanceof Uint8Array)||bytes.length<12||bytes.length>MAX_BYTES||
    bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217)fail();
 // Walk every scan, not only the first SOS: malformed component references
 // and sampling factors must not enter the decoder, and an early EOI must
 // not hide appended data or metadata from the canonical-output check.
 let pos=2,frame=null,components=null,metadata=false,inScan=false;
 let restartInterval=0,restarts=0,expectedRestarts=0,hasEntropy=false,maxH=1,maxV=1;
 const scanned=new Set(),quantization=new Set(),huffman=new Set();
 while(pos<bytes.length){
  if(inScan)while(pos<bytes.length&&bytes[pos]!==255){hasEntropy=true;pos++;}
  if(pos>=bytes.length||bytes[pos++]!==255)fail();
  while(pos<bytes.length&&bytes[pos]===255)pos++;
  if(pos>=bytes.length)fail();
  const marker=bytes[pos++];
  if(inScan&&marker===0){hasEntropy=true;continue;}
  if(inScan&&marker>=208&&marker<=215){
   // Restart markers must follow the declared MCU interval and cycle RST0–7.
   // Reject an empty segment, a missing DRI, or extra/out-of-order markers.
   if(!hasEntropy||restarts>=expectedRestarts||marker!==208+(restarts%8))fail();
   restarts++;hasEntropy=false;continue;
  }
  if(inScan&&(!hasEntropy||restarts!==expectedRestarts))fail();
  inScan=false;
  if(marker===217){
   if(!frame||scanned.size!==components.size||pos!==bytes.length)fail();
   return {...frame,metadata};
  }
  if(marker===216||marker===0||marker===1||(marker>=208&&marker<=215)||pos+2>bytes.length)fail();
  const length=bytes[pos]*256+bytes[pos+1],end=pos+length;
  if(length<2||end>bytes.length-2)fail();
  if(marker===192){
   if(frame||length<8||bytes[pos+2]!==8)fail();
   const height=bytes[pos+3]*256+bytes[pos+4],width=bytes[pos+5]*256+bytes[pos+6],count=bytes[pos+7];
   if(!width||!height||width>MAX_SIDE||height>MAX_SIDE||![1,3].includes(count)||length!==8+3*count)fail();
   components=new Map();
   for(let i=pos+8;i<end;i+=3){
    const id=bytes[i],h=bytes[i+1]>>4,v=bytes[i+1]&15;
    if(components.has(id)||h<1||h>4||v<1||v>4||bytes[i+2]>3)fail();
    components.set(id,{h,v,blocks:h*v,quantization:bytes[i+2]});
    maxH=Math.max(maxH,h);maxV=Math.max(maxV,v);
   }
   frame={width,height};
  }else if(marker===218){
   if(!frame||length<6)fail();
   const count=bytes[pos+2];
   if(count<1||count>components.size||length!==6+2*count)fail();
   let blocks=0,single=null;
   for(let i=pos+3;i<pos+3+2*count;i+=2){
    const id=bytes[i],tables=bytes[i+1];
    if(!components.has(id)||scanned.has(id)||(tables>>4)>3||(tables&15)>3)fail();
    const component=components.get(id);
    if(!quantization.has(component.quantization)||!huffman.has(tables>>4)||!huffman.has(16+(tables&15)))fail();
    scanned.add(id);blocks+=component.blocks;single=component;
   }
   // Sequential baseline scans encode each component once with these
   // spectral parameters; interleaved MCUs are bounded to ten blocks.
   if((count>1&&blocks>10)||bytes[end-3]!==0||bytes[end-2]!==63||bytes[end-1]!==0)fail();
   const mcus=count===1?
    Math.ceil(frame.width*single.h/(8*maxH))*Math.ceil(frame.height*single.v/(8*maxV)):
    Math.ceil(frame.width/(8*maxH))*Math.ceil(frame.height/(8*maxV));
   expectedRestarts=restartInterval?Math.floor((mcus-1)/restartInterval):0;
   restarts=0;hasEntropy=false;inScan=true;
  }else if(marker===219){
   // Baseline JPEG uses 8-bit, nonzero quantizers. Parse each complete
   // table before passing attacker-controlled bytes to the codec.
   if(length<67)fail();
   for(let i=pos+2;i<end;){
    const table=bytes[i++];
    if(table>3||i+64>end)fail();
    for(let j=0;j<64;j++)if(bytes[i+j]===0)fail();
    i+=64;quantization.add(table);
   }
  }else if(marker===196){
   // Check canonical prefix-code capacity and symbol payload bounds.
   // An all-ones code is forbidden in JPEG; leave at least one free slot.
   if(length<20)fail();
   for(let i=pos+2;i<end;){
    const table=bytes[i++];
    if((table>>4)>1||(table&15)>3||i+16>end)fail();
    let symbols=0,slots=1;
    for(let j=0;j<16;j++){
     const count=bytes[i++];symbols+=count;slots=2*slots-count;
     if(slots<=0)fail();
    }
    if(!symbols||symbols>256||i+symbols>end)fail();
    for(let j=0;j<symbols;j++){
     const symbol=bytes[i+j],size=symbol&15;
     if(table<16?symbol>11:(symbol!==0&&symbol!==240&&(size<1||size>10)))fail();
    }
    i+=symbols;huffman.add(table);
   }
  }else if(marker===221){
   if(length!==4)fail();
   restartInterval=bytes[pos+2]*256+bytes[pos+3];
  }else if(marker!==254&&!(marker>=224&&marker<=239))fail();
  if((marker>=225&&marker<=239)||marker===254)metadata=true;
  pos=end;
 }
 fail();
}
export function canonicalizeJpeg(bytes,codec){
 const expected=inspectJpeg(bytes);
 const decoded=codec.decode(bytes,{useTArray:true,formatAsRGBA:true,tolerantDecoding:false,maxResolutionInMP:1.05,maxMemoryUsageInMB:64});
 if(decoded?.width!==expected.width||decoded?.height!==expected.height||
    !(decoded.data instanceof Uint8Array)||decoded.data.length!==decoded.width*decoded.height*4)fail();
 // Never pass decoder metadata (EXIF, ICC, comments) to the encoder.
 const output=codec.encode({width:decoded.width,height:decoded.height,data:decoded.data},82)?.data;
 if(!(output instanceof Uint8Array))fail();
 const final=inspectJpeg(output);
 if(final.width!==expected.width||final.height!==expected.height||final.metadata)fail();
 return Uint8Array.from(output);
}
class RequestError extends Error{constructor(status,code){super(code);this.status=status;}}
// Bound both bytes and total read time: a trickle upload must not keep an
// authenticated worker and its quota reservation alive indefinitely.
export const BODY_TIMEOUT_MS=10000;
export const REQUEST_TIMEOUT_MS=30000;
export const MAX_UPLOAD_JSON_BYTES=128*1024;
// Discard bodies that are never parsed, without waiting on upstream cleanup.
function discardResponse(response){
 void response.body?.cancel().catch(()=>{});
}
async function boundedBody(req,timeoutMs,signal,now,requestDeadline,wallNow,requestWallDeadline){
 const length=req.headers.get('content-length');
 if(length!==null&&(!/^\d+$/.test(length)||Number(length)<1))throw new RequestError(400,'invalid_length');
 if(length!==null&&Number(length)>MAX_BYTES)throw new RequestError(413,'image_too_large');
 if(!req.body)throw new RequestError(400,'image_required');
 const reader=req.body.getReader(),out=new Uint8Array(MAX_BYTES);
 const bodyDeadline=Math.min(now()+timeoutMs,requestDeadline);
 const wallBodyDeadline=Math.min(wallNow()+timeoutMs,requestWallDeadline);
 let used=0, timer, rejectDeadline, stopped=false;
 const deadline=new Promise((_,reject)=>{rejectDeadline=reject;});
 const abort=()=>rejectDeadline(req.signal.aborted?new RequestError(400,'upload_interrupted'):new RequestError(408,'upload_timeout'));
 timer=setTimeout(()=>rejectDeadline(new RequestError(408,'upload_timeout')),timeoutMs);
 signal.addEventListener('abort',abort,{once:true});
 // A stream of immediately resolved reads can delay timer callbacks. Enforce
 // both clock budgets at every read boundary, including the final EOF.
 const ensureBodyActive=()=>{
  if(stopped||req.signal.aborted)throw new RequestError(400,'upload_interrupted');
  if(signal.aborted||now()>=bodyDeadline||wallNow()>=wallBodyDeadline)throw new RequestError(408,'upload_timeout');
 };
 const readAll=async()=>{
  while(!stopped){
   ensureBodyActive();
   const {done,value}=await reader.read();
   ensureBodyActive();
   if(done)break;
   if(!(value instanceof Uint8Array)||value.length>MAX_BYTES-used)throw new RequestError(413,'image_too_large');
   if(length!==null&&value.length>Number(length)-used)throw new RequestError(400,'invalid_length');
   out.set(value,used);used+=value.length;
  }
  if(!used||(length!==null&&Number(length)!==used))throw new RequestError(400,'invalid_length');
  return out.subarray(0,used);
 };
 try{
  if(signal.aborted)abort();
  // One race per upload, not per chunk: tiny chunks cannot accumulate
  // a separate listener on the deadline promise for every read.
  return await Promise.race([deadline,readAll()]);
 }catch(e){
  // Do not await underlying cancel: a hostile stream could stall cleanup too.
  stopped=true;
  void reader.cancel().catch(()=>{});
  if(e instanceof RequestError)throw e;
  throw new RequestError(400,'upload_interrupted');
 }finally{
  clearTimeout(timer);
  signal.removeEventListener('abort',abort);
  reader.releaseLock();
 }
}
export function createHandler({baseUrl,anonKey,serviceKey,origins,codec,request=fetch,bodyTimeoutMs=BODY_TIMEOUT_MS,requestTimeoutMs=REQUEST_TIMEOUT_MS,now=()=>performance.now(),wallNow=()=>Date.now()}){
 requireIndependentCoverUrl(baseUrl);
 if(typeof anonKey!=='string'||!anonKey||typeof serviceKey!=='string'||!serviceKey||anonKey===serviceKey)throw Error('Server configuration missing');
 if(!Array.isArray(origins)||origins.some(x=>typeof x!=='string'||!/^https:\/\//.test(x)||new URL(x).origin!==x))throw Error('Exact HTTPS origins required');
 if(!Number.isInteger(bodyTimeoutMs)||bodyTimeoutMs<1||bodyTimeoutMs>BODY_TIMEOUT_MS)throw Error('Invalid upload timeout');
 if(!Number.isInteger(requestTimeoutMs)||requestTimeoutMs<1||requestTimeoutMs>REQUEST_TIMEOUT_MS)throw Error('Invalid request timeout');
 const allowed=new Set(origins);
 const serviceHeaders={apikey:serviceKey,Authorization:'Bearer '+serviceKey};
 return async req=>{
  const origin=req.headers.get('origin');
  const headers={'Cache-Control':'no-store','Vary':'Origin'};
  if(origin&&allowed.has(origin))Object.assign(headers,{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info, x-event-id'});
  const reply=(status,message,extra={})=>Response.json({message,...extra},{status,headers});
  if(origin&&!allowed.has(origin))return reply(403,'origin_not_allowed');
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
  if(req.method!=='POST')return reply(405,'method_not_allowed');
  const authorization=req.headers.get('authorization')||'';
  if(!/^Bearer [^\s]+$/.test(authorization)||authorization.length>8192)return reply(401,'authentication_required');
  const eventId=req.headers.get('x-event-id')||'';
  if(!UUID.test(eventId))return reply(400,'invalid_event');
  if(req.headers.get('content-type')!=='image/jpeg'||!['','identity'].includes(req.headers.get('content-encoding')||''))return reply(415,'jpeg_required');
  const declared=req.headers.get('content-length');
  if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)<1))return reply(400,'invalid_length');
  if(declared!==null&&Number(declared)>MAX_BYTES)return reply(413,'image_too_large');
  const deadline=now()+requestTimeoutMs,wallDeadline=wallNow()+requestTimeoutMs;
  const signal=AbortSignal.any([req.signal,AbortSignal.timeout(requestTimeoutMs)]);
  // Synchronous JPEG decoding/encoding can delay the timeout event itself.
  // Check both clocks before dispatching any subsequent write, even after suspension.
  const ensureActive=()=>{if(req.signal.aborted)throw new RequestError(400,'upload_interrupted');if(signal.aborted||now()>=deadline||wallNow()>=wallDeadline)throw new RequestError(408,'upload_timeout');};
  const fetchInternal=async(path,options,discardBody=false)=>{
   ensureActive();
   const response=await waitForCoverOperation(signal,()=>request(baseUrl+path,{...options,redirect:'error',signal}),discardResponse);
   try{ensureActive();}catch(e){discardResponse(response);throw e;}
   if(discardBody||!response.ok)discardResponse(response);
   return response;
  };
  // Auth and reservation responses are small. Bound decoded bytes before
  // parsing, even if Content-Length is missing or describes compressed data.
  const readJson=async response=>{
   // The deadline may expire between receiving headers and taking the reader.
   try{ensureActive();}catch(e){discardResponse(response);throw e;}
   if(!response.body)throw Error('Missing response body');
   const reader=response.body.getReader(),bytes=new Uint8Array(MAX_UPLOAD_JSON_BYTES);
   let used=0,complete=false;
   try{
    const declared=response.headers.get('content-length');
    if(declared!==null&&Number(declared)>bytes.length)throw Error('Response too large');
    while(true){
     ensureActive();
     const {done,value}=await waitForCoverOperation(signal,()=>reader.read());
     ensureActive();
     if(done){complete=true;break;}
     if(!(value instanceof Uint8Array)||value.byteLength>bytes.length-used)throw Error('Response too large');
     bytes.set(value,used);used+=value.byteLength;
    }
    const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,used)));
    ensureActive();
    return value;
   }finally{
    if(!complete)void reader.cancel().catch(()=>{});
    reader.releaseLock();
   }
  };
  try{
   // Supabase Auth verifies the bearer token. Ignore any identity in request data.
   const auth=await fetchInternal('/auth/v1/user',{method:'GET',headers:{apikey:anonKey,Authorization:authorization,'Cache-Control':'no-cache, no-store'}});
   if(auth.status===401||auth.status===403)return reply(401,'authentication_required');
   if(!auth.ok)return reply(503,'authentication_unavailable');
   const user=await readJson(auth);
   // Do not coerce malformed Auth JSON (e.g. a one-element UUID array).
   // An absent anonymous flag remains compatible with older Auth responses.
   if(typeof user?.id!=='string'||!UUID.test(user.id)||user.role!=='authenticated'||
      (user.is_anonymous!==undefined&&user.is_anonymous!==false))return reply(401,'authentication_required');
   // The service-only RPC verifies current ownership, non-group scope and an
   // atomic per-account quota before we allocate or decode any image bytes.
   const reserved=await fetchInternal('/rest/v1/rpc/reserve_event_cover_upload',{method:'POST',headers:{...serviceHeaders,'Content-Type':'application/json'},body:JSON.stringify({p_user_id:user.id,p_event_id:eventId})});
   if(!reserved.ok)return reply(503,'upload_unavailable');
   const path=await readJson(reserved);
   if(path===null)return reply(403,'upload_not_allowed_or_limit');
   if(!validPath(path,eventId))return reply(503,'upload_unavailable');
   const bytes=await boundedBody(req,bodyTimeoutMs,signal,now,deadline,wallNow,wallDeadline);
   ensureActive();
   let canonical;
   try{canonical=canonicalizeJpeg(bytes,codec);}catch{ensureActive();return reply(422,'invalid_jpeg');}
   ensureActive();
   // No client Storage write rights, no upsert, no public bucket, no metadata.
   // Explicitly request no retention by HTTP caches for the stored object;
   // do not forward caller cache directives. Signed GET expiry is governed
   // separately by Storage and must be verified in the target environment.
   const saved=await fetchInternal('/storage/v1/object/event-cover-photos/'+path,{method:'POST',headers:{...serviceHeaders,'Content-Type':'image/jpeg','Cache-Control':'private, no-store','x-upsert':'false'},body:canonical},true);
   // Body disposal and the async return from fetchInternal can cross the deadline.
   // A dispatched Storage write may have committed; never hand off its path on abort.
   ensureActive();
   if(!saved.ok)return reply(503,'upload_unavailable');
   // Publication remains a separate owner-checked compare-and-set operation;
   // an account/ownership change or lost response leaves only a private orphan.
   return Response.json({object_path:path},{status:201,headers});
  }catch(e){if(req.signal.aborted)return reply(400,'upload_interrupted');if(signal.aborted||now()>=deadline||wallNow()>=wallDeadline)return reply(408,'upload_timeout');if(e instanceof RequestError)return reply(e.status,e.message);return reply(503,'upload_unavailable');}
 };
}
