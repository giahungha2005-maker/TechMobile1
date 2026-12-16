const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createStore } = require('../server/store.cjs')
const { migrate } = require('../scripts/migrate-imei.cjs')
const { createApp } = require('../server/index.cjs')
const { createDemoMailer } = require('../server/otp.cjs')
const { isHashed } = require('../server/passwords.cjs')

const admin = { id: 'admin', role: 'admin', status: 'active', fullName: 'Admin', username: 'admin', email: 'admin@test.invalid', phone: 'fixture', password: 'fixture-password' }
const customer = { ...admin, id: 'customer', role: 'customer', username: 'customer', email: 'customer@test.invalid' }
const blocked = { ...customer, id: 'blocked', username: 'blocked', email: 'blocked@test.invalid', status: 'blocked' }
const fixture = () => migrate({ users: [admin, customer, blocked], products: [], orders: [], reviews: [], coupons: [], categories: [] }).db

async function start(t, options = {}) {
  let clock = Date.parse('2026-12-16T00:00:00Z'), codes = 0
  const mailer = createDemoMailer({ log: false })
  const store = createStore(fixture())
  const server = createApp(store, { mailer, otp: { register: true, login: 'all' }, otpConfig: { now: () => clock, generateCode: () => String(111111 + codes++ * 111111).slice(0, 6), resendCooldownMs: 30000 }, ...options }).listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}`
  const post = async (path, body, headers = {}) => { const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() } }
  const lastCode = (to, purpose) => mailer.find({ to, purpose }).at(-1)?.code
  return { store, mailer, post, lastCode, base, tick: ms => { clock += ms } }
}
const form = { fullName: 'Khách OTP', username: 'otp_user', email: 'otp@test.invalid', phone: '0900000000', address: 'HN', password: 'secret123' }

test('đăng ký cần OTP email; tài khoản chỉ được tạo sau khi xác thực, mật khẩu được băm', async t => {
  const { store, post, lastCode, mailer } = await start(t)
  assert.equal((await post('/auth/register', form)).status, 410, 'endpoint cũ không được bỏ qua OTP')
  const started = await post('/auth/register/start', form)
  assert.equal(started.status, 200); assert.equal(started.body.otpRequired, true)
  assert.match(started.body.maskedTo, /^o\*\*\*p@test\.invalid$/)
  assert.ok(!store.state.users.some(u => u.username === 'otp_user'), 'chưa xác thực thì chưa tạo tài khoản')
  const wrong = await post('/auth/register/verify', { challengeId: started.body.challengeId, otp: '000000' })
  assert.equal(wrong.status, 400); assert.match(wrong.body.message, /Còn 4 lần/)
  const ok = await post('/auth/register/verify', { challengeId: started.body.challengeId, otp: lastCode(form.email, 'register') })
  assert.equal(ok.status, 201); assert.equal(ok.body.password, undefined)
  const again = await post('/auth/register/verify', { challengeId: started.body.challengeId, otp: lastCode(form.email, 'register') })
  assert.deepEqual(again.body, ok.body, 'bấm xác nhận hai lần không tạo trùng')
  const saved = store.state.users.filter(u => u.username === 'otp_user')
  assert.equal(saved.length, 1); assert.ok(isHashed(saved[0].password)); assert.ok(saved[0].emailVerifiedAt)
  assert.ok(!JSON.stringify(store.state).includes(lastCode(form.email, 'register')), 'OTP không được ghi vào dữ liệu')
  const dup = await post('/auth/register/start', { ...form, username: 'other_name' })
  assert.equal(dup.status, 409); assert.equal(mailer.find({ purpose: 'register' }).length, 1, 'email trùng thì không gửi mã')
})

test('OTP hết hạn, khóa sau 5 lần sai, gửi lại mã vô hiệu mã cũ và có thời gian chờ', async t => {
  const { post, lastCode, tick } = await start(t)
  const { body: c } = await post('/auth/register/start', form)
  const first = lastCode(form.email, 'register')
  assert.equal((await post('/auth/otp/resend', { challengeId: c.challengeId, purpose: 'register' })).status, 429, 'chưa hết thời gian chờ')
  tick(31000)
  assert.equal((await post('/auth/otp/resend', { challengeId: c.challengeId, purpose: 'register' })).status, 200)
  assert.equal((await post('/auth/register/verify', { challengeId: c.challengeId, otp: first })).status, 400, 'mã cũ hết hiệu lực')
  for (let i = 0; i < 3; i++) await post('/auth/register/verify', { challengeId: c.challengeId, otp: '000000' })
  const locked = await post('/auth/register/verify', { challengeId: c.challengeId, otp: '000000' })
  assert.equal(locked.status, 429)
  assert.equal((await post('/auth/register/verify', { challengeId: c.challengeId, otp: lastCode(form.email, 'register') })).status, 429, 'đã khóa thì mã đúng cũng bị từ chối')
  tick(31000)
  await post('/auth/otp/resend', { challengeId: c.challengeId, purpose: 'register' })
  tick(5 * 60 * 1000 + 1)
  assert.equal((await post('/auth/register/verify', { challengeId: c.challengeId, otp: lastCode(form.email, 'register') })).status, 410)
})

test('đăng nhập: sai mật khẩu không gửi OTP; đúng thì chỉ cấp token sau OTP; tài khoản khóa bị chặn', async t => {
  const { post, lastCode, mailer, base } = await start(t)
  assert.equal((await post('/auth/login', { account: 'customer', password: 'wrong' })).status, 401)
  assert.equal(mailer.outbox.length, 0)
  assert.equal((await post('/auth/login', { account: 'blocked', password: 'fixture-password' })).status, 401)
  const step = await post('/auth/login', { account: 'CUSTOMER@test.invalid', password: 'fixture-password' })
  assert.equal(step.body.otpRequired, true); assert.equal(step.body.token, undefined)
  const done = await post('/auth/login/verify', { challengeId: step.body.challengeId, otp: lastCode(customer.email, 'login') })
  assert.equal(done.status, 200); assert.ok(done.body.token); assert.equal(done.body.user.password, undefined)
  const me = await fetch(base + '/users', { headers: { Authorization: `Bearer ${done.body.token}` } })
  assert.equal(me.status, 200)
  assert.equal((await post('/auth/login/verify', { challengeId: step.body.challengeId, otp: '123456' })).status, 409, 'mã đã dùng không dùng lại được với mã khác')
})

test('mặc định createApp(store) giữ hành vi cũ; chế độ customer yêu cầu OTP cho khách và luôn cho admin', async t => {
  const { post, lastCode } = await start(t, { otp: { register: false, login: 'customer' } })
  const adminStep = await post('/auth/login', { account: 'admin', password: 'fixture-password' })
  assert.equal(adminStep.body.otpRequired, true)
  assert.ok((await post('/auth/login/verify', {
    challengeId: adminStep.body.challengeId,
    otp: lastCode(admin.email, 'login')
  })).body.token)
  assert.equal((await post('/auth/login', { account: 'customer', password: 'fixture-password' })).body.otpRequired, true)
  const created = await post('/auth/register/start', form)
  assert.equal(created.status, 201); assert.equal(created.body.otpRequired, false)
  assert.equal((await post('/auth/register', { ...form, username: 'legacy_ok', email: 'legacy@test.invalid' })).status, 201)
})

test('đổi email/mật khẩu cần mật khẩu hiện tại; admin không đọc được mật khẩu; sửa user không nhập mật khẩu thì giữ nguyên', async t => {
  const { post, base, store } = await start(t, { otp: { register: false, login: 'off' } })
  const token = (await post('/auth/login', { account: 'customer', password: 'fixture-password' })).body.token
  const put = (body, auth = token) => fetch(base + '/auth/profile', { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${auth}` }, body: JSON.stringify(body) })
  assert.equal((await put({ password: 'newpass123' })).status, 403)
  assert.equal((await put({ password: 'newpass123', currentPassword: 'fixture-password' })).status, 200)
  assert.ok(isHashed(store.state.users.find(u => u.id === 'customer').password))
  assert.equal((await post('/auth/login', { account: 'customer', password: 'newpass123' })).status, 200)
  const adminToken = (await post('/auth/login', { account: 'admin', password: 'fixture-password' })).body.token
  const users = await (await fetch(base + '/users', { headers: { Authorization: `Bearer ${adminToken}` } })).json()
  assert.ok(users.every(u => u.password === undefined))
  const r = await fetch(base + '/users/customer', { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}`, 'Idempotency-Key': 'edit-user-0001' }, body: JSON.stringify({ ...users.find(u => u.id === 'customer'), fullName: 'Đổi tên', password: '' }) })
  assert.equal(r.status, 200)
  assert.equal((await post('/auth/login', { account: 'customer', password: 'newpass123' })).status, 200, 'mật khẩu giữ nguyên')
})
