// Staging-only WebP frame validation orchestration. RFC 9649:
// https://www.rfc-editor.org/rfc/rfc9649.html
// Native decoding runs inside photo-validation-worker.mjs. Local candidate only.
// This adapter is not a codec, sanitizer, or hard resource sandbox.
import {inspectAttachmentPhoto} from "./photo-preflight.mjs";
const positive=n=>Number.isSafeInteger(n)&&n>0;
const type=(b,p)=>String.fromCharCode(...b.subarray(p,p+4));
const u24=(b,p)=>b[p]+256*b[p+1]+65536*b[p+2];
const fail=()=>{throw Error("photo_decode_invalid");};
function frameContainer(b,parts,w,h,alpha){
 // ALPH + VP8 requires VP8X; a bare VP8 or VP8L is a simple WebP.
 const extra=alpha?18:0;
 const length=12+extra+parts.reduce((n,[p,end])=>n+end-p,0);
 const out=new Uint8Array(length),v=new DataView(out.buffer);
 const put=(p,s)=>{for(let i=0;i<s.length;i++)out[p+i]=s.charCodeAt(i);};
 put(0,"RIFF");v.setUint32(4,length-8,true);put(8,"WEBP");
 let at=12;
 if(alpha){
  put(at,"VP8X");v.setUint32(at+4,10,true);out[at+8]=16;
  for(let i=0;i<3;i++){out[at+12+i]=(w-1)>>>8*i;out[at+15+i]=(h-1)>>>8*i;}
  at+=18;
 }
 for(const [p,end] of parts){out.set(b.subarray(p,end),at);at+=end-p;}
 return out;
}
// The injected RGBA interface remains strict for alternate trusted decoders.
export async function validateOriginalWebp(bytes,options={}){
 const {decodeFrame}=options;
 if(typeof decodeFrame!=="function")throw Error("photo_decode_limits");
 return validateFrames(bytes,options,async(input,w,h,context)=>{
  const result=await decodeFrame(input,context);
  if(result?.width!==w||result?.height!==h||
     (!(result.data instanceof Uint8Array)&&!(result.data instanceof Uint8ClampedArray))||
     result.data.byteLength!==w*h*4)fail();
 });
}

// Worker-only native path. Deno 2.7+ decodes WebP via createImageBitmap.
// Decode individual frames: a successful first frame says nothing about the rest.
// https://docs.deno.com/runtime/reference/web_platform_apis/#createimagebitmap
export async function validateWebpBitmaps(bytes,options){
 if(typeof createImageBitmap!=="function"||typeof ImageBitmap!=="function")
  throw Error("photo_decoder_unavailable");
 return validateFrames(bytes,options,async(input,w,h)=>{
  const bitmap=await createImageBitmap(new Blob([input],{type:"image/webp"}),{colorSpaceConversion:"none"});
  try{
   if(!(bitmap instanceof ImageBitmap)||bitmap.width!==w||bitmap.height!==h)fail();
  }finally{bitmap.close();}
 });
}

async function validateFrames(bytes,{limits,deadline,signal,now=()=>performance.now()},verify){
 if(!limits||!positive(limits.maxPixels)||limits.maxPixels>8_000_000||
    !positive(limits.maxTotalPixels)||limits.maxTotalPixels>32_000_000||
    !positive(limits.maxFrames)||limits.maxFrames>64||
    !positive(limits.maxChunks)||limits.maxChunks>1024||
    typeof now!=="function"||!Number.isFinite(deadline))throw Error("photo_decode_limits");
 const remaining=()=>{
  const t=now();
  if(signal?.aborted||!Number.isFinite(t)||t>=deadline)throw Error("photo_decode_timeout");
  return deadline-t;
 };
 if(remaining()>30_000)throw Error("photo_decode_limits");
 const expected=inspectAttachmentPhoto(bytes,"image/webp",limits);
 remaining();
 const controller=new AbortController();
 const stop=()=>controller.abort();
 signal?.addEventListener("abort",stop,{once:true});
 if(signal?.aborted)stop();
 let timer;
 const cancelled=new Promise((_,reject)=>{
  const rejectTimeout=()=>reject(Error("photo_decode_timeout"));
  if(controller.signal.aborted)rejectTimeout();
  else controller.signal.addEventListener("abort",rejectTimeout,{once:true});
  timer=setTimeout(stop,Math.ceil(Math.max(0,deadline-now())));
 });
 // Install rejection handler immediately, including when a synchronous error
 // occurs before the first race. The codec must still support worker abort.
 cancelled.catch(()=>{});
 async function check(input,w,h){
  remaining();
  if(controller.signal.aborted)throw Error("photo_decode_timeout");
  try{
   await Promise.race([cancelled,Promise.resolve().then(()=>{
    remaining();
    if(controller.signal.aborted)throw Error("photo_decode_timeout");
    return verify(input,w,h,{signal:controller.signal,deadline});
   })]);
  }catch{
   remaining();
   if(controller.signal.aborted)throw Error("photo_decode_timeout");
   fail();
  }
  remaining();
  if(controller.signal.aborted)throw Error("photo_decode_timeout");
 }
 try{
  // Discard metadata from the temporary decoder input only. EXIF orientation
  // must not change the stored pixel dimensions checked here. Rebuilding the
  // container also isolates Buffer views whose slice() aliases the original.
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  async function checkChunks(start,end,w,h){
   const parts=[];let alpha=false;
   for(let q=start;q<end;){
    const n=v.getUint32(q+4,true),next=q+8+n+(n&1),name=type(bytes,q);
    if(name==="ALPH"||name==="VP8 "||name==="VP8L"){parts.push([q,next]);if(name==="ALPH")alpha=true;}
    q=next;
   }
   await check(frameContainer(bytes,parts,w,h,alpha),w,h);
  }
  if(!expected.animated){
   await checkChunks(12,bytes.length,expected.width,expected.height);
   return expected;
  }
  // Preflight has checked all RIFF lengths/padding, subchunk order,
  // frame bounds and matching bitstream dimensions. Rewalk only ANMF
  // image chunks; do not ask a still-image decoder to ignore later frames.
  let count=0;
  for(let p=12;p<bytes.length;){
   const len=v.getUint32(p+4,true),start=p+8,end=start+len;
   if(type(bytes,p)==="ANMF"){
    const w=1+u24(bytes,start+6),h=1+u24(bytes,start+9);
    await checkChunks(start+16,end,w,h);
    count++;
   }
   p=end+(len&1);
  }
  if(count!==expected.frames)fail();
  return expected;
 }finally{
  clearTimeout(timer);
  signal?.removeEventListener("abort",stop);
  // Terminate pending decoder work if its implementation honors abort.
  stop();
 }
}
