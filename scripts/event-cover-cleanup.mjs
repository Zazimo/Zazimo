// Manual staging-only cleanup. Not a deployed job. Dry-run is the default.
import {pathToFileURL} from 'node:url';
const PATH=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/;
export function cleanupConfig(env=process.env,args=process.argv.slice(2)){
 if(args.some(x=>x!=='--apply')||args.length>1)throw Error('Unsupported cleanup option');
 const apply=args.includes('--apply'),ref=env.ZAZIMO_STAGING_PROJECT_REF||'',raw=env.ZAZIMO_STAGING_URL;
 if(!/^[a-z0-9]{20}$/.test(ref)||ref==='yurqbwylqbzuvpgdcyvv'||raw!=='https://'+ref+'.supabase.co')throw Error('Dedicated staging project required');
 if(env.ZAZIMO_ALLOW_STAGING_TESTS!=='true')throw Error('Staging access not enabled');
 if(apply&&env.ZAZIMO_ALLOW_EVENT_COVER_CLEANUP!=='true')throw Error('Explicit staging cleanup opt-in required');
 const key=env.ZAZIMO_STAGING_SERVICE_ROLE_KEY;
 // Only a legacy service JWT carrying the exact staging ref is accepted. Supabase
 // verifies its signature. Never log the token; new secret-key formats need review.
 let claims;
 try{
  if(typeof key!=='string'||key.split('.').length!==3)throw Error();
  claims=JSON.parse(Buffer.from(key.split('.')[1],'base64url').toString('utf8'));
 }catch{throw Error('Matching staging service-role JWT required');}
 if(claims?.role!=='service_role'||claims.ref!==ref)throw Error('Matching staging service-role JWT required');
 const limit=Number(env.ZAZIMO_EVENT_COVER_CLEANUP_LIMIT||50);
 if(!Number.isInteger(limit)||limit<1||limit>100)throw Error('Cleanup limit must be 1–100');
 return {url:raw,key,limit,apply};
}
export const CLEANUP_BUDGET_MS=120000;
export async function cleanup(config,{request=fetch,budgetMs=CLEANUP_BUDGET_MS,now=()=>performance.now()}={}){
 if(!Number.isInteger(budgetMs)||budgetMs<1||budgetMs>CLEANUP_BUDGET_MS)throw Error('Invalid cleanup budget');
 const budget=AbortSignal.timeout(budgetMs);
 const deadline=now()+budgetMs;
 const expired=()=>budget.aborted||now()>=deadline;
 const call=async(path,method,body)=>{
  if(expired())throw Error('Cleanup budget exceeded');
  const response=await request(config.url+path,{method,headers:{apikey:config.key,Authorization:'Bearer '+config.key,'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.any([budget,AbortSignal.timeout(15000)])});
  if(expired())throw Error('Cleanup budget exceeded');
  if(!response.ok)throw Error('Cleanup endpoint HTTP '+response.status);
  const value=await response.json();
  if(expired())throw Error('Cleanup budget exceeded');
  return value;
 };
 const rows=await call('/rest/v1/rpc/event_cover_orphan_candidates','POST',{p_limit:config.limit});
 if(!Array.isArray(rows)||rows.length>config.limit||rows.some(x=>typeof x?.object_path!=='string'||!PATH.test(x.object_path)))throw Error('Invalid candidate response');
 const paths=rows.map(x=>x.object_path);
 if(new Set(paths).size!==paths.length)throw Error('Duplicate candidate response');
 const result={dryRun:!config.apply,candidates:paths.length,claimed:0,skipped:0,deleteRequestsSucceeded:0,errors:0,deferred:0};
 if(!config.apply)return result;
 for(const [i,p] of paths.entries()){
  if(expired()){result.deferred=paths.length-i;break;}
  try{
   const claimed=await call('/rest/v1/rpc/claim_event_cover_orphan','POST',{p_path:p});
   if(claimed===false){result.skipped++;continue;}
   if(claimed!==true)throw Error('Invalid claim response');
   result.claimed++;
   // Never delete based solely on a snapshot. The durable retirement claim must
   // commit first. A failed/ambiguous deletion is eligible for a subsequent run.
   await call('/storage/v1/object/event-cover-photos','DELETE',{prefixes:[p]});
   result.deleteRequestsSucceeded++;
  }catch{result.errors++;if(expired()){result.deferred=paths.length-i;break;}}
 }
 return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  const result=await cleanup(cleanupConfig());
  console.log(JSON.stringify(result)); // counts only: no paths, URLs or credentials
  if(result.errors||result.deferred)process.exitCode=1;
 }catch{console.error('Cleanup aborted: invalid staging configuration or endpoint response.');process.exitCode=1;}
}
