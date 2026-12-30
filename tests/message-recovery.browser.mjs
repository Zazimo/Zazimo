// Real app, isolated synthetic transport, no live backend or real accounts.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {chromium} from "playwright";
function installMocks(){
 const state=window.messageRecoveryTest={
  owner:"11111111-1111-4111-8111-111111111111",peer:"22222222-2222-4222-8222-222222222222",
  other:"33333333-3333-4333-8333-333333333333",overview:[],badge:[],calls:[]
 };
 state.account=(id,token)=>({user:{id,email:"mock@example.invalid"},access_token:token,refresh_token:token+"-refresh",expires_at:4102444800});
 window.fetch=async (url,options={})=>{
  const parsed=new URL(url,location.href),select=parsed.searchParams.get("select");
  if(parsed.pathname.endsWith("/direct_messages")&&(!options.method||options.method==="GET")){
   const kind=select==="id,sender_id,recipient_id,created_at,read_at"?"overview":select==="id"&&parsed.searchParams.get("read_at")==="is.null"?"badge":null;
   if(kind){
    state.calls.push({kind,cache:options.cache,redirect:options.redirect});
    if(state.hold===kind){
     state.hold=null;
     // Deliberately ignore AbortSignal to test late transport responses.
     const rows=await new Promise(resolve=>{state.release=resolve;});
     return Response.json(rows);
    }
    const rows=kind==="overview"?state.overview:parsed.searchParams.get("recipient_id")==="eq."+state.other?[{id:"other-unread"}]:state.badge;
    return Response.json(rows,{headers:{"Content-Range":"*/"+rows.length}});
   }
  }
  return Response.json([],{headers:{"Content-Range":"*/0"}});
 };
}
async function exercise(){
 const s=window.messageRecoveryTest,check=(ok,message)=>{if(!ok)throw Error(message);};
 const row=(id,viewer=s.owner)=>({id,sender_id:s.peer,recipient_id:viewer,created_at:"2026-12-30T12:00:00Z",read_at:null});
 const count=()=>document.getElementById("messagesOpen").dataset.unread;
 await setSession(s.account(s.owner,"first"));
 const panel=document.getElementById("messagesPanel");
 panel.classList.remove("hidden");
 s.overview=[row("first")];await loadConversationOverview();
 check(messageCache.length===1&&messageCache[0].id==="first","Valid overview did not publish");
 s.overview=[row("foreign",s.other)];await loadConversationOverview();
 check(messageCache[0].id==="first"&&document.getElementById("messageSummary").textContent===chatText(0),"Foreign overview replaced known snapshot");
 s.hold="overview";const old=loadConversationOverview(),releaseOld=s.release;
 check(typeof releaseOld==="function","Overview was not held");
 s.overview=[row("fresh")];await loadConversationOverview();releaseOld([row("late")]);await old;
 check(messageCache[0].id==="fresh","Late overview replaced newer snapshot");
 s.hold="overview";const closing=loadConversationOverview(),releaseClosed=s.release;
 document.getElementById("messagesOpen").click();
 await closing;releaseClosed([row("closed")]);
 check(panel.classList.contains("hidden")&&messageCache[0].id==="fresh","Closed overview changed cache");
 s.badge=[{id:"one"},{id:"two"}];await refreshUnreadBadge();check(count()==="2","Valid unread count missing");
 s.badge=[{id:"dup"},{id:"dup"}];await refreshUnreadBadge();check(count()==="2","Malformed unread count replaced valid count");
 s.hold="badge";const previous=refreshUnreadBadge(),releasePrevious=s.release;
 check(typeof releasePrevious==="function","Unread request was not held");
 await setSession(s.account(s.other,"second"));await refreshUnreadBadge();
 releasePrevious([{id:"late1"},{id:"late2"},{id:"late3"}]);await previous;
 check(count()==="1"&&messageCache.length===0,"Previous-account response survived switch");
 check(s.calls.some(x=>x.kind==="overview"&&x.cache==="no-store"&&x.redirect==="error"),"Overview transport flags missing");
 check(s.calls.some(x=>x.kind==="badge"&&x.cache==="no-store"&&x.redirect==="error"),"Badge transport flags missing");
}
const html=readFileSync(new URL("../index.html",import.meta.url),"utf8"),browser=await chromium.launch();
try{
 for(const width of [390,1280]){
  const page=await browser.newPage({viewport:{width,height:844},serviceWorkers:"block"}),errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  const url="https://zazimo.invalid/";
  await page.route("**/*",route=>route.request().url()===url?route.fulfill({contentType:"text/html",body:html}):route.abort());
  await page.addInitScript(installMocks);
  await page.goto(url);
  await page.locator("#languageSelect").selectOption("en");
  await page.evaluate(exercise);
  assert.deepEqual(errors,[]);
  await page.close();
  console.log("PASS: conversation overview and unread badge recovery",width);
 }
}finally{await browser.close();}
