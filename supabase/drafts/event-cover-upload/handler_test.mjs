import assert from "node:assert/strict";
import jpeg from "npm:jpeg-js@0.4.4";
import {assertCoverFreshness,withOwnedCoverBlock} from "../../../tests/integration/event-cover-fixture.mjs";
import {createHandler,canonicalizeJpeg,inspectJpeg,MAX_BYTES,MAX_SIDE,MAX_UPLOAD_JSON_BYTES} from "./handler.mjs";
const event='10000000-0000-4000-8000-000000000001',user='00000000-0000-4000-8000-000000000001',path=event+'/aaaaaaaa-0000-4000-8000-000000000001.jpg';
const baseUrl='https://aaaaaaaaaaaaaaaaaaaa.supabase.co',origin='https://beta.example.invalid';
const makeJpeg=(width=8,height=4)=>{
 const data=new Uint8Array(width*height*4);
 for(let i=0;i<data.length;i+=4){data[i]=i%255;data[i+1]=(i*7)%255;data[i+2]=180;data[i+3]=255;}
 return Uint8Array.from(jpeg.encode({width,height,data},80).data);
};
const valid=makeJpeg();
function fixture({auth={id:user,role:'authenticated'},authStatus=200,reservation=path,storageStatus=200,codec=jpeg,bodyTimeoutMs,requestTimeoutMs,onCall,now,wallNow,respond}={}){
 const calls=[];
 const handler=createHandler({baseUrl,anonKey:'synthetic-anon',serviceKey:'synthetic-service',origins:[origin],codec,bodyTimeoutMs,requestTimeoutMs,now,wallNow,request:async(url,opt)=>{
  calls.push({url,opt});assert.equal(opt.redirect,'error');
  if(onCall)await onCall(url,opt,calls.length);
  const override=respond?.(calls.length);
  if(override)return override;
  if(url.endsWith('/auth/v1/user'))return Response.json(auth,{status:authStatus});
  if(url.endsWith('/reserve_event_cover_upload'))return Response.json(reservation);
  if(url.includes('/storage/v1/object/'))return Response.json({ok:true},{status:storageStatus});
  throw Error('unexpected endpoint');
 }});
 const send=(body=valid,headers={})=>handler(new Request('https://gateway.invalid/',{method:'POST',headers:{origin,authorization:'Bearer synthetic-user','x-event-id':event,'content-type':'image/jpeg',...headers},body}));
 return {calls,send,handler};
}
Deno.test('actual codec validates and strips APP1 and comment metadata',()=>{
 const secret=new TextEncoder().encode('private-metadata');
 const app=new Uint8Array([255,225,0,16,69,120,105,102,0,0,73,73,42,0,0,0,0,0]);
 const comment=new Uint8Array([255,254,0,secret.length+2,...secret]);
 const input=new Uint8Array([255,216,...app,...comment,...valid.subarray(2)]);
 assert.equal(inspectJpeg(input).metadata,true);
 const clean=canonicalizeJpeg(input,jpeg);
 assert.deepEqual(inspectJpeg(clean),{width:8,height:4,metadata:false});
 assert.equal(new TextDecoder().decode(clean).includes('private-metadata'),false);
 assert.equal(jpeg.decode(clean,{useTArray:true,tolerantDecoding:false}).width,8);
});
Deno.test('strict invalid, excessive dimensions and trailing data rejection',()=>{
 for(const bad of [new Uint8Array([60,104,116,109,108,62]),valid.subarray(0,valid.length-2),new Uint8Array([...valid,1]),makeJpeg(MAX_SIDE+1,1)]){
  assert.throws(()=>canonicalizeJpeg(bad,jpeg));
 }
});
Deno.test('real gateway success only stores canonical bytes under reserved path',async()=>{
 const {calls,send}=fixture();const r=await send(valid,{'cache-control':'public, max-age=86400'});assert.equal(r.status,201);assert.deepEqual(await r.json(),{object_path:path});
 assert.equal(calls.length,3);assert.equal(calls[0].opt.headers.Authorization,'Bearer synthetic-user');
 assert.equal(calls[0].opt.headers.apikey,'synthetic-anon');assert.equal(calls[0].opt.headers['Cache-Control'],'no-cache, no-store');
 assert.deepEqual(JSON.parse(calls[1].opt.body),{p_user_id:user,p_event_id:event});
 assert.equal(calls[1].opt.headers.Authorization,'Bearer synthetic-service');
 assert.equal(calls[2].url,baseUrl+'/storage/v1/object/event-cover-photos/'+path);
 assert.equal(calls[2].opt.headers['x-upsert'],'false');assert.equal(calls[2].opt.headers['Cache-Control'],'private, no-store');assert.equal(inspectJpeg(calls[2].opt.body).metadata,false);
 assert.equal(r.headers.get('access-control-allow-origin'),origin);assert.equal(r.headers.get('cache-control'),'no-store');
});
Deno.test('anonymous, invalid token, foreign origin and wrong media cannot reserve or upload',async()=>{
 for(const [options,headers,expected,count] of [
  [{},{authorization:''},401,0],
  [{authStatus:401},{},401,1],
  [{auth:{id:user,role:'authenticated',is_anonymous:true}},{},401,1],
  ...[null,{id:[user],role:'authenticated'},{id:user,role:['authenticated']},
      {id:user,role:'authenticated',is_anonymous:'true'},{id:user,role:'authenticated',is_anonymous:null}].map(auth=>[{auth},{},401,1]),
  [{},{origin:'https://wrong.invalid'},403,0],
  [{},{'content-type':'text/html'},415,0],
  [{},{'content-encoding':'gzip'},415,0],
  [{},{'x-event-id':'../other'},400,0],
  [{},{'content-length':String(MAX_BYTES+1)},413,0],
 ]){
  const {calls,send}=fixture(options);assert.equal((await send(valid,headers)).status,expected);assert.equal(calls.length,count);
 }
});
Deno.test('ownership/quota denial and wrong server path prevent storage access',async()=>{
 for(const [reservation,status] of [[null,403],['../../avatars/x',503],[path.replace(event,'10000000-0000-4000-8000-000000000002'),503]]){
  const {calls,send}=fixture({reservation});assert.equal((await send()).status,status);assert.equal(calls.length,2);
 }
});
Deno.test('invalid JPEG and oversized actual stream cannot reach storage',async()=>{
 const f=fixture();assert.equal((await f.send(new Uint8Array([1,2,3]))).status,422);assert.equal(f.calls.length,2);
 const big=fixture();assert.equal((await big.send(new Uint8Array(MAX_BYTES+1))).status,413);assert.equal(big.calls.length,2);
});
Deno.test('CORS preflight never reserves, and storage failure never returns a path',async()=>{
 const f=fixture({storageStatus:500});
 const options=await f.handler(new Request('https://gateway.invalid/',{method:'OPTIONS',headers:{origin}}));assert.equal(options.status,204);assert.equal(f.calls.length,0);
 const r=await f.send();assert.equal(r.status,503);assert.equal((await r.json()).object_path,undefined);
});
Deno.test('maximum-size real JPEG benchmark (informational, hosted Edge budget still unverified)',()=>{
 const data=makeJpeg(MAX_SIDE,MAX_SIDE),started=performance.now();
 const output=canonicalizeJpeg(data,jpeg);assert.equal(inspectJpeg(output).width,MAX_SIDE);
 console.log('Local canonicalization milliseconds:',Math.round(performance.now()-started));
});

import {COVER_JPEG_BASE64} from '../../../tests/integration/event-cover-fixture.mjs';
Deno.test('shared staging JPEG fixture is fully decodable',()=>{
 const bytes=Uint8Array.from(atob(COVER_JPEG_BASE64),c=>c.charCodeAt(0));
 assert.deepEqual(inspectJpeg(canonicalizeJpeg(bytes,jpeg)),{width:8,height:4,metadata:false});
});

function streamRequest(body,headers={},signal){
 return new Request('https://gateway.invalid/',{method:'POST',headers:{origin,authorization:'Bearer synthetic-user','x-event-id':event,'content-type':'image/jpeg',...headers},body,signal});
}
Deno.test('stalled authenticated upload is canceled with 408, no Storage write',async()=>{
 const f=fixture({bodyTimeoutMs:30});let canceled=false;
 const body=new ReadableStream({start(c){c.enqueue(valid.subarray(0,8));},cancel(){canceled=true;}});
 const r=await f.handler(streamRequest(body));
 assert.equal(r.status,408);assert.equal((await r.json()).message,'upload_timeout');
 assert.equal(canceled,true);assert.equal(f.calls.length,2);
});
Deno.test('abort and stream error fail without decoding or Storage writes',async()=>{
 const controller=new AbortController();let canceled=false;
 const f=fixture({bodyTimeoutMs:1000,codec:{decode(){assert.fail('aborted stream decoded');}}});
 const body=new ReadableStream({start(c){c.enqueue(valid.subarray(0,2));},cancel(){canceled=true;}});
 const response=f.handler(streamRequest(body,{},controller.signal));
 // Allow mocked authentication/reservation and body read to start.
 await new Promise(resolve=>setTimeout(resolve,10));controller.abort();
 const r=await response;assert.equal(r.status,400);assert.equal((await r.json()).message,'upload_interrupted');assert.equal(canceled,true);assert.equal(f.calls.length,2);
 const broken=fixture();const bad=new ReadableStream({start(c){c.error(Error('broken input'));}});
 const failed=await broken.handler(streamRequest(bad));assert.equal(failed.status,400);assert.equal(broken.calls.length,2);
});
Deno.test('chunked valid JPEG and declared length boundaries',async()=>{
 for(const delta of [0,-1,1]){
  const f=fixture();let pos=0;
  const body=new ReadableStream({pull(c){if(pos===valid.length)c.close();else c.enqueue(valid.subarray(pos,++pos));}});
  const r=await f.handler(streamRequest(body,{'content-length':String(valid.length+delta)}));
  assert.equal(r.status,delta===0?201:400);assert.equal(f.calls.length,delta===0?3:2);await r.body?.cancel();
 }
});
Deno.test('timeout cancels even if underlying stream cancel never settles',async()=>{
 // The cancellation promise itself must not extend the request lifetime.
 const f=fixture({bodyTimeoutMs:25});let canceled=false;
 const body=new ReadableStream({cancel(){canceled=true;return new Promise(()=>{});}});
 const r=await f.handler(streamRequest(body));
 assert.equal(r.status,408);assert.equal(canceled,true);assert.equal(f.calls.length,2);await r.body?.cancel();
});

Deno.test('already disconnected request does not authenticate or reserve',async()=>{
 const controller=new AbortController();controller.abort();
 const f=fixture();const r=await f.handler(streamRequest(valid,{},controller.signal));
 assert.equal(r.status,400);assert.equal((await r.json()).message,'upload_interrupted');
 assert.equal(f.calls.length,0);
});
Deno.test('disconnect during Auth or reservation never reaches subsequent endpoints',async()=>{
 for(const cancelAt of [1,2]){
  const controller=new AbortController();
  const f=fixture({onCall:async(_url,opt,n)=>{
   if(n===cancelAt){controller.abort();assert.equal(opt.signal.aborted,true);}
  }});
  const r=await f.handler(streamRequest(valid,{},controller.signal));
  assert.equal(r.status,400);assert.equal(f.calls.length,cancelAt);
 }
});
Deno.test('disconnect during canonicalization does not write Storage',async()=>{
 const controller=new AbortController();
 const codec={decode(...args){const result=jpeg.decode(...args);controller.abort();return result;},encode:jpeg.encode};
 const f=fixture({codec});
 const r=await f.handler(streamRequest(valid,{},controller.signal));
 assert.equal(r.status,400);assert.equal(f.calls.length,2);
});
Deno.test('overall request timeout cancels upstream fetch without further calls',async()=>{
 const f=fixture({requestTimeoutMs:30,onCall:async(_url,opt)=>{
  await new Promise((resolve,reject)=>{
   if(opt.signal.aborted){reject(opt.signal.reason);return;}
   opt.signal.addEventListener('abort',()=>reject(opt.signal.reason),{once:true});
  });
 }});
 const r=await f.send();assert.equal(r.status,408);
 assert.equal((await r.json()).message,'upload_timeout');assert.equal(f.calls.length,1);
});
Deno.test('overall timeout also cancels body before separate body timeout',async()=>{
 let canceled=false;
 const f=fixture({bodyTimeoutMs:1000,requestTimeoutMs:50});
 const body=new ReadableStream({start(c){c.enqueue(valid.subarray(0,8));},cancel(){canceled=true;}});
 const r=await f.handler(streamRequest(body));assert.equal(r.status,408);
 assert.equal(canceled,true);assert.equal(f.calls.length,2);
});

Deno.test('disconnect during Auth or reservation JSON parsing fails closed',async()=>{
 for(const stopAt of [1,2]){
  const controller=new AbortController();let calls=0;
  const request=async()=>{
   const n=++calls;
   // Model a response stream whose read finishes after disconnect.
   if(n!==stopAt)return Response.json({id:user,role:'authenticated'});
   return new Response(new ReadableStream({pull(c){
    controller.abort();c.enqueue(new TextEncoder().encode('null'));c.close();
   }}));
  };
  const handler=createHandler({baseUrl,anonKey:'synthetic-anon',serviceKey:'synthetic-service',origins:[origin],codec:{decode(){assert.fail('aborted request decoded');}},request});
  const r=await handler(streamRequest(valid,{},controller.signal));
  assert.equal(r.status,400);assert.equal(calls,stopAt);
  assert.deepEqual(await r.json(),{message:'upload_interrupted'});
 }
});

Deno.test('elapsed synchronous codec budget cannot dispatch a Storage write before timer fires',async()=>{
 for(const clock of ['now','wallNow'])for(const fail of [false,true]){
  let tick=0;
  const codec={decode(...args){const result=jpeg.decode(...args);tick=30000;if(fail)throw Error('codec failed after deadline');return result;},encode:jpeg.encode};
  const f=fixture({codec,[clock]:()=>tick});
  const r=await f.send();assert.equal(r.status,408);assert.deepEqual(await r.json(),{message:'upload_timeout'});assert.equal(f.calls.length,2);
  assert.equal(f.calls[1].opt.signal.aborted,false,'elapsed deadline checked even before timeout signal');
 }
});
Deno.test('elapsed budget after Storage response never returns a successful path',async()=>{
 for(const clock of ['now','wallNow']){
 let tick=0;
 const f=fixture({[clock]:()=>tick,onCall:(_url,_opt,n)=>{if(n===3)tick=30000;}});
 const r=await f.send();assert.equal(r.status,408);assert.deepEqual(await r.json(),{message:'upload_timeout'});assert.equal(f.calls.length,3);
 }
});

Deno.test('oversized upstream Auth or reservation streams fail closed and cancel',async()=>{
 for(const stage of [1,2]){
  let canceled=false,sent=0;
  const f=fixture({respond:n=>n===stage?new Response(new ReadableStream({
   pull(c){sent++;c.enqueue(new Uint8Array(MAX_UPLOAD_JSON_BYTES/2+1));},
   cancel(){canceled=true;}
  })):null});
  const r=await f.send();assert.equal(r.status,503);assert.deepEqual(await r.json(),{message:'upload_unavailable'});
  assert.equal(f.calls.length,stage);assert.equal(canceled,true);assert.ok(sent>=2);
 }
});
Deno.test('upstream JSON byte boundary and malformed responses cannot bypass upload guard',async()=>{
 const auth=JSON.stringify({id:user,role:'authenticated'});
 const exact=auth+' '.repeat(MAX_UPLOAD_JSON_BYTES-auth.length);
 const good=fixture({respond:n=>n===1?new Response(exact):null});
 assert.equal((await good.send()).status,201);assert.equal(good.calls.length,3);
 for(const stage of [1,2]){
  for(const kind of ['declared','utf8','missing','json']){
   let canceled=false;
   const f=fixture({respond:n=>{
    if(n!==stage)return null;
    if(kind==='declared')return new Response(new ReadableStream({cancel(){canceled=true;}}),{headers:{'content-length':String(MAX_UPLOAD_JSON_BYTES+1)}});
    if(kind==='utf8')return new Response(new Uint8Array([34,255,34]));
    if(kind==='missing')return new Response(null);
    return new Response('{');
   }});
   const r=await f.send();assert.equal(r.status,503);assert.deepEqual(await r.json(),{message:'upload_unavailable'});assert.equal(f.calls.length,stage);
   if(kind==='declared')assert.equal(canceled,true);
  }
 }
});

Deno.test('unused upstream error, late and successful Storage response bodies are canceled without waiting',async()=>{
 for(const [stage,status,late,expected] of [
  [1,401,false,401],[1,500,false,503],[2,500,false,503],[3,500,false,503],
  [1,200,true,408],[2,200,true,408],[3,200,true,408],[3,200,false,201]
 ]){
  let canceled=false,pulls=0,tick=0;
  const f=fixture({now:()=>tick,respond:n=>{
   if(n!==stage)return null;
   if(late)tick=30000;
   return new Response(new ReadableStream({
    pull(){pulls++;},
    cancel(){canceled=true;return new Promise(()=>{});}
   },{highWaterMark:0}),{status});
  }});
  const r=await f.send();
  assert.equal(r.status,expected);assert.equal(f.calls.length,stage);
  assert.equal(canceled,true);assert.equal(pulls,0);
  const payload=await r.json();
  assert.equal(payload.object_path,expected===201?path:undefined);
 }
});

Deno.test('dual-clock body deadline applies even when immediate reads delay timer delivery',async()=>{
 for(const clock of ['now','wallNow'])for(const lateAt of ['chunk','eof']){
  for(const [initial,step,expected] of [[0,999,201],[0,1000,408],[29500,499,201],[29500,500,408]]){
   let tick=0,pulls=0,canceled=false;
   const f=fixture({bodyTimeoutMs:1000,[clock]:()=>tick,onCall:(_url,_opt,n)=>{if(n===2)tick=initial;}});
   const body=new ReadableStream({
    pull(controller){
     pulls++;
     if(pulls===1){
      if(lateAt==='chunk')tick=initial+step;
      controller.enqueue(valid);
     }else{
      if(lateAt==='eof')tick=initial+step;
      controller.close();
     }
    },
    cancel(){canceled=true;}
   },{highWaterMark:0});
   const r=await f.handler(streamRequest(body));
   assert.equal(r.status,expected,lateAt+' '+initial+' '+step);
   assert.equal(f.calls.length,expected===201?3:2);
   assert.deepEqual(await r.json(),expected===201?{object_path:path}:{message:'upload_timeout'});
   if(expected===408&&lateAt==='chunk'){assert.equal(pulls,1);assert.equal(canceled,true);}
  }
 }
});

Deno.test('deadline between upstream headers and JSON reader discards unread body',async()=>{
 for(const stopAt of [1,2]){
  let expired=false,checks=0,pulls=0,canceled=false;
  const f=fixture({now:()=>expired&&++checks>=2?30000:0,respond(n){
   if(n!==stopAt)return;
   expired=true;
   return new Response(new ReadableStream({
    pull(c){pulls++;c.enqueue(new TextEncoder().encode(JSON.stringify(n===1?{id:user,role:'authenticated'}:path)));c.close();},
    cancel(){canceled=true;}
   },{highWaterMark:0}));
  }});
  const response=await f.send();
  assert.equal(response.status,408);assert.equal(f.calls.length,stopAt);
  assert.equal(pulls,0);assert.equal(canceled,true);
  assert.deepEqual(await response.json(),{message:'upload_timeout'});
 }
});

Deno.test('noncooperative upload upstream fetch and JSON streams settle on caller abort',async()=>{
 for(const [phase,stopAt] of [['fetch',1],['fetch',2],['fetch',3],['body',1],['body',2]]){
  const controller=new AbortController();let canceled=false,release,entered;
  const ready=new Promise(resolve=>{entered=resolve;});
  const f=fixture({respond(n){
   if(n!==stopAt)return;
   const response=new Response(new ReadableStream({
    pull(){entered();return new Promise(()=>{});},
    cancel(){canceled=true;return new Promise(()=>{});}
   },{highWaterMark:0}));
   if(phase==='body')return response;
   return new Promise(resolve=>{release=()=>resolve(response);entered();});
  }});
  const pending=f.handler(streamRequest(valid,{},controller.signal));
  await ready;controller.abort();
  let timer;
  try{
   const response=await Promise.race([pending,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('abort did not settle')),1000);})]);
   assert.equal(response.status,400);assert.deepEqual(await response.json(),{message:'upload_interrupted'});
   assert.equal(f.calls.length,stopAt);
   if(phase==='fetch'){release();await new Promise(resolve=>setTimeout(resolve,0));}
   assert.equal(canceled,true);assert.equal(f.calls.length,stopAt);
  }finally{clearTimeout(timer);}
 }
});

Deno.test('imported upload factory refuses production before any upstream operation',()=>{
 let calls=0;
 const request=async()=>{calls++;throw Error('unexpected network');};
 for(const baseUrl of ['https://yurqbwylqbzuvpgdcyvv.supabase.co','https://yurqbwylqbzuvpgdcyvv.supabase.co/','https://aaaaaaaaaaaaaaaaaaaa.supabase.co@evil.invalid']){
  assert.throws(()=>createHandler({baseUrl,anonKey:'synthetic-anon',serviceKey:'synthetic-service',origins:[origin],codec:jpeg,request}),/Independent event cover staging project required/);
 }
 assert.equal(calls,0);
});

Deno.test('shared local and hosted signed-cover cache gate rejects freshness beyond token',()=>{
 const at=Date.UTC(2030,0,1),exp=at/1000+60;
 const headers=values=>new Headers({date:new Date(at).toUTCString(),...values});
 assert.doesNotThrow(()=>assertCoverFreshness(headers({expires:new Date(at+60000).toUTCString()}),exp));
 assert.doesNotThrow(()=>assertCoverFreshness(headers({'cache-control':'max-age=60'}),exp));
 assert.doesNotThrow(()=>assertCoverFreshness(headers({'cache-control':'private, no-store'}),exp));
 assert.throws(()=>assertCoverFreshness(headers({expires:new Date(at+86400000).toUTCString()}),exp),/HTTP expiry/);
 assert.throws(()=>assertCoverFreshness(headers({expires:'not-a-date'}),exp),/HTTP expiry/);
 assert.throws(()=>assertCoverFreshness(headers({'cache-control':'max-age=86400'}),exp),/cache freshness/);
 assert.throws(()=>assertCoverFreshness(headers({'cache-control':'max-age=60, s-maxage=86400'}),exp),/cache freshness/);
 assert.throws(()=>assertCoverFreshness(headers({}),exp),/explicit cache freshness/);
});

Deno.test('signed-cover gate fails closed on qualified, ambiguous or stale cache reuse',()=>{
 const at=Date.UTC(2030,0,1),exp=at/1000+60;
 const headers=values=>new Headers({date:new Date(at).toUTCString(),...values});
 for(const cache of ['no-cache="Set-Cookie", max-age=86400','x-note="no-store", max-age=86400',
  'max-age=0, stale-if-error=86400','max-age=60, stale-while-revalidate=30',
  'max-age=1, max-age=86400','max-age=60oops','max-age=-1','private, public, max-age=0',
  'no-cache=1','max-age=9007199254740992']){
  assert.throws(()=>assertCoverFreshness(headers({'cache-control':cache}),exp),/cache|Cache/);
 }
 assert.throws(()=>assertCoverFreshness(headers({'cache-control':'max-age=0',date:'invalid'}),exp),/HTTP Date/);
 for(const cache of ['private, max-age=0, must-revalidate','MAX-AGE="60", s-maxage=0',
  'no-cache','no-store','max-age=0, stale-if-error=0']){
  assert.doesNotThrow(()=>assertCoverFreshness(headers({'cache-control':cache}),exp));
 }
});


Deno.test('hosted block fixture deletes only its confirmed exact row, even on assertion failure',async()=>{
 const blocker='10000000-0000-4000-8000-000000000001',blocked='20000000-0000-4000-8000-000000000002',stamp='2026-12-23T12:34:56.123456+00:00';
 const row={blocker_id:blocker,blocked_id:blocked,created_at:stamp};
 for(const failExercise of [false,true]){
  const calls=[];let exercised=0;
  const call=async(path,token,opt={})=>{
   assert.equal(token,'fixture-token');
   const u=new URL(path,'https://fixture.invalid'),method=opt.method||'GET';calls.push(method);
   if(method==='POST'){assert.deepEqual(JSON.parse(opt.body),{blocker_id:blocker,blocked_id:blocked});return Response.json([row],{status:201});}
   assert.equal(u.searchParams.get('blocker_id'),'eq.'+blocker);assert.equal(u.searchParams.get('blocked_id'),'eq.'+blocked);
   if(method==='DELETE'){
    assert.equal(u.searchParams.get('created_at'),'eq.'+stamp);
    assert.equal(opt.headers.Prefer,'return=representation');
    return Response.json([row]);
   }
   return Response.json([]);
  };
  const pending=withOwnedCoverBlock({call,blocker,blocked,token:'fixture-token'},async()=>{exercised++;if(failExercise)throw Error('fixture assertion failed');return 'ok';});
  if(failExercise)await assert.rejects(pending,/fixture assertion failed/);else assert.equal(await pending,'ok');
  assert.equal(exercised,1);assert.deepEqual(calls,['GET','POST','DELETE','GET']);
 }
});

Deno.test('hosted block fixture never deletes on pre-existing, rejected, lost or malformed insert response',async()=>{
 const blocker='10000000-0000-4000-8000-000000000001',blocked='20000000-0000-4000-8000-000000000002',stamp='2026-12-23T12:34:56.123456+00:00';
 const row={blocker_id:blocker,blocked_id:blocked,created_at:stamp};
 for(const scenario of ['preexisting','conflict','lost','missing_stamp','wrong_pair']){
  const calls=[];
  const call=async(_path,_token,opt={})=>{
   const method=opt.method||'GET';calls.push(method);
   if(method==='GET')return Response.json(scenario==='preexisting'?[row]:[]);
   assert.equal(method,'POST');
   if(scenario==='conflict')return Response.json({message:'conflict'},{status:409});
   if(scenario==='lost')throw Error('connection lost after dispatch');
   return Response.json([{...row,...(scenario==='missing_stamp'?{created_at:null}:{blocker_id:blocked})}],{status:201});
  };
  await assert.rejects(withOwnedCoverBlock({call,blocker,blocked,token:'fixture-token'},()=>assert.fail('Unconfirmed insert used')),/Pre-existing synthetic block|cleanup withheld/);
  assert.deepEqual(calls,scenario==='preexisting'?['GET']:['GET','POST']);
 }
});

Deno.test('hosted block fixture does not delete a replacement row after its own block disappears',async()=>{
 const blocker='10000000-0000-4000-8000-000000000001',blocked='20000000-0000-4000-8000-000000000002',stamp='2026-12-23T12:34:56.123456+00:00';
 const row={blocker_id:blocker,blocked_id:blocked,created_at:stamp};const calls=[];
 const call=async(path,_token,opt={})=>{
  const method=opt.method||'GET';calls.push(method);
  if(method==='GET')return Response.json([]);
  if(method==='POST')return Response.json([row],{status:201});
  assert.equal(method,'DELETE');
  assert.equal(new URL(path,'https://fixture.invalid').searchParams.get('created_at'),'eq.'+stamp);
  // A concurrent replacement has a different created_at; exact DELETE matches zero.
  return Response.json([]);
 };
 await assert.rejects(withOwnedCoverBlock({call,blocker,blocked,token:'fixture-token'},async()=>{}),/no broader deletion attempted/);
 assert.deepEqual(calls,['GET','POST','DELETE']);
});

Deno.test('final Storage response disposal cannot hand off a path after deadline or caller abort',async()=>{
 for(const [kind,status,message] of [['elapsed',408,'upload_timeout'],['abort',400,'upload_interrupted'],['normal',201,null]]){
  const controller=new AbortController();let tick=0,canceled=false;
  const f=fixture({now:()=>tick,respond:n=>n===3?new Response(new ReadableStream({
   cancel(){canceled=true;if(kind==='elapsed')tick=30000;if(kind==='abort')controller.abort();}
  },{highWaterMark:0})):null});
  const r=await f.handler(streamRequest(valid,{},controller.signal));
  assert.equal(r.status,status,kind);assert.equal(canceled,true);assert.equal(f.calls.length,3);
  assert.deepEqual(await r.json(),message?{message}:{object_path:path});
 }
});

// These are malformed structural mutations of the existing synthetic JPEG,
// never actual member photos. The decoder must not see them at all.
function invalidBaselineHeaders(bytes){
 const marker=m=>bytes.findIndex((value,i)=>value===255&&bytes[i+1]===m);
 const sof=marker(192),sos=marker(218);
 assert.ok(sof>=0&&sos>sof);
 assert.equal(bytes[sof+9],3);
 assert.equal(bytes[sos+4],3);
 const scanEnd=sos+2+bytes[sos+2]*256+bytes[sos+3];
 const frameEnd=sof+2+bytes[sof+2]*256+bytes[sof+3];
 const patch=(at,value)=>{const copy=bytes.slice();copy[at]=value;return copy;};
 return [
  ['duplicate frame component',patch(sof+13,bytes[sof+10])],
  ['zero horizontal sampling',patch(sof+11,1)],
  ['zero vertical sampling',patch(sof+11,16)],
  ['oversized sampling',patch(sof+11,81)],
  ['too many interleaved MCU blocks',patch(sof+11,68)],
  ['invalid quantization table',patch(sof+12,4)],
  ['unknown scan component',patch(sos+5,99)],
  ['duplicate scan component',patch(sos+7,bytes[sos+5])],
  ['invalid Huffman table selector',patch(sos+6,64)],
  ['invalid baseline spectral start',patch(scanEnd-3,1)],
  ['invalid baseline spectral end',patch(scanEnd-2,62)],
  ['invalid baseline approximation',patch(scanEnd-1,1)],
  ['missing scan component',Uint8Array.from([...bytes.slice(0,sos),255,218,0,10,2,
   ...bytes.slice(sos+5,sos+9),0,63,0,...bytes.slice(scanEnd)])],
  ['early EOI with appended bytes',Uint8Array.from([...bytes,1,255,217])],
  ['second frame after scan',Uint8Array.from([...bytes.slice(0,-2),...bytes.slice(sof,frameEnd),255,217])],
 ];
}
Deno.test('malformed baseline frame and scan headers are rejected before decode or Storage',async()=>{
 for(const [name,bad] of invalidBaselineHeaders(valid)){
  let decodes=0;
  const codec={decode(){decodes++;throw Error('Decoder must not be called');}};
  assert.throws(()=>inspectJpeg(bad),/Invalid JPEG/,name);
  assert.throws(()=>canonicalizeJpeg(bad,codec),/Invalid JPEG/,name);
  const f=fixture({codec});
  const response=await f.send(bad);
  assert.equal(response.status,422,name);
  assert.deepEqual(await response.json(),{message:'invalid_jpeg'},name);
  assert.equal(f.calls.length,2,name);
  assert.equal(decodes,0,name);
 }
});
Deno.test('metadata after the first scan is detected, including on canonical output',()=>{
 const late=Uint8Array.from([...valid.slice(0,-2),255,254,0,3,65,255,217]);
 assert.equal(inspectJpeg(late).metadata,true);
 const lateApp=Uint8Array.from([...valid.slice(0,-2),255,225,0,3,65,255,217]);
 assert.equal(inspectJpeg(lateApp).metadata,true);
 assert.throws(()=>canonicalizeJpeg(valid,{decode:jpeg.decode,encode:()=>({data:late})}),/Invalid JPEG/);
 assert.throws(()=>canonicalizeJpeg(valid,{decode:jpeg.decode,encode:()=>({data:lateApp})}),/Invalid JPEG/);
});


Deno.test('malformed baseline coding tables never reach decoder or Storage',async()=>{
 const marker=m=>valid.findIndex((value,i)=>value===255&&valid[i+1]===m);
 const dqt=marker(219),dht=marker(196),sos=marker(218);
 assert.ok(dqt>0&&dht>0&&sos>dht);
 const patch=(at,value)=>{const copy=valid.slice();copy[at]=value;return copy;};
 function removeTables(kind){
  const out=[255,216];
  for(let i=2;i<sos;){
   assert.equal(valid[i],255);
   const end=i+2+valid[i+2]*256+valid[i+3];
   assert.ok(end>i&&end<=sos);
   if(valid[i+1]!==kind)out.push(...valid.slice(i,end));
   i=end;
  }
  return Uint8Array.from([...out,...valid.slice(sos)]);
 }
 const cases=[
  ['nonbaseline quantizer precision',patch(dqt+4,16)],
  ['zero quantizer',patch(dqt+5,0)],
  ['invalid quantizer id',patch(dqt+4,4)],
  ['invalid Huffman class',patch(dht+4,32)],
  ['invalid Huffman id',patch(dht+4,4)],
  ['oversubscribed prefix tree',patch(dht+5,3)],
  ['all-ones prefix code',patch(dht+5,2)],
  ['invalid DC symbol',patch(dht+21,12)],
  ['missing quantization tables',removeTables(219)],
  ['missing Huffman tables',removeTables(196)],
 ];
 assert.deepEqual(inspectJpeg(valid),{width:8,height:4,metadata:false});
 for(const [name,bad] of cases){
  let decodes=0;
  const codec={decode(){decodes++;throw Error('Decoder must not be called');}};
  assert.throws(()=>inspectJpeg(bad),/Invalid JPEG/,name);
  assert.throws(()=>canonicalizeJpeg(bad,codec),/Invalid JPEG/,name);
  const f=fixture({codec});
  const response=await f.send(bad);
  assert.equal(response.status,422,name);
  assert.deepEqual(await response.json(),{message:'invalid_jpeg'},name);
  assert.equal(f.calls.length,2,name);
  assert.equal(decodes,0,name);
 }
});


// A tiny baseline grayscale JPEG: DC zero and EOB each have one-bit code
// zero. Two 8x8 MCUs, restart interval one, with all-one padding bits.
function restartFixture(interval=1,entropy=[63,255,208,63]){
 const lengths=[1,...Array(15).fill(0)];
 return Uint8Array.from([255,216,
  255,219,0,67,0,...Array(64).fill(1),
  255,192,0,11,8,0,8,0,16,1,1,17,0,
  255,196,0,38,0,...lengths,0,16,...lengths,0,
  255,221,0,4,interval>>8,interval&255,
  255,218,0,8,1,1,0,0,63,0,...entropy,255,217]);
}
Deno.test('valid restart-coded baseline is decoded and canonicalized',async()=>{
 const input=restartFixture();
 assert.deepEqual(inspectJpeg(input),{width:16,height:8,metadata:false});
 assert.equal(jpeg.decode(input,{useTArray:true,tolerantDecoding:false}).width,16);
 const f=fixture();
 const r=await f.send(input);
 assert.equal(r.status,201);assert.equal(f.calls.length,3);
 assert.deepEqual(inspectJpeg(f.calls[2].opt.body),{width:16,height:8,metadata:false});
});
Deno.test('invalid restart sequence and empty entropy never reach decoder or Storage',async()=>{
 const cases=[
  ['restart with zero interval',restartFixture(0)],
  ['wrong first restart index',restartFixture(1,[63,255,209,63])],
  ['missing restart marker',restartFixture(1,[63,63])],
  ['extra restart marker',restartFixture(1,[63,255,208,63,255,209,63])],
  ['restart too early for declared interval',restartFixture(2)],
  ['empty before restart',restartFixture(1,[255,208,63])],
  ['empty after restart',restartFixture(1,[63,255,208])],
  ['empty scan',restartFixture(0,[])],
 ];
 for(const [name,bad] of cases){
  let decodes=0;
  const codec={decode(){decodes++;throw Error('Decoder must not be called');}};
  assert.throws(()=>inspectJpeg(bad),/Invalid JPEG/,name);
  assert.throws(()=>canonicalizeJpeg(bad,codec),/Invalid JPEG/,name);
  const f=fixture({codec});const r=await f.send(bad);
  assert.equal(r.status,422,name);assert.deepEqual(await r.json(),{message:'invalid_jpeg'},name);
  assert.equal(f.calls.length,2,name);assert.equal(decodes,0,name);
 }
});
