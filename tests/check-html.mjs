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

const helpers=html.match(/function removeLiveViewerMap\(button\)\{[\s\S]*?(?=let liveViewerTimer=null;)/)?.[0];
assert.ok(helpers,'GPS viewer cleanup helpers missing');
let removed=0,cleared=[];
const clearLiveViewer=new Function('clearTimeout',helpers+';return clearLiveViewer;')(id=>cleared.push(id));
const button={_liveViewing:true,_liveGeneration:3,_liveExpiryTimer:42,_liveMap:{remove(){removed++;}},_liveMapDiv:{},_liveMarker:{},_liveBody:{textContent:'private coordinates'}};
clearLiveViewer(button);
assert.equal(removed,1);
assert.deepEqual(cleared,[42]);
assert.equal(button._liveViewing,false);
assert.equal(button._liveGeneration,4);
assert.equal(button._liveMap,null);
assert.equal(button._liveMapDiv,null);
assert.equal(button._liveMarker,null);
assert.equal(button._liveExpiryTimer,null);
assert.equal(button._liveBody.textContent,'🛰 Live-Standort');
clearLiveViewer(button,'expired');
assert.equal(removed,1,'Cleanup must be idempotent');
assert.equal(button._liveBody.textContent,'expired');
assert.ok(html.includes('if(btn._liveViewing&&!btn.disabled)btn.click();'),'Poll only previously opened live shares');
assert.ok(html.includes('(open._liveGeneration||0)!==request'),'Discard responses after viewer cleanup');
assert.ok(html.includes('expiry<=Date.now()'),'Reject expired response before rendering');
assert.ok(html.includes('setTimeout(()=>clearLiveViewer(open,"Freigabe abgelaufen oder beendet.")'),'Clear coordinates at expiry even without network');
console.log('Live GPS viewer privacy checks passed');

const viewerHandler=html.match(/open\.onclick=async\(\)=>\{if\(!session\?\.user\?\.id\|\|lastRenderedConversation[\s\S]*?(?=;p\.append\(open\);)/)?.[0];
assert.ok(viewerHandler,'Live GPS click handler missing');
let panelHidden=false,recipient='recipient',replyResolve,calls=0;
const session={user:{id:'viewer'},access_token:'token'};
const document={hidden:false,getElementById(id){return id==='messageRecipient'?{value:recipient}:{classList:{contains:()=>panelHidden}};}};
const fakeBody={textContent:'hidden',replaceChildren(){throw Error('Coordinates must not render');}};
const open={disabled:false,isConnected:true,_liveBody:fakeBody};
const liveMatch=['','share'];
const api=()=>{calls++;return new Promise(resolve=>{replyResolve=resolve;});};
const install=new Function('open','session','document','lastRenderedConversation','liveMatch','api','body','clearLiveViewer','removeLiveViewerMap',viewerHandler);
install(open,session,document,'viewer:recipient',liveMatch,api,fakeBody,clearLiveViewer,()=>{});
assert.equal(calls,0,'Rendering must not trigger location read');
panelHidden=true;await open.onclick();assert.equal(calls,0);
panelHidden=false;recipient='other';await open.onclick();assert.equal(calls,0,'Stale conversation cannot read coordinates');
recipient='recipient';let pending=open.onclick();assert.equal(calls,1);
clearLiveViewer(open);replyResolve([{latitude:1,longitude:2,expires_at:new Date(Date.now()+60000).toISOString()}]);await pending;
assert.equal(fakeBody.textContent,'🛰 Live-Standort','Late response after clearing must not render');
pending=open.onclick();session.access_token='new-token';replyResolve([{latitude:1,longitude:2,expires_at:new Date(Date.now()+60000).toISOString()}]);await pending;
assert.equal(fakeBody.textContent,'🛰 Live-Standort','Late response from old token must not render');
pending=open.onclick();replyResolve([{latitude:1,longitude:2,expires_at:new Date(Date.now()-1000).toISOString()}]);await pending;
assert.equal(fakeBody.textContent,'Freigabe abgelaufen oder beendet.');
assert.equal(open._liveViewing,false);

 // A canceled old request must not unlock a newer read, including after reopening.
 {
 const deadlines=new Map();let sequence=0;
 const schedule=(fn,ms)=>{deadlines.set(++sequence,{fn,ms});return sequence;};
 const cancel=id=>deadlines.delete(id);
 const clear=new Function('clearTimeout',helpers+';return clearLiveViewer;')(cancel);
 const requests=[],viewSession={user:{id:'viewer'},access_token:'token'};
 const viewBody={textContent:'private',replaceChildren(){throw Error('Stale coordinates must not render');}};
 const view={disabled:false,isConnected:true,_liveBody:viewBody};
 const read=(path,options)=>new Promise(resolve=>requests.push({resolve,signal:options.signal}));
 new Function('open','session','document','lastRenderedConversation','liveMatch','api','body','clearLiveViewer','removeLiveViewerMap','setTimeout','clearTimeout',viewerHandler)(view,viewSession,document,'viewer:recipient',liveMatch,read,viewBody,clear,()=>{},schedule,cancel);
 const old=view.onclick();assert.equal(view.disabled,true);
 clear(view);assert.equal(requests[0].signal.aborted,true);assert.equal(view.disabled,false);
 const fresh=view.onclick();assert.equal(view.disabled,true);
 requests[0].resolve([]);await old;
 assert.equal(view.disabled,true,'Old completion must not unlock the newer request');
 assert.equal(view._liveReadController.signal,requests[1].signal);
 viewBody.textContent='private';viewSession.access_token='renewed';
 requests[1].resolve([{latitude:1,longitude:2}]);await fresh;
 assert.equal(viewBody.textContent,'🛰 Live-Standort','Token change must clear previously rendered coordinates');
 assert.equal(view.disabled,false);
 viewBody.textContent='private';const stalled=view.onclick();
 const deadline=[...deadlines.values()].find(x=>x.ms===10000);assert.ok(deadline);
 deadline.fn();await stalled;
 assert.equal(requests[2].signal.aborted,true);
 assert.equal(viewBody.textContent,'Standort nicht verfügbar.','A stalled read must clear previously rendered coordinates');
 assert.equal(view.disabled,false);assert.equal(view._liveViewing,false);
 assert.equal(deadlines.size,0,'Read timers must be cleared');
 requests[2].resolve([]);
 }

console.log('Live GPS viewer asynchronous regression checks passed');

const revokeCode=html.match(/async function revokeOwnedLiveShare\(id,user\)\{[\s\S]*?(?=liveStop\.onclick=endLiveShare;)/)?.[0];
assert.ok(revokeCode,'GPS sender revoke helpers missing');
const makeSender=new Function('api','initialSession','setTimeout=globalThis.setTimeout','clearTimeout=globalThis.clearTimeout',revokeCode+`;let session=initialSession,liveShare={id:'share',user:'owner'},liveStopPending=null,liveStop={disabled:false},liveStart={disabled:false},liveStatus={textContent:''},watchStops=0;function stopLiveWatch(){watchStops++;}function liveStopText(i){return String(i);}return {endLiveShare,revokeOwnedLiveShare,setSession(v){session=v;},state(){return {liveShare,watchStops,status:liveStatus.textContent,startDisabled:liveStart.disabled,stopDisabled:liveStop.disabled};}};`);
const checkSender=async()=>{
 let calls=0;
 for(const response of [true,false]){
  const h=makeSender(async()=>{calls++;return response;},{user:{id:'owner'}});
  assert.equal(await h.endLiveShare(),true);
  assert.equal(h.state().liveShare,null);
  assert.equal(h.state().watchStops,1);
 }
 for(const response of [null,{},'false']){
  const h=makeSender(async()=>response,{user:{id:'owner'}});
  assert.equal(await h.endLiveShare(),false);
  assert.equal(h.state().liveShare.id,'share');
  assert.equal(h.state().stopDisabled,false);
 }
 const h=makeSender(async()=>{throw Error('offline');},{user:{id:'owner'}});
 assert.equal(await h.endLiveShare(),false);
 assert.equal(h.state().watchStops,1);
 assert.equal(h.state().liveShare.stopRequested,true,'Remember explicit revocation after network failure');
 assert.equal(h.state().startDisabled,true);
 const wrong=makeSender(async()=>{throw Error('must not call');},{user:{id:'other'}});
 assert.equal(await wrong.endLiveShare(),false);
 assert.equal(wrong.state().watchStops,0);
 let resolveStop,n=0;
 const race=makeSender(()=>{n++;return new Promise(resolve=>{resolveStop=resolve;});},{user:{id:'owner'}});
 const first=race.endLiveShare(),second=race.endLiveShare();
 assert.equal(n,1);
 race.setSession({user:{id:'other'}});
 resolveStop(true);
 assert.equal(await first,false);
 assert.equal(await second,false);
 assert.equal(race.state().liveShare.id,'share');
 assert.equal(race.state().status,'0');
 assert.equal(calls,2);
};
await checkSender();
{
 let calls=0,timeout,firstSignal,lateResolve,clearedTimers=0;
 const h=makeSender((path,options)=>{
  assert.ok(path.endsWith('/stop_live_location'));
  if(++calls===1){firstSignal=options.signal;return new Promise(resolve=>lateResolve=resolve);}
  return Promise.resolve(false); // The earlier timed-out stop may already have committed.
 },{user:{id:'owner'}},(fn,ms)=>{assert.equal(ms,15000);timeout=fn;return calls;},()=>{clearedTimers++;});
 const pending=h.endLiveShare();
 assert.equal(h.state().stopDisabled,true);
 timeout();
 assert.equal(await pending,false,'Unresponsive stop must release the pending state');
 assert.equal(firstSignal.aborted,true);
 assert.equal(h.state().liveShare.stopRequested,true);
 assert.equal(h.state().stopDisabled,false);
 assert.equal(h.state().startDisabled,true);
 assert.equal(await h.endLiveShare(),true,'Retry must accept an already-revoked grant');
 lateResolve(true);
 await Promise.resolve();
 assert.equal(h.state().liveShare,null);
 assert.equal(h.state().startDisabled,false);
 assert.equal(calls,2);
 assert.equal(clearedTimers,2);
}
console.log('GPS stop timeout and idempotent retry checks passed');
assert.ok(html.includes('if(!current())return;stop.disabled=true;'),'Recovered-share action must reject stale account or list');
assert.ok(html.includes('if(!await endLiveShare())throw Error("Stop not confirmed");'),'Recovery must share the active sender stop path');
console.log('Live GPS sender revocation checks passed');

const recoveryDictionary=html.match(/const liveRecoveryMessages=(\{[^\n]*?\});function liveRecoveryText/)?.[1];
assert.ok(recoveryDictionary,'GPS recovery translations missing');
const recoveryTranslations=JSON.parse(recoveryDictionary);
const recoveryLanguages=JSON.parse(html.match(/const supportedLanguages=(\[[^\n]*?\]);/)?.[1]);
assert.deepEqual(Object.keys(recoveryTranslations).sort(),recoveryLanguages.sort());
for(const [lang,strings] of Object.entries(recoveryTranslations)){
 assert.equal(strings.length,8,lang);
 assert.ok(strings.every(s=>typeof s==='string'&&s.trim()),lang);
}
assert.ok(html.includes('if(!Array.isArray(rows))throw Error("Invalid recovery response");'));
assert.ok(html.includes('label.textContent=labelText+" · "+liveStopText(2)'));
assert.ok(html.includes('document.getElementById("liveLocationRecover").textContent=liveRecoveryText(0)'));
console.log('GPS recovery localization checks passed');

const recoveryPagerCode=html.match(/async function fetchAllLiveRecovery\(api,current\)\{[\s\S]*?(?=\nlet liveRecoveryRequest=0;)/)?.[0];
assert.ok(recoveryPagerCode,'GPS recovery pager missing');
const recoveryPager=new Function(recoveryPagerCode+';return fetchAllLiveRecovery;')();
const recoveryFixture=Array.from({length:65},(_,i)=>({share_id:'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0')}));
let recoveryCalls=0;
const recoveryApi=async path=>{
 recoveryCalls++;
 const cursor=path.match(/share_id=gt\.([^&]+)/)?.[1]||'';
 return recoveryFixture.filter(x=>x.share_id>cursor).slice(0,30);
};
assert.deepEqual(await recoveryPager(recoveryApi,()=>true),recoveryFixture);
assert.equal(recoveryCalls,3);
assert.deepEqual(await recoveryPager(async()=>[],()=>true),[]);
assert.equal(await recoveryPager(async()=>{recoveryCalls=0;return recoveryFixture.slice(0,30);},()=>recoveryCalls!==0),null);
await assert.rejects(recoveryPager(async()=>({}),()=>true),/Invalid recovery response/);
await assert.rejects(recoveryPager(async()=>[recoveryFixture[1],recoveryFixture[0]],()=>true),/Invalid recovery cursor/);
await assert.rejects(recoveryPager(async()=>recoveryFixture.slice(0,30),()=>true),/Invalid recovery cursor/);
// A token refresh is not an identity change; a logout/account switch still invalidates recovery.
assert.ok(html.includes('if(identityChanged){++sessionIdentityGeneration;stopLiveViewer();resetLiveSession();resetOtherLocationDrafts();}'));
assert.ok(html.includes('if(identityChanged||!user)document.getElementById("messagesPanel").classList.add("hidden");'));
assert.ok(html.includes('fetchAllLiveRecovery(api,()=>session?.user?.id===user&&request===liveRecoveryRequest)'));
let recoverySession={user:{id:'owner'},access_token:'old'},recoveryGeneration=1;
const generationAtStart=recoveryGeneration;
assert.deepEqual(await recoveryPager(async path=>{
 recoverySession={user:{id:'owner'},access_token:'refreshed'};
 return recoveryApi(path);
},()=>recoverySession?.user?.id==='owner'&&recoveryGeneration===generationAtStart),recoveryFixture);
assert.equal(await recoveryPager(async()=>{recoveryGeneration++;return recoveryFixture.slice(0,30);},()=>recoverySession?.user?.id==='owner'&&recoveryGeneration===generationAtStart),null);
// A failed later page is not an authoritative empty or partial recovery list.
{
 const timers=new Map();let sequence=0,resolveLate,signal,calls=0;
 const schedule=(fn,ms)=>{assert.equal(ms,15000);timers.set(++sequence,fn);return sequence;};
 const cancel=id=>timers.delete(id);
 const pager=new Function('setTimeout','clearTimeout',recoveryPagerCode+';return fetchAllLiveRecovery;')(schedule,cancel);
 const pending=pager(async(path,options)=>{calls++;if(calls===1)return recoveryFixture.slice(0,30);signal=options.signal;return new Promise(resolve=>{resolveLate=resolve;});},()=>true);
 for(let i=0;i<10&&calls<2;i++)await Promise.resolve();
 assert.equal(calls,2);assert.equal(timers.size,1);
 const rejected=assert.rejects(pending,/GPS recovery timeout/);
 [...timers.values()][0]();await rejected;
 assert.equal(signal.aborted,true);assert.equal(timers.size,0);
 resolveLate(recoveryFixture.slice(30,60));await Promise.resolve();assert.equal(calls,2);
}
console.log('GPS recovery paging checks passed');

const recoveryReconcileCode=html.match(/async function reconcileRecoveredLiveShare\(rows,expected\)\{[\s\S]*?(?=async function recoverLiveShares)/)?.[0];
assert.ok(recoveryReconcileCode,'GPS recovery reconciliation missing');
const makeRecoveryReconcile=new Function('share','user','start','stop','revoke', 'let liveShare=share,session={user:{id:user}},liveStartPending=start,liveStopPending=stop;const endLiveShare=revoke;'+recoveryReconcileCode+';return reconcileRecoveredLiveShare;');
const localGrant={id:'s',user:'owner'};
for(const [current,user,start,stop,rows,expected,want] of [
 [localGrant,'owner',null,null,[],localGrant,1],
 [localGrant,'owner',null,null,[{share_id:'s'}],localGrant,0],
 [localGrant,'owner',{},null,[],localGrant,0],
 [localGrant,'owner',null,{},[],localGrant,0],
 [localGrant,'other',null,null,[],localGrant,0],
 [{...localGrant},'owner',null,null,[],localGrant,0],
 [localGrant,'owner',null,null,[],null,0]
]){
 let revokes=0;
 const reconcile=makeRecoveryReconcile(current,user,start,stop,async()=>{revokes++;});
 await reconcile(rows,expected);
 assert.equal(revokes,want,'Only the original, absent, idle local share may be revoked');
}
const stoppedGrant={...localGrant,stopRequested:true};
for(const [current,user,start,stop,want] of [[stoppedGrant,'owner',null,null,1],[stoppedGrant,'owner',{},null,1],[stoppedGrant,'owner',null,{},0],[stoppedGrant,'other',null,null,0],[{...stoppedGrant},'owner',null,null,0]]){
 let retries=0;
 const reconcile=makeRecoveryReconcile(current,user,start,stop,async()=>{retries++;return true;});
 assert.equal(await reconcile([{share_id:'s'}],stoppedGrant),Boolean(want));
 assert.equal(retries,want,'Retry only a current, explicitly stopped grant');
}
assert.equal(await makeRecoveryReconcile(stoppedGrant,'owner',null,null,async()=>false)([{share_id:'s'}],stoppedGrant),false,'Failed retry must not hide an active server grant');
assert.ok(html.includes('if(revoked)rows=rows.filter(item=>item.share_id!==expected.id);'),'Successful retry removes stale recovered card');
let finishRecoveryStop;
const recoveryStop=makeRecoveryReconcile(localGrant,'owner',null,null,()=>new Promise(resolve=>{finishRecoveryStop=resolve;}));
let recoveryStopDone=false;
const pendingRecoveryStop=recoveryStop([],localGrant).then(()=>{recoveryStopDone=true;});
await Promise.resolve();
assert.equal(recoveryStopDone,false,'Wait for server revocation path before displaying recovery result');
finishRecoveryStop();await pendingRecoveryStop;
assert.equal(recoveryStopDone,true);
assert.ok(html.includes('await reconcileRecoveredLiveShare(rows,expected);if(session?.user?.id!==user||request!==liveRecoveryRequest)return;'));
assert.ok(html.includes('Warte auf die nächste GPS-Aktualisierung.";recoverLiveShares();'));
console.log('GPS recovery reconciliation checks passed');

const oneShotCode=html.match(/let messageLocationGeneration=0;document\.getElementById\("messageLocation"\)\.onclick=\(\)=>\{[\s\S]*?(?=;document\.getElementById\("messageRecipient"\)\.addEventListener)/)?.[0];
assert.ok(oneShotCode,'One-shot GPS handler missing');
assert.ok(html.includes('messageDraftRecipient="";++messageLocationGeneration;document.getElementById("messageLocation").disabled=false;'),'Identity switch must invalidate pending one-shot GPS');
const makeOneShot=new Function('let session={user:{id:"a"}},sessionIdentityGeneration=0;const button={disabled:false},recipient={value:"b"},field={value:""},status={textContent:""};const document={getElementById:id=>({messageLocation:button,messageRecipient:recipient,messageBody:field,messageStatus:status})[id]};let callbacks=[];const navigator={geolocation:{getCurrentPosition(ok,fail){callbacks.push({ok,fail});}}};const confirm=()=>true,locationText=i=>String(i);'+oneShotCode+';return {click:()=>button.onclick(),change(id){session={user:{id}};sessionIdentityGeneration++;messageLocationGeneration++;button.disabled=false;field.value="";status.textContent="";},refresh(){session={user:{id:"a"}};},ok(i){callbacks[i].ok({coords:{latitude:1,longitude:2}});},fail(i){callbacks[i].fail();},state:()=>({field:field.value,disabled:button.disabled,status:status.textContent})};');
const oldOneShot=makeOneShot();oldOneShot.click();oldOneShot.change('c');oldOneShot.change('a');oldOneShot.click();
oldOneShot.ok(0);assert.equal(oldOneShot.state().field,'');assert.equal(oldOneShot.state().disabled,true);
oldOneShot.fail(0);assert.equal(oldOneShot.state().status,'');assert.equal(oldOneShot.state().disabled,true);
oldOneShot.ok(1);assert.equal(oldOneShot.state().field,'📍 Standort: 1.00000, 2.00000');assert.equal(oldOneShot.state().disabled,false);
const sameOneShot=makeOneShot();sameOneShot.click();sameOneShot.refresh();sameOneShot.ok(0);
assert.equal(sameOneShot.state().field,'📍 Standort: 1.00000, 2.00000');assert.equal(sameOneShot.state().disabled,false);
console.log('One-shot GPS identity isolation regression checks passed');




assert.ok(html.includes('messageLoadGeneration++;const nextRecipient'),'Preserve main conversation invalidation');
assert.ok(html.includes('document.title=titles[currentLanguage]||titles.en;'),'Preserve localized document title');
assert.ok(html.includes('Object.hasOwn(translations,key)'),'Preserve safe translation lookup');
console.log('Main branch integration checks passed');

const startCode=html.match(/liveStart\.onclick=async\(\)=>\{[\s\S]*?(?=;document\.getElementById\("messageRecipient"\)\.addEventListener\("change",\(\)=>\{if\(liveShare\))/)?.[0];
const resetCode=html.match(/function resetLiveSession\(\)\{[\s\S]*?(?=async function refreshLiveDurationOptions)/)?.[0];
const watchStopCode=html.match(/function stopLiveWatch\(\)\{[\s\S]*?(?=let liveStopPending=null;)/)?.[0];
assert.ok(startCode&&resetCode&&watchStopCode,'GPS startup/session helpers missing');
const makeStart=new Function('api','initialDuration','refreshMessages',revokeCode+';'+resetCode+';'+watchStopCode+';'+`
let session={user:{id:"owner"}},liveShare=null,liveWatch=null,liveExpiryTimer=null,liveStartPending=null,liveStopPending=null,liveDurationRequest=0,liveRecoveryRequest=0,logoutInProgress=false,recoveredLiveStops=new Map();
let watched=0,cleared=0,watchCallback,loadCalls=0,timerSequence=0;const timers=new Map();
const liveStatus={textContent:""},liveStart={disabled:false},liveStop={disabled:true};
const select={value:String(initialDuration),options:[{value:"15"},{value:"60"}]},recovery={replaceChildren(){}},recipient={value:"recipient"};
const document={getElementById(id){return id==="liveLocationDuration"?select:id==="liveLocationRecovery"?recovery:recipient;}};
const navigator={onLine:true,geolocation:{watchPosition(fn){watchCallback=fn;return ++watched;},clearWatch(){cleared++;}}};
const confirm=()=>true,currentLanguage="en",blockedIds=[];
const setTimeout=(fn,ms)=>{timers.set(++timerSequence,{fn,ms});return timerSequence;},clearTimeout=id=>timers.delete(id);
const liveActiveText=i=>"active"+i,liveStopText=i=>"stop"+i,gpsErrorText=i=>"error"+i,liveStartUnconfirmedText=()=>"unconfirmed",loadMessages=async()=>{loadCalls++;return refreshMessages?.();};
`+startCode+`;return {start:()=>liveStart.onclick(),stop:endLiveShare,watch:()=>watchCallback?.({coords:{latitude:1,longitude:2,accuracy:5}}),getExpiryCallback:()=>[...timers.values()].find(x=>x.ms>15000)?.fn,getDeadline:()=>[...timers.values()].find(x=>x.ms===15000)?.fn,setUser(id){resetLiveSession();session={user:{id}};},state:()=>({liveShare,liveStartPending,watched,cleared,loadCalls,startDisabled:liveStart.disabled,stopDisabled:liveStop.disabled,status:liveStatus.textContent})};`);
const gpsId='00000000-0000-4000-8000-000000000001';
const flushStart=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
let startCalls=0,resolveStart;
const delayedStart=makeStart(async path=>{startCalls++;if(path.includes('start_live_location'))return new Promise(resolve=>{resolveStart=resolve;});throw Error('Stale request must not run');},15);
const pendingStart=delayedStart.start();
await delayedStart.start();
assert.equal(startCalls,1,'Duplicate start must not issue another RPC');
delayedStart.setUser('other');delayedStart.setUser('owner');
resolveStart(gpsId);await pendingStart;
assert.equal(delayedStart.state().watched,0,'Old start response must not start GPS even after switching back');
assert.equal(delayedStart.state().liveShare,null);
assert.equal(delayedStart.state().startDisabled,false);
assert.equal(startCalls,1);
const invalidStart=makeStart(async()=>{throw Error('Invalid duration reached API');},16);
await invalidStart.start();assert.equal(invalidStart.state().watched,0);assert.equal(invalidStart.state().startDisabled,false);
for(const duration of [15,60,240,480,720,1440]){
 let calls=[],resolveStop;
 const h=makeStart(async (path,options)=>{calls.push([path,JSON.parse(options.body)]);if(path.includes('start_live_location'))return gpsId;if(path.includes('stop_live_location'))return new Promise(resolve=>{resolveStop=resolve;});return true;},duration);
 await h.start();
 assert.equal(calls[0][1].duration_minutes,duration);
 assert.equal(h.state().watched,1);
 assert.equal(h.state().stopDisabled,false);
 const expiry=h.getExpiryCallback(),stopping=h.stop();
 await h.watch();
 assert.equal(calls.length,3,'GPS callback must not transmit while revoking');
 resolveStop(true);assert.equal(await stopping,true);
 assert.equal(h.state().liveShare,null);
 h.setUser('other');expiry();assert.equal(calls.length,3,'Old expiry callback must not revoke a new session');
}
let resolveMessage, messageCalls=0;
const pendingMessage=makeStart(async path=>{if(path.includes('start_live_location'))return gpsId;if(path.includes('direct_messages')){messageCalls++;return new Promise(resolve=>{resolveMessage=resolve;});}if(path.includes('stop_live_location'))return true;throw Error('GPS must not transmit after stop');},15);
const sending=pendingMessage.start();
await flushStart();
assert.equal(messageCalls,1);
assert.equal(pendingMessage.state().stopDisabled,false,'Sender must be able to stop while delivery is pending');
assert.equal(await pendingMessage.stop(),true);
assert.equal(pendingMessage.state().cleared,1);
await pendingMessage.watch();
resolveMessage(true);await sending;
assert.equal(pendingMessage.state().liveShare,null);
assert.equal(pendingMessage.state().stopDisabled,true);
assert.equal(pendingMessage.state().startDisabled,false);
let failedCalls=[];
const failedStart=makeStart(async path=>{failedCalls.push(path);if(path.includes('start_live_location'))return gpsId;if(path.includes('direct_messages'))throw Error('Message failed');return false;},15);
await failedStart.start();
assert.equal(failedCalls.length,3);
assert.equal(failedStart.state().liveShare,null,'Already removed share must not be resurrected after start failure');
assert.equal(failedStart.state().cleared,1);
assert.equal(failedStart.state().startDisabled,false);
const offlineStart=makeStart(async path=>{if(path.includes('start_live_location'))return gpsId;throw Error('Offline');},15);
await offlineStart.start();
assert.equal(offlineStart.state().liveShare.id,gpsId,'Failed revoke must preserve a retryable share');
assert.equal(offlineStart.state().liveShare.stopRequested,true,'Failed startup cleanup must also retry revocation on reconnect');
assert.equal(offlineStart.state().stopDisabled,false);
assert.equal(offlineStart.state().startDisabled,true);
assert.ok(html.includes('const identityChanged=previousUserId!==s?.user?.id;'),'Account identity, not token refresh, determines GPS reset');
assert.ok(html.includes('if(liveStartPending){liveStatus.textContent=liveActiveText(2);return;}logoutInProgress=true;'));
// A hung update is ambiguous: stop the share rather than risk out-of-order fixes.
{
 let resolveUpdate,updateSignal,calls=[];
 const h=makeStart(async(path,options)=>{calls.push(path);if(path.includes('start_live_location'))return gpsId;if(path.includes('update_live_location')){updateSignal=options.signal;return new Promise(resolve=>{resolveUpdate=resolve;});}return true;},15);
 await h.start();const update=h.watch();
 assert.ok(h.getDeadline());h.getDeadline()();await update;
 assert.equal(updateSignal.aborted,true);
 assert.equal(h.state().cleared,1);assert.equal(h.state().liveShare,null);
 assert.equal(h.state().startDisabled,false);
 assert.equal(calls.filter(p=>p.includes('stop_live_location')).length,1);
 resolveUpdate(true);await Promise.resolve();await h.watch();
 assert.equal(calls.filter(p=>p.includes('update_live_location')).length,1);
}
// A hung chat notification must also stop the associated share and unblock the sender.
{
 let resolveDelivery,deliverySignal,calls=[];
 const h=makeStart(async(path,options)=>{calls.push(path);if(path.includes('start_live_location'))return gpsId;if(path.includes('direct_messages')){deliverySignal=options.signal;return new Promise(resolve=>{resolveDelivery=resolve;});}return true;},15);
 const started=h.start();await flushStart();
 assert.ok(h.getDeadline());h.getDeadline()();await started;
 assert.equal(deliverySignal.aborted,true);assert.equal(h.state().liveShare,null);
 assert.equal(h.state().cleared,1);assert.equal(h.state().startDisabled,false);
 assert.equal(calls.filter(p=>p.includes('stop_live_location')).length,1);
 resolveDelivery(true);await Promise.resolve();assert.equal(h.state().loadCalls,0);
}
// Failed revocation must remain visible and retryable; no later fix may be transmitted.
{
 let calls=[],stopAttempts=0;
 const h=makeStart(async(path)=>{calls.push(path);if(path.includes('start_live_location'))return gpsId;if(path.includes('update_live_location'))return new Promise(()=>{});if(path.includes('stop_live_location')&&++stopAttempts===1)throw Error('offline');return true;},15);
 await h.start();const update=h.watch();h.getDeadline()();await update;
 assert.equal(h.state().liveShare.stopRequested,true);assert.equal(h.state().stopDisabled,false);assert.equal(h.state().startDisabled,true);
 await h.watch();assert.equal(calls.filter(p=>p.includes('update_live_location')).length,1);
 assert.equal(await h.stop(),true);assert.equal(h.state().liveShare,null);
}
// A lost create response may leave an empty grant, but must never start GPS or send an invitation.
{
 let resolveCreate,signal,calls=[];
 const h=makeStart(async(path,options)=>{calls.push(path);signal=options.signal;return new Promise(resolve=>{resolveCreate=resolve;});},15);
 const started=h.start();assert.ok(h.getDeadline());h.getDeadline()();await started;
 assert.equal(signal.aborted,true);assert.equal(h.state().status,'unconfirmed');
 assert.equal(h.state().watched,0);assert.equal(h.state().liveShare,null);
 assert.equal(h.state().liveStartPending,null);assert.equal(h.state().startDisabled,false);
 resolveCreate(gpsId);await flushStart();
 assert.equal(h.state().watched,0);assert.equal(calls.length,1);
}
// Successful invitation is independent of an indefinitely stalled chat refresh.
{
 const h=makeStart(async path=>path.includes('start_live_location')?gpsId:true,15,()=>new Promise(()=>{}));
 await h.start();assert.equal(h.state().loadCalls,1);assert.equal(h.state().liveStartPending,null);
 assert.equal(await h.stop(),true);assert.equal(h.state().startDisabled,false);
}
// A malformed successful response is an unconfirmed start, never a usable grant.
for(const bad of [null,undefined,false,true,0,42,{},[],["00000000-0000-4000-8000-000000000001"],"", "not-a-uuid",gpsId+"\n",gpsId+"x"]){
 const calls=[];
 const h=makeStart(async path=>{calls.push(path);return bad;},15);
 await h.start();
 assert.equal(h.state().status,"unconfirmed");
 assert.equal(h.state().watched,0);
 assert.equal(h.state().liveShare,null);
 assert.equal(h.state().liveStartPending,null);
 assert.equal(h.state().startDisabled,false);
 assert.equal(h.state().stopDisabled,true);
 assert.equal(calls.length,1,"Malformed create response must never transmit GPS or an invitation");
}
// A non-boolean update response cannot be interpreted as acknowledged GPS delivery.
for(const bad of [null,undefined,false,0,1,"true",{},[]]){
 const calls=[];
 const h=makeStart(async path=>{calls.push(path);if(path.includes('start_live_location'))return gpsId;if(path.includes('update_live_location'))return bad;return true;},15);
 await h.start();await h.watch();
 assert.equal(h.state().liveShare,null);
 assert.equal(h.state().cleared,1);
 assert.equal(h.state().startDisabled,false);
 assert.equal(calls.filter(p=>p.includes('stop_live_location')).length,1);
 await h.watch();
 assert.equal(calls.filter(p=>p.includes('update_live_location')).length,1);
}
console.log('GPS sender startup, account isolation and duration regression checks passed');

const apiCode=html.match(/async function api\(path,options=\{\}\)\{[\s\S]*?(?=\nlet profileRefreshFlight)/)?.[0];
assert.ok(apiCode,'API helper missing');
const makeApiRace=new Function(apiCode+ `
let session={user:{id:"owner"},access_token:"old",refresh_token:"refresh",expires_at:1};
let resolveRefresh,sessionRefreshPromise=new Promise(r=>resolveRefresh=r),logoutInProgress=false,sessionIdentityGeneration=0;
const API="",headers=token=>({Authorization:token}),calls=[];
const fetch=async (path,options)=>{calls.push([path,options.headers.Authorization]);return {ok:true,json:async()=>true};};
return {api,calls,change(id){if(session?.user?.id!==(id||undefined))++sessionIdentityGeneration;session=id?{user:{id},access_token:"new",refresh_token:"refresh",expires_at:9999999999}:null;},release(){resolveRefresh();}};
`);
for(const id of ["other",null]){
 const h=makeApiRace();
 const request=h.api("/rest/v1/rpc/update_live_location",{method:"POST",body:"{}"}).then(()=>false,()=>true);
 h.change(id);h.release();
 assert.equal(await request,true,'A waiting GPS request must reject after identity changes');
 assert.equal(h.calls.length,0,'Never transmit the previous account request with new credentials');
}
for(const intermediate of ["other",null]){
 const h=makeApiRace();
 const request=h.api("/rest/v1/rpc/update_live_location",{method:"POST",body:"{}"}).then(()=>false,()=>true);
 h.change(intermediate);h.change("owner");h.release();
 assert.equal(await request,true,'A waiting request must reject even after switching back to the same account');
 assert.equal(h.calls.length,0,'Never transmit stale GPS after an account round trip');
}
const same=makeApiRace();
const sameRequest=same.api("/rest/v1/rpc/update_live_location",{method:"POST",body:"{}"});
same.change("owner");same.release();
assert.equal(await sameRequest,true,'Ordinary refresh for same user may proceed');
assert.deepEqual(same.calls,[["/rest/v1/rpc/update_live_location","new"]]);
// A deadline expiring during token refresh must not send a later request.
for(const abortBeforeCall of [true,false]){
 const h=makeApiRace(),controller=new AbortController();
 if(abortBeforeCall)controller.abort();
 const request=h.api("/rest/v1/rpc/start_live_location",{method:"POST",body:"{}",signal:controller.signal}).then(()=>false,()=>true);
 if(!abortBeforeCall)controller.abort();
 h.change("owner");h.release();
 assert.equal(await request,true);assert.equal(h.calls.length,0);
}
console.log("API token refresh identity isolation checks passed");

/* Location drafts must not survive an account or destination round trip. */
const groupGps=html.match(/document\.getElementById\("groupLocation"\)\.onclick=\(\)=>\{[^\n]+/)?.[0];
const eventGps=html.match(/eventLocationButton\.onclick=\(\)=>\{[\s\S]*?(?=;document\.getElementById\("logout"\)\.addEventListener)/)?.[0];
const manualGps=html.match(/document\.getElementById\("manualLocationForm"\)\.onsubmit=e=>\{[^\n]+/)?.[0];
assert.ok(groupGps&&eventGps&&manualGps);
const makeOtherGps=(kind,code)=>new Function(`
let session={user:{id:"a"}},sessionIdentityGeneration=0,groupLocationGeneration=0,eventLocationGeneration=0,discussionGroup={id:"g"},currentEventId="e";
const button={disabled:false},eventLocationButton=button,field={value:""},status={textContent:""},dialog={open:true};
const document={getElementById:id=>({groupLocation:button,groupPostBody:field,groupPostStatus:status,commentBody:field,commentStatus:status,eventDialog:dialog})[id]};
let callbacks=[];const navigator={geolocation:{getCurrentPosition(ok,fail){callbacks.push({ok,fail});}}};const confirm=()=>true;
`+code+`;return {click:()=>button.onclick(),identity(){sessionIdentityGeneration++;button.disabled=false;field.value="";status.textContent="";},destination(){groupLocationGeneration++;eventLocationGeneration++;button.disabled=false;field.value="";status.textContent="";},refresh(){session={user:{id:"a"}};},ok(i){callbacks[i].ok({coords:{latitude:1,longitude:2}});},fail(i){callbacks[i].fail();},state:()=>({field:field.value,disabled:button.disabled,status:status.textContent})};`)();
for(const [kind,code] of [["group",groupGps],["event",eventGps]]){
 for(const change of ["identity","destination"]){
  const h=makeOtherGps(kind,code);h.click();h[change]();h.click();h.ok(0);h.fail(0);
  assert.deepEqual(h.state(),{field:"",disabled:true,status:""},kind+" stale callback must not alter new draft");
  h.ok(1);assert.equal(h.state().field,"📍 Standort: 1.00000, 2.00000");assert.equal(h.state().disabled,false);
 }
 const h=makeOtherGps(kind,code);h.click();h.refresh();h.ok(0);assert.equal(h.state().field,"📍 Standort: 1.00000, 2.00000");
}
const makeManualGps=new Function(`
let session={user:{id:"a"}},sessionIdentityGeneration=0,generation=0,context="b",closed=0;
const field={value:""},form={},manualDialog={close(){closed++;}},lat={value:"1"},lon={value:"2"},status={textContent:""};
const document={getElementById:id=>({manualLocationForm:form,manualLat:lat,manualLon:lon,locationMapStatus:status})[id]};
const manualContext={user:"a",identity:0,context:"b",getContext:()=>context,generation:0,getGeneration:()=>generation,field,draft:""};
`+manualGps+`;return {submit(){form.onsubmit({preventDefault(){}});},identity(){sessionIdentityGeneration+=2;},destination(){generation+=2;},refresh(){session={user:{id:"a"}};},state:()=>({field:field.value,closed})};`);
for(const change of ["identity","destination"]){const h=makeManualGps();h[change]();h.submit();assert.deepEqual(h.state(),{field:"",closed:1});}
const manualSame=makeManualGps();manualSame.refresh();manualSame.submit();assert.deepEqual(manualSame.state(),{field:"📍 Standort: 1.00000, 2.00000",closed:1});
assert.ok(html.includes('resetLiveSession();resetOtherLocationDrafts();'));
assert.ok(html.includes('discussionGroup=g;++groupLocationGeneration;'));
assert.ok(html.includes('function closeDiscussion(){++groupLocationGeneration;'));
console.log("Group, event and manual location draft isolation checks passed");

const nearbyEnableCode=html.match(/document\.getElementById\("nearbyEnable"\)\.onclick=\(\)=>\{[^\n]+/)?.[0];
const nearbyDisableCode=html.match(/document\.getElementById\("nearbyDisable"\)\.onclick=async\(\)=>\{[^\n]+/)?.[0];
assert.ok(nearbyEnableCode&&nearbyDisableCode);
const makeNearbyGps=new Function(`
let session={user:{id:"a"}},nearbyLocationRequest=0,nearbyLocationDisabling=false,nearbySearchGeneration=0,nearbySearchTimer=null;
const status={textContent:""},enable={disabled:false},disable={disabled:false},results={replaceChildren(){}};
const document={getElementById:id=>({nearbyEnable:enable,nearbyDisable:disable,nearbyStatus:status,nearbyResults:results})[id]};
const callbacks=[],writes=[];const navigator={geolocation:{getCurrentPosition(ok,fail){callbacks.push({ok,fail});}}};
const clearTimeout=()=>{},searchNearby=async()=>{};
const queueNearbyLocationWrite=(body)=>new Promise(resolve=>writes.push({body,resolve}));
`+nearbyEnableCode+";"+nearbyDisableCode+`;return {enable:()=>enable.onclick(),disable:()=>disable.onclick(),ok:i=>callbacks[i].ok({coords:{latitude:1,longitude:2}}),fail:i=>callbacks[i].fail(),reset(){nearbyLocationRequest++;nearbyLocationDisabling=false;enable.disabled=false;disable.disabled=false;status.textContent="";},writes,state:()=>({enable:enable.disabled,disable:disable.disabled,disabling:nearbyLocationDisabling,status:status.textContent})};`);
{
 const h=makeNearbyGps();h.enable();const revoke=h.disable();await h.ok(0);h.fail(0);
 assert.equal(h.state().enable,true,'Stale GPS callback must not unlock enable during revocation');
 assert.equal(h.writes.length,1);assert.deepEqual(h.writes[0].body,{a:null,b:null});h.writes[0].resolve();await revoke;
 assert.equal(h.state().enable,false);assert.equal(h.state().disabling,false);
}
{
 const h=makeNearbyGps();h.enable();const write=h.ok(0);h.reset();h.enable();h.writes[0].resolve();await write;
 assert.equal(h.state().enable,true,'Old completed write must not unlock new GPS request');
 h.fail(1);assert.equal(h.state().enable,false);
}
{
 const h=makeNearbyGps();const first=h.disable();h.reset();const second=h.disable();h.writes[0].resolve();await first;
 assert.equal(h.state().disabling,true);assert.equal(h.state().enable,true);assert.equal(h.state().disable,true);
 h.writes[1].resolve();await second;assert.equal(h.state().disabling,false);
}
const resetMapCode=html.match(/function resetOtherLocationDrafts\(\)\{[\s\S]*?(?=function initLocationMap)/)?.[0];
assert.ok(resetMapCode);
const mapReset=new Function(`
let groupLocationGeneration=0,eventLocationGeneration=0,manualContext={},locationMarker={},removed=0,resets=0,lookupResets=0;
let locationMap={remove(){removed++;}};const manualDialog={open:true,close(){this.open=false;}};
const locationLookupCache=new Map([["private address",[]]]),fields={};const document={getElementById(id){return fields[id]??=(id==="manualLocationForm"?{reset(){resets++;}}:{value:"private",textContent:"private",disabled:true});}};
const resetLocationLookup=()=>{lookupResets++;};
`+resetMapCode+`;resetOtherLocationDrafts();return {removed,resets,lookupResets,cache:locationLookupCache.size,map:locationMap,marker:locationMarker,context:manualContext,open:manualDialog.open};`);
assert.deepEqual(mapReset(),{removed:1,resets:1,lookupResets:1,cache:0,map:null,marker:null,context:null,open:false});
assert.ok(html.includes('if(seq!==locationLookupSequence||manualContext!==context||!manualDialog.open)return;if(locationLookupCache.size>=50)'));
console.log("Nearby revocation and manual map account privacy checks passed");


 // A recovery-list failure must not prevent a previously requested stop.
const recoveryRunCode=html.match(/async function recoverLiveShares\(\)\{[\s\S]*?(?=document\.getElementById\("liveLocationRecover"\)\.onclick)/)?.[0];
assert.ok(recoveryRunCode);
const makeRecoveryRun=new Function('fetchAllLiveRecovery','endLiveShare',`
let liveShare={id:'id',user:'owner',stopRequested:true},liveRecoveryRequest=0,session={user:{id:'owner'}},api=()=>{};
const root={textContent:'',replaceChildren(){this.textContent='';}};
const document={getElementById:()=>root},liveRecoveryText=String;
const reconcileRecoveredLiveShare=()=>{throw Error('duplicate retry');};const retryRecoveredLiveStops=async()=>true;
`+recoveryRunCode+`;return {run:recoverLiveShares,root,change(){session={user:{id:'other'}};}};`);
for(const result of [true,false]){
 const order=[];
 const h=makeRecoveryRun(async()=>{order.push('read');throw Error('Offline');},async()=>{order.push('stop');return result;});
 await h.run();
 assert.deepEqual(order,['stop','read']);
 assert.equal(h.root.textContent,'7');
}
{
 let resolveStop,reads=0;
 const h=makeRecoveryRun(async()=>{reads++;return [];},()=>new Promise(r=>resolveStop=r));
 const p=h.run();h.change();resolveStop(true);await p;
 assert.equal(reads,0,'Do not fetch recovery after changing account during stop');
}
{
 let stops=0;
 const h=makeRecoveryRun(async()=>[],async()=>{stops++;return true;});
 await h.run();
 assert.equal(stops,1);
 assert.equal(h.root.textContent,'2');
}
console.log('GPS stop retries independent of recovery reads passed');


const recoveryVisibilityCode=html.match(/function shouldRecoverLiveList\(\)\{[^}]+\}/)?.[0];
assert.ok(recoveryVisibilityCode);
const shouldRecover=new Function('user','hidden','closed',`
const session=user?{user:{id:user}}:null,document={hidden,getElementById:()=>({classList:{contains:()=>closed}})};
`+recoveryVisibilityCode+';return shouldRecoverLiveList();');
for(const user of [null,'u'])for(const hidden of [false,true])for(const closed of [false,true]){
 assert.equal(shouldRecover(user,hidden,closed),Boolean(user&&!hidden&&!closed));
}
assert.ok(html.includes('if(!liveShare){if(shouldRecoverLiveList())recoverLiveShares();else if(!document.hidden&&recoveredLiveStops.size)retryRecoveredLiveStops();return;}'));
assert.ok(html.includes('else if(shouldRecoverLiveList())recoverLiveShares();'));
console.log('GPS recovery visibility and reconnect checks passed');


// An explicit stop of a recovered (not locally watched) grant must survive
// a transient network failure, but never cross account/session boundaries.
const recoveredStopCode=html.match(/let recoveredLiveStops=new Map\(\);\nfunction requestRecoveredLiveStop[\s\S]*?(?=let liveRecoveryRequest=0;)/)?.[0];
assert.ok(recoveredStopCode);
const makeRecoveredStop=new Function("revokeOwnedLiveShare", 'let session={user:{id:"owner"}};'+recoveredStopCode+';return {stop:(id,user="owner")=>requestRecoveredLiveStop(id,user),retry:retryRecoveredLiveStops,size:()=>recoveredLiveStops.size,reset(id="owner"){recoveredLiveStops=new Map();session=id?{user:{id}}:null;}};');
{
 let calls=0,offline=true;
 const h=makeRecoveredStop(async()=>{calls++;if(offline)throw Error("offline");});
 await assert.rejects(h.stop("grant"),/offline/);
 assert.equal(h.size(),1);
 assert.equal(await h.retry(),false);
 assert.equal(calls,2);
 offline=false;
 assert.equal(await h.retry(),true);
 assert.equal(h.size(),0);
 assert.equal(calls,3);
 assert.equal(await h.retry(),true);
 assert.equal(calls,3,"No extra request for a confirmed stop");
 await assert.rejects(h.stop("other","stranger"),/Session changed/);
 assert.equal(calls,3);
}
{
 let calls=0,release;
 const h=makeRecoveredStop(()=>{calls++;return new Promise(r=>release=r);});
 const a=h.stop("grant"),b=h.stop("grant");
 assert.equal(a,b);
 const retry=h.retry();
 assert.equal(calls,1,"Manual and reconnect stops share one request");
 release();await a;await b;
 assert.equal(await retry,true);
 assert.equal(h.size(),0);
}
{
 const requests=[];
 const h=makeRecoveredStop(id=>new Promise(resolve=>requests.push({id,resolve})));
 const old=h.stop("grant").then(()=>true,()=>false);
 h.reset("other");h.reset();
 const fresh=h.stop("grant");
 requests[0].resolve();
 assert.equal(await old,false);
 assert.equal(h.size(),1,"An old completion cannot clear a new session's queue");
 requests[1].resolve();await fresh;
 assert.equal(h.size(),0);
}
{
 let calls=[],offline=true,release;
 const h=makeRecoveredStop(async id=>{calls.push(id);if(offline)throw Error("offline");await new Promise(r=>release=r);});
 await assert.rejects(h.stop("a"));
 await assert.rejects(h.stop("b"));
 offline=false;const retry=h.retry();
 h.reset(null);release();
 assert.equal(await retry,false);
 assert.deepEqual(calls,["a","b","a"],"Do not retry subsequent old-account grants after logout");
 assert.equal(h.size(),0);
}
assert.ok(html.includes('function resetLiveSession(){recoveredLiveStops=new Map();'));
assert.ok(html.includes('else await requestRecoveredLiveStop(item.share_id,user);'));
assert.ok(html.includes('await retryRecoveredLiveStops();if(session?.user?.id!==user||request!==liveRecoveryRequest)return;let rows='));
assert.ok(html.includes('else if(recoveredLiveStops.size)retryRecoveredLiveStops();'));
assert.ok(html.includes('if(recoveredLiveStops.size&&!await retryRecoveredLiveStops())'));
console.log("Recovered GPS grant stop retry and identity isolation checks passed");


// Direct messages: late sends and confirmation reads must not touch a new identity epoch.
assert.ok(html.includes('messageSendPending=null;const sendButton=document.getElementById("messageForm")'),'Identity reset releases the previous send lock');
const directSendCode=html.match(/let messageSendPending=null;const pendingMessageIdentity=new Map\(\);[\s\S]*?(?=\ndocument\.getElementById\("authOpen"\))/)?.[0];
assert.ok(directSendCode,'Direct message handler missing');
const makeDirectSend=new Function('let session={user:{id:"a"}},sessionIdentityGeneration=0,handler,calls=[],i=0;const button={disabled:false},field={value:"old"},status={textContent:""},recipient={value:"b"},form={querySelector:()=>button,addEventListener:(name,fn)=>handler=fn};const document={getElementById:id=>({messageForm:form,messageRecipient:recipient,messageBody:field,messageStatus:status})[id]};const blockedIds=[],navigator={onLine:true},crypto={randomUUID:()=>String(++i)},sendText=i=>String(i),messageDrafts=new Map();const api=(path,options)=>new Promise((resolve,reject)=>calls.push({path,options,resolve,reject}));const refreshDailyQuotas=()=>{},loadConversationOverview=async()=>{},loadMessages=async()=>{};'+directSendCode+';return {submit:()=>handler({preventDefault(){},currentTarget:form}),switchTo(id){sessionIdentityGeneration++;session={user:{id}};pendingMessageIdentity.clear();messageDrafts.clear();messageSendPending=null;button.disabled=false;field.value="";status.textContent="";},setDraft(v){field.value=v;messageDrafts.set(recipient.value,v)},switchRecipient(id){messageDrafts.set(recipient.value,field.value);recipient.value=id;field.value=messageDrafts.get(id)||"";status.textContent=""},calls,state:()=>({pending:!!messageSendPending,disabled:button.disabled,draft:field.value,status:status.textContent})};');
for(const fail of [false,true]){
 const x=makeDirectSend(),old=x.submit();
 x.switchTo("c");x.switchTo("a");x.setDraft("new");
 const next=x.submit();
 assert.equal(x.calls.length,2);
 if(fail)x.calls[0].reject(Error("network"));else x.calls[0].resolve(null);
 await old;
 assert.equal(x.calls.length,2,'Old failed send must not start a confirmation read in the new session');
 assert.deepEqual(x.state(),{pending:true,disabled:true,draft:"new",status:""});
 x.calls[1].resolve(null);await next;
 assert.equal(x.state().disabled,false);assert.equal(x.state().draft,"");
}
{
 const x=makeDirectSend(),old=x.submit();
 x.calls[0].reject(Error("network"));await Promise.resolve();
 assert.equal(x.calls.length,2);
 x.switchTo("c");x.switchTo("a");x.setDraft("new");
 const next=x.submit();
 x.calls[1].resolve([{body:"old"}]);await old;
 assert.deepEqual(x.state(),{pending:true,disabled:true,draft:"new",status:""});
 x.calls[2].resolve(null);await next;
 assert.equal(x.state().draft,"");
}
console.log("Direct message identity-epoch regressions passed");

 
// Delivery acknowledgements must reconcile the originating draft even when another thread is open.
for(const confirmedRead of [false,true]){
 const x=makeDirectSend(),first=x.submit();
 x.switchRecipient("c");x.setDraft("different");
 if(confirmedRead){x.calls[0].reject(Error("network"));await Promise.resolve();x.calls[1].resolve([{body:"old"}]);}
 else x.calls[0].resolve(null);
 await first;
 assert.equal(x.state().draft,"different");assert.equal(x.state().status,"");
 x.switchRecipient("b");assert.equal(x.state().draft,"","Delivered draft must not reappear");
}
{
 const x=makeDirectSend(),first=x.submit();
 x.setDraft("edited");x.switchRecipient("c");x.calls[0].resolve(null);await first;
 x.switchRecipient("b");assert.equal(x.state().draft,"edited","Newer draft must survive acknowledgement");
}
{
 const x=makeDirectSend(),first=x.submit(),id=JSON.parse(x.calls[0].options.body).id;
 x.calls[0].reject(Error("network"));await Promise.resolve();x.calls[1].resolve([]);await first;
 x.switchRecipient("c");x.setDraft("another");const second=x.submit();
 assert.notEqual(JSON.parse(x.calls[2].options.body).id,id);x.calls[2].resolve(null);await second;
 x.switchRecipient("b");const retry=x.submit();assert.equal(JSON.parse(x.calls[3].options.body).id,id,"Uncertain delivery must retain its id across conversations");
 x.calls[3].resolve(null);await retry;assert.equal(x.state().draft,"");
}
console.log("Direct message cross-conversation delivery regressions passed");


// Member search shortcuts must use the same draft/GPS invalidation as manual recipient selection.
assert.ok(html.includes('msg.onclick=()=>openMessageContact(p.id);'));
const contactCode=html.match(/let messageContactOpenGeneration=0;async function openMessageContact\(peer\)\{[\s\S]*?(?=let messageLocationGeneration=0;)/)?.[0];
assert.ok(contactCode,"Contact and draft handlers missing");
const makeContact=new Function('let session={user:{id:"a"}},sessionIdentityGeneration=0,messageLoadGeneration=0,lastRenderedConversation="",lastRenderedMessagesSignature="",hidden=false,scrolls=0,loads=0,viewerStarts=0,recoveries=0,planReads=0;const waits=[],field={value:""},status={textContent:""},thread={querySelectorAll:()=>[],textContent:""},handlers={};const select={value:"b",options:[{value:"b"},{value:"c"},{value:"d"}],addEventListener:(name,fn)=>handlers[name]=fn,dispatchEvent:event=>handlers.change(event)};const panel={classList:{remove:()=>hidden=false,contains:()=>hidden},scrollIntoView:()=>scrolls++};const document={getElementById:id=>({messageRecipient:select,messageBody:{get value(){return field.value},set value(v){field.value=v},addEventListener:(name,fn)=>handlers[name]=fn},messageStatus:status,messageThread:thread,messagesPanel:panel})[id]};const Event=function(){this.isTrusted=false};const refreshProfiles=()=>new Promise(resolve=>waits.push(resolve)),loadBlocks=async()=>{},loadConversationOverview=async()=>{},loadMessages=async()=>{loads++},showAuth=()=>{},clearLiveViewer=()=>{},updateBlockButton=()=>{},startMessageRefresh=()=>{},startLiveViewer=()=>viewerStarts++,recoverLiveShares=()=>recoveries++,refreshLiveDurationOptions=()=>planReads++;'+contactCode+';return {open:openMessageContact,waits,input(v){field.value=v;handlers.input()},location(v){field.value=v},manual(id){select.value=id;handlers.change({isTrusted:true})},switchAccount(){sessionIdentityGeneration++;session={user:{id:"a"}};field.value="";messageDrafts.clear();messageDraftRecipient=""},hide(){hidden=true},state:()=>({recipient:select.value,draft:field.value,scrolls,loads,viewerStarts,recoveries,planReads,stored:[...messageDrafts]})};');
{
 const x=makeContact();x.input("private to b");const pending=x.open("c");x.waits[0]();await pending;
 assert.equal(x.state().recipient,"c");assert.equal(x.state().draft,"");x.input("private to c");x.manual("b");assert.equal(x.state().draft,"private to b");
}
{
 const x=makeContact();x.location("📍 Standort: 1.00000, 2.00000");const pending=x.open("c");x.waits[0]();await pending;
 assert.equal(x.state().draft,"");assert.deepEqual(x.state().stored,[]);x.manual("b");assert.equal(x.state().draft,"");
}
{
 const x=makeContact();x.input("prior text");x.location("📍 Standort: 1.00000, 2.00000");x.manual("c");x.manual("b");assert.equal(x.state().draft,"");assert.deepEqual(x.state().stored,[]);
}
for(const cancel of ["account","manual","hidden","newer"]){
 const x=makeContact(),old=x.open("c");let newer;
 if(cancel==="account")x.switchAccount();if(cancel==="manual")x.manual("d");if(cancel==="hidden")x.hide();if(cancel==="newer")newer=x.open("d");
 if(newer){x.waits[1]();await newer;}
 const before=x.state();x.waits[0]();await old;assert.deepEqual(x.state(),before,"Stale shortcut must not change conversation: "+cancel);
}
console.log("Contact shortcut and location draft isolation regressions passed");

 
// Block operations must not turn a failed read into an unblock or cross account epochs.
const blockStateCode=html.match(/let blocksLoadGeneration=0,blockActionPending=null,blockListKnown=false;[\s\S]*?(?=let messageLoadGeneration=0,)/)?.[0];
assert.ok(blockStateCode);
assert.ok(html.includes('messageCache=[];resetBlockState();publicProfiles=[];'));
const makeBlockState=new Function('let session={user:{id:"a"}},sessionIdentityGeneration=0,blockedIds=[],currentLanguage="en",handler,requests=[],renders=0;const button={disabled:false,addEventListener:(name,fn)=>handler=fn},select={value:"b"},status={textContent:""};const document={getElementById:id=>({blockContact:button,messageRecipient:select,blockStatus:status})[id]};const api=(path,options)=>new Promise((resolve,reject)=>requests.push({path,options,resolve,reject}));const renderPeople=()=>renders++,scheduleNearbySearch=()=>{},chatText=String;'+blockStateCode+';return {load:loadBlocks,click:()=>handler(),requests,reset(id){sessionIdentityGeneration++;session={user:{id}};status.textContent="";resetBlockState()},state:()=>({known:blockListKnown,blocked:[...blockedIds],disabled:button.disabled,status:status.textContent,renders})};');
{
 const h=makeBlockState(),l=h.load();h.requests[0].resolve([{blocked_id:"b"}]);assert.equal(await l,true);
 const fail=h.load();h.requests[1].reject(Error("offline"));assert.equal(await fail,false);assert.deepEqual(h.state().blocked,["b"]);
 const toggle=h.click();assert.equal(h.requests[2].options.method,"DELETE");h.requests[2].resolve();await toggle;assert.deepEqual(h.state().blocked,[]);assert.equal(h.state().status,"1");
}
{
 const h=makeBlockState(),first=h.click();assert.equal(h.requests[0].options,undefined);h.requests[0].resolve([]);await first;assert.equal(h.requests.length,1);
 const old=h.click();h.reset("c");h.reset("a");const load=h.load();h.requests[2].resolve([]);await load;const fresh=h.click();h.requests[1].resolve();await old;
 assert.equal(h.state().disabled,true);assert.deepEqual(h.state().blocked,[]);h.requests[3].resolve();await fresh;assert.deepEqual(h.state().blocked,["b"]);assert.equal(h.state().disabled,false);
}
{
 const h=makeBlockState(),old=h.load();h.reset("c");h.reset("a");h.requests[0].resolve([{blocked_id:"b"}]);assert.equal(await old,false);assert.deepEqual(h.state().blocked,[]);
 const l=h.load();h.requests[1].resolve([]);await l;const stale=h.load();const action=h.click();h.requests[3].resolve();await action;h.requests[2].resolve([]);assert.equal(await stale,false);assert.deepEqual(h.state().blocked,["b"]);
}
{
 const h=makeBlockState(),l=h.load();h.requests[0].resolve([]);await l;const action=h.click();h.requests[1].reject(Error("network"));await action;assert.equal(h.state().known,false);
 const verify=h.click();assert.equal(h.requests[2].options,undefined);h.requests[2].resolve([{blocked_id:"b"}]);await verify;assert.deepEqual(h.state().blocked,["b"]);assert.equal(h.requests.length,3);
}
console.log("Block state verification, failed reads and identity isolation passed");

 
// Polling begins before network reads and cannot survive closing or switching accounts.
const messageRefreshCode=html.match(/function stopMessageRefresh\(\)\{[\s\S]*?(?=let messageContactOpenGeneration=0;)/)?.[0];
assert.ok(messageRefreshCode);
assert.ok(html.includes('if(identityChanged||!user)stopMessageRefresh();'));
assert.ok(contactCode.includes('panel.classList.remove("hidden");startMessageRefresh();'));
const makeMessageRefresh=new Function('let messageRefreshTimer=null,session={user:{id:"a"}},sessionIdentityGeneration=0,messageContactOpenGeneration=0,messageLoadGeneration=0,hidden=true,scrolls=0,reads=0,loads=0,handler,seq=0;const ticks=[],clears=[],waits=[];const panel={classList:{contains:()=>hidden,toggle:()=>hidden=!hidden},scrollIntoView:()=>scrolls++};const document={hidden:false,getElementById:id=>id==="messagesPanel"?panel:{addEventListener:(name,fn)=>handler=fn}};const setInterval=fn=>{ticks.push(fn);return ++seq},clearInterval=id=>clears.push(id),refreshProfiles=()=>new Promise(r=>waits.push(r)),loadBlocks=async()=>{},loadConversationOverview=async()=>{reads++},loadMessages=async()=>{loads++};'+messageRefreshCode+';return {open:()=>handler(),ticks,clears,waits,reset(){sessionIdentityGeneration++;session={user:{id:"a"}};hidden=true;stopMessageRefresh()},hideDoc(v){document.hidden=v},state:()=>({timer:messageRefreshTimer,hidden,scrolls,reads,loads})};');
{
 const h=makeMessageRefresh(),p=h.open();assert.equal(h.state().timer,1);h.ticks[0]();assert.equal(h.state().loads,1);h.hideDoc(true);h.ticks[0]();assert.equal(h.state().loads,1);h.hideDoc(false);
 await h.open();assert.equal(h.state().timer,null);h.ticks[0]();assert.equal(h.state().loads,1);h.waits[0]();await p;assert.equal(h.state().scrolls,0);
}
{
 const h=makeMessageRefresh(),old=h.open();h.reset();const fresh=h.open();assert.equal(h.state().timer,2);h.ticks[0]();assert.equal(h.state().loads,0);h.waits[0]();await old;assert.equal(h.state().loads,0);h.waits[1]();await fresh;assert.equal(h.state().loads,1);assert.equal(h.state().scrolls,1);h.ticks[1]();assert.equal(h.state().loads,2);
}
console.log("Message refresh lifecycle and stale panel open checks passed");

 // GPS refresh must also start when opening a chat from a member profile.
{
 const h=makeContact();h.hide();const opening=h.open("c");
 assert.equal(h.state().viewerStarts,1);assert.equal(h.state().recoveries,1);assert.equal(h.state().planReads,1);
 h.waits[0]();await opening;const next=h.open("d");
 assert.equal(h.state().viewerStarts,2);assert.equal(h.state().recoveries,1);assert.equal(h.state().planReads,1);
 h.waits[1]();await next;
}
const viewerLifecycleCode=html.match(/let liveViewerTimer=null;function stopLiveViewer\(\)\{[\s\S]*?(?=document.getElementById\("messagesOpen"\).addEventListener)/)?.[0];
assert.ok(viewerLifecycleCode);
const makeViewerLifecycle=new Function('let session={user:{id:"a"}},hidden=false,clicks=0,clears=0,id=0;const ticks=[],cancelled=[],button={_liveViewing:true,disabled:false,click:()=>clicks++};const document={hidden:false,getElementById:()=>({classList:{contains:()=>hidden}}),querySelectorAll:()=>[button]};const setInterval=fn=>{ticks.push(fn);return ++id},clearInterval=x=>cancelled.push(x),clearLiveViewer=b=>{clears++;b._liveViewing=false};'+viewerLifecycleCode+';return {start:startLiveViewer,stop:stopLiveViewer,ticks,cancelled,button,hide(v){hidden=v},background(v){document.hidden=v},state:()=>({clicks,clears,timer:liveViewerTimer})};');
{
 const h=makeViewerLifecycle();h.start();h.start();assert.equal(h.ticks.length,1);h.ticks[0]();assert.equal(h.state().clicks,1);
 h.hide(true);h.ticks[0]();h.hide(false);h.background(true);h.ticks[0]();h.background(false);h.button.disabled=true;h.ticks[0]();h.button.disabled=false;assert.equal(h.state().clicks,1);
 h.stop();assert.deepEqual(h.cancelled,[1]);assert.equal(h.state().clears,1);h.start();h.button._liveViewing=true;h.ticks[0]();assert.equal(h.state().clicks,1);h.ticks[1]();assert.equal(h.state().clicks,2);h.stop();
}
console.log("GPS viewer shortcut, recovery and timer lifecycle regressions passed");

 // An old unread/overview response must not reappear after logout, account return, or newer read.
const badgeCode=html.match(/let unreadBadgeGeneration=0;async function refreshUnreadBadge\(\)\{[^\n]+/)?.[0];
const overviewCode=html.match(/let conversationOverviewGeneration=0;async function loadConversationOverview\(\)\{[^\n]+/)?.[0];
assert.ok(badgeCode&&overviewCode);
assert.ok(html.includes('if(identityChanged||!user){const badge=document.getElementById("messagesOpen");badge.textContent="Nachrichten";badge.setAttribute("aria-label","Nachrichten");}'));
const makeChatSummary=new Function('let session={user:{id:"a"}},sessionIdentityGeneration=0,messageCache=[],renders=0;const requests=[],button={textContent:"Nachrichten",setAttribute(k,v){this[k]=v}},summary={textContent:""};const document={hidden:false,getElementById:id=>id==="messagesOpen"?button:summary};const api=()=>new Promise((resolve,reject)=>requests.push({resolve,reject})),updateMessageSummary=()=>renders++,chatText=()=> "failed";'+badgeCode+overviewCode+';return {badge:refreshUnreadBadge,overview:loadConversationOverview,requests,switchTo(id){sessionIdentityGeneration++;session={user:{id}};button.textContent="Nachrichten";summary.textContent="";messageCache=[]},state:()=>({badge:button.textContent,aria:button["aria-label"],summary:summary.textContent,cache:messageCache,renders})};');
{
 const h=makeChatSummary(),old=h.badge(),fresh=h.badge();h.requests[1].resolve([]);await fresh;h.requests[0].resolve([{},{}]);await old;
 assert.equal(h.state().badge,"Nachrichten");assert.equal(h.state().aria,"Nachrichten");
 const p=h.badge();h.requests[2].resolve([{}]);await p;assert.equal(h.state().badge,"Nachrichten (1)");
 const invalid=h.badge();h.requests[3].resolve({length:999});await invalid;assert.equal(h.state().badge,"Nachrichten (1)");
}
for(const fail of [true,false]){
 const h=makeChatSummary(),badge=h.badge(),overview=h.overview();h.switchTo("b");h.switchTo("a");
 h.requests[0].resolve([{}]);if(fail)h.requests[1].reject(Error("old request"));else h.requests[1].resolve([{id:"old"}]);await Promise.all([badge,overview]);
 assert.equal(h.state().badge,"Nachrichten");assert.equal(h.state().summary,"");assert.deepEqual(h.state().cache,[]);assert.equal(h.state().renders,0);
 const fresh=h.overview();h.requests[2].resolve([{id:"new"}]);await fresh;assert.deepEqual(h.state().cache,[{id:"new"}]);assert.equal(h.state().renders,1);
}
console.log("Unread and conversation overview account epoch checks passed");
