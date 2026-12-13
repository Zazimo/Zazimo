// Draft helper; not deployed or connected to checkout.
// Caller must authenticate user and persist customer/attempt mappings before use.
export async function stripeTestPost(secret:string, path:"customers"|"checkout/sessions", fields:URLSearchParams, key:string) {
 if(!secret.startsWith("sk_test_")) throw new Error("Test credentials required");
 if(!key || key.length>255) throw new Error("Invalid idempotency key");
 const response=await fetch("https://api.stripe.com/v1/"+path,{method:"POST",headers:{Authorization:"Bearer "+secret,"Content-Type":"application/x-www-form-urlencoded","Idempotency-Key":key},body:fields,signal:AbortSignal.timeout(15000)});
 if(!response.ok) throw new Error("Stripe test request failed: "+response.status);
 const result=await response.json();
 if(result.livemode!==false) throw new Error("Unexpected billing mode");
 return result;
}
export async function createTestCustomer(secret:string, verifiedUserId:string) {
 if(!/^[0-9a-f-]{36}$/i.test(verifiedUserId))throw new Error("Invalid user");
 const result=await stripeTestPost(secret,"customers",new URLSearchParams({"metadata[zazimo_user_id]":verifiedUserId}),"zazimo-test-customer:"+verifiedUserId);
 if(typeof result.id!=="string"||!result.id.startsWith("cus_"))throw new Error("Invalid customer");
 return result.id as string;
}
export async function createTestCheckout(secret:string, customerId:string, configuredPriceId:string, configuredOrigin:string, durableAttemptId:string) {
 if(!customerId.startsWith("cus_")||!configuredPriceId.startsWith("price_")||!durableAttemptId)throw new Error("Invalid checkout configuration");
 const origin=new URL(configuredOrigin);
 if(origin.protocol!=="https:"||origin.origin!==configuredOrigin)throw new Error("Invalid return origin");
 const result=await stripeTestPost(secret,"checkout/sessions",new URLSearchParams({mode:"subscription",customer:customerId,"line_items[0][price]":configuredPriceId,"line_items[0][quantity]":"1",success_url:origin.origin+"/?billing=returned",cancel_url:origin.origin+"/?billing=cancelled"}),"zazimo-test-checkout:"+durableAttemptId);
 if(typeof result.id!=="string"||!result.id.startsWith("cs_test_")||typeof result.url!=="string"||new URL(result.url).origin!=="https://checkout.stripe.com")throw new Error("Invalid test session");
 return {id:result.id,url:result.url};
}
