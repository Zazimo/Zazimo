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
  Blob,AbortController,performance,setTimeout,clearTimeout,document:{querySelectorAll:()=>images},
  URL:{
   createObjectURL(blob){const url='blob:test/'+(++serial)+'/'+blob.size;live.add(url);return url;},
   revokeObjectURL(url){live.delete(url);}
  },
  API:'https://test.invalid',KEY:'public',
  session:{user:{id:'viewer'},access_token:'first'},avatarAccountEpoch:0,
  fetch:(url,opts)=>{
   const call={url,opts};calls.push(call);
   return new Promise(resolve=>{call.finish=(n=3,status=200,type='image/jpeg',extra={})=>
    resolve(new Response(new Uint8Array(n),{status,headers:{'Content-Type':type,...extra}}));});
  }
 };
 vm.runInNewContext(slice('const headers=(token)','let profileRefreshFlight=')+
  slice('async function readEventAttachmentMetadata(','\nfunction validEventAttachmentName')+'\n'+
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
 const sessionReset=slice('async function setSession(s)','resetProfilePhotos();');
 // The attendance cleanup may run between epoch advancement and avatar retirement.
 assert.match(sessionReset,/if\(previousUserId!==s\?\.user\?\.id\)\{avatarAccountEpoch\+\+;[^{}]*resetAvatarReads\(\);$/);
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

function fakeTimers(context){
 let seq=0;const pending=new Map();
 context.setTimeout=(fn,ms)=>{const id=++seq;pending.set(id,{fn,ms});return id;};
 context.clearTimeout=id=>pending.delete(id);
 return ms=>{const match=[...pending].find(([,x])=>x.ms===ms);assert.ok(match,'missing deadline '+ms);pending.delete(match[0]);match[1].fn();};
}
test('stalled shared avatar read expires, retry succeeds and old bytes cannot publish',async()=>{
 const {calls,live,image,context,read}=setup(),a=image(),b=image(),expire=fakeTimers(context);
 const first=read(a,'p/stalled'),second=read(b,'p/stalled');
 assert.equal(calls.length,1);expire(15000);
 await Promise.all([first,second]);
 assert.equal(calls[0].opts.signal.aborted,true);assert.equal(a.src,undefined);assert.equal(b.src,undefined);
 const retry=read(a,'p/stalled');assert.equal(calls.length,2);
 calls[1].finish(8);await retry;calls[0].finish(4);await new Promise(setImmediate);
 assert.match(a.src,/\/8$/);assert.equal(b.src,undefined);assert.equal(live.size,0);
});
test('stalled decode is retired and revokes its object URL; late decode cannot clear a new image',async()=>{
 const {calls,live,image,context,read}=setup(),a=image(),expire=fakeTimers(context);
 let release,started;const decoding=new Promise(r=>started=r);
 a.decode=()=>new Promise(r=>{release=r;started();});
 const first=read(a,'p/a');calls[0].finish(3);await decoding;assert.equal(live.size,1);
 expire(10000);await first;assert.equal(a.src,undefined);assert.equal(live.size,0);
 a.decode=async()=>{};await read(a,'p/a');assert.equal(calls.length,1);const fresh=a.src;
 release();await new Promise(setImmediate);assert.equal(a.src,fresh);assert.equal(live.size,0);
});
test('superseding a stalled image immediately retires its own decode but not shared reads',async()=>{
 const {calls,live,image,read}=setup(),a=image(),b=image();
 let release,started;const decoding=new Promise(r=>started=r);
 a.decode=()=>new Promise(r=>{release=r;started();});
 const first=read(a,'p/a'),other=read(b,'p/a');calls[0].finish(3);await decoding;await other;
 a.decode=async()=>{};const second=read(a,'p/b');await first;
 assert.equal(live.size,0);calls[1].finish(5);await second;const fresh=a.src;
 release();await new Promise(setImmediate);assert.equal(a.src,fresh);assert.match(b.src,/\/3$/);
});
test('cache expiration uses monotonic time and partial or oversized responses are rejected',async()=>{
 const {calls,image,context,read}=setup(),a=image();let mono=0;
 context.performance={now:()=>mono};
 let pending=read(a,'p/cache');calls[0].finish(3);await pending;
 mono=31000;pending=read(a,'p/cache');assert.equal(calls.length,2);calls[1].finish(4);await pending;
 for(const args of [[3,206],[3,200,'image/jpeg',{'Content-Range':'bytes 0-2/9'}],[3,200,'image/jpeg',{'Content-Length':'2097153'}]]){
  pending=read(a,'p/bad');calls.at(-1).finish(...args);await pending;assert.equal(a.src,undefined);
 }
 assert.equal(calls.length,5);
});

test('card construction can start detached but only connected current nodes receive URLs',async()=>{
 const {calls,live,image,read}=setup(),a=image(),b=image(),c=image();
 a.isConnected=false;b.isConnected=false;c.isConnected=false;
 const first=read(a,'p/card'),unused=read(b,'p/card'),old=read(c,'p/old');
 const next=read(c,'p/new');a.isConnected=true;c.isConnected=true;
 assert.equal(calls.length,3);
 calls[0].finish(4);calls[1].finish(5);calls[2].finish(6);
 await Promise.all([first,unused,old,next]);
 assert.match(a.src,/\/4$/);assert.equal(b.src,undefined);assert.match(c.src,/\/6$/);
 assert.equal(live.size,0);
});

test('JSON endpoints still use the standard response parser',async()=>{
 const {context}=setup();
 context.fetch=async()=>Response.json({ok:true});
 assert.equal((await context.api('/rest/v1/profiles')).ok,true);
});
