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
console.log('Live GPS viewer asynchronous regression checks passed');

const revokeCode=html.match(/async function revokeOwnedLiveShare\(id,user\)\{[\s\S]*?(?=liveStop\.onclick=endLiveShare;)/)?.[0];
assert.ok(revokeCode,'GPS sender revoke helpers missing');
const makeSender=new Function('api','initialSession',revokeCode+`;let session=initialSession,liveShare={id:'share',user:'owner'},liveStopPending=null,liveStop={disabled:false},liveStart={disabled:false},liveStatus={textContent:''},watchStops=0;function stopLiveWatch(){watchStops++;}function liveStopText(i){return String(i);}return {endLiveShare,revokeOwnedLiveShare,setSession(v){session=v;},state(){return {liveShare,watchStops,status:liveStatus.textContent,startDisabled:liveStart.disabled,stopDisabled:liveStop.disabled};}};`);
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

assert.ok(html.includes('messageLoadGeneration++;const nextRecipient'),'Preserve main conversation invalidation');
assert.ok(html.includes('document.title=titles[currentLanguage]||titles.en;'),'Preserve localized document title');
assert.ok(html.includes('Object.hasOwn(translations,key)'),'Preserve safe translation lookup');
console.log('Main branch integration checks passed');
