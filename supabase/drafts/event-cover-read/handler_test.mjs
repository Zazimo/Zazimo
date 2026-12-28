import assert from 'node:assert/strict';
import {createReadHandler,COVER_TTL_SECONDS,READ_TIMEOUT_MS,MAX_READ_JSON_BYTES} from './handler.mjs';
const event='10000000-0000-4000-8000-000000000001';
const user='20000000-0000-4000-8000-000000000001';
const path=event+'/30000000-0000-4000-8000-000000000001.jpg';
const base='https://aaaaaaaaaaaaaaaaaaaa.supabase.co',origin='https://beta.example.invalid';
const prefix='/object/sign/event-cover-photos/'+path+'?token=';
// A real response stream with a deterministic read-time hook, rather than a mock json() method.
function delayedJson(payload,onRead){
 return new Response(new ReadableStream({pull(controller){onRead();controller.enqueue(new TextEncoder().encode(JSON.stringify(payload)));controller.close();}},{highWaterMark:0}));
}
function fixture({authStatus=200,anonymous=false,auth={id:user,role:'authenticated',is_anonymous:anonymous},first=path,second=first,signStatus=200,signedURL=prefix+'synthetic.jwt',metadataStatus=200,throwNetwork=false,reservation=true,reservationStatus=200}={}){
 const calls=[];let reads=0;
 const request=async(target,options)=>{
  const u=new URL(target);
  assert.equal(u.origin,base);
  assert.equal(options.redirect,'error');
  calls.push({path:u.pathname,query:u.search,headers:options.headers,body:options.body,signal:options.signal});
  if(options.signal.aborted)throw Error('aborted');
  if(throwNetwork)throw Error('network');
  if(u.pathname==='/auth/v1/user')return Response.json(auth,{status:authStatus});
  if(u.pathname==='/rest/v1/rpc/reserve_event_cover_read')return Response.json(reservation,{status:reservationStatus});
  if(u.pathname==='/rest/v1/event_cover_photos'){
   assert.equal(u.searchParams.get('event_id'),'eq.'+event);
   const p=reads++===0?first:second;
   return Response.json(p?[{object_path:p}]:[],{status:metadataStatus});
  }
  assert.equal(u.pathname,'/storage/v1/object/sign/event-cover-photos/'+path);
  return Response.json({signedURL},{status:signStatus});
 };
 const handler=createReadHandler({baseUrl:base,anonKey:'anon',serviceKey:'service',origins:[origin],request});
 const send=({token='caller',id=event,from=origin,method='POST',body,signal}={})=>handler(new Request('https://gateway.invalid/',{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(from?{origin:from}:{}),'x-event-id':id},...(body?{body}: {}),...(signal?{signal}:{})}));
 return {calls,send};
}
Deno.test('eligible viewer uses caller RLS twice and server-fixed lifetime',async()=>{
 const {calls,send}=fixture();
 const r=await send({body:JSON.stringify({expiresIn:999999,object_path:'foreign'})});
 assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'private, no-store');assert.equal(r.headers.get('access-control-allow-origin'),origin);
 assert.deepEqual(await r.json(),{object_path:path,signedURL:prefix+'synthetic.jwt'});
 assert.deepEqual(calls.map(x=>x.headers.Authorization),['Bearer caller','Bearer service','Bearer caller','Bearer service','Bearer caller']);
 assert.deepEqual(JSON.parse(calls[3].body),{expiresIn:COVER_TTL_SECONDS});
 assert.deepEqual(JSON.parse(calls[1].body),{p_user_id:user});
 for(const n of [0,2,4])assert.equal(calls[n].headers['Cache-Control'],'no-cache, no-store');
 assert.ok(calls.every(x=>x.signal===calls[0].signal),'One deadline signal for entire upstream chain');
});
Deno.test('guest, invalid ID, method or foreign origin never reach upstream',async()=>{
 const {send,calls}=fixture();
 for(const [opts,status] of [[{token:null},401],[{id:'../secret'},400],[{method:'GET'},405],[{from:'https://evil.invalid'},403]]){
  assert.equal((await send(opts)).status,status);
 }
 assert.equal(calls.length,0);
});
Deno.test('invalid or anonymous authenticated identities cannot read metadata',async()=>{
 for(const config of [{authStatus:401},{anonymous:true},
  ...[null,{id:[user],role:'authenticated'},{id:user,role:['authenticated']},
      {id:user,role:'authenticated',is_anonymous:'true'},{id:user,role:'authenticated',is_anonymous:null}].map(auth=>({auth}))]){
  const {send,calls}=fixture(config);assert.equal((await send()).status,401);assert.equal(calls.length,1);
 }
});
Deno.test('blocked or missing metadata cannot trigger service signing',async()=>{
 for(const config of [{first:null},{metadataStatus:403}]){
  const {send,calls}=fixture(config);assert.equal((await send()).status,404);assert.equal(calls.length,3);
 }
});
Deno.test('invalid object path and failed signing fail closed',async()=>{
 for(const config of [{first:'../secret'},{first:event+'/bad.jpg'},{signStatus:500},{signedURL:'/object/sign/other/'+path+'?token=abc'},{signedURL:prefix+'abc&extra=1'},{signedURL:prefix}]){
  const {send}=fixture(config);const r=await send();assert.equal(r.status,503);assert.deepEqual(await r.json(),{message:'cover_unavailable'});
 }
});
Deno.test('block or replacement during signing withholds the link',async()=>{
 for(const second of [null,event+'/40000000-0000-4000-8000-000000000001.jpg']){
  const {send,calls}=fixture({second});const r=await send();assert.equal(r.status,404);assert.equal(calls.length,5);assert.deepEqual(await r.json(),{message:'cover_not_found'});
 }
});
Deno.test('network failure returns sanitized error',async()=>{
 const {send}=fixture({throwNetwork:true});const r=await send();assert.equal(r.status,503);assert.deepEqual(await r.json(),{message:'cover_unavailable'});
});

Deno.test('aborted caller cannot progress to metadata or signing',async()=>{
 const {send,calls}=fixture(),controller=new AbortController();controller.abort();
 const r=await send({signal:controller.signal});assert.equal(r.status,503);assert.equal(calls.length,0);
});

Deno.test('rate limit and reservation errors stop before reading or signing',async()=>{
 for(const [config,status] of [[{reservation:false},429],[{reservation:null},503],[{reservation:'true'},503],[{reservationStatus:500},503]]){
  const {send,calls}=fixture(config);
  const r=await send({body:JSON.stringify({p_user_id:'spoofed'})});
  assert.equal(r.status,status);
  assert.equal(calls.length,2);
  assert.equal(calls[1].path,'/rest/v1/rpc/reserve_event_cover_read');
  assert.equal(calls[1].headers.Authorization,'Bearer service');
  assert.deepEqual(JSON.parse(calls[1].body),{p_user_id:user});
  if(status===429){assert.equal(r.headers.get('retry-after'),'60');assert.deepEqual(await r.json(),{message:'cover_read_limit'});}
 }
});

Deno.test('cancellation between upstream response and JSON parsing stops every subsequent operation',async()=>{
 for(const stopAt of [1,2,3,4,5]){
  const controller=new AbortController();let calls=0;
  const payloads=[{id:user,role:'authenticated'},true,[{object_path:path}],{signedURL:prefix+'synthetic.jwt'},[{object_path:path}]];
  const request=async()=>{
   const n=++calls;
   // Deliberately ignore the fetch signal to model an already delivered response.
   return delayedJson(payloads[n-1],()=>{if(n===stopAt)controller.abort();});
  };
  const handler=createReadHandler({baseUrl:base,anonKey:'anon',serviceKey:'service',origins:[origin],request});
  const r=await handler(new Request('https://gateway.invalid/',{method:'POST',headers:{Authorization:'Bearer caller','x-event-id':event},signal:controller.signal}));
  assert.equal(r.status,503);assert.equal(calls,stopAt);assert.deepEqual(await r.json(),{message:'cover_unavailable'});
 }
});

Deno.test('elapsed read deadline stops each upstream response or JSON phase before issuing or returning a link',async()=>{
 for(const clock of ['now','wallNow'])for(const phase of ['response','json']){
  for(const stopAt of [1,2,3,4,5]){
   let elapsed=0,calls=0;
   const payloads=[{id:user,role:'authenticated'},true,[{object_path:path}],{signedURL:prefix+'synthetic.jwt'},[{object_path:path}]];
   const request=async()=>{
    const n=++calls;
    if(phase==='response'&&n===stopAt)elapsed=READ_TIMEOUT_MS;
    return delayedJson(payloads[n-1],()=>{if(phase==='json'&&n===stopAt)elapsed=READ_TIMEOUT_MS;});
   };
   const handler=createReadHandler({baseUrl:base,anonKey:'anon',serviceKey:'service',origins:[origin],request,[clock]:()=>elapsed});
   const r=await handler(new Request('https://gateway.invalid/',{method:'POST',headers:{Authorization:'Bearer caller','x-event-id':event}}));
   assert.equal(r.status,503,phase+' '+stopAt);assert.equal(calls,stopAt);
   assert.deepEqual(await r.json(),{message:'cover_unavailable'});
  }
 }
});
Deno.test('read deadline is shared, not restarted for each operation',async()=>{
 for(const clock of ['now','wallNow'])for(const step of [1999,2000]){
  let elapsed=0,calls=0;
  const payloads=[{id:user,role:'authenticated'},true,[{object_path:path}],{signedURL:prefix+'synthetic.jwt'},[{object_path:path}]];
  const request=async()=>{const n=++calls;return delayedJson(payloads[n-1],()=>{elapsed+=step;});};
  const handler=createReadHandler({baseUrl:base,anonKey:'anon',serviceKey:'service',origins:[origin],request,[clock]:()=>elapsed});
  const r=await handler(new Request('https://gateway.invalid/',{method:'POST',headers:{Authorization:'Bearer caller','x-event-id':event}}));
  assert.equal(calls,5);
  assert.equal(r.status,step===1999?200:503);
  assert.deepEqual(await r.json(),step===1999?{object_path:path,signedURL:prefix+'synthetic.jwt'}:{message:'cover_unavailable'});
 }
});

Deno.test('oversized upstream streams cancel and fail closed at all five stages',async()=>{
 for(const stopAt of [1,2,3,4,5]){
  let calls=0,canceled=false,pulls=0;
  const payloads=[{id:user,role:'authenticated'},true,[{object_path:path}],{signedURL:prefix+'synthetic.jwt'},[{object_path:path}]];
  const request=async()=>{
   const n=++calls;
   if(n!==stopAt)return Response.json(payloads[n-1]);
   return new Response(new ReadableStream({
    pull(controller){pulls++;controller.enqueue(new Uint8Array(pulls===1?MAX_READ_JSON_BYTES:1));},
    cancel(){canceled=true;}
   },{highWaterMark:0}));
  };
  const handler=createReadHandler({baseUrl:base,anonKey:'anon',serviceKey:'service',origins:[origin],request});
  const r=await handler(new Request('https://gateway.invalid/',{method:'POST',headers:{Authorization:'Bearer caller','x-event-id':event}}));
  assert.equal(r.status,503);assert.equal(calls,stopAt);assert.equal(pulls,2);assert.equal(canceled,true);
  assert.deepEqual(await r.json(),{message:'cover_unavailable'});
 }
});
Deno.test('read JSON accepts byte limit exactly, refuses invalid UTF-8 and oversized declared body',async()=>{
 for(const mode of ['exact','invalid','declared']){
  let calls=0,canceled=false;
  const payloads=[{id:user,role:'authenticated'},true,[{object_path:path}],{signedURL:prefix+'synthetic.jwt'},[{object_path:path}]];
  const request=async()=>{
   const n=++calls;
   if(n!==1)return Response.json(payloads[n-1]);
   if(mode==='exact'){
    const json=JSON.stringify(payloads[0]);
    return new Response(json+' '.repeat(MAX_READ_JSON_BYTES-json.length));
   }
   if(mode==='invalid')return new Response(new Uint8Array([0x22,0xff,0x22]));
   return new Response(new ReadableStream({cancel(){canceled=true;}},{highWaterMark:0}),{headers:{'content-length':String(MAX_READ_JSON_BYTES+1)}});
  };
  const handler=createReadHandler({baseUrl:base,anonKey:'anon',serviceKey:'service',origins:[origin],request});
  const r=await handler(new Request('https://gateway.invalid/',{method:'POST',headers:{Authorization:'Bearer caller','x-event-id':event}}));
  assert.equal(r.status,mode==='exact'?200:503);
  assert.equal(calls,mode==='exact'?5:1);
  if(mode==='declared')assert.equal(canceled,true);
 }
});

Deno.test('unused failed and late upstream responses are canceled without waiting for cleanup',async()=>{
 for(const mode of ['status','late']){
  for(const stopAt of [1,2,3,4,5]){
   let calls=0,canceled=false,pulls=0,elapsed=0;
   const payloads=[{id:user,role:'authenticated'},true,[{object_path:path}],{signedURL:prefix+'synthetic.jwt'},[{object_path:path}]];
   const statuses=[401,500,403,500,403];
   const expected=[401,503,404,503,404];
   const request=async()=>{
    const n=++calls;
    if(n!==stopAt)return Response.json(payloads[n-1]);
    if(mode==='late')elapsed=READ_TIMEOUT_MS;
    return new Response(new ReadableStream({
     pull(){pulls++;},
     cancel(){canceled=true;return new Promise(()=>{});}
    },{highWaterMark:0}),{status:mode==='status'?statuses[n-1]:200});
   };
   const handler=createReadHandler({baseUrl:base,anonKey:'anon',serviceKey:'service',origins:[origin],request,now:()=>elapsed});
   const r=await handler(new Request('https://gateway.invalid/',{method:'POST',headers:{Authorization:'Bearer caller','x-event-id':event}}));
   assert.equal(r.status,mode==='status'?expected[stopAt-1]:503);
   assert.equal(calls,stopAt);assert.equal(canceled,true);assert.equal(pulls,0);
   const payload=await r.json();assert.equal(payload.signedURL,undefined);assert.equal(payload.object_path,undefined);
  }
 }
});

Deno.test('fresh second authorization read does not accept a cached pre-block grant',async()=>{
 let calls=0,blocked=false;
 const request=async(_url,opt)=>{
  const n=++calls;
  if(n===1)return Response.json({id:user,role:'authenticated'});
  if(n===2)return Response.json(true);
  if(n===4){blocked=true;return Response.json({signedURL:prefix+'synthetic.jwt'});}
  // Model an intermediary retaining the first successful metadata response.
  const directives=new Headers(opt.headers).get('Cache-Control')||'';
  return Response.json(blocked&&directives.includes('no-cache')?[]:[{object_path:path}]);
 };
 const handler=createReadHandler({baseUrl:base,anonKey:'anon',serviceKey:'service',origins:[origin],request});
 const r=await handler(new Request('https://gateway.invalid/',{method:'POST',headers:{Authorization:'Bearer caller','x-event-id':event}}));
 assert.equal(calls,5);assert.equal(r.status,404);
 assert.deepEqual(await r.json(),{message:'cover_not_found'});
});
Deno.test('deadline between upstream headers and JSON reader discards unread body',async()=>{
 for(const stopAt of [1,2,3,4,5]){
  let expired=false,checks=0,calls=0,pulls=0,canceled=false;
  const payloads=[{id:user,role:'authenticated'},true,[{object_path:path}],{signedURL:prefix+'synthetic.jwt'},[{object_path:path}]];
  const request=async()=>{
   const n=++calls;
   if(n!==stopAt)return Response.json(payloads[n-1]);
   expired=true;
   return new Response(new ReadableStream({
    pull(c){pulls++;c.enqueue(new TextEncoder().encode(JSON.stringify(payloads[n-1])));c.close();},
    cancel(){canceled=true;}
   },{highWaterMark:0}));
  };
  const handler=createReadHandler({baseUrl:base,anonKey:'anon',serviceKey:'service',origins:[origin],request,now:()=>expired&&++checks>=2?READ_TIMEOUT_MS:0});
  const r=await handler(new Request('https://gateway.invalid/',{method:'POST',headers:{Authorization:'Bearer caller','x-event-id':event}}));
  assert.equal(r.status,503);assert.equal(calls,stopAt);
  assert.equal(pulls,0);assert.equal(canceled,true);
  assert.deepEqual(await r.json(),{message:'cover_unavailable'});
 }
});

Deno.test('noncooperative read transport and response stream settle on caller abort',async()=>{
 for(const phase of ['fetch','body']){
  for(const stopAt of [1,2,3,4,5]){
   const controller=new AbortController();let calls=0,canceled=false,release,entered;
   const ready=new Promise(resolve=>{entered=resolve;});
   const payloads=[{id:user,role:'authenticated'},true,[{object_path:path}],{signedURL:prefix+'synthetic.jwt'},[{object_path:path}]];
   const request=async()=>{
    const n=++calls;
    if(n!==stopAt)return Response.json(payloads[n-1]);
    const response=new Response(new ReadableStream({
     pull(){entered();return new Promise(()=>{});},
     cancel(){canceled=true;return new Promise(()=>{});}
    },{highWaterMark:0}));
    if(phase==='body')return response;
    return new Promise(resolve=>{release=()=>resolve(response);entered();});
   };
   const handler=createReadHandler({baseUrl:base,anonKey:'anon',serviceKey:'service',origins:[origin],request});
   const pending=handler(new Request('https://gateway.invalid/',{method:'POST',headers:{Authorization:'Bearer caller','x-event-id':event},signal:controller.signal}));
   await ready;controller.abort();
   let timer;
   try{
    const response=await Promise.race([pending,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('abort did not settle')),1000);})]);
    assert.equal(response.status,503);assert.deepEqual(await response.json(),{message:'cover_unavailable'});
    assert.equal(calls,stopAt);
    if(phase==='fetch'){release();await new Promise(resolve=>setTimeout(resolve,0));}
    assert.equal(canceled,true);assert.equal(calls,stopAt);
   }finally{clearTimeout(timer);}
  }
 }
});

Deno.test('imported read factory refuses production before any upstream operation',()=>{
 let calls=0;
 const request=async()=>{calls++;throw Error('unexpected network');};
 for(const baseUrl of ['https://yurqbwylqbzuvpgdcyvv.supabase.co','https://yurqbwylqbzuvpgdcyvv.supabase.co/','https://aaaaaaaaaaaaaaaaaaaa.supabase.co@evil.invalid']){
  assert.throws(()=>createReadHandler({baseUrl,anonKey:'synthetic-anon',serviceKey:'synthetic-service',origins:[origin],request}),/Independent event cover staging project required/);
 }
 assert.equal(calls,0);
});
