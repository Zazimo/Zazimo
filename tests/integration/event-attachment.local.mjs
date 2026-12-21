// Real local Storage API and RLS; no hosted keys, user records, or photos.
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {Buffer} from "node:buffer";
import {prepareAttachmentPhoto} from "../../supabase/drafts/event-attachment-upload/photo-validation.mjs";
import {fixtures,mixedWebp,brokenWebp} from "../../supabase/drafts/event-attachment-upload/photo-test-fixtures.mjs";

Deno.test("disposable Storage attachment direct-operation and membership checks",async()=>{
 const statusPath=Deno.env.get("ZAZIMO_LOCAL_ATTACHMENT_STATUS");
 assert.ok(statusPath,"Explicit local CLI status required");
 const cfg=JSON.parse(await Deno.readTextFile(statusPath));
 assert.ok(["http://127.0.0.1:54321","http://localhost:54321"].includes(cfg.API_URL),"Loopback API required");
 const url="http://127.0.0.1:54321",anon=cfg.ANON_KEY,service=cfg.SERVICE_ROLE_KEY,secret=cfg.JWT_SECRET;
 assert.ok(typeof anon==="string"&&anon.length>20&&typeof service==="string"&&service.length>20&&anon!==service,"Local API keys required");
 assert.ok(typeof secret==="string"&&secret.length>=32,"Local JWT secret required");
 const encode=v=>Buffer.from(JSON.stringify(v)).toString("base64url");
 // These short-lived JWT subjects exist only in the disposable event fixture.
 // No Auth admin calls, fake accounts or real credentials.
 const token=id=>{
  const now=Math.floor(Date.now()/1000);
  const input=encode({alg:"HS256",typ:"JWT"})+"."+encode({iss:"supabase-demo",aud:"authenticated",role:"authenticated",sub:id,iat:now,exp:now+600});
  return input+"."+createHmac("sha256",secret).update(input).digest("base64url");
 };
 const ownerId="20000000-0000-0000-0000-000000000001",memberId="20000000-0000-0000-0000-000000000002",outsiderId="20000000-0000-0000-0000-000000000003";
 const owner=token(ownerId),member=token(memberId),outsider=token(outsiderId);
 const event="10000000-0000-0000-0000-000000000001",bucket="event-attachments",control="attachment-test-control";
 const path=(id,name)=>event+"/"+id+"/"+name;
 const call=(route,authorization,{key=anon,...options}={})=>{
  assert.ok(route.startsWith("/")&&!route.startsWith("//"));
  return fetch(url+route,{...options,headers:{apikey:key,Authorization:"Bearer "+authorization,...options.headers},redirect:"error",signal:AbortSignal.timeout(15000)});
 };
 const ok=async(r,label)=>{assert.equal(r.ok,true,label+" (HTTP "+r.status+")");await r.body?.cancel();};
 const denied=async(r,label)=>{assert.ok(r.status>=400&&r.status<500,label+" (HTTP "+r.status+")");await r.body?.cancel();};
 const json=(method,body)=>({method,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
 const bytes=Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf5sAAAAASUVORK5CYII="),c=>c.charCodeAt(0));
 const root="/storage/v1/object/";
 const upload=(b,p,t,method="POST",upsert="false",mime="image/png",body=bytes)=>call(root+b+"/"+p,t,{method,headers:{"Content-Type":mime,"x-upsert":upsert},body});
 const issueUpload=(b,p,t)=>call(root+"upload/sign/"+b+"/"+p,t,json("POST",{}));
 const sign=(b,p,t)=>call(root+"sign/"+b+"/"+p,t,json("POST",{expiresIn:60}));
 const read=(b,p,t)=>call(root+"authenticated/"+b+"/"+p,t);
 const copy=(from,to,sourceKey,destinationKey,t)=>call(root+"copy",t,json("POST",{bucketId:from,destinationBucket:to,sourceKey,destinationKey}));
 const ownerPath=path(ownerId,"owner.png"),memberPath=path(memberId,"member.png");
 await ok(await upload(bucket,ownerPath,owner),"Owner standard upload");
 await ok(await upload(bucket,memberPath,member),"Participant standard upload");
 // Exercise the candidate's actual output against the disposable bucket.
 // Deliberately reuse the caller buffer before the worker returns. Only send
 // the approved Blob, under the participant's own authorization. This does
 // not prevent unrelated clients from using the existing direct upload path.
 const prepare=(b,mime)=>prepareAttachmentPhoto(b,mime,{
  limits:{maxSide:100,maxPixels:1000,maxFrames:5,maxTotalPixels:2000,maxChunks:1000},
  deadline:performance.now()+10_000,memoryMiB:8,maxInflatedBytes:4096
 });
 const postPrepared=(name,photo)=>upload(bucket,path(memberId,name),member,"POST","false",photo.metadata.mime,photo.body);
 const decode=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
 const originals=[
  ["validated.jpg",fixtures.jpegProgressive],
  ["validated.png",fixtures.apng],
  ["validated.webp",["image/webp",mixedWebp]]
 ];
 for(const [name,[mime,b64]] of originals){
  const original=decode(b64),input=original.slice();
  const pending=prepare(input,mime);
  input.fill(0);
  const photo=await pending;
  await ok(await postPrepared(name,photo),"Participant validated "+name);
  const saved=await read(bucket,path(memberId,name),owner);
  assert.equal(saved.ok,true,"Organizer reads "+name);
  assert.deepEqual(new Uint8Array(await saved.arrayBuffer()),original,"Exact validated bytes for "+name);
 }
 await assert.rejects(()=>prepare(decode(brokenWebp),"image/webp"),/photo_decode_invalid/);
 // Finish validation as a current member, then lose membership before POST.
 const delayedPhoto=await prepare(decode(mixedWebp),"image/webp");
 // The real API must expose the declared MIME to the INSERT authorization
 // probe. All negative files use a valid canonical path and allowed bucket MIME.
 // This is a header contract, not a byte decoder.
 await denied(await upload(bucket,path(ownerId,"wrong.jpg"),owner),"PNG MIME on JPEG extension");
 await denied(await upload(bucket,path(ownerId,"wrong.webp"),owner),"PNG MIME on WebP extension");
 await denied(await upload(bucket,path(ownerId,"wrong.png"),owner,"POST","false","application/octet-stream"),"Generic MIME on photo extension");
 await denied(await upload(bucket,path(ownerId,"wrong.pdf"),owner),"Photo MIME on non-photo extension");
 const xml=new TextEncoder().encode('<?xml version="1.0"?><gpx version="1.1"/>');
 const xmlPath=path(ownerId,"route.gpx");
 await ok(await upload(bucket,xmlPath,owner,"POST","false","application/gpx+xml",xml),"Canonical GPX still supported");
 const xmlRead=await read(bucket,xmlPath,member);
 assert.equal(xmlRead.ok,true,"Participant GPX read");
 assert.deepEqual(new Uint8Array(await xmlRead.arrayBuffer()),xml,"Non-photo original bytes preserved");
 // The same account can use signed upload and copy in the control bucket.
 // These positive controls rule out a wrong route or broken token as the
 // explanation for rejection in the protected bucket.
 await ok(await issueUpload(control,"control-signed.png",owner),"Control signed-upload issuance");
 await ok(await upload(control,"control.png",owner),"Control direct upload");
 await ok(await copy(control,control,"control.png","control-copy.png",owner),"Control copy");
 await denied(await issueUpload(bucket,path(ownerId,"signed.png"),owner),"Protected signed-upload issuance");
 await denied(await issueUpload(bucket,path(memberId,"signed.png"),member),"Participant signed-upload issuance");
 await denied(await copy(bucket,bucket,ownerPath,path(ownerId,"copy.png"),owner),"Protected in-bucket copy");
 await denied(await copy(control,bucket,"control.png",path(ownerId,"copied-in.png"),owner),"Protected cross-bucket copy");
 await denied(await upload(bucket,path(ownerId,"nested/bad.png"),owner),"Nested path");
 await denied(await upload(bucket,path(memberId,"spoof.png"),owner),"Spoofed uploader");
 await denied(await upload(bucket,path(outsiderId,"outsider.png"),outsider),"Nonmember upload");
 await denied(await upload(bucket,path(ownerId,"anon.png"),anon),"Anonymous upload");
 await denied(await upload(bucket,ownerPath,owner,"PUT"),"Owner replace");
 await denied(await upload(bucket,ownerPath,owner,"POST","true"),"Owner upsert");
 const readBack=await read(bucket,ownerPath,member);
 assert.equal(readBack.ok,true,"Participant byte read");
 assert.deepEqual(new Uint8Array(await readBack.arrayBuffer()),bytes,"Original bytes preserved");
 await ok(await sign(bucket,ownerPath,member),"Participant read signing");
 await denied(await sign(bucket,ownerPath,outsider),"Nonmember read signing");
 await denied(await sign(bucket,ownerPath,anon),"Anonymous read signing");
 // Use the local service role solely to remove the synthetic membership.
 const removed=await call("/rest/v1/event_participants?event_id=eq."+event+"&user_id=eq."+memberId,service,{key:service,method:"DELETE",headers:{Prefer:"return=representation"}});
 assert.equal(removed.ok,true,"Remove local membership");
 assert.equal((await removed.json()).length,1,"Exactly one fixture membership removed");
 await denied(await postPrepared("after-removal.webp",delayedPhoto),"Validated photo cannot outlive upload authorization");
 await denied(await read(bucket,path(memberId,"validated.webp"),member),"Former member loses access to their own upload");
 await denied(await upload(bucket,path(memberId,"after-removal.png"),member),"Former member upload");
 await denied(await sign(bucket,ownerPath,member),"Former member cannot mint new read URL");
 await denied(await read(bucket,ownerPath,member),"Former member direct read");
 await ok(await sign(bucket,ownerPath,owner),"Organizer read remains");
 await ok(await read(bucket,memberPath,owner),"Organizer may read existing former-member attachment");
 // No direct storage metadata writes or deletes; stack disposal removes all
 // synthetic data and objects. Previously signed URLs are not revocable here.
 console.log("Actual local Storage direct upload, declared MIME, signed-upload/copy denial, validated JPEG/APNG/WebP bytes and membership revocation before POST passed; no Auth accounts created");
});
