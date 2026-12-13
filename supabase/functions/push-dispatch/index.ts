import webpush from "npm:web-push@3.6.7";
import {createClient} from "npm:@supabase/supabase-js@2.49.4";
const env=(k:string)=>Deno.env.get(k)||"";
Deno.serve(async(req)=>{
 const secret=env("PUSH_DISPATCH_SECRET");
 if(req.method!=="POST"||!secret||req.headers.get("Authorization")!=="Bearer "+secret)return new Response("Forbidden",{status:403});
 if(env("PUSH_DELIVERY_ENABLED")!=="true")return new Response("Disabled",{status:503});
 const pub=env("VAPID_PUBLIC_KEY"),priv=env("VAPID_PRIVATE_KEY"),subject=env("VAPID_SUBJECT");
 if(!pub||!priv||!subject||!env("SUPABASE_SERVICE_ROLE_KEY")||!env("SUPABASE_URL"))return new Response("Not configured",{status:503});
 webpush.setVapidDetails(subject,pub,priv);
 const db=createClient(env("SUPABASE_URL"),env("SUPABASE_SERVICE_ROLE_KEY"),{auth:{persistSession:false}});
 const {data:jobs,error}=await db.rpc("claim_push_jobs",{batch_size:5});
 if(error)return new Response("Queue unavailable",{status:503});
 for(const j of jobs||[]){
 const finish=async(outcome:string)=>db.rpc("finish_push_job",{job_id:j.job_id,token:j.lease_token,outcome});
 try{
 const gate=await db.rpc("check_push_delivery",{job_id:j.job_id,token:j.lease_token});
 if(gate.error){await finish("retry");continue;}
 if(gate.data!=="allowed"){if(gate.data==="disabled"||gate.data==="cancelled")await finish("cancelled");continue;}
 const {data:s,error:e}=await db.from("push_subscriptions").select("endpoint,p256dh,auth_key").eq("id",j.subscription_id).maybeSingle();
 if(e){await finish("retry");continue;}if(!s){await finish("cancelled");continue;}
 const url=new URL(s.endpoint);
 const allowed=["fcm.googleapis.com","updates.push.services.mozilla.com","web.push.apple.com"];
 if(url.protocol!=="https:"||url.username||url.password||url.port||!allowed.includes(url.hostname)){await finish("failed");continue;}
 try{await webpush.sendNotification({endpoint:s.endpoint,keys:{p256dh:s.p256dh,auth:s.auth_key}},JSON.stringify({type:"update"}),{TTL:300,timeout:10000});await finish("sent");}
 catch(err){const status=(err as {statusCode?:number}).statusCode;if(status===404||status===410){await finish("failed");await db.from("push_subscriptions").delete().eq("id",j.subscription_id);}else await finish(!status||status===429||status>=500?"retry":"failed");}
 }catch{await finish("retry");}
 }
 return Response.json({processed:jobs?.length||0});
});
