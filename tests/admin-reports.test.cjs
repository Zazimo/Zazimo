const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

test('report filters ignore late results and retry the same query', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8')
  const start = html.indexOf('const pendingRestrictions=new Set();')
  const end = html.indexOf(';document.getElementById("memberWarnings")', start)
  assert.ok(start >= 0 && end > start)
  const requests = []
  const elements = []
  class Element {
    constructor(tag) {
      this.tag = tag
      this.children = []
      this.style = {}
      elements.push(this)
    }
    append(...items) { this.children.push(...items) }
    replaceChildren() { this.children = [] }
    setAttribute() {}
    after() {}
    remove() {}
    addEventListener(event, callback) { this[event+'Handler'] = callback }
    showModal() { this.open = true }
    close() { this.open = false; this.closeHandler?.() }
  }
  const admin = {}
  const document = {
    body: new Element('body'),
    createElement: tag => new Element(tag),
    getElementById: () => admin
  }
  async function api(url, options) {
    if (url.endsWith('is_platform_admin')) return true
    if (url.endsWith('admin_report_content')) return [{body:'test', author_id:'member'}]
    if (url.endsWith("issue_suspension")) return new Promise(resolve => requests.push({url, resolve}))
    assert.ok(url.startsWith('/rest/v1/event_chat_reports?'))
    return new Promise((resolve, reject) => requests.push({url, options, resolve, reject}))
  }
  const navigator = {}
  vm.runInNewContext(html.slice(start, end), {
    document, api, navigator, confirm: () => true, setTimeout: () => {}, URLSearchParams, session: {user: {id: 'test'}}
  })
  const settle = () => new Promise(resolve => setImmediate(resolve))
  await admin.onclick()
  await settle()
  const filter = elements.find(e => e.tag === 'select')
  const list = elements.find(e => e.tag === 'div')
  const retry = elements.find(e => e.textContent === 'Erneut versuchen')
  async function respond(i) {
    requests[i].resolve([{id: i, review_status: 'pending', message_id: 'sample-' + i}])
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
  assert.match(list.children[0].children[0].textContent, /sample-2/)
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
  assert.match(list.children[0].children[0].textContent, /sample-4/)
  const review = list.children[0].children.find(el => el.textContent === 'Geprüft')
  const saving = review.onclick()
  await review.onclick()
  assert.equal(requests.length, 6)
  assert.match(requests[5].url, /id=eq\.4&review_status=eq\.pending&select=id/)
  assert.equal(requests[5].options.headers.Prefer, 'return=representation')
  requests[5].resolve([])
  await settle()
  assert.ok(elements.some(el => el.textContent?.includes('sample-4 wurde bereits geändert')))
  await respond(6)
  await saving
  assert.match(list.children[0].children[0].textContent, /sample-6/)
  const card = list.children[0]
  const save = card.children.find(el => el.textContent === 'Geprüft').onclick()
  await select('pending')
  await respond(8)
  await list.children[0].children.find(el => el.textContent === 'Gemeldete Nachricht anzeigen').onclick()
  elements.find(el => el.textContent === 'Kommunikation beschränken').onclick()
  const dialog = elements.filter(el => el.tag === 'dialog').at(-1)
  const draft = dialog.children.find(el => el.tag === 'textarea')
  draft.value = 'Entwurf'
  requests[7].resolve([{id:6}])
  await settle()
  assert.equal(dialog.open, true)
  assert.equal(draft.value, 'Entwurf')
  assert.equal(requests.length, 9)
  dialog.close()
  await settle()
  assert.equal(requests.length, 10)
  await respond(9)
  await save
  assert.match(list.children[0].children[0].textContent, /sample-9/)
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
  requests[10].resolve()
  await pending
  assert.equal(restrict.textContent, 'Beschränkung gespeichert')
  restrict.onclick()
  assert.notEqual(elements.filter(el => el.tag === 'dialog').at(-1), form)
  const second = elements.filter(el => el.tag === 'dialog').at(-1)
  second.children.find(el => el.tag === 'textarea').value = 'Test'
  const submit = second.children.find(el => el.textContent === 'Beschränkung bestätigen')
  let busy = true
  navigator.locks = { request(key, options, callback) {
    assert.equal(key, 'zazimo:restriction:["test","member"]')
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
  requests[11].resolve()
  await retrySubmit
  assert.equal(second.open, false)
})
