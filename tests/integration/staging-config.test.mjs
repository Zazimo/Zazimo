import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stagingConfig} from './staging-config.mjs';

const ref='abcdefghijklmnopqrst';
const valid={
 ZAZIMO_STAGING_URL:'https://'+ref+'.supabase.co/',
 ZAZIMO_STAGING_PROJECT_REF:ref,
 ZAZIMO_ALLOW_STAGING_TESTS:'true',
 ZAZIMO_STAGING_ANON_KEY:'sb_publishable_synthetic-public-key'
};

test('accepts explicitly enabled dedicated staging configuration',()=>{
 assert.deepEqual(stagingConfig(valid),{url:'https://'+ref+'.supabase.co',key:'sb_publishable_synthetic-public-key'});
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

const legacyKey=(claims)=>['eyJhbGciOiJIUzI1NiJ9',Buffer.from(JSON.stringify(claims)).toString('base64url'),'synthetic-signature'].join('.');
test('accepts a legacy anon JWT for the dedicated staging project',()=>{
 const key=legacyKey({role:'anon',ref});
 assert.equal(stagingConfig({...valid,ZAZIMO_STAGING_ANON_KEY:key}).key,key);
});
test('rejects privileged, malformed and cross-project keys before network access',()=>{
 for(const key of [
  'sb_secret_synthetic', 'random-key', ' '+valid.ZAZIMO_STAGING_ANON_KEY,valid.ZAZIMO_STAGING_ANON_KEY+'\n',
  'a.b.c', 'a.'+Buffer.from('null').toString('base64url')+'.c',
  legacyKey({role:'service_role',ref}),legacyKey({role:'authenticated',ref}),
  legacyKey({role:'anon',ref:'yurqbwylqbzuvpgdcyvv'}),legacyKey({role:'anon'}),legacyKey({ref})
 ])assert.throws(()=>stagingConfig({...valid,ZAZIMO_STAGING_ANON_KEY:key}),/Staging public API key required/);
});
