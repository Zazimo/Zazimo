// Draft, for an isolated Deno service only. No Storage or authorization side effects.
// Copy the exact input range before yielding; never transfer the original backing
// buffer or siblings. Only the immutable snapshot is eligible for a later write.
import {MAX_PHOTO_BYTES} from "./photo-preflight.mjs";

const errors=new Set(["photo_structure","photo_size","photo_limits","photo_mime",
 "photo_resource_limit","photo_decode_limits","photo_decode_invalid","photo_decode_timeout",
 "photo_decoder_unavailable"]);
let busy=false;

export function validateAttachmentPhoto(bytes,mime,options){
 return run(bytes,mime,options,false);
}

// Keep an immutable Blob made from the same private copy sent to the worker.
// A successful decode confers no upload rights. The eventual writer must still
// authorize the operation and use the returned body without rereading input.
export function prepareAttachmentPhoto(bytes,mime,options){
 return run(bytes,mime,options,true);
}

// Only this pathway is used by the gallery. The returned bytes have been
// stripped of private metadata and fully decoded in the same worker.
export function prepareGalleryUpload(bytes,mime,options){
 return run(bytes,mime,options,true,true);
}

// One active decode per isolate. Don't queue uploads or retain their bytes.
// The parent owns the deadline, including worker startup and result delivery.
// Worker termination alone does not impose a native memory or CPU quota.
async function run(bytes,mime,{limits,deadline,signal,memoryMiB,maxInflatedBytes}={},keepBody,gallery=false){
 if(!(bytes instanceof Uint8Array)||bytes.length<12||bytes.length>MAX_PHOTO_BYTES)throw Error("photo_size");
 if(!["image/jpeg","image/png","image/webp"].includes(mime))throw Error("photo_mime");
 if(!limits||(signal!=null&&!(signal instanceof AbortSignal))||
    !Number.isFinite(deadline)||deadline-performance.now()>30_000)throw Error("photo_decode_limits");
 const expired=()=>signal?.aborted||performance.now()>=deadline;
 if(expired())throw Error("photo_decode_timeout");
 if(busy)throw Error("photo_decoder_busy");
 busy=true;
 let worker,timer,abort;
 try{
  const {maxSide,maxPixels,maxTotalPixels,maxFrames,maxChunks}=limits;
  const budget={maxSide,maxPixels,maxTotalPixels,maxFrames,maxChunks};
  const copy=new Uint8Array(bytes);
  let body=keepBody&&!gallery?new Blob([copy],{type:mime}):null;
  if(expired())throw Error("photo_decode_timeout");
  try{
   worker=new Worker(new URL("./photo-validation-worker.mjs",import.meta.url).href,{type:"module"});
  }catch{throw Error("photo_decoder_unavailable");}
  const result=await new Promise((resolve,reject)=>{
   abort=()=>reject(Error("photo_decode_timeout"));
   signal?.addEventListener("abort",abort,{once:true});
   const remaining=deadline-performance.now();
   if(signal?.aborted||remaining<=0)return abort();
   timer=setTimeout(abort,Math.ceil(remaining));
   worker.onerror=event=>{
    event.preventDefault();
    reject(Error("photo_decoder_unavailable"));
   };
   worker.onmessageerror=()=>reject(Error("photo_decode_invalid"));
   worker.onmessage=({data})=>{
    if(expired())return abort();
    if(data?.ok!==true){
     reject(Error(errors.has(data?.error)?data.error:"photo_decode_invalid"));
     return;
    }
    const {width,height,frames,animated}=data;
    if(data.mime!==mime||![width,height,frames].every(n=>Number.isSafeInteger(n)&&n>0)||
       width>maxSide||height>maxSide||width*height>maxPixels||frames>maxFrames||
       width*height*frames>maxTotalPixels||typeof animated!=="boolean"||(!animated&&frames!==1)){
     reject(Error("photo_decode_invalid"));
     return;
    }
    if(gallery){
     if(!(data.clean instanceof Uint8Array)||data.clean.length<12||data.clean.length>MAX_PHOTO_BYTES||
        (!animated&&Math.max(width,height)>2048)){
      reject(Error("photo_decode_invalid"));return;
     }
     body=new Blob([data.clean],{type:mime});
    }
    resolve({mime,width,height,frames,animated});
   };
   // Worker performance.now() can have a different time origin.
   worker.postMessage({bytes:copy,mime,gallery,limits:budget,memoryMiB,maxInflatedBytes,remaining},[copy.buffer]);
  });
  if(expired())throw Error("photo_decode_timeout");
  return keepBody?Object.freeze({body,metadata:Object.freeze(result)}):result;
 }finally{
  clearTimeout(timer);
  if(abort)signal?.removeEventListener("abort",abort);
  try{worker?.terminate();}finally{busy=false;}
 }
}
