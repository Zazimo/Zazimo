import assert from "node:assert/strict";
import { inspectAttachmentPhoto } from "./photo-preflight.mjs";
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
