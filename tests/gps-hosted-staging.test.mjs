// Manual hosted Supabase acceptance: use ONLY existing, dedicated GPS QA accounts.
// No signup, administrator key, coordinate history, or production endpoint.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stagingConfig} from './integration/staging-config.mjs';

const durations=[15,60,240,480,720,1440];
const labels=['FREE','PREMIUM','OBSERVER'];
// Expected canonical grid, independent of hosted response. Not a GPS uncertainty.
function grid(lat,lon){
 const bands=20038,band=Math.min(bands-1,Math.floor((lat+90)*bands/180));
 const center=-90+(band+0.5)*180/bands;
 const cells=Math.max(1,Math.round(40075*Math.cos(center*Math.PI/180)));
 const cell=Math.abs(lat)===90?0:Math.min(cells-1,Math.floor(((lon===180?-180:lon)+180)*cells/360));
 return [center,-180+(cell+0.5)*360/cells,1000];
}
function assertApprox(row,lat,lon,revision=0){
 assert.equal(row.precision_mode,'approximate','Approximate mode required');
 assert.equal(row.precision_revision,revision,'Approximate consent epoch');
 const expected=grid(lat,lon);
 assert(Number.isFinite(row.latitude)&&Number.isFinite(row.longitude)&&Math.abs(row.latitude-expected[0])<1e-8&&Math.abs(row.longitude-expected[1])<1e-8&&row.accuracy_m===1000,'Approximate location must use canonical grid');
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const blockStamp=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)&&Number.isFinite(Date.parse(value));
const blockFilter=(s,target)=>'/rest/v1/user_blocks?blocker_id=eq.'+encodeURIComponent(s.id)+'&blocked_id=eq.'+encodeURIComponent(target.id);
const sameBlock=(row,s,target)=>row?.blocker_id===s.id&&row?.blocked_id===target.id;

// An exclusive fixture is necessary but does not prove that a concurrent block
// belongs to this invocation. Only remove the exact server-confirmed row.
export async function createOwnedGpsBlock(call,s,target){
 assert(uuid.test(s?.id||'')&&uuid.test(target?.id||'')&&s.id!==target.id&&typeof s.token==='string'&&s.token,'Distinct authenticated fixtures required');
 const before=await call(blockFilter(s,target),s.token,undefined,'GET');
 assert.equal(before.status,200,'Block preflight');
 assert.deepEqual(before.data,[],'Pre-existing block: no writes permitted');
 try{
  const result=await call('/rest/v1/user_blocks',s.token,{blocker_id:s.id,blocked_id:target.id},'POST',{Prefer:'return=representation'});
  assert.equal(result.status,201,'Block creation');
  assert(Array.isArray(result.data)&&result.data.length===1&&sameBlock(result.data[0],s,target)&&blockStamp(result.data[0].created_at));
  return result.data[0].created_at;
 }catch{
  throw Error('GPS block insertion unconfirmed; cleanup withheld, reconcile staging fixture before retry');
 }
}
export async function removeOwnedGpsBlock(call,s,target,stamp){
 assert(blockStamp(stamp),'Confirmed block timestamp required');
 const filter=blockFilter(s,target);
 // Do not truncate PostgreSQL microseconds through Date.toISOString().
 const result=await call(filter+'&created_at=eq.'+encodeURIComponent(stamp),s.token,undefined,'DELETE',{Prefer:'return=representation'});
 assert.equal(result.status,200,'Owned block deletion');
 assert(Array.isArray(result.data)&&result.data.length===1&&sameBlock(result.data[0],s,target)&&result.data[0].created_at===stamp,'Owned block cleanup not confirmed; no broader deletion attempted');
 const after=await call(filter,s.token,undefined,'GET');
 assert.equal(after.status,200,'Verify unblock');
 assert.deepEqual(after.data,[],'Another block is present; left untouched');
}

// Restrict this acceptance runner to client keys, never elevated credentials.
// Legacy JWT claims are a fail-closed format/ref check, not signature verification.
export function assertPublicGpsKey(key,projectRef){
 if(typeof key!=='string'||key!==key.trim())throw Error('Staging public API key required');
 if(/^sb_publishable_[A-Za-z0-9_-]{20,}$/.test(key))return;
 const segments=key.split('.');
 if(segments.length!==3||!segments.every(s=>/^[A-Za-z0-9_-]+$/.test(s)))throw Error('Staging public API key required');
 let claims;
 try{claims=JSON.parse(Buffer.from(segments[1],'base64url').toString('utf8'));}catch{throw Error('Staging public API key required');}
 if(claims?.role!=='anon'||claims?.ref!==projectRef)throw Error('Staging anon key for this project required');
}

// Hosted execution must use the exact, immutable config returned by the
// opt-in parser. A direct import must not bypass the production/key guards.
const approvedHostedConfigs=new WeakSet();
export function gpsConfig(env){
 const {url,key}=stagingConfig(env);
 assertPublicGpsKey(key,env.ZAZIMO_STAGING_PROJECT_REF);
 assert.equal(env.ZAZIMO_GPS_FIXTURES_EXCLUSIVE,'true','Dedicated exclusive GPS fixtures required');
 const fixtures=labels.map(label=>{
  const prefix='ZAZIMO_GPS_'+label+'_';
  const email=env[prefix+'EMAIL'],password=env[prefix+'PASSWORD'],id=env[prefix+'ID'];
  assert(email&&password&&uuid.test(id||''),'Missing pre-provisioned GPS fixture');
  return {email,password,id:id.toLowerCase()};
 });
 assert.equal(new Set(fixtures.map(x=>x.id)).size,3);
 assert.equal(new Set(fixtures.map(x=>x.email.toLowerCase())).size,3);
 const config=Object.freeze({url,key,fixtures:Object.freeze(fixtures.map(f=>Object.freeze(f)))});
 approvedHostedConfigs.add(config);
 return config;
}
export async function runGps(config,transport=fetch,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms)),now=Date.now,prepareLocalExpiry=null){
 return exerciseFixtures(config,transport,wait,null,now,prepareLocalExpiry);
}

// A separate, explicitly enabled run. The browser receives a read capability for
// one synthetic grant. Account identifiers, credentials and writes stay in Node.
export async function runGpsMap(env,visit,transport=fetch,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))){
 assert(env.ZAZIMO_RUN_HOSTED_GPS==='false'&&env.ZAZIMO_RUN_HOSTED_GPS_MAP==='true','Run the hosted receiver test separately');
 assert.equal(typeof visit,'function');
 return exerciseFixtures(gpsConfig(env),transport,wait,visit,Date.now,null);
}
async function exerciseFixtures(config,transport,wait,visit,now,prepareLocalExpiry){
 // Only the disposable loopback stack may age an exclusive fixture. Hosted
 // acceptance always waits for the full natural lifetime without a DB hook.
 if(prepareLocalExpiry!==null){
  assert.equal(config.url,'http://127.0.0.1:54321','Expiry preparation is local-only');
  assert.equal(typeof prepareLocalExpiry,'function');
 }
 if(config.url==='http://127.0.0.1:54321'){
  assert.equal(typeof prepareLocalExpiry,'function','Disposable local runner requires the explicit local expiry adapter');
 }else{
  assert(approvedHostedConfigs.has(config),'Hosted GPS requires the validated, opted-in staging configuration');
 }
 const {url,key,fixtures}=config;
 const sessions=[],created=[],attempted=new Map();
 const call=async(path,token,body,method='POST',extraHeaders={})=>{
  const response=await transport(url+path,{method,headers:{apikey:key,Accept:'application/json','Content-Type':'application/json',...extraHeaders,...(token?{Authorization:'Bearer '+token}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal:AbortSignal.timeout(10000)});
  const raw=await response.text();
  let data=null;
  try{if(raw)data=JSON.parse(raw);}catch{throw Error('Non-JSON response from staging');}
  return {status:response.status,data};
 };
 const rpc=(s,name,body={},query='')=>call('/rest/v1/rpc/'+name+query,s?.token,body);
 const success=async(p,label)=>{const r=await p;assert.equal(r.status,200,label);return r.data;};
 const recovery=async s=>{
  const rows=await success(rpc(s,'my_active_live_locations',{},'?order=share_id.asc&limit=2'),'Recovery');
  // A malformed success response (for example "" or {length:0}) is not
  // evidence that a fixture is empty. Fail closed before any start or stop.
  assert(Array.isArray(rows)&&rows.length<=2,'Unexpected recovery shape');
  return rows;
 };
 // Recovery is the restart path for senders, not a coordinate or consent API.
 const assertRecovery=async(s,id,target,row)=>{
  assert.deepEqual(await recovery(s),[{share_id:id,recipient_id:target.id,
   expires_at:row.expires_at,updated_at:row.updated_at}],
   'Sender recovery must return only the current grant metadata');
 };
 const read=(s,id)=>success(rpc(s,'read_live_location_v2',{share:id}),'Read');
 const readLegacy=(s,id)=>success(rpc(s,'read_live_location',{share:id}),'Legacy read');
 const checkLegacy=async(s,id,row)=>{
  const {latitude,longitude,accuracy_m,updated_at,expires_at}=row;
  assert.deepEqual(await readLegacy(s,id),[{latitude,longitude,accuracy_m,updated_at,expires_at}],'Legacy read must match the authorized v2 fix');
 };
 const precision=(s,id,precise,expected_revision)=>success(rpc(s,'set_live_location_precision',{share:id,precise,expected_revision}),'Precision consent');
 const fixV2=(s,id,lat,lon,expected_revision,accuracy=3)=>success(rpc(s,'update_live_location_v2',{share:id,lat,lon,accuracy,expected_revision}),'Versioned fix');
 // Current clients send a cell center and grid label, even on the first fix.
 // Use a different cell from the preceding legacy write to detect a silent no-op.
 const checkGridWrite=async(sender,recipient,id,revision,lat,lon)=>{
  const [centerLat,centerLon,accuracy]=grid(lat,lon);
  assert.equal(await fixV2(sender,id,centerLat,centerLon,revision,accuracy),true,'Versioned grid write must succeed');
  for(const s of [sender,recipient]){
   const rows=await read(s,id);
   assert.equal(rows.length,1);
   assertApprox(rows[0],lat,lon,revision);
   await checkLegacy(s,id,rows[0]);
  }
 };
 const stop=(s,id)=>success(rpc(s,'stop_live_location',{share:id}),'Stop');
 const fix=(s,id,lat=0,lon=0)=>success(rpc(s,'update_live_location',{share:id,lat,lon,accuracy:3}),'Update');
 const rememberAttempt=(s,target)=>{attempted.set(s.id,{s,target});};
 const start=async(s,target,duration)=>{
  const before=now();
  rememberAttempt(s,target);
  const id=await success(rpc(s,'start_live_location',{target:target.id,duration_minutes:duration}),'Start');
  assert.equal(typeof id,'string');assert(uuid.test(id),'Expected scalar share UUID');
  const rows=await recovery(s);
  assert.equal(rows.length,1,'Expected one exclusive active grant');
  const row=rows[0];
  assert.equal(row.share_id,id);assert.equal(row.recipient_id,target.id);
  // A scalar receipt alone is not ownership evidence. Retain the ID only
  // after independently confirming the exact sender recovery row and peer.
  created.push({s,id});
  assert.deepEqual(Object.keys(row).sort(),['expires_at','recipient_id','share_id','updated_at']);
  const expires=Date.parse(row.expires_at);
  assert(expires>=before+duration*60000-10000&&expires<=now()+duration*60000+10000,'Incorrect duration');
  return id;
 };
 const reject=async(s,target,duration,message)=>{
  const before=await recovery(s);
  rememberAttempt(s,target);
  const r=await rpc(s,'start_live_location',{target:target.id,duration_minutes:duration});
  // An unexpectedly successful rejection may return an unrelated UUID.
  // Leave cleanup to the exclusive-pair recovery check, not that receipt.
  assert.equal(r.status,400,'Expected server-side rejection');
  assert.equal(r.data?.message,message,'Expected specific server rejection');
  assert.deepEqual(await recovery(s),before,'Rejected start must not change active grants');
 };
 const failures=[];
 let original,ownedBlock=null;
 const blocks=async(s,target)=>success(call(blockFilter(s,target),s.token,undefined,'GET'),'Block lookup');
 try{
  for(const f of fixtures){
   const login=await success(call('/auth/v1/token?grant_type=password',null,{email:f.email,password:f.password}),'Fixture login');
   assert(typeof login?.access_token==='string'&&login.access_token.length>0,'Missing token');
   const session={id:login.user?.id,token:login.access_token};sessions.push(session);
   assert.equal(session.id,f.id,'Wrong authenticated fixture identity');
   // Confirm the actual bearer identity through Auth before any REST mutation.
   const user=await success(call('/auth/v1/user',session.token,undefined,'GET'),'Fixture token identity lookup');
   assert(user?.id===f.id,'Wrong fixture bearer token identity');
  }
  const [a,b,c]=sessions;
  for(const s of sessions)assert.equal((await recovery(s)).length,0,'Fixture has a pre-existing active share; no writes permitted');
  // Observer denials must test participant authorization, not a pre-existing
  // block. Check all six directed pairs before any fixture mutation.
  for(const s of sessions)for(const target of sessions)if(s.id!==target.id){
   assert.deepEqual(await blocks(s,target),[],'Pre-existing fixture block: no writes permitted');
  }
  for(const [s,premium] of [[a,false],[b,true]]){
   const quotas=await success(rpc(s,'my_daily_quotas'),'Entitlement lookup');
   assert.equal(quotas.premium,premium,'Incorrect fixture entitlement');
  }
  for(const s of [null,a]){
   const r=await call('/rest/v1/live_location_shares?select=id&limit=1',s?.token,undefined,'GET');
   assert([401,403,404].includes(r.status),'Direct GPS table access allowed');
  }
  if(visit)await checkMap(a,b,c);
  else await checkApi(a,b,c);
 }catch(e){original=e;}
 finally{
  // Stop only IDs returned and independently matched to this invocation's
  // sender recovery and intended peer, never unverified receipt IDs.
  for(const {s,id} of created){
   try{
    await stop(s,id);
    assert.deepEqual(await read(s,id),[],'Grant remains accessible after cleanup');
   }catch{failures.push('GPS cleanup failed');}
  }
  if(ownedBlock!==null){
   try{
    const stamp=ownedBlock;ownedBlock=null;
    await removeOwnedGpsBlock(call,sessions[1],sessions[0],stamp);
    // Even if the draft trigger is missing, verify cleanup again after unblock.
    for(const {s,id} of created){await stop(s,id);assert.deepEqual(await read(s,id),[]);}
   }catch{failures.push('Fixture block cleanup or post-unblock verification failed');}
  }
  // A start may have committed even if the response was lost or malformed.
  // Only inspect senders for which a start was attempted after the empty-fixture
  // preflight; never touch a grant to an unexpected recipient. The exclusive
  // fixtures are a required safety assumption, not shared user accounts.
  for(const {s,target} of attempted.values()){
   try{
    for(let i=0;i<20;i++){
     const rows=await recovery(s);
     assert(Array.isArray(rows)&&rows.length<=2,'Unexpected recovery shape');
     if(!rows.length)break;
     // Validate the entire page before touching any grant. A second row may
     // expose a duplicate creation, or a fixture that is not actually exclusive.
     assert.equal(new Set(rows.map(row=>row.share_id)).size,rows.length,'Duplicate recovery ID');
     assert(rows.every(row=>uuid.test(row.share_id||'')&&row.recipient_id===target.id),'Unexpected fixture grant; not stopped');
     for(const row of rows){
      assert.equal(await stop(s,row.share_id),true,'Recovered grant stop failed');
      assert.deepEqual(await read(s,row.share_id),[],'Recovered grant still readable');
     }
    }
    assert.deepEqual(await recovery(s),[],'Fixture still has an active grant');
   }catch{failures.push('Ambiguous start cleanup failed; inspect exclusive fixture');}
  }
  for(const s of sessions){
   try{const r=await call('/auth/v1/logout?scope=local',s.token,{});assert([200,204].includes(r.status));}
   catch{failures.push('Fixture logout failed');}
  }
 }
 if(original||failures.length)throw new AggregateError([...(original?[original]:[]),...failures.map(x=>Error(x))],'Hosted GPS acceptance failed');

 async function checkMap(a,b,c){
  // A new sample must move both the map and its link. Derive the expected
  // cell from the synthetic input, independent of the client and API result.
  const first=[12.345,67.89],fresh=[12.365,67.91];
  const id=await start(a,b,15);
  assert.equal(await precision(a,id,true,0),true);
  assert.equal(await fixV2(a,id,...first,1),true);
  assert.deepEqual(await read(c,id),[]);
  let phase='precise';
  await visit({
   expected:{first,fresh,cell:grid(...fresh).slice(0,2)},
   read:()=>read(b,id),
   async age(){
    assert.equal(phase,'precise');
    const [before]=await read(b,id);
    await wait(125000);
    const [row]=await read(b,id);
    assert.deepEqual([row.latitude,row.longitude,row.accuracy_m,row.updated_at],[null,null,null,before.updated_at]);
    phase='stale';
   },
   async renewFix(){
    assert.equal(phase,'stale');
    assert.equal(await fixV2(a,id,...fresh,1),true);
    phase='refreshed';
   },
   async downgrade(){
    assert.equal(phase,'refreshed');
    assert.equal(await precision(a,id,false,1),true);
    assert.equal(await fixV2(a,id,...fresh,1),false,'Delayed precise write after downgrade');
    const [row]=await read(b,id);
    assert.deepEqual([row.precision_mode,row.precision_revision,row.latitude,row.longitude,row.accuracy_m,row.updated_at],
     ['approximate',2,null,null,null,null]);
    await checkLegacy(b,id,row);
    phase='empty';
   },
   async update(){
    assert.equal(phase,'empty');
    await checkGridWrite(a,b,id,2,...fresh);
    assert.deepEqual(await read(c,id),[]);
    phase='grid';
   },
   async end(){
    assert.equal(phase,'grid');
    assert.equal(await stop(a,id),true);
    assert.deepEqual(await read(b,id),[]);
    assert.deepEqual(await recovery(a),[]);
    phase='stopped';
   }
  });
  assert.equal(phase,'stopped','Incomplete receiver scenario');
 }
 async function checkApi(a,b,c){
  await reject(a,a,15,'Invalid participants');
  await reject(a,{id:null},15,'Invalid participants');
  for(const duration of durations.slice(1))await reject(a,b,duration,'Premium required');
  for(const duration of [null,-1,0,16,1441])await reject(b,a,duration,'Invalid duration');
  for(const duration of durations){
   const id=await start(b,a,duration);
   assert.equal(await stop(b,id),true);
   assert.deepEqual(await read(a,id),[]);
   assert.deepEqual(await readLegacy(a,id),[],'Stopped grant must not be readable on legacy API');
  }
  const id=await start(a,b,15);
  const unreadFix=await read(b,id);
  assert.equal(unreadFix.length,1,'New grant metadata must be visible to recipient');
  assert.equal(unreadFix[0].precision_mode,'approximate');assert.equal(unreadFix[0].precision_revision,0);
  assert.deepEqual([unreadFix[0].latitude,unreadFix[0].longitude,unreadFix[0].accuracy_m,unreadFix[0].updated_at],[null,null,null,null],'No coordinates or fix timestamp before first fix');
  await assertRecovery(a,id,b,unreadFix[0]);
  for(const [lat,lon,accuracy] of [[91,0,3],[-91,0,3],[0,181,3],[0,-181,3],[0,0,-1],[0,0,100001],[null,0,3]]){
   const invalid=await rpc(a,'update_live_location',{share:id,lat,lon,accuracy});
   assert.equal(invalid.status,400,'Invalid coordinate rejected');
   assert.equal(invalid.data?.message,'Invalid location');
  }
  assert.deepEqual(await read(b,id),unreadFix,'Rejected fixes cannot change the grant');
  assert.equal(await fix(a,id),true);
  for(const s of [a,b]){
   const rows=await read(s,id);
   assert.equal(rows.length,1);assertApprox(rows[0],0,0);
  }
  assert.deepEqual(await read(c,id),[]);
  assert.deepEqual(await readLegacy(c,id),[],'Observer cannot read an active grant on legacy API');
  // Probe the actual fixture row, not just an empty table query. Even the
  // sender must use the RPCs. The duplicate ID makes the INSERT probe bounded
  // to a grant created by this run; no unrelated row is targeted.
  const rowPath='/rest/v1/live_location_shares?id=eq.'+id;
  for(const s of [null,a,b,c]){
   for(const [method,path,body] of [
    ['GET',rowPath+'&select=id',undefined],
    ['PATCH',rowPath,{latitude:5,longitude:6}],
    ['DELETE',rowPath,undefined],
    ['POST','/rest/v1/live_location_shares',{id,sender_id:a.id,recipient_id:b.id,expires_at:unreadFix[0].expires_at}]
   ]){
    const direct=await call(path,s?.token,body,method);
    assert([401,403,404].includes(direct.status),'Direct GPS table '+method+' allowed or not denied by ACL');
   }
  }
  assertApprox((await read(b,id))[0],0,0);
  for(const [name,body] of [
   ['start_live_location',{target:b.id,duration_minutes:15}],
   ['read_live_location',{share:id}],
   ['read_live_location_v2',{share:id}],
   ['set_live_location_precision',{share:id,precise:true,expected_revision:0}],
   ['update_live_location_v2',{share:id,lat:3,lon:4,accuracy:3,expected_revision:0}],
   ['my_active_live_locations',{}],
   ['update_live_location',{share:id,lat:3,lon:4,accuracy:3}],
   ['stop_live_location',{share:id}]
  ]){
   const anonymous=await rpc(null,name,body);
   assert([401,403,404].includes(anonymous.status),'Anonymous GPS RPC allowed: '+name);
  }
  assertApprox((await read(b,id))[0],0,0);
  for(const s of [b,c]){
   assert.equal(await fix(s,id,1,1),false);
   assert.equal(await precision(s,id,true,0),false,'Recipient or observer cannot change precision');
   assert.equal(await fixV2(s,id,1,1,0),false,'Recipient or observer cannot write versioned fix');
   assert.equal(await stop(s,id),false);
   assert.deepEqual(await recovery(s),[]);
  }
  assert.equal((await recovery(a))[0].share_id,id);
  await checkGridWrite(a,b,id,0,48.137154,11.576124);
  assert.equal(await precision(a,id,true,0),true);
  const optedIn=(await read(b,id))[0];
  assert.deepEqual([optedIn.precision_mode,optedIn.precision_revision,optedIn.latitude,optedIn.longitude,optedIn.accuracy_m],['precise',1,null,null,null],'Opt-in clears earlier fix');
  assert.equal(await fix(a,id,12.345,67.89),false,'Legacy writer cannot send precise fixes');
  assert.equal(await fixV2(a,id,12.345,67.89,0),false,'Stale consent epoch cannot write');
  assert.equal(await fixV2(a,id,12.345,67.89,1),true);
  // Exercise an actual fresh precise fix. An empty or stale grant can hide
  // authorization errors that affect only the latest precise sample.
  assert.deepEqual(await read(c,id),[],'Observer cannot read a fresh precise fix on v2');
  assert.deepEqual(await readLegacy(c,id),[],'Observer cannot read a fresh precise fix on legacy API');
  for(const s of [b,c]){
   assert.equal(await fixV2(s,id,1,2,1),false,'Only the sender can replace a fresh precise fix');
   assert.equal(await precision(s,id,false,1),false,'Only the sender can change active precise consent');
   assert.equal(await stop(s,id),false,'Only the sender can stop a precise grant');
  }
  for(const s of [a,b]){
   const exact=(await read(s,id))[0];
   assert.deepEqual([exact.precision_mode,exact.precision_revision,exact.latitude,exact.longitude,exact.accuracy_m],['precise',1,12.345,67.89,3]);
   await checkLegacy(s,id,exact);
  }
  // Reopening the sender's app while a precise fix is live must recover
  // only routing metadata, never the exact position or consent epoch.
  await assertRecovery(a,id,b,(await read(a,id))[0]);
  for(const s of [b,c])assert.deepEqual(await recovery(s),[],'Recipient or observer cannot recover a fresh precise grant');
  // A missing, negative or future consent revision must not mutate a fresh
  // precise fix; null consent is not permission to change precision.
  const beforeInvalidConsent=await read(b,id);
  // The versioned precise write must independently reject out-of-range and
  // missing coordinates, including when a fresh exact fix already exists.
  for(const [lat,lon,accuracy] of [[91,0,3],[-91,0,3],[0,181,3],[0,-181,3],[0,0,-1],[0,0,100001],[null,0,3],[0,null,3]]){
   const invalid=await rpc(a,'update_live_location_v2',{share:id,lat,lon,accuracy,expected_revision:1});
   assert.equal(invalid.status,400,'Invalid precise coordinate must be rejected');
   assert.equal(invalid.data?.message,'Invalid location');
   for(const participant of [a,b]){
    assert.deepEqual(await read(participant,id),beforeInvalidConsent,'Rejected precise coordinate must leave the fix unchanged');
    await checkLegacy(participant,id,beforeInvalidConsent[0]);
   }
  }
  for(const invalidRevision of [null,-1,2]){
   assert.equal(await precision(a,id,false,invalidRevision),false,'Invalid consent revision must be rejected');
   assert.equal(await fixV2(a,id,1,2,invalidRevision),false,'Invalid fix revision must be rejected');
  }
  assert.equal(await precision(a,id,null,1),false,'Null consent must be rejected');
  for(const participant of [a,b]){
   assert.deepEqual(await read(participant,id),beforeInvalidConsent,'Invalid consent or fix must leave precise state unchanged');
   await checkLegacy(participant,id,beforeInvalidConsent[0]);
  }
  assert.equal(await precision(a,id,false,1),true);
  const downgraded=(await read(b,id))[0];
  assert.deepEqual([downgraded.precision_mode,downgraded.precision_revision,downgraded.latitude,downgraded.longitude,downgraded.accuracy_m],['approximate',2,null,null,null],'Downgrade must erase the precise fix');
  assert.equal(downgraded.updated_at,null,'Downgrade must clear the fix timestamp');
  await assertRecovery(a,id,b,downgraded);
  await checkLegacy(b,id,downgraded);
  assert.equal(await precision(a,id,true,0),false,'Delayed opt-in cannot undo downgrade');
  assert.equal(await fixV2(a,id,12.345,67.89,1),false,'Delayed precise sample cannot repopulate downgrade');
  assert.equal(await fix(a,id,12.345,67.89),true);
  assertApprox((await read(b,id))[0],12.345,67.89,2);
  await checkGridWrite(a,b,id,2,-33.925,18.424);
  // Wait past the 120-second server freshness window, not the 15-minute grant.
  // Both the disposable and hosted Supabase runs use real time here.
  const lastFix=(await read(b,id))[0];
  // Use the same freshness wait for a precise grant in the other direction.
  // This detects exact-coordinate leakage without lengthening the hosted run.
  const preciseStale=await start(b,a,15);
  assert.equal(await precision(b,preciseStale,true,0),true);
  assert.equal(await fixV2(b,preciseStale,-33.925,18.424,1),true);
  const [lastPrecise]=await read(a,preciseStale);
  assert.deepEqual([lastPrecise.precision_mode,lastPrecise.precision_revision,lastPrecise.latitude,lastPrecise.longitude,lastPrecise.accuracy_m],['precise',1,-33.925,18.424,3]);
  await checkLegacy(a,preciseStale,lastPrecise);
  // A bidirectional conversation still has distinct sender-only recovery.
  await assertRecovery(a,id,b,lastFix);
  await assertRecovery(b,preciseStale,a,lastPrecise);
  assert.deepEqual(await recovery(c),[]);
  await wait(125000);
  for(const s of [a,b]){
   const stale=await read(s,id);
   assert.equal(stale.length,1,'Stale fix does not revoke the active grant');
   assert.deepEqual([stale[0].latitude,stale[0].longitude,stale[0].accuracy_m],[null,null,null],'Stale coordinates must be hidden by server');
   assert.equal(stale[0].updated_at,lastFix.updated_at);
   assert.equal(stale[0].expires_at,lastFix.expires_at);
   await checkLegacy(s,id,stale[0]);
  }
  for(const s of [a,b]){
   const stale=await read(s,preciseStale);
   assert.equal(stale.length,1,'Stale precise grant remains active');
   assert.deepEqual([stale[0].latitude,stale[0].longitude,stale[0].accuracy_m],[null,null,null],'Stale precise coordinates must be hidden');
   assert.deepEqual([stale[0].precision_mode,stale[0].precision_revision,stale[0].updated_at,stale[0].expires_at],['precise',1,lastPrecise.updated_at,lastPrecise.expires_at]);
   await checkLegacy(s,preciseStale,stale[0]);
  }
  await assertRecovery(a,id,b,lastFix);
  await assertRecovery(b,preciseStale,a,lastPrecise);
  assert.deepEqual(await recovery(c),[]);
  assert.deepEqual(await read(c,preciseStale),[]);
  assert.deepEqual(await readLegacy(c,preciseStale),[]);
  assert.equal(await fixV2(b,preciseStale,12.345,67.89,0),false,'Stale revision cannot refresh a precise fix');
  assert.equal(await fixV2(b,preciseStale,12.345,67.89,1),true);
  const [freshPrecise]=await read(a,preciseStale);
  assert.deepEqual([freshPrecise.precision_mode,freshPrecise.precision_revision,freshPrecise.latitude,freshPrecise.longitude,freshPrecise.expires_at],['precise',1,12.345,67.89,lastPrecise.expires_at]);
  assert(Date.parse(freshPrecise.updated_at)>Date.parse(lastPrecise.updated_at),'Precise refresh has a newer server timestamp');
  await checkLegacy(a,preciseStale,freshPrecise);
  assert.equal(await stop(b,preciseStale),true);
  assert.deepEqual(await read(a,preciseStale),[],'Stopped precise grant must not be readable');
  assert.deepEqual(await readLegacy(a,preciseStale),[],'Stopped precise grant must not be readable on legacy API');
  assert.equal(await fix(a,id,1,2),true);
  const refreshed=await read(b,id);
  assert.equal(refreshed.length,1);
  assertApprox(refreshed[0],1,2,2);
  assert(Date.parse(refreshed[0].updated_at)>Date.parse(lastFix.updated_at),'Fresh fix has a newer server timestamp');
  assert.equal(refreshed[0].expires_at,lastFix.expires_at);
  assert.equal(await stop(a,id),true);
  assert.deepEqual(await read(b,id),[]);
  assert.deepEqual(await recovery(a),[]);
  assert.equal(await fix(a,id),false);
  assert.equal(await precision(a,id,true,2),false,'Stopped share cannot opt in');
  const forward=await start(a,b,15),reverse=await start(b,a,15);
  assert.equal(await precision(a,forward,true,0),true);
  assert.equal(await fixV2(a,forward,12.345,67.89,1),true);
  const [visible]=await read(b,forward);
  assert.deepEqual([visible.precision_mode,visible.precision_revision,visible.latitude,visible.longitude],['precise',1,12.345,67.89]);
  await checkLegacy(b,forward,visible);
  // Both directions hold a real precise fix before blocking. Otherwise a
  // reverse-direction legacy leak can go unnoticed despite a passing v2 check.
  assert.equal(await precision(b,reverse,true,0),true);
  assert.equal(await fixV2(b,reverse,-33.925,18.424,1),true);
  const [reverseVisible]=await read(a,reverse);
  assert.deepEqual([reverseVisible.precision_mode,reverseVisible.precision_revision,reverseVisible.latitude,reverseVisible.longitude],['precise',1,-33.925,18.424]);
  await checkLegacy(a,reverse,reverseVisible);
  const checkRevocation=async()=>{
   for(const s of [a,b,c]){
    assert.deepEqual(await read(s,forward),[],'Revoked precise grant must remain hidden');
    assert.deepEqual(await readLegacy(s,forward),[],'Revoked precise grant must remain hidden on legacy reads');
    assert.deepEqual(await read(s,reverse),[],'Revoked reverse grant must remain hidden');
    assert.deepEqual(await readLegacy(s,reverse),[],'Revoked reverse grant must remain hidden on legacy reads');
    assert.deepEqual(await recovery(s),[]);
   }
   assert.equal(await fixV2(a,forward,12.345,67.89,1),false,'Revoked grant cannot accept a delayed precise fix');
   assert.equal(await precision(a,forward,true,1),false,'Revoked grant cannot renew consent');
   assert.equal(await fixV2(b,reverse,-33.925,18.424,1),false,'Revoked reverse grant cannot accept a delayed precise fix');
   assert.equal(await precision(b,reverse,true,1),false,'Revoked reverse grant cannot renew consent');
  };
  ownedBlock=await createOwnedGpsBlock(call,b,a);
  await checkRevocation();
  await reject(a,b,15,'Sharing unavailable');await reject(b,a,15,'Sharing unavailable');
  // Consume the cleanup token before attempting deletion: a lost DELETE
  // response must not trigger a second mutation or broader cleanup.
  const stamp=ownedBlock;ownedBlock=null;
  await removeOwnedGpsBlock(call,b,a,stamp);
  await checkRevocation();
  assert.equal(await fix(a,forward),false);assert.equal(await fix(b,reverse),false);
  const renewed=await start(a,b,15);
  assert.notEqual(renewed,forward,'Unblocking requires a new grant');
  const [fresh]=await read(b,renewed);
  assert.deepEqual([fresh.precision_mode,fresh.precision_revision,fresh.latitude,fresh.longitude,fresh.accuracy_m],['approximate',0,null,null,null],'Fresh grant after unblock must reset consent');
  await checkGridWrite(a,b,renewed,0,12.345,67.89);
  assert.deepEqual(await read(b,forward),[]);
  assert.deepEqual(await readLegacy(b,forward),[]);
  // Stop a grant containing a real precise fix, not just an empty or
  // approximate grant. Both reader APIs and both writer APIs must fail
  // closed even if cron has not deleted the stopped row yet.
  assert.equal(await precision(a,renewed,true,0),true);
  assert.equal(await fixV2(a,renewed,12.345,67.89,1),true);
  const [beforeStop]=await read(b,renewed);
  assert.deepEqual([beforeStop.precision_mode,beforeStop.precision_revision,beforeStop.latitude,beforeStop.longitude],['precise',1,12.345,67.89]);
  await checkLegacy(b,renewed,beforeStop);
  assert.equal(await stop(a,renewed),true);
  for(const s of [a,b,c]){
   assert.deepEqual(await read(s,renewed),[],'Stopped precise grant must not be readable');
   assert.deepEqual(await readLegacy(s,renewed),[],'Stopped precise grant must not be readable on legacy API');
  }
  assert.deepEqual(await recovery(a),[],'Stopped precise grant must not be recoverable');
  assert.equal(await fix(a,renewed),false,'Stopped precise grant must reject legacy writes');
  assert.equal(await fixV2(a,renewed,12.345,67.89,1),false,'Stopped precise grant must reject delayed versioned writes');
  assert.equal(await precision(a,renewed,true,1),false,'Stopped precise grant must reject renewed consent');
  // Natural expiry is a separate hosted acceptance case, not a forced DB
  // timestamp update. Keep the fixture exclusive and the wait bounded.
  const expiring=await start(a,b,15);
  // The actual 15-minute server duration was verified by start() above.
  // Local CI may age this exact row before the first fix, not after it.
  if(prepareLocalExpiry)await prepareLocalExpiry(expiring,a.id,b.id);
  assert.equal(await precision(a,expiring,true,0),true);
  assert.equal(await fixV2(a,expiring,12.345,67.89,1),true);
  const [beforeExpiry]=await read(b,expiring);
  assert.deepEqual([beforeExpiry.precision_mode,beforeExpiry.precision_revision,beforeExpiry.latitude,beforeExpiry.longitude],['precise',1,12.345,67.89]);
  await checkLegacy(b,expiring,beforeExpiry);
  const expiry=Date.parse(beforeExpiry.expires_at);
  // Refresh inside the last minute. Otherwise the 120-second freshness
  // window masks exact coordinates long before expiry, and an expiry leak
  // that affects only fresh fixes could escape this acceptance check.
  const beforeRefresh=expiry-now()-60000;
  assert(Number.isFinite(beforeRefresh)&&beforeRefresh>0&&beforeRefresh<=16*60000,'Invalid pre-expiry refresh wait');
  await wait(beforeRefresh);
  assert.equal(await fixV2(a,expiring,23.456,78.9,1),true,'Pre-expiry precise refresh must succeed');
  for(const participant of [a,b]){
   const [fresh]=await read(participant,expiring);
   assert.deepEqual([fresh.precision_mode,fresh.precision_revision,fresh.latitude,fresh.longitude,fresh.accuracy_m,fresh.expires_at],['precise',1,23.456,78.9,3,beforeExpiry.expires_at],'Fresh precise fix must be visible immediately before expiry');
   assert(Date.parse(fresh.updated_at)>Date.parse(beforeExpiry.updated_at)&&expiry-Date.parse(fresh.updated_at)>0&&expiry-Date.parse(fresh.updated_at)<120000,'Last precise fix must still be fresh at expiry');
   await checkLegacy(participant,expiring,fresh);
  }
  const untilExpired=expiry-now()+2000;
  assert(Number.isFinite(untilExpired)&&untilExpired>0&&untilExpired<=120000,'Invalid final expiry wait');
  await wait(untilExpired);
  for(const participant of [a,b,c]){
   assert.deepEqual(await read(participant,expiring),[],'Expired grant must not be readable');
   assert.deepEqual(await readLegacy(participant,expiring),[],'Expired grant must not be readable on legacy API');
  }
  assert.deepEqual(await recovery(a),[],'Expired grant must not be recoverable');
  assert.equal(await fix(a,expiring),false,'Expired grant cannot accept a fix');
  assert.equal(await fixV2(a,expiring,12.345,67.89,1),false,'Expired grant cannot accept a delayed versioned fix');
  assert.equal(await precision(a,expiring,true,1),false,'Expired grant cannot renew consent');
  // The stop RPC can still clear an expired row before cron purges it.
  // Its boolean describes the row mutation, not access to the expired grant.
  assert.equal(typeof await stop(a,expiring),'boolean','Expired grant cleanup response');
  assert.deepEqual(await read(b,expiring),[],'Cleanup cannot restore an expired grant');
 }
}

const envFixture=()=>{
 const env={ZAZIMO_STAGING_URL:'https://abcdefghijklmnopqrst.supabase.co',ZAZIMO_STAGING_PROJECT_REF:'abcdefghijklmnopqrst',ZAZIMO_ALLOW_STAGING_TESTS:'true',ZAZIMO_STAGING_ANON_KEY:'sb_publishable_offline_fixture_not_a_real_key',ZAZIMO_GPS_FIXTURES_EXCLUSIVE:'true'};
 labels.forEach((label,i)=>Object.assign(env,{['ZAZIMO_GPS_'+label+'_EMAIL']:label+'@example.invalid',['ZAZIMO_GPS_'+label+'_PASSWORD']:'offline-only',['ZAZIMO_GPS_'+label+'_ID']:'00000000-0000-4000-8000-00000000000'+(i+1)}));
 return env;
};
test('GPS configuration rejects production, missing opt-in, or duplicate fixtures',()=>{
 const env=envFixture();assert.equal(gpsConfig(env).fixtures.length,3);
 for(const patch of [
  {ZAZIMO_STAGING_URL:'https://yurqbwylqbzuvpgdcyvv.supabase.co',ZAZIMO_STAGING_PROJECT_REF:'yurqbwylqbzuvpgdcyvv'},
  {ZAZIMO_ALLOW_STAGING_TESTS:'false'},
  {ZAZIMO_GPS_FIXTURES_EXCLUSIVE:'false'},
  {ZAZIMO_GPS_FREE_ID:env.ZAZIMO_GPS_PREMIUM_ID},
  {ZAZIMO_GPS_FREE_EMAIL:env.ZAZIMO_GPS_PREMIUM_EMAIL},
  {ZAZIMO_GPS_OBSERVER_PASSWORD:''}
 ])assert.throws(()=>gpsConfig({...env,...patch}));
});
test('GPS key guard accepts only publishable or matching legacy anon keys',()=>{
 const env=envFixture();
 const jwt=(claims)=>['eyJhbGciOiJIUzI1NiJ9',Buffer.from(JSON.stringify(claims)).toString('base64url'),'offline_signature'].join('.');
 const key=(value)=>gpsConfig({...env,ZAZIMO_STAGING_ANON_KEY:value});
 assert.doesNotThrow(()=>key(env.ZAZIMO_STAGING_ANON_KEY));
 assert.doesNotThrow(()=>key(jwt({role:'anon',ref:env.ZAZIMO_STAGING_PROJECT_REF})));
 for(const value of [
  'sb_secret_offline_fixture_not_a_real_key',
  jwt({role:'service_role',ref:env.ZAZIMO_STAGING_PROJECT_REF}),
  jwt({role:'anon',ref:'yurqbwylqbzuvpgdcyvv'}),
  jwt({role:'authenticated',ref:env.ZAZIMO_STAGING_PROJECT_REF}),
  jwt({role:'anon'}),jwt(null),'a.invalid.b','garbage',' '+env.ZAZIMO_STAGING_ANON_KEY
 ])assert.throws(()=>key(value),/Staging/);
});
test('local expiry hook fails closed before transport',async()=>{
 const calls=[];
 const transport=async()=>{calls.push('transport');throw Error('Unexpected transport');};
 const wait=async()=>{calls.push('wait');};
 const hook=()=>{calls.push('expiry hook');};
 // The privileged fixture-aging path must never be enabled against a
 // hosted API, even when a caller bypasses the normal environment parser.
 for(const url of ['https://wlzidtlbeodhzljlikna.supabase.co','https://yurqbwylqbzuvpgdcyvv.supabase.co','http://localhost:54321','http://127.0.0.1:54321/']){
  await assert.rejects(runGps({url},transport,wait,Date.now,hook),/Expiry preparation is local-only/);
 }
 await assert.rejects(runGps({url:'http://127.0.0.1:54321'},transport,wait,Date.now,true),{name:'AssertionError'});
 assert.deepEqual(calls,[],'An invalid privileged hook must fail before any external operation');
});

test('direct GPS runner cannot bypass the staging opt-in, key or target guard',async()=>{
 const config=gpsConfig(envFixture()),calls=[];
 const transport=async()=>{calls.push('transport');throw Error('Unexpected transport');};
 const wait=async()=>{calls.push('wait');};
 for(const unsafe of [
  {...config,url:'https://yurqbwylqbzuvpgdcyvv.supabase.co'},
  {...config,key:'sb_secret_not_a_real_key'},
  {...config,url:'https://wlzidtlbeodhzljlikna.supabase.co'},
  {...config},
  {...config,url:'http://localhost:54321'},
  {...config,url:'http://127.0.0.1:54321'}
 ])await assert.rejects(runGps(unsafe,transport,wait),/validated, opted-in staging configuration|explicit local expiry adapter/);
 assert(Object.isFrozen(config)&&Object.isFrozen(config.fixtures)&&config.fixtures.every(Object.isFrozen));
 assert.throws(()=>{config.url='https://yurqbwylqbzuvpgdcyvv.supabase.co';},TypeError);
 assert.throws(()=>{config.fixtures[0].id=config.fixtures[1].id;},TypeError);
 assert.deepEqual(calls,[],'Unsafe direct configs must fail before any external operation');
});

test('wrong authenticated identity fails before GPS writes and logs out',async()=>{
 const paths=[];
 await assert.rejects(runGps(gpsConfig(envFixture()),async(url,options)=>{
  const path=new URL(url).pathname;paths.push(path);
  if(path==='/auth/v1/token')return new Response(JSON.stringify({access_token:'offline',user:{id:'wrong'}}),{status:200});
  if(path==='/auth/v1/logout')return new Response(null,{status:204});
  throw Error('Unexpected request');
 }));
 assert.deepEqual(paths,['/auth/v1/token','/auth/v1/logout']);
});
test('fixture bearer mismatch or lookup failure aborts before REST writes and logs out',async()=>{
 for(const fault of ['wrong-first','wrong-second','unauthorized-second']){
  const config=gpsConfig(envFixture()),paths=[],loggedOut=[];
  let login=0;
  const json=(data,status=200)=>new Response(JSON.stringify(data),{status});
  await assert.rejects(runGps(config,async(url,options)=>{
   const path=new URL(url).pathname,actor=options.headers.Authorization?.slice(7);
   paths.push(path);
   if(path==='/auth/v1/token'){
    const f=config.fixtures[login++];
    return json({access_token:f.id,user:{id:f.id}});
   }
   if(path==='/auth/v1/user'){
    assert.equal(options.method,'GET');
    if(fault==='unauthorized-second'&&login===2)return json({},401);
    if((fault==='wrong-first'&&login===1)||(fault==='wrong-second'&&login===2))return json({id:config.fixtures[2].id});
    return json({id:actor});
   }
   if(path==='/auth/v1/logout'){
    assert.equal(new URL(url).searchParams.get('scope'),'local');
    loggedOut.push(actor);return new Response(null,{status:204});
   }
   throw Error('Unexpected request before token validation');
  }),e=>e instanceof AggregateError&&e.errors.length===1&&e.errors[0].message.includes(fault==='unauthorized-second'?'Fixture token identity lookup':'Wrong fixture bearer token identity'));
  const count=fault==='wrong-first'?1:2;
  assert.equal(login,count);
  assert.deepEqual(paths,[...Array.from({length:count},()=>['/auth/v1/token','/auth/v1/user']).flat(),...Array(count).fill('/auth/v1/logout')]);
  assert.deepEqual(loggedOut,config.fixtures.slice(0,count).map(f=>f.id));
 }
});
test('pre-existing active grant prevents writes and is never stopped',async()=>{
 const config=gpsConfig(envFixture()),paths=[];
 let login=0;
 await assert.rejects(runGps(config,async(url,options)=>{
  const path=new URL(url).pathname;paths.push(path);
  if(path==='/auth/v1/token'){const f=config.fixtures[login++];return new Response(JSON.stringify({access_token:f.id,user:{id:f.id}}),{status:200});}
  if(path==='/auth/v1/user')return new Response(JSON.stringify({id:options.headers.Authorization?.slice(7)}),{status:200});
  if(path==='/rest/v1/rpc/my_active_live_locations')return new Response(JSON.stringify([{share_id:'existing'}]),{status:200});
  if(path==='/auth/v1/logout')return new Response(null,{status:204});
  throw Error('Unexpected request');
 }));
 assert.deepEqual(paths,['/auth/v1/token','/auth/v1/user','/auth/v1/token','/auth/v1/user','/auth/v1/token','/auth/v1/user','/rest/v1/rpc/my_active_live_locations','/auth/v1/logout','/auth/v1/logout','/auth/v1/logout']);
});
test('malformed recovery success never authorizes fixture writes',async()=>{
 for(const bad of ['',{length:0},null,{},[{}, {}, {}]])for(const badIndex of [0,1,2]){
  const config=gpsConfig(envFixture()),checked=[],loggedOut=[];
  let login=0;
  const json=(data,status=200)=>new Response(JSON.stringify(data),{status});
  await assert.rejects(runGps(config,async(url,options)=>{
   const path=new URL(url).pathname,actor=options.headers.Authorization?.slice(7);
   if(path==='/auth/v1/token'){const f=config.fixtures[login++];return json({access_token:f.id,user:{id:f.id}});}
   if(path==='/auth/v1/user')return json({id:actor});
   if(path==='/auth/v1/logout'){loggedOut.push(actor);return new Response(null,{status:204});}
   if(path==='/rest/v1/rpc/my_active_live_locations'){
    checked.push(actor);
    return json(actor===config.fixtures[badIndex].id?bad:[]);
   }
   throw Error('Unexpected request before verified empty recovery');
  }),e=>e instanceof AggregateError&&e.errors.length===1&&e.errors[0].message.includes('Unexpected recovery shape'));
  assert.deepEqual(checked,config.fixtures.slice(0,badIndex+1).map(f=>f.id));
  assert.deepEqual(loggedOut,config.fixtures.map(f=>f.id));
 }
});
test('any directed fixture block aborts before mutations, including observer pairs',async()=>{
 for(const [ownerIndex,targetIndex] of [[0,1],[1,0],[0,2],[2,0],[1,2],[2,1]]){
  const config=gpsConfig(envFixture()),owner=config.fixtures[ownerIndex],target=config.fixtures[targetIndex];
  const queried=[],loggedOut=[];
  let login=0;
  const json=(data,status=200)=>new Response(JSON.stringify(data),{status});
  await assert.rejects(runGps(config,async(url,options)=>{
   const u=new URL(url),path=u.pathname,actor=options.headers.Authorization?.slice(7);
   if(path==='/auth/v1/token'){const f=config.fixtures[login++];return json({access_token:f.id,user:{id:f.id}});}
   if(path==='/auth/v1/user')return json({id:actor});
   if(path==='/auth/v1/logout'){loggedOut.push(actor);return new Response(null,{status:204});}
   if(path==='/rest/v1/rpc/my_active_live_locations')return json([]);
   if(path==='/rest/v1/user_blocks'){
    assert.equal(options.method,'GET','Preflight must never modify blocks');
    assert.equal(u.searchParams.get('blocker_id'),'eq.'+actor);
    const peer=u.searchParams.get('blocked_id')?.slice(3);
    assert(config.fixtures.some(f=>f.id===peer)&&actor!==peer);
    queried.push([actor,peer]);
    return json(actor===owner.id&&peer===target.id?[{blocker_id:actor,blocked_id:peer}]:[]);
   }
   throw Error('Unexpected request before fixture block preflight completed');
  }),e=>e instanceof AggregateError&&e.errors.length===1&&e.errors[0].message.includes('Pre-existing fixture block'));
  assert.deepEqual(queried.at(-1),[owner.id,target.id]);
  assert.equal(new Set(queried.map(pair=>pair.join(':'))).size,queried.length);
  assert.deepEqual(loggedOut,config.fixtures.map(f=>f.id));
 }
});
test('lost start response is cleaned up only on the attempted exclusive pair',async()=>{
 for(const unexpected of [false,true]){
  const config=gpsConfig(envFixture()),[a,b,c]=config.fixtures;
  const id='00000000-0000-4000-8000-000000000099';
  let login=0,active=false,stops=0,loggedOut=0;
  const json=(data,status=200)=>new Response(JSON.stringify(data),{status});
  await assert.rejects(runGps(config,async(url,options)=>{
   const path=new URL(url).pathname, auth=options.headers.Authorization;
   if(path==='/auth/v1/token'){const f=config.fixtures[login++];return json({access_token:f.id,user:{id:f.id}});}
    if(path==='/auth/v1/user'){assert.equal(options.method,'GET');return json({id:options.headers.Authorization?.slice(7)});}
   if(path==='/auth/v1/logout'){loggedOut++;return new Response(null,{status:204});}
   if(path==='/rest/v1/rpc/my_active_live_locations')return json(active&&auth==='Bearer '+a.id?[{share_id:id,recipient_id:unexpected?c.id:b.id}]:[]);
   if(path==='/rest/v1/user_blocks')return json([]);
   if(path==='/rest/v1/rpc/my_daily_quotas')return json({premium:auth==='Bearer '+b.id});
   if(path==='/rest/v1/live_location_shares')return json({},403);
   if(path==='/rest/v1/rpc/start_live_location'){
    const {target}=JSON.parse(options.body);
    if(target===null||auth==='Bearer '+target)return json({message:'Invalid participants'},400);
    assert.equal(target,b.id,'Lost response must target the intended exclusive pair');
    active=true;throw Error('Response lost after commit');
   }
   if(path==='/rest/v1/rpc/stop_live_location'){
    assert.equal(auth,'Bearer '+a.id);assert.equal(JSON.parse(options.body).share,id);
    stops++;active=false;return json(true);
   }
   if(path==='/rest/v1/rpc/read_live_location_v2')return json([]);
   throw Error('Unexpected request');
  }),e=>e instanceof AggregateError&&e.errors.some(x=>x.message==='Response lost after commit')&&e.errors.length===(unexpected?2:1));
  assert.equal(stops,unexpected?0:1);assert.equal(active,unexpected);assert.equal(loggedOut,3);
 }
});
test('unverified start receipts never authorize stopping another fixture grant',async()=>{
 for(const denied of [true,false]){
  for(const wrongPeer of [true,false]){
   const config=gpsConfig(envFixture()),[a,b,c]=config.fixtures;
   const receipt='00000000-0000-4000-8000-000000000098',actual='00000000-0000-4000-8000-000000000099';
   const sender=denied?a:b,peer=denied?b:a;
   let login=0,active=false,loggedOut=0;
   const stopped=[];
   const json=(data,status=200)=>new Response(JSON.stringify(data),{status});
   await assert.rejects(runGps(config,async(url,options)=>{
    const path=new URL(url).pathname,actor=options.headers.Authorization?.slice(7);
    if(path==='/auth/v1/token'){const f=config.fixtures[login++];return json({access_token:f.id,user:{id:f.id}});}
    if(path==='/auth/v1/user')return json({id:actor});
    if(path==='/auth/v1/logout'){loggedOut++;return new Response(null,{status:204});}
    if(path==='/rest/v1/rpc/my_active_live_locations')return json(active&&actor===sender.id?[{share_id:actual,recipient_id:wrongPeer?c.id:peer.id}]:[]);
    if(path==='/rest/v1/user_blocks')return json([]);
    if(path==='/rest/v1/rpc/my_daily_quotas')return json({premium:actor===b.id});
    if(path==='/rest/v1/live_location_shares')return json({},403);
    if(path==='/rest/v1/rpc/start_live_location'){
     const {target,duration_minutes:duration}=JSON.parse(options.body);
     if(target===null||actor===target)return json({message:'Invalid participants'},400);
     if(!durations.includes(duration))return json({message:'Invalid duration'},400);
     if(actor===a.id&&!denied)return json({message:'Premium required'},400);
     assert.equal(actor,sender.id);assert.equal(target,peer.id);
     active=true;return json(receipt);
    }
    if(path==='/rest/v1/rpc/stop_live_location'){
     const {share}=JSON.parse(options.body);stopped.push(share);
     assert.equal(actor,sender.id);assert.equal(share,actual,'Never stop the unverified scalar receipt');
     active=false;return json(true);
    }
    if(path==='/rest/v1/rpc/read_live_location_v2')return json([]);
    throw Error('Unexpected mocked route');
   }),e=>e instanceof AggregateError&&e.errors.length===(wrongPeer?2:1));
   assert.deepEqual(stopped,wrongPeer?[]:[actual]);
   assert.equal(active,wrongPeer,'An unrelated row must be left untouched');
   assert.equal(loggedOut,3);
  }
 }
});
// This tests the acceptance runner itself, not Supabase authorization. In
// particular, the injected wait must detect a stale-coordinate leak and clean up.
test('hosted runner checks both read APIs, grid writes, precision, revocation, expiry and access restrictions',async()=>{
 // Each injected fault must fail at the intended assertion and still clean up.
 // The count tracks how many simulated waits were reached before rejection.
 const faults={
  stale:['Stale coordinates must be hidden',1],
  'precise-stale':['Stale precise coordinates must be hidden',1],
  'legacy-precise-stale':['Legacy read must match the authorized v2 fix',1],
  duplicate:['Expected one exclusive active grant',0],
  'rejected-start-mutates':['Rejected start must not change active grants',0],
  expiry:['Expired grant must not be readable',3],
  'legacy-expiry':['Expired grant must not be readable on legacy API',3],
  'fresh-expiry':['Expired grant must not be readable',3],
  'legacy-fresh-expiry':['Expired grant must not be readable on legacy API',3],
  'legacy-stop':['Stopped grant must not be readable on legacy API',0],
  'legacy-observer':['Observer cannot read an active grant on legacy API',0],
  'observer-fresh-precise':['Observer cannot read a fresh precise fix on v2',0],
  'legacy-observer-fresh-precise':['Observer cannot read a fresh precise fix on legacy API',0],
  'observer-precise-write':['Only the sender can replace a fresh precise fix',0],
  'recipient-precise-consent':['Only the sender can change active precise consent',0],
  'recipient-precise-stop':['Only the sender can stop a precise grant',0],
  'recovery-precise-coordinate':['Sender recovery must return only the current grant metadata',0],
  'recovery-precise-timestamp':['Sender recovery must return only the current grant metadata',0],
  'recovery-precise-recipient':['Recipient or observer cannot recover a fresh precise grant',0],
  'precise-stop-leak':['Stopped precise grant must not be readable on legacy API',1],
  'precise-stop-write':['Stopped precise grant must reject delayed versioned writes',1],
  'precise-expiry-write':['Expired grant cannot accept a delayed versioned fix',3],
  'precise-expiry-consent':['Expired grant cannot renew consent',3],
  anonymous:['Anonymous GPS RPC allowed: start_live_location',0],
  'anonymous-start':['Anonymous GPS RPC allowed: start_live_location',0],
  'direct-patch':['Direct GPS table',0],
  'direct-delete':['Direct GPS table',0],
  'direct-post':['Direct GPS table',0],
  'direct-recipient-read':['Direct GPS table',0],
  'raw-approx':['Approximate location must use canonical grid',0],
  'recipient-precision':['Recipient or observer cannot change precision',0],
  'stale-precision':['Stale consent epoch cannot write',0],
  'null-consent':['Null consent must be rejected',0],
  'null-consent-revision':['Invalid consent revision must be rejected',0],
  'negative-fix-revision':['Invalid fix revision must be rejected',0],
  'invalid-consent-mutates':['Invalid consent or fix must leave precise state unchanged',0],
  'invalid-precise-coordinate':['Invalid precise coordinate must be rejected',0],
  'invalid-precise-mutates':['Rejected precise coordinate must leave the fix unchanged',0],
  'downgrade-keeps-fix':['Downgrade must erase the precise fix',0],
  'initial-grid-rejected':['Versioned grid write must succeed',0],
  'downgraded-grid-no-op':['Approximate location must use canonical grid',0],
  'legacy-downgrade-leak':['Legacy read must match the authorized v2 fix',0],
  'legacy-block-leak':['Revoked precise grant must remain hidden on legacy reads',1],
  'legacy-reverse-block-leak':['Revoked reverse grant must remain hidden on legacy reads',1],
  'reverse-block-write':['Revoked reverse grant cannot accept a delayed precise fix',1],
  'reverse-block-consent':['Revoked reverse grant cannot renew consent',1],
  'revive-on-unblock':['Revoked precise grant must remain hidden',1],
  'late-precise-write':['Revoked grant cannot accept a delayed precise fix',1],
  'carry-precise-consent':['Fresh grant after unblock must reset consent',1]
 };
 const modes=['normal',...Object.keys(faults),'receiver-guard','receiver-abort','receiver-model'];
 if(process.env.ZAZIMO_TEST_OFFLINE_GPS_MAP==='true')modes.push('receiver-browser');
 for(const mode of modes){
  const leakStale=mode==='stale',duplicateGrant=mode==='duplicate',leakExpiry=mode==='expiry',allowAnonymous=mode==='anonymous',allowAnonymousStart=mode==='anonymous-start';
  const config=gpsConfig(envFixture()),[a,b]=config.fixtures;
  const shares=new Map();let blocked=false,unblocked=false,login=0,logout=0,serial=100,lastTime=0,waited=0,clock=Date.now();
  const blockRow={blocker_id:b.id,blocked_id:a.id,created_at:'2026-12-23T12:34:56.123456+00:00'};
  const timestamp=()=>new Date(lastTime=Math.max(clock,lastTime+1)).toISOString();
  const json=(data,status=200)=>new Response(JSON.stringify(data),{status});
  const transport=async(url,options)=>{
   const path=new URL(url).pathname,actor=options.headers.Authorization?.slice(7);
   const payload=options.body?JSON.parse(options.body):{};
   if(path==='/auth/v1/token'){const f=config.fixtures[login++];return json({access_token:f.id,user:{id:f.id}});}
    if(path==='/auth/v1/user'){assert.equal(options.method,'GET');return json({id:options.headers.Authorization?.slice(7)});}
   if(path==='/auth/v1/logout'){logout++;return new Response(null,{status:204});}
   if(path==='/rest/v1/live_location_shares'){
    const method=options.method;
    const leak=(mode==='direct-patch'&&method==='PATCH')||
     (mode==='direct-delete'&&method==='DELETE')||
     (mode==='direct-post'&&method==='POST')||
     (mode==='direct-recipient-read'&&method==='GET'&&actor===b.id);
    // A duplicate-key response is also evidence that INSERT reached the table.
    return json({},leak?(method==='POST'?409:200):403);
   }
   if(path==='/rest/v1/user_blocks'){
    if(options.method==='POST'){
     assert.equal(actor,b.id);blocked=true;
     for(const row of shares.values())if(!row.stopped&&((row.sender===a.id&&row.recipient_id===b.id)||(row.sender===b.id&&row.recipient_id===a.id))){
      row.stopped=true;row.revoked=true;
     }
     assert.equal(options.headers.Prefer,'return=representation');return json([blockRow],201);
    }
    if(options.method==='DELETE'){
     assert.equal(actor,b.id);assert.equal(options.headers.Prefer,'return=representation');
     assert.equal(new URL(url).searchParams.get('created_at'),'eq.'+blockRow.created_at);blocked=false;unblocked=true;
     if(mode==='revive-on-unblock')for(const row of shares.values())if(row.revoked&&row.precision_mode==='precise')row.stopped=false;
     return json([blockRow]);
    }
    return json(blocked&&actor===b.id?[blockRow]:[]);
   }
   if(path.startsWith('/rest/v1/rpc/')&&!actor){return json({},allowAnonymous||(allowAnonymousStart&&path.endsWith('/start_live_location'))?200:401);}
   if(path==='/rest/v1/rpc/my_daily_quotas')return json({premium:actor===b.id});
   if(path==='/rest/v1/rpc/my_active_live_locations'){
    const rows=[...shares.values()].filter(r=>!r.stopped&&!r.expired&&(
     r.sender===actor||(mode==='recovery-precise-recipient'&&r.recipient_id===actor&&r.precision_mode==='precise'&&r.latitude!==null)
    )).map(r=>{
     const {share_id,recipient_id,expires_at,updated_at}=r;
     const metadata={share_id,recipient_id,expires_at,updated_at};
     if(r.precision_mode==='precise'&&r.latitude!==null){
      if(mode==='recovery-precise-coordinate')metadata.latitude=r.latitude;
      if(mode==='recovery-precise-timestamp')metadata.updated_at=null;
     }
     return metadata;
    });
    const limit=Number(new URL(url).searchParams.get('limit'));
    assert.equal(limit,2,'Recovery must expose a second active grant');
    return json(rows.slice(0,limit));
   }
   if(path==='/rest/v1/rpc/start_live_location'){
    const {target,duration_minutes:duration}=payload;
    if(target===null||actor===target)return json({message:'Invalid participants'},400);
    if(!durations.includes(duration))return json({message:'Invalid duration'},400);
    if(blocked)return json({message:'Sharing unavailable'},400);
    if(actor===a.id&&duration!==15){
     if(mode==='rejected-start-mutates'){
      const unexpected='00000000-0000-4000-8000-'+String(++serial).padStart(12,'0');
      shares.set(unexpected,{share_id:unexpected,sender:actor,recipient_id:target,expires_at:new Date(clock+duration*60000).toISOString(),updated_at:null,latitude:null,longitude:null,accuracy_m:null,precision_mode:'approximate',precision_revision:0,stopped:false});
     }
     return json({message:'Premium required'},400);
    }
    const id='00000000-0000-4000-8000-'+String(++serial).padStart(12,'0');
    shares.set(id,{share_id:id,sender:actor,recipient_id:target,expires_at:new Date(clock+duration*60000).toISOString(),updated_at:null,latitude:null,longitude:null,accuracy_m:null,precision_mode:'approximate',precision_revision:0,stale:false,stopped:false});
    if(unblocked&&mode==='carry-precise-consent')Object.assign(shares.get(id),{precision_mode:'precise',precision_revision:1});
    if(duplicateGrant&&shares.size===1){
     const duplicate='00000000-0000-4000-8000-'+String(++serial).padStart(12,'0');
     shares.set(duplicate,{...shares.get(id),share_id:duplicate});
    }
    return json(id);
   }
   const row=shares.get(payload.share);
   if(path==='/rest/v1/rpc/read_live_location'||path==='/rest/v1/rpc/read_live_location_v2'){
    if(!actor)return json({},401);
    const legacy=!path.endsWith('_v2');
    const reveal=legacy&&blocked&&row?.revoked&&row.precision_mode==='precise'&&((mode==='legacy-block-leak'&&row.sender===a.id)||(mode==='legacy-reverse-block-leak'&&row.sender===b.id));
    // Inject legacy-only leaks for revoked or expired grants. Leave cleanup
    // reads by the sender unaffected in the stopped-grant scenario.
    const stoppedLeak=legacy&&mode==='legacy-stop'&&row?.stopped&&row.recipient_id===actor;
    const expiryLeak=row?.expired&&((legacy&&mode==='legacy-expiry')||(!row.stale&&row.recipient_id===actor&&mode===(legacy?'legacy-fresh-expiry':'fresh-expiry')));
    const preciseStopLeak=legacy&&mode==='precise-stop-leak'&&row?.stopped&&!row.revoked&&row.precision_mode==='precise'&&row.recipient_id===actor;
    const freshPrecise=row?.precision_mode==='precise'&&row.latitude!==null&&!row.stale;
    const observerLeak=row&&!row.stopped&&!row.expired&&actor===config.fixtures[2].id&&(
     (legacy&&mode==='legacy-observer')||
     (freshPrecise&&mode===(legacy?'legacy-observer-fresh-precise':'observer-fresh-precise')));
    if(!row||(row.stopped&&!reveal&&!stoppedLeak&&!preciseStopLeak)||(row.expired&&!expiryLeak)||(![row.sender,row.recipient_id].includes(actor)&&!observerLeak))return json([]);
    if(legacy&&mode==='legacy-downgrade-leak'&&row.precision_revision===2&&row.updated_at===null){
     return json([{latitude:12.345,longitude:67.89,accuracy_m:3,updated_at:timestamp(),expires_at:row.expires_at}]);
    }
    const {latitude,longitude,accuracy_m,updated_at,expires_at}=row;
    const preciseLeak=row.precision_mode==='precise'&&(mode==='precise-stale'||(legacy&&mode==='legacy-precise-stale'));
    const mask=row.stale&&!leakStale&&!preciseLeak;
    return json([{latitude:mask?null:latitude,longitude:mask?null:longitude,accuracy_m:mask?null:accuracy_m,updated_at,expires_at,...(path.endsWith('_v2')?{precision_mode:row.precision_mode,precision_revision:row.precision_revision}:{})}]);
   }
   if(path==='/rest/v1/rpc/set_live_location_precision'){
    if(mode==='recipient-precise-consent'&&row?.precision_mode==='precise'&&row.recipient_id===actor)return json(true);
    if(mode==='precise-expiry-consent'&&row?.expired&&row.sender===actor)return json(true);
    if(mode==='reverse-block-consent'&&row?.revoked&&blocked&&row.sender===b.id&&actor===b.id)return json(true);
    if(!row||row.stopped||row.expired||row.sender!==actor)return json(mode==='recipient-precision'&&row?.recipient_id===actor);
    if(mode==='null-consent'&&payload.precise===null)return json(true);
    if(mode==='null-consent-revision'&&payload.expected_revision===null)return json(true);
    if(mode==='invalid-consent-mutates'&&payload.expected_revision===null&&row.precision_mode==='precise')row.latitude=0;
    if(typeof payload.precise!=='boolean'||payload.expected_revision!==row.precision_revision)return json(false);
    const next=payload.precise?'precise':'approximate';
    if(row.precision_mode!==next&&!(mode==='downgrade-keeps-fix'&&next==='approximate')){
     Object.assign(row,{latitude:null,longitude:null,accuracy_m:null,updated_at:null});
    }
    row.precision_mode=next;row.precision_revision++;return json(true);
   }
   if(path==='/rest/v1/rpc/update_live_location'||path==='/rest/v1/rpc/update_live_location_v2'){
    const {lat,lon,accuracy}=payload;
    const v2=path.endsWith('_v2');
    if(typeof lat!=='number'||typeof lon!=='number'||lat< -90||lat>90||lon< -180||lon>180||accuracy<0||accuracy>100000){
     if(v2&&row?.precision_mode==='precise'&&actor===row.sender){
      if(mode==='invalid-precise-coordinate')return json(true);
      if(mode==='invalid-precise-mutates')row.latitude=0;
     }
     return json({message:'Invalid location'},400);
    }
    if(v2&&mode==='observer-precise-write'&&row?.precision_mode==='precise'&&actor===config.fixtures[2].id)return json(true);
    if(v2&&mode==='late-precise-write'&&row?.revoked&&unblocked)return json(true);
    if(v2&&mode==='reverse-block-write'&&row?.revoked&&blocked&&row.sender===b.id&&actor===b.id)return json(true);
    if(v2&&mode==='precise-stop-write'&&row?.stopped&&!row.revoked&&row.precision_mode==='precise'&&row.sender===actor)return json(true);
    if(v2&&mode==='precise-expiry-write'&&row?.expired&&row.sender===actor)return json(true);
    if(!row||row.stopped||row.expired||row.sender!==actor)return json(false);
    if(v2&&mode==='negative-fix-revision'&&payload.expected_revision===-1)return json(true);
    if(v2&&payload.expected_revision!==row.precision_revision&&mode!=='stale-precision')return json(false);
    if(!v2&&row.precision_mode==='precise')return json(false);
    if(v2&&row.precision_mode==='approximate'){
     assert.deepEqual([lat,lon,accuracy],grid(lat,lon),'Client should send the canonical cell and grid label');
     if(mode==='initial-grid-rejected'&&row.precision_revision===0)return json(false);
     if(mode==='downgraded-grid-no-op'&&row.precision_revision===2)return json(true);
    }
    const [latitude,longitude,accuracy_m]=row.precision_mode==='precise'||mode==='raw-approx'?[lat,lon,accuracy]:grid(lat,lon);
    Object.assign(row,{latitude,longitude,accuracy_m,updated_at:timestamp(),stale:false});
    return json(true);
   }
   if(path==='/rest/v1/rpc/stop_live_location'){
    if(mode==='recipient-precise-stop'&&row?.precision_mode==='precise'&&row.recipient_id===actor)return json(true);
    if(!row||row.stopped||row.expired||row.sender!==actor)return json(false);
    row.stopped=true;return json(true);
   }
   throw Error('Unexpected mocked route');
  };
  const wait=async ms=>{
   waited++;
   clock+=ms;
   if(waited===1){assert.equal(ms,125000);for(const row of shares.values())row.stale=true;}
   else if(waited===2){
    assert(ms>0&&ms<=16*60000);
    for(const row of shares.values())if(!row.stopped)row.stale=true;
   }else{
    assert(ms>0&&ms<=120000);
    if(!leakExpiry)for(const row of shares.values())if(!row.stopped)row.expired=true;
   }
  };
  if(mode.startsWith('receiver-')){
   const env={...envFixture(),ZAZIMO_RUN_HOSTED_GPS:'false',ZAZIMO_RUN_HOSTED_GPS_MAP:'true'};
   if(mode==='receiver-guard'){
    for(const patch of [{ZAZIMO_RUN_HOSTED_GPS_MAP:''},{ZAZIMO_RUN_HOSTED_GPS:'true'},{ZAZIMO_ALLOW_STAGING_TESTS:'false'},{ZAZIMO_GPS_FIXTURES_EXCLUSIVE:'false'}]){
     await assert.rejects(runGpsMap({...env,...patch},async()=>{},transport));
    }
    assert.equal(login,0);continue;
   }
   if(mode==='receiver-abort'){
    await assert.rejects(runGpsMap(env,async({age,renewFix,downgrade})=>{
     await age();await renewFix();await downgrade();throw Error('Receiver closed');
    },transport,wait),e=>e.errors?.length===1&&e.errors[0].message==='Receiver closed');
   }else if(mode==='receiver-model'){
    // Exercise the entire receiver path even on runners without Chromium.
    await runGpsMap(env,async({read,age,renewFix,downgrade,update,end})=>{
     const [first]=await read();
     assert.deepEqual([first.precision_mode,first.precision_revision,first.latitude,first.longitude],['precise',1,12.345,67.89]);
     await age();
     const [masked]=await read();
     assert.deepEqual([masked.latitude,masked.longitude,masked.updated_at],[null,null,first.updated_at]);
     await renewFix();
     const [fresh]=await read();
     assert(Date.parse(fresh.updated_at)>Date.parse(first.updated_at));
     assert.deepEqual([fresh.precision_mode,fresh.precision_revision,fresh.latitude,fresh.longitude],['precise',1,12.365,67.91]);
     await downgrade();
     const [empty]=await read();
     assert.deepEqual([empty.precision_mode,empty.precision_revision,empty.latitude,empty.longitude,empty.updated_at],['approximate',2,null,null,null]);
     await update();
     assertApprox((await read())[0],12.365,67.91,2);
     await end();
     assert.deepEqual(await read(),[]);
    },transport,wait);
   }else{
    const {checkReceiver}=await import('./gps-receiver.browser.mjs');
    await runGpsMap(env,steps=>checkReceiver(steps,clock),transport,wait);
   }
   assert.equal(logout,3);assert.equal(shares.size,1);
   assert([...shares.values()].every(row=>row.stopped),'Receiver grant not stopped');
   continue;
  }
  const run=runGps(config,transport,wait,()=>clock);
  if(mode==='normal')await run;
  else await assert.rejects(run,e=>e instanceof AggregateError&&e.errors.length===1&&e.errors[0].message.includes(faults[mode][0]),mode);
  assert.equal(waited,mode==='normal'?3:faults[mode][1],mode);
  assert.equal(logout,3);
  assert.equal(blocked,false);
  assert([...shares.values()].every(row=>row.stopped||row.expired),'Every test grant stopped or expired');
 }
});
test('GPS block fixture refuses ambiguous insertion and preserves replacement rows',async()=>{
 const [a,b]=gpsConfig(envFixture()).fixtures;
 const s={id:a.id,token:'fixture-token'},target={id:b.id};
 const stamp='2026-12-23T12:34:56.123456+00:00',row={blocker_id:s.id,blocked_id:target.id,created_at:stamp};
 for(const scenario of ['normal','preexisting','conflict','lost','missing_stamp','wrong_pair','replacement']){
  const methods=[];
  const call=async(path,token,body,method,headers)=>{
   assert.equal(token,s.token);methods.push(method);
   if(method==='GET')return {status:200,data:scenario==='preexisting'?[row]:[]};
   if(method==='POST'){
    assert.deepEqual(body,{blocker_id:s.id,blocked_id:target.id});assert.equal(headers.Prefer,'return=representation');
    if(scenario==='conflict')return {status:409,data:{}};
    if(scenario==='lost')throw Error('response lost');
    return {status:201,data:[{...row,...(scenario==='missing_stamp'?{created_at:null}:scenario==='wrong_pair'?{blocked_id:s.id}:{})}]};
   }
   assert.equal(method,'DELETE');assert.equal(headers.Prefer,'return=representation');
   const q=new URL(path,'https://fixture.invalid').searchParams;
   assert.equal(q.get('blocker_id'),'eq.'+s.id);assert.equal(q.get('blocked_id'),'eq.'+target.id);assert.equal(q.get('created_at'),'eq.'+stamp);
   return {status:200,data:scenario==='replacement'?[]:[row]};
  };
  if(scenario==='normal'||scenario==='replacement'){
   const owned=await createOwnedGpsBlock(call,s,target);assert.equal(owned,stamp);
   if(scenario==='replacement')await assert.rejects(removeOwnedGpsBlock(call,s,target,owned),/no broader deletion attempted/);
   else await removeOwnedGpsBlock(call,s,target,owned);
   assert.deepEqual(methods,scenario==='normal'?['GET','POST','DELETE','GET']:['GET','POST','DELETE']);
  }else{
   await assert.rejects(createOwnedGpsBlock(call,s,target),/Pre-existing block|cleanup withheld/);
   assert.deepEqual(methods,scenario==='preexisting'?['GET']:['GET','POST']);
  }
 }
});
test('hosted GPS acceptance (manual, existing exclusive fixtures)',{skip:process.env.ZAZIMO_RUN_HOSTED_GPS!=='true'},async()=>{
 assert.notEqual(process.env.ZAZIMO_RUN_HOSTED_GPS_MAP,'true','Run the hosted receiver test separately');
 await runGps(gpsConfig(process.env));
});

test('hosted open receiver maps (manual, existing exclusive fixtures)',{skip:process.env.ZAZIMO_RUN_HOSTED_GPS_MAP!=='true'},async()=>{
 const {checkReceiver}=await import('./gps-receiver.browser.mjs');
 await runGpsMap(process.env,checkReceiver);
});

// Only synthetic fixes from the dedicated 24 December staging run, in the
// wire format returned by read_live_location_v2. No accounts or grant IDs.
// This exercises the real stale/fresh interval and fractional timestamps
// without asking for access to a project in the browser workflow.
if(process.env.ZAZIMO_TEST_OFFLINE_GPS_MAP==='true'){
 test('replay six staging responses on two open receiver maps',async()=>{
  const {checkReceiver}=await import('./gps-receiver.browser.mjs');
  const expires_at='2026-12-24T14:45:15.959528+00:00';
  const first={latitude:12.345,longitude:67.89,accuracy_m:3,expires_at,
   updated_at:'2026-12-24T14:30:16.130351+00:00',precision_mode:'precise',precision_revision:1};
  const stale={...first,latitude:null,longitude:null,accuracy_m:null};
  const fresh={...first,latitude:12.365,longitude:67.91,updated_at:'2026-12-24T14:34:54.350577+00:00'};
  const empty={...stale,updated_at:null,precision_mode:'approximate',precision_revision:2};
  const cell={...empty,latitude:12.3650064876734,longitude:67.9075233107677,accuracy_m:1000,
   updated_at:'2026-12-24T14:34:54.806073+00:00'};
  const frames=[[first],[stale],[fresh],[empty],[cell],[]];
  const elapsed=Date.parse(fresh.updated_at)-Date.parse(first.updated_at);
  assert(elapsed>120000 && Date.parse(cell.updated_at)<Date.parse(expires_at));
  const reads=frames.map(()=>0);
  let frame=0;
  const advance=next=>async()=>{
   assert.equal(next,frame+1);
   assert(reads[frame]>=2,'Each map must read the frame before advancing');
   frame=next;
  };
  await checkReceiver({
   expected:{first:[12.345,67.89],fresh:[12.365,67.91],cell:grid(12.365,67.91).slice(0,2)},
   read:async()=>{reads[frame]++;return structuredClone(frames[frame]);},
   age:advance(1),renewFix:advance(2),downgrade:advance(3),update:advance(4),end:advance(5),
  },Date.parse(first.updated_at)+1000,elapsed);
  assert.equal(frame,5);
  assert.equal(reads[5],2,'Each stopped map must retire after one lookup');
 });
}
