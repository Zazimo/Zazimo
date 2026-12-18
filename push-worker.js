const DEFAULT_URL=new URL("./",self.registration.scope).href;
self.addEventListener("push",event=>{
 event.waitUntil((async()=>{
  let payload={};
  try{payload=event.data?.json()||{};}catch{}
  const known={message:"Máš novú správu.",friend_request:"Máš novú žiadosť o priateľstvo.",event_change:"Aktivita bola zmenená."};
  const category=payload!==null&&typeof payload==="object"&&!Array.isArray(payload)&&typeof payload.category==="string"&&Object.hasOwn(known,payload.category)?payload.category:"";
  const body=known[category]||"Máš nové upozornenie. Otvor ZAZIMO.";
  await self.registration.showNotification("ZAZIMO",{body,tag:"zazimo-"+(category||"update"),data:{url:DEFAULT_URL}});
 })());
});
self.addEventListener("notificationclick",event=>{
 event.notification.close();
 event.waitUntil((async()=>{
  const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});
  for(const client of windows){
   if(new URL(client.url).origin===self.location.origin&&new URL(client.url).pathname.startsWith(new URL(self.registration.scope).pathname)){
    try{await client.focus();return;}catch(error){console.warn("Could not focus ZAZIMO window",error);}
   }
  }
  await self.clients.openWindow(DEFAULT_URL);
 })());
});

// Cache only public application shell assets. Never cache authenticated API responses.
const SHELL_CACHE="zazimo-shell-v12";
const canCacheShell=response=>response.ok&&!response.headers.has("Set-Cookie")&&!/\b(?:private|no-store)\b/i.test(response.headers.get("Cache-Control")||"")&&!/(?:^|,)\s*(?:cookie|authorization|\*)\s*(?:,|$)/i.test(response.headers.get("Vary")||"");
const SHELL_ASSETS=["./","./index.html","./manifest.webmanifest","./zazimo-icon.svg","./password-policy.js","./auth-security.js"];
self.addEventListener("install",event=>{
 event.waitUntil((async()=>{const cache=await caches.open(SHELL_CACHE);await Promise.all(SHELL_ASSETS.map(async path=>{try{const request=new Request(new URL(path,self.registration.scope),{cache:"reload"});const response=await fetch(request);if(canCacheShell(response))await cache.put(request,response);}catch(error){console.warn("Offline shell asset unavailable",path,error);}}));await self.skipWaiting();})());
});
self.addEventListener("activate",event=>{
 event.waitUntil((async()=>{const keys=await caches.keys();await Promise.all(keys.filter(key=>key.startsWith("zazimo-shell-")&&key!==SHELL_CACHE).map(key=>caches.delete(key)));await self.clients.claim();})());
});
self.addEventListener("fetch",event=>{
 const request=event.request;
 if(request.method!=="GET"||new URL(request.url).origin!==self.location.origin)return;
 const url=new URL(request.url);
 const scope=new URL(self.registration.scope);
 if(!url.pathname.startsWith(scope.pathname))return;
 const isNavigation=request.mode==="navigate";
 const isShellAsset=SHELL_ASSETS.some(path=>new URL(path,scope).pathname===url.pathname);
 const canonicalRequest=new Request(new URL(SHELL_ASSETS.find(path=>new URL(path,scope).pathname===url.pathname)||"./index.html",scope));
 if(!isShellAsset||url.search||request.headers.has("Authorization")||request.headers.has("Range")||request.cache==="no-store")return;
 event.respondWith((async()=>{
  try{
   const response=await fetch(request);
   if(response.type==="basic"&&isShellAsset&&canCacheShell(response)){try{const cache=await caches.open(SHELL_CACHE);await cache.put(canonicalRequest,response.clone());}catch(error){console.warn("Offline cache write failed",error);}}
   return response;
  }catch(error){
   const cache=await caches.open(SHELL_CACHE);
   const cached=await cache.match(isNavigation?new URL("./index.html",scope):canonicalRequest);
   if(cached)return cached;
   throw error;
  }
 })());
});
