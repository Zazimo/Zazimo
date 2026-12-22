import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import jpeg from "npm:jpeg-js@0.4.4";
import { createGateway } from "./gateway.mjs";

// All network operations are intercepted. No keys or live users are required.
const url = "https://aaaaaaaaaaaaaaaaaaaa.supabase.co";
const path = url + "/functions/v1/activity-chat-photo";
const origin = "https://zazimo.github.io";
const jwt = role => "test." + Buffer.from(JSON.stringify({role})).toString("base64url") + ".fixture";
const anon = jwt("anon"), service = jwt("service_role"), bearer = "Bearer " + jwt("authenticated");
const publishable = "sb_publishable_local_project";
const actor = crypto.randomUUID(), event = crypto.randomUUID(), requestId = crypto.randomUUID();
const receipt = {id:crypto.randomUUID(),event_id:event,author_id:actor};
const headers = {
  origin, apikey:anon, authorization:bearer, "content-type":"image/jpeg",
  "x-zazimo-event-id":event, "x-zazimo-request-id":requestId,
  "x-zazimo-caption":encodeURIComponent("Výlet 🏔️\n100%"), "x-fake-credential":"never-forward",
};
const small = Uint8Array.from(jpeg.encode({data:new Uint8Array(8*8*4),width:8,height:8},80).data);
const photo = Uint8Array.of(...small.slice(0,2),255,225,0,9,69,120,105,102,0,0,88,...small.slice(2));
const request = (body=photo, overrides={}) => new Request(path,{
  method:"POST", headers:{...headers,...overrides},body,duplex:"half",
});
const login = "/auth/v1/user";
const quota = "/rest/v1/rpc/my_event_chat_photo_quota";
const signer = "/rest/v1/rpc/authorize_event_chat_jpeg";
const sender = "/rest/v1/rpc/send_event_chat_photo";
const mac = "c".repeat(64);
function fixture(custom={}, timeoutMs=15000) {
  const calls = [];
  const handlers = {
    [login]:{id:actor,role:"authenticated"},
    [quota]:{used:5,max_photos:5},
    [signer]:{mac,expires:Math.floor(Date.now()/1000)+60},
    [sender]:{...receipt,extra:"private"},
    ...custom,
  };
  const upload = createGateway({ url, anon, publishable, service, timeoutMs,
    fetchImpl:async(target,options)=>{
      const endpoint = new URL(target).pathname;
      calls.push({target,endpoint,...options,data:options.body && JSON.parse(options.body)});
      const handler=handlers[endpoint];
      if (typeof handler === "function") return handler(options);
      return Response.json(handler);
    },
  });
  return {calls, upload};
}
const denied = async(res,status,error)=>{
  assert.equal(res.status,status);
  assert.deepEqual(await res.json(),{error});
};

Deno.test("Pages preflight accepts only the configured origin and upload headers",async()=>{
  const {calls,upload}=fixture();
  const options = (more={})=>upload(new Request(path,{method:"OPTIONS",headers:{
    origin, "access-control-request-method":"POST",
    "access-control-request-headers":"apikey, Authorization, Content-Type, x-zazimo-event-id, x-zazimo-caption, x-zazimo-request-id",...more,
  }}));
  const ok=await options();
  assert.equal(ok.status,204);
  assert.equal(ok.headers.get("access-control-allow-origin"),origin);
  await denied(await options({"access-control-request-headers":"x-other"}),403,"invalid_preflight");
  await denied(await options({"access-control-request-method":"GET"}),403,"invalid_preflight");
  for (const other of [origin+".example","null","https://other.github.io"]) {
    const rejected=await upload(request(photo,{origin:other}));
    assert.equal(rejected.headers.get("access-control-allow-origin"),null);
    await denied(rejected,403,"origin_denied");
  }
  assert.equal(calls.length,0);
});

Deno.test("only the configured project keys can accompany a member session",async()=>{
  const {calls,upload}=fixture();
  for(const apikey of ["", "sb_publishable_other_project", service])
    await denied(await upload(request(photo,{apikey})),401,"sign_in_required");
  assert.equal(calls.length,0);
  const accepted=await upload(request(photo,{apikey:publishable}));
  assert.equal(accepted.status,201);
  assert.equal(calls[0].headers.Authorization,bearer);
  assert.equal(calls[0].headers.apikey,anon);
});

Deno.test("modern project keys keep the secret only on the server signing request",async()=>{
  const secret="sb_secret_local_project";
  const calls=[];
  const upload=createGateway({url,anon:publishable,publishable,service:secret,fetchImpl:async(target,options)=>{
    const endpoint=new URL(target).pathname;
    calls.push(endpoint);
    if(endpoint===signer){
      assert.equal(options.headers.apikey,secret);
      assert.ok(!("Authorization" in options.headers));
    }else{
      assert.equal(options.headers.apikey,publishable);
      assert.equal(options.headers.Authorization,bearer);
    }
    return Response.json({
      [login]:{id:actor,role:"authenticated"},[quota]:{used:0,max_photos:5},
      [signer]:{mac,expires:Math.floor(Date.now()/1000)+60},[sender]:receipt,
    }[endpoint]);
  }});
  const result=await upload(request(photo,{apikey:publishable}));
  assert.deepEqual(calls,[login,quota,signer,sender]);
  assert.equal(result.status,201);
  assert.deepEqual(await result.json(),receipt);
});

Deno.test("authenticated retry at five strips EXIF, signs only the verified payload and returns just the receipt",async()=>{
  const {calls,upload}=fixture();
  const res=await upload(request());
  assert.equal(res.status,201);
  assert.deepEqual(await res.json(),receipt);
  assert.equal(res.headers.get("access-control-allow-origin"),origin);
  assert.deepEqual(calls.map(c=>c.endpoint),[login,quota,signer,sender]);
  for (const c of calls) {
    assert.equal(c.target,url+c.endpoint);
    assert.equal(c.redirect,"error");
    assert.equal(c.method,c.endpoint===login?"GET":"POST");
    assert.equal(c.headers.apikey,c.endpoint===signer?service:anon);
    assert.equal(c.headers.Authorization,c.endpoint===signer?"Bearer "+service:bearer);
    assert.ok(!JSON.stringify(c.data ?? {}).includes(service));
    assert.ok(!JSON.stringify(c.headers).includes("never-forward"));
  }
  assert.deepEqual(calls[1].data,{p_event_id:event});
  const data={p_event_id:event,p_request_id:requestId,p_body:"Výlet 🏔️\n100%",p_photo:Buffer.from(small).toString("base64")};
  assert.deepEqual(calls[2].data,{...data,p_actor:actor});
  assert.deepEqual(calls[3].data,{...data,p_mime:"image/jpeg",p_mac:mac,p_expires:calls[3].data.p_expires});
  assert.ok(Number.isInteger(calls[3].data.p_expires));
});

Deno.test("invalid identity, suspended member and malformed quota stop before the signer",async()=>{
  for (const [endpoint,reply,status,error] of [
    [login,()=>Response.json({}, {status:401}),401,"sign_in_required"],
    [login,{id:actor,role:"authenticated",is_anonymous:true},401,"sign_in_required"],
    [login,{id:actor,role:"service_role"},401,"sign_in_required"],
    [quota,()=>Response.json({code:"42501"},{status:403}),403,"membership_required"],
    [quota,{used:3,max_photos:50},403,"membership_required"],
  ]) {
    const f=fixture({[endpoint]:reply});
    await denied(await f.upload(request()),status,error);
    assert.equal(f.calls.at(-1).endpoint,endpoint);
  }
  const f=fixture();
  await denied(await f.upload(request(photo,{authorization:"Bearer "+service})),401,"sign_in_required");
  await denied(await f.upload(request(photo,{authorization:"Bearer token"})),401,"sign_in_required");
  await denied(await f.upload(request(photo,{"x-zazimo-caption":"%00"})),400,"invalid_caption");
  await denied(await f.upload(request(photo,{"x-zazimo-caption":"x".repeat(501)})),400,"invalid_caption");
  assert.equal(f.calls.length,0);
});

Deno.test("reject oversized, incomplete and non-baseline input, even without a true Content-Length",async()=>{
  const {upload,calls}=fixture();
  const huge=new Uint8Array(512001);
  await denied(await upload(request(huge,{"content-length":"512001"})),413,"body_too_large");
  await denied(await upload(request(huge,{"content-length":"4"})),413,"body_too_large");
  await denied(await upload(request(huge)),413,"body_too_large");
  await denied(await upload(request(photo,{"content-type":"image/png"})),415,"invalid_photo_type");
  await denied(await upload(request(photo,{"content-length":"4"})),400,"invalid_length");
  const frame = small.findIndex((b,i)=>b===255 && small[i+1]===192);
  assert.ok(frame>0);
  const large=small.slice(), progressive=small.slice(), sequential=small.slice();
  large[frame+7]=0x04;large[frame+8]=0xb1;
  progressive[frame+1]=194;sequential[frame+1]=193;
  await denied(await upload(request(large)),413,"photo_limit");
  const scan=small.findIndex((b,i)=>b===255 && small[i+1]===218);
  assert.ok(scan>0);
  const second=Uint8Array.of(...small.slice(0,-2),...small.slice(scan));
  for (const bad of [progressive,sequential,second,small.slice(0,-1),new Uint8Array(33)]) {
    await denied(await upload(request(bad)),422,"invalid_photo");
  }
  assert.ok(calls.every(c=>[login,quota].includes(c.endpoint)));
});

Deno.test("server quota, rate limit, access loss, signer failure and ambiguous receipt keep details private",async()=>{
  for(const [endpoint,reply,status,error] of [
    [signer,{mac:"missing"},503,"photo_unavailable"],
    [signer,()=>Response.json({error:service},{status:500}),503,"photo_unavailable"],
    [sender,()=>Response.json({code:"P0001",message:"chat_photo_limit"},{status:400}),409,"chat_photo_limit"],
    [sender,()=>Response.json({code:"P0001",message:"Message rate limit reached. Try again shortly."},{status:400}),429,"chat_rate_limit"],
    [sender,()=>Response.json({code:"42501"},{status:403}),403,"membership_required"],
    [sender,{...receipt,author_id:crypto.randomUUID()},502,"upload_unknown"],
    [sender,()=>{throw Error(service);},502,"upload_unknown"],
  ]) {
    const f=fixture({[endpoint]:reply});
    await denied(await f.upload(request(photo,{"x-zazimo-caption":""})),status,error);
    assert.equal(f.calls.at(-1).endpoint,endpoint);
    assert.equal(f.calls[2].data.p_body,"📷");
  }
});

Deno.test("stalled body times out, prevents parallel work and releases the isolate",async()=>{
  let cancelled=false;
  const stream=new ReadableStream({ cancel(){cancelled=true;} });
  const f=fixture({},100);
  const first=f.upload(request(stream));
  await denied(await f.upload(request()),503,"photo_busy");
  await denied(await first,408,"photo_timeout");
  assert.ok(cancelled);
  assert.deepEqual(f.calls.map(c=>c.endpoint),[login,quota]);
  await denied(await f.upload(request(new Uint8Array(30))),422,"invalid_photo");
});
