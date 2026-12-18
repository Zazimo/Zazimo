// Run from any directory with Node 20+, Playwright and local Chromium.
// All accounts, tokens, responses and password ranges are synthetic.
'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { chromium } = require('playwright');

const email = 'tester@example.invalid';
const oldPassword = 'login-123';
const strong = 'Juniper 26 ridge! Saffron';
const legacy = 'zazimo.auth.session.v1';
const recovery = 'zazimo.recovery.v1';
const uid = '11111111-2222-4333-8444-555555555555';
const factor = { id: '22222222-2222-4333-8444-555555555555', factor_type: 'totp', status: 'verified', friendly_name: 'Test' };
const challenge = '33333333-2222-4333-8444-555555555555';
const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');
function token(aal) {
  return [encode({ alg: 'HS256', typ: 'JWT' }), encode({ aal, sub: uid, role: 'authenticated', exp: 4102444800 }), 'mock'].join('.');
}
const padded = Array.from({length:850}, (_,i) => i.toString(16).padStart(35,'0') + ':' + (i % 3)).join('\r\n');
const prefix = createHash('sha1').update(strong).digest('hex').slice(0, 5).toUpperCase();
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const file = path === '/' ? 'index.html' : path.slice(1);
  if (!/^(?:index\.html|[a-z0-9._-]+\.(?:js|css|svg|webmanifest))$/i.test(file)) return res.writeHead(404).end();
  try {
    const data = await readFile(join(__dirname, '..', file));
    const type = {html:'text/html', js:'text/javascript', css:'text/css', svg:'image/svg+xml', webmanifest:'application/manifest+json'};
    res.writeHead(200, { 'Content-Type': type[file.split('.').pop()] + '; charset=utf-8' }).end(data);
  } catch { res.writeHead(404).end(); }
});

async function run(browser, url, name, test) {
  const context = await browser.newContext({locale:name === 'totp' ? 'sk-SK' : 'de-DE', viewport:{width:name==='totp'?360:1280, height:800}, serviceWorkers:'block', reducedMotion:'reduce'});
  const calls = [], errors = [], ranges = [], dataTokens = [];
  const user = { id:uid, email, factors:name.startsWith('totp') ? [factor] : [] };
  const sessionData = (aal='aal1') => ({ user, access_token:token(aal), refresh_token:'mock-refresh-' + aal, expires_in:3600, token_type:'bearer' });
  const requests = path => calls.filter(c => c.path === path);
  const grant = type => calls.filter(c => c.grant === type);
  await context.routeWebSocket('**/*', socket => socket.close());
  await context.route('**/*', async route => {
    const req = route.request(), u = new URL(req.url()), headers = req.headers();
    if (u.origin === url) return route.continue();
    const cors = {'access-control-allow-origin':url, 'access-control-allow-methods':'GET,PUT,POST,DELETE,PATCH,OPTIONS',
      'access-control-allow-headers':headers['access-control-request-headers'] || 'authorization,apikey,content-type,add-padding', 'access-control-expose-headers':'Retry-After'};
    const json = (body,status=200,extra={}) => route.fulfill({ json:body, status, headers:{...cors,...extra} });
    if (req.method() === 'OPTIONS') return route.fulfill({status:204, headers:cors});
    if (u.origin === 'https://api.pwnedpasswords.com') {
      ranges.push([u.pathname + u.search, headers['add-padding'], headers.authorization, headers.referer]);
      if (name==='pwned-outage') return route.abort();
      const leaked = name==='pwned-match' ? '\r\n' + createHash('sha1').update(strong).digest('hex').slice(5) + ':23' : '';
      return route.fulfill({headers:cors, contentType:'text/plain', body:padded+leaked});
    }
    if (!u.hostname.endsWith('.supabase.co')) return route.abort();
    if (!u.pathname.startsWith('/auth/v1/')) {
      if (headers.authorization) dataTokens.push(headers.authorization);
      if (u.pathname === '/rest/v1/rpc/zazimo_mfa_ready') {
        calls.push({path:'ready',method:req.method(),auth:headers.authorization});
        return json(name !== 'enroll-blocked' && req.method() === 'POST');
      }
      return json(u.pathname.endsWith('/is_platform_admin') ? false : []);
    }
    const path = u.pathname.slice('/auth/v1/'.length), grantType = u.searchParams.get('grant_type');
    calls.push({path, grant:grantType, method:req.method(), auth:headers.authorization, body:req.postDataJSON()});
    if (grantType === 'password' && name === 'retry') return json({ message:'Too many requests' },429,{'retry-after':'95'});
    if (grantType==='password' && name==='delay') return json({},400);
    if (grantType==='refresh_token' && name==='refresh-expired') return json({},401);
    if (grantType==='refresh_token' && name==='refresh-limit') return json({},429,{'retry-after':'90'});
    if (path === 'token') return json(sessionData());
    if (path === 'factors' && req.method()==='POST') {
      user.factors = [{ ...factor, status:'unverified' }];
      return json({ id:factor.id, totp:{secret:'TESTSECRET', qr_code:'<svg xmlns="http://www.w3.org/2000/svg"/>'} });
    }
    if (path === 'factors/' + factor.id && req.method()==='DELETE') {
      user.factors = [];
      return json({ id:factor.id });
    }
    if (path === 'signup' || path === 'user') return json(user);
    if (path === 'recover' || path === 'logout') return json({});
    if (path === 'factors/' + factor.id + '/challenge') return json({id:challenge, expires_at:4102444800});
    if (path === 'factors/' + factor.id + '/verify') {
      if (name === 'totp-invalid') return json({ message:'Invalid code' },400);
      if (name === 'totp-no-upgrade') return json(sessionData('aal1'));
      user.factors = [factor];
      return json(sessionData('aal2'));
    }
    errors.push('Unexpected Auth endpoint ' + path);
    return json({},400);
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({legacy, seed}) => {
    if (seed && !window.name) {
      localStorage.setItem(legacy, JSON.stringify({access_token:'obsolete', refresh_token:'old-refresh'}));
      window.name = 'seeded';
    }
    window.sensitiveWrites = 0;
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function(k,v) {
      if (k === legacy || /mock-refresh-|access_token|refresh_token|eyJhbGciOi/.test(v)) window.sensitiveWrites++;
      return set.call(this,k,v);
    };
  }, {legacy,seed:name === 'session'});
  async function checkStorage() {
    assert.equal(await page.evaluate(k => localStorage.getItem(k),legacy), null);
    assert.equal(await page.evaluate(() => window.sensitiveWrites),0);
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify([localStorage,sessionStorage])), /mock-refresh-|access_token|refresh_token|eyJhbGciOi/);
  }
  async function guest() {
    assert.equal(await page.evaluate(() => session?.user?.id ?? null), null);
    assert.equal(await page.isVisible('#logout'), false);
    await checkStorage();
  }
  async function signedIn(aal) {
    await page.waitForSelector('#logout');
    assert.equal(await page.evaluate(() => session?.access_token),token(aal));
    await checkStorage();
  }
  const credentials = async () => {
    await page.click('#authOpen');
    await page.fill('#email', email);
    await page.fill('#password', oldPassword);
  };
  const verifyRange = () => assert.deepEqual(ranges, [['/range/' + prefix, 'true', undefined, undefined]]);
  try {
    await page.goto(url + '/index.html');
    assert.equal(grant('refresh_token').length,0,'Never refresh legacy localStorage credentials');
    await guest();
    await credentials();
    await test({ page, requests, grant, guest, signedIn, dataTokens, ranges, verifyRange, url });
    assert.deepEqual(errors,[]);
    console.log('PASS', name);
  } catch (e) {
    console.error('FAIL',name,errors);
    throw e;
  } finally { await context.close(); }
}

async function main() {
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  const scenario = (name, test) => run(browser,url,name,test);
  try {
    await scenario('session',async ({page,grant,guest,signedIn,ranges}) => {
      await page.click('#loginBtn');
      await signedIn('aal1');
      assert.equal(grant('password')[0].body.password, oldPassword);
      assert.equal(ranges.length,0);
      await page.reload();
      await guest();
      assert.equal(grant('refresh_token').length,0);
    });
    for (const name of ['refresh','refresh-expired','refresh-limit']) {
      await scenario(name,async ({page,grant,signedIn,guest}) => {
        await page.click('#loginBtn');
        await signedIn('aal1');
        await page.waitForSelector('#loginBtn:enabled',{state:'attached'});
        const outcome = await page.evaluate(async () => {
          session.expires_at = Math.floor(Date.now()/1000) + 60;
          const all = await Promise.allSettled([ensureFreshSession(),ensureFreshSession(),ensureFreshSession()]);
          return all.map(x=>x.status);
        });
        if (name==='refresh-limit') {
          assert.equal(await page.evaluate(() => ensureFreshSession().then(()=>true,()=>false)),false);
        }
        assert.equal(grant('refresh_token').length,1);
        assert.equal(grant('refresh_token')[0].body.refresh_token,'mock-refresh-aal1');
        assert.ok(outcome.every(x=>x===(name==='refresh'?'fulfilled':'rejected')));
        if (name==='refresh-expired') await guest();
        else await signedIn('aal1');
      });
    }
    await scenario('delay',async ({page,grant,guest}) => {
      for (let i=0;i<5;i++) {
        await page.fill('#password',oldPassword);
        await page.click('#loginBtn');
        await page.waitForSelector('#loginBtn:enabled');
      }
      assert.equal(grant('password').length,5);
      await page.reload();
      await page.click('#authOpen');
      await page.fill('#email',email);
      await page.fill('#password',oldPassword);
      await page.click('#loginBtn');
      await page.waitForSelector('#loginBtn:enabled');
      await guest();
      assert.equal(grant('password').length,5);
    });
    for (const name of ['pwned-outage','pwned-match']) {
      await scenario(name,async ({page,requests,verifyRange,guest}) => {
        await page.fill('#password',strong);
        await page.click('#registerBtn');
        await page.waitForSelector('#registerBtn:enabled');
        verifyRange();
        assert.equal(requests('signup').length,0);
        await guest();
      });
    }
    await scenario('registration',async ({page,requests,ranges,verifyRange}) => {
      await page.click('#registerBtn');
      assert.equal(requests('signup').length,0);
      assert.equal(ranges.length,0);
      await page.fill('#password', strong);
      const submitted = page.waitForResponse(r => r.url().endsWith('/auth/v1/signup') && r.request().method()==='POST');
      await page.click('#registerBtn');
      await submitted;
      verifyRange();
      assert.deepEqual(requests('signup').map(r => r.body.password),[strong]);
    });
    await scenario('retry',async ({page,grant,guest}) => {
      await page.clock.install();
      const response = page.waitForResponse(r => r.status()===429);
      await page.click('#loginBtn');
      await (await response).finished();
      await page.waitForFunction(() => {
        const status = document.getElementById('authStatus').textContent;
        return status.length > 0 && !/Bitte warten|Please wait/.test(status);
      });
      await page.clock.fastForward(65000);
      await page.fill('#password', oldPassword);
      await page.evaluate(() => document.getElementById('authForm').requestSubmit());
      await page.clock.fastForward(1000);
      await guest();
      assert.equal(grant('password').length,1,'Respect Retry-After beyond 60 seconds');
      await page.clock.fastForward(31000);
      const retried = page.waitForResponse(r => r.status()===429);
      await page.click('#loginBtn');
      await retried;
      assert.equal(grant('password').length,2,'Permit another attempt after Retry-After expires');
    });
    for (const withMfa of [false,true]) await scenario(withMfa ? 'totp-recovery' : 'recovery',
      async ({page,requests,grant,guest,verifyRange,url}) => {
      await page.clock.install();
      await page.click('#forgotPassword');
      await page.waitForFunction(k => !!localStorage.getItem(k),recovery);
      const {verifier} = await page.evaluate(k => JSON.parse(localStorage.getItem(k)),recovery);
      assert.equal(requests('recover')[0].body.code_challenge, createHash('sha256').update(verifier).digest('base64url'));
      assert.equal(requests('recover')[0].body.code_challenge_method,'s256');
      await page.clock.fastForward(58000);
      await page.evaluate(() => document.getElementById('forgotPassword').click());
      await page.clock.fastForward(1000);
      await guest();
      assert.equal(requests('recover').length,1);
      await page.goto(url + '/index.html?code=mock-code');
      if (withMfa) {
        await page.waitForSelector('#mfaDialog[open]');
        await guest();
        assert.equal(await page.isVisible('#newPassword'),false);
        await page.fill('#mfaCode','123456');
        await page.click('#mfaSubmit');
      }
      await page.waitForSelector('#newPassword');
      assert.equal(new URL(page.url()).search,'');
      assert.equal(await page.evaluate(k => localStorage.getItem(k),recovery),null);
      assert.deepEqual(grant('pkce')[0].body,{auth_code:'mock-code',code_verifier:verifier});
      const save = async password => {
        await page.fill('#newPassword',password);
        await page.fill('#repeatPassword',password);
        await page.click('#resetSave');
      };
      const updates = () => requests('user').filter(r => r.method==='PUT');
      await save(oldPassword);
      assert.equal(updates().length,0);
      await save(strong);
      await page.waitForSelector('#resetForm',{state:'hidden'});
      assert.deepEqual(updates().map(r => [r.body.password,r.auth]),[[strong,'Bearer ' + token(withMfa ? 'aal2' : 'aal1')]]);
      verifyRange();
      await guest();
    });
    for (const name of ['enroll-blocked','enroll-cancel','enroll-remove']) {
      await scenario(name,async ({page,requests,grant,signedIn}) => {
        await page.click('#loginBtn');
        await signedIn('aal1');
        const action = '#securityActions button:enabled';
        await page.click('#securityPanel summary');
        await page.click(action);
        await page.waitForSelector(name === 'enroll-blocked' ? action : '#mfaSetup');
        assert.equal(requests('ready')[0].auth,'Bearer ' + token('aal1'));
        if (name === 'enroll-blocked') {
          assert.equal(requests('factors').length,0);
          assert.equal(await page.isVisible('#mfaDialog'),false);
          return;
        }
        assert.equal(requests('factors')[0].body.factor_type,'totp');
        assert.equal(await page.textContent('#mfaSecret'),'TESTSECRET');
        const deletes = () => requests('factors/' + factor.id).filter(r => r.method==='DELETE');
        if (name === 'enroll-cancel') {
          await page.click('#mfaCancel');
          await page.waitForSelector(action);
          assert.equal(deletes().length,1,'Cancel must clean up unverified enrollment');
          assert.equal(await page.textContent('#mfaSecret'),'');
          return;
        }
        await page.fill('#mfaCode','123456');
        await page.click('#mfaSubmit');
        await page.waitForSelector(action);
        await signedIn('aal2');
        assert.equal(await page.textContent('#mfaSecret'),'');
        assert.equal(await page.getAttribute('#mfaQr','src'),null);
        await page.click(action);
        await page.fill('#mfaCode','654321');
        assert.equal(deletes().length,0,'Removing MFA requires a fresh proof');
        await page.click('#mfaSubmit');
        await page.waitForSelector(action);
        assert.equal(deletes().length,1);
        assert.equal(deletes()[0].auth,'Bearer ' + token('aal2'));
        assert.equal(grant('refresh_token')[0].body.refresh_token,'mock-refresh-aal2');
        await signedIn('aal1');
      });
    }
    await scenario('totp-cancel',async ({page,requests,guest,dataTokens}) => {
      await page.click('#loginBtn');
      await page.waitForSelector('#mfaDialog[open]');
      await page.click('#mfaCancel');
      await page.waitForSelector('#mfaDialog',{state:'hidden'});
      await guest();
      assert.equal(requests('factors/' + factor.id + '/verify').length,0);
      assert.ok(!dataTokens.includes('Bearer ' + token('aal1')));
    });
    for (const name of ['totp-invalid','totp-no-upgrade']) {
      await scenario(name,async ({page,guest,dataTokens}) => {
        await page.click('#loginBtn');
        await page.fill('#mfaCode','123456');
        const response = page.waitForResponse(r => r.url().endsWith('/verify') && r.request().method()==='POST');
        await page.click('#mfaSubmit');
        await response;
        await page.waitForSelector('#mfaDialog[open] #mfaSubmit:enabled');
        await guest();
        assert.ok(!dataTokens.includes('Bearer ' + token('aal1')));
      });
    }
    await scenario('totp',async ({page,requests,guest,signedIn,dataTokens}) => {
      await page.click('#loginBtn');
      await page.waitForSelector('#mfaDialog[open]');
      await guest();
      assert.ok(await page.locator('#mfaDialog').evaluate(d => d.scrollWidth <= d.clientWidth && d.offsetWidth <= innerWidth));
      await page.fill('#mfaCode','123456');
      await page.click('#mfaSubmit');
      await signedIn('aal2');
      assert.equal(await page.getAttribute('html','lang'),'sk');
      assert.match(await page.textContent('#securityPanel summary'),/Dvojfaktorové/);
      const path = 'factors/' + factor.id;
      assert.equal(requests(path+'/challenge')[0].auth,'Bearer ' + token('aal1'));
      const verify = requests(path+'/verify')[0];
      assert.equal(verify.auth,'Bearer ' + token('aal1'));
      assert.equal(verify.body.code,'123456');
      assert.equal(verify.body.challenge_id,challenge);
      assert.ok(!dataTokens.includes('Bearer ' + token('aal1')), 'First factor never reaches app data APIs');
    });
  } finally { await browser.close(); }
}

main().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => server.close());
