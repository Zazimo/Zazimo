/* Local image preview. No file is persisted in browser storage. */
// Header-only preflight bounds normal raster dimensions before browser decoding.
// This is a client resource safeguard, not a substitute for server validation.
const activityPhotoMaxPixels=40000000,activityPhotoMaxSide=16384;
function activityPhotoDimensions(bytes,type){
 const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),n=bytes.length;
 const invalid=()=>{throw Error('Invalid image header');};
 const tag=(i,s)=>i+s.length<=n&&[...s].every((c,j)=>bytes[i+j]===c.charCodeAt(0));
 const dimensions=(w,h)=>{
  if(!w||!h||w>activityPhotoMaxSide||h>activityPhotoMaxSide||w*h>activityPhotoMaxPixels)throw Error('Image dimensions exceed limit');
  return {width:w,height:h};
 };
 if(type==='image/png'){
  if(n<33||!tag(1,'PNG\r\n')||bytes[0]!==137||bytes[6]!==26||bytes[7]!==10||v.getUint32(8)!==13||!tag(12,'IHDR'))invalid();
  const result=dimensions(v.getUint32(16),v.getUint32(20));
  // Enforce the unambiguous critical chunk order before allocating a
  // browser decoder (PNG specification §11.2). Do not accept a small first
  // IHDR followed by another header, missing data or separated IDAT runs.
  // This is still structural preflight, not CRC or compressed-data validation.
  const color=bytes[25],depth=bytes[24];
  const depths={0:[1,2,4,8,16],2:[8,16],3:[1,2,4,8],4:[8,16],6:[8,16]};
  if(!depths[color]?.includes(depth)||bytes[26]!==0||bytes[27]!==0||bytes[28]>1)invalid();
  let p=33,dataBytes=0,seenData=false,dataEnded=false,palette=false;
  while(p+12<=n){
   const len=v.getUint32(p),end=p+12+len;
   if(end>n)invalid();
   if(tag(p+4,'IHDR')||tag(p+4,'acTL')||tag(p+4,'fcTL')||tag(p+4,'fdAT'))invalid();
   if(tag(p+4,'IDAT')){
    if(dataEnded||(color===3&&!palette))invalid();
    seenData=true;dataBytes+=len;
   }else{
    if(seenData)dataEnded=true;
    if(tag(p+4,'PLTE')){
     if(seenData||palette||color===0||color===4||!len||len%3||len>768||(color===3&&len/3>2**depth))invalid();
     palette=true;
    }else if(tag(p+4,'IEND')){
     if(len!==0||end!==n||!seenData||!dataBytes)invalid();
     return result;
    }
   }
   p=end;
  }
  invalid();
 }
 if(type==='image/jpeg'){
  if(n<4||bytes[0]!==255||bytes[1]!==216)invalid();
  let p=2;
  while(p+4<=n){
   if(bytes[p++]!==255)invalid();
   while(p<n&&bytes[p]===255)p++;
   if(p+3>n)invalid();
   const marker=bytes[p++];
   if(marker===218||marker===217||marker===216||marker===0||marker===1||(marker>=208&&marker<=215))invalid();
   const len=v.getUint16(p);
   if(len<2||p+len>n)invalid();
   if(marker>=192&&marker<=207&&![196,200,204].includes(marker)){
    // Only the ordinary sequential and progressive 8-bit JPEG families.
    if(![192,193,194].includes(marker)||len<8||bytes[p+2]!==8)invalid();
    return dimensions(v.getUint16(p+5),v.getUint16(p+3));
   }
   p+=len;
  }
  invalid();
 }
 if(type==='image/webp'){
  if(n<20||!tag(0,'RIFF')||!tag(8,'WEBP')||v.getUint32(4,true)!==n-8)invalid();
  // RFC 9649: the first chunk identifies the container format; reconstruction
  // chunks must be ordered and RIFF padding must be zero. Unknown metadata
  // is not interpreted here. This remains a header-only resource safeguard.
  if(!tag(12,'VP8X')&&!tag(12,'VP8 ')&&!tag(12,'VP8L'))invalid();
  let p=12,canvas=null,frame=null,icc=false,alpha=false;
  while(p+8<=n){
   const len=v.getUint32(p+4,true),i=p+8,end=i+len+(len%2);
   if(end>n||(len%2&&bytes[end-1]!==0))invalid();
   if(tag(p,'ANIM')||tag(p,'ANMF'))invalid();
   if(tag(p,'VP8X')){
    if(p!==12||canvas||len!==10||(bytes[i]&2))invalid();
    const u24=j=>bytes[j]+bytes[j+1]*256+bytes[j+2]*65536;
    canvas=dimensions(1+u24(i+4),1+u24(i+7));
   }else if(tag(p,'ICCP')){
    if(!canvas||icc||alpha||frame||!len)invalid();
    icc=true;
   }else if(tag(p,'ALPH')){
    if(!canvas||alpha||frame||!len)invalid();
    alpha=true;
   }else if(tag(p,'VP8 ')){
    if(frame||len<10||(bytes[i]&1)||bytes[i+3]!==157||bytes[i+4]!==1||bytes[i+5]!==42)invalid();
    frame=dimensions(v.getUint16(i+6,true)&16383,v.getUint16(i+8,true)&16383);
   }else if(tag(p,'VP8L')){
    if(frame||alpha||len<5||bytes[i]!==47)invalid();
    const bits=v.getUint32(i+1,true);
    if(bits>>>29)invalid();
    frame=dimensions(1+(bits&16383),1+((bits>>>14)&16383));
   }
   p=end;
  }
  if(p!==n||!frame||(canvas&&(canvas.width!==frame.width||canvas.height!==frame.height)))invalid();
  return frame;
 }
 invalid();
}
async function inspectActivityPhoto(file,maxBytes=5242880){
 if(!file||!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size<1||file.size>maxBytes)throw Error('Invalid image type or size');
 const bytes=new Uint8Array(await file.arrayBuffer());
 if(bytes.byteLength!==file.size||bytes.byteLength>maxBytes)throw Error('Invalid image size');
 return activityPhotoDimensions(bytes,file.type);
}
// The preview has its own lifecycle, independent of saving an activity.
// A reset/new selection cancels any pending inspection or decode immediately.
const activityPhotoPreviewTimeout=15000;
function attachActivityPhotoPreview(input,preview,status){
 let url=null,generation=0,cancelPending=null;
 const t=(sk,de,en)=>typeof currentLanguage!=='undefined'&&currentLanguage==='sk'?sk:typeof currentLanguage!=='undefined'&&currentLanguage==='de'?de:en;
 const clear=()=>{
  generation++;const cancel=cancelPending;cancelPending=null;cancel?.();
  if(url)URL.revokeObjectURL(url);url=null;
  preview.removeAttribute('src');preview.hidden=true;status.textContent='';
 };
 const invalid=()=>t('Vyber neanimovaný JPG, PNG alebo WebP do 5 MB a 40 megapixelov.','Bitte ein nicht animiertes JPG, PNG oder WebP bis 5 MB und 40 Megapixel auswählen.','Choose a non-animated JPG, PNG or WebP up to 5 MB and 40 megapixels.');
 input.addEventListener('change',async()=>{
  clear();const file=input.files?.[0];if(!file||input.disabled)return;
  const token=generation;
  const active=()=>token===generation&&input.files?.[0]===file&&!input.disabled;
  const expiresAt=performance.now()+activityPhotoPreviewTimeout;
  let timer,expired=false,phase='inspect',detach=()=>{};
  const deadline=new Promise((_,reject)=>{
   cancelPending=()=>reject(Error('Preview canceled'));
   timer=setTimeout(()=>{expired=true;reject(Error('Preview timed out'));},activityPhotoPreviewTimeout);
  });
  const ensure=()=>{
   if(!active())throw Error('Preview canceled');
   // Promise completions can run before a delayed timeout callback.
   if(expired||performance.now()>=expiresAt){expired=true;throw Error('Preview timed out');}
  };
  status.textContent=t('Kontrolujem fotografiu…','Foto wird geprüft…','Checking photo…');
  try{
   const process=async()=>{
    await inspectActivityPhoto(file);ensure();
    phase='decode';url=URL.createObjectURL(file);
    // Keep the image hidden until the actual browser decoder accepts it.
    if(typeof preview.decode==='function'){
     preview.src=url;await preview.decode();
    }else{
     await new Promise((resolve,reject)=>{
      const loaded=()=>resolve(),failed=()=>reject(Error('Image decode failed'));
      detach=()=>{preview.removeEventListener('load',loaded);preview.removeEventListener('error',failed);};
      preview.addEventListener('load',loaded);preview.addEventListener('error',failed);
      preview.src=url;
     });
    }
    ensure();
    if(!preview.naturalWidth||!preview.naturalHeight||preview.naturalWidth>activityPhotoMaxSide||preview.naturalHeight>activityPhotoMaxSide||preview.naturalWidth*preview.naturalHeight>activityPhotoMaxPixels)throw Error('Image dimensions invalid');
   };
   await Promise.race([deadline,process()]);ensure();
   preview.hidden=false;
   status.textContent=t('Náhľad je pripravený. Fotografia sa uloží s podporovanou online aktivitou.','Vorschau bereit. Das Foto wird mit einer unterstützten Online-Aktivität gespeichert.','Preview ready. The photo will be saved with a supported online activity.');
  }catch{
   if(active()){
    clear();input.value='';
    status.textContent=expired?t('Kontrola fotografie trvala príliš dlho. Vyber ju znova.','Fotoprüfung dauerte zu lange. Bitte erneut auswählen.','Photo check timed out. Select it again.'):phase==='inspect'?invalid():t('Fotografiu sa nepodarilo načítať.','Das Bild konnte nicht geladen werden.','The photo could not be loaded.');
   }else if(token===generation){clear();}
  }finally{clearTimeout(timer);detach();if(token===generation)cancelPending=null;}
 });
 input.form?.addEventListener('reset',clear);
 window.addEventListener('pagehide',()=>{clear();input.value='';});
}
document.addEventListener('DOMContentLoaded',()=>{
 const input=document.getElementById('activityPhoto'),preview=document.getElementById('activityPhotoPreview'),status=document.getElementById('activityPhotoStatus');
 if(input&&preview&&status)attachActivityPhotoPreview(input,preview,status);
});
