import {test} from "node:test";
import assert from "node:assert/strict";
import {stagingConfig} from "./staging-config.mjs";
test("Free account rejects sixth new contact and photo like",async()=>{
 const {url,key}=stagingConfig();
 const email=process.env.ZAZIMO_STAGING_QUOTA_EMAIL,password=process.env.ZAZIMO_STAGING_QUOTA_PASSWORD;
 const targets=JSON.parse(process.env.ZAZIMO_STAGING_QUOTA_TARGETS||"[]");
 assert(email&&password&&targets.length===6&&new Set(targets).size===6&&targets.every(x=>typeof x==="string"&&/^[0-9a-f-]{36}$/i.test(x)),"Fresh synthetic Free account and six fixture profiles required");
 const call=(path,token,options={})=>fetch(url+path,{...options,headers:{apikey:key,"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{}),...options.headers},signal:AbortSignal.timeout(15000)});
 const login=await call("/auth/v1/token?grant_type=password",null,{method:"POST",body:JSON.stringify({email,password})});
 assert.equal(login.ok,true);const s=await login.json(),uid=s.user.id,token=s.access_token;
 const rpc=async()=>{const r=await call("/rest/v1/rpc/my_daily_quotas",token,{method:"POST",body:"{}"});assert.equal(r.ok,true);return r.json();};
 try{
 assert(!targets.includes(uid));
 const before=await rpc();assert.equal(before.premium,false);assert.equal(before.contacts_used,0);assert.equal(before.likes_used,0);
 for(let i=0;i<6;i++){
 const r=await call("/rest/v1/direct_messages",token,{method:"POST",body:JSON.stringify({sender_id:uid,recipient_id:targets[i],body:"Synthetic quota "+crypto.randomUUID()})});
 if(i<5)assert.equal(r.ok,true);else{assert.equal(r.ok,false);assert.match((await r.json()).message,/daily new contact limit/i);}
 }
 const repeat=await call("/rest/v1/direct_messages",token,{method:"POST",body:JSON.stringify({sender_id:uid,recipient_id:targets[0],body:"Existing contact "+crypto.randomUUID()})});assert.equal(repeat.ok,true);
 assert.equal((await rpc()).contacts_used,5);
 // Photo-like fixture payload is supplied by staging provisioning; do not guess schema.
 const likes=JSON.parse(process.env.ZAZIMO_STAGING_QUOTA_LIKES||"[]");
 assert.equal(likes.length,6);
 for(let i=0;i<6;i++){
 const r=await call("/rest/v1/profile_photo_likes",token,{method:"POST",body:JSON.stringify({...likes[i],user_id:uid})});
 if(i<5)assert.equal(r.ok,true);else{assert.equal(r.ok,false);assert.match((await r.json()).message,/daily photo like limit/i);}
 }
 assert.equal((await rpc()).likes_used,5);
 }finally{await call("/auth/v1/logout?scope=local",token,{method:"POST"});}
 // Disposable fixtures required: provisioning must remove synthetic accounts and quota logs after run.
});
