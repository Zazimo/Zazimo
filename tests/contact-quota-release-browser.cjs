const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const html=readFileSync(require('node:path').join(__dirname,'..','index.html'),'utf8');
async function check(browser,width){
 const page=await browser.newPage({viewport:{width,height:844},serviceWorkers:'block'});page.setDefaultTimeout(7500);
 await page.route('**/*',route=>route.request().isNavigationRequest()&&new URL(route.request().url()).origin==='https://app.invalid'?route.fulfill({contentType:'text/html',body:html}):route.abort());
 await page.addInitScript(()=>{
  window.quotaCase={mode:'limit',calls:[]};
  const row={id:'fixture-id',requester_id:'peer',recipient_id:'viewer',status:'accepted'};
  window.fetch=async (url,options={})=>{
   const u=new URL(url,location.href);
   if(u.pathname==='/rest/v1/friendships'){
    const method=options.method||'GET';quotaCase.calls.push(method);
    if(method==='PATCH'){
     if(quotaCase.mode==='limit')return Response.json({message:'Free: daily new contact limit reached'},{status:400});
     if(quotaCase.mode==='lost')throw Error('lost reply');
     return Response.json([row]);
    }
    return Response.json(quotaCase.mode==='accepted'?[row]:[{...row,status:'pending'}]);
   }
   if(u.pathname.endsWith('/is_platform_admin'))return Response.json(false);
   return Response.json([]);
  }
 });
 await page.goto('https://app.invalid/Zazimo/');await page.locator('#languageSelect').selectOption(width<500?'sk':'de');
 await page.evaluate(()=>{
  session={user:{id:'viewer'},access_token:'synthetic'};friendships=[{id:'fixture-id',requester_id:'peer',recipient_id:'viewer',status:'pending'}];blockedIds=[];
  const root=document.createElement('div');root.id='quotaFixture';document.body.prepend(root);root.append(friendControls({id:'peer'}));
 });
 const accept=page.locator('#quotaFixture button').first();
 await accept.click();
 await page.waitForFunction(()=>document.getElementById('friendStatus').textContent.includes('Kontaktlimit')||document.getElementById('friendStatus').textContent.includes('limit kontaktov'));
 assert.deepEqual(await page.evaluate(()=>quotaCase.calls),['PATCH']);
 await page.evaluate(()=>quotaCase.mode='lost');
 await accept.click();
 await page.waitForFunction(()=>document.getElementById('friendStatus').textContent.includes('nicht bestätigt')||document.getElementById('friendStatus').textContent.includes('nepotvrdilo'));
 assert.deepEqual(await page.evaluate(()=>quotaCase.calls),['PATCH','PATCH','GET']);
 console.log('PASS: quota refusal and no replay after lost reply at '+width+'px');
 await page.close();
}
(async()=>{const browser=await chromium.launch();try{for(const width of [390,1280])await check(browser,width);}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
