// Self-contained PostgreSQL tests using @electric-sql/pglite. No network or Supabase credentials.
// Run with node --test tests/mfa-postgres.cjs after installing the test dependency.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const install = readFileSync(join(__dirname, '../sql/opt-in-mfa.sql'), 'utf8');
const assurance = readFileSync(join(__dirname, 'mfa-assurance.sql'), 'utf8');
const enrolled = '00000000-0000-4000-8000-000000000001';
const pending = '00000000-0000-4000-8000-000000000002';
const ordinary = '00000000-0000-4000-8000-000000000003';
const fixture = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create role authenticator;
  create schema auth;
  create schema private;
  create schema storage;
  grant usage on schema auth, private, storage to authenticated;
  create function auth.jwt() returns jsonb language sql stable as $$
    select nullif(current_setting('request.jwt.claims', true), '')::jsonb $$;
  create function auth.uid() returns uuid language sql stable as $$
    select (auth.jwt()->>'sub')::uuid $$;
  create table auth.mfa_factors(user_id uuid, status text);
  alter table auth.mfa_factors enable row level security;
  insert into auth.mfa_factors values ('${enrolled}', 'verified'), ('${pending}', 'unverified');
  create table storage.objects(id integer primary key);
  insert into storage.objects values (1);
  alter table storage.objects enable row level security;
  grant select, insert, update, delete on storage.objects to authenticated;
  create policy ordinary_access on storage.objects to authenticated using (id > 0) with check (id > 0);
  create function public.test_rpc() returns integer language sql security definer as $$select 42$$;
`;
async function scalar(db, sql) {
  return Object.values((await db.query(sql)).rows[0])[0];
}

test('ZAZIMO opt-in MFA with disposable PostgreSQL roles and factors', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(fixture);
  const request = (role, claims, run) => db.transaction(async tx => {
    await tx.exec('set local role ' + role);
    await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    return run(tx);
  });
  const hook = tx => tx.query('select public.zazimo_mfa_pre_request()');
  const ready = tx => scalar(tx, 'select public.zazimo_mfa_ready()');
  const allowed = tx => scalar(tx, 'select private.zazimo_mfa_allowed()');
  const count = tx => scalar(tx, 'select count(*)::int from storage.objects');
  const checkRpc = async tx => {
    // Simulate PostgREST invoking the configured hook before dispatching an RPC.
    await hook(tx);
    return scalar(tx, 'select public.test_rpc()');
  };
  await t.test('refuses to replace another pre-request hook and rolls back', async () => {
    await db.exec("alter role authenticator set pgrst.db_pre_request='public.existing_hook'");
    await assert.rejects(db.exec(install), /Existing PostgREST pre-request hook/);
    await db.exec('rollback');
    assert.equal(await scalar(db, "select to_regprocedure('private.zazimo_mfa_allowed()')"), null);
    assert.equal(await scalar(db, "select setconfig[1] from pg_db_role_setting where setrole='authenticator'::regrole"),
      'pgrst.db_pre_request=public.existing_hook');
    await db.exec('alter role authenticator reset pgrst.db_pre_request');
  });
  await db.exec(install);
  assert.deepEqual((await db.query(assurance)).rows, []);
  for (const role of ['anon', 'service_role']) {
    await t.test(role + ' passes through without access to the private helper', async () => {
      await request(role, {}, hook);
      await assert.rejects(request(role, {}, allowed), { code: '42501' });
      await assert.rejects(request(role, {}, ready), { code: '42501' });
    });
  }
  for (const [label, sub, aal, ok] of [
    ['missing subject', undefined, 'aal2', false],
    ['no enrollment', ordinary, 'aal1', true],
    ['pending only', pending, 'aal1', true],
    ['verified, first factor only', enrolled, 'aal1', false],
    ['verified, second factor complete', enrolled, 'aal2', true],
    ['verified without assurance', enrolled, undefined, false],
    ['unknown assurance', enrolled, 'unexpected', false]
  ]) {
    await t.test(label, async () => {
      const session = run => request('authenticated', {sub, aal}, run);
      await session(async tx => {
        assert.equal(await allowed(tx), ok);
        assert.equal(await ready(tx), false, 'no marker before hook or from prior transactions');
        assert.equal(await count(tx), ok ? 1 : 0, 'Storage uses RLS without PostgREST');
        if (ok) {
          assert.equal(await checkRpc(tx), 42);
          assert.equal(await ready(tx), true);
          await tx.exec('insert into storage.objects values (2); delete from storage.objects where id=2;');
        } else {
          assert.equal((await tx.query('delete from storage.objects returning id')).rows.length, 0);
        }
      });
      if (!ok) {
        await assert.rejects(session(checkRpc), {code:'42501', message:'MFA_REQUIRED'});
        await assert.rejects(session(tx => tx.exec('insert into storage.objects values (3)')), {code:'42501'});
      }
    });
  }
  await t.test('an existing permissive policy still limits authenticated access', async () => {
    await assert.rejects(request('authenticated', {sub:enrolled, aal:'aal2'}, tx =>
      tx.exec('insert into storage.objects values (-1)')), {code:'42501'});
  });
  await t.test('readiness fails when the configured hook or Storage policy disappears', async () => {
    const probe = () => request('authenticated', {sub:ordinary, aal:'aal1'}, async tx => {
      await hook(tx);
      return ready(tx);
    });
    await db.exec('alter role authenticator reset pgrst.db_pre_request');
    assert.equal(await probe(), false);
    await db.exec("alter role authenticator set pgrst.db_pre_request='public.zazimo_mfa_pre_request'");
    assert.equal(await probe(), true);
    await db.exec('drop policy zazimo_mfa_storage_guard on storage.objects');
    assert.equal(await probe(), false);
    assert.equal((await db.query(assurance)).rows.length, 1);
  });
});
