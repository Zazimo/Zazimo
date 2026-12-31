const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

test('report filters ignore late results and retry the same query', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8')
  const start = html.indexOf('const pendingRestrictions=new Set(),pendingWarnings=new Set();')
  const end = html.indexOf(';document.getElementById("memberWarnings")', start)
  assert.ok(start >= 0 && end > start)
  const requests = []
  const id = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0')
  const author = id(1000)
  const elements = []
  class Element {
    constructor(tag) {
      this.tag = tag
      this.children = []
      this.style = {}
      elements.push(this)
    }
    append(...items) { this.children.push(...items);if(this.tag==='select'&&this.value===undefined&&items[0]?.tag==='option')this.value=items[0].value }
    replaceChildren() { this.children = [] }
    setAttribute() {}
    after() {}
    remove() {}
    addEventListener(event, callback) { const prior=this[event+'Handler'];this[event+'Handler']=()=>{prior?.();callback()} }
    showModal() { this.open = true }
    close() { this.open = false; this.closeHandler?.() }
  }
  const admin = {}
  const document = {
    body: new Element('body'),
    createElement: tag => new Element(tag),
    getElementById: () => admin,
    querySelectorAll: () => elements.filter(e=>e.tag==='dialog'&&e.open)
  }
  async function api(url, options) {
    if (url.endsWith('is_platform_admin')) return true
    if (url.endsWith('admin_report_content')) return [{body:'test', author_id:author,event_id:id(1001)}]
    if (url.endsWith("issue_suspension")||url.startsWith('/rest/v1/member_warnings?')) return new Promise((resolve,reject) => requests.push({url,options,resolve,reject}))
    assert.ok(url.startsWith('/rest/v1/event_chat_reports?'))
    return new Promise((resolve, reject) => requests.push({url, options, resolve, reject}))
  }
  const navigator = {}
  const helperStart=html.indexOf('async function readEventAttachmentMetadata(')
  const helperEnd=html.indexOf('// Storage list rows',helperStart)
  assert.ok(helperStart>=0&&helperEnd>helperStart)
  vm.runInNewContext(html.slice(helperStart,helperEnd)+'\n'+html.slice(start,end), {
    document, api, navigator, prompt:()=> 'Testwarnung', confirm: () => true, setTimeout:(fn,ms)=>setTimeout(fn,ms).unref(), clearTimeout,
    AbortController, performance, URLSearchParams, avatarAccountEpoch:0, logoutInProgress:false, session: {user: {id: 'test'}}
  })
  const settle = () => new Promise(resolve => setImmediate(resolve))
  await admin.onclick()
  await settle()
  const filter = elements.find(e => e.tag === 'select')
  const list = elements.find(e => e.tag === 'div')
  const retry = elements.find(e => e.textContent === 'Erneut versuchen')
  async function respond(i) {
    const query=new URLSearchParams(requests[i].url.split('?')[1])
    const review_status=query.get('review_status')?.slice(3)||'pending'
    requests[i].resolve([{id:id(i),review_status,message_id:id(100+i),reason:'spam',created_at:'2026-12-30T12:00:00Z'}])
    await settle()
  }
  async function select(value) {
    filter.value = value
    filter.onchange()
    await settle()
  }
  await respond(0)
  assert.equal(list.children.length, 1)
  await select('pending')
  assert.equal(list.children.length, 0)
  await select('reviewed')
  await respond(2)
  await respond(1)
  assert.match(list.children[0].children[0].textContent, new RegExp(id(102)))
  await select('dismissed')
  requests[3].reject(new Error('offline'))
  await settle()
  assert.equal(retry.hidden, false)
  retry.onclick()
  await settle()
  assert.match(requests[4].url, /review_status=eq\.dismissed/)
  assert.equal(requests[4].url, requests[3].url)
  await respond(4)
  assert.equal(retry.hidden, true)
  assert.match(list.children[0].children[0].textContent, new RegExp(id(104)))
  const review = list.children[0].children.find(el => el.textContent === 'Geprüft')
  const saving = review.onclick()
  await review.onclick()
  assert.equal(requests.length, 6)
  assert.match(requests[5].url, new RegExp('id=eq\\.'+id(4)+'&review_status=eq\\.dismissed&select=id'))
  assert.equal(requests[5].options.headers.Prefer, 'return=representation')
  requests[5].resolve([])
  await settle()
  assert.ok(elements.some(el => el.textContent?.includes(id(104)+' wurde bereits geändert')))
  await respond(6)
  await saving
  assert.match(list.children[0].children[0].textContent, new RegExp(id(106)))
  const card = list.children[0]
  const save = card.children.find(el => el.textContent === 'Geprüft').onclick()
  await select('pending')
  await respond(8)
  await list.children[0].children.find(el => el.textContent === 'Gemeldete Nachricht anzeigen').onclick()
  elements.find(el => el.textContent === 'Kommunikation beschränken').onclick()
  const dialog = elements.filter(el => el.tag === 'dialog').at(-1)
  const draft = dialog.children.find(el => el.tag === 'textarea')
  draft.value = 'Entwurf'
  requests[7].resolve([{id:id(6)}])
  await settle()
  assert.equal(dialog.open, true)
  assert.equal(draft.value, 'Entwurf')
  assert.equal(requests.length, 9)
  dialog.close()
  await settle()
  assert.equal(requests.length, 10)
  await respond(9)
  await save
  assert.match(list.children[0].children[0].textContent, new RegExp(id(109)))
  await list.children[0].children.find(el => el.textContent === 'Gemeldete Nachricht anzeigen').onclick()
  const restrict = elements.filter(el => el.tag === 'button' && el.textContent === 'Kommunikation beschränken').at(-1)
  restrict.onclick()
  const form = elements.filter(el => el.tag === 'dialog').at(-1)
  form.children.find(el => el.tag === 'textarea').value = 'Test'
  const pending = form.children.find(el => el.textContent === 'Beschränkung bestätigen').onclick()
  form.close()
  restrict.onclick()
  assert.equal(elements.filter(el => el.tag === 'dialog').at(-1), form)
  assert.equal(requests.length, 11)
  requests[10].resolve(id(2000))
  await pending
  assert.equal(restrict.textContent, 'Beschränkung gespeichert')
  restrict.onclick()
  assert.notEqual(elements.filter(el => el.tag === 'dialog').at(-1), form)
  const second = elements.filter(el => el.tag === 'dialog').at(-1)
  second.children.find(el => el.tag === 'textarea').value = 'Test'
  const submit = second.children.find(el => el.textContent === 'Beschränkung bestätigen')
  let busy = true
  navigator.locks = { request(key, options, callback) {
    assert.equal(key, JSON.stringify(['test',author]).replace(/^/,'zazimo:restriction:'))
    assert.equal(options.ifAvailable, true)
    return callback(busy ? null : {})
  }}
  await submit.onclick()
  assert.equal(requests.length, 11)
  assert.equal(submit.disabled, false)
  assert.ok(second.children.some(el => el.textContent?.includes('anderen Tab')))
  busy = false
  const retrySubmit = submit.onclick()
  assert.equal(requests.length, 12)
  requests[11].resolve(id(2001))
  await retrySubmit
  assert.equal(second.open, false)
  // Reject the whole page on duplicate IDs, then retry without a mutation.
  await select('reviewed')
  const bad={id:id(200),message_id:id(201),reason:'spam',review_status:'reviewed',created_at:'2026-12-30T12:00:00Z'}
  requests[12].resolve([bad,bad])
  await settle()
  assert.equal(retry.hidden,false)
  retry.onclick()
  await settle()
  assert.equal(requests[13].url,requests[12].url)
  await respond(13)
  assert.equal(retry.hidden,true)
  assert.equal(list.children.length,1)
  // A warning requires the exact admin/target/reason receipt. A lost
  // receipt must not make the same control send again.
  await list.children[0].children.find(el=>el.textContent==='Gemeldete Nachricht anzeigen').onclick()
  const warning=elements.filter(el=>el.textContent==='Verwarnung erteilen').at(-1)
  const warningIndex=requests.length
  const issuing=warning.onclick()
  await warning.onclick()
  assert.equal(requests.length,warningIndex+1)
  assert.deepEqual(JSON.parse(requests[warningIndex].options.body),{user_id:author,reason:'Testwarnung'})
  requests[warningIndex].reject(Error('lost receipt'))
  await issuing
  assert.match(warning.textContent,/Speicherstatus.*unklar/)
  assert.equal(warning.disabled,true)
  await warning.onclick()
  assert.equal(requests.length,warningIndex+1)
  // Malformed restriction receipt is also uncertain, not a successful save
  // or an automatic retry. Keep the form closed to further submissions.
  const restriction=elements.filter(el=>el.textContent==='Kommunikation beschränken').at(-1)
  restriction.onclick()
  const uncertain=elements.filter(el=>el.tag==='dialog').at(-1)
  uncertain.children.find(el=>el.tag==='textarea').value='Test'
  const uncertainSubmit=uncertain.children.find(el=>el.textContent==='Beschränkung bestätigen')
  const restrictionIndex=requests.length
  const restricting=uncertainSubmit.onclick()
  requests[restrictionIndex].resolve(null)
  await restricting
  assert.equal(uncertain.open,true)
  assert.equal(uncertainSubmit.disabled,true)
  assert.match(restriction.textContent,/Speicherstatus.*unklar/)
  await uncertainSubmit.onclick()
  assert.equal(requests.length,restrictionIndex+1)
  uncertain.close()
  // A retired dialog must not publish the outstanding private report page.
  const retiredIndex=requests.length
  await select('pending')
  const mainDialog=elements.find(e=>e.tag==='dialog'&&e.open)
  mainDialog.close()
  await respond(retiredIndex)
  assert.equal(list.children.length,0)
})
