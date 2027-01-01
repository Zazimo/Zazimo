const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
async function check(browser,width){
 const page=await browser.newPage({viewport:{width,height:844},locale:'de-DE',serviceWorkers:'block'});page.setDefaultTimeout(7500);
 const user='44af9ae4-e03c-4903-b4df-0d7cb61e19a8',other='99fc2138-3d5d-4c0c-ba98-3c31307bb330';
 let owner=user,wrong=false,saves=0,errors=[];
 let row={id:user,revision:0,display_name:null,city:null,bio:null,interests:[],avatar_path:null,hidden_fields:['display_name','interests']};
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),method=req.method();
  const headers={'access-control-allow-origin':'https://zazimo.test','access-control-allow-methods':'GET,POST,PATCH,OPTIONS','access-control-allow-headers':'apikey,authorization,content-type,prefer'};
  const reply=(json,status=200)=>route.fulfill({json,status,headers});
  if(url.href==='https://zazimo.test/')return route.fulfill({path:path.join(__dirname,'..','index.html')});
  if(method==='OPTIONS')return route.fulfill({status:204,headers});
  if(url.pathname==='/rest/v1/rpc/my_profile_details')return reply(wrong?{...row,id:user}:row);
  if(url.pathname==='/rest/v1/rpc/save_profile_details'){
   saves++;const payload=req.postDataJSON();
   row={id:owner,revision:payload.p_revision+1,display_name:payload.p_display_name,city:payload.p_city,bio:payload.p_bio,interests:payload.p_interests,avatar_path:null,hidden_fields:payload.p_hidden_fields};
   return reply(row);
  }
  if(url.pathname.startsWith('/rest/v1/'))return reply([]);
  return route.abort();
 });
 await page.goto('https://zazimo.test/');const sk=width<500;await page.locator('#languageSelect').selectOption(sk?'sk':'de');
 const guide=page.locator('#newMemberGuide');assert.equal(await guide.isVisible(),false);
 const signIn=id=>page.evaluate(async id=>{avatarAccountEpoch++;session={user:{id},access_token:'synthetic'};document.getElementById('profilePanel').classList.remove('hidden');await loadProfileEditor(id,avatarAccountEpoch);},id);
 await signIn(user);
 await guide.waitFor();assert.equal(await guide.locator('progress').getAttribute('value'),'0');
 assert.ok(await guide.evaluate(node=>node.getBoundingClientRect().width<=innerWidth&&node.scrollWidth<=node.clientWidth+1));
 await guide.getByRole('button',{name:sk?'Vyber zobrazované meno · Otvoriť':'Anzeigename wählen · Öffnen'}).click();
 assert.equal(await page.evaluate(()=>document.activeElement.id),'displayName');
 await page.locator('#displayName').fill('Private synthetic alias');
 await guide.getByRole('button',{name:sk?'Pridaj záujmy · Otvoriť':'Interessen hinzufügen · Öffnen'}).click();
 assert.equal(await page.locator('#interestPicker').getAttribute('open'),'');
 assert.equal(await guide.locator('progress').getAttribute('value'),'0');assert.equal(saves,0);
 await page.evaluate(async()=>{document.getElementById('interests').value='Hiking';await saveProfileEditor(['Hiking']);});
 await page.waitForFunction(()=>document.querySelector('#newMemberGuide progress')?.value===2);
 assert.equal(saves,1);assert.equal((await guide.textContent()).includes('Private synthetic alias'),false);
 await page.locator('#languageSelect').selectOption('en');
 await guide.getByRole('heading',{name:'Ready to explore!'}).waitFor();
 await guide.getByRole('button',{name:'Discover your first activity'}).click();
 assert.equal(await page.evaluate(()=>document.activeElement.id),'activitySearch');assert.equal(saves,1);
 await guide.getByRole('button',{name:'Later'}).click();await guide.waitFor({state:'hidden'});
 owner=other;row={...row,id:other,revision:0,display_name:null,interests:[],city:null};await signIn(other);
 await guide.waitFor();assert.equal(await guide.locator('progress').getAttribute('value'),'0');
 wrong=true;await page.evaluate(()=>loadProfileEditor(session.user.id,avatarAccountEpoch));await guide.waitFor({state:'hidden'});
 assert.equal(saves,1);assert.deepEqual(errors,[]);await page.close();
 console.log('New member guide verified at '+width+'px');
}
(async()=>{const browser=await chromium.launch();try{for(const width of [390,1280])await check(browser,width);}finally{await browser.close();}})().catch(error=>{console.error(error);process.exitCode=1;});
