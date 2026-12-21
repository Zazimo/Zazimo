// Only run against the disposable CLI stack. Auth, PostgREST and Storage are
// real here. A loopback Deno server handles raw HTTP uploads.
import assert from "node:assert/strict";
import {checkChatPhotos} from "./event-chat-photo-checks.mjs";
import {createPhotoGateway,createChatPhotoService} from "../../supabase/drafts/event-attachment-upload/photo-gateway.mjs";
import {fixtures,mixedWebp,brokenWebp} from "../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs";

Deno.test("disposable photo gateway authenticates, validates and rechecks access at Storage",async()=>{
 const statusPath=Deno.env.get("ZAZIMO_LOCAL_ATTACHMENT_STATUS");
 assert.ok(statusPath,"Explicit local CLI status required");
 const cfg=JSON.parse(await Deno.readTextFile(statusPath));
 const url="http://127.0.0.1:54321",anon=cfg.ANON_KEY,service=cfg.SERVICE_ROLE_KEY,gate=cfg.PHOTO_GATE;
 assert.ok([url,"http://localhost:54321"].includes(cfg.API_URL),"Loopback API required");
 assert.ok(typeof anon==="string"&&anon.length>20&&typeof service==="string"&&service.length>20&&anon!==service,"Local API keys required");
 assert.ok(typeof gate==="string"&&/^[a-f0-9]{64}$/.test(gate),"Fresh local gateway secret required");
 const signingKey=cfg.CHAT_SIGNING_KEY;
 const signed=signingKey!==undefined;
 if(signed){
  assert.ok(/^[a-f0-9]{64}$/.test(signingKey)&&signingKey!==gate);
  assert.ok(/^[A-Za-z0-9+/]{43}=$/.test(cfg.TLS_SPKI),"Missing disposable TLS certificate pin");
 }
 let checkedSignature=false;
 const call=(route,token,{key=anon,...init}={})=>fetch(url+route,{
  ...init,headers:{apikey:key,Authorization:"Bearer "+token,...init.headers},
  redirect:"error",signal:AbortSignal.timeout(15_000)
 });
 const post=data=>({method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
 const check=async(res,label,success=true)=>{
  await res.body?.cancel();
  assert.ok(success?res.ok:res.status>=400&&res.status<500,label+" (HTTP "+res.status+")");
 };
 // The local CLI defaults to automatic email confirmation. These two accounts,
 // their sessions, fixture rows and objects disappear when the stack stops.
 async function signup(){
  const res=await call("/auth/v1/signup",anon,post({
   email:"photo-"+crypto.randomUUID()+"@example.com",password:crypto.randomUUID()+"!1Aa"
  }));
  assert.ok(res.ok,"Local signup (HTTP "+res.status+")");
  const {user,access_token}=await res.json();
  assert.ok(user?.id&&access_token,"Automatic confirmation and local Auth session required");
  return {id:user.id,token:access_token};
 }
 const owner=await signup(),member=await signup(),event=crypto.randomUUID();
 assert.notEqual(owner.id,member.id);
 // Only these fixture mutations use service credentials. The gateway gets
 // the public API key, its local proof and the incoming user's bearer token.
 const seed=(table,row)=>call("/rest/v1/"+table,service,{key:service,...post(row)});
 await check(await seed("events",{id:event,organizer_id:owner.id}),"Create disposable event");
 const participant={event_id:event,user_id:member.id};
 async function removeParticipant(){
  const deleted=await call("/rest/v1/event_participants?event_id=eq."+event+"&user_id=eq."+member.id,
   service,{key:service,method:"DELETE",headers:{Prefer:"return=representation"}});
  assert.ok(deleted.ok,"Remove disposable membership");
  assert.deepEqual(await deleted.json(),[participant],"Remove only the current fixture participant");
 }
 const root="/storage/v1/object/",bucket="event-attachments/";
 const read=(user,path)=>call(root+"authenticated/"+bucket+path,user.token);
 const decode=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
 const browserPaths=[];
 let writes=0,revoke=false,removed=false,deniedPath=null,deniedStatus=null;
 // Simulate a change in permissions *after* accepted membership and decode.
 // The RPC must still decide using the user's own JWT and the current rows.
 let beforeChatWrite=null;
 async function atChatWrite(change,attempt){
  let observed,response;
  beforeChatWrite={change,record:status=>{observed=status;}};
  try{response=await attempt();}finally{beforeChatWrite=null;}
  assert.equal(observed,403,"PostgREST denied the in-flight write at the database boundary");
  return response;
 }
 const fetchImpl=async(input,init)=>{
  const target=new URL(input instanceof Request?input.url:input);
  assert.equal(target.origin,url);
  const headers=new Headers(init?.headers??input.headers);
  if(target.pathname==="/rest/v1/rpc/send_event_chat_photo"){
   const payload=signed?JSON.parse(init.body):null;
   if(signed){
    assert.ok(!headers.has("x-zazimo-photo-gate"),"No reusable bearer proof in signed mode");
    assert.ok(!init.body.includes(signingKey)&&!init.body.includes(gate));
    assert.ok(/^[0-9a-f]{64}$/.test(payload.p_mac)&&Number.isSafeInteger(payload.p_expires));
    if(!checkedSignature){
     // The first valid upload must bind every byte and the caller. All these
     // attempts run through PostgREST and must leave the timeline empty.
     for(const change of [
      {p_body:"other caption"},{p_photo:fixtures.apng[1]},{p_request_id:crypto.randomUUID()},
      {p_mime:"image/webp"},{p_expires:payload.p_expires-120},{p_mac:"0".repeat(64)},
     ]){
      const denied=await fetch(input,{...init,body:JSON.stringify({...payload,...change})});
      await denied.body?.cancel();
      assert.equal(denied.status,403,"Database rejected an altered publication");
     }
     const changedUser=new Headers(headers);
     changedUser.set("authorization","Bearer "+owner.token);
     const wrongActor=await fetch(input,{...init,headers:changedUser});
     await wrongActor.body?.cancel();
     assert.equal(wrongActor.status,403,"Proof cannot be used by another participant");
     checkedSignature=true;
    }
   }else assert.ok(headers.get("x-zazimo-photo-gate")===gate,"Server proof on chat publication");
   const hook=beforeChatWrite;
   beforeChatWrite=null;
   if(hook)await hook.change(headers,payload);
   const result=await fetch(input,init);
   hook?.record(result.status);
   return result;
  }
  if(!target.pathname.startsWith(root+bucket)){
   assert.ok(!headers.has("x-zazimo-photo-gate"),"No storage proof on Auth or database requests");
   return fetch(input,init);
  }
  writes++;
  if(/-(Trip|Movement)_(390|1280)\.(webp|png)$/.test(target.pathname)){
   const path=target.pathname.slice((root+bucket).length);
   const encoded=new Uint8Array(await init.body.arrayBuffer());
   browserPaths.push({path,encoded});
  }
  assert.ok(headers.get("x-zazimo-photo-gate")===gate,"Gateway supplies its own proof");
  if(!revoke)return fetch(input,init);
  // Intercept the authorized write after the decode, just before sending
  // it to real Storage. Require a real denial, not a local handler error.
  revoke=false;
  assert.ok(headers.get("authorization")==="Bearer "+member.token,"Storage uses the member session");
  await removeParticipant();
  removed=true;
  deniedPath=target.pathname.slice((root+bucket).length);
  const response=await fetch(input,init);
  deniedStatus=response.status;
  return response;
 };
 const gallery=createPhotoGateway({supabaseUrl:url,apiKey:anon,gate,fetchImpl});
 const chat=signed?createChatPhotoService({supabaseUrl:url,apiKey:anon,signingKey,fetchImpl}):gallery;
 const proxyPosts=[];
 const handle=async req=>{
  const path=new URL(req.url).pathname;
  if(!path.startsWith("/event-chat-photos/"))return gallery(req);
  if(signed&&req.headers.get("host")==="127.0.0.1"){
   const index=proxyPosts.push(null)-1;
   for(const name of ["apikey","cookie","origin","referer","x-zazimo-photo-gate"]){
    if(req.headers.has(name))return new Response(null,{status:400});
   }
   assert.equal(req.method,"POST");
   assert.equal(path,"/event-chat-photos/"+event+"/photo.webp");
   let response;
   if(index===4){
    // Fixture-only race. Let the gateway validate the participant and decode
    // the photo before withdrawing the grant immediately before the real RPC.
    assert.deepEqual(proxyPosts.slice(0,4),[201,201,201,201]);
    assert.equal(req.headers.get("x-zazimo-caption"),"withdraw-at-write");
    assert.ok(req.headers.get("authorization")==="Bearer "+member.token,"Expected the participant's POST");
    response=await atChatWrite(async(headers,payload)=>{
     assert.ok(headers.get("authorization")==="Bearer "+member.token,"RPC uses the participant's session");
     assert.equal(payload.p_event_id,event);
     assert.equal(payload.p_request_id,req.headers.get("x-zazimo-request-id"));
     assert.equal(payload.p_body,"withdraw-at-write");
     await removeParticipant();
    },()=>chat(req));
   }else response=await chat(req);
   proxyPosts[index]=response.status;
   return response;
  }
  return chat(req);
 };
 const server=Deno.serve({hostname:"127.0.0.1",port:54988,onListen(){}},handle);
 try {
 const upload=(user,name,[mime,b64],extra={})=>fetch("http://127.0.0.1:54988/event-photos/"+event+"/"+name,{
  redirect:"error",signal:AbortSignal.timeout(30_000),
  method:"POST",headers:{"Content-Type":mime,...(user?{Authorization:"Bearer "+user.token}:{}),...extra},body:decode(b64)
 });
 async function expectStatus(pending,status,label){
  const response=await pending,body=await response.text();
  assert.equal(response.status,status,label);
  assert.ok(![gate,service,owner.token,member.token].some(value=>body.includes(value)),"No secrets in response");
  return body;
 }
 await expectStatus(upload(null,"guest.png",fixtures.png),401,"Missing authentication");
 await expectStatus(upload({token:"invalid"},"guest.png",fixtures.png),401,"Invalid authentication");
 await expectStatus(upload(member,"outsider.png",fixtures.png),403,"Nonmember before admission");
 assert.equal(writes,0);
 await check(await seed("event_participants",participant),"Admit participant");
 await expectStatus(upload(member,"corrupt.webp",["image/webp",brokenWebp]),422,"Broken second frame");
 assert.equal(writes,0,"No upload of an invalid animation");

 const direct=(name,type,body,extra={})=>call(root+bucket+event+"/"+member.id+"/"+name,member.token,{
  method:"POST",headers:{"Content-Type":type,"x-upsert":"false",...extra},body
 });
 const forged={"x-zazimo-photo-gate":"0".repeat(64)};
 await check(await direct("raw.png","image/png",decode(fixtures.png[1])),"Direct photo POST denied",false);
 await check(await direct("fake.jpg","image/jpeg",decode(fixtures.jpeg[1]),forged),"Fake proof denied",false);
 await check(await call(root+"upload/sign/"+bucket+event+"/"+member.id+"/signed.webp",member.token,post({})),"Signed upload denied",false);
 await check(await direct("route.gpx","application/gpx+xml",new TextEncoder().encode('<gpx version="1.1"/>')),"Direct GPX still allowed");
 // Even a caller skipping the browser compressor cannot persist EXIF.
 const raw=decode(fixtures.jpegProgressive[1]);
 const location=new TextEncoder().encode("Exif\0\0GPSLatitude=48.1234;GPSLongitude=16.9876");
 const tagged=btoa(String.fromCharCode(...raw.subarray(0,2),255,225,0,location.length+2,...location,...raw.subarray(2)));
 const originals=[
  [owner,member,"organizer.jpg",fixtures.jpegProgressive,["image/jpeg",tagged]],
  [member,owner,"participant.png",fixtures.apng],
  [member,owner,"participant.webp",["image/webp",mixedWebp]]
 ];
 let memberPath;
 for(const [sender,reader,name,photo,source=photo] of originals){
  const {path}=JSON.parse(await expectStatus(upload(sender,name,source,forged),201,"Gateway accepts "+name));
  const parts=path.split("/");
  assert.equal(parts.length,3);
  assert.equal(parts[0],event);
  assert.equal(parts[1],sender.id);
  assert.match(parts[2],/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}-/);
  assert.equal(parts[2].slice(37),name);
  const readBack=await read(reader,path);
  assert.ok(readBack.ok,"Authorized user reads "+name);
  assert.deepEqual(new Uint8Array(await readBack.arrayBuffer()),decode(photo[1]),"Exact validated bytes for "+name);
  if(sender===member)memberPath=path;
 }
 assert.equal(writes,originals.length);
 await checkChatPhotos({owner,member,event,call,gate,service,url,anon,atChatWrite,signed});
 if(signed){
  assert.ok(checkedSignature);
  console.log("Signed uploads: caller, request, photo, caption, MIME and expiry verified against PostgreSQL");
 }
 // Exercise the real gallery upload control against the loopback server
 // before removing the participant. Only send disposable user sessions and the local anonymous key.
 const process=new Deno.Command("node",{
  args:["tests/integration/event-attachment-gateway.browser.cjs"],
  env:{ZAZIMO_LOCAL_ATTACHMENT_STATUS:""},stdin:"piped",stdout:"null",stderr:"inherit"
 }).spawn();
 const writer=process.stdin.getWriter();
 const tls=signed?{httpsOrigin:"https://127.0.0.1:54989",spki:cfg.TLS_SPKI}:{};
 await writer.write(new TextEncoder().encode(JSON.stringify({event,member,owner,anon,...tls})));
 await writer.close();
 assert.equal((await process.status).success,true,"Chromium mobile and desktop photo uploads");
 const chatList=()=>"/rest/v1/event_chat_messages?event_id=eq."+event+"&select=id,author_id,body,event_chat_photos(message_id)";
 const chatRows=await (await call(chatList(),owner.token)).json();
 assert.equal(chatRows.length,2,"Two messages across both browser contexts");
 assert.equal(chatRows.find(m=>m.author_id===owner.id).body,"📷");
 assert.equal(chatRows.find(m=>m.author_id===member.id).body,"Spoločný výlet ⛰️");
 const chatPhotoPath="/rest/v1/event_chat_photos?select=message_id&message_id=eq."+chatRows.find(m=>m.author_id===owner.id).id;
 if(signed){
  assert.deepEqual(proxyPosts,[201,201,201,201,403],"Two uploads, two retries and one denied publication via nginx");
  const stored=await call("/rest/v1/event_chat_messages?event_id=eq."+event+"&select=id",service,{key:service});
  assert.ok(stored.ok,"Inspect disposable event messages after withdrawal");
  assert.deepEqual((await stored.json()).map(row=>row.id).sort(),chatRows.map(row=>row.id).sort(),
   "The failed upload left no additional message");
  const hidden=await call(chatPhotoPath,member.token);
  assert.equal(hidden.status,200,"Permission filtering is a successful query");
  assert.deepEqual(await hidden.json(),[],"Former member cannot read the organizer's photo");
  await check(await seed("event_participants",participant),"Restore participant for the independent gallery test");
  console.log("Static HTTPS reader without uploads saved identical photo bytes, then cleared the revoked preview.");
  console.log("HTTPS photo exchange and retries passed. PostgreSQL denied publication after attendance removal and the cached download was refused.");
 }
 assert.equal((await (await call(chatPhotoPath,member.token)).json()).length,1);
 console.log("Activity chat 390 and 1280: compress, remove attachment, send, retry without duplication, receive, optional caption and account cleanup passed");
 assert.equal(browserPaths.length,4);
 for(const {path,encoded} of browserPaths){
  const stored=await read(owner,path);
  assert.ok(stored.ok,"Organizer can read gallery UI upload");
  const saved=new Uint8Array(await stored.arrayBuffer());
  assert.deepEqual(saved,encoded,"Exact server-verified bytes returned to organizer");
  if(path.endsWith(".webp")){
   assert.equal(new TextDecoder().decode(saved.slice(8,12)),"WEBP");
  }else{
   assert.deepEqual(saved,decode(fixtures.apng[1]),"APNG frames retained");
  }
 }
 const beforeRemoval=originals.length+4;
 assert.equal(writes,beforeRemoval,"Only the four valid UI photos reached Storage");
 console.log("Chromium 390 and 1280: invalid WebP, wrong receipt, compressed WebP and animated PNG round trips, EXIF removal and no direct fallback passed");
 revoke=true;
 await expectStatus(upload(member,"delayed.png",fixtures.png),403,"Membership revoked before publication");
 assert.equal(writes,beforeRemoval+1);
 assert.ok(removed&&deniedStatus>=400&&deniedStatus<500,"Storage itself rejected the former member");
 assert.deepEqual(await (await call(chatPhotoPath,member.token)).json(),[],"Former member loses chat photo read");
 assert.deepEqual(await (await call(chatList(),member.token)).json(),[],"Former member loses message visibility");
 await check(await read(owner,deniedPath),"Rejected path not published",false);
 await check(await read(member,memberPath),"Former participant cannot read own photo",false);
 await check(await read(owner,memberPath),"Organizer retains read access");
 await expectStatus(upload(member,"retry.png",fixtures.png),403,"Retry as former member");
 assert.equal(writes,beforeRemoval+1,"No retry write after removal");
 } finally {
  await server.shutdown();
 }
});
