const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createStore } = require('../server/store.cjs')
const { migrate } = require('../scripts/migrate-imei.cjs')
const { createApp } = require('../server/index.cjs')
const { createDemoMailer } = require('../server/otp.cjs')
const { sign } = require('../server/sandbox-bank.cjs')
const { sign: signSePay } = require('../server/sepay.cjs')
const { id } = require('../server/domain.cjs')

const admin = { id: 'admin', role: 'admin', status: 'active', fullName: 'Admin', username: 'admin', email: 'admin@test.invalid', phone: 'fixture', password: 'fixture-password' }
const customer = { ...admin, id: 'customer', role: 'customer', username: 'customer', email: 'customer@test.invalid' }
const accounts = [
  { username: 'rich', password: 'bank123', holderName: 'RICH', accountNo: 'TBS-1', phone: '0900000001', balance: 1000, status: 'active' },
  { username: 'poor', password: 'bank123', holderName: 'POOR', accountNo: 'TBS-2', phone: '0900000002', balance: 10, status: 'active' },
  { username: 'locked', password: 'bank123', holderName: 'LOCKED', accountNo: 'TBS-3', phone: '0900000003', balance: 1000, status: 'locked' }
]
const fixture = () => migrate({ users: [admin, customer], products: [{ id: 'p', name: 'Fixture', status: 'active', quantity: 4, price: 100, variants: [{ id: 'a', color: 'Blue', storage: '128GB', price: 100 }] }], orders: [], reviews: [], coupons: [], categories: [] }).db

async function start(t) {
  const mailer = createDemoMailer({ log: false })
  const store = createStore(fixture())
  const server = createApp(store, {
    mailer,
    bankAccounts: accounts,
    bankSecret: 'fixture-secret',
    sepay: {
      enabled: true,
      webhookSecret: 'fixture-sepay-secret',
      accountNumber: '123456789',
      bankCode: 'Vietcombank',
      accountName: 'TECHMOBILE',
      storeName: 'TechMobile',
      prefix: 'TM',
      template: 'compact'
    }
  }).listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}`
  const call = async (path, body, headers = {}) => { const r = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json() } }
  const login = async account => (await call('/auth/login', { account, password: 'fixture-password' })).body.token
  const token = await login('customer'), staffToken = await login('admin')
  const auth = tk => ({ Authorization: `Bearer ${tk}`, 'Idempotency-Key': id() })
  const order = async (paymentMethod = 'BANK_DEMO') => (await call('/commands/place', { items: [{ productId: 'p', variantId: 'a', quantity: 1 }], shipping: { receiverName: 'F', phone: 'f', address: 'f', paymentMethod } }, auth(token))).body
  const intent = async orderId => (await call('/payments/intents', { orderId }, auth(token))).body
  const bankLogin = async (intentId, username = 'rich', password = 'bank123') => call(`/sandbox-bank/intents/${intentId}/login`, { username, password })
  const code = phone => mailer.find({ to: phone, purpose: 'payment' }).at(-1)?.code
  return { store, call, auth, token, staffToken, order, intent, bankLogin, code }
}

test('thanh toán ngân hàng demo: đăng nhập → OTP → trừ tiền → đơn paid qua callback có chữ ký', async t => {
  const { store, call, order, intent, bankLogin, code } = await start(t)
  const o = await order()
  assert.equal(o.paymentMethod, 'BANK_DEMO'); assert.equal(o.paymentStatus, 'unpaid')
  const i = await intent(o.id)
  assert.equal(i.amount, 100); assert.equal(i.status, 'created')
  assert.equal((await intent(o.id)).id, i.id, 'mở hai tab dùng lại cùng giao dịch')
  const { body: s } = await bankLogin(i.id)
  const h = { 'X-Sandbox-Bank-Token': s.bankToken }
  assert.equal(s.intent.account.balance, 1000)
  const c = await call(`/sandbox-bank/intents/${i.id}/confirm`, {}, h)
  assert.equal(c.status, 200); assert.match(c.body.maskedTo, /^09\*\*\*\*001$/)
  assert.equal((await call(`/sandbox-bank/intents/${i.id}/verify`, { otp: '000000' }, h)).status, 400)
  const done = await call(`/sandbox-bank/intents/${i.id}/verify`, { otp: code('0900000001') }, h)
  assert.equal(done.body.status, 'succeeded'); assert.equal(done.body.account.balance, 900)
  const again = await call(`/sandbox-bank/intents/${i.id}/verify`, { otp: code('0900000001') }, h)
  assert.equal(again.body.account.balance, 900, 'bấm hai lần không trừ tiền hai lần')
  const saved = store.state.orders.find(x => x.id === o.id)
  assert.equal(saved.paymentStatus, 'paid'); assert.equal(saved.paidBy, 'sandbox_bank'); assert.equal(saved.paymentRef, done.body.transactionRef)
  assert.equal(saved.paymentHistory.length, 1); assert.match(saved.paymentHistory[0].action, /demo/)
  assert.equal((await intent(o.id)).message, 'Đơn hàng đã được thanh toán')
})

test('callback giả mạo hoặc sai số tiền bị từ chối; callback lặp lại chỉ ghi nhận một lần', async t => {
  const { store, call, order } = await start(t)
  const o = await order()
  const body = { intentId: 'x', orderId: o.id, amount: 100, transactionRef: 'TBS-FAKE-1', paidAt: new Date().toISOString() }
  assert.equal((await call('/payments/sandbox-callback', body, { 'X-Sandbox-Signature': sign('wrong-secret', body) })).status, 403)
  const cheap = { ...body, amount: 1, transactionRef: 'TBS-CHEAP' }
  assert.equal((await call('/payments/sandbox-callback', cheap, { 'X-Sandbox-Signature': sign('fixture-secret', cheap) })).body.reason, 'amount_mismatch')
  assert.equal(store.state.orders[0].paymentStatus, 'unpaid')
  const first = await call('/payments/sandbox-callback', body, { 'X-Sandbox-Signature': sign('fixture-secret', body) })
  const second = await call('/payments/sandbox-callback', body, { 'X-Sandbox-Signature': sign('fixture-secret', body) })
  assert.equal(first.body.status, 'accepted'); assert.deepEqual(second.body, first.body)
  assert.equal(store.state.orders[0].paymentHistory.length, 1)
})

test('lỗi ngân hàng: sai mật khẩu không đăng xuất khách, tài khoản khóa, thiếu số dư, sai OTP 3 lần làm hỏng giao dịch', async t => {
  const { call, order, intent, bankLogin, code } = await start(t)
  const o = await order(), i = await intent(o.id)
  const wrong = await bankLogin(i.id, 'rich', 'nope')
  assert.equal(wrong.status, 400, 'không dùng 401 để frontend không đăng xuất khách')
  assert.equal((await bankLogin(i.id, 'locked')).status, 423)
  const poor = (await bankLogin(i.id, 'poor')).body
  assert.equal((await call(`/sandbox-bank/intents/${i.id}/confirm`, {}, { 'X-Sandbox-Bank-Token': poor.bankToken })).status, 409)
  const rich = (await bankLogin(i.id)).body, h = { 'X-Sandbox-Bank-Token': rich.bankToken }
  assert.equal((await call(`/sandbox-bank/intents/${i.id}/confirm`, {}, { 'X-Sandbox-Bank-Token': poor.bankToken })).status, 403, 'phiên cũ bị thay thế')
  await call(`/sandbox-bank/intents/${i.id}/confirm`, {}, h)
  for (let n = 0; n < 3; n++) await call(`/sandbox-bank/intents/${i.id}/verify`, { otp: '000000' }, h)
  assert.equal((await call(`/sandbox-bank/intents/${i.id}`)).body.status, 'failed')
  assert.equal((await call(`/sandbox-bank/intents/${i.id}/verify`, { otp: code('0900000001') }, h)).status, 409)
  const retry = await intent(o.id)
  assert.notEqual(retry.id, i.id, 'thanh toán lại tạo giao dịch mới')
  for (let n = 0; n < 5; n++) await bankLogin(retry.id, 'rich', 'nope')
  assert.equal((await bankLogin(retry.id)).status, 423, 'sai 5 lần thì tạm khóa')
})

test('quy tắc đơn BANK_DEMO: chưa trả không được giao, staff không đổi tay, hủy đơn hủy giao dịch, khách không hủy đơn đã trả', async t => {
  const { store, call, auth, token, staffToken, order, intent, bankLogin, code } = await start(t)
  const o = await order()
  const rev = () => store.state.orders.find(x => x.id === o.id).revision
  assert.equal((await call('/commands/payment', { orderId: o.id, status: 'paid', expectedRevision: rev() }, auth(staffToken))).status, 409)
  assert.equal((await call('/commands/transition', { orderId: o.id, status: 'confirmed', expectedRevision: rev() }, auth(staffToken))).status, 200)
  const ship = await call('/commands/transition', { orderId: o.id, status: 'shipping', expectedRevision: rev() }, auth(staffToken))
  assert.equal(ship.status, 409); assert.match(ship.body.message, /chưa được thanh toán/)
  const i = await intent(o.id), s = (await bankLogin(i.id)).body, h = { 'X-Sandbox-Bank-Token': s.bankToken }
  await call(`/sandbox-bank/intents/${i.id}/confirm`, {}, h)
  await call(`/sandbox-bank/intents/${i.id}/verify`, { otp: code('0900000001') }, h)
  assert.equal((await call('/commands/cancel', { orderId: o.id, reason: 'đổi ý', expectedRevision: rev() }, auth(token))).status, 409, 'khách không hủy được đơn đã xác nhận/đã trả')
  assert.equal((await call('/commands/transition', { orderId: o.id, status: 'shipping', expectedRevision: rev() }, auth(staffToken))).status, 200)
  const second = await order(), j = await intent(second.id)
  const r = await call('/commands/cancel', { orderId: second.id, reason: 'đổi ý', expectedRevision: 0 }, auth(token))
  assert.equal(r.body.status, 'cancelled')
  assert.equal((await call(`/sandbox-bank/intents/${j.id}`)).body.status, 'cancelled')
  assert.equal((await intent(second.id)).message, 'Đơn hàng đã bị hủy')
  const paidPending = await order(), k = await intent(paidPending.id), sk = (await bankLogin(k.id)).body, hk = { 'X-Sandbox-Bank-Token': sk.bankToken }
  await call(`/sandbox-bank/intents/${k.id}/confirm`, {}, hk)
  await call(`/sandbox-bank/intents/${k.id}/verify`, { otp: code('0900000001') }, hk)
  const denied = await call('/commands/cancel', { orderId: paidPending.id, reason: 'đổi ý', expectedRevision: 1 }, auth(token))
  assert.equal(denied.status, 409); assert.match(denied.body.message, /đã thanh toán/)
  const staffCancel = await call('/commands/cancel', { orderId: paidPending.id, reason: 'hết hàng', expectedRevision: 1 }, auth(staffToken))
  assert.equal(staffCancel.body.refundStatus, 'pending')
})

test('đơn bị hủy giữa lúc khách đang nhập OTP: ngân hàng hoàn tiền, đơn giữ unpaid', async t => {
  const { store, call, order, intent, bankLogin, code } = await start(t)
  const o = await order(), i = await intent(o.id), s = (await bankLogin(i.id)).body, h = { 'X-Sandbox-Bank-Token': s.bankToken }
  await call(`/sandbox-bank/intents/${i.id}/confirm`, {}, h)
  // Mô phỏng đơn bị hủy ở nơi khác mà không qua hook hủy giao dịch.
  store.state.orders[0].status = 'cancelled'
  const r = await call(`/sandbox-bank/intents/${i.id}/verify`, { otp: code('0900000001') }, h)
  assert.equal(r.body.status, 'refunded'); assert.equal(r.body.account.balance, 1000)
  assert.equal(store.state.orders[0].paymentStatus, 'unpaid')
})

test('SePay/VietQR: QR đúng đơn/số tiền, webhook hợp lệ paid và replay không ghi trùng', async t => {
  const { store, call, auth, token, order } = await start(t)
  const o = await order('BANK_SEPAY')
  const created = await call('/payments/sepay/intents', { orderId: o.id }, auth(token))
  assert.equal(created.status, 201)
  assert.equal(created.body.orderId, o.id)
  assert.equal(created.body.amount, 100)
  assert.equal(created.body.code, `TM${o.id}`)
  assert.match(created.body.qrUrl, /acc=123456789/)
  assert.match(created.body.qrUrl, /amount=100/)
  assert.match(created.body.qrUrl, /des=TM/)

  const timestamp = String(Math.floor(Date.now() / 1000))
  const body = {
    id: 92704,
    gateway: 'Vietcombank',
    transactionDate: '2026-12-18 09:30:00',
    accountNumber: '123456789',
    subAccount: '',
    code: `TM${o.id}`,
    content: `TM${o.id} thanh toan`,
    transferType: 'in',
    transferAmount: 100,
    referenceCode: 'FT-SEPAY-92704'
  }
  const rawBody = JSON.stringify(body)
  const headers = {
    'x-sepay-signature': signSePay('fixture-sepay-secret', timestamp, rawBody),
    'x-sepay-timestamp': timestamp
  }
  const first = await call('/webhooks/sepay', body, headers)
  assert.equal(first.status, 200)
  assert.equal(first.body.status, 'accepted')
  assert.equal(store.state.orders.find(x => x.id === o.id).paymentStatus, 'paid')

  const replay = await call('/webhooks/sepay', body, headers)
  assert.equal(replay.body.status, 'duplicate')
  assert.equal(store.state.orders.find(x => x.id === o.id).paymentHistory.length, 1)
})

test('SePay: sai chữ ký, tài khoản, mã đơn và số tiền không được paid', async t => {
  const { store, call, auth, token, order } = await start(t)
  const o = await order('BANK_SEPAY')
  await call('/payments/sepay/intents', { orderId: o.id }, auth(token))
  const timestamp = String(Math.floor(Date.now() / 1000))
  const makeBody = overrides => ({
    id: 92705,
    accountNumber: '123456789',
    code: `TM${o.id}`,
    content: `TM${o.id}`,
    transferType: 'in',
    transferAmount: 100,
    referenceCode: 'FT-SEPAY-92705',
    ...overrides
  })
  const invalid = makeBody({ transferAmount: 99 })
  const invalidHeaders = {
    'x-sepay-signature': signSePay('wrong-secret', timestamp, JSON.stringify(invalid)),
    'x-sepay-timestamp': timestamp
  }
  assert.equal((await call('/webhooks/sepay', invalid, invalidHeaders)).status, 401)

  const wrongAccount = makeBody({ accountNumber: '999' })
  const wrongAccountHeaders = {
    'x-sepay-signature': signSePay('fixture-sepay-secret', timestamp, JSON.stringify(wrongAccount)),
    'x-sepay-timestamp': timestamp
  }
  assert.equal((await call('/webhooks/sepay', wrongAccount, wrongAccountHeaders)).body.reason, 'account_mismatch')

  const wrongCode = makeBody({ code: 'TM9999999999999', content: 'TM9999999999999' })
  const wrongCodeHeaders = {
    'x-sepay-signature': signSePay('fixture-sepay-secret', timestamp, JSON.stringify(wrongCode)),
    'x-sepay-timestamp': timestamp
  }
  assert.equal((await call('/webhooks/sepay', wrongCode, wrongCodeHeaders)).body.reason, 'code_mismatch')

  const wrongAmount = makeBody({ transferAmount: 99 })
  const wrongAmountHeaders = {
    'x-sepay-signature': signSePay('fixture-sepay-secret', timestamp, JSON.stringify(wrongAmount)),
    'x-sepay-timestamp': timestamp
  }
  assert.equal((await call('/webhooks/sepay', wrongAmount, wrongAmountHeaders)).body.reason, 'amount_mismatch')
  assert.equal(store.state.orders.find(x => x.id === o.id).paymentStatus, 'unpaid')
})
