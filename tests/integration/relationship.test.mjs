import {test} from "node:test";
import assert from "node:assert/strict";
import {stagingConfig} from "./staging-config.mjs";
test("anti-dating fixture has no relationship matches and recommendations endpoint exists",async()=>{
 const {url,key}=stagingConfig();
 const email=process.env.ZAZIMO_STAGING_ANTIDATING_EMAIL,password=process.env.ZAZIMO_STAGING_ANTIDATING_PASSWORD;
 assert(email&&password,"Synthetic anti-dating fixture required");
 const call=(path,token,body)=>fetch(url+path,{method:"POST",headers:{apikey:key,"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
 const login=await call("/auth/v1/token?grant_type=password",null,{email,password});assert.equal(login.ok,true);
 const s=await login.json();
 try{
 const matches=await call("/rest/v1/rpc/relationship_matches",s.access_token,{});assert.equal(matches.ok,true);assert.deepEqual(await matches.json(),[]);
 const rec=await call("/rest/v1/rpc/recommend_members",s.access_token,{});assert.equal(rec.ok,true,"Recommendation RPC missing or unavailable");
 const rows=await rec.json();assert(Array.isArray(rows));
 for(const row of rows){assert.notEqual(row.member_id??row.user_id??row.id,s.user.id);for(const field of ["latitude","longitude","lat","lon","lng"])assert(!Object.hasOwn(row,field));}
 }finally{await call("/auth/v1/logout?scope=local",s.access_token,{});}
});
