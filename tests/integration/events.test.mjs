import {test} from "node:test";
import assert from "node:assert/strict";
import {stagingConfig} from "./staging-config.mjs";
test("event ownership and capacity",async()=>{
 const {url,key}=stagingConfig(),sessions=[];
 const call=(path,token,options={})=>fetch(url+path,{...options,headers:{apikey:key,"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{}),...options.headers},signal:AbortSignal.timeout(15000)});
 let id;
 try{
 for(const label of ["A","B","C"]){
 const email=process.env["ZAZIMO_STAGING_"+label+"_EMAIL"],password=process.env["ZAZIMO_STAGING_"+label+"_PASSWORD"];
 assert(email&&password);
 const r=await call("/auth/v1/token?grant_type=password",null,{method:"POST",body:JSON.stringify({email,password})});assert.equal(r.ok,true);sessions.push(await r.json());
 }
 const [a,b,c]=sessions;assert.equal(new Set(sessions.map(s=>s.user.id)).size,3);
 const created=await call("/rest/v1/events",a.access_token,{method:"POST",headers:{Prefer:"return=representation"},body:JSON.stringify({organizer_id:a.user.id,title:"Synthetic event "+crypto.randomUUID(),starts_at:new Date(Date.now()+86400000).toISOString(),capacity:1})});
 assert.equal(created.ok,true);const rows=await created.json();id=rows[0].id;
 const path="/rest/v1/events?id=eq."+encodeURIComponent(id);
 const edit=await call(path,c.access_token,{method:"PATCH",headers:{Prefer:"return=representation"},body:JSON.stringify({title:"Unauthorized edit"})});
 if(edit.ok)assert.equal((await edit.json()).length,0);
 const join=s=>call("/rest/v1/event_participants",s.access_token,{method:"POST",body:JSON.stringify({event_id:id,user_id:s.user.id})});
 assert.equal((await join(b)).ok,true);
 assert.equal((await join(c)).ok,false,"Capacity must be enforced");
 }finally{
 try{if(id){const r=await call("/rest/v1/events?id=eq."+encodeURIComponent(id),sessions[0].access_token,{method:"DELETE"});assert.equal(r.ok,true,"Event cleanup failed");}}finally{await Promise.allSettled(sessions.map(s=>call("/auth/v1/logout?scope=local",s.access_token,{method:"POST"})));}
 }
});
