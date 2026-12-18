const { createHmac, timingSafeEqual } = require('node:crypto')

function safeText(value) {
  return String(value || '').trim()
}

function createPaymentCode(prefix, orderId) {
  const normalizedPrefix = safeText(prefix).toUpperCase().replace(/[^A-Z0-9]/g, '')
  return `${normalizedPrefix || 'TM'}${String(orderId)}`
}

function verifySignature(secret, timestamp, rawBody, signature) {
  if (!secret || !timestamp || !rawBody || !signature) return false
  const expected = `sha256=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`
  const actual = Buffer.from(safeText(signature))
  const wanted = Buffer.from(expected)
  return actual.length === wanted.length && timingSafeEqual(actual, wanted)
}

function sign(secret, timestamp, body) {
  const rawBody = typeof body === 'string' ? body : JSON.stringify(body)
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`
}

function extractOrderId(payload, prefix) {
  const candidates = [payload?.code, payload?.content, payload?.description]
  const normalizedPrefix = safeText(prefix).toUpperCase().replace(/[^A-Z0-9]/g, '')
  const escapedPrefix = normalizedPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  for (const candidate of candidates) {
    const text = safeText(candidate)
    if (!text) continue
    const directPrefix = text.match(new RegExp(`^${escapedPrefix}([0-9]{13})$`, 'i'))
    if (directPrefix) return directPrefix[1]
    const plainId = text.match(/(?:^|[^0-9])([0-9]{13})(?:[^0-9]|$)/)
    if (plainId) return plainId[1]
  }
  return null
}

function buildQrUrl(config, code, amount) {
  const params = new URLSearchParams({
    acc: config.accountNumber,
    bank: config.bankCode,
    amount: String(amount),
    des: code,
    template: config.template || 'compact',
    showinfo: 'true',
    fullacc: 'true',
    holder: config.accountName || '',
    store: config.storeName || 'TechMobile'
  })
  return `https://vietqr.app/img?${params.toString()}`
}

module.exports = { buildQrUrl, createPaymentCode, extractOrderId, sign, verifySignature }
