// Keep the known production target forbidden even for imported handler factories.
// This complements the explicit project-ref check at the deployed entrypoints.
export function requireIndependentCoverUrl(baseUrl) {
 if(typeof baseUrl!=='string'||!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(baseUrl)||baseUrl==='https://yurqbwylqbzuvpgdcyvv.supabase.co')throw Error('Independent event cover staging project required');
}

// Fail closed at both staging Edge entrypoints before starting a request listener.
// This is an accidental-deployment guard, not a production authorization boundary.
export function stagingCoverConfig(get) {
 const ref=get('EVENT_COVER_STAGING_PROJECT_REF');
 const baseUrl=get('SUPABASE_URL');
 requireIndependentCoverUrl(baseUrl);
 if(typeof ref!=='string'||!/^[a-z0-9]{20}$/.test(ref)||baseUrl!=='https://'+ref+'.supabase.co')throw Error('Independent event cover staging project required');
 const anonKey=get('SUPABASE_ANON_KEY'),serviceKey=get('SUPABASE_SERVICE_ROLE_KEY');
 if(typeof anonKey!=='string'||!anonKey||anonKey!==anonKey.trim()||typeof serviceKey!=='string'||!serviceKey||serviceKey!==serviceKey.trim()||anonKey===serviceKey)throw Error('Event cover staging credentials missing or invalid');
 const origins=(get('EVENT_COVER_ALLOWED_ORIGINS')||'').split(',').map(x=>x.trim()).filter(Boolean);
 if(!origins.length||origins.some(x=>{try{return !x.startsWith('https://')||new URL(x).origin!==x}catch{return true}}))throw Error('Explicit HTTPS event cover staging origins required');
 return {baseUrl,anonKey,serviceKey,origins};
}

// An injected transport or a delivered response stream may ignore abort.
// Keep at most one listener per active operation, settle promptly on abort,
// and discard late response bodies without awaiting remote cancellation.
export function waitForCoverOperation(signal, start, discardLate=()=>{}) {
 return new Promise((resolve,reject)=>{
  if(signal.aborted){reject(Error('Cover request interrupted'));return;}
  let settled=false;
  const finish=(callback,value)=>{
   if(settled)return false;
   settled=true;
   signal.removeEventListener('abort',abort);
   callback(value);
   return true;
  };
  const abort=()=>finish(reject,Error('Cover request interrupted'));
  signal.addEventListener('abort',abort,{once:true});
  try{
   Promise.resolve(start()).then(value=>{
    if(!finish(resolve,value)){try{discardLate(value);}catch{}}
   },error=>{finish(reject,error);});
  }catch(error){finish(reject,error);}
 });
}
