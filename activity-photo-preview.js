/* Safe local preview only. Uploading requires a reviewed storage policy and event-photo schema. */
document.addEventListener('DOMContentLoaded',()=>{
 const input=document.getElementById('activityPhoto'),preview=document.getElementById('activityPhotoPreview'),status=document.getElementById('activityPhotoStatus');
 if(!input||!preview||!status)return;
 let url=null;
 const clear=()=>{if(url)URL.revokeObjectURL(url);url=null;preview.removeAttribute('src');preview.hidden=true;};
 input.addEventListener('change',()=>{
  clear();const file=input.files&&input.files[0];if(!file){status.textContent='';return;}
  if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5*1024*1024||file.size===0){input.value='';status.textContent='Bitte ein JPG-, PNG- oder WebP-Bild bis 5 MB auswählen.';return;}
  url=URL.createObjectURL(file);preview.src=url;preview.hidden=false;
  status.textContent='Vorschau bereit. Das Foto wird noch nicht hochgeladen oder veröffentlicht.';
 });
 window.addEventListener('pagehide',clear,{once:true});
});
