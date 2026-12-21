// Staging-only PNG/APNG pixel-stream validation; used by the loopback candidate.
// Preserves originals; does not parse/decompress ancillary metadata,
// composite/display frames, sanitize originals or certify malware safety.
// https://www.w3.org/TR/png-3/ and https://compression.spec.whatwg.org/
import { inspectAttachmentPhoto } from "./photo-preflight.mjs";
const MAX_PIXELS=8_000_000,MAX_INFLATED=64*1024*1024,MAX_SIDE=8192,MAX_CHUNKS=4096;
const positive=n=>Number.isSafeInteger(n)&&n>0;
const invalid=()=>{throw Error("photo_decode_invalid");};
const passSteps=[[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]];
const passes=(w,h,interlaced,bits)=>(interlaced?passSteps:[[0,0,1,1]]).map(([x,y,dx,dy])=>{
 const width=Math.max(0,Math.ceil((w-x)/dx)),height=Math.max(0,Math.ceil((h-y)/dy));
 return {width,height,length:Math.ceil(width*bits/8)};
}).filter(p=>p.width&&p.height);
function paeth(a,b,c){
 const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);
 return pa<=pb&&pa<=pc?a:pb<=pc?b:c;
}
// Consume one scanline at a time: only two reconstructed rows per pass are
// retained. Validate filter bytes and indexed pixels, including Adam7 passes.
function rowReader(plan,bpp,depth,palette,active){
 let pass=0,rowCount=0,offset=0,filter=-1,previous,row;
 const start=()=>{if(pass<plan.length){row=new Uint8Array(plan[pass].length);previous=new Uint8Array(row.length);}};
 start();
 function finishRow(){
  active();
  for(let i=0;i<row.length;i++){
   const left=i>=bpp?row[i-bpp]:0,above=previous[i],corner=i>=bpp?previous[i-bpp]:0;
   const predict=filter===0?0:filter===1?left:filter===2?above:filter===3?Math.floor((left+above)/2):paeth(left,above,corner);
   row[i]=(row[i]+predict)&255;
  }
  if(palette!==null){
   const mask=(1<<depth)-1;
   for(let x=0;x<plan[pass].width;x++){
    const bit=x*depth;
    if(((row[bit>>>3]>>>(8-depth-(bit&7)))&mask)>=palette)invalid();
   }
  }
  [previous,row]=[row,previous];offset=0;filter=-1;
  if(++rowCount===plan[pass].height){pass++;rowCount=0;start();}
 }
 return {
  write(bytes){
   if(!(bytes instanceof Uint8Array))invalid();
   let i=0;
   while(i<bytes.length){
    if(pass===plan.length)invalid();
    if(filter===-1){filter=bytes[i++];if(filter>4)invalid();}
    const count=Math.min(row.length-offset,bytes.length-i);
    row.set(bytes.subarray(i,i+count),offset);i+=count;offset+=count;
    if(offset===row.length)finishRow();
   }
  },
  finish(){if(pass!==plan.length||filter!==-1)invalid();}
 };
}
export async function validateOriginalPng(bytes,{limits,maxInflatedBytes,deadline,signal,now=()=>performance.now()}={}){
 if(!limits||!positive(limits.maxPixels)||limits.maxPixels>MAX_PIXELS||
    !positive(limits.maxTotalPixels)||limits.maxTotalPixels>MAX_PIXELS||
    !positive(limits.maxSide)||limits.maxSide>MAX_SIDE||
    !positive(limits.maxChunks)||limits.maxChunks>MAX_CHUNKS||
    !positive(maxInflatedBytes)||maxInflatedBytes>MAX_INFLATED||
    typeof now!=="function"||!Number.isFinite(deadline))throw Error("photo_decode_limits");
 const remaining=deadline-now();
 if(!Number.isFinite(remaining)||remaining<=0||signal?.aborted)throw Error("photo_decode_timeout");
 if(remaining>30_000)throw Error("photo_decode_limits");
 const timeout=AbortSignal.timeout(Math.ceil(remaining));
 const combined=signal?AbortSignal.any([signal,timeout]):timeout;
 const active=()=>{const t=now();if(combined.aborted||!Number.isFinite(t)||t>=deadline)throw Error("photo_decode_timeout");};
 active();
 const expected=inspectAttachmentPhoto(bytes,"image/png",limits);
 active();
 // Preflight has checked all chunk lengths, CRCs, frame sequence and bounds.
 // Collect only views into the request-owned bytes, not copies of IDAT/fdAT.
 const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 const depth=bytes[24],color=bytes[25],interlaced=bytes[28]===1;
 const bits=depth*({0:1,2:3,3:1,4:2,6:4}[color]),bpp=Math.max(1,Math.ceil(bits/8));
 const base={width:expected.width,height:expected.height,spans:[]},frames=[base];
 let current=base,seenIDAT=false,palette=null;
 for(let p=8;p<bytes.length;){
  const n=v.getUint32(p),name=String.fromCharCode(...bytes.subarray(p+4,p+8)),start=p+8,end=start+n;
  if(name==="PLTE"&&color===3)palette=n/3;
  if(name==="fcTL"&&seenIDAT){
   current={width:v.getUint32(start+4),height:v.getUint32(start+8),spans:[]};frames.push(current);
  }
  if(name==="IDAT"){seenIDAT=true;base.spans.push(bytes.subarray(start,end));}
  if(name==="fdAT")current.spans.push(bytes.subarray(start+4,end));
  p=end+4;
 }
 if(color===3&&palette===null)invalid();
 let total=0;
 for(const f of frames){
  f.plan=passes(f.width,f.height,interlaced,bits);
  f.inflated=f.plan.reduce((n,p)=>n+(p.length+1)*p.height,0);
  total+=f.inflated;
  if(total>maxInflatedBytes)throw Error("photo_resource_limit");
 }
 // Feed small compressed slices rather than an entire compressed stream in
 // one write. Bound output against the exact expected filtered byte count.
 // The native decompressor still needs an isolated worker hard resource cap.
 for(const frame of frames){
  active();
  let i=0,offset=0,used=0;
  const source=new ReadableStream({pull(controller){
   active();
   while(i<frame.spans.length&&offset===frame.spans[i].length){i++;offset=0;}
   if(i===frame.spans.length){controller.close();return;}
   const end=Math.min(frame.spans[i].length,offset+4096);
   controller.enqueue(frame.spans[i].subarray(offset,end));offset=end;
  }});
  const reader=source.pipeThrough(new DecompressionStream("deflate"),{signal:combined}).getReader();
  const rows=rowReader(frame.plan,bpp,depth,palette,active);
  let complete=false;
  try{
   while(true){
    active();
    const {done,value}=await reader.read();
    active();
    if(done){complete=true;break;}
    if(!(value instanceof Uint8Array)||value.byteLength>frame.inflated-used)invalid();
    used+=value.byteLength;rows.write(value);
   }
   if(used!==frame.inflated)invalid();
   rows.finish();
  }catch{
   active();invalid();
  }finally{
   if(!complete)void reader.cancel().catch(()=>{});
   reader.releaseLock();
  }
 }
 active();
 return expected;
}
