const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const html=readFileSync(require('node:path').join(__dirname,'..','index.html'),'utf8');
const slice=(from,to)=>{let a=html.indexOf(from),b=html.indexOf(to,a);assert.ok(a>=0&&b>a);return html.slice(a,b)};
const deadline=slice('async function readEventAttachmentMetadata(','// Storage list rows are untrusted metadata');
const validator=slice('function validEventAttachmentFolder(','// Bind each signed capability');
const methods=slice('function validEventWaitlistReceipt(','function mountEventWaitlist(');
const {validEventWaitlistReceipt:valid,requestEventWaitlist:request}=runInNewContext(deadline+'\n'+validator+'\n'+methods+'\n({validEventWaitlistReceipt,requestEventWaitlist})',{performance,setTimeout,clearTimeout,AbortController});
const event='10000000-0000-4000-8000-000000000001',user='00000000-0000-4000-8000-000000000002',row={event_id:event,user_id:user,state:'waiting',position:1,promoted_at:null};
test('only exact caller, event, state and position are accepted',()=>{
 assert.ok(valid(row,event,user));
 assert.ok(valid({...row,state:'joined',position:null,promoted_at:'2027-01-01T10:00:00Z'},event,user));
 for(const bad of [{...row,event_id:user},{...row,user_id:event},{...row,position:0},{...row,position:1.5},{...row,state:'other'},{...row,promoted_at:'2027-01-01T10:00:00Z'},{...row,state:'full'},{...row,state:'joined',position:null,promoted_at:'invalid'}])assert.equal(valid(bad,event,user),false);
});
test('waitlist exact RPC and caller guard; no client-supplied user id',async()=>{
 let calls=0;
 const mock=async(path,o,guard)=>{calls++;assert.ok(guard());assert.equal(path,'/rest/v1/rpc/event_waitlist_action');assert.equal(o.method,'POST');assert.equal(o.cache,'no-store');assert.equal(o.redirect,'error');assert.deepEqual(JSON.parse(o.body),{p_event:event,p_action:'join'});return row;};
 assert.equal((await request(event,user,'join',new AbortController(),()=>true,mock)).position,1);
 await assert.rejects(request(event,user,'join',new AbortController(),()=>false,mock));
 await assert.rejects(request(event,user,'bad',new AbortController(),()=>true,mock));
 assert.equal(calls,1);
});
test('mutations never replay when the receipt is malformed or lost',async()=>{
 let calls=0;
 await assert.rejects(request(event,user,'leave',new AbortController(),()=>true,async()=>{calls++;return {...row,user_id:event};}));
 await assert.rejects(request(event,user,'join',new AbortController(),()=>true,async()=>{calls++;throw Error('lost reply');}));
 assert.equal(calls,2);
});
