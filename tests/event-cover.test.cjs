// Run from the repository root: node --test tests/event-cover.test.cjs
const {readFileSync}=require('node:fs');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const html=readFileSync('index.html','utf8');
const sql=readFileSync('supabase/drafts/event_cover_photos.sql','utf8');
const start=html.indexOf('function unconfirmedCoverMutation(');
const end=html.indexOf('function appendEventCover(',start);
assert(start>=0&&end>start,'coverSave must exist');
const fn=html.slice(start,end);
function fixture({old='event/00000000-0000-4000-8000-000000000001.jpg',failMetadata=false,active=true,stale=false,switchAfterRead=false,claim=true,switchAfterClaim=false,failClaim=false,uploadPath='event/aaaaaaaa-0000-4000-8000-000000000001.jpg',switchAfterUpload=false,metadataResponse=undefined,mutationResponse=undefined,stallClaim=false,stallDelete=false,stallRequest=null,hideAt=null,expireAt=null,wallOnly=false}={}){
 const calls=[];let releaseClaim,releaseDelete,releaseRequest,elapsed=0,wallElapsed=0;
 const transition=stage=>{if(hideAt===stage){page.suspend();page.resume();}if(expireAt===stage){const ms=stage==='retire'?5000:stage==='upload'?45000:15000;if(wallOnly)wallElapsed+=ms;else elapsed+=ms;}};
 const api=async(path,opt={},guard=()=>true)=>{
  if(!guard())throw Error('context');
  calls.push({path,method:opt.method||'GET',body:opt.body,signal:opt.signal});
  if(stallRequest===(opt.method||'GET')&&path!=='/rest/v1/rpc/retire_event_cover')return new Promise(resolve=>{releaseRequest=resolve;});
  if(!opt.method){transition('read');if(switchAfterRead)active=false;return metadataResponse!==undefined?metadataResponse:old?[{object_path:old}]:[];}
  if(path==='/functions/v1/event-cover-upload'){transition('upload');if(switchAfterUpload)active=false;return {object_path:uploadPath};}
  if(path==='/rest/v1/rpc/retire_event_cover'){transition('retire');if(failClaim)throw Error('claim failed');if(switchAfterClaim)active=false;if(stallClaim)return new Promise(resolve=>{releaseClaim=resolve;});return claim;}
  if(path==='/storage/v1/object/event-cover-photos'&&stallDelete)return new Promise(resolve=>{releaseDelete=resolve;});
  if(path.startsWith('/rest/v1/event_cover_photos')){
   transition('publish');
   if(failMetadata)throw Error('metadata');
   if(stale)return [];
   if(mutationResponse!==undefined)return mutationResponse;
   if(opt.method==='DELETE')return [{object_path:old}];
   return [JSON.parse(opt.body)];
  }
  return [];
 };
 const page=new Function('api','coverContext','coverJpeg','crypto','eventCoverBucket','coverObjectPath','invalidateCoverReads','setTimeout','performance','Date',
  'let eventCoverPageSuspended=false,eventCoverPageEpoch=0;'+fn+';return {save:coverSave,suspend(){++eventCoverPageEpoch;eventCoverPageSuspended=true;},resume(){eventCoverPageSuspended=false;}};'
 )(api,()=>active,async()=>({size:10}),{randomUUID:()=> 'new'},'event-cover-photos',s=>s,()=>{},(fn,ms)=>setTimeout(fn,stallClaim||stallDelete||stallRequest?10:ms),{now:()=>elapsed},{now:()=>wallElapsed});
 return {calls,...page,releaseClaim:()=>releaseClaim?.(true),releaseDelete:()=>releaseDelete?.([]),releaseRequest:value=>releaseRequest?.(value)};
}
test('inline classic scripts parse',()=>{
 let count=0;
 for(const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)){
  if(!/\bsrc=/.test(m[1])){new Function(m[2]);count++;}
 }
 assert(count>0);
});
test('new cover: upload then metadata, no deletion',async()=>{
 const {calls,save}=fixture({old:null});await save('event',{},'user',1);
 assert.deepEqual(calls.map(c=>c.method),['GET','POST','POST']);
 assert.equal(calls[1].path,'/functions/v1/event-cover-upload');
});
test('replace: upload, publish metadata, then clean old object',async()=>{
 const {calls,save}=fixture();await save('event',{},'user',1);
 assert.deepEqual(calls.map(c=>c.method),['GET','POST','PATCH','POST','DELETE']);
 assert.match(calls[2].path,/object_path=eq\.event%2F00000000-0000-4000-8000-000000000001\.jpg/);
 assert.deepEqual(JSON.parse(calls[2].body),{object_path:'event/aaaaaaaa-0000-4000-8000-000000000001.jpg'});
 assert.deepEqual(JSON.parse(calls[3].body),{p_path:'event/00000000-0000-4000-8000-000000000001.jpg'});
 assert.deepEqual(JSON.parse(calls.at(-1).body),{prefixes:['event/00000000-0000-4000-8000-000000000001.jpg']});
});
test('remove: clear metadata before cleaning old object',async()=>{
 const {calls,save}=fixture();await save('event',null,'user',1);
 assert.deepEqual(calls.map(c=>c.method),['GET','DELETE','POST','DELETE']);
 assert.match(calls[1].path,/object_path=eq\.event%2F00000000-0000-4000-8000-000000000001\.jpg/);
});
test('ambiguous metadata error does not delete previous or uploaded object',async()=>{
 const {calls,save}=fixture({failMetadata:true});await assert.rejects(save('event',{},'user',1),e=>e.coverOutcomeUnconfirmed===true);
 assert.equal(calls.some(c=>c.method==='DELETE'),false);
});
test('unconfirmed write transport responses require a fresh editor snapshot; definitive rejections remain distinct',async()=>{
 const source=html.slice(start,html.indexOf('async function coverMetadata(',start));
 for(const method of ['GET','POST','PATCH','DELETE'])for(const status of [undefined,408,409,500,502,503,400,403,429]){
  const failure=Object.assign(Error('simulated response failure'),{status});
  const request=new Function('api',source+';return coverRequest;')(async()=>{throw failure;});
  await assert.rejects(request('/fixture',{method},()=>true),error=>{
   const uncertain=method!=='GET'&&(status===undefined||status===408||status===409||status>=500);
   assert.equal(error.coverOutcomeUnconfirmed===true,uncertain,method+' '+status);
   assert.equal(error.message,failure.message);
   if(!uncertain)assert.equal(error,failure);
   return true;
  });
 }
});
test('malformed gateway upload result is an unconfirmed mutation and cannot publish or delete',async()=>{
 for(const uploadPath of [null,'other/aaaaaaaa-0000-4000-8000-000000000001.jpg','event/../avatar.jpg']){
  const {calls,save}=fixture({uploadPath});await assert.rejects(save('event',{},'user',1),e=>e.coverOutcomeUnconfirmed===true);
  assert.deepEqual(calls.map(c=>c.method),['GET','POST']);
 }
});
test('malformed mutation representations fail closed for create, replace and remove',async()=>{
 for(const mutationResponse of [null,{},[null],[{}],[{object_path:null}],[{object_path:42}],[{},{}],[{object_path:''}],[{object_path:'other/aaaaaaaa-0000-4000-8000-000000000001.jpg'}],[{object_path:'event/bbbbbbbb-0000-4000-8000-000000000002.jpg'}]])
  for(const [old,file,methods] of [
   [null,{},['GET','POST','POST']],
   ['event/00000000-0000-4000-8000-000000000001.jpg',{},['GET','POST','PATCH']],
   ['event/00000000-0000-4000-8000-000000000001.jpg',null,['GET','DELETE']]
  ]){
   const {calls,save}=fixture({old,mutationResponse});
   await assert.rejects(save('event',file,'user',1),e=>e.coverOutcomeUnconfirmed===true);
   assert.deepEqual(calls.map(c=>c.method),methods);
   assert(!calls.some(c=>c.path==='/rest/v1/rpc/retire_event_cover'||c.path==='/storage/v1/object/event-cover-photos'));
  }
});
test('stale account context sends no request',async()=>{
 const {calls,save}=fixture({active:false});await assert.rejects(save('event',{},'user',1));
 assert.equal(calls.length,0);
});
test('draft migration uses private dedicated bucket, authenticated RLS and no object overwrite',()=>{
 assert.match(sql,/values \('event-cover-photos','event-cover-photos',false,5242880/);
 assert.match(sql,/enable row level security/i);
 assert.match(sql,/for insert to authenticated/);
 assert.match(sql,/grant update \(object_path\)/i);
 assert.doesNotMatch(sql,/on storage\.objects for update/i);
 assert.doesNotMatch(sql,/update storage\.buckets/i);
});

test('remove without a cover is a no-op',async()=>{
 const {calls,save}=fixture({old:null});await save('event',null,'user',1);
 assert.deepEqual(calls.map(c=>c.method),['GET']);
});
test('stale replacement does not delete previous or uploaded object',async()=>{
 const {calls,save}=fixture({stale:true});await assert.rejects(save('event',{},'user',1),/refresh and retry/);
 assert.deepEqual(calls.map(c=>c.method),['GET','POST','PATCH']);
});
test('stale or unauthorized removal cannot delete storage object',async()=>{
 const {calls,save}=fixture({stale:true});await assert.rejects(save('event',null,'user',1),/refresh and retry/);
 assert.deepEqual(calls.map(c=>c.method),['GET','DELETE']);
});
test('account switch while reading prevents any write',async()=>{
 const {calls,save}=fixture({switchAfterRead:true});await assert.rejects(save('event',{},'user',1),/context changed/);
 assert.deepEqual(calls.map(c=>c.method),['GET']);
});

test('pagehide and restore invalidate a save at every pre-cleanup network boundary',async()=>{
 for(const [hideAt,expected] of [
  ['read',['GET']],['upload',['GET','POST']],['publish',['GET','POST','PATCH']]
 ]){
  const {calls,save}=fixture({hideAt});
  await assert.rejects(save('event',{},'user',1),/context changed/);
  assert.deepEqual(calls.map(c=>c.method),expected);
 }
});
test('pagehide after retirement never dispatches storage deletion on restore',async()=>{
 const {calls,save}=fixture({hideAt:'retire'});await save('event',{},'user',1);
 assert.deepEqual(calls.map(c=>c.method),['GET','POST','PATCH','POST']);
});
test('suspended page and stale activity form epoch cannot upload; fresh save after restore works',async()=>{
 const f=fixture({old:null});f.suspend();
 await assert.rejects(f.save('event',{},'user',1),/context changed/);
 f.resume();
 await assert.rejects(f.save('event',{},'user',1,null,0),/context changed/);
 assert.equal(f.calls.length,0);
 await f.save('event',{},'user',1,null);
 assert.deepEqual(f.calls.map(c=>c.method),['GET','POST','POST']);
});
test('cleanup refuses false, null or ambiguous retirement responses',async()=>{
 for(const claim of [false,null,[],{retired:true}]){
  const {calls,save}=fixture({claim});await save('event',{},'user',1);
  assert.deepEqual(calls.map(c=>c.method),['GET','POST','PATCH','POST']);
 }
});
test('failed claim leaves old bytes for privileged cleanup',async()=>{
 const {calls,save}=fixture({failClaim:true});await save('event',{},'user',1);
 assert.deepEqual(calls.map(c=>c.method),['GET','POST','PATCH','POST']);
});
test('elapsed network budget rejects responses before delayed timeout callbacks',async()=>{
 for(const wallOnly of [false,true])for(const [expireAt,expected] of [['read',['GET']],['upload',['GET','POST']],['publish',['GET','POST','PATCH']]]){
  const {calls,save}=fixture({expireAt,wallOnly});
  await assert.rejects(save('event',{},'user',1),/timed out/);
  assert.deepEqual(calls.map(c=>c.method),expected);
  assert(calls.every(c=>c.signal.aborted));
 }
});
test('elapsed cleanup budget preserves published cover and never dispatches late deletion',async()=>{
 for(const wallOnly of [false,true]){
  const {calls,save}=fixture({expireAt:'retire',wallOnly});await save('event',{},'user',1);
  assert.deepEqual(calls.map(c=>c.method),['GET','POST','PATCH','POST']);
  assert(calls.at(-1).signal.aborted);
 }
});
test('account switch after retirement does not send storage deletion',async()=>{
 const {calls,save}=fixture({switchAfterClaim:true});await save('event',{},'user',1);
 assert.deepEqual(calls.map(c=>c.method),['GET','POST','PATCH','POST']);
});

test('foreign, malformed and stale gateway responses cannot publish a cover',async()=>{
 for(const opts of [{uploadPath:'other/aaaaaaaa-0000-4000-8000-000000000001.jpg'},{uploadPath:'event/../avatar.jpg'},{uploadPath:null},{switchAfterUpload:true}]){
  const {calls,save}=fixture(opts);await assert.rejects(save('event',{},'user',1));
  assert.deepEqual(calls.map(c=>c.method),['GET','POST']);
 }
});

const queueStart=html.indexOf('var eventCoverReads=new Map()');
const queueEnd=html.indexOf('async function coverJpeg(',queueStart);
assert(queueStart>=0&&queueEnd>queueStart);
function queueFixture({ignoreAbort=false}={}){
 const calls=[];let elapsed=0,wallElapsed=0;
 const api=(path,options,active)=>new Promise((resolve,reject)=>{
  assert(active());const call={id:options.headers['x-event-id'],signal:options.signal,active,resolve,reject};calls.push(call);
  if(!ignoreAbort)options.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true});
 });
 const make=new Function('api','AbortController','setTimeout','clearTimeout','performance','Date',
  'let session={user:{id:"owner"}},avatarAccountEpoch=1;'+html.slice(queueStart,queueEnd)+
  ';return {read:coverRead,invalidate:invalidateCoverReads,suspend(){eventCoverPageSuspended=true;invalidateCoverReads();},resume(){eventCoverPageSuspended=false;},switchAccount(){avatarAccountEpoch++;invalidateCoverReads();session={user:{id:"viewer"}};},state:()=>({running:coverReadRunning,pending:coverReadQueue.length,entries:eventCoverReads.size})};');
 return {...make(api,AbortController,setTimeout,clearTimeout,{now:()=>elapsed},{now:()=>wallElapsed}),calls,advance:(ms,wallOnly=false)=>{if(wallOnly)wallElapsed+=ms;else elapsed+=ms;}};
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('cover reads cap parallel gateway work, coalesce concurrent cards and do not cache completed links',async()=>{
 const q=queueFixture();
 const pending=Array.from({length:12},(_,i)=>q.read('event-'+i,'owner',1));
 assert.equal(q.read('event-0','owner',1),pending[0]);
 await tick();assert.equal(q.calls.length,4);assert.deepEqual(q.state(),{running:4,pending:8,entries:12});
 for(let i=0;i<12;i+=4){for(const c of q.calls.slice(i,i+4))c.resolve(c.id);await tick();assert(q.state().running<=4);}
 assert.deepEqual(await Promise.all(pending),Array.from({length:12},(_,i)=>'event-'+i));
 assert.deepEqual(q.state(),{running:0,pending:0,entries:0});
 const next=q.read('event-0','owner',1);await tick();assert.equal(q.calls.length,13);q.calls.at(-1).resolve('fresh');assert.equal(await next,'fresh');
});
test('gateway response after elapsed budget is discarded before timeout callback and fresh read works',async()=>{
 for(const wallOnly of [false,true]){
  const q=queueFixture();const pending=q.read('event','owner',1);await tick();
  const rejected=assert.rejects(pending,/timed out/);
  q.advance(15000,wallOnly);assert.equal(q.calls[0].active(),false);q.calls[0].resolve('late');
  await rejected;assert(q.calls[0].signal.aborted);assert.equal(q.state().entries,0);
  const fresh=q.read('event','owner',1);await tick();q.calls.at(-1).resolve('fresh');assert.equal(await fresh,'fresh');
 }
});
test('expired queued cards do not request new signed links after sleep or delayed dispatch',async()=>{
 for(const wallOnly of [false,true]){
  const q=queueFixture();
  const busy=Array.from({length:4},(_,i)=>q.read('busy-'+i,'owner',1));
  const settled=Promise.all(busy.map(p=>assert.rejects(p,/timed out/)));
  const stale=q.read('stale','owner',1),other=q.read('other','owner',1);
  const staleRejected=Promise.all([stale,other].map(p=>assert.rejects(p,/queue timed out/)));
  await tick();q.advance(30000,wallOnly);
  // A fresh consumer must not coalesce with an expired queued request.
  const fresh=q.read('stale','owner',1);assert.notEqual(fresh,stale);
  await staleRejected;
  q.calls.slice().forEach(c=>c.resolve('late'));await settled;await tick();
  assert.deepEqual(q.calls.map(c=>c.id),['busy-0','busy-1','busy-2','busy-3','stale']);
  q.calls.at(-1).resolve('fresh');assert.equal(await fresh,'fresh');
  assert.deepEqual(q.state(),{running:0,pending:0,entries:0});
 }
});
test('draining without another caller rejects a queued card that outlived its budget',async()=>{
 const q=queueFixture();
 const busy=Array.from({length:4},(_,i)=>q.read('busy-'+i,'owner',1));
 const settled=Promise.all(busy.map(p=>assert.rejects(p,/timed out/)));
 const stale=q.read('stale','owner',1),rejected=assert.rejects(stale,/queue timed out/);
 await tick();q.advance(30000,true);
 q.calls.slice().forEach(c=>c.resolve('late'));await settled;await rejected;await tick();
 assert.equal(q.calls.length,4);assert.deepEqual(q.state(),{running:0,pending:0,entries:0});
});
test('detached queued cards are discarded before making gateway requests',async()=>{
 const q=queueFixture();let attached=true;
 const busy=Array.from({length:4},(_,i)=>q.read('busy-'+i,'owner',1));
 const stale=q.read('detached','owner',1,()=>attached);
 const rejected=assert.rejects(stale,/canceled/);attached=false;
 await tick();q.calls[0].resolve('done');await rejected;await tick();
 assert.equal(q.calls.some(c=>c.id==='detached'),false);
 q.calls.slice(1).forEach(c=>c.resolve('done'));await Promise.all(busy);
});
test('cover mutation invalidation cancels obsolete request and allows a fresh read',async()=>{
 const q=queueFixture();const old=q.read('event','owner',1);const rejected=assert.rejects(old,/canceled/);
 await tick();q.invalidate('event');const fresh=q.read('event','owner',1);await rejected;await tick();
 assert(q.calls[0].signal.aborted);assert.equal(q.calls.length,2);
 q.calls[1].resolve('new');assert.equal(await fresh,'new');assert.equal(q.state().entries,0);
});
test('account switch cancels in-flight and queued reads and never sends an old queued request',async()=>{
 const q=queueFixture(),old=Array.from({length:8},(_,i)=>q.read('old-'+i,'owner',1));
 const rejected=Promise.all(old.map(p=>assert.rejects(p,/canceled/)));
 await tick();q.switchAccount();await rejected;await tick();
 assert.equal(q.calls.length,4);assert(q.calls.every(c=>c.signal.aborted));assert.deepEqual(q.state(),{running:0,pending:0,entries:0});
 const fresh=q.read('event','viewer',2);await tick();q.calls.at(-1).resolve('fresh');assert.equal(await fresh,'fresh');
});
test('cover queue has a bounded backlog and refuses excess without starting another request',async()=>{
 const q=queueFixture(),pending=Array.from({length:52},(_,i)=>q.read('event-'+i,'owner',1));
 const rejected=Promise.all(pending.map(p=>assert.rejects(p,/canceled/)));
 await assert.rejects(q.read('excess','owner',1),/queue full/);await tick();
 assert.equal(q.calls.length,4);assert.equal(q.state().pending,48);q.invalidate();await rejected;await tick();
 assert.deepEqual(q.state(),{running:0,pending:0,entries:0});
});

test('stale photo-editor snapshot fails before any upload, retirement or removal',async()=>{
 for(const expected of [null,'event/00000000-0000-4000-8000-000000000002.jpg']){
  for(const file of [{},null]){
   const {calls,save}=fixture();await assert.rejects(save('event',file,'user',1,expected),/refresh and retry/);
   assert.deepEqual(calls.map(c=>c.method),['GET']);
  }
 }
 const {calls,save}=fixture({old:null});await assert.rejects(save('event',{},'user',1,'event/00000000-0000-4000-8000-000000000001.jpg'),/refresh and retry/);
 assert.deepEqual(calls.map(c=>c.method),['GET']);
});
test('matching snapshot allows normal compare-and-set',async()=>{
 const {calls,save}=fixture();await save('event',{},'user',1,'event/00000000-0000-4000-8000-000000000001.jpg');
 assert.deepEqual(calls.map(c=>c.method),['GET','POST','PATCH','POST','DELETE']);
});
test('malformed cover metadata never becomes an empty snapshot or a storage path',async()=>{
 for(const metadataResponse of [null,{},[{object_path:'other/00000000-0000-4000-8000-000000000001.jpg'}],[{object_path:'event/../avatar.jpg'}],[{},{}]]){
  const {calls,save}=fixture({metadataResponse});await assert.rejects(save('event',{},'user',1),/Invalid cover metadata/);
  assert.deepEqual(calls.map(c=>c.method),['GET']);
 }
});

const pickerStart=html.indexOf('function activityPhotoCreateAllowed('),pickerEnd=html.indexOf('async function coverJpeg(',pickerStart);
assert(pickerStart>=0&&pickerEnd>pickerStart);
function pickerFixture(){
 const file={files:[{}],disabled:false,events:[],dispatchEvent(e){this.events.push(e.type);},set value(v){if(v==='')this.files=[];}};
 const edit={value:''},group={value:''},help={textContent:''};
 const document={getElementById:id=>({activityPhoto:file,activityPhotoHelp:help,editEventId:edit,eventGroupId:group})[id]};
 const create=new Function('document','Event','coverText','let session={user:{id:"owner"}};'+html.slice(pickerStart,pickerEnd)+';return {sync:syncActivityPhotoPicker,allowed:activityPhotoCreateAllowed,guest(){session=null;}};');
 return {...create(document,Event,(sk,de)=>sk),file,edit,group,help};
}
test('create picker cannot carry a selected photo into an existing activity edit',()=>{
 const p=pickerFixture();p.sync('new');assert.equal(p.file.disabled,false);assert.equal(p.file.files.length,1);
 p.edit.value='existing';p.sync('edit');assert.equal(p.file.disabled,true);assert.equal(p.file.files.length,0);assert.deepEqual(p.file.events,['change']);assert.match(p.help.textContent,/Spravovať fotku/);
 p.edit.value='';p.sync('new');assert.equal(p.file.disabled,false);assert.equal(p.file.files.length,0);
});
test('group mode blocks the picker even before group ID is populated; guest and busy states are safe',()=>{
 const p=pickerFixture();p.sync('group');assert.equal(p.file.disabled,true);assert.equal(p.file.files.length,0);
 p.group.value='group';assert.equal(p.allowed(),false);p.group.value='';p.sync('',true);assert.equal(p.file.disabled,true);
 p.sync();assert.equal(p.file.disabled,false);p.file.files=[{}];p.guest();p.sync();assert.equal(p.file.disabled,true);assert.equal(p.file.files.length,0);
});
test('activity submit selects a photo only in create mode and requires an empty cover snapshot',()=>{
 assert.match(html,/const coverAllowed=activityPhotoCreateAllowed\(\);if\(!coverAllowed\)syncActivityPhotoPicker\(\);const selectedCover=coverAllowed\?/);
 assert.match(html,/coverPageEpoch=eventCoverPageEpoch/);
 assert.match(html,/await coverSave\(written\[0\]\.id,selectedCover,saveUser,coverEpoch,null,coverPageEpoch\)/);
 assert.doesNotMatch(html,/editId\?undefined:null/);
});


// Header preflight is intentionally independent from the image decoder.
const photoPreview=readFileSync('activity-photo-preview.js','utf8');
const preflight=new Function('document',photoPreview+';return {dimensions:activityPhotoDimensions,inspect:inspectActivityPhoto};')({addEventListener(){}});
const pngHeaderFixture=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAYAAACzzX7wAAAAFUlEQVR4nGPUiKpoYMADmPBJUkcBAME4AYKzkDyVAAAAAElFTkSuQmCC','base64');
const jpegHeader=(w,h,marker=192)=>Buffer.from([255,216,255,marker,0,11,8,h>>8,h&255,w>>8,w&255,1,1,17,0,255,218,0,8,1,1,0,0,63,0,17,255,217]);
function webpHeader(w,h){
 const b=Buffer.alloc(26);
 b.write('RIFF',0);b.writeUInt32LE(18,4);b.write('WEBPVP8L',8);b.writeUInt32LE(5,16);b[20]=47;
 b.writeUInt32LE((w-1)|((h-1)<<14),21);return b;
}
test('image headers support common static formats and progressive JPEG',async()=>{
 assert.deepEqual(preflight.dimensions(pngHeaderFixture,'image/png'),{width:8,height:4});
 for(const marker of [192,193,194])assert.deepEqual(preflight.dimensions(jpegHeader(2000,1000,marker),'image/jpeg'),{width:2000,height:1000});
 assert.deepEqual(preflight.dimensions(webpHeader(400,200),'image/webp'),{width:400,height:200});
 assert.deepEqual(await preflight.inspect(new Blob([pngHeaderFixture],{type:'image/png'})),{width:8,height:4});
});
test('preflight rejects huge dimensions, malformed and mislabelled images before decoding',async()=>{
 const huge=Buffer.from(pngHeaderFixture);huge.writeUInt32BE(10000,16);huge.writeUInt32BE(10000,20);
 for(const [bytes,type] of [[huge,'image/png'],[jpegHeader(20000,1),'image/jpeg'],[webpHeader(10000,10000),'image/webp'],[pngHeaderFixture,'image/jpeg'],[pngHeaderFixture.subarray(0,30),'image/png'],[jpegHeader(0,100),'image/jpeg'],[jpegHeader(100,100,195),'image/jpeg'],[webpHeader(100,100).subarray(0,24),'image/webp']]){
  assert.throws(()=>preflight.dimensions(bytes,type));
 }
 await assert.rejects(preflight.inspect(new Blob([Buffer.alloc(5242881)],{type:'image/png'})));
});
test('JPEG preflight rejects ambiguous frames and incomplete or invalid scan structure',async()=>{
 const good=jpegHeader(8,4),frame=good.subarray(2,15),scan=good.subarray(15,-2),eoi=good.subarray(-2);
 const change=(offset,value)=>{const copy=Buffer.from(good);copy[offset]=value;return copy;};
 const malformed=[
  change(11,0),change(11,2),change(13,0),change(13,0x51),change(14,4),
  Buffer.concat([good.subarray(0,15),jpegHeader(20000,1).subarray(2,15),scan,eoi]),
  Buffer.concat([good.subarray(0,-2),frame,scan,eoi]),
  Buffer.concat([good.subarray(0,15),eoi]),good.subarray(0,-2),
  change(20,2),change(21,0x40),
  Buffer.concat([good.subarray(0,-2),Buffer.from([255,220,0,4,0,8]),eoi])
 ];
 for(const bytes of malformed){
  assert.throws(()=>preflight.dimensions(bytes,'image/jpeg'));
  await assert.rejects(preflight.inspect(new Blob([bytes],{type:'image/jpeg'})));
 }
 // Structural fixtures only: stuffed FF, restarts, APP metadata and more
 // than one scan are legal; the native decoder still validates entropy.
 const progressive=jpegHeader(8,4,194),app=Buffer.from([255,225,0,5,255,192,0]);
 const positive=[
  good,
  Buffer.concat([good.subarray(0,2),app,good.subarray(2)]),
  Buffer.concat([good.subarray(0,-2),Buffer.from([255,0,42,255,208,42]),eoi]),
  Buffer.concat([progressive.subarray(0,-2),scan,eoi])
 ];
 for(const bytes of positive)assert.deepEqual(preflight.dimensions(bytes,'image/jpeg'),{width:8,height:4});
});
test('animated PNG and WebP are refused rather than allocating multiple decoded frames',()=>{
 const animated=Buffer.from(pngHeaderFixture);animated.write('acTL',37);
 assert.throws(()=>preflight.dimensions(animated,'image/png'));
 const animation=Buffer.alloc(18);animation.write('VP8X',0);animation.writeUInt32LE(10,4);animation[8]=2;
 const animatedWebp=Buffer.concat([webpHeader(10,10).subarray(0,12),animation,webpHeader(10,10).subarray(12)]);animatedWebp.writeUInt32LE(animatedWebp.length-8,4);
 assert.throws(()=>preflight.dimensions(animatedWebp,'image/webp'));
});
test('WebP preflight rejects ambiguous reconstruction order and nonzero RIFF padding',async()=>{
 const chunk=(name,body=Buffer.alloc(0))=>{
  const b=Buffer.alloc(8+body.length+(body.length%2));b.write(name);b.writeUInt32LE(body.length,4);body.copy(b,8);return b;
 };
 const riff=(...chunks)=>{const b=Buffer.concat([webpHeader(1,1).subarray(0,12),...chunks]);b.writeUInt32LE(b.length-8,4);return b;};
 const frame=webpHeader(8,4).subarray(12);
 const extended=Buffer.alloc(10);extended[4]=7;extended[7]=3;
 const canvas=chunk('VP8X',extended),icc=chunk('ICCP',Buffer.from([1])),alpha=chunk('ALPH',Buffer.from([0]));
 const lossy=chunk('VP8 ',Buffer.from([0,0,0,157,1,42,8,0,4,0]));
 const metadata=chunk('EXIF',Buffer.from([1])),unknown=chunk('test',Buffer.from([1]));
 const badPad=Buffer.from(frame);badPad[badPad.length-1]=1;
 const malformed=[riff(frame,canvas),riff(unknown,frame),riff(badPad),riff(canvas,frame,icc),riff(canvas,icc,icc,frame),riff(canvas,alpha,frame),riff(canvas,lossy,alpha),riff(canvas,alpha,icc,lossy),riff(alpha,frame)];
 for(const bytes of malformed){
  assert.throws(()=>preflight.dimensions(bytes,'image/webp'));
  await assert.rejects(preflight.inspect(new Blob([bytes],{type:'image/webp'})));
 }
 for(const bytes of [riff(frame),riff(lossy),riff(canvas,frame),riff(canvas,icc,frame,metadata,unknown),riff(canvas,alpha,lossy)]){
  assert.deepEqual(preflight.dimensions(bytes,'image/webp'),{width:8,height:4});
 }
});
test('PNG preflight rejects ambiguous headers and missing or discontinuous image data',async()=>{
 const head=pngHeaderFixture.subarray(0,33),data=pngHeaderFixture.subarray(33,-12),end=pngHeaderFixture.subarray(-12);
 const chunk=(name,body=Buffer.alloc(0))=>{
  const b=Buffer.alloc(body.length+12);b.writeUInt32BE(body.length,0);b.write(name,4);body.copy(b,8);return b;
 };
 const duplicate=Buffer.from(head.subarray(8));duplicate.writeUInt32BE(20000,8);
 const badMethod=Buffer.from(head);badMethod[26]=1;
 const badDepth=Buffer.from(head);badDepth[24]=1;
 const indexed=Buffer.from(head);indexed[25]=3;
 const palette=chunk('PLTE',Buffer.from([0,0,0]));
 const malformed=[
  Buffer.concat([head,duplicate,data,end]),
  Buffer.concat([head,end]),
  Buffer.concat([head,chunk('IDAT'),end]),
  Buffer.concat([head,data,chunk('tEXt'),data,end]),
  Buffer.concat([badMethod,data,end]),
  Buffer.concat([badDepth,data,end]),
  Buffer.concat([indexed,data,end]),
  Buffer.concat([indexed,palette,palette,data,end]),
  Buffer.concat([indexed,data,palette,end])
 ];
 for(const bytes of malformed){
  assert.throws(()=>preflight.dimensions(bytes,'image/png'));
  await assert.rejects(preflight.inspect(new Blob([bytes],{type:'image/png'})));
 }
 // Zero-length IDAT chunks and ancillary chunks outside the data run are legal.
 assert.deepEqual(preflight.dimensions(Buffer.concat([head,chunk('tEXt'),chunk('IDAT'),data,chunk('IDAT'),chunk('tEXt'),end]),'image/png'),{width:8,height:4});
 assert.deepEqual(preflight.dimensions(Buffer.concat([indexed,palette,data,end]),'image/png'),{width:8,height:4});
});
test('cover conversion preflights before createImageBitmap, including manager inputs',async()=>{
 let decodes=0;
 const source=html.slice(html.indexOf('const COVER_PROCESS_TIMEOUT='),html.indexOf('// Bound each cover request'));
 const convert=new Function('inspectActivityPhoto','createImageBitmap','coverText',source+';return coverJpeg;')(preflight.inspect,()=>{decodes++;throw Error('unexpected decode');},(sk)=>sk);
 await assert.rejects(convert(new Blob([jpegHeader(10000,10000)],{type:'image/jpeg'})),/40 megapixelov/);
 assert.equal(decodes,0);
});

// A lost retirement response or slow deletion must not block a committed save.
test('cleanup deadline releases save and ignores late successful retirement',async()=>{
 const {calls,save,releaseClaim}=fixture({stallClaim:true});await save('event',{},'user',1);
 assert.deepEqual(calls.map(c=>c.method),['GET','POST','PATCH','POST']);
 assert.equal(calls.at(-1).signal.aborted,true);
 releaseClaim();await tick();assert.equal(calls.some(c=>c.method==='DELETE'),false);
});
test('cleanup deadline releases remove even when storage deletion is unresolved',async()=>{
 const {calls,save,releaseDelete}=fixture({stallDelete:true});await save('event',null,'user',1);
 assert.deepEqual(calls.map(c=>c.method),['GET','DELETE','POST','DELETE']);
 assert.equal(calls.at(-1).signal.aborted,true);
 assert.equal(calls[2].signal,calls[3].signal);
 releaseDelete();await tick();assert.equal(calls.length,4);
});

// Bound the pre-publication stages, including an API implementation that
// waits on refresh or never settles despite AbortSignal.
test('stalled metadata read cannot start upload or leave the manager waiting',async()=>{
 const {calls,save,releaseRequest}=fixture({stallRequest:'GET'});
 await assert.rejects(save('event',{},'user',1),/timed out/);
 assert.deepEqual(calls.map(c=>c.method),['GET']);assert(calls[0].signal.aborted);
 releaseRequest([]);await tick();assert.equal(calls.length,1);
});
test('stalled upload never publishes even after a late success',async()=>{
 const {calls,save,releaseRequest}=fixture({stallRequest:'POST'});
 await assert.rejects(save('event',{},'user',1),/timed out/);
 assert.deepEqual(calls.map(c=>c.method),['GET','POST']);assert(calls[1].signal.aborted);
 releaseRequest({object_path:'event/aaaaaaaa-0000-4000-8000-000000000001.jpg'});
 await tick();assert.equal(calls.length,2);
});
test('ambiguous publication or removal timeout never retires old or new paths',async()=>{
 for(const method of ['PATCH','DELETE']){
  const {calls,save,releaseRequest}=fixture({stallRequest:method});
  await assert.rejects(save('event',method==='DELETE'?null:{},'user',1),/timed out/);
  const expected=method==='PATCH'?['GET','POST','PATCH']:['GET','DELETE'];
  assert.deepEqual(calls.map(c=>c.method),expected);assert(calls.at(-1).signal.aborted);
  releaseRequest([{object_path:'event/00000000-0000-4000-8000-000000000001.jpg'}]);
  await tick();assert.deepEqual(calls.map(c=>c.method),expected);
 }
});
test('cover requests give upload more time than metadata and force a fresh manager snapshot on timeout',()=>{
 assert.match(html,/timeout=15000/);
 assert.match(html,/body:blob\},active,45000\)/);
 assert.match(html,/if\(error\?\.message==="Cover request timed out; refresh and retry"\)\{\s*ready=false/);
 assert.match(html,/saving its photo could not be confirmed/);
});

 
// Local image decoding and canvas encoding have their own deadline, independent of fetch.
const processStart=html.indexOf('const COVER_PROCESS_TIMEOUT=');
const processEnd=html.indexOf('// Bound each cover request',processStart);
assert(processStart>=0&&processEnd>processStart);
function localPhotoFixture({preflight=()=>Promise.resolve(),decode,encode,active=()=>true}={}){
 let closeCount=0,drawCount=0,decodeCount=0,timer=null,elapsed=0,wallElapsed=0;
 const bitmap={width:8,height:4,close(){closeCount++;}};
 const convert=new Function('coverText','inspectActivityPhoto','createImageBitmap','document','activityPhotoMaxSide','activityPhotoMaxPixels','setTimeout','clearTimeout','performance','Date',html.slice(processStart,processEnd)+';return coverJpeg;')(
  (sk,de,en)=>en,preflight,()=>{decodeCount++;return decode?decode(bitmap):Promise.resolve(bitmap);},
  {createElement:()=>({getContext:()=>({fillRect(){},drawImage(){drawCount++;}}),toBlob:cb=>encode?encode(cb):cb({type:'image/jpeg',size:5})})},
  10000,40000000,(callback,ms)=>{assert.equal(ms,20000);timer=callback;return 1;},()=>{timer=null;},{now:()=>elapsed},{now:()=>wallElapsed}
 );
 return {run:()=>convert({type:'image/png',size:10},active),expire:()=>{assert(timer);timer();},stats:()=>({closeCount,drawCount,decodeCount}),advance:(wallOnly=false)=>{if(wallOnly)wallElapsed=20000;else elapsed=20000;},hasTimer:()=>Boolean(timer)};
}
test('local cover conversion succeeds and releases bitmap and timer',async()=>{
 const f=localPhotoFixture();assert.equal((await f.run()).size,5);
 assert.deepEqual(f.stats(),{closeCount:1,drawCount:1,decodeCount:1});assert.equal(f.hasTimer(),false);
});
test('late preflight completion never starts decode',async()=>{
 let release;const f=localPhotoFixture({preflight:()=>new Promise(r=>release=r)});
 const promise=f.run();f.expire();await assert.rejects(promise,/processing timed out/);
 release();await tick();assert.equal(f.stats().decodeCount,0);assert.equal(f.hasTimer(),false);
});
test('late decoded bitmap is closed without drawing after timeout',async()=>{
 let release;const f=localPhotoFixture({decode:b=>new Promise(r=>release=()=>r(b))});
 const promise=f.run();await tick();f.expire();await assert.rejects(promise,/processing timed out/);
 release();await tick();assert.deepEqual(f.stats(),{closeCount:1,drawCount:0,decodeCount:1});
});
test('stalled canvas encoding releases bitmap before timeout and ignores late result',async()=>{
 let callback;const f=localPhotoFixture({encode:cb=>callback=cb});
 const promise=f.run();await tick();assert.equal(f.stats().closeCount,1);f.expire();
 await assert.rejects(promise,/processing timed out/);callback({type:'image/jpeg',size:5});await tick();assert.equal(f.hasTimer(),false);
});
test('elapsed conversion budget rejects late preflight, decode and encode before timer delivery',async()=>{
 for(const wallOnly of [false,true])for(const phase of ['preflight','decode','encode']){
  let release;
  const f=localPhotoFixture(phase==='preflight'?{preflight:()=>new Promise(r=>release=r)}:
   phase==='decode'?{decode:b=>new Promise(r=>release=()=>r(b))}:
   {encode:cb=>release=()=>cb({type:'image/jpeg',size:5})});
  const pending=f.run();await tick();assert(release);f.advance(wallOnly);release();
  await assert.rejects(pending,/processing timed out/);
  assert.deepEqual(f.stats(),phase==='preflight'?{closeCount:0,drawCount:0,decodeCount:0}:
   phase==='decode'?{closeCount:1,drawCount:0,decodeCount:1}:{closeCount:1,drawCount:1,decodeCount:1});
  assert.equal(f.hasTimer(),false);
 }
});
test('account switch during decode cannot draw or return a JPEG',async()=>{
 let active=true,release;const f=localPhotoFixture({active:()=>active,decode:b=>new Promise(r=>release=()=>r(b))});
 const promise=f.run();await tick();active=false;release();await assert.rejects(promise,/processing canceled/);
 assert.deepEqual(f.stats(),{closeCount:1,drawCount:0,decodeCount:1});assert.equal(f.hasTimer(),false);
});
test('inactive account never starts local processing',async()=>{
 let calls=0;const f=localPhotoFixture({active:()=>false,preflight:()=>{calls++;return Promise.resolve();}});
 await assert.rejects(f.run(),/processing canceled/);assert.equal(calls,0);assert.equal(f.hasTimer(),false);
});


 // Preview lifetime is independent of the save operation. Simulate browser
 // decode, cancellation and timer expiry without wall-clock sleeps.
 function previewLifecycleFixture({fallback=false,objectUrlFailure=false}={}){
  const handlers={},formHandlers={},windowHandlers={},imageHandlers=new Map();
  const inspections=[],decodes=[],revoked=[];
  let timer=null,created=0,elapsed=0,wallElapsed=0;
  const input={files:[],disabled:false,addEventListener:(k,fn)=>handlers[k]=fn,form:{addEventListener:(k,fn)=>formHandlers[k]=fn},set value(v){if(v==='')this.files=[];}};
  const preview={hidden:true,naturalWidth:8,naturalHeight:4,src:'',removeAttribute(k){if(k==='src')this.src='';},addEventListener(k,fn){imageHandlers.set(k,fn);},removeEventListener(k,fn){if(imageHandlers.get(k)===fn)imageHandlers.delete(k);}};
  if(!fallback)preview.decode=()=>new Promise((resolve,reject)=>decodes.push({resolve,reject}));
  const status={textContent:''};
  const inspect=()=>new Promise((resolve,reject)=>inspections.push({resolve,reject}));
  const url={createObjectURL:()=>{if(objectUrlFailure)throw Error('URL unavailable');return 'blob:'+ ++created;},revokeObjectURL:x=>revoked.push(x)};
  const source=photoPreview.slice(photoPreview.indexOf('const activityPhotoPreviewTimeout='));
  const attach=new Function('document','window','URL','setTimeout','clearTimeout','inspectActivityPhoto','activityPhotoMaxSide','activityPhotoMaxPixels','performance','Date',source+';return attachActivityPhotoPreview;')(
   {addEventListener(){}},{addEventListener:(k,fn)=>windowHandlers[k]=fn},url,
   (fn,ms)=>{assert.equal(ms,15000);timer=fn;return fn;},fn=>{if(timer===fn)timer=null;},inspect,16384,40000000,{now:()=>elapsed},{now:()=>wallElapsed}
  );
  attach(input,preview,status);
  return {input,preview,status,revoked,inspections,decodes,imageHandlers,select(){input.files=[{}];return handlers.change();},expire:()=>{assert(timer);timer();},reset:()=>formHandlers.reset(),hide:()=>windowHandlers.pagehide(),created:()=>created,advance:(wallOnly=false)=>{if(wallOnly)wallElapsed=15000;else elapsed=15000;},hasTimer:()=>Boolean(timer)};
 }
 test('preview stays hidden until successful decode and revokes URL on reset',async()=>{
  const f=previewLifecycleFixture();const pending=f.select();f.inspections[0].resolve();await tick();
  assert(f.preview.hidden);assert.match(f.status.textContent,/Checking photo/);
  f.decodes[0].resolve();await pending;assert(!f.preview.hidden);assert.match(f.status.textContent,/Preview ready/);assert(!f.hasTimer());
  f.reset();assert(f.preview.hidden);assert.deepEqual(f.revoked,['blob:1']);
 });
 test('preview timeout during inspection ignores late completion and clears input',async()=>{
  const f=previewLifecycleFixture();const pending=f.select();f.expire();await pending;
  f.inspections[0].resolve();await tick();assert.equal(f.created(),0);assert(f.preview.hidden);assert.equal(f.input.files.length,0);assert.match(f.status.textContent,/timed out/);
 });
 test('preview timeout during decode revokes object URL and ignores late result',async()=>{
  const f=previewLifecycleFixture();const pending=f.select();f.inspections[0].resolve();await tick();
  f.expire();await pending;f.decodes[0].resolve();await tick();
  assert(f.preview.hidden);assert.deepEqual(f.revoked,['blob:1']);assert(!f.hasTimer());
 });
 test('elapsed preview budget rejects late inspection and decode before timer delivery',async()=>{
  for(const wallOnly of [false,true])for(const phase of ['inspect','decode','fallback']){
   const f=previewLifecycleFixture({fallback:phase==='fallback'});const pending=f.select();
   if(phase==='inspect'){f.advance(wallOnly);f.inspections[0].resolve();}
   else{
    f.inspections[0].resolve();await tick();f.advance(wallOnly);
    if(phase==='fallback')f.imageHandlers.get('load')();else f.decodes[0].resolve();
   }
   await pending;assert(f.preview.hidden);assert.equal(f.input.files.length,0);
   assert.match(f.status.textContent,/timed out/);assert.equal(f.hasTimer(),false);
   assert.deepEqual(f.revoked,phase==='inspect'?[]:['blob:1']);
   assert.equal(f.imageHandlers.size,0);
  }
 });
 test('new selection is not cleared or made visible by a stale decode failure',async()=>{
  const f=previewLifecycleFixture();const old=f.select();f.inspections[0].resolve();await tick();
  const fresh=f.select();await old;f.inspections[1].resolve();await tick();
  f.decodes[0].reject(Error('stale'));await tick();assert(f.preview.hidden);assert.equal(f.input.files.length,1);assert(f.hasTimer());
  f.decodes[1].resolve();await fresh;assert(!f.preview.hidden);assert.deepEqual(f.revoked,['blob:1']);assert(!f.hasTimer());
 });
 test('reset and pagehide cancel pending preview immediately',async()=>{
  for(const action of ['reset','hide']){
   const f=previewLifecycleFixture();const pending=f.select();f.inspections[0].resolve();await tick();
   f[action]();await pending;f.decodes[0].resolve();await tick();
   assert(f.preview.hidden);assert.deepEqual(f.revoked,['blob:1']);assert(!f.hasTimer());
  }
 });
 test('decode and object URL failures clear selection without advertising readiness',async()=>{
  for(const objectUrlFailure of [false,true]){
   const f=previewLifecycleFixture({objectUrlFailure});const pending=f.select();f.inspections[0].resolve();await tick();
   if(!objectUrlFailure)f.decodes[0].reject(Error('decode failed'));await pending;
   assert(f.preview.hidden);assert.equal(f.input.files.length,0);assert.match(f.status.textContent,/could not be loaded/);assert(!f.hasTimer());
  }
 });
 test('load-event fallback removes handlers on timeout',async()=>{
  const f=previewLifecycleFixture({fallback:true});const pending=f.select();f.inspections[0].resolve();await tick();
  assert.equal(f.imageHandlers.size,2);f.expire();await pending;
  assert.equal(f.imageHandlers.size,0);assert(f.preview.hidden);assert.deepEqual(f.revoked,['blob:1']);
 });
 test('load-event fallback accepts only actual loaded nonzero dimensions',async()=>{
  const f=previewLifecycleFixture({fallback:true});const pending=f.select();f.inspections[0].resolve();await tick();
  f.preview.naturalWidth=0;f.imageHandlers.get('load')();await pending;
  assert(f.preview.hidden);assert.equal(f.imageHandlers.size,0);assert.equal(f.input.files.length,0);
 });
 test('disabled picker does not start preview work or create a URL',async()=>{
  const f=previewLifecycleFixture();f.input.disabled=true;await f.select();assert.equal(f.inspections.length,0);assert.equal(f.created(),0);assert(!f.hasTimer());
 });

test('cover read scheduled for a detached card is canceled before gateway invocation',async()=>{
 const q=queueFixture();let attached=true;
 const pending=q.read('event','owner',1,()=>attached);
 const rejected=assert.rejects(pending,/canceled/);attached=false;
 await rejected;await tick();assert.equal(q.calls.length,0);
 assert.deepEqual(q.state(),{running:0,pending:0,entries:0});
});
test('all detached consumers invalidate a pending gateway guard and late result',async()=>{
 const q=queueFixture();let attached=true;
 const pending=q.read('event','owner',1,()=>attached);
 const rejected=assert.rejects(pending,/canceled/);
 await tick();assert(q.calls[0].active());attached=false;
 assert.equal(q.calls[0].active(),false);q.calls[0].resolve('late');
 await rejected;await tick();assert.deepEqual(q.state(),{running:0,pending:0,entries:0});
});
test('new attached coalesced consumer keeps a pending cover request valid',async()=>{
 const q=queueFixture();let oldAttached=true;
 const old=q.read('event','owner',1,()=>oldAttached);await tick();
 const fresh=q.read('event','owner',1,()=>true);oldAttached=false;
 assert.equal(fresh,old);assert(q.calls[0].active());q.calls[0].resolve('fresh');
 assert.equal(await fresh,'fresh');await tick();assert.equal(q.state().entries,0);
});

test('a new card cannot revive a signing request after all original consumers detach',async()=>{
 for(const ignoreAbort of [false,true]){
  const q=queueFixture({ignoreAbort});let attached=true;
  const old=q.read('event','owner',1,()=>attached);
  const oldSettled=old.then(()=>false,()=>true);
  await tick();attached=false;
  assert.equal(q.calls[0].active(),false);
  const fresh=q.read('event','owner',1);await tick();
  // Even an abort-ignoring transport must not hand the old result to the new card.
  const independent=fresh!==old,aborted=q.calls[0].signal.aborted;
  if(ignoreAbort||!independent)q.calls[0].resolve('stale');
  await tick();
  if(q.calls.length>1)q.calls[1].resolve('fresh');
  assert.equal(await fresh,'fresh');
  assert(independent&&aborted&&await oldSettled);
  assert.equal(q.calls.length,2);
  assert.equal(q.state().entries,0);
 }
});

test('new cards start a fresh read when an attached signing request has already expired',async()=>{
 for(const wallOnly of [false,true])for(const ignoreAbort of [false,true]){
  const q=queueFixture({ignoreAbort});
  const old=q.read('event','owner',1);
  const oldOutcome=old.then(value=>({value}),error=>({error}));
  await tick();q.advance(15000,wallOnly);
  assert.equal(q.calls[0].active(),false);
  const fresh=q.read('event','owner',1);
  const freshOutcome=fresh.then(value=>({value}),error=>({error}));
  await tick();
  // Settle the obsolete transport even if it did not obey abort.
  q.calls[0].resolve('stale');await tick();
  if(q.calls.length>1)q.calls[1].resolve('fresh');
  assert.match((await oldOutcome).error?.message||'',/timed out/);
  assert.deepEqual(await freshOutcome,{value:'fresh'});
  assert.notEqual(fresh,old);assert(q.calls[0].signal.aborted);
  assert.equal(q.calls.length,2);
  await tick();assert.deepEqual(q.state(),{running:0,pending:0,entries:0});
 }
});

function coverImageFixture(){
 let attached=true,timer=null,ms=null,elapsed=0,wallElapsed=0;const removed=[];
 const img={hidden:true,naturalWidth:8,src:'',onload:null,onerror:null,removeAttribute(k){removed.push(k);if(k==='src')this.src='';}};
 const start=html.indexOf('const COVER_IMAGE_TIMEOUT='),end=html.indexOf('function clearRenderedEventCovers(',start);
 assert(start>=0&&end>start);
 const create=new Function('setTimeout','clearTimeout','performance','Date',html.slice(start,end)+';return createCoverImageLifecycle;')(
  (fn,delay)=>{timer=fn;ms=delay;return fn;},id=>{if(timer===id)timer=null;},{now:()=>elapsed},{now:()=>wallElapsed});
 const lifecycle=create(img,()=>attached);
 return {img,removed,...lifecycle,detach:()=>{attached=false;},expire:()=>{assert(timer);timer();},hasTimer:()=>Boolean(timer),delay:()=>ms,advance:(ms,wallOnly=false)=>{if(wallOnly)wallElapsed+=ms;else elapsed+=ms;}};
}
test('cover image is hidden until a successful load and disposed on rerender',()=>{
 const f=coverImageFixture();f.show('signed');
 assert(f.img.hidden);assert.equal(f.delay(),15000);
 f.img.onload();assert(!f.img.hidden);assert(!f.hasTimer());
 f.dispose();assert(f.img.hidden);assert.equal(f.img.src,'');assert(!f.active());assert.equal(f.img.onload,null);
});
test('stalled image drops signed source and ignores stale load callback',()=>{
 const f=coverImageFixture();f.show('signed');const late=f.img.onload;
 f.expire();late();assert(f.img.hidden);assert.equal(f.img.src,'');assert(!f.hasTimer());
 f.show('second');assert.equal(f.img.src,'');
});
test('image load arriving after elapsed budget is discarded before queued timeout',()=>{
 for(const wallOnly of [false,true]){
  const f=coverImageFixture();f.show('signed');f.advance(15000,wallOnly);f.img.onload();
  assert(f.img.hidden);assert.equal(f.img.src,'');assert(!f.hasTimer());
 }
});
test('detached or failed image never becomes visible',()=>{
 for(const mode of ['detach','error','empty']){
  const f=coverImageFixture();f.show('signed');
  if(mode==='detach')f.detach();if(mode==='empty')f.img.naturalWidth=0;
  if(mode==='error')f.img.onerror();else f.img.onload();
  assert(f.img.hidden);assert.equal(f.img.src,'');assert(!f.hasTimer());
 }
});
test('dispose before gateway response prevents image request; dispose during load suppresses late callback',()=>{
 const a=coverImageFixture();a.dispose();a.show('signed');assert(!a.img.src);assert(!a.hasTimer());
 const b=coverImageFixture();b.show('signed');const late=b.img.onload;b.dispose();late();
 assert(b.img.hidden);assert(!b.img.src);assert(!b.hasTimer());
});
test('cover image lifecycle is wired into render and uses validated same-origin signed path',()=>{
 assert.match(html,/function render\(\)\{\s*clearRenderedEventCovers\(\)/);
 assert.match(html,/renderedEventCoverDisposers\.add\(image\.dispose\)/);
 assert.match(html,/image\.show\(API\+"\/storage\/v1"\+signed\.signedURL\)/);
});

test('suspended document cancels in-flight and queued cover reads and refuses fresh requests until restored',async()=>{
 const q=queueFixture();
 const pending=Array.from({length:6},(_,i)=>q.read('event-'+i,'owner',1));
 const rejected=Promise.all(pending.map(p=>assert.rejects(p,/canceled/)));
 await tick();assert.equal(q.calls.length,4);
 q.suspend();await rejected;await tick();
 assert(q.calls.every(c=>c.signal.aborted));
 assert.deepEqual(q.state(),{running:0,pending:0,entries:0});
 await assert.rejects(q.read('hidden','owner',1),/canceled/);
 assert.equal(q.calls.length,4);
 q.resume();const fresh=q.read('event-0','owner',1);await tick();
 assert.equal(q.calls.length,5);q.calls.at(-1).resolve('fresh');assert.equal(await fresh,'fresh');
});
test('page lifecycle clears rendered sources, disconnects observer and invalidates reads before one persisted restore',()=>{
 const start=html.indexOf('function suspendEventCoverPage()');
 const end=html.indexOf('window.addEventListener("pagehide",suspendEventCoverPage)',start);
 assert(start>=0&&end>start);
 let disposed=0,disconnected=0,invalidated=0,renders=0,retired=0;
 const editors=new Set();const retire=()=>{retired++;editors.delete(retire);};editors.add(retire);
 const page=new Function('clearRenderedEventCovers','invalidateCoverReads','render','disconnect','eventCoverEditorDisposers',
  'let eventCoverPageSuspended=false,eventCoverPageEpoch=0,eventCoverObserver={disconnect};'+html.slice(start,end)+
  ';return {suspend:suspendEventCoverPage,resume:resumeEventCoverPage,state:()=>({suspended:eventCoverPageSuspended,epoch:eventCoverPageEpoch,observer:eventCoverObserver})};'
 )(()=>disposed++,()=>invalidated++,()=>renders++,()=>disconnected++,editors);
 page.suspend();
 assert.equal(retired,1);assert.equal(editors.size,0);
 assert.deepEqual(page.state(),{suspended:true,epoch:1,observer:null});
 assert.deepEqual([disposed,disconnected,invalidated,renders],[1,1,1,0]);
 page.resume({persisted:false});assert(page.state().suspended);assert.equal(renders,0);
 page.resume({persisted:true});page.resume({persisted:true});
 assert(!page.state().suspended);assert.equal(page.state().epoch,1);assert.equal(renders,1);
 assert.match(html,/window\.addEventListener\("pageshow",resumeEventCoverPage\)/);
 assert.match(html,/if\(eventCoverPageSuspended\|\|!user\|\|!a\.id\|\|a\.group_id\)return/);
});


// Profile and activity-chat conversion share the same bounded decoder.
function sharedPhotoFixture({inspect=preflight.inspect,decode,encode,active=()=>true}={}){
 let closed=0,drawn=0,decodes=0,timer=null,elapsed=0,wallElapsed=0,canvas;
 const bitmap={width:8,height:4,close(){closed++;}};
 const start=html.indexOf('const PROFILE_PHOTO_TIMEOUT='),end=html.indexOf('async function manageProfilePhotos(',start);
 assert(start>=0&&end>start);
 const convert=new Function('inspectActivityPhoto','createImageBitmap','document','activityPhotoMaxSide','activityPhotoMaxPixels','setTimeout','clearTimeout','performance','Date',html.slice(start,end)+';return prepareProfilePhoto;')(
  inspect,()=>{decodes++;return decode?decode(bitmap):Promise.resolve(bitmap);},
  {createElement:()=>canvas={width:0,height:0,getContext:()=>({fillRect(){},drawImage(){drawn++;}}),toBlob:cb=>encode?encode(cb):cb({type:'image/jpeg',size:5})}},
  16384,40000000,(cb,ms)=>{assert.equal(ms,20000);timer=cb;return 1;},()=>{timer=null;},{now:()=>elapsed},{now:()=>wallElapsed}
 );
 const file=new Blob([jpegHeader(8,4)],{type:'image/jpeg'});
 return {run:(input=file)=>convert(input,active),expire:()=>{assert(timer);timer();},advance:(wallOnly=false)=>{if(wallOnly)wallElapsed=20000;else elapsed=20000;},stats:()=>({closed,drawn,decodes,canvasWidth:canvas?.width??0}),hasTimer:()=>Boolean(timer)};
}
test('shared photo conversion preserves the 12 MiB source allowance and 500 KiB JPEG output',async()=>{
 const source=new Blob([jpegHeader(8,4),new Uint8Array(6*1024*1024)],{type:'image/jpeg'});
 await assert.rejects(preflight.inspect(source));
 assert.deepEqual(await preflight.inspect(source,12*1024*1024),{width:8,height:4});
 const f=sharedPhotoFixture();assert.equal((await f.run(source)).size,5);
 assert.deepEqual(f.stats(),{closed:1,drawn:1,decodes:1,canvasWidth:0});assert(!f.hasTimer());
});
test('shared photo preflight rejects oversized or animated raster before decode',async()=>{
 const f=sharedPhotoFixture(),huge=new Blob([jpegHeader(10000,10000)],{type:'image/jpeg'});
 await assert.rejects(f.run(huge),/dimensions/);assert.equal(f.stats().decodes,0);
 const animated=Buffer.from(pngHeaderFixture);animated.write('acTL',37);
 await assert.rejects(f.run(new Blob([animated],{type:'image/png'})));
 assert.equal(f.stats().decodes,0);assert(!f.hasTimer());
});
test('shared photo deadline retires late bitmaps and stalled canvas buffers',async()=>{
 for(const phase of ['inspect','decode','encode']){
  let release;
  const f=sharedPhotoFixture(phase==='inspect'?{inspect:()=>new Promise(r=>release=r)}:
    phase==='decode'?{decode:b=>new Promise(r=>release=()=>r(b))}:
    {encode:cb=>release=()=>cb({type:'image/jpeg',size:5})});
  const pending=f.run();
  for(let i=0;i<20&&!release;i++)await tick();
  assert(release);f.expire();await assert.rejects(pending,/timed out/);
  assert.equal(f.stats().canvasWidth,0);release();await tick();
  assert.deepEqual(f.stats(),phase==='inspect'?{closed:0,drawn:0,decodes:0,canvasWidth:0}:
    phase==='decode'?{closed:1,drawn:0,decodes:1,canvasWidth:0}:{closed:1,drawn:1,decodes:1,canvasWidth:0});
  assert(!f.hasTimer());
 }
});
test('shared photo checks monotonic time and account changes before drawing',async()=>{
 for(const elapsed of [false,true]){
  let release,active=true;
  const f=sharedPhotoFixture({active:()=>active,decode:b=>new Promise(r=>release=()=>r(b))});
  const pending=f.run();for(let i=0;i<20&&!release;i++)await tick();assert(release);
  if(elapsed)f.advance();else active=false;
  release();await assert.rejects(pending,elapsed?/timed out/:/Photo changed/);
  assert.deepEqual(f.stats(),{closed:1,drawn:0,decodes:1,canvasWidth:0});assert(!f.hasTimer());
 }
});

// A device may suspend performance.now() and defer timer callbacks during sleep.
test('shared photo refuses late inspection, bitmap and encode completions on either elapsed clock',async()=>{
 for(const wallOnly of [false,true])for(const phase of ['inspect','decode','encode']){
  let release;
  const f=sharedPhotoFixture(phase==='inspect'?{inspect:()=>new Promise(r=>release=r)}:
   phase==='decode'?{decode:b=>new Promise(r=>release=()=>r(b))}:
   {encode:cb=>release=()=>cb({type:'image/jpeg',size:5})});
  const pending=f.run();const denied=assert.rejects(pending,/timed out/);
  for(let i=0;i<20&&!release;i++)await tick();
  assert(release);f.advance(wallOnly);release();await denied;await tick();
  assert.deepEqual(f.stats(),phase==='inspect'?{closed:0,drawn:0,decodes:0,canvasWidth:0}:
   phase==='decode'?{closed:1,drawn:0,decodes:1,canvasWidth:0}:{closed:1,drawn:1,decodes:1,canvasWidth:0});
  assert(!f.hasTimer());
 }
});
