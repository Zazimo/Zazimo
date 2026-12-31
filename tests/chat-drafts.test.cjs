const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '../index.html'), 'utf8');
function section(start, end) {
  const i = html.indexOf(start), j = html.indexOf(end, i);
  assert.ok(i >= 0 && j > i);
  return html.slice(i, j);
}
function setup(confirmation, refresh = () => {}, transport = {}) {
  const post = Promise.withResolvers();
  let serial = 0;
  const sent = [];
  const events = {};
  const nodes = {};
  const getElementById = id => nodes[id] ??= {
    value: '', textContent: '', querySelectorAll: () => [], replaceChildren() {},
    addEventListener(name, fn) { events[name] = fn; }
  };
  const field = getElementById('messageBody');
  const recipient = getElementById('messageRecipient');
  const session = {user:{id:'me'}};
  const noop = () => {};
  vm.runInNewContext(section('let messageDraftRecipient=', 'let messageLocationGeneration=') +
    section('const memberNotices=', 'const likeQuotaSelector=') +
    section('let messageSendPending=', 'document.getElementById("authOpen")'), {
    document: {getElementById}, session, blockedIds: [], blocksSnapshotKnown:true, blockWritePending:null, messageLoadGeneration:0, friendshipConnectionGeneration:0, friendshipBlockGeneration:0, currentLanguage:'sk',
    lastRenderedConversation:'',lastRenderedMessagesSignature:'',stopChatReads:noop,
    chatPhoto:transport.photo||null,photoInput:{},photoRemove:{},
    chatPhotoLimitNotice:()=> 'full',eventFileLabels:()=>({chatLimit:'full'}),
    clearChatPhoto(){transport.removed=true;},chatPhotoFailed:false,preparingChatPhoto:false,invalidateMessageLocation:noop,
    navigator: {onLine:true},AbortController,
    setTimeout:transport.schedule||setTimeout,clearTimeout:transport.cancel||clearTimeout,
    crypto: {randomUUID: () => String(++serial)}, sendText: String, loadMessages: ()=>refresh("thread"),
    updateBlockButton: noop, refreshDailyQuotas: noop, loadConversationOverview: ()=>refresh("overview"),
    api: (url, opts, canSend) => {
      if(transport.request)return transport.request(url,opts,canSend);
      if(opts?.method!=='POST')return Promise.resolve(confirmation);
      assert.equal(canSend(),true);
      sent.push(JSON.parse(opts.body));
      return post.promise;
    }
  });
  const switchTo = id => { recipient.value = id; events.change({detail:{deferLoad:true}}); };
  const type = value => { field.value = value; events.input(); };
  switchTo('A');
  type('hello');
  const button={disabled:false};
  const submit = () => events.submit({preventDefault:noop,currentTarget:{querySelector:()=>button}});
  return {field, status:getElementById('messageStatus'), button, post, done:submit(), sent, submit, switchTo, type, session};
}
for (const mode of ['success','verified','unconfirmed']) {
  test('recipient switch during send: '+mode, async () => {
    const c = setup(mode === 'verified' ? [{body:'hello'}] : []);
    c.switchTo('B');
    c.type('hello');
    if (mode === 'success') c.post.resolve();
    else c.post.reject(Error('timeout'));
    await c.done;
    assert.equal(c.field.value, 'hello');
    c.switchTo('A');
    assert.equal(c.field.value, mode === 'unconfirmed' ? 'hello' : '');
    c.switchTo('B');
    assert.equal(c.field.value, 'hello');
  });
}
test('new edits survive a delayed send confirmation', async () => {
  const c = setup([]);
  c.type('new text');
  c.switchTo('B');
  c.post.resolve();
  await c.done;
  c.switchTo('A');
  assert.equal(c.field.value, 'new text');
});

test('uncertain retry keeps its ID even after sending to another contact', async () => {
  const c = setup([]);
  c.post.reject(Error('timeout'));
  await c.done;
  c.switchTo('B');
  c.type('hello');
  await c.submit();
  c.switchTo('A');
  await c.submit();
  assert.deepEqual(c.sent.map(m => m.id), ['1','2','1']);
  c.type('changed');
  await c.submit();
  assert.equal(c.sent[3].id, '3');
});
test('confirmed sends can be repeated intentionally with a fresh ID', async () => {
  const c = setup([]);
  c.post.resolve();
  await c.done;
  c.type('hello');
  await c.submit();
  assert.deepEqual(c.sent.map(m => m.id), ['1','2']);
});
function overview() {
  const requests = [];
  const summary = {textContent:'initial'};
  const session = {user:{id:'me'}, access_token:'one'};
  const panel={classList:{contains:()=>false}};
  const load = vm.runInNewContext(section('async function readEventAttachmentMetadata(', '// Storage list rows are untrusted metadata.') +
    section('let conversationOverviewGeneration=', 'const chatMessages=') + '\nloadConversationOverview', {
    session, avatarAccountEpoch:1, logoutInProgress:false, navigator:{onLine:true}, messageCache:[],
    AbortController, setTimeout, clearTimeout, performance,
    document:{hidden:false,getElementById:id=>id==='messagesPanel'?panel:summary}, chatText:()=> 'error',
    updateMessageSummary:()=>{summary.textContent='updated';},
    api:()=>{const r=Promise.withResolvers();requests.push(r);return r.promise;}
  });
  return {load, requests, session, summary};
}
for(const failed of [false,true]) test('obsolete account overview ignores '+(failed?'error':'success'),async()=>{
  const c=overview();
  const done=c.load();
  c.session.user.id='other-account';
  c.session.access_token='two';
  if(failed)c.requests[0].reject(Error('timeout'));
  else c.requests[0].resolve([]);
  await done;
  assert.equal(c.summary.textContent,'initial');
});
test('same-account token renewal does not discard an otherwise valid overview',async()=>{
  const c=overview();
  const done=c.load();
  c.session.access_token='two';
  c.requests[0].resolve([]);
  await done;
  assert.equal(c.summary.textContent,'updated');
});
test('periodic overview lets slow loads finish and releases after failure',async()=>{
  const c=overview();
  const first=c.load(true);
  const tick=c.load(true);
  assert.equal(c.requests.length,1);
  c.requests[0].reject(Error('timeout'));
  await Promise.all([first,tick]);
  const next=c.load(true);
  c.requests[1].resolve([]);
  await next;
  assert.equal(c.summary.textContent,'updated');
});

for (const recovered of [false,true]) test('confirmed send frees the composer before stuck reads settle, recovered='+recovered, async()=>{
  const pending=[];
  const h=setup([{body:'hello'}],kind=>{
    const gate=Promise.withResolvers();
    pending.push({kind,...gate});
    return gate.promise;
  });
  assert.equal(h.button.disabled,true);
  await h.submit();
  assert.equal(h.sent.length,1);
  if(recovered)h.post.reject(Error('offline'));else h.post.resolve();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(pending.map(x=>x.kind),['overview','thread']);
  assert.equal(h.button.disabled,false);
  assert.equal(h.field.value,'');
  h.switchTo('B');
  h.type('next');
  const second=h.submit();
  assert.equal(h.sent.length,2);
  assert.equal(h.sent[1].recipient_id,'B');
  h.type('later draft');
  pending[0].reject(Error('timeout'));pending[1].resolve();
  await Promise.all([h.done,second]);
  assert.equal(h.field.value,'later draft');
  assert.equal(h.button.disabled,false);
  for(const entry of pending.slice(2))entry.resolve();
});

function stalledDelivery(stage){
  const timers=new Map(),posts=[],signals=[],stuck=Promise.withResolvers();
  let first=true;
  const h=setup([],()=>{},{schedule(fn,ms){timers.set(fn,ms);return fn;},cancel(fn){timers.delete(fn);},
    request(url,opts,canSend){
      signals.push(opts.signal);
      if(opts.method!=='POST')return stage==='lookup'?stuck.promise:Promise.resolve([]);
      if(first&&stage==='before dispatch'){
        first=false;
        return stuck.promise.then(()=>{if(canSend())posts.push(JSON.parse(opts.body));});
      }
      assert.equal(canSend(),true);
      posts.push(JSON.parse(opts.body));
      if(!first)return Promise.resolve();
      first=false;
      return stage==='lookup'?Promise.reject(Error("offline")):stuck.promise;
    }});
  return {h,posts,signals,stuck,timers};
}
for(const stage of ['before dispatch','after dispatch','lookup']){
 test('timeout during '+stage+' frees send and rejects a late response',async()=>{
  const {h,posts,signals,stuck,timers}=stalledDelivery(stage);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(timers.size,1);
  const [[expire,ms]]=timers;
  assert.equal(ms,stage==='lookup'?15000:45000);
  expire();
  await h.done;
  assert.equal(timers.size,0);
  assert.equal(h.button.disabled,false);
  assert.equal(h.field.value,'hello');
  assert.equal(signals.at(-1).aborted,true);
  await h.submit();
  assert.equal(h.field.value,'');
  assert.equal(timers.size,0);
  h.type('new draft');
  stuck.resolve([{body:'hello'}]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(h.field.value,'new draft');
  assert.deepEqual(posts.map(m=>m.id),stage==='before dispatch'?['2']:['1','1']);
 });
}

test('changing contacts forgets an unsent location pin, but preserves ordinary drafts',async()=>{
  const c=setup([]);
  c.post.resolve();
  await c.done;
  const pin='📍 Standort: 48.13714, -11.57540';
  c.type(pin);
  c.switchTo('A');
  assert.equal(c.field.value,pin);
  c.switchTo('B');
  assert.equal(c.field.value,'');
  c.type('📍 Standort: Hauptbahnhof');
  c.switchTo('A');
  assert.equal(c.field.value,'');
  c.switchTo('B');
  assert.equal(c.field.value,'📍 Standort: Hauptbahnhof');
  assert.equal(c.sent.length,1);
});


function photoDraft() {
  const calls=[];
  const gate={count:5,paid:false,calls,photo:{user:'me',target:'A',jpeg:'synthetic',version:7},
    async request(path,options,current) {
      calls.push({path,body:options.body,current:current()});
      if(path.startsWith('/rest/v1/chat_photos?')){
        if(gate.delay)return gate.delay.promise;
        if(gate.noHint)throw Error('offline hint');
        return Array.from({length:Math.max(0,gate.count-4)},(_,i)=>({message_id:String(i)}));
      }
      if(path.startsWith('/rest/v1/premium_entitlements?'))return gate.paid?[{user_id:'me'}]:[];
      if(path==='/rest/v1/rpc/send_chat_photo'){
        if(gate.reject)throw Error(gate.reject);
        return [];
      }
      return [];
    }};
  return gate;
}
for(const [count,paid,allowed] of [[4,false,true],[5,false,false],[5,true,true],[19,true,true],[20,true,false],[17,false,false]]){
  test('private photo preflight with '+count+' saved and Premium '+paid,async()=>{
    const gate=Object.assign(photoDraft(),{count,paid});
    const c=setup([],()=>{},gate);
    await c.done;
    const reads=gate.calls.filter(x=>!x.body);
    assert.equal(reads.length,count<5||count>=20?1:2);
    assert.ok(gate.calls.every(x=>x.current));
    assert.equal(reads[0].path,'/rest/v1/chat_photos?select=message_id&author=eq.me&viewer=eq.A&offset=4&limit=16');
    if(reads.length===2)assert.equal(reads[1].path,'/rest/v1/premium_entitlements?select=user_id&user_id=eq.me&valid_until=gt.now&limit=1');
    assert.equal(gate.calls.filter(x=>x.body).length,Number(allowed));
    assert.equal(c.button.disabled,false);
    assert.equal(!!gate.removed,allowed);
    if(!allowed){
      assert.equal(c.field.value,'hello');assert.equal(c.status.textContent,'full');
      gate.count=4;
      await c.submit();
      assert.equal(c.field.value,'');
      assert.equal(gate.calls.filter(x=>x.body).length,1);
    }
  });
}
test('an uncertain retry can recover a send that occupied the final slot',async()=>{
  const gate=Object.assign(photoDraft(),{count:4,reject:'timeout'});
  const c=setup([],()=>{},gate);
  await c.done;
  gate.count=5;gate.reject=null;
  await c.submit();
  const posts=gate.calls.filter(x=>x.body);
  assert.equal(posts.length,2);
  assert.equal(posts[1].body,posts[0].body);
  assert.equal(gate.calls.filter(x=>x.path.includes('chat_photos?')).length,1);
  assert.equal(c.field.value,'');
});
test('failed hint defers to the server and a definitive rejection rechecks before retry',async()=>{
  const gate=Object.assign(photoDraft(),{noHint:true,reject:'chat_photo_limit'});
  const c=setup([],()=>{},gate);
  await c.done;
  assert.equal(c.field.value,'hello');assert.equal(c.status.textContent,'full');
  gate.noHint=false;
  await c.submit();
  assert.equal(c.field.value,'hello');
  assert.equal(gate.calls.filter(x=>x.body).length,1);
  assert.equal(gate.calls.filter(x=>x.path.includes('chat_photos?')).length,2);
});
for(const change of ['contact','caption','account']){
  test('photo preflight cancels when changing '+change,async()=>{
    const gate=Object.assign(photoDraft(),{delay:Promise.withResolvers()});
    const c=setup([],()=>{},gate);
    if(change==='contact')c.switchTo('B');
    if(change==='caption')c.type('a new caption');
    if(change==='account')c.session.user.id='other';
    gate.delay.resolve([]);
    await c.done;
    assert.equal(gate.calls.length,1);
    assert.equal(gate.calls[0].body,undefined);
    assert.equal(!!gate.removed,false);
  });
}


function photoPreparationHarness(){
 const timers=new Map(),nodes={},canvases=[],pending=[];
 const getElementById=id=>nodes[id]??={value:'',files:[],textContent:'',hidden:true,required:true,disabled:false,
   removeAttribute(name){delete this[name];},addEventListener(){},classList:{contains:()=>false}};
 getElementById('messageRecipient').value='peer';
 const session={user:{id:'me'}};
 const vmContext=vm.createContext({
  document:{getElementById,createElement(name){assert.equal(name,'canvas');const c={width:0,height:0,getContext:()=>({fillRect(){},drawImage(){}}),
   toDataURL:()=> 'data:image/jpeg;base64,/9j/AAAA'};canvases.push(c);return c;}},
  session,avatarAccountEpoch:1,logoutInProgress:false,blockedIds:[],currentLanguage:'sk',AbortController,performance,photoPlanText:()=> 'full',
  setTimeout(fn,ms){timers.set(fn,ms);return fn;},clearTimeout(fn){timers.delete(fn);},
  createImageBitmap(){const gate=Promise.withResolvers();pending.push(gate);return gate.promise;}
 });
 vm.runInContext(section('async function readEventAttachmentMetadata(', '// Storage list rows are untrusted metadata.')+
  section('let chatPhoto=null,','function addPrivatePhoto('),vmContext);
 const input=getElementById('chatPhotoInput');
 function select(file={size:100,type:'image/jpeg'}){input.files=[file];return input.onchange();}
 function resolve(i){const image={width:3,height:2,closed:0,close(){this.closed++;}};pending[i].resolve(image);return image;}
 return {timers,nodes,select,resolve,pending,canvases,read:expr=>vm.runInContext(expr,vmContext)};
}
test('private photo decode deadline unlocks without silently sending text; late bitmap is closed',async()=>{
 const h=photoPreparationHarness(),first=h.select();
 assert.equal(h.read('preparingChatPhoto'),true);assert.equal(h.nodes.chatPhotoRemove.hidden,false);
 const [[expire,ms]]=h.timers;assert.equal(ms,20000);expire();await first;
 assert.equal(h.read('preparingChatPhoto'),false);assert.equal(h.read('chatPhotoFailed'),true);
 assert.equal(h.read('chatPhoto'),null);assert.equal(h.nodes.messageBody.required,true);
 const next=h.select(),fresh=h.resolve(1);await next;
 assert.equal(h.read('chatPhoto.jpeg'),'/9j/AAAA');assert.equal(fresh.closed,1);
 assert.equal(h.canvases[0].width,0);assert.equal(h.nodes.messageBody.required,false);
 const late=h.resolve(0);await new Promise(r=>setImmediate(r));
 assert.equal(late.closed,1);assert.equal(h.read('chatPhoto.jpeg'),'/9j/AAAA');assert.equal(h.timers.size,0);
});
test('private photo removal aborts preparation and late decoding cannot restore an attachment',async()=>{
 const h=photoPreparationHarness(),first=h.select();h.read('clearChatPhoto()');await first;
 const late=h.resolve(0);await new Promise(r=>setImmediate(r));
 assert.equal(late.closed,1);assert.equal(h.read('chatPhoto'),null);
 assert.equal(h.read('preparingChatPhoto'),false);assert.equal(h.read('chatPhotoFailed'),false);
 assert.equal(h.nodes.chatPhotoPreview.hidden,true);assert.equal(h.timers.size,0);
});
test('private photo invalid input never starts native decode',async()=>{
 const h=photoPreparationHarness();await h.select({size:0,type:'image/jpeg'});
 assert.equal(h.pending.length,0);assert.equal(h.read('chatPhotoFailed'),true);
 assert.equal(h.read('preparingChatPhoto'),false);assert.equal(h.timers.size,0);
});
