// Exercise the real beta document offline. The SDK and all network requests
// are intercepted before navigation. Only synthetic session IDs enter storage.
const assert=require("node:assert/strict");
const path=require("node:path");
const { chromium }=require("playwright");

function installFixture(){
 const user={id:location.search.slice(1)};
 const events=["Výlet","Šípky"].map((title,i)=>({id:String(i),title,starts_at:"2027-03-16T11:00:00Z"}));
 events[1].title="Š".repeat(120);
 events[1].location="A".repeat(100);
 events[1].description="https://example.test/"+("x".repeat(160));
 let participants=[];
 window.writes=[];
 window.createCount=0;
 const client={
  auth:{
   getSession:async()=>({data:{session:{user}}}),
   getUser:async()=>({data:{user}}),
   onAuthStateChange(fn){window.switchUser=id=>fn("SIGNED_IN",{user:{id}});}
  },
  from(table){
   let operation,eventId;
   return {
    select(){return this;},
    insert(row){
     if(table==="events")return new Promise(resolve=>{
      window.createCount++;
      window.finishCreate=ok=>{
       window.finishCreate=null;
       if(ok)events.push({...row,id:"new"});
       resolve({error:ok?null:{message:"Skús znova."}});
      };
     });
     operation="insert";eventId=row.event_id;return this;
    },
    delete(){operation="delete";return this;},
    eq(key,value){if(key==="event_id")eventId=value;return this;},
    order(){return this;},
    async maybeSingle(){return {data:{event_changes:false}};},
    then(resolve){
     if(!operation)return resolve({data:table==="events"?events:table==="event_participants"?participants:[]});
     window.writes.push([operation,eventId]);
     window.confirmParticipation=()=>{
      window.confirmParticipation=null;
      const data=[{event_id:eventId}];
      participants=operation==="insert"?data:[];
      resolve({data});
     };
    }
   };
  }
 };
 window.supabase={createClient:()=>client};
}

async function check(browser,width){
 const context=await browser.newContext({viewport:{width,height:844},serviceWorkers:"block"});
 const errors=[];
 context.setDefaultTimeout(7500);
 context.on("page",page=>page.on("pageerror",error=>errors.push(error.message)));
 await context.route("**/*",route=>{
  const url=new URL(route.request().url());
  if(url.origin==="https://zazimo.test"&&url.pathname==="/beta/"){
   return route.fulfill({path:path.join(__dirname,"..","beta","index.html")});
  }
  if(url.hostname==="cdn.jsdelivr.net"&&url.pathname.includes("supabase-js")){
   return route.fulfill({contentType:"application/javascript",body:"("+installFixture.toString()+")()"});
  }
  errors.push(url.hostname);
  return route.abort();
 });
 async function open(id){
  const page=await context.newPage();
  await page.goto("https://zazimo.test/beta/?"+id);
  await page.locator("#events .favorite").first().waitFor();
  return page;
 }
 // Exercise both real documents at the same origin. Hold the lock so both
 // save attempts must queue before either tab can update the shared list.
 async function checkMainAndBeta(beta){
  const main=await context.newPage();
  await main.route("**/*",route=>{
   const url=new URL(route.request().url());
   if(url.origin==="https://zazimo.test"&&["/","/activity-share.js","/activity-photo-preview.js","/homepage-shortcuts.js","/data/interest-catalog.json"].includes(url.pathname)){
    return route.fulfill({path:path.join(__dirname,"..",url.pathname==="/"?"index.html":url.pathname)});
   }
   if(url.pathname.startsWith("/rest/v1/"))return route.fulfill({json:[]});
   return route.abort();
  });
  await main.goto("https://zazimo.test/");
  await main.selectOption("#languageSelect","sk");
  await main.evaluate(async()=>{
   window.loadMember=async id=>{
    await setSession({user:{id,email:id+"@example.invalid"},access_token:"fixture"});
    remoteActivities=["Výlet","Šípky"].map((name,i)=>({id:String(i),name,place:"Nitra",date:"2099-01-02T18:00",description:"Test"}));
    render();
   };
   await window.loadMember("alice");
  });
  const key="zazimo.favorites.v2:user:alice";
  const trip=main.locator("#activities article").filter({hasText:"Výlet"}).locator("button[aria-pressed]");
  const filter=main.locator("#favoritesOnly");
  await beta.evaluate(name=>new Promise(ready=>{
   navigator.locks.request(name,()=>new Promise(release=>{window.releaseFavorites=release;ready();}));
  }),key);
  await Promise.all([trip.click(),beta.locator("#events .favorite").nth(1).click()]);
  // Check the resolved count explicitly. A Promise returned from a polling
  // predicate can itself be truthy before the lock snapshot is available.
  const queued=await beta.evaluate(async name=>{
   const snapshot=await navigator.locks.query();
   return snapshot.pending.filter(lock=>lock.name===name).length;
  },key);
  assert.equal(queued,2,"Both main and beta must be waiting on the same account lock");
  assert.deepEqual(await main.evaluate(name=>JSON.parse(localStorage.getItem(name)||"[]"),key),[]);
  await beta.evaluate(()=>window.releaseFavorites());
  await main.waitForFunction(()=>document.querySelectorAll('#activities .favorite[aria-pressed="true"]').length===2);
  await beta.waitForFunction(()=>document.querySelectorAll('#events .favorite[aria-pressed="true"]').length===2);
  assert.deepEqual(await main.evaluate(name=>JSON.parse(localStorage.getItem(name)).sort(),key),["event:0","event:1"]);
  await filter.check();
  await main.evaluate(()=>window.loadMember("bob"));
  assert.equal(await filter.isChecked(),false);
  assert.equal(await trip.getAttribute("aria-pressed"),"false");
  await main.evaluate(()=>window.loadMember("alice"));
  assert.equal(await trip.getAttribute("aria-pressed"),"true");
  await filter.check();
  // Simulate transient read denial without damaging the underlying list.
  await main.evaluate(name=>{
   const get=Storage.prototype.getItem;
   window.restoreRead=()=>{Storage.prototype.getItem=get;};
   Storage.prototype.getItem=function(k){
    if(k===name)throw Error("Unavailable");
    return get.call(this,k);
   };
   render();
  },key);
  assert.ok(await filter.isDisabled());
  assert.equal(await filter.isChecked(),false);
  assert.ok(await trip.isDisabled());
  assert.match(await main.textContent("#favoriteStatus"),/nepodarilo načítať/);
  await main.evaluate(()=>window.restoreRead());
  await main.click("#favoriteRetry");
  assert.ok(await filter.isEnabled());
  assert.equal(await trip.getAttribute("aria-pressed"),"true");
  assert.equal(await main.textContent("#favoriteStatus"),"");
  await main.close();
 }
 async function checkLongCard(page){
  const card=page.locator("#events .card:visible").filter({hasText:"Š".repeat(120)});
  await card.waitFor();
  assert.ok((await card.textContent()).includes("https://example.test/"+"x".repeat(160)));
  assert.ok(await card.evaluate(node=>node.scrollWidth<=node.clientWidth &&
   [...node.querySelectorAll("h3,p")].every(el=>el.scrollWidth<=el.clientWidth)),
   "Long event text exceeds card content at "+width+"px");
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),
   "Page overflows at "+width+"px");
 }
 async function checkParticipation(page){
  const cards=page.locator("#events .card"),trip=cards.filter({hasText:"Výlet"});
  const button=trip.locator("button:not(.favorite)"),expected=[];
  for(const [operation,next,status] of [
   ["insert","Odhlásiť sa z aktivity","Tvoja účasť je potvrdená."],
   ["delete","Pridať sa","Na túto aktivitu nie si prihlásený."]
  ]){
   await button.click();
   await page.waitForFunction(()=>!!window.confirmParticipation);
   const previous=await button.elementHandle();
   await page.locator("#reload").click();
   await previous.waitForElementState("hidden");
   assert.ok(await button.isDisabled(),"Reload must keep the pending "+operation+" disabled");
   assert.ok(await cards.nth(1).getByRole("button",{name:"Pridať sa",exact:true}).isEnabled());
   await button.dispatchEvent("click");
   expected.push([operation,"0"]);
   assert.deepEqual(await page.evaluate(()=>window.writes),expected);
   await page.evaluate(()=>window.confirmParticipation());
   await trip.getByRole("button",{name:next,exact:true}).waitFor();
   assert.ok(await button.isEnabled());
   assert.equal(await trip.getByRole("status").textContent(),status);
  }
 }
 async function checkCreate(page){
  const create=page.locator("#create");
  const draft={title:"Turistika",date:"2099-06-07T09:30",location:"Nitra",description:"Na Zobor"};
  const fields=Object.entries(draft);
  for(const [id,value] of fields)await page.locator("#"+id).fill(value);
  async function checkEditor(locked,cleared=false){
   assert.equal(await create.isDisabled(),locked);
   const state=await page.evaluate(ids=>ids.map(id=>{
    const field=document.getElementById(id);
    return [field.readOnly,field.value];
   }),Object.keys(draft));
   assert.deepEqual(state,fields.map(([,value])=>[locked,cleared?"":value]));
  }
  for(const success of [false,true]){
   await create.click();
   await page.waitForFunction(()=>!!window.finishCreate);
   await checkEditor(true);
   await create.dispatchEvent("click");
   assert.equal(await page.evaluate(()=>window.createCount),success?2:1);
   await page.evaluate(ok=>window.finishCreate(ok),success);
   await page.locator("#create:enabled").waitFor();
   await checkEditor(false,success);
  }
  await page.locator("#events").getByRole("heading",{name:draft.title,exact:true}).waitFor();
 }
 try{
  const a=await open("alice"),b=await open("alice"),c=await open("bob");
  const first=page=>page.getByRole("button",{name:"Obľúbená aktivita – Výlet",exact:true});
  await checkLongCard(c);
  await checkParticipation(c);
  await c.locator("#events .favorite").nth(1).click();
  await c.getByLabel("Len obľúbené").check();
  assert.equal(await c.locator("#events .card:visible").count(),1);
  await checkLongCard(c);
  await c.getByLabel("Len obľúbené").uncheck();
  await b.getByLabel("Len obľúbené").check();
  await first(a).click();
  await first(b).waitFor();
  assert.equal(await first(b).getAttribute("aria-pressed"),"true");
  assert.equal(await first(c).getAttribute("aria-pressed"),"false");
  assert.equal(await b.locator("#events .card:visible").count(),1);
  assert.equal(await b.evaluate(()=>localStorage.getItem("zazimo.favorites.v2:user:alice")),'["event:0"]');
  await a.reload();
  await a.locator('#events .favorite[aria-pressed="true"]').waitFor();
  await first(b).click();
  await a.locator('#events .favorite[aria-pressed="true"]').waitFor({state:"detached"});
  assert.ok(await b.getByLabel("Len obľúbené").evaluate(node=>node===document.activeElement));
  assert.equal(await b.locator("#events .card:visible").count(),0);
  await checkMainAndBeta(a);
  await checkCreate(c);
  await c.evaluate(()=>window.switchUser("alice"));
  assert.equal(await c.locator("#events .card").count(),0);
  assert.equal(await c.locator("#app").isVisible(),false);
  assert.ok(await a.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);
  console.log("Main/beta queued favorites, account isolation, cross-tab filter, participation and activity creation passed at "+width+"px");
 }finally{await context.close();}
}
(async()=>{
 const browser=await chromium.launch();
 try{for(const width of [360,390,1280])await check(browser,width);}
 finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
