const { test } = require('node:test')
const assert = require('node:assert/strict')
const { migrate } = require('../scripts/migrate-imei.cjs')
const { createStore } = require('../server/store.cjs')
const { createApp } = require('../server/index.cjs')
const { createDemoMailer } = require('../server/otp.cjs')
const { isHashed, verifyPassword } = require('../server/passwords.cjs')

const customer = {
  id: 'customer',
  role: 'customer',
  status: 'active',
  fullName: 'Test Customer',
  username: 'test_customer',
  email: 'customer@example.test',
  phone: '0900000000',
  password: 'current-password'
}

const fixture = () => migrate({
  users: [customer],
  products: [],
  orders: [],
  reviews: [],
  coupons: [],
  categories: []
}).db

async function start(t) {
  let clock = Date.parse('2026-12-16T00:00:00Z'), sequence = 0
  const mailer = createDemoMailer({ log: false })
  const store = createStore(fixture())
  const server = createApp(store, {
    mailer,
    otp: { register: false, login: 'off' },
    otpConfig: {
      now: () => clock,
      generateCode: () => String(111111 + sequence++ * 111111).slice(0, 6)
    }
  }).listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}`
  const request = async (path, body, headers = {}) => {
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body)
    })
    return { status: response.status, body: await response.json() }
  }
  return { request, mailer, store, tick: ms => { clock += ms }, base }
}

test('password reset requires verified one-time OTP and stores only a hashed new password', async t => {
  const { request, mailer, store, base } = await start(t)
  const login = await request('/auth/login', { account: customer.email, password: customer.password })
  assert.equal(login.status, 200)
  const oldToken = login.body.token

  const started = await request('/auth/password-reset/start', { email: customer.email })
  assert.equal(started.status, 202)
  assert.equal(started.body.resendAfter, 60)
  assert.equal(started.body.maskedTo, undefined)
  assert.match(started.body.message, /Nếu email thuộc tài khoản đã đăng ký/)
  assert.equal((await request('/auth/password-reset/complete', {
    resetToken: 'no-token',
    newPassword: 'new-password',
    confirmPassword: 'new-password'
  })).status, 400, 'password cannot change before OTP verification')
  assert.equal(mailer.find({ to: customer.email, purpose: 'password-reset' }).length, 1)

  const code = mailer.find({ to: customer.email, purpose: 'password-reset' }).at(-1).code
  const verified = await request('/auth/password-reset/verify', {
    challengeId: started.body.challengeId,
    otp: code
  })
  assert.equal(verified.status, 200)
  assert.ok(verified.body.resetToken)
  assert.equal((await request('/auth/password-reset/verify', {
    challengeId: started.body.challengeId,
    otp: code
  })).status, 409, 'OTP cannot be verified a second time')

  assert.equal((await request('/auth/password-reset/complete', {
    resetToken: verified.body.resetToken,
    newPassword: 'new-password',
    confirmPassword: 'does-not-match'
  })).status, 400)
  const completed = await request('/auth/password-reset/complete', {
    resetToken: verified.body.resetToken,
    newPassword: 'new-password',
    confirmPassword: 'new-password'
  })
  assert.equal(completed.status, 200)
  const savedPassword = store.state.users.find(user => user.id === customer.id).password
  assert.ok(isHashed(savedPassword))
  assert.equal(verifyPassword(savedPassword, 'new-password').ok, true)
  assert.equal(verifyPassword(savedPassword, customer.password).ok, false)
  assert.equal((await request('/auth/password-reset/complete', {
    resetToken: verified.body.resetToken,
    newPassword: 'another-password',
    confirmPassword: 'another-password'
  })).status, 400, 'reset grant is one-time')

  const profile = await fetch(base + '/auth/profile', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${oldToken}` },
    body: JSON.stringify({ fullName: 'Should not update' })
  })
  assert.equal(profile.status, 401, 'password reset revokes active sessions')
  assert.equal((await request('/auth/login', { account: customer.email, password: customer.password })).status, 401)
  assert.equal((await request('/auth/login', { account: customer.email, password: 'new-password' })).status, 200)
})

test('reset start hides account existence and resend obeys its 60-second cooldown', async t => {
  const { request, mailer, tick } = await start(t)
  const registered = await request('/auth/password-reset/start', { email: customer.email })
  const unknown = await request('/auth/password-reset/start', { email: 'unknown@example.test' })
  assert.equal(registered.status, unknown.status)
  assert.equal(registered.body.message, unknown.body.message)
  assert.deepEqual(Object.keys(registered.body).sort(), Object.keys(unknown.body).sort())
  assert.equal(registered.body.maskedTo, undefined)
  assert.equal(unknown.body.maskedTo, undefined)
  assert.equal(mailer.find({ purpose: 'password-reset' }).length, 1)

  const blocked = await request('/auth/otp/resend', {
    challengeId: registered.body.challengeId,
    purpose: 'password-reset'
  })
  assert.equal(blocked.status, 429)
  tick(60001)
  const resent = await request('/auth/otp/resend', {
    challengeId: registered.body.challengeId,
    purpose: 'password-reset'
  })
  assert.equal(resent.status, 200)
  assert.equal(resent.body.message, registered.body.message)
  assert.equal(resent.body.resendAfter, 60)
  assert.equal(resent.body.maskedTo, undefined)
  assert.equal(mailer.find({ purpose: 'password-reset' }).length, 2)

  for (let attempt = 0; attempt < 4; attempt++) {
    assert.equal((await request('/auth/password-reset/verify', {
      challengeId: registered.body.challengeId,
      otp: '000000'
    })).status, 400)
  }
  assert.equal((await request('/auth/password-reset/verify', {
    challengeId: registered.body.challengeId,
    otp: '000000'
  })).status, 429, 'five incorrect attempts lock the OTP')
})

test('reset OTP expires after five minutes', async t => {
  const { request, mailer, tick } = await start(t)
  const started = await request('/auth/password-reset/start', { email: customer.email })
  const code = mailer.find({ to: customer.email, purpose: 'password-reset' }).at(-1).code
  tick(5 * 60 * 1000 + 1)
  const expired = await request('/auth/password-reset/verify', {
    challengeId: started.body.challengeId,
    otp: code
  })
  assert.equal(expired.status, 410)
})
