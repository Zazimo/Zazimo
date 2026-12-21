// Single-use worker. Only the private gateway receives the sanitized file.
// No decoded pixels, raw source metadata or provider diagnostics leave it.
import {inspectAttachmentPhoto} from "./photo-preflight.mjs";
import {stripGalleryMetadata} from "./photo-privacy.mjs";
import {validateWebpBitmaps} from "./photo-webp-validation.mjs";
import {validateOriginalPng} from "./photo-png-validation.mjs";

self.onmessage=async({data})=>{
 self.onmessage=null;
 const {mime,limits,remaining,memoryMiB,maxInflatedBytes,gallery}=data;
 let bytes=data.bytes;
 const options={limits,deadline:performance.now()+remaining};
 try{
  let result,source;
  if(gallery){
   source=inspectAttachmentPhoto(bytes,mime,limits);
   if(!source.animated&&Math.max(source.width,source.height)>2048)throw Error("photo_resource_limit");
   bytes=stripGalleryMetadata(bytes,mime);
  }
  switch(mime){
   case "image/webp":
    result=await validateWebpBitmaps(bytes,options);
    break;
   case "image/png":
    result=await validateOriginalPng(bytes,{...options,maxInflatedBytes});
    break;
   case "image/jpeg":{
    const {validateOriginalJpeg}=await import("./photo-jpeg-validation.mjs");
    result=validateOriginalJpeg(bytes,{...options,memoryMiB});
    break;
   }
   default:throw Error("photo_mime");
  }
  if(gallery){
   if(["width","height","frames","animated","mime"].some(k=>source[k]!==result[k]))throw Error("photo_decode_invalid");
   self.postMessage({ok:true,...result,clean:bytes},[bytes.buffer]);
  }else self.postMessage({ok:true,...result});
 }catch(error){
  const code=error?.message;
  self.postMessage({ok:false,error:typeof code==="string"&&/^photo_[a-z_]{1,32}$/.test(code)?code:"photo_decode_invalid"});
 }
};
