import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cleanupConfig,cleanup} from '../scripts/event-cover-cleanup.mjs';
const ref='aaaaaaaaaaaaaaaaaaaa',token=claims=>'header.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.signature';
const env={ZAZIMO_STAGING_PROJECT_REF:ref,ZAZIMO_STAGING_URL:'https://'+ref+'.supabase.co',ZAZIMO_ALLOW_STAGING_TESTS:'true',ZAZIMO_STAGING_SERVICE_ROLE_KEY:token({role:'service_role',ref})};
const path='10000000-0000-4000-8000-000000000001/11111111-0000-4000-8000-000000000001.jpg';
const fixture=(replies)=>{
 const calls=[];
 const request=async(url,o)=>{calls.push({url,method:o.method,body:JSON.parse(o.body),redirect:o.redirect});const r=replies.shift();if(r instanceof Error)throw r;return {ok:true,json:async()=>r};};
 return {request,calls};
};
test('production, mismatched token, redirects and missing apply opt-in are rejected',()=>{
 assert.throws(()=>cleanupConfig({...env,ZAZIMO_STAGING_PROJECT_REF:'yurqbwylqbzuvpgdcyvv',ZAZIMO_STAGING_URL:'https://yurqbwylqbzuvpgdcyvv.supabase.co'},[]));
 assert.throws(()=>cleanupConfig({...env,ZAZIMO_STAGING_SERVICE_ROLE_KEY:token({role:'service_role',ref:'bbbbbbbbbbbbbbbbbbbb'})},[]));
 assert.throws(()=>cleanupConfig({...env,ZAZIMO_STAGING_URL:env.ZAZIMO_STAGING_URL+'/evil'},[]));
 assert.throws(()=>cleanupConfig(env,['--apply']));
 assert.throws(()=>cleanupConfig({...env,ZAZIMO_EVENT_COVER_CLEANUP_LIMIT:'101'},[]));
});
test('default dry-run discovers candidates without retirement or delete',async()=>{
 const {request,calls}=fixture([[{object_path:path}]]);
 const result=await cleanup(cleanupConfig(env,[]),{request});
 assert.deepEqual(result,{dryRun:true,candidates:1,claimed:0,skipped:0,deleteRequestsSucceeded:0,errors:0,deferred:0});
 assert.equal(calls.length,1);assert.equal(calls[0].redirect,'error');
});
test('successful apply claims before requesting Storage deletion',async()=>{
 const {request,calls}=fixture([[{object_path:path}],true,[]]);
 const result=await cleanup(cleanupConfig({...env,ZAZIMO_ALLOW_EVENT_COVER_CLEANUP:'true'},['--apply']),{request});
 assert.equal(result.deleteRequestsSucceeded,1);
 assert.deepEqual(calls.map(c=>c.method),['POST','POST','DELETE']);
 assert.deepEqual(calls[2].body,{prefixes:[path]});
});
test('no physical deletion after denied or ambiguous claim',async()=>{
 for(const value of [false,null,[],new Error('lost response')]){
  const {request,calls}=fixture([[{object_path:path}],value]);
  const result=await cleanup(cleanupConfig({...env,ZAZIMO_ALLOW_EVENT_COVER_CLEANUP:'true'},['--apply']),{request});
  assert.equal(result.deleteRequestsSucceeded,0);assert.equal(calls.length,2);
 }
});
test('malformed, duplicate or unbounded candidates abort before mutation',async()=>{
 for(const candidates of [[{object_path:'../avatars/x'}],[{object_path:path},{object_path:path}],[{object_path:path},{object_path:path.replace('11111111','22222222')}]]){
  const {request,calls}=fixture([candidates]);
  await assert.rejects(cleanup(cleanupConfig({...env,ZAZIMO_ALLOW_EVENT_COVER_CLEANUP:'true',ZAZIMO_EVENT_COVER_CLEANUP_LIMIT:'1'},['--apply']),{request}));
  assert.equal(calls.length,1);
 }
});
test('failed Storage deletion is recorded without retrying unclaimed paths',async()=>{
 const {request,calls}=fixture([[{object_path:path}],true,new Error('lost delete response')]);
 const result=await cleanup(cleanupConfig({...env,ZAZIMO_ALLOW_EVENT_COVER_CLEANUP:'true'},['--apply']),{request});
 assert.equal(result.claimed,1);assert.equal(result.errors,1);assert.equal(result.deleteRequestsSucceeded,0);assert.equal(calls.length,3);
});

test('shared budget stops new claims and physical deletion after a slow claim response',async()=>{
 const calls=[];
 const second=path.replace('11111111','22222222');
 const request=async(url,o)=>{
  calls.push({url,method:o.method});
  if(calls.length===1)return {ok:true,json:async()=>[{object_path:path},{object_path:second}]};
  // Model an ambiguous committed retirement response after the total deadline.
  await new Promise(resolve=>setTimeout(resolve,35));
  return {ok:true,json:async()=>true};
 };
 const result=await cleanup(cleanupConfig({...env,ZAZIMO_ALLOW_EVENT_COVER_CLEANUP:'true'},['--apply']),{request,budgetMs:20});
 assert.equal(result.deleteRequestsSucceeded,0);assert.equal(result.deferred,2);assert.equal(result.errors,1);assert.deepEqual(calls.map(x=>x.method),['POST','POST']);
});
test('invalid overall budget is rejected before contacting staging',async()=>{
 for(const budgetMs of [0,120001,NaN])await assert.rejects(cleanup(cleanupConfig(env,[]),{budgetMs,request:()=>{throw Error('unexpected network');}}),/Invalid cleanup budget/);
});
