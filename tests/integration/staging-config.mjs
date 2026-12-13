// Never run integration tests against production.
export function stagingConfig(env=process.env){
 const url=new URL(env.ZAZIMO_STAGING_URL||"");
 const expected=env.ZAZIMO_STAGING_PROJECT_REF||"";
 if(!/^[a-z0-9]{20}$/.test(expected)||expected==="yurqbwylqbzuvpgdcyvv"||url.origin!=="https://"+expected+".supabase.co"||url.pathname!=="/"||url.search||url.hash||url.username||url.password)throw new Error("Dedicated staging project required");
 if(env.ZAZIMO_ALLOW_STAGING_TESTS!=="true")throw new Error("Staging tests not enabled");
 const key=env.ZAZIMO_STAGING_ANON_KEY;
 if(!key)throw new Error("Missing staging public API key");
 return {url:url.origin,key};
}
