// Băm mật khẩu bằng scrypt (có sẵn trong Node, không thêm dependency).
// Mật khẩu demo cũ dạng chữ thường vẫn đăng nhập được và được băm lại ngay
// lần đăng nhập thành công đầu tiên (nâng cấp dần, không migration hàng loạt).
const { scryptSync, randomBytes, timingSafeEqual } = require('node:crypto')

const PREFIX = 'scrypt$'
const isHashed = value => typeof value === 'string' && value.startsWith(PREFIX)

function hashPassword(password) {
  const salt = randomBytes(16).toString('hex')
  return `${PREFIX}${salt}$${scryptSync(String(password), salt, 32).toString('hex')}`
}

// Trả về { ok, legacy }: legacy=true khi khớp mật khẩu dạng chữ thường cũ.
function verifyPassword(stored, input) {
  if (typeof stored !== 'string' || typeof input !== 'string') return { ok: false, legacy: false }
  if (isHashed(stored)) {
    const [, salt, expected] = stored.split('$')
    const actual = scryptSync(input, salt, 32), wanted = Buffer.from(expected || '', 'hex')
    return { ok: wanted.length === actual.length && timingSafeEqual(actual, wanted), legacy: false }
  }
  const a = Buffer.from(stored), b = Buffer.from(input)
  return { ok: a.length === b.length && timingSafeEqual(a, b), legacy: true }
}

module.exports = { hashPassword, verifyPassword, isHashed }
