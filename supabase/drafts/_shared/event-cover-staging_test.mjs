import assert from 'node:assert/strict';
import {stagingCoverConfig} from './event-cover-staging.mjs';
const valid={EVENT_COVER_STAGING_PROJECT_REF:'aaaaaaaaaaaaaaaaaaaa',SUPABASE_URL:'https://aaaaaaaaaaaaaaaaaaaa.supabase.co',SUPABASE_ANON_KEY:'synthetic-anon',SUPABASE_SERVICE_ROLE_KEY:'synthetic-service',EVENT_COVER_ALLOWED_ORIGINS:'https://beta.example.invalid'};
const config=overrides=>{const e={...valid,...overrides};return stagingCoverConfig(k=>e[k]);};
Deno.test('independent stage accepted',()=>assert.deepEqual(config(),{baseUrl:valid.SUPABASE_URL,anonKey:'synthetic-anon',serviceKey:'synthetic-service',origins:['https://beta.example.invalid']}));
const invalid=[{EVENT_COVER_STAGING_PROJECT_REF:undefined},{EVENT_COVER_STAGING_PROJECT_REF:'yurqbwylqbzuvpgdcyvv',SUPABASE_URL:'https://yurqbwylqbzuvpgdcyvv.supabase.co'},{SUPABASE_URL:'https://yurqbwylqbzuvpgdcyvv.supabase.co'},{SUPABASE_URL:'https://aaaaaaaaaaaaaaaaaaaa.supabase.co/'},{SUPABASE_URL:'http://127.0.0.1:54321'},{SUPABASE_SERVICE_ROLE_KEY:''},{SUPABASE_SERVICE_ROLE_KEY:'synthetic-anon'},{EVENT_COVER_ALLOWED_ORIGINS:''},{EVENT_COVER_ALLOWED_ORIGINS:'*'},{EVENT_COVER_ALLOWED_ORIGINS:'http://beta.example.invalid'},{EVENT_COVER_ALLOWED_ORIGINS:'https://beta.example.invalid/path'}];
invalid.forEach((v,i)=>Deno.test('reject invalid configuration '+(i+1),()=>assert.throws(()=>config(v))));
