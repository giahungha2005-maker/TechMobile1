// Mã OTP dùng chung cho đăng ký, đăng nhập và thanh toán ngân hàng demo.
// Chỉ giữ trong bộ nhớ tiến trình (giống phiên đăng nhập): không ghi db.json,
// không đi qua store.transact, mất khi restart server.
const { randomBytes, randomInt, createHash, timingSafeEqual } = require('node:crypto')

const fail = (message, status = 400, extra = {}) => { const error = new Error(message); error.status = status; Object.assign(error, extra); throw error }
const hash = (challengeId, code) => createHash('sha256').update(`${challengeId}:${code}`).digest()

function maskEmail(email) {
  const [name = '', domain = ''] = String(email).split('@')
  if (!domain) return maskPhone(email)
  const visible = name.length <= 2 ? name.slice(0, 1) : name[0] + name.slice(-1)
  return `${visible[0]}***${visible.slice(1)}@${domain}`
}
function maskPhone(phone) {
  const text = String(phone)
  return text.length <= 4 ? '***' : `${text.slice(0, 2)}****${text.slice(-3)}`
}

// Hộp thư demo: in mã ra console và lưu tạm để kiểm thử tự động đọc lại.
function createDemoMailer({ log = true, limit = 200 } = {}) {
  const outbox = []
  return {
    outbox,
    send(message) {
      outbox.push({ ...message, sentAt: new Date().toISOString() })
      if (outbox.length > limit) outbox.splice(0, outbox.length - limit)
      if (log) console.log(`[OTP demo] ${message.purpose} → ${message.to}: ${message.code}`)
    },
    find({ to, purpose } = {}) {
      return outbox.filter(m => (!to || String(m.to).toLowerCase() === String(to).toLowerCase()) && (!purpose || m.purpose === purpose))
    }
  }
}

function createGmailApiMailer({ clientId, clientSecret, refreshToken, accountEmail, phoneMailer = createDemoMailer() } = {}) {
  return {
    async send(message) {
      if (message.channel === 'phone') return phoneMailer.send(message)
      if (!clientId || !clientSecret || !refreshToken || !accountEmail) {
        const error = new Error('Dịch vụ email OTP chưa được cấu hình')
        error.status = 503
        throw error
      }
      if (typeof message.to !== 'string' || !/^[^\s@\r\n]+@[^\s@\r\n]+\.[^\s@\r\n]+$/.test(message.to) ||
        typeof accountEmail !== 'string' || !/^[^\s@\r\n]+@[^\s@\r\n]+\.[^\s@\r\n]+$/.test(accountEmail) ||
        typeof message.subject !== 'string' || /[\r\n]/.test(message.subject) ||
        typeof message.text !== 'string') {
        const error = new Error('Thông tin email OTP không hợp lệ')
        error.status = 400
        throw error
      }

      let accessToken, response
      try {
        response = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            refresh_token: refreshToken,
            grant_type: 'refresh_token'
          }),
          signal: AbortSignal.timeout(10000)
        })
        if (!response.ok) throw new Error('oauth_failed')
        const tokenResult = await response.json()
        if (typeof tokenResult.access_token !== 'string' || !tokenResult.access_token) throw new Error('oauth_token_missing')
        accessToken = tokenResult.access_token
      } catch (cause) {
        const error = new Error('Không lấy được quyền gửi email OTP từ Google', { cause })
        error.status = 502
        throw error
      }

      const encodeHeader = value => `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`
      const encodedText = Buffer.from(message.text, 'utf8').toString('base64').match(/.{1,76}/g).join('\r\n')
      const rawMessage = [
        `To: ${message.to}`,
        `From: TechMobile <${accountEmail}>`,
        `Subject: ${encodeHeader(message.subject || 'Mã OTP TechMobile')}`,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=UTF-8',
        'Content-Transfer-Encoding: base64',
        '',
        encodedText
      ].join('\r\n')
      const raw = Buffer.from(rawMessage, 'utf8').toString('base64url')
      try {
        response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ raw }),
          signal: AbortSignal.timeout(10000)
        })
      } catch (cause) {
        const error = new Error('Không kết nối được Gmail API để gửi email OTP', { cause })
        error.status = 502
        throw error
      }
      if (!response.ok) {
        const error = new Error('Gmail API từ chối gửi email OTP. Kiểm tra OAuth và địa chỉ người nhận.')
        error.status = 502
        throw error
      }
      return response.json()
    }
  }
}

const SUBJECTS = {
  register: 'Mã xác thực đăng ký TechMobile',
  login: 'Mã xác thực đăng nhập TechMobile',
  'password-reset': 'Mã xác thực đặt lại mật khẩu TechMobile',
  payment: 'TechBank Sandbox - mã xác nhận giao dịch'
}

function createOtpService(options = {}) {
  const config = {
    ttlMs: 5 * 60 * 1000,
    maxAttempts: 5,
    resendCooldownMs: 30 * 1000,
    maxResends: 3,
    now: () => Date.now(),
    generateCode: () => String(randomInt(0, 1000000)).padStart(6, '0'),
    mailer: createDemoMailer(),
    ...options
  }
  const challenges = new Map()
  const sweep = () => {
    const t = config.now()
    // Giữ phiên đã dùng thêm một TTL để trả lại kết quả khi bấm xác nhận hai lần.
    for (const [key, c] of challenges) if (c.expiresAt + config.ttlMs < t) challenges.delete(key)
  }
  const publicView = c => ({
    challengeId: c.id,
    purpose: c.purpose,
    maskedTo: c.channel === 'phone' ? maskPhone(c.to) : maskEmail(c.to),
    expiresIn: Math.max(0, Math.ceil((c.expiresAt - config.now()) / 1000)),
    resendAfter: Math.max(0, Math.ceil((c.lastSentAt + c.resendCooldownMs - config.now()) / 1000)),
    attemptsLeft: c.maxAttempts - c.attempts
  })
  const deliver = async c => {
    const code = config.generateCode()
    const sentAt = config.now()
    if (c.sendEmail) {
      await config.mailer.send({ to: c.to, channel: c.channel, purpose: c.purpose, subject: SUBJECTS[c.purpose] || 'Mã OTP', code, challengeId: c.id, text: `Mã OTP của bạn là ${code}. Mã hết hạn sau ${Math.round(c.ttlMs / 60000)} phút. Không chia sẻ mã này cho bất kỳ ai.` })
    }
    c.codeHash = hash(c.id, code)
    c.lastSentAt = sentAt
    c.expiresAt = sentAt + c.ttlMs
    c.attempts = 0
  }
  function get(challengeId, purpose) {
    sweep()
    const c = typeof challengeId === 'string' && challenges.get(challengeId)
    if (!c || (purpose && c.purpose !== purpose)) fail('Phiên xác thực không tồn tại hoặc đã hết hạn. Vui lòng thực hiện lại.', 410)
    return c
  }
  return {
    config,
    maskEmail,
    maskPhone,
    // Tạo phiên mới; phiên cũ cùng mục đích + người nhận (+ khóa) bị hủy.
    async issue({ purpose, to, channel = 'email', key = '', data = {}, maxAttempts = config.maxAttempts, ttlMs = config.ttlMs, resendCooldownMs = config.resendCooldownMs, sendEmail = true }) {
      sweep()
      for (const [id, c] of challenges) if (c.purpose === purpose && c.to === to && c.key === key && !c.consumed) challenges.delete(id)
      const c = { id: randomBytes(16).toString('hex'), purpose, to, channel, key, data, maxAttempts, ttlMs, resendCooldownMs, sendEmail, attempts: 0, resendCount: 0, consumed: false, result: null }
      await deliver(c)
      challenges.set(c.id, c)
      return publicView(c)
    },
    async resend(challengeId, purpose) {
      const c = get(challengeId, purpose)
      if (c.consumed) fail('Mã đã được sử dụng', 409)
      if (config.now() < c.lastSentAt + c.resendCooldownMs) fail(`Vui lòng chờ ${publicView(c).resendAfter} giây trước khi gửi lại mã`, 429)
      if (c.resendCount >= config.maxResends) { challenges.delete(c.id); fail('Đã gửi lại quá số lần cho phép. Vui lòng thực hiện lại từ đầu.', 429) }
      await deliver(c)
      c.resendCount++
      return publicView(c)
    },
    // Trả về phiên khi mã đúng; ném lỗi kèm attemptsLeft khi sai.
    verify(challengeId, code, purpose) {
      const c = get(challengeId, purpose)
      const matches = typeof code === 'string' && /^\d{6}$/.test(code.trim()) && timingSafeEqual(hash(c.id, code.trim()), c.codeHash)
      // Bấm xác nhận hai lần với cùng mã: trả lại đúng kết quả lần đầu.
      if (c.consumed) { if (!matches) fail('Mã OTP đã được sử dụng', 409); return c }
      if (config.now() > c.expiresAt) fail('Mã OTP đã hết hạn. Vui lòng bấm "Gửi lại mã".', 410, { attemptsLeft: 0 })
      if (c.attempts >= c.maxAttempts) fail('Bạn đã nhập sai quá số lần cho phép. Vui lòng bấm "Gửi lại mã".', 429, { attemptsLeft: 0 })
      if (!matches) {
        c.attempts++
        const left = c.maxAttempts - c.attempts
        fail(left > 0 ? `Mã OTP không đúng. Còn ${left} lần thử.` : 'Bạn đã nhập sai quá số lần cho phép. Vui lòng bấm "Gửi lại mã".', left > 0 ? 400 : 429, { attemptsLeft: left })
      }
      return c
    },
    // Đánh dấu đã dùng; mã không thể dùng lại cho thao tác khác.
    consume(c, result) { c.consumed = true; c.result = result; return result },
    discard(challengeId) { challenges.delete(challengeId) },
    view: publicView,
    size: () => challenges.size
  }
}

module.exports = { createOtpService, createDemoMailer, createGmailApiMailer, maskEmail, maskPhone }
