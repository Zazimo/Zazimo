// Run only in a clean, disposable GitHub runner. No remote project or secrets.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomBytes, randomUUID} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {stagingBody} from '../../db/build-gps-staging.mjs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';

assert(process.env.GITHUB_ACTIONS === 'true' && process.env.RUNNER_ENVIRONMENT === 'github-hosted',
       'Disposable GitHub-hosted runner required');
assert(process.env.ZAZIMO_RUN_HOSTED_GPS === 'false' && !process.env.ZAZIMO_STAGING_URL,
       'Hosted GPS must be disabled');
// Reuse the exact HTTP assertions, including the offline negative controls.
// The separate hosted test remains disabled and receives no configuration.
const {runGps} = await import('../gps-hosted-staging.test.mjs');
const api = 'http://127.0.0.1:54321';
const {PATH, HOME, CI} = process.env;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function sql(input, file = false, setup = false) {
  const args = ['-X','-w','-qAt','-h','127.0.0.1','-p','54322','-U','postgres','-d','postgres',
                '-v','ON_ERROR_STOP=1'];
  if (file) args.push('-f','tests/db/gps-local-auth.sql');
  const r = spawnSync('psql', args, {encoding:'utf8', input, timeout:40000,
    env:{PATH, PGPASSWORD:'postgres', PGCONNECT_TIMEOUT:'5', PGOPTIONS:'-c zazimo.gps_fixture=local-only'}});
  if (r.status !== 0) throw Error(file || setup ? 'Local staging rehearsal failed: '+r.stderr : 'Local SQL check failed');
  return r.stdout.trim();
}

function rehearseStaging() {
  const body = stagingBody();
  const open = "begin isolation level read committed; set local zazimo.gps_target='isolated-staging';\n";
  const absent = "select to_regclass('public.live_location_shares') is null and to_regclass('public.user_blocks') is null "+
    "and to_regclass('public.premium_entitlements') is null and to_regprocedure('private.revoke_gps_on_block()') is null";
  assert.equal(sql(absent),'t');
  sql(open+body+'rollback;',false,true);
  assert.equal(sql(absent),'t','GPS installation did not roll back');
  sql(open+body+'commit;',false,true);
  const check = readFileSync(new URL('./gps-staging-check.sql',import.meta.url),'utf8');
  assert.equal(sql("set zazimo.gps_test='isolated-staging';\n"+check,false,true),'gps_staging_checks_passed');
  for (const table of ['auth.users','public.profiles','public.premium_entitlements','public.user_blocks',
    'public.live_location_shares','private.chat_blocks','private.event_chat_photo_writer']) {
    assert.equal(sql('select count(*) from '+table),'0','Staging test leaked rows in '+table);
  }
  console.log('PASS: staging installation rollback, photo quotas 5/20/5, GPS scenario and identity rollback');
}

function localKeys(stdout) {
  // CLI startup notices can precede JSON. Never log the credentials or config.
  const raw = stdout.slice(stdout.indexOf('{'), stdout.lastIndexOf('}') + 1);
  let cfg;
  try { cfg = JSON.parse(raw); } catch { throw Error('Missing local stack config'); }
  assert([api,'http://localhost:54321'].includes(cfg.API_URL), 'Unexpected API endpoint');
  assert(['127.0.0.1:54322/postgres','localhost:54322/postgres'].includes(cfg.DB_URL?.split('@').at(-1)),
         'Unexpected database endpoint');
  const {ANON_KEY:key, SERVICE_ROLE_KEY:admin} = cfg;
  assert(key && admin && key !== admin, 'Separate local keys required');
  return {key, admin};
}

async function setupUsers(admin, fixtures) {
  for (let i=0; i<3; i++) {
    const email = 'gps-'+randomUUID()+'@example.test';
    const password = randomBytes(27).toString('base64url')+'Aa1!';
    const response = await fetch(api+'/auth/v1/admin/users', {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(10000),
      headers:{apikey:admin, Authorization:'Bearer '+admin, 'Content-Type':'application/json'},
      body:JSON.stringify({email,password,email_confirm:true})
    });
    assert(response.ok, 'Local Auth user creation failed, HTTP '+response.status);
    const {id} = await response.json();
    assert(uuid.test(id), 'Expected local user ID');
    fixtures.push({id,email,password});
  }
  assert.equal(new Set(fixtures.map(f=>f.id)).size,3);
  assert.equal(sql('select count(*) from auth.users'), '3');
  sql(`insert into public.profiles(id) select id from auth.users;
       insert into public.premium_entitlements(user_id,valid_until)
         values ('${fixtures[1].id}',now()+interval '1 day');`);
}

async function exercise(key, fixtures) {
  let phase=0, downgrades=0, blocks=0, logouts=0, logins=0;
  let firstRecovery=true;
  const table = 'public.live_location_shares';
  const empty = 'latitude is null and longitude is null and accuracy_m is null';
  const transport = async (url, options) => {
    assert(url.startsWith(api+'/auth/v1/') || url.startsWith(api+'/rest/v1/'));
    assert(options.headers.apikey === key && options.redirect === 'error');
    const blocking = url === api+'/rest/v1/user_blocks' && options.method === 'POST';
    if (blocking) {
      assert.equal(sql(`select count(*) from ${table} where stopped_at is null
        and precision_mode='precise' and latitude is not null and longitude is not null`),'2');
    }
    let result = await fetch(url,options);
    // NOTIFY reload is asynchronous. Retry only the initial read if
    // PostgREST has not yet loaded the new RPC. Never replay a mutation.
    if (firstRecovery && url.startsWith(api+'/rest/v1/rpc/my_active_live_locations?')) {
      firstRecovery=false;
      for (let n=0; n<12 && result.status===404; n++) {
        if ((await result.clone().json()).code !== 'PGRST202') break;
        await delay(250);
        result = await fetch(url,options);
      }
    }
    if (!result.ok) return result;
    if (url.includes('/auth/v1/token?')) logins++;
    if (url.includes('/auth/v1/logout?')) logouts++;
    if (url.endsWith('/rpc/set_live_location_precision') && !JSON.parse(options.body).precise
        && await result.clone().json() === true) {
      assert.equal(sql(`select count(*) from ${table} where stopped_at is null and
        precision_mode='approximate' and precision_revision=2 and ${empty} and updated_at is null`),'1');
      downgrades++;
      console.log('PASS: consent downgrade erased the stored exact fix and timestamp');
    }
    if (blocking) {
      assert.equal(sql(`select count(*) from ${table} where stopped_at is null or not (${empty})`),'0');
      blocks++;
      console.log('PASS: both directions revoked and coordinates erased before unblock');
    }
    return result;
  };
  const wait = async ms => {
    if (++phase === 1) {
      assert.equal(ms,125000);
      console.log('PASS: Free and six Premium durations, fresh precise access restricted on both APIs and delayed writes rejected');
      // Keep the 120s freshness test on the real server clock.
      await delay(ms);
    } else {
      assert((phase === 2 || phase === 3) && ms > 0 && ms <= 120000,
             'Expected bounded real pre-expiry and expiry waits');
      await delay(ms);
    }
  };
  // Age only the exact newly created local share, after the API duration
  // assertion and before its first fix. Preserve its 15-minute duration.
  // Then let the real server clock expire a still-fresh precise sample.
  const prepareLocalExpiry = (id,sender,recipient) => {
    assert.equal(phase,1);
    assert([id,sender,recipient].every(value=>uuid.test(value)));
    assert.equal(sender,fixtures[0].id);
    assert.equal(recipient,fixtures[1].id);
    assert.equal(sql(`with aged as (update ${table}
      set started_at=started_at-interval '13 minutes 30 seconds',
          expires_at=expires_at-interval '13 minutes 30 seconds'
      where id='${id}' and sender_id='${sender}' and recipient_id='${recipient}'
        and stopped_at is null and precision_mode='approximate' and precision_revision=0
        and latitude is null and longitude is null and accuracy_m is null and updated_at is null
        and expires_at-started_at=interval '15 minutes'
      returning expires_at)
      select count(*) from aged where expires_at>clock_timestamp()+interval '60 seconds'
        and expires_at<=clock_timestamp()+interval '90 seconds'`),'1');
  };
  try { await runGps({url:api,key,fixtures},transport,wait,Date.now,prepareLocalExpiry); }
  catch (error) {
    // Limit diagnostics to test labels and source locations. No API payloads.
    for (const e of error.errors ?? [error]) {
      console.error(e.name, e.stack?.split('\n').filter(l=>l.includes(' at ') && l.includes('.mjs:')).slice(0,3));
    }
    throw Error('Local GPS acceptance failed at phase '+phase);
  }
  assert.deepEqual([phase,downgrades,blocks,logins,logouts],[3,1,1,3,3]);
  assert.equal(sql('select count(*) from public.user_blocks'),'0');
  assert.equal(sql(`select count(*) from ${table} where stopped_at is null or not (${empty})`),'0');
  assert(Number(sql('select private.purge_expired_live_locations()')) > 0);
  assert.equal(sql(`select count(*) from ${table}`),'0');
  console.log('PASS: 3 Auth logins/logouts, real 120s freshness, new consent after unblock, real fresh-fix expiry of aged local fixture and purge');
}

test('GPS through local Supabase Auth and PostgREST', async () => {
  process.umask(0o077);
  const cwd = mkdtempSync(join(tmpdir(),'gps53-'));
  function cli(...args) {
    const result = spawnSync('supabase',args,{cwd,encoding:'utf8',env:{PATH,HOME,CI},
      timeout:360000,maxBuffer:16*1024*1024});
    if (result.status !== 0) throw Error('Local CLI failed at '+args[0]);
    return result.stdout;
  }
  try {
    cli('init');
    try {
      cli('start','-x','studio,postgres-meta,edge-runtime,realtime,logflare,vector,supavisor');
      const {key,admin} = localKeys(cli('status','-o','json'));
      sql(undefined,true);
      rehearseStaging();
      console.log('PASS: GPS drafts installed against the local Auth schema');
      const fixtures=[];
      try {
        await setupUsers(admin,fixtures);
        await exercise(key,fixtures);
      } finally {
        for (const {id} of fixtures) {
          const r = await fetch(api+'/auth/v1/admin/users/'+id, {method:'DELETE',redirect:'error',
            headers:{apikey:admin,Authorization:'Bearer '+admin},signal:AbortSignal.timeout(10000)});
          assert(r.ok,'Local Auth cleanup failed');
        }
        assert.equal(sql('select count(*) from auth.users'),'0');
        console.log('PASS: no local accounts remain');
      }
    } finally {
      cli('stop','--no-backup');
      console.log('PASS: discarded local Supabase without backup');
    }
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});
