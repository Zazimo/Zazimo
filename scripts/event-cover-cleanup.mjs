// Manual staging-only cleanup. Not a deployed job. Dry-run is the default.
import {pathToFileURL} from 'node:url';
import {waitForCoverOperation} from '../supabase/drafts/_shared/event-cover-staging.mjs';
const PATH=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/;
// Only validated, immutable configuration objects can reach the privileged worker.
// This also protects future imported callers from bypassing the CLI staging gate.
const validatedConfigs=new WeakSet();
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
 const config=Object.freeze({url:raw,key,limit,apply});
 validatedConfigs.add(config);
 return config;
}
export const CLEANUP_BUDGET_MS=120000;
export const CLEANUP_CALL_TIMEOUT_MS=15000;
export const MAX_CLEANUP_JSON_BYTES=128*1024;
export async function cleanup(config,{request=fetch,budgetMs=CLEANUP_BUDGET_MS,now=()=>performance.now(),wallNow=()=>Date.now()}={}){
 if(!validatedConfigs.has(config))throw Error('Validated staging cleanup configuration required');
 if(!Number.isInteger(budgetMs)||budgetMs<1||budgetMs>CLEANUP_BUDGET_MS)throw Error('Invalid cleanup budget');
 const budget=AbortSignal.timeout(budgetMs);
 const deadline=now()+budgetMs,wallDeadline=wallNow()+budgetMs;
 const expired=()=>budget.aborted||now()>=deadline||wallNow()>=wallDeadline;
 const call=async(path,method,body)=>{
  if(expired())throw Error('Cleanup budget exceeded');
  const callDeadline=Math.min(deadline,now()+CLEANUP_CALL_TIMEOUT_MS);
  const wallCallDeadline=Math.min(wallDeadline,wallNow()+CLEANUP_CALL_TIMEOUT_MS);
  const signal=AbortSignal.any([budget,AbortSignal.timeout(CLEANUP_CALL_TIMEOUT_MS)]);
  const ensureActive=()=>{if(expired()||signal.aborted||now()>=callDeadline||wallNow()>=wallCallDeadline)throw Error('Cleanup endpoint deadline exceeded');};
  // A transport may fail to settle even when its deadline signal aborts.
  const discard=response=>{void response.body?.cancel().catch(()=>{});};
  const response=await waitForCoverOperation(signal,()=>request(config.url+path,{method,headers:{apikey:config.key,Authorization:'Bearer '+config.key,'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal}),discard);
  // Cancel unused streams without waiting for the remote cleanup to finish.
  try{ensureActive();if(!response.ok)throw Error('Cleanup endpoint HTTP '+response.status);}
  catch(e){void response.body?.cancel().catch(()=>{});throw e;}
  if(!response.body)throw Error('Missing cleanup response body');
  const reader=response.body.getReader(),bytes=new Uint8Array(MAX_CLEANUP_JSON_BYTES);
  let used=0,complete=false;
  try{
   const declared=response.headers.get('content-length');
   if(declared!==null&&Number(declared)>bytes.length)throw Error('Cleanup response too large');
   while(true){
    ensureActive();
    const {done,value}=await waitForCoverOperation(signal,()=>reader.read());
    ensureActive();
    if(done){complete=true;break;}
    if(!(value instanceof Uint8Array)||value.byteLength>bytes.length-used)throw Error('Cleanup response too large');
    bytes.set(value,used);used+=value.byteLength;
   }
   const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,used)));
   ensureActive();
   return value;
  }finally{
   if(!complete)void reader.cancel().catch(()=>{});
   reader.releaseLock();
  }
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
