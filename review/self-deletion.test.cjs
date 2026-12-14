const assert=require("node:assert/strict"),fs=require("node:fs");
const html=fs.readFileSync("index.html","utf8");
const start=html.indexOf("if(pending){",html.indexOf("deletionCheck.onclick"));
const code=html.slice(start,html.indexOf("button.onclick=async",start));
(async()=>{for(const mode of ["cancel","switch","reauth","files","ownership","review","offline","deleted"]){
 let calls=0,logout=0,erase;
 const setup=new Function("document","deletionResult","api","active","prompt","setSession","localStorage","location",
 'const pending="date",user="test",button={},deletionCheck={},sessionKey="key",session={user:{email:"demo@example.org"}};'+code);
 setup({createElement:()=>({isConnected:true})},{append:b=>erase=b},async()=>{calls++;if(mode==="offline")throw Error();return mode},()=>mode!=="switch",()=>mode==="cancel"?null:"DELETE",async()=>logout++,{removeItem(){}},{replace(){}});
 await erase.onclick();
 assert.equal(calls,["cancel","switch"].includes(mode)?0:1);
 assert.equal(logout,mode==="deleted"?1:0);
}})();