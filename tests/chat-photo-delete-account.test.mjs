import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const source=[
 "const currentLanguage='sk';",
 html.slice(html.indexOf('function eventFileLabels('),html.indexOf('// Keep only one current, short-lived explicit capability')),
 html.slice(html.indexOf('function chatPhotoDownload('),html.indexOf('function chatPhotoBlob(')),
 html.slice(html.indexOf('function addPrivatePhoto('),html.indexOf('let messageSendPending=null'))
].join('\n');
for(const outcome of ['success','failure'])test('photo deletion after account switch: '+outcome,async()=>{
 const session={user:{id:'a'}},controls=[],cache=[{id:'42'}];
 let resolve,reject,refresh=0;
 const document={createElement:()=>({dataset:{},style:{},isConnected:true,removeAttribute(){},append(){},setAttribute(){}}),getElementById:id=>({value:'friend',classList:{contains:()=>false}})};
 const api=()=>new Promise((yes,no)=>{resolve=yes;reject=no});
 const setup=Function('document','session','api','confirm','messageCache','loadConversationOverview','loadMessages',source+';return [addPrivatePhoto,()=>messageCache]');
 const [add,read]=setup(document,session,api,()=>true,cache,()=>refresh++,()=>refresh++);
 add({append:(...args)=>controls.push(...args),remove(){}},{id:'42',sender_id:'a',recipient_id:'friend'},'a','friend');
 const remove=controls.find(control=>control.textContent==='Odstrániť pre oboch');
 assert.ok(remove,'Sender can still delete a photo for both people');
 const pending=remove.onclick();
 session.user.id='b';
 controls.forEach(c=>c.isConnected=false);
 if(outcome==='success')resolve([{id:'42'}]);else reject(Error('offline'));
 await pending;
 assert.equal(refresh,0);
 assert.equal(read(),cache);
 assert.equal(controls[1].src,undefined);
});
