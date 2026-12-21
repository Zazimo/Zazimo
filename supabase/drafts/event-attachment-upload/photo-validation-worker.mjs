// Single-use worker. Never return pixels, file contents, or provider diagnostics.
import {validateWebpBitmaps} from "./photo-webp-validation.mjs";
import {validateOriginalPng} from "./photo-png-validation.mjs";

self.onmessage=async({data})=>{
 self.onmessage=null;
 const {bytes,mime,limits,remaining,memoryMiB,maxInflatedBytes}=data;
 const options={limits,deadline:performance.now()+remaining};
 try{
  let result;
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
  self.postMessage({ok:true,...result});
 }catch(error){
  const code=error?.message;
  self.postMessage({ok:false,error:typeof code==="string"&&/^photo_[a-z_]{1,32}$/.test(code)?code:"photo_decode_invalid"});
 }
};
