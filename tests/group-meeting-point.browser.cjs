'use strict';
const assert=require("node:assert/strict");
const { chromium }=require("playwright");
const html=require("node:fs").readFileSync(require.resolve("../index.html"),"utf8");

async function scenario(browser,width){
 const page=await browser.newPage({viewport:{width,height:844},locale:"sk-SK",serviceWorkers:"block"});
 const errors=[],mapRequests=[];
 page.on("pageerror",e=>errors.push(e.message));
 await page.route("**/*",route=>{
  const url=new URL(route.request().url());
  if(url.hostname==="app.invalid"&&route.request().isNavigationRequest())return route.fulfill({contentType:"text/html",body:html});
  if(/openstreetmap|nominatim|leaflet/i.test(url.href))mapRequests.push(url.href);
  return route.abort();
 });
 await page.addInitScript(()=>{
  const group={id:"test-group",name:"Synthetic group",owner_id:"member",city:"",description:""};
  const other={id:"test-other",name:"Synthetic other",owner_id:"other",city:"",description:""};const state=window.groupTest={group,other,posts:[],writes:[],gpsCalls:0,interactionCalls:[],directoryCalls:[],joined:false,lostMembershipReceipt:true,directoryFailure:false};
  Object.defineProperty(navigator,"geolocation",{configurable:true,value:{getCurrentPosition(success){
   state.gpsCalls++;
   success({coords:{latitude:48.2,longitude:17.1}});
  }}});
  window.fetch=async (url,options={})=>{
   const path=new URL(url,location.href).pathname;
   if(path==="/rest/v1/community_posts"){
    if(options.method==="POST"){
     const post=JSON.parse(options.body);state.writes.push(post);
     state.posts.unshift({...post,id:"test-post-"+state.writes.length,created_at:"2026-12-29T12:00:00Z"});
     return Response.json([state.posts[0]]);
    }
    return Response.json(state.posts);
   }
   if(path==="/rest/v1/community_groups"||path==="/rest/v1/community_members"){
    state.directoryCalls.push({path,method:options.method||"GET",body:options.body||null});
    if(path.endsWith("community_groups")&&!options.method){
     if(state.directoryFailure)return Response.json({message:"Synthetic read failure"},{status:503});
     const filter=new URL(url,location.href).searchParams.get("id");
     const selected=filter?.startsWith("in.(")?filter.slice(4,-1).split(","):null;
     return Response.json([group,other].filter(g=>!selected||selected.includes(g.id)));
    }
    const row={group_id:"test-other",user_id:"member"},q=new URL(url,location.href).searchParams;
    if(options.method==="POST"){state.joined=true;if(state.lostMembershipReceipt){state.lostMembershipReceipt=false;throw Error("Lost membership receipt");}return Response.json([row]);}
    if(options.method==="DELETE"){state.joined=false;return Response.json([row]);}
    const filter=q.get("group_id"),included=filter?.startsWith("in.(")&&filter.slice(4,-1).split(",").includes(row.group_id);
    return Response.json(state.joined&&(!filter||filter==="eq.test-other"||included)?[row]:[]);
   }
   if(path==="/rest/v1/community_post_reactions"||path==="/rest/v1/community_post_comments"){state.interactionCalls.push({path,method:options.method||"GET"});return Response.json([]);}
   if(path.endsWith("/is_platform_admin"))return Response.json(false);
   return Response.json([]);
  };
 });
 await page.goto("https://app.invalid/");
 await page.locator("#languageSelect").selectOption("sk");
 await page.evaluate(async ()=>{
  session={user:{id:"member"},access_token:"fixture-only"};
  const discussion=document.getElementById("groupDiscussion");
  for(let p=discussion.parentElement;p&&p!==document.body;p=p.parentElement)p.classList.remove("hidden");
  await openDiscussion(groupTest.group);
 });
 const field=page.locator("#groupPostBody"),map=page.locator("#groupLocation + button"),dialog=page.locator("#manualLocationDialog");
 const footer="📍 Standort: 48.13715, 11.57549";
 async function consent(button,accepted){
  const confirmed=page.waitForEvent("dialog").then(async prompt=>{
   assert.equal(prompt.type(),"confirm");assert.match(prompt.message(),/súradnice/i);
   if(accepted)await prompt.accept();else await prompt.dismiss();
  });
  await Promise.all([button.click(),confirmed]);
 }
 async function point(lat,lon){
  await page.locator("#manualLat").fill(lat);await page.locator("#manualLon").fill(lon);
  await page.locator('#manualLocationForm button[type="submit"]').click();
 }
 try{
  await field.fill("Stretneme sa pri vchode.");
  await consent(map,false);
  assert.equal(await dialog.isVisible(),false);assert.equal(await field.inputValue(),"Stretneme sa pri vchode.");
  await consent(map,true);await dialog.waitFor();
  await point("48.13715","11.57549");
  assert.equal(await field.inputValue(),"Stretneme sa pri vchode.\n\n"+footer);
  assert.equal(await dialog.isVisible(),false);
  assert.equal(await page.evaluate(()=>groupTest.writes.length),0);
  assert.equal(await page.evaluate(()=>groupTest.gpsCalls),0);
  await consent(page.locator("#groupLocation"),true);
  assert.equal(await field.inputValue(),"Stretneme sa pri vchode.\n\n📍 Standort: 48.20000, 17.10000");
  assert.equal(await page.evaluate(()=>groupTest.gpsCalls),1);
  assert.equal(await page.evaluate(()=>groupTest.writes.length),0);
  // A browser provider can ignore its timeout, throw synchronously or return after suspension.
  const gpsRecovery=await page.evaluate(()=>{
   const field=document.getElementById("groupPostBody"),button=document.getElementById("groupLocation"),status=document.getElementById("groupPostStatus");
   const originalGeo=navigator.geolocation,originalConfirm=window.confirm,originalTimeout=window.setTimeout,originalClear=window.clearTimeout;
   let success,expire,calls=0,throwProvider=false;
   const descriptor=Object.getOwnPropertyDescriptor(document,"hidden");
   window.confirm=()=>true;
   Object.defineProperty(navigator,"geolocation",{configurable:true,value:{getCurrentPosition(ok){calls++;success=ok;if(throwProvider)throw Error("Provider failed");}}});
   window.setTimeout=(fn,ms,...args)=>{if(ms===15000){expire=()=>fn(...args);return 123456789;}return originalTimeout(fn,ms,...args);};
   window.clearTimeout=id=>{if(id!==123456789)originalClear(id);};
   const position={coords:{latitude:0,longitude:0}};
   const edit=text=>{field.value=text;field.dispatchEvent(new Event("input",{bubbles:true}));};
   try{
    edit("Timeout draft");button.onclick();const pending=button.disabled;const late=success;expire();late(position);
    const timeout=pending&&!button.disabled&&field.value==="Timeout draft"&&!!status.textContent;
    button.onclick();const duplicate=success;success(position);const applied=field.value.includes("0.00000, 0.00000");duplicate({coords:{latitude:1,longitude:1}});
    const once=applied&&field.value.includes("0.00000, 0.00000")&&!button.disabled;
    edit("Hidden draft");button.onclick();const hiddenReply=success;
    Object.defineProperty(document,"hidden",{configurable:true,value:true});
    document.dispatchEvent(new Event("visibilitychange"));hiddenReply(position);
    const hidden=field.value==="Hidden draft"&&!button.disabled;
    if(descriptor)Object.defineProperty(document,"hidden",descriptor);else delete document.hidden;
    edit("Throw draft");throwProvider=true;button.onclick();throwProvider=false;
    const thrown=!button.disabled&&field.value==="Throw draft";
    edit("Invalid draft");button.onclick();success({coords:{latitude:91,longitude:0}});
    const invalid=!button.disabled&&field.value==="Invalid draft";
    edit("Publishing draft");const before=groupMeetingContext(),count=calls;groupPublishScope=new AbortController();button.onclick();
    const publishing=before!==null&&groupMeetingContext()===null&&calls===count;groupPublishScope=null;
    return {timeout,once,hidden,thrown,invalid,publishing};
   }finally{
    cancelGroupGps();groupPublishScope=null;window.confirm=originalConfirm;window.setTimeout=originalTimeout;window.clearTimeout=originalClear;
    Object.defineProperty(navigator,"geolocation",{configurable:true,value:originalGeo});
    if(descriptor)Object.defineProperty(document,"hidden",descriptor);else delete document.hidden;
   }
  });
  assert.deepEqual(gpsRecovery,{timeout:true,once:true,hidden:true,thrown:true,invalid:true,publishing:true});
  // Context can retire while a native consent prompt is open; do not create a null-context chooser.
  const retiredConsent=await page.evaluate(()=>{
   const original=window.confirm,button=document.querySelector("#groupLocation + button");
   const descriptor=Object.getOwnPropertyDescriptor(document,"hidden");
   try{
    window.confirm=()=>{Object.defineProperty(document,"hidden",{configurable:true,value:true});return true;};
    button.onclick();
    return !manualDialog.open;
   }finally{
    window.confirm=original;
    if(descriptor)Object.defineProperty(document,"hidden",descriptor);else delete document.hidden;
   }
  });
  assert.equal(retiredConsent,true);
  await field.fill("x".repeat(1990));
  await consent(map,true);await point("48.13715","11.57549");
  assert.equal(await dialog.isVisible(),true);assert.equal(await field.inputValue(),"x".repeat(1990));
  assert.match(await page.locator("#locationMapStatus").textContent(),/nie je dosť miesta/);
  await page.locator("#manualLocationCancel").click();
  await field.fill("Stale draft");
  await consent(map,true);
  await page.evaluate(async ()=>{closeDiscussion();await openDiscussion(groupTest.group);document.getElementById("groupPostBody").value="Fresh draft";});
  await point("48.13715","11.57549");
  assert.equal(await field.inputValue(),"Fresh draft");
  assert.equal(await dialog.isVisible(),false);
  await field.fill("Stretneme sa pri vchode.");
  await consent(map,true);await point("48.13715","11.57549");
  await page.locator('#groupPostForm button[type="submit"]').click();
  await page.waitForFunction(()=>groupTest.writes.length===1);
  assert.equal(await page.evaluate(()=>groupTest.writes[0].body),"Stretneme sa pri vchode.\n\n"+footer);
  const link=page.locator("#groupPosts a").filter({hasText:"Otvoriť na mape"});
  await link.waitFor();
  assert.equal(await link.getAttribute("href"),"https://www.openstreetmap.org/?mlat=48.13715&mlon=11.57549#map=16/48.13715/11.57549");
  assert.equal(await link.getAttribute("rel"),"noopener noreferrer");
  await page.evaluate(()=>refreshSocialFeed());
  const feedLink=page.locator("#feedPosts a").filter({hasText:"Otvoriť na mape"});
  assert.equal(await feedLink.count(),1);
  assert.equal(await feedLink.getAttribute("href"),await link.getAttribute("href"));
  // Test actual composer recovery, including a Storage request that ignores cancellation.
  const publishing=await page.evaluate(async()=>{
   const g=groupTest.group,original=api,originalConfirm=window.confirm,originalTimer=window.setTimeout,originalPosts=groupTest.posts;
   const form=document.getElementById("groupPostForm"),field=document.getElementById("groupPostBody"),photo=document.getElementById("groupPostPhoto"),status=document.getElementById("groupPostStatus"),button=form.querySelector('button[type="submit"]');
   let mode="lostText",writes=[],uploads=[],cleanup=[],posts=[],entered,release,expire,lateUpload=0,confirmations=0;
   window.confirm=()=>{confirmations++;return false;};
   api=async(path,options,canSend,...rest)=>{
    if(path.startsWith("/storage/v1/object/community-photos/")&&options?.method==="POST"){
     if(mode==="stallUpload"){entered();await new Promise(resolve=>release=resolve);}
     if(!canSend())throw Error("retired upload");
     if(mode==="stallUpload")lateUpload++;
     uploads.push(path);return {Key:path.slice("/storage/v1/object/".length)};
    }
    if(path==="/storage/v1/object/community-photos"&&options?.method==="DELETE"){
     if(!canSend())throw Error("retired cleanup");cleanup.push(JSON.parse(options.body));return [];
    }
    if(path.startsWith("/rest/v1/community_posts")&&options?.method==="POST"){
     if(!canSend())throw Error("retired post");
     const body=JSON.parse(options.body),row={...body,id:"fixture-post-"+(writes.length+1),created_at:"2026-12-30T12:00:00Z"};
     writes.push(body);posts.unshift(row);
     if(mode==="lostText"||mode==="lostPhoto")throw Error("receipt lost");
     return [row];
    }
    if(path.startsWith("/rest/v1/community_posts?")){
     if(!canSend())throw Error("retired read");
     const q=new URL("https://fixture.invalid"+path).searchParams;
     return q.has("photo_path")?posts.filter(x=>"eq."+x.photo_path===q.get("photo_path")):posts;
    }
    return original(path,options,canSend,...rest);
   };
   const submit=()=>form.onsubmit({preventDefault(){},currentTarget:form});
   const selectFile=(bytes=[255,216,255,1])=>{const transfer=new DataTransfer();transfer.items.add(new File([new Uint8Array(bytes)],"fixture.jpg",{type:"image/jpeg"}));photo.files=transfer.files;return photo.files[0];};
   try{
    await openDiscussion(g);field.value="Unconfirmed text";await submit();
    const textUncertain=writes.length===1&&field.value==="Unconfirmed text"&&status.textContent.includes("potvrdiť")&&!button.disabled;
    await submit();const noReplay=writes.length===1&&confirmations===1;
    await openDiscussion(g);mode="normal";field.value="Invalid photo";selectFile([1,2,3]);await submit();
    const wrongHeader=uploads.length===0&&writes.length===1&&!button.disabled&&status.textContent.includes("formátu")&&field.value==="Invalid photo";
    await openDiscussion(g);field.value="Stalled header";const stalledFile=selectFile();
    const headerWaiting=new Promise(resolve=>entered=resolve);
    Object.defineProperty(stalledFile,"slice",{value:()=>({arrayBuffer(){entered();return new Promise(resolve=>release=resolve);}})});
    expire=null;
    window.setTimeout=(fn,ms,...args)=>{if(ms===15000&&!expire){expire=()=>fn(...args);return originalTimer(()=>{},60000);}return originalTimer(fn,ms,...args);};
    const stalledHeader=submit();await headerWaiting;expire();await stalledHeader;
    const headerTimeout=uploads.length===0&&writes.length===1&&!button.disabled&&status.textContent.includes("overiť")&&field.value==="Stalled header";
    release(new Uint8Array([255,216,255,1]).buffer);await new Promise(resolve=>originalTimer(resolve,0));
    const lateHeader=uploads.length===0&&writes.length===1;
    window.setTimeout=originalTimer;expire=null;
    await openDiscussion(g);field.value="Changed photo";const oldFile=selectFile();
    const changeWaiting=new Promise(resolve=>entered=resolve);
    Object.defineProperty(oldFile,"slice",{value:()=>({arrayBuffer(){entered();return new Promise(resolve=>release=resolve);}})});
    const changedHeader=submit();await changeWaiting;selectFile();photo.dispatchEvent(new Event("change"));release(new Uint8Array([255,216,255,1]).buffer);await changedHeader;
    const changedSelection=uploads.length===0&&writes.length===1&&!button.disabled&&field.value==="Changed photo";
    await openDiscussion(g);mode="lostPhoto";field.value="Photo caption";selectFile();await submit();
    const photoRecovered=writes.length===2&&uploads.length===1&&!field.value&&!photo.files.length&&status.textContent.includes("potvrdený")&&cleanup.length===0;
    await openDiscussion(g);mode="stallUpload";field.value="Stalled attachment";selectFile();
    window.setTimeout=(fn,ms,...args)=>{if(ms===30000&&!expire){expire=()=>fn(...args);return originalTimer(()=>{},60000);}return originalTimer(fn,ms,...args);};
    const waiting=new Promise(resolve=>entered=resolve),pending=submit();await waiting;expire();await pending;
    const timeoutRecovered=!button.disabled&&writes.length===2&&field.value==="Stalled attachment";
    closeDiscussion();await openDiscussion(g);field.value="Fresh text";release();await new Promise(resolve=>originalTimer(resolve,0));
    const retiredUpload=lateUpload===0&&writes.length===2&&field.value==="Fresh text";
    window.setTimeout=originalTimer;mode="normal";await submit();
    const normal=writes.length===3&&writes[2].body==="Fresh text"&&!field.value&&!button.disabled;
    return {textUncertain,noReplay,wrongHeader,headerTimeout,lateHeader,changedSelection,photoRecovered,timeoutRecovered,retiredUpload,normal};
   }finally{window.setTimeout=originalTimer;window.confirm=originalConfirm;api=original;groupTest.posts=originalPosts;await openDiscussion(g);}
  });
  assert.deepEqual(publishing,{textUncertain:true,noReplay:true,wrongHeader:true,headerTimeout:true,lateHeader:true,changedSelection:true,photoRecovered:true,timeoutRecovered:true,retiredUpload:true,normal:true});
  // Retain the old controls to simulate a queued event after reopening.
  const isolation=await page.evaluate(async ()=>{
   const old=document.querySelector("#groupPosts article"),reaction=old.querySelector('button[aria-label="Gefällt mir"]'),details=old.querySelector("details"),form=details.querySelector("form");
   await new Promise(resolve=>setTimeout(resolve,30));
   details.open=true;await new Promise(resolve=>setTimeout(resolve,30));
   form.querySelector("textarea").value="Retired draft";
   const oldSubmit=form.onsubmit,oldReaction=reaction.onclick,oldToggle=details.ontoggle;
   closeDiscussion();await openDiscussion(groupTest.group);
   await new Promise(resolve=>setTimeout(resolve,30));
   const before=groupTest.interactionCalls.length;
   await oldReaction();await oldSubmit({preventDefault(){}});await oldToggle();
   await new Promise(resolve=>setTimeout(resolve,30));
   const retiredCalls=groupTest.interactionCalls.slice(before);
   const fresh=document.querySelector("#groupPosts article"),freshReaction=fresh.querySelector('button[aria-label="Gefällt mir"]');
   await freshReaction.onclick();
   return {retiredCalls,freshCalls:groupTest.interactionCalls.slice(before+retiredCalls.length)};
  });
  assert.deepEqual(isolation.retiredCalls,[]);
  assert.ok(isolation.freshCalls.some(x=>x.path.endsWith("community_post_reactions")&&x.method==="POST"));
  // A failed read and an ambiguous write must never make stale reaction controls actionable.
  const reactionRecovery=await page.evaluate(async()=>{
   const p={id:"reaction-fixture"},g=groupTest.group,original=api;
   let failRead=true,failWrite=false,own=null,writes=0,reads=0;
   api=async(path,options,canSend,...rest)=>{
    if(!path.startsWith("/rest/v1/community_post_reactions"))return original(path,options,canSend,...rest);
    if(canSend&&!canSend())throw Error("retired");
    if(options?.method){
     writes++;
     const before=own;
     if(options.method==="DELETE")own=null;
     else own={user_id:"member",reaction:JSON.parse(options.body).reaction};
     if(failWrite)throw Error("response lost");
     return [{post_id:p.id,...(options.method==="DELETE"?before:own)}];
    }
    reads++;
    if(failRead)throw Error("offline");
    return own?[{post_id:p.id,...own}]:[];
   };
   let active=true;const root=groupReactions(p,g,()=>active);document.body.append(root);
   const like=root.querySelector('button[aria-label="Gefällt mir"]'),retry=root.querySelector('button:not([aria-label])');
   await new Promise(resolve=>setTimeout(resolve,30));
   const initialBlocked=like.disabled&&!retry.hidden;
   await like.onclick();const noInitialWrite=writes===0;
   failRead=false;await retry.onclick();const loaded=!like.disabled&&retry.hidden;
   failWrite=true;failRead=true;await like.onclick();
   const ambiguousBlocked=like.disabled&&!retry.hidden;await like.onclick();
   const noDuplicate=writes===1;
   failRead=false;failWrite=false;await retry.onclick();
   const recovered=!like.disabled&&retry.hidden&&like.getAttribute("aria-pressed")==="true";
   await like.onclick();const removed=like.getAttribute("aria-pressed")==="false"&&writes===2;
   active=false;root.remove();api=original;
   return {initialBlocked,noInitialWrite,loaded,ambiguousBlocked,noDuplicate,recovered,removed,reads};
  });
  assert.deepEqual(reactionRecovery,{initialBlocked:true,noInitialWrite:true,loaded:true,ambiguousBlocked:true,noDuplicate:true,recovered:true,removed:true,reads:5});
  // A full page without the viewer's reaction needs an exact own-row lookup before mutation.
  const reactionCap=await page.evaluate(async()=>{
   const original=api;let ownReads=0,writes=[];
   api=async(path,options,canSend,...rest)=>{
    if(!path.startsWith("/rest/v1/community_post_reactions"))return original(path,options,canSend,...rest);
    if(options?.method){writes.push(options.method);return [{post_id:"reaction-cap",user_id:"member",reaction:"love"}];}
    if(path.includes("&user_id=eq.member")){ownReads++;return [{post_id:"reaction-cap",user_id:"member",reaction:"love"}];}
    return Array.from({length:1000},(_,i)=>({post_id:"reaction-cap",user_id:"other-"+i,reaction:"like"}));
   };
   const root=groupReactions({id:"reaction-cap"},groupTest.group,()=>true);document.body.append(root);
   const love=root.querySelector('button[aria-label="Liebe"]');
   await new Promise(resolve=>setTimeout(resolve,30));
   const selected=love.getAttribute("aria-pressed")==="true"&&!love.disabled;
   await love.onclick();
   root.remove();api=original;
   return {selected,ownReads,writes};
  });
  assert.deepEqual(reactionCap,{selected:true,ownReads:2,writes:["DELETE"]});
  // A concurrent change is not overwritten; a stalled write is bounded and
  // reconciled once. A delayed obsolete request must lose its dispatch guard.
  const reactionRace=await page.evaluate(async()=>{
   const original=api,originalTimer=window.setTimeout;
   let own={user_id:"member",reaction:"like"},calls=[],reads=0,mode="normal",expire,release,entered;
   const p={id:"reaction-race"};
   api=async(path,options,canSend,...rest)=>{
    if(!path.startsWith("/rest/v1/community_post_reactions"))return original(path,options,canSend,...rest);
    if(!canSend())throw Error("retired");
    if(!options?.method){reads++;return own?[{post_id:p.id,...own}]:[];}
    calls.push({path,method:options.method});
    if(mode==="stall"){
     entered();await new Promise(resolve=>release=resolve);
     if(!canSend())return [];
    }
    const expected=new URL("https://fixture.invalid"+path).searchParams.get("reaction");
    if(expected!=="eq."+own?.reaction)return [];
    const before=own;
    if(options.method==="DELETE")own=null;
    else own={user_id:"member",reaction:JSON.parse(options.body).reaction};
    return [{post_id:p.id,...(options.method==="DELETE"?before:own)}];
   };
   const root=groupReactions(p,groupTest.group,()=>true);document.body.append(root);
   const like=root.querySelector('button[aria-label="Gefällt mir"]'),love=root.querySelector('button[aria-label="Liebe"]'),wow=root.querySelector('button[aria-label="Wow"]');
   try{
    await new Promise(resolve=>originalTimer(resolve,30));
    own={user_id:"member",reaction:"love"};await like.onclick();
    const conflictPreserved=own.reaction==="love"&&love.getAttribute("aria-pressed")==="true"&&calls[0].path.includes("reaction=eq.like");
    mode="stall";
    const waiting=new Promise(resolve=>entered=resolve);
    window.setTimeout=(fn,ms,...args)=>{if(ms===15000&&!expire){expire=()=>fn(...args);return originalTimer(()=>{},60000);}return originalTimer(fn,ms,...args);};
    const pending=wow.onclick();await waiting;
    expire();await pending;
    const recovered=!wow.disabled&&love.getAttribute("aria-pressed")==="true"&&calls.length===2&&reads===3;
    release();await new Promise(resolve=>originalTimer(resolve,0));
    const retiredWrite=own.reaction==="love";
    mode="normal";await wow.onclick();
    return {conflictPreserved,recovered,retiredWrite,final:own.reaction,writes:calls.length,reads};
   }finally{window.setTimeout=originalTimer;root.remove();api=original;}
  });
  assert.deepEqual(reactionRace,{conflictPreserved:true,recovered:true,retiredWrite:true,final:"wow",writes:3,reads:4});
  // A reaction snapshot for another post is not a valid count or write basis.
  const reactionContext=await page.evaluate(async()=>{
   const original=api,p={id:"reaction-context"},scope=new AbortController();
   let mode="foreign",writes=0,entered,release,aborted=false,strict=true;
   api=async(path,options,canSend,...rest)=>{
    if(!path.startsWith("/rest/v1/community_post_reactions"))return original(path,options,canSend,...rest);
    strict=strict&&options.strictJson===true&&options.redirect==="error";
    if(options.method){writes++;return [];}
    if(mode==="stall"){options.signal.addEventListener("abort",()=>aborted=true,{once:true});entered();await new Promise(r=>release=r);}
    return [{post_id:mode==="foreign"?"another-post":p.id,user_id:"member",reaction:"like"}];
   };
   const root=groupReactions(p,groupTest.group,()=>true,scope);document.body.append(root);
   const like=root.querySelector('button[aria-label="Gefällt mir"]'),retry=root.querySelector('button:not([aria-label])');
   try{
    await new Promise(r=>setTimeout(r,30));await like.onclick();
    const rejected=like.disabled&&!retry.hidden&&!like.hasAttribute("aria-pressed")&&writes===0;
    mode="good";await retry.onclick();const recovered=!like.disabled&&like.getAttribute("aria-pressed")==="true";
    mode="stall";const waiting=new Promise(r=>entered=r);
    // Mutation response is unconfirmed; its subsequent read is in flight.
    const pending=like.onclick();await waiting;scope.abort();await pending;
    release();await new Promise(r=>setTimeout(r,0));
    return {rejected,recovered,aborted,strict,writes};
   }finally{scope.abort();root.remove();api=original;}
  });
  assert.deepEqual(reactionContext,{rejected:true,recovered:true,aborted:true,strict:true,writes:1});
  // Group comment reads and writes are scoped to one open details view.
  // Recovery after an ambiguous mutation is a read, not an automatic replay.
  const commentRecovery=await page.evaluate(async()=>{
   const original=api,originalConfirm=window.confirm;
   const p={id:"comment-fixture"},g=groupTest.group;
   let comments=[],writes=0,reads=0,invalid=false,failRead=true,mode="normal",entered,release,staleDispatches=0;
   const row=(id,body)=>({id,post_id:p.id,author_id:"member",body,created_at:"2026-12-30T12:00:00Z"});
   const pause=()=>new Promise(resolve=>setTimeout(resolve,30));
   api=async(path,options,canSend,...rest)=>{
    if(!path.startsWith("/rest/v1/community_post_comments"))return original(path,options,canSend,...rest);
    if(!canSend())throw Error("retired");
    if(!options?.method){
     reads++;if(failRead)throw Error("offline");
     return invalid?[{...row("wrong","Foreign"),post_id:"foreign"}]:comments.slice();
    }
    writes++;
    if(mode==="stall"){entered();await new Promise(resolve=>release=resolve);if(!canSend())return [];staleDispatches++;}
    if(options.method==="POST"){const body=JSON.parse(options.body).body,c=row("comment-"+writes,body);comments.unshift(c);return [c];}
    if(options.method==="DELETE"){const previous=comments.shift();if(mode==="lost")throw Error("receipt lost");return previous?[previous]:[];}
    throw Error("unexpected method");
   };
   const box=groupCommentControls(p,g,()=>true);document.body.append(box);
   const form=box.querySelector("form"),input=form.querySelector("textarea"),submit=form.querySelector("button"),refresh=[...box.children].find(x=>x.tagName==="BUTTON"),status=box.querySelector('[role="status"]');
   const send=()=>form.onsubmit({preventDefault(){}});
   const draft=value=>{input.value=value;input.dispatchEvent(new Event("input",{bubbles:true}));};
   window.confirm=()=>true;
   try{
    box.open=true;await pause();draft("First");
    await send();const readBlocked=submit.disabled&&!refresh.disabled&&writes===0;
    failRead=false;await refresh.onclick();await send();
    const posted=comments.length===1&&comments[0].body==="First"&&!input.value&&!submit.disabled;
    invalid=true;await refresh.onclick();
    const malformedBlocked=submit.disabled&&!refresh.disabled&&!box.textContent.includes("Foreign");
    invalid=false;await refresh.onclick();
    mode="lost";const del=box.querySelector("div.card button");await del.onclick();
    const reconciled=comments.length===0&&writes===2&&!submit.disabled&&status.textContent.includes("potvrdiť");
    mode="stall";draft("Old draft");
    const waiting=new Promise(resolve=>entered=resolve),pending=send();await waiting;
    box.open=false;await pause();box.open=true;await pause();draft("Fresh draft");
    const reopened=!submit.disabled&&status.textContent.includes("potvrdiť");
    release();await pending;await pause();
    const oldRetired=input.value==="Fresh draft"&&staleDispatches===0&&comments.length===0;
    mode="normal";await send();
    return {readBlocked,posted,malformedBlocked,reconciled,reopened,oldRetired,final:comments[0]?.body,writes,reads};
   }finally{box.remove();api=original;window.confirm=originalConfirm;}
  });
  assert.deepEqual(commentRecovery,{readBlocked:true,posted:true,malformedBlocked:true,reconciled:true,reopened:true,oldRetired:true,final:"Fresh draft",writes:4,reads:8});
  // Group post snapshots and moderation are bounded to the current discussion.
  const postsRecovery=await page.evaluate(async()=>{
   const original=api,originalConfirm=window.confirm,originalTimer=window.setTimeout;
   const g=groupTest.group,root=document.getElementById("groupPosts");
   const row={id:"moderation-fixture",group_id:g.id,author_id:"member",body:"Visible fixture",created_at:"2026-12-30T12:00:00Z",photo_path:null};
   let rows=[row],mode="normal",writes=0,reads=0,entered,release,expire,lateDispatch=0;
   api=async(path,options,canSend,...rest)=>{
    if(!path.startsWith("/rest/v1/community_posts?group_id="))return original(path,options,canSend,...rest);
    if(!canSend())throw Error("retired");
    if(options.method==="DELETE"){
     writes++;if(mode==="stallDelete"){entered();await new Promise(resolve=>release=resolve);if(!canSend())return [];lateDispatch++;}
     if(mode==="lost"){rows=[];throw Error("receipt lost");}
     return [{...row,group_id:"wrong"}];
    }
    reads++;
    if(mode==="foreign")return [{...row,group_id:"foreign",body:"Foreign fixture"}];
    if(mode==="stallRead"){entered();await new Promise(resolve=>release=resolve);return [{...row,body:"Late fixture"}];}
    return rows;
   };
   const count=()=>root.querySelectorAll("article").length;
   const button=()=>root.querySelector("article > button.favorite");
   window.confirm=()=>true;
   try{
    await loadGroupPosts();const oldDelete=button();
    mode="foreign";await loadGroupPosts();
    const foreignRejected=count()===0&&!root.textContent.includes("Foreign fixture")&&!!root.querySelector("[data-post-load] button");
    await oldDelete.onclick();const staleBlocked=writes===0;
    mode="normal";await root.querySelector("[data-post-load] button").onclick();
    const retryWorked=count()===1;
    mode="stallRead";
    const waiting=new Promise(resolve=>entered=resolve);
    window.setTimeout=(fn,ms,...args)=>{if(ms===15000&&!expire){expire=()=>fn(...args);return originalTimer(()=>{},60000);}return originalTimer(fn,ms,...args);};
    const pending=loadGroupPosts();await waiting;expire();await pending;
    const timeoutRecovered=count()===0&&!!root.querySelector("[data-post-load] button");
    mode="normal";await root.querySelector("[data-post-load] button").onclick();
    release();await new Promise(resolve=>originalTimer(resolve,0));
    const lateReadRejected=count()===1&&!root.textContent.includes("Late fixture");
    window.setTimeout=originalTimer;
    mode="normal";await button().onclick();
    const invalidReceipt=count()===1&&root.textContent.includes("potvrdiť")&&writes===1;
    mode="stallDelete";const waitingDelete=new Promise(resolve=>entered=resolve);const pendingDelete=button().onclick();await waitingDelete;
    closeDiscussion();mode="normal";await openDiscussion(g);release();await pendingDelete;
    const retiredDelete=lateDispatch===0&&count()===1;
    mode="lost";await button().onclick();
    const reconciled=count()===0&&root.textContent.includes("potvrdiť")&&writes===3;
    return {foreignRejected,staleBlocked,retryWorked,timeoutRecovered,lateReadRejected,invalidReceipt,retiredDelete,reconciled,reads};
   }finally{window.setTimeout=originalTimer;window.confirm=originalConfirm;api=original;await openDiscussion(g);}
  });
  assert.deepEqual(postsRecovery,{foreignRejected:true,staleBlocked:true,retryWorked:true,timeoutRecovered:true,lateReadRejected:true,invalidReceipt:true,retiredDelete:true,reconciled:true,reads:8});
  // Group directory cards and pending reads belong to the account that loaded them.
  const directory=await page.evaluate(async()=>{
   const panel=document.getElementById("groupsPanel"),root=document.getElementById("groupResults");
   panel.classList.remove("hidden");await loadGroups();
   const old=[...root.querySelectorAll("article")].find(card=>card.querySelector("h3")?.textContent===groupTest.other.name);
   const retiredJoin=old.querySelector("button").onclick;
   const before=groupTest.directoryCalls.length;
   renderGroups();
   await retiredJoin();
   const retired=groupTest.directoryCalls.slice(before);
   const fresh=[...root.querySelectorAll("article")].find(card=>card.querySelector("h3")?.textContent===groupTest.other.name);
   await fresh.querySelector("button").onclick();
   const freshCalls=groupTest.directoryCalls.slice(before+retired.length);
   const recovered=groupTest.joined&&memberships.some(row=>row.group_id===groupTest.other.id)&&document.getElementById("groupStatus").textContent.includes("overený");
   const confirmOriginal=window.confirm;window.confirm=()=>true;
   try{await [...root.querySelectorAll("article")].find(card=>card.querySelector("h3")?.textContent===groupTest.other.name).querySelector("button").onclick();}
   finally{window.confirm=confirmOriginal;}
   const left=!groupTest.joined&&!memberships.some(row=>row.group_id===groupTest.other.id);
   groupTest.directoryFailure=true;await loadGroups();
   const retry=root.querySelector("button");const failed=!!retry&&root.querySelectorAll("article").length===0;
   renderGroups();const retrySurvived=retry.isConnected;
   groupTest.directoryFailure=false;await retry.onclick();await loadGroups();
   // Simulate the shared renewal wait at the actual API dispatch boundary.
   const apiOriginal=api;let entered,release;
   const waiting=new Promise(resolve=>entered=resolve);
   api=async(path,options,canSend,...rest)=>{
    if(path==="/rest/v1/community_members"&&options?.method==="POST"){
     entered();await new Promise(resolve=>release=resolve);
    }
    return apiOriginal(path,options,canSend,...rest);
   };
   const latest=[...root.querySelectorAll("article")].find(card=>card.querySelector("h3")?.textContent===groupTest.other.name);
   const pending=latest.querySelector("button").onclick();
   await waiting;
   const sendsBefore=groupTest.directoryCalls.filter(x=>x.method==="POST").length;
   document.getElementById("groupName").value="Private unsaved group";
   document.getElementById("groupDescription").value="Private draft";
   document.getElementById("groupSearch").value="Private search";
   const completion=setSession(null);
   const cleared=root.children.length===0&&panel.classList.contains("hidden")&&!document.getElementById("groupName").value&&!document.getElementById("groupDescription").value&&!document.getElementById("groupSearch").value;
   await completion;
   session={user:{id:"other"},access_token:"fixture-only"};
   release();await pending;api=apiOriginal;
   const staleDispatches=groupTest.directoryCalls.filter(x=>x.method==="POST").length-sendsBefore;
   // Re-enter the original account for the existing feed retirement assertion.
   session={user:{id:"member"},access_token:"fixture-only"};
   await refreshSocialFeed();
   return {retired,freshCalls,cleared,staleDispatches,recovered,left,failed,retrySurvived};
  });
  assert.deepEqual(directory.retired,[]);
  assert.ok(directory.freshCalls.some(x=>x.path.endsWith("community_members")&&x.method==="POST"));
  assert.equal(directory.cleared,true);assert.equal(directory.staleDispatches,0);
  assert.equal(directory.recovered,true);assert.equal(directory.left,true);assert.equal(directory.failed,true);assert.equal(directory.retrySurvived,true);
  // Group activity list: malformed/foreign rows, explicit retry, bounded read and retirement.
  const activityLists=await page.evaluate(async()=>{
   const original=api,originalDetails=showDetails,originalTimer=window.setTimeout;
   const panel=document.getElementById("groupsPanel"),root=document.getElementById("groupResults");
   panel.classList.remove("hidden");await loadGroups();
   const group=groupTest.other, row={id:"00000000-0000-4000-8000-000000000221",group_id:group.id,organizer_id:"00000000-0000-4000-8000-000000000222",title:"Group fixture",description:null,location:"City",starts_at:"2027-01-02T12:00:00Z",capacity:12,category:"Sport",subcategory:null};
   let mode="foreign",reads=0,opened=[],release,entered,expire;
   showDetails=a=>opened.push(a);
   api=async(path,options,guard,...rest)=>{
    if(!path.startsWith("/rest/v1/events?group_id=eq."))return original(path,options,guard,...rest);
    reads++;if(!guard()||!options.strictJson||options.cache!=="no-store"||!options.signal)throw Error("Missing read guard");
    if(mode==="foreign")return [{...row,group_id:"wrong-group",title:"Foreign fixture"}];
    if(mode==="duplicate")return [row,row];
    if(mode==="stall"){entered();await new Promise(resolve=>release=resolve);return [{...row,title:"Late fixture"}];}
    return [row];
   };
   const card=()=>[...root.querySelectorAll("article")].find(x=>x.querySelector("h3")?.textContent===group.name);
   const button=()=>[...card().querySelectorAll(":scope > button")].find(x=>x.textContent==="Aktivity skupiny"||x.textContent==="Aktivitäten");
   const list=()=>card().querySelector("[data-group-event-list]");
   const pause=()=>new Promise(resolve=>originalTimer(resolve,0));
   try{
    await button().onclick();const foreign=!list().textContent.includes("Foreign fixture")&&!!list().querySelector("button");
    mode="duplicate";await list().querySelector("button").onclick();const duplicates=!!list().querySelector("button")&&!list().textContent.includes("Group fixture");
    mode="normal";await list().querySelector("button").onclick();const old=list().querySelector("button");
    old.onclick();const details=opened.length===1&&opened[0].category==="Sport"&&opened[0].group_id===group.id;
    mode="stall";const waiting=new Promise(resolve=>entered=resolve);
    window.setTimeout=(fn,ms,...args)=>{if(ms===15000&&!expire){expire=()=>fn(...args);return originalTimer(()=>{},60000);}return originalTimer(fn,ms,...args);};
    const pending=button().onclick();await waiting;old.onclick();expire();await pending;
    const timeout=!button().disabled&&!!list().querySelector("button")&&opened.length===1;
    window.setTimeout=originalTimer;mode="normal";await list().querySelector("button").onclick();release();await pause();
    const late=!list().textContent.includes("Late fixture")&&list().textContent.includes("Group fixture");
    const retiredDetail=list().querySelector("button");
    mode="stall";const waitingAgain=new Promise(resolve=>entered=resolve);const retired=button().onclick();await waitingAgain;
    renderGroups();await retired;release();await pause();retiredDetail.onclick();
    const retiredSafe=!list()&&opened.length===1&&groupActivityReadScopes.size===0;
    return {foreign,duplicates,details,timeout,late,retiredSafe,reads};
   }finally{window.setTimeout=originalTimer;api=original;showDetails=originalDetails;renderGroups();}
  });
  assert.deepEqual(activityLists,{foreign:true,duplicates:true,details:true,timeout:true,late:true,retiredSafe:true,reads:6});
  // Group city and radius: malformed coordinates, no stale distance, timeout and retry.
  const radiusRecovery=await page.evaluate(async()=>{
   const originalGeocode=geocodeGroupCity,originalTimer=window.setTimeout,originalProfiles=publicProfiles,originalGroup={...groupTest.other};
   const panel=document.getElementById("groupsPanel"),root=document.getElementById("groupResults"),radius=document.getElementById("groupRadius"),sort=document.getElementById("groupSort"),status=document.getElementById("groupRadiusStatus");
   panel.classList.remove("hidden");
   Object.assign(groupTest.other,{city:"Near city",latitude:48.2,longitude:11.5});
   publicProfiles=[{id:"member",city:"Fixture home",interests:[]}];await loadGroups();
   let mode="stall",calls=0,entered,release,expire;
   geocodeGroupCity=async(city,guard,signal)=>{
    calls++;if(!guard()||!signal)throw Error("Missing bounded geocode scope");
    if(mode==="stall"){entered();await new Promise(resolve=>release=resolve);return {latitude:1,longitude:2};}
    if(mode==="empty")return null;
    return {latitude:48.2,longitude:11.5};
   };
   const found=()=>root.textContent.includes(groupTest.other.name),pause=()=>new Promise(resolve=>originalTimer(resolve,0));
   let invalid=0;for(const data of [[{lat:null,lon:"0"}],[{lat:"",lon:"0"}],[{lat:true,lon:0}],[{lat:"91",lon:"0"}],[{lat:"0",lon:"181"}],[{lat:"0",lon:"0"},{lat:"1",lon:"1"}]])try{parseGroupCityCoordinates(data);}catch{invalid++;}
   const parsed=parseGroupCityCoordinates([{lat:"0",lon:"0"}]);
   try{
    radius.value="10";const waiting=new Promise(resolve=>entered=resolve);
    window.setTimeout=(fn,ms,...args)=>{if(ms===15000&&!expire){expire=()=>fn(...args);return originalTimer(()=>{},60000);}return originalTimer(fn,ms,...args);};
    const pending=updateGroupRadius();await waiting;expire();await pending;
    const timeout=!found()&&!!status.querySelector("button")&&groupRadiusScope===null;
    window.setTimeout=originalTimer;mode="normal";await status.querySelector("button").onclick();release();await pause();
    const retry=found()&&groupHomeCoordinates?.latitude===48.2&&status.textContent.includes("Fixture home");
    publicProfiles=[{id:"member",city:"Different city",interests:[]}];renderGroups();
    const staleHidden=!found();
    mode="empty";await updateGroupRadius();const emptyRetry=!!status.querySelector("button")&&!found();
    mode="stall";const waitingAgain=new Promise(resolve=>entered=resolve);const retired=updateGroupRadius();await waitingAgain;
    document.getElementById("resetGroupFilters").click();await retired;release();await pause();
    const retiredSafe=groupRadiusScope===null&&groupHomeCoordinates===null&&!status.textContent&&radius.value==="0"&&found();
    sort.value="distance";mode="normal";await updateGroupRadius();const sorted=found()&&groupHomeCity==="Different city"&&root.textContent.includes("0 km");
    return {invalid,parsed,timeout,retry,staleHidden,emptyRetry,retiredSafe,sorted,calls};
   }finally{
    retireGroupRadiusRead();window.setTimeout=originalTimer;geocodeGroupCity=originalGeocode;publicProfiles=originalProfiles;
    for(const key of Object.keys(groupTest.other))delete groupTest.other[key];Object.assign(groupTest.other,originalGroup);
    document.getElementById("resetGroupFilters").click();await loadGroups();
   }
  });
  assert.deepEqual(radiusRecovery,{invalid:6,parsed:{latitude:0,longitude:0},timeout:true,retry:true,staleHidden:true,emptyRetry:true,retiredSafe:true,sorted:true,calls:5});
  // Actual owner controls: lost edit and removal receipts, fresh-owner checks and stale controls.
  const ownerRecovery=await page.evaluate(async()=>{
   const original=api,originalConfirm=window.confirm,panel=document.getElementById("groupsPanel"),card=document.createElement("article");
   panel.classList.remove("hidden");panel.append(card);
   const g={id:"owned-test",owner_id:"member",name:"Original",city:"City",description:"Description",latitude:null,longitude:null};
   let row={...g},members=[{group_id:g.id,user_id:"another"}],writes=[],lostEdit=true,lostDelete=true;
   api=async(path,options,guard,...rest)=>{
    if(!path.startsWith("/rest/v1/community_groups?")&&!path.startsWith("/rest/v1/community_members?"))return original(path,options,guard,...rest);
    if(!guard())throw Error("retired owner");
    if(path.startsWith("/rest/v1/community_groups?")){
     if(options.method==="PATCH"){writes.push("PATCH");row={...row,...JSON.parse(options.body)};if(lostEdit){lostEdit=false;throw Error("lost edit");}}
     return [row];
    }
    const q=new URL("https://fixture.invalid"+path).searchParams;
    if(options.method==="DELETE"){writes.push("DELETE");members=[];if(lostDelete){lostDelete=false;throw Error("lost deletion");}}
    return members.filter(x=>!q.has("user_id")||q.get("user_id")==="eq."+x.user_id);
   };
   const realLoad=loadGroups;let reloads=0;loadGroups=async()=>{reloads++;return true;};
   window.confirm=()=>true;
   const pause=()=>new Promise(resolve=>setTimeout(resolve,30));
   try{
    bindGroupOwnerControls(card,g,"member",()=>true,()=>card.isConnected);
    const [settings,manage]=card.querySelectorAll("details"),form=settings.querySelector("form");
    settings.open=true;form.querySelector("input").value="Edited";
    await form.onsubmit({preventDefault(){}});
    const editRecovered=row.name==="Edited"&&reloads===1&&writes.join(",")==="PATCH";
    manage.open=true;await pause();
    const remove=manage.querySelector("button");await remove.onclick();
    const removeRecovered=members.length===0&&writes.join(",")==="PATCH,DELETE"&&!manage.querySelector("button");
    members=[{group_id:g.id,user_id:"another"}];manage.open=false;await pause();manage.open=true;await pause();
    const stale=manage.querySelector("button");row.owner_id="another";
    await stale.onclick();
    const ownershipProtected=writes.length===2&&members.length===1;
    card.remove();await stale.onclick();
    return {editRecovered,removeRecovered,ownershipProtected,retired:writes.length===2};
   }finally{card.remove();api=original;loadGroups=realLoad;window.confirm=originalConfirm;}
  });
  assert.deepEqual(ownerRecovery,{editRecovered:true,removeRecovered:true,ownershipProtected:true,retired:true});
  const creation=await page.evaluate(async()=>{
   const original=api,originalConfirm=window.confirm,realLoad=loadGroups,panel=document.getElementById("groupsPanel");
   panel.classList.remove("hidden");
   const form=document.getElementById("groupForm"),name=document.getElementById("groupName"),city=document.getElementById("groupCity"),description=document.getElementById("groupDescription"),button=document.getElementById("groupCreateSubmit"),status=document.getElementById("groupStatus");
   let posts=[],reloads=0,confirmations=0,mode="lost";
   window.confirm=()=>{confirmations++;return false;};loadGroups=async()=>{reloads++;return true;};
   api=async(path,options,guard,...rest)=>{
    if(!path.startsWith("/rest/v1/community_groups?")||options.method!=="POST")return original(path,options,guard,...rest);
    if(!guard())throw Error("retired group creation");
    const body=JSON.parse(options.body);posts.push(body);
    if(mode==="lost")throw Error("lost group receipt");
    return [{...body,id:"00000000-0000-4000-8000-000000000123",latitude:null,longitude:null}];
   };
   const submit=()=>form.onsubmit({preventDefault(){},currentTarget:form});
   try{
    name.value="New group";city.value="";description.value="Fixture";
    await submit();
    const uncertain=groupCreateUnconfirmed&&name.value==="New group"&&!button.disabled&&status.textContent.includes("nepotvrdené")&&reloads===1;
    await submit();const noReplay=posts.length===1&&confirmations===1;
    groupCreateUnconfirmed=false;mode="normal";await submit();
    const exact=posts.length===2&&posts.every(p=>!Object.hasOwn(p,"latitude")&&!Object.hasOwn(p,"longitude")&&p.owner_id==="member")&&!name.value&&!groupCreateUnconfirmed&&reloads===2;
    return {uncertain,noReplay,exact};
   }finally{api=original;loadGroups=realLoad;window.confirm=originalConfirm;groupCreateUnconfirmed=false;form.reset();}
  });
  assert.deepEqual(creation,{uncertain:true,noReplay:true,exact:true});
  // Group/photo scope, malformed signed response, and logout at the dispatch boundary.
  const privacy=await page.evaluate(async()=>{
   const p={id:"photo-post",group_id:groupTest.group.id,author_id:"member",body:"Fixture photo",created_at:"2026-12-29T12:00:00Z",photo_path:"test-group/member/fixture.jpg"};
   const valid=communityPhotoPath(p,p.group_id);
   const wrong=communityPhotoPath({...p,photo_path:"test-other/member/fixture.jpg"},p.group_id);
   const wrongOwner=communityPhotoPath({...p,photo_path:"test-group/other/fixture.jpg"},p.group_id);
   const invalid=communityPhotoPath({...p,photo_path:"test-group/member/../fixture.jpg"},p.group_id);
   const wrongCapability=communityPhotoSignedURL({signedURL:"/object/sign/community-photos/test-other/member/fixture.jpg?token=fixture"},valid);
   const duplicate=communityPhotoSignedURL({signedURL:"/object/sign/community-photos/"+valid+"?token=a&token=b"},valid);
   const good=communityPhotoSignedURL({signedURL:"/object/sign/community-photos/"+valid+"?token=fixture"},valid);
   const previousPosts=groupTest.posts;groupTest.posts=[p,{...p,id:"blocked",author_id:"blocked",body:"Blocked fixture",photo_path:null},{...p,id:"bad",photo_path:"test-other/member/fixture.jpg"}];
   blockedIds=["blocked"];
   const apiOriginal=api;let signs=0,dispatches=0,release,entered;
   const waiting=new Promise(resolve=>entered=resolve);
   api=async(path,options,canSend,...rest)=>{
    if(path.startsWith("/storage/v1/object/sign/community-photos/")){
     signs++;entered();await new Promise(resolve=>release=resolve);
     if(canSend())dispatches++;
     return {signedURL:"/object/sign/community-photos/"+valid+"?token=fixture"};
    }
    return apiOriginal(path,options,canSend,...rest);
   };
   await refreshSocialFeed();await waiting;
   const root=document.getElementById("feedPosts");
   const cards=root.querySelectorAll("article"),open=cards[0].querySelector("button");
   const count=cards.length,hidden=cards[0].querySelector("img").hidden;
   logoutInProgress=true;
   const before=groupTest.directoryCalls.length;
   await open.onclick();release();await new Promise(resolve=>setTimeout(resolve,30));
   const staleNav=groupTest.directoryCalls.length-before,stillHidden=cards[0].querySelector("img").hidden;
   logoutInProgress=false;api=apiOriginal;blockedIds=[];groupTest.posts=previousPosts;await refreshSocialFeed();
   return {valid,wrong,wrongOwner,invalid,wrongCapability,duplicate,good:!!good,count,hidden,stillHidden,signs,dispatches,staleNav};
  });
  assert.deepEqual(privacy,{valid:"test-group/member/fixture.jpg",wrong:null,wrongOwner:null,invalid:null,wrongCapability:null,duplicate:null,good:true,count:2,hidden:true,stillHidden:true,signs:1,dispatches:0,staleNav:0});
  // A noncooperative Storage response cannot publish a capability after a
  // timeout or parent view retirement. The next explicit refresh can retry.
  const photoLease=await page.evaluate(async()=>{
   const original=api,timer=window.setTimeout,root=document.getElementById("feedPosts");
   const p={id:"lease-photo",group_id:"test-group",author_id:"member",body:"Fixture",created_at:"2026-12-29T12:00:00Z",photo_path:"test-group/member/lease.jpg"};
   const pending=[];let calls=0;
   const mount=()=>{const card=document.createElement("article");root.append(card);return card;};
   const pause=()=>new Promise(resolve=>timer(resolve,30));
   window.setTimeout=(fn,ms,...args)=>timer(fn,ms===15000?5:ms,...args);
   api=async(path,options,guard,...rest)=>{
    if(!path.startsWith("/storage/v1/object/sign/community-photos/"))return original(path,options,guard,...rest);
    if(!guard()||!options.signal||!options.strictJson||options.cache!=="no-store"||options.redirect!=="error")throw Error("Missing photo lease");
    calls++;return new Promise(resolve=>pending.push({resolve,signal:options.signal}));
   };
   const reply={signedURL:"/object/sign/community-photos/test-group/member/lease.jpg?token=fixture"};
   const first=mount(),second=mount(),third=mount();
   try{
    const a=new AbortController(),one=appendCommunityPhoto(first,p,p.group_id,()=>true,a);
    await one;
    const timedOut=pending[0].signal.aborted&&first.querySelector("img").hidden&&!!first.querySelector("p")&&!first.querySelector("img").hasAttribute("src");
    pending[0].resolve(reply);await pause();
    const lateSafe=!first.querySelector("img").hasAttribute("src");
    const b=new AbortController(),two=appendCommunityPhoto(second,p,p.group_id,()=>true,b);
    await Promise.resolve();b.abort();await two;
    pending[1].resolve(reply);await pause();
    const retired=pending[1].signal.aborted&&!second.querySelector("img").hasAttribute("src")&&!second.querySelector("p");
    window.setTimeout=timer;
    const c=new AbortController(),three=appendCommunityPhoto(third,p,p.group_id,()=>true,c);
    await Promise.resolve();pending[2].resolve(reply);await three;
    return {timedOut,lateSafe,retired,retry:third.querySelector("img").getAttribute("src")?.includes("token=fixture")===true,calls};
   }finally{window.setTimeout=timer;api=original;first.remove();second.remove();third.remove();}
  });
  assert.deepEqual(photoLease,{timedOut:true,lateSafe:true,retired:true,retry:true,calls:3});
  const feedLease=await page.evaluate(async()=>{
   const original=api,timer=window.setTimeout,root=document.getElementById("feedPosts"),status=document.getElementById("feedStatus");
   const pending=[];let hold=true;
   window.setTimeout=(fn,ms,...args)=>timer(fn,ms===15000?5:ms,...args);
   api=async(path,options,guard,...rest)=>{
    if(hold&&path.startsWith("/rest/v1/community_posts?")&&path.includes("limit=30")){
     if(!guard()||!options.signal||!options.strictJson)throw Error("Missing feed lease");
     return new Promise(resolve=>pending.push({resolve,signal:options.signal}));
    }
    return original(path,options,guard,...rest);
   };
   try{
    await refreshSocialFeed();
    const timedOut=pending[0].signal.aborted&&status.textContent.includes("Feed konnte nicht geladen")&&!root.querySelector("article");
    pending[0].resolve(groupTest.posts);await new Promise(resolve=>timer(resolve,30));
    const lateSafe=!root.querySelector("article");
    window.setTimeout=timer;
    const old=refreshSocialFeed();await Promise.resolve();resetSocialFeed();await old;
    pending[1].resolve(groupTest.posts);
    const retired=pending[1].signal.aborted&&!root.querySelector("article");
    hold=false;await refreshSocialFeed();
    return {timedOut,lateSafe,retired,retry:!!root.querySelector("article")};
   }finally{window.setTimeout=timer;api=original;}
  });
  assert.deepEqual(feedLease,{timedOut:true,lateSafe:true,retired:true,retry:true});
  // A group-scoped feed must reject unexpected posts, metadata and memberships
  // before displaying text or requesting a private photo. Exercise recovery.
  const feedScopeCheck=await page.evaluate(async()=>{
   const original=api,root=document.getElementById("feedPosts"),status=document.getElementById("feedStatus");
   const user=session.user.id,g=groupTest.other,post={id:"feed-fixture",group_id:g.id,author_id:"other",body:"Scoped feed fixture",created_at:"2026-12-29T12:00:00Z",photo_path:null};
   let mode="foreignMembership",scopedReads=0,signs=0;
   api=async(path,options,guard,...rest)=>{
    if(path.startsWith("/rest/v1/community_posts?")&&path.includes("limit=30")){
     if(!guard()||!options.strictJson)throw Error("Unscoped posts read");
     return mode==="duplicatePost"?[post,post]:[post];
    }
    if(path.startsWith("/rest/v1/community_groups?")&&path.includes("&id=in.")){
     scopedReads++;const q=new URL("https://app.invalid"+path).searchParams;
     if(q.get("id")!=="in.("+g.id+")")throw Error("Unexpected group projection");
     return mode==="foreignGroup"?[groupTest.group]:[g];
    }
    if(path.startsWith("/rest/v1/community_members?")&&path.includes("&group_id=in.")){
     scopedReads++;const q=new URL("https://app.invalid"+path).searchParams;
     if(q.get("group_id")!=="in.("+g.id+")"||q.get("user_id")!=="eq."+user)throw Error("Unexpected membership projection");
     return [{group_id:g.id,user_id:mode==="foreignMembership"?"other":user}];
    }
    if(path.startsWith("/storage/v1/object/sign/community-photos/"))signs++;
    return original(path,options,guard,...rest);
   };
   const empty=()=>root.querySelectorAll("article").length===0&&status.textContent.includes("Feed konnte nicht geladen");
   try{
    await refreshSocialFeed();const foreignMember=empty();
    mode="foreignGroup";await refreshSocialFeed();const foreignGroup=empty();
    mode="duplicatePost";const prior=scopedReads;await refreshSocialFeed();const duplicatePost=empty()&&scopedReads===prior;
    mode="valid";await refreshSocialFeed();const recovered=root.querySelectorAll("article").length===1&&root.textContent.includes("Scoped feed fixture");
    return {foreignMember,foreignGroup,duplicatePost,recovered,scopedReads,signs};
   }finally{api=original;await refreshSocialFeed();}
  });
  assert.deepEqual(feedScopeCheck,{foreignMember:true,foreignGroup:true,duplicatePost:true,recovered:true,scopedReads:6,signs:0});
  // Suspension must retire both rendered private cards and noncooperative
  // pending reads. The next foreground refresh rechecks access.
  const feedLifecycle=await page.evaluate(async()=>{
   const original=api,root=document.getElementById("feedPosts"),status=document.getElementById("feedStatus");
   const hiddenDescriptor=Object.getOwnPropertyDescriptor(document,"hidden");
   const onlineDescriptor=Object.getOwnPropertyDescriptor(navigator,"onLine");
   const setHidden=value=>Object.defineProperty(document,"hidden",{configurable:true,value});
   const setOnline=value=>Object.defineProperty(navigator,"onLine",{configurable:true,value});
   let hold=false,calls=0,pending,entered;
   api=async(path,options,guard,...rest)=>{
    if(path.startsWith("/rest/v1/community_posts?")&&path.includes("limit=30")){
     calls++;
     if(!guard()||!options.signal)throw Error("Feed dispatch outside active scope");
     if(hold)return new Promise(resolve=>{pending={resolve,signal:options.signal};entered();});
    }
    return original(path,options,guard,...rest);
   };
   const empty=()=>!root.querySelector("article")&&status.textContent.includes("Bitte aktualisieren");
   try{
    await refreshSocialFeed();
    const before=!!root.querySelector("article");
    const previous=root.querySelector("article");
    setHidden(true);document.dispatchEvent(new Event("visibilitychange"));
    const hidden=empty()&&!previous?.isConnected;
    const count=calls;await refreshSocialFeed();
    const hiddenNoDispatch=calls===count&&empty();
    setHidden(false);await refreshSocialFeed();
    const restored=!!root.querySelector("article");
    hold=true;const ready=new Promise(resolve=>entered=resolve);
    const reading=refreshSocialFeed();await ready;
    setOnline(false);window.dispatchEvent(new Event("offline"));await reading;
    const interrupted=pending.signal.aborted&&empty();
    pending.resolve(groupTest.posts);await Promise.resolve();
    const offlineLateSafe=empty();
    const offlineCount=calls;await refreshSocialFeed();
    const offlineNoDispatch=calls===offlineCount&&empty();
    setOnline(true);hold=false;await refreshSocialFeed();
    const recovered=!!root.querySelector("article");
    window.dispatchEvent(new Event("pagehide"));
    const pageHidden=empty();
    await refreshSocialFeed();
    return {before,hidden,hiddenNoDispatch,restored,interrupted,offlineLateSafe,offlineNoDispatch,recovered,pageHidden,final:!!root.querySelector("article")};
   }finally{
    api=original;
    if(hiddenDescriptor)Object.defineProperty(document,"hidden",hiddenDescriptor);else delete document.hidden;
    if(onlineDescriptor)Object.defineProperty(navigator,"onLine",onlineDescriptor);else delete navigator.onLine;
   }
  });
  assert.deepEqual(feedLifecycle,{before:true,hidden:true,hiddenNoDispatch:true,restored:true,interrupted:true,offlineLateSafe:true,offlineNoDispatch:true,recovered:true,pageHidden:true,final:true});
  // The actual account transition must synchronously retire feed cards.
  const reset=await page.evaluate(async()=>{
   const oldFeed=document.getElementById("feedPosts");
   const count=oldFeed.children.length;
   const completion=setSession(null);
   const cleared=oldFeed.children.length===0&&document.getElementById("socialFeed").classList.contains("hidden");
   await completion;
   return {count,cleared};
  });
  assert.ok(reset.count>0);assert.equal(reset.cleared,true);
  assert.deepEqual(mapRequests,[]);assert.deepEqual(errors,[]);
  console.log("Group meeting point checks passed at "+width+" px");
 }finally{await page.close();}
}
(async()=>{const browser=await chromium.launch();try{for(const width of [390,1280])await scenario(browser,width);}finally{await browser.close();}})().catch(error=>{console.error(error);process.exitCode=1;});
