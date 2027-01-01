const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const source=readFileSync(require('node:path').join(__dirname,'..','index.html'),'utf8');
const start=source.indexOf('function newMemberGuideProgress('),end=source.indexOf('function retireNewMemberGuide(',start);
assert.ok(start>=0&&end>start);
const {newMemberGuideProgress:progress,newMemberGuideCopy:copy}=runInNewContext(source.slice(start,end)+'\n({newMemberGuideProgress,newMemberGuideCopy})',{currentLanguage:'de'});
test('guide counts only saved own profile basics and never requires city or photo',()=>{
 const row={id:'a',display_name:'Alias',city:'',interests:['Hiking'],hidden_fields:['display_name','interests']};
 const complete=progress(row,'a');assert.equal(complete.completed,2);assert.equal(complete.city,false);
 assert.equal(JSON.stringify(complete).includes('Alias'),false);assert.equal(JSON.stringify(complete).includes('Hiking'),false);
 assert.equal(progress({...row,id:'b'},'a'),null);
 assert.equal(progress({...row,interests:[null]},'a'),null);
 assert.equal(progress({...row,display_name:' ',interests:[' ']},'a').completed,0);
 assert.equal(progress({...row,city:'Munich',interests:[]},'a').completed,1);
});
test('all eight configured locales have readable guide labels, fallback English',()=>{
 for(const lang of ['de','sk','en','cs','pl','hu','fr','es']){
  const labels=copy(lang);assert.ok(Object.values(labels).every(value=>typeof value==='string'&&value.trim()));assert.match(labels.progress,/\{n\}/);
 }
 assert.equal(copy('unknown').title,copy('en').title);
});
test('guide updates only from the verified profile loader/confirmed save and retires on reset',()=>{
 assert.ok(source.includes('publishNewMemberGuide(row,owner,epoch)'));
 assert.ok(source.includes('publishNewMemberGuide(row,editor.owner,editor.epoch)'));
 assert.match(source,/function resetProfileEditor\(\)\{\s*if\(typeof retireNewMemberGuide/);
});
