const DEFAULT_URL=new URL("./",self.registration.scope).href;
self.addEventListener("push",event=>{
 event.waitUntil((async()=>{
  let payload={};
  try{payload=event.data?.json()||{};}catch{}
  const known={message:"Máš novú správu.",friend_request:"Máš novú žiadosť o priateľstvo.",event_change:"Aktivita bola zmenená."};
  const category=typeof payload.category==="string"&&Object.hasOwn(known,payload.category)?payload.category:"";
  const body=known[category]||"Máš nové upozornenie. Otvor ZAZIMO.";
  await self.registration.showNotification("ZAZIMO",{body,tag:"zazimo-"+(category||"update"),icon:"./icons/icon-192.png",badge:"./icons/icon-192.png",data:{url:DEFAULT_URL}});
 })());
});
self.addEventListener("notificationclick",event=>{
 event.notification.close();
 event.waitUntil((async()=>{
  const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});
  for(const client of windows){
   if(new URL(client.url).origin===self.location.origin&&new URL(client.url).pathname.startsWith(new URL(self.registration.scope).pathname)){
    await client.focus();return;
   }
  }
  await self.clients.openWindow(DEFAULT_URL);
 })());
});
