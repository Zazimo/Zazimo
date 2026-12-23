// Real local Supabase Auth/PostgREST/Storage + actual gateway handler.
import assert from "node:assert/strict";
import jpeg from "npm:jpeg-js@0.4.4";
import {createHandler,inspectJpeg} from "../../supabase/drafts/event-cover-upload/handler.mjs";
import {createReadHandler} from "../../supabase/drafts/event-cover-read/handler.mjs";
import {COVER_JPEG_BASE64} from "./event-cover-fixture.mjs";

Deno.test('disposable local Supabase cover lifecycle and isolation',async()=>{
 const statusPath=Deno.env.get('ZAZIMO_LOCAL_COVER_STATUS');
 assert.ok(statusPath,'Explicit disposable CLI status file required');
 const config=JSON.parse(await Deno.readTextFile(statusPath));
 assert.ok(['http://127.0.0.1:54321','http://localhost:54321'].includes(config.API_URL),'Loopback CLI API only');
 const url='http://127.0.0.1:54321',anon=config.ANON_KEY,service=config.SERVICE_ROLE_KEY;
 assert.ok(typeof anon==='string'&&typeof service==='string'&&anon.length>20&&service.length>20&&anon!==service,'Local legacy keys required');
 const call=(path,token=anon,{key=anon,...options}={})=>{
  assert.ok(path.startsWith('/')&&!path.startsWith('//'));
  return fetch(url+path,{...options,headers:{apikey:key,Authorization:'Bearer '+token,'Content-Type':'application/json',...options.headers},redirect:'error',signal:AbortSignal.timeout(15000)});
 };
 const privileged=(path,options={})=>call(path,service,{...options,key:service});
 const write=(method,body)=>({method,headers:{Prefer:'return=representation'},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const json=async(r,label)=>{assert.equal(r.ok,true,label+' (HTTP '+r.status+')');return r.json();};
 const reject=async(r,label)=>{assert.equal(r.ok,false,label+' (HTTP '+r.status+')');await r.body?.cancel();};
 const emptyOrDenied=async(r,label)=>{if(r.ok)assert.deepEqual(await r.json(),[],label);else await r.body?.cancel();};
 const newUser=async()=>{
  const email='cover-'+crypto.randomUUID()+'@example.test',password=crypto.randomUUID()+'Aa1!';
  const u=await json(await privileged('/auth/v1/admin/users',write('POST',{email,password,email_confirm:true})),'Create local synthetic account');
  const login=await json(await call('/auth/v1/token?grant_type=password',anon,write('POST',{email,password})),'Login');
  assert.equal(login.user.id,u.id);
  return {id:u.id,token:login.access_token};
 };
 const [a,b]=[await newUser(),await newUser()];
 const fake='https://aaaaaaaaaaaaaaaaaaaa.supabase.co',origin='https://beta.example.invalid';
 const upstream=(target,options)=>{
  const u=new URL(target);assert.equal(u.origin,fake);
  return fetch(url+u.pathname+u.search,{...options,redirect:'error'});
 };
 const gateway=createHandler({baseUrl:fake,anonKey:anon,serviceKey:service,origins:[origin],codec:jpeg,request:upstream});
 const readGateway=createReadHandler({baseUrl:fake,anonKey:anon,serviceKey:service,origins:[origin],request:upstream});
 const create=async(group_id)=>(await json(await call('/rest/v1/events',a.token,write('POST',{organizer_id:a.id,title:'Local cover test',group_id})),'Create local event'))[0].id;
 const event=await create(null),group=await create(crypto.randomUUID());
 const bucket='event-cover-photos',root='/rest/v1/event_cover_photos',row=root+'?event_id=eq.'+event;
 const object=path=>'/storage/v1/object/'+bucket+'/'+path;
 const sign=(path,token,expiresIn=60)=>call('/storage/v1/object/sign/'+bucket+'/'+path,token,write('POST',{expiresIn}));
 const read=(id,token)=>readGateway(new Request('https://gateway.invalid/',{method:'POST',headers:{origin,'x-event-id':id,...(token?{Authorization:'Bearer '+token}:{})}}));
 const retire=async(path,token)=>json(await call('/rest/v1/rpc/retire_event_cover',token,write('POST',{p_path:path})),'Retire');
 const remove=(path,token)=>call('/storage/v1/object/'+bucket,token,write('DELETE',{prefixes:[path]}));
 const bytes=Uint8Array.from(atob(COVER_JPEG_BASE64),c=>c.charCodeAt(0));
 const send=(id,token,body=bytes)=>gateway(new Request('https://gateway.invalid/',{method:'POST',headers:{origin,'Content-Type':'image/jpeg','x-event-id':id,...(token?{Authorization:'Bearer '+token}:{})},body}));
 const upload=async()=>{
  const r=await send(event,a.token);assert.equal(r.status,201,'Gateway upload');
  const {object_path}=await r.json();assert.ok(object_path.startsWith(event+'/'));
  // Check real Storage metadata, not just the mocked upstream header. Only
  // the disposable fixture's own object is inspected with the local service role.
  const filename=object_path.slice(event.length+1);
  const objects=await json(await privileged('/storage/v1/object/list/'+bucket,write('POST',{prefix:event,search:filename,limit:10})),'Inspect local cover cache metadata');
  const stored=objects.find(item=>item.name===filename);
  assert.equal(stored?.metadata?.cacheControl,'private, no-store','Private cover cache policy persisted');
  return object_path;
 };
 const verifyImage=async(path,token)=>{
  const signed=await json(await read(event,token),'Gateway signs eligible cover');
  assert.equal(signed.object_path,path);
  const suffix=signed.signedURL;
  assert.ok(typeof suffix==='string'&&suffix.startsWith('/object/sign/'+bucket+'/'+path+'?token='));
  // Inspect expiry without printing the bearer link. Storage clock is local.
  const jwt=new URL(url+'/storage/v1'+suffix).searchParams.get('token');
  const claims=JSON.parse(atob(jwt.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
  assert.ok(claims.exp>Math.floor(Date.now()/1000)&&claims.exp<=Math.floor(Date.now()/1000)+65,'Server-bounded signed URL lifetime');
  const r=await fetch(url+'/storage/v1'+suffix,{redirect:'error',signal:AbortSignal.timeout(15000)});
  assert.equal(r.ok,true,'Download actual bytes');
  // Signed response expiry, rather than upload metadata alone, governs a
  // delivered URL. Reject an advertised positive freshness beyond its token.
  const expiry=r.headers.get('expires');
  if(expiry!==null){const expiresAt=Date.parse(expiry);assert.ok(Number.isFinite(expiresAt)&&expiresAt<=claims.exp*1000+1000,'HTTP expiry cannot outlive signed token');}
  const cache=r.headers.get('cache-control')||'';
  if(!/\b(?:no-cache|no-store)\b/i.test(cache)){
   const date=Date.parse(r.headers.get('date')||'');
   const reference=Number.isFinite(date)?date:Date.now();
   const maxAges=[...cache.matchAll(/\b(?:s-maxage|max-age)\s*=\s*"?(\d+)"?/gi)];
   for(const age of maxAges)assert.ok(reference+Number(age[1])*1000<=claims.exp*1000+2000,'HTTP cache freshness cannot outlive signed token');
   assert.ok(expiry!==null||maxAges.length>0,'Signed object must have an explicit cache freshness bound');
  }
  assert.deepEqual(inspectJpeg(new Uint8Array(await r.arrayBuffer())),{width:8,height:4,metadata:false});
 };
 const foreign=event+'/'+crypto.randomUUID()+'.jpg';
 await reject(await call(object(foreign),a.token,{method:'POST',headers:{'Content-Type':'image/jpeg'},body:bytes}),'Direct upload bypass');
 for(const [id,token] of [[event,b.token],[group,a.token],[event,null]])await reject(await send(id,token),'Foreign, group or guest gateway');
 const bad=await send(event,a.token,new Uint8Array([1,2,3]));assert.equal(bad.status,422);await bad.body?.cancel();
 await reject(await call('/rest/v1/rpc/reserve_event_cover_upload',a.token,write('POST',{p_user_id:a.id,p_event_id:event})),'Client cannot invoke privileged reservation');
 await reject(await call('/rest/v1/rpc/reserve_event_cover_read',a.token,write('POST',{p_user_id:b.id})),'Client cannot invoke privileged read reservation');
 const first=await upload();
 await reject(await sign(first,b.token),'Unpublished cover hidden');
 await reject(await read(event,b.token),'Unpublished cover gateway hidden');
 await reject(await read(event,null),'Guest read gateway denied');
 await reject(await read(group,a.token),'Group read gateway denied');
 await reject(await sign(first,anon),'Anonymous cover hidden');
 await reject(await call(root,b.token,write('POST',{event_id:event,object_path:first})),'Non-owner publication denied');
 await json(await call(root,a.token,write('POST',{event_id:event,object_path:first})),'Publish');
 await verifyImage(first,b.token);
 await reject(await sign(first,b.token,86400),'Viewer cannot mint a longer-lived direct link');
 await reject(await call('/storage/v1/object/authenticated/'+bucket+'/'+first,b.token),'Viewer cannot bypass gateway with direct byte read');
 await emptyOrDenied(await call(row,anon),'Guest metadata denied');
 await emptyOrDenied(await call(row,b.token,write('DELETE')),'Foreign removal denied');
 assert.equal(await retire(first,b.token),false);
 assert.equal(await retire(first,a.token),false,'Linked cover cannot be retired');
 await (await remove(first,a.token)).body?.cancel();
 await verifyImage(first,b.token);
 await json(await privileged('/rest/v1/cover_fixture_blocks',write('POST',{viewer_id:b.id,organizer_id:a.id})),'Block viewer');
 await emptyOrDenied(await call(row,b.token),'Blocked viewer metadata hidden');
 await reject(await sign(first,b.token),'Blocked viewer cannot obtain new signed URL');
 await reject(await read(event,b.token),'Blocked viewer denied by read gateway');
 await json(await privileged('/rest/v1/cover_fixture_blocks?viewer_id=eq.'+b.id,write('DELETE')),'Unblock viewer');
 await verifyImage(first,b.token);
 const second=await upload();
 const replaced=await json(await call(row+'&object_path=eq.'+encodeURIComponent(first),a.token,write('PATCH',{object_path:second})),'Replace');
 assert.equal(replaced[0]?.object_path,second);
 assert.deepEqual(await json(await call(row+'&object_path=eq.'+encodeURIComponent(first),a.token,write('DELETE')),'Stale compare-and-set'),[]);
 await reject(await sign(first,b.token),'Obsolete cover not visible');
 assert.equal(await retire(first,a.token),true);
 await reject(await call(row,a.token,write('PATCH',{object_path:first})),'Retired path cannot be relinked');
 await json(await remove(first,a.token),'Delete retired bytes as owner');
 await reject(await sign(first,a.token),'Deleted object absent');
 await verifyImage(second,b.token);
 await json(await call(row,a.token,write('DELETE')),'Unpublish second cover');
 await reject(await read(event,b.token),'Unpublished cover denied by gateway');
 assert.equal(await retire(second,a.token),true);
 const candidates=await json(await privileged('/rest/v1/rpc/event_cover_orphan_candidates',write('POST',{p_limit:50})),'List retired orphan candidates');
 assert.ok(candidates.some(x=>x.object_path===second));
 await reject(await call('/rest/v1/rpc/event_cover_orphan_candidates',a.token,write('POST',{p_limit:50})),'Client cannot list privileged candidates');
 assert.equal(await json(await privileged('/rest/v1/rpc/claim_event_cover_orphan',write('POST',{p_path:second})),'Claim orphan'),true);
 await json(await privileged('/storage/v1/object/'+bucket,write('DELETE',{prefixes:[second]})),'Delete orphan bytes through Storage');
 await reject(await sign(second,a.token),'Orphan deleted');
 const third=await upload(),fourth=await upload();
 const limited=await send(event,a.token);assert.equal(limited.status,403,'Sixth attempt must be denied');await limited.body?.cancel();
 await json(await call('/rest/v1/events?id=eq.'+event,a.token,write('DELETE')),'Delete event');
 const fresh=await json(await privileged('/rest/v1/rpc/event_cover_orphan_candidates',write('POST',{p_limit:50})),'Fresh orphan grace');
 assert.ok(!fresh.some(x=>[third,fourth].includes(x.object_path)),'New abandoned bytes require grace period');
 console.log('Local Auth, PostgREST, Storage, RLS, gateway, block visibility, quota and cleanup lifecycle passed');
});
