'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {findings,inspect} = require('./check-auth-settings.cjs');
const config = {
  password_min_length:15, password_hibp_enabled:true,
  mfa_totp_enroll_enabled:true, mfa_totp_verify_enabled:true,
  rate_limit_token_refresh:150, rate_limit_email_sent:2, rate_limit_verify:30,
  smtp_max_frequency:60
};
test('missing provider settings, disabled checks and inadequate limits require review', () => {
  assert.deepEqual(findings(config), []);
  assert.equal(findings({}).length, Object.keys(config).length);
  assert.deepEqual(findings({...config,password_min_length:14,password_hibp_enabled:false,
    rate_limit_token_refresh:0,smtp_max_frequency:59}), [
      'password_min_length','password_hibp_enabled','rate_limit_token_refresh','smtp_max_frequency'
    ]);
});
test('read-only provider check is restricted to the configured project and does not return secrets', async t => {
  const ref = 'a'.repeat(20);
  const mock = t.mock.method(globalThis,'fetch',async () => Response.json({
    ...config, password_hibp_enabled:false, smtp_pass:'synthetic'
  }));
  await assert.rejects(inspect({}));
  await assert.rejects(inspect({SUPABASE_PROJECT_REF:'invalid/ref',SUPABASE_ACCESS_TOKEN:'synthetic'}));
  assert.equal(mock.mock.callCount(),0);
  assert.deepEqual(await inspect({SUPABASE_PROJECT_REF:ref,SUPABASE_ACCESS_TOKEN:'synthetic'}),['password_hibp_enabled']);
  const [url,opts] = mock.mock.calls[0].arguments;
  assert.equal(url,'https://api.supabase.com/v1/projects/'+ref+'/config/auth');
  assert.equal(opts.method,'GET');
  assert.equal(opts.redirect,'error');
  assert.equal(opts.body,undefined);
});
