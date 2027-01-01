'use strict';
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const ORIGIN='http://127.0.0.1:8765',API='http://127.0.0.1:54321',URL0=ORIGIN+'/Zazimo/';
let stage='startup';
const title='Isolated group journey',ownerText='Synthetic owner group message',memberText='Synthetic member group message';
function step(value){stage=value;}
async function main(){
 const ids=JSON.parse(process.env.BETA_LOCAL_IDENTITIES||'[]'),key=process.env.BETA_LOCAL_KEY;
 assert.equal(ids.length,3);assert.ok(key);
 const source=readFileSync(join(__dirname,'../index.html'),'utf8');
 const app=source.replace(/const API="[^"]+";/,'const API='+JSON.stringify(API)+';').replace(/const KEY="[^"]+";/,'const KEY='+JSON.stringify(key)+';');
 assert.ok(app.includes('const API="'+API+'"')&&app!==source);
 const core=new Set(['/rest/v1/profiles','/rest/v1/rpc/my_profile_details','/rest/v1/community_groups','/rest/v1/community_members','/rest/v1/community_posts']);
 const browser=await chromium.launch(),contexts=[],pages=[],requests=[],errors=[];
 try{
  for(const [i,width] of [1280,390,390].entries()){
   step('group-sign-in-'+i);
   const ctx=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block',locale:'de-DE'});contexts.push(ctx);
   const p=await ctx.newPage();pages.push(p);p.setDefaultTimeout(15000);
   p.on('pageerror',()=>errors.push('page-error'));
   await p.route('**/*',route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin===ORIGIN&&req.isNavigationRequest()&&u.pathname.startsWith('/Zazimo/'))return route.fulfill({contentType:'text/html',body:app});
    if(u.origin!==API)return route.abort();
    if(u.pathname.startsWith('/auth/v1/')||core.has(u.pathname)){requests.push({path:u.pathname,method:req.method(),account:i});return route.continue();}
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
  const post=async(p,text)=>{await p.locator('#groupPostBody').fill(text);await p.locator('#groupPostForm button[type=submit]').click();await p.locator('#groupPosts').getByText(text,{exact:true}).waitFor();};
  const refreshFeed=async p=>{await p.bringToFront();await p.evaluate(()=>refreshSocialFeed());};
  step('create-group');await openGroups(a);
  await a.locator('#groupsPanel details:has(#groupForm) > summary').click();
  await a.locator('#groupName').fill(title);await a.locator('#groupDescription').fill('Disposable group');
  await a.locator('#groupCreateSubmit').click();await card(a).waitFor();
  const gid=await a.evaluate(title=>groups.find(x=>x.name===title)?.id,title);
  assert.match(gid,/^[a-f0-9-]{36}$/i);
  step('owner-post');await openDiscussion(a);await post(a,ownerText);
  step('nonmember-before-join');await openGroups(c);await card(c).waitFor();
  assert.equal(await card(c).getByRole('button',{name:'Diskussion',exact:true}).count(),0);
  await refreshFeed(c);assert.equal(await c.locator('#feedPosts').getByText(ownerText,{exact:true}).count(),0);
  step('member-joins');await openGroups(b);await card(b).waitFor();
  await card(b).getByRole('button',{name:'Beitreten',exact:true}).click();
  await card(b).getByRole('button',{name:'Gruppe verlassen',exact:true}).waitFor();
  await openDiscussion(b);await b.locator('#groupPosts').getByText(ownerText,{exact:true}).waitFor();
  step('member-post');await post(b,memberText);await refreshFeed(b);
  await b.locator('#feedPosts').getByText(ownerText,{exact:true}).waitFor();
  await b.locator('#feedPosts').getByText(memberText,{exact:true}).waitFor();
  step('owner-sees-member-post');await a.bringToFront();await a.evaluate(()=>loadGroupPosts());
  await a.locator('#groupPosts').getByText(memberText,{exact:true}).waitFor();
  console.log('PASS: actual group creation, membership, discussion and community feed');
  step('member-leaves');await b.bringToFront();await b.locator('#discussionClose').click();
  const confirmation=b.waitForEvent('dialog').then(d=>d.accept());
  await Promise.all([confirmation,card(b).getByRole('button',{name:'Gruppe verlassen',exact:true}).click()]);
  await card(b).getByRole('button',{name:'Beitreten',exact:true}).waitFor();
  assert.equal(await card(b).getByRole('button',{name:'Diskussion',exact:true}).count(),0);
  await refreshFeed(b);
  assert.equal(await b.locator('#feedPosts').getByText(ownerText,{exact:true}).count(),0);
  assert.equal(await b.locator('#feedPosts').getByText(memberText,{exact:true}).count(),0);
  step('unrelated-still-excluded');await refreshFeed(c);
  assert.equal(await c.locator('#feedPosts').getByText(ownerText,{exact:true}).count(),0);
  assert.equal(await c.locator('#feedPosts').getByText(memberText,{exact:true}).count(),0);
  assert.ok(requests.some(r=>r.path==='/rest/v1/community_groups'&&r.method==='POST'&&r.account===0));
  assert.ok(requests.some(r=>r.path==='/rest/v1/community_members'&&r.method==='POST'&&r.account===1));
  assert.ok(requests.some(r=>r.path==='/rest/v1/community_members'&&r.method==='DELETE'&&r.account===1));
  assert.ok(requests.some(r=>r.path==='/rest/v1/community_posts'&&r.method==='POST'&&r.account===1));
  assert.ok(requests.some(r=>r.path==='/rest/v1/community_posts'&&r.method==='GET'&&r.account===2));
  assert.deepEqual(errors,[]);
  console.log('PASS: actual membership departure and nonmember feed exclusion');
 }finally{for(const context of contexts)await context.close();await browser.close();}
}
main().catch(()=>{console.error('FAIL_STAGE: '+stage);process.exitCode=1;});
