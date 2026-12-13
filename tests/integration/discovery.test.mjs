import {test} from "node:test";
import assert from "node:assert/strict";
import {stagingConfig} from "./staging-config.mjs";
test("nearby discovery exposes distance bands, not coordinates",async()=>{
 const {url,key}=stagingConfig();
 const email=process.env.ZAZIMO_STAGING_DISCOVERY_EMAIL,password=process.env.ZAZIMO_STAGING_DISCOVERY_PASSWORD;
 const expected=process.env.ZAZIMO_STAGING_NEARBY_MEMBER_ID;
 assert(email&&password&&expected,"Preconfigured synthetic nearby fixtures required");
 const call=(path,token,body)=>fetch(url+path,{method:"POST",headers:{apikey:key,"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
 const login=await call("/auth/v1/token?grant_type=password",null,{email,password});assert.equal(login.ok,true);
 const s=await login.json();
 try{
 const r=await call("/rest/v1/rpc/nearby_members",s.access_token,{radius_km:10});assert.equal(r.ok,true);
 const rows=await r.json();assert(Array.isArray(rows));assert(rows.some(x=>x.member_id===expected),"Expected nearby fixture missing");
 assert.equal(new Set(rows.map(x=>x.member_id)).size,rows.length);
 for(const row of rows){assert.deepEqual(Object.keys(row).sort(),["distance_band","member_id"]);assert.equal(typeof row.distance_band,"string");assert.notEqual(row.member_id,s.user.id);}
 }finally{await call("/auth/v1/logout?scope=local",s.access_token,{});}
});
