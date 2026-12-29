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
 return {url:url.origin,key};
}

/** Hosted cover mutations require explicit, dedicated pre-existing identities. */
export function coverFixtureConfig(env=process.env){
 const {url,key}=stagingConfig(env);
 if(key!==key.trim())throw Error('Staging public API key required');
 if(!/^sb_publishable_[A-Za-z0-9_-]{20,}$/.test(key)){
  const segments=key.split('.');
  let claims;
  try{
   if(segments.length!==3||!segments.every(s=>/^[A-Za-z0-9_-]+$/.test(s)))throw Error();
   claims=JSON.parse(Buffer.from(segments[1],'base64url').toString('utf8'));
  }catch{throw Error('Staging public API key required');}
  // Format/ref check only; actual signature and identity are verified by Auth.
  if(claims?.role!=='anon'||claims?.ref!==env.ZAZIMO_STAGING_PROJECT_REF)throw Error('Staging anon key for this project required');
 }
 if(env.ZAZIMO_COVER_FIXTURES_EXCLUSIVE!=='true')throw Error('Dedicated exclusive cover fixtures required');
 const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
 const fixtures=['A','B'].map(label=>{
  const prefix='ZAZIMO_STAGING_'+label+'_';
  const email=env[prefix+'EMAIL'],password=env[prefix+'PASSWORD'],id=env[prefix+'ID'];
  if(typeof email!=='string'||!email.trim()||email!==email.trim()||typeof password!=='string'||!password||typeof id!=='string'||!uuid.test(id))throw Error('Missing pre-provisioned cover fixture');
  return Object.freeze({email,password,id:id.toLowerCase()});
 });
 if(fixtures[0].id===fixtures[1].id||fixtures[0].email.toLowerCase()===fixtures[1].email.toLowerCase())throw Error('Distinct cover fixtures required');
 return Object.freeze({url,key,fixtures:Object.freeze(fixtures)});
}

// Record every newly issued token before checking identity so the caller can
// log out even after an unexpected Auth response. Never use it to mutate data.
export async function authenticateCoverFixtures(config,call,sessions){
 for(const fixture of config.fixtures){
  const r=await call('/auth/v1/token?grant_type=password',null,{method:'POST',body:JSON.stringify({email:fixture.email,password:fixture.password})});
  if(!r.ok)throw Error('Cover fixture login failed');
  const login=await r.json();
  if(typeof login?.access_token!=='string'||!login.access_token)throw Error('Missing cover fixture session');
  sessions.push(login);
  if(login.user?.id!==fixture.id)throw Error('Unexpected cover fixture identity');
  const verified=await call('/auth/v1/user',login.access_token);
  if(!verified.ok||(await verified.json())?.id!==fixture.id)throw Error('Cover fixture identity verification failed');
 }
}
