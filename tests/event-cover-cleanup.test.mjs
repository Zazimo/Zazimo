import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cleanupConfig,cleanup,MAX_CLEANUP_JSON_BYTES,CLEANUP_CALL_TIMEOUT_MS} from '../scripts/event-cover-cleanup.mjs';
const ref='aaaaaaaaaaaaaaaaaaaa',token=claims=>'header.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.signature';
const env={ZAZIMO_STAGING_PROJECT_REF:ref,ZAZIMO_STAGING_URL:'https://'+ref+'.supabase.co',ZAZIMO_ALLOW_STAGING_TESTS:'true',ZAZIMO_STAGING_SERVICE_ROLE_KEY:token({role:'service_role',ref})};
const path='10000000-0000-4000-8000-000000000001/11111111-0000-4000-8000-000000000001.jpg';
const fixture=(replies)=>{
 const calls=[];
 const request=async(url,o)=>{calls.push({url,method:o.method,body:JSON.parse(o.body),redirect:o.redirect});const r=replies.shift();if(r instanceof Error)throw r;return r instanceof Response?r:Response.json(r);};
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
 for(const source of ['now','wallNow']){
 const calls=[];let clock=0;
 const second=path.replace('11111111','22222222');
 const request=async(url,o)=>{
  calls.push({url,method:o.method});
  if(calls.length===1)return Response.json([{object_path:path},{object_path:second}]);
  // Model an ambiguous committed retirement response after the total deadline.
  clock=120001;
  return Response.json(true);
 };
 const result=await cleanup(cleanupConfig({...env,ZAZIMO_ALLOW_EVENT_COVER_CLEANUP:'true'},['--apply']),{request,[source]:()=>clock});
 assert.equal(result.deleteRequestsSucceeded,0);assert.equal(result.deferred,2);assert.equal(result.errors,1);assert.deepEqual(calls.map(x=>x.method),['POST','POST']);
 }
});
test('invalid overall budget is rejected before contacting staging',async()=>{
 for(const budgetMs of [0,120001,NaN])await assert.rejects(cleanup(cleanupConfig(env,[]),{budgetMs,request:()=>{throw Error('unexpected network');}}),/Invalid cleanup budget/);
});

const applyConfig=()=>cleanupConfig({...env,ZAZIMO_ALLOW_EVENT_COVER_CLEANUP:'true'},['--apply']);
function streamResponse(chunks,{headers,status=200,onPull=()=>{}}={}){
 let cancelled=0,pulls=0;
 const response=new Response(new ReadableStream({
  pull(controller){
   pulls++;onPull(pulls);
   if(chunks.length)controller.enqueue(chunks.shift());else controller.close();
  },
  cancel(){cancelled++;}
 },{highWaterMark:0}),{headers,status});
 return {response,cancelled:()=>cancelled,pulls:()=>pulls};
}
test('cleanup bounds actual decoded response bytes before any mutation',async()=>{
 for(const item of [
  streamResponse([new Uint8Array(1)],{headers:{'content-length':String(MAX_CLEANUP_JSON_BYTES+1)}}),
  streamResponse([new Uint8Array(MAX_CLEANUP_JSON_BYTES),new Uint8Array(1)]),
  streamResponse([Uint8Array.of(0xff),Uint8Array.of(0x20)])
 ]){
  const {request,calls}=fixture([item.response]);
  await assert.rejects(cleanup(applyConfig(),{request}));
  assert.equal(calls.length,1);
 }
});
test('oversized claim response cannot authorize physical deletion',async()=>{
 const item=streamResponse([new Uint8Array(MAX_CLEANUP_JSON_BYTES+1)]);
 const {request,calls}=fixture([[{object_path:path}],item.response]);
 const result=await cleanup(applyConfig(),{request});
 assert.equal(result.errors,1);assert.equal(result.claimed,0);
 assert.equal(result.deleteRequestsSucceeded,0);assert.equal(calls.length,2);
 assert.equal(item.cancelled(),1);
});
test('per-call dual-clock deadline rejects late claim headers and EOF before delete',async()=>{
 for(const source of ['now','wallNow'])for(const stage of ['headers','eof']){
  let clock=0,calls=0;
  const item=streamResponse([new TextEncoder().encode('true')],{onPull:n=>{if(stage==='eof'&&n===2)clock=CLEANUP_CALL_TIMEOUT_MS;}});
  const result=await cleanup(applyConfig(),{[source]:()=>clock,request:async()=>{
   if(++calls===1)return Response.json([{object_path:path}]);
   assert.equal(calls,2);
   if(stage==='headers')clock=CLEANUP_CALL_TIMEOUT_MS;
   return item.response;
  }});
  assert.equal(result.errors,1);assert.equal(result.claimed,0);assert.equal(result.deleteRequestsSucceeded,0);assert.equal(calls,2);
  if(stage==='headers'){assert.equal(item.pulls(),0);assert.equal(item.cancelled(),1);}
 }
});
test('unused non-success cleanup response is cancelled without reading',async()=>{
 const item=streamResponse([new TextEncoder().encode('error')],{status:503});
 const {request,calls}=fixture([[{object_path:path}],item.response]);
 const result=await cleanup(applyConfig(),{request});
 assert.equal(result.errors,1);assert.equal(result.claimed,0);assert.equal(calls.length,2);
 assert.equal(item.pulls(),0);assert.equal(item.cancelled(),1);
});
test('oversized Storage response remains an ambiguous delete, not a successful deletion',async()=>{
 const item=streamResponse([new Uint8Array(MAX_CLEANUP_JSON_BYTES+1)]);
 const {request,calls}=fixture([[{object_path:path}],true,item.response]);
 const result=await cleanup(applyConfig(),{request});
 assert.equal(result.claimed,1);assert.equal(result.errors,1);assert.equal(result.deleteRequestsSucceeded,0);
 assert.equal(calls.length,3);assert.equal(item.cancelled(),1);
});

test('imported cleanup cannot bypass staging validation or mutate dry-run consent',async()=>{
 const dry=cleanupConfig(env,[]);
 const apply=applyConfig();
 assert.ok(Object.isFrozen(dry));
 assert.ok(Object.isFrozen(apply));
 assert.throws(()=>{dry.apply=true;},TypeError);
 assert.throws(()=>{apply.url='https://yurqbwylqbzuvpgdcyvv.supabase.co';},TypeError);
 assert.throws(()=>{apply.key='other-token';},TypeError);
 assert.throws(()=>{apply.limit=101;},TypeError);
 let calls=0;
 const request=async()=>{calls++;return Response.json([]);};
 for(const forged of [null,{}, {...dry,apply:true}, {...apply}, {...apply,url:'https://yurqbwylqbzuvpgdcyvv.supabase.co'},new Proxy(apply,{})]){
  await assert.rejects(cleanup(forged,{request}),/Validated staging cleanup configuration required/);
 }
 assert.equal(calls,0);
 assert.equal((await cleanup(dry,{request})).dryRun,true);
 assert.equal(calls,1);
});

test('cleanup settles when the transport or response stream ignores the deadline',async()=>{
 for(const phase of ['fetch','body']){
  for(const stopAt of [1,2,3]){
   let calls=0,canceled=false,release;
   const pendingResponse=new Response(new ReadableStream({
    pull(){return new Promise(()=>{});},
    cancel(){canceled=true;return new Promise(()=>{});}
   },{highWaterMark:0}));
   const payloads=[[{object_path:path}],true,[]];
   const request=async()=>{
    const n=++calls;
    if(n!==stopAt)return Response.json(payloads[n-1]);
    if(phase==='body')return pendingResponse;
    return new Promise(resolve=>{release=()=>resolve(pendingResponse);});
   };
   // Keep the event loop alive: AbortSignal.timeout itself is unref'ed in Node.
   let watchdog;
   const outcome=cleanup(applyConfig(),{request,budgetMs:30}).then(result=>({result}),error=>({error}));
   try{
    const settled=await Promise.race([outcome,new Promise((_,reject)=>{watchdog=setTimeout(()=>reject(Error('cleanup deadline did not settle')),2000);})]);
    assert.equal(calls,stopAt);
    if(stopAt===1)assert.ok(settled.error instanceof Error);
    else{
     assert.equal(settled.result.errors,1);
     assert.equal(settled.result.claimed,stopAt===3?1:0);
     assert.equal(settled.result.deleteRequestsSucceeded,0);
    }
    if(phase==='fetch'){assert.equal(typeof release,'function');release();await new Promise(resolve=>setImmediate(resolve));}
    assert.equal(canceled,true);
   }finally{clearTimeout(watchdog);}
  }
 }
});
