const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const {readFileSync}=require('node:fs');const html=readFileSync(path.join(__dirname,'../index.html'),'utf8');
async function check(browser,width){
 const page=await browser.newPage({viewport:{width,height:844},locale:'en-US',serviceWorkers:'block'});page.setDefaultTimeout(7500);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',route=>route.request().isNavigationRequest()&&new URL(route.request().url()).origin==='https://app.invalid'?route.fulfill({contentType:'text/html',body:html}):route.abort());
 await page.addInitScript(()=>{
  window.emailCase={signup:[],recover:[],login:0,guestReads:[],lookup:[]};
  const row={id:'fixture-2',title:'Synthetic hike',capacity:8,organizer_id:'owner',location:'Trailhead',starts_at:'2099-01-01T10:00:00Z',category:'Sport'};
  let signed=false;
  window.fetch=async (url,options={})=>{
   const u=new URL(url,location.href);
   if(u.pathname==='/auth/v1/signup'){emailCase.signup.push(u.searchParams.get('redirect_to'));return Response.json({user:{id:'member'}});}
   if(u.pathname==='/auth/v1/recover'){emailCase.recover.push({redirect:u.searchParams.get('redirect_to'),method:JSON.parse(options.body).code_challenge_method});return Response.json({});}
   if(u.pathname==='/auth/v1/token'){emailCase.login++;signed=true;return Response.json({user:{id:'member',email:'synthetic@example.test'},access_token:'synthetic-login'});}
   if(['/rest/v1/events','/rest/v1/event_participants','/rest/v1/profiles'].includes(u.pathname)&&!signed){emailCase.guestReads.push(u.pathname);return Response.json([], {status:403});}
   if(u.pathname==='/rest/v1/events'&&u.searchParams.get('id')==='eq.fixture-2'){emailCase.lookup.push('fixture-2');return Response.json([row]);}
   if(u.pathname==='/rest/v1/events')return Response.json([]);
   if(u.pathname.endsWith('/is_platform_admin'))return Response.json(false);
   return Response.json([]);
  }
 });
 const origin='https://app.invalid',start=origin+'/Zazimo/index.html?event=fixture-2&redirect_to=https://else.invalid';
 await page.goto(start);await page.locator('#languageSelect').selectOption('en');await page.locator('#linkedActivityAction').click();
 await page.locator('#email').fill('synthetic@example.test');await page.locator('#password').fill('synthetic-only');
 await page.locator('#registerBtn').click();await page.waitForFunction(()=>emailCase.signup.length===1);
 const redirect=await page.evaluate(()=>emailCase.signup[0]);
 assert.equal(redirect,origin+'/Zazimo/?event=fixture-2&auth_return=signup');
 assert.deepEqual(await page.evaluate(()=>emailCase.guestReads),[]);
 await page.goto(redirect+'#type=signup&access_token=discard-me&refresh_token=discard-me');
 await page.waitForFunction(()=>!location.hash&&!new URL(location.href).searchParams.has('auth_return'));
 assert.equal(new URL(page.url()).searchParams.get('event'),'fixture-2');
 assert.equal(await page.evaluate(()=>emailCase.login),0);
 assert.equal(await page.evaluate(()=>localStorage.getItem('zazimo.auth.session.v1')),null);
 assert.deepEqual(errors,[]);
 await page.locator('#linkedActivityAction').click();
 await page.locator('#email').fill('synthetic@example.test');await page.locator('#password').fill('synthetic-only');
 await page.locator('#loginBtn').click();
 await page.locator('#eventDialog').waitFor();
 assert.equal(await page.locator('#detailTitle').innerText(),'Synthetic hike');
 assert.deepEqual(await page.evaluate(()=>emailCase.lookup),['fixture-2']);
 assert.deepEqual(errors,[]);await page.close();console.log('Email signup return and exact manual-sign-in invitation passed at '+width+'px');
}
(async()=>{let b=await chromium.launch();try{for(const width of [390,1280])await check(b,width);}finally{await b.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
