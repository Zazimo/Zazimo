'use strict';
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const ORIGIN='http://127.0.0.1:8765',API='http://127.0.0.1:54321',URL0=ORIGIN+'/Zazimo/';
let stage='startup';
const photoBytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC','base64');
const photoFile={name:'fixture.png',mimeType:'image/png',buffer:photoBytes};
const title='Isolated group journey',ownerText='Synthetic owner group message',memberText='Synthetic member group message';
function step(value){stage=value;}
async function main(){
 const ids=JSON.parse(process.env.BETA_LOCAL_IDENTITIES||'[]'),key=process.env.BETA_LOCAL_KEY;
 assert.equal(ids.length,3);assert.ok(key);
 const source=readFileSync(join(__dirname,'../index.html'),'utf8');
 const app=source.replace(/const API="[^"]+";/,'const API='+JSON.stringify(API)+';').replace(/const KEY="[^"]+";/,'const KEY='+JSON.stringify(key)+';');
 assert.ok(app.includes('const API="'+API+'"')&&app!==source);
 const core=new Set(['/rest/v1/profiles','/rest/v1/rpc/my_profile_details','/rest/v1/community_groups','/rest/v1/community_members','/rest/v1/community_posts']);
 const browser=await chromium.launch(),contexts=[],pages=[],requests=[],errors=[],photoResponses=[];
 try{
  for(const [i,width] of [1280,390,390].entries()){
   step('group-sign-in-'+i);
   const ctx=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block',locale:'de-DE'});contexts.push(ctx);
   const p=await ctx.newPage();pages.push(p);p.setDefaultTimeout(15000);
   p.on('pageerror',()=>errors.push('page-error'));
   p.on('response',response=>{
    const u=new URL(response.url());
    if(u.origin===API&&u.pathname.startsWith('/storage/v1/object/sign/community-photos/')&&response.request().method()==='GET'&&response.status()===200){
     photoResponses.push({account:i,path:u.pathname,body:response.body()});
    }
   });
   await p.route('**/*',route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin===ORIGIN&&req.isNavigationRequest()&&u.pathname.startsWith('/Zazimo/'))return route.fulfill({contentType:'text/html',body:app});
    if(u.origin!==API)return route.abort();
    if(u.pathname.startsWith('/auth/v1/')||core.has(u.pathname)||u.pathname.startsWith('/storage/v1/object/community-photos/')||u.pathname.startsWith('/storage/v1/object/sign/community-photos/')){requests.push({path:u.pathname,method:req.method(),account:i});return route.continue();}
    const headers={'access-control-allow-origin':ORIGIN,'access-control-allow-methods':'GET,POST,PATCH,DELETE,OPTIONS','access-control-allow-headers':'apikey,authorization,content-type,prefer'};
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    return route.fulfill({json:u.pathname.endsWith('/is_platform_admin')?false:[],headers});
   });
   await p.goto(URL0);await p.locator('#languageSelect').selectOption('de');
   if(await p.locator('#authOpen').isVisible())await p.locator('#authOpen').click();
   await p.locator('#email').fill(ids[i].email);await p.locator('#password').fill(ids[i].password);
   await p.locator('#loginBtn').click();await p.waitForFunction(uid=>session?.user?.id===uid,ids[i].id);
   await p.locator('#newMemberGuide').waitFor();
  }
  const [a,b,c]=pages;
  const card=p=>p.locator('#groupResults > article').filter({hasText:title});
  const openGroups=async p=>{await p.bringToFront();await p.locator('#groupsOpen').click();await p.locator('#groupsPanel').waitFor();};
  const openDiscussion=async p=>{await p.bringToFront();await card(p).getByRole('button',{name:'Diskussion',exact:true}).click();await p.locator('#groupDiscussion').waitFor();};
  const postCard=(p,text)=>p.locator('#groupPosts > article').filter({hasText:text});
  const visiblePhoto=async(p,text)=>{
   const img=postCard(p,text).locator('img');
   await img.waitFor({state:'visible'});await img.scrollIntoViewIfNeeded();
   await p.waitForFunction(el=>el.complete&&el.naturalWidth>0,await img.elementHandle());
   const src=await img.getAttribute('src');assert.ok(src);const url=new URL(src);
   assert.equal(url.origin,API);assert.match(url.pathname,/^\/storage\/v1\/object\/sign\/community-photos\//);
   return url.pathname;
  };
  const post=async(p,text)=>{
   await p.locator('#groupPostBody').fill(text);
   await p.locator('#groupPostPhoto').setInputFiles(photoFile);
   await p.locator('#groupPostForm button[type=submit]').click();
   await p.locator('#groupPosts').getByText(text,{exact:true}).waitFor();
   return visiblePhoto(p,text);
  };
  const refreshFeed=async p=>{await p.bringToFront();await p.evaluate(()=>refreshSocialFeed());};
  step('create-group');await openGroups(a);
  await a.locator('#groupsPanel details:has(#groupForm) > summary').click();
  await a.locator('#groupName').fill(title);await a.locator('#groupDescription').fill('Disposable group');
  await a.locator('#groupCreateSubmit').click();await card(a).waitFor();
  const gid=await a.evaluate(title=>groups.find(x=>x.name===title)?.id,title);
  assert.match(gid,/^[a-f0-9-]{36}$/i);
  step('owner-post-photo');await openDiscussion(a);const ownerPhoto=await post(a,ownerText);
  step('nonmember-before-join');await openGroups(c);await card(c).waitFor();
  assert.equal(await card(c).getByRole('button',{name:'Diskussion',exact:true}).count(),0);
  await refreshFeed(c);assert.equal(await c.locator('#feedPosts').getByText(ownerText,{exact:true}).count(),0);
  step('member-joins');await openGroups(b);await card(b).waitFor();
  await card(b).getByRole('button',{name:'Beitreten',exact:true}).click();
  await card(b).getByRole('button',{name:'Gruppe verlassen',exact:true}).waitFor();
  await openDiscussion(b);await b.locator('#groupPosts').getByText(ownerText,{exact:true}).waitFor();
  step('member-sees-owner-photo');assert.equal(await visiblePhoto(b,ownerText),ownerPhoto);
  step('member-post-photo');const memberPhoto=await post(b,memberText);await refreshFeed(b);
  await b.locator('#feedPosts').getByText(ownerText,{exact:true}).waitFor();
  await b.locator('#feedPosts').getByText(memberText,{exact:true}).waitFor();
  step('owner-sees-member-post');await a.bringToFront();await a.evaluate(()=>loadGroupPosts());
  await a.locator('#groupPosts').getByText(memberText,{exact:true}).waitFor();
  step('owner-sees-member-photo');assert.equal(await visiblePhoto(a,memberText),memberPhoto);
  assert.ok(ownerPhoto.includes('/'+gid+'/'+ids[0].id+'/'));
  assert.ok(memberPhoto.includes('/'+gid+'/'+ids[1].id+'/'));
  for(const [account,path] of [[0,ownerPhoto],[1,ownerPhoto],[1,memberPhoto],[0,memberPhoto]]){
   const hit=photoResponses.find(x=>x.account===account&&x.path===path);assert.ok(hit,'Missing real signed image response');
   assert.deepEqual(await hit.body,photoBytes);
  }
  console.log('PASS: actual owner and member browser upload, publication and exact signed PNG bytes at 390/1280');
  step('member-leaves');await b.bringToFront();await b.locator('#discussionClose').click();
  const confirmation=b.waitForEvent('dialog').then(d=>d.accept());
  await Promise.all([confirmation,card(b).getByRole('button',{name:'Gruppe verlassen',exact:true}).click()]);
  await card(b).getByRole('button',{name:'Beitreten',exact:true}).waitFor();
  assert.equal(await card(b).getByRole('button',{name:'Diskussion',exact:true}).count(),0);
  const beforeDepartureRefresh=requests.filter(r=>r.account===1&&r.path.startsWith('/storage/v1/object/sign/community-photos/')&&r.method==='POST').length;
  await refreshFeed(b);
  assert.equal(await b.locator('#groupPosts img').count(),0);
  assert.equal(await b.locator('#feedPosts').getByText(ownerText,{exact:true}).count(),0);
  assert.equal(await b.locator('#feedPosts').getByText(memberText,{exact:true}).count(),0);
  assert.equal(requests.filter(r=>r.account===1&&r.path.startsWith('/storage/v1/object/sign/community-photos/')&&r.method==='POST').length,beforeDepartureRefresh);
  assert.equal(requests.filter(r=>r.account===2&&r.path.startsWith('/storage/v1/object/sign/community-photos/')).length,0);
  step('unrelated-still-excluded');await refreshFeed(c);
  assert.equal(await c.locator('#feedPosts').getByText(ownerText,{exact:true}).count(),0);
  assert.equal(await c.locator('#feedPosts').getByText(memberText,{exact:true}).count(),0);
  assert.ok(requests.some(r=>r.path==='/rest/v1/community_groups'&&r.method==='POST'&&r.account===0));
  assert.ok(requests.some(r=>r.path==='/rest/v1/community_members'&&r.method==='POST'&&r.account===1));
  assert.ok(requests.some(r=>r.path==='/rest/v1/community_members'&&r.method==='DELETE'&&r.account===1));
  assert.ok(requests.some(r=>r.path==='/rest/v1/community_posts'&&r.method==='POST'&&r.account===1));
  assert.ok(requests.some(r=>r.path==='/rest/v1/community_posts'&&r.method==='GET'&&r.account===2));
  assert.deepEqual(errors,[]);
  assert.equal(requests.filter(r=>r.method==='POST'&&r.path.startsWith('/storage/v1/object/community-photos/')).length,2);
  console.log('PASS: fresh photo views excluded on departure and for unrelated account; no duplicate uploads');
 }finally{for(const context of contexts)await context.close();await browser.close();}
}
main().catch(()=>{console.error('FAIL_STAGE: '+stage);process.exitCode=1;});
