import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertOwnedActiveShares,withOwnedTestBlock} from './gps-fixture-guard.mjs';

const row={blocker_id:'a',blocked_id:'b',created_at:'2026-12-14T12:00:00.123456+00:00'};
const response=(rows,ok=true)=>({ok,json:async()=>rows});
test('GPS fixtures reject unrelated active shares before block revocation',()=>{
 assertOwnedActiveShares([],new Set());
 assertOwnedActiveShares([{share_id:'owned'}],new Set(['owned']));
 for(const rows of [null,[null],[{share_id:'foreign'}],[{share_id:'owned'},{share_id:'foreign'}]])
  assert.throws(()=>assertOwnedActiveShares(rows,new Set(['owned'])),/unrelated/);
});
test('failed or ambiguous block creation never deletes an existing block',async()=>{
 for(const create of [async()=>response([],false),async()=>{throw Error('timeout')},
  async()=>response([{...row,blocker_id:'other'}]),async()=>response([{...row,created_at:'bad'}]),
  async()=>response([]),async()=>response([row,row])]){
  let removed=0,exercised=0;
  await assert.rejects(withOwnedTestBlock({create,blockerId:'a',blockedId:'b',
   remove:async()=>{removed++;return response([row])},exercise:async()=>{exercised++}}));
  assert.equal(removed,0);assert.equal(exercised,0);
 }
});
test('confirmed block is cleaned with its exact timestamp even if assertions fail',async()=>{
 for(const fail of [false,true]){
  let removed=0;
  const run=withOwnedTestBlock({create:async()=>response([row]),blockerId:'a',blockedId:'b',
   remove:async stamp=>{assert.equal(stamp,row.created_at);removed++;return response([row])},
   exercise:async()=>{if(fail)throw Error('exercise failed');return 42}});
  if(fail)await assert.rejects(run,/exercise failed/);else assert.equal(await run,42);
  assert.equal(removed,1);
 }
});
test('zero-row or mismatched cleanup cannot be reported as success',async()=>{
 for(const cleanup of [response([]),response([{...row,created_at:'different'}]),response([row],false)])
  await assert.rejects(withOwnedTestBlock({create:async()=>response([row]),blockerId:'a',blockedId:'b',
   remove:async()=>cleanup,exercise:async()=>{}}),/cleanup/);
});
