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
  const calls=[],gate=Promise.withResolvers();
  let tick,hidden=false;
  const panel={classList:{remove(){},contains:()=>hidden},scrollIntoView(){}};
  const document={hidden:false,getElementById:()=>panel},session={user:{id:"viewer"}};
  const open=vm.runInNewContext(html.slice(start,end)+'\nopenMessagePanel',{
    document,session,messagePanelGeneration:1,stopMessageRefresh(){},refreshProfiles(){},loadBlocks(){},
    setInterval(fn,ms){assert.equal(ms,15000);tick=fn;},
    loadConversationOverview(periodic=false){calls.push(["overview",periodic]);return gate.promise;},
    loadMessages(periodic=false){calls.push(["thread",periodic]);},
    refreshOpenedLocations(){calls.push(["locations"]);}
  });
  const pending=open();
  await new Promise(done=>setImmediate(done));
  assert.deepEqual(calls,[["overview",false],["thread",false]]);
  document.hidden=true;tick();assert.equal(calls.length,2);
  document.hidden=false;tick();
  assert.deepEqual(calls.slice(2),[["overview",true],["thread",true],["locations"]]);
  hidden=true;tick();assert.equal(calls.length,5);
  gate.resolve();await pending;
});
