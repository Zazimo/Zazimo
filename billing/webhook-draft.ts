// Draft only. No entitlement changes, no deployment.
const encoder=new TextEncoder();
function equalHex(a:string,b:string){if(a.length!==b.length)return false;let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);return diff===0;}
export async function verifyTestWebhook(raw:Uint8Array,header:string,secret:string,now=Math.floor(Date.now()/1000)){
 if(!secret.startsWith("whsec_"))throw new Error("Missing webhook secret");
 const parts=header.split(",").map(x=>x.trim());
 const timestamps=parts.filter(x=>x.startsWith("t=")).map(x=>x.slice(2));
 if(timestamps.length!==1||!/^\d+$/.test(timestamps[0]))throw new Error("Invalid timestamp");
 const timestamp=Number(timestamps[0]);
 if(!Number.isSafeInteger(timestamp)||Math.abs(now-timestamp)>300)throw new Error("Expired signature");
 const prefix=encoder.encode(timestamps[0]+".");
 const payload=new Uint8Array(prefix.length+raw.length);payload.set(prefix);payload.set(raw,prefix.length);
 const key=await crypto.subtle.importKey("raw",encoder.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const mac=new Uint8Array(await crypto.subtle.sign("HMAC",key,payload));
 const expected=Array.from(mac,x=>x.toString(16).padStart(2,"0")).join("");
 if(!parts.filter(x=>/^v1=[a-f0-9]{64}$/.test(x)).some(x=>equalHex(x.slice(3),expected)))throw new Error("Invalid signature");
 const event=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw));
 if(event.livemode!==false||typeof event.id!=="string"||!event.id.startsWith("evt_")||typeof event.type!=="string")throw new Error("Invalid test event");
 return event;
}
Deno.serve(async req=>{
 if(req.method!=="POST")return new Response(null,{status:405});
 try{
 const raw=new Uint8Array(await req.arrayBuffer());
 if(raw.length>1048576)return new Response(null,{status:413});
 await verifyTestWebhook(raw,req.headers.get("stripe-signature")||"",Deno.env.get("STRIPE_TEST_WEBHOOK_SECRET")||"");
 // Return retryable failure until transactional ledger and reconciliation exist.
 return new Response("Test reconciliation not enabled",{status:503});
 }catch{return new Response("Invalid webhook",{status:400});}
});
