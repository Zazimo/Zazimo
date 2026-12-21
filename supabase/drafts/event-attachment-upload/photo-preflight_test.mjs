import assert from "node:assert/strict";
import { inspectAttachmentPhoto } from "./photo-preflight.mjs";
import { validateOriginalJpeg } from "./photo-jpeg-validation.mjs";
// Real 3x2 images generated from solid synthetic colors (Pillow); no user data.
// Includes baseline/progressive JPEG, lossy/lossless WebP, APNG and animated WebP.
const fixtures={
  "png": [
    "image/png",
    "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAFUlEQVR4nGMUqfjAwMDAwMDAxAADABoYAYBDiWchAAAAAElFTkSuQmCC",
    1,
    false
  ],
  "jpeg": [
    "image/jpeg",
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAACAAMBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8ADf/Z",
    1,
    false
  ],
  "jpegProgressive": [
    "image/jpeg",
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wgALCAACAAMBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABP/aAAgBAQAAAAEP/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABBQJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAGPwJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPyF//9oACAEBAAAAEH//xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oACAEBAAE/EH//2Q==",
    1,
    false
  ],
  "webp": [
    "image/webp",
    "UklGRjwAAABXRUJQVlA4IDAAAADwAQCdASoDAAIAAgA0JaACdLoB+AAETAAA/us2//2Dv5wH5wH9MH/5+Z3bi/nMAAA=",
    1,
    false
  ],
  "webpLossless": [
    "image/webp",
    "UklGRh4AAABXRUJQVlA4TBEAAAAvAkAAAAdQvFIUvv+BiOh/AAA=",
    1,
    false
  ],
  "apng": [
    "image/png",
    "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAADAAAAAgAAAAAAAAAAAAEACgAAP7ZcWAAAABVJREFUeJxjFKn4wMDAwMDAwMQAAwAaGAGAQ4lnIQAAABpmY1RMAAAAAQAAAAMAAAACAAAAAAAAAAAAAQAKAACkxbaMAAAAGWZkQVQAAAACeJxjvKPhxsDAwMDAwMQAAwAYBgFOuBsKkAAAAABJRU5ErkJggg==",
    2,
    true
  ],
  "webpAnimated": [
    "image/webp",
    "UklGRogAAABXRUJQVlA4WAoAAAACAAAAAgAAAQAAQU5JTQYAAAAAAAAAAABBTk1GKgAAAAAAAAAAAAIAAAEAAGQAAAJWUDhMEQAAAC8CQAAAB1C8UhS+/4GI6H8AAEFOTUYqAAAAAAAAAAAAAgAAAQAAZAAAAFZQOEwRAAAALwJAAAAHUJRy16j/gYjofwAA",
    2,
    true
  ]
};
const limits={maxSide:100,maxPixels:1000,maxFrames:5,maxTotalPixels:2000,maxChunks:1000};
const decode=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
Deno.test("photo preflight accepts complete static and animated containers without modifying originals",()=>{
 for(const [name,[mime,b64,frames,animated]] of Object.entries(fixtures)){
  const bytes=decode(b64),copy=bytes.slice();
  assert.deepEqual(inspectAttachmentPhoto(bytes,mime,limits),{mime,width:3,height:2,frames,animated},name);
  assert.deepEqual(bytes,copy,name+" original bytes");
  const backing=new Uint8Array(bytes.length+8);backing.set(bytes,4);
  assert.deepEqual(inspectAttachmentPhoto(backing.subarray(4,4+bytes.length),mime,limits),{mime,width:3,height:2,frames,animated});
 }
});
Deno.test("every truncated fixture, appended bytes, wrong MIME and resource limit fails closed",()=>{
 for(const [name,[mime,b64,,animated]] of Object.entries(fixtures)){
  const b=decode(b64);
  for(let i=0;i<b.length;i++)assert.throws(()=>inspectAttachmentPhoto(b.subarray(0,i),mime,limits),name+" length "+i);
  const tail=new Uint8Array(b.length+1);tail.set(b);tail[b.length]=65;
  assert.throws(()=>inspectAttachmentPhoto(tail,mime,limits),name+" trailing byte");
  for(const other of ["image/png","image/jpeg","image/webp"].filter(x=>x!==mime))
   assert.throws(()=>inspectAttachmentPhoto(b,other,limits),name+" declared "+other);
  for(const changed of [{maxSide:2},{maxPixels:5},{maxTotalPixels:5}])
   assert.throws(()=>inspectAttachmentPhoto(b,mime,{...limits,...changed}),/photo_resource_limit/);
  if(name!=="webp"&&name!=="webpLossless")
   assert.throws(()=>inspectAttachmentPhoto(b,mime,{...limits,maxChunks:1}),/photo_resource_limit/);
  if(animated)assert.throws(()=>inspectAttachmentPhoto(b,mime,{...limits,maxFrames:1}),/photo_resource_limit/);
 }
});
Deno.test("corrupted PNG CRC, RIFF length/padding, missing JPEG EOI and invalid limits are rejected",()=>{
 const png=decode(fixtures.png[1]);png[45]^=1;
 assert.throws(()=>inspectAttachmentPhoto(png,"image/png",limits),/photo_structure/);
 const webp=decode(fixtures.webpLossless[1]);webp[4]^=1;
 assert.throws(()=>inspectAttachmentPhoto(webp,"image/webp",limits),/photo_structure/);
 const padded=decode(fixtures.webpLossless[1]);padded[padded.length-1]=1;
 assert.throws(()=>inspectAttachmentPhoto(padded,"image/webp",limits),/photo_structure/);
 const jpeg=decode(fixtures.jpeg[1]);jpeg[jpeg.length-1]=0;
 assert.throws(()=>inspectAttachmentPhoto(jpeg,"image/jpeg",limits),/photo_structure/);
 for(const bad of [null,{}, {...limits,maxSide:0},{...limits,maxPixels:NaN},{...limits,maxFrames:Infinity}]){
  assert.throws(()=>inspectAttachmentPhoto(decode(fixtures.png[1]),"image/png",bad),/photo_limits/);
 }
 assert.throws(()=>inspectAttachmentPhoto(new Uint8Array(25*1024*1024+1),"image/png",limits),/photo_size/);
 const html=new TextEncoder().encode("<html>not a photograph</html>");
 for(const mime of ["image/png","image/jpeg","image/webp"])assert.throws(()=>inspectAttachmentPhoto(html,mime,limits),/photo_structure/);
});

Deno.test("strict bounded JPEG decoding preserves baseline and progressive original bytes",()=>{
 for(const key of ["jpeg","jpegProgressive"]){
  const bytes=decode(fixtures[key][1]),copy=bytes.slice();
  const opts={limits,memoryMiB:8,deadline:100,now:()=>0};
  assert.deepEqual(validateOriginalJpeg(bytes,opts),{mime:"image/jpeg",width:3,height:2,frames:1,animated:false});
  assert.deepEqual(bytes,copy);
  const larger=new Uint8Array(bytes.length+12);larger.set(bytes,5);
  assert.deepEqual(validateOriginalJpeg(larger.subarray(5,5+bytes.length),opts),{mime:"image/jpeg",width:3,height:2,frames:1,animated:false});
 }
});
Deno.test("container-valid JPEG without Huffman tables must fail full decoding",()=>{
 const bytes=decode(fixtures.jpeg[1]);
 // Strip DHT segments before SOS without corrupting the remaining markers.
 const parts=[bytes.subarray(0,2)];
 let p=2,removed=0;
 while(p<bytes.length){
  const marker=bytes[p+1];
  if(marker===218){parts.push(bytes.subarray(p));break;}
  const end=p+2+(bytes[p+2]<<8)+bytes[p+3];
  if(marker===196)removed++;else parts.push(bytes.subarray(p,end));
  p=end;
 }
 assert.ok(removed>0);
 const malformed=new Uint8Array(parts.reduce((n,x)=>n+x.length,0));
 let offset=0;for(const part of parts){malformed.set(part,offset);offset+=part.length;}
 assert.equal(inspectAttachmentPhoto(malformed,"image/jpeg",limits).width,3);
 assert.throws(()=>validateOriginalJpeg(malformed,{limits,memoryMiB:8,deadline:100,now:()=>0}),/photo_decode_invalid/);
});
Deno.test("JPEG decoder rejects expired, aborted, excessive and non-JPEG inputs",()=>{
 const bytes=decode(fixtures.jpeg[1]),opts={limits,memoryMiB:8,deadline:100,now:()=>0};
 for(const changed of [{memoryMiB:65},{memoryMiB:0},{deadline:Infinity},{limits:{...limits,maxPixels:8_000_001}},{limits:{...limits,maxChunks:1025}}])
  assert.throws(()=>validateOriginalJpeg(bytes,{...opts,...changed}),/photo_decode_limits/);
 assert.throws(()=>validateOriginalJpeg(bytes,{...opts,now:()=>100}),/photo_decode_timeout/);
 const controller=new AbortController();controller.abort();
 assert.throws(()=>validateOriginalJpeg(bytes,{...opts,signal:controller.signal}),/photo_decode_timeout/);
 // Deadline can expire after the synchronous decoder even without a timer callback.
 let calls=0;
 assert.throws(()=>validateOriginalJpeg(bytes,{...opts,now:()=>++calls>=3?100:0}),/photo_decode_timeout/);
 assert.throws(()=>validateOriginalJpeg(bytes,{...opts,limits:{...limits,maxPixels:5}}),/photo_resource_limit/);
 assert.throws(()=>validateOriginalJpeg(decode(fixtures.png[1]),opts),/photo_structure/);
});
