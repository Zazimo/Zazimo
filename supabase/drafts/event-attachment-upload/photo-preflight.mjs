// Staging candidate helper for the future original-photo upload gateway.
// No Storage route imports this yet. Container checks are NOT full decoding,
// metadata sanitization, malware scanning, or safe publication. Decoder
// limits must be selected by the future gateway; no product rule is set here.
// JPEG support: ordinary 8-bit baseline, sequential and progressive only.
// Strict containers reject trailing data (including motion-photo trailers).
// PNG: https://www.w3.org/TR/png-3/
// WebP: https://developers.google.com/speed/webp/docs/riff_container
export const MAX_PHOTO_BYTES=25*1024*1024;
export function inspectAttachmentPhoto(bytes,mime,limits){
 // Bounded container inspection only. No compressed pixel/metadata decoding.
 if(!(bytes instanceof Uint8Array)||bytes.length<12||bytes.length>MAX_PHOTO_BYTES)throw Error('photo_size');
 const keys=['maxSide','maxPixels','maxFrames','maxTotalPixels','maxChunks'];
 if(!limits||keys.some(k=>!Number.isSafeInteger(limits[k])||limits[k]<1))throw Error('photo_limits');
 if(!['image/jpeg','image/png','image/webp'].includes(mime))throw Error('photo_mime');
 const n=bytes.length,v=new DataView(bytes.buffer,bytes.byteOffset,n);
 const fail=()=>{throw Error('photo_structure');};
 const cap=()=>{throw Error('photo_resource_limit');};
 let chunks=0;
 const consume=()=>{if(++chunks>limits.maxChunks)cap();};
 const tag=(i,s)=>i>=0&&i+s.length<=n&&[...s].every((c,j)=>bytes[i+j]===c.charCodeAt(0));
 const four=i=>String.fromCharCode(bytes[i],bytes[i+1],bytes[i+2],bytes[i+3]);
 const u24=i=>bytes[i]+bytes[i+1]*256+bytes[i+2]*65536;
 const dimensions=(w,h)=>{
  if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1)fail();
  if(w>limits.maxSide||h>limits.maxSide||w>Math.floor(limits.maxPixels/h))cap();
  return {width:w,height:h};
 };
 const equal=(a,b)=>a.width===b.width&&a.height===b.height;
 const finish=(canvas,frames,animated=false,extraDefault=false)=>{
  if(!Number.isInteger(frames)||frames<1)fail();
  if(frames>limits.maxFrames||canvas.width*canvas.height>Math.floor(limits.maxTotalPixels/(frames+Number(extraDefault))))cap();
  return {mime,...canvas,frames,animated};
 };
 if(mime==='image/png'){
  if(![137,80,78,71,13,10,26,10].every((b,i)=>bytes[i]===b))fail();
  const crcTable=Uint32Array.from({length:256},(_,i)=>{
   for(let j=0;j<8;j++)i=i&1?(i>>>1)^0xedb88320:i>>>1;
   return i>>>0;
  });
  const crc=(start,end)=>{
   let c=0xffffffff;
   for(let i=start;i<end;i++)c=(c>>>8)^crcTable[(c^bytes[i])&255];
   return (c^0xffffffff)>>>0;
  };
  let p=8,canvas=null,color,depth,palette=false,idat=false,idatClosed=false,idatBytes=0;
  let declaredFrames=null,seq=0,frames=0,defaultIncluded=false,frame=null;
  while(p+12<=n){
   consume();
   const len=v.getUint32(p),name=four(p+4),start=p+8,end=start+len;
   if(len>0x7fffffff||end+4>n||!/^[A-Za-z]{4}$/.test(name)||crc(p+4,end)!==v.getUint32(end))fail();
   if(!canvas&&name!=='IHDR')fail();
   if(idat&&name!=='IDAT')idatClosed=true;
   if(name==='IHDR'){
    if(canvas||p!==8||len!==13)fail();
    const w=v.getUint32(start),h=v.getUint32(start+4);
    if(w>0x7fffffff||h>0x7fffffff)fail();
    canvas=dimensions(w,h);depth=bytes[start+8];color=bytes[start+9];
    const validDepths={0:[1,2,4,8,16],2:[8,16],3:[1,2,4,8],4:[8,16],6:[8,16]};
    if(!Object.hasOwn(validDepths,color)||!validDepths[color].includes(depth)||bytes[start+10]!==0||
       bytes[start+11]!==0||bytes[start+12]>1)fail();
   }else if(name==='PLTE'){
    if(palette||idat||[0,4].includes(color)||!len||len%3||len>768||(color===3&&len/3>2**depth))fail();
    palette=true;
   }else if(name==='acTL'){
    if(declaredFrames!==null||idat||len!==8)fail();
    declaredFrames=v.getUint32(start);
    if(!declaredFrames)fail();
    if(declaredFrames>limits.maxFrames)cap();
   }else if(name==='fcTL'){
    if(declaredFrames===null||len!==26||v.getUint32(start)!==seq++||(frame&&!frame.data))fail();
    const w=v.getUint32(start+4),h=v.getUint32(start+8),x=v.getUint32(start+12),y=v.getUint32(start+16);
    const d=dimensions(w,h);
    if(x>canvas.width-w||y>canvas.height-h||bytes[start+24]>2||bytes[start+25]>1)fail();
    if(!idat){
     if(frames||x||y||!equal(d,canvas))fail();
     defaultIncluded=true;
    }
    if(++frames>declaredFrames)fail();
    frame={usesIdat:!idat,data:false};
   }else if(name==='IDAT'){
    if(idatClosed||(color===3&&!palette)||(frame&&!frame.usesIdat))fail();
    idat=true;idatBytes+=len;
    if(frame&&len)frame.data=true;
   }else if(name==='fdAT'){
    if(!idat||!frame||frame.usesIdat||len<4||v.getUint32(start)!==seq++)fail();
    if(len>4)frame.data=true;
   }else if(name==='IEND'){
    if(len||end+4!==n||!idatBytes||(color===3&&!palette)||(frame&&!frame.data))fail();
    if(declaredFrames!==null){
     if(frames!==declaredFrames)fail();
     return finish(canvas,frames,true,!defaultIncluded);
    }
    return finish(canvas,1);
   }else if((bytes[p+4]&32)===0)fail();
   p=end+4;
  }
  fail();
 }
 if(mime==='image/jpeg'){
  if(bytes[0]!==255||bytes[1]!==216)fail();
  let p=2,frame=null,ids=null,scans=0;
  while(p<n){
   consume();
   if(bytes[p++]!==255)fail();
   while(p<n&&bytes[p]===255)p++;
   if(p>=n)fail();
   const marker=bytes[p++];
   if(marker===217){
    if(!frame||!scans||p!==n)fail();
    return finish(frame,1);
   }
   if(marker===216||marker===0||marker===1||(marker>=208&&marker<=215)||p+2>n)fail();
   const len=v.getUint16(p),end=p+len;
   if(len<2||end>n)fail();
   if([192,193,194].includes(marker)){
    if(frame||len<8||bytes[p+2]!==8)fail();
    const count=bytes[p+7];
    if(![1,3,4].includes(count)||len!==8+3*count)fail();
    frame=dimensions(v.getUint16(p+5),v.getUint16(p+3));
    ids=new Set();
    for(let i=p+8;i<end;i+=3){
     const sample=bytes[i+1],h=sample>>>4,w=sample&15;
     if(ids.has(bytes[i])||h<1||h>4||w<1||w>4||bytes[i+2]>3)fail();
     ids.add(bytes[i]);
    }
   }else if(marker===218){
    if(!frame||len<8)fail();
    const count=bytes[p+2],used=new Set();
    if(!count||count>ids.size||len!==6+2*count)fail();
    for(let i=p+3;i<p+3+2*count;i+=2){
     const table=bytes[i+1];
     if(!ids.has(bytes[i])||used.has(bytes[i])||(table>>>4)>3||(table&15)>3)fail();
     used.add(bytes[i]);
    }
    // Scan to the next marker; stuffed FF bytes and restart markers
    // are not segment boundaries. Never allocate decoded coefficients.
    p=end;let data=false,foundMarker=false;
    while(p<n){
     if(bytes[p++]!==255){data=true;continue;}
     const mark=p-1;
     while(p<n&&bytes[p]===255)p++;
     if(p>=n)fail();
     const next=bytes[p];
     if(next===0){data=true;p++;continue;}
     if(next>=208&&next<=215){p++;continue;}
     p=mark;foundMarker=true;break;
    }
    if(!data||!foundMarker)fail();
    scans++;continue;
   }else if(marker===221){if(len!==4)fail();}
   else if(![196,219,254].includes(marker)&&!(marker>=224&&marker<=239))fail();
   p=end;
  }
  fail();
 }
 if(!tag(0,'RIFF')||!tag(8,'WEBP')||n<20||v.getUint32(4,true)!==n-8)fail();
 const chunk=(p,limit)=>{
  consume();
  if(p+8>limit)fail();
  const name=four(p),len=v.getUint32(p+4,true),start=p+8,end=start+len,next=end+(len&1);
  if(next>limit||((len&1)&&bytes[end]!==0))fail();
  return {name,len,start,end,next};
 };
 const bitstream=c=>{
  if(c.name==='VP8 '){
   if(c.len<10||(bytes[c.start]&1)||bytes[c.start+3]!==157||bytes[c.start+4]!==1||bytes[c.start+5]!==42)fail();
   return dimensions(v.getUint16(c.start+6,true)&16383,v.getUint16(c.start+8,true)&16383);
  }
  if(c.name==='VP8L'){
   if(c.len<5||bytes[c.start]!==47)fail();
   const bits=v.getUint32(c.start+1,true);
   if(bits>>>29)fail();
   return dimensions(1+(bits&16383),1+((bits>>>14)&16383));
  }
  fail();
 };
 let p=12,canvas=null,flags=0,staticFrame=null,alpha=false,anim=false,frames=0;
 while(p<n){
  const c=chunk(p,n);
  if(c.name==='VP8X'){
   if(p!==12||canvas||c.len!==10||(bytes[c.start]&193)||bytes[c.start+1]||bytes[c.start+2]||bytes[c.start+3])fail();
   flags=bytes[c.start];
   canvas=dimensions(1+u24(c.start+4),1+u24(c.start+7));
   if(canvas.width*canvas.height>0xffffffff)fail();
  }else if(c.name==='ANIM'){
   if(!canvas||!(flags&2)||anim||frames||c.len!==6)fail();
   anim=true;
  }else if(c.name==='ANMF'){
   if(!anim||c.len<16||(bytes[c.start+15]&252))fail();
   const x=2*u24(c.start),y=2*u24(c.start+3),d=dimensions(1+u24(c.start+6),1+u24(c.start+9));
   if(x>canvas.width-d.width||y>canvas.height-d.height)fail();
   let q=c.start+16,frame=null,frameAlpha=false;
   while(q<c.end){
    const sub=chunk(q,c.end);
    if(sub.name==='ALPH'){
     if(frame||frameAlpha||!sub.len)fail();
     frameAlpha=true;
    }else if(sub.name==='VP8 '||sub.name==='VP8L'){
     if(frame||(frameAlpha&&sub.name==='VP8L'))fail();
     frame=bitstream(sub);
    }else if(!frame)fail();
    q=sub.next;
   }
   if(!frame||!equal(frame,d)||q!==c.end)fail();
   if(++frames>limits.maxFrames)cap();
  }else if(c.name==='ALPH'){
   if(!canvas||(flags&2)||alpha||staticFrame||!c.len)fail();
   alpha=true;
  }else if(c.name==='VP8 '||c.name==='VP8L'){
   if(staticFrame||(flags&2)||(alpha&&c.name==='VP8L'))fail();
   staticFrame=bitstream(c);
  }
  p=c.next;
 }
 if(p!==n)fail();
 if(flags&2){
  if(!anim||!frames||staticFrame||alpha)fail();
  return finish(canvas,frames,true);
 }
 if(!staticFrame||anim||frames||(canvas&&!equal(canvas,staticFrame)))fail();
 return finish(canvas||staticFrame,1);
}
