const { test } = require('node:test')
const assert = require('node:assert/strict')
const { migrate } = require('../scripts/migrate-imei.cjs')
const { prepareDemoDatabase } = require('../scripts/prepare-demo-db.cjs')
const { verifyPassword, isHashed } = require('../server/passwords.cjs')
const { createOtpService, createResendMailer } = require('../server/otp.cjs')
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

test('Resend mailer failure does not activate or consume an OTP challenge', async () => {
  const otp = createOtpService({
    mailer: { send: async () => { throw Object.assign(new Error('email unavailable'), { status: 502 }) } },
    generateCode: () => '123456'
  })
  await assert.rejects(otp.issue({ purpose: 'register', to: 'user@example.test' }), /email unavailable/)
  assert.equal(otp.size(), 0)
})

test('Resend mailer submits email OTP without logging or exposing the API key', async () => {
  const originalFetch = global.fetch
  let request
  global.fetch = async (url, options) => {
    request = { url, options }
    return { ok: true, json: async () => ({ id: 'email-id' }) }
  }
  try {
    const mailer = createResendMailer({ apiKey: 'test-secret', from: 'verified@example.test' })
    await mailer.send({ to: 'user@example.test', channel: 'email', subject: 'OTP', text: 'Code 123456', code: '123456' })
    assert.equal(request.url, 'https://api.resend.com/emails')
    assert.equal(request.options.headers.Authorization, 'Bearer test-secret')
    assert.deepEqual(JSON.parse(request.options.body), { from: 'verified@example.test', to: ['user@example.test'], subject: 'OTP', text: 'Code 123456' })
  } finally {
    global.fetch = originalFetch
  }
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
