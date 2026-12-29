// Run with the Chrome and Playwright installation used by browser CI.
// Serve the real page in memory. All external traffic and real GPS are disabled.
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {chromium} from "playwright";

function installMocks(){
 const state=window.gpsTest={calls:[],watching:false};
 state.account=id=>({user:{id,email:id+"@example.invalid"},access_token:id,refresh_token:id+"-refresh",expires_at:4102444800});
 // The real start RPC allocates a fresh UUID per grant. Never recycle a
 // revoked ID, even when starting again with the same sender and recipient.
 let shareSequence=0;
 state.shareId=null;
 state.peer="abcdefab-1234-1234-1234-123456789abc";
 window.confirm=()=>true;
 const permission=state.permission=Object.assign(new EventTarget(),{state:"granted"});
 Object.defineProperty(navigator,"permissions",{value:{
  query:async descriptor=>{
   if(descriptor.name!=="geolocation")throw new TypeError("Unsupported permission");
   return permission;
  }
 }});
 Object.defineProperty(navigator,"geolocation",{value:{
  watchPosition(fn){state.watching=true;state.oldFix=fn;return 0;},
  clearWatch(){state.watching=false;}
 }});
 Object.defineProperty(navigator,"serviceWorker",{value:{
  register:async()=>({}),getRegistration:async()=>null,ready:Promise.resolve(new EventTarget()),addEventListener(){}
 }});
 window.fetch=async(url,options={})=>{
  const parsed=new URL(url,location.href),path=parsed.pathname;
  let payload;try{payload=JSON.parse(options.body);}catch{}
  state.calls.push([path.split("/").pop(),options.headers?.Authorization,payload]);
  let result=[];
  if(path.endsWith("/start_live_location")){result=state.shareId=`12345678-1234-4234-8234-${String(++shareSequence).padStart(12,"0")}`;state.precision="approximate";state.revision=0;}
  if(path.endsWith("/set_live_location_precision")){
   if(!payload.precise&&state.holdDowngrade)await new Promise(resolve=>{state.releaseDowngrade=resolve;});
   result=payload?.expected_revision===state.revision;
   if(result){state.precision=payload.precise?"precise":"approximate";state.revision++;}
  }
  if(path.endsWith("/update_live_location"))result=false;
  if(path.endsWith("/update_live_location_v2"))result=payload.expected_revision===state.revision;
  if(path.endsWith("/stop_live_location"))result=state.failStop?null:true;
  if(path.endsWith("/read_live_location_v2")){
   if(parsed.searchParams.get("select")==="precision_mode,precision_revision"){
    const consent=()=>[{precision_mode:state.precision,precision_revision:state.revision}];
    state.consentRead=true;
    result=state.holdConsent?await new Promise(resolve=>{
     state.releaseConsent=()=>{state.releaseConsent=null;resolve(consent());};
    }):consent();
   }else{
    result=state.liveReadRows??[];
    if(state.holdRead)result=await new Promise(resolve=>{
     state.releaseRead=()=>{state.releaseRead=null;resolve(state.liveReadRows??[]);};
    });
   }
  }
  if(path.endsWith("/my_active_live_locations"))result=await new Promise(resolve=>{
   const share_id=state.shareId;
   state.sendList=()=>{state.sendList=null;resolve(state.recoveryRows??(share_id?[{share_id,recipient_id:state.peer,expires_at:"2099-01-01"}]:[]));};
  });
  if(path==="/auth/v1/token")result=await new Promise(resolve=>{
   state.renew=()=>resolve({...state.account("alice"),access_token:"renewed"});
  });
  if(path==="/auth/v1/logout"&&state.holdLogout)result=await new Promise(resolve=>{state.finishLogout=()=>resolve(true);});
  return new Response(JSON.stringify(result),{headers:{"Content-Type":"application/json","Content-Range":"*/0"}});
 };
}

async function exerciseLogout(){
 const state=window.gpsTest,byId=id=>document.getElementById(id);
 function check(value,message){if(!value)throw Error(message);}
 async function wait(condition){
  for(let i=0;i<200;i++){
   if(condition())return;
   await new Promise(resolve=>setTimeout(resolve,25));
  }
  throw Error("Timeout waiting for "+condition);
 }
 const startedIds=new Set();
 async function start(precise=false){
  byId("messageRecipient").replaceChildren(new Option("Bob",state.peer));
  byId("messageRecipient").value=state.peer;
  check(!byId("liveLocationPrecise").checked,"Precise choice was not reset");
  if(precise)byId("liveLocationPrecise").click();
  await liveStart.onclick();
  check(liveShare&&state.watching,"GPS watch did not start");
  check(!startedIds.has(liveShare.id),"Mock server reused a previously allocated grant ID");
  startedIds.add(liveShare.id);
 }
 await setSession(state.account("alice"));
 // Actual DOM controls and real app code at both viewport sizes. The GPS and
 // server are mocked; this does not represent a physical mobile device.
 byId("messageRecipient").replaceChildren(new Option("Bob",state.peer));
 byId("messageRecipient").value=state.peer;
 state.permission.state="denied";
 byId("liveLocationPrecise").click();
 const before=state.calls.length;
 await liveStart.onclick();
 check(!state.calls.slice(before).some(([p,,payload])=>p==="start_live_location"||p==="set_live_location_precision"||(p==="direct_messages"&&payload?.body)),"Denied GPS sent a grant or invitation");
 check(!liveShare&&!state.watching&&!liveStart.disabled&&liveStop.disabled&&!byId("liveLocationPrecise").checked,"Denial left stale consent or disabled retry");
 state.permission.state="granted";
 state.permission.dispatchEvent(new Event("change"));
 check(!liveShare&&!state.watching,"Changing browser permissions silently restarted sharing");
 await start();
 const revokedFix=state.oldFix;
 state.permission.state="denied";
 state.permission.dispatchEvent(new Event("change"));
 check(!state.watching,"Permission revocation did not stop the watch immediately");
 await wait(()=>!liveShare&&!liveStopPending);
 await revokedFix({timestamp:Date.now(),coords:{latitude:48,longitude:11,accuracy:4}});
 check(state.calls.filter(([p])=>p==="stop_live_location").length===1&&!state.calls.some(([p])=>p==="update_live_location_v2"),"Revoked watch did not stop exactly once or leaked a late fix");
 state.permission.state="granted";
 state.calls.length=0;
 await start();
 await state.oldFix({timestamp:Date.now(),coords:{latitude:48,longitude:11,accuracy:4}});
 const approx=state.calls.find(([p])=>p==="update_live_location_v2")?.[2];
 check(approx&&approx.lat!==48&&approx.lon!==11&&approx.accuracy===1000&&approx.expected_revision===0,"Default sample was not coarsened and revision-bound");
 check(!state.calls.some(([p])=>p==="set_live_location_precision"||p==="update_live_location"),"Default sharing used precise opt-in or legacy transport");
 await endLiveShare();
 state.calls.length=0;
 await start(true);
 const consent=state.calls.find(([p])=>p==="set_live_location_precision")?.[2];
 check(consent?.precise===true&&consent.expected_revision===0&&!byId("liveLocationPrecise").checked,"Explicit precise consent not bound to new grant");
 await state.oldFix({timestamp:Date.now(),coords:{latitude:48,longitude:11,accuracy:4}});
 const precise=state.calls.find(([p])=>p==="update_live_location_v2")?.[2];
 check(precise?.lat===48&&precise.lon===11&&precise.expected_revision===1,"Precise payload did not use confirmed consent epoch");
 check(!byId("liveLocationDowngrade").hidden&&!byId("liveLocationDowngrade").disabled,"Downgrade control unavailable");
 // The sender can also open a copy of the invitation in their own chat.
 let own=document.createElement("button"),hideOwn=document.createElement("button"),ownBody=document.createElement("span");
 own.dataset.liveShare=liveShare.id.toUpperCase();
 byId("messageThread").append(own,hideOwn,ownBody);
 byId("messagesPanel").classList.remove("hidden");
 lastRenderedConversation="alice:"+state.peer;
 attachLiveLocationViewer(own,hideOwn,ownBody,own.dataset.liveShare,"alice",state.peer);
 state.liveReadRows=[{latitude:48.12345,longitude:11.54321,precision_mode:"precise",precision_revision:1,
  updated_at:new Date().toISOString(),expires_at:new Date(Date.now()+600000).toISOString()}];
 await own.onclick();
 const original=ownBody.querySelector("a[href]");
 check(original&&original.href.includes("48.12345"),"Sender preview missing");
 state.holdDowngrade=true;
 byId("liveLocationDowngrade").click();
 check(!own.dataset.liveOpened&&!original.hasAttribute("href")&&!ownBody.querySelector("a"),"Downgrade retained own preview");
 await wait(()=>!!state.releaseDowngrade);
 const reads=()=>state.calls.filter(([name])=>name==="read_live_location_v2").length;
 const count=reads();
 await own.onclick();
 check(reads()===count,"Own precise preview fetched while downgrade was pending");
 state.releaseDowngrade();state.holdDowngrade=false;
 await wait(()=>liveShare?.precision==="approximate");
 check(liveShare.revision===2&&byId("liveLocationDowngrade").hidden&&state.watching,"Confirmed downgrade did not preserve approximate sharing");
 await own.onclick();
 check(!ownBody.querySelector("a"),"Old precise response reappeared after sender downgrade");
 Object.assign(state.liveReadRows[0],{precision_mode:"approximate",precision_revision:2});
 await own.onclick();
 check(!ownBody.querySelector("a[href]"),"Same timestamp after consent change restored a retired fix");
 // Simulate a fresh card instance after a conversation redraw. No prior
 // node, map consent or coordinate link is carried into the new view.
 own._closeLocation();own.remove();hideOwn.remove();ownBody.remove();
 own=document.createElement("button");hideOwn=document.createElement("button");ownBody=document.createElement("span");
 own.dataset.liveShare=liveShare.id.toUpperCase();
 byId("messageThread").append(own,hideOwn,ownBody);
 attachLiveLocationViewer(own,hideOwn,ownBody,own.dataset.liveShare,"alice",state.peer);
 await own.onclick();
 check(!ownBody.querySelector("a[href]"),"Rebuilt sender preview restored a retired fix");
 state.liveReadRows[0].updated_at=new Date(Date.parse(state.liveReadRows[0].updated_at)+1).toISOString();
 await own.onclick();
 const coarse=ownBody.querySelector("a[href]");
 check(coarse&&coarse.href.includes("#map=12/")&&!coarse.href.includes("48.12345"),"Missing fresh approximate preview");
 const stopping=endLiveShare();
 check(!coarse.hasAttribute("href")&&!own.dataset.liveOpened,"Stop retained a local preview");
 await stopping;
 const afterStopReads=reads();
 await own.onclick();
 check(reads()===afterStopReads&&!ownBody.querySelector("a[href]"),"Confirmed stop allowed a stale sender preview to reopen");
 own._closeLocation();
 attachLiveLocationViewer(own,hideOwn,ownBody,own.dataset.liveShare,"alice",state.peer);
 await own.onclick();
 check(reads()===afterStopReads&&!ownBody.querySelector("a[href]"),"Rebuilt card reopened a confirmed stopped grant");
 own.remove();hideOwn.remove();ownBody.remove();delete state.liveReadRows;
 byId("messagesPanel").classList.add("hidden");
 state.calls.length=0;
 await start();
 const listing=recoverLiveShares();
 await wait(()=>!!state.sendList);
 await endLiveShare();
 state.sendList();
 await listing;
 check(!document.querySelector("#liveLocationRecovery .card")&&!liveShare&&!state.watching,"Stopped share reappeared");
 const staleListing=recoverLiveShares();
 await wait(()=>!!state.sendList);
 state.sendList();
 await staleListing;
 check(!document.querySelector("#liveLocationRecovery .card"),"A subsequent stale recovery snapshot restored the stopped share");

 // Exercise the real page event wiring with synthetic PageTransitionEvents;
 // no real geolocation or back/forward navigation is performed here.
 await start();
 state.calls.length=0;
 const oldFix=state.oldFix;
 state.failStop=true;
 window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true}));
 check(!state.watching,"Pagehide did not stop the local watch synchronously");
 await wait(()=>!liveStopPending);
 check(liveShare?.stopRequested,"Failed navigation stop lost retry context");
 window.dispatchEvent(new Event("offline"));
 check(liveStatus.textContent===liveStopText(2)&&!liveStop.disabled,"Offline event hid the unconfirmed stop warning");
 await oldFix({timestamp:Date.now(),coords:{latitude:0,longitude:0,accuracy:2}});
 check(!state.calls.some(([p])=>p==="update_live_location_v2"),"Queued GPS fix transmitted after navigation");
 state.failStop=false;
 state.recoveryRows=[];
 window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true}));
 await wait(()=>!liveShare);
 await wait(()=>!!state.sendList);
 state.sendList();
 await wait(()=>byId("liveLocationRecovery").textContent===liveRecoveryText(2));
 check(!state.watching&&state.calls.filter(([p])=>p==="stop_live_location").length===2,
  "Restoration must retry the exact stopped grant without restarting the watch");
 delete state.recoveryRows;

 // Foreground/reconnect cannot resume a stale precision grant from a second
 // signed-in session. Exercise the real event and watch wiring in Chromium.
 for(const precise of [false,true]){
  await start(precise);
  state.calls.length=0;
  state.holdConsent=true;
  state.consentRead=false;
  state.recoveryRows=[{share_id:liveShare.id,recipient_id:state.peer,expires_at:new Date(liveShare.expires).toISOString()}];
  const priorFix=state.oldFix;
  window.dispatchEvent(new Event("online"));
  await wait(()=>!!state.sendList);
  state.sendList();
  await wait(()=>!!state.releaseConsent);
  check(state.consentRead&&liveShare.awaitingRecovery,"Reconnect must check projected consent");
  await priorFix({timestamp:Date.now(),coords:{latitude:0,longitude:0,accuracy:2}});
  check(!state.calls.some(([p])=>p==="update_live_location_v2"),"Fix transmitted before consent confirmation");
  state.precision=precise?"approximate":"precise";
  state.revision++;
  state.releaseConsent();
  await wait(()=>!liveShare&&!liveStopPending);
  await priorFix({timestamp:Date.now(),coords:{latitude:0,longitude:0,accuracy:2}});
  check(!state.watching&&state.calls.filter(([p])=>p==="stop_live_location").length===1&&
   !state.calls.some(([p])=>p==="update_live_location_v2"),"Changed consent was not safely revoked");
  delete state.recoveryRows;
  state.holdConsent=false;
 }
 state.calls.length=0;

 await start();
 byId("notificationsList").textContent="private";
 byId("notificationsOpen").textContent="🔔 4";
 byId("notificationsPanel").classList.remove("hidden");
 const change=setSession(state.account("charlie"));
 check(!state.watching&&!liveShare&&!byId("notificationsList").textContent&&byId("notificationsOpen").textContent==="🔔"
  &&byId("notificationsPanel").classList.contains("hidden"),"Previous account still visible");
 await change;
 await setSession(state.account("alice"));
 await state.oldFix({timestamp:Date.now(),coords:{latitude:0,longitude:0,accuracy:2}});
 check(!state.calls.some(([p])=>p==="update_live_location_v2"),"Stale callback transmitted a fix");

 await start();
 session.expires_at=Date.now()/1000+12;
 state.calls.length=0;
 state.failStop=true;
 byId("logout").click();
 check(!state.watching,"Logout did not immediately stop the local watch");
 await wait(()=>!!state.renew);
 state.renew();
 await wait(()=>!logoutInProgress);
 check(liveShare?.stopRequested&&!state.watching&&session?.access_token==="renewed"&&
  JSON.parse(localStorage.getItem(sessionKey))?.access_token==="renewed"&&
  !state.calls.some(([p])=>p==="logout"),"Unconfirmed stop lost retry context");
 state.failStop=false;
 byId("logout").click();
 await wait(()=>!logoutInProgress);
 check(!session&&!state.watching&&!liveShare&&!localStorage.getItem(sessionKey),"Retry did not finish logout");
 const flow=state.calls.filter(([p])=>["token","stop_live_location","logout","update_live_location_v2"].includes(p));
 check(flow.map(([p])=>p).join(",")==="token,stop_live_location,stop_live_location,logout","Unexpected order of logout requests");
 check(flow.slice(1).every(([,token])=>token==="Bearer renewed"),"Wrong token during logout");

 await setSession(state.account("alice"));
 state.holdLogout=true;
 byId("logout").click();
 await wait(()=>!!state.finishLogout);
 await setSession(state.account("charlie"));
 state.finishLogout();
 await wait(()=>!logoutInProgress);
 check(session?.user?.id==="charlie","Old logout cleared the next account");
}

// Exercise the real DOM anchor, not only the simulated receiver element.
// The request is held deliberately so the pending state is observable.
async function exerciseReceiverLinks(){
 const state=window.gpsTest,byId=id=>document.getElementById(id);
 function check(value,message){if(!value)throw Error(message);}
 async function wait(condition){
  for(let i=0;i<200;i++){
   if(condition())return;
   await new Promise(resolve=>setTimeout(resolve,25));
  }
  throw Error("Timeout waiting for held receiver response");
 }
 const viewer=session.user.id,other=state.peer,share="12345678-1234-1234-1234-123456789abc";
 const selector=byId("messageRecipient");
 selector.replaceChildren(new Option("Bob",other));
 selector.value=other;
 lastRenderedConversation=viewer+":"+other;
 byId("messagesPanel").classList.remove("hidden");
 const previousMap=window.L,previousLoader=loadLocationMapAssets;
 const wrapper=document.createElement("div"),open=document.createElement("button"),hide=document.createElement("button"),body=document.createElement("div");
 wrapper.append(open,hide,body);
 document.body.append(wrapper);
 attachLiveLocationViewer(open,hide,body,share,viewer,other);
 const expires_at=new Date(Date.now()+900000).toISOString();
 // Use explicit server sample times. A fast browser can complete both reads
 // within one millisecond, which is a replay, not a fresh downgraded fix.
 const originalSample=Date.now()-1000;
 const row=(revision,mode,sample=originalSample)=>({latitude:48.12345,longitude:11.54321,accuracy_m:5,
  updated_at:new Date(sample).toISOString(),expires_at,precision_mode:mode,precision_revision:revision});
 try{
  state.holdRead=false;
  // No opt-in has occurred at revision zero. An inconsistent response must
  // expose neither an exact URL nor a button that could request map tiles.
  state.liveReadRows=[row(0,"precise")];
  await open.onclick();
  check(!body.querySelector("a,button")&&!open._liveMap&&!open.disabled,"Precise link exposed without a consent revision");
  state.liveReadRows=[row(1,"precise")];
  await open.onclick();
  const old=body.querySelector("a[href]");
  check(old&&old.href.includes("48.12345"),"Initial authorized precise link missing");
  // Use real DOM nodes and a local tile stub. No coordinates leave the fixture.
  let removed=0,tiles;
  const tileUrl="https://tile.openstreetmap.org/16/1/2.png",tileCoords={z:16,x:1,y:2};
  window.L={
   map(node){return {setView(){node.dataset.testMap="shown";return this;},remove(){removed++;},invalidateSize(){}};},
   marker(){return {addTo(){return this;}};},tileLayer(){tiles={getTileUrl(){return tileUrl;},addTo(){}};return tiles;}
  };
  loadLocationMapAssets=async()=>{};
  await body.querySelector("button").onclick();
  const map=body.querySelector("[data-test-map]"),mappedLink=body.querySelector("a[href]");
  check(map&&mappedLink&&!old.hasAttribute("href"),"Authorized map missing");
  const retiredTiles=tiles;
  check(retiredTiles.getTileUrl(tileCoords)===tileUrl,"Authorized map must allow its tile URL");
  state.holdRead=true;
  const refresh=open.onclick();
  check(!map.isConnected&&!open._liveMap&&!open._liveMarker&&!open._liveMapDiv&&removed===1,"Map retained during authorization");
  check(!mappedLink.hasAttribute("href")&&!body.querySelector("a[href]"),"Map link retained during authorization");
  check(retiredTiles.getTileUrl(tileCoords).startsWith("data:image/"),"Detached map must not hand off an external tile URL");
  await wait(()=>!!state.releaseRead);
  check(open.disabled&&!old.hasAttribute("href")&&old.href==="","Pending read retained a native link URL");
  const aux=new MouseEvent("auxclick",{button:1,cancelable:true,bubbles:true});
  check(!mappedLink.dispatchEvent(aux)&&aux.defaultPrevented,"Retired link accepted auxiliary activation");
  state.liveReadRows=[row(2,"approximate")];
  state.releaseRead();
  await refresh;
  check(!body.querySelector("a[href]")&&!open._liveMap&&!old.hasAttribute("href"),"A new consent revision restored the old measurement");
  const newer=open.onclick();
  await wait(()=>!!state.releaseRead);
  state.liveReadRows=[row(2,"approximate",originalSample+500)];
  state.releaseRead();
  await newer;
  const fresh=body.querySelector("a[href]");
  check(fresh&&fresh!==old&&!old.hasAttribute("href")&&!fresh.href.includes("48.12345"),"Downgrade failed to retire precise link");
  check(!open._liveMap&&!body.querySelector("[data-test-map]")&&body.querySelector("button"),"Downgrade did not require a separate map choice");
  const denied=open.onclick();
  await wait(()=>!!state.releaseRead);
  check(!fresh.hasAttribute("href")&&fresh.href==="","Second pending read retained map URL");
  state.liveReadRows=[];
  state.releaseRead();
  await denied;
  check(!body.querySelector("a[href]")&&!open.disabled&&!open.dataset.liveOpened,"Denied read retained location navigation");
 }finally{
  state.holdRead=false;
  state.releaseRead?.();
  open._closeLocation();
  wrapper.remove();
  window.L=previousMap;loadLocationMapAssets=previousLoader;
  delete state.liveReadRows;
 }
}

// Use a valid member ID so the real paginated block read runs. Hold the
// block response while the actual page attempts a restart and an old fix.
async function exercisePendingBlock(deny){
 const state=window.gpsTest,byId=id=>document.getElementById(id);
 const check=(ok,message)=>{if(!ok)throw Error(message);};
 const until=async predicate=>{
  for(let n=0;n<200;n++){if(predicate())return;await new Promise(r=>setTimeout(r,20));}
  throw Error("Timeout waiting for "+predicate);
 };
 await setSession(state.account(deny?"10000000-0000-4000-8000-000000000001":"10000000-0000-4000-8000-000000000002"));
 check(await loadBlocks()&&blocksSnapshotKnown,"Expected the initial complete block snapshot");
 const target=state.peer,sel=byId("messageRecipient");
 sel.replaceChildren(new Option("Bob",target));sel.value=target;
 byId("liveLocationPrecise").click();
 await liveStart.onclick();
 check(state.watching&&liveShare?.precision==="precise","Expected a precise share before blocking");
 const lastFix=state.oldFix;
 const message=byId("messageThread"),panel=byId("messagesPanel");
 panel.classList.remove("hidden");
 lastRenderedConversation=session.user.id+":"+target;
 const open=document.createElement("button"),hide=document.createElement("button"),body=document.createElement("span");
 open.dataset.liveShare=liveShare.id;
 message.append(open,hide,body);
 attachLiveLocationViewer(open,hide,body,liveShare.id,session.user.id,target);
 state.liveReadRows=[{latitude:48,longitude:11,precision_mode:"precise",precision_revision:1,
  updated_at:new Date().toISOString(),expires_at:new Date(Date.now()+600000).toISOString()}];
 await open.onclick();
 const link=body.querySelector("a[href]");
 check(link,"Expected an open location link");
 let release,posts=0,committed=false;
 const fetchBefore=window.fetch;
 window.fetch=async (url,options={})=>{
  const u=new URL(url,location.href);
  if(u.pathname.endsWith("/user_blocks")){
   if(options.method==="POST"){
    posts++;
    await new Promise(resolve=>{release=resolve;});
    if(deny)return Response.json({message:"Block rejected"},{status:403});
    committed=true;
    return new Response(null,{status:201});
   }
   return Response.json(committed&&!u.searchParams.has("blocked_id")?[{blocked_id:target}]:[]);
  }
  return fetchBefore(url,options);
 };
 try{
  state.calls.length=0;
  byId("blockContact").click();
  check(!state.watching&&!link.hasAttribute("href"),"Block intent must immediately retire the watch and link");
  await until(()=>release&&!liveShare&&!liveStopPending);
  await lastFix({timestamp:Date.now(),coords:{latitude:48,longitude:11,accuracy:2}});
  await open.onclick();await liveStart.onclick();
  check(!state.watching&&!body.querySelector("a[href]")&&!state.calls.some(([p])=>
   ["update_live_location_v2","start_live_location","read_live_location_v2"].includes(p)),
   "Pending block allowed GPS to reopen or transmit");
  release();await until(()=>!byId("blockContact").disabled);
  check(blockedIds.includes(target)===!deny&&posts===1&&state.calls.filter(([p])=>p==="stop_live_location").length===1,
   "Block must reconcile the server result and revoke the share exactly once");
  check(!state.watching&&!liveShare&&!link.hasAttribute("href")&&!pendingLocationBlock,
   "Block completion must never silently resume sharing");
 }finally{release?.();window.fetch=fetchBefore;delete state.liveReadRows;}
}

const html=readFileSync(new URL("../index.html",import.meta.url),"utf8");
const browser=await chromium.launch({channel:"chrome"});
try{
 console.log("Chrome",browser.version());
 for(const viewport of [{width:360,height:800},{width:390,height:844},{width:1280,height:800}]){
  const page=await browser.newPage({viewport,serviceWorkers:"block"});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  page.on("dialog",dialog=>{errors.push(dialog.message());void dialog.dismiss();});
  const url="https://zazimo.invalid/";
  await page.route("**/*",route=>route.request().url()===url?route.fulfill({contentType:"text/html",body:html}):route.abort());
  await page.addInitScript(installMocks);
  await page.goto(url);
  await page.evaluate(exerciseLogout);
  await page.evaluate(exerciseReceiverLinks);
  await page.evaluate(exercisePendingBlock,true);
  await page.evaluate(exercisePendingBlock,false);
  assert.deepEqual(errors,[]);
  console.log("GPS block success and rejection, map and local preview retirement, precision controls, logout, retry, page lifecycle and account switching passed",viewport.width);
  await page.close();
 }
}finally{await browser.close();}
