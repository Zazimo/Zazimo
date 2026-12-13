import {readFileSync} from 'node:fs';
import {Script} from 'node:vm';
import assert from 'node:assert/strict';

const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const ids=[...html.matchAll(/\bid=["']([^"']+)["']/g)].map(m=>m[1]);
assert.equal(new Set(ids).size,ids.length,'Duplicate HTML IDs');
for(const m of html.matchAll(/getElementById\(\s*["']([^"']+)["']\s*\)/g)){
 assert.ok(ids.includes(m[1]),'Missing element: '+m[1]);
}
let checked=0;
for(const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)){
 const attrs=m[1];
 if(/\bsrc\s*=/.test(attrs)) continue;
 const type=attrs.match(/\btype\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase();
 if(type && !['text/javascript','application/javascript','module'].includes(type)) continue;
 if(!m[2].trim()) continue;
 new Script(m[2],{filename:'inline-'+checked+'.js'});
 checked++;
}
assert.ok(checked,'No executable inline scripts found');
console.log('Static checks passed:',ids.length,'IDs,',checked,'executable inline scripts');
