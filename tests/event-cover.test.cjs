// Run from the repository root: node --test tests/event-cover.test.cjs
const {readFileSync}=require('node:fs');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const html=readFileSync('index.html','utf8');
const sql=readFileSync('supabase/drafts/event_cover_photos.sql','utf8');
const start=html.indexOf('async function coverSave(');
const end=html.indexOf('function appendEventCover(',start);
assert(start>=0&&end>start,'coverSave must exist');
const fn=html.slice(start,end);
function fixture({old='event/old.jpg',failMetadata=false,active=true,stale=false,switchAfterRead=false}={}){
 const calls=[];
 const api=async(path,opt={},guard=()=>true)=>{
  if(!guard())throw Error('context');
  calls.push({path,method:opt.method||'GET',body:opt.body});
  if(!opt.method){if(switchAfterRead)active=false;return old?[{object_path:old}]:[];}
  if(path.startsWith('/rest/v1/event_cover_photos')){
   if(failMetadata)throw Error('metadata');
   if(stale)return [];
   if(opt.method==='DELETE')return [{object_path:old}];
   return [JSON.parse(opt.body)];
  }
  return [];
 };
 const save=new Function('api','coverContext','coverJpeg','crypto','eventCoverBucket','coverObjectPath',fn+';return coverSave;')(api,()=>active,async()=>({size:10}),{randomUUID:()=> 'new'},'event-cover-photos',s=>s);
 return {calls,save};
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
});
test('replace: upload, publish metadata, then clean old object',async()=>{
 const {calls,save}=fixture();await save('event',{},'user',1);
 assert.deepEqual(calls.map(c=>c.method),['GET','POST','PATCH','DELETE']);
 assert.match(calls[2].path,/object_path=eq\.event%2Fold\.jpg/);
 assert.deepEqual(JSON.parse(calls[2].body),{object_path:'event/new.jpg'});
 assert.deepEqual(JSON.parse(calls.at(-1).body),{prefixes:['event/old.jpg']});
});
test('remove: clear metadata before cleaning old object',async()=>{
 const {calls,save}=fixture();await save('event',null,'user',1);
 assert.deepEqual(calls.map(c=>c.method),['GET','DELETE','DELETE']);
 assert.match(calls[1].path,/object_path=eq\.event%2Fold\.jpg/);
});
test('ambiguous metadata error does not delete previous or uploaded object',async()=>{
 const {calls,save}=fixture({failMetadata:true});await assert.rejects(save('event',{},'user',1));
 assert.equal(calls.some(c=>c.method==='DELETE'),false);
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

test('failed metadata reads can be retried without evicting a newer request',async()=>{
 const begin=html.indexOf('function coverRead('),finish=html.indexOf('async function coverJpeg(',begin);
 assert(begin>=0&&finish>begin);
 const cache=new Map();let calls=0,rejectFirst;
 const api=()=>{calls++;return calls===1?new Promise((_,reject)=>{rejectFirst=reject;}):Promise.resolve([{object_path:'event/new.jpg'}]);};
 const read=new Function('api','coverContext','eventCoverReads',html.slice(begin,finish)+';return coverRead;')(api,()=>true,cache);
 const initial=read('event','user',1);
 assert.equal(read('event','user',1),initial);
 rejectFirst(Error('temporary network failure'));
 await assert.rejects(initial,/temporary network failure/);
 assert.equal(cache.size,0);
 const retry=read('event','user',1);
 assert.equal(await retry,'event/new.jpg');
 assert.equal(read('event','user',1),retry);
 assert.equal(calls,2);
});
test('late failure from an old render cannot evict a newer lookup',async()=>{
 const begin=html.indexOf('function coverRead('),finish=html.indexOf('async function coverJpeg(',begin);
 const cache=new Map();let rejectOld,calls=0;
 const api=()=>++calls===1?new Promise((_,reject)=>{rejectOld=reject;}):Promise.resolve([{object_path:'event/new.jpg'}]);
 const read=new Function('api','coverContext','eventCoverReads',html.slice(begin,finish)+';return coverRead;')(api,()=>true,cache);
 const old=read('event','user',1);cache.clear();
 const current=read('event','user',1);
 rejectOld(Error('late network failure'));
 await assert.rejects(old,/late network failure/);
 assert.equal(await current,'event/new.jpg');assert.equal(read('event','user',1),current);
 assert.equal(calls,2);
});
