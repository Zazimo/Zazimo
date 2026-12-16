// Fail closed at both staging Edge entrypoints before starting a request listener.
// This is an accidental-deployment guard, not a production authorization boundary.
export function stagingCoverConfig(get) {
 const ref=get('EVENT_COVER_STAGING_PROJECT_REF');
 const baseUrl=get('SUPABASE_URL');
 if(typeof ref!=='string'||!/^[a-z0-9]{20}$/.test(ref)||ref==='yurqbwylqbzuvpgdcyvv'||baseUrl!=='https://'+ref+'.supabase.co')throw Error('Independent event cover staging project required');
 const anonKey=get('SUPABASE_ANON_KEY'),serviceKey=get('SUPABASE_SERVICE_ROLE_KEY');
 if(typeof anonKey!=='string'||!anonKey||anonKey!==anonKey.trim()||typeof serviceKey!=='string'||!serviceKey||serviceKey!==serviceKey.trim()||anonKey===serviceKey)throw Error('Event cover staging credentials missing or invalid');
 const origins=(get('EVENT_COVER_ALLOWED_ORIGINS')||'').split(',').map(x=>x.trim()).filter(Boolean);
 if(!origins.length||origins.some(x=>{try{return !x.startsWith('https://')||new URL(x).origin!==x}catch{return true}}))throw Error('Explicit HTTPS event cover staging origins required');
 return {baseUrl,anonKey,serviceKey,origins};
}
