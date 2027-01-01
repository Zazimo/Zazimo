const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const source=readFileSync(require('node:path').join(__dirname,'..','index.html'),'utf8');
const start=source.indexOf('function authEmailReturnURL('),end=source.indexOf('const confirmationLanding=',start);
assert.ok(start>=0&&end>start);
const {authEmailReturnURL:landing,signupEmailReturn:clean,signupEmailRequestPath:signup}=runInNewContext(source.slice(start,end)+'\n({authEmailReturnURL,signupEmailReturn,signupEmailRequestPath})',{URL,URLSearchParams});
const origin='https://zazimo.test',invite='fixture-2';
test('signup and recovery use canonical same-origin return and preserve only intended invitation',()=>{
 const href=origin+'/Zazimo/index.html?event='+invite+'&redirect_to=https://else.invalid&code=secret#access_token=secret';
 assert.equal(landing('signup',href,origin),origin+'/Zazimo/?event='+invite+'&auth_return=signup');
 assert.equal(landing('recovery',href,origin),origin+'/Zazimo/?event='+invite+'&auth_return=recovery');
 assert.equal(new URL(signup(href,origin),origin).searchParams.get('redirect_to'),landing('signup',href,origin));
 assert.throws(()=>landing('signup','https://else.invalid/Zazimo/',origin));
 assert.throws(()=>landing('else',href,origin));
 assert.equal(landing('signup',origin+'/Zazimo/?event=%2F%2Felse.invalid',origin),origin+'/Zazimo/?auth_return=signup');
});
test('signup landing never adopts tokens and removes untrusted query/fragment; recovery is distinct',()=>{
 const result=clean(origin+'/Zazimo/?auth_return=signup&event='+invite+'&code=secret#access_token=secret&refresh_token=secret&type=signup');
 assert.equal(result.path,'/Zazimo/?event='+invite);assert.equal(result.failed,false);
 const expired=clean(origin+'/Zazimo/?auth_return=signup&event='+invite+'#error_code=otp_expired');
 assert.equal(expired.failed,true);assert.equal(expired.path,'/Zazimo/?event='+invite);
 assert.equal(clean(origin+'/Zazimo/?auth_return=recovery&code=pkce'),null);
 assert.equal(clean(origin+'/Zazimo/?event='+invite),null);
 assert.equal(clean(origin+'/Zazimo/#type=signup&access_token=secret').path,'/Zazimo/');
});
test('the actual signup and recovery requests use the helper',()=>{
 assert.ok(source.includes('mode==="register"?signupEmailRequestPath()'));
 assert.ok(source.includes('const redirect=authEmailReturnURL("recovery");'));
});
