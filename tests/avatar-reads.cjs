// Run with node --test tests/avatar-reads.cjs. All photo requests stay local.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const slice=(from,to)=>{
 const start=source.indexOf(from),end=source.indexOf(to,start);
 assert.ok(start>=0&&end>start);
 return source.slice(start,end);
};
function setup(){
 const calls=[],images=[],live=new Set();
 let serial=0;
 const runtime={
  Blob,AbortController,document:{querySelectorAll:()=>images},
  URL:{
   createObjectURL(blob){const url='blob:test/'+(++serial)+'/'+blob.size;live.add(url);return url;},
   revokeObjectURL(url){live.delete(url);}
  },
  API:'https://test.invalid',KEY:'public',
  session:{user:{id:'viewer'},access_token:'first'},avatarAccountEpoch:0,
  fetch:(url,opts)=>{
   const call={url,opts};calls.push(call);
   return new Promise(resolve=>{call.finish=(n=3,status=200,type='image/jpeg')=>
    resolve(new Response(new Uint8Array(n),{status,headers:{'Content-Type':type}}));});
  }
 };
 vm.runInNewContext(slice('const headers=(token)','let profileRefreshFlight=')+
  slice('const avatarCache=','function showAuth()'),runtime);
 function image(){
  const item={dataset:{},isConnected:true,removeAttribute(name){delete this[name];},async decode(){}};
  images.push(item);return item;
 }
 return {calls,live,image,context:runtime,read:runtime.setAvatarSource};
}
test('only signed-in GETs, one transfer for repeated photos, local URLs revoked after decode',async()=>{
 const {calls,live,image,context,read}=setup(),a=image(),b=image();
 const work=Promise.all([read(a,'member/a b.jpg'),read(b,'member/a b.jpg')]);
 assert.equal(calls.length,1);
 const {url,opts,finish}=calls[0];
 assert.equal(url,'https://test.invalid/storage/v1/object/authenticated/avatars/member/a%20b.jpg');
 assert.equal(opts.method||'GET','GET');
 assert.equal(opts.headers.Authorization,'Bearer first');
 assert.equal(opts.cache,'no-store');
 assert.equal(opts.redirect,'error');
 finish();await work;
 assert.match(a.src,/^blob:/);assert.match(b.src,/^blob:/);assert.equal(live.size,0);
 await read(image(),'member/a b.jpg');
 assert.equal(calls.length,1);
 context.session=null;
 await read(a,'member/photo.jpg');
 assert.equal(a.src,undefined);assert.equal(calls.length,1);
});
test('late results cannot overwrite a new photo or cross an account change',async()=>{
 const {calls,image,context,read}=setup(),a=image();
 const first=read(a,'p/old'),second=read(a,'p/new');
 calls[1].finish(4);await second;calls[0].finish(3);await first;
 assert.match(a.src,/\/4$/);
 const abandoned=image(),pending=read(abandoned,'p/late');
 assert.match(source,/avatarAccountEpoch\+\+;resetAvatarReads\(\)/);
 context.avatarAccountEpoch++;context.resetAvatarReads();
 context.session={user:{id:'next'},access_token:'second'};
 assert.equal(a.src,undefined);assert.equal(calls[2].opts.signal.aborted,true);
 calls[2].finish();await pending;assert.equal(abandoned.src,undefined);
 const again=read(a,'p/late');
 assert.equal(calls[3].opts.headers.Authorization,'Bearer second');
 calls[3].finish(6);await again;assert.match(a.src,/\/6$/);
});
test('revokes an active URL during logout even when image decoding stalls',async()=>{
 const {context,calls,live,image,read}=setup(),a=image();
 let finish,started;
 const decoding=new Promise(resolve=>{started=resolve;});
 a.decode=()=>new Promise(resolve=>{finish=resolve;started();});
 const request=read(a,'p/a');calls[0].finish();await decoding;
 assert.equal(live.size,1);context.session=null;context.avatarAccountEpoch++;context.resetAvatarReads();
 assert.equal(live.size,0);assert.equal(a.src,undefined);
 finish();await request;assert.equal(a.src,undefined);
});
test('bad paths, denied files, malformed responses and old cache entries are never reused',async()=>{
 const {calls,image,read}=setup(),a=image();
 await read(a,'p/../private');assert.equal(calls.length,0);
 for(const args of [[1,403],[1,200,'text/html'],[0],[2097153]]){
  const next=read(a,'p/a');calls.at(-1).finish(...args);await next;assert.equal(a.src,undefined);
 }
 assert.equal(calls.length,4);
 for(let i=0;i<17;i++){const next=read(a,'p/a'+i);calls.at(-1).finish();await next;}
 const again=read(a,'p/a0');assert.equal(calls.length,22);calls.at(-1).finish();await again;
});

test('JSON endpoints still use the standard response parser',async()=>{
 const {context}=setup();
 context.fetch=async()=>Response.json({ok:true});
 assert.equal((await context.api('/rest/v1/profiles')).ok,true);
});
