// TechBank Sandbox — ngân hàng GIẢ LẬP cho demo/kiểm thử thanh toán BANK_DEMO.
// Đóng vai "bên thứ ba": dữ liệu riêng (file seed, giữ trong bộ nhớ, reset khi
// restart), không ghi db.json. Cửa hàng chỉ biết kết quả qua callback ký HMAC.
// Không mô phỏng hay mang tên, logo, giao diện của bất kỳ ngân hàng thật nào.
const fs = require('node:fs')
const path = require('node:path')
const { randomBytes, randomInt, createHmac, timingSafeEqual } = require('node:crypto')

const fail = (message, status = 400) => { const error = new Error(message); error.status = status; throw error }
const requireThat = (condition, message, status) => { if (!condition) fail(message, status) }
// Lỗi phía ngân hàng KHÔNG dùng 401 để interceptor của cửa hàng không đăng xuất khách.
const ACTIVE = ['created', 'authenticated', 'otp_sent']

function sign(secret, body) { return createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex') }
function verifySignature(secret, body, signature) {
  const expected = Buffer.from(sign(secret, body), 'hex'), actual = Buffer.from(String(signature || ''), 'hex')
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}
function loadSeed(file = path.join(__dirname, 'sandbox-bank.seed.json')) { return JSON.parse(fs.readFileSync(file, 'utf8')).accounts }

function createSandboxBank({ otp, secret, merchant, accounts = loadSeed(), now = () => Date.now(), intentTtlMs = 15 * 60 * 1000, sessionTtlMs = 10 * 60 * 1000, maxLoginFailures = 5, lockMs = 15 * 60 * 1000 }) {
  const state = { accounts: new Map(accounts.map(a => [a.username, structuredClone(a)])), failures: new Map(), sessions: new Map(), intents: new Map(), transactions: [] }

  const refresh = intent => { if (ACTIVE.includes(intent.status) && now() > intent.expiresAt) { intent.status = 'expired'; intent.failureReason = 'Giao dịch đã hết hạn' } return intent }
  const intentOf = id => { const intent = state.intents.get(String(id)); requireThat(intent, 'Không tìm thấy giao dịch', 404); return refresh(intent) }
  const accountView = a => a && ({ holderName: a.holderName, accountNo: a.accountNo, balance: a.balance })
  const view = (intent, account) => ({
    id: intent.id, bank: 'TechBank Sandbox', merchant: intent.merchant, orderId: intent.orderId, amount: intent.amount, description: intent.description,
    status: intent.status, expiresAt: new Date(intent.expiresAt).toISOString(), failureReason: intent.failureReason || null,
    transactionRef: intent.transactionRef || null, account: accountView(account) || null
  })
  const sessionOf = (req, intent) => {
    const token = req.headers['x-sandbox-bank-token']
    const session = token && state.sessions.get(token)
    requireThat(session && session.intentId === intent.id && session.expiresAt > now(), 'Phiên ngân hàng đã hết hạn. Vui lòng đăng nhập lại ngân hàng.', 403)
    return { session, account: state.accounts.get(session.username) }
  }
  const active = intent => requireThat(ACTIVE.includes(intent.status), intent.status === 'succeeded' ? 'Giao dịch đã hoàn tất' : 'Giao dịch không còn hiệu lực. Vui lòng tạo giao dịch mới từ đơn hàng.', 409)
  const transactionRef = () => 'TBS' + new Date(now()).toISOString().slice(2, 10).replace(/-/g, '') + String(randomInt(0, 1e8)).padStart(8, '0')

  return {
    state,
    // Gọi từ phía cửa hàng sau khi đã kiểm quyền sở hữu đơn.
    createIntent({ orderId, amount, customerId, description }) {
      requireThat(Number.isSafeInteger(amount) && amount > 0, 'Số tiền thanh toán không hợp lệ')
      for (const intent of state.intents.values()) {
        if (String(intent.orderId) !== String(orderId)) continue
        refresh(intent)
        requireThat(intent.status !== 'succeeded', 'Đơn đã được thanh toán', 409)
        // Dùng lại giao dịch còn hiệu lực cho cùng số tiền (mở hai tab không tạo hai giao dịch).
        if (ACTIVE.includes(intent.status) && intent.amount === amount && String(intent.customerId) === String(customerId)) return view(intent)
        if (ACTIVE.includes(intent.status)) { intent.status = 'cancelled'; intent.failureReason = 'Đã thay bằng giao dịch mới' }
      }
      const intent = { id: randomBytes(16).toString('hex'), merchant: 'TechMobile', orderId: String(orderId), customerId: String(customerId), amount, description: description || `TM ${orderId}`, status: 'created', createdAt: now(), expiresAt: now() + intentTtlMs, processing: false }
      state.intents.set(intent.id, intent)
      return view(intent)
    },
    cancelForOrder(orderId, reason = 'Đơn hàng đã bị hủy') {
      for (const intent of state.intents.values()) if (String(intent.orderId) === String(orderId) && ACTIVE.includes(intent.status)) { intent.status = 'cancelled'; intent.failureReason = reason; if (intent.challengeId) otp.discard(intent.challengeId) }
    },
    mount(app, handler) {
      app.get('/sandbox-bank/intents/:id', handler((req, res) => {
        const intent = intentOf(req.params.id)
        let account = null
        try { account = sessionOf(req, intent).account } catch { account = null }
        res.json(view(intent, account))
      }))
      app.post('/sandbox-bank/intents/:id/login', handler((req, res) => {
        const intent = intentOf(req.params.id); active(intent)
        const username = String(req.body.username || '').trim(), password = String(req.body.password || '')
        const record = state.failures.get(username) || { count: 0, lockedUntil: 0 }
        requireThat(record.lockedUntil <= now(), `Tài khoản tạm khóa do nhập sai nhiều lần. Thử lại sau ${Math.ceil((record.lockedUntil - now()) / 60000)} phút.`, 423)
        const account = state.accounts.get(username)
        if (!account || account.password !== password) {
          record.count++
          if (record.count >= maxLoginFailures) { record.lockedUntil = now() + lockMs; record.count = 0 }
          state.failures.set(username, record)
          fail(record.lockedUntil > now() ? 'Sai thông tin quá 5 lần. Tài khoản ngân hàng demo bị tạm khóa 15 phút.' : `Tên đăng nhập hoặc mật khẩu ngân hàng không đúng. Còn ${maxLoginFailures - record.count} lần thử.`, record.lockedUntil > now() ? 423 : 400)
        }
        state.failures.delete(username)
        requireThat(account.status === 'active', 'Tài khoản ngân hàng đang bị khóa. Vui lòng dùng tài khoản khác.', 423)
        for (const [token, s] of state.sessions) if (s.intentId === intent.id || s.expiresAt <= now()) state.sessions.delete(token)
        const token = randomBytes(24).toString('hex')
        state.sessions.set(token, { username, intentId: intent.id, expiresAt: now() + sessionTtlMs })
        intent.status = 'authenticated'; intent.username = username
        res.json({ bankToken: token, intent: view(intent, account) })
      }))
      app.post('/sandbox-bank/intents/:id/confirm', handler(async (req, res) => {
        const intent = intentOf(req.params.id); active(intent)
        const { account } = sessionOf(req, intent)
        requireThat(account.balance >= intent.amount, 'Số dư tài khoản không đủ để thanh toán', 409)
        const check = await merchant.validate({ orderId: intent.orderId, amount: intent.amount })
        if (!check.ok) { intent.status = 'failed'; intent.failureReason = check.message; fail(check.message, 409) }
        const challenge = await otp.issue({ purpose: 'payment', to: account.phone, channel: 'phone', key: intent.id, maxAttempts: 3, ttlMs: 2 * 60 * 1000 })
        intent.status = 'otp_sent'; intent.challengeId = challenge.challengeId
        res.json({ ...challenge, intent: view(intent, account) })
      }))
      app.post('/sandbox-bank/intents/:id/resend', handler(async (req, res) => {
        const intent = intentOf(req.params.id); active(intent)
        sessionOf(req, intent)
        requireThat(intent.status === 'otp_sent', 'Chưa có mã OTP để gửi lại', 409)
        res.json(await otp.resend(intent.challengeId, 'payment'))
      }))
      app.post('/sandbox-bank/intents/:id/verify', handler(async (req, res) => {
        const intent = intentOf(req.params.id)
        const { account } = sessionOf(req, intent)
        // Bấm xác nhận lần hai sau khi thành công: trả đúng kết quả cũ, không trừ tiền lại.
        if (intent.status === 'succeeded') { otp.verify(intent.challengeId, req.body.otp, 'payment'); return res.json(view(intent, account)) }
        active(intent)
        requireThat(intent.status === 'otp_sent', 'Vui lòng xác nhận giao dịch để nhận mã OTP', 409)
        requireThat(!intent.processing, 'Giao dịch đang được xử lý', 409)
        let challenge
        try { challenge = otp.verify(intent.challengeId, req.body.otp, 'payment') } catch (error) {
          if (error.status === 429) { intent.status = 'failed'; intent.failureReason = 'Nhập sai OTP quá số lần cho phép'; otp.discard(intent.challengeId) }
          throw error
        }
        // Khóa đồng bộ trước mọi await để hai request song song không trừ tiền hai lần.
        intent.processing = true
        try {
          requireThat(account.balance >= intent.amount, 'Số dư tài khoản không đủ để thanh toán', 409)
          const ref = transactionRef(), at = new Date(now()).toISOString()
          account.balance -= intent.amount
          state.transactions.push({ ref, type: 'debit', username: account.username, amount: intent.amount, intentId: intent.id, at })
          const body = { intentId: intent.id, orderId: intent.orderId, amount: intent.amount, transactionRef: ref, paidAt: at }
          const result = await merchant.notify(body, sign(secret, body))
          if (['accepted', 'duplicate'].includes(result?.status)) {
            intent.status = 'succeeded'; intent.transactionRef = ref
          } else {
            // Cửa hàng từ chối (đơn đã hủy, sai số tiền...): hoàn tiền ngay.
            account.balance += intent.amount
            state.transactions.push({ ref: ref + 'R', type: 'refund', username: account.username, amount: intent.amount, intentId: intent.id, at: new Date(now()).toISOString() })
            intent.status = 'refunded'; intent.transactionRef = ref
            intent.failureReason = { order_cancelled: 'Đơn hàng đã bị hủy, tiền đã được hoàn lại', amount_mismatch: 'Số tiền không khớp đơn hàng, tiền đã được hoàn lại', already_paid: 'Đơn đã được thanh toán trước đó, tiền đã được hoàn lại' }[result?.reason] || 'Cửa hàng từ chối giao dịch, tiền đã được hoàn lại'
          }
          otp.consume(challenge, intent.status)
          res.json(view(intent, account))
        } finally { intent.processing = false }
      }))
      app.post('/sandbox-bank/intents/:id/cancel', handler((req, res) => {
        const intent = intentOf(req.params.id)
        if (ACTIVE.includes(intent.status) && !intent.processing) { intent.status = 'cancelled'; intent.failureReason = 'Khách hủy giao dịch'; if (intent.challengeId) otp.discard(intent.challengeId) }
        res.json(view(intent))
      }))
    }
  }
}

module.exports = { createSandboxBank, sign, verifySignature, loadSeed }
