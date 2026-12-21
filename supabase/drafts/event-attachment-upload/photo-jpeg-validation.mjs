// Staging-only original JPEG validation. No upload/publication route calls this.
// Same pinned codec as the reviewed activity-cover candidate. It is not a
// sandbox, malware scan, metadata sanitizer or hard CPU/memory guarantee.
// https://app.unpkg.com/jpeg-js@0.4.4/files/README.md
import jpeg from "npm:jpeg-js@0.4.4";
import { inspectAttachmentPhoto } from "./photo-preflight.mjs";

// Conservative experimental decoder ceilings, not active product limits.
// Reassess on a real isolated worker before enabling high-resolution photos.
const MAX_PIXELS=8_000_000;
const MAX_MEMORY_MIB=64;
const MAX_CHUNKS=1024;
const positiveInt=n=>Number.isSafeInteger(n)&&n>0;

// Call only on a private request-owned byte buffer. Never use a successful
// decode to authorize publication; membership and immutable object binding
// must be checked separately. Do not return decoded pixels or metadata.
export function validateOriginalJpeg(bytes,{limits,memoryMiB,deadline,signal,now=()=>performance.now()}={}){
 if(!limits||!positiveInt(limits.maxPixels)||limits.maxPixels>MAX_PIXELS||
    !positiveInt(limits.maxChunks)||limits.maxChunks>MAX_CHUNKS||
    !positiveInt(memoryMiB)||memoryMiB>MAX_MEMORY_MIB||
    typeof now!=="function"||!Number.isFinite(deadline))throw Error("photo_decode_limits");
 const active=()=>{
  const time=now();
  if(signal?.aborted||!Number.isFinite(time)||time>=deadline)throw Error("photo_decode_timeout");
 };
 active();
 const expected=inspectAttachmentPhoto(bytes,"image/jpeg",limits);
 active();
 // Isolate decoder input from original bytes; do not re-encode or discard
 // metadata from the original. The decoder's approximate allocation limit
 // excludes the original/copy. Do not run multiple decodes concurrently on
 // an unbounded gateway.
 let decoded;
 try{
  decoded=jpeg.decode(new Uint8Array(bytes),{
   useTArray:true,formatAsRGBA:true,tolerantDecoding:false,
   maxResolutionInMP:limits.maxPixels/1_000_000,maxMemoryUsageInMB:memoryMiB
  });
 }catch{
  active();
  throw Error("photo_decode_invalid");
 }
 // Synchronous work may delay a timeout event. A late successful decode
 // is never a successful validation. A worker-level hard deadline is still
 // required; this function cannot interrupt synchronous codec execution.
 active();
 if(decoded?.width!==expected.width||decoded?.height!==expected.height||
    !(decoded.data instanceof Uint8Array)||decoded.data.byteLength!==expected.width*expected.height*4)
  throw Error("photo_decode_invalid");
 return expected;
}
