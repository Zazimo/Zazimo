'use strict';
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const html = readFileSync(join(__dirname, '../index.html'), 'utf8');

async function inviteFlow(browser, variant) {
  const ordinary = variant === 'ordinary' || variant === 'recovery';
  const page = await browser.newPage({ locale: 'en-US', reducedMotion: 'reduce', serviceWorkers: 'block', ...(['recovery','malformed'].includes(variant)?{viewport:{width:390,height:844},isMobile:true,hasTouch:true}: {}) });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // No external resources, authentication, user data or API writes.
  await page.route('**/*', route => route.request().isNavigationRequest() &&
    new URL(route.request().url()).origin === 'https://app.invalid'
    ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort());
  await page.addInitScript(mode => {
    const row = { id:'fixture-2', title:'Synthetic hike', capacity:8,
      organizer_id:'owner', location:'Trailhead', starts_at:'2099-01-01T10:00:00Z' };
    const log = window.activityTest = { guestReads:[], lookups:0, feeds:0, rosterReads:0, rosterDeletes:0, admissions:[], attendance:false, attendanceReadsFail:false, attendanceWrites:0, commentDeletes:[], commentPosts:[], commentReads:0, commentReadFailure:false, commentPostLost:false, staffReads:0, eventWrites:[], signedIn:false };
    if(mode==='recovery'){
      window.activityPositions=[];
      Object.defineProperty(navigator,'geolocation',{configurable:true,value:{getCurrentPosition(success,fail){window.activityPositions.push({success,fail});}}});
    }
    window.fetch = async (url,options={}) => {
      const {pathname,searchParams} = new URL(url, location.href);
      if (pathname === '/auth/v1/token') {
        log.signedIn = true;
        return Response.json({ user:{ id:'member', email:'member@example.invalid' }, access_token:'synthetic' });
      }
      if (pathname === '/auth/v1/logout') log.signedIn = false;
      if (!log.signedIn && ['/rest/v1/events','/rest/v1/event_participants','/rest/v1/profiles','/rest/v1/event_comments'].includes(pathname)) {
        log.guestReads.push(pathname);
        return Response.json({ message:'permission denied for table events' }, {status:403});
      }
      if(mode==='recovery'&&pathname==='/rest/v1/event_comments'&&searchParams.get('event_id')==='eq.fixture-3'){
        if(options.method==='DELETE'){
          log.commentDeletes.push(Object.fromEntries(searchParams));return Response.json([]);
        }
        ++log.commentReads;
        if(log.commentReadFailure)throw Error('Synthetic comment read failure');
        return Response.json(log.commentPostLost&&log.commentPosts.length===2?[{id:'recovered-comment',event_id:'fixture-3',user_id:'member',body:log.commentPosts[1].body,created_at:'2026-01-02T00:00:00Z'}]:log.commentDeletes.length?[]:[{id:'comment-fixture',event_id:'fixture-3',user_id:'member',body:'Synthetic comment',created_at:'2026-01-01T00:00:00Z'}]);
      }
      if(mode==='recovery'&&pathname==='/rest/v1/event_comments'&&options.method==='POST'){
        log.commentPosts.push(JSON.parse(options.body));
        if(log.commentPostLost)throw Error('Synthetic lost comment receipt');
        return Response.json([]);
      }
      if(mode==='recovery'&&pathname==='/rest/v1/event_participants'&&searchParams.get('event_id')==='eq.fixture-3'&&searchParams.get('select')==='event_id,user_id'&&(searchParams.get('order')==='user_id.asc'||searchParams.get('user_id')==='eq.participant')){
        ++log.rosterReads;
        if(options.method==='DELETE'){++log.rosterDeletes;log.rosterRemoved=true;throw Error('Synthetic lost removal receipt');}
        return Response.json(log.rosterRemoved?[]:[{event_id:'fixture-3',user_id:'participant'}]);
      }
      if(mode==='recovery'&&pathname==='/rest/v1/event_participants'&&searchParams.get('select')==='event_id,user_id'){
        const own={event_id:'fixture-3',user_id:'member'};
        if(options.method==='POST'){
          log.admissions.push(JSON.parse(options.body));log.attendance=true;++log.attendanceWrites;
          log.attendanceReadsFail=true;throw Error('Synthetic lost join receipt');
        }
        if(options.method==='DELETE'){
          ++log.attendanceWrites;log.attendance=false;return Response.json([own]);
        }
        if(searchParams.get('user_id')==='eq.member'&&log.attendanceReadsFail)
          return Response.json({message:'Temporary attendance read failure'},{status:503});
        return Response.json(log.attendance?[own]:[]);
      }
      if(mode==='recovery'&&pathname==='/rest/v1/events'&&searchParams.get('id')==='eq.fixture-3'&&searchParams.get('select')==='id,capacity')return Response.json([{id:'fixture-3',capacity:8}]);
      if(mode==='recovery'&&pathname==='/rest/v1/event_participants'&&searchParams.get('event_id')==='eq.fixture-3'&&searchParams.get('select')==='user_id'){
        ++log.rosterReads;
        if(options.method==='DELETE'){++log.rosterDeletes;return Response.json([{user_id:'participant'}]);}
        return Response.json([{user_id:'participant'}]);
      }
      if(mode==='recovery'&&pathname==='/rest/v1/event_coordinators'&&searchParams.get('event_id')==='eq.fixture-3'&&searchParams.get('select')==='event_id,user_id'){
        ++log.staffReads;
        return Response.json(log.coordinatorAssigned&&(!searchParams.has('user_id')||searchParams.get('user_id')==='eq.coordinator')?[{event_id:'fixture-3',user_id:'coordinator'}]:[]);
      }
      if(mode==='recovery'&&pathname==='/rest/v1/event_coordinators'&&options.method==='POST'){
        log.coordinatorWrites=(log.coordinatorWrites||0)+1;
        const payload=JSON.parse(options.body);if(payload.event_id!=='fixture-3'||payload.user_id!=='coordinator')throw Error('wrong assignment');
        log.coordinatorAssigned=true;throw Error('Synthetic lost assignment receipt');
      }
      if(mode==='recovery'&&pathname==='/rest/v1/events'&&options.method==='POST'){
        log.createWrites=(log.createWrites||0)+1;
        log.createdEvent=JSON.parse(options.body);log.createReadFails=true;
        throw Error('Synthetic lost creation receipt');
      }
      if(mode==='recovery'&&pathname==='/rest/v1/events'&&log.createdEvent&&searchParams.get('id')==='eq.'+log.createdEvent.id){
        if(log.createReadFails)return Response.json({message:'Temporary creation read failure'},{status:503});
        return Response.json([log.createdEvent]);
      }
      if(mode==='recovery'&&pathname==='/rest/v1/events'&&options.method==='PATCH'){
        log.eventWrites.push({params:Object.fromEntries(searchParams),payload:JSON.parse(options.body)});
        return Response.json([{id:'fixture-3',organizer_id:'member'}]);
      }
      if(mode==='recovery'&&pathname==='/rest/v1/events'&&searchParams.get('id')==='eq.fixture-3'&&searchParams.get('select')==='id,organizer_id')return Response.json([{id:'fixture-3',organizer_id:'member'}]);
      if (pathname === '/rest/v1/events') {
        if (searchParams.has('id') && searchParams.get('id').startsWith('eq.')) {
          ++log.lookups;
          if(mode==='malformed'&&searchParams.get('id')==='eq.fixture-2'){
            log.lookupOptions={strictCache:options.cache,redirect:options.redirect};
            return Response.json(log.lookups===1?[row,{...row,id:'foreign'}]:[row]);
          }
          return Response.json(mode === 'allowed' && searchParams.get('id') === 'eq.fixture-2' ? [row] : []);
        }
        if (searchParams.has('offset') && searchParams.get('order') === 'starts_at.asc,id.asc') {
          ++log.feeds;
          if(mode==='recovery'&&log.feeds===1)return Response.json({message:'Temporary list failure'},{status:503});
        }
        return Response.json([{...row,id:'fixture-3',title:'Other activity',...(mode==='recovery'?{organizer_id:'member'}:{})}]);
      }
      if (pathname.endsWith('/is_platform_admin')) return Response.json(false);
      return Response.json([]);
    };
  }, variant);
  const target = 'https://app.invalid/?keep=yes' + (ordinary ? '' : '&event=fixture-2');
  await page.goto(target);
  const language = page.locator('#languageSelect');
  const notice = page.locator('#linkedActivityStatus');
  const action = page.locator('#linkedActivityAction');
  if (ordinary) {
    await page.locator('#activityCount').filter({ hasText: 'Sign in to see online activities.' }).waitFor();
    await language.selectOption('sk');
    assert.match(await page.locator('#activityCount').innerText(), /Prihlás sa/);
    await language.selectOption('en');
    await page.locator('#authOpen').click();
  } else {
    await action.waitFor();
    await language.selectOption('sk');
    assert.match(await notice.innerText(), /Prihlás sa.*aktivitu/);
    assert.equal(await action.innerText(), 'Prihlásiť sa');
    await language.selectOption('en');
    assert.equal(await action.innerText(), 'Sign in');
    assert.equal(await page.locator('#eventDialog').isVisible(), false);
    await page.context().setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    await page.context().setOffline(false);
    await page.waitForFunction(() => navigator.onLine);
    assert.equal(new URL(page.url()).searchParams.get('event'), 'fixture-2');
    await action.click();
  }
  assert.deepEqual(await page.evaluate(() => activityTest.guestReads), []);
  assert.doesNotMatch(await page.locator('#activityCount').innerText(),/permission denied/i);
  await page.locator('#email').fill('member@example.invalid');
  await page.locator('#password').fill('synthetic-only');
  await page.locator('#loginBtn').click();
  await page.waitForFunction(() => activityTest.feeds > 0);
  if (variant === 'allowed') {
    await page.locator('#eventDialog').waitFor();
    assert.equal(await page.locator('#detailTitle').innerText(), 'Synthetic hike');
    await page.locator('#closeDetail').click();
    await page.waitForFunction(() => !new URL(location.href).searchParams.has('event'));
    assert.equal(new URL(page.url()).searchParams.get('keep'), 'yes');
  } else if (variant === 'unavailable') {
    await notice.filter({ hasText:'This activity is unavailable.' }).waitFor();
    await language.selectOption('sk');
    assert.equal(await notice.innerText(), 'Táto aktivita nie je dostupná.');
    assert.equal(await action.innerText(), 'Skúsiť znova');
    await language.selectOption('en');
    assert.equal(await action.innerText(), 'Try again');
    assert.equal(await page.locator('#eventDialog').isVisible(), false);
  }
  if(variant==='malformed'){
    await notice.filter({hasText:'Could not load this activity.'}).waitFor();
    assert.equal(await page.locator('#eventDialog').isVisible(),false);
    assert.deepEqual(await page.evaluate(()=>activityTest.lookupOptions),{strictCache:'no-store',redirect:'error'});
    await action.click();
    await page.locator('#eventDialog').waitFor();
    assert.equal(await page.locator('#detailTitle').innerText(),'Synthetic hike');
    await page.locator('#closeDetail').click();
    await page.waitForFunction(()=>!new URL(location.href).searchParams.has('event'));
  }
  assert.equal(await page.evaluate(() => activityTest.lookups), ordinary ? 0 : variant==='malformed'?2:1);
  if(variant==='recovery'){
    await page.locator('#activityCount').filter({hasText:'Activities could not be loaded completely.'}).waitFor();
    await page.locator('#myEventsOnly').check();
    assert.match(await page.locator('#activityCount').innerText(),/Activities could not be loaded completely.*complete results unknown/);
    await page.evaluate(()=>refreshActivityOccupancy());
    assert.equal(await page.evaluate(()=>activityTest.feeds),2);
  }
  await page.locator('#activities').filter({hasText:'Other activity'}).waitFor();
  if(variant==='recovery'){
    page.on('dialog', dialog=>dialog.accept());
    const roster=()=>page.evaluate(()=>showEventMembers({id:'fixture-3',name:'Other activity',organizer_id:'member'}));
    const remove=page.locator('dialog[data-member-profile-dialog] button').filter({hasText:'Entfernen'});
    await roster();await remove.waitFor();
    await page.evaluate(()=>{window.retiredRosterRemove=[...document.querySelectorAll('dialog[data-member-profile-dialog] button')].find(b=>b.textContent==='Entfernen');});
    await page.evaluate(async()=>{await setSession(null);await setSession({user:{id:'member',email:'member@example.invalid'},access_token:'synthetic'});await refreshRemote();await window.retiredRosterRemove.onclick();});
    assert.equal(await page.evaluate(()=>activityTest.rosterDeletes),0);
    await roster();await remove.waitFor();await remove.click();
    await page.waitForFunction(()=>activityTest.rosterDeletes===1);
    await remove.waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>activityTest.rosterDeletes),1);
    await page.evaluate(()=>{activityTest.rosterRemoved=false;});
    await page.locator('dialog[data-member-profile-dialog] button').filter({hasText:'Schließen'}).click();
    await page.locator('#activities').filter({hasText:'Other activity'}).waitFor();
    await page.evaluate(()=>{
      const a=remoteActivities.find(x=>x.id==='fixture-3');
      showDetails(a);
      window.retiredMemberAction=document.getElementById('eventMembersOpen').onclick;
      window.retiredCalendarAction=document.getElementById('detailCalendar').onclick;
      const card=[...document.querySelectorAll('#activities .card')].find(x=>x.textContent.includes('Other activity'));
      window.retiredJoin=[...card.querySelectorAll('button')].find(b=>b.textContent===uiText('Teilnehmen'));
      if(!window.retiredJoin)throw Error('Missing admission control');
    });
    await page.evaluate(async()=>{await setSession(null);await setSession({user:{id:'member',email:'member@example.invalid'},access_token:'synthetic'});await refreshRemote();});
    await page.locator('#activities').filter({hasText:'Other activity'}).waitFor();
    const stale=await page.evaluate(()=>{
      showDetails(remoteActivities.find(x=>x.id==='fixture-3'));
      let calendarDownloads=0;const create=URL.createObjectURL;
      URL.createObjectURL=function(blob){if(blob.type.includes('text/calendar'))++calendarDownloads;return create.call(URL,blob);};
      try{window.retiredMemberAction();window.retiredCalendarAction();window.retiredJoin.click();}
      finally{URL.createObjectURL=create;}
      return {calendarDownloads,rosters:document.querySelectorAll('dialog[data-member-profile-dialog]').length};
    });
    assert.deepEqual(stale,{calendarDownloads:0,rosters:0});
    const calendar=await page.evaluate(async()=>{
      const a={...remoteActivities.find(x=>x.id==='fixture-3'),name:'Žilina 🚶 東京 '.repeat(50)};
      let file;const create=URL.createObjectURL;
      URL.createObjectURL=function(blob){if(blob.type.includes('text/calendar'))file=blob;return create.call(URL,blob);};
      try{downloadEventCalendar(a);return file?await file.text():'';}
      finally{URL.createObjectURL=create;}
    });
    assert.ok(calendar.includes('\r\n '));
    assert.ok(calendar.split('\r\n').every(line=>Buffer.byteLength(line,'utf8')<=75));
    assert.ok(calendar.replace(/\r\n /g,'').includes('SUMMARY:'+('Žilina 🚶 東京 '.repeat(50))+'\r\n'));

    assert.deepEqual(await page.evaluate(()=>activityTest.admissions),[]);
    await page.locator('#eventMembersOpen').click();await remove.waitFor();
    await page.locator('dialog[data-member-profile-dialog] button').filter({hasText:'Schließen'}).click();
    await page.locator('#closeDetail').click();
    await page.evaluate(()=>{
      const card=[...document.querySelectorAll('#activities .card')].find(x=>x.textContent.includes('Other activity'));
      const join=[...card.querySelectorAll('button')].find(b=>b.textContent===uiText('Teilnehmen'));
      if(!join)throw Error('Missing fresh admission control');join.click();
    });
    await page.waitForFunction(()=>activityTest.admissions.length===1);
    assert.deepEqual(await page.evaluate(()=>activityTest.admissions),[{event_id:'fixture-3',user_id:'member'}]);
    const attendanceCard=page.locator('#activities .card').filter({hasText:'Other activity'});
    const check=attendanceCard.getByRole('button',{name:'Check attendance',exact:true});
    await check.waitFor();
    await page.evaluate(()=>{activityTest.attendanceReadsFail=false;});
    await check.click();
    await page.waitForFunction(()=>participants.some(p=>p.event_id==='fixture-3'&&p.user_id==='member'));
    assert.equal(await page.evaluate(()=>activityTest.attendanceWrites),1);
    await attendanceCard.getByRole('button',{name:await page.evaluate(()=>uiText('Teilnahme absagen')),exact:true}).click();
    await page.waitForFunction(()=>activityTest.attendanceWrites===2&&!participants.some(p=>p.event_id==='fixture-3'&&p.user_id==='member'));
    assert.equal(await page.evaluate(()=>activityTest.attendance),false);
    // A real mobile DOM can retain a removed handler and deliver a delayed
    // geolocation callback after a logout/login to the same member.
    const openComments=()=>page.evaluate(()=>showDetails(remoteActivities.find(x=>x.id==='fixture-3')));
    await openComments();
    await page.locator('#commentList button').waitFor();
    await page.evaluate(()=>{window.retiredCommentDelete=document.querySelector('#commentList button').onclick;});
    await page.locator('#eventLocation').click();
    await page.waitForFunction(()=>activityPositions.length===1);
    await page.evaluate(async()=>{await setSession(null);await setSession({user:{id:'member',email:'member@example.invalid'},access_token:'synthetic'});await refreshRemote();});
    await openComments();
    await page.locator('#commentList button').waitFor();
    await page.evaluate(async()=>{
      activityPositions[0].success({coords:{latitude:0.12345,longitude:0.12345}});
      await window.retiredCommentDelete();
    });
    assert.equal(await page.locator('#commentBody').inputValue(),'');
    assert.deepEqual(await page.evaluate(()=>activityTest.commentDeletes),[]);
    await page.locator('#eventLocation').click();
    await page.waitForFunction(()=>activityPositions.length===2);
    await page.evaluate(()=>activityPositions[1].success({coords:{latitude:0.12345,longitude:0.12345}}));
    assert.equal(await page.locator('#commentBody').inputValue(),'📍 Standort: 0.12345, 0.12345');
    await page.locator('#commentForm button[type="submit"]').click();
    await page.waitForFunction(()=>activityTest.commentPosts.length===1);
    assert.deepEqual(await page.evaluate(()=>activityTest.commentPosts),[{event_id:'fixture-3',user_id:'member',body:'📍 Standort: 0.12345, 0.12345'}]);
    await page.locator('#commentList button').waitFor();
    await page.locator('#commentList button').click();
    await page.waitForFunction(()=>activityTest.commentDeletes.length===1);
    assert.deepEqual(await page.evaluate(()=>activityTest.commentDeletes),[{id:'eq.comment-fixture',event_id:'eq.fixture-3',user_id:'eq.member'}]);
    await page.waitForFunction(()=>!document.querySelector('#commentForm button[type="submit"]').disabled);
    // Provider callbacks cannot outlive the one-shot comment-location request.
    const locationRecovery=await page.evaluate(()=>{
      const button=document.getElementById("eventLocation"),field=document.getElementById("commentBody"),status=document.getElementById("commentStatus");
      const originalGeo=navigator.geolocation,originalConfirm=window.confirm,originalTimeout=window.setTimeout,originalClear=window.clearTimeout;
      const hiddenDescriptor=Object.getOwnPropertyDescriptor(document,"hidden");
      let success,expire,calls=0,throwProvider=false;
      window.confirm=()=>true;
      Object.defineProperty(navigator,"geolocation",{configurable:true,value:{getCurrentPosition(ok){calls++;success=ok;if(throwProvider)throw Error("Provider failed");}}});
      window.setTimeout=(fn,ms,...args)=>{if(ms===15000){expire=()=>fn(...args);return 123456788;}return originalTimeout(fn,ms,...args);};
      window.clearTimeout=id=>{if(id!==123456788)originalClear(id);};
      const fix={coords:{latitude:0,longitude:0}};
      const edit=text=>{field.value=text;field.dispatchEvent(new Event("input",{bubbles:true}));};
      const restoreHidden=()=>{if(hiddenDescriptor)Object.defineProperty(document,"hidden",hiddenDescriptor);else delete document.hidden;};
      try{
        edit("Timeout");button.onclick();const pending=button.disabled,late=success;expire();late(fix);
        const timeout=pending&&!button.disabled&&field.value==="Timeout"&&!!status.textContent;
        button.onclick();const duplicate=success;success(fix);duplicate({coords:{latitude:1,longitude:1}});
        const once=field.value==="📍 Standort: 0.00000, 0.00000"&&!button.disabled;
        edit("Hidden");button.onclick();const hiddenReply=success;
        Object.defineProperty(document,"hidden",{configurable:true,value:true});
        document.dispatchEvent(new Event("visibilitychange"));hiddenReply(fix);
        const hidden=field.value==="Hidden"&&!button.disabled;restoreHidden();
        edit("Exception");throwProvider=true;button.onclick();throwProvider=false;
        const thrown=!button.disabled&&field.value==="Exception";
        edit("Invalid");button.onclick();success({coords:{latitude:91,longitude:0}});
        const invalid=!button.disabled&&field.value==="Invalid";
        edit("Changed");button.onclick();const old=success;edit("New draft");old(fix);
        const edited=field.value==="New draft"&&!button.disabled;
        const before=calls;window.confirm=()=>{Object.defineProperty(document,"hidden",{configurable:true,value:true});return true;};
        button.onclick();const consentRetired=calls===before;restoreHidden();window.confirm=()=>true;
        commentWriteScope=new AbortController();button.onclick();const writing=calls===before;commentWriteScope=null;
        return {timeout,once,hidden,thrown,invalid,edited,consentRetired,writing};
      }finally{
        invalidateEventLocation();commentWriteScope=null;restoreHidden();window.confirm=originalConfirm;window.setTimeout=originalTimeout;window.clearTimeout=originalClear;
        Object.defineProperty(navigator,"geolocation",{configurable:true,value:originalGeo});edit("");
      }
    });
    assert.deepEqual(locationRecovery,{timeout:true,once:true,hidden:true,thrown:true,invalid:true,edited:true,consentRetired:true,writing:true});
    // A lost write receipt followed by a failed read must preserve the draft,
    // disable sending and recover with a read only, not a duplicate POST.
    await page.evaluate(()=>{activityTest.commentPostLost=true;activityTest.commentReadFailure=true;});
    await page.locator('#commentBody').fill('Possibly saved on the server');
    await page.locator('#commentForm button[type="submit"]').click();
    await page.waitForFunction(()=>activityTest.commentPosts.length===2&&!!document.querySelector('#commentList button'));
    assert.equal(await page.locator('#commentBody').inputValue(),'Possibly saved on the server');
    assert(await page.locator('#commentForm button[type="submit"]').isDisabled());
    assert.match(await page.locator('#commentStatus').textContent(),/nicht bestätigt|not confirmed/i);
    const readsBeforeRetry=await page.evaluate(()=>activityTest.commentReads);
    await page.evaluate(()=>{activityTest.commentReadFailure=false;});
    await page.locator('#commentList button').click();
    await page.waitForFunction(()=>document.querySelector('#commentList').textContent.includes('Possibly saved on the server')&&!document.querySelector('#commentForm button[type="submit"]').disabled);
    assert.equal(await page.evaluate(()=>activityTest.commentReads),readsBeforeRetry+1);
    assert.equal(await page.evaluate(()=>activityTest.commentPosts.length),2);
    assert.equal(await page.locator('#commentBody').inputValue(),'Possibly saved on the server');
    await page.locator('#closeDetail').click();

    // Real retained mobile card nodes cannot act in the replacement session.
    await page.evaluate(()=>{
      const card=[...document.querySelectorAll('#activities .card')].find(x=>x.textContent.includes('Other activity'));
      window.retiredOwnerEdit=[...card.querySelectorAll('button')].find(b=>b.textContent==='Bearbeiten');
      window.retiredOwnerDelete=[...card.querySelectorAll('button')].find(b=>b.textContent===uiText('Aktivität löschen'));
      window.retiredStaff=[...card.querySelectorAll('details')].find(d=>d.querySelector('summary')?.textContent==='Coordinators');
      if(!window.retiredOwnerEdit||!window.retiredOwnerDelete||!window.retiredStaff)throw Error('Missing staff controls');
    });
    const staffReads=await page.evaluate(()=>activityTest.staffReads);
    await page.evaluate(async()=>{
      await setSession(null);await setSession({user:{id:'member',email:'member@example.invalid'},access_token:'synthetic'});await refreshRemote();
      window.retiredOwnerEdit.click();window.retiredOwnerDelete.click();
      window.retiredStaff.open=true;window.retiredStaff.dispatchEvent(new Event('toggle'));
    });
    assert.equal(await page.locator('#editEventId').inputValue(),'');
    assert.equal(await page.evaluate(()=>activityTest.staffReads),staffReads);
    assert.deepEqual(await page.evaluate(()=>activityTest.eventWrites),[]);
    const freshCard=page.locator('#activities .card').filter({hasText:'Other activity'});
    await page.evaluate(()=>{publicProfiles.push({id:'coordinator',display_name:'Synthetic Coordinator'});});
    await freshCard.locator('summary').filter({hasText:'Coordinators'}).click();
    await page.waitForFunction(count=>activityTest.staffReads>count,staffReads);
    const staff=freshCard.locator('details').filter({has:page.locator('summary').filter({hasText:'Coordinators'})});
    await staff.getByRole('combobox',{name:'Select coordinator'}).selectOption('coordinator');
    await staff.getByRole('button',{name:'Add coordinator',exact:true}).click();
    await page.waitForFunction(()=>activityTest.coordinatorAssigned);
    await staff.locator('.chat-identity').filter({hasText:'Synthetic Coordinator'}).waitFor();
    assert.equal(await page.evaluate(()=>activityTest.coordinatorWrites),1);
    await freshCard.locator('button').filter({hasText:/^Bearbeiten$/}).click();
    assert.equal(await page.locator('#editEventId').inputValue(),'fixture-3');
    await page.locator('#name').fill('Edited synthetic activity');
    await page.locator('#description').fill('Synthetic description');
    await page.locator('#activityForm button[type="submit"]').click();
    await page.waitForFunction(()=>activityTest.eventWrites.length===1);
    await page.locator('#form').waitFor({state:'hidden'});
    const edited=await page.evaluate(()=>activityTest.eventWrites[0]);
    assert.deepEqual(edited.params,{id:'eq.fixture-3',organizer_id:'eq.member'});
    assert.equal(edited.payload.title,'Edited synthetic activity');
    assert.equal(edited.payload.organizer_id,undefined);

    await page.evaluate(()=>showForm('new'));
    await page.locator('#name').fill('New synthetic activity');
    await page.locator('#place').fill('Synthetic place');
    await page.locator('#category').selectOption('Sonstiges');
    await page.locator('#date').fill('2027-01-03T10:00');
    await page.locator('#description').fill('Synthetic description');
    await page.locator('#capacity').fill('20');
    await page.locator('#activityForm button[type="submit"]').click();
    await page.locator('#saveStatus').filter({hasText:'Creation unconfirmed'}).waitFor();
    assert.equal(await page.locator('#name').inputValue(),'New synthetic activity');
    assert.equal(await page.evaluate(()=>activityTest.createWrites),1);
    await page.evaluate(()=>{activityTest.createReadFails=false;});
    await page.locator('#activityForm button[type="submit"]').click();
    await page.locator('#form').waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>activityTest.createWrites),1);

  }
  await page.evaluate(() => setSession(null));
  assert.doesNotMatch(await page.locator('#activities').innerText(), /Other activity/);
  if(variant==='recovery')assert.equal(await page.locator('#myEventsOnly').isChecked(),false);
  assert.deepEqual(errors, []);
  console.log('Passed Chromium guest flow: ' + variant);
  await page.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    for (const variant of ['allowed','unavailable','malformed','ordinary','recovery']) await inviteFlow(browser, variant);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
