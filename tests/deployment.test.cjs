const { test } = require('node:test')
const assert = require('node:assert/strict')
const { migrate } = require('../scripts/migrate-imei.cjs')
const { prepareDemoDatabase } = require('../scripts/prepare-demo-db.cjs')
const { verifyPassword, isHashed } = require('../server/passwords.cjs')
const { createOtpService, createDemoMailer, createGmailApiMailer } = require('../server/otp.cjs')
const { createStore } = require('../server/store.cjs')
const { createApp } = require('../server/index.cjs')

const sourceFixture = () => {
  const { db } = migrate({
    users: [{ id: 'legacy-user', username: 'private-user', email: 'private@example.test', password: 'legacy-password', role: 'customer' }],
    categories: [{ id: '1000000000001', name: 'Phones', description: 'Public category' }],
    products: [{
      id: '1000000000002',
      name: 'Demo phone',
      categoryId: '1000000000001',
      price: 100,
      quantity: 2,
      status: 'active',
      variants: [{ id: '1000000000003', color: 'Black', storage: '128 GB', price: 100, status: 'active' }]
    }],
    orders: [],
    reviews: [],
    coupons: [{ id: '1000000000004', code: 'DEMO', discount: 10, discountType: 'percent', status: 'active' }]
  })
  db.devices[0].purchaseCost = 75
  db.devices[0].costHistory = [{ actorId: 'private-user', purchaseCost: 75 }]
  db.suppliers = [{ id: 'private-supplier', name: 'Private supplier' }]
  db.purchaseReceipts = [{ id: 'private-receipt', supplierId: 'private-supplier' }]
  return db
}

test('demo seed preserves db input and excludes private/historical data while adding hashed admin', () => {
  const source = sourceFixture()
  const original = JSON.stringify(source)
  const seed = prepareDemoDatabase(source, {
    adminUsername: 'admin',
    adminEmail: 'admin@example.test',
    adminPassword: 'a-private-passphrase'
  })

  assert.equal(JSON.stringify(source), original)
  assert.equal(seed.users.length, 1)
  assert.equal(seed.users[0].username, 'admin')
  assert.ok(isHashed(seed.users[0].password))
  assert.ok(verifyPassword(seed.users[0].password, 'a-private-passphrase').ok)
  assert.deepEqual(seed.orders, [])
  assert.deepEqual(seed.reviews, [])
  assert.deepEqual(seed.warranties, [])
  assert.deepEqual(seed.warrantyClaims, [])
  assert.deepEqual(seed.suppliers, [])
  assert.deepEqual(seed.purchaseReceipts, [])
  assert.equal(seed.devices.length, 2)
  assert.ok(seed.devices.every(device => device.status === 'available' && device.simulated && device.origin === 'demo_generated'))
  assert.ok(seed.devices.every(device => !Object.hasOwn(device, 'purchaseCost') && !Object.hasOwn(device, 'costHistory')))
  assert.ok(seed.devices.every(device => /^99\d{13}$/.test(device.imei)))
  assert.ok(!JSON.stringify(seed).includes('private-user'))
})

test('email mailer failure does not activate or consume an OTP challenge', async () => {
  const otp = createOtpService({
    mailer: { send: async () => { throw Object.assign(new Error('email unavailable'), { status: 502 }) } },
    generateCode: () => '123456'
  })
  await assert.rejects(otp.issue({ purpose: 'register', to: 'user@example.test' }), /email unavailable/)
  assert.equal(otp.size(), 0)
})

test('Gmail API mailer refreshes OAuth token and sends an encoded email without exposing credentials', async () => {
  const originalFetch = global.fetch
  const requests = []
  global.fetch = async (url, options) => {
    requests.push({ url, options })
    if (url === 'https://oauth2.googleapis.com/token') {
      return { ok: true, json: async () => ({ access_token: 'short-lived-access-token' }) }
    }
    return { ok: true, json: async () => ({ id: 'gmail-message-id' }) }
  }
  try {
    const mailer = createGmailApiMailer({
      clientId: 'oauth-client-id',
      clientSecret: 'oauth-client-secret',
      refreshToken: 'oauth-refresh-token',
      accountEmail: 'sender@gmail.com'
    })
    await mailer.send({ to: 'user@example.test', channel: 'email', subject: 'Mã OTP', text: 'Code 123456', code: '123456' })
    assert.equal(requests.length, 2)
    assert.equal(requests[0].url, 'https://oauth2.googleapis.com/token')
    assert.equal(new URLSearchParams(requests[0].options.body).get('refresh_token'), 'oauth-refresh-token')
    assert.equal(requests[1].url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send')
    assert.equal(requests[1].options.headers.Authorization, 'Bearer short-lived-access-token')
    assert.ok(!requests[1].options.body.includes('oauth-client-secret'))
    const decoded = Buffer.from(JSON.parse(requests[1].options.body).raw, 'base64url').toString('utf8')
    assert.match(decoded, /To: user@example\.test/)
    assert.match(decoded, /From: TechMobile <sender@gmail\.com>/)
    assert.match(decoded, /Subject: =\?UTF-8\?B\?/)
    const body = decoded.split('\r\n\r\n').at(-1).replace(/\r\n/g, '')
    assert.equal(Buffer.from(body, 'base64').toString('utf8'), 'Code 123456')
  } finally {
    global.fetch = originalFetch
  }
})

test('Gmail API mailer uses the demo mailbox for sandbox phone OTPs', async () => {
  const phoneMailer = createDemoMailer({ log: false })
  const mailer = createGmailApiMailer({ phoneMailer })
  await mailer.send({ to: '0900000000', channel: 'phone', purpose: 'payment', code: '123456' })
  assert.equal(phoneMailer.find({ to: '0900000000', purpose: 'payment' }).length, 1)
})

test('API preflight, health check, and guarded category/coupon deletes work with CORS', async t => {
  const source = sourceFixture()
  const seed = prepareDemoDatabase(source, {
    adminUsername: 'admin',
    adminEmail: 'admin@example.test',
    adminPassword: 'a-private-passphrase'
  })
  const previousOrigin = process.env.CORS_ORIGIN
  process.env.CORS_ORIGIN = 'https://frontend.example.test'
  const server = createApp(createStore(seed), { otp: { register: false, login: 'off' } }).listen(0, '127.0.0.1')
  if (previousOrigin === undefined) delete process.env.CORS_ORIGIN
  else process.env.CORS_ORIGIN = previousOrigin
  await new Promise(resolve => server.once('listening', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}`
  const origin = 'https://frontend.example.test'

  const health = await fetch(`${base}/health`, { headers: { Origin: origin } })
  assert.equal(health.status, 200)
  assert.equal((await health.json()).status, 'ok')
  assert.equal(health.headers.get('access-control-allow-origin'), origin)
  const preflight = await fetch(`${base}/products`, {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'GET' }
  })
  assert.equal(preflight.status, 204)

  const login = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ account: 'admin', password: 'a-private-passphrase' })
  })
  const { token } = await login.json()
  assert.ok(token)
  const headers = { Origin: origin, Authorization: `Bearer ${token}`, 'Idempotency-Key': 'delete-coupon-0001' }
  const category = await fetch(`${base}/categories/1000000000001`, { method: 'DELETE', headers })
  assert.equal(category.status, 409, 'do not delete a category referenced by products')
  const coupon = await fetch(`${base}/coupons/1000000000004`, { method: 'DELETE', headers })
  assert.equal(coupon.status, 200)
  assert.deepEqual((await coupon.json()).deleted, true)
})
