import {test} from "node:test";
import assert from "node:assert/strict";
import {stagingConfig} from "./staging-config.mjs";
test("group content is restricted to members and owner",async()=>{
 const {url,key}=stagingConfig(),sessions=[];
 const call=(path,token,options={})=>fetch(url+path,{...options,headers:{apikey:key,"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{}),...options.headers},signal:AbortSignal.timeout(15000)});
 try{
 for(const label of ["A","B","C"]){
 const email=process.env["ZAZIMO_STAGING_"+label+"_EMAIL"],password=process.env["ZAZIMO_STAGING_"+label+"_PASSWORD"];
 assert(email&&password);
 const r=await call("/auth/v1/token?grant_type=password",null,{method:"POST",body:JSON.stringify({email,password})});assert.equal(r.ok,true);sessions.push(await r.json());
 }
 const [a,b,c]=sessions;assert.equal(new Set(sessions.map(s=>s.user.id)).size,3);
 const group=await call("/rest/v1/community_groups",a.access_token,{method:"POST",headers:{Prefer:"return=representation"},body:JSON.stringify({owner_id:a.user.id,name:"Synthetic group "+crypto.randomUUID()})});
 assert.equal(group.ok,true);const id=(await group.json())[0].id;
 const post=s=>call("/rest/v1/community_posts",s.access_token,{method:"POST",headers:{Prefer:"return=representation"},body:JSON.stringify({group_id:id,author_id:s.user.id,body:"Synthetic "+crypto.randomUUID()})});
 const created=await post(a);assert.equal(created.ok,true);const pid=(await created.json())[0].id;
 const path="/rest/v1/community_posts?select=id&id=eq."+encodeURIComponent(pid);
 const visible=async(s,n)=>{const r=await call(path,s.access_token);assert.equal(r.ok,true);assert.equal((await r.json()).length,n);};
 await visible(a,1);await visible(c,0);
 assert.equal((await post(c)).ok,false);
 const join=await call("/rest/v1/community_members",b.access_token,{method:"POST",body:JSON.stringify({group_id:id,user_id:b.user.id})});assert.equal(join.ok,true);
 await visible(b,1);assert.equal((await post(b)).ok,true);
 const leave=await call("/rest/v1/community_members?group_id=eq."+encodeURIComponent(id)+"&user_id=eq."+encodeURIComponent(b.user.id),b.access_token,{method:"DELETE"});assert.equal(leave.ok,true);await visible(b,0);
 }finally{await Promise.allSettled(sessions.map(s=>call("/auth/v1/logout?scope=local",s.access_token,{method:"POST"})));}
 // Dedicated disposable staging fixtures; privileged provisioning must remove groups and posts after run.
});
