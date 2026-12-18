'use strict';
// Optional release check in a trusted environment. No project settings are changed.
// Only emit finding names. The provider response may include private settings.
function findings(config) {
  const issues = [];
  if (!Number.isInteger(config.password_min_length) || config.password_min_length < 15) issues.push('password_min_length');
  for (const key of ['mfa_totp_enroll_enabled','mfa_totp_verify_enabled','password_hibp_enabled']) {
    if (config[key] !== true) issues.push(key);
  }
  // Check for positive configured quotas. Review the actual plan and traffic
  // separately because aliases and units depend on the provider API version.
  for (const key of ['rate_limit_token_refresh','rate_limit_email_sent','rate_limit_verify']) {
    if (!Number.isInteger(config[key]) || config[key] < 1) issues.push(key);
  }
  if (!Number.isInteger(config.smtp_max_frequency) || config.smtp_max_frequency < 60) issues.push('smtp_max_frequency');
  return issues;
}
async function inspect({SUPABASE_PROJECT_REF:ref, SUPABASE_ACCESS_TOKEN:token}) {
  if (!/^[a-z0-9]{20}$/.test(ref || '') || !token) throw Error('Missing configuration');
  const response = await fetch('https://api.supabase.com/v1/projects/' + ref + '/config/auth', {
    method:'GET', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(15000),
    headers:{Authorization:'Bearer ' + token, Accept:'application/json'}
  });
  if (!response.ok) throw Error('Settings unavailable');
  return findings(await response.json());
}
module.exports = {findings, inspect};
if (require.main === module) {
  inspect(process.env).then(keys => {
    if (keys.length) {
      console.error('Review missing or insufficient settings — ' + keys.join(', '));
      process.exitCode = 1;
    } else console.log('Auth configuration checks passed. Verify endpoint behavior separately.');
  }).catch(() => {
    console.error('Auth settings unverified. Check the trusted environment and read permission.');
    process.exitCode = 2;
  });
}
