const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createStore } = require('../server/store.cjs')
const { migrate } = require('../scripts/migrate-imei.cjs')
const { createApp } = require('../server/index.cjs')
const { createDemoMailer } = require('../server/otp.cjs')

const admin = { id: 'admin', role: 'admin', status: 'active', fullName: 'Admin', username: 'admin', email: 'admin@test.invalid', phone: 'fixture', password: 'fixture-password' }
const customer = { ...admin, id: 'customer', role: 'customer', username: 'customer', email: 'customer@test.invalid' }
const fixture = () => migrate({ users: [admin, customer], products: [], orders: [], reviews: [], coupons: [], categories: [] }).db

async function start(t, options = {}) {
  let clock = Date.parse('2026-12-16T00:00:00Z'), codes = 0
  const mailer = createDemoMailer({ log: false })
  const store = createStore(fixture())
  const server = createApp(store, {
    mailer,
    otp: { register: false, login: 'all' },
    otpConfig: {
      now: () => clock,
      generateCode: () => String(111111 + codes++ * 111111).slice(0, 6)
    },
    ...options
  }).listen(0, '127.0.0.1')
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject) })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}`
  const post = async (path, body, headers = {}) => {
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body)
    })
    return { status: response.status, body: await response.json(), headers: response.headers }
  }
  const lastCode = to => mailer.find({ to, purpose: 'login' }).at(-1)?.code
  return { post, lastCode, mailer, store, base, tick: ms => { clock += ms } }
}

test('successful non-admin OTP login issues a 30-day HttpOnly cookie and it skips later OTP', async t => {
  const { post, lastCode, mailer, store } = await start(t)
  const login = { account: customer.email, password: customer.password }
  const first = await post('/auth/login', login)
  assert.equal(first.body.otpRequired, true)

  const verified = await post('/auth/login/verify', {
    challengeId: first.body.challengeId,
    otp: lastCode(customer.email)
  })
  assert.equal(verified.status, 200)
  const setCookie = verified.headers.get('set-cookie')
  assert.match(setCookie, /HttpOnly/)
  assert.match(setCookie, /Max-Age=2592000/)
  assert.match(setCookie, /SameSite=Lax/)
  assert.doesNotMatch(setCookie, /; Secure(?:;|$)/)
  const cookie = setCookie.split(';', 1)[0]
  assert.ok(!JSON.stringify(store.state).includes(cookie.split('=')[1]), 'raw remember token is not persisted in database')

  const remembered = await post('/auth/login', login, { Cookie: cookie })
  assert.equal(remembered.status, 200)
  assert.ok(remembered.body.token)
  assert.equal(remembered.body.otpRequired, undefined)
  assert.equal(mailer.find({ to: customer.email, purpose: 'login' }).length, 1)

  const withoutCookie = await post('/auth/login', login)
  assert.equal(withoutCookie.body.otpRequired, true, 'deleting the cookie requires OTP again')
})

test('remember-device cookie expires after 30 days', async t => {
  const { post, lastCode, tick } = await start(t)
  const login = { account: customer.email, password: customer.password }
  const challenge = await post('/auth/login', login)
  const verified = await post('/auth/login/verify', {
    challengeId: challenge.body.challengeId,
    otp: lastCode(customer.email)
  })
  const cookie = verified.headers.get('set-cookie').split(';', 1)[0]

  tick(30 * 24 * 60 * 60 * 1000 + 1)
  const expired = await post('/auth/login', login, { Cookie: cookie })
  assert.equal(expired.body.otpRequired, true)
})

test('Admin always requires OTP in customer mode and never receives or uses a remembered cookie', async t => {
  const { post, lastCode, store } = await start(t, { otp: { register: false, login: 'customer' } })
  const adminLogin = { account: admin.email, password: admin.password }
  const adminChallenge = await post('/auth/login', adminLogin)
  assert.equal(adminChallenge.body.otpRequired, true)
  const adminVerified = await post('/auth/login/verify', {
    challengeId: adminChallenge.body.challengeId,
    otp: lastCode(admin.email)
  })
  assert.equal(adminVerified.status, 200)
  assert.equal(adminVerified.headers.get('set-cookie'), null)

  const customerLogin = { account: customer.email, password: customer.password }
  const customerChallenge = await post('/auth/login', customerLogin)
  const customerVerified = await post('/auth/login/verify', {
    challengeId: customerChallenge.body.challengeId,
    otp: lastCode(customer.email)
  })
  const cookie = customerVerified.headers.get('set-cookie').split(';', 1)[0]

  store.state.users.find(user => user.id === customer.id).role = 'admin'
  const promotedLogin = await post('/auth/login', customerLogin, { Cookie: cookie })
  assert.equal(promotedLogin.body.otpRequired, true, 'backend role check blocks a valid prior customer cookie')
  const promotedVerified = await post('/auth/login/verify', {
    challengeId: promotedLogin.body.challengeId,
    otp: lastCode(customer.email)
  })
  assert.equal(promotedVerified.headers.get('set-cookie'), null)
})

test('password reset invalidates remembered-device tokens for that account', async t => {
  const { post, lastCode, mailer } = await start(t)
  const login = { account: customer.email, password: customer.password }
  const challenge = await post('/auth/login', login)
  const verified = await post('/auth/login/verify', {
    challengeId: challenge.body.challengeId,
    otp: lastCode(customer.email)
  })
  const cookie = verified.headers.get('set-cookie').split(';', 1)[0]

  const reset = await post('/auth/password-reset/start', { email: customer.email })
  const resetCode = mailer.find({ to: customer.email, purpose: 'password-reset' }).at(-1)?.code
  const verifiedReset = await post('/auth/password-reset/verify', {
    challengeId: reset.body.challengeId,
    otp: resetCode
  })
  const completed = await post('/auth/password-reset/complete', {
    resetToken: verifiedReset.body.resetToken,
    newPassword: 'new-fixture-password',
    confirmPassword: 'new-fixture-password'
  })
  assert.equal(completed.status, 200)

  const loginAfterReset = await post('/auth/login', {
    account: customer.email,
    password: 'new-fixture-password'
  }, { Cookie: cookie })
  assert.equal(loginAfterReset.body.otpRequired, true)
})

test('production policy still requires Admin OTP when OTP_LOGIN is off', async t => {
  const { post, lastCode } = await start(t, {
    enforceAdminOtp: true,
    otp: { register: false, login: 'off' }
  })
  const challenge = await post('/auth/login', { account: admin.email, password: admin.password })
  assert.equal(challenge.body.otpRequired, true)
  const verified = await post('/auth/login/verify', {
    challengeId: challenge.body.challengeId,
    otp: lastCode(admin.email)
  })
  assert.equal(verified.status, 200)
  assert.equal(verified.headers.get('set-cookie'), null)
})

test('credentialed CORS is restricted to configured origins and local development origins', async t => {
  const { base } = await start(t, { corsOrigins: ['https://frontend.example.test'] })
  const allowed = await fetch(`${base}/auth/login`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://frontend.example.test', 'Access-Control-Request-Method': 'POST' }
  })
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://frontend.example.test')
  assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true')

  const denied = await fetch(`${base}/auth/login`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://other.example.test', 'Access-Control-Request-Method': 'POST' }
  })
  assert.equal(denied.headers.get('access-control-allow-origin'), null)
  assert.equal(denied.headers.get('access-control-allow-credentials'), null)

  const local = await start(t, { corsOrigins: ['*'] })
  const localOrigin = 'http://127.0.0.1:5173'
  const localAllowed = await fetch(`${local.base}/auth/login`, {
    method: 'OPTIONS',
    headers: { Origin: localOrigin, 'Access-Control-Request-Method': 'POST' }
  })
  assert.equal(localAllowed.headers.get('access-control-allow-origin'), localOrigin)
  assert.equal(localAllowed.headers.get('access-control-allow-credentials'), 'true')

  const publicOrigin = await fetch(`${local.base}/auth/login`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://other.example.test', 'Access-Control-Request-Method': 'POST' }
  })
  assert.equal(publicOrigin.headers.get('access-control-allow-origin'), '*')
  assert.equal(publicOrigin.headers.get('access-control-allow-credentials'), null)
})

test('production HTTPS origins receive Secure SameSite=None remember-device cookies', async t => {
  const { post, lastCode } = await start(t, { corsOrigins: ['https://frontend.example.test'] })
  const login = await post('/auth/login', { account: customer.email, password: customer.password })
  const verified = await post('/auth/login/verify', {
    challengeId: login.body.challengeId,
    otp: lastCode(customer.email)
  })
  const cookie = verified.headers.get('set-cookie')
  assert.match(cookie, /HttpOnly/)
  assert.match(cookie, /; Secure/)
  assert.match(cookie, /SameSite=None/)
})
