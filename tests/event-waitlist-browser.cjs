const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
async function check(browser,width){
 const page=await browser.newPage({viewport:{width,height:844},locale:'de-DE',serviceWorkers:'block'});
 page.setDefaultTimeout(7500);
 const event='10000000-0000-4000-8000-000000000001',user='00000000-0000-4000-8000-000000000002',host='00000000-0000-4000-8000-000000000001';
 const activity={id:event,organizer_id:host,name:'Trip',place:'Munich',date:'2027-04-04T10:00:00Z',description:'Walk',category:'Sport',capacity:1};
 let state='full',lost=false,promoted=false,missing=false,actions=[],errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),method=req.method();
  const headers={'access-control-allow-origin':'https://zazimo.test','access-control-allow-methods':'GET,POST,PATCH,OPTIONS','access-control-allow-headers':'apikey,authorization,content-type,prefer'};
  const reply=(json,status=200)=>route.fulfill({json,status,headers});
  if(url.href==='https://zazimo.test/')return route.fulfill({path:path.join(__dirname,'..','index.html')});
  if(method==='OPTIONS')return route.fulfill({status:204,headers});
  if(url.pathname==='/rest/v1/rpc/event_waitlist_action'){
   const data=req.postDataJSON();assert.equal(data.p_event,event);assert.equal(req.headers().authorization,'Bearer synthetic');assert.deepEqual(Object.keys(data).sort(),['p_action','p_event']);
   actions.push(data.p_action);if(missing)return reply({message:'Not available'},404);
   if(data.p_action==='join'){state='waiting';if(!lost){lost=true;return route.abort();}}
   if(data.p_action==='leave')state='full';
   return reply({event_id:event,user_id:user,state,position:state==='waiting'?1:null,promoted_at:promoted?'2027-01-01T10:00:00Z':null});
  }
  if(url.pathname==='/rest/v1/event_participants')return reply(state==='joined'?[{event_id:event,user_id:user}]:[]);
  if(url.pathname.startsWith('/rest/v1/'))return reply([]);
  return route.abort();
 });
 await page.goto('https://zazimo.test/');const sk=width<500;await page.locator('#languageSelect').selectOption(sk?'sk':'de');
 await page.evaluate(({user,activity})=>{session={user:{id:user},access_token:'synthetic'};showDetails(activity);},{user,activity});
 const panel=page.locator('#eventWaitlistPanel');
 await panel.getByRole('button',{name:sk?'Overiť miesto':'Platz prüfen'}).click();
 const queue=panel.getByRole('button',{name:sk?'Pridať sa do poradovníka':'Auf die Warteliste'});
 await queue.waitFor();assert.ok(await panel.evaluate(n=>n.getBoundingClientRect().width<=innerWidth&&n.scrollWidth<=n.clientWidth+1));
 await queue.click();
 await panel.getByText(sk?'V poradovníku: miesto č. 1':'In der Warteliste: Platz Nr. 1',{exact:true}).waitFor();
 assert.deepEqual(actions,['status','join','status']);
 await panel.getByRole('button',{name:sk?'Odísť z poradovníka':'Warteliste verlassen'}).click();
 await queue.waitFor();assert.deepEqual(actions,['status','join','status','leave']);
 state='joined';promoted=true;
 await panel.getByRole('button',{name:sk?'Obnoviť stav':'Status aktualisieren'}).click();
 await panel.getByText(sk?'Uvoľnilo sa miesto. Si prihlásený!':'Ein Platz wurde frei. Du bist angemeldet!',{exact:true}).waitFor();
 assert.deepEqual(actions,['status','join','status','leave','status']);
 missing=true;
 await panel.getByRole('button',{name:sk?'Obnoviť stav':'Status aktualisieren'}).click();
 await panel.getByText(sk?'Stav sa nepotvrdil. Over miesto pred ďalším pokusom.':'Status nicht bestätigt. Bitte Platz erneut prüfen.',{exact:true}).waitFor();
 assert.deepEqual(actions,['status','join','status','leave','status','status']);
 assert.equal(await panel.locator('.event-waitlist-actions button').first().isVisible(),false);
 await page.evaluate(()=>{session={user:{id:'00000000-0000-4000-8000-000000000003'},access_token:'other'};});
 await panel.getByRole('button',{name:sk?'Obnoviť stav':'Status aktualisieren'}).click();
 await page.waitForTimeout(100);
 assert.deepEqual(actions,['status','join','status','leave','status','status']);
 assert.deepEqual(errors,[]);await page.close();console.log('Waitlist UI and lost receipt recovery passed at '+width+'px');
}
(async()=>{const browser=await chromium.launch();try{for(const width of [390,1280])await check(browser,width);}finally{await browser.close();}})().catch(error=>{console.error(error);process.exitCode=1;});
