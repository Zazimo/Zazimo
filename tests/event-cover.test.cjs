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
function fixture({old='event/old.jpg',failMetadata=false,active=true}={}){
 const calls=[];
 const api=async(path,opt={},guard=()=>true)=>{
  if(!guard())throw Error('context');
  calls.push({path,method:opt.method||'GET',body:opt.body});
  if(!opt.method)return old?[{object_path:old}]:[];
  if(path.includes('on_conflict')){
   if(failMetadata)throw Error('metadata');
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
 assert.deepEqual(calls.map(c=>c.method),['GET','POST','POST','DELETE']);
 assert.deepEqual(JSON.parse(calls.at(-1).body),{prefixes:['event/old.jpg']});
});
test('remove: clear metadata before cleaning old object',async()=>{
 const {calls,save}=fixture();await save('event',null,'user',1);
 assert.deepEqual(calls.map(c=>c.method),['GET','DELETE','DELETE']);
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
 assert.doesNotMatch(sql,/on storage\.objects for update/i);
 assert.doesNotMatch(sql,/update storage\.buckets/i);
});
