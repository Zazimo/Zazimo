import {test} from "node:test";
import assert from "node:assert/strict";
import {stagingConfig} from "./staging-config.mjs";
test("synthetic staging account authentication and logout",async()=>{
 const {url,key}=stagingConfig();
 const email=process.env.ZAZIMO_STAGING_TEST_EMAIL;
 const password=process.env.ZAZIMO_STAGING_TEST_PASSWORD;
 assert(email&&password,"Pre-provisioned synthetic account required");
 const request=(path,body,token)=>fetch(url+"/auth/v1/"+path,{method:"POST",headers:{apikey:key,"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
 const invalid=await request("token?grant_type=password",{email,password:crypto.randomUUID()});
 assert.equal(invalid.ok,false);
 const login=await request("token?grant_type=password",{email,password});
 assert.equal(login.ok,true,"Synthetic account login failed");
 const session=await login.json();
 assert(session.access_token&&session.refresh_token&&session.user?.id);
 try{
 const user=await fetch(url+"/auth/v1/user",{headers:{apikey:key,Authorization:"Bearer "+session.access_token},signal:AbortSignal.timeout(15000)});
 assert.equal(user.ok,true);
 assert.equal((await user.json()).id,session.user.id);
 }finally{
 const logout=await request("logout?scope=local",{},session.access_token);
 assert.equal(logout.ok,true,"Logout failed");
 }
 const refresh=await request("token?grant_type=refresh_token",{refresh_token:session.refresh_token});
 assert.equal(refresh.ok,false,"Logged-out refresh token must be rejected");
});
