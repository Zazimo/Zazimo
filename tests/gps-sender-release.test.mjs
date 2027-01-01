import {readFileSync} from 'node:fs';

async function runGpsSenderTests(html){
 const start=html.indexOf("let liveShare=null,liveWatch=null"),end=html.indexOf("function attachLiveLocationViewer(",start);
 if(start<0||end<=start)throw Error("GPS sender module missing");
 const source=html.slice(start,end);
 let checks=0;
 const check=(ok,message)=>{checks++;if(!ok)throw Error(message);};

 // Precision consent must be understandable in every supported GPS language.
 // Compare to the independently maintained start/stop language catalog.
 {
  const catalogs=new Function(source.slice(source.indexOf("const livePrecisionMessages="),source.indexOf("function livePrecisionText"))+
   "\nreturn livePrecisionMessages;")();
  const marker="const liveStopMessages=";
  const stopCatalog=new Function(source.slice(source.indexOf(marker),source.indexOf(";function liveStopText"))+
   "\nreturn liveStopMessages;")();
  const langs=Object.keys(stopCatalog).sort();
  check(langs.length===19&&Object.keys(catalogs).sort().join(",")===langs.join(","),"GPS precision consent must cover all supported languages");
  for(const lang of langs){
   const messages=catalogs[lang];
   check(Array.isArray(messages)&&messages.length===5&&messages.every(x=>typeof x==="string"&&x.trim().length>0),"Complete GPS precision copy: "+lang);
   check(messages[2]!==messages[3],"Precise and approximate consent must differ: "+lang);
   if(lang!=="en")check(messages.every((x,i)=>x!==catalogs.en[i]),"No English precision fallback in "+lang);
  }
 }
 const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
 const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
 const uuid="12345678-1234-1234-1234-123456789abc",peer="abcdefab-1234-1234-1234-123456789abc";
 function choosePrecise(h){const choice=h.document.getElementById("liveLocationPrecise");choice.checked=true;choice.dispatchEvent({type:"change"});}
 function harness(language="en"){
  const nodes=new Map(),timers=new Map(),calls=[],handlers={},responses=new Map();
  let nextTimer=0,watch=null,cleared=0,now=100000,monotonic=0;const fixes=[];
  function element(){const listeners=new Map();return {disabled:false,textContent:"",value:"",children:[],options:[],classList:{contains:()=>false},replaceChildren(){this.children=[];this.textContent="";},append(...a){for(const node of a)node.remove=()=>{this.children=this.children.filter(child=>child!==node);};this.children.push(...a);},addEventListener(name,fn){listeners.set(name,fn);},dispatchEvent(event){listeners.get(event.type)?.(event);},querySelector(){return this.children.find(x=>x.className==="card")||null;},remove(){}};}
  const document={hidden:false,querySelectorAll:()=>[],getElementById(id){if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);},createElement:element,addEventListener(name,fn){handlers[name]=fn;}};
  document.getElementById("messageRecipient").value=peer;
  document.getElementById("liveLocationDuration").value="15";
  document.getElementById("liveLocationDuration").options=[15,60,240,480,720,1440].map(n=>({value:String(n),disabled:false}));
  const navigator={onLine:true,geolocation:{watchPosition(success,error,options){watch={success,error,options};return 0;},clearWatch(){watch=null;cleared++;},getCurrentPosition(success,error,options){fixes.push({success,error,options});}}};
  const window={addEventListener(name,fn){handlers[name]=fn;}};
  const Controller=globalThis.AbortController||class {signal={aborted:false};abort(){this.signal.aborted=true;}};
  const env={document,window,navigator,language,confirm:()=>true,AbortController:Controller,now:()=>now,performance:{now:()=>monotonic},
   setTimeout(fn,ms){const id=++nextTimer;timers.set(id,{fn,ms});return id;},clearTimeout(id){timers.delete(id);},
   api:async(path,options,canSend)=>{const key=path.includes("premium_entitlements")?"premium":path.includes("my_active_live_locations")?"recover":path.split("/").pop();
    const item={key,path,options,canSend};calls.push(item);const answer=responses.get(key);if(!answer)throw Error("Unexpected request "+path);return await answer(item);},
   loadMessages:async()=>{},refreshDailyQuotas:async()=>{},quotaRejection:e=>e?.message==="Free: daily new contact limit reached"?"contact quota reached":"",livePlanText:i=>"plan:"+i};
  const api=new Function("env", "const {document,window,navigator,confirm,AbortController,setTimeout,clearTimeout,api,loadMessages,refreshDailyQuotas,quotaRejection,livePlanText,performance}=env;const Date=class extends globalThis.Date{static now(){return env.now();}};let session={user:{id:'alice'}},logoutInProgress=false,blockedIds=[],pendingLocationBlock=null,publicProfiles=[],currentLanguage=env.language;\n"+source+"\nreturn {start:()=>liveStart.onclick(),stop:endLiveShare,recover:recoverLiveShares,refreshPlan:refreshLiveDurationOptions,fetchRecovery:fetchAllLiveRecovery,reset(user){resetLiveSession();session=user?{user:{id:user}}:null;},state:()=>({share:liveShare,watch:liveWatch,start:liveStartPending,stop:liveStopPending,epoch:liveSessionEpoch,recovered:recoveredLiveStops.size,status:liveStatus.textContent,startDisabled:liveStart.disabled,stopDisabled:liveStop.disabled}),requestRecoveredLiveStop,retryRecoveredLiveStops,block(id){blockedIds=[id];observeLiveBlock(id);},unblock(){blockedIds=[];},setBlocked(id){blockedIds=[id];},setLogout(){logoutInProgress=true;}};")(env);
  responses.set("start_live_location",async()=>uuid);
  responses.set("direct_messages",async()=>null);
  responses.set("stop_live_location",async()=>true);
  responses.set("update_live_location_v2",async()=>true);
  responses.set("recover",async()=>[]);
  responses.set("read_live_location_v2?select=precision_mode,precision_revision",async()=>{
   const share=api.state().share;
   return share?[{precision_mode:share.precision,precision_revision:share.revision}]:[];
  });
  responses.set("premium",async()=>[]);
  return {api,calls,responses,document,navigator,handlers,watch:()=>watch,cleared:()=>cleared,timers,fixes,fire(ms){const entry=[...timers.entries()].find(([,v])=>v.ms===ms);if(!entry)throw Error('Missing timer '+ms);timers.delete(entry[0]);entry[1].fn();},advance(ms){now+=ms;},elapse(ms){monotonic+=ms;},timeout(){const timer=[...timers.values()].find(x=>x.ms===15000);if(!timer)throw Error("No 15s request timer");timer.fn();},pos:()=>({timestamp:now,coords:{latitude:48,longitude:11,accuracy:4}})};
 }
 function mockPermission(h,state){
  const listeners=new Set();
  const permission={state,addEventListener:(type,fn)=>listeners.add(fn),removeEventListener:(type,fn)=>listeners.delete(fn)};
  h.navigator.permissions={query:async descriptor=>{
   check(descriptor.name==="geolocation","Only the location permission may be checked");
   return permission;
  }};
  return {permission,listeners,change(next){permission.state=next;for(const listener of listeners)listener();}};
 }

 // On foreground/reconnect, no position may leave the device while the
 // server is checking the resumed grant. A transient failure keeps it paused.
 for(const precise of [false,true])for(const transition of ["foreground","reconnect"]){
  const h=harness(),read=deferred();
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();
  h.responses.set("recover",()=>read.promise);
  if(transition==="foreground"){h.document.hidden=true;h.handlers.visibilitychange();h.document.hidden=false;h.handlers.visibilitychange();}
  else{h.navigator.onLine=false;h.handlers.offline();h.navigator.onLine=true;h.handlers.online();}
  await flush();h.advance(1000);
  await h.watch().success(h.pos());await flush();
  check(!h.calls.some(c=>c.key==="update_live_location_v2"),"No GPS dispatch during resumed authorization: "+transition+" precise="+precise);
  h.advance(30000);h.fire(30000);
  check(!h.fixes.length,"No heartbeat acquisition while recovery is pending");
  read.reject(Object.assign(Error("Temporary failure"),{status:503}));await flush();
  check(!!h.watch()&&h.api.state().share.awaitingRecovery,"Temporary recovery failure pauses without revoking");
  await h.watch().success(h.pos());await flush();
  check(!h.calls.some(c=>c.key==="update_live_location_v2"),"Failed recovery cannot authorize a fresh fix");
  const stale=h.pos();h.advance(1000);
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:new Date(h.api.state().share.expires).toISOString()}]);
  await h.api.recover();await h.watch().success(stale);await flush();
  check(!h.calls.some(c=>c.key==="update_live_location_v2"),"Pre-authorization sample is retired");
  await h.watch().success(h.pos());await flush();
  check(h.calls.filter(c=>c.key==="update_live_location_v2").length===1,"Fresh fix can transmit after verified recovery");
  await h.api.stop();
 }
 // An active-list response omits precision consent. Another signed-in
 // device can change it while this sender is suspended. Check the exact
 // server mode/revision without requesting coordinates before any new fix.
 for(const precise of [false,true])for(const trigger of ["reconnect","manual","panel"])for(const result of ["match","changed-mode","changed-revision","denied","malformed","extra-fields","transport","stopped"]){
  const h=harness(),gate=deferred(),key="read_live_location_v2?select=precision_mode,precision_revision";
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();const old=h.watch(),share=h.api.state().share;
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:new Date(share.expires).toISOString()}]);
  h.responses.set(key,()=>gate.promise);
  if(trigger==="manual")void h.document.getElementById("liveLocationRecover").onclick();
  else if(trigger==="panel")void h.api.recover();
  else h.handlers.online();
  await flush();
  const checkCall=h.calls.find(c=>c.key===key);
  check(checkCall&&JSON.parse(checkCall.options.body).share===uuid,"Resume requires versioned consent-only read");
  await old.success(h.pos());await flush();
  check(h.api.state().share.awaitingRecovery&&!h.calls.some(c=>c.key==="update_live_location_v2"),"No GPS while consent check is pending");
  const mode=share.precision,revision=share.revision;
  if(result==="stopped")await h.api.stop();
  if(result==="transport")gate.reject(Object.assign(Error("Temporary failure"),{status:503}));
  else gate.resolve(result==="denied"?[]:result==="malformed"?[{precision_mode:mode,precision_revision:String(revision)}]:result==="extra-fields"?[{precision_mode:mode,precision_revision:revision,latitude:48}]:[{precision_mode:result==="changed-mode"?(precise?"approximate":"precise"):mode,precision_revision:result.startsWith("changed")?revision+1:revision}]);
  await flush();
  if(result==="match"){
   check(h.watch()!==old&&!h.api.state().share.awaitingRecovery,"Matching consent permits a fresh watch");
   await old.success(h.pos());await flush();
   check(!h.calls.some(c=>c.key==="update_live_location_v2"),"Old watch cannot transmit after consent confirmation");
   await h.watch().success(h.pos());await flush();
   check(h.calls.filter(c=>c.key==="update_live_location_v2").length===1,"Fresh watch transmits only after matching consent");
  }else if(["transport","malformed","extra-fields"].includes(result)){
   check(h.api.state().share.awaitingRecovery&&h.watch()===old,"Unconfirmed consent keeps sender paused");
   await old.success(h.pos());await flush();
   check(!h.calls.some(c=>c.key==="update_live_location_v2"),"Malformed or failed consent cannot authorize transport");
  }else{
   check(!h.api.state().share&&!h.watch()&&h.calls.filter(c=>c.key==="stop_live_location").length===1,"Changed, denied or stopped consent cannot revive the local grant");
   await old.success(h.pos());await flush();
   check(!h.calls.some(c=>c.key==="update_live_location_v2"),"Obsolete watch cannot transmit after consent changed");
  }
  await h.api.stop();
 }
 // Consent-only responses can complete after another Messages-panel entry.
 // They must neither resume the previous watch nor revoke a newer authorization.
 for(const precise of [false,true])for(const order of ["old-first","new-first"])for(const staleResult of ["match","changed","denied","http-denied"]){
  const h=harness(),oldGate=deferred(),newGate=deferred(),key="read_live_location_v2?select=precision_mode,precision_revision";
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();const oldWatch=h.watch(),share=h.api.state().share;
  const matching=[{precision_mode:share.precision,precision_revision:share.revision}];
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:new Date(share.expires).toISOString()}]);
  h.responses.set(key,()=>oldGate.promise);
  const oldRecovery=h.api.recover();await flush();
  const oldCall=h.calls.find(c=>c.key===key);
  check(oldCall&&oldCall.canSend(),"Old consent check reached transport");
  h.responses.set(key,()=>newGate.promise);
  const newRecovery=h.api.recover();await flush();
  check(h.calls.filter(c=>c.key===key).length===2&&!oldCall.canSend(),"New recovery invalidates older consent transport");
  const finishOld=async()=>{
   if(staleResult==="http-denied")oldGate.reject(Object.assign(Error("Obsolete denial"),{status:403}));
   else oldGate.resolve(staleResult==="denied"?[]:staleResult==="changed"?[{precision_mode:share.precision,precision_revision:share.revision+1}]:matching);
   await oldRecovery;await flush();
  };
  if(order==="old-first"){
   await finishOld();
   check(h.watch()===oldWatch&&share.awaitingRecovery,"Obsolete response cannot resume pending newer authorization");
   await oldWatch.success(h.pos());await flush();
   check(!h.calls.some(c=>c.key==="update_live_location_v2"||c.key==="stop_live_location"),"Obsolete response cannot authorize or revoke while newer check is pending");
  }
  newGate.resolve(matching);await newRecovery;await flush();
  const resumed=h.watch();
  check(resumed&&resumed!==oldWatch&&!share.awaitingRecovery,"Only latest matching response may rotate the watch");
  if(order==="new-first")await finishOld();
  check(h.watch()===resumed&&h.api.state().share===share&&!share.awaitingRecovery&&!h.calls.some(c=>c.key==="stop_live_location"),"Obsolete consent result cannot affect current watch");
  await oldWatch.success(h.pos());await flush();
  check(!h.calls.some(c=>c.key==="update_live_location_v2"),"Obsolete watch cannot send after overlapping recovery");
  await resumed.success(h.pos());await flush();
  check(h.calls.filter(c=>c.key==="update_live_location_v2").length===1,"Latest watch sends exactly one fresh fix");
  await h.api.stop();
 }
 // Retry a transient resumed authorization failure at the next heartbeat.
 // Never sample while waiting, including when a retry takes longer than one beat.
 for(const precise of [false,true]){
  const h=harness(),retry=deferred();
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();
  h.responses.set("recover",async()=>{throw Object.assign(Error("Temporary failure"),{status:503});});
  h.document.hidden=true;h.handlers.visibilitychange();h.document.hidden=false;h.handlers.visibilitychange();
  await flush();
  check(h.api.state().share.awaitingRecovery,"Failed recovery keeps consent paused");
  const count=()=>h.calls.filter(c=>c.key==="recover").length;
  const before=count();
  h.responses.set("recover",()=>retry.promise);
  h.advance(30000);h.fire(30000);await flush();
  check(count()===before+1,"Paused sender retries authorization automatically on heartbeat");
  check(!h.fixes.length,"Retry cannot acquire GPS");
  // Exercise an overlapping beat without advancing the simulated clocks past
  // the request deadline: the heartbeat must not supersede a pending read.
  h.fire(30000);await flush();
  check(count()===before+1&&!h.fixes.length,"Heartbeat does not duplicate pending recovery");
  await h.watch().success(h.pos());await flush();
  check(!h.calls.some(c=>c.key==="update_live_location_v2"),"No GPS transport during automatic recovery");
  const stale=h.pos();h.advance(1000);
  retry.resolve([{share_id:uuid,recipient_id:peer,expires_at:new Date(h.api.state().share.expires).toISOString()}]);await flush();
  check(!h.api.state().share.awaitingRecovery,"Automatic recovery reauthorizes only on complete response");
  await h.watch().success(stale);await flush();
  check(!h.calls.some(c=>c.key==="update_live_location_v2"),"Automatic retry retires prior GPS fix");
  await h.watch().success(h.pos());await flush();
  check(h.calls.filter(c=>c.key==="update_live_location_v2").length===1,"Automatic recovery permits only fresh fix");
  await h.api.stop();
 }
 // A queued watch callback from before authorization can have the same wall
 // timestamp as the new consent floor (coarse clock or clock correction).
 // Rotate the watch generation and reject old successes AND errors.
 for(const precise of [false,true])for(const transition of ["foreground","reconnect"]){
  const h=harness(),read=deferred();
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();const retired=h.watch();
  h.responses.set("recover",()=>read.promise);
  if(transition==="foreground"){h.document.hidden=true;h.handlers.visibilitychange();h.document.hidden=false;h.handlers.visibilitychange();}
  else{h.navigator.onLine=false;h.handlers.offline();h.navigator.onLine=true;h.handlers.online();}
  await flush();const sameTick=h.pos();
  read.resolve([{share_id:uuid,recipient_id:peer,expires_at:new Date(h.api.state().share.expires).toISOString()}]);await flush();
  check(!h.api.state().share.awaitingRecovery,"Server confirmed resumed authorization");
  await retired.success(sameTick);await flush();
  check(!h.calls.some(c=>c.key==="update_live_location_v2"),"Retired watch cannot transmit same-tick pre-recovery sample");
  retired.error({code:1});await flush();
  check(!!h.watch()&&h.watch()!==retired&&!h.calls.some(c=>c.key==="stop_live_location"),"Retired watch error cannot revoke the replacement generation");
  check(h.watch().options.enableHighAccuracy===precise,"Recovery retains the consented precision");
  await h.watch().success(h.pos());await flush();
  check(h.calls.filter(c=>c.key==="update_live_location_v2").length===1,"Only the replacement watch may transmit fresh fixes");
  await h.api.stop();
 }
 // An online event may arrive after navigator.onLine becomes true, without an
 // observed offline event. A queued heartbeat write must not become eligible
 // again when the recovered watch has the same network epoch and sample floor.
 for(const precise of [false,true])for(const outcome of ["acknowledged","temporary-error"]){
  const h=harness(),write=deferred();
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();const retired=h.watch();
  h.responses.set("update_live_location_v2",()=>write.promise);
  h.advance(30000);h.elapse(30000);h.fire(30000);
  check(h.fixes.length===1,"Heartbeat fix acquired before delayed online event");
  h.fixes[0].success(h.pos());await flush();
  const update=h.calls.find(c=>c.key==="update_live_location_v2");
  check(update&&update.canSend(),"Heartbeat write awaiting transport");
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:new Date(h.api.state().share.expires).toISOString()}]);
  h.handlers.online();await flush();
  check(h.watch()&&h.watch()!==retired&&!h.api.state().share.awaitingRecovery,"Online recovery rotates watch without an offline event");
  check(!update.canSend(),"Retired heartbeat cannot dispatch after same-tick recovered authorization");
  const recoveredStatus=h.api.state().status;
  if(outcome==="acknowledged")write.resolve(true);else write.reject(Object.assign(Error("Temporary failure"),{status:503}));
  await flush();
  check(h.api.state().status===recoveredStatus,"Retired heartbeat result must not overwrite recovered status: "+outcome);
  check(!!h.watch()&&!h.calls.some(c=>c.key==="stop_live_location"),"Retired heartbeat result cannot revoke the recovered grant");
  h.responses.set("update_live_location_v2",async()=>true);
  h.advance(10000);h.elapse(10000);await h.watch().success(h.pos());await flush();
  check(h.calls.filter(c=>c.key==="update_live_location_v2").length===2,"Current watch may transmit after retired write settles");
  await h.api.stop();
 }
 // A watch may report an ordinary location acquisition error while the
 // sender is offline, backgrounded or awaiting resumed server authorization.
 // Preserve the more important status; an actual permission denial still stops.
 for(const precise of [false,true])for(const context of ["hidden","offline","recovering"]){
  const h=harness(),read=deferred();
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();
  if(context==="hidden"){h.document.hidden=true;h.handlers.visibilitychange();}
  else if(context==="offline"){h.navigator.onLine=false;h.handlers.offline();}
  else{h.responses.set("recover",()=>read.promise);h.handlers.online();await flush();}
  const status=h.api.state().status;
  for(const code of [2,3]){
   h.watch().error({code});await flush();
   check(h.api.state().status===status,"Ordinary watch error must preserve paused sender status: "+context+" / "+code);
   check(!h.calls.some(c=>c.key==="stop_live_location"),"Temporary watch error must not revoke sharing: "+context);
  }
  h.watch().error({code:1});await flush();
  check(!h.watch()&&h.calls.filter(c=>c.key==="stop_live_location").length===1,"Permission denial still revokes while "+context);
  read.resolve([]);await flush();
 }
 // A conversation switch is not renewed consent and must not hide a pause.
 for(const precise of [false,true])for(const context of ["hidden","offline","recovering","active","expired-wall","expired-elapsed"]){
  const h=harness(),read=deferred();
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();
  if(context==="hidden"){h.document.hidden=true;h.handlers.visibilitychange();}
  else if(context==="offline"){h.navigator.onLine=false;h.handlers.offline();}
  else if(context==="recovering"){h.responses.set("recover",()=>read.promise);h.handlers.online();await flush();}
  else if(context==="expired-wall")h.advance(900000);
  else if(context==="expired-elapsed")h.elapse(900000);
  const status=h.api.state().status,select=h.document.getElementById("messageRecipient");
  select.value="other";select.dispatchEvent({type:"change"});await flush();
  if(context.startsWith("expired")){
   check(!h.watch()&&h.calls.filter(c=>c.key==="stop_live_location").length===1,"Switch must retire expired sender before reporting active: "+context);
  }else{
   check(h.api.state().share?.recipient===peer&&!!h.watch(),"Switch cannot retarget active grant: "+context);
   check(context==="active"?h.api.state().status==="Live location is still shared with the previously selected contact.":h.api.state().status===status,"Switch must preserve paused warning: "+context);
   await h.api.stop();
  }
  read.resolve([]);await flush();
 }
 // Consent warnings must be readable in the selected language. Changing
 // chat never changes the recipient, and backgrounding does not revoke a grant.
 {
  const expected={"en":["Live location is still shared with the previously selected contact.","App in background: GPS transmission may pause. Sharing remains active until expiry or revocation."],"sk":["Živú polohu naďalej zdieľaš s predtým vybraným kontaktom.","Aplikácia je na pozadí: prenos GPS sa môže pozastaviť. Zdieľanie zostáva aktívne až do vypršania alebo zrušenia."],"de":["Live-Standort läuft für den zuvor gewählten Kontakt.","App im Hintergrund: GPS-Übertragung kann pausieren. Die Freigabe bleibt bis zum Ablauf oder Widerruf aktiv."]};
  for(const [lang,copy] of Object.entries(expected)){
   const h=harness(lang);choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);await h.api.start();
   const select=h.document.getElementById("messageRecipient");select.value="other";select.dispatchEvent({type:"change"});await flush();
   check(h.api.state().status===copy[0]&&h.api.state().share.recipient===peer,"Recipient binding warning in "+lang);
   await h.watch().success(h.pos());await flush();
   check(h.api.state().status.includes(copy[0])&&h.calls.filter(c=>c.key==="update_live_location_v2").length===1,"Successful GPS update preserves recipient warning in "+lang);
   select.value=peer;select.dispatchEvent({type:"change"});
   check(!h.api.state().status.includes(copy[0])&&h.api.state().share.recipient===peer,"Returning to original chat clears recipient warning in "+lang);
   select.value="other";select.dispatchEvent({type:"change"});
   h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:new Date(h.api.state().share.expires).toISOString()}]);
   h.navigator.onLine=false;h.handlers.offline();h.navigator.onLine=true;h.handlers.online();await flush();
   check(!h.api.state().share.awaitingRecovery&&h.api.state().status.includes(copy[0]),"Successful reconnect preserves recipient warning in "+lang);
   select.value=peer;select.dispatchEvent({type:"change"});
   check(!h.api.state().status.includes(copy[0]),"Returning to recipient after reconnect clears warning in "+lang);
   select.value="other";select.dispatchEvent({type:"change"});
   await h.document.getElementById("liveLocationDowngrade").onclick();await flush();
   check(h.api.state().share.precision==="approximate"&&h.api.state().status.includes(copy[0]),"Successful downgrade preserves recipient warning in "+lang);
   h.document.hidden=true;h.handlers.visibilitychange();
   check(h.api.state().status===copy[1]&&!!h.watch()&&!h.calls.some(c=>c.key==="stop_live_location"),"Background sharing warning in "+lang);
   await h.api.stop();
  }
  const catalog=new Function(source.slice(source.indexOf("const liveContextMessages="),source.indexOf("function liveContextText"))+"\nreturn liveContextMessages;")();
  const marker="const liveStopMessages=";
  const langs=Object.keys(new Function(source.slice(source.indexOf(marker),source.indexOf(";function liveStopText"))+"\nreturn liveStopMessages;")()).sort();
  check(Object.keys(catalog).sort().join(",")===langs.join(","),"GPS context copy covers supported locales");
  for(const lang of langs){
   const h=harness(lang);await h.api.start();
   const select=h.document.getElementById("messageRecipient");select.value="other";select.dispatchEvent({type:"change"});
   check(catalog[lang].length===2&&catalog[lang].every(x=>typeof x==="string"&&x.trim().length>0)&&h.api.state().status===catalog[lang][0],"Selected locale recipient warning: "+lang);
   h.document.hidden=true;h.handlers.visibilitychange();
   check(h.api.state().status===catalog[lang][1],"Selected locale background warning: "+lang);
   if(lang!=="en")check(catalog[lang].every((x,i)=>x!==catalog.en[i]),"No unintended English context fallback: "+lang);
   await h.api.stop();
  }
  const h=harness("unknown");await h.api.start();h.document.hidden=true;h.handlers.visibilitychange();
  check(h.api.state().status===expected.en[1],"Unknown locale uses English background warning");await h.api.stop();
 }
 // The original recipient warning also survives recoverable GPS errors.
 for(const precise of [false,true])for(const context of ["acquisition","transport"])for(const switchFirst of [false,true]){
  const h=harness();
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();
  const select=h.document.getElementById("messageRecipient"),warning="Live location is still shared with the previously selected contact.";
  const switchChat=()=>{select.value="other";select.dispatchEvent({type:"change"});};
  if(switchFirst)switchChat();
  if(context==="acquisition"){h.watch().error({code:2});await flush();}
  else{h.responses.set("update_live_location_v2",async()=>{throw Object.assign(Error("Temporary failure"),{status:503});});await h.watch().success(h.pos());await flush();}
  if(!switchFirst)switchChat();
  const errorText=context==="acquisition"?"GPS temporarily unavailable. You can stop sharing at any time.":"GPS update failed. Retrying with the next position.";
  check(h.api.state().status.includes(errorText)&&h.api.state().status.includes(warning),"Recoverable error and recipient warning coexist: "+precise+" / "+context+" / "+switchFirst);
  select.value=peer;select.dispatchEvent({type:"change"});
  check(h.api.state().status===errorText&&h.api.state().share.recipient===peer,"Returning to recipient preserves recoverable error: "+context);
  check(!!h.watch()&&!h.calls.some(c=>c.key==="stop_live_location"),"Temporary error does not revoke or retarget GPS");
  await h.api.stop();
 }
 // A throttled expiry timer must not keep an expired watch collecting fixes.
 // Background/network events and current-watch callbacks observe both clocks.
 for(const precise of [false,true])for(const clock of ["wall","elapsed"])for(const event of ["hide","offline","fix","error","hidden-fix","offline-error"]){
  const h=harness();
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();
  if(event==="hidden-fix"){h.document.hidden=true;h.handlers.visibilitychange();}
  if(event==="offline-error"){h.navigator.onLine=false;h.handlers.offline();}
  if(clock==="wall")h.advance(900000);else h.elapse(900000);
  const watch=h.watch();
  if(event==="hide"){h.document.hidden=true;h.handlers.visibilitychange();}
  else if(event==="offline"){h.navigator.onLine=false;h.handlers.offline();}
  else if(event.endsWith("fix"))await watch.success(h.pos());
  else watch.error({code:2});
  // Local collection stops synchronously even if the server is unreachable.
  check(!h.watch(),"Expired watch must retire on "+event+" / "+clock+" / precise="+precise);
  await flush();
  check(!h.calls.some(c=>c.key==="update_live_location_v2"),"Expired watch cannot transmit after "+event);
  const before=h.calls.length;await watch.success(h.pos());watch.error({code:1});await flush();
  check(h.calls.length===before,"Retired callbacks must not restart or revoke again");
 }
 // A one-shot heartbeat callback can outlive consent while the expiry timer
 // is throttled. Even a timed-out fix or ordinary error must retire the watch.
 for(const precise of [false,true])for(const clock of ["wall","elapsed"])for(const outcome of ["success","unavailable","timeout"])for(const late of [false,true]){
  const h=harness();
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();
  h.advance(late?880000:890000);h.elapse(late?880000:890000);h.fire(30000);
  check(h.fixes.length===1,"One-shot heartbeat requested before expiry");
  const delta=late?20000:10000;
  if(clock==="wall")h.advance(delta);else h.elapse(delta);
  const fix=h.fixes[0];
  if(outcome==="success")fix.success(h.pos());else fix.error({code:outcome==="unavailable"?2:3});
  check(!h.watch(),"Expired heartbeat must retire watch: "+clock+" / "+outcome+" / late="+late+" / precise="+precise);
  await flush();
  check(h.calls.filter(c=>c.key==="stop_live_location").length===1&&!h.calls.some(c=>c.key==="update_live_location_v2"),"Expired heartbeat revokes without transmitting");
  const count=h.calls.length;fix.success(h.pos());fix.error({code:1});await flush();
  check(h.calls.length===count,"Retired heartbeat cannot revoke or transmit twice");
 }
 // A coordinate write may settle after the grant expires but before its
 // expiry timer runs. Ordinary rejection and a stale acknowledgement must
 // both retire the current watch, not merely display a transport warning.
 for(const precise of [false,true])for(const clock of ["wall","elapsed"])for(const outcome of ["success","error"])for(const late of [false,true]){
  const h=harness(),write=deferred();
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();
  h.advance(late?880000:890000);h.elapse(late?880000:890000);
  h.responses.set("update_live_location_v2",()=>write.promise);
  const watch=h.watch(),pending=watch.success(h.pos());await flush();
  check(h.calls.filter(c=>c.key==="update_live_location_v2").length===1,"Write dispatched before consent expiry");
  if(clock==="wall")h.advance(late?20000:10000);else h.elapse(late?20000:10000);
  if(outcome==="success")write.resolve(true);else write.reject(Error("Network unavailable"));
  await pending;await flush();
  check(!h.watch()&&h.calls.filter(c=>c.key==="stop_live_location").length===1,"Expired write completion retires current watch: "+clock+" / "+outcome+" / late="+late+" / precise="+precise);
  const count=h.calls.length;await watch.success(h.pos());watch.error({code:1});await flush();
  check(h.calls.length===count,"Retired write generation cannot send or revoke twice");
 }
 // Manual recovery itself must retire an already expired local watch, before
 // an unavailable or pending recovery read. Never stop an unexpired grant.
 for(const precise of [false,true])for(const clock of ["wall","elapsed"])for(const context of ["offline","hidden","online"])for(const expired of [false,true]){
  const h=harness(),read=deferred();
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();const watch=h.watch();
  if(context==="offline"){h.navigator.onLine=false;h.handlers.offline();}
  if(context==="hidden"){h.document.hidden=true;h.handlers.visibilitychange();}
  const delta=expired?900000:899999;
  if(clock==="wall")h.advance(delta);else h.elapse(delta);
  h.responses.set("recover",()=>read.promise);
  const pending=h.api.recover();await flush();
  if(expired){
   check(!h.watch()&&h.calls.filter(c=>c.key==="stop_live_location").length===1,"Manual recovery retires expired watch before reading: "+context+" / "+clock+" / "+precise);
   const count=h.calls.length;await watch.success(h.pos());watch.error({code:1});await flush();
   check(h.calls.length===count,"Expired manual recovery watch cannot send or stop twice");
  }else check(h.watch()===watch&&!h.calls.some(c=>c.key==="stop_live_location"),"Manual recovery does not stop unexpired watch: "+context+" / "+clock+" / "+precise);
  read.resolve(expired?[]:[{share_id:uuid,recipient_id:peer,expires_at:new Date(h.api.state().share.expires).toISOString()}]);await pending;
 }
 // A recovery read can fail after local consent expires but before its
 // expiry timer fires. A transient failure must not leave the watch sampling.
 for(const precise of [false,true])for(const clock of ["wall","elapsed"])for(const transition of ["foreground","reconnect","manual"]){
  const h=harness(),read=deferred();
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();const watch=h.watch();
  h.advance(890000);h.elapse(890000);
  h.responses.set("recover",()=>read.promise);
  if(transition==="foreground"){h.document.hidden=true;h.handlers.visibilitychange();h.document.hidden=false;h.handlers.visibilitychange();}
  else if(transition==="reconnect"){h.navigator.onLine=false;h.handlers.offline();h.navigator.onLine=true;h.handlers.online();}
  else void h.api.recover();
  await flush();
  check(h.calls.some(c=>c.key==="recover"),"Recovery dispatched before expiry");
  if(clock==="wall")h.advance(10000);else h.elapse(10000);
  read.reject(Object.assign(Error("Temporary failure"),{status:503}));await flush();
  check(!h.watch()&&h.calls.filter(c=>c.key==="stop_live_location").length===1,"Expired failed recovery must retire watch: "+clock+" / "+transition+" / "+precise);
  const count=h.calls.length;await watch.success(h.pos());watch.error({code:1});await flush();
  check(h.calls.length===count,"Retired recovery watch cannot send or revoke twice");
 }
 // An authorization denial from the current recovery read must stop local
 // sampling just like an authorization denial from the coordinate writer.
 for(const status of [401,403])for(const confirmed of [true,false]){
  const h=harness();await h.api.start();const late=h.watch().success;
  h.responses.set("recover",async()=>{throw Object.assign(Error("Denied"),{status});});
  if(!confirmed)h.responses.set("stop_live_location",async()=>{throw Error("Offline");});
  await h.api.recover();await flush();
  check(!h.watch()&&h.calls.filter(c=>c.key==="stop_live_location").length===1,"Current recovery denial stops sampling: "+status);
  check(![...h.timers.values()].some(t=>t.ms===30000),"Recovery denial retires heartbeat");
  await late(h.pos());await flush();
  check(!h.calls.some(c=>c.key==="update_live_location_v2"),"Queued fixes cannot transmit after recovery denial");
  check(confirmed?!h.api.state().share:h.api.state().share?.stopRequested&&!h.api.state().stopDisabled,"Failed revocation remains explicitly retryable");
  if(!confirmed){h.responses.set("stop_live_location",async()=>true);await h.api.stop();check(!h.api.state().share,"Explicit retry confirms stop");}
 }
 for(const status of [429,503]){
  const h=harness();await h.api.start();
  h.responses.set("recover",async()=>{throw Object.assign(Error("Temporary failure"),{status});});
  await h.api.recover();
  check(!!h.watch()&&!h.calls.some(c=>c.key==="stop_live_location"),"Temporary recovery errors do not revoke consent");
 }
 for(const reason of ["superseded","account","offline"]){
  const h=harness(),late=deferred();await h.api.start();
  h.responses.set("recover",()=>late.promise);const pending=h.api.recover();await flush();
  if(reason==="superseded"){
   h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:new Date(100000+900000).toISOString()}]);await h.api.recover();
  }else if(reason==="account"){h.api.reset("charlie");h.api.reset("alice");await h.api.start();}
  else{h.navigator.onLine=false;h.handlers.offline();}
  late.reject(Object.assign(Error("Old denial"),{status:401}));await pending;await flush();
  check(!!h.watch()&&!h.calls.some(c=>c.key==="stop_live_location"),"Stale recovery denial cannot stop a newer context: "+reason);
 }
 // Resuming a suspended page can precede delayed timers and recovery requests.
 for(const precise of [false,true])for(const transition of ["foreground","reconnect"])for(const clock of ["wall","elapsed"]){
  const h=harness(),stop=deferred();
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();
  const late=h.watch().success;
  h.responses.set("stop_live_location",()=>stop.promise);
  if(transition==="foreground"){h.document.hidden=true;h.handlers.visibilitychange();}
  else{h.navigator.onLine=false;h.handlers.offline();}
  if(clock==="wall")h.advance(900000);else h.elapse(900000);
  if(transition==="foreground"){h.document.hidden=false;h.handlers.visibilitychange();}
  else{h.navigator.onLine=true;h.handlers.online();}
  const mode=transition+" "+clock+" precise="+precise;
  check(!h.watch()&&h.api.state().share?.stopRequested,"Resume must retire expired GPS synchronously: "+mode);
  check(![...h.timers.values()].some(t=>t.ms===30000),"Expired watch has no heartbeat: "+mode);
  await late(h.pos());await flush();
  check(!h.calls.some(c=>c.key==="update_live_location_v2"||c.key==="recover"),"Expiry precedes recovery and discards queued samples: "+mode);
  stop.resolve(true);await flush();
  check(!h.api.state().share&&h.calls.filter(c=>c.key==="stop_live_location").length===1,"Expired sender stops exactly once: "+mode);
  check(h.calls.some(c=>c.key==="recover"),"Resume still checks other active grants: "+mode);
 }
 {
  const h=harness();await h.api.start();
  h.document.hidden=true;h.handlers.visibilitychange();
  h.navigator.onLine=false;h.handlers.offline();
  h.responses.set("stop_live_location",async()=>{throw Error("Offline");});
  h.elapse(900000);
  h.document.hidden=false;h.handlers.visibilitychange();
  check(!h.watch()&&h.api.state().share?.stopRequested,"An expired watch stops even on offline resume");
  await flush();
  check(!h.calls.some(c=>c.key==="recover")&&h.api.state().status.includes("not confirmed"),"Offline expiry leaves the stop warning until confirmation");
  h.responses.set("stop_live_location",async()=>true);
  h.navigator.onLine=true;h.handlers.online();await flush();
  check(!h.api.state().share&&h.calls.filter(c=>c.key==="stop_live_location").length===2,"Expired offline grant is revoked on reconnect");
 }
 {
  const h=harness(),stop=deferred();await h.api.start();
  h.responses.set("stop_live_location",()=>stop.promise);
  const pending=h.api.stop();
  h.navigator.onLine=false;h.handlers.offline();
  check(h.api.state().status==="Stopping sharing…","Network loss cannot hide an in-flight stop");
  stop.reject(Error("Offline"));await pending;
  const warning=h.api.state().status;
  check(warning.includes("not confirmed"),"An unconfirmed stop must remain retryable");
  h.document.hidden=true;h.handlers.visibilitychange();
  check(h.api.state().status===warning,"Backgrounding cannot imply an unconfirmed stop is active");
  h.document.hidden=false;h.handlers.visibilitychange();await flush();
  check(h.api.state().status===warning&&!h.api.state().stopDisabled,"Offline resume preserves the stop warning and retry");
  const select=h.document.getElementById("messageRecipient");select.value="other";select.dispatchEvent({type:"change"});
  check(h.api.state().status===warning,"Switching contacts cannot replace an unconfirmed stop warning");
  h.responses.set("stop_live_location",async()=>true);
  h.navigator.onLine=true;h.handlers.online();await flush();
  check(!h.watch()&&!h.api.state().share&&h.calls.filter(c=>c.key==="stop_live_location").length===2,"Reconnect retries the single unconfirmed stop");
 }
 // Wall time may stop advancing or move backwards while the browser is suspended.
 // The local consent budget must still expire even if the expiry timer is delayed.
 {
  const h=harness();await h.api.start();h.advance(1000);h.elapse(899999);
  await h.watch().success(h.pos());await flush();
  check(h.calls.filter(c=>c.key==="update_live_location_v2").length===1,"Fix before monotonic consent expiry is allowed");
  h.elapse(1);await h.watch().success(h.pos());await flush();
  check(!h.watch()&&h.calls.filter(c=>c.key==="stop_live_location").length===1&&h.calls.filter(c=>c.key==="update_live_location_v2").length===1,"Delayed expiry timer cannot allow a fix at consent deadline");
 }
 {
  const h=harness();await h.api.start();h.advance(30000);h.elapse(900000);
  h.fire(30000);await flush();
  check(!h.watch()&&!h.fixes.length&&h.calls.filter(c=>c.key==="stop_live_location").length===1,"Heartbeat cannot acquire location after monotonic consent expiry");
 }
 for(const precise of [false,true]){
  const h=harness(),p=mockPermission(h,"denied");
  if(precise)choosePrecise(h);
  await h.api.start();
  check(!h.calls.length&&!h.watch()&&!h.fixes.length,"Denied access creates no grant, message or GPS read");
  check(!h.api.state().startDisabled&&h.api.state().stopDisabled&&!h.api.state().share,"No phantom active share after denial");
  check(h.api.state().status.includes("Allow location access")&&!h.document.getElementById("liveLocationPrecise").checked,"Explain denial and clear precise opt-in");
  p.change("granted");await flush();
  check(!h.calls.length&&!p.listeners.size&&!h.timers.size,"Permission changes alone cannot restart a denied share");
  await h.api.start();
  check(h.api.state().share?.precision==="approximate"&&!!h.watch(),"A new explicit retry defaults to approximate");
  await h.api.stop();
  check(!p.listeners.size,"Manual stop releases permission listener");
 }
 for(const reason of ["cancel","switch","hidden","block","reset","timeout","offline"]){
  const h=harness(),probe=deferred();
  h.navigator.permissions={query:()=>probe.promise};
  const pending=h.api.start();await flush();
  check(!h.calls.length&&!h.watch()&&!h.fixes.length&&!h.api.state().stopDisabled,"Permission check precedes all dispatch: "+reason);
  if(reason==="cancel")await h.api.stop();
  if(reason==="switch"){const select=h.document.getElementById("messageRecipient");select.value="other";select.dispatchEvent({type:"change"});}
  if(reason==="hidden"){h.document.hidden=true;h.handlers.visibilitychange();}
  if(reason==="block"){h.api.block(peer);h.api.unblock();}
  if(reason==="reset")h.api.reset("charlie");
  if(reason==="timeout")h.fire(3000);
  if(reason==="offline"){h.navigator.onLine=false;h.handlers.offline();}
  if(["block","offline"].includes(reason))probe.resolve({state:"granted"});
  await flush();
  check(!h.api.state().start&&!h.api.state().startDisabled&&h.api.state().stopDisabled,"Preflight settles without a server grant: "+reason);
  probe.resolve({state:"granted"});await pending;await flush();
  check(!h.calls.length&&!h.watch()&&!h.timers.size&&!h.fixes.length,"Late permission cannot start sharing: "+reason);
 }
 for(const clock of ['elapsed','wall'])for(const [ms,reject] of [[2999,false],[3000,false],[3001,false],[3000,true]]){
  const h=harness(),probe=deferred();
  h.navigator.permissions={query:()=>probe.promise};
  const pending=h.api.start();await flush();
  if(clock==='wall')h.advance(ms);else h.elapse(ms); // Deliberately do not deliver the scheduled timeout callback.
  if(reject)probe.reject(new TypeError("Unsupported"));else probe.resolve({state:"granted"});
  await pending;await flush();
  if(ms<3000){
   check(!!h.watch()&&h.calls.some(c=>c.key==="start_live_location"),"Timely permission can authorize explicit sharing");
   await h.api.stop();
  }else{
   check(!h.calls.length&&!h.watch()&&!h.fixes.length,"Late permission resolution/rejection cannot dispatch a grant: "+ms+"/"+reject);
   check(!h.api.state().start&&!h.api.state().startDisabled&&h.api.state().stopDisabled&&!h.timers.size,"Late preflight retires state and timers");
  }
 }
 for(const mode of ["prompt","granted","unsupported","security"]){
  const h=harness(),invite=deferred(),p=mockPermission(h,mode);
  if(mode==="unsupported")h.navigator.permissions.query=async()=>{throw new TypeError("Unsupported");};
  if(mode==="security")h.navigator.permissions.query=async()=>{const e=Error("Forbidden");e.name="SecurityError";throw e;};
  h.responses.set("direct_messages",()=>invite.promise);
  const start=h.api.start();await flush();
  if(mode==="security"){await start;check(!h.calls.length&&!h.watch(),"A permissions policy error prevents dispatch");continue;}
  check(h.calls.some(c=>c.key==="direct_messages")&&!h.watch()&&!h.fixes.length,"Wait for invitation before requesting coordinates: "+mode);
  invite.resolve(null);await start;
  check(!!h.watch(),"Supported start after invitation: "+mode);
  if(mode==="unsupported"){h.watch().error({code:1});await flush();}
  else{
   const old=h.watch();
   p.change("granted");p.change(mode==="prompt"?"denied":"prompt");
   check(!h.watch()&&!p.listeners.size,"Revocation immediately ends acquisition and detaches the listener");
   await old.success(h.pos());await flush();
  }
  check(!h.api.state().share&&h.calls.filter(c=>c.key==="stop_live_location").length===1&&!h.calls.some(c=>c.key==="update_live_location_v2"),"Revocation stops server grant once without late writes: "+mode);
 }
 {
  const h=harness(),p=mockPermission(h,"granted"),grant=deferred();
  h.responses.set("start_live_location",()=>grant.promise);
  const start=h.api.start();await flush();
  p.change("denied");
  check(!h.calls[0].canSend(),"Permission loss invalidates grant dispatch during token renewal");
  grant.resolve(uuid);await start;
  check(!h.watch()&&!h.calls.some(c=>c.key==="direct_messages")&&h.calls.some(c=>c.key==="stop_live_location"),"A grant arriving after denial is revoked before invitation");
 }
 for(const mode of ["granted","prompt"]){
  const h=harness(),p=mockPermission(h,mode),grant=deferred();
  choosePrecise(h);
  h.responses.set("start_live_location",()=>grant.promise);
  const start=h.api.start();await flush();
  check(p.listeners.size===1&&h.calls[0].canSend(),"Permission observer attached before grant response: "+mode);
  if(mode==="prompt")p.change("granted");
  p.change("prompt");p.change("granted");
  check(!h.calls[0].canSend(),"Observed revocation stays latched after regrant: "+mode);
  grant.resolve(uuid);await start;await flush();
  check(!h.watch()&&!h.fixes.length&&!h.api.state().share&&!p.listeners.size,"Late grant after revoke/regrant retires observer and share: "+mode);
  check(h.calls.filter(c=>c.key==="stop_live_location").length===1&&!h.calls.some(c=>["set_live_location_precision","direct_messages","update_live_location_v2"].includes(c.key)),"No consent, invitation or fix after permission revocation: "+mode);
  await h.api.start();
  check(h.api.state().share?.precision==="approximate"&&!!h.watch(),"Only a fresh explicit start may share after regrant");
  await h.api.stop();
 }
 for(const reason of ["cancel","reset","failure"]){
  const h=harness(),p=mockPermission(h,"granted"),grant=deferred();
  h.responses.set("start_live_location",()=>grant.promise);
  const start=h.api.start();await flush();
  check(p.listeners.size===1,"Pending grant has one permission observer");
  if(reason==="cancel")await h.api.stop();
  if(reason==="reset")h.api.reset("charlie");
  if(reason==="failure")grant.reject(Error("Network failure"));
  else{
   check(!p.listeners.size,"Cancellation/account change immediately detaches pending observer");
   p.change("denied");p.change("granted");grant.resolve(uuid);
  }
  await start;await flush();
  check(!p.listeners.size&&!h.watch()&&!h.fixes.length&&!h.calls.some(c=>c.key==="direct_messages"),"Pending permission observer cleanup: "+reason);
 }
 {
  const h=harness(),p=mockPermission(h,"granted"),invite=deferred();
  h.responses.set("direct_messages",()=>invite.promise);
  const start=h.api.start();await flush();
  const request=h.calls.find(c=>c.key==="direct_messages");
  check(request.canSend()&&!h.watch(),"A permitted invitation is pending before sampling");
  p.change("denied");
  check(!request.canSend()&&!p.listeners.size,"Revocation invalidates deferred invitation dispatch");
  invite.resolve(null);await start;await flush();
  check(!h.watch()&&!h.api.state().share&&h.calls.filter(c=>c.key==="stop_live_location").length===1,"A late invitation cannot reactivate revoked permission");
 }
 {
  const h=harness(),p=mockPermission(h,"granted");
  await h.api.start();const previous=h.watch();
  h.responses.set("stop_live_location",async()=>{throw Error("Offline");});
  p.change("denied");await flush();
  check(!h.watch()&&!h.api.state().stopDisabled&&h.api.state().startDisabled,"Failed revocation leaves only stop retry available");
  p.change("granted");await previous.success(h.pos());await flush();
  check(!h.watch()&&!h.calls.some(c=>c.key==="update_live_location_v2"),"Regranting browser permission cannot restart the old watch");
  h.responses.set("stop_live_location",async()=>true);await h.api.stop();
  check(!h.api.state().share&&!h.api.state().startDisabled,"Retried stop allows fresh consent");
 }
 {
  const h=harness(),p=mockPermission(h,"granted");
  await h.api.start();h.api.reset("charlie");p.change("denied");await flush();
  check(!h.watch()&&!p.listeners.size&&!h.calls.some(c=>c.key==="stop_live_location"),"Account changes detach old permission observers");
 }
 {
  const h=harness();await h.api.refreshPlan();
  check(h.document.getElementById("liveLocationDuration").options.filter(x=>!x.disabled).map(x=>x.value).join(",")==="15","Free plan only 15");
  h.responses.set("premium",async()=>[{valid_until:"2099-01-01T00:00:00Z"}]);await h.api.refreshPlan();
  check(h.document.getElementById("liveLocationDuration").options.every(x=>!x.disabled),"Premium all six durations");
  check(h.document.getElementById("liveLocationDuration").value==="15","Premium entitlement must not silently increase the default consent duration");
  h.document.getElementById("liveLocationDuration").value="30";await h.api.start();check(!h.calls.some(x=>x.key==="start_live_location"),"Invalid duration must not reach RPC");
 }
 {
  // A stalled entitlement fetch must fail closed even when token renewal
  // has not yet dispatched the GET. A late Premium response cannot reopen durations.
  // Wall time can advance independently on suspended mobile platforms.
  for(const clock of ["elapsed","wall"]){
  const h=harness(),d=deferred();h.responses.set("premium",()=>d.promise);
  const pending=h.api.refreshPlan();await flush();
  const old=h.calls.find(x=>x.key==="premium");
  if(clock==="wall")h.advance(15000);else h.elapse(15000);
  check(!old.canSend(),"Entitlement deadline prevents late dispatch even before timer delivery: "+clock);
  d.resolve([{valid_until:"2099-01-01T00:00:00Z"}]);await pending;
  check(h.api.state().status==="plan:2","Late entitlement response is reported as unavailable");
  check(h.document.getElementById("liveLocationDuration").options.filter(x=>!x.disabled).map(x=>x.value).join(",")==="15","Late Premium response never unlocks longer consent");
  check(old.options.signal.aborted&&!h.timers.size,"Completed deadline cleans up request and timer");
  }
 }
 {
  const h=harness(),d=deferred();h.responses.set("premium",()=>d.promise);
  const pending=h.api.refreshPlan();await flush();
  const old=h.calls.find(x=>x.key==="premium");
  h.fire(15000);await pending;
  check(old.options.signal.aborted&&!old.canSend(),"Entitlement timeout aborts the GET");
  check(h.api.state().status==="plan:2","A stalled entitlement fetch returns to unavailable status");
  h.responses.set("premium",async()=>[{valid_until:"2099-01-01T00:00:00Z"}]);await h.api.refreshPlan();
  d.resolve([]);await flush();
  check(h.document.getElementById("liveLocationDuration").options.every(x=>!x.disabled),"A confirmed retry supersedes the timed-out result");
  check(h.document.getElementById("liveLocationDuration").value==="15","Retry preserves the shortest default");
 }
 {
  const h=harness(),d=deferred();h.responses.set("premium",()=>d.promise);
  const pending=h.api.refreshPlan();await flush();
  const old=h.calls.find(x=>x.key==="premium");
  h.navigator.onLine=false;h.handlers.offline();
  check(!old.canSend(),"Offline invalidates the entitlement read before dispatch");
  h.navigator.onLine=true;
  h.responses.set("premium",async()=>[]);
  h.handlers.online();await flush();
  d.resolve([{valid_until:"2099-01-01T00:00:00Z"}]);await pending;await flush();
  check(h.calls.filter(x=>x.key==="premium").length===2,"Reconnect refreshes the entitlement in the visible chat");
  check(h.document.getElementById("liveLocationDuration").options.filter(x=>!x.disabled).map(x=>x.value).join(",")==="15","Pre-outage Premium result cannot override current Free access");
  check(!h.calls.some(x=>x.key==="start_live_location"||x.key==="update_live_location_v2"),"Plan refresh never creates a grant or transmits location");
 }
 {
  const h=harness();h.responses.set("premium",async()=>[{valid_until:"2099-01-01T00:00:00Z"}]);
  await h.api.refreshPlan();
  h.navigator.onLine=false;h.handlers.offline();await flush();
  check(h.document.getElementById("liveLocationDuration").options.filter(x=>!x.disabled).map(x=>x.value).join(",")==="15","Offline invalidates previously displayed Premium duration options");
  check(h.calls.filter(x=>x.key==="premium").length===1,"Offline does not request entitlements");
  h.navigator.onLine=true;h.handlers.online();await flush();
  check(h.document.getElementById("liveLocationDuration").options.every(x=>!x.disabled),"Reconnect restores confirmed Premium options");
  check(h.document.getElementById("liveLocationDuration").value==="15","Reconnect must not silently select a longer consent duration");
 }
 {
  const h=harness(),d=deferred();h.responses.set("start_live_location",()=>d.promise);
  const a=h.api.start(),b=h.api.start();await flush();
  check(h.calls.filter(x=>x.key==="start_live_location").length===1,"Double start deduplicated");
  check(!h.watch(),"No GPS before confirmation");h.timeout();await a;await b;
  check(!h.watch()&&!h.calls.some(x=>x.key==="direct_messages"),"Timeout never starts watch or invitation");
  check(!h.calls[0].canSend(),"Timed out request cannot send after token refresh");
  d.resolve(uuid);await flush();check(!h.api.state().share,"Late start success ignored");
  check(h.api.state().status.includes("not confirmed"),"Unconfirmed start status shown");
  check(h.calls.some(x=>x.key==="recover"),"An uncertain online start refreshes recovery without a new grant");
 }
 {
  // Model token renewal: cancellation must prevent a not-yet-dispatched start.
  for(const action of ["stop","switch","hide","block","logout"]){
   const h=harness(),d=deferred();
   h.responses.set("start_live_location",()=>d.promise);
   const pending=h.api.start();await flush();
   const request=h.calls.find(x=>x.key==="start_live_location");
   check(request.canSend(),"Start dispatch initially permitted: "+action);
   if(action==="stop")await h.api.stop();
   if(action==="switch"){const select=h.document.getElementById("messageRecipient");select.value="other";select.dispatchEvent({type:"change"});}
   if(action==="hide"){h.document.hidden=true;h.handlers.visibilitychange();}
   if(action==="block")h.api.block(peer);
   if(action==="logout")h.api.setLogout();
   check(!request.canSend(),"Token renewal cannot dispatch cancelled GPS start: "+action);
   d.reject(Error("GPS request context changed"));await pending;await flush();
   check(!h.watch()&&!h.calls.some(x=>x.key==="direct_messages"||x.key==="update_live_location_v2"),"Invalidated dispatch never sends invitation or GPS: "+action);
  }
 }
 {
  const h=harness(),d=deferred();h.responses.set("start_live_location",()=>d.promise);
  const pending=h.api.start();await flush();
  check(!h.api.state().stopDisabled,"Pending grant can be cancelled");
  check(!await h.api.stop(),"Cancel without grant ID is not a confirmed server stop");
  check(h.api.state().start.cancelled&&h.api.state().startDisabled&&h.api.state().stopDisabled&&!h.watch(),"Cancelled pending grant cannot start a second request or collect coordinates");
  await h.api.start();check(h.calls.filter(x=>x.key==="start_live_location").length===1,"Cancel waits for the pending grant result");
  check(!h.calls.find(x=>x.key==="start_live_location").canSend(),"Cancellation also invalidates a deferred dispatch");
  d.resolve(uuid);await pending;
  check(h.calls.some(x=>x.key==="stop_live_location"&&JSON.parse(x.options.body).share===uuid),"Late acknowledged grant is revoked by its exact ID");
  check(!h.watch()&&!h.api.state().share&&!h.calls.some(x=>x.key==="direct_messages"||x.key==="update_live_location_v2"),"Cancelled start never sends invitation or GPS");
  check(!h.api.state().startDisabled&&h.api.state().status.includes("stopped"),"Confirmed cancellation enables a fresh explicit start");
 }
 {
  const h=harness(),d=deferred();h.responses.set("start_live_location",()=>d.promise);
  const pending=h.api.start();await flush();
  h.document.hidden=true;h.handlers.visibilitychange();
  check(h.api.state().start.cancelled,"Hiding the app cancels pending GPS consent");
  h.document.hidden=false;h.handlers.visibilitychange();
  d.resolve(uuid);await pending;await flush();
  check(!h.watch()&&!h.api.state().share&&h.calls.some(x=>x.key==="stop_live_location"),"Late grant after hide is revoked even after returning to the app");
  check(!h.calls.some(x=>x.key==="direct_messages"||x.key==="update_live_location_v2"),"Hidden pending start sends no invitation or GPS");
 }
 {
  const h=harness(),d=deferred();h.responses.set("direct_messages",()=>d.promise);
  const pending=h.api.start();await flush();
  const invite=h.calls.find(x=>x.key==="direct_messages");
  check(!!invite&&!h.watch(),"Invitation pending before hide");
  h.document.hidden=true;h.handlers.visibilitychange();await flush();
  check(!invite.canSend(),"Pending invitation cannot dispatch after app is hidden");
  h.document.hidden=false;h.handlers.visibilitychange();
  d.resolve(null);await pending;await flush();
  check(!h.watch()&&!h.api.state().share&&h.calls.some(x=>x.key==="stop_live_location"),"Hide during invitation revokes grant without GPS");
 }
 {
  // Browser visibility state can change before visibilitychange is dispatched.
  const h=harness(),d=deferred();h.responses.set("start_live_location",()=>d.promise);
  const pending=h.api.start();await flush();
  h.document.hidden=true;
  d.resolve(uuid);await pending;
  check(!h.watch()&&!h.calls.some(x=>x.key==="direct_messages"||x.key==="update_live_location_v2"),"Hidden state alone prevents invitation and GPS after grant response");
  check(!h.api.state().share&&h.calls.some(x=>x.key==="stop_live_location"),"Hidden grant response revokes the exact grant");
 }
 {
  const h=harness(),d=deferred();h.responses.set("direct_messages",()=>d.promise);
  const pending=h.api.start();await flush();
  const invite=h.calls.find(x=>x.key==="direct_messages");
  check(!!invite&&!h.watch(),"Invitation pending before visibility state changes");
  h.document.hidden=true;
  check(!invite.canSend(),"Hidden state alone invalidates invitation dispatch after token renewal");
  d.resolve(null);await pending;
  check(!h.watch()&&!h.calls.some(x=>x.key==="update_live_location_v2"),"Hidden invitation response cannot start GPS before visibilitychange");
  check(!h.api.state().share&&h.calls.some(x=>x.key==="stop_live_location"),"Hidden invitation response revokes the grant");
 }
 {
  const h=harness();await h.api.start();
  h.document.hidden=true;h.handlers.visibilitychange();
  check(h.watch()&&h.api.state().share?.recipient===peer,"Hiding the app does not cancel an already confirmed share");
  check(!h.calls.some(x=>x.key==="stop_live_location"),"No unsolicited stop for a confirmed share");
  await h.api.stop();
 }
 {
  // A -> B -> A while the initial grant is pending cannot restore consent.
  const h=harness(),d=deferred();h.responses.set("start_live_location",()=>d.promise);
  const pending=h.api.start();await flush();
  const select=h.document.getElementById("messageRecipient");
  select.value="other";select.dispatchEvent({type:"change"});
  select.value=peer;select.dispatchEvent({type:"change"});
  check(h.api.state().start.cancelled,"Conversation switch cancels pending consent even after switching back");
  d.resolve(uuid);await pending;
  check(!h.watch()&&!h.api.state().share&&h.calls.some(x=>x.key==="stop_live_location"),"Late grant for previous conversation is revoked");
  check(!h.calls.some(x=>x.key==="direct_messages"||x.key==="update_live_location_v2"),"No invitation or location sent after conversation switch");
 }
 {
  const h=harness(),d=deferred();h.responses.set("direct_messages",()=>d.promise);
  const pending=h.api.start();await flush();
  const invite=h.calls.find(x=>x.key==="direct_messages");
  check(!!invite&&!h.watch(),"Invitation pending before conversation switch");
  const select=h.document.getElementById("messageRecipient");
  select.value="other";select.dispatchEvent({type:"change"});
  check(!invite.canSend(),"Pending invitation cannot dispatch after recipient change");
  d.resolve(null);await pending;await flush();
  check(!h.watch()&&!h.api.state().share&&h.calls.some(x=>x.key==="stop_live_location"),"Switch during invitation revokes grant without GPS");
 }
 {
  const h=harness(),d=deferred();h.responses.set("start_live_location",()=>d.promise);
  const pending=h.api.start();await flush();
  h.document.getElementById("messageRecipient").value="other";
  d.resolve(uuid);await pending;
  check(!h.watch()&&!h.api.state().share&&!h.calls.some(x=>x.key==="direct_messages"),"Programmatic recipient change without event still cancels grant");
 }
 {
  const h=harness();await h.api.start();
  const select=h.document.getElementById("messageRecipient");
  select.value="other";select.dispatchEvent({type:"change"});
  check(h.watch()&&h.api.state().share?.recipient===peer,"Established share remains tied to original consenting recipient");
  await h.api.stop();
 }
 {
  const h=harness(),root=h.document.getElementById("liveLocationRecovery");
  h.responses.set("recover",async()=>[
   {share_id:uuid,recipient_id:peer,expires_at:new Date(101000).toISOString()},
   {share_id:peer,recipient_id:uuid,expires_at:new Date(102000).toISOString()}
  ].sort((a,b)=>a.share_id.localeCompare(b.share_id)));
  await h.api.recover();
  check(root.children.filter(x=>x.className==="card").length===2,"Both active recovery grants displayed");
  h.advance(1000);h.fire(1000);
  check(root.children.filter(x=>x.className==="card").length===1,"Expired recovery card removed without refreshing");
  h.advance(1000);h.fire(1000);
  check(!root.querySelector(".card")&&root.textContent==="No active shares.","Last expired card clears recovery list");
  check(h.calls.length===1&&!h.watch(),"Display expiry never sends GPS, revokes or refetches grants");
 }
 // A recovered card is not permission to restart GPS. Retire it at the
 // earlier of wall-clock expiry and the elapsed budget observed on recovery.
 for(const shift of [0,-60000,60000]){
  const h=harness(),root=h.document.getElementById("liveLocationRecovery");
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:new Date(101000).toISOString()}]);
  await h.api.recover();
  check(!!root.querySelector(".card"),"Recovery initially renders the active grant");
  h.advance(shift);h.elapse(1000);h.fire(1000);
  check(!root.querySelector(".card")&&root.textContent==="No active shares.","Elapsed expiry retires recovered grant even if the wall clock changes: "+shift);
  check(h.calls.length===1&&!h.watch(),"Clock adjustment never restarts, revokes or refetches GPS");
 }
 {
  // Rechecks, failures and intervening empty snapshots cannot renew
  // an already observed grant's display lifetime after a clock correction.
  for(const intervening of ["none","failed","omitted"]){
   const h=harness(),root=h.document.getElementById("liveLocationRecovery");
   const expiry=new Date(101000).toISOString();
   const row={share_id:uuid,recipient_id:peer,expires_at:expiry};
   h.responses.set("recover",async()=>[row]);
   await h.api.recover();
   check(!!root.querySelector(".card"),"Initial recovery grant is visible");
   h.advance(-5000);h.elapse(500);
   if(intervening!=="none"){
    h.responses.set("recover",async()=>{if(intervening==="failed")throw Error("offline");return [];});
    await h.api.recover();
    check(!root.querySelector(".card"),"Intervening recheck clears the visible list: "+intervening);
   }
   h.responses.set("recover",async()=>[row]);
   await h.api.recover();
   h.elapse(500);
   check([...h.timers.values()].some(t=>t.ms===500),"Recovery keeps the shorter observed elapsed deadline");
   h.fire(500);
   check(!root.querySelector(".card"),"Repeated recovery cannot extend the displayed grant: "+intervening);
   h.responses.set("recover",async()=>[]);
   await h.api.recover();
   h.responses.set("recover",async()=>[row]);
   await h.api.recover();
   check(!root.querySelector(".card"),"Expired grant cannot reappear after an empty recovery snapshot: "+intervening);
   check(!h.watch()&&!h.calls.some(x=>x.key==="stop_live_location"),"Display-only expiry never starts or revokes GPS");
   h.api.reset("bob");
   h.responses.set("recover",async()=>[{...row,expires_at:new Date(120000).toISOString()}]);
   await h.api.recover();
   check(!!root.querySelector(".card"),"New account has independent recovery observation");
  }
 }
 {
  const h=harness(),root=h.document.getElementById("liveLocationRecovery");
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:new Date(101000).toISOString()}]);
  await h.api.recover();
  const old=[...h.timers.values()].find(t=>t.ms===1000);
  check(!!old,"Recovery schedules expiry");
  h.api.reset("bob");h.api.reset("alice");
  check(![...h.timers.values()].includes(old),"Account reset cancels recovery timer");
  h.responses.set("recover",async()=>[{share_id:peer,recipient_id:uuid,expires_at:new Date(105000).toISOString()}]);
  await h.api.recover();h.advance(1000);old.fn();
  check(!!root.querySelector(".card"),"Old recovery timer cannot mutate replacement account view");
  const timer=[...h.timers.values()].find(t=>t.ms===4000||t.ms===5000);
  check(!!timer,"Replacement view has its own expiry timer");
  await root.querySelector(".card").children[1].onclick();
  check(!root.querySelector(".card")&&![...h.timers.values()].includes(timer),"Confirmed stop clears the card and expiry timer");
 }
 {
  const h=harness(),root=h.document.getElementById("liveLocationRecovery");
  h.responses.set("start_live_location",async()=>{throw Error("Connection reset after commit");});
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:"1970-01-01T01:00:00Z"}]);
  await h.api.start();await flush();
  check(h.api.state().status.includes("not confirmed")&&!!root.querySelector(".card"),"Lost response displays recovered grant and unconfirmed status");
  check(!h.watch()&&!h.calls.some(x=>["direct_messages","update_live_location_v2","stop_live_location"].includes(x.key)),"Recovery never resumes GPS or revokes an unidentified grant automatically");
 }
 {
  const h=harness();h.responses.set("start_live_location",async()=>{throw Error("Premium required");});
  await h.api.start();await flush();
  check(h.api.state().status==="Premium required"&&!h.calls.some(x=>x.key==="recover"),"Explicit server rejection remains visible without unnecessary recovery");
 }
 {
  const h=harness(),d=deferred();h.responses.set("start_live_location",()=>d.promise);
  const pending=h.api.start();await flush();await h.api.stop();h.timeout();await pending;
  check(!h.watch()&&!h.api.state().share&&h.api.state().status.includes("not confirmed"),"Timed-out cancellation remains unconfirmed and instructs recovery");
  d.resolve(uuid);await flush();
  check(!h.calls.some(x=>x.key==="direct_messages"||x.key==="update_live_location_v2"),"Late timeout response never starts sharing");
 }
 {
  const h=harness(),d=deferred(),root=h.document.getElementById("liveLocationRecovery");
  h.responses.set("start_live_location",()=>d.promise);
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:"1970-01-01T01:00:00Z"}]);
  const pending=h.api.start();await flush();
  const request=h.calls.find(x=>x.key==="start_live_location");
  h.elapse(14999);check(request.canSend(),"Start dispatch is valid inside request budget");
  h.elapse(1);check(!request.canSend(),"Start dispatch must fail after elapsed deadline, before timer delivery");
  d.resolve(uuid);await pending;await flush();
  check(!h.watch()&&!h.api.state().share&&h.api.state().status.includes("not confirmed")&&!!root.querySelector(".card"),"Late start acknowledgement is recoverable but cannot activate GPS");
  check(!h.calls.some(x=>x.key==="direct_messages"||x.key==="update_live_location_v2"),"Elapsed start deadline sends no invitation or GPS fix");
 }
 {
  const h=harness(),d=deferred();h.responses.set("start_live_location",()=>d.promise);
  const pending=h.api.start();await flush();
  const request=h.calls.find(x=>x.key==="start_live_location");
  // Some platforms pause performance.now() during system sleep.
  h.advance(14999);check(request.canSend(),"Start dispatch is valid inside wall budget");
  h.advance(1);check(!request.canSend(),"Start dispatch must fail after wall deadline even with paused monotonic clock");
  d.resolve(uuid);await pending;await flush();
  check(!h.watch()&&!h.api.state().share&&h.calls.some(x=>x.key==="stop_live_location"),"Wall-expired confirmed start acknowledgement revokes grant without GPS");
  check(!h.calls.some(x=>x.key==="direct_messages"||x.key==="update_live_location_v2"),"Wall-expired start sends no invitation or fix");
 }
 {
  const h=harness(),d=deferred();h.responses.set("direct_messages",()=>d.promise);
  const pending=h.api.start();await flush();
  h.advance(15000);d.resolve(null);await pending;
  check(!h.watch()&&!h.api.state().share&&h.calls.some(x=>x.key==="stop_live_location"),"Wall-expired invitation acknowledgement revokes grant without GPS");
 }
 {
  const h=harness(),d=deferred();h.responses.set("direct_messages",()=>d.promise);
  const pending=h.api.start();await flush();
  h.elapse(15000);d.resolve(null);await pending;
  check(!h.watch()&&!h.api.state().share&&h.calls.some(x=>x.key==="stop_live_location"),"Late invitation acknowledgement revokes grant without GPS, even before timer delivery");
 }
 {
  const h=harness(),d=deferred();h.responses.set("start_live_location",()=>d.promise);
  h.responses.set("stop_live_location",async()=>{throw Error("network");});
  const pending=h.api.start();await flush();await h.api.stop();d.resolve(uuid);await pending;
  check(!h.watch()&&h.api.state().share?.stopRequested&&!h.api.state().stopDisabled&&h.api.state().startDisabled,"Failed revocation of cancelled grant is retryable without GPS");
  h.responses.set("stop_live_location",async()=>true);
  check(await h.api.stop()&&!h.api.state().share,"Explicit retry revokes cancelled grant");
 }
 {
  const h=harness(),d=deferred();h.responses.set("start_live_location",()=>d.promise);
  const pending=h.api.start();await flush();await h.api.stop();h.api.reset("bob");h.api.reset("alice");
  d.resolve(uuid);await pending;
  check(!h.watch()&&!h.api.state().share&&!h.calls.some(x=>x.key==="stop_live_location"),"Cancelled old session cannot revoke or share in new session");
 }
 {
  const h=harness();h.navigator.onLine=false;await h.api.start();
  check(!h.calls.length&&!h.watch()&&!h.api.state().share,"Offline start never creates a grant or watcher");
  check(h.api.state().status.includes("Offline"),"Offline start shows network status");
 }
 {
  const h=harness(),d=deferred();h.responses.set("start_live_location",()=>d.promise);
  const pending=h.api.start();await flush();const call=h.calls[0];
  h.navigator.onLine=false;h.handlers.offline();
  check(!call.canSend(),"Offline invalidates start before delayed transport");
  h.navigator.onLine=true;
  check(!call.canSend(),"Reconnect cannot reauthorize pre-outage start");
  d.resolve(uuid);await pending;
  check(!h.watch()&&!h.api.state().share&&!h.calls.some(x=>x.key==="direct_messages"),"Late start after outage never starts GPS or invitation");
  check(h.api.state().status.includes("not confirmed")&&!h.api.state().startDisabled,"Start outage remains explicitly unconfirmed");
  h.responses.set("start_live_location",async()=>uuid);await h.api.start();
  check(h.watch()&&h.api.state().share?.id===uuid,"New explicit start after reconnect succeeds");
 }
 {
  const h=harness(),d=deferred();h.responses.set("start_live_location",()=>d.promise);
  const pending=h.api.start();await flush();h.navigator.onLine=false;
  check(!h.calls[0].canSend(),"Offline flag alone invalidates start");
  d.resolve(uuid);await pending;
  check(!h.watch()&&!h.api.state().share,"Offline start response cannot begin GPS");
 }
 {
  const h=harness();h.responses.set("start_live_location",async()=>"bad");await h.api.start();
  check(!h.watch()&&!h.calls.some(x=>x.key==="direct_messages"),"Malformed UUID never starts watch or invitation");
 }
 {
  const h=harness();h.responses.set("direct_messages",async()=>{throw Error("Free: daily new contact limit reached");});await h.api.start();
  check(!h.watch()&&!h.api.state().share&&h.calls.some(x=>x.key==="stop_live_location"),"Contact quota rejection revokes the grant without GPS");
  check(h.api.state().status==="contact quota reached","Confirmed revocation preserves localized quota rejection");
 }
 for(const duration of [15,60,240,480,720,1440]){
  const h=harness();h.document.getElementById("liveLocationDuration").value=String(duration);await h.api.start();
  const req=h.calls.find(x=>x.key==="start_live_location");
  check(JSON.parse(req.options.body).duration_minutes===duration,"Duration forwarded exactly");
  check(h.api.state().share?.expires===100000+duration*60000,"Client deadline starts before RPC");
  check(h.watch()&&h.api.state().watch===0,"Watch handle zero supported");
  await h.watch().success(h.pos());check(h.calls.some(x=>x.key==="update_live_location_v2"),"GPS update sent");
  h.responses.set("stop_live_location",async()=>false);check(await h.api.stop(),"Absent/already revoked owned share is a confirmed stop");
  check(!h.watch()&&!h.api.state().share&&h.cleared()===1,"Stop clears watcher and share");
 }
 {
  const h=harness(),d=deferred();h.responses.set("start_live_location",()=>d.promise);const pending=h.api.start();await flush();
  h.api.reset("bob");h.api.reset("alice");check(!h.calls[0].canSend(),"A-B-A cannot send old start");
  d.resolve(uuid);await pending;check(!h.watch()&&!h.api.state().share,"A-B-A late start ignored");
 }
 {
  const h=harness();await h.api.start();const d=deferred();h.responses.set("update_live_location_v2",()=>d.promise);
  const pending=h.watch().success(h.pos());await flush();const call=h.calls.find(x=>x.key==="update_live_location_v2");
  const stop=h.api.stop();check(!call.canSend(),"Stop prevents queued coordinate request after refresh");await stop;
  d.resolve(true);await pending;check(!h.api.state().share&&!h.watch(),"Late coordinate response cannot revive stopped share");
 }
 {
  const h=harness();await h.api.start();const d=deferred();h.responses.set("update_live_location_v2",()=>d.promise);
  const pending=h.watch().success(h.pos());await flush();h.timeout();await pending;
  check(!h.api.state().share&&!h.watch(),"Coordinate timeout revokes share");
  check(h.calls.some(x=>x.key==="stop_live_location"),"Timeout requests server revocation");d.resolve(true);
 }
 {
  const h=harness();await h.api.start();h.responses.set("update_live_location_v2",async()=>({ok:true}));await h.watch().success(h.pos());
  check(!h.api.state().share,"Ambiguous GPS update must stop");
 }
 {
  const h=harness();await h.api.start();const d=deferred();h.responses.set("stop_live_location",()=>d.promise);
  const pending=h.api.stop();await flush();h.timeout();check(!await pending,"Unconfirmed stop is not success");
  check(!h.watch()&&h.api.state().share?.stopRequested&&h.api.state().startDisabled&&!h.api.state().stopDisabled,"Failed stop leaves retry, no GPS");
  d.resolve(true);h.responses.set("stop_live_location",async()=>false);check(await h.api.stop(),"Explicit retry succeeds");
 }
 {
  const h=harness();await h.api.start();const d=deferred();h.responses.set("stop_live_location",()=>d.promise);const pending=h.api.stop();await flush();
  h.api.reset("bob");h.api.reset("alice");check(!h.calls.find(x=>x.key==="stop_live_location").canSend(),"A-B-A cannot send stale stop");
  h.responses.set("start_live_location",async()=>"22345678-1234-1234-1234-123456789abc");await h.api.start();
  d.resolve(true);await pending;check(h.api.state().share?.id.startsWith("2"),"Stale stop cannot clear new share");
 }
 {
  const h=harness();await h.api.start();h.advance(15*60000);await h.watch().success(h.pos());await flush();
  check(!h.calls.some(x=>x.key==="update_live_location_v2"),"Expired share cannot send coordinates");check(!h.watch(),"Expiry stops watcher");
 }
 {
  const h=harness(),d=deferred();h.responses.set("start_live_location",()=>d.promise);const start=h.api.start();await flush();
  h.advance(15*60000);d.resolve(uuid);await start;
  check(!h.watch()&&!h.api.state().share,"Start response after expiry never starts GPS");
  check(!h.calls.some(x=>x.key==="direct_messages"||x.key==="update_live_location_v2"),"Expired start sends no invitation or coordinates");
  check(h.calls.some(x=>x.key==="stop_live_location"),"Expired start revokes confirmed grant");
 }
 {
  const h=harness();await h.api.start();const d=deferred();h.responses.set("update_live_location_v2",()=>d.promise);
  const pending=h.watch().success(h.pos());await flush();const call=h.calls.find(x=>x.key==="update_live_location_v2");
  h.navigator.onLine=false;h.handlers.offline();
  check(!call.canSend(),"Offline invalidates queued coordinate transmission");
  h.navigator.onLine=true;
  check(!call.canSend(),"Reconnect cannot reauthorize pre-outage coordinates");
  d.resolve(true);await pending;
  check(h.api.state().share&&h.watch(),"Outage alone does not revoke active grant");
  check(!h.api.state().status.includes("aktiv bis"),"Late coordinate response cannot report success");
  h.responses.set("update_live_location_v2",async()=>true);await h.watch().success(h.pos());
  check(h.calls.filter(x=>x.key==="update_live_location_v2").length===2,"Fresh fix after reconnect can transmit immediately");
  h.navigator.onLine=false;h.advance(10000);await h.watch().success(h.pos());
  check(h.calls.filter(x=>x.key==="update_live_location_v2").length===2,"Offline fixes never call API");
 }
 {
  const h=harness();const d=deferred();h.responses.set("direct_messages",()=>d.promise);const start=h.api.start();await flush();
  const invitation=h.calls.find(x=>x.key==="direct_messages");check(!!invitation,"Invitation staged");
  check(!h.watch()&&!h.calls.some(x=>x.key==="update_live_location_v2")&&!h.api.state().stopDisabled,"Pending invitation collects no GPS and can be stopped");
  await h.api.stop();check(!invitation.canSend(),"Stopped share cannot send queued invitation");d.resolve(null);await start;
  check(!h.api.state().share&&!h.watch(),"Late invitation cannot restart sharing");
 }
 {
  const h=harness(),d=deferred();h.responses.set("direct_messages",()=>d.promise);
  const pending=h.api.start();await flush();
  check(!h.watch(),"No GPS collection before acknowledged invitation");
  d.resolve(null);await pending;
  check(!!h.watch(),"Acknowledged invitation starts the consented watch");
 }
 {
  const h=harness(),d=deferred();h.responses.set("direct_messages",()=>d.promise);
  const pending=h.api.start();await flush();d.reject(Error("quota"));
  await pending;
  check(!h.watch()&&!h.api.state().share&&!h.calls.some(x=>x.key==="update_live_location_v2"),"Rejected invitation never collects or sends GPS");
  check(h.calls.some(x=>x.key==="stop_live_location"),"Rejected invitation revokes the grant");
 }
 {
  const h=harness(),d=deferred();h.responses.set("direct_messages",()=>d.promise);
  const pending=h.api.start();await flush();const invitation=h.calls.find(x=>x.key==="direct_messages");
  h.navigator.onLine=false;h.handlers.offline();h.navigator.onLine=true;
  check(!invitation.canSend(),"Reconnect cannot reauthorize pre-outage pending invitation");
  d.resolve(null);await pending;
  check(!h.watch()&&!h.api.state().share&&h.calls.some(x=>x.key==="stop_live_location"),"Unconfirmed invitation after outage revokes without GPS");
 }
 {
  const h=harness(),d=deferred();h.responses.set("direct_messages",()=>d.promise);
  const pending=h.api.start();await flush();h.advance(15*60000);
  d.resolve(null);await pending;
  check(!h.watch()&&!h.api.state().share&&h.calls.some(x=>x.key==="stop_live_location"),"Invitation confirmation after expiry cannot start GPS");
 }
 {
  const h=harness(),d=deferred();h.responses.set("direct_messages",()=>d.promise);
  const pending=h.api.start();await flush();h.timeout();await pending;
  check(!h.watch()&&!h.api.state().share&&h.calls.some(x=>x.key==="stop_live_location"),"Invitation timeout revokes without GPS");
  d.resolve(null);await flush();
  check(!h.watch(),"Late acknowledgement after timeout cannot start GPS");
 }
 {
  const h=harness();const ids=Array.from({length:31},(_,i)=>"12345678-1234-1234-1234-"+String(i).padStart(12,"0"));
  h.responses.set("recover",async call=>(call.path.includes("share_id=gt.")?ids.slice(30):ids.slice(0,30)).map(share_id=>({share_id,recipient_id:peer,expires_at:"1970-01-01T01:00:00Z"})));
  const all=await h.api.fetchRecovery(()=>true);check(all.length===31,"Recovery paginates all rows");
  check(h.calls[1].path.includes(encodeURIComponent(ids[29])),"Cursor advances");
  h.responses.set("recover",async()=>[{share_id:"invalid"}]);let rejected=false;try{await h.api.fetchRecovery(()=>true);}catch{rejected=true;}check(rejected,"Invalid recovery cursor rejected");
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:"1970-01-01T01:00:00Z"}]);await h.api.recover();check(!h.watch(),"Recovery never auto-resumes GPS");
 }
 for(const active of [false,true]){
  const h=harness(),root=h.document.getElementById("liveLocationRecovery");
  if(active)await h.api.start();
  const ids=Array.from({length:29},(_,i)=>"00000000-0000-0000-0000-"+String(i).padStart(12,"0")).concat(uuid);
  const expiry=new Date(101000).toISOString();
  h.responses.set("recover",async call=>{
   if(!call.path.includes("share_id=gt."))return ids.map(share_id=>({share_id,recipient_id:peer,expires_at:expiry}));
   // An early page expired during a later request, despite the wall clock rolling back.
   h.advance(-5000);h.elapse(1000);return [];
  });
  await h.api.recover();
  check(!root.querySelector(".card"),"Expired early recovery page must not resurrect cards after clock rollback: "+active);
  check(!h.watch(),"Expired early recovery page cannot extend a running share: "+active);
  check(h.calls.filter(c=>c.key==="stop_live_location").length===(active?1:0),"Only an owned local watch is revoked when early recovery expires: "+active);
 }
 {
  // Each individual page may finish within 15s while the full snapshot
  // has already exhausted its budget. Never reconcile a partial list.
  for(const clock of ["elapsed","wall","both"])for(const lastElapsed of [2999,3000]){
   const h=harness(),ids=Array.from({length:90},(_,i)=>"12345678-1234-1234-1234-"+String(i).padStart(12,"0"));
   let page=0,lateDispatch,shortTimer;
   h.responses.set("recover",async call=>{
    const i=page++;
    if(i<3){
     if(clock!=="wall")h.elapse(14000);if(clock!=="elapsed")h.advance(14000);
     return ids.slice(i*30,i*30+30).map(share_id=>({share_id,recipient_id:peer,expires_at:"1970-01-01T01:00:00Z"}));
    }
    await Promise.resolve();
    shortTimer=[...h.timers.values()].some(t=>t.ms===3000);
    if(clock!=="wall")h.elapse(lastElapsed);if(clock!=="elapsed")h.advance(lastElapsed);
    lateDispatch=call.canSend();
    return [];
   });
   let result,rejected=false;
   try{result=await h.api.fetchRecovery(()=>true);}catch{rejected=true;}
   check(page===4&&shortTimer,"Last recovery page uses the remaining overall budget");
   check(lastElapsed===2999?(!rejected&&result.length===90&&lateDispatch):(rejected&&!lateDispatch),"Recovery snapshot must finish strictly before its overall deadline");
  }
  for(const clock of ["elapsed","wall"]){
   const h=harness(),root=h.document.getElementById("liveLocationRecovery");
   await h.api.start();
   const ids=Array.from({length:90},(_,i)=>"12345678-1234-1234-1234-"+String(i).padStart(12,"0"));
   let page=0;
   h.responses.set("recover",async()=>{
    const i=page++;if(clock==="wall")h.advance(i<3?14000:3000);else h.elapse(i<3?14000:3000);
    return ids.slice(i*30,i*30+30).map(share_id=>({share_id,recipient_id:peer,expires_at:"1970-01-01T01:00:00Z"}));
   });
   await h.api.recover();
   check(!root.querySelector(".card")&&root.textContent.includes("Could not load"),"Expired recovery snapshot publishes no partial grants");
   check(h.watch()&&h.api.state().share?.id===uuid,"Expired recovery snapshot cannot revoke a running watch");
   h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:new Date(h.api.state().share.expires).toISOString()}]);
   await h.api.recover();
   check(!!root.querySelector(".card")&&h.watch(),"A new recovery operation succeeds after deadline");
  }
 }
 {
  const h=harness(),root=h.document.getElementById("liveLocationRecovery");
  await h.api.start();
  for(const patch of [{recipient_id:null},{recipient_id:"invalid"},{expires_at:null},{expires_at:"invalid"},{expires_at:4102444800000},{expires_at:"2099-01-01"},{expires_at:new Date(100000+1440*60000+60001).toISOString()}]){
   h.responses.set("recover",async()=>[{share_id:peer,recipient_id:peer,expires_at:"1970-01-01T01:00:00Z",...patch}]);
   let rejected=false;try{await h.api.fetchRecovery(()=>true);}catch{rejected=true;}
   check(rejected,"Malformed recovery metadata rejects snapshot");
   await h.api.recover();
   check(!root.querySelector(".card")&&root.textContent.includes("Could not load"),"Malformed grant is not presented as an active share");
   check(h.watch()&&h.api.state().share?.id===uuid,"Malformed snapshot cannot revoke running GPS");
  }
  check(!h.calls.some(x=>x.key==="stop_live_location"),"Malformed recovery never initiates revocation");
  const maxExpiry=new Date(100000+1440*60000+60000).toISOString();
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:maxExpiry}]);
  check((await h.api.fetchRecovery(()=>true))[0].expires_at===maxExpiry,"Recovery accepts the maximum Premium duration plus clock tolerance");
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:"1970-01-01T01:00:00Z"}]);
  await h.api.recover();
  check(!!root.querySelector(".card")&&h.watch(),"Valid retry restores list without restarting GPS");
  await h.api.stop();
 }
 {
  const h=harness(),root=h.document.getElementById("liveLocationRecovery");
  await h.api.start();
  const lateFix=h.watch().success;
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:uuid,expires_at:"1970-01-01T01:00:00Z"}]);
  await h.api.recover();
  check(!h.watch()&&!h.api.state().share,"Conflicting recovered recipient revokes running GPS");
  check(h.calls.filter(x=>x.key==="stop_live_location").length===1&&!root.querySelector(".card"),"Conflicting grant is removed after confirmed revocation");
  await lateFix(h.pos());
  check(!h.calls.some(x=>x.key==="update_live_location_v2"),"Late fix cannot transmit after recipient mismatch");
 }
 {
  const h=harness(),d=deferred();
  h.responses.set("direct_messages",()=>d.promise);
  const pending=h.api.start();await flush();
  const invite=h.calls.find(x=>x.key==="direct_messages");
  check(!!invite&&!h.watch(),"Invitation pending before conflicting recovery");
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:uuid,expires_at:"1970-01-01T01:00:00Z"}]);
  await h.api.recover();
  check(!invite.canSend()&&!h.watch(),"Recipient mismatch invalidates pending invitation");
  d.resolve(null);await pending;
  check(!h.api.state().share&&!h.watch(),"Late invitation response cannot collect GPS after recipient mismatch");
 }
 {
  const h=harness();await h.api.start();
  const original=h.api.state().share.expires;
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:new Date(160000).toISOString()}]);
  await h.api.recover();
  check(h.watch()&&h.api.state().share.expires===160000,"Earlier server expiry shortens local GPS consent");
  check(![...h.timers.values()].some(t=>t.ms===original-100000),"Original expiry timer replaced");
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:"1970-01-01T01:00:00Z"}]);
  await h.api.recover();
  check(h.api.state().share.expires===160000,"Later recovery cannot extend shortened consent");
  const lateFix=h.watch().success;
  h.advance(60000);h.fire(60000);await flush();
  await lateFix(h.pos());
  check(!h.watch()&&!h.calls.some(x=>x.key==="update_live_location_v2"),"Shortened deadline stops GPS and rejects late fixes");
 }
 // A shorter server deadline remains binding if the wall clock rolls back
 // and the browser has not yet delivered its expiry timer.
 for(const precise of [false,true]){
  const h=harness();
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();h.advance(10000);h.elapse(10000);
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:new Date(160000).toISOString()}]);
  await h.api.recover();
  h.advance(-5000);h.elapse(49999);
  await h.watch().success(h.pos());
  check(!h.calls.some(c=>c.key==="update_live_location_v2"),"Clock rollback below the reauthorized sample floor cannot transmit");
  h.advance(5000);await h.watch().success(h.pos());
  check(h.calls.filter(c=>c.key==="update_live_location_v2").length===1,"Valid fix before recovered elapsed expiry is allowed");
  h.elapse(1);
  // No expiry timer delivery; a subsequent recovery cannot revive the grant.
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:new Date(900000).toISOString()}]);
  const late=h.watch().success;
  await h.api.recover();await flush();await late(h.pos());
  check(!h.watch()&&h.calls.filter(c=>c.key==="update_live_location_v2").length===1,"Recovery cannot extend elapsed shorter expiry after a clock rollback");
  check(h.calls.some(c=>c.key==="stop_live_location"),"Expired recovered consent is revoked");
 }
 {
  const h=harness();await h.api.start();
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:new Date(160000).toISOString()}]);
  await h.api.recover();h.elapse(60000);
  await h.watch().success(h.pos());await flush();
  check(!h.watch()&&!h.calls.some(c=>c.key==="update_live_location_v2"),"Delayed expiry timer cannot allow a fix after shortened elapsed consent");
 }
 {
  const h=harness(),root=h.document.getElementById("liveLocationRecovery");
  await h.api.start();
  const lateFix=h.watch().success;
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:new Date(100000).toISOString()}]);
  await h.api.recover();await lateFix(h.pos());
  check(!h.watch()&&!h.api.state().share&&!root.querySelector(".card"),"Expired recovered grant stops GPS immediately");
  check(h.calls.filter(x=>x.key==="stop_live_location").length===1&&!h.calls.some(x=>x.key==="update_live_location_v2"),"Expired recovery revokes local grant without another fix");
 }
 {
  const h=harness(),root=h.document.getElementById("liveLocationRecovery"),d=deferred();
  h.responses.set("recover",()=>d.promise);
  const pending=h.api.recover();await flush();h.advance(1000);
  d.resolve([{share_id:uuid,recipient_id:peer,expires_at:new Date(101000).toISOString()}]);
  await pending;
  check(!root.querySelector(".card")&&root.textContent==="No active shares.","Expired snapshot cannot display an active recovery card");
  check(!h.watch()&&!h.calls.some(x=>x.key==="stop_live_location"),"Expired unrelated grant does not trigger automatic revocation");
 }
 {
  const h=harness(),root=h.document.getElementById("liveLocationRecovery");
  h.navigator.onLine=false;await h.api.recover();
  check(!h.calls.length&&!root.querySelector(".card"),"Offline recovery must not start a network read");
 }
 {
  const h=harness(),late=deferred(),root=h.document.getElementById("liveLocationRecovery");
  await h.api.start();h.responses.set("recover",()=>late.promise);
  const pending=h.api.recover();await flush();
  const read=h.calls.at(-1);check(read.key==="recover","Recovery read is pending");
  h.navigator.onLine=false;h.handlers.offline();
  check(!read.canSend(),"Offline event invalidates pending recovery read");
  h.navigator.onLine=true;
  check(!read.canSend(),"Reconnect cannot reauthorize pre-outage recovery read");
  late.resolve([]);await pending;
  check(h.watch()&&h.api.state().share?.id===uuid,"Stale empty recovery cannot revoke a valid share");
  check(!h.calls.some(x=>x.key==="stop_live_location"),"Outage does not initiate a stop from stale recovery");
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:"1970-01-01T01:00:00Z"}]);
  await h.api.recover();check(!!root.querySelector(".card"),"New online recovery renders current grant");
  await h.api.stop();
 }
 {
  const h=harness(),late=deferred(),root=h.document.getElementById("liveLocationRecovery");
  h.responses.set("recover",()=>late.promise);const pending=h.api.recover();await flush();
  h.navigator.onLine=false;
  check(!h.calls.at(-1).canSend(),"Offline flag alone invalidates recovery read");
  late.resolve([{share_id:uuid,recipient_id:peer,expires_at:"1970-01-01T01:00:00Z"}]);await pending;
  check(!root.querySelector(".card"),"Offline recovery result cannot render a stale grant");
 }
 {
  const h=harness(),late=deferred(),root=h.document.getElementById("liveLocationRecovery");
  await h.api.start();
  h.responses.set("recover",()=>late.promise);
  const reading=h.api.recover();await flush();
  check(h.calls.at(-1).key==="recover","Recovery already in flight before stop");
  check(await h.api.stop(),"Confirmed stop while listing active shares");
  late.resolve([uuid,peer].map(share_id=>({share_id,recipient_id:peer,expires_at:"1970-01-01T01:00:00Z"})));
  await reading;
  const cards=root.children.filter(row=>row.className==="card");
  check(cards.length===1,"Old recovery cannot restore the stopped card");
  await cards[0].children[1].onclick();
  check(JSON.parse(h.calls.at(-1).options.body).share===peer,"Unrelated share retains its own stop control");
  check(!root.querySelector(".card"),"Last confirmed stop clears the recovery list");
 }
 {
  const h=harness(),root=h.document.getElementById("liveLocationRecovery");
  await h.api.start();
  h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:"1970-01-01T01:00:00Z"}]);
  await h.api.recover();
  h.responses.set("stop_live_location",async()=>{throw Error("offline");});
  check(!await h.api.stop()&&!!root.querySelector(".card"),"Unconfirmed stop remains actionable");
  h.responses.set("stop_live_location",async()=>false);
  check(await h.api.stop()&&!root.querySelector(".card"),"Primary stop removes the existing recovery card");
  const late=deferred();h.responses.set("recover",()=>late.promise);
  const pending=h.api.recover();await flush();h.api.reset("bob");h.api.reset("alice");
  late.resolve([{share_id:peer,recipient_id:uuid,expires_at:"1970-01-01T01:00:00Z"}]);await pending;
  check(!root.querySelector(".card")&&!root.textContent,"A-B-A discards old recovery results");
 }
 {
  const h=harness();const d=deferred();let closes=0;
  h.document.querySelectorAll=()=>[{dataset:{liveShare:uuid},_closeLocation:()=>closes++}];
  h.responses.set("stop_live_location",()=>d.promise);
  const a=h.api.requestRecoveredLiveStop(uuid,"alice"),b=h.api.requestRecoveredLiveStop(uuid,"alice");await flush();
  check(closes===1,"Stopping a recovered share closes the matching chat preview before acknowledgement");
  check(h.calls.filter(x=>x.key==="stop_live_location").length===1,"Recovered stop deduplicates");
  d.reject(Error("offline"));await Promise.allSettled([a,b]);check(h.api.state().recovered===1,"Failed recovered stop retained for retry");
  h.responses.set("stop_live_location",async()=>false);check(await h.api.retryRecoveredLiveStops(),"Recovery stop retry succeeds");check(h.api.state().recovered===0,"Confirmed recovery stop clears retry");
 }
 {
  const h=harness();await h.api.start();
  for(const fix of [{...h.pos(),timestamp:undefined},{...h.pos(),timestamp:84999},{...h.pos(),timestamp:100001},{...h.pos(),coords:{latitude:91,longitude:11,accuracy:4}},{...h.pos(),coords:{latitude:48,longitude:181,accuracy:4}},{...h.pos(),coords:{latitude:48,longitude:11,accuracy:NaN}}]){
   await h.watch().success(fix);
  }
  check(!h.calls.some(x=>x.key==="update_live_location_v2"),"Invalid or stale browser fixes never reach server");
  h.advance(15000);
  await h.watch().success({...h.pos(),timestamp:100000});
  check(h.calls.filter(x=>x.key==="update_live_location_v2").length===1,"Post-consent fix at 15-second age boundary accepted");
 }
 {
  // A new recovery snapshot must not resurrect a terminal grant.
  for(const running of [false,true]){
   const h=harness(),root=h.document.getElementById("liveLocationRecovery");
   if(running)await h.api.start();
   const row={share_id:uuid,recipient_id:peer,expires_at:"1970-01-01T01:00:00Z"};
   const unrelated={share_id:peer,recipient_id:uuid,expires_at:"1970-01-01T01:00:00Z"};
   h.responses.set("recover",async()=>[row,unrelated]);
   await h.api.recover();
   h.responses.set("stop_live_location",async()=>false);
   await root.children.filter(x=>x.className==="card")[0].children[1].onclick();
   await h.api.recover();
   const cards=root.children.filter(x=>x.className==="card");
   check(cards.length===1,"Confirmed stop cannot reappear in a later recovery snapshot: "+running);
   await cards[0].children[1].onclick();
   check(JSON.parse(h.calls.at(-1).options.body).share===peer,"Unrelated grant remains independently stoppable");
   await h.api.recover();
   check(!root.querySelector(".card"),"Neither confirmed stopped grant is restored");
   h.api.reset("bob");
   await h.api.recover();
   check(root.children.filter(x=>x.className==="card").length===2,"Terminal recovery observations do not leak across accounts");
  }
 }
 {
  // A new recovery snapshot must not turn a failed stop into an ordinary
  // active card. The same grant remains actionable until stop is confirmed.
  for(const running of [false,true]){
   const h=harness(),root=h.document.getElementById("liveLocationRecovery");
   if(running)await h.api.start();
   const row={share_id:uuid,recipient_id:peer,expires_at:"1970-01-01T01:00:00Z"};
   h.responses.set("recover",async()=>[row]);
   await h.api.recover();
   h.responses.set("stop_live_location",async()=>{throw Error("Offline");});
   await root.querySelector(".card").children[1].onclick();
   check(root.querySelector(".card").children[0].textContent.includes("not confirmed"),"Initial failed stop is visible");
   await h.api.recover();
   const card=root.querySelector(".card");
   check(!!card&&card.children[0].textContent.includes("not confirmed")&&!card.children[1].disabled,"Recovery retains unconfirmed stop warning and retry: "+running);
   check(!h.watch(),"A failed stop never restarts local GPS: "+running);
   h.responses.set("stop_live_location",async()=>false);
   await card.children[1].onclick();
   check(!root.querySelector(".card"),"Confirmed retry removes recovery card: "+running);
  }
 }
 {
  const h=harness(),d=deferred();await h.api.start();
  h.responses.set("update_live_location_v2",()=>d.promise);
  const pending=h.watch().success(h.pos());await flush();
  const call=h.calls.find(x=>x.key==="update_live_location_v2");
  check(call.canSend(),"Fresh GPS fix allowed before transport refresh");
  h.advance(15001);
  check(!call.canSend(),"GPS fix that ages during token refresh cannot be sent");
  d.resolve(true);await pending;
  check(!!h.watch(),"Stale fix does not revoke the active grant");
  h.responses.set("update_live_location_v2",async()=>true);
  await h.watch().success(h.pos());
  check(h.calls.filter(x=>x.key==="update_live_location_v2").length===2,"Fresh fix after delayed transport can be sent");
 }
 for(const precise of [false,true]){
  const h=harness(),d=deferred();
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();h.advance(10000);h.elapse(10000);
  h.responses.set("update_live_location_v2",()=>d.promise);
  const pending=h.watch().success({...h.pos(),timestamp:100000});await flush();
  const call=h.calls.find(x=>x.key==="update_live_location_v2");
  h.elapse(4999);check(call.canSend(),"Previously aged fix can dispatch within its remaining monotonic freshness budget");
  h.elapse(2);check(!call.canSend(),"Frozen wall clock cannot extend the remaining sample freshness budget");
  d.reject(Error("Stale request"));await pending;
  check(!!h.watch(),"A stale queued sample must not end the active grant");
 }
 {
  // A queued watch callback and its transport may outlive tab visibility.
  for(const precise of [false,true]){
   const h=harness(),d=deferred();
   if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
   const route="update_live_location_v2";
   h.responses.set(route,()=>d.promise);await h.api.start();
   h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:new Date(h.api.state().share.expires).toISOString()}]);
   h.document.hidden=true;await h.watch().success(h.pos());
   check(!h.calls.some(x=>x.key===route),"Hidden watch callback must not transmit");
   h.document.hidden=false;const pending=h.watch().success(h.pos());await flush();
   const req=h.calls.find(x=>x.key===route);check(req.canSend(),"Visible watch callback can dispatch");
   h.document.hidden=true;check(!req.canSend(),"Hidden watch transport must not dispatch before visibility event");
   h.handlers.visibilitychange();h.document.hidden=false;h.handlers.visibilitychange();
   check(!req.canSend(),"Watch transport queued before hide cannot resume after foregrounding");
   d.resolve(false);await pending;
   check(!!h.watch()&&!!h.api.state().share,"Obsolete watch response must not revoke consented share");
   h.responses.set(route,async()=>true);await flush();await h.watch().success(h.pos());
   check(h.calls.filter(x=>x.key===route).length===2,"Fresh foreground watch fix can transmit without stale throttle");
   await h.api.stop();
  }
 }
 {
  // A recent cached sample from before invitation acknowledgement is not consented.
  for(const precise of [false,true]){
   const h=harness(),d=deferred();
   if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
   const route="update_live_location_v2";
   h.responses.set(route,async()=>true);h.responses.set("direct_messages",()=>d.promise);
   const pending=h.api.start();await flush();const cached=h.pos();h.advance(1000);
   check(!h.watch(),"No collection while invitation awaits acknowledgement");
   d.resolve(null);await pending;
   check(h.watch()?.options.maximumAge===0,"New grant requests an uncached fix");
   await h.watch().success(cached);
   check(!h.calls.some(x=>x.key===route),"Pre-acknowledgement sample never transmits: precise="+precise);
   check(!!h.watch()&&!!h.api.state().share,"Rejecting old sample preserves grant");
   await h.watch().success(h.pos());
   check(h.calls.filter(x=>x.key===route).length===1,"Fresh post-acknowledgement fix transmits");
   await h.api.stop();
  }
 }
 {
  // The browser may deliver a cached/queued position only after foregrounding
  // or reconnecting; dispatch epochs alone cannot identify its acquisition time.
  for(const precise of [false,true])for(const transition of ["visibility","network"]){
   const h=harness();
   if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
   const route="update_live_location_v2";
   h.responses.set(route,async()=>true);await h.api.start();
   h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:new Date(h.api.state().share.expires).toISOString()}]);
   h.advance(1000);
   if(transition==="visibility"){h.document.hidden=true;h.handlers.visibilitychange();}
   else{h.navigator.onLine=false;h.handlers.offline();}
   const cached=h.pos();h.advance(1000);
   if(transition==="visibility"){h.document.hidden=false;h.handlers.visibilitychange();}
   else{h.navigator.onLine=true;h.handlers.online();}
   await flush();await h.watch().success(cached);
   check(!h.calls.some(x=>x.key===route),"Cached pre-resume position must not transmit: "+transition+" precise="+precise);
   check(!!h.watch()&&!!h.api.state().share,"Rejecting a cached position preserves consent");
   await h.watch().success(h.pos());
   check(h.calls.filter(x=>x.key===route).length===1,"Newly acquired position transmits after resume");
   await h.api.stop();
  }
 }
 // An authoritative authentication/authorization denial for a current
 // coordinate write retires acquisition immediately. No implicit restart.
 for(const precise of [false,true])for(const status of [401,403])for(const stopFails of [false,true]){
  const h=harness();
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();const oldWatch=h.watch();
  h.responses.set("update_live_location_v2",async()=>{throw Object.assign(Error("Denied"),{status});});
  if(stopFails)h.responses.set("stop_live_location",async()=>{throw Object.assign(Error("Denied"),{status});});
  await oldWatch.success(h.pos());await flush();
  const context=" HTTP "+status+" precise="+precise+" stopFails="+stopFails;
  check(!h.watch()&&![...h.timers.values()].some(t=>t.ms===30000),"Current GPS authorization denial retires watch and heartbeat:"+context);
  check(h.calls.filter(c=>c.key==="stop_live_location").length===1,"Denial attempts exact grant revocation once:"+context);
  h.advance(30000);h.elapse(30000);await oldWatch.success(h.pos());await flush();
  check(h.calls.filter(c=>c.key==="update_live_location_v2").length===1,"Queued position cannot transmit after denial:"+context);
  if(stopFails){
   check(h.api.state().share?.stopRequested&&h.api.state().startDisabled&&!h.api.state().stopDisabled&&h.api.state().status.includes("not confirmed"),"Unconfirmed revoke is retryable without sampling:"+context);
   h.responses.set("stop_live_location",async()=>true);check(await h.api.stop(),"Confirmed retry after authorization recovery:"+context);
  }
  check(!h.api.state().share&&!h.api.state().startDisabled&&h.api.state().stopDisabled,"Only fresh explicit start after confirmed stop:"+context);
 }
 {
  const h=harness();await h.api.start();
  h.responses.set("update_live_location_v2",async()=>{throw Object.assign(Error("Transient failure"),{status:500});});
  await h.watch().success(h.pos());await flush();
  check(!!h.watch()&&!h.calls.some(c=>c.key==="stop_live_location"),"Non-authorization server error remains retryable");
  h.responses.set("update_live_location_v2",async()=>true);
  await h.watch().success(h.pos());await flush();
  check(h.calls.filter(c=>c.key==="update_live_location_v2").length===2,"Transient error permits fresh coordinate retry");
  await h.api.stop();
 }
 for(const status of [401,403]){
  const h=harness(),late=deferred();await h.api.start();
  h.responses.set("update_live_location_v2",()=>late.promise);
  const old=h.watch().success(h.pos());await flush();
  h.api.reset("bob");h.api.reset("alice");await h.api.start();
  late.reject(Object.assign(Error("Obsolete denial"),{status}));await old;await flush();
  check(!!h.watch()&&!!h.api.state().share&&!h.calls.some(c=>c.key==="stop_live_location"),"Obsolete account-context denial cannot revoke replacement grant");
  await h.api.stop();
 }
 // Rate limits measure elapsed time, not the user-adjustable system clock.
 for(const precise of [false,true]){
  const h=harness();
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();h.advance(20000);h.elapse(20000);
  const count=()=>h.calls.filter(x=>x.key==="update_live_location_v2").length;
  await h.watch().success(h.pos());check(count()===1,"First valid sample is not throttled");
  h.advance(60000);await h.watch().success(h.pos());
  check(count()===1,"Forward wall-clock adjustment cannot bypass the 10-second throttle");
  h.advance(-65000);h.elapse(9999);await h.watch().success(h.pos());
  check(count()===1,"Backward wall-clock adjustment does not shorten elapsed throttle");
  h.elapse(1);await h.watch().success(h.pos());
  check(count()===2,"Fresh sample after elapsed throttle is not blocked by backward clock");
  h.elapse(29999);h.fire(30000);
  check(h.fixes.length===0,"Heartbeat waits for its monotonic 30-second budget");
  h.elapse(1);h.fire(30000);
  check(h.fixes.length===1,"Heartbeat is not stalled by a frozen or backward wall clock");
  h.fixes[0].success(h.pos());await flush();
  check(count()===3,"Heartbeat can update after elapsed budget");
  await h.api.stop();
 }
 {
  const h=harness();await h.api.start();await h.watch().success(h.pos());h.advance(30000);h.elapse(30000);h.fire(30000);
  check(h.fixes.length===1&&h.fixes[0].options.maximumAge===0,"Stationary foreground share requests a fresh heartbeat");
  h.fixes[0].success(h.pos());await flush();
  check(h.calls.filter(x=>x.key==="update_live_location_v2").length===2,"Stationary heartbeat updates server");
  h.advance(20000);h.elapse(20000);await h.watch().success(h.pos());h.advance(10000);h.elapse(10000);h.fire(30000);
  check(h.fixes.length===1,"Recent watch fix suppresses redundant heartbeat");
  await h.api.stop();check(![...h.timers.values()].some(t=>t.ms===30000),"Stopping clears heartbeat timer");
 }
 {
  const h=harness();await h.api.start();h.document.hidden=true;h.advance(30000);h.fire(30000);
  check(h.fixes.length===0,"Hidden share does not request heartbeat");
  h.document.hidden=false;h.navigator.onLine=false;h.advance(30000);h.fire(30000);
  check(h.fixes.length===0,"Offline share does not request heartbeat");
  h.navigator.onLine=true;h.advance(30000);h.fire(30000);
  check(h.fixes.length===1,"Foreground online share resumes heartbeat");
  h.advance(14999);h.fire(30000);check(h.fixes.length===1,"Pending heartbeat is not duplicated within its wall budget");
  h.navigator.onLine=false;h.handlers.offline();h.navigator.onLine=true;
  h.fixes[0].success(h.pos());await flush();
  check(!h.calls.some(x=>x.key==="update_live_location_v2"),"Pre-outage heartbeat callback cannot transmit after reconnect");
  h.advance(30000);h.fire(30000);check(h.fixes.length===2,"A new heartbeat can follow the rejected callback");
  await h.api.stop();h.fixes[1].success(h.pos());await flush();
  check(!h.calls.some(x=>x.key==="update_live_location_v2"),"Stopped share rejects late heartbeat");
 }
 {
  for(const denial of [false,true]){
   const h=harness();await h.api.start();h.responses.set("recover",async()=>[{share_id:uuid,recipient_id:peer,expires_at:new Date(h.api.state().share.expires).toISOString()}]);
   h.advance(30000);h.fire(30000);
   check(h.fixes.length===1,"Heartbeat is pending before backgrounding");
   h.document.hidden=true;h.handlers.visibilitychange();h.document.hidden=false;h.handlers.visibilitychange();
   if(denial)h.fixes[0].error({code:1});else h.fixes[0].success(h.pos());
   await flush();
   check(!h.calls.some(x=>x.key==="update_live_location_v2"||x.key==="stop_live_location"),"Obsolete heartbeat cannot send a fix or revoke after backgrounding");
   check(!!h.watch(),"Consent survives obsolete heartbeat result");
   h.advance(30000);h.fire(30000);
   check(h.fixes.length===2,"Fresh heartbeat is available on return to foreground");
   h.fixes[1].success(h.pos());await flush();
   check(h.calls.filter(x=>x.key==="update_live_location_v2").length===1,"Fresh heartbeat transmits normally");
  }
 }
 {
  for(const clock of ['elapsed','wall'])for(const denial of [false,true]){
   const h=harness();await h.api.start();h.advance(30000);h.fire(30000);
   if(clock==='wall')h.advance(15000);else h.elapse(15000);
   if(denial)h.fixes[0].error({code:1});else h.fixes[0].success(h.pos());
   await flush();
   check(!!h.watch()&&!h.calls.some(x=>x.key==="update_live_location_v2"||x.key==="stop_live_location"),"Expired heartbeat result cannot transmit or revoke");
   h.advance(30000);h.fire(30000);
   check(h.fixes.length===2,"Expired heartbeat does not suppress later sampling");
   h.fixes[1].success(h.pos());await flush();
   check(h.calls.filter(x=>x.key==="update_live_location_v2").length===1,"Replacement heartbeat transmits fresh fix");
   await h.api.stop();
  }
 }
 {
  for(const clock of ['both','wall']){
  const h=harness();await h.api.start();h.advance(30000);h.fire(30000);
  h.advance(30000);if(clock==='both')h.elapse(30000);h.fire(30000);
  check(h.fixes.length===2,"Missing callback cannot stall heartbeat indefinitely");
  h.fixes[0].success(h.pos());h.fixes[0].error({code:1});await flush();
  check(!!h.watch()&&!h.calls.some(x=>x.key==="update_live_location_v2"||x.key==="stop_live_location"),"Superseded callback cannot transmit or revoke");
  h.advance(14999);h.fire(30000);
  check(h.fixes.length===2,"Superseded callback cannot clear the pending replacement");
  h.fixes[1].success(h.pos());await flush();
  check(h.calls.filter(x=>x.key==="update_live_location_v2").length===1,"Current heartbeat remains usable");
  await h.api.stop();
  }
 }
 {
  const h=harness();await h.api.start();h.advance(30000);h.fire(30000);
  h.api.reset("bob");h.api.reset("alice");await h.api.start();
  h.fixes[0].success(h.pos());await flush();
  check(!h.calls.some(x=>x.key==="update_live_location_v2"),"Heartbeat callback cannot cross A-B-A session transition");
 }
 {
  const h=harness();await h.api.start();h.advance(30000);h.fire(30000);
  h.fixes[0].error({code:1});await flush();
  check(!h.watch()&&!h.api.state().share,"Heartbeat permission denial stops and revokes sharing");
 }
 // Browser cleanup failures cannot prevent server-side withdrawal or keep
 // queued callbacks authorized. Test with both acquisition precision modes.
 for(const precise of [false,true])for(const kind of ["watch","permission","both"]){
  const h=harness(),p=mockPermission(h,"granted");
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();const stale=h.watch();
  if(kind!=="permission")h.navigator.geolocation.clearWatch=()=>{throw Error("Provider cleanup failed");};
  if(kind!=="watch")p.permission.removeEventListener=()=>{throw Error("Listener cleanup failed");};
  const removed=await h.api.stop();
  check(removed===true&&h.calls.filter(c=>c.key==="stop_live_location").length===1,"Cleanup failure must not prevent server revocation: "+kind);
  check(h.api.state().watch===null&&!h.api.state().share,"Cleanup failure invalidates the local grant and watch");
  const count=h.calls.length;
  await stale.success(h.pos());stale.error({code:1});p.change("denied");await flush();
  check(h.calls.length===count,"Old provider callbacks cannot transmit or revoke after cleanup failure");
 }
 {
  const h=harness();await h.api.start();const stale=h.watch();
  h.navigator.geolocation.clearWatch=()=>{throw Error("Provider cleanup failed");};
  h.responses.set("stop_live_location",async()=>{throw Error("Network unavailable");});
  check(await h.api.stop()===false,"Failed server withdrawal remains unconfirmed after provider failure");
  check(h.api.state().watch===null&&h.api.state().share.stopRequested&&!h.api.state().stopDisabled,"Retry remains available; local sampling stays stopped");
  const count=h.calls.length;await stale.success(h.pos());
  check(h.calls.length===count,"No queued position can transmit while stop awaits retry");
  h.responses.set("stop_live_location",async()=>true);
  check(await h.api.stop()===true&&!h.api.state().share,"Explicit retry confirms server withdrawal");
 }
 // A failed preview teardown cannot prevent withdrawal or leave sibling
 // cards open. The fallback removes the affected card, including map/link.
 for(const mode of ["approximate","precise","recovered"]){
  const h=harness();
  if(mode==="precise"){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  if(mode!=="recovered")await h.api.start();
  let detached=0,closed=0,unrelated=0;
  h.document.querySelectorAll=()=>[
   {dataset:{liveShare:uuid},_closeLocation(){throw Error("Preview cleanup failed");},closest:()=>({remove(){detached++;}})},
   {dataset:{liveShare:uuid},_closeLocation(){closed++;}},
   {dataset:{liveShare:peer},_closeLocation(){unrelated++;}}
  ];
  const pending=deferred();h.responses.set("stop_live_location",()=>pending.promise);
  const stopped=mode==="recovered"?h.api.requestRecoveredLiveStop(uuid,"alice"):h.api.stop();
  await flush();
  check(detached===1&&closed===1&&unrelated===0,"Broken preview removed; matching sibling closed before stop: "+mode);
  check(h.calls.filter(c=>c.key==="stop_live_location").length===1,"Preview failure cannot prevent withdrawal: "+mode);
  pending.resolve(true);await stopped;
  check(!h.api.state().share&&h.api.state().recovered===0,"Server withdrawal confirmed after preview failure: "+mode);
 }
 // Timely transient heartbeat errors must be visible, but stale acquisition
 // errors must not overwrite a newer successful or failed GPS write.
 for(const precise of [false,true])for(const kind of ["unavailable","timeout","throw","newer-success","newer-failure","newer-pending","obsolete"]){
  const h=harness();
  if(precise){choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);}
  await h.api.start();await h.watch().success(h.pos());
  const recipient=h.document.getElementById("messageRecipient");
  recipient.value="another";recipient.dispatchEvent({type:"change"});
  h.advance(30000);h.elapse(30000);
  if(kind==="throw")h.navigator.geolocation.getCurrentPosition=()=>{throw Error("GPS provider unavailable");};
  h.fire(30000);
  let before=h.api.state().status;
  const newer=deferred();
  let pending;
  if(kind.startsWith("newer-")){
   if(kind==="newer-failure")h.responses.set("update_live_location_v2",async()=>{throw Error("Transport failed");});
   if(kind==="newer-pending")h.responses.set("update_live_location_v2",()=>newer.promise);
   pending=h.watch().success(h.pos());await flush();
   if(kind!=="newer-pending")await pending;
   before=h.api.state().status;
  }
  if(kind==="obsolete"){h.elapse(15000);before=h.api.state().status;}
  if(kind!=="throw")h.fixes[0].error({code:kind==="timeout"?3:2});
  await flush();
  if(["unavailable","timeout","throw"].includes(kind)){
   check(h.api.state().status.includes("GPS temporarily unavailable"),"Heartbeat acquisition failure must be visible: "+kind+" precise="+precise);
   check(h.api.state().status.includes("previously selected contact"),"Heartbeat warning preserves original recipient context");
  }else check(h.api.state().status===before,"Obsolete heartbeat error preserves newer status: "+kind);
  check(!!h.watch()&&!h.calls.some(c=>c.key==="stop_live_location"),"Transient heartbeat error does not revoke grant");
  if(kind==="newer-pending"){newer.resolve(true);await pending;}
  await h.api.stop();
 }
 {
  const h=harness(),d=deferred();await h.api.start();h.advance(30000);h.fire(30000);
  h.responses.set("update_live_location_v2",()=>d.promise);h.fixes[0].success(h.pos());await flush();
  const req=h.calls.find(x=>x.key==="update_live_location_v2");check(req.canSend(),"Foreground heartbeat can reach transport");
  h.document.hidden=true;check(!req.canSend(),"Heartbeat queued during refresh cannot transmit while hidden");
  d.resolve(true);await flush();
  check(!!h.watch(),"Hidden heartbeat does not revoke a consented share");
 }
 {
  const h=harness();await h.api.start();const stale=[...h.timers.values()].find(t=>t.ms===30000);
  h.api.reset("bob");h.api.reset("alice");await h.api.start();
  stale.fn();h.advance(30000);h.fire(30000);
  check(h.fixes.length===1,"Stale heartbeat timer cannot clobber new share timer");
  await h.api.stop();check(![...h.timers.values()].some(t=>t.ms===30000),"New heartbeat timer remains cancellable");
 }

 {
  const h=harness(),d=deferred();h.responses.set("start_live_location",()=>d.promise);
  const pending=h.api.start();await flush();h.api.block(peer);h.api.unblock();d.resolve(uuid);await pending;
  check(!h.watch()&&!h.api.state().share,"Block during pending start permanently invalidates that consent even after unblock");
  check(h.calls.some(x=>x.key==="stop_live_location"),"Confirmed grant after block is revoked");
  check(!h.calls.some(x=>x.key==="direct_messages"||x.key==="update_live_location_v2"),"Blocked start sends no invitation or GPS");
 }
 {
  const h=harness();await h.api.start();const d=deferred();h.responses.set("update_live_location_v2",()=>d.promise);
  const pending=h.watch().success(h.pos());await flush();const call=h.calls.find(x=>x.key==="update_live_location_v2");
  h.api.block(peer);check(!h.watch()&&!call.canSend(),"Confirmed block immediately clears watch and invalidates queued coordinates");
  await flush();h.api.unblock();d.resolve(true);await pending;
  check(!h.api.state().share&&!h.watch()&&h.calls.some(x=>x.key==="stop_live_location"),"Unblock and late GPS response cannot revive old share");
 }
 {
  const h=harness();await h.api.start();h.api.block("other");await flush();
  check(h.watch()&&h.api.state().share,"Unrelated block does not stop GPS");
  h.api.setBlocked(peer);await h.watch().success(h.pos());
  check(!h.calls.some(x=>x.key==="update_live_location_v2"),"Watch independently rejects a known blocked recipient");
 }
 {
  const h=harness();await h.api.start();const d=deferred();h.responses.set("update_live_location_v2",()=>d.promise);
  const pending=h.watch().success(h.pos());await flush();const call=h.calls.find(x=>x.key==="update_live_location_v2");
  h.api.setLogout();check(!call.canSend(),"Watch transport rejects during logout");
  d.resolve(true);await pending;
 }
 const handler=html.slice(html.indexOf('document.getElementById("blockContact").addEventListener("click"'),html.indexOf("let chatReadObserver=null;"));
 check(handler.includes("observeLiveBlock(id);")&&handler.includes("closeChatLocations();")&&
  handler.indexOf("observeLiveBlock(id);")<handler.indexOf("await ")&&handler.indexOf("closeChatLocations();")<handler.indexOf("await "),
  "Local block stops GPS and closes recipient map before any await");
 check(/for\s*\(const id of blockedIds\)\s*\{?\s*observeLiveBlock\(id\);/.test(html),"Block reload also invalidates active and pending shares");
 check(/for\s*\(const id of blockedIds\)\s*\{\s*observeLiveBlock\(id\);\s*retireActivityHistoryForMember\(id\);\s*\}/.test(html),"Discovered blocks retire member history");
 check(handler.includes("retireActivityHistoryForMember(id);")&&handler.indexOf("retireActivityHistoryForMember(id);")<handler.indexOf("await "),"Block intent retires history before waiting");
 {
  const h=harness();await h.api.start();const fix=h.watch().success;
  h.responses.set("stop_live_location",async()=>{throw Error("page frozen");});
  h.handlers.pagehide({persisted:true});await flush();
  check(!h.watch()&&h.api.state().share?.stopRequested,"Pagehide stops collection immediately, even when server stop fails");
  await fix(h.pos());check(!h.calls.some(x=>x.key==="update_live_location_v2"),"A queued GPS fix cannot be sent after pagehide");
  h.responses.set("stop_live_location",async()=>true);
  h.handlers.pageshow({persisted:true});await flush();
  check(!h.watch()&&!h.api.state().share,"BFCache restoration retries the unconfirmed stop without restarting GPS");
  check(h.calls.filter(x=>x.key==="stop_live_location").length===2,"Restoration retries precisely the previous grant");
 }
 {
  const h=harness(),d=deferred();h.responses.set("start_live_location",()=>d.promise);
  const pending=h.api.start();await flush();
  h.handlers.pagehide({persisted:true});
  check(h.api.state().start.cancelled,"Pagehide cancels a pending start");
  d.resolve(uuid);await pending;
  check(!h.watch()&&!h.calls.some(x=>x.key==="direct_messages"||x.key==="update_live_location_v2"),"Late grant after pagehide cannot send an invitation or collect GPS");
  check(h.calls.some(x=>x.key==="stop_live_location"&&JSON.parse(x.options.body).share===uuid),"Late acknowledged grant is revoked by ID");
 }
 {
  const h=harness(),d=deferred(),root=h.document.getElementById("liveLocationRecovery");
  h.responses.set("recover",()=>d.promise);
  const pending=h.api.recover();await flush();const old=h.calls.at(-1);
  h.handlers.pagehide({persisted:true});
  check(!old.canSend(),"Pagehide invalidates the old recovery read");
  h.responses.set("recover",async()=>[]);
  h.handlers.pageshow({persisted:true});await flush();
  d.resolve([{share_id:uuid,recipient_id:peer,expires_at:"1970-01-01T01:00:00Z"}]);await pending;await flush();
  check(!root.querySelector(".card"),"A stale pre-navigation recovery cannot render after BFCache restoration");
  check(!h.watch(),"Restored page never automatically starts GPS");
 }
 {
  const h=harness();h.handlers.pageshow({persisted:false});await flush();
  check(!h.calls.length,"Ordinary initial pageshow does not duplicate recovery");
 }
 {
  const h=harness();await h.api.start();await h.watch().success(h.pos());
  const payload=JSON.parse(h.calls.find(x=>x.key==="update_live_location_v2").options.body);
  check(payload.lat!==48&&payload.lon!==11&&payload.accuracy===1000&&payload.expected_revision===0,"Default approximate fix is coarsened and revision-bound before network transport");
  check(!h.calls.some(x=>x.key==="set_live_location_precision"||x.key==="update_live_location"),"Default never opts into precise mode");
  check(Math.abs(payload.lat-48)<0.005&&Math.abs(payload.lon-11)<0.008,"Approximate fix remains within about one cell");
 }
 {
  const h=harness();await h.api.start();
  h.responses.set("update_live_location_v2",async()=>false);
  await h.watch().success(h.pos());
  check(!h.watch()&&!h.api.state().share,"Server rejection of approximate consent revision stops sharing");
  check(h.calls.some(x=>x.key==="stop_live_location")&&!h.calls.some(x=>x.key==="update_live_location"),"Rejected revision never falls back to legacy write");
 }
 {
  const h=harness();await h.api.start();
  h.responses.set("update_live_location_v2",async()=>{throw Error("RPC unavailable");});
  await h.watch().success(h.pos());
  check(!h.calls.some(x=>x.key==="update_live_location"),"Missing versioned RPC never falls back to legacy write");
  check(await h.api.stop(),"Failed transport leaves explicit stop available");
 }
 {
  const h=harness();choosePrecise(h);
  const consent=deferred();h.responses.set("set_live_location_precision",()=>consent.promise);
  h.responses.set("update_live_location_v2",async()=>true);
  const pending=h.api.start();await flush();
  check(!h.watch()&&!h.calls.some(x=>x.key==="direct_messages"),"Precise permission must be confirmed before invitation or collection");
  const request=JSON.parse(h.calls.find(x=>x.key==="set_live_location_precision").options.body);
  check(request.precise===true&&request.expected_revision===0,"Precise opt-in uses initial consent revision");
  consent.resolve(true);await pending;
  check(!h.document.getElementById("liveLocationPrecise").checked&&h.watch(),"Precise checkbox is one-shot and confirmed share starts");
  await h.watch().success(h.pos());
  const fix=JSON.parse(h.calls.find(x=>x.key==="update_live_location_v2").options.body);
  check(fix.lat===48&&fix.lon===11&&fix.accuracy===4&&fix.expected_revision===1,"Precise fix uses exact coordinates and confirmed epoch");
  const late=deferred();h.responses.set("update_live_location_v2",()=>late.promise);h.advance(10000);h.elapse(10000);
  const oldFix=h.watch().success(h.pos());await flush();const old=h.calls.at(-1);
  h.responses.set("set_live_location_precision",async()=>true);
  const previousWatch=h.watch();
  check(previousWatch.options.enableHighAccuracy===true,"Precise consent requests high accuracy");
  const retired=[];
  h.document.querySelectorAll=()=>[uuid,peer,uuid.toUpperCase()].map(id=>({
   dataset:{liveShare:id},_closeLocation:()=>retired.push(id)
  }));
  const downgradeAck=deferred();h.responses.set("set_live_location_precision",()=>downgradeAck.promise);
  const downgrade=h.document.getElementById("liveLocationDowngrade").onclick();await flush();
  check(retired.join()===uuid+","+uuid.toUpperCase(),"Downgrade immediately closes only matching local previews, including duplicate invitations");
  check(!h.watch(),"Downgrade pauses high-accuracy watch before acknowledgement");
  check(!old.canSend(),"Downgrade invalidates old precise transport");
  h.advance(1000);const preAck=h.pos();h.advance(1000);
  downgradeAck.resolve(true);check(await downgrade,"Precise sharing can be downgraded");
  check(h.watch()?.options.enableHighAccuracy===false&&h.watch()?.options.maximumAge===0,"Confirmed downgrade starts a fresh low-accuracy watch");
  check(h.watch()!==previousWatch,"Old watcher is replaced");
  check([...h.timers.values()].filter(x=>x.ms===30000).length===1,"Downgrade leaves exactly one heartbeat timer");
  previousWatch.error({code:1});
  await previousWatch.success(h.pos());
  check(h.watch()&&!h.calls.some(x=>x.key==="stop_live_location"),"Queued old watcher errors cannot revoke the downgraded share");
  late.resolve(false);await oldFix;
  check(h.watch()&&h.api.state().share.precision==="approximate","Old precise response cannot revoke successful downgrade");
  h.advance(10000);h.elapse(10000);
  const priorWrites=h.calls.filter(x=>x.key==="update_live_location_v2").length;
  await previousWatch.success(h.pos());
  check(h.calls.filter(x=>x.key==="update_live_location_v2").length===priorWrites,"Queued retired watch sample cannot transmit even after old request settles");
  await h.watch().success(preAck);
  check(h.calls.filter(x=>x.key==="update_live_location_v2").length===priorWrites,"Pre-acknowledgement sample is rejected after downgrade");
  h.responses.set("update_live_location_v2",async()=>true);
  await h.watch().success(h.pos());
  check(h.calls.filter(x=>x.key==="update_live_location_v2").length===priorWrites+1,"Fresh downgraded sample reaches versioned RPC");
  const downgraded=JSON.parse(h.calls.filter(x=>x.key==="update_live_location_v2").at(-1).options.body);
  check(downgraded.lat!==48&&downgraded.accuracy===1000&&downgraded.expected_revision===2,"After downgrade subsequent network samples are approximate and revision-bound");
 }
 {
  const h=harness();choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);await h.api.start();
  const ack=deferred();h.responses.set("set_live_location_precision",()=>ack.promise);
  const pending=h.document.getElementById("liveLocationDowngrade").onclick();await flush();
  check(!h.watch(),"Sampling paused during downgrade");
  check(await h.api.stop(),"Explicit stop remains available during downgrade");
  ack.resolve(true);check(!await pending&&!h.watch()&&!h.api.state().share,"Late downgrade acknowledgement cannot restart a stopped grant");
 }
 // A downgrade requested after foreground/reconnect begins is still allowed
 // to clear precise server data, but cannot restart sampling from that ack.
 for(const transition of ["foreground","reconnect"])for(const completed of [false,true]){
  const h=harness();choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);await h.api.start();
  const recovery=deferred();h.responses.set("recover",()=>recovery.promise);
  if(transition==="foreground"){h.document.hidden=true;h.handlers.visibilitychange();h.document.hidden=false;h.handlers.visibilitychange();}
  else{h.navigator.onLine=false;h.handlers.offline();h.navigator.onLine=true;h.handlers.online();}
  await flush();check(h.api.state().share.awaitingRecovery,"Resume authorization pending before downgrade");
  const ack=deferred();h.responses.set("set_live_location_precision",()=>ack.promise);
  const pending=h.document.getElementById("liveLocationDowngrade").onclick();await flush();
  check(!h.watch(),"Downgrade during recovery stops precise acquisition");
  const rows=[{share_id:uuid,recipient_id:peer,expires_at:new Date(h.api.state().share.expires).toISOString()}];
  if(completed){recovery.resolve(rows);await flush();}
  ack.resolve(true);
  check(!await pending&&!h.watch()&&!h.api.state().share,"Downgrade cannot resume from pre-existing recovery: "+transition+" completed="+completed);
  check(h.calls.some(c=>c.key==="stop_live_location"),"Interrupted downgrade revokes the grant");
  if(!completed){recovery.resolve(rows);await flush();}
  check(!h.watch()&&!h.api.state().share&&!h.calls.some(c=>c.key==="update_live_location_v2"),"Late recovery cannot restore interrupted downgrade");
 }
 for(const transition of ["hidden","foreground during downgrade","foreground with completed recovery","watch failure"]){
  const h=harness();choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);await h.api.start();
  const ack=deferred();h.responses.set("set_live_location_precision",()=>ack.promise);
  const pending=h.document.getElementById("liveLocationDowngrade").onclick();await flush();
  const recovery=deferred();
  if(transition!=="watch failure"){
   h.responses.set("recover",()=>recovery.promise);
   h.document.hidden=true;h.handlers.visibilitychange();
   if(transition!=="hidden"){h.document.hidden=false;h.handlers.visibilitychange();await flush();}
   if(transition==="foreground with completed recovery"){
    recovery.resolve([{share_id:uuid,recipient_id:peer,expires_at:new Date(h.api.state().share.expires).toISOString()}]);await flush();
   }
  }else h.navigator.geolocation.watchPosition=()=>{throw Error("Watch unavailable");};
  ack.resolve(true);
  check(!await pending&&!h.watch()&&!h.api.state().share,"Downgrade fails closed if sampling cannot safely resume: "+transition);
  check(h.calls.some(x=>x.key==="stop_live_location"),"Failed resume revokes server share: "+transition);
  if(transition==="foreground during downgrade"){
   recovery.resolve([{share_id:uuid,recipient_id:peer,expires_at:new Date(100000+15*60000).toISOString()}]);await flush();
   check(!h.watch()&&!h.api.state().share&&!h.calls.some(x=>x.key==="update_live_location_v2"),"Late recovery cannot restore sampling after interrupted downgrade");
  }
 }
 {
  const h=harness();choosePrecise(h);
  h.responses.set("set_live_location_precision",async()=>false);await h.api.start();
  check(!h.watch()&&!h.calls.some(x=>x.key==="direct_messages"||x.key==="update_live_location_v2"),"Rejected precise consent never collects or invites");
  check(h.calls.some(x=>x.key==="stop_live_location"),"Rejected precise consent revokes the grant");
 }
 {
  const h=harness();choosePrecise(h);
  h.responses.set("set_live_location_precision",async()=>true);await h.api.start();
  const fix=h.watch().success;h.responses.set("set_live_location_precision",async()=>false);
  check(!await h.document.getElementById("liveLocationDowngrade").onclick(),"Unconfirmed downgrade fails closed");
  await fix(h.pos());check(!h.watch()&&!h.calls.some(x=>x.key==="update_live_location_v2"),"Failed downgrade never resumes precise transmission");
 }
 {
  const h=harness();choosePrecise(h);
  h.responses.set("set_live_location_precision",async()=>true);await h.api.start();
  h.navigator.onLine=false;
  check(!await h.document.getElementById("liveLocationDowngrade").onclick(),"Offline downgrade cannot claim server confirmation");
  check(!h.watch(),"Offline downgrade stops local precise collection immediately");
 }
 {
  const h=harness();choosePrecise(h);h.api.reset("charlie");
  check(!h.document.getElementById("liveLocationPrecise").checked,"Account switch clears precise opt-in");
 }
 {
  // A browser-restored checked property is not a fresh consent action.
  const h=harness();h.document.getElementById("liveLocationPrecise").checked=true;
  await h.api.start();await h.watch().success(h.pos());
  check(!h.calls.some(x=>x.key==="set_live_location_precision"||x.key==="update_live_location"),"Restored checkbox without a change event cannot enable precise sharing");
 }
 for(const change of ["silent recipient","recipient event","hide","offline","pagehide","pageshow"]){
  const h=harness();choosePrecise(h);
  if(change==="silent recipient"||change==="recipient event"){
   const select=h.document.getElementById("messageRecipient");select.value="other";
   if(change==="recipient event")select.dispatchEvent({type:"change"});
  }
  if(change==="hide"){h.document.hidden=true;h.handlers.visibilitychange();h.document.hidden=false;h.handlers.visibilitychange();}
  if(change==="offline"){h.navigator.onLine=false;h.handlers.offline();h.navigator.onLine=true;h.handlers.online();}
  if(change==="pagehide")h.handlers.pagehide({persisted:true});
  if(change==="pageshow")h.handlers.pageshow({persisted:true});
  await flush();
  if(change!=="silent recipient")check(!h.document.getElementById("liveLocationPrecise").checked,"Context transition clears opt-in: "+change);
  await h.api.start();check(!!h.watch(),"A new approximate start is still available: "+change);
  await h.watch().success(h.pos());
  check(!h.calls.some(x=>x.key==="set_live_location_precision"||x.key==="update_live_location"),"Context transition cannot carry precise consent: "+change);
  check(JSON.parse(h.calls.find(x=>x.key==="update_live_location_v2").options.body).accuracy===1000,"New share uses coarsened transport: "+change);
 }
 {
  const h=harness();choosePrecise(h);
  const select=h.document.getElementById("messageRecipient");select.value="other";select.dispatchEvent({type:"change"});
  choosePrecise(h);h.responses.set("set_live_location_precision",async()=>true);await h.api.start();
  check(h.watch()&&h.api.state().share.precision==="precise","Fresh explicit opt-in after recipient change remains possible");
 }
 return checks;
}

const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
console.log('GPS sender regression checks passed:',await runGpsSenderTests(html));

async function runGpsReceiverTests(html){
 const start=html.indexOf("function attachLiveLocationViewer("),end=html.indexOf('window.addEventListener("pagehide",closeChatLocations)',start);
 const hs=html.indexOf("async function boundedLiveRequest("),he=html.indexOf("async function revokeOwnedLiveShare(",hs);
 if(start<0||end<=start||hs<0||he<=hs)throw Error("GPS viewer or bounded request missing");
 const eventStart=html.indexOf("function closeChatLocations(){"),eventEnd=html.indexOf("function stopMessageRefresh(){",eventStart);
 if(eventStart<0||eventEnd<=eventStart)throw Error("GPS viewer lifecycle missing");
 const gridStart=html.indexOf("function approximateLiveFix("),gridEnd=html.indexOf("async function downgradeLivePrecision(",gridStart);
 if(gridStart<0||gridEnd<=gridStart)throw Error("GPS approximation helper missing");
 const grid=html.slice(gridStart,gridEnd);
 const approximate=new Function(grid+"\nreturn approximateLiveFix;")();
 const reattachLine=html.split("\n").find(line=>line.includes('card.querySelector("button[data-live-share]")?.')&&line.includes("Size")||line.includes('card.querySelector("button[data-live-share]")?._resizeLocationMap'));
 if(!reattachLine)throw Error("GPS retained-card layout call missing");
 // The overview scope is independently exercised by chat-race.test.cjs.
 const source=grid+html.slice(hs,he)+html.slice(start,end)+";\nfunction retireConversationOverview(){}\n"+html.slice(eventStart,eventEnd)+"\nfunction reattachLocationCard(card){"+reattachLine+"}";
 let checks=0;const check=(ok,message)=>{checks++;if(!ok)throw Error(message);};
 const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
 const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
 const uuid="12345678-1234-1234-1234-123456789abc";
 const Controller=globalThis.AbortController||class{signal={aborted:false};abort(){this.signal.aborted=true;}};
 function harness(){
  let now=Date.parse("2026-01-01T00:00:00Z"),nextTimer=0,removed=0,mapLoads=0,monotonic=0;let mapResponse=async()=>{},failMapView=false,deferFrames=false,failFrame=false,invalidations=0;const mapped=[],frames=[],tileLayers=[];
  const timers=new Map(),calls=[];
  function el(){return {disabled:false,hidden:false,isConnected:true,dataset:{},style:{},children:[],_text:"",get textContent(){return this._text;},set textContent(v){this._text=v;this.children=[];},replaceChildren(...a){this.children=a;this._text="";},removeAttribute(name){delete this[name];}};}
  const open=el(),body=el(),hideLocation=el(),recipient={value:"bob"},panel={classList:{contains:()=>false}};
  const handlers={},navigator={onLine:true};const resizeListeners=new Set();let mapOptions;
  const cards=[open];
  const document={hidden:false,getElementById(id){return id==="messageRecipient"?recipient:panel;},createElement:el,querySelectorAll(){return cards;}};
  const L={map(div,options){mapOptions=options;return {setView(point){mapped.push(point);if(failMapView)throw Error("Map view failed");return this;},remove(){removed++;},panTo(point){mapped.push(point);},invalidateSize(){invalidations++;if(failFrame)throw Error("Map frame failed");}};},tileLayer(){const layer={getTileUrl(coords){return "https://tile.openstreetmap.org/"+coords.z+"/"+coords.x+"/"+coords.y+".png";},addTo(){}};tileLayers.push(layer);return layer;},marker(point){mapped.push(point);return {addTo(){return this;},setLatLng(next){mapped.push(next);}};}};
  let respond=async()=>[{latitude:48,longitude:11,precision_mode:"precise",precision_revision:1,updated_at:new Date(now).toISOString(),expires_at:new Date(now+60000).toISOString()}];
  const env={document,navigator,open,body,hideLocation,cards,L,window:{L,addEventListener(name,fn){if(name==="resize")resizeListeners.add(fn);else handlers[name]=fn;},removeEventListener(name,fn){if(name==="resize")resizeListeners.delete(fn);}},liveMatch:[null,uuid],AbortController:Controller,now:()=>now,performance:{now:()=>monotonic},uiText:x=>x,loadLocationMapAssets:async()=>{mapLoads++;return mapResponse();},
   setTimeout(fn,ms){let id=++nextTimer;timers.set(id,{fn,ms});return id;},clearTimeout(id){timers.delete(id);},requestAnimationFrame:fn=>deferFrames?frames.push(fn):fn(),
   api:async(path,options,canSend)=>{let item={path,options,canSend};calls.push(item);return await respond(item);}};
  const hooks=new Function("env","const {document,navigator,open,body,hideLocation,cards,L,window,liveMatch,AbortController,setTimeout,clearTimeout,requestAnimationFrame,api,uiText,loadLocationMapAssets,performance}=env;const Date=class extends globalThis.Date{static now(){return env.now();}};let session={user:{id:'alice'},access_token:'token'},liveSessionEpoch=0,logoutInProgress=false,blockedIds=[],pendingLocationBlock=null,lastRenderedConversation='alice:bob',liveShare=null,recoveredLiveStops=new Map(),confirmedLiveStops=new Set(),liveViewerObservations=new Map();\n"+source+"\nattachLiveLocationViewer(open,hideLocation,body,liveMatch[1],'alice','bob');return {read:()=>open.onclick(),chooseMap:()=>body.children.at(-1).onclick(),reattach:()=>reattachLocationCard({querySelector:()=>open}),close:()=>open._closeLocation(),rebuild(){open._closeLocation();attachLiveLocationViewer(open,hideLocation,body,liveMatch[1],'alice','bob');},ledger:()=>liveViewerObservations,second(share=liveMatch[1]){const next=document.createElement(),hide=document.createElement(),content=document.createElement();cards.push(next);attachLiveLocationViewer(next,hide,content,share,'alice','bob');return {read:()=>next.onclick(),children:()=>content.children,state:()=>({opened:next.dataset.liveOpened,map:next._liveMap,text:content.textContent}),chooseMap:()=>content.children.at(-1).onclick()};},pendingStop(id){recoveredLiveStops.set(id,{});},confirmedStop(id){confirmedLiveStops.add(id);recoveredLiveStops.delete(id);},reset(id){session=id?{user:{id}}:null;liveSessionEpoch++;confirmedLiveStops.clear();liveViewerObservations.clear();},renewToken(){session={...session,access_token:'renewed'};},block(){blockedIds=['bob'];},state:()=>({opened:open.dataset.liveOpened,disabled:open.disabled,map:open._liveMap,children:body.children,text:body.textContent})};")(env);
  return {hooks,document,navigator,handlers,recipient,calls,timers,mapped,tileLayers,mapOptions:()=>mapOptions,resizeListeners,resize(){for(const fn of [...resizeListeners])fn();},removed:()=>removed,mapLoads:()=>mapLoads,mapRespond:fn=>mapResponse=fn,failMapView(value){failMapView=value;},deferFrames(){deferFrames=true;},failFrame(){failFrame=true;},invalidations:()=>invalidations,runFrame(){const fn=frames.shift();if(!fn)throw Error("Missing frame");fn();},respond(fn){respond=fn;},row(patch={}){return [{latitude:48,longitude:11,precision_mode:"precise",precision_revision:1,updated_at:new Date(now).toISOString(),expires_at:new Date(now+60000).toISOString(),...patch}];},advance(ms){now+=ms;},elapse(ms){monotonic+=ms;},fire(ms){const entry=[...timers.entries()].find(([,v])=>v.ms===ms);if(!entry)throw Error("Missing timer "+ms);timers.delete(entry[0]);entry[1].fn();}};
 }
 {
  const h=harness();await h.hooks.read();check(!h.hooks.state().map&&h.hooks.state().children.length===3,"Authorized GPS response renders link, not third-party map");check(h.mapLoads()===0,"No external map assets before consent");await h.hooks.chooseMap();check(h.hooks.state().map&&h.mapLoads()===1,"Explicit map consent renders map");
  h.advance(60000);h.fire(60000);check(!h.hooks.state().map&&!h.hooks.state().children.length&&!h.hooks.state().opened,"Expiry removes map and link without network");
  check(h.removed()===1,"Expired map destroyed");
 }
 {
  const h=harness();await h.hooks.read();await h.hooks.chooseMap();
  const second=h.hooks.second();await second.read();await second.chooseMap();
  const firstLink=h.hooks.state().children.find(x=>x.href),secondLink=second.children().find(x=>x.href);
  h.advance(60000);h.fire(60000);
  check(!h.hooks.state().opened&&!second.state().opened&&!h.hooks.state().map&&!second.state().map&&!firstLink.href&&!secondLink.href&&h.removed()===2,"First expiry timer retires all open cards for its grant");
 }
 // Local freshness guards must retire duplicate coordinates, not only
 // the card whose timer or link happens to observe staleness first.
 for(const path of ["wall-link","elapsed-link","timer"]){
  const h=harness(),expires_at="2026-01-01T00:05:00Z",updated_at="2026-01-01T00:00:00Z";
  const old=h.row({expires_at,updated_at});
  h.respond(async()=>old);await h.hooks.read();await h.hooks.chooseMap();
  const second=h.hooks.second();await second.read();await second.chooseMap();
  const firstLink=h.hooks.state().children.find(x=>x.href),secondLink=second.children().find(x=>x.href);
  if(path==="elapsed-link")h.elapse(120000);else h.advance(120000);
  let prevented=false;
  if(path==="timer")h.fire(120000);
  else firstLink.onclick({preventDefault(){prevented=true;}});
  check(path==="timer"||prevented,"Stale link activation is prevented: "+path);
  check(!firstLink.href&&!secondLink.href&&!h.hooks.state().map&&!second.state().map&&!second.state().opened,"Local freshness guard immediately retires sibling coordinates: "+path);
  if(path!=="elapsed-link")h.advance(-120000);
  h.respond(async()=>old);await second.read();
  check(!second.children().length,"Retired cached sample cannot be restored: "+path);
 }
 {
  const h=harness(),expires_at="2026-01-01T00:05:00Z";
  h.respond(async()=>h.row({expires_at}));await h.hooks.read();await h.hooks.chooseMap();
  const older=h.hooks.state().children.find(x=>x.href),second=h.hooks.second();
  h.advance(1000);h.respond(async()=>h.row({expires_at}));await second.read();await second.chooseMap();
  const newer=second.children().find(x=>x.href);
  check(!older.href&&!h.hooks.state().map&&!h.hooks.state().opened,"A newer authorized fix immediately retires older sibling map and link");
  h.advance(119000);older.onclick({preventDefault(){}});
  check(!!newer.href&&!!second.state().map,"Older local guard cannot retire a newer observed fix");
 }
 // A backward wall-clock jump can invalidate the known sample before
 // its monotonic timer fires. Never retire an unobserved future sample.
 for(const path of ["backward-link","backward-read"]){
  const h=harness(),expires_at="2026-01-01T00:05:00Z",updated_at="2026-01-01T00:00:00Z";
  const old=h.row({expires_at,updated_at});
  h.respond(async()=>old);await h.hooks.read();await h.hooks.chooseMap();
  const second=h.hooks.second();await second.read();await second.chooseMap();
  const firstLink=h.hooks.state().children.find(x=>x.href),secondLink=second.children().find(x=>x.href);
  h.advance(-61000);
  if(path==="backward-link"){
   let prevented=false;firstLink.onclick({preventDefault(){prevented=true;}});
   check(prevented,"Future-dated known link cannot navigate");
  }else await h.hooks.read();
  check(!firstLink.href&&!secondLink.href&&!h.hooks.state().map&&!second.state().map,"Clock rollback retires sibling coordinates: "+path);
  h.advance(61000);await second.read();
  check(!second.children().length,"Clock correction cannot resurrect retired known fix: "+path);
  h.advance(1000);h.respond(async()=>h.row({expires_at}));await second.read();
  check(second.children().some(x=>x.href),"A newer valid sample recovers after clock correction: "+path);
 }
 {
  const h=harness(),expires_at="2026-01-01T00:05:00Z",old=h.row({expires_at});
  h.respond(async()=>old);await h.hooks.read();await h.hooks.chooseMap();
  const second=h.hooks.second();await second.read();await second.chooseMap();
  const validLink=second.children().find(x=>x.href);
  h.respond(async()=>h.row({expires_at,updated_at:"2026-01-01T00:02:00Z"}));await h.hooks.read();
  check(!h.hooks.state().children.length&&!!validLink.href&&!!second.state().map,"An unobserved implausible future response cannot retire a different valid sample");
  h.respond(async()=>old);await h.hooks.read();
  check(h.hooks.state().children.some(x=>x.href),"An implausible future response cannot poison the observation ledger");
 }

 // A server mask can identify the exact known measurement even when
 // a receiver clock rollback makes that timestamp appear far in the future.
 {
  const h=harness(),expires_at="2026-01-01T00:05:00Z",updated_at="2026-01-01T00:00:00Z";
  const old=h.row({expires_at,updated_at});
  h.respond(async()=>old);await h.hooks.read();await h.hooks.chooseMap();
  const second=h.hooks.second();await second.read();await second.chooseMap();
  const firstLink=h.hooks.state().children.find(x=>x.href),secondLink=second.children().find(x=>x.href);
  h.advance(-61000);
  h.respond(async()=>h.row({expires_at,updated_at,latitude:null,longitude:null}));await h.hooks.read();
  check(!firstLink.href&&!secondLink.href&&!h.hooks.state().map&&!second.state().map,"Known masked fix retires siblings even after clock rollback");
  h.advance(61000);h.respond(async()=>old);await second.read();
  check(!second.children().length,"Clock correction cannot resurrect a masked known fix");
  h.advance(1000);h.respond(async()=>h.row({expires_at}));await second.read();
  check(second.children().some(x=>x.href),"Newer valid fix recovers after known mask");
 }
 {
  const h=harness(),expires_at="2026-01-01T00:05:00Z",old=h.row({expires_at});
  h.respond(async()=>old);await h.hooks.read();await h.hooks.chooseMap();
  const second=h.hooks.second();await second.read();await second.chooseMap();
  const validLink=second.children().find(x=>x.href);
  h.respond(async()=>h.row({expires_at,updated_at:"2026-01-01T00:02:00Z",latitude:null,longitude:null}));await h.hooks.read();
  check(!h.hooks.state().children.length&&!!validLink.href&&!!second.state().map,"Unknown implausible mask cannot retire a different valid sample");
  h.respond(async()=>old);await h.hooks.read();
  check(h.hooks.state().children.some(x=>x.href),"Unknown mask cannot poison observation ledger");
 }
 // Clicking the current map choice after the deadline must retire the
 // link even when browser expiry timers have not been delivered.
 for(const shift of [60000,-3600000]){
  const h=harness();await h.hooks.read();
  const link=h.hooks.state().children.find(x=>x.href),choice=h.hooks.state().children.at(-1),calls=h.calls.length;
  h.advance(shift);h.elapse(60000);await choice.onclick();
  check(!link.href&&!h.hooks.state().opened&&!h.hooks.state().children.length&&h.hooks.state().text==="Freigabe abgelaufen oder beendet.","Expired map choice retires current coordinates before timer delivery");
  check(h.calls.length===calls&&!h.mapLoads(),"Expired map choice sends no RPC or third-party map request");
 }
 {
  const h=harness();await h.hooks.read();const choice=h.hooks.state().children.at(-1),link=h.hooks.state().children.find(x=>x.href);
  h.recipient.value="carol";await choice.onclick();
  check(!link.href&&!h.hooks.state().opened&&!h.hooks.state().children.length,"Map choice in a changed chat retires prior coordinates");
 }
 {
  const h=harness();await h.hooks.read();const oldChoice=h.hooks.state().children.at(-1);await h.hooks.read();
  const link=h.hooks.state().children.find(x=>x.href),calls=h.calls.length;await oldChoice.onclick();
  check(link.href&&h.hooks.state().opened&&h.calls.length===calls&&!h.mapLoads(),"Detached map choice cannot close or alter newer render");
 }
 {
  const h=harness();h.deferFrames();await h.hooks.read();await h.hooks.chooseMap();
  const link=h.hooks.state().children.find(x=>x.href);
  h.elapse(60000);h.runFrame();
  check(h.invalidations()===0&&!h.hooks.state().map&&!link.href&&!h.hooks.state().opened,"Delayed frame cannot refresh tiles after grant expiry");
 }
 {
  const h=harness();h.deferFrames();h.respond(async()=>h.row({expires_at:"2026-01-01T00:05:00Z"}));
  await h.hooks.read();await h.hooks.chooseMap();h.elapse(120000);h.runFrame();
  check(h.invalidations()===0&&!h.hooks.state().map&&!h.hooks.state().children.length&&h.hooks.state().opened,"Delayed frame retires stale coordinates without ending the grant");
 }
 {
  const h=harness();h.deferFrames();await h.hooks.read();await h.hooks.chooseMap();
  h.document.hidden=true;h.runFrame();
  check(h.invalidations()===0&&!h.hooks.state().map&&!h.hooks.state().opened,"Delayed hidden frame retires the map before lifecycle delivery");
 }
 {
  const h=harness();h.deferFrames();await h.hooks.read();await h.hooks.chooseMap();await h.hooks.read();
  const latest=h.hooks.state().map;h.runFrame();
  check(h.invalidations()===0&&h.hooks.state().map===latest,"Old frame cannot refresh or retire replacement map");
  h.runFrame();check(h.invalidations()===1,"Current fresh frame may update layout");
 }
 {
  const h=harness();h.deferFrames();await h.hooks.read();await h.hooks.chooseMap();h.failFrame();h.runFrame();
  check(!h.hooks.state().map&&!h.hooks.state().children.length&&!h.hooks.state().disabled,"Asynchronous map layout error retires coordinates");
  await h.hooks.read();check(!h.hooks.state().map&&h.hooks.state().children.length===3,"Layout failure requires renewed map consent");
 }
 {
  const h=harness();await h.hooks.read();await h.hooks.chooseMap();
  const link=h.hooks.state().children.find(x=>x.href),before=h.invalidations();
  h.elapse(60000);h.hooks.reattach();
  check(h.invalidations()===before&&!h.hooks.state().map&&!link.href&&!h.hooks.state().opened,"Retained card cannot refresh expired grant during chat redraw");
 }
 {
  const h=harness();h.respond(async()=>h.row({expires_at:"2026-01-01T00:05:00Z"}));
  await h.hooks.read();await h.hooks.chooseMap();
  const link=h.hooks.state().children.find(x=>x.href),before=h.invalidations();
  h.elapse(120000);h.hooks.reattach();
  check(h.invalidations()===before&&!h.hooks.state().map&&!link.href&&h.hooks.state().opened,"Retained card cannot refresh stale fix during chat redraw");
 }
 {
  const h=harness();await h.hooks.read();await h.hooks.chooseMap();
  const before=h.invalidations();h.hooks.reattach();
  check(h.invalidations()===before+1&&h.hooks.state().map,"Retained authorized fresh map can resize");
  h.failFrame();h.hooks.reattach();
  check(!h.hooks.state().map&&!h.hooks.state().children.length,"Retained-card map layout exception fails closed");
  await h.hooks.read();check(!h.hooks.state().map&&h.hooks.state().children.length===3,"Retained-card layout failure requires renewed consent");
 }
 {
  const h=harness();await h.hooks.read();await h.hooks.chooseMap();
  const before=h.invalidations();h.document.hidden=true;h.hooks.reattach();
  check(h.invalidations()===before&&!h.hooks.state().map&&!h.hooks.state().opened,"Retained card cannot resize in hidden context");
 }
 {
  const h=harness();await h.hooks.read();await h.hooks.chooseMap();
  check(h.mapOptions()?.trackResize===false&&h.resizeListeners.size===1,"Leaflet automatic resize disabled; one guarded listener installed");
  const old=[...h.resizeListeners][0],before=h.invalidations();h.resize();
  check(h.invalidations()===before+1,"Authorized window resize updates map");
  await h.hooks.read();const latest=h.hooks.state().map,count=h.invalidations();
  check(h.resizeListeners.size===1&&!h.resizeListeners.has(old),"Replacing a map removes the old resize listener");
  old();check(h.hooks.state().map===latest&&h.invalidations()===count,"Old window resize callback cannot affect replacement map");
  const link=h.hooks.state().children.find(x=>x.href);
  h.elapse(60000);h.resize();
  check(h.invalidations()===count&&!h.hooks.state().map&&!link.href&&h.resizeListeners.size===0,"Window resize after grant expiry retires map and listener without layout");
 }
 {
  const h=harness();h.respond(async()=>h.row({expires_at:"2026-01-01T00:05:00Z"}));
  await h.hooks.read();await h.hooks.chooseMap();const count=h.invalidations();h.elapse(120000);h.resize();
  check(h.invalidations()===count&&!h.hooks.state().map&&h.resizeListeners.size===0,"Window resize after fix expiry retires stale map");
 }
 {
  const h=harness();await h.hooks.read();await h.hooks.chooseMap();h.hooks.close();
  check(h.resizeListeners.size===0,"Manual close removes window resize listener");
 }
 // Tile URL requests can originate in Leaflet itself, not just our guarded
 // resize callbacks (e.g. user panning or inertia before timer delivery).
 {
  const h=harness();await h.hooks.read();await h.hooks.chooseMap();
  const tiles=h.tileLayers.at(-1),coords={z:16,x:1,y:2},link=h.hooks.state().children.find(x=>x.href);
  check(tiles.getTileUrl(coords)==="https://tile.openstreetmap.org/16/1/2.png","Fresh authorized map permits its tile URL");
  h.elapse(60000);
  check(tiles.getTileUrl(coords).startsWith("data:image/"),"Expired map cannot request a new remote tile before timers fire");
  await flush();
  check(!h.hooks.state().map&&!link.href&&!h.hooks.state().opened,"Expired tile request retires map and link outside Leaflet's tile loop");
 }
 {
  const h=harness();h.respond(async()=>h.row({expires_at:"2026-01-01T00:05:00Z"}));
  await h.hooks.read();await h.hooks.chooseMap();const tiles=h.tileLayers.at(-1);
  h.elapse(120000);
  check(tiles.getTileUrl({z:16,x:1,y:2}).startsWith("data:image/"),"Stale fix cannot request a remote tile");
  await flush();check(!h.hooks.state().map&&h.hooks.state().opened&&!h.hooks.state().children.length,"Stale tile request clears coordinates but keeps grant");
 }
 {
  const h=harness();await h.hooks.read();await h.hooks.chooseMap();const oldTiles=h.tileLayers.at(-1);
  await h.hooks.read();const map=h.hooks.state().map;
  check(oldTiles.getTileUrl({z:16,x:1,y:2}).startsWith("data:image/"),"Detached map cannot request a remote tile");
  await flush();check(h.hooks.state().map===map,"Detached tile callback cannot retire newer map");
  h.navigator.onLine=false;
  check(h.tileLayers.at(-1).getTileUrl({z:16,x:1,y:2}).startsWith("data:image/"),"Offline context cannot request a remote tile");
  await flush();check(!h.hooks.state().map&&!h.hooks.state().opened,"Offline tile request closes current viewer");
 }
 {
  const h=harness();await h.hooks.read();const oldLink=h.hooks.state().children[0];
  h.failMapView(true);await h.hooks.chooseMap();
  check(h.removed()===1,"Partially initialized map must be destroyed on setView failure");
  check(!h.hooks.state().map&&!h.hooks.state().children.length&&!oldLink.href&&!h.hooks.state().disabled,"Failed map initialization retires coordinates and allows retry");
  h.failMapView(false);await h.hooks.read();
  check(!h.hooks.state().map&&h.hooks.state().children.length===3,"Retry requires fresh map consent after initialization failure");
  await h.hooks.chooseMap();check(h.hooks.state().map,"Explicit retry can initialize a new map");
  h.hooks.close();check(h.removed()===2,"Retry map is also destroyed");
 }
 {
  const h=harness();await h.hooks.read();const d=deferred();h.respond(()=>d.promise);const request=h.hooks.read();await flush();
  check(h.hooks.state().disabled,"Pending receiver read disables duplicate fetch");
  h.fire(15000);await request;check(!h.hooks.state().map&&!h.hooks.state().children.length&&!h.hooks.state().disabled,"Receiver timeout clears coordinates and allows retry");
  check(!h.calls.at(-1).canSend(),"Timed out read cannot send after token refresh");d.resolve(h.row());await flush();check(!h.hooks.state().children.length,"Late receiver result cannot restore map");
  h.respond(async()=>h.row());await h.hooks.read();check(h.hooks.state().children.length===3,"Retry after timeout succeeds");
 }
 {
  const h=harness();await h.hooks.read();await h.hooks.chooseMap();
  const d=deferred();h.respond(()=>d.promise);const request=h.hooks.read();await flush();
  h.elapse(15000);
  check(!h.calls.at(-1).canSend(),"Elapsed receiver deadline prevents delayed dispatch before timer delivery");
  d.resolve(h.row());await request;
  check(!h.hooks.state().map&&!h.hooks.state().children.length&&!h.hooks.state().disabled,"Late fresh response cannot republish precise coordinates or map");
  h.respond(async()=>h.row());await h.hooks.read();
  check(h.hooks.state().children.length===3,"A new receiver request after elapsed timeout works");
 }
 {
  const h=harness();await h.hooks.read();h.respond(async()=>[]);await h.hooks.read();check(!h.hooks.state().map&&!h.hooks.state().opened&&!h.hooks.state().children.length,"Server revocation removes displayed location");
  const calls=h.calls.length;h.respond(async()=>h.row());await h.hooks.read();
  check(h.calls.length===calls&&!h.hooks.state().children.length,"A conclusively denied grant cannot reopen in this viewer");
 }
 {
  const h=harness(),expires_at="2026-01-01T00:05:00Z",updated_at="2025-12-31T23:57:59Z";
  h.respond(async()=>h.row({expires_at,updated_at,latitude:null,longitude:null}));await h.hooks.read();
  check(!h.hooks.state().children.length,"Server masked stale fix remains hidden");
  h.advance(-30000);
  h.respond(async()=>h.row({expires_at,updated_at}));await h.hooks.read();
  check(!h.hooks.state().children.length,"A masked fix cannot reappear after receiver wall-clock rollback");
  h.respond(async()=>h.row({expires_at,updated_at:"2025-12-31T23:57:58Z"}));await h.hooks.read();
  check(!h.hooks.state().children.length,"Older snapshot cannot bypass server freshness rejection");
  h.respond(async()=>h.row({expires_at,updated_at:"2025-12-31T23:59:30Z"}));await h.hooks.read();
  check(h.hooks.state().children.length===3,"A strictly newer authorized fix remains usable");

 }
 {
  for(const patch of [
   {latitude:null,longitude:11,updated_at:"2026-01-01T00:00:30Z"},
   {latitude:null,longitude:null,updated_at:"2026-01-01T00:02:00Z"},
   {latitude:null,longitude:null,updated_at:"invalid"}
  ]){
   const h=harness(),expires_at="2026-01-01T00:05:00Z";
   h.respond(async()=>h.row({expires_at}));await h.hooks.read();await h.hooks.chooseMap();
   const oldLink=h.hooks.state().children.find(x=>x.href);
   h.respond(async()=>h.row({expires_at,...patch}));await h.hooks.read();
   check(!h.hooks.state().map&&!h.hooks.state().children.length&&!oldLink.href,"Malformed masked fix retires coordinates and prior link");
   h.respond(async()=>h.row({expires_at,updated_at:"2026-01-01T00:00:01Z"}));await h.hooks.read();
   check(h.hooks.state().children.length===3&&!h.hooks.state().map,"Malformed masked fix must not poison valid recovery or retain map consent");
  }
 }
 {
  const h=harness(),expires_at="2026-01-01T00:05:00Z",updated_at="2026-01-01T00:00:00Z";
  h.respond(async()=>h.row({expires_at,updated_at}));await h.hooks.read();await h.hooks.chooseMap();
  const oldLink=h.hooks.state().children.find(x=>x.href);
  h.respond(async()=>h.row({expires_at,latitude:null,longitude:null,updated_at:null}));await h.hooks.read();
  check(!h.hooks.state().map&&!h.hooks.state().children.length&&!oldLink.href,"Empty reset retires the prior map and link");
  h.respond(async()=>h.row({expires_at,updated_at}));await h.hooks.read();
  check(!h.hooks.state().map&&!h.hooks.state().children.length,"Empty reset must prevent replay of a previously observed fix");
  h.respond(async()=>h.row({expires_at,updated_at:"2026-01-01T00:00:01Z"}));await h.hooks.read();
  check(!h.hooks.state().map&&h.hooks.state().children.length===3,"A new fix after reset requires explicit map consent");
  await h.hooks.chooseMap();check(h.hooks.state().map,"Fresh map consent can restore the viewer");
 }
 {
  const h=harness(),d=deferred();h.respond(()=>d.promise);const request=h.hooks.read();await flush();
  h.hooks.renewToken();
  check(h.calls[0].canSend(),"Same-account token renewal does not invalidate authorized GPS read");
  d.resolve(h.row());await request;
  check(h.hooks.state().children.length===3&&h.hooks.state().opened,"Receiver retains fresh location across token rotation");
  h.hooks.renewToken();h.respond(async()=>h.row());await h.hooks.chooseMap();
  check(h.hooks.state().map&&h.mapLoads()===1,"Explicit map consent works after another same-account token rotation");
 }
 for(const patch of [{latitude:91},{longitude:181},{latitude:"48"},{expires_at:"invalid"},{expires_at:"2025-12-31T23:59:59Z"}]){
  const h=harness();await h.hooks.read();h.respond(async()=>h.row(patch));await h.hooks.read();check(!h.hooks.state().map&&!h.hooks.state().children.length,"Invalid or expired location never remains visible");
 }
 {
  const h=harness();await h.hooks.read();h.respond(async()=>h.row({latitude:null,longitude:null}));await h.hooks.read();
  check(!h.hooks.state().map&&!h.hooks.state().children.length&&h.hooks.state().opened,"Missing GPS fix removes old map while preserving retry");
 }
 {
  const h=harness(),d=deferred();h.respond(()=>d.promise);const request=h.hooks.read();await flush();h.hooks.close();
  check(!h.calls[0].canSend(),"Explicit close invalidates queued read");d.resolve(h.row());await request;check(!h.hooks.state().map&&!h.hooks.state().opened,"Closed viewer ignores late data");
 }
 {
  const h=harness(),d=deferred();h.respond(()=>d.promise);const request=h.hooks.read();await flush();h.hooks.reset("carol");h.hooks.reset("alice");
  check(!h.calls[0].canSend(),"Receiver A-B-A invalidates pending API call");d.resolve(h.row());await request;check(!h.hooks.state().map&&!h.hooks.state().opened,"Receiver A-B-A cannot render stale coordinates");
 }
 {
  const h=harness();await h.hooks.read();h.document.hidden=true;await h.hooks.read();check(!h.hooks.state().map&&!h.hooks.state().opened,"Hidden viewer clears coordinates");
  const calls=h.calls.length;await h.hooks.read();check(h.calls.length===calls,"Hidden viewer never reads");
 }
 {
  const h=harness();await h.hooks.read();h.hooks.block();await h.hooks.read();check(!h.hooks.state().map&&!h.hooks.state().opened,"Blocked contact clears viewer");
 }
 {
  const h=harness();await h.hooks.read();const d=deferred();h.respond(()=>d.promise);const request=h.hooks.read();await flush();h.advance(60000);h.fire(60000);
  check(!h.hooks.state().map&&!h.calls.at(-1).canSend(),"Expiry invalidates pending receiver refresh");d.resolve(h.row());await request;check(!h.hooks.state().children.length,"Expired read result cannot restore coordinates");
 }
 {
  const h=harness();await h.hooks.read();const d=deferred();h.respond(()=>d.promise);const request=h.hooks.read();await flush();
  h.navigator.onLine=false;h.handlers.offline();
  check(!h.hooks.state().map&&!h.hooks.state().opened&&!h.hooks.state().children.length,"Offline event immediately clears coordinates and links");
  check(!h.calls.at(-1).canSend(),"Offline event invalidates queued read");
  d.resolve(h.row());await request;check(!h.hooks.state().children.length,"Late offline response cannot restore map");
  const calls=h.calls.length;await h.hooks.read();check(h.calls.length===calls,"Offline manual read never reaches API");
  h.navigator.onLine=true;h.respond(async()=>h.row());await h.hooks.read();check(h.hooks.state().children.length===3,"Explicit reopen after reconnect succeeds");
 }
 {
  const h=harness(),d=deferred();h.respond(()=>d.promise);const request=h.hooks.read();await flush();h.navigator.onLine=false;
  check(!h.calls.at(-1).canSend(),"Offline state alone invalidates read before event dispatch");d.resolve(h.row());await request;
  check(!h.hooks.state().map&&!h.hooks.state().opened,"Offline result rejected even without event");
 }
 {
  const h=harness();const expires_at="2026-01-01T00:05:00Z";
  h.respond(async()=>h.row({expires_at}));await h.hooks.read();
  check(h.hooks.state().children.length===3,"Fresh coordinates remain visible");
  h.advance(120000);h.fire(120000);
  check(!h.hooks.state().map&&!h.hooks.state().children.length&&h.hooks.state().opened,"Stale timer removes map and link without closing opt-in refresh");
  check(h.hooks.state().text.includes("Standort veraltet")&&h.hooks.state().text.includes("Aktualisiert"),"Local timeout keeps the stale status and last measurement time");
  check([...h.timers.values()].some(t=>t.ms===300000),"Stale timer preserves grant expiry");
  h.respond(async()=>h.row({expires_at,updated_at:"2026-01-01T00:00:00Z"}));await h.hooks.read();
  check(!h.hooks.state().map&&!h.hooks.state().children.length,"Server returning same stale fix cannot restore coordinates");
  h.respond(async()=>h.row({expires_at}));await h.hooks.read();
  check(h.hooks.state().children.length===3,"New fresh fix restores map");
  h.hooks.close();check(!h.timers.size,"Closing clears freshness and expiry timers");
 }
 for(const precision_mode of ["approximate","precise"]){
  const h=harness(),expires_at="2026-01-01T00:15:00Z";
  const row={precision_mode,precision_revision:1,expires_at,latitude:null,longitude:null,accuracy_m:null};
  h.respond(async()=>h.row({...row,updated_at:null}));await h.hooks.read();
  check(h.hooks.state().text.includes("Warte auf GPS-Signal.")&&!h.hooks.state().text.includes("Standort veraltet"),"First fix is pending rather than stale");
  const updated_at="2025-12-31T23:57:00Z";
  h.respond(async()=>h.row({...row,updated_at}));await h.hooks.read();
  const masked=h.hooks.state();
  check(masked.text.includes("Standort veraltet")&&masked.text.includes("Aktualisiert")&&masked.text.includes(new Date(updated_at).toLocaleTimeString()),"Server-masked fix retains the last update, including across midnight");
  check(!masked.map&&!masked.children.length&&masked.opened,"A masked stale fix cannot offer a map or link");
  h.respond(async()=>h.row({...row,precision_mode:"approximate",precision_revision:2,updated_at:null}));await h.hooks.read();
  check(!h.hooks.state().text.includes("Aktualisiert")&&!h.hooks.state().text.includes("Standort veraltet"),"Downgrade forgets the previous measurement time");
  h.respond(async()=>[]);await h.hooks.read();
  check(!h.hooks.state().opened&&!h.hooks.state().text.includes("Aktualisiert"),"Closed grant no longer exposes timing information");
 }
 for(const updated_at of ["2026-01-01T00:00:20Z","2026-01-01T00:00:30Z"]){
  const h=harness(),expires_at="2026-01-01T00:00:20Z";
  h.respond(async()=>h.row({expires_at}));await h.hooks.read();await h.hooks.chooseMap();
  const oldLink=h.hooks.state().children[1];
  h.respond(async()=>h.row({expires_at,updated_at}));await h.hooks.read();
  check(!h.hooks.state().map&&!h.hooks.state().children.length&&!oldLink.href,"Fix at or beyond immutable grant expiry must retire prior coordinates");
  check(!h.hooks.state().disabled,"Invalid fix leaves viewer retryable");
  h.respond(async()=>h.row({expires_at}));await h.hooks.read();
  check(!h.hooks.state().map&&h.hooks.state().children.length===3,"A valid retry needs fresh map consent");
 }
 for(const updated_at of [null,"invalid","2026-01-01T00:02:00Z","2025-12-31T23:57:59Z"]){
  const h=harness();await h.hooks.read();h.respond(async()=>h.row({updated_at}));await h.hooks.read();
  check(!h.hooks.state().map&&!h.hooks.state().children.length,"Untrustworthy or stale fix removes prior coordinates");
 }
 {
  const h=harness();const expires_at="2026-01-01T00:05:00Z";h.respond(async()=>h.row({expires_at}));await h.hooks.read();
  h.advance(119000);const d=deferred();h.respond(()=>d.promise);const request=h.hooks.read();await flush();
  h.advance(1000);h.fire(120000);check(!h.hooks.state().children.length&&h.calls.at(-1).canSend(),"Stale timer clears map while pending refresh can finish");
  d.resolve(h.row({expires_at}));await request;check(h.hooks.state().children.length===3,"Pending fresh response can restore map");
 }
 {
  const h=harness(),d=deferred();const expires_at="2026-01-01T00:05:00Z";
  h.respond(async()=>h.row({expires_at,updated_at:"2025-12-31T23:58:01Z"}));
  await h.hooks.read();h.mapRespond(()=>d.promise);const pending=h.hooks.chooseMap();await flush();
  check(h.mapLoads()===1,"Explicit map choice reaches asset loader");
  h.advance(1000);h.fire(1000);d.resolve();await pending;
  check(!h.hooks.state().map&&!h.hooks.state().children.length,"Fix becoming stale while map assets load cannot render coordinates");
 }
 {
  const h=harness();await h.hooks.read();
  h.advance(10000);h.respond(async()=>h.row({expires_at:"2026-01-01T00:05:00Z"}));await h.hooks.read();
  check([...h.timers.values()].some(t=>t.ms===50000),"Receiver cannot extend an already observed grant deadline");
  h.hooks.close();await h.hooks.read();
  check([...h.timers.values()].some(t=>t.ms===50000),"Manual reopen cannot extend the grant deadline");
  h.advance(50000);h.fire(50000);
  check(!h.hooks.state().children.length&&!h.hooks.state().opened,"Original deadline still clears displayed coordinates");
  const calls=h.calls.length;await h.hooks.read();
  check(h.calls.length===calls&&!h.hooks.state().children.length&&!h.hooks.state().opened,"An expired observed grant never reaches the network on reopen");
  h.advance(-120000);await h.hooks.read();
  check(h.calls.length===calls&&!h.hooks.state().opened,"A wall-clock rollback cannot resurrect an elapsed grant");
 }
 {
  const h=harness();await h.hooks.read();const old=h.hooks.state().children[0],calls=h.calls.length;
  h.elapse(60000);await h.hooks.read();
  check(h.calls.length===calls&&!old.href&&!h.hooks.state().opened&&h.hooks.state().text==="Freigabe abgelaufen oder beendet.","Elapsed monotonic deadline closes before delayed timer or refresh");
 }
 {
  const h=harness();await h.hooks.read();const d=deferred();h.respond(()=>d.promise);
  const pending=h.hooks.read();await flush();h.elapse(60000);
  check(!h.calls.at(-1).canSend(),"Queued receiver read cannot dispatch after local grant expiry");
  d.resolve(h.row());await pending;
  check(!h.hooks.state().opened&&!h.hooks.state().children.length&&h.hooks.state().text==="Freigabe abgelaufen oder beendet.","Late result retires the expired receiver even before timer delivery");
 }
 {
  const h=harness();await h.hooks.read();
  h.respond(async()=>h.row({expires_at:"2026-01-01T00:00:20Z"}));await h.hooks.read();
  check([...h.timers.values()].some(t=>t.ms===20000),"Earlier server deadline shortens receiver consent");
  h.advance(20000);h.fire(20000);
  check(!h.hooks.state().children.length,"Earlier deadline clears coordinates");
 }
 {
  const h=harness();h.respond(async()=>h.row({expires_at:"2026-01-03T00:00:00Z"}));await h.hooks.read();
  check(!h.hooks.state().children.length&&!h.hooks.state().opened,"Receiver rejects a deadline beyond the maximum grant duration");
 }
 {
  const h=harness();h.respond(async()=>h.row({expires_at:"2026-01-02T00:00:00Z"}));await h.hooks.read();
  check(h.hooks.state().children.length===3&&[...h.timers.values()].some(t=>t.ms===86400000),"Valid 1440-minute grant remains supported");
 }
 {
  const h=harness();await h.hooks.read();check(h.calls[0].path.endsWith("/read_live_location_v2"),"Viewer requires versioned server read");
  await h.hooks.chooseMap();check(h.hooks.state().map,"Precise map visible only after explicit choice");
  h.respond(async()=>h.row({precision_mode:"approximate",precision_revision:2,latitude:null,longitude:null,updated_at:null}));await h.hooks.read();
  check(!h.hooks.state().map&&!h.hooks.state().children.length&&h.removed()===1,"Downgrade removes exact marker, link and prior map consent");
  h.advance(1); // The new coarse measurement follows the server-side reset.
  h.respond(async()=>h.row({precision_mode:"approximate",precision_revision:2,latitude:48.004,longitude:11.003}));await h.hooks.read();
  check(h.hooks.state().children[0].href.includes("#map=12/")&&h.hooks.state().children[1].textContent.includes("~1 km")&&!h.hooks.state().map,"Approximate fix has coarse map zoom, explicit label and fresh map opt-in");
  h.respond(async()=>h.row());await h.hooks.read();
  check(!h.hooks.state().children.length&&!h.hooks.state().map,"Delayed exact response from older revision never restores precise coordinates");
  h.hooks.close();await h.hooks.read();
  check(!h.hooks.state().children.length,"Closing and reopening does not forget a newer consent revision");
 }
 for(const mode of ["approximate","precise"]){
  const h=harness(),expires_at="2026-01-01T00:05:00Z",updated_at="2026-01-01T00:00:00Z";
  const oldMode=mode==="precise"?"approximate":"precise";
  h.respond(async()=>h.row({precision_mode:oldMode,precision_revision:1,expires_at,updated_at}));await h.hooks.read();await h.hooks.chooseMap();
  const prior=h.hooks.state().children.find(x=>x.href);
  h.respond(async()=>h.row({precision_mode:mode,precision_revision:2,expires_at,latitude:null,longitude:null,updated_at:null}));await h.hooks.read();
  check(!prior.href&&!h.hooks.state().map&&!h.hooks.state().children.length,"Changed consent and empty fix retires coordinates: "+mode);
  h.respond(async()=>h.row({precision_mode:mode,precision_revision:2,expires_at,updated_at}));await h.hooks.read();
  check(!h.hooks.state().map&&!h.hooks.state().children.length,"Changed consent reset must reject replay of previous measurement timestamp: "+mode);
  h.advance(1);
  h.respond(async()=>h.row({precision_mode:mode,precision_revision:2,expires_at}));await h.hooks.read();
  check(!h.hooks.state().map&&h.hooks.state().children.length===3&&h.hooks.state().children[0].href.includes(mode==="precise"?"#map=16/":"#map=12/"),"Strictly newer fix restores only a link with current consent: "+mode);
 }
 // A message refresh or contact switch can create a completely new viewer
 // closure. Its authorization observations must not be reset with the DOM.
 {
  const h=harness(),expires_at="2026-01-01T00:05:00Z",updated_at="2026-01-01T00:00:00Z";
  h.respond(async()=>h.row({precision_mode:"precise",precision_revision:1,expires_at,updated_at}));await h.hooks.read();
  const link=h.hooks.state().children[0];
  h.hooks.rebuild();
  check(!link.href,"Rebuilt chat card retires the previous coordinate link");
  h.respond(async()=>h.row({precision_mode:"approximate",precision_revision:2,expires_at,updated_at}));await h.hooks.read();
  check(!h.hooks.state().children.length,"Rebuilt viewer rejects the retired fix after consent change");
  h.hooks.rebuild();
  h.respond(async()=>h.row({precision_mode:"precise",precision_revision:1,expires_at,updated_at}));await h.hooks.read();
  check(!h.hooks.state().children.length,"Rebuilt viewer rejects a superseded precision revision");
  h.advance(1);
  h.respond(async()=>h.row({precision_mode:"approximate",precision_revision:2,expires_at}));await h.hooks.read();
  check(h.hooks.state().children[0]?.href?.includes("#map=12/")&&!h.hooks.state().map,"Fresh fix after rebuild needs its own map choice");
  h.respond(async()=>[]);await h.hooks.read();
  h.hooks.rebuild();
  const reads=h.calls.length;
  h.respond(async()=>h.row({precision_mode:"approximate",precision_revision:2,expires_at}));await h.hooks.read();
  check(h.calls.length===reads&&!h.hooks.state().children.length,"An observed revoked grant remains denied across card rebuilds");
  h.hooks.reset("alice");h.hooks.rebuild();await h.hooks.read();
  check(h.calls.length>reads&&h.hooks.state().children[0]?.href,"A new session starts with a fresh server authorization");
 }
 {
  const h=harness();await h.hooks.read();h.hooks.rebuild();
  h.elapse(60000);h.advance(-3600000);
  const reads=h.calls.length;await h.hooks.read();
  check(h.calls.length===reads&&!h.hooks.state().children.length,"Rebuilt viewer cannot extend elapsed grant after wall-clock rollback");
 }
 {
  const h=harness(),expires_at="2026-01-01T00:05:00Z";
  h.respond(async()=>h.row({expires_at}));await h.hooks.read();await h.hooks.chooseMap();
  const oldTile=h.tileLayers.at(-1),oldLink=h.hooks.state().children.find(x=>x.href),second=h.hooks.second();
  h.advance(1);h.respond(async()=>h.row({precision_mode:"approximate",precision_revision:2,expires_at}));await second.read();
  check(second.children()[0]?.href?.includes("#map=12/"),"A second card observes current consent");
  check(!h.hooks.state().map&&!h.hooks.state().opened&&!oldLink.href&&!h.hooks.state().children.length,"Sibling coordinates are retired immediately, before any tile, click or poll");
  check(oldTile.getTileUrl({z:16,x:1,y:2}).startsWith("data:image/"),"An older map cannot send tiles after another card sees changed consent");
  await flush();await h.hooks.read();
  check(!h.hooks.state().map&&h.hooks.state().children[0]?.href?.includes("#map=12/"),"Existing card needs new map consent even if another card saw the revision first");
 }
 {
  const h=harness(),expires_at="2026-01-01T00:05:00Z";
  h.respond(async()=>h.row({expires_at}));await h.hooks.read();await h.hooks.chooseMap();
  const oldLink=h.hooks.state().children.find(x=>x.href),second=h.hooks.second(),unrelated=h.hooks.second("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  await unrelated.read();await unrelated.chooseMap();
  h.respond(async()=>[]);await second.read();
  check(!oldLink.href&&!h.hooks.state().map&&!h.hooks.state().opened&&h.hooks.state().text==="Freigabe abgelaufen oder beendet.","Sibling server denial closes the visible grant immediately");
  check(!!unrelated.state().map&&unrelated.state().opened==="yes","A different grant remains open");
  const reads=h.calls.length;await h.hooks.read();
  check(h.calls.length===reads,"Sibling terminal denial cannot be reopened");
 }
 {
  const h=harness(),expires_at="2026-01-01T00:05:00Z",late=deferred();
  h.respond(async()=>h.row({expires_at}));await h.hooks.read();await h.hooks.chooseMap();
  const second=h.hooks.second(),third=h.hooks.second();
  h.respond(()=>late.promise);const pending=second.read();await flush();
  h.respond(async()=>[]);await third.read();
  late.resolve(h.row({expires_at}));await pending;
  check(!second.state().opened&&!second.children().length&&second.state().text==="Freigabe abgelaufen oder beendet.","Late sibling response cannot restore a denied grant");
 }
 // A malformed authorization envelope is not a valid permission refresh.
 // Retire only that grant's copies, without poisoning the consent ledger.
 for(const kind of ["not-array","multiple","missing-expiry","implausible-expiry","unknown-mode","missing-revision","negative-revision","fractional-revision","unsafe-revision","precise-zero","contradictory-mode","partial-mask","missing-coordinate","nonfinite-coordinate","out-of-range-coordinate","fix-outside-grant","missing-fix-time","null-fix-time","invalid-fix-time","invalid-mask-time","missing-mask-time"]){
  const h=harness(),expires_at="2026-01-01T00:05:00Z",late=deferred();
  h.respond(async()=>h.row({expires_at}));await h.hooks.read();await h.hooks.chooseMap();
  const oldLink=h.hooks.state().children.find(x=>x.href),oldTile=h.tileLayers.at(-1);
  const pendingCard=h.hooks.second(),invalidCard=h.hooks.second(),unrelated=h.hooks.second("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  await unrelated.read();await unrelated.chooseMap();
  const unrelatedLink=unrelated.children().find(x=>x.href);
  h.respond(()=>late.promise);const pending=pendingCard.read();await flush();
  const row=h.row({expires_at})[0];
  const patches={"missing-expiry":{expires_at:null},"implausible-expiry":{expires_at:"2026-01-03T00:00:00Z"},
   "unknown-mode":{precision_mode:"unknown"},"missing-revision":{precision_revision:null},
   "negative-revision":{precision_revision:-1},"fractional-revision":{precision_revision:1.5},
   "unsafe-revision":{precision_revision:Number.MAX_SAFE_INTEGER+1},"precise-zero":{precision_revision:0},
   "contradictory-mode":{precision_mode:"approximate"},
   "partial-mask":{latitude:null},"missing-coordinate":{longitude:undefined},
   "nonfinite-coordinate":{latitude:"48"},"out-of-range-coordinate":{longitude:181},
   "fix-outside-grant":{updated_at:expires_at},
   "missing-fix-time":{updated_at:undefined},"null-fix-time":{updated_at:null},
   "invalid-fix-time":{updated_at:"invalid"},"invalid-mask-time":{latitude:null,longitude:null,updated_at:"invalid"},
   "missing-mask-time":{latitude:null,longitude:null,updated_at:undefined}};
  const malformed=kind==="not-array"?row:kind==="multiple"?[row,row]:[{...row,...patches[kind]}];
  h.respond(async()=>malformed);await invalidCard.read();
  check(!oldLink.href&&!h.hooks.state().map&&!h.hooks.state().opened,"Malformed grant envelope retires sibling map/link: "+kind);
  check(!invalidCard.state().opened&&!pendingCard.state().opened,"Malformed grant envelope retires current and pending copies: "+kind);
  check(oldTile.getTileUrl({z:16,x:1,y:2}).startsWith("data:image/"),"Old tile cannot transmit after malformed grant envelope: "+kind);
  check(!!unrelatedLink.href&&unrelated.state().opened==="yes","Malformed grant envelope leaves unrelated grants untouched: "+kind);
  late.resolve(h.row({expires_at}));await pending;
  check(!pendingCard.state().opened&&!pendingCard.children().length,"Late response cannot restore invalidated grant view: "+kind);
  h.respond(async()=>h.row({expires_at}));await h.hooks.read();
  check(!h.hooks.state().map&&!!h.hooks.state().children[0]?.href,"Fresh explicit authorization recovers without restoring map consent: "+kind);
 }
 // An HTTP access denial must retire already open copies and outstanding reads.
 // 401 affects the whole current chat; 403 affects this grant, not unrelated grants.
 for(const status of [401,403]){
  const h=harness(),expires_at="2026-01-01T00:05:00Z",late=deferred();
  h.respond(async()=>h.row({expires_at}));await h.hooks.read();await h.hooks.chooseMap();
  const firstLink=h.hooks.state().children.find(x=>x.href),oldTile=h.tileLayers.at(-1);
  const pendingCard=h.hooks.second(),deniedCard=h.hooks.second(),unrelated=h.hooks.second("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  await unrelated.read();await unrelated.chooseMap();
  const unrelatedLink=unrelated.children().find(x=>x.href);
  h.respond(()=>late.promise);const pending=pendingCard.read();await flush();
  h.respond(async()=>{throw Object.assign(Error("Denied"),{status});});await deniedCard.read();
  check(!firstLink.href&&!h.hooks.state().map&&!h.hooks.state().opened,"HTTP "+status+" immediately retires sibling map/link");
  check(!deniedCard.state().opened&&!pendingCard.state().opened,"HTTP "+status+" closes current and pending copies");
  check(oldTile.getTileUrl({z:16,x:1,y:2}).startsWith("data:image/"),"Denied old map cannot request tiles");
  check(status===401?!unrelatedLink.href&&!unrelated.state().opened:!!unrelatedLink.href&&unrelated.state().opened==="yes","HTTP "+status+" has correct retirement scope");
  late.resolve(h.row({expires_at}));await pending;
  check(!pendingCard.state().opened&&!pendingCard.children().length,"Late positive read cannot restore HTTP-denied view");
  h.respond(async()=>h.row({expires_at}));await h.hooks.read();
  check(!h.hooks.state().map&&!!h.hooks.state().children[0]?.href,"Fresh explicit authorization can recover HTTP "+status+" without restoring map consent");
 }
 {
  const h=harness(),expires_at="2026-01-01T00:05:00Z",updated_at="2026-01-01T00:00:00Z";
  const old=h.row({expires_at,updated_at});
  h.respond(async()=>old);await h.hooks.read();await h.hooks.chooseMap();
  const link=h.hooks.state().children.find(x=>x.href),second=h.hooks.second(),unrelated=h.hooks.second("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  await unrelated.read();await unrelated.chooseMap();
  // Server clock can mask a fix before the viewer's own freshness timer fires.
  h.respond(async()=>h.row({expires_at,updated_at,latitude:null,longitude:null}));await second.read();
  check(!link.href&&!h.hooks.state().map&&!h.hooks.state().opened,"Server-masked fix immediately retires sibling map and link");
  check(!!unrelated.state().map&&unrelated.state().opened==="yes","Masked fix does not retire unrelated grants");
  h.respond(async()=>old);await h.hooks.read();
  check(!h.hooks.state().map&&!h.hooks.state().children.length,"Reopening cannot restore the server-masked sample");
  h.advance(1);h.respond(async()=>h.row({expires_at}));await h.hooks.read();
  check(!h.hooks.state().map&&h.hooks.state().children[0]?.href,"Fresh measurement requires new map choice after sibling retirement");
 }
 {
  const h=harness(),expires_at="2026-01-01T00:05:00Z",updated_at="2026-01-01T00:00:00Z";
  const old=h.row({expires_at,updated_at});
  h.respond(async()=>old);await h.hooks.read();await h.hooks.chooseMap();
  const link=h.hooks.state().children.find(x=>x.href),second=h.hooks.second(),unrelated=h.hooks.second("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  // Move only the wall clock. Neither the old card's timer nor a browser
  // lifecycle event has run. The server may still return unmasked bytes.
  h.advance(120000);
  h.respond(async()=>h.row({expires_at}));await unrelated.read();await unrelated.chooseMap();
  h.respond(async()=>old);await second.read();
  check(!link.href&&!h.hooks.state().map&&!h.hooks.state().opened,"Locally stale unmasked fix immediately retires sibling map and link");
  check(!!unrelated.state().map&&unrelated.state().opened==="yes","Local stale observation does not close an unrelated fresh grant");
  h.advance(-120000);await h.hooks.read();
  check(!h.hooks.state().map&&!h.hooks.state().children.length,"Clock rollback cannot restore locally retired sibling fix");
  h.advance(1);h.respond(async()=>h.row({expires_at}));await h.hooks.read();
  check(!h.hooks.state().map&&h.hooks.state().children[0]?.href,"Fresh fix after local sibling retirement requires a new map choice");
 }
 {
  const h=harness(),expires_at="2026-01-01T00:05:00Z",oldTime="2026-01-01T00:00:00Z";
  h.advance(1000);h.respond(async()=>h.row({expires_at}));await h.hooks.read();await h.hooks.chooseMap();
  const link=h.hooks.state().children.find(x=>x.href),second=h.hooks.second();
  h.advance(119000);h.elapse(119000);
  h.respond(async()=>h.row({expires_at,updated_at:oldTime}));await second.read();
  check(!!link.href&&!!h.hooks.state().map,"Older locally stale raw response does not retire a newer fresh sibling fix");
  h.respond(async()=>h.row({expires_at,updated_at:oldTime,latitude:null,longitude:null}));await second.read();
  check(!!link.href&&!!h.hooks.state().map,"Older server mask does not retire a newer fresh sibling fix");
 }
 {
  const h=harness(),expires_at="2026-01-01T00:05:00Z";
  h.respond(async()=>h.row({expires_at}));await h.hooks.read();await h.hooks.chooseMap();
  const link=h.hooks.state().children.find(x=>x.href),second=h.hooks.second();
  h.respond(async()=>h.row({expires_at,latitude:null,longitude:null,updated_at:null}));await second.read();
  check(!link.href&&!h.hooks.state().map&&!h.hooks.state().opened,"Authoritative empty fix retires sibling coordinates");
 }
 {
  const h=harness(),expires_at="2026-01-01T00:05:00Z";
  h.respond(async()=>h.row({expires_at}));await h.hooks.read();await h.hooks.chooseMap();
  const link=h.hooks.state().children.find(x=>x.href),second=h.hooks.second();
  h.respond(async()=>h.row({expires_at:"2026-01-01T00:00:30Z"}));await second.read();
  check(!link.href&&!h.hooks.state().map&&!h.hooks.state().opened,"Shortened grant deadline immediately retires sibling view");
  h.respond(async()=>h.row({expires_at}));await h.hooks.read();await h.hooks.chooseMap();
  const nextLink=h.hooks.state().children.find(x=>x.href);
  h.advance(30000);h.fire(30000);
  check(!nextLink.href&&!h.hooks.state().opened&&!second.state().opened,"Older expiry receipt cannot extend newly observed deadline");
 }
 // Reobserving an unchanged timestamp after a wall-clock jump can shorten
 // the monotonic deadline even when the server's wall deadline is unchanged.
 for(const type of ["grant","fix"]){
  const h=harness(),expires_at="2026-01-01T00:05:00Z",updated_at="2026-01-01T00:00:00Z";
  const old=h.row({expires_at,updated_at});
  h.respond(async()=>old);await h.hooks.read();await h.hooks.chooseMap();
  const link=h.hooks.state().children.find(x=>x.href),second=h.hooks.second();
  const unrelated=h.hooks.second("abcdefab-1234-1234-1234-123456789abc");
  await unrelated.read();await unrelated.chooseMap();
  h.advance(30000);
  // Isolate each deadline: the other already has a shorter observed bound.
  const observation=[...h.hooks.ledger().values()][0];
  if(type==="fix")observation.observedExpiryDeadline=100000;
  else observation.observedFixDeadline=90000;
  h.respond(async()=>old);await second.read();
  check(!link.href&&!h.hooks.state().map&&!h.hooks.state().opened,"Shortened elapsed "+type+" deadline immediately retires sibling view");
  check(!!unrelated.state().map,"Elapsed deadline retirement is scoped to the same grant");
  h.advance(-30000);
  await second.chooseMap();
  const currentLink=second.children().find(x=>x.href);
  h.elapse(90000);h.fire(90000);
  check(!currentLink.href&&!second.state().map,"Clock rollback cannot extend shortened freshness");
 }
 {
  const h=harness();
  for(let i=0;i<1024;i++)h.hooks.ledger().set("fixture-"+i,{});
  await h.hooks.read();
  check(!h.calls.length&&!h.hooks.state().children.length&&h.hooks.ledger().size===1024,"Observation limit fails closed without evicting retired grants");
 }
 // A poll can miss the server's intermediate empty response entirely.
 for(const mode of ["approximate","precise"]){
  const h=harness(),expires_at="2026-01-01T00:05:00Z",updated_at="2026-01-01T00:00:00Z";
  const oldMode=mode==="precise"?"approximate":"precise";
  h.respond(async()=>h.row({precision_mode:oldMode,precision_revision:1,expires_at,updated_at}));await h.hooks.read();await h.hooks.chooseMap();
  const prior=h.hooks.state().children.find(x=>x.href);
  h.respond(async()=>h.row({precision_mode:mode,precision_revision:2,expires_at,updated_at}));await h.hooks.read();
  check(!prior.href&&!h.hooks.state().map&&!h.hooks.state().children.length,"Changed consent without observed empty reset must reject same measurement timestamp: "+mode);
  h.hooks.close();await h.hooks.read();
  check(!h.hooks.state().children.length,"Reopening cannot resurrect a pre-consent measurement: "+mode);
  h.advance(1);
  h.respond(async()=>h.row({precision_mode:mode,precision_revision:2,expires_at}));await h.hooks.read();
  check(!h.hooks.state().map&&h.hooks.state().children[0]?.href?.includes(mode==="precise"?"#map=16/":"#map=12/"),"A strictly newer fix after unobserved reset restores only a link: "+mode);
  h.hooks.close();
 }
 {
  const h=harness(),late=deferred();
  h.respond(()=>late.promise);
  const pending=h.hooks.read();await flush();
  h.hooks.pendingStop(uuid);
  check(!h.calls.at(-1).canSend(),"Recovered stop invalidates a delayed viewer request");
  late.resolve(h.row());await pending;
  check(!h.hooks.state().children.length&&!h.hooks.state().opened,"Late read cannot restore a share queued for revocation");
  await h.hooks.read();
  check(h.calls.length===1,"Pending stop blocks manual reopening until retry");
 }
 {
  const h=harness();h.hooks.pendingStop("abcdefab-1234-1234-1234-123456789abc");
  await h.hooks.read();
  check(h.hooks.state().children[0]?.href?.includes("#map=16/"),"Unrelated pending stop cannot close another share");
 }
 {
  const h=harness(),late=deferred();
  h.respond(()=>late.promise);
  const pending=h.hooks.read();await flush();
  h.hooks.pendingStop(uuid);
  h.hooks.confirmedStop(uuid);
  check(!h.calls.at(-1).canSend(),"Confirmed local stop invalidates a delayed read after retry clears");
  late.resolve(h.row());await pending;
  check(!h.hooks.state().children.length&&!h.hooks.state().opened,"Terminal local stop rejects a late response");
  h.hooks.rebuild();await h.hooks.read();
  check(h.calls.length===1,"Terminal local stop prevents reopening rebuilt message card");
  const unrelated=h.hooks.second("abcdefab-1234-1234-1234-123456789abc");
  h.respond(async()=>h.row());await unrelated.read();
  check(unrelated.children().some(x=>x.href),"Terminal stop does not deny an unrelated grant");
 }
 // Invalidate the whole map at the start of a read, not only its hyperlink.
 for(const outcome of ["same","downgrade","revoked","timeout","closed"]){
  const h=harness();await h.hooks.read();await h.hooks.chooseMap();
  const prior=h.hooks.state(),link=prior.children[1],pending=deferred();
  h.respond(()=>pending.promise);
  const request=h.hooks.read();
  check(!h.hooks.state().map&&h.removed()===1&&!link.href,"Retire marker, tiles and link synchronously: "+outcome);
  check(!h.hooks.state().children.some(node=>prior.children.includes(node)),"Waiting view has no previous location nodes: "+outcome);
  check(h.hooks.state().disabled&&h.hooks.state().opened,"Only one refresh in flight: "+outcome);
  if(outcome==="timeout"){h.fire(15000);await request;}
  if(outcome==="closed")h.hooks.close();
  if(outcome==="downgrade")h.advance(1); // The next sample follows the consent change.
  pending.resolve(outcome==="revoked"?[]:outcome==="downgrade"?h.row({precision_mode:"approximate",precision_revision:2}):h.row());
  await request;await flush();
  if(outcome==="same"){
   check(h.hooks.state().map&&h.hooks.state().map!==prior.map&&h.mapLoads()===1,"Same grant restores an authorized map without reloading assets");
  }else if(outcome==="downgrade"){
   check(!h.hooks.state().map&&h.hooks.state().children[0]?.href?.includes("#map=12/")&&h.mapped.length===2,"Changed consent requires another map opt-in");
  }else{
   check(!h.hooks.state().map&&!h.hooks.state().children.length,"Rejected or cancelled read cannot restore old map: "+outcome);
  }
  h.hooks.close();
  check(!h.timers.size,"No map timers retained after "+outcome);
 }
 for(const changed of ["downgrade","revoked","same","failed-assets"]){
  const h=harness(),assets=deferred();
  await h.hooks.read();h.mapRespond(()=>assets.promise);
  const request=h.hooks.chooseMap();await flush();
  check(h.mapLoads()===1&&!h.mapped.length,"Precise coordinates not rendered during tile library load");
  if(changed==="downgrade"||changed==="failed-assets")h.advance(1);
  h.respond(async()=>changed==="revoked"?[]:changed==="same"?h.row({latitude:49}):h.row({precision_mode:"approximate",precision_revision:2}));
  if(changed==="failed-assets")assets.reject(Error("Map unavailable"));else assets.resolve();
  await request;
  check(h.calls.length===3,"Read fresh consent after waiting for map assets: "+changed);
  if(changed==="same"){
   check(h.hooks.state().map&&h.mapped.every(p=>p[0]===49),"Only the latest validated fix reaches tiles and marker");
  }else{
   check(!h.hooks.state().map&&!h.mapped.length,"Stale precise response cannot reach tile layer: "+changed);
   if(changed==="revoked")check(!h.hooks.state().children.length&&!h.hooks.state().opened,"Revocation during load closes map");
   else check(h.hooks.state().children[0]?.href?.includes("#map=12/"),"A fresh coarse link replaces the original precise point");
  }
  h.hooks.close();
 }
 // External map navigation must recheck the grant and fix even if browser
 // timers or account/visibility events have not yet been delivered.
 function activateLink(link,handler="onclick"){
  let prevented=false;
  link[handler]({preventDefault(){prevented=true;}});
  return !prevented;
 }
 {
  const h=harness();await h.hooks.read();const link=h.hooks.state().children[0];
  check(activateLink(link),"Fresh authorized map link can navigate");
  h.advance(60000); // Intentionally do not fire expiry timer.
  check(!activateLink(link),"Expired link cannot navigate before timer fires");
  check(!link.href&&!h.hooks.state().opened&&!h.hooks.state().children.length,"Expired activation retires link and viewer");
 }
 {
  const h=harness();await h.hooks.read();const link=h.hooks.state().children[0];
  h.elapse(60000); // Wall clock and timer delivery deliberately frozen.
  check(!activateLink(link)&&!link.href&&!h.hooks.state().opened,"Monotonic grant expiry blocks late external navigation");
  await h.hooks.read();
  check(!h.hooks.state().opened&&!h.hooks.state().children.length,"Re-reading the same grant cannot renew elapsed consent");
 }
 {
  const h=harness(),assets=deferred();await h.hooks.read();h.mapRespond(()=>assets.promise);
  const pending=h.hooks.chooseMap();await flush();h.elapse(60000);assets.resolve();await pending;
  check(!h.mapped.length&&!h.hooks.state().opened,"Elapsed grant during delayed map load cannot reach tiles");
 }
 {
  const h=harness(),row=h.row({expires_at:"2026-01-01T00:05:00Z"});
  h.respond(async()=>row);await h.hooks.read();h.elapse(120000);
  const link=h.hooks.state().children[0];
  check(!activateLink(link)&&!link.href&&h.hooks.state().opened,"Monotonic freshness blocks a cached exact fix");
  await h.hooks.read();
  check(!h.hooks.state().children.length,"Repeated cached response cannot renew elapsed freshness");
  h.advance(1000);h.respond(async()=>h.row({expires_at:"2026-01-01T00:05:00Z"}));await h.hooks.read();
  check(h.hooks.state().children[0]?.href,"A newer fresh fix remains usable before the grant expires");
 }
 // A stale fix detected by a forward wall-clock change must not reappear
 // when the clock is corrected, regardless of whether a timer has fired.
 for(const detection of ["link","read"]){
  const h=harness(),expires_at="2026-01-01T00:05:00Z",row=h.row({expires_at});
  h.respond(async()=>row);await h.hooks.read();
  const link=h.hooks.state().children[0];
  h.advance(120000);
  if(detection==="link")check(!activateLink(link),"Forward clock change rejects old link");
  else await h.hooks.read();
  check(!link.href&&!h.hooks.state().children.length,"Observed stale fix is retired: "+detection);
  h.advance(-120000);await h.hooks.read();
  check(!h.hooks.state().children.length,"Clock rollback cannot resurrect an observed stale fix: "+detection);
  h.advance(1000);h.respond(async()=>h.row({expires_at}));await h.hooks.read();
  check(h.hooks.state().children[0]?.href,"A newer fresh fix remains available after clock correction: "+detection);
 }
 for(const handler of ["onclick","onauxclick","oncontextmenu"]){
  const h=harness();h.respond(async()=>h.row({expires_at:"2026-01-01T00:05:00Z"}));
  await h.hooks.read();const link=h.hooks.state().children[0];
  h.advance(120000); // No freshness timer delivery.
  check(!activateLink(link,handler),"Stale coordinates cannot be handed off via "+handler);
  check(!link.href&&h.hooks.state().opened&&!h.hooks.state().children.length,"Stale activation retires link but permits fresh reads");
 }
 for(const change of [h=>{h.document.hidden=true;},h=>{h.navigator.onLine=false;},h=>{h.recipient.value="carol";},h=>h.hooks.block(),h=>{h.hooks.reset("carol");h.hooks.reset("alice");}]){
  const h=harness();await h.hooks.read();const link=h.hooks.state().children[0];
  change(h);
  check(!activateLink(link),"Changed context prevents map navigation without lifecycle event");
  check(!link.href&&!h.hooks.state().opened,"Context rejection retires old link");
 }
 {
  const h=harness();await h.hooks.read();const old=h.hooks.state().children[0];
  const d=deferred();h.respond(()=>d.promise);const request=h.hooks.read();await flush();
  check(!old.href,"Pending authorization removes the old href before any response");
  check(!activateLink(old)&&h.hooks.state().disabled,"Old map link cannot navigate while new authorization is pending");
  check(h.calls.at(-1).canSend(),"Rejected old link does not cancel pending authorization");
  d.resolve(h.row());await request;const fresh=h.hooks.state().children[0];
  check(fresh!==old&&!old.href,"Refresh retires old link capability");
  check(!activateLink(old)&&h.hooks.state().children[0]===fresh,"Detached old link cannot clear current coordinates");
  check(activateLink(fresh),"New authorized link can navigate");
  h.hooks.close();
  check(!fresh.href&&!activateLink(fresh),"Close retires last external map link");
 }
 // An inconsistent approximate payload must not leak its raw point via
 // the link or map; normal server-quantized coordinates remain stable.
 for(const [lat,lon] of [[48.123456,11.654321],[-89.9999,179.9999],[0,180]]){
  const h=harness(),point=approximate(lat,lon);
  h.respond(async()=>h.row({precision_mode:"approximate",precision_revision:0,latitude:lat,longitude:lon}));
  await h.hooks.read();
  const href=h.hooks.state().children[0]?.href;
  check(href?.includes("mlat="+point.lat+"&mlon="+point.lon)&&href.includes("#map=12/"+point.lat+"/"+point.lon),"Approximate link uses only the grid point");
  check(!h.mapped.length&&!h.mapLoads(),"Approximate location still requires explicit tile consent");
  await h.hooks.chooseMap();
  check(h.mapped.length>=2&&h.mapped.every(p=>p[0]===point.lat&&p[1]===point.lon),"Map center and marker use only grid coordinates");
  const canonical=approximate(point.lat,point.lon);
  check(canonical.lat===point.lat&&canonical.lon===point.lon,"Receiver quantization is stable on canonical server points");
  h.respond(async()=>h.row({precision_mode:"approximate",precision_revision:0,latitude:point.lat,longitude:point.lon}));
  await h.hooks.read();
  check(h.mapped.every(p=>p[0]===point.lat&&p[1]===point.lon),"Canonical refresh does not move the approximate marker");
 }
 {
  const h=harness();
  h.respond(async()=>h.row({precision_mode:"precise",precision_revision:0}));
  await h.hooks.read();
  check(!h.hooks.state().children.length&&!h.hooks.state().map&&!h.mapLoads(),"Initial revision cannot expose precise coordinates");
  check(!h.hooks.state().disabled&&!h.timers.size,"Invalid initial precision leaves a clean retry");
  h.respond(async()=>h.row({precision_mode:"approximate",precision_revision:0}));
  await h.hooks.read();
  check(h.hooks.state().children[0]?.href.includes("#map=12/"),"Invalid zero revision must not poison the valid initial grid");
  h.advance(1);
  h.respond(async()=>h.row({precision_mode:"precise",precision_revision:1}));
  await h.hooks.chooseMap();
  check(!h.hooks.state().map&&!h.mapLoads()&&h.hooks.state().children[0]?.href.includes("#map=16/"),"A precise opt-in requires a new map choice after the initial grid");
  h.hooks.close();
 }
 for(const patch of [{precision_mode:null},{precision_revision:null},{precision_revision:-1},{precision_revision:1.5},{precision_mode:"approximate"}]){
  const h=harness();await h.hooks.read();h.respond(async()=>h.row(patch));await h.hooks.read();
  check(!h.hooks.state().children.length&&!h.hooks.state().map,"Invalid or inconsistent precision metadata clears previous location");
 }
 check(/if\(document\.hidden\)\{(?:retireConversationOverview\(\);)?stopChatReads\(\);closeChatLocations\(\);return;\}/.test(html),"Tab hide event closes all viewers");
 return checks;
}

console.log('GPS receiver regression checks passed:',await runGpsReceiverTests(html));


// Exercise the real transport guard, not only the GPS module's mock API.
async function runGpsTransportTests(html){
 const start=html.indexOf("let logoutInProgress=false"),end=html.indexOf("let profileRefreshFlight",start);
 if(start<0||end<=start)throw Error("Transport module missing");
 const source=html.slice(start,end);
 let checks=0;
 const check=(ok,message)=>{checks++;if(!ok)throw Error(message);};
 const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};};
 const old={user:{id:"alice"},access_token:"old",refresh_token:"refresh",expires_at:1};
 const renewed={user:{id:"alice"},access_token:"new",refresh_token:"refresh2",expires_at:4102444800};
 function harness(){
  const gate=deferred(),calls=[];
  const fetch=async(url,options)=>{
   calls.push({url,options});
   if(url.includes("/auth/v1/token"))return {ok:true,json:()=>gate.promise};
   return {ok:true,json:async()=>true};
  };
  const make=new Function("fetch","initial","const API='https://invalid.test';const navigator={onLine:true};const headers=token=>({Authorization:'Bearer '+token});let session=initial;const sessionKey='auth';let uiResets=0,persisted=null;const localStorage={setItem(k,v){persisted=JSON.parse(v);}};async function setSession(s){uiResets++;session=s;}\n"+source+"\nreturn {api,switchAccount(s){session=s;},setLogout(){logoutInProgress=true;},cleanup(){logoutInProgress=true;logoutCleanupSession=session;},session:()=>session,uiResets:()=>uiResets,persisted:()=>persisted};");
  return {app:make(fetch,old),gate,calls};
 }
 const path="/rest/v1/rpc/update_live_location_v2";
 {
  const h=harness();let current=true;
  const pending=h.app.api(path,{method:"POST"},()=>current).then(()=>false,()=>true);
  current=false;h.gate.resolve(renewed);
  check(await pending,"Invalidated GPS request rejects after token refresh");
  check(h.calls.length===1,"No coordinate request after invalidation");
 }
 {
  const h=harness();let current=true;
  const stale=h.app.api(path,{method:"POST"},()=>current).then(()=>false,()=>true);
  const valid=h.app.api("/rest/v1/rpc/stop_live_location",{method:"POST"},()=>true);
  current=false;h.gate.resolve(renewed);
  check(await stale&&await valid===true,"Concurrent refresh distinguishes stale and valid requests");
  check(h.calls.length===2&&h.calls[1].url.endsWith("/stop_live_location"),"One refresh and one valid RPC only");
  check(h.calls[1].options.headers.Authorization==="Bearer new","Valid request uses refreshed token");
  check(h.app.uiResets()===0,"Same-account credential refresh does not reset chat or other signed-in UI");
  check(h.app.persisted()?.access_token==="new"&&h.app.persisted()?.refresh_token==="refresh2","Rotated credentials are persisted without full UI initialization");
 }
 {
  const h=harness();const pending=h.app.api(path,{method:"POST"},()=>true).then(()=>false,()=>true);
  const other={user:{id:"bob"},access_token:"other",expires_at:4102444800};
  h.app.switchAccount(other);h.gate.resolve(renewed);
  check(await pending,"Refresh belonging to previous account rejected");
  check(h.calls.length===1&&h.app.session()===other,"Old refresh cannot overwrite the new session or transmit coordinates");
 }
 {
  const h=harness();const pending=h.app.api(path,{method:"POST"},()=>true).then(()=>false,()=>true);
  h.app.setLogout();h.gate.resolve(renewed);
  check(await pending&&h.calls.length===1,"Logout during refresh prevents the GPS request");
 }
 const stopPath="/rest/v1/rpc/stop_live_location";
 {
  const h=harness();
  const update=h.app.api(path,{method:"POST"},()=>true).then(()=>false,()=>true);
  h.app.cleanup();
  const stop=h.app.api(stopPath,{method:"POST"},()=>true);
  h.gate.resolve(renewed);
  check(await update&&await stop===true,"Logout completes revocation but cancels an update on the same refresh");
  check(h.calls.length===2&&h.calls[1].url.endsWith(stopPath)&&h.calls[1].options.headers.Authorization==="Bearer new","Only the stop is sent after renewal");
  check(await h.app.api(path,{method:"POST"},()=>true).then(()=>false,()=>true)&&h.calls.length===2,"No fresh coordinate request during cleanup");
 }
 {
  const h=harness();h.app.cleanup();
  const detach=h.app.api("/rest/v1/push_subscriptions?user_id=eq.alice",{method:"DELETE"},()=>true);
  h.gate.resolve(renewed);
  check(await detach&&h.calls[1].options.headers.Authorization==="Bearer new","Push-only logout also refreshes credentials");
 }
 for(const change of ["replaced","wrong user","invalidated"]){
  const h=harness();h.app.cleanup();
  let active=true;
  const stop=h.app.api(stopPath,{method:"POST"},()=>active).then(()=>false,()=>true);
  const other={...renewed,user:{id:"bob"}};
  if(change==="replaced")h.app.switchAccount(other);
  if(change==="invalidated")active=false;
  h.gate.resolve(change==="wrong user"?other:renewed);
  check(await stop&&h.calls.length===1,"No logout cleanup RPC for "+change+" context");
  if(change!=="invalidated")check(h.app.session()===(change==="replaced"?other:old),"Cleanup leaves account untouched for "+change);
 }
 const sessionStart=html.indexOf("async function setSession(s)"),sessionAssignment=html.indexOf("session=s;",sessionStart);
 const resetBranch=html.slice(sessionStart,sessionAssignment);
 check(resetBranch.includes("if(previousUserId!==s?.user?.id){resetNotificationView();resetLiveSession();"),"Account changes invalidate GPS session before replacement");
 for(const hook of ["invalidateMessageLocation()","resetEventComment()","closeDiscussion()","resetAccountMap()"]){
  check(resetBranch.includes(hook),"GPS merge preserves account privacy hook: "+hook);
 }
 const panelStart=html.indexOf("async function openMessagePanel(");
 check(panelStart>=0&&html.slice(panelStart,panelStart+800).includes("recoverLiveShares();refreshLiveDurationOptions();"),"Shared chat entry restores GPS recovery");
 return checks;
}
console.log("GPS transport and integration wiring checks passed:",await runGpsTransportTests(html));


async function runBlockLifecycleTests(html){
 const start=html.indexOf("let blocksLoadGeneration=0;"),end=html.indexOf("let chatReadObserver=null;",start);
 if(start<0||end<=start)throw Error("Missing block lifecycle module");
 const actions=html.indexOf("let friendships=[];"),afterActions=html.indexOf("async function friendshipSnapshot(",actions);
 if(actions<0||afterActions<=actions)throw Error("Missing bounded friendship operations");
 const leaseStart=html.indexOf("function eventAttachmentLease("),leaseEnd=html.indexOf("\n// Storage list rows",leaseStart);
 if(leaseStart<0||leaseEnd<=leaseStart)throw Error("Missing actual operation lease");
 const source=html.slice(leaseStart,leaseEnd)+"\n"+html.slice(actions,afterActions)+"\n"+html.slice(start,end);
 const alice="00000000-0000-4000-8000-000000000001";
 const bob="00000000-0000-4000-8000-000000000002";
 const charlie="00000000-0000-4000-8000-000000000003";
 let checks=0;const check=(ok,message)=>{checks++;if(!ok)throw Error(message);};
 const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {resolve,promise};};
 const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
 function harness(){
  const nodes=new Map(),calls=[],observed=[],historyRetired=[];let click,closed=0,answer;
  const document={querySelectorAll:()=>[],getElementById(id){if(!nodes.has(id))nodes.set(id,{value:id==="messageRecipient"?bob:"",textContent:"",disabled:false,addEventListener(name,fn){click=fn;}});return nodes.get(id);}};
  const env={alice,document,api:async(path,options,canSend)=>{calls.push({path,options,canSend});return await answer(path,options);},observeLiveBlock:id=>observed.push(id),retireActivityHistoryForMember:id=>historyRetired.push(id),closeChatLocations:()=>closed++,navigator:{onLine:true},directoryVisible:()=>false,renderNearbyPage(){},recToggle:{disabled:true,checked:false},refreshMemberRecommendations(){},clearMemberSearch(){},scheduleMemberSearch(){},nearbyPage:null,nearbyFlight:null,renderPeople(){},scheduleNearbySearch(){},memberNotice:i=>"member:"+i,chatText:i=>"chat:"+i};
  const hooks=new Function("env","const {document,api,observeLiveBlock,retireActivityHistoryForMember,closeChatLocations,navigator,directoryVisible,renderNearbyPage,recToggle,refreshMemberRecommendations,clearMemberSearch,scheduleMemberSearch,nearbyPage,nearbyFlight,renderPeople,scheduleNearbySearch,memberNotice,chatText}=env;let session={user:{id:env.alice}},liveSessionEpoch=0,logoutInProgress=false,blockedIds=[];function clearLivePrecisionChoice(){}\n"+source+"\nreturn {load:loadBlocks,reset(id){session={user:{id}};liveSessionEpoch++;blockedIds=[];blocksSnapshotKnown=false;blockWritePending=null;pendingLocationBlock=null;},blocked:()=>[...blockedIds]};")(env);
  const ready=async()=>{
   answer=()=>[];
   check(await hooks.load()&&calls.length===1,"Initial empty block list must be verified");
   calls.length=0;
  };
  return {hooks,calls,observed,historyRetired,ready,closed:()=>closed,click:()=>click(),respond:fn=>answer=fn};
 }
 {
  const h=harness(),d=deferred();await h.ready();
  h.respond((path,options)=>options?.method==="POST"?null:path.includes("blocked_id=gt.")?[]:d.promise);
  const pending=h.click();await flush();
  check(h.hooks.blocked().includes(bob)&&h.observed.includes(bob)&&h.closed()===1,"Successful block invalidates GPS and closes map before network reload returns");
  check(h.historyRetired.length===1&&h.historyRetired[0]===bob,"Block intent retires matching member history before the network reload returns");
  d.resolve([{blocked_id:bob}]);await pending;
 }
 {
  const h=harness(),d=deferred();h.respond(()=>d.promise);const pending=h.hooks.load();await flush();
  h.hooks.reset(charlie);h.hooks.reset(alice);
  check(!h.calls[0].canSend(),"Old block read cannot transmit after A-B-A account replacement");
  d.resolve([{blocked_id:bob}]);await pending;
  check(!h.observed.length&&!h.hooks.blocked().length,"Stale read cannot block or stop a new account's GPS");
  check(!h.historyRetired.length,"Stale block read must not retire another account's history");
 }
 {
  const h=harness(),d=deferred();await h.ready();
  h.respond(()=>d.promise);const pending=h.click();await flush();
  check(h.calls[0]?.options?.method==="POST"&&h.calls[0].canSend(),"Block is in flight before account replacement");
  h.hooks.reset(charlie);h.hooks.reset(alice);
  check(!h.calls[0].canSend(),"Old block mutation cannot transmit after account replacement");
  d.resolve(null);await pending;
  check(h.observed.length===1&&h.observed[0]===bob&&h.closed()===1&&!h.hooks.blocked().length,
   "Only the initial intent may stop GPS. A late mutation cannot affect the replacement session");
 }
 {
  const h=harness(),old=deferred();await h.ready();let count=0;
  h.respond((path,options)=>options?.method==="POST"?null:++count===1?old.promise:path.includes("blocked_id=gt.")?[]:[{blocked_id:bob}]);
  const prior=h.hooks.load();await flush();await h.click();old.resolve([]);await prior;
  check(h.hooks.blocked().includes(bob),"Pre-block read cannot undo confirmed block");
 }
 {
  const h=harness(),last=deferred();let page=0;
  h.respond(path=>++page===1?[{blocked_id:bob}]:last.promise);
  const pending=h.click();await flush();
  check(h.calls.length===2&&h.calls[1].path.includes("blocked_id=gt."+bob),"Verify initial list through the last page");
  last.resolve([]);await pending;
  check(!h.calls.some(c=>c.options.method)&&h.closed()===2&&h.observed.every(id=>id===bob)&&h.hooks.blocked().includes(bob),
   "Local intent and discovered block both retire the preview without sending a stale toggle");
  check(h.historyRetired.length===2&&h.historyRetired.every(id=>id===bob),"Both the intent and discovered block retire only the selected peer's history");
 }
 return checks;
}
console.log("GPS block lifecycle wiring checks passed:",await runBlockLifecycleTests(html));
