// Pure test-mode evaluator. Never writes production entitlements.
export type TestSubscription = {
 livemode: false;
 status: string;
 confirmedPaidUntil: string | null;
 cancelAtPeriodEnd: boolean;
 revoked: boolean;
};
export function evaluateTestEntitlement(s:TestSubscription, nowMs=Date.now()){
 const expiry=s.confirmedPaidUntil===null?NaN:Date.parse(s.confirmedPaidUntil);
 const valid=s.livemode===false&&s.revoked===false&&Number.isFinite(expiry)&&Number.isFinite(nowMs)&&expiry>nowMs;
 const allowed=["active","past_due","canceled"].includes(s.status);
 const premium=valid&&allowed;
 return {premium,validUntil:premium?new Date(expiry).toISOString():null,renewalExpected:premium&&s.status==="active"&&!s.cancelAtPeriodEnd};
}
// confirmedPaidUntil must be derived from verified paid invoices, never from checkout redirects.
// Refund/dispute revocation policy requires owner approval before production.
