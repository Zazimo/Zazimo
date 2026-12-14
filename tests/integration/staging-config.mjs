// Decode only to reject privileged or mismatched legacy keys; the server verifies signatures.
function assertPublicKey(key,expected){
 if(/^sb_publishable_[A-Za-z0-9_-]+$/.test(key))return;
 const parts=key.split('.');
 if(parts.length!==3||!parts.every(p=>/^[A-Za-z0-9_-]+$/.test(p)))throw new Error("Staging public API key required");
 let claims;
 try{claims=JSON.parse(Buffer.from(parts[1],'base64url').toString('utf8'));}catch{throw new Error("Staging public API key required");}
 if(claims?.role!=='anon'||claims?.ref!==expected)throw new Error("Staging public API key required");
}
// Never run integration tests against production.
export function stagingConfig(env=process.env){
 const rawUrl=env.ZAZIMO_STAGING_URL;
 if(typeof rawUrl!=="string"||rawUrl!==rawUrl.trim())throw new Error("Dedicated staging project required");
 const url=new URL(rawUrl);
 const expected=env.ZAZIMO_STAGING_PROJECT_REF||"";
 if(!/^[a-z0-9]{20}$/.test(expected)||expected==="yurqbwylqbzuvpgdcyvv"||url.origin!=="https://"+expected+".supabase.co"||url.pathname!=="/"||url.search||url.hash||url.username||url.password)throw new Error("Dedicated staging project required");
 if(env.ZAZIMO_ALLOW_STAGING_TESTS!=="true")throw new Error("Staging tests not enabled");
 const key=env.ZAZIMO_STAGING_ANON_KEY;
 if(typeof key!=="string"||!key.trim())throw new Error("Missing staging public API key");
 assertPublicKey(key,expected);
 return {url:url.origin,key};
}
