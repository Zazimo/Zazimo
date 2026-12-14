// Guard shared staging fixtures. Never remove a block that this run did not
// positively create, and never unblock a replacement with a different timestamp.
export function assertOwnedActiveShares(rows,ownedIds){
 if(!Array.isArray(rows)||rows.some(row=>!row||!ownedIds.has(row.share_id)))
  throw new Error('Staging GPS fixtures have unrelated active shares');
}

export async function withOwnedTestBlock({create,remove,exercise,blockerId,blockedId}){
 const response=await create();
 if(!response.ok)throw new Error('Staging block failed; no cleanup attempted');
 const rows=await response.json();
 if(!Array.isArray(rows)||rows.length!==1||rows[0].blocker_id!==blockerId||
    rows[0].blocked_id!==blockedId||typeof rows[0].created_at!=='string'||
    !Number.isFinite(Date.parse(rows[0].created_at)))
  throw new Error('Staging block ownership unconfirmed; manual fixture inspection required');
 const stamp=rows[0].created_at;
 try{
  return await exercise();
 }finally{
  const cleanup=await remove(stamp);
  if(!cleanup.ok)throw new Error('Staging block cleanup failed');
  const removed=await cleanup.json();
  if(!Array.isArray(removed)||removed.length!==1||
     removed[0].blocker_id!==blockerId||removed[0].blocked_id!==blockedId||
     removed[0].created_at!==stamp)
   throw new Error('Staging block cleanup unconfirmed; manual fixture inspection required');
 }
}

// A successful HTTP status alone does not establish that a share is inactive.
// Stop is idempotent: true or false is valid, but the sender must no longer read it.
export async function stopAndVerifyOwnedShare({stop,read}){
 const result=await stop();
 if(typeof result!=='boolean')throw new Error('Staging GPS stop acknowledgement invalid');
 const rows=await read();
 if(!Array.isArray(rows)||rows.length!==0)
  throw new Error('Staging GPS share still readable or cleanup unconfirmed');
}
