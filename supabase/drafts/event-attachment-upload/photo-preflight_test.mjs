import {Buffer} from "node:buffer";
import {validateAttachmentPhoto} from "./photo-validation.mjs";
import assert from "node:assert/strict";
import { inspectAttachmentPhoto } from "./photo-preflight.mjs";
import { validateOriginalJpeg } from "./photo-jpeg-validation.mjs";
import { validateOriginalPng } from "./photo-png-validation.mjs";
import { validateOriginalWebp } from "./photo-webp-validation.mjs";
import { deflateSync } from "node:zlib";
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

const pngConcat=(...parts)=>{
 const result=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let at=0;
 for(const part of parts){result.set(part,at);at+=part.length;}return result;
};
const pngU32=n=>Uint8Array.of(n>>>24,n>>>16,n>>>8,n);
const pngChunk=(type,data)=>{
 const body=pngConcat(new TextEncoder().encode(type),data);let crc=0xffffffff;
 for(const b of body){crc^=b;for(let i=0;i<8;i++)crc=crc&1?(crc>>>1)^0xedb88320:crc>>>1;}
 return pngConcat(pngU32(data.length),body,pngU32((crc^0xffffffff)>>>0));
};
const pngSignature=Uint8Array.of(137,80,78,71,13,10,26,10);
function testPng({width=3,height=2,depth=8,color=2,interlace=0,raw,compressed,palette,split=false}){
 const header=pngChunk("IHDR",pngConcat(pngU32(width),pngU32(height),Uint8Array.of(depth,color,0,0,interlace)));
 const payload=compressed||deflateSync(raw);
 const data=split?[pngChunk("IDAT",payload.subarray(0,3)),pngChunk("IDAT",payload.subarray(3))]:[pngChunk("IDAT",payload)];
 return pngConcat(pngSignature,header,...(palette?[pngChunk("PLTE",palette)]:[]),...data,pngChunk("IEND",new Uint8Array()));
}
const pngOpts=()=>({limits,maxInflatedBytes:4096,deadline:performance.now()+10_000});
Deno.test("PNG pixel validation reads originals, all APNG streams, split IDAT and Adam7 without modifying bytes",async()=>{
 for(const key of ["png","apng"]){
  const bytes=decode(fixtures[key][1]),copy=bytes.slice();
  assert.deepEqual(await validateOriginalPng(bytes,pngOpts()),inspectAttachmentPhoto(bytes,"image/png",limits));
  assert.deepEqual(bytes,copy);
 }
 // 3x2 truecolor, two filtered rows. Arbitrary IDAT split inside zlib header/data.
 const split=testPng({raw:new Uint8Array(20),split:true});
 assert.equal((await validateOriginalPng(split,pngOpts())).width,3);
 // 3x2 Adam7: four nonempty passes, lengths including filter 4+4+4+10.
 const adam=testPng({interlace:1,raw:new Uint8Array(22)});
 assert.equal((await validateOriginalPng(adam,pngOpts())).height,2);
 // Exercise all five PNG filter types on a 1x5 truecolor image.
 const filtered=Uint8Array.from({length:20},(_,i)=>i%4===0?i/4:1);
 assert.equal((await validateOriginalPng(testPng({width:1,height:5,raw:filtered}),pngOpts())).height,5);
});
Deno.test("valid CRCs and headers cannot hide invalid compressed pixels or an APNG later frame",async()=>{
 for(const raw of [Uint8Array.of(5,...new Uint8Array(19)),new Uint8Array(19),new Uint8Array(21),new Uint8Array(10000)]){
  const bytes=testPng({raw});assert.equal(inspectAttachmentPhoto(bytes,"image/png",limits).width,3);
  await assert.rejects(()=>validateOriginalPng(bytes,pngOpts()),/photo_decode_invalid/);
 }
 const good=deflateSync(new Uint8Array(20)),bad=Uint8Array.from(good);bad[bad.length-1]^=1;
 for(const compressed of [bad,good.subarray(0,good.length-1),pngConcat(good,Uint8Array.of(1)),pngConcat(good,good)])
  await assert.rejects(()=>validateOriginalPng(testPng({compressed}),pngOpts()),/photo_decode_invalid/);
 const palette=Uint8Array.of(0,0,0);
 const indexed=testPng({width:1,height:1,depth:1,color:3,palette,raw:Uint8Array.of(0,0)});
 assert.equal((await validateOriginalPng(indexed,pngOpts())).width,1);
 const badIndex=testPng({width:1,height:1,depth:1,color:3,palette,raw:Uint8Array.of(0,128)});
 await assert.rejects(()=>validateOriginalPng(badIndex,pngOpts()),/photo_decode_invalid/);
 const apng=decode(fixtures.apng[1]),v=new DataView(apng.buffer),parts=[apng.subarray(0,8)];
 let replaced=0;
 for(let p=8;p<apng.length;){
  const len=v.getUint32(p),name=String.fromCharCode(...apng.subarray(p+4,p+8)),end=p+12+len;
  if(name==="fdAT"){
   replaced++;parts.push(pngChunk(name,pngConcat(apng.subarray(p+8,p+12),deflateSync(Uint8Array.of(5,...new Uint8Array(19))))));
  }else parts.push(apng.subarray(p,end));
  p=end;
 }
 assert.equal(replaced,1);
 const damaged=pngConcat(...parts);assert.equal(inspectAttachmentPhoto(damaged,"image/png",limits).frames,2);
 await assert.rejects(()=>validateOriginalPng(damaged,pngOpts()),/photo_decode_invalid/);
});
Deno.test("PNG validation fails closed on output budget or expired/aborted request",async()=>{
 const bytes=decode(fixtures.png[1]),opts=pngOpts();
 await assert.rejects(()=>validateOriginalPng(bytes,{...opts,maxInflatedBytes:19}),/photo_resource_limit/);
 await assert.rejects(()=>validateOriginalPng(bytes,{...opts,maxInflatedBytes:64*1024*1024+1}),/photo_decode_limits/);
 await assert.rejects(()=>validateOriginalPng(bytes,{...opts,deadline:0}),/photo_decode_timeout/);
 const controller=new AbortController();controller.abort();
 await assert.rejects(()=>validateOriginalPng(bytes,{...opts,signal:controller.signal}),/photo_decode_timeout/);
});

Deno.test("WebP validation visits every animation frame as a standalone still image and preserves originals",async()=>{
 for(const key of ["webp","webpLossless","webpAnimated"]){
  const bytes=decode(fixtures[key][1]),copy=bytes.slice(),seen=[];
  const opts={limits,deadline:performance.now()+5000,decodeFrame:async(input)=>{
   const m=inspectAttachmentPhoto(input,"image/webp",limits);
   assert.equal(m.animated,false);assert.equal(m.frames,1);
   seen.push(input.slice());
   input.fill(0); // isolated copy; cannot alter request-owned original
   return {width:m.width,height:m.height,data:new Uint8ClampedArray(m.width*m.height*4)};
  }};
  assert.deepEqual(await validateOriginalWebp(bytes,opts),inspectAttachmentPhoto(bytes,"image/webp",limits));
  assert.deepEqual(bytes,copy);
  assert.equal(seen.length,fixtures[key][2]);
  if(key==="webpAnimated")assert.notDeepEqual(seen[0],seen[1]);
 }
});
Deno.test("WebP validation fails closed on a later decoder failure, invalid output, missing codec, and request abort",async()=>{
 const bytes=decode(fixtures.webpAnimated[1]);
 const opts=()=>({limits,deadline:performance.now()+5000});
 const good={width:3,height:2,data:new Uint8Array(24)};
 let count=0;
 await assert.rejects(()=>validateOriginalWebp(bytes,{...opts(),decodeFrame:async()=>{
  if(++count===2)throw Error("codec rejected corrupt frame");return good;
 }}),/photo_decode_invalid/);
 assert.equal(count,2);
 for(const wrong of [{...good,width:2},{...good,data:new Uint8Array(23)},{...good,data:[]}])
  await assert.rejects(()=>validateOriginalWebp(bytes,{...opts(),decodeFrame:async()=>wrong}),/photo_decode_invalid/);
 await assert.rejects(()=>validateOriginalWebp(bytes,opts()),/photo_decode_limits/);
 const controller=new AbortController();
 count=0;
 await assert.rejects(()=>validateOriginalWebp(bytes,{...opts(),signal:controller.signal,decodeFrame:async()=>{
  count++;controller.abort();return good;
 }}),/photo_decode_timeout/);
 assert.equal(count,1);
 await assert.rejects(()=>validateOriginalWebp(bytes,{limits,deadline:0,decodeFrame:async()=>good}),/photo_decode_timeout/);
 await assert.rejects(()=>validateOriginalWebp(bytes,{...opts(),decodeFrame:async()=>good,limits:{...limits,maxFrames:1}}),/photo_resource_limit/);
});

// A lossless 3x2 full frame, followed by a lossy translucent 1x2 tile at
// x=2 (ALPH with odd-length padding + VP8). Only synthetic colors.
const mixedWebp="UklGRqYAAABXRUJQVlA4WAoAAAASAAAAAgAAAQAAQU5JTQYAAAAAAAAAAABBTk1GKgAAAAAAAAAAAAIAAAEAAGQAAAJWUDhMEQAAAC8CQAAAB1C8UhS+/4GI6H8AAEFOTUZIAAAAAQAAAAAAAAAAAQAAZAAAAEFMUEgDAAAAAD9AAFZQOCAkAAAAcAEAnQEqAQACAAIANCWgAnQCLCAA/vFM37f7g/UH8QTwAAAA";
// Valid lengths and dimensions but only the VP8L header in the second frame.
const brokenWebp="UklGRnwAAABXRUJQVlA4WAoAAAACAAAAAgAAAQAAQU5JTQYAAAAAAAAAAABBTk1GKgAAAAAAAAAAAAIAAAEAAGQAAAJWUDhMEQAAAC8CQAAAB1C8UhS+/4GI6H8AAEFOTUYeAAAAAAAAAAAAAgAAAQAAZAAAAFZQOEwFAAAALwJAAAAA";
const workerOpts=()=>({limits,memoryMiB:8,maxInflatedBytes:4096,deadline:performance.now()+10_000});

Deno.test("WebP decoder isolation preserves a sliced Buffer and adjacent bytes",async()=>{
 const source=decode(fixtures.webpLossless[1]);
 const backing=Buffer.alloc(source.length+11,0xac);
 backing.set(source,5);
 const before=Buffer.from(backing);
 const view=backing.subarray(5,5+source.length);
 await validateOriginalWebp(view,{...workerOpts(),decodeFrame:async input=>{
  input.fill(0);
  return {width:3,height:2,data:new Uint8Array(24)};
 }});
 assert.deepEqual(backing,before);
});

Deno.test("worker validates all three formats and a transparent WebP subframe without changing originals",async()=>{
 for(const [name,[mime,b64]] of Object.entries({...fixtures,mixed:["image/webp",mixedWebp]})){
  const source=decode(b64);
  const pool=Buffer.alloc(source.length+13,0x55);
  pool.set(source,7);
  const copy=Buffer.from(pool),view=pool.subarray(7,7+source.length);
  const actual=await validateAttachmentPhoto(view,mime,workerOpts());
  assert.deepEqual(actual,inspectAttachmentPhoto(source,mime,limits),name);
  assert.deepEqual(pool,copy,name+" original buffer");
 }
});

Deno.test("worker rejects undecodable WebP pixels in a still or a later frame even after successful preflight",async()=>{
 const animated=decode(brokenWebp);
 const still=decode(fixtures.webpLossless[1]).slice(0,26);
 still[4]=18;still[16]=5;still[25]=0;
 for(const [input,frames] of [[still,1],[animated,2]]){
  assert.equal(inspectAttachmentPhoto(input,"image/webp",limits).frames,frames);
  await assert.rejects(()=>validateAttachmentPhoto(input,"image/webp",workerOpts()),/photo_decode_invalid/);
 }
});

Deno.test("worker enforces type, byte and frame budgets and refuses concurrent work, abort and late results",async()=>{
 const b=decode(mixedWebp),run=(opts={})=>validateAttachmentPhoto(b,"image/webp",{...workerOpts(),...opts});
 await assert.rejects(()=>validateAttachmentPhoto(b,"image/jpeg",workerOpts()),/photo_structure/);
 await assert.rejects(()=>validateAttachmentPhoto(new Uint8Array(25*1024*1024+1),"image/webp",workerOpts()),/photo_size/);
 await assert.rejects(()=>run({limits:{...limits,maxFrames:1}}),/photo_resource_limit/);
 await assert.rejects(()=>run({deadline:0}),/photo_decode_timeout/);
 await assert.rejects(()=>run({deadline:Infinity}),/photo_decode_limits/);
 const controller=new AbortController();
 const pending=run({signal:controller.signal});
 await assert.rejects(()=>run(),/photo_decoder_busy/);
 controller.abort();
 await assert.rejects(()=>pending,/photo_decode_timeout/);
 await assert.rejects(()=>run({signal:controller.signal}),/photo_decode_timeout/);
 // Delay delivery to the parent beyond the deadline, even if a worker finishes.
 const deadline=performance.now()+15;
 const late=run({deadline});
 while(performance.now()<=deadline+2){/* hold parent event loop for this test */}
 await assert.rejects(()=>late,/photo_decode_timeout/);
 assert.equal((await run()).frames,2);
});
