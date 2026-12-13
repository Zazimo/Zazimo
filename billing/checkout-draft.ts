// Draft, not deployed. Requires verified Stripe test prices and Supabase configuration.
Deno.serve(async (req) => {
 const origin = Deno.env.get("APP_ORIGIN") || "";
 const headers = {"Content-Type":"application/json","Access-Control-Allow-Origin":origin,"Access-Control-Allow-Headers":"authorization, content-type, apikey","Access-Control-Allow-Methods":"POST, OPTIONS","Vary":"Origin"};
 const reply=(status:number,data:unknown)=>new Response(JSON.stringify(data),{status,headers});
 if (!origin || req.headers.get("origin")!==origin) return reply(403,{error:"Origin rejected"});
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 if(req.method!=="POST")return reply(405,{error:"Method not allowed"});
 try {
 const secret=Deno.env.get("STRIPE_TEST_SECRET")||"";
 if(!secret.startsWith("sk_test_"))return reply(503,{error:"Test billing unavailable"});
 const auth=req.headers.get("authorization")||"";
 if(!auth.startsWith("Bearer "))return reply(401,{error:"Authentication required"});
 const userResponse=await fetch(Deno.env.get("SUPABASE_URL")+"/auth/v1/user",{headers:{Authorization:auth,apikey:Deno.env.get("SUPABASE_ANON_KEY")||""}});
 if(!userResponse.ok)return reply(401,{error:"Invalid session"});
 const user=await userResponse.json();
 if(typeof user.id!=="string")return reply(401,{error:"Invalid session"});
 const body=await req.json();
 if(body.plan!=="monthly"&&body.plan!=="yearly")return reply(400,{error:"Invalid plan"});
 const price=Deno.env.get(body.plan==="monthly"?"STRIPE_TEST_MONTHLY_PRICE":"STRIPE_TEST_YEARLY_PRICE")||"";
 if(!price.startsWith("price_"))return reply(503,{error:"Test price unavailable"});
 // Fail closed until durable customer mapping and checkout idempotency are implemented.
 return reply(503,{error:"Test checkout not enabled"});
 }catch{return reply(400,{error:"Checkout request failed"});}
});
