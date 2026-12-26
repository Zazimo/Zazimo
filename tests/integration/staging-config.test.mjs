import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stagingConfig,coverFixtureConfig,authenticateCoverFixtures} from './staging-config.mjs';

const ref='abcdefghijklmnopqrst';
const valid={
 ZAZIMO_STAGING_URL:'https://'+ref+'.supabase.co/',
 ZAZIMO_STAGING_PROJECT_REF:ref,
 ZAZIMO_ALLOW_STAGING_TESTS:'true',
 ZAZIMO_STAGING_ANON_KEY:'synthetic-public-key'
};

test('accepts explicitly enabled dedicated staging configuration',()=>{
 assert.deepEqual(stagingConfig(valid),{url:'https://'+ref+'.supabase.co',key:'synthetic-public-key'});
});
test('rejects production project even if explicitly enabled',()=>{
 const production='yurqbwylqbzuvpgdcyvv';
 assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_URL:'https://'+production+'.supabase.co/',ZAZIMO_STAGING_PROJECT_REF:production}),/Dedicated staging/);
});
test('rejects mismatched staging project and URL',()=>{
 assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_PROJECT_REF:'bbbbbbbbbbbbbbbbbbbb'}),/Dedicated staging/);
});
test('rejects missing explicit staging opt-in',()=>{
 assert.throws(()=>stagingConfig({...valid,ZAZIMO_ALLOW_STAGING_TESTS:'false'}),/not enabled/);
});
test('rejects absent public API key',()=>{
 assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_ANON_KEY:''}),/Missing staging/);
});
test('rejects URL tricks, query strings and alternate hosts',()=>{
 for(const url of [
  'http://'+ref+'.supabase.co/',
  'https://'+ref+'.supabase.co.evil.test/',
  'https://'+ref+'.supabase.co/path',
  'https://'+ref+'.supabase.co/?x=1',
  'https://'+ref+'.supabase.co/#fragment',
  'https://user@'+ref+'.supabase.co/'
 ]) assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_URL:url}),/Dedicated staging/,url);
});

test('rejects malformed or missing staging URL without network access',()=>{
 for(const url of ['', 'not-a-url', 'https://', 'ftp://'+ref+'.supabase.co/']){
  assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_URL:url}),undefined,url);
 }
});
test('rejects staging URL with explicit port or password',()=>{
 for(const url of ['https://'+ref+'.supabase.co:8443/','https://user:password@'+ref+'.supabase.co/']){
  assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_URL:url}),/Dedicated staging/,url);
 }
});
test('rejects malformed project references',()=>{
 for(const bad of ['',ref.toUpperCase(),ref+'x','abc-defghijklmnopqrst']){
  assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_PROJECT_REF:bad}),/Dedicated staging/,bad);
 }
});

test('requires exact opt-in value, not truthy alternatives',()=>{
 for(const flag of ['TRUE','1','yes','true ',' true',undefined]){
  assert.throws(()=>stagingConfig({...valid,ZAZIMO_ALLOW_STAGING_TESTS:flag}),/not enabled/);
 }
});
test('rejects staging URL redirects disguised as hostnames',()=>{
 for(const url of [
  'https://'+ref+'.supabase.co.attacker.example/',
  'https://'+ref+'.supabase.co@attacker.example/',
  'https://attacker.example/'+ref+'.supabase.co/'
 ]){
  assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_URL:url}),/Dedicated staging/);
 }
});

test('rejects padded staging URLs and whitespace-only API keys',()=>{
 for(const url of [' '+valid.ZAZIMO_STAGING_URL,valid.ZAZIMO_STAGING_URL+'\n']){
  assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_URL:url}),/Dedicated staging/);
 }
 for(const key of [' ','\t\n']){
  assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_ANON_KEY:key}),/Missing staging/);
 }
});

test('rejects missing, non-string and whitespace-only staging API keys',()=>{
 for(const key of [undefined,null,0,{},' ','\t\n']){
  assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_ANON_KEY:key}),/Missing staging/);
 }
});
test('rejects non-string staging URLs',()=>{
 for(const url of [undefined,null,0,{},[]]){
  assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_URL:url}),/Dedicated staging/);
 }
});

test('rejects empty or non-string staging project references',()=>{
 for(const expected of [undefined,null,0,{},[], ' ', '\tabcdefghijklmnopqrst']){
  assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_PROJECT_REF:expected}),/Dedicated staging/);
 }
});
test('rejects protocol-relative and encoded-host staging URLs',()=>{
 for(const url of ['//'+ref+'.supabase.co/','https://'+ref+'.supabase.co%2eattacker.test/']){
  assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_URL:url}),undefined,url);
 }
});

test('rejects production project even with alternate casing or URL formatting',()=>{
 const production='yurqbwylqbzuvpgdcyvv';
 for(const url of [
  'https://'+production+'.supabase.co',
  'https://'+production+'.supabase.co/'
 ]){
  assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_URL:url,ZAZIMO_STAGING_PROJECT_REF:production}),/Dedicated staging/);
 }
});

test('rejects IPv4, localhost and unrelated Supabase domains',()=>{
 for(const url of ['https://127.0.0.1/','http://localhost:54321/','https://supabase.co/','https://'+ref+'.supabase.in/']){
  assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_URL:url}),/Dedicated staging/);
 }
});

test('rejects credentials embedded in staging URL',()=>{
 for(const url of [
  'https://admin@'+ref+'.supabase.co/',
  'https://admin:secret@'+ref+'.supabase.co/'
 ]){
  assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_URL:url}),/Dedicated staging/);
 }
});

test('rejects URL fragments and query parameters containing sensitive values',()=>{
 for(const url of [
  'https://'+ref+'.supabase.co/?apikey=secret',
  'https://'+ref+'.supabase.co/#access_token=secret',
  'https://'+ref+'.supabase.co/?redirect=https://example.org'
 ]){
  assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_URL:url}),/Dedicated staging/);
 }
});

const coverEnv={...valid,ZAZIMO_STAGING_ANON_KEY:'sb_publishable_offline_fixture_not_a_real_key',ZAZIMO_COVER_FIXTURES_EXCLUSIVE:'true',
 ZAZIMO_STAGING_A_ID:'11111111-1111-4111-8111-111111111111',ZAZIMO_STAGING_B_ID:'22222222-2222-4222-8222-222222222222',
 ZAZIMO_STAGING_A_EMAIL:'a@example.test',ZAZIMO_STAGING_B_EMAIL:'b@example.test',ZAZIMO_STAGING_A_PASSWORD:'fixture-a',ZAZIMO_STAGING_B_PASSWORD:'fixture-b'};
const fakeJwt=(role,project)=>'e30.'+Buffer.from(JSON.stringify({role,ref:project})).toString('base64url')+'.fixture';
test('cover fixture opt-in accepts distinct pinned identities and only client keys',()=>{
 const c=coverFixtureConfig(coverEnv);
 assert.deepEqual(c.fixtures.map(f=>f.id),[coverEnv.ZAZIMO_STAGING_A_ID,coverEnv.ZAZIMO_STAGING_B_ID]);
 assert(Object.isFrozen(c)&&Object.isFrozen(c.fixtures)&&c.fixtures.every(Object.isFrozen));
 assert.equal(coverFixtureConfig({...coverEnv,ZAZIMO_STAGING_ANON_KEY:fakeJwt('anon',ref)}).key,fakeJwt('anon',ref));
 for(const key of ['sb_secret_offline_fixture_not_a_real_key',fakeJwt('service_role',ref),fakeJwt('anon','bbbbbbbbbbbbbbbbbbbb'),'bad',' '+coverEnv.ZAZIMO_STAGING_ANON_KEY])
  assert.throws(()=>coverFixtureConfig({...coverEnv,ZAZIMO_STAGING_ANON_KEY:key}),/Staging (public API key|anon key)/);
});
test('cover fixture guard fails before network on missing or ambiguous identity',()=>{
 for(const patch of [{ZAZIMO_COVER_FIXTURES_EXCLUSIVE:'false'},{ZAZIMO_COVER_FIXTURES_EXCLUSIVE:undefined},
  {ZAZIMO_STAGING_A_ID:''},{ZAZIMO_STAGING_A_ID:'bad'},{ZAZIMO_STAGING_A_PASSWORD:''},
  {ZAZIMO_STAGING_B_ID:coverEnv.ZAZIMO_STAGING_A_ID},{ZAZIMO_STAGING_B_EMAIL:'A@example.test'}]){
  assert.throws(()=>coverFixtureConfig({...coverEnv,...patch}),/cover fixture/i);
 }
});
test('cover authentication independently verifies both tokens before mutations',async()=>{
 for(const fault of ['none','wrong-login','wrong-user','second-wrong-user','failed-user']){
  const config=coverFixtureConfig(coverEnv),sessions=[],calls=[];
  let index=0;
  const call=async(path,token,options)=>{
   calls.push(path);
   if(path==='/auth/v1/token?grant_type=password'){
    const f=config.fixtures[index++];
    assert.deepEqual(JSON.parse(options.body),{email:f.email,password:f.password});
    return {ok:true,json:async()=>({access_token:'token-'+index,user:{id:fault==='wrong-login'?'wrong':f.id}})};
   }
   assert.equal(path,'/auth/v1/user');
   assert.equal(token,'token-'+index);
   const id=(fault==='wrong-user'||(fault==='second-wrong-user'&&index===2))?'wrong':config.fixtures[index-1].id;
   return {ok:fault!=='failed-user',json:async()=>({id})};
  };
  if(fault==='none'){
   await authenticateCoverFixtures(config,call,sessions);
   assert.equal(sessions.length,2);
   assert.equal(calls.length,4);
  }else{
   await assert.rejects(authenticateCoverFixtures(config,call,sessions),/fixture identity/i);
   assert.equal(sessions.length,fault==='second-wrong-user'?2:1,'issued tokens retained for scoped logout');
   assert.equal(calls.length,fault==='wrong-login'?1:fault==='second-wrong-user'?4:2);
  }
  assert(calls.every(path=>path.startsWith('/auth/')));
 }
});
