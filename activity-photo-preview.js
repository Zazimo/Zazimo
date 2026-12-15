/* Local image preview. No file is persisted in browser storage. */
document.addEventListener('DOMContentLoaded',()=>{
 const input=document.getElementById('activityPhoto'),preview=document.getElementById('activityPhotoPreview'),status=document.getElementById('activityPhotoStatus');
 if(!input||!preview||!status)return;
 let url=null;
 const t=(sk,de)=>typeof currentLanguage!=='undefined'&&currentLanguage==='sk'?sk:de;
 const clear=()=>{if(url)URL.revokeObjectURL(url);url=null;preview.removeAttribute('src');preview.hidden=true;status.textContent='';};
 input.addEventListener('change',()=>{
  clear();const file=input.files&&input.files[0];if(!file)return;
  if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>5*1024*1024||file.size===0){input.value='';status.textContent=t('Vyber JPG, PNG alebo WebP do 5 MB.','Bitte ein JPG-, PNG- oder WebP-Bild bis 5 MB auswählen.');return;}
  url=URL.createObjectURL(file);preview.src=url;preview.hidden=false;
  status.textContent=t('Náhľad je pripravený. Fotografia sa uloží s podporovanou online aktivitou.','Vorschau bereit. Das Foto wird mit einer unterstützten Online-Aktivität gespeichert.');
 });
 preview.addEventListener('error',()=>{if(!url)return;clear();input.value='';status.textContent=t('Fotografiu sa nepodarilo načítať.','Das Bild konnte nicht geladen werden.');});
 input.form?.addEventListener('reset',clear);
 window.addEventListener('pagehide',clear);
});
