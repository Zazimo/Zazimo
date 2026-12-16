// Staging-only, manually invoked cleanup worker. Never expose the service key to clients.
import {pathToFileURL} from 'node:url';
const bucket='event-cover-photos';
const pathPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/;
export function cleanupConfig(env=process.env) {
 const ref=env.ZAZIMO_STAGING_PROJECT_REF;
 const url=env.ZAZIMO_STAGING_URL;
 if(!/^[a-z0-9]{20}$/.test(ref||'')||ref==='yurqbwylqbzuvpgdcyvv'||url!=='https://'+ref+'.supabase.co') throw new Error('Independent staging project required');
 const raw=env.ZAZIMO_COVER_CLEANUP_BATCH||'25';
 if(!/^[1-9][0-9]?$|^100$/.test(raw)) throw new Error('Batch must be 1–100');
 const batch=Number(raw);
 const key=env.ZAZIMO_STAGING_SERVICE_ROLE_KEY;
 if(typeof key!=='string'||!key||key!==key.trim()) throw new Error('Staging service role key required');
 // Restrict this draft to legacy service_role JWTs with a matching project ref.
 // Modern secret-key support requires separate verification.
 try {
  const segments=key.split('.');
  if(segments.length!==3) throw new Error();
  const claims=JSON.parse(Buffer.from(segments[1],'base64url').toString('utf8'));
  if(claims.role!=='service_role'||claims.ref!==ref) throw new Error();
 } catch {throw new Error('Matching staging service_role JWT required');}
 return {url,key,batch,apply:env.ZAZIMO_ALLOW_COVER_CLEANUP==='true'};
}
export async function runCleanup(env=process.env,request=fetch) {
 const {url,key,batch,apply}=cleanupConfig(env);
 // The claim RPC itself is a mutation. Dry run must not even call it.
 if(!apply) return {mode:'dry-run',claimed:0,deleteAccepted:0,batch};
 const call=async(path,method,payload)=>{
  let res;
  try {
   res=await request(url+path,{method,headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(15000),redirect:'error'});
  } catch {throw new Error('Cleanup request failed; retry safely');}
  if(!res.ok) throw new Error('Cleanup HTTP failure ('+res.status+'); retry safely');
  try{return await res.json();}catch{throw new Error('Unexpected cleanup response; retry safely');}
 };
 const claims=await call('/rest/v1/rpc/claim_event_cover_cleanup','POST',{batch_limit:batch});
 if(!Array.isArray(claims)||claims.length>batch||claims.some(x=>!x||typeof x.path!=='string'||!pathPattern.test(x.path))) throw new Error('Invalid cleanup claim; no deletion attempted');
 const paths=claims.map(x=>x.path);
 if(new Set(paths).size!==paths.length) throw new Error('Duplicate cleanup claim; no deletion attempted');
 if(!paths.length) return {mode:'apply',claimed:0,deleteAccepted:0,batch};
 // RPC returned only after transaction commit. The path remains terminal even
 // when the network fails. No direct storage.objects writes and no other bucket.
 const deleted=await call('/storage/v1/object/'+bucket,'DELETE',{prefixes:paths});
 if(!Array.isArray(deleted)) throw new Error('Unexpected deletion response; retry safely');
 // A successful HTTP response is not proof of physical deletion. Count only
 // requested entries acknowledged by Storage; do not log object paths.
 const requested=new Set(paths), acknowledged=new Set();
 for(const row of deleted) {
  if(!row||typeof row.name!=='string'||!requested.has(row.name)) throw new Error('Unexpected deletion acknowledgement; inspect staging safely');
  acknowledged.add(row.name);
 }
 return {mode:'apply',claimed:paths.length,deleteAccepted:acknowledged.size,batch};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{console.log(JSON.stringify(await runCleanup()));}
 catch(error){console.error(error instanceof Error?error.message:'Cleanup failed');process.exitCode=1;}
}
