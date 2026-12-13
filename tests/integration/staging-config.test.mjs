import {test} from 'node:test';
import assert from 'node:assert/strict';
import {stagingConfig} from './staging-config.mjs';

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
