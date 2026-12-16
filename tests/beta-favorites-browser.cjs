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
    insert(row){operation="insert";eventId=row.event_id;return this;},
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
  await c.evaluate(()=>window.switchUser("alice"));
  assert.equal(await c.locator("#events .card").count(),0);
  assert.equal(await c.locator("#app").isVisible(),false);
  assert.ok(await a.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);
  console.log("Beta favorites, account isolation, cross-tab filter and participation refresh passed at "+width+"px");
 }finally{await context.close();}
}
(async()=>{
 const browser=await chromium.launch();
 try{for(const width of [360,390,1280])await check(browser,width);}
 finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
