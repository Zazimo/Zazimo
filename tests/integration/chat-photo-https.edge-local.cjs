// Real Auth, Edge runtime and PostgREST on the pair job's throwaway CLI stack.
const {randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const host='http://127.0.0.1:54321', path='/functions/v1/activity-chat-photo';
const origin='https://zazimo.github.io';
async function exerciseEdge({cfg,organizer,participant,withBlock,setPremium,sql}){
  assert.ok([host,'http://localhost:54321'].includes(cfg.API_URL));
  assert.equal(sql('select scope from private.chat_staging_marker'),'activity-chat-v1');
  for(const a of [organizer,participant])assert.match(a.id,/^[a-f0-9-]{36}$/);
  const event=randomUUID();
  sql(`insert into public.events(id,organizer_id,title,starts_at) values ('${event}','${organizer.id}','Local photo test',now()+interval '1 day');
       insert into public.event_participants(event_id,user_id) values ('${event}','${participant.id}');`);
  setPremium(false);
  async function call(route,token,body,extra={},method='POST'){
    const r=await fetch(host+route,{method,signal:AbortSignal.timeout(30000),redirect:'error',
      headers:{'content-type':'application/json',origin,apikey:cfg.ANON_KEY,authorization:'Bearer '+token,...extra},
      body:body==null?undefined:Buffer.isBuffer(body)?body:JSON.stringify(body)});
    const data=await r.json().catch(()=>null);
    return {status:r.status,data};
  }
  async function login({email,password,id}){
    const r=await call('/auth/v1/token?grant_type=password',cfg.ANON_KEY,{email,password});
    assert.ok(r.data?.access_token&&r.data?.user.id===id);
    return r.data.access_token;
  }
  const [a,b]=await Promise.all([organizer,participant].map(login));
  assert.match(cfg.PUBLISHABLE_KEY || '',/^sb_publishable_[\w-]+$/);
  const quota=async(token,used,max_photos)=>{
    const r=await call('/rest/v1/rpc/my_event_chat_photo_quota',token,{p_event_id:event});
    assert.equal(r.status,200);assert.deepEqual(r.data,{used,max_photos});
  };
  const browser=await chromium.launch();
  let jpeg;
  try {
    const page=await browser.newPage();
    jpeg=Buffer.from(await page.evaluate(()=>{
      const c=document.createElement('canvas');c.width=1200;c.height=960;
      const ctx=c.getContext('2d');ctx.fillStyle='#ffae44';ctx.fillRect(0,0,c.width,c.height);
      return c.toDataURL('image/jpeg',.84).split(',')[1];
    }),'base64');
  } finally {await browser.close();}
  const head={'x-zazimo-event-id':event,'content-type':'image/jpeg','x-zazimo-caption':encodeURIComponent('Výlet 🏔️')};
  const upload=(token,id,bytes=jpeg)=>call(path,token,bytes,{...head,'x-zazimo-request-id':id});
  const requested=['authorization','apikey','content-type','x-zazimo-event-id','x-zazimo-caption','x-zazimo-request-id'];
  const preflight=await fetch(host+path,{method:'OPTIONS',headers:{origin,'access-control-request-method':'POST',
    'access-control-request-headers':requested.join(', ')},
    signal:AbortSignal.timeout(45000)});
  // The local Kong proxy may answer OPTIONS directly. Check that the actual
  // non-cookie browser request is allowed, then exercise the handler's own
  // origin restriction on POST with an otherwise valid login.
  const allowed=preflight.headers.get('access-control-allow-origin');
  const permits=name=>(preflight.headers.get('access-control-allow-'+name)||'').toLowerCase().split(/\s*,\s*/);
  console.log('Edge preflight HTTP',preflight.status,'origin',allowed,'methods',permits('methods'),'headers',permits('headers'));
  assert.ok(preflight.ok&&[origin,'*'].includes(allowed));
  assert.ok(permits('methods').includes('post'));
  assert.ok(requested.every(name=>permits('headers').includes(name)));
  const other=await call(path,a,jpeg,{...head,origin:'https://other.invalid','x-zazimo-request-id':randomUUID()});
  console.log('Unrelated origin HTTP',other.status);
  assert.equal(other.status,403);
  assert.equal(other.data?.error,'origin_denied');
  const noMember=await call(path,cfg.ANON_KEY,jpeg,{...head,apikey:cfg.PUBLISHABLE_KEY,'x-zazimo-request-id':randomUUID()});
  console.log('No signed-in member HTTP',noMember.status);
  assert.equal(noMember.status,401);
  assert.equal(noMember.data?.error,'sign_in_required');
  await quota(a,0,5);
  const denied=await call('/rest/v1/rpc/authorize_event_chat_jpeg',a,{p_actor:organizer.id,p_event_id:event,p_request_id:randomUUID(),p_body:'x',p_photo:jpeg.toString('base64')});
  assert.ok([401,403,404].includes(denied.status));
  const bad=await upload(a,randomUUID(),Buffer.from('bad file'));
  console.log('Corrupt image HTTP',bad.status);assert.equal(bad.status,422);
  const first=randomUUID(),good=await upload(a,first);
  console.log('Validated camera JPEG HTTP',good.status);
  assert.equal(good.status,201);
  assert.match(good.data.id,/^[a-f0-9-]{36}$/);
  assert.deepEqual(good.data,{id:good.data.id,event_id:event,author_id:organizer.id});
  const link='/rest/v1/event_chat_photos?select=message_id,image_base64,mime&message_id=eq.'+good.data.id;
  const read=()=>call(link,b,null,{},'GET');
  const received=(await read()).data;
  assert.ok(received?.length===1&&received[0].mime==='image/jpeg'&&received[0].image_base64.startsWith('/9j/'));
  assert.equal((await upload(a,first)).data.id,good.data.id);
  await quota(a,1,5);await quota(b,0,5);
  await withBlock(async()=>{
    assert.deepEqual((await read()).data,[]);
    assert.equal((await upload(b,randomUUID())).status,403);
  });
  assert.equal((await read()).data.length,1);
  // Fill the Free limit, then use an active entitlement on the same account.
  for(let i=1;i<5;i++)assert.equal((await upload(a,randomUUID())).status,201);
  await quota(a,5,5);
  const next=randomUUID(),rejected=await upload(a,next);
  assert.equal(rejected.status,409);assert.equal(rejected.data?.error,'chat_photo_limit');
  assert.equal((await upload(a,first)).data.id,good.data.id);
  setPremium(true);await quota(a,5,20);await quota(b,0,5);
  assert.equal((await upload(a,next)).status,201);
  for(let i=6;i<20;i++)assert.equal((await upload(a,randomUUID())).status,201);
  await quota(a,20,20);
  const overPremium=await upload(a,randomUUID());
  assert.equal(overPremium.status,409);
  assert.equal(overPremium.data?.error,'chat_photo_limit');
  assert.equal((await upload(a,first)).data.id,good.data.id);
  setPremium(false);await quota(a,20,5);
  assert.equal((await upload(a,randomUUID())).status,409);
  assert.equal(sql(`select count(*) from public.event_chat_messages where event_id='${event}'`),'20');
  assert.equal((await read()).data.length,1);
  sql(`delete from public.event_participants where event_id='${event}' and user_id='${participant.id}'`);
  assert.equal((await upload(b,randomUUID())).status,403);
  assert.deepEqual((await read()).data,[]);
  console.log('Local Edge authenticated JPEG, retries, rejection at 6 and 21, upgrade, expiry, blocked peer and withdrawal passed.');
  // All three clients reuse the organizer who just filled 20 Premium
  // slots. The staging rate guard counts 30 messages per minute across
  // events. Wait for room for the whole case before starting any uploads.
  async function waitForRoom(needed){
    const delay=()=>Number(sql(`select coalesce((
      select ceil(extract(epoch from (created_at+interval '1 minute'-now())) * 1000)
      from public.event_chat_messages
      where author_id='${organizer.id}' and created_at > now()-interval '1 minute'
      order by created_at desc offset ${30-needed} limit 1
    ),0)`));
    const ms=delay();
    assert.ok(Number.isSafeInteger(ms) && ms>=0 && ms<=60000);
    if(ms){
      console.log('Waiting for the local organizer message window before the next case.');
      await new Promise(resolve=>setTimeout(resolve,ms+250));
      assert.equal(delay(),0,'The organizer must have enough room for this activity');
    }
  }
  // Repeat with the first and the final Free slot. Upload the four earlier
  // photos through Edge as well, so real quota enforcement remains active.
  for(const [client,file,holdRefresh] of [
    ['Pages baseline',process.argv[4],false],
    ['Mobile recovery',process.argv[5],true],
    ['Standalone photo fix',process.argv[6],true],
  ]){
    console.log('Testing',client);
    const html=readFileSync(file,'utf8');
    for(const initial of [0,4]){
      await waitForRoom(initial+1);
      const pagesEvent=randomUUID();
      sql(`insert into public.events(id,organizer_id,title,starts_at) values ('${pagesEvent}','${organizer.id}','Pages test',now()+interval '1 day');
           insert into public.event_participants(event_id,user_id) values ('${pagesEvent}','${participant.id}');`);
      const previous=[];
      for(let i=0;i<initial;i++){
        const r=await call(path,a,jpeg,{...head,'x-zazimo-event-id':pagesEvent,'x-zazimo-request-id':randomUUID()});
        assert.equal(r.status,201,client+" fixture upload "+(i+1)+" HTTP "+r.status);
        assert.match(r.data.id,/^[a-f0-9-]{36}$/);
        previous.push(r.data.id);
      }
      const verifyCount=extra=>{
        assert.equal(sql(`select count(*)=${initial+extra} and count(f.message_id)=${initial+extra}
          from public.event_chat_messages m left join public.event_chat_photos f on f.message_id=m.id
          where m.event_id='${pagesEvent}'`),'t');
      };
      verifyCount(0);
      await require('./chat-photo-https.pages-local.cjs').exercisePages({
        html,key:cfg.PUBLISHABLE_KEY,event:pagesEvent,initial,holdRefresh,
        owner:{id:organizer.id,token:a},member:{id:participant.id,token:b},
        verifySingle(){verifyCount(1);},
      });
      verifyCount(0);
      const remaining=await call('/rest/v1/rpc/my_event_chat_photo_quota',a,{p_event_id:pagesEvent});
      assert.deepEqual(remaining.data,{used:initial,max_photos:5});
      if(initial)assert.equal(sql(`select count(*) from public.event_chat_photos
        where message_id in ('${previous.join("','")}')`),String(initial));
      console.log('Reopened Pages chat recovered Free slot',initial+1,'and retraction restored the original quota.');
    }
  }
}
module.exports={exerciseEdge};
