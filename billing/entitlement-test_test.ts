import {evaluateTestEntitlement,type TestSubscription} from "./entitlement-test.ts";
const now=Date.parse("2026-01-01T00:00:00Z");
const base:TestSubscription={livemode:false,status:"active",confirmedPaidUntil:"2026-02-01T00:00:00Z",cancelAtPeriodEnd:false,revoked:false};
function check(value:boolean,expected:boolean){if(value!==expected)throw new Error("Expected "+expected+", received "+value);}
Deno.test("paid active subscription",()=>{const r=evaluateTestEntitlement(base,now);check(r.premium,true);check(r.renewalExpected,true);});
Deno.test("cancel at period end retains paid access",()=>{const r=evaluateTestEntitlement({...base,cancelAtPeriodEnd:true},now);check(r.premium,true);check(r.renewalExpected,false);});
Deno.test("failed renewal retains only paid period",()=>{check(evaluateTestEntitlement({...base,status:"past_due"},now).premium,true);check(evaluateTestEntitlement({...base,status:"past_due"},Date.parse(base.confirmedPaidUntil!)).premium,false);});
Deno.test("expired, unpaid, invalid or revoked access denied",()=>{for(const s of [{...base,confirmedPaidUntil:null},{...base,confirmedPaidUntil:"invalid"},{...base,confirmedPaidUntil:"2025-12-31T00:00:00Z"},{...base,status:"incomplete"},{...base,revoked:true}])check(evaluateTestEntitlement(s,now).premium,false);});
Deno.test("live payload rejected by test evaluator",()=>{check(evaluateTestEntitlement({...base,livemode:true} as unknown as TestSubscription,now).premium,false);});
Deno.test("canceled subscription retains confirmed paid period",()=>{check(evaluateTestEntitlement({...base,status:"canceled"},now).premium,true);});
