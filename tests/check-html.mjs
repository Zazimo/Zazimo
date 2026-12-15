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

// Map libraries are not fetched at startup, and failures/timeouts can be retried.
assert.doesNotMatch(html,/<(?:script|link)\b[^>]*(?:src|href)="https:\/\/unpkg\.com\/leaflet/);
assert.match(html,/id="loadLocationMap" type="button"/);
const loaderStart=html.indexOf('let locationAssetsPromise=null;');
const loaderEnd=html.indexOf('async function initLocationMap()',loaderStart);
assert.ok(loaderStart>=0 && loaderEnd>loaderStart);
const assets=[],win={};let expire;
const doc={createElement(tag){return {tag,remove(){this.removed=true;}};},head:{append(el){assets.push(el);}}};
const loadMap=new Script(html.slice(loaderStart,loaderEnd)+';loadLocationMapAssets').runInNewContext({document:doc,window:win,setTimeout(fn){expire=fn;return 1;},clearTimeout(){}});
assert.equal(assets.length,0);
const first=loadMap();assert.equal(assets.length,2);assert.equal(loadMap(),first);
assert.ok(assets.find(el=>el.tag==='script').integrity);
assets[0].onerror();await assert.rejects(first,/Map asset unavailable/);
assert.ok(assets.slice(0,2).every(el=>el.removed));
const stalled=loadMap();expire();await assert.rejects(stalled,/Map asset unavailable/);
assert.ok(assets.slice(2,4).every(el=>el.removed));
const retry=loadMap();win.L={};assets[4].onload();assets[5].onload();await retry;
assert.equal(loadMap(),retry);assert.equal(assets.length,6);
const init=html.slice(loaderEnd,html.indexOf('document.getElementById("loadLocationMap").onclick=initLocationMap',loaderEnd));
assert.ok(init.includes('manualContext===context')&&init.includes('if(!active())return'));
assert.match(html,/manualDialog\.showModal\(\);\};/);
assert.match(html,/mapOptIn=false;\s*delete open\.dataset\.liveOpened/);
assert.match(html,/if\(mapOptIn\)\{try\{await loadLocationMapAssets\(\)/);
assert.match(html,/mapOptIn=true;void open\.onclick\(\)/);
console.log('Opt-in map loader checks passed');
