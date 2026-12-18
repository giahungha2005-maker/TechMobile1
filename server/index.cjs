const fs = require('node:fs')
const path = require('node:path')
const { randomBytes, createHash } = require('node:crypto')
const jsonServer = require('json-server')
const { createStore } = require('./store.cjs')
const domain = require('./domain.cjs')
const { resolveOrderId } = require('./order-ids.cjs')
const commerce = require('./commerce.cjs')
const { findEntity, findVariant, createIdAllocator, nextEntityId } = require('./entity-ids.cjs')
const reports = require('./reports.cjs')
const { createOtpService, createDemoMailer, createGmailApiMailer } = require('./otp.cjs')
const { hashPassword, verifyPassword, isHashed } = require('./passwords.cjs')
const { createSandboxBank, verifySignature, loadSeed } = require('./sandbox-bank.cjs')
const { buildQrUrl, createPaymentCode, extractOrderId: extractSePayOrderId, verifySignature: verifySePaySignature } = require('./sepay.cjs')
const { same, requireThat, staff, admin, id, command, projectProducts } = domain

const safeUser = user => Object.fromEntries(Object.entries(user).filter(([key]) => key !== 'password'))
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PASSWORD_RESET_MESSAGE = 'Nếu email thuộc tài khoản đã đăng ký, mã xác thực sẽ được gửi tới địa chỉ đó.'
const REMEMBER_DEVICE_COOKIE = 'techmobile_remember'
const REMEMBER_DEVICE_TTL_MS = 30 * 24 * 60 * 60 * 1000
const REMEMBER_DEVICE_TTL_SECONDS = REMEMBER_DEVICE_TTL_MS / 1000
const requirePassword = value => requireThat(typeof value === 'string' && value.length >= 6 && value.length <= 128 && !isHashed(value), 'Mật khẩu cần từ 6 đến 128 ký tự')
const hashResetToken = token => createHash('sha256').update(token).digest('hex')
const hashRememberDeviceToken = token => createHash('sha256').update(token).digest('hex')
// options.otp mặc định TẮT để các test/fixture cũ gọi createApp(store) giữ nguyên hành vi.
// server/index.cjs (npm run server) bật OTP theo biến môi trường, xem cuối file.
function createApp(store, options = {}) {
  const app = jsonServer.create(), sessions = new Map(), passwordResetGrants = new Map(), rememberedDevices = new Map()
  const staticDir = options.staticDir ? path.resolve(options.staticDir) : null
  const otpMode = { register: false, login: 'off', ...options.otp }
  const mailer = options.mailer || createDemoMailer({ log: options.logOtp ?? false })
  const otp = options.otpService || createOtpService({ mailer, ...options.otpConfig })
  const bankSecret = options.bankSecret || randomBytes(32).toString('hex')
  const configuredOrigins = options.corsOrigins ?? process.env.CORS_ORIGIN ?? '*'
  const allowedOrigins = (Array.isArray(configuredOrigins) ? configuredOrigins : String(configuredOrigins).split(',')).map(origin => origin.trim()).filter(Boolean)
  const secureCookies = options.secureCookies ?? (
    process.env.NODE_ENV === 'production' ||
    process.env.RENDER === 'true' ||
    allowedOrigins.some(origin => origin.startsWith('https://'))
  )
  app.use((req, res, next) => {
    const origin = req.headers.origin
    const localOrigin = typeof origin === 'string' && /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(origin)
    const originAllowed = origin && (allowedOrigins.includes(origin) || (allowedOrigins.includes('*') && localOrigin))
    if (originAllowed) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Vary', 'Origin')
      res.setHeader('Access-Control-Allow-Credentials', 'true')
    } else if (allowedOrigins.includes('*')) {
      res.setHeader('Access-Control-Allow-Origin', '*')
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,Idempotency-Key,X-Sandbox-Bank-Token,X-Sandbox-Signature')
    if (req.method === 'OPTIONS') return res.sendStatus(204)
    next()
  })
  app.use((req, res, next) => {
    const [requestPath, query] = req.url.split('?', 2)
    if (requestPath === '/api' || requestPath.startsWith('/api/')) {
      req.url = `${requestPath.slice(4) || '/'}${query === undefined ? '' : `?${query}`}`
    }
    next()
  })
  app.get('/health', (req, res) => res.json({ status: 'ok' }))
  const createSession = user => {
    const token = randomBytes(32).toString('hex')
    sessions.set(token, { userId: String(user.id), expires: Date.now() + 8 * 60 * 60 * 1000 })
    return { user: safeUser(user), token }
  }
  const now = () => typeof otp.config?.now === 'function' ? otp.config.now() : Date.now()
  const sweepRememberedDevices = userId => {
    for (const [digest, record] of rememberedDevices) {
      if (record.expiresAt <= now() || (userId && same(record.userId, userId))) rememberedDevices.delete(digest)
    }
  }
  const rememberedDeviceToken = req => {
    const matches = String(req.headers.cookie || '').split(';')
      .map(cookie => cookie.trim())
      .filter(cookie => cookie.startsWith(`${REMEMBER_DEVICE_COOKIE}=`))
    if (matches.length !== 1) return ''
    const token = matches[0].slice(REMEMBER_DEVICE_COOKIE.length + 1)
    return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : ''
  }
  const hasRememberedDevice = (req, user) => {
    if (user.role === 'admin') return false
    const token = rememberedDeviceToken(req)
    if (!token) return false
    const digest = hashRememberDeviceToken(token)
    const record = rememberedDevices.get(digest)
    if (!record) return false
    if (record.expiresAt <= now()) {
      rememberedDevices.delete(digest)
      return false
    }
    if (!same(record.userId, user.id)) return false
    if (record.role !== user.role) {
      rememberedDevices.delete(digest)
      return false
    }
    return true
  }
  const issueRememberedDeviceCookie = (res, user) => {
    if (user.role === 'admin') return
    const token = randomBytes(32).toString('base64url')
    rememberedDevices.set(hashRememberDeviceToken(token), {
      userId: String(user.id),
      role: user.role,
      expiresAt: now() + REMEMBER_DEVICE_TTL_MS
    })
    const sameSite = secureCookies ? 'None' : 'Lax'
    const secure = secureCookies ? '; Secure' : ''
    res.setHeader('Set-Cookie', `${REMEMBER_DEVICE_COOKIE}=${token}; HttpOnly; Path=/; Max-Age=${REMEMBER_DEVICE_TTL_SECONDS}; SameSite=${sameSite}${secure}`)
  }
  const needsLoginOtp = user =>
    otpMode.login === 'all' ||
    (user.role === 'admin' && (options.enforceAdminOtp || otpMode.login !== 'off')) ||
    (otpMode.login === 'customer' && user.role === 'customer')
  app.use('/webhooks/sepay', (req, res, next) => {
    const chunks = []
    req.on('data', chunk => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      req.rawBody = Buffer.concat(chunks).toString('utf8')
      try { req.body = req.rawBody ? JSON.parse(req.rawBody) : {} } catch { return res.status(400).json({ success: false }) }
      req._body = true
      next()
    })
    req.on('error', () => res.status(400).json({ success: false }))
  })
  app.use(jsonServer.defaults({ logger: false, ...(staticDir ? { static: staticDir } : {}) }))
  app.use(jsonServer.bodyParser)
  if (staticDir) app.use((req, res, next) => {
    const apiRequest = req.originalUrl === '/api' || req.originalUrl.startsWith('/api/')
    if (req.method === 'GET' && !apiRequest && String(req.headers.accept || '').includes('text/html')) {
      return res.sendFile(path.join(staticDir, 'index.html'))
    }
    next()
  })
  app.use((req, res, next) => {
    const token = req.headers.authorization?.replace(/^Bearer /, '')
    const session = sessions.get(token)
    const user = session && session.expires > Date.now() ? store.state.users.find(u => same(u.id, session.userId) && u.status !== 'blocked') : null
    req.actor = user || null
    const json = res.json.bind(res)
    res.json = value => json(req.actor?.role === 'admin' ? value : commerce.redact(value))
    next()
  })
  const handler = fn => (req, res, next) => Promise.resolve().then(() => fn(req, res)).catch(next)
  const authenticated = req => { requireThat(req.actor, 'Vui lòng đăng nhập lại', 401); return req.actor }
  const resetGrant = token => {
    const key = typeof token === 'string' ? hashResetToken(token) : ''
    const grant = passwordResetGrants.get(key)
    if (grant && grant.expiresAt <= Date.now()) passwordResetGrants.delete(key)
    return grant && grant.expiresAt > Date.now() ? { key, ...grant } : null
  }
  const sweepPasswordResetGrants = () => {
    const now = Date.now()
    for (const [key, grant] of passwordResetGrants) if (grant.expiresAt <= now || grant.used) passwordResetGrants.delete(key)
  }
  const transact = (req, action, payload, apply) => {
    const actor = authenticated(req)
    return store.transact(actor, req.headers['idempotency-key'] || id(), action, payload, db => {
      const current = db.users.find(user => same(user.id, actor.id))
      requireThat(current?.status !== 'blocked' && current?.role === actor.role, 'Quyền tài khoản đã thay đổi. Vui lòng đăng nhập lại.', 401)
      return apply(db)
    })
  }
  app.post('/auth/login', handler(async (req, res) => {
    const account = String(req.body.account || '').trim(), password = String(req.body.password || '')
    const user = account && store.state.users.find(u => u.username === account || String(u.email || '').toLowerCase() === account.toLowerCase())
    const check = user ? verifyPassword(user.password, password) : { ok: false }
    requireThat(check.ok && user.status !== 'blocked', 'Tài khoản/mật khẩu không đúng hoặc đã bị khóa', 401)
    // Mật khẩu demo cũ (chữ thường) được băm lại ngay; lỗi ghi không chặn đăng nhập.
    if (check.legacy && options.upgradeLegacyPasswords) await store.transact(user, id(), 'password-upgrade', { userId: String(user.id) }, db => {
      const current = db.users.find(u => same(u.id, user.id)); if (current && !isHashed(current.password)) current.password = hashPassword(password); return { upgraded: true }
    }).catch(() => {})
    sweepRememberedDevices()
    if (!needsLoginOtp(user)) return res.json(createSession(user))
    if (hasRememberedDevice(req, user)) return res.json(createSession(user))
    const challenge = await otp.issue({ purpose: 'login', to: user.email, key: String(user.id), data: { userId: String(user.id) } })
    res.json({ otpRequired: true, ...challenge })
  }))
  app.post('/auth/login/verify', handler((req, res) => {
    const challenge = otp.verify(req.body.challengeId, req.body.otp, 'login')
    if (challenge.consumed) return res.json(challenge.result)
    const user = store.state.users.find(u => same(u.id, challenge.data.userId))
    requireThat(user && user.status !== 'blocked', 'Tài khoản đã bị khóa hoặc không còn tồn tại', 403)
    const result = otp.consume(challenge, createSession(user))
    issueRememberedDeviceCookie(res, user)
    res.json(result)
  }))
  app.post('/auth/otp/resend', handler(async (req, res) => {
    requireThat(['register', 'login', 'password-reset'].includes(req.body.purpose), 'Yêu cầu gửi lại mã không hợp lệ')
    const challenge = await otp.resend(req.body.challengeId, req.body.purpose)
    if (req.body.purpose === 'password-reset') {
      const { challengeId, purpose, expiresIn, resendAfter, attemptsLeft } = challenge
      const safeChallenge = { challengeId, purpose, expiresIn, resendAfter, attemptsLeft }
      return res.json({ message: PASSWORD_RESET_MESSAGE, ...safeChallenge })
    }
    res.json(challenge)
  }))
  app.post('/auth/password-reset/start', handler(async (req, res) => {
    sweepPasswordResetGrants()
    const email = String(req.body.email || '').trim().toLowerCase()
    const validEmail = EMAIL.test(email)
    const user = validEmail ? store.state.users.find(entry => String(entry.email || '').trim().toLowerCase() === email) : null
    const recipient = validEmail ? email : `invalid-${randomBytes(8).toString('hex')}@invalid.local`
    const challengeOptions = {
      purpose: 'password-reset',
      to: recipient,
      key: recipient,
      data: user ? { userId: String(user.id) } : {},
      ttlMs: 5 * 60 * 1000,
      maxAttempts: 5,
      resendCooldownMs: 60 * 1000,
      sendEmail: Boolean(user)
    }
    let challenge
    try {
      challenge = await otp.issue(challengeOptions)
    } catch {
      console.error('[password-reset] Email delivery failed')
      challenge = await otp.issue({ ...challengeOptions, data: {}, sendEmail: false })
    }
    const { challengeId, purpose, expiresIn, resendAfter, attemptsLeft } = challenge
    res.status(202).json({
      message: PASSWORD_RESET_MESSAGE,
      challengeId,
      purpose,
      expiresIn,
      resendAfter,
      attemptsLeft
    })
  }))
  app.post('/auth/password-reset/verify', handler((req, res) => {
    sweepPasswordResetGrants()
    const challenge = otp.verify(req.body.challengeId, req.body.otp, 'password-reset')
    requireThat(!challenge.consumed, 'Mã OTP đã được sử dụng', 409)
    const user = challenge.data.userId && store.state.users.find(entry => same(entry.id, challenge.data.userId))
    if (!user) {
      otp.consume(challenge, { verified: false })
      requireThat(false, 'Mã OTP không hợp lệ hoặc đã hết hạn. Vui lòng yêu cầu mã mới.', 400)
    }
    const token = randomBytes(32).toString('base64url')
    for (const candidate of passwordResetGrants.values()) if (same(candidate.userId, user.id)) candidate.used = true
    passwordResetGrants.set(hashResetToken(token), {
      userId: String(user.id),
      expiresAt: Date.now() + 10 * 60 * 1000,
      used: false,
      processing: false
    })
    otp.consume(challenge, { verified: true })
    res.json({ resetToken: token, expiresIn: 600 })
  }))
  app.post('/auth/password-reset/complete', handler(async (req, res) => {
    sweepPasswordResetGrants()
    const grant = resetGrant(req.body.resetToken)
    requireThat(grant && !grant.used && !grant.processing, 'Phiên đặt lại mật khẩu không hợp lệ hoặc đã hết hạn. Vui lòng thực hiện lại.', 400)
    requirePassword(req.body.newPassword)
    requireThat(req.body.newPassword === req.body.confirmPassword, 'Mật khẩu xác nhận không khớp')
    const passwordHash = hashPassword(req.body.newPassword)
    const storedGrant = passwordResetGrants.get(grant.key)
    storedGrant.processing = true
    try {
      await store.transact(
        { id: 'password-reset' },
        id(),
        'password-reset',
        { userId: grant.userId },
        db => {
          requireThat(!storedGrant.used && storedGrant.expiresAt > Date.now(), 'Phiên đặt lại mật khẩu không hợp lệ hoặc đã hết hạn. Vui lòng thực hiện lại.', 400)
          const user = db.users.find(entry => same(entry.id, grant.userId))
          requireThat(user, 'Phiên đặt lại mật khẩu không hợp lệ hoặc đã hết hạn. Vui lòng thực hiện lại.', 400)
          user.password = passwordHash
          return { updated: true }
        }
      )
      storedGrant.used = true
      for (const [token, session] of sessions) if (same(session.userId, grant.userId)) sessions.delete(token)
      for (const candidate of passwordResetGrants.values()) if (same(candidate.userId, grant.userId)) candidate.used = true
      sweepRememberedDevices(grant.userId)
      res.json({ message: 'Mật khẩu đã được đặt lại. Vui lòng đăng nhập lại.' })
    } catch (error) {
      storedGrant.processing = false
      throw error
    }
  }))
  if (options.devOutbox) app.get('/__dev/outbox', handler((req, res) => {
    // Chỉ bật ở chế độ kiểm thử (npm run server:test): cho pytest đọc mã OTP đã gửi.
    res.json(mailer.find({ to: req.query.to, purpose: req.query.purpose }).filter(m => !req.query.challengeId || m.challengeId === req.query.challengeId).map(({ to, purpose, code, challengeId, sentAt }) => ({ to, purpose, code, challengeId, sentAt })))
  }))
  app.post('/auth/logout', handler((req, res) => { sessions.delete(req.headers.authorization?.replace(/^Bearer /, '')); res.json({ ok: true }) }))
  function validateUser(db, data, userId) {
    requireThat(['fullName', 'username', 'email', 'phone'].every(k => typeof data[k] === 'string' && data[k].trim()), 'Thiếu thông tin tài khoản')
    requireThat(typeof data.password === 'string' && data.password.length >= 6, 'Mật khẩu cần ít nhất 6 ký tự')
    requireThat(['admin', 'staff', 'customer'].includes(data.role) && ['active', 'blocked'].includes(data.status), 'Vai trò/trạng thái không hợp lệ')
    requireThat(!db.users.some(u => !same(u.id, userId) && (u.username.toLowerCase() === data.username.toLowerCase() || u.email.toLowerCase() === data.email.toLowerCase())), 'Email hoặc tên đăng nhập đã tồn tại', 409)
  }
  // Chuẩn hóa + kiểm tra dữ liệu đăng ký; mật khẩu được băm trước khi lưu ở bất cứ đâu.
  const registration = body => {
    const user = Object.fromEntries(['fullName', 'username', 'email', 'phone', 'address'].map(k => [k, String(body[k] || '').trim()]))
    requireThat(EMAIL.test(user.email), 'Email không hợp lệ')
    requireThat(/^[A-Za-z0-9_.]{3,30}$/.test(user.username), 'Tên đăng nhập 3–30 ký tự, chỉ gồm chữ, số, dấu chấm hoặc gạch dưới')
    requirePassword(body.password)
    return { ...user, password: hashPassword(body.password), role: 'customer', status: 'active' }
  }
  const createCustomer = (operationId, payload, user, verified) => store.transact({ id: 'registration' }, operationId, 'register', payload, db => {
    const entry = { ...user, id: nextEntityId(db), createdAt: new Date().toLocaleDateString('vi-VN'), ...(verified ? { emailVerifiedAt: new Date().toISOString() } : {}) }
    validateUser(db, entry, entry.id); db.users.push(entry); return safeUser(entry)
  })
  app.post('/auth/register/start', handler(async (req, res) => {
    const user = registration(req.body)
    // Kiểm tra trùng trước khi gửi mã (không ghi gì); kiểm lại trong transaction khi tạo.
    validateUser(store.state, user, null)
    if (!otpMode.register) return res.status(201).json({ otpRequired: false, user: await createCustomer(req.headers['idempotency-key'] || id(), { username: user.username, email: user.email }, user, false) })
    res.json({ otpRequired: true, ...await otp.issue({ purpose: 'register', to: user.email, key: user.username.toLowerCase(), data: { user } }) })
  }))
  app.post('/auth/register/verify', handler(async (req, res) => {
    const challenge = otp.verify(req.body.challengeId, req.body.otp, 'register')
    if (challenge.consumed) return res.status(201).json(challenge.result)
    const user = await createCustomer(`register-otp:${challenge.id}`, { challengeId: challenge.id }, challenge.data.user, true)
    res.status(201).json(otp.consume(challenge, user))
  }))
  // Endpoint cũ: khi bật OTP đăng ký thì không cho tạo tài khoản bỏ qua bước xác thực email.
  app.post('/auth/register', handler(async (req, res) => {
    requireThat(!otpMode.register, 'Vui lòng đăng ký qua bước xác thực email (OTP)', 410)
    const user = registration(req.body)
    res.status(201).json(await createCustomer(req.headers['idempotency-key'] || id(), { username: user.username, email: user.email }, user, false))
  }))
  app.put('/auth/profile', handler(async (req, res) => {
    const actor = authenticated(req)
    const result = await transact(req, 'profile', req.body, db => {
      const user = db.users.find(u => same(u.id, actor.id))
      const emailChanged = req.body.email !== undefined && String(req.body.email).trim().toLowerCase() !== String(user.email).toLowerCase()
      // Đổi email hoặc mật khẩu phải nhập đúng mật khẩu hiện tại.
      if (emailChanged || req.body.password) requireThat(verifyPassword(user.password, String(req.body.currentPassword || '')).ok, 'Mật khẩu hiện tại không đúng', 403)
      if (emailChanged) requireThat(EMAIL.test(String(req.body.email).trim()), 'Email không hợp lệ')
      for (const key of ['fullName', 'email', 'phone', 'address']) if (req.body[key] !== undefined) user[key] = String(req.body[key]).trim()
      if (emailChanged) user.emailVerifiedAt = null
      if (req.body.password) { requirePassword(req.body.password); user.password = hashPassword(req.body.password) }
      validateUser(db, user, user.id)
      return safeUser(user)
    })
    res.json(result)
  }))
  app.post('/commands/:action', handler(async (req, res) => {
    const actor = authenticated(req)
    requireThat(req.headers['idempotency-key'], 'Thiếu mã thao tác. Vui lòng tải lại trang.')
    const result = await transact(req, req.params.action, req.body, db => command(db, actor, req.params.action, req.body))
    if (req.params.action === 'cancel' && result?.status === 'cancelled') bank.cancelForOrder(result.id)
    res.json(result)
  }))
  // ---- Thanh toán BANK_DEMO qua ngân hàng giả lập TechBank Sandbox ----
  const recordBankPayment = body => store.transact({ id: 'sandbox-bank' }, `bank-callback:${String(body.transactionRef).slice(0, 100)}`, 'bank-callback', body, db => domain.recordGatewayPayment(db, body))
  const bank = options.bank || createSandboxBank({
    otp, secret: bankSecret, accounts: options.bankAccounts || loadSeed(options.bankSeedFile),
    merchant: {
      validate({ orderId, amount }) {
        const order = store.state.orders.find(o => same(o.id, orderId))
        if (!order || order.paymentMethod !== 'BANK_DEMO') return { ok: false, message: 'Không tìm thấy đơn hàng cần thanh toán' }
        if (order.status === 'cancelled') return { ok: false, message: 'Đơn hàng đã bị hủy' }
        if (order.paymentStatus === 'paid') return { ok: false, message: 'Đơn hàng đã được thanh toán' }
        if (order.totalPrice !== amount) return { ok: false, message: 'Số tiền không khớp đơn hàng. Vui lòng tạo giao dịch mới.' }
        return { ok: true }
      },
      // Gọi nội bộ nhưng vẫn kiểm chữ ký như webhook thật.
      notify(body, signature) {
        requireThat(verifySignature(bankSecret, body, signature), 'Chữ ký ngân hàng không hợp lệ', 403)
        return recordBankPayment(body)
      }
    }
  })
  app.post('/payments/intents', handler((req, res) => {
    const actor = authenticated(req)
    const order = store.state.orders.find(o => same(o.id, resolveOrderId(store.state, req.body.orderId)))
    requireThat(order && same(order.userId, actor.id), 'Không tìm thấy đơn hàng', 404)
    requireThat(order.paymentMethod === 'BANK_DEMO', 'Đơn này không thanh toán qua ngân hàng demo', 409)
    requireThat(order.status !== 'cancelled', 'Đơn hàng đã bị hủy', 409)
    requireThat(order.paymentStatus !== 'paid', 'Đơn hàng đã được thanh toán', 409)
    res.status(201).json(bank.createIntent({ orderId: order.id, amount: order.totalPrice, customerId: actor.id, description: `TM ${order.id}` }))
  }))
  app.post('/payments/sandbox-callback', handler(async (req, res) => {
    requireThat(verifySignature(bankSecret, req.body, req.headers['x-sandbox-signature']), 'Chữ ký ngân hàng không hợp lệ', 403)
    res.json(await recordBankPayment(req.body))
  }))
  bank.mount(app, handler)

  const sepay = options.sepay && options.sepay.enabled ? options.sepay : null
  app.get('/payments/sepay/config', handler((req, res) => {
    res.json(sepay ? { enabled: true, bankCode: sepay.bankCode, accountName: sepay.accountName, storeName: sepay.storeName } : { enabled: false })
  }))
  app.post('/payments/sepay/intents', handler(async (req, res) => {
    const actor = authenticated(req)
    const order = store.state.orders.find(o => same(o.id, resolveOrderId(store.state, req.body.orderId)))
    requireThat(sepay, 'SePay chưa được cấu hình', 503)
    requireThat(order && same(order.userId, actor.id), 'Không tìm thấy đơn hàng', 404)
    requireThat(order.paymentMethod === 'BANK_SEPAY', 'Đơn này không thanh toán qua SePay', 409)
    requireThat(order.status !== 'cancelled', 'Đơn hàng đã bị hủy', 409)
    requireThat(order.paymentStatus !== 'paid', 'Đơn hàng đã được thanh toán', 409)
    const code = order.sepayPayment?.code || createPaymentCode(sepay.prefix, order.id)
    const intentId = order.sepayPayment?.intentId || id()
    const qrUrl = buildQrUrl(sepay, code, order.totalPrice)
    const payment = await store.transact(actor, `sepay-intent:${String(order.id)}:${intentId}`, 'create-sepay-intent', { orderId: order.id, code }, draft => {
      const saved = draft.orders.find(o => same(o.id, resolveOrderId(draft, order.id)))
      saved.sepayPayment = {
        intentId,
        code,
        amount: saved.totalPrice,
        accountNumber: sepay.accountNumber,
        bankCode: sepay.bankCode,
        accountName: sepay.accountName,
        qrUrl,
        createdAt: now()
      }
      return saved.sepayPayment
    })
    res.status(201).json({ ...payment, orderId: order.id, amount: order.totalPrice, status: 'pending' })
  }))
  app.get('/payments/sepay/intents/:intentId', handler((req, res) => {
    const actor = authenticated(req)
    const order = store.state.orders.find(o => o.sepayPayment?.intentId === req.params.intentId)
    requireThat(order && same(order.userId, actor.id), 'Không tìm thấy giao dịch thanh toán', 404)
    res.json({
      id: req.params.intentId,
      orderId: order.id,
      code: order.sepayPayment.code,
      amount: order.sepayPayment.amount,
      accountNumber: order.sepayPayment.accountNumber,
      bankCode: order.sepayPayment.bankCode,
      accountName: order.sepayPayment.accountName,
      qrUrl: order.sepayPayment.qrUrl,
      status: order.paymentStatus === 'paid' ? 'paid' : 'pending',
      paymentRef: order.paymentRef || null
    })
  }))
  app.post('/webhooks/sepay', handler(async (req, res) => {
    requireThat(sepay, 'SePay chưa được cấu hình', 503)
    const signature = req.headers['x-sepay-signature']
    const timestamp = req.headers['x-sepay-timestamp']
    requireThat(verifySePaySignature(sepay.webhookSecret, timestamp, req.rawBody, signature), 'Chữ ký SePay không hợp lệ', 401)
    const payload = req.body || {}
    if (payload.transferType !== 'in') return res.status(200).json({ success: true, status: 'ignored', reason: 'not_incoming' })
    if (payload.accountNumber !== sepay.accountNumber) return res.status(200).json({ success: true, status: 'ignored', reason: 'account_mismatch' })
    const orderId = extractSePayOrderId(payload, sepay.prefix)
    if (!orderId) return res.status(200).json({ success: true, status: 'ignored', reason: 'code_mismatch' })
    const order = store.state.orders.find(o => same(o.id, resolveOrderId(store.state, orderId)))
    if (!order || order.paymentMethod !== 'BANK_SEPAY' || order.sepayPayment?.code !==
      (payload.code ? String(payload.code).trim() : order.sepayPayment.code)) {
      return res.status(200).json({ success: true, status: 'ignored', reason: 'code_mismatch' })
    }
    const paymentCode = order.sepayPayment.code
    const amount = Number(payload.transferAmount)
    if (!Number.isSafeInteger(amount) || amount !== order.totalPrice) return res.status(200).json({ success: true, status: 'ignored', reason: 'amount_mismatch' })
    if (payload.id === undefined || payload.id === null || String(payload.id).length === 0) return res.status(200).json({ success: true, status: 'ignored', reason: 'missing_transaction_id' })
    const transactionRef = payload.referenceCode ? String(payload.referenceCode) : `SEPAY-${String(payload.id)}`
    const operationId = `sepay-webhook:${String(payload.id)}`
    if (store.state.inventoryOperations.some(operation => operation.id === operationId)) {
      return res.status(200).json({ success: true, status: 'duplicate' })
    }
    const result = await store.transact(
      { id: 'sepay-webhook' },
      operationId,
      'sepay-webhook',
      { orderId: order.id, paymentCode, amount, transactionRef, intentId: order.sepayPayment.intentId },
      db => domain.recordSePayPayment(db, { orderId: order.id, paymentCode, amount, transactionRef, intentId: order.sepayPayment.intentId })
    )
    res.status(200).json({ success: true, status: result.status })
  }))
  app.post('/purchaseReceipts/import-preview', handler((req, res) => {
    admin(authenticated(req)); res.json(require('./receipt-import.cjs').preview(store.state, req.body.rows))
  }))
  for (const collection of ['suppliers', 'purchaseReceipts']) app.get('/' + collection, handler((req, res) => {
    admin(authenticated(req)); res.json(store.state[collection] || [])
  }))
  app.get('/reports/dashboard', handler((req, res) => { staff(authenticated(req)); res.json(reports.report(store.state, req.query)) }))
  app.get('/devices/profile/:imei', handler((req, res) => {
    const actor = authenticated(req); staff(actor)
    const result = reports.deviceProfile(store.state, req.params.imei)
    requireThat(result, 'Không tìm thấy IMEI', 404)
    if (actor.role !== 'admin') result.receipt = null
    res.json(result)
  }))
  app.get('/inventory/availability', handler((req, res) => res.json(projectProducts(store.state).flatMap(p => p.variants.map(v => ({ productId: p.id, variantId: v.id, quantity: v.quantity }))))))
  app.get('/products', handler((req, res) => res.json(projectProducts(store.state))))
  app.get('/products/:id', handler((req, res) => { const raw = findEntity(store.state, 'products', req.params.id); const p = projectProducts(store.state).find(p => same(p.id, raw?.id)); requireThat(p, 'Không có sản phẩm', 404); res.json(p) }))
  app.post('/devices/demo-imeis', handler((req, res) => {
    admin(authenticated(req))
    const quantity = req.body.quantity ?? 1, exclude = req.body.exclude ?? []
    requireThat(Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= 500 && Array.isArray(exclude) && exclude.length <= 500 && exclude.every(value => typeof value === 'string' && value.length <= 30), 'Chọn từ 1 đến 500 IMEI, tối đa 500 mã mỗi lần nhập')
    requireThat(exclude.length + quantity <= 500, 'Mỗi lần nhập tối đa 500 IMEI')
    const used = new Set([...store.state.devices.map(d => d.imei), ...exclude])
    res.json({ imeis: Array.from({ length: quantity }, () => domain.demoImei(used)) })
  }))
  app.get('/devices/summary', handler((req, res) => {
    staff(authenticated(req))
    const counts = new Map()
    for (const d of store.state.devices) {
      const key = JSON.stringify([String(d.productId), String(d.variantId)])
      const row = counts.get(key) || {}
      row[d.status] = (row[d.status] || 0) + 1; counts.set(key, row)
    }
    // Count physical devices being serviced, not warranty entitlements or closed
    // claims. A device may also be counted as sold; service is not sale stock.
    const warrantyDevices = new Map(store.state.warranties.map(w => [String(w.id), String(w.deviceId)]))
    const underService = new Set(store.state.warrantyClaims.filter(c => ['received', 'inspecting', 'repairing', 'ready'].includes(c.status)).map(c => warrantyDevices.get(String(c.warrantyId))).filter(Boolean))
    const serviceCounts = new Map()
    for (const d of store.state.devices) if (underService.has(String(d.id))) {
      const key = JSON.stringify([String(d.productId), String(d.variantId)])
      serviceCounts.set(key, (serviceCounts.get(key) || 0) + 1)
    }
    res.json(store.state.products.flatMap(p => (p.variants || []).map(v => {
      const key = JSON.stringify([String(p.id), String(v.id)]), row = counts.get(key) || {}, stock = domain.availability(store.state, p.id, v.id)
      return { productId: p.id, variantId: v.id, counts: row, ...stock, inStock: (row.available || 0) + (row.allocated || 0) + (row.quarantine || 0), processing: stock.unallocatedHolds + (row.allocated || 0), readyToSell: p.status === 'active' && v.status !== 'inactive' ? stock.sellable : 0, underWarranty: serviceCounts.get(key) || 0 }
    })))
  }))
  app.get('/devices', handler((req, res) => {
    staff(authenticated(req))
    const rows = store.state.devices.filter(d => (!req.query.productId || same(d.productId, findEntity(store.state, 'products', req.query.productId)?.id || req.query.productId)) && (!req.query.variantId || same(d.variantId, findVariant(findEntity(store.state, 'products', req.query.productId), req.query.variantId)?.id || req.query.variantId)) && (!req.query.imei || d.imei.includes(String(req.query.imei).trim())) && (!req.query.status || d.status === req.query.status) && (!req.query.orderId || same(d.assignment?.orderId, req.query.orderId)))
    // Keep the array response for existing dashboard/API consumers. New lists
    // explicitly request bounded pages; no stock IMEIs enter the summary API.
    if (req.query.page === undefined && req.query.limit === undefined) return res.json(rows)
    const page = Number(req.query.page || 1), limit = Number(req.query.limit || 20)
    requireThat(Number.isSafeInteger(page) && page > 0 && Number.isSafeInteger(limit) && limit > 0 && limit <= 100, 'Phân trang không hợp lệ')
    rows.sort((a, b) => Number(b.status === 'available') - Number(a.status === 'available') || String(a.receivedAt || '9999').localeCompare(String(b.receivedAt || '9999')) || String(a.id).localeCompare(String(b.id)))
    res.json({ items: rows.slice((page - 1) * limit, page * limit), total: rows.length, page, pageSize: limit, totalPages: Math.max(1, Math.ceil(rows.length / limit)) })
  }))
  for (const collection of ['orders', 'warranties', 'warrantyClaims', 'users']) app.get(`/${collection}/:id?`, handler((req, res) => {
    const actor = authenticated(req), privileged = ['admin', 'staff'].includes(actor.role), db = store.state
    let rows = collection === 'orders' ? db.orders.map(o => ({ ...o, history: reports.timeline(o) })) : db[collection]
    if (collection === 'orders' && !privileged) rows = rows.filter(o => same(o.userId, actor.id))
    if (collection === 'warranties' && !privileged) rows = rows.filter(w => same(w.customerId, actor.id))
    if (collection === 'warrantyClaims' && !privileged) rows = rows.filter(c => db.warranties.some(w => same(w.id, c.warrantyId) && same(w.customerId, actor.id)))
    // Không trả mật khẩu (kể cả bản băm) cho bất kỳ vai trò nào.
    if (collection === 'users') { if (!privileged) rows = rows.filter(u => same(u.id, actor.id)); rows = rows.map(safeUser) }
    if (req.params.id) { const item = rows.find(r => same(r.id, collection === 'orders' ? resolveOrderId(db, req.params.id) : findEntity(db, collection, req.params.id)?.id)); requireThat(item, 'Không tìm thấy dữ liệu', 404); return res.json(item) }
    res.json(rows)
  }))
  // json-server 0.17 uses Express 4: explicit optional parameter syntax.
  app.post('/reviews', handler(async (req, res) => {
    const actor = authenticated(req)
    res.status(201).json(await transact(req, 'review', req.body, db => {
      const productId = findEntity(db, 'products', req.body.productId)?.id || req.body.productId
      const order = db.orders.find(o => same(o.id, resolveOrderId(db, req.body.orderId)))
      requireThat(order?.status === 'completed' && same(order.userId, actor.id) && order.items.some(i => same(i.productId, productId)), 'Chỉ người mua đơn hoàn thành được đánh giá', 403)
      requireThat(!db.reviews.some(r => same(r.orderId, order.id) && same(r.productId, productId) && same(r.userId, actor.id)), 'Bạn đã đánh giá sản phẩm này', 409)
      requireThat(Number.isInteger(req.body.rating) && req.body.rating >= 1 && req.body.rating <= 5 && String(req.body.comment || '').trim(), 'Đánh giá không hợp lệ')
      const review = { id: nextEntityId(db), orderId: order.id, productId: String(productId), userId: actor.id, userName: actor.fullName, rating: req.body.rating, comment: req.body.comment.trim(), createdAt: new Date().toLocaleDateString('vi-VN') }
      db.reviews.push(review)
      const all = db.reviews.filter(r => same(r.productId, review.productId)), product = db.products.find(p => same(p.id, review.productId))
      product.reviews = all.length; product.rating = Math.round(all.reduce((s, r) => s + Number(r.rating), 0) / all.length)
      return review
    }))
  }))
  for (const collection of ['products', 'categories', 'coupons', 'users']) for (const method of ['post', 'put', 'patch']) app[method](`/${collection}/:id?`, handler(async (req, res) => {
    const actor = authenticated(req)
    if (collection === 'products') staff(actor); else admin(actor)
    const result = await transact(req, `${method}-${collection}`, { id: req.params.id, data: req.body }, db => {
      const rows = db[collection], existing = req.params.id ? findEntity(db, collection, req.params.id) : null
      requireThat(method === 'post' ? !req.params.id : existing, 'Không tìm thấy dữ liệu', 404)
      const allocateId = createIdAllocator(db)
      const entry = existing || { id: allocateId() }, data = structuredClone(req.body)
      delete data.id; delete data.legacyIds
      if (collection === 'products') {
        if (data.categoryId != null) data.categoryId = findEntity(db, 'categories', data.categoryId)?.id || String(data.categoryId)
        delete data.quantity; delete data.inventoryMode; delete data.legacyQuantitySnapshot
        if (existing?.variants?.length && data.variants === undefined) {
          for (const key of ['memory', 'displayCamera', 'batteryCharge', 'utilities', 'connection', 'design']) if (existing[key]) {
            data[key] = { ...existing[key] }
          }
          if (data.memory) { data.memory.ram = data.ram ?? existing.ram; data.memory.storage = data.storage ?? existing.storage }
          if (data.displayCamera) { data.displayCamera.display = data.screen ?? existing.screen; data.displayCamera.rearCamera = data.camera ?? existing.camera }
          if (data.batteryCharge) { data.batteryCharge.battery = data.battery ?? existing.battery; data.batteryCharge.charge = data.charge ?? existing.charge }
        }
        if (!existing && !data.variants?.length) data.variants = [{ id: allocateId(), color: 'Mặc định', storage: data.storage || 'Mặc định', price: Number(data.price), oldPrice: Number(data.oldPrice || data.price), image: data.image, warrantyMonths: 12, status: 'active' }]
        if (existing && data.ram !== undefined && data.ram !== existing.ram) {
          requireThat(!existing.variants?.some(v => !v.ram && db.devices.some(d => same(d.productId, existing.id) && same(d.variantId, v.id))), 'Phiên bản có máy không được đổi RAM chung của sản phẩm')
        }
        if (data.variants) {
          const variantIds = new Set(), signatures = new Set()
          const normalize = value => String(value || '').trim().toUpperCase().replace(/\s+/g, '')
          const capacity = value => { const text = normalize(value); return /^\d+(?:\.\d+)?TB$/.test(text) ? `${parseFloat(text) * 1024}GB` : text }
          for (const variant of data.variants) {
            const previous = existing && findVariant(existing, variant.id)
            variant.id = previous ? String(previous.id) : allocateId()
            if (previous?.legacyIds) variant.legacyIds = previous.legacyIds; else delete variant.legacyIds
            delete variant.quantity
            requireThat(!variantIds.has(variant.id) && variant.color?.trim() && variant.storage?.trim() && Number.isFinite(variant.price) && variant.price >= 0 && Number.isInteger(variant.warrantyMonths) && variant.warrantyMonths >= 1 && variant.warrantyMonths <= 120, 'Phiên bản/giá/bảo hành không hợp lệ')
            const signature = JSON.stringify([normalize(variant.color), capacity(variant.ram || data.ram || existing?.ram), capacity(variant.storage)])
            requireThat(!signatures.has(signature), 'Trùng phiên bản RAM, dung lượng và màu')
            signatures.add(signature)
            variantIds.add(variant.id)
          }
          requireThat(!existing?.variants?.some(v => !variantIds.has(String(v.id))), 'Ngừng bán phiên bản thay vì xóa')
          for (const old of existing?.variants || []) {
            const next = data.variants.find(v => same(v.id, old.id))
            requireThat(!db.devices.some(d => same(d.productId, existing.id) && same(d.variantId, old.id)) || (old.color === next.color && old.storage === next.storage && normalize(old.ram || existing.ram) === normalize(next.ram || data.ram || existing.ram)), 'Phiên bản có máy không được đổi RAM/màu/dung lượng')
          }
        }
        requireThat(data.price === undefined || (Number.isFinite(data.price) && data.price >= 0), 'Giá sản phẩm không hợp lệ')
        Object.assign(entry, data, { inventoryMode: 'imei' })
      } else if (collection === 'users') {
        // Sửa tài khoản: để trống mật khẩu = giữ nguyên; mật khẩu mới luôn được băm.
        const password = data.password; delete data.password; delete data.emailVerifiedAt
        if (password || !existing) { requirePassword(password); data.password = hashPassword(password) }
        Object.assign(entry, data); validateUser(db, entry, entry.id)
        requireThat(db.users.some(u => !same(u.id, entry.id) && u.role === 'admin' && u.status === 'active') || (entry.role === 'admin' && entry.status === 'active'), 'Phải giữ ít nhất một admin hoạt động')
      } else {
        Object.assign(entry, data)
        if (collection === 'coupons') requireThat(entry.code?.trim() && Number.isFinite(entry.discount) && entry.discount > 0 && (entry.discountType === 'amount' || entry.discount <= 100), 'Mã giảm giá không hợp lệ')
      }
      if (!existing) rows.push(entry)
      return entry
    })
    res.json(result)
  }))
  for (const collection of ['categories', 'coupons', 'users']) app.delete(`/${collection}/:id`, handler(async (req, res) => {
    const actor = authenticated(req)
    admin(actor)
    const result = await transact(req, `delete-${collection}`, { id: req.params.id }, db => {
      const entity = findEntity(db, collection, req.params.id)
      requireThat(entity, 'Không tìm thấy dữ liệu', 404)
      if (collection === 'categories') {
        requireThat(!db.products.some(product => same(product.categoryId, entity.id)), 'Danh mục còn sản phẩm liên kết; hãy chuyển sản phẩm sang danh mục khác trước khi xóa.', 409)
      } else if (collection === 'coupons') {
        requireThat(!db.orders.some(order => same(order.coupon?.code, entity.code)), 'Mã giảm giá đã được lưu trong lịch sử đơn hàng và không thể xóa.', 409)
      } else {
        const userId = String(entity.id)
        const hasHistory = db.orders.some(order => same(order.userId, userId) || (order.history || []).some(entry => same(entry.actorId, userId)) || (order.paymentHistory || []).some(entry => same(entry.actorId, userId))) ||
          db.reviews.some(review => same(review.userId, userId)) ||
          db.warranties.some(warranty => same(warranty.customerId, userId)) ||
          db.warrantyClaims.some(claim => same(claim.receivedBy, userId) || (claim.history || []).some(entry => same(entry.actorId, userId))) ||
          db.devices.some(device => same(device.receivedBy, userId) || same(device.assignment?.allocatedBy, userId) || (device.assignmentHistory || []).some(entry => same(entry.actorId, userId))) ||
          db.inventoryOperations.some(operation => same(operation.actorId, userId)) ||
          (db.purchaseReceipts || []).some(receipt => same(receipt.createdBy, userId) || same(receipt.confirmedBy, userId) || (receipt.history || []).some(entry => same(entry.actorId, userId)))
        requireThat(!hasHistory, 'Tài khoản có lịch sử nghiệp vụ; hãy khóa tài khoản thay vì xóa.', 409)
        requireThat(!same(actor.id, userId), 'Không thể xóa tài khoản đang đăng nhập.', 409)
        requireThat(entity.role !== 'admin' || db.users.some(user => !same(user.id, userId) && user.role === 'admin' && user.status === 'active'), 'Phải giữ ít nhất một admin hoạt động.', 409)
      }
      db[collection] = db[collection].filter(item => !same(item.id, entity.id))
      return { id: entity.id, deleted: true }
    })
    res.json(result)
  }))
  for (const collection of ['categories', 'reviews', 'coupons']) app.get('/' + collection + '/:id', handler((req, res) => {
    const entity = findEntity(store.state, collection, req.params.id)
    requireThat(entity, 'Không tìm thấy dữ liệu', 404); res.json(entity)
  }))
  // Public read-only REST routes retain json-server behavior. No /db or write bypass.
  app.use((req, res, next) => {
    if (req.method !== 'GET' || !/^\/(categories|reviews|coupons)(\/[^/]+)?$/.test(req.path)) return res.status(404).json({ message: 'Endpoint không khả dụng; dùng lệnh nghiệp vụ' })
    if (req.query._expand || req.query._embed) return res.status(400).json({ message: 'Không hỗ trợ truy vấn mở rộng quan hệ tại endpoint công khai' })
    const router = jsonServer.router(structuredClone({ categories: store.state.categories, reviews: store.state.reviews, coupons: store.state.coupons }))
    router(req, res, next)
  })
  app.use((error, req, res, next) => { void next; res.status(error.status || 500).json({ message: error.status ? error.message : 'Không thể lưu thao tác; vui lòng thử lại' }) })
  return app
}
if (require.main === module) {
  // --test-mode (npm run server:test): chạy trên BẢN SAO db.json mới mỗi lần khởi động,
  // bật hộp thư OTP /__dev/outbox cho pytest, rút ngắn thời gian chờ gửi lại mã.
  const testMode = process.argv.includes('--test-mode')
  const env = (key, fallback) => process.env[key] ?? fallback
  let file = path.resolve(env('DB_FILE', path.resolve(__dirname, '../db.json')))
  if (testMode) {
    const copy = path.resolve(__dirname, '../.test-data/db.test.json')
    fs.mkdirSync(path.dirname(copy), { recursive: true })
    if (fs.existsSync(copy + '.lock')) throw new Error('Đã có server test khác đang chạy (.test-data/db.test.json.lock)')
    fs.copyFileSync(file, copy); file = copy
  }
  const initial = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (initial.inventoryMeta?.schemaVersion !== 2) throw new Error('Chạy npm run migrate:imei -- --apply trước khi khởi động')
  // Exclusive lock prevents a second managed process from writing the same file.
  const lock = file + '.lock'
  try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }) } catch (error) { throw new Error('db.json đang bị khóa. Kiểm tra tiến trình server trước khi xử lý db.json.lock.', { cause: error }) }
  const release = () => { try { fs.unlinkSync(lock) } catch { /* Lock may already be removed during shutdown. */ } }
  process.on('exit', release)
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0))
  const options = {
    enforceAdminOtp: true,
    staticDir: path.resolve(__dirname, '../dist'),
    otp: { register: env('OTP_REGISTER', '1') !== '0', login: env('OTP_LOGIN', 'all') },
    devOutbox: testMode || env('OTP_DEV_OUTBOX', '0') === '1',
    upgradeLegacyPasswords: true,
    logOtp: env('OTP_LOG', '1') !== '0',
    otpConfig: { resendCooldownMs: Number(env('OTP_RESEND_COOLDOWN', testMode ? 2 : 30)) * 1000, ttlMs: Number(env('OTP_TTL', 300)) * 1000 },
    bankSecret: process.env.SANDBOX_BANK_SECRET,
    bankSeedFile: process.env.SANDBOX_BANK_SEED,
    sepay: env('SEPAY_ENABLED', '0') === '1' ? {
      enabled: true,
      webhookSecret: env('SEPAY_WEBHOOK_SECRET', ''),
      accountNumber: env('SEPAY_ACCOUNT_NUMBER', ''),
      bankCode: env('SEPAY_BANK_CODE', ''),
      accountName: env('SEPAY_ACCOUNT_NAME', ''),
      storeName: env('SEPAY_STORE_NAME', 'TechMobile'),
      prefix: env('SEPAY_PAYMENT_PREFIX', 'TM'),
      template: env('SEPAY_QR_TEMPLATE', 'compact')
    } : null
  }
  if (options.sepay && (!options.sepay.webhookSecret || !options.sepay.accountNumber || !options.sepay.bankCode)) {
    throw new Error('SEPAY_ENABLED bật thì cần SEPAY_WEBHOOK_SECRET, SEPAY_ACCOUNT_NUMBER và SEPAY_BANK_CODE')
  }
  if ((options.otp.register || options.otp.login !== 'off' || options.enforceAdminOtp) &&
    (!env('GMAIL_OAUTH_CLIENT_ID', '') || !env('GMAIL_OAUTH_CLIENT_SECRET', '') ||
      !env('GMAIL_OAUTH_REFRESH_TOKEN', '') || !env('GMAIL_ACCOUNT_EMAIL', ''))) {
    throw new Error('Bật OTP thì cần cấu hình GMAIL_OAUTH_CLIENT_ID, GMAIL_OAUTH_CLIENT_SECRET, GMAIL_OAUTH_REFRESH_TOKEN và GMAIL_ACCOUNT_EMAIL')
  }
  options.mailer = createGmailApiMailer({
    clientId: env('GMAIL_OAUTH_CLIENT_ID', ''),
    clientSecret: env('GMAIL_OAUTH_CLIENT_SECRET', ''),
    refreshToken: env('GMAIL_OAUTH_REFRESH_TOKEN', ''),
    accountEmail: env('GMAIL_ACCOUNT_EMAIL', ''),
    phoneMailer: createDemoMailer({ log: options.logOtp })
  })
  console.log(`OTP: đăng ký ${options.otp.register ? 'bật' : 'tắt'}, đăng nhập ${options.otp.login}, Admin ${options.enforceAdminOtp ? 'luôn bật' : 'theo cấu hình'}${testMode ? ' · CHẾ ĐỘ KIỂM THỬ (db: .test-data/db.test.json)' : ''}`)
  const host = process.env.HOST || '127.0.0.1'
  createApp(createStore(initial, file), options).listen(Number(process.env.PORT || 3000), host, () => console.log(`TechMobile json-server: http://${host}:${process.env.PORT || 3000}`))
}
module.exports = { createApp }
