// Browse the normal attendee UI with synthetic Auth, event and private Storage responses.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const viewer = id(1), host = id(2), trip = id(3);
const holders = [host, id(4), id(8)], originals = [
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64'),
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+M8AAAICAQB7CYF4AAAAAElFTkSuQmCC', 'base64')
];
originals.push(Buffer.from(originals[0]));
const name = i => id(i + 5) + (i===2 ? '-..\\..\\outside.png' : '-Group-photo.png');

async function check(browser, width) {
  const page = await browser.newPage({viewport:{width,height:844}, locale:'de-DE',
    serviceWorkers:'block', acceptDownloads:true});
  page.setDefaultTimeout(7500);
  const errors = [];
  let refuseSigning = false, wrongSigning = false, refuseListing = false, uploadRequests = 0;
  let paged = false, partialDownload = false, forgedPhoto = false;
  const secondPages = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin === 'https://zazimo.test' && url.pathname === '/') {
      return route.fulfill({path:path.join(__dirname, '..', 'index.html')});
    }
    const p = url.pathname;
    if (req.method() === 'OPTIONS') return route.fulfill({status:204, headers:{'access-control-allow-origin':'https://zazimo.test','access-control-allow-methods':'GET, POST','access-control-allow-headers':'apikey, authorization, content-type'}});
    if (p === '/storage/v1/object/list/event-attachments') {
      assert.equal((await req.allHeaders()).authorization, 'Bearer synthetic-free-session');
      const {prefix,offset,limit,sortBy} = req.postDataJSON();
      assert.deepEqual(sortBy,{column:'name',order:'asc'});
      assert.equal(limit,100);
      assert.ok(offset === 0 || offset === 100);
      if(offset===100)secondPages.push(prefix);
      if(refuseListing)return route.fulfill({status:403,json:{message:'Access changed'}});
      if (prefix === trip) return route.fulfill({json:[...holders.map(name => ({name})),{name:'-'.repeat(36)},null,{name:'../outside'}]});
      const i = holders.indexOf(prefix.split('/')[1]);
      if (paged && i===1 && offset===0) {
        return route.fulfill({json:Array.from({length:100},(_,n)=>({id:id(n+100),name:'000-'+n+'.pdf'}))});
      }
      assert.ok(i>=0,'listing must not address an invalid uploader folder');
      return route.fulfill({json:[{id:id(i + 7), name:name(i)},null,
        {id:id(90),name:'../other.png'},{id:id(91),name:'nested/photo.png'},
        {id:id(92),name:'\u0000hidden.png'},{id:id(93),name:'.'},
        {id:id(94),name:'..'},{id:id(95),name:42}]});
    }
    if (req.method() === 'POST' && p.startsWith('/storage/v1/object/sign/event-attachments/')) {
      assert.equal((await req.allHeaders()).authorization, 'Bearer synthetic-free-session');
      const i = holders.indexOf(p.split('/').at(-2));
      assert.ok(i >= 0);
      assert.equal(decodeURIComponent(p.split('/').at(-1)), name(i));
      if (refuseSigning) return route.fulfill({status:503, json:{message:'Offline fixture'}});
      const target=wrongSigning?(i+1)%holders.length:i;
      return route.fulfill({json:{signedURL:'/object/sign/event-attachments/'+trip+'/'+holders[target]+'/'+encodeURIComponent(name(target))+'?token=mock-'+target}});
    }
    const signed = url.searchParams.get('token')?.match(/^mock-(0|1|2)$/);
    if (p.startsWith('/storage/v1/object/sign/event-attachments/') && signed) {
      const i=Number(signed[1]);
      assert.equal(p,'/storage/v1/object/sign/event-attachments/'+trip+'/'+holders[i]+'/'+encodeURIComponent(name(i)));
      if(partialDownload)return route.fulfill({status:206,contentType:'image/png',headers:{'content-range':'bytes 0-7/'+originals[i].length},body:originals[i].subarray(0,8)});
      if(forgedPhoto)return route.fulfill({contentType:'image/png',body:Buffer.from('<html>not an original photo</html>')});
      return route.fulfill({contentType:'image/png',body:originals[i]});
    }
    if (req.method() === 'POST' && p.startsWith('/storage/v1/object/event-attachments/')) {
      assert.equal((await req.allHeaders()).authorization, 'Bearer synthetic-free-session');
      assert.ok(p.startsWith('/storage/v1/object/event-attachments/' + trip + '/' + viewer + '/'));
      uploadRequests++;
      return route.fulfill({json:{Key:'synthetic-upload'}});
    }
    if (p.startsWith('/rest/v1/')) return route.fulfill({json:[]});
    return route.abort();
  });
  await page.goto('https://zazimo.test/');
  await page.evaluate(({viewer,host,trip}) => {
    session = {user:{id:viewer}, access_token:'synthetic-free-session'};
    participants = [{event_id:trip,user_id:viewer}];
    // Capture the actual API context guard before token refresh could dispatch.
    window.galleryRequests=[];
    window.galleryBlobURLs=[];window.galleryRevokedURLs=[];
    const createURL=URL.createObjectURL.bind(URL),revokeURL=URL.revokeObjectURL.bind(URL);
    URL.createObjectURL=blob=>{const url=createURL(blob);window.galleryBlobURLs.push(url);return url;};
    URL.revokeObjectURL=url=>{window.galleryRevokedURLs.push(url);return revokeURL(url);};
    const originalApi=api;
    api=async function(path,options,canSend,...rest){
      const captured={path,guard:canSend,signal:options?.signal};
      if(path.startsWith('/storage/v1/object/')&&path.includes('event-attachments'))
        window.galleryRequests.push(captured);
      const gate=path.startsWith('/storage/v1/object/list/event-attachments')&&JSON.parse(options.body).offset===100?window.galleryPageGate:
        path.startsWith('/storage/v1/object/event-attachments/')?window.galleryUploadGate:
        path.startsWith('/storage/v1/object/sign/event-attachments/')?
          (JSON.parse(options.body).expiresIn===60?window.gallerySignGate:window.galleryPreviewGate):null;
      const wait=()=>new Promise(resolve=>{
        if(gate===window.galleryUploadGate){
          gate.request=captured;
          gate.statusAtEntry=document.querySelector('dialog[data-event-files] > [role="status"]').textContent;
        }
        gate.release=resolve;gate.entered=true;
      });
      if(gate?.stage==='before')await wait();
      const result=await originalApi(path,options,canSend,...rest);
      if(gate?.stage==='after'){await wait();gate.finished=true;}
      return result;
    };
    showDetails({id:trip,name:'Synthetic meetup',organizer_id:host,
      date:new Date().toISOString(),capacity:4});
  }, {viewer,host,trip});
  // Open the chat and its file dialogs with different app languages. Member
  // titles and original filenames must stay unchanged.
  const localeCases=[
    ['sk','Fotogaléria','Prílohy','Stiahnuť originál','Zavrieť'],
    ['cs','Fotogalerie','Přílohy','Stáhnout originál','Zavřít'],
    ['pl','Galeria zdjęć','Załączniki','Pobierz oryginał','Zamknij'],
    ['hu','Fotógaléria','Mellékletek','Eredeti letöltése','Bezárás'],
    ['en','Photo gallery','Attachments','Download original','Close']
  ];
  const chat=page.locator('dialog[data-event-chat]');
  const files=page.locator('dialog[data-event-files]');
  const appLocale=await page.evaluate(()=>currentLanguage);
  for(const [language,title,attachments,original,close] of localeCases){
    await page.evaluate(lang=>{currentLanguage=lang;},language);
    await page.locator('#eventChatOpen').click();
    await chat.getByRole('button',{name:title,exact:true}).click();
    await files.getByRole('heading',{name:title+' · Synthetic meetup',exact:true}).waitFor();
    await files.getByRole('button',{name:original,exact:true}).first().waitFor();
    assert.equal(await files.getByRole('button',{name:'Group-photo.png',exact:true}).count(),2);
    if(language==='sk'){
      const skZip=files.getByRole('button',{name:'Stiahnuť výber ako ZIP',exact:true});
      assert.equal(await skZip.isDisabled(),true);
      await files.getByRole('button',{name:'Vybrať všetky zobrazené fotky'}).click();
      await files.getByText('Vybrané fotky: 3 / 3',{exact:true}).waitFor();
      assert.equal(await skZip.isEnabled(),true);
      await files.getByLabel('Vybrať súbor',{exact:true}).setInputFiles({
        name:'test.png',mimeType:'image/png',buffer:Buffer.from('not a photo')
      });
      await files.getByRole('button',{name:'Nahrať súbor'}).click();
      await files.getByText('Obsah súboru nezodpovedá formátu fotky.',{exact:true}).waitFor();
      assert.equal(uploadRequests,0);
    }
    await files.getByRole('button',{name:close,exact:true}).click();
    await chat.getByRole('button',{name:'📎 '+attachments,exact:true}).click();
    await files.getByRole('heading',{name:attachments+' · Synthetic meetup',exact:true}).waitFor();
    const fileButton=files.getByRole('button',{name:'Group-photo.png',exact:true}).first();
    await fileButton.waitFor();
    if(language==='sk'){
      await fileButton.click();
      await files.getByRole('link',{name:'Otvoriť súbor',exact:true}).waitFor();
      await files.getByRole('button',{name:'Stiahnuť fotku'}).first().waitFor();
    }
    await files.getByRole('button',{name:close,exact:true}).click();
    await page.keyboard.press('Escape');
    await chat.waitFor({state:'detached'});
  }
  await page.evaluate(lang=>{currentLanguage=lang;},appLocale);
  await page.locator('#eventChatOpen').click();
  await page.getByRole('button', {name:'Fotogalerie', exact:true}).click();
  const gallery = page.locator('dialog[data-event-files]'), status = gallery.getByRole('status');
  const firstOriginal = gallery.getByRole('button', {name:'Original herunterladen', exact:true}).first();
  const takeDownload = async button => {
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
    assert.equal(await download.failure(), null);
    await status.getByText('Download gestartet.', {exact:true}).waitFor();
    return download;
  };
  const photo = await takeDownload(firstOriginal);
  assert.equal(photo.suggestedFilename(), 'Group-photo.png');
  assert.deepEqual(await readFile(await photo.path()), originals[0]);

  await gallery.getByRole('button', {name:'Alle angezeigten Fotos auswählen', exact:true}).click();
  const checkboxes = gallery.getByRole('checkbox');
  assert.equal(await checkboxes.count(), 3);
  assert.equal(await gallery.locator('input[type="checkbox"]:checked').count(), 3);
  const zip = await takeDownload(gallery.getByRole('button', {name:'Auswahl als ZIP herunterladen', exact:true}));
  assert.equal(zip.suggestedFilename(), 'ZAZIMO-Fotos.zip');
  const members = JSON.parse(execFileSync('python3', ['-c', [
    'import base64, json, sys, zipfile',
    'with zipfile.ZipFile(sys.argv[1]) as archive:',
    '    assert archive.testzip() is None',
    '    print(json.dumps([(m.filename, base64.b64encode(archive.read(m)).decode()) for m in archive.infolist()]))'
  ].join('\n'), await zip.path()], {encoding:'utf8'}));
  assert.deepEqual(members, originals.map((bytes, i) => [
    i===2 ? '_.._outside.png' : i===1 ? 'Group-photo (2).png' : 'Group-photo.png', bytes.toString('base64')
  ]));

  // A 2xx status alone does not mean the complete original was returned.
  // Never hand a partial response to the browser or include it in a ZIP.
  const beforePartial=await page.evaluate(()=>window.galleryBlobURLs.length);
  partialDownload=true;
  await firstOriginal.click();
  await status.getByText('Download fehlgeschlagen.',{exact:true}).waitFor();
  assert.equal(await firstOriginal.isEnabled(),true);
  const partialZipControl=gallery.getByRole('button',{name:'Auswahl als ZIP herunterladen',exact:true});
  await partialZipControl.click();
  await status.getByText('ZIP-Download fehlgeschlagen. Bitte versuche es erneut.',{exact:true}).waitFor();
  assert.equal(await partialZipControl.isEnabled(),true);
  assert.equal(await gallery.locator('input[type="checkbox"]:checked').count(),3);
  assert.equal(await page.evaluate(()=>window.galleryBlobURLs.length),beforePartial);
  partialDownload=false;
  assert.deepEqual(await readFile(await (await takeDownload(firstOriginal)).path()),originals[0]);
  const fullResponseChecks=await page.evaluate(()=>[
    isCompleteEventAttachmentResponse(new Response(Uint8Array.of(1),{status:200})),
    isCompleteEventAttachmentResponse(new Response(Uint8Array.of(1),{status:206})),
    isCompleteEventAttachmentResponse(new Response(Uint8Array.of(1),{status:201})),
    isCompleteEventAttachmentResponse(new Response(Uint8Array.of(1),{status:200,headers:{'Content-Range':'bytes 0-0/2'}}))
  ]);
  assert.deepEqual(fullResponseChecks,[true,false,false,false]);

  // A file name and successful Storage MIME response are not sufficient.
  // Reject a direct-upload forgery in both original and ZIP paths without
  // creating any browser object URL. Selection survives and retry works.
  const beforeForged=await page.evaluate(()=>window.galleryBlobURLs.length);
  forgedPhoto=true;
  await firstOriginal.click();
  await status.getByText('Download fehlgeschlagen.',{exact:true}).waitFor();
  assert.equal(await firstOriginal.isEnabled(),true);
  await partialZipControl.click();
  await status.getByText('ZIP-Download fehlgeschlagen. Bitte versuche es erneut.',{exact:true}).waitFor();
  assert.equal(await partialZipControl.isEnabled(),true);
  assert.equal(await gallery.locator('input[type="checkbox"]:checked').count(),3);
  assert.equal(await page.evaluate(()=>window.galleryBlobURLs.length),beforeForged);
  forgedPhoto=false;
  assert.deepEqual(await readFile(await (await takeDownload(firstOriginal)).path()),originals[0]);
  const headerChecks=await page.evaluate(()=>{
    const png=Uint8Array.of(137,80,78,71,13,10,26,10);
    const jpeg=Uint8Array.of(255,216,255);
    const webp=Uint8Array.of(82,73,70,70,0,0,0,0,87,69,66,80);
    return [hasEventPhotoHeader(png,'png'),hasEventPhotoHeader(jpeg,'jpg'),
      hasEventPhotoHeader(jpeg,'jpeg'),hasEventPhotoHeader(webp,'webp'),
      hasEventPhotoHeader(jpeg,'png'),hasEventPhotoHeader(png,'webp'),
      hasEventPhotoHeader(png.subarray(0,7),'png'),
      hasEventPhotoHeader(webp.subarray(0,11),'webp')];
  });
  assert.deepEqual(headerChecks,[true,true,true,true,false,false,false,false]);

  // Refresh must release a blocked original transfer without waiting for
  // a signer that ignores abort. Its late reply cannot hand off private bytes
  // or unlock a new transfer on the refreshed view.
  await page.evaluate(()=>{window.gallerySignGate={stage:'after'};});
  await firstOriginal.click();
  await page.waitForFunction(()=>window.gallerySignGate.entered);
  await page.evaluate(()=>{window.oldDownloadGate=window.gallerySignGate;window.gallerySignGate=null;});
  await gallery.getByRole('button',{name:'Aktualisieren',exact:true}).click();
  await firstOriginal.waitFor();
  await page.waitForFunction(()=>!document.querySelector('[data-event-original-download]').disabled);
  await page.evaluate(()=>{window.gallerySignGate={stage:'after'};});
  const replacement=takeDownload(firstOriginal);
  await page.waitForFunction(()=>window.gallerySignGate.entered);
  const oldHandoffs=await page.evaluate(()=>window.galleryBlobURLs.length);
  await page.evaluate(()=>window.oldDownloadGate.release());
  await page.waitForFunction(()=>window.oldDownloadGate.finished);
  assert.equal(await firstOriginal.isDisabled(),true);
  assert.equal(await page.evaluate(()=>window.galleryBlobURLs.length),oldHandoffs);
  await page.evaluate(()=>{const gate=window.gallerySignGate;window.gallerySignGate=null;gate.release();});
  assert.deepEqual(await readFile(await (await replacement).path()),originals[0]);
  // Restore selection expected by the later preview-lifecycle checks.
  await gallery.getByRole('button',{name:'Alle angezeigten Fotos auswählen',exact:true}).click();
  const bounded=await page.evaluate(async()=>{
    const parent=new AbortController(),path='event/uploader/photo.png';
    let captured,release,guard,dispatched=0;
    const originalFetch=window.fetch;
    try{
      window.fetch=async()=>{dispatched++;return new Response(Uint8Array.of(1));};
      const pending=readEventAttachmentDownload((signal,valid)=>{
        captured=signal;guard=valid;return new Promise(r=>release=r);
      },parent,()=>true,path,10,20);
      let rejected=false;try{await pending;}catch{rejected=true;}
      const cancelled=captured.aborted&&!guard();
      release({signedURL:'/object/sign/event-attachments/'+path+'?token=ok'});
      await Promise.resolve();await Promise.resolve();
      const lateDispatched=dispatched;
      let bodyRejected=false,bodySignal;
      window.fetch=async(_,options)=>{
        bodySignal=options.signal;
        return new Response(new ReadableStream({start(){}}));
      };
      try{await readEventAttachmentDownload(async()=>({signedURL:'/object/sign/event-attachments/'+path+'?token=ok'}),parent,()=>true,path,10,20);}catch{bodyRejected=true;}
      return {rejected,cancelled,lateDispatched,bodyRejected,bodyAborted:bodySignal.aborted,parentAborted:parent.signal.aborted};
    }finally{window.fetch=originalFetch;parent.abort();}
  });
  assert.deepEqual(bounded,{rejected:true,cancelled:true,lateDispatched:0,bodyRejected:true,bodyAborted:true,parentAborted:false});
  // Byte fragments may be tiny or reuse a backing buffer. Retain the
  // actual bytes in order rather than references to each supplied chunk.
  const fragmented=await page.evaluate(async()=>{
    const chunk=new Uint8Array(1);let cursor=0,released=false,cancelled=false;
    const response={headers:new Headers(),body:{getReader:()=>({
      async read(){if(cursor===70001)return {done:true};chunk[0]=cursor++%251;return {done:false,value:chunk};},
      async cancel(){cancelled=true;},releaseLock(){released=true;}
    })}};
    const bytes=await readEventAttachmentBytes(response,70001,()=>true);
    return {length:bytes.length,correct:bytes.every((value,i)=>value===i%251),released,cancelled};
  });
  assert.deepEqual(fragmented,{length:70001,correct:true,released:true,cancelled:false});
  // Advance a fake monotonic clock while the actual timeout callback is
  // still pending. Late signing must not dispatch, and a late EOF must
  // not produce an original/ZIP entry.
  const elapsed=await page.evaluate(async()=>{
    const parent=new AbortController(),path='event/uploader/photo.png';
    const signed={signedURL:'/object/sign/event-attachments/'+path+'?token=ok'};
    let clock=0,dispatched=0,lateSignRejected=false,lateBodyRejected=false,bodyCancelled=false,signal;
    const originalFetch=window.fetch;
    try{
      window.fetch=async()=>{dispatched++;return new Response(Uint8Array.of(1));};
      try{await readEventAttachmentDownload(async()=>{clock=100;return signed;},parent,()=>true,path,10,100,()=>clock);}catch{lateSignRejected=true;}
      const lateSignDispatched=dispatched;
      clock=0;
      window.fetch=async(_,options)=>{
        signal=options.signal;
        let reads=0;
        return {status:200,headers:new Headers(),body:{getReader:()=>({
          async read(){if(reads++===0)return {done:false,value:Uint8Array.of(7)};clock=100;return {done:true};},
          async cancel(){bodyCancelled=true;},releaseLock(){}
        })}};
      };
      try{await readEventAttachmentDownload(async()=>signed,parent,()=>true,path,10,100,()=>clock);}catch{lateBodyRejected=true;}
      return {lateSignRejected,lateSignDispatched,lateBodyRejected,bodyCancelled,aborted:signal.aborted,parentAborted:parent.signal.aborted};
    }finally{window.fetch=originalFetch;parent.abort();}
  });
  assert.deepEqual(elapsed,{lateSignRejected:true,lateSignDispatched:0,lateBodyRejected:true,bodyCancelled:true,aborted:true,parentAborted:false});
  // A sleeping device can advance wall time without advancing its
  // monotonic clock. A later rollback must not revive the download.
  const downloadWall=await page.evaluate(async()=>{
    const parent=new AbortController(),path='event/uploader/photo.png';
    const signed={signedURL:'/object/sign/event-attachments/'+path+'?token=ok'};
    let wall=1000,mono=0,dispatched=0,dispatchBlocked=false,revived=false,lateSign=false,lateBody=false,cancelled=false;
    const originalFetch=window.fetch;
    try{
      window.fetch=async()=>{dispatched++;return new Response(Uint8Array.of(7));};
      try{await readEventAttachmentDownload(async(_signal,valid)=>{
        wall=1100;dispatchBlocked=!valid();wall=1000;revived=valid();return signed;
      },parent,()=>true,path,10,100,()=>mono,()=>wall);}catch{lateSign=true;}
      const lateSignDispatched=dispatched;
      wall=1000;
      window.fetch=async()=>({status:200,headers:new Headers(),body:{getReader:()=>{
        let reads=0;
        return {async read(){if(reads++===0)return {done:false,value:Uint8Array.of(7)};wall=1100;return {done:true};},
          async cancel(){cancelled=true;},releaseLock(){}};
      }}});
      try{await readEventAttachmentDownload(async()=>signed,parent,()=>true,path,10,100,()=>mono,()=>wall);}catch{lateBody=true;}
      wall=1000;
      window.fetch=async()=>new Response(Uint8Array.of(7));
      const timely=await readEventAttachmentDownload(async()=>{wall=900;mono=99;return signed;},parent,()=>true,path,10,100,()=>mono,()=>wall);
      return {dispatchBlocked,revived,lateSign,lateSignDispatched,lateBody,cancelled,timely:[...timely],parentAborted:parent.signal.aborted};
    }finally{window.fetch=originalFetch;parent.abort();}
  });
  assert.deepEqual(downloadWall,{dispatchBlocked:true,revived:false,lateSign:true,lateSignDispatched:0,lateBody:true,cancelled:true,timely:[7],parentAborted:false});
  // The aggregate ZIP deadline shrinks subsequent entry budgets.
  const aggregateZip=await page.evaluate(async()=>{
    const selection=new Map([['a','same.png'],['b','same.png'],['c','third.png']]);
    let wall=1000,mono=0,active=true;
    const lease=()=>eventAttachmentLease(100,()=>wall,()=>mono);
    const calls=[];let expired=false,revived=false,lateRejected=false,retiredRejected=false;
    try{
      await prepareEventPhotoZip(selection,async(path,_budget,valid,timeout)=>{
        calls.push([path,timeout]);
        if(path==='a'){mono=40;return Uint8Array.of(1);}
        wall=1100;expired=!valid();wall=1000;revived=valid();return Uint8Array.of(2);
      },()=>active,lease());
    }catch{lateRejected=true;}
    wall=1000;mono=0;
    const retiredCalls=[];
    try{
      await prepareEventPhotoZip(selection,async(path)=>{
        retiredCalls.push(path);active=false;return Uint8Array.of(1);
      },()=>active,lease());
    }catch{retiredRejected=true;}
    active=true;wall=1000;mono=0;
    const ok=await prepareEventPhotoZip(selection,async()=>Uint8Array.of(7),()=>active,lease());
    return {calls,expired,revived,lateRejected,retiredCalls,retiredRejected,timely:ok.type==='application/zip'&&ok.size>22};
  });
  assert.deepEqual(aggregateZip,{calls:[['a',100],['b',60]],expired:true,revived:false,lateRejected:true,retiredCalls:['a'],retiredRejected:true,timely:true});
  // Simulate a gallery retirement while the CPU-bound CRC is in progress.
  const crcRetirement=await page.evaluate(async()=>{
    let active=true,retired=false;
    const pending=prepareEventPhotoZip(new Map([['large','large.png']]),async()=>{
      setTimeout(()=>{active=false;},0);
      return new Uint8Array(3*1024*1024);
    },()=>active,eventAttachmentLease(10000));
    try{await pending;}catch(e){retired=/interrupted/.test(e.message);}
    return {active,retired};
  });
  assert.deepEqual(crcRetirement,{active:false,retired:true});
  // Metadata has its own cancellable deadline. A non-cooperative signing
  // response cannot pin an explicit open control or a speculative queue slot.
  const metadata=await page.evaluate(async()=>{
    const parent=new AbortController();
    let signal,guard,release,timeoutRejected=false,retiredRejected=false,neverCalled=true;
    const pending=readEventAttachmentMetadata((s,g)=>{signal=s;guard=g;return new Promise(r=>release=r);},parent,()=>true,20);
    try{await pending;}catch{timeoutRejected=true;}
    const timedOut=signal.aborted&&!guard()&&!parent.signal.aborted;
    release({signedURL:'late'});
    const success=await readEventAttachmentMetadata(async(s,g)=>{if(s.aborted||!g())throw Error('invalid');return 42;},parent,()=>true);
    const retired=new AbortController();let retiredSignal;
    const blocked=readEventAttachmentMetadata(s=>{retiredSignal=s;return new Promise(()=>{});},retired,()=>true);
    retired.abort();
    try{await blocked;}catch{retiredRejected=true;}
    try{await readEventAttachmentMetadata(()=>{neverCalled=false;},retired,()=>true);}catch{}
    return {timeoutRejected,timedOut,success,retiredRejected,retiredAborted:retiredSignal.aborted,neverCalled};
  });
  assert.deepEqual(metadata,{timeoutRejected:true,timedOut:true,success:42,retiredRejected:true,retiredAborted:true,neverCalled:true});
  // Expiry must also be enforced when timers have not been delivered.
  // Simulate a wall-clock jump, rollback and monotonic deadline at dispatch
  // and at response completion, without sleeping or making Storage calls.
  const metadataElapsed=await page.evaluate(async()=>{
    let wall=1000,mono=0,dispatchGuard=false,revival=false,lateResponse=false,monoResponse=false,earlyResponse;
    const parent=new AbortController();
    try{
      await readEventAttachmentMetadata(async(_signal,valid)=>{
        wall=31000;dispatchGuard=!valid();
        wall=1000;revival=valid();
        return 'stale';
      },parent,()=>true,30000,()=>wall,()=>mono);
    }catch{lateResponse=true;}
    wall=1000;mono=0;
    try{
      await readEventAttachmentMetadata(async()=>{mono=30000;return 'stale';},parent,()=>true,30000,()=>wall,()=>mono);
    }catch{monoResponse=true;}
    wall=1000;mono=0;
    earlyResponse=await readEventAttachmentMetadata(async(_signal,valid)=>{
      wall=500;mono=29999;
      if(!valid())throw Error('valid metadata rejected');
      return 42;
    },parent,()=>true,30000,()=>wall,()=>mono);
    return {dispatchGuard,revival,lateResponse,monoResponse,earlyResponse};
  });
  assert.deepEqual(metadataElapsed,{dispatchGuard:true,revival:false,lateResponse:true,monoResponse:true,earlyResponse:42});
  // Accelerate only the metadata deadline, and hold the explicit sign reply
  // before dispatch. The timeout must unlock the button and invalidate its
  // guard; releasing the old operation must not install a private link.
  const metadataButton=gallery.getByRole('button',{name:'Group-photo.png',exact:true}).first();
  await page.evaluate(()=>{
    window.gallerySignGate={stage:'before'};
    window.galleryRealTimeout=window.setTimeout;
    window.setTimeout=(fn,ms,...args)=>window.galleryRealTimeout(fn,ms===30000?100:ms,...args);
  });
  await metadataButton.click();
  await page.waitForFunction(()=>window.gallerySignGate.entered);
  await status.getByText('Datei nicht verfügbar.',{exact:true}).waitFor();
  assert.equal(await metadataButton.isEnabled(),true);
  assert.equal(await gallery.getByRole('link',{name:'Datei öffnen'}).count(),0);
  assert.equal(await page.evaluate(()=>{const c=window.galleryRequests.filter(c=>c.path.includes('/sign/')).at(-1);return c.signal.aborted&&!c.guard();}),true);
  await page.evaluate(()=>{
    window.setTimeout=window.galleryRealTimeout;
    const gate=window.gallerySignGate;window.gallerySignGate=null;gate.release();
  });
  await metadataButton.click();
  await gallery.getByRole('link',{name:'Datei öffnen'}).waitFor();
  assert.equal(await gallery.getByRole('link',{name:'Datei öffnen'}).count(),1);
  const downloadedURLs=await page.evaluate(()=>window.galleryBlobURLs.slice());
  assert.ok(downloadedURLs.length>=2);
  // Adversarial filenames must remain a single safe archive member, including
  // on Windows. The readable extension and original bytes are preserved.
  const safety = await page.evaluate(async () => {
    const used=new Set();
    const names=['../evil.png','..\\..\\outside.png','CON.jpg','nul.png','AUX .png','photo.PNG','Photo.png','a\u202eb.png','', '😀'.repeat(200)+'.png'].map(n=>uniqueEventPhotoName(n,used));
    const exact=await readEventAttachmentBytes(new Response(Uint8Array.of(1,2,3)),3,()=>true);
    let oversize=false,declared=false,abandoned=false,cancelled=false;
    const stream=new ReadableStream({start(c){c.enqueue(Uint8Array.of(1,2));c.enqueue(Uint8Array.of(3,4));},cancel(){cancelled=true;}});
    try{await readEventAttachmentBytes(new Response(stream),3,()=>true);}catch(e){oversize=e instanceof RangeError;}
    try{await readEventAttachmentBytes(new Response(Uint8Array.of(1),{headers:{'content-length':'1000'}}),3,()=>true);}catch(e){declared=e instanceof RangeError;}
    let checks=0;
    try{await readEventAttachmentBytes(new Response(Uint8Array.of(1,2)),3,()=>++checks<3);}catch{abandoned=true;}
    return {names,exact:Array.from(exact),oversize,declared,abandoned,cancelled};
  });
  assert.deepEqual(safety.names.slice(0,9),['_evil.png','_.._outside.png','_CON.jpg','_nul.png','_AUX.png','photo.PNG','Photo (2).png','a_b.png','photo']);
   // Directional marks and line separators must not disguise the downloaded
   // name. Preserve ordinary right-to-left letters and compound extensions.
   const hiddenNames=await page.evaluate(()=>[
     'a\u061cb.png','a\u200eb.png','a\u200fb.png','a\u2028b.png','a\u2029b.png','صورة.png','NUL.tar.gz','COM¹.photo.png'
   ].map(safeEventPhotoName));
   assert.deepEqual(hiddenNames,['a_b.png','a_b.png','a_b.png','a_b.png','a_b.png','صورة.png','_NUL.tar.gz','_COM¹.photo.png']);
  assert.ok(safety.names[9].endsWith('.png') && safety.names[9].length <= 244 && Buffer.byteLength(safety.names[9],'utf8') <= 220);
  assert.deepEqual(safety.exact,[1,2,3]);
  assert.ok(safety.oversize && safety.declared && safety.abandoned && safety.cancelled);
  // A rollback of the system clock must not renew a signed capability.
  // Expired or abandoned signing replies cannot dispatch an original/ZIP GET.
  const leaseCheck=await page.evaluate(async()=>{
    let wall=1000,mono=0;
    const lease=eventAttachmentLease(60000,()=>wall,()=>mono);
    wall=500;mono=5000;const rollback=lease.remaining();
    wall=62000;const forward=lease.remaining();
    wall=1000;mono=6000;const noRevival=lease.remaining();
    const scope=new AbortController(),cancelled=new AbortController(),calls=[];
    const originalFetch=window.fetch,now=Date.now;
    const objectPath='event/uploader/photo.png';
    const signed={signedURL:'/object/sign/event-attachments/'+objectPath+'?token=mock-0'};
    let late=false,aborted=false,release;
    try{
      window.fetch=async(url,options)=>{calls.push({url,cache:options.cache,redirect:options.redirect,referrerPolicy:options.referrerPolicy,credentials:options.credentials,signal:options.signal===scope.signal});return new Response(Uint8Array.of(1));};
      await fetchSignedEventAttachment(async()=>signed,scope,()=>true,objectPath);
      const pending=fetchSignedEventAttachment(()=>new Promise(r=>release=r),scope,()=>true,objectPath);
      Date.now=()=>now()+60001;release(signed);
      try{await pending;}catch{late=true;}
      Date.now=now;
      try{await fetchSignedEventAttachment(async()=>{cancelled.abort();return signed;},cancelled,()=>true,objectPath);}catch{aborted=true;}
      return {rollback,forward,noRevival,late,aborted,calls};
    }finally{window.fetch=originalFetch;Date.now=now;scope.abort();cancelled.abort();}
  });
  assert.equal(leaseCheck.rollback,55000);
  assert.equal(leaseCheck.forward,0);
  assert.equal(leaseCheck.noRevival,0);
  assert.ok(leaseCheck.late&&leaseCheck.aborted);
  assert.equal(leaseCheck.calls.length,1);
  assert.ok(leaseCheck.calls[0].url.endsWith('/storage/v1/object/sign/event-attachments/event/uploader/photo.png?token=mock-0'));
  const {url:leaseURL,...leaseOptions}=leaseCheck.calls[0];
  assert.deepEqual(leaseOptions,{cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',credentials:'omit',signal:true});
  // Explicit map/file opens are capability handoffs. A stale event on
  // a retired attachment link must not remove a later signed capability.
  const linkGuards=await page.evaluate(async objectPath=>{
    const realNow=Date.now,scope=new AbortController(),host=document.createElement('div');
    document.body.append(host);
    const button=document.createElement('button'),status=document.createElement('p');host.append(button,status);
    const signed={signedURL:'/object/sign/event-attachments/'+objectPath+'?token=mock-0'};
    let current=true,now=realNow();
    const active=()=>host.querySelector('a[data-event-open-link]');
    const allowed=(node,handler='onclick')=>{let prevented=false;node[handler]({preventDefault(){prevented=true;}});return !prevented;};
    try{
      Date.now=()=>now;
      bindEventAttachmentOpen(button,scope,()=>current,async()=>signed,status,objectPath,{open:'Open',unavailable:'Unavailable'});
      await button.onclick();const old=active(),freshAllowed=allowed(old);
      await button.onclick();const replacement=active();
      now+=60001; // Intentionally do not dispatch a timer or focus event.
      const oldBlocked=!allowed(old,'onauxclick'),replacementIntact=active()===replacement&&replacement.hasAttribute('href');
      const expiredBlocked=!allowed(replacement,'oncontextmenu'),expiredRetired=!active()&&!replacement.hasAttribute('href');
      await button.onclick();const next=active();
      current=false;
      const contextBlocked=!allowed(next),contextRetired=!active()&&!next.hasAttribute('href');
      current=true;
      await button.onclick();const final=active();
      scope.abort();
      return {freshAllowed,oldRetired:!old.hasAttribute('href'),oldBlocked,replacementIntact,expiredBlocked,expiredRetired,contextBlocked,contextRetired,abortRetired:!active()&&!final.hasAttribute('href'),abortBlocked:!allowed(final,'onauxclick')};
    }finally{Date.now=realNow;scope.abort();host.remove();}
  }, [trip,holders[0],name(0)].join('/'));
  assert.ok(Object.values(linkGuards).every(Boolean),JSON.stringify(linkGuards));
  await gallery.getByRole('button',{name:'Group-photo.png',exact:true}).first().click();
  await gallery.getByRole('link',{name:'Datei öffnen'}).waitFor();
  // Expiry applies to decoded previews, not just future Storage requests.
  // Advancing the decision clock models a throttled background tab.
  await page.waitForFunction(()=>document.querySelectorAll('dialog[data-event-files] img[src]').length===3);
  assert.equal(await gallery.locator('img[referrerpolicy="no-referrer"]').count(),3);
  // Unlike the stubbed fetch above, setting img.src can reach the route.
  // Use the very same object as token mock-0, even for an aborted preview.
  const previewExpiry=await page.evaluate(async objectPath=>{
    const now=Date.now, scope=new AbortController();
    const host=document.createElement('div');document.body.append(host);
    const img=()=>{const el=document.createElement('img');el.hidden=true;host.append(el);return el;};
    const result={signedURL:'/object/sign/event-attachments/'+objectPath+'?token=mock-0'};
    const late=img(), stopped=img(), normal=img(), deadline=img();
    let release, releaseStopped;
    const pending=bindEventAttachmentPreview(late,scope,()=>true,()=>new Promise(r=>release=r),objectPath);
    const interrupted=new AbortController();
    const cancelled=bindEventAttachmentPreview(stopped,interrupted,()=>true,()=>new Promise(r=>releaseStopped=r),objectPath);
    const normalScope=new AbortController();
    let timerCallback=null, delay=null;
    const realSetTimeout=window.setTimeout;
    try{
      Date.now=()=>now()+120001;release(result);await pending;
      Date.now=now;interrupted.abort();releaseStopped(result);await cancelled;
      await bindEventAttachmentPreview(normal,normalScope,()=>true,async()=>result,objectPath);
      const initiallyVisible=normal.hasAttribute('src')&&!normal.hidden;
      normalScope.abort();
      window.setTimeout=(fn,ms)=>{timerCallback=fn;delay=ms;return null;};
      await bindEventAttachmentPreview(deadline,scope,()=>true,async()=>result,objectPath);
      window.setTimeout=realSetTimeout;
      const timerVisible=deadline.hasAttribute('src')&&!deadline.hidden;
      timerCallback();
      Date.now=()=>now()+120001;
      window.dispatchEvent(new Event('focus'));
      return {lateHidden:late.hidden&&!late.hasAttribute('src'),stoppedHidden:stopped.hidden&&!stopped.hasAttribute('src'),
        initiallyVisible,abortHidden:normal.hidden&&!normal.hasAttribute('src'),timerVisible,delayOK:delay>=0&&delay<=120000,
        timerHidden:deadline.hidden&&!deadline.hasAttribute('src'),
        galleryHidden:[...document.querySelectorAll('dialog[data-event-files] img')].every(el=>el.hidden&&!el.hasAttribute('src')),
        linkHidden:!document.querySelector('dialog[data-event-files] a[data-event-open-link]')};
    }finally{Date.now=now;window.setTimeout=realSetTimeout;scope.abort();normalScope.abort();host.remove();}
  }, [trip,holders[0],name(0)].join('/'));
  assert.deepEqual(previewExpiry,{lateHidden:true,stoppedHidden:true,initiallyVisible:true,abortHidden:true,timerVisible:true,delayOK:true,timerHidden:true,galleryHidden:true,linkHidden:true});
  // Expiry must not force a full gallery refresh that discards selections.
  const tile=gallery.locator('.event-photo-tile').first();
  const reload=tile.getByRole('button',{name:/^Vorschau neu laden/});
  const signCount=()=>page.evaluate(()=>window.galleryRequests.filter(c=>c.path.includes('/sign/')).length);
  const beforeRenewal=await signCount();
  assert.equal(await gallery.getByRole('button',{name:/^Vorschau neu laden/}).count(),3);
  await page.evaluate(()=>{window.galleryPreviewGate={stage:'after'};});
  await reload.click();
  await page.waitForFunction(()=>window.galleryPreviewGate.entered);
  assert.equal(await reload.isDisabled(),true);
  await reload.evaluate(button=>button.click());
  assert.equal(await signCount(),beforeRenewal+1);
  await page.evaluate(()=>{const gate=window.galleryPreviewGate;window.galleryPreviewGate=null;gate.release();});
  await tile.locator('img[src]').waitFor({state:'attached'});
  assert.equal(await gallery.locator('img[src]').count(),1);
  assert.equal(await gallery.locator('input[type="checkbox"]:checked').count(),3);
  assert.equal(await reload.count(),0);
  // An image error exposes a retry without starting a background request.
  await tile.locator('img').dispatchEvent('error');
  await reload.waitFor();
  assert.equal(await signCount(),beforeRenewal+1);
  wrongSigning=true;
  await reload.click();
  await page.waitForFunction(()=>!document.querySelector('.event-photo-tile button[aria-label]').disabled);
  assert.equal(await gallery.locator('img[src]').count(),0);
  assert.equal(await reload.isEnabled(),true);
  wrongSigning=false;
  // A refresh while renewal is in flight must not revive the old tile.
  await page.evaluate(()=>{window.galleryPreviewGate={stage:'after'};});
  await reload.click();
  await page.waitForFunction(()=>window.galleryPreviewGate.entered);
  await page.evaluate(()=>{
    window.oldPreview={gate:window.galleryPreviewGate,tile:document.querySelector('.event-photo-tile')};
    window.galleryPreviewGate=null;
  });
  await gallery.getByRole('button',{name:'Aktualisieren',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('dialog[data-event-files] img[src]').length===3);
  await page.evaluate(()=>window.oldPreview.gate.release());
  await page.waitForFunction(()=>window.oldPreview.gate.finished);
  assert.equal(await page.evaluate(()=>!!window.oldPreview.tile.querySelector('img[src]')),false);
  assert.equal(await gallery.locator('input[type="checkbox"]:checked').count(),0);
  // Exercise the actual per-refresh queue with more work than the limit.
  // Held requests cannot cause new signed reads after a refresh is retired.
  const queueCheck=await page.evaluate(async()=>{
    const scope=new AbortController(),queue=createEventAttachmentReadQueue(scope.signal,()=>!scope.signal.aborted);
    const releases=[],started=[];let running=0,peak=0;
    const jobs=Array.from({length:9},(_,i)=>queue(async()=>{
      started.push(i);peak=Math.max(peak,++running);
      await new Promise(resolve=>releases.push(resolve));
      running--;return i;
    }));
    const settled=Promise.allSettled(jobs);
    await Promise.resolve();
    const before=started.slice();
    scope.abort();
    for(const release of releases)release();
    const outcomes=await settled;
    const retired=await Promise.allSettled([queue(()=>{started.push(99);})]);
    const fresh=new AbortController(),next=createEventAttachmentReadQueue(fresh.signal,()=>true);
    let active=0,healthyPeak=0;
    const values=await Promise.all(Array.from({length:11},(_,i)=>next(async()=>{
      healthyPeak=Math.max(healthyPeak,++active);
      await Promise.resolve();active--;return i;
    })));
    return {before,started,peak,healthyPeak,values,rejected:outcomes.filter(x=>x.status==='rejected').length,retired:retired[0].status};
  });
  assert.deepEqual(queueCheck.before,[0,1,2,3]);
  assert.deepEqual(queueCheck.started,[0,1,2,3]);
  assert.equal(queueCheck.peak,4);
  assert.equal(queueCheck.rejected,5);
  assert.equal(queueCheck.retired,'rejected');
  assert.equal(queueCheck.healthyPeak,4);
  assert.deepEqual(queueCheck.values,Array.from({length:11},(_,i)=>i));

  // A single explicit download owns the memory budget of this dialog.
  // One transfer owns its current view. Refresh retires the old view and
  // immediately allows a fresh transfer without waiting for the old signer.
  await page.evaluate(()=>{window.gallerySignGate={stage:'after'};});
  await firstOriginal.click();
  await page.waitForFunction(()=>window.gallerySignGate.entered);
  const originalButtons=gallery.getByRole('button',{name:'Original herunterladen',exact:true});
  const zipControl=gallery.getByRole('button',{name:'Auswahl als ZIP herunterladen',exact:true});
  assert.equal(await gallery.locator('[data-event-original-download]:disabled').count(),3);
  assert.equal(await zipControl.isDisabled(),true);
  const heldCount=await page.evaluate(()=>window.galleryRequests.filter(c=>c.path.includes('/sign/')).length);
  await originalButtons.nth(1).evaluate(b=>b.click());
  await zipControl.evaluate(b=>b.click());
  assert.equal(await page.evaluate(()=>window.galleryRequests.filter(c=>c.path.includes('/sign/')).length),heldCount);
  await gallery.getByRole('button',{name:'Aktualisieren',exact:true}).click();
  await gallery.locator('img[src]').first().waitFor({state:'attached'});
  assert.equal(await gallery.locator('[data-event-original-download]:disabled').count(),0);
  assert.equal(await zipControl.isDisabled(),true);
  assert.equal(await status.textContent(),'');
  assert.equal(await page.evaluate(urls=>urls.every(url=>window.galleryRevokedURLs.includes(url)),downloadedURLs),true);
  await page.evaluate(()=>{window.gallerySignGate.release();});
  await page.waitForFunction(()=>window.gallerySignGate.finished);
  await page.waitForFunction(()=>!document.querySelector('[data-event-original-download]').disabled);
  assert.equal(await zipControl.isDisabled(),true);
  assert.equal(await status.textContent(),'');
  await page.evaluate(()=>{window.gallerySignGate=null;});
  const retry=await takeDownload(firstOriginal);
  assert.deepEqual(await readFile(await retry.path()),originals[0]);
  // Restore selection after the refresh for the following checks.
  await gallery.getByRole('button',{name:'Alle angezeigten Fotos auswählen',exact:true}).click();
  assert.equal(await zipControl.isEnabled(),true);

  refuseSigning = true;
  await firstOriginal.click();
  await status.getByText('Download fehlgeschlagen.', {exact:true}).waitFor();
  refuseSigning = false;
  // A valid signed capability for a different object must never be rendered
  // or handed to a download, even if the signer reports HTTP success.
  wrongSigning=true;
  const beforeWrong=await page.evaluate(()=>window.galleryBlobURLs.length);
  await firstOriginal.click();
  await status.getByText('Download fehlgeschlagen.',{exact:true}).waitFor();
  await gallery.getByRole('button',{name:'Group-photo.png',exact:true}).first().click();
  await status.getByText('Datei nicht verfügbar.',{exact:true}).waitFor();
  assert.equal(await gallery.getByRole('link',{name:'Datei öffnen'}).count(),0);
  assert.equal(await page.evaluate(()=>window.galleryBlobURLs.length),beforeWrong);
  const signedCases=await page.evaluate(()=>{
    const path='event/uploader/photo.png',prefix='/object/sign/event-attachments/';
    return [prefix+path+'?token=ok',prefix+'event/uploader/other.png?token=ok',
      prefix+'event/uploader/../photo.png?token=ok','/../auth/v1/user?token=ok',
      prefix+path+'?token=ok&token=other',prefix+path+'?token=ok#fragment',
      prefix+path,prefix+path+'?token=ok&download=true',
      'https://other.invalid'+prefix+path+'?token=ok'].map(signedURL=>!!eventAttachmentSignedURL({signedURL},path));
  });
  assert.deepEqual(signedCases,[true,false,false,false,false,false,false,false,false]);
  wrongSigning=false;
  const snapshot = await page.evaluate(() => {
    const calls=window.galleryRequests;
    const valid=calls.every(c=>typeof c.guard==="function"&&c.signal instanceof AbortSignal);
    const listAndPreview=calls.filter(c=>c.path.includes('/list/')||c.path.includes('/sign/'));
    return {valid, count:listAndPreview.length};
  });
  assert.ok(snapshot.valid && snapshot.count>=7);
  await page.evaluate(()=>{window.oldGalleryRequests=window.galleryRequests.filter(c=>c.path.includes('/list/'));});
  await gallery.getByRole('button',{name:'Aktualisieren',exact:true}).click();
  await page.waitForFunction(()=>window.galleryRequests.filter(c=>c.path.includes('/list/')).length>=8);
  assert.equal(await page.evaluate(()=>window.oldGalleryRequests.every(c=>!c.guard())),true);
  // Refresh must retire previously signed capabilities and pending reads,
  // even when a fresh Storage listing is denied.
  await gallery.locator('img[src]').first().waitFor({state:'attached'});
  const oldPhoto=gallery.getByRole('button',{name:'Group-photo.png',exact:true}).first();
  await oldPhoto.click();
  await gallery.getByRole('link',{name:'Datei öffnen'}).waitFor();
  // Renewing replaces rather than accumulates signed links. A failed
  // renewal must not leave the previous private capability usable.
  await oldPhoto.click();
  await gallery.getByRole('link',{name:'Datei öffnen'}).waitFor();
  assert.equal(await gallery.getByRole('link',{name:'Datei öffnen'}).count(),1);
  refuseSigning=true;
  await oldPhoto.click();
  await status.getByText('Datei nicht verfügbar.',{exact:true}).waitFor();
  assert.equal(await gallery.getByRole('link',{name:'Datei öffnen'}).count(),0);
  refuseSigning=false;
  await oldPhoto.click();
  await gallery.getByRole('link',{name:'Datei öffnen'}).waitFor();
  await page.evaluate(()=>{window.gallerySignGate={stage:'after'};window.retiredTile=document.querySelector('dialog[data-event-files] .event-photo-tile');});
  await oldPhoto.click();
  await page.waitForFunction(()=>window.gallerySignGate.entered);
  assert.equal(await oldPhoto.isDisabled(),true);
  assert.equal(await gallery.getByRole('link',{name:'Datei öffnen'}).count(),0);
  const openCount=await page.evaluate(()=>window.galleryRequests.filter(c=>c.path.includes('/sign/')).length);
  await oldPhoto.evaluate(b=>b.click());
  assert.equal(await page.evaluate(()=>window.galleryRequests.filter(c=>c.path.includes('/sign/')).length),openCount);
  refuseListing=true;
  await gallery.getByRole('button',{name:'Aktualisieren',exact:true}).click();
  await status.getByText('Anhänge konnten nicht geladen werden.',{exact:true}).waitFor();
  assert.equal(await gallery.locator('img[src],a[href]').count(),0);
  assert.equal(await page.evaluate(()=>window.retiredTile.querySelectorAll('img[src],a[href]').length),0);
  assert.equal(await page.evaluate(()=>window.galleryRequests.filter(c=>c.path.includes('/sign/')).every(c=>!c.guard()&&c.signal.aborted)),true);
  await page.evaluate(()=>window.gallerySignGate.release());
  await page.waitForFunction(()=>window.gallerySignGate.finished);
  assert.equal(await page.evaluate(()=>window.retiredTile.querySelectorAll('img[src],a[href]').length),0);
  await page.evaluate(()=>{window.gallerySignGate=null;});
  refuseListing=false;
  await gallery.getByRole('button',{name:'Aktualisieren',exact:true}).click();
  await gallery.locator('img[src]').first().waitFor({state:'attached'});
  // A renamed HTML payload must never be dispatched as an image upload.
  await gallery.locator('input[type=file]').setInputFiles({name:'fake.png',mimeType:'image/png',buffer:Buffer.from('<html>not an image</html>')});
  await gallery.getByRole('button',{name:'Datei hochladen',exact:true}).click();
  await status.getByText('Dateiinhalt passt nicht zum Fotoformat.',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.galleryRequests.some(c=>c.path.startsWith('/storage/v1/object/event-attachments/'))),false);
  const headers = await page.evaluate(async () => {
    const test=(bytes,ext)=>matchesEventPhotoHeader(new Blob([Uint8Array.from(bytes)]),ext);
    return Promise.all([
      test([255,216,255,224],'jpg'), test([255,216,255],'jpeg'),
      test([137,80,78,71,13,10,26,10],'png'),
      test([82,73,70,70,0,0,0,0,87,69,66,80],'webp'),
      test([255,216,255],'png'), test([137,80,78,71],'png'),
      test([82,73,70,70,0,0,0,0,87,65,86,69],'webp'),
      test([255,216],'jpg')
    ]);
  });
  assert.deepEqual(headers,[true,true,true,true,false,false,false,false]);
  await gallery.locator('input[type=file]').setInputFiles({name:'new.png',mimeType:'image/png',buffer:originals[0]});
  await gallery.getByRole('button',{name:'Datei hochladen',exact:true}).click();
  await status.getByText('Datei gespeichert.',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.galleryRequests.some(c=>c.path.startsWith('/storage/v1/object/event-attachments/')&&typeof c.guard==='function'&&c.signal instanceof AbortSignal)),true);
  assert.equal(uploadRequests,1);
  // A selection changed during a delayed API dispatch must not send the old
  // file. The next selection remains available for an explicit new upload.
  const input=gallery.locator('input[type=file]');
  const uploadButton=gallery.getByRole('button',{name:'Datei hochladen',exact:true});
  const select= name=>input.setInputFiles({name,mimeType:'image/png',buffer:originals[0]});
  const selectedName=()=>input.evaluate(el=>el.files[0]?.name);
  await page.evaluate(()=>{window.galleryUploadGate={stage:'before'};});
  await select('old.png');
  await uploadButton.click();
  await page.waitForFunction(()=>window.galleryUploadGate.entered);
  await select('replacement.png');
  assert.equal(await page.evaluate(()=>window.galleryRequests.filter(c=>c.path.startsWith('/storage/v1/object/event-attachments/')).at(-1).guard()),false);
  await page.evaluate(()=>{const gate=window.galleryUploadGate;window.galleryUploadGate=null;gate.release();});
  await status.getByText('Dateiauswahl geändert. Status des vorherigen Uploads prüfen.',{exact:true}).waitFor();
  assert.equal(uploadRequests,1);
  assert.equal(await selectedName(),'replacement.png');
  // If the previous upload has already been dispatched, its successful
  // response must not clear a newly selected file.
  await page.evaluate(()=>{window.galleryUploadGate={stage:'after'};});
  await uploadButton.click();
  await page.waitForFunction(()=>window.galleryUploadGate.entered);
  assert.equal(uploadRequests,2);
  await select('next.png');
  await page.evaluate(()=>{const gate=window.galleryUploadGate;window.galleryUploadGate=null;gate.release();});
  await status.getByText('Datei gespeichert.',{exact:true}).waitFor();
  assert.equal(await selectedName(),'next.png');
  await uploadButton.click();
  await page.waitForFunction(()=>document.querySelector('dialog[data-event-files] input[type=file]').files.length===0);
  assert.equal(uploadRequests,3);
  // A non-cooperative token refresh or lost upload response must unlock the
  // control. Before dispatch the old guard is invalid; after dispatch an
  // upload may have committed, so the UI must not claim failure or retry.
  await page.evaluate(()=>{
    window.galleryUploadRealTimeout=window.setTimeout;
    window.setTimeout=(fn,ms,...args)=>window.galleryUploadRealTimeout(fn,ms===90000?500:ms,...args);
  });
  const uncertain='Upload nicht bestätigt. Aktualisiere die Liste und prüfe die Datei vor einem erneuten Upload.';
  const waitForUploadTimeout=async()=>{
    assert.equal(await page.evaluate(()=>window.galleryUploadGate.statusAtEntry),'Datei wird hochgeladen …');
    await page.waitForFunction(()=>{
      const request=window.galleryUploadGate.request;
      return request.signal.aborted&&!request.guard();
    });
    await status.getByText(uncertain,{exact:true}).waitFor();
    assert.equal(await uploadButton.isEnabled(),true);
  };
  await select('timeout-before.png');
  await page.evaluate(()=>{window.galleryUploadGate={stage:'before'};});
  await uploadButton.click();
  await page.waitForFunction(()=>window.galleryUploadGate.entered);
  await waitForUploadTimeout();
  assert.equal(await selectedName(),'timeout-before.png');
  await page.evaluate(()=>{const gate=window.galleryUploadGate;window.galleryUploadGate=null;gate.release();});
  assert.equal(uploadRequests,3);
  await select('timeout-after.png');
  await page.evaluate(()=>{window.galleryUploadGate={stage:'after'};});
  await uploadButton.click();
  await page.waitForFunction(()=>window.galleryUploadGate.entered);
  assert.equal(uploadRequests,4);
  await waitForUploadTimeout();
  assert.equal(await selectedName(),'timeout-after.png');
  await select('new-after-timeout.png');
  await page.evaluate(()=>window.galleryUploadGate.release());
  await page.waitForFunction(()=>window.galleryUploadGate.finished);
  assert.equal(await selectedName(),'new-after-timeout.png');
  assert.equal(await status.textContent(),uncertain);
  assert.equal(uploadRequests,4);
  await page.evaluate(()=>{window.galleryUploadGate=null;window.setTimeout=window.galleryUploadRealTimeout;});
  await uploadButton.click();
  await page.waitForFunction(()=>document.querySelector('dialog[data-event-files] input[type=file]').files.length===0);
  assert.equal(uploadRequests,5);
  await gallery.getByRole('button',{name:'Schließen',exact:true}).click();
  await page.waitForFunction(()=>window.galleryRequests.every(c=>!c.guard()&&c.signal.aborted));
  // The second uploader has 100 PDFs before the first photo. Existing
  // selections survive an append, but never a new authorization context.
  paged=true;
  const more=gallery.getByRole('button',{name:'Mehr laden',exact:true});
  const refresh=gallery.getByRole('button',{name:'Aktualisieren',exact:true});
  await page.getByRole('button',{name:'Fotogalerie',exact:true}).click();
  await more.waitFor();
  assert.equal(await checkboxes.count(),2);
  assert.equal(await zipControl.isDisabled(),true);
  await checkboxes.first().check();
  await page.evaluate(()=>{window.galleryPageGate={stage:'after'};});
  await more.click();
  await page.waitForFunction(()=>window.galleryPageGate.entered);
  assert.equal(await more.isDisabled(),true);
  await more.evaluate(button=>button.click());
  await page.evaluate(()=>window.galleryPageGate.release());
  await gallery.getByText('Ausgewählte Fotos: 1 / 3',{exact:true}).waitFor();
  assert.deepEqual(secondPages,[trip+'/'+holders[1]]);
  assert.equal(await more.count(),0);
  assert.deepEqual(await checkboxes.evaluateAll(boxes=>boxes.map(box=>box.checked)),[true,false,false]);
  await checkboxes.last().check();
  await page.evaluate(()=>{window.gallerySignGate={stage:'after'};window.galleryPageGate=null;});
  const nextZip=takeDownload(zipControl);
  await page.waitForFunction(()=>window.gallerySignGate.entered);
  assert.equal(await gallery.locator('input[type="checkbox"]:disabled').count(),3);
  await page.evaluate(()=>{const gate=window.gallerySignGate;window.gallerySignGate=null;gate.release();});
  const combined=await nextZip;
  const contents=execFileSync('python3',['-c',[
    'import base64, json, sys, zipfile',
    'with zipfile.ZipFile(sys.argv[1]) as archive:',
    '    print(json.dumps([base64.b64encode(archive.read(m)).decode() for m in archive.infolist()]))'
  ].join('\n'),await combined.path()],{encoding:'utf8'});
  assert.deepEqual(JSON.parse(contents),originals.slice(0,2).map(bytes=>bytes.toString('base64')));
  await gallery.getByRole('button',{name:'Alle angezeigten Fotos auswählen',exact:true}).click();
  await gallery.getByRole('button',{name:'Auswahl aufheben',exact:true}).click();
  assert.equal(await zipControl.isDisabled(),true);
  await refresh.click();
  await more.waitFor();
  await checkboxes.first().check();
  await page.evaluate(()=>{window.galleryPageGate={stage:'after'};});
  await more.click();
  await page.waitForFunction(()=>window.galleryPageGate.entered);
  await refresh.click();
  await more.waitFor();
  await page.evaluate(()=>window.galleryPageGate.release());
  await page.waitForFunction(()=>window.galleryPageGate.finished);
  await page.evaluate(()=>{window.galleryPageGate=null;});
  assert.equal(await checkboxes.count(),2);
  assert.equal(await zipControl.isDisabled(),true);
  assert.equal(await more.isEnabled(),true);
  // A denied continuation retires existing images, links and choices.
  await checkboxes.first().check();
  refuseListing=true;
  await more.click();
  await status.getByText('Anhänge konnten nicht geladen werden.',{exact:true}).waitFor();
  assert.equal(await gallery.locator('.event-photo-tile,img[src],a[href]').count(),0);
  assert.equal(await zipControl.isDisabled(),true);
  assert.equal(await more.count(),0);
  refuseListing=false;paged=false;
  await gallery.getByRole('button',{name:'Schließen',exact:true}).click();
  // Private signed URLs and outstanding actions must not survive navigation
  // or restoration of a cached page. A new gallery open is explicit.
  for(const lifecycle of ['pagehide','pageshow','offline']){
    await page.getByRole('button',{name:'Fotogalerie',exact:true}).click();
    await gallery.locator('img[src]').first().waitFor({state:'attached'});
    // Create a visible signed link, then hold a second signing response.
    const openPhoto=gallery.getByRole('button',{name:'Group-photo.png',exact:true}).first();
    await openPhoto.click();
    await gallery.getByRole('link',{name:'Datei öffnen'}).waitFor();
    await page.evaluate(()=>{window.gallerySignGate={stage:'after'};window.retiredGallery=document.querySelector('dialog[data-event-files]');});
    const handoffs=await page.evaluate(()=>window.galleryBlobURLs.length);
    // During a connection gap also hold an original download while a
    // previous explicit link is still visible. No private bytes may be handed off.
    if(lifecycle==='offline')await firstOriginal.click();else await openPhoto.click();
    await page.waitForFunction(()=>window.gallerySignGate.entered);
    if(lifecycle==='offline'){
      await page.context().setOffline(true);
      await page.waitForFunction(()=>!navigator.onLine&&!document.querySelector('dialog[data-event-files]'));
    }else await page.evaluate(type=>window.dispatchEvent(new PageTransitionEvent(type,{persisted:true})),lifecycle);
    assert.equal(await gallery.count(),0);
    assert.equal(await page.evaluate(()=>window.retiredGallery.querySelectorAll('img[src],a[href]').length),0);
    assert.equal(await page.evaluate(()=>window.galleryRequests.every(c=>!c.guard()&&c.signal.aborted)),true);
    await page.evaluate(()=>window.gallerySignGate.release());
    await page.waitForFunction(()=>window.gallerySignGate.finished);
    assert.equal(await page.evaluate(()=>window.retiredGallery.querySelectorAll('img[src],a[href]').length),0);
    await page.evaluate(()=>{window.gallerySignGate=null;window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));});
    assert.equal(await gallery.count(),0);
    assert.equal(await page.evaluate(()=>window.galleryBlobURLs.length),handoffs);
    // Persisted navigation also retires the parent activity chat. A new
    // gallery must be opened through a fresh, explicit chat session.
    await chat.waitFor({state:'detached'});
    await page.locator('#eventChatOpen').click();
    await chat.getByRole('button',{name:'Fotogalerie',exact:true}).waitFor();
    if(lifecycle==='offline'){
      const requests=await page.evaluate(()=>window.galleryRequests.length);
      await page.getByRole('button',{name:'Fotogalerie',exact:true}).click();
      await status.getByText('Offline. Verbinde dich erneut und aktualisiere die Ansicht.',{exact:true}).waitFor();
      assert.equal(await gallery.getByRole('button',{name:'Alle angezeigten Fotos auswählen',exact:true}).isDisabled(),true);
      assert.equal(await zipControl.isDisabled(),true);
      const uploads=uploadRequests;
      await select('offline.png');
      await gallery.getByRole('button',{name:'Datei hochladen',exact:true}).click();
      assert.equal(uploadRequests,uploads);
      await gallery.getByRole('button',{name:'Aktualisieren',exact:true}).click();
      assert.equal(await gallery.locator('img[src],a[href],.event-photo-tile').count(),0);
      assert.equal(await page.evaluate(()=>window.galleryRequests.length),requests);
      await page.context().setOffline(false);
      await page.waitForFunction(()=>navigator.onLine);
      assert.equal(await page.evaluate(()=>window.galleryRequests.length),requests,'Reconnect must not replay gallery reads');
      assert.equal(uploadRequests,uploads,'Reconnect must not replay gallery uploads');
      await gallery.getByRole('button',{name:'Aktualisieren',exact:true}).click();
      await firstOriginal.waitFor();
      assert.deepEqual(await readFile(await (await takeDownload(firstOriginal)).path()),originals[0]);
      await gallery.getByRole('button',{name:'Schließen',exact:true}).click();
    }
  }
  await page.getByRole('button',{name:'Fotogalerie',exact:true}).click();
  const restored=await takeDownload(firstOriginal);
  assert.deepEqual(await readFile(await restored.path()),originals[0]);
  const restoredURL=await page.evaluate(()=>window.galleryBlobURLs.at(-1));
  assert.ok(restoredURL);
  // Account changes must synchronously retire the old gallery, not wait
  // for the queued dialog close event. Hold an explicit capability response.
  await gallery.getByRole('button',{name:'Group-photo.png',exact:true}).first().click();
  await gallery.getByRole('link',{name:'Datei öffnen'}).waitFor();
  await select('private-selection.png');
  await page.evaluate(()=>{window.gallerySignGate={stage:'after'};window.retiredGallery=document.querySelector('dialog[data-event-files]');});
  await gallery.getByRole('button',{name:'Group-photo.png',exact:true}).first().click();
  await page.waitForFunction(()=>window.gallerySignGate.entered);
  const retired=await page.evaluate(async()=>{
    const changing=setSession(null);
    const old=window.retiredGallery;
    const snapshot={
      removed:!old.isConnected,
      empty:old.querySelectorAll('img[src],a[href]').length===0,
      selectionCleared:old.querySelector('input[type=file]').files.length===0,
      cancelled:window.galleryRequests.every(c=>!c.guard()&&c.signal.aborted)
    };
    await changing;
    return snapshot;
  });
  assert.deepEqual(retired,{removed:true,empty:true,selectionCleared:true,cancelled:true});
  assert.equal(await page.evaluate(url=>window.galleryRevokedURLs.includes(url),restoredURL),true);
  await page.evaluate(()=>window.gallerySignGate.release());
  await page.waitForFunction(()=>window.gallerySignGate.finished);
  assert.equal(await page.evaluate(()=>window.retiredGallery.querySelectorAll('img[src],a[href]').length),0);
  assert.equal(await gallery.count(),0);
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Free attendee original and ZIP downloads passed at ' + width + 'px');
}

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    for (const width of [390,1280]) await check(browser, width);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
