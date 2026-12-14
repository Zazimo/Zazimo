import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stagingConfig} from './staging-config.mjs';
import {assertOwnedActiveShares,withOwnedTestBlock,stopAndVerifyOwnedShare} from './gps-fixture-guard.mjs';

// Pre-provisioned disposable staging accounts only; never provision or change plans.
test('GPS lifecycle, membership durations and participant authorization in staging',async()=>{
 const {url,key}=stagingConfig();
 const sessions=[],created=[];
 const call=(path,token,options={})=>fetch(url+path,{...options,headers:{apikey:key,'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...options.headers},signal:AbortSignal.timeout(15000),redirect:'error'});
 const rpc=async(name,s,payload={})=>{
  const r=await call('/rest/v1/rpc/'+name,s?.access_token,{method:'POST',body:JSON.stringify(payload)});
  return {ok:r.ok,body:await r.json().catch(()=>null),date:r.headers.get('date')};
 };
 const success=async(name,s,payload={})=>{
  const r=await rpc(name,s,payload);assert.equal(r.ok,true,name+' failed');return r.body;
 };
 const start=async(s,target,duration)=>{
  const r=await rpc('start_live_location',s,{target:target.user.id,duration_minutes:duration});
  if(r.ok&&typeof r.body==='string'&&r.body.length===36&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(r.body))created.push({s,id:r.body});
  return r;
 };
 const durations=[15,60,240,480,720,1440];
 try{
  for(const label of ['A','B','C']){
   const email=process.env['ZAZIMO_STAGING_'+label+'_EMAIL'],password=process.env['ZAZIMO_STAGING_'+label+'_PASSWORD'];
   assert.ok(email&&password,'Pre-provisioned staging credentials required');
   const r=await call('/auth/v1/token?grant_type=password',null,{method:'POST',body:JSON.stringify({email,password})});
   assert.equal(r.ok,true,'Staging login failed');sessions.push(await r.json());
  }
  assert.equal(new Set(sessions.map(s=>s.user.id)).size,3);
  const plans=await Promise.all(sessions.map(s=>success('my_daily_quotas',s)));
  for(const p of plans)assert.equal(typeof p.premium,'boolean');
  const free=sessions[plans.findIndex(p=>!p.premium)],premium=sessions[plans.findIndex(p=>p.premium)];
  assert.ok(free&&premium,'Staging needs at least one Free and one Premium fixture among A/B/C');
  const third=sessions.find(s=>s!==free&&s!==premium);
  const blockPath=(a,b)=>'/rest/v1/user_blocks?blocker_id=eq.'+encodeURIComponent(a.user.id)+'&blocked_id=eq.'+encodeURIComponent(b.user.id);
  async function assertUnblocked(){
   for(const [a,b] of [[free,premium],[premium,free]]){
    const check=await call(blockPath(a,b)+'&select=blocked_id',a.access_token);
    assert.equal(check.ok,true,'Cannot verify staging block fixture');
    assert.deepEqual(await check.json(),[],'Staging GPS fixtures must start unblocked');
   }
  }
  await assertUnblocked();
  // Block revocation touches all grants for the pair; reject reused fixtures
  // before making any GPS writes. Staging fixtures must remain exclusive.
  for(const s of sessions)assertOwnedActiveShares(await success('my_active_live_locations',s),new Set());
  // Direct table reads must never bypass the participant-checked RPC.
  for(const s of [null,...sessions]){
   const r=await call('/rest/v1/live_location_shares?select=id&limit=1',s?.access_token);
   assert.ok([401,403,404].includes(r.status),'Direct GPS table access must be denied');
  }
  assert.equal((await rpc('start_live_location',null,{target:free.user.id,duration_minutes:15})).ok,false,'Anonymous start must be denied');
  for(const s of [free,premium]){
   const r=await start(s,s,15);
   assert.equal(r.ok,false,'Self sharing must be denied');
   assert.match(r.body?.message||'',/Invalid participants/i);
  }
  for(const d of durations.slice(1)){
   const r=await start(free,premium,d);assert.equal(r.ok,false,'Free must reject '+d);
   assert.match(r.body?.message||'',/Premium required/i);
  }
  for(const s of [free,premium])for(const d of [null,0,16,1441]){
   const r=await start(s,s===free?premium:free,d);assert.equal(r.ok,false,'Invalid duration accepted');
   assert.match(r.body?.message||'',/Invalid duration/i);
  }
  for(const [sender,recipient,allowed] of [[free,premium,[15]],[premium,free,durations]]){
   for(const duration of allowed){
    const before=Date.now(),r=await start(sender,recipient,duration);
    assert.equal(r.ok,true,'Allowed duration rejected: '+duration);
    const id=r.body;assert.match(id,/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i);
    const share={share:id};
    // Every identity, including the owner, must use RPCs for writes.
    // These requests target only the share created by this staging test.
    const directPath='/rest/v1/live_location_shares?id=eq.'+encodeURIComponent(id);
    for(const s of [null,sender,recipient,third]){
     for(const [method,body] of [['PATCH',JSON.stringify({latitude:33,longitude:44})],['DELETE',undefined]]){
      const denied=await call(directPath,s?.access_token,{method,body,headers:{Prefer:'return=minimal'}});
      assert.ok([401,403,404].includes(denied.status),'Direct GPS '+method+' must be denied');
     }
    }
    const owned=(await success('my_active_live_locations',sender)).find(x=>x.share_id===id);
    assert.ok(owned,'Sender recovery must include share');
    assert.equal(owned.recipient_id,recipient.user.id);
    const serverTime=Date.parse(r.date||''),expiry=Date.parse(owned.expires_at);
    assert.ok(Math.abs(expiry-(Number.isFinite(serverTime)?serverTime:before)-duration*60000)<30000,'Unexpected expiry');
    const initial=await success('read_live_location',recipient,share);
    assert.equal(initial.length,1);assert.equal(initial[0].latitude,null);assert.equal(initial[0].longitude,null);
    assert.equal((await success('read_live_location',third,share)).length,0);
    for(const s of [recipient,third]){
     assert.equal((await success('my_active_live_locations',s)).some(x=>x.share_id===id),false);
     assert.equal(await success('update_live_location',s,{...share,lat:1,lon:2,accuracy:5}),false);
     assert.equal(await success('stop_live_location',s,share),false);
    }
    for(const invalid of [{lat:91,lon:2},{lat:-91,lon:2},{lat:1,lon:181},{lat:1,lon:-181},{lat:null,lon:2},{lat:1,lon:null},{lat:1,lon:2,accuracy:-1},{lat:1,lon:2,accuracy:100001}]){
     const result=await rpc('update_live_location',sender,{...share,...invalid});
     assert.equal(result.ok,false,'Invalid coordinates or accuracy accepted');
     assert.match(result.body?.message||'',/Invalid location/i);
    }
    const unchanged=await success('read_live_location',recipient,share);
    assert.equal(unchanged[0].latitude,null,'Invalid fix must not mutate share');
    assert.equal(unchanged[0].longitude,null,'Invalid fix must not mutate share');
    assert.equal(await success('update_live_location',sender,{...share,lat:1,lon:2,accuracy:5}),true);
    for(const s of [sender,recipient]){
     const rows=await success('read_live_location',s,share);
     assert.equal(rows.length,1);assert.equal(rows[0].latitude,1);assert.equal(rows[0].longitude,2);
     assert.equal(Date.parse(rows[0].expires_at),expiry,'Updates must not extend expiry');
    }
    assert.equal((await success('read_live_location',third,share)).length,0);
    for(const [name,payload] of [['read_live_location',share],['update_live_location',{...share,lat:1,lon:2}],['stop_live_location',share],['my_active_live_locations',{}]]){
     assert.equal((await rpc(name,null,payload)).ok,false,'Anonymous '+name+' must be denied');
    }
    assert.equal(await success('stop_live_location',sender,share),true);
    assert.equal(await success('stop_live_location',sender,share),false,'Second stop must be harmless');
    assert.equal(await success('update_live_location',sender,{...share,lat:1,lon:2}),false);
    for(const s of [sender,recipient,third])assert.equal((await success('read_live_location',s,share)).length,0);
    assert.equal((await success('my_active_live_locations',sender)).some(x=>x.share_id===id),false);
   }
  }

  // A block revokes both directions permanently; unblocking is not renewed consent.
  // Never delete a pre-existing fixture block.
  await assertUnblocked();
  const oldShares=[];
  for(const [a,b] of [[free,premium],[premium,free]]){
   const r=await start(a,b,15);assert.equal(r.ok,true);
   const id=r.body;
   assert.equal(await success('update_live_location',a,{share:id,lat:3,lon:4,accuracy:5}),true);
   oldShares.push({a,b,id});
  }
  // Recheck immediately before the destructive block operation.
  await assertUnblocked();
  for(const s of sessions)assertOwnedActiveShares(await success('my_active_live_locations',s),new Set(oldShares.filter(x=>x.a===s).map(x=>x.id)));
  await withOwnedTestBlock({
   blockerId:free.user.id,blockedId:premium.user.id,
   create:()=>call('/rest/v1/user_blocks?select=blocker_id,blocked_id,created_at',free.access_token,{method:'POST',body:JSON.stringify({blocker_id:free.user.id,blocked_id:premium.user.id}),headers:{Prefer:'return=representation'}}),
   remove:stamp=>call(blockPath(free,premium)+'&created_at=eq.'+encodeURIComponent(stamp)+'&select=blocker_id,blocked_id,created_at',free.access_token,{method:'DELETE',headers:{Prefer:'return=representation'}}),
   exercise:async()=>{
   for(const {a,b,id} of oldShares){
    for(const s of [a,b])assert.deepEqual(await success('read_live_location',s,{share:id}),[]);
    assert.equal(await success('update_live_location',a,{share:id,lat:5,lon:6}),false);
    assert.equal((await success('my_active_live_locations',a)).some(x=>x.share_id===id),false,'Block must revoke recovery entry');
    assert.equal((await start(a,b,15)).ok,false,'Cannot start while blocked');
   }
   }
  });
  for(const {a,b,id} of oldShares){
   for(const s of [a,b])assert.deepEqual(await success('read_live_location',s,{share:id}),[],'Unblock must not restore old GPS');
   assert.equal(await success('update_live_location',a,{share:id,lat:5,lon:6}),false,'Unblock must not restore old GPS updates');
   assert.equal(await success('stop_live_location',a,{share:id}),false,'Block should already have revoked share');
   const fresh=await start(a,b,15);assert.equal(fresh.ok,true,'Fresh consent after unblock should work');
   assert.equal(await success('stop_live_location',a,{share:fresh.body}),true);
  }
 }finally{
  const cleanup=await Promise.allSettled(created.map(({s,id})=>stopAndVerifyOwnedShare({
   stop:()=>success('stop_live_location',s,{share:id}),
   read:()=>success('read_live_location',s,{share:id})
  })));
  await Promise.allSettled(sessions.map(s=>call('/auth/v1/logout?scope=local',s.access_token,{method:'POST'})));
  assert.equal(cleanup.filter(r=>r.status==='rejected').length,0,'Staging GPS cleanup failed');
 }
});
