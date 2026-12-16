import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cleanupConfig,runCleanup} from '../scripts/event-cover-cleanup.mjs';
const ref='abcdefghijklmnopqrst';
const token=(project=ref,role='service_role')=>'mock.'+Buffer.from(JSON.stringify({ref:project,role})).toString('base64url')+'.mock';
const env={ZAZIMO_STAGING_PROJECT_REF:ref,ZAZIMO_STAGING_URL:'https://'+ref+'.supabase.co',ZAZIMO_STAGING_SERVICE_ROLE_KEY:token()};
const enabled={...env,ZAZIMO_ALLOW_COVER_CLEANUP:'true',ZAZIMO_COVER_CLEANUP_BATCH:'2'};
const first='10000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000001.jpg';
const second='10000000-0000-4000-8000-000000000001/bbbbbbbb-0000-4000-8000-000000000001.jpg';
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
test('production, wrong host, wrong role, mismatched key and invalid batch fail closed',()=>{
 for(const bad of [
  {...env,ZAZIMO_STAGING_PROJECT_REF:'yurqbwylqbzuvpgdcyvv',ZAZIMO_STAGING_URL:'https://yurqbwylqbzuvpgdcyvv.supabase.co'},
  {...env,ZAZIMO_STAGING_URL:'https://'+ref+'.supabase.co.evil.example'},
  {...env,ZAZIMO_STAGING_SERVICE_ROLE_KEY:token(ref,'anon')},
  {...env,ZAZIMO_STAGING_SERVICE_ROLE_KEY:token('zyxwvutsrqponmlkjihg')},
  {...env,ZAZIMO_COVER_CLEANUP_BATCH:'101'},
  {...env,ZAZIMO_COVER_CLEANUP_BATCH:'0'},
  {...env,ZAZIMO_STAGING_URL:env.ZAZIMO_STAGING_URL+'/'},
 ]) assert.throws(()=>cleanupConfig(bad));
});
test('dry-run does not call even the mutating claim RPC',async()=>{
 assert.deepEqual(await runCleanup(env,()=>assert.fail('unexpected network')), {mode:'dry-run',claimed:0,deleteAccepted:0,batch:25});
});
test('claim first, then delete only validated paths in dedicated bucket',async()=>{
 const calls=[];
 const result=await runCleanup(enabled,async(url,options)=>{
  calls.push({url,method:options.method,body:JSON.parse(options.body),redirect:options.redirect});
  return calls.length===1?json([{path:first},{path:second}]):json([{name:first},{name:second}]);
 });
 assert.deepEqual(calls,[
  {url:env.ZAZIMO_STAGING_URL+'/rest/v1/rpc/claim_event_cover_cleanup',method:'POST',body:{batch_limit:2},redirect:'error'},
  {url:env.ZAZIMO_STAGING_URL+'/storage/v1/object/event-cover-photos',method:'DELETE',body:{prefixes:[first,second]},redirect:'error'}
 ]);
 assert.deepEqual(result,{mode:'apply',claimed:2,deleteAccepted:2,batch:2});
});
test('bad, duplicate, or over-limit claim never reaches DELETE',async()=>{
 for(const bad of [[{path:'../private.jpg'}],[{path:first},{path:first}],[{path:first},{path:second},{path:first}],{path:first},[{path:first.replace('.jpg','.png')}]]) {
  let calls=0;
  await assert.rejects(runCleanup(enabled,async()=>{calls++;return json(bad)}),/claim/i);
  assert.equal(calls,1);
 }
});
test('empty claim makes no storage request',async()=>{
 let calls=0;assert.equal((await runCleanup(enabled,async()=>{calls++;return json([])})).claimed,0);assert.equal(calls,1);
});
test('partial acknowledgement is not represented as full deletion',async()=>{
 let calls=0;const r=await runCleanup(enabled,async()=>++calls===1?json([{path:first},{path:second}]):json([{name:first}]));
 assert.equal(r.claimed,2);assert.equal(r.deleteAccepted,1);
});
test('failed claim or deletion never logs response body, secret or paths',async()=>{
 for(const failAt of [1,2]){
  let calls=0;
  await assert.rejects(runCleanup(enabled,async()=>++calls===failAt?json({secret:token(),path:first},503):json([{path:first}])),e=>e.message==='Cleanup HTTP failure (503); retry safely');
  assert.equal(calls,failAt);
 }
});
test('unrequested deletion acknowledgement is rejected',async()=>{
 let calls=0;await assert.rejects(runCleanup(enabled,async()=>++calls===1?json([{path:first}]):json([{name:second}])),/Unexpected deletion acknowledgement/);
});
