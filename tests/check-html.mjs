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
const loaderEnd=html.indexOf('function prepareLocationMap()',loaderStart);
assert.ok(loaderStart>=0 && loaderEnd>loaderStart);
const assets=[],win={};let expire;
const doc={createElement(tag){return {tag,remove(){this.removed=true;}};},head:{append(el){assets.push(el);}}};
const loadMap=new Script(html.slice(loaderStart,loaderEnd)+';loadLocationMapAssets').runInNewContext({document:doc,window:win,mapPreloaded:false,setTimeout(fn){expire=fn;return 1;},clearTimeout(){}});
assert.equal(assets.length,0);
const first=loadMap();assert.equal(assets.length,2);assert.equal(loadMap(),first);
assert.ok(assets.find(el=>el.tag==='script').integrity);
assets[0].onerror();await assert.rejects(first,/Map asset unavailable/);
assert.ok(assets.slice(0,2).every(el=>el.removed));
const stalled=loadMap();expire();await assert.rejects(stalled,/Map asset unavailable/);
assert.ok(assets.slice(2,4).every(el=>el.removed));
const retry=loadMap();win.L={};assets[4].onload();assets[5].onload();await retry;
assert.equal(loadMap(),retry);assert.equal(assets.length,6);

// Exercise real dialog logic with delayed assets and an independent account identity.
const initEnd=html.indexOf('document.getElementById("loadLocationMap").onclick=',loaderEnd);
const fields={locationMap:{},locationMapStatus:{},mapPrivacy:{},loadLocationMap:{},
 manualLat:{value:'48',valueAsNumber:48,validity:{valid:true}},
 manualLon:{value:'11',valueAsNumber:11,validity:{valid:true}}};
const dialog={open:false,showModal(){this.open=true;}};
const context={user:'viewer',context:'friend',getContext:()=>'friend'};
let calls=0, finish, mounts=0, restored;
const scope={document:{getElementById:id=>fields[id]},manualDialog:dialog,manualContext:context,
 session:{user:{id:'viewer'}},mapPreloaded:false,locationMap:null,L:{marker:()=>({addTo(){}})},uiText:t=>t,
 loadLocationMapAssets(){calls++;return new Promise(resolve=>{finish=resolve;});},
 mountLocationMap(){mounts++;scope.locationMap={setView:(point,z)=>{restored=[...point,z];}};}};
const [prepare,initMap]=new Script(html.slice(loaderEnd,initEnd)+';[prepareLocationMap,initLocationMap]').runInNewContext(scope);
prepare();
assert.equal(calls,0,'Opening the chat picker does not load external tiles');
assert.ok(!fields.loadLocationMap.hidden&&fields.locationMap.hidden);
const closing=initMap();dialog.open=false;finish();await closing;
assert.equal(mounts,0,'Closed dialog ignores late assets');
prepare();const replaced=initMap();scope.manualContext={...context};finish();await replaced;
assert.equal(mounts,0,'New dialog invalidates previous load');
prepare();const pending=initMap();fields.manualLon.valueAsNumber=12;finish();await pending;
assert.equal(mounts,1);assert.deepEqual(restored,[48,12,16]);
assert.equal(fields.locationMap.hidden,false);
console.log('Opt-in map loader and picker checks passed');

// Offline private viewer checks. No GPS, database, network or real users.
const startViewer=html.indexOf('function attachLiveLocationViewer(');
const endViewer=html.indexOf('window.addEventListener("pagehide",closeChatLocations)',startViewer);
assert.ok(startViewer>=0 && endViewer>startViewer);
const hiddenPanel={classList:{contains:()=>false}},contact={value:'friend'};
const open={dataset:{},isConnected:true},hide={hidden:true};
const body={children:[],set textContent(value){this.text=value;this.children=[];},replaceChildren(...args){this.children=args;}};
let readCount=0,fetchMap=0,renderCount=0,removed=0,resolveRead,resolveMap;
const timers=new Set(),resizeListeners=new Set();
const mock={
 window:{addEventListener(name,fn){assert.equal(name,'resize');resizeListeners.add(fn);},removeEventListener(name,fn){assert.equal(name,'resize');resizeListeners.delete(fn);}},
 document:{hidden:false,createElement:()=>({style:{},removeAttribute(name){delete this[name];}}),getElementById:id=>id==='messageRecipient'?contact:hiddenPanel,querySelectorAll:()=>[open]},
 navigator:{onLine:true},session:{user:{id:'viewer'},access_token:'token'},blockedIds:[],pendingLocationBlock:null,
 lastRenderedConversation:'viewer:friend',liveShare:null,recoveredLiveStops:new Map(),confirmedLiveStops:new Set(),liveViewerObservations:new Map(),liveSessionEpoch:0,logoutInProgress:false,AbortController,performance,uiText:t=>t,
 setTimeout(cb){timers.add(cb);return cb;},clearTimeout(cb){timers.delete(cb);},
 requestAnimationFrame:cb=>cb(),
 api(path,options,canSend){
  assert.equal(path,'/rest/v1/rpc/read_live_location_v2');assert.ok(canSend());readCount++;
  return new Promise(resolve=>{resolveRead=resolve;});
 },
 loadLocationMapAssets(){fetchMap++;return new Promise(resolve=>{resolveMap=resolve;});},
 L:{map(){renderCount++;return {setView(){return this;},invalidateSize(){},remove(){removed++;}};},
  marker:()=>({addTo(){}}),tileLayer:()=>({getTileUrl(){return "https://tile.openstreetmap.org/0/0/0.png";},addTo(){}})}
};
const requestStart=html.indexOf('async function boundedLiveRequest('),requestEnd=html.indexOf('async function revokeOwnedLiveShare(',requestStart);
assert.ok(requestStart>=0&&requestEnd>requestStart);
const attach=new Script(html.slice(requestStart,requestEnd)+html.slice(startViewer,endViewer)+';attachLiveLocationViewer').runInNewContext(mock);
attach(open,hide,body,'test','viewer','friend');
assert.equal(readCount,0);
const sample={latitude:48,longitude:11,precision_mode:"precise",precision_revision:1,updated_at:new Date().toISOString(),expires_at:new Date(Date.now()+60000).toISOString()};
const view=async(data=sample)=>{const request=open.onclick();resolveRead([data]);await request;};
mock.document.hidden=true;await open.onclick();assert.equal(readCount,0);
mock.document.hidden=false;await view();
assert.ok(body.children[0].href.includes('mlat=48'));assert.equal(fetchMap,0);
const retiredLink=body.children[0];
const choosing=body.children.at(-1).onclick();resolveRead([sample]);await new Promise(setImmediate);
hide.onclick();resolveMap();await choosing;
assert.equal(renderCount,0,'Hide cancels a late map render');assert.equal(body.children.length,0);
assert.equal(retiredLink.href,undefined,'Hide removes the old external map href');
assert.equal(timers.size,0);
await view();const showing=body.children.at(-1).onclick();resolveRead([sample]);await new Promise(setImmediate);
resolveMap();await new Promise(setImmediate);
assert.equal(renderCount,0,'Map must wait for current consent after asset load');
resolveRead([sample]);await showing;
assert.equal(renderCount,1);assert.equal(timers.size,2);assert.equal(resizeListeners.size,1);
[...timers][0]();
assert.equal(removed,1);assert.equal(body.children.length,0);assert.ok(hide.hidden);assert.equal(resizeListeners.size,0);
assert.equal(open.dataset.liveOpened,undefined,'An expired share cannot be auto-refreshed');
for(const updated_at of [undefined,'invalid',new Date(0).toISOString(),new Date(Date.now()+120000).toISOString()]){
 await view({...sample,updated_at});assert.equal(body.children.length,0);assert.equal(fetchMap,2);
}
for(const expires_at of [undefined,'invalid',new Date(0).toISOString()]){
 await view({...sample,expires_at});assert.equal(body.children.length,0);
}
// The previous scenario deliberately expired its immutable grant. Use a new
// share for the separate token-rotation and account-lifecycle scenarios.
attach(open,hide,body,'test-new-grant','viewer','friend');
// Same-account credential rotation is deliberately not a viewer invalidation.
// Keep the epoch-based account-switch checks separate from token changes.
const rotating=open.onclick();
mock.session.access_token='new';
resolveRead([sample]);await rotating;
assert.ok(body.children[0].href.includes('mlat=48'),'Same-account token renewal preserves an authorized read');
hide.onclick();assert.equal(timers.size,0);
for(const invalidate of [()=>{contact.value='other';},()=>{mock.session.user.id='other';},
  ()=>{mock.logoutInProgress=true;},()=>{mock.document.hidden=true;},
  ()=>{mock.navigator.onLine=false;},()=>{mock.blockedIds.push('friend');}]){
 const request=open.onclick();invalidate();resolveRead([sample]);await request;
 assert.equal(body.children.length,0);assert.equal(open.dataset.liveOpened,undefined);
 contact.value='friend';mock.session.user.id='viewer';mock.logoutInProgress=false;mock.document.hidden=false;mock.navigator.onLine=true;mock.blockedIds.length=0;
}
// A-B-A account replacement must reject the old request even if the user ID
// is identical again when the response arrives.
const replacedAccount=open.onclick();
mock.session.user.id='other';mock.liveSessionEpoch++;
mock.session.user.id='viewer';mock.liveSessionEpoch++;
resolveRead([sample]);await replacedAccount;
assert.equal(body.children.length,0);assert.equal(open.dataset.liveOpened,undefined);
assert.equal(timers.size,0);
console.log('Private live-location consent, expiration and late-response checks passed');


// Activity favorites are device-local but isolated by account; remote titles
// and descriptions must not be copied to the favorites storage.
const favStart=html.indexOf('const legacyFavoriteKey=');
const favEnd=html.indexOf('// Keep the activity picker available offline.',favStart);
assert.ok(favStart>=0&&favEnd>favStart);
const demo={name:'Demo',place:'Here',date:'2027-01-01',description:'Local'};
const event={id:'event-one',name:'Private name',place:'Private place',date:'2027-01-01',description:'Private description'};
const oldKey='zazimo.demo.favorites.v1',guestKey='zazimo.favorites.v2:guest';
const saved=new Map([[oldKey,JSON.stringify([Object.values(demo).join('|'),[event.name,event.place,event.date,event.description].join('|')])]]);
let rerenders=0,failWrite=false,failRead=false;
const favFields={favoritesOnly:{checked:true},favoriteStatus:{},favoriteRetry:{}};
const handlers={};
const pipeA={...demo,name:'A|B',place:'C'},pipeB={...demo,name:'A',place:'B|C'};
const favCtx={session:null,avatarAccountEpoch:0,sampleActivities:[demo],localActivitiesForDisplay:()=>[pipeA,pipeB],
 window:{addEventListener:(name,fn)=>{handlers[name]=fn;}},
 document:{getElementById:id=>favFields[id]},localStorage:{
 getItem(key){if(failRead)throw Error('storage unavailable');return saved.get(key)??null;},setItem(key,value){if(failWrite)throw Error('quota');saved.set(key,value);}
},render(){rerenders++;},uiText:x=>x};
const {favoriteActivityId:fid,readFavorites:readFav,setFavorite:setFav}=new Script(html.slice(favStart,favEnd)+';({favoriteActivityId,readFavorites,setFavorite})').runInNewContext(favCtx);
assert.equal(readFav(null).size,1);assert.ok(readFav(null).has(fid(demo)));assert.ok(!readFav(null).has(fid(event)));
setFav(event,null,true);assert.equal(rerenders,0);
setFav(demo,null,false);assert.equal(saved.get(guestKey),'[]');assert.equal(readFav(null).size,0);
assert.ok(saved.has(oldKey),'Legacy mixed data is left untouched, not assigned to a user');
favCtx.session={user:{id:'alice'}};
assert.equal(readFav('alice').size,0);setFav(event,'alice',true);
const aliceKey='zazimo.favorites.v2:user:alice';
assert.equal(saved.get(aliceKey),JSON.stringify(['event:event-one']));
assert.ok(!saved.get(aliceKey).includes('Private'));
assert.equal(fid({...event,name:'Edited',description:'Changed'}),fid(event));
assert.notEqual(fid({...event,id:'event-two'}),fid(event));
favCtx.session={user:{id:'bob'}};
assert.equal(readFav('bob').size,0);const before=rerenders;setFav(event,'alice',true);assert.equal(rerenders,before);
setFav(event,'bob',true);assert.ok(readFav('bob').has(fid(event)));
favCtx.session=null;assert.equal(readFav(null).size,0);setFav(event,'bob',true);
assert.equal(saved.get(aliceKey),JSON.stringify(['event:event-one']));
favCtx.session={user:{id:'alice'}};failWrite=true;setFav(event,'alice',false);assert.match(favFields.favoriteStatus.textContent,/nicht gespeichert/);favFields.favoriteStatus.textContent="";assert.ok(readFav('alice').has(fid(event)));failWrite=false;
const beforeReadFailure=saved.get(aliceKey);
failRead=true;
setFav({...event,id:'different'},'alice',true);
failRead=false;
assert.equal(saved.get(aliceKey),beforeReadFailure,'A failed read must never overwrite an existing list');
assert.match(favFields.favoriteStatus.textContent,/nicht gespeichert/);favFields.favoriteStatus.textContent="";
setFav(event,'alice',true);
assert.ok(readFav('alice').has(fid(event)),'Two tabs saving the same activity must not undo the first save');
setFav(event,'alice',false);
setFav(event,'alice',false);
assert.equal(readFav('alice').size,0);assert.ok(readFav('bob').has(fid(event)));
saved.set(aliceKey,'broken-json');assert.equal(readFav('alice'),null);
assert.match(html,/favoriteOwner=favoriteViewer\(\),favorites=readFavorites\(favoriteOwner\)/);
setFav(event,'alice',true);assert.equal(saved.get(aliceKey),'broken-json');assert.match(favFields.favoriteStatus.textContent,/nicht gespeichert/);favFields.favoriteStatus.textContent="";
// A failed lock must never be retried outside the lock.
favCtx.window.navigator={locks:{request:async()=>{throw Error('denied');}}};
saved.set(aliceKey,'[]');
await setFav(event,'alice',true);
assert.equal(saved.get(aliceKey),'[]');
assert.match(favFields.favoriteStatus.textContent,/nicht gespeichert/);
assert.equal(favFields.favoriteRetry.hidden,false);
let releaseLock;
favCtx.window.navigator.locks.request=(name,action)=>{
  assert.equal(name,aliceKey);
  return new Promise(resolve=>{releaseLock=()=>resolve(action());});
};
const staleSave=setFav(event,'alice',true);
favCtx.avatarAccountEpoch+=2; // logout + sign back in to the same account
releaseLock();await staleSave;
assert.equal(saved.get(aliceKey),'[]');
const queuedSave=setFav(event,'alice',true);
saved.set(aliceKey,'["event:other"]');
releaseLock();await queuedSave;
assert.deepEqual([...readFav('alice')],['event:other','event:event-one']);
delete favCtx.window.navigator;
const previousRenders=rerenders;
handlers.storage({key:'zazimo.favorites.v2:user:bob',storageArea:favCtx.localStorage});
handlers.storage({key:aliceKey,storageArea:{}});
assert.equal(rerenders,previousRenders,'Ignore another account and session storage');
handlers.storage({key:aliceKey,storageArea:favCtx.localStorage});
handlers.storage({key:null,storageArea:favCtx.localStorage});
assert.equal(rerenders,previousRenders+2,'Reload the active filter on a matching write or clear');
favCtx.session=null;
saved.delete(guestKey);
saved.set(oldKey,JSON.stringify([Object.values(pipeA).join('|')]));
assert.notEqual(fid(pipeA),fid(pipeB));
assert.equal(readFav(null).size,0,'Ambiguous legacy IDs cannot be assigned safely');
setFav(pipeB,null,true);
assert.deepEqual([...readFav(null)],[fid(pipeB)]);
console.log('Account-scoped activity favorite isolation and legacy guest compatibility checks passed');
