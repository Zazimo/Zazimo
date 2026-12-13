import {test} from "node:test";
import assert from "node:assert/strict";
import {stagingConfig} from "./staging-config.mjs";
test("direct message visibility across three synthetic accounts",async()=>{
 const {url,key}=stagingConfig();
 const sessions=[];
 const call=(path,token,options={})=>fetch(url+path,{...options,headers:{apikey:key,"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{}),...options.headers},signal:AbortSignal.timeout(15000)});
 let messageId,unexpectedId,blocked=false;
 try{
 for(const label of ["A","B","C"]){
 const email=process.env["ZAZIMO_STAGING_"+label+"_EMAIL"],password=process.env["ZAZIMO_STAGING_"+label+"_PASSWORD"];
 assert(email&&password,"Synthetic credentials required");
 const r=await call("/auth/v1/token?grant_type=password",null,{method:"POST",body:JSON.stringify({email,password})});
 assert.equal(r.ok,true,"Synthetic login failed");
 sessions.push(await r.json());
 }
 const [a,b,c]=sessions;
 assert.equal(new Set(sessions.map(s=>s.user.id)).size,3);
 const created=await call("/rest/v1/direct_messages",a.access_token,{method:"POST",headers:{Prefer:"return=representation"},body:JSON.stringify({sender_id:a.user.id,recipient_id:b.user.id,body:"Synthetic integration "+crypto.randomUUID()})});
 assert.equal(created.ok,true,"Message creation failed");
 const rows=await created.json();messageId=rows[0].id;
 const path="/rest/v1/direct_messages?select=id&id=eq."+encodeURIComponent(messageId);
 for(const [s,count] of [[a,1],[b,1],[c,0]]){
 const r=await call(path,s.access_token);assert.equal(r.ok,true);assert.equal((await r.json()).length,count);
 }
 const block=await call("/rest/v1/user_blocks",b.access_token,{method:"POST",body:JSON.stringify({blocker_id:b.user.id,blocked_id:a.user.id})});
 assert.equal(block.ok,true,"Block creation failed");blocked=true;
 const denied=await call("/rest/v1/direct_messages",a.access_token,{method:"POST",headers:{Prefer:"return=representation"},body:JSON.stringify({sender_id:a.user.id,recipient_id:b.user.id,body:"Blocked synthetic "+crypto.randomUUID()})});
 if(denied.ok){const rows=await denied.json();if(rows[0]?.id)unexpectedId=rows[0].id;}
 assert.equal(denied.ok,false,"Blocked sender must be rejected");
 }finally{
 try{if(blocked){const [a,b]=sessions;const r=await call('/rest/v1/user_blocks?blocker_id=eq.'+encodeURIComponent(b.user.id)+'&blocked_id=eq.'+encodeURIComponent(a.user.id),b.access_token,{method:'DELETE'});assert.equal(r.ok,true,'Block cleanup failed');}}finally{
 try{if(unexpectedId)await call('/rest/v1/direct_messages?id=eq.'+encodeURIComponent(unexpectedId),sessions[0].access_token,{method:'DELETE'});if(messageId){const r=await call("/rest/v1/direct_messages?id=eq."+encodeURIComponent(messageId),sessions[0].access_token,{method:"DELETE"});assert.equal(r.ok,true,"Fixture cleanup failed");}}finally{
 await Promise.allSettled(sessions.map(s=>call("/auth/v1/logout?scope=local",s.access_token,{method:"POST"})));
 }
 }
 }
});
