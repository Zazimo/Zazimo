// Actual application browser against a disposable local Supabase Auth/Storage stack.
// Core Auth, event roster, attendance and every Storage call remain real HTTP.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {execFileSync}=require('node:child_process');
const ORIGIN='http://127.0.0.1:8765',API='http://127.0.0.1:54321',URL0=ORIGIN+'/Zazimo/';
let stage='startup';
const step=value=>{stage=value;};

async function main(){
 const ids=JSON.parse(process.env.GALLERY_LOCAL_IDENTITIES||'[]'),key=process.env.GALLERY_LOCAL_KEY;
 const event=process.env.GALLERY_EVENT_ID,title=process.env.GALLERY_TITLE,photos=JSON.parse(process.env.GALLERY_PHOTOS||'[]');
 assert.equal(ids.length,4);assert.match(event,/^[a-f0-9-]{36}$/i);assert.equal(title,'Disposable private attachment gallery');
 assert.ok(key&&photos.length===28);
 const source=readFileSync(join(__dirname,'../index.html'),'utf8');
 // Replace only the declared endpoints in this ephemeral virtual page.
 const app=source.replace(/const API="[^"]+";/,'const API='+JSON.stringify(API)+';').replace(/const KEY="[^"]+";/,'const KEY='+JSON.stringify(key)+';');
 assert.ok(app.includes('const API="'+API+'"')&&app!==source);
 const core=new Set(['/rest/v1/events','/rest/v1/event_participants','/rest/v1/profiles',
  '/rest/v1/event_coordinators','/rest/v1/event_chat_messages','/rest/v1/event_chat_photos','/rest/v1/rpc/my_profile_details']);
 const browser=await chromium.launch();
 const contexts=[],pages=[],requests=[],errors=[];
 try{
  for(const [i,width] of [1280,390,1280,390].entries()){
   step('real-login-'+i);
   const ctx=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block',acceptDownloads:true,locale:'de-DE'});contexts.push(ctx);
   const p=await ctx.newPage();pages.push(p);p.setDefaultTimeout(15000);
   p.on('pageerror',()=>errors.push('page-error'));
   await p.route('**/*',route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin===ORIGIN&&req.isNavigationRequest()&&u.pathname.startsWith('/Zazimo/'))return route.fulfill({contentType:'text/html',body:app});
    if(u.origin!==API)return route.abort();
    if(u.pathname.startsWith('/storage/v1/')){
      const payload=req.method()==='POST'&&u.pathname.endsWith('/list/event-attachments')?req.postDataJSON():null;
      requests.push({account:i,path:u.pathname,method:req.method(),offset:payload?.offset,prefix:payload?.prefix});
      return route.continue();
    }
    if(u.pathname.startsWith('/auth/v1/')||core.has(u.pathname)){
      requests.push({account:i,path:u.pathname,method:req.method()});return route.continue();
    }
    const headers={'access-control-allow-origin':ORIGIN,'access-control-allow-methods':'GET,POST,PATCH,DELETE,OPTIONS','access-control-allow-headers':'apikey,authorization,content-type,prefer'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    return route.fulfill({json:u.pathname.endsWith('/is_platform_admin')?false:[],headers});
   });
   await p.goto(URL0);await p.locator('#languageSelect').selectOption('de');
   if(await p.locator('#authOpen').isVisible())await p.locator('#authOpen').click();
   await p.locator('#email').fill(ids[i].email);await p.locator('#password').fill(ids[i].password);
   await p.locator('#loginBtn').click();
   await p.waitForFunction(uid=>session?.user?.id===uid,ids[i].id);
   await p.locator('#newMemberGuide').waitFor();
  }
  const [owner,mobile,desktop,outsider]=pages;
  console.log('PASS: four distinct real browser Auth sign-ins');
  const card=p=>p.locator('#activities > .card').filter({hasText:title});
  const detail=async p=>{
    await p.evaluate(()=>refreshRemote());await card(p).waitFor();
    await card(p).getByRole('button',{name:'Details ansehen',exact:true}).click();
    await p.locator('#eventDialog').waitFor();
  };
  step('outsider-detail');
  await detail(outsider);assert.equal(await outsider.locator('#eventChatOpen').isVisible(),false);
  assert.equal(requests.filter(r=>r.account===3&&r.path.startsWith('/storage/v1/')).length,0);
  console.log('PASS: unrelated signed-in account has no private gallery entry');
  const galleryFor=p=>p.locator('dialog[data-event-files]');
  const galleryButton=(g,name)=>g.getByRole('button',{name,exact:true});
  async function takeDownload(p,g,button){
    const [download]=await Promise.all([p.waitForEvent('download'),button.click()]);
    assert.equal(await download.failure(),null);
    await g.locator(':scope > [role="status"]').getByText('Download gestartet.',{exact:true}).waitFor();
    return {name:download.suggestedFilename(),bytes:readFileSync(await download.path())};
  }
  const tile=(p,g,name)=>g.locator('.event-photo-tile').filter({has:p.getByRole('button',{name,exact:true})});
  const exact=photos.find(x=>x.name==='Late-original.png');
  const firstGroup=photos.find(x=>x.name==='Group-photo.png'&&x.uploader===2),lateGroup=photos.find(x=>x.name==='Group-photo.png'&&x.uploader===0);
  for(const [index,p,width] of [[1,mobile,390],[2,desktop,1280]]){
   step('open-gallery-'+width);
   await detail(p);await p.locator('#eventChatOpen').click();
   const chat=p.locator('dialog[data-event-chat]');
   await chat.getByRole('button',{name:'Fotogalerie',exact:true}).click();
   const g=galleryFor(p),more=galleryButton(g,'Mehr laden');
   await g.getByText('Angezeigt: 24',{exact:true}).waitFor();
   assert.equal(await g.getByRole('checkbox').count(),24);
   await galleryButton(g,'Alle angezeigten Fotos auswählen').click();
   assert.equal(await g.locator('input[type="checkbox"]:checked').count(),24);
   await galleryButton(g,'Auswahl aufheben').click();
   assert.equal(await g.locator('input[type="checkbox"]:checked').count(),0);
   step('full-pagination-'+width);
   await more.click();await g.getByText('Angezeigt: 26',{exact:true}).waitFor();
   await more.click();await g.getByText('Angezeigt: 28',{exact:true}).waitFor();
   assert.equal(await more.isVisible(),false);
   // Check all filenames including duplicate display names through the tile labels.
   const checkedNames=await g.getByRole('checkbox').evaluateAll(elements=>elements.map(x=>x.getAttribute('aria-label').replace(/^Foto auswählen: /,'')));
   assert.deepEqual(checkedNames.sort(),photos.map(x=>x.name).sort());
   assert.equal(await g.getByRole('checkbox').count(),28);
   assert.ok(requests.some(r=>r.account===index&&r.path.endsWith('/list/event-attachments')&&r.prefix===event+'/'+ids[0].id&&r.offset===100));
   assert.equal(await g.evaluate(el=>el.getBoundingClientRect().width<=innerWidth),true);
   console.log('PASS: real Storage offset 100 and all 28 gallery tiles at '+width+'px');
   step('original-zip-'+width);
   const original=await takeDownload(p,g,tile(p,g,exact.name).getByRole('button',{name:'Original herunterladen',exact:true}));
   assert.equal(original.name,exact.name);assert.deepEqual(original.bytes,Buffer.from(exact.bytes,'base64'));
   const group=tile(p,g,'Group-photo.png');
   assert.equal(await group.count(),2);
   await group.first().getByRole('checkbox').check();
   await group.last().getByRole('checkbox').check();
   await tile(p,g,exact.name).getByRole('checkbox').check();
   const zipButton=galleryButton(g,'Auswahl als ZIP herunterladen');
   const [zip]=await Promise.all([p.waitForEvent('download'),zipButton.click()]);
   assert.equal(await zip.failure(),null);assert.equal(zip.suggestedFilename(),'ZAZIMO-Fotos.zip');
   const members=JSON.parse(execFileSync('python3',['-c',[
    'import base64,json,sys,zipfile',
    'with zipfile.ZipFile(sys.argv[1]) as z:',
    ' assert z.testzip() is None',
    ' print(json.dumps([(m.filename,base64.b64encode(z.read(m)).decode()) for m in z.infolist()]))'
   ].join('\n'),await zip.path()],{encoding:'utf8'}));
   assert.deepEqual(members,[
    ['Group-photo.png',firstGroup.bytes],['Group-photo (2).png',lateGroup.bytes],['Late-original.png',exact.bytes]
   ]);
   console.log('PASS: real signed original and CRC verified ZIP exact bytes at '+width+'px');
  }
  // Existing signed previews expire by their original TTL. This test makes
  // no immediate revocation promise for URLs already issued; only NEW
  // requests after a legitimate organizer removal must be denied.
  step('organizer-remove');
  await detail(owner);await owner.locator('#eventMembersOpen').click();
  const roster=owner.locator('dialog[data-member-profile-dialog]');
  const mobileRow=roster.locator('.chat-identity').filter({has:owner.getByRole('button',{name:ids[1].name,exact:true})});
  await mobileRow.waitFor();owner.once('dialog',dialog=>dialog.accept());
  await mobileRow.getByRole('button',{name:'Entfernen',exact:true}).click();
  await roster.getByText('Teilnahme wurde geprüft.',{exact:true}).waitFor();
  await mobileRow.waitFor({state:'detached'});
  assert.ok(requests.some(r=>r.account===0&&r.path==='/rest/v1/event_participants'&&r.method==='DELETE'));
  step('removed-member-fresh-sign');
  const g=galleryFor(mobile);let downloads=0;
  mobile.on('download',()=>downloads++);
  const denied=mobile.waitForResponse(response=>{
   const req=response.request(),url=new URL(req.url());
   return req.method()==='POST'&&url.pathname.startsWith('/storage/v1/object/sign/event-attachments/')&&url.pathname.endsWith('Late-original.png')&&req.postDataJSON().expiresIn===60;
  });
  await tile(mobile,g,exact.name).getByRole('button',{name:'Original herunterladen',exact:true}).click();
  const denial=await denied;assert.ok(denial.status()>=400);
  await g.getByText('Download fehlgeschlagen.',{exact:true}).waitFor();
  assert.equal(downloads,0);
  step('removed-member-refresh');
  await galleryButton(g,'Aktualisieren').click();
  await mobile.waitForFunction(()=>{const dialog=document.querySelector('dialog[data-event-files]');return !!dialog&&!dialog.querySelector('.event-photo-grid[aria-busy]')&&
    (dialog.textContent.includes('Keine sichtbaren Anhänge.')||dialog.textContent.includes('Anhänge konnten nicht geladen werden.'));});
  assert.equal(await g.locator('.event-photo-tile').count(),0);
  assert.equal(await galleryButton(g,'Auswahl als ZIP herunterladen').isDisabled(),true);
  assert.equal(downloads,0);
  step('removed-member-close-gallery');
  await galleryButton(g,'Schließen').click();await g.waitFor({state:'detached'});
  const oldChat=mobile.locator('dialog[data-event-chat]');
  await oldChat.getByRole('button',{name:'Schließen',exact:true}).click();
  await oldChat.waitFor({state:'detached'});
  await mobile.locator('#closeDetail').click();
  await mobile.locator('#eventDialog').waitFor({state:'hidden'});
  // The native close event retires the linked activity URL asynchronously.
  // Wait for that real state transition, otherwise refresh can reopen it
  // over the normal activity card before the next UI click.
  await mobile.waitForFunction(()=>!new URL(location.href).searchParams.has('event'));
  step('removed-member-reopen-detail');
  await detail(mobile);
  assert.equal(await mobile.locator('#eventChatOpen').isVisible(),false);
  step('retained-member-download');
  // A different still-enrolled member retains ordinary access.
  const g2=galleryFor(desktop);
  const retained=await takeDownload(desktop,g2,tile(desktop,g2,exact.name).getByRole('button',{name:'Original herunterladen',exact:true}));
  assert.deepEqual(retained.bytes,Buffer.from(exact.bytes,'base64'));
  assert.deepEqual(errors,[]);
  console.log('PASS: removed attendee denied fresh signing, gallery cleared, no new entry, other attendee retained access');
 }finally{for(const context of contexts)await context.close();await browser.close();}
}
main().catch(()=>{console.error('FAIL_STAGE: '+stage);process.exitCode=1;});
