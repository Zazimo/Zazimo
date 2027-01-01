const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const html=readFileSync(require('node:path').join(__dirname,'..','index.html'),'utf8');
const start=html.indexOf('async function acceptFriendshipAtQuota('),end=html.indexOf('function friendControls(',start);
assert.ok(start>=0&&end>start);
const accept=runInNewContext(html.slice(start,end)+'\nacceptFriendshipAtQuota',{encodeURIComponent});
const f={id:'fixture-id',requester_id:'peer',recipient_id:'viewer',status:'pending'},row={...f,status:'accepted'};
test('known requester quota refusal leaves pending without replay or additional requests',async()=>{
 const calls=[];const mock=async(path,o)=>{calls.push([path,o]);throw Error('Free: daily new contact limit reached');};
 assert.equal(await accept(f,'viewer','peer',()=>true,mock),'limit');
 assert.equal(calls.length,1);assert.equal(calls[0][1].method,'PATCH');assert.ok(calls[0][0].includes('&status=eq.pending'));assert.ok(calls[0][0].includes('requester_id=eq.peer'));assert.ok(calls[0][0].includes('recipient_id=eq.viewer'));
});
test('lost reply confirms only the exact accepted row via a read; never replays mutation',async()=>{
 const calls=[];const mock=async(path,o)=>{calls.push(o.method||'GET');if(o.method)throw Error('lost');return [row];};
 assert.equal(await accept(f,'viewer','peer',()=>true,mock),'accepted');assert.deepEqual(calls,['PATCH','GET']);
});
test('zero rows or unrelated row stays unconfirmed; stale account never reads or writes',async()=>{
 const calls=[];const mock=async(path,o)=>{calls.push(o.method||'GET');return o.method?[]:[{...row,recipient_id:'foreign'}];};
 assert.equal(await accept(f,'viewer','peer',()=>true,mock),'unknown');assert.deepEqual(calls,['PATCH','GET']);
 assert.equal(await accept(f,'other','peer',()=>true,mock),'unknown');
 assert.equal(await accept(f,'viewer','peer',()=>false,mock),'unknown');
 assert.deepEqual(calls,['PATCH','GET']);
 let active=true;const race=async(path,o)=>{active=false;throw Error('lost');};
 assert.equal(await accept(f,'viewer','peer',()=>active,race),'unknown');
});
