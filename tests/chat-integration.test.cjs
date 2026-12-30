const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');

test('inline application scripts compile without starting the app', () => {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.some(m => m[1].includes('function loadMessages(')));
  scripts.forEach((m, i) => new vm.Script(m[1], {filename: 'index.html script ' + i}));
});

test('panel starts its timer and thread even if overview stalls, and stops when closed',async()=>{
  const start=html.indexOf('async function openMessagePanel(');
  const end=html.indexOf('document.getElementById("messagesOpen").addEventListener',start);
  assert.ok(start>=0&&end>start);
  const calls=[],gate=Promise.withResolvers(),gpsGate=Promise.withResolvers();
  let recoveries=0,durationChecks=0;
  let tick,hidden=false;
  const panel={classList:{remove(){},contains:()=>hidden},scrollIntoView(){}};
  const document={hidden:false,getElementById:()=>panel},session={user:{id:"viewer"}};
  const open=vm.runInNewContext(html.slice(start,end)+'\nopenMessagePanel',{
    document,session,messagePanelGeneration:1,stopMessageRefresh(){},refreshProfiles(){},loadBlocks(){},refreshVisibleQuotas(){},
    recoverLiveShares(){recoveries++;return gpsGate.promise;},refreshLiveDurationOptions(){durationChecks++;},
    setInterval(fn,ms){assert.equal(ms,15000);tick=fn;},
    loadConversationOverview(periodic=false){calls.push(["overview",periodic]);return gate.promise;},
    loadMessages(periodic=false){calls.push(["thread",periodic]);},
    refreshOpenedLocations(){calls.push(["locations"]);}
  });
  const pending=open();
  await new Promise(done=>setImmediate(done));
  assert.deepEqual(calls,[["overview",false],["thread",false]]);
  assert.equal(recoveries,1);assert.equal(durationChecks,1);
  document.hidden=true;tick();assert.equal(calls.length,2);
  document.hidden=false;tick();
  assert.deepEqual(calls.slice(2),[["overview",true],["thread",true],["locations"]]);
  hidden=true;tick();assert.equal(calls.length,5);
  gate.resolve();await pending;gpsGate.resolve();
});

test('a later contact choice wins while a profile shortcut is loading',async()=>{
  const start=html.indexOf('async function openMessagePanel(');
  const end=html.indexOf('document.getElementById("messagesOpen").addEventListener',start);
  const gate=Promise.withResolvers(), loads=[];
  const select=Object.assign(new EventTarget(),{value:'prior'});
  const panel={classList:{remove(){},contains:()=>false},scrollIntoView(){}};
  const document={hidden:false,getElementById:id=>id==='messageRecipient'?select:panel};
  let tick;
  const open=vm.runInNewContext(html.slice(start,end)+'\nopenMessagePanel',{
    document,session:{user:{id:'viewer'}},CustomEvent,stopMessageRefresh(){},messagePanelGeneration:1,
    refreshProfiles:()=>gate.promise,loadBlocks(){},refreshVisibleQuotas(){},recoverLiveShares(){},refreshLiveDurationOptions(){},setInterval(fn){tick=fn;},
    loadConversationOverview(){},loadMessages(){loads.push(select.value);},refreshOpenedLocations(){}
  });
  const pending=open('A');
  select.value='B';
  select.dispatchEvent(new Event('input'));
  select.dispatchEvent(new Event('change'));
  gate.resolve();
  await pending;
  assert.equal(select.value,'B');
  tick();
  assert.ok(loads.length>0);
  assert.ok(loads.every(id=>id==='B'));
});

test('a failed contact list refresh does not empty a conversation in the same session',async()=>{
  const start=html.indexOf('let profileRefreshFlight=');
  const end=html.indexOf('function updateRecipients()',start);
  const select={value:'A'};
  const context={
    session:{user:{id:'viewer'},access_token:'token'},avatarAccountEpoch:1,logoutInProgress:false,AbortController,setTimeout,clearTimeout,publicProfiles:[{id:'A'}],navigator:{onLine:true},
    api:async()=>{throw Error('offline');},refreshLikeProfiles(){},
    updateRecipients(){select.value=context.publicProfiles[0]?.id||'';}
  };
  const leaseStart=html.indexOf('function eventAttachmentLease('),leaseEnd=html.indexOf('\n// Storage list rows',leaseStart);
  assert.ok(leaseStart>=0&&leaseEnd>leaseStart);context.performance=performance;
  await vm.runInNewContext(html.slice(leaseStart,leaseEnd)+'\n'+html.slice(start,end)+'\nrefreshProfiles()',context);
  assert.equal(select.value,'A');
});
